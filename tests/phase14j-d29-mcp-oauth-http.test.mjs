import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'

function request(base, method, pathname, body, token = 'mcp-oauth-api-token') {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body)
    const req = http.request(new URL(pathname, base), {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(['POST', 'PATCH', 'DELETE'].includes(method) ? { 'content-type': 'application/json' } : {}),
        ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}),
      },
    }, res => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: text ? JSON.parse(text) : undefined }))
    })
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

test('14J-D29 daemon MCP OAuth routes enforce scopes, complete PKCE, hot-connect, and never return credential tokens', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-oauth-api-'))
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-oauth-api-home-'))
  const old = { HOME: process.env.HOME, BASE: process.env.TERMAGENT_BASE_URL, KEY: process.env.TERMAGENT_API_KEY, MODEL: process.env.TERMAGENT_MODEL, APPROVALS: process.env.TERMAGENT_APPROVALS }
  const originalFetch = globalThis.fetch
  let runtime
  let server
  const targetUrl = 'https://oauth-mcp.example.test/mcp'
  const resourceMetadataUrl = 'https://oauth-mcp.example.test/.well-known/oauth-protected-resource/mcp'
  const issuer = 'https://oauth-identity.example.test'
  let registrationCount = 0
  let codeExchangeCount = 0
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input)
    if (url === targetUrl && init.method === 'POST') {
      const body = JSON.parse(String(init.body || '{}'))
      if (body.method === 'initialize') {
        return new Response('', { status: 401, headers: { 'www-authenticate': `Bearer resource_metadata="${resourceMetadataUrl}", scope="mcp:read"` } })
      }
      if (body.method === 'server/discover') {
        if (init.headers instanceof Headers && init.headers.get('authorization') !== 'Bearer api-mcp-access') return new Response('unauthorized', { status: 401 })
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { supportedVersions: ['2026-07-28'], capabilities: { tools: { listChanged: false } } } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (body.method === 'tools/list') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [] } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: {} }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (url === resourceMetadataUrl) return new Response(JSON.stringify({ resource: targetUrl, authorization_servers: [issuer], scopes_supported: ['mcp:read'] }), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === `${issuer}/.well-known/oauth-authorization-server`) return new Response(JSON.stringify({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, registration_endpoint: `${issuer}/register`, code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], authorization_response_iss_parameter_supported: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === `${issuer}/register`) {
      registrationCount++
      return new Response(JSON.stringify({ client_id: 'api-public-client', token_endpoint_auth_method: 'none' }), { status: 201, headers: { 'content-type': 'application/json' } })
    }
    if (url === `${issuer}/token`) {
      codeExchangeCount++
      const body = new URLSearchParams(String(init.body))
      assert.equal(body.get('resource'), targetUrl)
      assert.equal(body.get('grant_type'), 'authorization_code')
      return new Response(JSON.stringify({ access_token: 'api-mcp-access', refresh_token: 'api-mcp-refresh', token_type: 'Bearer', expires_in: 3600, scope: 'mcp:read' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return originalFetch(input, init)
  }
  try {
    await mkdir(path.join(cwd, '.termagent'), { recursive: true })
    await writeFile(path.join(cwd, '.termagent', 'config.json'), JSON.stringify({ approvals: 'auto', mcp: { oauth_remote: { type: 'http', url: targetUrl, enabled: false } } }))
    process.env.HOME = home
    process.env.TERMAGENT_BASE_URL = 'http://127.0.0.1:9/v1'
    process.env.TERMAGENT_API_KEY = 'test'
    process.env.TERMAGENT_MODEL = 'mock'
    process.env.TERMAGENT_APPROVALS = 'auto'
    const { createRuntime } = await import('../dist/server/runtime.js')
    const { startServer } = await import('../dist/server/http.js')
    const { TermAgentClient } = await import('../dist/client/client.js')
    runtime = await createRuntime(cwd)
    server = await startServer(runtime, { host: '127.0.0.1', port: 0, token: 'mcp-oauth-api-token' })
    const base = `http://127.0.0.1:${server.address().port}`

    assert.equal((await request(base, 'POST', '/api/v1/mcp/oauth_remote/oauth', {}, '')).status, 401)
    let result = await request(base, 'POST', '/api/v1/mcp/oauth_remote/oauth', {})
    assert.equal(result.status, 201)
    assert.equal(result.body.status, 'pending')
    assert.equal(new URL(result.body.authorizationUrl).searchParams.get('resource'), targetUrl)
    assert.equal(registrationCount, 1)

    const attemptId = result.body.id
    result = await request(base, 'GET', `/api/v1/mcp/oauth_remote/oauth/${attemptId}`)
    assert.equal(result.status, 200)
    assert.equal(result.body.status, 'pending')
    assert.equal((await request(base, 'GET', `/api/v1/mcp/oauth_remote/oauth/${attemptId}`, undefined, '')).status, 401)

    const authorization = new URL(result.body.authorizationUrl)
    const callback = new URL(result.body.redirectUri)
    callback.searchParams.set('code', 'api-authorization-code')
    callback.searchParams.set('state', authorization.searchParams.get('state'))
    callback.searchParams.set('iss', issuer)
    result = await request(base, 'POST', `/api/v1/mcp/oauth_remote/oauth/${attemptId}/complete`, { redirectUrl: callback.toString() })
    assert.equal(result.status, 200)
    assert.equal(result.body.server.name, 'oauth_remote')
    assert.equal(result.body.server.state, 'connected')
    assert.equal(result.body.server.oauthConfigured, true)
    assert.equal(codeExchangeCount, 1)
    assert.equal(JSON.stringify(result.body).includes('api-mcp-access'), false)
    assert.equal(JSON.stringify(result.body).includes('api-mcp-refresh'), false)

    const rawConfig = JSON.parse(await readFile(path.join(cwd, '.termagent', 'config.json'), 'utf8'))
    assert.equal(rawConfig.mcp.oauth_remote.oauth.clientId, 'api-public-client')
    assert.equal(rawConfig.mcp.oauth_remote.oauth.resource, targetUrl)
    assert.equal('accessToken' in rawConfig.mcp.oauth_remote.oauth, false)
    const client = new TermAgentClient({ baseUrl: base, token: 'mcp-oauth-api-token' })
    const listed = await client.listMCPServers()
    assert.equal(listed.servers[0].oauthConfigured, true)
    const startedAgain = await client.startMCPOAuth('oauth_remote')
    assert.equal(startedAgain.status, 'pending')
    assert.deepEqual(await client.cancelMCPOAuth('oauth_remote', startedAgain.id), { cancelled: true })
  } finally {
    server?.closeAllConnections?.()
    if (server?.listening) await new Promise(resolve => server.close(resolve))
    await runtime?.close?.().catch(() => undefined)
    globalThis.fetch = originalFetch
    for (const [key, value] of Object.entries(old)) {
      const env = { HOME: 'HOME', BASE: 'TERMAGENT_BASE_URL', KEY: 'TERMAGENT_API_KEY', MODEL: 'TERMAGENT_MODEL', APPROVALS: 'TERMAGENT_APPROVALS' }[key]
      if (value === undefined) delete process.env[env]
      else process.env[env] = value
    }
    await rm(cwd, { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
  }
})

test('14J-D29 MCP OAuth endpoints allow paired devices to inspect attempts but require provider:manage to mutate them', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-oauth-scope-'))
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-oauth-scope-home-'))
  const old = {
    HOME: process.env.HOME,
    BASE_URL: process.env.TERMAGENT_BASE_URL,
    API_KEY: process.env.TERMAGENT_API_KEY,
    MODEL: process.env.TERMAGENT_MODEL,
    APPROVALS: process.env.TERMAGENT_APPROVALS,
  }
  const previousFetch = globalThis.fetch
  let runtime
  let server
  const targetUrl = 'https://oauth-scope-mcp.example.test/mcp'
  const resourceMetadataUrl = 'https://oauth-scope-mcp.example.test/.well-known/oauth-protected-resource/mcp'
  const issuer = 'https://oauth-scope-identity.example.test'
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input)
    if (url === targetUrl && init.method === 'POST') {
      return new Response('', { status: 401, headers: { 'www-authenticate': `Bearer resource_metadata="${resourceMetadataUrl}", scope="mcp:read"` } })
    }
    if (url === resourceMetadataUrl) return new Response(JSON.stringify({ resource: targetUrl, authorization_servers: [issuer] }), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === `${issuer}/.well-known/oauth-authorization-server`) return new Response(JSON.stringify({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, registration_endpoint: `${issuer}/register`, code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] }), { status: 200, headers: { 'content-type': 'application/json' } })
    if (url === `${issuer}/register`) return new Response(JSON.stringify({ client_id: 'scope-public-client', token_endpoint_auth_method: 'none' }), { status: 201, headers: { 'content-type': 'application/json' } })
    return previousFetch(input, init)
  }
  try {
    await mkdir(path.join(cwd, '.termagent'), { recursive: true })
    process.env.HOME = home
    process.env.TERMAGENT_BASE_URL = 'http://127.0.0.1:9/v1'
    process.env.TERMAGENT_API_KEY = 'test'
    process.env.TERMAGENT_MODEL = 'mock'
    process.env.TERMAGENT_APPROVALS = 'auto'
    await writeFile(path.join(cwd, '.termagent', 'config.json'), JSON.stringify({ mcp: { scoped_mcp: { type: 'http', url: targetUrl, enabled: false } } }))
    const { createRuntime } = await import('../dist/server/runtime.js')
    const { startServer } = await import('../dist/server/http.js')
    runtime = await createRuntime(cwd)
    server = await startServer(runtime, { host: '127.0.0.1', port: 0, requirePairing: true, authStorePath: path.join(home, '.termagent', 'devices.json') })
    const base = `http://127.0.0.1:${server.address().port}`
    const paired = await request(base, 'POST', '/api/v1/pair', { code: server.termagent.pairingCode, deviceName: 'MCP OAuth read-only' }, '')
    assert.equal(paired.status, 201, paired.body)
    const token = paired.body.token
    const attempt = await runtime.mcp.startOAuth('scoped_mcp')

    let result = await request(base, 'GET', `/api/v1/mcp/scoped_mcp/oauth/${attempt.id}`, undefined, token)
    assert.equal(result.status, 200, result.body)
    assert.equal(result.body.status, 'pending')
    result = await request(base, 'POST', '/api/v1/mcp/scoped_mcp/oauth', {}, token)
    assert.equal(result.status, 403, result.body)
    result = await request(base, 'POST', `/api/v1/mcp/scoped_mcp/oauth/${attempt.id}/complete`, { redirectUrl: `${attempt.redirectUri}?code=x&state=x` }, token)
    assert.equal(result.status, 403, result.body)
    result = await request(base, 'DELETE', `/api/v1/mcp/scoped_mcp/oauth/${attempt.id}`, {}, token)
    assert.equal(result.status, 403, result.body)
  } finally {
    server?.closeAllConnections?.()
    if (server?.listening) await new Promise(resolve => server.close(resolve))
    await runtime?.close?.().catch(() => undefined)
    globalThis.fetch = previousFetch
    for (const [key, value] of Object.entries(old)) {
      const envKey = key === 'BASE_URL' ? 'TERMAGENT_BASE_URL' : key === 'API_KEY' ? 'TERMAGENT_API_KEY' : key === 'MODEL' ? 'TERMAGENT_MODEL' : key === 'APPROVALS' ? 'TERMAGENT_APPROVALS' : key
      if (value === undefined) delete process.env[envKey]
      else process.env[envKey] = value
    }
    await rm(cwd, { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
  }
})
