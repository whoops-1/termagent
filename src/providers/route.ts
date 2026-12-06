import crypto from 'node:crypto'
import type { ProviderConfig, Provider } from './types.js'

export const PROVIDER_ROUTE_SNAPSHOT_VERSION = 1 as const

/** Immutable, secret-free identity of the provider route selected for one execution. */
export interface ProviderRouteSnapshot {
  readonly version: typeof PROVIDER_ROUTE_SNAPSHOT_VERSION
  readonly id: string
  readonly providerId: string
  readonly adapterId: string
  readonly protocol: string
  readonly descriptorId?: string
  readonly vendorId?: string
  readonly gatewayId?: string
  readonly endpoint: string
  readonly model: string
  readonly variant?: string
  readonly temperature?: number
  readonly maxTokens?: number
  readonly reasoningEffort?: string
  readonly streamIdleTimeoutMs?: number
  readonly authMethod?: string
  readonly accountId?: string
  readonly credentialRef?: string
  readonly awsProfile?: string
  readonly vertexProject?: string
  readonly vertexLocation?: string
  readonly capabilities?: Readonly<Record<string, unknown>>
  readonly capabilityProvenance?: Readonly<Record<string, unknown>>
  readonly contextWindow?: number
  readonly maxOutputTokens?: number
  readonly contextWindowProvenance?: Readonly<Record<string, unknown>>
  readonly maxOutputTokensProvenance?: Readonly<Record<string, unknown>>
}

function canonical(value: unknown, seen = new WeakSet<object>()): string {
  if (value === undefined) return '"$undefined"'
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Provider route metadata must contain only finite numbers')
    return Object.is(value, -0) ? '0' : JSON.stringify(value)
  }
  if (typeof value !== 'object') throw new Error('Provider route metadata must be JSON-compatible')
  if (seen.has(value)) throw new Error('Provider route metadata cannot contain circular references')
  seen.add(value)
  try {
    if (Array.isArray(value)) return `[${value.map(item => canonical(item, seen)).join(',')}]`
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) throw new Error('Provider route metadata must use plain objects')
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key], seen)}`).join(',')}}`
  } finally {
    seen.delete(value)
  }
}

function immutableValue<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (!value || typeof value !== 'object') return value
  const current = value as object
  const previous = seen.get(current)
  if (previous) return previous as T
  if (Array.isArray(value)) {
    const copy: unknown[] = []
    seen.set(current, copy)
    for (const item of value) copy.push(immutableValue(item, seen))
    return Object.freeze(copy) as T
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) throw new Error('Provider route metadata must use plain objects')
  const copy: Record<string, unknown> = {}
  seen.set(current, copy)
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) copy[key] = immutableValue(item, seen)
  return Object.freeze(copy) as T
}

function immutableRecord<T extends object | undefined>(value: T): T {
  return value ? immutableValue(value) : value
}

function safeEndpoint(value: string): string {
  let endpoint: URL
  try {
    endpoint = new URL(value)
  } catch {
    throw new Error('Provider route endpoint must be an absolute HTTP(S) URL')
  }
  if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') throw new Error('Provider route endpoint must use HTTP(S)')
  if (endpoint.username || endpoint.password) throw new Error('Provider route endpoint must not embed credentials')
  if (endpoint.hash) throw new Error('Provider route endpoint must not contain a fragment')
  for (const name of endpoint.searchParams.keys()) {
    if (/(?:api[-_]?key|access[-_]?token|auth(?:orization)?|password|secret|credential|signature)/i.test(name)) {
      throw new Error(`Provider route endpoint must not contain credential-bearing query parameter: ${name}`)
    }
  }
  return endpoint.toString()
}

/** Build a stable route identity. Secret material and environment variable values/names are never included. */
export function createProviderRouteSnapshot(provider: Pick<Provider, 'id' | 'model' | 'adapterId' | 'protocol'>, config: ProviderConfig): ProviderRouteSnapshot {
  if (!config.baseUrl || !config.model) throw new Error('A provider route requires an endpoint and model')
  const endpoint = safeEndpoint(config.baseUrl)
  const adapterId = config.adapterId || provider.adapterId || config.provider || provider.id
  const protocol = config.protocol || provider.protocol || `legacy:${adapterId}`
  const identity = {
    version: PROVIDER_ROUTE_SNAPSHOT_VERSION,
    providerId: config.providerId || config.vendorId || config.gatewayId || config.descriptorId || config.provider || provider.id,
    adapterId,
    protocol,
    descriptorId: config.descriptorId,
    vendorId: config.vendorId,
    gatewayId: config.gatewayId,
    endpoint,
    model: provider.model || config.model,
    variant: config.variant,
    temperature: config.temperature,
    maxTokens: config.maxTokens,
    reasoningEffort: config.reasoningEffort,
    streamIdleTimeoutMs: config.streamIdleTimeoutMs,
    authMethod: config.authMethod,
    accountId: config.accountId,
    credentialRef: config.credentialRef,
    awsProfile: config.awsProfile,
    ...(config.vertexProject ? { vertexProject: config.vertexProject } : {}),
    ...(config.vertexLocation ? { vertexLocation: config.vertexLocation } : {}),
    capabilities: config.capabilities,
    capabilityProvenance: config.capabilityProvenance,
    contextWindow: config.contextWindow,
    maxOutputTokens: config.maxOutputTokens,
    contextWindowProvenance: config.contextWindowProvenance,
    maxOutputTokensProvenance: config.maxOutputTokensProvenance,
  }
  const id = crypto.createHash('sha256').update(canonical(identity)).digest('hex')
  return Object.freeze({
    version: PROVIDER_ROUTE_SNAPSHOT_VERSION,
    id,
    providerId: identity.providerId,
    adapterId,
    protocol,
    ...(identity.descriptorId ? { descriptorId: identity.descriptorId } : {}),
    ...(identity.vendorId ? { vendorId: identity.vendorId } : {}),
    ...(identity.gatewayId ? { gatewayId: identity.gatewayId } : {}),
    endpoint: identity.endpoint,
    model: identity.model,
    ...(identity.variant ? { variant: identity.variant } : {}),
    ...(identity.temperature !== undefined ? { temperature: identity.temperature } : {}),
    ...(identity.maxTokens !== undefined ? { maxTokens: identity.maxTokens } : {}),
    ...(identity.reasoningEffort ? { reasoningEffort: identity.reasoningEffort } : {}),
    ...(identity.streamIdleTimeoutMs !== undefined ? { streamIdleTimeoutMs: identity.streamIdleTimeoutMs } : {}),
    ...(identity.authMethod ? { authMethod: identity.authMethod } : {}),
    ...(identity.accountId ? { accountId: identity.accountId } : {}),
    ...(identity.credentialRef ? { credentialRef: identity.credentialRef } : {}),
    ...(identity.awsProfile ? { awsProfile: identity.awsProfile } : {}),
    ...(identity.vertexProject ? { vertexProject: identity.vertexProject } : {}),
    ...(identity.vertexLocation ? { vertexLocation: identity.vertexLocation } : {}),
    ...(identity.capabilities ? { capabilities: immutableRecord(identity.capabilities as object) as Readonly<Record<string, unknown>> } : {}),
    ...(identity.capabilityProvenance ? { capabilityProvenance: immutableRecord(identity.capabilityProvenance as object) as Readonly<Record<string, unknown>> } : {}),
    ...(identity.contextWindow !== undefined ? { contextWindow: identity.contextWindow } : {}),
    ...(identity.maxOutputTokens !== undefined ? { maxOutputTokens: identity.maxOutputTokens } : {}),
    ...(identity.contextWindowProvenance ? { contextWindowProvenance: immutableRecord(identity.contextWindowProvenance as object) as Readonly<Record<string, unknown>> } : {}),
    ...(identity.maxOutputTokensProvenance ? { maxOutputTokensProvenance: immutableRecord(identity.maxOutputTokensProvenance as object) as Readonly<Record<string, unknown>> } : {}),
  })
}

export function isProviderRouteSnapshot(value: unknown): value is ProviderRouteSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const route = value as Record<string, unknown>
  return route.version === PROVIDER_ROUTE_SNAPSHOT_VERSION
    && typeof route.id === 'string' && /^[a-f0-9]{64}$/.test(route.id)
    && typeof route.providerId === 'string' && Boolean(route.providerId)
    && typeof route.adapterId === 'string' && Boolean(route.adapterId)
    && typeof route.protocol === 'string' && Boolean(route.protocol)
    && typeof route.endpoint === 'string' && Boolean(route.endpoint)
    && typeof route.model === 'string' && Boolean(route.model)
}


function snapshotIdentity(route: ProviderRouteSnapshot) {
  return {
    version: route.version,
    providerId: route.providerId,
    adapterId: route.adapterId,
    protocol: route.protocol,
    descriptorId: route.descriptorId,
    vendorId: route.vendorId,
    gatewayId: route.gatewayId,
    endpoint: route.endpoint,
    model: route.model,
    variant: route.variant,
    temperature: route.temperature,
    maxTokens: route.maxTokens,
    reasoningEffort: route.reasoningEffort,
    streamIdleTimeoutMs: route.streamIdleTimeoutMs,
    authMethod: route.authMethod,
    accountId: route.accountId,
    credentialRef: route.credentialRef,
    awsProfile: route.awsProfile,
    ...(route.vertexProject ? { vertexProject: route.vertexProject } : {}),
    ...(route.vertexLocation ? { vertexLocation: route.vertexLocation } : {}),
    capabilities: route.capabilities,
    capabilityProvenance: route.capabilityProvenance,
    contextWindow: route.contextWindow,
    maxOutputTokens: route.maxOutputTokens,
    contextWindowProvenance: route.contextWindowProvenance,
    maxOutputTokensProvenance: route.maxOutputTokensProvenance,
  }
}

export function assertProviderRouteSnapshotIntegrity(snapshot: ProviderRouteSnapshot): void {
  if (!isProviderRouteSnapshot(snapshot)) throw new Error('Invalid provider route snapshot')
  const expected = crypto.createHash('sha256').update(canonical(snapshotIdentity(snapshot))).digest('hex')
  if (expected !== snapshot.id) throw new Error('Provider route snapshot integrity check failed')
}

/** Verify persisted route identity against its selected runtime config before worker execution. */
export function assertProviderRouteMatches(snapshot: ProviderRouteSnapshot, provider: Pick<Provider, 'id' | 'model' | 'adapterId' | 'protocol'>, config: ProviderConfig): void {
  assertProviderRouteSnapshotIntegrity(snapshot)
  const current = createProviderRouteSnapshot(provider, config)
  if (current.id !== snapshot.id) {
    throw new Error(`Provider route snapshot mismatch: task is bound to ${snapshot.providerId}/${snapshot.model} (${snapshot.id.slice(0, 12)}), but worker resolved ${current.providerId}/${current.model} (${current.id.slice(0, 12)}).`)
  }
}
