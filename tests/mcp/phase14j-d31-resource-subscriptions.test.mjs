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

async function waitFor(predicate, message = 'timed out waiting for MCP resource notification', timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  assert.fail(message)
}

function modernStdioFixture() {
  return `
import readline from 'node:readline'
const input = readline.createInterface({ input: process.stdin })
function send(message) { process.stdout.write(JSON.stringify(message) + '\\n') }
input.on('line', line => {
  const request = JSON.parse(line)
  const reply = result => send({ jsonrpc: '2.0', id: request.id, result })
  if (request.method === 'server/discover') {
    reply({ supportedVersions: ['2026-07-28'], capabilities: { resources: { subscribe: true, listChanged: true } } })
  } else if (request.method === 'subscriptions/listen') {
    const notifications = request.params.notifications || {}
    send({ jsonrpc: '2.0', method: 'notifications/subscriptions/acknowledged', params: { _meta: { 'io.modelcontextprotocol/subscriptionId': request.id }, notifications } })
    for (const uri of notifications.resourceSubscriptions || []) {
      setTimeout(() => {
        send({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { _meta: { 'io.modelcontextprotocol/subscriptionId': request.id }, uri: 'fixture://not-requested' } })
        send({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { _meta: { 'io.modelcontextprotocol/subscriptionId': request.id }, uri } })
      }, 80)
    }
  } else if (request.method === 'tools/list') reply({ tools: [] })
  else if (request.method === 'resources/list') reply({ resources: [{ uri: 'fixture://alpha', name: 'Alpha' }] })
  else if (request.method === 'resources/templates/list') reply({ resourceTemplates: [] })
  else if (request.method === 'prompts/list') reply({ prompts: [] })
  else if (request.method === 'notifications/cancelled') {
    send({ jsonrpc: '2.0', id: request.params.requestId, result: { resultType: 'complete', _meta: { 'io.modelcontextprotocol/subscriptionId': request.params.requestId } } })
  }
})
`
}

test('modern stdio per-resource subscriptions filter notifications and restart the shared listener on unsubscribe', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-d31-modern-stdio-'))
  let client
  try {
    const script = path.join(dir, 'server.mjs')
    await writeFile(script, modernStdioFixture())
    client = new MCPClient('modern-resource', { command: process.execPath, args: [script] }, dir)
    const updates = []
    client.onResourceUpdated(uri => updates.push(uri))
    await client.connect()
    const status = await client.subscribeResource('fixture://alpha')
    assert.equal(status.protocolEra, 'modern')
    assert.deepEqual(status.requested, ['fixture://alpha'])
    assert.deepEqual(status.active, ['fixture://alpha'])
    await waitFor(() => updates.length === 1)
    assert.deepEqual(updates, ['fixture://alpha'])

    const removed = await client.unsubscribeResource('fixture://alpha')
    assert.deepEqual(removed.requested, [])
    assert.deepEqual(removed.active, [])
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.deepEqual(updates, ['fixture://alpha'])
    await assert.rejects(client.subscribeResource('bad\nuri'), /URI is invalid/)
  } finally {
    await client?.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('legacy stdio resource subscriptions use resources/subscribe and resources/unsubscribe', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-d31-legacy-stdio-'))
  let client
  try {
    const script = path.join(dir, 'legacy.mjs')
    await writeFile(script, `
import readline from 'node:readline'
const input = readline.createInterface({ input: process.stdin })
const subscriptions = new Set()
function send(message) { process.stdout.write(JSON.stringify(message) + '\\n') }
input.on('line', line => {
  const request = JSON.parse(line)
  const reply = result => send({ jsonrpc: '2.0', id: request.id, result })
  if (request.method === 'server/discover') send({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } })
  else if (request.method === 'initialize') reply({ protocolVersion: '2025-11-25', capabilities: { resources: { subscribe: true } }, serverInfo: { name: 'legacy', version: '1' } })
  else if (request.method === 'notifications/initialized') {}
  else if (request.method === 'resources/subscribe') {
    subscriptions.add(request.params.uri)
    reply({})
    setTimeout(() => {
      for (const uri of subscriptions) send({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri } })
      send({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri: 'legacy://not-requested' } })
    }, 35)
  } else if (request.method === 'resources/unsubscribe') {
    subscriptions.delete(request.params.uri)
    reply({})
  }
})
`)
    client = new MCPClient('legacy-resource', { command: process.execPath, args: [script] }, dir)
    const updates = []
    client.onResourceUpdated(uri => updates.push(uri))
    await client.connect()
    const status = await client.subscribeResource('legacy://config')
    assert.equal(status.protocolEra, 'legacy')
    assert.deepEqual(status.active, ['legacy://config'])
    await waitFor(() => updates.length === 1)
    assert.deepEqual(updates, ['legacy://config'])
    const removed = await client.unsubscribeResource('legacy://config')
    assert.deepEqual(removed.requested, [])
    assert.deepEqual(removed.active, [])
  } finally {
    await client?.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('modern Streamable HTTP resource subscriptions validate acknowledgement and deliver filtered updates', async () => {
  let stream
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
      sendResult({ supportedVersions: ['2026-07-28'], capabilities: { resources: { subscribe: true } } })
    } else if (body?.method === 'subscriptions/listen') {
      stream = res
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/subscriptions/acknowledged', params: { _meta: { 'io.modelcontextprotocol/subscriptionId': body.id }, notifications: body.params.notifications } })}\n\n`)
      for (const uri of body.params.notifications.resourceSubscriptions || []) {
        setTimeout(() => stream?.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { _meta: { 'io.modelcontextprotocol/subscriptionId': body.id }, uri } })}\n\n`), 50)
      }
      req.on('close', () => { if (!res.writableEnded) res.end() })
    } else {
      sendResult({})
    }
  })
  const address = await listen(server)
  const dir = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-d31-modern-http-'))
  let client
  try {
    client = new MCPClient('modern-http', { type: 'http', url: `http://127.0.0.1:${address.port}/mcp` }, dir)
    const updates = []
    client.onResourceUpdated(uri => updates.push(uri))
    await client.connect()
    const status = await client.subscribeResource('https://fixture.test/config')
    assert.deepEqual(status.active, ['https://fixture.test/config'])
    await waitFor(() => updates.length === 1)
    assert.deepEqual(updates, ['https://fixture.test/config'])
    assert.ok(seen.includes('subscriptions/listen'))
  } finally {
    await client?.close()
    stream?.end()
    await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})

test('legacy Streamable HTTP resource subscriptions receive updates on the existing GET event stream', async () => {
  let eventStream
  const subscriptions = new Set()
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.write(': connected\n\n')
      eventStream = res
      req.on('close', () => { if (eventStream === res) eventStream = undefined })
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined
    const sendResult = (result, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json', ...(body?.method === 'initialize' ? { 'mcp-session-id': 'd31-legacy-http' } : {}) })
      res.end(status === 202 ? '' : JSON.stringify({ jsonrpc: '2.0', id: body?.id, result }))
    }
    if (body?.method === 'server/discover') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } }))
    } else if (body?.method === 'initialize') sendResult({ protocolVersion: '2025-11-25', capabilities: { resources: { subscribe: true } }, serverInfo: { name: 'legacy-http', version: '1' } })
    else if (body?.method === 'notifications/initialized') sendResult({}, 202)
    else if (body?.method === 'resources/subscribe') {
      subscriptions.add(body.params.uri)
      sendResult({})
      setTimeout(() => {
        for (const uri of subscriptions) eventStream?.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri } })}\n\n`)
      }, 35)
    } else if (body?.method === 'resources/unsubscribe') {
      subscriptions.delete(body.params.uri)
      sendResult({})
    } else sendResult({})
  })
  const address = await listen(server)
  const dir = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-d31-legacy-http-'))
  let client
  try {
    client = new MCPClient('legacy-http', { type: 'http', url: `http://127.0.0.1:${address.port}/mcp` }, dir)
    const updates = []
    client.onResourceUpdated(uri => updates.push(uri))
    await client.connect()
    await waitFor(() => Boolean(eventStream), 'legacy HTTP event stream did not open')
    const status = await client.subscribeResource('config://app')
    assert.deepEqual(status.active, ['config://app'])
    await waitFor(() => updates.length === 1)
    assert.deepEqual(updates, ['config://app'])
    const removed = await client.unsubscribeResource('config://app')
    assert.deepEqual(removed.active, [])
  } finally {
    await client?.close()
    eventStream?.end()
    await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})

test('MCP manager restores live resource subscriptions after reconnect and exposes bounded update cursors', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-d31-manager-'))
  let manager
  try {
    const script = path.join(dir, 'managed.mjs')
    await writeFile(script, modernStdioFixture())
    const registry = new ToolRegistry(new PermissionGate('ask'))
    manager = new MCPManager({ cwd: dir, registry, servers: { fixture: { command: process.execPath, args: [script] } } })
    await manager.startAll()
    const first = await manager.subscribeResource('fixture', 'fixture://alpha')
    assert.deepEqual(first.active, ['fixture://alpha'])
    await waitFor(() => manager.listResourceUpdates(0).updates.length >= 1)
    const before = manager.listResourceUpdates(0)
    assert.equal(before.updates[0].server, 'fixture')
    assert.equal(before.updates[0].uri, 'fixture://alpha')

    const reconnected = await manager.reconnect('fixture')
    assert.equal(reconnected.state, 'connected')
    await waitFor(() => manager.resourceSubscriptionSummaries()[0]?.active.includes('fixture://alpha'))
    await waitFor(() => manager.listResourceUpdates(before.currentSequence).updates.length >= 1)
    const after = manager.listResourceUpdates(before.currentSequence, 1)
    assert.equal(after.updates.length, 1)
    assert.ok(after.nextSequence > before.currentSequence)
    assert.equal(after.hasMore, false)
  } finally {
    await manager?.close()
    await rm(dir, { recursive: true, force: true })
  }
})
