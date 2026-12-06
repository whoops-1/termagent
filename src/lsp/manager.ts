import path from 'node:path'
import type { LspServerOptions, LspServerSnapshot } from './server.js'
import { LspServerInstance, validateLspServerConfig, type LspServerConfig } from './server.js'

export type LspServerDefinition = Omit<LspServerConfig, 'cwd'> & { cwd?: string }

export interface LspServerManagerOptions extends Omit<LspServerOptions, 'spawnProcess'> {
  workspaceRoot: string
  spawnProcess?: LspServerOptions['spawnProcess']
}

export interface LspServerManager {
  register(config: LspServerDefinition): LspServerInstance
  unregister(id: string): Promise<boolean>
  get(id: string): LspServerInstance | undefined
  getServerForFile(filePath: string): LspServerInstance | undefined
  ensureServerForFile(filePath: string): Promise<LspServerInstance | undefined>
  start(id: string): Promise<LspServerInstance>
  stop(id: string): Promise<boolean>
  restart(id: string): Promise<LspServerInstance>
  list(): LspServerSnapshot[]
  shutdown(): Promise<void>
}

/**
 * In-memory, workspace-scoped owner for configured language-server processes.
 * Registration is inert: callers must explicitly start a server or request one
 * for a file. This prevents merely opening an untrusted project from executing
 * commands declared by project configuration.
 */
export function createLspServerManager(options: LspServerManagerOptions): LspServerManager {
  if (!options || typeof options.workspaceRoot !== 'string' || !path.isAbsolute(options.workspaceRoot)) {
    throw new Error('LSP manager requires an absolute workspaceRoot')
  }
  const workspaceRoot = path.resolve(options.workspaceRoot)
  const servers = new Map<string, LspServerInstance>()
  const extensionOwners = new Map<string, string>()
  let shuttingDown = false

  function register(config: LspServerDefinition): LspServerInstance {
    if (shuttingDown) throw new Error('LSP manager is shutting down')
    const normalized = validateLspServerConfig({ ...config, cwd: config.cwd ?? workspaceRoot })
    if (servers.has(normalized.id)) throw new Error(`LSP server '${normalized.id}' is already registered`)
    for (const extension of Object.keys(normalized.extensions)) {
      const owner = extensionOwners.get(extension)
      if (owner) throw new Error(`LSP extension '${extension}' is already registered by '${owner}'`)
    }
    const instance = new LspServerInstance(normalized, {
      onState: options.onState,
      onStderr: options.onStderr,
      onProcessStarted: options.onProcessStarted,
      onProcessStopped: options.onProcessStopped,
      transport: options.transport,
      spawnProcess: options.spawnProcess,
    })
    servers.set(normalized.id, instance)
    for (const extension of Object.keys(normalized.extensions)) extensionOwners.set(extension, normalized.id)
    return instance
  }

  async function unregister(id: string): Promise<boolean> {
    const server = servers.get(id)
    if (!server) return false
    await server.stop()
    servers.delete(id)
    for (const [extension, owner] of extensionOwners) if (owner === id) extensionOwners.delete(extension)
    return true
  }

  function getServerForFile(filePath: string): LspServerInstance | undefined {
    const extension = path.extname(filePath).toLowerCase()
    const id = extensionOwners.get(extension)
    return id ? servers.get(id) : undefined
  }

  async function ensureServerForFile(filePath: string): Promise<LspServerInstance | undefined> {
    if (shuttingDown) throw new Error('LSP manager is shutting down')
    const server = getServerForFile(filePath)
    if (!server) return undefined
    await server.start()
    return server
  }

  async function start(id: string): Promise<LspServerInstance> {
    const server = servers.get(id)
    if (!server) throw new Error(`Unknown LSP server '${id}'`)
    await server.start()
    return server
  }

  async function stop(id: string): Promise<boolean> {
    const server = servers.get(id)
    if (!server) return false
    await server.stop()
    return true
  }

  async function restart(id: string): Promise<LspServerInstance> {
    const server = servers.get(id)
    if (!server) throw new Error(`Unknown LSP server '${id}'`)
    await server.restart()
    return server
  }

  async function shutdown(): Promise<void> {
    if (shuttingDown) return
    shuttingDown = true
    const results = await Promise.allSettled([...servers.values()].map(server => server.shutdown()))
    const failures = results.flatMap((result, index) => result.status === 'rejected'
      ? [`${[...servers.keys()][index]}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`]
      : [])
    servers.clear()
    extensionOwners.clear()
    if (failures.length) throw new Error(`Failed to shut down ${failures.length} LSP server(s): ${failures.join('; ')}`)
  }

  return {
    register,
    unregister,
    get: id => servers.get(id),
    getServerForFile,
    ensureServerForFile,
    start,
    stop,
    restart,
    list: () => [...servers.values()].map(server => server.snapshot()).sort((a, b) => a.id.localeCompare(b.id)),
    shutdown,
  }
}
