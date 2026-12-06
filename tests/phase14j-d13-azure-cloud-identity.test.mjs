import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createAzureCliTokenResolver, verifyAzureCliIdentity } from '../dist/providers/cloud-identity.js'
import { createProvider, getProviderDescriptor, listProviderDescriptorCatalog, registerProviderDescriptor } from '../dist/providers/registry.js'
import { saveProviderProfile, setActiveProviderProfile, listProviderProfiles } from '../dist/providers/manager.js'
import { connectProviderProfile, listProviderConnectProfiles } from '../dist/cli/provider-connect.js'

const originalFetch = global.fetch
const originalPath = process.env.PATH
const originalHome = process.env.HOME

async function fakeAzureCli(options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d13-az-'))
  const executable = path.join(root, 'az')
  const countPath = path.join(root, 'calls.txt')
  const capturePath = path.join(root, 'args.txt')
  const expiry = options.expiry ?? Math.floor((Date.now() + 60 * 60_000) / 1000)
  const body = options.body ?? `{"accessToken":"test-entra-token","expires_on":${expiry}}`
  const script = options.sleep
    ? `#!/bin/sh\nsleep ${options.sleep}\nprintf '%s' '${body.replaceAll("'", "'\\''")}'\n`
    : `#!/bin/sh\nprintf '%s\\n' "$@" > "$AZURE_TEST_ARGS"\ncount=0\n[ -f "$AZURE_TEST_COUNT" ] && count=$(cat "$AZURE_TEST_COUNT")\ncount=$((count + 1))\nprintf '%s' "$count" > "$AZURE_TEST_COUNT"\nprintf '%s' '${body.replaceAll("'", "'\\''")}'\n`
  await writeFile(executable, script, { mode: 0o700 })
  await chmod(executable, 0o700)
  const restore = () => {
    process.env.PATH = originalPath
    if (originalHome === undefined) delete process.env.HOME
    else process.env.HOME = originalHome
    delete process.env.AZURE_TEST_COUNT
    delete process.env.AZURE_TEST_ARGS
  }
  process.env.PATH = `${root}${path.delimiter}${originalPath || ''}`
  process.env.AZURE_TEST_COUNT = countPath
  process.env.AZURE_TEST_ARGS = capturePath
  return { root, countPath, capturePath, restore }
}

function streamResponse() {
  return new Response('data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

async function consume(adapter) {
  const events = []
  for await (const event of adapter.stream([], [], new AbortController().signal)) events.push(event)
  return events
}

test('14J-D13 registers Azure OpenAI cloud identity as a safe descriptor summary', () => {
  const descriptor = getProviderDescriptor('azure-openai')
  assert.equal(descriptor.adapterId, 'openai-compatible')
  assert.deepEqual(descriptor.authMethods, ['api-key', 'cloud-identity'])
  assert.deepEqual(descriptor.cloudIdentity, {
    strategy: 'azure-cli',
    scope: 'https://cognitiveservices.azure.com/.default',
    label: 'Microsoft Entra ID (Azure CLI)',
  })
  const summary = listProviderDescriptorCatalog().find(item => item.id === 'azure-openai')
  assert.deepEqual(summary.cloudIdentity, { strategy: 'azure-cli', label: 'Microsoft Entra ID (Azure CLI)' })
  assert.equal(JSON.stringify(summary).includes('cognitiveservices.azure.com'), false, 'the runtime identity scope is not exposed in catalog summaries')
  assert.throws(() => registerProviderDescriptor({
    id: 'test-cloud-no-config', label: 'Invalid cloud descriptor', kind: 'vendor', adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions', authMethods: ['cloud-identity'],
  }), /cloudIdentity configuration/)
})

test('14J-D13 Azure CLI token resolver uses fixed argv, caches tokens in memory and shares in-flight fetches', async () => {
  const fake = await fakeAzureCli()
  try {
    const descriptor = getProviderDescriptor('azure-openai')
    const resolve = createAzureCliTokenResolver(descriptor.cloudIdentity)
    const [first, second, third] = await Promise.all([resolve(), resolve(), resolve()])
    assert.equal(first, 'test-entra-token')
    assert.equal(second, first)
    assert.equal(third, first)
    assert.equal(await readFile(fake.countPath, 'utf8'), '1')
    assert.deepEqual((await readFile(fake.capturePath, 'utf8')).trim().split('\n'), [
      'account', 'get-access-token', '--scope', 'https://cognitiveservices.azure.com/.default', '--output', 'json',
    ])
  } finally { fake.restore(); await rm(fake.root, { recursive: true, force: true }) }
})

test('14J-D13 token refresh margin reacquires a token that expires within five minutes', async () => {
  const fake = await fakeAzureCli({ expiry: Math.floor((Date.now() + 4 * 60_000) / 1000) })
  try {
    const descriptor = getProviderDescriptor('azure-openai')
    const resolve = createAzureCliTokenResolver(descriptor.cloudIdentity)
    assert.equal(await resolve(), 'test-entra-token')
    assert.equal(await resolve(), 'test-entra-token')
    assert.equal(await readFile(fake.countPath, 'utf8'), '2', 'a token inside the refresh skew is never reused')
  } finally { fake.restore(); await rm(fake.root, { recursive: true, force: true }) }
})

test('14J-D13 aborting the last token waiter terminates the Azure CLI process group', async () => {
  const fake = await fakeAzureCli({ sleep: 3 })
  try {
    const descriptor = getProviderDescriptor('azure-openai')
    const resolve = createAzureCliTokenResolver(descriptor.cloudIdentity, { timeoutMs: 5_000 })
    const controller = new AbortController()
    const started = Date.now()
    const pending = resolve(controller.signal)
    setTimeout(() => controller.abort(), 60)
    await assert.rejects(pending, error => error?.name === 'AbortError')
    assert.ok(Date.now() - started < 1_000, 'the shared CLI child is terminated rather than running until timeout')
  } finally { fake.restore(); await rm(fake.root, { recursive: true, force: true }) }
})

test('14J-D13 one cancelled waiter does not cancel a token refresh still needed by another request', async () => {
  const fake = await fakeAzureCli({ sleep: 0.2 })
  try {
    const descriptor = getProviderDescriptor('azure-openai')
    const resolve = createAzureCliTokenResolver(descriptor.cloudIdentity, { timeoutMs: 3_000 })
    const firstController = new AbortController()
    const secondController = new AbortController()
    const first = resolve(firstController.signal)
    const second = resolve(secondController.signal)
    firstController.abort()
    await assert.rejects(first, error => error?.name === 'AbortError')
    assert.equal(await second, 'test-entra-token')
  } finally { fake.restore(); await rm(fake.root, { recursive: true, force: true }) }
})

test('14J-D13 resolver refuses malformed, empty and expired tokens without returning stdout', async () => {
  const cases = [
    { body: '{not-json}', expected: /invalid token response/ },
    { body: '{"accessToken":"", "expires_on":9999999999}', expected: /invalid access token/ },
    { expiry: Math.floor((Date.now() - 60_000) / 1000), expected: /invalid or already-expired/ },
  ]
  for (const item of cases) {
    const fake = await fakeAzureCli(item)
    try {
      const descriptor = getProviderDescriptor('azure-openai')
      await assert.rejects(createAzureCliTokenResolver(descriptor.cloudIdentity)(), item.expected)
    } finally { fake.restore(); await rm(fake.root, { recursive: true, force: true }) }
  }
})

test('14J-D13 token response size and process deadline are bounded', async () => {
  const large = await fakeAzureCli({ body: `{"accessToken":"${'x'.repeat(17_000)}","expires_on":${Math.floor((Date.now() + 3600_000) / 1000)}}` })
  try {
    const descriptor = getProviderDescriptor('azure-openai')
    await assert.rejects(createAzureCliTokenResolver(descriptor.cloudIdentity)(), /16 KiB limit/)
  } finally { large.restore(); await rm(large.root, { recursive: true, force: true }) }

  const slow = await fakeAzureCli({ sleep: 2, body: `{"accessToken":"never","expires_on":${Math.floor((Date.now() + 3600_000) / 1000)}}` })
  try {
    const descriptor = getProviderDescriptor('azure-openai')
    await assert.rejects(createAzureCliTokenResolver(descriptor.cloudIdentity, { timeoutMs: 100 })(), /timed out/)
  } finally { slow.restore(); await rm(slow.root, { recursive: true, force: true }) }
})

test('14J-D13 cloud identity requests use Bearer tokens and Azure v1 deployment routing', async () => {
  const fake = await fakeAzureCli()
  const requests = []
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), headers: options.headers, body: JSON.parse(options.body) })
    return streamResponse()
  }
  try {
    const descriptor = getProviderDescriptor('azure-openai')
    const adapter = createProvider({
      descriptorId: descriptor.id, adapterId: descriptor.adapterId, protocol: descriptor.protocol,
      authMethod: 'cloud-identity', providerId: 'azure', baseUrl: 'https://example.openai.azure.com/openai/v1',
      model: 'coding-deployment',
    })
    await consume(adapter)
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, 'https://example.openai.azure.com/openai/v1/chat/completions')
    assert.equal(requests[0].headers.authorization, 'Bearer test-entra-token')
    assert.equal(requests[0].headers['api-key'], undefined)
    assert.equal(requests[0].body.model, 'coding-deployment', 'Azure deployment name is sent through the OpenAI v1 model field')
  } finally {
    global.fetch = originalFetch
    fake.restore()
    await rm(fake.root, { recursive: true, force: true })
  }
})

test('14J-D13 Azure cloud identity cannot be combined with API-key or credential references', () => {
  assert.throws(() => createProvider({
    descriptorId: 'azure-openai', adapterId: 'openai-compatible', authMethod: 'cloud-identity',
    baseUrl: 'https://example.openai.azure.com/openai/v1', model: 'deployment', apiKey: 'not-allowed',
  }), /cannot also carry API-key/)
  assert.throws(() => createProvider({
    descriptorId: 'azure-openai', adapterId: 'openai-compatible', authMethod: 'cloud-identity',
    baseUrl: 'https://example.openai.azure.com/openai/v1', model: 'deployment', credentialRef: 'cred_123',
  }), /cannot also carry API-key/)
})

test('14J-D13 Azure API-key profiles use api-key header rather than generic Bearer auth', async () => {
  const requests = []
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), headers: options.headers })
    return streamResponse()
  }
  try {
    const adapter = createProvider({
      descriptorId: 'azure-openai', adapterId: 'openai-compatible', authMethod: 'api-key',
      baseUrl: 'https://example.openai.azure.com/openai/v1', model: 'deployment', apiKey: 'azure-api-key',
    })
    await consume(adapter)
    assert.equal(requests[0].headers['api-key'], 'azure-api-key')
    assert.equal(requests[0].headers.authorization, undefined)
  } finally { global.fetch = originalFetch }
})

test('14J-D13 Azure model discovery uses the same Entra bearer token or API-key header policy', async () => {
  const fake = await fakeAzureCli()
  const requests = []
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), headers: options.headers })
    return new Response(JSON.stringify({ data: [{ id: 'deployment-one', owned_by: 'azure' }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }
  try {
    const entra = createProvider({
      descriptorId: 'azure-openai', adapterId: 'openai-compatible', authMethod: 'cloud-identity',
      baseUrl: 'https://example.openai.azure.com/openai/v1', model: 'deployment-one',
    })
    const listed = await entra.listModels(new AbortController().signal)
    assert.equal(listed[0].id, 'deployment-one')
    assert.equal(requests[0].url, 'https://example.openai.azure.com/openai/v1/models')
    assert.equal(requests[0].headers.authorization, 'Bearer test-entra-token')
    assert.equal(requests[0].headers['api-key'], undefined)

    const apiKey = createProvider({
      descriptorId: 'azure-openai', adapterId: 'openai-compatible', authMethod: 'api-key', apiKey: 'azure-static-key',
      baseUrl: 'https://example.openai.azure.com/openai/v1', model: 'deployment-one',
    })
    await apiKey.listModels(new AbortController().signal)
    assert.equal(requests[1].headers['api-key'], 'azure-static-key')
    assert.equal(requests[1].headers.authorization, undefined)
  } finally {
    global.fetch = originalFetch
    fake.restore()
    await rm(fake.root, { recursive: true, force: true })
  }
})

test('14J-D13 saves cloud identity profiles without credential records or token persistence', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d13-profile-'))
  const home = path.join(root, 'home')
  const cwd = path.join(root, 'workspace')
  await import('node:fs/promises').then(fs => fs.mkdir(home, { recursive: true }))
  await import('node:fs/promises').then(fs => fs.mkdir(cwd, { recursive: true }))
  const fake = await fakeAzureCli()
  process.env.HOME = home
  try {
    const saved = await saveProviderProfile(cwd, {
      name: 'azure-work', provider: 'openai-compatible', descriptorId: 'azure-openai', adapterId: 'openai-compatible',
      model: 'coding-deployment', baseUrl: 'https://my-resource.openai.azure.com/openai/v1',
      authMethod: 'cloud-identity',
    })
    assert.equal(saved.profile.authMethod, 'cloud-identity')
    assert.equal(saved.profile.credentialRef, undefined)
    assert.equal(saved.profile.accountId, undefined)
    assert.equal(saved.profile.apiKey, undefined)
    assert.equal(saved.profile.apiKeyEnv, undefined)
    const configText = await readFile(saved.path, 'utf8')
    assert.equal(configText.includes('test-entra-token'), false)
    assert.equal(configText.includes('accessToken'), false)
    assert.equal(configText.includes('cloud-identity'), true)
    const snapshot = await listProviderProfiles(cwd, JSON.parse(configText))
    assert.equal(snapshot.profiles[0].authMethod, 'cloud-identity')
    assert.equal(snapshot.profiles[0].apiKeyConfigured, true)
    await setActiveProviderProfile(cwd, 'azure-work')
  } finally {
    fake.restore()
    process.env.HOME = originalHome
    await rm(root, { recursive: true, force: true })
    await rm(fake.root, { recursive: true, force: true })
  }
})

test('14J-D13 rejects Azure cloud identity profiles with unsafe endpoints or key material', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d13-reject-'))
  const fake = await fakeAzureCli()
  try {
    const base = {
      name: 'azure-invalid', provider: 'openai-compatible', descriptorId: 'azure-openai', adapterId: 'openai-compatible',
      model: 'deployment', authMethod: 'cloud-identity',
    }
    await assert.rejects(saveProviderProfile(root, { ...base, baseUrl: 'http://example.openai.azure.com/openai/v1' }), /HTTPS resource endpoint/)
    await assert.rejects(saveProviderProfile(root, { ...base, baseUrl: 'https://example.openai.azure.com/v1' }), /ending in \/openai\/v1/)
    await assert.rejects(saveProviderProfile(root, { ...base, baseUrl: 'https://example.openai.azure.com/openai/v1', apiKeyEnv: 'AZURE_API_KEY' }), /cannot include an API key or environment-variable credential/)
  } finally { fake.restore(); await rm(root, { recursive: true, force: true }); await rm(fake.root, { recursive: true, force: true }) }
})

test('14J-D13 CLI connect exposes cloud identity and validates through profile save without an OAuth attempt', async () => {
  const catalog = {
    profiles: [{ name: 'azure-work', provider: 'openai-compatible', adapterId: 'openai-compatible', descriptorId: 'azure-openai', model: 'deployment', baseUrl: 'https://example.openai.azure.com/openai/v1' }],
    descriptors: listProviderDescriptorCatalog(),
  }
  const choice = listProviderConnectProfiles(catalog)[0]
  assert.ok(choice.methods.includes('cloud-identity'))
  const calls = []
  const output = []
  const result = await connectProviderProfile({
    client: {
      saveProviderProfile: async (profile, existingName) => { calls.push({ profile, existingName }); return catalog },
    },
    profile: choice.profile,
    method: 'cloud-identity',
    io: { ask: async () => undefined, write: message => output.push(message) },
  })
  assert.equal(result.status, 'complete')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].profile.authMethod, 'cloud-identity')
  assert.ok(output.some(message => /access token is refreshed in memory/.test(message)))
})
