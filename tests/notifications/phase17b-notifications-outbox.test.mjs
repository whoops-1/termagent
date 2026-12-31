import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  NotificationOutbox,
  OUTBOX_SCHEMA,
  computeQuietHoursEndMs,
  createNotifyOwnerTool,
  intentFromRuntimeEvent,
  isWithinQuietHours,
  redactNotificationText,
} from '../../dist/notifications/index.js'
import { builtinTools } from '../../dist/tools/builtin.js'

async function makeTempStateRoot(prefix = 'termagent-17b-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

test('Phase 17B: canonical event-to-intent mapping and secret redaction at boundary', async () => {
  const intent = intentFromRuntimeEvent({
    type: 'permission.required',
    projectId: 'proj_1',
    sessionId: 'sess_1',
    permissionId: 'perm_42',
    title: 'Shell command needs approval',
    summary: 'curl -H "Authorization: Bearer sk-live-secret1234567890" https://api.example.com?api_key=mysecretval',
    deepLink: 'termagent://session/sess_1?permission=perm_42',
  })

  assert.ok(intent)
  assert.equal(intent.category, 'permission.required')
  assert.equal(intent.importance, 'urgent')
  assert.equal(intent.dedupeKey, 'permission.required:proj_1:sess_1:perm_42')
  assert.ok(!intent.summary.includes('sk-live-secret1234567890'))
  assert.ok(!intent.summary.includes('mysecretval'))
  assert.ok(intent.summary.includes('[REDACTED]'))

  // Non-notifiable event returns null
  assert.equal(intentFromRuntimeEvent({ type: 'token.delta', summary: 'hi' }), null)

  // Additional secret classes
  const redacted = redactNotificationText(
    'cfut_abcdef1234567890 AIzaSyD1234567890abcdefg 123456789:AAH1234567890abcdefghijklmnopqrstuv DB_PASSWORD=supersecret',
  )
  assert.ok(!redacted.includes('cfut_abcdef1234567890'))
  assert.ok(!redacted.includes('AIzaSyD1234567890abcdefg'))
  assert.ok(!redacted.includes('123456789:AAH'))
  assert.ok(!redacted.includes('supersecret'))
  assert.ok(redacted.includes('[REDACTED_BOT_TOKEN]'))
})

test('Phase 17B: dedupe identity, coalescing window, and minimal audit log without raw payloads', async () => {
  const root = await makeTempStateRoot()
  try {
    let now = 1_700_000_000_000
    const outbox = new NotificationOutbox({ stateRoot: root, now: () => now })

    const first = await outbox.enqueue({
      dedupeKey: 'task.completed:p1:s1:t1',
      category: 'task.completed',
      importance: 'normal',
      title: 'Build finished',
      summary: 'Compiled 42 files cleanly with TOKEN=ghp_1234567890abcdef',
      projectId: 'p1',
      sessionId: 's1',
      taskId: 't1',
    })
    assert.equal(first.action, 'enqueued')
    assert.equal(first.record.status, 'pending')
    assert.ok(!first.record.summary.includes('ghp_1234567890abcdef'))

    // Exact dedupeKey returns deduped without creating a second record
    const dup = await outbox.enqueue({
      dedupeKey: 'task.completed:p1:s1:t1',
      category: 'task.completed',
      importance: 'normal',
      title: 'Build finished',
      summary: 'Duplicate',
      projectId: 'p1',
      sessionId: 's1',
      taskId: 't1',
    })
    assert.equal(dup.action, 'deduped')
    assert.equal(dup.record.id, first.record.id)

    // Within 30s coalesce window, same category+scope coalesces and escalates importance
    now += 5_000
    const coalesced = await outbox.enqueue({
      dedupeKey: 'task.completed:p1:s1:t1:v2',
      category: 'task.completed',
      importance: 'high',
      title: 'Build & tests finished',
      summary: 'All 97 tests passed',
      projectId: 'p1',
      sessionId: 's1',
      taskId: 't1',
    })
    assert.equal(coalesced.action, 'coalesced')
    assert.equal(coalesced.record.id, first.record.id)
    assert.equal(coalesced.record.coalescedCount, 1)
    assert.equal(coalesced.record.importance, 'high')

    const all = await outbox.list()
    assert.equal(all.length, 1)

    // Audit log must exist and must NOT store raw title/summary or secrets
    const auditRaw = await fs.readFile(outbox.auditPath, 'utf8')
    assert.ok(!auditRaw.includes('Compiled 42 files'))
    assert.ok(!auditRaw.includes('ghp_1234567890abcdef'))
    const auditEntries = await outbox.readAuditLog()
    assert.equal(auditEntries.length, 2)
    assert.equal(auditEntries[0].id, first.record.id)
    assert.equal(auditEntries[1].reason, 'coalesced:1')

    // Envelope schema check on disk
    const rawOutbox = JSON.parse(await fs.readFile(outbox.outboxPath, 'utf8'))
    assert.equal(rawOutbox.schema, OUTBOX_SCHEMA)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('Phase 17B: preferences (category, importance, mute filters, overnight quiet hours, rate limits)', async () => {
  const root = await makeTempStateRoot()
  try {
    // 2026-06-01T23:30:00Z -> inside 22:00-07:00 UTC quiet hours
    const quietNow = Date.UTC(2026, 5, 1, 23, 30, 0)
    assert.equal(isWithinQuietHours(quietNow, { enabled: true, startHour: 22, endHour: 7, timezoneOffsetMinutes: 0 }), true)
    assert.equal(isWithinQuietHours(Date.UTC(2026, 5, 2, 7, 0, 0), { enabled: true, startHour: 22, endHour: 7, timezoneOffsetMinutes: 0 }), false)
    assert.equal(
      computeQuietHoursEndMs(quietNow, { enabled: true, startHour: 22, endHour: 7, timezoneOffsetMinutes: 0 }),
      Date.UTC(2026, 5, 2, 7, 0, 0),
    )

    const outbox = new NotificationOutbox({ stateRoot: root, now: () => quietNow })
    await outbox.updatePreferences({
      minImportance: 'normal',
      categories: { 'milestone': false },
      mutedProjects: ['proj_muted'],
      mutedSessions: ['sess_muted'],
      mutedTasks: ['task_muted'],
      quietHours: { enabled: true, startHour: 22, endHour: 7, timezoneOffsetMinutes: 0, allowUrgent: true },
      coalesceWindowMs: 0,
      rateLimit: { maxPerWindow: 2, windowMs: 60_000 },
    })

    // Suppressed by minImportance
    const lowRes = await outbox.enqueue({
      dedupeKey: 'k1',
      category: 'run.completed',
      importance: 'low',
      title: 'Low',
      summary: 'Low',
    })
    assert.equal(lowRes.action, 'suppressed')
    assert.equal(lowRes.record.suppressionReason, 'below_min_importance')

    // Suppressed by disabled category
    const catRes = await outbox.enqueue({
      dedupeKey: 'k2',
      category: 'milestone',
      importance: 'high',
      title: 'Milestone',
      summary: 'Reached',
    })
    assert.equal(catRes.action, 'suppressed')
    assert.equal(catRes.record.suppressionReason, 'category_disabled')

    // Suppressed by muted project/session/task
    const projRes = await outbox.enqueue({
      dedupeKey: 'k3',
      category: 'run.failed',
      importance: 'high',
      title: 'Failed',
      summary: 'Err',
      projectId: 'proj_muted',
    })
    assert.equal(projRes.record.suppressionReason, 'project_muted')

    const sessRes = await outbox.enqueue({
      dedupeKey: 'k4',
      category: 'run.failed',
      importance: 'high',
      title: 'Failed',
      summary: 'Err',
      sessionId: 'sess_muted',
    })
    assert.equal(sessRes.record.suppressionReason, 'session_muted')

    const taskRes = await outbox.enqueue({
      dedupeKey: 'k5',
      category: 'task.failed',
      importance: 'high',
      title: 'Failed',
      summary: 'Err',
      taskId: 'task_muted',
    })
    assert.equal(taskRes.record.suppressionReason, 'task_muted')

    // Normal notification during quiet hours is deferred until 07:00 UTC
    const deferredRes = await outbox.enqueue({
      dedupeKey: 'k6',
      category: 'run.completed',
      importance: 'normal',
      title: 'Done',
      summary: 'Done',
    })
    assert.equal(deferredRes.action, 'enqueued')
    assert.equal(deferredRes.record.nextAttemptAt, Date.UTC(2026, 5, 2, 7, 0, 0))

    // Urgent notification bypasses quiet hours
    const urgentRes = await outbox.enqueue({
      dedupeKey: 'k7',
      category: 'permission.required',
      importance: 'urgent',
      title: 'Approve command',
      summary: 'Needs approval',
    })
    assert.equal(urgentRes.record.nextAttemptAt, quietNow)

    // Claiming now gets only the urgent record, not the quiet-hours-deferred record
    const claimed = await outbox.claimNext('w1', { nowMs: quietNow, channel: 'test' })
    assert.equal(claimed?.id, urgentRes.record.id)
    assert.equal(await outbox.claimNext('w1', { nowMs: quietNow, channel: 'test' }), null)

    // Rate limit enforcement: after 2 delivered in 60s window, 3rd cannot be claimed until window passes
    const dayNow = Date.UTC(2026, 5, 2, 10, 0, 0)
    await outbox.completeDelivery(urgentRes.record.id, { outcome: 'delivered', externalId: 'ext-1' }, dayNow)
    const r2 = await outbox.enqueue({ dedupeKey: 'rl-2', category: 'run.completed', importance: 'normal', title: 'R2', summary: 'R2' }, dayNow)
    const r3 = await outbox.enqueue({ dedupeKey: 'rl-3', category: 'run.completed', importance: 'normal', title: 'R3', summary: 'R3' }, dayNow)

    const c2 = await outbox.claimNext('w1', { nowMs: dayNow, channel: 'test' })
    assert.ok(c2)
    await outbox.completeDelivery(c2.id, { outcome: 'delivered', externalId: 'ext-2' }, dayNow)

    // 2 delivered at dayNow -> rate limit reached, cannot claim at dayNow + 10s
    assert.equal(await outbox.claimNext('w1', { nowMs: dayNow + 10_000, channel: 'test' }), null)
    // After 60s window expires, next record becomes claimable
    const c3 = await outbox.claimNext('w1', { nowMs: dayNow + 60_001, channel: 'test' })
    assert.ok(c3 && (c3.id === r2.record.id || c3.id === r3.record.id || c3.id === deferredRes.record.id))
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('Phase 17B: retry backoff, Retry-After, restart stale-claim recovery, and isolated dispatch', async () => {
  const root = await makeTempStateRoot()
  try {
    let now = 1_700_000_000_000
    const outbox = new NotificationOutbox({
      stateRoot: root,
      defaultMaxAttempts: 2,
      baseRetryDelayMs: 5_000,
      defaultClaimTtlMs: 10_000,
      now: () => now,
    })

    // 1. Pre-dispatch crash recovery -> returns to pending
    const preCrash = await outbox.enqueue({
      dedupeKey: 'crash-pre',
      category: 'run.completed',
      importance: 'normal',
      title: 'Pre-crash',
      summary: 'Crash before HTTP call',
    })
    const cPre = await outbox.claimNext('dead-worker-1', { nowMs: now, claimTtlMs: 10_000 })
    assert.equal(cPre?.id, preCrash.record.id)

    // 2. Post-dispatch crash recovery -> transitions to unknown (never blindly resent!)
    const postCrash = await outbox.enqueue({
      dedupeKey: 'crash-post',
      category: 'run.failed',
      importance: 'high',
      title: 'Post-crash',
      summary: 'Crash after HTTP call started',
    })
    const cPost = await outbox.claimNext('dead-worker-2', { nowMs: now, claimTtlMs: 10_000 })
    assert.equal(cPost?.id, postCrash.record.id)
    await outbox.markDispatched(postCrash.record.id, now + 100)

    // Simulate daemon restart after claim TTL expires
    now += 15_000
    const recovered = await outbox.recoverStaleClaims(now)
    assert.equal(recovered.recoveredPending, 1)
    assert.equal(recovered.markedUnknown, 1)

    const afterPre = await outbox.get(preCrash.record.id)
    const afterPost = await outbox.get(postCrash.record.id)
    assert.equal(afterPre?.status, 'pending')
    assert.equal(afterPost?.status, 'unknown')

    // 3. Isolated dispatch with Retry-After and adapter crash (never throws into caller)
    const retryItem = await outbox.enqueue({
      dedupeKey: 'retry-429',
      category: 'milestone',
      importance: 'high',
      title: 'Milestone',
      summary: 'Rate limited once',
    })

    let calls = 0
    const flakyAdapter = {
      channel: 'mock-webhook',
      async deliver(record) {
        calls++
        if (record.id === retryItem.record.id && calls === 1) {
          return { outcome: 'failed', retryAfterMs: 12_000, error: 'HTTP 429 Bearer secret_tok_123456789' }
        }
        if (record.id === preCrash.record.id) {
          throw new Error('ETIMEDOUT while waiting for upstream socket')
        }
        return { outcome: 'delivered', externalId: `msg-${calls}` }
      },
    }

    const batch1 = await outbox.dispatchPending(flakyAdapter, { nowMs: now, maxBatch: 5 })
    assert.equal(batch1.attempted, 2)
    assert.equal(batch1.retried, 1)
    assert.equal(batch1.unknown, 1)

    const retryState = await outbox.get(retryItem.record.id)
    assert.equal(retryState?.status, 'pending')
    assert.equal(retryState?.nextAttemptAt, now + 12_000)
    assert.ok(!retryState?.lastError?.includes('secret_tok_123456789'))

    // Advance past Retry-After -> succeeds on attempt 2
    now += 12_001
    const batch2 = await outbox.dispatchPending(flakyAdapter, { nowMs: now, maxBatch: 5 })
    assert.equal(batch2.attempted, 1)
    assert.equal(batch2.delivered, 1)
    assert.equal((await outbox.get(retryItem.record.id))?.status, 'delivered')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('Phase 17B: notify_owner tool enforces pairing policy, rejects recipient args, and default registry has no send_message', async () => {
  const root = await makeTempStateRoot()
  try {
    const outbox = new NotificationOutbox({ stateRoot: root })
    let paired = false
    const tool = createNotifyOwnerTool({
      outbox,
      policy: {
        isOwnerPaired: () => paired,
        projectId: 'proj_alpha',
      },
    })

    // Schema must have no recipient/target fields
    const propKeys = Object.keys(tool.schema.properties)
    assert.deepEqual(propKeys.sort(), ['importance', 'summary', 'title'])
    assert.equal(tool.schema.additionalProperties, false)

    const dummyCtx = {
      sessionID: 'sess_tool_1',
      agent: 'build',
      cwd: root,
      abort: new AbortController().signal,
      toolCallId: 'tc_1',
    }

    // Rejects arbitrary recipient argument at preflight
    await assert.rejects(
      () => tool.preflight({ title: 'Hi', summary: 'Test', recipient: '@someone' }, dummyCtx),
      /does not accept a target or recipient argument/,
    )

    // Blocked when owner is not paired
    const blocked = await tool.execute({ title: 'Ready', summary: 'Done' }, dummyCtx)
    assert.equal(blocked.metadata.queued, false)
    assert.equal(blocked.metadata.reason, 'owner_not_paired')
    assert.equal((await outbox.list()).length, 0)

    // Enqueues redacted owner.message when paired
    paired = true
    const ok = await tool.execute(
      { title: 'Deploy ready', summary: 'Finished build with sk-ant-secret1234567890', importance: 'high' },
      dummyCtx,
    )
    assert.equal(ok.metadata.queued, true)
    assert.equal(ok.metadata.action, 'enqueued')

    const records = await outbox.list()
    assert.equal(records.length, 1)
    assert.equal(records[0].category, 'owner.message')
    assert.equal(records[0].projectId, 'proj_alpha')
    assert.ok(!records[0].summary.includes('sk-ant-secret1234567890'))

    // Default builtin tool registry must NEVER expose generic send_message
    const builtins = builtinTools({})
    assert.equal(builtins.some(t => t.name === 'send_message'), false)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
