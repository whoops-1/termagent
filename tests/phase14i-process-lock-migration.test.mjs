import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'

async function tempRoot() { return await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-process-lock-')) }
function runNode(source, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', source], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.once('error', reject)
    child.once('close', code => resolve({ code, stdout, stderr }))
  })
}

test('14I-G shared process locks publish v2 owner directories and retire only their own lease', async () => {
  const root = await tempRoot()
  const lockPath = path.join(root, '.sample.lock')
  try {
    const { acquireProcessLock, releaseProcessLock } = await import('../dist/util/process-lock.js')
    const lease = await acquireProcessLock(lockPath, { waitMs: 250 })
    const stat = await fs.stat(lockPath)
    assert.equal(stat.isDirectory(), true)
    const owner = JSON.parse(await fs.readFile(path.join(lockPath, 'owner.json'), 'utf8'))
    assert.equal(owner.version, 2)
    assert.equal(owner.pid, process.pid)
    assert.equal(owner.host, os.hostname())
    assert.equal(typeof owner.token, 'string')
    assert.ok('processStartId' in owner)
    await releaseProcessLock(lease)
    await assert.rejects(fs.stat(lockPath), { code: 'ENOENT' })
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test('14I-G shared process locks preserve legacy live owners and reclaim confirmed-dead legacy owners', async () => {
  const root = await tempRoot()
  try {
    const { acquireProcessLock, releaseProcessLock } = await import('../dist/util/process-lock.js')
    const livePath = path.join(root, '.legacy-live.lock')
    await fs.writeFile(livePath, JSON.stringify({ pid: process.pid, token: crypto.randomBytes(12).toString('hex'), started: Date.now() }))
    await assert.rejects(acquireProcessLock(livePath, { waitMs: 100, retryMinMs: 5, retryMaxMs: 10 }), { code: 'ELOCKED' })
    const deadPath = path.join(root, '.legacy-dead.lock')
    await fs.writeFile(deadPath, JSON.stringify({ pid: 2147483647, token: crypto.randomBytes(12).toString('hex'), started: Date.now() }))
    const lease = await acquireProcessLock(deadPath, { waitMs: 250 })
    assert.equal(JSON.parse(await fs.readFile(path.join(deadPath, 'owner.json'), 'utf8')).pid, process.pid)
    assert.ok((await fs.readdir(root)).some(name => name.startsWith('.legacy-dead.lock.recovered.2147483647.')))
    await releaseProcessLock(lease)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test('14I-G release refuses to remove a successor or modified owner', async () => {
  const root = await tempRoot()
  const lockPath = path.join(root, '.successor.lock')
  try {
    const { acquireProcessLock, releaseProcessLock } = await import('../dist/util/process-lock.js')
    const lease = await acquireProcessLock(lockPath, { waitMs: 250 })
    const ownerPath = path.join(lockPath, 'owner.json')
    const owner = JSON.parse(await fs.readFile(ownerPath, 'utf8'))
    owner.token = crypto.randomBytes(16).toString('hex')
    await fs.writeFile(ownerPath, JSON.stringify(owner))
    await assert.rejects(releaseProcessLock(lease), { code: 'ECOMPROMISED' })
    assert.equal(JSON.parse(await fs.readFile(ownerPath, 'utf8')).token, owner.token)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test('14I-G TaskEventLog writers use the shared process-lock protocol across independent processes', async () => {
  const root = await tempRoot()
  const id = 'multi-process-events'
  try {
    const code = `import { TaskEventLog } from ${JSON.stringify(path.resolve('dist/tasks/events.js'))}; const log=new TaskEventLog(process.env.ROOT); for(let i=0;i<20;i++) await log.append(process.env.ID,'worker',{worker:process.env.WORKER,i});`
    const workers = await Promise.all(Array.from({ length: 4 }, (_, worker) => runNode(code, { ROOT: root, ID: id, WORKER: String(worker), TERMAGENT_PROCESS_LOCK_WAIT_MS: '10000' })))
    assert.deepEqual(workers.map(x => x.code), [0, 0, 0, 0], workers.map(x => x.stderr).join('\n'))
    const { TaskEventLog } = await import('../dist/tasks/events.js')
    const events = await new TaskEventLog(root).read(id)
    assert.equal(events.length, 80)
    assert.deepEqual(events.map(x => x.seq), Array.from({ length: 80 }, (_, i) => i + 1))
    const names = await fs.readdir(root)
    assert.ok(names.some(name => name.startsWith(`.${id}.events.lock.recovered.`)) === false)
    assert.ok(names.every(name => !name.endsWith('.events.lock')))
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test('14I-G TaskManager task-record and scheduler/session locks use shared v2 ownership', async () => {
  const root = await tempRoot()
  const sessionRoot = path.join(root, 'sessions')
  try {
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const manager = new TaskManager(path.join(root, 'tasks'), false, sessionRoot)
    await manager.withTaskLock('task-record-check', async () => {
      const owner = JSON.parse(await fs.readFile(path.join(root, 'tasks', '.task-record-check.task.lock', 'owner.json'), 'utf8'))
      assert.equal(owner.version, 2)
      assert.equal(owner.pid, process.pid)
    })
    const sessionId = 'parent-session-lock'
    const sessionLockName = `.session-${crypto.createHash('sha256').update(sessionId).digest('hex').slice(0, 32)}.lock`
    await manager.withSessionLock(sessionId, async () => {
      const owner = JSON.parse(await fs.readFile(path.join(root, 'tasks', sessionLockName, 'owner.json'), 'utf8'))
      assert.equal(owner.version, 2)
    })
    assert.equal((await fs.readdir(path.join(root, 'tasks'))).some(name => name.endsWith('.task.lock') || name.endsWith('.lock')), false)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test('14I-G SessionStore turn leases use the shared v2 lock protocol', async () => {
  const root = await tempRoot()
  const cwd = path.join(root, 'workspace')
  const sessions = path.join(root, 'sessions')
  try {
    await fs.mkdir(cwd)
    const { execFileSync } = await import('node:child_process')
    execFileSync('git', ['init', cwd], { stdio: 'ignore' })
    execFileSync('git', ['-C', cwd, 'config', 'user.email', 'termagent@test.invalid'])
    execFileSync('git', ['-C', cwd, 'config', 'user.name', 'TermAgent Test'])
    await fs.writeFile(path.join(cwd, 'README.md'), 'lock fixture\n')
    execFileSync('git', ['-C', cwd, 'add', '.'])
    execFileSync('git', ['-C', cwd, 'commit', '-m', 'fixture'], { stdio: 'ignore' })
    const { SessionStore } = await import('../dist/session/store.js')
    const store = new SessionStore(sessions)
    const meta = await store.create(cwd, 'test-model')
    const turn = await store.beginTurn(meta.id, cwd, [], 'lock test')
    const lockName = `.${meta.id}.turn.lock`
    const owner = JSON.parse(await fs.readFile(path.join(sessions, lockName, 'owner.json'), 'utf8'))
    assert.equal(owner.version, 2)
    assert.equal(owner.pid, process.pid)
    await store.commitTurn(meta.id, cwd, turn, [])
    assert.equal((await fs.readdir(sessions)).includes(lockName), false)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

test('14I-G shared process locks recover after the owner process exits without release', async () => {
  const root = await tempRoot()
  const lockPath = path.join(root, '.crashed-owner.lock')
  try {
    const modulePath = path.resolve('dist/util/process-lock.js')
    const child = await runNode(`import { acquireProcessLock } from ${JSON.stringify(modulePath)}; await acquireProcessLock(process.env.LOCK); process.stdout.write('locked'); process.exit(0)`, { LOCK: lockPath })
    assert.equal(child.code, 0, child.stderr)
    assert.equal(child.stdout, 'locked')
    const { acquireProcessLock, releaseProcessLock } = await import('../dist/util/process-lock.js')
    const lease = await acquireProcessLock(lockPath, { waitMs: 1000 })
    assert.ok((await fs.readdir(root)).some(name => name.startsWith('.crashed-owner.lock.recovered.')))
    await releaseProcessLock(lease)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})
