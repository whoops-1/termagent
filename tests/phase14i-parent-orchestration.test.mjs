import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const temp = () => fs.mkdtemp(path.join(os.tmpdir(), 'termagent-14i-orchestration-'))
const provider = () => ({
  id: 'mock-provider',
  model: 'mock-model',
  config: { provider: 'openai-compatible', model: 'mock-model', baseUrl: 'http://127.0.0.1' },
  async *stream() { yield { type: 'done', finishReason: 'stop' } },
})

test('14I parallel orchestration reconciles every child outcome without injecting full output', async () => {
  const root = await temp()
  try {
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const { parallelAgentTool } = await import('../dist/tools/parallel.js')
    class Manager extends TaskManager {
      async spawnWorker(id) {
        const task = await this.get(id)
        const outcome = task.prompt
        if (outcome === 'complete') setTimeout(() => this.finish(id, { status: 'exited', result: 'R'.repeat(2500), output: 'large private log', childSessionId: 'child-complete' }), 15)
        if (outcome === 'fail') setTimeout(() => this.finish(id, { status: 'failed', error: 'deterministic failure' }), 20)
        if (outcome === 'cancel') setTimeout(() => this.finish(id, { status: 'cancelled', termination: 'cancelled' }), 25)
        return 123
      }
    }
    const manager = new Manager(path.join(root, 'tasks'), false, path.join(root, 'sessions'))
    const tool = parallelAgentTool(manager, provider(), provider().config)
    const result = await tool.execute({
      tasks: [
        { prompt: 'complete', paths: ['src/complete'] },
        { prompt: 'fail', paths: ['src/fail'] },
        { prompt: 'cancel', paths: ['src/cancel'] },
        { prompt: 'slow', paths: ['src/slow'] },
      ],
      wait_for_completion: true,
      timeout_ms: 80,
    }, { sessionID: 'parent-session', cwd: root, abort: new AbortController().signal })
    const payload = JSON.parse(result.output)
    assert.equal(payload.tasks.length, 4)
    assert.deepEqual(payload.counts, { completed: 1, failed: 1, cancelled: 1, timed_out: 1 })
    assert.equal(payload.summary, 'Parallel task wait timed out; unfinished tasks remain active')
    const complete = payload.tasks.find(task => task.status === 'completed')
    assert.equal(complete.result.length, 2000)
    assert.equal(complete.resultTruncated, true)
    assert.equal(complete.childSessionId, 'child-complete')
    assert.equal(JSON.stringify(payload).includes('large private log'), false)
    const timedOut = payload.tasks.find(task => task.status === 'timed_out')
    assert.equal(timedOut.timedOut, true)
    assert.equal((await manager.get(timedOut.taskId)).status, 'queued', 'timeout must not cancel the worker')
    assert.deepEqual(result.metadata.taskIds, payload.tasks.map(task => task.taskId))
    assert.equal(result.metadata.status, 'partially_reconciled')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I parallel orchestration preserves non-blocking default and validates wait bounds', async () => {
  const root = await temp()
  try {
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const { parallelAgentTool } = await import('../dist/tools/parallel.js')
    class Manager extends TaskManager { async spawnWorker() { return 123 } }
    const manager = new Manager(path.join(root, 'tasks'), false, path.join(root, 'sessions'))
    const tool = parallelAgentTool(manager, provider(), provider().config)
    const base = { tasks: [{ prompt: 'one', paths: ['a'] }, { prompt: 'two', paths: ['b'] }] }
    const result = await tool.execute(base, { sessionID: 'parent-session', cwd: root, abort: new AbortController().signal })
    assert.match(result.output, /Started 2 bounded parallel agents/)
    assert.equal(result.metadata.status, 'running')
    await assert.rejects(
      tool.execute({ ...base, wait_for_completion: true, timeout_ms: 120001 }, { sessionID: 'other-session', cwd: root, abort: new AbortController().signal }),
      /timeout_ms must be between 0 and 120000/,
    )
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I task_status reconciles direct children for the current turn and durably records the observation', async () => {
  const root = await temp()
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const { taskStatusTool } = await import('../dist/tools/background.js')
    const sessions = new SessionStore(path.join(root, 'sessions'))
    const parent = await sessions.create(root, 'mock')
    const manager = new TaskManager(path.join(root, 'tasks'), false, sessions.root)
    const childConfig = { background: true, parentTurnId: 'turn-current' }
    const completed = await manager.createAgent('completed child', root, provider().config, ['src/completed'], parent.id, childConfig)
    await manager.finish(completed.id, { status: 'exited', result: 'bounded child result' })
    const running = await manager.createAgent('running child', root, provider().config, ['src/running'], parent.id, childConfig)
    const shell = await manager.createShell('sleep 10', root, parent.id, ['tmp/shell'], { background: true, parentTurnId: 'turn-current' })
    const earlier = await manager.createAgent('earlier turn child', root, provider().config, ['src/earlier'], parent.id, { background: true, parentTurnId: 'turn-previous' })
    const unrelatedParent = await sessions.create(root, 'mock')
    await manager.createAgent('other parent child', root, provider().config, ['src/other'], unrelatedParent.id, childConfig)
    await manager.createShell('printf foreground', root, parent.id, ['tmp/foreground'], { background: false, parentTurnId: 'turn-current' })

    const tool = taskStatusTool(manager)
    const result = await tool.execute(
      { all_children: true, block: true, timeout: 20 },
      { sessionID: parent.id, cwd: root, abort: new AbortController().signal, turnId: 'turn-current' },
    )
    const payload = JSON.parse(result.output)
    assert.equal(payload.tasks.length, 3, 'current-turn agents plus persistent background shell are selected')
    assert.deepEqual(payload.counts, { completed: 1, timed_out: 2 })
    assert.equal(payload.tasks.some(item => item.taskId === earlier.id), false, 'earlier turns are excluded by default')
    assert.equal(payload.tasks.some(item => item.taskId === running.id && item.workerStatus === 'queued'), true)
    assert.equal(payload.tasks.some(item => item.taskId === shell.id && item.workerStatus === 'queued'), true)
    assert.deepEqual(result.metadata.taskIds.sort(), [completed.id, running.id, shell.id].sort())
    assert.equal(result.metadata.status, 'partially_reconciled')
    assert.equal((await manager.get(running.id)).status, 'queued', 'wait timeout must not cancel a child')

    const loaded = await sessions.load(parent.id)
    const reconciliation = loaded.events.find(event => event.type === 'task.reconciliation')
    assert.ok(reconciliation, 'parent reconciliation must be durable in the parent session')
    assert.deepEqual(reconciliation.data.taskIds.sort(), [completed.id, running.id, shell.id].sort())
    assert.equal(reconciliation.data.parentTurnId, 'turn-current')

    const previous = await tool.execute(
      { all_children: true, include_previous_turns: true },
      { sessionID: parent.id, cwd: root, abort: new AbortController().signal, turnId: 'turn-next' },
    )
    const previousPayload = JSON.parse(previous.output)
    assert.equal(previousPayload.tasks.some(item => item.taskId === earlier.id), true)
    assert.equal(previousPayload.tasks.some(item => item.taskId === completed.id), true)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I task_status retains single-id lookup and rejects an empty query', async () => {
  const root = await temp()
  try {
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const { taskStatusTool } = await import('../dist/tools/background.js')
    const manager = new TaskManager(path.join(root, 'tasks'), false, path.join(root, 'sessions'))
    const task = await manager.createShell('echo test', root, 'parent-session', ['tmp'], { background: true, parentTurnId: 'turn-1' })
    const tool = taskStatusTool(manager)
    const ctx = { sessionID: 'parent-session', cwd: root, abort: new AbortController().signal, turnId: 'turn-1' }
    const single = await tool.execute({ id: task.id }, ctx)
    assert.equal(JSON.parse(single.output).id, task.id)
    await assert.rejects(tool.execute({}, ctx), /requires an id or all_children=true/)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I nested task reconciliation uses the parent task graph rather than sibling session tasks', async () => {
  const root = await temp()
  try {
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const { taskStatusTool } = await import('../dist/tools/background.js')
    const manager = new TaskManager(path.join(root, 'tasks'), false, path.join(root, 'sessions'))
    const outer = await manager.createAgent('outer delegated task', root, provider().config, ['src/outer'], 'root-session', {
      background: true, parentTurnId: 'root-turn', sessionId: 'nested-session',
    })
    const grandchild = await manager.createAgent('nested child task', root, provider().config, ['src/grandchild'], 'nested-session', {
      background: true, parentTaskId: outer.id, parentTurnId: 'nested-turn',
    })
    await manager.createAgent('root sibling', root, provider().config, ['src/sibling'], 'root-session', {
      background: true, parentTurnId: 'root-turn',
    })
    const result = await taskStatusTool(manager).execute(
      { all_children: true },
      { sessionID: 'nested-session', cwd: root, taskId: outer.id, turnId: 'nested-turn', abort: new AbortController().signal },
    )
    const payload = JSON.parse(result.output)
    assert.deepEqual(payload.tasks.map(item => item.taskId), [grandchild.id])
    assert.equal(payload.scope.parentTaskId, outer.id)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I child launch admission atomically rejects duplicate active work even in coordinated mode', async () => {
  const root = await temp()
  try {
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const manager = new TaskManager(path.join(root, 'tasks'), false, path.join(root, 'sessions'))
    const options = { background: true, coordinated: true, parentTurnId: 'turn-duplicate' }
    const prompt = 'Inspect the task scheduler and report its lock ownership rules.'
    const results = await Promise.allSettled([
      manager.createAgent(prompt, root, provider().config, ['src/tasks'], 'parent-session', options),
      manager.createAgent(`  ${prompt.toUpperCase()}  `, root, provider().config, ['src/tasks'], 'parent-session', options),
    ])
    const created = results.filter(item => item.status === 'fulfilled')
    const rejected = results.filter(item => item.status === 'rejected')
    assert.equal(created.length, 1, 'only one equivalent task may be admitted')
    assert.equal(rejected.length, 1)
    const existingId = created[0].value.id
    assert.match(String(rejected[0].reason), new RegExp(existingId))
    assert.match(String(rejected[0].reason), /Duplicate child-agent launch rejected/)
    assert.equal((await manager.list()).length, 1)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I retry of an equivalent terminal child requires a new changed-cause explanation', async () => {
  const root = await temp()
  try {
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const manager = new TaskManager(path.join(root, 'tasks'), false, path.join(root, 'sessions'))
    const options = { background: true, coordinated: true, parentTurnId: 'turn-retry' }
    const prompt = 'Run the focused parser regression tests and summarize failures.'
    const first = await manager.createAgent(prompt, root, provider().config, ['tests/parser'], 'parent-session', options)
    await manager.finish(first.id, { status: 'failed', error: 'mock process exited before tests started' })

    await assert.rejects(
      manager.createAgent(prompt, root, provider().config, ['tests/parser'], 'parent-session', options),
      new RegExp(`already reached failed.*${first.id}`),
    )

    const retryReason = 'The previous worker exited before the test process started; retry after correcting its launch environment.'
    const retry = await manager.createAgent(prompt, root, provider().config, ['tests/parser'], 'parent-session', { ...options, retryReason })
    assert.notEqual(retry.id, first.id)
    assert.equal(retry.launchFingerprint, first.launchFingerprint)
    assert.equal(retry.launchRetryReason, retryReason)
    assert.match(retry.prompt, /Retry cause \(must be addressed explicitly\)/)

    await manager.finish(retry.id, { status: 'failed', error: 'same fixture failure' })
    await assert.rejects(
      manager.createAgent(prompt, root, provider().config, ['tests/parser'], 'parent-session', { ...options, retryReason: `${retryReason}...` }),
      /already used the same retry_reason/,
    )

    const changedCause = 'The retry uses a corrected Node runtime path and a clean test output directory.'
    const secondRetry = await manager.createAgent(prompt, root, provider().config, ['tests/parser'], 'parent-session', { ...options, retryReason: changedCause })
    assert.notEqual(secondRetry.id, retry.id)
    assert.equal(secondRetry.launchFingerprint, first.launchFingerprint)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I duplicate launch fingerprints survive TaskManager restart and remain scoped by turn and workspace', async () => {
  const root = await temp()
  try {
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const taskRoot = path.join(root, 'tasks')
    const sessionRoot = path.join(root, 'sessions')
    const firstManager = new TaskManager(taskRoot, false, sessionRoot)
    const options = { background: true, coordinated: true, parentTurnId: 'turn-persisted' }
    const first = await firstManager.createAgent('Review task lifecycle handling.', root, provider().config, ['src/tasks'], 'parent-session', options)
    const { projectTask, projectTaskEvent } = await import('../dist/tasks/subagents.js')
    const publicTask = projectTask(first)
    for (const key of ['launchFingerprint', 'launchRetryReason', 'launchRetryReasonFingerprint']) {
      assert.equal(key in publicTask, false, `${key} must remain internal to TaskManager`)
    }
    const createdEvent = (await firstManager.history(first.id)).find(event => event.type === 'agent.created')
    const publicEvent = projectTaskEvent(createdEvent)
    assert.equal(JSON.stringify(publicEvent).includes(first.launchFingerprint), false)

    const restartedManager = new TaskManager(taskRoot, false, sessionRoot)
    await assert.rejects(
      restartedManager.createAgent('review task lifecycle handling', root, provider().config, ['src/tasks'], 'parent-session', options),
      new RegExp(first.id),
    )

    const differentTurn = await restartedManager.createAgent('Review task lifecycle handling.', root, provider().config, ['src/tasks'], 'parent-session', { ...options, parentTurnId: 'turn-next' })
    const differentScope = await restartedManager.createAgent('Review task lifecycle handling.', root, provider().config, ['docs'], 'parent-session', options)
    assert.notEqual(differentTurn.id, first.id)
    assert.notEqual(differentScope.id, first.id)
    assert.equal((await restartedManager.list()).length, 3)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I parallel launch rolls back earlier workers when a later child is rejected as a duplicate', async () => {
  const root = await temp()
  try {
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const { parallelAgentTool } = await import('../dist/tools/parallel.js')
    class Manager extends TaskManager {
      spawned = []
      async spawnWorker(id) { this.spawned.push(id); return 987654 }
    }
    const manager = new Manager(path.join(root, 'tasks'), false, path.join(root, 'sessions'))
    const config = provider().config
    const options = { background: true, coordinated: true, parentTurnId: 'turn-batch' }
    const previous = await manager.createAgent('Inspect the legacy parser implementation.', root, config, ['src/existing'], 'parent-session', options)
    await manager.finish(previous.id, { status: 'exited', result: 'Previous inspection completed.' })

    const tool = parallelAgentTool(manager, provider(), config)
    await assert.rejects(
      tool.execute({ tasks: [
        { prompt: 'Inspect the new parser implementation.', paths: ['src/new'] },
        { prompt: 'inspect the legacy parser implementation', paths: ['src/existing'] },
      ] }, { sessionID: 'parent-session', cwd: root, turnId: 'turn-batch', abort: new AbortController().signal }),
      /equivalent task/,
    )

    assert.equal(manager.spawned.length, 1)
    const started = await manager.get(manager.spawned[0])
    assert.equal(started.status, 'cancelled', 'a child started earlier in the failed batch must not remain orphaned')
    assert.equal((await manager.get(previous.id)).status, 'exited')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I background_agent forwards retry_reason through the shared launch admission path', async () => {
  const root = await temp()
  try {
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const { backgroundAgentTool } = await import('../dist/tools/background.js')
    class Manager extends TaskManager {
      async spawnWorker() { return 987655 }
    }
    const manager = new Manager(path.join(root, 'tasks'), false, path.join(root, 'sessions'))
    const tool = backgroundAgentTool(manager, provider(), provider().config)
    const context = { sessionID: 'parent-session', cwd: root, turnId: 'turn-background', abort: new AbortController().signal }
    const args = { prompt: 'Inspect the workspace task lifecycle.', scope_paths: ['src/tasks'] }
    const first = await tool.execute(args, context)
    const firstId = first.metadata.taskId
    assert.ok(firstId)
    await assert.rejects(tool.execute(args, context), /equivalent task .* is queued/)
    await manager.finish(firstId, { status: 'failed', error: 'The fixture forces a deterministic terminal failure.' })
    await assert.rejects(tool.execute(args, context), /already reached failed/)

    const retryReason = 'The retry uses the corrected worker startup path and a fresh output directory.'
    const retried = await tool.execute({ ...args, retry_reason: retryReason }, context)
    const retryTask = await manager.get(retried.metadata.taskId)
    assert.notEqual(retryTask.id, firstId)
    assert.match(retryTask.prompt, /Retry cause \(must be addressed explicitly\):/)
    assert.equal(retryTask.launchRetryReason, retryReason)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
