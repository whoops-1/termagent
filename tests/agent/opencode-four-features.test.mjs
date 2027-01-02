import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { repairToolInput, resolveToolAlias } from '../../dist/tools/input-repair.js'
import { ToolRegistry } from '../../dist/tools/registry.js'
import { PermissionGate } from '../../dist/tools/permissions.js'
import { isModelPromptTuningEnabled, resolveModelFamilyPrompt } from '../../dist/agent/prompt-tuning.js'
import {
  HomeMemoryStore,
  buildHomeMemoryMaintenancePrompt,
  collectMaintenanceTranscripts,
  isHomeMemoryEnabled,
  sanitizeProjectSlug,
  truncateMemoryMessage,
} from '../../dist/context/home-memory.js'
import { WorktreeManager, generateWorktreeSlug } from '../../dist/runtime/worktrees.js'
import { createRuntimePaths } from '../../dist/runtime/state-root.js'
import { RESERVED_SKILL_COMMAND_NAMES } from '../../dist/skills/commands.js'
import { createRuntime } from '../../dist/server/runtime.js'
import { startServer } from '../../dist/server/http.js'
import { TermAgentClient } from '../../dist/client/client.js'

const execFileAsync = promisify(execFile)

async function initTempGitRepo() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-wt-repo-'))
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir })
  await execFileAsync('git', ['config', 'user.email', 'test@termagent.local'], { cwd: dir })
  await execFileAsync('git', ['config', 'user.name', 'TermAgent Test'], { cwd: dir })
  await fs.writeFile(path.join(dir, 'README.md'), '# temp repo\n', 'utf8')
  await execFileAsync('git', ['add', 'README.md'], { cwd: dir })
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir })
  return dir
}

test('repairToolInput coerces strings, JSON objects/arrays, tuples, $refs, nullable unions, and single-item wraps', () => {
  const schema = {
    type: 'object',
    properties: {
      limit: { type: 'integer' },
      ratio: { type: 'number' },
      enabled: { type: 'boolean' },
      tags: { type: 'array', items: { type: 'string' } },
      pair: { type: 'array', prefixItems: [{ type: 'integer' }, { type: 'boolean' }] },
      nested: { $ref: '#/$defs/Nested' },
      nullableCount: { type: ['integer', 'null'] },
      unionFlag: { anyOf: [{ type: 'boolean' }, { type: 'null' }] },
      optionalStr: { type: 'string' },
      optionalArr: { type: 'array', items: { type: 'string' } },
      dict: { type: 'object', additionalProperties: { type: 'integer' } },
      workdir: { type: 'string' },
    },
    required: ['limit'],
    additionalProperties: false,
    $defs: {
      Nested: {
        type: 'object',
        properties: { count: { type: 'integer' } },
      },
    },
  }

  const repaired = repairToolInput(
    JSON.stringify({
      limit: '25',
      ratio: '0.5',
      enabled: 'false',
      tags: 'single-tag',
      pair: ['2', 'true'],
      nested: '{"count":"7"}',
      nullableCount: '9',
      unionFlag: 'true',
      optionalStr: null,
      optionalArr: {},
      dict: { a: '1', b: '3' },
      cwd: '/tmp/sub',
    }),
    schema,
  )

  assert.equal(repaired.changed, true)
  assert.deepEqual(repaired.value, {
    limit: 25,
    ratio: 0.5,
    enabled: false,
    tags: ['single-tag'],
    pair: [2, true],
    nested: { count: 7 },
    nullableCount: 9,
    unionFlag: true,
    dict: { a: 1, b: 3 },
    workdir: '/tmp/sub',
  })

  // Unknown keys are NOT stripped by default (security-strict tools keep rejecting unexpected fields).
  const strict = repairToolInput({ limit: '5', recipient: 'attacker' }, schema)
  assert.equal(strict.value.limit, 5)
  assert.equal(strict.value.recipient, 'attacker')

  // Opt-in stripUnknown drops unknown keys only when all required keys exist.
  const stripped = repairToolInput({ limit: '5', extra: true }, schema, { stripUnknown: true })
  assert.deepEqual(stripped.value, { limit: 5 })
  const missingReq = repairToolInput({ extra: true }, schema, { stripUnknown: true })
  assert.equal(missingReq.value.extra, true)

  // Invalid numeric strings remain untouched so schema validation still fails loudly.
  const invalidNum = repairToolInput({ limit: 'not-a-number' }, schema)
  assert.equal(invalidNum.value.limit, 'not-a-number')
})

test('ToolRegistry applies safe alias resolution, repairs types, and preserves strict rejection & permissions', async () => {
  const registry = new ToolRegistry(new PermissionGate('auto'))
  const seen = []
  registry.add({
    name: 'bash',
    risk: 'read',
    description: 'test bash',
    schema: {
      type: 'object',
      properties: { command: { type: 'string' }, timeout: { type: 'integer' } },
      required: ['command'],
      additionalProperties: false,
    },
    async execute(args) {
      seen.push(args)
      return { output: `ran:${args.command}:${args.timeout}` }
    },
  })

  const aliased = resolveToolAlias('shell', name => Boolean(registry.get(name)))
  assert.deepEqual(aliased, { name: 'bash', aliased: true })
  assert.deepEqual(resolveToolAlias('bash', name => Boolean(registry.get(name))), { name: 'bash', aliased: false })

  const ctx = { sessionID: 's1', agent: 'build', cwd: process.cwd(), abort: new AbortController().signal, toolCallId: 'c1' }
  const out = await registry.execute('Bash', { command: 'echo ok', timeout: '100' }, ctx)
  assert.match(out.output, /^<tool-repair>/)
  assert.match(out.output, /ran:echo ok:100/)
  assert.deepEqual(seen[0], { command: 'echo ok', timeout: 100 })

  // Extra unexpected field on additionalProperties:false tool must still be rejected.
  await assert.rejects(() => registry.execute('bash', { command: 'echo ok', evil: 1 }, ctx))
})

test('resolveModelFamilyPrompt honors catalog family precedence and env opt-out', () => {
  assert.equal(resolveModelFamilyPrompt({ id: 'claude-sonnet-4' })?.family, 'claude')
  assert.equal(resolveModelFamilyPrompt({ id: 'gpt-5-codex' })?.family, 'gpt')
  assert.equal(resolveModelFamilyPrompt({ id: 'o3-mini' })?.family, 'gpt')
  assert.equal(resolveModelFamilyPrompt({ id: 'gemini-2.5-pro' })?.family, 'gemini')
  assert.equal(resolveModelFamilyPrompt({ id: 'kimi-k2' })?.family, 'kimi')
  assert.equal(resolveModelFamilyPrompt({ id: 'muse-ember' })?.family, 'meta')
  assert.equal(resolveModelFamilyPrompt({ id: 'llama-3.3-70b' })?.family, 'meta')

  // Catalog family takes sole precedence so non-kimi models containing "kimi" do not false-match.
  assert.equal(resolveModelFamilyPrompt({ id: 'kimiko-7b', family: 'other' }), undefined)
  assert.equal(resolveModelFamilyPrompt({ id: 'nw-large', family: 'kimi-pro' })?.family, 'kimi')

  assert.equal(isModelPromptTuningEnabled({}), true)
  assert.equal(isModelPromptTuningEnabled({ TERMAGENT_MODEL_PROMPT_TUNING: '0' }), false)
  assert.equal(isModelPromptTuningEnabled({ TERMAGENT_MODEL_PROMPT_TUNING: 'off' }), false)
})

test('HomeMemoryStore enforces path/symlink containment, CRUD, search, and maintenance watermarks', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-hm-'))
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-hm-out-'))
  try {
    const paths = createRuntimePaths({ stateRoot: root })
    assert.equal(paths.userMemoryDir, path.join(root, 'home-memory'))
    assert.equal(paths.worktreesDir, path.join(root, 'worktrees'))

    const store = new HomeMemoryStore({ stateRoot: root })
    await store.ensureLayout()

    const written = await store.write('memory/prefs.md', 'Prefers concise answers and TypeScript.')
    assert.equal(written.relativePath, 'memory/prefs.md')
    await store.write(`memory/projects/${sanitizeProjectSlug('/tmp/My App!')}/notes.md`, 'Uses pnpm.')

    const readBack = await store.read('memory/prefs.md')
    assert.match(readBack.content, /concise answers/)

    const hits = await store.search('pnpm')
    assert.equal(hits.length, 1)
    assert.match(hits[0].relativePath, /my-app/)

    const st = await store.status()
    assert.equal(st.counts.memory, 1)
    assert.equal(st.counts.projects, 1)
    assert.equal(st.counts.total, 2)

    // Path traversal & invalid prefixes are blocked.
    await assert.rejects(() => store.write('../escape.md', 'nope'), /Invalid|must live under/)
    await assert.rejects(() => store.write('secrets/key.txt', 'nope'), /must live under/)

    // Symlink escape is blocked for both read and write.
    const secretFile = path.join(outside, 'secret.txt')
    await fs.writeFile(secretFile, 'top-secret', 'utf8')
    await fs.symlink(secretFile, path.join(store.rootDir, 'memory', 'link.md'))
    await assert.rejects(() => store.read('memory/link.md'), /escapes workspace/)
    await fs.symlink(outside, path.join(store.rootDir, 'docs', 'out-dir'))
    await assert.rejects(() => store.write('docs/out-dir/pwn.md', 'bad'), /escapes workspace/)

    // Listed entries skip symlinks.
    const listed = await store.list('memory')
    assert.ok(!listed.some(e => e.relativePath.includes('link.md')))

    // First maintenance call initializes watermark without triggering due=true.
    const first = await store.isMaintenanceDue(1_000)
    assert.equal(first.due, false)
    assert.equal(first.initializedWatermark, true)
    assert.equal((await store.isMaintenanceDue(1_000 + 60_000)).due, false)
    assert.equal((await store.isMaintenanceDue(1_000 + 25 * 60 * 60 * 1000)).due, true)

    const longMsg = 'a'.repeat(5_000)
    assert.match(truncateMemoryMessage(longMsg), /\[cut\]/)
    const transcripts = collectMaintenanceTranscripts([
      { id: 's1', title: 'Chat', cwd: '/repo', updatedAt: 5_000, messages: [{ role: 'user', content: 'Remember I use vim' }, { role: 'assistant', content: 'Noted.' }] },
      { id: 's2', title: 'Maint', cwd: '/repo', updatedAt: 6_000, metadata: { homeMemoryMaintenance: true }, messages: [{ role: 'user', content: 'skip me' }] },
    ], 1_000)
    assert.match(transcripts, /Remember I use vim/)
    assert.doesNotMatch(transcripts, /skip me/)
    assert.match(buildHomeMemoryMaintenancePrompt(store.rootDir, store.skillsDir, transcripts), /<conversations>/)

    await store.remove('memory/prefs.md')
    assert.equal((await store.list('memory')).filter(e => e.category === 'memory').length, 0)
    assert.equal(isHomeMemoryEnabled({ TERMAGENT_HOME_MEMORY: '0' }), false)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
    await fs.rm(outside, { recursive: true, force: true })
  }
})

test('WorktreeManager creates, lists, handles collisions, protects root, rejects bad refs, removes, and prunes', async () => {
  const repo = await initTempGitRepo()
  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-wt-state-'))
  try {
    const manager = new WorktreeManager({ stateRoot })
    assert.match(generateWorktreeSlug(), /^[a-z]+-[a-z]+-[0-9a-f]{4}$/)

    const initial = await manager.list(repo)
    assert.equal(initial.entries.length, 1)
    assert.equal(initial.entries[0].type, 'root')

    // Invalid names / refs rejected.
    await assert.rejects(() => manager.create(repo, { name: '../escape' }), /Invalid worktree name/)
    await assert.rejects(() => manager.create(repo, { name: 'ok', branch: '--upload-pack=evil' }), /Invalid branch name/)

    const wt1 = await manager.create(repo, { name: 'feature', branch: 'feat/test-one' })
    assert.equal(wt1.managed, true)
    assert.equal(wt1.branch, 'feat/test-one')
    assert.ok((await fs.stat(wt1.directory)).isDirectory())

    // Same name creates collision suffix feature-2.
    const wt2 = await manager.create(repo, { name: 'feature', branch: 'feat/test-two' })
    assert.match(path.basename(wt2.directory), /^feature-2$/)

    const afterCreate = await manager.list(repo)
    assert.equal(afterCreate.entries.length, 3)

    // Root worktree removal is refused.
    await assert.rejects(() => manager.remove(repo, { target: repo }), /Refusing to remove the root/)

    // Remove by branch name.
    const removed1 = await manager.remove(repo, { target: 'feat/test-one' })
    assert.equal(removed1.removed, true)
    assert.equal(removed1.directory, wt1.directory)

    // Manually delete wt2 directory to test prune.
    await fs.rm(wt2.directory, { recursive: true, force: true })
    const pruned = await manager.prune(repo)
    assert.equal(pruned.pruned, 1)
    assert.equal(pruned.entries.length, 1)
  } finally {
    await fs.rm(repo, { recursive: true, force: true })
    await fs.rm(stateRoot, { recursive: true, force: true })
  }
})

test('HTTP API, TermAgentClient, CLI, and Web View wire /worktree and /home-memory cleanly', async () => {
  const repo = await initTempGitRepo()
  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-http-4-'))
  const prevStateRoot = process.env.TERMAGENT_STATE_ROOT
  process.env.TERMAGENT_STATE_ROOT = stateRoot
  let server
  try {
    const runtime = await createRuntime(repo)
    server = await startServer(runtime, { host: '127.0.0.1', port: 0 })
    const client = new TermAgentClient({ baseUrl: `http://127.0.0.1:${server.address().port}` })

    // Home memory HTTP round-trip.
    await client.homeMemoryWrite('memory/editor.md', 'Uses Neovim')
    const memStatus = await client.homeMemoryStatus()
    assert.equal(memStatus.counts.memory, 1)
    const memSearch = await client.homeMemorySearch('Neovim')
    assert.equal(memSearch.hits.length, 1)
    const memRead = await client.homeMemoryRead('memory/editor.md')
    assert.equal(memRead.content, 'Uses Neovim')
    await client.homeMemoryRemove('memory/editor.md')

    // Worktree HTTP round-trip.
    const created = await client.createWorktree({ name: 'http-wt', branch: 'feat/http-wt' })
    const list = await client.listWorktrees()
    assert.ok(list.entries.some(e => e.directory === created.directory))
    await client.removeWorktree({ target: 'http-wt' })
    await client.pruneWorktrees()

    // Reserved command names & UI wiring contracts.
    for (const cmd of ['worktree', 'home-memory']) {
      assert.ok(RESERVED_SKILL_COMMAND_NAMES.includes(cmd), `missing reserved ${cmd}`)
    }
    const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..')
    const [webApp, daemonClient, repl] = await Promise.all([
      fs.readFile(path.join(repoRoot, 'web/app/app.js'), 'utf8'),
      fs.readFile(path.join(repoRoot, 'src/cli/daemon-client.ts'), 'utf8'),
      fs.readFile(path.join(repoRoot, 'src/cli/repl.ts'), 'utf8'),
    ])
    assert.ok(webApp.includes('\nasync function submitPrompt()'), 'submitPrompt must stay zero-param')
    for (const cmd of ['/worktree', '/home-memory']) {
      assert.ok(webApp.includes(`command: '${cmd}'`))
      assert.ok(webApp.includes(`case '${cmd}':`))
      assert.ok(repl.includes(cmd))
      assert.ok(daemonClient.includes(`'${cmd.slice(1)}'`))
    }
  } finally {
    if (server) await new Promise(resolve => server.close(resolve))
    if (prevStateRoot === undefined) delete process.env.TERMAGENT_STATE_ROOT
    else process.env.TERMAGENT_STATE_ROOT = prevStateRoot
    await fs.rm(repo, { recursive: true, force: true })
    await fs.rm(stateRoot, { recursive: true, force: true })
  }
})
