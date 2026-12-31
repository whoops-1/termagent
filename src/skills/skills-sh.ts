import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { parseFrontmatterDocument } from './frontmatter.js'

const execFileAsync = promisify(execFile)
const GIT_CLONE_TIMEOUT_MS = 45_000
const MAX_SKILL_FILES = 500
const MAX_SKILL_TOTAL_BYTES = 25 * 1024 * 1024

export type SkillsShEntry = {
  id: string
  source: string
  skillId: string
  name: string
  installs: number
  description?: string
  url: string
  installUrl: string
  official: boolean
}

export type SkillsShFetchResult = {
  skills: SkillsShEntry[]
  fromCache: boolean
  live: boolean
  error?: string
}

const SKILLS_SH_BASE = 'https://skills.sh'
const CACHE_TTL_MS = 30 * 60 * 1000
const FETCH_TIMEOUT_MS = 8_000
const MAX_SKILL_MD_BYTES = 128 * 1024

const OFFICIAL_OWNERS = new Set([
  'vercel-labs',
  'vercel',
  'anthropics',
  'google',
  'microsoft',
  'supabase',
  'prisma',
  'cloudflare',
  'firebase',
  'expo',
  'remotion-dev',
  'github',
  'better-auth',
  'heygen-com',
  'obra',
  'mattpocock',
  'stripe',
  'openai',
  'nextjs',
])

const DISCOVER_SEED_QUERIES = ['skills', 'design', 'react', 'agent', 'git', 'security', 'database', 'testing']

// Offline fallback snapshot of verified top skills.sh entries (used only when network is unreachable)
export const FALLBACK_SKILLS_SH_CATALOG: readonly SkillsShEntry[] = [
  { id: 'vercel-labs/skills/find-skills', source: 'vercel-labs/skills', skillId: 'find-skills', name: 'find-skills', installs: 4940000, description: 'Discover and install agent skills from the skills.sh ecosystem.', url: 'https://skills.sh/vercel-labs/skills/find-skills', installUrl: 'https://github.com/vercel-labs/skills', official: true },
  { id: 'vercel-labs/agent-browser/agent-browser', source: 'vercel-labs/agent-browser', skillId: 'agent-browser', name: 'agent-browser', installs: 2280000, description: 'Headless browser automation and inspection workflows for coding agents.', url: 'https://skills.sh/vercel-labs/agent-browser/agent-browser', installUrl: 'https://github.com/vercel-labs/agent-browser', official: true },
  { id: 'mattpocock/skills/grill-me', source: 'mattpocock/skills', skillId: 'grill-me', name: 'grill-me', installs: 1780000, description: 'Relentlessly interview and stress-test a plan or design before building.', url: 'https://skills.sh/mattpocock/skills/grill-me', installUrl: 'https://github.com/mattpocock/skills', official: true },
  { id: 'anthropics/skills/frontend-design', source: 'anthropics/skills', skillId: 'frontend-design', name: 'frontend-design', installs: 1310000, description: 'Production-grade frontend interface and visual craft guidelines from Anthropic.', url: 'https://skills.sh/anthropics/skills/frontend-design', installUrl: 'https://github.com/anthropics/skills', official: true },
  { id: 'remotion-dev/skills/remotion-best-practices', source: 'remotion-dev/skills', skillId: 'remotion-best-practices', name: 'remotion-best-practices', installs: 1200000, description: 'Best practices for programmatic video creation with Remotion.', url: 'https://skills.sh/remotion-dev/skills/remotion-best-practices', installUrl: 'https://github.com/remotion-dev/skills', official: true },
  { id: 'vercel-labs/agent-skills/web-design-guidelines', source: 'vercel-labs/agent-skills', skillId: 'web-design-guidelines', name: 'web-design-guidelines', installs: 1030000, description: 'Review and improve web interfaces, accessibility, and UX quality.', url: 'https://skills.sh/vercel-labs/agent-skills/web-design-guidelines', installUrl: 'https://github.com/vercel-labs/agent-skills', official: true },
  { id: 'vercel-labs/agent-skills/vercel-react-best-practices', source: 'vercel-labs/agent-skills', skillId: 'vercel-react-best-practices', name: 'vercel-react-best-practices', installs: 1020000, description: 'React and Next.js performance optimization guidelines from Vercel Engineering.', url: 'https://skills.sh/vercel-labs/agent-skills/vercel-react-best-practices', installUrl: 'https://github.com/vercel-labs/agent-skills', official: true },
  { id: 'google/agents-cli/google-agents-cli-adk-code', source: 'google/agents-cli', skillId: 'google-agents-cli-adk-code', name: 'google-agents-cli-adk-code', installs: 668000, description: 'Build and structure Agent Development Kit (ADK) applications.', url: 'https://skills.sh/google/agents-cli/google-agents-cli-adk-code', installUrl: 'https://github.com/google/agents-cli', official: true },
  { id: 'mattpocock/skills/git-guardrails-claude-code', source: 'mattpocock/skills', skillId: 'git-guardrails-claude-code', name: 'git-guardrails-claude-code', installs: 655000, description: 'Safe git branch, commit, and history guardrails for AI coding agents.', url: 'https://skills.sh/mattpocock/skills/git-guardrails-claude-code', installUrl: 'https://github.com/mattpocock/skills', official: true },
  { id: 'supabase/agent-skills/supabase-postgres-best-practices', source: 'supabase/agent-skills', skillId: 'supabase-postgres-best-practices', name: 'supabase-postgres-best-practices', installs: 534000, description: 'Postgres schema design, indexing, RLS, and query optimization guidelines.', url: 'https://skills.sh/supabase/agent-skills/supabase-postgres-best-practices', installUrl: 'https://github.com/supabase/agent-skills', official: true },
  { id: 'prisma/skills/prisma-client-api', source: 'prisma/skills', skillId: 'prisma-client-api', name: 'prisma-client-api', installs: 503000, description: 'Prisma Client API patterns, queries, transactions, and type safety.', url: 'https://skills.sh/prisma/skills/prisma-client-api', installUrl: 'https://github.com/prisma/skills', official: true },
  { id: 'obra/superpowers/brainstorming', source: 'obra/superpowers', skillId: 'brainstorming', name: 'brainstorming', installs: 480000, description: 'Structured brainstorming and design exploration before implementation.', url: 'https://skills.sh/obra/superpowers/brainstorming', installUrl: 'https://github.com/obra/superpowers', official: true },
  { id: 'anthropics/skills/skill-creator', source: 'anthropics/skills', skillId: 'skill-creator', name: 'skill-creator', installs: 477000, description: 'Author, structure, and test reusable SKILL.md agent skills.', url: 'https://skills.sh/anthropics/skills/skill-creator', installUrl: 'https://github.com/anthropics/skills', official: true },
  { id: 'cloudflare/security-audit-skill/security-audit', source: 'cloudflare/security-audit-skill', skillId: 'security-audit', name: 'security-audit', installs: 162000, description: 'Security audit workflow for codebases, auth flows, and secrets hygiene.', url: 'https://skills.sh/cloudflare/security-audit-skill/security-audit', installUrl: 'https://github.com/cloudflare/security-audit-skill', official: true },
]

export function formatInstallCount(installs: number): string {
  if (!Number.isFinite(installs) || installs <= 0) return 'new'
  if (installs >= 1_000_000) return `${(installs / 1_000_000).toFixed(1)}M`
  if (installs >= 1_000) return `${(installs / 1_000).toFixed(1)}K`
  return String(Math.round(installs))
}

export function isSuspiciousSkillsShSource(source: string): boolean {
  const s = source.trim().toLowerCase()
  if (!s) return true
  if (s.includes('surge.sh') || s.includes('trycloudflare.com')) return true
  // Filter known spam wave pattern: throwaway GitHub repos ending in "-kit" from non-official owners
  const parts = s.split('/')
  if (parts.length === 2) {
    const [owner, repo] = parts
    if (!OFFICIAL_OWNERS.has(owner!) && repo!.endsWith('-kit')) return true
  }
  return false
}

function isOfficialSource(source: string): boolean {
  const owner = source.trim().toLowerCase().split('/')[0] || ''
  return OFFICIAL_OWNERS.has(owner)
}

function normalizeRawSkill(raw: unknown): SkillsShEntry | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const v = raw as Record<string, unknown>
  const id = String(v.id ?? '').trim()
  const source = String(v.source ?? '').trim()
  const skillId = String(v.skillId ?? v.slug ?? '').trim()
  const name = String(v.name ?? skillId).trim()
  if (!id || !source || !skillId) return undefined
  const installs = Number(v.installs ?? 0)
  const isGithub = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(source)
  return {
    id,
    source,
    skillId,
    name: name || skillId,
    installs: Number.isFinite(installs) ? installs : 0,
    description: typeof v.description === 'string' && v.description.trim() ? v.description.trim() : undefined,
    url: typeof v.url === 'string' && v.url ? v.url : `${SKILLS_SH_BASE}/${id}`,
    installUrl: typeof v.installUrl === 'string' && v.installUrl
      ? v.installUrl
      : isGithub
        ? `https://github.com/${source}`
        : `https://${source}`,
    official: isOfficialSource(source),
  }
}

function cacheFilePath(): string {
  const root = process.env.TERMAGENT_STATE_ROOT || path.join(process.env.HOME || process.cwd(), '.termagent')
  return path.join(root, 'cache', 'skills-sh-catalog.json')
}

async function readCache(allowExpired = false): Promise<SkillsShEntry[] | undefined> {
  try {
    const raw = await fs.readFile(cacheFilePath(), 'utf8')
    const parsed = JSON.parse(raw) as { fetchedAt?: number; skills?: SkillsShEntry[] }
    if (!Array.isArray(parsed.skills) || !parsed.skills.length) return undefined
    if (!allowExpired && (!parsed.fetchedAt || Date.now() - parsed.fetchedAt > CACHE_TTL_MS)) return undefined
    return parsed.skills
  } catch {
    return undefined
  }
}

async function writeCache(skills: SkillsShEntry[]): Promise<void> {
  try {
    const file = cacheFilePath()
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, JSON.stringify({ fetchedAt: Date.now(), skills }, null, 2), 'utf8')
  } catch {
    // Non-fatal cache write error
  }
}

async function fetchJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'TermAgent/1.19.0 (+https://github.com/whoops-1/termagent)',
        ...headers,
      },
      signal: controller.signal,
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

async function fetchText(url: string, headers: Record<string, string> = {}): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'text/plain, text/markdown, */*',
        'User-Agent': 'TermAgent/1.19.0 (+https://github.com/whoops-1/termagent)',
        ...headers,
      },
      signal: controller.signal,
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const text = await res.text()
    if (Buffer.byteLength(text, 'utf8') > MAX_SKILL_MD_BYTES) {
      throw new Error(`SKILL.md exceeds ${MAX_SKILL_MD_BYTES} byte limit`)
    }
    return text
  } finally {
    clearTimeout(timer)
  }
}

export async function searchSkillsSh(query: string, limit = 30): Promise<SkillsShEntry[]> {
  const q = query.trim()
  if (q.length < 2) return []
  const token = process.env.SKILLS_SH_TOKEN || process.env.VERCEL_OIDC_TOKEN
  const url = token
    ? `${SKILLS_SH_BASE}/api/v1/skills/search?q=${encodeURIComponent(q)}&limit=${Math.min(50, Math.max(1, limit))}`
    : `${SKILLS_SH_BASE}/api/search?q=${encodeURIComponent(q)}&limit=${Math.min(50, Math.max(1, limit))}`
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {}
  const data = await fetchJson(url, headers) as { skills?: unknown[]; data?: unknown[] }
  const rawList = Array.isArray(data.data) ? data.data : Array.isArray(data.skills) ? data.skills : []
  return rawList
    .map(normalizeRawSkill)
    .filter((entry): entry is SkillsShEntry => Boolean(entry) && !isSuspiciousSkillsShSource(entry!.source))
    .sort((a, b) => b.installs - a.installs)
}

export async function fetchSkillsShCatalog(options: { forceRefresh?: boolean } = {}): Promise<SkillsShFetchResult> {
  if (!options.forceRefresh) {
    const cached = await readCache(false)
    if (cached) return { skills: cached, fromCache: true, live: true }
  }

  try {
    const token = process.env.SKILLS_SH_TOKEN || process.env.VERCEL_OIDC_TOKEN
    let entries: SkillsShEntry[] = []

    if (token) {
      const data = await fetchJson(`${SKILLS_SH_BASE}/api/v1/skills?view=all-time&per_page=80`, {
        Authorization: `Bearer ${token}`,
      }) as { data?: unknown[] }
      entries = (data.data || [])
        .map(normalizeRawSkill)
        .filter((e): e is SkillsShEntry => Boolean(e) && !isSuspiciousSkillsShSource(e!.source))
    } else {
      const results = await Promise.allSettled(
        DISCOVER_SEED_QUERIES.map(q => searchSkillsSh(q, 18))
      )
      const byId = new Map<string, SkillsShEntry>()
      for (const r of results) {
        if (r.status !== 'fulfilled') continue
        for (const item of r.value) {
          const prev = byId.get(item.id)
          if (!prev || item.installs > prev.installs) byId.set(item.id, item)
        }
      }
      entries = [...byId.values()]
        .sort((a, b) => b.installs - a.installs)
        .slice(0, 60)
    }

    if (entries.length > 0) {
      await writeCache(entries)
      return { skills: entries, fromCache: false, live: true }
    }
  } catch (error) {
    const stale = await readCache(true)
    if (stale) {
      return {
        skills: stale,
        fromCache: true,
        live: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
    return {
      skills: [...FALLBACK_SKILLS_SH_CATALOG],
      fromCache: true,
      live: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }

  const stale = await readCache(true)
  return {
    skills: stale || [...FALLBACK_SKILLS_SH_CATALOG],
    fromCache: true,
    live: false,
  }
}

function candidateSkillDirs(skillId: string): string[] {
  const clean = skillId.trim()
  const dirs = new Set<string>([
    path.join('skills', clean),
    clean,
    path.join('.agents', 'skills', clean),
    path.join('.claude', 'skills', clean),
    path.join('.opencode', 'skills', clean),
    '.',
  ])
  // Handle org-prefixed slugs like "vercel-react-best-practices" -> "react-best-practices"
  const dash = clean.indexOf('-')
  if (dash > 0 && dash < clean.length - 1) {
    const stripped = clean.slice(dash + 1)
    dirs.add(path.join('skills', stripped))
    dirs.add(stripped)
  }
  return [...dirs]
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    const st = await fs.stat(filePath)
    return st.isFile()
  } catch {
    return false
  }
}

async function findAllSkillDirs(rootDir: string, maxDepth = 4): Promise<Array<{ dir: string; frontmatterName?: string }>> {
  const found: Array<{ dir: string; frontmatterName?: string }> = []
  async function walk(current: string, depth: number) {
    if (depth > maxDepth) return
    const skillMd = path.join(current, 'SKILL.md')
    if (await fileExists(skillMd)) {
      let frontmatterName: string | undefined
      try {
        const raw = await fs.readFile(skillMd, 'utf8')
        const meta = parseFrontmatterDocument(raw).meta
        if (typeof meta.name === 'string' && meta.name.trim()) frontmatterName = meta.name.trim().toLowerCase()
      } catch {}
      found.push({ dir: current, frontmatterName })
      return
    }
    let entries
    try { entries = await fs.readdir(current, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.next' || entry.name === 'dist') continue
      await walk(path.join(current, entry.name), depth + 1)
    }
  }
  await walk(rootDir, 0)
  return found
}

export async function locateSkillDirectoryInClone(repoDir: string, skillId: string): Promise<string> {
  const targetLower = skillId.trim().toLowerCase()
  const dash = targetLower.indexOf('-')
  const strippedLower = dash > 0 && dash < targetLower.length - 1 ? targetLower.slice(dash + 1) : ''

  // 1. Check standard direct paths first
  for (const rel of candidateSkillDirs(skillId)) {
    const candidate = path.resolve(repoDir, rel)
    if (!candidate.startsWith(path.resolve(repoDir))) continue
    if (await fileExists(path.join(candidate, 'SKILL.md'))) {
      // If it's the repo root '.', make sure there isn't a more specific matching subdir
      if (rel !== '.') return candidate
    }
  }

  // 2. Scan repo for SKILL.md and match by frontmatter name or folder basename
  const all = await findAllSkillDirs(repoDir)
  const exactFrontmatter = all.find(item => item.frontmatterName === targetLower)
  if (exactFrontmatter) return exactFrontmatter.dir
  const exactBasename = all.find(item => path.basename(item.dir).toLowerCase() === targetLower)
  if (exactBasename) return exactBasename.dir
  if (strippedLower) {
    const strippedMatch = all.find(item => item.frontmatterName === strippedLower || path.basename(item.dir).toLowerCase() === strippedLower)
    if (strippedMatch) return strippedMatch.dir
  }
  if (all.length === 1) return all[0]!.dir
  if (await fileExists(path.join(repoDir, 'SKILL.md'))) return repoDir
  throw new Error(`Could not locate skill directory for "${skillId}" in cloned repository.`)
}

export async function copySkillDirectorySafely(
  srcDir: string,
  destDir: string,
): Promise<{ fileCount: number; totalBytes: number; topDirs: string[] }> {
  const resolvedSrc = path.resolve(srcDir)
  const resolvedDest = path.resolve(destDir)
  await fs.rm(resolvedDest, { recursive: true, force: true })
  await fs.mkdir(resolvedDest, { recursive: true })

  let fileCount = 0
  let totalBytes = 0
  const topDirs = new Set<string>()

  async function copyRec(currentSrc: string, currentDest: string, depth: number) {
    const entries = await fs.readdir(currentSrc, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const from = path.join(currentSrc, entry.name)
      const to = path.join(currentDest, entry.name)
      const lstat = await fs.lstat(from)
      if (lstat.isSymbolicLink()) {
        // Only follow symlinks that resolve strictly inside the skill directory
        let realTarget: string
        try { realTarget = await fs.realpath(from) } catch { continue }
        if (!realTarget.startsWith(resolvedSrc + path.sep) && realTarget !== resolvedSrc) continue
        const targetStat = await fs.stat(realTarget)
        if (targetStat.isDirectory()) {
          if (depth === 0) topDirs.add(entry.name)
          await fs.mkdir(to, { recursive: true })
          await copyRec(realTarget, to, depth + 1)
        } else if (targetStat.isFile()) {
          fileCount++
          totalBytes += targetStat.size
          if (fileCount > MAX_SKILL_FILES) throw new Error(`Skill exceeds ${MAX_SKILL_FILES} file limit`)
          if (totalBytes > MAX_SKILL_TOTAL_BYTES) throw new Error(`Skill exceeds ${Math.round(MAX_SKILL_TOTAL_BYTES / 1024 / 1024)} MB size limit`)
          await fs.copyFile(realTarget, to)
          await fs.chmod(to, targetStat.mode & 0o777).catch(() => undefined)
        }
        continue
      }
      if (lstat.isDirectory()) {
        if (depth === 0) topDirs.add(entry.name)
        await fs.mkdir(to, { recursive: true })
        await copyRec(from, to, depth + 1)
      } else if (lstat.isFile()) {
        fileCount++
        totalBytes += lstat.size
        if (fileCount > MAX_SKILL_FILES) throw new Error(`Skill exceeds ${MAX_SKILL_FILES} file limit`)
        if (totalBytes > MAX_SKILL_TOTAL_BYTES) throw new Error(`Skill exceeds ${Math.round(MAX_SKILL_TOTAL_BYTES / 1024 / 1024)} MB size limit`)
        await fs.copyFile(from, to)
        await fs.chmod(to, lstat.mode & 0o777).catch(() => undefined)
      }
    }
  }

  await copyRec(resolvedSrc, resolvedDest, 0)
  return { fileCount, totalBytes, topDirs: [...topDirs].sort() }
}

export type InstalledSkillsShResult = {
  path: string
  skillDir: string
  sourceUrl: string
  skillId: string
  fileCount: number
  topDirs: string[]
}

export async function installSkillsShSkill(
  source: string,
  skillId: string,
  homeDir = process.env.HOME || process.cwd(),
): Promise<InstalledSkillsShResult> {
  if (isSuspiciousSkillsShSource(source)) {
    throw new Error(`Blocked untrusted skill source "${source}" for safety.`)
  }
  const safeSlug = skillId.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
  if (!safeSlug || safeSlug === '.' || safeSlug === '..') {
    throw new Error(`Invalid skill id: ${skillId}`)
  }

  const targetDir = path.join(homeDir, '.termagent', 'skills', safeSlug)

  // Fast path: if authenticated skills.sh v1 API token is configured, write the full file tree returned by the API
  const token = process.env.SKILLS_SH_TOKEN || process.env.VERCEL_OIDC_TOKEN
  if (token) {
    try {
      const detail = await fetchJson(`${SKILLS_SH_BASE}/api/v1/skills/${source}/${skillId}`, {
        Authorization: `Bearer ${token}`,
      }) as { files?: Array<{ path: string; contents: string }> }
      if (Array.isArray(detail.files) && detail.files.some(f => /(^|\/)SKILL\.md$/i.test(f.path))) {
        await fs.rm(targetDir, { recursive: true, force: true })
        await fs.mkdir(targetDir, { recursive: true })
        const resolvedTarget = path.resolve(targetDir)
        const topDirs = new Set<string>()
        let fileCount = 0
        for (const file of detail.files) {
          if (!file.path || file.path.includes('node_modules/') || file.path.startsWith('.git/')) continue
          const dest = path.resolve(resolvedTarget, file.path)
          if (!dest.startsWith(resolvedTarget + path.sep)) continue
          const relParts = path.relative(resolvedTarget, dest).split(path.sep)
          if (relParts.length > 1) topDirs.add(relParts[0]!)
          await fs.mkdir(path.dirname(dest), { recursive: true })
          await fs.writeFile(dest, file.contents, 'utf8')
          fileCount++
        }
        return {
          path: path.join(targetDir, 'SKILL.md'),
          skillDir: targetDir,
          sourceUrl: `${SKILLS_SH_BASE}/${source}/${skillId}`,
          skillId: safeSlug,
          fileCount,
          topDirs: [...topDirs].sort(),
        }
      }
    } catch {
      // Fall back to git shallow clone
    }
  }

  if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(source)) {
    throw new Error(`Cannot git clone non-GitHub skills.sh source "${source}". Install via: npx skills add https://${source}`)
  }

  const repoUrl = `https://github.com/${source}.git`
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-skill-clone-'))
  const cloneDir = path.join(tmpRoot, 'repo')
  try {
    await execFileAsync(
      'git',
      ['clone', '--depth', '1', '--single-branch', repoUrl, cloneDir],
      {
        timeout: GIT_CLONE_TIMEOUT_MS,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        maxBuffer: 4 * 1024 * 1024,
      },
    )
    const skillSourceDir = await locateSkillDirectoryInClone(cloneDir, skillId)
    const copied = await copySkillDirectorySafely(skillSourceDir, targetDir)
    return {
      path: path.join(targetDir, 'SKILL.md'),
      skillDir: targetDir,
      sourceUrl: repoUrl,
      skillId: safeSlug,
      fileCount: copied.fileCount,
      topDirs: copied.topDirs,
    }
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined)
  }
}
