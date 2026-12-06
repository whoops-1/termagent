import crypto from 'node:crypto'
import type { MCPServer, MCPServerOAuthConfiguration } from '../config/config.js'
import type { CustomCommand } from '../agent/custom.js'
import type { ToolDefinition, ToolProvenance } from '../tools/types.js'
import type { ToolRegistry, ToolRegistration } from '../tools/registry.js'
import { MCPClient, type MCPConnectionState, type MCPPrompt, type MCPResourceSubscriptionStatus, type MCPServerSnapshot } from './client.js'
import { createProviderCredentialService, type ProviderCredentialService } from '../providers/credentials.js'
import { refreshProviderOAuthAccessToken, resolveProviderOAuthAccessToken } from '../providers/oauth.js'
import { MCPOAuthManager, mcpOAuthProviderId, mcpOAuthResourceMatchesServer, type MCPOAuthAttemptView } from './oauth.js'
import { isValidMCPServerName, removeMCPServer, saveMCPServer, validateMCPServerConfig } from './config.js'

type Entry = {
  state: MCPConnectionState
  client?: MCPClient
  connectController?: AbortController
  registrations: ToolRegistration[]
  toolCount: number
  resourceCount: number
  resourceTemplateCount: number
  promptCount: number
  prompts: MCPPrompt[]
  /** LIVE desired subscriptions; retained across reconnects in this daemon process, never persisted. */
  resourceSubscriptions: Set<string>
  protocolEra?: 'legacy' | 'modern'
  error?: string
  serverInfo?: { name?: string; version?: string }
  retryCount: number
  retryTimer?: ReturnType<typeof setTimeout>
}

export type MCPResourceUpdate = { sequence: number; server: string; uri: string; timestamp: number }
export type MCPResourceSubscriptionSummary = { server: string; protocolEra: 'legacy' | 'modern'; requested: string[]; active: string[] }
export type MCPResourceUpdatePage = { updates: MCPResourceUpdate[]; nextSequence: number; currentSequence: number; oldestSequence: number; hasMore: boolean }

export class MCPManager {
  private readonly configs: Record<string, MCPServer>
  private readonly entries = new Map<string, Entry>()
  private readonly connecting = new Map<string, Promise<MCPServerSnapshot>>()
  private readonly registry: ToolRegistry
  private readonly cwd: string
  private readonly credentials: ProviderCredentialService
  private readonly oauth: MCPOAuthManager
  private readonly promptCatalogHandlers = new Set<() => void>()
  private readonly resourceUpdateHandlers = new Set<(update: MCPResourceUpdate) => void>()
  private resourceUpdateSequence = 0
  private readonly resourceUpdateHistory: MCPResourceUpdate[] = []
  private closed = false

  constructor(options: { servers?: Record<string, MCPServer>; cwd: string; registry: ToolRegistry; credentials?: ProviderCredentialService }) {
    this.configs = { ...(options.servers || {}) }
    this.cwd = options.cwd
    this.registry = options.registry
    this.credentials = options.credentials || createProviderCredentialService()
    this.oauth = new MCPOAuthManager(this.credentials)
    for (const [name, config] of Object.entries(this.configs)) {
      this.entries.set(name, { state: config.enabled === false ? 'disabled' : 'pending', registrations: [], toolCount: 0, resourceCount: 0, resourceTemplateCount: 0, promptCount: 0, prompts: [], resourceSubscriptions: new Set(), retryCount: 0 })
    }
  }

  get clients(): MCPClient[] { return [...this.entries.values()].flatMap(entry => entry.client ? [entry.client] : []) }
  get tools(): ToolDefinition[] { return [...this.entries.values()].flatMap(entry => entry.registrations.map(item => item.tool)) }

  list(): MCPServerSnapshot[] {
    return [...this.entries.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, entry]) => ({
      name,
      transport: this.configs[name]?.type === 'http' || this.configs[name]?.type === 'remote' || this.configs[name]?.type === 'streamable-http' ? 'http' : 'stdio',
      state: entry.state,
      toolCount: entry.toolCount,
      resourceCount: entry.resourceCount,
      resourceTemplateCount: entry.resourceTemplateCount,
      promptCount: entry.promptCount,
      enabled: this.configs[name]?.enabled !== false,
      ...(entry.serverInfo ? { serverInfo: entry.serverInfo } : {}),
      ...(entry.client ? { protocolVersion: entry.client.protocolVersionValue, protocolEra: entry.client.protocolEraValue } : {}),
      ...(entry.error ? { error: entry.error } : {}),
      ...(this.configs[name]?.pluginId ? { plugin: true } : {}),
      ...(this.configs[name]?.oauth?.credentialRef ? { oauthConfigured: true } : {}),
      roots: this.configs[name]?.roots !== false,
    }))
  }

  async startAll(): Promise<MCPServerSnapshot[]> {
    this.closed = false
    const names = Object.keys(this.configs).filter(name => this.configs[name]?.enabled !== false)
    let cursor = 0
    const workers = Array.from({ length: Math.min(4, names.length) }, async () => {
      while (cursor < names.length) {
        const name = names[cursor++]!
        try { await this.connect(name) } catch (error) { console.error(`[mcp:${name}] ${(error as Error).message}`) }
      }
    })
    await Promise.all(workers)
    return this.list()
  }

  /** Connected MCP prompt templates exposed as namespaced terminal slash commands. */
  promptCommands(reservedNames: string[] = []): CustomCommand[] {
    const reserved = new Set(reservedNames.map(name => name.toLowerCase()))
    const used = new Set(reserved)
    const commands: CustomCommand[] = []
    const segment = (value: string) => value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)
    for (const [serverName, entry] of [...this.entries.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (entry.state !== 'connected' || !entry.client) continue
      const serverPart = segment(serverName)
      if (!serverPart) continue
      for (const prompt of entry.prompts) {
        const promptPart = segment(prompt.name)
        if (!promptPart) continue
        const baseName = `mcp:${serverPart}:${promptPart}`
        let name = baseName
        if (used.has(name.toLowerCase())) {
          const digest = crypto.createHash('sha256').update(`${serverName}\0${prompt.name}`).digest('hex').slice(0, 8)
          name = `${baseName.slice(0, 110)}-${digest}`
          let attempt = 0
          while (used.has(name.toLowerCase())) {
            attempt++
            const suffix = crypto.createHash('sha256').update(`${serverName}\0${prompt.name}\0${attempt}`).digest('hex').slice(0, 8)
            name = `${baseName.slice(0, 110)}-${suffix}`
          }
        }
        used.add(name.toLowerCase())
        const seenArguments = new Set<string>()
        const args: Array<{ name: string; required: boolean }> = []
        for (const argument of prompt.arguments || []) {
          const argumentName = argument?.name
          if (typeof argumentName !== 'string' || argumentName.length === 0 || argumentName.length > 256) continue
          if (['__proto__', 'constructor', 'prototype'].includes(argumentName) || seenArguments.has(argumentName)) continue
          seenArguments.add(argumentName)
          args.push({ name: argumentName, required: argument.required === true })
          if (args.length >= 128) break
        }
        const description = String(prompt.description || prompt.title || `MCP prompt ${prompt.name} from ${serverName}`)
          .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2_048)
        commands.push({
          name,
          description,
          template: '',
          argumentHint: args.map(argument => {
            const label = argument.name.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 64)
            return argument.required ? `<${label}>` : `[${label}]`
          }).join(' '),
          source: 'mcp',
          mcpPrompt: { server: serverName, promptName: prompt.name, arguments: args },
        })
      }
    }
    return commands
  }

  async executePromptCommand(serverName: string, promptName: string, args: Record<string, string>): Promise<string> {
    const entry = this.entries.get(serverName)
    if (!entry || entry.state !== 'connected' || !entry.client || !entry.client.isConnected) {
      throw new Error(`MCP server "${serverName}" is not connected`)
    }
    return entry.client.getPromptText(promptName, args)
  }

  promptCommandSummaries(): Array<{ name: string; server: string; promptName: string; description: string; argumentHint: string; arguments: Array<{ name: string; required: boolean }> }> {
    return this.promptCommands().flatMap(command => command.mcpPrompt ? [{
      name: command.name,
      server: command.mcpPrompt.server,
      promptName: command.mcpPrompt.promptName,
      description: command.description,
      argumentHint: command.argumentHint || '',
      arguments: command.mcpPrompt.arguments.map(argument => ({ ...argument })),
    }] : [])
  }

  onPromptCatalogChanged(handler: () => void): () => void {
    this.promptCatalogHandlers.add(handler)
    return () => this.promptCatalogHandlers.delete(handler)
  }

  private publishPromptCatalogChanged(): void {
    for (const handler of this.promptCatalogHandlers) {
      try { handler() } catch (error) { console.error(`[mcp] prompt command catalog update failed: ${(error as Error).message}`) }
    }
  }

  onResourceUpdate(handler: (update: MCPResourceUpdate) => void): () => void {
    this.resourceUpdateHandlers.add(handler)
    return () => this.resourceUpdateHandlers.delete(handler)
  }

  private handleResourceUpdated(name: string, source: MCPClient, uri: string): void {
    const entry = this.entries.get(name)
    if (!entry || entry.client !== source || entry.state !== 'connected' || !entry.resourceSubscriptions.has(uri)) return
    const update: MCPResourceUpdate = {
      sequence: ++this.resourceUpdateSequence,
      server: name,
      uri,
      timestamp: Date.now(),
    }
    this.resourceUpdateHistory.push(update)
    if (this.resourceUpdateHistory.length > 256) this.resourceUpdateHistory.splice(0, this.resourceUpdateHistory.length - 256)
    for (const handler of this.resourceUpdateHandlers) {
      try { handler(update) } catch (error) { console.error(`[mcp:${name}] resource update listener failed: ${(error as Error).message}`) }
    }
  }

  resourceSubscriptionSummaries(): MCPResourceSubscriptionSummary[] {
    return [...this.entries.entries()].sort(([a], [b]) => a.localeCompare(b)).flatMap(([server, entry]) => {
      const client = entry.client
      if (!entry.resourceSubscriptions.size) return []
      const status: MCPResourceSubscriptionStatus | undefined = client?.resourceSubscriptionStatus()
      return [{
        server,
        protocolEra: status?.protocolEra || entry.protocolEra || 'legacy',
        requested: [...entry.resourceSubscriptions].sort(),
        active: status?.active.filter(uri => entry.resourceSubscriptions.has(uri)) || [],
      }]
    })
  }

  listResourceUpdates(after = 0, limit = 100): MCPResourceUpdatePage {
    const cursor = Number.isSafeInteger(after) && after > 0 ? after : 0
    const count = Number.isSafeInteger(limit) ? Math.max(1, Math.min(256, limit)) : 100
    const available = this.resourceUpdateHistory.filter(item => item.sequence > cursor)
    const updates = available.slice(0, count).map(item => ({ ...item }))
    return {
      updates,
      nextSequence: updates.length ? updates[updates.length - 1]!.sequence : cursor,
      currentSequence: this.resourceUpdateSequence,
      oldestSequence: this.resourceUpdateHistory[0]?.sequence || this.resourceUpdateSequence + 1,
      hasMore: available.length > updates.length,
    }
  }

  async subscribeResource(server: string, uri: string): Promise<MCPResourceSubscriptionSummary> {
    const entry = this.entries.get(server)
    if (!entry || entry.state !== 'connected' || !entry.client) throw new Error(`MCP server "${server}" is not connected`)
    const client = entry.client
    const alreadyRequested = entry.resourceSubscriptions.has(uri)
    // Publish desired state before opening the listener: an update can legally follow the
    // acknowledgement in the same transport read, before this awaited call resumes.
    entry.resourceSubscriptions.add(uri)
    try {
      const status = await client.subscribeResource(uri)
      return { server, ...status, requested: [...entry.resourceSubscriptions].sort() }
    } catch (error) {
      if (!alreadyRequested) entry.resourceSubscriptions.delete(uri)
      throw error
    }
  }

  async unsubscribeResource(server: string, uri: string): Promise<MCPResourceSubscriptionSummary> {
    const entry = this.entries.get(server)
    if (!entry || entry.state !== 'connected' || !entry.client) throw new Error(`MCP server "${server}" is not connected`)
    const status = await entry.client.unsubscribeResource(uri)
    entry.resourceSubscriptions.delete(uri)
    return { server, ...status, requested: [...entry.resourceSubscriptions].sort() }
  }

  private provenance(name: string, config: MCPServer): ToolProvenance {
    return config.pluginId
      ? { kind: 'mcp', server: config.serverName || name, pluginId: String(config.pluginId), pluginName: String(config.pluginName || ''), marketplace: String(config.marketplace || '') }
      : { kind: 'mcp', server: name }
  }

  private async installTools(name: string, tools: ToolDefinition[], remoteToolCount = tools.length): Promise<void> {
    const entry = this.entries.get(name)
    if (!entry) return
    const next: ToolRegistration[] = []
    const ownedNames = new Set(entry.registrations.map(registration => registration.name))
    const nextNames = new Set<string>()
    const occupiedNames = new Set(this.registry.list().map(tool => tool.name))
    for (const tool of tools) {
      let definition = tool
      if ((occupiedNames.has(tool.name) && !ownedNames.has(tool.name)) || nextNames.has(tool.name)) {
        const digest = (attempt: number) => crypto.createHash('sha256').update(`${name}:${tool.name}:${attempt}`).digest('hex').slice(0, 8)
        let attempt = 0
        let candidate = `${tool.name.slice(0, 55)}_${digest(attempt)}`
        while (occupiedNames.has(candidate) || nextNames.has(candidate)) candidate = `${tool.name.slice(0, 55)}_${digest(++attempt)}`
        definition = { ...tool, name: candidate }
      }
      nextNames.add(definition.name)
      occupiedNames.add(definition.name)
      next.push(this.registry.register(definition))
    }
    const previous = entry.registrations
    entry.registrations = next
    entry.toolCount = remoteToolCount
    for (const registration of previous) registration.close()
  }

  async connect(name: string): Promise<MCPServerSnapshot> {
    const pending = this.connecting.get(name)
    if (pending) return pending
    const operation = this.connectOnce(name)
    this.connecting.set(name, operation)
    try { return await operation } finally { if (this.connecting.get(name) === operation) this.connecting.delete(name) }
  }

  private authFor(name: string, config: MCPServer) {
    const oauth = config.oauth
    if (!oauth?.credentialRef || !oauth.clientId || !oauth.tokenUrl || !oauth.authorizationServer || !oauth.resource || !config.url) return undefined
    const serverUrl = new URL(config.url).toString()
    if (!mcpOAuthResourceMatchesServer(serverUrl, oauth.resource)) return undefined
    const expectedProviderId = mcpOAuthProviderId(name, serverUrl, oauth.authorizationServer)
    const tokenConfig = { tokenUrl: oauth.tokenUrl, clientId: oauth.clientId, scopes: oauth.scopes || [], resource: oauth.resource }
    const assertCredentialBinding = async () => {
      const account = await this.credentials.get(oauth.credentialRef!)
      if (!account || account.type !== 'oauth' || account.providerId !== expectedProviderId || account.status === 'revoked') {
        throw new Error(`MCP OAuth credential for "${name}" is missing, revoked, or bound to a different server`)
      }
    }
    return {
      token: async () => {
        await assertCredentialBinding()
        return resolveProviderOAuthAccessToken(oauth.credentialRef!, tokenConfig, this.credentials)
      },
      onUnauthorized: async (rejectedToken: string | undefined) => {
        await assertCredentialBinding()
        return refreshProviderOAuthAccessToken(oauth.credentialRef!, tokenConfig, this.credentials, fetch, Date.now, rejectedToken)
      },
    }
  }

  async startOAuth(name: string): Promise<MCPOAuthAttemptView> {
    const config = this.configs[name]
    if (!config) throw new Error(`Unknown MCP server: ${name}`)
    if (config.pluginId) throw new Error('Plugin-managed MCP authentication must be configured by the plugin owner')
    return this.oauth.start(name, config)
  }

  async oauthStatus(name: string, attemptId: string): Promise<MCPOAuthAttemptView> {
    return this.oauth.status(attemptId, name)
  }

  cancelOAuth(name: string, attemptId: string): { cancelled: boolean } {
    return this.oauth.cancel(attemptId, name)
  }

  async completeOAuth(name: string, attemptId: string, redirectUrl: string): Promise<{ server: MCPServerSnapshot }> {
    const config = this.configs[name]
    if (!config) throw new Error(`Unknown MCP server: ${name}`)
    if (config.pluginId) throw new Error('Plugin-managed MCP authentication must be configured by the plugin owner')
    const result = await this.oauth.complete(attemptId, redirectUrl, name)
    const next: MCPServer = { ...config, enabled: true, oauth: result.configuration as MCPServerOAuthConfiguration }
    try {
      await saveMCPServer(this.cwd, name, next)
    } catch (error) {
      await this.credentials.remove(result.account.id).catch(() => false)
      throw error
    }
    this.configs[name] = next
    // A successful authorization is durable even when the MCP server is temporarily offline.
    // Keep the credential and expose the resulting connection state instead of treating a
    // reconnect outage as a failed authorization and deleting the newly issued tokens.
    let server = this.list().find(item => item.name === name)!
    try { server = await this.reconnect(name) }
    catch { server = this.list().find(item => item.name === name)! }
    return { server }
  }

  private async connectOnce(name: string): Promise<MCPServerSnapshot> {
    if (this.closed) throw new Error('MCP manager is shut down')
    const config = this.configs[name]
    if (!config) throw new Error(`Unknown MCP server: ${name}`)
    if (config.enabled === false) {
      const enabled = { ...config, enabled: true }
      if (!enabled.pluginId) await saveMCPServer(this.cwd, name, enabled)
      this.configs[name] = enabled
    }
    const normalized = validateMCPServerConfig(name, this.configs[name]!)
    const old = this.entries.get(name)
    if (old?.state === 'connected' && old.client) return this.list().find(item => item.name === name)!
    if (old?.client) await old.client.close()
    if (old) for (const registration of old.registrations) registration.close()
    const controller = new AbortController()
    const entry: Entry = {
      state: 'connecting',
      connectController: controller,
      registrations: [],
      toolCount: 0,
      resourceCount: 0,
      resourceTemplateCount: 0,
      promptCount: 0,
      prompts: [],
      resourceSubscriptions: new Set(old?.resourceSubscriptions || []),
      retryCount: old?.retryCount || 0,
    }
    this.entries.set(name, entry)
    let client: MCPClient | undefined
    try {
      client = new MCPClient(name, normalized, this.cwd, this.provenance(name, normalized), this.authFor(name, normalized))
      entry.client = client
      let catalogsReady = false
      const pendingChanges = { tools: false, resources: false, prompts: false }
      const scheduleRefresh = (kind: keyof typeof pendingChanges, refresh: () => Promise<void>, message: string) => {
        if (!catalogsReady) {
          pendingChanges[kind] = true
          return
        }
        void refresh().catch(error => {
          const current = this.entries.get(name)
          if (current && current.client === client) current.error = `${message}: ${(error as Error).message}`
        })
      }
      // Register handlers before connect: modern servers may publish list changes immediately
      // after the subscriptions/listen acknowledgement, while the initial catalogs are loading.
      client.onClose(error => this.handleClientClose(name, client!, error))
      client.onToolsChanged(() => scheduleRefresh('tools', () => this.refreshTools(name, client!), 'Tool catalog refresh failed'))
      client.onResourcesChanged(() => scheduleRefresh('resources', () => this.refreshResources(name, client!), 'Resource catalog refresh failed'))
      client.onPromptsChanged(() => scheduleRefresh('prompts', () => this.refreshPrompts(name, client!), 'Prompt catalog refresh failed'))
      client.onResourceUpdated(uri => this.handleResourceUpdated(name, client!, uri))
      await client.connect(controller.signal)
      entry.protocolEra = client.protocolEraValue
      // Desired subscriptions are LIVE state owned by the manager. Restore them after every
      // successful connection, but never write them into MCP config or durable session history.
      for (const uri of entry.resourceSubscriptions) {
        try { await client.subscribeResource(uri) }
        catch (error) { entry.error = `Resource subscription restore failed for ${uri}: ${(error as Error).message}` }
      }

      let tools: ToolDefinition[] = []
      let resources = [] as Awaited<ReturnType<MCPClient['resources']>>
      let resourceTemplates = [] as Awaited<ReturnType<MCPClient['resourceTemplates']>>
      let prompts = [] as Awaited<ReturnType<MCPClient['prompts']>>
      // A list_changed notification can race the startup list requests. Repeat a bounded number of
      // times when one arrives, then publish the final snapshot and apply any remaining dirty flags.
      for (let attempt = 0; attempt < 3; attempt++) {
        pendingChanges.tools = false
        pendingChanges.resources = false
        pendingChanges.prompts = false
        ;[tools, resources, resourceTemplates, prompts] = await Promise.all([
          client.tools(controller.signal),
          client.resources(controller.signal).catch(() => []),
          client.resourceTemplates(controller.signal).catch(() => []),
          client.prompts(controller.signal).catch(() => []),
        ])
        if (!pendingChanges.tools && !pendingChanges.resources && !pendingChanges.prompts) break
      }
      if (this.closed || controller.signal.aborted || this.entries.get(name) !== entry || !client.isConnected) {
        await client.close()
        throw new Error(`MCP server "${name}" connection was cancelled`)
      }
      entry.serverInfo = client.serverInfo
      entry.resourceCount = resources.length
      entry.resourceTemplateCount = resourceTemplates.length
      entry.promptCount = prompts.length
      entry.prompts = prompts
      entry.state = 'connected'
      entry.connectController = undefined
      entry.retryCount = 0
      await this.installTools(name, [...tools, ...client.capabilityTools()], tools.length)
      catalogsReady = true
      // Notifications received during the bounded initial discovery cannot be dropped.
      if (pendingChanges.tools) scheduleRefresh('tools', () => this.refreshTools(name, client!), 'Tool catalog refresh failed')
      if (pendingChanges.resources) scheduleRefresh('resources', () => this.refreshResources(name, client!), 'Resource catalog refresh failed')
      if (pendingChanges.prompts) scheduleRefresh('prompts', () => this.refreshPrompts(name, client!), 'Prompt catalog refresh failed')
      this.publishPromptCatalogChanged()
    } catch (error) {
      controller.abort(error)
      await client?.close().catch(() => undefined)
      if (this.entries.get(name) === entry) {
        entry.client = undefined
        entry.connectController = undefined
        if (this.configs[name]?.enabled === false) entry.state = 'disabled'
        else if (this.closed) { entry.state = 'pending'; entry.error = undefined }
        else entry.state = (error as { code?: string })?.code === 'MCP_AUTH_REQUIRED' ? 'needs-auth' : 'failed'
        if (entry.state !== 'pending') entry.error = (error as Error).message
        if (entry.state !== 'needs-auth' && entry.state !== 'disabled' && !this.closed) this.scheduleReconnect(name)
      }
      throw error
    }
    return this.list().find(item => item.name === name)!
  }

  private handleClientClose(name: string, source: MCPClient, error: Error): void {
    const entry = this.entries.get(name)
    if (!entry || entry.client !== source || this.closed) return
    entry.client = undefined
    for (const registration of entry.registrations) registration.close()
    entry.registrations = []
    entry.toolCount = 0
    entry.serverInfo = undefined
    entry.resourceCount = 0
    entry.resourceTemplateCount = 0
    entry.promptCount = 0
    entry.prompts = []
    entry.error = error.message
    this.publishPromptCatalogChanged()
    entry.state = (error as { code?: string }).code === 'MCP_AUTH_REQUIRED' ? 'needs-auth' : 'failed'
    if (entry.state !== 'needs-auth') this.scheduleReconnect(name)
  }

  private scheduleReconnect(name: string): void {
    const entry = this.entries.get(name)
    if (!entry || this.closed || this.configs[name]?.enabled === false || entry.retryTimer || entry.retryCount >= 5 || entry.state === 'needs-auth') return
    const delay = Math.min(1_000 * (2 ** entry.retryCount), 30_000)
    entry.retryCount++
    entry.retryTimer = setTimeout(() => {
      entry.retryTimer = undefined
      if (this.closed || this.entries.get(name) !== entry) return
      void this.connect(name).catch(() => undefined)
    }, delay)
    ;(entry.retryTimer as any).unref?.()
  }

  private clearRetry(entry: Entry | undefined): void {
    if (!entry?.retryTimer) return
    clearTimeout(entry.retryTimer)
    entry.retryTimer = undefined
  }

  private async refreshTools(name: string, source: MCPClient): Promise<void> {
    const entry = this.entries.get(name)
    if (!entry || entry.client !== source || entry.state !== 'connected') return
    const tools = await source.tools()
    const current = this.entries.get(name)
    if (current?.client !== source || current.state !== 'connected') return
    await this.installTools(name, [...tools, ...source.capabilityTools()], tools.length)
    current.error = undefined
  }

  private async refreshResources(name: string, source: MCPClient): Promise<void> {
    const entry = this.entries.get(name)
    if (!entry || entry.client !== source || entry.state !== 'connected') return
    const [resources, templates] = await Promise.all([source.resources(), source.resourceTemplates()])
    const current = this.entries.get(name)
    if (current?.client !== source || current.state !== 'connected') return
    current.resourceCount = resources.length
    current.resourceTemplateCount = templates.length
    current.error = undefined
  }

  private async refreshPrompts(name: string, source: MCPClient): Promise<void> {
    const entry = this.entries.get(name)
    if (!entry || entry.client !== source || entry.state !== 'connected') return
    const prompts = await source.prompts()
    const current = this.entries.get(name)
    if (current?.client !== source || current.state !== 'connected') return
    current.promptCount = prompts.length
    current.prompts = prompts
    current.error = undefined
    this.publishPromptCatalogChanged()
  }

  async disconnect(name: string): Promise<MCPServerSnapshot> {
    const config = this.configs[name]
    if (!config) throw new Error(`Unknown MCP server: ${name}`)
    const entry = this.entries.get(name)
    this.oauth.cancelForServer(name)
    const disabled = { ...config, enabled: false }
    this.configs[name] = disabled
    if (!disabled.pluginId) await saveMCPServer(this.cwd, name, disabled)
    this.clearRetry(entry)
    entry?.connectController?.abort(new DOMException(`MCP server "${name}" disconnected`, 'AbortError'))
    await entry?.client?.close().catch(() => undefined)
    const inFlight = this.connecting.get(name)
    if (inFlight) await inFlight.catch(() => undefined)
    const current = this.entries.get(name)
    if (current) {
      current.connectController = undefined
      current.client = undefined
      for (const registration of current.registrations) registration.close()
      current.registrations = []
      current.toolCount = 0
      current.serverInfo = undefined
      current.resourceCount = 0
      current.resourceTemplateCount = 0
      current.promptCount = 0
      current.prompts = []
      current.state = 'disabled'
      this.publishPromptCatalogChanged()
      current.error = undefined
    }
    return this.list().find(item => item.name === name)!
  }

  async reconnect(name: string): Promise<MCPServerSnapshot> {
    await this.disconnect(name)
    const entry = this.entries.get(name); if (entry) entry.retryCount = 0
    return this.connect(name)
  }

  async add(name: string, config: MCPServer): Promise<MCPServerSnapshot> {
    if (!isValidMCPServerName(name)) throw new Error('Invalid MCP server name')
    if (this.configs[name]) throw new Error(`MCP server already exists: ${name}`)
    if (config.pluginId || config.pluginName || config.marketplace || config.serverName) throw new Error('Plugin provenance is assigned by TermAgent and cannot be supplied when adding a user MCP server')
    const normalized = validateMCPServerConfig(name, config)
    await saveMCPServer(this.cwd, name, normalized)
    this.configs[name] = normalized
    this.entries.set(name, { state: normalized.enabled === false ? 'disabled' : 'pending', registrations: [], toolCount: 0, resourceCount: 0, resourceTemplateCount: 0, promptCount: 0, prompts: [], resourceSubscriptions: new Set(), retryCount: 0 })
    if (normalized.enabled !== false) {
      try { return await this.connect(name) }
      catch { return this.list().find(item => item.name === name)! }
    }
    return this.list().find(item => item.name === name)!
  }

  async remove(name: string): Promise<{ removed: boolean }> {
    const config = this.configs[name]
    if (!config) return { removed: false }
    if (config.pluginId) throw new Error('Plugin-managed MCP servers must be removed through plugin management')
    await this.disconnect(name)
    if (config.oauth?.credentialRef) await this.credentials.remove(config.oauth.credentialRef).catch(() => false)
    const removed = await removeMCPServer(this.cwd, name)
    delete this.configs[name]
    this.entries.delete(name)
    this.publishPromptCatalogChanged()
    return { removed }
  }

  async close(): Promise<void> {
    this.closed = true
    const entries = [...this.entries.entries()]
    for (const [name, entry] of entries) {
      this.oauth.cancelForServer(name)
      this.clearRetry(entry)
      entry.connectController?.abort(new DOMException('MCP manager is shutting down', 'AbortError'))
    }
    await Promise.all([...this.connecting.values()].map(operation => operation.catch(() => undefined)))
    await Promise.all(entries.map(async ([, entry]) => {
      await entry.client?.close().catch(() => undefined)
      entry.client = undefined
      entry.connectController = undefined
      for (const registration of entry.registrations) registration.close()
      entry.registrations = []
      entry.toolCount = 0
      entry.resourceCount = 0
      entry.resourceTemplateCount = 0
      entry.promptCount = 0
      entry.prompts = []
      if (entry.state === 'connected' || entry.state === 'connecting') entry.state = 'pending'
    }))
    this.publishPromptCatalogChanged()
  }
}
