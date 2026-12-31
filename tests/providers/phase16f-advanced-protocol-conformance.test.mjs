import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  OpenAICompatibleProvider,
  buildOpenAICompatibleRequest,
} from '../../dist/providers/openai-compatible.js'
import {
  AnthropicProvider,
  buildAnthropicRequest,
} from '../../dist/providers/anthropic.js'
import {
  GeminiProvider,
  buildGeminiRequest,
} from '../../dist/providers/gemini.js'
import {
  buildBedrockConverseRequest,
} from '../../dist/providers/bedrock.js'
import {
  getProviderDescriptor,
  resolveCloudflareApiKey,
  resolveCloudflareEndpoint,
} from '../../dist/providers/registry.js'
import {
  ProviderHttpError,
  classifyProviderError,
  isCertificateFailure,
} from '../../dist/providers/errors.js'
import {
  ANTHROPIC_MIN_THINKING_BUDGET,
  GEMINI_MIN_THINKING_BUDGET,
  fitThinkingBudget,
  planCacheBreakpoints,
  resolveGatewayExplicitCache,
  validateGeminiCachedContent,
  validateResponseFormat,
} from '../../dist/providers/cache-policy.js'
import {
  HTTP_CASSETTE_SCHEMA,
  REDACTED_VALUE,
  createRecordingFetch,
  createReplayFetch,
} from '../../dist/providers/recorder.js'
import {
  ProjectKnowledgeStore,
  formatKnowledgeContext,
  truncateKnowledgeText,
} from '../../dist/context/knowledge.js'
import {
  collectProviderEvents,
  createToolSchema,
  fragmentedSseResponse,
} from './adapter-conformance-harness.mjs'

const SAMPLE_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    passed: { type: 'boolean' },
  },
  required: ['summary', 'passed'],
  additionalProperties: false,
}

const SAMPLE_MESSAGES = [
  { role: 'system', content: 'You are a precise coding assistant.' },
  { role: 'user', content: 'Inspect src/app.ts and return JSON.' },
]

test('OpenCode gap closure: Cloudflare AI Gateway, account/gateway placeholder auto-resolution, and env token order', () => {
  const gateway = getProviderDescriptor('cloudflare-ai-gateway')
  assert.ok(gateway)
  assert.equal(gateway.vendorId, 'cloudflare')
  assert.equal(gateway.gatewayId, 'cloudflare-ai-gateway')
  assert.equal(gateway.protocol, 'openai-chat-completions')

  const workersUrl = resolveCloudflareEndpoint(
    'cloudflare-workers-ai',
    'https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1',
    { env: { CLOUDFLARE_ACCOUNT_ID: 'acc_1234567890abcdef' } },
  )
  assert.equal(workersUrl, 'https://api.cloudflare.com/client/v4/accounts/acc_1234567890abcdef/ai/v1')

  const gatewayUrl = resolveCloudflareEndpoint(
    'cloudflare-ai-gateway',
    gateway.defaultBaseUrl,
    { env: { CLOUDFLARE_ACCOUNT_ID: 'acc_1234567890abcdef', CLOUDFLARE_GATEWAY_ID: 'my-gw' } },
  )
  assert.equal(gatewayUrl, 'https://gateway.ai.cloudflare.com/v1/acc_1234567890abcdef/my-gw/compat')

  // Reject path traversal / injection in account or gateway IDs
  assert.throws(
    () => resolveCloudflareEndpoint(
      'cloudflare-workers-ai',
      'https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1',
      { env: { CLOUDFLARE_ACCOUNT_ID: '../evil' } },
    ),
    /Invalid Cloudflare Account ID/,
  )

  assert.equal(
    resolveCloudflareApiKey({ CLOUDFLARE_API_TOKEN: 'tok3', CLOUDFLARE_WORKERS_AI_TOKEN: 'tok2', CLOUDFLARE_API_KEY: 'tok1' }),
    'tok1',
  )
  assert.equal(
    resolveCloudflareApiKey({ CLOUDFLARE_API_TOKEN: 'tok3', CLOUDFLARE_WORKERS_AI_TOKEN: 'tok2' }),
    'tok2',
  )
  assert.equal(
    resolveCloudflareApiKey({ CLOUDFLARE_API_TOKEN: 'tok3' }),
    'tok3',
  )
})

test('OpenCode gap closure: TLS certificate errors, x-should-retry header, and content_filter classification', () => {
  const certCause = Object.assign(new Error('self-signed certificate in certificate chain'), {
    code: 'SELF_SIGNED_CERT_IN_CHAIN',
  })
  const wrappedFetchErr = Object.assign(new Error('fetch failed'), { cause: certCause })
  assert.equal(isCertificateFailure(wrappedFetchErr), true)
  const certClass = classifyProviderError(wrappedFetchErr)
  assert.equal(certClass.category, 'certificate')
  assert.equal(certClass.retryable, false)
  assert.equal(certClass.fallbackEligible, false)

  const suppressRetry = new ProviderHttpError(503, 'Service unavailable', { 'x-should-retry': 'false' })
  const suppressClass = classifyProviderError(suppressRetry)
  assert.equal(suppressClass.category, 'server')
  assert.equal(suppressClass.retryable, false)
  assert.equal(suppressClass.fallbackEligible, false)

  const forceRetry = new ProviderHttpError(409, 'Lock conflict', { 'x-should-retry': 'true' })
  const forceClass = classifyProviderError(forceRetry)
  assert.equal(forceClass.retryable, true)
  assert.equal(forceClass.fallbackEligible, true)

  const filterErr = new ProviderHttpError(400, '{"error":{"code":"content_filter","message":"Blocked by safety"}}')
  const filterClass = classifyProviderError(filterErr)
  assert.equal(filterClass.category, 'content_filter')
  assert.equal(filterClass.retryable, false)
  assert.equal(filterClass.fallbackEligible, false)
})

test('OpenCode gap closure: KnowledgeStore dedupeByTitle and bounded head+tail context formatting', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-16f-know-'))
  try {
    const store = new ProjectKnowledgeStore(root)
    const first = await store.save({
      kind: 'convention',
      title: 'Zero production dependencies',
      content: 'Use Node 22 built-ins only.',
      dedupeByTitle: true,
    })
    const second = await store.save({
      kind: 'convention',
      title: 'zero production dependencies',
      content: 'Use Node 22 built-ins only; never add native deps without review.',
      dedupeByTitle: true,
    })
    assert.equal(second.id, first.id)
    assert.equal((await store.list()).length, 1)

    const longText = 'A'.repeat(200) + 'MIDDLE' + 'Z'.repeat(200)
    const truncated = truncateKnowledgeText(longText, 120)
    assert.ok(truncated.includes('\n[cut]\n'))
    assert.ok(truncated.length <= 125)

    const formatted = formatKnowledgeContext([second], { maxTotalChars: 400, maxEntryChars: 120 })
    assert.ok(formatted.toLowerCase().includes('zero production dependencies'))
    assert.ok(formatted.includes(`id=${first.id}`))
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('Phase 16F differential conformance: structured output lowering across all 4 protocol adapters', () => {
  const responseFormat = {
    type: 'json_schema',
    name: 'audit_result',
    description: 'Structured audit response',
    schema: SAMPLE_SCHEMA,
    strict: true,
  }
  const tools = createToolSchema()

  // Empty tools array must be omitted (Cloudflare Workers AI rejects tools: [])
  const oaNoTools = buildOpenAICompatibleRequest({
    model: '@cf/qwen/qwen3.8-27b',
    baseUrl: 'https://api.cloudflare.com/client/v4/accounts/acc_1234567890abcdef/ai/v1',
  }, SAMPLE_MESSAGES, [])
  assert.equal('tools' in oaNoTools, false)

  // OpenAI-compatible
  const oaBody = buildOpenAICompatibleRequest({
    model: 'gpt-4.1',
    baseUrl: 'https://api.openai.com/v1',
    responseFormat,
  }, SAMPLE_MESSAGES, tools)
  assert.deepEqual(oaBody.response_format, {
    type: 'json_schema',
    json_schema: {
      name: 'audit_result',
      description: 'Structured audit response',
      schema: SAMPLE_SCHEMA,
      strict: true,
    },
  })

  // Anthropic Messages
  const anBody = buildAnthropicRequest({
    model: 'claude-sonnet-4-6',
    baseUrl: 'https://api.anthropic.com/v1',
    responseFormat,
  }, SAMPLE_MESSAGES, tools)
  assert.deepEqual(anBody.output_config, {
    format: { type: 'json_schema', schema: SAMPLE_SCHEMA },
  })

  // Gemini Native
  const gmBody = buildGeminiRequest({
    model: 'gemini-2.5-pro',
    baseUrl: 'https://generativelanguage.googleapis.com',
    responseFormat,
  }, SAMPLE_MESSAGES, tools)
  assert.equal(gmBody.generationConfig.responseMimeType, 'application/json')
  assert.deepEqual(gmBody.generationConfig.responseJsonSchema, SAMPLE_SCHEMA)

  // AWS Bedrock Converse
  const brBody = buildBedrockConverseRequest({
    model: 'anthropic.claude-sonnet-4-6-v1:0',
    baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com',
    responseFormat,
  }, SAMPLE_MESSAGES, tools)
  assert.deepEqual(brBody.outputConfig, {
    textFormat: {
      type: 'json_schema',
      structure: {
        jsonSchema: {
          name: 'audit_result',
          description: 'Structured audit response',
          schema: JSON.stringify(SAMPLE_SCHEMA),
        },
      },
    },
  })

  // Validation rejects invalid schema names and non-object schemas
  assert.throws(() => validateResponseFormat({ type: 'json_schema', name: 'bad name!', schema: {} }), /Invalid responseFormat\.name/)
  assert.throws(() => validateResponseFormat({ type: 'json_schema', name: 'ok', schema: [] }), /plain JSON Schema object/)
})

test('Phase 16F differential conformance: prompt caching policy, 4-breakpoint cap, and gateway capability', () => {
  const tools = createToolSchema()

  // Gateway cache detection adapted from OpenCode
  assert.deepEqual(resolveGatewayExplicitCache('anthropic/claude-sonnet-4-6')?.targets, ['tools', 'system', 'messages'])
  assert.deepEqual(resolveGatewayExplicitCache('qwen/qwen3-coder')?.targets, ['system', 'messages'])
  assert.equal(resolveGatewayExplicitCache('openai/gpt-4.1'), undefined)

  // Anthropic lowers tools + system + tail message within 4-breakpoint cap
  const anBody = buildAnthropicRequest({
    model: 'claude-sonnet-4-6',
    baseUrl: 'https://api.anthropic.com/v1',
    cache: { enabled: true, ttl: '1h' },
  }, SAMPLE_MESSAGES, tools)
  assert.equal(anBody.tools[0].cache_control.type, 'ephemeral')
  assert.equal(anBody.tools[0].cache_control.ttl, '1h')
  assert.equal(anBody.system[0].cache_control.type, 'ephemeral')
  assert.equal(anBody.messages[0].content[0].cache_control.type, 'ephemeral')

  // OpenAI-compatible lowers prompt_cache_key and gateway inline cache_control for anthropic/*
  const oaBody = buildOpenAICompatibleRequest({
    model: 'anthropic/claude-sonnet-4-6',
    baseUrl: 'https://openrouter.ai/api/v1',
    cache: { enabled: true, ttl: '5m', promptCacheKey: 'termagent-session-1' },
  }, SAMPLE_MESSAGES, tools)
  assert.equal(oaBody.prompt_cache_key, 'termagent-session-1')
  assert.equal(oaBody.tools[0].cache_control.type, 'ephemeral')
  assert.equal(oaBody.messages[0].content[0].cache_control.type, 'ephemeral')

  // Gemini validates and attaches cachedContent
  const gmBody = buildGeminiRequest({
    model: 'gemini-2.5-pro',
    baseUrl: 'https://generativelanguage.googleapis.com',
    cache: { cachedContent: 'cachedContents/ctx_abc123' },
  }, SAMPLE_MESSAGES, tools)
  assert.equal(gmBody.cachedContent, 'cachedContents/ctx_abc123')
  assert.throws(() => validateGeminiCachedContent('../bad/path'), /Invalid Gemini cachedContent/)

  // Bedrock Converse honors canonical cfg.cache
  const brBody = buildBedrockConverseRequest({
    model: 'anthropic.claude-sonnet-4-6',
    baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com',
    cache: { enabled: true, ttl: '5m' },
  }, SAMPLE_MESSAGES, tools)
  assert.ok(Array.isArray(brBody.system) && brBody.system.some(block => block.cachePoint?.type === 'default'))

  // Breakpoint planner strictly respects remaining budget
  const tightPlan = planCacheBreakpoints({
    policy: { enabled: true, maxBreakpoints: 4 },
    toolCount: 1,
    systemCount: 2,
    messageRoles: ['user', 'assistant', 'user'],
    existingHintCount: 3,
  })
  assert.ok(tightPlan)
  assert.equal(tightPlan.markLastTool, true)
  assert.equal(tightPlan.systemIndices.length, 0)
  assert.equal(tightPlan.messageIndices.length, 0)
})

test('Phase 16F differential conformance: thinking budget fitting and adaptive/disabled modes', () => {
  assert.equal(fitThinkingBudget(8192, 4096, ANTHROPIC_MIN_THINKING_BUDGET), 4095)
  assert.equal(fitThinkingBudget(2048, 1024, ANTHROPIC_MIN_THINKING_BUDGET), undefined)
  assert.equal(fitThinkingBudget(4096, 16384, GEMINI_MIN_THINKING_BUDGET), 4096)

  // Anthropic high effort with default 4096 maxTokens clamps safely to 4095 (never >= max_tokens!)
  const anClamped = buildAnthropicRequest({
    model: 'claude-sonnet-4-5',
    baseUrl: 'https://api.anthropic.com/v1',
    reasoningEffort: 'high',
    maxOutputTokens: 4096,
  }, SAMPLE_MESSAGES, [])
  assert.deepEqual(anClamped.thinking, { type: 'enabled', budget_tokens: 4095 })

  // Anthropic adaptive thinking + effort + structured output merge cleanly into output_config
  const anAdaptive = buildAnthropicRequest({
    model: 'claude-sonnet-4-6',
    baseUrl: 'https://api.anthropic.com/v1',
    thinkingMode: 'adaptive',
    reasoningEffort: 'high',
    responseFormat: { type: 'json_schema', name: 'plan', schema: SAMPLE_SCHEMA },
  }, SAMPLE_MESSAGES, [])
  assert.deepEqual(anAdaptive.thinking, { type: 'adaptive' })
  assert.equal(anAdaptive.output_config.effort, 'high')
  assert.deepEqual(anAdaptive.output_config.format, { type: 'json_schema', schema: SAMPLE_SCHEMA })

  // Gemini sets includeThoughts: true and clamps budget; disabled sets thinkingBudget: 0
  const gmEnabled = buildGeminiRequest({
    model: 'gemini-2.5-pro',
    baseUrl: 'https://generativelanguage.googleapis.com',
    reasoningEffort: 'high',
    maxOutputTokens: 2048,
  }, SAMPLE_MESSAGES, [])
  assert.deepEqual(gmEnabled.generationConfig.thinkingConfig, { thinkingBudget: 2047, includeThoughts: true })

  const gmDisabled = buildGeminiRequest({
    model: 'gemini-2.5-pro',
    baseUrl: 'https://generativelanguage.googleapis.com',
    thinkingMode: 'disabled',
  }, SAMPLE_MESSAGES, [])
  assert.deepEqual(gmDisabled.generationConfig.thinkingConfig, { thinkingBudget: 0, includeThoughts: false })
})

test('Phase 16F deterministic HTTP cassette recorder/replay, secret redaction, and mismatch diffs', async () => {
  const originalFetch = globalThis.fetch
  try {
    // Live mock server simulating OpenAI-compatible, Anthropic, and Gemini SSE responses
    const mockFetch = async (url, init) => {
      const target = String(url)
      if (target.includes('/chat/completions')) {
        return fragmentedSseResponse([
          { choices: [{ delta: { content: '{"summary":"ok","passed":true}' }, finish_reason: 'stop' }] },
          { usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 } },
          '[DONE]',
        ])
      }
      if (target.includes('/messages')) {
        return fragmentedSseResponse([
          { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 5 } } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '{"summary":"ok","passed":true}' } },
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } },
        ])
      }
      return fragmentedSseResponse([
        {
          candidates: [{ content: { parts: [{ text: '{"summary":"ok","passed":true}' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 6, totalTokenCount: 17 },
        },
      ])
    }

    const recorder = createRecordingFetch(mockFetch, {
      metadata: { suite: 'phase16f-conformance' },
      redaction: { allowRequestHeaders: ['x-custom-trace'] },
    })
    globalThis.fetch = recorder.fetch

    const oaProvider = new OpenAICompatibleProvider({
      model: 'gpt-4.1',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-live-secret-token-123456',
      headers: { 'x-custom-trace': 'trace-oa' },
      responseFormat: { type: 'json_schema', name: 'audit', schema: SAMPLE_SCHEMA },
    })
    const anProvider = new AnthropicProvider({
      model: 'claude-sonnet-4-6',
      baseUrl: 'https://api.anthropic.com/v1',
      apiKey: 'sk-ant-secret-token-123456',
      headers: { 'x-custom-trace': 'trace-an' },
      cache: { enabled: true },
    })
    const gmProvider = new GeminiProvider({
      model: 'gemini-2.5-pro',
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKey: 'AIzaSySecretGeminiKey1234567890',
      headers: { 'x-custom-trace': 'trace-gm' },
      responseFormat: { type: 'json_schema', name: 'audit', schema: SAMPLE_SCHEMA },
    })

    const recordedOa = await collectProviderEvents(oaProvider, SAMPLE_MESSAGES)
    const recordedAn = await collectProviderEvents(anProvider, SAMPLE_MESSAGES)
    const recordedGm = await collectProviderEvents(gmProvider, SAMPLE_MESSAGES)

    // Verify cassette schema & zero leaked secrets in serialized JSON
    const cassette = recorder.cassette()
    assert.equal(cassette.schema, HTTP_CASSETTE_SCHEMA)
    assert.equal(cassette.interactions.length, 3)
    const serialized = JSON.stringify(cassette)
    assert.ok(!serialized.includes('sk-live-secret-token-123456'))
    assert.ok(!serialized.includes('sk-ant-secret-token-123456'))
    assert.ok(!serialized.includes('AIzaSySecretGeminiKey1234567890'))
    assert.equal(cassette.interactions[0].request.headers.authorization, REDACTED_VALUE)
    assert.equal(cassette.interactions[1].request.headers['x-api-key'], REDACTED_VALUE)
    assert.ok(cassette.interactions[2].request.url.includes('key=%5BREDACTED%5D'))
    assert.equal(cassette.interactions[1].request.headers['x-custom-trace'], 'trace-an')
    assert.equal(cassette.interactions[2].request.headers['x-custom-trace'], 'trace-gm')

    // Replay from JSON-parsed cassette and assert byte-for-byte identical normalized events
    const replayer = createReplayFetch(JSON.parse(serialized), {
      redaction: { allowRequestHeaders: ['x-custom-trace'] },
    })
    globalThis.fetch = replayer.fetch

    assert.deepEqual(await collectProviderEvents(oaProvider, SAMPLE_MESSAGES), recordedOa)
    assert.deepEqual(await collectProviderEvents(anProvider, SAMPLE_MESSAGES), recordedAn)
    assert.deepEqual(await collectProviderEvents(gmProvider, SAMPLE_MESSAGES), recordedGm)
    assert.equal(replayer.remaining(), 0)

    // Mutated request produces a readable field-level diff
    const mismatchReplayer = createReplayFetch(JSON.parse(serialized), {
      redaction: { allowRequestHeaders: ['x-custom-trace'] },
    })
    globalThis.fetch = mismatchReplayer.fetch
    const mutatedProvider = new OpenAICompatibleProvider({
      model: 'gpt-4.1-mini',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-different-key',
      headers: { 'x-custom-trace': 'trace-oa' },
      responseFormat: { type: 'json_schema', name: 'audit', schema: SAMPLE_SCHEMA },
    })
    await assert.rejects(
      () => collectProviderEvents(mutatedProvider, SAMPLE_MESSAGES),
      /Replay cassette request mismatch:[\s\S]*\$\.model expected "gpt-4\.1", received "gpt-4\.1-mini"/,
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})
