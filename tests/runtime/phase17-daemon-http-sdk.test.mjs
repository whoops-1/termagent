import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { TermAgentClient } from '../../dist/client/client.js'
import { startServer } from '../../dist/server/http.js'
import { SessionEventBus } from '../../dist/session/event-bus.js'
import { SessionStore } from '../../dist/session/store.js'

function makeFakeRuntime(cwd, store, events) {
  return {
    cwd,
    store,
    events,
    tasks: { list: async () => [] },
    daemonInfo: () => ({
      id: 'daemon-test-17',
      workspaceId: 'ws-test-17',
      pid: process.pid,
      mode: 'server',
      state: 'ready',
      startedAt: Date.now() - 5_000,
      heartbeatAt: Date.now(),
    }),
    getConfig: () => ({}),
    getProvider: () => ({ name: 'mock', model: 'mock-1' }),
    listAgents: async () => [],
    listSkills: async () => [],
  }
}

test('Phase 17 daemon HTTP API & TermAgentClient SDK: operational health, notifications, Telegram, and schedules', async () => {
  const prevStateRoot = process.env.TERMAGENT_STATE_ROOT
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-17-http-'))
  const stateRoot = path.join(root, 'state')
  const workspace = path.join(root, 'workspace')
  await fs.mkdir(workspace, { recursive: true })
  process.env.TERMAGENT_STATE_ROOT = stateRoot

  let server
  try {
    const events = new SessionEventBus()
    const store = new SessionStore(path.join(stateRoot, 'sessions'), events)
    const runtime = makeFakeRuntime(workspace, store, events)
    server = await startServer(runtime, { host: '127.0.0.1', port: 0, token: 'test-token-17' })
    const client = new TermAgentClient({ baseUrl: `http://127.0.0.1:${server.address().port}`, token: 'test-token-17' })

    // 1. /health advertises Phase 17 capabilities
    const health = await client.info()
    assert.ok(health.features.includes('operational-health'))
    assert.ok(health.features.includes('notifications'))
    assert.ok(health.features.includes('telegram-companion'))
    assert.ok(health.features.includes('automations'))

    // 2. Operational health + recovery endpoints
    const op = await client.operationalHealth()
    assert.equal(op.health.status, 'healthy')
    assert.equal(op.health.owner?.id, 'daemon-test-17')
    assert.equal(op.watchdog.processFailure, false)

    const rec = await client.recoverOperationalState()
    assert.equal(rec.outboxRecoveredPending, 0)
    assert.equal(rec.interruptedRunsRecovered, 0)

    // 3. Notifications outbox, preferences, and audit endpoints
    const enq = await client.enqueueNotification({
      dedupeKey: 'http-test-1',
      category: 'milestone',
      importance: 'high',
      title: 'HTTP test milestone',
      summary: 'Secret sk-live-1234567890abcdef should be redacted',
    })
    assert.equal(enq.action, 'enqueued')
    assert.ok(!enq.record.summary.includes('sk-live-1234567890abcdef'))

    const listNotif = await client.listNotifications()
    assert.equal(listNotif.records.length, 1)

    const prefs = await client.updateNotificationPreferences({ minImportance: 'high' })
    assert.equal(prefs.preferences.minImportance, 'high')
    assert.equal((await client.getNotificationPreferences()).preferences.minImportance, 'high')

    const audit = await client.notificationAudit(10)
    assert.ok(audit.entries.length >= 1)

    // 4. Telegram companion status, pairing challenge, and revocation
    const tgSt = await client.telegramStatus()
    assert.equal(tgSt.paired, false)
    const pairCh = await client.telegramCreatePairing()
    assert.ok(pairCh.code.length >= 16)
    assert.equal((await client.telegramStatus()).hasPendingChallenge, true)
    const rev = await client.telegramRevoke()
    assert.equal(rev.revoked, true)
    assert.equal(rev.status.hasPendingChallenge, false)

    // 5. Schedules CRUD, manual trigger, and durable execution ledger
    const created = await client.createSchedule({
      name: 'Morning check',
      timezone: 'Asia/Kolkata',
      trigger: { kind: 'cron', expression: '0 9 * * *' },
      prompt: 'Check repo status',
    })
    assert.equal(created.schedule.status, 'active')
    assert.equal((await client.listSchedules()).schedules.length, 1)

    const paused = await client.pauseSchedule(created.schedule.id)
    assert.equal(paused.schedule.status, 'paused')

    const resumed = await client.resumeSchedule(created.schedule.id)
    assert.equal(resumed.schedule.status, 'active')

    const triggered = await client.triggerSchedule(created.schedule.id)
    assert.equal(triggered.entry.source, 'manual')
    assert.equal((await client.listAutomationLedger(10)).entries.length, 1)

    const removed = await client.removeSchedule(created.schedule.id)
    assert.equal(removed.schedule.status, 'removed')
    assert.equal((await client.listSchedules()).schedules.length, 0)
  } finally {
    await server?.close?.()
    if (prevStateRoot === undefined) delete process.env.TERMAGENT_STATE_ROOT
    else process.env.TERMAGENT_STATE_ROOT = prevStateRoot
    await fs.rm(root, { recursive: true, force: true })
  }
})
