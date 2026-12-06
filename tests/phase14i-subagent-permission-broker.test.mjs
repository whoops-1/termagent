import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { SessionStore } from '../dist/session/store.js'
import { PermissionGate } from '../dist/tools/permissions.js'
import { createWorkerPermissionGate } from '../dist/tasks/worker.js'
import { restrictSpecialistTools } from '../dist/agent/specialists.js'
import { createApi } from '../dist/server/api.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function tempRoot() { return await mkdtemp(path.join(os.tmpdir(), 'termagent-phase14i-permission-broker-')) }

function fakeRuntime(store, cwd, tasks = []) {
  return {
    cwd, store, cfg: {}, tasks: { list: async () => tasks },
    getProvider: () => ({ id: 'test', model: 'test-model' }),
    getMode: () => 'build', contextSnapshot: async sessionId => ({ sessionId }),
  }
}

test('14I child coder policy exposes promptable write tools in ask mode but preserves explicit denies', () => {
  const tools = [
    { name: 'read_file', risk: 'read' },
    { name: 'write_file', risk: 'write', permission: { action: 'edit' } },
    { name: 'apply_patch', risk: 'write', permission: { action: 'edit' } },
    { name: 'bash', risk: 'shell', permission: { action: 'shell' } },
    { name: 'parallel_agents', risk: 'shell', permission: { action: 'task' } },
  ]
  const ask = new PermissionGate('ask')
  const policy = ask.deriveChildPolicy(tools)
  const coderTools = restrictSpecialistTools('coder', policy.allowedTools)
  assert.ok(coderTools.includes('write_file'))
  assert.ok(coderTools.includes('apply_patch'))
  assert.ok(coderTools.includes('read_file'))
  assert.ok(!coderTools.includes('bash'), 'coder role does not inherit shell access')
  assert.ok(!coderTools.includes('parallel_agents'), 'children cannot recursively fan out')

  const denied = new PermissionGate('ask', process.stdin, process.stdout, [{ tool: 'write_file', decision: 'deny' }])
  assert.ok(!denied.deriveChildPolicy(tools).allowedTools.includes('write_file'))
  const denyMode = new PermissionGate('deny')
  assert.ok(!denyMode.deriveChildPolicy(tools).allowedTools.includes('write_file'))
})

test('14I detached child permission is durably brokered through the parent session', async () => {
  const root = await tempRoot()
  try {
    const parentStore = new SessionStore(path.join(root, 'sessions'))
    const parent = await parentStore.create(root, 'test-model')
    const child = await parentStore.create(root, 'test-model', { id: parent.id, at: Date.now(), kind: 'subagent' })

    // This store simulates the detached worker process: same files, no shared EventBus.
    const workerStore = new SessionStore(path.join(root, 'sessions'))
    const task = { id: 'task-broker-1', parentSessionId: parent.id, permissionMode: 'ask', permissionRules: [], specialistRole: 'coder' }
    const gate = createWorkerPermissionGate(workerStore, task, child.id)
    const writeFile = { name: 'write_file', risk: 'write', permission: { action: 'edit' } }
    const approval = gate.check(writeFile, { path: 'stories/story1.txt', content: 'story' }, undefined, {
      cwd: root, sessionID: child.id, agent: 'coder', toolCallId: 'call-child-write-1', turnId: 'child-turn-1', abort: new AbortController().signal,
    })

    let request
    const deadline = Date.now() + 3000
    while (Date.now() < deadline) {
      request = (await parentStore.pendingInteractions(parent.id)).find(item => item.kind === 'permission')
      if (request) break
      await sleep(20)
    }
    assert.ok(request, 'parent must receive the child permission request')
    assert.equal(request.sessionId, parent.id)
    assert.equal(request.tool, 'write_file')
    assert.deepEqual(request.resources, ['stories/story1.txt'])
    assert.equal(request.originSessionId, child.id)
    assert.equal(request.taskId, task.id)
    assert.equal(request.specialistRole, 'coder')

    await parentStore.resolvePermission(parent.id, request.requestId, { commandId: 'cmd-parent-approval', clientId: 'web', decision: 'once' })
    await Promise.race([approval, sleep(3000).then(() => { throw new Error('worker did not observe parent approval') })])
    assert.deepEqual(await parentStore.pendingInteractions(parent.id), [])
    const childEvents = (await parentStore.load(child.id)).events
    assert.ok(!childEvents.some(event => event.type === 'permission.asked'), 'permission belongs to the parent interaction surface, not a hidden child transcript')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('14I subagent sessions are addressable but omitted from the top-level session menu', async () => {
  const root = await tempRoot()
  try {
    const store = new SessionStore(path.join(root, 'sessions'))
    const parent = await store.create(root, 'test-model')
    const child = await store.create(root, 'test-model', { id: parent.id, at: Date.now(), kind: 'subagent' })
    const legacyChild = await store.create(root, 'test-model', { id: parent.id, at: Date.now() })
    const api = createApi(fakeRuntime(store, root, [{ kind: 'agent', childSessionId: legacyChild.id }]))
    const visible = await api.listSessions()
    assert.ok(visible.some(item => item.id === parent.id))
    assert.ok(!visible.some(item => item.id === child.id))
    assert.ok(!visible.some(item => item.id === legacyChild.id), 'legacy subagent sessions are hidden through the task-to-session join')
    assert.equal((await store.load(child.id)).meta.kind, 'subagent', 'the internal child session remains fully addressable')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('14I task notifications remain in model history but are removed from transcript-facing API projections', async () => {
  const root = await tempRoot()
  try {
    const store = new SessionStore(path.join(root, 'sessions'))
    const session = await store.create(root, 'test-model')
    await store.append(session.id, { type: 'message', ts: Date.now(), data: {
      message: { role: 'user', content: '<task-notification id="task-1" state="completed">private child result</task-notification>' },
      taskNotification: { taskId: 'task-1', completedAt: Date.now() },
    } })
    // A second ordinary message proves that only the internal notification is hidden.
    await store.appendMessage(session.id, { role: 'user', content: 'Please continue the task.' })

    const loaded = await store.load(session.id)
    assert.ok(loaded.messages.some(message => String(message.content || '').includes('private child result')), 'agent history retains child context')
    assert.deepEqual(store.visibleMessages(loaded).map(message => message.content), ['Please continue the task.'])

    const api = createApi(fakeRuntime(store, root))
    assert.deepEqual((await api.history(session.id)).messages.map(message => message.content), ['Please continue the task.'])
    assert.deepEqual((await api.snapshot(session.id)).state.messages.map(message => message.content), ['Please continue the task.'])
    assert.deepEqual((await api.messages(session.id)).messages.map(message => message.content), ['Please continue the task.'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
