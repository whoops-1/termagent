import crypto from 'node:crypto'
import { resolveRuntimeStateRoot } from '../runtime/state-root.js'
import os from 'node:os'
import path from 'node:path'
import { promises as fs } from 'node:fs'

export type ProviderCredentialStatus = 'active' | 'expired' | 'revoked'
export type ProviderCredentialAuditAction = 'created' | 'updated' | 'refreshed' | 'activated' | 'revoked' | 'removed'
export type ProviderCredentialActor =
  | { type: 'local' }
  | { type: 'legacy-token' }
  | { type: 'device'; id: string }

export interface ProviderCredentialAuditRecord {
  id: string
  at: number
  action: ProviderCredentialAuditAction
  credentialId: string
  providerId: string
  accountId: string
  actor: ProviderCredentialActor
  changedFields?: Array<'label' | 'expiresAt'>
}

export interface ProviderCredentialAccount {
  id: string
  providerId: string
  accountId: string
  label: string
  type: 'api-key' | 'oauth'
  scopes?: string[]
  tokenType?: 'Bearer'
  createdAt: number
  updatedAt: number
  expiresAt?: number
  revokedAt?: number
  status: ProviderCredentialStatus
}

interface StoredProviderCredential extends Omit<ProviderCredentialAccount, 'status'> {
  /** API key or OAuth access token. Never included in public projections. */
  value: string
  /** OAuth-only rotating secret. */
  refreshToken?: string
}

interface CredentialStoreFile {
  version: 3
  credentials: StoredProviderCredential[]
  audit: ProviderCredentialAuditRecord[]
}

const STORE_VERSION = 3 as const
const MAX_AUDIT_RECORDS = 500
const MAX_SECRET_LENGTH = 16_384
const MAX_LABEL_LENGTH = 80
const lockQueues = new Map<string, Promise<void>>()
const refreshLockQueues = new Map<string, Promise<void>>()

function homeDir(): string {
  return process.env.HOME || os.homedir()
}

export function getProviderCredentialStorePath(home = homeDir()): string {
  return path.join(resolveRuntimeStateRoot({ homeDir: home }), 'credentials.json')
}

function validateProviderId(value: string): string {
  const normalized = String(value || '').trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/.test(normalized)) {
    throw new Error('Provider credential requires a valid provider identity')
  }
  return normalized
}

function validateLabel(value: string): string {
  const normalized = String(value || '').trim()
  if (!normalized || normalized.length > MAX_LABEL_LENGTH || /[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new Error(`Credential label must contain 1-${MAX_LABEL_LENGTH} printable characters`)
  }
  return normalized
}

function validateSecret(value: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_SECRET_LENGTH) {
    throw new Error(`Provider credential secret must contain 1-${MAX_SECRET_LENGTH} characters`)
  }
  return value
}

function decodeStore(value: unknown): CredentialStoreFile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Provider credential store is malformed')
  const store = value as { version?: number; credentials?: unknown; audit?: unknown }
  if (![1, 2, STORE_VERSION].includes(Number(store.version)) || !Array.isArray(store.credentials)) {
    throw new Error('Unsupported provider credential store version')
  }
  const ids = new Set<string>()
  const credentials: StoredProviderCredential[] = []
  for (const item of store.credentials) {
    if (!item || typeof item !== 'object') throw new Error('Provider credential store contains an invalid record')
    const record = item as StoredProviderCredential
    if (!/^cred_[a-f0-9]{32}$/i.test(record.id) || ids.has(record.id)) throw new Error('Provider credential store contains an invalid or duplicate reference')
    if (typeof record.accountId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/.test(record.accountId)) throw new Error(`Credential ${record.id} has an invalid account reference`)
    validateProviderId(record.providerId)
    validateLabel(record.label)
    validateSecret(record.value)
    const type = record.type ?? 'api-key'
    if (!['api-key', 'oauth'].includes(type) || !Number.isSafeInteger(record.createdAt) || !Number.isSafeInteger(record.updatedAt)) {
      throw new Error(`Credential ${record.id} has an unsupported record shape`)
    }
    if (type === 'oauth') {
      if (record.refreshToken !== undefined) validateSecret(record.refreshToken)
      if (record.tokenType !== undefined && record.tokenType !== 'Bearer') throw new Error(`Credential ${record.id} has an unsupported OAuth token type`)
      if (record.scopes !== undefined && (!Array.isArray(record.scopes) || record.scopes.length > 128 || record.scopes.some(scope => typeof scope !== 'string' || scope.length > 256))) throw new Error(`Credential ${record.id} has invalid OAuth scopes`)
      record.type = 'oauth'
    } else {
      if (record.refreshToken !== undefined || record.scopes !== undefined || record.tokenType !== undefined) throw new Error(`Credential ${record.id} has OAuth fields on an API-key record`)
      record.type = 'api-key'
    }
    if (record.expiresAt !== undefined && !Number.isSafeInteger(record.expiresAt)) throw new Error(`Credential ${record.id} has an invalid expiry`)
    if (record.revokedAt !== undefined && !Number.isSafeInteger(record.revokedAt)) throw new Error(`Credential ${record.id} has an invalid revocation timestamp`)
    ids.add(record.id)
    credentials.push({ ...record })
  }
  const audit: ProviderCredentialAuditRecord[] = []
  if (Number(store.version) >= 2 && store.audit !== undefined) {
    if (!Array.isArray(store.audit)) throw new Error('Provider credential audit log is malformed')
    for (const item of store.audit) {
      if (!item || typeof item !== 'object') throw new Error('Provider credential audit log contains an invalid record')
      const record = item as ProviderCredentialAuditRecord
      if (!/^paud_[a-f0-9]{32}$/i.test(record.id) || !Number.isSafeInteger(record.at)) throw new Error('Provider credential audit record has an invalid identity or timestamp')
      if (!['created', 'updated', 'refreshed', 'activated', 'revoked', 'removed'].includes(record.action)) throw new Error('Provider credential audit record has an invalid action')
      if (!/^cred_[a-f0-9]{32}$/i.test(record.credentialId)) throw new Error('Provider credential audit record has an invalid credential reference')
      validateProviderId(record.providerId)
      if (typeof record.accountId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/.test(record.accountId)) throw new Error('Provider credential audit record has an invalid account reference')
      if (!record.actor || !['local', 'legacy-token', 'device'].includes(record.actor.type)) throw new Error('Provider credential audit record has an invalid actor')
      if (record.actor.type === 'device' && (typeof record.actor.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(record.actor.id))) throw new Error('Provider credential audit record has an invalid actor reference')
      if (record.changedFields !== undefined && (!Array.isArray(record.changedFields) || record.changedFields.some(field => field !== 'label' && field !== 'expiresAt'))) throw new Error('Provider credential audit record has invalid changed fields')
      const actor = record.actor.type === 'device'
        ? { type: 'device' as const, id: record.actor.id }
        : { type: record.actor.type as 'local' | 'legacy-token' }
      audit.push({
        id: record.id,
        at: record.at,
        action: record.action,
        credentialId: record.credentialId,
        providerId: record.providerId,
        accountId: record.accountId,
        actor,
        ...(record.changedFields ? { changedFields: [...new Set(record.changedFields)] } : {}),
      })
    }
  }
  return { version: STORE_VERSION, credentials, audit: audit.slice(-MAX_AUDIT_RECORDS) }
}

function publicRecord(record: StoredProviderCredential, now = Date.now()): ProviderCredentialAccount {
  const status: ProviderCredentialStatus = record.revokedAt !== undefined
    ? 'revoked'
    : record.expiresAt !== undefined && record.expiresAt <= now ? 'expired' : 'active'
  const { value: _secret, refreshToken: _refreshSecret, ...metadata } = record
  return { ...metadata, ...(record.scopes ? { scopes: [...record.scopes] } : {}), status }
}

async function ensurePrivateDirectory(directory: string): Promise<void> {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  const stat = await fs.lstat(directory)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Provider credential directory must be a real directory')
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new Error('Provider credential directory is not owned by the current user')
  if (process.platform !== 'win32') await fs.chmod(directory, 0o700)
}

async function readStoreFile(file: string): Promise<CredentialStoreFile> {
  await ensurePrivateDirectory(path.dirname(file))
  let stat
  try { stat = await fs.lstat(file) }
  catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return { version: STORE_VERSION, credentials: [], audit: [] }
    throw error
  }
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Provider credential store must be a regular file, not a symlink')
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new Error('Provider credential store is not owned by the current user')
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) await fs.chmod(file, 0o600)
  let parsed: unknown
  try { parsed = JSON.parse(await fs.readFile(file, 'utf8')) }
  catch (error) { throw new Error(`Cannot read provider credential store: ${(error as Error).message}`) }
  return decodeStore(parsed)
}

async function acquireFileLock(lockPath: string, timeoutMs = 10_000): Promise<() => Promise<void>> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const handle = await fs.open(lockPath, 'wx', 0o600)
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: Date.now() }))
        await handle.sync()
      } catch (error) {
        await handle.close().catch(() => undefined)
        await fs.rm(lockPath, { force: true }).catch(() => undefined)
        throw error
      }
      await handle.close()
      return async () => { await fs.rm(lockPath, { force: true }) }
    } catch (error) {
      if ((error as { code?: string }).code !== 'EEXIST') throw error
      try {
        const stat = await fs.lstat(lockPath)
        if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Provider credential lock must be a regular file')
        let owner: { pid?: number } = {}
        try { owner = JSON.parse(await fs.readFile(lockPath, 'utf8')) as { pid?: number } } catch {}
        let alive = false
        if (Number.isSafeInteger(owner.pid) && Number(owner.pid) > 0) {
          try { process.kill(Number(owner.pid), 0); alive = true }
          catch (probeError) { alive = (probeError as { code?: string }).code === 'EPERM' }
        }
        if (!alive && (owner.pid || Date.now() - stat.mtimeMs > 2_000)) await fs.rm(lockPath, { force: true })
      } catch (probeError) {
        if ((probeError as { code?: string }).code !== 'ENOENT') throw probeError
      }
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  }
  throw new Error('Timed out waiting for the provider credential store lock')
}

async function withStoreLock<T>(file: string, operation: () => Promise<T>): Promise<T> {
  await ensurePrivateDirectory(path.dirname(file))
  const previous = lockQueues.get(file) || Promise.resolve()
  let releaseQueue!: () => void
  const queued = new Promise<void>(resolve => { releaseQueue = resolve })
  const tail = previous.then(() => queued)
  lockQueues.set(file, tail)
  await previous
  let releaseFile: (() => Promise<void>) | undefined
  try {
    releaseFile = await acquireFileLock(`${file}.lock`)
    return await operation()
  } finally {
    try { await releaseFile?.() }
    finally {
      releaseQueue()
      if (lockQueues.get(file) === tail) lockQueues.delete(file)
    }
  }
}

/** Serialize one credential's network refresh across threads/processes without holding the store-write lock. */
export async function withProviderCredentialRefreshLock<T>(id: string, operation: () => Promise<T>, options: { home?: string } = {}): Promise<T> {
  if (!/^cred_[a-f0-9]{32}$/i.test(id)) throw new Error('Invalid provider credential reference')
  const file = getProviderCredentialStorePath(options.home)
  const key = `${file}:${id}`
  await ensurePrivateDirectory(path.dirname(file))
  const previous = refreshLockQueues.get(key) || Promise.resolve()
  let releaseQueue!: () => void
  const queued = new Promise<void>(resolve => { releaseQueue = resolve })
  const tail = previous.then(() => queued)
  refreshLockQueues.set(key, tail)
  await previous
  let releaseFile: (() => Promise<void>) | undefined
  try {
    releaseFile = await acquireFileLock(`${file}.${id}.refresh.lock`, 30_000)
    return await operation()
  } finally {
    try { await releaseFile?.() }
    finally {
      releaseQueue()
      if (refreshLockQueues.get(key) === tail) refreshLockQueues.delete(key)
    }
  }
}

async function writeStoreFile(file: string, store: CredentialStoreFile): Promise<void> {
  const directory = path.dirname(file)
  await ensurePrivateDirectory(directory)
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`
  const handle = await fs.open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(store, null, 2)}\n`, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await fs.rename(temporary, file)
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
  if (process.platform !== 'win32') await fs.chmod(file, 0o600).catch(() => undefined)
  try {
    const directoryHandle = await fs.open(directory, 'r')
    try { await directoryHandle.sync() } finally { await directoryHandle.close() }
  } catch {}
}

function normalizeActor(actor: ProviderCredentialActor | undefined): ProviderCredentialActor {
  if (!actor || actor.type === 'local') return { type: 'local' }
  if (actor.type === 'legacy-token') return { type: 'legacy-token' }
  if (actor.type === 'device' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(actor.id)) return { type: 'device', id: actor.id }
  throw new Error('Invalid credential audit actor')
}

function appendAudit(
  store: CredentialStoreFile,
  input: Omit<ProviderCredentialAuditRecord, 'id' | 'at' | 'actor'>,
  actor?: ProviderCredentialActor,
  now = Date.now(),
): void {
  const at = Math.max(now, (store.audit.at(-1)?.at ?? 0) + 1)
  store.audit.push({
    id: `paud_${crypto.randomBytes(16).toString('hex')}`,
    at,
    ...input,
    actor: normalizeActor(actor),
  })
  if (store.audit.length > MAX_AUDIT_RECORDS) store.audit.splice(0, store.audit.length - MAX_AUDIT_RECORDS)
}

async function mutateStore<T>(operation: (store: CredentialStoreFile) => { result: T; changed: boolean }, home = homeDir()): Promise<T> {
  const file = getProviderCredentialStorePath(home)
  return withStoreLock(file, async () => {
    await ensurePrivateDirectory(path.dirname(file))
    const store = await readStoreFile(file)
    const outcome = operation(store)
    if (outcome.changed) await writeStoreFile(file, store)
    return outcome.result
  })
}

export async function createProviderCredential(input: {
  providerId: string
  value: string
  label?: string
  accountId?: string
  expiresAt?: number
}, options: { home?: string; actor?: ProviderCredentialActor } = {}): Promise<ProviderCredentialAccount> {
  const providerId = validateProviderId(input.providerId)
  const value = validateSecret(input.value)
  const label = validateLabel(input.label || 'default')
  if (input.expiresAt !== undefined && !Number.isSafeInteger(input.expiresAt)) throw new Error('Credential expiry must be a safe integer timestamp')
  const now = Date.now()
  const record: StoredProviderCredential = {
    id: `cred_${crypto.randomBytes(16).toString('hex')}`,
    providerId,
    accountId: input.accountId || `acct_${crypto.randomBytes(16).toString('hex')}`,
    label,
    type: 'api-key',
    value,
    createdAt: now,
    updatedAt: now,
    ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
  }
  if (typeof record.accountId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/.test(record.accountId)) throw new Error('Credential account reference is invalid')
  await mutateStore(store => {
    store.credentials.push(record)
    appendAudit(store, { action: 'created', credentialId: record.id, providerId, accountId: record.accountId }, options.actor, now)
    return { result: undefined, changed: true }
  }, options.home)
  return publicRecord(record)
}

export async function createProviderOAuthCredential(input: {
  providerId: string
  accessToken: string
  refreshToken?: string
  label?: string
  accountId?: string
  expiresAt?: number
  scopes?: string[]
}, options: { home?: string; actor?: ProviderCredentialActor } = {}): Promise<ProviderCredentialAccount> {
  const providerId = validateProviderId(input.providerId)
  const value = validateSecret(input.accessToken)
  const refreshToken = input.refreshToken === undefined ? undefined : validateSecret(input.refreshToken)
  const label = validateLabel(input.label || 'default')
  if (input.expiresAt !== undefined && !Number.isSafeInteger(input.expiresAt)) throw new Error('OAuth token expiry must be a safe integer timestamp')
  if (input.scopes !== undefined && (!Array.isArray(input.scopes) || input.scopes.length > 128 || input.scopes.some(scope => typeof scope !== 'string' || !scope.trim() || scope.length > 256))) throw new Error('OAuth scopes are invalid')
  const now = Date.now()
  const record: StoredProviderCredential = {
    id: `cred_${crypto.randomBytes(16).toString('hex')}`,
    providerId,
    accountId: input.accountId || `acct_${crypto.randomBytes(16).toString('hex')}`,
    label,
    type: 'oauth',
    value,
    tokenType: 'Bearer',
    ...(refreshToken === undefined ? {} : { refreshToken }),
    ...(input.scopes?.length ? { scopes: [...new Set(input.scopes)] } : {}),
    createdAt: now,
    updatedAt: now,
    ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
  }
  if (typeof record.accountId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/.test(record.accountId)) throw new Error('Credential account reference is invalid')
  await mutateStore(store => {
    store.credentials.push(record)
    appendAudit(store, { action: 'created', credentialId: record.id, providerId, accountId: record.accountId }, options.actor, now)
    return { result: undefined, changed: true }
  }, options.home)
  return publicRecord(record)
}

export interface ProviderOAuthTokenSet {
  accessToken: string
  refreshToken?: string
  expiresAt?: number
  scopes: string[]
  tokenType: 'Bearer'
  updatedAt: number
}

/** Internal runtime-only projection. Never send this result through an API or UI. */
export async function getProviderOAuthTokens(id: string, options: { home?: string } = {}): Promise<ProviderOAuthTokenSet | undefined> {
  const store = await readStoreFile(getProviderCredentialStorePath(options.home))
  const record = store.credentials.find(item => item.id === id)
  if (!record || record.type !== 'oauth' || record.revokedAt !== undefined) return undefined
  return {
    accessToken: record.value,
    ...(record.refreshToken === undefined ? {} : { refreshToken: record.refreshToken }),
    ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
    scopes: [...(record.scopes || [])],
    tokenType: 'Bearer',
    updatedAt: record.updatedAt,
  }
}

/** Compare-and-swap token rotation: an external revoke/replace always wins over an in-flight refresh. */
export async function replaceProviderOAuthTokens(id: string, expectedUpdatedAt: number, updates: {
  accessToken: string
  refreshToken?: string
  expiresAt?: number
  scopes?: string[]
}, options: { home?: string; actor?: ProviderCredentialActor } = {}): Promise<boolean> {
  const accessToken = validateSecret(updates.accessToken)
  const refreshToken = updates.refreshToken === undefined ? undefined : validateSecret(updates.refreshToken)
  if (updates.expiresAt !== undefined && !Number.isSafeInteger(updates.expiresAt)) throw new Error('OAuth token expiry must be a safe integer timestamp')
  if (updates.scopes !== undefined && (!Array.isArray(updates.scopes) || updates.scopes.length > 128 || updates.scopes.some(scope => typeof scope !== 'string' || !scope.trim() || scope.length > 256))) throw new Error('OAuth scopes are invalid')
  return mutateStore(store => {
    const record = store.credentials.find(item => item.id === id)
    if (!record || record.type !== 'oauth' || record.revokedAt !== undefined || record.updatedAt !== expectedUpdatedAt) return { result: false, changed: false }
    record.value = accessToken
    if (refreshToken !== undefined) record.refreshToken = refreshToken
    if (updates.expiresAt === undefined) delete record.expiresAt
    else record.expiresAt = updates.expiresAt
    if (updates.scopes !== undefined) record.scopes = [...new Set(updates.scopes)]
    record.updatedAt = Date.now()
    appendAudit(store, { action: 'refreshed', credentialId: record.id, providerId: record.providerId, accountId: record.accountId }, options.actor, record.updatedAt)
    return { result: true, changed: true }
  }, options.home)
}

export async function listProviderCredentials(providerId?: string, options: { home?: string; now?: number } = {}): Promise<ProviderCredentialAccount[]> {
  const file = getProviderCredentialStorePath(options.home)
  const store = await readStoreFile(file)
  const normalized = providerId === undefined ? undefined : validateProviderId(providerId)
  return store.credentials
    .filter(record => normalized === undefined || record.providerId === normalized)
    .map(record => publicRecord(record, options.now))
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
}

export async function getProviderCredential(id: string, options: { home?: string; now?: number } = {}): Promise<ProviderCredentialAccount | undefined> {
  const file = getProviderCredentialStorePath(options.home)
  const store = await readStoreFile(file)
  const record = store.credentials.find(item => item.id === id)
  return record ? publicRecord(record, options.now) : undefined
}

export async function getProviderCredentialSecret(id: string, options: { home?: string; now?: number } = {}): Promise<string | undefined> {
  const file = getProviderCredentialStorePath(options.home)
  const store = await readStoreFile(file)
  const record = store.credentials.find(item => item.id === id)
  if (!record || record.revokedAt !== undefined || (record.expiresAt !== undefined && record.expiresAt <= (options.now ?? Date.now()))) return undefined
  return record.value
}

export async function updateProviderCredential(id: string, updates: { label?: string; expiresAt?: number | null }, options: { home?: string; actor?: ProviderCredentialActor } = {}): Promise<ProviderCredentialAccount> {
  return mutateStore(store => {
    const record = store.credentials.find(item => item.id === id)
    if (!record) throw new Error(`Unknown provider credential: ${id}`)
    const changedFields: Array<'label' | 'expiresAt'> = []
    if (updates.label !== undefined) {
      const label = validateLabel(updates.label)
      if (label !== record.label) { record.label = label; changedFields.push('label') }
    }
    if (updates.expiresAt !== undefined) {
      if (updates.expiresAt !== null && !Number.isSafeInteger(updates.expiresAt)) throw new Error('Credential expiry must be a safe integer timestamp')
      const current = record.expiresAt
      if (updates.expiresAt === null) delete record.expiresAt
      else record.expiresAt = updates.expiresAt
      if (current !== record.expiresAt) changedFields.push('expiresAt')
    }
    if (!changedFields.length) return { result: publicRecord(record), changed: false }
    record.updatedAt = Date.now()
    appendAudit(store, { action: 'updated', credentialId: record.id, providerId: record.providerId, accountId: record.accountId, changedFields }, options.actor, record.updatedAt)
    return { result: publicRecord(record), changed: true }
  }, options.home)
}

export async function revokeProviderCredential(id: string, options: { home?: string; actor?: ProviderCredentialActor } = {}): Promise<ProviderCredentialAccount> {
  return mutateStore(store => {
    const record = store.credentials.find(item => item.id === id)
    if (!record) throw new Error(`Unknown provider credential: ${id}`)
    if (record.revokedAt !== undefined) return { result: publicRecord(record), changed: false }
    record.revokedAt = Date.now()
    record.updatedAt = record.revokedAt
    appendAudit(store, { action: 'revoked', credentialId: record.id, providerId: record.providerId, accountId: record.accountId }, options.actor, record.revokedAt)
    return { result: publicRecord(record), changed: true }
  }, options.home)
}

export async function removeProviderCredential(id: string, options: { home?: string; actor?: ProviderCredentialActor } = {}): Promise<boolean> {
  return mutateStore(store => {
    const index = store.credentials.findIndex(item => item.id === id)
    if (index < 0) return { result: false, changed: false }
    const [record] = store.credentials.splice(index, 1)
    appendAudit(store, { action: 'removed', credentialId: record.id, providerId: record.providerId, accountId: record.accountId }, options.actor)
    return { result: true, changed: true }
  }, options.home)
}

export async function listProviderCredentialAudit(options: { home?: string; after?: number; limit?: number } = {}): Promise<ProviderCredentialAuditRecord[]> {
  const store = await readStoreFile(getProviderCredentialStorePath(options.home))
  const after = options.after === undefined ? 0 : Math.max(0, Math.floor(options.after))
  const limit = options.limit === undefined ? 100 : Math.max(1, Math.min(500, Math.floor(options.limit)))
  const filtered = store.audit.filter(item => item.at > after)
  const selected = filtered.slice(0, limit)
  return selected.map(item => ({
    ...item,
    actor: { ...item.actor },
    ...(item.changedFields ? { changedFields: [...item.changedFields] } : {}),
  }))
}

export async function recordProviderCredentialActivation(id: string, options: { home?: string; actor?: ProviderCredentialActor } = {}): Promise<ProviderCredentialAuditRecord> {
  return mutateStore(store => {
    const record = store.credentials.find(item => item.id === id)
    if (!record) throw new Error(`Unknown provider credential: ${id}`)
    if (record.revokedAt !== undefined || (record.expiresAt !== undefined && record.expiresAt <= Date.now())) throw new Error('Credential account is expired or revoked')
    appendAudit(store, { action: 'activated', credentialId: record.id, providerId: record.providerId, accountId: record.accountId }, options.actor)
    return { result: store.audit[store.audit.length - 1]!, changed: true }
  }, options.home)
}

export interface ProviderCredentialService {
  list(providerId?: string): Promise<ProviderCredentialAccount[]>
  get(id: string): Promise<ProviderCredentialAccount | undefined>
  create(input: { providerId: string; value: string; label?: string; accountId?: string; expiresAt?: number }, actor?: ProviderCredentialActor): Promise<ProviderCredentialAccount>
  createOAuth(input: { providerId: string; accessToken: string; refreshToken?: string; label?: string; accountId?: string; expiresAt?: number; scopes?: string[] }, actor?: ProviderCredentialActor): Promise<ProviderCredentialAccount>
  oauthTokens(id: string): Promise<ProviderOAuthTokenSet | undefined>
  replaceOAuthTokens(id: string, expectedUpdatedAt: number, updates: { accessToken: string; refreshToken?: string; expiresAt?: number; scopes?: string[] }, actor?: ProviderCredentialActor): Promise<boolean>
  withRefreshLock<T>(id: string, operation: () => Promise<T>): Promise<T>
  update(id: string, updates: { label?: string; expiresAt?: number | null }, actor?: ProviderCredentialActor): Promise<ProviderCredentialAccount>
  revoke(id: string, actor?: ProviderCredentialActor): Promise<ProviderCredentialAccount>
  remove(id: string, actor?: ProviderCredentialActor): Promise<boolean>
  audit(options?: { after?: number; limit?: number }): Promise<ProviderCredentialAuditRecord[]>
  secret(id: string): Promise<string | undefined>
  recordActivation(id: string, actor?: ProviderCredentialActor): Promise<ProviderCredentialAuditRecord>
}

export function createProviderCredentialService(options: { home?: string } = {}): ProviderCredentialService {
  return {
    list: providerId => listProviderCredentials(providerId, options),
    get: id => getProviderCredential(id, options),
    create: (input, actor) => createProviderCredential(input, { ...options, actor }),
    createOAuth: (input, actor) => createProviderOAuthCredential(input, { ...options, actor }),
    oauthTokens: id => getProviderOAuthTokens(id, options),
    replaceOAuthTokens: (id, expectedUpdatedAt, updates, actor) => replaceProviderOAuthTokens(id, expectedUpdatedAt, updates, { ...options, actor }),
    withRefreshLock: (id, operation) => withProviderCredentialRefreshLock(id, operation, options),
    update: (id, updates, actor) => updateProviderCredential(id, updates, { ...options, actor }),
    revoke: (id, actor) => revokeProviderCredential(id, { ...options, actor }),
    remove: (id, actor) => removeProviderCredential(id, { ...options, actor }),
    audit: query => listProviderCredentialAudit({ ...options, ...query }),
    secret: id => getProviderCredentialSecret(id, options),
    recordActivation: (id, actor) => recordProviderCredentialActivation(id, { ...options, actor }),
  }
}
