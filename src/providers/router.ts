import crypto from 'node:crypto'
import type { Provider, ProviderConfig, StreamEvent } from './types.js'
import type { ChatMessage } from '../session/store.js'
import type { ToolRegistry } from '../tools/registry.js'
import { chooseSmartRoute, type SmartRoutingConfig, type RoutingDecision } from '../agent/smart-routing.js'
import { createProviderRouteSnapshot, type ProviderRouteSnapshot } from './route.js'
import { getProviderAdapter } from './registry.js'
import { classifyProviderError, type ProviderErrorCategory } from './errors.js'
import { resolveContextLimits } from '../context/model-limits.js'
import { resolveModelCapabilities } from './model-metadata.js'
import type { ProviderMetadataProvenance, ProviderModelCapabilities } from './descriptors.js'

type RoleMap = Partial<Record<string, Provider[]>>

export type ProviderRouteSource = 'explicit' | 'role' | 'smart' | 'default'
export type ProviderCredentialSource = 'credential-store' | 'environment' | 'cloud-identity' | 'in-memory' | 'none'

export interface ProviderSelection {
  readonly provider: Provider
  readonly config: ProviderConfig
  readonly route?: ProviderRouteSnapshot
  readonly identity: string
}

/** Runtime-only immutable routing plan. Provider objects/configs may contain credentials and must never be persisted. */
export interface ProviderRoutePlan {
  readonly version: 1
  readonly id: string
  readonly role: string
  readonly source: ProviderRouteSource
  readonly candidates: readonly ProviderSelection[]
  readonly decision?: RoutingDecision
}

export interface ProviderRouteRequest {
  role?: string
  userText?: string
  turnNumber?: number
  hasNonTextContent?: boolean
  hasImageContent?: boolean
  hasDocumentContent?: boolean
  explicitProvider?: Provider
}

export interface ProviderRouteResolution {
  readonly planId: string
  readonly role: string
  readonly source: ProviderRouteSource
  readonly candidateIndex: number
  readonly candidateCount: number
  readonly providerId: string
  readonly model: string
  readonly routeId?: string
  readonly decision?: RoutingDecision
}

export interface ProviderRouterDiagnostics {
  readonly active: {
    readonly providerId: string
    readonly descriptorId?: string
    readonly adapterId: string
    readonly protocol?: string
    readonly model: string
    readonly accountId?: string
    readonly credentialSource: ProviderCredentialSource
    readonly contextWindow: number
    readonly contextSource: string
    readonly maxOutputTokens: number
    readonly outputSource: string
    readonly capabilities: Readonly<ProviderModelCapabilities>
    readonly capabilityProvenance: Readonly<ProviderMetadataProvenance>
  }
  readonly fallbacks: number
  readonly errors: number
  readonly lastSwitch?: {
    readonly from: string
    readonly to: string
    readonly category: ProviderErrorCategory
    readonly reason: string
    readonly at: number
  }
  readonly lastError?: {
    readonly providerId: string
    readonly model: string
    readonly category: ProviderErrorCategory
    readonly retryable: boolean
    readonly fallbackEligible: boolean
    readonly status?: number
    readonly reason: string
    readonly at: number
  }
}

export interface ProviderExecution extends Provider {
  getActiveRoute(): ProviderRouteSnapshot | undefined
  getRouteResolution(): ProviderRouteResolution
  routingDecision(): RoutingDecision | null
}

function normalizeRole(role: string): string {
  const value = role.trim().toLowerCase()
  if (value === 'build') return 'building'
  if (value === 'plan') return 'planning'
  return value || 'default'
}

function stableValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableValue).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableValue(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}

function freezeRuntimeValue<T>(value: T, seen = new WeakSet<object>()): T {
  if (!value || typeof value !== 'object') return value
  const object = value as object
  if (seen.has(object)) return value
  const prototype = Object.getPrototypeOf(object)
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return value
  seen.add(object)
  for (const item of Object.values(value as Record<string, unknown>)) freezeRuntimeValue(item, seen)
  return Object.freeze(value)
}

function runtimeConfig(provider: Provider): ProviderConfig {
  const supplied = provider.config || { provider: provider.id, model: provider.model, baseUrl: '', apiKey: undefined }
  // Registered adapters retain their config reference internally. Freeze that
  // reference and all JSON-like request options before publishing a route plan,
  // otherwise a nested extra/header mutation could change an in-flight route.
  freezeRuntimeValue(supplied)
  return Object.freeze({ ...supplied, provider: supplied.provider || provider.id, model: provider.model })
}

function selectionIdentity(provider: Provider, config: ProviderConfig, route?: ProviderRouteSnapshot): string {
  if (route) return route.id
  return crypto.createHash('sha256').update(stableValue({
    id: provider.id,
    model: provider.model,
    adapterId: provider.adapterId,
    protocol: provider.protocol,
    provider: config.provider,
    baseUrl: config.baseUrl,
    accountId: config.accountId,
    credentialRef: config.credentialRef,
    variant: config.variant,
  })).digest('hex')
}

function toSelection(provider: Provider): ProviderSelection {
  const config = runtimeConfig(provider)
  const route = config.baseUrl && (provider.model || config.model) ? createProviderRouteSnapshot(provider, config) : undefined
  const identity = selectionIdentity(provider, config, route)
  return Object.freeze({ provider, config, ...(route ? { route } : {}), identity })
}

export function describeCredentialSource(config?: ProviderConfig): ProviderCredentialSource {
  if (!config) return 'none'
  if (config.authMethod === 'cloud-identity' || config.resolveAuthToken || config.resolveAwsCredentials) return 'cloud-identity'
  if (config.credentialRef || config.accountId) return 'credential-store'
  if (config.apiKeyEnv) return 'environment'
  if (config.apiKey) return 'in-memory'
  return 'none'
}

export class ProviderRouter implements Provider {
  private role = 'default'
  private turnNumber = 0
  private decision: RoutingDecision | null = null
  private fallbackCount = 0
  private errorCount = 0
  private lastSwitchRecord?: ProviderRouterDiagnostics['lastSwitch']
  private lastErrorRecord?: ProviderRouterDiagnostics['lastError']

  constructor(
    private providers: Provider[],
    private onSwitch?: (from: string, to: string, reason: string) => void,
    private roles: RoleMap = {},
    private smartRouting?: SmartRoutingConfig,
  ) {
    if (!providers.length && !Object.values(roles).some(items => items?.length)) throw new Error('No providers configured')
  }

  /**
   * Replace the future routing configuration without replacing this authority instance.
   * Runtime components and tool closures keep this object for the daemon lifetime; replacing
   * its configuration lets profile edits take effect while already-created executions retain
   * their immutable route plans and credentials.
   */
  replaceConfiguration(next: ProviderRouter): void {
    if (next === this) return
    this.providers = [...next.providers]
    this.roles = Object.fromEntries(Object.entries(next.roles).map(([role, items]) => [role, items ? [...items] : []]))
    this.smartRouting = next.smartRouting ? { ...next.smartRouting } : undefined
    this.decision = null
    this.turnNumber = 0
  }

  /** Preserve Provider's public identity as the active default/role route, not the internal router label. */
  get id(): string { return this.select(this.role).provider.id }
  get model(): string { return this.select(this.role).provider.model }
  get config(): ProviderConfig | undefined { return this.select(this.role).config }

  setRole(role: string) {
    this.role = normalizeRole(role)
  }

  getActiveConfig(): ProviderConfig {
    return this.select(this.role).config
  }

  /** Return a secret-free diagnostic projection for `/status`, `/doctor`, terminal, and Web View. */
  diagnostics(): ProviderRouterDiagnostics {
    const active = this.select(this.role)
    const limits = resolveContextLimits({ providerConfig: active.config })
    const caps = resolveModelCapabilities(active.config)
    return Object.freeze({
      active: Object.freeze({
        providerId: active.route?.providerId || active.config.providerId || active.config.provider || active.provider.id,
        ...(active.config.descriptorId ? { descriptorId: active.config.descriptorId } : {}),
        adapterId: active.provider.adapterId || active.config.adapterId || active.config.provider || active.provider.id,
        ...(active.provider.protocol || active.config.protocol ? { protocol: active.provider.protocol || active.config.protocol } : {}),
        model: active.provider.model,
        ...(active.config.accountId ? { accountId: active.config.accountId } : {}),
        credentialSource: describeCredentialSource(active.config),
        contextWindow: limits.contextWindow,
        contextSource: limits.contextSource,
        maxOutputTokens: limits.maxOutputTokens,
        outputSource: limits.outputSource,
        capabilities: caps.capabilities,
        capabilityProvenance: caps.provenance,
      }),
      fallbacks: this.fallbackCount,
      errors: this.errorCount,
      ...(this.lastSwitchRecord ? { lastSwitch: this.lastSwitchRecord } : {}),
      ...(this.lastErrorRecord ? { lastError: this.lastErrorRecord } : {}),
    })
  }

  setTurnContext(input: { userText: string; turnNumber?: number; hasNonTextContent?: boolean }) {
    this.turnNumber = input.turnNumber ?? (this.turnNumber + 1)
    this.decision = this.smartRouting?.enabled
      ? chooseSmartRoute({ ...input, turnNumber: this.turnNumber }, this.smartRouting)
      : null
  }

  routingDecision() {
    return this.decision
  }

  private roleProviders(role: string): Provider[] {
    const normalized = normalizeRole(role)
    const direct = this.roles[normalized]
    if (direct?.length) return direct
    if (normalized === 'default') return this.roles.default || []
    return this.roles[role] || this.roles.default || []
  }

  resolveRoute(request: ProviderRouteRequest = {}): ProviderRoutePlan {
    const role = normalizeRole(request.role || this.role)
    const decision = this.smartRouting?.enabled
      ? (request.userText !== undefined
        ? chooseSmartRoute({ userText: request.userText, turnNumber: request.turnNumber, hasNonTextContent: request.hasNonTextContent }, this.smartRouting)
        : this.decision)
      : null

    let preferred: Provider[]
    let source: ProviderRouteSource
    if (request.explicitProvider) {
      preferred = [request.explicitProvider]
      source = 'explicit'
    } else {
      const configuredRole = this.roleProviders(role)
      const smartEligible = role === 'default' || role === 'building'
      const smartRole = decision && smartEligible && !configuredRole.length
        ? this.roles[decision.complexity]
        : undefined
      if (smartRole?.length) {
        preferred = smartRole
        source = 'smart'
      } else if (configuredRole.length) {
        preferred = configuredRole
        source = 'role'
      } else {
        preferred = this.providers
        source = 'default'
      }
    }

    const candidates: ProviderSelection[] = []
    const seen = new Set<string>()
    for (const provider of [...preferred, ...this.providers]) {
      const selection = toSelection(provider)
      if (seen.has(selection.identity)) continue
      seen.add(selection.identity)
      const adapterId = provider.adapterId || selection.config.adapterId
      const adapter = adapterId ? getProviderAdapter(adapterId) : undefined
      if (request.hasImageContent) {
        if (!adapter || adapter.capabilities.imageInput === 'unsupported' || selection.config.capabilities?.vision === false) continue
      }
      if (request.hasDocumentContent) {
        if (!adapter || !adapter.capabilities.documentInput || adapter.capabilities.documentInput === 'unsupported') continue
      }
      candidates.push(selection)
    }
    if (!candidates.length) {
      const required = [request.hasImageContent ? 'image' : '', request.hasDocumentContent ? 'document' : ''].filter(Boolean)
      if (required.length) throw new Error(`No configured provider adapter supports ${required.join(' and ')} input for this request.`)
      throw new Error(`No provider configured for role ${role}`)
    }

    const planIdentity = {
      version: 1,
      role,
      source,
      candidates: candidates.map(candidate => candidate.identity),
      decision: decision ? { model: decision.model, complexity: decision.complexity, reason: decision.reason } : undefined,
    }
    const id = crypto.createHash('sha256').update(stableValue(planIdentity)).digest('hex')
    return Object.freeze({
      version: 1 as const,
      id,
      role,
      source,
      candidates: Object.freeze(candidates),
      ...(decision ? { decision: Object.freeze({ ...decision }) } : {}),
    })
  }

  /** Create a per-run provider facade. Its selected route cannot be changed by another session's routing state. */
  createExecution(request: ProviderRouteRequest = {}): ProviderExecution {
    const plan = this.resolveRoute(request)
    let active = plan.candidates[0]!
    const router = this
    const resolution = (): ProviderRouteResolution => Object.freeze({
      planId: plan.id,
      role: plan.role,
      source: plan.source,
      candidateIndex: plan.candidates.indexOf(active),
      candidateCount: plan.candidates.length,
      providerId: active.route?.providerId || active.config.provider || active.provider.id,
      model: active.provider.model,
      ...(active.route ? { routeId: active.route.id } : {}),
      ...(plan.decision ? { decision: plan.decision } : {}),
    })
    return {
      get id() { return active.provider.id },
      get model() { return active.provider.model },
      get config() { return active.config },
      get adapterId() { return active.provider.adapterId },
      get protocol() { return active.provider.protocol },
      getActiveConfig: () => active.config,
      getActiveRoute: () => active.route,
      getRouteResolution: resolution,
      routingDecision: () => plan.decision || null,
      // These are intentionally no-ops: a route is resolved exactly once for this run.
      setRole: () => undefined,
      setTurnContext: () => undefined,
      countTokens: async (messages, tools, signal) => {
        const count = active.provider.countTokens
        return count ? count.call(active.provider, messages, tools, signal) : undefined
      },
      async *stream(messages, tools, signal) {
        yield* router.streamPlan(plan, messages, tools, signal, selection => { active = selection })
      },
    }
  }

  select(role = 'subagent'): ProviderSelection {
    return this.resolveRoute({ role }).candidates[0]!
  }

  async *stream(messages: ChatMessage[], tools: ReturnType<ToolRegistry['schemas']>, signal: AbortSignal): AsyncGenerator<StreamEvent> {
    const plan = this.resolveRoute({ role: this.role })
    yield* this.streamPlan(plan, messages, tools, signal)
  }

  private async *streamPlan(
    plan: ProviderRoutePlan,
    messages: ChatMessage[],
    tools: ReturnType<ToolRegistry['schemas']>,
    signal: AbortSignal,
    onSelection?: (selection: ProviderSelection) => void,
  ): AsyncGenerator<StreamEvent> {
    let last: unknown
    for (const [index, current] of plan.candidates.entries()) {
      onSelection?.(current)
      let emitted = false
      try {
        for await (const event of current.provider.stream(messages, tools, signal)) {
          emitted = true
          yield event
        }
        return
      } catch (error) {
        last = error
        const classified = classifyProviderError(error)
        this.errorCount += 1
        this.lastErrorRecord = Object.freeze({
          providerId: current.route?.providerId || current.config.provider || current.provider.id,
          model: current.provider.model,
          category: classified.category,
          retryable: classified.retryable,
          fallbackEligible: classified.fallbackEligible,
          ...(classified.status !== undefined ? { status: classified.status } : {}),
          reason: classified.reason,
          at: Date.now(),
        })
        if (
          signal.aborted
          || emitted
          || !classified.fallbackEligible
          || index + 1 >= plan.candidates.length
        ) throw error
        const next = plan.candidates[index + 1]!
        this.fallbackCount += 1
        this.lastSwitchRecord = Object.freeze({
          from: current.provider.id,
          to: next.provider.id,
          category: classified.category,
          reason: classified.reason,
          at: Date.now(),
        })
        this.onSwitch?.(current.provider.id, next.provider.id, classified.reason)
      }
    }
    throw last
  }
}
