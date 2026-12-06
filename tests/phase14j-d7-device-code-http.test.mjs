import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { registerProviderDescriptor, getProviderDescriptor } from '../dist/providers/registry.js'

const descriptorId = 'phase14j-d7-http-device-code-fixture'
const config = {
  deviceAuthorizationUrl: 'https://accounts.example.test/device/code',
  tokenUrl: 'https://accounts.example.test/token',
  clientId: 'termagent-device-http-client',
  scopes: ['profile', 'models:read'],
  verificationUriHosts: ['verify.example.test'],
}
if (!getProviderDescriptor(descriptorId)) registerProviderDescriptor({
  id: descriptorId, label: 'HTTP Device Code Fixture', kind: 'custom',
  adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
  authMethods: ['device-code'], deviceCode: config,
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
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd7-http-cwd-'))
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd7-http-home-'))
  const keys = ['HOME', 'TERMAGENT_BASE_URL', 'TERMAGENT_API_KEY', 'TERMAGENT_MODEL', 'TERMAGENT_APPROVALS']
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]))
  const previousFetch = globalThis.fetch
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
      provider: 'device-http-fixture',
      providers: {
        'device-http-fixture': {
          provider: 'openai-compatible', adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
          descriptorId, providerId: 'fixture-device-http', authMethod: 'device-code',
          model: 'device-http-fixture-model', baseUrl: 'https://api.example.test/v1',
        },
      },
    }, null, 2))
    globalThis.fetch = async (url, init = {}) => {
      if (String(url) === config.deviceAuthorizationUrl) return new Response(JSON.stringify({
        device_code: 'http-private-device-code', user_code: 'HTTP-1234',
        verification_uri: 'https://verify.example.test/activate',
        expires_in: 60, interval: 1,
      }), { status: 200, headers: { 'content-type': 'application/json' } })
      if (String(url) === config.tokenUrl) {
        const body = new URLSearchParams(String(init.body))
        assert.equal(body.get('device_code'), 'http-private-device-code')
        assert.equal(body.get('client_secret'), null)
        return new Response(JSON.stringify({
          access_token: 'http-device-access-secret', refresh_token: 'http-device-refresh-secret',
          token_type: 'Bearer', expires_in: 3600, scope: 'profile models:read',
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      throw new Error(`Unexpected network request: ${url}`)
    }
    const { createRuntime } = await import('../dist/server/runtime.js')
    const { startServer } = await import('../dist/server/http.js')
    runtime = await createRuntime(cwd)
    server = await startServer(runtime, {
      host: '127.0.0.1', port: 0,
      ...(pairing ? { requirePairing: true, authStorePath: path.join(home, '.termagent', 'devices.json') } : { token: 'device-http-test-token' }),
    })
    await run({ cwd, home, runtime, server, base: `http://127.0.0.1:${server.address().port}` })
  } finally {
    if (server) await new Promise(resolve => server.close(resolve))
    if (runtime) await runtime.close()
    globalThis.fetch = previousFetch
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(cwd, { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
  }
}

test('14J-D7 daemon device-code endpoints attach the OAuth account and hot-reload without exposing device or token secrets', async () => {
  await withRuntime(async ({ cwd, home, runtime, base }) => {
    const auth = { authorization: 'Bearer device-http-test-token' }
    let response = await request(base, 'POST', '/api/v1/providers/profiles/device-http-fixture/activate', {}, auth)
    assert.equal(response.status, 400, response.body)

    response = await request(base, 'POST', '/api/v1/providers/device-code', { profileName: 'device-http-fixture' }, auth)
    assert.equal(response.status, 201, response.body)
    const attempt = JSON.parse(response.body)
    assert.match(attempt.id, /^device_[a-f0-9]{32}$/)
    assert.equal(attempt.userCode, 'HTTP-1234')
    assert.equal(JSON.stringify(attempt).includes('http-private-device-code'), false)

    let current
    const deadline = Date.now() + 5_000
    do {
      response = await request(base, 'GET', `/api/v1/providers/device-code/${attempt.id}`, null, auth)
      assert.equal(response.status, 200, response.body)
      current = JSON.parse(response.body)
      if (current.status === 'complete' || current.status === 'failed') break
      await new Promise(resolve => setTimeout(resolve, 40))
    } while (Date.now() < deadline)
    assert.equal(current.status, 'complete', JSON.stringify(current))
    assert.ok(current.credentialId)

    response = await request(base, 'GET', '/api/v1/providers/profiles', null, auth)
    const catalog = JSON.parse(response.body)
    const profile = catalog.profiles.find(item => item.name === 'device-http-fixture')
    assert.equal(profile.authMethod, 'device-code')
    assert.equal(profile.credentialRef, current.credentialId)
    assert.equal(runtime.getProvider().model, 'device-http-fixture-model')

    const configText = await readFile(path.join(cwd, '.termagent', 'config.json'), 'utf8')
    assert.equal(configText.includes('http-device-access-secret'), false)
    assert.equal(configText.includes('http-device-refresh-secret'), false)
    const credentialText = await readFile(path.join(home, '.termagent', 'credentials.json'), 'utf8')
    assert.equal(credentialText.includes('http-device-access-secret'), true)
    assert.equal(credentialText.includes('http-device-refresh-secret'), true)
    assert.equal(credentialText.includes('http-private-device-code'), false)
    assert.equal(JSON.stringify(catalog).includes('http-device-access-secret'), false)
  })
})

test('14J-D7 paired devices need provider:manage to start, inspect and cancel device authorization', async () => {
  await withRuntime(async ({ runtime, server, base }) => {
    const paired = await request(base, 'POST', '/api/v1/pair', { code: server.termagent.pairingCode, deviceName: 'Device-code read-only' })
    assert.equal(paired.status, 201, paired.body)
    const started = await runtime.oauth.startDeviceCode('device-http-fixture', { type: 'local' })
    const attemptId = started.id
    const auth = { authorization: `Bearer ${JSON.parse(paired.body).token}` }
    let response = await request(base, 'POST', '/api/v1/providers/device-code', { profileName: 'device-http-fixture' }, auth)
    assert.equal(response.status, 403, response.body)
    response = await request(base, 'GET', `/api/v1/providers/device-code/${attemptId}`, null, auth)
    assert.equal(response.status, 403, response.body)
    response = await request(base, 'DELETE', `/api/v1/providers/device-code/${attemptId}`, null, auth)
    assert.equal(response.status, 403, response.body)
    await runtime.oauth.cancelDeviceCode(attemptId)
  }, { pairing: true })
})
