import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { registerProviderDescriptor, getProviderDescriptor } from '../dist/providers/registry.js'

const descriptorId = 'phase14j-d5-http-oauth-fixture'
const oauth = {
  authorizationUrl: 'https://login.example.test/authorize',
  tokenUrl: 'https://login.example.test/token',
  clientId: 'termagent-http-public-client',
  redirectUri: 'http://localhost:1456/termagent/callback',
  scopes: ['profile', 'models:read'],
}
if (!getProviderDescriptor(descriptorId)) registerProviderDescriptor({
  id: descriptorId, label: 'HTTP OAuth Fixture', kind: 'custom',
  adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
  authMethods: ['oauth'], oauth,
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
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd5-cwd-'))
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd5-home-'))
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
      provider: 'oauth-fixture',
      providers: {
        'oauth-fixture': {
          provider: 'openai-compatible', adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
          descriptorId, providerId: 'fixture-http-oauth', authMethod: 'oauth',
          model: 'oauth-fixture-model', baseUrl: 'https://api.example.test/v1',
        },
      },
    }, null, 2))
    globalThis.fetch = async (_url, init = {}) => {
      if (String(_url) !== oauth.tokenUrl) throw new Error('unexpected network request')
      const body = new URLSearchParams(String(init.body))
      assert.equal(body.get('client_secret'), null)
      assert.ok(body.get('code_verifier') || body.get('refresh_token'))
      return new Response(JSON.stringify({
        access_token: 'http-oauth-access-secret',
        refresh_token: 'http-oauth-refresh-secret',
        token_type: 'Bearer', expires_in: 3600, scope: 'profile models:read',
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const { createRuntime } = await import('../dist/server/runtime.js')
    const { startServer } = await import('../dist/server/http.js')
    runtime = await createRuntime(cwd)
    server = await startServer(runtime, {
      host: '127.0.0.1', port: 0,
      ...(pairing ? { requirePairing: true, authStorePath: path.join(home, '.termagent', 'devices.json') } : { token: 'oauth-http-test-token' }),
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

test('14J-D5 daemon OAuth endpoints complete PKCE, attach account and hot-reload the provider router without returning tokens', async () => {
  await withRuntime(async ({ cwd, home, runtime, base }) => {
    const auth = { authorization: 'Bearer oauth-http-test-token' }
    let response = await request(base, 'POST', '/api/v1/providers/profiles/oauth-fixture/activate', {}, auth)
    assert.equal(response.status, 400, 'a disconnected OAuth profile cannot be activated')
    response = await request(base, 'POST', '/api/v1/providers/oauth', { profileName: 'oauth-fixture' }, auth)
    assert.equal(response.status, 201, response.body)
    const attempt = JSON.parse(response.body)
    assert.match(attempt.id, /^oauth_[a-f0-9]{32}$/)
    assert.equal(attempt.status, 'pending')
    assert.ok(attempt.authorizationUrl)

    response = await request(base, 'GET', `/api/v1/providers/oauth/${attempt.id}`, null, auth)
    assert.equal(response.status, 200, response.body)
    assert.equal(JSON.parse(response.body).status, 'pending')

    const authUrl = new URL(attempt.authorizationUrl)
    const callback = new URL(oauth.redirectUri)
    callback.searchParams.set('code', 'http-fixture-code')
    callback.searchParams.set('state', authUrl.searchParams.get('state'))

    const bad = new URL(callback)
    bad.searchParams.set('state', 'wrong-state')
    response = await request(base, 'POST', `/api/v1/providers/oauth/${attempt.id}/complete`, { redirectUrl: bad.toString() }, auth)
    assert.equal(response.status, 400, response.body)
    response = await request(base, 'GET', `/api/v1/providers/oauth/${attempt.id}`, null, auth)
    assert.equal(JSON.parse(response.body).status, 'pending')

    response = await request(base, 'POST', `/api/v1/providers/oauth/${attempt.id}/complete`, { redirectUrl: callback.toString() }, auth)
    assert.equal(response.status, 200, response.body)
    const result = JSON.parse(response.body)
    assert.equal(result.account.type, 'oauth')
    assert.equal(result.profiles.find(item => item.name === 'oauth-fixture').authMethod, 'oauth')
    assert.equal(result.profiles.find(item => item.name === 'oauth-fixture').credentialRef, result.account.id)
    assert.equal(JSON.stringify(result).includes('http-oauth-access-secret'), false)
    assert.equal(JSON.stringify(result).includes('http-oauth-refresh-secret'), false)
    assert.equal(runtime.getProvider().model, 'oauth-fixture-model')

    const config = await readFile(path.join(cwd, '.termagent', 'config.json'), 'utf8')
    assert.equal(config.includes('http-oauth-access-secret'), false)
    assert.equal(config.includes('http-oauth-refresh-secret'), false)
    assert.equal(JSON.parse(config).providers['oauth-fixture'].credentialRef, result.account.id)
    const credentialStore = await readFile(path.join(home, '.termagent', 'credentials.json'), 'utf8')
    assert.equal(credentialStore.includes('http-oauth-access-secret'), true)
    assert.equal(credentialStore.includes('http-oauth-refresh-secret'), true)
    assert.equal(credentialStore.includes(authUrl.searchParams.get('state')), false)
    assert.equal(credentialStore.includes('http-fixture-code'), false)

    response = await request(base, 'POST', `/api/v1/providers/oauth/${attempt.id}/complete`, { redirectUrl: callback.toString() }, auth)
    assert.equal(response.status, 400, 'completed authorization attempts cannot be replayed')
    response = await request(base, 'DELETE', `/api/v1/providers/oauth/${attempt.id}`, null, auth)
    assert.equal(JSON.parse(response.body).cancelled, false)
  })
})

test('14J-D5 OAuth routes enforce provider scopes for paired devices', async () => {
  await withRuntime(async ({ runtime, server, base }) => {
    const paired = await request(base, 'POST', '/api/v1/pair', { code: server.termagent.pairingCode, deviceName: 'OAuth read-only' })
    assert.equal(paired.status, 201, paired.body)
    const token = JSON.parse(paired.body).token
    const auth = { authorization: `Bearer ${token}` }
    const attempt = await runtime.oauth.start('oauth-fixture')
    let response = await request(base, 'GET', `/api/v1/providers/oauth/${attempt.id}`, null, auth)
    assert.equal(response.status, 200, response.body)
    response = await request(base, 'POST', '/api/v1/providers/oauth', { profileName: 'oauth-fixture' }, auth)
    assert.equal(response.status, 403, response.body)
    response = await request(base, 'POST', `/api/v1/providers/oauth/${attempt.id}/complete`, { redirectUrl: 'http://localhost:1456/termagent/callback?state=x&code=y' }, auth)
    assert.equal(response.status, 403, response.body)
    response = await request(base, 'DELETE', `/api/v1/providers/oauth/${attempt.id}`, null, auth)
    assert.equal(response.status, 403, response.body)
  }, { pairing: true })
})
