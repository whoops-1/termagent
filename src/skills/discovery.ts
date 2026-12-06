import { loadSkillCatalog, type SkillDescriptor, type SkillDetails } from './catalog.js'

export type DiscoverySignal = 'user_input' | 'assistant_turn' | 'write_pivot' | 'subagent_spawn' | 'explicit' | (string & {})

export type SkillSearchResult = SkillDescriptor & { relevance: number }

export const DEFAULT_SKILL_SEARCH_LIMIT = 8
export const DEFAULT_SKILL_SEARCH_THRESHOLD = 0.34
export const DEFAULT_SKILL_SEARCH_DELTA = 0.45

type DescriptorFields = ReturnType<typeof descriptorFields>
const descriptorFieldCache = new Map<string, DescriptorFields>()
const searchResultCache = new Map<string, SkillSearchResult[]>()
const MAX_SEARCH_CACHE_ENTRIES = 128

function cacheDescriptorFields(skill: SkillDescriptor): DescriptorFields {
  const key = `${skill.id}|${skill.name}|${skill.description}|${skill.category || ''}|${skill.whenToUse || ''}|${(skill.keywords || []).join(',')}|${(skill.tags || []).join(',')}`
  const cached = descriptorFieldCache.get(key)
  if (cached) return cached
  const fields = descriptorFields(skill)
  descriptorFieldCache.set(key, fields)
  if (descriptorFieldCache.size > 2048) {
    const first = descriptorFieldCache.keys().next().value as string | undefined
    if (first) descriptorFieldCache.delete(first)
  }
  return fields
}

function cacheSearchResult(key: string, value: SkillSearchResult[]): SkillSearchResult[] {
  searchResultCache.delete(key)
  searchResultCache.set(key, value)
  while (searchResultCache.size > MAX_SEARCH_CACHE_ENTRIES) {
    const first = searchResultCache.keys().next().value as string | undefined
    if (!first) break
    searchResultCache.delete(first)
  }
  return value
}

export function clearSkillSearchCaches(): void {
  descriptorFieldCache.clear()
  searchResultCache.clear()
}

const STOPWORDS = new Set([
  'a','an','and','are','as','at','be','by','do','for','from','how','i','in','is','it','me','my','of','on','or','please','that','the','this','to','using','what','when','with','you','your'
])

const SYNONYMS: Record<string, string[]> = {
  pr: ['pull', 'request'],
  review: ['audit', 'inspect', 'check'],
  bug: ['debug', 'fix', 'issue', 'error'],
  tests: ['test', 'testing', 'verify', 'verification'],
  docs: ['documentation', 'document'],
  deploy: ['deployment', 'release'],
  database: ['db', 'sql', 'migration'],
  security: ['secure', 'audit', 'vulnerability', 'hardening', 'threat'],
  react: ['jsx', 'frontend', 'component', 'ui'],
  api: ['http', 'endpoint', 'backend', 'rest', 'graphql'],
  auth: ['authentication', 'authorization', 'login', 'oauth', 'identity'],
  authentication: ['auth', 'login', 'oauth', 'identity'],
  performance: ['perf', 'optimize', 'profiling', 'latency', 'speed'],
  refactor: ['cleanup', 'restructure', 'simplify', 'modernize'],
  lint: ['format', 'formatting', 'style', 'eslint'],
  ci: ['pipeline', 'workflow', 'continuous', 'integration'],
  accessibility: ['a11y', 'screenreader', 'keyboard', 'aria'],
  migration: ['upgrade', 'schema', 'convert', 'port'],
  debug: ['diagnose', 'troubleshoot', 'investigate'],
  release: ['publish', 'ship', 'deploy', 'version'],
  documentation: ['docs', 'guide', 'readme', 'tutorial'],
  frontend: ['ui', 'web', 'client', 'browser', 'react', 'component'],
  backend: ['server', 'service', 'endpoint', 'api'],
  terminal: ['cli', 'shell', 'commandline', 'tui'],
  observability: ['logging', 'monitoring', 'tracing', 'telemetry'],
}

function normalizeToken(token: string): string {
  return token.trim().toLowerCase().replace(/[^a-z0-9@._:-]+/g, '')
}

function stemToken(token: string): string {
  if (token.length > 6 && token.endsWith('ies')) return `${token.slice(0, -3)}y`
  if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3).replace(/([a-z])\1$/, '$1')
  if (token.length > 5 && token.endsWith('ers')) return token.slice(0, -1)
  if (token.length > 4 && token.endsWith('ed')) return token.slice(0, -2).replace(/([a-z])\1$/, '$1')
  if (token.length > 4 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1)
  return token
}

function editDistance(a: string, b: string, stopAt = 3): number {
  if (Math.abs(a.length - b.length) > stopAt) return stopAt + 1
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        previous[j]! + 1,
        current[j - 1]! + 1,
        previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
      rowMin = Math.min(rowMin, current[j]!)
    }
    if (rowMin > stopAt) return stopAt + 1
    previous = current
  }
  return previous[b.length]!
}

function fuzzyTokenScore(token: string, candidates: Set<string>): number {
  if (token.length < 5) return 0
  const maxDistance = token.length >= 9 ? 2 : 1
  let best = 0
  for (const candidate of candidates) {
    if (Math.abs(candidate.length - token.length) > maxDistance) continue
    const distance = editDistance(token, candidate, maxDistance)
    if (distance === 1) best = Math.max(best, 0.58)
    else if (distance === 2 && token.length >= 9) best = Math.max(best, 0.48)
    if (best >= 0.58) break
  }
  return best
}

export function tokenizeSkillQuery(query: string): string[] {
  // Split common identifier styles before lowercasing: `editFile`,
  // `HTTPServer`, and `task42` should match the same words as prose.
  const normalized = query
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)|(\d)([A-Za-z])/g, '$1$3 $2$4')
  const tokens = normalized
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map(normalizeToken)
    .filter(Boolean)
    .filter(token => !STOPWORDS.has(token))
    .map(stemToken)
  return [...new Set(tokens)]
}

function aliasesForToken(token: string): Set<string> {
  const aliases = new Set([token])
  for (const [canonical, related] of Object.entries(SYNONYMS)) {
    if (canonical === token || related.some(value => stemToken(value) === token)) {
      aliases.add(canonical)
      for (const value of related) aliases.add(stemToken(value))
    }
  }
  return aliases
}

function expandedTokens(tokens: string[]): Set<string> {
  const expanded = new Set<string>()
  for (const token of tokens) for (const alias of aliasesForToken(token)) expanded.add(alias)
  return expanded
}

function descriptorFields(skill: SkillDescriptor): {
  id: string
  name: string
  description: string
  idTokens: Set<string>
  nameTokens: Set<string>
  descriptionTokens: Set<string>
  whenToUseTokens: Set<string>
  metadataTokens: Set<string>
  categoryTokens: Set<string>
  tokens: Set<string>
} {
  const idTokens = new Set(tokenizeSkillQuery(skill.id))
  const nameTokens = new Set(tokenizeSkillQuery(skill.name))
  const descriptionTokens = new Set(tokenizeSkillQuery(skill.description))
  const whenToUseTokens = new Set(tokenizeSkillQuery(skill.whenToUse || ''))
  const metadataTokens = new Set(tokenizeSkillQuery([...(skill.tags || []), ...(skill.keywords || [])].join(' ')))
  const categoryTokens = new Set(tokenizeSkillQuery(skill.category || ''))
  return {
    id: skill.id.toLowerCase(),
    name: skill.name.toLowerCase(),
    description: skill.description.toLowerCase(),
    idTokens,
    nameTokens,
    descriptionTokens,
    whenToUseTokens,
    metadataTokens,
    categoryTokens,
    tokens: new Set([...idTokens, ...nameTokens, ...descriptionTokens, ...whenToUseTokens, ...metadataTokens, ...categoryTokens]),
  }
}

export function scoreSkill(skill: SkillDescriptor, query: string): number {
  const cleanedQuery = query.trim().toLowerCase()
  if (!cleanedQuery) return 0

  const fields = cacheDescriptorFields(skill)
  const fuzzyCandidates = new Set(fields.tokens)
  const queryTokens = tokenizeSkillQuery(query)
  if (queryTokens.length === 0) return 0
  const expanded = expandedTokens(queryTokens)

  let score = 0
  if (fields.id === cleanedQuery) score = 1
  else if (fields.name === cleanedQuery) score = 0.96
  else if (fields.id.includes(cleanedQuery)) score = 0.78
  else if (fields.name.includes(cleanedQuery)) score = 0.74
  else if (fields.description.includes(cleanedQuery)) score = 0.66

  let weighted = 0
  let matched = 0
  for (const token of queryTokens) {
    let tokenScore = 0
    for (const candidate of aliasesForToken(token)) {
      if (fields.idTokens.has(candidate)) tokenScore = Math.max(tokenScore, 1)
      else if (fields.nameTokens.has(candidate)) tokenScore = Math.max(tokenScore, 0.93)
      else if (fields.metadataTokens.has(candidate)) tokenScore = Math.max(tokenScore, 0.88)
      else if (fields.whenToUseTokens.has(candidate)) tokenScore = Math.max(tokenScore, 0.84)
      else if (fields.descriptionTokens.has(candidate)) tokenScore = Math.max(tokenScore, 0.76)
      else if (fields.categoryTokens.has(candidate)) tokenScore = Math.max(tokenScore, 0.68)
    }
    if (tokenScore === 0) tokenScore = fuzzyTokenScore(token, fuzzyCandidates)
    if (tokenScore > 0) matched++
    weighted += tokenScore
  }

  const coverage = matched / queryTokens.length
  const average = weighted / queryTokens.length
  score = Math.max(score, (coverage * 0.62) + (average * 0.38))

  if (queryTokens.length >= 2 && expanded.size > queryTokens.length) {
    let synonymMatches = 0
    for (const token of expanded) if (fields.tokens.has(token)) synonymMatches++
    score = Math.min(1, score + Math.min(0.12, synonymMatches * 0.02))
  }

  if (fields.id.startsWith(cleanedQuery)) score = Math.min(1, score + 0.08)
  return Number(Math.min(1, score).toFixed(4))
}

export function rankSkillDescriptors(
  skills: SkillDescriptor[],
  query: string,
  options: { limit?: number; threshold?: number; delta?: number } = {},
): SkillSearchResult[] {
  const limit = Math.max(1, Math.floor(options.limit ?? DEFAULT_SKILL_SEARCH_LIMIT))
  const threshold = Math.max(0, Math.min(1, options.threshold ?? DEFAULT_SKILL_SEARCH_THRESHOLD))
  const delta = Math.max(0, Math.min(1, options.delta ?? DEFAULT_SKILL_SEARCH_DELTA))
  const scored = skills
    .map(skill => ({ ...skill, relevance: scoreSkill(skill, query) }))
    .filter(skill => !skill.disableModelInvocation && skill.relevance >= threshold)
    .sort((a, b) => b.relevance - a.relevance || a.id.localeCompare(b.id))
  const top = scored[0]?.relevance
  if (top === undefined) return []
  return scored.filter(skill => skill.relevance >= Math.max(threshold, top - delta)).slice(0, limit)
}

function searchCatalog(
  catalog: Awaited<ReturnType<typeof loadSkillCatalog>>,
  query: string,
  options: { limit?: number; threshold?: number; delta?: number } = {},
): SkillSearchResult[] {
  const normalized = query.replace(/\s+/g, ' ').trim().toLowerCase()
  const limit = Math.max(1, Math.floor(options.limit ?? DEFAULT_SKILL_SEARCH_LIMIT))
  const threshold = Math.max(0, Math.min(1, options.threshold ?? DEFAULT_SKILL_SEARCH_THRESHOLD))
  const delta = Math.max(0, Math.min(1, options.delta ?? DEFAULT_SKILL_SEARCH_DELTA))
  const cacheKey = `${catalog.cwd}|${catalog.generation}|${normalized}|${limit}|${threshold}|${delta}`
  const cached = searchResultCache.get(cacheKey)
  if (cached) return cached
  return cacheSearchResult(cacheKey, rankSkillDescriptors(catalog.list(), normalized, { limit, threshold, delta }))
}

export async function searchSkills(
  cwd: string,
  query: string,
  options: { limit?: number; threshold?: number; delta?: number } = {},
): Promise<SkillSearchResult[]> {
  const catalog = await loadSkillCatalog(cwd)
  return searchCatalog(catalog, query, options)
}

export async function discoverSkills(
  cwd: string,
  query: string,
  signal: DiscoverySignal,
  options: { limit?: number; threshold?: number; delta?: number } = {},
): Promise<{ signal: DiscoverySignal; query: string; results: SkillSearchResult[]; descriptors: SkillDescriptor[] }> {
  const catalog = await loadSkillCatalog(cwd)
  return { signal, query, results: searchCatalog(catalog, query, options), descriptors: catalog.list() }
}

export function descriptorForDetails(details: SkillDetails): SkillDescriptor {
  const {
    path: _path,
    root: _root,
    size: _size,
    mtimeMs: _mtimeMs,
    sha256: _sha256,
    frontmatter: _frontmatter,
    warnings: _warnings,
    ...descriptor
  } = details
  return descriptor
}

export function formatSkillSearchResults(results: SkillSearchResult[], maxChars = 5000): string {
  if (results.length === 0) return '(no matching skills found)'
  const lines = results.map(skill => {
    const source = skill.pluginId ? `plugin:${skill.pluginId}` : skill.source
    const desc = skill.description.replace(/\s+/g, ' ').slice(0, 220)
    return `- ${skill.id} [${skill.relevance.toFixed(2)}] ${desc} (${source})`
  })
  let out = ''
  for (const line of lines) {
    const next = out ? `${out}\n${line}` : line
    if (next.length > maxChars) break
    out = next
  }
  return out || '(no matching skills fit the descriptor budget)'
}
