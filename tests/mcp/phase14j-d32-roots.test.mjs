import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { pathToFileURL } from 'node:url'
import http from 'node:http'
import { MCPClient } from '../../dist/mcp/client.js'
import { validateMCPServerConfig } from '../../dist/mcp/config.js'
import { MCPManager } from '../../dist/mcp/manager.js'
import { ToolRegistry } from '../../dist/tools/registry.js'
import { PermissionGate } from '../../dist/tools/permissions.js'

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return server.address()
}

async function waitFor(predicate, message = 'timed out waiting for MCP roots response', timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  assert.fail(message)
}

test('legacy stdio advertises roots and answers roots/list with the correctly encoded active workspace URI', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-d32-'))
  const workspace = path.join(dir, 'workspace # one ü')
  await mkdir(workspace)
  const resultFile = path.join(dir, 'server-results.json')
  let client
  try {
    const script = path.join(dir, 'server.mjs')
    await writeFile(script, `
import readline from 'node:readline'
import { writeFile } from 'node:fs/promises'
const input = readline.createInterface({ input: process.stdin })
const received = []
function send(message) { process.stdout.write(JSON.stringify(message) + '\\n') }
input.on('line', async line => {
  const request = JSON.parse(line)
  const reply = result => send({ jsonrpc: '2.0', id: request.id, result })
  if (request.method === 'server/discover') send({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } })
  else if (request.method === 'initialize') {
    await writeFile(process.env.RESULT_FILE, JSON.stringify({ capabilities: request.params.capabilities }))
    reply({ protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'roots-fixture', version: '1' } })
  } else if (request.method === 'notifications/initialized') {
    send({ jsonrpc: '2.0', id: 'server-roots-1', method: 'roots/list' })
    send({ jsonrpc: '2.0', id: 42, method: 'unknown/test' })
  } else if (!request.method && (request.result || request.error)) {
    received.push({ id: request.id, result: request.result, error: request.error })
    await writeFile(process.env.RESULT_FILE, JSON.stringify({ capabilities: JSON.parse(await (await import('node:fs/promises')).readFile(process.env.RESULT_FILE, 'utf8')).capabilities, received }))
  }
})
`)
    client = new MCPClient('legacy-roots', { command: process.execPath, args: [script], env: { RESULT_FILE: resultFile } }, workspace)
    await client.connect()
    await waitFor(async () => {
      try { const data = JSON.parse(await readFile(resultFile, 'utf8')); return data.received?.length === 2 } catch { return false }
    })
    const data = JSON.parse(await readFile(resultFile, 'utf8'))
    assert.deepEqual(data.capabilities, { roots: {} })
    const roots = data.received.find(item => item.id === 'server-roots-1')
    assert.deepEqual(roots.result.roots, [{ uri: pathToFileURL(workspace).href, name: path.basename(workspace) }])
    const unsupported = data.received.find(item => item.id === 42)
    assert.equal(unsupported.error.code, -32601)
  } finally {
    await client?.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('roots can be disabled and an unsolicited roots/list request is answered with method-not-found', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-d32-disabled-'))
  const resultFile = path.join(dir, 'server-results.json')
  let client
  try {
    const script = path.join(dir, 'server.mjs')
    await writeFile(script, `
import readline from 'node:readline'
import { writeFile, readFile } from 'node:fs/promises'
const input = readline.createInterface({ input: process.stdin })
function send(message) { process.stdout.write(JSON.stringify(message) + '\\n') }
input.on('line', async line => {
  const request = JSON.parse(line)
  if (request.method === 'server/discover') send({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } })
  else if (request.method === 'initialize') {
    await writeFile(process.env.RESULT_FILE, JSON.stringify(request.params.capabilities))
    send({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'disabled', version: '1' } } })
  } else if (request.method === 'notifications/initialized') send({ jsonrpc: '2.0', id: 'roots-disabled', method: 'roots/list' })
  else if (!request.method && request.error) await writeFile(process.env.RESULT_FILE, JSON.stringify({ capabilities: JSON.parse(await readFile(process.env.RESULT_FILE, 'utf8')), response: request }))
})
`)
    client = new MCPClient('roots-disabled', { command: process.execPath, args: [script], env: { RESULT_FILE: resultFile }, roots: false }, dir)
    await client.connect()
    await waitFor(async () => { try { return Boolean(JSON.parse(await readFile(resultFile, 'utf8')).response) } catch { return false } })
    const result = JSON.parse(await readFile(resultFile, 'utf8'))
    assert.deepEqual(result.capabilities, {})
    assert.equal(result.response.error.code, -32601)
  } finally {
    await client?.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('legacy Streamable HTTP answers roots/list over the active MCP session', async () => {
  let eventStream
  let received
  let receivedHeaders
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      eventStream = res
      setTimeout(() => eventStream?.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: 'http-roots', method: 'roots/list' })}\n\n`), 40)
      req.on('close', () => { if (eventStream === res) eventStream = undefined })
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined
    if (body?.method === 'server/discover') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } }))
    } else if (body?.method === 'initialize') {
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'd32-roots-http' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'http-roots', version: '1' } } }))
    } else if (!body?.method && body?.id === 'http-roots') {
      received = body
      receivedHeaders = { protocol: req.headers['mcp-protocol-version'], session: req.headers['mcp-session-id'] }
      res.writeHead(202)
      res.end()
    } else {
      res.writeHead(202)
      res.end()
    }
  })
  const address = await listen(server)
  const dir = await mkdtemp(path.join(os.tmpdir(), 'termagent-mcp-d32-http-'))
  const workspace = path.join(dir, 'http workspace')
  await mkdir(workspace)
  let client
  try {
    client = new MCPClient('http-roots', { type: 'http', url: `http://127.0.0.1:${address.port}/mcp` }, workspace)
    await client.connect()
    await waitFor(() => Boolean(received))
    assert.deepEqual(received.result.roots, [{ uri: pathToFileURL(workspace).href, name: path.basename(workspace) }])
    assert.equal(received.id, 'http-roots')
    assert.deepEqual(receivedHeaders, { protocol: '2025-11-25', session: 'd32-roots-http' })
  } finally {
    await client?.close()
    eventStream?.end()
    await new Promise(resolve => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})

test('MCP roots configuration accepts only boolean opt-out values', () => {
  assert.equal(validateMCPServerConfig('roots-on', { command: 'node', args: [], roots: true }).roots, true)
  assert.equal(validateMCPServerConfig('roots-off', { command: 'node', args: [], roots: false }).roots, false)
  assert.throws(() => validateMCPServerConfig('roots-invalid', { command: 'node', roots: 'yes' }), /roots must be a boolean/)
})


test('MCP server summaries expose the effective roots setting', () => {
  const manager = new MCPManager({
    servers: {
      defaultRoots: { command: 'node', args: [] },
      disabledRoots: { command: 'node', args: [], roots: false },
    },
    cwd: process.cwd(),
    registry: new ToolRegistry(new PermissionGate('ask')),
  })
  const snapshots = manager.list()
  assert.equal(snapshots.find(server => server.name === 'defaultRoots').roots, true)
  assert.equal(snapshots.find(server => server.name === 'disabledRoots').roots, false)
})
