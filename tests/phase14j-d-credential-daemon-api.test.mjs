import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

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

test('credential store v1 migrates to v3 and exposes a metadata-only audit trail', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd2-store-'))
  const directory = path.join(home, '.termagent')
  const storePath = path.join(directory, 'credentials.json')
  const legacySecret = 'legacy-secret-must-not-enter-audit'
  const legacyId = `cred_${'a'.repeat(32)}`
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(storePath, JSON.stringify({
      version: 1,
      credentials: [{
        id: legacyId,
        providerId: 'openai-compatible',
        accountId: `acct_${'b'.repeat(32)}`,
        label: 'legacy',
        type: 'api-key',
        value: legacySecret,
        createdAt: 100,
        updatedAt: 100,
      }],
    }))

    const { createProviderCredentialService } = await import('../dist/providers/credentials.js')
    const service = createProviderCredentialService({ home })
    assert.equal((await service.get(legacyId)).label, 'legacy')
    assert.equal(await service.secret(legacyId), legacySecret)

    const createdSecret = 'new-secret-must-never-appear-in-audit-or-api-output'
    const created = await service.create({ providerId: 'openai-compatible', value: createdSecret, label: 'workstation' }, { type: 'device', id: 'device_123' })
    await service.update(created.id, { label: 'renamed', expiresAt: 4_000_000_000_000 }, { type: 'device', id: 'device_123' })
    const audit = await service.audit()
    assert.equal(audit.length, 2)
    assert.deepEqual(audit.map(item => item.action), ['created', 'updated'])
    assert.equal(audit[0].actor.type, 'device')
    assert.equal(audit[0].actor.id, 'device_123')
    assert.deepEqual(audit[1].changedFields, ['label', 'expiresAt'])
    assert.ok(audit[1].at > audit[0].at)

    const raw = JSON.parse(await readFile(storePath, 'utf8'))
    assert.equal(raw.version, 3)
    assert.equal(raw.credentials.length, 2)
    assert.equal(raw.audit.length, 2)
    assert.equal(JSON.stringify(raw.audit).includes(createdSecret), false)
    assert.equal(JSON.stringify(audit).includes(createdSecret), false)
    assert.equal(JSON.stringify(audit).includes('renamed'), false)
    assert.equal(JSON.stringify(audit).includes('value'), false)
    assert.equal((await service.audit({ after: audit[0].at, limit: 1 }))[0].id, audit[1].id)
    assert.equal(await service.secret(legacyId), legacySecret)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('credential audit decoding projects only approved metadata fields', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd2-audit-'))
  const directory = path.join(home, '.termagent')
  const storePath = path.join(directory, 'credentials.json')
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(storePath, JSON.stringify({
      version: 2,
      credentials: [],
      audit: [{
        id: `paud_${'c'.repeat(32)}`,
        at: 10,
        action: 'created',
        credentialId: `cred_${'d'.repeat(32)}`,
        providerId: 'openai-compatible',
        accountId: `acct_${'e'.repeat(32)}`,
        actor: { type: 'local' },
        secretLeak: 'tampered-secret',
        value: 'also-secret',
      }],
    }))
    const { listProviderCredentialAudit } = await import('../dist/providers/credentials.js')
    const [event] = await listProviderCredentialAudit({ home })
    assert.deepEqual(Object.keys(event).sort(), ['accountId', 'action', 'actor', 'at', 'credentialId', 'id', 'providerId'])
    assert.equal(JSON.stringify(event).includes('tampered-secret'), false)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('daemon credential endpoints require auth and return no secret values', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd2-server-'))
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd2-home-'))
  const previous = {
    HOME: process.env.HOME,
    BASE_URL: process.env.TERMAGENT_BASE_URL,
    API_KEY: process.env.TERMAGENT_API_KEY,
    MODEL: process.env.TERMAGENT_MODEL,
    APPROVALS: process.env.TERMAGENT_APPROVALS,
  }
  let runtime
  let server
  try {
    await mkdir(path.join(cwd, '.termagent'), { recursive: true })
    await writeFile(path.join(cwd, '.termagent', 'config.json'), JSON.stringify({ maxToolRounds: 4, approvals: 'auto' }))
    process.env.HOME = home
    process.env.TERMAGENT_BASE_URL = 'http://127.0.0.1:9'
    process.env.TERMAGENT_API_KEY = 'runtime-test-key'
    process.env.TERMAGENT_MODEL = 'mock-model'
    process.env.TERMAGENT_APPROVALS = 'auto'

    const { createRuntime } = await import('../dist/server/runtime.js')
    const { startServer } = await import('../dist/server/http.js')
    runtime = await createRuntime(cwd)
    server = await startServer(runtime, { host: '127.0.0.1', port: 0, token: 'credential-api-test-token' })
    const base = `http://127.0.0.1:${server.address().port}`
    const auth = { authorization: 'Bearer credential-api-test-token' }

    let response = await request(base, 'GET', '/api/v1/providers/credentials')
    assert.equal(response.status, 401)

    response = await request(base, 'GET', '/api/v1/providers/credentials', null, auth)
    assert.equal(response.status, 200)
    assert.deepEqual(JSON.parse(response.body).accounts, [])

    const secret = 'http-api-secret-value-must-not-be-returned'
    response = await request(base, 'POST', '/api/v1/providers/credentials', {
      providerId: 'openai-compatible', value: secret, label: 'daemon-created',
    }, auth)
    assert.equal(response.status, 201, response.body)
    assert.equal(response.body.includes(secret), false)
    const account = JSON.parse(response.body).account
    assert.equal(account.label, 'daemon-created')
    assert.equal(account.value, undefined)
    assert.equal(account.apiKey, undefined)

    response = await request(base, 'GET', `/api/v1/providers/credentials/${account.id}`, null, auth)
    assert.equal(response.status, 200)
    assert.equal(response.body.includes(secret), false)

    response = await request(base, 'PATCH', `/api/v1/providers/credentials/${account.id}`, { label: 'renamed-by-daemon' }, auth)
    assert.equal(response.status, 200, response.body)
    assert.equal(response.body.includes(secret), false)

    response = await request(base, 'GET', '/api/v1/providers/credentials/audit', null, auth)
    assert.equal(response.status, 200)
    const events = JSON.parse(response.body).events
    assert.deepEqual(events.map(event => event.action), ['created', 'updated'])
    assert.equal(events.every(event => event.actor.type === 'legacy-token'), true)
    assert.equal(response.body.includes(secret), false)
    assert.equal(response.body.includes('renamed-by-daemon'), false)

    response = await request(base, 'POST', `/api/v1/providers/credentials/${account.id}/revoke`, {}, auth)
    assert.equal(response.status, 200, response.body)
    assert.equal(JSON.parse(response.body).account.status, 'revoked')

    response = await request(base, 'DELETE', `/api/v1/providers/credentials/${account.id}`, null, auth)
    assert.equal(response.status, 200)
    assert.equal(JSON.parse(response.body).removed, true)

    response = await request(base, 'GET', '/api/v1/providers/credentials/audit?limit=1', null, auth)
    assert.equal(response.status, 200)
    assert.equal(JSON.parse(response.body).events.length, 1)

    response = await request(base, 'POST', '/api/v1/providers/credentials', { providerId: 'bad provider', value: 'x' }, auth)
    assert.equal(response.status, 400)
    response = await request(base, 'POST', '/api/v1/providers/credentials', { providerId: 'openai-compatible', value: 'x', expiresAt: null }, auth)
    assert.equal(response.status, 400)
    response = await request(base, 'POST', '/api/v1/providers/credentials', { providerId: 'openai-compatible', value: 'x', label: 7 }, auth)
    assert.equal(response.status, 400)
  } finally {
    if (server) await new Promise(resolve => server.close(resolve))
    if (runtime) await runtime.close()
    for (const [key, value] of Object.entries(previous)) {
      const envKey = key === 'BASE_URL' ? 'TERMAGENT_BASE_URL' : key === 'API_KEY' ? 'TERMAGENT_API_KEY' : key === 'MODEL' ? 'TERMAGENT_MODEL' : key === 'APPROVALS' ? 'TERMAGENT_APPROVALS' : 'HOME'
      if (value === undefined) delete process.env[envKey]
      else process.env[envKey] = value
    }
    await rm(cwd, { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
  }
})
