import os from 'node:os'
import path from 'node:path'

export type RuntimeStateClass = 'DURABLE' | 'DERIVED' | 'ARTIFACT' | 'SENSITIVE_DIAGNOSTIC'

export interface RuntimeDomainSpec {
  readonly domain: string
  readonly path: string
  readonly owner: string
  readonly stateClass: RuntimeStateClass
  readonly opaque: boolean
  readonly mode: number
}

export interface RuntimePaths {
  readonly stateRoot: string
  readonly configFile: string
  readonly sessionsDir: string
  readonly tasksDir: string
  readonly draftsDir: string
  readonly projectsDir: string
  readonly projectIndexFile: string
  readonly migrationsDir: string
  readonly snapshotsDir: string
  readonly toolOutputDir: string
  readonly repomapCacheDir: string
  readonly pluginsDir: string
  readonly daemonsDir: string
  readonly providerTracesDir: string
  readonly notificationsDir: string
  readonly telegramDir: string
  readonly automationsDir: string
  readonly exportsDir: string
  readonly userMemoryDir: string
  readonly worktreesDir: string
  readonly domains: Readonly<Record<string, RuntimeDomainSpec>>
  sessionTasksDir(sessionId: string): string
  sessionTraceDir(sessionId: string): string
  snapshotRepoDir(sessionId: string): string
  resolveSafeTraceExportPath(filename: string, customOutputDir?: string): string
}

export interface RuntimePathOptions {
  readonly stateRoot?: string
  readonly homeDir?: string
  readonly env?: Record<string, string | undefined>
}

const SAFE_SEGMENT_RE = /^[a-zA-Z0-9._-]{1,128}$/

function assertSafeSegment(value: string, label: string): string {
  const trimmed = String(value || '').trim()
  if (!trimmed || trimmed === '.' || trimmed === '..' || !SAFE_SEGMENT_RE.test(trimmed)) {
    throw new Error(`Invalid ${label}: ${JSON.stringify(value)}`)
  }
  return trimmed
}

export function isPathInside(parent: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(candidate))
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))
}

/**
 * Resolve the central TermAgent runtime state root.
 * Precedence: explicit `stateRoot` option > `TERMAGENT_STATE_ROOT` > `<home>/.termagent`.
 * Preserves `~/.termagent` by default for full backward compatibility.
 */
export function resolveRuntimeStateRoot(options: RuntimePathOptions = {}): string {
  const env = options.env ?? process.env
  const explicit = options.stateRoot?.trim()
  if (explicit) return path.resolve(explicit)
  const fromEnv = env.TERMAGENT_STATE_ROOT?.trim()
  if (fromEnv) return path.resolve(fromEnv)
  const home = options.homeDir?.trim() || env.HOME?.trim() || os.homedir()
  return path.resolve(path.join(home, '.termagent'))
}

/**
 * Build the authoritative runtime path map with explicit domain ownership,
 * state classification, and boundary helpers.
 */
export function createRuntimePaths(options: RuntimePathOptions = {}): RuntimePaths {
  const env = options.env ?? process.env
  const stateRoot = resolveRuntimeStateRoot(options)

  const sessionsDir = path.resolve(env.TERMAGENT_SESSION_ROOT?.trim() || path.join(stateRoot, 'sessions'))
  const tasksDir = path.resolve(env.TERMAGENT_TASK_ROOT?.trim() || path.join(stateRoot, 'tasks'))
  const toolOutputDir = path.resolve(env.TERMAGENT_TOOL_OUTPUT_ROOT?.trim() || path.join(stateRoot, 'tool-output'))
  const configFile = path.join(stateRoot, 'config.json')
  const draftsDir = path.join(stateRoot, 'drafts')
  const projectsDir = path.join(stateRoot, 'projects')
  const projectIndexFile = path.join(projectsDir, 'index.json')
  const migrationsDir = path.join(stateRoot, 'migrations')
  const snapshotsDir = path.join(stateRoot, 'snapshots')
  const repomapCacheDir = path.join(stateRoot, 'repomap-cache')
  const pluginsDir = path.join(stateRoot, 'plugins')
  const daemonsDir = path.join(stateRoot, 'daemons')
  const providerTracesDir = path.join(stateRoot, 'provider-traces')
  const notificationsDir = path.join(stateRoot, 'notifications')
  const telegramDir = path.join(stateRoot, 'telegram')
  const automationsDir = path.join(stateRoot, 'automations')
  const exportsDir = path.join(stateRoot, 'exports')
  const userMemoryDir = path.resolve(env.TERMAGENT_HOME_MEMORY_ROOT?.trim() || path.join(stateRoot, 'home-memory'))
  const worktreesDir = path.resolve(env.TERMAGENT_WORKTREES_ROOT?.trim() || path.join(stateRoot, 'worktrees'))

  const domains: Record<string, RuntimeDomainSpec> = {
    config: { domain: 'config', path: configFile, owner: 'Config', stateClass: 'DURABLE', opaque: false, mode: 0o600 },
    sessions: { domain: 'sessions', path: sessionsDir, owner: 'SessionStore', stateClass: 'DURABLE', opaque: false, mode: 0o700 },
    tasks: { domain: 'tasks', path: tasksDir, owner: 'TaskManager', stateClass: 'DURABLE', opaque: false, mode: 0o700 },
    drafts: { domain: 'drafts', path: draftsDir, owner: 'DraftStore', stateClass: 'DURABLE', opaque: false, mode: 0o700 },
    projects: { domain: 'projects', path: projectsDir, owner: 'ProjectIndexStore', stateClass: 'DURABLE', opaque: false, mode: 0o700 },
    migrations: { domain: 'migrations', path: migrationsDir, owner: 'RuntimeMigrationManager', stateClass: 'DURABLE', opaque: false, mode: 0o700 },
    snapshots: { domain: 'snapshots', path: snapshotsDir, owner: 'SnapshotManager', stateClass: 'ARTIFACT', opaque: true, mode: 0o700 },
    toolOutput: { domain: 'toolOutput', path: toolOutputDir, owner: 'ToolOutputStore', stateClass: 'ARTIFACT', opaque: false, mode: 0o700 },
    repomapCache: { domain: 'repomapCache', path: repomapCacheDir, owner: 'RepositoryContext', stateClass: 'DERIVED', opaque: false, mode: 0o700 },
    plugins: { domain: 'plugins', path: pluginsDir, owner: 'PluginManager', stateClass: 'DURABLE', opaque: false, mode: 0o700 },
    daemons: { domain: 'daemons', path: daemonsDir, owner: 'DaemonManager', stateClass: 'DERIVED', opaque: false, mode: 0o700 },
    providerTraces: { domain: 'providerTraces', path: providerTracesDir, owner: 'ProviderTraceStore', stateClass: 'SENSITIVE_DIAGNOSTIC', opaque: false, mode: 0o700 },
    notifications: { domain: 'notifications', path: notificationsDir, owner: 'NotificationOutbox', stateClass: 'DURABLE', opaque: false, mode: 0o700 },
    telegram: { domain: 'telegram', path: telegramDir, owner: 'TelegramCompanion', stateClass: 'DURABLE', opaque: false, mode: 0o700 },
    automations: { domain: 'automations', path: automationsDir, owner: 'AutomationManager', stateClass: 'DURABLE', opaque: false, mode: 0o700 },
    exports: { domain: 'exports', path: exportsDir, owner: 'RuntimeExport', stateClass: 'ARTIFACT', opaque: false, mode: 0o700 },
    userMemory: { domain: 'userMemory', path: userMemoryDir, owner: 'HomeMemoryStore', stateClass: 'DURABLE', opaque: false, mode: 0o700 },
    worktrees: { domain: 'worktrees', path: worktreesDir, owner: 'WorktreeManager', stateClass: 'DURABLE', opaque: false, mode: 0o700 },
  }

  return Object.freeze({
    stateRoot,
    configFile,
    sessionsDir,
    tasksDir,
    draftsDir,
    projectsDir,
    projectIndexFile,
    migrationsDir,
    snapshotsDir,
    toolOutputDir,
    repomapCacheDir,
    pluginsDir,
    daemonsDir,
    providerTracesDir,
    notificationsDir,
    telegramDir,
    automationsDir,
    exportsDir,
    userMemoryDir,
    worktreesDir,
    domains: Object.freeze(domains),
    sessionTasksDir(sessionId: string): string {
      return path.join(tasksDir, 'by-session', assertSafeSegment(sessionId, 'sessionId'))
    },
    sessionTraceDir(sessionId: string): string {
      return path.join(providerTracesDir, 'by-session', assertSafeSegment(sessionId, 'sessionId'))
    },
    snapshotRepoDir(sessionId: string): string {
      return path.join(snapshotsDir, assertSafeSegment(sessionId, 'sessionId'))
    },
    resolveSafeTraceExportPath(filename: string, customOutputDir?: string): string {
      const safeName = assertSafeSegment(filename, 'export filename')
      const baseDir = customOutputDir?.trim() ? path.resolve(customOutputDir.trim()) : exportsDir
      const target = path.resolve(baseDir, safeName)
      if (isPathInside(providerTracesDir, target)) {
        throw new Error('Provider trace exports must land outside the live provider-traces directory.')
      }
      if (!isPathInside(baseDir, target)) {
        throw new Error('Provider trace export path escaped the destination directory.')
      }
      return target
    },
  })
}
