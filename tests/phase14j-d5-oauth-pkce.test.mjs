import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import {
  registerProviderDescriptor,
  getProviderDescriptor,
} from '../dist/providers/registry.js'
import {
  createProviderCredentialService,
  getProviderCredentialStorePath,
} from '../dist/providers/credentials.js'
import {
  createProviderOAuthManager,
  resolveProviderOAuthAccessToken,
} from '../dist/providers/oauth.js'
import { saveProviderProfile, setActiveProviderProfile } from '../dist/providers/manager.js'

const descriptorId = 'phase14j-d5-oauth-fixture'
const oauth = {
  authorizationUrl: 'https://identity.example.test/authorize',
  tokenUrl: 'https://identity.example.test/token',
  clientId: 'termagent-fixture-public-client',
  redirectUri: 'http://localhost:1455/callback',
  scopes: ['profile', 'models:read'],
}
if (!getProviderDescriptor(descriptorId)) {
  registerProviderDescriptor({
    id: descriptorId,
    label: 'OAuth Fixture',
    kind: 'custom',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'oauth'],
    oauth,
  })
}

async function withHome(run) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd5-'))
  const cwd = path.join(home, 'workspace')
  await mkdir(cwd, { recursive: true })
  const previousHome = process.env.HOME
  process.env.HOME = home
  try { await run({ home, cwd, credentials: createProviderCredentialService({ home }) }) }
  finally {
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    await rm(home, { recursive: true, force: true })
  }
}

function response(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function callback(attempt, overrides = {}) {
  const url = new URL(oauth.redirectUri)
  url.searchParams.set('code', 'fixture-auth-code')
  url.searchParams.set('state', new URL(attempt.authorizationUrl).searchParams.get('state'))
  for (const [key, value] of Object.entries(overrides)) url.searchParams.set(key, value)
  return url.toString()
}

test('14J-D5 registry only enables OAuth when descriptor supplies a valid HTTPS public-client PKCE contract', async () => {
  const { registerProviderDescriptor } = await import('../dist/providers/registry.js')
  assert.throws(() => registerProviderDescriptor({
    id: 'phase14j-d5-oauth-missing-config', label: 'Missing', kind: 'custom',
    adapterId: 'openai-compatible', protocol: 'openai-chat-completions', authMethods: ['oauth'],
  }), /declares OAuth without public-client PKCE configuration/)
  assert.throws(() => registerProviderDescriptor({
    id: 'phase14j-d5-oauth-insecure-token', label: 'Insecure', kind: 'custom',
    adapterId: 'openai-compatible', protocol: 'openai-chat-completions', authMethods: ['oauth'],
    oauth: { ...oauth, tokenUrl: 'http://identity.example.test/token' },
  }), /tokenUrl must be an HTTPS URL/)
  assert.deepEqual(getProviderDescriptor(descriptorId).oauth.scopes, oauth.scopes)
})

test('14J-D5 OAuth profile can be saved disconnected without becoming the active profile', async () => {
  await withHome(async ({ home, cwd }) => {
    const saved = await saveProviderProfile(cwd, {
      name: 'oauth-fixture', provider: descriptorId, descriptorId, model: 'fixture-model',
      baseUrl: 'https://api.example.test/v1', authMethod: 'oauth',
    })
    assert.equal(saved.profile.authMethod, 'oauth')
    assert.equal(saved.profile.credentialRef, undefined)
    const stored = JSON.parse(await readFile(path.join(home, '.termagent', 'config.json'), 'utf8'))
    assert.equal(stored.provider, undefined)
    assert.equal(stored.providers['oauth-fixture'].apiKey, undefined)
    await assert.rejects(() => setActiveProviderProfile(cwd, 'oauth-fixture'), /no connected account/)
    await assert.rejects(() => saveProviderProfile(cwd, {
      name: 'bad-oauth', provider: 'openai-compatible', model: 'm', baseUrl: 'https://api.example.test/v1', authMethod: 'oauth',
    }), /Authentication method \"oauth\" is not supported by provider descriptor/)
  })
})

test('14J-D5 authorization uses random state and S256 PKCE, rejects mismatched callback state, then exchanges with verifier', async () => {
  await withHome(async ({ credentials, home }) => {
    let fetchBody
    const manager = createProviderOAuthManager({
      credentials,
      getProfile: name => name === 'fixture' ? { provider: descriptorId, descriptorId, authMethod: 'oauth', providerId: 'fixture-oauth-provider' } : undefined,
      fetch: async (_url, init) => {
        fetchBody = new URLSearchParams(String(init.body))
        return response({ access_token: 'oauth-access-fixture', refresh_token: 'oauth-refresh-fixture', token_type: 'Bearer', expires_in: 3600, scope: 'profile models:read' })
      },
    })
    const attempt = await manager.start('fixture')
    const authUrl = new URL(attempt.authorizationUrl)
    const state = authUrl.searchParams.get('state')
    assert.ok(state && state.length >= 32)
    assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256')
    assert.ok(authUrl.searchParams.get('code_challenge'))
    assert.equal('verifier' in attempt, false)
    assert.equal('state' in attempt, false)
    await assert.rejects(() => manager.complete(attempt.id, callback(attempt, { state: 'wrong-state' })), /different sign-in/)
    assert.equal((await manager.status(attempt.id)).status, 'pending')
    await assert.rejects(() => manager.complete(attempt.id, `https://evil.example/callback?code=x&state=${state}`), /does not match the provider callback/)
    await assert.rejects(() => manager.complete(attempt.id, callback(attempt).replace('http://localhost', 'http://user@localhost')), /does not match the provider callback/)
    const done = await manager.complete(attempt.id, callback(attempt))
    assert.equal(done.account.type, 'oauth')
    assert.equal(done.account.status, 'active')
    assert.deepEqual(done.account.scopes, ['profile', 'models:read'])
    const verifier = fetchBody.get('code_verifier')
    assert.ok(verifier)
    assert.equal(crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url'), authUrl.searchParams.get('code_challenge'))
    assert.equal(fetchBody.get('grant_type'), 'authorization_code')
    assert.equal(fetchBody.get('code'), 'fixture-auth-code')
    assert.equal(fetchBody.get('client_secret'), null)
    const accountJson = JSON.stringify(done.account)
    assert.equal(accountJson.includes('oauth-access-fixture'), false)
    assert.equal(accountJson.includes('oauth-refresh-fixture'), false)
    const store = await readFile(getProviderCredentialStorePath(home), 'utf8')
    assert.equal(store.includes('oauth-access-fixture'), true)
    assert.equal(store.includes('oauth-refresh-fixture'), true)
    assert.equal((await manager.status(attempt.id)).status, 'complete')
  })
})

test('14J-D5 OAuth attempts expire and cancel without exposing verifier material or accepting replay', async () => {
  await withHome(async ({ credentials }) => {
    let now = 10_000
    const manager = createProviderOAuthManager({
      credentials,
      now: () => now,
      getProfile: () => ({ provider: descriptorId, descriptorId, authMethod: 'oauth', providerId: 'fixture-oauth-provider' }),
      fetch: async () => response({ access_token: 'never-used' }),
    })
    const cancelled = await manager.start('fixture')
    assert.deepEqual(await manager.cancel(cancelled.id), { cancelled: true })
    assert.equal((await manager.status(cancelled.id)).status, 'cancelled')
    await assert.rejects(() => manager.complete(cancelled.id, callback(cancelled)), /no longer pending/)
    const expired = await manager.start('fixture')
    now += 10 * 60 * 1000 + 1
    assert.equal((await manager.status(expired.id)).status, 'expired')
    await assert.rejects(() => manager.complete(expired.id, callback(expired)), /no longer pending/)
  })
})

test('14J-D5 refresh rotation is serialized and preserves the previous refresh token when the issuer omits rotation', async () => {
  await withHome(async ({ credentials }) => {
    const account = await credentials.createOAuth({
      providerId: 'fixture-oauth-provider', accessToken: 'old-access', refreshToken: 'old-refresh',
      label: 'refresh-test', expiresAt: Date.now() + 500, scopes: ['models:read'],
    })
    let requests = 0
    const fetcher = async (_url, init) => {
      requests++
      const body = new URLSearchParams(String(init.body))
      assert.equal(body.get('grant_type'), 'refresh_token')
      assert.equal(body.get('refresh_token'), 'old-refresh')
      await new Promise(resolve => setTimeout(resolve, 25))
      return response({ access_token: 'new-access', expires_in: 3600 })
    }
    const tokens = await Promise.all(Array.from({ length: 8 }, () => resolveProviderOAuthAccessToken(account.id, oauth, credentials, fetcher)))
    assert.equal(requests, 1)
    assert.deepEqual(tokens, Array(8).fill('new-access'))
    const stored = await credentials.oauthTokens(account.id)
    assert.equal(stored.accessToken, 'new-access')
    assert.equal(stored.refreshToken, 'old-refresh')
    assert.deepEqual(stored.scopes, ['models:read'], 'an omitted refresh scope must retain the originally granted scope set')
    assert.equal((await credentials.get(account.id)).type, 'oauth')
    assert.equal((await credentials.audit()).some(event => event.action === 'refreshed'), true)
  })
})

test('14J-D5 refresh lock serializes refresh grants across separate TermAgent processes', async () => {
  await withHome(async ({ credentials, home }) => {
    const account = await credentials.createOAuth({
      providerId: 'fixture-oauth-provider', accessToken: 'process-old-access', refreshToken: 'process-old-refresh',
      label: 'cross-process', expiresAt: Date.now() + 500,
    })
    const oauthModule = new URL('../dist/providers/oauth.js', import.meta.url).href
    const credentialsModule = new URL('../dist/providers/credentials.js', import.meta.url).href
    const script = `
      (async () => {
        const { createProviderCredentialService } = await import(${JSON.stringify(credentialsModule)});
        const { resolveProviderOAuthAccessToken } = await import(${JSON.stringify(oauthModule)});
        const credentials = createProviderCredentialService({ home: process.env.TEST_HOME });
        const fetcher = async () => {
          const fs = await import('node:fs/promises');
          await fs.writeFile(process.env.MARKERS_DIR + '/refresh-' + process.pid, 'called');
          await new Promise(resolve => setTimeout(resolve, 150));
          return new Response(JSON.stringify({ access_token: 'process-new-access', expires_in: 3600 }), { status: 200, headers: { 'content-type': 'application/json' } });
        };
        const config = JSON.parse(process.env.OAUTH_CONFIG);
        const value = await resolveProviderOAuthAccessToken(process.env.CREDENTIAL_ID, config, credentials, fetcher);
        process.stdout.write(value || '');
      })().catch(error => { process.stderr.write(String(error && error.stack || error)); process.exitCode = 1; });
    `
    const run = () => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', script], {
        env: {
          ...process.env,
          TEST_HOME: home,
          MARKERS_DIR: home,
          CREDENTIAL_ID: account.id,
          OAUTH_CONFIG: JSON.stringify(oauth),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
      child.on('error', reject)
      child.on('close', code => code === 0 ? resolve(stdout) : reject(new Error(`refresh worker exited ${code}: ${stderr}`)))
    })
    const results = await Promise.all([run(), run()])
    assert.deepEqual(results, ['process-new-access', 'process-new-access'])
    const markers = (await readdir(home)).filter(name => name.startsWith('refresh-'))
    assert.equal(markers.length, 1)
    assert.equal((await credentials.oauthTokens(account.id)).refreshToken, 'process-old-refresh')
  })
})

test('14J-D5 invalid_grant revokes an OAuth account while transient failure retains a still-valid access token', async () => {
  await withHome(async ({ credentials }) => {
    const transient = await credentials.createOAuth({
      providerId: 'fixture-oauth-provider', accessToken: 'still-valid', refreshToken: 'transient-refresh',
      label: 'transient', expiresAt: Date.now() + 10_000,
    })
    const retained = await resolveProviderOAuthAccessToken(transient.id, oauth, credentials, async () => { throw new Error('network offline') })
    assert.equal(retained, 'still-valid')

    const invalid = await credentials.createOAuth({
      providerId: 'fixture-oauth-provider', accessToken: 'invalid-access', refreshToken: 'invalid-refresh',
      label: 'invalid', expiresAt: Date.now() + 500,
    })
    const revoked = await resolveProviderOAuthAccessToken(invalid.id, oauth, credentials, async () => response({ error: 'invalid_grant' }, 200))
    assert.equal(revoked, undefined)
    assert.equal((await credentials.get(invalid.id)).status, 'revoked')
  })
})


test('14J-D5 rejects OAuth completion after profile auth or provider identity changes during browser authorization', async () => {
  await withHome(async ({ credentials }) => {
    let profile = { provider: descriptorId, descriptorId, authMethod: 'oauth', providerId: 'fixture-oauth-provider' }
    const manager = createProviderOAuthManager({
      credentials,
      getProfile: () => profile,
      fetch: async () => response({ access_token: 'must-not-be-persisted', expires_in: 3600 }),
    })
    const attempt = await manager.start('fixture')
    profile = { ...profile, providerId: 'different-provider' }
    await assert.rejects(() => manager.complete(attempt.id, callback(attempt)), /profile changed during authorization/)
    assert.deepEqual(await credentials.list(), [])
    assert.equal((await manager.status(attempt.id)).status, 'failed')
  })
})

test('14J-D5 typed client and Web View use daemon OAuth routes with callback material only in request bodies', async () => {
  const calls = []
  const responses = [
    { id: 'oauth_attempt', profileName: 'fixture', authorizationUrl: 'https://identity.example.test/authorize?state=temporary', status: 'pending' },
    { id: 'oauth_attempt', status: 'pending' },
    { account: { id: 'cred_test', type: 'oauth' }, profiles: [], adapters: [], descriptors: [] },
    { cancelled: true },
  ]
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body })
    return new Response(JSON.stringify(responses.shift()), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const { TermAgentClient } = await import('../dist/client/client.js')
  const client = new TermAgentClient({ baseUrl: 'http://127.0.0.1:4096', token: 'oauth-client-token', fetch })
  await client.startProviderOAuth('fixture')
  await client.getProviderOAuthAttempt('oauth_attempt')
  await client.completeProviderOAuth('oauth_attempt', 'http://localhost:1455/callback?code=one-time-code&state=temporary')
  await client.cancelProviderOAuth('oauth_attempt')
  assert.deepEqual(calls.map(item => item.method), ['POST', 'GET', 'POST', 'DELETE'])
  assert.ok(calls[0].url.endsWith('/api/v1/providers/oauth'))
  assert.ok(calls[1].url.endsWith('/api/v1/providers/oauth/oauth_attempt'))
  assert.ok(calls[2].url.endsWith('/api/v1/providers/oauth/oauth_attempt/complete'))
  assert.ok(calls[3].url.endsWith('/api/v1/providers/oauth/oauth_attempt'))
  assert.equal(calls.some(item => item.url.includes('one-time-code') || item.url.includes('state=temporary')), false)
  assert.equal(JSON.parse(calls[2].body).redirectUrl.includes('one-time-code'), true)

  const app = await readFile(new URL('../web/app/app.js', import.meta.url), 'utf8')
  assert.match(app, /startProviderOAuth\(profileName\)/)
  assert.match(app, /completeProviderOAuth\(attemptId, redirectUrl\)/)
  assert.match(app, /cancelProviderOAuth\(actionButton\.dataset\.attemptId\)/)
  assert.match(app, /providerOAuthConnectForm/)
  assert.match(app, /redirectField\.value = ''/)
  assert.doesNotMatch(app, /localStore\.set\([^\n]*(oauth|redirectUrl|authorizationCode)/i)
})
