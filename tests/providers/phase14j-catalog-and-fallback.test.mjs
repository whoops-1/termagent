import test from 'node:test'
import assert from 'node:assert/strict'
import {
  listProviderDescriptors,
  listProviderDescriptorCatalog,
  getProviderDescriptor,
  createProvider,
  validateProviderEndpoint,
  UnsupportedProviderAdapterError,
} from '../../dist/providers/registry.js'
import {
  classifyProviderError,
  redactProviderErrorText,
  ProviderHttpError,
  ProviderStreamIdleError,
} from '../../dist/providers/errors.js'
import { ProviderRouter, describeCredentialSource } from '../../dist/providers/router.js'
import { resolveContextLimits, CONSERVATIVE_CONTEXT_WINDOW } from '../../dist/context/model-limits.js'
import { lookupVerifiedModelMetadata, resolveModelCapabilities } from '../../dist/providers/model-metadata.js'
import { buildOpenAICompatibleChatUrl, applySafeCustomHeaders } from '../../dist/providers/openai-compatible.js'

test('14J hosted vendor and gateway catalog registers all required providers with explicit protocols', () => {
  const requiredHosted = [
    'openai', 'anthropic', 'gemini', 'openrouter', 'deepseek', 'moonshot',
    'mistral', 'groq', 'together', 'fireworks', 'cerebras', 'xai',
    'nvidia', 'novita', 'chutes', 'perplexity', 'cohere', 'huggingface', 'cloudflare-workers-ai',
  ]
  const allIds = new Set(listProviderDescriptors().map(d => d.id))
  for (const id of requiredHosted) {
    assert.ok(allIds.has(id), `Expected descriptor ${id} to be registered`)
    const desc = getProviderDescriptor(id)
    assert.ok(desc, `Descriptor ${id} must be retrievable`)
    assert.ok(desc.defaultBaseUrl?.startsWith('https://'), `Hosted descriptor ${id} must default to HTTPS`)
    assert.ok(desc.adapterId && desc.protocol, `Descriptor ${id} must declare explicit adapterId and protocol`)
  }
  const catalog = listProviderDescriptorCatalog()
  assert.ok(catalog.length >= 28)
  // Unknown adapters must fail explicitly rather than falling back to openai-compatible
  assert.throws(
    () => createProvider({ provider: 'mystery-vendor', model: 'm1', baseUrl: 'https://example.com/v1' }),
    err => err instanceof UnsupportedProviderAdapterError,
  )
})

test('14J endpoint security validation enforces HTTPS for remote hosts and allows explicit loopback', () => {
  const https = validateProviderEndpoint('https://api.openai.com/v1/')
  assert.equal(https.protocol, 'https:')
  assert.equal(https.loopback, false)
  assert.equal(https.url, 'https://api.openai.com/v1')

  for (const local of ['http://127.0.0.1:11434/v1', 'http://localhost:1234/v1', 'http://[::1]:8080/v1']) {
    const validated = validateProviderEndpoint(local)
    assert.equal(validated.protocol, 'http:')
    assert.equal(validated.loopback, true)
  }

  assert.throws(() => validateProviderEndpoint('http://api.openai.com/v1'), /must use HTTPS/i)
  assert.throws(() => validateProviderEndpoint('https://user:secret@api.openai.com/v1'), /embed credentials/i)
  assert.throws(() => validateProviderEndpoint('https://api.openai.com/v1#frag'), /fragment/i)
  assert.throws(() => validateProviderEndpoint('ftp://api.openai.com/v1'), /must use HTTPS/i)

  const approved = validateProviderEndpoint('http://internal.corp.local:8080/v1', { allowInsecureRemote: true })
  assert.equal(approved.protocol, 'http:')
  assert.equal(approved.loopback, false)
})

test('14J per-model metadata and capability provenance respect explicit precedence', () => {
  assert.equal(lookupVerifiedModelMetadata('gpt-4.1')?.contextWindow, 1_047_576)
  assert.equal(lookupVerifiedModelMetadata('openai/gpt-4.1')?.contextWindow, 1_047_576)
  assert.equal(lookupVerifiedModelMetadata('models/gemini-2.5-pro')?.contextWindow, 1_048_576)
  assert.equal(lookupVerifiedModelMetadata('custom-unknown-model-xyz'), undefined)

  // Catalog fills when user/profile/extra overrides are absent
  const fromCatalog = resolveContextLimits({
    providerConfig: { provider: 'openai-compatible', model: 'gpt-4.1', baseUrl: 'https://api.openai.com/v1' },
  })
  assert.equal(fromCatalog.contextWindow, 1_047_576)
  assert.equal(fromCatalog.contextSource, 'catalog')
  assert.equal(fromCatalog.maxOutputTokens, 32_768)
  assert.equal(fromCatalog.outputSource, 'catalog')

  // Explicit profile and user overrides beat catalog
  const fromProfile = resolveContextLimits({
    providerConfig: { provider: 'openai-compatible', model: 'gpt-4.1', baseUrl: 'https://api.openai.com/v1', contextWindow: 64_000 },
  })
  assert.equal(fromProfile.contextWindow, 64_000)
  assert.equal(fromProfile.contextSource, 'provider-profile')

  const fromUser = resolveContextLimits({
    providerConfig: { provider: 'openai-compatible', model: 'gpt-4.1', baseUrl: 'https://api.openai.com/v1', contextWindow: 64_000 },
    configuredContextWindow: 32_000,
  })
  assert.equal(fromUser.contextWindow, 32_000)
  assert.equal(fromUser.contextSource, 'user-config')

  // Unknown models fall back conservatively to 128K
  const fallback = resolveContextLimits({
    providerConfig: { provider: 'openai-compatible', model: 'my-local-finetune', baseUrl: 'http://127.0.0.1:8080/v1' },
  })
  assert.equal(fallback.contextWindow, CONSERVATIVE_CONTEXT_WINDOW)
  assert.equal(fallback.contextSource, 'conservative-fallback')

  // Capability provenance: user > catalog > inferred
  const catalogCaps = resolveModelCapabilities({ provider: 'anthropic', model: 'claude-sonnet-4-20250514', baseUrl: 'https://api.anthropic.com/v1' })
  assert.equal(catalogCaps.provenance.source, 'catalog')
  assert.equal(catalogCaps.capabilities.vision, true)
  assert.equal(catalogCaps.capabilities.reasoning, true)

  const userCaps = resolveModelCapabilities({
    provider: 'anthropic',
    model: 'claude-sonnet-4-20250514',
    baseUrl: 'https://api.anthropic.com/v1',
    capabilities: { vision: false },
  })
  assert.equal(userCaps.provenance.source, 'user')
  assert.equal(userCaps.capabilities.vision, false)
})

test('14J error classification redacts secrets and enforces strict fail-fast vs transient fallback', async () => {
  const redacted = redactProviderErrorText('Auth failed with Bearer sk-1234567890abcdef and ?api_key=AIzaSy1234567890abcdef123456')
  assert.ok(!redacted.includes('sk-1234567890abcdef'))
  assert.ok(!redacted.includes('AIzaSy1234567890abcdef123456'))
  assert.ok(redacted.includes('[redacted]'))

  assert.equal(classifyProviderError(new ProviderHttpError(401, 'invalid_api_key')).category, 'auth')
  assert.equal(classifyProviderError(new ProviderHttpError(401, 'invalid_api_key')).fallbackEligible, false)
  assert.equal(classifyProviderError(new ProviderHttpError(403, 'forbidden')).category, 'auth')
  assert.equal(classifyProviderError(new ProviderHttpError(402, 'insufficient_quota')).category, 'quota')
  assert.equal(classifyProviderError(new ProviderHttpError(404, 'model_not_found')).category, 'not_found')
  assert.equal(classifyProviderError(new ProviderHttpError(400, 'maximum context length exceeded')).category, 'context_overflow')
  assert.equal(classifyProviderError(new ProviderHttpError(400, 'malformed json')).category, 'invalid_request')
  assert.equal(classifyProviderError(new UnsupportedProviderAdapterError('bad-adapter')).category, 'unsupported')
  assert.equal(classifyProviderError(new ProviderStreamIdleError(5000, false)).fallbackEligible, false)
  assert.equal(classifyProviderError(new ProviderStreamIdleError(5000, true)).fallbackEligible, true)
  assert.equal(classifyProviderError(new ProviderHttpError(429, 'rate limit')).fallbackEligible, true)
  assert.equal(classifyProviderError(new ProviderHttpError(503, 'service unavailable')).fallbackEligible, true)

  // Router fails fast on 401/403 without trying fallback candidate
  let fallbackCalled = 0
  const primaryAuthFail = {
    id: 'primary',
    model: 'gpt-4.1',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    config: { provider: 'openai-compatible', model: 'gpt-4.1', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-topsecretvalue12345' },
    async *stream() {
      throw new ProviderHttpError(401, 'Invalid API key sk-topsecretvalue12345')
    },
  }
  const secondary = {
    id: 'secondary',
    model: 'deepseek-chat',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    config: { provider: 'openai-compatible', model: 'deepseek-chat', baseUrl: 'https://api.deepseek.com/v1', apiKeyEnv: 'DEEPSEEK_API_KEY' },
    async *stream() {
      fallbackCalled += 1
      yield { type: 'text', text: 'fallback ok' }
      yield { type: 'done' }
    },
  }

  const authRouter = new ProviderRouter([primaryAuthFail, secondary])
  await assert.rejects(async () => {
    for await (const _ of authRouter.stream([], [], new AbortController().signal)) { /* noop */ }
  }, /401/)
  assert.equal(fallbackCalled, 0, '401 auth failure must fail fast without falling back')
  const diagAuth = authRouter.diagnostics()
  assert.equal(diagAuth.fallbacks, 0)
  assert.equal(diagAuth.errors, 1)
  assert.equal(diagAuth.lastError?.category, 'auth')
  assert.ok(!JSON.stringify(diagAuth).includes('sk-topsecretvalue12345'), 'Diagnostics must never leak raw API keys')
  assert.equal(describeCredentialSource(primaryAuthFail.config), 'in-memory')
  assert.equal(describeCredentialSource(secondary.config), 'environment')

  // Router falls back cleanly on transient 429 rate limit
  const primaryRateLimited = {
    ...primaryAuthFail,
    async *stream() {
      throw new ProviderHttpError(429, 'rate_limit_exceeded')
    },
  }
  const switches = []
  const transientRouter = new ProviderRouter([primaryRateLimited, secondary], (from, to, reason) => switches.push({ from, to, reason }))
  const chunks = []
  for await (const event of transientRouter.stream([], [], new AbortController().signal)) {
    if (event.type === 'text') chunks.push(event.text)
  }
  assert.equal(chunks.join(''), 'fallback ok')
  assert.equal(fallbackCalled, 1)
  assert.equal(switches.length, 1)
  const diagFallback = transientRouter.diagnostics()
  assert.equal(diagFallback.fallbacks, 1)
  assert.equal(diagFallback.lastSwitch?.category, 'rate_limit')
  assert.equal(diagFallback.lastSwitch?.from, 'primary')
  assert.equal(diagFallback.lastSwitch?.to, 'secondary')
})

test('14J Cloudflare Workers AI descriptor, @cf model metadata, and placeholder/header edge cases', () => {
  const cf = getProviderDescriptor('cloudflare-workers-ai')
  assert.ok(cf)
  assert.equal(cf.kind, 'vendor')
  assert.equal(cf.vendorId, 'cloudflare')
  assert.equal(cf.adapterId, 'openai-compatible')
  assert.equal(cf.protocol, 'openai-chat-completions')
  assert.equal(cf.defaultModel, '@cf/meta/llama-3.3-70b-instruct-fp8-fast')
  assert.ok(cf.defaultBaseUrl?.includes('api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1'))

  // Verified @cf/... model metadata lookup and capability provenance
  const llama = lookupVerifiedModelMetadata('@cf/meta/llama-3.3-70b-instruct-fp8-fast')
  assert.equal(llama?.vendor, 'cloudflare')
  assert.equal(llama?.contextWindow, 128_000)
  assert.equal(llama?.capabilities.tools, true)

  const qwen = lookupVerifiedModelMetadata('@cf/qwen/qwen2.5-coder-32b-instruct')
  assert.equal(qwen?.contextWindow, 32_768)

  const r1 = lookupVerifiedModelMetadata('@cf/deepseek-ai/deepseek-r1-distill-qwen-32b')
  assert.equal(r1?.capabilities.reasoning, true)
  assert.equal(r1?.capabilities.tools, false)

  const limits = resolveContextLimits({
    providerConfig: {
      provider: 'openai-compatible',
      descriptorId: 'cloudflare-workers-ai',
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      baseUrl: 'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1',
    },
  })
  assert.equal(limits.contextWindow, 128_000)
  assert.equal(limits.contextSource, 'catalog')
  assert.equal(limits.maxOutputTokens, 8_192)

  // Unreplaced template placeholders are rejected cleanly
  for (const bad of [
    'https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1',
    'https://YOUR_RESOURCE.openai.azure.com/openai/v1',
    'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1',
    'https://api.cloudflare.com/client/v4/accounts/<account_id>/ai/v1',
  ]) {
    assert.throws(() => validateProviderEndpoint(bad), /unreplaced placeholder/i)
    assert.throws(() => buildOpenAICompatibleChatUrl(bad), /unreplaced placeholder/i)
  }

  // Real Cloudflare account ID passes validation and normalizes multiple trailing slashes + query strings
  const validCf = validateProviderEndpoint('https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1///')
  assert.equal(validCf.url, 'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1')
  assert.equal(
    buildOpenAICompatibleChatUrl('https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1///'),
    'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1/chat/completions',
  )
  // Query parameters on base URL stay after /chat/completions
  assert.equal(
    buildOpenAICompatibleChatUrl('https://myres.openai.azure.com/openai/v1/?api-version=2024-06-01'),
    'https://myres.openai.azure.com/openai/v1/chat/completions?api-version=2024-06-01',
  )
  // Extended loopback range (127.0.0.2, localhost.localdomain)
  assert.equal(validateProviderEndpoint('http://127.0.0.2:11434/v1/').loopback, true)
  assert.equal(validateProviderEndpoint('http://localhost.localdomain:8080/v1').loopback, true)

  // Safe custom headers apply cleanly while blocking reserved auth/framing headers and CRLF injection
  const target = { 'content-type': 'application/json' }
  applySafeCustomHeaders(target, { 'HTTP-Referer': 'https://termagent.local', 'X-Title': 'TermAgent', 'cf-aig-metadata': '{"env":"dev"}' })
  assert.equal(target['HTTP-Referer'], 'https://termagent.local')
  assert.equal(target['X-Title'], 'TermAgent')
  assert.equal(target['cf-aig-metadata'], '{"env":"dev"}')

  assert.throws(() => applySafeCustomHeaders({}, { Authorization: 'Bearer evil' }), /reserved/i)
  assert.throws(() => applySafeCustomHeaders({}, { 'api-key': 'evil' }), /reserved/i)
  assert.throws(() => applySafeCustomHeaders({}, { 'Content-Type': 'text/plain' }), /reserved/i)
  assert.throws(() => applySafeCustomHeaders({}, { 'X-Bad': 'ok\r\nInjected: 1' }), /Invalid value/i)
  assert.throws(() => applySafeCustomHeaders({}, { 'Bad Header': 'value' }), /Invalid custom provider header name/i)
})
