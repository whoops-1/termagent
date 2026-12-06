import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createProvider,
  registerProviderAdapter,
} from '../dist/providers/registry.js'
import { ProviderHttpError } from '../dist/providers/errors.js'
import { ProviderAdapterContractError } from '../dist/providers/contract.js'
import { isRetryableError } from '../dist/agent/retry.js'
import { PROVIDER_ADAPTER_CONTRACT_VERSION } from '../dist/providers/types.js'
import {
  collectProviderEvents,
  createToolSchema,
  fragmentedSseResponse,
  waitFor,
} from './providers/adapter-conformance-harness.mjs'

const messages = [
  { role: 'system', content: 'Be precise.' },
  { role: 'user', content: 'Read a file.' },
]
const tools = createToolSchema()
const base = { model: 'fixture-model', baseUrl: 'https://provider.example/v1', apiKey: 'test-secret' }
const originalFetch = global.fetch

function useFetch(handler) {
  global.fetch = handler
  return () => { global.fetch = originalFetch }
}

function eventsOfType(events, type) {
  return events.filter(event => event.type === type)
}

test('14J-B declares adapter contract v1 and creates each adapter with a stable identity', () => {
  assert.equal(PROVIDER_ADAPTER_CONTRACT_VERSION, 1)
  for (const [adapterId, protocol] of [
    ['openai-compatible', 'openai-chat-completions'],
    ['anthropic', 'anthropic-messages'],
    ['gemini', 'gemini-native'],
  ]) {
    const adapter = createProvider({ ...base, adapterId })
    assert.equal(adapter.adapterId, adapterId)
    assert.equal(adapter.id, adapterId)
    assert.equal(adapter.protocol, protocol)
    assert.equal(adapter.model, base.model)
  }
})

test('14J-B OpenAI Chat adapter conforms across fragmented SSE, reasoning, tools, usage and terminal finish', async () => {
  let request
  const restore = useFetch(async (url, options) => {
    request = { url: String(url), options, body: JSON.parse(options.body) }
    return fragmentedSseResponse([
      { choices: [{ delta: { reasoning_content: 'inspect ' } }] },
      { choices: [{ delta: { content: 'Done.' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_openai_1', function: { name: 'read_file', arguments: '{"path":' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"README.md"}' } }] } }] },
      { choices: [{ finish_reason: 'tool_calls', delta: {} }] },
      { choices: [], usage: { prompt_tokens: 17, completion_tokens: 6, total_tokens: 23 } },
      '[DONE]',
    ])
  })

  try {
    const adapter = createProvider({ ...base, adapterId: 'openai-compatible', reasoningEffort: 'high' })
    const events = await collectProviderEvents(adapter, messages, tools)
    assert.equal(request.url, 'https://provider.example/v1/chat/completions')
    assert.equal(request.options.method, 'POST')
    assert.equal(request.options.headers.authorization, 'Bearer test-secret')
    assert.equal(request.body.stream, true)
    assert.deepEqual(request.body.stream_options, { include_usage: true })
    assert.equal(request.body.reasoning_effort, 'high')
    assert.equal(request.body.messages.length, 2)

    assert.equal(eventsOfType(events, 'reasoning').map(event => event.delta).join(''), 'inspect ')
    assert.equal(eventsOfType(events, 'text').map(event => event.delta).join(''), 'Done.')
    assert.deepEqual(eventsOfType(events, 'tool_call').map(event => event.call), [{
      id: 'call_openai_1',
      type: 'function',
      function: { name: 'read_file', arguments: '{"path":"README.md"}' },
    }])
    assert.deepEqual(eventsOfType(events, 'usage')[0].usage, {
      inputTokens: 17,
      outputTokens: 6,
      totalTokens: 23,
    })
    assert.deepEqual(eventsOfType(events, 'done'), [{ type: 'done', finishReason: 'tool_calls' }])
    assert.equal(events.at(-1).type, 'done')
  } finally {
    restore()
  }
})

test('14J-B Anthropic Messages adapter conforms across native message blocks and accumulated tool JSON', async () => {
  let request
  const restore = useFetch(async (url, options) => {
    request = { url: String(url), options, body: JSON.parse(options.body) }
    return fragmentedSseResponse([
      { type: 'message_start', message: { usage: { input_tokens: 19, cache_read_input_tokens: 2 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: 'think ' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'carefully' } },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'call_anthropic_1', name: 'read_file', input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"README.md"}' } },
      { type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'Finished.' } },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 7 } },
      { type: 'message_stop' },
    ])
  })

  try {
    const adapter = createProvider({ ...base, adapterId: 'anthropic' })
    const events = await collectProviderEvents(adapter, messages, tools)
    assert.equal(request.url, 'https://provider.example/v1/messages')
    assert.equal(request.options.headers['x-api-key'], 'test-secret')
    assert.equal(request.options.headers['anthropic-version'], '2023-06-01')
    assert.equal(request.body.model, base.model)
    assert.equal(request.body.system, 'Be precise.')
    assert.equal(request.body.messages[0].role, 'user')
    assert.deepEqual(request.body.tools[0], {
      name: 'read_file',
      description: 'Read a text file',
      input_schema: tools[0].function.parameters,
    })

    assert.equal(eventsOfType(events, 'reasoning').map(event => event.delta).join(''), 'think carefully')
    assert.equal(eventsOfType(events, 'text').map(event => event.delta).join(''), 'Finished.')
    assert.deepEqual(eventsOfType(events, 'tool_call')[0].call, {
      id: 'call_anthropic_1',
      type: 'function',
      function: { name: 'read_file', arguments: '{"path":"README.md"}' },
    })
    assert.deepEqual(eventsOfType(events, 'usage')[0].usage, {
      inputTokens: 19,
      outputTokens: 7,
      totalTokens: 28,
      contextTokens: 21,
      cacheReadTokens: 2,
      cacheTokensExcludedFromInput: true,
    })
    assert.deepEqual(eventsOfType(events, 'done'), [{ type: 'done', finishReason: 'tool_use' }])
    assert.equal(events.at(-1).type, 'done')
  } finally {
    restore()
  }
})

test('14J-B Gemini Native adapter conforms across native contents, multimodal usage and unique function calls', async () => {
  let request
  const restore = useFetch(async (url, options) => {
    request = { url: String(url), options, body: JSON.parse(options.body) }
    return fragmentedSseResponse([{
      usageMetadata: {
        promptTokenCount: 12,
        candidatesTokenCount: 5,
        thoughtsTokenCount: 3,
        totalTokenCount: 20,
        promptTokensDetails: [{ modality: 'TEXT', tokenCount: 12 }],
      },
      candidates: [{
        content: { parts: [
          { text: 'reasoning ', thought: true },
          { text: 'answer' },
          { functionCall: { name: 'read_file', args: { path: 'a.txt' } } },
          { functionCall: { name: 'read_file', args: { path: 'b.txt' } } },
        ] },
        finishReason: 'STOP',
      }],
    }])
  })

  try {
    const adapter = createProvider({ ...base, baseUrl: 'https://generativelanguage.googleapis.com', adapterId: 'gemini', model: 'gemini-2.5-pro' })
    const events = await collectProviderEvents(adapter, messages, tools)
    const url = new URL(request.url)
    assert.equal(url.pathname, '/v1beta/models/gemini-2.5-pro:streamGenerateContent')
    assert.equal(url.searchParams.get('alt'), 'sse')
    assert.equal(url.searchParams.get('key'), 'test-secret')
    assert.equal(request.options.headers['content-type'], 'application/json')
    assert.deepEqual(request.body.systemInstruction, { parts: [{ text: 'Be precise.' }] })
    assert.equal(request.body.contents[0].role, 'user')
    assert.deepEqual(request.body.tools[0].functionDeclarations[0], {
      name: 'read_file',
      description: 'Read a text file',
      parameters: tools[0].function.parameters,
    })

    assert.equal(eventsOfType(events, 'reasoning').map(event => event.delta).join(''), 'reasoning ')
    assert.equal(eventsOfType(events, 'text').map(event => event.delta).join(''), 'answer')
    assert.deepEqual(eventsOfType(events, 'tool_call').map(event => event.call.id), ['gemini_1', 'gemini_2'])
    assert.deepEqual(eventsOfType(events, 'usage')[0].usage, {
      inputTokens: 12,
      contextTokens: 12,
      outputTokens: 8,
      totalTokens: 20,
      reasoningTokens: 3,
      cacheReadTokens: undefined,
      modalityTokens: { prompt: { text: 12 } },
    })
    assert.deepEqual(eventsOfType(events, 'done'), [{ type: 'done', finishReason: 'STOP' }])
    assert.equal(events.at(-1).type, 'done')
  } finally {
    restore()
  }
})

test('14J-B rejects a successful-looking OpenAI EOF without the protocol terminal frame', async () => {
  const restore = useFetch(async () => fragmentedSseResponse([
    { choices: [{ delta: { content: 'partial' } }] },
    { choices: [{ finish_reason: 'stop', delta: {} }] },
  ]))
  try {
    const adapter = createProvider({ ...base, adapterId: 'openai-compatible' })
    await assert.rejects(
      collectProviderEvents(adapter, messages),
      error => /stream ended before \[DONE\]/.test(error.message) && !isRetryableError(error),
    )
  } finally {
    restore()
  }
})

test('14J-B preserves HTTP status and Retry-After metadata across all protocol adapters', async t => {
  for (const adapterId of ['openai-compatible', 'anthropic', 'gemini']) {
    await t.test(adapterId, async () => {
      const restore = useFetch(async () => new Response('authentication rejected', {
        status: 429,
        headers: { 'content-type': 'text/plain', 'retry-after': '2' },
      }))
      try {
        const adapter = createProvider({ ...base, adapterId })
        await assert.rejects(
          collectProviderEvents(adapter, messages, tools),
          error => error instanceof ProviderHttpError
            && error.status === 429
            && error.retryAfterMs === 2000
            && error.responseBody === 'authentication rejected',
        )
      } finally {
        restore()
      }
    })
  }
})

test('14J-B propagates AbortSignal cancellation through every native SSE adapter', async t => {
  for (const adapterId of ['openai-compatible', 'anthropic', 'gemini']) {
    await t.test(adapterId, async () => {
      let requestSignal
      const restore = useFetch(async (_url, options) => {
        requestSignal = options.signal
        return new Response(new ReadableStream({ start() {} }), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      })
      const controller = new AbortController()
      try {
        const adapter = createProvider({ ...base, adapterId })
        const pending = collectProviderEvents(adapter, messages, tools, controller.signal)
        await waitFor(() => requestSignal instanceof AbortSignal)
        controller.abort()
        await assert.rejects(pending, error => error?.code === 'ABORT_ERR')
        assert.equal(requestSignal.aborted, true)
      } finally {
        restore()
      }
    })
  }
})

test('14J-B contract wrapper rejects malformed events, missing done, events after done and bad token counts', async () => {
  const adapterId = 'phase14j-b-contract-fixture'
  const descriptor = {
    id: adapterId,
    label: 'Phase 14J-B fixture protocol',
    protocol: 'phase14j-b-fixture-v1',
    capabilities: {
      streaming: 'supported',
      toolCalls: 'optional',
      imageInput: 'unsupported',
      reasoning: 'optional',
      nativeTokenCounting: 'optional',
    },
  }
  let streamFactory = async function* () {
    yield { type: 'text', delta: 'ok' }
    yield { type: 'done', finishReason: 'stop' }
  }
  let tokenCountFactory = async () => ({ inputTokens: 5, source: 'fixture-count' })

  registerProviderAdapter(descriptor, config => ({
    id: adapterId,
    adapterId,
    contractVersion: 1,
    protocol: descriptor.protocol,
    model: config.model,
    config,
    stream: (...args) => streamFactory(...args),
    countTokens: (...args) => tokenCountFactory(...args),
  }))

  const adapter = createProvider({ ...base, adapterId })
  const events = await collectProviderEvents(adapter, messages)
  assert.deepEqual(events.map(event => event.type), ['text', 'done'])
  assert.deepEqual(await adapter.countTokens(messages, [], new AbortController().signal), {
    inputTokens: 5,
    source: 'fixture-count',
  })

  streamFactory = async function* () {
    yield { type: 'mystery', value: 'invalid' }
  }
  await assert.rejects(collectProviderEvents(createProvider({ ...base, adapterId }), messages), error =>
    error instanceof ProviderAdapterContractError && error.code === 'PROVIDER_ADAPTER_CONTRACT' && /unknown normalized event/.test(error.message),
  )

  streamFactory = async function* () {
    yield { type: 'text', delta: 'no terminal' }
  }
  await assert.rejects(collectProviderEvents(createProvider({ ...base, adapterId }), messages), error =>
    error instanceof ProviderAdapterContractError && /without a terminal done/.test(error.message),
  )

  streamFactory = async function* () {
    yield { type: 'done', finishReason: 'stop' }
    yield { type: 'text', delta: 'late' }
  }
  await assert.rejects(collectProviderEvents(createProvider({ ...base, adapterId }), messages), error =>
    error instanceof ProviderAdapterContractError && /after its terminal done/.test(error.message),
  )

  streamFactory = async function* () {
    yield { type: 'usage', usage: { inputTokens: -1, outputTokens: 1 } }
    yield { type: 'done' }
  }
  await assert.rejects(collectProviderEvents(createProvider({ ...base, adapterId }), messages), error =>
    error instanceof ProviderAdapterContractError && /usage.inputTokens/.test(error.message),
  )

  tokenCountFactory = async () => ({ inputTokens: -1, source: 'invalid' })
  await assert.rejects(
    createProvider({ ...base, adapterId }).countTokens(messages, [], new AbortController().signal),
    error => error instanceof ProviderAdapterContractError && /countTokens/.test(error.message),
  )
})
