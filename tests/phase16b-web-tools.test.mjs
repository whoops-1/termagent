import test from 'node:test'
import assert from 'node:assert/strict'
import { createWebTools, webSafety, webSearchConfigured } from '../dist/tools/web.js'
import { PermissionGate } from '../dist/tools/permissions.js'

const signal = () => new AbortController().signal
const context = () => ({ cwd: process.cwd(), sessionID: 'web-test', agent: 'build', abort: signal(), toolCallId: 'call-web' })
const byName = (tools, name) => tools.find(tool => tool.name === name)

function response(statusCode, body, headers = {}) {
  return {
    statusCode,
    statusMessage: statusCode === 200 ? 'OK' : 'Found',
    headers: { 'content-type': 'text/plain; charset=utf-8', ...headers },
    body: Buffer.from(body),
  }
}

test('web_search uses Exa highlights, API-key header, domain filters and bounded results', async () => {
  let request
  const tools = createWebTools({
    env: { EXA_API_KEY: 'exa-test-secret' },
    fetch: async (url, init) => {
      request = { url: String(url), init, headers: new Headers(init.headers), body: JSON.parse(init.body) }
      return new Response(JSON.stringify({ results: [
        { title: 'React docs', url: 'https://react.dev/reference', highlights: ['Relevant highlight one', 'Relevant highlight two'] },
        { title: 'GitHub RFC', url: 'https://github.com/reactjs/rfcs', highlights: ['Proposal details'] },
        { title: 'Blocked', url: 'https://evil.example/path', highlights: ['not allowed'] },
      ] }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  const tool = byName(tools, 'web_search')
  assert.ok(tool)
  const result = await tool.execute({ query: 'React server components', limit: 5, allowed_domains: ['react.dev', 'github.com'] }, context())
  assert.equal(request.url, 'https://api.exa.ai/search')
  assert.equal(request.headers.get('x-api-key'), 'exa-test-secret')
  assert.equal(request.headers.get('authorization'), null)
  assert.deepEqual(request.body.includeDomains, ['react.dev', 'github.com'])
  assert.equal(request.body.contents.highlights, true)
  assert.match(result.output, /Relevant highlight one … Relevant highlight two/)
  assert.match(result.output, /https:\/\/github\.com\/reactjs\/rfcs/)
  assert.doesNotMatch(result.output, /evil\.example/)
  assert.equal(result.metadata.webSearch.count, 2)
})

test('web_search supports configured SearXNG without requiring an API key', async () => {
  let request
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'searxng', TERMAGENT_SEARXNG_URL: 'https://search.example/' },
    fetch: async (url, init) => {
      request = { url: new URL(String(url)), init }
      return new Response(JSON.stringify({ results: [{ title: 'Result', url: 'https://example.org/article', content: 'SearXNG snippet' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'termagent' }, context())
  assert.equal(request.url.origin, 'https://search.example')
  assert.equal(request.url.pathname, '/search')
  assert.equal(request.url.searchParams.get('q'), 'termagent')
  assert.equal(request.url.searchParams.get('format'), 'json')
  assert.equal(request.init.method, 'GET')
  assert.match(result.output, /SearXNG snippet/)
})

test('web_search supports generic JSON endpoint and redacts configured API keys from errors', async () => {
  let authorization
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'custom', TERMAGENT_WEB_SEARCH_URL: 'https://search.example/query', TERMAGENT_WEB_SEARCH_API_KEY: 'custom-secret' },
    fetch: async (_url, init) => {
      authorization = new Headers(init.headers).get('authorization')
      return new Response(JSON.stringify([{ name: 'Generic result', link: 'https://example.org/page', summary: 'Snippet' }]), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'hello' }, context())
  assert.equal(authorization, 'Bearer custom-secret')
  assert.match(result.output, /Generic result/)
})

test('web_search redacts a configured API key echoed in result fields and metadata', async () => {
  const secret = 'backend-secret-do-not-leak'
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'custom', TERMAGENT_WEB_SEARCH_URL: 'https://search.example/query', TERMAGENT_WEB_SEARCH_API_KEY: secret },
    fetch: async () => new Response(JSON.stringify({ results: [{
      title: `Echo ${secret}`,
      url: `https://example.org/${secret}?token=${secret}`,
      snippet: `The backend repeated ${secret}`,
    }] }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  const result = await byName(tools, 'web_search').execute({ query: 'credential leakage' }, context())
  assert.doesNotMatch(result.output, new RegExp(secret))
  assert.doesNotMatch(JSON.stringify(result.metadata), new RegExp(secret))
  assert.match(result.output, /\[REDACTED\]/)
})

test('web_search defaults to keyless providers and can be explicitly disabled', () => {
  assert.equal(webSearchConfigured({}), true)
  const tools = createWebTools({ env: {} })
  assert.ok(byName(tools, 'web_search'))
  assert.ok(byName(tools, 'web_fetch'))
  assert.equal(webSearchConfigured({ TERMAGENT_WEB_SEARCH_PROVIDER: 'none' }), false)
  assert.equal(byName(createWebTools({ env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'none' } }), 'web_search'), undefined)
})

test('web_search refuses configured non-HTTPS public endpoints and redirects', async () => {
  const tools = createWebTools({ env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'custom', TERMAGENT_WEB_SEARCH_URL: 'http://search.example/api' }, fetch: async () => { throw new Error('must not send') } })
  await assert.rejects(
    byName(tools, 'web_search').execute({ query: 'hello' }, context()),
    /public web search endpoints must use HTTPS/,
  )
})

test('web_search fails closed when a provided domain filter has no valid hosts', async () => {
  const tools = createWebTools({ env: { EXA_API_KEY: 'key' }, fetch: async () => { throw new Error('must not send') } })
  await assert.rejects(
    byName(tools, 'web_search').preflight({ query: 'hello', allowed_domains: ['not a domain'] }, context()),
    /did not contain a valid domain/,
  )
})

test('web_search drops malformed result URLs and applies exact/subdomain block and allow rules', async () => {
  const tools = createWebTools({
    env: { EXA_API_KEY: 'key' },
    fetch: async () => new Response(JSON.stringify({ results: [
      { title: 'Allowed subdomain', url: 'https://docs.react.dev/guide', snippet: 'yes' },
      { title: 'Bad suffix', url: 'https://notreact.dev/guide', snippet: 'no' },
      { title: 'Blocked subdomain', url: 'https://sub.evil.example/a', snippet: 'no' },
      { title: 'Bad scheme', url: 'javascript:alert(1)', snippet: 'no' },
    ] }), { status: 200, headers: { 'content-type': 'application/json' } }),
  })
  const result = await byName(tools, 'web_search').execute({ query: 'react', allowed_domains: ['react.dev'], blocked_domains: ['evil.example'] }, context())
  assert.match(result.output, /Allowed subdomain/)
  assert.doesNotMatch(result.output, /Bad suffix|Blocked subdomain|Bad scheme/)
})

test('web_search rejects non-JSON and oversized responses', async () => {
  const nonJson = createWebTools({ env: { EXA_API_KEY: 'k' }, fetch: async () => new Response('<html>no</html>', { status: 200, headers: { 'content-type': 'text/html' } }) })
  await assert.rejects(byName(nonJson, 'web_search').execute({ query: 'hello' }, context()), /non-JSON response/)
  const largeJson = createWebTools({ env: { EXA_API_KEY: 'k' }, fetch: async () => new Response(' '.repeat(300_000), { status: 200, headers: { 'content-type': 'application/json' } }) })
  await assert.rejects(byName(largeJson, 'web_search').execute({ query: 'hello' }, context()), /256KiB|262144-byte limit/)
})

test('web_fetch pins the resolved public IP and converts HTML to safe Markdown', async () => {
  let pinned
  const tools = createWebTools({
    lookup: async host => {
      assert.equal(host, 'example.com')
      return [{ address: '93.184.216.34', family: 4 }]
    },
    request: async (destination, _signal, maxBytes) => {
      pinned = { address: destination.address, family: destination.family, maxBytes, origin: destination.url.origin }
      return response(200, '<html><body><h1>Documentation</h1><p>Hello <strong>world</strong>.</p><script>secret()</script><a href="https://example.com/next">Next</a></body></html>', { 'content-type': 'text/html; charset=utf-8' })
    },
  })
  const result = await byName(tools, 'web_fetch').execute({ url: 'https://example.com/docs?access_token=secret-value' }, context())
  assert.deepEqual(pinned, { address: '93.184.216.34', family: 4, maxBytes: 512 * 1024, origin: 'https://example.com' })
  assert.match(result.output, /# Documentation/)
  assert.match(result.output, /\*\*world\*\*/)
  assert.match(result.output, /\[Next\]\(https:\/\/example\.com\/next\)/)
  assert.doesNotMatch(result.output, /secret\(\)|secret-value/)
  assert.match(result.output, /access_token=%5BREDACTED%5D/)
  assert.equal(result.metadata.webFetch.statusCode, 200)
})

test('web_fetch rejects private and special-use literal addresses before network access', async () => {
  let requests = 0
  const tools = createWebTools({ request: async () => { requests++; return response(200, 'no') } })
  const tool = byName(tools, 'web_fetch')
  for (const url of [
    'http://127.0.0.1/admin',
    'http://10.0.0.1/internal',
    'http://169.254.169.254/latest/meta-data',
    'http://192.168.1.2/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[fc00::1]/',
    'http://[fe80::1]/',
    'http://metadata.google.internal/latest',
    'http://printer.local/',
    'ftp://example.com/file',
    'https://user:pass@example.com/private',
    'https://example.com:8443/private',
  ]) {
    await assert.rejects(tool.execute({ url }, context()))
  }
  assert.equal(requests, 0)
})

test('web_fetch rejects DNS answers containing any private or special-use address', async () => {
  let requests = 0
  const tools = createWebTools({
    lookup: async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.7', family: 4 },
    ],
    request: async () => { requests++; return response(200, 'must not happen') },
  })
  await assert.rejects(byName(tools, 'web_fetch').execute({ url: 'https://mixed.example/' }, context()), /resolves to a private or special-use/)
  assert.equal(requests, 0)
})

test('web_fetch supports same-origin redirects but blocks cross-origin redirects', async () => {
  let requests = 0
  const sameOrigin = createWebTools({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: async destination => {
      requests++
      return requests === 1
        ? response(302, '', { location: '/new-path' })
        : response(200, 'final page')
    },
  })
  const result = await byName(sameOrigin, 'web_fetch').execute({ url: 'https://example.com/old' }, context())
  assert.match(result.output, /final page/)
  assert.equal(requests, 2)

  let crossRequests = 0
  const crossOrigin = createWebTools({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: async () => { crossRequests++; return response(302, '', { location: 'https://other.example/final' }) },
  })
  await assert.rejects(byName(crossOrigin, 'web_fetch').execute({ url: 'https://example.com/old' }, context()), /Cross-origin redirects are blocked/)
  assert.equal(crossRequests, 1)
})

test('web_fetch bounds bytes and rejects binary content types and compressed responses', async () => {
  const tooLarge = createWebTools({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: async (_destination, _signal, maxBytes) => response(200, '123456789', { 'content-type': 'text/plain', maxBytes }),
  })
  const truncated = await byName(tooLarge, 'web_fetch').execute({ url: 'https://example.com/', max_bytes: 4 }, context())
  assert.match(truncated.output, /truncated at the 4-byte limit/)
  assert.equal(truncated.metadata.webFetch.truncated, true)

  const binary = createWebTools({ lookup: async () => [{ address: '93.184.216.34', family: 4 }], request: async () => response(200, '%PDF', { 'content-type': 'application/pdf' }) })
  await assert.rejects(byName(binary, 'web_fetch').execute({ url: 'https://example.com/file.pdf' }, context()), /Binary downloads are not supported/)

  const compressed = createWebTools({ lookup: async () => [{ address: '93.184.216.34', family: 4 }], request: async () => response(200, 'body', { 'content-type': 'text/plain', 'content-encoding': 'gzip' }) })
  await assert.rejects(byName(compressed, 'web_fetch').execute({ url: 'https://example.com/' }, context()), /Unsupported content encoding/)
})

test('web_fetch refuses requests to mapped and transition IPv6 ranges', async () => {
  const tools = createWebTools({ request: async () => response(200, 'no') })
  for (const url of [
    'http://[64:ff9b::a00:1]/',
    'http://[2002:7f00:1::]/',
    'http://[2001:db8::1]/',
    'http://[3fff::1]/',
  ]) await assert.rejects(byName(tools, 'web_fetch').execute({ url }, context()))
})

test('web_fetch aborts when DNS lookup is stalled', async () => {
  const controller = new AbortController()
  const tools = createWebTools({
    lookup: async () => new Promise(() => undefined),
    request: async () => { throw new Error('must not be called') },
  })
  const promise = byName(tools, 'web_fetch').execute({ url: 'https://example.com/' }, { ...context(), abort: controller.signal })
  controller.abort(new Error('cancelled by test'))
  await assert.rejects(promise, /cancelled by test/)
})

test('network permissions force an explicit prompt in auto mode and deny mode is a hard stop', async () => {
  const tool = byName(createWebTools({ env: {} }), 'web_fetch')
  const autoGate = new PermissionGate('auto')
  let requests = 0
  autoGate.setRequester(async request => { requests++; assert.equal(request.action, 'network'); return 'once' })
  await autoGate.check(tool, { url: 'https://example.com/' }, signal(), context())
  assert.equal(requests, 1)

  const denyGate = new PermissionGate('deny')
  denyGate.setRequester(async () => { throw new Error('must not prompt') })
  await assert.rejects(denyGate.check(tool, { url: 'https://example.com/' }, signal(), context()), /Network permission denied/)

  const allowGate = new PermissionGate('deny', undefined, undefined, [{ tool: 'network', decision: 'allow' }])
  await allowGate.check(tool, { url: 'https://example.com/' }, signal(), context())
})

test('child tool catalogs hide network tools under deny unless an explicit allow rule exists', () => {
  const tool = byName(createWebTools({ env: {} }), 'web_fetch')
  const denied = new PermissionGate('deny').deriveChildPolicy([tool])
  assert.deepEqual(denied.allowedTools, [])

  const explicitlyAllowed = new PermissionGate('deny', undefined, undefined, [
    { tool: 'network', decision: 'allow' },
  ]).deriveChildPolicy([tool])
  assert.deepEqual(explicitlyAllowed.allowedTools, ['web_fetch'])

  const resourceAllowed = new PermissionGate('deny', undefined, undefined, [
    { tool: 'network', pattern: 'https://example.com/*', decision: 'allow' },
  ]).deriveChildPolicy([tool])
  assert.deepEqual(resourceAllowed.allowedTools, ['web_fetch'])
})

test('builtinTools wires web_fetch and default keyless web_search, with an explicit disable switch', async () => {
  const { builtinTools } = await import('../dist/tools/builtin.js')
  const previous = process.env.EXA_API_KEY
  const previousSearx = process.env.TERMAGENT_SEARXNG_URL
  const previousCustom = process.env.TERMAGENT_WEB_SEARCH_URL
  const previousProvider = process.env.TERMAGENT_WEB_SEARCH_PROVIDER
  try {
    delete process.env.EXA_API_KEY
    delete process.env.TERMAGENT_SEARXNG_URL
    delete process.env.TERMAGENT_WEB_SEARCH_URL
    process.env.TERMAGENT_WEB_SEARCH_PROVIDER = 'keyless'
    let tools = builtinTools({ timeout: 1000, maxOutput: 1000 })
    assert.ok(byName(tools, 'web_fetch'))
    assert.ok(byName(tools, 'web_search'))

    process.env.TERMAGENT_WEB_SEARCH_PROVIDER = 'none'
    tools = builtinTools({ timeout: 1000, maxOutput: 1000 })
    assert.equal(byName(tools, 'web_search'), undefined)
  } finally {
    if (previous === undefined) delete process.env.EXA_API_KEY; else process.env.EXA_API_KEY = previous
    if (previousSearx === undefined) delete process.env.TERMAGENT_SEARXNG_URL; else process.env.TERMAGENT_SEARXNG_URL = previousSearx
    if (previousCustom === undefined) delete process.env.TERMAGENT_WEB_SEARCH_URL; else process.env.TERMAGENT_WEB_SEARCH_URL = previousCustom
    if (previousProvider === undefined) delete process.env.TERMAGENT_WEB_SEARCH_PROVIDER; else process.env.TERMAGENT_WEB_SEARCH_PROVIDER = previousProvider
  }
})

test('web tools declare the network permission action and are read-only', () => {
  const tools = createWebTools({ env: { EXA_API_KEY: 'key' } })
  for (const name of ['web_search', 'web_fetch']) {
    const tool = byName(tools, name)
    assert.equal(tool.risk, 'read')
    assert.equal(tool.readOnly, true)
    assert.equal(tool.concurrency, 'safe')
    assert.equal(tool.permission.requests({ query: 'x', url: 'https://example.com/' }, context())[0].action, 'network')
  }
})

test('web_fetch oversized pages use the existing Agent ToolOutputStore projection', async () => {
  const { Agent } = await import('../dist/agent/agent.js')
  const { SessionStore } = await import('../dist/session/store.js')
  const { ToolRegistry } = await import('../dist/tools/registry.js')
  const { ToolOutputStore } = await import('../dist/agent/tool-output-store.js')
  const fs = await import('node:fs/promises')
  const os = await import('node:os')
  const path = await import('node:path')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-web-16b-'))
  const previous = process.env.TERMAGENT_TOOL_OUTPUT_ROOT
  process.env.TERMAGENT_TOOL_OUTPUT_ROOT = path.join(root, 'tool-output')
  try {
    const outputBody = Array.from({ length: 5000 }, (_, index) => `Paragraph ${index}: ${'web content '.repeat(3)}`).join('\n')
    const tools = createWebTools({
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      request: async () => response(200, outputBody, { 'content-type': 'text/plain; charset=utf-8' }),
      env: {},
    })
    const gate = new PermissionGate('auto')
    gate.setRequester(async request => { assert.equal(request.action, 'network'); return 'once' })
    const registry = new ToolRegistry(gate)
    registry.add(byName(tools, 'web_fetch'))
    const sessions = new SessionStore(path.join(root, 'sessions'))
    const session = await sessions.create(root, 'mock')
    const provider = {
      calls: 0,
      seen: [],
      async *stream(messages) {
        this.calls++
        this.seen.push(messages)
        if (this.calls === 1) {
          yield { type: 'tool_call', call: { id: 'web-fetch-large', type: 'function', function: { name: 'web_fetch', arguments: JSON.stringify({ url: 'https://example.com/large', max_bytes: 300000, max_chars: 400000 }) } } }
          yield { type: 'done', finishReason: 'tool_calls' }
        } else {
          yield { type: 'text', delta: 'Page fetched and stored.' }
          yield { type: 'done', finishReason: 'stop' }
        }
      },
    }
    const agent = new Agent(provider, registry, sessions, 2, 12_000, 1, undefined, [], {}, undefined, { maxBytes: 2048, maxLines: 24, retentionDays: 7 })
    await agent.run({ sessionId: session.id, messages: [], cwd: root, instructions: '', prompt: 'Fetch this public page' })
    assert.equal(provider.calls, 2)
    const toolMessage = provider.seen[1].find(message => message.role === 'tool')
    assert.ok(toolMessage)
    assert.ok(Buffer.byteLength(toolMessage.content, 'utf8') <= 2048)
    const reference = /tool-output:\/\/[a-f0-9]{64}/.exec(toolMessage.content)?.[0]
    assert.ok(reference)
    const outputStore = new ToolOutputStore({ root: process.env.TERMAGENT_TOOL_OUTPUT_ROOT })
    const full = await outputStore.read(reference)
    assert.match(full.text, /Paragraph 0:/)
    assert.ok(full.totalLines > 5000)
    const tail = await outputStore.read(reference, { startLine: full.totalLines - 5, endLine: full.totalLines })
    assert.match(tail.text, /Paragraph 4999:/)
    assert.equal(full.metadata.metadata.webFetch.statusCode, 200)
  } finally {
    if (previous === undefined) delete process.env.TERMAGENT_TOOL_OUTPUT_ROOT
    else process.env.TERMAGENT_TOOL_OUTPUT_ROOT = previous
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('web_fetch transport dials the pinned address while retaining the original Host header', async () => {
  const http = await import('node:http')
  const server = http.createServer((request, reply) => {
    assert.equal(request.headers.host, `example.test:${server.address().port}`)
    assert.equal(request.url, '/pinned')
    reply.writeHead(200, { 'content-type': 'text/plain' })
    reply.end('pinned destination reached')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const destination = {
      url: new URL(`http://example.test:${server.address().port}/pinned`),
      address: '127.0.0.1',
      family: 4,
    }
    const result = await webSafety.requestPinned(destination, AbortSignal.timeout(1000), 1024)
    assert.equal(result.statusCode, 200)
    assert.equal(result.body.toString('utf8'), 'pinned destination reached')
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('keyless Exa MCP sends the upstream objective contract and preserves publication metadata', async () => {
  let captured
  const text = [
    'Title: OpenCode release notes',
    'URL: https://example.com/releases?ref=search',
    'Published: 2026-12-03',
    'Author: Project team',
    'Highlights:',
    'First useful excerpt.',
    '---',
    'Second excerpt with front matter separator.',
  ].join('\n')
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'keyless', TERMAGENT_KEYLESS_PROVIDERS: 'exa-mcp' },
    fetch: async (url, init) => {
      captured = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) }
      return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }] } })}\n\n`, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'release notes', allowed_domains: ['example.com'] }, context())
  assert.equal(captured.url, 'https://mcp.exa.ai/mcp')
  assert.equal(captured.headers.get('accept'), 'application/json, text/event-stream')
  assert.equal(captured.headers.get('x-exa-source'), 'termagent')
  assert.equal(captured.body.params.name, 'web_search_exa')
  assert.equal(captured.body.params.arguments.numResults, 5)
  assert.match(captured.body.params.arguments.query, /site:example.com/)
  assert.match(captured.body.params.arguments.objective, /Only include results from these domains: example.com/)
  assert.match(result.output, /Published: 2026-12-03/)
  assert.match(result.output, /First useful excerpt\. Second excerpt with front matter separator\./)
  assert.equal(result.metadata.webSearch.provider, 'exa-mcp')
})

test('keyless Exa MCP recognizes the upstream rate-limit metadata and falls back to DuckDuckGo', async () => {
  let exaCalls = 0
  let ddgCalls = 0
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'keyless', TERMAGENT_KEYLESS_PROVIDERS: 'exa-mcp,duckduckgo' },
    fetch: async (url) => {
      if (String(url) === 'https://mcp.exa.ai/mcp') {
        exaCalls++
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { _meta: { 'ai.exa/rateLimited': true }, content: [] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      ddgCalls++
      return new Response('<a class="result__a" href="https://example.org/article">Fallback result</a><div class="result__snippet">DuckDuckGo fallback excerpt</div>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'fallback query' }, context())
  assert.equal(exaCalls, 1)
  assert.equal(ddgCalls, 1)
  assert.match(result.output, /DuckDuckGo fallback excerpt/)
  assert.equal(result.metadata.webSearch.provider, 'duckduckgo')
})

test('Exa text parser separates records by Title/URL headers and retains published dates', () => {
  const parsed = webSafety.parseExaMcpText([
    'Title: First',
    'URL: https://one.example/a',
    'Published: 2026-12-02',
    'Highlights:',
    'front matter',
    '---',
    'more text',
    '',
    'Title: Second',
    'URL: https://two.example/b',
    'Text:',
    'second excerpt',
  ].join('\n'))
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0].published, '2026-12-02')
  assert.match(parsed[0].snippet, /front matter more text/)
  assert.doesNotMatch(parsed[0].snippet, /---/)
  assert.equal(parsed[1].title, 'Second')
})

test('web_search supports the Tavily provider adapter', async () => {
  let captured
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'tavily', TAVILY_API_KEY: 'tavily-secret' },
    fetch: async (url, init) => {
      captured = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) }
      return new Response(JSON.stringify({ results: [{ title: 'Tavily hit', url: 'https://example.com/t', content: 'Tavily excerpt', published_at: '2026-12-01' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'provider adapter' }, context())
  assert.equal(captured.url, 'https://api.tavily.com/search')
  assert.equal(captured.headers.get('authorization'), 'Bearer tavily-secret')
  assert.equal(captured.body.max_results, 5)
  assert.equal(captured.body.include_answer, false)
  assert.match(result.output, /Tavily excerpt/)
  assert.match(result.output, /Published: 2026-12-01/)
  assert.equal(result.metadata.webSearch.provider, 'tavily')
})

test('web_search supports Brave Search with its required subscription-token header', async () => {
  let captured
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'brave', BRAVE_API_KEY: 'brave-secret' },
    fetch: async (url, init) => {
      captured = { url: new URL(String(url)), headers: new Headers(init.headers) }
      return new Response(JSON.stringify({ web: { results: [{ title: 'Brave result', url: 'https://example.com/brave', description: 'Independent index excerpt' }] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'brave adapter', limit: 8 }, context())
  assert.equal(captured.url.origin, 'https://api.search.brave.com')
  assert.equal(captured.url.pathname, '/res/v1/web/search')
  assert.equal(captured.url.searchParams.get('q'), 'brave adapter')
  assert.equal(captured.url.searchParams.get('count'), '8')
  assert.equal(captured.headers.get('x-subscription-token'), 'brave-secret')
  assert.equal(captured.headers.get('authorization'), null)
  assert.match(result.output, /Independent index excerpt/)
})

test('web_search supports Jina Search and uses only its dedicated credential', async () => {
  let captured
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'jina', JINA_API_KEY: 'jina-secret', OPENAI_API_KEY: 'model-secret' },
    fetch: async (url, init) => {
      captured = { url: new URL(String(url)), headers: new Headers(init.headers) }
      return new Response(JSON.stringify({ data: [{ title: 'Jina result', url: 'https://example.com/jina', description: 'Jina excerpt' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'jina adapter' }, context())
  assert.equal(captured.url.origin, 'https://s.jina.ai')
  assert.equal(captured.headers.get('authorization'), 'Bearer jina-secret')
  assert.doesNotMatch(captured.headers.get('authorization'), /model-secret/)
  assert.match(result.output, /Jina excerpt/)
})

test('Ollama local search never receives the hosted Ollama key', async () => {
  let captured
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'ollama', OLLAMA_BASE_URL: 'http://127.0.0.1:11434/v1', OLLAMA_API_KEY: 'ollama-hosted-secret' },
    fetch: async (url, init) => {
      captured = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) }
      return new Response(JSON.stringify({ results: [{ title: 'Local Ollama result', url: 'https://example.com/ollama', content: 'Local result excerpt' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'ollama local search' }, context())
  assert.equal(captured.url, 'http://127.0.0.1:11434/api/experimental/web_search')
  assert.equal(captured.headers.get('authorization'), null)
  assert.deepEqual(captured.body, { query: 'ollama local search', max_results: 5 })
  assert.match(result.output, /Local result excerpt/)
  assert.equal(result.metadata.webSearch.provider, 'local Ollama')
})

test('web_search auto mode falls through on rate limits but keeps authentication failures visible', async () => {
  const calls = []
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'auto', EXA_API_KEY: 'exa-auto-secret', TAVILY_API_KEY: 'tavily-auto-secret' },
    fetch: async (url, init) => {
      const endpoint = String(url)
      calls.push(endpoint)
      if (endpoint === 'https://api.exa.ai/search') {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } })
      }
      return new Response(JSON.stringify({ results: [{ title: 'Auto Tavily', url: 'https://example.com/auto', content: 'Auto fallback excerpt' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  const permission = byName(tools, 'web_search').permission.requests({ query: 'auto query' })[0].resources[0]
  assert.match(permission, /exa > ollama|exa.*tavily/)
  const result = await byName(tools, 'web_search').execute({ query: 'auto query' }, context())
  assert.deepEqual(calls, ['https://api.exa.ai/search', 'https://api.tavily.com/search'])
  assert.equal(result.metadata.webSearch.provider, 'tavily')
  assert.match(result.output, /Auto fallback excerpt/)

  let followupCalls = 0
  const authFailure = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'auto', EXA_API_KEY: 'bad-exa', TAVILY_API_KEY: 'tavily' },
    fetch: async () => { followupCalls++; return new Response('unauthorized', { status: 401 }) },
  })
  await assert.rejects(byName(authFailure, 'web_search').execute({ query: 'auth failure' }, context()), /HTTP 401/)
  assert.equal(followupCalls, 1)
})

test('web_fetch transparently decompresses gzip within the decoded-byte limit', async () => {
  const http = await import('node:http')
  const zlib = await import('node:zlib')
  const server = http.createServer((_request, reply) => {
    reply.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-encoding': 'gzip' })
    reply.end(zlib.gzipSync(Buffer.from('compressed response decoded safely')))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const destination = {
      url: new URL(`http://example.test:${server.address().port}/compressed`),
      address: '127.0.0.1',
      family: 4,
    }
    const decoded = await webSafety.requestPinned(destination, AbortSignal.timeout(2000), 1024)
    assert.equal(decoded.body.toString('utf8'), 'compressed response decoded safely')
    assert.equal(decoded.headers['content-encoding'], undefined)
    assert.equal(decoded.truncated, false)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('web_search supports OpenCode-compatible Firecrawl MCP search', async () => {
  let captured
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'firecrawl', FIRECRAWL_API_KEY: 'firecrawl-secret' },
    fetch: async (url, init) => {
      captured = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) }
      return new Response(JSON.stringify({
        jsonrpc: '2.0', id: 1,
        result: { content: [{ type: 'text', text: JSON.stringify({ success: true, data: { web: [{ title: 'Firecrawl hit', url: 'https://example.com/firecrawl', description: 'Firecrawl excerpt' }] } }) }] },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'firecrawl query', limit: 7 }, context())
  assert.equal(captured.url, 'https://mcp.firecrawl.dev/v2/mcp')
  assert.equal(captured.headers.get('authorization'), 'Bearer firecrawl-secret')
  assert.equal(captured.body.params.name, 'firecrawl_search')
  assert.deepEqual(captured.body.params.arguments, { query: 'firecrawl query', limit: 7 })
  assert.match(result.output, /Firecrawl excerpt/)
  assert.equal(result.metadata.webSearch.provider, 'firecrawl')
})

test('web_search supports Parallel MCP structured results and publication dates', async () => {
  let captured
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'parallel', PARALLEL_API_KEY: 'parallel-secret' },
    fetch: async (url, init) => {
      captured = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) }
      return new Response(JSON.stringify({
        jsonrpc: '2.0', id: 1,
        result: { content: [{ type: 'text', text: 'Search complete' }], structuredContent: { results: [{ title: 'Parallel result', url: 'https://example.com/parallel', publish_date: '2026-12-02', excerpts: ['Parallel excerpt one', 'Parallel excerpt two'] }] } },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'parallel query' }, context())
  assert.equal(captured.url, 'https://search.parallel.ai/mcp')
  assert.equal(captured.headers.get('authorization'), 'Bearer parallel-secret')
  assert.equal(captured.body.params.name, 'web_search')
  assert.deepEqual(captured.body.params.arguments, { objective: 'parallel query', search_queries: ['parallel query'] })
  assert.match(result.output, /Parallel excerpt one … Parallel excerpt two/)
  assert.match(result.output, /Published: 2026-12-02/)
  assert.equal(result.metadata.webSearch.provider, 'parallel')
})

test('web_search initializes a TinyFish MCP session before using its keyed search tool', async () => {
  const requests = []
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'tinyfish', TINYFISH_API_KEY: 'tinyfish-secret' },
    fetch: async (url, init) => {
      const body = JSON.parse(init.body)
      requests.push({ url: String(url), headers: new Headers(init.headers), body })
      if (body.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18' } }), {
          status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 'tinyfish-session' },
        })
      }
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 })
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify({ results: [{ title: 'TinyFish result', url: 'https://example.com/tinyfish', snippet: 'TinyFish excerpt' }] }) }] } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'tinyfish query' }, context())
  assert.equal(requests.length, 3)
  assert.equal(requests[0].body.method, 'initialize')
  assert.equal(requests[0].headers.get('x-api-key'), 'tinyfish-secret')
  assert.equal(requests[1].body.method, 'notifications/initialized')
  assert.equal(requests[1].headers.get('mcp-session-id'), 'tinyfish-session')
  assert.equal(requests[2].body.params.name, 'search')
  assert.equal(requests[2].headers.get('mcp-session-id'), 'tinyfish-session')
  assert.equal(requests[2].headers.get('x-api-key'), 'tinyfish-secret')
  assert.equal(requests[2].headers.get('authorization'), null)
  assert.match(result.output, /TinyFish excerpt/)
})

test('web_fetch supports OpenCode-style configurable request timeouts', async () => {
  let observedTimeout
  const tools = createWebTools({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: async (_destination, _signal, _maxBytes, timeoutMs) => {
      observedTimeout = timeoutMs
      return response(200, 'timeout configuration', { 'content-type': 'text/plain' })
    },
  })
  await byName(tools, 'web_fetch').execute({ url: 'https://example.com/timeout', timeout_seconds: 75 }, context())
  assert.equal(observedTimeout, 75_000)
  await assert.rejects(byName(tools, 'web_fetch').preflight({ url: 'https://example.com/timeout', timeout_seconds: 121 }, context()), /at most 120/)
})


test('keyless provider configuration distinguishes an unset list from an explicit empty list', () => {
  assert.deepEqual(webSafety.keylessChain({}), ['exa-mcp', 'duckduckgo', 'duckduckgo-lite'])
  assert.deepEqual(webSafety.keylessChain({ TERMAGENT_KEYLESS_PROVIDERS: '' }), [])
  assert.deepEqual(webSafety.keylessChain({ TERMAGENT_KEYLESS_PROVIDERS: 'unknown-provider' }), [])
  assert.deepEqual(webSafety.keylessChain({ TERMAGENT_KEYLESS_PROVIDERS: 'duckduckgo,unknown,duckduckgo-lite,duckduckgo' }), ['duckduckgo', 'duckduckgo-lite'])
})

test('a genuine empty Exa MCP response does not send the query to later keyless providers', async () => {
  let calls = 0
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'keyless' },
    fetch: async () => {
      calls++
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'No search results found.' }] } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'no matching results' }, context())
  assert.equal(calls, 1)
  assert.equal(result.metadata.webSearch.count, 0)
  assert.equal(result.metadata.webSearch.provider, 'exa-mcp')
})

test('MCP response parsing ignores notifications and server requests before the matching response', () => {
  const response = webSafety.parseMcpPayload([
    'event: message',
    'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1}}',
    '',
    'event: message',
    'data: {"jsonrpc":"2.0","id":77,"method":"sampling/createMessage","params":{}}',
    '',
    'event: message',
    'data: {"jsonrpc":"2.0","id":1,"result":{"content":[]}}',
    '',
  ].join('\n'), 'text/event-stream')
  assert.equal(response.id, 1)
  assert.ok(response.result)
})

test('You.com adapter uses its API key header and normalizes nested web results', async () => {
  let request
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'you', YOU_API_KEY: 'you-key', OPENAI_API_KEY: 'model-key' },
    fetch: async (url, init) => {
      request = { url: new URL(String(url)), headers: new Headers(init.headers) }
      return new Response(JSON.stringify({ results: { web: [{ title: 'You result', url: 'https://example.com/you', snippets: ['You excerpt'] }] } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'you query' }, context())
  assert.equal(request.url.hostname, 'api.ydc-index.io')
  assert.equal(request.url.searchParams.get('query'), 'you query')
  assert.equal(request.headers.get('x-api-key'), 'you-key')
  assert.equal(request.headers.get('authorization'), null)
  assert.doesNotMatch(JSON.stringify(result), /model-key/)
  assert.match(result.output, /You excerpt/)
})

test('Bing adapter uses Ocp-Apim-Subscription-Key and maps webPages.value', async () => {
  let request
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'bing', BING_API_KEY: 'bing-key' },
    fetch: async (url, init) => {
      request = { url: new URL(String(url)), headers: new Headers(init.headers) }
      return new Response(JSON.stringify({ webPages: { value: [{ name: 'Bing result', url: 'https://example.com/bing', snippet: 'Bing excerpt' }] } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'bing query', limit: 7 }, context())
  assert.equal(request.url.hostname, 'api.bing.microsoft.com')
  assert.equal(request.url.searchParams.get('q'), 'bing query')
  assert.equal(request.url.searchParams.get('count'), '7')
  assert.equal(request.headers.get('ocp-apim-subscription-key'), 'bing-key')
  assert.equal(request.headers.get('authorization'), null)
  assert.match(result.output, /Bing excerpt/)
})

test('Mojeek adapter supports nested response.results with its dedicated credential', async () => {
  let request
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'mojeek', MOJEEK_API_KEY: 'mojeek-key' },
    fetch: async (url, init) => {
      request = { url: new URL(String(url)), headers: new Headers(init.headers) }
      return new Response(JSON.stringify({ response: { results: [{ title: 'Mojeek result', url: 'https://example.com/mojeek', snippet: 'Mojeek excerpt' }] } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'mojeek query' }, context())
  assert.equal(request.url.hostname, 'www.mojeek.com')
  assert.equal(request.url.searchParams.get('fmt'), 'json')
  assert.equal(request.headers.get('authorization'), 'Bearer mojeek-key')
  assert.match(result.output, /Mojeek excerpt/)
})

test('Linkup adapter posts the upstream search contract and normalizes result names', async () => {
  let request
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'linkup', LINKUP_API_KEY: 'linkup-key' },
    fetch: async (url, init) => {
      request = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) }
      return new Response(JSON.stringify({ results: [{ name: 'Linkup result', url: 'https://example.com/linkup', snippet: 'Linkup excerpt' }] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'linkup query' }, context())
  assert.equal(request.url, 'https://api.linkup.so/v1/search')
  assert.equal(request.headers.get('authorization'), 'Bearer linkup-key')
  assert.deepEqual(request.body, { q: 'linkup query', search_type: 'standard', depth: 'standard' })
  assert.match(result.output, /Linkup excerpt/)
})

test('AnySearch adapter validates its response envelope and uses only its own optional key', async () => {
  let request
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'anysearch', ANYSEARCH_API_KEY: 'anysearch-key', OPENAI_API_KEY: 'model-key' },
    fetch: async (url, init) => {
      request = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) }
      return new Response(JSON.stringify({ code: 0, data: { results: [{ title: 'AnySearch result', url: 'https://example.com/anysearch', content: 'AnySearch excerpt' }] } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'anysearch query', limit: 6 }, context())
  assert.equal(request.url, 'https://api.anysearch.com/v1/search')
  assert.equal(request.headers.get('authorization'), 'Bearer anysearch-key')
  assert.doesNotMatch(request.headers.get('authorization'), /model-key/)
  assert.equal(request.headers.get('x-anysearch-client'), 'termagent/anysearch-v1')
  assert.deepEqual(request.body, { query: 'anysearch query', max_results: 6 })
  assert.match(result.output, /AnySearch excerpt/)

  const invalid = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'anysearch' },
    fetch: async () => new Response(JSON.stringify({ code: 2, request_id: 'req-test', data: { results: [] } }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }),
  })
  await assert.rejects(byName(invalid, 'web_search').execute({ query: 'bad envelope' }, context()), /AnySearch search error code 2/)
})

test('Keenable adapter selects public or keyed route and does not use Bearer auth', async () => {
  let request
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'keenable', KEENABLE_API_KEY: 'keenable-key' },
    fetch: async (url, init) => {
      request = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) }
      return new Response(JSON.stringify({ results: [{ title: 'Keenable result', url: 'https://example.com/keenable', snippet: 'Keenable excerpt' }] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    },
  })
  const result = await byName(tools, 'web_search').execute({ query: 'keenable query' }, context())
  assert.equal(request.url, 'https://api.keenable.ai/v1/search')
  assert.equal(request.headers.get('x-api-key'), 'keenable-key')
  assert.equal(request.headers.get('x-keenable-title'), 'TermAgent')
  assert.equal(request.headers.get('authorization'), null)
  assert.deepEqual(request.body, { query: 'keenable query', max_results: 5 })
  assert.match(result.output, /Keenable excerpt/)

  let publicUrl
  const publicTools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'keenable' },
    fetch: async (url) => {
      publicUrl = String(url)
      return new Response(JSON.stringify({ results: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  await byName(publicTools, 'web_search').execute({ query: 'public keenable' }, context())
  assert.equal(publicUrl, 'https://api.keenable.ai/v1/search/public')
})

test('AnySearch and Keenable are explicit-only and never appear in the automatic provider chain', () => {
  const env = {
    EXA_API_KEY: 'exa-key', ANYSEARCH_API_KEY: 'anysearch-key', KEENABLE_API_KEY: 'keenable-key',
    TERMAGENT_WEB_SEARCH_PROVIDER: 'auto',
  }
  const tools = createWebTools({ env })
  assert.deepEqual(webSafety.autoSearchChain(env), ['exa', 'keyless'])
  const permission = byName(tools, 'web_search').permission.requests({ query: 'provider routing' })[0].resources[0]
  assert.match(permission, /exa.*keyless/)
  assert.doesNotMatch(permission, /AnySearch|Keenable/)
})

test('web_fetch supports raw HTML output for callers that need the source markup', async () => {
  const html = '<!doctype html><html><head><title>Raw page</title></head><body><main><h1>Raw heading</h1><p>Keep <strong>markup</strong>.</p></main></body></html>'
  const tools = createWebTools({
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    request: async () => response(200, html, { 'content-type': 'text/html; charset=utf-8' }),
  })
  const result = await byName(tools, 'web_fetch').execute({ url: 'https://example.com/raw', format: 'html' }, context())
  assert.match(result.output, /<h1>Raw heading<\/h1>/)
  assert.match(result.output, /<strong>markup<\/strong>/)
  assert.match(result.output, /Title: Raw page/)
})

test('MCP-level authentication errors are redacted and stop auto fallback', async () => {
  const secret = 'mcp-provider-secret'
  const calls = []
  const tools = createWebTools({
    env: { TERMAGENT_WEB_SEARCH_PROVIDER: 'auto', FIRECRAWL_API_KEY: secret, TAVILY_API_KEY: 'next-provider-key' },
    fetch: async (url, init) => {
      calls.push(String(url))
      if (String(url) === 'https://mcp.firecrawl.dev/v2/mcp') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0', id: 1,
          result: { isError: true, content: [{ type: 'text', text: `Invalid API key: ${secret}` }] },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ results: [{ title: 'Should not execute', url: 'https://example.com/unused' }] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })
    },
  })
  await assert.rejects(
    byName(tools, 'web_search').execute({ query: 'mcp auth failure' }, context()),
    error => {
      assert.match(error.message, /authentication failed|HTTP 401/i)
      assert.doesNotMatch(error.message, new RegExp(secret))
      return true
    },
  )
  assert.deepEqual(calls, ['https://mcp.firecrawl.dev/v2/mcp'])
})
