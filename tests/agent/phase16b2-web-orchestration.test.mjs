import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Agent } from '../../dist/agent/agent.js'
import { coalesceWebSearchFetchCalls, removeEmptyWebToolCalls } from '../../dist/agent/web-tool-coalescer.js'
import { SessionStore } from '../../dist/session/store.js'
import { PermissionGate } from '../../dist/tools/permissions.js'
import { ToolRegistry } from '../../dist/tools/registry.js'
import { createWebTools } from '../../dist/tools/web.js'

const toolCall = (id, name, args) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
})

test('empty web_search/web_fetch placeholders are removed when a provider response contains useful calls', () => {
  const calls = [
    toolCall('search-1', 'web_search', { query: 'TermAgent web tooling' }),
    toolCall('fetch-1', 'web_fetch', { url: 'https://example.com/one' }),
    toolCall('fetch-empty', 'web_fetch', {}),
    toolCall('search-empty', 'web_search', {}),
    toolCall('read-1', 'read_file', { path: 'README.md' }),
  ]
  const result = removeEmptyWebToolCalls(calls)
  assert.deepEqual(result.removedCallIds, ['fetch-empty', 'search-empty'])
  assert.deepEqual(result.calls.map(call => call.id), ['search-1', 'fetch-1', 'read-1'])
})

test('an all-empty web-only response is retained for normal validation instead of becoming an empty provider response', () => {
  const calls = [toolCall('fetch-empty', 'web_fetch', {})]
  const result = removeEmptyWebToolCalls(calls)
  assert.deepEqual(result.removedCallIds, [])
  assert.deepEqual(result.calls, calls)
})

test('a same-response web_search and multiple web_fetch calls coalesce into one web_research call', () => {
  const calls = [
    toolCall('search-1', 'web_search', {
      query: 'JAC class 10 exam schedule',
      limit: 8,
      allowed_domains: ['jac.jharkhand.gov.in'],
    }),
    toolCall('fetch-1', 'web_fetch', { url: 'https://jac.jharkhand.gov.in/schedule', max_chars: 10000 }),
    toolCall('fetch-2', 'web_fetch', { url: 'https://jac.jharkhand.gov.in/syllabus', format: 'text' }),
    toolCall('read-1', 'read_file', { path: 'README.md' }),
  ]
  const result = coalesceWebSearchFetchCalls(calls)
  assert.equal(result.coalesced, true)
  assert.deepEqual(result.removedCallIds, ['fetch-1', 'fetch-2'])
  assert.deepEqual(result.calls.map(call => call.function.name), ['web_research', 'read_file'])
  assert.equal(result.calls[0].id, 'search-1')
  assert.deepEqual(JSON.parse(result.calls[0].function.arguments), {
    query: 'JAC class 10 exam schedule',
    limit: 8,
    allowed_domains: ['jac.jharkhand.gov.in'],
    fetches: [
      { url: 'https://jac.jharkhand.gov.in/schedule', max_chars: 10000 },
      { url: 'https://jac.jharkhand.gov.in/syllabus', format: 'text' },
    ],
  })
})

test('provider-hosted web search calls are not rewritten into local web_research', () => {
  const calls = [
    toolCall('search-1', 'web_search', { query: 'TermAgent' }),
    toolCall('fetch-1', 'web_fetch', { url: 'https://example.com' }),
  ]
  const result = coalesceWebSearchFetchCalls(calls, call => call.id !== 'search-1')
  assert.equal(result.coalesced, false)
  assert.deepEqual(result.calls, calls)
})

test('Agent executes paired web search/fetch requests as one web_research lifecycle and one network approval', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'termagent-web-research-'))
  const sessions = new SessionStore(path.join(root, 'sessions'))
  const session = await sessions.create(root, 'mock-web-provider')
  const approvalRequests = []
  const gate = new PermissionGate('auto')
  gate.setRequester(async request => {
    approvalRequests.push(request)
    return 'once'
  })
  const searchEndpoint = 'https://search.example.test/search'
  const tools = createWebTools({
    env: {
      TERMAGENT_WEB_SEARCH_PROVIDER: 'custom',
      TERMAGENT_WEB_SEARCH_URL: searchEndpoint,
    },
    fetch: async url => {
      assert.equal(String(url), searchEndpoint)
      return new Response(JSON.stringify({ results: [
        { title: 'Official schedule', url: 'https://example.com/schedule', snippet: 'Exam dates and timetable' },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: async destination => ({
      statusCode: 200,
      statusMessage: 'OK',
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: Buffer.from(`<html><main><h1>${destination.url.pathname.slice(1)}</h1><p>Verified page content for ${destination.url.pathname}</p></main></html>`),
    }),
  })
  const registry = new ToolRegistry(gate)
  for (const tool of tools) registry.add(tool)

  class Provider {
    calls = 0
    seen = []
    async *stream(messages) {
      this.calls++
      this.seen.push(messages.map(message => ({
        ...message,
        tool_calls: message.tool_calls?.map(call => ({ ...call, function: { ...call.function } })),
      })))
      if (this.calls === 1) {
        yield { type: 'tool_call', call: toolCall('search-call', 'web_search', { query: 'JAC class 10 schedule', limit: 5 }) }
        yield { type: 'tool_call', call: toolCall('fetch-call-1', 'web_fetch', { url: 'https://example.com/schedule', max_chars: 10000 }) }
        yield { type: 'tool_call', call: toolCall('fetch-call-2', 'web_fetch', { url: 'https://example.com/syllabus', max_chars: 10000 }) }
        // Some OpenAI-compatible gateways/models append an empty placeholder after a parallel batch.
        yield { type: 'tool_call', call: toolCall('fetch-empty', 'web_fetch', {}) }
        yield { type: 'done', finishReason: 'tool_calls' }
        return
      }
      yield { type: 'text', delta: 'Research completed using one combined web operation.' }
      yield { type: 'done', finishReason: 'stop' }
    }
  }

  try {
    const provider = new Provider()
    const toolResults = []
    const agent = new Agent(provider, registry, sessions, 3, 12000, 1)
    let finalText = ''
    await agent.run({
      sessionId: session.id,
      messages: [],
      cwd: root,
      instructions: '',
      prompt: 'Search and fetch these pages',
      onText: text => { finalText += text },
      onToolResult: (name, output, metadata) => toolResults.push({ name, output, metadata }),
    })

    assert.equal(provider.calls, 2)
    const firstTurn = provider.seen[1]
    const assistantCalls = firstTurn.find(message => message.role === 'assistant')?.tool_calls ?? []
    assert.equal(assistantCalls.length, 1)
    assert.equal(assistantCalls[0].function.name, 'web_research')
    const persistedToolResult = firstTurn.find(message => message.role === 'tool')
    assert.equal(persistedToolResult.name, 'web_research')
    assert.match(persistedToolResult.content, /Official schedule/)
    assert.match(persistedToolResult.content, /Verified page content for \/schedule/)
    assert.match(persistedToolResult.content, /Verified page content for \/syllabus/)
    assert.deepEqual(toolResults.map(result => result.name), ['web_research'])
    assert.equal(approvalRequests.length, 1)
    assert.equal(approvalRequests[0].tool.name, 'web_research')
    assert.equal(approvalRequests[0].resources.length, 3)
    assert.match(approvalRequests[0].resources[0], /web search/)
    assert.ok(approvalRequests[0].resources.includes('https://example.com/schedule'))
    assert.ok(approvalRequests[0].resources.includes('https://example.com/syllabus'))
    assert.match(finalText, /one combined web operation/)

    const loaded = await sessions.load(session.id)
    const calls = loaded.events.filter(event => event.type === 'tool.call').map(event => event.data)
    assert.equal(new Set(calls.filter(call => call.name === 'web_research').map(call => call.callId)).size, 1)
    assert.equal(calls.some(call => call.name === 'web_fetch' && call.callId === 'fetch-empty'), false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
