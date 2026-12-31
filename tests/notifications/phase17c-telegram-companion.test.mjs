import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  NotificationOutbox,
  TELEGRAM_MAX_MESSAGE_LENGTH,
  TELEGRAM_STATE_SCHEMA,
  TelegramCompanion,
  createNotifyOwnerTool,
  formatTelegramNotification,
  intentFromRuntimeEvent,
  redactTelegramError,
} from '../../dist/notifications/index.js'
import { sanitizeDaemonChildEnv } from '../../dist/util/child-env.js'

async function makeTempStateRoot(prefix = 'termagent-17c-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

test('Phase 17C: owner pairing lifecycle (hash-only storage, private-only, expiry, one-time use, rate limit, revocation)', async () => {
  const root = await makeTempStateRoot()
  try {
    let now = 1_700_000_000_000
    const tg = new TelegramCompanion({
      stateRoot: root,
      botToken: '123456789:TEST_FAKE_TOKEN_ABCDEFGHIJKLMNOPQRSTUVWXYZ',
      ingressMode: 'polling',
      pairingTtlMs: 60_000,
      maxFailedPairingAttempts: 2,
      now: () => now,
    })

    assert.equal(await tg.isOwnerPaired(), false)
    const challenge = await tg.createPairingChallenge(now)
    assert.ok(challenge.code.length >= 16)

    // Plaintext code and bot token must NEVER be persisted on disk
    const rawState = await fs.readFile(tg.statePath, 'utf8')
    assert.ok(!rawState.includes(challenge.code))
    assert.ok(!rawState.includes('TEST_FAKE_TOKEN'))
    assert.equal(JSON.parse(rawState).schema, TELEGRAM_STATE_SCHEMA)

    // Group chat must be rejected
    const groupRes = await tg.handleInboundUpdate({
      update_id: 100,
      message: {
        message_id: 1,
        text: `/start ${challenge.code}`,
        chat: { id: -999, type: 'group' },
        from: { id: 10, is_bot: false },
      },
    }, now)
    assert.equal(groupRes.action, 'non_private_rejected')
    assert.equal(await tg.isOwnerPaired(), false)

    // Duplicate update_id is ignored
    const dupRes = await tg.handleInboundUpdate({
      update_id: 100,
      message: {
        message_id: 1,
        text: `/start ${challenge.code}`,
        chat: { id: 42, type: 'private' },
        from: { id: 42, is_bot: false },
      },
    }, now)
    assert.equal(dupRes.action, 'duplicate_ignored')

    // Bot sender rejected
    const botRes = await tg.handleInboundUpdate({
      update_id: 101,
      message: {
        message_id: 2,
        text: `/start ${challenge.code}`,
        chat: { id: 42, type: 'private' },
        from: { id: 99, is_bot: true },
      },
    }, now)
    assert.equal(botRes.action, 'bot_sender_rejected')

    // Wrong code increments rate limit; 3rd failure is rate-limited
    const bad1 = await tg.handleInboundUpdate({
      update_id: 102,
      message: { message_id: 3, text: '/start wrong1', chat: { id: 42, type: 'private' }, from: { id: 42 } },
    }, now)
    assert.equal(bad1.action, 'invalid_code')
    const bad2 = await tg.handleInboundUpdate({
      update_id: 103,
      message: { message_id: 4, text: '/start wrong2', chat: { id: 42, type: 'private' }, from: { id: 42 } },
    }, now)
    assert.equal(bad2.action, 'invalid_code')
    const rl = await tg.handleInboundUpdate({
      update_id: 104,
      message: { message_id: 5, text: `/start ${challenge.code}`, chat: { id: 42, type: 'private' }, from: { id: 42 } },
    }, now)
    assert.equal(rl.action, 'rate_limited')

    // Advance past pairing expiry -> expired_code (after rate limit window passes)
    now += 20 * 60_000
    const exp = await tg.handleInboundUpdate({
      update_id: 105,
      message: { message_id: 6, text: `/start ${challenge.code}`, chat: { id: 42, type: 'private' }, from: { id: 42 } },
    }, now)
    assert.equal(exp.action, 'expired_code')

    // Fresh challenge -> succeeds via /start <code>
    const fresh = await tg.createPairingChallenge(now)
    const ok = await tg.handleInboundUpdate({
      update_id: 106,
      message: {
        message_id: 7,
        text: `/start ${fresh.code}`,
        chat: { id: 604945, type: 'private', username: 'owner_user' },
        from: { id: 604945, first_name: 'Owner' },
      },
    }, now)
    assert.equal(ok.action, 'paired')
    assert.equal(ok.owner?.chatId, 604945)
    assert.equal(await tg.isOwnerPaired(), true)

    // Another private chat cannot hijack pairing
    const hijack = await tg.handleInboundUpdate({
      update_id: 107,
      message: {
        message_id: 8,
        text: `/start ${fresh.code}`,
        chat: { id: 777777, type: 'private' },
        from: { id: 777777 },
      },
    }, now)
    assert.equal(hijack.action, 'already_paired')
    assert.equal(hijack.handled, false)

    // Deferred control/approval commands stay deferred
    const deferred = await tg.handleInboundUpdate({
      update_id: 108,
      message: {
        message_id: 9,
        text: '/approve perm_1',
        chat: { id: 604945, type: 'private' },
        from: { id: 604945 },
      },
    }, now)
    assert.equal(deferred.action, 'deferred_control_command')
    assert.ok(deferred.replyText?.includes('deferred'))

    // Status masks chat ID and never exposes bot token
    const status = await tg.getStatus(now)
    assert.equal(status.paired, true)
    assert.equal(status.tokenConfigured, true)
    assert.equal(status.owner?.chatIdMasked, '**4945')
    assert.ok(!JSON.stringify(status).includes('TEST_FAKE_TOKEN'))

    // Revocation clears owner and re-using consumed code fails
    await tg.revokeOwner(now)
    assert.equal(await tg.isOwnerPaired(), false)
    const reuse = await tg.handleInboundUpdate({
      update_id: 109,
      message: {
        message_id: 10,
        text: `/start ${fresh.code}`,
        chat: { id: 604945, type: 'private' },
        from: { id: 604945 },
      },
    }, now)
    assert.equal(reuse.action, 'invalid_code')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('Phase 17C: single ingress mode, pacing, 429 retry_after, formatting cap, ambiguous delivery, and env scrubbing', async () => {
  const root = await makeTempStateRoot()
  try {
    let now = 1_700_000_000_000
    const sleeps = []
    const sentPayloads = []
    let mode = '429'
    const fakeToken = '987654321:FAKE_BOT_TOKEN_1234567890ABCDEFGHIJKLMN'

    const mockFetch = async (url, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {}
      sentPayloads.push({ url: String(url), body })
      if (mode === '429') {
        mode = 'ok'
        return new Response(
          JSON.stringify({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 7 } }),
          { status: 429, headers: { 'content-type': 'application/json' } },
        )
      }
      if (mode === 'timeout') {
        throw new Error(`ETIMEDOUT calling https://api.telegram.org/bot${fakeToken}/sendMessage`)
      }
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 500 + sentPayloads.length } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }

    const tg = new TelegramCompanion({
      stateRoot: root,
      botToken: fakeToken,
      ingressMode: 'webhook',
      webhookSecret: 'hook-secret-123',
      minChatIntervalMs: 1_100,
      fetchImpl: mockFetch,
      now: () => now,
      sleep: async (ms) => {
        sleeps.push(ms)
        now += ms
      },
    })

    // Single ingress mode: webhook mode rejects pollUpdates()
    await assert.rejects(() => tg.pollUpdates(), /polling ingress is disabled/)

    // Webhook secret validation
    const ch = await tg.createPairingChallenge(now)
    await assert.rejects(
      () => tg.handleWebhookRequest({ update_id: 1 }, 'wrong-secret', now),
      /Invalid Telegram webhook secret/,
    )
    const paired = await tg.handleWebhookRequest(
      {
        update_id: 1,
        message: { message_id: 1, text: `/pair ${ch.code}`, chat: { id: 112233, type: 'private' }, from: { id: 112233 } },
      },
      'hook-secret-123',
      now,
    )
    assert.equal(paired.action, 'paired')

    // Wire with NotificationOutbox + notify_owner tool
    const outbox = new NotificationOutbox({ stateRoot: root, now: () => now })
    const notifyTool = createNotifyOwnerTool({
      outbox,
      policy: { isOwnerPaired: () => tg.isOwnerPaired(), projectId: 'proj_tg' },
    })

    const toolRes = await notifyTool.execute(
      { title: 'Build <green>', summary: 'All checks passed & ready!' },
      { sessionID: 's_tg', agent: 'build', cwd: root, abort: new AbortController().signal, toolCallId: 'tc_tg1' },
    )
    assert.equal(toolRes.metadata.queued, true)

    // First dispatch hits HTTP 429 retry_after=7 -> scheduled retry
    const b1 = await outbox.dispatchPending(tg, { nowMs: now, maxBatch: 5 })
    assert.equal(b1.retried, 1)
    const after429 = await outbox.get(toolRes.metadata.id)
    assert.equal(after429?.nextAttemptAt, now + 7_000)

    // Advance past retry_after -> delivered cleanly with HTML escaping
    now += 7_001
    const b2 = await outbox.dispatchPending(tg, { nowMs: now, maxBatch: 5 })
    assert.equal(b2.delivered, 1)
    assert.ok(sentPayloads[1].body.text.includes('Build &lt;green&gt;'))
    assert.ok(sentPayloads[1].body.text.includes('passed &amp; ready!'))

    // Enqueue permission.required with deepLink -> triggers per-chat pacing + timeout -> unknown (token redacted)
    mode = 'timeout'
    const permIntent = intentFromRuntimeEvent({
      type: 'permission.required',
      projectId: 'proj_tg',
      sessionId: 's_tg',
      permissionId: 'p_99',
      title: 'Approve command',
      summary: 'rm -rf dist && npm run build',
      deepLink: 'termagent://session/s_tg?permission=p_99',
    })
    assert.ok(permIntent)
    const enqPerm = await outbox.enqueue(permIntent, now)
    const b3 = await outbox.dispatchPending(tg, { nowMs: now, maxBatch: 5 })
    assert.equal(b3.unknown, 1)
    assert.ok(sleeps.length >= 1, 'Expected per-chat pacing sleep between consecutive sends')
    const permRec = await outbox.get(enqPerm.record.id)
    assert.equal(permRec?.status, 'unknown')
    assert.ok(!permRec?.lastError?.includes(fakeToken))

    // Verify 4096-char cap on oversized summaries
    const formattedLong = formatTelegramNotification({
      ...permRec,
      summary: 'A'.repeat(6000),
    })
    assert.ok(formattedLong.length <= TELEGRAM_MAX_MESSAGE_LENGTH)

    // Verify bot token scrubbing in error redaction and child environments
    assert.ok(!redactTelegramError(`Failed https://api.telegram.org/bot${fakeToken}/sendMessage`, fakeToken).includes(fakeToken))
    const cleanEnv = sanitizeDaemonChildEnv({
      PATH: '/usr/bin',
      TERMAGENT_TELEGRAM_BOT_TOKEN: fakeToken,
      TELEGRAM_BOT_TOKEN: fakeToken,
      TERMAGENT_TELEGRAM_WEBHOOK_SECRET: 'sec',
      NORMAL_VAR: 'ok',
    })
    assert.equal(cleanEnv.PATH, '/usr/bin')
    assert.equal(cleanEnv.NORMAL_VAR, 'ok')
    assert.equal('TERMAGENT_TELEGRAM_BOT_TOKEN' in cleanEnv, false)
    assert.equal('TELEGRAM_BOT_TOKEN' in cleanEnv, false)
    assert.equal('TERMAGENT_TELEGRAM_WEBHOOK_SECRET' in cleanEnv, false)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
