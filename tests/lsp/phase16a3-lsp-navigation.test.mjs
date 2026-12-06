import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const { createLspDocumentCoordinator, createLspNavigationTools } = await import('../../dist/lsp/index.js')
const { ToolRegistry } = await import('../../dist/tools/registry.js')
const { PermissionGate } = await import('../../dist/tools/permissions.js')
const { LspDiagnosticTracker } = await import('../../dist/context/lsp-diagnostics.js')

function makeDir() { return mkdtempSync(path.join(tmpdir(), 'termagent-lsp-nav-')) }

function navigationServerScript() {
  return String.raw`
let input = Buffer.alloc(0)
const mainUri = process.env.LSP_NAV_MAIN_URI
const targetUri = process.env.LSP_NAV_TARGET_URI
function send(value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  process.stdout.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\r\n\r\n'), body]))
}
function range(line, character, endLine = line, endCharacter = character + 1) {
  return { start: { line, character }, end: { line: endLine, character: endCharacter } }
}
function handle(message) {
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: { capabilities: {
      textDocumentSync: { openClose: true, change: 2, save: true },
      definitionProvider: true, referencesProvider: true,
      documentSymbolProvider: true, workspaceSymbolProvider: process.env.LSP_NAV_DISABLE_WORKSPACE_SYMBOL === '1' ? false : true,
      definitionProvider: process.env.LSP_NAV_DISABLE_DEFINITION === '1' ? false : true,
    }, serverInfo: { name: 'navigation-fixture', version: '1.0' } } })
    return
  }
  if (message.method === 'textDocument/definition') {
    send({ jsonrpc: '2.0', id: message.id, result: [{ targetUri, targetRange: range(4, 2, 4, 12), targetSelectionRange: range(4, 8, 4, 12) }] })
    return
  }
  if (message.method === 'textDocument/references') {
    send({ jsonrpc: '2.0', id: message.id, result: [
      { uri: mainUri, range: range(1, 2) },
      { uri: targetUri, range: range(4, 8) },
    ] })
    return
  }
  if (message.method === 'textDocument/documentSymbol') {
    send({ jsonrpc: '2.0', id: message.id, result: [{
      name: 'Service', kind: 5, range: range(0, 0, 8, 1), selectionRange: range(0, 6, 0, 13),
      children: [{ name: 'start', kind: 6, range: range(2, 2, 3, 3), selectionRange: range(2, 11, 2, 16) }],
    }] })
    return
  }
  if (message.method === 'workspace/symbol') {
    send({ jsonrpc: '2.0', id: message.id, result: [
      { name: 'Service', kind: 5, containerName: 'app', location: { uri: targetUri, range: range(4, 8) } },
    ] })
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

function setup(options = {}) {
  const root = makeDir()
  const sourceDir = path.join(root, 'src')
  mkdirSync(sourceDir, { recursive: true })
  const mainFile = path.join(sourceDir, 'main.ts')
  const targetFile = path.join(sourceDir, 'service.ts')
  writeFileSync(mainFile, 'import { Service } from "./service"\nService.start()\n')
  writeFileSync(targetFile, 'export class Service {\n  static value = 1\n  static start() {}\n}\n')
  const docs = createLspDocumentCoordinator({ workspaceRoot: root })
  docs.registerServer({
    id: 'fixture', command: process.execPath, args: ['-e', navigationServerScript()], cwd: root,
    env: { LSP_NAV_MAIN_URI: pathToFileURL(mainFile).href, LSP_NAV_TARGET_URI: pathToFileURL(targetFile).href, ...(options.disableWorkspaceSymbol ? { LSP_NAV_DISABLE_WORKSPACE_SYMBOL: '1' } : {}), ...(options.disableDefinition ? { LSP_NAV_DISABLE_DEFINITION: '1' } : {}) },
    extensions: { '.ts': 'typescript' }, startupTimeoutMs: 1_000, requestTimeoutMs: 1_000, shutdownTimeoutMs: 300,
  })
  return { root, docs, mainFile, targetFile }
}

const context = (cwd, docs, scopePaths) => ({
  sessionID: 'lsp-navigation-test', agent: 'build', cwd, abort: new AbortController().signal,
  lspDocuments: docs, scopePaths,
})

test('16A.3: definition and references use negotiated capabilities and 1-based UTF-16 input positions', async () => {
  const { root, docs, mainFile, targetFile } = setup()
  try {
    const definition = await docs.definition(mainFile, { line: 2, character: 3 })
    assert.equal(definition.length, 1)
    assert.equal(definition[0].filePath, targetFile)
    assert.equal(definition[0].external, false)
    assert.deepEqual(definition[0].range.start, { line: 4, character: 2 })

    const references = await docs.references(mainFile, { line: 2, character: 3 }, false)
    assert.equal(references.length, 2)
    assert.deepEqual(references.map(item => path.basename(item.filePath)), ['main.ts', 'service.ts'])
    const evidence = docs.retrievalEvidence()
    assert.ok(evidence.navigation.some(item => item.operation === 'definition' && item.symbolName === 'Service' && item.targetFilePaths.includes(targetFile)))
    assert.ok(evidence.navigation.some(item => item.operation === 'references' && item.symbolName === 'Service' && item.targetFilePaths.includes(mainFile)))

    await assert.rejects(docs.definition(mainFile, { line: 50, character: 1 }), /outside .* lines/i)
    await assert.rejects(docs.references(mainFile, { line: 2, character: 900 }), /outside line/i)
    await assert.rejects(docs.definition(mainFile, { line: 0, character: 1 }), /1-based/)
  } finally {
    await docs.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('16A.3: document symbols flatten nested hierarchy with container metadata', async () => {
  const { root, docs, mainFile } = setup()
  try {
    const symbols = await docs.documentSymbols(mainFile)
    assert.deepEqual(symbols.map(item => [item.name, item.kindName, item.depth, item.containerName]), [
      ['Service', 'Class', 0, undefined],
      ['start', 'Method', 1, 'Service'],
    ])
    assert.equal(symbols[0].filePath, mainFile)
    const evidence = docs.retrievalEvidence()
    assert.ok(evidence.symbols.some(item => item.name === 'Service' && item.filePath === mainFile && item.line === 1))
    assert.ok(evidence.symbols.some(item => item.name === 'start' && item.containerName === 'Service'))
  } finally {
    await docs.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('16A.3: workspace symbols lazily start trusted registered servers and return bounded symbol locations', async () => {
  const { root, docs, targetFile } = setup()
  try {
    assert.equal(docs.manager.list()[0].state, 'stopped')
    const symbols = await docs.workspaceSymbols('Serv', 10)
    assert.equal(symbols.length, 1)
    assert.equal(symbols[0].name, 'Service')
    assert.equal(symbols[0].kindName, 'Class')
    assert.equal(symbols[0].filePath, targetFile)
    assert.equal(docs.manager.list()[0].state, 'running')
    await assert.rejects(docs.workspaceSymbols('', 10), /1 to 500/)
  } finally {
    await docs.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})

test('16A.3: navigation tools are hidden without an injected LSP coordinator and execute through ToolRegistry when available', async () => {
  const { root, docs, mainFile, targetFile } = setup()
  try {
    const registry = new ToolRegistry(new PermissionGate('auto'))
    for (const tool of createLspNavigationTools()) registry.add(tool)
    const hidden = registry.selectSchemas({ lspAvailable: false }).tools.map(tool => tool.function.name)
    assert.equal(hidden.some(name => name.startsWith('lsp_')), false)
    const visible = registry.selectSchemas({ lspAvailable: true }).tools.map(tool => tool.function.name)
    assert.deepEqual(visible.sort(), ['lsp_definition', 'lsp_document_symbols', 'lsp_references', 'lsp_workspace_symbols'])

    const ctx = context(root, docs)
    const definition = await registry.execute('lsp_definition', { path: path.relative(root, mainFile), line: 2, character: 3 }, ctx)
    assert.match(definition.output, /src[\\/]service\.ts:5:3/)
    assert.equal(definition.metadata.lspNavigation.operation, 'definition')

    const refs = await registry.execute('lsp_references', { path: path.relative(root, mainFile), line: 2, character: 3 }, ctx)
    assert.match(refs.output, /main\.ts/)
    assert.match(refs.output, /service\.ts/)

    const document = await registry.execute('lsp_document_symbols', { path: path.relative(root, mainFile) }, ctx)
    assert.match(document.output, /Service \(Class\)/)
    assert.match(document.output, /start \(Method · Service\)/)

    const workspace = await registry.execute('lsp_workspace_symbols', { query: 'Service' }, ctx)
    assert.match(workspace.output, /Service \(Class · app\)/)

    await assert.rejects(registry.execute('lsp_definition', { path: '../outside.ts', line: 1 }, ctx), /Path escapes project/)
    await assert.rejects(registry.execute('lsp_document_symbols', { path: 'src/main.ts' }, context(root, docs, ['other'])), /outside the agent workspace scope/)
  } finally {
    await docs.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})


test('16A.3: unsupported server capabilities fail explicitly instead of guessing a fallback', async () => {
  const { root, docs, mainFile } = setup({ disableDefinition: true, disableWorkspaceSymbol: true })
  try {
    await assert.rejects(docs.definition(mainFile, { line: 1, character: 1 }), /does not support textDocument\/definition/)
    await assert.rejects(docs.workspaceSymbols('Service'), /workspace\/symbol support/)
  } finally {
    await docs.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})


test('16A.5: coordinator retrieval evidence includes bounded diagnostic snapshots and enforces requested scope', async () => {
  const tracker = new LspDiagnosticTracker({ quiescenceMs: 10, minSettleMs: 10, budgetMs: 1_000 })
  const root = makeDir()
  const sourceDir = path.join(root, 'src')
  const outsideScope = path.join(root, 'lib')
  mkdirSync(sourceDir, { recursive: true })
  mkdirSync(outsideScope, { recursive: true })
  const mainFile = path.join(sourceDir, 'main.ts')
  const targetFile = path.join(outsideScope, 'service.ts')
  writeFileSync(mainFile, 'import { Service } from "../lib/service"\nService.start()\n')
  writeFileSync(targetFile, 'export class Service {}\n')
  const docs = createLspDocumentCoordinator({ workspaceRoot: root, tracker })
  docs.registerServer({
    id: 'fixture', command: process.execPath, args: ['-e', navigationServerScript()], cwd: root,
    env: { LSP_NAV_MAIN_URI: pathToFileURL(mainFile).href, LSP_NAV_TARGET_URI: pathToFileURL(targetFile).href },
    extensions: { '.ts': 'typescript' }, startupTimeoutMs: 1_000, requestTimeoutMs: 1_000, shutdownTimeoutMs: 300,
  })
  try {
    await docs.documentSymbols(mainFile)
    const key = `fixture:${pathToFileURL(mainFile).href}`
    tracker.begin({ key, serverId: 'fixture', filePath: mainFile, startedAt: Date.now() - 100 })
    tracker.publish(key, { timestamp: Date.now() - 50, diagnostics: [{ message: 'type mismatch', severity: 1, range: { start: { line: 1, character: 0 }, end: { line: 1, character: 2 } } }] })
    const full = docs.retrievalEvidence()
    assert.equal(full.diagnostics.length, 1)
    assert.equal(full.diagnostics[0].diagnostics[0].message, 'type mismatch')
    assert.equal(full.diagnostics[0].diagnostics[0].line, 2)
    const scoped = docs.retrievalEvidence(['src'])
    assert.equal(scoped.diagnostics.length, 1)
    assert.ok(scoped.symbols.every(item => item.filePath.startsWith(sourceDir)))
    assert.ok(scoped.navigation.every(item => item.sourceFilePath.startsWith(sourceDir)))
  } finally {
    await docs.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})


test('16A.5: changed or closed documents invalidate cached LSP symbol and navigation evidence', async () => {
  const { root, docs, mainFile, targetFile } = setup()
  try {
    await docs.documentSymbols(targetFile)
    await docs.definition(mainFile, { line: 2, character: 3 })
    assert.ok(docs.retrievalEvidence().symbols.some(item => item.filePath === targetFile))
    assert.ok(docs.retrievalEvidence().navigation.length > 0)
    writeFileSync(targetFile, 'export const changed = true\n')
    await docs.syncFile(targetFile, 'export const changed = true\n', { waitForDiagnostics: false })
    assert.ok(!docs.retrievalEvidence().symbols.some(item => item.filePath === targetFile))
    assert.equal(docs.retrievalEvidence().navigation.length, 0)
    await docs.documentSymbols(targetFile)
    assert.ok(docs.retrievalEvidence().symbols.some(item => item.filePath === targetFile))
    await docs.closeFile(targetFile)
    assert.ok(!docs.retrievalEvidence().symbols.some(item => item.filePath === targetFile))
  } finally {
    await docs.shutdown()
    rmSync(root, { recursive: true, force: true })
  }
})
