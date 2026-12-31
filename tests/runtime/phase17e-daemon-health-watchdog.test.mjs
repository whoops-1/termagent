import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { AutomationManager } from '../../dist/automation/index.js'
import { NotificationOutbox, TelegramCompanion } from '../../dist/notifications/index.js'
import {
  DaemonWatchdog,
  SUPERVISOR_EXIT_CODES,
  collectDaemonHealth,
  performGracefulShutdown,
  recoverDaemonAfterRestart,
} from '../../dist/runtime/health.js'

async function makeTempStateRoot(prefix = 'termagent-17e-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

test('Phase 17E: operational health snapshot, watchdog non-fatal network/Telegram degradation, and deduplicated notifications', async () => {
  const root = await makeTempStateRoot()
  try {
    let now = Date.UTC(2026, 5, 1, 10, 0, 0)
    const outbox = new NotificationOutbox({ stateRoot: root, now: () => now })
    const automationManager = new AutomationManager({ stateRoot: root, now: () => now })
    const telegram = new TelegramCompanion({
      stateRoot: root,
      botToken: '123456789:FAKE_TOKEN_1234567890ABCDEFGHIJKLMN',
      now: () => now,
    })

    // Pair Telegram owner
    const ch = await telegram.createPairingChallenge(now)
    await telegram.handleInboundUpdate({
      update_id: 1,
      message: { message_id: 1, text: `/start ${ch.code}`, chat: { id: 555000, type: 'private' }, from: { id: 555000 } },
    }, now)

    const owner = {
      id: 'daemon-1',
      workspaceId: 'ws-1',
      pid: process.pid,
      mode: 'server',
      state: 'ready',
      startedAt: now - 60_000,
      heartbeatAt: now,
      endpoint: 'http://127.0.0.1:4312',
    }

    const watchdog = new DaemonWatchdog({ ownerId: owner.id, maxStaleTicks: 2, outbox })

    // 1. Healthy baseline
    const snapHealthy = await collectDaemonHealth({
      owner,
      outbox,
      automationManager,
      telegram,
      telegramConnected: true,
      providerProbes: [{ id: 'cloudflare-workers-ai', probe: async () => ({ ok: true, latencyMs: 42 }) }],
      nowMs: now,
    })
    assert.equal(snapHealthy.status, 'healthy')
    assert.equal(snapHealthy.degradedReasons.length, 0)
    const d1 = await watchdog.evaluate(snapHealthy)
    assert.equal(d1.processFailure, false)
    assert.equal(d1.notificationTransition, undefined)

    // 2. Ordinary Telegram + provider network outage -> degraded, NOT processFailure!
    now += 5_000
    owner.heartbeatAt = now
    const snapOutage = await collectDaemonHealth({
      owner,
      outbox,
      automationManager,
      telegram,
      telegramConnected: false,
      telegramLastError: 'ECONNRESET contacting api.telegram.org',
      providerProbes: [{ id: 'cloudflare-workers-ai', probe: async () => ({ ok: false, error: 'network unreachable' }) }],
      nowMs: now,
    })
    assert.equal(snapOutage.status, 'degraded')
    assert.ok(snapOutage.degradedReasons.some(r => r.component === 'telegram'))
    assert.ok(snapOutage.degradedReasons.some(r => r.component === 'provider'))

    const d2 = await watchdog.evaluate(snapOutage)
    assert.equal(d2.processFailure, false)
    assert.equal(d2.notificationTransition, 'degraded')

    // Repeated degraded poll does NOT emit a duplicate daemon.degraded notification
    now += 5_000
    owner.heartbeatAt = now
    const d3 = await watchdog.evaluate({ ...snapOutage, checkedAt: now })
    assert.equal(d3.processFailure, false)
    assert.equal(d3.notificationTransition, undefined)
    assert.equal((await outbox.list({ category: 'daemon.degraded' })).length, 1)

    // 3. Recovery -> emits ONE daemon.recovered notification
    now += 5_000
    owner.heartbeatAt = now
    const snapRecovered = await collectDaemonHealth({
      owner,
      outbox,
      automationManager,
      telegram,
      telegramConnected: true,
      providerProbes: [{ id: 'cloudflare-workers-ai', probe: async () => ({ ok: true, latencyMs: 30 }) }],
      nowMs: now,
    })
    const d4 = await watchdog.evaluate(snapRecovered)
    assert.equal(d4.status, 'healthy')
    assert.equal(d4.notificationTransition, 'recovered')
    assert.equal((await outbox.list({ category: 'daemon.recovered' })).length, 1)

    // 4. Stale internal heartbeat -> after maxStaleTicks=2, marks processFailure with WATCHDOG_STALE exit code
    now += 45_000 // heartbeatAt is now 45s old (> 30s threshold)
    const snapStale1 = await collectDaemonHealth({ owner, staleHeartbeatThresholdMs: 30_000, nowMs: now })
    assert.equal(snapStale1.heartbeat.stale, true)
    const w1 = await watchdog.evaluate(snapStale1)
    assert.equal(w1.processFailure, false)
    assert.equal(w1.consecutiveStaleTicks, 1)

    now += 5_000
    const snapStale2 = await collectDaemonHealth({ owner, staleHeartbeatThresholdMs: 30_000, nowMs: now })
    const w2 = await watchdog.evaluate(snapStale2)
    assert.equal(w2.processFailure, true)
    assert.equal(w2.recommendedExitCode, SUPERVISOR_EXIT_CODES.WATCHDOG_STALE)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('Phase 17E: bounded graceful shutdown with clean settlement and timeout exit semantics', async () => {
  let ownerReleased = false
  let schedulerStopped = false
  let outboxFlushed = false

  const cleanRes = await performGracefulShutdown({
    timeoutMs: 500,
    stopScheduler: () => { schedulerStopped = true },
    settleTasks: async () => { await new Promise(r => setTimeout(r, 10)) },
    flushOutbox: async () => { outboxFlushed = true },
    releaseOwner: async () => { ownerReleased = true },
  })
  assert.equal(cleanRes.clean, true)
  assert.equal(cleanRes.exitCode, SUPERVISOR_EXIT_CODES.CLEAN_SHUTDOWN)
  assert.equal(schedulerStopped, true)
  assert.equal(outboxFlushed, true)
  assert.equal(ownerReleased, true)

  // Hung task hits bounded timeout -> returns GRACEFUL_TIMEOUT (143) and still releases owner
  let releasedOnTimeout = false
  const timeoutRes = await performGracefulShutdown({
    timeoutMs: 60,
    settleTasks: () => new Promise(() => {}), // never settles
    releaseOwner: async () => { releasedOnTimeout = true },
  })
  assert.equal(timeoutRes.clean, false)
  assert.equal(timeoutRes.timedOut, true)
  assert.equal(timeoutRes.exitCode, SUPERVISOR_EXIT_CODES.GRACEFUL_TIMEOUT)
  assert.equal(releasedOnTimeout, true)
})

test('Phase 17E: chaos matrix (abrupt kill, restart, Telegram 429/5xx, failed delivery, ambiguous timeout, scheduler restart)', async () => {
  const root = await makeTempStateRoot()
  try {
    let now = Date.UTC(2026, 5, 1, 14, 0, 0)
    const outbox = new NotificationOutbox({
      stateRoot: root,
      defaultMaxAttempts: 3,
      baseRetryDelayMs: 5_000,
      defaultClaimTtlMs: 10_000,
      now: () => now,
    })
    const automation = new AutomationManager({ stateRoot: root, now: () => now })

    // 1. Simulate abrupt kill during:
    //    (a) a running scheduled job
    //    (b) a pre-dispatch outbox claim
    //    (c) a post-dispatch outbox claim
    const sch = await automation.createSchedule({
      name: 'Nightly sync',
      workspaceCwd: root,
      timezone: 'UTC',
      trigger: { kind: 'every', intervalMs: 60_000 },
      prompt: 'Sync repo',
    })
    const manual = await automation.triggerManual(sch.id)
    // Manually mark ledger entry as running to simulate abrupt SIGKILL mid-execution
    const ledgerJson = JSON.parse(await fs.readFile(automation.ledgerPath, 'utf8'))
    ledgerJson.entries[0].status = 'running'
    ledgerJson.entries[0].startedAt = now
    await fs.writeFile(automation.ledgerPath, JSON.stringify(ledgerJson, null, 2))

    const nPre = await outbox.enqueue({ dedupeKey: 'k-pre', category: 'run.completed', importance: 'normal', title: 'Pre', summary: 'Pre' }, now)
    const nPost = await outbox.enqueue({ dedupeKey: 'k-post', category: 'run.failed', importance: 'high', title: 'Post', summary: 'Post' }, now)
    await outbox.claimNext('killed-pid', { nowMs: now, claimTtlMs: 10_000 })
    await outbox.claimNext('killed-pid', { nowMs: now, claimTtlMs: 10_000 })
    await outbox.markDispatched(nPost.record.id, now + 50)

    // Daemon restarts 20s later
    now += 20_000
    const recovery = await recoverDaemonAfterRestart({ outbox, automationManager: automation, nowMs: now })
    assert.equal(recovery.interruptedRunsRecovered, 1)
    assert.equal(recovery.interruptedRunIds[0], manual.id)
    assert.equal(recovery.outboxRecoveredPending, 1)
    assert.equal(recovery.outboxMarkedUnknown, 1)
    assert.equal((await outbox.get(nPre.record.id))?.status, 'pending')
    assert.equal((await outbox.get(nPost.record.id))?.status, 'unknown')

    // Scheduler continues cleanly after restart and admits next future slot
    now += 60_000
    const nextDue = await automation.admitDueSchedules(now)
    assert.equal(nextDue.length, 1)

    // 2. Telegram 429, 5xx, failed delivery, and ambiguous timeout matrix
    const responses = [
      () => new Response(JSON.stringify({ ok: false, error_code: 429, parameters: { retry_after: 3 } }), { status: 429 }),
      () => new Response(JSON.stringify({ ok: false, description: 'Bad Gateway' }), { status: 502 }),
      () => { throw new Error('ETIMEDOUT socket hang up') },
    ]
    let idx = 0
    const tg = new TelegramCompanion({
      stateRoot: root,
      botToken: '123456789:CHAOS_FAKE_TOKEN_1234567890ABCDEFGHIJ',
      minChatIntervalMs: 0,
      fetchImpl: async () => responses[idx++](),
      now: () => now,
    })
    const ch = await tg.createPairingChallenge(now)
    await tg.handleInboundUpdate({
      update_id: 1,
      message: { message_id: 1, text: `/start ${ch.code}`, chat: { id: 888999, type: 'private' }, from: { id: 888999 } },
    }, now)

    // Attempt 1 (429 retry_after=3s) -> retried
    const b1 = await outbox.dispatchPending(tg, { nowMs: now, maxBatch: 1 })
    assert.equal(b1.retried, 1)

    // Attempt 2 (502 Bad Gateway, maxAttempts=2 exhausted) -> terminal failed
    now += 4_000
    const b2 = await outbox.dispatchPending(tg, { nowMs: now, maxBatch: 1 })
    assert.equal(b2.failed, 1)
    assert.equal((await outbox.get(nPre.record.id))?.status, 'failed')

    // Attempt 3 (new item hits ETIMEDOUT) -> ambiguous unknown
    const nTimeout = await outbox.enqueue({ dedupeKey: 'k-to', category: 'milestone', importance: 'high', title: 'Timeout', summary: 'Timeout' }, now)
    const b3 = await outbox.dispatchPending(tg, { nowMs: now, maxBatch: 1 })
    assert.equal(b3.unknown, 1)
    assert.equal((await outbox.get(nTimeout.record.id))?.status, 'unknown')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
