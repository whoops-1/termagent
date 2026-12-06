export type RetryInfo = { attempt: number; delay: number; message: string }

export const MAX_PROVIDER_RETRY_AFTER_MS = 15 * 60 * 1000
const MAX_BACKOFF_MS = 15_000
const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'EPIPE',
  'ECONNABORTED',
])

const RETRYABLE_PROVIDER_CODES = new Set([
  'rate_limit_error',
  'rate_limit_exceeded',
  'too_many_requests',
  'throttlingexception',
  'throttling',
  'modelstreamerrorexception',
  'modeltimeoutexception',
  'modelnotreadyexception',
  'serviceunavailableexception',
  'internalserverexception',
  'overloaded_error',
  'server_error',
  'service_unavailable',
  'resource_exhausted',
  'unavailable',
  'internal',
  'deadline_exceeded',
  'slow_down',
  'temporarily_unavailable',
])

const ACCOUNT_QUOTA_FAILURE = /insufficient[_\s-]?quota|quota[_\s-]?exhausted|billing[_\s-]?error|payment required|credit limit exceeded|usage limit exceeded|account quota exhausted|subscription quota exhausted/i
const ACCOUNT_QUOTA_CODES = new Set(['insufficient_quota', 'quota_exceeded', 'quota_exhausted', 'billing_error', 'usage_limit_exceeded', 'credit_limit_exceeded'])

function numeric(value: unknown): number | undefined {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

/** Retry-After is a minimum delay, not a replacement for local backoff. */
export function retryDelay(attempt: number, retryAfter?: number, random = Math.random()): number {
  const jitter = Number.isFinite(random) ? Math.max(0, Math.min(1, random)) : 0
  const normalizedAttempt = Number.isFinite(attempt) ? Math.max(1, Math.floor(attempt)) : 1
  const backoff = Math.min(500 * Math.pow(2, normalizedAttempt - 1), MAX_BACKOFF_MS)
    + Math.floor(jitter * 100)
  if (retryAfter === undefined || !Number.isFinite(retryAfter) || retryAfter < 0) return backoff
  const providerDelay = Math.min(Math.ceil(retryAfter), MAX_PROVIDER_RETRY_AFTER_MS)
  return Math.max(backoff, providerDelay)
}

export function isRetryableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false

  const chain: Record<string, unknown>[] = []
  const seen = new Set<object>()
  let current: unknown = error
  for (let depth = 0; depth < 6 && current && typeof current === 'object' && !seen.has(current); depth++) {
    seen.add(current)
    const value = current as Record<string, unknown>
    chain.push(value)
    current = value.cause
  }

  if (chain.some(value => value.code === 'ABORT_ERR' || value.name === 'AbortError' || value.safeToRetry === false)) return false

  const statusValue = chain.map(value => numeric(value.status)).find(value => value !== undefined)
  const status = statusValue ?? 0
  const message = chain.map(value => String(value.message ?? '')).join(' ').toLowerCase()
  const providerCodes = chain.map(value => String(value.providerCode ?? value.errorType ?? value.type ?? '').trim().toLowerCase()).filter(Boolean)

  // Providers sometimes encode account-plan exhaustion as 429 or as an
  // in-stream error code. Treat these as terminal before the generic 429 rule.
  if (status === 402 || providerCodes.some(code => ACCOUNT_QUOTA_CODES.has(code)) || (status === 429 && ACCOUNT_QUOTA_FAILURE.test(message))) return false
  if (status >= 400 && status < 500 && ![408, 409, 425, 429].includes(status)) return false
  if ([408, 409, 425, 429].includes(status) || status >= 500) return true

  if (providerCodes.some(code => RETRYABLE_PROVIDER_CODES.has(code))) return true
  if (chain.some(value => typeof value.code === 'string' && RETRYABLE_NETWORK_CODES.has(value.code))) return true
  if (ACCOUNT_QUOTA_FAILURE.test(message)) return false

  return /timeout|timed out|overloaded|temporar|rate.?limit|throttl(?:e|ing)|fetch failed|socket|empty model response|service unavailable|resource exhausted|network is unreachable|host is unreachable|network is down|could not reach the configured regional endpoint/i.test(message)
}

async function wait(delay: number, signal?: AbortSignal): Promise<void> {
  if (delay <= 0) return
  if (signal?.aborted) {
    const error = new Error('Retry cancelled')
    ;(error as Error & { code: string }).code = 'ABORT_ERR'
    throw error
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(done, delay)
    const onAbort = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      const error = new Error('Retry cancelled')
      ;(error as Error & { code: string }).code = 'ABORT_ERR'
      reject(error)
    }
    function done() {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
  })
}

/** Retry a logical operation with bounded attempts, cancellation and provider-directed backoff. */
export async function withRetry<T>(
  operation: () => Promise<T>,
  options: {
    max?: number
    onRetry?: (info: RetryInfo) => void
    signal?: AbortSignal
    random?: () => number
  } = {},
): Promise<T> {
  const max = options.max ?? 4
  let lastError: unknown
  for (let attempt = 1; attempt <= max + 1; attempt++) {
    if (options.signal?.aborted) {
      const error = new Error('Retry cancelled')
      ;(error as Error & { code: string }).code = 'ABORT_ERR'
      throw error
    }
    try {
      return await operation()
    } catch (error) {
      lastError = error
      if (attempt > max || !isRetryableError(error)) throw error
      const candidate = error as { retryAfterMs?: unknown; retryAfter?: unknown; message?: unknown }
      const retryAfter = numeric(candidate.retryAfterMs) ?? numeric(candidate.retryAfter)
      const delay = retryDelay(attempt, retryAfter, options.random?.() ?? Math.random())
      options.onRetry?.({ attempt, delay, message: String(candidate.message ?? error) })
      await wait(delay, options.signal)
    }
  }
  throw lastError
}
