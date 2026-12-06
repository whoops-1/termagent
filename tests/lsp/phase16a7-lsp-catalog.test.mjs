import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const {
  LSP_CATALOG,
  getBuiltinLspDefinitions,
  inspectLspCatalog,
  loadLspWorkspaceConfiguration,
  setLspWorkspaceTrusted,
  isTermuxEnvironment,
} = await import('../../dist/lsp/index.js')

function fixture(prefix = 'termagent-lsp-catalog-') {
  const workspace = mkdtempSync(path.join(tmpdir(), prefix))
  const home = mkdtempSync(path.join(tmpdir(), `${prefix}home-`))
  return { workspace, home, options: { homeDirectory: home } }
}

function config(home, value) {
  const dir = path.join(home, '.termagent')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ lsp: value }, null, 2))
}

function executable(file, script = '#!/bin/sh\nexit 0\n') {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, script)
  chmodSync(file, 0o755)
}

const originalPath = process.env.PATH

test('16A.7: catalog tracks all current OpenCode built-in entries without installing or starting them', async () => {
  const { workspace, home } = fixture()
  process.env.PATH = ''
  try {
    assert.equal(LSP_CATALOG.length, 34)
    const rows = await inspectLspCatalog(workspace)
    assert.equal(rows.length, 34)
    assert.deepEqual(rows.map(row => row.id), [
      'astro', 'bash', 'clangd', 'csharp', 'clojure-lsp', 'dart', 'deno', 'elixir-ls',
      'eslint', 'fsharp', 'gleam', 'gopls', 'haskell-language-server', 'jdtls', 'julials',
      'kotlin-ls', 'lua-ls', 'nixd', 'ocaml-lsp', 'oxlint', 'php-intelephense', 'prisma',
      'pyright', 'razor', 'ruby-lsp', 'rust', 'sourcekit-lsp', 'svelte', 'terraform',
      'tinymist', 'typescript', 'vue', 'yaml-ls', 'zls',
    ])
    assert.equal(rows.some(row => row.available), false)
    assert.ok(rows.every(row => row.enabled === false))
    const razor = LSP_CATALOG.find(entry => entry.id === 'razor')
    assert.equal(razor.command, 'roslyn-language-server')
    assert.deepEqual(razor.args, ['--stdio', '--autoLoadProjects'])
    assert.equal(razor.requirement, '.NET 10 runtime and the Roslyn language-server .NET tool')
    assert.equal(existsSync(path.join(home, '.termagent')), false)
  } finally {
    process.env.PATH = originalPath
    rmSync(workspace, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('16A.7: Termux detection and install guidance use only verified official packages', async () => {
  const { workspace, home } = fixture()
  const savedPrefix = process.env.PREFIX
  const savedTermuxVersion = process.env.TERMUX_VERSION
  delete process.env.TERMUX_VERSION
  process.env.PREFIX = '/data/data/com.termux/files/usr'
  try {
    assert.equal(isTermuxEnvironment(), true)
    assert.equal(isTermuxEnvironment({ TERMUX_APP__PACKAGE_NAME: 'com.termux' }), true)
    assert.equal(isTermuxEnvironment({ PREFIX: '/usr', TERMUX_VERSION: undefined }), false)
    const rows = await inspectLspCatalog(workspace)
    assert.equal(rows.find(row => row.id === 'clangd')?.termuxInstall, 'pkg install clang')
    assert.equal(rows.find(row => row.id === 'dart')?.termuxInstall, 'pkg install dart')
    assert.equal(rows.find(row => row.id === 'deno')?.termuxInstall, 'pkg install deno')
    assert.equal(rows.find(row => row.id === 'gleam')?.termuxInstall, 'pkg install gleam')
    assert.equal(rows.find(row => row.id === 'gopls')?.termuxInstall, 'pkg install golang gopls')
    assert.equal(rows.find(row => row.id === 'lua-ls')?.termuxInstall, 'pkg install lua-language-server')
    assert.equal(rows.find(row => row.id === 'rust')?.termuxInstall, 'pkg install rust rust-analyzer')
    assert.equal(rows.find(row => row.id === 'sourcekit-lsp')?.termuxInstall, 'pkg install swift')
    assert.equal(rows.find(row => row.id === 'tinymist')?.termuxInstall, 'pkg install tinymist')
    assert.equal(rows.find(row => row.id === 'zls')?.termuxInstall, 'pkg install zls')
    assert.equal(rows.find(row => row.id === 'typescript')?.termuxInstall,
      'pkg install nodejs-lts npm && npm install --save-dev typescript typescript-language-server')
    assert.equal(rows.find(row => row.id === 'eslint')?.termuxInstall,
      'pkg install nodejs-lts npm && npm install --save-dev vscode-langservers-extracted eslint')
    assert.equal(rows.find(row => row.id === 'ruby-lsp')?.termuxInstall,
      'pkg install ruby && gem install ruby-lsp')
    assert.equal(rows.find(row => row.id === 'kotlin-ls')?.termuxInstall, undefined,
      'do not confuse the Kotlin compiler package with the Kotlin language server')
  } finally {
    if (savedPrefix === undefined) delete process.env.PREFIX
    else process.env.PREFIX = savedPrefix
    if (savedTermuxVersion === undefined) delete process.env.TERMUX_VERSION
    else process.env.TERMUX_VERSION = savedTermuxVersion
    rmSync(workspace, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('16A.7: lsp true enables installed built-ins and resolves project-local npm executables without eager startup', async () => {
  const { workspace, home, options } = fixture()
  const server = path.join(workspace, 'node_modules', '.bin', 'typescript-language-server')
  executable(server)
  process.env.PATH = ''
  try {
    config(home, true)
    const inspected = await inspectLspCatalog(workspace)
    assert.equal(inspected.find(row => row.id === 'typescript').available, true)
    let loaded = await loadLspWorkspaceConfiguration(workspace, options)
    assert.deepEqual(loaded.serverIds, [], 'untrusted project-local binaries must not become executable definitions')
    await setLspWorkspaceTrusted(workspace, true, options)
    loaded = await loadLspWorkspaceConfiguration(workspace, options)
    assert.deepEqual(loaded.serverIds, ['typescript'])
    assert.equal(loaded.definitions[0].command, server)
    assert.equal(loaded.definitions[0].args.join(' '), '--stdio')
    assert.equal(existsSync(path.join(workspace, 'server-started')), false)
  } finally {
    process.env.PATH = originalPath
    rmSync(workspace, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('16A.7: object configuration enables catalog defaults, explicit built-in overrides and disable entries', async () => {
  const { workspace, home, options } = fixture()
  const localTs = path.join(workspace, 'node_modules', '.bin', 'typescript-language-server')
  executable(localTs)
  process.env.PATH = ''
  try {
    config(home, { typescript: { command: [process.execPath, '-e', 'process.exit(0)'], extensions: ['.tsx'] } })
    let loaded = await loadLspWorkspaceConfiguration(workspace, options)
    assert.deepEqual(loaded.serverIds, ['typescript'])
    assert.deepEqual(loaded.definitions[0].extensions, { '.tsx': 'tsx' })
    assert.equal(loaded.definitions[0].command, process.execPath)

    config(home, { typescript: { disabled: true } })
    loaded = await loadLspWorkspaceConfiguration(workspace, options)
    assert.deepEqual(loaded.serverIds, [])
  } finally {
    process.env.PATH = originalPath
    rmSync(workspace, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('16A.7: disabling a project-selected Deno server restores TypeScript extension ownership', async () => {
  const { workspace, home, options } = fixture()
  const deno = path.join(workspace, 'bin', 'deno')
  const ts = path.join(workspace, 'node_modules', '.bin', 'typescript-language-server')
  executable(deno)
  executable(ts)
  process.env.PATH = path.dirname(deno)
  try {
    writeFileSync(path.join(workspace, 'deno.json'), '{}')
    config(home, true)
    const projectConfigDir = path.join(workspace, '.termagent')
    mkdirSync(projectConfigDir, { recursive: true })
    writeFileSync(path.join(projectConfigDir, 'config.json'), JSON.stringify({ lsp: { deno: { disabled: true } } }))
    await setLspWorkspaceTrusted(workspace, true, options)
    const loaded = await loadLspWorkspaceConfiguration(workspace, options)
    assert.ok(!loaded.serverIds.includes('deno'))
    const typescript = loaded.definitions.find(item => item.id === 'typescript')
    assert.ok(typescript)
    assert.equal(typescript.extensions['.ts'], 'typescript')
  } finally {
    process.env.PATH = originalPath
    rmSync(workspace, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('16A.7: explicitly enabled supplemental lint servers can claim extensions from built-in language servers', async () => {
  const { workspace, home, options } = fixture()
  const localTs = path.join(workspace, 'node_modules', '.bin', 'typescript-language-server')
  executable(localTs)
  process.env.PATH = ''
  try {
    config(home, { eslint: { command: [process.execPath, '-e', 'process.exit(0)'], extensions: ['.ts'] } })
    await setLspWorkspaceTrusted(workspace, true, options)
    const loaded = await loadLspWorkspaceConfiguration(workspace, options)
    const eslint = loaded.definitions.find(item => item.id === 'eslint')
    const typescript = loaded.definitions.find(item => item.id === 'typescript')
    assert.ok(eslint)
    assert.equal(eslint.extensions['.ts'], 'ts')
    assert.ok(typescript)
    assert.equal(typescript.extensions['.ts'], undefined)
    assert.ok(typescript.extensions['.tsx'])
  } finally {
    process.env.PATH = originalPath
    rmSync(workspace, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('16A.7: Deno is selected only for a Deno project and takes precedence for its overlapping extensions', async () => {
  const { workspace, home, options } = fixture()
  const deno = path.join(workspace, 'bin', 'deno')
  const ts = path.join(workspace, 'node_modules', '.bin', 'typescript-language-server')
  executable(deno)
  executable(ts)
  process.env.PATH = path.dirname(deno)
  try {
    config(home, true)
    await setLspWorkspaceTrusted(workspace, true, options)
    let loaded = await loadLspWorkspaceConfiguration(workspace, options)
    assert.deepEqual(loaded.serverIds, ['typescript'])
    writeFileSync(path.join(workspace, 'deno.json'), '{}')
    loaded = await loadLspWorkspaceConfiguration(workspace, options)
    assert.ok(loaded.serverIds.includes('deno'))
    const denoDefinition = loaded.definitions.find(item => item.id === 'deno')
    const typescriptDefinition = loaded.definitions.find(item => item.id === 'typescript')
    assert.ok(denoDefinition.extensions['.ts'])
    assert.equal(typescriptDefinition.extensions['.ts'], undefined)
    assert.ok(typescriptDefinition.extensions['.cts'])
  } finally {
    process.env.PATH = originalPath
    rmSync(workspace, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})

test('16A.7: lsp list displays availability but never executes catalog processes', () => {
  const { workspace, home } = fixture()
  const capture = path.join(workspace, 'started')
  const bin = path.join(workspace, 'bin')
  executable(path.join(bin, 'typescript-language-server'), '#!/bin/sh\nprintf started > \"$LSP_SPAWN_MARKER\"\nexit 0\n')
  const cliArgs = ['dist/index.js', 'lsp', 'list', '--path', workspace]
  const result = spawnSync(process.execPath, cliArgs, {
    cwd: path.resolve('.'),
    env: { ...process.env, HOME: home, PATH: bin, LSP_SPAWN_MARKER: capture },
    encoding: 'utf8',
  })
  const termuxResult = spawnSync(process.execPath, cliArgs, {
    cwd: path.resolve('.'),
    env: { ...process.env, HOME: home, PATH: bin, PREFIX: '/data/data/com.termux/files/usr', TERMUX_VERSION: '0.118.3', LSP_SPAWN_MARKER: capture },
    encoding: 'utf8',
  })
  try {
    assert.equal(result.status, 0, result.stderr)
    assert.equal(termuxResult.status, 0, termuxResult.stderr)
    assert.match(termuxResult.stdout, /host: Termux\/Android\//)
    assert.match(termuxResult.stdout, /install \(Termux\):  pkg install golang gopls/)
    assert.match(termuxResult.stdout, /install:  Install the \.NET SDK, then install csharp-ls/)
    assert.doesNotMatch(termuxResult.stdout, /install \(Termux\):  Install the \.NET SDK/)
    assert.match(result.stdout, /typescript\s+available/)
    assert.match(result.stdout, /34 server executables available|\d+\/34 server executables available/)
    assert.match(result.stdout, /does not download or install/)
    assert.match(result.stdout, /only after this exact workspace is trusted/)
    assert.equal(existsSync(capture), false, 'catalog listing must not execute a discovered language server')
    assert.match(readFileSync(path.join(workspace, 'bin', 'typescript-language-server'), 'utf8'), /LSP_SPAWN_MARKER/)
  } finally {
    rmSync(workspace, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})
