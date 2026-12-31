import crypto from 'node:crypto'
import type { ChatMessage, ToolCall } from '../session/store.js'
import type { ChatDocumentAttachment, ChatImageAttachment } from '../protocol/api.js'
import type { ToolRegistry } from '../tools/registry.js'
import type { ProviderAdapter, ProviderConfig, ProviderDiscoveredModel, ProviderTokenCount, ProviderUsage, StreamEvent } from './types.js'
import { ProviderHttpError, ProviderStreamError, ProviderStreamIdleError, responseHeaders } from './errors.js'
import { ANTHROPIC_MIN_THINKING_BUDGET, effortToThinkingBudget, fitThinkingBudget, validateResponseFormat } from './cache-policy.js'
import type { AwsBedrockCredentials } from './aws-bedrock-identity.js'

const MAX_EVENT_FRAME_BYTES = 16 * 1024 * 1024
const MAX_CONTROL_RESPONSE_BYTES = 4 * 1024 * 1024
const MAX_CONTROL_PAGES = 32
const MAX_CACHE_POINTS = 4
const BEDROCK_RUNTIME_HOST = /^(?:bedrock-runtime(?:-fips)?\.[a-z0-9-]+\.amazonaws\.com|vpce-[a-z0-9-]+\.bedrock-runtime\.[a-z0-9-]+\.vpce\.amazonaws\.com)$/i

type AwsEventFrame = { headers: Record<string, string | number | boolean>; payload: Uint8Array }
type AwsEvent = { type: string; value: Record<string, unknown> }

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function sha256(value: string | Uint8Array): string {
  return crypto.createHash('sha256').update(value).digest('hex')
}

function hmac(key: string | Uint8Array, value: string): Uint8Array {
  return crypto.createHmac('sha256', key).update(value, 'utf8').digest()
}

function hexHmac(key: string | Uint8Array, value: string): string {
  return crypto.createHmac('sha256', key).update(value, 'utf8').digest('hex')
}

function awsEncodePath(pathname: string): string {
  return pathname.split('/').map(segment => encodeURIComponent(decodeURIComponentSafe(segment))
    .replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)).join('/')
}

function decodeURIComponentSafe(value: string): string {
  try { return decodeURIComponent(value) } catch { return value }
}

export function bedrockRegionFromBaseUrl(baseUrl: string): string {
  const url = new URL(baseUrl)
  const match = url.hostname.match(/(?:^|\.)bedrock-runtime(?:-fips)?\.([a-z0-9-]+)\.(?:amazonaws|vpce\.amazonaws)\.com$/i)
  if (!match?.[1]) throw new Error('Unable to determine the AWS region from the Bedrock Runtime endpoint.')
  return match[1]
}

export function bedrockControlPlaneBaseUrl(region: string): string {
  if (!/^[a-z0-9-]{3,32}$/.test(region)) throw new Error('Amazon Bedrock region is invalid.')
  return `https://bedrock.${region}.amazonaws.com`
}

function awsEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}

function awsCanonicalQuery(url: URL): string {
  return [...url.searchParams.entries()]
    .map(([key, value]) => [awsEncode(key), awsEncode(value)] as const)
    .sort(([leftKey, leftValue], [rightKey, rightValue]) => leftKey.localeCompare(rightKey) || leftValue.localeCompare(rightValue))
    .map(([key, value]) => `${key}=${value}`)
    .join('&')
}

export function validateBedrockBaseUrl(value: string): string {
  let url: URL
  try { url = new URL(value) } catch { throw new Error('Amazon Bedrock requires a valid HTTPS Runtime endpoint URL.') }
  if (url.protocol !== 'https:' || !BEDROCK_RUNTIME_HOST.test(url.hostname) || url.username || url.password || url.search || url.hash || url.port) {
    throw new Error('Amazon Bedrock endpoint must be an official regional Bedrock Runtime endpoint or a regional Bedrock VPC endpoint over HTTPS.')
  }
  if (url.pathname !== '/' && /(?:^|\/)\.\.(?:\/|$)/.test(url.pathname)) throw new Error('Amazon Bedrock endpoint path is invalid.')
  return url.toString().replace(/\/$/, '')
}

/** Sign the exact request bytes with AWS Signature Version 4 for service `bedrock`. */
export function signBedrockRequest(input: {
  url: string
  body: string
  credentials: AwsBedrockCredentials
  now?: Date
  method?: 'GET' | 'POST'
  service?: 'bedrock' | 'bedrock-runtime'
  region?: string
}): Record<string, string> {
  const url = new URL(input.url)
  const region = input.region || (url.hostname.startsWith('bedrock.')
    ? url.hostname.match(/^bedrock\.([a-z0-9-]+)\.amazonaws\.com$/i)?.[1]
    : bedrockRegionFromBaseUrl(url.origin))
  if (!region) throw new Error('Unable to determine the AWS region for the Bedrock request.')
  const method = input.method || 'POST'
  const service = input.service || 'bedrock'
  const now = input.now ?? new Date()
  const timestamp = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  const date = timestamp.slice(0, 8)
  const payloadHash = sha256(input.body)
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    host: url.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': timestamp,
    ...(input.credentials.sessionToken ? { 'x-amz-security-token': input.credentials.sessionToken } : {}),
  }
  const names = Object.keys(headers).sort()
  const canonicalHeaders = names.map(name => `${name}:${headers[name]!.trim().replace(/\s+/g, ' ')}\n`).join('')
  const signedHeaders = names.join(';')
  const canonicalRequest = [method, awsEncodePath(url.pathname), awsCanonicalQuery(url), canonicalHeaders, signedHeaders, payloadHash].join('\n')
  const scope = `${date}/${region}/${service}/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', timestamp, scope, sha256(canonicalRequest)].join('\n')
  const dateKey = hmac(`AWS4${input.credentials.secretAccessKey}`, date)
  const regionKey = hmac(dateKey, region)
  const serviceKey = hmac(regionKey, service)
  const signingKey = hmac(serviceKey, 'aws4_request')
  const signature = hexHmac(signingKey, stringToSign)
  const authorization = `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  const { host: _host, ...requestHeaders } = headers
  return { ...requestHeaders, Authorization: authorization }
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function readU16(data: Uint8Array, offset: number): number {
  return (data[offset]! << 8) | data[offset + 1]!
}

function readU32(data: Uint8Array, offset: number): number {
  return new DataView(data.buffer, data.byteOffset + offset, 4).getUint32(0, false)
}

function parseEventHeaders(data: Uint8Array): Record<string, string | number | boolean> {
  const result: Record<string, string | number | boolean> = {}
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let offset = 0
  while (offset < data.length) {
    const nameLength = data[offset++]!
    if (!nameLength || offset + nameLength + 1 > data.length) throw new Error('Malformed AWS EventStream header name.')
    const name = decoder.decode(data.subarray(offset, offset + nameLength))
    offset += nameLength
    const type = data[offset++]!
    let value: string | number | boolean
    switch (type) {
      case 0: value = true; break
      case 1: value = false; break
      case 2: if (offset + 1 > data.length) throw new Error('Truncated AWS EventStream byte header.'); value = data[offset++]!; break
      case 3: if (offset + 2 > data.length) throw new Error('Truncated AWS EventStream short header.'); value = readU16(data, offset); offset += 2; break
      case 4: if (offset + 4 > data.length) throw new Error('Truncated AWS EventStream integer header.'); value = readU32(data, offset); offset += 4; break
      case 5: if (offset + 8 > data.length) throw new Error('Truncated AWS EventStream long header.'); value = Number(new DataView(data.buffer, data.byteOffset + offset, 8).getBigInt64(0, false)); offset += 8; break
      case 6: { if (offset + 2 > data.length) throw new Error('Truncated AWS EventStream byte-array header.'); const length = readU16(data, offset); offset += 2 + length; if (offset > data.length) throw new Error('Truncated AWS EventStream byte-array value.'); value = '[binary]'; break }
      case 7: { if (offset + 2 > data.length) throw new Error('Truncated AWS EventStream string header.'); const length = readU16(data, offset); offset += 2; if (offset + length > data.length) throw new Error('Truncated AWS EventStream string value.'); value = decoder.decode(data.subarray(offset, offset + length)); offset += length; break }
      case 8: if (offset + 8 > data.length) throw new Error('Truncated AWS EventStream timestamp header.'); value = Number(new DataView(data.buffer, data.byteOffset + offset, 8).getBigInt64(0, false)); offset += 8; break
      case 9: if (offset + 16 > data.length) throw new Error('Truncated AWS EventStream UUID header.'); value = '[uuid]'; offset += 16; break
      default: throw new Error(`Unsupported AWS EventStream header type ${type}.`)
    }
    result[name] = value
  }
  return result
}

/** Decode and CRC-validate a complete AWS EventStream message. */
export function decodeBedrockEventFrame(frame: Uint8Array): AwsEventFrame {
  if (frame.length < 16 || frame.length > MAX_EVENT_FRAME_BYTES) throw new Error('Invalid AWS EventStream frame length.')
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
  const totalLength = view.getUint32(0, false)
  const headersLength = view.getUint32(4, false)
  if (totalLength !== frame.length || headersLength > totalLength - 16) throw new Error('Invalid AWS EventStream frame dimensions.')
  if (crc32(frame.subarray(0, 8)) !== view.getUint32(8, false)) throw new Error('AWS EventStream prelude CRC validation failed.')
  if (crc32(frame.subarray(0, frame.length - 4)) !== view.getUint32(frame.length - 4, false)) throw new Error('AWS EventStream message CRC validation failed.')
  const headerEnd = 12 + headersLength
  return { headers: parseEventHeaders(frame.subarray(12, headerEnd)), payload: frame.subarray(headerEnd, frame.length - 4) }
}

async function readWithTimeout(reader: ReadableStreamDefaultReader<Uint8Array>, timeoutMs: number, signal: AbortSignal | undefined, hasOutput: boolean) {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('Provider request aborted.')
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    const races: Promise<ReadableStreamReadResult<Uint8Array>>[] = [reader.read()]
    if (timeoutMs > 0) races.push(new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ProviderStreamIdleError(timeoutMs, !hasOutput)), timeoutMs) }))
    if (signal) races.push(new Promise<never>((_, reject) => { onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error('Provider request aborted.')); signal.addEventListener('abort', onAbort, { once: true }) }))
    return await Promise.race(races)
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort && signal) signal.removeEventListener('abort', onAbort)
  }
}

async function* bedrockEvents(body: ReadableStream<Uint8Array>, signal: AbortSignal, idleTimeoutMs: number): AsyncGenerator<AwsEvent> {
  const reader = body.getReader()
  let buffer = new Uint8Array(0)
  let emitted = false
  try {
    while (true) {
      const next = await readWithTimeout(reader, idleTimeoutMs, signal, emitted)
      if (next.done) break
      if (!next.value?.length) continue
      const joined = new Uint8Array(buffer.length + next.value.length)
      joined.set(buffer)
      joined.set(next.value, buffer.length)
      buffer = joined
      while (buffer.length >= 12) {
        const total = readU32(buffer, 0)
        if (total < 16 || total > MAX_EVENT_FRAME_BYTES) throw new Error(`AWS EventStream frame length ${total} is outside the accepted range.`)
        if (buffer.length < total) break
        const frame = decodeBedrockEventFrame(buffer.subarray(0, total))
        buffer = buffer.slice(total)
        const messageType = frame.headers[':message-type']
        const eventName = messageType === 'exception' ? frame.headers[':exception-type'] : frame.headers[':event-type']
        const payloadText = new TextDecoder('utf-8', { fatal: true }).decode(frame.payload)
        let value: unknown = {}
        if (payloadText) value = JSON.parse(payloadText)
        if (!isRecord(value)) throw new Error(`Bedrock stream frame has a non-object payload.`)
        if (messageType === 'error' || messageType === 'exception') {
          const code = messageType === 'error' ? frame.headers[':error-code'] : eventName
          const message = messageType === 'error' ? frame.headers[':error-message'] : value.message
          throw new ProviderStreamError('Amazon Bedrock', String(code || 'unknown'), String(message || (typeof eventName === 'string' ? eventName : 'request failed')))
        }
        if (typeof eventName !== 'string') continue
        emitted = true
        yield { type: eventName, value }
      }
    }
    if (buffer.length) throw new Error(`Amazon Bedrock stream ended with ${buffer.length} incomplete EventStream bytes.`)
  } finally {
    try { await reader.cancel() } catch { /* stream may already be closed */ }
  }
}

function safeToolInput(raw: string): Record<string, unknown> {
  try { const value: unknown = JSON.parse(raw || '{}'); return isRecord(value) ? value : {} } catch { return {} }
}

type BedrockContentBlock = Record<string, unknown>
type BedrockMessage = { role: 'user' | 'assistant'; content: BedrockContentBlock[] }
type BedrockCacheHint = { type: 'ephemeral' | 'persistent'; ttl?: '5m' | '1h' }

function pushMessage(messages: BedrockMessage[], role: 'user' | 'assistant', blocks: BedrockContentBlock[]): void {
  if (!blocks.length) return
  const previous = messages.at(-1)
  if (previous?.role === role) previous.content.push(...blocks)
  else messages.push({ role, content: [...blocks] })
}

const IMAGE_FORMATS: Readonly<Record<ChatImageAttachment['mediaType'], string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/gif': 'gif',
  'image/webp': 'webp',
}

const DOCUMENT_FORMATS: Readonly<Record<ChatDocumentAttachment['mediaType'], string>> = {
  'application/pdf': 'pdf',
  'text/csv': 'csv',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'text/html': 'html',
  'text/plain': 'txt',
  'text/markdown': 'md',
}

function bedrockDocumentName(filename: string, names: Set<string>): string {
  const base = filename.replace(/\.[^.]*$/, '').replace(/[^a-zA-Z0-9 ()[\]-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || 'document'
  let name = base
  for (let index = 2; names.has(name); index++) {
    const suffix = ` ${index}`
    name = `${base.slice(0, 200 - suffix.length).trimEnd()}${suffix}`
  }
  names.add(name)
  return name
}

function lowerImage(image: ChatImageAttachment): BedrockContentBlock {
  return { image: { format: IMAGE_FORMATS[image.mediaType], source: { bytes: image.data } } }
}

function lowerDocument(document: ChatDocumentAttachment, names: Set<string>): BedrockContentBlock[] {
  const name = bedrockDocumentName(document.filename, names)
  const block: BedrockContentBlock = {
    document: { format: DOCUMENT_FORMATS[document.mediaType], name, source: { bytes: document.data } },
  }
  return name !== document.filename.replace(/\.[^.]*$/, '').slice(0, 200)
    ? [{ text: `Attached file ${JSON.stringify(document.filename)} is labelled ${JSON.stringify(name)}.` }, block]
    : [block]
}

function cachePoint(hint: BedrockCacheHint, model: string, count: { value: number }): BedrockContentBlock | undefined {
  if (count.value >= MAX_CACHE_POINTS || !supportsBedrockPromptCaching(model)) return undefined
  count.value++
  const ttl = hint.ttl === '1h' && supportsOneHourCache(model) ? '1h' : undefined
  return { cachePoint: { type: 'default', ...(ttl ? { ttl } : {}) } }
}

/** Explicit Converse cache support is deliberately allow-listed from AWS's model/API matrix. */
const BEDROCK_CONVERSE_CACHE_MODELS = [
  'anthropic.claude-haiku-5-5',
  'anthropic.claude-sonnet-5-5',
  'anthropic.claude-opus-5-5',
  'anthropic.claude-fable-5-2',
  'anthropic.claude-mythos-5-2',
  'anthropic.claude-fable-5-1',
  'anthropic.claude-mythos-5-1',
  'anthropic.claude-fable-5',
  'anthropic.claude-mythos-5',
  'anthropic.claude-opus-5',
  'anthropic.claude-sonnet-5',
  'anthropic.claude-opus-4-8',
  'anthropic.claude-opus-4-7',
  'anthropic.claude-opus-4-6-v1',
  'anthropic.claude-opus-4-5-20251101-v1:0',
  'anthropic.claude-sonnet-4-6',
  'anthropic.claude-haiku-4-5-20251001-v1:0',
  'amazon.nova-2-lite-v1:0',
  'amazon.nova-pro-v1:0',
  'amazon.nova-lite-v1:0',
  'amazon.nova-micro-v1:0',
] as const

function normalizedBedrockModelId(value: string): string {
  const id = value.toLowerCase()
  const marker = id.indexOf('anthropic.claude-')
  if (marker >= 0) return id.slice(marker)
  const novaMarker = id.indexOf('amazon.nova-')
  return novaMarker >= 0 ? id.slice(novaMarker) : id
}

export function supportsBedrockPromptCaching(modelId: string): boolean {
  // Model IDs are exact capability keys. Prefix matching is unsafe here:
  // e.g. `claude-fable-5` must not accidentally opt `claude-fable-5-2` in.
  const normalized = normalizedBedrockModelId(modelId)
  return (BEDROCK_CONVERSE_CACHE_MODELS as readonly string[]).includes(normalized)
}

function supportsBedrockToolCache(modelId: string): boolean {
  return normalizedBedrockModelId(modelId).startsWith('anthropic.claude-') && supportsBedrockPromptCaching(modelId)
}

function supportsOneHourCache(modelId: string): boolean {
  return supportsBedrockPromptCaching(modelId) && normalizedBedrockModelId(modelId).startsWith('anthropic.claude-')
}

function mergeRecord(...values: unknown[]): Record<string, unknown> {
  const merged: Record<string, unknown> = {}
  for (const value of values) if (isRecord(value)) Object.assign(merged, value)
  return merged
}

function claudeThinkingSettings(cfg: ProviderConfig, extra: Record<string, unknown>): Record<string, unknown> {
  const fields = mergeRecord(extra.additionalModelRequestFields)
  if (cfg.thinkingMode === 'disabled') return fields
  if (isRecord(fields.thinking) || (!cfg.reasoningEffort && cfg.thinkingBudgetTokens === undefined && cfg.thinkingMode !== 'adaptive')) return fields
  const model = cfg.model.toLowerCase()
  if (!model.includes('anthropic.claude-')) return fields
  const effort = cfg.reasoningEffort
  const adaptive = cfg.thinkingMode === 'adaptive'
    || (cfg.thinkingMode !== 'enabled' && /claude-(?:[a-z]+-)?(?:4-(?:6|7|8)(?:-|\.|:|$)|5(?:-|\.|:|$))/.test(model))
  if (adaptive) {
    fields.thinking = { type: 'adaptive' }
    if (effort) {
      const configuredOutput = mergeRecord(fields.output_config)
      fields.output_config = { ...configuredOutput, effort }
    }
    return fields
  }
  const maxTokens = cfg.maxOutputTokens || cfg.maxTokens || (typeof extra.maxTokens === 'number' ? extra.maxTokens : 4096)
  const requested = cfg.thinkingBudgetTokens ?? (effort ? effortToThinkingBudget(effort) : ANTHROPIC_MIN_THINKING_BUDGET)
  const budget = fitThinkingBudget(requested, maxTokens, ANTHROPIC_MIN_THINKING_BUDGET)
  if (budget !== undefined) fields.thinking = { type: 'enabled', budget_tokens: budget }
  return fields
}

function normalizeToolChoice(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'string') {
    if (value === 'auto') return { auto: {} }
    if (value === 'required' || value === 'any') return { any: {} }
    return undefined
  }
  if (!isRecord(value)) return undefined
  if (value.type === 'auto') return { auto: {} }
  if (value.type === 'required' || value.type === 'any') return { any: {} }
  if (value.type === 'tool' && typeof value.name === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value.name)) return { tool: { name: value.name } }
  return undefined
}

export function buildBedrockConverseRequest(
  cfg: ProviderConfig,
  input: ChatMessage[],
  tools: ReturnType<ToolRegistry['schemas']>,
): Record<string, unknown> {
  const extra = isRecord(cfg.extra) ? cfg.extra : {}
  const canonicalCache = cfg.cache && cfg.cache.mode !== 'none' && (cfg.cache.enabled === true || cfg.cache.mode === 'auto' || cfg.cache.mode === 'explicit')
    ? {
        enabled: true,
        ...(cfg.cache.ttl ? { ttl: cfg.cache.ttl } : {}),
        ...(cfg.cache.targets?.tools === false ? { tools: false } : {}),
        ...(cfg.cache.targets?.system === false ? { system: false } : {}),
      }
    : {}
  const globalCache = mergeRecord(canonicalCache, isRecord(extra.promptCache) ? extra.promptCache : extra.promptCache === true ? { enabled: true } : {})
  const cacheEnabled = globalCache.enabled === true || extra.promptCache === true
  const defaultCacheHint: BedrockCacheHint = {
    type: 'ephemeral',
    ...(globalCache.ttl === '1h' || globalCache.ttl === '5m' ? { ttl: globalCache.ttl } : {}),
  }
  const cacheCount = { value: 0 }

  const imageCount = input.reduce((count, message) => count + (message.images?.length || 0), 0)
  const documentCount = input.reduce((count, message) => count + (message.documents?.length || 0), 0)
  if (imageCount > 20) throw new Error('Amazon Bedrock Converse supports at most 20 images in one request.')
  if (documentCount > 5) throw new Error('Amazon Bedrock Converse supports at most five documents in one request.')

  const toolSpecs: BedrockContentBlock[] = tools.map(tool => ({ toolSpec: {
    name: String(tool.function.name).slice(0, 64),
    ...(typeof tool.function.description === 'string' && tool.function.description.trim() ? { description: tool.function.description } : {}),
    inputSchema: { json: isRecord(tool.function.parameters) ? tool.function.parameters : { type: 'object', properties: {} } },
  } }))
  const useToolConfig = toolSpecs.length > 0 && extra.toolChoice !== 'none'
  const cachePlan = new Map<number, BedrockCacheHint>()
  let toolCacheHint: BedrockCacheHint | undefined
  if (supportsBedrockPromptCaching(cfg.model)) {
    const orderedHints: Array<{ index: number | 'tools'; hint: BedrockCacheHint }> = []
    if (useToolConfig && cacheEnabled && globalCache.tools !== false && supportsBedrockToolCache(cfg.model)) {
      orderedHints.push({ index: 'tools', hint: defaultCacheHint })
    }
    // Converse serializes `system` before `messages`, regardless of where a
    // system entry appeared in TermAgent's canonical history array.
    input.forEach((message, index) => {
      if (message.role !== 'system') return
      const hint = message.cache || (cacheEnabled && globalCache.system !== false ? defaultCacheHint : undefined)
      if (hint) orderedHints.push({ index, hint })
    })
    input.forEach((message, index) => {
      if (message.role === 'system' || !message.cache) return
      orderedHints.push({ index, hint: message.cache })
    })
    let sawFiveMinuteCheckpoint = false
    for (const item of orderedHints) {
      const wantsOneHour = item.hint.ttl === '1h' && supportsOneHourCache(cfg.model) && !sawFiveMinuteCheckpoint
      const effective: BedrockCacheHint = { ...item.hint, ttl: wantsOneHour ? '1h' : '5m' }
      if (!wantsOneHour) sawFiveMinuteCheckpoint = true
      if (item.index === 'tools') toolCacheHint = effective
      else cachePlan.set(item.index, effective)
    }
  }
  if (toolCacheHint) {
    const point = cachePoint(toolCacheHint, cfg.model, cacheCount)
    if (point) toolSpecs.push(point)
  }

  const system: BedrockContentBlock[] = []
  const messages: BedrockMessage[] = []
  const documentNames = new Set<string>()
  for (let messageIndex = 0; messageIndex < input.length; messageIndex++) {
    const message = input[messageIndex]!
    const messageCache = cachePlan.get(messageIndex)
    if (message.role === 'system') {
      if (message.images?.length || message.documents?.length) throw new Error('Amazon Bedrock system prompts support text only; move attachments to a user message.')
      if (message.content) system.push({ text: message.content })
      const hint = messageCache || (cacheEnabled && globalCache.system !== false ? defaultCacheHint : undefined)
      if (hint) {
        const point = cachePoint(hint, cfg.model, cacheCount)
        if (point) system.push(point)
      }
      continue
    }
    if (message.role === 'user') {
      const blocks: BedrockContentBlock[] = []
      if (message.content) blocks.push({ text: message.content })
      for (const image of message.images || []) blocks.push(lowerImage(image))
      for (const document of message.documents || []) blocks.push(...lowerDocument(document, documentNames))
      if (message.documents?.length && !blocks.some(block => typeof block.text === 'string')) {
        blocks.unshift({ text: 'Please review the attached document(s).' })
      }
      if (!blocks.length) blocks.push({ text: ' ' })
      if (messageCache) {
        const point = cachePoint(messageCache, cfg.model, cacheCount)
        if (point) blocks.push(point)
      }
      pushMessage(messages, 'user', blocks)
      continue
    }
    if (message.role === 'assistant') {
      if (message.images?.length || message.documents?.length) throw new Error('Amazon Bedrock assistant history does not support media attachments; attach media to a user or tool-result message.')
      const blocks: BedrockContentBlock[] = []
      if (message.reasoningParts?.length) {
        for (const part of message.reasoningParts) {
          if (part.signature && part.text) blocks.push({ reasoningContent: { reasoningText: { text: part.text, signature: part.signature } } })
          else if (part.redactedData) blocks.push({ reasoningContent: { redactedContent: part.redactedData } })
        }
      } else if (message.reasoningSignature && message.reasoning) {
        blocks.push({ reasoningContent: { reasoningText: { text: message.reasoning, signature: message.reasoningSignature } } })
      } else if (message.reasoningRedactedData) {
        blocks.push({ reasoningContent: { redactedContent: message.reasoningRedactedData } })
      }
      if (message.content) blocks.push({ text: message.content })
      for (const call of message.tool_calls || []) {
        blocks.push({ toolUse: { toolUseId: call.id, name: call.function.name.slice(0, 64), input: safeToolInput(call.function.arguments) } })
      }
      if (messageCache) {
        const point = cachePoint(messageCache, cfg.model, cacheCount)
        if (point) blocks.push(point)
      }
      pushMessage(messages, 'assistant', blocks)
      continue
    }
    const resultContent: BedrockContentBlock[] = []
    if (message.content) resultContent.push({ text: message.content })
    for (const image of message.images || []) resultContent.push(lowerImage(image))
    for (const document of message.documents || []) resultContent.push(...lowerDocument(document, documentNames))
    if (message.documents?.length && !resultContent.some(block => typeof block.text === 'string')) {
      resultContent.unshift({ text: 'Attached document result.' })
    }
    if (!resultContent.length) resultContent.push({ text: ' ' })
    const resultBlock = { toolResult: { toolUseId: message.tool_call_id || '', content: resultContent } }
    const blocks: BedrockContentBlock[] = [resultBlock]
    if (messageCache) {
      const point = cachePoint(messageCache, cfg.model, cacheCount)
      if (point) blocks.push(point)
    }
    pushMessage(messages, 'user', blocks)
  }

  const topP = typeof extra.topP === 'number' && Number.isFinite(extra.topP) ? extra.topP : undefined
  const maxTokens = cfg.maxOutputTokens || cfg.maxTokens || (typeof extra.maxTokens === 'number' ? extra.maxTokens : undefined)
  const toolChoice = normalizeToolChoice(extra.toolChoice)
  const body: Record<string, unknown> = {
    messages,
    ...(system.length ? { system } : {}),
    ...(useToolConfig ? { toolConfig: { tools: toolSpecs, ...(toolChoice ? { toolChoice } : {}) } } : {}),
    ...(maxTokens || typeof cfg.temperature === 'number' || topP !== undefined || Array.isArray(extra.stopSequences) ? { inferenceConfig: {
      ...(maxTokens ? { maxTokens } : {}),
      ...(typeof cfg.temperature === 'number' ? { temperature: cfg.temperature } : {}),
      ...(topP === undefined ? {} : { topP }),
      ...(Array.isArray(extra.stopSequences) ? { stopSequences: extra.stopSequences.filter(item => typeof item === 'string').slice(0, 16) } : {}),
    } } : {}),
  }
  const additionalFields = claudeThinkingSettings(cfg, extra)
  if (Object.keys(additionalFields).length) body.additionalModelRequestFields = additionalFields
  if (isRecord(extra.guardrailConfig)) body.guardrailConfig = extra.guardrailConfig
  if (isRecord(extra.requestMetadata)) body.requestMetadata = extra.requestMetadata
  if (isRecord(extra.serviceTier)) body.serviceTier = extra.serviceTier
  if (cfg.responseFormat) {
    const format = validateResponseFormat(cfg.responseFormat)
    if (format.type === 'json_schema') {
      body.outputConfig = {
        textFormat: {
          type: 'json_schema',
          structure: {
            jsonSchema: {
              name: format.name,
              ...(format.description ? { description: format.description } : {}),
              schema: JSON.stringify(format.schema),
            },
          },
        },
      }
    }
  }
  if (isRecord(extra.outputConfig)) body.outputConfig = extra.outputConfig
  return body
}

function normalizeBedrockUsage(raw: Record<string, unknown> | undefined): ProviderUsage | undefined {
  if (!raw) return undefined
  const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined
  const inputTokens = count(raw.inputTokens) ?? 0
  const outputTokens = count(raw.outputTokens) ?? 0
  const cacheReadTokens = count(raw.cacheReadInputTokens)
  const cacheWriteTokens = count(raw.cacheWriteInputTokens)
  const totalTokens = count(raw.totalTokens) ?? inputTokens + outputTokens + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0)
  if (!['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadInputTokens', 'cacheWriteInputTokens'].some(key => count(raw[key]) !== undefined)) return undefined
  return { inputTokens, outputTokens, totalTokens, cacheTokensExcludedFromInput: true,
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }), ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }), }
}

async function readResponseTextBounded(response: Response, limit: number, purpose: string): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) {
        await reader.cancel().catch(() => undefined)
        throw new Error(`Amazon Bedrock ${purpose} exceeded the ${Math.floor(limit / 1024)} KiB safety limit.`)
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    try { reader.releaseLock() } catch { /* already released/cancelled */ }
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, total)) }
  catch { throw new Error(`Amazon Bedrock ${purpose} was not valid UTF-8.`) }
}

async function boundedResponseJson(response: Response, limit = MAX_CONTROL_RESPONSE_BYTES): Promise<Record<string, unknown>> {
  const text = await readResponseTextBounded(response, limit, 'JSON response')
  let value: unknown
  try { value = text ? JSON.parse(text) : {} } catch { throw new Error('Amazon Bedrock returned invalid JSON.') }
  if (!isRecord(value)) throw new Error('Amazon Bedrock returned an invalid response object.')
  return value
}

async function bedrockJsonRequest(input: {
  url: string
  method: 'GET' | 'POST'
  body?: string
  credentials: AwsBedrockCredentials
  region: string
  signal: AbortSignal
}): Promise<Record<string, unknown>> {
  const body = input.body || ''
  const headers = signBedrockRequest({
    url: input.url,
    body,
    credentials: input.credentials,
    method: input.method,
    region: input.region,
    service: 'bedrock',
  })
  let response: Response
  try {
    response = await fetch(input.url, {
      method: input.method,
      headers: { accept: 'application/json', ...headers },
      ...(input.method === 'POST' ? { body } : {}),
      signal: input.signal,
      redirect: 'error',
    })
  } catch (error) {
    if (input.signal.aborted) throw input.signal.reason instanceof Error ? input.signal.reason : new Error('Amazon Bedrock request cancelled.')
    throw new Error(`Unable to reach the Amazon Bedrock endpoint: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) {
    let raw = '[Amazon Bedrock error response omitted because its body exceeded the 8 KiB limit or could not be decoded.]'
    try { raw = await readResponseTextBounded(response, 8_192, 'error response') }
    catch (error) { if (input.signal.aborted) throw error }
    throw new ProviderHttpError(response.status, raw, responseHeaders(response))
  }
  return boundedResponseJson(response)
}

function strings(value: unknown, max = 32): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0).slice(0, max)
}

function modelIdFromArn(value: string): string {
  const marker = value.lastIndexOf('/')
  return marker >= 0 ? value.slice(marker + 1) : value
}

function modelCapabilities(summary: Record<string, unknown>): ProviderDiscoveredModel['capabilities'] {
  const input = strings(summary.inputModalities)
  const output = strings(summary.outputModalities)
  return {
    ...(typeof summary.toolUseSupported === 'boolean' ? { tools: summary.toolUseSupported } : {}),
    ...(typeof summary.responseStreamingSupported === 'boolean' ? { streaming: summary.responseStreamingSupported } : {}),
    ...(input.length ? { vision: input.includes('IMAGE'), audio: input.includes('AUDIO'), video: input.includes('VIDEO') } : {}),
    ...(output.includes('AUDIO') ? { audio: true } : {}),
    ...(typeof summary.modelId === 'string' && /anthropic\.claude-/.test(summary.modelId) ? { reasoning: true } : {}),
  }
}

function nextTokenFrom(value: Record<string, unknown>): string | undefined {
  return typeof value.nextToken === 'string' && value.nextToken.length > 0 && value.nextToken.length <= 2048
    ? value.nextToken
    : undefined
}

async function listInferenceProfileSummaries(input: {
  baseUrl: string
  type: 'SYSTEM_DEFINED' | 'APPLICATION'
  credentials: AwsBedrockCredentials
  region: string
  signal: AbortSignal
}): Promise<Record<string, unknown>[]> {
  const results: Record<string, unknown>[] = []
  let nextToken: string | undefined
  const seen = new Set<string>()
  for (let page = 0; page < MAX_CONTROL_PAGES; page++) {
    const url = new URL('/inference-profiles', input.baseUrl)
    url.searchParams.set('maxResults', '1000')
    url.searchParams.set('type', input.type)
    if (nextToken) url.searchParams.set('nextToken', nextToken)
    const value = await bedrockJsonRequest({ url: url.toString(), method: 'GET', credentials: input.credentials, region: input.region, signal: input.signal })
    const key = 'inferenceProfileSummaries'
    for (const item of Array.isArray(value[key]) ? value[key] as unknown[] : []) if (isRecord(item)) results.push(item)
    nextToken = nextTokenFrom(value)
    if (!nextToken) return results
    if (seen.has(nextToken)) throw new Error('Amazon Bedrock returned a repeated inference-profile pagination token.')
    seen.add(nextToken)
  }
  if (nextToken) throw new Error('Amazon Bedrock inference-profile inventory exceeded the 32-page safety limit.')
  return results
}

async function inspectInferenceProfile(input: {
  baseUrl: string
  identifier: string
  credentials: AwsBedrockCredentials
  region: string
  signal: AbortSignal
}): Promise<Record<string, unknown>> {
  const url = new URL(`/inference-profiles/${encodeURIComponent(input.identifier)}`, input.baseUrl)
  return bedrockJsonRequest({ url: url.toString(), method: 'GET', credentials: input.credentials, region: input.region, signal: input.signal })
}

async function withConcurrency<T, R>(items: readonly T[], concurrency: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = cursor++
      if (index >= items.length) return
      results[index] = await task(items[index]!)
    }
  })
  await Promise.all(workers)
  return results
}

export class AmazonBedrockProvider implements ProviderAdapter {
  readonly id = 'amazon-bedrock'
  readonly contractVersion = 1 as const
  readonly adapterId = 'amazon-bedrock'
  readonly protocol = 'bedrock-converse' as const
  readonly model: string
  readonly config: ProviderConfig

  constructor(private readonly cfg: ProviderConfig) {
    this.model = cfg.model
    this.config = cfg
    validateBedrockBaseUrl(cfg.baseUrl)
  }

  async countTokens(messages: ChatMessage[], tools: ReturnType<ToolRegistry['schemas']>, signal: AbortSignal): Promise<ProviderTokenCount | undefined> {
    if (!this.cfg.resolveAwsCredentials || signal.aborted) return undefined
    const endpoint = validateBedrockBaseUrl(this.cfg.baseUrl)
    const region = bedrockRegionFromBaseUrl(endpoint)
    const request = buildBedrockConverseRequest(this.cfg, messages, tools)
    const converse: Record<string, unknown> = {
      messages: request.messages,
      ...(request.system ? { system: request.system } : {}),
      ...(request.toolConfig ? { toolConfig: request.toolConfig } : {}),
      ...(request.additionalModelRequestFields ? { additionalModelRequestFields: request.additionalModelRequestFields } : {}),
    }
    const body = JSON.stringify({ input: { converse } })
    const url = `${endpoint}/model/${encodeURIComponent(this.cfg.model)}/count-tokens`
    const credentials = await this.cfg.resolveAwsCredentials(signal)
    try {
      const result = await bedrockJsonRequest({ url, method: 'POST', body, credentials, region, signal })
      return typeof result.inputTokens === 'number' && Number.isSafeInteger(result.inputTokens) && result.inputTokens >= 0
        ? { inputTokens: result.inputTokens, source: 'amazon-bedrock-count-tokens' }
        : undefined
    } catch (error) {
      if (error instanceof ProviderHttpError && [404, 405].includes(error.status)) return undefined
      throw error
    }
  }

  async listModels(signal: AbortSignal): Promise<ProviderDiscoveredModel[]> {
    if (!this.cfg.resolveAwsCredentials) {
      throw new Error('Amazon Bedrock model discovery requires AWS cloud identity (SigV4); a Bedrock bearer API key only authenticates model invocation.')
    }
    const runtimeEndpoint = validateBedrockBaseUrl(this.cfg.baseUrl)
    const region = bedrockRegionFromBaseUrl(runtimeEndpoint)
    const baseUrl = bedrockControlPlaneBaseUrl(region)
    const credentials = await this.cfg.resolveAwsCredentials(signal)

    const foundationResponse = await bedrockJsonRequest({
      url: new URL('/foundation-models', baseUrl).toString(),
      method: 'GET', credentials, region, signal,
    })
    const foundationModels: ProviderDiscoveredModel[] = []
    const foundationById = new Map<string, ProviderDiscoveredModel>()
    for (const raw of Array.isArray(foundationResponse.modelSummaries) ? foundationResponse.modelSummaries : []) {
      if (!isRecord(raw) || typeof raw.modelId !== 'string' || !raw.modelId.trim()) continue
      const id = raw.modelId
      const item: ProviderDiscoveredModel = {
        id,
        label: typeof raw.modelName === 'string' && raw.modelName ? raw.modelName : id,
        ...(typeof raw.providerName === 'string' ? { owner: raw.providerName } : {}),
        family: id.split('.')[0],
        format: 'bedrock-foundation-model',
        capabilities: modelCapabilities(raw),
      }
      foundationModels.push(item)
      foundationById.set(id, item)
    }

    const [systemSummaries, applicationSummaries] = await Promise.all([
      listInferenceProfileSummaries({ baseUrl, type: 'SYSTEM_DEFINED', credentials, region, signal }),
      listInferenceProfileSummaries({ baseUrl, type: 'APPLICATION', credentials, region, signal }),
    ])
    const systemProfiles: ProviderDiscoveredModel[] = systemSummaries.flatMap(summary => {
      const id = typeof summary.inferenceProfileId === 'string' ? summary.inferenceProfileId : undefined
      if (!id) return []
      const backingModelIds = (Array.isArray(summary.models) ? summary.models : [])
        .flatMap(model => isRecord(model) && typeof model.modelArn === 'string' ? [modelIdFromArn(model.modelArn)] : [])
      const backing = backingModelIds.map(modelId => foundationById.get(modelId)).find(Boolean)
      return [{
        id,
        label: typeof summary.inferenceProfileName === 'string' ? summary.inferenceProfileName : id,
        ...(backing?.owner ? { owner: backing.owner } : {}),
        family: backing?.family || id.split('.')[0],
        format: 'bedrock-inference-profile',
        ...(typeof summary.inferenceProfileArn === 'string' ? { resourceArn: summary.inferenceProfileArn } : {}),
        ...(typeof summary.status === 'string' ? { status: summary.status } : {}),
        ...(typeof summary.description === 'string' ? { description: summary.description } : {}),
        backingModelIds,
        ...(backing?.capabilities ? { capabilities: backing.capabilities } : {}),
      }]
    })

    const applicationProfiles = await withConcurrency(applicationSummaries, 4, async summary => {
      const identifier = typeof summary.inferenceProfileId === 'string'
        ? summary.inferenceProfileId
        : typeof summary.inferenceProfileArn === 'string' ? summary.inferenceProfileArn : undefined
      if (!identifier) return undefined
      // GetInferenceProfile returns the application profile's authoritative ARN,
      // status and backing model ARN list; list summaries alone are not enough
      // to inspect model-source details safely.
      const detail = await inspectInferenceProfile({ baseUrl, identifier, credentials, region, signal })
      const id = typeof detail.inferenceProfileId === 'string' ? detail.inferenceProfileId : identifier
      const backingModelIds = (Array.isArray(detail.models) ? detail.models : [])
        .flatMap(model => isRecord(model) && typeof model.modelArn === 'string' ? [modelIdFromArn(model.modelArn)] : [])
      const backing = backingModelIds.map(modelId => foundationById.get(modelId)).find(Boolean)
      return {
        id,
        label: typeof detail.inferenceProfileName === 'string' ? detail.inferenceProfileName : id,
        ...(backing?.owner ? { owner: backing.owner } : {}),
        family: backing?.family || id.split('.')[0],
        format: 'bedrock-application-inference-profile',
        ...(typeof detail.inferenceProfileArn === 'string' ? { resourceArn: detail.inferenceProfileArn } : {}),
        ...(typeof detail.status === 'string' ? { status: detail.status } : {}),
        ...(typeof detail.description === 'string' ? { description: detail.description } : {}),
        backingModelIds,
        ...(backing?.capabilities ? { capabilities: backing.capabilities } : {}),
      } satisfies ProviderDiscoveredModel
    })

    const unique = new Map<string, ProviderDiscoveredModel>()
    for (const item of [...foundationModels, ...systemProfiles, ...applicationProfiles]) {
      if (item) unique.set(item.id, item)
    }
    return [...unique.values()].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
  }

  async *stream(messages: ChatMessage[], tools: ReturnType<ToolRegistry['schemas']>, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    if (!this.cfg.model?.trim()) throw new Error('Amazon Bedrock requires a model ID.')
    const endpoint = validateBedrockBaseUrl(this.cfg.baseUrl)
    const url = `${endpoint}/model/${encodeURIComponent(this.cfg.model)}/converse-stream`
    const body = JSON.stringify(buildBedrockConverseRequest(this.cfg, messages, tools))
    const bearer = this.cfg.apiKey?.trim()
    const cloudIdentity = this.cfg.authMethod === 'cloud-identity'
    if (!bearer && !cloudIdentity) throw new Error('No Amazon Bedrock bearer API key or AWS cloud identity is configured.')

    const headers: Record<string, string> = { accept: 'application/vnd.amazon.eventstream', 'content-type': 'application/json' }
    if (cloudIdentity) {
      if (!this.cfg.resolveAwsCredentials) throw new Error('Amazon Bedrock AWS cloud identity resolver is unavailable.')
      const credentials = await this.cfg.resolveAwsCredentials(signal)
      Object.assign(headers, signBedrockRequest({ url, body, credentials }))
    } else {
      headers.authorization = `Bearer ${bearer}`
    }

    const response = await fetch(url, { method: 'POST', headers, body, signal })
    if (!response.ok) throw new ProviderHttpError(response.status, await response.text(), responseHeaders(response))
    if (!response.body) throw new Error('Amazon Bedrock returned no ConverseStream body.')

    const calls = new Map<number, { id: string; name: string; args: string }>()
    let usageRaw: Record<string, unknown> | undefined
    let finishReason: string | undefined
    let sawMessageStop = false
    for await (const event of bedrockEvents(response.body, signal, this.cfg.streamIdleTimeoutMs ?? 90_000)) {
      const value = event.value
      if (event.type === 'contentBlockStart' && isRecord(value.start) && isRecord(value.start.toolUse)) {
        const tool = value.start.toolUse
        if (typeof value.contentBlockIndex === 'number' && typeof tool.toolUseId === 'string' && typeof tool.name === 'string') {
          calls.set(value.contentBlockIndex, { id: tool.toolUseId, name: tool.name, args: '' })
        }
      } else if (event.type === 'contentBlockDelta' && isRecord(value.delta)) {
        const index = typeof value.contentBlockIndex === 'number' ? value.contentBlockIndex : -1
        const delta = value.delta
        if (typeof delta.text === 'string' && delta.text) yield { type: 'text', delta: delta.text }
        if (isRecord(delta.reasoningContent)) {
          const reasoning = delta.reasoningContent
          const reasoningText = isRecord(reasoning.reasoningText) ? reasoning.reasoningText : reasoning
          const text = typeof reasoningText.text === 'string' ? reasoningText.text : ''
          const signature = typeof reasoningText.signature === 'string' ? reasoningText.signature : undefined
          const redactedData = typeof reasoning.redactedContent === 'string'
            ? reasoning.redactedContent
            : typeof reasoning.data === 'string' ? reasoning.data : undefined
          if (text || signature || redactedData) yield {
            type: 'reasoning',
            delta: text,
            ...(index >= 0 ? { blockIndex: index } : {}),
            ...(signature ? { signature } : {}),
            ...(redactedData ? { redactedData } : {}),
          }
        }
        if (isRecord(delta.toolUse) && typeof delta.toolUse.input === 'string' && calls.has(index)) calls.get(index)!.args += delta.toolUse.input
      } else if (event.type === 'contentBlockStop') {
        const index = typeof value.contentBlockIndex === 'number' ? value.contentBlockIndex : -1
        const call = calls.get(index)
        if (call) {
          yield { type: 'tool_call', call: { id: call.id, type: 'function', function: { name: call.name, arguments: call.args || '{}' } } as ToolCall }
          calls.delete(index)
        }
      } else if (event.type === 'messageStop' && typeof value.stopReason === 'string') {
        finishReason = value.stopReason
        sawMessageStop = true
      } else if (event.type === 'metadata' && isRecord(value.usage)) {
        usageRaw = { ...usageRaw, ...value.usage }
      }
    }
    if (!sawMessageStop) throw new Error('Amazon Bedrock ConverseStream ended without a messageStop event.')
    for (const call of calls.values()) yield { type: 'tool_call', call: { id: call.id, type: 'function', function: { name: call.name, arguments: call.args || '{}' } } }
    const usage = normalizeBedrockUsage(usageRaw)
    if (usage) yield { type: 'usage', usage }
    yield { type: 'done', finishReason }
  }
}
