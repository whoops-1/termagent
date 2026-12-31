import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { canonicalJson } from '../util/canonical.js'
import { acquireProcessLock, releaseProcessLock } from '../util/process-lock.js'
import { loadInstructionFiles } from './instructions.js'

export const PROJECT_KNOWLEDGE_SCHEMA_VERSION = 1 as const
export const PROJECT_KNOWLEDGE_EXPORT_FORMAT = 'termagent-knowledge-v1' as const

export type KnowledgeOrigin = 'durable' | 'repo-derived'
export type KnowledgeKind = 'user-note' | 'project-decision' | 'convention' | 'constraint' | 'workflow'
export type KnowledgeStatus = 'active' | 'stale' | 'invalidated'
export type KnowledgeSource = 'user' | 'agent' | 'import'
export type KnowledgeInvalidationTrigger = 'manual' | 'file-drift' | 'ttl-expired' | 'superseded'

export interface KnowledgeFileRef {
  readonly path: string
  readonly sha256: string
  readonly capturedAt: number
}

export interface KnowledgeProvenance {
  readonly source: KnowledgeSource
  readonly author: string
  readonly sessionId?: string
  readonly turnId?: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly verifiedAt?: number
  readonly expiresAt?: number
  readonly fileRefs: readonly KnowledgeFileRef[]
}

export interface KnowledgeInvalidation {
  readonly reason: string
  readonly at: number
  readonly by: string
  readonly trigger: KnowledgeInvalidationTrigger
  readonly supersededBy?: string
  readonly driftedFiles?: readonly string[]
}

export interface KnowledgeRecord {
  readonly id: string
  readonly version: number
  readonly origin: 'durable'
  readonly kind: KnowledgeKind
  readonly title: string
  readonly content: string
  readonly tags: readonly string[]
  readonly status: KnowledgeStatus
  readonly provenance: KnowledgeProvenance
  readonly invalidation?: KnowledgeInvalidation
  readonly contentHash: string
}

/**
 * Non-durable repository-derived fact view. Never persisted in the durable
 * project-knowledge store; re-derived live from workspace files on demand.
 */
export interface DerivedRepoFact {
  readonly id: string
  readonly origin: 'repo-derived'
  readonly sourcePath: string
  readonly scope: 'global' | 'ancestor' | 'nested'
  readonly sha256: string
  readonly excerpt: string
  readonly observedAt: number
}

export interface KnowledgeStoreFile {
  readonly schemaVersion: typeof PROJECT_KNOWLEDGE_SCHEMA_VERSION
  readonly workspaceFingerprint: string
  readonly updatedAt: number
  readonly records: readonly KnowledgeRecord[]
}

export interface SaveKnowledgeInput {
  id?: string
  origin?: KnowledgeOrigin
  kind: KnowledgeKind
  title: string
  content: string
  tags?: readonly string[]
  source?: KnowledgeSource
  author?: string
  sessionId?: string
  turnId?: string
  expiresAt?: number
  fileRefs?: readonly string[]
  /** When true and no explicit id is provided, updates an existing active record with the same kind + normalized title instead of creating a duplicate. */
  readonly dedupeByTitle?: boolean
}

export interface KnowledgeEmbeddingProvider {
  readonly id: string
  embed(texts: readonly string[], signal?: AbortSignal): Promise<readonly (readonly number[])[]>
}

export interface KnowledgeSearchOptions {
  query: string
  limit?: number
  kinds?: readonly KnowledgeKind[]
  tags?: readonly string[]
  includeStale?: boolean
  includeInvalidated?: boolean
  checkDrift?: boolean
  embedder?: KnowledgeEmbeddingProvider
  signal?: AbortSignal
  now?: number
}

export interface KnowledgeSearchHit {
  readonly record: KnowledgeRecord
  readonly score: number
  readonly lexicalScore: number
  readonly semanticScore?: number
  readonly matchedTerms: readonly string[]
}

export interface KnowledgeSearchResult {
  readonly retrievalMode: 'lexical' | 'hybrid'
  readonly embedderId?: string
  readonly degradedReason?: string
  readonly hits: readonly KnowledgeSearchHit[]
  readonly totalExamined: number
}

export interface KnowledgeInvalidationReport {
  readonly checked: number
  readonly markedStale: readonly { id: string; trigger: 'file-drift' | 'ttl-expired'; reason: string; driftedFiles?: readonly string[] }[]
  readonly unchanged: number
}

export interface KnowledgeExportBundle {
  readonly format: typeof PROJECT_KNOWLEDGE_EXPORT_FORMAT
  readonly schemaVersion: typeof PROJECT_KNOWLEDGE_SCHEMA_VERSION
  readonly exportedAt: number
  readonly workspaceFingerprint: string
  readonly recordCount: number
  readonly checksum: string
  readonly records: readonly KnowledgeRecord[]
}

export interface KnowledgeImportOptions {
  mode?: 'merge' | 'replace'
  dryRun?: boolean
  actor?: string
  now?: number
}

export interface KnowledgeImportResult {
  readonly dryRun: boolean
  readonly mode: 'merge' | 'replace'
  readonly backupId?: string
  readonly added: readonly string[]
  readonly updated: readonly string[]
  readonly unchanged: readonly string[]
  readonly removed: readonly string[]
  readonly totalAfter: number
}

export interface KnowledgeBackupSummary {
  readonly backupId: string
  readonly createdAt: number
  readonly reason: string
  readonly recordCount: number
}

const VALID_KINDS = new Set<KnowledgeKind>(['user-note', 'project-decision', 'convention', 'constraint', 'workflow'])
const VALID_SOURCES = new Set<KnowledgeSource>(['user', 'agent', 'import'])
const VALID_STATUSES = new Set<KnowledgeStatus>(['active', 'stale', 'invalidated'])

const MAX_RECORDS = 1_000
const MAX_TITLE_CHARS = 160
const MAX_CONTENT_CHARS = 16_384
const MAX_TAGS = 16
const MAX_FILE_REFS = 16
const MAX_BACKUPS = 20

const SECRET_PATTERNS: readonly { name: string; pattern: RegExp }[] = [
  { name: 'private key block', pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/i },
  { name: 'Bearer token', pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/ },
  { name: 'API key (sk-)', pattern: /\bsk-(?:proj-|live-|ant-)?[A-Za-z0-9_-]{16,}\b/ },
  { name: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { name: 'GitHub token', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: 'AWS access key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Slack token', pattern: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/ },
]

function assertNoSecrets(text: string, field: string): void {
  for (const { name, pattern } of SECRET_PATTERNS) {
    if (pattern.test(text)) {
      throw new Error(`Refusing to persist durable knowledge: ${field} appears to contain a secret (${name}). Remove or redact credentials before saving.`)
    }
  }
}

function cleanSingleLine(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string') throw new Error(`Knowledge ${field} must be a string`)
  const cleaned = value.trim().replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ')
  if (!cleaned) throw new Error(`Knowledge ${field} cannot be empty`)
  if (cleaned.length > maxLength) throw new Error(`Knowledge ${field} exceeds maximum length of ${maxLength} characters`)
  return cleaned
}

function cleanContent(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Knowledge content must be a string')
  const cleaned = value.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()
  if (!cleaned) throw new Error('Knowledge content cannot be empty')
  if (cleaned.length > MAX_CONTENT_CHARS) {
    throw new Error(`Knowledge content exceeds maximum length of ${MAX_CONTENT_CHARS} characters`)
  }
  return cleaned
}

function cleanTags(tags: readonly string[] | undefined): readonly string[] {
  if (!tags) return Object.freeze([])
  if (!Array.isArray(tags)) throw new Error('Knowledge tags must be an array of strings')
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of tags) {
    if (typeof raw !== 'string') throw new Error('Knowledge tag must be a string')
    const normalized = raw.trim().toLowerCase()
    if (!normalized) continue
    if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(normalized)) {
      throw new Error(`Invalid knowledge tag: ${JSON.stringify(raw)}`)
    }
    if (!seen.has(normalized)) {
      seen.add(normalized)
      out.push(normalized)
      if (out.length > MAX_TAGS) throw new Error(`Knowledge record cannot have more than ${MAX_TAGS} tags`)
    }
  }
  return Object.freeze(out.sort())
}

function validateKind(kind: unknown): KnowledgeKind {
  if (typeof kind !== 'string' || !VALID_KINDS.has(kind as KnowledgeKind)) {
    throw new Error(`Invalid knowledge kind: ${JSON.stringify(kind)}`)
  }
  return kind as KnowledgeKind
}

function validateSource(source: unknown): KnowledgeSource {
  if (source === undefined) return 'user'
  if (typeof source !== 'string' || !VALID_SOURCES.has(source as KnowledgeSource)) {
    throw new Error(`Invalid knowledge source: ${JSON.stringify(source)}`)
  }
  return source as KnowledgeSource
}

function validateRecordId(id: string): string {
  const trimmed = id.trim()
  if (!/^know_[a-f0-9]{16}$/.test(trimmed)) {
    throw new Error(`Invalid knowledge record ID: ${JSON.stringify(id)}`)
  }
  return trimmed
}

function validateBackupId(backupId: string): string {
  const trimmed = backupId.trim()
  if (!/^backup_\d+_[a-f0-9]{8}$/.test(trimmed)) {
    throw new Error(`Invalid knowledge backup ID: ${JSON.stringify(backupId)}`)
  }
  return trimmed
}

function isInsideRoot(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate)
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel))
}

function toPosixRelative(root: string, target: string): string {
  return path.relative(root, target).split(path.sep).join('/')
}

function computeRecordHash(input: {
  kind: KnowledgeKind
  title: string
  content: string
  tags: readonly string[]
  fileRefPaths: readonly string[]
}): string {
  return crypto.createHash('sha256').update(canonicalJson({
    kind: input.kind,
    title: input.title,
    content: input.content,
    tags: [...input.tags].sort(),
    fileRefs: [...input.fileRefPaths].sort(),
  })).digest('hex')
}

function computeRecordsChecksum(records: readonly KnowledgeRecord[]): string {
  const sorted = [...records].sort((a, b) => a.id.localeCompare(b.id))
  return crypto.createHash('sha256').update(canonicalJson(sorted)).digest('hex')
}

function workspaceFingerprintFor(canonicalRoot: string): string {
  return crypto.createHash('sha256').update(canonicalRoot).digest('hex').slice(0, 16)
}

function tokenize(text: string): string[] {
  const lower = text.toLowerCase()
  const tokens = lower.match(/[a-z0-9][a-z0-9._-]{1,}/g) || []
  return tokens
}

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    const va = a[i]!
    const vb = b[i]!
    if (!Number.isFinite(va) || !Number.isFinite(vb)) return 0
    dot += va * vb
    normA += va * va
    normB += vb * vb
  }
  if (normA === 0 || normB === 0) return 0
  return dot / (Math.sqrt(normA) * Math.sqrt(normB))
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const tempPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`
  const body = `${JSON.stringify(data, null, 2)}\n`
  await fs.writeFile(tempPath, body, { encoding: 'utf8', mode: 0o600 })
  try {
    await fs.rename(tempPath, filePath)
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {})
    throw error
  }
}

async function resolveWorkspaceFileRef(canonicalRoot: string, rawPath: string, capturedAt: number): Promise<KnowledgeFileRef> {
  if (typeof rawPath !== 'string' || !rawPath.trim() || /[\u0000-\u001f\u007f]/.test(rawPath)) {
    throw new Error(`Invalid workspace file reference: ${JSON.stringify(rawPath)}`)
  }
  const candidate = path.resolve(canonicalRoot, rawPath.trim())
  if (!isInsideRoot(canonicalRoot, candidate)) {
    throw new Error(`Knowledge file reference escapes workspace root: ${rawPath}`)
  }
  let real: string
  try {
    real = await fs.realpath(candidate)
  } catch {
    throw new Error(`Knowledge file reference does not exist: ${rawPath}`)
  }
  if (!isInsideRoot(canonicalRoot, real)) {
    throw new Error(`Knowledge file reference symlink escapes workspace root: ${rawPath}`)
  }
  const stat = await fs.stat(real)
  if (!stat.isFile()) {
    throw new Error(`Knowledge file reference must point to a regular file: ${rawPath}`)
  }
  const bytes = await fs.readFile(real)
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
  return Object.freeze({
    path: toPosixRelative(canonicalRoot, real),
    sha256,
    capturedAt,
  })
}

async function checkFileRefHash(canonicalRoot: string, ref: KnowledgeFileRef): Promise<{ ok: boolean; reason?: string }> {
  const candidate = path.resolve(canonicalRoot, ref.path)
  if (!isInsideRoot(canonicalRoot, candidate)) return { ok: false, reason: 'path escaped workspace' }
  try {
    const real = await fs.realpath(candidate)
    if (!isInsideRoot(canonicalRoot, real)) return { ok: false, reason: 'symlink escaped workspace' }
    const stat = await fs.stat(real)
    if (!stat.isFile()) return { ok: false, reason: 'no longer a regular file' }
    const bytes = await fs.readFile(real)
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
    if (sha256 !== ref.sha256) return { ok: false, reason: 'file content changed' }
    return { ok: true }
  } catch {
    return { ok: false, reason: 'file missing or unreadable' }
  }
}

function validateImportedRecord(raw: unknown): KnowledgeRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Imported knowledge entry must be an object')
  }
  const obj = raw as Record<string, unknown>
  if (obj.origin !== 'durable') {
    throw new Error(`Refusing to import non-durable knowledge entry (origin=${JSON.stringify(obj.origin)}). Repository-derived facts are never persisted.`)
  }
  const id = validateRecordId(String(obj.id || ''))
  const version = typeof obj.version === 'number' && Number.isSafeInteger(obj.version) && obj.version >= 1 ? obj.version : 1
  const kind = validateKind(obj.kind)
  const title = cleanSingleLine(obj.title, 'title', MAX_TITLE_CHARS)
  const content = cleanContent(obj.content)
  assertNoSecrets(title, 'title')
  assertNoSecrets(content, 'content')
  const tags = cleanTags(obj.tags as readonly string[] | undefined)
  const status = typeof obj.status === 'string' && VALID_STATUSES.has(obj.status as KnowledgeStatus)
    ? (obj.status as KnowledgeStatus)
    : (() => { throw new Error(`Invalid knowledge status: ${JSON.stringify(obj.status)}`) })()

  const rawProv = obj.provenance
  if (!rawProv || typeof rawProv !== 'object' || Array.isArray(rawProv)) {
    throw new Error(`Knowledge entry ${id} is missing provenance metadata`)
  }
  const prov = rawProv as Record<string, unknown>
  const source = validateSource(prov.source)
  const author = cleanSingleLine(prov.author, 'provenance.author', 80)
  const createdAt = typeof prov.createdAt === 'number' && Number.isFinite(prov.createdAt) ? Math.floor(prov.createdAt) : Date.now()
  const updatedAt = typeof prov.updatedAt === 'number' && Number.isFinite(prov.updatedAt) ? Math.floor(prov.updatedAt) : createdAt
  const verifiedAt = typeof prov.verifiedAt === 'number' && Number.isFinite(prov.verifiedAt) ? Math.floor(prov.verifiedAt) : undefined
  const expiresAt = typeof prov.expiresAt === 'number' && Number.isFinite(prov.expiresAt) ? Math.floor(prov.expiresAt) : undefined

  const rawRefs = Array.isArray(prov.fileRefs) ? prov.fileRefs : []
  if (rawRefs.length > MAX_FILE_REFS) throw new Error(`Knowledge entry ${id} exceeds max fileRefs (${MAX_FILE_REFS})`)
  const fileRefs: KnowledgeFileRef[] = []
  for (const item of rawRefs) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`Knowledge entry ${id} has invalid fileRef`)
    const r = item as Record<string, unknown>
    const refPath = cleanSingleLine(r.path, 'fileRef.path', 512)
    if (path.isAbsolute(refPath) || refPath.split(/[\\/]/).includes('..')) {
      throw new Error(`Knowledge entry ${id} has unsafe fileRef path: ${refPath}`)
    }
    const sha256 = typeof r.sha256 === 'string' && /^[a-f0-9]{64}$/.test(r.sha256)
      ? r.sha256
      : (() => { throw new Error(`Knowledge entry ${id} has invalid fileRef sha256`) })()
    const capturedAt = typeof r.capturedAt === 'number' && Number.isFinite(r.capturedAt) ? Math.floor(r.capturedAt) : createdAt
    fileRefs.push(Object.freeze({ path: refPath, sha256, capturedAt }))
  }

  let invalidation: KnowledgeInvalidation | undefined
  if (obj.invalidation !== undefined) {
    if (!obj.invalidation || typeof obj.invalidation !== 'object' || Array.isArray(obj.invalidation)) {
      throw new Error(`Knowledge entry ${id} has invalid invalidation metadata`)
    }
    const inv = obj.invalidation as Record<string, unknown>
    const trigger = inv.trigger
    if (trigger !== 'manual' && trigger !== 'file-drift' && trigger !== 'ttl-expired' && trigger !== 'superseded') {
      throw new Error(`Knowledge entry ${id} has invalid invalidation trigger`)
    }
    invalidation = Object.freeze({
      reason: cleanSingleLine(inv.reason, 'invalidation.reason', 256),
      at: typeof inv.at === 'number' && Number.isFinite(inv.at) ? Math.floor(inv.at) : updatedAt,
      by: cleanSingleLine(inv.by, 'invalidation.by', 80),
      trigger,
      ...(typeof inv.supersededBy === 'string' && inv.supersededBy.trim() ? { supersededBy: validateRecordId(inv.supersededBy) } : {}),
      ...(Array.isArray(inv.driftedFiles) ? { driftedFiles: Object.freeze(inv.driftedFiles.map(f => cleanSingleLine(f, 'driftedFile', 512))) } : {}),
    })
  }

  const contentHash = computeRecordHash({
    kind,
    title,
    content,
    tags,
    fileRefPaths: fileRefs.map(ref => ref.path),
  })

  return Object.freeze({
    id,
    version,
    origin: 'durable' as const,
    kind,
    title,
    content,
    tags,
    status,
    provenance: Object.freeze({
      source,
      author,
      ...(typeof prov.sessionId === 'string' && prov.sessionId.trim() ? { sessionId: cleanSingleLine(prov.sessionId, 'sessionId', 128) } : {}),
      ...(typeof prov.turnId === 'string' && prov.turnId.trim() ? { turnId: cleanSingleLine(prov.turnId, 'turnId', 128) } : {}),
      createdAt,
      updatedAt,
      ...(verifiedAt !== undefined ? { verifiedAt } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      fileRefs: Object.freeze(fileRefs),
    }),
    ...(invalidation ? { invalidation } : {}),
    contentHash,
  })
}

/**
 * Single authoritative owner of workspace-scoped durable project knowledge.
 *
 * - Durable user/project knowledge lives in `.termagent/knowledge/store.json`.
 * - Repository-derived facts (e.g. AGENTS.md / TERMAGENT.md) are never persisted
 *   into this store and are exposed only through `collectDerivedRepoFacts()`.
 * - All mutations use cross-process locking + atomic temp-file renames.
 * - Optional semantic retrieval plugs in via `KnowledgeEmbeddingProvider` without
 *   coupling durable storage to any vector database.
 */
export class ProjectKnowledgeStore {
  readonly workspaceRoot: string
  readonly storageDir: string
  readonly storePath: string
  readonly backupsDir: string
  readonly lockPath: string

  constructor(workspaceRoot: string) {
    this.workspaceRoot = path.resolve(workspaceRoot)
    this.storageDir = path.join(this.workspaceRoot, '.termagent', 'knowledge')
    this.storePath = path.join(this.storageDir, 'store.json')
    this.backupsDir = path.join(this.storageDir, 'backups')
    this.lockPath = path.join(this.storageDir, 'store.lock')
  }

  private async canonicalRoot(): Promise<string> {
    return fs.realpath(this.workspaceRoot).catch(() => this.workspaceRoot)
  }

  private async withLock<T>(operation: string, fn: () => Promise<T>): Promise<T> {
    await fs.mkdir(this.storageDir, { recursive: true, mode: 0o700 })
    const lease = await acquireProcessLock(this.lockPath, { operation, waitMs: 15_000 })
    try {
      return await fn()
    } finally {
      await releaseProcessLock(lease)
    }
  }

  private async readStoreUnlocked(): Promise<KnowledgeStoreFile> {
    const root = await this.canonicalRoot()
    const fingerprint = workspaceFingerprintFor(root)
    try {
      const raw = await fs.readFile(this.storePath, 'utf8')
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== PROJECT_KNOWLEDGE_SCHEMA_VERSION || !Array.isArray(parsed.records)) {
        throw new Error('Corrupt project knowledge store schema')
      }
      const records = parsed.records.map(entry => validateImportedRecord(entry))
      return {
        schemaVersion: PROJECT_KNOWLEDGE_SCHEMA_VERSION,
        workspaceFingerprint: typeof parsed.workspaceFingerprint === 'string' ? parsed.workspaceFingerprint : fingerprint,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
        records,
      }
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') {
        return {
          schemaVersion: PROJECT_KNOWLEDGE_SCHEMA_VERSION,
          workspaceFingerprint: fingerprint,
          updatedAt: 0,
          records: [],
        }
      }
      throw error
    }
  }

  private async writeStoreUnlocked(records: readonly KnowledgeRecord[], now: number): Promise<KnowledgeStoreFile> {
    const root = await this.canonicalRoot()
    const file: KnowledgeStoreFile = {
      schemaVersion: PROJECT_KNOWLEDGE_SCHEMA_VERSION,
      workspaceFingerprint: workspaceFingerprintFor(root),
      updatedAt: now,
      records: [...records].sort((a, b) => a.id.localeCompare(b.id)),
    }
    await atomicWriteJson(this.storePath, file)
    return file
  }

  async list(options: { includeStale?: boolean; includeInvalidated?: boolean; kinds?: readonly KnowledgeKind[] } = {}): Promise<readonly KnowledgeRecord[]> {
    const store = await this.readStoreUnlocked()
    const kindSet = options.kinds?.length ? new Set(options.kinds) : undefined
    return store.records.filter(record => {
      if (kindSet && !kindSet.has(record.kind)) return false
      if (record.status === 'invalidated' && !options.includeInvalidated) return false
      if (record.status === 'stale' && options.includeStale === false) return false
      return true
    })
  }

  async get(id: string): Promise<KnowledgeRecord | undefined> {
    const cleanId = validateRecordId(id)
    const store = await this.readStoreUnlocked()
    return store.records.find(record => record.id === cleanId)
  }

  /**
   * Save or update a durable project-knowledge record.
   * Explicitly rejects repository-derived facts and secret-bearing payloads.
   */
  async save(input: SaveKnowledgeInput, now = Date.now()): Promise<KnowledgeRecord> {
    if (input.origin && input.origin !== 'durable') {
      throw new Error('Repository-derived facts cannot be saved into the durable project-knowledge store.')
    }
    const kind = validateKind(input.kind)
    const title = cleanSingleLine(input.title, 'title', MAX_TITLE_CHARS)
    const content = cleanContent(input.content)
    assertNoSecrets(title, 'title')
    assertNoSecrets(content, 'content')
    const tags = cleanTags(input.tags)
    const source = validateSource(input.source)
    const author = cleanSingleLine(input.author || source, 'author', 80)
    if (input.expiresAt !== undefined && (!Number.isFinite(input.expiresAt) || input.expiresAt <= now)) {
      throw new Error('Knowledge expiresAt must be a future timestamp')
    }

    const root = await this.canonicalRoot()
    const rawRefs = input.fileRefs || []
    if (rawRefs.length > MAX_FILE_REFS) {
      throw new Error(`Knowledge record cannot reference more than ${MAX_FILE_REFS} files`)
    }
    const resolvedRefs: KnowledgeFileRef[] = []
    const seenPaths = new Set<string>()
    for (const ref of rawRefs) {
      const resolved = await resolveWorkspaceFileRef(root, ref, now)
      if (!seenPaths.has(resolved.path)) {
        seenPaths.add(resolved.path)
        resolvedRefs.push(resolved)
      }
    }
    resolvedRefs.sort((a, b) => a.path.localeCompare(b.path))

    return this.withLock('knowledge-save', async () => {
      const store = await this.readStoreUnlocked()
      const normalizedTitleKey = title.toLowerCase()
      const existing = input.id
        ? store.records.find(r => r.id === validateRecordId(input.id!))
        : input.dedupeByTitle
          ? store.records.find(r => r.status === 'active' && r.kind === kind && r.title.toLowerCase() === normalizedTitleKey)
          : undefined
      if (!existing && store.records.length >= MAX_RECORDS) {
        throw new Error(`Project knowledge store reached the maximum limit of ${MAX_RECORDS} records`)
      }

      const id = existing ? existing.id : (input.id ? validateRecordId(input.id) : `know_${crypto.randomBytes(8).toString('hex')}`)
      const contentHash = computeRecordHash({
        kind,
        title,
        content,
        tags,
        fileRefPaths: resolvedRefs.map(r => r.path),
      })

      const record: KnowledgeRecord = Object.freeze({
        id,
        version: existing ? existing.version + 1 : 1,
        origin: 'durable',
        kind,
        title,
        content,
        tags,
        status: 'active',
        provenance: Object.freeze({
          source,
          author,
          ...(input.sessionId ? { sessionId: cleanSingleLine(input.sessionId, 'sessionId', 128) } : {}),
          ...(input.turnId ? { turnId: cleanSingleLine(input.turnId, 'turnId', 128) } : {}),
          createdAt: existing ? existing.provenance.createdAt : now,
          updatedAt: now,
          verifiedAt: now,
          ...(input.expiresAt !== undefined ? { expiresAt: Math.floor(input.expiresAt) } : {}),
          fileRefs: Object.freeze(resolvedRefs),
        }),
        contentHash,
      })

      const next = existing
        ? store.records.map(r => (r.id === id ? record : r))
        : [...store.records, record]
      await this.writeStoreUnlocked(next, now)
      return record
    })
  }

  /**
   * Explicitly invalidate a durable record without erasing its audit history.
   */
  async invalidate(
    id: string,
    options: { reason: string; by?: string; supersededBy?: string; now?: number },
  ): Promise<KnowledgeRecord> {
    const cleanId = validateRecordId(id)
    const reason = cleanSingleLine(options.reason, 'invalidation reason', 256)
    const by = cleanSingleLine(options.by || 'user', 'invalidation actor', 80)
    const supersededBy = options.supersededBy ? validateRecordId(options.supersededBy) : undefined
    const now = options.now ?? Date.now()

    return this.withLock('knowledge-invalidate', async () => {
      const store = await this.readStoreUnlocked()
      const existing = store.records.find(r => r.id === cleanId)
      if (!existing) throw new Error(`Knowledge record not found: ${cleanId}`)
      const updated: KnowledgeRecord = Object.freeze({
        ...existing,
        version: existing.version + 1,
        status: 'invalidated',
        provenance: Object.freeze({ ...existing.provenance, updatedAt: now }),
        invalidation: Object.freeze({
          reason,
          at: now,
          by,
          trigger: supersededBy ? 'superseded' : 'manual',
          ...(supersededBy ? { supersededBy } : {}),
        }),
      })
      await this.writeStoreUnlocked(store.records.map(r => (r.id === cleanId ? updated : r)), now)
      return updated
    })
  }

  /**
   * Re-verify a record, optionally refreshing its workspace file hashes to clear staleness.
   */
  async verify(
    id: string,
    options: { by?: string; refreshFileRefs?: boolean; now?: number } = {},
  ): Promise<KnowledgeRecord> {
    const cleanId = validateRecordId(id)
    const now = options.now ?? Date.now()
    const root = await this.canonicalRoot()

    return this.withLock('knowledge-verify', async () => {
      const store = await this.readStoreUnlocked()
      const existing = store.records.find(r => r.id === cleanId)
      if (!existing) throw new Error(`Knowledge record not found: ${cleanId}`)
      if (existing.status === 'invalidated') {
        throw new Error(`Cannot re-verify invalidated knowledge record ${cleanId}; create a superseding record instead.`)
      }

      const nextRefs: KnowledgeFileRef[] = []
      for (const ref of existing.provenance.fileRefs) {
        if (options.refreshFileRefs) {
          nextRefs.push(await resolveWorkspaceFileRef(root, ref.path, now))
        } else {
          const check = await checkFileRefHash(root, ref)
          if (!check.ok) {
            throw new Error(`Cannot verify ${cleanId}: referenced file "${ref.path}" failed check (${check.reason}). Pass refreshFileRefs=true to accept the new file state.`)
          }
          nextRefs.push(ref)
        }
      }

      const updated: KnowledgeRecord = Object.freeze({
        id: existing.id,
        version: existing.version + 1,
        origin: 'durable',
        kind: existing.kind,
        title: existing.title,
        content: existing.content,
        tags: existing.tags,
        status: 'active',
        provenance: Object.freeze({
          ...existing.provenance,
          updatedAt: now,
          verifiedAt: now,
          fileRefs: Object.freeze(nextRefs),
        }),
        contentHash: existing.contentHash,
      })
      await this.writeStoreUnlocked(store.records.map(r => (r.id === cleanId ? updated : r)), now)
      return updated
    })
  }

  /**
   * Evaluate TTL expiration and file-reference hash drift across all active records.
   * Marks drifted or expired records as `stale` with explicit invalidation provenance.
   */
  async checkInvalidations(now = Date.now()): Promise<KnowledgeInvalidationReport> {
    const root = await this.canonicalRoot()
    return this.withLock('knowledge-check-invalidations', async () => {
      const store = await this.readStoreUnlocked()
      const markedStale: Array<{ id: string; trigger: 'file-drift' | 'ttl-expired'; reason: string; driftedFiles?: readonly string[] }> = []
      let unchanged = 0
      let changed = false

      const nextRecords = await Promise.all(store.records.map(async record => {
        if (record.status !== 'active') {
          unchanged += 1
          return record
        }
        if (record.provenance.expiresAt !== undefined && record.provenance.expiresAt <= now) {
          const reason = `Record expired at ${new Date(record.provenance.expiresAt).toISOString()}`
          markedStale.push({ id: record.id, trigger: 'ttl-expired', reason })
          changed = true
          return Object.freeze({
            ...record,
            version: record.version + 1,
            status: 'stale' as const,
            provenance: Object.freeze({ ...record.provenance, updatedAt: now }),
            invalidation: Object.freeze({
              reason,
              at: now,
              by: 'system:invalidation',
              trigger: 'ttl-expired' as const,
            }),
          })
        }
        if (record.provenance.fileRefs.length > 0) {
          const drifted: string[] = []
          for (const ref of record.provenance.fileRefs) {
            const check = await checkFileRefHash(root, ref)
            if (!check.ok) drifted.push(`${ref.path} (${check.reason})`)
          }
          if (drifted.length > 0) {
            const reason = `Referenced workspace files changed: ${drifted.join(', ')}`
            markedStale.push({ id: record.id, trigger: 'file-drift', reason, driftedFiles: drifted })
            changed = true
            return Object.freeze({
              ...record,
              version: record.version + 1,
              status: 'stale' as const,
              provenance: Object.freeze({ ...record.provenance, updatedAt: now }),
              invalidation: Object.freeze({
                reason,
                at: now,
                by: 'system:invalidation',
                trigger: 'file-drift' as const,
                driftedFiles: Object.freeze(drifted),
              }),
            })
          }
        }
        unchanged += 1
        return record
      }))

      if (changed) {
        await this.writeStoreUnlocked(nextRecords, now)
      }
      return {
        checked: store.records.length,
        markedStale,
        unchanged,
      }
    })
  }

  /**
   * Search durable project knowledge using zero-dependency BM25 lexical scoring
   * and an optional pluggable embedding/vector provider. If the optional embedder
   * is absent or fails, search degrades cleanly to lexical retrieval.
   */
  async search(options: KnowledgeSearchOptions): Promise<KnowledgeSearchResult> {
    if (options.checkDrift) {
      await this.checkInvalidations(options.now ?? Date.now())
    }
    const candidates = await this.list({
      includeStale: options.includeStale ?? true,
      includeInvalidated: options.includeInvalidated ?? false,
      kinds: options.kinds,
    })
    const tagFilter = options.tags?.length ? new Set(options.tags.map(t => t.trim().toLowerCase())) : undefined
    const filtered = tagFilter
      ? candidates.filter(record => record.tags.some(tag => tagFilter.has(tag)))
      : [...candidates]

    const queryText = String(options.query || '').trim()
    const queryTerms = [...new Set(tokenize(queryText))]
    const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 10)))

    if (filtered.length === 0) {
      return { retrievalMode: 'lexical', hits: [], totalExamined: 0 }
    }

    // Compute corpus document frequencies for BM25-like lexical scoring
    const docTokens = filtered.map(record => {
      const titleTokens = tokenize(record.title)
      const tagTokens = record.tags.flatMap(tag => tokenize(tag))
      const bodyTokens = tokenize(record.content)
      const all = new Set([...titleTokens, ...tagTokens, ...bodyTokens])
      return { record, titleTokens, tagTokens, bodyTokens, all }
    })

    const docFreq = new Map<string, number>()
    for (const term of queryTerms) {
      let df = 0
      for (const doc of docTokens) if (doc.all.has(term)) df += 1
      docFreq.set(term, df)
    }

    const avgBodyLen = docTokens.reduce((sum, d) => sum + d.bodyTokens.length, 0) / Math.max(1, docTokens.length)
    const lexicalScores = new Map<string, { score: number; matched: string[] }>()

    for (const doc of docTokens) {
      if (queryTerms.length === 0) {
        lexicalScores.set(doc.record.id, { score: 0.1, matched: [] })
        continue
      }
      let score = 0
      const matched: string[] = []
      const titleCounts = countTerms(doc.titleTokens)
      const tagCounts = countTerms(doc.tagTokens)
      const bodyCounts = countTerms(doc.bodyTokens)
      const k1 = 1.2
      const b = 0.75
      const dlNorm = 1 - b + b * (doc.bodyTokens.length / Math.max(1, avgBodyLen))

      for (const term of queryTerms) {
        const df = docFreq.get(term) || 0
        if (df === 0) continue
        const idf = Math.log(1 + (filtered.length - df + 0.5) / (df + 0.5))
        const tfTitle = titleCounts.get(term) || 0
        const tfTag = tagCounts.get(term) || 0
        const tfBody = bodyCounts.get(term) || 0
        const weightedTf = tfTitle * 3.0 + tfTag * 2.5 + tfBody
        if (weightedTf > 0) {
          matched.push(term)
          score += idf * ((weightedTf * (k1 + 1)) / (weightedTf + k1 * dlNorm))
        }
      }
      lexicalScores.set(doc.record.id, { score, matched })
    }

    // Optional pluggable semantic/vector scoring
    let retrievalMode: 'lexical' | 'hybrid' = 'lexical'
    let degradedReason: string | undefined
    const semanticScores = new Map<string, number>()

    if (options.embedder && queryText) {
      try {
        const texts = [queryText, ...filtered.map(r => `${r.title}\n${r.tags.join(' ')}\n${r.content}`)]
        const vectors = await options.embedder.embed(texts, options.signal)
        if (!Array.isArray(vectors) || vectors.length !== texts.length) {
          throw new Error('Embedding provider returned unexpected vector count')
        }
        const queryVec = vectors[0]!
        for (let i = 0; i < filtered.length; i++) {
          const sim = Math.max(0, cosineSimilarity(queryVec, vectors[i + 1]!))
          semanticScores.set(filtered[i]!.id, sim)
        }
        retrievalMode = 'hybrid'
      } catch (error) {
        degradedReason = error instanceof Error ? error.message : String(error)
      }
    }

    // Normalize lexical scores to [0, 1] when combining with cosine similarity
    const maxLex = Math.max(0.0001, ...[...lexicalScores.values()].map(v => v.score))
    const hits: KnowledgeSearchHit[] = []

    for (const record of filtered) {
      const lex = lexicalScores.get(record.id) || { score: 0, matched: [] }
      const sem = semanticScores.get(record.id)
      const normLex = lex.score > 0 ? lex.score / maxLex : 0
      let combined = retrievalMode === 'hybrid'
        ? (0.45 * normLex + 0.55 * (sem ?? 0))
        : lex.score

      // Deprioritize stale records slightly so fresh active knowledge ranks first
      if (record.status === 'stale') combined *= 0.65

      if (queryTerms.length === 0 || lex.score > 0 || (sem !== undefined && sem >= 0.25)) {
        hits.push(Object.freeze({
          record,
          score: Number(combined.toFixed(6)),
          lexicalScore: Number(lex.score.toFixed(6)),
          ...(sem !== undefined ? { semanticScore: Number(sem.toFixed(6)) } : {}),
          matchedTerms: Object.freeze(lex.matched),
        }))
      }
    }

    hits.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      if (b.record.provenance.updatedAt !== a.record.provenance.updatedAt) {
        return b.record.provenance.updatedAt - a.record.provenance.updatedAt
      }
      return a.record.id.localeCompare(b.record.id)
    })

    return {
      retrievalMode,
      ...(options.embedder ? { embedderId: options.embedder.id } : {}),
      ...(degradedReason ? { degradedReason } : {}),
      hits: hits.slice(0, limit),
      totalExamined: filtered.length,
    }
  }

  /**
   * Collect live repository-derived facts (e.g. AGENTS.md / TERMAGENT.md).
   * Explicitly tagged `origin: 'repo-derived'` and never written to durable storage.
   */
  async collectDerivedRepoFacts(now = Date.now()): Promise<readonly DerivedRepoFact[]> {
    const loaded = await loadInstructionFiles(this.workspaceRoot, { maxBytes: 32 * 1024, maxFileBytes: 8 * 1024 })
    return loaded.files.map(file => Object.freeze({
      id: `derived_${file.sha256.slice(0, 16)}`,
      origin: 'repo-derived' as const,
      sourcePath: file.relativePath,
      scope: file.scope,
      sha256: file.sha256,
      excerpt: file.content.slice(0, 400),
      observedAt: now,
    }))
  }

  /**
   * Produce an inspectable, checksum-verified export bundle of durable knowledge.
   */
  async exportKnowledge(options: { includeInvalidated?: boolean; now?: number } = {}): Promise<KnowledgeExportBundle> {
    const now = options.now ?? Date.now()
    const store = await this.readStoreUnlocked()
    const records = store.records.filter(r => options.includeInvalidated || r.status !== 'invalidated')
    const sorted = [...records].sort((a, b) => a.id.localeCompare(b.id))
    return Object.freeze({
      format: PROJECT_KNOWLEDGE_EXPORT_FORMAT,
      schemaVersion: PROJECT_KNOWLEDGE_SCHEMA_VERSION,
      exportedAt: now,
      workspaceFingerprint: store.workspaceFingerprint,
      recordCount: sorted.length,
      checksum: computeRecordsChecksum(sorted),
      records: Object.freeze(sorted),
    })
  }

  /**
   * Import an inspectable export bundle with dry-run diff preview and an automatic
   * pre-import backup snapshot so every import is reversible via `rollbackImport()`.
   */
  async importKnowledge(bundle: unknown, options: KnowledgeImportOptions = {}): Promise<KnowledgeImportResult> {
    if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
      throw new Error('Knowledge import bundle must be an object')
    }
    const raw = bundle as Record<string, unknown>
    if (raw.format !== PROJECT_KNOWLEDGE_EXPORT_FORMAT || raw.schemaVersion !== PROJECT_KNOWLEDGE_SCHEMA_VERSION) {
      throw new Error(`Unsupported knowledge export format: ${JSON.stringify(raw.format)}`)
    }
    if (!Array.isArray(raw.records)) {
      throw new Error('Knowledge import bundle must contain a records array')
    }
    if (raw.records.length > MAX_RECORDS) {
      throw new Error(`Knowledge import bundle exceeds maximum record limit (${MAX_RECORDS})`)
    }

    const incoming = raw.records.map(entry => validateImportedRecord(entry))
    const expectedChecksum = computeRecordsChecksum(incoming)
    if (typeof raw.checksum === 'string' && raw.checksum !== expectedChecksum) {
      throw new Error('Knowledge import bundle checksum mismatch; the file may have been corrupted or tampered with.')
    }

    const mode: 'merge' | 'replace' = options.mode === 'replace' ? 'replace' : 'merge'
    const dryRun = options.dryRun === true
    const now = options.now ?? Date.now()
    const actor = cleanSingleLine(options.actor || 'import', 'import actor', 80)

    return this.withLock('knowledge-import', async () => {
      const store = await this.readStoreUnlocked()
      const currentMap = new Map(store.records.map(r => [r.id, r]))
      const incomingMap = new Map(incoming.map(r => [r.id, r]))

      const added: string[] = []
      const updated: string[] = []
      const unchanged: string[] = []
      const removed: string[] = []

      const nextMap = new Map<string, KnowledgeRecord>(mode === 'merge' ? currentMap : [])

      for (const [id, record] of incomingMap.entries()) {
        const existing = currentMap.get(id)
        if (!existing) {
          added.push(id)
          nextMap.set(id, record)
        } else if (existing.contentHash === record.contentHash && existing.status === record.status) {
          unchanged.push(id)
          nextMap.set(id, existing)
        } else {
          updated.push(id)
          nextMap.set(id, Object.freeze({
            ...record,
            version: Math.max(existing.version, record.version) + 1,
            provenance: Object.freeze({ ...record.provenance, updatedAt: now }),
          }))
        }
      }

      if (mode === 'replace') {
        for (const id of currentMap.keys()) {
          if (!incomingMap.has(id)) removed.push(id)
        }
      }

      if (nextMap.size > MAX_RECORDS) {
        throw new Error(`Merged project knowledge would exceed maximum limit of ${MAX_RECORDS} records`)
      }

      if (dryRun) {
        return {
          dryRun: true,
          mode,
          added: added.sort(),
          updated: updated.sort(),
          unchanged: unchanged.sort(),
          removed: removed.sort(),
          totalAfter: nextMap.size,
        }
      }

      const backupId = `backup_${now}_${crypto.randomBytes(4).toString('hex')}`
      const backupPayload = {
        backupId,
        createdAt: now,
        reason: `Pre-import snapshot (${mode} by ${actor})`,
        store,
      }
      await atomicWriteJson(path.join(this.backupsDir, `${backupId}.json`), backupPayload)
      await this.pruneBackupsUnlocked()

      await this.writeStoreUnlocked([...nextMap.values()], now)
      return {
        dryRun: false,
        mode,
        backupId,
        added: added.sort(),
        updated: updated.sort(),
        unchanged: unchanged.sort(),
        removed: removed.sort(),
        totalAfter: nextMap.size,
      }
    })
  }

  async listBackups(): Promise<readonly KnowledgeBackupSummary[]> {
    try {
      const files = await fs.readdir(this.backupsDir)
      const summaries: KnowledgeBackupSummary[] = []
      for (const file of files) {
        if (!file.endsWith('.json')) continue
        try {
          const raw = JSON.parse(await fs.readFile(path.join(this.backupsDir, file), 'utf8')) as Record<string, unknown>
          if (typeof raw.backupId !== 'string' || !raw.store || typeof raw.store !== 'object') continue
          const st = raw.store as { records?: unknown[] }
          summaries.push(Object.freeze({
            backupId: raw.backupId,
            createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
            reason: typeof raw.reason === 'string' ? raw.reason : 'backup',
            recordCount: Array.isArray(st.records) ? st.records.length : 0,
          }))
        } catch {
          // Ignore unreadable backup files during listing
        }
      }
      return summaries.sort((a, b) => b.createdAt - a.createdAt)
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return []
      throw error
    }
  }

  /**
   * Atomically roll back the durable knowledge store to a pre-import backup snapshot.
   */
  async rollbackImport(backupId: string, now = Date.now()): Promise<{ restoredBackupId: string; recordCount: number }> {
    const cleanBackupId = validateBackupId(backupId)
    return this.withLock('knowledge-rollback', async () => {
      const backupFile = path.join(this.backupsDir, `${cleanBackupId}.json`)
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(await fs.readFile(backupFile, 'utf8')) as Record<string, unknown>
      } catch {
        throw new Error(`Knowledge backup not found: ${cleanBackupId}`)
      }
      const st = parsed.store as { records?: unknown[] } | undefined
      if (!st || !Array.isArray(st.records)) {
        throw new Error(`Knowledge backup ${cleanBackupId} is corrupt`)
      }
      const validated = st.records.map(entry => validateImportedRecord(entry))
      await this.writeStoreUnlocked(validated, now)
      return { restoredBackupId: cleanBackupId, recordCount: validated.length }
    })
  }

  private async pruneBackupsUnlocked(): Promise<void> {
    const backups = await this.listBackups()
    for (const stale of backups.slice(MAX_BACKUPS)) {
      await fs.rm(path.join(this.backupsDir, `${stale.backupId}.json`), { force: true }).catch(() => {})
    }
  }
}

function countTerms(tokens: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const token of tokens) {
    counts.set(token, (counts.get(token) || 0) + 1)
  }
  return counts
}

/**
 * Bounded head+tail truncation for long knowledge entries, adapted from
 * OpenCode `packages/core/src/plugin/home-memory.ts` (`cut()`).
 */
export function truncateKnowledgeText(text: string, maxChars = 1600): string {
  const limit = Math.max(80, Math.floor(maxChars))
  if (text.length <= limit) return text
  const head = Math.floor(limit * 0.4)
  const tail = Math.max(20, limit - head - 7)
  return `${text.slice(0, head)}\n[cut]\n${text.slice(-tail)}`
}

/**
 * Format active durable project-knowledge records into a bounded,
 * provenance-labeled prompt context block.
 */
export function formatKnowledgeContext(
  records: readonly KnowledgeRecord[],
  options: { maxTotalChars?: number; maxEntryChars?: number } = {},
): string {
  const maxTotal = Math.max(200, Math.floor(options.maxTotalChars ?? 8000))
  const maxEntry = Math.max(80, Math.floor(options.maxEntryChars ?? 1200))
  const lines: string[] = []
  let used = 0
  for (const record of records) {
    if (record.status !== 'active') continue
    const body = truncateKnowledgeText(record.content, maxEntry)
    const tagSuffix = record.tags.length ? ` [${record.tags.join(', ')}]` : ''
    const block = `- (${record.kind}) ${record.title}${tagSuffix} [id=${record.id}, source=${record.provenance.source}]: ${body}`
    if (used + block.length + 1 > maxTotal && lines.length > 0) break
    lines.push(block)
    used += block.length + 1
  }
  return lines.join('\n')
}
