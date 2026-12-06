import type { ProviderConfig, ProviderDiscoveredModel } from './types.js'
import { googleVertexProjectLocation } from './google-vertex.js'
import { ProviderHttpError, responseHeaders } from './errors.js'
import { withRetry } from '../util/retry.js'

const REQUEST_TIMEOUT_MS = 30_000
const RESPONSE_LIMIT_BYTES = 16 * 1024 * 1024
const IMAGE_RESPONSE_LIMIT_BYTES = 65 * 1024 * 1024
const CATALOG_PAGE_SIZE = 100
const CATALOG_MAX_PAGES = 10
const MAX_EMBEDDING_INPUTS = 250
const MAX_EMBEDDING_DIMENSIONS = 3_072
const MAX_EMBEDDING_MEDIA_BYTES = 8 * 1024 * 1024
const MAX_EMBEDDING_MEDIA_TOTAL_BYTES = 12 * 1024 * 1024
const MAX_EMBEDDING_IMAGES = 6
const MAX_IMAGE_COUNT = 4
const MAX_IMAGE_BYTES = 12 * 1024 * 1024

export type VertexPublisher = 'google' | 'anthropic'
export type VertexEmbeddingMedia = { mimeType: string; data: string }
export type VertexEmbeddingInput = {
  texts: string[]
  model?: string
  taskType?: string
  outputDimensionality?: number
  autoTruncate?: boolean
  /** Inline multimodal content supported by Gemini Embedding 2. Data is base64, never a URL. */
  media?: VertexEmbeddingMedia[]
}
export type VertexEmbeddingResult = {
  model: string
  dimensions: number
  embeddings: number[][]
  statistics?: Array<{ tokenCount?: number; truncated?: boolean }>
}
export type VertexImageInput = {
  prompt: string
  model?: string
  sampleCount?: number
  aspectRatio?: '1:1' | '3:4' | '4:3' | '9:16' | '16:9' | '21:9'
  seed?: number
  addWatermark?: boolean
  enhancePrompt?: boolean
  personGeneration?: 'dont_allow' | 'allow_adult' | 'allow_all'
  safetySetting?: 'block_low_and_above' | 'block_medium_and_above' | 'block_only_high'
}
export type VertexGeneratedImage = {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
  bytes: Uint8Array
  enhancedPrompt?: string
}
export type VertexPlatformResponse = Record<string, unknown>

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function boundedText(value: unknown, label: string, max = 512): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`)
  const text = value.trim()
  if (!text || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) throw new Error(`${label} is invalid`)
  return text
}

function boundedInteger(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${label} must be an integer between ${min} and ${max}`)
  }
  return value
}

function safeResourceId(value: string, label: string): string {
  const id = boundedText(value, label, 256)
  if (!/^[A-Za-z0-9][A-Za-z0-9._~-]{0,255}$/.test(id)) throw new Error(`${label} contains unsupported characters`)
  return id
}

function safeModelResourceId(value: string, label: string): string {
  const id = boundedText(value, label, 320)
  if (!/^[A-Za-z0-9][A-Za-z0-9._~-]{0,255}(?:@[A-Za-z0-9][A-Za-z0-9._~-]{0,63})?$/.test(id)) {
    throw new Error(`${label} contains unsupported characters`)
  }
  return id
}

function safePublisherModel(value: string, expectedPublisher?: VertexPublisher): string {
  const input = boundedText(value, 'Publisher model', 512)
  const qualified = /^publishers\/(google|anthropic)\/models\/(.+)$/.exec(input)
  if (qualified && expectedPublisher && qualified[1] !== expectedPublisher) {
    throw new Error(`Publisher model must belong to the ${expectedPublisher} publisher`)
  }
  const model = qualified ? qualified[2] : input
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(model)) throw new Error('Publisher model ID is invalid')
  return model
}

function safeProjectResource(value: string, project: string, location: string, label: string): string {
  const resource = boundedText(value, label, 1024)
  const parts = resource.split('/')
  if (parts.length < 2 || parts[0] !== 'projects' || parts[1] !== project || parts.some(part => !/^[A-Za-z0-9][A-Za-z0-9._~-]{0,255}$/.test(part))) {
    throw new Error(`${label} must be a valid resource in the configured Vertex project`)
  }
  const locationIndex = parts.indexOf('locations')
  if (locationIndex >= 0 && parts[locationIndex + 1] !== location) {
    throw new Error(`${label} must belong to the configured Vertex location`)
  }
  return resource
}

function boundedJsonObject(value: unknown, label: string, maxBytes = 64 * 1024): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${label} must be an object`)
  let encoded: string
  try { encoded = JSON.stringify(value) } catch { throw new Error(`${label} must contain JSON-compatible values`) }
  if (Buffer.byteLength(encoded, 'utf8') > maxBytes) throw new Error(`${label} exceeds the ${maxBytes} byte limit`)
  return value
}

function safeLabels(value: unknown, label: string): Record<string, string> | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value) || Object.keys(value).length > 64) throw new Error(`${label} must contain no more than 64 string labels`)
  const result: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (!/^[a-z][a-z0-9_-]{0,62}$/.test(key) || typeof item !== 'string' || item.length > 63 || !/^[a-z0-9_-]*$/.test(item)) {
      throw new Error(`${label} contains an invalid label key or value`)
    }
    result[key] = item
  }
  return result
}

function validImageBytes(mimeType: string, bytes: Uint8Array): boolean {
  if (mimeType === 'image/png') return bytes.length >= 8 && Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  if (mimeType === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (mimeType === 'image/webp') return bytes.length >= 12 && Buffer.from(bytes.subarray(0, 4)).toString('ascii') === 'RIFF' && Buffer.from(bytes.subarray(8, 12)).toString('ascii') === 'WEBP'
  return false
}

function makeAbortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('Google Vertex request was cancelled')
}

function combineSignal(signal?: AbortSignal): { signal: AbortSignal; dispose: () => void } {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  if (!signal) return { signal: timeout, dispose: () => undefined }
  if (signal.aborted) throw makeAbortError(signal)
  return { signal: AbortSignal.any([signal, timeout]), dispose: () => undefined }
}

async function readBoundedResponse(response: Response, limit = RESPONSE_LIMIT_BYTES): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel('Google Vertex response exceeded the configured limit').catch(() => undefined)
        throw new Error(`Google Vertex response exceeded the ${Math.floor(limit / (1024 * 1024))} MiB limit`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks.map(chunk => Buffer.from(chunk)), size).toString('utf8')
}

function parseJson(text: string): Record<string, unknown> {
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new Error('Google Vertex returned invalid JSON') }
  if (!isRecord(value)) throw new Error('Google Vertex returned an unexpected response')
  return value
}

function responseError(value: unknown, status: number, response: Response): ProviderHttpError {
  const detail = isRecord(value) && isRecord(value.error) && typeof value.error.message === 'string'
    ? value.error.message.slice(0, 2_000)
    : `Google Vertex request failed with HTTP ${status}`
  return new ProviderHttpError(status, detail, responseHeaders(response))
}


const EMBEDDING_MEDIA_MIME = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/bmp', 'image/heic', 'image/heif', 'image/avif',
  'application/pdf', 'video/mp4', 'video/mpeg', 'audio/mp3', 'audio/wav',
])

function validateEmbeddingMedia(value: unknown): VertexEmbeddingMedia[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 9) {
    throw new Error('Gemini Embedding 2 media must contain 1–9 inline media items')
  }
  const counts = { image: 0, pdf: 0, video: 0, audio: 0 }
  let totalBytes = 0
  return value.map((entry, index) => {
    if (!isRecord(entry)) throw new Error(`Embedding media ${index + 1} must be an object`)
    const mimeType = boundedText(entry.mimeType, `Embedding media ${index + 1} MIME type`, 64).toLowerCase()
    if (!EMBEDDING_MEDIA_MIME.has(mimeType)) throw new Error(`Gemini Embedding 2 does not support media type ${mimeType}`)
    const kind = mimeType.startsWith('image/') ? 'image'
      : mimeType === 'application/pdf' ? 'pdf'
      : mimeType.startsWith('video/') ? 'video' : 'audio'
    counts[kind] += 1
    if (counts.image > MAX_EMBEDDING_IMAGES || counts.pdf > 1 || counts.video > 1 || counts.audio > 1) {
      throw new Error('Gemini Embedding 2 accepts at most 6 images and one PDF, video or audio file per request')
    }
    const data = boundedText(entry.data, `Embedding media ${index + 1} base64 data`, Math.ceil(MAX_EMBEDDING_MEDIA_BYTES * 4 / 3) + 8)
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) {
      throw new Error(`Embedding media ${index + 1} contains invalid base64 data`)
    }
    const bytes = Buffer.from(data, 'base64')
    if (!bytes.length || bytes.byteLength > MAX_EMBEDDING_MEDIA_BYTES || bytes.toString('base64') !== data) {
      throw new Error(`Embedding media ${index + 1} exceeds the 8 MiB limit or is not canonical base64`)
    }
    totalBytes += bytes.byteLength
    if (totalBytes > MAX_EMBEDDING_MEDIA_TOTAL_BYTES) throw new Error('Combined Vertex embedding media exceeds the 12 MiB request limit')
    return { mimeType, data }
  })
}

export class GoogleVertexPlatformClient {
  readonly project: string
  readonly location: string
  readonly root: string
  readonly publisher: VertexPublisher

  constructor(private readonly config: ProviderConfig) {
    if (config.descriptorId !== 'google-vertex-gemini' && config.descriptorId !== 'google-vertex-anthropic') {
      throw new Error('Google Vertex platform operations require a Google Vertex provider profile.')
    }
    if (config.authMethod !== 'cloud-identity' || typeof config.resolveAuthToken !== 'function') {
      throw new Error('Google Vertex platform operations require Google ADC cloud identity.')
    }
    const resolved = googleVertexProjectLocation(config)
    this.project = resolved.project
    this.location = resolved.location
    this.root = resolved.root
    this.publisher = config.descriptorId === 'google-vertex-anthropic' ? 'anthropic' : 'google'
  }

  private async request(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    options: { query?: URLSearchParams; body?: unknown; signal?: AbortSignal; allowEmpty?: boolean; apiVersion?: 'v1' | 'v1beta1'; responseLimitBytes?: number } = {},
  ): Promise<Record<string, unknown>> {
    const execute = async (): Promise<Record<string, unknown>> => {
      if (options.signal?.aborted) throw makeAbortError(options.signal)
      // Resolve ADC inside each physical attempt: a long Retry-After wait can
      // outlive the token used by the preceding attempt. The credential
      // resolver owns its in-memory cache and refresh coalescing.
      const token = await this.config.resolveAuthToken!(options.signal)
      if (options.signal?.aborted) throw makeAbortError(options.signal)
      const { signal: requestSignal } = combineSignal(options.signal)
      const url = new URL(`${this.root}/${options.apiVersion ?? 'v1'}${path.startsWith('/') ? path : `/${path}`}`)
      if (options.query) url.search = options.query.toString()
      let response: Response
      try {
        response = await fetch(url, {
          method,
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${token}`,
            'x-goog-user-project': this.project,
            ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
          signal: requestSignal,
          redirect: 'error',
          cache: 'no-store',
        })
      } catch (error) {
        if (options.signal?.aborted) throw makeAbortError(options.signal)
        if (requestSignal.aborted) throw new Error('Google Vertex request timed out')
        if (error instanceof TypeError) throw new Error('Google Vertex request could not reach the configured regional endpoint', { cause: error })
        throw error
      }
      const responseLimit = options.responseLimitBytes === undefined
        ? RESPONSE_LIMIT_BYTES
        : boundedInteger(options.responseLimitBytes, 'responseLimitBytes', RESPONSE_LIMIT_BYTES, IMAGE_RESPONSE_LIMIT_BYTES)
      const contentLength = Number(response.headers.get('content-length'))
      if (Number.isFinite(contentLength) && contentLength > responseLimit) {
        await response.body?.cancel().catch(() => undefined)
        throw new Error(`Google Vertex response exceeded the ${Math.floor(responseLimit / (1024 * 1024))} MiB limit`)
      }
      const text = await readBoundedResponse(response, responseLimit)
      if (!response.ok) {
        let errorBody: unknown
        try { errorBody = JSON.parse(text) } catch { errorBody = undefined }
        throw responseError(errorBody, response.status, response)
      }
      if (!text.trim()) {
        if (options.allowEmpty) return {}
        throw new Error('Google Vertex returned an empty response')
      }
      return parseJson(text)
    }

    // Only replay safe reads. POST prediction/embedding/image calls and control
    // mutations can be billable or have ambiguous delivery after a disconnect.
    return method === 'GET'
      ? withRetry(execute, { max: 2, signal: options.signal })
      : execute()
  }

  async listPublisherModels(publisher: VertexPublisher, signal?: AbortSignal): Promise<ProviderDiscoveredModel[]> {
    const models: ProviderDiscoveredModel[] = []
    let pageToken: string | undefined
    const seenTokens = new Set<string>()
    for (let page = 0; page < CATALOG_MAX_PAGES; page++) {
      const query = new URLSearchParams({ pageSize: String(CATALOG_PAGE_SIZE), view: 'FULL' })
      if (pageToken) query.set('pageToken', pageToken)
      const value = await this.request('GET', `/publishers/${publisher}/models`, { query, signal, apiVersion: 'v1beta1' })
      const entries = Array.isArray(value.publisherModels) ? value.publisherModels : []
      for (const entry of entries) {
        if (!isRecord(entry)) continue
        const resourceName = typeof entry.name === 'string' ? entry.name : ''
        const expectedPrefix = `publishers/${publisher}/models/`
        if (!resourceName.startsWith(expectedPrefix)) continue
        // PublisherModel.name is the callable model resource. versionId is descriptive
        // version metadata, not part of the model path; synthesizing `model@version`
        // produces IDs that the publisher prediction APIs do not accept.
        const id = resourceName.split('/').at(-1) || ''
        if (!id || id.length > 256 || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(id)) continue
        const displayName = typeof entry.displayName === 'string' && entry.displayName.trim() ? entry.displayName.trim() : id
        const detail = typeof entry.description === 'string' ? entry.description.slice(0, 850) : ''
        const version = typeof entry.versionId === 'string' && entry.versionId ? `Publisher version ${entry.versionId}` : ''
        const description = [version, detail].filter(Boolean).join(' · ') || undefined
        const family = publisher === 'google' ? 'Google' : 'Anthropic'
        const supportedActions = isRecord(entry.supportedActions)
          ? Object.keys(entry.supportedActions).filter(action => entry.supportedActions && (entry.supportedActions as Record<string, unknown>)[action] !== null).slice(0, 32)
          : []
        models.push({
          id,
          label: displayName.slice(0, 160),
          owner: publisher,
          family,
          ...(description ? { description } : {}),
          ...(typeof entry.versionId === 'string' && entry.versionId ? { publisherVersionId: entry.versionId.slice(0, 64) } : {}),
          ...(typeof entry.launchStage === 'string' ? { launchStage: entry.launchStage.slice(0, 48) } : {}),
          ...(typeof entry.versionState === 'string' ? { versionState: entry.versionState.slice(0, 48) } : {}),
          ...(supportedActions.length ? { supportedActions } : {}),
        })
        if (models.length >= 1_000) break
      }
      if (models.length >= 1_000 || typeof value.nextPageToken !== 'string' || !value.nextPageToken) break
      if (seenTokens.has(value.nextPageToken)) throw new Error('Google Vertex publisher catalog returned a repeated pagination token')
      seenTokens.add(value.nextPageToken)
      pageToken = value.nextPageToken
    }
    const byId = new Map<string, ProviderDiscoveredModel>()
    for (const model of models) if (!byId.has(model.id)) byId.set(model.id, model)
    return [...byId.values()].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
  }

  async embed(input: VertexEmbeddingInput, signal?: AbortSignal): Promise<VertexEmbeddingResult> {
    if (!Array.isArray(input.texts) || input.texts.length < 1 || input.texts.length > MAX_EMBEDDING_INPUTS) {
      throw new Error(`Google Vertex embeddings accept between 1 and ${MAX_EMBEDDING_INPUTS} texts per request`)
    }
    const texts = input.texts.map((text, index) => boundedText(text, `Embedding text ${index + 1}`, 20_000))
    const model = safePublisherModel(input.model || 'gemini-embedding-001', 'google')
    const media = input.media === undefined ? [] : validateEmbeddingMedia(input.media)
    if (input.autoTruncate !== undefined && typeof input.autoTruncate !== 'boolean') throw new Error('autoTruncate must be a boolean')
    if (media.length && !model.startsWith('gemini-embedding-2')) {
      throw new Error('Inline image, audio, video and PDF embeddings require Gemini Embedding 2')
    }
    if (media.length && texts.length !== 1) {
      throw new Error('Gemini Embedding 2 multimodal requests accept exactly one text input per request')
    }
    const outputDimensionality = input.outputDimensionality === undefined
      ? undefined
      : boundedInteger(input.outputDimensionality, 'outputDimensionality', 1, MAX_EMBEDDING_DIMENSIONS)
    const taskType = input.taskType === undefined ? undefined : boundedText(input.taskType, 'taskType', 64)
    let vectors: unknown[]
    let statistics: VertexEmbeddingResult['statistics'] | undefined
    if (model.startsWith('gemini-embedding-2')) {
      if (texts.length !== 1) throw new Error('Gemini Embedding 2 embedContent accepts exactly one text input per request')
      const parts: Array<Record<string, unknown>> = [{ text: texts[0] }]
      for (const item of media) parts.push({ inlineData: { mimeType: item.mimeType, data: item.data } })
      const value = await this.request('POST', `/projects/${this.project}/locations/${this.location}/publishers/google/models/${encodeURIComponent(model)}:embedContent`, {
        signal,
        body: {
          content: { role: 'user', parts },
          ...(taskType ? { taskType } : {}),
          ...(outputDimensionality ? { outputDimensionality } : {}),
        },
      })
      vectors = [isRecord(value.embedding) ? value.embedding.values : undefined]
      const stats = isRecord(value.statistics) ? value.statistics : undefined
      statistics = stats ? [{ ...(typeof stats.tokenCount === 'number' ? { tokenCount: stats.tokenCount } : {}), ...(typeof stats.truncated === 'boolean' ? { truncated: stats.truncated } : {}) }] : undefined
    } else {
      const value = await this.request('POST', `/projects/${this.project}/locations/${this.location}/publishers/google/models/${encodeURIComponent(model)}:predict`, {
        signal,
        body: {
          instances: texts.map(content => ({ content })),
          parameters: {
            ...(taskType ? { taskType } : {}),
            ...(outputDimensionality ? { outputDimensionality } : {}),
            ...(input.autoTruncate === undefined ? {} : { autoTruncate: Boolean(input.autoTruncate) }),
          },
        },
      })
      const predictions = Array.isArray(value.predictions) ? value.predictions : []
      vectors = predictions.map(prediction => isRecord(prediction) && isRecord(prediction.embeddings)
        ? prediction.embeddings.values
        : isRecord(prediction) && isRecord(prediction.embedding) ? prediction.embedding.values : undefined)
      statistics = predictions.map(prediction => {
        if (!isRecord(prediction) || !isRecord(prediction.embeddings)) return {}
        const stats = isRecord(prediction.embeddings.statistics) ? prediction.embeddings.statistics : {}
        return {
          ...(typeof stats.tokenCount === 'number' ? { tokenCount: stats.tokenCount } : {}),
          ...(typeof stats.truncated === 'boolean' ? { truncated: stats.truncated } : {}),
        }
      })
    }
    if (vectors.length !== texts.length) throw new Error('Google Vertex returned an unexpected number of embeddings')
    const embeddings = vectors.map((value, index) => {
      if (!Array.isArray(value) || value.length < 1 || value.length > MAX_EMBEDDING_DIMENSIONS || value.some(item => typeof item !== 'number' || !Number.isFinite(item))) {
        throw new Error(`Google Vertex returned an invalid embedding vector at index ${index}`)
      }
      if (outputDimensionality && value.length !== outputDimensionality) throw new Error('Google Vertex returned an embedding with an unexpected dimension')
      return value as number[]
    })
    return { model, dimensions: embeddings[0].length, embeddings, ...(statistics ? { statistics } : {}) }
  }

  async generateImages(input: VertexImageInput, signal?: AbortSignal): Promise<{ model: string; images: VertexGeneratedImage[] }> {
    const prompt = boundedText(input.prompt, 'Image prompt', 8_000)
    const model = safePublisherModel(input.model || 'imagen-4.0-generate-001', 'google')
    if (!/^imagen-[A-Za-z0-9.-]+$/i.test(model)) throw new Error('Image generation requires an Imagen publisher model ID')
    const sampleCount = input.sampleCount === undefined ? 1 : boundedInteger(input.sampleCount, 'sampleCount', 1, MAX_IMAGE_COUNT)
    const aspectRatios = new Set(['1:1', '3:4', '4:3', '9:16', '16:9', '21:9'])
    const personModes = new Set(['dont_allow', 'allow_adult', 'allow_all'])
    const safetySettings = new Set(['block_low_and_above', 'block_medium_and_above', 'block_only_high'])
    for (const [key, value] of [['addWatermark', input.addWatermark], ['enhancePrompt', input.enhancePrompt]] as const) {
      if (value !== undefined && typeof value !== 'boolean') throw new Error(`${key} must be a boolean`)
    }
    if (input.aspectRatio !== undefined && !aspectRatios.has(input.aspectRatio)) throw new Error('aspectRatio is not supported')
    if (input.personGeneration !== undefined && !personModes.has(input.personGeneration)) throw new Error('personGeneration is not supported')
    if (input.safetySetting !== undefined && !safetySettings.has(input.safetySetting)) throw new Error('safetySetting is not supported')
    const parameters = {
      sampleCount,
      ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
      ...(input.seed === undefined ? {} : { seed: boundedInteger(input.seed, 'seed', 1, 2_147_483_647) }),
      ...(input.addWatermark === undefined ? {} : { addWatermark: input.addWatermark }),
      ...(input.enhancePrompt === undefined ? {} : { enhancePrompt: input.enhancePrompt }),
      ...(input.personGeneration ? { personGeneration: input.personGeneration } : {}),
      ...(input.safetySetting ? { safetySetting: input.safetySetting } : {}),
    }
    // Imagen generations that enforce SynthID require watermarking to be disabled
    // when a deterministic seed is supplied. Do not impose that rule on older
    // publisher versions; Vertex validates the capability for the selected model.
    const value = await this.request('POST', `/projects/${this.project}/locations/${this.location}/publishers/google/models/${encodeURIComponent(model)}:predict`, {
      signal,
      body: { instances: [{ prompt }], parameters },
      responseLimitBytes: IMAGE_RESPONSE_LIMIT_BYTES,
    })
    if (!Array.isArray(value.predictions) || value.predictions.length < 1 || value.predictions.length > sampleCount) {
      throw new Error('Google Vertex Imagen returned an unexpected prediction count')
    }
    const images = value.predictions.map((entry, index): VertexGeneratedImage => {
      if (!isRecord(entry) || typeof entry.bytesBase64Encoded !== 'string') throw new Error(`Google Vertex Imagen prediction ${index + 1} did not contain image bytes`)
      const encoded = entry.bytesBase64Encoded
      if (encoded.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 8 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
        throw new Error(`Google Vertex Imagen prediction ${index + 1} contains invalid or oversized base64 image data`)
      }
      const bytes = Buffer.from(encoded, 'base64')
      if (!bytes.length || bytes.byteLength > MAX_IMAGE_BYTES) throw new Error(`Google Vertex Imagen prediction ${index + 1} exceeds the 12 MiB image limit`)
      const mimeType = entry.mimeType === 'image/jpeg' ? 'image/jpeg' : entry.mimeType === 'image/webp' ? 'image/webp' : entry.mimeType === 'image/png' ? 'image/png' : undefined
      if (!mimeType) throw new Error(`Google Vertex Imagen prediction ${index + 1} returned an unsupported image format`)
      if (!validImageBytes(mimeType, bytes)) throw new Error(`Google Vertex Imagen prediction ${index + 1} bytes do not match ${mimeType}`)
      return { mimeType, bytes, ...(typeof entry.prompt === 'string' ? { enhancedPrompt: entry.prompt.slice(0, 8_000) } : {}) }
    })
    return { model, images }
  }

  private resourcePath(kind: 'endpoints' | 'tuningJobs' | 'models', id: string): string {
    const prefix = `projects/${this.project}/locations/${this.location}/${kind}/`
    const validateId = kind === 'models' ? safeModelResourceId : safeResourceId
    if (id.startsWith(prefix)) {
      const resourceId = id.slice(prefix.length)
      return `/${prefix}${validateId(resourceId, `${kind} ID`)}`
    }
    return `/projects/${this.project}/locations/${this.location}/${kind}/${validateId(id, `${kind} ID`)}`
  }

  async listEndpoints(signal?: AbortSignal, pageSize = 100, pageToken?: string): Promise<VertexPlatformResponse> {
    const query = new URLSearchParams({ pageSize: String(boundedInteger(pageSize, 'pageSize', 1, 1000)) })
    if (pageToken) query.set('pageToken', boundedText(pageToken, 'pageToken', 2048))
    return this.request('GET', `/projects/${this.project}/locations/${this.location}/endpoints`, { query, signal })
  }

  async getEndpoint(id: string, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    return this.request('GET', this.resourcePath('endpoints', id), { signal })
  }

  async createEndpoint(body: Record<string, unknown>, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    const allowed = new Set(['displayName', 'description', 'labels', 'network', 'encryptionSpec', 'dedicatedEndpointEnabled', 'enablePrivateServiceConnect', 'privateServiceConnectConfig', 'predictRequestResponseLoggingConfig', 'endpointId'])
    if (!isRecord(body) || Object.keys(body).some(key => !allowed.has(key))) throw new Error('Endpoint creation contains unsupported fields')
    const displayName = boundedText(body.displayName, 'Endpoint displayName', 128)
    const query = new URLSearchParams()
    if (body.endpointId !== undefined) {
      if (typeof body.endpointId !== 'string') throw new Error('endpointId must be a string')
      query.set('endpointId', safeResourceId(body.endpointId, 'endpointId'))
    }
    const payload = Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'endpointId'))
    payload.displayName = displayName
    const labels = safeLabels(body.labels, 'Endpoint labels')
    if (labels) payload.labels = labels
    if (body.description !== undefined) payload.description = boundedText(body.description, 'Endpoint description', 1_000)
    if (body.network !== undefined) payload.network = boundedText(body.network, 'Endpoint network', 1_024)
    if (body.encryptionSpec !== undefined) payload.encryptionSpec = boundedJsonObject(body.encryptionSpec, 'Endpoint encryptionSpec')
    if (body.privateServiceConnectConfig !== undefined) payload.privateServiceConnectConfig = boundedJsonObject(body.privateServiceConnectConfig, 'Endpoint privateServiceConnectConfig')
    if (body.predictRequestResponseLoggingConfig !== undefined) payload.predictRequestResponseLoggingConfig = boundedJsonObject(body.predictRequestResponseLoggingConfig, 'Endpoint logging configuration')
    for (const key of ['dedicatedEndpointEnabled', 'enablePrivateServiceConnect']) {
      if (body[key] !== undefined && typeof body[key] !== 'boolean') throw new Error(`Endpoint ${key} must be a boolean`)
    }
    return this.request('POST', `/projects/${this.project}/locations/${this.location}/endpoints`, { query, body: payload, signal })
  }

  async patchEndpoint(id: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    if (!isRecord(body)) throw new Error('Endpoint update body must be an object')
    const allowed = new Set(['displayName', 'description', 'labels', 'trafficSplit', 'encryptionSpec', 'network', 'dedicatedEndpointEnabled'])
    if (Object.keys(body).some(key => !allowed.has(key))) throw new Error('Endpoint update contains unsupported fields')
    if (Object.keys(body).length === 0) throw new Error('Endpoint update is empty')
    if (body.displayName !== undefined) boundedText(body.displayName, 'Endpoint displayName', 128)
    if (body.description !== undefined) boundedText(body.description, 'Endpoint description', 1_000)
    if (body.labels !== undefined) body.labels = safeLabels(body.labels, 'Endpoint labels')
    for (const key of ['trafficSplit', 'encryptionSpec']) {
      if (body[key] !== undefined) body[key] = boundedJsonObject(body[key], `Endpoint ${key}`)
    }
    for (const key of ['network']) if (body[key] !== undefined) boundedText(body[key], `Endpoint ${key}`, 1_024)
    if (body.dedicatedEndpointEnabled !== undefined && typeof body.dedicatedEndpointEnabled !== 'boolean') throw new Error('Endpoint dedicatedEndpointEnabled must be a boolean')
    const query = new URLSearchParams({ updateMask: Object.keys(body).join(',') })
    return this.request('PATCH', this.resourcePath('endpoints', id), { query, body, signal })
  }

  async deleteEndpoint(id: string, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    return this.request('DELETE', this.resourcePath('endpoints', id), { signal, allowEmpty: true })
  }

  async deployModel(id: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    if (!isRecord(body) || Object.keys(body).some(key => !['deployedModel', 'trafficSplit'].includes(key))) throw new Error('deployModel contains unsupported fields')
    const deployedModel = boundedJsonObject(body.deployedModel, 'deployedModel')
    const allowed = new Set(['model', 'displayName', 'dedicatedResources', 'automaticResources', 'sharedResources', 'serviceAccount', 'disableContainerLogging', 'enableAccessLogging', 'encryptionSpec'])
    if (Object.keys(deployedModel).some(key => !allowed.has(key))) throw new Error('deployedModel contains unsupported fields')
    const model = boundedText(deployedModel.model, 'deployedModel.model', 512)
    const modelPrefix = `projects/${this.project}/locations/${this.location}/models/`
    if (!model.startsWith(modelPrefix) || !/^[A-Za-z0-9._~-]+(?:@[A-Za-z0-9._~-]+)?$/.test(model.slice(modelPrefix.length))) {
      throw new Error('deployedModel.model must belong to the configured Vertex project and location')
    }
    if (deployedModel.displayName !== undefined) boundedText(deployedModel.displayName, 'deployedModel.displayName', 128)
    for (const key of ['dedicatedResources', 'automaticResources', 'encryptionSpec']) {
      if (deployedModel[key] !== undefined) deployedModel[key] = boundedJsonObject(deployedModel[key], `deployedModel.${key}`)
    }
    if (deployedModel.sharedResources !== undefined) {
      const shared = boundedText(deployedModel.sharedResources, 'deployedModel.sharedResources', 512)
      if (!shared.startsWith(`projects/${this.project}/locations/${this.location}/deploymentResourcePools/`)) throw new Error('deployedModel.sharedResources must belong to the configured Vertex project and location')
    }
    if (body.trafficSplit !== undefined) body.trafficSplit = boundedJsonObject(body.trafficSplit, 'trafficSplit')
    return this.request('POST', `${this.resourcePath('endpoints', id)}:deployModel`, { body: { ...body, deployedModel }, signal })
  }

  async mutateDeployedModel(id: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    if (!isRecord(body) || Object.keys(body).some(key => !['deployedModel', 'updateMask'].includes(key))) {
      throw new Error('mutateDeployedModel contains unsupported fields')
    }
    const deployedModel = boundedJsonObject(body.deployedModel, 'deployedModel')
    const allowed = new Set(['id', 'dedicatedResources', 'automaticResources', 'autoscalingMetricSpecs', 'disableContainerLogging', 'enableContainerLogging'])
    if (Object.keys(deployedModel).some(key => !allowed.has(key))) throw new Error('deployedModel contains fields that cannot be changed')
    deployedModel.id = safeResourceId(deployedModel.id as string, 'deployedModel.id')
    for (const key of ['dedicatedResources', 'automaticResources'] as const) {
      if (deployedModel[key] === undefined) continue
      const resources = boundedJsonObject(deployedModel[key], `deployedModel.${key}`)
      const resourceFields = key === 'dedicatedResources'
        ? new Set(['minReplicaCount', 'maxReplicaCount', 'requiredReplicaCount', 'scaleToZeroSpec', 'initialReplicaCount'])
        : new Set(['minReplicaCount', 'maxReplicaCount'])
      if (Object.keys(resources).some(field => !resourceFields.has(field))) throw new Error(`deployedModel.${key} contains unsupported fields`)
      for (const field of ['minReplicaCount', 'maxReplicaCount', 'requiredReplicaCount', 'initialReplicaCount'] as const) {
        if (resources[field] !== undefined) boundedInteger(resources[field], `deployedModel.${key}.${field}`, 0, 10_000)
      }
      for (const field of ['scaleToZeroSpec'] as const) {
        if (resources[field] !== undefined) boundedJsonObject(resources[field], `deployedModel.${key}.${field}`)
      }
    }
    if (deployedModel.autoscalingMetricSpecs !== undefined) {
      if (!Array.isArray(deployedModel.autoscalingMetricSpecs) || deployedModel.autoscalingMetricSpecs.length > 32) throw new Error('autoscalingMetricSpecs must be an array of at most 32 entries')
      deployedModel.autoscalingMetricSpecs.forEach((item, index) => boundedJsonObject(item, `autoscalingMetricSpecs[${index}]`))
    }
    for (const key of ['disableContainerLogging', 'enableContainerLogging'] as const) {
      if (deployedModel[key] !== undefined && typeof deployedModel[key] !== 'boolean') throw new Error(`${key} must be a boolean`)
    }
    const allowedMask = new Set([
      'dedicatedResources.minReplicaCount', 'dedicatedResources.maxReplicaCount', 'dedicatedResources.requiredReplicaCount',
      'dedicatedResources.scaleToZeroSpec', 'dedicatedResources.initialReplicaCount',
      'automaticResources.minReplicaCount', 'automaticResources.maxReplicaCount',
      'autoscalingMetricSpecs', 'disableContainerLogging', 'enableContainerLogging',
    ])
    if (typeof body.updateMask !== 'string' || !body.updateMask.trim()) throw new Error('updateMask is required for mutateDeployedModel')
    const updateMask = body.updateMask.split(',').map(value => value.trim()).filter(Boolean)
    if (!updateMask.length || updateMask.length > allowedMask.size || new Set(updateMask).size !== updateMask.length || updateMask.some(value => !allowedMask.has(value))) {
      throw new Error('updateMask contains a field that Vertex AI does not allow to be mutated')
    }
    for (const field of updateMask) {
      const value = field.startsWith('dedicatedResources.')
        ? (deployedModel.dedicatedResources as Record<string, unknown> | undefined)?.[field.slice('dedicatedResources.'.length)]
        : field.startsWith('automaticResources.')
          ? (deployedModel.automaticResources as Record<string, unknown> | undefined)?.[field.slice('automaticResources.'.length)]
          : deployedModel[field]
      if (value === undefined) throw new Error(`updateMask field ${field} has no value in deployedModel`)
    }
    return this.request('POST', `${this.resourcePath('endpoints', id)}:mutateDeployedModel`, {
      body: { deployedModel, updateMask: updateMask.join(',') }, signal, apiVersion: 'v1beta1',
    })
  }

  async undeployModel(id: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    if (!isRecord(body) || Object.keys(body).some(key => !['deployedModelId', 'trafficSplit'].includes(key))) throw new Error('undeployModel contains unsupported fields')
    if (typeof body.deployedModelId !== 'string') throw new Error('deployedModelId must be a string')
    const deployedModelId = safeResourceId(body.deployedModelId, 'deployedModelId')
    const trafficSplit = body.trafficSplit === undefined ? undefined : boundedJsonObject(body.trafficSplit, 'trafficSplit')
    const payload = { deployedModelId, ...(trafficSplit ? { trafficSplit } : {}) }
    return this.request('POST', `${this.resourcePath('endpoints', id)}:undeployModel`, { body: payload, signal })
  }

  async listModels(signal?: AbortSignal, pageSize = 100, pageToken?: string): Promise<VertexPlatformResponse> {
    const query = new URLSearchParams({ pageSize: String(boundedInteger(pageSize, 'pageSize', 1, 1000)) })
    if (pageToken) query.set('pageToken', boundedText(pageToken, 'pageToken', 2048))
    return this.request('GET', `/projects/${this.project}/locations/${this.location}/models`, { query, signal })
  }

  async getModel(id: string, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    return this.request('GET', this.resourcePath('models', id), { signal })
  }

  async deleteModel(id: string, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    return this.request('DELETE', this.resourcePath('models', id), { signal, allowEmpty: true })
  }

  async listTuningJobs(signal?: AbortSignal, pageSize = 100, pageToken?: string): Promise<VertexPlatformResponse> {
    const query = new URLSearchParams({ pageSize: String(boundedInteger(pageSize, 'pageSize', 1, 1000)) })
    if (pageToken) query.set('pageToken', boundedText(pageToken, 'pageToken', 2048))
    return this.request('GET', `/projects/${this.project}/locations/${this.location}/tuningJobs`, { query, signal, apiVersion: 'v1beta1' })
  }

  async getTuningJob(id: string, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    return this.request('GET', this.resourcePath('tuningJobs', id), { signal, apiVersion: 'v1beta1' })
  }

  async createTuningJob(body: Record<string, unknown>, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    if (!isRecord(body) || Object.keys(body).some(key => !['baseModel', 'supervisedTuningSpec', 'tunedModelDisplayName', 'description', 'labels', 'encryptionSpec', 'serviceAccount', 'experiment'].includes(key))) throw new Error('Tuning job contains unsupported fields')
    const rawBaseModel = boundedText(body.baseModel, 'baseModel', 512)
    const baseModel = rawBaseModel.startsWith('publishers/')
      ? `publishers/${safePublisherModel(rawBaseModel, 'google')}`
      : safePublisherModel(rawBaseModel, 'google')
    const spec = isRecord(body.supervisedTuningSpec) ? body.supervisedTuningSpec : undefined
    if (!spec) throw new Error('Tuning job requires supervisedTuningSpec')
    const allowedSpec = new Set(['trainingDatasetUri', 'validationDatasetUri', 'hyperParameters', 'exportLastCheckpointOnly', 'evaluationConfig'])
    if (Object.keys(spec).some(key => !allowedSpec.has(key))) throw new Error('Supervised tuning spec contains unsupported fields')
    const dataset = (value: unknown, label: string) => {
      const uri = boundedText(value, label, 2048)
      if (/^gs:\/\/[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9._-]+)*$/.test(uri) && !uri.split('/').includes('..')) return uri
      const prefix = `projects/${this.project}/locations/${this.location}/datasets/`
      if (uri.startsWith(prefix) && /^[A-Za-z0-9_-]+$/.test(uri.slice(prefix.length))) return uri
      throw new Error(`${label} must be a gs:// JSONL object or a dataset in the configured Vertex project and location`)
    }
    const trainingDatasetUri = dataset(spec.trainingDatasetUri, 'trainingDatasetUri')
    const hyperParameters = spec.hyperParameters === undefined ? undefined : boundedJsonObject(spec.hyperParameters, 'Tuning hyperParameters', 16 * 1024)
    const evaluationConfig = spec.evaluationConfig === undefined ? undefined : boundedJsonObject(spec.evaluationConfig, 'Tuning evaluationConfig', 16 * 1024)
    if (spec.exportLastCheckpointOnly !== undefined && typeof spec.exportLastCheckpointOnly !== 'boolean') throw new Error('exportLastCheckpointOnly must be a boolean')
    const labels = safeLabels(body.labels, 'Tuning job labels')
    const payload: Record<string, unknown> = {
      baseModel,
      supervisedTuningSpec: {
        trainingDatasetUri,
        ...(spec.validationDatasetUri !== undefined ? { validationDatasetUri: dataset(spec.validationDatasetUri, 'validationDatasetUri') } : {}),
        ...(hyperParameters ? { hyperParameters } : {}),
        ...(spec.exportLastCheckpointOnly !== undefined ? { exportLastCheckpointOnly: spec.exportLastCheckpointOnly } : {}),
        ...(evaluationConfig ? { evaluationConfig } : {}),
      },
      ...(body.tunedModelDisplayName !== undefined ? { tunedModelDisplayName: boundedText(body.tunedModelDisplayName, 'tunedModelDisplayName', 128) } : {}),
      ...(body.description !== undefined ? { description: boundedText(body.description, 'description', 1_000) } : {}),
      ...(labels ? { labels } : {}),
      ...(body.encryptionSpec !== undefined ? { encryptionSpec: boundedJsonObject(body.encryptionSpec, 'Tuning encryptionSpec') } : {}),
      ...(body.serviceAccount !== undefined ? { serviceAccount: boundedText(body.serviceAccount, 'serviceAccount', 256) } : {}),
      ...(body.experiment !== undefined ? { experiment: boundedText(body.experiment, 'experiment', 512) } : {}),
    }
    return this.request('POST', `/projects/${this.project}/locations/${this.location}/tuningJobs`, { body: payload, signal, apiVersion: 'v1beta1' })
  }

  async rebaseTunedModel(body: Record<string, unknown>, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    if (!isRecord(body) || Object.keys(body).some(key => !['tunedModelRef', 'tuningJob', 'artifactDestination', 'deployToSameEndpoint'].includes(key))) {
      throw new Error('Rebase tuned model request contains unsupported fields')
    }
    const ref = boundedJsonObject(body.tunedModelRef, 'tunedModelRef')
    const referenceFields = ['tunedModel', 'tuningJob', 'pipelineJob']
    const selected = referenceFields.filter(key => typeof ref[key] === 'string')
    if (selected.length !== 1 || Object.keys(ref).some(key => !referenceFields.includes(key))) {
      throw new Error('tunedModelRef must contain exactly one supported tuned model reference')
    }
    const resource = boundedText(ref[selected[0]], 'tunedModelRef resource', 1024)
    const expected = selected[0] === 'tunedModel' ? 'models'
      : selected[0] === 'tuningJob' ? 'tuningJobs' : 'trainingPipelines'
    const prefix = `projects/${this.project}/locations/${this.location}/${expected}/`
    if (!resource.startsWith(prefix)) throw new Error('tunedModelRef must belong to the configured Vertex project and location')
    const resourceId = resource.slice(prefix.length)
    if (selected[0] === 'tunedModel') {
      const model = /^([A-Za-z0-9][A-Za-z0-9._~-]{0,255})(?:@([A-Za-z0-9._~-]{1,64}))?$/.exec(resourceId)
      if (!model) throw new Error('tunedModelRef.tunedModel is invalid')
    } else safeResourceId(resourceId, `tunedModelRef.${selected[0]}`)
    const tuningJob = body.tuningJob === undefined ? undefined : boundedJsonObject(body.tuningJob, 'tuningJob')
    if (tuningJob && Object.keys(tuningJob).some(key => !['baseModel', 'supervisedTuningSpec', 'tunedModelDisplayName', 'description', 'labels', 'encryptionSpec', 'serviceAccount', 'experiment'].includes(key))) {
      throw new Error('Rebase tuningJob contains unsupported fields')
    }
    if (tuningJob?.baseModel !== undefined) {
      if (typeof tuningJob.baseModel !== 'string') throw new Error('tuningJob.baseModel must be a publisher model ID')
      safePublisherModel(tuningJob.baseModel, 'google')
    }
    if (tuningJob?.supervisedTuningSpec !== undefined) {
      const spec = boundedJsonObject(tuningJob.supervisedTuningSpec, 'tuningJob.supervisedTuningSpec', 32 * 1024)
      const fields = new Set(['trainingDatasetUri', 'validationDatasetUri', 'hyperParameters', 'exportLastCheckpointOnly', 'evaluationConfig'])
      if (Object.keys(spec).some(key => !fields.has(key))) throw new Error('Rebase supervisedTuningSpec contains unsupported fields')
      for (const key of ['trainingDatasetUri', 'validationDatasetUri'] as const) {
        if (spec[key] === undefined) continue
        const uri = boundedText(spec[key], `tuningJob.supervisedTuningSpec.${key}`, 2048)
        const gcs = /^gs:\/\/[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9._-]+)*$/.test(uri) && !uri.split('/').includes('..')
        const prefix = `projects/${this.project}/locations/${this.location}/datasets/`
        if (!gcs && !(uri.startsWith(prefix) && /^[A-Za-z0-9_-]+$/.test(uri.slice(prefix.length)))) {
          throw new Error(`tuningJob.supervisedTuningSpec.${key} must be a safe gs:// URI or project-scoped dataset`)
        }
      }
      if (spec.hyperParameters !== undefined) boundedJsonObject(spec.hyperParameters, 'tuningJob.supervisedTuningSpec.hyperParameters', 16 * 1024)
      if (spec.evaluationConfig !== undefined) boundedJsonObject(spec.evaluationConfig, 'tuningJob.supervisedTuningSpec.evaluationConfig', 16 * 1024)
      if (spec.exportLastCheckpointOnly !== undefined && typeof spec.exportLastCheckpointOnly !== 'boolean') throw new Error('exportLastCheckpointOnly must be a boolean')
    }
    if (tuningJob?.labels !== undefined) safeLabels(tuningJob.labels, 'tuningJob.labels')
    if (tuningJob?.tunedModelDisplayName !== undefined) boundedText(tuningJob.tunedModelDisplayName, 'tuningJob.tunedModelDisplayName', 128)
    if (tuningJob?.description !== undefined) boundedText(tuningJob.description, 'tuningJob.description', 1_000)
    if (tuningJob?.encryptionSpec !== undefined) boundedJsonObject(tuningJob.encryptionSpec, 'tuningJob.encryptionSpec')
    if (tuningJob?.serviceAccount !== undefined) boundedText(tuningJob.serviceAccount, 'tuningJob.serviceAccount', 256)
    if (tuningJob?.experiment !== undefined) boundedText(tuningJob.experiment, 'tuningJob.experiment', 512)
    let artifactDestination: Record<string, unknown> | undefined
    if (body.artifactDestination !== undefined) {
      artifactDestination = boundedJsonObject(body.artifactDestination, 'artifactDestination')
      if (Object.keys(artifactDestination).some(key => key !== 'outputUriPrefix')) throw new Error('artifactDestination contains unsupported fields')
      const uri = boundedText(artifactDestination.outputUriPrefix, 'artifactDestination.outputUriPrefix', 2048)
      if (!/^gs:\/\/[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9._-]+)*\/?$/.test(uri) || uri.split('/').includes('..')) throw new Error('artifactDestination.outputUriPrefix must be a safe gs:// URI')
      artifactDestination.outputUriPrefix = uri.endsWith('/') ? uri : `${uri}/`
    }
    if (body.deployToSameEndpoint !== undefined && typeof body.deployToSameEndpoint !== 'boolean') throw new Error('deployToSameEndpoint must be a boolean')
    return this.request('POST', `/projects/${this.project}/locations/${this.location}/tuningJobs:rebaseTunedModel`, {
      body: {
        tunedModelRef: { [selected[0]]: resource },
        ...(tuningJob ? { tuningJob } : {}),
        ...(artifactDestination ? { artifactDestination } : {}),
        ...(body.deployToSameEndpoint === undefined ? {} : { deployToSameEndpoint: body.deployToSameEndpoint }),
      }, signal, apiVersion: 'v1beta1',
    })
  }

  async cancelTuningJob(id: string, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    return this.request('POST', `${this.resourcePath('tuningJobs', id)}:cancel`, { body: {}, signal, apiVersion: 'v1beta1' })
  }

  async getOperation(name: string, signal?: AbortSignal, apiVersion: 'v1' | 'v1beta1' = 'v1'): Promise<VertexPlatformResponse> {
    const operation = boundedText(name, 'operation name', 1024)
    const prefix = `projects/${this.project}/locations/${this.location}/operations/`
    if (!operation.startsWith(prefix)) throw new Error('Operation must belong to the configured Vertex project and location')
    const id = safeResourceId(operation.slice(prefix.length), 'operation ID')
    return this.request('GET', `/projects/${this.project}/locations/${this.location}/operations/${id}`, { signal, apiVersion })
  }

  async getPublisherModel(publisherModel: string, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    const model = safePublisherModel(publisherModel, this.publisher)
    return this.request('GET', `/publishers/${this.publisher}/models/${encodeURIComponent(model)}`, { signal, apiVersion: 'v1beta1' })
  }

  async checkModelEula(publisherModel: string, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    const model = safePublisherModel(publisherModel, this.publisher)
    return this.request('POST', `/projects/${this.project}/modelGardenEula:check`, {
      body: { publisherModel: `publishers/${this.publisher}/models/${model}` }, signal, apiVersion: 'v1beta1',
    })
  }

  async acceptModelEula(publisherModel: string, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    const model = safePublisherModel(publisherModel, this.publisher)
    return this.request('POST', `/projects/${this.project}/modelGardenEula:accept`, {
      body: { publisherModel: `publishers/${this.publisher}/models/${model}` }, signal, apiVersion: 'v1beta1',
    })
  }

  async enablePublisherModel(publisherModel: string, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    const model = safePublisherModel(publisherModel, this.publisher)
    return this.request('POST', `/projects/${this.project}/publishers/${this.publisher}/models/${encodeURIComponent(model)}:enableModel`, {
      body: {}, signal, apiVersion: 'v1beta1',
    })
  }

  async getIamPolicy(resource: string, requestedPolicyVersion = 3, signal?: AbortSignal): Promise<VertexPlatformResponse> {
    const target = safeProjectResource(resource, this.project, this.location, 'IAM resource')
    const version = boundedInteger(requestedPolicyVersion, 'requestedPolicyVersion', 1, 3)
    return this.request('POST', `/${target}:getIamPolicy`, { body: { options: { requestedPolicyVersion: version } }, signal, apiVersion: 'v1beta1' })
  }

  async testIamPermissions(resource: string, permissions: string[], signal?: AbortSignal): Promise<VertexPlatformResponse> {
    const target = safeProjectResource(resource, this.project, this.location, 'IAM resource')
    if (!Array.isArray(permissions) || permissions.length < 1 || permissions.length > 100 || permissions.some(item => typeof item !== 'string' || !/^[a-z][a-zA-Z0-9.]{1,127}$/.test(item))) {
      throw new Error('permissions must contain 1–100 valid permission names')
    }
    return this.request('POST', `/${target}:testIamPermissions`, { body: { permissions }, signal, apiVersion: 'v1beta1' })
  }
}

export async function discoverGoogleVertexPublisherModels(
  config: ProviderConfig,
  publisher: VertexPublisher,
  signal: AbortSignal,
): Promise<ProviderDiscoveredModel[]> {
  return new GoogleVertexPlatformClient(config).listPublisherModels(publisher, signal)
}
