import type {
  ApiCommand,
  ApiEvent,
  ApiCommandResult,
  AgentSummary,
  ChatMessage,
  ChatImageAttachment,
  ChatDocumentAttachment,
  CommandSummary,
  ModelProfile,
  PromptResult,
  RuntimeStatus,
  ServerInfo,
  SessionHistory,
  SessionMeta,
  SessionSnapshot,
  SessionStatus,
  SkillSummary,
  TaskEvent,
  TaskRecord,
  SubagentWorkspace,
  ToolSummary,
  QueuedPrompt,
  ProviderCredentialList,
  ProviderCredentialDetail,
  ProviderCredentialAudit,
  ProviderProfileCatalog,
  ProviderProfileWrite,
  ProviderManageApproval,
  ProviderOAuthAttempt,
  ProviderOAuthComplete,
  ProviderDeviceCodeAttempt,
  ProviderCommandAuthAttempt,
  ProviderModelDiscovery,
  GoogleVertexEmbeddingsRequest,
  GoogleVertexImagesRequest,
  GoogleVertexControlRequest,
  GoogleVertexImageFile,
  PublicProviderCatalog,
  KnowledgeBackupsResponse,
  KnowledgeDerivedResponse,
  KnowledgeExportBundle,
  KnowledgeImportOptions,
  KnowledgeImportResult,
  KnowledgeInvalidationReport,
  KnowledgeKind,
  KnowledgeListResponse,
  KnowledgeRecordResponse,
  KnowledgeRollbackResponse,
  SaveKnowledgeInput,
} from '../protocol/api.js'
import type { ProviderCredentialAccount } from '../providers/credentials.js'
import { apiPath } from '../protocol/api.js'
import type { CommandKind, CommandReceipt, InteractionRequestState, ReconnectRequest, DurableSequence } from '../protocol/types.js'

export type ClientOptions = {
  baseUrl: string
  token?: string
  headers?: HeadersInit
  clientId?: string
  fetch?: typeof fetch
}

export type PromptOptions = {
  stream?: boolean
  mode?: string
  autonomous?: boolean
  orchestration?: 'swarm' | 'teamwork' | 'review' | 'init'
  goal?: { action: 'start' | 'resume'; maxRounds?: number }
  agent?: string
  skill?: string
  images?: ChatImageAttachment[]
  documents?: ChatDocumentAttachment[]
}

export type SseFrame = { event: string; data: unknown }
export type EventStreamConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'closed'
export type EventStreamOptions = {
  onConnectionState?: (state: EventStreamConnectionState, detail?: { attempt: number; error?: string }) => void
  signal?: AbortSignal
  reconnect?: boolean
  maxRetries?: number
  initialRetryDelayMs?: number
  maxRetryDelayMs?: number
  /** Maximum time without an SSE frame before aborting and reconnecting. Set to 0 to disable. Defaults to 45 seconds. */
  idleTimeoutMs?: number
}

export type CommandOptions = {
  commandId?: string
  expectedSequence?: DurableSequence
  expectedRevision?: string
}

export type EnqueueOptions = CommandOptions & {
  mode?: string
  autonomous?: boolean
  orchestration?: 'swarm' | 'teamwork' | 'review' | 'init'
  agent?: string
  skill?: string
}

export class TermAgentError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) {
    super(message)
    this.name = 'TermAgentError'
  }
}

function randomId(prefix: string): string {
  try {
    const value = globalThis.crypto?.randomUUID?.()
    if (value) return `${prefix}_${value}`
  } catch {}
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`
}

function clampCursor(value: number): number {
  return Math.max(0, Number.isSafeInteger(value) ? value : Math.floor(Number(value) || 0))
}

async function* decodeSse(response: Response): AsyncGenerator<SseFrame> {
  if (!response.body) throw new Error('Server returned no event stream')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let carry = ''

  const parseFrame = (frame: string): SseFrame | undefined => {
    let event = 'message'
    const dataLines: string[] = []
    for (const rawLine of frame.replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n')) {
      if (rawLine.startsWith(':')) continue
      if (rawLine.startsWith('event:')) event = rawLine.slice(6).trim()
      else if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).replace(/^ /, ''))
    }
    if (!dataLines.length) return undefined
    const raw = dataLines.join('\n')
    try { return { event, data: JSON.parse(raw) } } catch { return { event, data: raw } }
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      carry += decoder.decode(value, { stream: true })
      let boundaryMatch = /\r\n\r\n|\n\n|\r\r/.exec(carry)
      while (boundaryMatch) {
        const frame = carry.slice(0, boundaryMatch.index)
        carry = carry.slice(boundaryMatch.index + boundaryMatch[0].length)
        const parsed = parseFrame(frame)
        if (parsed) yield parsed
        boundaryMatch = /\r\n\r\n|\n\n|\r\r/.exec(carry)
      }
    }
    carry += decoder.decode()
    if (carry.trim()) {
      const parsed = parseFrame(carry)
      if (parsed) yield parsed
    }
  } finally {
    try { await reader.cancel() } catch {}
  }
}

const DEFAULT_EVENT_STREAM_IDLE_TIMEOUT_MS = 45_000

type AttemptAbortController = {
  controller: AbortController
  dispose: () => void
}

function createAttemptAbortController(parent?: AbortSignal): AttemptAbortController {
  const controller = new AbortController()
  const forwardAbort = () => controller.abort(parent?.reason)
  if (parent?.aborted) forwardAbort()
  else parent?.addEventListener('abort', forwardAbort, { once: true })
  return {
    controller,
    dispose: () => parent?.removeEventListener('abort', forwardAbort),
  }
}

function configuredIdleTimeoutMs(value?: number): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_EVENT_STREAM_IDLE_TIMEOUT_MS
  return Math.max(0, Math.floor(value))
}

async function nextSseFrame(
  iterator: AsyncIterator<SseFrame>,
  timeoutMs: number,
  onTimeout: (error: Error) => void,
): Promise<IteratorResult<SseFrame>> {
  if (timeoutMs <= 0) return await iterator.next()

  let timer: ReturnType<typeof setTimeout> | undefined
  const idle = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`No SSE frame received within ${timeoutMs}ms`)
      error.name = 'EventStreamIdleError'
      onTimeout(error)
      reject(error)
    }, timeoutMs)
  })
  try {
    return await Promise.race([iterator.next(), idle])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function* decodeSseWithIdleTimeout(
  response: Response,
  timeoutMs: number,
  onTimeout: (error: Error) => void,
): AsyncGenerator<SseFrame> {
  const iterator = decodeSse(response)[Symbol.asyncIterator]()
  try {
    while (true) {
      const next = await nextSseFrame(iterator, timeoutMs, onTimeout)
      if (next.done) return
      yield next.value
    }
  } finally {
    await iterator.return?.(undefined)
  }
}

export const CLIENT_ROUTE_IDS = [
  'pair', 'device.get', 'device.revoke', 'device.provider-manage.request', 'device.provider-manage.approve',
  'provider.credentials.list', 'provider.credentials.get', 'provider.credentials.audit', 'provider.credentials.create',
  'provider.credentials.update', 'provider.credentials.revoke', 'provider.credentials.remove',
  'provider.oauth.start', 'provider.oauth.status', 'provider.oauth.complete', 'provider.oauth.cancel',
  'provider.device-code.start', 'provider.device-code.status', 'provider.device-code.cancel',
  'provider.command-auth.start', 'provider.command-auth.status', 'provider.command-auth.cancel',
  'provider-profiles.list', 'provider-aws-profiles.list', 'provider-profile-models.list', 'provider-profile-vertex-embeddings.create', 'provider-profile-vertex-images.create', 'provider-profile-vertex-image.get', 'provider-profile-vertex-control.execute', 'provider-catalog.list', 'provider-catalog.models.list', 'provider-profiles.save', 'provider-profiles.remove', 'provider-profiles.activate', 'provider-profiles.attach',
  'health', 'info', 'status', 'commands', 'sessions.list', 'sessions.create', 'session.get',
  'session.history', 'session.messages', 'session.events', 'session.events.stream', 'session.status',
  'session.diff', 'session.context', 'session.snapshot', 'session.permissions', 'session.permission.resolve',
  'session.questions', 'session.question.resolve', 'session.todo', 'session.queue', 'session.queue.enqueue',
  'session.queue.mutate', 'session.prompt', 'session.command', 'session.checkpoints', 'session.checkpoint.create',
  'session.checkpoint.restore', 'session.checkpoint.branch', 'tasks.list', 'task.get', 'task.events', 'task.events.stream',
  'task.output', 'task.cancel', 'task.resume', 'task.send', 'subagents.list', 'tools.list', 'models.list', 'agents.list',
  'skills.list', 'skills.discover', 'skills.install', 'plugins.list', 'mcp.list', 'mcp.prompts.list', 'mcp.prompts.get', 'mcp.resources.subscriptions', 'mcp.resources.updates', 'mcp.resources.subscribe', 'mcp.resources.unsubscribe', 'mcp.add', 'mcp.remove', 'mcp.connect', 'mcp.disconnect', 'mcp.reconnect',
  'mcp.oauth.start', 'mcp.oauth.status', 'mcp.oauth.complete', 'mcp.oauth.cancel',
] as const

export class TermAgentClient {
  private readonly root: string
  private readonly token?: string
  private readonly clientId: string
  private readonly baseHeaders: Headers
  private readonly http: typeof fetch

  constructor(options: ClientOptions) {
    this.root = options.baseUrl.replace(/\/$/, '')
    this.token = options.token
    this.clientId = options.clientId || randomId('client')
    this.baseHeaders = new Headers(options.headers)
    // Native browser fetch requires its Window/global receiver in some browsers.
    // Store a bound default so later calls through `this.http(...)` cannot throw
    // "Illegal invocation" in mobile browsers. Custom fetch adapters stay untouched.
    this.http = options.fetch || globalThis.fetch.bind(globalThis)
  }

  getClientId(): string { return this.clientId }

  private headers(init?: HeadersInit, accept = 'application/json'): Headers {
    const headers = new Headers(this.baseHeaders)
    if (init) new Headers(init).forEach((value, key) => headers.set(key, value))
    if (!headers.has('accept')) headers.set('accept', accept)
    if (this.token) headers.set('authorization', `Bearer ${this.token}`)
    return headers
  }

  private async request<T>(pathname: string, init: RequestInit = {}): Promise<T> {
    const headers = this.headers(init.headers)
    const response = await this.http(`${this.root}${pathname}`, { ...init, headers })
    const raw = await response.text()
    let data: unknown = raw
    try { data = raw ? JSON.parse(raw) : undefined } catch {}
    if (!response.ok) {
      const record = data && typeof data === 'object' ? data as Record<string, unknown> : undefined
      throw new TermAgentError(
        String(record?.error || record?.message || data || response.statusText || 'Request failed'),
        response.status,
        typeof record?.code === 'string' ? record.code : undefined,
      )
    }
    return data as T
  }

  private json<T>(pathname: string, method: 'POST' | 'PATCH', body: unknown): Promise<T> {
    return this.request<T>(pathname, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  }
  private remove<T>(pathname: string): Promise<T> { return this.request<T>(pathname, { method: 'DELETE', headers: { 'content-type': 'application/json' } }) }

  pair(code: string, deviceName = 'TermAgent Web'): Promise<{ token: string; device: Record<string, unknown>; scope: 'workspace' }> {
    return this.json(apiPath.pair(), 'POST', { code, deviceName })
  }
  getDevice(): Promise<{ authType: string; device?: Record<string, unknown> }> { return this.request(apiPath.device()) }
  revokeDevice(): Promise<{ revoked: boolean }> { return this.json(apiPath.revokeDevice(), 'POST', {}) }
  requestProviderManageApproval(): Promise<ProviderManageApproval> { return this.json(apiPath.requestProviderManageApproval(), 'POST', {}) }
  approveProviderManageApproval(code: string): Promise<{ device: Record<string, unknown> }> { return this.json(apiPath.approveProviderManageApproval(), 'POST', { code }) }
  listProviderCredentials(providerId?: string): Promise<ProviderCredentialList> { return this.request(apiPath.providerCredentials(providerId)) }
  getProviderCredential(id: string): Promise<ProviderCredentialDetail> { return this.request(apiPath.providerCredential(id)) }
  listProviderCredentialAudit(after?: number, limit?: number): Promise<ProviderCredentialAudit> { return this.request(apiPath.providerCredentialAudit(after, limit)) }
  createProviderCredential(input: { providerId: string; value: string; label?: string; expiresAt?: number }): Promise<{ account: ProviderCredentialAccount }> { return this.json(apiPath.providerCredentials(), 'POST', input) }
  updateProviderCredential(id: string, updates: { label?: string; expiresAt?: number | null }): Promise<{ account: ProviderCredentialAccount }> { return this.json(apiPath.providerCredential(id), 'PATCH', updates) }
  revokeProviderCredential(id: string): Promise<{ account: ProviderCredentialAccount }> { return this.json(apiPath.revokeProviderCredential(id), 'POST', {}) }
  removeProviderCredential(id: string): Promise<{ removed: boolean }> { return this.remove(apiPath.providerCredential(id)) }
  listMCPServers(): Promise<{ servers: import('../protocol/api.js').MCPServerSummary[] }> { return this.request(apiPath.mcpServers()) }
  listMCPPromptCommands(): Promise<{ commands: import('../protocol/api.js').MCPPromptCommandSummary[] }> { return this.request(apiPath.mcpPrompts()) }
  getMCPPrompt(server: string, promptName: string, arguments_: Record<string, string> = {}): Promise<{ prompt: string }> { return this.json(apiPath.mcpPrompt(), 'POST', { server, promptName, arguments: arguments_ }) }
  listMCPResourceSubscriptions(): Promise<{ subscriptions: import('../protocol/api.js').MCPResourceSubscriptionSummary[] }> { return this.request(apiPath.mcpResourceSubscriptions()) }
  listMCPResourceUpdates(after = 0, limit = 100): Promise<import('../protocol/api.js').MCPResourceUpdatePage> { return this.request(apiPath.mcpResourceUpdates(after, limit)) }
  subscribeMCPResource(server: string, uri: string): Promise<{ subscription: import('../protocol/api.js').MCPResourceSubscriptionSummary }> { return this.json(apiPath.mcpResourceSubscription(server, 'subscribe'), 'POST', { uri }) }
  unsubscribeMCPResource(server: string, uri: string): Promise<{ subscription: import('../protocol/api.js').MCPResourceSubscriptionSummary }> { return this.json(apiPath.mcpResourceSubscription(server, 'unsubscribe'), 'POST', { uri }) }
  addMCPServer(name: string, config: import('../protocol/api.js').MCPServerDraft): Promise<{ server: import('../protocol/api.js').MCPServerSummary }> { return this.json(apiPath.mcpServers(), 'POST', { name, config }) }
  connectMCPServer(name: string): Promise<{ server: import('../protocol/api.js').MCPServerSummary }> { return this.json(apiPath.mcpServerAction(name, 'connect'), 'POST', {}) }
  disconnectMCPServer(name: string): Promise<{ server: import('../protocol/api.js').MCPServerSummary }> { return this.json(apiPath.mcpServerAction(name, 'disconnect'), 'POST', {}) }
  reconnectMCPServer(name: string): Promise<{ server: import('../protocol/api.js').MCPServerSummary }> { return this.json(apiPath.mcpServerAction(name, 'reconnect'), 'POST', {}) }
  removeMCPServer(name: string): Promise<{ removed: boolean }> { return this.remove(apiPath.mcpServer(name)) }
  startMCPOAuth(name: string): Promise<import('../protocol/api.js').MCPOAuthAttempt> { return this.json(apiPath.mcpOAuth(name), 'POST', {}) }
  getMCPOAuthAttempt(name: string, id: string): Promise<import('../protocol/api.js').MCPOAuthAttempt> { return this.request(apiPath.mcpOAuthAttempt(name, id)) }
  completeMCPOAuth(name: string, id: string, redirectUrl: string): Promise<{ server: import('../protocol/api.js').MCPServerSummary }> { return this.json(apiPath.completeMCPOAuth(name, id), 'POST', { redirectUrl }) }
  cancelMCPOAuth(name: string, id: string): Promise<{ cancelled: boolean }> { return this.request(apiPath.mcpOAuthAttempt(name, id), { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: '{}' }) }
  listProviderProfiles(): Promise<ProviderProfileCatalog> { return this.request(apiPath.providerProfiles()) }
  listAwsProfiles(signal?: AbortSignal): Promise<{ profiles: string[] }> { return this.request(apiPath.awsProfiles(), { signal }) }
  discoverProviderModels(name: string, refresh = false, signal?: AbortSignal): Promise<ProviderModelDiscovery> { return this.request(apiPath.discoverProviderModels(name, refresh), { signal }) }
  googleVertexEmbeddings(name: string, input: GoogleVertexEmbeddingsRequest, signal?: AbortSignal): Promise<{ model: string; dimensions: number; embeddings: number[][]; statistics?: Array<{ tokenCount?: number; truncated?: boolean }> }> {
    return this.request(apiPath.googleVertexEmbeddings(name), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input), signal })
  }
  googleVertexImages(name: string, input: GoogleVertexImagesRequest, signal?: AbortSignal): Promise<{ model: string; images: GoogleVertexImageFile[] }> {
    return this.request(apiPath.googleVertexImages(name), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input), signal })
  }
  async googleVertexImage(name: string, file: string, signal?: AbortSignal): Promise<Blob> {
    const response = await this.http(`${this.root}${apiPath.googleVertexImage(name, file)}`, {
      headers: this.headers({ accept: 'image/*' }),
      signal,
    })
    if (!response.ok) {
      const raw = await response.text()
      let data: unknown = raw
      try { data = raw ? JSON.parse(raw) : undefined } catch {}
      const record = data && typeof data === 'object' ? data as Record<string, unknown> : undefined
      throw new TermAgentError(String(record?.error || record?.message || data || response.statusText || 'Request failed'), response.status, typeof record?.code === 'string' ? record.code : undefined)
    }
    return response.blob()
  }
  googleVertexControl(name: string, input: GoogleVertexControlRequest, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return this.request(apiPath.googleVertexControl(name), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input), signal })
  }
  getPublicProviderCatalog(options: { query?: string; offset?: number; limit?: number; refresh?: boolean } = {}, signal?: AbortSignal): Promise<PublicProviderCatalog> { return this.request(apiPath.publicProviderCatalog(options), { signal }) }
  getPublicProviderCatalogModels(providerId: string, options: { query?: string; offset?: number; limit?: number; refresh?: boolean } = {}, signal?: AbortSignal): Promise<PublicProviderCatalog> { return this.request(apiPath.publicProviderCatalogModels(providerId, options), { signal }) }
  saveProviderProfile(input: ProviderProfileWrite, existingName?: string): Promise<ProviderProfileCatalog> {
    return this.json(apiPath.providerProfiles(), 'POST', { ...input, ...(existingName ? { existingName } : {}) })
  }
  removeProviderProfile(name: string): Promise<{ removed: unknown } & ProviderProfileCatalog> { return this.remove(apiPath.providerProfile(name)) }
  activateProviderProfile(name: string): Promise<ProviderProfileCatalog> { return this.json(apiPath.activateProviderProfile(name), 'POST', {}) }
  attachProviderCredential(name: string, credentialId: string): Promise<ProviderProfileCatalog> {
    return this.json(apiPath.attachProviderCredential(name, credentialId), 'POST', {})
  }
  startProviderOAuth(profileName: string): Promise<ProviderOAuthAttempt> { return this.json(apiPath.providerOAuth(), 'POST', { profileName }) }
  getProviderOAuthAttempt(id: string): Promise<ProviderOAuthAttempt> { return this.request(apiPath.providerOAuthAttempt(id)) }
  completeProviderOAuth(id: string, redirectUrl: string): Promise<ProviderOAuthComplete> { return this.json(apiPath.completeProviderOAuth(id), 'POST', { redirectUrl }) }
  cancelProviderOAuth(id: string): Promise<{ cancelled: boolean }> { return this.remove(apiPath.providerOAuthAttempt(id)) }
  startProviderDeviceCode(profileName: string): Promise<ProviderDeviceCodeAttempt> { return this.json(apiPath.providerDeviceCode(), 'POST', { profileName }) }
  getProviderDeviceCodeAttempt(id: string): Promise<ProviderDeviceCodeAttempt> { return this.request(apiPath.providerDeviceCodeAttempt(id)) }
  cancelProviderDeviceCode(id: string): Promise<{ cancelled: boolean }> { return this.remove(apiPath.providerDeviceCodeAttempt(id)) }
  startProviderCommandAuth(profileName: string): Promise<ProviderCommandAuthAttempt> { return this.json(apiPath.providerCommandAuth(), 'POST', { profileName }) }
  getProviderCommandAuthAttempt(id: string): Promise<ProviderCommandAuthAttempt> { return this.request(apiPath.providerCommandAuthAttempt(id)) }
  cancelProviderCommandAuth(id: string): Promise<{ cancelled: boolean }> { return this.remove(apiPath.providerCommandAuthAttempt(id)) }
  info(): Promise<ServerInfo> { return this.request<ServerInfo>(apiPath.info()) }
  health(): Promise<Record<string, unknown>> { return this.request<Record<string, unknown>>(apiPath.health()) }
  status(): Promise<RuntimeStatus> { return this.request<RuntimeStatus>(apiPath.status()) }
  listCommands(): Promise<{ commands: Array<string | CommandSummary> }> { return this.request(apiPath.commands()) }
  listSessions(): Promise<{ sessions: SessionMeta[] }> { return this.request(apiPath.sessions()) }
  createSession(cwd?: string, model?: string): Promise<SessionMeta> {
    return this.json(apiPath.sessions(), 'POST', { ...(cwd ? { cwd } : {}), ...(model ? { model } : {}) })
  }
  getSession(id: string): Promise<SessionHistory> { return this.request(apiPath.session(id)) }
  getHistory(id: string): Promise<SessionHistory> { return this.request(apiPath.history(id)) }
  getMessages(id: string, after = 0, limit?: number, tail = false): Promise<{ messages: ChatMessage[]; offset: number; total: number }> { return this.request(apiPath.messages(id, clampCursor(after), limit, tail)) }
  getEvents(id: string, after = 0): Promise<{ events: ApiEvent[]; hasMore: boolean; currentSequence: DurableSequence }> { return this.request(apiPath.events(id, clampCursor(after))) }
  getSessionStatus(id: string): Promise<SessionStatus> { return this.request(apiPath.sessionStatus(id)) }
  getDiff(id: string, staged = false): Promise<unknown> { return this.request(apiPath.diff(id, staged)) }
  getContext(id: string): Promise<unknown> { return this.request(apiPath.context(id)) }
  getSnapshot(id: string): Promise<SessionSnapshot> { return this.request(apiPath.snapshot(id)) }
  listPermissions(id: string): Promise<InteractionRequestState[]> { return this.request(apiPath.permissions(id)) }
  listQuestions(id: string): Promise<InteractionRequestState[]> { return this.request(apiPath.questions(id)) }
  getTodo(id: string): Promise<unknown[]> { return this.request(apiPath.todo(id)) }
  getQueue(id: string, activeOnly = true): Promise<QueuedPrompt[]> { return this.request(`${apiPath.queue(id)}?active=${activeOnly ? '1' : '0'}`) }
  listCheckpoints(id: string): Promise<{ checkpoints: unknown[] }> { return this.request(apiPath.checkpoints(id)) }
  listTasks(): Promise<{ tasks: TaskRecord[] }> { return this.request(apiPath.tasks()) }
  listSubagents(sessionId: string): Promise<SubagentWorkspace> { return this.request(apiPath.subagents(sessionId)) }
  getTask(id: string): Promise<TaskRecord> { return this.request(apiPath.task(id)) }
  getTaskEvents(id: string, limit?: number, after?: number): Promise<TaskEvent[]> { return this.request(apiPath.taskEvents(id, limit, after)) }
  getTaskOutput(id: string, maxBytes = 20_000, tail = true): Promise<string> {
    return this.request(`${apiPath.taskOutput(id)}?maxBytes=${Math.max(1, Math.floor(maxBytes))}&tail=${tail ? '1' : '0'}`)
  }
  listTools(): Promise<{ tools: ToolSummary[] }> { return this.request(apiPath.tools()) }
  listModels(): Promise<{ active: { provider: string; model: string }; profiles: ModelProfile[]; routing: Record<string, unknown>; smartRouting: Record<string, unknown> }> { return this.request(apiPath.models()) }
  listAgents(): Promise<{ builtin: string[]; custom: AgentSummary[] }> { return this.request(apiPath.agents()) }
  listSkills(): Promise<{ skills: SkillSummary[] }> { return this.request(apiPath.skills()) }
  discoverSkills(query = '', refresh = false): Promise<{ skills: Array<{ id: string; skillId: string; name: string; source: string; installs: number; description?: string; url?: string }>; source: string; fetchedAt: number; cached: boolean; error?: string }> {
    return this.request(apiPath.skillsDiscover(query, refresh))
  }
  installSkill(input: { source: string; skillId: string; name?: string; scope?: 'project' | 'user' }): Promise<{ installed: Record<string, unknown>; skills: SkillSummary[] }> {
    return this.json(apiPath.skillsInstall(), 'POST', input)
  }
  listPlugins(): Promise<{ packages: Array<Record<string, unknown>>; errors: Array<{ path: string; error: string }>; installed: Record<string, unknown>; marketplaces: Record<string, unknown> }> {
    return this.request(apiPath.plugins())
  }

  async *streamEvents(id: string, after = 0, options: EventStreamOptions = {}): AsyncGenerator<SseFrame> {
    let cursor = clampCursor(after)
    let retries = 0
    let attempt = 0
    let connectedOnce = false
    const reconnect = options.reconnect !== false
    const maxRetries = options.maxRetries === undefined ? Infinity : Math.max(0, Math.floor(options.maxRetries))
    const initialDelay = Math.max(0, options.initialRetryDelayMs ?? 250)
    const maxDelay = Math.max(initialDelay, options.maxRetryDelayMs ?? 5_000)
    const idleTimeoutMs = configuredIdleTimeoutMs(options.idleTimeoutMs)
    const notify = (state: EventStreamConnectionState, error?: unknown) => {
      try {
        options.onConnectionState?.(state, {
          attempt,
          ...(error === undefined ? {} : { error: error instanceof Error ? error.message : String(error) }),
        })
      } catch {
        // Observability hooks must never break the event transport.
      }
    }

    try {
      while (true) {
        if (options.signal?.aborted) return
        attempt += 1
        notify(connectedOnce ? 'reconnecting' : 'connecting')
        const headers = this.headers({ accept: 'text/event-stream' }, 'text/event-stream')
        const request = createAttemptAbortController(options.signal)
        try {
          const response = await this.http(`${this.root}${apiPath.eventStream(id, cursor)}`, {
            headers,
            signal: request.controller.signal,
          })
          if (!response.ok) {
            const raw = await response.text()
            let data: unknown = raw
            try { data = raw ? JSON.parse(raw) : undefined } catch {}
            const record = data && typeof data === 'object' ? data as Record<string, unknown> : undefined
            throw new TermAgentError(String(record?.error || record?.message || raw || response.statusText), response.status, typeof record?.code === 'string' ? record.code : undefined)
          }
          connectedOnce = true
          notify('connected')
          for await (const frame of decodeSseWithIdleTimeout(
            response,
            idleTimeoutMs,
            error => request.controller.abort(error),
          )) {
            if (frame.event === 'event' && frame.data && typeof frame.data === 'object') {
              const event = frame.data as Partial<ApiEvent>
              if (event.durable === true && typeof event.sequence === 'number') cursor = event.sequence as DurableSequence
            } else if (frame.event === 'ready' && frame.data && typeof frame.data === 'object') {
              const ready = frame.data as { currentSequence?: number; replayAfter?: number }
              if (typeof ready.replayAfter === 'number') cursor = Math.max(cursor, ready.replayAfter) as DurableSequence
            }
            // A ready/connection frame only proves that the HTTP request opened.
            // Durable/live events and heartbeats prove that the stream is still making progress.
            if (frame.event === 'event' || frame.event === 'live' || frame.event === 'heartbeat') retries = 0
            yield frame
            if (frame.event === 'error') return
          }
          if (!reconnect || options.signal?.aborted) return
          const ended = new Error('Event stream ended without closing the client')
          notify('reconnecting', ended)
        } catch (error) {
          if (options.signal?.aborted) return
          if (error instanceof TermAgentError && error.status < 500) throw error
          if (!reconnect) throw error
          notify('reconnecting', error)
        } finally {
          request.dispose()
          request.controller.abort()
        }

        if (!reconnect || options.signal?.aborted) return
        if (Number.isFinite(maxRetries) && retries >= maxRetries) return
        const delay = Math.min(maxDelay, initialDelay * 2 ** retries)
        retries += 1
        await this.delay(delay, options.signal)
      }
    } finally {
      notify('closed')
    }
  }

  async *streamTaskEvents(id: string, after = 0, options: EventStreamOptions = {}): AsyncGenerator<SseFrame> {
    let cursor = clampCursor(after)
    let retries = 0
    const reconnect = options.reconnect !== false
    const maxRetries = options.maxRetries === undefined ? Infinity : Math.max(0, Math.floor(options.maxRetries))
    const initialDelay = Math.max(0, options.initialRetryDelayMs ?? 250)
    const maxDelay = Math.max(initialDelay, options.maxRetryDelayMs ?? 5_000)
    const idleTimeoutMs = configuredIdleTimeoutMs(options.idleTimeoutMs)

    while (true) {
      if (options.signal?.aborted) return
      const headers = this.headers({ accept: 'text/event-stream' }, 'text/event-stream')
      const request = createAttemptAbortController(options.signal)
      let ended = false
      try {
        const response = await this.http(`${this.root}${apiPath.taskEventStream(id, cursor)}`, {
          headers,
          signal: request.controller.signal,
        })
        if (!response.ok) {
          const raw = await response.text()
          let data: unknown = raw
          try { data = raw ? JSON.parse(raw) : undefined } catch {}
          const record = data && typeof data === 'object' ? data as Record<string, unknown> : undefined
          throw new TermAgentError(String(record?.error || record?.message || raw || response.statusText), response.status, typeof record?.code === 'string' ? record.code : undefined)
        }
        for await (const frame of decodeSseWithIdleTimeout(
          response,
          idleTimeoutMs,
          error => request.controller.abort(error),
        )) {
          ended = true
          if (frame.event === 'event' && frame.data && typeof frame.data === 'object') {
            const event = frame.data as Partial<TaskEvent>
            if (typeof event.seq === 'number') cursor = Math.max(cursor, event.seq)
          } else if (frame.event === 'ready' && frame.data && typeof frame.data === 'object') {
            const ready = frame.data as { replayAfter?: number }
            if (typeof ready.replayAfter === 'number') cursor = Math.max(cursor, ready.replayAfter)
          }
          if (frame.event === 'event' || frame.event === 'heartbeat') retries = 0
          yield frame
          if (frame.event === 'error') return
        }
        if (!reconnect || options.signal?.aborted) return
      } catch (error) {
        if (options.signal?.aborted) return
        if (error instanceof TermAgentError && error.status < 500) throw error
        if (!reconnect) throw error
      } finally {
        request.dispose()
        request.controller.abort()
      }

      if (!reconnect || options.signal?.aborted) return
      if (Number.isFinite(maxRetries) && retries >= maxRetries) return
      const delay = Math.min(maxDelay, initialDelay * 2 ** retries)
      retries += 1
      await this.delay(delay, options.signal)
      if (ended && delay === 0) continue
    }
  }

  private async delay(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0 || signal?.aborted) return
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        settled = true
        signal?.removeEventListener('abort', abort)
        resolve()
      }, ms)
      const abort = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        reject(new DOMException('Aborted', 'AbortError'))
      }
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  async prompt(id: string, prompt: string, options: Omit<PromptOptions, 'stream'> = {}): Promise<PromptResult> {
    return this.json(apiPath.prompt(id), 'POST', { prompt, ...options, stream: false })
  }

  async *streamPrompt(id: string, prompt: string, options: Omit<PromptOptions, 'stream'> = {}, streamOptions: { signal?: AbortSignal } = {}): AsyncGenerator<SseFrame> {
    const headers = this.headers({ 'content-type': 'application/json', accept: 'text/event-stream' }, 'text/event-stream')
    const response = await this.http(`${this.root}${apiPath.prompt(id)}`, {
      method: 'POST', headers, body: JSON.stringify({ prompt, ...options, stream: true }), signal: streamOptions.signal,
    })
    if (!response.ok) {
      const raw = await response.text()
      let data: unknown = raw
      try { data = raw ? JSON.parse(raw) : undefined } catch {}
      const record = data && typeof data === 'object' ? data as Record<string, unknown> : undefined
      throw new TermAgentError(String(record?.error || record?.message || raw || response.statusText), response.status, typeof record?.code === 'string' ? record.code : undefined)
    }
    for await (const frame of decodeSse(response)) yield frame
  }

  command(sessionId: string, kind: CommandKind, payload: Record<string, unknown> = {}, options: CommandOptions = {}): Promise<ApiCommandResult> {
    const command: ApiCommand = {
      version: 1,
      commandId: options.commandId || randomId('cmd'),
      clientId: this.clientId,
      sessionId,
      issuedAt: Date.now(),
      ...(options.expectedSequence === undefined ? {} : { expectedSequence: options.expectedSequence }),
      ...(options.expectedRevision === undefined ? {} : { expectedRevision: options.expectedRevision }),
      kind,
      payload,
    }
    return this.json(apiPath.commandsForSession(sessionId), 'POST', command)
  }

  enqueue(id: string, prompt: string, options: EnqueueOptions = {}) {
    const { mode, autonomous, orchestration, agent, skill, ...commandOptions } = options
    return this.command(id, 'session.queue', {
      prompt,
      ...(mode ? { mode } : {}),
      ...(autonomous === undefined ? {} : { autonomous }),
      ...(orchestration ? { orchestration } : {}),
      ...(agent ? { agent } : {}),
      ...(skill ? { skill } : {}),
    }, commandOptions)
  }
  editQueue(id: string, queueId: string, prompt: string, options?: CommandOptions) { return this.command(id, 'session.queue.edit', { queueId, prompt }, options) }
  cancelQueue(id: string, queueId: string, options?: CommandOptions) { return this.command(id, 'session.queue.cancel', { queueId }, options) }
  moveQueue(id: string, queueId: string, direction: -1 | 1, options?: CommandOptions) { return this.command(id, 'session.queue.move', { queueId, direction }, options) }
  interrupt(id: string, options?: CommandOptions) { return this.command(id, 'session.interrupt', {}, options) }
  abort(id: string, options?: CommandOptions) { return this.command(id, 'session.abort', {}, options) }
  compact(id: string, options?: CommandOptions) { return this.command(id, 'session.compact', {}, options) }
  undo(id: string, options?: CommandOptions) { return this.command(id, 'session.undo', {}, options) }
  redo(id: string, options?: CommandOptions) { return this.command(id, 'session.redo', {}, options) }
  fork(id: string, at?: number, options?: CommandOptions) { return this.command(id, 'session.fork', { ...(at === undefined ? {} : { at }) }, options) }
  resolvePermission(id: string, requestId: string, decision: 'once' | 'always' | 'deny', options?: CommandOptions) { return this.command(id, 'permission.resolve', { requestId, decision }, options) }
  answerQuestion(id: string, requestId: string, answers: string[][], options?: CommandOptions) { return this.command(id, 'question.answer', { requestId, answers }, options) }
  rejectQuestion(id: string, requestId: string, options?: CommandOptions) { return this.command(id, 'question.reject', { requestId }, options) }
  cancelQuestion(id: string, requestId: string, options?: CommandOptions) { return this.command(id, 'question.cancel', { requestId }, options) }
  async cancelTask(id: string, options?: CommandOptions) {
    const task = await this.getTask(id)
    if (!task.sessionId) throw new TermAgentError(`Task ${id} is not attached to a session`, 409)
    return this.command(task.sessionId, 'task.cancel', { taskId: id }, options)
  }
  async resumeTask(taskId: string, prompt: string, options?: CommandOptions) {
    const task = await this.getTask(taskId)
    if (!task.sessionId) throw new TermAgentError(`Task ${taskId} is not attached to a session`, 409)
    return this.command(task.sessionId, 'task.resume', { taskId, prompt }, options)
  }
  async sendTask(taskId: string, prompt: string, options?: CommandOptions) {
    const task = await this.getTask(taskId)
    if (!task.sessionId) throw new TermAgentError(`Task ${taskId} is not attached to a session`, 409)
    return this.command(task.sessionId, 'task.send', { taskId, prompt }, options)
  }

  createCheckpoint(id: string, label = 'client') { return this.json(apiPath.checkpoints(id), 'POST', { label }) }
  restoreCheckpoint(id: string, checkpointId: string) { return this.json(apiPath.checkpointRestore(id, checkpointId), 'POST', {}) }
  branchCheckpoint(id: string, checkpointId: string, restoreWorkspace = false) { return this.json(apiPath.checkpointBranch(id, checkpointId), 'POST', { restoreWorkspace }) }

  listKnowledge(options: { kind?: KnowledgeKind; includeStale?: boolean; includeInvalidated?: boolean } = {}): Promise<KnowledgeListResponse> {
    return this.request(apiPath.knowledge(options))
  }
  searchKnowledge(query: string, options: { kind?: KnowledgeKind; tag?: string; includeStale?: boolean; includeInvalidated?: boolean; checkDrift?: boolean; limit?: number } = {}): Promise<KnowledgeListResponse> {
    return this.request(apiPath.knowledge({ ...options, query }))
  }
  getKnowledge(id: string): Promise<KnowledgeRecordResponse> {
    return this.request(apiPath.knowledgeRecord(id))
  }
  saveKnowledge(input: SaveKnowledgeInput): Promise<KnowledgeRecordResponse> {
    return this.json(apiPath.knowledge(), 'POST', input)
  }
  invalidateKnowledge(id: string, options: { reason: string; supersededBy?: string }): Promise<KnowledgeRecordResponse> {
    return this.json(apiPath.knowledgeInvalidate(id), 'POST', options)
  }
  verifyKnowledge(id: string, options: { refreshFileRefs?: boolean } = {}): Promise<KnowledgeRecordResponse> {
    return this.json(apiPath.knowledgeVerify(id), 'POST', options)
  }
  checkKnowledgeInvalidations(): Promise<KnowledgeInvalidationReport> {
    return this.json(apiPath.knowledgeCheck(), 'POST', {})
  }
  derivedRepoFacts(): Promise<KnowledgeDerivedResponse> {
    return this.request(apiPath.knowledgeDerived())
  }
  exportKnowledge(includeInvalidated = false): Promise<KnowledgeExportBundle> {
    return this.request(apiPath.knowledgeExport(includeInvalidated))
  }
  importKnowledge(bundle: unknown, options: Pick<KnowledgeImportOptions, 'mode' | 'dryRun'> = {}): Promise<KnowledgeImportResult> {
    return this.json(apiPath.knowledgeImport(), 'POST', { bundle, ...options })
  }
  listKnowledgeBackups(): Promise<KnowledgeBackupsResponse> {
    return this.request(apiPath.knowledgeBackups())
  }
  rollbackKnowledgeImport(backupId: string): Promise<KnowledgeRollbackResponse> {
    return this.json(apiPath.knowledgeRollback(backupId), 'POST', {})
  }

  operationalHealth(): Promise<{ health: import('../runtime/health.js').DaemonHealthSnapshot; watchdog: Record<string, unknown> }> {
    return this.request(apiPath.operationalHealth())
  }
  recoverOperationalState(): Promise<import('../runtime/health.js').OperationalRecoveryResult> {
    return this.json(apiPath.operationalRecover(), 'POST', {})
  }
  listNotifications(filter: { status?: string; category?: string; projectId?: string; sessionId?: string } = {}): Promise<{ records: import('../notifications/types.js').NotificationOutboxRecord[] }> {
    return this.request(apiPath.notifications(filter))
  }
  enqueueNotification(intent: Partial<import('../notifications/types.js').NotificationIntent> & { title: string; summary: string }): Promise<{ record: import('../notifications/types.js').NotificationOutboxRecord; action: string }> {
    return this.json(apiPath.notifications(), 'POST', intent)
  }
  getNotificationPreferences(): Promise<{ preferences: import('../notifications/types.js').NotificationPreferences }> {
    return this.request(apiPath.notificationPreferences())
  }
  updateNotificationPreferences(patch: Partial<import('../notifications/types.js').NotificationPreferences>): Promise<{ preferences: import('../notifications/types.js').NotificationPreferences }> {
    return this.json(apiPath.notificationPreferences(), 'PATCH', patch)
  }
  notificationAudit(limit = 100): Promise<{ entries: import('../notifications/types.js').NotificationAuditRecord[] }> {
    return this.request(apiPath.notificationAudit(limit))
  }
  recoverOutboxClaims(): Promise<{ recoveredPending: number; markedUnknown: number }> {
    return this.json(apiPath.notificationRecover(), 'POST', {})
  }
  telegramStatus(): Promise<import('../notifications/telegram.js').TelegramCompanionStatus & { pollingActive?: boolean }> {
    return this.request(apiPath.telegramStatus())
  }
  telegramCreatePairing(): Promise<import('../notifications/telegram.js').TelegramPairingChallenge & { pollingActive?: boolean }> {
    return this.json(apiPath.telegramPair(), 'POST', {})
  }
  telegramRevoke(): Promise<{ revoked: boolean; status: import('../notifications/telegram.js').TelegramCompanionStatus & { pollingActive?: boolean } }> {
    return this.json(apiPath.telegramRevoke(), 'POST', {})
  }
  telegramDispatchPending(maxBatch = 10): Promise<import('../notifications/outbox.js').DispatchBatchSummary> {
    return this.json(apiPath.telegramDispatch(), 'POST', { maxBatch })
  }
  telegramPoll(maxUpdates = 20): Promise<{ processed: number; paired?: boolean; updates?: import('../notifications/telegram.js').TelegramInboundResult[]; status?: import('../notifications/telegram.js').TelegramCompanionStatus & { pollingActive?: boolean } }> {
    return this.json(apiPath.telegramPoll(), 'POST', { maxUpdates })
  }
  telegramConfigureToken(botToken: string, options: { verify?: boolean; clearWebhook?: boolean } = {}): Promise<{ ok: true; bot?: import('../notifications/telegram.js').TelegramBotIdentity; webhookActive: boolean; webhookUrl?: string; webhookWarning?: string; envOverrideWarning?: string; status: import('../notifications/telegram.js').TelegramCompanionStatus & { pollingActive?: boolean } }> {
    return this.json(apiPath.telegramToken(), 'POST', { botToken, ...options })
  }
  telegramClearToken(): Promise<{ removed: boolean; envTokenActive: boolean; status: import('../notifications/telegram.js').TelegramCompanionStatus & { pollingActive?: boolean } }> {
    return this.remove(apiPath.telegramToken())
  }
  telegramVerify(): Promise<{ ok: true; bot: import('../notifications/telegram.js').TelegramBotIdentity; webhookActive: boolean; webhookUrl?: string; webhookWarning?: string; status: import('../notifications/telegram.js').TelegramCompanionStatus & { pollingActive?: boolean } }> {
    return this.json(apiPath.telegramVerify(), 'POST', {})
  }
  telegramClearWebhook(): Promise<{ ok: boolean; status: import('../notifications/telegram.js').TelegramCompanionStatus & { pollingActive?: boolean } }> {
    return this.json(apiPath.telegramWebhookClear(), 'POST', {})
  }
  telegramTest(input: { title?: string; summary?: string } = {}): Promise<import('../notifications/worker.js').TelegramTestMessageResult> {
    return this.json(apiPath.telegramTest(), 'POST', input)
  }
  listSchedules(includeRemoved = false): Promise<{ schedules: import('../automation/types.js').ScheduleRecord[] }> {
    return this.request(apiPath.schedules(includeRemoved))
  }
  createSchedule(input: Record<string, unknown>): Promise<{ schedule: import('../automation/types.js').ScheduleRecord }> {
    return this.json(apiPath.schedules(), 'POST', input)
  }
  editSchedule(id: string, patch: Record<string, unknown>): Promise<{ schedule: import('../automation/types.js').ScheduleRecord }> {
    return this.json(apiPath.schedule(id), 'PATCH', patch)
  }
  pauseSchedule(id: string): Promise<{ schedule: import('../automation/types.js').ScheduleRecord }> {
    return this.json(apiPath.scheduleAction(id, 'pause'), 'POST', {})
  }
  resumeSchedule(id: string): Promise<{ schedule: import('../automation/types.js').ScheduleRecord }> {
    return this.json(apiPath.scheduleAction(id, 'resume'), 'POST', {})
  }
  removeSchedule(id: string): Promise<{ schedule: import('../automation/types.js').ScheduleRecord }> {
    return this.remove(apiPath.schedule(id))
  }
  triggerSchedule(id: string): Promise<{ entry: import('../automation/types.js').ExecutionLedgerEntry }> {
    return this.json(apiPath.scheduleAction(id, 'trigger'), 'POST', {})
  }
  admitDueSchedules(): Promise<{ admitted: import('../automation/types.js').ExecutionLedgerEntry[] }> {
    return this.json(apiPath.schedulesAdmit(), 'POST', {})
  }
  listAutomationLedger(limit = 100): Promise<{ entries: import('../automation/types.js').ExecutionLedgerEntry[] }> {
    return this.request(apiPath.schedulesLedger(limit))
  }
  getGoal(id: string): Promise<{ goal: import('../agent/goal.js').GoalState | null }> {
    return this.request(apiPath.goal(id))
  }
  pauseGoal(id: string): Promise<{ goal: import('../agent/goal.js').GoalState }> {
    return this.json(apiPath.goal(id), 'POST', { action: 'pause' })
  }
  clearGoal(id: string): Promise<{ goal: null }> {
    return this.json(apiPath.goal(id), 'POST', { action: 'clear' })
  }
  getSideThread(id: string): Promise<{ entries: import('../session/side-thread.js').SideThreadEntry[] }> {
    return this.request(apiPath.btw(id))
  }
  askSideThread(id: string, question: string): Promise<{ entry: import('../session/side-thread.js').SideThreadEntry; entries: import('../session/side-thread.js').SideThreadEntry[] }> {
    return this.json(apiPath.btw(id), 'POST', { question })
  }
  clearSideThread(id: string): Promise<{ entries: [] }> {
    return this.remove(apiPath.btw(id))
  }
  listWorktrees(): Promise<{ projectRoot: string; entries: import('../runtime/worktrees.js').WorktreeEntry[] }> {
    return this.request(apiPath.worktrees())
  }
  createWorktree(input: import('../runtime/worktrees.js').CreateWorktreeInput = {}): Promise<import('../runtime/worktrees.js').WorktreeEntry> {
    return this.json(apiPath.worktrees(), 'POST', input)
  }
  removeWorktree(input: import('../runtime/worktrees.js').RemoveWorktreeInput): Promise<{ directory: string; removed: boolean }> {
    return this.json(apiPath.worktreesRemove(), 'POST', input)
  }
  pruneWorktrees(): Promise<{ projectRoot: string; pruned: number; entries: import('../runtime/worktrees.js').WorktreeEntry[] }> {
    return this.json(apiPath.worktreesPrune(), 'POST', {})
  }
  homeMemoryStatus(): Promise<import('../context/home-memory.js').HomeMemoryStatus> {
    return this.request(apiPath.homeMemory())
  }
  homeMemoryList(scope?: string): Promise<{ entries: import('../context/home-memory.js').HomeMemoryEntry[] }> {
    return this.request(apiPath.homeMemoryList(scope))
  }
  homeMemorySearch(query: string): Promise<{ hits: import('../context/home-memory.js').HomeMemorySearchHit[] }> {
    return this.request(apiPath.homeMemorySearch(query))
  }
  homeMemoryRead(relPath: string): Promise<{ relativePath: string; content: string; truncated: boolean }> {
    return this.request(`${apiPath.homeMemoryNote()}?path=${encodeURIComponent(relPath)}`)
  }
  homeMemoryWrite(relPath: string, content: string): Promise<{ relativePath: string; bytes: number }> {
    return this.json(apiPath.homeMemoryNote(), 'POST', { path: relPath, content })
  }
  homeMemoryRemove(relPath: string): Promise<{ relativePath: string; removed: boolean }> {
    return this.remove(`${apiPath.homeMemoryNote()}?path=${encodeURIComponent(relPath)}`)
  }
  homeMemoryMaintain(force = false): Promise<{ due: boolean; initializedWatermark?: boolean; prompt?: string; rootDir: string }> {
    return this.json(apiPath.homeMemoryMaintain(), 'POST', { force })
  }
}

export type { SessionMeta, SessionHistory, SessionSnapshot, SessionStatus, RuntimeStatus, ServerInfo, ChatMessage, ApiEvent, ReconnectRequest, CommandReceipt, QueuedPrompt }
