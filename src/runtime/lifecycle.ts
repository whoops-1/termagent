import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createRuntimePaths, type RuntimePaths } from './state-root.js'

const DAY_MS = 24 * 60 * 60 * 1000

export interface RetentionPolicy {
  readonly draftsMaxAgeMs: number
  readonly completedTasksMaxAgeMs: number
  readonly toolOutputMaxAgeMs: number
  readonly repomapCacheMaxAgeMs: number
  readonly providerTracesMaxAgeMs: number
  readonly snapshotsMaxAgeMs: number
}

export const DEFAULT_RETENTION_POLICY: RetentionPolicy = Object.freeze({
  draftsMaxAgeMs: 30 * DAY_MS,
  completedTasksMaxAgeMs: 30 * DAY_MS,
  toolOutputMaxAgeMs: 7 * DAY_MS,
  repomapCacheMaxAgeMs: 14 * DAY_MS,
  providerTracesMaxAgeMs: 7 * DAY_MS,
  snapshotsMaxAgeMs: 30 * DAY_MS,
})

export interface LifecycleItemOutcome {
  readonly domain: string
  readonly path: string
  readonly action: 'keep' | 'protect' | 'remove'
  readonly reason: string
  readonly bytes: number
}

export interface LifecycleReport {
  readonly dryRun: boolean
  readonly evaluatedAt: number
  readonly kept: number
  readonly protectedCount: number
  readonly removed: number
  readonly reclaimedBytes: number
  readonly items: readonly LifecycleItemOutcome[]
}

export interface LifecycleSweepOptions {
  readonly dryRun?: boolean
  readonly now?: number
  readonly policy?: Partial<RetentionPolicy>
  readonly activeSessionIds?: Iterable<string>
  readonly activeTaskIds?: Iterable<string>
  readonly extraProtectedToolOutputIds?: Iterable<string>
}

const TOOL_OUTPUT_REF_RE = /tool-output:\/\/([a-zA-Z0-9._-]{4,128})/g

/**
 * Scan durable session JSONL files to collect:
 * - all existing session IDs (so their recoverable snapshots are never removed)
 * - all referenced `tool-output://<id>` artifacts (so referenced outputs are never GC'd)
 */
async function collectDurableReferences(paths: RuntimePaths): Promise<{
  sessionIds: Set<string>
  referencedToolOutputs: Set<string>
}> {
  const sessionIds = new Set<string>()
  const referencedToolOutputs = new Set<string>()
  const files = await fs.readdir(paths.sessionsDir).catch(() => [] as string[])
  for (const name of files) {
    if (!name.endsWith('.jsonl')) continue
    sessionIds.add(name.replace(/\.jsonl$/, ''))
    const raw = await fs.readFile(path.join(paths.sessionsDir, name), 'utf8').catch(() => '')
    for (const match of raw.matchAll(TOOL_OUTPUT_REF_RE)) {
      if (match[1]) referencedToolOutputs.add(match[1])
    }
  }
  return { sessionIds, referencedToolOutputs }
}

async function entrySizeBytes(targetPath: string): Promise<number> {
  const stat = await fs.lstat(targetPath).catch(() => undefined)
  if (!stat) return 0
  if (!stat.isDirectory()) return stat.size
  // Bounded size estimation without mutating directory contents
  let total = 0
  const stack = [targetPath]
  let visited = 0
  while (stack.length > 0 && visited < 4096) {
    const dir = stack.pop()!
    const children = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const child of children) {
      visited++
      const full = path.join(dir, child.name)
      if (child.isDirectory()) stack.push(full)
      else {
        const s = await fs.lstat(full).catch(() => undefined)
        if (s) total += s.size
      }
    }
  }
  return total
}

/**
 * Run a retention/lifecycle sweep across TermAgent runtime domains.
 *
 * Safety invariants:
 * 1. Never deletes a tool output still referenced by any durable session event.
 * 2. Never deletes an active/live session, live/running task, or recoverable
 *    snapshot belonging to an existing or active session.
 * 3. Treats `snapshots/<sessionId>/` strictly as an opaque Git boundary:
 *    internal Git object-store paths are never reorganized, sharded, or edited.
 */
export async function runRuntimeLifecycleSweep(
  pathsOrRoot: RuntimePaths | string,
  options: LifecycleSweepOptions = {},
): Promise<LifecycleReport> {
  const paths = typeof pathsOrRoot === 'string'
    ? createRuntimePaths({ stateRoot: pathsOrRoot })
    : pathsOrRoot
  const dryRun = options.dryRun !== false
  const now = options.now ?? Date.now()
  const policy: RetentionPolicy = { ...DEFAULT_RETENTION_POLICY, ...options.policy }

  const durableRefs = await collectDurableReferences(paths)
  const protectedSessions = new Set<string>([...durableRefs.sessionIds, ...(options.activeSessionIds ?? [])])
  const protectedTasks = new Set<string>(options.activeTaskIds ?? [])
  const protectedOutputs = new Set<string>([...durableRefs.referencedToolOutputs, ...(options.extraProtectedToolOutputIds ?? [])])

  const items: LifecycleItemOutcome[] = []
  let kept = 0
  let protectedCount = 0
  let removed = 0
  let reclaimedBytes = 0

  const record = async (
    domain: string,
    targetPath: string,
    action: 'keep' | 'protect' | 'remove',
    reason: string,
    isDir = false,
  ) => {
    const bytes = await entrySizeBytes(targetPath)
    items.push({ domain, path: targetPath, action, reason, bytes })
    if (action === 'keep') kept++
    else if (action === 'protect') protectedCount++
    else {
      removed++
      reclaimedBytes += bytes
      if (!dryRun) {
        await fs.rm(targetPath, { recursive: isDir, force: true })
      }
    }
  }

  // 1. Derived repo-map cache files
  for (const name of (await fs.readdir(paths.repomapCacheDir).catch(() => [] as string[])).sort()) {
    const full = path.join(paths.repomapCacheDir, name)
    const stat = await fs.lstat(full).catch(() => undefined)
    if (!stat || stat.isDirectory()) continue
    if (now - stat.mtimeMs > policy.repomapCacheMaxAgeMs) {
      await record('repomapCache', full, 'remove', 'expired derived cache')
    } else {
      await record('repomapCache', full, 'keep', 'within retention window')
    }
  }

  // 2. Sensitive diagnostic provider traces (flat or session-grouped)
  for (const name of (await fs.readdir(paths.providerTracesDir).catch(() => [] as string[])).sort()) {
    const full = path.join(paths.providerTracesDir, name)
    const stat = await fs.lstat(full).catch(() => undefined)
    if (!stat) continue
    if (stat.isDirectory()) continue
    if (now - stat.mtimeMs > policy.providerTracesMaxAgeMs) {
      await record('providerTraces', full, 'remove', 'expired diagnostic trace')
    } else {
      await record('providerTraces', full, 'keep', 'within retention window')
    }
  }

  // 3. Tool-output artifacts (protect referenced IDs unconditionally)
  for (const name of (await fs.readdir(paths.toolOutputDir).catch(() => [] as string[])).sort()) {
    const full = path.join(paths.toolOutputDir, name)
    const stat = await fs.lstat(full).catch(() => undefined)
    if (!stat || stat.isDirectory()) continue
    const artifactId = name.replace(/\.(?:json|log|txt)$/i, '')
    if (protectedOutputs.has(artifactId)) {
      await record('toolOutput', full, 'protect', 'referenced by durable session')
    } else if (now - stat.mtimeMs > policy.toolOutputMaxAgeMs) {
      await record('toolOutput', full, 'remove', 'unreferenced expired tool output')
    } else {
      await record('toolOutput', full, 'keep', 'within retention window')
    }
  }

  // 4. Drafts
  for (const name of (await fs.readdir(paths.draftsDir).catch(() => [] as string[])).sort()) {
    const full = path.join(paths.draftsDir, name)
    const stat = await fs.lstat(full).catch(() => undefined)
    if (!stat || stat.isDirectory()) continue
    const sessionId = name.replace(/\.json$/i, '')
    if (protectedSessions.has(sessionId)) {
      await record('drafts', full, 'protect', 'belongs to active or durable session')
    } else if (now - stat.mtimeMs > policy.draftsMaxAgeMs) {
      await record('drafts', full, 'remove', 'expired orphaned draft')
    } else {
      await record('drafts', full, 'keep', 'within retention window')
    }
  }

  // 5. Tasks (never remove active/running tasks)
  for (const name of (await fs.readdir(paths.tasksDir).catch(() => [] as string[])).sort()) {
    if (name === 'by-session') continue
    const full = path.join(paths.tasksDir, name)
    const stat = await fs.lstat(full).catch(() => undefined)
    if (!stat || stat.isDirectory()) continue
    const taskId = name.replace(/\.(?:json|jsonl|lock)$/i, '')
    if (protectedTasks.has(taskId)) {
      await record('tasks', full, 'protect', 'active task')
      continue
    }
    // Check task JSON status if present
    let isLive = false
    if (name.endsWith('.json')) {
      try {
        const parsed = JSON.parse(await fs.readFile(full, 'utf8')) as { status?: unknown }
        if (parsed.status === 'running' || parsed.status === 'pending' || parsed.status === 'queued') {
          isLive = true
        }
      } catch {
        isLive = true // fail safe: never delete unreadable task state
      }
    }
    if (isLive) {
      await record('tasks', full, 'protect', 'live or unreadable task record')
    } else if (now - stat.mtimeMs > policy.completedTasksMaxAgeMs) {
      await record('tasks', full, 'remove', 'expired completed task record')
    } else {
      await record('tasks', full, 'keep', 'within retention window')
    }
  }

  // 6. Snapshots — strictly opaque Git repo boundary per sessionId
  for (const sessionId of (await fs.readdir(paths.snapshotsDir).catch(() => [] as string[])).sort()) {
    const repoDir = path.join(paths.snapshotsDir, sessionId)
    const stat = await fs.lstat(repoDir).catch(() => undefined)
    if (!stat || !stat.isDirectory()) continue
    if (protectedSessions.has(sessionId)) {
      await record('snapshots', repoDir, 'protect', 'recoverable snapshot for existing/active session', true)
    } else if (now - stat.mtimeMs > policy.snapshotsMaxAgeMs) {
      await record('snapshots', repoDir, 'remove', 'expired orphaned opaque snapshot repository', true)
    } else {
      await record('snapshots', repoDir, 'keep', 'within retention window', true)
    }
  }

  return Object.freeze({
    dryRun,
    evaluatedAt: now,
    kept,
    protectedCount,
    removed,
    reclaimedBytes,
    items: Object.freeze(items),
  })
}
