import type { ProviderCachePolicy, ProviderResponseFormat } from './types.js'

export const DEFAULT_MAX_CACHE_BREAKPOINTS = 4
export const ANTHROPIC_MIN_THINKING_BUDGET = 1024
export const GEMINI_MIN_THINKING_BUDGET = 512

export type CacheTarget = 'tools' | 'system' | 'messages'

export interface CacheHint {
  readonly type: 'ephemeral'
  readonly ttl?: '5m' | '1h'
}

export interface ExplicitCacheCapability {
  readonly targets: readonly CacheTarget[]
  readonly maxBreakpoints: number
}

export interface CacheBreakpointPlan {
  readonly markLastTool: boolean
  readonly systemIndices: readonly number[]
  readonly messageIndices: readonly number[]
  readonly hint: CacheHint
}

/**
 * Clamp a requested thinking budget so it satisfies provider constraints:
 * - at least `minBudget`
 * - strictly less than `maxOutputTokens` when `maxOutputTokens` is known
 * Returns undefined if `maxOutputTokens` is too small to fit `minBudget`.
 */
export function fitThinkingBudget(
  requestedBudget: number,
  maxOutputTokens: number | undefined,
  minBudget: number,
): number | undefined {
  if (!Number.isFinite(requestedBudget) || requestedBudget <= 0) return undefined
  const floored = Math.floor(requestedBudget)
  if (maxOutputTokens !== undefined && Number.isFinite(maxOutputTokens) && maxOutputTokens > 0) {
    const cap = Math.floor(maxOutputTokens) - 1
    if (cap < minBudget) return undefined
    return Math.max(minBudget, Math.min(floored, cap))
  }
  return Math.max(minBudget, floored)
}

export function effortToThinkingBudget(effort: 'low' | 'medium' | 'high' | 'max'): number {
  switch (effort) {
    case 'low':
      return 1024
    case 'medium':
      return 4096
    case 'high':
      return 8192
    case 'max':
      return 16384
  }
}

/**
 * Gateway inline cache-control capability by upstream model family, adapted from
 * OpenCode `packages/ai/src/cache-policy.ts`:
 * - Anthropic models routed through gateways accept breakpoints on tools, system, and messages.
 * - Qwen / Alibaba Qwen routes accept breakpoints on system and messages (not tools).
 * - Other OpenAI-compatible routes use implicit prefix caching or `prompt_cache_key`.
 */
export function resolveGatewayExplicitCache(modelId: string): ExplicitCacheCapability | undefined {
  const normalized = String(modelId || '').trim().replace(/^~/, '').toLowerCase()
  if (normalized.startsWith('anthropic/') || normalized.startsWith('claude-')) {
    return Object.freeze({
      targets: Object.freeze(['tools', 'system', 'messages'] as const),
      maxBreakpoints: DEFAULT_MAX_CACHE_BREAKPOINTS,
    })
  }
  if (normalized.startsWith('qwen/') || normalized.startsWith('alibaba/qwen')) {
    return Object.freeze({
      targets: Object.freeze(['system', 'messages'] as const),
      maxBreakpoints: DEFAULT_MAX_CACHE_BREAKPOINTS,
    })
  }
  return undefined
}

/** Validate a canonical structured-output contract at the adapter boundary. */
export function validateResponseFormat(format: ProviderResponseFormat): ProviderResponseFormat {
  if (!format || typeof format !== 'object') {
    throw new Error('Provider responseFormat must be an object.')
  }
  if (format.type === 'text' || format.type === 'json_object') {
    return { type: format.type }
  }
  if (format.type === 'json_schema') {
    const name = typeof format.name === 'string' ? format.name.trim() : ''
    if (!name || name.length > 64 || !/^[A-Za-z0-9_-]+$/.test(name)) {
      throw new Error(`Invalid responseFormat.name: ${JSON.stringify(format.name)}. Must match /^[A-Za-z0-9_-]{1,64}$/.`)
    }
    if (!format.schema || typeof format.schema !== 'object' || Array.isArray(format.schema)) {
      throw new Error('Provider responseFormat.schema must be a plain JSON Schema object.')
    }
    const description = typeof format.description === 'string' && format.description.trim()
      ? format.description.trim().slice(0, 512)
      : undefined
    return {
      type: 'json_schema',
      name,
      ...(description ? { description } : {}),
      schema: format.schema,
      strict: format.strict !== false,
    }
  }
  throw new Error(`Unsupported responseFormat.type: ${JSON.stringify((format as { type?: unknown }).type)}`)
}

/** Validate a Gemini/Vertex `cachedContent` resource name. */
export function validateGeminiCachedContent(value: string): string {
  const trimmed = String(value || '').trim()
  if (!trimmed) throw new Error('Gemini cachedContent resource name cannot be empty.')
  if (
    !/^cachedContents\/[A-Za-z0-9_-]{1,128}$/.test(trimmed)
    && !/^projects\/[A-Za-z0-9._-]{1,128}\/locations\/[A-Za-z0-9_-]{1,64}\/cachedContents\/[A-Za-z0-9_-]{1,128}$/.test(trimmed)
  ) {
    throw new Error(`Invalid Gemini cachedContent resource name: ${JSON.stringify(value)}`)
  }
  return trimmed
}

/**
 * Allocate explicit cache breakpoints across tools, system boundaries, and
 * conversation tail while staying strictly within the model's breakpoint cap
 * (default 4, matching Anthropic & Bedrock Converse).
 */
export function planCacheBreakpoints(input: {
  policy?: ProviderCachePolicy
  capability?: ExplicitCacheCapability
  toolCount: number
  systemCount: number
  messageRoles: readonly string[]
  existingHintCount?: number
}): CacheBreakpointPlan | undefined {
  const { policy, capability, toolCount, systemCount, messageRoles } = input
  if (!policy) return undefined
  if (policy.enabled === false || policy.mode === 'none') return undefined
  if (!policy.enabled && policy.mode !== 'auto' && policy.mode !== 'explicit') return undefined

  const allowedTargets = new Set<CacheTarget>(capability?.targets ?? ['tools', 'system', 'messages'])
  const rawCap = policy.maxBreakpoints ?? capability?.maxBreakpoints ?? DEFAULT_MAX_CACHE_BREAKPOINTS
  const cap = Math.max(0, Math.min(DEFAULT_MAX_CACHE_BREAKPOINTS, Math.floor(rawCap)))
  let remaining = Math.max(0, cap - Math.max(0, input.existingHintCount ?? 0))
  if (remaining === 0) return undefined

  const wantTools = allowedTargets.has('tools') && (policy.targets?.tools ?? true) && toolCount > 0
  const wantSystem = allowedTargets.has('system') && (policy.targets?.system ?? true) && systemCount > 0
  const messageStrategy = allowedTargets.has('messages') ? (policy.targets?.messages ?? 'tail') : false

  let markLastTool = false
  if (wantTools && remaining > 0) {
    markLastTool = true
    remaining -= 1
  }

  const systemIndices: number[] = []
  if (wantSystem && remaining > 0) {
    systemIndices.push(0)
    remaining -= 1
    if (systemCount > 1 && remaining > 0) {
      systemIndices.push(systemCount - 1)
      remaining -= 1
    }
  }

  const messageIndices: number[] = []
  if (messageStrategy !== false && remaining > 0 && messageRoles.length > 0) {
    if (messageStrategy === 'latest-user') {
      for (let i = messageRoles.length - 1; i >= 0; i--) {
        if (messageRoles[i] === 'user') {
          messageIndices.push(i)
          remaining -= 1
          break
        }
      }
    } else {
      messageIndices.push(messageRoles.length - 1)
      remaining -= 1
    }
  }

  if (!markLastTool && systemIndices.length === 0 && messageIndices.length === 0) return undefined

  const hint: CacheHint = policy.ttl
    ? Object.freeze({ type: 'ephemeral', ttl: policy.ttl })
    : Object.freeze({ type: 'ephemeral' })

  return Object.freeze({
    markLastTool,
    systemIndices: Object.freeze(systemIndices),
    messageIndices: Object.freeze(messageIndices),
    hint,
  })
}
