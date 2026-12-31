import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { acquireProcessLock, releaseProcessLock } from '../util/process-lock.js'
import { createRuntimePaths, type RuntimePaths } from './state-root.js'

export const PROJECT_INDEX_SCHEMA = 'termagent-project-index-v1' as const

export interface ProjectIndexEntry {
  readonly projectId: string
  readonly canonicalRoot: string
  readonly vcsRoot?: string
  readonly label: string
  readonly sessionIds: readonly string[]
  readonly taskIds: readonly string[]
  readonly createdAt: number
  readonly updatedAt: number
}

export interface ProjectIndexFile {
  readonly schema: typeof PROJECT_INDEX_SCHEMA
  readonly updatedAt: number
  readonly projects: readonly ProjectIndexEntry[]
}

const VCS_MARKERS = ['.git', '.hg'] as const

/**
 * Filesystem-only VCS root discovery (never spawns external VCS commands),
 * adapted from OpenCode `packages/core/src/project.ts` (`Project.root`).
 */
export async function findVcsRoot(startDir: string): Promise<string | undefined> {
  let current = path.resolve(startDir)
  for (let depth = 0; depth < 64; depth++) {
    for (const marker of VCS_MARKERS) {
      try {
        await fs.access(path.join(current, marker))
        return current
      } catch {
        // continue walking upward
      }
    }
    const parent = path.dirname(current)
    if (parent === current) return undefined
    current = parent
  }
  return undefined
}

/**
 * Derive a stable, opaque project ID (`proj_<16-hex>`) from a canonical
 * workspace root. Raw absolute paths are never used as directory names.
 */
export function computeProjectId(canonicalRoot: string): string {
  const normalized = path.resolve(canonicalRoot).replace(/\\/g, '/')
  const digest = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16)
  return `proj_${digest}`
}

async function canonicalizeDirectory(dir: string): Promise<string> {
  const resolved = path.resolve(dir)
  return fs.realpath(resolved).catch(() => resolved)
}

function uniqueSorted(values: Iterable<string>): string[] {
  return [...new Set([...values].map(item => item.trim()).filter(Boolean))].sort()
}

/**
 * Authoritative project/workspace identity index under `<stateRoot>/projects/index.json`.
 * Preserves existing flat `SessionStore` JSONL and `TaskManager` files while
 * providing stable project/session/task views without exposing raw absolute paths
 * as directory names.
 */
export class ProjectIndexStore {
  readonly paths: RuntimePaths
  readonly indexFile: string
  readonly lockFile: string

  constructor(pathsOrStateRoot?: RuntimePaths | string) {
    this.paths = typeof pathsOrStateRoot === 'string'
      ? createRuntimePaths({ stateRoot: pathsOrStateRoot })
      : (pathsOrStateRoot ?? createRuntimePaths())
    this.indexFile = this.paths.projectIndexFile
    this.lockFile = path.join(this.paths.projectsDir, 'index.lock')
  }

  private async withLock<T>(operation: string, fn: () => Promise<T>): Promise<T> {
    await fs.mkdir(this.paths.projectsDir, { recursive: true, mode: 0o700 })
    const lease = await acquireProcessLock(this.lockFile, { operation, waitMs: 15_000 })
    try {
      return await fn()
    } finally {
      await releaseProcessLock(lease)
    }
  }

  private async readUnlocked(): Promise<ProjectIndexFile> {
    try {
      const raw = await fs.readFile(this.indexFile, 'utf8')
      const parsed = JSON.parse(raw) as Partial<ProjectIndexFile>
      if (parsed?.schema !== PROJECT_INDEX_SCHEMA || !Array.isArray(parsed.projects)) {
        throw new Error('Corrupt project index schema')
      }
      return {
        schema: PROJECT_INDEX_SCHEMA,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
        projects: parsed.projects,
      }
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return { schema: PROJECT_INDEX_SCHEMA, updatedAt: Date.now(), projects: [] }
      }
      throw error
    }
  }

  private async writeUnlocked(data: ProjectIndexFile): Promise<void> {
    await fs.mkdir(this.paths.projectsDir, { recursive: true, mode: 0o700 })
    const tmp = `${this.indexFile}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
    await fs.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
    await fs.rename(tmp, this.indexFile)
  }

  async listProjects(): Promise<readonly ProjectIndexEntry[]> {
    const file = await this.readUnlocked()
    return file.projects
  }

  async getProjectById(projectId: string): Promise<ProjectIndexEntry | undefined> {
    const file = await this.readUnlocked()
    return file.projects.find(entry => entry.projectId === projectId)
  }

  async getProjectByWorkspace(workspaceDir: string): Promise<ProjectIndexEntry | undefined> {
    const canonicalRoot = await canonicalizeDirectory(workspaceDir)
    const projectId = computeProjectId(canonicalRoot)
    return this.getProjectById(projectId)
  }

  async registerProject(workspaceDir: string, options: { label?: string; now?: number } = {}): Promise<ProjectIndexEntry> {
    const canonicalRoot = await canonicalizeDirectory(workspaceDir)
    const vcsRoot = await findVcsRoot(canonicalRoot)
    const projectId = computeProjectId(canonicalRoot)
    const now = options.now ?? Date.now()
    const label = (options.label?.trim() || path.basename(canonicalRoot) || projectId).slice(0, 120)

    return this.withLock('project-index-register', async () => {
      const file = await this.readUnlocked()
      const existing = file.projects.find(item => item.projectId === projectId)
      const nextEntry: ProjectIndexEntry = existing
        ? {
            ...existing,
            canonicalRoot,
            ...(vcsRoot ? { vcsRoot } : {}),
            label: options.label?.trim() ? label : existing.label,
            updatedAt: now,
          }
        : {
            projectId,
            canonicalRoot,
            ...(vcsRoot ? { vcsRoot } : {}),
            label,
            sessionIds: [],
            taskIds: [],
            createdAt: now,
            updatedAt: now,
          }
      const projects = existing
        ? file.projects.map(item => (item.projectId === projectId ? nextEntry : item))
        : [...file.projects, nextEntry].sort((a, b) => a.projectId.localeCompare(b.projectId))
      await this.writeUnlocked({ schema: PROJECT_INDEX_SCHEMA, updatedAt: now, projects })
      return nextEntry
    })
  }

  async attachSession(workspaceDir: string, sessionId: string, now = Date.now()): Promise<ProjectIndexEntry> {
    const cleanSessionId = sessionId.trim()
    if (!cleanSessionId) throw new Error('sessionId is required')
    const canonicalRoot = await canonicalizeDirectory(workspaceDir)
    const vcsRoot = await findVcsRoot(canonicalRoot)
    const projectId = computeProjectId(canonicalRoot)
    const label = (path.basename(canonicalRoot) || projectId).slice(0, 120)

    return this.withLock('project-index-attach-session', async () => {
      const file = await this.readUnlocked()
      const existing = file.projects.find(item => item.projectId === projectId)
      const nextEntry: ProjectIndexEntry = existing
        ? {
            ...existing,
            canonicalRoot,
            ...(vcsRoot ? { vcsRoot } : {}),
            sessionIds: uniqueSorted([...existing.sessionIds, cleanSessionId]),
            updatedAt: now,
          }
        : {
            projectId,
            canonicalRoot,
            ...(vcsRoot ? { vcsRoot } : {}),
            label,
            sessionIds: [cleanSessionId],
            taskIds: [],
            createdAt: now,
            updatedAt: now,
          }
      const projects = existing
        ? file.projects.map(item => (item.projectId === projectId ? nextEntry : item))
        : [...file.projects, nextEntry].sort((a, b) => a.projectId.localeCompare(b.projectId))
      await this.writeUnlocked({ schema: PROJECT_INDEX_SCHEMA, updatedAt: now, projects })
      return nextEntry
    })
  }

  async attachTask(workspaceDir: string, taskId: string, sessionId?: string, now = Date.now()): Promise<ProjectIndexEntry> {
    const cleanTaskId = taskId.trim()
    if (!cleanTaskId) throw new Error('taskId is required')
    const canonicalRoot = await canonicalizeDirectory(workspaceDir)
    const vcsRoot = await findVcsRoot(canonicalRoot)
    const projectId = computeProjectId(canonicalRoot)
    const label = (path.basename(canonicalRoot) || projectId).slice(0, 120)

    return this.withLock('project-index-attach-task', async () => {
      const file = await this.readUnlocked()
      const existing = file.projects.find(item => item.projectId === projectId)
      const nextEntry: ProjectIndexEntry = existing
        ? {
            ...existing,
            canonicalRoot,
            ...(vcsRoot ? { vcsRoot } : {}),
            sessionIds: sessionId?.trim() ? uniqueSorted([...existing.sessionIds, sessionId.trim()]) : existing.sessionIds,
            taskIds: uniqueSorted([...existing.taskIds, cleanTaskId]),
            updatedAt: now,
          }
        : {
            projectId,
            canonicalRoot,
            ...(vcsRoot ? { vcsRoot } : {}),
            label,
            sessionIds: sessionId?.trim() ? [sessionId.trim()] : [],
            taskIds: [cleanTaskId],
            createdAt: now,
            updatedAt: now,
          }
      const projects = existing
        ? file.projects.map(item => (item.projectId === projectId ? nextEntry : item))
        : [...file.projects, nextEntry].sort((a, b) => a.projectId.localeCompare(b.projectId))
      await this.writeUnlocked({ schema: PROJECT_INDEX_SCHEMA, updatedAt: now, projects })
      return nextEntry
    })
  }

  /**
   * Scan legacy flat `sessions/<id>.jsonl` files and index their `cwd` metadata
   * into `projects/index.json` without modifying or moving any session files.
   */
  async indexLegacyFlatSessions(now = Date.now()): Promise<{ indexedSessions: number; projects: number }> {
    const entries = await fs.readdir(this.paths.sessionsDir).catch(() => [] as string[])
    const sessionFiles = (entries as string[]).filter((name: string) => name.endsWith('.jsonl')).sort()
    const discovered: Array<{ sessionId: string; cwd: string }> = []

    for (const file of sessionFiles) {
      const fullPath = path.join(this.paths.sessionsDir, file)
      const raw = await fs.readFile(fullPath, 'utf8').catch(() => '')
      const firstLine = raw.split('\n', 1)[0]?.trim()
      if (!firstLine) continue
      try {
        const meta = JSON.parse(firstLine) as { id?: unknown; cwd?: unknown }
        if (typeof meta.cwd === 'string' && meta.cwd.trim()) {
          const sessionId = typeof meta.id === 'string' && meta.id.trim()
            ? meta.id.trim()
            : file.replace(/\.jsonl$/, '')
          discovered.push({ sessionId, cwd: meta.cwd.trim() })
        }
      } catch {
        // skip unreadable legacy header lines
      }
    }

    for (const item of discovered) {
      await this.attachSession(item.cwd, item.sessionId, now)
    }
    const projects = await this.listProjects()
    return { indexedSessions: discovered.length, projects: projects.length }
  }
}
