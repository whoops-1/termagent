import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  NotificationOutbox,
  TELEGRAM_CREDENTIALS_SCHEMA,
  TelegramCompanion,
  TelegramRuntimeService,
  createNotifyOwnerTool,
} from '../../dist/notifications/index.js'
import { TelegramManagerController } from '../../dist/cli/tui/telegram-manager.js'
import { getTheme } from '../../dist/design-system/theme.js'
import { Agent } from '../../dist/agent/agent.js'
import { createRuntime } from '../../dist/server/runtime.js'
import { startServer } from '../../dist/server/http.js'
import { TermAgentClient } from '../../dist/client/client.js'
import { SessionStore } from '../../dist/session/store.js'
import { ToolRegistry } from '../../dist/tools/registry.js'
import { PermissionGate, permissionRequests } from '../../dist/tools/permissions.js'

const FAKE_TOKEN_A = '123456789:AAH_TEST_TOKEN_ALPHA_1234567890123456'
const FAKE_TOKEN_B = '987654321:AAH_TEST_TOKEN_BRAVO_1234567890123456'

function makeMockTelegramServer() {
  const sentMessages = []
  let updatesQueue = []
  let webhookUrl = ''
  let botInfo = { id: 1001, username: 'termagent_test_bot', first_name: 'TermAgent Test' }
  let forcePollConflict = false
  let lastTokenSeen = ''

  const fetchImpl = async (url, init = {}) => {
    const u = String(url)
    const tokenMatch = u.match(/\/bot([^/]+)\/([A-Za-z]+)/)
    assert.ok(tokenMatch, `Unexpected Telegram API URL: ${u}`)
    lastTokenSeen = tokenMatch[1]
    const method = tokenMatch[2]
    const body = init.body ? JSON.parse(String(init.body)) : {}

    if (method === 'getMe') {
      if (lastTokenSeen === FAKE_TOKEN_B) {
        return new Response(JSON.stringify({ ok: true, result: { id: 2002, username: 'termagent_second_bot', first_name: 'Second Bot' } }), { status: 200 })
      }
      if (lastTokenSeen !== FAKE_TOKEN_A) {
        return new Response(JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' }), { status: 401 })
      }
      return new Response(JSON.stringify({ ok: true, result: botInfo }), { status: 200 })
    }
    if (method === 'getWebhookInfo') {
      return new Response(JSON.stringify({ ok: true, result: { url: webhookUrl, pending_update_count: 0 } }), { status: 200 })
    }
    if (method === 'deleteWebhook') {
      webhookUrl = ''
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 })
    }
    if (method === 'getUpdates') {
      if (forcePollConflict || webhookUrl) {
        return new Response(JSON.stringify({ ok: false, error_code: 409, description: 'Conflict: can\'t use getUpdates method while webhook is active' }), { status: 409 })
      }
      const out = updatesQueue
      updatesQueue = []
      return new Response(JSON.stringify({ ok: true, result: out }), { status: 200 })
    }
    if (method === 'sendMessage') {
      sentMessages.push(body)
      return new Response(JSON.stringify({ ok: true, result: { message_id: 700 + sentMessages.length } }), { status: 200 })
    }
    throw new Error(`Unhandled Telegram API method: ${method}`)
  }

  return {
    fetchImpl,
    sentMessages,
    pushUpdate: (update) => updatesQueue.push(update),
    setWebhook: (url) => { webhookUrl = url },
    setForceConflict: (flag) => { forcePollConflict = flag },
    setBotInfo: (info) => { botInfo = info },
  }
}

test('TelegramCompanion persists token in 0600 credentials.json, validates via getMe, handles webhooks, and resets owner when bot changes', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-tg-setup-'))
  try {
    const mock = makeMockTelegramServer()
    mock.setWebhook('https://old.example.test/hook')
    const tg = new TelegramCompanion({ stateRoot: root, fetchImpl: mock.fetchImpl, minChatIntervalMs: 0 })

    // Invalid token format rejected before network call
    await assert.rejects(() => tg.configureBotToken('bad-token'), /Invalid Telegram bot token format/)

    // Valid format but rejected by Telegram API -> not persisted
    await assert.rejects(
      () => tg.configureBotToken('111111111:AAH_INVALID_BUT_WELL_FORMED_TOKEN_123456'),
      /Telegram getMe error \(401\)/,
    )
    assert.equal((await tg.getStatus()).tokenConfigured, false)

    // Configure valid token while clearing stale webhook
    const cfg = await tg.configureBotToken(FAKE_TOKEN_A, { clearWebhook: true })
    assert.equal(cfg.ok, true)
    assert.equal(cfg.bot?.username, 'termagent_test_bot')
    assert.equal(cfg.webhookActive, false)
    assert.equal(cfg.status.tokenSource, 'store')

    // credentials.json is 0600 and separate from state.json
    const credStat = await fs.stat(tg.credentialsPath)
    assert.equal(credStat.mode & 0o777, 0o600)
    const credRaw = JSON.parse(await fs.readFile(tg.credentialsPath, 'utf8'))
    assert.equal(credRaw.schema, TELEGRAM_CREDENTIALS_SCHEMA)
    const stateRaw = await fs.readFile(tg.statePath, 'utf8')
    assert.ok(!stateRaw.includes(FAKE_TOKEN_A))
    assert.ok(!JSON.stringify(cfg).includes(FAKE_TOKEN_A))

    // Pairing challenge includes t.me deep link
    const challenge = await tg.createPairingChallenge()
    assert.equal(challenge.botUsername, 'termagent_test_bot')
    assert.equal(challenge.deepLink, `https://t.me/termagent_test_bot?start=${encodeURIComponent(challenge.code)}`)

    // pollUpdates() pairs owner AND actually sends replyText back to Telegram
    mock.pushUpdate({
      update_id: 1,
      message: {
        message_id: 10,
        text: `/start ${challenge.code}`,
        chat: { id: 5551234, type: 'private', username: 'ayaan_test' },
        from: { id: 5551234, is_bot: false, username: 'ayaan_test', first_name: 'Ayaan' },
      },
    })
    const results = await tg.pollUpdates()
    assert.equal(results.length, 1)
    assert.equal(results[0].action, 'paired')
    assert.equal(results[0].replySent, true)
    assert.equal(mock.sentMessages.length, 1)
    assert.equal(mock.sentMessages[0].chat_id, 5551234)
    assert.match(mock.sentMessages[0].text, /Paired with TermAgent/)
    const pairedStatus = await tg.getStatus()
    assert.equal(pairedStatus.owner?.chatIdMasked, '***1234')
    assert.equal('userId' in (pairedStatus.owner || {}), false)

    // 409 conflict returns actionable error message
    mock.setForceConflict(true)
    await assert.rejects(() => tg.pollUpdates(), /conflict \(409\)/i)
    mock.setForceConflict(false)

    // Switching to a different bot clears stale owner pairing
    const switched = await tg.configureBotToken(FAKE_TOKEN_B)
    assert.equal(switched.bot?.username, 'termagent_second_bot')
    assert.equal(switched.status.paired, false)

    // Clear stored token
    const cleared = await tg.clearBotToken()
    assert.equal(cleared.removed, true)
    assert.equal(cleared.envTokenActive, false)
    assert.equal(cleared.status.tokenConfigured, false)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('TelegramRuntimeService + notify_owner deliver immediately and report exact status + permission scope', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-tg-svc-'))
  try {
    const mock = makeMockTelegramServer()
    const outbox = new NotificationOutbox({ stateRoot: root })
    const tg = new TelegramCompanion({ stateRoot: root, fetchImpl: mock.fetchImpl, minChatIntervalMs: 0 })
    const svc = new TelegramRuntimeService({ outbox, telegram: tg, projectId: 'termagent' })

    const notifyTool = createNotifyOwnerTool({
      outbox,
      policy: { isOwnerPaired: () => tg.isOwnerPaired(), projectId: 'termagent' },
      onEnqueued: async (_id, signal) => { await svc.flushNow(5, signal) },
    })

    // Permission request uses network + exact resource telegram:owner (never 'edit')
    const reqs = permissionRequests(notifyTool, { title: 'Hi', summary: 'Done' }, {
      sessionID: 's1', agent: 'build', cwd: root, abort: new AbortController().signal,
    })
    assert.deepEqual(reqs, [{ action: 'network', resources: ['telegram:owner'], save: ['*'] }])

    // Unpaired response points user to /telegram & Web View
    const blocked = await notifyTool.execute(
      { title: 'Done', summary: 'Finished' },
      { sessionID: 's1', agent: 'build', cwd: root, abort: new AbortController().signal, toolCallId: 'tc_unpaired' },
    )
    assert.equal(blocked.metadata.delivered, false)
    assert.match(blocked.output, /\/telegram/)

    // Configure + pair + test ping + notify_owner
    await tg.configureBotToken(FAKE_TOKEN_A)
    const ch = await tg.createPairingChallenge()
    mock.pushUpdate({
      update_id: 1,
      message: { message_id: 1, text: `/start ${ch.code}`, chat: { id: 888999, type: 'private' }, from: { id: 888999 } },
    })
    await tg.pollUpdates()

    const testRes = await svc.sendTestMessage()
    assert.equal(testRes.record.status, 'delivered')
    assert.equal(testRes.record.externalId, 'tg:702')

    const toolRes = await notifyTool.execute(
      { title: 'Build passed', summary: 'All 42 checks passed.' },
      { sessionID: 's1', agent: 'build', cwd: root, abort: new AbortController().signal, toolCallId: 'tc_ok' },
    )
    assert.equal(toolRes.metadata.delivered, true)
    assert.equal(toolRes.metadata.status, 'delivered')
    assert.match(toolRes.output, /delivered to paired Telegram chat/i)
    assert.match(mock.sentMessages[2].text, /Build passed/)
    svc.close()
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('createRuntime registers notify_owner and Agent systemPrompt documents when and how to use it', async () => {
  const prevState = process.env.TERMAGENT_STATE_ROOT
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-tg-rt-'))
  const ws = path.join(root, 'ws')
  await fs.mkdir(ws, { recursive: true })
  process.env.TERMAGENT_STATE_ROOT = path.join(root, 'state')
  let runtime
  try {
    runtime = await createRuntime(ws)
    assert.ok(runtime.registry.get('notify_owner'), 'notify_owner should be registered on runtime registry')

    let capturedSystem = ''
    const mockProvider = {
      id: 'mock',
      model: 'mock-1',
      async *stream(messages) {
        capturedSystem = messages.find(m => m.role === 'system')?.content || ''
        yield { type: 'text', delta: 'ok' }
        yield { type: 'done', finishReason: 'stop' }
      },
    }
    const store = new SessionStore(path.join(root, 'state', 'sessions'))
    const session = await store.create(ws, 'mock-1')
    const gate = new PermissionGate('auto')
    const reg = new ToolRegistry(gate)
    reg.add(runtime.registry.get('notify_owner'))
    const agent = new Agent(mockProvider, reg, store)
    await agent.run({ sessionId: session.id, messages: [], cwd: ws, instructions: '', prompt: 'hello' })
    assert.match(capturedSystem, /OWNER NOTIFICATIONS \(notify_owner\)/)
    assert.match(capturedSystem, /\/telegram/)
    assert.match(capturedSystem, /NO recipient\/target argument/i)
  } finally {
    await runtime?.close?.()
    if (prevState === undefined) delete process.env.TERMAGENT_STATE_ROOT
    else process.env.TERMAGENT_STATE_ROOT = prevState
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('HTTP API + TermAgentClient expose Telegram setup, poll shape fix, test, revoke, and token clear', async () => {
  const prevState = process.env.TERMAGENT_STATE_ROOT
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-tg-http-'))
  const ws = path.join(root, 'ws')
  await fs.mkdir(ws, { recursive: true })
  process.env.TERMAGENT_STATE_ROOT = path.join(root, 'state')
  let runtime
  let server
  try {
    const mock = makeMockTelegramServer()
    runtime = await createRuntime(ws)
    // Inject mock TelegramCompanion pointing at the same state dir
    const mockedTg = new TelegramCompanion({
      stateRoot: process.env.TERMAGENT_STATE_ROOT,
      fetchImpl: mock.fetchImpl,
      minChatIntervalMs: 0,
    })
    const mockedSvc = new TelegramRuntimeService({
      outbox: runtime.notificationOutbox,
      telegram: mockedTg,
      projectId: 'ws',
    })
    runtime.telegramCompanion = mockedTg
    runtime.telegramService = mockedSvc

    server = await startServer(runtime, { host: '127.0.0.1', port: 0, token: 'tg-http-secret' })
    const client = new TermAgentClient({ baseUrl: `http://127.0.0.1:${server.address().port}`, token: 'tg-http-secret' })

    const saved = await client.telegramConfigureToken(FAKE_TOKEN_A)
    assert.equal(saved.ok, true)
    assert.equal(saved.bot?.username, 'termagent_test_bot')
    assert.ok(!JSON.stringify(saved).includes(FAKE_TOKEN_A))

    const verified = await client.telegramVerify()
    assert.equal(verified.bot.username, 'termagent_test_bot')

    const ch = await client.telegramCreatePairing()
    assert.ok(ch.deepLink?.startsWith('https://t.me/termagent_test_bot?start='))

    mock.pushUpdate({
      update_id: 50,
      message: { message_id: 5, text: `/start ${ch.code}`, chat: { id: 424242, type: 'private', username: 'owner_http' }, from: { id: 424242 } },
    })
    const polled = await client.telegramPoll()
    assert.equal(polled.processed, 1)
    assert.equal(polled.paired, true)
    assert.equal(polled.status?.paired, true)

    const testRes = await client.telegramTest({ summary: 'Real HTTP flow check' })
    assert.equal(testRes.record.status, 'delivered')

    const rev = await client.telegramRevoke()
    assert.equal(rev.revoked, true)
    const cleared = await client.telegramClearToken()
    assert.equal(cleared.removed, true)
    assert.equal(cleared.status.tokenConfigured, false)
    mockedSvc.close()
  } finally {
    await server?.close?.()
    await runtime?.close?.()
    if (prevState === undefined) delete process.env.TERMAGENT_STATE_ROOT
    else process.env.TERMAGENT_STATE_ROOT = prevState
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('TelegramManagerController masks token input, supports bracketed paste, and renders 4-step wizard + prefs', async () => {
  let status = {
    ingressMode: 'polling',
    tokenConfigured: false,
    tokenSource: 'none',
    paired: false,
    hasPendingChallenge: false,
    lastUpdateId: 0,
  }
  let prefs = {
    enabled: true,
    minImportance: 'normal',
    categories: {},
    mutedProjects: [],
    mutedSessions: [],
    mutedTasks: [],
    coalesceWindowMs: 30_000,
    rateLimit: { maxPerWindow: 10, windowMs: 60_000 },
  }
  const savedTokens = []
  const controller = new TelegramManagerController(
    {
      refresh: async () => ({ status, preferences: prefs, pendingCount: 0 }),
      configureToken: async (tok) => {
        savedTokens.push(tok)
        status = { ...status, tokenConfigured: true, tokenSource: 'store', bot: { id: 1001, username: 'demo_bot', firstName: 'Demo' } }
        return { ok: true, bot: status.bot, webhookActive: false, status }
      },
      clearToken: async () => { status = { ...status, tokenConfigured: false, tokenSource: 'none', bot: undefined }; return { removed: true, envTokenActive: false, status } },
      verify: async () => ({ ok: true, bot: status.bot, webhookActive: false, status }),
      clearWebhook: async () => ({ ok: true, status }),
      createPairing: async () => ({ code: 'PAIRCODE1234567890', expiresAt: Date.now() + 300_000, ttlMs: 300_000, botUsername: 'demo_bot', deepLink: 'https://t.me/demo_bot?start=PAIRCODE1234567890' }),
      poll: async () => ({ processed: 0, paired: false, status }),
      dispatch: async () => ({ attempted: 0, delivered: 0, retried: 0, failed: 0, unknown: 0 }),
      sendTest: async () => ({ record: { id: 'n1', status: 'delivered', externalId: 'tg:99' }, dispatch: { attempted: 1, delivered: 1, retried: 0, failed: 0, unknown: 0 }, status }),
      revoke: async () => ({ revoked: true, status }),
      updatePreferences: async (patch) => {
        prefs = { ...prefs, ...patch, categories: { ...prefs.categories, ...(patch.categories || {}) } }
        return { preferences: prefs }
      },
    },
    { status, preferences: prefs, pendingCount: 0 },
    getTheme('termagent'),
    'plain',
    'token',
  )

  await controller.handleKey(`paste:${FAKE_TOKEN_A}`)
  const renderedTokenScreen = controller.renderDialogContent(80, 24).lines.join('\n')
  assert.ok(!renderedTokenScreen.includes(FAKE_TOKEN_A), 'Bot token must NEVER be echoed in TUI output')
  assert.ok(renderedTokenScreen.includes('•'))

  await controller.handleKey('enter')
  assert.deepEqual(savedTokens, [FAKE_TOKEN_A])
  assert.equal(controller.getScreen(), 'overview')
  const overviewText = controller.renderDialogContent(80, 24).lines.join('\n')
  assert.ok(overviewText.includes('@demo_bot'))
  controller.dispose()
})

test('Web UI contains full Telegram 4-step wizard, masked token input, deep-link, test, prefs, and polling cleanup', async () => {
  const appJs = await fs.readFile(path.resolve('web/app/app.js'), 'utf8')
  const css = await fs.readFile(path.resolve('web/app/styles.css'), 'utf8')
  for (const token of [
    'stopTelegramPolling()',
    'telegramTokenInput',
    'telegram-token-save',
    'telegram-verify',
    'telegram-test',
    'telegram-copy-pair',
    'telegram-prefs-save',
    'telegram-webhook-clear',
    'telegram-token-clear',
    'tg-stepper',
    'startTelegramPairingPoll',
    'Open in Telegram',
    'notify_owner',
  ]) {
    assert.ok(appJs.includes(token), `Missing Web UI token: ${token}`)
  }
  assert.ok(css.includes('.tg-stepper'))
  assert.ok(css.includes('.tg-feedback'))
})
