import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createProvider,
  getProviderAdapter,
  getProviderDescriptor,
  listProviderAdapters,
  listProviderDescriptors,
  registerProviderAdapter,
  registerProviderDescriptor,
  UnsupportedProviderAdapterError,
} from '../dist/providers/registry.js'
import { profileFromDraft } from '../dist/providers/manager.js'
import { sameChildProviderRoute } from '../dist/tasks/task-provider.js'

const base = { model: 'fixture-model', baseUrl: 'https://api.example.test/v1' }

test('14J-A registers the existing adapters with explicit protocol contracts', () => {
  const adapters = listProviderAdapters()
  assert.deepEqual(adapters.map(item => item.id).sort(), ['amazon-bedrock', 'anthropic', 'gemini', 'openai-compatible'])
  assert.equal(getProviderAdapter('openai-compatible').protocol, 'openai-chat-completions')
  assert.equal(getProviderAdapter('anthropic').protocol, 'anthropic-messages')
  assert.equal(getProviderAdapter('gemini').protocol, 'gemini-native')
  assert.equal(getProviderAdapter('amazon-bedrock').protocol, 'bedrock-converse')
  assert.deepEqual(listProviderDescriptors().map(item => item.id).sort(), ['amazon-bedrock', 'anthropic', 'azure-openai', 'cerebras', 'chutes', 'cloudflare-ai-gateway', 'cloudflare-workers-ai', 'cohere', 'deepseek', 'fireworks', 'gemini', 'google-vertex-anthropic', 'google-vertex-gemini', 'groq', 'huggingface', 'llama-cpp', 'lmstudio', 'mistral', 'moonshot', 'novita', 'nvidia', 'ollama', 'openai', 'openai-compatible', 'openrouter', 'perplexity', 'together', 'vllm', 'xai'])
  assert.equal(getProviderDescriptor('anthropic').vendorId, 'anthropic')
  assert.equal(getProviderDescriptor('gemini').vendorId, 'google')
})

test('14J-A preserves legacy adapter selectors and normalizes their explicit adapter/protocol fields', () => {
  const openai = createProvider({ ...base, provider: 'openai-compatible' })
  const anthropic = createProvider({ ...base, provider: 'anthropic' })
  const gemini = createProvider({ ...base, provider: 'gemini' })

  assert.equal(openai.id, 'openai-compatible')
  assert.equal(openai.config.adapterId, 'openai-compatible')
  assert.equal(openai.config.protocol, 'openai-chat-completions')
  assert.equal(anthropic.id, 'anthropic')
  assert.equal(anthropic.config.protocol, 'anthropic-messages')
  assert.equal(gemini.id, 'gemini')
  assert.equal(gemini.config.protocol, 'gemini-native')
})

test('14J-A rejects unknown legacy provider names instead of silently treating them as OpenAI-compatible', () => {
  assert.throws(
    () => createProvider({ ...base, provider: 'unknown-proprietary-wire-format' }),
    error => error instanceof UnsupportedProviderAdapterError
      && error.code === 'ERR_UNSUPPORTED_PROVIDER_ADAPTER'
      && error.adapterId === 'unknown-proprietary-wire-format'
      && error.supportedAdapters.includes('openai-compatible'),
  )
})

test('14J-A separates provider/vendor identity from an explicitly selected adapter', () => {
  const provider = createProvider({
    ...base,
    provider: 'deepseek',
    providerId: 'deepseek',
    vendorId: 'deepseek',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    descriptorId: 'openai-compatible',
  })

  assert.equal(provider.id, 'openai-compatible')
  assert.equal(provider.config.provider, 'deepseek')
  assert.equal(provider.config.providerId, 'deepseek')
  assert.equal(provider.config.vendorId, 'deepseek')
  assert.equal(provider.config.adapterId, 'openai-compatible')
})

test('14J-A validates profile protocol and provider-descriptor compatibility', () => {
  assert.throws(
    () => createProvider({ ...base, adapterId: 'anthropic', protocol: 'openai-chat-completions' }),
    /Provider protocol mismatch/,
  )
  assert.throws(
    () => createProvider({ ...base, provider: 'openai-compatible', descriptorId: 'not-registered' }),
    /Unknown provider descriptor/,
  )
  assert.throws(
    () => createProvider({ ...base, adapterId: 'anthropic', descriptorId: 'openai-compatible' }),
    /selects openai-compatible\/openai-chat-completions/,
  )
  assert.throws(
    () => createProvider({ ...base, adapterId: 'anthropic', descriptorId: 'anthropic', authMethod: 'oauth' }),
    /Authentication method "oauth" is not supported/,
  )
})

test('14J-A allows a custom adapter and provider descriptor to register without changing the factory', () => {
  const adapterId = 'phase14j-fixture-adapter'
  const descriptorId = 'phase14j-fixture-provider'
  let contractVersion = 1
  registerProviderAdapter({
    id: adapterId,
    label: 'Fixture Protocol',
    protocol: 'fixture-wire-v1',
    capabilities: {
      streaming: 'supported',
      toolCalls: 'optional',
      imageInput: 'unsupported',
      reasoning: 'unsupported',
      nativeTokenCounting: 'unsupported',
    },
  }, config => ({
    id: adapterId,
    adapterId,
    contractVersion,
    protocol: 'fixture-wire-v1',
    model: config.model,
    config,
    async *stream() { yield { type: 'done', finishReason: 'stop' } },
  }))
  registerProviderDescriptor({
    id: descriptorId,
    label: 'Fixture Gateway',
    kind: 'gateway',
    gatewayId: 'fixture-gateway',
    adapterId,
    protocol: 'fixture-wire-v1',
    authMethods: ['api-key'],
  })

  const provider = createProvider({
    ...base,
    provider: 'fixture-vendor',
    providerId: 'fixture-vendor',
    gatewayId: 'fixture-gateway',
    descriptorId,
    adapterId,
    protocol: 'fixture-wire-v1',
    authMethod: 'api-key',
  })
  assert.equal(provider.id, adapterId)
  assert.equal(provider.config.descriptorId, descriptorId)
  assert.equal(provider.config.protocol, 'fixture-wire-v1')
  assert.equal(getProviderAdapter(adapterId).id, adapterId)
  assert.equal(getProviderDescriptor(descriptorId).gatewayId, 'fixture-gateway')

  contractVersion = 0
  assert.throws(
    () => createProvider({ ...base, adapterId }),
    /instance contractVersion must equal 1/,
  )
})

test('14J-A registry rejects duplicate and inconsistent registrations', () => {
  assert.throws(
    () => registerProviderAdapter({
      id: 'openai-compatible', label: 'duplicate', protocol: 'openai-chat-completions',
      capabilities: { streaming: 'supported', toolCalls: 'supported', imageInput: 'optional', reasoning: 'optional', nativeTokenCounting: 'unsupported' },
    }, () => { throw new Error('must not replace') }),
    /Duplicate provider adapter ID/,
  )
  assert.throws(
    () => registerProviderDescriptor({
      id: 'anthropic', label: 'duplicate', kind: 'vendor', adapterId: 'anthropic',
      protocol: 'anthropic-messages', authMethods: ['api-key'],
    }),
    /Duplicate provider descriptor ID/,
  )
  assert.throws(
    () => registerProviderDescriptor({
      id: 'phase14j-invalid-protocol', label: 'Invalid', kind: 'custom', adapterId: 'anthropic',
      protocol: 'openai-chat-completions', authMethods: ['api-key'],
    }),
    /does not match adapter/,
  )
})

test('14J-A provider profile edits preserve hidden routing, capability and legacy profile metadata', () => {
  const existing = {
    provider: 'deepseek',
    providerId: 'deepseek',
    vendorId: 'deepseek',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    model: 'deepseek-chat',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    contextWindow: 64000,
    maxOutputTokens: 8192,
    variants: { careful: { reasoningEffort: 'high', maxTokens: 4096 } },
    extra: { enable_thinking: true },
    capabilities: { tools: true, reasoning: true },
    capabilityProvenance: { source: 'profile', observedAt: 1234 },
  }
  const next = profileFromDraft({
    name: 'deepseek', provider: 'deepseek', model: 'deepseek-chat-v2', baseUrl: 'https://api.deepseek.com/v1',
  }, existing)

  assert.equal(next.adapterId, 'openai-compatible')
  assert.equal(next.protocol, 'openai-chat-completions')
  assert.equal(next.vendorId, 'deepseek')
  assert.equal(next.apiKeyEnv, 'DEEPSEEK_API_KEY')
  assert.equal(next.contextWindow, 64000)
  assert.equal(next.maxOutputTokens, 8192)
  assert.deepEqual(next.variants, existing.variants)
  assert.deepEqual(next.extra, existing.extra)
  assert.deepEqual(next.capabilities, existing.capabilities)
  assert.deepEqual(next.capabilityProvenance, existing.capabilityProvenance)
  assert.equal(next.model, 'deepseek-chat-v2')
})

test('14J-A child-route identity includes descriptor and adapter selection', () => {
  const baseRoute = { provider: 'gateway', model: 'm', baseUrl: 'https://gateway.example/v1', adapterId: 'openai-compatible', protocol: 'openai-chat-completions' }
  assert.equal(sameChildProviderRoute(baseRoute, { ...baseRoute }), true)
  assert.equal(sameChildProviderRoute(baseRoute, { ...baseRoute, adapterId: 'anthropic', protocol: 'anthropic-messages' }), false)
  assert.equal(sameChildProviderRoute(baseRoute, { ...baseRoute, descriptorId: 'specialized-gateway' }), false)
  assert.equal(sameChildProviderRoute(baseRoute, { ...baseRoute, vendorId: 'vendor-two' }), false)
})

test('14J-A runtime registry validation rejects malformed adapter and auth contracts', () => {
  assert.throws(
    () => registerProviderAdapter({
      id: 'phase14j-bad-capability', label: 'Bad', protocol: 'bad-v1',
      capabilities: { streaming: 'sometimes', toolCalls: 'supported', imageInput: 'unsupported', reasoning: 'unsupported', nativeTokenCounting: 'unsupported' },
    }, () => { throw new Error('must not register') }),
    /invalid streaming capability value/,
  )
  assert.throws(
    () => registerProviderAdapter({
      id: 'phase14j-no-factory', label: 'Bad factory', protocol: 'bad-factory-v1',
      capabilities: { streaming: 'unsupported', toolCalls: 'unsupported', imageInput: 'unsupported', reasoning: 'unsupported', nativeTokenCounting: 'unsupported' },
    }, undefined),
    /requires a factory function/,
  )
  assert.throws(
    () => registerProviderDescriptor({
      id: 'phase14j-no-auth', label: 'No auth declared', kind: 'custom', adapterId: 'openai-compatible',
      protocol: 'openai-chat-completions', authMethods: [],
    }),
    /must declare at least one authentication method/,
  )
  assert.throws(
    () => registerProviderDescriptor({
      id: 'phase14j-bad-auth', label: 'Bad auth', kind: 'custom', adapterId: 'openai-compatible',
      protocol: 'openai-chat-completions', authMethods: ['magic-token'],
    }),
    /unsupported authentication method/,
  )
})

test('14J-A provider profile descriptor switching clears stale vendor identity but preserves unrelated settings', () => {
  const existing = {
    provider: 'anthropic', descriptorId: 'anthropic', adapterId: 'anthropic', protocol: 'anthropic-messages',
    providerId: 'anthropic', vendorId: 'anthropic', model: 'claude', baseUrl: 'https://api.anthropic.com/v1',
    apiKeyEnv: 'ANTHROPIC_API_KEY', headers: { 'x-tenant': 'team-a' }, extra: { custom: true },
  }
  const switched = profileFromDraft({
    name: 'primary', provider: 'openai-compatible', model: 'gpt-test', baseUrl: 'https://gateway.example/v1',
  }, existing)
  assert.equal(switched.adapterId, 'openai-compatible')
  assert.equal(switched.descriptorId, 'openai-compatible')
  assert.equal(switched.vendorId, undefined)
  assert.equal(switched.providerId, 'primary')
  assert.equal(switched.apiKeyEnv, 'ANTHROPIC_API_KEY')
  assert.deepEqual(switched.headers, { 'x-tenant': 'team-a' })
  assert.deepEqual(switched.extra, { custom: true })
})

test('14J-A child route comparison distinguishes account, auth and route metadata changes', () => {
  const baseRoute = {
    provider: 'gateway', model: 'm', baseUrl: 'https://gateway.example/v1', adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions', descriptorId: 'openai-compatible', authMethod: 'api-key',
    accountId: 'account-a', credentialRef: 'credential-a', headers: { 'x-tenant': 'one', 'x-route': 'fast' },
    extra: { enable_thinking: true }, capabilities: { tools: true }, variant: 'reasoning-high',
  }
  assert.equal(sameChildProviderRoute(baseRoute, { ...baseRoute }), true)
  assert.equal(sameChildProviderRoute(baseRoute, { ...baseRoute, accountId: 'account-b' }), false)
  assert.equal(sameChildProviderRoute(baseRoute, { ...baseRoute, credentialRef: 'credential-b' }), false)
  assert.equal(sameChildProviderRoute(baseRoute, { ...baseRoute, authMethod: 'oauth' }), false)
  assert.equal(sameChildProviderRoute(baseRoute, { ...baseRoute, headers: { 'x-route': 'fast', 'x-tenant': 'one' } }), true)
  assert.equal(sameChildProviderRoute(baseRoute, { ...baseRoute, extra: { enable_thinking: false } }), false)
  assert.equal(sameChildProviderRoute(baseRoute, { ...baseRoute, variant: 'reasoning-low' }), false)
})


test('14J-A child provider snapshots fail closed on credential-bearing custom headers', async () => {
  const { childProviderSnapshot } = await import('../dist/tasks/task-provider.js')
  const provider = createProvider({ ...base, provider: 'openai-compatible', headers: { 'x-tenant': 'safe' } })
  const snapshot = childProviderSnapshot(provider)
  assert.deepEqual(snapshot.config.headers, { 'x-tenant': 'safe' })
  assert.throws(
    () => childProviderSnapshot({
      ...provider,
      config: { ...provider.config, headers: { Authorization: 'Bearer raw-secret' } },
    }),
    /credential-bearing custom header.*Use the provider API-key\/environment credential fields/,
  )
  assert.throws(
    () => childProviderSnapshot({
      ...provider,
      config: { ...provider.config, headers: { 'X-Goog-API-Key': 'raw-secret' } },
    }),
    /credential-bearing custom header/,
  )
})
