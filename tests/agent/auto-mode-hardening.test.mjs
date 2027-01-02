import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

import { ExecutionWorkflow, initialWorkflow, restoreWorkflow } from '../../dist/agent/workflow.js'
import { Agent } from '../../dist/agent/agent.js'
import { SessionStore } from '../../dist/session/store.js'
import { ToolRegistry } from '../../dist/tools/registry.js'
import { PermissionGate } from '../../dist/tools/permissions.js'
import { sessionTodoTool } from '../../dist/tools/session-todo.js'
import { verifyTool } from '../../dist/tools/verify.js'
import { createRuntime } from '../../dist/server/runtime.js'

const abortSignal = new AbortController().signal

async function tmpDir(prefix = 'termagent-auto-hard-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

function fakeTool(name, risk, execute = async () => ({ output: 'ok' }), extra = {}) {
  return { name, risk, description: name, schema: { type: 'object', properties: {} }, execute, ...extra }
}

function call(id, name, args) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
}

class ScriptedProvider {
  id = 'scripted'
  model = 'test-model'
  config = { model: 'test-model', baseUrl: 'http://127.0.0.1' }
  seenMessages = []
  seenSchemas = []
  constructor(script) { this.script = [...script] }
  async *stream(messages, schemas) {
    this.seenMessages.push(messages.map(m => ({ ...m })))
    this.seenSchemas.push((schemas || []).map(s => s.function?.name))
    const step = this.script.shift() ?? { text: 'done' }
    if (step.error) throw step.error
    if (step.text) yield { type: 'text', delta: step.text }
    for (const c of step.calls || []) yield { type: 'tool_call', call: c }
    yield { type: 'done', finishReason: step.calls?.length ? 'tool_calls' : 'stop' }
  }
}

test('auto-mode: passing verify_project with error/failed words in stdout is NOT misclassified as failed', () => {
  const w = new ExecutionWorkflow(initialWorkflow(), 3)
  w.applyTodo([{ id: '1', task: 'fix tests', status: 'pending' }])
  w.observeTool('write_file', { path: 'a.ts' }, 'wrote a.ts')
  w.afterRound(true, true, true)
  assert.equal(w.state.phase, 'verifying')

  const misleadingStdout = 'tests 24 · pass 24 · 0 failed · Error handling test OK · failure recovery ok · exception path verified'
  w.observeTool('verify_project', {}, misleadingStdout, { ok: true, status: 'passed', verification: { ok: true, status: 'passed', settled: true } })
  assert.equal(w.state.phase, 'complete')
  assert.equal(w.state.verificationPassed, true)
  assert.equal(w.state.verificationFailures, 0)
  assert.equal(w.state.lastVerificationStatus, 'passed')
  assert.equal(w.state.dirty, false)
})

test('auto-mode: structured failure/timeout/cancelled beats optimistic stdout text', () => {
  for (const status of ['failed', 'timeout', 'cancelled']) {
    const w = new ExecutionWorkflow(initialWorkflow(), 2)
    w.applyTodo([{ id: '1', task: 'test', status: 'pending' }])
    w.transitionTo('verifying', 'ready')
    w.observeTool('verify_project', {}, 'exit=0 passed', { ok: false, status })
    assert.equal(w.state.phase, 'iterating')
    assert.equal(w.state.verificationPassed, false)
    assert.equal(w.state.lastVerificationStatus, status)
    w.transitionTo('verifying', 'retry')
    w.observeTool('verify_project', {}, 'exit=0 passed', { verification: { ok: false, status } })
    assert.equal(w.state.phase, 'blocked')
  }
})

test('auto-mode: unstructured verify_project output still falls back fail-closed', () => {
  const w = new ExecutionWorkflow(initialWorkflow(), 2)
  w.applyTodo([{ id: '1', task: 'test', status: 'pending' }])
  w.transitionTo('verifying', 'ready')
  w.observeTool('verify_project', {}, 'exit=1 failed: assertion mismatch')
  assert.equal(w.state.phase, 'iterating')
  assert.equal(w.state.verificationPassed, false)
})

test('auto-mode: no_command gives actionable guidance and blocks at failure limit', () => {
  const w = new ExecutionWorkflow(initialWorkflow(), 2)
  w.applyTodo([{ id: '1', task: 'check', status: 'pending' }])
  w.transitionTo('verifying', 'ready')
  w.observeTool('verify_project', {}, 'No safe verification command detected.', { ok: false, status: 'no_command' })
  assert.equal(w.state.phase, 'iterating')
  assert.equal(w.state.lastVerificationStatus, 'no_command')
  assert.match(w.reminder(), /explicit safe verification command/i)
  w.transitionTo('verifying', 'retry')
  w.observeTool('verify_project', {}, 'No safe verification command detected.', { ok: false, status: 'no_command' })
  assert.equal(w.state.phase, 'blocked')
  assert.match(w.state.lastProgress || '', /could not be detected/i)
})

test('auto-mode: canonical repeat detection catches reordered JSON argument keys', () => {
  const w = new ExecutionWorkflow(initialWorkflow(), 3, Number.MAX_SAFE_INTEGER, 4)
  w.applyTodo([{ id: '1', task: 'inspect', status: 'pending' }])
  w.observeTool('read_file', { a: 1, b: 2 }, 'content')
  w.observeTool('read_file', { b: 2, a: 1 }, 'content')
  w.observeTool('read_file', { a: 1, b: 2 }, 'content')
  assert.notEqual(w.state.phase, 'blocked')
  w.observeTool('read_file', { b: 2, a: 1 }, 'content')
  assert.equal(w.state.phase, 'blocked')
  assert.match(w.state.lastProgress || '', /4 identical calls/i)
})

test('auto-mode: successful write immediately invalidates verificationPassed; failed write does not', () => {
  const w = new ExecutionWorkflow({ ...initialWorkflow(), phase: 'iterating', planItems: 1, verificationPassed: true, lastVerificationStatus: 'passed' }, 3)
  w.observeTool('edit_file', { path: 'x.ts' }, 'could not match anchor', { ok: false })
  assert.equal(w.state.verificationPassed, true)
  assert.equal(w.state.dirty, false)
  w.observeTool('edit_file', { path: 'x.ts' }, 'edited x.ts', { ok: true })
  assert.equal(w.state.verificationPassed, false)
  assert.equal(w.state.lastVerificationStatus, undefined)
  assert.equal(w.state.dirty, true)
})

test('auto-mode: phase tool allowlists protect boundaries without blocking legitimate read/diagnostic tools', () => {
  const w = new ExecutionWorkflow(initialWorkflow(), 3)
  // planning
  assert.equal(w.allowedTool(fakeTool('read_file', 'read'), true), true)
  assert.equal(w.allowedTool(fakeTool('lsp_diagnostics', 'read'), true), true)
  assert.equal(w.allowedTool(fakeTool('todo', 'read'), true), true)
  assert.equal(w.allowedTool(fakeTool('workflow_phase', 'read'), true), true)
  assert.equal(w.allowedTool(fakeTool('write_file', 'write'), true), false)
  assert.equal(w.allowedTool(fakeTool('bash', 'shell'), true), false)
  assert.equal(w.allowedTool(fakeTool('notify_owner', 'write'), true), false)

  // building
  w.applyTodo([{ id: '1', task: 'impl', status: 'pending' }])
  assert.equal(w.state.phase, 'building')
  assert.equal(w.allowedTool(fakeTool('lsp_definition', 'read'), true), true)
  assert.equal(w.allowedTool(fakeTool('list_dir', 'read'), true), true)
  assert.equal(w.allowedTool(fakeTool('knowledge_search', 'read'), true), true)
  assert.equal(w.allowedTool(fakeTool('write_file', 'write'), true), true)
  assert.equal(w.allowedTool(fakeTool('bash', 'shell'), true), true)

  // verifying
  w.transitionTo('verifying', 'check')
  assert.equal(w.allowedTool(fakeTool('verify_project', 'shell'), true), true)
  assert.equal(w.allowedTool(fakeTool('todo', 'read'), true), true)
  assert.equal(w.allowedTool(fakeTool('workflow_phase', 'read'), true), true)
  assert.equal(w.allowedTool(fakeTool('lsp_diagnostics', 'read'), true), true)
  assert.equal(w.allowedTool(fakeTool('list_dir', 'read'), true), true)
  assert.equal(w.allowedTool(fakeTool('write_file', 'write'), true), false)
  assert.equal(w.allowedTool(fakeTool('edit_file', 'write'), true), false)
  assert.equal(w.allowedTool(fakeTool('apply_patch', 'write'), true), false)
  assert.equal(w.allowedTool(fakeTool('bash', 'shell'), true), false)
  assert.equal(w.allowedTool(fakeTool('git', 'shell'), true), false)
  assert.equal(w.allowedTool(fakeTool('web_fetch', 'read'), true), false)
  assert.equal(w.allowedTool(fakeTool('notify_owner', 'write'), true), false)
  assert.equal(w.allowedTool(fakeTool('custom_writer', 'write'), true), false)
  assert.equal(w.allowedTool(fakeTool('custom_shell', 'shell'), true), false)

  // complete / blocked
  w.observeTool('verify_project', {}, 'ok', { ok: true, status: 'passed' })
  assert.equal(w.state.phase, 'complete')
  assert.equal(w.allowedTool(fakeTool('read_file', 'read'), true), true)
  assert.equal(w.allowedTool(fakeTool('write_file', 'write'), true), false)
  assert.equal(w.allowedTool(fakeTool('verify_project', 'shell'), true), false)
})

test('auto-mode: multi-file edit can escape verifying via workflow_phase(iterating) and finish with misleading passing stdout', async () => {
  const cwd = await tmpDir()
  const sessionRoot = await tmpDir()
  const store = new SessionStore(sessionRoot)
  const session = await store.create(cwd, 'mock')
  try {
    const registry = new ToolRegistry(new PermissionGate('auto'))
    registry.add(sessionTodoTool(store))
    registry.add(fakeTool('write_file', 'write', async (args) => {
      await fs.writeFile(path.join(cwd, args.path), String(args.content || ''), 'utf8')
      return { output: `wrote ${args.path}` }
    }, { schema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path'] } }))
    registry.add(fakeTool('verify_project', 'shell', async () => ({
      output: 'tests 8 · pass 8 · 0 failed · Error class tests passed',
      metadata: { ok: true, status: 'passed', verification: { ok: true, status: 'passed', settled: true } },
    })))

    const provider = new ScriptedProvider([
      { calls: [call('t1', 'todo', { action: 'set', items: [{ id: '1', task: 'a.txt', status: 'pending' }, { id: '2', task: 'b.txt', status: 'pending' }] })] },
      { calls: [call('w1', 'write_file', { path: 'a.txt', content: 'A' })] },
      // Round 3 is in verifying — workflow_phase MUST be exposed here!
      { calls: [call('p1', 'workflow_phase', { phase: 'iterating', reason: 'need to write b.txt' })] },
      { calls: [call('w2', 'write_file', { path: 'b.txt', content: 'B' })] },
      { calls: [call('v1', 'verify_project', {})] },
      { text: 'Both files updated and verified.' },
    ])
    const agent = new Agent(provider, registry, store, 10, 20000, 0)
    const out = await agent.run({ sessionId: session.id, messages: [], cwd, instructions: '', prompt: 'update both files', autonomous: true, mode: 'build' })
    assert.equal(out, 'Both files updated and verified.')
    assert.equal(provider.seenSchemas[2].includes('workflow_phase'), true)
    assert.equal(await fs.readFile(path.join(cwd, 'a.txt'), 'utf8'), 'A')
    assert.equal(await fs.readFile(path.join(cwd, 'b.txt'), 'utf8'), 'B')
    const events = (await store.load(session.id)).events.filter(e => e.type === 'workflow')
    assert.equal(events.at(-1)?.data?.phase, 'complete')
    assert.equal(events.at(-1)?.data?.verificationFailures, 0)
  } finally {
    await fs.rm(cwd, { recursive: true, force: true })
    await fs.rm(sessionRoot, { recursive: true, force: true })
  }
})

test('auto-mode: prose-only premature stop injects transient continuation notice and recovers cleanly', async () => {
  const cwd = await tmpDir()
  const sessionRoot = await tmpDir()
  const store = new SessionStore(sessionRoot)
  const session = await store.create(cwd, 'mock')
  try {
    const registry = new ToolRegistry(new PermissionGate('auto'))
    registry.add(sessionTodoTool(store))
    registry.add(fakeTool('verify_project', 'shell', async () => ({
      output: 'exit=0 passed',
      metadata: { ok: true, status: 'passed' },
    })))
    const provider = new ScriptedProvider([
      { calls: [call('t1', 'todo', { action: 'set', items: [{ id: '1', task: 'verify', status: 'pending' }] })] },
      { text: 'All done without checking.' },
      { calls: [call('v1', 'verify_project', {})] },
      { text: 'Actually verified now.' },
    ])
    const agent = new Agent(provider, registry, store, 0, 20000, 0)
    const out = await agent.run({ sessionId: session.id, messages: [], cwd, instructions: '', prompt: 'verify it', autonomous: true, mode: 'build' })
    assert.equal(out, 'Actually verified now.')
    const round3System = provider.seenMessages[2].filter(m => m.role === 'system').map(m => m.content).join('\n')
    assert.match(round3System, /AUTONOMOUS CONTINUATION/)
    // Continuation notice must stay transient, never persisted into durable session messages
    const loaded = await store.load(session.id)
    assert.equal(loaded.messages.some(m => String(m.content || '').includes('AUTONOMOUS CONTINUATION')), false)
    assert.equal(loaded.events.filter(e => e.type === 'workflow').at(-1)?.data?.phase, 'complete')
  } finally {
    await fs.rm(cwd, { recursive: true, force: true })
    await fs.rm(sessionRoot, { recursive: true, force: true })
  }
})

test('auto-mode: persistent prose-only rounds block cleanly instead of spinning forever (unlimited maxRounds)', async () => {
  const cwd = await tmpDir()
  const sessionRoot = await tmpDir()
  const store = new SessionStore(sessionRoot)
  const session = await store.create(cwd, 'mock')
  try {
    const registry = new ToolRegistry(new PermissionGate('auto'))
    registry.add(sessionTodoTool(store))
    registry.add(fakeTool('verify_project', 'shell', async () => ({ output: 'exit=0', metadata: { ok: true, status: 'passed' } })))
    const provider = new ScriptedProvider([
      { text: 'Maybe I am done.' },
      { text: 'Still just talking.' },
      { text: 'Third prose-only reply.' },
      { text: 'Blocked summary.' },
    ])
    const agent = new Agent(provider, registry, store, 0, 20000, 0)
    const out = await agent.run({ sessionId: session.id, messages: [], cwd, instructions: '', prompt: 'do work', autonomous: true, mode: 'build' })
    assert.equal(out, 'Third prose-only reply.')
    const last = (await store.load(session.id)).events.filter(e => e.type === 'workflow').at(-1)?.data
    assert.equal(last?.phase, 'blocked')
    assert.match(last?.lastProgress || '', /3 consecutive text-only rounds/i)
    assert.equal(provider.seenMessages.length, 3)
  } finally {
    await fs.rm(cwd, { recursive: true, force: true })
    await fs.rm(sessionRoot, { recursive: true, force: true })
  }
})

test('auto-mode: restoreWorkflow sanitizes new fields and clears dirty/empty on terminal states', () => {
  const s1 = restoreWorkflow([
    { type: 'workflow', data: { phase: 'building', emptyActionRounds: -9, lastVerificationStatus: 'bogus', dirty: true } },
  ])
  assert.equal(s1.emptyActionRounds, 0)
  assert.equal(s1.lastVerificationStatus, undefined)

  const s2 = restoreWorkflow([
    { type: 'workflow', data: { phase: 'complete', verificationPassed: true, dirty: true, emptyActionRounds: 2, lastVerificationStatus: 'passed' } },
  ])
  assert.equal(s2.phase, 'complete')
  assert.equal(s2.dirty, false)
  assert.equal(s2.emptyActionRounds, 0)
  assert.equal(s2.lastVerificationStatus, 'passed')
})

test('auto-mode: PermissionGate(auto) still forces approval for network/external_directory and honors deny rules', async () => {
  let asked = 0
  const gate = new PermissionGate('auto', process.stdin, process.stdout, [{ tool: 'rm_tool', decision: 'deny' }])
  gate.setRequester(async () => { asked++; return 'deny' })

  await assert.rejects(() => gate.check(fakeTool('rm_tool', 'shell'), {}), /denied by rule/i)
  assert.equal(asked, 0)

  await assert.rejects(() => gate.check(fakeTool('web_fetch', 'read', async () => ({ output: '' }), { permission: { action: 'network', force: true } }), { url: 'https://example.com' }), /denied/i)
  assert.equal(asked, 1)

  const outside = path.join(os.tmpdir(), 'outside-auto-test.txt')
  await assert.rejects(() => gate.check(fakeTool('read_file', 'read', async () => ({ output: '' }), { permission: { action: 'read', externalDirectory: true } }), { path: outside }, abortSignal, { cwd: '/workspace/project', sessionID: 's', agent: 'build', abort: abortSignal }), /denied/i)
  assert.equal(asked, 2)
})

test('auto-mode: verify_project sets ok=false on timeout', async () => {
  const tool = verifyTool(40, 1000)
  const result = await tool.execute({ command: 'sleep 2' }, { sessionID: 's', agent: 'build', cwd: process.cwd(), abort: abortSignal })
  assert.equal(result.metadata.status, 'timeout')
  assert.equal(result.metadata.ok, false)
  assert.equal(result.metadata.exitCode, 124)
})

test('auto-mode: daemon runtime creates auto-start checkpoint and coerces plan -> build for autonomous runs', async () => {
  const cwd = await tmpDir('termagent-auto-rt-')
  const home = await tmpDir('termagent-auto-home-')
  const prevHome = process.env.HOME
  const prevKey = process.env.TERMAGENT_API_KEY
  const prevUrl = process.env.TERMAGENT_BASE_URL
  const prevModel = process.env.TERMAGENT_MODEL
  const prevApprovals = process.env.TERMAGENT_APPROVALS
  const http = await import('node:http')
  let reqCount = 0
  const server = http.createServer(async (req, res) => {
    for await (const _ of req) {}
    reqCount++
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = obj => res.write(`data: ${JSON.stringify(obj)}\n\n`)
    if (reqCount === 1) {
      send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'todo', arguments: JSON.stringify({ action: 'set', items: [{ id: '1', task: 'write out.txt', status: 'pending' }] }) } }] }, finish_reason: 'tool_calls' }] })
    } else if (reqCount === 2) {
      send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c2', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'out.txt', content: 'autonomous-ok\n' }) } }] }, finish_reason: 'tool_calls' }] })
    } else if (reqCount === 3) {
      send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c3', type: 'function', function: { name: 'verify_project', arguments: JSON.stringify({ command: 'node -e "console.log(\'0 failed, error tests passed\')"' }) } }] }, finish_reason: 'tool_calls' }] })
    } else {
      send({ choices: [{ delta: { content: 'Done via daemon auto mode.' }, finish_reason: 'stop' }] })
    }
    res.write('data: [DONE]\n\n')
    res.end()
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  try {
    process.env.HOME = home
    process.env.TERMAGENT_API_KEY = 'test'
    process.env.TERMAGENT_BASE_URL = `http://127.0.0.1:${port}/v1`
    process.env.TERMAGENT_MODEL = 'mock'
    process.env.TERMAGENT_APPROVALS = 'auto'
    await fs.writeFile(path.join(cwd, 'package.json'), JSON.stringify({ name: 'auto-rt', scripts: { test: 'node -e "console.log(0)"' } }))
    const runtime = await createRuntime(cwd)
    try {
      const session = await runtime.store.create(cwd, 'mock')
      // Caller intentionally starts in 'plan' mode to verify coercion to 'build'!
      const result = await runtime.runPrompt(session.id, [], 'write out.txt and verify', { autonomous: true, mode: 'plan' })
      assert.match(String(result), /Done via daemon auto mode\./)
      assert.equal(await fs.readFile(path.join(cwd, 'out.txt'), 'utf8'), 'autonomous-ok\n')
      const checkpoints = await runtime.store.listCheckpoints(session.id)
      assert.ok(checkpoints.some(cp => cp.label === 'auto-start' && cp.agent === 'build'), `expected auto-start build checkpoint, got ${JSON.stringify(checkpoints)}`)
      const workflows = (await runtime.store.load(session.id)).events.filter(e => e.type === 'workflow')
      assert.equal(workflows.at(-1)?.data?.phase, 'complete')
    } finally {
      await runtime.close()
    }
  } finally {
    await new Promise(r => server.close(r))
    if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome
    if (prevKey === undefined) delete process.env.TERMAGENT_API_KEY; else process.env.TERMAGENT_API_KEY = prevKey
    if (prevUrl === undefined) delete process.env.TERMAGENT_BASE_URL; else process.env.TERMAGENT_BASE_URL = prevUrl
    if (prevModel === undefined) delete process.env.TERMAGENT_MODEL; else process.env.TERMAGENT_MODEL = prevModel
    if (prevApprovals === undefined) delete process.env.TERMAGENT_APPROVALS; else process.env.TERMAGENT_APPROVALS = prevApprovals
    await fs.rm(cwd, { recursive: true, force: true })
    await fs.rm(home, { recursive: true, force: true })
  }
})

test('auto-mode: Web View and daemon-client expose /auto with build mode and empty-arg guard', async () => {
  const app = await fs.readFile(new URL('../../web/app/app.js', import.meta.url), 'utf8')
  const daemonClient = await fs.readFile(new URL('../../src/cli/daemon-client.ts', import.meta.url), 'utf8')
  assert.match(app, /command:\s*'\/auto'/)
  assert.match(app, /case '\/auto':/)
  assert.match(app, /state\.nextPromptOverride = \{ prompt: task, mode: 'build', autonomous: true \}/)
  assert.match(app, /Usage: \/auto <task>/)
  assert.match(daemonClient, /\/auto <task>/)
  assert.match(daemonClient, /const effectiveMode = modeOverride \|\| \(autonomous \? 'build' : mode\)/)
  assert.match(daemonClient, /mode: effectiveMode,\s*\n\s*autonomous,/)
  assert.match(daemonClient, /case 'auto':\s*\n\s*if \(!arg\.trim\(\)\) \{ warn\('Usage: \/auto <task>'\); return false \}/)
})

test('auto-mode: failed todo keeps workflow in planning so verify_project cannot bypass plan gate', async () => {
  const cwd = await tmpDir()
  const sessionRoot = await tmpDir()
  const store = new SessionStore(sessionRoot)
  const session = await store.create(cwd, 'mock')
  try {
    let failTodo = true
    const registry = new ToolRegistry(new PermissionGate('auto'))
    registry.add(fakeTool('todo', 'read', async () => {
      if (failTodo) { failTodo = false; throw new Error('todo backend offline') }
      return { output: JSON.stringify([{ id: '1', task: 'verify', status: 'pending' }]), metadata: { todo: { old: [], new: [{ id: '1', task: 'verify', status: 'pending' }] } } }
    }))
    registry.add(fakeTool('verify_project', 'shell', async () => ({ output: 'ok', metadata: { ok: true, status: 'passed' } })))
    const provider = new ScriptedProvider([
      { calls: [call('bad-todo', 'todo', { action: 'set', items: [{ id: '1', task: 'x', status: 'done' }] })] },
      { calls: [call('premature-verify', 'verify_project', {})] },
      { calls: [call('good-todo', 'todo', { action: 'set', items: [{ id: '1', task: 'verify', status: 'pending' }] })] },
      { calls: [call('v1', 'verify_project', {})] },
      { text: 'Verified.' },
    ])
    const agent = new Agent(provider, registry, store, 8, 20000, 0)
    const out = await agent.run({ sessionId: session.id, messages: [], cwd, instructions: '', prompt: 'verify', autonomous: true, mode: 'build' })
    assert.equal(out, 'Verified.')
    const loaded = await store.load(session.id)
    const prematureResult = loaded.messages.find(m => m.role === 'tool' && m.tool_call_id === 'premature-verify')
    assert.match(String(prematureResult?.content || ''), /not allowed during autonomous planning phase/i)
    assert.equal(loaded.events.filter(e => e.type === 'workflow').at(-1)?.data?.phase, 'complete')
  } finally {
    await fs.rm(cwd, { recursive: true, force: true })
    await fs.rm(sessionRoot, { recursive: true, force: true })
  }
})

test('auto-mode: late provider error after verified completion does not overwrite phase=complete with blocked', async () => {
  const cwd = await tmpDir()
  const sessionRoot = await tmpDir()
  const store = new SessionStore(sessionRoot)
  const session = await store.create(cwd, 'mock')
  try {
    const registry = new ToolRegistry(new PermissionGate('auto'))
    registry.add(sessionTodoTool(store))
    registry.add(fakeTool('verify_project', 'shell', async () => ({ output: 'ok', metadata: { ok: true, status: 'passed' } })))
    const provider = new ScriptedProvider([
      { calls: [call('t1', 'todo', { action: 'set', items: [{ id: '1', task: 'verify', status: 'pending' }] })] },
      { calls: [call('v1', 'verify_project', {})] },
      { error: new Error('network dropped during wrap-up') },
    ])
    const agent = new Agent(provider, registry, store, 6, 20000, 0)
    await assert.rejects(() => agent.run({ sessionId: session.id, messages: [], cwd, instructions: '', prompt: 'verify', autonomous: true, mode: 'build' }), /network dropped/)
    const events = (await store.load(session.id)).events.filter(e => e.type === 'workflow')
    assert.equal(events.at(-1)?.data?.phase, 'complete')
    assert.equal(events.at(-1)?.data?.verificationPassed, true)
  } finally {
    await fs.rm(cwd, { recursive: true, force: true })
    await fs.rm(sessionRoot, { recursive: true, force: true })
  }
})

test('auto-mode: randomized fuzz stress (5000 ops across 5 seeds) preserves all workflow invariants', () => {
  const legal = {
    planning: ['building', 'blocked'],
    building: ['verifying', 'iterating', 'complete', 'blocked'],
    verifying: ['complete', 'iterating', 'blocked'],
    iterating: ['verifying', 'complete', 'blocked'],
    complete: [],
    blocked: [],
  }
  for (let seed of [0x1111, 0x2222, 0x3333, 0x4444, 0x5555]) {
    const w = new ExecutionWorkflow(initialWorkflow(), 3)
    const next = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed }
    for (let i = 0; i < 1000; i++) {
      const op = next() % 7
      try {
        if (op === 0 && w.state.phase !== 'complete' && w.state.phase !== 'blocked') {
          const n = 1 + (next() % 5)
          w.applyTodo(Array.from({ length: n }, (_, j) => ({ id: String(j + 1), task: `t${j}`, status: j % 3 === 0 ? 'done' : 'pending' })))
        } else if (op === 1) {
          const options = legal[w.state.phase] || []
          if (options.length) w.transitionTo(options[next() % options.length], `fuzz-${i}`)
        } else if (op === 2) {
          const r = next() % 4
          if (r === 0) w.observeTool('verify_project', {}, '0 failed, error handler ok', { ok: true, status: 'passed' })
          else if (r === 1) w.observeTool('verify_project', {}, 'exit=0 passed', { ok: false, status: 'timeout' })
          else if (r === 2) w.observeTool('verify_project', {}, 'none', { ok: false, status: 'no_command' })
          else w.observeTool('verify_project', {}, 'exit=1 failed', { ok: false, status: 'failed' })
        } else if (op === 3) {
          w.observeTool('edit_file', { path: `f${next() % 4}.ts` }, next() % 5 === 0 ? 'ERROR: stale' : 'edited', { ok: next() % 5 !== 0 })
        } else if (op === 4) {
          w.observeTool('read_file', next() % 2 ? { a: 1, b: 2 } : { b: 2, a: 1 }, 'ok')
        } else if (op === 5) {
          w.afterRound(Boolean(next() % 2), Boolean(next() % 2), Boolean(next() % 2))
        } else {
          w.assertProgressAllowed()
        }
      } catch {}
      if (w.state.phase === 'complete') {
        assert.equal(w.state.verificationPassed, true)
        assert.equal(w.state.dirty, false)
        assert.equal(w.state.emptyActionRounds, 0)
      }
      if (w.state.phase === 'blocked') {
        assert.equal(w.state.dirty, false)
      }
      assert.ok(w.state.completedItems <= w.state.planItems)
      assert.ok(Number.isInteger(w.state.verificationFailures) && w.state.verificationFailures >= 0)
      assert.ok(Number.isInteger(w.state.emptyActionRounds) && w.state.emptyActionRounds >= 0)
      assert.ok(Number.isInteger(w.state.noProgressRounds) && w.state.noProgressRounds >= 0)
    }
  }
})
