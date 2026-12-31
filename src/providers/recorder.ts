/**
 * Deterministic HTTP cassette recorder and replay harness for provider adapter
 * conformance testing, adapted from OpenCode `packages/http-recorder` with
 * zero runtime dependencies.
 */

export const HTTP_CASSETTE_SCHEMA = 'termagent-http-cassette-v1' as const
export const REDACTED_VALUE = '[REDACTED]'

const DEFAULT_REDACT_HEADERS = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
  'set-cookie',
  'x-api-key',
  'api-key',
  'x-amz-security-token',
  'x-goog-api-key',
])

const DEFAULT_REDACT_QUERY = new Set([
  'access_token',
  'api-key',
  'api_key',
  'apikey',
  'code',
  'key',
  'sig',
  'signature',
  'token',
  'x-amz-credential',
  'x-amz-security-token',
  'x-amz-signature',
])

const DEFAULT_REDACT_JSON_FIELDS = new Set([
  'accesstoken',
  'apikey',
  'clientsecret',
  'password',
  'refreshtoken',
  'secret',
  'token',
])

const DEFAULT_ALLOW_REQUEST_HEADERS = new Set([
  'accept',
  'anthropic-beta',
  'anthropic-version',
  'content-type',
  'openai-beta',
  'x-goog-user-project',
])

const DEFAULT_ALLOW_RESPONSE_HEADERS = new Set([
  'content-type',
  'retry-after',
  'retry-after-ms',
  'x-should-retry',
])

export interface RecordedRequestSnapshot {
  readonly method: string
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
}

export interface RecordedResponseSnapshot {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly chunks: readonly string[]
}

export interface RecordedHttpInteraction {
  readonly transport: 'http'
  readonly request: RecordedRequestSnapshot
  readonly response: RecordedResponseSnapshot
}

export interface HttpCassette {
  readonly schema: typeof HTTP_CASSETTE_SCHEMA
  readonly metadata?: Readonly<Record<string, unknown>>
  readonly interactions: readonly RecordedHttpInteraction[]
}

export interface RecorderRedactionOptions {
  readonly allowRequestHeaders?: readonly string[]
  readonly allowResponseHeaders?: readonly string[]
  readonly extraRedactHeaders?: readonly string[]
  readonly extraRedactQuery?: readonly string[]
  readonly extraRedactJsonFields?: readonly string[]
}

export type RequestMatcher = (incoming: RecordedRequestSnapshot, recorded: RecordedRequestSnapshot) => boolean

function normalizeFieldKey(field: string): string {
  return field.replace(/[^a-z0-9]/gi, '').toLowerCase()
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeJson)
  if (!isPlainRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value).sort()) {
    const child = value[key]
    if (child !== undefined) out[key] = canonicalizeJson(child)
  }
  return out
}

function tryParseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  if (!text) return { ok: false }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

export function redactUrl(rawUrl: string, extraQuery: readonly string[] = []): string {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.username) parsed.username = REDACTED_VALUE
    if (parsed.password) parsed.password = REDACTED_VALUE
    const redactSet = new Set([...DEFAULT_REDACT_QUERY, ...extraQuery.map(item => item.toLowerCase())])
    for (const key of [...parsed.searchParams.keys()]) {
      if (redactSet.has(key.toLowerCase())) parsed.searchParams.set(key, REDACTED_VALUE)
    }
    return parsed.toString()
  } catch {
    return rawUrl
  }
}

function headersToRecord(input: HeadersInit | Headers | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!input) return out
  if (input instanceof Headers) {
    input.forEach((value, key) => { out[key.toLowerCase()] = value })
    return out
  }
  if (Array.isArray(input)) {
    for (const [key, value] of input) out[String(key).toLowerCase()] = String(value)
    return out
  }
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) out[key.toLowerCase()] = String(value)
  }
  return out
}

export function redactHeaders(
  headers: Record<string, string>,
  allow: ReadonlySet<string>,
  redact: ReadonlySet<string>,
): Record<string, string> {
  const entries = Object.entries(headers)
    .map(([name, value]) => [name.toLowerCase(), value] as const)
    .filter(([name]) => allow.has(name) || redact.has(name))
    .map(([name, value]) => [name, redact.has(name) ? REDACTED_VALUE : value] as const)
    .sort(([a], [b]) => a.localeCompare(b))
  return Object.fromEntries(entries)
}

function redactJsonValue(value: unknown, secretFields: ReadonlySet<string>): { value: unknown; changed: boolean } {
  if (Array.isArray(value)) {
    const mapped = value.map(item => redactJsonValue(item, secretFields))
    return { value: mapped.map(item => item.value), changed: mapped.some(item => item.changed) }
  }
  if (!isPlainRecord(value)) return { value, changed: false }
  let changed = false
  const out: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value)) {
    if (secretFields.has(normalizeFieldKey(key))) {
      if (child !== REDACTED_VALUE) changed = true
      out[key] = REDACTED_VALUE
    } else {
      const nested = redactJsonValue(child, secretFields)
      if (nested.changed) changed = true
      out[key] = nested.value
    }
  }
  return { value: out, changed }
}

export function redactJsonBody(body: string, extraFields: readonly string[] = []): string {
  const parsed = tryParseJson(body)
  if (!parsed.ok) return body
  const secretFields = new Set([...DEFAULT_REDACT_JSON_FIELDS, ...extraFields.map(normalizeFieldKey)])
  const redacted = redactJsonValue(parsed.value, secretFields)
  return redacted.changed ? JSON.stringify(redacted.value) : body
}

export function redactRequestSnapshot(
  snapshot: RecordedRequestSnapshot,
  options: RecorderRedactionOptions = {},
): RecordedRequestSnapshot {
  const allowHeaders = new Set([
    ...DEFAULT_ALLOW_REQUEST_HEADERS,
    ...(options.allowRequestHeaders ?? []).map(item => item.toLowerCase()),
  ])
  const redactSet = new Set([
    ...DEFAULT_REDACT_HEADERS,
    ...(options.extraRedactHeaders ?? []).map(item => item.toLowerCase()),
  ])
  return {
    method: snapshot.method.toUpperCase(),
    url: redactUrl(snapshot.url, options.extraRedactQuery),
    headers: redactHeaders({ ...snapshot.headers }, allowHeaders, redactSet),
    body: redactJsonBody(snapshot.body, options.extraRedactJsonFields),
  }
}

export function redactResponseSnapshot(
  snapshot: RecordedResponseSnapshot,
  options: RecorderRedactionOptions = {},
): RecordedResponseSnapshot {
  const allowHeaders = new Set([
    ...DEFAULT_ALLOW_RESPONSE_HEADERS,
    ...(options.allowResponseHeaders ?? []).map(item => item.toLowerCase()),
  ])
  const redactSet = new Set([
    ...DEFAULT_REDACT_HEADERS,
    ...(options.extraRedactHeaders ?? []).map(item => item.toLowerCase()),
  ])
  return {
    status: snapshot.status,
    headers: redactHeaders({ ...snapshot.headers }, allowHeaders, redactSet),
    chunks: [...snapshot.chunks],
  }
}

export function canonicalRequestSnapshot(snapshot: RecordedRequestSnapshot): string {
  const parsedBody = tryParseJson(snapshot.body)
  return JSON.stringify({
    method: snapshot.method.toUpperCase(),
    url: snapshot.url,
    headers: canonicalizeJson(snapshot.headers),
    body: parsedBody.ok ? canonicalizeJson(parsedBody.value) : snapshot.body,
  })
}

export const defaultRequestMatcher: RequestMatcher = (incoming, recorded) =>
  canonicalRequestSnapshot(incoming) === canonicalRequestSnapshot(recorded)

function safePreview(value: unknown): string {
  const text = typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(value)
  if (!text) return String(value)
  return text.length > 140 ? `${text.slice(0, 137)}...` : text
}

function jsonValueDiffs(expected: unknown, received: unknown, pathExpr = '$', limit = 8): string[] {
  if (Object.is(expected, received)) return []
  if (isPlainRecord(expected) && isPlainRecord(received)) {
    const keys = [...new Set([...Object.keys(expected), ...Object.keys(received)])].sort()
    const diffs: string[] = []
    for (const key of keys) {
      diffs.push(...jsonValueDiffs(expected[key], received[key], `${pathExpr}.${key}`, limit - diffs.length))
      if (diffs.length >= limit) break
    }
    return diffs.slice(0, limit)
  }
  if (Array.isArray(expected) && Array.isArray(received)) {
    const maxLen = Math.max(expected.length, received.length)
    const diffs: string[] = []
    for (let i = 0; i < maxLen; i++) {
      diffs.push(...jsonValueDiffs(expected[i], received[i], `${pathExpr}[${i}]`, limit - diffs.length))
      if (diffs.length >= limit) break
    }
    return diffs.slice(0, limit)
  }
  return [`${pathExpr} expected ${safePreview(expected)}, received ${safePreview(received)}`]
}

export function requestDiff(expected: RecordedRequestSnapshot, received: RecordedRequestSnapshot): string[] {
  const lines: string[] = []
  if (expected.method.toUpperCase() !== received.method.toUpperCase()) {
    lines.push('method:', `  expected ${expected.method}, received ${received.method}`)
  }
  if (expected.url !== received.url) {
    lines.push('url:', `  expected ${expected.url}`, `  received ${received.url}`)
  }
  const headerKeys = [...new Set([...Object.keys(expected.headers), ...Object.keys(received.headers)])].sort()
  const headerLines: string[] = []
  for (const key of headerKeys) {
    if (expected.headers[key] === received.headers[key]) continue
    if (expected.headers[key] === undefined) headerLines.push(`  ${key} unexpected ${safePreview(received.headers[key])}`)
    else if (received.headers[key] === undefined) headerLines.push(`  ${key} missing expected ${safePreview(expected.headers[key])}`)
    else headerLines.push(`  ${key} expected ${safePreview(expected.headers[key])}, received ${safePreview(received.headers[key])}`)
  }
  if (headerLines.length) lines.push('headers:', ...headerLines.slice(0, 8))

  const expectedBody = tryParseJson(expected.body)
  const receivedBody = tryParseJson(received.body)
  const bodyLines = expectedBody.ok && receivedBody.ok
    ? jsonValueDiffs(expectedBody.value, receivedBody.value).map(line => `  ${line}`)
    : expected.body === received.body
      ? []
      : [`  expected ${safePreview(expected.body)}, received ${safePreview(received.body)}`]
  if (bodyLines.length) lines.push('body:', ...bodyLines)
  return lines
}

async function normalizeFetchInput(input: RequestInfo | URL, init?: RequestInit): Promise<RecordedRequestSnapshot> {
  const url = typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.toString()
      : input.url
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
  const headers = headersToRecord(init?.headers ?? (input instanceof Request ? input.headers : undefined))
  let body = ''
  if (typeof init?.body === 'string') {
    body = init.body
  } else if (init?.body instanceof Uint8Array) {
    body = new TextDecoder().decode(init.body)
  } else if (init?.body instanceof ArrayBuffer) {
    body = new TextDecoder().decode(new Uint8Array(init.body))
  } else if (input instanceof Request && input.body) {
    body = await input.clone().text()
  }
  return { method, url, headers, body }
}

/**
 * Wrap a fetch implementation to record redacted HTTP request/response
 * interactions (including streaming response chunks) into a deterministic
 * `HttpCassette`.
 */
export function createRecordingFetch(
  baseFetch: typeof fetch,
  options: {
    metadata?: Record<string, unknown>
    redaction?: RecorderRedactionOptions
  } = {},
): {
  fetch: typeof fetch
  cassette(): HttpCassette
} {
  const interactions: RecordedHttpInteraction[] = []

  const recordingFetch: typeof fetch = async (input, init) => {
    const rawRequest = await normalizeFetchInput(input, init)
    const redactedRequest = redactRequestSnapshot(rawRequest, options.redaction)
    const response = await baseFetch(input, init)
    const responseHeadersRecord = headersToRecord(response.headers)
    const chunks: string[] = []

    if (!response.body) {
      interactions.push({
        transport: 'http',
        request: redactedRequest,
        response: redactResponseSnapshot({ status: response.status, headers: responseHeadersRecord, chunks }, options.redaction),
      })
      return response
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    const rawChunks: Uint8Array[] = []
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (value && value.byteLength > 0) {
        rawChunks.push(value)
        chunks.push(decoder.decode(value, { stream: true }))
      }
    }
    const trailing = decoder.decode()
    if (trailing) chunks.push(trailing)

    interactions.push({
      transport: 'http',
      request: redactedRequest,
      response: redactResponseSnapshot({ status: response.status, headers: responseHeadersRecord, chunks }, options.redaction),
    })

    let idx = 0
    return new Response(new ReadableStream({
      pull(controller) {
        if (idx >= rawChunks.length) {
          controller.close()
          return
        }
        controller.enqueue(rawChunks[idx++])
      },
    }), { status: response.status, headers: response.headers })
  }

  return {
    fetch: recordingFetch,
    cassette: () => ({
      schema: HTTP_CASSETTE_SCHEMA,
      ...(options.metadata ? { metadata: { ...options.metadata } } : {}),
      interactions: [...interactions],
    }),
  }
}

/**
 * Create a deterministic replay `fetch` backed by a recorded `HttpCassette`.
 * Matches incoming requests against unused recorded interactions after applying
 * the same redaction rules, and fails with a field-level diff on mismatch.
 */
export function createReplayFetch(
  cassette: HttpCassette,
  options: {
    matcher?: RequestMatcher
    redaction?: RecorderRedactionOptions
  } = {},
): {
  fetch: typeof fetch
  remaining(): number
} {
  if (!cassette || cassette.schema !== HTTP_CASSETTE_SCHEMA || !Array.isArray(cassette.interactions)) {
    throw new Error(`Invalid HTTP cassette: expected schema "${HTTP_CASSETTE_SCHEMA}".`)
  }
  const matcher = options.matcher ?? defaultRequestMatcher
  const used = new Set<number>()

  const replayFetch: typeof fetch = async (input, init) => {
    const rawRequest = await normalizeFetchInput(input, init)
    const incoming = redactRequestSnapshot(rawRequest, options.redaction)
    let firstUnused: RecordedHttpInteraction | undefined

    for (let index = 0; index < cassette.interactions.length; index++) {
      if (used.has(index)) continue
      const interaction = cassette.interactions[index]
      firstUnused ??= interaction
      if (matcher(incoming, interaction.request)) {
        used.add(index)
        const encodedChunks = interaction.response.chunks.map(chunk => new TextEncoder().encode(chunk))
        let chunkIdx = 0
        return new Response(new ReadableStream({
          pull(controller) {
            if (chunkIdx >= encodedChunks.length) {
              controller.close()
              return
            }
            controller.enqueue(encodedChunks[chunkIdx++])
          },
        }), {
          status: interaction.response.status,
          headers: interaction.response.headers,
        })
      }
    }

    if (!firstUnused) {
      throw new Error(`Replay cassette exhausted: all ${cassette.interactions.length} recorded interactions have already been consumed.`)
    }
    const diff = requestDiff(firstUnused.request, incoming).join('\n')
    throw new Error(`Replay cassette request mismatch:\n${diff}`)
  }

  return {
    fetch: replayFetch,
    remaining: () => cassette.interactions.length - used.size,
  }
}
