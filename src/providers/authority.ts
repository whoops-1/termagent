import type { Config } from '../config/config.js'
import type { Provider } from './types.js'
import { ProviderRouter } from './router.js'
import { requireProviderTarget } from './selection.js'

/** Compose the single provider-routing authority shared by daemon and standalone runtime entrypoints. */
export function createProviderRouteAuthority(
  config: Config,
  baseProvider: Provider,
  onSwitch?: (from: string, to: string, reason: string) => void,
): ProviderRouter {
  const fallbacks = (config.fallbackProviders || []).map((name, index) =>
    requireProviderTarget(config, name, `fallbackProviders[${index}]`),
  )
  const roles: Record<string, Provider[]> = Object.create(null)

  for (const [role, target] of Object.entries(config.routing || {})) {
    if (typeof target !== 'string' || !target.trim()) continue
    roles[role] = [requireProviderTarget(config, target, `routing.${role}`)]
  }

  const smart = config.smartRouting
  if (smart?.enabled) {
    if (!smart.simpleModel?.trim() || !smart.strongModel?.trim()) {
      throw new Error('smartRouting is enabled but simpleModel and strongModel must both name configured provider profiles or model IDs.')
    }
    roles.simple = [requireProviderTarget(config, smart.simpleModel, 'smartRouting.simpleModel')]
    roles.strong = [requireProviderTarget(config, smart.strongModel, 'smartRouting.strongModel')]
  }

  return new ProviderRouter([baseProvider, ...fallbacks], onSwitch, roles, smart)
}
