import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import http from 'node:http'
import path from 'node:path'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createGoogleAdcTokenResolver } from '../dist/providers/google-vertex-identity.js'
import { googleVertexHost, googleVertexProjectLocation, googleVertexGeminiModelPath, googleVertexAnthropicModelPath } from '../dist/providers/google-vertex.js'
import { createProvider, getProviderDescriptor, listProviderDescriptorCatalog } from '../dist/providers/registry.js'
import { createProviderRouteSnapshot, assertProviderRouteSnapshotIntegrity } from '../dist/providers/route.js'
import { saveProviderProfile, setActiveProviderProfile, listProviderProfiles } from '../dist/providers/manager.js'
import { connectProviderProfile } from '../dist/cli/provider-connect.js'

const originalFetch = global.fetch
const originalPath = process.env.PATH
const originalHome = process.env.HOME

async function fakeGcloud(options = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d15-gcloud-'))
  const executable = path.join(root, 'gcloud')
  const argsPath = path.join(root, 'args.txt')
  const countPath = path.join(root, 'count.txt')
  const token = options.token ?? 'ya29.test-google-access-token'
  const script = `#!/bin/sh
printf '%s\n' "$@" > "$GOOGLE_TEST_ARGS"
count=0
[ -f "$GOOGLE_TEST_COUNT" ] && count=$(cat "$GOOGLE_TEST_COUNT")
count=$((count + 1))
printf '%s' "$count" > "$GOOGLE_TEST_COUNT"
${options.sleep ? `sleep ${options.sleep}\n` : ''}printf '%s' '${token.replaceAll("'", "'\\''")}'
`
  await writeFile(executable, script, { mode: 0o700 })
  await chmod(executable, 0o700)
  process.env.PATH = `${root}${path.delimiter}${originalPath || ''}`
  process.env.GOOGLE_TEST_ARGS = argsPath
  process.env.GOOGLE_TEST_COUNT = countPath
  return {
    root, argsPath, countPath,
    restore() {
      process.env.PATH = originalPath
      if (originalHome === undefined) delete process.env.HOME
      else process.env.HOME = originalHome
      delete process.env.GOOGLE_TEST_ARGS
      delete process.env.GOOGLE_TEST_COUNT
    },
  }
}


function apiRequest(base, method, pathname, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? '' : JSON.stringify(body)
    const req = http.request(new URL(pathname, base), {
      method,
      headers: {
        'content-type': 'application/json',
        ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}),
        ...headers,
      },
    }, res => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: data }))
    })
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

function toolSchemas() {
  return [{ type: 'function', function: { name: 'lookup', description: 'Lookup item', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } } }]
}

function sse(data) {
  return new Response(data.map(item => `data: ${JSON.stringify(item)}\n\n`).join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  })
}

async function collect(adapter) {
  const events = []
  for await (const event of adapter.stream([{ role: 'user', content: 'Say hello' }], toolSchemas(), new AbortController().signal)) events.push(event)
  return events
}

test('14J-D15 registers separate Google Vertex Gemini and Claude descriptors with ADC only', () => {
  const gemini = getProviderDescriptor('google-vertex-gemini')
  const claude = getProviderDescriptor('google-vertex-anthropic')
  assert.deepEqual([gemini.adapterId, gemini.protocol, gemini.vendorId], ['gemini', 'gemini-native', 'google'])
  assert.deepEqual([claude.adapterId, claude.protocol, claude.vendorId], ['anthropic', 'anthropic-messages', 'anthropic'])
  for (const descriptor of [gemini, claude]) {
    assert.deepEqual(descriptor.authMethods, ['cloud-identity'])
    assert.deepEqual(descriptor.cloudIdentity, { strategy: 'google-adc', label: 'Google Cloud ADC (gcloud)' })
    const summary = listProviderDescriptorCatalog().find(item => item.id === descriptor.id)
    assert.deepEqual(summary.cloudIdentity, { strategy: 'google-adc', label: 'Google Cloud ADC (gcloud)' })
  }
})

test('14J-D15 resolves project/location precedence and global, jurisdiction and regional hosts', () => {
  assert.equal(googleVertexHost('global'), 'aiplatform.googleapis.com')
  assert.equal(googleVertexHost('us'), 'aiplatform.us.rep.googleapis.com')
  assert.equal(googleVertexHost('eu'), 'aiplatform.eu.rep.googleapis.com')
  assert.equal(googleVertexHost('us-central1'), 'us-central1-aiplatform.googleapis.com')
  assert.deepEqual(googleVertexProjectLocation({
    baseUrl: 'https://aiplatform.googleapis.com/v1', vertexProject: 'vertex-project', vertexLocation: 'europe-west4',
  }), { project: 'vertex-project', location: 'europe-west4', root: 'https://europe-west4-aiplatform.googleapis.com' })
  assert.equal(googleVertexGeminiModelPath('gemini-2.5-flash'), '/publishers/google/models/gemini-2.5-flash:streamGenerateContent')
  assert.equal(googleVertexGeminiModelPath('endpoints/123'), '/endpoints/123:streamGenerateContent')
  assert.equal(googleVertexAnthropicModelPath('claude-sonnet-4-5'), '/publishers/anthropic/models/claude-sonnet-4-5:streamRawPredict')
})

test('14J-D15 ADC resolver uses fixed gcloud argv, caches in memory and coalesces concurrent refresh', async () => {
  const fake = await fakeGcloud({ sleep: 0.15 })
  try {
    const resolver = createGoogleAdcTokenResolver(getProviderDescriptor('google-vertex-gemini').cloudIdentity)
    const [one, two, three] = await Promise.all([resolver(), resolver(), resolver()])
    assert.equal(one, 'ya29.test-google-access-token')
    assert.equal(two, one)
    assert.equal(three, one)
    assert.equal(await readFile(fake.countPath, 'utf8'), '1')
    assert.deepEqual((await readFile(fake.argsPath, 'utf8')).trim().split('\n'), [
      'auth', 'application-default', 'print-access-token', '--scopes',
      'https://www.googleapis.com/auth/cloud-platform', '--quiet',
    ])
  } finally { fake.restore(); await rm(fake.root, { recursive: true, force: true }) }
})

test('14J-D15 cached ADC tokens still respect an already-aborted request', async () => {
  const fake = await fakeGcloud()
  try {
    const resolver = createGoogleAdcTokenResolver(getProviderDescriptor('google-vertex-gemini').cloudIdentity)
    await resolver()
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(resolver(controller.signal), error => error?.name === 'AbortError')
    assert.equal(await readFile(fake.countPath, 'utf8'), '1')
  } finally { fake.restore(); await rm(fake.root, { recursive: true, force: true }) }
})

test('14J-D15 ADC resolver validates token output and bounds command time and output size', async () => {
  const invalid = await fakeGcloud({ token: 'token with spaces' })
  try {
    await assert.rejects(createGoogleAdcTokenResolver(getProviderDescriptor('google-vertex-gemini').cloudIdentity)(), /invalid access token/i)
  } finally { invalid.restore(); await rm(invalid.root, { recursive: true, force: true }) }

  const huge = await fakeGcloud({ token: 'x'.repeat(17_000) })
  try {
    await assert.rejects(createGoogleAdcTokenResolver(getProviderDescriptor('google-vertex-gemini').cloudIdentity)(), /exceeded the 16 KiB/)
  } finally { huge.restore(); await rm(huge.root, { recursive: true, force: true }) }

  const slow = await fakeGcloud({ sleep: 2 })
  try {
    await assert.rejects(createGoogleAdcTokenResolver(getProviderDescriptor('google-vertex-gemini').cloudIdentity, { timeoutMs: 100 })(), /timed out/)
  } finally { slow.restore(); await rm(slow.root, { recursive: true, force: true }) }
})

test('14J-D15 cancelling the final ADC waiter aborts the shared gcloud process', async () => {
  const fake = await fakeGcloud({ sleep: 3 })
  try {
    const resolver = createGoogleAdcTokenResolver(getProviderDescriptor('google-vertex-gemini').cloudIdentity, { timeoutMs: 5_000 })
    const controller = new AbortController()
    const started = Date.now()
    const pending = resolver(controller.signal)
    setTimeout(() => controller.abort(), 60)
    await assert.rejects(pending, error => error?.name === 'AbortError')
    assert.ok(Date.now() - started < 1_000)
  } finally { fake.restore(); await rm(fake.root, { recursive: true, force: true }) }
})

test('14J-D15 Gemini Vertex uses project publisher route, ADC bearer auth and quota project header', async () => {
  const fake = await fakeGcloud()
  const requests = []
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), headers: options.headers, body: JSON.parse(options.body) })
    return sse([{ candidates: [{ content: { role: 'model', parts: [{ text: 'Hello from Vertex.' }] }, finishReason: 'STOP' }] }])
  }
  try {
    const descriptor = getProviderDescriptor('google-vertex-gemini')
    const provider = createProvider({
      descriptorId: descriptor.id, adapterId: descriptor.adapterId, protocol: descriptor.protocol,
      authMethod: 'cloud-identity', baseUrl: descriptor.defaultBaseUrl, model: 'gemini-2.5-flash',
      vertexProject: 'vertex-project', vertexLocation: 'us-central1',
    })
    const events = await collect(provider)
    assert.equal(events.some(event => event.type === 'text' && event.delta === 'Hello from Vertex.'), true)
    assert.equal(requests[0].url, 'https://us-central1-aiplatform.googleapis.com/v1/projects/vertex-project/locations/us-central1/publishers/google/models/gemini-2.5-flash:streamGenerateContent?alt=sse')
    assert.equal(requests[0].headers.authorization, 'Bearer ya29.test-google-access-token')
    assert.equal(requests[0].headers['x-goog-user-project'], 'vertex-project')
    assert.equal(requests[0].headers['x-goog-api-key'], undefined)
    assert.equal(requests[0].body.contents[0].parts[0].text, 'Say hello')
  } finally { global.fetch = originalFetch; fake.restore(); await rm(fake.root, { recursive: true, force: true }) }
})

test('14J-D15 Gemini Vertex CountTokens uses the same ADC project route and canonical request body', async () => {
  const fake = await fakeGcloud()
  const requests = []
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), headers: options.headers, body: JSON.parse(options.body) })
    return new Response(JSON.stringify({ totalTokens: 88 }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const provider = createProvider({
      descriptorId: 'google-vertex-gemini', adapterId: 'gemini', protocol: 'gemini-native', authMethod: 'cloud-identity',
      baseUrl: 'https://aiplatform.googleapis.com', model: 'gemini-2.5-flash',
      vertexProject: 'vertex-project', vertexLocation: 'global',
    })
    const result = await provider.countTokens([{ role: 'system', content: 'Rules' }, { role: 'user', content: 'Question' }], toolSchemas(), new AbortController().signal)
    assert.deepEqual(result, { inputTokens: 88, source: 'gemini-count-tokens' })
    assert.equal(requests[0].url, 'https://aiplatform.googleapis.com/v1/projects/vertex-project/locations/global/publishers/google/models/gemini-2.5-flash:countTokens')
    assert.equal(requests[0].headers.authorization, 'Bearer ya29.test-google-access-token')
    assert.equal(requests[0].headers['x-goog-user-project'], 'vertex-project')
    assert.deepEqual(requests[0].body.systemInstruction.parts, [{ text: 'Rules' }])
    assert.equal(requests[0].body.tools[0].functionDeclarations[0].name, 'lookup')
  } finally { global.fetch = originalFetch; fake.restore(); await rm(fake.root, { recursive: true, force: true }) }
})

test('14J-D15 Claude Vertex uses Anthropic rawPredict transport and preserves Messages stream parsing', async () => {
  const fake = await fakeGcloud()
  const requests = []
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), headers: options.headers, body: JSON.parse(options.body) })
    return sse([
      { type: 'message_start', message: { usage: { input_tokens: 12 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Claude on Vertex.' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
    ])
  }
  try {
    const provider = createProvider({
      descriptorId: 'google-vertex-anthropic', adapterId: 'anthropic', protocol: 'anthropic-messages', authMethod: 'cloud-identity',
      baseUrl: 'https://aiplatform.googleapis.com', model: 'claude-sonnet-4-5',
      vertexProject: 'vertex-project', vertexLocation: 'global',
    })
    const events = await collect(provider)
    assert.equal(events.some(event => event.type === 'text' && event.delta === 'Claude on Vertex.'), true)
    assert.equal(requests[0].url, 'https://aiplatform.googleapis.com/v1/projects/vertex-project/locations/global/publishers/anthropic/models/claude-sonnet-4-5:streamRawPredict')
    assert.equal(requests[0].headers.authorization, 'Bearer ya29.test-google-access-token')
    assert.equal(requests[0].headers['x-goog-user-project'], 'vertex-project')
    assert.equal(requests[0].headers['anthropic-version'], '2023-06-01')
    assert.equal(requests[0].headers['x-api-key'], undefined)
    assert.equal(requests[0].body.anthropic_version, 'vertex-2023-10-16')
    assert.equal(requests[0].body.model, undefined)
  } finally { global.fetch = originalFetch; fake.restore(); await rm(fake.root, { recursive: true, force: true }) }
})

test('14J-D15 Claude Vertex count tokens uses the native Vertex rawPredict route', async () => {
  const fake = await fakeGcloud()
  const requests = []
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), headers: options.headers, body: JSON.parse(options.body) })
    return new Response(JSON.stringify({ input_tokens: 54 }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const provider = createProvider({
      descriptorId: 'google-vertex-anthropic', adapterId: 'anthropic', protocol: 'anthropic-messages', authMethod: 'cloud-identity',
      baseUrl: 'https://aiplatform.googleapis.com', model: 'claude-sonnet-4-5', vertexProject: 'vertex-project', vertexLocation: 'global',
    })
    const result = await provider.countTokens([{ role: 'user', content: 'Count this' }], [], new AbortController().signal)
    assert.deepEqual(result, { inputTokens: 54, source: 'anthropic-count-tokens' })
    assert.equal(requests[0].url, 'https://aiplatform.googleapis.com/v1/projects/vertex-project/locations/global/publishers/anthropic/models/count-tokens:rawPredict')
    assert.equal(requests[0].body.anthropic_version, 'vertex-2023-10-16')
    assert.equal(requests[0].body.model, undefined)
  } finally { global.fetch = originalFetch; fake.restore(); await rm(fake.root, { recursive: true, force: true }) }
})

test('14J-D15 cloud identity rejects credential mixing and route digest includes project and location', () => {
  assert.throws(() => createProvider({
    descriptorId: 'google-vertex-gemini', adapterId: 'gemini', protocol: 'gemini-native', authMethod: 'cloud-identity',
    baseUrl: 'https://aiplatform.googleapis.com', model: 'gemini-2.5-flash', apiKey: 'not-allowed',
  }), /cannot also carry API-key/)
  const provider = { id: 'google-vertex-gemini', model: 'gemini-2.5-flash', adapterId: 'gemini', protocol: 'gemini-native' }
  const config = { descriptorId: 'google-vertex-gemini', providerId: 'google', adapterId: 'gemini', protocol: 'gemini-native', baseUrl: 'https://aiplatform.googleapis.com', model: 'gemini-2.5-flash', vertexProject: 'vertex-project', vertexLocation: 'global' }
  const first = createProviderRouteSnapshot(provider, config)
  assertProviderRouteSnapshotIntegrity(first)
  const second = createProviderRouteSnapshot(provider, { ...config, vertexLocation: 'us-central1' })
  assert.notEqual(first.id, second.id)
  const legacyProvider = { id: 'gemini', model: 'gemini-2.5-flash', adapterId: 'gemini', protocol: 'gemini-native' }
  const legacyConfig = { provider: 'gemini', adapterId: 'gemini', protocol: 'gemini-native', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash' }
  const legacy = createProviderRouteSnapshot(legacyProvider, legacyConfig)
  assert.equal(Object.hasOwn(legacy, 'vertexProject'), false)
  assertProviderRouteSnapshotIntegrity(legacy)
})

test('14J-D15 saves Google ADC profile metadata without persisting credential material and validates project/location', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d15-profile-'))
  const home = path.join(root, 'home')
  const cwd = path.join(root, 'workspace')
  await import('node:fs/promises').then(fs => fs.mkdir(home, { recursive: true }))
  await import('node:fs/promises').then(fs => fs.mkdir(cwd, { recursive: true }))
  const fake = await fakeGcloud()
  process.env.HOME = home
  try {
    const saved = await saveProviderProfile(cwd, {
      name: 'vertex-work', provider: 'gemini', descriptorId: 'google-vertex-gemini', adapterId: 'gemini',
      model: 'gemini-2.5-flash', baseUrl: 'https://aiplatform.googleapis.com', authMethod: 'cloud-identity',
      vertexProject: 'vertex-project', vertexLocation: 'us-central1',
    })
    assert.equal(saved.profile.authMethod, 'cloud-identity')
    assert.equal(saved.profile.vertexProject, 'vertex-project')
    assert.equal(saved.profile.vertexLocation, 'us-central1')
    assert.equal(saved.profile.credentialRef, undefined)
    assert.equal(saved.profile.apiKey, undefined)
    const storedText = await readFile(saved.path, 'utf8')
    assert.equal(storedText.includes('ya29.test-google-access-token'), false)
    assert.equal((await listProviderProfiles(cwd, { providers: { 'vertex-work': saved.profile }, provider: '', model: '', baseUrl: '', apiKeyEnv: '' })).profiles[0].vertexProject, 'vertex-project')
    await setActiveProviderProfile(cwd, 'vertex-work')
    await assert.rejects(saveProviderProfile(cwd, {
      name: 'bad-project', provider: 'gemini', descriptorId: 'google-vertex-gemini', adapterId: 'gemini',
      model: 'gemini-2.5-flash', baseUrl: 'https://aiplatform.googleapis.com', authMethod: 'cloud-identity', vertexProject: 'bad',
    }), /project ID must be/)
    await assert.rejects(saveProviderProfile(cwd, {
      name: 'bad-location', provider: 'gemini', descriptorId: 'google-vertex-gemini', adapterId: 'gemini',
      model: 'gemini-2.5-flash', baseUrl: 'https://aiplatform.googleapis.com', authMethod: 'cloud-identity', vertexProject: 'vertex-project', vertexLocation: 'earth-zone',
    }), /location must be/)
  } finally {
    process.env.PATH = originalPath
    if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome
    fake.restore()
    await rm(fake.root, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
  }
})

test('14J-D15 terminal provider-connect collects project and location for Google ADC', async () => {
  const saved = []
  const profile = {
    name: 'vertex-cli', provider: 'gemini', descriptorId: 'google-vertex-gemini', adapterId: 'gemini',
    model: 'gemini-2.5-flash', baseUrl: 'https://aiplatform.googleapis.com', authMethod: 'api-key',
  }
  const answers = ['vertex-project', 'europe-west4']
  const result = await connectProviderProfile({
    client: { saveProviderProfile: async (draft, existingName) => { saved.push({ draft, existingName }); return {} } },
    profile, method: 'cloud-identity',
    io: { ask: async () => answers.shift(), write: () => undefined },
  })
  assert.equal(result.status, 'complete')
  assert.equal(saved.length, 1)
  assert.equal(saved[0].existingName, 'vertex-cli')
  assert.equal(saved[0].draft.vertexProject, 'vertex-project')
  assert.equal(saved[0].draft.vertexLocation, 'europe-west4')
})

test('14J-D15 Gemini Vertex preserves signed reasoning and tool-call metadata for replay', async () => {
  const fake = await fakeGcloud()
  const requests = []
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), body: JSON.parse(options.body) })
    if (requests.length === 1) return sse([{
      candidates: [{
        content: { role: 'model', parts: [
          { text: 'I should check this.', thought: true, thoughtSignature: 'reasoning-signature' },
          { functionCall: { id: 'vertex-call-1', name: 'lookup', args: { query: 'weather' } }, thoughtSignature: 'tool-signature' },
        ] },
        finishReason: 'STOP',
      }],
    }])
    return sse([{ candidates: [{ content: { role: 'model', parts: [{ text: 'Done.' }] }, finishReason: 'STOP' }] }])
  }
  try {
    const provider = createProvider({
      descriptorId: 'google-vertex-gemini', adapterId: 'gemini', protocol: 'gemini-native', authMethod: 'cloud-identity',
      baseUrl: 'https://aiplatform.googleapis.com', model: 'gemini-3.5-flash', vertexProject: 'vertex-project', vertexLocation: 'global',
    })
    const received = []
    for await (const event of provider.stream([{ role: 'user', content: 'Check weather' }], toolSchemas(), new AbortController().signal)) received.push(event)
    const reasoning = received.find(event => event.type === 'reasoning')
    const toolCall = received.find(event => event.type === 'tool_call')
    assert.equal(reasoning.signature, 'reasoning-signature')
    assert.equal(reasoning.blockIndex, 0)
    assert.deepEqual(toolCall.providerMetadata, { vertex: { thoughtSignature: 'tool-signature' } })
    assert.equal(toolCall.call.id, 'vertex-call-1')

    const replay = [
      { role: 'user', content: 'Check weather' },
      {
        role: 'assistant', content: null,
        reasoningParts: [{ text: 'I should check this.', signature: 'reasoning-signature' }],
        tool_calls: [{
          id: 'vertex-call-1', type: 'function', function: { name: 'lookup', arguments: '{"query":"weather"}' },
          providerMetadata: { vertex: { thoughtSignature: 'tool-signature' } },
        }],
      },
      { role: 'tool', tool_call_id: 'vertex-call-1', name: 'lookup', content: 'sunny' },
    ]
    for await (const _event of provider.stream(replay, [], new AbortController().signal)) { /* consume replay */ }
    const modelParts = requests[1].body.contents[1].parts
    assert.deepEqual(modelParts, [
      { text: 'I should check this.', thought: true, thoughtSignature: 'reasoning-signature' },
      { functionCall: { id: 'vertex-call-1', name: 'lookup', args: { query: 'weather' } }, thoughtSignature: 'tool-signature' },
    ])
    assert.deepEqual(requests[1].body.contents[2].parts[0].functionResponse, {
      id: 'vertex-call-1', name: 'lookup', response: { output: 'sunny' },
    })
  } finally { global.fetch = originalFetch; fake.restore(); await rm(fake.root, { recursive: true, force: true }) }
})


test('14J-D15 daemon profile API accepts Vertex project/location metadata without exposing ADC tokens', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d15-api-'))
  const home = path.join(root, 'home')
  const cwd = path.join(root, 'workspace')
  await mkdir(home, { recursive: true })
  await mkdir(path.join(cwd, '.termagent'), { recursive: true })
  await writeFile(path.join(cwd, '.termagent', 'config.json'), JSON.stringify({ approvals: 'auto' }))
  const keys = ['HOME', 'TERMAGENT_BASE_URL', 'TERMAGENT_API_KEY', 'TERMAGENT_MODEL', 'TERMAGENT_APPROVALS']
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]))
  const fake = await fakeGcloud()
  let runtime
  let server
  try {
    process.env.HOME = home
    process.env.TERMAGENT_BASE_URL = 'http://127.0.0.1:9'
    process.env.TERMAGENT_API_KEY = 'd15-runtime-test-key'
    process.env.TERMAGENT_MODEL = 'd15-runtime-model'
    process.env.TERMAGENT_APPROVALS = 'auto'
    const { createRuntime } = await import('../dist/server/runtime.js')
    const { startServer } = await import('../dist/server/http.js')
    runtime = await createRuntime(cwd)
    server = await startServer(runtime, { host: '127.0.0.1', port: 0, token: 'd15-vertex-api-test-token' })
    const base = `http://127.0.0.1:${server.address().port}`
    const auth = { authorization: 'Bearer d15-vertex-api-test-token' }
    const response = await apiRequest(base, 'POST', '/api/v1/providers/profiles', {
      name: 'vertex-api', provider: 'google', model: 'gemini-2.5-flash',
      descriptorId: 'google-vertex-gemini', adapterId: 'gemini',
      baseUrl: 'https://aiplatform.googleapis.com', authMethod: 'cloud-identity',
      vertexProject: 'd15-google-project', vertexLocation: 'us-central1',
    }, auth)
    assert.equal(response.status, 200, response.body)
    const saved = JSON.parse(response.body)
    const profile = saved.profiles.find(item => item.name === 'vertex-api')
    assert.equal(profile.vertexProject, 'd15-google-project')
    assert.equal(profile.vertexLocation, 'us-central1')
    assert.equal(profile.authMethod, 'cloud-identity')
    assert.equal(JSON.stringify(saved).includes('ya29.test-google-access-token'), false)

    const listed = await apiRequest(base, 'GET', '/api/v1/providers/profiles', null, auth)
    assert.equal(listed.status, 200, listed.body)
    const listedProfile = JSON.parse(listed.body).profiles.find(item => item.name === 'vertex-api')
    assert.equal(listedProfile.vertexProject, 'd15-google-project')
    assert.equal(listedProfile.vertexLocation, 'us-central1')

    const stored = await readFile(path.join(cwd, '.termagent', 'config.json'), 'utf8')
    assert.equal(stored.includes('ya29.test-google-access-token'), false)
    assert.equal(stored.includes('d15-google-project'), true)

    const invalid = await apiRequest(base, 'POST', '/api/v1/providers/profiles', {
      name: 'vertex-invalid', provider: 'google', model: 'gemini-2.5-flash',
      descriptorId: 'google-vertex-gemini', adapterId: 'gemini',
      baseUrl: 'https://aiplatform.googleapis.com', authMethod: 'cloud-identity',
      vertexProject: 'not_valid', vertexLocation: 'us-central1',
    }, auth)
    assert.equal(invalid.status, 400)
  } finally {
    if (server) await new Promise(resolve => server.close(resolve))
    if (runtime) await runtime.close()
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    fake.restore()
    await rm(fake.root, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
  }
})
