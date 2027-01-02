import type { CommandEnvelope, CommandReceipt, EventEnvelope, InteractionRequestState, ReconciliationSnapshot, DurableSequence } from './types.js'
import type { ProviderCredentialAccount, ProviderCredentialAuditRecord } from '../providers/credentials.js'
import type { ProviderAdapterDescriptor, ProviderDescriptorCatalogEntry, ProviderModelDiscoveryStrategy } from '../providers/descriptors.js'
import type { ProviderManagerProfile, ProviderProfileDraft } from '../providers/manager.js'
import type { ProviderDiscoveredModel } from '../providers/types.js'
import type { PublicProviderCatalogResult } from '../providers/public-catalog.js'
import type {
  DerivedRepoFact,
  KnowledgeBackupSummary,
  KnowledgeExportBundle,
  KnowledgeImportOptions,
  KnowledgeImportResult,
  KnowledgeInvalidationReport,
  KnowledgeKind,
  KnowledgeRecord,
  KnowledgeSearchHit,
  SaveKnowledgeInput,
} from '../context/knowledge.js'

export type ChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  tool_call_id?: string
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string }; providerMetadata?: Record<string, unknown> }>
  name?: string
  reasoning?: string
  /** Opaque provider-signed reasoning metadata required when replaying Bedrock Claude turns. */
  reasoningSignature?: string
  /** Base64-encoded redacted reasoning payload returned by Bedrock. */
  reasoningRedactedData?: string
  /** Ordered reasoning blocks preserve provider signatures/redactions across multi-block Bedrock turns. */
  reasoningParts?: ChatReasoningPart[]
  /** Validated, durable image attachments. Binary data is base64 and never exposed in event metadata. */
  images?: ChatImageAttachment[]
  /** Validated, durable document attachments. Binary data is base64 and never exposed in event metadata. */
  documents?: ChatDocumentAttachment[]
  /** Provider cache boundary hint. Adapters may ignore it when the model does not support caching. */
  cache?: { type: 'ephemeral' | 'persistent'; ttl?: '5m' | '1h' }
}

export type ChatReasoningPart = { text: string; signature?: string; redactedData?: string }

export type ChatImageAttachment = {
  mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'
  data: string
  filename?: string
}

export type ChatDocumentAttachment = {
  mediaType: 'application/pdf' | 'text/csv' | 'application/msword' |
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document' |
    'application/vnd.ms-excel' |
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' |
    'text/html' | 'text/plain' | 'text/markdown'
  data: string
  filename: string
}

export type ChatMediaAttachments = {
  images?: ChatImageAttachment[]
  documents?: ChatDocumentAttachment[]
}

export type SessionMeta = {
  id: string
  cwd: string
  model: string
  created: number
  updated: number
  parentId?: string
  branchPoint?: number
  parentCheckpointId?: string
  parentSnapshotId?: string
  /** Internal child-agent sessions are addressable but omitted from the top-level session picker. */
  kind?: 'subagent'
}

export interface SessionHistory {
  meta?: SessionMeta
  messages: ChatMessage[]
  sequence: DurableSequence
  revision: string
}

export interface SessionStatus {
  sessionId: string
  running: boolean
  messageCount: number
  updated?: number
  sequence: DurableSequence
  revision: string
}

export interface RuntimeProviderDiagnostics {
  active: {
    providerId: string
    descriptorId?: string
    adapterId: string
    protocol?: string
    model: string
    accountId?: string
    credentialSource: 'credential-store' | 'environment' | 'cloud-identity' | 'in-memory' | 'none'
    contextWindow: number
    contextSource: string
    maxOutputTokens: number
    outputSource: string
    capabilities: Record<string, boolean | undefined>
    capabilityProvenance: { source: string; detail?: string }
  }
  fallbacks: number
  errors: number
  lastSwitch?: {
    from: string
    to: string
    category: string
    reason: string
    at: number
  }
  lastError?: {
    providerId: string
    model: string
    category: string
    retryable: boolean
    fallbackEligible: boolean
    status?: number
    reason: string
    at: number
  }
}

export interface RuntimeLockDiagnostics {
  acquisitions: number
  contentions: number
  reclaims: number
  timeouts: number
  retries: number
  maxWaitMs: number
  maxHoldMs: number
}

export interface RuntimeStatus {
  name: 'termagent'
  version: string
  cwd: string
  provider: string
  model: string
  mode: string
  runningSessions: string[]
  providerDiagnostics?: RuntimeProviderDiagnostics
  lockDiagnostics?: RuntimeLockDiagnostics
}

export interface ServerInfo {
  name: 'termagent'
  version: string
  cwd: string
  provider: string
  model: string
  features: string[]
}

export interface SessionSnapshotState {
  meta?: SessionMeta
  messages: ChatMessage[]
  pendingInteractions: InteractionRequestState[]
  context: unknown
}

export type SessionSnapshot = ReconciliationSnapshot<SessionSnapshotState>

export interface Page<T> {
  items: T[]
  after: number
  total: number
  hasMore: boolean
}

export type QueuedPrompt = {
  id: string
  sessionId: string
  content: string
  createdAt: number
  updatedAt: number
  position: number
  status: 'queued' | 'executing' | 'completed' | 'cancelled' | 'failed'
  sourceClient: string
  metadata?: Record<string, unknown>
  error?: string
  startedAt?: number
  completedAt?: number
}

export interface TaskActivity {
  kind: 'tool' | 'status' | 'turn' | 'output'
  label: string
  detail?: string
  at: number
  callId?: string
  outcome?: 'success' | 'error' | 'running'
}

/** Safe task projection returned to clients; provider credentials and worker tokens are never serialized. */
export interface TaskRecord {
  id: string
  kind: 'shell' | 'agent'
  command?: string
  prompt?: string
  cwd: string
  started: number
  updated: number
  ended?: number
  status: 'queued' | 'running' | 'exited' | 'failed' | 'cancelled'
  pid?: number
  exitCode?: number
  outputBytes: number
  outputTruncated: boolean
  sessionId?: string
  childSessionId?: string
  parentSessionId?: string
  parentTaskId?: string
  specialistRole?: string
  delegationDepth?: number
  scopePaths: string[]
  result?: string
  error?: string
  runCount: number
  pendingPromptCount: number
  background: boolean
  coordinated: boolean
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number; estimated: boolean }
  activity?: TaskActivity
}

export interface SubagentNode {
  task: TaskRecord
  depth: number
  children: SubagentNode[]
}

export interface SubagentWorkspace {
  sessionId: string
  agents: SubagentNode[]
  counts: { total: number; queued: number; running: number; completed: number; failed: number; cancelled: number }
}

export interface TaskEvent { seq: number; ts: number; type: string; data: unknown }

export interface ToolSummary { name: string; description: string; risk: string; schema: Record<string, unknown> }
export interface ModelProfile { name: string; provider: string; model: string; baseUrl?: string; variants: Array<Record<string, unknown>> }
export interface AgentSummary { name: string; description?: string; readOnly?: boolean }
export interface SkillSummary { id: string; name: string; description: string; userInvocable: boolean; disableModelInvocation: boolean; commandName?: string; argumentHint?: string }
export interface MCPServerSummary { name: string; transport: 'stdio'|'http'; state: 'pending'|'connecting'|'connected'|'failed'|'needs-auth'|'disabled'; toolCount: number; resourceCount?: number; resourceTemplateCount?: number; promptCount?: number; serverInfo?: { name?: string; version?: string }; protocolVersion?: string; protocolEra?: 'legacy'|'modern'; error?: string; plugin?: boolean; enabled: boolean; oauthConfigured?: boolean; roots?: boolean }
export interface MCPPromptCommandSummary { name: string; server: string; promptName: string; description: string; argumentHint: string; arguments: Array<{ name: string; required: boolean }> }
export interface MCPResourceSubscriptionSummary { server: string; protocolEra: 'legacy' | 'modern'; requested: string[]; active: string[] }
export interface MCPResourceUpdate { sequence: number; server: string; uri: string; timestamp: number }
export interface MCPResourceUpdatePage { updates: MCPResourceUpdate[]; nextSequence: number; currentSequence: number; oldestSequence: number; hasMore: boolean }
export interface MCPServerDraft { type?: 'stdio'|'http'|'remote'|'streamable-http'; command?: string; args?: string[]; env?: Record<string,string>; cwd?: string; url?: string; headers?: Record<string,string>; enabled?: boolean; roots?: boolean; startupTimeoutMs?: number; requestTimeoutMs?: number; toolTimeoutMs?: number; oauth?: import('../config/config.js').MCPServerOAuthConfiguration }
export interface MCPOAuthAttempt { id: string; server: string; authorizationUrl: string; redirectUri: string; scopes: string[]; createdAt: number; expiresAt: number; status: 'pending'|'completing'|'complete'|'failed'|'cancelled'|'expired'; error?: string }
export type PublicProviderCatalog = PublicProviderCatalogResult

export interface ProviderModelDiscovery {
  profileName: string
  adapterId: string
  discoveryMethod: ProviderModelDiscoveryStrategy | 'adapter' | 'google-vertex-publisher'
  source: 'provider-native'
  fetchedAt: number
  cacheStatus: 'updated' | 'fresh' | 'stale'
  models: ProviderDiscoveredModel[]
  warning?: string
}

export type GoogleVertexControlOperation =
  | 'endpoints.list' | 'endpoints.get' | 'endpoints.create' | 'endpoints.patch' | 'endpoints.delete'
  | 'endpoints.deploy' | 'endpoints.undeploy' | 'endpoints.mutateDeployedModel'
  | 'models.list' | 'models.get' | 'models.delete'
  | 'tuningJobs.list' | 'tuningJobs.get' | 'tuningJobs.create' | 'tuningJobs.cancel' | 'tuningJobs.rebase'
  | 'operations.get' | 'modelGarden.model.get' | 'modelGarden.eula.check' | 'modelGarden.eula.accept' | 'modelGarden.enable'
  | 'iam.getPolicy' | 'iam.testPermissions'

export interface GoogleVertexEmbeddingMedia {
  mimeType: string
  /** Base64-encoded inline bytes; supported only by Gemini Embedding 2. */
  data: string
}

export interface GoogleVertexEmbeddingsRequest {
  texts: string[]
  model?: string
  taskType?: string
  outputDimensionality?: number
  autoTruncate?: boolean
  media?: GoogleVertexEmbeddingMedia[]
}

export interface GoogleVertexImagesRequest {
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

export interface GoogleVertexControlRequest {
  operation: GoogleVertexControlOperation
  resourceId?: string
  operationName?: string
  publisherModel?: string
  resource?: string
  permissions?: string[]
  pageSize?: number
  pageToken?: string
  apiVersion?: 'v1' | 'v1beta1'
  requestedPolicyVersion?: number
  payload?: Record<string, unknown>
}

export interface GoogleVertexImageFile {
  path: string
  mimeType: string
  bytes: number
  enhancedPrompt?: string
}
export interface CommandSummary { name: string; description?: string }

export interface PromptResult { sessionId: string; text: string }

export interface CommandResult<T = unknown> {
  receipt: CommandReceipt
  result?: T
}

export interface ApiRouteDefinition {
  id: string
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  path: string
}

export const API_ROUTES: readonly ApiRouteDefinition[] = [
  { id: 'pair', method: 'POST', path: '/api/v1/pair' },
  { id: 'device.get', method: 'GET', path: '/api/v1/device' },
  { id: 'device.revoke', method: 'POST', path: '/api/v1/device/revoke' },
  { id: 'device.provider-manage.request', method: 'POST', path: '/api/v1/device/provider-manage/request' },
  { id: 'device.provider-manage.approve', method: 'POST', path: '/api/v1/device/provider-manage/approve' },
  { id: 'provider.credentials.list', method: 'GET', path: '/api/v1/providers/credentials' },
  { id: 'provider.credentials.get', method: 'GET', path: '/api/v1/providers/credentials/:credentialId' },
  { id: 'provider.credentials.audit', method: 'GET', path: '/api/v1/providers/credentials/audit' },
  { id: 'provider.credentials.create', method: 'POST', path: '/api/v1/providers/credentials' },
  { id: 'provider.credentials.update', method: 'PATCH', path: '/api/v1/providers/credentials/:credentialId' },
  { id: 'provider.credentials.revoke', method: 'POST', path: '/api/v1/providers/credentials/:credentialId/revoke' },
  { id: 'provider.credentials.remove', method: 'DELETE', path: '/api/v1/providers/credentials/:credentialId' },
  { id: 'provider.oauth.start', method: 'POST', path: '/api/v1/providers/oauth' },
  { id: 'provider.oauth.status', method: 'GET', path: '/api/v1/providers/oauth/:attemptId' },
  { id: 'provider.oauth.complete', method: 'POST', path: '/api/v1/providers/oauth/:attemptId/complete' },
  { id: 'provider.oauth.cancel', method: 'DELETE', path: '/api/v1/providers/oauth/:attemptId' },
  { id: 'provider.device-code.start', method: 'POST', path: '/api/v1/providers/device-code' },
  { id: 'provider.device-code.status', method: 'GET', path: '/api/v1/providers/device-code/:attemptId' },
  { id: 'provider.device-code.cancel', method: 'DELETE', path: '/api/v1/providers/device-code/:attemptId' },
  { id: 'provider.command-auth.start', method: 'POST', path: '/api/v1/providers/command-auth' },
  { id: 'provider.command-auth.status', method: 'GET', path: '/api/v1/providers/command-auth/:attemptId' },
  { id: 'provider.command-auth.cancel', method: 'DELETE', path: '/api/v1/providers/command-auth/:attemptId' },
  { id: 'health', method: 'GET', path: '/health' },
  { id: 'info', method: 'GET', path: '/api/v1/info' },
  { id: 'status', method: 'GET', path: '/api/v1/status' },
  { id: 'commands', method: 'GET', path: '/api/v1/commands' },
  { id: 'sessions.list', method: 'GET', path: '/api/v1/sessions' },
  { id: 'sessions.create', method: 'POST', path: '/api/v1/sessions' },
  { id: 'session.get', method: 'GET', path: '/api/v1/sessions/:sessionId' },
  { id: 'session.history', method: 'GET', path: '/api/v1/sessions/:sessionId/history' },
  { id: 'session.messages', method: 'GET', path: '/api/v1/sessions/:sessionId/messages' },
  { id: 'session.events', method: 'GET', path: '/api/v1/sessions/:sessionId/events' },
  { id: 'session.events.stream', method: 'GET', path: '/api/v1/sessions/:sessionId/events/stream' },
  { id: 'session.status', method: 'GET', path: '/api/v1/sessions/:sessionId/status' },
  { id: 'session.diff', method: 'GET', path: '/api/v1/sessions/:sessionId/diff' },
  { id: 'session.context', method: 'GET', path: '/api/v1/sessions/:sessionId/context' },
  { id: 'session.snapshot', method: 'GET', path: '/api/v1/sessions/:sessionId/snapshot' },
  { id: 'session.permissions', method: 'GET', path: '/api/v1/sessions/:sessionId/permissions' },
  { id: 'session.permission.resolve', method: 'POST', path: '/api/v1/sessions/:sessionId/permissions/:requestId' },
  { id: 'session.questions', method: 'GET', path: '/api/v1/sessions/:sessionId/questions' },
  { id: 'session.question.resolve', method: 'POST', path: '/api/v1/sessions/:sessionId/questions/:requestId' },
  { id: 'session.todo', method: 'GET', path: '/api/v1/sessions/:sessionId/todo' },
  { id: 'session.queue', method: 'GET', path: '/api/v1/sessions/:sessionId/queue' },
  { id: 'session.queue.enqueue', method: 'POST', path: '/api/v1/sessions/:sessionId/queue' },
  { id: 'session.queue.mutate', method: 'PATCH', path: '/api/v1/sessions/:sessionId/queue/:queueId' },
  { id: 'session.prompt', method: 'POST', path: '/api/v1/sessions/:sessionId/prompt' },
  { id: 'session.command', method: 'POST', path: '/api/v1/sessions/:sessionId/commands' },
  { id: 'session.checkpoints', method: 'GET', path: '/api/v1/sessions/:sessionId/checkpoints' },
  { id: 'session.checkpoint.create', method: 'POST', path: '/api/v1/sessions/:sessionId/checkpoints' },
  { id: 'session.checkpoint.restore', method: 'POST', path: '/api/v1/sessions/:sessionId/checkpoints/:checkpointId/restore' },
  { id: 'session.checkpoint.branch', method: 'POST', path: '/api/v1/sessions/:sessionId/checkpoints/:checkpointId/branch' },
  { id: 'tasks.list', method: 'GET', path: '/api/v1/tasks' },
  { id: 'subagents.list', method: 'GET', path: '/api/v1/sessions/:sessionId/subagents' },
  { id: 'task.get', method: 'GET', path: '/api/v1/tasks/:taskId' },
  { id: 'task.events', method: 'GET', path: '/api/v1/tasks/:taskId/events' },
  { id: 'task.events.stream', method: 'GET', path: '/api/v1/tasks/:taskId/events/stream' },
  { id: 'task.output', method: 'GET', path: '/api/v1/tasks/:taskId/output' },
  { id: 'task.cancel', method: 'POST', path: '/api/v1/tasks/:taskId/cancel' },
  { id: 'task.resume', method: 'POST', path: '/api/v1/tasks/:taskId/resume' },
  { id: 'task.send', method: 'POST', path: '/api/v1/tasks/:taskId/send' },
  { id: 'tools.list', method: 'GET', path: '/api/v1/tools' },
  { id: 'models.list', method: 'GET', path: '/api/v1/models' },
  { id: 'agents.list', method: 'GET', path: '/api/v1/agents' },
  { id: 'skills.list', method: 'GET', path: '/api/v1/skills' },
  { id: 'skills.discover', method: 'GET', path: '/api/v1/skills/discover' },
  { id: 'skills.install', method: 'POST', path: '/api/v1/skills/install' },
  { id: 'plugins.list', method: 'GET', path: '/api/v1/plugins' },
  { id: 'mcp.list', method: 'GET', path: '/api/v1/mcp' },
  { id: 'mcp.prompts.list', method: 'GET', path: '/api/v1/mcp/prompts' },
  { id: 'mcp.prompts.get', method: 'POST', path: '/api/v1/mcp/prompts/get' },
  { id: 'mcp.resources.subscriptions', method: 'GET', path: '/api/v1/mcp/resources/subscriptions' },
  { id: 'mcp.resources.updates', method: 'GET', path: '/api/v1/mcp/resources/updates' },
  { id: 'mcp.resources.subscribe', method: 'POST', path: '/api/v1/mcp/:name/resources/subscribe' },
  { id: 'mcp.resources.unsubscribe', method: 'POST', path: '/api/v1/mcp/:name/resources/unsubscribe' },
  { id: 'mcp.add', method: 'POST', path: '/api/v1/mcp' },
  { id: 'mcp.remove', method: 'DELETE', path: '/api/v1/mcp/:name' },
  { id: 'mcp.connect', method: 'POST', path: '/api/v1/mcp/:name/connect' },
  { id: 'mcp.disconnect', method: 'POST', path: '/api/v1/mcp/:name/disconnect' },
  { id: 'mcp.reconnect', method: 'POST', path: '/api/v1/mcp/:name/reconnect' },
  { id: 'mcp.oauth.start', method: 'POST', path: '/api/v1/mcp/:name/oauth' },
  { id: 'mcp.oauth.status', method: 'GET', path: '/api/v1/mcp/:name/oauth/:attemptId' },
  { id: 'mcp.oauth.complete', method: 'POST', path: '/api/v1/mcp/:name/oauth/:attemptId/complete' },
  { id: 'mcp.oauth.cancel', method: 'DELETE', path: '/api/v1/mcp/:name/oauth/:attemptId' },
  { id: 'provider-profiles.list', method: 'GET', path: '/api/v1/providers/profiles' },
  { id: 'provider-aws-profiles.list', method: 'GET', path: '/api/v1/providers/aws/profiles' },
  { id: 'provider-profile-models.list', method: 'GET', path: '/api/v1/providers/profiles/:name/models' },
  { id: 'provider-profile-vertex-embeddings.create', method: 'POST', path: '/api/v1/providers/profiles/:name/vertex/embeddings' },
  { id: 'provider-profile-vertex-images.create', method: 'POST', path: '/api/v1/providers/profiles/:name/vertex/images' },
  { id: 'provider-profile-vertex-image.get', method: 'GET', path: '/api/v1/providers/profiles/:name/vertex/images/:file' },
  { id: 'provider-profile-vertex-control.execute', method: 'POST', path: '/api/v1/providers/profiles/:name/vertex/control' },
  { id: 'provider-catalog.list', method: 'GET', path: '/api/v1/providers/catalog' },
  { id: 'provider-catalog.models.list', method: 'GET', path: '/api/v1/providers/catalog/:providerId/models' },
  { id: 'provider-profiles.save', method: 'POST', path: '/api/v1/providers/profiles' },
  { id: 'provider-profiles.remove', method: 'DELETE', path: '/api/v1/providers/profiles/:name' },
  { id: 'provider-profiles.activate', method: 'POST', path: '/api/v1/providers/profiles/:name/activate' },
  { id: 'provider-profiles.attach', method: 'POST', path: '/api/v1/providers/profiles/:name/credentials/:credentialId/attach' },
]

const sessionBase = (id: string) => `/api/v1/sessions/${encodeURIComponent(id)}`
export const apiPath = {
  pair: () => '/api/v1/pair',
  device: () => '/api/v1/device',
  revokeDevice: () => '/api/v1/device/revoke',
  requestProviderManageApproval: () => '/api/v1/device/provider-manage/request',
  approveProviderManageApproval: () => '/api/v1/device/provider-manage/approve',
  providerCredentials: (providerId?: string) => `/api/v1/providers/credentials${providerId ? `?providerId=${encodeURIComponent(providerId)}` : ''}`,
  providerCredential: (id: string) => `/api/v1/providers/credentials/${encodeURIComponent(id)}`,
  providerCredentialAudit: (after?: number, limit?: number) => {
    const params = new URLSearchParams()
    if (after !== undefined) params.set('after', String(Math.max(0, Math.floor(after))))
    if (limit !== undefined) params.set('limit', String(Math.max(1, Math.min(500, Math.floor(limit)))))
    const query = params.toString()
    return `/api/v1/providers/credentials/audit${query ? `?${query}` : ''}`
  },
  revokeProviderCredential: (id: string) => `${apiPath.providerCredential(id)}/revoke`,
  providerOAuth: () => '/api/v1/providers/oauth',
  providerOAuthAttempt: (id: string) => `/api/v1/providers/oauth/${encodeURIComponent(id)}`,
  providerDeviceCode: () => '/api/v1/providers/device-code',
  providerDeviceCodeAttempt: (id: string) => `/api/v1/providers/device-code/${encodeURIComponent(id)}`,
  providerCommandAuth: () => '/api/v1/providers/command-auth',
  providerCommandAuthAttempt: (id: string) => `/api/v1/providers/command-auth/${encodeURIComponent(id)}`,
  completeProviderOAuth: (id: string) => `${apiPath.providerOAuthAttempt(id)}/complete`,
  mcpServers: () => '/api/v1/mcp',
  mcpPrompts: () => '/api/v1/mcp/prompts',
  mcpPrompt: () => '/api/v1/mcp/prompts/get',
  mcpResourceSubscriptions: () => '/api/v1/mcp/resources/subscriptions',
  mcpResourceUpdates: (after = 0, limit = 100) => {
    const params = new URLSearchParams({ after: String(Math.max(0, Math.floor(after))), limit: String(Math.max(1, Math.min(256, Math.floor(limit)))) })
    return `/api/v1/mcp/resources/updates?${params.toString()}`
  },
  mcpResourceSubscription: (name: string, action: 'subscribe' | 'unsubscribe') => `${apiPath.mcpServer(name)}/resources/${action}`,
  mcpServer: (name: string) => `/api/v1/mcp/${encodeURIComponent(name)}`,
  mcpServerAction: (name: string, action: 'connect'|'disconnect'|'reconnect') => `${apiPath.mcpServer(name)}/${action}`,
  mcpOAuth: (name: string) => `${apiPath.mcpServer(name)}/oauth`,
  mcpOAuthAttempt: (name: string, id: string) => `${apiPath.mcpOAuth(name)}/${encodeURIComponent(id)}`,
  completeMCPOAuth: (name: string, id: string) => `${apiPath.mcpOAuthAttempt(name, id)}/complete`,
  providerProfiles: () => '/api/v1/providers/profiles',
  awsProfiles: () => '/api/v1/providers/aws/profiles',
  providerProfile: (name: string) => `/api/v1/providers/profiles/${encodeURIComponent(name)}`,
  discoverProviderModels: (name: string, refresh = false) => `${apiPath.providerProfile(name)}/models${refresh ? '?refresh=1' : ''}`,
  googleVertexEmbeddings: (name: string) => `${apiPath.providerProfile(name)}/vertex/embeddings`,
  googleVertexImages: (name: string) => `${apiPath.providerProfile(name)}/vertex/images`,
  googleVertexImage: (name: string, file: string) => `${apiPath.googleVertexImages(name)}/${encodeURIComponent(file)}`,
  googleVertexControl: (name: string) => `${apiPath.providerProfile(name)}/vertex/control`,
  publicProviderCatalog: (options: { query?: string; offset?: number; limit?: number; refresh?: boolean } = {}) => {
    const params = new URLSearchParams()
    if (options.query) params.set('q', options.query)
    if (options.offset !== undefined) params.set('offset', String(options.offset))
    if (options.limit !== undefined) params.set('limit', String(options.limit))
    if (options.refresh) params.set('refresh', '1')
    const query = params.toString()
    return `/api/v1/providers/catalog${query ? `?${query}` : ''}`
  },
  publicProviderCatalogModels: (providerId: string, options: { query?: string; offset?: number; limit?: number; refresh?: boolean } = {}) => {
    const params = new URLSearchParams()
    if (options.query) params.set('q', options.query)
    if (options.offset !== undefined) params.set('offset', String(options.offset))
    if (options.limit !== undefined) params.set('limit', String(options.limit))
    if (options.refresh) params.set('refresh', '1')
    const query = params.toString()
    return `/api/v1/providers/catalog/${encodeURIComponent(providerId)}/models${query ? `?${query}` : ''}`
  },
  activateProviderProfile: (name: string) => `${apiPath.providerProfile(name)}/activate`,
  attachProviderCredential: (name: string, credentialId: string) => `${apiPath.providerProfile(name)}/credentials/${encodeURIComponent(credentialId)}/attach`,
  health: () => '/health',
  info: () => '/api/v1/info',
  status: () => '/api/v1/status',
  commands: () => '/api/v1/commands',
  worktrees: () => '/api/v1/worktrees',
  worktreesRemove: () => '/api/v1/worktrees/remove',
  worktreesPrune: () => '/api/v1/worktrees/prune',
  homeMemory: () => '/api/v1/home-memory',
  homeMemoryList: (scope?: string) => `/api/v1/home-memory/list${scope ? `?scope=${encodeURIComponent(scope)}` : ''}`,
  homeMemorySearch: (query: string) => `/api/v1/home-memory/search?q=${encodeURIComponent(query)}`,
  homeMemoryNote: () => '/api/v1/home-memory/note',
  homeMemoryMaintain: () => '/api/v1/home-memory/maintain',
  sessions: () => '/api/v1/sessions',
  session: (id: string) => sessionBase(id),
  history: (id: string) => `${sessionBase(id)}/history`,
  messages: (id: string, after = 0, limit?: number, tail = false) => {
    const params = new URLSearchParams({ after: String(Math.max(0, Math.floor(after))) })
    if (limit !== undefined) params.set('limit', String(Math.max(1, Math.min(500, Math.floor(limit)))))
    if (tail) params.set('tail', '1')
    return `${sessionBase(id)}/messages?${params.toString()}`
  },
  events: (id: string, after = 0) => `${sessionBase(id)}/events?after=${Math.max(0, Math.floor(after))}`,
  eventStream: (id: string, after = 0) => `${sessionBase(id)}/events/stream?after=${Math.max(0, Math.floor(after))}`,
  sessionStatus: (id: string) => `${sessionBase(id)}/status`,
  diff: (id: string, staged = false) => `${sessionBase(id)}/diff?staged=${staged ? '1' : '0'}`,
  context: (id: string) => `${sessionBase(id)}/context`,
  snapshot: (id: string) => `${sessionBase(id)}/snapshot`,
  permissions: (id: string) => `${sessionBase(id)}/permissions`,
  permission: (id: string, requestId: string) => `${sessionBase(id)}/permissions/${encodeURIComponent(requestId)}`,
  questions: (id: string) => `${sessionBase(id)}/questions`,
  question: (id: string, requestId: string) => `${sessionBase(id)}/questions/${encodeURIComponent(requestId)}`,
  todo: (id: string) => `${sessionBase(id)}/todo`,
  goal: (id: string) => `${sessionBase(id)}/goal`,
  btw: (id: string) => `${sessionBase(id)}/btw`,
  queue: (id: string) => `${sessionBase(id)}/queue`,
  queueItem: (id: string, queueId: string) => `${sessionBase(id)}/queue/${encodeURIComponent(queueId)}`,
  prompt: (id: string) => `${sessionBase(id)}/prompt`,
  commandsForSession: (id: string) => `${sessionBase(id)}/commands`,
  checkpoints: (id: string) => `${sessionBase(id)}/checkpoints`,
  checkpointRestore: (id: string, checkpointId: string) => `${sessionBase(id)}/checkpoints/${encodeURIComponent(checkpointId)}/restore`,
  checkpointBranch: (id: string, checkpointId: string) => `${sessionBase(id)}/checkpoints/${encodeURIComponent(checkpointId)}/branch`,
  tasks: () => '/api/v1/tasks',
  subagents: (id: string) => `${sessionBase(id)}/subagents`,
  task: (id: string) => `/api/v1/tasks/${encodeURIComponent(id)}`,
  taskEvents: (id: string, limit?: number, after?: number) => {
    const params = new URLSearchParams()
    if (limit !== undefined) params.set('limit', String(Math.max(1, Math.min(500, Math.floor(limit)))))
    if (after !== undefined) params.set('after', String(Math.max(0, Math.floor(after))))
    const query = params.toString()
    return `/api/v1/tasks/${encodeURIComponent(id)}/events${query ? `?${query}` : ''}`
  },
  taskEventStream: (id: string, after = 0) => `/api/v1/tasks/${encodeURIComponent(id)}/events/stream?after=${Math.max(0, Math.floor(after))}`,
  taskOutput: (id: string) => `/api/v1/tasks/${encodeURIComponent(id)}/output`,
  taskCancel: (id: string) => `/api/v1/tasks/${encodeURIComponent(id)}/cancel`,
  taskResume: (id: string) => `/api/v1/tasks/${encodeURIComponent(id)}/resume`,
  taskSend: (id: string) => `/api/v1/tasks/${encodeURIComponent(id)}/send`,
  tools: () => '/api/v1/tools',
  models: () => '/api/v1/models',
  agents: () => '/api/v1/agents',
  skills: () => '/api/v1/skills',
  skillsDiscover: (q?: string, refresh = false) => {
    const params = new URLSearchParams()
    if (q) params.set('q', q)
    if (refresh) params.set('refresh', '1')
    const qs = params.toString()
    return `/api/v1/skills/discover${qs ? `?${qs}` : ''}`
  },
  skillsInstall: () => '/api/v1/skills/install',
  plugins: () => '/api/v1/plugins',
  knowledge: (options: { query?: string; kind?: KnowledgeKind; tag?: string; includeStale?: boolean; includeInvalidated?: boolean; checkDrift?: boolean; limit?: number } = {}) => {
    const params = new URLSearchParams()
    if (options.query) params.set('q', options.query)
    if (options.kind) params.set('kind', options.kind)
    if (options.tag) params.set('tag', options.tag)
    if (options.includeStale === false) params.set('includeStale', '0')
    if (options.includeInvalidated) params.set('includeInvalidated', '1')
    if (options.checkDrift) params.set('checkDrift', '1')
    if (options.limit !== undefined) params.set('limit', String(Math.max(1, Math.min(50, Math.floor(options.limit)))))
    const query = params.toString()
    return `/api/v1/knowledge${query ? `?${query}` : ''}`
  },
  knowledgeRecord: (id: string) => `/api/v1/knowledge/${encodeURIComponent(id)}`,
  knowledgeInvalidate: (id: string) => `/api/v1/knowledge/${encodeURIComponent(id)}/invalidate`,
  knowledgeVerify: (id: string) => `/api/v1/knowledge/${encodeURIComponent(id)}/verify`,
  knowledgeCheck: () => '/api/v1/knowledge/check',
  knowledgeDerived: () => '/api/v1/knowledge/derived',
  knowledgeExport: (includeInvalidated = false) => `/api/v1/knowledge/export${includeInvalidated ? '?includeInvalidated=1' : ''}`,
  knowledgeImport: () => '/api/v1/knowledge/import',
  knowledgeBackups: () => '/api/v1/knowledge/backups',
  knowledgeRollback: (backupId: string) => `/api/v1/knowledge/backups/${encodeURIComponent(backupId)}/rollback`,
  operationalHealth: () => '/api/v1/health/operational',
  operationalRecover: () => '/api/v1/health/recover',
  notifications: (options: { status?: string; category?: string; projectId?: string; sessionId?: string } = {}) => {
    const query = new URLSearchParams()
    if (options.status) query.set('status', options.status)
    if (options.category) query.set('category', options.category)
    if (options.projectId) query.set('projectId', options.projectId)
    if (options.sessionId) query.set('sessionId', options.sessionId)
    const suffix = query.toString()
    return `/api/v1/notifications${suffix ? `?${suffix}` : ''}`
  },
  notificationPreferences: () => '/api/v1/notifications/preferences',
  notificationAudit: (limit?: number) => `/api/v1/notifications/audit${limit ? `?limit=${Math.floor(limit)}` : ''}`,
  notificationRecover: () => '/api/v1/notifications/recover',
  telegramStatus: () => '/api/v1/telegram/status',
  telegramPair: () => '/api/v1/telegram/pair',
  telegramRevoke: () => '/api/v1/telegram/revoke',
  telegramDispatch: () => '/api/v1/telegram/dispatch',
  telegramPoll: () => '/api/v1/telegram/poll',
  telegramToken: () => '/api/v1/telegram/token',
  telegramVerify: () => '/api/v1/telegram/verify',
  telegramWebhookClear: () => '/api/v1/telegram/webhook/clear',
  telegramTest: () => '/api/v1/telegram/test',
  schedules: (includeRemoved = false) => `/api/v1/schedules${includeRemoved ? '?includeRemoved=1' : ''}`,
  schedule: (id: string) => `/api/v1/schedules/${encodeURIComponent(id)}`,
  scheduleAction: (id: string, action: 'pause' | 'resume' | 'trigger') => `/api/v1/schedules/${encodeURIComponent(id)}/${action}`,
  schedulesAdmit: () => '/api/v1/schedules/admit',
  schedulesLedger: (limit?: number) => `/api/v1/schedules/ledger${limit ? `?limit=${Math.floor(limit)}` : ''}`,
  webhooks: () => '/api/v1/webhooks',
}

export type ProviderCredentialList = { accounts: ProviderCredentialAccount[] }
export type ProviderCredentialDetail = { account: ProviderCredentialAccount }
export type ProviderCredentialAudit = { events: ProviderCredentialAuditRecord[] }
export type ProviderOAuthAttempt = {
  id: string
  profileName: string
  descriptorId: string
  authorizationUrl: string
  createdAt: number
  expiresAt: number
  status: 'pending' | 'completing' | 'complete' | 'failed' | 'cancelled' | 'expired'
  updatedAt: number
  error?: string
  credentialId?: string
}
export type ProviderOAuthStart = ProviderOAuthAttempt
export type ProviderDeviceCodeAttempt = {
  id: string
  profileName: string
  descriptorId: string
  userCode: string
  verificationUri: string
  verificationUriComplete?: string
  intervalMs: number
  createdAt: number
  expiresAt: number
  status: 'pending' | 'completing' | 'complete' | 'failed' | 'cancelled' | 'expired'
  updatedAt: number
  error?: string
  credentialId?: string
}
export type ProviderDeviceCodeStart = ProviderDeviceCodeAttempt
export type ProviderCommandAuthAttempt = {
  id: string
  profileName: string
  descriptorId: string
  createdAt: number
  expiresAt: number
  updatedAt: number
  status: 'pending' | 'completing' | 'complete' | 'failed' | 'cancelled' | 'expired'
  error?: string
  credentialId?: string
}
export type ProviderCommandAuthStart = ProviderCommandAuthAttempt
export type ProviderOAuthComplete = { account: ProviderCredentialAccount } & ProviderProfileCatalog
export type ProviderManageApproval = { requested: true; expiresAt: number; scope: 'provider:manage' }
export type ProviderProfileCatalog = {
  profiles: ProviderManagerProfile[]
  activeName?: string
  adapters: ProviderAdapterDescriptor[]
  descriptors: ProviderDescriptorCatalogEntry[]
}
export type ProviderProfileWrite = Omit<ProviderProfileDraft, 'apiKey'>

export type ApiCommand = CommandEnvelope<Record<string, unknown>>
export type ApiCommandResult = CommandResult
export type ApiEvent = EventEnvelope
export type ApiSnapshot = SessionSnapshot

export type KnowledgeListResponse = {
  records: readonly KnowledgeRecord[]
  hits?: readonly KnowledgeSearchHit[]
  retrievalMode?: 'lexical' | 'hybrid'
  totalExamined?: number
}
export type KnowledgeRecordResponse = { record: KnowledgeRecord }
export type KnowledgeDerivedResponse = { facts: readonly DerivedRepoFact[] }
export type KnowledgeBackupsResponse = { backups: readonly KnowledgeBackupSummary[] }
export type KnowledgeRollbackResponse = { restoredBackupId: string; recordCount: number }
export type {
  DerivedRepoFact,
  KnowledgeBackupSummary,
  KnowledgeExportBundle,
  KnowledgeImportOptions,
  KnowledgeImportResult,
  KnowledgeInvalidationReport,
  KnowledgeKind,
  KnowledgeRecord,
  KnowledgeSearchHit,
  SaveKnowledgeInput,
}
