import crypto from 'node:crypto'
import type { ProviderConfig, ProviderDiscoveredModel } from './types.js'

const REQUEST_TIMEOUT_MS = 10_000
const RESPONSE_LIMIT_BYTES = 1024 * 1024
const MAX_MODELS = 2_000
const MAX_PAGES = 5
const MAX_PAGE_SIZE = 1_000
const OLLAMA_SHOW_CONCURRENCY = 4
const OLLAMA_DISCOVERY_TIMEOUT_MS = 60_000
const OLLAMA_SHOW_CACHE_LIMIT = 32

type JsonRecord = Record<string, unknown>
type OllamaShowInfo = {
  details?: JsonRecord
  capabilities: string[]
  modelInfo: JsonRecord
}

type OllamaShowCache = Map<string, { digest: string; info: OllamaShowInfo }>
type ActiveResponse = { response: Response; requestSignal: AbortSignal; timeoutSignal: AbortSignal }

const ollamaShowCaches = new Map<string, OllamaShowCache>()

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? Math.min(value, Number.MAX_SAFE_INTEGER)
    : undefined
}

function cleanText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim().replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ')
  return text && text.length <= maxLength ? text : undefined
}

function stringList(value: unknown, maxItems = 16): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const result = [...new Set(value.flatMap(item => {
    const text = cleanText(item, 96)
    return text ? [text] : []
  }))].slice(0, maxItems)
  return result.length ? result : undefined
}

function modelEntry(
  value: unknown,
  fields: {
    id: string
    label?: string
    owner?: string
    family?: string
    contextWindow?: string
    maxOutputTokens?: string
  },
): ProviderDiscoveredModel | undefined {
  if (!isRecord(value)) return undefined
  const id = cleanText(value[fields.id], 256)
  if (!id) return undefined
  const label = cleanText(fields.label ? value[fields.label] : undefined, 160) || id
  const owner = cleanText(fields.owner ? value[fields.owner] : undefined, 96)
  const family = cleanText(fields.family ? value[fields.family] : undefined, 96)
  const contextWindow = positiveInteger(fields.contextWindow ? value[fields.contextWindow] : undefined)
  const maxOutputTokens = positiveInteger(fields.maxOutputTokens ? value[fields.maxOutputTokens] : undefined)
  return {
    id,
    label,
    ...(owner ? { owner } : {}),
    ...(family ? { family } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
  }
}

/**
 * Build a catalog URL from a configured inference base URL. The optional
 * suffix stripping is used only by trusted local-runtime descriptors whose
 * discovery APIs live beside (rather than under) their OpenAI-compatible API.
 */
export function providerModelsUrl(baseUrl: string, suffix: string, stripPathSuffix?: RegExp): URL {
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    throw new Error('Provider model discovery requires a valid configured base URL')
  }
  const hostname = url.hostname.toLowerCase()
  const loopback = hostname === 'localhost' || hostname === 'localhost.localdomain' ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname) || hostname === '[::1]'
  if (!['https:', 'http:'].includes(url.protocol) || (url.protocol === 'http:' && !loopback)) {
    throw new Error('Provider model discovery requires HTTPS, or HTTP on a loopback endpoint')
  }
  if (!url.hostname || url.username || url.password || url.search || url.hash) {
    throw new Error('Provider model discovery base URL cannot contain credentials, query parameters, or fragments')
  }
  let prefix = url.pathname.replace(/\/+$/, '')
  if (stripPathSuffix) prefix = prefix.replace(stripPathSuffix, '').replace(/\/+$/, '')
  url.pathname = `${prefix}/${suffix.replace(/^\/+/, '')}`
  return url
}

async function requestResponse(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  method = 'GET',
  body?: unknown,
): Promise<ActiveResponse> {
  if (signal.aborted) throw signal.reason || new Error('Provider model discovery was cancelled')
  const timeoutSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const requestSignal = AbortSignal.any([signal, timeoutSignal])
  let response: Response
  try {
    response = await fetch(url, {
      method,
      headers: {
        accept: 'application/json',
        ...headers,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: requestSignal,
      redirect: 'error',
      cache: 'no-store',
    })
  } catch {
    if (signal.aborted) throw signal.reason || new Error('Provider model discovery was cancelled')
    if (timeoutSignal.aborted) throw new Error('Provider model discovery request timed out')
    throw new Error('Provider model discovery could not reach the configured endpoint')
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error('Provider model discovery endpoint returned a redirect, which is not allowed')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`Provider model discovery failed with HTTP ${response.status}`)
  }
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > RESPONSE_LIMIT_BYTES) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error('Provider model catalog response exceeded the 1 MiB limit')
  }
  return { response, requestSignal, timeoutSignal }
}

async function responseText(active: ActiveResponse, signal: AbortSignal): Promise<string> {
  const { response, requestSignal, timeoutSignal } = active
  if (!response.body) throw new Error('Provider model catalog response had no body')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let readError: unknown
  try {
    while (true) {
      if (requestSignal.aborted) {
        if (signal.aborted) throw signal.reason || new Error('Provider model discovery was cancelled')
        throw new Error('Provider model discovery request timed out')
      }
      const result = await new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
        const onAbort = () => {
          void reader.cancel(requestSignal.reason).catch(() => undefined)
          if (signal.aborted) reject(signal.reason || new Error('Provider model discovery was cancelled'))
          else reject(new Error('Provider model discovery request timed out'))
        }
        if (requestSignal.aborted) {
          onAbort()
          return
        }
        requestSignal.addEventListener('abort', onAbort, { once: true })
        reader.read().then(
          value => { requestSignal.removeEventListener('abort', onAbort); resolve(value) },
          error => { requestSignal.removeEventListener('abort', onAbort); reject(error) },
        )
      })
      if (result.done) break
      size += result.value.byteLength
      if (size > RESPONSE_LIMIT_BYTES) throw new Error('Provider model catalog response exceeded the 1 MiB limit')
      chunks.push(result.value)
    }
  } catch (error) {
    readError = error
    if (signal.aborted) throw signal.reason || new Error('Provider model discovery was cancelled')
    if (error instanceof Error && error.message.includes('exceeded the 1 MiB limit')) throw error
    if (timeoutSignal.aborted) throw new Error('Provider model discovery request timed out')
    throw new Error('Provider model discovery could not reach the configured endpoint')
  } finally {
    if (readError !== undefined) await reader.cancel(readError).catch(() => undefined)
    try { reader.releaseLock() } catch {}
  }
  try {
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error('Provider model catalog response was not valid UTF-8')
  }
}

async function responseJson(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  method = 'GET',
  body?: unknown,
): Promise<JsonRecord> {
  const active = await requestResponse(url, headers, signal, method, body)
  const text = await responseText(active, signal)
  let parsed: unknown
  try { parsed = JSON.parse(text) } catch {
    throw new Error('Provider model catalog response was not valid JSON')
  }
  if (!isRecord(parsed)) throw new Error('Provider model catalog response must be a JSON object')
  return parsed
}

async function requestOk(url: URL, headers: Record<string, string>, signal: AbortSignal): Promise<void> {
  const active = await requestResponse(url, headers, signal)
  await active.response.body?.cancel().catch(() => undefined)
}

function boundedList(values: ProviderDiscoveredModel[]): ProviderDiscoveredModel[] {
  const byId = new Map<string, ProviderDiscoveredModel>()
  for (const model of values) {
    if (!byId.has(model.id)) byId.set(model.id, model)
    if (byId.size >= MAX_MODELS) break
  }
  return [...byId.values()].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
}

function bearerHeaders(config: ProviderConfig): Record<string, string> {
  return config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}
}

async function openAICompatibleAuthHeaders(config: ProviderConfig, signal: AbortSignal): Promise<Record<string, string>> {
  if (config.resolveAuthToken) return { authorization: `Bearer ${await config.resolveAuthToken(signal)}` }
  if (!config.apiKey) return {}
  return config.descriptorId === 'azure-openai'
    ? { 'api-key': config.apiKey }
    : { authorization: `Bearer ${config.apiKey}` }
}

export async function discoverOpenAICompatibleModels(
  config: ProviderConfig,
  signal: AbortSignal,
): Promise<ProviderDiscoveredModel[]> {
  const url = providerModelsUrl(config.baseUrl, 'models')
  const body = await responseJson(url, await openAICompatibleAuthHeaders(config, signal), signal)
  if (!Array.isArray(body.data)) throw new Error('OpenAI-compatible model catalog did not contain a data array')
  return boundedList(body.data.slice(0, MAX_MODELS).flatMap(value => {
    const model = modelEntry(value, { id: 'id', label: 'id', owner: 'owned_by', contextWindow: 'context_window', maxOutputTokens: 'max_output_tokens' })
    return model ? [model] : []
  }))
}

export async function discoverAnthropicModels(
  config: ProviderConfig,
  signal: AbortSignal,
): Promise<ProviderDiscoveredModel[]> {
  const base = providerModelsUrl(config.baseUrl, 'models')
  const models: ProviderDiscoveredModel[] = []
  let afterId: string | undefined
  const seenCursors = new Set<string>()
  for (let page = 0; page < MAX_PAGES && models.length < MAX_MODELS; page++) {
    const url = new URL(base)
    url.searchParams.set('limit', String(MAX_PAGE_SIZE))
    if (afterId) url.searchParams.set('after_id', afterId)
    const body = await responseJson(url, {
      ...(config.apiKey ? { 'x-api-key': config.apiKey } : {}),
      'anthropic-version': '2023-06-01',
    }, signal)
    if (!Array.isArray(body.data)) throw new Error('Anthropic model catalog did not contain a data array')
    for (const value of body.data) {
      const model = modelEntry(value, { id: 'id', label: 'display_name', contextWindow: 'context_window', maxOutputTokens: 'max_output_tokens' })
      if (model) models.push(model)
      if (models.length >= MAX_MODELS) break
    }
    if (body.has_more !== true) break
    const cursor = cleanText(body.last_id, 256)
    if (!cursor || seenCursors.has(cursor)) break
    seenCursors.add(cursor)
    afterId = cursor
  }
  return boundedList(models)
}

export async function discoverGeminiModels(
  config: ProviderConfig,
  signal: AbortSignal,
): Promise<ProviderDiscoveredModel[]> {
  const base = providerModelsUrl(config.baseUrl, 'v1beta/models')
  const models: ProviderDiscoveredModel[] = []
  const seenTokens = new Set<string>()
  let pageToken: string | undefined
  for (let page = 0; page < MAX_PAGES && models.length < MAX_MODELS; page++) {
    const url = new URL(base)
    url.searchParams.set('pageSize', String(MAX_PAGE_SIZE))
    if (pageToken) url.searchParams.set('pageToken', pageToken)
    const body = await responseJson(url, config.apiKey ? { 'x-goog-api-key': config.apiKey } : {}, signal)
    if (!Array.isArray(body.models)) throw new Error('Gemini model catalog did not contain a models array')
    for (const value of body.models) {
      if (!isRecord(value)) continue
      const methods = Array.isArray(value.supportedGenerationMethods)
        ? value.supportedGenerationMethods.filter((method): method is string => typeof method === 'string')
        : []
      if (!methods.includes('generateContent')) continue
      const rawName = cleanText(value.name, 256)
      if (!rawName) continue
      const entry = modelEntry({ ...value, name: rawName.replace(/^models\//, '') }, {
        id: 'name', label: 'displayName', contextWindow: 'inputTokenLimit', maxOutputTokens: 'outputTokenLimit',
      })
      if (!entry) continue
      models.push({
        ...entry,
        capabilities: {
          ...(methods.includes('streamGenerateContent') ? { streaming: true } : {}),
        },
      })
      if (models.length >= MAX_MODELS) break
    }
    const next = cleanText(body.nextPageToken, 2_048)
    if (!next || seenTokens.has(next)) break
    seenTokens.add(next)
    pageToken = next
  }
  return boundedList(models)
}

function ollamaRoot(config: ProviderConfig): URL {
  const tags = providerModelsUrl(config.baseUrl, 'api/tags', /\/(?:v1|api)$/)
  const root = new URL(tags)
  root.pathname = root.pathname.replace(/\/api\/tags$/, '')
  return root
}

function ollamaShowCache(config: ProviderConfig): OllamaShowCache {
  const root = ollamaRoot(config)
  const credential = crypto.createHash('sha256').update(config.apiKey || '').digest('hex')
  const key = `${root.origin}${root.pathname}\u0000${credential}`
  let cache = ollamaShowCaches.get(key)
  if (cache) {
    ollamaShowCaches.delete(key)
    ollamaShowCaches.set(key, cache)
    return cache
  }
  cache = new Map()
  ollamaShowCaches.set(key, cache)
  while (ollamaShowCaches.size > OLLAMA_SHOW_CACHE_LIMIT) {
    const oldest = ollamaShowCaches.keys().next().value
    if (oldest === undefined) break
    ollamaShowCaches.delete(oldest)
  }
  return cache
}

async function mapBounded<T, R>(
  values: readonly T[],
  concurrency: number,
  signal: AbortSignal,
  operation: (value: T) => Promise<R | undefined>,
): Promise<(R | undefined)[]> {
  const results = new Array<R | undefined>(values.length)
  let next = 0
  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (true) {
      if (signal.aborted) throw signal.reason || new Error('Provider model discovery was cancelled')
      const index = next++
      if (index >= values.length) return
      try {
        results[index] = await operation(values[index]!)
      } catch (error) {
        if (signal.aborted) throw signal.reason || error
        results[index] = undefined
      }
    }
  })
  await Promise.all(workers)
  return results
}

export async function discoverOllamaModels(
  config: ProviderConfig,
  signal: AbortSignal,
): Promise<ProviderDiscoveredModel[]> {
  const discoveryTimeout = AbortSignal.timeout(OLLAMA_DISCOVERY_TIMEOUT_MS)
  const discoverySignal = AbortSignal.any([signal, discoveryTimeout])
  try {
    const tagsUrl = providerModelsUrl(config.baseUrl, 'api/tags', /\/(?:v1|api)$/)
    const showUrl = providerModelsUrl(config.baseUrl, 'api/show', /\/(?:v1|api)$/)
    const headers = bearerHeaders(config)
    const tags = await responseJson(tagsUrl, headers, discoverySignal)
    if (!Array.isArray(tags.models)) throw new Error('Ollama model catalog did not contain a models array')

    const summaries = tags.models.slice(0, MAX_MODELS).flatMap(value => {
      if (!isRecord(value)) return []
      const id = cleanText(value.model, 256) || cleanText(value.name, 256)
      if (!id) return []
      return [{
        id,
        name: cleanText(value.name, 160) || id,
        digest: cleanText(value.digest, 128) || '',
        sizeBytes: positiveInteger(value.size),
        details: isRecord(value.details) ? value.details : {},
      }]
    })
    const cache = ollamaShowCache(config)
    // A malformed or duplicate tag entry must not trigger duplicate show requests or
    // replace a more useful summary for the same model ID.
    const uniqueSummaries = [...new Map(summaries.map(summary => [summary.id, summary])).values()]
    const discovered = await mapBounded<typeof uniqueSummaries[number], ProviderDiscoveredModel>(uniqueSummaries, OLLAMA_SHOW_CONCURRENCY, discoverySignal, async summary => {
      const previous = summary.digest ? cache.get(summary.id) : undefined
      let show = previous?.digest === summary.digest ? previous.info : undefined
      if (!show) {
        const body = await responseJson(showUrl, headers, discoverySignal, 'POST', { model: summary.id })
        show = {
          details: isRecord(body.details) ? body.details : {},
          capabilities: stringList(body.capabilities) || [],
          modelInfo: isRecord(body.model_info) ? body.model_info : {},
        }
        if (summary.digest) {
          cache.delete(summary.id)
          cache.set(summary.id, { digest: summary.digest, info: show })
          while (cache.size > MAX_MODELS) {
            const oldest = cache.keys().next().value
            if (oldest === undefined) break
            cache.delete(oldest)
          }
        }
      } else {
        // Maintain LRU order without extending an entry across digest changes.
        cache.delete(summary.id)
        if (previous) cache.set(summary.id, previous)
      }
      if (!show.capabilities.includes('completion')) return undefined

      const family = cleanText(show.details?.family, 96) || cleanText(summary.details.family, 96)
      const families = stringList(summary.details.families)
      const contextWindow = Object.entries(show.modelInfo).flatMap(([key, value]) =>
        key.endsWith('.context_length') && positiveInteger(value) ? [positiveInteger(value)!] : [],
      )[0]
      const capabilities = {
        tools: show.capabilities.includes('tools'),
        vision: show.capabilities.includes('vision'),
      }
      const result: ProviderDiscoveredModel = {
        id: summary.id,
        label: summary.name,
        ...(family ? { family } : {}),
        ...(families ? { families } : {}),
        ...(cleanText(summary.details.format, 48) ? { format: cleanText(summary.details.format, 48) } : {}),
        ...(summary.sizeBytes ? { sizeBytes: summary.sizeBytes } : {}),
        ...(cleanText(summary.details.parameter_size, 48) ? { parameterSize: cleanText(summary.details.parameter_size, 48) } : {}),
        ...(cleanText(summary.details.quantization_level, 48) ? { quantizationLevel: cleanText(summary.details.quantization_level, 48) } : {}),
        ...(contextWindow ? { contextWindow } : {}),
        capabilities,
      }
      return result
    })
    if (signal.aborted) throw signal.reason || new Error('Provider model discovery was cancelled')
    if (discoveryTimeout.aborted) throw new Error('Ollama model discovery exceeded its 60 second limit')
    return boundedList(discovered.flatMap(item => item ? [item] : []))
  } catch (error) {
    if (signal.aborted) throw signal.reason || new Error('Provider model discovery was cancelled')
    if (discoveryTimeout.aborted) throw new Error('Ollama model discovery exceeded its 60 second limit')
    throw error
  }
}

export async function discoverLMStudioModels(
  config: ProviderConfig,
  signal: AbortSignal,
): Promise<ProviderDiscoveredModel[]> {
  const url = providerModelsUrl(config.baseUrl, 'api/v1/models', /\/(?:api\/)?v1$/)
  const body = await responseJson(url, bearerHeaders(config), signal)
  if (!Array.isArray(body.models)) throw new Error('LM Studio model catalog did not contain a models array')
  return boundedList(body.models.slice(0, MAX_MODELS).flatMap(value => {
    if (!isRecord(value) || value.type !== 'llm') return []
    const key = cleanText(value.key, 256)
    if (!key) return []
    const loaded = Array.isArray(value.loaded_instances) ? value.loaded_instances.flatMap(instance => {
      if (!isRecord(instance) || !isRecord(instance.config)) return []
      const context = positiveInteger(instance.config.context_length)
      return context ? [context] : []
    }) : []
    const contextWindow = loaded.length
      ? Math.min(...loaded)
      : positiveInteger(value.max_context_length)
    const caps = isRecord(value.capabilities) ? value.capabilities : {}
    const vision = typeof caps.vision === 'boolean'
      ? caps.vision
      : typeof value.has_vision_adapter === 'boolean' ? value.has_vision_adapter : undefined
    const tools = typeof caps.trained_for_tool_use === 'boolean' ? caps.trained_for_tool_use : undefined
    return [{
      id: key,
      label: cleanText(value.display_name, 160) || key,
      ...(cleanText(value.architecture, 96) ? { family: cleanText(value.architecture, 96) } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      ...(tools === undefined && vision === undefined ? {} : { capabilities: {
        ...(tools === undefined ? {} : { tools }),
        ...(vision === undefined ? {} : { vision }),
      } }),
    }]
  }))
}

export async function discoverVLLMModels(
  config: ProviderConfig,
  signal: AbortSignal,
): Promise<ProviderDiscoveredModel[]> {
  const healthUrl = providerModelsUrl(config.baseUrl, 'health', /\/v1$/)
  const modelsUrl = providerModelsUrl(config.baseUrl, 'v1/models', /\/v1$/)
  const headers = bearerHeaders(config)
  await requestOk(healthUrl, headers, signal)
  const body = await responseJson(modelsUrl, headers, signal)
  if (!Array.isArray(body.data)) throw new Error('vLLM model catalog did not contain a data array')
  return boundedList(body.data.slice(0, MAX_MODELS).flatMap(value => {
    if (!isRecord(value) || value.owned_by !== 'vllm') return []
    const model = modelEntry(value, { id: 'id', label: 'id', owner: 'owned_by' })
    if (!model) return []
    const contextWindow = positiveInteger(value.max_model_len)
    return [{ ...model, ...(contextWindow ? { contextWindow } : {}) }]
  }))
}
