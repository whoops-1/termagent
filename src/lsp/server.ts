import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { terminateProcessGroup } from '../util/child-process.js'
import { LspJsonRpcTransport, type JsonRpcRecord, type JsonRpcTransportOptions } from './json-rpc.js'

export type LspServerState = 'stopped' | 'starting' | 'running' | 'stopping' | 'failed'

export interface LspServerConfig {
  id: string
  command: string
  args?: string[]
  cwd: string
  env?: Record<string, string>
  initializationOptions?: unknown
  startupTimeoutMs?: number
  requestTimeoutMs?: number
  shutdownTimeoutMs?: number
  maxMessageBytes?: number
  maxRestarts?: number
  restartOnCrash?: boolean
  restartDelayMs?: number
  extensions: Record<string, string>
}

export interface LspServerCapabilities extends JsonRpcRecord {
  positionEncoding?: string
}

export interface LspServerSnapshot {
  id: string
  state: LspServerState
  generation: number
  restartCount: number
  pid?: number
  startedAt?: number
  serverInfo?: { name?: string; version?: string }
  capabilities?: LspServerCapabilities
  lastError?: string
  stderr: string[]
}

export interface LspServerOptions {
  spawnProcess?: typeof spawn
  onState?: (snapshot: LspServerSnapshot) => void
  onStderr?: (serverId: string, line: string) => void
  onProcessStarted?: (record: LspServerProcessRecord) => Promise<void>
  onProcessStopped?: (record: LspServerProcessRecord) => Promise<void>
  transport?: Partial<Pick<JsonRpcTransportOptions, 'writeTimeoutMs' | 'maxHeaderBytes'>>
}

/** Durable process identity metadata; never contains a ChildProcess or transport. */
export interface LspServerProcessRecord {
  id: string
  pid: number
  cwd: string
  startedAt: number
}

export interface LspRequestOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

export type LspNotificationHandler = (params: unknown) => void
export type LspServerRequestHandler = (params: unknown) => unknown | Promise<unknown>

const DEFAULT_STARTUP_TIMEOUT_MS = 30_000
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 2_000
const MAX_STDERR_LINES = 80
const MAX_STDERR_BYTES = 24 * 1024
const MAX_STDERR_LINE_CHARS = 2_000
const MAX_SERVER_CAPABILITIES_BYTES = 256 * 1024

const SENSITIVE_SUBPROCESS_ENV = /(?:^|_)(?:API_KEY|ACCESS_KEY|ACCESS_TOKEN|AUTH_TOKEN|AUTHORIZATION|BEARER_TOKEN|CLIENT_CERTIFICATE|CLIENT_SECRET|CREDENTIALS?|CUSTOM_HEADERS|OAUTH_TOKEN|OTLP_HEADERS|PASSWORD|PRIVATE_KEY|REFRESH_TOKEN|SECRET|SESSION_TOKEN|SIGNING_KEY|TOKEN)(?:_|$)/i

function lspSubprocessEnvironment(overrides: Record<string, string> = {}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env }
  for (const key of Object.keys(env)) {
    if (SENSITIVE_SUBPROCESS_ENV.test(key) || key === 'GOOGLE_APPLICATION_CREDENTIALS') delete env[key]
  }
  // Secrets required by a particular language server must be deliberately
  // scoped to that server instead of inheriting every credential in TermAgent.
  return { ...env, ...overrides }
}

function isRecord(value: unknown): value is JsonRpcRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cloneJsonValue(value: unknown, label: string): unknown {
  let serialized: string | undefined
  try { serialized = JSON.stringify(value) }
  catch { throw new Error(`${label} must be JSON-serializable`) }
  if (serialized === undefined) throw new Error(`${label} must be JSON-serializable`)
  if (Buffer.byteLength(serialized, 'utf8') > MAX_SERVER_CAPABILITIES_BYTES) throw new Error(`${label} exceeded ${MAX_SERVER_CAPABILITIES_BYTES} bytes`)
  return JSON.parse(serialized)
}

function cloneServerCapabilities(value: JsonRpcRecord): LspServerCapabilities {
  const serialized = JSON.stringify(value)
  if (Buffer.byteLength(serialized, 'utf8') > MAX_SERVER_CAPABILITIES_BYTES) {
    throw new Error(`LSP server capabilities exceeded ${MAX_SERVER_CAPABILITIES_BYTES} bytes`)
  }
  return JSON.parse(serialized) as LspServerCapabilities
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

function positiveTimeout(value: unknown, fallback: number, max = 5 * 60_000): number {
  return Number.isSafeInteger(value) && Number(value) > 0 ? Math.min(max, Number(value)) : fallback
}

function cleanStderr(value: string): string {
  return value
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/(authorization\s*[:=]\s*)(?:bearer\s+)?[^\s,;]+/gi, '$1[redacted]')
    .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password)\s*[:=]\s*)[^\s,;]+/gi, '$1[redacted]')
    .trim()
}

function makeAbortError(reason?: unknown): Error {
  const error = reason instanceof Error ? reason : new Error(reason === undefined ? 'LSP operation cancelled' : String(reason))
  error.name = 'AbortError'
  return error
}

function fileUri(directory: string): string {
  return pathToFileURL(path.resolve(directory)).href
}

function serverCrash(id: string, code: number | null, signal: string | null): Error {
  const detail = code !== null ? `exit code ${code}` : `signal ${signal ?? 'unknown'}`
  return new Error(`LSP server '${id}' exited unexpectedly with ${detail}`)
}

/** Owns one LSP process and its stdio JSON-RPC lifecycle. */
export class LspServerInstance {
  readonly #config: LspServerConfig
  private readonly spawnProcess: typeof spawn
  private readonly startupTimeoutMs: number
  private readonly requestTimeoutMs: number
  private readonly shutdownTimeoutMs: number
  private readonly stderrLines: string[] = []
  private stderrBuffer = ''
  private stderrBytes = 0
  private stateValue: LspServerState = 'stopped'
  private generationValue = 0
  private restartCountValue = 0
  private startedAtValue?: number
  private lastErrorValue?: Error
  private capabilitiesValue?: LspServerCapabilities
  private serverInfoValue?: { name?: string; version?: string }
  private child?: any
  private transport?: LspJsonRpcTransport
  private startPromise?: Promise<void>
  private stopPromise?: Promise<void>
  private restartTimer?: ReturnType<typeof setTimeout>
  private startEpoch = 0
  private intentionalStop = false
  private childClose = new WeakMap<object, Promise<void>>()
  private unavailableChildren = new WeakSet<object>()
  private processRecords = new WeakMap<object, LspServerProcessRecord>()
  private processStopPromises = new WeakMap<object, Promise<void>>()
  private readonly notificationHandlers = new Map<string, Set<LspNotificationHandler>>()
  private readonly requestHandlers = new Map<string, LspServerRequestHandler>()

  constructor(config: LspServerConfig, options: LspServerOptions = {}) {
    this.#config = validateLspServerConfig(config)
    this.spawnProcess = options.spawnProcess ?? spawn
    this.onState = options.onState
    this.onStderr = options.onStderr
    this.onProcessStarted = options.onProcessStarted
    this.onProcessStopped = options.onProcessStopped
    this.transportOptions = options.transport ?? {}
    this.startupTimeoutMs = positiveTimeout(config.startupTimeoutMs, DEFAULT_STARTUP_TIMEOUT_MS)
    this.requestTimeoutMs = positiveTimeout(config.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS, 10 * 60_000)
    this.shutdownTimeoutMs = positiveTimeout(config.shutdownTimeoutMs, DEFAULT_SHUTDOWN_TIMEOUT_MS, 30_000)
  }

  private readonly onState?: LspServerOptions['onState']
  private readonly onStderr?: LspServerOptions['onStderr']
  private readonly onProcessStarted?: LspServerOptions['onProcessStarted']
  private readonly onProcessStopped?: LspServerOptions['onProcessStopped']
  private readonly transportOptions: LspServerOptions['transport']

  get id(): string { return this.#config.id }
  get state(): LspServerState { return this.stateValue }
  get generation(): number { return this.generationValue }
  get capabilities(): LspServerCapabilities | undefined { return this.capabilitiesValue ? cloneServerCapabilities(this.capabilitiesValue) : undefined }

  snapshot(): LspServerSnapshot {
    return {
      id: this.id,
      state: this.stateValue,
      generation: this.generationValue,
      restartCount: this.restartCountValue,
      ...(this.child?.pid ? { pid: this.child.pid } : {}),
      ...(this.startedAtValue === undefined ? {} : { startedAt: this.startedAtValue }),
      ...(this.serverInfoValue ? { serverInfo: { ...this.serverInfoValue } } : {}),
      ...(this.capabilitiesValue ? { capabilities: cloneServerCapabilities(this.capabilitiesValue) } : {}),
      ...(this.lastErrorValue ? { lastError: this.lastErrorValue.message } : {}),
      stderr: [...this.stderrLines],
    }
  }

  start(): Promise<void> {
    if (this.stopPromise) return this.stopPromise.catch(() => undefined).then(() => this.start())
    if (this.stateValue === 'running') return Promise.resolve()
    if (this.startPromise) return this.startPromise
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = undefined }
    this.intentionalStop = false
    const epoch = ++this.startEpoch
    const pending = this.startInternal(epoch)
    const wrapped = pending.finally(() => { if (this.startPromise === wrapped) this.startPromise = undefined })
    this.startPromise = wrapped
    return wrapped
  }

  private async startInternal(epoch: number): Promise<void> {
    // Do not overlap generations. A ChildProcess 'exit' event can arrive before
    // its stdio streams close; wait for the final 'close' event before replacing
    // the process so stale stdout/stderr handlers cannot race the new transport.
    const previousChild = this.child
    if (previousChild) {
      let closed = await this.waitForChildClose(previousChild, this.shutdownTimeoutMs)
      if (!closed) {
        await this.terminateChild(previousChild, false)
        closed = await this.waitForChildClose(previousChild, 1_500)
      }
      if (!closed) throw new Error(`LSP server '${this.id}' previous process generation did not close`)
      // A launcher may have exited while a worker still holds the process
      // group. Reap the complete group before dropping its durable identity.
      await this.terminateChild(previousChild, false)
      await this.notifyProcessStopped(previousChild)
      if (this.child === previousChild) {
        this.transport?.dispose(new Error(`LSP server '${this.id}' replacing a closed process generation`))
        this.transport = undefined
        this.child = undefined
      }
    }
    if (epoch !== this.startEpoch || this.intentionalStop) throw makeAbortError('LSP server start was cancelled')

    this.setState('starting')
    this.lastErrorValue = undefined
    this.capabilitiesValue = undefined
    this.serverInfoValue = undefined
    this.stderrBuffer = ''
    this.stderrBytes = 0
    this.stderrLines.length = 0

    let child: any
    try {
      child = this.spawnProcess(this.#config.command, [...(this.#config.args ?? [])], {
        cwd: this.#config.cwd,
        env: lspSubprocessEnvironment(this.#config.env),
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        detached: process.platform !== 'win32',
        windowsHide: true,
      })
    } catch (error) {
      throw this.startFailure(asError(error), epoch)
    }

    this.child = child
    const closed = this.watchChild(child)
    try {
      await this.waitForSpawn(child, epoch)
      if (epoch !== this.startEpoch || this.intentionalStop) throw makeAbortError('LSP server start was cancelled')
      if (!child.stdin || !child.stdout) throw new Error(`LSP server '${this.id}' did not provide writable stdin and readable stdout`)

      if (child.pid) {
        const record: LspServerProcessRecord = {
          id: this.id,
          pid: child.pid,
          cwd: this.#config.cwd,
          startedAt: Date.now(),
        }
        this.processRecords.set(child, record)
        // Persist ownership before initialize so a parent crash during startup
        // cannot leave an untracked detached server process.
        await this.onProcessStarted?.(record)
      }

      let transport!: LspJsonRpcTransport
      transport = new LspJsonRpcTransport(child.stdin, {
        maxMessageBytes: this.#config.maxMessageBytes,
        ...this.transportOptions,
        onMessage: message => this.handleInbound(message, transport),
        onFailure: error => this.handleTransportFailure(error, child, epoch),
      })
      this.transport = transport
      child.stdout.on('data', (chunk: Uint8Array) => {
        if (this.child === child && this.transport === transport) transport.feed(chunk)
      })
      child.stdout.on('error', (error: Error) => transport.fail(new Error(`LSP server '${this.id}' stdout failed: ${error.message}`)))
      child.stdin.on('error', (error: Error) => transport.fail(new Error(`LSP server '${this.id}' stdin failed: ${error.message}`)))

      const rootUri = fileUri(this.#config.cwd)
      const initialize = await transport.request('initialize', {
        processId: process.pid,
        clientInfo: { name: 'TermAgent', version: '1.19.0' },
        locale: 'en-US',
        rootUri,
        rootPath: this.#config.cwd,
        workspaceFolders: [{ uri: rootUri, name: path.basename(this.#config.cwd) || this.#config.cwd }],
        initializationOptions: this.#config.initializationOptions ?? {},
        capabilities: {
          general: { positionEncodings: ['utf-16'] },
          workspace: {
            applyEdit: false,
            configuration: false,
            workspaceFolders: { supported: true, changeNotifications: false },
          },
          textDocument: {
            synchronization: {
              dynamicRegistration: false,
              willSave: false,
              willSaveWaitUntil: false,
              didSave: true,
            },
            publishDiagnostics: {
              relatedInformation: true,
              versionSupport: true,
              tagSupport: { valueSet: [1, 2] },
              codeDescriptionSupport: true,
            },
          },
        },
        trace: 'off',
      }, { timeoutMs: this.startupTimeoutMs })

      if (epoch !== this.startEpoch || this.intentionalStop) throw makeAbortError('LSP server start was cancelled')
      if (!isRecord(initialize) || !isRecord(initialize.capabilities)) throw new Error(`LSP server '${this.id}' returned an invalid initialize result`)
      this.capabilitiesValue = cloneServerCapabilities(initialize.capabilities)
      if (isRecord(initialize.serverInfo)) {
        this.serverInfoValue = {
          ...(typeof initialize.serverInfo.name === 'string' ? { name: cleanStderr(initialize.serverInfo.name).slice(0, 256) } : {}),
          ...(typeof initialize.serverInfo.version === 'string' ? { version: cleanStderr(initialize.serverInfo.version).slice(0, 256) } : {}),
        }
      }
      await transport.notify('initialized', {})
      if (epoch !== this.startEpoch || this.intentionalStop) throw makeAbortError('LSP server start was cancelled')
      if (this.stateValue !== 'starting' || this.child !== child) throw new Error(`LSP server '${this.id}' became unavailable during initialization`)

      this.generationValue += 1
      this.startedAtValue = Date.now()
      this.setState('running')
      void closed.catch(() => undefined)
    } catch (error) {
      const failure = asError(error)
      if (this.transport && this.child === child) this.transport.dispose(failure)
      await this.terminateChild(child, true)
      await this.waitForChildClose(child, 800)
      await this.notifyProcessStopped(child).catch(() => undefined)
      if (this.child === child) {
        this.child = undefined
        this.transport = undefined
      }
      if (epoch === this.startEpoch && !this.intentionalStop) {
        this.lastErrorValue = failure
        this.setState('failed')
      } else if (this.stateValue !== 'stopping') {
        this.setState('stopped')
      }
      throw failure
    }
  }

  private startFailure(error: Error, epoch: number): Error {
    if (epoch === this.startEpoch && !this.intentionalStop) {
      this.lastErrorValue = error
      this.setState('failed')
    }
    return error
  }

  private watchChild(child: any): Promise<void> {
    let resolveClose!: () => void
    const closed = new Promise<void>(resolve => { resolveClose = resolve })
    this.childClose.set(child, closed)
    child.once('error', (error: Error) => {
      if (this.child !== child || this.intentionalStop || this.stateValue === 'stopping') return
      this.markUnavailable(new Error(`LSP server '${this.id}' process error: ${error.message}`), child)
    })
    child.once('exit', (code: number | null, signal: string | null) => {
      if (this.child !== child) return
      if (this.intentionalStop || this.stateValue === 'stopping') return
      this.markUnavailable(serverCrash(this.id, code, signal), child)
    })
    child.once('close', () => {
      resolveClose()
      this.flushStderr(child)
      if (this.child !== child) return
      if (!this.intentionalStop && this.stateValue !== 'stopping' && this.stateValue !== 'failed') {
        this.markUnavailable(new Error(`LSP server '${this.id}' closed unexpectedly`), child)
      }
      if (this.stateValue === 'failed' && this.#config.restartOnCrash && !this.intentionalStop && !this.startPromise) this.scheduleRestart()
    })
    child.stderr?.on('data', (chunk: Uint8Array) => this.captureStderr(child, Buffer.from(chunk).toString('utf8')))
    return closed
  }

  private waitForSpawn(child: any, epoch: number): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.removeListener('spawn', onSpawn)
        child.removeListener('error', onError)
        child.removeListener('exit', onExit)
        if (error) reject(error)
        else resolve()
      }
      const onSpawn = () => finish()
      const onError = (error: Error) => finish(new Error(`Unable to spawn LSP server '${this.id}': ${error.message}`))
      const onExit = (code: number | null, signal: string | null) => finish(serverCrash(this.id, code, signal))
      const timer = setTimeout(() => finish(new Error(`LSP server '${this.id}' timed out after ${this.startupTimeoutMs}ms during process startup`)), this.startupTimeoutMs)
      child.once('spawn', onSpawn)
      child.once('error', onError)
      child.once('exit', onExit)
      if (epoch !== this.startEpoch || this.intentionalStop) finish(makeAbortError('LSP server start was cancelled'))
    })
  }

  private handleTransportFailure(error: Error, child: any, epoch: number): void {
    if (this.child !== child || this.intentionalStop || this.stateValue === 'stopping' || epoch !== this.startEpoch) return
    this.markUnavailable(error, child)
  }

  private markUnavailable(error: Error, child: any): void {
    if (this.child !== child || this.intentionalStop || this.stateValue === 'stopping' || this.unavailableChildren.has(child)) return
    this.unavailableChildren.add(child)
    const starting = this.stateValue === 'starting'
    this.lastErrorValue = error
    this.setState('failed')
    if (this.transport && !this.transport.isClosed) this.transport.dispose(error)
    // Startup's catch path owns forced cleanup. Once a server was running,
    // gracefully reap its detached process group so forked launchers/workers
    // cannot outlive the failed language-server process.
    if (!starting) {
      void this.terminateChild(child, false).then(() => this.waitForChildClose(child, 1_500)).then(() => this.notifyProcessStopped(child)).catch(cleanupError => {
        this.lastErrorValue = new Error(`LSP server '${this.id}' process-group cleanup failed: ${asError(cleanupError).message}`)
      })
    }
  }

  private handleInbound(message: JsonRpcRecord, transport: LspJsonRpcTransport): void {
    if (typeof message.method !== 'string') return
    const params = message.params
    if (Object.prototype.hasOwnProperty.call(message, 'id')) {
      const handler = this.requestHandlers.get(message.method)
      void Promise.resolve().then(async () => {
        if (handler) return await handler(params)
        if (message.method === 'workspace/workspaceFolders') {
          const uri = fileUri(this.#config.cwd)
          return [{ uri, name: path.basename(this.#config.cwd) || this.#config.cwd }]
        }
        if (message.method === 'workspace/configuration') {
          const items = isRecord(params) && Array.isArray(params.items) ? params.items : []
          return items.map(() => null)
        }
        if (message.method === 'window/workDoneProgress/create' || message.method === 'client/registerCapability' || message.method === 'client/unregisterCapability') return null
        if (message.method === 'workspace/applyEdit') return { applied: false, failureReason: 'TermAgent does not apply server-initiated workspace edits' }
        if (message.method === 'window/showMessageRequest') return null
        throw Object.assign(new Error(`Unsupported server request: ${message.method}`), { code: -32601 })
      }).then(
        result => { if (typeof message.id === 'number' || typeof message.id === 'string') void transport.respond(message.id, result).catch(error => this.handleTransportFailure(asError(error), this.child, this.startEpoch)) },
        error => { if (typeof message.id === 'number' || typeof message.id === 'string') void transport.respondError(message.id, typeof error?.code === 'number' ? error.code : -32603, asError(error).message).catch(writeError => this.handleTransportFailure(asError(writeError), this.child, this.startEpoch)) },
      )
      return
    }
    const handlers = this.notificationHandlers.get(message.method)
    if (!handlers) return
    for (const handler of handlers) {
      try { handler(params) } catch {}
    }
  }

  private captureStderr(child: any, chunk: string): void {
    if (this.child !== child) return
    this.stderrBuffer += chunk
    if (this.stderrBuffer.length > 8_192) this.stderrBuffer = this.stderrBuffer.slice(-8_192)
    const lines = this.stderrBuffer.split(/\r?\n/)
    this.stderrBuffer = lines.pop() ?? ''
    for (const raw of lines) this.recordStderrLine(raw)
  }

  private flushStderr(child: any): void {
    if (this.child !== child || !this.stderrBuffer.trim()) return
    this.recordStderrLine(this.stderrBuffer)
    this.stderrBuffer = ''
  }

  private recordStderrLine(raw: string): void {
    const line = cleanStderr(raw).slice(0, MAX_STDERR_LINE_CHARS)
    if (!line) return
    this.stderrLines.push(line)
    this.stderrBytes += Buffer.byteLength(line, 'utf8')
    while (this.stderrLines.length > MAX_STDERR_LINES || this.stderrBytes > MAX_STDERR_BYTES) {
      const removed = this.stderrLines.shift()
      if (removed) this.stderrBytes -= Buffer.byteLength(removed, 'utf8')
    }
    try { this.onStderr?.(this.id, line) } catch {}
  }

  private scheduleRestart(): void {
    const maxRestarts = Math.max(0, Math.min(5, this.#config.maxRestarts ?? 2))
    if (this.restartCountValue >= maxRestarts || this.restartTimer || this.intentionalStop) return
    const delay = Math.min(10_000, Math.max(100, this.#config.restartDelayMs ?? 500) * (2 ** this.restartCountValue))
    this.restartCountValue += 1
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined
      if (this.intentionalStop || this.stateValue !== 'failed') return
      void this.start().catch(error => {
        this.lastErrorValue = asError(error)
        this.setState('failed')
      })
    }, delay)
  }

  async request<T = unknown>(method: string, params: unknown, options: LspRequestOptions = {}): Promise<T> {
    if (this.stateValue !== 'running' || !this.transport) throw new Error(`LSP server '${this.id}' is not running`)
    const result = await this.transport.request(method, params, {
      timeoutMs: positiveTimeout(options.timeoutMs, this.requestTimeoutMs, 10 * 60_000),
      signal: options.signal,
    })
    return result as T
  }

  async notify(method: string, params: unknown): Promise<void> {
    if (this.stateValue !== 'running' || !this.transport) throw new Error(`LSP server '${this.id}' is not running`)
    await this.transport.notify(method, params)
  }

  onNotification(method: string, handler: LspNotificationHandler): () => void {
    const handlers = this.notificationHandlers.get(method) ?? new Set<LspNotificationHandler>()
    handlers.add(handler)
    this.notificationHandlers.set(method, handlers)
    return () => {
      handlers.delete(handler)
      if (handlers.size === 0) this.notificationHandlers.delete(method)
    }
  }

  onRequest(method: string, handler: LspServerRequestHandler): () => void {
    this.requestHandlers.set(method, handler)
    return () => { if (this.requestHandlers.get(method) === handler) this.requestHandlers.delete(method) }
  }

  async restart(): Promise<void> {
    await this.stop()
    this.restartCountValue = 0
    this.lastErrorValue = undefined
    await this.start()
  }

  stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise
    if (this.stateValue === 'stopped' && !this.child) return Promise.resolve()
    const pending = this.stopInternal()
    this.stopPromise = pending.finally(() => { this.stopPromise = undefined })
    return this.stopPromise
  }

  private async stopInternal(): Promise<void> {
    const wasRunning = this.stateValue === 'running'
    const child = this.child
    const transport = this.transport
    let journalError: Error | undefined
    this.intentionalStop = true
    this.startEpoch += 1
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = undefined }
    this.setState('stopping')

    if (child && transport && wasRunning) {
      try {
        await transport.request('shutdown', {}, { timeoutMs: this.shutdownTimeoutMs })
      } catch {}
      try { await transport.notify('exit', {}) } catch {}
    } else {
      transport?.dispose(new Error(`LSP server '${this.id}' stopped`))
    }

    if (child) {
      child.stdin?.end?.()
      const exited = await this.waitForChildClose(child, this.shutdownTimeoutMs)
      if (!exited) await this.terminateChild(child, false)
      await this.waitForChildClose(child, 1_500)
      try { await this.notifyProcessStopped(child) } catch (error) { journalError = asError(error) }
      if (this.child === child) this.child = undefined
    }
    if (this.transport === transport) this.transport = undefined
    transport?.dispose(new Error(`LSP server '${this.id}' stopped`))
    this.intentionalStop = false
    this.setState('stopped')
    if (journalError) throw new Error(`LSP server '${this.id}' stopped, but its recovery journal could not be updated: ${journalError.message}`)
  }

  async shutdown(): Promise<void> { await this.stop() }

  private notifyProcessStopped(child: any): Promise<void> {
    const existing = this.processStopPromises.get(child)
    if (existing) return existing
    const record = this.processRecords.get(child)
    if (!record || !this.onProcessStopped) return Promise.resolve()
    const pending = this.onProcessStopped(record)
    this.processStopPromises.set(child, pending)
    return pending
  }

  private async waitForChildClose(child: any, timeoutMs: number): Promise<boolean> {
    const closed = this.childClose.get(child)
    if (!closed) return child.exitCode !== null || child.signalCode !== null
    return await Promise.race([
      closed.then(() => true),
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), timeoutMs)),
    ])
  }

  private async terminateChild(child: any, force: boolean): Promise<void> {
    // On POSIX the group can outlive its direct child (for example, when an
    // LSP launcher forks a worker that inherits stdout/stderr). Always probe
    // and terminate the group even when ChildProcess.exitCode is already set.
    if (child.pid && process.platform !== 'win32') {
      const outcome = await terminateProcessGroup(child.pid, {
        graceMs: force ? 200 : 500,
        pollMs: force ? 20 : 25,
      })
      if (outcome.remaining) throw new Error(`LSP server '${this.id}' process group remains after termination`)
      return
    }
    if (child.exitCode !== null || child.signalCode !== null) return
    if (force) {
      try { child.kill('SIGKILL') } catch {}
      return
    }
    try { child.kill('SIGTERM') } catch {}
    if (!(await this.waitForChildClose(child, 500))) { try { child.kill('SIGKILL') } catch {} }
  }

  private setState(state: LspServerState): void {
    this.stateValue = state
    try { this.onState?.(this.snapshot()) } catch {}
  }
}

export function validateLspServerConfig(input: LspServerConfig): LspServerConfig {
  if (!input || typeof input !== 'object') throw new Error('LSP server config must be an object')
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id)) throw new Error('LSP server id must be 1-64 letters, numbers, dots, underscores or hyphens')
  const command = typeof input.command === 'string' ? input.command.trim() : ''
  if (!command || command.length > 1_024 || command.includes('\u0000')) throw new Error(`LSP server '${id}' requires a valid executable command`)
  if (!path.isAbsolute(input.cwd)) throw new Error(`LSP server '${id}' cwd must be an absolute path`)
  const args = input.args ?? []
  if (!Array.isArray(args) || args.length > 128 || args.some(value => typeof value !== 'string' || value.length > 8_192 || value.includes('\u0000'))) {
    throw new Error(`LSP server '${id}' args must be an array of at most 128 strings`)
  }
  if (!input.extensions || typeof input.extensions !== 'object' || Array.isArray(input.extensions) || Object.keys(input.extensions).length === 0 || Object.keys(input.extensions).length > 256) {
    throw new Error(`LSP server '${id}' must declare between 1 and 256 file extensions`)
  }
  const extensions: Record<string, string> = {}
  for (const [extension, languageId] of Object.entries(input.extensions)) {
    const normalized = extension.toLowerCase().startsWith('.') ? extension.toLowerCase() : `.${extension.toLowerCase()}`
    if (!/^\.[a-z0-9][a-z0-9._+-]{0,31}$/.test(normalized) || typeof languageId !== 'string' || !/^[a-zA-Z0-9_+.-]{1,64}$/.test(languageId)) {
      throw new Error(`LSP server '${id}' has an invalid extension/language mapping: ${extension}`)
    }
    if (Object.prototype.hasOwnProperty.call(extensions, normalized)) throw new Error(`LSP server '${id}' repeats extension '${normalized}'`)
    extensions[normalized] = languageId
  }
  const env: Record<string, string> = {}
  const envEntries = Object.entries(input.env ?? {})
  if (envEntries.length > 64) throw new Error(`LSP server '${id}' env may contain at most 64 entries`)
  for (const [key, value] of envEntries) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== 'string' || value.length > 8_192 || value.includes('\u0000')) throw new Error(`LSP server '${id}' has an invalid environment variable`)
    Object.defineProperty(env, key, { value, enumerable: true, configurable: true, writable: true })
  }
  const initializationOptions = cloneJsonValue(input.initializationOptions ?? {}, `LSP server '${id}' initializationOptions`)
  const maxRestarts = input.maxRestarts ?? 2
  if (!Number.isSafeInteger(maxRestarts) || maxRestarts < 0 || maxRestarts > 5) throw new Error(`LSP server '${id}' maxRestarts must be between 0 and 5`)
  return {
    ...input,
    id,
    command,
    cwd: path.resolve(input.cwd),
    args: [...args],
    env,
    extensions,
    initializationOptions,
    maxRestarts,
    restartOnCrash: input.restartOnCrash === true,
    startupTimeoutMs: positiveTimeout(input.startupTimeoutMs, DEFAULT_STARTUP_TIMEOUT_MS),
    requestTimeoutMs: positiveTimeout(input.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS, 10 * 60_000),
    shutdownTimeoutMs: positiveTimeout(input.shutdownTimeoutMs, DEFAULT_SHUTDOWN_TIMEOUT_MS, 30_000),
    restartDelayMs: positiveTimeout(input.restartDelayMs, 500, 30_000),
    maxMessageBytes: positiveTimeout(input.maxMessageBytes, 8 * 1024 * 1024, 64 * 1024 * 1024),
  }
}
