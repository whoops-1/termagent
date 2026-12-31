import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import { resolveRuntimeStateRoot } from '../runtime/state-root.js'
import os from 'node:os'
import path from 'node:path'
import { processGroupAlive, terminateProcessGroup } from '../util/child-process.js'
import { acquireProcessLock, releaseProcessLock } from '../util/process-lock.js'

const JOURNAL_VERSION = 1
const MAX_JOURNAL_BYTES = 256 * 1024
const HOST = os.hostname()

export interface LspProcessStarted {
  id: string
  pid: number
  cwd: string
  startedAt: number
}

interface LinuxProcessIdentity {
  processStartId: string
  processGroupId: number
  sessionId: number
  cwd: string
}

interface JournalOwner {
  host: string
  pid: number
  processStartId: string | null
}

interface JournalServer {
  id: string
  pid: number
  processGroupId?: number
  processStartId: string | null
  cwd: string
  startedAt: number
}

interface RuntimeJournal {
  version: 1
  runtimeId: string
  workspaceRoot: string
  owner: JournalOwner
  createdAt: number
  updatedAt: number
  servers: JournalServer[]
}

export interface LspProcessRecovery {
  onProcessStarted(record: LspProcessStarted): Promise<void>
  onProcessStopped(record: LspProcessStarted): Promise<void>
  close(): Promise<void>
  snapshot(): { trackedProcesses: number; recoveredProcessGroups: number; skippedProcessGroups: number }
}

export interface LspProcessRecoveryOptions {
  homeDirectory?: string
  recoveryWaitMs?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

function validPid(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0 && Number(value) <= 0x7fffffff
}

async function readLinuxProcessIdentity(pid: number): Promise<LinuxProcessIdentity | undefined> {
  if (process.platform !== 'linux') return undefined
  try {
    const [boot, stat, cwd] = await Promise.all([
      fs.readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
      fs.readFile(`/proc/${pid}/stat`, 'utf8'),
      fs.realpath(`/proc/${pid}/cwd`),
    ])
    const close = stat.lastIndexOf(')')
    if (close < 0) return undefined
    const fields = stat.slice(close + 1).trim().split(/\s+/)
    const processGroupId = Number(fields[2])
    const sessionId = Number(fields[3])
    const startTicks = fields[19]
    const bootId = boot.trim()
    if (!/^[0-9a-f-]{36}$/i.test(bootId) || !/^\d+$/.test(startTicks || '') || !validPid(processGroupId) || !validPid(sessionId)) return undefined
    return {
      processStartId: `linux:${bootId}:${startTicks}`,
      processGroupId,
      sessionId,
      cwd,
    }
  } catch {
    return undefined
  }
}

async function ownerAlive(owner: JournalOwner): Promise<boolean> {
  if (owner.host !== HOST) return true
  try {
    process.kill(owner.pid, 0)
  } catch (error) {
    if (isRecord(error) && error.code === 'ESRCH') return false
    return true
  }
  if (process.platform !== 'linux' || owner.processStartId === null) return true
  const current = await readLinuxProcessIdentity(owner.pid)
  if (!current) return true
  return current.processStartId === owner.processStartId
}

async function ensurePrivateDirectory(directory: string, homeRoot: string): Promise<string> {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  const stat = await fs.lstat(directory)
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`LSP recovery state path must be a regular directory: ${directory}`)
  const canonical = await fs.realpath(directory)
  if (!inside(homeRoot, canonical)) throw new Error(`LSP recovery state path escaped the user home: ${directory}`)
  if (process.platform !== 'win32') await fs.chmod(canonical, 0o700)
  return canonical
}

async function writeJournal(filePath: string, journal: RuntimeJournal): Promise<void> {
  const directory = path.dirname(filePath)
  const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`
  const handle = await fs.open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(journal, null, 2)}\n`, 'utf8')
    await handle.sync()
  } catch (error) {
    await handle.close().catch(() => undefined)
    await fs.rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
  await handle.close()
  try {
    await fs.rename(temporary, filePath)
    if (process.platform !== 'win32') await fs.chmod(filePath, 0o600)
    try {
      const directoryHandle = await fs.open(directory, 'r')
      try { await directoryHandle.sync() } finally { await directoryHandle.close() }
    } catch {}
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

async function readJournal(filePath: string, workspaceRoot: string): Promise<RuntimeJournal | undefined> {
  let stat
  try { stat = await fs.lstat(filePath) }
  catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return undefined
    throw error
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_JOURNAL_BYTES) return undefined
  try {
    const value: unknown = JSON.parse(await fs.readFile(filePath, 'utf8'))
    if (!isRecord(value) || value.version !== JOURNAL_VERSION || typeof value.runtimeId !== 'string' || !/^[a-f0-9-]{36}$/i.test(value.runtimeId)) return undefined
    if (value.workspaceRoot !== workspaceRoot || !isRecord(value.owner) || !validPid(value.owner.pid) || typeof value.owner.host !== 'string') return undefined
    if (value.owner.processStartId !== null && typeof value.owner.processStartId !== 'string') return undefined
    if (!Array.isArray(value.servers) || value.servers.length > 64) return undefined
    const servers: JournalServer[] = []
    for (const item of value.servers) {
      if (!isRecord(item) || typeof item.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(item.id) || !validPid(item.pid)) return undefined
      if (item.processGroupId !== undefined && !validPid(item.processGroupId)) return undefined
      if (item.processStartId !== null && typeof item.processStartId !== 'string') return undefined
      if (typeof item.cwd !== 'string' || !path.isAbsolute(item.cwd) || !inside(workspaceRoot, path.resolve(item.cwd))) return undefined
      if (!Number.isSafeInteger(item.startedAt) || Number(item.startedAt) <= 0) return undefined
      servers.push({
        id: item.id,
        pid: item.pid,
        ...(item.processGroupId === undefined ? {} : { processGroupId: item.processGroupId as number }),
        processStartId: item.processStartId as string | null,
        cwd: path.resolve(item.cwd),
        startedAt: item.startedAt as number,
      })
    }
    return {
      version: JOURNAL_VERSION,
      runtimeId: value.runtimeId,
      workspaceRoot,
      owner: { host: value.owner.host, pid: value.owner.pid, processStartId: value.owner.processStartId as string | null },
      createdAt: Number(value.createdAt) || 0,
      updatedAt: Number(value.updatedAt) || 0,
      servers,
    }
  } catch {
    return undefined
  }
}

async function recoverStaleJournal(journalPath: string, workspaceRoot: string): Promise<{ recovered: number; skipped: number }> {
  const journal = await readJournal(journalPath, workspaceRoot)
  if (!journal || await ownerAlive(journal.owner)) return { recovered: 0, skipped: 0 }
  if (process.platform !== 'linux') return { recovered: 0, skipped: journal.servers.length }

  const remaining: JournalServer[] = []
  let recovered = 0
  let skipped = 0
  for (const server of journal.servers) {
    if (server.processStartId === null || server.processGroupId !== server.pid) {
      remaining.push(server)
      skipped++
      continue
    }
    const identity = await readLinuxProcessIdentity(server.pid)
    if (!identity || identity.processStartId !== server.processStartId) continue
    // Only kill a detached process group when its leader still has the exact
    // recorded start identity, session, group ID and canonical workspace cwd.
    if (identity.processGroupId !== server.processGroupId || identity.sessionId !== server.processGroupId || identity.cwd !== server.cwd || !inside(workspaceRoot, identity.cwd)) {
      remaining.push(server)
      skipped++
      continue
    }
    const outcome = await terminateProcessGroup(server.processGroupId, { graceMs: 500, pollMs: 25 })
    if (outcome.remaining || processGroupAlive(server.processGroupId)) {
      remaining.push(server)
      skipped++
    } else {
      recovered++
    }
  }

  if (remaining.length) {
    journal.servers = remaining
    journal.updatedAt = Date.now()
    await writeJournal(journalPath, journal)
  } else {
    await fs.rm(journalPath, { force: true })
  }
  return { recovered, skipped }
}

/**
 * Owns the durable, non-live record of LSP child process identities for one
 * TermAgent runtime. It never serializes ChildProcess objects or JSON-RPC state.
 * A new runtime reaps only process groups whose previous owner is dead and whose
 * Linux PID/start/group/session/cwd identity still matches the private journal.
 */
export async function createLspProcessRecovery(workspaceRoot: string, options: LspProcessRecoveryOptions = {}): Promise<LspProcessRecovery> {
  const canonicalRoot = await fs.realpath(path.resolve(workspaceRoot))
  const rootStat = await fs.stat(canonicalRoot)
  if (!rootStat.isDirectory()) throw new Error('LSP recovery workspace root must be a directory')

  let boundaryRoot: string
  let termagentDirectory: string
  if (!options.homeDirectory && process.env.TERMAGENT_STATE_ROOT?.trim()) {
    const stateRoot = resolveRuntimeStateRoot()
    await fs.mkdir(stateRoot, { recursive: true, mode: 0o700 })
    termagentDirectory = await fs.realpath(stateRoot)
    boundaryRoot = termagentDirectory
  } else {
    const home = path.resolve(options.homeDirectory || process.env.HOME || os.homedir())
    boundaryRoot = await fs.realpath(home)
    termagentDirectory = await ensurePrivateDirectory(path.join(boundaryRoot, '.termagent'), boundaryRoot)
  }
  const stateDirectory = await ensurePrivateDirectory(path.join(termagentDirectory, 'lsp-state'), boundaryRoot)
  const workspaceKey = crypto.createHash('sha256').update(canonicalRoot).digest('hex')
  const workspaceDirectory = await ensurePrivateDirectory(path.join(stateDirectory, workspaceKey), boundaryRoot)
  const recoveryLock = await acquireProcessLock(path.join(workspaceDirectory, 'recovery.lock'), {
    waitMs: options.recoveryWaitMs ?? 10_000,
    operation: 'LSP process recovery',
  })

  let recoveredProcessGroups = 0
  let skippedProcessGroups = 0
  const runtimeId = crypto.randomUUID()
  const journalPath = path.join(workspaceDirectory, `runtime-${runtimeId}.json`)
  const ownerIdentity = await readLinuxProcessIdentity(process.pid)
  const journal: RuntimeJournal = {
    version: JOURNAL_VERSION,
    runtimeId,
    workspaceRoot: canonicalRoot,
    owner: { host: HOST, pid: process.pid, processStartId: ownerIdentity?.processStartId ?? null },
    createdAt: Date.now(),
    updatedAt: Date.now(),
    servers: [],
  }
  let queue = Promise.resolve()
  let closed = false

  try {
    const names = await fs.readdir(workspaceDirectory)
    for (const name of names) {
      if (!/^runtime-[a-f0-9-]{36}\.json$/i.test(name)) continue
      const previousPath = path.join(workspaceDirectory, name)
      const result = await recoverStaleJournal(previousPath, canonicalRoot)
      recoveredProcessGroups += result.recovered
      skippedProcessGroups += result.skipped
    }
    await writeJournal(journalPath, journal)
  } finally {
    await releaseProcessLock(recoveryLock)
  }

  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const pending = queue.then(operation, operation)
    queue = pending.then(() => undefined, () => undefined)
    return pending
  }

  async function persist(): Promise<void> {
    journal.updatedAt = Date.now()
    if (journal.servers.length === 0 && closed) {
      await fs.rm(journalPath, { force: true })
      return
    }
    await writeJournal(journalPath, journal)
  }

  return {
    onProcessStarted: record => serialize(async () => {
      if (closed) throw new Error('LSP process recovery registry is closed')
      if (!validPid(record.pid) || !path.isAbsolute(record.cwd) || !inside(canonicalRoot, path.resolve(record.cwd))) {
        throw new Error(`Invalid LSP process identity for '${record.id}'`)
      }
      let processStartId: string | null = null
      let processGroupId: number | undefined
      if (process.platform === 'linux') {
        const identity = await readLinuxProcessIdentity(record.pid)
        if (!identity || identity.processGroupId !== record.pid || identity.sessionId !== record.pid || identity.cwd !== path.resolve(record.cwd)) {
          throw new Error(`LSP server '${record.id}' did not start in its expected isolated process group and workspace`)
        }
        processStartId = identity.processStartId
        processGroupId = identity.processGroupId
      }
      journal.servers = journal.servers.filter(item => item.id !== record.id || item.pid !== record.pid)
      journal.servers.push({
        id: record.id,
        pid: record.pid,
        ...(processGroupId === undefined ? {} : { processGroupId }),
        processStartId,
        cwd: path.resolve(record.cwd),
        startedAt: record.startedAt,
      })
      await persist()
    }),
    onProcessStopped: record => serialize(async () => {
      journal.servers = journal.servers.filter(item => item.id !== record.id || item.pid !== record.pid)
      await persist()
    }),
    close: () => serialize(async () => {
      if (closed) return
      closed = true
      await persist()
    }),
    snapshot: () => ({
      trackedProcesses: journal.servers.length,
      recoveredProcessGroups,
      skippedProcessGroups,
    }),
  }
}
