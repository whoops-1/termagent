import crypto from 'node:crypto'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import type { Runtime } from './runtime.js'
import { validateCommandEnvelope } from '../protocol/validation.js'
import type { ApiCommand, ChatDocumentAttachment, ChatImageAttachment, CommandResult, PromptResult, ProviderModelDiscovery } from '../protocol/api.js'
import type { PermissionResolution, QuestionResolution, InteractionRequestState } from '../protocol/types.js'
import { buildSubagentWorkspace, projectTask, projectTaskEvent } from '../tasks/subagents.js'
import { VERSION } from '../version.js'
import type { ProviderCredentialActor } from '../providers/credentials.js'
import type { ProviderProfileDraft } from '../providers/manager.js'
import {
  listProviderProfiles as getProviderProfileSnapshot,
  saveProviderProfile as persistProviderProfile,
  removeProviderProfile as deleteProviderProfile,
  setActiveProviderProfile as persistActiveProviderProfile,
  activateProviderCredentialAccount as attachCredentialToProviderProfile,
  getProviderConfigPath,
} from '../providers/manager.js'
import { createProvider, getProviderDescriptor, listProviderAdapters, listProviderDescriptorCatalog } from '../providers/registry.js'
import { describeCredentialSource, type ProviderRouter } from '../providers/router.js'
import { resolveContextLimits } from '../context/model-limits.js'
import { resolveModelCapabilities } from '../providers/model-metadata.js'
import { resolveProviderConfig } from '../config/config.js'
import { getPublicProviderCatalog } from '../providers/public-catalog.js'
import { listAwsCliProfiles } from '../providers/aws-bedrock-identity.js'
import { GoogleVertexPlatformClient, type VertexEmbeddingInput, type VertexImageInput } from '../providers/google-vertex-platform.js'
import { ProjectKnowledgeStore, type KnowledgeImportOptions, type KnowledgeKind, type SaveKnowledgeInput } from '../context/knowledge.js'
import { NotificationOutbox, TelegramCompanion, TelegramRuntimeService, type NotificationIntent, type NotificationPreferences, type OutboxListFilter, type TelegramIngressMode } from '../notifications/index.js'
import { AutomationManager, type CreateScheduleInput, type EditScheduleInput, type RegisterWebhookInput } from '../automation/index.js'
import { DaemonWatchdog, collectDaemonHealth, recoverDaemonAfterRestart } from '../runtime/health.js'
import { fetchSkillsShCatalog, installSkillsShSkill, searchSkillsSh } from '../skills/skills-sh.js'
import { loadSkillCatalog } from '../skills/catalog.js'
import { discoverPluginPackages } from '../plugins/registry.js'
import { loadInstalledPlugins, loadKnownMarketplacesSafe } from '../plugins/marketplace.js'
import { WorktreeManager } from '../runtime/worktrees.js'
import { HomeMemoryStore, buildHomeMemoryMaintenancePrompt, collectMaintenanceTranscripts } from '../context/home-memory.js'

export type ApiQuestionAsked = (request: Awaited<ReturnType<ReturnType<typeof createApi>['questions']>>[number]) => void | Promise<void>

export type ApiPromptOptions = {
  mode?: string
  autonomous?: boolean
  orchestration?: import('../agent/orchestration.js').OrchestrationKind
  goal?: { action: 'start' | 'resume'; maxRounds?: number }
  agent?: string
  skill?: string
  images?: ChatImageAttachment[]
  documents?: ChatDocumentAttachment[]
  signal?: AbortSignal
  onText?: (text: string) => void
  onReasoning?: (text: string) => void
  onTool?: (name: string, args: unknown, callId?: string) => void
  onToolResult?: (name: string, output: string, metadata?: unknown) => void
  onStatus?: (status: string) => void
  onQuestionAsked?: (request: unknown) => void | Promise<void>
}

function numberParam(value: unknown, fallback = 0): number {
  const n = Number(value)
  return Number.isSafeInteger(n) ? Math.max(0, n) : fallback
}

export function createApi(runtime: Runtime) {
  const providerModelCache = new Map<string, { fetchedAt: number; models: import('../providers/types.js').ProviderDiscoveredModel[] }>()
  const providerModelCacheTtlMs = 5 * 60_000
  const providerModelCacheMaxStaleMs = 24 * 60 * 60_000
  const providerModelCacheMaxEntries = 64
  const workspaceRoot = path.resolve(runtime.cwd)
  const knowledgeStore = new ProjectKnowledgeStore(workspaceRoot)
  const runtimeAny = runtime as Record<string, any>
  const worktrees: WorktreeManager = runtimeAny.worktrees ?? new WorktreeManager()
  const homeMemory: HomeMemoryStore = runtimeAny.homeMemory ?? new HomeMemoryStore()
  const notificationOutbox: NotificationOutbox = runtimeAny.notificationOutbox ?? new NotificationOutbox()
  const telegramIngressEnv = (process.env.TERMAGENT_TELEGRAM_INGRESS_MODE || 'polling').trim().toLowerCase()
  const telegramIngressMode: TelegramIngressMode = telegramIngressEnv === 'webhook' || telegramIngressEnv === 'none' ? telegramIngressEnv : 'polling'
  const envTelegramToken = (process.env.TERMAGENT_TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '').trim() || undefined
  const telegramCompanion: TelegramCompanion = runtimeAny.telegramCompanion ?? new TelegramCompanion({
    botToken: envTelegramToken,
    tokenSource: envTelegramToken ? 'env' : undefined,
    webhookSecret: process.env.TERMAGENT_TELEGRAM_WEBHOOK_SECRET || process.env.TELEGRAM_WEBHOOK_SECRET,
    ingressMode: telegramIngressMode,
  })
  const telegramService: TelegramRuntimeService = runtimeAny.telegramService ?? new TelegramRuntimeService({
    outbox: notificationOutbox,
    telegram: telegramCompanion,
    projectId: path.basename(workspaceRoot),
  })
  const automationManager = new AutomationManager()
  const daemonWatchdog = new DaemonWatchdog({
    ownerId: (runtime.getDaemonInfo?.() ?? runtime.daemonInfo?.())?.id || `daemon-${process.pid}`,
    outbox: notificationOutbox,
  })
  const isWithinWorkspace = (target: string) => {
    const relative = path.relative(workspaceRoot, path.resolve(target))
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  }

  async function assertSessionScope(id: string) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('Session not found')
    let loaded
    try { loaded = await runtime.store.load(id) } catch { throw new Error('Session not found') }
    if (!loaded.meta?.cwd || path.resolve(loaded.meta.cwd) !== workspaceRoot) throw new Error('Session not found')
    return loaded
  }

  async function assertTaskScope(id: string) {
    const task = await runtime.tasks.get(id)
    if (!task || typeof task.cwd !== 'string' || !isWithinWorkspace(task.cwd)) throw new Error('Task not found')
    if (task.sessionId) await assertSessionScope(String(task.sessionId))
    if (task.parentSessionId) await assertSessionScope(String(task.parentSessionId))
    if (task.childSessionId) await assertSessionScope(String(task.childSessionId))
    return task
  }

  async function listWorkspaceTasks() {
    const candidates = (await runtime.tasks.list()).filter((task: any) => typeof task.cwd === 'string' && isWithinWorkspace(task.cwd))
    // Tasks often share parent/child sessions. Validate each distinct session
    // once instead of loading the same session for every task on every poll.
    const sessionIds = new Set<string>()
    for (const task of candidates) {
      for (const id of [task.sessionId, task.parentSessionId, task.childSessionId]) {
        if (typeof id === 'string' && id) sessionIds.add(id)
      }
    }
    const checks = await Promise.all([...sessionIds].map(async (id) => {
      try { await assertSessionScope(id); return [id, true] as const }
      catch { return [id, false] as const }
    }))
    const valid = new Set(checks.filter(([, ok]) => ok).map(([id]) => id))
    return candidates.filter((task: any) =>
      [task.sessionId, task.parentSessionId, task.childSessionId]
        .every((id: unknown) => typeof id !== 'string' || !id || valid.has(id)),
    )
  }
  const findQuestion = async (sessionId: string, questions: unknown[]) => {
    const pending: InteractionRequestState[] = await runtime.store.pendingInteractions(sessionId)
    // Compare the stable durable projection. The in-memory tool prompt also
    // carries presentation-only fields (header/custom/multiple) that are not
    // persisted by SessionStore.interactionStates().
    const normalized = JSON.stringify((Array.isArray(questions) ? questions : []).map((question: any, index: number) => ({
      id: String(question?.id || `q_${index + 1}`),
      question: String(question?.question || ''),
      ...(Array.isArray(question?.options) ? {
        options: question.options.map((option: any) => ({
          label: String(option?.label || ''),
          ...(option?.description === undefined ? {} : { description: String(option.description) }),
        })).filter((option: any) => option.label),
      } : {}),
      ...(question?.multiple !== undefined || question?.multi !== undefined
        ? { multi: Boolean(question?.multiple ?? question?.multi) }
        : {}),
    })))
    const match = pending
      .filter((item: InteractionRequestState) => item.kind === 'question')
      .reverse()
      .find((item: InteractionRequestState) => item.kind === 'question' && JSON.stringify(item.questions) === normalized)
    if (!match || match.kind !== 'question') throw new Error('Question request was not persisted before waiting for its answer')
    return match
  }

  const waitForQuestion = async (sessionId: string, questions: unknown[], signal?: AbortSignal, onAsked?: (request: unknown) => void | Promise<void>) => {
    const match = await findQuestion(sessionId, questions)
    await onAsked?.(match)
    const resolved = await runtime.store.waitForInteractionResolution(sessionId, match.requestId, signal)
    if (resolved.kind !== 'question') throw new Error(`Interaction ${match.requestId} changed kind unexpectedly`)
    return resolved.status === 'replied' ? (resolved.resolution?.answers ?? []) : []
  }

  const getProviderProfileCatalog = async () => ({
    ...(await getProviderProfileSnapshot(runtime.cwd, runtime.cfg)),
    adapters: listProviderAdapters(),
    descriptors: listProviderDescriptorCatalog(),
  })

  const getGoogleVertexClient = (profileName: string) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(profileName)) throw new Error('Unknown provider profile: invalid profile name')
    if (!runtime.cfg.providers?.[profileName]) throw new Error(`Unknown provider profile: ${profileName}`)
    const config = resolveProviderConfig(runtime.cfg, profileName)
    if (config.descriptorId !== 'google-vertex-gemini' && config.descriptorId !== 'google-vertex-anthropic') {
      throw new Error('The selected provider profile is not a Google Vertex profile')
    }
    const adapter = createProvider(config)
    if (!adapter.config) throw new Error('Google Vertex provider runtime configuration is unavailable')
    return new GoogleVertexPlatformClient(adapter.config)
  }

  const saveGeneratedVertexImages = async (images: Awaited<ReturnType<GoogleVertexPlatformClient['generateImages']>>['images']) => {
    const root = path.resolve(runtime.cwd)
    const segments = ['.termagent', 'generated', 'vertex']
    let directory = root
    for (const segment of segments) {
      directory = path.join(directory, segment)
      try { await fs.mkdir(directory, { mode: 0o700 }) } catch (error) {
        if ((error as { code?: string }).code !== 'EEXIST') throw error
      }
      const info = await fs.lstat(directory)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Generated image directory must not contain symbolic links')
      if (!isWithinWorkspace(directory)) throw new Error('Generated image directory escaped the workspace')
    }
    const realDirectory = await fs.realpath(directory)
    if (!isWithinWorkspace(realDirectory)) throw new Error('Generated image directory escaped the workspace')
    const extension = (mime: string) => mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png'
    const saved: Array<{ path: string; mimeType: string; bytes: number; enhancedPrompt?: string }> = []
    for (const image of images) {
      const filename = `imagen-${Date.now()}-${crypto.randomUUID()}.${extension(image.mimeType)}`
      const target = path.join(realDirectory, filename)
      if (!isWithinWorkspace(target)) throw new Error('Generated image path escaped the workspace')
      const handle = await fs.open(target, 'wx', 0o600)
      try {
        await handle.writeFile(image.bytes)
        await handle.sync()
      } finally {
        await handle.close()
      }
      saved.push({
        path: path.relative(root, target).split(path.sep).join('/'),
        mimeType: image.mimeType,
        bytes: image.bytes.byteLength,
        ...(image.enhancedPrompt ? { enhancedPrompt: image.enhancedPrompt } : {}),
      })
    }
    return saved
  }

  const googleVertexEmbeddings = async (profileName: string, input: VertexEmbeddingInput, signal: AbortSignal) =>
    getGoogleVertexClient(profileName).embed(input, signal)

  const googleVertexGenerateImages = async (profileName: string, input: VertexImageInput, signal: AbortSignal) => {
    const result = await getGoogleVertexClient(profileName).generateImages(input, signal)
    return { model: result.model, images: await saveGeneratedVertexImages(result.images) }
  }

  const googleVertexReadImage = async (profileName: string, filename: string) => {
    getGoogleVertexClient(profileName)
    if (!/^imagen-[0-9]+-[0-9a-f-]{36}\.(?:png|jpg|webp)$/.test(filename)) throw new Error('Unknown generated Vertex image')
    const root = path.resolve(runtime.cwd)
    const directory = path.join(root, '.termagent', 'generated', 'vertex')
    const target = path.join(directory, filename)
    if (!isWithinWorkspace(target)) throw new Error('Generated image path escaped the workspace')
    const directoryInfo = await fs.lstat(directory)
    const fileInfo = await fs.lstat(target)
    if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink() || !fileInfo.isFile() || fileInfo.isSymbolicLink()) {
      throw new Error('Generated image file is unavailable')
    }
    const realDirectory = await fs.realpath(directory)
    const realTarget = await fs.realpath(target)
    if (!isWithinWorkspace(realDirectory) || path.dirname(realTarget) !== realDirectory || !isWithinWorkspace(realTarget)) {
      throw new Error('Generated image path escaped the workspace')
    }
    if (fileInfo.size < 1 || fileInfo.size > 12 * 1024 * 1024) throw new Error('Generated image file exceeds its size limit')
    const bytes = await fs.readFile(realTarget)
    const mimeType = filename.endsWith('.jpg') ? 'image/jpeg' : filename.endsWith('.webp') ? 'image/webp' : 'image/png'
    return { bytes, mimeType }
  }

  const googleVertexControl = async (profileName: string, operation: string, input: Record<string, unknown>, signal: AbortSignal) => {
    const client = getGoogleVertexClient(profileName)
    const resourceId = typeof input.resourceId === 'string' ? input.resourceId : ''
    const payload: Record<string, unknown> = input.payload && typeof input.payload === 'object' && !Array.isArray(input.payload)
      ? input.payload as Record<string, unknown>
      : {}
    switch (operation) {
      case 'endpoints.list': return client.listEndpoints(signal, typeof input.pageSize === 'number' ? input.pageSize : 100, typeof input.pageToken === 'string' ? input.pageToken : undefined)
      case 'endpoints.get': return client.getEndpoint(resourceId, signal)
      case 'endpoints.create': return client.createEndpoint(payload, signal)
      case 'endpoints.patch': return client.patchEndpoint(resourceId, payload, signal)
      case 'endpoints.delete': return client.deleteEndpoint(resourceId, signal)
      case 'endpoints.deploy': return client.deployModel(resourceId, payload, signal)
      case 'endpoints.undeploy': return client.undeployModel(resourceId, payload, signal)
      case 'endpoints.mutateDeployedModel': return client.mutateDeployedModel(resourceId, payload, signal)
      case 'models.list': return client.listModels(signal, typeof input.pageSize === 'number' ? input.pageSize : 100, typeof input.pageToken === 'string' ? input.pageToken : undefined)
      case 'models.get': return client.getModel(resourceId, signal)
      case 'models.delete': return client.deleteModel(resourceId, signal)
      case 'tuningJobs.list': return client.listTuningJobs(signal, typeof input.pageSize === 'number' ? input.pageSize : 100, typeof input.pageToken === 'string' ? input.pageToken : undefined)
      case 'tuningJobs.get': return client.getTuningJob(resourceId, signal)
      case 'tuningJobs.create': return client.createTuningJob(payload, signal)
      case 'tuningJobs.cancel': return client.cancelTuningJob(resourceId, signal)
      case 'tuningJobs.rebase': return client.rebaseTunedModel(payload, signal)
      case 'operations.get': return client.getOperation(String(input.operationName || ''), signal, input.apiVersion === 'v1beta1' ? 'v1beta1' : 'v1')
      case 'modelGarden.model.get': return client.getPublisherModel(String(input.publisherModel || ''), signal)
      case 'modelGarden.eula.check': return client.checkModelEula(String(input.publisherModel || ''), signal)
      case 'modelGarden.eula.accept': return client.acceptModelEula(String(input.publisherModel || ''), signal)
      case 'modelGarden.enable': return client.enablePublisherModel(String(input.publisherModel || ''), signal)
      case 'iam.getPolicy': return client.getIamPolicy(String(input.resource || ''), typeof input.requestedPolicyVersion === 'number' ? input.requestedPolicyVersion : 3, signal)
      case 'iam.testPermissions': return client.testIamPermissions(String(input.resource || ''), Array.isArray(input.permissions) ? input.permissions.filter((item): item is string => typeof item === 'string') : [], signal)
      default: throw new Error('Unsupported Google Vertex control-plane operation')
    }
  }

  const discoverProviderModels = async (profileName: string, signal: AbortSignal, refresh = false): Promise<ProviderModelDiscovery> => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(profileName)) throw new Error('Unknown provider profile: invalid profile name')
    const stored = runtime.cfg.providers?.[profileName]
    if (!stored) throw new Error(`Unknown provider profile: ${profileName}`)
    const config = resolveProviderConfig(runtime.cfg, profileName)
    const adapter = createProvider(config)
    const adapterDescriptor = listProviderAdapters().find(item => item.id === adapter.adapterId)
    if (adapterDescriptor?.capabilities.modelDiscovery !== 'supported' || typeof adapter.listModels !== 'function') {
      throw new Error(`Provider adapter "${adapter.adapterId}" does not support provider-native model discovery`)
    }
    const providerDescriptor = config.descriptorId ? getProviderDescriptor(config.descriptorId) : undefined
    const isVertexPublisher = providerDescriptor?.id === 'google-vertex-gemini' || providerDescriptor?.id === 'google-vertex-anthropic'
    const discoveryMethod = isVertexPublisher ? 'google-vertex-publisher' : providerDescriptor?.modelDiscovery?.strategy || 'adapter'
    const vertexCatalogWarning = isVertexPublisher
      ? 'Model Garden results are publisher-catalog entries, not a guarantee that this project or location can invoke them. Check regional availability, access requirements, EULA acceptance, model enablement, IAM and quota before selecting a model.'
      : undefined
    const cacheIdentity = crypto.createHash('sha256').update(JSON.stringify({
      profileName,
      descriptorId: providerDescriptor?.id || '',
      discoveryMethod,
      adapterId: adapter.adapterId,
      baseUrl: config.baseUrl,
      accountId: config.accountId || '',
      credentialRef: config.credentialRef || '',
      authMethod: config.authMethod || '',
      // AWS named profiles can resolve to different accounts while sharing the
      // same Bedrock endpoint and auth method; never reuse another profile's
      // model/inference-profile inventory.
      awsProfile: config.awsProfile || '',
      vertexProject: config.vertexProject || '',
      vertexLocation: config.vertexLocation || '',
      credentialFingerprint: config.apiKey
        ? crypto.createHash('sha256').update(config.apiKey).digest('hex')
        : '',
    })).digest('hex')
    const cached = providerModelCache.get(cacheIdentity)
    if (cached) {
      // Refresh recency without exposing secrets or retaining more than the bounded cache size.
      providerModelCache.delete(cacheIdentity)
      providerModelCache.set(cacheIdentity, cached)
    }
    if (!refresh && cached && Date.now() - cached.fetchedAt < providerModelCacheTtlMs) {
      return { profileName, adapterId: adapter.adapterId, discoveryMethod, source: 'provider-native', fetchedAt: cached.fetchedAt, cacheStatus: 'fresh', models: cached.models, ...(vertexCatalogWarning ? { warning: vertexCatalogWarning } : {}) }
    }
    try {
      const models = await adapter.listModels(signal)
      if (signal.aborted) throw signal.reason || new Error('Provider model discovery was cancelled')
      const fetchedAt = Date.now()
      providerModelCache.set(cacheIdentity, { fetchedAt, models })
      while (providerModelCache.size > providerModelCacheMaxEntries) {
        const oldest = providerModelCache.keys().next().value
        if (oldest === undefined) break
        providerModelCache.delete(oldest)
      }
      return { profileName, adapterId: adapter.adapterId, discoveryMethod, source: 'provider-native', fetchedAt, cacheStatus: 'updated', models, ...(vertexCatalogWarning ? { warning: vertexCatalogWarning } : {}) }
    } catch (error) {
      if (signal.aborted) throw signal.reason || new Error('Provider model discovery was cancelled')
      if (cached && Date.now() - cached.fetchedAt <= providerModelCacheMaxStaleMs) {
        return {
          profileName,
          adapterId: adapter.adapterId,
          discoveryMethod,
          source: 'provider-native',
          fetchedAt: cached.fetchedAt,
          cacheStatus: 'stale',
          models: cached.models,
          warning: [vertexCatalogWarning, 'The provider catalog could not be refreshed. Showing the last successful results.'].filter(Boolean).join(' '),
        }
      }
      if (cached) providerModelCache.delete(cacheIdentity)
      const detail = error instanceof Error && /^(?:Provider model discovery failed with HTTP \d{3}|Provider model discovery endpoint returned a redirect, which is not allowed|Provider model discovery request timed out)$/.test(error.message)
        ? error.message
        : 'Provider model discovery could not be completed. Check endpoint access and credentials.'
      throw new Error(detail)
    }
  }

  // Provider profile mutations and live router replacement are one serialized
  // operation. If the replacement cannot be built, restore the exact prior
  // config bytes so disk and the still-live router cannot silently diverge.
  let providerConfigMutation = Promise.resolve()
  async function mutateProviderConfiguration<T>(operation: () => Promise<T>): Promise<T> {
    const previous = providerConfigMutation
    let release!: () => void
    providerConfigMutation = new Promise<void>(resolve => { release = resolve })
    await previous
    try {
      const filePath = await getProviderConfigPath(runtime.cwd)
      let original: Uint8Array | undefined
      try { original = await fs.readFile(filePath) }
      catch (error) { if ((error as { code?: string }).code !== 'ENOENT') throw error }

      try {
        const result = await operation()
        await runtime.reloadProviderConfiguration()
        return result
      } catch (error) {
        if (original === undefined) {
          await fs.rm(filePath, { force: true }).catch(() => undefined)
        } else {
          const directory = path.dirname(filePath)
          await fs.mkdir(directory, { recursive: true, mode: 0o700 })
          if (process.platform !== 'win32') await fs.chmod(directory, 0o700).catch(() => undefined)
          const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.rollback`
          const handle = await fs.open(temporary, 'wx', 0o600)
          try { await handle.writeFile(original); await handle.sync() }
          finally { await handle.close() }
          await fs.rename(temporary, filePath)
          if (process.platform !== 'win32') await fs.chmod(filePath, 0o600).catch(() => undefined)
        }
        // Reload the restored bytes when possible. The prior live router is
        // already intact because reload validates before publishing changes.
        await runtime.reloadProviderConfiguration().catch(() => undefined)
        throw error
      }
    } finally {
      release()
    }
  }

  async function executeCommand(command: ApiCommand): Promise<CommandResult> {
    const validated = validateCommandEnvelope(command) as ApiCommand
    const payload = validated.payload && typeof validated.payload === 'object' && !Array.isArray(validated.payload)
      ? validated.payload as Record<string, unknown>
      : {}

    if (validated.kind === 'task.cancel' || validated.kind === 'task.resume' || validated.kind === 'task.send') {
      await assertTaskScope(String(payload.taskId ?? ''))
    } else {
      await assertSessionScope(validated.sessionId)
    }

    const execution = await runtime.ledger.execute(validated, async () => {
      switch (validated.kind) {
        case 'session.queue': {
          const validOrchestrations = new Set(['swarm', 'teamwork', 'review', 'init'])
          const metadata = {
            ...(typeof payload.mode === 'string' ? { mode: payload.mode } : {}),
            ...(typeof payload.agent === 'string' ? { agent: payload.agent } : {}),
            ...(typeof payload.autonomous === 'boolean' ? { autonomous: payload.autonomous } : {}),
            ...(typeof payload.orchestration === 'string' && validOrchestrations.has(payload.orchestration) ? { orchestration: payload.orchestration } : {}),
            ...(typeof payload.skill === 'string' ? { skill: payload.skill } : {}),
          }
          const result = await runtime.queue.enqueue(validated.sessionId, String(payload.prompt ?? ''), {
            sourceClient: validated.clientId,
            ...(Object.keys(metadata).length ? { metadata } : {}),
          })
          // Queue execution is kicked only after the command ledger commits its
          // receipt. Starting a worker inside this transaction would inherit
          // its async mutation context and race the receipt's durable sequence.
          return { result }
        }
        case 'session.queue.edit':
          return { result: await runtime.queue.edit(validated.sessionId, String(payload.queueId ?? ''), String(payload.prompt ?? '')) }
        case 'session.queue.cancel':
          return { result: await runtime.queue.cancel(validated.sessionId, String(payload.queueId ?? '')) }
        case 'session.queue.move': {
          const direction = Number(payload.direction) < 0 ? -1 : 1
          return { result: await runtime.queue.move(validated.sessionId, String(payload.queueId ?? ''), direction as -1 | 1) }
        }
        case 'session.interrupt':
        case 'session.abort': {
          const interrupted = runtime.interrupt(validated.sessionId)
          return { result: { sessionId: validated.sessionId, interrupted } }
        }
        case 'session.compact':
          return { result: await runtime.compactSession(validated.sessionId) }
        case 'session.undo':
          return { result: await runtime.store.undo(validated.sessionId, runtime.cwd) }
        case 'session.redo':
          return { result: await runtime.store.redo(validated.sessionId, runtime.cwd) }
        case 'session.fork':
          return { result: await runtime.store.fork(validated.sessionId, Number.isFinite(Number(payload.at)) ? Number(payload.at) : undefined) }
        case 'permission.resolve': {
          const resolution: PermissionResolution = {
            commandId: validated.commandId,
            clientId: validated.clientId,
            decision: payload.decision === 'always' ? 'always' : payload.decision === 'deny' ? 'deny' : 'once',
          }
          return { result: await runtime.store.resolvePermission(validated.sessionId, String(payload.requestId ?? ''), resolution) }
        }
        case 'question.answer':
        case 'question.reject':
        case 'question.cancel': {
          const disposition = validated.kind === 'question.answer' ? 'replied' : validated.kind === 'question.reject' ? 'rejected' : 'cancelled'
          const resolution: QuestionResolution = {
            commandId: validated.commandId,
            clientId: validated.clientId,
            disposition,
            answers: Array.isArray(payload.answers)
              ? payload.answers.map((item: unknown) => Array.isArray(item) ? item.map(String) : [String(item)])
              : disposition === 'replied' ? [] : undefined,
          }
          return { result: await runtime.store.resolveQuestion(validated.sessionId, String(payload.requestId ?? ''), resolution) }
        }
        case 'task.cancel':
          return { result: await runtime.tasks.cancel(String(payload.taskId ?? '')) }
        case 'task.resume':
          return { result: await runtime.tasks.resume(String(payload.taskId ?? ''), String(payload.prompt ?? '')) }
        case 'task.send':
          return { result: await runtime.tasks.queuePrompt(String(payload.taskId ?? ''), String(payload.prompt ?? '')) }
        default:
          throw new Error(`Command ${validated.kind} is not available through the HTTP API`)
      }
    })
    if (validated.kind === 'session.queue' && execution.receipt.status === 'accepted') {
      // Run after the ledger's AsyncLocalStorage transaction has closed, so
      // the queue worker acquires its own session mutation lease.
      queueMicrotask(() => { void runtime.kickQueue?.(validated.sessionId) })
    }
    return execution
  }

  const sessionHistory = async (id: string) => {
    const x = await assertSessionScope(id)
    return {
      meta: x.meta,
      messages: runtime.store.visibleMessages(x),
      sequence: await runtime.store.currentSequence(id),
      revision: await runtime.store.revision(id),
    }
  }

  return {
    health: () => ({ ok: true, name: 'termagent' as const, version: VERSION, node: process.version, platform: process.platform, arch: process.arch, ...(runtime.getDaemonInfo?.() ? { daemon: runtime.getDaemonInfo() } : {}) }),
    info: () => ({
      name: 'termagent' as const,
      version: VERSION,
      cwd: runtime.cwd,
      provider: runtime.getProvider().id,
      model: runtime.getProvider().model,
      features: ['sessions', 'history', 'events', 'streaming', 'permissions', 'questions', 'tasks', 'subagents', 'diff', 'context', 'runtime-status', 'client-sdk', 'commands', 'provider-credentials', 'provider-credential-audit', 'provider-scope-approval', 'provider-profiles', 'provider-account-attachment', 'provider-oauth-pkce', 'provider-oauth-refresh', 'provider-oauth-device-code', 'provider-command-auth', 'provider-native-model-discovery', 'provider-public-model-catalog', 'provider-google-vertex-model-garden-discovery', 'provider-google-vertex-embeddings', 'provider-google-vertex-imagen', 'provider-google-vertex-endpoint-lifecycle', 'provider-google-vertex-tuning-jobs', 'provider-google-vertex-control-plane', 'mcp-server-management', 'mcp-resources', 'mcp-prompts', 'mcp-resource-subscriptions', 'mcp-roots', 'mcp-stdio', 'mcp-streamable-http', 'mcp-oauth-pkce', 'mcp-oauth-resource-binding', 'mcp-oauth-refresh', 'knowledge', 'operational-health', 'notifications', 'telegram-companion', 'automations'],
    }),
    mcpServers: async () => ({ servers: runtime.mcp.list() }),
    mcpPromptCommands: async () => ({ commands: runtime.mcp.promptCommandSummaries() }),
    mcpResourceSubscriptions: async () => ({ subscriptions: runtime.mcp.resourceSubscriptionSummaries() }),
    mcpResourceUpdates: async (after = 0, limit = 100) => runtime.mcp.listResourceUpdates(after, limit),
    subscribeMCPResource: async (server: string, uri: string) => ({ subscription: await runtime.mcp.subscribeResource(server, uri) }),
    unsubscribeMCPResource: async (server: string, uri: string) => ({ subscription: await runtime.mcp.unsubscribeResource(server, uri) }),
    getMCPPrompt: async (server: string, promptName: string, args: Record<string, string> = {}) => ({ prompt: await runtime.mcp.executePromptCommand(server, promptName, args) }),
    addMCPServer: async (name: string, config: import('../config/config.js').MCPServer) => {
      const server = await runtime.mcp.add(name, config)
      runtime.cfg.mcp = { ...(runtime.cfg.mcp || {}), [name]: config }
      return { server }
    },
    connectMCPServer: async (name: string) => ({ server: await runtime.mcp.connect(name) }),
    disconnectMCPServer: async (name: string) => ({ server: await runtime.mcp.disconnect(name) }),
    reconnectMCPServer: async (name: string) => ({ server: await runtime.mcp.reconnect(name) }),
    startMCPOAuth: async (name: string) => runtime.mcp.startOAuth(name),
    mcpOAuthStatus: async (name: string, attemptId: string) => runtime.mcp.oauthStatus(name, attemptId),
    completeMCPOAuth: async (name: string, attemptId: string, redirectUrl: string) => runtime.mcp.completeOAuth(name, attemptId, redirectUrl),
    cancelMCPOAuth: async (name: string, attemptId: string) => runtime.mcp.cancelOAuth(name, attemptId),
    removeMCPServer: async (name: string) => {
      const result = await runtime.mcp.remove(name)
      const next = { ...(runtime.cfg.mcp || {}) }; delete next[name]; runtime.cfg.mcp = next
      return result
    },
    providerCredentials: async (providerId?: string) => ({ accounts: await runtime.credentials.list(providerId) }),
    providerCredential: async (id: string) => {
      const account = await runtime.credentials.get(id)
      if (!account) throw new Error(`Unknown provider credential: ${id}`)
      return { account }
    },
    providerCredentialAudit: async (options: { after?: number; limit?: number } = {}) => ({
      events: await runtime.credentials.audit(options),
    }),
    createProviderCredential: async (input: { providerId: string; value: string; label?: string; expiresAt?: number }, actor: ProviderCredentialActor) => ({
      account: await runtime.credentials.create(input, actor),
    }),
    updateProviderCredential: async (id: string, updates: { label?: string; expiresAt?: number | null }, actor: ProviderCredentialActor) => ({
      account: await runtime.credentials.update(id, updates, actor),
    }),
    revokeProviderCredential: async (id: string, actor: ProviderCredentialActor) => ({
      account: await runtime.credentials.revoke(id, actor),
    }),
    removeProviderCredential: async (id: string, actor: ProviderCredentialActor) => ({
      removed: await runtime.credentials.remove(id, actor),
    }),
    providerProfiles: getProviderProfileCatalog,
    awsProfiles: async (signal?: AbortSignal) => ({ profiles: await listAwsCliProfiles(5_000, signal) }),
    discoverProviderModels,
    googleVertexEmbeddings,
    googleVertexGenerateImages,
    googleVertexReadImage,
    googleVertexControl,
    publicProviderCatalog: (query: { query?: string; providerId?: string; offset?: number; limit?: number; refresh?: boolean; signal?: AbortSignal } = {}) => getPublicProviderCatalog(query),
    saveProviderProfile: async (draft: Omit<ProviderProfileDraft, 'apiKey'>, existingName?: string) => {
      await mutateProviderConfiguration(() => persistProviderProfile(runtime.cwd, draft, existingName))
      return getProviderProfileCatalog()
    },
    removeProviderProfile: async (name: string) => {
      await mutateProviderConfiguration(() => deleteProviderProfile(runtime.cwd, name))
      // Never serialize a removed config object: older profiles may contain
      // raw apiKey, headers, custom options or endpoint URL credentials.
      return { removed: true, ...(await getProviderProfileCatalog()) }
    },
    activateProviderProfile: async (name: string, actor?: ProviderCredentialActor) => {
      const result = await mutateProviderConfiguration(() => persistActiveProviderProfile(runtime.cwd, name))
      if (result.profile.credentialRef) await runtime.credentials.recordActivation(result.profile.credentialRef, actor)
      return getProviderProfileCatalog()
    },
    attachProviderCredential: async (name: string, credentialId: string, actor: ProviderCredentialActor) => {
      await mutateProviderConfiguration(() => attachCredentialToProviderProfile(runtime.cwd, name, credentialId, { actor, recordAudit: false }))
      await runtime.credentials.recordActivation(credentialId, actor)
      return getProviderProfileCatalog()
    },
    startProviderOAuth: async (profileName: string) => runtime.oauth.start(profileName),
    providerOAuthStatus: async (attemptId: string) => runtime.oauth.status(attemptId),
    completeProviderOAuth: async (attemptId: string, redirectUrl: string, actor: ProviderCredentialActor) => {
      const completed = await runtime.oauth.complete(attemptId, redirectUrl, actor)
      try {
        await mutateProviderConfiguration(() => attachCredentialToProviderProfile(runtime.cwd, completed.profileName, completed.account.id, { actor, recordAudit: false }))
        await runtime.credentials.recordActivation(completed.account.id, actor)
      } catch (error) {
        await runtime.credentials.remove(completed.account.id, actor).catch(() => false)
        throw error
      }
      return { account: completed.account, ...(await getProviderProfileCatalog()) }
    },
    cancelProviderOAuth: async (attemptId: string) => runtime.oauth.cancel(attemptId),
    startProviderDeviceCode: async (profileName: string, actor: ProviderCredentialActor) => runtime.oauth.startDeviceCode(profileName, actor),
    providerDeviceCodeStatus: async (attemptId: string) => runtime.oauth.statusDeviceCode(attemptId),
    cancelProviderDeviceCode: async (attemptId: string) => runtime.oauth.cancelDeviceCode(attemptId),
    startProviderCommandAuth: async (profileName: string, actor: ProviderCredentialActor) => runtime.commandAuth.start(profileName, actor),
    providerCommandAuthStatus: async (attemptId: string) => runtime.commandAuth.status(attemptId),
    cancelProviderCommandAuth: async (attemptId: string) => runtime.commandAuth.cancel(attemptId),
    status: async () => {
      const currentProvider = runtime.getProvider()
      const routerDiag = typeof (currentProvider as Partial<ProviderRouter>).diagnostics === 'function'
        ? (currentProvider as ProviderRouter).diagnostics()
        : undefined
      const activeConfig = currentProvider.config
      const limits = resolveContextLimits({ providerConfig: activeConfig, configuredContextWindow: runtime.cfg.maxContextTokens })
      const caps = resolveModelCapabilities(activeConfig)
      const providerDiagnostics = routerDiag
        ? {
            ...routerDiag,
            active: {
              ...routerDiag.active,
              contextWindow: limits.contextWindow,
              contextSource: limits.contextSource,
              maxOutputTokens: limits.maxOutputTokens,
              outputSource: limits.outputSource,
            },
          }
        : {
            active: {
              providerId: activeConfig?.providerId || activeConfig?.provider || currentProvider.id,
              ...(activeConfig?.descriptorId ? { descriptorId: activeConfig.descriptorId } : {}),
              adapterId: currentProvider.adapterId || activeConfig?.adapterId || activeConfig?.provider || currentProvider.id,
              ...(currentProvider.protocol || activeConfig?.protocol ? { protocol: currentProvider.protocol || activeConfig?.protocol } : {}),
              model: currentProvider.model,
              ...(activeConfig?.accountId ? { accountId: activeConfig.accountId } : {}),
              credentialSource: describeCredentialSource(activeConfig),
              contextWindow: limits.contextWindow,
              contextSource: limits.contextSource,
              maxOutputTokens: limits.maxOutputTokens,
              outputSource: limits.outputSource,
              capabilities: { ...caps.capabilities },
              capabilityProvenance: { source: caps.provenance.source, ...(caps.provenance.detail ? { detail: caps.provenance.detail } : {}) },
            },
            fallbacks: 0,
            errors: 0,
          }
      const lockStats = typeof (runtime.store as any).stateLockDiagnostics === 'function'
        ? (runtime.store as any).stateLockDiagnostics()
        : undefined
      const lockDiagnostics = lockStats ? {
        acquisitions: Number(lockStats.acquisitions || 0),
        contentions: Number(lockStats.contentions || 0),
        reclaims: Number(lockStats.staleReclaims || 0),
        timeouts: Number(lockStats.timeouts || 0),
        retries: Number(lockStats.retries || 0),
        maxWaitMs: Number(lockStats.waitMsMax || 0),
        maxHoldMs: Number(lockStats.holdMsMax || 0),
      } : undefined
      return {
        name: 'termagent' as const,
        version: VERSION,
        cwd: runtime.cwd,
        provider: currentProvider.id,
        model: currentProvider.model,
        mode: runtime.getMode(),
        runningSessions: (await runtime.tasks.list())
          .filter((task: any) => typeof task.cwd === 'string' && isWithinWorkspace(task.cwd))
          .filter((task: any) => task.kind === 'agent' && (task.status === 'queued' || task.status === 'running'))
          .map((task: any) => String(task.sessionId ?? ''))
          .filter(Boolean),
        providerDiagnostics,
        ...(lockDiagnostics ? { lockDiagnostics } : {}),
      }
    },
    commands: () => ({
      commands: ['session.queue', 'session.queue.edit', 'session.queue.cancel', 'session.queue.move', 'session.interrupt', 'session.abort', 'session.compact', 'session.undo', 'session.redo', 'session.fork', 'permission.resolve', 'question.answer', 'question.reject', 'question.cancel', 'task.cancel', 'task.resume', 'task.send'],
    }),
    listSessions: async () => {
      const [sessions,tasks]=await Promise.all([runtime.store.list(),runtime.tasks.list()])
      // The kind marker handles current child sessions. The task join also
      // hides child sessions created by earlier releases before that marker
      // existed, without hiding user-created branch/fork sessions.
      const childSessionIds=new Set<string>(tasks
        .filter((task:any)=>task.kind==='agent')
        .map((task:any)=>typeof task.childSessionId==='string'?task.childSessionId:'')
        .filter(Boolean))
      return sessions.filter((item: { id?:string; cwd?: string; kind?: string }) =>
        item.kind !== 'subagent' && !childSessionIds.has(String(item.id||'')) && item.cwd && path.resolve(item.cwd) === workspaceRoot)
    },
    assertSession: assertSessionScope,
    createSession: async (cwd?: string, model?: string) => {
      if (cwd && path.resolve(cwd) !== path.resolve(runtime.cwd)) throw new Error(`Server is scoped to ${runtime.cwd}; start another server for a different project`)
      return await runtime.store.create(runtime.cwd, String(model || runtime.getProvider().model || ''))
    },
    getSession: sessionHistory,
    history: sessionHistory,
    messages: async (id: string, after = 0, limit?: number, tail = false) => {
      const x = await assertSessionScope(id)
      const messages = runtime.store.visibleMessages(x)
      const total = messages.length
      const bounded = limit === undefined ? undefined : Math.max(1, Math.min(500, Number.isSafeInteger(limit) ? limit : 100))
      const offset = tail && bounded !== undefined ? Math.max(0, total - bounded) : numberParam(after)
      const end = bounded === undefined ? total : offset + bounded
      return { messages: messages.slice(offset, end), offset, total }
    },
    events: async (id: string, after = 0) => { await assertSessionScope(id); return runtime.store.durableEvents(id, numberParam(after), 100) },
    currentSequence: async (id: string) => { await assertSessionScope(id); return runtime.store.currentSequence(id) },
    statusForSession: async (id: string) => {
      const x = await assertSessionScope(id)
      return {
        sessionId: id,
        running: runtime.isRunning(id),
        messageCount: runtime.store.visibleMessages(x).length,
        updated: x.meta?.updated,
        sequence: await runtime.store.currentSequence(id),
        revision: await runtime.store.revision(id),
      }
    },
    diff: async (id: string, staged = false) => {
      await assertSessionScope(id)
      return await (await import('../diff/render.js')).renderGitDiff(runtime.cwd, { staged, color: false, maxBytes: runtime.cfg.maxOutputBytes })
    },
    context: async (id: string) => {
      await assertSessionScope(id)
      return runtime.contextSnapshot(id)
    },
    snapshot: async (id: string) => {
      const x = await assertSessionScope(id)
      return {
        version: 1 as const,
        sessionId: id,
        sequence: await runtime.store.currentSequence(id),
        revision: await runtime.store.revision(id),
        capturedAt: Date.now(),
        state: {
          meta: x.meta,
          messages: runtime.store.visibleMessages(x),
          pendingInteractions: await runtime.store.pendingInteractions(id),
          context: await runtime.contextSnapshot(id),
        },
      }
    },
    permissions: async (id: string) => { await assertSessionScope(id); return (await runtime.store.pendingInteractions(id) as InteractionRequestState[]).filter((item: InteractionRequestState) => item.kind === 'permission') },
    questions: async (id: string) => { await assertSessionScope(id); return (await runtime.store.pendingInteractions(id)).filter((item: InteractionRequestState) => item.kind === 'question') },
    todo: async (id: string) => { await assertSessionScope(id); return runtime.store.getTodo(id) },
    queue: async (id: string, activeOnly = true) => { await assertSessionScope(id); return runtime.queue.list(id, activeOnly) },
    checkpoints: async (id: string) => { await assertSessionScope(id); return runtime.store.listCheckpoints(id) },
    checkpoint: async (id: string, label = 'api') => {
      const x = await assertSessionScope(id)
      return runtime.store.checkpoint(id, x.messages, { label })
    },
    restoreCheckpoint: async (id: string, checkpointId: string) => { await assertSessionScope(id); return runtime.store.restoreCheckpoint(id, checkpointId) },
    branchCheckpoint: async (id: string, checkpointId: string, restoreWorkspace = false) => { await assertSessionScope(id); return runtime.store.forkFromCheckpoint(id, checkpointId, { restoreWorkspace }) },
    tasks: async () => (await runtime.tasks.list())
      .filter((task: any) => typeof task.cwd === 'string' && isWithinWorkspace(task.cwd))
      .map(projectTask),
    subagents: async (id: string) => {
      await assertSessionScope(id)
      return buildSubagentWorkspace(await listWorkspaceTasks(), id)
    },
    task: async (id: string) => projectTask(await assertTaskScope(id)),
    taskEvents: async (id: string, limit?: number, after?: number) => {
      await assertTaskScope(id)
      const events = await runtime.tasks.history(id)
      const bounded = limit === undefined ? undefined : Number.isSafeInteger(limit) ? Math.max(1, Math.min(500, limit)) : 100
      const selected = after !== undefined
        ? events.filter((event: { seq: number }) => event.seq > numberParam(after)).slice(0, bounded ?? 100)
        : bounded === undefined ? events : events.slice(-bounded)
      return selected.map(projectTaskEvent)
    },
    taskOutput: async (id: string, maxBytes = 20_000, tail = true) => { await assertTaskScope(id); return runtime.tasks.readOutput(id, maxBytes, tail) },
    agents: () => ({ builtin: ['build', 'plan', 'explore'], custom: runtime.customAgents.map((agent: any) => ({ name: String(agent.name || ''), description: String(agent.description || ''), ...(typeof agent.readOnly === 'boolean' ? { readOnly: agent.readOnly } : {}) })) }),
    skills: () => ({ skills: runtime.skills.map((s: any) => {
      const registered = runtime.customCommands.find((command: any) => command.skillId === s.id)
      return { id: s.id, name: s.name, description: s.description, userInvocable: s.userInvocable !== false, disableModelInvocation: Boolean(s.disableModelInvocation), ...(s.argumentHint ? { argumentHint: s.argumentHint } : {}), ...(registered ? { commandName: registered.name } : {}) }
    }) }),
    discoverSkills: async (query = '', refresh = false) => {
      const trimmed = String(query || '').trim()
      if (trimmed) {
        const skills = await searchSkillsSh(trimmed, 30)
        return { skills, source: 'skills.sh/search', fetchedAt: Date.now(), cached: false }
      }
      return fetchSkillsShCatalog({ forceRefresh: Boolean(refresh) })
    },
    installSkill: async (input: { source?: string; skillId?: string; name?: string; scope?: 'project' | 'user' }) => {
      const source = String(input?.source || '').trim()
      const skillId = String(input?.skillId || '').trim()
      if (!source || !skillId) throw new Error('Skill source and skillId are required.')
      const scope = input?.scope === 'project' ? 'project' : 'user'
      const installRoot = scope === 'project' ? workspaceRoot : (process.env.HOME || workspaceRoot)
      const installed = await installSkillsShSkill(source, skillId, installRoot)
      const catalog = await loadSkillCatalog(workspaceRoot)
      const nextSkills = catalog.list()
      runtime.skills.splice(0, runtime.skills.length, ...nextSkills)
      const projected = runtime.skills.map((s: any) => {
        const registered = runtime.customCommands.find((command: any) => command.skillId === s.id)
        return { id: s.id, name: s.name, description: s.description, userInvocable: s.userInvocable !== false, disableModelInvocation: Boolean(s.disableModelInvocation), ...(s.argumentHint ? { argumentHint: s.argumentHint } : {}), ...(registered ? { commandName: registered.name } : {}) }
      })
      return { installed, skills: projected }
    },
    plugins: async () => {
      const [discovered, installed, marketplaces] = await Promise.all([
        discoverPluginPackages(workspaceRoot, runtime.cfg.plugins || []),
        loadInstalledPlugins().catch(() => ({ version: 2, plugins: {} })),
        loadKnownMarketplacesSafe().catch(() => ({ version: 1, marketplaces: {} })),
      ])
      return {
        packages: discovered.packages.map((pkg: any) => ({
          name: pkg.manifest?.name || pkg.name || path.basename(pkg.rootDir || ''),
          version: pkg.manifest?.version || '',
          description: pkg.manifest?.description || '',
          source: pkg.source || 'local',
          enabled: pkg.enabled !== false,
          rootDir: pkg.rootDir || '',
        })),
        errors: discovered.errors,
        installed: installed.plugins || {},
        marketplaces: (marketplaces as any).marketplaces || marketplaces || {},
      }
    },
    tools: () => ({ tools: runtime.registry.list().map((t: any) => ({ name: t.name, description: t.description, risk: t.risk, schema: t.schema })) }),
    models: () => {
      const profiles = Object.entries(runtime.cfg.providers || {}).map(([name, p]: any) => ({
        name,
        provider: p.provider,
        model: p.model,
        baseUrl: (() => { try { return new URL(String(p.baseUrl)).origin } catch { return 'custom endpoint' } })(),
        variants: Object.keys(p.variants || {}).map((v: string) => ({
          name: v,
          ...(p.variants[v]?.reasoningEffort ? { reasoningEffort: p.variants[v].reasoningEffort } : {}),
          ...(Number.isFinite(p.variants[v]?.temperature) ? { temperature: p.variants[v].temperature } : {}),
          ...(Number.isFinite(p.variants[v]?.maxTokens) ? { maxTokens: p.variants[v].maxTokens } : {}),
        })),
      }))
      return {
        active: { provider: runtime.getProvider().id, model: runtime.getProvider().model },
        profiles,
        // Project configuration is not a browser API. Project only the known
        // routing selectors and smart-routing knobs; never serialize arbitrary
        // config objects where a future field could carry a credential or prompt.
        routing: Object.fromEntries(
          ['default', 'planning', 'building', 'verification', 'subagent']
            .flatMap((key) => {
              const value = (runtime.cfg.routing as Record<string, unknown> | undefined)?.[key]
              return typeof value === 'string' && value.length <= 128 ? [[key, value]] : []
            }),
        ),
        smartRouting: {
          enabled: Boolean(runtime.cfg.smartRouting?.enabled),
          ...(typeof runtime.cfg.smartRouting?.simpleModel === 'string' ? { simpleModel: runtime.cfg.smartRouting.simpleModel.slice(0, 128) } : {}),
          ...(typeof runtime.cfg.smartRouting?.strongModel === 'string' ? { strongModel: runtime.cfg.smartRouting.strongModel.slice(0, 128) } : {}),
        },
      }
    },
    prompt: async (id: string, prompt: string, options: ApiPromptOptions = {}): Promise<PromptResult> => {
      const x = await assertSessionScope(id)
      const result = await runtime.runPrompt(id, x.messages, prompt, {
        mode: options.mode,
        autonomous: options.autonomous,
        orchestration: options.orchestration,
        goal: options.goal,
        customAgent: typeof options.agent === 'string' ? runtime.customAgents.find((item: any) => item.name === options.agent) : undefined,
        skill: typeof options.skill === 'string' ? options.skill : undefined,
        images: options.images,
        documents: options.documents,
        signal: options.signal,
        onText: options.onText,
        onReasoning: options.onReasoning,
        onTool: options.onTool,
        onToolResult: options.onToolResult,
        onStatus: options.onStatus,
        onQuestion: (questions: unknown[], signal?: AbortSignal) => waitForQuestion(id, questions, signal, options.onQuestionAsked),
      })
      return { sessionId: id, text: result }
    },
    goal: async (id: string) => {
      await assertSessionScope(id)
      return { goal: (await runtime.getGoal?.(id)) ?? null }
    },
    pauseGoal: async (id: string, reason?: string) => {
      await assertSessionScope(id)
      return { goal: await runtime.pauseGoal(id, reason) }
    },
    clearGoal: async (id: string) => {
      await assertSessionScope(id)
      return await runtime.clearGoal(id)
    },
    getSideThread: async (id: string) => {
      await assertSessionScope(id)
      return { entries: runtime.getSideThread?.(id) ?? [] }
    },
    askSideThread: async (id: string, question: string, opts: { signal?: AbortSignal } = {}) => {
      await assertSessionScope(id)
      return await runtime.askSideThread(id, question, opts)
    },
    clearSideThread: async (id: string) => {
      await assertSessionScope(id)
      runtime.clearSideThread?.(id)
      return { entries: [] }
    },
    listWorktrees: async () => await worktrees.list(workspaceRoot),
    createWorktree: async (input: { name?: string; branch?: string; from?: string } = {}) => await worktrees.create(workspaceRoot, input),
    removeWorktree: async (input: { target: string; force?: boolean }) => await worktrees.remove(workspaceRoot, input),
    pruneWorktrees: async () => await worktrees.prune(workspaceRoot),
    homeMemoryStatus: async () => await homeMemory.status(),
    homeMemoryList: async (scope?: string) => ({ entries: await homeMemory.list(scope) }),
    homeMemorySearch: async (query: string) => ({ hits: await homeMemory.search(query) }),
    homeMemoryRead: async (relPath: string) => await homeMemory.read(relPath),
    homeMemoryWrite: async (relPath: string, content: string) => await homeMemory.write(relPath, content),
    homeMemoryRemove: async (relPath: string) => await homeMemory.remove(relPath),
    homeMemoryMaintain: async (force = false) => {
      const check = force ? { due: true, state: await homeMemory.readState() } : await homeMemory.isMaintenanceDue()
      if (!check.due) return { due: false, initializedWatermark: Boolean((check as { initializedWatermark?: boolean }).initializedWatermark), rootDir: homeMemory.rootDir }
      const since = check.state?.lastRunAt ?? 0
      const metas = await runtime.store.list()
      const inputs = []
      for (const meta of metas.slice(0, 50)) {
        if (meta.updated < since && !force) continue
        const loaded = await runtime.store.load(meta.id).catch(() => null)
        if (!loaded) continue
        inputs.push({ id: meta.id, title: meta.title || meta.id, cwd: meta.cwd || workspaceRoot, updatedAt: meta.updated || Date.now(), messages: loaded.messages })
      }
      const transcripts = collectMaintenanceTranscripts(inputs, force ? 0 : since, check.state?.lastSessionId)
      if (!transcripts) {
        await homeMemory.writeState({ ...(check.state || {}), lastRunAt: Date.now() })
        return { due: false, rootDir: homeMemory.rootDir }
      }
      const prompt = buildHomeMemoryMaintenancePrompt(homeMemory.rootDir, homeMemory.skillsDir, transcripts)
      await homeMemory.writeState({ ...(check.state || {}), lastRunAt: Date.now() })
      return { due: true, prompt, rootDir: homeMemory.rootDir }
    },
    findQuestion,
    executeCommand,
    listKnowledge: async (options: { includeStale?: boolean; includeInvalidated?: boolean; kinds?: readonly KnowledgeKind[] } = {}) => ({
      records: await knowledgeStore.list(options),
    }),
    searchKnowledge: async (options: { query: string; kinds?: readonly KnowledgeKind[]; tags?: readonly string[]; includeStale?: boolean; includeInvalidated?: boolean; checkDrift?: boolean; limit?: number }) => {
      const result = await knowledgeStore.search(options)
      return {
        records: result.hits.map(hit => hit.record),
        hits: result.hits,
        retrievalMode: result.retrievalMode,
        totalExamined: result.totalExamined,
      }
    },
    getKnowledge: async (id: string) => {
      const record = await knowledgeStore.get(id)
      if (!record) throw new Error(`Knowledge record not found: ${id}`)
      return { record }
    },
    saveKnowledge: async (input: SaveKnowledgeInput) => ({
      record: await knowledgeStore.save(input),
    }),
    invalidateKnowledge: async (id: string, options: { reason: string; by?: string; supersededBy?: string }) => ({
      record: await knowledgeStore.invalidate(id, options),
    }),
    verifyKnowledge: async (id: string, options: { by?: string; refreshFileRefs?: boolean } = {}) => ({
      record: await knowledgeStore.verify(id, options),
    }),
    checkKnowledgeInvalidations: async () => knowledgeStore.checkInvalidations(),
    derivedRepoFacts: async () => ({
      facts: await knowledgeStore.collectDerivedRepoFacts(),
    }),
    exportKnowledge: async (options: { includeInvalidated?: boolean } = {}) => knowledgeStore.exportKnowledge(options),
    importKnowledge: async (bundle: unknown, options: KnowledgeImportOptions = {}) => knowledgeStore.importKnowledge(bundle, options),
    listKnowledgeBackups: async () => ({
      backups: await knowledgeStore.listBackups(),
    }),
    rollbackKnowledgeImport: async (backupId: string) => knowledgeStore.rollbackImport(backupId),
    operationalHealth: async () => {
      const health = await collectDaemonHealth({
        owner: (runtime.getDaemonInfo?.() ?? runtime.daemonInfo?.()) ?? null,
        outbox: notificationOutbox,
        automationManager,
        telegram: telegramCompanion,
      })
      const watchdog = await daemonWatchdog.evaluate(health)
      return { health, watchdog: { status: watchdog.status, processFailure: watchdog.processFailure, consecutiveStaleTicks: watchdog.consecutiveStaleTicks, recommendedExitCode: watchdog.recommendedExitCode, notificationTransition: watchdog.notificationTransition } }
    },
    recoverOperationalState: async () => recoverDaemonAfterRestart({ outbox: notificationOutbox, automationManager }),
    listNotifications: async (filter: OutboxListFilter = {}) => ({ records: await notificationOutbox.list(filter) }),
    getNotificationPreferences: async () => ({ preferences: await notificationOutbox.getPreferences() }),
    updateNotificationPreferences: async (patch: Partial<NotificationPreferences>) => ({ preferences: await notificationOutbox.updatePreferences(patch) }),
    enqueueNotification: async (intent: NotificationIntent) => {
      const result = await notificationOutbox.enqueue(intent)
      if (result.action === 'enqueued' || result.action === 'coalesced') {
        telegramService.scheduleDispatchSoon()
      }
      return result
    },
    notificationAudit: async (limit = 100) => ({ entries: await notificationOutbox.readAuditLog(limit) }),
    recoverOutboxClaims: async () => notificationOutbox.recoverStaleClaims(),
    telegramStatus: async () => ({
      ...(await telegramCompanion.getStatus()),
      pollingActive: telegramService.isPairingLoopActive(),
    }),
    telegramCreatePairing: async () => {
      const challenge = await telegramCompanion.createPairingChallenge()
      telegramService.ensurePairingPoller()
      return { ...challenge, pollingActive: telegramService.isPairingLoopActive() }
    },
    telegramRevoke: async () => {
      await telegramCompanion.revokeOwner()
      telegramService.stopPairingPoller()
      return {
        revoked: true,
        status: { ...(await telegramCompanion.getStatus()), pollingActive: telegramService.isPairingLoopActive() },
      }
    },
    telegramDispatchPending: async (maxBatch = 10) => notificationOutbox.dispatchPending(telegramCompanion, { maxBatch }),
    telegramPollUpdates: async () => {
      const updates = await telegramCompanion.pollUpdates()
      const status = { ...(await telegramCompanion.getStatus()), pollingActive: telegramService.isPairingLoopActive() }
      const paired = updates.some(u => u.action === 'paired')
      if (paired) telegramService.stopPairingPoller()
      return { processed: updates.length, paired, updates, status }
    },
    telegramConfigureToken: async (botToken: string, options: { verify?: boolean; clearWebhook?: boolean } = {}) => {
      const result = await telegramCompanion.configureBotToken(botToken, options)
      if (result.status.hasPendingChallenge && !result.status.paired && result.status.ingressMode === 'polling' && !result.webhookActive) {
        telegramService.ensurePairingPoller()
      }
      return {
        ...result,
        status: { ...result.status, pollingActive: telegramService.isPairingLoopActive() },
      }
    },
    telegramClearToken: async () => {
      const result = await telegramCompanion.clearBotToken()
      if (!result.status.tokenConfigured) telegramService.stopPairingPoller()
      return {
        ...result,
        status: { ...result.status, pollingActive: telegramService.isPairingLoopActive() },
      }
    },
    telegramVerify: async () => {
      const result = await telegramCompanion.verifyBot()
      return {
        ...result,
        status: { ...result.status, pollingActive: telegramService.isPairingLoopActive() },
      }
    },
    telegramClearWebhook: async () => {
      const result = await telegramCompanion.deleteWebhook({ dropPendingUpdates: false })
      if (result.status.hasPendingChallenge && !result.status.paired && result.status.ingressMode === 'polling') {
        telegramService.ensurePairingPoller()
      }
      return {
        ...result,
        status: { ...result.status, pollingActive: telegramService.isPairingLoopActive() },
      }
    },
    telegramTest: async (input: { title?: string; summary?: string } = {}) => {
      const result = await telegramService.sendTestMessage(input)
      return {
        ...result,
        status: { ...result.status, pollingActive: telegramService.isPairingLoopActive() },
      }
    },
    listSchedules: async (includeRemoved = false) => ({ schedules: await automationManager.listSchedules(includeRemoved) }),
    createSchedule: async (input: CreateScheduleInput) => ({ schedule: await automationManager.createSchedule({ ...input, workspaceCwd: input.workspaceCwd || workspaceRoot }) }),
    editSchedule: async (id: string, patch: EditScheduleInput) => ({ schedule: await automationManager.editSchedule(id, patch) }),
    pauseSchedule: async (id: string) => ({ schedule: await automationManager.pauseSchedule(id) }),
    resumeSchedule: async (id: string) => ({ schedule: await automationManager.resumeSchedule(id) }),
    removeSchedule: async (id: string) => ({ schedule: await automationManager.removeSchedule(id) }),
    triggerSchedule: async (id: string) => ({ entry: await automationManager.triggerManual(id) }),
    admitDueSchedules: async () => ({ admitted: await automationManager.admitDueSchedules() }),
    listAutomationLedger: async (limit = 100) => ({ entries: await automationManager.listLedger(limit) }),
    registerWebhook: async (input: RegisterWebhookInput) => ({ webhook: await automationManager.registerWebhook({ ...input, workspaceCwd: input.workspaceCwd || workspaceRoot }) }),
    newConnectionId: () => `conn_${crypto.randomBytes(8).toString('hex')}`,
  }
}

