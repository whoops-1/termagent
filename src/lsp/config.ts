import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import { validateLspServerConfig } from './server.js'
import type { LspServerDefinition } from './manager.js'
import { getBuiltinLspDefinitions, LSP_CATALOG } from './catalog.js'

const TRUST_STORE_VERSION = 1
const MAX_CONFIG_BYTES = 2 * 1024 * 1024
const MAX_TRUST_STORE_BYTES = 256 * 1024
const MAX_LSP_SERVERS = 64
const SERVER_KEYS = new Set([
  'command', 'args', 'cwd', 'env', 'initializationOptions', 'initialization',
  'extensions', 'languageId', 'startupTimeoutMs', 'requestTimeoutMs',
  'shutdownTimeoutMs', 'maxMessageBytes', 'maxRestarts', 'restartOnCrash',
  'restartDelayMs', 'disabled',
])

export interface LspWorkspaceTrustSnapshot {
  workspaceRoot: string
  trusted: boolean
  trustStorePath: string
  globalConfigPath: string
  projectConfigPath: string
  globalServerIds: string[]
  projectServerIds: string[]
  serverIds: string[]
  projectConfigIgnored: boolean
}

export interface LspWorkspaceConfiguration extends LspWorkspaceTrustSnapshot {
  definitions: LspServerDefinition[]
}

export interface LspConfigOptions {
  homeDirectory?: string
}

interface TrustStore {
  version: 1
  workspaces: string[]
}

interface ParsedLspSection {
  disabled: boolean
  servers: Map<string, LspServerDefinition | null>
}

interface ResolvedConfiguration {
  snapshot: LspWorkspaceTrustSnapshot
  definitions: LspServerDefinition[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function homeDirectory(options: LspConfigOptions = {}): string {
  return path.resolve(options.homeDirectory || process.env.HOME || os.homedir())
}

function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

function pathKey(value: string): string {
  const normalized = path.normalize(path.resolve(value))
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

async function canonicalWorkspaceRoot(workspaceRoot: string): Promise<string> {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) throw new Error('LSP workspace root is required')
  const canonical = await fs.realpath(path.resolve(workspaceRoot))
  const stat = await fs.stat(canonical)
  if (!stat.isDirectory()) throw new Error('LSP workspace root must be a directory')
  return canonical
}

function paths(options: LspConfigOptions, workspaceRoot: string) {
  const home = homeDirectory(options)
  return {
    globalConfigPath: path.join(home, '.termagent', 'config.json'),
    projectConfigPath: path.join(workspaceRoot, '.termagent', 'config.json'),
    trustStorePath: path.join(home, '.termagent', 'lsp-trust.json'),
  }
}

async function readJsonObject(filePath: string, maxBytes = MAX_CONFIG_BYTES, allowedRoot?: string): Promise<Record<string, unknown> | undefined> {
  if (allowedRoot) {
    const directory = path.dirname(filePath)
    let directoryStat
    try { directoryStat = await fs.lstat(directory) }
    catch (error) {
      if (isRecord(error) && error.code === 'ENOENT') return undefined
      throw error
    }
    if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
      throw new Error(`LSP configuration directory must be a regular, non-symlink directory: ${directory}`)
    }
    const [canonicalRoot, canonicalDirectory] = await Promise.all([fs.realpath(allowedRoot), fs.realpath(directory)])
    if (!inside(canonicalRoot, canonicalDirectory)) {
      throw new Error(`LSP configuration directory must remain inside its trusted root: ${directory}`)
    }
  }
  let stat
  try {
    stat = await fs.lstat(filePath)
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return undefined
    throw error
  }
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`LSP configuration must be a regular, non-symlink file: ${filePath}`)
  if (stat.size > maxBytes) throw new Error(`LSP configuration exceeds ${maxBytes} bytes: ${filePath}`)
  const parsed: unknown = JSON.parse(await fs.readFile(filePath, 'utf8'))
  if (!isRecord(parsed)) throw new Error(`LSP configuration must contain a JSON object: ${filePath}`)
  return parsed
}

async function readTrustStore(filePath: string, home: string): Promise<TrustStore> {
  const value = await readJsonObject(filePath, MAX_TRUST_STORE_BYTES, home)
  if (!value) return { version: TRUST_STORE_VERSION, workspaces: [] }
  if (value.version !== TRUST_STORE_VERSION || !Array.isArray(value.workspaces) || value.workspaces.length > 512) {
    throw new Error(`Invalid LSP workspace trust store: ${filePath}`)
  }
  const workspaces = value.workspaces.map(item => {
    if (typeof item !== 'string' || !path.isAbsolute(item) || item.length > 8_192) {
      throw new Error(`Invalid workspace path in LSP trust store: ${filePath}`)
    }
    return pathKey(item)
  })
  return { version: TRUST_STORE_VERSION, workspaces: [...new Set(workspaces)] }
}

async function atomicWriteJson(filePath: string, value: unknown): Promise<void> {
  const directory = path.dirname(filePath)
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  const directoryStat = await fs.lstat(directory)
  const home = await fs.realpath(path.dirname(directory))
  const canonicalDirectory = await fs.realpath(directory)
  if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory() || !inside(home, canonicalDirectory)) {
    throw new Error(`LSP trust store directory must be a regular directory inside the user home: ${directory}`)
  }
  if (process.platform !== 'win32') await fs.chmod(directory, 0o700)
  const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`
  const handle = await fs.open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => undefined)
    await fs.rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
  await handle.close()
  try {
    await fs.rename(temporary, filePath)
    if (process.platform !== 'win32') await fs.chmod(filePath, 0o600).catch(() => undefined)
    try {
      const directoryHandle = await fs.open(directory, 'r')
      try { await directoryHandle.sync() } finally { await directoryHandle.close() }
    } catch {}
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

async function workspaceTrust(workspaceRoot: string, options: LspConfigOptions = {}) {
  const canonical = await canonicalWorkspaceRoot(workspaceRoot)
  const filePath = paths(options, canonical).trustStorePath
  const store = await readTrustStore(filePath, homeDirectory(options))
  return { workspaceRoot: canonical, trustStorePath: filePath, trusted: store.workspaces.includes(pathKey(canonical)), store }
}

async function canonicalServerCwd(value: unknown, workspaceRoot: string, id: string): Promise<string> {
  if (value !== undefined && typeof value !== 'string') throw new Error(`LSP server '${id}' cwd must be a path string`)
  const requested = typeof value === 'string' ? path.resolve(workspaceRoot, value) : workspaceRoot
  if (!inside(workspaceRoot, requested)) throw new Error(`LSP server '${id}' cwd must remain inside the trusted workspace`)
  let canonical: string
  try {
    canonical = await fs.realpath(requested)
  } catch {
    throw new Error(`LSP server '${id}' cwd must exist as a directory: ${requested}`)
  }
  const stat = await fs.stat(canonical)
  if (!stat.isDirectory() || !inside(workspaceRoot, canonical)) {
    throw new Error(`LSP server '${id}' cwd must resolve to a directory inside the trusted workspace`)
  }
  return canonical
}

async function parseLspSection(value: unknown, sourcePath: string, workspaceRoot: string, allowProjectLocalBinaries = false): Promise<ParsedLspSection> {
  if (value === undefined) return { disabled: false, servers: new Map() }
  if (value === false) return { disabled: true, servers: new Map() }
  if (value === true) {
    const builtin = await getBuiltinLspDefinitions(workspaceRoot, new Set(), allowProjectLocalBinaries)
    return { disabled: false, servers: new Map(builtin.map(server => [server.id, server])) }
  }
  if (!isRecord(value)) throw new Error(`The 'lsp' setting must be true, false, or an object of server definitions: ${sourcePath}`)
  const entries = Object.entries(value)
  if (entries.length > MAX_LSP_SERVERS) throw new Error(`LSP configuration may declare at most ${MAX_LSP_SERVERS} servers: ${sourcePath}`)
  const disabledBuiltinIds = new Set(entries.flatMap(([id, raw]) => isRecord(raw) && raw.disabled === true ? [id] : []))
  const builtin = await getBuiltinLspDefinitions(workspaceRoot, disabledBuiltinIds, allowProjectLocalBinaries)
  const servers = new Map<string, LspServerDefinition | null>(builtin.map(server => [server.id, server]))
  const builtinIds = new Set(LSP_CATALOG.map(entry => entry.id))
  for (const [id, raw] of entries) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id)) throw new Error(`Invalid LSP server id '${id}' in ${sourcePath}`)
    if (!isRecord(raw)) throw new Error(`LSP server '${id}' must be an object in ${sourcePath}`)
    for (const key of Object.keys(raw)) if (!SERVER_KEYS.has(key)) throw new Error(`Unknown LSP server setting '${key}' for '${id}'`)
    if (raw.disabled !== undefined && typeof raw.disabled !== 'boolean') throw new Error(`LSP server '${id}' disabled must be a boolean`)
    if (raw.disabled === true) {
      if (Object.keys(raw).some(key => key !== 'disabled')) throw new Error(`Disabled LSP server '${id}' cannot declare other settings`)
      servers.set(id, null)
      continue
    }
    if (raw.initialization !== undefined && raw.initializationOptions !== undefined) {
      throw new Error(`LSP server '${id}' cannot combine initialization and initializationOptions`)
    }
    if (raw.restartOnCrash !== undefined && typeof raw.restartOnCrash !== 'boolean') {
      throw new Error(`LSP server '${id}' restartOnCrash must be a boolean`)
    }
    if (raw.env !== undefined && !isRecord(raw.env)) throw new Error(`LSP server '${id}' env must be an object of string values`)

    let command: string
    let args: string[] = []
    if (Array.isArray(raw.command)) {
      if (!raw.command.length || raw.command.length > 129 || raw.command.some(item => typeof item !== 'string')) {
        throw new Error(`LSP server '${id}' command must be a non-empty string or string array`)
      }
      command = raw.command[0] as string
      args = raw.command.slice(1) as string[]
      if (raw.args !== undefined) throw new Error(`LSP server '${id}' cannot combine command array and args`)
    } else {
      if (typeof raw.command !== 'string') throw new Error(`LSP server '${id}' requires a command`)
      command = raw.command
      if (raw.args !== undefined) {
        if (!Array.isArray(raw.args) || raw.args.some(item => typeof item !== 'string')) throw new Error(`LSP server '${id}' args must be strings`)
        args = raw.args as string[]
      }
    }

    let extensions: Record<string, string>
    if (Array.isArray(raw.extensions)) {
      if (!raw.extensions.length || raw.extensions.some(item => typeof item !== 'string')) {
        throw new Error(`LSP server '${id}' extensions must be a non-empty string array`)
      }
      const languageId = raw.languageId === undefined ? undefined : raw.languageId
      if (languageId !== undefined && typeof languageId !== 'string') throw new Error(`LSP server '${id}' languageId must be a string`)
      const extensionEntries = (raw.extensions as string[]).map(extension => {
        const normalized = extension.startsWith('.') ? extension : `.${extension}`
        const fallbackLanguageId = normalized.slice(1).replace(/[^a-zA-Z0-9_+.-]/g, '') || 'plaintext'
        return [normalized, languageId || fallbackLanguageId] as const
      })
      const uniqueExtensions = new Set(extensionEntries.map(([extension]) => extension.toLowerCase()))
      if (uniqueExtensions.size !== extensionEntries.length) throw new Error(`LSP server '${id}' repeats an extension`)
      extensions = Object.fromEntries(extensionEntries)
    } else if (isRecord(raw.extensions)) {
      if (raw.languageId !== undefined) throw new Error(`LSP server '${id}' languageId is only valid with an extensions array`)
      extensions = Object.fromEntries(Object.entries(raw.extensions).map(([extension, languageId]) => [extension, languageId as string]))
    } else {
      throw new Error(`LSP server '${id}' requires an extensions array or extension-to-language map`)
    }

    const cwd = await canonicalServerCwd(raw.cwd, workspaceRoot, id)
    const config: LspServerDefinition = {
      id,
      command,
      args,
      cwd,
      extensions,
      ...(raw.env === undefined ? {} : { env: raw.env as Record<string, string> }),
      ...((raw.initializationOptions !== undefined || raw.initialization !== undefined)
        ? { initializationOptions: raw.initializationOptions ?? raw.initialization }
        : {}),
      ...(raw.startupTimeoutMs === undefined ? {} : { startupTimeoutMs: raw.startupTimeoutMs as number }),
      ...(raw.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: raw.requestTimeoutMs as number }),
      ...(raw.shutdownTimeoutMs === undefined ? {} : { shutdownTimeoutMs: raw.shutdownTimeoutMs as number }),
      ...(raw.maxMessageBytes === undefined ? {} : { maxMessageBytes: raw.maxMessageBytes as number }),
      ...(raw.maxRestarts === undefined ? {} : { maxRestarts: raw.maxRestarts as number }),
      ...(raw.restartOnCrash === undefined ? {} : { restartOnCrash: raw.restartOnCrash }),
      ...(raw.restartDelayMs === undefined ? {} : { restartDelayMs: raw.restartDelayMs as number }),
    }
    servers.set(id, validateLspServerConfig({ ...config, cwd }))
    // A user-declared server takes ownership of its extensions instead of
    // colliding with a built-in default (for example a custom TS server).
    {
      const claimed = new Set(Object.keys(extensions).map(extension => extension.toLowerCase()))
      for (const [otherId, other] of servers) {
        if (otherId === id || !other || !builtinIds.has(otherId)) continue
        const retained = Object.fromEntries(Object.entries(other.extensions)
          .filter(([extension]) => !claimed.has(extension.toLowerCase())))
        if (Object.keys(retained).length === Object.keys(other.extensions).length) continue
        if (Object.keys(retained).length) servers.set(otherId, { ...other, extensions: retained })
        else servers.delete(otherId)
      }
    }
  }
  return { disabled: false, servers }
}

async function resolveConfiguration(workspaceRoot: string, options: LspConfigOptions = {}): Promise<ResolvedConfiguration> {
  const current = await workspaceTrust(workspaceRoot, options)
  const configPaths = paths(options, current.workspaceRoot)
  const globalConfig = await readJsonObject(configPaths.globalConfigPath, MAX_CONFIG_BYTES, homeDirectory(options))
  const globalSection = await parseLspSection(globalConfig?.lsp, configPaths.globalConfigPath, current.workspaceRoot, current.trusted)
  const sameConfig = pathKey(configPaths.globalConfigPath) === pathKey(configPaths.projectConfigPath)
  let projectSection: ParsedLspSection = { disabled: false, servers: new Map() }
  let projectConfigIgnored = false

  if (!sameConfig && current.trusted) {
    const projectConfig = await readJsonObject(configPaths.projectConfigPath, MAX_CONFIG_BYTES, current.workspaceRoot)
    projectSection = await parseLspSection(projectConfig?.lsp, configPaths.projectConfigPath, current.workspaceRoot, true)
  } else if (!sameConfig) {
    try {
      const stat = await fs.lstat(configPaths.projectConfigPath)
      projectConfigIgnored = stat.isFile() || stat.isSymbolicLink()
    } catch (error) {
      if (!isRecord(error) || error.code !== 'ENOENT') throw error
    }
  }

  const merged = new Map<string, LspServerDefinition>()
  if (!globalSection.disabled) for (const [id, server] of globalSection.servers) if (server) merged.set(id, server)
  // A user-level lsp:false is a hard disable; trusted project files cannot
  // turn LSP back on. A trusted project lsp:false can clear inherited servers.
  if (!globalSection.disabled && current.trusted && !sameConfig) {
    if (projectSection.disabled) merged.clear()
    else for (const [id, server] of projectSection.servers) {
      if (server) {
        const projectExtensions = new Set(Object.keys(server.extensions).map(extension => extension.toLowerCase()))
        for (const [otherId, other] of merged) {
          if (otherId === id || !LSP_CATALOG.some(entry => entry.id === otherId)) continue
          const retained = Object.fromEntries(Object.entries(other.extensions)
            .filter(([extension]) => !projectExtensions.has(extension.toLowerCase())))
          if (Object.keys(retained).length === Object.keys(other.extensions).length) continue
          if (Object.keys(retained).length) merged.set(otherId, { ...other, extensions: retained })
          else merged.delete(otherId)
        }
        merged.set(id, server)
      } else merged.delete(id)
    }
  }

  const extensionOwners = new Map<string, string>()
  for (const server of merged.values()) for (const extension of Object.keys(server.extensions)) {
    const normalized = extension.toLowerCase()
    const owner = extensionOwners.get(normalized)
    if (owner && owner !== server.id) throw new Error(`LSP extension '${extension}' is configured by both '${owner}' and '${server.id}'`)
    extensionOwners.set(normalized, server.id)
  }

  const snapshot: LspWorkspaceTrustSnapshot = {
    workspaceRoot: current.workspaceRoot,
    trusted: current.trusted,
    trustStorePath: current.trustStorePath,
    globalConfigPath: configPaths.globalConfigPath,
    projectConfigPath: configPaths.projectConfigPath,
    globalServerIds: [...globalSection.servers.keys()].filter(id => globalSection.servers.get(id) !== null).sort(),
    projectServerIds: current.trusted ? [...projectSection.servers.keys()].filter(id => projectSection.servers.get(id) !== null).sort() : [],
    serverIds: [...merged.keys()].sort(),
    projectConfigIgnored,
  }
  return { snapshot, definitions: [...merged.values()] }
}

export async function getLspWorkspaceTrust(workspaceRoot: string, options: LspConfigOptions = {}): Promise<LspWorkspaceTrustSnapshot> {
  return (await resolveConfiguration(workspaceRoot, options)).snapshot
}

export async function loadLspWorkspaceConfiguration(workspaceRoot: string, options: LspConfigOptions = {}): Promise<LspWorkspaceConfiguration> {
  const resolved = await resolveConfiguration(workspaceRoot, options)
  return { ...resolved.snapshot, definitions: resolved.definitions }
}

export async function setLspWorkspaceTrusted(workspaceRoot: string, trusted: boolean, options: LspConfigOptions = {}): Promise<LspWorkspaceTrustSnapshot> {
  if (typeof trusted !== 'boolean') throw new Error('Workspace trust value must be a boolean')
  const current = await workspaceTrust(workspaceRoot, options)
  const next = new Set(current.store.workspaces)
  if (trusted) next.add(pathKey(current.workspaceRoot))
  else next.delete(pathKey(current.workspaceRoot))
  const nextStore: TrustStore = { version: TRUST_STORE_VERSION, workspaces: [...next].sort() }
  await atomicWriteJson(current.trustStorePath, nextStore)
  try {
    // When granting trust, validate the now-explicitly-authorized project
    // configuration before leaving the trust decision persisted. A malformed
    // or path-escaping config must not leave a surprising partial approval.
    return await getLspWorkspaceTrust(current.workspaceRoot, options)
  } catch (error) {
    if (trusted) {
      await atomicWriteJson(current.trustStorePath, current.store).catch(rollbackError => {
        throw new Error(`LSP trust validation failed and trust-store rollback also failed: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`)
      })
    }
    throw error
  }
}
