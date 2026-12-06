import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import os from 'node:os'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'

function request(base, method, pathname, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, base)
    const payload = body == null ? '' : JSON.stringify(body)
    const req = http.request(url, {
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

const restoreEnv = old => {
  for (const [key, value] of Object.entries(old)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

test('paired device receives provider:manage only after terminal-delivered owner approval', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd3-root-'))
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd3-home-'))
  const old = Object.fromEntries(['HOME', 'TERMAGENT_BASE_URL', 'TERMAGENT_API_KEY', 'TERMAGENT_MODEL', 'TERMAGENT_APPROVALS'].map(key => [key, process.env[key]]))
  const previousLog = console.log
  const logs = []
  let runtime
  let server
  console.log = (...args) => logs.push(args.join(' '))
  try {
    await mkdir(path.join(cwd, '.termagent'), { recursive: true })
    process.env.HOME = home
    process.env.TERMAGENT_BASE_URL = 'http://127.0.0.1:9'
    process.env.TERMAGENT_API_KEY = 'd3-test-key'
    process.env.TERMAGENT_MODEL = 'd3-test-model'
    process.env.TERMAGENT_APPROVALS = 'auto'
    const { createRuntime } = await import('../dist/server/runtime.js')
    const { startServer } = await import('../dist/server/http.js')
    runtime = await createRuntime(cwd)
    server = await startServer(runtime, { host: '127.0.0.1', port: 0, requirePairing: true, authStorePath: path.join(home, '.termagent', 'devices.json') })
    const base = `http://127.0.0.1:${server.address().port}`
    const pairedResponse = await request(base, 'POST', '/api/v1/pair', { code: server.termagent.pairingCode, deviceName: 'D3 browser' })
    assert.equal(pairedResponse.status, 201, pairedResponse.body)
    const paired = JSON.parse(pairedResponse.body)
    const auth = { authorization: `Bearer ${paired.token}` }
    assert.equal(paired.device.scopes.includes('provider:manage'), false)

    let response = await request(base, 'POST', '/api/v1/device/provider-manage/request', {}, auth)
    assert.equal(response.status, 202, response.body)
    const requestResult = JSON.parse(response.body)
    assert.equal(requestResult.requested, true)
    assert.equal(requestResult.scope, 'provider:manage')
    assert.equal('code' in requestResult, false, 'the approval code must not be returned to the requesting device')

    const ownerLog = logs.find(line => line.includes('owner approval required') && line.includes(paired.device.id))
    assert.ok(ownerLog, 'the owner-controlled server terminal must receive the approval challenge')
    const code = ownerLog.match(/Code: ([A-F0-9]{10})/)?.[1]
    assert.match(code || '', /^[A-F0-9]{10}$/)
    assert.equal(JSON.stringify(requestResult).includes(code), false, 'the terminal-only challenge must not appear in the HTTP response')

    response = await request(base, 'POST', '/api/v1/device/provider-manage/approve', { code: '0000000000' }, auth)
    assert.equal(response.status, 401)
    response = await request(base, 'POST', '/api/v1/device/provider-manage/approve', { code }, auth)
    assert.equal(response.status, 200, response.body)
    const granted = JSON.parse(response.body).device
    assert.ok(granted.scopes.includes('provider:manage'))

    response = await request(base, 'POST', '/api/v1/providers/credentials', { providerId: 'openai-compatible', label: 'D3 Test', value: 'd3-api-key-secret' }, auth)
    assert.equal(response.status, 201, response.body)
    assert.equal(response.body.includes('d3-api-key-secret'), false)
    response = await request(base, 'GET', '/api/v1/device', null, auth)
    assert.ok(JSON.parse(response.body).device.scopes.includes('provider:manage'))

    const authState = JSON.parse(await (await import('node:fs/promises')).readFile(path.join(home, '.termagent', 'devices.json'), 'utf8'))
    assert.ok(authState.audit.some(item => item.event === 'device.scope-granted' && item.scope === 'provider:manage' && item.deviceId === paired.device.id))
    assert.equal(JSON.stringify(authState).includes(code), false, 'approval codes must never be persisted')
    const { DeviceAuthStore } = await import('../dist/server/security.js')
    const reopened = await DeviceAuthStore.open({ workspaceRoot: cwd, storePath: path.join(home, '.termagent', 'devices.json') })
    assert.ok((await reopened.authenticate(paired.token)).scopes.includes('provider:manage'), 'scope elevation must survive daemon restart')
  } finally {
    console.log = previousLog
    if (server) await new Promise(resolve => server.close(() => resolve()))
    if (runtime) await runtime.close()
    restoreEnv(old)
    await rm(cwd, { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
  }
})

test('provider account client SDK uses typed daemon routes and never puts secrets in URLs', async () => {
  const calls = []
  const responses = [
    { accounts: [] }, { account: { id: 'cred_test', providerId: 'openai', accountId: 'acct_test' } },
    { events: [] }, { account: { id: 'cred_created', providerId: 'openai', accountId: 'acct_new' } },
    { account: { id: 'cred_test', label: 'renamed' } }, { account: { id: 'cred_test', status: 'revoked' } },
    { removed: true }, { requested: true, expiresAt: 1234, scope: 'provider:manage' }, { device: { scopes: ['provider:manage'] } },
  ]
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body })
    const body = responses.shift()
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const { TermAgentClient } = await import('../dist/client/client.js')
  const client = new TermAgentClient({ baseUrl: 'http://127.0.0.1:4096', token: 'device-token', fetch })
  await client.listProviderCredentials('openai compatible')
  await client.getProviderCredential('cred/test')
  await client.listProviderCredentialAudit(5, 25)
  await client.createProviderCredential({ providerId: 'openai', value: 'secret-value', label: 'test' })
  await client.updateProviderCredential('cred_test', { label: 'renamed' })
  await client.revokeProviderCredential('cred_test')
  await client.removeProviderCredential('cred_test')
  await client.requestProviderManageApproval()
  await client.approveProviderManageApproval('ABCDEF1234')

  assert.deepEqual(calls.map(call => call.method), ['GET', 'GET', 'GET', 'POST', 'PATCH', 'POST', 'DELETE', 'POST', 'POST'])
  assert.ok(calls[0].url.endsWith('/api/v1/providers/credentials?providerId=openai%20compatible'))
  assert.ok(calls[1].url.endsWith('/api/v1/providers/credentials/cred%2Ftest'))
  assert.ok(calls[2].url.includes('after=5') && calls[2].url.includes('limit=25'))
  assert.equal(calls.some(call => call.url.includes('secret-value')), false)
  assert.equal(calls[3].body.includes('secret-value'), true, 'secret should only travel in the authenticated POST body')
})

test('Web View provider account panel uses daemon SDK, metadata projections and transient password input', async () => {
  const app = await readFile(new URL('../web/app/app.js', import.meta.url), 'utf8')
  const repl = await readFile(new URL('../src/cli/repl.ts', import.meta.url), 'utf8')
  const daemonClient = await readFile(new URL('../src/cli/daemon-client.ts', import.meta.url), 'utf8')
  assert.match(app, /async function openProviderAccounts\(/)
  assert.match(app, /listProviderCredentials\(/)
  assert.match(app, /listProviderCredentialAudit\(/)
  assert.match(app, /type="password"[^>]*id="providerCredentialValue"|id="providerCredentialValue"[^>]*type="password"/)
  assert.match(app, /requestProviderManageApproval\(/)
  assert.match(app, /approveProviderManageApproval\(/)
  assert.match(app, /data-action="provider-accounts"/)
  assert.match(app, /provider-credential-revoke/)
  assert.match(app, /provider-credential-remove/)
  assert.doesNotMatch(app, /localStore\.set\([^\n]*(providerCredential|apiKey|credential)/i)
  assert.match(repl, /input===\s*'\/provider'\s*\|\|\s*input===\s*'\/connect'/)
  assert.match(daemonClient, /case 'provider': case 'connect'/)
  assert.match(daemonClient, /listProviderCredentialAudit\(/)
})

test('owner approval challenges expire and lock after five invalid guesses', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd3-approval-'))
  let now = 10_000
  let delivered
  try {
    const { DeviceAuthStore } = await import('../dist/server/security.js')
    const store = await DeviceAuthStore.open({
      workspaceRoot: home,
      storePath: path.join(home, 'devices.json'),
      now: () => now,
      onProviderScopeApproval: info => { delivered = info },
    })
    const paired = await store.pair(store.pairingInfo().code, 'Approval test', 'test-client')
    const requested = await store.requestProviderManageApproval(paired.device.id)
    assert.equal(requested.scope, 'provider:manage')
    assert.equal(requested.expiresAt, now + 120_000)
    assert.ok(delivered?.code)
    assert.equal(JSON.stringify(requested).includes(delivered.code), false)

    for (let attempt = 0; attempt < 5; attempt++) {
      await assert.rejects(store.approveProviderManage(paired.device.id, '0000000000'), /Invalid provider scope approval code/)
    }
    await assert.rejects(store.approveProviderManage(paired.device.id, delivered.code), /missing or expired/)

    await store.requestProviderManageApproval(paired.device.id)
    const expiredCode = delivered.code
    now += 120_001
    await assert.rejects(store.approveProviderManage(paired.device.id, expiredCode), /missing or expired/)
    assert.equal((await store.getDevice(paired.device.id)).scopes.includes('provider:manage'), false)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
