export type NotificationCategory =
  | 'run.completed'
  | 'run.failed'
  | 'permission.required'
  | 'task.completed'
  | 'task.failed'
  | 'milestone'
  | 'schedule.report'
  | 'daemon.degraded'
  | 'daemon.recovered'
  | 'owner.message'

export type NotificationImportance = 'low' | 'normal' | 'high' | 'urgent'

export type NotificationStatus =
  | 'pending'
  | 'claimed'
  | 'delivered'
  | 'failed'
  | 'unknown'
  | 'suppressed'

export const IMPORTANCE_RANK: Readonly<Record<NotificationImportance, number>> = Object.freeze({
  low: 0,
  normal: 1,
  high: 2,
  urgent: 3,
})

/** Renderer- and transport-neutral notification intent sourced from canonical runtime events. */
export interface NotificationIntent {
  readonly dedupeKey: string
  readonly category: NotificationCategory
  readonly importance: NotificationImportance
  readonly title: string
  readonly summary: string
  readonly projectId?: string
  readonly sessionId?: string
  readonly taskId?: string
  readonly deepLink?: string
  readonly sourceEventType?: string
  readonly createdAt?: number
}

export interface QuietHoursPreference {
  readonly enabled: boolean
  /** Local hour 0-23 when quiet hours start (inclusive). */
  readonly startHour: number
  /** Local hour 0-23 when quiet hours end (exclusive). Supports overnight wrap (e.g. 22 -> 7). */
  readonly endHour: number
  /** Offset from UTC in minutes (e.g. +330 for IST, -480 for PST). Defaults to 0 (UTC). */
  readonly timezoneOffsetMinutes?: number
  /** When true, `urgent` notifications bypass quiet hours. Defaults to true. */
  readonly allowUrgent?: boolean
}

export interface RateLimitPreference {
  readonly maxPerWindow: number
  readonly windowMs: number
}

export interface NotificationPreferences {
  readonly enabled: boolean
  readonly minImportance: NotificationImportance
  readonly categories: Readonly<Partial<Record<NotificationCategory, boolean>>>
  readonly mutedProjects: readonly string[]
  readonly mutedSessions: readonly string[]
  readonly mutedTasks: readonly string[]
  readonly quietHours?: QuietHoursPreference
  readonly coalesceWindowMs: number
  readonly rateLimit: RateLimitPreference
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = Object.freeze({
  enabled: true,
  minImportance: 'normal',
  categories: Object.freeze({}),
  mutedProjects: Object.freeze([]),
  mutedSessions: Object.freeze([]),
  mutedTasks: Object.freeze([]),
  coalesceWindowMs: 30_000,
  rateLimit: Object.freeze({ maxPerWindow: 10, windowMs: 60_000 }),
})

export interface NotificationOutboxRecord {
  readonly id: string
  readonly dedupeKey: string
  readonly category: NotificationCategory
  readonly importance: NotificationImportance
  readonly title: string
  readonly summary: string
  readonly projectId?: string
  readonly sessionId?: string
  readonly taskId?: string
  readonly deepLink?: string
  readonly sourceEventType?: string
  readonly status: NotificationStatus
  readonly attempts: number
  readonly maxAttempts: number
  readonly coalescedCount: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly nextAttemptAt: number
  readonly claimOwner?: string
  readonly claimedAt?: number
  readonly claimExpiresAt?: number
  readonly dispatchedAt?: number
  readonly deliveredAt?: number
  readonly channel?: string
  readonly externalId?: string
  readonly lastError?: string
  readonly suppressionReason?: string
}

/** Minimal auditable record emitted to audit.jsonl without unnecessary raw payload data. */
export interface NotificationAuditRecord {
  readonly ts: number
  readonly id: string
  readonly dedupeKey: string
  readonly category: NotificationCategory
  readonly importance: NotificationImportance
  readonly status: NotificationStatus
  readonly attempts: number
  readonly channel?: string
  readonly externalId?: string
  readonly error?: string
  readonly reason?: string
}

export interface NotificationDeliveryResult {
  readonly outcome: 'delivered' | 'failed' | 'unknown'
  readonly retryAfterMs?: number
  readonly error?: string
  readonly externalId?: string
}

export interface NotificationDeliveryAdapter {
  readonly channel: string
  deliver(record: NotificationOutboxRecord, signal?: AbortSignal): Promise<NotificationDeliveryResult>
}
