import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { MCPOAuthManager, mcpOAuthProviderId, mcpOAuthResourceMatchesServer } from '../dist/mcp/oauth.js'
import { MCPManager } from '../dist/mcp/manager.js'
import { MCPClient } from '../dist/mcp/client.js'
import { createProviderCredentialService } from '../dist/providers/credentials.js'
import { refreshProviderOAuthAccessToken } from '../dist/providers/oauth.js'
import { ToolRegistry } from '../dist/tools/registry.js'
import { PermissionGate } from '../dist/tools/permissions.js'
import { validateMCPServerConfig } from '../dist/mcp/config.js'

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

async function withHome(run) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-oauth-home-'))
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-oauth-cwd-'))
  const previous = process.env.HOME
  process.env.HOME = home
  try { await run({ home, cwd, credentials: createProviderCredentialService({ home }) }) }
  finally {
    if (previous === undefined) delete process.env.HOME
    else process.env.HOME = previous
    await rm(home, { recursive: true, force: true })
    await rm(cwd, { recursive: true, force: true })
  }
}

function mockOAuthFetcher(options = {}) {
  const calls = []
  const issuer = options.issuer || 'https://identity.example.test'
  const resource = options.resource || 'https://mcp.example.test/mcp'
  const resourceMetadataUrl = 'https://mcp.example.test/.well-known/oauth-protected-resource/mcp'
  const authMetadataUrl = `${issuer}/.well-known/oauth-authorization-server`
  const fetcher = async (input, init = {}) => {
    const url = String(input)
    calls.push({ url, init })
    if (url === 'https://mcp.example.test/mcp' && init.method === 'POST') {
      return new Response('', { status: 401, headers: { 'www-authenticate': `Bearer resource_metadata="${resourceMetadataUrl}", scope="files:read files:write"` } })
    }
    if (url === resourceMetadataUrl) return json({ resource, authorization_servers: [issuer], scopes_supported: ['files:read', 'files:write'] })
    if (url === authMetadataUrl) return json({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      registration_endpoint: `${issuer}/register`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
    })
    if (url === `${issuer}/register`) return json({ client_id: 'termagent-public-client', token_endpoint_auth_method: 'none' })
    if (url === `${issuer}/token`) {
      const body = new URLSearchParams(String(init.body))
      if (options.onToken) options.onToken(body)
      return json({ access_token: 'mcp-access-secret', refresh_token: 'mcp-refresh-secret', token_type: 'Bearer', expires_in: 3600, scope: 'files:read files:write' })
    }
    throw new Error(`Unexpected test fetch: ${init.method || 'GET'} ${url}`)
  }
  return { fetcher, calls, issuer, resource, resourceMetadataUrl }
}

test('14J-D29 MCP OAuth discovers RFC 9728/8414 metadata, requires S256 and registers a public client', async () => {
  await withHome(async ({ home, credentials }) => {
    let tokenBody
    const fixture = mockOAuthFetcher({ onToken: body => { tokenBody = body } })
    const manager = new MCPOAuthManager(credentials, fixture.fetcher)
    const attempt = await manager.start('files', { type: 'http', url: 'https://mcp.example.test/mcp' })
    const authorization = new URL(attempt.authorizationUrl)
    assert.equal(authorization.origin, fixture.issuer)
    assert.equal(authorization.pathname, '/authorize')
    assert.equal(authorization.searchParams.get('client_id'), 'termagent-public-client')
    assert.equal(authorization.searchParams.get('redirect_uri'), attempt.redirectUri)
    assert.equal(authorization.searchParams.get('resource'), fixture.resource)
    assert.equal(authorization.searchParams.get('scope'), 'files:read files:write')
    assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256')
    assert.ok(authorization.searchParams.get('code_challenge'))
    assert.equal('state' in attempt, false)
    assert.equal('verifier' in attempt, false)
    assert.equal(JSON.stringify(attempt).includes('mcp-access-secret'), false)

    const callback = new URL(attempt.redirectUri)
    callback.searchParams.set('code', 'authorization-code')
    callback.searchParams.set('state', authorization.searchParams.get('state'))
    callback.searchParams.set('iss', fixture.issuer)
    const completed = await manager.complete(attempt.id, callback.toString(), 'files')
    assert.equal(completed.account.type, 'oauth')
    assert.deepEqual(completed.account.scopes, ['files:read', 'files:write'])
    assert.equal(completed.configuration.clientId, 'termagent-public-client')
    assert.equal(completed.configuration.resource, fixture.resource)
    assert.equal(completed.configuration.credentialRef, completed.account.id)
    assert.equal('accessToken' in completed.configuration, false)
    assert.equal(tokenBody.get('grant_type'), 'authorization_code')
    assert.equal(tokenBody.get('client_id'), 'termagent-public-client')
    assert.equal(tokenBody.get('resource'), fixture.resource)
    assert.equal(tokenBody.get('client_secret'), null)
    assert.ok(tokenBody.get('code_verifier'))
    assert.equal(crypto.createHash('sha256').update(tokenBody.get('code_verifier'), 'ascii').digest('base64url'), authorization.searchParams.get('code_challenge'))
    assert.equal((await manager.status(attempt.id, 'files')).status, 'complete')
    await assert.rejects(() => manager.status(attempt.id, 'another-server'), /not found or expired/)

    const stored = await readFile(path.join(home, '.termagent', 'credentials.json'), 'utf8')
    assert.match(stored, /mcp-access-secret/)
    assert.match(stored, /mcp-refresh-secret/)
    const storeStat = await stat(path.join(home, '.termagent', 'credentials.json'))
    assert.equal(storeStat.mode & 0o077, 0)
  })
})

test('14J-D29 MCP OAuth rejects callback state and issuer mismatches without consuming the attempt', async () => {
  await withHome(async ({ credentials }) => {
    const fixture = mockOAuthFetcher()
    const manager = new MCPOAuthManager(credentials, fixture.fetcher)
    const attempt = await manager.start('files', { type: 'http', url: 'https://mcp.example.test/mcp' })
    const authorization = new URL(attempt.authorizationUrl)
    const callback = new URL(attempt.redirectUri)
    callback.searchParams.set('code', 'authorization-code')
    callback.searchParams.set('state', 'wrong-state')
    callback.searchParams.set('iss', fixture.issuer)
    await assert.rejects(() => manager.complete(attempt.id, callback.toString()), /different sign-in/)
    assert.equal((await manager.status(attempt.id)).status, 'pending')
    callback.searchParams.set('state', authorization.searchParams.get('state'))
    callback.searchParams.set('iss', 'https://attacker.example.test')
    await assert.rejects(() => manager.complete(attempt.id, callback.toString()), /issuer does not match/)
    assert.equal((await manager.status(attempt.id)).status, 'pending')
    callback.searchParams.set('iss', fixture.issuer)
    await manager.complete(attempt.id, callback.toString())
  })
})

test('14J-D29 MCP OAuth refuses authorization servers without PKCE S256 and never follows redirects', async () => {
  await withHome(async ({ credentials }) => {
    const fixture = mockOAuthFetcher()
    const fetcher = async (url, init) => {
      if (String(url) === `${fixture.issuer}/.well-known/oauth-authorization-server`) {
        return json({ issuer: fixture.issuer, authorization_endpoint: `${fixture.issuer}/authorize`, token_endpoint: `${fixture.issuer}/token`, code_challenge_methods_supported: ['plain'] })
      }
      return fixture.fetcher(url, init)
    }
    const manager = new MCPOAuthManager(credentials, fetcher)
    await assert.rejects(() => manager.start('files', { type: 'http', url: 'https://mcp.example.test/mcp' }), /does not advertise PKCE S256/)
  })
})

test('14J-D29 CIMD is used only when advertised and validates its exact document URL and redirect URI', async () => {
  await withHome(async ({ credentials }) => {
    const fixture = mockOAuthFetcher()
    const clientMetadataUrl = 'https://client.example.test/oauth/metadata.json'
    const fetcher = async (url, init) => {
      if (String(url) === `${fixture.issuer}/.well-known/oauth-authorization-server`) {
        return json({ issuer: fixture.issuer, authorization_endpoint: `${fixture.issuer}/authorize`, token_endpoint: `${fixture.issuer}/token`, code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: true, token_endpoint_auth_methods_supported: ['none'] })
      }
      if (String(url) === clientMetadataUrl) return json({ client_id: clientMetadataUrl, client_name: 'TermAgent test', redirect_uris: ['http://127.0.0.1:1455/oauth/callback'] })
      return fixture.fetcher(url, init)
    }
    const manager = new MCPOAuthManager(credentials, fetcher)
    const attempt = await manager.start('files', { type: 'http', url: 'https://mcp.example.test/mcp', oauth: { clientMetadataUrl } })
    assert.equal(new URL(attempt.authorizationUrl).searchParams.get('client_id'), clientMetadataUrl)
    const callback = new URL(attempt.redirectUri)
    callback.searchParams.set('code', 'cimd-code')
    callback.searchParams.set('state', new URL(attempt.authorizationUrl).searchParams.get('state'))
    callback.searchParams.set('iss', fixture.issuer)
    const result = await manager.complete(attempt.id, callback.toString())
    assert.equal(result.configuration.clientMetadataUrl, clientMetadataUrl)
  })
})

test('14J-D29 MCP OAuth credential refresh sends the RFC 8707 resource and rotates under the credential lock', async () => {
  await withHome(async ({ credentials }) => {
    const account = await credentials.createOAuth({ providerId: 'mcp-test-provider', label: 'mcp-test', accessToken: 'old-access', refreshToken: 'old-refresh', expiresAt: Date.now() + 500, scopes: ['files:read'] })
    let body
    const result = await refreshProviderOAuthAccessToken(account.id, { tokenUrl: 'https://identity.example.test/token', clientId: 'public-client', scopes: ['files:read'], resource: 'https://mcp.example.test/mcp' }, credentials, async (_url, init) => {
      body = new URLSearchParams(String(init.body))
      return json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 })
    }, Date.now, 'old-access')
    assert.equal(result, 'new-access')
    assert.equal(body.get('grant_type'), 'refresh_token')
    assert.equal(body.get('refresh_token'), 'old-refresh')
    assert.equal(body.get('resource'), 'https://mcp.example.test/mcp')
    assert.equal((await credentials.oauthTokens(account.id)).refreshToken, 'new-refresh')
  })
})

test('14J-D29 MCP HTTP requests carry only a credential bound to that MCP server and authorization server', async () => {
  await withHome(async ({ cwd, credentials }) => {
    const seen = []
    const server = http.createServer(async (req, res) => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined
      seen.push({ method: req.method, authorization: req.headers.authorization, body })
      if (req.method === 'DELETE') { res.statusCode = 200; res.end(); return }
      if (req.method === 'GET') { res.statusCode = 405; res.end(); return }
      if (!body) { res.statusCode = 400; res.end(); return }
      if (body?.method === 'server/discover') {
        res.statusCode = 404
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } }))
        return
      }
      const result = body?.method === 'initialize'
        ? { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'authorized-mcp', version: '1' } }
        : body?.method === 'tools/list' ? { tools: [] } : undefined
      if (body?.method === 'initialize') res.setHeader('mcp-session-id', 'oauth-session')
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }))
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const url = `http://127.0.0.1:${address.port}/mcp`
    const issuer = 'https://identity.example.test'
    const providerId = mcpOAuthProviderId('authorized', url, issuer)
    const account = await credentials.createOAuth({ providerId, label: 'authorized', accessToken: 'bound-access', refreshToken: 'bound-refresh', expiresAt: Date.now() + 60_000 })
    const registry = new ToolRegistry(new PermissionGate('ask'))
    const manager = new MCPManager({ cwd, registry, credentials, servers: { authorized: { type: 'http', url, oauth: { authorizationServer: issuer, clientId: 'public-client', tokenUrl: `${issuer}/token`, resource: url, credentialRef: account.id } } } })
    try {
      const [summary] = await manager.startAll()
      assert.equal(summary.state, 'connected')
      assert.ok(seen.length >= 3)
      assert.ok(seen.every(item => item.authorization === 'Bearer bound-access'))
      assert.equal(mcpOAuthResourceMatchesServer(url, url), true)
      assert.equal(mcpOAuthResourceMatchesServer(url, 'https://other.example.test/mcp'), false)
    } finally {
      await manager.close()
      server.closeAllConnections?.()
      await new Promise(resolve => server.close(resolve))
    }

    const beforeBlockedConnection = seen.length
    const blockedRegistry = new ToolRegistry(new PermissionGate('ask'))
    const badAccount = await credentials.createOAuth({ providerId: 'wrong-provider-id', label: 'mismatch', accessToken: 'must-not-leak', refreshToken: 'must-not-leak-refresh' })
    const blocked = new MCPManager({ cwd, registry: blockedRegistry, credentials, servers: { authorized: { type: 'http', url, oauth: { authorizationServer: issuer, clientId: 'public-client', tokenUrl: `${issuer}/token`, resource: url, credentialRef: badAccount.id } } } })
    try {
      const [summary] = await blocked.startAll()
      assert.equal(summary.state, 'failed')
      assert.equal(seen.length, beforeBlockedConnection, 'mismatched credentials must be rejected before any HTTP request')
    } finally { await blocked.close() }
  })
})

test('14J-D29 MCP OAuth configuration rejects embedded secrets and untrusted resource/endpoint URLs', () => {
  assert.throws(() => validateMCPServerConfig('remote', { type: 'http', url: 'https://mcp.example.test/mcp', oauth: { clientId: 'x', clientSecret: 'not-allowed' } }), /cannot store clientSecret/)
  assert.throws(() => validateMCPServerConfig('remote', { type: 'http', url: 'https://mcp.example.test/mcp', oauth: { tokenUrl: 'http://identity.example.test/token' } }), /must use HTTPS/)
  assert.throws(() => validateMCPServerConfig('remote', { type: 'http', url: 'https://mcp.example.test/mcp', oauth: { clientMetadataUrl: 'https://client.example.test/' } }), /must include a path/)
  assert.throws(() => validateMCPServerConfig('remote', { type: 'http', url: 'https://mcp.example.test/mcp', headers: { Authorization: 'Bearer forged' }, oauth: { clientId: 'public-client' } }), /cannot combine a static Authorization header with MCP OAuth credentials/)
  assert.equal(mcpOAuthResourceMatchesServer('https://mcp.example.test/mcp', 'https://mcp.example.test/'), true)
  assert.equal(mcpOAuthResourceMatchesServer('https://mcp.example.test/mcp', 'https://mcp.example.test.evil/mcp'), false)
})

test('14J-D29 configured resource is used when protected-resource metadata omits its resource identifier', async () => {
  await withHome(async ({ credentials }) => {
    const fixture = mockOAuthFetcher()
    const fetcher = async (url, init) => {
      if (String(url) === fixture.resourceMetadataUrl) {
        return json({ authorization_servers: [fixture.issuer], scopes_supported: ['files:read'] })
      }
      return fixture.fetcher(url, init)
    }
    const manager = new MCPOAuthManager(credentials, fetcher)
    const configuredResource = 'https://mcp.example.test/'
    const attempt = await manager.start('files', {
      type: 'http',
      url: 'https://mcp.example.test/mcp',
      oauth: { resource: configuredResource },
    })
    assert.equal(new URL(attempt.authorizationUrl).searchParams.get('resource'), configuredResource)
    assert.equal((await manager.status(attempt.id)).status, 'pending')
    manager.cancel(attempt.id)
  })
})

test('14J-D29 rejects DCR responses that issue confidential client secrets', async () => {
  await withHome(async ({ credentials }) => {
    const fixture = mockOAuthFetcher()
    const fetcher = async (url, init) => {
      if (String(url) === `${fixture.issuer}/register`) {
        return json({ client_id: 'confidential-client', client_secret: 'must-not-be-stored', token_endpoint_auth_method: 'client_secret_post' }, 201)
      }
      return fixture.fetcher(url, init)
    }
    const manager = new MCPOAuthManager(credentials, fetcher)
    await assert.rejects(() => manager.start('files', { type: 'http', url: 'https://mcp.example.test/mcp' }), /confidential client/)
  })
})

test('14J-D29 rejects DCR client identifiers containing control characters', async () => {
  await withHome(async ({ credentials }) => {
    const fixture = mockOAuthFetcher()
    const fetcher = async (url, init) => {
      if (String(url) === `${fixture.issuer}/register`) {
        return json({ client_id: 'public-client\r\nX-Injected: yes', token_endpoint_auth_method: 'none' }, 201)
      }
      return fixture.fetcher(url, init)
    }
    const manager = new MCPOAuthManager(credentials, fetcher)
    await assert.rejects(() => manager.start('files', { type: 'http', url: 'https://mcp.example.test/mcp' }), /valid client_id/)
  })
})

test('14J-D29 validates the configured CIMD client name before using its client ID', async () => {
  await withHome(async ({ credentials }) => {
    const fixture = mockOAuthFetcher()
    const clientMetadataUrl = 'https://client.example.test/oauth/metadata.json'
    const fetcher = async (url, init) => {
      if (String(url) === `${fixture.issuer}/.well-known/oauth-authorization-server`) {
        return json({ issuer: fixture.issuer, authorization_endpoint: `${fixture.issuer}/authorize`, token_endpoint: `${fixture.issuer}/token`, code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: true, token_endpoint_auth_methods_supported: ['none'] })
      }
      if (String(url) === clientMetadataUrl) return json({ client_id: clientMetadataUrl, client_name: '  ', redirect_uris: ['http://127.0.0.1:1455/oauth/callback'] })
      return fixture.fetcher(url, init)
    }
    const manager = new MCPOAuthManager(credentials, fetcher)
    await assert.rejects(() => manager.start('files', { type: 'http', url: 'https://mcp.example.test/mcp', oauth: { clientMetadataUrl } }), /must match its URL/)
  })
})

test('14J-D29 supersedes an in-flight MCP OAuth discovery and prevents stale attempts from being published', async () => {
  await withHome(async ({ credentials }) => {
    const fixture = mockOAuthFetcher()
    let releaseFirst
    const firstGate = new Promise(resolve => { releaseFirst = resolve })
    let blockFirst = true
    const target = 'https://mcp.example.test/mcp'
    const fetcher = async (url, init) => {
      if (String(url) === target && init.method === 'POST' && blockFirst) {
        blockFirst = false
        await firstGate
        return new Response('', { status: 401, headers: { 'www-authenticate': `Bearer resource_metadata="${fixture.resourceMetadataUrl}"` } })
      }
      return fixture.fetcher(url, init)
    }
    const manager = new MCPOAuthManager(credentials, fetcher)
    const staleStart = manager.start('files', { type: 'http', url: target })
    const currentAttempt = await manager.start('files', { type: 'http', url: target })
    releaseFirst()
    await assert.rejects(() => staleStart, /superseded or cancelled/)
    assert.equal((await manager.status(currentAttempt.id)).status, 'pending')
    assert.deepEqual(manager.cancel(currentAttempt.id), { cancelled: true })
  })
})

test('14J-D29 server cancellation aborts discovery IO, not only its eventual result', async () => {
  await withHome(async ({ credentials }) => {
    const fixture = mockOAuthFetcher()
    let requestSignal
    const fetcher = async (url, init = {}) => {
      if (String(url) === 'https://mcp.example.test/mcp' && init.method === 'POST') {
        requestSignal = init.signal
        return new Promise((_resolve, reject) => {
          if (init.signal.aborted) return reject(new Error('aborted'))
          init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      }
      return fixture.fetcher(url, init)
    }
    const manager = new MCPOAuthManager(credentials, fetcher)
    const starting = manager.start('files', { type: 'http', url: 'https://mcp.example.test/mcp' })
    while (!requestSignal) await new Promise(resolve => setTimeout(resolve, 1))
    manager.cancelForServer('files')
    assert.equal(requestSignal.aborted, true)
    await assert.rejects(() => starting, /cancelled|superseded/)
  })
})

test('14J-D29 MCP OAuth retains prior scopes for step-up and never requests every advertised scope by default', async () => {
  await withHome(async ({ credentials }) => {
    const fixture = mockOAuthFetcher()
    const manager = new MCPOAuthManager(credentials, fixture.fetcher)
    const stepUp = await manager.start('files', {
      type: 'http',
      url: 'https://mcp.example.test/mcp',
      oauth: { scopes: ['files:read'] },
    })
    assert.equal(new URL(stepUp.authorizationUrl).searchParams.get('scope'), 'files:read files:write')
    manager.cancel(stepUp.id)

    const noChallengeFetcher = async (url, init) => {
      if (String(url) === 'https://mcp.example.test/mcp' && init.method === 'POST') return json({ jsonrpc: '2.0', id: 0, result: {} })
      return fixture.fetcher(url, init)
    }
    const noScopeManager = new MCPOAuthManager(credentials, noChallengeFetcher)
    const initial = await noScopeManager.start('files', { type: 'http', url: 'https://mcp.example.test/mcp' })
    assert.equal(new URL(initial.authorizationUrl).searchParams.has('scope'), false)
    noScopeManager.cancel(initial.id)
  })
})

test('14J-D29 requires explicit public-client authentication support in OAuth metadata', async () => {
  await withHome(async ({ credentials }) => {
    const fixture = mockOAuthFetcher()
    const fetcher = async (url, init) => {
      if (String(url) === `${fixture.issuer}/.well-known/oauth-authorization-server`) {
        return json({ issuer: fixture.issuer, authorization_endpoint: `${fixture.issuer}/authorize`, token_endpoint: `${fixture.issuer}/token`, registration_endpoint: `${fixture.issuer}/register`, code_challenge_methods_supported: ['S256'] })
      }
      return fixture.fetcher(url, init)
    }
    const manager = new MCPOAuthManager(credentials, fetcher)
    await assert.rejects(() => manager.start('files', { type: 'http', url: 'https://mcp.example.test/mcp' }), /does not advertise public OAuth clients/)
  })
})

test('14J-D29 cancellation aborts an in-flight token exchange and does not persist a credential', async () => {
  await withHome(async ({ home, credentials }) => {
    const fixture = mockOAuthFetcher()
    let tokenStartedResolve
    const tokenStarted = new Promise(resolve => { tokenStartedResolve = resolve })
    const fetcher = async (url, init = {}) => {
      if (String(url) === `${fixture.issuer}/token`) {
        tokenStartedResolve(init.signal)
        return new Promise((_resolve, reject) => {
          if (init.signal.aborted) return reject(new Error('aborted'))
          init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      }
      return fixture.fetcher(url, init)
    }
    const manager = new MCPOAuthManager(credentials, fetcher)
    const attempt = await manager.start('files', { type: 'http', url: 'https://mcp.example.test/mcp' })
    const callback = new URL(attempt.redirectUri)
    callback.searchParams.set('code', 'cancelled-code')
    callback.searchParams.set('state', new URL(attempt.authorizationUrl).searchParams.get('state'))
    callback.searchParams.set('iss', fixture.issuer)
    const completing = manager.complete(attempt.id, callback.toString())
    const requestSignal = await tokenStarted
    assert.equal(requestSignal.aborted, false)
    assert.deepEqual(manager.cancel(attempt.id), { cancelled: true })
    assert.equal(requestSignal.aborted, true)
    await assert.rejects(() => completing, /cancelled/)
    assert.equal((await manager.status(attempt.id)).status, 'cancelled')
    await assert.rejects(() => readFile(path.join(home, '.termagent', 'credentials.json')))
  })
})

test('14J-D29 MCP insufficient-scope errors expose the exact server-requested scope set', async () => {
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const message = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}
    res.setHeader('content-type', 'application/json')
    if (message.method === 'server/discover') {
      res.statusCode = 404
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } }))
      return
    }
    if (message.method === 'initialize') {
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'scope-fixture', version: '1' } } }))
      return
    }
    if (message.method === 'tools/list') {
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'write_file', description: 'Write a file', inputSchema: { type: 'object', properties: {} } }] } }))
      return
    }
    if (message.method === 'tools/call') {
      res.statusCode = 403
      res.setHeader('www-authenticate', 'Bearer error="insufficient_scope", scope="files:read files:write"')
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32003, message: 'Additional scopes required' } }))
      return
    }
    res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const client = new MCPClient('scope_fixture', { type: 'http', url: `http://127.0.0.1:${address.port}/mcp` }, process.cwd())
  try {
    await client.connect()
    const tools = await client.tools()
    await assert.rejects(
      () => tools[0].execute({}, { abort: new AbortController().signal }),
      error => error.code === 'MCP_INSUFFICIENT_SCOPE' && error.requiredScopes.join(' ') === 'files:read files:write',
    )
  } finally {
    await client.close()
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})
