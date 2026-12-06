export type JsonRpcRecord = Record<string, unknown>

export interface JsonRpcRequestOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

export interface JsonRpcTransportOptions {
  maxMessageBytes?: number
  maxHeaderBytes?: number
  writeTimeoutMs?: number
  maxPendingRequests?: number
  onMessage: (message: JsonRpcRecord) => void
  onFailure: (error: Error) => void
}

type PendingRequest = {
  method: string
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer?: ReturnType<typeof setTimeout>
  signal?: AbortSignal
  abort?: () => void
}

const DEFAULT_MAX_MESSAGE_BYTES = 8 * 1024 * 1024
const DEFAULT_MAX_HEADER_BYTES = 16 * 1024
const DEFAULT_WRITE_TIMEOUT_MS = 5_000
const DEFAULT_MAX_PENDING_REQUESTS = 256

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

function abortError(reason?: unknown): Error {
  const error = reason instanceof Error ? reason : new Error(reason === undefined ? 'LSP request cancelled' : String(reason))
  error.name = 'AbortError'
  return error
}

function isRecord(value: unknown): value is JsonRpcRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function boundedInteger(value: unknown, fallback: number, min: number, max: number): number {
  return Number.isSafeInteger(value) ? Math.max(min, Math.min(max, Number(value))) : fallback
}

function encodeMessage(message: JsonRpcRecord): Uint8Array {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  const header = Buffer.from(`Content-Length: ${body.byteLength}\r\n\r\n`, 'ascii')
  return Buffer.concat([header, body])
}

/**
 * Dependency-free LSP stdio framing and JSON-RPC request correlation.
 * LSP uses byte-counted Content-Length frames, not newline-delimited JSON.
 */
export class LspJsonRpcTransport {
  private buffer = Buffer.alloc(0)
  private readonly pending = new Map<number, PendingRequest>()
  private nextId = 1
  private closed = false
  private failure?: Error
  private readonly maxMessageBytes: number
  private readonly maxHeaderBytes: number
  private readonly writeTimeoutMs: number
  private readonly maxPendingRequests: number

  constructor(
    private readonly stdin: { write: (data: Uint8Array, callback: (error?: Error | null) => void) => boolean },
    private readonly options: JsonRpcTransportOptions,
  ) {
    this.maxMessageBytes = boundedInteger(options.maxMessageBytes, DEFAULT_MAX_MESSAGE_BYTES, 1_024, 64 * 1024 * 1024)
    this.maxHeaderBytes = boundedInteger(options.maxHeaderBytes, DEFAULT_MAX_HEADER_BYTES, 256, 64 * 1024)
    this.writeTimeoutMs = boundedInteger(options.writeTimeoutMs, DEFAULT_WRITE_TIMEOUT_MS, 100, 60_000)
    this.maxPendingRequests = boundedInteger(options.maxPendingRequests, DEFAULT_MAX_PENDING_REQUESTS, 1, 4_096)
  }

  get isClosed(): boolean { return this.closed }

  feed(chunk: Uint8Array): void {
    if (this.closed || !chunk.byteLength) return
    this.buffer = Buffer.concat([this.buffer, Buffer.from(chunk)])

    try {
      while (this.buffer.byteLength > 0) {
        const boundary = this.findHeaderBoundary(this.buffer)
        if (!boundary) {
          if (this.buffer.byteLength > this.maxHeaderBytes) throw new Error(`LSP frame header exceeded ${this.maxHeaderBytes} bytes`)
          return
        }
        const headerBytes = this.buffer.subarray(0, boundary.index)
        if (headerBytes.byteLength > this.maxHeaderBytes) throw new Error(`LSP frame header exceeded ${this.maxHeaderBytes} bytes`)
        const length = this.parseContentLength(headerBytes.toString('ascii'))
        if (length > this.maxMessageBytes) throw new Error(`LSP frame exceeded ${this.maxMessageBytes} bytes`)
        const bodyStart = boundary.index + boundary.length
        if (this.buffer.byteLength < bodyStart + length) return
        const body = this.buffer.subarray(bodyStart, bodyStart + length)
        this.buffer = this.buffer.subarray(bodyStart + length)
        let message: unknown
        try { message = JSON.parse(body.toString('utf8')) }
        catch { throw new Error('LSP server sent invalid JSON') }
        if (!isRecord(message) || message.jsonrpc !== '2.0') throw new Error('LSP server sent an invalid JSON-RPC 2.0 message')
        this.handleMessage(message)
      }
      if (this.buffer.byteLength > this.maxMessageBytes + this.maxHeaderBytes) {
        throw new Error(`LSP stdio buffer exceeded ${this.maxMessageBytes + this.maxHeaderBytes} bytes`)
      }
    } catch (error) {
      this.fail(asError(error))
    }
  }

  async request(method: string, params: unknown, options: JsonRpcRequestOptions = {}): Promise<unknown> {
    if (this.closed) throw this.failure ?? new Error('LSP transport is closed')
    if (options.signal?.aborted) throw abortError(options.signal.reason)
    if (this.pending.size >= this.maxPendingRequests) throw new Error(`LSP transport exceeded ${this.maxPendingRequests} pending requests`)
    const id = this.nextId++
    const timeoutMs = boundedInteger(options.timeoutMs, 30_000, 1, 10 * 60_000)

    const response = new Promise<unknown>((resolve, reject) => {
      const pending: PendingRequest = { method, resolve, reject, signal: options.signal }
      if (options.signal) {
        pending.abort = () => {
          if (!this.pending.delete(id)) return
          this.cleanupPending(pending)
          void this.notify('$/cancelRequest', { id }).catch(() => undefined)
          reject(abortError(options.signal?.reason))
        }
        options.signal.addEventListener('abort', pending.abort, { once: true })
      }
      pending.timer = setTimeout(() => {
        if (!this.pending.delete(id)) return
        this.cleanupPending(pending)
        void this.notify('$/cancelRequest', { id }).catch(() => undefined)
        const error = new Error(`LSP request '${method}' timed out after ${timeoutMs}ms`)
        error.name = 'TimeoutError'
        reject(error)
      }, timeoutMs)
      this.pending.set(id, pending)
    })

    try {
      await this.write({ jsonrpc: '2.0', id, method, params: params ?? null })
    } catch (error) {
      const pending = this.pending.get(id)
      if (pending) {
        this.pending.delete(id)
        this.cleanupPending(pending)
        pending.reject(asError(error))
      }
    }
    return response
  }

  async notify(method: string, params: unknown): Promise<void> {
    if (this.closed) throw this.failure ?? new Error('LSP transport is closed')
    await this.write({ jsonrpc: '2.0', method, params: params ?? null })
  }

  async respond(id: number | string, result: unknown): Promise<void> {
    await this.write({ jsonrpc: '2.0', id, result: result ?? null })
  }

  async respondError(id: number | string, code: number, message: string, data?: unknown): Promise<void> {
    await this.write({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } })
  }

  fail(error: Error): void {
    if (this.closed) return
    this.closed = true
    this.failure = error
    this.buffer = Buffer.alloc(0)
    for (const pending of this.pending.values()) {
      this.cleanupPending(pending)
      pending.reject(error)
    }
    this.pending.clear()
    this.options.onFailure(error)
  }

  dispose(reason = new Error('LSP transport closed')): void {
    this.fail(reason)
  }

  private handleMessage(message: JsonRpcRecord): void {
    const id = message.id
    if (Object.prototype.hasOwnProperty.call(message, 'method')) {
      this.options.onMessage(message)
      return
    }
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) return
    const pending = this.pending.get(id)
    if (!pending) return
    this.pending.delete(id)
    this.cleanupPending(pending)
    if (isRecord(message.error)) {
      const error = new Error(typeof message.error.message === 'string' ? message.error.message : `LSP request '${pending.method}' failed`)
      Object.assign(error, { code: message.error.code, data: message.error.data })
      pending.reject(error)
      return
    }
    if (!Object.prototype.hasOwnProperty.call(message, 'result')) {
      pending.reject(new Error(`LSP response to '${pending.method}' had neither result nor error`))
      return
    }
    pending.resolve(message.result)
  }

  private findHeaderBoundary(buffer: any): { index: number; length: number } | undefined {
    const crlf = buffer.indexOf('\r\n\r\n')
    const lf = buffer.indexOf('\n\n')
    if (crlf < 0 && lf < 0) return undefined
    if (crlf >= 0 && (lf < 0 || crlf <= lf)) return { index: crlf, length: 4 }
    return { index: lf, length: 2 }
  }

  private parseContentLength(header: string): number {
    let contentLength: number | undefined
    for (const line of header.split(/\r?\n/)) {
      const separator = line.indexOf(':')
      if (separator < 0) continue
      const name = line.slice(0, separator).trim().toLowerCase()
      if (name !== 'content-length') continue
      if (contentLength !== undefined) throw new Error('LSP frame contains duplicate Content-Length headers')
      const value = line.slice(separator + 1).trim()
      if (!/^\d+$/.test(value)) throw new Error('LSP frame has an invalid Content-Length header')
      contentLength = Number(value)
    }
    if (contentLength === undefined || !Number.isSafeInteger(contentLength)) throw new Error('LSP frame is missing a valid Content-Length header')
    return contentLength
  }

  private async write(message: JsonRpcRecord): Promise<void> {
    if (this.closed) throw this.failure ?? new Error('LSP transport is closed')
    const payload = encodeMessage(message)
    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false
        const finish = (error?: Error | null) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (error) reject(error)
          else resolve()
        }
        const timer = setTimeout(() => finish(new Error(`LSP stdio write timed out after ${this.writeTimeoutMs}ms`)), this.writeTimeoutMs)
        try { this.stdin.write(payload, finish) }
        catch (error) { finish(asError(error)) }
      })
    } catch (error) {
      // A write may have been partially delivered before its callback failed or
      // timed out. The byte stream can no longer be trusted, so fail every
      // outstanding request instead of allowing the next frame to corrupt it.
      const failure = asError(error)
      this.fail(failure)
      throw failure
    }
  }

  private cleanupPending(pending: PendingRequest): void {
    if (pending.timer) clearTimeout(pending.timer)
    if (pending.signal && pending.abort) pending.signal.removeEventListener('abort', pending.abort)
  }
}
