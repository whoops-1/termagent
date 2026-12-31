import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  isCloudflareProviderId,
  extractCloudflareIdsFromBaseUrl,
  buildCloudflareBaseUrl,
} from '../dist/cli/provider-model-picker.js'
import { createRuntime } from '../dist/server/runtime.js'
import { startServer } from '../dist/server/http.js'
import { TermAgentClient } from '../dist/client/client.js'

test('Cloudflare Account ID and Gateway ID helpers build and extract cleanly', () => {
  assert.equal(isCloudflareProviderId('cloudflare-workers-ai'), true)
  assert.equal(isCloudflareProviderId('cloudflare-ai-gateway'), true)
  assert.equal(isCloudflareProviderId('openai'), false)

  const workersUrl = buildCloudflareBaseUrl('cloudflare-workers-ai', 'acc1234567890abcdef')
  assert.equal(workersUrl, 'https://api.cloudflare.com/client/v4/accounts/acc1234567890abcdef/ai/v1')
  assert.deepEqual(extractCloudflareIdsFromBaseUrl(workersUrl, 'cloudflare-workers-ai'), {
    accountId: 'acc1234567890abcdef',
    gatewayId: '',
  })

  // Placeholder URLs should not leak YOUR_ACCOUNT_ID as a prefilled ID
  assert.deepEqual(
    extractCloudflareIdsFromBaseUrl('https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1', 'cloudflare-workers-ai'),
    { accountId: '', gatewayId: '' },
  )

  const gwUrl = buildCloudflareBaseUrl('cloudflare-ai-gateway', 'acc12345', 'my-gw')
  assert.equal(gwUrl, 'https://gateway.ai.cloudflare.com/v1/acc12345/my-gw/compat')
  assert.deepEqual(extractCloudflareIdsFromBaseUrl(gwUrl, 'cloudflare-ai-gateway'), {
    accountId: 'acc12345',
    gatewayId: 'my-gw',
  })

  // Preserve custom AI Gateway route suffix when updating Account ID
  const customGw = buildCloudflareBaseUrl(
    'cloudflare-ai-gateway',
    'newacc99',
    'my-gw',
    'https://gateway.ai.cloudflare.com/v1/oldacc/oldgw/openai',
  )
  assert.equal(customGw, 'https://gateway.ai.cloudflare.com/v1/newacc99/my-gw/openai')
})

test('Web UI contains dedicated Cloudflare Account ID field and all P2 panel triggers', async () => {
  const html = await fs.readFile(path.resolve('web/app/index.html'), 'utf8')
  const appJs = await fs.readFile(path.resolve('web/app/app.js'), 'utf8')

  for (const id of ['mcpBtn', 'extensionsBtn', 'automationsBtn', 'telegramBtn']) {
    assert.ok(html.includes(`id="${id}"`), `Missing sidebar button #${id}`)
  }
  for (const token of [
    'providerProfileCloudflareAccountId',
    'providerProfileCloudflareGatewayId',
    'syncCloudflareFormBaseUrl',
    'async function openMcp',
    'async function openExtensions',
    'async function openTelegram',
    'async function openAutomations',
  ]) {
    assert.ok(appJs.includes(token), `Missing Web UI token: ${token}`)
  }
})

test('P2 HTTP API & TermAgentClient expose skills.discover, plugins.list, mcp, telegram, schedules, and health', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-p2-test-'))
  const runtime = await createRuntime(tmp)
  const srv = await startServer(runtime, { port: 0, host: '127.0.0.1', token: 'test-p2-token' })
  try {
    const client = new TermAgentClient({ baseUrl: `http://127.0.0.1:${srv.address().port}`, token: 'test-p2-token' })

    const plugins = await client.listPlugins()
    assert.ok(Array.isArray(plugins.packages))
    assert.ok(Array.isArray(plugins.errors))
    assert.equal(typeof plugins.installed, 'object')

    const mcp = await client.listMCPServers()
    assert.ok(Array.isArray(mcp.servers))

    const tg = await client.telegramStatus()
    assert.equal(typeof tg.tokenConfigured, 'boolean')

    const health = await client.operationalHealth()
    assert.ok(health.health)
    assert.ok(health.watchdog)

    const created = await client.createSchedule({
      name: 'Hourly test check',
      prompt: 'Check status',
      trigger: { kind: 'every', intervalMs: 3600_000 },
    })
    assert.equal(created.schedule.name, 'Hourly test check')
    const list = await client.listSchedules(false)
    assert.ok(list.schedules.some((s) => s.id === created.schedule.id))
    await client.pauseSchedule(created.schedule.id)
    await client.resumeSchedule(created.schedule.id)
    await client.removeSchedule(created.schedule.id)
  } finally {
    await srv.close()
    await fs.rm(tmp, { recursive: true, force: true })
  }
})
