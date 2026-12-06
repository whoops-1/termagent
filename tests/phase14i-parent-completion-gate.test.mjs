import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const temp = () => fs.mkdtemp(path.join(os.tmpdir(), 'termagent-14i-completion-gate-'))

function provider(onStream) {
  return {
    id: 'mock-provider',
    model: 'mock-model',
    config: { provider: 'openai-compatible', model: 'mock-model', baseUrl: 'http://127.0.0.1' },
    async *stream(messages, schemas) {
      yield * onStream(messages, schemas)
    },
  }
}

function finalText(value) {
  return async function * () {
    yield { type: 'text', delta: value }
    yield { type: 'done', finishReason: 'stop' }
  }
}

test('14I hard completion gate withholds premature final text while child agent remains active', async () => {
  const root = await temp()
  const previousWait = process.env.TERMAGENT_PARENT_CHILD_WAIT_MS
  process.env.TERMAGENT_PARENT_CHILD_WAIT_MS = '5'
  try {
    const { Agent } = await import('../dist/agent/agent.js')
    const { SessionStore } = await import('../dist/session/store.js')
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const { ToolRegistry } = await import('../dist/tools/registry.js')
    const { PermissionGate } = await import('../dist/tools/permissions.js')
    const sessions = new SessionStore(path.join(root, 'sessions'))
    const parent = await sessions.create(root, 'mock-model')
    const child = { id: 'child-active-01', kind: 'agent', status: 'running', started: Date.now(), cwd: root, output: '', parentSessionId: parent.id }
    class Manager extends TaskManager {
      async childTasks() { return [{ ...child }] }
      async wait() { return { ...child } }
    }
    const manager = new Manager(path.join(root, 'tasks'), false, sessions.root)
    const p = provider(finalText('Everything is complete.'))
    const agent = new Agent(p, new ToolRegistry(new PermissionGate('auto')), sessions, 1, 0, 1, undefined, [], {}, undefined, {}, undefined, manager)
    let streamed = ''
    const result = await agent.run({ sessionId: parent.id, messages: [], cwd: root, instructions: 'test', prompt: 'delegate work', onText: chunk => { streamed += chunk } })
    assert.match(result, /not complete because delegated agent work is still running/)
    assert.match(result, /child-active-01/)
    assert.doesNotMatch(streamed, /Everything is complete/)
    assert.match(streamed, /not complete because delegated agent work is still running/)
    const loaded = await sessions.load(parent.id)
    const reconciliation = loaded.events.find(event => event.type === 'task.reconciliation')
    assert.ok(reconciliation)
    assert.equal(reconciliation.data.status, 'partially_reconciled')
    assert.deepEqual(reconciliation.data.taskIds, ['child-active-01'])
  } finally {
    if (previousWait === undefined) delete process.env.TERMAGENT_PARENT_CHILD_WAIT_MS
    else process.env.TERMAGENT_PARENT_CHILD_WAIT_MS = previousWait
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I completion gate repairs a missed terminal notification before streaming the parent final answer', async () => {
  const root = await temp()
  try {
    const { Agent } = await import('../dist/agent/agent.js')
    const { SessionStore } = await import('../dist/session/store.js')
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const { ToolRegistry } = await import('../dist/tools/registry.js')
    const { PermissionGate } = await import('../dist/tools/permissions.js')
    const sessions = new SessionStore(path.join(root, 'sessions'))
    const parent = await sessions.create(root, 'mock-model')
    const manager = new TaskManager(path.join(root, 'tasks'), false, sessions.root)
    const child = await manager.createAgent('delegated work', root, { provider: 'openai-compatible', model: 'mock-model', baseUrl: 'http://127.0.0.1' }, ['child-scope'], parent.id, { background: true, parentTurnId: 'turn-will-be-filtered-by-test-manager' })
    await manager.update(child.id, { status: 'exited', result: 'Child completed the delegated work', ended: Date.now() })
    manager.childTasks = async () => [await manager.get(child.id)]
    let calls = 0
    const p = provider((messages) => {
      calls++
      if (calls === 2) assert.ok(messages.some(message => message.role === 'user' && String(message.content).includes('Child completed the delegated work')))
      return finalText(calls === 1 ? 'The work is complete.' : 'Child result reviewed; the work is complete.')()
    })
    const agent = new Agent(p, new ToolRegistry(new PermissionGate('auto')), sessions, 1, 0, 1, undefined, [], {}, undefined, {}, undefined, manager)
    let streamed = ''
    const result = await agent.run({ sessionId: parent.id, messages: [], cwd: root, instructions: 'test', prompt: 'delegate work', onText: chunk => { streamed += chunk } })
    assert.equal(calls, 2, 'a fresh final response is requested after the child notification enters the turn')
    assert.equal(result, 'Child result reviewed; the work is complete.')
    assert.equal(streamed, 'Child result reviewed; the work is complete.', 'the premature first response is never streamed')
    const loaded = await sessions.load(parent.id)
    assert.ok(loaded.events.some(event => event.type === 'message' && event.data?.taskNotification?.taskId === child.id))
    assert.ok(loaded.events.some(event => event.type === 'task.reconciliation' && event.data?.status === 'reconciled'))
    assert.equal((await manager.get(child.id)).parentNotified, true)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
