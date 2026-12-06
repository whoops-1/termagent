import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import {
  registerProviderDescriptor,
  getProviderDescriptor,
} from '../dist/providers/registry.js'
import {
  createProviderCredentialService,
  getProviderCredentialStorePath,
} from '../dist/providers/credentials.js'
import { createProviderOAuthManager } from '../dist/providers/oauth.js'
import {
  activateProviderCredentialAccount,
  saveProviderProfile,
  setActiveProviderProfile,
} from '../dist/providers/manager.js'
import { loadConfig } from '../dist/config/config.js'

const descriptorId = 'phase14j-d7-device-code-fixture'
const deviceCode = {
  deviceAuthorizationUrl: 'https://accounts.example.test/device/code',
  tokenUrl: 'https://accounts.example.test/token',
  clientId: 'termagent-device-public-client',
  scopes: ['profile', 'models:read'],
  verificationUriHosts: ['verify.example.test'],
}
if (!getProviderDescriptor(descriptorId)) registerProviderDescriptor({
  id: descriptorId,
  label: 'Device Code Fixture',
  kind: 'custom',
  adapterId: 'openai-compatible',
  protocol: 'openai-chat-completions',
  authMethods: ['device-code'],
  deviceCode,
})

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
})

async function withHome(run) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd7-'))
  const cwd = path.join(home, 'workspace')
  await mkdir(cwd, { recursive: true })
  const previousHome = process.env.HOME
  process.env.HOME = home
  try {
    const credentials = createProviderCredentialService({ home })
    await run({ home, cwd, credentials })
  } finally {
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    await rm(home, { recursive: true, force: true })
  }
}

async function saveDisconnectedProfile(cwd) {
  return saveProviderProfile(cwd, {
    name: 'device-fixture',
    provider: 'openai-compatible',
    descriptorId,
    adapterId: 'openai-compatible',
    model: 'device-fixture-model',
    baseUrl: 'https://api.example.test/v1',
    authMethod: 'device-code',
  })
}

async function waitForStatus(manager, id, expected, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    last = await manager.statusDeviceCode(id)
    if (last.status === expected || ['failed', 'expired', 'cancelled'].includes(last.status)) return last
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`Device flow did not reach ${expected}; last status was ${last?.status}`)
}

test('14J-D7 registry validates device authorization configuration and verification hosts', async () => {
  const { registerProviderDescriptor } = await import('../dist/providers/registry.js')
  const base = {
    label: 'Invalid Device Flow', kind: 'custom', adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions', authMethods: ['device-code'],
  }
  assert.throws(() => registerProviderDescriptor({ id: 'phase14j-d7-missing-device-config', ...base }), /declares device-code without device authorization configuration/)
  assert.throws(() => registerProviderDescriptor({
    id: 'phase14j-d7-insecure-device-endpoint', ...base,
    deviceCode: { ...deviceCode, deviceAuthorizationUrl: 'http://accounts.example.test/device/code' },
  }), /deviceAuthorizationUrl must be an HTTPS URL/)
  assert.throws(() => registerProviderDescriptor({
    id: 'phase14j-d7-invalid-verification-host', ...base,
    deviceCode: { ...deviceCode, verificationUriHosts: ['https://evil.example.test'] },
  }), /invalid verification URI hostname/)
  assert.deepEqual(getProviderDescriptor(descriptorId).deviceCode.scopes, deviceCode.scopes)
})

test('14J-D7 device-code profile can be saved disconnected but cannot be activated before sign-in', async () => {
  await withHome(async ({ home, cwd }) => {
    const saved = await saveDisconnectedProfile(cwd)
    assert.equal(saved.profile.authMethod, 'device-code')
    assert.equal(saved.profile.credentialRef, undefined)
    const stored = JSON.parse(await readFile(path.join(home, '.termagent', 'config.json'), 'utf8'))
    assert.equal(stored.provider, undefined)
    assert.equal(stored.providers['device-fixture'].authMethod, 'device-code')
    await assert.rejects(() => setActiveProviderProfile(cwd, 'device-fixture'), /Device-code provider profile has no connected account/)
  })
})

test('14J-D7 requests a device code, polls the RFC grant, stores OAuth tokens and exposes only the user code', async () => {
  await withHome(async ({ home, cwd, credentials }) => {
    await saveDisconnectedProfile(cwd)
    const calls = []
    let callback
    const manager = createProviderOAuthManager({
      credentials,
      getProfile: name => name === 'device-fixture' ? {
        provider: 'openai-compatible', descriptorId, authMethod: 'device-code', providerId: 'device-fixture',
      } : undefined,
      fetch: async (url, init = {}) => {
        calls.push({ url: String(url), body: new URLSearchParams(String(init.body)) })
        if (String(url) === deviceCode.deviceAuthorizationUrl) return jsonResponse({
          device_code: 'private-device-code-never-public',
          user_code: 'ABCD-EFGH',
          verification_uri: 'https://verify.example.test/activate',
          verification_uri_complete: 'https://verify.example.test/activate?user_code=ABCD-EFGH',
          expires_in: 60,
          interval: 1,
        })
        if (String(url) === deviceCode.tokenUrl) return jsonResponse({
          access_token: 'device-access-token-secret',
          refresh_token: 'device-refresh-token-secret',
          token_type: 'Bearer', expires_in: 3600, scope: 'profile models:read',
        })
        throw new Error(`Unexpected URL ${url}`)
      },
      onDeviceCodeComplete: async (profileName, account) => { callback = { profileName, account } },
    })
    const attempt = await manager.startDeviceCode('device-fixture', { type: 'local' })
    assert.match(attempt.id, /^device_[a-f0-9]{32}$/)
    assert.equal(attempt.userCode, 'ABCD-EFGH')
    assert.equal(attempt.verificationUri, 'https://verify.example.test/activate')
    assert.equal(attempt.verificationUriComplete, 'https://verify.example.test/activate?user_code=ABCD-EFGH')
    assert.equal(JSON.stringify(attempt).includes('private-device-code-never-public'), false)
    assert.equal(JSON.stringify(attempt).includes('device_code'), false)

    const done = await waitForStatus(manager, attempt.id, 'complete')
    assert.equal(done.status, 'complete')
    assert.ok(done.credentialId)
    assert.equal(callback.profileName, 'device-fixture')
    assert.equal(callback.account.type, 'oauth')
    assert.deepEqual(callback.account.scopes, ['profile', 'models:read'])
    const poll = calls.find(call => call.url === deviceCode.tokenUrl)
    assert.equal(poll.body.get('grant_type'), 'urn:ietf:params:oauth:grant-type:device_code')
    assert.equal(poll.body.get('client_id'), deviceCode.clientId)
    assert.equal(poll.body.get('device_code'), 'private-device-code-never-public')
    assert.equal(poll.body.get('client_secret'), null)
    const store = await readFile(getProviderCredentialStorePath(home), 'utf8')
    assert.equal(store.includes('device-access-token-secret'), true)
    assert.equal(store.includes('device-refresh-token-secret'), true)
    assert.equal(store.includes('private-device-code-never-public'), false)
  })
})

test('14J-D7 slow_down increases the polling interval and cancellation stops further polling', async () => {
  await withHome(async ({ cwd, credentials }) => {
    await saveDisconnectedProfile(cwd)
    let tokenCalls = 0
    const manager = createProviderOAuthManager({
      credentials,
      getProfile: () => ({ provider: 'openai-compatible', descriptorId, authMethod: 'device-code', providerId: 'device-fixture' }),
      fetch: async url => {
        if (String(url) === deviceCode.deviceAuthorizationUrl) return jsonResponse({
          device_code: 'private-slow-code', user_code: 'SLOW-1234',
          verification_uri: 'https://verify.example.test/activate', expires_in: 120, interval: 1,
        })
        if (String(url) === deviceCode.tokenUrl) { tokenCalls++; return jsonResponse({ error: 'slow_down' }) }
        throw new Error(`Unexpected URL ${url}`)
      },
    })
    const attempt = await manager.startDeviceCode('device-fixture')
    const deadline = Date.now() + 2_500
    let current
    while (Date.now() < deadline) {
      current = await manager.statusDeviceCode(attempt.id)
      if (current.intervalMs > 1000) break
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.equal(current.intervalMs, 6000)
    assert.equal(tokenCalls, 1)
    assert.deepEqual(await manager.cancelDeviceCode(attempt.id), { cancelled: true })
    assert.equal((await manager.statusDeviceCode(attempt.id)).status, 'cancelled')
    await new Promise(resolve => setTimeout(resolve, 30))
    assert.equal(tokenCalls, 1)
  })
})

test('14J-D7 rejects untrusted verification hosts and handles provider denial', async () => {
  await withHome(async ({ cwd, credentials }) => {
    await saveDisconnectedProfile(cwd)
    const manager = createProviderOAuthManager({
      credentials,
      getProfile: () => ({ provider: 'openai-compatible', descriptorId, authMethod: 'device-code', providerId: 'device-fixture' }),
      fetch: async url => {
        if (String(url) === deviceCode.deviceAuthorizationUrl) return jsonResponse({
          device_code: 'private-bad-host', user_code: 'BAD-HOST',
          verification_uri: 'https://evil.example.test/activate', expires_in: 60, interval: 1,
        })
        return jsonResponse({ error: 'access_denied' })
      },
    })
    await assert.rejects(() => manager.startDeviceCode('device-fixture'), /untrusted verification_uri/)
  })
})

test('14J-D7 completed credential attaches to the original device-code profile and hydrates through the shared token refresh path', async () => {
  await withHome(async ({ cwd, credentials }) => {
    await saveDisconnectedProfile(cwd)
    const account = await credentials.createOAuth({
      providerId: 'device-fixture', accessToken: 'profile-device-access-token',
      refreshToken: 'profile-device-refresh-token', expiresAt: Date.now() + 60 * 60 * 1000,
      scopes: ['profile'], label: 'device-fixture',
    }, { type: 'local' })
    const attached = await activateProviderCredentialAccount(cwd, 'device-fixture', account.id, { recordAudit: false })
    assert.equal(attached.profile.authMethod, 'device-code')
    assert.equal(attached.profile.credentialRef, account.id)
    const cfg = await loadConfig(cwd)
    assert.equal(cfg.providers['device-fixture'].authMethod, 'device-code')
    assert.equal(cfg.providers['device-fixture'].apiKey, 'profile-device-access-token')
  })
})

test('14J-D7 rejects verification URLs on non-default HTTPS ports even when the hostname is trusted', async () => {
  await withHome(async ({ credentials }) => {
    const manager = createProviderOAuthManager({
      credentials,
      getProfile: () => ({ provider: 'openai-compatible', descriptorId, authMethod: 'device-code', providerId: 'device-fixture' }),
      fetch: async url => {
        if (String(url) === deviceCode.deviceAuthorizationUrl) return jsonResponse({
          device_code: 'private-port-code', user_code: 'PORT-1234',
          verification_uri: 'https://verify.example.test:8443/activate', expires_in: 60, interval: 1,
        })
        throw new Error(`Unexpected URL ${url}`)
      },
    })
    await assert.rejects(() => manager.startDeviceCode('device-fixture'), /untrusted verification_uri/)
  })
})

test('14J-D7 does not accept a successful token response that arrives after device-code expiry', async () => {
  await withHome(async ({ credentials }) => {
    let clock = 1_000_000
    let tokenCalls = 0
    const manager = createProviderOAuthManager({
      credentials,
      now: () => clock,
      getProfile: () => ({ provider: 'openai-compatible', descriptorId, authMethod: 'device-code', providerId: 'device-fixture' }),
      fetch: async url => {
        if (String(url) === deviceCode.deviceAuthorizationUrl) return jsonResponse({
          device_code: 'private-late-code', user_code: 'LATE-1234',
          verification_uri: 'https://verify.example.test/activate', expires_in: 1, interval: 1,
        })
        if (String(url) === deviceCode.tokenUrl) {
          tokenCalls++
          clock += 2_000
          return jsonResponse({ access_token: 'must-not-be-stored', refresh_token: 'must-not-be-stored-either', expires_in: 3600 })
        }
        throw new Error(`Unexpected URL ${url}`)
      },
    })
    const attempt = await manager.startDeviceCode('device-fixture')
    const done = await waitForStatus(manager, attempt.id, 'expired')
    assert.equal(done.status, 'expired')
    assert.equal(tokenCalls, 1)
    assert.deepEqual(await credentials.list('device-fixture'), [])
  })
})

test('14J-D7 keeps polling on authorization_pending and terminates cleanly on access_denied', async () => {
  await withHome(async ({ credentials }) => {
    let tokenCalls = 0
    const manager = createProviderOAuthManager({
      credentials,
      getProfile: () => ({ provider: 'openai-compatible', descriptorId, authMethod: 'device-code', providerId: 'device-fixture' }),
      fetch: async url => {
        if (String(url) === deviceCode.deviceAuthorizationUrl) return jsonResponse({
          device_code: 'private-denied-code', user_code: 'DENY-1234',
          verification_uri: 'https://verify.example.test/activate', expires_in: 60, interval: 1,
        })
        if (String(url) === deviceCode.tokenUrl) {
          tokenCalls++
          return jsonResponse({ error: tokenCalls === 1 ? 'authorization_pending' : 'access_denied' }, 400)
        }
        throw new Error(`Unexpected URL ${url}`)
      },
    })
    const attempt = await manager.startDeviceCode('device-fixture')
    const done = await waitForStatus(manager, attempt.id, 'failed', 4_000)
    assert.equal(done.status, 'failed')
    assert.match(done.error || '', /denied/)
    assert.equal(tokenCalls, 2)
    assert.deepEqual(await credentials.list('device-fixture'), [])
  })
})
