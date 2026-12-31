import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'

/**
 * Cross-process lock for mutable runtime files.
 *
 * The lock is published as a fully initialized directory. Ownership includes
 * host, PID, random token and (where available) process-start identity so PID
 * reuse cannot make a stale owner appear live. Legacy PID/token lock files are
 * still understood during rolling upgrades.
 */
export type ProcessLockOwner = {
  version: 2
  host: string
  pid: number
  token: string
  started: number
  processStartId: string | null
}

type LegacyOwner = { pid: number; token: string; started?: number }
type ReadOwner = { owner?: ProcessLockOwner | LegacyOwner; stat?: Awaited<ReturnType<typeof fs.lstat>>; exists: boolean }
export type ProcessLockLease = { lockPath: string; owner: ProcessLockOwner; pendingPath: string; acquiredAt: number; waitedMs: number; retries: number; staleReclaims: number; lastOwnerPid?: number; lastOwnerProcessIdentityRef?: string }

export type ProcessLockOptions = {
  waitMs?: number
  invalidGraceMs?: number
  retryMinMs?: number
  retryMaxMs?: number
  operation?: string
}

const HOST = os.hostname()
let cachedStartId: string | null | undefined

async function processStartId(pid: number): Promise<string | null> {
  if (process.platform !== 'linux') return null
  try {
    const [boot, stat] = await Promise.all([
      fs.readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
      fs.readFile(`/proc/${pid}/stat`, 'utf8'),
    ])
    const close = stat.lastIndexOf(')')
    if (close < 0) return null
    const fields = stat.slice(close + 1).trim().split(/\s+/)
    const ticks = fields[19]
    const bootId = boot.trim()
    if (!/^[0-9a-f-]{36}$/i.test(bootId) || !/^\d+$/.test(ticks || '')) return null
    return `linux:${bootId}:${ticks}`
  } catch {
    return null
  }
}

async function currentStartId(): Promise<string | null> {
  if (cachedStartId !== undefined) return cachedStartId
  cachedStartId = await processStartId(process.pid)
  return cachedStartId
}

function sameOwner(a: ProcessLockOwner | LegacyOwner, b: ProcessLockOwner | LegacyOwner): boolean {
  if (a.pid !== b.pid || a.token !== b.token) return false
  if ('version' in a && 'version' in b) return a.host === b.host && a.processStartId === b.processStartId
  return true
}

async function readOwner(lockPath: string): Promise<ReadOwner> {
  let stat: Awaited<ReturnType<typeof fs.lstat>>
  try { stat = await fs.lstat(lockPath) }
  catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return { exists: false }
    throw error
  }
  try {
    const raw = await fs.readFile(stat.isDirectory() ? path.join(lockPath, 'owner.json') : lockPath, 'utf8')
    const value = JSON.parse(raw) as Record<string, unknown>
    if (!Number.isSafeInteger(value.pid) || Number(value.pid) <= 0 || typeof value.token !== 'string' || value.token.length < 8) return { stat, exists: true }
    if (value.version === 2 && typeof value.host === 'string' && value.host.length > 0 && (typeof value.processStartId === 'string' || value.processStartId === null)) {
      return { owner: { version: 2, host: value.host, pid: Number(value.pid), token: value.token, started: Number(value.started) || 0, processStartId: value.processStartId }, stat, exists: true }
    }
    return { owner: { pid: Number(value.pid), token: value.token, started: Number(value.started) || 0 }, stat, exists: true }
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'ENOENT' || code === 'ENOTDIR' || error instanceof SyntaxError) return { stat, exists: true }
    throw error
  }
}

async function ownerAlive(owner: ProcessLockOwner | LegacyOwner): Promise<boolean> {
  const host = 'version' in owner ? owner.host : HOST
  if (host !== HOST) return true
  try { process.kill(owner.pid, 0) }
  catch (error) {
    if ((error as { code?: string }).code === 'ESRCH') return false
    return true
  }
  if ('version' in owner) {
    if (owner.processStartId === null) return true
    const current = await processStartId(owner.pid)
    return current === null || current === owner.processStartId
  }
  // Old locks have no process-start identity. Never infer PID reuse.
  return true
}

function pendingPath(lockPath: string, owner: ProcessLockOwner): string {
  return `${lockPath}.pending.${owner.pid}.${owner.token}`
}

async function prepare(lockPath: string, owner: ProcessLockOwner): Promise<string> {
  const pending = pendingPath(lockPath, owner)
  await fs.mkdir(pending, { mode: 0o700 })
  try {
    await fs.writeFile(path.join(pending, 'owner.json'), `${JSON.stringify(owner)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
  } catch (error) {
    await fs.rm(pending, { recursive: true, force: true })
    throw error
  }
  return pending
}

async function pruneRecoveredLocks(lockPath: string, keep = 16): Promise<void> {
  try {
    const dir = path.dirname(lockPath)
    const base = path.basename(lockPath)
    const prefix = `${base}.recovered`
    const names = (await fs.readdir(dir)).filter((n: string) => n.startsWith(prefix))
    if (names.length <= keep) return
    const items: Array<{ full: string; mtimeMs: number }> = []
    for (const name of names) {
      const full = path.join(dir, name)
      try {
        const st = await fs.lstat(full)
        items.push({ full, mtimeMs: st.mtimeMs })
      } catch {}
    }
    items.sort((a, b) => b.mtimeMs - a.mtimeMs)
    for (const item of items.slice(keep)) {
      await fs.rm(item.full, { recursive: true, force: true }).catch(() => {})
    }
  } catch {}
}

async function reclaim(lockPath: string, current: ReadOwner, invalidGraceMs: number): Promise<boolean> {
  if (!current.exists) return true
  if (current.owner) {
    if (await ownerAlive(current.owner)) return false
    const recovered = `${lockPath}.recovered.${current.owner.pid}.${current.owner.token}`
    try { await fs.rename(lockPath, recovered) }
    catch (error) {
      const code = (error as { code?: string }).code
      if (['ENOENT', 'EEXIST', 'ENOTEMPTY', 'ENOTDIR'].includes(code || '')) return false
      throw error
    }
    const moved = await readOwner(recovered)
    if (!moved.owner || !sameOwner(moved.owner, current.owner)) throw Object.assign(new Error('Process lock ownership changed during stale-owner recovery'), { code: 'ECOMPROMISED' })
    await pruneRecoveredLocks(lockPath)
    return true
  }
  const age = Date.now() - (current.stat?.mtimeMs ?? Date.now())
  if (age < invalidGraceMs || !current.stat) return false
  const recovered = `${lockPath}.recovered-invalid.${current.stat.dev}.${current.stat.ino}.${Math.floor(current.stat.mtimeMs)}`
  try { await fs.rename(lockPath, recovered) }
  catch (error) {
    const code = (error as { code?: string }).code
    if (['ENOENT', 'EEXIST', 'ENOTEMPTY', 'ENOTDIR'].includes(code || '')) return false
    throw error
  }
  const moved = await fs.lstat(recovered)
  if (moved.dev !== current.stat.dev || moved.ino !== current.stat.ino) throw Object.assign(new Error('Process lock changed during invalid-owner recovery'), { code: 'ECOMPROMISED' })
  await pruneRecoveredLocks(lockPath)
  return true
}

export async function acquireProcessLock(lockPath: string, options: ProcessLockOptions = {}): Promise<ProcessLockLease> {
  await fs.mkdir(path.dirname(lockPath), { recursive: true })
  const owner: ProcessLockOwner = { version: 2, host: HOST, pid: process.pid, token: crypto.randomBytes(16).toString('hex'), started: Date.now(), processStartId: await currentStartId() }
  const pending = await prepare(lockPath, owner)
  const startedAt = performance.now()
  const waitMs = Math.max(100, Math.min(120_000, Math.floor(options.waitMs ?? (Number(process.env.TERMAGENT_PROCESS_LOCK_WAIT_MS) || 30_000))))
  const invalidGraceMs = Math.max(1000, options.invalidGraceMs ?? 30_000)
  const retryMinMs = Math.max(1, options.retryMinMs ?? 5)
  const retryMaxMs = Math.max(retryMinMs, options.retryMaxMs ?? 100)
  let delay = retryMinMs
  let retries = 0
  let staleReclaims = 0
  let lastOwnerPid: number | undefined
  let lastOwnerProcessIdentityRef: string | undefined
  try {
    while (true) {
      try {
        await fs.rename(pending, lockPath)
        return { lockPath, owner, pendingPath: pending, acquiredAt: performance.now(), waitedMs: performance.now() - startedAt, retries, staleReclaims, lastOwnerPid, lastOwnerProcessIdentityRef }
      } catch (error) {
        const code = (error as { code?: string }).code
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'ENOTDIR'].includes(code || '')) throw error
      }
      retries++
      const current = await readOwner(lockPath)
      if (current.owner) {
        lastOwnerPid = current.owner.pid
        const identity = 'version' in current.owner ? current.owner.processStartId : null
        lastOwnerProcessIdentityRef = identity ? crypto.createHash('sha256').update(identity).digest('hex').slice(0, 12) : undefined
      }
      if (await reclaim(lockPath, current, invalidGraceMs)) { if (current.exists) staleReclaims++; continue }
      const remaining = waitMs - (performance.now() - startedAt)
      if (remaining <= 0) throw Object.assign(new Error(`Timed out after ${waitMs}ms waiting for ${options.operation || 'process'} lock ${path.basename(lockPath)}`), { code: 'ELOCKED', waitedMs: performance.now() - startedAt, retries, staleReclaims, lastOwnerPid, lastOwnerProcessIdentityRef })
      const jitter = 0.75 + Math.random() * 0.5
      await new Promise(resolve => setTimeout(resolve, Math.min(remaining, Math.max(1, Math.round(delay * jitter)))))
      delay = Math.min(retryMaxMs, delay * 2)
    }
  } catch (error) {
    await fs.rm(pending, { recursive: true, force: true })
    throw error
  }
}

export async function releaseProcessLock(lease: ProcessLockLease): Promise<void> {
  const current = await readOwner(lease.lockPath)
  if (!current.owner || !sameOwner(current.owner, lease.owner)) throw Object.assign(new Error('Process lock ownership changed before release'), { code: 'ECOMPROMISED' })
  try { await fs.rename(lease.lockPath, lease.pendingPath) }
  catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return
    throw error
  }
  const retired = await readOwner(lease.pendingPath)
  if (!retired.owner || !sameOwner(retired.owner, lease.owner)) throw Object.assign(new Error('Process lock ownership changed during release'), { code: 'ECOMPROMISED' })
  await fs.rm(lease.pendingPath, { recursive: true, force: true })
}
