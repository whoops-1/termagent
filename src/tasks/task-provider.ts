import type { Provider, ProviderConfig } from '../providers/types.js'
import { ProviderRouter } from '../providers/router.js'
import { assertProviderRouteMatches, createProviderRouteSnapshot, type ProviderRouteSnapshot } from '../providers/route.js'

export type ChildProviderSnapshot = {
  /** Secret-free route snapshot safe to persist on TaskRecord. */
  config: ProviderConfig & { provider: string }
  /** Durable, secret-free route identity shared by the parent and worker. */
  route: ProviderRouteSnapshot
  /** A memory-only credential that must be handed to the child process over an inherited pipe. */
  credential?: string
  credentialSource: 'environment' | 'memory' | 'none'
}

function assertSafeChildHeaders(headers: Record<string, string> | undefined): void {
  if (!headers) return
  const sensitive = Object.keys(headers).filter(name =>
    /authorization|api[-_]?key|access[-_]?token|auth[-_]?token|secret|credential|cookie/i.test(name),
  )
  if (sensitive.length) {
    throw new Error(`Child provider route contains credential-bearing custom header(s): ${sensitive.join(', ')}. Use the provider API-key/environment credential fields; custom secret-header handoff is not implemented yet.`)
  }
}

function isLoopbackEndpoint(value: string): boolean {
  try {
    const hostname = new URL(value).hostname.toLowerCase().replace(/^\[|\]$/g, '')
    return hostname === 'localhost' || hostname === '::1' || hostname === '::' || /^127(?:\.\d{1,3}){3}$/.test(hostname)
  } catch {
    return false
  }
}

/**
 * Snapshot the exact subagent route once, but never serialize an in-memory API key.
 * Environment-backed credentials remain environment references; memory-only
 * credentials are returned separately for TaskManager's one-shot worker pipe.
 */
export function childProviderSnapshot(
  provider: Provider,
  fallback?: ProviderConfig,
  pinned?: { config?: ProviderConfig; route?: ProviderRouteSnapshot },
): ChildProviderSnapshot {
  const selected = pinned?.route && pinned.config
    ? {
        provider: { id: pinned.route.adapterId, model: pinned.route.model, adapterId: pinned.route.adapterId, protocol: pinned.route.protocol, config: pinned.config } as Provider,
        config: pinned.config,
        route: pinned.route,
      }
    : provider instanceof ProviderRouter
      ? provider.select('subagent')
      : { provider, config: provider.config || fallback, route: undefined }
  const cfg = selected.config
  if (!cfg?.baseUrl) throw new Error(`Provider ${selected.provider.id} has no base URL for a child task`)

  assertSafeChildHeaders(cfg.headers)

  const configuredKey = typeof cfg.apiKey === 'string' && cfg.apiKey.length ? cfg.apiKey : undefined
  const environmentKey = cfg.apiKeyEnv ? process.env[cfg.apiKeyEnv] : undefined
  const environmentIsAuthoritative = Boolean(cfg.apiKeyEnv && environmentKey && (!configuredKey || configuredKey === environmentKey))
  const credential = configuredKey && !environmentIsAuthoritative ? configuredKey : undefined
  const credentialSource: ChildProviderSnapshot['credentialSource'] = environmentIsAuthoritative
    ? 'environment'
    : credential ? 'memory' : 'none'

  // A named environment source that is configured but unavailable must not
  // silently become an unauthenticated remote child request. Loopback model
  // servers are allowed to omit API keys intentionally.
  if (cfg.apiKeyEnv && !environmentKey && !credential && !isLoopbackEndpoint(cfg.baseUrl)) {
    throw new Error(`Child provider ${selected.provider.id} requires ${cfg.apiKeyEnv}, but that environment variable is unavailable in the parent process.`)
  }

  const route = selected.route || createProviderRouteSnapshot(selected.provider, cfg)
  assertProviderRouteMatches(route, selected.provider, cfg)
  const { apiKey: _apiKey, ...safe } = cfg
  if (!environmentIsAuthoritative) delete safe.apiKeyEnv
  return {
    route,
    config: {
      ...safe,
      ...(environmentIsAuthoritative ? { apiKeyEnv: cfg.apiKeyEnv } : {}),
      provider: cfg.provider || selected.provider.id,
      model: selected.provider.model,
      baseUrl: cfg.baseUrl,
    },
    credential,
    credentialSource,
  }
}

function stableRouteValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableRouteValue).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableRouteValue(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}

export function sameChildProviderRoute(a: ProviderConfig | undefined, b: ProviderConfig | undefined): boolean {
  if (!a || !b || !a.baseUrl || !b.baseUrl || !a.model || !b.model) return false
  try {
    const left = createProviderRouteSnapshot({
      id: a.adapterId || a.provider || 'legacy', model: a.model,
      adapterId: a.adapterId, protocol: a.protocol,
    }, a)
    const right = createProviderRouteSnapshot({
      id: b.adapterId || b.provider || 'legacy', model: b.model,
      adapterId: b.adapterId, protocol: b.protocol,
    }, b)
    if (left.id !== right.id) return false
    // Headers/body overrides are runtime request policy, not part of the
    // durable route snapshot. Still require exact equality before resuming a
    // child task with an existing session.
    return stableRouteValue(a.headers) === stableRouteValue(b.headers)
      && stableRouteValue(a.extra) === stableRouteValue(b.extra)
  } catch {
    return false
  }
}
