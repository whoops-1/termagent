import type { ProviderConfig } from './types.js'
import type {
  ProviderMetadataProvenance,
  ProviderModelCapabilities,
  ProviderProtocol,
} from './descriptors.js'
import { getProviderAdapter } from './registry.js'

export interface VerifiedModelMetadata {
  readonly id: string
  readonly vendor: string
  readonly contextWindow: number
  readonly maxOutputTokens: number
  readonly capabilities: Readonly<ProviderModelCapabilities>
  readonly supportedProtocols: readonly ProviderProtocol[]
}

export interface ResolvedModelCapabilities {
  readonly capabilities: Readonly<ProviderModelCapabilities>
  readonly provenance: Readonly<ProviderMetadataProvenance>
}

const VERIFIED_MODELS: readonly VerifiedModelMetadata[] = [
  // OpenAI
  {
    id: 'gpt-4o',
    vendor: 'openai',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    capabilities: { tools: true, streaming: true, vision: true, audio: false, video: false, reasoning: false, structuredOutput: true, promptCaching: true, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },
  {
    id: 'gpt-4o-mini',
    vendor: 'openai',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    capabilities: { tools: true, streaming: true, vision: true, audio: false, video: false, reasoning: false, structuredOutput: true, promptCaching: true, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },
  {
    id: 'gpt-4.1',
    vendor: 'openai',
    contextWindow: 1_047_576,
    maxOutputTokens: 32_768,
    capabilities: { tools: true, streaming: true, vision: true, audio: false, video: false, reasoning: false, structuredOutput: true, promptCaching: true, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },
  {
    id: 'gpt-4.1-mini',
    vendor: 'openai',
    contextWindow: 1_047_576,
    maxOutputTokens: 32_768,
    capabilities: { tools: true, streaming: true, vision: true, audio: false, video: false, reasoning: false, structuredOutput: true, promptCaching: true, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },
  {
    id: 'gpt-4.1-nano',
    vendor: 'openai',
    contextWindow: 1_047_576,
    maxOutputTokens: 32_768,
    capabilities: { tools: true, streaming: true, vision: true, audio: false, video: false, reasoning: false, structuredOutput: true, promptCaching: true, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },
  {
    id: 'o3',
    vendor: 'openai',
    contextWindow: 200_000,
    maxOutputTokens: 100_000,
    capabilities: { tools: true, streaming: true, vision: true, audio: false, video: false, reasoning: true, structuredOutput: true, promptCaching: true, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },
  {
    id: 'o4-mini',
    vendor: 'openai',
    contextWindow: 200_000,
    maxOutputTokens: 100_000,
    capabilities: { tools: true, streaming: true, vision: true, audio: false, video: false, reasoning: true, structuredOutput: true, promptCaching: true, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },

  // Anthropic
  {
    id: 'claude-sonnet-4-20250514',
    vendor: 'anthropic',
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    capabilities: { tools: true, streaming: true, vision: true, audio: false, video: false, reasoning: true, structuredOutput: true, promptCaching: true, nativeTokenCounting: true },
    supportedProtocols: ['anthropic-messages', 'bedrock-converse'],
  },
  {
    id: 'claude-opus-4-20250514',
    vendor: 'anthropic',
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
    capabilities: { tools: true, streaming: true, vision: true, audio: false, video: false, reasoning: true, structuredOutput: true, promptCaching: true, nativeTokenCounting: true },
    supportedProtocols: ['anthropic-messages', 'bedrock-converse'],
  },
  {
    id: 'claude-3-7-sonnet-20250219',
    vendor: 'anthropic',
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    capabilities: { tools: true, streaming: true, vision: true, audio: false, video: false, reasoning: true, structuredOutput: true, promptCaching: true, nativeTokenCounting: true },
    supportedProtocols: ['anthropic-messages', 'bedrock-converse'],
  },
  {
    id: 'claude-3-5-sonnet-20241022',
    vendor: 'anthropic',
    contextWindow: 200_000,
    maxOutputTokens: 8_192,
    capabilities: { tools: true, streaming: true, vision: true, audio: false, video: false, reasoning: false, structuredOutput: true, promptCaching: true, nativeTokenCounting: true },
    supportedProtocols: ['anthropic-messages', 'bedrock-converse'],
  },
  {
    id: 'claude-3-5-haiku-20241022',
    vendor: 'anthropic',
    contextWindow: 200_000,
    maxOutputTokens: 8_192,
    capabilities: { tools: true, streaming: true, vision: false, audio: false, video: false, reasoning: false, structuredOutput: true, promptCaching: true, nativeTokenCounting: true },
    supportedProtocols: ['anthropic-messages', 'bedrock-converse'],
  },

  // Google Gemini
  {
    id: 'gemini-2.5-pro',
    vendor: 'google',
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    capabilities: { tools: true, streaming: true, vision: true, audio: true, video: true, reasoning: true, structuredOutput: true, promptCaching: true, nativeTokenCounting: true },
    supportedProtocols: ['gemini-native', 'openai-chat-completions'],
  },
  {
    id: 'gemini-2.5-flash',
    vendor: 'google',
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    capabilities: { tools: true, streaming: true, vision: true, audio: true, video: true, reasoning: true, structuredOutput: true, promptCaching: true, nativeTokenCounting: true },
    supportedProtocols: ['gemini-native', 'openai-chat-completions'],
  },
  {
    id: 'gemini-2.0-flash',
    vendor: 'google',
    contextWindow: 1_048_576,
    maxOutputTokens: 8_192,
    capabilities: { tools: true, streaming: true, vision: true, audio: true, video: true, reasoning: false, structuredOutput: true, promptCaching: true, nativeTokenCounting: true },
    supportedProtocols: ['gemini-native', 'openai-chat-completions'],
  },

  // DeepSeek
  {
    id: 'deepseek-chat',
    vendor: 'deepseek',
    contextWindow: 128_000,
    maxOutputTokens: 8_192,
    capabilities: { tools: true, streaming: true, vision: false, audio: false, video: false, reasoning: false, structuredOutput: true, promptCaching: true, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },
  {
    id: 'deepseek-reasoner',
    vendor: 'deepseek',
    contextWindow: 128_000,
    maxOutputTokens: 64_000,
    capabilities: { tools: true, streaming: true, vision: false, audio: false, video: false, reasoning: true, structuredOutput: true, promptCaching: true, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },

  // xAI
  {
    id: 'grok-3',
    vendor: 'xai',
    contextWindow: 131_072,
    maxOutputTokens: 16_384,
    capabilities: { tools: true, streaming: true, vision: false, audio: false, video: false, reasoning: false, structuredOutput: true, promptCaching: false, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },
  {
    id: 'grok-4',
    vendor: 'xai',
    contextWindow: 256_000,
    maxOutputTokens: 32_768,
    capabilities: { tools: true, streaming: true, vision: true, audio: false, video: false, reasoning: true, structuredOutput: true, promptCaching: false, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },

  // Mistral
  {
    id: 'mistral-large-latest',
    vendor: 'mistral',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    capabilities: { tools: true, streaming: true, vision: false, audio: false, video: false, reasoning: false, structuredOutput: true, promptCaching: false, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },

  // Moonshot / Kimi
  {
    id: 'kimi-k2-0711-preview',
    vendor: 'moonshot',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    capabilities: { tools: true, streaming: true, vision: false, audio: false, video: false, reasoning: false, structuredOutput: true, promptCaching: true, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },

  // Cloudflare Workers AI
  {
    id: '@cf/qwen/qwen3.8-27b',
    vendor: 'cloudflare',
    contextWindow: 131_072,
    maxOutputTokens: 16_384,
    capabilities: { tools: true, streaming: true, vision: false, audio: false, video: false, reasoning: true, structuredOutput: true, promptCaching: false, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },
  {
    id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    vendor: 'cloudflare',
    contextWindow: 128_000,
    maxOutputTokens: 8_192,
    capabilities: { tools: true, streaming: true, vision: false, audio: false, video: false, reasoning: false, structuredOutput: true, promptCaching: false, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },
  {
    id: '@cf/qwen/qwen2.5-coder-32b-instruct',
    vendor: 'cloudflare',
    contextWindow: 32_768,
    maxOutputTokens: 8_192,
    capabilities: { tools: true, streaming: true, vision: false, audio: false, video: false, reasoning: false, structuredOutput: true, promptCaching: false, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },
  {
    id: '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
    vendor: 'cloudflare',
    contextWindow: 80_000,
    maxOutputTokens: 8_192,
    capabilities: { tools: false, streaming: true, vision: false, audio: false, video: false, reasoning: true, structuredOutput: true, promptCaching: false, nativeTokenCounting: false },
    supportedProtocols: ['openai-chat-completions'],
  },
]

const MODEL_INDEX = new Map<string, VerifiedModelMetadata>()
for (const entry of VERIFIED_MODELS) {
  MODEL_INDEX.set(entry.id.toLowerCase(), Object.freeze({
    ...entry,
    capabilities: Object.freeze({ ...entry.capabilities }),
    supportedProtocols: Object.freeze([...entry.supportedProtocols]),
  }))
}

function normalizeModelId(model: string): string {
  const trimmed = String(model || '').trim().toLowerCase()
  if (!trimmed) return ''
  // Strip common gateway/resource prefixes such as `models/gemini-2.5-pro` or `openai/gpt-4.1`.
  const slash = trimmed.lastIndexOf('/')
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed
}

/**
 * Return verified built-in model metadata only for exact canonical model IDs.
 * Unknown or custom models intentionally return `undefined` so context sizing
 * falls back to the explicit conservative default rather than guessing.
 */
export function lookupVerifiedModelMetadata(model: string | undefined): VerifiedModelMetadata | undefined {
  if (!model) return undefined
  const direct = MODEL_INDEX.get(model.trim().toLowerCase())
  if (direct) return direct
  const normalized = normalizeModelId(model)
  return normalized ? MODEL_INDEX.get(normalized) : undefined
}

export function listVerifiedModelMetadata(): readonly VerifiedModelMetadata[] {
  return [...MODEL_INDEX.values()]
}

/**
 * Resolve effective per-model capabilities with explicit provenance.
 * Precedence: explicit profile/user overrides → catalog metadata → adapter protocol inference.
 */
export function resolveModelCapabilities(config?: ProviderConfig): ResolvedModelCapabilities {
  const adapterId = config?.adapterId || config?.provider
  const adapter = adapterId ? getProviderAdapter(adapterId) : undefined
  const catalog = lookupVerifiedModelMetadata(config?.model)

  const inferred: ProviderModelCapabilities = adapter ? {
    streaming: adapter.capabilities.streaming === 'supported',
    tools: adapter.capabilities.toolCalls === 'supported',
    ...(adapter.capabilities.imageInput === 'supported' ? { vision: true } : adapter.capabilities.imageInput === 'unsupported' ? { vision: false } : {}),
    ...(adapter.capabilities.reasoning === 'supported' ? { reasoning: true } : adapter.capabilities.reasoning === 'unsupported' ? { reasoning: false } : {}),
    nativeTokenCounting: adapter.capabilities.nativeTokenCounting === 'supported' || adapter.capabilities.nativeTokenCounting === 'optional',
  } : {}

  const merged: ProviderModelCapabilities = {
    ...inferred,
    ...(catalog ? catalog.capabilities : {}),
    ...(config?.capabilities || {}),
  }

  const hasExplicitOverride = Boolean(config?.capabilities && Object.keys(config.capabilities).length > 0)
  const provenance: ProviderMetadataProvenance = hasExplicitOverride
    ? (config?.capabilityProvenance || { source: 'user', detail: 'Explicit profile capability overrides' })
    : catalog
      ? { source: 'catalog', detail: `Verified model metadata (${catalog.id})` }
      : { source: 'inferred', detail: adapter ? `Adapter protocol defaults (${adapter.id})` : 'Unknown model defaults' }

  return Object.freeze({
    capabilities: Object.freeze(merged),
    provenance: Object.freeze({ ...provenance }),
  })
}
