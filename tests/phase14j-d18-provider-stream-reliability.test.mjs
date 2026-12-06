import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'
import { withRetry, isRetryableError } from '../dist/util/retry.js'
import { ProviderStreamError } from '../dist/providers/errors.js'
import { OpenAICompatibleProvider } from '../dist/providers/openai-compatible.js'
import { AnthropicProvider } from '../dist/providers/anthropic.js'
import { GeminiProvider } from '../dist/providers/gemini.js'
import { Agent } from '../dist/agent/agent.js'
import { SessionStore } from '../dist/session/store.js'
import { ToolRegistry } from '../dist/tools/registry.js'
import { PermissionGate } from '../dist/tools/permissions.js'

const originalFetch = global.fetch
const signal = new AbortController().signal

function streamResponse(frames) {
  const body = frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('')
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

async function collectProviderError(provider) {
  for await (const _event of provider.stream([], [], signal)) {}
}

async function withAgent(provider, callback) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-d18-agent-'))
  const sessionRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-d18-session-'))
  try {
    const sessions = new SessionStore(sessionRoot)
    const session = await sessions.create(cwd, 'd18')
    const registry = new ToolRegistry(new PermissionGate('auto'))
    const agent = new Agent(provider, registry, sessions, 3, 6000, 1)
    return await callback({ agent, cwd, session })
  } finally {
    await fs.rm(cwd, { recursive: true, force: true })
    await fs.rm(sessionRoot, { recursive: true, force: true })
  }
}

test('14J-D18 retry classification follows nested Undici causes and recognizes provider transient codes', () => {
  assert.equal(isRetryableError(new TypeError('fetch failed', { cause: { code: 'UND_ERR_SOCKET' } })), true)
  for (const code of ['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'EPIPE', 'ECONNABORTED']) {
    assert.equal(isRetryableError(Object.assign(new Error('transport failed'), { code })), true, code)
  }
  assert.equal(isRetryableError(Object.assign(new Error('request rejected'), { status: 400 })), false)
  assert.equal(isRetryableError(Object.assign(new Error('account quota exhausted'), { status: 429 })), false)
  assert.equal(isRetryableError(new ProviderStreamError('Google Vertex', 'RESOURCE_EXHAUSTED', 'retry later')), true)
  assert.equal(isRetryableError(new ProviderStreamError('Anthropic', 'overloaded_error', 'overloaded')), true)
  assert.equal(isRetryableError(new ProviderStreamError('Anthropic', 'insufficient_quota', 'plan limit reached')), false)
  assert.equal(isRetryableError(new ProviderStreamError('Gemini', 'INVALID_ARGUMENT', 'bad request')), false)
})

test('14J-D18 retry classifier honors terminal safety and abort markers anywhere in a cause chain', () => {
  const nestedUnsafe = new Error('outer', { cause: Object.assign(new Error('partial output'), { safeToRetry: false }) })
  const nestedAbort = new Error('outer', { cause: Object.assign(new Error('cancelled'), { code: 'ABORT_ERR' }) })
  assert.equal(isRetryableError(nestedUnsafe), false)
  assert.equal(isRetryableError(nestedAbort), false)
})

test('14J-D18 Agent suppresses retry after text has been delivered to its caller', async () => {
  let attempts = 0
  const output = []
  const provider = {
    id: 'mock-d18', model: 'mock-model',
    async *stream() {
      attempts += 1
      yield { type: 'text', delta: 'visible once' }
      throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_SOCKET' } })
    },
  }
  await withAgent(provider, async ({ agent, cwd, session }) => {
    await assert.rejects(agent.run({ sessionId: session.id, messages: [], cwd, instructions: '', prompt: 'hello', mode: 'build', onText: chunk => output.push(chunk) }), /fetch failed/)
  })
  assert.equal(attempts, 1)
  assert.deepEqual(output, ['visible once'])
})

test('14J-D18 Agent suppresses retry after reasoning has been delivered to its caller', async () => {
  let attempts = 0
  const reasoning = []
  const provider = {
    id: 'mock-d18', model: 'mock-model',
    async *stream() {
      attempts += 1
      yield { type: 'reasoning', delta: 'private reasoning event' }
      throw Object.assign(new Error('temporarily unavailable'), { code: 'UND_ERR_SOCKET' })
    },
  }
  await withAgent(provider, async ({ agent, cwd, session }) => {
    await assert.rejects(agent.run({ sessionId: session.id, messages: [], cwd, instructions: '', prompt: 'hello', mode: 'build', onReasoning: chunk => reasoning.push(chunk) }), /temporarily unavailable/)
  })
  assert.equal(attempts, 1)
  assert.deepEqual(reasoning, ['private reasoning event'])
})

test('14J-D18 Agent still retries a transport failure before any caller-visible output', async () => {
  let attempts = 0
  const provider = {
    id: 'mock-d18', model: 'mock-model',
    async *stream() {
      attempts += 1
      if (attempts === 1) throw new TypeError('fetch failed', { cause: { code: 'UND_ERR_SOCKET' } })
      yield { type: 'text', delta: 'recovered' }
      yield { type: 'done', finishReason: 'stop' }
    },
  }
  await withAgent(provider, async ({ agent, cwd, session }) => {
    const result = await agent.run({ sessionId: session.id, messages: [], cwd, instructions: '', prompt: 'hello', mode: 'build' })
    assert.match(String(result), /recovered/)
  })
  assert.equal(attempts, 2)
})

test('14J-D18 OpenAI-compatible streaming error frames become classified provider errors', async () => {
  global.fetch = async () => streamResponse([{ error: { code: 'rate_limit_exceeded', message: 'try again shortly' } }])
  try {
    const provider = new OpenAICompatibleProvider({ model: 'm', baseUrl: 'https://gateway.test/v1' })
    await assert.rejects(collectProviderError(provider), error => {
      assert.equal(error.providerCode, 'rate_limit_exceeded')
      assert.equal(isRetryableError(error), true)
      return true
    })
  } finally { global.fetch = originalFetch }
})

test('14J-D18 Anthropic streaming error frames become classified provider errors', async () => {
  global.fetch = async () => streamResponse([{ type: 'error', error: { type: 'overloaded_error', message: 'overloaded, retry later' } }])
  try {
    const provider = new AnthropicProvider({ model: 'claude-test', baseUrl: 'https://anthropic.test/v1', apiKey: 'test-key' })
    await assert.rejects(collectProviderError(provider), error => {
      assert.equal(error.providerCode, 'overloaded_error')
      assert.equal(isRetryableError(error), true)
      return true
    })
  } finally { global.fetch = originalFetch }
})

test('14J-D18 Gemini and Vertex streaming error frames normalize Google RPC transient codes', async () => {
  global.fetch = async () => streamResponse([{ error: { code: 8, status: 'RESOURCE_EXHAUSTED', message: 'quota temporarily exhausted' } }])
  try {
    const provider = new GeminiProvider({ model: 'gemini-test', baseUrl: 'https://gemini.test', apiKey: 'test-key' })
    await assert.rejects(collectProviderError(provider), error => {
      assert.equal(error.providerCode, 'RESOURCE_EXHAUSTED')
      assert.equal(isRetryableError(error), true)
      return true
    })
  } finally { global.fetch = originalFetch }
})

// Bedrock's EventStream exception frames are covered in the D14 transport suite;
// this assertion ensures the normalized AWS code maps into the same D18 policy.
test('14J-D18 AWS Bedrock transient exception names share the provider retry policy', () => {
  for (const code of ['ThrottlingException', 'ModelNotReadyException', 'ModelStreamErrorException', 'ServiceUnavailableException']) {
    assert.equal(isRetryableError(new ProviderStreamError('Amazon Bedrock', code, 'retry later')), true, code)
  }
})
