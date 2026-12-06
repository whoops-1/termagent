import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Agent } from '../dist/agent/agent.js'
import { AnthropicProvider } from '../dist/providers/anthropic.js'
import { GeminiProvider } from '../dist/providers/gemini.js'
import { OpenAICompatibleProvider } from '../dist/providers/openai-compatible.js'
import { ProviderRouter } from '../dist/providers/router.js'
import { SessionStore } from '../dist/session/store.js'
import { ToolRegistry } from '../dist/tools/registry.js'
import { PermissionGate } from '../dist/tools/permissions.js'

const originalFetch = global.fetch
const signal = new AbortController().signal
const imageData = Buffer.from('not-a-real-image-but-valid-opaque-test-payload').toString('base64')
const pdfData = Buffer.from('%PDF-test').toString('base64')
const textData = Buffer.from('Acceptance evidence').toString('base64')

function responseFor(adapter, request) {
  if (adapter === 'anthropic') {
    return new Response([
      'data: ' + JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 1 } } }) + '\n\n',
      'data: ' + JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) + '\n\n',
      'data: ' + JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } }) + '\n\n',
      'data: ' + JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }) + '\n\n',
    ].join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  if (adapter === 'gemini') {
    return new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] })}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

async function executeAgentPrompt(provider, adapterId) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), `termagent-d20-${adapterId}-`))
  const sessionRoot = await fs.mkdtemp(path.join(os.tmpdir(), `termagent-d20-session-${adapterId}-`))
  try {
    const sessions = new SessionStore(sessionRoot)
    const session = await sessions.create(cwd, adapterId)
    const agent = new Agent(provider, new ToolRegistry(new PermissionGate('auto')), sessions, 2, 32000, 1)
    await agent.run({
      sessionId: session.id,
      messages: [],
      cwd,
      instructions: '',
      prompt: 'Inspect the attached material',
      images: [{ mediaType: 'image/png', data: imageData }],
      documents: [
        { mediaType: 'application/pdf', filename: 'report.pdf', data: pdfData },
        { mediaType: 'text/plain', filename: 'notes.txt', data: textData },
      ],
      signal,
    })
    const history = await sessions.load(session.id)
    const userMessage = history.messages.find(message => message.role === 'user')
    assert.equal(userMessage.images[0].data, imageData)
    assert.equal(userMessage.documents.length, 2)
  } finally {
    await fs.rm(cwd, { recursive: true, force: true })
    await fs.rm(sessionRoot, { recursive: true, force: true })
  }
}

test('14J-D20 Agent sends canonical attachments through Anthropic Messages', async () => {
  let request
  global.fetch = async (_url, options) => {
    request = JSON.parse(options.body)
    return responseFor('anthropic')
  }
  try {
    await executeAgentPrompt(new AnthropicProvider({ model: 'claude-test', baseUrl: 'https://anthropic.test/v1', apiKey: 'test-key' }), 'anthropic')
    const content = request.messages[0].content
    assert.deepEqual(content.map(part => part.type), ['text', 'image', 'document', 'text'])
    assert.equal(content[1].source.data, imageData)
    assert.equal(content[2].source.data, pdfData)
    assert.match(content[3].text, /Acceptance evidence/)
  } finally { global.fetch = originalFetch }
})

test('14J-D20 Agent sends canonical attachments through Gemini / Vertex Generate Content', async () => {
  let request
  global.fetch = async (_url, options) => {
    request = JSON.parse(options.body)
    return responseFor('gemini')
  }
  try {
    await executeAgentPrompt(new GeminiProvider({ model: 'gemini-2.5-flash', baseUrl: 'https://generativelanguage.test', apiKey: 'test-key' }), 'gemini')
    const parts = request.contents[0].parts
    assert.equal(parts[1].inlineData.data, imageData)
    assert.equal(parts[2].inlineData.data, pdfData)
    assert.match(parts[3].text, /Acceptance evidence/)
  } finally { global.fetch = originalFetch }
})

test('14J-D20 Agent sends canonical attachments through OpenAI Chat Completions', async () => {
  let request
  global.fetch = async (_url, options) => {
    request = JSON.parse(options.body)
    return responseFor('openai-compatible')
  }
  try {
    await executeAgentPrompt(new OpenAICompatibleProvider({ model: 'chat-test', baseUrl: 'https://openai-compatible.test/v1' }), 'openai-compatible')
    const content = request.messages.find(message => message.role === 'user').content
    assert.equal(content[1].image_url.url, `data:image/png;base64,${imageData}`)
    assert.equal(content[2].file.file_data, `data:application/pdf;base64,${pdfData}`)
    assert.match(content[3].text, /Acceptance evidence/)
  } finally { global.fetch = originalFetch }
})

test('14J-D20 Agent rejects an explicitly non-vision model before persisting an image', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-d20-no-vision-'))
  const sessionRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-d20-no-vision-session-'))
  try {
    const sessions = new SessionStore(sessionRoot)
    const session = await sessions.create(cwd, 'no-vision')
    const provider = new OpenAICompatibleProvider({ model: 'text-only', baseUrl: 'https://gateway.test/v1', capabilities: { vision: false } })
    const agent = new Agent(provider, new ToolRegistry(new PermissionGate('auto')), sessions, 1, 6000, 1)
    await assert.rejects(() => agent.run({
      sessionId: session.id, messages: [], cwd, instructions: '', prompt: 'Inspect this',
      images: [{ mediaType: 'image/png', data: imageData }],
    }), /declared as not supporting image input/)
    const history = await sessions.load(session.id)
    assert.equal(history.messages.some(message => message.role === 'user' && message.images?.length), false)
  } finally {
    await fs.rm(cwd, { recursive: true, force: true })
    await fs.rm(sessionRoot, { recursive: true, force: true })
  }
})

test('14J-D20 media route plans exclude incompatible fallback adapters and models', () => {
  const textOnly = new OpenAICompatibleProvider({
    model: 'text-only',
    baseUrl: 'https://text-only.test/v1',
    capabilities: { vision: false },
  })
  const unsupported = {
    id: 'unsupported-provider',
    model: 'unsupported-model',
    adapterId: 'missing-protocol-adapter',
    config: {
      provider: 'unsupported-provider',
      adapterId: 'missing-protocol-adapter',
      model: 'unsupported-model',
      baseUrl: 'https://unsupported.test/v1',
    },
    async *stream() { yield { type: 'done', finishReason: 'stop' } },
  }
  const mediaCapable = new AnthropicProvider({ model: 'claude-test', baseUrl: 'https://anthropic.test/v1', apiKey: 'test-key' })
  const router = new ProviderRouter([textOnly, unsupported, mediaCapable])
  const imagePlan = router.resolveRoute({ role: 'building', hasImageContent: true, hasNonTextContent: true })
  const documentPlan = router.resolveRoute({ role: 'building', hasDocumentContent: true, hasNonTextContent: true })
  assert.deepEqual(imagePlan.candidates.map(item => item.provider.adapterId), ['anthropic'])
  assert.deepEqual(documentPlan.candidates.map(item => item.provider.adapterId), ['openai-compatible', 'anthropic'])
  assert.throws(
    () => new ProviderRouter([unsupported]).resolveRoute({ role: 'building', hasDocumentContent: true }),
    /No configured provider adapter supports document input/,
  )
})

test('14J-D20 image/document prompts force smart routing to the strong model', () => {
  const simple = { id: 'simple-provider', model: 'simple-model', async *stream() { yield { type: 'done', finishReason: 'stop' } } }
  const strong = { id: 'strong-provider', model: 'strong-model', async *stream() { yield { type: 'done', finishReason: 'stop' } } }
  const router = new ProviderRouter([simple, strong], undefined, { simple: [simple], strong: [strong] }, {
    enabled: true,
    simpleModel: 'simple-model',
    strongModel: 'strong-model',
  })
  const textOnly = router.createExecution({ role: 'building', userText: 'ok', turnNumber: 2 })
  const withMedia = router.createExecution({ role: 'building', userText: 'ok', turnNumber: 2, hasNonTextContent: true })
  assert.equal(textOnly.model, 'simple-model')
  assert.equal(withMedia.model, 'strong-model')
  assert.equal(withMedia.routingDecision().reason, 'contains non-text content')
})
