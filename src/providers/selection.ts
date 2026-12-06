import type { Config, ProviderProfile } from '../config/config.js'
import { resolveProviderConfig } from '../config/config.js'
import { createProvider } from './registry.js'
import type { Provider, ProviderConfig } from './types.js'

export function resolveProviderTargetConfig(cfg: Config, target?: string): ProviderConfig | undefined {
  const value = String(target || '').trim()
  if (!value) return undefined

  if (cfg.providers?.[value]) return resolveProviderConfig(cfg, value)

  const profile = Object.entries(cfg.providers || {}).find(([, candidate]) => candidate?.model === value)?.[0]
  if (profile) return resolveProviderConfig(cfg, profile)

  if (value === cfg.model || value === cfg.provider) return resolveProviderConfig(cfg)
  return undefined
}

export function resolveProviderTarget(cfg: Config, target?: string): Provider | undefined {
  const config = resolveProviderTargetConfig(cfg, target)
  return config ? createProvider(config) : undefined
}

export function requireProviderTarget(cfg: Config, target: string, source: string): Provider {
  const provider = resolveProviderTarget(cfg, target)
  if (!provider) throw new Error(`${source} references unknown provider profile/model "${target}". Configure it under providers or use an existing profile/model ID.`)
  return provider
}

export function resolveProfileTarget(cfg: Config, target?: string): { name?: string; profile?: ProviderProfile } {
  const value = String(target || '').trim()
  if (!value) return {}
  const direct = cfg.providers?.[value]
  if (direct) return { name: value, profile: direct }
  const entry = Object.entries(cfg.providers || {}).find(([, p]) => p?.model === value)
  if (entry) return { name: entry[0], profile: entry[1] }
  return {}
}

export function configuredModelList(cfg: Config) {
  return Object.entries(cfg.providers || {}).map(([name, profile]) => ({ name, provider: profile.provider, model: profile.model }))
}
