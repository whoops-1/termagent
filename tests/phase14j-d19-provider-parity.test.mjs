import test from 'node:test'
import assert from 'node:assert/strict'
import { AnthropicProvider } from '../dist/providers/anthropic.js'
import { GeminiProvider } from '../dist/providers/gemini.js'
import { OpenAICompatibleProvider } from '../dist/providers/openai-compatible.js'
import { buildBedrockConverseRequest } from '../dist/providers/bedrock.js'
import { Agent } from '../dist/agent/agent.js'
import { SessionStore } from '../dist/session/store.js'
import { ToolRegistry } from '../dist/tools/registry.js'
import { PermissionGate } from '../dist/tools/permissions.js'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const originalFetch = global.fetch
const signal = new AbortController().signal
const b64 = value => Buffer.from(value).toString('base64')

function streamResponse(frames) {
  const text = frames.map(frame => `data: ${typeof frame === 'string' ? frame : JSON.stringify(frame)}\n\n`).join('')
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

test('14J-D19 Anthropic replays signed/redacted thinking and lowers image/PDF/text attachments', async () => {
  let request
  global.fetch = async (url, options) => {
    request = { url: String(url), body: JSON.parse(options.body) }
    return streamResponse([
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: 'plan ' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'carefully' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'signed-thinking' } },
      { type: 'content_block_start', index: 1, content_block: { type: 'redacted_thinking', data: 'opaque-redacted' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
    ])
  }
  try {
    const provider = new AnthropicProvider({ model: 'claude-test', baseUrl: 'https://anthropic.test/v1', apiKey: 'test-key' })
    const messages = [
      { role: 'user', content: 'Inspect these', images: [{ mediaType: 'image/png', data: b64('png') }], documents: [{ mediaType: 'application/pdf', filename: 'guide.pdf', data: b64('%PDF') }, { mediaType: 'text/plain', filename: 'notes.txt', data: b64('plain notes') }] },
      { role: 'assistant', content: 'Prior answer', reasoningParts: [{ text: 'prior thought', signature: 'prior-signature' }, { text: '', redactedData: 'prior-redacted' }] },
      { role: 'assistant', content: null, tool_calls: [{ id: 'tool-1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }] },
      { role: 'tool', tool_call_id: 'tool-1', content: 'file output', images: [{ mediaType: 'image/jpeg', data: b64('jpeg') }] },
    ]
    const events = []
    for await (const event of provider.stream(messages, [], signal)) events.push(event)
    const lowered = request.body.messages
    assert.deepEqual(lowered[0].content.map(block => block.type), ['text', 'image', 'document', 'text'])
    assert.deepEqual(lowered[0].content[1].source, { type: 'base64', media_type: 'image/png', data: b64('png') })
    assert.equal(lowered[0].content[2].source.media_type, 'application/pdf')
    assert.match(lowered[0].content[3].text, /plain notes/)
    assert.deepEqual(lowered[1].content.map(block => block.type), ['thinking', 'redacted_thinking', 'text'])
    assert.equal(lowered[1].content[0].signature, 'prior-signature')
    assert.equal(lowered[1].content[1].data, 'prior-redacted')
    assert.deepEqual(lowered[3].content[0].content.map(block => block.type), ['text', 'image'])
    assert.equal(events.find(event => event.type === 'reasoning' && event.signature)?.signature, 'signed-thinking')
    assert.equal(events.find(event => event.type === 'reasoning' && event.redactedData)?.redactedData, 'opaque-redacted')
    assert.equal(events.at(-1).type, 'done')
  } finally { global.fetch = originalFetch }
})

test('14J-D19 Gemini and Vertex lower images, PDF and text documents to native parts', async () => {
  let request
  global.fetch = async (url, options) => {
    request = { url: String(url), body: JSON.parse(options.body) }
    return streamResponse([{ candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] }])
  }
  try {
    const provider = new GeminiProvider({ model: 'gemini-test', baseUrl: 'https://gemini.test', apiKey: 'test-key' })
    const messages = [{
      role: 'user', content: 'Review',
      images: [{ mediaType: 'image/webp', data: b64('webp') }],
      documents: [{ mediaType: 'application/pdf', filename: 'manual.pdf', data: b64('%PDF') }, { mediaType: 'text/csv', filename: 'rows.csv', data: b64('a,b\n1,2') }],
    }]
    for await (const _event of provider.stream(messages, [], signal)) {}
    const parts = request.body.contents[0].parts
    assert.equal(parts[0].text, 'Review')
    assert.deepEqual(parts[1].inlineData, { mimeType: 'image/webp', data: b64('webp') })
    assert.deepEqual(parts[2].inlineData, { mimeType: 'application/pdf', data: b64('%PDF') })
    assert.match(parts[3].text, /a,b\n1,2/)
  } finally { global.fetch = originalFetch }
})

test('14J-D19 Gemini routes tool-result media according to model-family compatibility', async () => {
  const toolMessage = [{ role: 'tool', tool_call_id: 'call-1', name: 'read_file', content: 'file output', images: [{ mediaType: 'image/png', data: b64('tool-image') }] }]
  global.fetch = async (_url, options) => {
    const body = JSON.parse(options.body)
    globalThis.__d19LastGeminiBody = body
    return streamResponse([{ candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] }])
  }
  try {
    const legacy = new GeminiProvider({ model: 'gemini-2.5-flash', baseUrl: 'https://gemini.test', apiKey: 'test-key' })
    for await (const _event of legacy.stream(toolMessage, [], signal)) {}
    const legacyContents = globalThis.__d19LastGeminiBody.contents
    assert.ok(legacyContents[0].parts[0].functionResponse)
    assert.ok(legacyContents[1].parts.some(part => part.inlineData?.data === b64('tool-image')))

    const current = new GeminiProvider({ model: 'gemini-3-flash', baseUrl: 'https://gemini.test', apiKey: 'test-key' })
    for await (const _event of current.stream(toolMessage, [], signal)) {}
    const currentResponse = globalThis.__d19LastGeminiBody.contents[0].parts[0].functionResponse
    assert.equal(currentResponse.parts[0].inlineData.data, b64('tool-image'))
  } finally {
    delete globalThis.__d19LastGeminiBody
    global.fetch = originalFetch
  }
})

test('14J-D19 OpenAI-compatible lowers image/PDF/text attachments using Chat Completions content parts', async () => {
  let request
  global.fetch = async (url, options) => {
    request = { url: String(url), body: JSON.parse(options.body) }
    return streamResponse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }, '[DONE]'])
  }
  try {
    const provider = new OpenAICompatibleProvider({ model: 'chat-model', baseUrl: 'https://openai-compatible.test/v1' })
    const messages = [{
      role: 'user', content: 'Inspect',
      images: [{ mediaType: 'image/jpeg', data: b64('jpeg') }],
      documents: [{ mediaType: 'application/pdf', filename: 'brief.pdf', data: b64('%PDF') }, { mediaType: 'text/markdown', filename: 'notes.md', data: b64('# Notes') }],
    }]
    for await (const _event of provider.stream(messages, [], signal)) {}
    const parts = request.body.messages[0].content
    assert.deepEqual(parts[0], { type: 'text', text: 'Inspect' })
    assert.equal(parts[1].image_url.url, `data:image/jpeg;base64,${b64('jpeg')}`)
    assert.equal(parts[2].file.file_data, `data:application/pdf;base64,${b64('%PDF')}`)
    assert.match(parts[3].text, /# Notes/)
  } finally { global.fetch = originalFetch }
})

test('14J-D19 Anthropic and Gemini reject document formats they cannot lower instead of silently dropping them', async () => {
  global.fetch = async () => { throw new Error('fetch must not run for unsupported media') }
  try {
    const unsupported = [{ role: 'user', content: 'Review', documents: [{ mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', filename: 'brief.docx', data: b64('docx') }] }]
    const anthropic = new AnthropicProvider({ model: 'claude-test', baseUrl: 'https://anthropic.test/v1', apiKey: 'test-key' })
    const gemini = new GeminiProvider({ model: 'gemini-test', baseUrl: 'https://gemini.test', apiKey: 'test-key' })
    const openai = new OpenAICompatibleProvider({ model: 'chat-model', baseUrl: 'https://openai-compatible.test/v1' })
    await assert.rejects(async () => { for await (const _event of anthropic.stream(unsupported, [], signal)) {} }, /does not support.*attachments directly/)
    await assert.rejects(async () => { for await (const _event of gemini.stream(unsupported, [], signal)) {} }, /does not support.*attachments directly/)
    await assert.rejects(async () => { for await (const _event of openai.stream(unsupported, [], signal)) {} }, /does not support.*attachments directly/)
  } finally { global.fetch = originalFetch }
})

test('14J-D19 adapters reject attachments in system prompts instead of silently dropping them', async () => {
  global.fetch = async () => { throw new Error('fetch must not run for unsupported system media') }
  try {
    const systemMedia = [{ role: 'system', content: 'system', images: [{ mediaType: 'image/png', data: b64('png') }] }, { role: 'user', content: 'hello' }]
    const anthropic = new AnthropicProvider({ model: 'claude-test', baseUrl: 'https://anthropic.test/v1', apiKey: 'test-key' })
    const gemini = new GeminiProvider({ model: 'gemini-test', baseUrl: 'https://gemini.test', apiKey: 'test-key' })
    const openai = new OpenAICompatibleProvider({ model: 'chat-model', baseUrl: 'https://openai-compatible.test/v1' })
    await assert.rejects(async () => { for await (const _event of anthropic.stream(systemMedia, [], signal)) {} }, /system prompts support text only/)
    await assert.rejects(async () => { for await (const _event of gemini.stream(systemMedia, [], signal)) {} }, /system instructions support text only/)
    await assert.rejects(async () => { for await (const _event of openai.stream(systemMedia, [], signal)) {} }, /cannot lower attachments on system messages/)
  } finally { global.fetch = originalFetch }
})

test('14J-D19 Bedrock rejects media in system/assistant history where Converse has no matching input block', () => {
  const config = { model: 'anthropic.claude-test', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com' }
  const image = { mediaType: 'image/png', data: b64('png') }
  assert.throws(() => buildBedrockConverseRequest(config, [{ role: 'system', content: 'system', images: [image] }], []), /system prompts support text only/)
  assert.throws(() => buildBedrockConverseRequest(config, [{ role: 'assistant', content: 'assistant', images: [image] }], []), /assistant history does not support media attachments/)
})

test('14J-D19 signature-only reasoning metadata is persisted without publishing an empty reasoning delta', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-d19-agent-'))
  const sessionRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-d19-session-'))
  try {
    const sessions = new SessionStore(sessionRoot)
    const session = await sessions.create(cwd, 'd19')
    const tools = new ToolRegistry(new PermissionGate('auto'))
    const provider = {
      id: 'mock-d19', model: 'mock-model',
      async *stream() {
        yield { type: 'reasoning', delta: 'thought', blockIndex: 2 }
        yield { type: 'reasoning', delta: '', blockIndex: 2, signature: 'final-signature' }
        yield { type: 'text', delta: 'answer' }
        yield { type: 'done', finishReason: 'stop' }
      },
    }
    const reasoning = []
    const agent = new Agent(provider, tools, sessions, 3, 6000, 1)
    await agent.run({ sessionId: session.id, messages: [], cwd, instructions: '', prompt: 'hello', mode: 'build', onReasoning: value => reasoning.push(value) })
    const history = await sessions.load(session.id)
    const assistant = [...history.messages].reverse().find(message => message.role === 'assistant')
    assert.deepEqual(reasoning, ['thought'])
    assert.equal(assistant.reasoningParts[0].signature, 'final-signature')
  } finally {
    await fs.rm(cwd, { recursive: true, force: true })
    await fs.rm(sessionRoot, { recursive: true, force: true })
  }
})
