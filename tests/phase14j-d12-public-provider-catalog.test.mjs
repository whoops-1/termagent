import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { createPublicProviderCatalogService } from '../dist/providers/public-catalog.js'
import { API_ROUTES, apiPath } from '../dist/protocol/api.js'
import { CLIENT_ROUTE_IDS, TermAgentClient } from '../dist/client/client.js'

function response(value, status = 200, headers = {}) {
  return new Response(value === undefined ? null : JSON.stringify(value), {
    status,
    headers: { ...(status === 200 ? { 'content-type': 'application/json' } : {}), ...headers },
  })
}

function httpRequest(baseUrl, pathname, token) {
  return new Promise((resolve, reject) => {
    const req = http.request(new URL(pathname, baseUrl), {
      method: 'GET',
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }, res => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

const providerCatalog = {
  anthropic: {
    id: 'anthropic', name: 'Anthropic', npm: '@ai-sdk/anthropic', env: ['ANTHROPIC_API_KEY'],
    doc: 'https://docs.anthropic.com/',
    models: {
      'claude-example': {
        id: 'claude-example', name: 'Claude Example', family: 'claude', release_date: '2026-01-01',
        type: 'chat', reasoning: true, tool_call: true, structured_output: true, temperature: false,
        modalities: { input: ['text', 'image/jpeg'], output: ['text'] },
        limit: { context: 200000, input: 180000, output: 8192 },
        cost: { input: 3, output: 15, cache_read: 0.3 },
      },
      'claude-unknown': { id: 'claude-unknown', name: 'Claude Unknown', release_date: 'not-a-date', limit: { context: -1 } },
    },
  },
  'openai-compatible-example': {
    id: 'openai-compatible-example', name: 'Compatible Gateway', npm: '@ai-sdk/openai-compatible',
    api: 'https://gateway.example/v1', env: ['GATEWAY_API_KEY'],
    models: {
      'gateway/coder': { id: 'gateway/coder', name: 'Gateway Coder', tool_call: true, modalities: { input: ['text'], output: ['text'] } },
    },
  },
  openai: {
    id: 'openai', name: 'OpenAI', npm: '@ai-sdk/openai', env: [],
    models: { 'responses-model': { id: 'responses-model', name: 'Responses Model' } },
  },
  malformed: { id: 'not-the-key', name: 'Must be skipped', npm: '@ai-sdk/anthropic', models: { x: { id: 'x', name: 'x' } } },
}

test('14J-D12 registers the public catalogue routes and typed SDK paths', () => {
  assert.deepEqual(API_ROUTES.find(route => route.id === 'provider-catalog.list'), {
    id: 'provider-catalog.list', method: 'GET', path: '/api/v1/providers/catalog',
  })
  assert.deepEqual(API_ROUTES.find(route => route.id === 'provider-catalog.models.list'), {
    id: 'provider-catalog.models.list', method: 'GET', path: '/api/v1/providers/catalog/:providerId/models',
  })
  assert.ok(CLIENT_ROUTE_IDS.includes('provider-catalog.list'))
  assert.ok(CLIENT_ROUTE_IDS.includes('provider-catalog.models.list'))
  assert.equal(apiPath.publicProviderCatalog({ query: 'claude 4', limit: 20 }), '/api/v1/providers/catalog?q=claude+4&limit=20')
  assert.equal(apiPath.publicProviderCatalogModels('anthropic', { query: 'sonnet', refresh: true }), '/api/v1/providers/catalog/anthropic/models?q=sonnet&refresh=1')
})

test('14J-D12 normalizes public metadata and maps only explicitly supported SDK shapes', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-public-catalog-normalize-'))
  let calls = 0
  const service = createPublicProviderCatalogService({
    home,
    fetch: async url => { calls++; assert.equal(String(url), 'https://models.dev/api.json'); return response(providerCatalog) },
  })
  try {
    const providers = await service.get({ limit: 20 })
    assert.equal(calls, 1)
    assert.equal(providers.source, 'models.dev')
    assert.equal(providers.cacheStatus, 'updated')
    assert.equal(providers.total, 3)
    assert.deepEqual(providers.providers.map(provider => provider.id), ['anthropic', 'openai-compatible-example', 'openai'])
    const anthropic = providers.providers.find(provider => provider.id === 'anthropic')
    assert.equal(anthropic.matchingAdapterId, 'anthropic')
    assert.equal(anthropic.matchingModelCount, 2)
    assert.equal(providers.providers.find(provider => provider.id === 'openai').adapterSupport, 'unsupported')
    const models = await service.get({ providerId: 'anthropic' })
    assert.equal(models.total, 2)
    const claude = models.models.find(model => model.id === 'claude-example')
    assert.equal(claude.matchingAdapterId, 'anthropic')
    assert.deepEqual(claude.capabilities, { tools: true, reasoning: true, structuredOutput: true, temperature: false, vision: true })
    assert.deepEqual(claude.modalities, { input: ['text', 'image/jpeg'], output: ['text'] })
    assert.equal(claude.contextWindow, 200000)
    assert.equal(claude.outputTokens, 8192)
    assert.equal(claude.pricing.cacheReadPerMillion, 0.3)
    const unknown = await service.get({ providerId: 'openai' })
    assert.equal(unknown.models[0].adapterSupport, 'unsupported')
    assert.equal(unknown.models[0].matchingAdapterId, undefined)
    await assert.rejects(service.get({ providerId: '../anthropic' }), /Invalid public catalog provider ID/)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('14J-D12 uses a fresh cache and conditional ETag refresh without republishing changed metadata', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-public-catalog-etag-'))
  let now = 1_000_000
  const requests = []
  const service = createPublicProviderCatalogService({
    home,
    now: () => now,
    fetch: async (url, options) => {
      requests.push({ url: String(url), headers: options.headers })
      if (requests.length === 1) return response(providerCatalog, 200, { etag: '"catalog-v1"' })
      return response(undefined, 304, { etag: '"catalog-v1"' })
    },
  })
  try {
    const first = await service.get()
    assert.equal(first.cacheStatus, 'updated')
    const cached = await service.get()
    assert.equal(cached.cacheStatus, 'fresh')
    assert.equal(requests.length, 1)
    now += 5 * 60_000 + 1
    const refreshed = await service.get({ refresh: true })
    assert.equal(refreshed.cacheStatus, 'updated')
    assert.equal(refreshed.stale, false)
    assert.equal(requests[1].headers['if-none-match'], '"catalog-v1"')
    assert.equal(requests[1].url, 'https://models.dev/api.json')
    const again = await service.get()
    assert.equal(again.cacheStatus, 'fresh')
    assert.equal(requests.length, 2)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('14J-D12 persists an owner-only cache and serves stale metadata after an outage', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-public-catalog-stale-'))
  let now = 2_000_000
  const online = createPublicProviderCatalogService({ home, now: () => now, fetch: async () => response(providerCatalog) })
  try {
    const first = await online.get()
    assert.equal(first.cacheStatus, 'updated')
    const cachePath = path.join(home, '.termagent', 'cache', 'models-dev-v1.json')
    const cacheStat = await stat(cachePath)
    assert.equal(cacheStat.isFile(), true)
    if (process.platform !== 'win32') assert.equal(cacheStat.mode & 0o077, 0)
    const cache = JSON.parse(await readFile(cachePath, 'utf8'))
    assert.equal(cache.version, 1)
    assert.equal(cache.body.includes('gateway.example'), true)

    now += 6 * 60 * 60_000
    const offline = createPublicProviderCatalogService({ home, now: () => now, fetch: async () => { throw new Error('offline') } })
    const stale = await offline.get({ refresh: true })
    assert.equal(stale.cacheStatus, 'stale')
    assert.equal(stale.stale, true)
    assert.match(stale.warning, /last successful cached snapshot/)
    assert.equal(stale.providers.length, 3)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('14J-D12 rejects redirects, oversized, malformed and non-JSON responses without a cache', async t => {
  const cases = [
    ['redirect', async () => new Response('', { status: 302, headers: { location: 'https://attacker.example/catalog' } }), /redirected unexpectedly/],
    ['oversized', async () => new Response(' '.repeat(8 * 1024 * 1024 + 1), { headers: { 'content-type': 'application/json' } }), /too large/],
    ['malformed JSON', async () => new Response('{oops', { headers: { 'content-type': 'application/json' } }), /malformed JSON/],
    ['wrong content type', async () => new Response('{}', { headers: { 'content-type': 'text/html' } }), /non-JSON/],
    ['invalid top-level shape', async () => response([]), /invalid top-level shape/],
  ]
  for (const [name, fetcher, matcher] of cases) {
    await t.test(name, async () => {
      const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-public-catalog-invalid-'))
      try {
        const service = createPublicProviderCatalogService({ home, fetch: fetcher })
        await assert.rejects(service.get(), matcher)
      } finally { await rm(home, { recursive: true, force: true }) }
    })
  }
})

test('14J-D12 rejects catalog cancellations instead of masking them with stale cache', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-public-catalog-cancel-'))
  const service = createPublicProviderCatalogService({ home, fetch: async (_url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
  }) })
  const controller = new AbortController()
  controller.abort(new Error('cancelled by caller'))
  try {
    await assert.rejects(service.get({ signal: controller.signal }), /cancelled by caller/)
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('14J-D12 typed client uses provider:read public catalogue routes', async () => {
  const observed = []
  const client = new TermAgentClient({
    baseUrl: 'https://termagent.example', token: 'paired-device-token',
    fetch: async (url, options) => {
      observed.push({ url: String(url), options })
      return response({ source: 'models.dev', fetchedAt: 10, cacheStatus: 'fresh', stale: false, total: 0, offset: 0, limit: 20, providers: [] })
    },
  })
  await client.getPublicProviderCatalog({ query: 'anthropic', limit: 20 })
  await client.getPublicProviderCatalogModels('anthropic', { query: 'sonnet' })
  assert.equal(observed[0].url, 'https://termagent.example/api/v1/providers/catalog?q=anthropic&limit=20')
  assert.equal(observed[1].url, 'https://termagent.example/api/v1/providers/catalog/anthropic/models?q=sonnet')
  for (const item of observed) assert.equal(item.options.headers.get('authorization'), 'Bearer paired-device-token')
})

test('14J-D12 HTTP endpoint requires provider:read and returns catalogue metadata without provider secrets', async t => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd12-cwd-'))
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd12-home-'))
  const previous = Object.fromEntries(['HOME', 'TERMAGENT_PROVIDER', 'TERMAGENT_API_KEY', 'TERMAGENT_MODEL', 'TERMAGENT_BASE_URL', 'TERMAGENT_APPROVALS']
    .map(key => [key, process.env[key]]))
  let runtime
  let server
  const originalFetch = global.fetch
  process.env.HOME = home
  process.env.TERMAGENT_PROVIDER = 'openai-compatible'
  process.env.TERMAGENT_API_KEY = 'catalog-http-secret'
  process.env.TERMAGENT_MODEL = 'default-model'
  process.env.TERMAGENT_BASE_URL = 'https://models.example/v1'
  process.env.TERMAGENT_APPROVALS = 'auto'
  global.fetch = async url => {
    assert.equal(String(url), 'https://models.dev/api.json')
    return response(providerCatalog)
  }
  try {
    const { createRuntime } = await import('../dist/server/runtime.js')
    const { startServer } = await import('../dist/server/http.js')
    runtime = await createRuntime(cwd)
    server = await startServer(runtime, { host: '127.0.0.1', port: 0, token: 'catalog-http-token' })
    const origin = `http://127.0.0.1:${server.address().port}`
    let result = await httpRequest(origin, '/api/v1/providers/catalog')
    assert.equal(result.status, 401)
    result = await httpRequest(origin, '/api/v1/providers/catalog', 'catalog-http-token')
    assert.equal(result.status, 200, result.body)
    const payload = JSON.parse(result.body)
    assert.equal(payload.source, 'models.dev')
    assert.equal(payload.providers.length, 3)
    assert.equal(result.body.includes('private-'), false)
    result = await httpRequest(origin, '/api/v1/providers/catalog/anthropic/models?q=claude', 'catalog-http-token')
    assert.equal(result.status, 200, result.body)
    assert.deepEqual(JSON.parse(result.body).models.map(model => model.id), ['claude-example', 'claude-unknown'])
    assert.equal(result.body.includes('ANTHROPIC_API_KEY'), false)
  } finally {
    global.fetch = originalFetch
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
