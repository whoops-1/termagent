import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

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

const profileDraft = (name, model = 'model-one', overrides = {}) => ({
  name,
  provider: 'openai-compatible',
  descriptorId: 'openai-compatible',
  adapterId: 'openai-compatible',
  model,
  baseUrl: 'https://api.example.test/v1',
  authMethod: 'none',
  ...overrides,
})

test('14J-D4 profile API enforces metadata-only writes, identity-bound account attachment and live activation', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd4-cwd-'))
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd4-home-'))
  const previous = Object.fromEntries(['HOME', 'TERMAGENT_BASE_URL', 'TERMAGENT_API_KEY', 'TERMAGENT_MODEL', 'TERMAGENT_APPROVALS']
    .map(key => [key, process.env[key]]))
  let runtime
  let server
  try {
    await mkdir(path.join(cwd, '.termagent'), { recursive: true })
    await (await import('node:fs/promises')).writeFile(path.join(cwd, '.termagent', 'config.json'), JSON.stringify({ approvals: 'auto' }))
    process.env.HOME = home
    process.env.TERMAGENT_BASE_URL = 'http://127.0.0.1:9'
    process.env.TERMAGENT_API_KEY = 'runtime-profile-test-key'
    process.env.TERMAGENT_MODEL = 'runtime-model'
    process.env.TERMAGENT_APPROVALS = 'auto'

    const { createRuntime } = await import('../dist/server/runtime.js')
    const { startServer } = await import('../dist/server/http.js')
    runtime = await createRuntime(cwd)
    server = await startServer(runtime, { host: '127.0.0.1', port: 0, token: 'profile-api-test-token' })
    const base = `http://127.0.0.1:${server.address().port}`
    const auth = { authorization: 'Bearer profile-api-test-token' }

    let response = await request(base, 'GET', '/api/v1/providers/profiles')
    assert.equal(response.status, 401)
    response = await request(base, 'GET', '/api/v1/providers/profiles', null, auth)
    assert.equal(response.status, 200, response.body)
    const initialCatalog = JSON.parse(response.body)
    assert.ok(initialCatalog.adapters.some(item => item.id === 'openai-compatible'))
    assert.ok(initialCatalog.descriptors.some(item => item.id === 'openai-compatible'))

    response = await request(base, 'POST', '/api/v1/providers/profiles', {
      ...profileDraft('primary-profile'),
      apiKey: 'must-not-be-accepted',
    }, auth)
    assert.equal(response.status, 400)

    response = await request(base, 'POST', '/api/v1/providers/profiles', {
      ...profileDraft('primary-profile'),
      extra: { token: 'must-not-be-accepted' },
    }, auth)
    assert.equal(response.status, 400)

    response = await request(base, 'POST', '/api/v1/providers/profiles', profileDraft('bad-auth', 'model-bad', {
      descriptorId: 'anthropic', provider: 'anthropic', adapterId: 'anthropic', authMethod: 'none',
      baseUrl: 'https://api.anthropic.com/v1',
    }), auth)
    assert.equal(response.status, 400, 'auth mode must be declared by the provider descriptor')

    response = await request(base, 'POST', '/api/v1/providers/profiles', profileDraft('bad-url', 'model-bad', {
      baseUrl: 'file:///tmp/provider-endpoint',
    }), auth)
    assert.equal(response.status, 400, 'provider endpoints must use absolute HTTP or HTTPS URLs')

    response = await request(base, 'POST', '/api/v1/providers/profiles', profileDraft('model-too-long', 'm'.repeat(257)), auth)
    assert.equal(response.status, 400, 'provider model identifiers have a bounded length')

    response = await request(base, 'POST', '/api/v1/providers/profiles', profileDraft('primary-profile'), auth)
    assert.equal(response.status, 200, response.body)
    let catalog = JSON.parse(response.body)
    assert.equal(catalog.profiles.find(item => item.name === 'primary-profile').apiKey, undefined)
    assert.equal(catalog.profiles.find(item => item.name === 'primary-profile').headers, undefined)
    assert.equal(catalog.activeName, 'primary-profile')

    const credentialSecret = 'profile-attachment-secret-must-remain-outside-config'
    response = await request(base, 'POST', '/api/v1/providers/credentials', {
      providerId: 'anthropic', value: credentialSecret, label: 'wrong-provider-account',
    }, auth)
    assert.equal(response.status, 201, response.body)
    const wrongAccount = JSON.parse(response.body).account

    response = await request(base, 'POST', `/api/v1/providers/profiles/primary-profile/credentials/${wrongAccount.id}/attach`, {}, auth)
    assert.equal(response.status, 400)

    response = await request(base, 'POST', '/api/v1/providers/credentials', {
      providerId: 'primary-profile', value: credentialSecret, label: 'matching-account',
    }, auth)
    assert.equal(response.status, 201, response.body)
    const matchingAccount = JSON.parse(response.body).account

    response = await request(base, 'POST', `/api/v1/providers/profiles/primary-profile/credentials/${matchingAccount.id}/attach`, {}, auth)
    assert.equal(response.status, 200, response.body)
    catalog = JSON.parse(response.body)
    const attached = catalog.profiles.find(item => item.name === 'primary-profile')
    assert.equal(attached.accountId, matchingAccount.accountId)
    assert.equal(attached.credentialRef, matchingAccount.id)
    assert.equal(attached.apiKeyConfigured, true)
    assert.equal(JSON.stringify(catalog).includes(credentialSecret), false)
    response = await request(base, 'GET', '/api/v1/providers/credentials/audit', null, auth)
    const attachAudit = JSON.parse(response.body).events
    assert.equal(attachAudit.at(-1).action, 'activated')
    assert.equal(attachAudit.at(-1).actor.type, 'legacy-token')

    const configText = await readFile(path.join(cwd, '.termagent', 'config.json'), 'utf8')
    assert.equal(configText.includes(credentialSecret), false)
    const parsedConfig = JSON.parse(configText)
    assert.equal(parsedConfig.providers['primary-profile'].apiKey, undefined)
    assert.equal(parsedConfig.providers['primary-profile'].credentialRef, matchingAccount.id)

    response = await request(base, 'POST', '/api/v1/providers/profiles', profileDraft('secondary-profile', 'model-two'), auth)
    assert.equal(response.status, 200, response.body)
    response = await request(base, 'POST', '/api/v1/providers/profiles/primary-profile/activate', {}, auth)
    assert.equal(response.status, 200, response.body)
    assert.equal(runtime.getProvider().model, 'model-one')
    assert.equal(JSON.parse(response.body).activeName, 'primary-profile')

    response = await request(base, 'POST', '/api/v1/providers/profiles/secondary-profile/activate', {}, auth)
    assert.equal(response.status, 200, response.body)
    assert.equal(runtime.getProvider().model, 'model-two', 'activation updates the live router without restarting the daemon')
    assert.equal(JSON.parse(response.body).activeName, 'secondary-profile')

    response = await request(base, 'DELETE', '/api/v1/providers/profiles/secondary-profile', null, auth)
    assert.equal(response.status, 200, response.body)
    const removedPayload = JSON.parse(response.body)
    assert.equal(removedPayload.removed, true)
    assert.equal(runtime.getProvider().model, 'model-one', 'removing the active profile falls back to the remaining profile')
    assert.equal(removedPayload.activeName, 'primary-profile')
    assert.equal(JSON.stringify(removedPayload).includes(credentialSecret), false, 'profile removal responses must not leak credential material')
    assert.equal(removedPayload.profiles.some(profile => 'headers' in profile || 'extra' in profile || 'apiKey' in profile), false)

    response = await request(base, 'GET', '/api/v1/providers/profiles', null, { authorization: 'Bearer invalid-token' })
    assert.equal(response.status, 401)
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
})

test('14J-D4 provider router replacement changes future route resolution but preserves an existing plan', async () => {
  const { ProviderRouter } = await import('../dist/providers/router.js')
  const make = (id, model) => ({
    id,
    model,
    config: { provider: id, adapterId: 'openai-compatible', protocol: 'openai-chat-completions', model, baseUrl: `https://${id}.example/v1` },
    async *stream() { yield { type: 'done' } },
  })
  const first = make('first', 'model-first')
  const second = make('second', 'model-second')
  const router = new ProviderRouter([first])
  const pinnedPlan = router.resolveRoute({ role: 'default', userText: 'existing request' })
  router.replaceConfiguration(new ProviderRouter([second]))

  const futurePlan = router.resolveRoute({ role: 'default', userText: 'future request' })
  assert.equal(futurePlan.candidates[0].provider.id, 'second')
  assert.equal(pinnedPlan.candidates[0].provider.id, 'first')
  assert.equal(pinnedPlan.candidates[0].config.model, 'model-first')
  assert.equal(router.id, 'second')
  assert.equal(router.model, 'model-second')
})


test('14J-D4 paired Web View can read profiles but cannot mutate before owner scope approval', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd4-paired-cwd-'))
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd4-paired-home-'))
  const previous = Object.fromEntries(['HOME', 'TERMAGENT_BASE_URL', 'TERMAGENT_API_KEY', 'TERMAGENT_MODEL', 'TERMAGENT_APPROVALS']
    .map(key => [key, process.env[key]]))
  const previousLog = console.log
  const logs = []
  let runtime
  let server
  console.log = (...args) => logs.push(args.join(' '))
  try {
    await mkdir(path.join(cwd, '.termagent'), { recursive: true })
    process.env.HOME = home
    process.env.TERMAGENT_BASE_URL = 'http://127.0.0.1:9'
    process.env.TERMAGENT_API_KEY = 'paired-profile-runtime-key'
    process.env.TERMAGENT_MODEL = 'paired-profile-runtime-model'
    process.env.TERMAGENT_APPROVALS = 'auto'
    const { createRuntime } = await import('../dist/server/runtime.js')
    const { startServer } = await import('../dist/server/http.js')
    runtime = await createRuntime(cwd)
    server = await startServer(runtime, {
      host: '127.0.0.1', port: 0, requirePairing: true,
      authStorePath: path.join(home, '.termagent', 'devices.json'),
    })
    const base = `http://127.0.0.1:${server.address().port}`
    const pair = await request(base, 'POST', '/api/v1/pair', {
      code: server.termagent.pairingCode, deviceName: 'D4 browser',
    })
    assert.equal(pair.status, 201, pair.body)
    const paired = JSON.parse(pair.body)
    const auth = { authorization: `Bearer ${paired.token}` }

    let response = await request(base, 'GET', '/api/v1/providers/profiles', null, auth)
    assert.equal(response.status, 200, response.body)
    assert.ok(Array.isArray(JSON.parse(response.body).profiles))
    response = await request(base, 'POST', '/api/v1/providers/profiles', profileDraft('paired-profile'), auth)
    assert.equal(response.status, 403)

    response = await request(base, 'POST', '/api/v1/device/provider-manage/request', {}, auth)
    assert.equal(response.status, 202, response.body)
    const line = logs.find(value => value.includes('owner approval required') && value.includes(paired.device.id))
    const code = line?.match(/Code: ([A-F0-9]{10})/)?.[1]
    assert.match(code || '', /^[A-F0-9]{10}$/)
    response = await request(base, 'POST', '/api/v1/device/provider-manage/approve', { code }, auth)
    assert.equal(response.status, 200, response.body)

    response = await request(base, 'POST', '/api/v1/providers/profiles', profileDraft('paired-profile'), auth)
    assert.equal(response.status, 200, response.body)
    assert.equal(JSON.parse(response.body).profiles.some(item => item.name === 'paired-profile'), true)
  } finally {
    console.log = previousLog
    if (server) await new Promise(resolve => server.close(resolve))
    if (runtime) await runtime.close()
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(cwd, { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
  }
})

test('14J-D4 Web View profile panel uses metadata-only profile SDK operations', async () => {
  const app = await readFile(new URL('../web/app/app.js', import.meta.url), 'utf8')
  const client = await readFile(new URL('../src/client/client.ts', import.meta.url), 'utf8')
  assert.match(app, /async function openProviderProfiles\(/)
  assert.match(app, /function renderProviderProfileForm\(/)
  assert.match(app, /updateProviderProfileAuthOptions\(/)
  assert.match(app, /listProviderProfiles\(/)
  assert.match(app, /saveProviderProfile\(/)
  assert.match(app, /activateProviderProfile\(/)
  assert.match(app, /attachProviderCredential\(/)
  assert.match(app, /removeProviderProfile\(/)
  assert.match(app, /data-action="provider-profile-activate"/)
  assert.match(app, /data-action="provider-profile-attach"/)
  assert.match(app, /profileAuthMethods\(/)
  assert.doesNotMatch(app, /localStore\.set\([^\n]*(providerProfile|apiKey|credential)/i)
  assert.match(client, /listProviderProfiles\(\)/)
  assert.match(client, /saveProviderProfile\(/)
  assert.match(client, /activateProviderProfile\(/)
  assert.match(client, /attachProviderCredential\(/)
  assert.match(client, /removeProviderProfile\(/)
})

test('14J-D4 rejected live router replacement restores provider config bytes and keeps the old router active', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd4-rollback-cwd-'))
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd4-rollback-home-'))
  const previous = Object.fromEntries(['HOME', 'TERMAGENT_BASE_URL', 'TERMAGENT_API_KEY', 'TERMAGENT_MODEL', 'TERMAGENT_APPROVALS']
    .map(key => [key, process.env[key]]))
  let runtime
  let server
  try {
    await mkdir(path.join(cwd, '.termagent'), { recursive: true })
    const configPath = path.join(cwd, '.termagent', 'config.json')
    const initialConfig = JSON.stringify({ approvals: 'auto', customMarker: 'must-survive-rollback' }, null, 2)
    const { writeFile } = await import('node:fs/promises')
    await writeFile(configPath, initialConfig)
    process.env.HOME = home
    process.env.TERMAGENT_BASE_URL = 'http://127.0.0.1:9'
    process.env.TERMAGENT_API_KEY = 'rollback-test-key'
    process.env.TERMAGENT_MODEL = 'rollback-test-model'
    process.env.TERMAGENT_APPROVALS = 'auto'
    const { createRuntime } = await import('../dist/server/runtime.js')
    const { startServer } = await import('../dist/server/http.js')
    runtime = await createRuntime(cwd)
    server = await startServer(runtime, { host: '127.0.0.1', port: 0, token: 'rollback-test-token' })
    const base = `http://127.0.0.1:${server.address().port}`
    const auth = { authorization: 'Bearer rollback-test-token' }
    const previousProvider = { id: runtime.getProvider().id, model: runtime.getProvider().model }
    const originalReload = runtime.reloadProviderConfiguration
    runtime.reloadProviderConfiguration = async () => { throw new Error('simulated route validation rejection') }

    const response = await request(base, 'POST', '/api/v1/providers/profiles', profileDraft('rejected-profile'), auth)
    assert.equal(response.status, 500)
    assert.equal(await readFile(configPath, 'utf8'), initialConfig, 'failed profile mutation must restore the exact previous config')
    assert.deepEqual({ id: runtime.getProvider().id, model: runtime.getProvider().model }, previousProvider)
    runtime.reloadProviderConfiguration = originalReload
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
})
