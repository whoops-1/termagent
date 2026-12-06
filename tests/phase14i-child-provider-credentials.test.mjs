import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import crypto from 'node:crypto'

const temp = () => fs.mkdtemp(path.join(os.tmpdir(), 'termagent-14i-provider-'))
const mockProvider = (id, model, config) => ({ id, model, config, async *stream() { yield { type: 'done', finishReason: 'stop' } } })
const waitForFile = async file => {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    try { return await fs.readFile(file, 'utf8') } catch {}
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`Timed out waiting for worker probe ${file}`)
}
const waitForWorkerExit = async (pid, timeoutMs = 5000) => {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error(`Invalid worker PID: ${pid}`)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (process.platform === 'linux') {
      try {
        const stat = (await fs.readFile(`/proc/${pid}/stat`, 'utf8')).trim()
        const close = stat.lastIndexOf(')')
        const state = close >= 0 ? stat.slice(close + 2).split(' ')[0] : undefined
        if (state === 'Z' || state === 'X') return
      } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'ESRCH') return
        throw error
      }
    } else {
      try {
        process.kill(pid, 0)
      } catch (error) {
        if (error?.code === 'ESRCH') return
        throw error
      }
    }
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`Detached worker ${pid} did not exit within ${timeoutMs}ms`)
}

const taskManagerUrl = new URL('../dist/tasks/manager.js', import.meta.url).href
const finishProbeWorker = (resultExpression, extraImports = '') => `
  import { TaskManager } from '${taskManagerUrl}'
  ${extraImports}
  const manager = new TaskManager(process.env.TERMAGENT_TASK_ROOT, false, process.env.TERMAGENT_SESSION_ROOT)
  const taskId = process.argv[2]
  const claimed = await manager.claimWorker(taskId, process.pid, process.env.TERMAGENT_WORKER_TOKEN)
  if (!claimed) throw new Error('Probe worker could not claim its task')
  ${resultExpression}
  await manager.finish(taskId, { status: 'exited', result: 'credential handoff probe complete', exitCode: 0, termination: 'completed' })
`

 test('14I child provider snapshots preserve memory credentials out-of-band and retain environment references', async () => {
  const { childProviderSnapshot, sameChildProviderRoute } = await import('../dist/tasks/task-provider.js')
  const secret = 'termagent-memory-secret-fixture'
  const memory = childProviderSnapshot(mockProvider('custom', 'model-a', {
    provider: 'openai-compatible', model: 'model-a', baseUrl: 'https://api.example.test/v1', apiKey: secret,
  }))
  assert.equal(memory.credential, secret)
  assert.equal(memory.credentialSource, 'memory')
  assert.equal('apiKey' in memory.config, false)
  assert.equal('apiKeyEnv' in memory.config, false)

  const envName = 'TERMAGENT_TEST_CHILD_PROVIDER_KEY'
  const previous = process.env[envName]
  process.env[envName] = 'environment-secret-fixture'
  try {
    const environment = childProviderSnapshot(mockProvider('custom', 'model-a', {
      provider: 'openai-compatible', model: 'model-a', baseUrl: 'https://api.example.test/v1',
      apiKey: process.env[envName], apiKeyEnv: envName,
    }))
    assert.equal(environment.credential, undefined)
    assert.equal(environment.credentialSource, 'environment')
    assert.equal(environment.config.apiKeyEnv, envName)
    assert.equal('apiKey' in environment.config, false)
    assert.equal(sameChildProviderRoute(memory.config, environment.config), true)
  } finally {
    if (previous === undefined) delete process.env[envName]
    else process.env[envName] = previous
  }
})

test('14I provider route selection uses the subagent route and missing remote environment credentials fail preflight', async () => {
  const { childProviderSnapshot } = await import('../dist/tasks/task-provider.js')
  const { ProviderRouter } = await import('../dist/providers/router.js')
  const primary = mockProvider('primary', 'large-model', { provider: 'openai-compatible', model: 'large-model', baseUrl: 'https://primary.example/v1' })
  const child = mockProvider('child', 'small-model', { provider: 'openai-compatible', model: 'small-model', baseUrl: 'https://child.example/v1', apiKey: 'subagent-memory-key' })
  const router = new ProviderRouter([primary], undefined, { subagent: [child] })
  const selected = childProviderSnapshot(router)
  assert.equal(selected.config.model, 'small-model')
  assert.equal(selected.config.baseUrl, 'https://child.example/v1')
  assert.equal(selected.credential, 'subagent-memory-key')

  const missingName = 'TERMAGENT_TEST_MISSING_CHILD_KEY_9F3A'
  delete process.env[missingName]
  assert.throws(() => childProviderSnapshot(mockProvider('remote', 'model', {
    provider: 'openai-compatible', model: 'model', baseUrl: 'https://remote.example/v1', apiKeyEnv: missingName,
  })), new RegExp(missingName))
  const local = childProviderSnapshot(mockProvider('local', 'model', {
    provider: 'openai-compatible', model: 'model', baseUrl: 'http://127.0.0.1:1234/v1', apiKeyEnv: missingName,
  }))
  assert.equal(local.credentialSource, 'none')
  assert.equal('apiKeyEnv' in local.config, false)
})

test('14I task manager keeps memory credentials out of task/event files and hands them to child workers over fd 3', async () => {
  const root = await temp()
  const previousProbe = process.env.TERMAGENT_TEST_PROVIDER_PROBE
  const secret = 'termagent-private-child-provider-secret-unique'
  try {
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const taskRoot = path.join(root, 'tasks')
    const sessionRoot = path.join(root, 'sessions')
    const workerPath = path.join(root, 'credential-probe.mjs')
    const resultPath = path.join(root, 'probe.json')
    process.env.TERMAGENT_TEST_PROVIDER_PROBE = resultPath
    await fs.writeFile(workerPath, finishProbeWorker(`
      const credential = readFileSync(3, 'utf8')
      const envLeaked = Object.values(process.env).some(value => value === credential)
      writeFileSync(process.env.TERMAGENT_TEST_PROVIDER_PROBE, JSON.stringify({ hash: createHash('sha256').update(credential).digest('hex'), envLeaked }))
    `, `import { readFileSync, writeFileSync } from 'node:fs'\nimport { createHash } from 'node:crypto'`))

    const manager = new TaskManager(taskRoot, false, sessionRoot, workerPath)
    const created = await manager.createAgent('credential probe', root, {
      provider: 'openai-compatible', model: 'probe-model', baseUrl: 'https://provider.example/v1', apiKey: secret,
    }, ['.'], 'parent-session')
    assert.ok(created.providerCredentialRef)
    assert.equal(created.provider.apiKey, undefined)
    const serializedTask = await fs.readFile(path.join(taskRoot, `${created.id}.json`), 'utf8')
    assert.equal(serializedTask.includes(secret), false)
    const taskEvents = await manager.history(created.id)
    const serializedEvents = JSON.stringify(taskEvents)
    assert.equal(serializedEvents.includes(secret), false)
    assert.equal(serializedEvents.includes(created.providerCredentialRef), false, 'opaque credential refs remain internal to task records')
    const { projectTask, projectTaskEvent } = await import('../dist/tasks/subagents.js')
    assert.equal('providerCredentialRef' in projectTask(created), false)
    assert.equal(JSON.stringify(taskEvents.map(projectTaskEvent)).includes(created.providerCredentialRef), false)

    const firstPid = await manager.spawnWorker(created.id, false)
    const firstProbe = JSON.parse(await waitForFile(resultPath))
    const firstFinal = await manager.wait(created.id, 20_000)
    assert.equal(firstFinal.status, 'exited')
    await waitForWorkerExit(firstPid)
    assert.equal(firstProbe.hash, crypto.createHash('sha256').update(secret).digest('hex'))
    assert.equal(firstProbe.envLeaked, false, 'the raw API key must not be placed in the child environment')

    const restartedManager = new TaskManager(taskRoot, false, sessionRoot, workerPath)
    await assert.rejects(restartedManager.spawnWorker(created.id, false), /process-local provider credential that is no longer available/)
    await restartedManager.bindProviderCredential(created.id, secret)
    await restartedManager.resume(created.id, 'verify provider credential rebinding after manager restart')
    const secondResultPath = path.join(root, 'probe-after-rebind.json')
    process.env.TERMAGENT_TEST_PROVIDER_PROBE = secondResultPath
    const secondPid = await restartedManager.spawnWorker(created.id, false)
    const secondProbe = JSON.parse(await waitForFile(secondResultPath))
    const secondFinal = await restartedManager.wait(created.id, 20_000)
    assert.equal(secondFinal.status, 'exited')
    await waitForWorkerExit(secondPid)
    assert.equal(secondProbe.hash, firstProbe.hash)
    assert.equal(secondProbe.envLeaked, false)

    const persistedAfterRebind = await fs.readFile(path.join(taskRoot, `${created.id}.json`), 'utf8')
    const eventsAfterRebind = JSON.stringify(await restartedManager.history(created.id))
    assert.equal(persistedAfterRebind.includes(secret), false)
    assert.equal(eventsAfterRebind.includes(secret), false)
  } finally {
    if (previousProbe === undefined) delete process.env.TERMAGENT_TEST_PROVIDER_PROBE
    else process.env.TERMAGENT_TEST_PROVIDER_PROBE = previousProbe
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I worker provider normalization requires and injects the private handoff only in memory', async () => {
  const { normalizeProvider } = await import('../dist/tasks/worker.js')
  const secret = 'worker-normalization-secret-fixture'
  const task = { id: 'task-1', provider: { provider: 'openai-compatible', model: 'model', baseUrl: 'https://provider.example/v1' }, providerCredentialRef: 'opaque-ref' }
  assert.throws(() => normalizeProvider(task), /did not receive its private handoff/)
  const config = normalizeProvider(task, secret)
  assert.equal(config.apiKey, secret)
  assert.equal(task.provider.apiKey, undefined)
  assert.equal(JSON.stringify(task).includes(secret), false)
})

test('14I background and parallel tools share the centralized child-provider snapshot', async () => {
  const root = await temp()
  const secret = 'shared-child-route-secret-fixture'
  try {
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const { backgroundAgentTool, taskStatusTool } = await import('../dist/tools/background.js')
    const { parallelAgentTool } = await import('../dist/tools/parallel.js')
    const route = { provider: 'openai-compatible', model: 'shared-model', baseUrl: 'https://shared.example/v1', apiKey: secret }
    const provider = mockProvider('shared', 'shared-model', route)
    const manager = new TaskManager(path.join(root, 'tasks'), false, path.join(root, 'sessions'))
    manager.spawnWorker = async () => 321
    const context = { sessionID: 'parent', cwd: root, abort: new AbortController().signal, scopePaths: ['docs'] }

    const background = await backgroundAgentTool(manager, provider, route).execute({ prompt: 'background child' }, context)
    const backgroundTask = await manager.get(background.metadata.taskId)
    assert.ok(backgroundTask.providerCredentialRef)
    assert.equal(backgroundTask.provider.apiKey, undefined)

    const parallel = await parallelAgentTool(manager, provider, route).execute({
      tasks: [
        { prompt: 'parallel one', paths: ['src/one'] },
        { prompt: 'parallel two', paths: ['src/two'] },
      ],
    }, context)
    assert.equal(parallel.metadata.taskIds.length, 2)
    for (const id of parallel.metadata.taskIds) {
      const task = await manager.get(id)
      assert.ok(task.providerCredentialRef)
      assert.equal(task.provider.apiKey, undefined)
    }
    const all = await manager.list()
    assert.equal(all.length, 3)
    for (const task of all) {
      assert.equal(JSON.stringify(task).includes(secret), false)
      assert.equal(JSON.stringify(await manager.history(task.id)).includes(secret), false)
    }
    assert.equal(typeof taskStatusTool(manager).execute, 'function')
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I task tool rebinds the same provider route after daemon-manager restart before resuming a child', async () => {
  const root = await temp()
  const secret = 'task-tool-resume-provider-secret'
  const previousProbe = process.env.TERMAGENT_TEST_PROVIDER_PROBE
  try {
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const { SessionStore } = await import('../dist/session/store.js')
    const { ToolRegistry } = await import('../dist/tools/registry.js')
    const { PermissionGate } = await import('../dist/tools/permissions.js')
    const { taskTool } = await import('../dist/tools/task.js')
    const tasks = path.join(root, 'tasks')
    const sessions = path.join(root, 'sessions')
    const sessionStore = new SessionStore(sessions)
    const parent = await sessionStore.create(root, 'parent-model')
    const route = { provider: 'openai-compatible', model: 'task-model', baseUrl: 'https://task.example/v1', apiKey: secret }
    const provider = mockProvider('task-provider', 'task-model', route)
    const registry = new ToolRegistry(new PermissionGate('auto'))
    const firstManager = new TaskManager(tasks, false, sessions)
    firstManager.spawnWorker = async id => {
      await firstManager.finish(id, { status: 'exited', result: 'first child run complete', ended: Date.now() })
      return 444
    }
    const initial = await taskTool(provider, sessionStore, registry, firstManager, route).execute(
      { prompt: 'initial child work', background: true },
      { sessionID: parent.id, cwd: root, abort: new AbortController().signal },
    )
    const taskId = initial.metadata.taskId
    const saved = await firstManager.get(taskId)
    assert.ok(saved.providerCredentialRef)
    assert.equal(saved.provider.apiKey, undefined)

    const workerPath = path.join(root, 'resume-probe.mjs')
    const resultPath = path.join(root, 'resume-result.json')
    process.env.TERMAGENT_TEST_PROVIDER_PROBE = resultPath
    await fs.writeFile(workerPath, finishProbeWorker(`
      const credential = readFileSync(3, 'utf8')
      writeFileSync(process.env.TERMAGENT_TEST_PROVIDER_PROBE, JSON.stringify({ hash: createHash('sha256').update(credential).digest('hex') }))
    `, `import { readFileSync, writeFileSync } from 'node:fs'\nimport { createHash } from 'node:crypto'`))
    const restartedManager = new TaskManager(tasks, false, sessions, workerPath)
    const resumed = await taskTool(provider, sessionStore, registry, restartedManager, route).execute(
      { task_id: taskId, prompt: 'continue the same child task', background: true },
      { sessionID: parent.id, cwd: root, abort: new AbortController().signal },
    )
    assert.equal(resumed.metadata.taskId, taskId)
    const probe = JSON.parse(await waitForFile(resultPath))
    assert.equal(probe.hash, crypto.createHash('sha256').update(secret).digest('hex'))
    const completed = await restartedManager.wait(taskId, 20_000)
    assert.equal(completed.status, 'exited')
    if (completed.pid) await waitForWorkerExit(completed.pid)
    const finalRecord = await restartedManager.get(taskId)
    assert.ok(finalRecord.providerCredentialRef)
    assert.equal(JSON.stringify(finalRecord).includes(secret), false)
    assert.equal(JSON.stringify(await restartedManager.history(taskId)).includes(secret), false)
  } finally {
    if (previousProbe === undefined) delete process.env.TERMAGENT_TEST_PROVIDER_PROBE
    else process.env.TERMAGENT_TEST_PROVIDER_PROBE = previousProbe
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I detached worker-entry consumes fd 3 and authenticates to the selected local test provider', async () => {
  const root = await temp()
  const previousTaskRoot = process.env.TERMAGENT_TASK_ROOT
  const previousSessionRoot = process.env.TERMAGENT_SESSION_ROOT
  const secret = 'end-to-end-private-provider-key'
  let authorization
  const server = await import('node:http').then(({ default: http }) => http.createServer((req, res) => {
    authorization = req.headers.authorization
    req.resume()
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'worker used the handed-off provider credential' }, finish_reason: null }] })}\n\n`)
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`)
    res.write('data: [DONE]\n\n')
    res.end()
  }))
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const taskRoot = path.join(root, 'tasks')
    const sessionRoot = path.join(root, 'sessions')
    process.env.TERMAGENT_TASK_ROOT = taskRoot
    process.env.TERMAGENT_SESSION_ROOT = sessionRoot
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const manager = new TaskManager(taskRoot, false, sessionRoot)
    const task = await manager.createAgent('Return a short confirmation that the worker executed.', root, {
      provider: 'openai-compatible', model: 'fd3-auth-test', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: secret,
    }, ['.'], 'parent-session')
    const workerPid = await manager.spawnWorker(task.id, false)
    const final = await manager.wait(task.id, 20_000)
    assert.equal(final.status, 'exited', final.error || 'detached worker did not complete')
    await waitForWorkerExit(workerPid)
    assert.equal(authorization, `Bearer ${secret}`)
    assert.match(final.result || '', /worker used the handed-off provider credential/)
    const persisted = await fs.readFile(path.join(taskRoot, `${task.id}.json`), 'utf8')
    const events = JSON.stringify(await manager.history(task.id))
    assert.equal(persisted.includes(secret), false)
    assert.equal(events.includes(secret), false)
  } finally {
    if (previousTaskRoot === undefined) delete process.env.TERMAGENT_TASK_ROOT
    else process.env.TERMAGENT_TASK_ROOT = previousTaskRoot
    if (previousSessionRoot === undefined) delete process.env.TERMAGENT_SESSION_ROOT
    else process.env.TERMAGENT_SESSION_ROOT = previousSessionRoot
    await new Promise(resolve => server.close(resolve))
    await fs.rm(root, { recursive: true, force: true })
  }
})
