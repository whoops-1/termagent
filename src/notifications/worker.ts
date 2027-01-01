import crypto from 'node:crypto'
import type { NotificationOutbox, DispatchBatchSummary } from './outbox.js'
import type { TelegramCompanion } from './telegram.js'
import type { NotificationOutboxRecord } from './types.js'

export interface TelegramServiceOptions {
  readonly outbox: NotificationOutbox
  readonly telegram: TelegramCompanion
  readonly projectId?: string
  readonly pairingPollIntervalMs?: number
  readonly dispatchIntervalMs?: number
}

export interface TelegramTestMessageResult {
  readonly record: NotificationOutboxRecord
  readonly dispatch: DispatchBatchSummary
  readonly status: Awaited<ReturnType<TelegramCompanion['getStatus']>>
}

/**
 * Coordinates automatic pairing polling (only while a pairing challenge is pending),
 * immediate outbox dispatch when notifications are enqueued, and periodic retry flushing.
 * Uses unref'd timers so it never prevents clean Node exit.
 */
export class TelegramRuntimeService {
  readonly outbox: NotificationOutbox
  readonly telegram: TelegramCompanion
  readonly projectId?: string
  private readonly pairingPollIntervalMs: number
  private readonly dispatchIntervalMs: number
  private pairingTimer?: ReturnType<typeof setTimeout>
  private dispatchTimer?: ReturnType<typeof setTimeout>
  private pollingInFlight = false
  private dispatchInFlight = false
  private pairingErrorBackoffMs = 0
  private closed = false

  constructor(options: TelegramServiceOptions) {
    this.outbox = options.outbox
    this.telegram = options.telegram
    this.projectId = options.projectId
    this.pairingPollIntervalMs = Math.max(500, options.pairingPollIntervalMs ?? 2_500)
    this.dispatchIntervalMs = Math.max(1_000, options.dispatchIntervalMs ?? 10_000)
  }

  isPairingLoopActive(): boolean {
    return Boolean(this.pairingTimer) && !this.closed
  }

  /**
   * Begin lightweight background polling while a one-time pairing challenge is active.
   * Stops automatically once paired, expired, revoked, or closed.
   */
  ensurePairingPoller(): void {
    if (this.closed || this.telegram.ingressMode !== 'polling' || this.pairingTimer) return
    this.pairingErrorBackoffMs = 0
    this.schedulePairingTick(250)
  }

  stopPairingPoller(): void {
    if (this.pairingTimer) {
      clearTimeout(this.pairingTimer)
      this.pairingTimer = undefined
    }
    this.pairingErrorBackoffMs = 0
  }

  private schedulePairingTick(delayMs: number): void {
    if (this.closed || this.pairingTimer) return
    this.pairingTimer = setTimeout(() => {
      this.pairingTimer = undefined
      void this.runPairingTick()
    }, delayMs)
    ;(this.pairingTimer as any)?.unref?.()
  }

  private async runPairingTick(): Promise<void> {
    if (this.closed || this.pollingInFlight) return
    this.pollingInFlight = true
    try {
      const status = await this.telegram.getStatus()
      if (!status.tokenConfigured || !status.hasPendingChallenge || status.paired || status.ingressMode !== 'polling') {
        this.stopPairingPoller()
        return
      }
      const updates = await this.telegram.pollUpdates({ timeoutSeconds: 0, limit: 20 })
      this.pairingErrorBackoffMs = 0
      if (updates.some(u => u.action === 'paired')) {
        this.stopPairingPoller()
        this.scheduleDispatchSoon()
        return
      }
      this.schedulePairingTick(this.pairingPollIntervalMs)
    } catch {
      this.pairingErrorBackoffMs = Math.min(30_000, this.pairingErrorBackoffMs ? this.pairingErrorBackoffMs * 2 : 5_000)
      this.schedulePairingTick(this.pairingErrorBackoffMs)
    } finally {
      this.pollingInFlight = false
    }
  }

  /**
   * Attempt a prompt, bounded dispatch flush when a notification is enqueued.
   * Never throws; keeps failed/rate-limited records pending for retry.
   */
  async flushNow(maxBatch = 10, signal?: AbortSignal): Promise<DispatchBatchSummary> {
    if (this.closed || this.dispatchInFlight) {
      return { attempted: 0, delivered: 0, retried: 0, failed: 0, unknown: 0 }
    }
    this.dispatchInFlight = true
    try {
      const status = await this.telegram.getStatus()
      if (!status.tokenConfigured || !status.paired) {
        return { attempted: 0, delivered: 0, retried: 0, failed: 0, unknown: 0 }
      }
      const summary = await this.outbox.dispatchPending(this.telegram, { maxBatch, signal })
      if (summary.retried > 0) this.scheduleDispatchRetry()
      return summary
    } catch {
      this.scheduleDispatchRetry()
      return { attempted: 0, delivered: 0, retried: 0, failed: 0, unknown: 0 }
    } finally {
      this.dispatchInFlight = false
    }
  }

  scheduleDispatchSoon(delayMs = 100): void {
    if (this.closed || this.dispatchTimer) return
    this.dispatchTimer = setTimeout(() => {
      this.dispatchTimer = undefined
      void this.flushNow()
    }, delayMs)
    ;(this.dispatchTimer as any)?.unref?.()
  }

  private scheduleDispatchRetry(): void {
    this.scheduleDispatchSoon(this.dispatchIntervalMs)
  }

  async sendTestMessage(input: { title?: string; summary?: string } = {}): Promise<TelegramTestMessageResult> {
    const title = (input.title || 'TermAgent test notification').trim().slice(0, 140)
    const summary = (input.summary || 'Your Telegram companion is paired and working. Notifications and notify_owner messages will arrive here.').trim().slice(0, 500)
    const enqueued = await this.outbox.enqueue({
      dedupeKey: `owner.message:test:${Date.now()}:${crypto.randomBytes(4).toString('hex')}`,
      category: 'owner.message',
      importance: 'urgent',
      title,
      summary,
      projectId: this.projectId,
      sourceEventType: 'telegram.test',
    })
    const dispatch = await this.flushNow(5)
    const latest = (await this.outbox.get(enqueued.record.id)) ?? enqueued.record
    return {
      record: latest,
      dispatch,
      status: await this.telegram.getStatus(),
    }
  }

  close(): void {
    this.closed = true
    this.stopPairingPoller()
    if (this.dispatchTimer) {
      clearTimeout(this.dispatchTimer)
      this.dispatchTimer = undefined
    }
  }
}
