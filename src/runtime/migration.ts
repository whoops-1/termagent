import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { acquireProcessLock, releaseProcessLock } from '../util/process-lock.js'
import { createRuntimePaths, isPathInside, type RuntimePaths } from './state-root.js'

export const MIGRATION_MANIFEST_SCHEMA = 'termagent-migration-v1' as const

export type MigrationStatus = 'planned' | 'in_progress' | 'verified' | 'completed' | 'rolled_back'

export interface MigrationFileEntry {
  readonly source: string
  readonly destination: string
  readonly sha256: string
  readonly bytes: number
  readonly state: 'pending' | 'copied' | 'verified' | 'source_removed' | 'rolled_back'
}

export interface MigrationManifest {
  readonly schema: typeof MIGRATION_MANIFEST_SCHEMA
  readonly id: string
  readonly kind: 'group-tasks-by-session' | 'group-traces-by-session' | 'custom'
  readonly status: MigrationStatus
  readonly createdAt: number
  readonly updatedAt: number
  readonly entries: readonly MigrationFileEntry[]
}

export interface MigrationAuditResult {
  readonly ok: boolean
  readonly verifiedCount: number
  readonly mismatches: readonly string[]
}

async function sha256File(filePath: string): Promise<{ sha256: string; bytes: number }> {
  const buf = await fs.readFile(filePath)
  return {
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    bytes: buf.byteLength,
  }
}

async function writeAtomicJson(targetPath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(targetPath), { recursive: true, mode: 0o700 })
  const tmp = `${targetPath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  await fs.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
  await fs.rename(tmp, targetPath)
}

function assertNotSnapshotPath(paths: RuntimePaths, targetPath: string): void {
  if (isPathInside(paths.snapshotsDir, targetPath)) {
    throw new Error('Refusing to migrate inside opaque snapshots/ Git repositories.')
  }
}

/**
 * Versioned, dry-run, manifest-verified, resumable, and rollback-compatible
 * runtime-state migration manager.
 *
 * Guarantees:
 * - Never touches opaque `snapshots/<sessionId>/` Git internals.
 * - Never deletes any source file until every destination file passes SHA-256 verification.
 * - Persists manifest state after each transition so interrupted migrations resume cleanly.
 */
export class RuntimeMigrationManager {
  readonly paths: RuntimePaths
  readonly lockFile: string

  constructor(pathsOrRoot?: RuntimePaths | string) {
    this.paths = typeof pathsOrRoot === 'string'
      ? createRuntimePaths({ stateRoot: pathsOrRoot })
      : (pathsOrRoot ?? createRuntimePaths())
    this.lockFile = path.join(this.paths.migrationsDir, 'migration.lock')
  }

  private manifestPath(migrationId: string): string {
    if (!/^mig_[a-zA-Z0-9_-]{4,64}$/.test(migrationId)) {
      throw new Error(`Invalid migration ID: ${JSON.stringify(migrationId)}`)
    }
    return path.join(this.paths.migrationsDir, `${migrationId}.json`)
  }

  private async withLock<T>(operation: string, fn: () => Promise<T>): Promise<T> {
    await fs.mkdir(this.paths.migrationsDir, { recursive: true, mode: 0o700 })
    const lease = await acquireProcessLock(this.lockFile, { operation, waitMs: 15_000 })
    try {
      return await fn()
    } finally {
      await releaseProcessLock(lease)
    }
  }

  async readManifest(migrationId: string): Promise<MigrationManifest> {
    const raw = await fs.readFile(this.manifestPath(migrationId), 'utf8')
    const parsed = JSON.parse(raw) as MigrationManifest
    if (parsed?.schema !== MIGRATION_MANIFEST_SCHEMA || !Array.isArray(parsed.entries)) {
      throw new Error(`Corrupt migration manifest: ${migrationId}`)
    }
    return parsed
  }

  /**
   * Build a dry-run manifest to group flat `tasks/<taskId>.*` files into
   * `tasks/by-session/<sessionId>/<taskId>.*` without mutating any files.
   */
  async planGroupTasksBySession(options: { now?: number } = {}): Promise<MigrationManifest> {
    const now = options.now ?? Date.now()
    const entries: MigrationFileEntry[] = []
    const files = (await fs.readdir(this.paths.tasksDir).catch(() => [] as string[])).sort()
    const taskSessionMap = new Map<string, string>()

    for (const name of files) {
      if (!name.endsWith('.json')) continue
      const full = path.join(this.paths.tasksDir, name)
      try {
        const parsed = JSON.parse(await fs.readFile(full, 'utf8')) as { id?: unknown; sessionId?: unknown }
        if (typeof parsed.sessionId === 'string' && parsed.sessionId.trim()) {
          const taskId = typeof parsed.id === 'string' && parsed.id.trim()
            ? parsed.id.trim()
            : name.replace(/\.json$/, '')
          taskSessionMap.set(taskId, parsed.sessionId.trim())
        }
      } catch {
        // skip unreadable task files
      }
    }

    for (const name of files) {
      const full = path.join(this.paths.tasksDir, name)
      const stat = await fs.lstat(full).catch(() => undefined)
      if (!stat || stat.isDirectory()) continue
      const baseId = name.replace(/\.(?:events\.jsonl|json|jsonl|lock)$/i, '')
      const sessionId = taskSessionMap.get(baseId)
      if (!sessionId) continue
      const destination = path.join(this.paths.sessionTasksDir(sessionId), name)
      assertNotSnapshotPath(this.paths, full)
      assertNotSnapshotPath(this.paths, destination)
      const { sha256, bytes } = await sha256File(full)
      entries.push({ source: full, destination, sha256, bytes, state: 'pending' })
    }

    const id = `mig_${now}_${crypto.randomBytes(4).toString('hex')}`
    const manifest: MigrationManifest = {
      schema: MIGRATION_MANIFEST_SCHEMA,
      id,
      kind: 'group-tasks-by-session',
      status: 'planned',
      createdAt: now,
      updatedAt: now,
      entries,
    }
    await this.withLock('migration-plan', async () => {
      await writeAtomicJson(this.manifestPath(id), manifest)
    })
    return manifest
  }

  /**
   * Execute or resume a planned migration manifest.
   * Copies every pending entry, verifies SHA-256 on every destination, and only
   * removes source files if `removeSourceAfterVerify: true` AND every destination
   * passes verification.
   */
  async executeMigration(
    migrationId: string,
    options: { removeSourceAfterVerify?: boolean; now?: number } = {},
  ): Promise<MigrationManifest> {
    return this.withLock('migration-execute', async () => {
      let manifest = await this.readManifest(migrationId)
      if (manifest.status === 'completed') return manifest

      const now = options.now ?? Date.now()
      const mutable = manifest.entries.map(item => ({ ...item }))

      manifest = { ...manifest, status: 'in_progress', updatedAt: now, entries: mutable }
      await writeAtomicJson(this.manifestPath(migrationId), manifest)

      // Phase 1: Copy pending entries (resumable: skips already copied/verified entries)
      for (const entry of mutable) {
        assertNotSnapshotPath(this.paths, entry.source)
        assertNotSnapshotPath(this.paths, entry.destination)
        if (entry.state === 'verified' || entry.state === 'source_removed') continue
        const destExists = await fs.access(entry.destination).then(() => true, () => false)
        if (!destExists) {
          await fs.mkdir(path.dirname(entry.destination), { recursive: true, mode: 0o700 })
          await fs.copyFile(entry.source, entry.destination)
          await fs.chmod(entry.destination, 0o600).catch(() => {})
        }
        entry.state = 'copied'
      }

      // Phase 2: Verify SHA-256 on EVERY destination before any source removal
      for (const entry of mutable) {
        if (entry.state === 'source_removed') continue
        const check = await sha256File(entry.destination)
        if (check.sha256 !== entry.sha256) {
          throw new Error(`Migration verification failed for ${entry.destination}: expected ${entry.sha256}, got ${check.sha256}`)
        }
        entry.state = 'verified'
      }

      manifest = { ...manifest, status: 'verified', updatedAt: Date.now(), entries: mutable }
      await writeAtomicJson(this.manifestPath(migrationId), manifest)

      // Phase 3: Optionally remove sources ONLY after full destination verification
      if (options.removeSourceAfterVerify) {
        for (const entry of mutable) {
          if (entry.state === 'source_removed') continue
          await fs.rm(entry.source, { force: true })
          entry.state = 'source_removed'
        }
        manifest = { ...manifest, status: 'completed', updatedAt: Date.now(), entries: mutable }
        await writeAtomicJson(this.manifestPath(migrationId), manifest)
      }

      return manifest
    })
  }

  /** Post-migration audit: verify every destination file matches its manifest SHA-256. */
  async auditMigration(migrationId: string): Promise<MigrationAuditResult> {
    const manifest = await this.readManifest(migrationId)
    const mismatches: string[] = []
    let verifiedCount = 0
    for (const entry of manifest.entries) {
      try {
        const check = await sha256File(entry.destination)
        if (check.sha256 !== entry.sha256) {
          mismatches.push(`${entry.destination}: hash mismatch`)
        } else {
          verifiedCount++
        }
      } catch {
        mismatches.push(`${entry.destination}: missing`)
      }
    }
    return Object.freeze({ ok: mismatches.length === 0, verifiedCount, mismatches: Object.freeze(mismatches) })
  }

  /** Roll back a verified or completed migration back to its original source paths. */
  async rollbackMigration(migrationId: string): Promise<MigrationManifest> {
    return this.withLock('migration-rollback', async () => {
      const manifest = await this.readManifest(migrationId)
      const mutable = manifest.entries.map(item => ({ ...item }))

      for (const entry of mutable) {
        const sourceExists = await fs.access(entry.source).then(() => true, () => false)
        const destExists = await fs.access(entry.destination).then(() => true, () => false)
        if (!sourceExists && destExists) {
          await fs.mkdir(path.dirname(entry.source), { recursive: true, mode: 0o700 })
          await fs.copyFile(entry.destination, entry.source)
          await fs.chmod(entry.source, 0o600).catch(() => {})
        }
        const check = await sha256File(entry.source)
        if (check.sha256 !== entry.sha256) {
          throw new Error(`Rollback verification failed for ${entry.source}: hash mismatch`)
        }
        if (destExists) {
          await fs.rm(entry.destination, { force: true })
        }
        entry.state = 'rolled_back'
      }

      const rolledBack: MigrationManifest = {
        ...manifest,
        status: 'rolled_back',
        updatedAt: Date.now(),
        entries: mutable,
      }
      await writeAtomicJson(this.manifestPath(migrationId), rolledBack)
      return rolledBack
    })
  }
}
