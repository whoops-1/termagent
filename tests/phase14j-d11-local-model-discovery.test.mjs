import test from 'node:test'
import assert from 'node:assert/strict'
import { createProvider, getProviderDescriptor, listProviderDescriptorCatalog } from '../dist/providers/registry.js'

const originalFetch = global.fetch
const signal = () => new AbortController().signal
const base = { model: 'manual-model', apiKey: 'local-discovery-secret' }

function useFetch(handler) {
  global.fetch = handler
  return () => { global.fetch = originalFetch }
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function createLocal(descriptorId, baseUrl, apiKey = undefined) {
  return createProvider({
    ...base,
    descriptorId,
    adapterId: 'openai-compatible',
    baseUrl,
    ...(apiKey === undefined ? { apiKey: undefined } : { apiKey }),
  })
}

test('14J-D11 registers trusted local-runtime discovery strategies and a standard llama.cpp endpoint', () => {
  const ollama = getProviderDescriptor('ollama')
  const lmstudio = getProviderDescriptor('lmstudio')
  const vllm = getProviderDescriptor('vllm')
  const llamaCpp = getProviderDescriptor('llama-cpp')
  assert.deepEqual(ollama.modelDiscovery, { strategy: 'ollama' })
  assert.deepEqual(lmstudio.modelDiscovery, { strategy: 'lmstudio' })
  assert.deepEqual(vllm.modelDiscovery, { strategy: 'vllm' })
  assert.equal(ollama.defaultBaseUrl, 'http://127.0.0.1:11434/v1')
  assert.equal(lmstudio.defaultBaseUrl, 'http://127.0.0.1:1234/v1')
  assert.equal(vllm.defaultBaseUrl, 'http://127.0.0.1:8000/v1')
  assert.equal(llamaCpp.defaultBaseUrl, 'http://127.0.0.1:8080/v1')
  assert.equal(llamaCpp.modelDiscovery, undefined)
  assert.ok(listProviderDescriptorCatalog().some(item => item.id === 'llama-cpp'))
})

test('14J-D11 Ollama reads tags and show metadata, filters non-completion models and reuses digest cache', async () => {
  const seen = []
  let digest = 'sha256:model-a-v1'
  const restore = useFetch(async (input, options) => {
    const url = new URL(input)
    seen.push({ method: options.method || 'GET', pathname: url.pathname, authorization: options.headers.authorization, body: options.body })
    if (url.pathname.endsWith('/api/tags')) {
      return json({ models: [
        { model: 'qwen3:8b', name: 'qwen3:8b', digest, size: 8 * 1024 ** 3, details: { format: 'gguf', family: 'qwen3', families: ['qwen3', 'transformer'], parameter_size: '8.2B', quantization_level: 'Q4_K_M' } },
        { model: 'nomic-embed-text', name: 'nomic-embed-text:latest', digest: 'sha256:embed', size: 1_000_000, details: { family: 'nomic-bert' } },
      ] })
    }
    assert.equal(url.pathname.endsWith('/api/show'), true)
    const model = JSON.parse(options.body).model
    if (model === 'qwen3:8b') {
      return json({ details: { family: 'qwen3' }, capabilities: ['completion', 'tools', 'vision'], model_info: { 'qwen3.context_length': 131072 } })
    }
    return json({ capabilities: ['embedding'], model_info: { 'nomic.context_length': 8192 } })
  })
  try {
    const adapter = createLocal('ollama', 'http://127.0.0.1:11434/d11-ollama-a/v1', 'ollama-secret')
    const first = await adapter.listModels(signal())
    assert.equal(first.length, 1)
    assert.deepEqual(first[0], {
      id: 'qwen3:8b', label: 'qwen3:8b', family: 'qwen3', families: ['qwen3', 'transformer'],
      format: 'gguf', sizeBytes: 8 * 1024 ** 3, parameterSize: '8.2B', quantizationLevel: 'Q4_K_M',
      contextWindow: 131072, capabilities: { tools: true, vision: true },
    })
    assert.equal(seen[0].pathname, '/d11-ollama-a/api/tags')
    assert.equal(seen.filter(item => item.pathname.endsWith('/api/show')).length, 2)
    assert.ok(seen.every(item => item.authorization === 'Bearer ollama-secret'))
    assert.ok(seen.filter(item => item.method === 'POST').every(item => item.body))
    assert.equal(JSON.stringify(first).includes('ollama-secret'), false)

    await adapter.listModels(signal())
    assert.equal(seen.filter(item => item.pathname.endsWith('/api/show')).length, 2, 'same tag digests reuse show metadata')

    digest = 'sha256:model-a-v2'
    await adapter.listModels(signal())
    assert.equal(seen.filter(item => item.pathname.endsWith('/api/show')).length, 3, 'changed digest refreshes only that model metadata')

    const rotated = createLocal('ollama', 'http://127.0.0.1:11434/d11-ollama-a/v1', 'rotated-credential')
    await rotated.listModels(signal())
    assert.equal(seen.filter(item => item.pathname.endsWith('/api/show')).length, 5, 'credential rotation cannot reuse prior account metadata')
  } finally { restore() }
})

test('14J-D11 LM Studio discovers LLM capabilities and effective loaded context without requiring a key', async () => {
  let observed
  const restore = useFetch(async (input, options) => {
    observed = { url: new URL(input), options }
    return json({ models: [
      { type: 'llm', key: 'meta/llama-3.1-8b', display_name: 'Llama 3.1 8B', architecture: 'llama', loaded_instances: [{ config: { context_length: 32768 } }, { config: { context_length: 16384 } }], max_context_length: 131072, capabilities: { vision: true, trained_for_tool_use: true } },
      { type: 'llm', key: 'deepseek-r1', display_name: 'DeepSeek R1', architecture: 'deepseek', loaded_instances: [], max_context_length: 65536, capabilities: { vision: false, trained_for_tool_use: false } },
      { type: 'embedding', key: 'nomic-embed', display_name: 'Nomic Embed', loaded_instances: [], max_context_length: 2048 },
    ] })
  })
  try {
    const adapter = createLocal('lmstudio', 'http://127.0.0.1:1234/d11-lmstudio/api/v1')
    const models = await adapter.listModels(signal())
    assert.equal(observed.url.pathname, '/d11-lmstudio/api/v1/models')
    assert.equal(observed.options.headers.authorization, undefined)
    assert.deepEqual(models.map(model => model.id), ['deepseek-r1', 'meta/llama-3.1-8b'])
    assert.equal(models.find(model => model.id === 'meta/llama-3.1-8b').contextWindow, 16384)
    assert.deepEqual(models.find(model => model.id === 'meta/llama-3.1-8b').capabilities, { tools: true, vision: true })
    assert.equal(models.find(model => model.id === 'deepseek-r1').contextWindow, 65536)
  } finally { restore() }
})

test('14J-D11 vLLM waits for health and reports only its own model inventory', async () => {
  const seen = []
  const restore = useFetch(async (input, options) => {
    const url = new URL(input)
    seen.push({ pathname: url.pathname, authorization: options.headers.authorization })
    if (url.pathname.endsWith('/health')) return new Response(null, { status: 200 })
    return json({ data: [
      { id: 'Qwen/Qwen3-Coder', owned_by: 'vllm', max_model_len: 65536 },
      { id: 'unknown-limit', owned_by: 'vllm', max_model_len: 0 },
      { id: 'foreign-model', owned_by: 'other', max_model_len: 4096 },
    ] })
  })
  try {
    const adapter = createLocal('vllm', 'http://127.0.0.1:8000/proxy/v1', 'vllm-secret')
    const models = await adapter.listModels(signal())
    assert.deepEqual(seen.map(item => item.pathname), ['/proxy/health', '/proxy/v1/models'])
    assert.ok(seen.every(item => item.authorization === 'Bearer vllm-secret'))
    assert.deepEqual(models.map(model => model.id), ['Qwen/Qwen3-Coder', 'unknown-limit'])
    assert.equal(models[0].contextWindow, 65536)
    assert.equal(models[0].capabilities, undefined, 'vLLM discovery must not guess tool capability')
    assert.equal(models[1].contextWindow, undefined)
  } finally { restore() }
})

test('14J-D11 llama.cpp uses the existing OpenAI-compatible /models discovery path', async () => {
  let observed
  const restore = useFetch(async (input, options) => {
    observed = { url: new URL(input), options }
    return json({ data: [{ id: 'local-coder', owned_by: 'llama.cpp' }] })
  })
  try {
    const descriptor = getProviderDescriptor('llama-cpp')
    const adapter = createLocal('llama-cpp', descriptor.defaultBaseUrl)
    const models = await adapter.listModels(signal())
    assert.equal(observed.url.pathname, '/v1/models')
    assert.equal(observed.options.headers.authorization, undefined)
    assert.deepEqual(models.map(model => model.id), ['local-coder'])
  } finally { restore() }
})

test('14J-D11 local strategies reject non-loopback HTTP and redirects before trusting response data', async t => {
  let calls = 0
  const restore = useFetch(async () => { calls++; return json({ models: [] }) })
  try {
    const remote = createLocal('ollama', 'http://192.168.1.22:11434/v1')
    await assert.rejects(remote.listModels(signal()), /requires HTTPS, or HTTP on a loopback endpoint/)
    assert.equal(calls, 0)
  } finally { restore() }

  await t.test('redirect response is rejected', async () => {
    const restoreRedirect = useFetch(async () => new Response('', { status: 302, headers: { location: 'http://127.0.0.1/private' } }))
    try {
      const adapter = createLocal('ollama', 'http://127.0.0.1:11434/v1')
      await assert.rejects(adapter.listModels(signal()), /redirect, which is not allowed/)
    } finally { restoreRedirect() }
  })
})

test('14J-D11 an aborted discovery cancels in-flight body reading and never returns a partial catalog', async () => {
  const controller = new AbortController()
  const restore = useFetch(async () => new Response(new ReadableStream({
    start() {},
    cancel() {},
  }), { status: 200, headers: { 'content-type': 'application/json' } }))
  try {
    const adapter = createLocal('lmstudio', 'http://127.0.0.1:1234/v1')
    const pending = adapter.listModels(controller.signal)
    setTimeout(() => controller.abort(new Error('test cancellation')), 20)
    await assert.rejects(pending, /test cancellation/)
  } finally { restore() }
})
