import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { promises as fs } from 'node:fs'

export type PublicCatalogAdapterId = 'openai-compatible' | 'anthropic' | 'gemini'
export type PublicCatalogAdapterSupport = 'available' | 'unsupported' | 'unknown'
export type PublicCatalogCacheStatus = 'updated' | 'fresh' | 'stale'

export interface PublicCatalogCapabilities {
  tools?: boolean
  reasoning?: boolean
  structuredOutput?: boolean
  temperature?: boolean
  vision?: boolean
  audio?: boolean
  video?: boolean
}

export interface PublicCatalogModel {
  id: string
  name: string
  type: string
  family?: string
  status?: 'alpha' | 'beta' | 'deprecated'
  releaseDate?: string
  lastUpdated?: string
  contextWindow?: number
  inputTokens?: number
  outputTokens?: number
  modalities?: { input: string[]; output: string[] }
  capabilities: PublicCatalogCapabilities
  pricing?: { inputPerMillion?: number; outputPerMillion?: number; cacheReadPerMillion?: number; cacheWritePerMillion?: number }
  sdkPackage?: string
  adapterSupport: PublicCatalogAdapterSupport
  matchingAdapterId?: PublicCatalogAdapterId
}

export interface PublicCatalogProvider {
  id: string
  name: string
  doc?: string
  modelCount: number
  matchingModelCount: number
  sdkPackage?: string
  adapterSupport: PublicCatalogAdapterSupport
  matchingAdapterId?: PublicCatalogAdapterId
}

export interface PublicProviderCatalogResult {
  source: 'models.dev'
  fetchedAt: number
  cacheStatus: PublicCatalogCacheStatus
  stale: boolean
  warning?: string
  total: number
  offset: number
  limit: number
  providers?: PublicCatalogProvider[]
  models?: PublicCatalogModel[]
}

export interface PublicProviderCatalogQuery {
  query?: string
  providerId?: string
  offset?: number
  limit?: number
  refresh?: boolean
  signal?: AbortSignal
}

interface CatalogCacheFile {
  version: 1
  fetchedAt: number
  etag?: string
  digest: string
  body: string
}

interface NormalizedProvider {
  summary: PublicCatalogProvider
  models: PublicCatalogModel[]
}

const CATALOG_URL = 'https://models.dev/api.json'
const CACHE_VERSION = 1
const CACHE_TTL_MS = 5 * 60_000
const CACHE_MAX_STALE_MS = 7 * 24 * 60 * 60_000
const REQUEST_TIMEOUT_MS = 12_000
const MAX_BODY_BYTES = 8 * 1024 * 1024
const MAX_PROVIDERS = 1_000
const MAX_MODELS_PER_PROVIDER = 5_000
const MAX_RESULTS = 100
const DEFAULT_RESULTS = 30
const VALID_ID = /^[a-z0-9][a-z0-9._-]{0,95}$/
const SAFE_ENV = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/
const MODEL_TYPES = new Set(['chat', 'image', 'video', 'embedding', 'reranking', 'decision', 'transcription', 'speech', 'realtime', 'audio'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function cleanText(value: unknown, maximum = 200): string | undefined {
  if (typeof value !== 'string') return undefined
  const result = value.trim()
  if (!result || result.length > maximum || /[\u0000-\u001f\u007f]/.test(result)) return undefined
  return result
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 100_000_000
    ? value
    : undefined
}

function nonNegativePrice(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1_000_000_000
    ? value
    : undefined
}

function safeHttpsUrl(value: unknown): string | undefined {
  const text = cleanText(value, 2_048)
  if (!text) return undefined
  try {
    const url = new URL(text)
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return undefined
    return url.toString().replace(/\/$/, '')
  } catch {
    return undefined
  }
}

function adapterFor(provider: Record<string, unknown>, model: Record<string, unknown>): {
  support: PublicCatalogAdapterSupport
  adapterId?: PublicCatalogAdapterId
  sdkPackage?: string
} {
  const providerSdk = cleanText(provider.npm, 200)
  const modelProvider = isRecord(model.provider) ? model.provider : undefined
  const sdkPackage = cleanText(modelProvider?.npm, 200) || providerSdk
  const shape = cleanText(modelProvider?.shape, 40)
  if (!sdkPackage) return { support: 'unknown' }

  if (sdkPackage === '@ai-sdk/anthropic') return { support: 'available', adapterId: 'anthropic', sdkPackage }
  if (sdkPackage === '@ai-sdk/google') return { support: 'available', adapterId: 'gemini', sdkPackage }
  if (sdkPackage === '@ai-sdk/openai-compatible') return { support: 'available', adapterId: 'openai-compatible', sdkPackage }
  // The official OpenAI SDK is Responses-first by default. TermAgent currently
  // supports Chat Completions only, so require the catalogue's explicit shape override.
  if (sdkPackage === '@ai-sdk/openai' && shape === 'completions') {
    return { support: 'available', adapterId: 'openai-compatible', sdkPackage }
  }
  return { support: 'unsupported', sdkPackage }
}

function normalizeModel(id: string, raw: unknown, provider: Record<string, unknown>): PublicCatalogModel | undefined {
  if (!VALID_ID.test(id) && !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,191}$/.test(id)) return undefined
  if (!isRecord(raw)) return undefined
  const name = cleanText(raw.name, 200)
  if (!name) return undefined
  const typeRaw = cleanText(raw.type, 40)
  if (typeRaw && !MODEL_TYPES.has(typeRaw)) return undefined
  const type = typeRaw || 'chat'
  const family = cleanText(raw.family, 100)
  const statusRaw = cleanText(raw.status, 20)
  const status = statusRaw === 'alpha' || statusRaw === 'beta' || statusRaw === 'deprecated' ? statusRaw : undefined
  const limit = isRecord(raw.limit) ? raw.limit : {}
  const modalitiesRaw = isRecord(raw.modalities) ? raw.modalities : {}
  const modalities = {
    input: Array.isArray(modalitiesRaw.input)
      ? modalitiesRaw.input.filter((item): item is string => typeof item === 'string' && item.length <= 80).slice(0, 32)
      : [],
    output: Array.isArray(modalitiesRaw.output)
      ? modalitiesRaw.output.filter((item): item is string => typeof item === 'string' && item.length <= 80).slice(0, 32)
      : [],
  }
  const capabilities: PublicCatalogCapabilities = {}
  if (typeof raw.tool_call === 'boolean') capabilities.tools = raw.tool_call
  if (typeof raw.reasoning === 'boolean') capabilities.reasoning = raw.reasoning
  if (typeof raw.structured_output === 'boolean') capabilities.structuredOutput = raw.structured_output
  if (typeof raw.temperature === 'boolean') capabilities.temperature = raw.temperature
  if (modalities.input.some(item => item === 'image' || item.startsWith('image/'))) capabilities.vision = true
  if (modalities.input.some(item => item === 'audio' || item.startsWith('audio/'))) capabilities.audio = true
  if (modalities.input.some(item => item === 'video' || item.startsWith('video/'))) capabilities.video = true

  const cost = isRecord(raw.cost) ? raw.cost : {}
  const pricing = {
    inputPerMillion: nonNegativePrice(cost.input),
    outputPerMillion: nonNegativePrice(cost.output),
    cacheReadPerMillion: nonNegativePrice(cost.cache_read),
    cacheWritePerMillion: nonNegativePrice(cost.cache_write),
  }
  const normalizedPricing = Object.values(pricing).some(value => value !== undefined) ? pricing : undefined
  const adapter = adapterFor(provider, raw)
  return {
    id,
    name,
    type,
    ...(family ? { family } : {}),
    ...(status ? { status } : {}),
    ...(cleanText(raw.release_date, 16) ? { releaseDate: cleanText(raw.release_date, 16) } : {}),
    ...(cleanText(raw.last_updated, 16) ? { lastUpdated: cleanText(raw.last_updated, 16) } : {}),
    ...(positiveInteger(limit.context) ? { contextWindow: positiveInteger(limit.context) } : {}),
    ...(positiveInteger(limit.input) ? { inputTokens: positiveInteger(limit.input) } : {}),
    ...(positiveInteger(limit.output) ? { outputTokens: positiveInteger(limit.output) } : {}),
    ...(modalities.input.length || modalities.output.length ? { modalities } : {}),
    capabilities,
    ...(normalizedPricing ? { pricing: normalizedPricing } : {}),
    ...(adapter.sdkPackage ? { sdkPackage: adapter.sdkPackage } : {}),
    adapterSupport: adapter.support,
    ...(adapter.adapterId ? { matchingAdapterId: adapter.adapterId } : {}),
  }
}

function normalizeCatalog(input: unknown): NormalizedProvider[] {
  if (!isRecord(input)) throw new Error('The public provider catalog has an invalid top-level shape')
  const result: NormalizedProvider[] = []
  for (const [key, value] of Object.entries(input).slice(0, MAX_PROVIDERS)) {
    if (!VALID_ID.test(key) || !isRecord(value) || !isRecord(value.models)) continue
    const id = cleanText(value.id, 96) || key
    if (id !== key) continue
    const name = cleanText(value.name, 160)
    if (!name) continue
    const modelEntries = Object.entries(value.models).slice(0, MAX_MODELS_PER_PROVIDER)
    const models: PublicCatalogModel[] = []
    for (const [modelId, rawModel] of modelEntries) {
      const model = normalizeModel(modelId, rawModel, value)
      if (model) models.push(model)
    }
    const providerAdapter = adapterFor(value, {})
    const doc = safeHttpsUrl(value.doc)
    result.push({
      summary: {
        id,
        name,
        ...(doc ? { doc } : {}),
        modelCount: models.length,
        matchingModelCount: models.filter(model => model.adapterSupport === 'available').length,
        ...(providerAdapter.sdkPackage ? { sdkPackage: providerAdapter.sdkPackage } : {}),
        adapterSupport: providerAdapter.support,
        ...(providerAdapter.adapterId ? { matchingAdapterId: providerAdapter.adapterId } : {}),
      },
      models,
    })
  }
  if (result.length === 0) throw new Error('The public provider catalog contained no valid providers')
  return result.sort((a, b) => a.summary.name.localeCompare(b.summary.name) || a.summary.id.localeCompare(b.summary.id))
}

function cacheFilePath(home = process.env.HOME || os.homedir()): string {
  return path.join(home, '.termagent', 'cache', 'models-dev-v1.json')
}

async function ensurePrivateDirectory(directory: string): Promise<void> {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  const stat = await fs.lstat(directory)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Provider catalog cache directory must be a real directory')
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new Error('Provider catalog cache directory is not owned by the current user')
  if (process.platform !== 'win32') await fs.chmod(directory, 0o700)
}

async function readCache(file: string): Promise<CatalogCacheFile | undefined> {
  await ensurePrivateDirectory(path.dirname(file))
  let stat
  try { stat = await fs.lstat(file) }
  catch (error) { if ((error as { code?: string }).code === 'ENOENT') return undefined; throw error }
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Provider catalog cache must be a regular file')
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new Error('Provider catalog cache is not owned by the current user')
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) await fs.chmod(file, 0o600)
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as unknown
    if (!isRecord(parsed) || parsed.version !== CACHE_VERSION || !Number.isSafeInteger(parsed.fetchedAt) || typeof parsed.body !== 'string' || typeof parsed.digest !== 'string') return undefined
    if (Buffer.byteLength(parsed.body, 'utf8') > MAX_BODY_BYTES) return undefined
    if (crypto.createHash('sha256').update(parsed.body).digest('hex') !== parsed.digest) return undefined
    return {
      version: CACHE_VERSION,
      fetchedAt: Number(parsed.fetchedAt),
      digest: parsed.digest,
      body: parsed.body,
      ...(typeof parsed.etag === 'string' && parsed.etag.length <= 512 ? { etag: parsed.etag } : {}),
    }
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

async function writeCache(file: string, cache: CatalogCacheFile): Promise<void> {
  const directory = path.dirname(file)
  await ensurePrivateDirectory(directory)
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`
  const handle = await fs.open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(cache)}\n`, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  try { await fs.rename(temporary, file) }
  catch (error) { await fs.rm(temporary, { force: true }).catch(() => undefined); throw error }
  if (process.platform !== 'win32') await fs.chmod(file, 0o600).catch(() => undefined)
}

async function readBoundedBody(response: Response): Promise<string> {
  const contentType = response.headers.get('content-type') || ''
  if (!/^(application\/json|application\/[^;]+\+json)(?:\s*;|$)/i.test(contentType)) {
    throw new Error('The public provider catalog returned a non-JSON response')
  }
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) throw new Error('The public provider catalog response is too large')
  if (!response.body) throw new Error('The public provider catalog response has no body')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw new Error('The public provider catalog response is too large')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new Error('The public provider catalog response is not valid UTF-8') }
}

export function createPublicProviderCatalogService(options: {
  home?: string
  fetch?: typeof fetch
  now?: () => number
  url?: string
} = {}) {
  const fetcher = options.fetch || ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init))
  const now = options.now || Date.now
  const file = cacheFilePath(options.home)
  const url = options.url || CATALOG_URL
  if (url !== CATALOG_URL) throw new Error('The public provider catalog source is fixed to models.dev')
  let loaded: CatalogCacheFile | undefined
  let loadedAt = false
  let inFlight: Promise<{ cache: CatalogCacheFile; status: PublicCatalogCacheStatus; stale: boolean; warning?: string }> | undefined

  async function getCache(): Promise<CatalogCacheFile | undefined> {
    if (!loadedAt) { loaded = await readCache(file); loadedAt = true }
    return loaded
  }

  async function refresh(signal?: AbortSignal): Promise<{ cache: CatalogCacheFile; status: PublicCatalogCacheStatus; stale: boolean; warning?: string }> {
    const cached = await getCache()
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(new Error('Public provider catalog request timed out')), REQUEST_TIMEOUT_MS)
    const abort = () => controller.abort(signal?.reason || new Error('Public provider catalog request cancelled'))
    if (signal?.aborted) abort()
    else signal?.addEventListener('abort', abort, { once: true })
    try {
      if (controller.signal.aborted) throw controller.signal.reason || new Error('Public provider catalog request cancelled')
      const response = await fetcher(url, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          'user-agent': 'TermAgent/1.19.0 (public provider catalog)',
          ...(cached?.etag ? { 'if-none-match': cached.etag } : {}),
        },
        redirect: 'manual',
        signal: controller.signal,
      })
      if (response.status >= 300 && response.status < 400 && response.status !== 304) throw new Error('The public provider catalog redirected unexpectedly')
      if (response.status === 304 && cached) {
        const updated = { ...cached, fetchedAt: now(), etag: response.headers.get('etag') || cached.etag }
        await writeCache(file, updated)
        loaded = updated
        return { cache: updated, status: 'updated', stale: false }
      }
      if (!response.ok) throw new Error(`The public provider catalog request failed with HTTP ${response.status}`)
      const body = await readBoundedBody(response)
      let decoded: unknown
      try { decoded = JSON.parse(body) }
      catch { throw new Error('The public provider catalog returned malformed JSON') }
      normalizeCatalog(decoded)
      const next: CatalogCacheFile = {
        version: CACHE_VERSION,
        fetchedAt: now(),
        digest: crypto.createHash('sha256').update(body).digest('hex'),
        body,
        ...(response.headers.get('etag') ? { etag: response.headers.get('etag')!.slice(0, 512) } : {}),
      }
      if (cached?.digest === next.digest) next.fetchedAt = now()
      await writeCache(file, next)
      loaded = next
      return { cache: next, status: cached?.digest === next.digest ? 'fresh' : 'updated', stale: false }
    } catch (error) {
      if (signal?.aborted) throw signal.reason || new Error('Public provider catalog request cancelled')
      if (cached && now() - cached.fetchedAt <= CACHE_MAX_STALE_MS) {
        return {
          cache: cached,
          status: 'stale',
          stale: true,
          warning: 'The public catalog could not be refreshed. Showing the last successful cached snapshot.',
        }
      }
      throw error
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
    }
  }

  async function load(refreshRequested = false, signal?: AbortSignal) {
    const cached = await getCache()
    if (!refreshRequested && cached && now() - cached.fetchedAt < CACHE_TTL_MS) {
      return { cache: cached, status: 'fresh' as const, stale: false }
    }
    if (!inFlight) inFlight = refresh(signal).finally(() => { inFlight = undefined })
    return inFlight
  }

  return {
    async get(query: PublicProviderCatalogQuery = {}): Promise<PublicProviderCatalogResult> {
      const loadedCatalog = await load(query.refresh === true, query.signal)
      const decoded = JSON.parse(loadedCatalog.cache.body) as unknown
      const catalog = normalizeCatalog(decoded)
      const offset = Math.max(0, Math.min(1_000_000, Number.isSafeInteger(query.offset) ? Number(query.offset) : 0))
      const limit = Math.max(1, Math.min(MAX_RESULTS, Number.isSafeInteger(query.limit) ? Number(query.limit) : DEFAULT_RESULTS))
      const search = cleanText(query.query, 200)?.toLocaleLowerCase() || ''
      const providerId = query.providerId
      if (providerId !== undefined) {
        if (!VALID_ID.test(providerId)) throw new Error('Invalid public catalog provider ID')
        const provider = catalog.find(item => item.summary.id === providerId)
        if (!provider) throw new Error(`Unknown public catalog provider: ${providerId}`)
        const matches = provider.models.filter(model => !search || `${model.id} ${model.name} ${model.family || ''}`.toLocaleLowerCase().includes(search))
        return {
          source: 'models.dev', fetchedAt: loadedCatalog.cache.fetchedAt, cacheStatus: loadedCatalog.status,
          stale: loadedCatalog.stale, ...(loadedCatalog.warning ? { warning: loadedCatalog.warning } : {}),
          total: matches.length, offset, limit, models: matches.slice(offset, offset + limit),
        }
      }
      const matches = catalog.filter(item => !search || item.summary.id.toLocaleLowerCase().includes(search) || item.summary.name.toLocaleLowerCase().includes(search) || item.models.some(model => `${model.id} ${model.name}`.toLocaleLowerCase().includes(search)))
      return {
        source: 'models.dev', fetchedAt: loadedCatalog.cache.fetchedAt, cacheStatus: loadedCatalog.status,
        stale: loadedCatalog.stale, ...(loadedCatalog.warning ? { warning: loadedCatalog.warning } : {}),
        total: matches.length, offset, limit, providers: matches.slice(offset, offset + limit).map(item => item.summary),
      }
    },
    refresh: (signal?: AbortSignal) => load(true, signal),
  }
}

let defaultService: ReturnType<typeof createPublicProviderCatalogService> | undefined
function service(): ReturnType<typeof createPublicProviderCatalogService> {
  defaultService ||= createPublicProviderCatalogService()
  return defaultService
}
export const getPublicProviderCatalog = (query: PublicProviderCatalogQuery = {}) => service().get(query)
