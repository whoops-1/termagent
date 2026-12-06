import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const here = path.dirname(fileURLToPath(import.meta.url))
const workerPath = path.join(here, 'fixtures', 'phase14i-notification-worker.mjs')
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'termagent-14i-races-'))
const providerConfig = baseUrl => ({ provider: 'openai-compatible', model: 'mock-model', baseUrl })

function runWorker(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [workerPath, ...args], {
      cwd: path.resolve(here, '..'),
      env: { ...process.env, NODE_TEST_CONTEXT: undefined, NODE_TEST_WORKER_ID: undefined },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.once('error', reject)
    child.once('close', code => {
      if (code !== 0) return reject(new Error(`Notification worker exited ${code}: ${stderr}`))
      try { resolve(JSON.parse(stdout)) } catch (error) { reject(new Error(`Invalid worker output: ${stdout}; ${stderr}; ${error}`)) }
    })
  })
}

test('14I concurrent detached processes admit and consume parent notifications exactly once', async () => {
  const root = await tmp()
  const sessionsRoot = path.join(root, 'sessions')
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const store = new SessionStore(sessionsRoot)
    const parent = await store.create(root, 'mock')
    const turn = await store.beginTurn(parent.id, root, [], 'reconcile detached child work')

    const writers = await Promise.all(Array.from({ length: 4 }, (_, index) =>
      runWorker(['admit', sessionsRoot, parent.id, `worker-${index}`, turn.id])))

    const loadedAfterAdmission = await store.load(parent.id)
    const notifications = loadedAfterAdmission.events.filter(event => event.type === 'task.notification')
    assert.equal(notifications.length, 56, 'eight shared IDs plus 4 × 12 unique IDs should exist exactly once')
    assert.equal(new Set(notifications.map(event => event.data.taskId)).size, 56)
    assert.ok(notifications.every(event => Number.isSafeInteger(event.sequence) && event.sequence > 0))
    const sequences = loadedAfterAdmission.events.map(event => event.sequence)
    assert.deepEqual(sequences, [...sequences].sort((a, b) => a - b), 'durable session sequences must be monotonic')
    assert.equal(new Set(sequences).size, sequences.length, 'durable session sequences must be unique')

    const consumers = await Promise.all(Array.from({ length: 4 }, (_, index) =>
      runWorker(['consume', sessionsRoot, parent.id, `consumer-${index}`, turn.id])))
    assert.equal(consumers.reduce((sum, result) => sum + result.consumed, 0), 56)
    assert.equal(new Set(consumers.flatMap(result => result.taskIds)).size, 56)

    const loadedAfterConsume = await store.load(parent.id)
    const admittedMessages = loadedAfterConsume.events.filter(event =>
      event.type === 'message' && event.data?.taskNotification?.taskId)
    assert.equal(admittedMessages.length, 56)
    assert.equal(new Set(admittedMessages.map(event => event.data.taskNotification.taskId)).size, 56)
    assert.equal((await store.consumeTaskNotifications(parent.id, turn.id)).length, 0)
    assert.equal(writers.length, 4)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I duplicate terminal worker completion is serialized across independent TaskManager instances', async () => {
  const root = await tmp()
  const sessionsRoot = path.join(root, 'sessions')
  const tasksRoot = path.join(root, 'tasks')
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const store = new SessionStore(sessionsRoot)
    const parent = await store.create(root, 'mock')
    const firstManager = new TaskManager(tasksRoot, false, sessionsRoot)
    const secondManager = new TaskManager(tasksRoot, false, sessionsRoot)
    const tasks = await Promise.all(Array.from({ length: 12 }, (_, index) =>
      firstManager.createAgent(`complete independent child ${index}`, root, providerConfig('http://127.0.0.1'), [], parent.id, { background: true })))

    await Promise.all(tasks.flatMap((task, index) => [
      firstManager.finish(task.id, { status: 'exited', result: `completion ${index}`, ended: Date.now() }),
      secondManager.finish(task.id, { status: 'exited', result: `duplicate completion ${index}`, ended: Date.now() }),
    ]))

    const loaded = await store.load(parent.id)
    const notifications = loaded.events.filter(event => event.type === 'task.notification')
    assert.equal(notifications.length, tasks.length)
    assert.equal(new Set(notifications.map(event => event.data.taskId)).size, tasks.length)
    for (const task of tasks) assert.equal((await firstManager.get(task.id)).parentNotified, true)
  } finally {
    // Multiple independent TaskManagers now retire directory locks atomically;
    // allow transient directory-entry races to settle during fixture cleanup.
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 })
  }
})

test('14I daemon recovery closes the notification-admitted-before-acknowledgement crash window', async () => {
  const root = await tmp()
  const sessionsRoot = path.join(root, 'sessions')
  const tasksRoot = path.join(root, 'tasks')
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const store = new SessionStore(sessionsRoot)
    const parent = await store.create(root, 'mock')
    const firstManager = new TaskManager(tasksRoot, false, sessionsRoot)
    const task = await firstManager.createAgent('recover after notification admission', root, providerConfig('http://127.0.0.1'), [], parent.id, { background: true })

    const append = firstManager.events.append.bind(firstManager.events)
    firstManager.events.append = async (id, type, data) => {
      if (id === task.id && type === 'parent_notified') throw new Error('simulated process crash window after durable parent append')
      return await append(id, type, data)
    }
    await firstManager.finish(task.id, { status: 'exited', result: 'child completed before acknowledgement', ended: Date.now() })
    assert.equal(Boolean((await firstManager.get(task.id)).parentNotified), false)
    assert.equal((await store.load(parent.id)).events.filter(event => event.type === 'task.notification' && event.data?.taskId === task.id).length, 1)

    const restartedManager = new TaskManager(tasksRoot, false, sessionsRoot)
    await restartedManager.recover()
    await restartedManager.recover()
    assert.equal((await restartedManager.get(task.id)).parentNotified, true)
    const loaded = await store.load(parent.id)
    assert.equal(loaded.events.filter(event => event.type === 'task.notification' && event.data?.taskId === task.id).length, 1)
    assert.equal((await restartedManager.history(task.id)).filter(event => event.type === 'parent_notified').length, 1)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I in-process task completion publishes durable wakeups through the canonical runtime SessionEventBus', async () => {
  const root = await tmp()
  const sessionsRoot = path.join(root, 'sessions')
  const tasksRoot = path.join(root, 'tasks')
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const { SessionEventBus } = await import('../dist/session/event-bus.js')
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const bus = new SessionEventBus()
    const store = new SessionStore(sessionsRoot, bus)
    const parent = await store.create(root, 'mock')
    const manager = new TaskManager(tasksRoot, false, sessionsRoot)
    manager.setSessionStore(store)
    const subscription = bus.subscribe(parent.id)
    try {
      const task = await manager.createAgent('wake attached parent clients', root, providerConfig('http://127.0.0.1'), [], parent.id, { background: true })
      await manager.finish(task.id, { status: 'exited', result: 'completion event should wake subscribers', ended: Date.now() })
      assert.equal(await subscription.waitForChange(250), true, 'a durable notification append should wake the runtime event bus immediately')
      const page = await store.durableEvents(parent.id, 0, 100)
      assert.ok(page.events.some(event => event.kind === 'session.task.notification' && event.payload?.taskId === task.id))

      await manager.recordChildReconciliation(parent.id, {
        taskIds: [task.id], status: 'reconciled', waited: false, timeoutMs: 0,
        counts: { completed: 1 },
      })
      assert.equal(await subscription.waitForChange(250), true, 'reconciliation should publish through the same canonical store')
    } finally {
      subscription.close()
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
