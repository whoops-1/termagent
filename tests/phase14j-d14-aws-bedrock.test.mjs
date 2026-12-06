import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import {
  buildBedrockConverseRequest,
  decodeBedrockEventFrame,
  signBedrockRequest,
  validateBedrockBaseUrl,
  bedrockRegionFromBaseUrl,
  AmazonBedrockProvider,
  supportsBedrockPromptCaching,
} from '../dist/providers/bedrock.js'
import { ProviderStreamError } from '../dist/providers/errors.js'
import { isRetryableError } from '../dist/util/retry.js'
import { readAwsCliCredentials, listAwsCliProfiles } from '../dist/providers/aws-bedrock-identity.js'
import { normalizeChatMediaAttachments } from '../dist/session/media.js'
import { connectProviderProfile } from '../dist/cli/provider-connect.js'
import { createProvider, getProviderDescriptor, listProviderDescriptorCatalog } from '../dist/providers/registry.js'
import { saveProviderProfile, setActiveProviderProfile, listProviderProfiles } from '../dist/providers/manager.js'

const originalFetch = global.fetch
const originalPath = process.env.PATH
const originalHome = process.env.HOME
const originalProfile = process.env.AWS_PROFILE
const originalBearer = process.env.AWS_BEARER_TOKEN_BEDROCK

function crc32(data) {
  let crc = 0xffffffff
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}
function u16(value) { return Uint8Array.of(value >>> 8, value & 255) }
function u32(value) { return Uint8Array.of(value >>> 24, value >>> 16 & 255, value >>> 8 & 255, value & 255) }
function eventHeader(name, value) {
  const nameBytes = Buffer.from(name)
  const valueBytes = Buffer.from(value)
  return Buffer.concat([Buffer.from([nameBytes.length]), nameBytes, Buffer.from([7]), u16(valueBytes.length), valueBytes])
}
function eventFrame(event, payload) {
  const headers = Buffer.concat([
    eventHeader(':message-type', 'event'),
    eventHeader(':event-type', event),
    eventHeader(':content-type', 'application/json'),
  ])
  const body = Buffer.from(JSON.stringify(payload))
  const total = 12 + headers.length + body.length + 4
  const prelude = Buffer.concat([u32(total), u32(headers.length)])
  return Buffer.concat([prelude, u32(crc32(prelude)), headers, body, u32(crc32(Buffer.concat([prelude, u32(crc32(prelude)), headers, body])))])
}
function responseForEvents(events, split = false) {
  const frames = events.map(([type, value]) => eventFrame(type, value))
  const bytes = Buffer.concat(frames)
  const chunks = split ? Array.from({ length: bytes.length }, (_, i) => bytes.subarray(i, i + 1)) : [bytes]
  const body = new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close() } })
  return new Response(body, { status: 200, headers: { 'content-type': 'application/vnd.amazon.eventstream' } })
}
function errorEventFrame(code, message) {
  const headers = Buffer.concat([
    eventHeader(':message-type', 'error'),
    eventHeader(':error-code', code),
    eventHeader(':error-message', message),
  ])
  const payload = Buffer.from('{}')
  const total = 12 + headers.length + payload.length + 4
  const prelude = Buffer.concat([u32(total), u32(headers.length)])
  const withPreludeCrc = Buffer.concat([prelude, u32(crc32(prelude))])
  const withoutMessageCrc = Buffer.concat([withPreludeCrc, headers, payload])
  return Buffer.concat([withoutMessageCrc, u32(crc32(withoutMessageCrc))])
}
function responseForFrames(frames) {
  const bytes = Buffer.concat(frames)
  const body = new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } })
  return new Response(body, { status: 200, headers: { 'content-type': 'application/vnd.amazon.eventstream' } })
}
async function fakeAwsCli(body = JSON.stringify({ Version: 1, AccessKeyId: 'ASIA_TEST', SecretAccessKey: 'test-secret-key', SessionToken: 'test-session-token', Expiration: new Date(Date.now() + 3600_000).toISOString() })) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d14-aws-'))
  const executable = path.join(root, 'aws')
  const argsPath = path.join(root, 'args.txt')
  const profilePath = path.join(root, 'profile.txt')
  const script = `#!/bin/sh\nprintf '%s\\n' "$@" > "$AWS_TEST_ARGS"\nprintf '%s' "${body.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('$', '\\$').replaceAll('`', '\\`')}"\nprintf '%s' "${body.includes('SecretAccessKey') ? 'ok' : ''}" >/dev/null\nprintf '%s' "${'$'}AWS_PROFILE" > "${'$'}AWS_TEST_PROFILE"\n`
  await writeFile(executable, script, { mode: 0o700 })
  await chmod(executable, 0o700)
  process.env.PATH = `${root}${path.delimiter}${originalPath || ''}`
  process.env.AWS_TEST_ARGS = argsPath
  process.env.AWS_TEST_PROFILE = profilePath
  return {
    root, argsPath, profilePath,
    restore() {
      process.env.PATH = originalPath
      if (originalProfile === undefined) delete process.env.AWS_PROFILE; else process.env.AWS_PROFILE = originalProfile
      delete process.env.AWS_TEST_ARGS
      delete process.env.AWS_TEST_PROFILE
    },
  }
}
function toolSchemas() {
  return [{ type: 'function', function: { name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } }]
}

 test('14J-D14 registers Amazon Bedrock as a dedicated Converse protocol and AWS CLI identity strategy', () => {
  const descriptor = getProviderDescriptor('amazon-bedrock')
  assert.equal(descriptor.adapterId, 'amazon-bedrock')
  assert.equal(descriptor.protocol, 'bedrock-converse')
  assert.deepEqual(descriptor.authMethods, ['api-key', 'environment', 'cloud-identity'])
  assert.deepEqual(descriptor.cloudIdentity, { strategy: 'aws-cli', label: 'AWS IAM Identity Center / IAM via AWS CLI' })
  const summary = listProviderDescriptorCatalog().find(item => item.id === 'amazon-bedrock')
  assert.deepEqual(summary.cloudIdentity, { strategy: 'aws-cli', label: 'AWS IAM Identity Center / IAM via AWS CLI' })
})

test('14J-D14 endpoint validation accepts regional Runtime and VPC endpoints but rejects arbitrary hosts', () => {
  assert.equal(validateBedrockBaseUrl('https://bedrock-runtime.us-west-2.amazonaws.com/'), 'https://bedrock-runtime.us-west-2.amazonaws.com')
  assert.equal(bedrockRegionFromBaseUrl('https://bedrock-runtime-fips.eu-west-1.amazonaws.com'), 'eu-west-1')
  assert.equal(bedrockRegionFromBaseUrl('https://vpce-abc123.bedrock-runtime.ap-south-1.vpce.amazonaws.com'), 'ap-south-1')
  assert.throws(() => validateBedrockBaseUrl('https://example.com'), /official regional Bedrock Runtime endpoint/)
  assert.throws(() => validateBedrockBaseUrl('http://bedrock-runtime.us-east-1.amazonaws.com'), /official regional Bedrock Runtime endpoint/)
  assert.throws(() => validateBedrockBaseUrl('https://user:pass@bedrock-runtime.us-east-1.amazonaws.com'), /official regional Bedrock Runtime endpoint/)
})

test('14J-D14 request lowering maps system, chat, tool calls and tool results to Converse blocks', () => {
  const body = buildBedrockConverseRequest({ model: 'anthropic.claude-test', maxTokens: 600, temperature: 0.2, baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com' }, [
    { role: 'system', content: 'system rule' },
    { role: 'user', content: 'inspect this' },
    { role: 'assistant', content: 'working', tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'read_file', arguments: '{"path":"README.md"}' } }] },
    { role: 'tool', tool_call_id: 'call-1', content: 'file contents' },
    { role: 'assistant', content: 'finished' },
  ], toolSchemas())
  assert.deepEqual(body.system, [{ text: 'system rule' }])
  assert.equal(body.messages.length, 4)
  assert.equal(body.messages[0].content[0].text, 'inspect this')
  assert.deepEqual(body.messages[1].content[1].toolUse.input, { path: 'README.md' })
  assert.deepEqual(body.messages[2].content[0].toolResult, { toolUseId: 'call-1', content: [{ text: 'file contents' }] })
  assert.equal(body.inferenceConfig.maxTokens, 600)
  assert.equal(body.inferenceConfig.temperature, 0.2)
  assert.equal(body.toolConfig.tools[0].toolSpec.name, 'read_file')
})

test('14J-D14 SigV4 signing includes the regional scope and session token without leaking the secret', () => {
  const credentials = { accessKeyId: 'ASIA_TEST', secretAccessKey: 'do-not-return-this', sessionToken: 'temporary-session-token' }
  const signed = signBedrockRequest({
    url: 'https://bedrock-runtime.us-east-1.amazonaws.com/model/test/converse-stream',
    body: '{"messages":[]}', credentials, now: new Date('2026-11-21T10:20:30.000Z'),
  })
  assert.match(signed.Authorization, /^AWS4-HMAC-SHA256 Credential=ASIA_TEST\/20261121\/us-east-1\/bedrock\/aws4_request, SignedHeaders=/)
  assert.match(signed.Authorization, /Signature=[a-f0-9]{64}$/)
  assert.equal(signed['x-amz-date'], '20261121T102030Z')
  assert.equal(signed['x-amz-security-token'], 'temporary-session-token')
  assert.equal(Object.values(signed).some(value => value.includes('do-not-return-this')), false)
  const changed = signBedrockRequest({ url: 'https://bedrock-runtime.us-east-1.amazonaws.com/model/test/converse-stream', body: '{"messages":[1]}', credentials, now: new Date('2026-11-21T10:20:30.000Z') })
  assert.notEqual(changed.Authorization, signed.Authorization)
})

test('14J-D14 EventStream decoder validates prelude and message CRCs', () => {
  const valid = eventFrame('messageStop', { stopReason: 'end_turn' })
  const frame = decodeBedrockEventFrame(valid)
  assert.equal(frame.headers[':event-type'], 'messageStop')
  assert.deepEqual(JSON.parse(Buffer.from(frame.payload).toString('utf8')), { stopReason: 'end_turn' })
  const corrupted = valid.slice()
  corrupted[corrupted.length - 6] ^= 0xff
  assert.throws(() => decodeBedrockEventFrame(corrupted), /CRC validation failed/)
})

test('14J-D14 AWS CLI resolver invokes fixed argv and returns credentials only in memory', async () => {
  const fake = await fakeAwsCli()
  try {
    const credentials = await readAwsCliCredentials(2000, undefined, 'dev-profile')
    assert.deepEqual(credentials, { accessKeyId: 'ASIA_TEST', secretAccessKey: 'test-secret-key', sessionToken: 'test-session-token' })
    assert.deepEqual((await readFile(fake.argsPath, 'utf8')).trim().split('\n'), ['configure', 'export-credentials', '--format', 'process'])
    assert.equal(await readFile(fake.profilePath, 'utf8'), 'dev-profile')
  } finally { fake.restore(); await rm(fake.root, { recursive: true, force: true }) }
})

test('14J-D14 AWS CLI resolver rejects malformed and implausibly expired credential responses', async () => {
  const fake = await fakeAwsCli('{bad-json}')
  try { await assert.rejects(readAwsCliCredentials(2000), /invalid credential response/) }
  finally { fake.restore(); await rm(fake.root, { recursive: true, force: true }) }
  const expired = await fakeAwsCli(JSON.stringify({ Version: 1, AccessKeyId: 'ASIA_TEST', SecretAccessKey: 'secret', Expiration: new Date(Date.now() - 60_000).toISOString() }))
  try { await assert.rejects(readAwsCliCredentials(2000), /expired or implausible/) }
  finally { expired.restore(); await rm(expired.root, { recursive: true, force: true }) }
})

test('14J-D14 bearer API-key mode uses Bedrock bearer auth and ConverseStream routing', async () => {
  const requests = []
  global.fetch = async (url, options) => { requests.push({ url: String(url), headers: options.headers, body: JSON.parse(options.body) }); return responseForEvents([['contentBlockDelta', { contentBlockIndex: 0, delta: { text: 'hello' } }], ['messageStop', { stopReason: 'end_turn' }], ['metadata', { usage: { inputTokens: 10, outputTokens: 3, totalTokens: 13 } }]], true) }
  try {
    const adapter = createProvider({ descriptorId: 'amazon-bedrock', adapterId: 'amazon-bedrock', authMethod: 'api-key', apiKey: 'bedrock-api-key', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', model: 'anthropic.claude-test' })
    const events = []
    for await (const event of adapter.stream([{ role: 'user', content: 'hi' }], [], new AbortController().signal)) events.push(event)
    assert.equal(requests[0].url, 'https://bedrock-runtime.us-east-1.amazonaws.com/model/anthropic.claude-test/converse-stream')
    assert.equal(requests[0].headers.authorization, 'Bearer bedrock-api-key')
    assert.equal(requests[0].headers['x-amz-date'], undefined)
    assert.equal(requests[0].body.messages[0].content[0].text, 'hi')
    assert.deepEqual(events, [
      { type: 'text', delta: 'hello' },
      { type: 'usage', usage: { inputTokens: 10, outputTokens: 3, totalTokens: 13, cacheTokensExcludedFromInput: true } },
      { type: 'done', finishReason: 'end_turn' },
    ])
  } finally { global.fetch = originalFetch }
})

test('14J-D14 environment auth uses the configured AWS Bedrock bearer-token variable', async () => {
  const requests = []
  process.env.AWS_BEARER_TOKEN_BEDROCK = 'environment-bedrock-token'
  global.fetch = async (url, options) => { requests.push({ url: String(url), headers: options.headers }); return responseForEvents([['messageStop', { stopReason: 'end_turn' }]]) }
  try {
    const adapter = createProvider({ descriptorId: 'amazon-bedrock', adapterId: 'amazon-bedrock', authMethod: 'environment', apiKeyEnv: 'AWS_BEARER_TOKEN_BEDROCK', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', model: 'anthropic.claude-test' })
    for await (const _ of adapter.stream([{ role: 'user', content: 'hi' }], [], new AbortController().signal)) { }
    assert.equal(requests[0].headers.authorization, 'Bearer environment-bedrock-token')
    assert.equal(requests[0].headers['x-amz-date'], undefined)
  } finally {
    global.fetch = originalFetch
    if (originalBearer === undefined) delete process.env.AWS_BEARER_TOKEN_BEDROCK; else process.env.AWS_BEARER_TOKEN_BEDROCK = originalBearer
  }
})

test('14J-D14 AWS cloud identity signs requests with the AWS CLI chain and ignores ambient bearer tokens', async () => {
  const fake = await fakeAwsCli()
  const requests = []
  process.env.AWS_BEARER_TOKEN_BEDROCK = 'must-not-be-used'
  global.fetch = async (url, options) => { requests.push({ url: String(url), headers: options.headers }); return responseForEvents([['messageStop', { stopReason: 'end_turn' }]]) }
  try {
    const adapter = createProvider({ descriptorId: 'amazon-bedrock', adapterId: 'amazon-bedrock', authMethod: 'cloud-identity', baseUrl: 'https://bedrock-runtime.ap-south-1.amazonaws.com', model: 'anthropic.claude-test' })
    for await (const _ of adapter.stream([{ role: 'user', content: 'hi' }], [], new AbortController().signal)) { }
    assert.match(requests[0].headers.Authorization, /^AWS4-HMAC-SHA256 Credential=ASIA_TEST\/.*\/ap-south-1\/bedrock\/aws4_request/)
    assert.equal(requests[0].headers.authorization, undefined)
    assert.equal(requests[0].headers['x-amz-security-token'], 'test-session-token')
    assert.notEqual(requests[0].headers.Authorization, 'Bearer must-not-be-used')
    assert.equal((await readFile(fake.argsPath, 'utf8')).trim(), 'configure\nexport-credentials\n--format\nprocess')
  } finally {
    global.fetch = originalFetch
    fake.restore()
    if (originalBearer === undefined) delete process.env.AWS_BEARER_TOKEN_BEDROCK; else process.env.AWS_BEARER_TOKEN_BEDROCK = originalBearer
    await rm(fake.root, { recursive: true, force: true })
  }
})

test('14J-D14 cloud identity rejects mixed API-key material and does not fall back to bearer credentials', () => {
  assert.throws(() => createProvider({ descriptorId: 'amazon-bedrock', adapterId: 'amazon-bedrock', authMethod: 'cloud-identity', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', model: 'model', apiKey: 'not-allowed' }), /cannot also carry API-key/)
})

test('14J-D14 profile save validates AWS identity and persists no secret or temporary credential fields', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d14-profile-'))
  const home = path.join(root, 'home')
  const cwd = path.join(root, 'workspace')
  await import('node:fs/promises').then(fs => fs.mkdir(home, { recursive: true }))
  await import('node:fs/promises').then(fs => fs.mkdir(cwd, { recursive: true }))
  const fake = await fakeAwsCli()
  process.env.HOME = home
  try {
    const saved = await saveProviderProfile(cwd, { name: 'bedrock-work', provider: 'amazon-bedrock', descriptorId: 'amazon-bedrock', adapterId: 'amazon-bedrock', model: 'anthropic.claude-test', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', authMethod: 'cloud-identity', awsProfile: 'dev-profile' })
    assert.equal(saved.profile.authMethod, 'cloud-identity')
    assert.equal(saved.profile.awsProfile, 'dev-profile')
    assert.equal(await readFile(fake.profilePath, 'utf8'), 'dev-profile')
    assert.equal(saved.profile.credentialRef, undefined)
    assert.equal(saved.profile.apiKey, undefined)
    assert.equal(saved.profile.apiKeyEnv, undefined)
    const stored = await readFile(saved.path, 'utf8')
    for (const forbidden of ['ASIA_TEST', 'test-secret-key', 'test-session-token', 'SecretAccessKey', 'SessionToken']) assert.equal(stored.includes(forbidden), false)
    const snapshot = await listProviderProfiles(cwd, JSON.parse(stored))
    assert.equal(snapshot.profiles[0].apiKeyConfigured, true)
    await setActiveProviderProfile(cwd, 'bedrock-work')
  } finally {
    fake.restore()
    process.env.HOME = originalHome
    await rm(root, { recursive: true, force: true })
    await rm(fake.root, { recursive: true, force: true })
  }
})

test('14J-D14 rejects Bedrock cloud identity endpoints and environment credentials on cloud-identity profiles', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d14-reject-'))
  const base = { name: 'bedrock-invalid', provider: 'amazon-bedrock', descriptorId: 'amazon-bedrock', adapterId: 'amazon-bedrock', model: 'model', authMethod: 'cloud-identity' }
  try {
    await assert.rejects(saveProviderProfile(root, { ...base, baseUrl: 'https://example.com' }), /official regional Bedrock Runtime endpoint/)
    await assert.rejects(saveProviderProfile(root, { ...base, baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', apiKeyEnv: 'AWS_BEARER_TOKEN_BEDROCK' }), /cannot include an API key or environment-variable credential/)
  } finally { await rm(root, { recursive: true, force: true }) }
})


test('14J-D14 ConverseStream emits reasoning and complete tool calls from incremental tool-input deltas', async () => {
  const requests = []
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), body: JSON.parse(options.body) })
    return responseForEvents([
      ['contentBlockDelta', { contentBlockIndex: 0, delta: { reasoningContent: { reasoningText: { text: 'reasoning chunk', signature: 'signed-reasoning-block' } } } }],
      ['contentBlockStart', { contentBlockIndex: 1, start: { toolUse: { toolUseId: 'tool-123', name: 'read_file' } } }],
      ['contentBlockDelta', { contentBlockIndex: 1, delta: { toolUse: { input: '{"path":' } } }],
      ['contentBlockDelta', { contentBlockIndex: 1, delta: { toolUse: { input: '"src/index.ts"}' } } }],
      ['contentBlockStop', { contentBlockIndex: 1 }],
      ['messageStop', { stopReason: 'tool_use' }],
      ['metadata', { usage: { inputTokens: 40, outputTokens: 8, totalTokens: 48, cacheReadInputTokens: 5 } }],
    ])
  }
  try {
    const adapter = createProvider({ descriptorId: 'amazon-bedrock', adapterId: 'amazon-bedrock', authMethod: 'api-key', apiKey: 'key', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', model: 'anthropic.claude-test' })
    const events = []
    for await (const event of adapter.stream([{ role: 'user', content: 'read it' }], toolSchemas(), new AbortController().signal)) events.push(event)
    assert.deepEqual(events, [
      { type: 'reasoning', delta: 'reasoning chunk', blockIndex: 0, signature: 'signed-reasoning-block' },
      { type: 'tool_call', call: { id: 'tool-123', type: 'function', function: { name: 'read_file', arguments: '{"path":"src/index.ts"}' } } },
      { type: 'usage', usage: { inputTokens: 40, outputTokens: 8, totalTokens: 48, cacheTokensExcludedFromInput: true, cacheReadTokens: 5 } },
      { type: 'done', finishReason: 'tool_use' },
    ])
    assert.equal(requests[0].body.toolConfig.tools[0].toolSpec.inputSchema.json.required[0], 'path')
  } finally { global.fetch = originalFetch }
})

test('14J-D14 ConverseStream surfaces AWS error-code headers instead of silently dropping error frames', async () => {
  global.fetch = async () => responseForFrames([errorEventFrame('ThrottlingException', 'slow down')])
  try {
    const adapter = createProvider({ descriptorId: 'amazon-bedrock', adapterId: 'amazon-bedrock', authMethod: 'api-key', apiKey: 'key', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', model: 'model' })
    await assert.rejects(async () => { for await (const _ of adapter.stream([{ role: 'user', content: 'hi' }], [], new AbortController().signal)) { } }, error => {
      assert.ok(error instanceof ProviderStreamError)
      assert.equal(error.providerCode, 'ThrottlingException')
      assert.match(error.message, /ThrottlingException.*slow down/)
      assert.equal(isRetryableError(error), true)
      return true
    })
  } finally { global.fetch = originalFetch }
})

test('14J-D14 rejects a truncated ConverseStream that closes without the terminal messageStop event', async () => {
  global.fetch = async () => responseForEvents([['contentBlockDelta', { contentBlockIndex: 0, delta: { text: 'partial answer' } }]])
  try {
    const adapter = createProvider({ descriptorId: 'amazon-bedrock', adapterId: 'amazon-bedrock', authMethod: 'api-key', apiKey: 'key', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', model: 'model' })
    const events = []
    await assert.rejects(async () => { for await (const event of adapter.stream([{ role: 'user', content: 'hi' }], [], new AbortController().signal)) events.push(event) }, /ended without a messageStop event/)
    assert.deepEqual(events, [{ type: 'text', delta: 'partial answer' }])
    assert.equal(events.some(event => event.type === 'done'), false)
  } finally { global.fetch = originalFetch }
})


test('14J-D14 completion lowers validated image and document attachments into Converse-native blocks', () => {
  const media = normalizeChatMediaAttachments({
    images: [{ mediaType: 'image/png', data: Buffer.from('image-bytes').toString('base64'), filename: '../diagram.png' }],
    documents: [
      { mediaType: 'application/pdf', data: Buffer.from('pdf-one').toString('base64'), filename: 'notes.pdf' },
      { mediaType: 'text/csv', data: Buffer.from('csv-two').toString('base64'), filename: 'notes.csv' },
    ],
  })
  assert.equal(media.images[0].filename, '__diagram.png')
  const body = buildBedrockConverseRequest({ model: 'anthropic.claude-sonnet-4-6', maxTokens: 128, baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com' }, [
    { role: 'user', content: 'Review these attachments', ...media },
  ], [])
  const blocks = body.messages[0].content
  assert.deepEqual(blocks[1], { image: { format: 'png', source: { bytes: media.images[0].data } } })
  const docs = blocks.filter(block => block.document)
  assert.equal(docs.length, 2)
  assert.deepEqual(docs.map(block => block.document.format), ['pdf', 'csv'])
  assert.deepEqual(docs.map(block => block.document.name), ['notes', 'notes 2'])
  assert.equal(docs[0].document.source.bytes, media.documents[0].data)
  const documentOnly = buildBedrockConverseRequest({ model: 'anthropic.claude-sonnet-4-6', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com' }, [
    { role: 'user', content: '', documents: [{ mediaType: 'application/pdf', filename: 'manual.pdf', data: media.documents[0].data }] },
  ], [])
  assert.equal(documentOnly.messages[0].content.some(block => typeof block.text === 'string'), true)
  assert.throws(() => normalizeChatMediaAttachments({ images: [{ mediaType: 'image/svg+xml', data: 'aGVsbG8=' }] }), /unsupported media type/)
  assert.throws(() => normalizeChatMediaAttachments({ images: [{ mediaType: 'image/png', data: 'not-base64' }] }), /valid base64/)
  const tinyImage = { mediaType: 'image/png', data: Buffer.from('i').toString('base64') }
  assert.throws(() => normalizeChatMediaAttachments({ images: Array.from({ length: 21 }, () => tinyImage) }), /at most 20 images/)
  assert.throws(() => normalizeChatMediaAttachments({ documents: Array.from({ length: 6 }, (_, index) => ({ mediaType: 'text/plain', filename: `doc-${index}.txt`, data: Buffer.from('x').toString('base64') })) }), /at most five documents/)
  const oversizedPng = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(oversizedPng)
  oversizedPng.writeUInt32BE(8_001, 16)
  oversizedPng.writeUInt32BE(10, 20)
  assert.throws(() => normalizeChatMediaAttachments({ images: [{ mediaType: 'image/png', data: oversizedPng.toString('base64') }] }), /8,000 pixels/)
})

test('14J-D14 completion preserves multiple signed and redacted reasoning blocks for Bedrock history replay', () => {
  const body = buildBedrockConverseRequest({ model: 'anthropic.claude-sonnet-4-6', maxTokens: 128, baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com' }, [
    { role: 'assistant', content: 'answer', reasoningParts: [
      { text: 'first thought', signature: 'sig-first' },
      { text: '', redactedData: 'cmVkYWN0ZWQ=' },
      { text: 'second thought', signature: 'sig-second' },
    ] },
    { role: 'user', content: 'continue' },
  ], [])
  assert.deepEqual(body.messages[0].content.filter(block => block.reasoningContent), [
    { reasoningContent: { reasoningText: { text: 'first thought', signature: 'sig-first' } } },
    { reasoningContent: { redactedContent: 'cmVkYWN0ZWQ=' } },
    { reasoningContent: { reasoningText: { text: 'second thought', signature: 'sig-second' } } },
  ])
})

test('14J-D14 completion applies Bedrock caching only to supported models and valid content locations', () => {
  assert.equal(supportsBedrockPromptCaching('us.anthropic.claude-sonnet-4-6'), true)
  assert.equal(supportsBedrockPromptCaching('anthropic.claude-fable-5-2'), true)
  assert.equal(supportsBedrockPromptCaching('anthropic.claude-mythos-5-2'), true)
  assert.equal(supportsBedrockPromptCaching('anthropic.claude-sonnet-5-2'), false)
  assert.equal(supportsBedrockPromptCaching('amazon.nova-2-lite-v1:0'), true)

  const nova = buildBedrockConverseRequest({ model: 'amazon.nova-2-lite-v1:0', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', extra: { promptCache: { enabled: true, ttl: '1h' } } }, [
    { role: 'system', content: 'instructions' }, { role: 'user', content: 'question' },
  ], toolSchemas())
  assert.equal(nova.toolConfig.tools.some(block => block.cachePoint), false)
  assert.equal(nova.system.some(block => block.cachePoint?.ttl === '1h'), false)
  assert.equal(nova.system.some(block => block.cachePoint?.type === 'default'), true)

  const unsupported = buildBedrockConverseRequest({ model: 'anthropic.claude-sonnet-5-2', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', extra: { promptCache: true } }, [
    { role: 'system', content: 'instructions' },
  ], toolSchemas())
  assert.equal(unsupported.system.some(block => block.cachePoint), false)
  assert.equal(unsupported.toolConfig.tools.some(block => block.cachePoint), false)

  const mixed = buildBedrockConverseRequest({ model: 'anthropic.claude-sonnet-4-6', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com' }, [
    { role: 'tool', tool_call_id: 't', content: 'tool result', cache: { type: 'ephemeral', ttl: '5m' } },
    { role: 'user', content: 'question', cache: { type: 'ephemeral', ttl: '1h' } },
  ], [])
  const mixedCachePoints = mixed.messages.flatMap(message => message.content.filter(block => block.cachePoint))
  assert.equal(mixedCachePoints.length, 2)
  assert.equal(mixedCachePoints.every(block => block.cachePoint.ttl === undefined), true)

  const ordered = buildBedrockConverseRequest({ model: 'anthropic.claude-sonnet-4-6', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com' }, [
    { role: 'tool', tool_call_id: 't', content: 'tool result', cache: { type: 'ephemeral', ttl: '1h' } },
    { role: 'user', content: 'question', cache: { type: 'ephemeral', ttl: '5m' } },
  ], [])
  const orderedCachePoints = ordered.messages.flatMap(message => message.content.filter(block => block.cachePoint))
  assert.deepEqual(orderedCachePoints.map(block => block.cachePoint.ttl), ['1h', undefined])

  const serializedOrder = buildBedrockConverseRequest({ model: 'anthropic.claude-sonnet-4-6', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com' }, [
    { role: 'user', content: 'first in canonical array', cache: { type: 'ephemeral', ttl: '5m' } },
    { role: 'system', content: 'serialized before messages', cache: { type: 'ephemeral', ttl: '1h' } },
  ], [])
  assert.equal(serializedOrder.system[1].cachePoint.ttl, '1h')
  assert.equal(serializedOrder.messages[0].content[1].cachePoint.ttl, undefined)

  const assistantHistory = buildBedrockConverseRequest({ model: 'anthropic.claude-sonnet-4-6', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com' }, [
    { role: 'assistant', content: 'Final answer', reasoningParts: [{ text: 'Internal reasoning', signature: 'signed' }] },
  ], [])
  assert.equal('reasoningContent' in assistantHistory.messages[0].content[0], true)
  assert.deepEqual(assistantHistory.messages[0].content[1], { text: 'Final answer' })
})

test('14J-D14 completion calls native CountTokens with a signed Converse payload', async () => {
  const requests = []
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), method: options.method, body: JSON.parse(options.body), headers: options.headers })
    return new Response(JSON.stringify({ inputTokens: 321 }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const provider = new AmazonBedrockProvider({
      descriptorId: 'amazon-bedrock', adapterId: 'amazon-bedrock', authMethod: 'cloud-identity',
      baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', model: 'anthropic.claude-sonnet-4-6',
      resolveAwsCredentials: async () => ({ accessKeyId: 'ASIA_TEST', secretAccessKey: 'test-secret', sessionToken: 'session-token' }),
    })
    const result = await provider.countTokens([{ role: 'system', content: 'rules' }, { role: 'user', content: 'hello' }], toolSchemas(), new AbortController().signal)
    assert.deepEqual(result, { inputTokens: 321, source: 'amazon-bedrock-count-tokens' })
    assert.equal(requests.length, 1)
    assert.equal(requests[0].method, 'POST')
    assert.equal(requests[0].url, 'https://bedrock-runtime.us-east-1.amazonaws.com/model/anthropic.claude-sonnet-4-6/count-tokens')
    assert.equal(requests[0].body.input.converse.messages[0].content[0].text, 'hello')
    assert.equal(requests[0].body.input.converse.system[0].text, 'rules')
    assert.equal(requests[0].body.input.converse.toolConfig.tools[0].toolSpec.name, 'read_file')
    assert.match(requests[0].headers.Authorization, /^AWS4-HMAC-SHA256 Credential=ASIA_TEST\/.*\/bedrock\/aws4_request/)
  } finally { global.fetch = originalFetch }
})

test('14J-D14 completion gracefully falls back when native CountTokens is not supported by the model/region', async () => {
  global.fetch = async () => new Response('not supported', { status: 404 })
  try {
    const provider = new AmazonBedrockProvider({
      descriptorId: 'amazon-bedrock', adapterId: 'amazon-bedrock', authMethod: 'cloud-identity',
      baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', model: 'model',
      resolveAwsCredentials: async () => ({ accessKeyId: 'ASIA_TEST', secretAccessKey: 'test-secret' }),
    })
    assert.equal(await provider.countTokens([{ role: 'user', content: 'hello' }], [], new AbortController().signal), undefined)
  } finally { global.fetch = originalFetch }
})

test('14J-D14 completion discovers foundation models and inspects application inference profiles through the control plane', async () => {
  const requests = []
  global.fetch = async (url, options) => {
    const parsed = new URL(String(url))
    requests.push({ url: parsed, method: options.method, headers: options.headers })
    let payload
    if (parsed.pathname === '/foundation-models') payload = { modelSummaries: [{
      modelId: 'anthropic.claude-sonnet-4-6', modelName: 'Claude Sonnet 4.6', providerName: 'Anthropic',
      inputModalities: ['TEXT', 'IMAGE'], outputModalities: ['TEXT'], toolUseSupported: true, responseStreamingSupported: true,
    }] }
    else if (parsed.pathname === '/inference-profiles' && parsed.searchParams.get('type') === 'SYSTEM_DEFINED') payload = { inferenceProfileSummaries: [{
      inferenceProfileId: 'us.anthropic.claude-sonnet-4-6', inferenceProfileName: 'US Claude Sonnet 4.6', status: 'ACTIVE',
      models: [{ modelArn: 'arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-sonnet-4-6' }],
    }] }
    else if (parsed.pathname === '/inference-profiles' && parsed.searchParams.get('type') === 'APPLICATION') payload = { inferenceProfileSummaries: [{ inferenceProfileId: 'app-profile-123', inferenceProfileName: 'Application profile' }] }
    else if (parsed.pathname === '/inference-profiles/app-profile-123') payload = {
      inferenceProfileId: 'app-profile-123', inferenceProfileName: 'Application profile details', inferenceProfileArn: 'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/app-profile-123',
      status: 'ACTIVE', description: 'TermAgent test profile',
      models: [{ modelArn: 'arn:aws:bedrock:us-east-1::foundation-model/anthropic.claude-sonnet-4-6' }],
    }
    else return new Response('not found', { status: 404 })
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const provider = new AmazonBedrockProvider({
      descriptorId: 'amazon-bedrock', adapterId: 'amazon-bedrock', authMethod: 'cloud-identity',
      baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', model: 'anthropic.claude-sonnet-4-6',
      resolveAwsCredentials: async () => ({ accessKeyId: 'ASIA_TEST', secretAccessKey: 'test-secret' }),
    })
    const models = await provider.listModels(new AbortController().signal)
    assert.deepEqual(models.map(model => model.id).sort(), ['anthropic.claude-sonnet-4-6', 'app-profile-123', 'us.anthropic.claude-sonnet-4-6'].sort())
    const foundation = models.find(model => model.id === 'anthropic.claude-sonnet-4-6')
    assert.equal(foundation.label, 'Claude Sonnet 4.6')
    assert.deepEqual(foundation.capabilities, { tools: true, streaming: true, vision: true, audio: false, video: false, reasoning: true })
    const application = models.find(model => model.id === 'app-profile-123')
    assert.equal(application.format, 'bedrock-application-inference-profile')
    assert.equal(application.status, 'ACTIVE')
    assert.equal(application.description, 'TermAgent test profile')
    assert.deepEqual(application.backingModelIds, ['anthropic.claude-sonnet-4-6'])
    assert.equal(requests.some(request => request.url.pathname === '/inference-profiles/app-profile-123'), true)
    assert.ok(requests.every(request => request.headers.Authorization.startsWith('AWS4-HMAC-SHA256 ')))
  } finally { global.fetch = originalFetch }
})

test('14J-D14 completion enumerates AWS profile names without resolving credentials or running profile helpers', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-aws-profiles-'))
  const executable = path.join(root, 'aws')
  const argsPath = path.join(root, 'args.txt')
  await writeFile(executable, `#!/bin/sh\nprintf '%s\\n' "$@" > "$AWS_PROFILE_TEST_ARGS"\nprintf 'default\\ndev-profile\\ndev-profile\\ninvalid[profile]\\n'\n`, { mode: 0o700 })
  await chmod(executable, 0o700)
  process.env.PATH = `${root}${path.delimiter}${originalPath || ''}`
  process.env.AWS_PROFILE_TEST_ARGS = argsPath
  try {
    assert.deepEqual(await listAwsCliProfiles(), ['default', 'dev-profile'])
    assert.equal((await readFile(argsPath, 'utf8')).trim(), 'configure\nlist-profiles')
  } finally {
    process.env.PATH = originalPath
    delete process.env.AWS_PROFILE_TEST_ARGS
    await rm(root, { recursive: true, force: true })
  }
})

test('14J-D14 completion lets the provider-connect flow choose a named AWS profile', async () => {
  const saved = []
  const profile = {
    name: 'bedrock-work', provider: 'amazon-bedrock', descriptorId: 'amazon-bedrock', adapterId: 'amazon-bedrock',
    model: 'anthropic.claude-sonnet-4-6', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', authMethod: 'api-key',
  }
  const result = await connectProviderProfile({
    client: {
      listAwsProfiles: async () => ({ profiles: ['dev-profile', 'prod-profile'] }),
      saveProviderProfile: async (draft, existingName) => { saved.push({ draft, existingName }); return {} },
    },
    profile,
    method: 'cloud-identity',
    io: {
      ask: async () => undefined,
      write: () => undefined,
      choose: async (message, items) => {
        assert.equal(message, 'Choose an AWS profile:')
        assert.deepEqual(items.map(item => item.value), ['default', 'dev-profile', 'prod-profile'])
        return 'dev-profile'
      },
    },
  })
  assert.equal(result.status, 'complete')
  assert.equal(saved.length, 1)
  assert.equal(saved[0].existingName, 'bedrock-work')
  assert.equal(saved[0].draft.authMethod, 'cloud-identity')
  assert.equal(saved[0].draft.awsProfile, 'dev-profile')
  assert.equal(saved[0].draft.apiKey, undefined)
})
