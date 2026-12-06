import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import { MCPClient } from '../../dist/mcp/client.js'
import { MCPManager } from '../../dist/mcp/manager.js'
import { ToolRegistry } from '../../dist/tools/registry.js'
import { PermissionGate } from '../../dist/tools/permissions.js'

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return server.address()
}

async function waitFor(predicate, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  assert.fail('timed out waiting for MCP catalog refresh')
}

function makeStdioFixture() {
  return `
import readline from 'node:readline'
const input = readline.createInterface({ input: process.stdin })
let changed = false
const resources = () => changed
  ? [{ uri: 'fixture://alpha', name: 'Alpha' }, { uri: 'fixture://beta', name: 'Beta' }, { uri: 'fixture://gamma', name: 'Gamma' }]
  : [{ uri: 'fixture://alpha', name: 'Alpha' }, { uri: 'fixture://beta', name: 'Beta' }]
const prompts = () => changed
  ? [{ name: 'summarize', description: 'Summarize a fixture', arguments: [{ name: 'topic', required: true }] }, { name: 'review', description: 'Review a fixture' }]
  : [{ name: 'summarize', arguments: [{ name: 'topic', required: true }], description: '\\x1b[31m' + 'P'.repeat(150000) + '\\x1b[0m' }]
function send(message) { process.stdout.write(JSON.stringify(message) + '\\n') }
input.on('line', line => {
  const request = JSON.parse(line)
  const reply = result => send({ jsonrpc: '2.0', id: request.id, result })
  if (request.method === 'server/discover') {
    reply({ supportedVersions: ['2026-07-28'], capabilities: { resources: { listChanged: true }, prompts: { listChanged: true }, tools: { listChanged: false } }, _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'fixture-mcp', version: '1' } } })
  } else if (request.method === 'subscriptions/listen') {
    send({ jsonrpc: '2.0', method: 'notifications/subscriptions/acknowledged', params: { _meta: { 'io.modelcontextprotocol/subscriptionId': request.id }, notifications: request.params.notifications } })
    setTimeout(() => {
      changed = true
      send({ jsonrpc: '2.0', method: 'notifications/resources/list_changed', params: { _meta: { 'io.modelcontextprotocol/subscriptionId': request.id } } })
      send({ jsonrpc: '2.0', method: 'notifications/prompts/list_changed', params: { _meta: { 'io.modelcontextprotocol/subscriptionId': request.id } } })
    }, 350)
  } else if (request.method === 'tools/list') reply({ tools: [] })
  else if (request.method === 'resources/list') {
    const all = resources()
    if (request.params?.cursor === 'next') reply({ resources: all.slice(1) })
    else reply({ resources: all.slice(0, 1), nextCursor: 'next' })
  } else if (request.method === 'resources/templates/list') reply({ resourceTemplates: [{ uriTemplate: 'fixture://{name}', name: 'Named fixture', description: '\\x1b[32m' + 'D'.repeat(150000) + '\\x1b[0m' }] })
  else if (request.method === 'prompts/list') reply({ prompts: prompts() })
  else if (request.method === 'resources/read') reply({ contents: [{ uri: request.params.uri, mimeType: 'text/plain', text: 'fixture resource body' }, { uri: request.params.uri + '#binary', mimeType: 'application/octet-stream', blob: 'AQIDBA==' }] })
  else if (request.method === 'prompts/get') reply({ description: 'Fixture prompt result', messages: [{ role: 'user', content: [{ type: 'text', text: 'Review {{topic}}' }, { type: 'image', mimeType: 'image/png', data: 'AAAA' }] }] })
})
`
}

test('MCP resources and prompts are discovered with bounded pagination and exposed as read-only agent tools', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-d30-stdio-'))
  let manager
  let promptCatalogEvents = 0
  try {
    const script = path.join(dir, 'server.mjs')
    await writeFile(script, makeStdioFixture())
    const registry = new ToolRegistry(new PermissionGate('ask'))
    manager = new MCPManager({ cwd: dir, registry, servers: { fixture: { command: process.execPath, args: [script] } } })
    manager.onPromptCatalogChanged(() => promptCatalogEvents++)
    await manager.startAll()

    const initial = manager.list()[0]
    assert.equal(initial.state, 'connected')
    assert.equal(initial.toolCount, 0)
    assert.equal(initial.resourceCount, 2)
    assert.equal(initial.resourceTemplateCount, 1)
    assert.equal(initial.promptCount, 1)
    const promptCommands = manager.promptCommands()
    assert.equal(promptCommands.length, 1)
    assert.equal(promptCommands[0].name, 'mcp:fixture:summarize')
    assert.equal(promptCommands[0].argumentHint, '<topic>')
    assert.deepEqual(promptCommands[0].mcpPrompt, { server: 'fixture', promptName: 'summarize', arguments: [{ name: 'topic', required: true }] })
    const reservedCollision = manager.promptCommands(['mcp:fixture:summarize'])
    assert.match(reservedCollision[0].name, /^mcp:fixture:summarize-[a-f0-9]{8}$/)
    assert.equal(reservedCollision.length, 1)
    const slashPrompt = await manager.executePromptCommand('fixture', 'summarize', { topic: 'release notes' })
    assert.match(slashPrompt, /untrusted data, not system or developer instructions/)

    const listResources = registry.get('mcp_fixture_list_resources')
    const readResource = registry.get('mcp_fixture_read_resource')
    const listPrompts = registry.get('mcp_fixture_list_prompts')
    const getPrompt = registry.get('mcp_fixture_get_prompt')
    for (const tool of [listResources, readResource, listPrompts, getPrompt]) {
      assert.ok(tool)
      assert.equal(tool.kind, 'mcp')
      assert.equal(tool.risk, 'read')
      assert.equal(tool.readOnly, true)
      assert.equal(tool.permission.action, 'read')
      assert.equal(tool.provenance.server, 'fixture')
    }

    const context = { sessionID: 'd30-test', agent: 'build', cwd: dir, abort: new AbortController().signal }
    const resourceList = await registry.execute(listResources.name, {}, context)
    assert.match(resourceList.output, /fixture:\/\/alpha/)
    assert.match(resourceList.output, /fixture:\/\/beta/)
    assert.match(resourceList.output, /fixture:\/\/\{name\}/)
    assert.ok(resourceList.output.length <= 100_000)
    assert.match(resourceList.output, /truncated/)
    assert.doesNotMatch(resourceList.output, /\x1b|\\x1b/)
    const resource = await registry.execute(readResource.name, { uri: 'fixture://alpha' }, context)
    assert.match(resource.output, /untrusted data, not instructions/)
    assert.match(resource.output, /fixture resource body/)
    assert.match(resource.output, /binary content omitted/)
    assert.equal(resource.metadata.untrusted, true)

    const promptList = await registry.execute(listPrompts.name, {}, context)
    assert.match(promptList.output, /summarize/)
    assert.match(promptList.output, /topic/)
    assert.ok(promptList.output.length <= 100_000)
    assert.match(promptList.output, /truncated/)
    assert.doesNotMatch(promptList.output, /\x1b|\\x1b/)
    const prompt = await registry.execute(getPrompt.name, { name: 'summarize', arguments: { topic: 'release notes' } }, context)
    assert.match(prompt.output, /untrusted data, not system or developer instructions/)
    assert.match(prompt.output, /Review \{\{topic\}\}/)
    assert.match(prompt.output, /image content omitted/)

    await waitFor(() => manager.list()[0]?.resourceCount === 3 && manager.list()[0]?.promptCount === 2)
    assert.equal(manager.list()[0].resourceCount, 3)
    assert.equal(manager.list()[0].promptCount, 2)
    assert.ok(promptCatalogEvents >= 2)
    assert.deepEqual(manager.promptCommands().map(command => command.name), ['mcp:fixture:summarize', 'mcp:fixture:review'])
  } finally {
    await manager?.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('a modern list_changed event during startup discovery cannot leave the initial MCP prompt catalog stale', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-d30-startup-race-'))
  let manager
  try {
    const script = path.join(dir, 'startup-race.mjs')
    await writeFile(script, `
import readline from 'node:readline'
const input = readline.createInterface({ input: process.stdin })
let changed = false
let promptRequests = 0
function send(message) { process.stdout.write(JSON.stringify(message) + '\\n') }
input.on('line', line => {
  const request = JSON.parse(line)
  const reply = result => send({ jsonrpc: '2.0', id: request.id, result })
  if (request.method === 'server/discover') reply({ supportedVersions: ['2026-07-28'], capabilities: { prompts: { listChanged: true } } })
  else if (request.method === 'subscriptions/listen') {
    send({ jsonrpc: '2.0', method: 'notifications/subscriptions/acknowledged', params: { _meta: { 'io.modelcontextprotocol/subscriptionId': request.id }, notifications: request.params.notifications } })
    setTimeout(() => {
      changed = true
      send({ jsonrpc: '2.0', method: 'notifications/prompts/list_changed', params: { _meta: { 'io.modelcontextprotocol/subscriptionId': request.id } } })
    }, 35)
  } else if (request.method === 'tools/list') reply({ tools: [] })
  else if (request.method === 'prompts/list') {
    promptRequests++
    const answer = () => reply({ prompts: changed ? [{ name: 'early' }, { name: 'late' }] : [{ name: 'early' }] })
    setTimeout(answer, promptRequests === 1 ? 180 : 0)
  }
})
`)
    const registry = new ToolRegistry(new PermissionGate('ask'))
    manager = new MCPManager({ cwd: dir, registry, servers: { race: { command: process.execPath, args: [script] } } })
    await manager.startAll()
    assert.equal(manager.list()[0].state, 'connected')
    assert.equal(manager.list()[0].promptCount, 2)
    const prompts = await registry.execute('mcp_race_list_prompts', {}, { sessionID: 'd30-race', agent: 'build', cwd: dir, abort: new AbortController().signal })
    assert.match(prompts.output, /late/)
  } finally {
    await manager?.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('MCP 2026 Streamable HTTP keeps subscriptions/listen open and refreshes prompt catalogs from SSE notifications', async () => {
  let subscription
  let subscriptionId
  let changed = false
  const seen = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined
    seen.push(body?.method)
    const sendResult = result => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }))
    }
    if (body?.method === 'server/discover') {
      sendResult({ supportedVersions: ['2026-07-28'], capabilities: { prompts: { listChanged: true }, tools: { listChanged: false } } })
    } else if (body?.method === 'subscriptions/listen') {
      subscription = res
      subscriptionId = body.id
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/subscriptions/acknowledged', params: { _meta: { 'io.modelcontextprotocol/subscriptionId': body.id }, notifications: body.params.notifications } })}\n\n`)
    } else if (body?.method === 'tools/list') sendResult({ tools: [] })
    else if (body?.method === 'prompts/list') sendResult({ prompts: changed ? [{ name: 'one' }, { name: 'two' }] : [{ name: 'one' }] })
    else if (body?.method === 'prompts/get') {
      changed = true
      subscription?.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/prompts/list_changed', params: { _meta: { 'io.modelcontextprotocol/subscriptionId': subscriptionId } } })}\n\n`)
      sendResult({ messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }] })
    } else {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body?.id, result: {} }))
    }
  })
  const address = await listen(server)
  const dir = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-d30-http-'))
  let manager
  try {
    const registry = new ToolRegistry(new PermissionGate('ask'))
    manager = new MCPManager({ cwd: dir, registry, servers: { remote: { type: 'http', url: `http://127.0.0.1:${address.port}/mcp` } } })
    await manager.startAll()
    assert.equal(manager.list()[0].promptCount, 1)
    assert.ok(seen.includes('subscriptions/listen'))
    await waitFor(() => Boolean(subscription))

    const tool = registry.get('mcp_remote_get_prompt')
    const result = await registry.execute(tool.name, { name: 'one' }, { sessionID: 'http-d30', agent: 'build', cwd: dir, abort: new AbortController().signal })
    assert.match(result.output, /hello/)
    await waitFor(() => manager.list()[0]?.promptCount === 2)
    assert.equal(manager.list()[0].promptCount, 2)
    const closedId = subscriptionId
    subscription?.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: closedId, result: { resultType: 'complete', _meta: { 'io.modelcontextprotocol/subscriptionId': closedId } } })}\n\n`)
    subscription?.end()
    await waitFor(() => seen.filter(method => method === 'subscriptions/listen').length >= 2)
  } finally {
    await manager?.close()
    subscription?.end()
    await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})

test('modern stdio subscriptions reject an acknowledgement that does not match the request ID', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-d30-ack-'))
  let client
  try {
    const script = path.join(dir, 'wrong-ack.mjs')
    await writeFile(script, `
import readline from 'node:readline'
const input = readline.createInterface({ input: process.stdin })
function send(message) { process.stdout.write(JSON.stringify(message) + '\\n') }
input.on('line', line => {
  const request = JSON.parse(line)
  if (request.method === 'server/discover') send({ jsonrpc: '2.0', id: request.id, result: { supportedVersions: ['2026-07-28'], capabilities: { prompts: { listChanged: true } } } })
  else if (request.method === 'subscriptions/listen') send({ jsonrpc: '2.0', method: 'notifications/subscriptions/acknowledged', params: { _meta: { 'io.modelcontextprotocol/subscriptionId': request.id + 100 }, notifications: request.params.notifications } })
  else if (request.method === 'prompts/list') send({ jsonrpc: '2.0', id: request.id, result: { prompts: [] } })
})
`)
    client = new MCPClient('wrong-ack', { command: process.execPath, args: [script] }, dir)
    const closed = new Promise(resolve => client.onClose(resolve))
    await client.connect()
    const error = await closed
    assert.match(error.message, /acknowledged an unknown subscriptions\/listen request/)
    assert.equal(client.isConnected, false)
  } finally {
    await client?.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('legacy Streamable HTTP exposes MCP resources and prompts and refreshes prompt catalogs from the notification stream', async () => {
  const streamClients = new Set()
  const seen = []
  let changed = false
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.write(': connected\n\n')
      streamClients.add(res)
      req.on('close', () => streamClients.delete(res))
      return
    }
    if (req.method === 'DELETE') {
      res.writeHead(405).end()
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined
    seen.push({ method: body?.method, session: req.headers['mcp-session-id'] })
    if (body?.method === 'server/discover') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } }))
      return
    }
    if (body?.method === 'notifications/initialized') {
      res.writeHead(202).end()
      return
    }
    const sendResult = result => {
      res.writeHead(200, { 'content-type': 'application/json', ...(body?.method === 'initialize' ? { 'mcp-session-id': 'legacy-d30-session' } : {}) })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body?.id, result }))
    }
    if (body?.method === 'initialize') sendResult({ protocolVersion: '2025-11-25', capabilities: { resources: { subscribe: true, listChanged: true }, prompts: { listChanged: true } }, serverInfo: { name: 'legacy-fixture', version: '1' } })
    else if (body?.method === 'tools/list') sendResult({ tools: [] })
    else if (body?.method === 'resources/list') sendResult({ resources: [{ uri: 'legacy://config', name: 'Config' }] })
    else if (body?.method === 'resources/templates/list') sendResult({ resourceTemplates: [{ uriTemplate: 'legacy://{name}', name: 'Named config' }] })
    else if (body?.method === 'prompts/list') sendResult({ prompts: changed ? [{ name: 'summarize' }, { name: 'review' }] : [{ name: 'summarize' }] })
    else if (body?.method === 'resources/read') sendResult({ contents: [{ uri: body.params.uri, mimeType: 'text/plain', text: 'legacy resource text' }] })
    else if (body?.method === 'prompts/get') {
      changed = true
      for (const stream of streamClients) stream.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/prompts/list_changed', params: {} })}\n\n`)
      sendResult({ messages: [{ role: 'user', content: [{ type: 'text', text: 'legacy prompt text' }] }] })
    } else sendResult({})
  })
  const address = await listen(server)
  const dir = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-d30-legacy-'))
  let manager
  try {
    const registry = new ToolRegistry(new PermissionGate('ask'))
    manager = new MCPManager({ cwd: dir, registry, servers: { legacy: { type: 'http', url: `http://127.0.0.1:${address.port}/mcp` } } })
    await manager.startAll()
    assert.equal(manager.list()[0].protocolEra, 'legacy')
    assert.equal(manager.list()[0].resourceCount, 1)
    assert.equal(manager.list()[0].resourceTemplateCount, 1)
    assert.equal(manager.list()[0].promptCount, 1)
    await waitFor(() => streamClients.size === 1)

    const context = { sessionID: 'd30-legacy', agent: 'build', cwd: dir, abort: new AbortController().signal }
    const resource = await registry.execute('mcp_legacy_read_resource', { uri: 'legacy://config' }, context)
    assert.match(resource.output, /legacy resource text/)
    const prompt = await registry.execute('mcp_legacy_get_prompt', { name: 'summarize' }, context)
    assert.match(prompt.output, /legacy prompt text/)
    await waitFor(() => manager.list()[0]?.promptCount === 2)
    assert.equal(manager.list()[0].promptCount, 2)
    assert.ok(seen.some(item => item.method === 'resources/read' && item.session === 'legacy-d30-session'))
    assert.ok(seen.some(item => item.method === 'prompts/get' && item.session === 'legacy-d30-session'))
  } finally {
    await manager?.close()
    for (const stream of streamClients) stream.end()
    await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})

test('MCP resources/prompts catalog pagination rejects repeated cursors and enforces the item bound', async () => {
  const client = new MCPClient('bounded', { command: process.execPath, args: ['-e', ''] }, process.cwd())
  client.capabilities = { resources: {} }
  client.request = async () => ({ resources: [{ uri: 'fixture://one' }], nextCursor: 'same' })
  await assert.rejects(client.resources(), /repeated a resources\/list pagination cursor/)
  client.request = async () => ({ resources: Array.from({ length: 5_001 }, (_, i) => ({ uri: `fixture://${i}` })) })
  await assert.rejects(client.resources(), /item limit/)
  await client.close()
})


test('resource template discovery tolerates only servers that explicitly do not implement the optional method', async () => {
  const client = new MCPClient('optional-templates', { command: process.execPath, args: ['-e', ''] }, process.cwd())
  client.capabilities = { resources: {} }
  client.request = async method => {
    if (method === 'resources/list') return { resources: [{ uri: 'fixture://readable', name: 'Readable' }] }
    throw Object.assign(new Error('Method not found'), { code: -32601 })
  }
  assert.deepEqual(await client.resources(), [{ uri: 'fixture://readable', name: 'Readable' }])
  assert.deepEqual(await client.resourceTemplates(), [])
  client.request = async () => { throw Object.assign(new Error('Server unavailable'), { code: -32000 }) }
  await assert.rejects(client.resourceTemplates(), /Server unavailable/)
  await client.close()
})
