import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const {
  createWorkspaceLspRuntime,
  getLspWorkspaceTrust,
  loadLspWorkspaceConfiguration,
  setLspWorkspaceTrusted,
} = await import('../../dist/lsp/index.js')

function makeDir(prefix = 'termagent-lsp-config-') {
  return mkdtempSync(path.join(tmpdir(), prefix))
}

function writeConfig(root, value) {
  const directory = path.join(root, '.termagent')
  mkdirSync(directory, { recursive: true })
  writeFileSync(path.join(directory, 'config.json'), JSON.stringify(value, null, 2))
}

function fixtureServer(capturePath) {
  return String.raw`
const fs = require('node:fs')
let input = Buffer.alloc(0)
function send(value) {
  const body = Buffer.from(JSON.stringify(value))
  process.stdout.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\r\n\r\n'), body]))
}
function handle(message) {
  if (message.method === 'initialize') {
    if (${JSON.stringify(capturePath)}) fs.writeFileSync(${JSON.stringify(capturePath)}, 'started')
    send({ jsonrpc: '2.0', id: message.id, result: { capabilities: { workspaceSymbolProvider: true } } })
  } else if (message.method === 'workspace/symbol') {
    send({ jsonrpc: '2.0', id: message.id, result: [] })
  } else if (message.method === 'shutdown') {
    send({ jsonrpc: '2.0', id: message.id, result: null })
  } else if (message.method === 'exit') process.exit(0)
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

function definition(root, capturePath) {
  return {
    command: [process.execPath, '-e', fixtureServer(capturePath)],
    cwd: '.',
    extensions: ['.ts'],
    startupTimeoutMs: 1_000,
    requestTimeoutMs: 1_000,
    shutdownTimeoutMs: 300,
  }
}

function setup() {
  const root = makeDir()
  const home = makeDir('termagent-lsp-home-')
  return { root, home, options: { homeDirectory: home } }
}

test('16A.4: ignores project LSP config until the exact canonical workspace is trusted', async () => {
  const { root, home, options } = setup()
  const capturePath = path.join(root, 'server-started')
  writeConfig(root, { lsp: { typescript: definition(root, capturePath) } })
  try {
    const untrusted = await loadLspWorkspaceConfiguration(root, options)
    assert.equal(untrusted.trusted, false)
    assert.equal(untrusted.projectConfigIgnored, true)
    assert.equal(untrusted.definitions.length, 0)
    assert.deepEqual(untrusted.projectServerIds, [])
    assert.equal(await getLspWorkspaceTrust(root, options).then(value => value.trusted), false)

    const trusted = await setLspWorkspaceTrusted(root, true, options)
    assert.equal(trusted.trusted, true)
    const loaded = await loadLspWorkspaceConfiguration(root, options)
    assert.ok(loaded.serverIds.includes('typescript'))
    assert.ok(loaded.serverIds.includes('clangd') || loaded.serverIds.includes('sourcekit-lsp') || loaded.serverIds.length === 1)
    assert.equal(loaded.definitions[0].cwd, root)
    assert.equal(statSync(path.join(home, '.termagent', 'lsp-trust.json')).mode & 0o777, 0o600)

    const runtime = await createWorkspaceLspRuntime(root, options)
    assert.equal(runtime.trust.definitions, undefined)
    assert.equal(runtime.documents.manager.list()[0].state, 'stopped')
    assert.equal(existsSync(capturePath), false)
    await runtime.documents.workspaceSymbols('fixture')
    assert.equal(runtime.documents.manager.list()[0].state, 'running')
    assert.equal(readFileSync(capturePath, 'utf8'), 'started')
    await runtime.shutdown()
    assert.equal(runtime.documents.manager.list().length, 0)

    const untrustedAgain = await setLspWorkspaceTrusted(root, false, options)
    assert.equal(untrustedAgain.trusted, false)
    assert.equal((await loadLspWorkspaceConfiguration(root, options)).definitions.length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('16A.4: user-level servers load without project trust and project definitions cannot override global lsp:false', async () => {
  const { root, home, options } = setup()
  const globalConfig = path.join(home, '.termagent', 'config.json')
  mkdirSync(path.dirname(globalConfig), { recursive: true })
  writeFileSync(globalConfig, JSON.stringify({ lsp: { globalTs: definition(root) } }))
  writeConfig(root, { lsp: { projectTs: definition(root) } })
  try {
    const config = await loadLspWorkspaceConfiguration(root, options)
    assert.ok(config.serverIds.includes('globalTs'))
    assert.equal(config.projectConfigIgnored, true)
    assert.equal(config.definitions[0].cwd, root)

    writeFileSync(globalConfig, JSON.stringify({ lsp: false }))
    await setLspWorkspaceTrusted(root, true, options)
    const disabled = await loadLspWorkspaceConfiguration(root, options)
    assert.deepEqual(disabled.serverIds, [])
    assert.deepEqual(disabled.definitions, [])
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('16A.4: trusted project settings can disable inherited IDs and replace definitions without synthetic commands', async () => {
  const { root, home, options } = setup()
  const globalConfig = path.join(home, '.termagent', 'config.json')
  mkdirSync(path.dirname(globalConfig), { recursive: true })
  writeFileSync(globalConfig, JSON.stringify({ lsp: { inherited: definition(root), retained: { ...definition(root), extensions: ['.tsx'] } } }))
  writeConfig(root, { lsp: { inherited: { disabled: true }, replacement: definition(root) } })
  try {
    await setLspWorkspaceTrusted(root, true, options)
    const loaded = await loadLspWorkspaceConfiguration(root, options)
    assert.ok(loaded.serverIds.includes('replacement'))
    assert.ok(loaded.serverIds.includes('retained'))
    assert.equal(loaded.definitions.some(item => item.command === '__disabled__'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('16A.4: rejects server cwd traversal, symlink escape, malformed env and unknown config keys', async () => {
  const { root, home, options } = setup()
  const outside = makeDir('termagent-lsp-outside-')
  try {
    await setLspWorkspaceTrusted(root, true, options)
    writeConfig(root, { lsp: { escape: { ...definition(root), cwd: '../' + path.basename(outside) } } })
    await assert.rejects(loadLspWorkspaceConfiguration(root, options), /cwd must remain inside/)

    const link = path.join(root, 'linked-outside')
    symlinkSync(outside, link, 'dir')
    writeConfig(root, { lsp: { escape: { ...definition(root), cwd: 'linked-outside' } } })
    await assert.rejects(loadLspWorkspaceConfiguration(root, options), /cwd must resolve to a directory inside/)

    writeConfig(root, { lsp: { invalid: { ...definition(root), env: null } } })
    await assert.rejects(loadLspWorkspaceConfiguration(root, options), /env must be an object/)

    writeConfig(root, { lsp: { invalid: { ...definition(root), unexpected: true } } })
    await assert.rejects(loadLspWorkspaceConfiguration(root, options), /Unknown LSP server setting/)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('16A.4: rejects a symlinked workspace .termagent configuration directory', async () => {
  const { root, home, options } = setup()
  const outside = makeDir('termagent-lsp-config-outside-')
  try {
    writeFileSync(path.join(outside, 'config.json'), JSON.stringify({ lsp: { escape: definition(root) } }))
    symlinkSync(outside, path.join(root, '.termagent'), 'dir')
    await assert.rejects(setLspWorkspaceTrusted(root, true, options), /configuration directory must be a regular, non-symlink directory/)
    assert.equal((await getLspWorkspaceTrust(root, options).catch(() => ({ trusted: false }))).trusted, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('16A.4: trust grant rolls back when definitions collide on extension ownership', async () => {
  const { root, home, options } = setup()
  writeConfig(root, { lsp: { ts: definition(root), ts2: definition(root) } })
  try {
    await assert.rejects(setLspWorkspaceTrusted(root, true, options), /configured by both/)
    const afterRollback = await loadLspWorkspaceConfiguration(root, options)
    assert.equal(afterRollback.trusted, false)
    assert.deepEqual(afterRollback.definitions, [])
    assert.deepEqual(JSON.parse(readFileSync(path.join(home, '.termagent', 'lsp-trust.json'), 'utf8')).workspaces, [])
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})


test('16A.4: daemon/server runtime injects navigation tools from trusted definitions without eager process startup', async () => {
  const { root, home, options } = setup()
  const capturePath = path.join(root, 'server-must-stay-stopped')
  const envKeys = ['HOME', 'TERMAGENT_PROVIDER', 'TERMAGENT_BASE_URL', 'TERMAGENT_API_KEY', 'TERMAGENT_MODEL', 'TERMAGENT_APPROVALS', 'TERMAGENT_TASK_ROOT']
  const previousEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]))
  let runtime
  try {
    writeConfig(root, { lsp: { typescript: definition(root, capturePath) } })
    process.env.HOME = home
    process.env.TERMAGENT_PROVIDER = 'openai-compatible'
    process.env.TERMAGENT_BASE_URL = 'http://127.0.0.1:1/v1'
    process.env.TERMAGENT_API_KEY = 'test'
    process.env.TERMAGENT_MODEL = 'phase16a4-runtime-test'
    process.env.TERMAGENT_APPROVALS = 'auto'
    process.env.TERMAGENT_TASK_ROOT = path.join(home, '.termagent', 'tasks')
    await setLspWorkspaceTrusted(root, true, options)

    const { createRuntime } = await import('../../dist/server/runtime.js')
    runtime = await createRuntime(root)
    assert.ok(runtime.lsp.serverIds.includes('typescript'))
    assert.equal(runtime.lsp.definitions, undefined, 'runtime API snapshot must not expose executable definitions')
    const session = await runtime.store.create(root, 'phase16a4-runtime-test')
    const provider = runtime.getProvider().select('building').provider
    let exposedTools = []
    provider.stream = async function* (_messages, tools) {
      exposedTools = tools.map(item => item.function?.name).filter(Boolean)
      yield { type: 'text', delta: 'runtime integration verified' }
      yield { type: 'done', finishReason: 'stop' }
    }
    await runtime.runPrompt(session.id, [], 'Inspect the current TypeScript workspace.')

    for (const name of ['lsp_definition', 'lsp_references', 'lsp_document_symbols', 'lsp_workspace_symbols']) {
      assert.ok(exposedTools.includes(name), `runtime did not expose ${name}`)
    }
    assert.equal(existsSync(capturePath), false, 'navigation tools must not start language servers merely by being exposed')
  } finally {
    await runtime?.close()
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key]
      else process.env[key] = previousEnv[key]
    }
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('16A.4: CLI exposes explicit trust, untrust and status operations without spawning configured servers', async () => {
  const { root, home } = setup()
  const capturePath = path.join(root, 'must-not-start')
  writeConfig(root, { lsp: { fixture: definition(root, capturePath) } })
  const cli = (...args) => spawnSync(process.execPath, ['dist/index.js', 'lsp', ...args, '--path', root], {
    cwd: path.resolve('.'), env: { ...process.env, HOME: home }, encoding: 'utf8',
  })
  try {
    const initial = cli('status')
    assert.equal(initial.status, 0, initial.stderr)
    assert.match(initial.stdout, /project configuration: not trusted/)
    assert.match(initial.stdout, /project LSP configuration exists but was ignored/)
    assert.equal(existsSync(capturePath), false)

    const trusted = cli('trust')
    assert.equal(trusted.status, 0, trusted.stderr)
    assert.match(trusted.stdout, /project configuration: trusted/)
    assert.match(trusted.stdout, /active server definitions: .*fixture/)
    assert.equal(existsSync(capturePath), false)

    const untrusted = cli('untrust')
    assert.equal(untrusted.status, 0, untrusted.stderr)
    assert.match(untrusted.stdout, /project configuration: not trusted/)
    assert.equal(existsSync(capturePath), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})
