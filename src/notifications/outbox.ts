import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createRuntimePaths } from '../runtime/state-root.js'
import { acquireProcessLock, releaseProcessLock } from '../util/process-lock.js'
import { redactNotificationText } from './redact.js'
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  IMPORTANCE_RANK,
  type NotificationAuditRecord,
  type NotificationCategory,
  type NotificationDeliveryAdapter,
  type NotificationDeliveryResult,
  type NotificationImportance,
  type NotificationIntent,
  type NotificationOutboxRecord,
  type NotificationPreferences,
  type NotificationStatus,
  type QuietHoursPreference,
} from './types.js'

export const OUTBOX_SCHEMA = 'termagent-notification-outbox-v1'
export const PREFERENCES_SCHEMA = 'termagent-notification-preferences-v1'

interface OutboxEnvelope {
  readonly schema: typeof OUTBOX_SCHEMA
  readonly updatedAt: number
  readonly records: NotificationOutboxRecord[]
}

interface PreferencesEnvelope {
  readonly schema: typeof PREFERENCES_SCHEMA
  readonly updatedAt: number
  readonly preferences: NotificationPreferences
}

export interface RuntimeEventInput {
  readonly type: string
  readonly projectId?: string
  readonly sessionId?: string
  readonly taskId?: string
  readonly runId?: string
  readonly permissionId?: string
  readonly title?: string
  readonly summary?: string
  readonly error?: string
  readonly deepLink?: string
  readonly importance?: NotificationImportance
  readonly dedupeKey?: string
  readonly createdAt?: number
}

const CANONICAL_EVENT_DEFAULTS: Readonly<Record<string, { category: NotificationCategory; importance: NotificationImportance; title: string }>> = Object.freeze({
  'run.completed': { category: 'run.completed', importance: 'normal', title: 'Run completed' },
  'run.failed': { category: 'run.failed', importance: 'high', title: 'Run failed' },
  'permission.required': { category: 'permission.required', importance: 'urgent', title: 'Permission required' },
  'task.completed': { category: 'task.completed', importance: 'normal', title: 'Task completed' },
  'task.failed': { category: 'task.failed', importance: 'high', title: 'Task failed' },
  'milestone': { category: 'milestone', importance: 'normal', title: 'Milestone reached' },
  'schedule.report': { category: 'schedule.report', importance: 'normal', title: 'Scheduled report ready' },
  'daemon.degraded': { category: 'daemon.degraded', importance: 'urgent', title: 'Daemon degraded' },
  'daemon.recovered': { category: 'daemon.recovered', importance: 'normal', title: 'Daemon recovered' },
  'owner.message': { category: 'owner.message', importance: 'high', title: 'Agent update' },
})

function shortHash(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 12)
}

/**
 * Convert a canonical runtime/daemon event into a renderer- and transport-neutral NotificationIntent.
 * Returns null for non-notifiable event types.
 */
export function intentFromRuntimeEvent(event: RuntimeEventInput): NotificationIntent | null {
  const spec = CANONICAL_EVENT_DEFAULTS[event.type]
  if (!spec) return null

  const title = redactNotificationText(event.title || spec.title, 140) || spec.title
  const rawSummary = event.summary || event.error || title
  const summary = redactNotificationText(rawSummary, 500) || title
  const entityKey = event.permissionId || event.taskId || event.runId || shortHash(`${title}\n${summary}`)
  const dedupeKey = event.dedupeKey?.trim() || `${spec.category}:${event.projectId || '-'}:${event.sessionId || '-'}:${entityKey}`

  return {
    dedupeKey,
    category: spec.category,
    importance: event.importance ?? spec.importance,
    title,
    summary,
    projectId: event.projectId,
    sessionId: event.sessionId,
    taskId: event.taskId,
    deepLink: event.deepLink,
    sourceEventType: event.type,
    createdAt: event.createdAt,
  }
}

export function isWithinQuietHours(nowMs: number, quietHours?: QuietHoursPreference): boolean {
  if (!quietHours || !quietHours.enabled) return false
  const start = ((Math.floor(quietHours.startHour) % 24) + 24) % 24
  const end = ((Math.floor(quietHours.endHour) % 24) + 24) % 24
  if (start === end) return false
  const offsetMs = (quietHours.timezoneOffsetMinutes ?? 0) * 60_000
  const localHour = new Date(nowMs + offsetMs).getUTCHours()
  if (start < end) {
    return localHour >= start && localHour < end
  }
  return localHour >= start || localHour < end
}

export function computeQuietHoursEndMs(nowMs: number, quietHours: QuietHoursPreference): number {
  const offsetMs = (quietHours.timezoneOffsetMinutes ?? 0) * 60_000
  const endHour = ((Math.floor(quietHours.endHour) % 24) + 24) % 24
  const shifted = new Date(nowMs + offsetMs)
  const localEnd = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
    endHour,
    0,
    0,
    0,
  )
  let candidateUtc = localEnd - offsetMs
  if (candidateUtc <= nowMs) {
    candidateUtc += 24 * 60 * 60_000
  }
  return candidateUtc
}

export interface NotificationOutboxOptions {
  readonly stateRoot?: string
  readonly notificationsDir?: string
  readonly defaultMaxAttempts?: number
  readonly baseRetryDelayMs?: number
  readonly maxRetryDelayMs?: number
  readonly defaultClaimTtlMs?: number
  readonly maxRecords?: number
  readonly now?: () => number
}

export interface EnqueueResult {
  readonly record: NotificationOutboxRecord
  readonly action: 'enqueued' | 'deduped' | 'coalesced' | 'suppressed'
}

export interface OutboxListFilter {
  readonly status?: NotificationStatus
  readonly category?: NotificationCategory
  readonly projectId?: string
  readonly sessionId?: string
}

export interface DispatchBatchSummary {
  readonly attempted: number
  readonly delivered: number
  readonly retried: number
  readonly failed: number
  readonly unknown: number
}

async function atomicWriteJson(filePath: string, payload: unknown): Promise<void> {
  const dir = path.dirname(filePath)
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`
  await fs.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await fs.rename(tmp, filePath)
}

function normalizePreferences(patch?: Partial<NotificationPreferences>): NotificationPreferences {
  const base = DEFAULT_NOTIFICATION_PREFERENCES
  if (!patch) return base
  return {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : base.enabled,
    minImportance: patch.minImportance ?? base.minImportance,
    categories: { ...base.categories, ...(patch.categories ?? {}) },
    mutedProjects: Array.isArray(patch.mutedProjects) ? [...new Set(patch.mutedProjects)] : [...base.mutedProjects],
    mutedSessions: Array.isArray(patch.mutedSessions) ? [...new Set(patch.mutedSessions)] : [...base.mutedSessions],
    mutedTasks: Array.isArray(patch.mutedTasks) ? [...new Set(patch.mutedTasks)] : [...base.mutedTasks],
    quietHours: patch.quietHours ? { ...patch.quietHours } : undefined,
    coalesceWindowMs: typeof patch.coalesceWindowMs === 'number' && patch.coalesceWindowMs >= 0
      ? Math.floor(patch.coalesceWindowMs)
      : base.coalesceWindowMs,
    rateLimit: {
      maxPerWindow: typeof patch.rateLimit?.maxPerWindow === 'number' && patch.rateLimit.maxPerWindow > 0
        ? Math.floor(patch.rateLimit.maxPerWindow)
        : base.rateLimit.maxPerWindow,
      windowMs: typeof patch.rateLimit?.windowMs === 'number' && patch.rateLimit.windowMs > 0
        ? Math.floor(patch.rateLimit.windowMs)
        : base.rateLimit.windowMs,
    },
  }
}

function evaluateSuppression(intent: NotificationIntent, prefs: NotificationPreferences): string | null {
  if (!prefs.enabled) return 'notifications_disabled'
  if (prefs.categories[intent.category] === false) return 'category_disabled'
  if (IMPORTANCE_RANK[intent.importance] < IMPORTANCE_RANK[prefs.minImportance]) return 'below_min_importance'
  if (intent.projectId && prefs.mutedProjects.includes(intent.projectId)) return 'project_muted'
  if (intent.sessionId && prefs.mutedSessions.includes(intent.sessionId)) return 'session_muted'
  if (intent.taskId && prefs.mutedTasks.includes(intent.taskId)) return 'task_muted'
  return null
}

function shouldDeferForQuietHours(importance: NotificationImportance, nowMs: number, prefs: NotificationPreferences): number | null {
  if (!prefs.quietHours || !isWithinQuietHours(nowMs, prefs.quietHours)) return null
  const allowUrgent = prefs.quietHours.allowUrgent ?? true
  if (importance === 'urgent' && allowUrgent) return null
  return computeQuietHoursEndMs(nowMs, prefs.quietHours)
}

function computeRateLimitReleaseMs(records: readonly NotificationOutboxRecord[], nowMs: number, prefs: NotificationPreferences): number | null {
  const { maxPerWindow, windowMs } = prefs.rateLimit
  const windowStart = nowMs - windowMs
  const recentTimestamps: number[] = []
  for (const rec of records) {
    const ts = rec.deliveredAt ?? (rec.status === 'claimed' ? rec.claimedAt : undefined)
    if (ts !== undefined && ts > windowStart) {
      recentTimestamps.push(ts)
    }
  }
  if (recentTimestamps.length < maxPerWindow) return null
  recentTimestamps.sort((a, b) => a - b)
  const oldestBlocking = recentTimestamps[recentTimestamps.length - maxPerWindow]
  return oldestBlocking + windowMs
}

function isAmbiguousTransportError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? '')
  const code = (error as { code?: string } | null)?.code ?? ''
  return /abort|timeout|timed out|ETIMEDOUT|ECONNRESET|EPIPE|socket hang up/i.test(`${code} ${msg}`)
}

/**
 * Single authoritative daemon-owned durable notification outbox.
 * Persists outbox records, preferences, and minimal redacted audit entries under <stateRoot>/notifications.
 */
export class NotificationOutbox {
  readonly dir: string
  readonly outboxPath: string
  readonly preferencesPath: string
  readonly auditPath: string
  private readonly lockPath: string
  private readonly defaultMaxAttempts: number
  private readonly baseRetryDelayMs: number
  private readonly maxRetryDelayMs: number
  private readonly defaultClaimTtlMs: number
  private readonly maxRecords: number
  private readonly nowFn: () => number

  constructor(options: NotificationOutboxOptions = {}) {
    const paths = createRuntimePaths({ stateRoot: options.stateRoot })
    this.dir = options.notificationsDir ?? paths.notificationsDir
    this.outboxPath = path.join(this.dir, 'outbox.json')
    this.preferencesPath = path.join(this.dir, 'preferences.json')
    this.auditPath = path.join(this.dir, 'audit.jsonl')
    this.lockPath = path.join(this.dir, '.outbox.lock')
    this.defaultMaxAttempts = Math.max(1, options.defaultMaxAttempts ?? 5)
    this.baseRetryDelayMs = Math.max(100, options.baseRetryDelayMs ?? 5_000)
    this.maxRetryDelayMs = Math.max(this.baseRetryDelayMs, options.maxRetryDelayMs ?? 300_000)
    this.defaultClaimTtlMs = Math.max(1_000, options.defaultClaimTtlMs ?? 60_000)
    this.maxRecords = Math.max(50, options.maxRecords ?? 500)
    this.nowFn = options.now ?? (() => Date.now())
  }

  private async withLock<T>(operation: string, fn: () => Promise<T>): Promise<T> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 })
    const lease = await acquireProcessLock(this.lockPath, { operation })
    try {
      return await fn()
    } finally {
      await releaseProcessLock(lease)
    }
  }

  private async readOutboxUnlocked(): Promise<NotificationOutboxRecord[]> {
    try {
      const raw = await fs.readFile(this.outboxPath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<OutboxEnvelope>
      if (parsed.schema === OUTBOX_SCHEMA && Array.isArray(parsed.records)) {
        return parsed.records
      }
      return []
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return []
      throw error
    }
  }

  private async writeOutboxUnlocked(records: NotificationOutboxRecord[], nowMs: number): Promise<void> {
    let trimmed = records
    if (trimmed.length > this.maxRecords) {
      const active = trimmed.filter(r => r.status === 'pending' || r.status === 'claimed')
      const terminal = trimmed
        .filter(r => r.status !== 'pending' && r.status !== 'claimed')
        .sort((a, b) => a.updatedAt - b.updatedAt)
      const keepTerminal = Math.max(0, this.maxRecords - active.length)
      trimmed = [...active, ...terminal.slice(Math.max(0, terminal.length - keepTerminal))]
        .sort((a, b) => a.createdAt - b.createdAt)
    }
    const envelope: OutboxEnvelope = {
      schema: OUTBOX_SCHEMA,
      updatedAt: nowMs,
      records: trimmed,
    }
    await atomicWriteJson(this.outboxPath, envelope)
  }

  private async readPreferencesUnlocked(): Promise<NotificationPreferences> {
    try {
      const raw = await fs.readFile(this.preferencesPath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<PreferencesEnvelope>
      if (parsed.schema === PREFERENCES_SCHEMA && parsed.preferences) {
        return normalizePreferences(parsed.preferences)
      }
      return DEFAULT_NOTIFICATION_PREFERENCES
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return DEFAULT_NOTIFICATION_PREFERENCES
      throw error
    }
  }

  private async appendAuditUnlocked(entry: NotificationAuditRecord): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 })
    const sanitized: NotificationAuditRecord = {
      ts: entry.ts,
      id: entry.id,
      dedupeKey: entry.dedupeKey,
      category: entry.category,
      importance: entry.importance,
      status: entry.status,
      attempts: entry.attempts,
      ...(entry.channel ? { channel: entry.channel } : {}),
      ...(entry.externalId ? { externalId: entry.externalId } : {}),
      ...(entry.error ? { error: redactNotificationText(entry.error, 200) } : {}),
      ...(entry.reason ? { reason: entry.reason } : {}),
    }
    await fs.appendFile(this.auditPath, `${JSON.stringify(sanitized)}\n`, { encoding: 'utf8', mode: 0o600 })
  }

  async getPreferences(): Promise<NotificationPreferences> {
    return this.readPreferencesUnlocked()
  }

  async updatePreferences(patch: Partial<NotificationPreferences>, nowMs = this.nowFn()): Promise<NotificationPreferences> {
    return this.withLock('notifications:update-preferences', async () => {
      const current = await this.readPreferencesUnlocked()
      const merged = normalizePreferences({
        ...current,
        ...patch,
        categories: { ...current.categories, ...(patch.categories ?? {}) },
        rateLimit: { ...current.rateLimit, ...(patch.rateLimit ?? {}) },
      })
      const envelope: PreferencesEnvelope = {
        schema: PREFERENCES_SCHEMA,
        updatedAt: nowMs,
        preferences: merged,
      }
      await atomicWriteJson(this.preferencesPath, envelope)
      return merged
    })
  }

  async enqueue(intent: NotificationIntent, nowMs = this.nowFn()): Promise<EnqueueResult> {
    const safeTitle = redactNotificationText(intent.title, 140) || 'Notification'
    const safeSummary = redactNotificationText(intent.summary, 500) || safeTitle
    const safeDedupeKey = intent.dedupeKey.trim() || `${intent.category}:${shortHash(`${safeTitle}\n${safeSummary}`)}`

    return this.withLock('notifications:enqueue', async () => {
      const records = await this.readOutboxUnlocked()
      const prefs = await this.readPreferencesUnlocked()

      // 1. Exact dedupe identity check
      const existing = records.find(r => r.dedupeKey === safeDedupeKey)
      if (existing) {
        return { record: existing, action: 'deduped' }
      }

      // 2. Preference suppression check
      const suppressionReason = evaluateSuppression(intent, prefs)
      if (suppressionReason) {
        const suppressed: NotificationOutboxRecord = {
          id: `ntf_${crypto.randomBytes(8).toString('hex')}`,
          dedupeKey: safeDedupeKey,
          category: intent.category,
          importance: intent.importance,
          title: safeTitle,
          summary: safeSummary,
          projectId: intent.projectId,
          sessionId: intent.sessionId,
          taskId: intent.taskId,
          deepLink: intent.deepLink,
          sourceEventType: intent.sourceEventType,
          status: 'suppressed',
          attempts: 0,
          maxAttempts: this.defaultMaxAttempts,
          coalescedCount: 0,
          createdAt: intent.createdAt ?? nowMs,
          updatedAt: nowMs,
          nextAttemptAt: nowMs,
          suppressionReason,
        }
        records.push(suppressed)
        await this.writeOutboxUnlocked(records, nowMs)
        await this.appendAuditUnlocked({
          ts: nowMs,
          id: suppressed.id,
          dedupeKey: suppressed.dedupeKey,
          category: suppressed.category,
          importance: suppressed.importance,
          status: 'suppressed',
          attempts: 0,
          reason: suppressionReason,
        })
        return { record: suppressed, action: 'suppressed' }
      }

      // 3. Coalescing window check for pending records of the same category and scope
      if (prefs.coalesceWindowMs > 0) {
        const coalesceIdx = records.findIndex(r =>
          r.status === 'pending' &&
          r.category === intent.category &&
          r.projectId === intent.projectId &&
          r.sessionId === intent.sessionId &&
          r.taskId === intent.taskId &&
          (nowMs - r.updatedAt) <= prefs.coalesceWindowMs,
        )
        if (coalesceIdx >= 0) {
          const prev = records[coalesceIdx]
          const nextImportance = IMPORTANCE_RANK[intent.importance] > IMPORTANCE_RANK[prev.importance]
            ? intent.importance
            : prev.importance
          const coalescedCount = prev.coalescedCount + 1
          const mergedSummary = redactNotificationText(`${prev.summary} (+${coalescedCount} update: ${safeSummary})`, 500)
          const merged: NotificationOutboxRecord = {
            ...prev,
            importance: nextImportance,
            title: safeTitle,
            summary: mergedSummary,
            deepLink: intent.deepLink ?? prev.deepLink,
            coalescedCount,
            updatedAt: nowMs,
          }
          records[coalesceIdx] = merged
          await this.writeOutboxUnlocked(records, nowMs)
          await this.appendAuditUnlocked({
            ts: nowMs,
            id: merged.id,
            dedupeKey: merged.dedupeKey,
            category: merged.category,
            importance: merged.importance,
            status: 'pending',
            attempts: merged.attempts,
            reason: `coalesced:${coalescedCount}`,
          })
          return { record: merged, action: 'coalesced' }
        }
      }

      // 4. Compute initial nextAttemptAt respecting quiet hours and rate limits
      let nextAttemptAt = nowMs
      const quietUntil = shouldDeferForQuietHours(intent.importance, nowMs, prefs)
      if (quietUntil !== null) {
        nextAttemptAt = Math.max(nextAttemptAt, quietUntil)
      }
      const rateLimitUntil = computeRateLimitReleaseMs(records, nowMs, prefs)
      if (rateLimitUntil !== null) {
        nextAttemptAt = Math.max(nextAttemptAt, rateLimitUntil)
      }

      const record: NotificationOutboxRecord = {
        id: `ntf_${crypto.randomBytes(8).toString('hex')}`,
        dedupeKey: safeDedupeKey,
        category: intent.category,
        importance: intent.importance,
        title: safeTitle,
        summary: safeSummary,
        projectId: intent.projectId,
        sessionId: intent.sessionId,
        taskId: intent.taskId,
        deepLink: intent.deepLink,
        sourceEventType: intent.sourceEventType,
        status: 'pending',
        attempts: 0,
        maxAttempts: this.defaultMaxAttempts,
        coalescedCount: 0,
        createdAt: intent.createdAt ?? nowMs,
        updatedAt: nowMs,
        nextAttemptAt,
      }
      records.push(record)
      await this.writeOutboxUnlocked(records, nowMs)
      await this.appendAuditUnlocked({
        ts: nowMs,
        id: record.id,
        dedupeKey: record.dedupeKey,
        category: record.category,
        importance: record.importance,
        status: 'pending',
        attempts: 0,
        ...(nextAttemptAt > nowMs ? { reason: quietUntil ? 'deferred_quiet_hours' : 'deferred_rate_limit' } : {}),
      })
      return { record, action: 'enqueued' }
    })
  }

  async list(filter: OutboxListFilter = {}): Promise<NotificationOutboxRecord[]> {
    const records = await this.readOutboxUnlocked()
    return records.filter(r => {
      if (filter.status && r.status !== filter.status) return false
      if (filter.category && r.category !== filter.category) return false
      if (filter.projectId && r.projectId !== filter.projectId) return false
      if (filter.sessionId && r.sessionId !== filter.sessionId) return false
      return true
    })
  }

  async get(id: string): Promise<NotificationOutboxRecord | null> {
    const records = await this.readOutboxUnlocked()
    return records.find(r => r.id === id) ?? null
  }

  async readAuditLog(limit = 100): Promise<NotificationAuditRecord[]> {
    try {
      const raw = await fs.readFile(this.auditPath, 'utf8')
      const lines = raw.split('\n').filter((line: string) => line.trim().length > 0)
      const slice = limit > 0 ? lines.slice(-limit) : lines
      return slice.map((line: string) => JSON.parse(line) as NotificationAuditRecord)
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return []
      throw error
    }
  }

  private async recoverStaleClaimsUnlocked(records: NotificationOutboxRecord[], nowMs: number): Promise<{ recoveredPending: number; markedUnknown: number }> {
    let recoveredPending = 0
    let markedUnknown = 0
    for (let i = 0; i < records.length; i++) {
      const rec = records[i]
      if (rec.status !== 'claimed') continue
      if ((rec.claimExpiresAt ?? 0) > nowMs) continue

      if (rec.dispatchedAt !== undefined) {
        // Crash/timeout occurred after external dispatch began: mark unknown rather than blindly resending.
        const updated: NotificationOutboxRecord = {
          ...rec,
          status: 'unknown',
          updatedAt: nowMs,
          claimOwner: undefined,
          claimedAt: undefined,
          claimExpiresAt: undefined,
          lastError: 'Worker claim expired after dispatch began; delivery outcome is unknown',
        }
        records[i] = updated
        markedUnknown++
        await this.appendAuditUnlocked({
          ts: nowMs,
          id: updated.id,
          dedupeKey: updated.dedupeKey,
          category: updated.category,
          importance: updated.importance,
          status: 'unknown',
          attempts: updated.attempts,
          channel: updated.channel,
          reason: 'stale_claim_post_dispatch',
        })
      } else {
        // Worker crashed before dispatching: safe to return to pending.
        const updated: NotificationOutboxRecord = {
          ...rec,
          status: 'pending',
          updatedAt: nowMs,
          nextAttemptAt: nowMs,
          claimOwner: undefined,
          claimedAt: undefined,
          claimExpiresAt: undefined,
        }
        records[i] = updated
        recoveredPending++
        await this.appendAuditUnlocked({
          ts: nowMs,
          id: updated.id,
          dedupeKey: updated.dedupeKey,
          category: updated.category,
          importance: updated.importance,
          status: 'pending',
          attempts: updated.attempts,
          channel: updated.channel,
          reason: 'stale_claim_recovered',
        })
      }
    }
    return { recoveredPending, markedUnknown }
  }

  /**
   * Recover expired claims after a daemon crash or restart.
   * Claims expired before dispatch return to `pending`; claims expired after dispatch move to `unknown`.
   */
  async recoverStaleClaims(nowMs = this.nowFn()): Promise<{ recoveredPending: number; markedUnknown: number }> {
    return this.withLock('notifications:recover-stale', async () => {
      const records = await this.readOutboxUnlocked()
      const result = await this.recoverStaleClaimsUnlocked(records, nowMs)
      if (result.recoveredPending > 0 || result.markedUnknown > 0) {
        await this.writeOutboxUnlocked(records, nowMs)
      }
      return result
    })
  }

  async claimNext(
    workerId: string,
    options: { nowMs?: number; claimTtlMs?: number; channel?: string } = {},
  ): Promise<NotificationOutboxRecord | null> {
    const nowMs = options.nowMs ?? this.nowFn()
    const claimTtlMs = Math.max(1_000, options.claimTtlMs ?? this.defaultClaimTtlMs)

    return this.withLock('notifications:claim', async () => {
      const records = await this.readOutboxUnlocked()
      const prefs = await this.readPreferencesUnlocked()
      const recovery = await this.recoverStaleClaimsUnlocked(records, nowMs)
      let dirty = recovery.recoveredPending > 0 || recovery.markedUnknown > 0

      // Check global rate limit before claiming
      const rateLimitUntil = computeRateLimitReleaseMs(records, nowMs, prefs)
      if (rateLimitUntil !== null) {
        if (dirty) await this.writeOutboxUnlocked(records, nowMs)
        return null
      }

      const eligibleIndices: number[] = []
      for (let i = 0; i < records.length; i++) {
        const rec = records[i]
        if (rec.status !== 'pending') continue
        if (rec.nextAttemptAt > nowMs) continue
        const quietUntil = shouldDeferForQuietHours(rec.importance, nowMs, prefs)
        if (quietUntil !== null) {
          records[i] = { ...rec, nextAttemptAt: quietUntil, updatedAt: nowMs }
          dirty = true
          continue
        }
        eligibleIndices.push(i)
      }

      if (eligibleIndices.length === 0) {
        if (dirty) await this.writeOutboxUnlocked(records, nowMs)
        return null
      }

      eligibleIndices.sort((a, b) => {
        const ra = records[a]
        const rb = records[b]
        const impDiff = IMPORTANCE_RANK[rb.importance] - IMPORTANCE_RANK[ra.importance]
        if (impDiff !== 0) return impDiff
        return ra.createdAt - rb.createdAt
      })

      const targetIdx = eligibleIndices[0]
      const target = records[targetIdx]
      const claimed: NotificationOutboxRecord = {
        ...target,
        status: 'claimed',
        attempts: target.attempts + 1,
        updatedAt: nowMs,
        claimOwner: workerId,
        claimedAt: nowMs,
        claimExpiresAt: nowMs + claimTtlMs,
        dispatchedAt: undefined,
        channel: options.channel ?? target.channel,
      }
      records[targetIdx] = claimed
      await this.writeOutboxUnlocked(records, nowMs)
      await this.appendAuditUnlocked({
        ts: nowMs,
        id: claimed.id,
        dedupeKey: claimed.dedupeKey,
        category: claimed.category,
        importance: claimed.importance,
        status: 'claimed',
        attempts: claimed.attempts,
        channel: claimed.channel,
      })
      return claimed
    })
  }

  /**
   * Mark that external transport dispatch has started for a claimed record.
   * Ensures crash recovery transitions ambiguous in-flight deliveries to `unknown`.
   */
  async markDispatched(id: string, nowMs = this.nowFn()): Promise<NotificationOutboxRecord | null> {
    return this.withLock('notifications:mark-dispatched', async () => {
      const records = await this.readOutboxUnlocked()
      const idx = records.findIndex(r => r.id === id)
      if (idx < 0 || records[idx].status !== 'claimed') return null
      const updated: NotificationOutboxRecord = {
        ...records[idx],
        dispatchedAt: nowMs,
        updatedAt: nowMs,
      }
      records[idx] = updated
      await this.writeOutboxUnlocked(records, nowMs)
      return updated
    })
  }

  async completeDelivery(
    id: string,
    result: NotificationDeliveryResult,
    nowMs = this.nowFn(),
  ): Promise<NotificationOutboxRecord | null> {
    return this.withLock('notifications:complete', async () => {
      const records = await this.readOutboxUnlocked()
      const idx = records.findIndex(r => r.id === id)
      if (idx < 0) return null
      const current = records[idx]
      const redactedError = result.error ? redactNotificationText(result.error, 200) : undefined

      let updated: NotificationOutboxRecord
      let auditReason: string | undefined

      if (result.outcome === 'delivered') {
        updated = {
          ...current,
          status: 'delivered',
          updatedAt: nowMs,
          deliveredAt: nowMs,
          externalId: result.externalId,
          lastError: undefined,
          claimOwner: undefined,
          claimedAt: undefined,
          claimExpiresAt: undefined,
        }
      } else if (result.outcome === 'unknown') {
        updated = {
          ...current,
          status: 'unknown',
          updatedAt: nowMs,
          lastError: redactedError ?? 'Delivery outcome ambiguous',
          claimOwner: undefined,
          claimedAt: undefined,
          claimExpiresAt: undefined,
        }
        auditReason = 'ambiguous_delivery'
      } else {
        const canRetry = current.attempts < current.maxAttempts
        if (canRetry) {
          const expDelay = Math.min(
            this.maxRetryDelayMs,
            this.baseRetryDelayMs * Math.pow(2, Math.max(0, current.attempts - 1)),
          )
          const retryDelay = typeof result.retryAfterMs === 'number' && result.retryAfterMs > 0
            ? Math.floor(result.retryAfterMs)
            : expDelay
          updated = {
            ...current,
            status: 'pending',
            updatedAt: nowMs,
            nextAttemptAt: nowMs + retryDelay,
            lastError: redactedError ?? 'Delivery failed; retry scheduled',
            claimOwner: undefined,
            claimedAt: undefined,
            claimExpiresAt: undefined,
            dispatchedAt: undefined,
          }
          auditReason = `retry_scheduled:${retryDelay}ms`
        } else {
          updated = {
            ...current,
            status: 'failed',
            updatedAt: nowMs,
            lastError: redactedError ?? 'Delivery failed after maximum attempts',
            claimOwner: undefined,
            claimedAt: undefined,
            claimExpiresAt: undefined,
          }
          auditReason = 'max_attempts_exhausted'
        }
      }

      records[idx] = updated
      await this.writeOutboxUnlocked(records, nowMs)
      await this.appendAuditUnlocked({
        ts: nowMs,
        id: updated.id,
        dedupeKey: updated.dedupeKey,
        category: updated.category,
        importance: updated.importance,
        status: updated.status,
        attempts: updated.attempts,
        channel: updated.channel,
        externalId: updated.externalId,
        error: updated.lastError,
        reason: auditReason,
      })
      return updated
    })
  }

  /**
   * Drain up to `maxBatch` due outbox records through `adapter`.
   * Strictly isolates delivery errors from agent/runtime execution: never throws on adapter failure.
   */
  async dispatchPending(
    adapter: NotificationDeliveryAdapter,
    options: { workerId?: string; maxBatch?: number; nowMs?: number; claimTtlMs?: number; signal?: AbortSignal } = {},
  ): Promise<DispatchBatchSummary> {
    const workerId = options.workerId ?? `worker-${process.pid}`
    const maxBatch = Math.max(1, options.maxBatch ?? 10)
    let attempted = 0
    let delivered = 0
    let retried = 0
    let failed = 0
    let unknown = 0

    for (let i = 0; i < maxBatch; i++) {
      if (options.signal?.aborted) break
      const nowMs = options.nowMs ?? this.nowFn()
      const claimed = await this.claimNext(workerId, {
        nowMs,
        claimTtlMs: options.claimTtlMs,
        channel: adapter.channel,
      })
      if (!claimed) break

      attempted++
      await this.markDispatched(claimed.id, nowMs)

      let deliveryResult: NotificationDeliveryResult
      try {
        deliveryResult = await adapter.deliver(claimed, options.signal)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        deliveryResult = {
          outcome: isAmbiguousTransportError(error) ? 'unknown' : 'failed',
          error: message,
        }
      }

      const finalRecord = await this.completeDelivery(claimed.id, deliveryResult, options.nowMs ?? this.nowFn())
      if (!finalRecord) continue
      if (finalRecord.status === 'delivered') delivered++
      else if (finalRecord.status === 'pending') retried++
      else if (finalRecord.status === 'unknown') unknown++
      else if (finalRecord.status === 'failed') failed++
    }

    return { attempted, delivered, retried, failed, unknown }
  }
}
