import crypto from 'node:crypto'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { promisify } from 'node:util'
import { createRuntimePaths, isPathInside, type RuntimePathOptions } from './state-root.js'

const execFileAsync = promisify(execFile)

const SAFE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const SLUG_ADJECTIVES = ['amber', 'brisk', 'calm', 'clear', 'crisp', 'fair', 'keen', 'kind', 'neat', 'quick', 'sharp', 'swift']
const SLUG_NOUNS = ['brook', 'cedar', 'cloud', 'delta', 'field', 'grove', 'haven', 'ledge', 'marsh', 'ridge', 'river', 'stone']
const MAX_COLLISION_SUFFIX = 10

export interface WorktreeEntry {
  directory: string
  branch?: string
  head?: string
  type: 'root' | 'worktree'
  managed: boolean
  strategy: 'git'
  createdAt?: number
}

interface StoredWorktreeRecord {
  directory: string
  branch?: string
  createdAt: number
}

interface WorktreeManifest {
  projectRoot: string
  records: StoredWorktreeRecord[]
}

export interface CreateWorktreeInput {
  name?: string
  branch?: string
  from?: string
}

export interface RemoveWorktreeInput {
  target: string
  force?: boolean
}

export function generateWorktreeSlug(): string {
  const adj = SLUG_ADJECTIVES[crypto.randomInt(SLUG_ADJECTIVES.length)]!
  const noun = SLUG_NOUNS[crypto.randomInt(SLUG_NOUNS.length)]!
  const tag = crypto.randomBytes(2).toString('hex')
  return `${adj}-${noun}-${tag}`
}

function assertSafeWorktreeName(name: string): string {
  const trimmed = String(name || '').trim()
  if (!trimmed || trimmed.includes('..') || !SAFE_NAME_RE.test(trimmed)) {
    throw new Error(`Invalid worktree name: ${JSON.stringify(name)} (use letters, digits, ., _, -)`)
  }
  return trimmed
}

function assertSafeGitRef(ref: string, label: string): string {
  const trimmed = String(ref || '').trim()
  if (!trimmed || trimmed.startsWith('-') || /[\s\0~^:?*[\\]|\.\.|@\{/.test(trimmed)) {
    throw new Error(`Invalid ${label}: ${JSON.stringify(ref)}`)
  }
  return trimmed
}

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], { cwd, maxBuffer: 4 * 1024 * 1024 })
  return stdout
}

async function canonicalDir(dir: string): Promise<string> {
  const resolved = await fs.realpath(dir)
  const stat = await fs.stat(resolved)
  if (!stat.isDirectory()) throw new Error(`Worktree directory is unavailable: ${dir}`)
  return resolved
}

function parsePorcelainWorktrees(output: string): Array<{ directory: string; head?: string; branch?: string }> {
  const entries: Array<{ directory: string; head?: string; branch?: string }> = []
  let current: { directory?: string; head?: string; branch?: string } = {}
  const flush = () => {
    if (current.directory) {
      entries.push({
        directory: current.directory,
        ...(current.head ? { head: current.head } : {}),
        ...(current.branch ? { branch: current.branch } : {}),
      })
    }
    current = {}
  }
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) {
      flush()
      continue
    }
    if (line.startsWith('worktree ')) {
      flush()
      current.directory = line.slice('worktree '.length)
    } else if (line.startsWith('HEAD ')) {
      current.head = line.slice('HEAD '.length)
    } else if (line.startsWith('branch ')) {
      const ref = line.slice('branch '.length)
      current.branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref
    }
  }
  flush()
  return entries
}

export class WorktreeManager {
  readonly baseRoot: string
  constructor(options: RuntimePathOptions & { baseRoot?: string } = {}) {
    const paths = createRuntimePaths(options)
    this.baseRoot = path.resolve(options.baseRoot || paths.worktreesDir)
  }

  private projectId(projectRoot: string): string {
    return crypto.createHash('sha256').update(projectRoot).digest('hex').slice(0, 12)
  }

  private manifestPath(projectRoot: string): string {
    return path.join(this.baseRoot, `${this.projectId(projectRoot)}.json`)
  }

  private projectWorktreeDir(projectRoot: string): string {
    return path.join(this.baseRoot, this.projectId(projectRoot))
  }

  async discoverRoot(projectCwd: string): Promise<string> {
    const raw = (await runGit(projectCwd, ['rev-parse', '--show-toplevel'])).trim()
    if (!raw) throw new Error(`Not a git repository: ${projectCwd}`)
    return await canonicalDir(raw)
  }

  private async readManifest(projectRoot: string): Promise<WorktreeManifest> {
    try {
      const data = JSON.parse(await fs.readFile(this.manifestPath(projectRoot), 'utf8')) as Partial<WorktreeManifest>
      const records = Array.isArray(data?.records)
        ? data.records.filter(
            (r): r is StoredWorktreeRecord =>
              Boolean(r) && typeof r.directory === 'string' && typeof r.createdAt === 'number',
          )
        : []
      return { projectRoot, records }
    } catch {
      return { projectRoot, records: [] }
    }
  }

  private async writeManifest(projectRoot: string, records: StoredWorktreeRecord[]): Promise<void> {
    await fs.mkdir(this.baseRoot, { recursive: true, mode: 0o700 })
    const file = this.manifestPath(projectRoot)
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`
    const payload: WorktreeManifest = { projectRoot, records }
    await fs.writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await fs.rename(temp, file)
  }

  async list(projectCwd: string): Promise<{ projectRoot: string; entries: WorktreeEntry[] }> {
    const projectRoot = await this.discoverRoot(projectCwd)
    const porcelain = await runGit(projectRoot, ['worktree', 'list', '--porcelain'])
    const rawEntries = parsePorcelainWorktrees(porcelain)
    const manifest = await this.readManifest(projectRoot)
    const byDir = new Map(manifest.records.map(r => [path.resolve(r.directory), r]))

    const entries: WorktreeEntry[] = []
    for (let index = 0; index < rawEntries.length; index++) {
      const raw = rawEntries[index]!
      let dir: string
      try { dir = await canonicalDir(raw.directory) } catch { continue }
      const record = byDir.get(dir)
      const isRoot = index === 0 || dir === projectRoot
      entries.push({
        directory: dir,
        ...(raw.branch ? { branch: raw.branch } : {}),
        ...(raw.head ? { head: raw.head } : {}),
        type: isRoot ? 'root' : 'worktree',
        managed: Boolean(record),
        strategy: 'git',
        ...(record ? { createdAt: record.createdAt } : {}),
      })
    }
    return { projectRoot, entries }
  }

  async create(projectCwd: string, input: CreateWorktreeInput = {}): Promise<WorktreeEntry> {
    const projectRoot = await this.discoverRoot(projectCwd)
    const container = this.projectWorktreeDir(projectRoot)
    await fs.mkdir(container, { recursive: true, mode: 0o700 })

    const baseName = input.name ? assertSafeWorktreeName(input.name) : generateWorktreeSlug()
    let targetDir = path.join(container, baseName)
    let suffix = 1
    while (true) {
      const exists = await fs.access(targetDir).then(() => true, () => false)
      if (!exists) break
      suffix++
      if (suffix > MAX_COLLISION_SUFFIX) throw new Error(`Destination already exists for worktree name: ${baseName}`)
      targetDir = path.join(container, `${baseName}-${suffix}`)
    }
    if (!isPathInside(container, targetDir)) {
      throw new Error(`Worktree destination escapes managed directory: ${targetDir}`)
    }

    const args = ['worktree', 'add']
    const startRef = input.from ? assertSafeGitRef(input.from, 'base ref') : undefined
    let branchName: string | undefined
    if (input.branch) {
      branchName = assertSafeGitRef(input.branch, 'branch name')
      const existsLocally = await runGit(projectRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`])
        .then(() => true, () => false)
      if (existsLocally) {
        args.push(targetDir, branchName)
      } else {
        args.push('-b', branchName, targetDir, ...(startRef ? [startRef] : []))
      }
    } else if (startRef) {
      args.push('--detach', targetDir, startRef)
    } else {
      args.push(targetDir)
    }

    await runGit(projectRoot, args)
    const canonical = await canonicalDir(targetDir)
    const createdAt = Date.now()
    const manifest = await this.readManifest(projectRoot)
    const nextRecords = [
      ...manifest.records.filter(r => path.resolve(r.directory) !== canonical),
      { directory: canonical, ...(branchName ? { branch: branchName } : {}), createdAt },
    ]
    await this.writeManifest(projectRoot, nextRecords)

    return {
      directory: canonical,
      ...(branchName ? { branch: branchName } : {}),
      type: 'worktree',
      managed: true,
      strategy: 'git',
      createdAt,
    }
  }

  async remove(projectCwd: string, input: RemoveWorktreeInput): Promise<{ directory: string; removed: boolean }> {
    const projectRoot = await this.discoverRoot(projectCwd)
    const { entries } = await this.list(projectRoot)
    const needle = String(input.target || '').trim()
    if (!needle) throw new Error('Worktree name or directory is required')

    const resolvedNeedle = path.isAbsolute(needle) ? path.resolve(needle) : path.resolve(projectCwd, needle)
    const match = entries.find(
      entry =>
        entry.directory === resolvedNeedle ||
        path.basename(entry.directory) === needle ||
        (entry.branch && entry.branch === needle),
    )
    if (!match) throw new Error(`Worktree not found: ${needle}`)
    if (match.type === 'root' || match.directory === projectRoot) {
      throw new Error('Refusing to remove the root repository worktree')
    }

    const args = ['worktree', 'remove', ...(input.force ? ['--force'] : []), match.directory]
    await runGit(projectRoot, args)
    await runGit(projectRoot, ['worktree', 'prune']).catch(() => '')

    const manifest = await this.readManifest(projectRoot)
    const nextRecords = manifest.records.filter(r => path.resolve(r.directory) !== match.directory)
    await this.writeManifest(projectRoot, nextRecords)
    return { directory: match.directory, removed: true }
  }

  async prune(projectCwd: string): Promise<{ projectRoot: string; pruned: number; entries: WorktreeEntry[] }> {
    const projectRoot = await this.discoverRoot(projectCwd)
    await runGit(projectRoot, ['worktree', 'prune'])
    const { entries } = await this.list(projectRoot)
    const liveDirs = new Set(entries.map(e => e.directory))
    const manifest = await this.readManifest(projectRoot)
    const kept = manifest.records.filter(r => liveDirs.has(path.resolve(r.directory)))
    const pruned = manifest.records.length - kept.length
    if (pruned > 0) await this.writeManifest(projectRoot, kept)
    return { projectRoot, pruned, entries }
  }
}
