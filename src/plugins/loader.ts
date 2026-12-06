import path from 'node:path'
import { promises as fs } from 'node:fs'
import { pathToFileURL } from 'node:url'
import type { ToolDefinition } from '../tools/types.js'
import type { ToolRegistry } from '../tools/registry.js'
import {
  registerProviderAdapter,
  registerProviderDescriptor,
  type ProviderAdapterFactory,
} from '../providers/registry.js'
import type { ProviderAdapterDescriptor, ProviderDescriptor } from '../providers/descriptors.js'

export interface PluginContext {
  cwd: string
  registerTool: (tool: ToolDefinition) => void
  /** Available only to modules listed by exact path in trustedProviderPlugins. */
  registerProviderAdapter: (descriptor: ProviderAdapterDescriptor, create: ProviderAdapterFactory) => void
  /** Available only to modules listed by exact path in trustedProviderPlugins. */
  registerProviderDescriptor: (descriptor: ProviderDescriptor) => void
  providerRegistrationTrusted: boolean
  log: (message: string) => void
}

export interface PluginLoadOptions {
  /** Exact module paths, relative to cwd or absolute, granted provider-registration capability. */
  trustedProviderPlugins?: string[]
}

async function resolveTrustedProviderPaths(cwd: string, trusted: string[], discovered: string[]): Promise<Set<string>> {
  const discoveredReal = new Set<string>()
  for (const file of discovered) {
    try { discoveredReal.add(await fs.realpath(file)) } catch { /* The normal loader will report an import error. */ }
  }

  const result = new Set<string>()
  for (const value of trusted) {
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error('trustedProviderPlugins entries must be non-empty module paths')
    }
    const requested = path.resolve(cwd, value.trim())
    const stat = await fs.lstat(requested).catch((error: unknown) => {
      throw new Error(`Trusted provider plugin does not exist: ${value} (${(error as Error).message})`)
    })
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Trusted provider plugin must be a regular module file, not a symlink or directory: ${value}`)
    }
    const real = await fs.realpath(requested)
    if (!discoveredReal.has(real)) {
      throw new Error(`Trusted provider plugin is not present in the loaded plugin directories: ${value}`)
    }
    result.add(real)
  }
  return result
}

export async function loadPlugins(
  cwd: string,
  registry: ToolRegistry,
  configured: string[] = [],
  options: PluginLoadOptions = {},
): Promise<string[]> {
  const dirs = [
    path.join(cwd, '.termagent', 'plugins'),
    path.join(process.env.HOME || cwd, '.termagent', 'plugins'),
    ...configured.map(item => path.resolve(cwd, item)),
  ]
  const files = new Set<string>()
  for (const dir of dirs) {
    try {
      for (const entry of await fs.readdir(dir)) {
        if (entry.endsWith('.mjs') || entry.endsWith('.js')) files.add(path.join(dir, entry))
      }
    } catch { /* Missing plugin directories are normal. */ }
  }

  const orderedFiles = [...files].sort((a, b) => a.localeCompare(b))
  const trustedProviderPaths = await resolveTrustedProviderPaths(
    cwd,
    options.trustedProviderPlugins || [],
    orderedFiles,
  )

  for (const file of orderedFiles) {
    const realFile = await fs.realpath(file)
    const trusted = trustedProviderPaths.has(realFile)
    const pluginId = pathToFileURL(realFile).href
    const pluginName = path.basename(file, path.extname(file))
    const rejectProviderRegistration = (): never => {
      throw new Error(
        `Plugin "${pluginName}" is not trusted to register providers. Add its exact module path to trustedProviderPlugins and restart TermAgent.`,
      )
    }
    const mod: unknown = await import(pathToFileURL(realFile).href)
    const plugin = mod as { default?: unknown; register?: unknown; plugin?: unknown }
    const fn = plugin.default || plugin.register || plugin.plugin
    if (typeof fn !== 'function') continue

    await fn({
      cwd,
      registerTool: (tool: ToolDefinition) => registry.add({
        ...tool,
        kind: 'plugin',
        provenance: tool.provenance?.kind === 'plugin'
          ? tool.provenance
          : { kind: 'plugin', pluginId, pluginName, source: realFile },
      }),
      registerProviderAdapter: trusted
        ? (descriptor: ProviderAdapterDescriptor, create: ProviderAdapterFactory) => registerProviderAdapter(descriptor, create)
        : rejectProviderRegistration,
      registerProviderDescriptor: trusted
        ? (descriptor: ProviderDescriptor) => registerProviderDescriptor(descriptor)
        : rejectProviderRegistration,
      providerRegistrationTrusted: trusted,
      log: (message: string) => console.error(`[plugin:${pluginName}] ${message}`),
    } satisfies PluginContext)
  }
  return orderedFiles
}

export { discoverPluginPackages } from './registry.js'
export { assertPluginManifest, readPluginManifest, resolvePluginComponentPath } from './manifest.js'
export type { PluginManifest, PluginPackage, PluginManifestLocation, PluginDiscoveryResult } from './types.js'

export * from './marketplace.js'
export * from './marketplace-types.js'
export * from './plugin-install.js'
