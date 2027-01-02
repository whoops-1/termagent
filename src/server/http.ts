import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import https from 'node:https'
import crypto from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, URL } from 'node:url'
import type { Runtime } from './runtime.js'
import { createApi } from './api.js'
import { VERSION } from '../version.js'
import { toLiveEventEnvelope } from '../protocol/session-events.js'
import { validateCommandEnvelope } from '../protocol/validation.js'
import type { ApiCommand } from '../protocol/api.js'
import type { CommandKind } from '../protocol/types.js'
import {
  DeviceAuthStore,
  FixedWindowRateLimiter,
  constantTimeTokenEqual,
  extractBearerToken,
  isLoopbackBind,
  parsePublicOrigin,
  type SafeDeviceRecord,
} from './security.js'

const JSON_BODY_LIMIT = 2 * 1024 * 1024
const SSE_HEARTBEAT_MS = 15_000
const SSE_REPLAY_PAGE = 100
const SSE_DURABLE_POLL_MS = 200
// Keep this below the default 45-second client idle watchdog so a stalled peer is
// retired server-side before it independently gives up and reconnects.
const SSE_WRITE_DRAIN_TIMEOUT_MS = 40_000
const TASK_SSE_DURABLE_POLL_MS = 500
const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url))
const WEB_ASSETS = new Map<string, { file: string; type: string }>([
  ['/', { file: path.resolve(SERVER_DIR, '../../web/app/index.html'), type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: path.resolve(SERVER_DIR, '../../web/app/index.html'), type: 'text/html; charset=utf-8' }],
  ['/styles.css', { file: path.resolve(SERVER_DIR, '../../web/app/styles.css'), type: 'text/css; charset=utf-8' }],
  ['/app.js', { file: path.resolve(SERVER_DIR, '../../web/app/app.js'), type: 'text/javascript; charset=utf-8' }],
  ['/tool-transcript.js', { file: path.resolve(SERVER_DIR, '../../web/app/tool-transcript.js'), type: 'text/javascript; charset=utf-8' }],
  ['/activity-loaders.js', { file: path.resolve(SERVER_DIR, '../../web/app/activity-loaders.js'), type: 'text/javascript; charset=utf-8' }],
  ['/interaction-state.js', { file: path.resolve(SERVER_DIR, '../../web/app/interaction-state.js'), type: 'text/javascript; charset=utf-8' }],
  ['/session-panels.js', { file: path.resolve(SERVER_DIR, '../../web/app/session-panels.js'), type: 'text/javascript; charset=utf-8' }],
  ['/tool-diffs.js', { file: path.resolve(SERVER_DIR, '../../web/app/tool-diffs.js'), type: 'text/javascript; charset=utf-8' }],
  ['/live-render-scheduler.js', { file: path.resolve(SERVER_DIR, '../../web/app/live-render-scheduler.js'), type: 'text/javascript; charset=utf-8' }],
  ['/web-assets/client/client.js', { file: path.resolve(SERVER_DIR, '../client/client.js'), type: 'text/javascript; charset=utf-8' }],
  ['/web-assets/protocol/api.js', { file: path.resolve(SERVER_DIR, '../protocol/api.js'), type: 'text/javascript; charset=utf-8' }],
])

function json(res: ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data)
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Content-Length', Buffer.byteLength(body))
  res.end(body)
}

type ServerAuthContext = {
  authType: 'local' | 'legacy-token' | 'device'
  deviceId: string
  clientId: string
  scopes: readonly string[]
  bearerToken?: string
  device?: SafeDeviceRecord
}

export type StartServerOptions = {
  host: string
  port: number
  token?: string
  allowRemote?: boolean
  requirePairing?: boolean
  tlsCertFile?: string
  tlsKeyFile?: string
  publicOrigin?: string
  authStorePath?: string
  pairingTtlMs?: number
  deviceTokenTtlMs?: number
}

export type TermAgentHttpServer = Server & {
  termagent: {
    authMode: 'local' | 'legacy-token' | 'device-pairing'
    remote: boolean
    publicOrigin?: string
    pairingCode?: string
    pairingExpiresAt?: number
    shutdown?: () => Promise<void>
  }
}

const FULL_SCOPES = ['workspace:read', 'workspace:write', 'interaction:resolve', 'task:control', 'device:revoke:self', 'provider:read', 'provider:manage'] as const

function safeHostHeader(value: string | undefined): string | undefined {
  if (!value || value.length > 255 || /[\s\/@\\,]/.test(value)) return undefined
  try {
    const url = new URL(`http://${value}`)
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return undefined
    return url.host.toLowerCase()
  } catch {
    return undefined
  }
}

function clientAddress(req: IncomingMessage): string {
  return String(req.socket.remoteAddress || 'unknown').slice(0, 96)
}

export function validateServerOptions(opts: StartServerOptions) {
  const remote = !isLoopbackBind(opts.host)
  const pairingEnabled = Boolean(opts.requirePairing || opts.allowRemote || remote)
  if (remote && !opts.allowRemote) throw new Error('Refusing a non-loopback bind. Pass --allow-remote and configure authenticated HTTPS pairing.')
  if (remote && !pairingEnabled) throw new Error('Remote access requires device pairing authentication.')
  if (remote && (!opts.tlsCertFile || !opts.tlsKeyFile)) {
    throw new Error('Remote binds require TLS certificate and key files. For TLS termination by a reverse proxy, bind to loopback and configure --require-pairing --public-origin.')
  }
  if (Boolean(opts.tlsCertFile) !== Boolean(opts.tlsKeyFile)) throw new Error('Both TLS certificate and TLS key files must be configured together.')
  if (remote && opts.token) throw new Error('Static shared tokens are disabled for direct remote binds. Use one-time device pairing.')
  if (pairingEnabled && opts.token) throw new Error('Static shared tokens cannot be combined with device pairing; remove --token or disable --require-pairing.')
  if (opts.publicOrigin && !pairingEnabled) throw new Error('--public-origin requires --require-pairing.')
  if (opts.publicOrigin) parsePublicOrigin(opts.publicOrigin)
  if (remote && !opts.publicOrigin) throw new Error('Direct remote access requires an explicit --public-origin HTTPS origin.')
  return { remote, pairingEnabled }
}

function requestOriginAllowed(req: IncomingMessage, host: string, publicOrigin?: URL): boolean {
  const origin = req.headers.origin
  if (origin === undefined) return true
  if (origin === 'null' || origin.length > 512) return false
  try {
    const parsed = new URL(origin)
    if (parsed.origin !== origin) return false
    const expected = publicOrigin?.origin || `${req.socket.encrypted ? 'https' : 'http'}://${host}`
    return parsed.origin === expected
  } catch {
    return false
  }
}

function browserRequestIsSameOrigin(req: IncomingMessage, method: string): boolean {
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase()
  const isMutation = !['GET', 'HEAD', 'OPTIONS'].includes(method)
  if (site && site !== 'same-origin' && !(site === 'none' && !isMutation)) return false
  // Do not require Origin solely because Sec-Fetch-Mode exists: Node's native
  // fetch sends `sec-fetch-mode: cors` without Origin. Browser cross-site
  // mutations are still rejected by Fetch Metadata, exact Origin when present,
  // JSON-only bodies, and the absence of an OPTIONS/CORS grant.
  return true
}

function hasScope(auth: ServerAuthContext, scope: string): boolean {
  return auth.scopes.includes('*') || auth.scopes.includes(scope)
}

function requireScope(auth: ServerAuthContext, scope: string): boolean {
  return hasScope(auth, scope)
}

type CachedWebAsset = { body: Uint8Array; etag: string; mtimeMs: number; size: number }
const WEB_ASSET_CACHE = new Map<string, CachedWebAsset>()

async function serveWebAsset(pathname: string, req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const asset = WEB_ASSETS.get(pathname)
  if (!asset) return false
  try {
    const info = await stat(asset.file)
    let cached = WEB_ASSET_CACHE.get(asset.file)
    if (!cached || cached.mtimeMs !== info.mtimeMs || cached.size !== info.size) {
      const body = await readFile(asset.file)
      const etag = `"${crypto.createHash('sha1').update(body).digest('hex').slice(0, 16)}"`
      cached = { body, etag, mtimeMs: info.mtimeMs, size: info.size }
      WEB_ASSET_CACHE.set(asset.file, cached)
    }
    res.setHeader('ETag', cached.etag)
    res.setHeader('Cache-Control', 'no-cache')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'")
    if (req.headers['if-none-match'] === cached.etag) {
      res.statusCode = 304
      res.end()
      return true
    }
    res.statusCode = 200
    res.setHeader('Content-Type', asset.type)
    res.setHeader('Content-Length', cached.body.byteLength)
    res.end(cached.body)
    return true
  } catch {
    json(res, 500, { error: 'Web View asset is missing from this installation' })
    return true
  }
}

function sseHeaders(res: ServerResponse) {
  res.statusCode = 200
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders?.()
}

function sse(res: ServerResponse, event: string, data: unknown) {
  if (res.writableEnded || res.destroyed) return
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

/** @internal Write one SSE frame and respect Node's writable backpressure signal. */
export function writeSse(
  res: ServerResponse,
  event: string,
  data: unknown,
  drainTimeoutMs = SSE_WRITE_DRAIN_TIMEOUT_MS,
): Promise<boolean> {
  if (res.writableEnded || res.destroyed) return Promise.resolve(false)
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  if (res.write(frame)) return Promise.resolve(true)
  return new Promise(resolve => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = () => {
      if (timer) clearTimeout(timer)
      res.off('drain', onDrain)
      res.off('close', onClose)
      res.off('error', onClose)
    }
    const finish = (drained: boolean) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(drained && !res.writableEnded && !res.destroyed)
    }
    const onDrain = () => finish(true)
    const onClose = () => finish(false)
    const onTimeout = () => {
      // A peer that never drains must not pin this request handler forever.
      // Closing this response is safe: the next client connection resumes from
      // its last durable cursor and reconciles the canonical snapshot.
      finish(false)
      if (!res.destroyed && !res.writableEnded) res.destroy()
    }
    res.once('drain', onDrain)
    res.once('close', onClose)
    res.once('error', onClose)
    if (Number.isFinite(drainTimeoutMs) && drainTimeoutMs > 0) {
      timer = setTimeout(onTimeout, drainTimeoutMs)
    }
    if (res.destroyed || res.writableEnded) onClose()
  })
}

async function readBody(req: IncomingMessage, maxBytes = JSON_BODY_LIMIT): Promise<Record<string, unknown>> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk as Uint8Array)
    size += buffer.length
    if (size > maxBytes) throw new Error(`Request body exceeds ${Math.floor(maxBytes / (1024 * 1024))} MiB`)
    chunks.push(buffer)
  }
  if (!chunks.length) return {}
  const raw = Buffer.concat(chunks).toString('utf8')
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { throw new Error('Invalid JSON body') }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('JSON body must be an object')
  return parsed as Record<string, unknown>
}

function randomId(prefix: string) {
  return `${prefix}_${crypto.randomBytes(10).toString('hex')}`
}

function errorStatus(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  if (/^Session is busy:|^Provider command authentication is already running/.test(message)) return 409
  if (/^Task scope conflict:|^Task .* is (already|no longer)|^Queued prompt .* (is currently|cannot|no longer)/.test(message)) return 409
  if (/^Session not found$|^Task not found$|^Knowledge record not found:|Schedule not found:|^Knowledge backup not found:|^Unknown provider credential:|^Unknown provider profile:|^Provider OAuth attempt not found|^Provider device-code attempt not found|^Provider command authentication attempt not found|^Provider model discovery profile|^Device not found or expired/.test(message)) return 404
  if (/Pairing temporarily rate limited|Provider scope approval rate limited|^Too many provider command authentication attempts/.test(message)) return 429
  if (/Invalid or expired pairing code|Invalid provider scope approval code|Provider scope approval is missing or expired/.test(message)) return 401
  if (/Device pairing limit reached|Telegram getUpdates conflict \(409\)/.test(message)) return 409
  if (/^Provider model discovery request timed out$/.test(message)) return 504
  if (/^Telegram (?:getMe|getUpdates|getWebhookInfo|deleteWebhook) (?:failed|error)/.test(message)) return 502
  if (/^Google Vertex request (?:timed out|could not reach the configured regional endpoint)|^Google Vertex response exceeded|^Provider model discovery (?:failed with HTTP \d{3}|could not reach the configured endpoint|endpoint returned a redirect, which is not allowed)|^Provider model catalog response|^Provider model discovery could not be completed/.test(message)) return 502
  if (/Request origin rejected|Insufficient device scope/.test(message)) return 403
  if (/Provider credential requires|Provider API key must|Credential label must|Credential expiry must|Credential account reference is invalid|Invalid credential audit actor|Provider credential store is malformed|Credential account belongs to a different provider identity|Credential account is expired or revoked|Provider name must|Model is required|Base URL is required|Base URL must|Base URL cannot|Model must be|Base URL must be 2,048|Authentication method .* is not supported|Authentication method .* is not implemented|API-key authentication requires|Environment authentication requires|Unknown provider descriptor|Unknown provider adapter|OAuth authentication requires|OAuth mode cannot include|Connect an OAuth account before changing|OAuth provider profile has no connected account|Device-code provider profile has no connected account|Command-auth provider profile has no connected account|Provider descriptor .* commandAuth|Command authentication requires|Command-auth mode cannot include|command-auth mode cannot include|Provider profile must be saved with command authentication|Provider profile references unknown descriptor|Command-auth provider profile has no connected account|Provider descriptor .* OAuth|Provider descriptor .* device-code|device-code authentication requires|device-code mode cannot include|Connect a device-code account|Provider descriptor .* requires an OAuth|Provider adapter .* does not support provider-native model discovery|Google Cloud project ID|Google Vertex location|Google Vertex requires a project ID|Google Vertex requires|Google Vertex .* must|Google Vertex .* invalid|Publisher model|Embedding text|outputDimensionality|taskType|sampleCount|seed must|autoTruncate|aspectRatio|personGeneration|safetySetting|addWatermark|enhancePrompt|endpointId|deployedModelId|Publisher model must belong|repeated pagination token|valid resource in the configured Vertex project|configured Vertex location|deployedModel.model|Endpoint displayName|trainingDatasetUri|validationDatasetUri|baseModel|operation must belong|IAM resource|permissions must|model ID is invalid|Image prompt|Deterministic seed|image format|image bytes|prediction count|Tuning job requires|Unknown generated|Provider model discovery requires|Provider model discovery base URL|redirect URL|authorization redirect|different sign-in|ambiguous authorization result|valid authorization code|no longer pending/.test(message)) return 400
  if (/invalid-protocol|expected-sequence-mismatch|Knowledge |Invalid knowledge |Refusing to persist durable knowledge|Refusing to import non-durable knowledge|Repository-derived facts cannot be saved|Unsupported knowledge export format|Cannot re-verify invalidated knowledge|Cannot verify know_|appears to contain a secret|expected-revision-mismatch|Request body exceeds|Invalid JSON|JSON body|Invalid durable event cursor|Invalid cron|Invalid IANA timezone|Recurring interval must be|Schedule trigger produces|Restricted script-only automation|Recursive scheduling blocked|Webhook secret must be|Telegram polling ingress is disabled|Telegram bot token is not configured|Telegram bot token is required|Invalid Telegram bot token format|Telegram credential store is disabled|Cursor .* ahead/.test(message)) return 400
  return 500
}

function sessionIdFromParts(parts: string[]) {
  return decodeURIComponent(parts[3] || '')
}

function commandEnvelope(
  req: IncomingMessage,
  sessionId: string,
  kind: CommandKind,
  payload: Record<string, unknown>,
  body: Record<string, unknown> = {},
  authenticatedClientId?: string,
): ApiCommand {
  const header = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value
  const commandId = String(body.commandId || header(req.headers['x-termagent-command-id']) || randomId('cmd'))
  const clientId = authenticatedClientId || String(body.clientId || header(req.headers['x-termagent-client-id']) || 'http')
  const expectedSequence = body.expectedSequence
  const expectedRevision = body.expectedRevision
  return validateCommandEnvelope({
    version: 1,
    commandId,
    clientId,
    sessionId,
    issuedAt: Date.now(),
    ...(Number.isSafeInteger(expectedSequence) ? { expectedSequence } : {}),
    ...(typeof expectedRevision === 'string' ? { expectedRevision } : {}),
    kind,
    payload,
  }) as ApiCommand
}

async function streamTaskEvents(runtime: Runtime, api: ReturnType<typeof createApi>, id: string, res: ServerResponse, after: number, stillAuthorized: () => Promise<boolean>) {
  // Validate the task and its workspace/session ownership before committing
  // the response to an SSE stream. The task JSONL remains the durable source.
  await api.task(id)
  sseHeaders(res)
  if (!Number.isSafeInteger(after) || after < 0) {
    await writeSse(res, 'error', { version: 1, taskId: id, code: 'invalid-cursor', message: 'Invalid task event cursor' })
    res.end()
    return
  }

  let cursor = after
  let closed = false
  let lastHeartbeatAt = Date.now()
  const cleanup = () => { closed = true }
  res.on('close', cleanup)
  res.on('error', cleanup)

  const currentEvents = await runtime.tasks.history(id)
  const currentSequence = currentEvents.at(-1)?.seq ?? 0
  if (cursor > currentSequence) {
    await writeSse(res, 'error', { version: 1, taskId: id, code: 'invalid-cursor', message: `Cursor ${cursor} is ahead of current task event sequence ${currentSequence}` })
    res.end()
    return
  }

  try {
    if (!(await writeSse(res, 'ready', { type: 'ready', version: 1, taskId: id, currentSequence, replayAfter: cursor }))) return
    if (!(await writeSse(res, 'connection', { type: 'connection', version: 1, taskId: id, state: 'connected' }))) return

    const replay = async () => {
      while (!closed) {
        const page = await api.taskEvents(id, 100, cursor)
        for (const event of page) {
          if (closed || !(await writeSse(res, 'event', event))) return
          cursor = event.seq
        }
        if (page.length < 100) return
      }
    }

    await replay()
    while (!closed) {
      // Detached agent workers do not share the server's in-process event bus.
      // Poll their append-only task log for durable wakeups and reconnect repair.
      await new Promise(resolve => setTimeout(resolve, TASK_SSE_DURABLE_POLL_MS))
      if (closed) break
      if (Date.now() - lastHeartbeatAt >= SSE_HEARTBEAT_MS) {
        if (!(await stillAuthorized())) {
          await writeSse(res, 'error', { version: 1, taskId: id, code: 'unauthorized', message: 'Device authorization expired or revoked' })
          res.end()
          break
        }
        await api.task(id)
        if (!(await writeSse(res, 'heartbeat', { type: 'heartbeat', version: 1, taskId: id, timestamp: Date.now() }))) break
        lastHeartbeatAt = Date.now()
      }
      await replay()
    }
  } catch (error) {
    if (!closed) {
      const message = error instanceof Error ? error.message : String(error)
      const code = /Task not found|Session not found/i.test(message) ? 'task-not-found' : 'server-error'
      await writeSse(res, 'error', { version: 1, taskId: id, code, message: code === 'server-error' ? 'Internal server error' : message })
      res.end()
    }
  } finally {
    cleanup()
  }
}

async function streamSessionEvents(runtime: Runtime, api: ReturnType<typeof createApi>, id: string, res: ServerResponse, after: number, stillAuthorized: () => Promise<boolean>) {
  sseHeaders(res)
  if (!Number.isSafeInteger(after) || after < 0) {
    await writeSse(res, 'error', { version: 1, sessionId: id, code: 'invalid-cursor', message: 'Invalid durable event cursor' })
    res.end()
    return
  }

  let cursor = after
  let closed = false
  let lastHeartbeatAt = Date.now()
  const subscription = runtime.events?.subscribe(id)

  const cleanup = () => {
    if (closed) return
    closed = true
    subscription?.close()
  }
  res.on('close', cleanup)
  res.on('error', cleanup)

  try {
    const current = await api.currentSequence(id)
    if (cursor > current) {
      await writeSse(res, 'error', { version: 1, sessionId: id, code: 'invalid-cursor', message: `Cursor ${cursor} is ahead of current durable sequence ${current}` })
      res.end()
      return
    }

    // `ready` establishes the durable cursor before clients consume connection metadata.
    if (!(await writeSse(res, 'ready', {
      type: 'ready', version: 1, sessionId: id, currentSequence: current, replayAfter: cursor, snapshotRequired: false,
    }))) return
    if (!(await writeSse(res, 'connection', toLiveEventEnvelope(id, api.newConnectionId(), 'runtime.connection.changed', { state: 'connected' })))) return

    const replay = async () => {
      while (!closed) {
        const page = await api.events(id, cursor)
        for (const event of page.events) {
          if (closed || !(await writeSse(res, 'event', event))) return
          cursor = event.sequence
        }
        if (!page.hasMore) return
      }
    }

    await replay()
    let lastReplayAt = Date.now()
    while (!closed) {
      // The event bus is an in-process wakeup optimization, not durable truth.
      // Polling the append-only sequence also observes writes from detached task
      // workers and other supported child processes that do not share this bus.
      await (subscription?.waitForChange(SSE_DURABLE_POLL_MS) ?? new Promise(resolve => setTimeout(resolve, SSE_DURABLE_POLL_MS)))
      if (closed) break

      // Keep all writes serialized through this loop. A timer that writes in
      // parallel with replay could interleave heartbeats with durable/live
      // frames and create another producer while the response is backpressured.
      if (Date.now() - lastHeartbeatAt >= SSE_HEARTBEAT_MS) {
        if (!(await stillAuthorized())) {
          await writeSse(res, 'error', { version: 1, sessionId: id, code: 'unauthorized', message: 'Device authorization expired or revoked' })
          res.end()
          break
        }
        const currentSequence = await api.currentSequence(id)
        if (!(await writeSse(res, 'heartbeat', { type: 'heartbeat', version: 1, sessionId: id, timestamp: Date.now(), currentSequence }))) break
        lastHeartbeatAt = Date.now()
      }

      const buffered = subscription?.drainLiveWithGap() ?? { events: [], overflowed: false }
      if (buffered.overflowed) {
        const currentSequence = await api.currentSequence(id)
        if (!(await writeSse(res, 'gap', {
          type: 'gap', version: 1, sessionId: id, reason: 'live-buffer-overflow',
          currentSequence, snapshotRequired: true,
        }))) break
      }
      for (const live of buffered.events) {
        if (!(await writeSse(res, 'live', live))) break
      }
      if (closed) break
      const durableDirty = subscription?.consumeDurableDirty() ?? true
      const now = Date.now()
      if (durableDirty) {
        await replay()
        lastReplayAt = Date.now()
      } else if (buffered.events.length === 0 || now - lastReplayAt >= SSE_DURABLE_POLL_MS) {
        const observedSequence = await api.currentSequence(id)
        if (observedSequence !== cursor) await replay()
        lastReplayAt = Date.now()
      }
    }
  } catch (error) {
    if (!closed) {
      const message = error instanceof Error ? error.message : String(error)
      const code = /Invalid session|not found/i.test(message) ? 'session-not-found' : 'server-error'
      await writeSse(res, 'error', { version: 1, sessionId: id, code, message: code === 'server-error' ? 'Internal server error' : message })
      res.end()
    }
  } finally {
    cleanup()
  }
}

export async function startServer(runtime: Runtime, opts: StartServerOptions): Promise<TermAgentHttpServer> {
  const { remote, pairingEnabled } = validateServerOptions(opts)
  const api = createApi(runtime)
  const publicOrigin = opts.publicOrigin ? parsePublicOrigin(opts.publicOrigin) : undefined
  let livePairingMetadata: TermAgentHttpServer['termagent'] | undefined
  const deviceAuth = pairingEnabled ? await DeviceAuthStore.open({
    workspaceRoot: runtime.cwd,
    storePath: opts.authStorePath,
    pairingTtlMs: opts.pairingTtlMs,
    tokenTtlMs: opts.deviceTokenTtlMs,
    onPairingCode: info => {
      if (livePairingMetadata) { livePairingMetadata.pairingCode = info.code; livePairingMetadata.pairingExpiresAt = info.expiresAt }
      console.log(`TermAgent new one-time pairing code: ${info.code} (expires in ${Math.max(1, Math.ceil((info.expiresAt - Date.now()) / 1000))}s)`)
    },
    onProviderScopeApproval: info => {
      const seconds = Math.max(1, Math.ceil((info.expiresAt - Date.now()) / 1000))
      console.log(`\nTermAgent owner approval required: grant ${info.scope} to ${JSON.stringify(info.deviceName)} (${info.deviceId}). Code: ${info.code} — expires in ${seconds}s. Enter this code only in the requesting paired device.\n`)
    },
  }) : undefined
  const limiter = new FixedWindowRateLimiter()
  let actualPort = opts.port

  const serverHandler = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const method = req.method || 'GET'
      if (publicOrigin) res.setHeader('Strict-Transport-Security', 'max-age=31536000')
      const host = safeHostHeader(req.headers.host)
      if (!host) return json(res, 400, { error: 'Invalid Host header' })
      if (publicOrigin) {
        if (host !== publicOrigin.host.toLowerCase()) return json(res, 421, { error: 'Misdirected request' })
      } else {
        const expectedHosts = new Set([
          `localhost:${actualPort}`,
          `127.0.0.1:${actualPort}`,
          `[::1]:${actualPort}`,
        ])
        if (!expectedHosts.has(host)) return json(res, 421, { error: 'Misdirected request' })
      }
      if (req.url?.startsWith('http://') || req.url?.startsWith('https://') || req.url?.startsWith('//')) {
        return json(res, 400, { error: 'Absolute request targets are not supported' })
      }
      const url = new URL(req.url || '/', `http://${host}`)
      if (!requestOriginAllowed(req, host, publicOrigin) || !browserRequestIsSameOrigin(req, method)) {
        return json(res, 403, { error: 'Request origin rejected' })
      }
      if (!limiter.allow(`requests:${clientAddress(req)}`, 900, 60_000)) {
        res.setHeader('Retry-After', '60')
        return json(res, 429, { error: 'Rate limit exceeded' })
      }
      if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type'] || '').trim())) {
          return json(res, 415, { error: 'State-changing requests must use application/json' })
        }
        if (!limiter.allow(`mutations:${clientAddress(req)}`, 120, 60_000)) {
          res.setHeader('Retry-After', '60')
          return json(res, 429, { error: 'Mutation rate limit exceeded' })
        }
      }
      if (method === 'OPTIONS') return json(res, 405, { error: 'Method not allowed' })

      const parts = url.pathname.split('/').filter(Boolean)
      // Static assets are intentionally public but Host validation above prevents DNS-rebinding access.
      if (method === 'GET' && WEB_ASSETS.has(url.pathname)) return await serveWebAsset(url.pathname, req, res)

      // Pairing is the sole unauthenticated API command. Codes are short-lived, single-use,
      // rate-limited, and exchanged for a scoped opaque device token.
      if (method === 'POST' && url.pathname === '/api/v1/pair' && deviceAuth) {
        const body = await readBody(req)
        try {
          const paired = await deviceAuth.pair(body.code, body.deviceName, clientAddress(req))
          return json(res, 201, { token: paired.token, device: paired.device, scope: paired.scope })
        } catch (error) {
          const status = errorStatus(error)
          return json(res, status, { error: status === 429 ? 'Pairing temporarily rate limited' : status === 409 ? 'Device pairing limit reached' : 'Invalid or expired pairing code' })
        }
      }

      const bearerToken = extractBearerToken(req.headers.authorization)
      let auth: ServerAuthContext | undefined
      if (deviceAuth) {
        if (bearerToken) {
          const device = await deviceAuth.authenticate(bearerToken)
          if (device) auth = { authType: 'device', deviceId: device.id, clientId: device.id, scopes: device.scopes, bearerToken, device }
        }
      } else if (opts.token) {
        if (bearerToken && constantTimeTokenEqual(bearerToken, opts.token)) {
          auth = { authType: 'legacy-token', deviceId: 'legacy-token', clientId: String(req.headers['x-termagent-client-id'] || 'http'), scopes: FULL_SCOPES }
        }
      } else {
        auth = { authType: 'local', deviceId: 'local', clientId: String(req.headers['x-termagent-client-id'] || 'local'), scopes: FULL_SCOPES }
      }
      if (!auth) {
        res.setHeader('Cache-Control', 'no-store')
        if (!req.headers['sec-fetch-mode'] || req.headers['sec-fetch-mode'] === 'navigate') res.setHeader('WWW-Authenticate', 'Bearer')
        return json(res, 401, { error: 'Unauthorized' })
      }
      const scope = method === 'GET' || method === 'HEAD' ? 'workspace:read' : 'workspace:write'
      if (!requireScope(auth, scope)) return json(res, 403, { error: 'Insufficient device scope' })

      if (method === 'GET' && url.pathname === '/api/v1/device') {
        return json(res, 200, { authType: auth.authType, ...(auth.device ? { device: auth.device } : {}) })
      }
      if (method === 'POST' && url.pathname === '/api/v1/device/revoke') {
        if (auth.authType !== 'device' || !deviceAuth || !requireScope(auth, 'device:revoke:self')) return json(res, 404, { error: 'Device management unavailable' })
        const revoked = await deviceAuth.revokeSelf(auth.deviceId)
        return json(res, 200, { revoked })
      }

      if (method === 'POST' && url.pathname === '/api/v1/device/provider-manage/request') {
        if (auth.authType !== 'device' || !deviceAuth || !requireScope(auth, 'provider:read')) return json(res, 404, { error: 'Device scope approval unavailable' })
        try {
          const result = await deviceAuth.requestProviderManageApproval(auth.deviceId)
          return json(res, 202, result)
        } catch (error) {
          const status = errorStatus(error)
          return json(res, status, { error: status === 429 ? 'Provider scope approval rate limited' : status === 404 ? 'Device not found or expired' : 'Could not request provider scope approval' })
        }
      }
      if (method === 'POST' && url.pathname === '/api/v1/device/provider-manage/approve') {
        if (auth.authType !== 'device' || !deviceAuth || !requireScope(auth, 'provider:read')) return json(res, 404, { error: 'Device scope approval unavailable' })
        const body = await readBody(req)
        if (typeof body.code !== 'string') return json(res, 400, { error: 'Approval code is required' })
        try {
          const device = await deviceAuth.approveProviderManage(auth.deviceId, body.code)
          return json(res, 200, { device })
        } catch (error) {
          const status = errorStatus(error)
          return json(res, status, { error: status === 404 ? 'Device not found or expired' : status === 429 ? 'Provider scope approval rate limited' : 'Invalid or expired provider scope approval code' })
        }
      }

      const requireDeviceCurrent = async () => {
        if (auth?.authType !== 'device' || !deviceAuth || !auth.bearerToken) return true
        const current = await deviceAuth.authenticate(auth.bearerToken)
        return Boolean(current && current.id === auth.deviceId)
      }
      if (method === 'GET' && url.pathname === '/health') return json(res, 200, api.health())
      if (method === 'GET' && url.pathname === '/api/v1/info') return json(res, 200, api.info())
      if (method === 'GET' && url.pathname === '/api/v1/status') return json(res, 200, await api.status())
      if (method === 'GET' && url.pathname === '/api/v1/commands') return json(res, 200, api.commands())
      if (method === 'GET' && url.pathname === '/api/v1/sessions') return json(res, 200, { sessions: await api.listSessions() })
      if (method === 'POST' && url.pathname === '/api/v1/sessions') {
        const body = await readBody(req)
        return json(res, 201, await api.createSession(typeof body.cwd === 'string' ? body.cwd : undefined, typeof body.model === 'string' ? body.model : undefined))
      }
      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'providers' && parts[3] === 'credentials') {
        const tail = parts.slice(4)
        const actor = auth.authType === 'device'
          ? { type: 'device' as const, id: auth.deviceId }
          : auth.authType === 'legacy-token' ? { type: 'legacy-token' as const } : { type: 'local' as const }
        if (method === 'GET') {
          if (!requireScope(auth, 'provider:read')) return json(res, 403, { error: 'Insufficient device scope' })
          if (tail.length === 0) {
            const providerId = url.searchParams.get('providerId') || undefined
            return json(res, 200, await api.providerCredentials(providerId))
          }
          if (tail.length === 1 && tail[0] === 'audit') {
            const afterRaw = url.searchParams.get('after')
            const limitRaw = url.searchParams.get('limit')
            const after = afterRaw === null ? undefined : Number(afterRaw)
            const limit = limitRaw === null ? undefined : Number(limitRaw)
            if ((after !== undefined && (!Number.isSafeInteger(after) || after < 0)) || (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 500))) {
              return json(res, 400, { error: 'Invalid credential audit cursor or limit' })
            }
            return json(res, 200, await api.providerCredentialAudit({ after, limit }))
          }
          if (tail.length === 1 && tail[0]) return json(res, 200, await api.providerCredential(decodeURIComponent(tail[0])))
        }
        if (method !== 'GET' && !requireScope(auth, 'provider:manage')) return json(res, 403, { error: 'Insufficient device scope' })
        if (method === 'POST' && tail.length === 0) {
          const body = await readBody(req)
          if (typeof body.providerId !== 'string' || typeof body.value !== 'string') return json(res, 400, { error: 'providerId and value are required' })
          if (body.label !== undefined && typeof body.label !== 'string') return json(res, 400, { error: 'label must be a string' })
          const expiresAt = body.expiresAt
          if (expiresAt !== undefined && (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt))) return json(res, 400, { error: 'expiresAt must be a safe integer timestamp' })
          const account = await api.createProviderCredential({
            providerId: body.providerId,
            value: body.value,
            ...(body.label === undefined ? {} : { label: body.label }),
            ...(expiresAt === undefined ? {} : { expiresAt }),
          }, actor)
          return json(res, 201, account)
        }
        if (tail.length === 1 && tail[0]) {
          const id = decodeURIComponent(tail[0])
          if (method === 'PATCH') {
            const body = await readBody(req)
            const updates: { label?: string; expiresAt?: number | null } = {}
            if (body.label !== undefined) {
              if (typeof body.label !== 'string') return json(res, 400, { error: 'label must be a string' })
              updates.label = body.label
            }
            if (body.expiresAt !== undefined) {
              const expiresAt = body.expiresAt
              if (expiresAt !== null && (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt))) return json(res, 400, { error: 'expiresAt must be a safe integer timestamp or null' })
              updates.expiresAt = expiresAt as number | null
            }
            return json(res, 200, await api.updateProviderCredential(id, updates, actor))
          }
        }
        if (tail.length === 2 && tail[0] && tail[1] === 'revoke' && method === 'POST') {
          return json(res, 200, await api.revokeProviderCredential(decodeURIComponent(tail[0]), actor))
        }
        if (tail.length === 1 && tail[0] && method === 'DELETE') {
          return json(res, 200, await api.removeProviderCredential(decodeURIComponent(tail[0]), actor))
        }
      }

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'providers' && parts[3] === 'oauth') {
        const tail = parts.slice(4)
        if (method === 'GET' && tail.length === 1 && tail[0]) {
          if (!requireScope(auth, 'provider:read')) return json(res, 403, { error: 'Insufficient device scope' })
          return json(res, 200, await api.providerOAuthStatus(decodeURIComponent(tail[0])))
        }
        if (method !== 'GET' && !requireScope(auth, 'provider:manage')) return json(res, 403, { error: 'Insufficient device scope' })
        const actor = auth.authType === 'device'
          ? { type: 'device' as const, id: auth.deviceId }
          : auth.authType === 'legacy-token' ? { type: 'legacy-token' as const } : { type: 'local' as const }
        if (method === 'POST' && tail.length === 0) {
          const body = await readBody(req)
          if (typeof body.profileName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(body.profileName)) {
            return json(res, 400, { error: 'A valid profileName is required' })
          }
          return json(res, 201, await api.startProviderOAuth(body.profileName))
        }
        if (method === 'POST' && tail.length === 2 && tail[0] && tail[1] === 'complete') {
          const body = await readBody(req)
          if (typeof body.redirectUrl !== 'string' || body.redirectUrl.length < 1 || body.redirectUrl.length > 8192) {
            return json(res, 400, { error: 'redirectUrl must be a complete URL no longer than 8,192 characters' })
          }
          // Never log callback URLs: they contain one-time authorization codes and state.
          return json(res, 200, await api.completeProviderOAuth(decodeURIComponent(tail[0]), body.redirectUrl, actor))
        }
        if (method === 'DELETE' && tail.length === 1 && tail[0]) {
          return json(res, 200, await api.cancelProviderOAuth(decodeURIComponent(tail[0])))
        }
      }

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'providers' && parts[3] === 'device-code') {
        const tail = parts.slice(4)
        // Status includes the short-lived user_code, so reading a device grant is a provider-management action.
        if (!requireScope(auth, 'provider:manage')) return json(res, 403, { error: 'Insufficient device scope' })
        if (method === 'GET' && tail.length === 1 && tail[0]) {
          return json(res, 200, await api.providerDeviceCodeStatus(decodeURIComponent(tail[0])))
        }
        const actor = auth.authType === 'device'
          ? { type: 'device' as const, id: auth.deviceId }
          : auth.authType === 'legacy-token' ? { type: 'legacy-token' as const } : { type: 'local' as const }
        if (method === 'POST' && tail.length === 0) {
          const body = await readBody(req)
          if (typeof body.profileName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(body.profileName)) {
            return json(res, 400, { error: 'A valid profileName is required' })
          }
          return json(res, 201, await api.startProviderDeviceCode(body.profileName, actor))
        }
        if (method === 'DELETE' && tail.length === 1 && tail[0]) {
          return json(res, 200, await api.cancelProviderDeviceCode(decodeURIComponent(tail[0])))
        }
      }

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'providers' && parts[3] === 'command-auth') {
        const tail = parts.slice(4)
        // Command auth starts a trusted local executable and exposes attempt status only to provider managers.
        if (!requireScope(auth, 'provider:manage')) return json(res, 403, { error: 'Insufficient device scope' })
        const actor = auth.authType === 'device'
          ? { type: 'device' as const, id: auth.deviceId }
          : auth.authType === 'legacy-token' ? { type: 'legacy-token' as const } : { type: 'local' as const }
        if (method === 'POST' && tail.length === 0) {
          const body = await readBody(req)
          if (typeof body.profileName !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(body.profileName)) {
            return json(res, 400, { error: 'A valid profileName is required' })
          }
          return json(res, 201, await api.startProviderCommandAuth(body.profileName, actor))
        }
        if (method === 'GET' && tail.length === 1 && tail[0]) {
          return json(res, 200, await api.providerCommandAuthStatus(decodeURIComponent(tail[0])))
        }
        if (method === 'DELETE' && tail.length === 1 && tail[0]) {
          return json(res, 200, await api.cancelProviderCommandAuth(decodeURIComponent(tail[0])))
        }
      }

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'providers' && parts[3] === 'catalog') {
        if (method !== 'GET') return json(res, 405, { error: 'Method not allowed' })
        if (!requireScope(auth, 'provider:read')) return json(res, 403, { error: 'Insufficient device scope' })
        const tail = parts.slice(4)
        if (!(tail.length === 0 || (tail.length === 2 && tail[1] === 'models'))) return json(res, 404, { error: 'Not found' })
        const providerId = tail.length === 2 ? decodeURIComponent(tail[0] || '') : undefined
        const controller = new AbortController()
        const abortRequest = () => controller.abort(new Error('Client disconnected'))
        const abortResponse = () => { if (!res.writableEnded) abortRequest() }
        req.once('aborted', abortRequest)
        res.once('close', abortResponse)
        try {
          return json(res, 200, await api.publicProviderCatalog({
            ...(typeof url.searchParams.get('q') === 'string' && url.searchParams.get('q') ? { query: url.searchParams.get('q')! } : {}),
            ...(providerId ? { providerId } : {}),
            offset: Number(url.searchParams.get('offset') || 0),
            limit: Number(url.searchParams.get('limit') || 30),
            refresh: url.searchParams.get('refresh') === '1',
            signal: controller.signal,
          }))
        } finally {
          req.off('aborted', abortRequest)
          res.off('close', abortResponse)
        }
      }

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'providers' && parts[3] === 'aws' && parts[4] === 'profiles' && method === 'GET') {
        if (!requireScope(auth, 'provider:read')) return json(res, 403, { error: 'Insufficient device scope' })
        const controller = new AbortController()
        const abortRequest = () => controller.abort(new Error('Client disconnected'))
        const abortResponse = () => { if (!res.writableEnded) abortRequest() }
        req.once('aborted', abortRequest)
        res.once('close', abortResponse)
        try { return json(res, 200, await api.awsProfiles(controller.signal)) }
        finally { req.off('aborted', abortRequest); res.off('close', abortResponse) }
      }

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'providers' && parts[3] === 'profiles') {
        const tail = parts.slice(4)
        if (method === 'GET' && tail.length === 4 && tail[0] && tail[1] === 'vertex' && tail[2] === 'images') {
          if (!requireScope(auth, 'provider:read')) return json(res, 403, { error: 'Insufficient device scope' })
          const profileName = decodeURIComponent(tail[0])
          const filename = decodeURIComponent(tail[3])
          const image = await api.googleVertexReadImage(profileName, filename)
          res.statusCode = 200
          res.setHeader('Content-Type', image.mimeType)
          res.setHeader('Content-Length', image.bytes.byteLength)
          res.setHeader('Cache-Control', 'no-store')
          res.setHeader('X-Content-Type-Options', 'nosniff')
          res.end(image.bytes)
          return
        }
        if (method === 'POST' && tail.length === 3 && tail[0] && tail[1] === 'vertex') {
          const profileName = decodeURIComponent(tail[0])
          const action = tail[2]
          const controller = new AbortController()
          const abortRequest = () => controller.abort(new Error('Client disconnected'))
          const abortResponse = () => { if (!res.writableEnded) abortRequest() }
          req.once('aborted', abortRequest)
          res.once('close', abortResponse)
          try {
            const body = await readBody(req, action === 'embeddings' ? 18 * 1024 * 1024 : JSON_BODY_LIMIT)
            if (action === 'embeddings') {
              if (!requireScope(auth, 'provider:manage')) return json(res, 403, { error: 'Insufficient device scope' })
              const allowed = new Set(['texts', 'model', 'taskType', 'outputDimensionality', 'autoTruncate', 'media'])
              if (Object.keys(body).some(key => !allowed.has(key))) return json(res, 400, { error: 'Unknown Vertex embeddings field' })
              if (!Array.isArray(body.texts) || body.texts.some(item => typeof item !== 'string')) return json(res, 400, { error: 'texts must be an array of strings' })
              if (body.model !== undefined && typeof body.model !== 'string') return json(res, 400, { error: 'model must be a string' })
              if (body.taskType !== undefined && typeof body.taskType !== 'string') return json(res, 400, { error: 'taskType must be a string' })
              if (body.outputDimensionality !== undefined && typeof body.outputDimensionality !== 'number') return json(res, 400, { error: 'outputDimensionality must be a number' })
              if (body.autoTruncate !== undefined && typeof body.autoTruncate !== 'boolean') return json(res, 400, { error: 'autoTruncate must be a boolean' })
              if (body.media !== undefined && (!Array.isArray(body.media) || body.media.some(item => !item || typeof item !== 'object' || Array.isArray(item) || typeof item.mimeType !== 'string' || typeof item.data !== 'string'))) return json(res, 400, { error: 'media must be an array of { mimeType, data } objects' })
              return json(res, 200, await api.googleVertexEmbeddings(profileName, body as any, controller.signal))
            }
            if (action === 'images') {
              if (!requireScope(auth, 'provider:manage')) return json(res, 403, { error: 'Insufficient device scope' })
              const allowed = new Set(['prompt', 'model', 'sampleCount', 'aspectRatio', 'seed', 'addWatermark', 'enhancePrompt', 'personGeneration', 'safetySetting'])
              if (Object.keys(body).some(key => !allowed.has(key))) return json(res, 400, { error: 'Unknown Vertex image-generation field' })
              if (typeof body.prompt !== 'string') return json(res, 400, { error: 'prompt must be a string' })
              if (body.model !== undefined && typeof body.model !== 'string') return json(res, 400, { error: 'model must be a string' })
              return json(res, 200, await api.googleVertexGenerateImages(profileName, body as any, controller.signal))
            }
            if (action === 'control') {
              const operation = body.operation
              if (typeof operation !== 'string') return json(res, 400, { error: 'operation is required' })
              const readOperations = new Set(['endpoints.list', 'endpoints.get', 'models.list', 'models.get', 'tuningJobs.list', 'tuningJobs.get', 'operations.get', 'modelGarden.model.get', 'modelGarden.eula.check', 'iam.getPolicy', 'iam.testPermissions'])
              if (!requireScope(auth, readOperations.has(operation) ? 'provider:read' : 'provider:manage')) return json(res, 403, { error: 'Insufficient device scope' })
              const allowedOperations = new Set(['endpoints.list', 'endpoints.get', 'endpoints.create', 'endpoints.patch', 'endpoints.delete', 'endpoints.deploy', 'endpoints.undeploy', 'endpoints.mutateDeployedModel', 'models.list', 'models.get', 'models.delete', 'tuningJobs.list', 'tuningJobs.get', 'tuningJobs.create', 'tuningJobs.cancel', 'tuningJobs.rebase', 'operations.get', 'modelGarden.model.get', 'modelGarden.eula.check', 'modelGarden.eula.accept', 'modelGarden.enable', 'iam.getPolicy', 'iam.testPermissions'])
              if (!allowedOperations.has(operation)) return json(res, 400, { error: 'Unsupported Google Vertex control-plane operation' })
              const allowed = new Set(['operation', 'resourceId', 'operationName', 'publisherModel', 'resource', 'permissions', 'pageSize', 'pageToken', 'apiVersion', 'requestedPolicyVersion', 'payload'])
              if (Object.keys(body).some(key => !allowed.has(key))) return json(res, 400, { error: 'Unknown Google Vertex control-plane field' })
              if (body.resourceId !== undefined && typeof body.resourceId !== 'string') return json(res, 400, { error: 'resourceId must be a string' })
              if (body.operationName !== undefined && typeof body.operationName !== 'string') return json(res, 400, { error: 'operationName must be a string' })
              if (body.publisherModel !== undefined && typeof body.publisherModel !== 'string') return json(res, 400, { error: 'publisherModel must be a string' })
              if (body.resource !== undefined && typeof body.resource !== 'string') return json(res, 400, { error: 'resource must be a string' })
              if (body.permissions !== undefined && (!Array.isArray(body.permissions) || body.permissions.some(item => typeof item !== 'string'))) return json(res, 400, { error: 'permissions must be an array of strings' })
              if (body.payload !== undefined && (!body.payload || typeof body.payload !== 'object' || Array.isArray(body.payload))) return json(res, 400, { error: 'payload must be an object' })
              if (body.pageSize !== undefined && (typeof body.pageSize !== 'number' || !Number.isSafeInteger(body.pageSize) || body.pageSize < 1 || body.pageSize > 1000)) return json(res, 400, { error: 'pageSize must be between 1 and 1000' })
              if (body.pageToken !== undefined && typeof body.pageToken !== 'string') return json(res, 400, { error: 'pageToken must be a string' })
              if (body.apiVersion !== undefined && !['v1', 'v1beta1'].includes(String(body.apiVersion))) return json(res, 400, { error: 'apiVersion must be v1 or v1beta1' })
              if (body.requestedPolicyVersion !== undefined && (typeof body.requestedPolicyVersion !== 'number' || !Number.isSafeInteger(body.requestedPolicyVersion) || body.requestedPolicyVersion < 1 || body.requestedPolicyVersion > 3)) return json(res, 400, { error: 'requestedPolicyVersion must be between 1 and 3' })
              return json(res, 200, await api.googleVertexControl(profileName, operation, body, controller.signal))
            }
            return json(res, 404, { error: 'Unknown Google Vertex operation' })
          } finally {
            req.off('aborted', abortRequest)
            res.off('close', abortResponse)
          }
        }
        if (method === 'GET') {
          if (!requireScope(auth, 'provider:read')) return json(res, 403, { error: 'Insufficient device scope' })
          if (tail.length === 0) return json(res, 200, await api.providerProfiles())
          if (tail.length === 2 && tail[0] && tail[1] === 'models') {
            const controller = new AbortController()
            const abortRequest = () => controller.abort(new Error('Client disconnected'))
            const abortResponse = () => { if (!res.writableEnded) abortRequest() }
            req.once('aborted', abortRequest)
            res.once('close', abortResponse)
            try {
              return json(res, 200, await api.discoverProviderModels(
                decodeURIComponent(tail[0]),
                controller.signal,
                url.searchParams.get('refresh') === '1',
              ))
            } finally {
              req.off('aborted', abortRequest)
              res.off('close', abortResponse)
            }
          }
        }
        if (method !== 'GET' && !requireScope(auth, 'provider:manage')) return json(res, 403, { error: 'Insufficient device scope' })
        const actor = auth.authType === 'device'
          ? { type: 'device' as const, id: auth.deviceId }
          : auth.authType === 'legacy-token' ? { type: 'legacy-token' as const } : { type: 'local' as const }

        if (method === 'POST' && tail.length === 0) {
          const body = await readBody(req)
          const forbidden = ['apiKey', 'extra', 'credentialRef', 'accountId']
          if (forbidden.some(key => Object.prototype.hasOwnProperty.call(body, key))) {
            return json(res, 400, { error: 'Profile writes accept metadata only. Create or select a credential account separately.' })
          }
          const allowed = new Set(['name', 'provider', 'model', 'baseUrl', 'apiKeyEnv', 'authMethod', 'descriptorId', 'adapterId', 'providerId', 'vendorId', 'gatewayId', 'awsProfile', 'vertexProject', 'vertexLocation', 'existingName', 'headers'])
          if (Object.keys(body).some(key => !allowed.has(key))) return json(res, 400, { error: 'Unknown provider profile field' })
          for (const key of ['name', 'provider', 'model', 'baseUrl']) {
            if (typeof body[key] !== 'string' || !(body[key] as string).trim()) return json(res, 400, { error: `${key} is required` })
          }
          for (const key of ['apiKeyEnv', 'authMethod', 'descriptorId', 'adapterId', 'providerId', 'vendorId', 'gatewayId', 'existingName']) {
            if (body[key] !== undefined && typeof body[key] !== 'string') return json(res, 400, { error: `${key} must be a string` })
          }
          if (body.awsProfile !== undefined && body.awsProfile !== null && typeof body.awsProfile !== 'string') return json(res, 400, { error: 'awsProfile must be a string or null' })
          if (body.vertexProject !== undefined && body.vertexProject !== null && typeof body.vertexProject !== 'string') return json(res, 400, { error: 'vertexProject must be a string or null' })
          if (body.vertexLocation !== undefined && body.vertexLocation !== null && typeof body.vertexLocation !== 'string') return json(res, 400, { error: 'vertexLocation must be a string or null' })
          let headers: Record<string, string> | undefined
          if (body.headers !== undefined) {
            if (!body.headers || typeof body.headers !== 'object' || Array.isArray(body.headers)) return json(res, 400, { error: 'headers must be an object of string values' })
            headers = {}
            for (const [k, v] of Object.entries(body.headers as Record<string, unknown>)) {
              if (typeof v !== 'string') return json(res, 400, { error: `header ${k} must be a string` })
              headers[k] = v
            }
          }
          const draft = {
            name: body.name as string,
            provider: body.provider as string,
            model: body.model as string,
            baseUrl: body.baseUrl as string,
            ...(typeof body.apiKeyEnv === 'string' ? { apiKeyEnv: body.apiKeyEnv } : {}),
            ...(typeof body.authMethod === 'string' ? { authMethod: body.authMethod as any } : {}),
            ...(typeof body.descriptorId === 'string' ? { descriptorId: body.descriptorId } : {}),
            ...(typeof body.adapterId === 'string' ? { adapterId: body.adapterId } : {}),
            ...(typeof body.providerId === 'string' ? { providerId: body.providerId } : {}),
            ...(typeof body.vendorId === 'string' ? { vendorId: body.vendorId } : {}),
            ...(typeof body.gatewayId === 'string' ? { gatewayId: body.gatewayId } : {}),
            ...(body.awsProfile === null ? { awsProfile: null } : typeof body.awsProfile === 'string' ? { awsProfile: body.awsProfile } : {}),
            ...(body.vertexProject === null ? { vertexProject: null } : typeof body.vertexProject === 'string' ? { vertexProject: body.vertexProject } : {}),
            ...(body.vertexLocation === null ? { vertexLocation: null } : typeof body.vertexLocation === 'string' ? { vertexLocation: body.vertexLocation } : {}),
            ...(headers ? { headers } : {}),
          }
          const result = await api.saveProviderProfile(draft, typeof body.existingName === 'string' ? body.existingName : undefined)
          return json(res, 200, result)
        }

        if (tail.length === 1 && tail[0] && method === 'DELETE') {
          return json(res, 200, await api.removeProviderProfile(decodeURIComponent(tail[0])))
        }
        if (tail.length === 2 && tail[0] && tail[1] === 'activate' && method === 'POST') {
          return json(res, 200, await api.activateProviderProfile(decodeURIComponent(tail[0]), actor))
        }
        if (tail.length === 4 && tail[0] && tail[1] === 'credentials' && tail[2] && tail[3] === 'attach' && method === 'POST') {
          return json(res, 200, await api.attachProviderCredential(decodeURIComponent(tail[0]), decodeURIComponent(tail[2]), actor))
        }
      }

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'mcp') {
        if (parts.length === 5 && parts[3] === 'resources' && parts[4] === 'subscriptions' && method === 'GET') {
          if (!requireScope(auth, 'provider:read')) return json(res, 403, { error: 'Insufficient device scope' })
          return json(res, 200, await api.mcpResourceSubscriptions())
        }
        if (parts.length === 5 && parts[3] === 'resources' && parts[4] === 'updates' && method === 'GET') {
          if (!requireScope(auth, 'provider:read')) return json(res, 403, { error: 'Insufficient device scope' })
          const rawAfter = url.searchParams.get('after')
          const rawLimit = url.searchParams.get('limit')
          const after = rawAfter === null ? 0 : Number(rawAfter)
          const limit = rawLimit === null ? 100 : Number(rawLimit)
          if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 256) {
            return json(res, 400, { error: 'MCP resource update cursor or limit is invalid' })
          }
          return json(res, 200, await api.mcpResourceUpdates(after, limit))
        }
        if (parts.length === 4 && parts[3] === 'prompts' && method === 'GET') {
          if (!requireScope(auth, 'provider:read')) return json(res, 403, { error: 'Insufficient device scope' })
          return json(res, 200, await api.mcpPromptCommands())
        }
        if (parts.length === 5 && parts[3] === 'prompts' && parts[4] === 'get' && method === 'POST') {
          if (!requireScope(auth, 'provider:read')) return json(res, 403, { error: 'Insufficient device scope' })
          try {
            const body = await readBody(req)
            if (typeof body.server !== 'string' || !body.server || typeof body.promptName !== 'string' || !body.promptName || !body.arguments || typeof body.arguments !== 'object' || Array.isArray(body.arguments)) return json(res, 400, { error: 'MCP server, prompt name and string arguments are required' })
            const args = body.arguments as Record<string, unknown>
            if (Object.keys(args).length > 128 || Object.entries(args).some(([key, value]) => !key || key.length > 256 || typeof value !== 'string' || value.length > 8_192)) return json(res, 400, { error: 'MCP prompt arguments exceed their size limits' })
            return json(res, 200, await api.getMCPPrompt(body.server, body.promptName, args as Record<string, string>))
          } catch (error) {
            return json(res, errorStatus(error), { error: (error as Error).message || 'MCP prompt execution failed' })
          }
        }
        if (method === 'GET' && parts.length === 3) {
          if (!requireScope(auth, 'provider:read')) return json(res, 403, { error: 'Insufficient device scope' })
          return json(res, 200, await api.mcpServers())
        }
        if (method !== 'GET' && !requireScope(auth, 'provider:manage')) return json(res, 403, { error: 'Insufficient device scope' })
        try {
          if (parts.length === 6 && parts[3] && parts[4] === 'resources' && (parts[5] === 'subscribe' || parts[5] === 'unsubscribe') && method === 'POST') {
            const body = await readBody(req)
            const uri = body.uri
            if (typeof uri !== 'string' || !uri.trim() || uri.length > 4_096 || /[\u0000-\u0020\u007f]/.test(uri)) {
              return json(res, 400, { error: 'A valid MCP resource URI (maximum 4096 characters) is required' })
            }
            const server = decodeURIComponent(parts[3])
            const result = parts[5] === 'subscribe'
              ? await api.subscribeMCPResource(server, uri)
              : await api.unsubscribeMCPResource(server, uri)
            return json(res, 200, result)
          }
          if (method === 'POST' && parts.length === 3) {
            const body = await readBody(req)
            if (typeof body.name !== 'string' || !body.config || typeof body.config !== 'object' || Array.isArray(body.config)) return json(res, 400, { error: 'MCP server name and configuration are required' })
            return json(res, 201, await api.addMCPServer(body.name, body.config as any))
          }
          if (parts.length === 4 && parts[3]) {
            const name = decodeURIComponent(parts[3])
            if (method === 'DELETE') return json(res, 200, await api.removeMCPServer(name))
            if (method === 'POST') return json(res, 200, await api.connectMCPServer(name))
          }
          if (parts.length === 5 && parts[3] && parts[4] === 'oauth' && method === 'POST') {
            const name = decodeURIComponent(parts[3])
            return json(res, 201, await api.startMCPOAuth(name))
          }
          if (parts.length === 6 && parts[3] && parts[4] === 'oauth' && parts[5]) {
            const name = decodeURIComponent(parts[3])
            const attemptId = decodeURIComponent(parts[5])
            if (method === 'GET') {
              if (!requireScope(auth, 'provider:read')) return json(res, 403, { error: 'Insufficient device scope' })
              return json(res, 200, await api.mcpOAuthStatus(name, attemptId))
            }
            if (method === 'DELETE') return json(res, 200, await api.cancelMCPOAuth(name, attemptId))
          }
          if (parts.length === 7 && parts[3] && parts[4] === 'oauth' && parts[5] && parts[6] === 'complete' && method === 'POST') {
            const body = await readBody(req)
            if (typeof body.redirectUrl !== 'string' || !body.redirectUrl.trim() || body.redirectUrl.length > 10_000) {
              return json(res, 400, { error: 'A valid complete OAuth redirect URL is required' })
            }
            return json(res, 200, await api.completeMCPOAuth(decodeURIComponent(parts[3]), decodeURIComponent(parts[5]), body.redirectUrl))
          }
          if (parts.length === 5 && parts[3] && method === 'POST') {
            const name = decodeURIComponent(parts[3])
            if (parts[4] === 'connect') return json(res, 200, await api.connectMCPServer(name))
            if (parts[4] === 'disconnect') return json(res, 200, await api.disconnectMCPServer(name))
            if (parts[4] === 'reconnect') return json(res, 200, await api.reconnectMCPServer(name))
          }
          return json(res, 404, { error: 'MCP route not found' })
        } catch (error) {
          const status = error instanceof Error && /already exists|invalid|requires|unsupported|cannot be|must /i.test(error.message) ? 400 : errorStatus(error)
          return json(res, status, { error: (error as Error).message || 'MCP operation failed' })
        }
      }

      if (method === 'GET' && url.pathname === '/api/v1/tools') return json(res, 200, await api.tools())
      if (method === 'GET' && url.pathname === '/api/v1/models') return json(res, 200, await api.models())
      if (method === 'GET' && url.pathname === '/api/v1/agents') return json(res, 200, await api.agents())
      if (method === 'GET' && url.pathname === '/api/v1/skills') return json(res, 200, await api.skills())
      if (method === 'GET' && url.pathname === '/api/v1/skills/discover') {
        const q = url.searchParams.get('q') || ''
        const refresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true'
        return json(res, 200, await api.discoverSkills(q, refresh))
      }
      if (method === 'POST' && url.pathname === '/api/v1/skills/install') {
        if (!requireScope(auth, 'workspace:write')) return json(res, 403, { error: 'Insufficient device scope' })
        const body = await readBody(req)
        return json(res, 201, await api.installSkill(body as any))
      }
      if (method === 'GET' && url.pathname === '/api/v1/plugins') return json(res, 200, await api.plugins())

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'health') {
        if (method === 'GET' && parts[3] === 'operational' && parts.length === 4) {
          return json(res, 200, await api.operationalHealth())
        }
        if (method === 'POST' && parts[3] === 'recover' && parts.length === 4) {
          if (!requireScope(auth, 'workspace:write')) return json(res, 403, { error: 'Insufficient device scope' })
          return json(res, 200, await api.recoverOperationalState())
        }
      }

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'notifications') {
        if (method !== 'GET' && !requireScope(auth, 'workspace:write')) {
          return json(res, 403, { error: 'Insufficient device scope' })
        }
        if (method === 'GET' && parts.length === 3) {
          return json(res, 200, await api.listNotifications({
            status: (url.searchParams.get('status') || undefined) as any,
            category: (url.searchParams.get('category') || undefined) as any,
            projectId: url.searchParams.get('projectId') || undefined,
            sessionId: url.searchParams.get('sessionId') || undefined,
          }))
        }
        if (method === 'POST' && parts.length === 3) {
          const body = await readBody(req)
          const resEnq = await api.enqueueNotification({
            dedupeKey: String(body.dedupeKey ?? ''),
            category: (body.category || 'owner.message') as any,
            importance: (body.importance || 'normal') as any,
            title: String(body.title ?? ''),
            summary: String(body.summary ?? ''),
            projectId: typeof body.projectId === 'string' ? body.projectId : undefined,
            sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
            taskId: typeof body.taskId === 'string' ? body.taskId : undefined,
            deepLink: typeof body.deepLink === 'string' ? body.deepLink : undefined,
          })
          return json(res, resEnq.action === 'enqueued' ? 201 : 200, resEnq)
        }
        if (method === 'GET' && parts[3] === 'preferences' && parts.length === 4) {
          return json(res, 200, await api.getNotificationPreferences())
        }
        if (method === 'PATCH' && parts[3] === 'preferences' && parts.length === 4) {
          const body = await readBody(req)
          return json(res, 200, await api.updateNotificationPreferences(body as any))
        }
        if (method === 'GET' && parts[3] === 'audit' && parts.length === 4) {
          const limitRaw = url.searchParams.get('limit')
          const limit = limitRaw !== null && Number.isFinite(Number(limitRaw)) ? Math.floor(Number(limitRaw)) : 100
          return json(res, 200, await api.notificationAudit(limit))
        }
        if (method === 'POST' && parts[3] === 'recover' && parts.length === 4) {
          return json(res, 200, await api.recoverOutboxClaims())
        }
      }

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'telegram') {
        const isTokenOrWebhookMutation = (parts[3] === 'token' && (method === 'POST' || method === 'DELETE'))
          || (parts[3] === 'webhook' && parts[4] === 'clear' && method === 'POST')
        if (isTokenOrWebhookMutation && !requireScope(auth, 'provider:manage')) {
          return json(res, 403, { error: 'Insufficient device scope' })
        }
        if (method !== 'GET' && !isTokenOrWebhookMutation && !requireScope(auth, 'workspace:write')) {
          return json(res, 403, { error: 'Insufficient device scope' })
        }
        if (method === 'GET' && parts[3] === 'status' && parts.length === 4) {
          return json(res, 200, await api.telegramStatus())
        }
        if (method === 'POST' && parts[3] === 'pair' && parts.length === 4) {
          return json(res, 201, await api.telegramCreatePairing())
        }
        if (method === 'POST' && parts[3] === 'revoke' && parts.length === 4) {
          return json(res, 200, await api.telegramRevoke())
        }
        if (method === 'POST' && parts[3] === 'dispatch' && parts.length === 4) {
          const body = await readBody(req).catch(() => ({} as Record<string, unknown>))
          const maxBatch = typeof body.maxBatch === 'number' ? body.maxBatch : 10
          return json(res, 200, await api.telegramDispatchPending(maxBatch))
        }
        if (method === 'POST' && parts[3] === 'poll' && parts.length === 4) {
          return json(res, 200, await api.telegramPollUpdates())
        }
        if (method === 'POST' && parts[3] === 'token' && parts.length === 4) {
          const body = await readBody(req)
          const botToken = typeof body.botToken === 'string' ? body.botToken : ''
          return json(res, 200, await api.telegramConfigureToken(botToken, {
            verify: body.verify !== false,
            clearWebhook: Boolean(body.clearWebhook),
          }))
        }
        if (method === 'DELETE' && parts[3] === 'token' && parts.length === 4) {
          return json(res, 200, await api.telegramClearToken())
        }
        if (method === 'POST' && parts[3] === 'verify' && parts.length === 4) {
          return json(res, 200, await api.telegramVerify())
        }
        if (method === 'POST' && parts[3] === 'webhook' && parts[4] === 'clear' && parts.length === 5) {
          return json(res, 200, await api.telegramClearWebhook())
        }
        if (method === 'POST' && parts[3] === 'test' && parts.length === 4) {
          const body = await readBody(req).catch(() => ({} as Record<string, unknown>))
          return json(res, 200, await api.telegramTest({
            title: typeof body.title === 'string' ? body.title : undefined,
            summary: typeof body.summary === 'string' ? body.summary : undefined,
          }))
        }
      }

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'worktrees') {
        if (method !== 'GET' && !requireScope(auth, 'workspace:write')) {
          return json(res, 403, { error: 'Insufficient device scope' })
        }
        if (method === 'GET' && parts.length === 3) {
          return json(res, 200, await api.listWorktrees())
        }
        if (method === 'POST' && parts.length === 3) {
          const body = await readBody(req).catch(() => ({} as Record<string, unknown>))
          return json(res, 201, await api.createWorktree({
            name: typeof body.name === 'string' ? body.name : undefined,
            branch: typeof body.branch === 'string' ? body.branch : undefined,
            from: typeof body.from === 'string' ? body.from : undefined,
          }))
        }
        if (method === 'POST' && parts[3] === 'remove' && parts.length === 4) {
          const body = await readBody(req)
          return json(res, 200, await api.removeWorktree({
            target: String(body.target || body.directory || ''),
            force: Boolean(body.force),
          }))
        }
        if (method === 'POST' && parts[3] === 'prune' && parts.length === 4) {
          return json(res, 200, await api.pruneWorktrees())
        }
      }

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'home-memory') {
        if (method !== 'GET' && !requireScope(auth, 'workspace:write')) {
          return json(res, 403, { error: 'Insufficient device scope' })
        }
        if (method === 'GET' && parts.length === 3) {
          return json(res, 200, await api.homeMemoryStatus())
        }
        if (method === 'GET' && parts[3] === 'list' && parts.length === 4) {
          return json(res, 200, await api.homeMemoryList(url.searchParams.get('scope') || undefined))
        }
        if (method === 'GET' && parts[3] === 'search' && parts.length === 4) {
          return json(res, 200, await api.homeMemorySearch(url.searchParams.get('q') || ''))
        }
        if (method === 'GET' && parts[3] === 'note' && parts.length === 4) {
          return json(res, 200, await api.homeMemoryRead(url.searchParams.get('path') || ''))
        }
        if (method === 'POST' && parts[3] === 'note' && parts.length === 4) {
          const body = await readBody(req)
          return json(res, 200, await api.homeMemoryWrite(String(body.path || ''), String(body.content ?? '')))
        }
        if (method === 'DELETE' && parts[3] === 'note' && parts.length === 4) {
          const body = await readBody(req).catch(() => ({} as Record<string, unknown>))
          return json(res, 200, await api.homeMemoryRemove(url.searchParams.get('path') || String(body.path || '')))
        }
        if (method === 'POST' && parts[3] === 'maintain' && parts.length === 4) {
          const body = await readBody(req).catch(() => ({} as Record<string, unknown>))
          return json(res, 200, await api.homeMemoryMaintain(Boolean(body.force)))
        }
      }

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'schedules') {
        if (method !== 'GET' && !requireScope(auth, 'workspace:write')) {
          return json(res, 403, { error: 'Insufficient device scope' })
        }
        if (method === 'GET' && parts.length === 3) {
          return json(res, 200, await api.listSchedules(url.searchParams.get('includeRemoved') === '1'))
        }
        if (method === 'POST' && parts.length === 3) {
          const body = await readBody(req)
          return json(res, 201, await api.createSchedule(body as any))
        }
        if (method === 'POST' && parts[3] === 'admit' && parts.length === 4) {
          return json(res, 200, await api.admitDueSchedules())
        }
        if (method === 'GET' && parts[3] === 'ledger' && parts.length === 4) {
          const limitRaw = url.searchParams.get('limit')
          const limit = limitRaw !== null && Number.isFinite(Number(limitRaw)) ? Math.floor(Number(limitRaw)) : 100
          return json(res, 200, await api.listAutomationLedger(limit))
        }
        if (parts.length === 4 && parts[3]) {
          const id = decodeURIComponent(parts[3])
          if (method === 'PATCH') {
            const body = await readBody(req)
            return json(res, 200, await api.editSchedule(id, body as any))
          }
          if (method === 'DELETE') {
            return json(res, 200, await api.removeSchedule(id))
          }
        }
        if (method === 'POST' && parts.length === 5 && parts[3]) {
          const id = decodeURIComponent(parts[3])
          if (parts[4] === 'pause') return json(res, 200, await api.pauseSchedule(id))
          if (parts[4] === 'resume') return json(res, 200, await api.resumeSchedule(id))
          if (parts[4] === 'trigger') return json(res, 201, await api.triggerSchedule(id))
        }
      }

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'webhooks' && method === 'POST' && parts.length === 3) {
        if (!requireScope(auth, 'workspace:write')) return json(res, 403, { error: 'Insufficient device scope' })
        const body = await readBody(req)
        return json(res, 201, await api.registerWebhook(body as any))
      }

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'knowledge') {
        if (method !== 'GET' && !requireScope(auth, 'workspace:write')) {
          return json(res, 403, { error: 'Insufficient device scope' })
        }
        if (method === 'GET' && parts.length === 3) {
          const query = url.searchParams.get('q')?.trim() || ''
          const kind = url.searchParams.get('kind')?.trim()
          const tag = url.searchParams.get('tag')?.trim()
          const includeStale = url.searchParams.get('includeStale') !== '0'
          const includeInvalidated = url.searchParams.get('includeInvalidated') === '1'
          const checkDrift = url.searchParams.get('checkDrift') === '1'
          const limitRaw = url.searchParams.get('limit')
          const limit = limitRaw !== null && Number.isFinite(Number(limitRaw)) ? Math.floor(Number(limitRaw)) : undefined
          if (query || tag || checkDrift || limit !== undefined) {
            return json(res, 200, await api.searchKnowledge({
              query,
              kinds: kind ? [kind as any] : undefined,
              tags: tag ? [tag] : undefined,
              includeStale,
              includeInvalidated,
              checkDrift,
              limit,
            }))
          }
          return json(res, 200, await api.listKnowledge({
            kinds: kind ? [kind as any] : undefined,
            includeStale,
            includeInvalidated,
          }))
        }
        if (method === 'POST' && parts.length === 3) {
          const body = await readBody(req)
          const saved = await api.saveKnowledge({
            id: typeof body.id === 'string' ? body.id : undefined,
            origin: typeof body.origin === 'string' ? body.origin as any : undefined,
            kind: body.kind as any,
            title: String(body.title ?? ''),
            content: String(body.content ?? ''),
            tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
            source: typeof body.source === 'string' ? body.source as any : 'user',
            author: typeof body.author === 'string' ? body.author : auth.deviceId || 'user',
            sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
            turnId: typeof body.turnId === 'string' ? body.turnId : undefined,
            expiresAt: typeof body.expiresAt === 'number' ? body.expiresAt : undefined,
            fileRefs: Array.isArray(body.fileRefs) ? body.fileRefs.map(String) : undefined,
          })
          return json(res, typeof body.id === 'string' && body.id ? 200 : 201, saved)
        }
        if (method === 'POST' && parts[3] === 'check' && parts.length === 4) {
          return json(res, 200, await api.checkKnowledgeInvalidations())
        }
        if (method === 'GET' && parts[3] === 'derived' && parts.length === 4) {
          return json(res, 200, await api.derivedRepoFacts())
        }
        if (method === 'GET' && parts[3] === 'export' && parts.length === 4) {
          const includeInvalidated = url.searchParams.get('includeInvalidated') === '1'
          return json(res, 200, await api.exportKnowledge({ includeInvalidated }))
        }
        if (method === 'POST' && parts[3] === 'import' && parts.length === 4) {
          const body = await readBody(req)
          const bundle = body.bundle !== undefined ? body.bundle : body
          const mode = body.mode === 'replace' ? 'replace' : 'merge'
          const dryRun = body.dryRun === true
          return json(res, 200, await api.importKnowledge(bundle, { mode, dryRun, actor: auth.deviceId || 'http' }))
        }
        if (method === 'GET' && parts[3] === 'backups' && parts.length === 4) {
          return json(res, 200, await api.listKnowledgeBackups())
        }
        if (method === 'POST' && parts[3] === 'backups' && parts[4] && parts[5] === 'rollback' && parts.length === 6) {
          return json(res, 200, await api.rollbackKnowledgeImport(decodeURIComponent(parts[4])))
        }
        if (parts[3] && !['check', 'derived', 'export', 'import', 'backups'].includes(parts[3])) {
          const recordId = decodeURIComponent(parts[3])
          if (method === 'GET' && parts.length === 4) {
            return json(res, 200, await api.getKnowledge(recordId))
          }
          if (method === 'POST' && parts[4] === 'invalidate' && parts.length === 5) {
            const body = await readBody(req)
            return json(res, 200, await api.invalidateKnowledge(recordId, {
              reason: String(body.reason || ''),
              by: typeof body.by === 'string' ? body.by : auth.deviceId || 'user',
              supersededBy: typeof body.supersededBy === 'string' ? body.supersededBy : undefined,
            }))
          }
          if (method === 'POST' && parts[4] === 'verify' && parts.length === 5) {
            const body = await readBody(req)
            return json(res, 200, await api.verifyKnowledge(recordId, {
              by: typeof body.by === 'string' ? body.by : auth.deviceId || 'user',
              refreshFileRefs: body.refreshFileRefs === true,
            }))
          }
        }
        return json(res, 404, { error: 'Knowledge route not found' })
      }
      if (method === 'GET' && url.pathname === '/api/v1/tasks') return json(res, 200, { tasks: await api.tasks() })

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'tasks' && parts[3]) {
        if (method !== 'GET' && !requireScope(auth, 'task:control')) return json(res, 403, { error: 'Insufficient device scope' })
        const taskId = decodeURIComponent(parts[3])
        if (method === 'GET' && parts.length === 4) return json(res, 200, await api.task(taskId))
        if (method === 'GET' && parts[4] === 'events' && parts[5] === 'stream') {
          const after = Number(url.searchParams.get('after') || 0)
          return await streamTaskEvents(runtime, api, taskId, res, after, requireDeviceCurrent)
        }
        if (method === 'GET' && parts[4] === 'events') {
          const rawLimit = url.searchParams.get('limit')
          const parsedLimit = rawLimit === null ? undefined : Number(rawLimit)
          const limit = parsedLimit === undefined ? undefined : Number.isFinite(parsedLimit) ? Math.floor(parsedLimit) : 100
          const rawAfter = url.searchParams.get('after')
          const after = rawAfter === null ? undefined : Number(rawAfter)
          return json(res, 200, await api.taskEvents(taskId, limit, after !== undefined && Number.isFinite(after) ? Math.floor(after) : undefined))
        }
        if (method === 'GET' && parts[4] === 'output') {
          const maxBytes = Math.max(1, Math.min(1_000_000, Number(url.searchParams.get('maxBytes') || 20_000)))
          const tail = url.searchParams.get('tail') !== '0'
          return json(res, 200, await api.taskOutput(taskId, Number.isFinite(maxBytes) ? Math.floor(maxBytes) : 20_000, tail))
        }
        if (method === 'POST' && (parts[4] === 'cancel' || parts[4] === 'resume' || parts[4] === 'send')) {
          const body = await readBody(req)
          const task = await api.task(taskId)
          if (!task?.sessionId) {
            if (parts[4] === 'cancel') return json(res, 200, await runtime.tasks.cancel(taskId))
            throw new Error(`Task ${taskId} is not attached to a session`)
          }
          const kind = parts[4] === 'cancel' ? 'task.cancel' : parts[4] === 'resume' ? 'task.resume' : 'task.send'
          const payload = parts[4] === 'cancel'
            ? { taskId }
            : { taskId, prompt: String(body.prompt || '') }
          const command = commandEnvelope(req, task.sessionId, kind, payload, body, auth.clientId)
          const result = await api.executeCommand(command)
          return json(res, 200, result)
        }
      }

      if (parts[0] === 'api' && parts[1] === 'v1' && parts[2] === 'sessions' && parts[3]) {
        const id = sessionIdFromParts(parts)
        await api.assertSession(id)
        const tail = parts.slice(4)

        if (method === 'GET' && tail.length === 0) return json(res, 200, await api.getSession(id))
        if (method === 'GET' && tail[0] === 'subagents') return json(res, 200, await api.subagents(id))
        if (method === 'GET' && tail[0] === 'history') return json(res, 200, await api.history(id))
        if (method === 'GET' && tail[0] === 'messages') {
          const rawLimit = url.searchParams.get('limit')
          const parsedLimit = rawLimit === null ? undefined : Number(rawLimit)
          const limit = parsedLimit === undefined ? undefined : Number.isFinite(parsedLimit) ? Math.floor(parsedLimit) : 100
          return json(res, 200, await api.messages(id, Number(url.searchParams.get('after') || 0), limit, url.searchParams.get('tail') === '1'))
        }
        if (method === 'GET' && tail[0] === 'events' && tail[1] === 'stream') return streamSessionEvents(runtime, api, id, res, Number(url.searchParams.get('after') || 0), requireDeviceCurrent)
        if (method === 'GET' && tail[0] === 'events') return json(res, 200, await api.events(id, Number(url.searchParams.get('after') || 0)))
        if (method === 'GET' && tail[0] === 'status') return json(res, 200, await api.statusForSession(id))
        if (method === 'GET' && tail[0] === 'diff') return json(res, 200, await api.diff(id, url.searchParams.get('staged') === '1'))
        if (method === 'GET' && tail[0] === 'context') return json(res, 200, await api.context(id))
        if (method === 'GET' && tail[0] === 'snapshot') return json(res, 200, await api.snapshot(id))
        if (method === 'GET' && tail[0] === 'permissions') return json(res, 200, await api.permissions(id))
        if (method === 'GET' && tail[0] === 'questions') return json(res, 200, await api.questions(id))
        if (method === 'GET' && tail[0] === 'todo') return json(res, 200, await api.todo(id))
        if (method === 'GET' && tail[0] === 'goal') return json(res, 200, await api.goal(id))
        if (method === 'POST' && tail[0] === 'goal') {
          const body = await readBody(req).catch(() => ({} as Record<string, unknown>))
          const action = String(body.action || 'status').trim().toLowerCase()
          if (action === 'status') return json(res, 200, await api.goal(id))
          if (!requireScope(auth, 'workspace:write')) return json(res, 403, { error: 'Insufficient device scope' })
          if (action === 'pause') return json(res, 200, await api.pauseGoal(id))
          if (action === 'clear') return json(res, 200, await api.clearGoal(id))
          return json(res, 400, { error: 'action must be status, pause, or clear' })
        }
        if (method === 'GET' && tail[0] === 'btw') return json(res, 200, await api.getSideThread(id))
        if (method === 'DELETE' && tail[0] === 'btw') {
          if (!requireScope(auth, 'workspace:write')) return json(res, 403, { error: 'Insufficient device scope' })
          return json(res, 200, await api.clearSideThread(id))
        }
        if (method === 'POST' && tail[0] === 'btw') {
          if (!requireScope(auth, 'workspace:write')) return json(res, 403, { error: 'Insufficient device scope' })
          const body = await readBody(req).catch(() => ({} as Record<string, unknown>))
          if (String(body.action || '').trim().toLowerCase() === 'clear') {
            return json(res, 200, await api.clearSideThread(id))
          }
          const question = String(body.question || '').trim()
          if (!question) return json(res, 400, { error: 'question is required' })
          return json(res, 200, await api.askSideThread(id, question))
        }
        if (method === 'GET' && tail[0] === 'queue') return json(res, 200, await api.queue(id, url.searchParams.get('active') !== '0'))
        if (method === 'GET' && tail[0] === 'checkpoints') return json(res, 200, { checkpoints: await api.checkpoints(id) })

        if (method === 'POST' && tail[0] === 'permissions' && tail[1]) {
          if (!requireScope(auth, 'interaction:resolve')) return json(res, 403, { error: 'Insufficient device scope' })
          const body = await readBody(req)
          const command = commandEnvelope(req, id, 'permission.resolve', { requestId: decodeURIComponent(tail[1]), decision: body.decision }, body, auth.clientId)
          return json(res, 200, await api.executeCommand(command))
        }
        if (method === 'POST' && tail[0] === 'questions' && tail[1]) {
          if (!requireScope(auth, 'interaction:resolve')) return json(res, 403, { error: 'Insufficient device scope' })
          const body = await readBody(req)
          const requestId = decodeURIComponent(tail[1])
          const status = body.status === 'rejected' || body.status === 'cancelled' ? body.status : 'replied'
          if (!runtime.ledger) {
            const resolution = { commandId: String(body.commandId || randomId('cmd')), clientId: auth.clientId, disposition: status, ...(status === 'replied' ? { answers: Array.isArray(body.answers) ? body.answers : [] } : {}) } as any
            return json(res, 200, await runtime.store.resolveQuestion(id, requestId, resolution))
          }
          const kind: CommandKind = status === 'rejected' ? 'question.reject' : status === 'cancelled' ? 'question.cancel' : 'question.answer'
          const payload = { requestId, ...(status === 'replied' ? { answers: body.answers } : {}) }
          return json(res, 200, await api.executeCommand(commandEnvelope(req, id, kind, payload, body, auth.clientId)))
        }

        if (method === 'POST' && tail[0] === 'queue') {
          const body = await readBody(req)
          const command = commandEnvelope(req, id, 'session.queue', { prompt: String(body.prompt || '') }, body, auth.clientId)
          return json(res, 200, await api.executeCommand(command))
        }
        if (method === 'PATCH' && tail[0] === 'queue' && tail[1]) {
          const body = await readBody(req)
          const queueId = decodeURIComponent(tail[1])
          const kind: CommandKind = body.action === 'cancel' ? 'session.queue.cancel' : body.action === 'move' ? 'session.queue.move' : 'session.queue.edit'
          const payload = kind === 'session.queue.cancel' ? { queueId } : kind === 'session.queue.move' ? { queueId, direction: Number(body.direction) < 0 ? -1 : 1 } : { queueId, prompt: String(body.prompt || '') }
          return json(res, 200, await api.executeCommand(commandEnvelope(req, id, kind, payload, body, auth.clientId)))
        }

        if (method === 'POST' && tail[0] === 'commands') {
          const body = await readBody(req)
          if (String(body.sessionId || '') !== id) return json(res, 400, { error: 'Command sessionId does not match URL session' })
          const kind = String(body.kind || '')
          if (kind.startsWith('question.') || kind === 'permission.resolve') {
            if (!requireScope(auth, 'interaction:resolve')) return json(res, 403, { error: 'Insufficient device scope' })
          }
          if (kind.startsWith('task.') && !requireScope(auth, 'task:control')) return json(res, 403, { error: 'Insufficient device scope' })
          // Paired devices always use their immutable server-issued identity.
          // Loopback/legacy shared-token mode retains client-supplied identity
          // for compatibility with existing multi-client command receipts.
          const clientId = auth.authType === 'device' ? auth.clientId : String(body.clientId || auth.clientId)
          const command = { ...body, clientId } as unknown as ApiCommand
          return json(res, 200, await api.executeCommand(command))
        }

        if (method === 'POST' && tail[0] === 'prompt') {
          const body = await readBody(req, 12 * 1024 * 1024)
          const validOrchestrations = new Set(['swarm', 'teamwork', 'review', 'init'])
          const orchestration = typeof body.orchestration === 'string' && validOrchestrations.has(body.orchestration)
            ? body.orchestration as 'swarm' | 'teamwork' | 'review' | 'init'
            : undefined
          const rawGoal = body.goal && typeof body.goal === 'object' ? body.goal as Record<string, unknown> : undefined
          const goal = rawGoal && (rawGoal.action === 'start' || rawGoal.action === 'resume')
            ? {
                action: rawGoal.action as 'start' | 'resume',
                ...(typeof rawGoal.maxRounds === 'number' && Number.isFinite(rawGoal.maxRounds) ? { maxRounds: rawGoal.maxRounds } : {}),
              }
            : undefined
          const prompt = String(body.prompt || '').trim()
          if (!prompt && goal?.action !== 'resume') return json(res, 400, { error: 'prompt is required' })
          if (body.stream === false) {
            const controller = new AbortController()
            const authPoll = auth.authType === 'device' ? setInterval(() => { void requireDeviceCurrent().then(ok => { if (!ok) controller.abort(new Error('Device authorization expired or revoked')) }).catch(() => controller.abort()) }, 5_000) : undefined
            try {
              const result = await api.prompt(id, prompt, { mode: typeof body.mode === 'string' ? body.mode : undefined, autonomous: Boolean(body.autonomous), orchestration, goal, agent: typeof body.agent === 'string' ? body.agent : undefined, skill: typeof body.skill === 'string' ? body.skill : undefined, images: Array.isArray(body.images) ? body.images as any : undefined, documents: Array.isArray(body.documents) ? body.documents as any : undefined, signal: controller.signal })
              return json(res, 200, result)
            } finally { if (authPoll) clearInterval(authPoll) }
          }

          sseHeaders(res)
          const controller = new AbortController()
          let closed = false
          const authPoll = auth.authType === 'device' ? setInterval(() => { void requireDeviceCurrent().then(ok => { if (!ok) controller.abort(new Error('Device authorization expired or revoked')) }).catch(() => controller.abort()) }, 5_000) : undefined
          const promptHeartbeat = setInterval(() => { if (!closed) sse(res, 'heartbeat', { timestamp: Date.now() }) }, SSE_HEARTBEAT_MS)
          req.on('aborted', () => { closed = true; controller.abort() })
          res.on('close', () => { closed = true; controller.abort() })
          try {
            const result = await api.prompt(id, prompt, {
              mode: typeof body.mode === 'string' ? body.mode : undefined,
              autonomous: Boolean(body.autonomous),
              orchestration,
              goal,
              agent: typeof body.agent === 'string' ? body.agent : undefined,
              skill: typeof body.skill === 'string' ? body.skill : undefined,
              images: Array.isArray(body.images) ? body.images as any : undefined,
              documents: Array.isArray(body.documents) ? body.documents as any : undefined,
              signal: controller.signal,
              onReasoning: delta => { if (!closed) sse(res, 'reasoning', { delta }) },
              onText: delta => { if (!closed) sse(res, 'text', { delta }) },
              onTool: (name, args, callId) => { if (!closed) sse(res, 'tool_start', { name, args, callId }) },
              onToolResult: (name, output, metadata) => { if (!closed) sse(res, 'tool_end', { name, output, metadata, callId: (metadata as any)?.toolLifecycle?.callId }) },
              onStatus: message => { if (!closed) sse(res, 'status', { message }) },
              onQuestionAsked: request => { if (!closed) { const value = request as any; sse(res, 'question', { ...value, id: value.requestId }) } },
            })
            if (!closed) sse(res, 'done', result)
          } catch {
            if (!closed) sse(res, 'error', { message: 'Prompt failed. Check the TermAgent server terminal for details.' })
          } finally {
            if (authPoll) clearInterval(authPoll)
            clearInterval(promptHeartbeat)
            if (!res.writableEnded) res.end()
          }
          return
        }

        if (method === 'POST' && (tail[0] === 'interrupt' || tail[0] === 'abort')) {
          const body = await readBody(req)
          if (runtime.ledger) {
            const kind: CommandKind = tail[0] === 'interrupt' ? 'session.interrupt' : 'session.abort'
            return json(res, 200, await api.executeCommand(commandEnvelope(req, id, kind, {}, body, auth.clientId)))
          }
          const interrupted = runtime.interrupt ? runtime.interrupt(id) : false
          return json(res, interrupted ? 202 : 409, { sessionId: id, interrupted })
        }
        if (method === 'POST' && tail[0] === 'compact') {
          const body = await readBody(req)
          if (runtime.ledger) return json(res, 200, await api.executeCommand(commandEnvelope(req, id, 'session.compact', {}, body, auth.clientId)))
          if (runtime.compactSession) return json(res, 200, await runtime.compactSession(id))
          return json(res, 500, { error: 'Compact service unavailable' })
        }
        if (method === 'POST' && tail[0] === 'undo') {
          const body = await readBody(req)
          if (runtime.ledger) return json(res, 200, await api.executeCommand(commandEnvelope(req, id, 'session.undo', {}, body, auth.clientId)))
          const result = await runtime.store.undo(id, runtime.cwd)
          return json(res, 200, { turn: result.turn, messages: result.messages })
        }
        if (method === 'POST' && tail[0] === 'redo') {
          const body = await readBody(req)
          if (runtime.ledger) return json(res, 200, await api.executeCommand(commandEnvelope(req, id, 'session.redo', {}, body, auth.clientId)))
          const result = await runtime.store.redo(id, runtime.cwd)
          return json(res, 200, { turn: result.turn, messages: result.messages })
        }
        if (method === 'POST' && tail[0] === 'fork') {
          const body = await readBody(req)
          if (runtime.ledger) return json(res, 201, await api.executeCommand(commandEnvelope(req, id, 'session.fork', { ...(body.at === undefined ? {} : { at: Number(body.at) }) }, body, auth.clientId)))
          return json(res, 201, await runtime.store.fork(id, Number.isFinite(Number(body.at)) ? Number(body.at) : undefined))
        }
        if (method === 'POST' && tail[0] === 'checkpoints' && tail[1] && tail[2] === 'restore') return json(res, 200, await api.restoreCheckpoint(id, decodeURIComponent(tail[1])))
        if (method === 'POST' && tail[0] === 'checkpoints' && tail[1] && tail[2] === 'branch') {
          const body = await readBody(req)
          return json(res, 201, await api.branchCheckpoint(id, decodeURIComponent(tail[1]), Boolean(body.restoreWorkspace)))
        }
        if (method === 'POST' && (tail[0] === 'checkpoints' || tail[0] === 'checkpoint') && !tail[1]) {
          return json(res, 201, await api.checkpoint(id, String((await readBody(req)).label || 'api')))
        }
        if (method === 'POST' && tail[0] === 'resume') {
          const body = await readBody(req)
          // Legacy alias: route the operation through the durable task service when a task is supplied.
          if (!requireScope(auth, 'task:control')) return json(res, 403, { error: 'Insufficient device scope' })
          const taskId = String(body.taskId || '')
          if (!taskId) return json(res, 400, { error: 'taskId is required' })
          const task = await api.task(taskId)
          if (!task?.sessionId || task.sessionId !== id) return json(res, 409, { error: 'Task does not belong to this session' })
          return json(res, 200, await api.executeCommand(commandEnvelope(req, id, 'task.resume', { taskId, prompt: String(body.prompt || '') }, body, auth.clientId)))
        }
      }

      return json(res, 404, { error: 'Not found' })
    } catch (error) {
      const status = error instanceof URIError ? 400 : errorStatus(error)
      return json(res, status, { error: (status < 500 || status === 502 || status === 504) ? (error instanceof Error ? error.message : String(error)) : 'Internal server error' })
    }
  }

  let server: Server
  if (opts.tlsCertFile && opts.tlsKeyFile) {
    const [cert, key, keyInfo] = await Promise.all([
      readFile(opts.tlsCertFile),
      readFile(opts.tlsKeyFile),
      stat(opts.tlsKeyFile),
    ])
    if ((keyInfo.mode & 0o077) !== 0) throw new Error('TLS private key permissions are too broad; restrict the key file to its owner (chmod 600).')
    server = https.createServer({ cert, key }, serverHandler)
  } else {
    server = http.createServer(serverHandler)
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(opts.port, opts.host, resolve)
  })
  const address = server.address()
  actualPort = typeof address === 'object' && address ? address.port : opts.port
  const pairing = deviceAuth?.pairingInfo()
  const result = server as TermAgentHttpServer
  result.termagent = {
    authMode: deviceAuth ? 'device-pairing' : opts.token ? 'legacy-token' : 'local',
    remote: remote || Boolean(publicOrigin),
    ...(publicOrigin ? { publicOrigin: publicOrigin.origin } : {}),
    ...(pairing ? { pairingCode: pairing.code, pairingExpiresAt: pairing.expiresAt } : {}),
  }
  livePairingMetadata = result.termagent
  if (deviceAuth) {
    const pairingRefresh = setInterval(() => {
      const current = deviceAuth.pairingInfo()
      result.termagent.pairingCode = current.code
      result.termagent.pairingExpiresAt = current.expiresAt
    }, 30_000)
    ;(pairingRefresh as any).unref?.()
    result.once('close', () => clearInterval(pairingRefresh))
  }
  return result
}
