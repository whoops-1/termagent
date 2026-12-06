import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os, { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const runtimeModule = path.join(projectRoot, 'dist/lsp/runtime.js')
const linuxOnly = process.platform === 'linux'

function makeDir(prefix) { return mkdtempSync(path.join(tmpdir(), prefix)) }
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }
async function until(predicate, timeoutMs = 5_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await predicate()
    if (value) return value
    await delay(20)
  }
  return await predicate()
}
function procState(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const close = stat.lastIndexOf(')')
    return stat.slice(close + 1).trim().split(/\s+/)[0]
  } catch { return undefined }
}
function processAlive(pid) {
  const state = procState(pid)
  if (state === 'Z' || state === undefined) return false
  try { process.kill(pid, 0); return true } catch { return false }
}
function stateDirectory(home, root) {
  const hash = crypto.createHash('sha256').update(root).digest('hex')
  return path.join(home, '.termagent', 'lsp-state', hash)
}

const fixtureServer = String.raw`
let input = Buffer.alloc(0)
function send(value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  process.stdout.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\r\n\r\n'), body]))
}
function handle(message) {
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: { capabilities: { definitionProvider: true, textDocumentSync: { openClose: true, change: 1 } } } })
    return
  }
  if (message.method === 'shutdown') {
    send({ jsonrpc: '2.0', id: message.id, result: null })
    return
  }
  if (message.method === 'exit') process.exit(0)
}
process.stdin.on('data', chunk => {
  input = Buffer.concat([input, chunk])
  while (true) {
    const boundary = input.indexOf('\r\n\r\n')
    if (boundary < 0) break
    const header = input.subarray(0, boundary).toString('ascii')
    const length = Number(/Content-Length:\s*(\d+)/i.exec(header)?.[1])
    if (!Number.isSafeInteger(length) || input.length < boundary + 4 + length) break
    const body = input.subarray(boundary + 4, boundary + 4 + length)
    input = input.subarray(boundary + 4 + length)
    handle(JSON.parse(body.toString('utf8')))
  }
})
// Keep the process alive after stdin closes to simulate a language server that
// does not terminate itself when its TermAgent parent is abruptly killed.
setInterval(() => {}, 1000)
`

const childRuntime = String.raw`
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const [root, home, runtimeModule, readyFile] = process.argv.slice(1)
const { createWorkspaceLspRuntime } = await import(pathToFileURL(runtimeModule).href)
const runtime = await createWorkspaceLspRuntime(root, { homeDirectory: home })
await runtime.documents.prepareDocument(path.join(root, 'main.ts'))
const server = runtime.documents.manager.list().find(item => item.id === 'fixture')
if (!server?.pid) throw new Error('LSP server did not expose its started PID')
fs.writeFileSync(readyFile, JSON.stringify({ ownerPid: process.pid, serverPid: server.pid }), { mode: 0o600 })
setInterval(() => {}, 1000)
`

test('16A.6: next runtime safely reaps a detached LSP process left by a killed TermAgent owner', { skip: !linuxOnly }, async () => {
  const root = makeDir('termagent-lsp-recovery-workspace-')
  const home = makeDir('termagent-lsp-recovery-home-')
  const readyFile = path.join(home, 'ready.json')
  let parent
  let serverPid
  let runtime
  try {
    mkdirSync(path.join(home, '.termagent'), { recursive: true, mode: 0o700 })
    writeFileSync(path.join(root, 'main.ts'), 'export const answer = 42\n')
    writeFileSync(path.join(root, 'fixture-lsp.cjs'), fixtureServer)
    writeFileSync(path.join(home, '.termagent', 'config.json'), JSON.stringify({
      lsp: {
        fixture: {
          command: [process.execPath, path.join(root, 'fixture-lsp.cjs')],
          cwd: '.',
          extensions: { '.ts': 'typescript' },
        },
      },
    }))

    parent = spawn(process.execPath, ['--input-type=module', '-e', childRuntime, root, home, runtimeModule, readyFile], {
      cwd: root,
      stdio: 'ignore',
    })
    assert.equal(await until(() => {
      try { return Boolean(readFileSync(readyFile, 'utf8')) } catch { return false }
    }), true, 'child TermAgent did not start its LSP server')
    const ready = JSON.parse(readFileSync(readyFile, 'utf8'))
    serverPid = ready.serverPid
    assert.equal(processAlive(serverPid), true)

    const journals = readdirSync(stateDirectory(home, root)).filter(name => /^runtime-.*\.json$/.test(name))
    assert.equal(journals.length, 1)
    const journalPath = path.join(stateDirectory(home, root), journals[0])
    const mode = statSync(journalPath).mode & 0o777
    assert.equal(mode, 0o600)
    const journal = JSON.parse(readFileSync(journalPath, 'utf8'))
    assert.equal(journal.owner.pid, ready.ownerPid)
    assert.equal(journal.servers.length, 1)
    assert.equal(journal.servers[0].pid, serverPid)
    assert.match(journal.servers[0].processStartId, /^linux:/)
    assert.equal('command' in journal.servers[0], false)
    assert.equal('env' in journal.servers[0], false)
    assert.equal('capabilities' in journal.servers[0], false)
    assert.equal('transport' in journal.servers[0], false)

    parent.kill('SIGKILL')
    await new Promise(resolve => parent.once('exit', resolve))
    parent = undefined
    assert.equal(processAlive(serverPid), true, 'fixture must remain alive to exercise stale-process recovery')

    runtime = await import('../../dist/lsp/runtime.js').then(({ createWorkspaceLspRuntime }) => createWorkspaceLspRuntime(root, { homeDirectory: home }))
    assert.equal(await until(() => !processAlive(serverPid)), true, 'new runtime did not reap the exact stale LSP process group')
    assert.equal(runtime.documents.manager.list().find(item => item.id === 'fixture')?.state, 'stopped', 'recovery must not eagerly restart a server')
    assert.equal(readdirSync(stateDirectory(home, root)).filter(name => /^runtime-.*\.json$/.test(name)).length, 1, 'only the new runtime journal should remain')

    // A recovered runtime starts a fresh process from the currently trusted
    // configuration only when a matching document is requested.
    await runtime.documents.prepareDocument(path.join(root, 'main.ts'))
    const restarted = runtime.documents.manager.list().find(item => item.id === 'fixture')
    assert.equal(restarted.state, 'running')
    assert.ok(restarted.pid && restarted.pid !== serverPid, 'recovery must create a new process generation, not reuse persisted handles')
  } finally {
    if (parent && parent.exitCode === null) {
      parent.kill('SIGKILL')
      await new Promise(resolve => parent.once('exit', resolve)).catch(() => undefined)
    }
    if (runtime) await runtime.shutdown().catch(() => undefined)
    if (serverPid && processAlive(serverPid)) {
      try { process.kill(-serverPid, 'SIGKILL') } catch {}
      await until(() => !processAlive(serverPid), 1_000)
    }
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('16A.6: graceful runtime shutdown removes the durable process journal after reaping its server', async () => {
  const root = makeDir('termagent-lsp-graceful-workspace-')
  const home = makeDir('termagent-lsp-graceful-home-')
  let runtime
  let serverPid
  try {
    mkdirSync(path.join(home, '.termagent'), { recursive: true, mode: 0o700 })
    writeFileSync(path.join(root, 'main.ts'), 'export const value = 1\n')
    writeFileSync(path.join(root, 'fixture-lsp.cjs'), fixtureServer)
    writeFileSync(path.join(home, '.termagent', 'config.json'), JSON.stringify({
      lsp: { fixture: { command: [process.execPath, path.join(root, 'fixture-lsp.cjs')], cwd: '.', extensions: { '.ts': 'typescript' } } },
    }))
    const { createWorkspaceLspRuntime } = await import('../../dist/lsp/runtime.js')
    runtime = await createWorkspaceLspRuntime(root, { homeDirectory: home })
    await runtime.documents.prepareDocument(path.join(root, 'main.ts'))
    serverPid = runtime.documents.manager.list().find(item => item.id === 'fixture')?.pid
    const directory = stateDirectory(home, root)
    assert.equal(readdirSync(directory).filter(name => /^runtime-.*\.json$/.test(name)).length, 1)
    await runtime.shutdown()
    runtime = undefined
    assert.equal(processAlive(serverPid), false)
    assert.equal(readdirSync(directory).filter(name => /^runtime-.*\.json$/.test(name)).length, 0)
  } finally {
    if (runtime) await runtime.shutdown().catch(() => undefined)
    if (serverPid && processAlive(serverPid)) {
      try { process.kill(-serverPid, 'SIGKILL') } catch {}
      await until(() => !processAlive(serverPid), 1_000)
    }
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('16A.6: a second active runtime never reaps a process owned by a live runtime', { skip: !linuxOnly }, async () => {
  const root = makeDir('termagent-lsp-concurrent-workspace-')
  const home = makeDir('termagent-lsp-concurrent-home-')
  let first
  let second
  let serverPid
  try {
    mkdirSync(path.join(home, '.termagent'), { recursive: true, mode: 0o700 })
    writeFileSync(path.join(root, 'main.ts'), 'export const concurrent = true\n')
    writeFileSync(path.join(root, 'fixture-lsp.cjs'), fixtureServer)
    writeFileSync(path.join(home, '.termagent', 'config.json'), JSON.stringify({
      lsp: { fixture: { command: [process.execPath, path.join(root, 'fixture-lsp.cjs')], cwd: '.', extensions: { '.ts': 'typescript' } } },
    }))
    const { createWorkspaceLspRuntime } = await import('../../dist/lsp/runtime.js')
    first = await createWorkspaceLspRuntime(root, { homeDirectory: home })
    await first.documents.prepareDocument(path.join(root, 'main.ts'))
    serverPid = first.documents.manager.list().find(item => item.id === 'fixture')?.pid
    assert.equal(processAlive(serverPid), true)

    second = await createWorkspaceLspRuntime(root, { homeDirectory: home })
    assert.equal(processAlive(serverPid), true, 'new runtime must not reap a process whose TermAgent owner is still alive')
    assert.equal(readdirSync(stateDirectory(home, root)).filter(name => /^runtime-.*\.json$/.test(name)).length, 2)

    await second.shutdown()
    second = undefined
    assert.equal(processAlive(serverPid), true, 'closing the second runtime must not affect the first runtime process')
    assert.equal(readdirSync(stateDirectory(home, root)).filter(name => /^runtime-.*\.json$/.test(name)).length, 1)

    await first.shutdown()
    first = undefined
    assert.equal(processAlive(serverPid), false)
    assert.equal(readdirSync(stateDirectory(home, root)).filter(name => /^runtime-.*\.json$/.test(name)).length, 0)
  } finally {
    if (second) await second.shutdown().catch(() => undefined)
    if (first) await first.shutdown().catch(() => undefined)
    if (serverPid && processAlive(serverPid)) {
      try { process.kill(-serverPid, 'SIGKILL') } catch {}
      await until(() => !processAlive(serverPid), 1_000)
    }
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('16A.6: a reused PID with a mismatched process-start identity is never signalled', { skip: !linuxOnly }, async () => {
  const root = makeDir('termagent-lsp-pid-reuse-workspace-')
  const home = makeDir('termagent-lsp-pid-reuse-home-')
  let decoy
  let runtime
  try {
    mkdirSync(path.join(home, '.termagent'), { recursive: true, mode: 0o700 })
    const workspaceState = stateDirectory(home, root)
    mkdirSync(workspaceState, { recursive: true, mode: 0o700 })
    decoy = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      cwd: root,
      detached: true,
      stdio: 'ignore',
    })
    await new Promise((resolve, reject) => {
      decoy.once('spawn', resolve)
      decoy.once('error', reject)
    })
    assert.equal(processAlive(decoy.pid), true)

    const staleRuntimeId = crypto.randomUUID()
    const staleJournal = {
      version: 1,
      runtimeId: staleRuntimeId,
      workspaceRoot: root,
      owner: { host: os.hostname(), pid: 2147483647, processStartId: 'linux:dead-owner:1' },
      createdAt: Date.now() - 10_000,
      updatedAt: Date.now() - 10_000,
      servers: [{
        id: 'fixture',
        pid: decoy.pid,
        processGroupId: decoy.pid,
        processStartId: 'linux:00000000-0000-0000-0000-000000000000:1',
        cwd: root,
        startedAt: Date.now() - 10_000,
      }],
    }
    const journalPath = path.join(workspaceState, `runtime-${staleRuntimeId}.json`)
    writeFileSync(journalPath, `${JSON.stringify(staleJournal)}\n`, { mode: 0o600 })

    const { createWorkspaceLspRuntime } = await import('../../dist/lsp/runtime.js')
    runtime = await createWorkspaceLspRuntime(root, { homeDirectory: home })
    assert.equal(processAlive(decoy.pid), true, 'mismatched PID identity must never be signalled')
    assert.equal(readdirSync(workspaceState).some(name => name === path.basename(journalPath)), false, 'stale mismatched PID metadata should be discarded')
  } finally {
    if (runtime) await runtime.shutdown().catch(() => undefined)
    if (decoy?.pid && processAlive(decoy.pid)) {
      try { process.kill(-decoy.pid, 'SIGKILL') } catch {}
      await until(() => !processAlive(decoy.pid), 1_000)
    }
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})
