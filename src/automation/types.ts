import type { NotificationImportance } from '../notifications/types.js'

export type ScheduleStatus = 'active' | 'paused' | 'completed' | 'removed'

export type ScheduleExecutionMode = 'agent' | 'script'

export interface AtTrigger {
  readonly kind: 'at'
  /** UTC epoch milliseconds for one-shot execution. */
  readonly atMs: number
}

export interface EveryTrigger {
  readonly kind: 'every'
  /** Recurring interval in milliseconds (minimum 60_000ms to prevent runaway scheduling). */
  readonly intervalMs: number
}

export interface CronTrigger {
  readonly kind: 'cron'
  /** Standard 5-field cron expression: minute hour dayOfMonth month dayOfWeek. */
  readonly expression: string
}

export type ScheduleTrigger = AtTrigger | EveryTrigger | CronTrigger

export interface ScheduleSessionPolicy {
  readonly model?: string
  readonly provider?: string
  readonly allowedSkills?: readonly string[]
  readonly maxToolRounds?: number
  readonly timeoutMs?: number
  readonly maxConsecutiveFailures?: number
}

export interface ScriptIsolationPolicy {
  /** Must be explicitly verified true before restricted script-only/no-agent jobs may execute. */
  readonly verified: boolean
  readonly workspaceRoot: string
  readonly timeoutMs: number
  readonly maxOutputBytes: number
  readonly networkDisabled?: boolean
}

export interface ScheduleRecord {
  readonly id: string
  readonly name: string
  readonly projectId?: string
  readonly workspaceCwd: string
  /** IANA timezone identifier (e.g. 'Asia/Kolkata', 'UTC', 'America/Los_Angeles'). */
  readonly timezone: string
  readonly trigger: ScheduleTrigger
  readonly mode: ScheduleExecutionMode
  /** Prompt for agent mode, or command/script payload for restricted script mode. */
  readonly prompt?: string
  readonly scriptCommand?: string
  readonly scriptIsolation?: ScriptIsolationPolicy
  readonly policy: ScheduleSessionPolicy
  readonly notifyOnComplete?: boolean
  readonly notifyOnFailure?: boolean
  readonly notifyImportance?: NotificationImportance
  readonly status: ScheduleStatus
  readonly nextRunAt?: number
  readonly runCount: number
  readonly consecutiveFailures: number
  readonly lastRunAt?: number
  readonly lastOutcome?: 'succeeded' | 'failed'
  readonly createdAt: number
  readonly updatedAt: number
}

export type AdmissionSource = 'schedule' | 'manual' | 'webhook'

export type ExecutionLedgerStatus = 'admitted' | 'running' | 'succeeded' | 'failed' | 'rejected'

export interface ExecutionLedgerEntry {
  readonly id: string
  readonly dedupeKey: string
  readonly source: AdmissionSource
  readonly scheduleId?: string
  readonly webhookId?: string
  readonly eventType?: string
  readonly sessionId: string
  readonly mode: ScheduleExecutionMode
  readonly status: ExecutionLedgerStatus
  readonly scheduledSlotAt?: number
  readonly admittedAt: number
  readonly startedAt?: number
  readonly finishedAt?: number
  readonly summary?: string
  readonly error?: string
  readonly deliveryStatus?: 'skipped' | 'enqueued' | 'failed'
  readonly deliveryError?: string
}

export interface WebhookTriggerConfig {
  readonly id: string
  readonly name: string
  readonly provider: 'github' | 'generic-hmac'
  readonly projectId?: string
  readonly workspaceCwd: string
  /** Only SHA-256 hash or runtime secret reference is used; secret is passed at verification or kept daemon-only. */
  readonly secretHash: string
  readonly allowedEvents?: readonly string[]
  readonly promptTemplate: string
  readonly policy: ScheduleSessionPolicy
  readonly enabled: boolean
  readonly createdAt: number
  readonly updatedAt: number
}

export interface WebhookInboundRequest {
  readonly webhookId: string
  readonly deliveryId: string
  readonly eventType: string
  readonly rawBody: string
  /** E.g. GitHub `X-Hub-Signature-256: sha256=<hex>`. */
  readonly signatureHeader: string
  /** Daemon-only shared secret for HMAC verification (never persisted in plaintext). */
  readonly secret: string
  readonly receivedAt?: number
}

export interface ScheduledCallerContext {
  /** True when the caller is executing inside a scheduled or webhook-triggered agent session. */
  readonly isScheduledSession?: boolean
  readonly scheduledDepth?: number
  readonly sessionId?: string
}

export interface AgentExecutionRequest {
  readonly ledgerId: string
  readonly sessionId: string
  readonly workspaceCwd: string
  readonly prompt: string
  readonly policy: ScheduleSessionPolicy
  readonly isScheduledSession: true
  readonly scheduledDepth: number
}

export interface AgentExecutionResult {
  readonly outcome: 'succeeded' | 'failed'
  readonly summary: string
  readonly error?: string
}

export interface AgentExecutionAdapter {
  execute(request: AgentExecutionRequest, signal?: AbortSignal): Promise<AgentExecutionResult>
}

export interface ScriptExecutionRequest {
  readonly ledgerId: string
  readonly command: string
  readonly isolation: ScriptIsolationPolicy
}

export interface ScriptExecutionResult {
  readonly outcome: 'succeeded' | 'failed'
  readonly summary: string
  readonly exitCode?: number
  readonly error?: string
}

export interface ScriptExecutionAdapter {
  execute(request: ScriptExecutionRequest, signal?: AbortSignal): Promise<ScriptExecutionResult>
}

export interface AutomationDeliveryReport {
  readonly ledgerId: string
  readonly scheduleId?: string
  readonly webhookId?: string
  readonly sessionId: string
  readonly projectId?: string
  readonly title: string
  readonly summary: string
  readonly outcome: 'succeeded' | 'failed'
  readonly importance: NotificationImportance
}

export interface AutomationDeliverySink {
  deliverReport(report: AutomationDeliveryReport): Promise<void>
}
