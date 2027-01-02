import path from 'node:path'
import { promises as fs } from 'node:fs'
import { createRuntimePaths, isPathInside, type RuntimePathOptions } from '../runtime/state-root.js'

const DAY_MS = 24 * 60 * 60 * 1000
const MESSAGE_LIMIT = 4_000
const MESSAGE_HEAD_LIMIT = 1_500
const MESSAGE_TAIL_LIMIT = 2_500
const SESSION_LIMIT = 40_000
const TOTAL_LIMIT = 200_000
const MAX_NOTE_BYTES = 64 * 1024
const MAX_LIST_FILES = 200
const MAX_SEARCH_HITS = 80

export const HOME_MEMORY_MAINTENANCE_METADATA_KEY = 'homeMemoryMaintenance'

export interface HomeMemoryState {
  lastRunAt: number
  lastSessionId?: string
  pendingSessionId?: string
}

export interface HomeMemoryEntry {
  relativePath: string
  category: 'memory' | 'project' | 'docs' | 'scripts'
  size: number
  updatedAt: number
}

export interface HomeMemoryStatus {
  enabled: boolean
  rootDir: string
  skillsDir: string
  counts: {
    memory: number
    projects: number
    docs: number
    scripts: number
    total: number
  }
  state: HomeMemoryState | null
}

export interface HomeMemorySearchHit {
  relativePath: string
  line: number
  text: string
}

export interface TranscriptSessionInput {
  id: string
  title?: string
  cwd: string
  updatedAt: number
  messages: ReadonlyArray<{ role: string; content?: unknown }>
  metadata?: Record<string, unknown>
}

export function isHomeMemoryEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = String(env.TERMAGENT_HOME_MEMORY ?? '').trim().toLowerCase()
  return raw !== '0' && raw !== 'false' && raw !== 'off' && raw !== 'disabled'
}

export function isHomeMemoryMaintenanceSession(metadata: Readonly<Record<string, unknown>> | undefined): boolean {
  return metadata?.[HOME_MEMORY_MAINTENANCE_METADATA_KEY] === true
}

export function truncateMemoryMessage(text: string): string {
  if (text.length <= MESSAGE_LIMIT) return text
  return `${text.slice(0, MESSAGE_HEAD_LIMIT)}\n[cut]\n${text.slice(-MESSAGE_TAIL_LIMIT)}`
}

export function sanitizeProjectSlug(cwdOrName: string): string {
  const base = path.basename(path.resolve(cwdOrName)) || 'project'
  const slug = base.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
  return slug || 'project'
}

function classifyCategory(rel: string): HomeMemoryEntry['category'] {
  if (rel.startsWith('memory/projects/')) return 'project'
  if (rel.startsWith('docs/')) return 'docs'
  if (rel.startsWith('scripts/')) return 'scripts'
  return 'memory'
}

export function formatHomeMemoryReference(rootDir: string, skillsDir: string, projectSlug?: string): string {
  const projectHint = projectSlug
    ? path.join(rootDir, 'memory', 'projects', projectSlug)
    : path.join(rootDir, 'memory', 'projects', '<name>')
  return [
    `Personal home workspace (${rootDir}): persists across projects and sessions. Nothing inside is auto-loaded, so inspect relevant files before asking the user about preferences, past decisions, or recurring workflows.`,
    `- ${path.join(rootDir, 'memory')}: user preferences, decisions, corrections, recurring notes (project-specific notes go in ${projectHint}). Team-wide repo rules belong in AGENTS.md instead.`,
    `- ${path.join(rootDir, 'docs')}: reusable personal docs.`,
    `- ${path.join(rootDir, 'scripts')}: reusable helper scripts.`,
    `- ${skillsDir}: reusable user skills (<name>/SKILL.md).`,
    'Keep files small, well named, and secret-free. Do not store scratch work or credentials here.',
  ].join('\n')
}

export function formatMaintenanceTranscript(session: TranscriptSessionInput): string {
  const lines: string[] = []
  for (const msg of session.messages) {
    const raw = typeof msg.content === 'string' ? msg.content.trim() : ''
    if (!raw) continue
    if (msg.role === 'user') lines.push(`user: ${truncateMemoryMessage(raw)}`)
    else if (msg.role === 'assistant') lines.push(`assistant: ${truncateMemoryMessage(raw)}`)
  }
  if (!lines.some(line => line.startsWith('user: '))) return ''
  const body = lines.join('\n')
  const clipped = body.length > SESSION_LIMIT ? body.slice(-SESSION_LIMIT) : body
  const title = String(session.title || session.id).replaceAll('"', "'")
  const directory = String(session.cwd || '').replaceAll('"', "'")
  return `<conversation title="${title}" directory="${directory}">\n${clipped}\n</conversation>`
}

export function collectMaintenanceTranscripts(
  sessions: readonly TranscriptSessionInput[],
  sinceMs: number,
  excludeSessionId?: string,
): string {
  const recent = sessions
    .filter(s => s.id !== excludeSessionId && !isHomeMemoryMaintenanceSession(s.metadata) && s.updatedAt > sinceMs)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  let total = ''
  for (const session of recent) {
    const section = formatMaintenanceTranscript(session)
    if (!section) continue
    if (total.length + section.length > TOTAL_LIMIT) break
    total += `${section}\n\n`
  }
  return total.trim()
}

export function buildHomeMemoryMaintenancePrompt(rootDir: string, skillsDir: string, transcripts: string): string {
  return [
    'Maintenance pass for your personal home workspace. Nobody is watching; do not ask questions.',
    '',
    `Workspace root: ${rootDir} (memory/, memory/projects/<name>/, docs/, scripts/) and user skills: ${skillsDir}.`,
    'Below are recent conversations since the last run (user and assistant text only, long messages trimmed).',
    '',
    '1. Save durable new preferences, decisions, corrections, and recurring workflows. Put project-only details in memory/projects/<name>/. Skip one-off chatter and anything already saved.',
    '2. Update stale facts and remove wrong or obsolete notes.',
    '3. Keep files compact, merged cleanly, and easy to search. Never store secrets, tokens, or credentials.',
    '4. Update reusable skills in the skills directory when steps or commands changed.',
    '',
    `Work only inside ${rootDir} and ${skillsDir}. Finish with a concise summary of additions, edits, and removals.`,
    '',
    '<conversations>',
    transcripts,
    '</conversations>',
  ].join('\n')
}

export class HomeMemoryStore {
  readonly rootDir: string
  readonly skillsDir: string
  readonly stateFile: string

  constructor(options: RuntimePathOptions & { rootDir?: string; skillsDir?: string } = {}) {
    const paths = createRuntimePaths(options)
    this.rootDir = path.resolve(options.rootDir || paths.userMemoryDir)
    this.skillsDir = path.resolve(options.skillsDir || path.join(paths.stateRoot, 'skills'))
    this.stateFile = path.join(this.rootDir, 'state.json')
  }

  async ensureLayout(): Promise<void> {
    await Promise.all([
      fs.mkdir(path.join(this.rootDir, 'memory', 'projects'), { recursive: true, mode: 0o700 }),
      fs.mkdir(path.join(this.rootDir, 'docs'), { recursive: true, mode: 0o700 }),
      fs.mkdir(path.join(this.rootDir, 'scripts'), { recursive: true, mode: 0o700 }),
      fs.mkdir(this.skillsDir, { recursive: true, mode: 0o700 }),
    ])
  }

  private async resolveSafePath(relativePath: string, requireExists: boolean): Promise<string> {
    const normalized = String(relativePath || '').replace(/\\/g, '/').trim().replace(/^\/+/, '')
    if (!normalized || normalized === '.' || normalized === '..' || normalized.split('/').includes('..')) {
      throw new Error(`Invalid home-memory path: ${JSON.stringify(relativePath)}`)
    }
    if (!/^(?:memory|docs|scripts)(?:\/|$)/.test(normalized)) {
      throw new Error('Home-memory paths must live under memory/, docs/, or scripts/')
    }
    const candidate = path.resolve(this.rootDir, normalized)
    if (!isPathInside(this.rootDir, candidate) || candidate === this.rootDir || candidate === this.stateFile) {
      throw new Error(`Home-memory path escapes workspace: ${relativePath}`)
    }
    const rootReal = await fs.realpath(this.rootDir).catch(() => this.rootDir)
    if (requireExists) {
      const real = await fs.realpath(candidate)
      if (!isPathInside(rootReal, real)) throw new Error(`Home-memory symlink escapes workspace: ${relativePath}`)
      return real
    }
    // Check existing parent directory realpath so writing through a symlinked directory cannot escape.
    let probe = path.dirname(candidate)
    while (probe !== this.rootDir && probe !== path.dirname(probe)) {
      try {
        const realProbe = await fs.realpath(probe)
        if (!isPathInside(rootReal, realProbe)) {
          throw new Error(`Home-memory parent symlink escapes workspace: ${relativePath}`)
        }
        break
      } catch (err) {
        if ((err as { code?: string })?.code !== 'ENOENT') throw err
        probe = path.dirname(probe)
      }
    }
    return candidate
  }

  async readState(): Promise<HomeMemoryState | null> {
    try {
      const raw = JSON.parse(await fs.readFile(this.stateFile, 'utf8')) as Record<string, unknown>
      if (typeof raw?.lastRunAt !== 'number' || !Number.isFinite(raw.lastRunAt) || raw.lastRunAt < 0) return null
      return {
        lastRunAt: raw.lastRunAt,
        ...(typeof raw.lastSessionId === 'string' && raw.lastSessionId ? { lastSessionId: raw.lastSessionId } : {}),
        ...(typeof raw.pendingSessionId === 'string' && raw.pendingSessionId ? { pendingSessionId: raw.pendingSessionId } : {}),
      }
    } catch {
      return null
    }
  }

  async writeState(state: HomeMemoryState): Promise<void> {
    await this.ensureLayout()
    const temp = `${this.stateFile}.${process.pid}.${Date.now()}.tmp`
    await fs.writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    await fs.rename(temp, this.stateFile)
  }

  async isMaintenanceDue(now = Date.now()): Promise<{ due: boolean; state: HomeMemoryState | null; initializedWatermark?: boolean }> {
    const state = await this.readState()
    if (!state) {
      const initial: HomeMemoryState = { lastRunAt: now }
      await this.writeState(initial)
      return { due: false, state: initial, initializedWatermark: true }
    }
    return { due: now - state.lastRunAt >= DAY_MS, state }
  }

  async list(scope?: string): Promise<HomeMemoryEntry[]> {
    await this.ensureLayout()
    const allowedTop = ['memory', 'docs', 'scripts']
    const filter = scope ? scope.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : ''
    if (filter && !allowedTop.some(top => filter === top || filter.startsWith(`${top}/`))) {
      throw new Error('Scope must start with memory, docs, or scripts')
    }
    const rootReal = await fs.realpath(this.rootDir).catch(() => this.rootDir)
    const entries: HomeMemoryEntry[] = []

    const walk = async (dir: string) => {
      if (entries.length >= MAX_LIST_FILES) return
      let dirents
      try { dirents = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
      for (const dirent of dirents) {
        if (entries.length >= MAX_LIST_FILES) break
        const full = path.join(dir, dirent.name)
        if (dirent.isSymbolicLink()) continue
        if (dirent.isDirectory()) {
          await walk(full)
          continue
        }
        if (!dirent.isFile()) continue
        const stat = await fs.stat(full).catch(() => null)
        if (!stat) continue
        const real = await fs.realpath(full).catch(() => '')
        if (!real || !isPathInside(rootReal, real)) continue
        const rel = path.relative(rootReal, real).replace(/\\/g, '/')
        entries.push({
          relativePath: rel,
          category: classifyCategory(rel),
          size: stat.size,
          updatedAt: stat.mtimeMs,
        })
      }
    }

    const targets = filter ? [path.join(this.rootDir, filter)] : allowedTop.map(top => path.join(this.rootDir, top))
    for (const target of targets) {
      if (isPathInside(this.rootDir, target)) await walk(target)
    }
    return entries.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
  }

  async read(relativePath: string): Promise<{ relativePath: string; content: string; truncated: boolean }> {
    const resolved = await this.resolveSafePath(relativePath, true)
    const stat = await fs.stat(resolved)
    if (!stat.isFile()) throw new Error(`Not a file: ${relativePath}`)
    const handle = await fs.open(resolved, 'r')
    try {
      const buf = Buffer.alloc(Math.min(MAX_NOTE_BYTES, stat.size))
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0)
      const rootReal = await fs.realpath(this.rootDir).catch(() => this.rootDir)
      return {
        relativePath: path.relative(rootReal, resolved).replace(/\\/g, '/'),
        content: buf.subarray(0, bytesRead).toString('utf8'),
        truncated: stat.size > MAX_NOTE_BYTES,
      }
    } finally {
      await handle.close()
    }
  }

  async write(relativePath: string, content: string): Promise<{ relativePath: string; bytes: number }> {
    await this.ensureLayout()
    const bytes = Buffer.byteLength(content, 'utf8')
    if (bytes > MAX_NOTE_BYTES) {
      throw new Error(`Home-memory note exceeds ${MAX_NOTE_BYTES} byte limit (got ${bytes})`)
    }
    const resolved = await this.resolveSafePath(relativePath, false)
    await fs.mkdir(path.dirname(resolved), { recursive: true, mode: 0o700 })
    const temp = `${resolved}.${process.pid}.${Date.now()}.tmp`
    await fs.writeFile(temp, content, { encoding: 'utf8', mode: 0o600 })
    await fs.rename(temp, resolved)
    return {
      relativePath: path.relative(this.rootDir, resolved).replace(/\\/g, '/'),
      bytes,
    }
  }

  async remove(relativePath: string): Promise<{ relativePath: string; removed: boolean }> {
    const resolved = await this.resolveSafePath(relativePath, true)
    const rootReal = await fs.realpath(this.rootDir).catch(() => this.rootDir)
    await fs.unlink(resolved)
    return {
      relativePath: path.relative(rootReal, resolved).replace(/\\/g, '/'),
      removed: true,
    }
  }

  async search(query: string): Promise<HomeMemorySearchHit[]> {
    const needle = String(query || '').trim().toLowerCase()
    if (!needle) throw new Error('Search query must not be empty')
    const entries = await this.list()
    const hits: HomeMemorySearchHit[] = []
    for (const entry of entries) {
      if (hits.length >= MAX_SEARCH_HITS) break
      const note = await this.read(entry.relativePath).catch(() => null)
      if (!note) continue
      const lines = note.content.split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        if (hits.length >= MAX_SEARCH_HITS) break
        if (lines[i]!.toLowerCase().includes(needle)) {
          hits.push({ relativePath: entry.relativePath, line: i + 1, text: lines[i]!.slice(0, 240) })
        }
      }
    }
    return hits
  }

  async status(): Promise<HomeMemoryStatus> {
    const entries = await this.list()
    const counts = { memory: 0, projects: 0, docs: 0, scripts: 0, total: entries.length }
    for (const entry of entries) {
      if (entry.category === 'project') counts.projects++
      else counts[entry.category]++
    }
    return {
      enabled: isHomeMemoryEnabled(),
      rootDir: this.rootDir,
      skillsDir: this.skillsDir,
      counts,
      state: await this.readState(),
    }
  }

  referenceText(projectCwd?: string): string {
    return formatHomeMemoryReference(this.rootDir, this.skillsDir, projectCwd ? sanitizeProjectSlug(projectCwd) : undefined)
  }
}
