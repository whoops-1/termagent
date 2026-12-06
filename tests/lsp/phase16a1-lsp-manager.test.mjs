import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const { LspServerInstance, createLspServerManager, validateLspServerConfig } = await import('../../dist/lsp/index.js')

function makeDir() { return mkdtempSync(path.join(tmpdir(), 'termagent-lsp-')) }
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }
async function until(predicate, timeoutMs = 2_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true
    await delay(10)
  }
  return predicate()
}

function serverScript(mode = 'normal') {
  return String.raw`
const fs = require('node:fs')
let input = Buffer.alloc(0)
let starts = 0
const capture = process.env.LSP_CAPTURE
if (capture && fs.existsSync(capture)) starts = Number(fs.readFileSync(capture, 'utf8')) || 0
function send(value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  process.stdout.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\r\n\r\n'), body]))
}
function handle(message) {
  if (message.method === 'initialize') {
    process.stderr.write('fixture LSP starting\n')
    if (capture) {
      fs.writeFileSync(capture + '.initialize', JSON.stringify(message.params))
      fs.writeFileSync(capture + '.env', JSON.stringify({ apiKey: process.env.TERMAGENT_TEST_API_KEY || null, pathPresent: Boolean(process.env.PATH) }))
    }
    starts++
    if (capture) fs.writeFileSync(capture, String(starts))
    if (${JSON.stringify(mode)} === 'init-timeout') return
    const capabilities = ${JSON.stringify(mode)} === 'large-caps'
      ? { experimental: 'x'.repeat(270 * 1024) }
      : { hoverProvider: true, definitionProvider: true, experimental: { nested: true } }
    send({ jsonrpc: '2.0', id: message.id, result: { capabilities, serverInfo: { name: 'fixture-lsp', version: '1.2.3' } } })
    return
  }
  if (message.method === 'initialized') {
    send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: 'file:///tmp/example.ts', diagnostics: [{ message: 'fixture warning', severity: 2 }] } })
    send({ jsonrpc: '2.0', id: 'server-workspace-folders', method: 'workspace/workspaceFolders', params: null })
    if (${JSON.stringify(mode)} === 'crash-first' && starts === 1) setTimeout(() => process.exit(17), 40)
    if (${JSON.stringify(mode)} === 'crash-with-descendant' && starts === 1) {
      const { spawn } = require('node:child_process')
      spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'inherit' })
      setTimeout(() => process.exit(17), 25)
    }
    return
  }
  if (message.method === 'shutdown') { send({ jsonrpc: '2.0', id: message.id, result: null }); return }
  if (message.method === 'exit') { process.exit(0); return }
  if (message.method === 'textDocument/hover') {
    send({ jsonrpc: '2.0', id: message.id, result: { contents: { kind: 'plaintext', value: 'héllo from LSP' } } })
    return
  }
  if (message.method === 'hang') return
  if (message.method === '$/cancelRequest') {
    if (capture) fs.writeFileSync(capture + '.cancel', JSON.stringify(message.params))
    return
  }
  if (message.id !== undefined && message.id === 'server-workspace-folders') {
    if (capture) fs.writeFileSync(capture + '.folders', JSON.stringify(message.result))
    return
  }
}
process.stdin.on('data', chunk => {
  input = Buffer.concat([input, chunk])
  while (true) {
    const boundary = input.indexOf('\r\n\r\n')
    if (boundary < 0) break
    const header = input.subarray(0, boundary).toString('ascii')
    const length = Number(/Content-Length:\s*(\d+)/i.exec(header)?.[1])
    if (!Number.isSafeInteger(length) || length < 0 || input.length < boundary + 4 + length) break
    const body = input.subarray(boundary + 4, boundary + 4 + length)
    input = input.subarray(boundary + 4 + length)
    handle(JSON.parse(body.toString('utf8')))
  }
})
`
}

function config(cwd, overrides = {}) {
  return {
    id: 'fixture',
    command: process.execPath,
    args: ['-e', serverScript(overrides.mode)],
    cwd,
    extensions: { '.ts': 'typescript', '.tsx': 'typescriptreact' },
    startupTimeoutMs: 1_000,
    requestTimeoutMs: 500,
    shutdownTimeoutMs: 300,
    ...overrides,
  }
}

test('16A.1: starts a stdio LSP server, negotiates capabilities, receives notifications and handles requests', async () => {
  const cwd = makeDir()
  const capture = path.join(cwd, 'starts.txt')
  const publications = []
  const stderrLines = []
  const instanceWithStderr = new LspServerInstance(config(cwd, { env: { LSP_CAPTURE: capture } }), { onStderr: (_id, line) => stderrLines.push(line) })
  const off = instanceWithStderr.onNotification('textDocument/publishDiagnostics', params => publications.push(params))
  try {
    await instanceWithStderr.start()
    assert.equal(instanceWithStderr.state, 'running')
    assert.equal(instanceWithStderr.generation, 1)
    assert.equal(instanceWithStderr.snapshot().serverInfo.name, 'fixture-lsp')
    assert.equal(instanceWithStderr.snapshot().serverInfo.version, '1.2.3')
    assert.equal(instanceWithStderr.capabilities.hoverProvider, true)
    const capabilitySnapshot = instanceWithStderr.snapshot()
    capabilitySnapshot.capabilities.experimental.nested = false
    assert.equal(instanceWithStderr.capabilities.experimental.nested, true)
    assert.equal(await until(() => readFileSync(capture + '.initialize', 'utf8')), true)
    const initializeParams = JSON.parse(readFileSync(capture + '.initialize', 'utf8'))
    assert.deepEqual(initializeParams.capabilities.workspace.workspaceFolders, { supported: true, changeNotifications: false })
    assert.equal(await until(() => stderrLines.length > 0), true)
    assert.equal(stderrLines[0], 'fixture LSP starting')
    const result = await instanceWithStderr.request('textDocument/hover', { textDocument: { uri: 'file:///tmp/example.ts' } })
    assert.equal(result.contents.value, 'héllo from LSP')
    assert.equal(await until(() => publications.length === 1), true)
    assert.equal(publications[0].diagnostics[0].message, 'fixture warning')
    assert.equal(await until(() => { try { return Boolean(readFileSync(capture + '.folders', 'utf8')) } catch { return false } }), true)
    assert.deepEqual(JSON.parse(readFileSync(capture + '.folders', 'utf8')), [{ uri: `file://${cwd}`, name: path.basename(cwd) }])
  } finally {
    off()
    await instanceWithStderr.stop()
    rmSync(cwd, { recursive: true, force: true })
  }
  assert.equal(instanceWithStderr.state, 'stopped')
})

test('16A.1: strips inherited credentials from LSP child environments but permits explicit server-scoped values', async () => {
  const cwd = makeDir()
  const capture = path.join(cwd, 'environment.txt')
  const key = 'TERMAGENT_TEST_API_KEY'
  const previous = process.env[key]
  process.env[key] = 'inherited-parent-secret'
  const inherited = new LspServerInstance(config(cwd, { env: { LSP_CAPTURE: capture } }))
  try {
    await inherited.start()
    assert.deepEqual(JSON.parse(readFileSync(capture + '.env', 'utf8')), { apiKey: null, pathPresent: true })
    await inherited.stop()

    const explicit = new LspServerInstance(config(cwd, { env: { LSP_CAPTURE: capture, [key]: 'explicit-server-secret' } }))
    try {
      await explicit.start()
      assert.deepEqual(JSON.parse(readFileSync(capture + '.env', 'utf8')), { apiKey: 'explicit-server-secret', pathPresent: true })
    } finally {
      await explicit.stop()
    }
  } finally {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('16A.1: concurrent start calls share one process initialization', async () => {
  const cwd = makeDir()
  const capture = path.join(cwd, 'starts.txt')
  const instance = new LspServerInstance(config(cwd, { env: { LSP_CAPTURE: capture } }))
  try {
    await Promise.all([instance.start(), instance.start(), instance.start()])
    assert.equal(instance.generation, 1)
    assert.equal(readFileSync(capture, 'utf8'), '1')
  } finally {
    await instance.stop()
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('16A.1: request timeout emits $/cancelRequest and rejects without poisoning the process', async () => {
  const cwd = makeDir()
  const capture = path.join(cwd, 'starts.txt')
  const instance = new LspServerInstance(config(cwd, { env: { LSP_CAPTURE: capture } }))
  try {
    await instance.start()
    await assert.rejects(instance.request('hang', {}, { timeoutMs: 40 }), error => error.name === 'TimeoutError')
    assert.equal(await until(() => {
      try { return readFileSync(capture + '.cancel', 'utf8') } catch { return false }
    }), true)
    assert.equal(instance.state, 'running')
    assert.equal((await instance.request('textDocument/hover', {})).contents.value, 'héllo from LSP')
  } finally {
    await instance.stop()
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('16A.1: caller cancellation is distinct from request timeout', async () => {
  const cwd = makeDir()
  const instance = new LspServerInstance(config(cwd))
  const controller = new AbortController()
  try {
    await instance.start()
    const pending = instance.request('hang', {}, { signal: controller.signal })
    controller.abort(new Error('user cancelled'))
    await assert.rejects(pending, error => error.name === 'AbortError' && error.message === 'user cancelled')
    assert.equal(instance.state, 'running')
  } finally {
    await instance.stop()
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('16A.1: initialization timeout reaps the child and reports failed state', async () => {
  const cwd = makeDir()
  const instance = new LspServerInstance(config(cwd, { mode: 'init-timeout', startupTimeoutMs: 60 }))
  try {
    await assert.rejects(instance.start(), error => /initialize.*timed out/i.test(error.message))
    assert.equal(instance.state, 'failed')
    assert.equal(instance.snapshot().pid, undefined)
  } finally {
    await instance.stop()
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('16A.1: rejects oversized initialize capabilities and reaps the process', async () => {
  const cwd = makeDir()
  const instance = new LspServerInstance(config(cwd, { mode: 'large-caps', startupTimeoutMs: 1_000 }))
  try {
    await assert.rejects(instance.start(), /capabilities exceeded 262144 bytes/i)
    assert.equal(instance.state, 'failed')
    assert.equal(instance.snapshot().pid, undefined)
  } finally {
    await instance.stop()
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('16A.1: stopping during initialization cancels the in-flight initialize request and reaps the process', async () => {
  const cwd = makeDir()
  const instance = new LspServerInstance(config(cwd, { mode: 'init-timeout', startupTimeoutMs: 2_000 }))
  const started = instance.start().then(() => undefined, error => error)
  try {
    assert.equal(await until(() => instance.state === 'starting' && Boolean(instance.snapshot().pid)), true)
    await instance.stop()
    const startError = await started
    assert.ok(startError instanceof Error)
    assert.equal(instance.state, 'stopped')
    assert.equal(instance.snapshot().pid, undefined)
    assert.equal(instance.generation, 0)
  } finally {
    await instance.stop()
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('16A.1: missing executable fails cleanly without an unhandled child error', async () => {
  const cwd = makeDir()
  const instance = new LspServerInstance(config(cwd, { command: path.join(cwd, 'does-not-exist') }))
  try {
    await assert.rejects(instance.start(), /Unable to spawn LSP server/)
    assert.equal(instance.state, 'failed')
  } finally {
    await instance.stop()
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('16A.1: unexpected process exit performs bounded opt-in automatic restart', async () => {
  const cwd = makeDir()
  const capture = path.join(cwd, 'starts.txt')
  const instance = new LspServerInstance(config(cwd, {
    mode: 'crash-first',
    env: { LSP_CAPTURE: capture },
    restartOnCrash: true,
    maxRestarts: 1,
    restartDelayMs: 50,
  }))
  try {
    await instance.start()
    assert.equal(await until(() => instance.state === 'running' && instance.generation === 2, 2_000), true)
    assert.equal(instance.snapshot().restartCount, 1)
    assert.equal(readFileSync(capture, 'utf8'), '2')
  } finally {
    await instance.stop()
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('16A.1: unexpected exit reaps inherited-stdio descendants before a replacement generation starts', async () => {
  const cwd = makeDir()
  const capture = path.join(cwd, 'starts.txt')
  const instance = new LspServerInstance(config(cwd, { mode: 'crash-with-descendant', env: { LSP_CAPTURE: capture } }))
  try {
    await instance.start()
    assert.equal(await until(() => instance.state === 'failed'), true)
    await instance.start()
    assert.equal(instance.state, 'running')
    assert.equal(instance.generation, 2)
    assert.equal(readFileSync(capture, 'utf8'), '2')
  } finally {
    await instance.stop()
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('16A.1: manager registers lazily and routes files by extension without ambiguous ownership', async () => {
  const cwd = makeDir()
  const manager = createLspServerManager({ workspaceRoot: cwd })
  try {
    const server = manager.register({
      id: 'typescript', command: process.execPath, args: ['-e', serverScript()],
      extensions: { '.ts': 'typescript', '.tsx': 'typescriptreact' },
    })
    assert.equal(server.state, 'stopped')
    assert.equal(manager.getServerForFile(path.join(cwd, 'src', 'main.ts')), server)
    assert.equal(manager.getServerForFile(path.join(cwd, 'README.md')), undefined)
    assert.throws(() => manager.register({ id: 'other', command: process.execPath, args: [], extensions: { ts: 'typescript' } }), /already registered/)
    assert.equal((await manager.ensureServerForFile(path.join(cwd, 'main.ts'))).state, 'running')
    assert.equal(manager.list().length, 1)
    assert.equal(await manager.unregister('typescript'), true)
    assert.equal(manager.list().length, 0)
  } finally {
    await manager.shutdown()
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('16A.1: graceful shutdown performs LSP shutdown/exit and is idempotent', async () => {
  const cwd = makeDir()
  const instance = new LspServerInstance(config(cwd))
  await instance.start()
  await instance.stop()
  await instance.stop()
  assert.equal(instance.state, 'stopped')
  rmSync(cwd, { recursive: true, force: true })
})

test('16A.1: config validation preserves argv (no shell parsing), rejects invalid extensions and restart budgets', () => {
  const cwd = makeDir()
  try {
    const literalCommand = validateLspServerConfig({ ...config(cwd), command: 'node; rm -rf /' })
    assert.equal(literalCommand.command, 'node; rm -rf /')
    assert.deepEqual(literalCommand.args, ['-e', serverScript()])
    assert.throws(() => validateLspServerConfig({ ...config(cwd), extensions: { '../ts': 'typescript' } }), /invalid extension/)
    assert.throws(() => validateLspServerConfig({ ...config(cwd), extensions: { '.ts': 'typescript', TS: 'typescript' } }), /repeats extension/)
    assert.throws(() => validateLspServerConfig({ ...config(cwd), maxRestarts: 20 }), /maxRestarts/)
    assert.throws(() => validateLspServerConfig({ ...config(cwd), env: { SECRET: 'x'.repeat(9_000) } }), /invalid environment variable/)
    const cyclic = {}; cyclic.self = cyclic
    assert.throws(() => validateLspServerConfig({ ...config(cwd), initializationOptions: cyclic }), /JSON-serializable/)
    const privateConfigInstance = new LspServerInstance(config(cwd, { env: { PRIVATE_TEST_SECRET: 'not-public' } }))
    assert.equal('config' in privateConfigInstance, false)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
