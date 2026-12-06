import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { registerProviderDescriptor, getProviderDescriptor } from '../dist/providers/registry.js'

const descriptorId = 'phase14jd8-command-http-fixture'
const commandToken = 'd8-http-private-command-token'
const command = [process.execPath, '-e', `process.stdout.write(${JSON.stringify(commandToken)})`]
if (!getProviderDescriptor(descriptorId)) registerProviderDescriptor({
  id: descriptorId,
  label: 'D8 HTTP Command Fixture',
  kind: 'custom',
  adapterId: 'openai-compatible',
  protocol: 'openai-chat-completions',
  authMethods: ['command'],
  commandAuth: { command, timeoutMs: 5_000, label: 'HTTP fixture command' },
})

function request(base, method, pathname, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? '' : JSON.stringify(body)
    const req = http.request(new URL(pathname, base), {
      method,
      headers: {
        'content-type': 'application/json',
        ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}),
        ...headers,
      },
    }, res => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: data }))
    })
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

async function withRuntime(run, { pairing = false } = {}) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd8-http-cwd-'))
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd8-http-home-'))
  const keys = ['HOME', 'TERMAGENT_BASE_URL', 'TERMAGENT_API_KEY', 'TERMAGENT_MODEL', 'TERMAGENT_APPROVALS']
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]))
  let runtime
  let server
  try {
    await mkdir(path.join(cwd, '.termagent'), { recursive: true })
    process.env.HOME = home
    process.env.TERMAGENT_BASE_URL = 'https://environment.example.test/v1'
    process.env.TERMAGENT_API_KEY = 'environment-test-key'
    process.env.TERMAGENT_MODEL = 'environment-model'
    process.env.TERMAGENT_APPROVALS = 'auto'
    await writeFile(path.join(cwd, '.termagent', 'config.json'), JSON.stringify({
      provider: 'command-http-fixture',
      providers: {
        'command-http-fixture': {
          provider: 'openai-compatible', adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
          descriptorId, providerId: 'd8-http-provider', authMethod: 'command',
          model: 'command-http-fixture-model', baseUrl: 'https://api.example.test/v1',
        },
      },
    }, null, 2))
    const { createRuntime } = await import('../dist/server/runtime.js')
    const { startServer } = await import('../dist/server/http.js')
    runtime = await createRuntime(cwd)
    server = await startServer(runtime, { host: '127.0.0.1', port: 0, ...(pairing ? { requirePairing: true, authStorePath: path.join(home, '.termagent', 'devices.json') } : { token: 'd8-command-http-token' }) })
    await run({ cwd, home, runtime, server, base: `http://127.0.0.1:${server.address().port}` })
  } finally {
    if (server) await new Promise(resolve => server.close(resolve))
    if (runtime) await runtime.close()
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(cwd, { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
  }
}

async function waitForCommandStatus(base, token, id) {
  const deadline = Date.now() + 5_000
  let current
  while (Date.now() < deadline) {
    const response = await request(base, 'GET', `/api/v1/providers/command-auth/${id}`, null, { authorization: `Bearer ${token}` })
    assert.equal(response.status, 200, response.body)
    current = JSON.parse(response.body)
    if (['complete', 'failed', 'cancelled', 'expired'].includes(current.status)) return current
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error(`Command auth did not settle: ${JSON.stringify(current)}`)
}

test('14J-D8 daemon command-auth endpoints execute, attach and hot-reload without exposing argv or credential output', async () => {
  await withRuntime(async ({ cwd, home, runtime, base }) => {
    const auth = { authorization: 'Bearer d8-command-http-token' }
    let response = await request(base, 'GET', '/api/v1/providers/profiles', null, auth)
    assert.equal(response.status, 200, response.body)
    const catalog = JSON.parse(response.body)
    const descriptor = catalog.descriptors.find(item => item.id === descriptorId)
    assert.equal(descriptor.commandAuth.label, 'HTTP fixture command')
    assert.equal(JSON.stringify(catalog).includes(commandToken), false)
    assert.equal(JSON.stringify(catalog).includes(process.execPath), false)

    response = await request(base, 'POST', '/api/v1/providers/command-auth', { profileName: 'command-http-fixture' }, auth)
    assert.equal(response.status, 201, response.body)
    const attempt = JSON.parse(response.body)
    assert.match(attempt.id, /^command_[a-f0-9]{32}$/)
    assert.equal(JSON.stringify(attempt).includes(commandToken), false)

    const settled = await waitForCommandStatus(base, 'd8-command-http-token', attempt.id)
    assert.equal(settled.status, 'complete', JSON.stringify(settled))
    assert.ok(settled.credentialId)
    assert.equal(JSON.stringify(settled).includes(commandToken), false)

    response = await request(base, 'GET', '/api/v1/providers/profiles', null, auth)
    const after = JSON.parse(response.body)
    const profile = after.profiles.find(item => item.name === 'command-http-fixture')
    assert.equal(profile.authMethod, 'command')
    assert.equal(profile.credentialRef, settled.credentialId)
    assert.equal(runtime.getProvider().model, 'command-http-fixture-model')

    const config = await readFile(path.join(cwd, '.termagent', 'config.json'), 'utf8')
    assert.equal(config.includes(commandToken), false)
    const credentialStore = await readFile(path.join(home, '.termagent', 'credentials.json'), 'utf8')
    assert.equal(credentialStore.includes(commandToken), true)
    assert.equal(JSON.stringify(after).includes(commandToken), false)
  })
})

test('14J-D8 command-auth route inventory and SDK expose all three endpoint operations', async () => {
  const { API_ROUTES } = await import('../dist/protocol/api.js')
  const { CLIENT_ROUTE_IDS } = await import('../dist/client/client.js')
  const ids = ['provider.command-auth.start', 'provider.command-auth.status', 'provider.command-auth.cancel']
  for (const id of ids) {
    assert.equal(API_ROUTES.some(route => route.id === id), true)
    assert.equal(CLIENT_ROUTE_IDS.includes(id), true)
  }
})


test('14J-D8 paired read-only devices cannot start, inspect or cancel provider-command authentication', async () => {
  await withRuntime(async ({ runtime, server, base }) => {
    const paired = await request(base, 'POST', '/api/v1/pair', { code: server.termagent.pairingCode, deviceName: 'Command auth read-only' })
    assert.equal(paired.status, 201, paired.body)
    const token = JSON.parse(paired.body).token
    const auth = { authorization: `Bearer ${token}` }
    const attempt = await runtime.commandAuth.start('command-http-fixture', { type: 'local' })
    let response = await request(base, 'POST', '/api/v1/providers/command-auth', { profileName: 'command-http-fixture' }, auth)
    assert.equal(response.status, 403, response.body)
    response = await request(base, 'GET', `/api/v1/providers/command-auth/${attempt.id}`, null, auth)
    assert.equal(response.status, 403, response.body)
    response = await request(base, 'DELETE', `/api/v1/providers/command-auth/${attempt.id}`, null, auth)
    assert.equal(response.status, 403, response.body)
    await runtime.commandAuth.cancel(attempt.id)
  }, { pairing: true })
})
