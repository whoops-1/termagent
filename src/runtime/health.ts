import type { AutomationManager } from '../automation/manager.js'
import type { NotificationOutbox } from '../notifications/outbox.js'
import { intentFromRuntimeEvent } from '../notifications/outbox.js'
import { redactNotificationText } from '../notifications/redact.js'
import type { TelegramCompanion } from '../notifications/telegram.js'
import type { DaemonOwnerPublicInfo } from '../server/daemon-owner.js'

/** Supervisor-compatible exit codes for daemon lifecycle management (systemd, Termux, PM2, Docker). */
export const SUPERVISOR_EXIT_CODES = Object.freeze({
  CLEAN_SHUTDOWN: 0,
  FATAL_ERROR: 1,
  TEMP_FAILURE: 75,
  CONFIG_ERROR: 78,
  WATCHDOG_STALE: 124,
  GRACEFUL_TIMEOUT: 143,
})

export type DaemonHealthStatus = 'healthy' | 'degraded' | 'unhealthy'

export interface ProviderConnectivityStatus {
  readonly id: string
  readonly ok: boolean
  readonly latencyMs?: number
  readonly error?: string
  readonly checkedAt: number
}

export interface DegradedReason {
  readonly code: string
  readonly component: 'heartbeat' | 'provider' | 'scheduler' | 'outbox' | 'telegram' | 'network'
  readonly severity: 'degraded' | 'fatal'
  readonly message: string
}

export interface DaemonHealthSnapshot {
  readonly status: DaemonHealthStatus
  readonly checkedAt: number
  readonly owner: DaemonOwnerPublicInfo | null
  readonly heartbeat: {
    readonly lastHeartbeatAt: number
    readonly ageMs: number
    readonly stale: boolean
    readonly staleThresholdMs: number
  }
  readonly providers: readonly ProviderConnectivityStatus[]
  readonly scheduler: {
    readonly activeSchedules: number
    readonly pausedSchedules: number
    readonly admittedJobs: number
    readonly runningJobs: number
    readonly failedRecentJobs: number
    readonly healthy: boolean
  }
  readonly outbox: {
    readonly pending: number
    readonly claimed: number
    readonly delivered: number
    readonly failed: number
    readonly unknown: number
    readonly suppressed: number
    readonly oldestPendingAgeMs?: number
  }
  readonly telegram: {
    readonly configured: boolean
    readonly paired: boolean
    readonly connected: boolean
    readonly lastError?: string
  }
  readonly degradedReasons: readonly DegradedReason[]
}

export interface WatchdogDecision {
  readonly status: DaemonHealthStatus
  /** True ONLY for internal process/heartbeat failure; NEVER true for ordinary Telegram/network outages. */
  readonly processFailure: boolean
  readonly recommendedExitCode?: number
  readonly consecutiveStaleTicks: number
  readonly notificationTransition?: 'degraded' | 'recovered'
  readonly snapshot: DaemonHealthSnapshot
}

export interface CollectHealthDeps {
  readonly owner?: DaemonOwnerPublicInfo | null
  readonly outbox?: NotificationOutbox
  readonly automationManager?: AutomationManager
  readonly telegram?: TelegramCompanion
  readonly providerProbes?: ReadonlyArray<{ id: string; probe: () => Promise<{ ok: boolean; latencyMs?: number; error?: string }> }>
  readonly telegramConnected?: boolean
  readonly telegramLastError?: string
  readonly staleHeartbeatThresholdMs?: number
  readonly outboxBacklogWarningCount?: number
  readonly nowMs?: number
}

export interface GracefulShutdownDeps {
  readonly timeoutMs?: number
  readonly stopScheduler?: () => Promise<void> | void
  readonly settleTasks?: () => Promise<void>
  readonly flushOutbox?: () => Promise<void>
  readonly releaseOwner?: () => Promise<void>
  readonly now?: () => number
}

export interface GracefulShutdownResult {
  readonly clean: boolean
  readonly exitCode: number
  readonly settledTasks: boolean
  readonly timedOut: boolean
  readonly durationMs: number
  readonly errors: readonly string[]
}

export interface OperationalRecoveryResult {
  readonly outboxRecoveredPending: number
  readonly outboxMarkedUnknown: number
  readonly interruptedRunsRecovered: number
  readonly interruptedRunIds: readonly string[]
}

/**
 * Collect a unified, non-secret operational health snapshot across the runtime owner,
 * heartbeat, provider connectivity, scheduler ledger, notification outbox, and Telegram companion.
 */
export async function collectDaemonHealth(deps: CollectHealthDeps): Promise<DaemonHealthSnapshot> {
  const nowMs = deps.nowMs ?? Date.now()
  const staleThresholdMs = Math.max(2_000, deps.staleHeartbeatThresholdMs ?? 30_000)
  const backlogWarn = Math.max(1, deps.outboxBacklogWarningCount ?? 50)
  const reasons: DegradedReason[] = []

  // 1. Runtime owner & heartbeat
  const owner = deps.owner ?? null
  const lastHeartbeatAt = owner?.heartbeatAt ?? nowMs
  const ageMs = Math.max(0, nowMs - lastHeartbeatAt)
  const stale = owner !== null && ageMs > staleThresholdMs
  if (stale) {
    reasons.push({
      code: 'heartbeat_stale',
      component: 'heartbeat',
      severity: 'fatal',
      message: `Daemon heartbeat is stale (${ageMs}ms > ${staleThresholdMs}ms)`,
    })
  }

  // 2. Provider connectivity probes (network/provider failure is degraded, never fatal)
  const providers: ProviderConnectivityStatus[] = []
  for (const probeSpec of deps.providerProbes ?? []) {
    const start = Date.now()
    try {
      const res = await probeSpec.probe()
      const entry: ProviderConnectivityStatus = {
        id: probeSpec.id,
        ok: res.ok,
        latencyMs: res.latencyMs ?? (Date.now() - start),
        error: res.error ? redactNotificationText(res.error, 160) : undefined,
        checkedAt: nowMs,
      }
      providers.push(entry)
      if (!res.ok) {
        reasons.push({
          code: `provider_unreachable:${probeSpec.id}`,
          component: 'provider',
          severity: 'degraded',
          message: `Provider ${probeSpec.id} connectivity failed: ${entry.error || 'unreachable'}`,
        })
      }
    } catch (error) {
      const msg = redactNotificationText(error instanceof Error ? error.message : String(error), 160)
      providers.push({ id: probeSpec.id, ok: false, latencyMs: Date.now() - start, error: msg, checkedAt: nowMs })
      reasons.push({
        code: `provider_unreachable:${probeSpec.id}`,
        component: 'provider',
        severity: 'degraded',
        message: `Provider ${probeSpec.id} probe threw: ${msg}`,
      })
    }
  }

  // 3. Scheduler health
  let activeSchedules = 0
  let pausedSchedules = 0
  let admittedJobs = 0
  let runningJobs = 0
  let failedRecentJobs = 0
  if (deps.automationManager) {
    const [schedules, ledger] = await Promise.all([
      deps.automationManager.listSchedules(),
      deps.automationManager.listLedger(50),
    ])
    for (const s of schedules) {
      if (s.status === 'active') activeSchedules++
      else if (s.status === 'paused') pausedSchedules++
    }
    for (const e of ledger) {
      if (e.status === 'admitted') admittedJobs++
      else if (e.status === 'running') runningJobs++
      else if (e.status === 'failed') failedRecentJobs++
    }
  }
  const schedulerHealthy = failedRecentJobs < 5
  if (!schedulerHealthy) {
    reasons.push({
      code: 'scheduler_elevated_failures',
      component: 'scheduler',
      severity: 'degraded',
      message: `Scheduler has ${failedRecentJobs} recent failed runs`,
    })
  }

  // 4. Outbox backlog
  let pending = 0
  let claimed = 0
  let delivered = 0
  let failed = 0
  let unknown = 0
  let suppressed = 0
  let oldestPendingAt: number | undefined
  if (deps.outbox) {
    const records = await deps.outbox.list()
    for (const rec of records) {
      if (rec.status === 'pending') {
        pending++
        if (oldestPendingAt === undefined || rec.createdAt < oldestPendingAt) oldestPendingAt = rec.createdAt
      } else if (rec.status === 'claimed') claimed++
      else if (rec.status === 'delivered') delivered++
      else if (rec.status === 'failed') failed++
      else if (rec.status === 'unknown') unknown++
      else if (rec.status === 'suppressed') suppressed++
    }
  }
  if (pending >= backlogWarn) {
    reasons.push({
      code: 'outbox_backlog_high',
      component: 'outbox',
      severity: 'degraded',
      message: `Notification outbox backlog has ${pending} pending items`,
    })
  }
  if (unknown > 0) {
    reasons.push({
      code: 'outbox_ambiguous_deliveries',
      component: 'outbox',
      severity: 'degraded',
      message: `${unknown} notification(s) ended in ambiguous unknown delivery state`,
    })
  }

  // 5. Telegram companion connectivity (disconnect is degraded, NEVER a process failure)
  let tgConfigured = false
  let tgPaired = false
  if (deps.telegram) {
    const st = await deps.telegram.getStatus(nowMs)
    tgConfigured = st.tokenConfigured
    tgPaired = st.paired
  }
  const tgConnected = deps.telegramConnected ?? (tgConfigured && tgPaired)
  const tgError = deps.telegramLastError ? redactNotificationText(deps.telegramLastError, 160) : undefined
  if (tgConfigured && tgPaired && !tgConnected) {
    reasons.push({
      code: 'telegram_disconnected',
      component: 'telegram',
      severity: 'degraded',
      message: tgError || 'Telegram companion transport disconnected',
    })
  }

  const hasFatal = reasons.some(r => r.severity === 'fatal')
  const status: DaemonHealthStatus = hasFatal ? 'unhealthy' : reasons.length > 0 ? 'degraded' : 'healthy'

  return {
    status,
    checkedAt: nowMs,
    owner,
    heartbeat: {
      lastHeartbeatAt,
      ageMs,
      stale,
      staleThresholdMs,
    },
    providers,
    scheduler: {
      activeSchedules,
      pausedSchedules,
      admittedJobs,
      runningJobs,
      failedRecentJobs,
      healthy: schedulerHealthy,
    },
    outbox: {
      pending,
      claimed,
      delivered,
      failed,
      unknown,
      suppressed,
      ...(oldestPendingAt !== undefined ? { oldestPendingAgeMs: Math.max(0, nowMs - oldestPendingAt) } : {}),
    },
    telegram: {
      configured: tgConfigured,
      paired: tgPaired,
      connected: tgConnected,
      ...(tgError ? { lastError: tgError } : {}),
    },
    degradedReasons: reasons,
  }
}

/**
 * Stateful daemon watchdog that tracks heartbeat staleness and emits deduplicated
 * `daemon.degraded` / `daemon.recovered` owner notifications on state transitions.
 * Never treats an ordinary Telegram or network outage as a fatal process failure.
 */
export class DaemonWatchdog {
  private readonly maxStaleTicks: number
  private readonly outbox?: NotificationOutbox
  private readonly ownerId: string
  private consecutiveStaleTicks = 0
  private lastStatus: DaemonHealthStatus = 'healthy'
  private transitionEpoch = 0

  constructor(options: { ownerId?: string; maxStaleTicks?: number; outbox?: NotificationOutbox } = {}) {
    this.ownerId = options.ownerId ?? `daemon-${process.pid}`
    this.maxStaleTicks = Math.max(1, options.maxStaleTicks ?? 2)
    this.outbox = options.outbox
  }

  async evaluate(snapshot: DaemonHealthSnapshot): Promise<WatchdogDecision> {
    if (snapshot.heartbeat.stale) {
      this.consecutiveStaleTicks++
    } else {
      this.consecutiveStaleTicks = 0
    }

    // Only stale internal heartbeat crosses into processFailure; Telegram/provider/network outages do NOT.
    const processFailure = this.consecutiveStaleTicks >= this.maxStaleTicks
    let notificationTransition: 'degraded' | 'recovered' | undefined

    const wasDegraded = this.lastStatus === 'degraded' || this.lastStatus === 'unhealthy'
    const isNowDegraded = snapshot.status === 'degraded' || snapshot.status === 'unhealthy'

    if (!wasDegraded && isNowDegraded) {
      this.transitionEpoch++
      notificationTransition = 'degraded'
      if (this.outbox) {
        const summary = snapshot.degradedReasons.map(r => r.message).join('; ') || 'Daemon entered degraded state'
        const intent = intentFromRuntimeEvent({
          type: 'daemon.degraded',
          dedupeKey: `daemon.degraded:${this.ownerId}:${this.transitionEpoch}`,
          title: 'TermAgent daemon degraded',
          summary,
          importance: processFailure ? 'urgent' : 'high',
          createdAt: snapshot.checkedAt,
        })
        if (intent) await this.outbox.enqueue(intent, snapshot.checkedAt)
      }
    } else if (wasDegraded && !isNowDegraded) {
      notificationTransition = 'recovered'
      if (this.outbox) {
        const intent = intentFromRuntimeEvent({
          type: 'daemon.recovered',
          dedupeKey: `daemon.recovered:${this.ownerId}:${this.transitionEpoch}`,
          title: 'TermAgent daemon recovered',
          summary: 'All runtime health checks returned to healthy state.',
          importance: 'normal',
          createdAt: snapshot.checkedAt,
        })
        if (intent) await this.outbox.enqueue(intent, snapshot.checkedAt)
      }
    }

    this.lastStatus = snapshot.status

    return {
      status: snapshot.status,
      processFailure,
      ...(processFailure ? { recommendedExitCode: SUPERVISOR_EXIT_CODES.WATCHDOG_STALE } : {}),
      consecutiveStaleTicks: this.consecutiveStaleTicks,
      notificationTransition,
      snapshot,
    }
  }
}

/**
 * Bounded graceful shutdown with task settlement, outbox flush, and supervisor-compatible exit semantics.
 */
export async function performGracefulShutdown(deps: GracefulShutdownDeps): Promise<GracefulShutdownResult> {
  const nowFn = deps.now ?? (() => Date.now())
  const startedAt = nowFn()
  const timeoutMs = Math.max(50, deps.timeoutMs ?? 10_000)
  const errors: string[] = []
  let settledTasks = true
  let timedOut = false

  try {
    await deps.stopScheduler?.()
  } catch (error) {
    errors.push(`stopScheduler: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (deps.settleTasks) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const outcome = await Promise.race([
        deps.settleTasks().then(() => 'settled' as const),
        new Promise<'timeout'>(resolve => {
          timer = setTimeout(() => resolve('timeout'), timeoutMs)
        }),
      ])
      if (outcome === 'timeout') {
        settledTasks = false
        timedOut = true
      }
    } catch (error) {
      settledTasks = false
      errors.push(`settleTasks: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  if (deps.flushOutbox) {
    try {
      await deps.flushOutbox()
    } catch (error) {
      errors.push(`flushOutbox: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (deps.releaseOwner) {
    try {
      await deps.releaseOwner()
    } catch (error) {
      errors.push(`releaseOwner: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const durationMs = Math.max(0, nowFn() - startedAt)
  const clean = !timedOut && errors.length === 0
  const exitCode = timedOut
    ? SUPERVISOR_EXIT_CODES.GRACEFUL_TIMEOUT
    : errors.length > 0
      ? SUPERVISOR_EXIT_CODES.FATAL_ERROR
      : SUPERVISOR_EXIT_CODES.CLEAN_SHUTDOWN

  return { clean, exitCode, settledTasks, timedOut, durationMs, errors }
}

/**
 * Unified restart recovery: reconciles stale outbox claims (`pending` vs post-dispatch `unknown`)
 * and marks interrupted automation runs cleanly without blindly re-executing side-effectful work.
 */
export async function recoverDaemonAfterRestart(deps: {
  outbox?: NotificationOutbox
  automationManager?: AutomationManager
  nowMs?: number
}): Promise<OperationalRecoveryResult> {
  const nowMs = deps.nowMs ?? Date.now()
  const outboxRecovery = deps.outbox
    ? await deps.outbox.recoverStaleClaims(nowMs)
    : { recoveredPending: 0, markedUnknown: 0 }
  const automationRecovery = deps.automationManager
    ? await deps.automationManager.recoverInterruptedRuns(nowMs)
    : { recovered: 0, entryIds: [] }

  return {
    outboxRecoveredPending: outboxRecovery.recoveredPending,
    outboxMarkedUnknown: outboxRecovery.markedUnknown,
    interruptedRunsRecovered: automationRecovery.recovered,
    interruptedRunIds: automationRecovery.entryIds,
  }
}
