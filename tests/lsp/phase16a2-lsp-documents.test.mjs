import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const { createLspDocumentCoordinator } = await import('../../dist/lsp/index.js')
const { LspDiagnosticTracker } = await import('../../dist/context/lsp-diagnostics.js')

function makeDir() { return mkdtempSync(path.join(tmpdir(), 'termagent-lsp-documents-')) }

function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }

async function until(predicate, timeoutMs = 2_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true
    await delay(10)
  }
  return predicate()
}

function documentServerScript() {
  return String.raw`
const fs = require('node:fs')
let input = Buffer.alloc(0)
const eventsFile = process.env.LSP_DOCUMENT_EVENTS
function record(value) {
  const rows = fs.existsSync(eventsFile) ? JSON.parse(fs.readFileSync(eventsFile, 'utf8')) : []
  rows.push(value)
  fs.writeFileSync(eventsFile, JSON.stringify(rows))
}
function send(value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  process.stdout.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\r\n\r\n'), body]))
}
function publish(uri, version, message, severity) {
  send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri, version, diagnostics: [{ message, severity, source: 'fixture-lsp', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } }] } })
}
function handle(message) {
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: { capabilities: { textDocumentSync: { openClose: true, change: 1, save: { includeText: false } } }, serverInfo: { name: 'document-fixture', version: '1.0' } } })
    return
  }
  if (message.method === 'initialized') return
  if (message.method === 'textDocument/didOpen') {
    const doc = message.params.textDocument
    record({ method: message.method, uri: doc.uri, version: doc.version, languageId: doc.languageId, text: doc.text })
    if (String(doc.text).includes('delayed-diagnostics')) {
      setTimeout(() => publish(doc.uri, doc.version, 'late clangd diagnostic', 1), 100)
    } else {
      setTimeout(() => publish(doc.uri, doc.version, 'open warning', 2), 5)
    }
    return
  }
  if (message.method === 'textDocument/didChange') {
    const doc = message.params.textDocument
    record({ method: message.method, uri: doc.uri, version: doc.version, text: message.params.contentChanges[0].text })
    setTimeout(() => publish(doc.uri, doc.version - 1, 'stale diagnostic', 1), 1)
    setTimeout(() => publish(doc.uri, doc.version, 'current type error', 1), 8)
    return
  }
  if (message.method === 'textDocument/didSave') {
    record({ method: message.method, uri: message.params.textDocument.uri })
    return
  }
  if (message.method === 'textDocument/didClose') {
    record({ method: message.method, uri: message.params.textDocument.uri })
    return
  }
  if (message.method === 'shutdown') { send({ jsonrpc: '2.0', id: message.id, result: null }); return }
  if (message.method === 'exit') process.exit(0)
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

function coordinator(root, eventsFile) {
  const tracker = new LspDiagnosticTracker({ quiescenceMs: 20, minSettleMs: 25, waitBudgetMs: 30, lifecycleBudgetMs: 1_000 })
  const value = createLspDocumentCoordinator({ workspaceRoot: root, tracker })
  value.registerServer({
    id: 'fixture',
    command: process.execPath,
    args: ['-e', documentServerScript()],
    cwd: root,
    env: { LSP_DOCUMENT_EVENTS: eventsFile },
    extensions: { '.ts': 'typescript', '.tsx': 'typescriptreact', '.cpp': 'cpp' },
    startupTimeoutMs: 1_000,
    requestTimeoutMs: 500,
    shutdownTimeoutMs: 300,
  })
  return value
}

function readEvents(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return [] }
}

test('16A.2: opens, fully synchronizes changes, saves and closes documents with monotonic versions', async () => {
  const root = makeDir()
  const eventsFile = path.join(root, 'events.json')
  const file = path.join(root, 'src', 'example.ts')
  const docs = coordinator(root, eventsFile)
  try {
    const first = await docs.syncFile(file, 'const answer = 42\n')
    assert.equal(first.status, 'clean')
    assert.equal(first.warningCount, 1)
    assert.deepEqual(first.diagnostics.map(item => item.message), ['open warning'])

    const abortedSave = new AbortController()
    abortedSave.abort(new Error('caller cancelled save'))
    await assert.rejects(docs.saveFile(file, { signal: abortedSave.signal }), error => error.name === 'AbortError')
    assert.equal(docs.diagnostics(file)[0].status, 'clean', 'a cancelled save must not leave a new diagnostic run pending')

    const second = await docs.syncFile(file, 'const answer: string = 42\n')
    assert.equal(second.status, 'failed')
    assert.equal(second.errorCount, 1)
    assert.deepEqual(second.diagnostics.map(item => item.message), ['current type error'], 'older document versions must be ignored')

    assert.equal(await docs.closeFile(file), true)
    assert.equal(docs.diagnostics(file).length, 0)

    assert.equal(await until(() => readEvents(eventsFile).length >= 5), true)
    const events = readEvents(eventsFile)
    assert.deepEqual(events.map(item => item.method), [
      'textDocument/didOpen',
      'textDocument/didSave',
      'textDocument/didChange',
      'textDocument/didSave',
      'textDocument/didClose',
    ])
    assert.equal(events[0].version, 1)
    assert.equal(events[0].languageId, 'typescript')
    assert.equal(events[2].version, 2)
    assert.equal(events[2].text, 'const answer: string = 42\n')
  } finally {
    await docs.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('16A.2: afterMutation syncs successful multi-file mutations and closes deleted documents', async () => {
  const root = makeDir()
  const eventsFile = path.join(root, 'events.json')
  const firstFile = path.join(root, 'src', 'one.ts')
  const secondFile = path.join(root, 'src', 'two.tsx')
  const docs = coordinator(root, eventsFile)
  try {
    await import('node:fs/promises').then(({ mkdir, writeFile }) => mkdir(path.dirname(firstFile), { recursive: true }).then(() => Promise.all([
      writeFile(firstFile, 'export const one = 1\n'),
      writeFile(secondFile, 'export const Two = () => null\n'),
    ])))
    const reports = await docs.afterMutation({
      operation: 'batch',
      files: [
        { path: 'src/one.ts', operation: 'create' },
        { path: 'src/two.tsx', operation: 'update' },
        { path: '../outside.ts', operation: 'update' },
      ],
    }, { cwd: root })
    assert.equal(reports.length, 2)
    assert.deepEqual(reports.map(item => path.basename(item.filePath)).sort(), ['one.ts', 'two.tsx'])
    assert.ok(reports.every(item => item.status === 'clean'))

    const deleted = await docs.afterMutation({ path: 'src/one.ts', operation: 'delete' }, { cwd: root })
    assert.deepEqual(deleted, [])
    assert.deepEqual(docs.diagnostics().map(item => path.basename(item.filePath)), ['two.tsx'])
    assert.equal(await until(() => readEvents(eventsFile).some(item => item.method === 'textDocument/didClose' && item.uri.endsWith('/one.ts'))), true)
  } finally {
    await docs.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('16A.2: rejects files outside the configured workspace and caps document size', async () => {
  const root = makeDir()
  const eventsFile = path.join(root, 'events.json')
  const docs = coordinator(root, eventsFile)
  try {
    await assert.rejects(docs.syncFile(path.join(root, '..', 'outside.ts'), 'const x = 1'), /outside the workspace/i)
    const large = 'x'.repeat(1024 * 1024 + 1)
    await assert.rejects(docs.syncFile(path.join(root, 'large.ts'), large), /exceeded 1048576 bytes/i)
    assert.equal(docs.manager.list().length, 1)
    assert.equal(docs.manager.list()[0].state, 'stopped', 'registration must remain lazy until a workspace document is synchronized')
  } finally {
    await docs.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})


test('16A.2: restarts reopen tracked documents in the new server generation', async () => {
  const root = makeDir()
  const eventsFile = path.join(root, 'events.json')
  const file = path.join(root, 'main.ts')
  const docs = coordinator(root, eventsFile)
  try {
    await docs.syncFile(file, 'export const value = 1\n')
    const before = docs.manager.get('fixture').generation
    await docs.manager.restart('fixture')
    const after = docs.manager.get('fixture').generation
    assert.equal(after, before + 1)

    const reopened = await docs.syncFile(file, 'export const value = 2\n')
    assert.equal(reopened.status, 'clean')
    assert.equal(readEvents(eventsFile).filter(item => item.method === 'textDocument/didOpen').length, 2)
    assert.equal(readEvents(eventsFile).filter(item => item.method === 'textDocument/didChange').length, 0)
    assert.equal(readEvents(eventsFile).filter(item => item.method === 'textDocument/didOpen')[1].version, 1)
  } finally {
    await docs.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('16A.2: rejects symlinked documents that resolve outside the workspace', async () => {
  const root = makeDir()
  const outside = makeDir()
  const eventsFile = path.join(root, 'events.json')
  const outsideFile = path.join(outside, 'secret.ts')
  const linkFile = path.join(root, 'linked.ts')
  const docs = coordinator(root, eventsFile)
  try {
    await import('node:fs/promises').then(({ writeFile }) => writeFile(outsideFile, 'export const secret = true\n'))
    symlinkSync(outsideFile, linkFile)
    await assert.rejects(docs.syncFile(linkFile, 'export const secret = true\n'), /resolves outside the workspace/i)
    assert.equal(docs.manager.get('fixture').state, 'stopped')
  } finally {
    await docs.shutdown()
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})


test('16A.2: a delayed publishDiagnostics notification is delivered after the mutation wait returns pending', async () => {
  const root = makeDir()
  const eventsFile = path.join(root, 'events.json')
  const file = path.join(root, 'src', 'slow.cpp')
  const docs = coordinator(root, eventsFile)
  try {
    await import('node:fs/promises').then(({ mkdir, writeFile }) => mkdir(path.dirname(file), { recursive: true }).then(() => writeFile(file, 'delayed-diagnostics\n')))
    const reports = await docs.afterMutation({ path: 'src/slow.cpp', operation: 'create' }, { cwd: root })
    assert.equal(reports.length, 1)
    assert.ok(['running', 'provisional'].includes(reports[0].status))
    assert.match(reports[0].reason, /wait window 30ms expired/i)

    await delay(150)
    const updates = docs.collectDiagnosticUpdates()
    assert.equal(updates.length, 1)
    assert.equal(updates[0].status, 'failed')
    assert.deepEqual(updates[0].diagnostics.map(item => item.message), ['late clangd diagnostic'])
    assert.deepEqual(docs.collectDiagnosticUpdates(), [], 'settled updates are delivered once')
  } finally {
    await docs.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})
