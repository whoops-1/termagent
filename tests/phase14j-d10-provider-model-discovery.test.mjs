import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { createProvider, listProviderAdapters, registerProviderAdapter } from '../dist/providers/registry.js'
import { ProviderAdapterContractError } from '../dist/providers/contract.js'
import { API_ROUTES, apiPath } from '../dist/protocol/api.js'
import { CLIENT_ROUTE_IDS, TermAgentClient } from '../dist/client/client.js'
import { PROVIDER_ADAPTER_CONTRACT_VERSION } from '../dist/providers/types.js'

const originalFetch = global.fetch
const base = { model: 'configured-model', baseUrl: 'https://provider.example/v1', apiKey: 'discovery-secret' }

function useFetch(handler) {
  global.fetch = handler
  return () => { global.fetch = originalFetch }
}

function response(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function request(baseUrl, method, pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(new URL(pathname, baseUrl), { method, headers }, res => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

const openAIPage = ids => ({ object: 'list', data: ids.map(id => ({ id, object: 'model', owned_by: 'fixture-owner' })) })

test('14J-D10 registers the typed HTTP route and SDK request for browser and terminal clients', async () => {
  const route = API_ROUTES.find(item => item.id === 'provider-profile-models.list')
  assert.deepEqual(route, {
    id: 'provider-profile-models.list',
    method: 'GET',
    path: '/api/v1/providers/profiles/:name/models',
  })
  assert.ok(CLIENT_ROUTE_IDS.includes('provider-profile-models.list'))
  assert.equal(apiPath.discoverProviderModels('personal', true), '/api/v1/providers/profiles/personal/models?refresh=1')

  let observed
  const client = new TermAgentClient({
    baseUrl: 'https://termagent.example',
    token: 'paired-device-token',
    fetch: async (url, options) => {
      observed = { url: String(url), options }
      return new Response(JSON.stringify({
        profileName: 'personal', adapterId: 'openai-compatible', source: 'provider-native',
        fetchedAt: 1, cacheStatus: 'updated', models: [{ id: 'model-a', label: 'model-a' }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  const result = await client.discoverProviderModels('personal', true)
  assert.equal(observed.url, 'https://termagent.example/api/v1/providers/profiles/personal/models?refresh=1')
  assert.equal(observed.options.method, undefined)
  assert.equal(observed.options.headers.get('authorization'), 'Bearer paired-device-token')
  assert.equal(result.models[0].id, 'model-a')
})

test('14J-D10 advertises native discovery only for adapters that implement the method', () => {
  const adapters = listProviderAdapters()
  for (const id of ['openai-compatible', 'anthropic', 'gemini']) {
    assert.equal(adapters.find(item => item.id === id).capabilities.modelDiscovery, 'supported')
    assert.equal(typeof createProvider({ ...base, adapterId: id }).listModels, 'function')
  }

  const adapterId = 'phase14j-d10-no-discovery'
  registerProviderAdapter({
    id: adapterId,
    label: 'Fixture without model discovery',
    protocol: 'fixture-model-discovery-v1',
    capabilities: {
      streaming: 'supported', toolCalls: 'unsupported', imageInput: 'unsupported',
      reasoning: 'unsupported', nativeTokenCounting: 'unsupported',
    },
  }, config => ({
    id: adapterId, adapterId, protocol: 'fixture-model-discovery-v1',
    contractVersion: PROVIDER_ADAPTER_CONTRACT_VERSION, model: config.model,
    async *stream() { yield { type: 'done' } },
  }))
  assert.equal(createProvider({ ...base, adapterId }).listModels, undefined)
})

test('14J-D10 OpenAI-compatible discovery uses the configured base path and bearer credential', async () => {
  let observed
  const restore = useFetch(async (url, options) => {
    observed = { url: String(url), options }
    return response({ ...openAIPage(['model-a', 'model-b']), ignored: 'do-not-project' })
  })
  try {
    const adapter = createProvider({ ...base, adapterId: 'openai-compatible', baseUrl: 'https://provider.example/custom/v1/' })
    const models = await adapter.listModels(new AbortController().signal)
    assert.equal(observed.url, 'https://provider.example/custom/v1/models')
    assert.equal(observed.options.method, 'GET')
    assert.equal(observed.options.headers.authorization, 'Bearer discovery-secret')
    assert.equal(observed.options.redirect, 'error')
    assert.deepEqual(models.map(item => item.id), ['model-a', 'model-b'])
    assert.equal(models[0].owner, 'fixture-owner')
    assert.equal(JSON.stringify(models).includes('discovery-secret'), false)
  } finally { restore() }
})

test('14J-D10 Anthropic discovery follows bounded cursor pagination and native headers', async () => {
  const seen = []
  const restore = useFetch(async (url, options) => {
    const parsed = new URL(url)
    seen.push({ url: parsed, headers: options.headers })
    if (!parsed.searchParams.has('after_id')) {
      return response({ data: [{ id: 'claude-a', display_name: 'Claude A' }], has_more: true, last_id: 'claude-a' })
    }
    return response({ data: [{ id: 'claude-b', display_name: 'Claude B', max_output_tokens: 8192 }], has_more: false })
  })
  try {
    const adapter = createProvider({ ...base, adapterId: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' })
    const models = await adapter.listModels(new AbortController().signal)
    assert.equal(seen.length, 2)
    assert.equal(seen[0].url.searchParams.get('limit'), '1000')
    assert.equal(seen[1].url.searchParams.get('after_id'), 'claude-a')
    assert.equal(seen[0].headers['x-api-key'], 'discovery-secret')
    assert.equal(seen[0].headers['anthropic-version'], '2023-06-01')
    assert.deepEqual(models.map(item => item.id), ['claude-a', 'claude-b'])
    assert.equal(models[1].maxOutputTokens, 8192)
  } finally { restore() }
})

test('14J-D10 Gemini discovery filters non-generation models and normalizes limits and methods', async () => {
  const seen = []
  const restore = useFetch(async (url, options) => {
    const parsed = new URL(url)
    seen.push({ url: parsed, headers: options.headers })
    if (!parsed.searchParams.has('pageToken')) {
      return response({
        models: [
          { name: 'models/gemini-a', displayName: 'Gemini A', inputTokenLimit: 1_000_000, outputTokenLimit: 8192, supportedGenerationMethods: ['generateContent', 'streamGenerateContent'] },
          { name: 'models/embed-a', displayName: 'Embedding A', supportedGenerationMethods: ['embedContent'] },
        ],
        nextPageToken: 'page-2',
      })
    }
    return response({ models: [{ name: 'models/gemini-b', supportedGenerationMethods: ['generateContent'] }] })
  })
  try {
    const adapter = createProvider({ ...base, adapterId: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com' })
    const models = await adapter.listModels(new AbortController().signal)
    assert.equal(seen.length, 2)
    assert.equal(seen[0].url.pathname, '/v1beta/models')
    assert.equal(seen[0].url.searchParams.get('pageSize'), '1000')
    assert.equal(seen[1].url.searchParams.get('pageToken'), 'page-2')
    assert.equal(seen[0].headers['x-goog-api-key'], 'discovery-secret')
    assert.deepEqual(models.map(item => item.id), ['gemini-a', 'gemini-b'])
    assert.equal(models[0].contextWindow, 1_000_000)
    assert.equal(models[0].maxOutputTokens, 8192)
    assert.deepEqual(models[0].capabilities, { streaming: true })
  } finally { restore() }
})

test('14J-D10 rejects remote plaintext endpoints, redirects, oversized and malformed catalogs', async t => {
  let calls = 0
  const restore = useFetch(async () => { calls++; return response(openAIPage(['should-not-run'])) })
  try {
    const adapter = createProvider({ ...base, adapterId: 'openai-compatible', baseUrl: 'http://provider.example/v1' })
    await assert.rejects(adapter.listModels(new AbortController().signal), /requires HTTPS, or HTTP on a loopback endpoint/)
    assert.equal(calls, 0)
  } finally { restore() }

  await t.test('redirects are not followed', async () => {
    const restoreRedirect = useFetch(async () => new Response('', { status: 302, headers: { location: 'http://127.0.0.1/private' } }))
    try {
      const adapter = createProvider({ ...base, adapterId: 'openai-compatible' })
      await assert.rejects(adapter.listModels(new AbortController().signal), /redirect, which is not allowed/)
    } finally { restoreRedirect() }
  })

  await t.test('oversized response is bounded', async () => {
    const restoreLarge = useFetch(async () => new Response(' '.repeat(1024 * 1024 + 1), { headers: { 'content-type': 'application/json' } }))
    try {
      const adapter = createProvider({ ...base, adapterId: 'openai-compatible' })
      await assert.rejects(adapter.listModels(new AbortController().signal), /exceeded the 1 MiB limit/)
    } finally { restoreLarge() }
  })

  await t.test('wrong payload shape fails closed', async () => {
    const restoreBad = useFetch(async () => response({ models: [] }))
    try {
      const adapter = createProvider({ ...base, adapterId: 'openai-compatible' })
      await assert.rejects(adapter.listModels(new AbortController().signal), /did not contain a data array/)
    } finally { restoreBad() }
  })
})

test('14J-D10 adapter contract strips unrecognized provider response fields', async () => {
  const adapterId = 'phase14j-d10-sanitization'
  registerProviderAdapter({
    id: adapterId,
    label: 'Fixture discovery sanitizer',
    protocol: 'fixture-discovery-sanitize-v1',
    capabilities: {
      streaming: 'supported', toolCalls: 'unsupported', imageInput: 'unsupported',
      reasoning: 'unsupported', nativeTokenCounting: 'unsupported', modelDiscovery: 'supported',
    },
  }, config => ({
    id: adapterId, adapterId, protocol: 'fixture-discovery-sanitize-v1',
    contractVersion: PROVIDER_ADAPTER_CONTRACT_VERSION, model: config.model,
    async *stream() { yield { type: 'done' } },
    async listModels() { return [{ id: 'safe-model', label: 'Safe model', secret: 'never-project' }] },
  }))
  const models = await createProvider({ ...base, adapterId }).listModels(new AbortController().signal)
  assert.deepEqual(models, [{ id: 'safe-model', label: 'Safe model' }])

  const invalidId = 'phase14j-d10-invalid-discovery'
  registerProviderAdapter({
    id: invalidId,
    label: 'Fixture invalid discovery',
    protocol: 'fixture-discovery-invalid-v1',
    capabilities: {
      streaming: 'supported', toolCalls: 'unsupported', imageInput: 'unsupported',
      reasoning: 'unsupported', nativeTokenCounting: 'unsupported', modelDiscovery: 'supported',
    },
  }, config => ({
    id: invalidId, adapterId: invalidId, protocol: 'fixture-discovery-invalid-v1',
    contractVersion: PROVIDER_ADAPTER_CONTRACT_VERSION, model: config.model,
    async *stream() { yield { type: 'done' } },
    async listModels() { return [{ id: '', label: 'Bad entry' }] },
  }))
  await assert.rejects(
    createProvider({ ...base, adapterId: invalidId }).listModels(new AbortController().signal),
    error => error instanceof ProviderAdapterContractError && /model.id/.test(error.message),
  )
})

test('14J-D10 daemon endpoint uses provider:read, redacts credentials and caches successful results with stale fallback', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd10-cwd-'))
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd10-home-'))
  const previous = Object.fromEntries(['HOME', 'TERMAGENT_API_KEY', 'TERMAGENT_MODEL', 'TERMAGENT_BASE_URL', 'TERMAGENT_APPROVALS']
    .map(key => [key, process.env[key]]))
  let runtime
  let server
  let fetchCalls = 0
  const restore = useFetch(async (url, options) => {
    fetchCalls++
    assert.equal(String(url), 'https://models.example/v1/models')
    assert.equal(options.headers.authorization, 'Bearer private-model-catalog-key')
    if (fetchCalls >= 3) throw new Error('simulated provider outage')
    return response(openAIPage(fetchCalls === 1 ? ['model-one'] : ['model-two']))
  })
  try {
    await mkdir(path.join(cwd, '.termagent'), { recursive: true })
    process.env.HOME = home
    process.env.TERMAGENT_API_KEY = 'private-model-catalog-key'
    process.env.TERMAGENT_MODEL = 'environment-model'
    process.env.TERMAGENT_BASE_URL = 'https://environment.example/v1'
    process.env.TERMAGENT_APPROVALS = 'auto'
    await writeFile(path.join(cwd, '.termagent', 'config.json'), JSON.stringify({
      provider: 'catalog-profile',
      providers: {
        'catalog-profile': {
          provider: 'openai-compatible', adapterId: 'openai-compatible', descriptorId: 'openai-compatible',
          protocol: 'openai-chat-completions', model: 'manual-model', baseUrl: 'https://models.example/v1',
          apiKeyEnv: 'TERMAGENT_API_KEY', authMethod: 'api-key',
        },
      },
      approvals: 'auto',
    }))
    const { createRuntime } = await import('../dist/server/runtime.js')
    const { startServer } = await import('../dist/server/http.js')
    runtime = await createRuntime(cwd)
    server = await startServer(runtime, { host: '127.0.0.1', port: 0, token: 'model-discovery-http-token' })
    const origin = `http://127.0.0.1:${server.address().port}`
    const auth = { authorization: 'Bearer model-discovery-http-token' }

    let result = await request(origin, 'GET', '/api/v1/providers/profiles/catalog-profile/models')
    assert.equal(result.status, 401)
    result = await request(origin, 'GET', '/api/v1/providers/profiles/catalog-profile/models', auth)
    assert.equal(result.status, 200, result.body)
    let payload = JSON.parse(result.body)
    assert.equal(payload.cacheStatus, 'updated')
    assert.equal(payload.source, 'provider-native')
    assert.deepEqual(payload.models.map(item => item.id), ['model-one'])
    assert.equal(result.body.includes('private-model-catalog-key'), false)
    assert.equal(result.body.includes('https://models.example'), false)

    result = await request(origin, 'GET', '/api/v1/providers/profiles/catalog-profile/models', auth)
    assert.equal(result.status, 200, result.body)
    payload = JSON.parse(result.body)
    assert.equal(payload.cacheStatus, 'fresh')
    assert.equal(fetchCalls, 1)

    result = await request(origin, 'GET', '/api/v1/providers/profiles/catalog-profile/models?refresh=1', auth)
    assert.equal(result.status, 200, result.body)
    payload = JSON.parse(result.body)
    assert.equal(payload.cacheStatus, 'updated')
    assert.deepEqual(payload.models.map(item => item.id), ['model-two'])
    assert.equal(fetchCalls, 2)

    result = await request(origin, 'GET', '/api/v1/providers/profiles/catalog-profile/models?refresh=1', auth)
    assert.equal(result.status, 200, result.body)
    payload = JSON.parse(result.body)
    assert.equal(payload.cacheStatus, 'stale')
    assert.match(payload.warning, /last successful results/)
    assert.deepEqual(payload.models.map(item => item.id), ['model-two'])
    assert.equal(fetchCalls, 3)

    result = await request(origin, 'GET', '/api/v1/providers/profiles/missing/models', auth)
    assert.equal(result.status, 404)
  } finally {
    restore()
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
