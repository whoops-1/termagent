export type ProviderErrorHeaders = Record<string, string>

export type ProviderErrorCategory =
  | 'auth'
  | 'quota'
  | 'not_found'
  | 'unsupported'
  | 'context_overflow'
  | 'content_filter'
  | 'certificate'
  | 'invalid_request'
  | 'rate_limit'
  | 'server'
  | 'timeout'
  | 'network'
  | 'cancelled'
  | 'unknown'

export interface ProviderErrorClassification {
  readonly category: ProviderErrorCategory
  readonly retryable: boolean
  readonly fallbackEligible: boolean
  readonly status?: number
  readonly reason: string
}

export class ProviderHttpError extends Error {
  readonly code = 'PROVIDER_HTTP'
  readonly status: number
  readonly headers: ProviderErrorHeaders
  readonly responseBody: string
  readonly retryAfterMs?: number

  constructor(status: number, responseBody: string, headers: ProviderErrorHeaders = {}) {
    super(`Provider HTTP ${status}: ${responseBody.slice(0, 2000)}`)
    this.name = 'ProviderHttpError'
    this.status = status
    this.headers = { ...headers }
    this.responseBody = responseBody
    this.retryAfterMs = parseRetryAfter(this.headers)
  }
}

/** A provider-native error delivered inside an otherwise successful streaming response. */
export class ProviderStreamError extends Error {
  readonly code = 'PROVIDER_STREAM'
  readonly provider: string
  readonly providerCode: string
  readonly status?: number

  constructor(provider: string, providerCode: string, message: string, status?: number) {
    super(`${provider} stream error (${providerCode}): ${message}`)
    this.name = 'ProviderStreamError'
    this.provider = provider
    this.providerCode = providerCode.trim() || 'unknown'
    if (status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599) this.status = status
  }
}

export class ProviderStreamIdleError extends Error {
  readonly code = 'PROVIDER_STREAM_IDLE'
  readonly idleTimeoutMs: number
  readonly safeToRetry: boolean

  constructor(idleTimeoutMs: number, safeToRetry: boolean) {
    super(
      safeToRetry
        ? `Provider stream idle timeout after ${idleTimeoutMs}ms`
        : `Provider stream stalled after partial output (${idleTimeoutMs}ms idle); retry suppressed to avoid duplicate output`,
    )
    this.name = 'ProviderStreamIdleError'
    this.idleTimeoutMs = idleTimeoutMs
    this.safeToRetry = safeToRetry
  }
}

export function parseRetryAfter(headers: Headers | ProviderErrorHeaders, now = Date.now()): number | undefined {
  const get = (name: string) => headers instanceof Headers ? headers.get(name) : headers[name] ?? headers[name.toLowerCase()]
  const retryAfterMs = get('retry-after-ms')
  if (retryAfterMs) {
    const value = Number.parseFloat(retryAfterMs)
    if (Number.isFinite(value) && value >= 0) return Math.min(value, 2147483647)
  }

  const retryAfter = get('retry-after')
  if (!retryAfter) return undefined
  const seconds = Number.parseFloat(retryAfter)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(Math.ceil(seconds * 1000), 2147483647)

  const at = Date.parse(retryAfter)
  if (Number.isFinite(at)) return Math.min(Math.max(0, at - now), 2147483647)
  return undefined
}

export function responseHeaders(response: Response): ProviderErrorHeaders {
  return Object.fromEntries(response.headers.entries())
}

/** Redact bearer tokens, common API key prefixes, and credential query parameters from diagnostic text. */
export function redactProviderErrorText(text: string): string {
  return String(text || '')
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1[redacted]')
    .replace(/\b(?:sk|pk|rk|ak|gsk|xai|nvapi|hf|ghp|gho|github_pat)_[A-Za-z0-9_-]{8,}\b/gi, '[redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[redacted]')
    .replace(/\bAKIA[0-9A-Z]{12,}\b/g, '[redacted]')
    .replace(/([?&](?:key|api_key|apikey|token|access_token)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
}

/** Detect provider responses that explicitly reject the prompt for exceeding its context limit. */
export function isProviderContextOverflowError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const value = error as { status?: unknown; code?: unknown; message?: unknown; responseBody?: unknown }
  const status = Number(value.status)
  if (![400, 413, 422].includes(status)) return false
  const text = `${String(value.code ?? '')} ${String(value.message ?? '')} ${String(value.responseBody ?? '')}`.toLowerCase()
  return /context[_ -]length[_ -]exceeded|maximum context(?: length)?|context window (?:is )?(?:exceeded|too small)|prompt (?:is )?too long|input (?:is )?too long|too many tokens|token limit (?:exceeded|reached)|request (?:exceeds|exceeded) (?:the )?(?:model )?context|prompt_too_long/.test(text)
}

function collectErrorText(error: unknown): { text: string; status?: number; codes: string[]; names: string[] } {
  const seen = new Set<unknown>()
  const parts: string[] = []
  const codes: string[] = []
  const names: string[] = []
  let status: number | undefined
  let current: unknown = error
  for (let depth = 0; depth < 6 && current != null && !seen.has(current); depth++) {
    seen.add(current)
    if (typeof current === 'string') {
      parts.push(current)
      break
    }
    if (typeof current !== 'object') {
      parts.push(String(current))
      break
    }
    const obj = current as Record<string, unknown>
    if (typeof obj.name === 'string' && obj.name) names.push(obj.name)
    if (typeof obj.code === 'string' && obj.code) codes.push(obj.code)
    if (typeof obj.providerCode === 'string' && obj.providerCode) codes.push(obj.providerCode)
    if (status === undefined && typeof obj.status === 'number' && Number.isInteger(obj.status) && obj.status >= 100 && obj.status <= 599) {
      status = obj.status
    }
    if (typeof obj.message === 'string' && obj.message) parts.push(obj.message)
    if (typeof obj.responseBody === 'string' && obj.responseBody) parts.push(obj.responseBody.slice(0, 600))
    current = obj.cause
  }
  const combined = parts.join(' ')
  if (status === undefined) {
    const match = /\b(?:http|status)\s*[:=]?\s*(400|401|402|403|404|408|413|422|429|500|502|503|504|529)\b/i.exec(combined)
      || /\b(401|402|403|404|408|413|422|429|500|502|503|504|529)\b/.exec(combined)
    if (match) status = Number(match[1])
  }
  return { text: combined, status, codes, names }
}

/**
 * Classify a provider failure into an explicit error category with deterministic
 * retry and fallback eligibility.
 *
 * Only transient failures (`rate_limit`, `server`, `timeout`, `network`) are
 * eligible for fallback to another configured provider candidate. Permanent
 * auth, quota, missing-model, unsupported-capability/protocol, overflow, and
 * malformed-request failures fail fast with a precise redacted cause.
 */
const CERTIFICATE_FAILURE_RE =
  /(?:ERR_CERT_|ERR_TLS_CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|CERT_SIGNATURE_FAILURE|CERT_REVOKED|HOSTNAME_MISMATCH|UNKNOWN_CA|certificate verify failed|self[ -]signed certificate)/i

/** Detect TLS/certificate validation failures that cannot be resolved by retrying. */
export function isCertificateFailure(error: unknown): boolean {
  const { text, codes } = collectErrorText(error)
  return CERTIFICATE_FAILURE_RE.test(`${codes.join(' ')} ${text}`)
}

function readShouldRetryHeader(error: unknown): boolean | undefined {
  if (!(error instanceof ProviderHttpError) || error.status < 400) return undefined
  const raw = error.headers['x-should-retry'] ?? error.headers['X-Should-Retry']
  if (typeof raw !== 'string') return undefined
  const normalized = raw.trim().toLowerCase()
  if (normalized === 'true') return true
  if (normalized === 'false') return false
  return undefined
}

export function classifyProviderError(error: unknown): ProviderErrorClassification {
  const { text, status, codes, names } = collectErrorText(error)
  const lower = `${codes.join(' ')} ${text}`.trim().toLowerCase()
  const reason = redactProviderErrorText(text || (error instanceof Error ? error.message : String(error))) || 'Provider error'

  if (names.includes('AbortError') || /\babort(?:ed)?\b|\bcancel(?:led|ed)\b/.test(lower)) {
    return Object.freeze({ category: 'cancelled', retryable: false, fallbackEligible: false, ...(status ? { status } : {}), reason })
  }

  if (error instanceof ProviderStreamIdleError) {
    return Object.freeze({
      category: 'timeout',
      retryable: error.safeToRetry,
      fallbackEligible: error.safeToRetry,
      reason,
    })
  }

  if (
    codes.includes('ERR_UNSUPPORTED_PROVIDER_ADAPTER')
    || names.includes('UnsupportedProviderAdapterError')
    || /unsupported provider adapter|does not support (?:image|document|audio|video|tool|streaming)|unsupported protocol|unsupported media|unsupported attachment/.test(lower)
  ) {
    return Object.freeze({ category: 'unsupported', retryable: false, fallbackEligible: false, ...(status ? { status } : {}), reason })
  }

  if (isProviderContextOverflowError(error)) {
    return Object.freeze({ category: 'context_overflow', retryable: false, fallbackEligible: false, ...(status ? { status } : {}), reason })
  }

  if (isCertificateFailure(error)) {
    return Object.freeze({ category: 'certificate', retryable: false, fallbackEligible: false, ...(status ? { status } : {}), reason })
  }

  if (/content[_ -]?filter|prohibited[_ -]?content|safety[_ -]?block|blocked by safety|finish_reason.*content_filter/.test(lower)) {
    return Object.freeze({ category: 'content_filter', retryable: false, fallbackEligible: false, ...(status ? { status } : {}), reason })
  }

  const shouldRetryHeader = readShouldRetryHeader(error)

  if (
    status === 401
    || status === 403
    || /invalid[_ -]?api[_ -]?key|authentication[_ -]?error|permission[_ -]?error|unauthorized|forbidden|missing (?:api key|credential|bearer token)|expired token|invalid_grant/.test(lower)
  ) {
    return Object.freeze({ category: 'auth', retryable: false, fallbackEligible: false, ...(status ? { status } : {}), reason })
  }

  if (
    status === 402
    || /insufficient[_ -]?quota|quota[_ -]?exceeded|billing|credit balance|payment required/.test(lower)
  ) {
    return Object.freeze({ category: 'quota', retryable: false, fallbackEligible: false, ...(status ? { status } : {}), reason })
  }

  if (
    status === 404
    || /model[_ -]?not[_ -]?found|not[_ -]?found[_ -]?error|does not exist/.test(lower)
  ) {
    return Object.freeze({ category: 'not_found', retryable: false, fallbackEligible: false, ...(status ? { status } : {}), reason })
  }

  if (
    status === 429
    || status === 529
    || /rate[_ -]?limit|too many requests|overloaded|throttl/.test(lower)
  ) {
    const retryable = shouldRetryHeader ?? true
    return Object.freeze({ category: 'rate_limit', retryable, fallbackEligible: retryable, ...(status ? { status } : {}), reason })
  }

  if (
    status === 408
    || codes.some(code => /^(?:ETIMEDOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|UND_ERR_CONNECT_TIMEOUT)$/.test(code))
    || /\btimeout\b|\btimed out\b|request timeout/.test(lower)
  ) {
    return Object.freeze({ category: 'timeout', retryable: true, fallbackEligible: true, ...(status ? { status } : {}), reason })
  }

  if (
    (status !== undefined && status >= 500 && status <= 599)
    || /internal[_ -]?server[_ -]?error|service[_ -]?unavailable|bad[_ -]?gateway|gateway[_ -]?timeout|server[_ -]?error|temporarily unavailable|upstream unavailable/.test(lower)
  ) {
    const retryable = shouldRetryHeader ?? true
    return Object.freeze({ category: 'server', retryable, fallbackEligible: retryable, ...(status ? { status } : {}), reason })
  }

  if (
    status === 400
    || status === 422
    || /invalid[_ -]?request|bad request|malformed|validation error|unprocessable/.test(lower)
  ) {
    return Object.freeze({ category: 'invalid_request', retryable: false, fallbackEligible: false, ...(status ? { status } : {}), reason })
  }

  if (
    codes.some(code => /^(?:ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EPIPE|EHOSTUNREACH|ENETUNREACH|UND_ERR_SOCKET|UND_ERR_CONNECT)$/.test(code))
    || /fetch failed|socket hang up|connection reset|connection refused|network error|dns lookup|^(?:down|temporary|unavailable|network)\b/.test(lower)
  ) {
    return Object.freeze({ category: 'network', retryable: true, fallbackEligible: true, ...(status ? { status } : {}), reason })
  }

  if (shouldRetryHeader === true) {
    return Object.freeze({ category: 'server', retryable: true, fallbackEligible: true, ...(status ? { status } : {}), reason })
  }

  return Object.freeze({ category: 'unknown', retryable: false, fallbackEligible: false, ...(status ? { status } : {}), reason })
}
