import test from 'node:test'
import assert from 'node:assert/strict'
import { GoogleVertexPlatformClient } from '../dist/providers/google-vertex-platform.js'
import { isRetryableError, retryDelay } from '../dist/util/retry.js'

const originalFetch = global.fetch

function json(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function vertexConfig(overrides = {}) {
  return {
    descriptorId: 'google-vertex-gemini',
    adapterId: 'gemini',
    protocol: 'gemini-native',
    authMethod: 'cloud-identity',
    baseUrl: 'https://aiplatform.googleapis.com',
    model: 'gemini-2.5-flash',
    vertexProject: 'd17-google-project',
    vertexLocation: 'us-central1',
    resolveAuthToken: async signal => {
      if (signal?.aborted) throw signal.reason
      return 'ya29.d17-test-token'
    },
    ...overrides,
  }
}

test('14J-D17 retry classification includes network-path errors but excludes cancellation and unsafe partial output', () => {
  assert.equal(isRetryableError(Object.assign(new Error('network is down'), { code: 'ENETDOWN' })), true)
  assert.equal(isRetryableError(Object.assign(new Error('socket closed'), { code: 'UND_ERR_SOCKET' })), true)
  assert.equal(isRetryableError(Object.assign(new Error('cancelled'), { name: 'AbortError' })), false)
  assert.equal(isRetryableError(Object.assign(new Error('partial output'), { safeToRetry: false })), false)
  assert.equal(retryDelay(1, 60_000, 0), 60_000)
  assert.equal(retryDelay(1, 60 * 60_000, 0), 15 * 60_000)
})

test('14J-D17 Vertex read requests retry throttling responses and preserve Retry-After metadata', async () => {
  let calls = 0
  global.fetch = async () => {
    calls += 1
    if (calls === 1) return json({ error: { message: 'quota temporarily exceeded' } }, 429, { 'retry-after': '0' })
    return json({ endpoints: [] })
  }
  try {
    const client = new GoogleVertexPlatformClient(vertexConfig())
    const result = await client.listEndpoints()
    assert.deepEqual(result.endpoints, [])
    assert.equal(calls, 2)
  } finally {
    global.fetch = originalFetch
  }
})

test('14J-D17 Vertex read requests retry transient socket failures', async () => {
  let calls = 0
  global.fetch = async () => {
    calls += 1
    if (calls === 1) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
    return json({ endpoints: [] })
  }
  try {
    const client = new GoogleVertexPlatformClient(vertexConfig())
    const result = await client.listEndpoints()
    assert.deepEqual(result.endpoints, [])
    assert.equal(calls, 2)
  } finally {
    global.fetch = originalFetch
  }
})

test('14J-D17 Vertex read retries reacquire ADC credentials for each physical attempt', async () => {
  let tokenCalls = 0
  const authorizationHeaders = []
  let fetchCalls = 0
  global.fetch = async (_url, options) => {
    fetchCalls += 1
    authorizationHeaders.push(options.headers.authorization)
    if (fetchCalls === 1) return json({ error: { message: 'quota temporarily exceeded' } }, 429, { 'retry-after': '0' })
    return json({ endpoints: [] })
  }
  try {
    const client = new GoogleVertexPlatformClient(vertexConfig({
      resolveAuthToken: async () => `ya29.d17-token-${++tokenCalls}`,
    }))
    const result = await client.listEndpoints()
    assert.deepEqual(result.endpoints, [])
    assert.equal(tokenCalls, 2)
    assert.deepEqual(authorizationHeaders, ['Bearer ya29.d17-token-1', 'Bearer ya29.d17-token-2'])
  } finally {
    global.fetch = originalFetch
  }
})

test('14J-D17 Vertex read retries stay bounded and expose the final response headers', async () => {
  let calls = 0
  global.fetch = async () => {
    calls += 1
    return json({ error: { message: 'quota temporarily exceeded' } }, 429, {
      'retry-after': '0',
      'x-request-id': 'vertex-request-d17',
    })
  }
  try {
    const client = new GoogleVertexPlatformClient(vertexConfig())
    await assert.rejects(client.listEndpoints(), error => {
      assert.equal(error.status, 429)
      assert.equal(error.retryAfterMs, 0)
      assert.equal(error.headers['x-request-id'], 'vertex-request-d17')
      return true
    })
    assert.equal(calls, 3)
  } finally {
    global.fetch = originalFetch
  }
})

test('14J-D17 Vertex read retry backoff is cancelled without an extra request', async () => {
  const controller = new AbortController()
  let calls = 0
  global.fetch = async () => {
    calls += 1
    return json({ error: { message: 'quota temporarily exceeded' } }, 429, { 'retry-after': '60' })
  }
  try {
    const client = new GoogleVertexPlatformClient(vertexConfig())
    const pending = client.listEndpoints(controller.signal)
    setTimeout(() => controller.abort(), 25)
    await assert.rejects(pending, error => error?.code === 'ABORT_ERR')
    assert.equal(calls, 1)
  } finally {
    global.fetch = originalFetch
  }
})

test('14J-D17 Vertex does not replay billable embeddings or mutations after a transient response', async () => {
  const requests = []
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), method: options.method })
    return json({ error: { message: 'temporary overload' } }, 503, { 'retry-after': '0' })
  }
  try {
    const client = new GoogleVertexPlatformClient(vertexConfig())
    await assert.rejects(client.embed({ texts: ['billable request'] }), /Provider HTTP 503/)
    await assert.rejects(client.createEndpoint({ displayName: 'no-replay' }), /Provider HTTP 503/)
    assert.deepEqual(requests.map(request => request.method), ['POST', 'POST'])
  } finally {
    global.fetch = originalFetch
  }
})
