import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { FORK_NOTICE, isForkedSession } from '../../dist/session/fork-notice.js'
import {
  ThinkingSignatureTracker,
  isThinkingSignatureError,
  sharedThinkingSignatures,
  stripUnsignedReasoning,
  thinkingRouteKey,
} from '../../dist/providers/thinking-signature.js'
import { PermissionGate, normalizePathForMatch, pathRuleIgnoresCase } from '../../dist/tools/permissions.js'
import {
  defaultTextVerbosity,
  disallowedModelEditTools,
  isDefaultVerbosityEnabled,
  modelUsesPatchEditing,
} from '../../dist/agent/prompt-tuning.js'
import {
  SIDE_THREAD_READ_ONLY_TOOLS,
  filterSideThreadTools,
  formatSideHandoffText,
  sideThreadTitle,
} from '../../dist/session/side-thread.js'
import { Agent } from '../../dist/agent/agent.js'
import { ToolRegistry } from '../../dist/tools/registry.js'
import { SessionStore } from '../../dist/session/store.js'
import { OpenAICompatibleProvider } from '../../dist/providers/openai-compatible.js'
import { RESERVED_SKILL_COMMAND_NAMES } from '../../dist/skills/commands.js'
import { createRuntime } from '../../dist/server/runtime.js'
import { startServer } from '../../dist/server/http.js'
import { TermAgentClient } from '../../dist/client/client.js'

function tool(name, risk = 'write') {
  return {
    name,
    risk,
    description: `test tool ${name}`,
    schema: { type: 'object', properties: {} },
    async execute() { return { output: `${name}:ok` } },
  }
}

test('1. Fork notice detects forked non-subagent sessions and injects FORK_NOTICE without mutating stored messages', async () => {
  assert.equal(isForkedSession(undefined, []), false)
  assert.equal(isForkedSession({ parentId: 'p1', kind: 'subagent' }, [{ type: 'branch' }]), false)
  assert.equal(isForkedSession({ parentId: 'p1' }, []), true)
  assert.equal(isForkedSession(undefined, [{ type: 'branch' }]), true)

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-fork-'))
  try {
    const store = new SessionStore(dir)
    const parent = await store.create(dir, 'mock-model')
    await store.appendMessage(parent.id, { role: 'user', content: 'start task' })
    const child = await store.fork(parent.id, 1)
    const loadedChild = await store.load(child.id)
    // Transcript length invariant preserved (v04.test.mjs compatibility).
    assert.equal(loadedChild.messages.length, 1)

    let seenSystem = ''
    const provider = {
      id: 'mock',
      model: 'mock-model',
      async *stream(msgs) {
        seenSystem = String(msgs.find(m => m.role === 'system')?.content || '')
        yield { type: 'text', delta: 'ok' }
        yield { type: 'done' }
      },
    }
    const agent = new Agent(provider, new ToolRegistry(new PermissionGate('auto')), store)
    await agent.run({ sessionId: child.id, messages: loadedChild.messages, cwd: dir, prompt: 'continue' })
    assert.ok(seenSystem.includes(FORK_NOTICE), 'forked session system prompt must include FORK_NOTICE')

    seenSystem = ''
    const loadedParent = await store.load(parent.id)
    await agent.run({ sessionId: parent.id, messages: loadedParent.messages, cwd: dir, prompt: 'continue parent' })
    assert.ok(!seenSystem.includes('<fork-notice>'), 'parent session must not receive FORK_NOTICE')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('2. Thinking-signature fallback detects rejections, tracks bounded routes, strips unsigned blocks, and retries once', async () => {
  assert.equal(isThinkingSignatureError(new Error('Invalid signature in thinking block')), true)
  assert.equal(isThinkingSignatureError(new Error('reasoning signature is required')), true)
  assert.equal(isThinkingSignatureError(new Error('rate limit exceeded')), false)

  const tracker = new ThinkingSignatureTracker()
  for (let i = 0; i < 260; i++) tracker.markRejected(`r${i}`)
  assert.equal(tracker.size, 256)
  assert.equal(tracker.requiresSignature('r0'), false)
  assert.equal(tracker.requiresSignature('r259'), true)
  tracker.clear()
  assert.equal(tracker.size, 0)

  const stripped = stripUnsignedReasoning([
    {
      role: 'assistant',
      content: 'hi',
      reasoning: 'unsigned',
      reasoningParts: [
        { text: 'unsigned thought' },
        { text: 'signed thought', signature: 'sig_abc' },
        { text: '', redactedData: 'redacted_xyz' },
      ],
    },
    {
      role: 'assistant',
      content: 'hello',
      reasoning: 'only unsigned',
    },
  ])
  assert.equal(stripped.stripped, 2)
  assert.equal(stripped.messages[0].reasoningParts.length, 2)
  assert.equal(stripped.messages[1].reasoning, undefined)

  // End-to-end Agent retry test.
  sharedThinkingSignatures.clear()
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-sig-'))
  try {
    const store = new SessionStore(dir)
    const session = await store.create(dir, 'sig-model')
    let calls = 0
    let secondCallHadUnsigned = null
    const provider = {
      id: 'sig-provider',
      model: 'sig-model',
      config: { model: 'sig-model', baseUrl: 'https://example.invalid' },
      async *stream(msgs) {
        calls++
        if (calls === 1) {
          throw new Error('400: Invalid signature in thinking block')
        }
        secondCallHadUnsigned = msgs.some(m => m.role === 'assistant' && m.reasoning === 'drop-me')
        yield { type: 'text', delta: 'recovered' }
        yield { type: 'done' }
      },
    }
    const agent = new Agent(provider, new ToolRegistry(new PermissionGate('auto')), store)
    const messages = [{ role: 'assistant', content: 'prev', reasoning: 'drop-me' }]
    const out = await agent.run({ sessionId: session.id, messages, cwd: dir, prompt: 'next' })
    assert.equal(calls, 2)
    assert.equal(secondCallHadUnsigned, false)
    assert.equal(out, 'recovered')
    assert.equal(
      sharedThinkingSignatures.requiresSignature(thinkingRouteKey({ provider: 'sig-provider', model: 'sig-model', baseUrl: 'https://example.invalid' })),
      true,
    )
  } finally {
    sharedThinkingSignatures.clear()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('3. Case-insensitive path rule matching normalizes Windows slashes and blocks mixed-case denies', async () => {
  assert.equal(pathRuleIgnoresCase('read', 'C:\\Users\\me\\file.env'), true)
  assert.equal(pathRuleIgnoresCase('edit', '\\\\server\\share\\file.txt'), true)
  assert.equal(pathRuleIgnoresCase('read', '/home/me/file', { caseInsensitive: false }), false)
  assert.equal(pathRuleIgnoresCase('read', '/Users/me/file', { caseInsensitive: true }), true)
  assert.equal(normalizePathForMatch('C:\\Users\\Me\\.TERMAGENT\\creds.json'), 'C:/Users/Me/.TERMAGENT/creds.json')

  const gate = new PermissionGate('auto', process.stdin, process.stdout, [
    { tool: 'read', pattern: 'C:/Users/me/.termagent/*', decision: 'deny' },
  ])
  const readTool = {
    name: 'read_file',
    risk: 'read',
    description: 'read',
    schema: { type: 'object', properties: { path: { type: 'string' } } },
    permission: { action: 'read' },
    async execute() { return { output: 'secret' } },
  }
  await assert.rejects(
    () => gate.check(readTool, { path: 'C:\\Users\\me\\.TERMAGENT\\credentials.json' }, new AbortController().signal, {
      sessionID: 's1', agent: 'build', cwd: process.cwd(), abort: new AbortController().signal, toolCallId: 'c1',
    }),
    /Denied|permission/i,
  )
})

test('4. Model-aware edit tool policy swaps apply_patch vs edit_file/write_file safely in Agent schemas', async () => {
  assert.equal(modelUsesPatchEditing('gpt-5'), true)
  assert.equal(modelUsesPatchEditing({ id: 'gpt-5', name: undefined, family: undefined }), true)
  assert.equal(modelUsesPatchEditing({ id: 'gpt-5', name: 'GPT 5' }), true)
  assert.equal(modelUsesPatchEditing('gpt-5.2-codex'), true)
  assert.equal(modelUsesPatchEditing('gpt-6'), true)
  assert.equal(modelUsesPatchEditing('gpt-4o'), false)
  assert.equal(modelUsesPatchEditing('gpt-oss-120b'), false)
  assert.equal(modelUsesPatchEditing('claude-sonnet-4'), false)

  assert.deepEqual(
    disallowedModelEditTools('gpt-5', { hasApplyPatch: true, hasEditOrWrite: true }),
    ['edit_file', 'write_file'],
  )
  assert.deepEqual(
    disallowedModelEditTools('gpt-5', { hasApplyPatch: false, hasEditOrWrite: true }),
    [],
  )
  assert.deepEqual(
    disallowedModelEditTools('claude-sonnet-4', { hasApplyPatch: true, hasEditOrWrite: true }),
    ['apply_patch'],
  )
  // Unknown / mock models stay unrestricted.
  assert.deepEqual(
    disallowedModelEditTools('mock-model', { hasApplyPatch: true, hasEditOrWrite: true }),
    [],
  )
  assert.deepEqual(
    disallowedModelEditTools('gpt-5', { hasApplyPatch: true, hasEditOrWrite: true }, { TERMAGENT_MODEL_EDIT_POLICY: '0' }),
    [],
  )

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-editpol-'))
  try {
    const store = new SessionStore(dir)
    const session = await store.create(dir, 'gpt-5')
    const registry = new ToolRegistry(new PermissionGate('auto'))
    registry.add(tool('read_file', 'read'))
    registry.add(tool('edit_file', 'write'))
    registry.add(tool('write_file', 'write'))
    registry.add(tool('apply_patch', 'write'))

    const seenByModel = {}
    for (const model of ['gpt-5', 'claude-sonnet-4']) {
      const provider = {
        id: 'test',
        model,
        async *stream(_msgs, tools) {
          seenByModel[model] = tools.map(t => t.function.name).sort()
          yield { type: 'text', delta: 'ok' }
          yield { type: 'done' }
        },
      }
      const agent = new Agent(provider, registry, store)
      await agent.run({ sessionId: session.id, messages: [], cwd: dir, prompt: 'hi' })
    }
    assert.ok(seenByModel['gpt-5'].includes('apply_patch'))
    assert.ok(!seenByModel['gpt-5'].includes('edit_file'))
    assert.ok(!seenByModel['gpt-5'].includes('write_file'))
    assert.ok(!seenByModel['claude-sonnet-4'].includes('apply_patch'))
    assert.ok(seenByModel['claude-sonnet-4'].includes('edit_file'))
    assert.ok(seenByModel['claude-sonnet-4'].includes('write_file'))
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('5. Default low text verbosity applies only to supported OpenAI/Azure GPT-5+/6+ models and respects opt-out', async () => {
  assert.equal(defaultTextVerbosity({ model: 'gpt-5', provider: 'openai' }), 'low')
  assert.equal(defaultTextVerbosity({ model: 'gpt-5-mini', baseUrl: 'https://api.openai.com/v1' }), 'low')
  assert.equal(defaultTextVerbosity({ model: 'gpt-5.2', provider: 'azure' }), 'low')
  assert.equal(defaultTextVerbosity({ model: 'gpt-6-mini', provider: 'openai' }), 'low')
  assert.equal(defaultTextVerbosity({ model: 'openai/gpt-5', baseUrl: 'https://gateway.example/v1' }), 'low')
  assert.equal(defaultTextVerbosity({ model: 'gpt-5-chat', provider: 'openai' }), undefined)
  assert.equal(defaultTextVerbosity({ model: 'gpt-4o', provider: 'openai' }), undefined)
  // Generic third-party OpenAI-compatible server must not receive unknown verbosity field by default.
  assert.equal(defaultTextVerbosity({ model: 'gpt-5', provider: 'custom', baseUrl: 'http://127.0.0.1:11434/v1' }), undefined)
  assert.equal(isDefaultVerbosityEnabled({ TERMAGENT_DEFAULT_VERBOSITY: '0' }), false)

  // Verify real serialized payload via OpenAICompatibleProvider with intercepted fetch.
  const prevFetch = globalThis.fetch
  const bodies = []
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body || '{}')))
    return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    })
  }
  try {
    const openaiProv = new OpenAICompatibleProvider({
      provider: 'openai',
      model: 'gpt-5',
      apiKey: 'sk-test',
      baseUrl: 'https://api.openai.com/v1',
    })
    for await (const _e of openaiProv.stream([{ role: 'user', content: 'hi' }], [], new AbortController().signal)) {}
    assert.equal(bodies[0].verbosity, 'low')

    const localProv = new OpenAICompatibleProvider({
      provider: 'openai-compatible',
      model: 'gpt-5',
      apiKey: 'local',
      baseUrl: 'http://127.0.0.1:8080/v1',
    })
    for await (const _e of localProv.stream([{ role: 'user', content: 'hi' }], [], new AbortController().signal)) {}
    assert.equal('verbosity' in bodies[1], false)

    const explicitProv = new OpenAICompatibleProvider({
      provider: 'openai',
      model: 'gpt-5',
      apiKey: 'sk-test',
      baseUrl: 'https://api.openai.com/v1',
      textVerbosity: 'high',
    })
    for await (const _e of explicitProv.stream([{ role: 'user', content: 'hi' }], [], new AbortController().signal)) {}
    assert.equal(bodies[2].verbosity, 'high')
  } finally {
    globalThis.fetch = prevFetch
  }
})

test('6. Side threads (/btw) stay read-only, isolate main session transcript, and work via HTTP API/client/UIs', async () => {
  assert.equal(sideThreadTitle('a   very   long   ' + 'x'.repeat(100)).length, 80)
  const filtered = filterSideThreadTools(['read_file', 'grep', 'edit_file', 'write_file', 'apply_patch', 'bash', 'parallel_agents'])
  assert.deepEqual(filtered, ['read_file', 'grep'])
  assert.ok(SIDE_THREAD_READ_ONLY_TOOLS.has('repo_map'))
  assert.match(formatSideHandoffText({ message: 'try X', questions: ['do X'] }), /<user-messages>[\s\S]*<handoff>/)

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-btw-'))
  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-btw-state-'))
  const prevStateRoot = process.env.TERMAGENT_STATE_ROOT
  process.env.TERMAGENT_STATE_ROOT = stateRoot
  let server
  try {
    const runtime = await createRuntime(dir)
    const session = await runtime.store.create(dir, 'mock-model')
    await runtime.store.appendMessage(session.id, { role: 'user', content: 'Main question' })
    const before = (await runtime.store.load(session.id)).messages.length

    // Replace active provider stream with a deterministic mock.
    const origCreate = runtime.getProvider().createExecution.bind(runtime.getProvider())
    runtime.getProvider().createExecution = (ctx) => {
      const real = origCreate(ctx)
      return {
        ...real,
        async *stream(msgs) {
          assert.ok(msgs.some(m => String(m.content || '').includes('<side-thread>')))
          yield { type: 'text', delta: 'Quick side answer' }
          yield { type: 'done' }
        },
      }
    }

    server = await startServer(runtime, { host: '127.0.0.1', port: 0 })
    const client = new TermAgentClient({ baseUrl: `http://127.0.0.1:${server.address().port}` })

    const asked = await client.askSideThread(session.id, 'What does this module do?')
    assert.equal(asked.entry.answer, 'Quick side answer')
    assert.equal(asked.entries.length, 1)

    const fetched = await client.getSideThread(session.id)
    assert.equal(fetched.entries.length, 1)

    // Main session history MUST NOT be polluted by /btw.
    const after = (await runtime.store.load(session.id)).messages.length
    assert.equal(after, before)

    const cleared = await client.clearSideThread(session.id)
    assert.deepEqual(cleared.entries, [])

    assert.ok(RESERVED_SKILL_COMMAND_NAMES.includes('btw'))
    const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..')
    const [webApp, daemonClient, repl] = await Promise.all([
      fs.readFile(path.join(repoRoot, 'web/app/app.js'), 'utf8'),
      fs.readFile(path.join(repoRoot, 'src/cli/daemon-client.ts'), 'utf8'),
      fs.readFile(path.join(repoRoot, 'src/cli/repl.ts'), 'utf8'),
    ])
    assert.ok(webApp.includes('\nasync function submitPrompt()'))
    assert.ok(webApp.includes("command: '/btw'"))
    assert.ok(webApp.includes("case '/btw':"))
    assert.ok(daemonClient.includes("'btw'"))
    assert.ok(repl.includes("'/btw'"))
  } finally {
    if (server) await new Promise(resolve => server.close(resolve))
    if (prevStateRoot === undefined) delete process.env.TERMAGENT_STATE_ROOT
    else process.env.TERMAGENT_STATE_ROOT = prevStateRoot
    await fs.rm(dir, { recursive: true, force: true })
    await fs.rm(stateRoot, { recursive: true, force: true })
  }
})
