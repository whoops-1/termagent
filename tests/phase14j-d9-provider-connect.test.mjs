import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  connectProviderProfile,
  listProviderConnectProfiles,
  providerConnectMethodLabel,
  resolveProviderConnectMethod,
  waitForProviderAttempt,
} from '../dist/cli/provider-connect.js'

function profile(overrides = {}) {
  return {
    name: 'OpenAI account',
    provider: 'openai-compatible',
    adapterId: 'openai-compatible',
    descriptorId: 'openai-oauth',
    providerId: 'openai',
    model: 'gpt-4.1',
    baseUrl: 'https://api.openai.com/v1',
    authMethod: 'oauth',
    apiKeyConfigured: false,
    ...overrides,
  }
}

function catalog(profiles = [profile()]) {
  return {
    profiles,
    activeName: profiles[0]?.name,
    adapters: [],
    descriptors: [
      {
        id: 'openai-oauth',
        label: 'OpenAI',
        kind: 'vendor',
        adapterId: 'openai-compatible',
        protocol: 'openai-chat-completions',
        authMethods: ['api-key', 'oauth', 'device-code', 'command'],
        oauth: { authorizationUrl: 'https://auth.openai.example/authorize', tokenUrl: 'https://auth.openai.example/token', clientId: 'public-client', redirectUri: 'http://127.0.0.1/callback', scopes: ['model:read'] },
        deviceCode: { deviceAuthorizationUrl: 'https://auth.openai.example/device', tokenUrl: 'https://auth.openai.example/token', clientId: 'public-client', scopes: ['model:read'] },
        commandAuth: { label: 'OpenAI CLI', timeoutMs: 30000 },
      },
    ],
  }
}

function createClient(overrides = {}) {
  return {
    saveProviderProfile: async () => catalog(),
    startProviderOAuth: async () => ({ id: 'oauth_attempt', profileName: 'OpenAI account', descriptorId: 'openai-oauth', authorizationUrl: 'https://auth.openai.example/authorize?state=state-secret', createdAt: 1, expiresAt: Date.now() + 60_000, status: 'pending', updatedAt: 1 }),
    getProviderOAuthAttempt: async () => ({ id: 'oauth_attempt', profileName: 'OpenAI account', descriptorId: 'openai-oauth', authorizationUrl: 'https://auth.openai.example/authorize', createdAt: 1, expiresAt: Date.now() + 60_000, status: 'pending', updatedAt: 1 }),
    completeProviderOAuth: async () => ({}),
    cancelProviderOAuth: async () => ({ cancelled: true }),
    startProviderDeviceCode: async () => ({ id: 'device_attempt', profileName: 'OpenAI account', descriptorId: 'openai-oauth', userCode: 'ABCD-EFGH', verificationUri: 'https://auth.openai.example/device', verificationUriComplete: 'https://auth.openai.example/device?user_code=ABCD-EFGH', intervalMs: 500, createdAt: 1, expiresAt: Date.now() + 60_000, status: 'pending', updatedAt: 1 }),
    getProviderDeviceCodeAttempt: async () => ({ id: 'device_attempt', status: 'complete' }),
    cancelProviderDeviceCode: async () => ({ cancelled: true }),
    startProviderCommandAuth: async () => ({ id: 'command_attempt', status: 'pending' }),
    getProviderCommandAuthAttempt: async () => ({ id: 'command_attempt', status: 'complete' }),
    cancelProviderCommandAuth: async () => ({ cancelled: true }),
    requestProviderManageApproval: async () => ({ requested: true, expiresAt: Date.now() + 60_000, scope: 'provider:manage' }),
    approveProviderManageApproval: async () => ({ device: { id: 'device-1' } }),
    ...overrides,
  }
}

function io(overrides = {}) {
  const messages = []
  const answers = []
  return {
    messages,
    answers,
    write: (message, tone) => messages.push({ message, tone }),
    ask: async () => answers.shift(),
    sleep: async () => {},
    ...overrides,
  }
}

test('authentication method selection rejects arbitrary typed text after a picker is dismissed', () => {
  const methods = ['oauth', 'device-code']
  assert.equal(resolveProviderConnectMethod('oauth', methods), 'oauth')
  assert.equal(resolveProviderConnectMethod('run-shell', methods), undefined)
  assert.equal(resolveProviderConnectMethod(undefined, methods), undefined)
})

test('switching a profile to OAuth does not carry an environment API-key field into the OAuth write', async () => {
  let saved
  const client = createClient({
    saveProviderProfile: async value => { saved = value; return catalog() },
  })
  const result = await connectProviderProfile({
    client,
    profile: profile({ authMethod: 'api-key', apiKeyEnv: 'OPENAI_API_KEY' }),
    method: 'oauth',
    io: io({ ask: async () => undefined }),
  })
  assert.equal(result.status, 'cancelled')
  assert.equal(saved.authMethod, 'oauth')
  assert.equal(Object.hasOwn(saved, 'apiKeyEnv'), false)
})

test('standalone TUI connects through the existing local auth managers and retains /provider profile management', async () => {
  const repl = await readFile(new URL('../src/cli/repl.ts', import.meta.url), 'utf8')
  assert.match(repl, /createProviderCredentialService\(\)/)
  assert.match(repl, /createProviderOAuthManager\(/)
  assert.match(repl, /createProviderCommandAuthManager\(/)
  assert.match(repl, /client:localProviderConnectClient/)
  assert.match(repl, /await localProviderCommandAuth\.close\(\)/)
  assert.match(repl, /if\(input==='\/provider'\)\{if\(interactive && ui\)\{await ui\.openProviderManager/)
})

test('connectable profiles expose only fully declared interactive auth methods', () => {
  const result = listProviderConnectProfiles(catalog([
    profile({ name: 'Zulu' }),
    profile({ name: 'No config', descriptorId: 'missing' }),
    profile({ name: 'No auth', descriptorId: 'none' }),
  ]))
  assert.equal(result.length, 1)
  assert.equal(result[0].profile.name, 'Zulu')
  assert.deepEqual(result[0].methods, ['oauth', 'device-code', 'command'])
  assert.equal(providerConnectMethodLabel('command'), 'Command · run trusted local authentication')
})

test('OAuth flow submits the pasted callback without echoing it and attaches through the daemon API', async () => {
  const callback = 'http://127.0.0.1/callback?code=one-time-code&state=state-secret'
  const messages = []
  let completed
  const client = createClient({ completeProviderOAuth: async (_id, value) => { completed = value; return {} } })
  const prompt = io({ ask: async () => callback })
  const result = await connectProviderProfile({ client, profile: profile(), method: 'oauth', io: prompt })
  assert.equal(result.status, 'complete')
  assert.equal(completed, callback)
  assert.equal(prompt.messages.some(item => item.message.includes(callback)), false)
  assert.equal(prompt.messages.some(item => item.message.includes('authorization URL')), true)
})

test('OAuth flow retries a rejected callback while keeping it out of status output', async () => {
  const answers = ['http://127.0.0.1/callback?code=bad&state=no', 'http://127.0.0.1/callback?code=good&state=yes']
  let calls = 0
  const client = createClient({
    completeProviderOAuth: async () => {
      calls++
      if (calls === 1) throw new Error('Authorization state does not match')
      return {}
    },
  })
  const prompt = io({ ask: async () => answers.shift() })
  const result = await connectProviderProfile({ client, profile: profile(), method: 'oauth', io: prompt })
  assert.equal(result.status, 'complete')
  assert.equal(calls, 2)
  assert.equal(prompt.messages.some(item => item.message.includes('code=bad')), false)
})

test('device-code flow displays the user code and polls to completion', async () => {
  let checks = 0
  const client = createClient({
    getProviderDeviceCodeAttempt: async () => ({ id: 'device_attempt', status: ++checks === 1 ? 'pending' : 'complete' }),
  })
  const prompt = io({ sleep: async () => {} })
  const result = await connectProviderProfile({ client, profile: profile({ authMethod: 'device-code' }), method: 'device-code', io: prompt })
  assert.equal(result.status, 'complete')
  assert.equal(checks, 2)
  assert.equal(prompt.messages.some(item => item.message.includes('ABCD-EFGH')), true)
})

test('command-auth flow polls the daemon-owned command attempt', async () => {
  let checks = 0
  const client = createClient({
    getProviderCommandAuthAttempt: async () => ({ id: 'command_attempt', status: ++checks === 1 ? 'completing' : 'complete' }),
  })
  const prompt = io({ sleep: async () => {} })
  const result = await connectProviderProfile({ client, profile: profile({ authMethod: 'command' }), method: 'command', io: prompt })
  assert.equal(result.status, 'complete')
  assert.equal(checks, 2)
})

test('Ctrl+C cancellation stops a pending command-auth attempt', async () => {
  const controller = new AbortController()
  let cancelled = 0
  const client = createClient({
    getProviderCommandAuthAttempt: async () => ({ id: 'command_attempt', status: 'pending' }),
    cancelProviderCommandAuth: async () => { cancelled++; return { cancelled: true } },
  })
  const prompt = io({
    signal: controller.signal,
    sleep: async () => {
      controller.abort()
      const error = new Error('cancelled')
      error.name = 'AbortError'
      throw error
    },
  })
  const result = await connectProviderProfile({ client, profile: profile({ authMethod: 'command' }), method: 'command', io: prompt })
  assert.equal(result.status, 'cancelled')
  assert.equal(cancelled, 1)
})

test('provider:manage elevation uses the owner-terminal approval code and retries once', async () => {
  let starts = 0
  let requested = 0
  let approved = ''
  const client = createClient({
    startProviderCommandAuth: async () => {
      starts++
      if (starts === 1) {
        const error = new Error('Insufficient device scope')
        error.status = 403
        throw error
      }
      return { id: 'command_attempt', status: 'pending' }
    },
    requestProviderManageApproval: async () => { requested++; return { requested: true, expiresAt: Date.now() + 30_000, scope: 'provider:manage' } },
    approveProviderManageApproval: async code => { approved = code; return { device: { id: 'device-1' } } },
    getProviderCommandAuthAttempt: async () => ({ id: 'command_attempt', status: 'complete' }),
  })
  const prompt = io({ ask: async () => 'A1B2C3D4E5' })
  const result = await connectProviderProfile({ client, profile: profile({ authMethod: 'command' }), method: 'command', io: prompt })
  assert.equal(result.status, 'complete')
  assert.equal(starts, 2)
  assert.equal(requested, 1)
  assert.equal(approved, 'A1B2C3D4E5')
})

test('polling rejects when its signal is already aborted', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(waitForProviderAttempt({
    read: async () => ({ status: 'pending' }),
    intervalMs: 500,
    signal: controller.signal,
  }), error => error.name === 'AbortError')
})

test('models command uses a structured provider palette so selection returns the raw profile key', async () => {
  const source = await readFile(new URL('../src/cli/repl.ts', import.meta.url), 'utf8')
  const start = source.indexOf("if(input==='/models'){")
  const end = source.indexOf("if(input==='/details')", start)
  assert.notEqual(start, -1, '/models command handler must exist')
  assert.notEqual(end, -1, '/models command handler boundary must exist')
  const handler = source.slice(start, end)
  assert.match(handler, /editor\.openRowPalette\(/)
  assert.doesNotMatch(handler, /editor\.openCommandPalette\(/)
  assert.match(handler, /value:name/)
})

test('connect profile and authentication pickers opt into Escape-cancellable nested reads', async () => {
  const source = await readFile(new URL('../src/cli/repl.ts', import.meta.url), 'utf8')
  const start = source.indexOf('const runStandaloneProviderConnect=async')
  const end = source.indexOf("if(input==='/models')", start)
  assert.notEqual(start, -1, 'standalone connect handler must exist')
  assert.notEqual(end, -1, 'standalone connect handler boundary must exist')
  const handler = source.slice(start, end)
  assert.match(handler, /editor\.read\(\{cancelOnEscape:true\}\)/)
})
