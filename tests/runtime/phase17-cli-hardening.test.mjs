import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import { promises as fs } from 'node:fs'
import { loadConfig, resolveProviderConfig } from '../../dist/config/config.js'
import { createProvider } from '../../dist/providers/registry.js'
import { createProviderRouteAuthority } from '../../dist/providers/authority.js'
import { parseProviderAddCommand } from '../../dist/cli/provider-add-parser.js'
import { saveProviderProfile, getProviderConfigPath } from '../../dist/providers/manager.js'
import { getProviderCredentialStorePath } from '../../dist/providers/credentials.js'
import { doctor } from '../../dist/doctor.js'
import { aggregateProviderUsageReports } from '../../dist/providers/types.js'
import { SessionStore } from '../../dist/session/store.js'
import { createRuntime } from '../../dist/server/runtime.js'
import { createApi } from '../../dist/server/api.js'

async function withTempEnv(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-hardening-'))
  const homeDir = path.join(root, 'home')
  const stateRoot = path.join(root, 'state')
  const workspace = path.join(root, 'workspace')
  await fs.mkdir(homeDir, { recursive: true })
  await fs.mkdir(stateRoot, { recursive: true })
  await fs.mkdir(workspace, { recursive: true })

  const saved = {
    HOME: process.env.HOME,
    TERMAGENT_STATE_ROOT: process.env.TERMAGENT_STATE_ROOT,
    TERMAGENT_MODEL: process.env.TERMAGENT_MODEL,
    TERMAGENT_PROVIDER: process.env.TERMAGENT_PROVIDER,
    TERMAGENT_BASE_URL: process.env.TERMAGENT_BASE_URL,
    TERMAGENT_API_KEY: process.env.TERMAGENT_API_KEY,
  }
  process.env.HOME = homeDir
  process.env.TERMAGENT_STATE_ROOT = stateRoot
  delete process.env.TERMAGENT_MODEL
  delete process.env.TERMAGENT_PROVIDER
  delete process.env.TERMAGENT_BASE_URL
  delete process.env.TERMAGENT_API_KEY

  try {
    return await fn({ root, homeDir, stateRoot, workspace })
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await fs.rm(root, { recursive: true, force: true })
  }
}

test('1. First-run startup succeeds without config.json or TERMAGENT_MODEL', async () => {
  await withTempEnv(async ({ workspace }) => {
    const cfg = await loadConfig(workspace)
    assert.equal(cfg.model, '')
    const providerCfg = resolveProviderConfig(cfg)
    const baseProvider = createProvider(providerCfg)
    const router = createProviderRouteAuthority(cfg, baseProvider)
    assert.equal(router.id, 'openai-compatible')
  })
})

test('2. /provider add parser handles Cloudflare Workers AI + headers and blocks secret headers', async () => {
  const parsed = parseProviderAddCommand(
    'cf-main --provider cloudflare-workers-ai --account-id 1234567890abcdef --model @cf/qwen/qwen3.8-27b --header cf-aig-gateway-id:default --api-key-env CF_TOKEN --use',
  )
  assert.equal(parsed.draft.name, 'cf-main')
  assert.equal(parsed.draft.provider, 'cloudflare-workers-ai')
  assert.equal(parsed.draft.baseUrl, 'https://api.cloudflare.com/client/v4/accounts/1234567890abcdef/ai/v1')
  assert.deepEqual(parsed.draft.headers, { 'cf-aig-gateway-id': 'default' })
  assert.equal(parsed.draft.apiKeyEnv, 'CF_TOKEN')
  assert.equal(parsed.activate, true)

  await withTempEnv(async ({ workspace }) => {
    const saved = await saveProviderProfile(workspace, parsed.draft)
    assert.deepEqual(saved.profile.headers, { 'cf-aig-gateway-id': 'default' })

    await assert.rejects(
      () => saveProviderProfile(workspace, {
        ...parsed.draft,
        name: 'bad-header',
        headers: { Authorization: 'Bearer secret' },
      }),
      /cannot be stored in profile headers/i,
    )
  })
})

test('3. --doctor accepts default openai alias and named provider profiles', async () => {
  await withTempEnv(async ({ workspace, stateRoot }) => {
    await fs.writeFile(
      path.join(stateRoot, 'config.json'),
      JSON.stringify({ provider: 'openai', model: 'gpt-4o-mini' }, null, 2),
      'utf8',
    )
    const report = await doctor(workspace)
    const adapterCheck = report.checks.find(c => c.label === 'Provider adapter')
    assert.ok(adapterCheck, 'Provider adapter check should exist')
    assert.equal(adapterCheck.status, 'ok', `Expected ok, got ${adapterCheck.value}`)
    assert.match(adapterCheck.value, /openai-compatible/)
  })
})

test('4. Operational /health exposes real daemon owner id and pid', async () => {
  await withTempEnv(async ({ workspace, stateRoot }) => {
    const fakeOwner = {
      version: 1,
      id: 'daemon-test-owner',
      workspaceId: 'ws-test',
      cwd: workspace,
      mode: 'server',
      state: 'ready',
      pid: process.pid,
      startedAt: Date.now(),
      endpoint: 'http://127.0.0.1:43123',
    }
    const runtime = await createRuntime(workspace, () => fakeOwner)
    try {
      const api = createApi(runtime, { stateRoot })
      const op = await api.operationalHealth()
      assert.equal(op.health.owner?.id, 'daemon-test-owner')
      assert.equal(op.health.owner?.pid, process.pid)
    } finally {
      await runtime.close()
    }
  })
})

test('5. TERMAGENT_STATE_ROOT unifies legacy stores with zero writes to HOME/.termagent', async () => {
  await withTempEnv(async ({ workspace, stateRoot, homeDir }) => {
    const configPath = await getProviderConfigPath(workspace)
    assert.equal(configPath, path.join(stateRoot, 'config.json'))
    const credPath = getProviderCredentialStorePath()
    assert.equal(credPath, path.join(stateRoot, 'credentials.json'))
    const store = new SessionStore()
    assert.equal(store.root, path.join(stateRoot, 'sessions'))
    await store.create(workspace, 'test-model')
    const homeDotDirExists = await fs.access(path.join(homeDir, '.termagent')).then(() => true, () => false)
    assert.equal(homeDotDirExists, false, 'HOME/.termagent should remain untouched when TERMAGENT_STATE_ROOT is set')
  })
})

test('6. Telemetry driftPercent compares measured input tokens against estimateRequestTokens', () => {
  const agg = aggregateProviderUsageReports([
    {
      inputTokens: 6771,
      nonCachedInputTokens: 6771,
      outputTokens: 200,
      totalTokens: 6971,
      estimated: false,
      contextWindow: 128000,
      contextSource: 'default',
      provider: 'cloudflare-workers-ai',
      model: '@cf/qwen/qwen3.8-27b',
      estimateInputTokens: 1488,
      estimateRequestTokens: 6160,
      driftPercent: 9.0,
    },
  ])
  assert.equal(agg.driftSamples, 1)
  assert.ok(agg.driftPercent !== undefined && Math.abs(agg.driftPercent - 9.0) <= 0.2, `Expected ~9.0% drift, got ${agg.driftPercent}%`)
})
