import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { within } from '../util/fs.js'
import { LspDiagnosticTracker, lspDiagnosticSemanticFingerprint, type LspDiagnosticSnapshot } from '../context/lsp-diagnostics.js'
import { createLspServerManager, type LspServerDefinition, type LspServerManager, type LspServerManagerOptions } from './manager.js'
import type { LspServerInstance } from './server.js'

const DEFAULT_MAX_DOCUMENT_BYTES = 1 * 1024 * 1024
const MAX_MUTATION_FILES = 64

type DocumentState = {
  uri: string
  filePath: string
  languageId: string
  server: LspServerInstance
  generation: number
  version: number
  content: string
  diagnosticKey: string
}

export interface LspMutationDiagnostic {
  serverId: string
  filePath: string
  status: LspDiagnosticSnapshot['status']
  diagnosticCount: number
  errorCount: number
  warningCount: number
  diagnostics: LspDiagnosticSnapshot['diagnostics']
  reason?: string
}

export interface LspDocumentCoordinatorOptions extends LspServerManagerOptions {
  tracker?: LspDiagnosticTracker
  maxDocumentBytes?: number
}

export interface LspDocumentSyncOptions {
  signal?: AbortSignal
  waitForDiagnostics?: boolean
}

export interface LspNavigationPosition {
  /** 1-based line number supplied by the model/tool caller. */
  line: number
  /** 1-based UTF-16 character offset supplied by the model/tool caller. */
  character: number
}

export interface LspNavigationLocation {
  serverId: string
  uri: string
  filePath?: string
  external: boolean
  range?: unknown
  selectionRange?: unknown
}

export interface LspNavigationSymbol extends LspNavigationLocation {
  name: string
  kind: number
  kindName: string
  containerName?: string
  depth: number
}

export interface LspPreparedDocument {
  serverId: string
  filePath: string
  uri: string
  generation: number
  version: number
  content: string
}

export interface LspRetrievalSymbol {
  serverId: string
  name: string
  kindName: string
  filePath: string
  line?: number
  containerName?: string
  depth: number
}

export interface LspRetrievalDiagnostic {
  serverId: string
  filePath: string
  status: LspDiagnosticSnapshot['status']
  errorCount: number
  warningCount: number
  diagnostics: Array<{ message: string; severity?: number; line?: number; source?: string; code?: string | number }>
  publishedAt?: number
}

export interface LspRetrievalNavigation {
  operation: 'definition' | 'references'
  sourceFilePath: string
  symbolName?: string
  targetFilePaths: string[]
  resultCount: number
}

export interface LspRetrievalEvidence {
  symbols: LspRetrievalSymbol[]
  diagnostics: LspRetrievalDiagnostic[]
  navigation: LspRetrievalNavigation[]
}

export interface LspDocumentCoordinator {
  readonly manager: LspServerManager
  registerServer(config: LspServerDefinition): LspServerInstance
  syncFile(filePath: string, content: string, options?: LspDocumentSyncOptions): Promise<LspDiagnosticSnapshot | undefined>
  prepareDocument(filePath: string, signal?: AbortSignal): Promise<LspPreparedDocument>
  definition(filePath: string, position: LspNavigationPosition, signal?: AbortSignal): Promise<LspNavigationLocation[]>
  references(filePath: string, position: LspNavigationPosition, includeDeclaration?: boolean, signal?: AbortSignal): Promise<LspNavigationLocation[]>
  documentSymbols(filePath: string, signal?: AbortSignal): Promise<LspNavigationSymbol[]>
  workspaceSymbols(query: string, maxResults?: number, signal?: AbortSignal): Promise<LspNavigationSymbol[]>
  retrievalEvidence(scopePaths?: string[]): LspRetrievalEvidence
  saveFile(filePath: string, options?: LspDocumentSyncOptions): Promise<LspDiagnosticSnapshot | undefined>
  closeFile(filePath: string): Promise<boolean>
  afterMutation(mutation: unknown, options?: { cwd?: string; signal?: AbortSignal }): Promise<LspMutationDiagnostic[]>
  /** Returns newly settled diagnostic snapshots, including publications received after a mutation wait returned pending. */
  collectDiagnosticUpdates(): LspMutationDiagnostic[]
  diagnostics(filePath?: string): LspDiagnosticSnapshot[]
  shutdown(): Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 512) : String(error).slice(0, 512)
}

function diagnosticKey(serverId: string, uri: string): string {
  return `${serverId}:${uri}`
}

function normalizeDiagnostics(value: unknown): Array<{ message: string; severity?: number; range?: unknown; source?: string; code?: string | number }> {
  if (!Array.isArray(value)) return []
  return value.slice(0, 40).flatMap(item => {
    if (!isRecord(item) || typeof item.message !== 'string') return []
    const message = item.message.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, 4_000)
    if (!message) return []
    const severity = Number.isSafeInteger(item.severity) && Number(item.severity) >= 1 && Number(item.severity) <= 4
      ? Number(item.severity)
      : undefined
    const code = typeof item.code === 'string' || Number.isSafeInteger(item.code) ? item.code as string | number : undefined
    return [{
      message,
      ...(severity === undefined ? {} : { severity }),
      ...(item.range === undefined ? {} : { range: item.range }),
      ...(typeof item.source === 'string' ? { source: item.source.slice(0, 128) } : {}),
      ...(code === undefined ? {} : { code }),
    }]
  })
}

/**
 * Coordinates LSP document versions, lifecycle notifications and diagnostic
 * publications for one trusted workspace. The process manager remains the
 * owner of child processes; the existing diagnostic tracker remains the owner
 * of provisional/settled diagnostic state.
 */

const MAX_WORKSPACE_SYMBOL_SERVER_CONCURRENCY = 4

async function settledMapLimit<T, R>(items: readonly T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length)
  let next = 0
  const runners = Array.from({ length: Math.min(items.length, Math.max(1, limit)) }, async () => {
    while (true) {
      const index = next++
      if (index >= items.length) return
      try { results[index] = { status: 'fulfilled', value: await worker(items[index]!, index) } }
      catch (reason) { results[index] = { status: 'rejected', reason } }
    }
  })
  await Promise.all(runners)
  return results
}

const SYMBOL_KIND_NAMES: Record<number, string> = {
  1: 'File', 2: 'Module', 3: 'Namespace', 4: 'Package', 5: 'Class', 6: 'Method',
  7: 'Property', 8: 'Field', 9: 'Constructor', 10: 'Enum', 11: 'Interface',
  12: 'Function', 13: 'Variable', 14: 'Constant', 15: 'String', 16: 'Number',
  17: 'Boolean', 18: 'Array', 19: 'Object', 20: 'Key', 21: 'Null',
  22: 'EnumMember', 23: 'Struct', 24: 'Event', 25: 'Operator', 26: 'TypeParameter',
}

function capabilityEnabled(value: unknown): boolean {
  return value === true || (value !== null && typeof value === 'object' && !Array.isArray(value))
}

function pathFromFileUri(uri: string): string | undefined {
  try { return uri.startsWith('file:') ? path.normalize(fileURLToPath(uri)) : undefined }
  catch { return undefined }
}

function normalizeNavigationRange(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.start) || !isRecord(value.end)) return undefined
  const valid = (point: Record<string, unknown>) => Number.isSafeInteger(point.line) && Number(point.line) >= 0 && Number(point.line) <= 20_000_000 && Number.isSafeInteger(point.character) && Number(point.character) >= 0 && Number(point.character) <= 20_000_000
  if (!valid(value.start) || !valid(value.end)) return undefined
  return {
    start: { line: Number(value.start.line), character: Number(value.start.character) },
    end: { line: Number(value.end.line), character: Number(value.end.character) },
  }
}

function cleanSymbolText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 512)
}

function normalizeNavigationLocations(value: unknown, serverId: string, workspaceRoot: string): LspNavigationLocation[] {
  if (!Array.isArray(value)) value = value ? [value] : []
  return (value as unknown[]).slice(0, 200).flatMap(item => {
    if (!isRecord(item)) return []
    // LocationLink is the richer definition response; use targetRange and
    // targetSelectionRange while keeping the request origin out of the result.
    const rawUri = typeof item.targetUri === 'string' ? item.targetUri : typeof item.uri === 'string' ? item.uri : ''
    const uri = rawUri.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 8_192)
    if (!uri || uri !== rawUri) return []
    const filePath = pathFromFileUri(uri)
    const external = Boolean(filePath && !within(workspaceRoot, filePath))
    return [{
      serverId,
      uri,
      ...(filePath ? { filePath } : {}),
      external,
      ...(normalizeNavigationRange(item.targetRange ?? item.range) ? { range: normalizeNavigationRange(item.targetRange ?? item.range) } : {}),
      ...(normalizeNavigationRange(item.targetSelectionRange) ? { selectionRange: normalizeNavigationRange(item.targetSelectionRange) } : {}),
    }]
  })
}

function normalizeNavigationSymbols(value: unknown, serverId: string, defaultUri: string | undefined, workspaceRoot: string): LspNavigationSymbol[] {
  if (!Array.isArray(value)) return []
  const result: LspNavigationSymbol[] = []
  const append = (item: unknown, depth: number, parent?: string) => {
    if (!isRecord(item) || result.length >= 500 || depth > 12 || typeof item.name !== 'string' || !item.name.trim()) return
    const kind = Number.isSafeInteger(item.kind) ? Number(item.kind) : 0
    const location = isRecord(item.location) ? item.location : undefined
    const rawUri = typeof location?.uri === 'string' ? location.uri : defaultUri || ''
    const uri = rawUri.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 8_192)
    if (!uri || uri !== rawUri) return
    const filePath = pathFromFileUri(uri)
    result.push({
      serverId, uri, ...(filePath ? { filePath } : {}), external: Boolean(filePath && !within(workspaceRoot, filePath)),
      name: cleanSymbolText(item.name), kind,
      kindName: SYMBOL_KIND_NAMES[kind] || 'Unknown', depth,
      ...(typeof item.containerName === 'string' ? { containerName: cleanSymbolText(item.containerName) } : parent ? { containerName: parent.slice(0, 512) } : {}),
      ...(normalizeNavigationRange(item.range ?? location?.range) ? { range: normalizeNavigationRange(item.range ?? location?.range) } : {}),
      ...(normalizeNavigationRange(item.selectionRange) ? { selectionRange: normalizeNavigationRange(item.selectionRange) } : {}),
    })
    if (Array.isArray(item.children)) {
      for (const child of item.children.slice(0, 200)) append(child, depth + 1, item.name)
    }
  }
  for (const item of value.slice(0, 500)) append(item, 0)
  return result
}

export function createLspDocumentCoordinator(options: LspDocumentCoordinatorOptions): LspDocumentCoordinator {
  const workspaceRoot = path.resolve(options.workspaceRoot)
  let canonicalWorkspaceRoot: Promise<string> | undefined
  const workspaceRealRoot = () => canonicalWorkspaceRoot ??= fs.realpath(workspaceRoot).catch(() => workspaceRoot)
  const maxDocumentBytes = Number.isSafeInteger(options.maxDocumentBytes)
    ? Math.max(1_024, Math.min(8 * 1024 * 1024, Number(options.maxDocumentBytes)))
    : DEFAULT_MAX_DOCUMENT_BYTES
  const tracker = options.tracker ?? new LspDiagnosticTracker()
  const manager = createLspServerManager(options)
  const documents = new Map<string, DocumentState>()
  // Delivery cursor only: diagnostic state remains exclusively in LspDiagnosticTracker.
  const reportedDiagnosticFingerprints = new Map<string, string>()
  const documentQueues = new Map<string, Promise<void>>()
  const subscriptions = new Map<string, () => void>()
  const observedSymbols = new Map<string, LspRetrievalSymbol>()
  const observedNavigation: LspRetrievalNavigation[] = []
  const MAX_RETRIEVAL_SYMBOLS = 512
  const MAX_RETRIEVAL_NAVIGATION = 32
  const MAX_REPORTED_DIAGNOSTIC_KEYS = 64
  const MAX_DIAGNOSTIC_DELIVERY_BATCH = 12
  let shuttingDown = false

  function symbolLine(symbol: LspNavigationSymbol): number | undefined {
    const range = isRecord(symbol.range) ? symbol.range : undefined
    const start = range && isRecord(range.start) ? range.start : undefined
    return start && Number.isSafeInteger(start.line) && Number(start.line) >= 0
      ? Number(start.line) + 1
      : undefined
  }

  function rememberSymbols(symbols: readonly LspNavigationSymbol[]): void {
    for (const symbol of symbols) {
      if (symbol.external || !symbol.filePath || !within(workspaceRoot, symbol.filePath)) continue
      const line = symbolLine(symbol)
      const item: LspRetrievalSymbol = {
        serverId: symbol.serverId,
        name: symbol.name.slice(0, 256),
        kindName: symbol.kindName.slice(0, 64),
        filePath: symbol.filePath,
        ...(line === undefined ? {} : { line }),
        ...(symbol.containerName ? { containerName: symbol.containerName.slice(0, 256) } : {}),
        depth: Math.max(0, Math.min(16, symbol.depth)),
      }
      const key = `${item.serverId}\0${item.filePath}\0${item.name}\0${item.line ?? 0}`
      observedSymbols.delete(key)
      observedSymbols.set(key, item)
      while (observedSymbols.size > MAX_RETRIEVAL_SYMBOLS) {
        const oldest = observedSymbols.keys().next().value
        if (oldest === undefined) break
        observedSymbols.delete(oldest)
      }
    }
  }

  function symbolAt(document: LspPreparedDocument, position: LspNavigationPosition): string | undefined {
    const line = document.content.split(/\r\n|\n|\r/)[position.line - 1] ?? ''
    const offset = Math.max(0, Math.min(line.length, position.character - 1))
    const match = /[\p{L}_$][\p{L}\p{N}_$]*/gu
    for (const item of line.matchAll(match)) {
      const start = item.index ?? 0
      const end = start + item[0].length
      if (offset >= start && offset <= end) return item[0].slice(0, 256)
    }
    return undefined
  }

  function rememberNavigation(operation: 'definition' | 'references', document: LspPreparedDocument, symbolName: string | undefined, locations: readonly LspNavigationLocation[]): void {
    const targetFilePaths = [...new Set(locations
      .filter(item => !item.external && item.filePath && within(workspaceRoot, item.filePath))
      .map(item => item.filePath!))].slice(0, 64)
    observedNavigation.push({
      operation,
      sourceFilePath: document.filePath,
      ...(symbolName ? { symbolName } : {}),
      targetFilePaths,
      resultCount: locations.length,
    })
    if (observedNavigation.length > MAX_RETRIEVAL_NAVIGATION) observedNavigation.splice(0, observedNavigation.length - MAX_RETRIEVAL_NAVIGATION)
  }

  function invalidateRetrievalEvidence(filePath: string): void {
    for (const [key, symbol] of observedSymbols) {
      if (symbol.filePath === filePath) observedSymbols.delete(key)
    }
    for (let index = observedNavigation.length - 1; index >= 0; index--) {
      const item = observedNavigation[index]!
      if (item.sourceFilePath === filePath || item.targetFilePaths.includes(filePath)) observedNavigation.splice(index, 1)
    }
  }

  async function resolveFile(filePath: string): Promise<string> {
    if (typeof filePath !== 'string' || !filePath.trim()) throw new Error('LSP document path is required')
    const resolved = path.resolve(workspaceRoot, filePath)
    if (!within(workspaceRoot, resolved)) throw new Error(`LSP document is outside the workspace: ${filePath}`)
    let canonical: string
    try {
      canonical = await fs.realpath(resolved)
    } catch (error) {
      if (!isRecord(error) || error.code !== 'ENOENT') throw error
      let cursor = path.dirname(resolved)
      const remainder = [path.basename(resolved)]
      while (true) {
        try {
          canonical = path.join(await fs.realpath(cursor), ...remainder)
          break
        } catch (parentError) {
          if (!isRecord(parentError) || parentError.code !== 'ENOENT') throw parentError
          const parent = path.dirname(cursor)
          if (parent === cursor) throw parentError
          remainder.unshift(path.basename(cursor))
          cursor = parent
        }
      }
    }
    if (!within(await workspaceRealRoot(), canonical)) throw new Error(`LSP document resolves outside the workspace: ${filePath}`)
    return canonical
  }

  async function identity(filePath: string): Promise<{ filePath: string; uri: string }> {
    const resolved = await resolveFile(filePath)
    return { filePath: resolved, uri: pathToFileURL(resolved).href }
  }

  async function withDocumentLock<T>(uri: string, operation: () => Promise<T>): Promise<T> {
    if (shuttingDown) throw new Error('LSP document coordinator is shutting down')
    const previous = documentQueues.get(uri) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const tail = previous.catch(() => undefined).then(() => gate)
    documentQueues.set(uri, tail)
    await previous.catch(() => undefined)
    try {
      return await operation()
    } finally {
      release()
      if (documentQueues.get(uri) === tail) documentQueues.delete(uri)
    }
  }

  function publish(serverId: string, generation: number, params: unknown): void {
    if (!isRecord(params) || typeof params.uri !== 'string') return
    const state = documents.get(params.uri)
    if (!state || state.server.id !== serverId || state.generation !== generation || state.server.generation !== generation) return
    if (params.version !== undefined && (!Number.isSafeInteger(params.version) || params.version !== state.version)) return
    const key = state.diagnosticKey
    tracker.publish(key, { diagnostics: normalizeDiagnostics(params.diagnostics) })
  }

  function listen(server: LspServerInstance): void {
    subscriptions.get(server.id)?.()
    const unsubscribe = server.onNotification('textDocument/publishDiagnostics', params => publish(server.id, server.generation, params))
    subscriptions.set(server.id, unsubscribe)
  }

  function syncCapabilities(server: LspServerInstance): { openClose: boolean; change: boolean; save: boolean; includeSaveText: boolean } {
    const raw = server.capabilities?.textDocumentSync
    if (!isRecord(raw)) return { openClose: false, change: false, save: false, includeSaveText: false }
    const save = raw.save
    const change = raw.change
    return {
      openClose: raw.openClose === true,
      change: change === 1 || change === 2,
      save: save === true || isRecord(save),
      includeSaveText: isRecord(save) && save.includeText === true,
    }
  }

  function beginDiagnostics(server: LspServerInstance, file: { filePath: string; uri: string }): string {
    const key = diagnosticKey(server.id, file.uri)
    tracker.begin({ key, serverId: server.id, filePath: file.filePath })
    return key
  }

  async function waitOrSnapshot(key: string, options: LspDocumentSyncOptions): Promise<LspDiagnosticSnapshot> {
    return options.waitForDiagnostics === false
      ? tracker.get(key)
      : tracker.waitForSettled(key, { signal: options.signal })
  }

  async function syncFile(filePath: string, content: string, syncOptions: LspDocumentSyncOptions = {}): Promise<LspDiagnosticSnapshot | undefined> {
    const file = await identity(filePath)
    if (Buffer.byteLength(content, 'utf8') > maxDocumentBytes) throw new Error(`LSP document exceeded ${maxDocumentBytes} bytes`)
    const server = manager.getServerForFile(file.filePath)
    if (!server) return undefined
    await manager.ensureServerForFile(file.filePath)
    return withDocumentLock(file.uri, async () => {
      if (syncOptions.signal?.aborted) {
        const error = syncOptions.signal.reason instanceof Error ? syncOptions.signal.reason : new Error('LSP document synchronization cancelled')
        error.name = 'AbortError'
        throw error
      }
      if (server.state !== 'running') throw new Error(`LSP server '${server.id}' is not running`)
      const capabilities = syncCapabilities(server)
      if (!capabilities.openClose || !capabilities.change) return undefined
      const previous = documents.get(file.uri)
      if (!previous || previous.content !== content) invalidateRetrievalEvidence(file.filePath)
      const sameGeneration = Boolean(previous && previous.server === server && previous.generation === server.generation)
      const version = sameGeneration ? previous!.version + 1 : 1
      const languageId = serverLanguageId(server, file.filePath)
      const key = beginDiagnostics(server, file)
      const next: DocumentState = {
        ...file,
        languageId,
        server,
        generation: server.generation,
        version,
        content,
        diagnosticKey: key,
      }
      // Commit the version before writing: a fast server can publish diagnostics
      // as soon as it receives the notification.
      documents.set(file.uri, next)
      try {
        if (sameGeneration) {
          await server.notify('textDocument/didChange', {
            textDocument: { uri: file.uri, version },
            contentChanges: [{ text: content }],
          })
        } else {
          await server.notify('textDocument/didOpen', {
            textDocument: { uri: file.uri, languageId, version, text: content },
          })
        }
        if (capabilities.save) {
          await server.notify('textDocument/didSave', {
            textDocument: { uri: file.uri },
            ...(capabilities.includeSaveText ? { text: content } : {}),
          })
        }
      } catch (error) {
        const reason = asErrorMessage(error)
        tracker.fail(key, reason)
        if (documents.get(file.uri) === next) documents.delete(file.uri)
        throw error
      }
      return waitOrSnapshot(key, syncOptions)
    })
  }

  function serverLanguageId(server: LspServerInstance, filePath: string): string {
    // The manager validates extension ownership; the configured mapping is
    // captured at registration and exposed separately to avoid private config
    // access. A languageId helper is populated from that validated mapping.
    const mapping = languageIds.get(server.id)
    const languageId = mapping?.get(path.extname(filePath).toLowerCase())
    if (!languageId) throw new Error(`LSP server '${server.id}' has no language ID for ${path.extname(filePath) || 'extensionless file'}`)
    return languageId
  }

  const languageIds = new Map<string, Map<string, string>>()

  function registerServer(config: LspServerDefinition): LspServerInstance {
    const server = manager.register(config)
    languageIds.set(server.id, new Map(Object.entries(config.extensions).map(([extension, languageId]) => [extension.toLowerCase().startsWith('.') ? extension.toLowerCase() : `.${extension.toLowerCase()}`, languageId])))
    listen(server)
    return server
  }

  async function saveFile(filePath: string, syncOptions: LspDocumentSyncOptions = {}): Promise<LspDiagnosticSnapshot | undefined> {
    const file = await identity(filePath)
    return withDocumentLock(file.uri, async () => {
      const state = documents.get(file.uri)
      if (!state) return undefined
      if (state.server.state !== 'running' || state.server.generation !== state.generation) return undefined
      const capabilities = syncCapabilities(state.server)
      if (!capabilities.save) return undefined
      if (syncOptions.signal?.aborted) {
        const error = syncOptions.signal.reason instanceof Error ? syncOptions.signal.reason : new Error('LSP document save cancelled')
        error.name = 'AbortError'
        throw error
      }
      const key = beginDiagnostics(state.server, file)
      state.diagnosticKey = key
      try {
        await state.server.notify('textDocument/didSave', {
          textDocument: { uri: file.uri },
          ...(capabilities.includeSaveText ? { text: state.content } : {}),
        })
      } catch (error) {
        tracker.fail(key, asErrorMessage(error))
        throw error
      }
      return waitOrSnapshot(key, syncOptions)
    })
  }

  async function closeFile(filePath: string): Promise<boolean> {
    const file = await identity(filePath)
    return withDocumentLock(file.uri, async () => {
      const state = documents.get(file.uri)
      if (!state) return false
      documents.delete(file.uri)
      invalidateRetrievalEvidence(state.filePath)
      if (state.server.state === 'running' && state.server.generation === state.generation && syncCapabilities(state.server).openClose) {
        await state.server.notify('textDocument/didClose', { textDocument: { uri: file.uri } }).catch(() => undefined)
      }
      tracker.cancel(state.diagnosticKey, 'document closed')
      reportedDiagnosticFingerprints.delete(state.diagnosticKey)
      return true
    })
  }

  function rememberReportedDiagnostic(snapshot: LspDiagnosticSnapshot): void {
    reportedDiagnosticFingerprints.delete(snapshot.key)
    reportedDiagnosticFingerprints.set(snapshot.key, lspDiagnosticSemanticFingerprint(snapshot))
    while (reportedDiagnosticFingerprints.size > MAX_REPORTED_DIAGNOSTIC_KEYS) {
      const oldest = reportedDiagnosticFingerprints.keys().next().value
      if (oldest === undefined) break
      reportedDiagnosticFingerprints.delete(oldest)
    }
  }

  function mutationDiagnostic(snapshot: LspDiagnosticSnapshot): LspMutationDiagnostic {
    return {
      serverId: snapshot.serverId,
      filePath: snapshot.filePath,
      status: snapshot.status,
      diagnosticCount: snapshot.diagnostics.length,
      errorCount: snapshot.errorCount,
      warningCount: snapshot.warningCount,
      diagnostics: snapshot.diagnostics,
      ...(snapshot.reason ? { reason: snapshot.reason } : {}),
    }
  }

  function collectDiagnosticUpdates(): LspMutationDiagnostic[] {
    const pending: LspDiagnosticSnapshot[] = []
    for (const state of documents.values()) {
      // status() advances quiescence/lifecycle state without requiring a new
      // synchronous wait from the tool call that performed the mutation.
      const snapshot = tracker.status(state.diagnosticKey)
      if (!['clean', 'failed', 'timed_out'].includes(snapshot.status)) continue
      if (reportedDiagnosticFingerprints.get(snapshot.key) === lspDiagnosticSemanticFingerprint(snapshot)) continue
      pending.push(snapshot)
    }
    // Leave excess entries pending for the next request rather than draining
    // more files than a single model notification should contain.
    return pending
      .sort((a, b) => a.filePath.localeCompare(b.filePath))
      .slice(0, MAX_DIAGNOSTIC_DELIVERY_BATCH)
      .map(snapshot => {
        rememberReportedDiagnostic(snapshot)
        return mutationDiagnostic(snapshot)
      })
  }

  async function afterMutation(mutation: unknown, input: { cwd?: string; signal?: AbortSignal } = {}): Promise<LspMutationDiagnostic[]> {
    if (!isRecord(mutation)) return []
    const entries = Array.isArray(mutation.files)
      ? mutation.files.slice(0, MAX_MUTATION_FILES)
      : [mutation]
    let base = workspaceRoot
    if (input.cwd) {
      try { base = await fs.realpath(path.resolve(input.cwd)) }
      catch { return [] }
    }
    if (!within(await workspaceRealRoot(), base)) return []
    const reports = await Promise.all(entries.map(async entry => {
      if (!isRecord(entry) || typeof entry.path !== 'string' || !entry.path.trim()) return undefined
      let target = path.resolve(base, entry.path)
      try {
        target = await resolveFile(target)
        if (!manager.getServerForFile(target)) return undefined
        const operation = typeof entry.operation === 'string' ? entry.operation.toLowerCase() : 'update'
        if (operation === 'delete' || operation === 'remove') {
          await closeFile(target)
          return undefined
        }
        const stat = await fs.stat(target)
        if (!stat.isFile()) return undefined
        if (stat.size > maxDocumentBytes) {
          return {
            serverId: manager.getServerForFile(target)!.id,
            filePath: target,
            status: 'failed' as const,
            diagnosticCount: 0,
            errorCount: 0,
            warningCount: 0,
            diagnostics: [],
            reason: `LSP document exceeded ${maxDocumentBytes} bytes`,
          }
        }
        const bytes = await fs.readFile(target)
        let content: string
        try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
        catch {
          return {
            serverId: manager.getServerForFile(target)!.id,
            filePath: target,
            status: 'failed' as const,
            diagnosticCount: 0,
            errorCount: 0,
            warningCount: 0,
            diagnostics: [],
            reason: 'LSP document is not valid UTF-8 text',
          }
        }
        const snapshot = await syncFile(target, content, { signal: input.signal })
        if (!snapshot) return undefined
        rememberReportedDiagnostic(snapshot)
        return mutationDiagnostic(snapshot)
      } catch (error) {
        if (!within(workspaceRoot, target)) return undefined
        const server = manager.getServerForFile(target)
        return {
          serverId: server?.id ?? 'unknown',
          filePath: target!,
          status: 'failed' as const,
          diagnosticCount: 0,
          errorCount: 0,
          warningCount: 0,
          diagnostics: [],
          reason: asErrorMessage(error),
        }
      }
    }))
    return reports.filter((item): item is LspMutationDiagnostic => item !== undefined)
  }


  async function prepareDocument(filePath: string, signal?: AbortSignal): Promise<LspPreparedDocument> {
    if (signal?.aborted) {
      const error = signal.reason instanceof Error ? signal.reason : new Error('LSP navigation cancelled')
      error.name = 'AbortError'
      throw error
    }
    const file = await identity(filePath)
    const server = manager.getServerForFile(file.filePath)
    if (!server) throw new Error(`No trusted LSP server is registered for ${path.extname(file.filePath) || 'this file type'}`)
    const stat = await fs.stat(file.filePath)
    if (!stat.isFile()) throw new Error('LSP navigation requires a regular text file')
    if (stat.size > maxDocumentBytes) throw new Error(`LSP document exceeded ${maxDocumentBytes} bytes`)
    const bytes = await fs.readFile(file.filePath)
    let content: string
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
    catch { throw new Error('LSP navigation requires a valid UTF-8 text file') }
    const previous = documents.get(file.uri)
    if (!previous || previous.server !== server || previous.generation !== server.generation || previous.content !== content || server.state !== 'running') {
      await syncFile(file.filePath, content, { signal, waitForDiagnostics: false })
    }
    const state = documents.get(file.uri)
    if (!state || state.server !== server || state.generation !== server.generation || server.state !== 'running') {
      throw new Error(`LSP server '${server.id}' could not synchronize this document`)
    }
    return { serverId: server.id, filePath: file.filePath, uri: file.uri, generation: state.generation, version: state.version, content: state.content }
  }

  function protocolPosition(document: LspPreparedDocument, position: LspNavigationPosition): { line: number; character: number } {
    if (!Number.isSafeInteger(position.line) || position.line < 1 || !Number.isSafeInteger(position.character) || position.character < 1) {
      throw new Error('LSP position requires 1-based positive integer line and character values')
    }
    const lines = document.content.split(/\r\n|\n|\r/)
    if (position.line > lines.length) throw new Error(`Line ${position.line} is outside ${document.filePath} (${lines.length} lines)`)
    const line = lines[position.line - 1]!
    // LSP uses UTF-16 code units; JavaScript string.length follows that model.
    if (position.character > line.length + 1) throw new Error(`Character ${position.character} is outside line ${position.line} (${line.length + 1} positions)`)
    return { line: position.line - 1, character: position.character - 1 }
  }

  async function definition(filePath: string, position: LspNavigationPosition, signal?: AbortSignal): Promise<LspNavigationLocation[]> {
    const document = await prepareDocument(filePath, signal)
    const server = manager.get(document.serverId)!
    if (!capabilityEnabled(server.capabilities?.definitionProvider)) throw new Error(`LSP server '${server.id}' does not support textDocument/definition`)
    const result = await server.request('textDocument/definition', {
      textDocument: { uri: document.uri }, position: protocolPosition(document, position),
    }, { signal })
    const locations = normalizeNavigationLocations(result, server.id, workspaceRoot)
    rememberNavigation('definition', document, symbolAt(document, position), locations)
    return locations
  }

  async function references(filePath: string, position: LspNavigationPosition, includeDeclaration = true, signal?: AbortSignal): Promise<LspNavigationLocation[]> {
    const document = await prepareDocument(filePath, signal)
    const server = manager.get(document.serverId)!
    if (!capabilityEnabled(server.capabilities?.referencesProvider)) throw new Error(`LSP server '${server.id}' does not support textDocument/references`)
    const result = await server.request('textDocument/references', {
      textDocument: { uri: document.uri }, position: protocolPosition(document, position), context: { includeDeclaration: includeDeclaration !== false },
    }, { signal })
    const locations = normalizeNavigationLocations(result, server.id, workspaceRoot)
    rememberNavigation('references', document, symbolAt(document, position), locations)
    return locations
  }

  async function documentSymbols(filePath: string, signal?: AbortSignal): Promise<LspNavigationSymbol[]> {
    const document = await prepareDocument(filePath, signal)
    const server = manager.get(document.serverId)!
    if (!capabilityEnabled(server.capabilities?.documentSymbolProvider)) throw new Error(`LSP server '${server.id}' does not support textDocument/documentSymbol`)
    const result = await server.request('textDocument/documentSymbol', { textDocument: { uri: document.uri } }, { signal })
    const symbols = normalizeNavigationSymbols(result, server.id, document.uri, workspaceRoot)
    rememberSymbols(symbols)
    return symbols
  }

  async function workspaceSymbols(query: string, maxResults = 100, signal?: AbortSignal): Promise<LspNavigationSymbol[]> {
    if (typeof query !== 'string' || query.trim().length < 1 || query.length > 500) throw new Error('Workspace symbol query must contain 1 to 500 characters')
    const limit = Number.isSafeInteger(maxResults) ? Math.max(1, Math.min(100, maxResults)) : 100
    const registered = manager.list()
    if (!registered.length) throw new Error('No trusted LSP servers are registered for this workspace')
    // Registration is caller-authorized and inert. An explicit workspace-symbol
    // query is the operation that starts those registered servers lazily.
    const outcomes = await settledMapLimit(registered, MAX_WORKSPACE_SYMBOL_SERVER_CONCURRENCY, async snapshot => {
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('LSP workspace symbol search cancelled')
      const server = await manager.start(snapshot.id)
      if (!capabilityEnabled(server.capabilities?.workspaceSymbolProvider)) return []
      const value = await server.request('workspace/symbol', { query: query.trim() }, { signal })
      return normalizeNavigationSymbols(value, server.id, undefined, workspaceRoot)
    })
    const results = outcomes.flatMap(outcome => outcome.status === 'fulfilled' ? outcome.value : [])
    if (!results.length) {
      const failures = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected')
      const started = registered.filter(snapshot => manager.get(snapshot.id)?.state === 'running')
      const supported = started.filter(snapshot => capabilityEnabled(manager.get(snapshot.id)?.capabilities?.workspaceSymbolProvider))
      if (failures.length && supported.length === 0) throw new Error(`Workspace symbol search failed: ${failures.map(item => asErrorMessage(item.reason)).join('; ')}`)
      if (!supported.length) throw new Error('No registered LSP server advertises workspace/symbol support')
    }
    const visible = results.slice(0, limit)
    rememberSymbols(visible)
    return visible
  }

  function retrievalEvidence(scopePaths: string[] = []): LspRetrievalEvidence {
    const scopes = scopePaths.map(scope => path.resolve(workspaceRoot, scope))
    const isVisible = (filePath: string) => within(workspaceRoot, filePath) && (!scopes.length || scopes.some(scope => within(scope, filePath)))
    const symbols = [...observedSymbols.values()].filter(item => isVisible(item.filePath)).slice(-MAX_RETRIEVAL_SYMBOLS)
    const navigation = observedNavigation.filter(item => isVisible(item.sourceFilePath)).map(item => ({
      ...item,
      targetFilePaths: item.targetFilePaths.filter(isVisible),
    })).slice(-MAX_RETRIEVAL_NAVIGATION)
    const diagnosticSnapshots = [...documents.values()]
      .filter(state => isVisible(state.filePath))
      .map(state => tracker.status(state.diagnosticKey))
      .filter(snapshot => snapshot.diagnostics.length > 0 && ['failed', 'provisional', 'clean'].includes(snapshot.status))
      .slice(-64)
    const diagnostics: LspRetrievalDiagnostic[] = diagnosticSnapshots.map(snapshot => ({
      serverId: snapshot.serverId,
      filePath: snapshot.filePath,
      status: snapshot.status,
      errorCount: snapshot.errorCount,
      warningCount: snapshot.warningCount,
      diagnostics: snapshot.diagnostics.slice(0, 8).map(item => {
        const range = isRecord(item.range) ? item.range : undefined
        const start = range && isRecord(range.start) ? range.start : undefined
        return {
          message: item.message.slice(0, 400),
          ...(typeof item.severity === 'number' ? { severity: item.severity } : {}),
          ...(start && Number.isSafeInteger(start.line) && Number(start.line) >= 0 ? { line: Number(start.line) + 1 } : {}),
          ...(item.source ? { source: item.source.slice(0, 96) } : {}),
          ...(item.code === undefined ? {} : { code: item.code }),
        }
      }),
      ...(snapshot.lastPublicationAt === undefined ? {} : { publishedAt: snapshot.lastPublicationAt }),
    }))
    return { symbols, diagnostics, navigation }
  }

  function diagnostics(filePath?: string): LspDiagnosticSnapshot[] {
    if (filePath) {
      const resolved = path.resolve(workspaceRoot, filePath)
      const state = [...documents.values()].find(item => item.filePath === resolved || item.filePath === path.resolve(resolved))
      return state ? [tracker.status(state.diagnosticKey)] : []
    }
    return [...documents.values()].map(state => tracker.status(state.diagnosticKey)).sort((a, b) => a.filePath.localeCompare(b.filePath))
  }

  async function shutdown(): Promise<void> {
    if (shuttingDown) return
    shuttingDown = true
    for (const unsubscribe of subscriptions.values()) unsubscribe()
    subscriptions.clear()
    const open = [...documents.values()]
    documents.clear()
    observedSymbols.clear()
    observedNavigation.splice(0, observedNavigation.length)
    reportedDiagnosticFingerprints.clear()
    await Promise.all(open.map(async state => {
      if (state.server.state === 'running' && state.server.generation === state.generation && syncCapabilities(state.server).openClose) {
        await state.server.notify('textDocument/didClose', { textDocument: { uri: state.uri } }).catch(() => undefined)
      }
      tracker.cancel(state.diagnosticKey, 'LSP document coordinator shut down')
    }))
    await manager.shutdown()
  }

  return { manager, registerServer, syncFile, prepareDocument, definition, references, documentSymbols, workspaceSymbols, retrievalEvidence, saveFile, closeFile, afterMutation, collectDiagnosticUpdates, diagnostics, shutdown }
}
