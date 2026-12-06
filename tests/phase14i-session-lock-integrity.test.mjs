import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'

async function tempRoot() {
  return await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-phase14i-lock-'))
}

async function processStartId(pid = process.pid) {
  if (process.platform !== 'linux') return null
  const [boot, raw] = await Promise.all([
    fs.readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
    fs.readFile(`/proc/${pid}/stat`, 'utf8'),
  ])
  const end = raw.lastIndexOf(')')
  const fields = raw.slice(end + 1).trim().split(/\s+/)
  return `linux:${boot.trim()}:${fields[19]}`
}

function stateLockPath(root, id) {
  return path.join(root, `.${id}.state.lock`)
}

function ownerRecord(overrides = {}) {
  return {
    version: 2,
    host: os.hostname(),
    pid: process.pid,
    token: crypto.randomBytes(16).toString('hex'),
    started: Date.now(),
    processStartId: 'linux:00000000-0000-0000-0000-000000000000:1',
    ...overrides,
  }
}

function runNode(source, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    child.once('error', reject)
    child.once('close', code => resolve({ code, stdout, stderr }))
  })
}

test('14I-G state leases publish complete owner directories and expose redacted wait/hold metrics', async () => {
  const root = await tempRoot()
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const store = new SessionStore(root)
    await store.withSessionMutation('metrics-session-private-id', async () => {
      await new Promise(resolve => setTimeout(resolve, 25))
      const active = await fs.readdir(root)
      const lockDir = active.find(name => name === '.metrics-session-private-id.state.lock')
      assert.ok(lockDir)
      const owner = JSON.parse(await fs.readFile(path.join(root, lockDir, 'owner.json'), 'utf8'))
      assert.equal(owner.version, 2)
      assert.equal(owner.pid, process.pid)
      assert.equal(owner.host, os.hostname())
      assert.equal(typeof owner.token, 'string')
      assert.equal(typeof owner.processStartId, 'string')
    })
    const diagnostics = store.stateLockDiagnostics()
    assert.equal(diagnostics.acquisitions, 1)
    assert.ok(diagnostics.holdMsMax >= 20)
    assert.equal(diagnostics.lastOperation, 'mutation')
    assert.equal(diagnostics.lastSessionRef, crypto.createHash('sha256').update('metrics-session-private-id').digest('hex').slice(0, 12))
    assert.equal(JSON.stringify(diagnostics).includes('metrics-session-private-id'), false)
    assert.equal((await fs.readdir(root)).some(name => name === '.metrics-session-private-id.state.lock'), false)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I-G reclaims a reused PID only when the recorded Linux process start identity differs', { skip: process.platform !== 'linux' }, async () => {
  const root = await tempRoot()
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const id = 'pid-reuse-session'
    const lock = stateLockPath(root, id)
    await fs.mkdir(lock, { recursive: true })
    await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify(ownerRecord()) + '\n')
    const store = new SessionStore(root, undefined, { stateLockWaitMs: 250 })
    let executed = false
    await store.withSessionMutation(id, async () => { executed = true })
    assert.equal(executed, true)
    assert.equal(store.stateLockDiagnostics().staleReclaims, 1)
    const names = await fs.readdir(root)
    assert.ok(names.some(name => name.startsWith(`.${id}.state.lock.recovered.${process.pid}.`)))
    assert.equal(names.includes(`.${id}.state.lock`), false)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I-G never reclaims a live owner and reports bounded contention', async () => {
  const root = await tempRoot()
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const id = 'live-owner-session'
    const lock = stateLockPath(root, id)
    await fs.mkdir(lock, { recursive: true })
    await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify(ownerRecord({ processStartId: await processStartId() })) + '\n')
    const store = new SessionStore(root, undefined, { stateLockWaitMs: 120 })
    await assert.rejects(() => store.withSessionMutation(id, async () => {}), error => error.code === 'ELOCKED' && /owner PID/.test(error.message))
    assert.equal((await fs.lstat(lock)).isDirectory(), true)
    const metrics = store.stateLockDiagnostics()
    assert.equal(metrics.timeouts, 1)
    assert.equal(metrics.contentions, 1)
    assert.equal(metrics.lastOwnerPid, process.pid)
    assert.ok(metrics.lastProcessIdentityRef)
    assert.ok(metrics.retries >= 1)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I-G safely reads legacy file locks and does not steal a live legacy owner', async () => {
  const root = await tempRoot()
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const id = 'legacy-lock-session'
    const lock = stateLockPath(root, id)
    const legacy = { pid: process.pid, token: crypto.randomBytes(8).toString('hex'), started: Date.now() }
    await fs.writeFile(lock, JSON.stringify(legacy) + '\n')
    const store = new SessionStore(root, undefined, { stateLockWaitMs: 120 })
    await assert.rejects(() => store.append(id, { type: 'meta', ts: Date.now(), data: {} }), /lock wait exceeded/)
    assert.equal(JSON.parse(await fs.readFile(lock, 'utf8')).token, legacy.token)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I-G quarantines aged malformed locks and preserves their inode identity', async () => {
  const root = await tempRoot()
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const id = 'malformed-lock-session'
    const lock = stateLockPath(root, id)
    await fs.writeFile(lock, 'malformed-owner-record\n')
    const old = new Date(Date.now() - 60_000)
    await fs.utimes(lock, old, old)
    const before = await fs.stat(lock)
    const store = new SessionStore(root, undefined, { stateLockWaitMs: 500 })
    await store.withSessionMutation(id, async () => {})
    const names = await fs.readdir(root)
    const quarantine = names.find(name => name.startsWith(`.${id}.state.lock.recovered-invalid.`))
    assert.ok(quarantine)
    const moved = await fs.stat(path.join(root, quarantine))
    assert.equal(moved.ino, before.ino)
    await assert.rejects(() => fs.lstat(lock), error => error.code === 'ENOENT')
    assert.equal(store.stateLockDiagnostics().staleReclaims, 1)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I-G eight independent writers keep the shared session JSONL sequence contiguous under lock contention', async () => {
  const root = await tempRoot()
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const store = new SessionStore(root)
    const id = 'writer-stress-session'
    await store.append(id, { type: 'meta', ts: Date.now(), data: { id } })
    const modulePath = path.resolve('dist/session/store.js')
    const source = `import { SessionStore } from ${JSON.stringify(modulePath)}; const s=new SessionStore(process.env.ROOT); for(let i=0;i<18;i++) await s.append(process.env.ID,{type:'provider.turn',ts:Date.now(),data:{worker:process.env.WORKER,i}})`
    const workers = await Promise.all(Array.from({ length: 8 }, (_, worker) => runNode(source, { ROOT: root, ID: id, WORKER: String(worker) })))
    assert.ok(workers.every(worker => worker.code === 0), workers.map(worker => worker.stderr).join('\n'))
    const loaded = await store.load(id)
    assert.equal(loaded.events.length, 145)
    assert.deepEqual(loaded.events.map(event => event.sequence), Array.from({ length: 145 }, (_, index) => index + 1))
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I-G sequence checkpoint avoids full history rescans after startup validation', async () => {
  const root = await tempRoot()
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const store = new SessionStore(root)
    const id = 'sequence-index-fast-path'
    await store.append(id, { type: 'meta', ts: Date.now(), data: { id } })
    let scans = 0
    const originalRead = store.readEventsRaw.bind(store)
    store.readEventsRaw = async sessionId => { scans++; return await originalRead(sessionId) }
    for (let i = 0; i < 20; i++) {
      await store.append(id, { type: 'provider.turn', ts: Date.now(), data: { i } })
    }
    assert.equal(scans, 0)
    assert.equal(await store.currentSequence(id), 21)
    assert.equal(scans, 0)
    const indexPath = path.join(root, `.${id}.sequence.json`)
    let index = JSON.parse(await fs.readFile(indexPath, 'utf8'))
    assert.equal(index.sequence, 1, 'checkpoint should not be rewritten for every append')
    for (let i = 20; i < 32; i++) await store.append(id, { type: 'provider.turn', ts: Date.now(), data: { i } })
    assert.equal(scans, 0)
    index = JSON.parse(await fs.readFile(indexPath, 'utf8'))
    const info = await fs.stat(path.join(root, `${id}.jsonl`))
    assert.equal(index.version, 1)
    assert.equal(index.sequence, 33)
    assert.equal(index.bytes, info.size)
    assert.equal(store.stateLockDiagnostics().lastSequence, 33)
    assert.equal(store.stateLockDiagnostics().lastLogBytes, info.size)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I-G each new SessionStore validates history once, then uses the persisted sequence checkpoint', async () => {
  const root = await tempRoot()
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const first = new SessionStore(root)
    const id = 'sequence-index-restart'
    for (let i = 0; i < 12; i++) await first.append(id, { type: 'meta', ts: Date.now(), data: { i } })
    const restarted = new SessionStore(root)
    let scans = 0
    const originalRead = restarted.readEventsRaw.bind(restarted)
    restarted.readEventsRaw = async sessionId => { scans++; return await originalRead(sessionId) }
    assert.equal(await restarted.append(id, { type: 'meta', ts: Date.now(), data: { afterRestart: true } }).then(event => event.sequence), 13)
    assert.equal(scans, 1)
    for (let i = 0; i < 5; i++) await restarted.append(id, { type: 'provider.turn', ts: Date.now(), data: { i } })
    assert.equal(scans, 1)
    assert.equal(await restarted.currentSequence(id), 18)
    assert.equal(scans, 1)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I-G invalidated checkpoints rebuild from JSONL and do not skip or duplicate sequence numbers', async () => {
  const root = await tempRoot()
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const first = new SessionStore(root)
    const id = 'sequence-index-corrupt'
    for (let i = 0; i < 4; i++) await first.append(id, { type: 'meta', ts: Date.now(), data: { i } })
    const indexPath = path.join(root, `.${id}.sequence.json`)
    const checkpoint = JSON.parse(await fs.readFile(indexPath, 'utf8'))
    checkpoint.sequence = 400
    await fs.writeFile(indexPath, JSON.stringify(checkpoint))
    const appended = await first.append(id, { type: 'meta', ts: Date.now(), data: { recovered: true } })
    assert.equal(appended.sequence, 5)
    assert.equal(first.stateLockDiagnostics().sequenceIndexRebuilds, 1)
    const rebuilt = JSON.parse(await fs.readFile(indexPath, 'utf8'))
    assert.equal(rebuilt.sequence, 5)
    assert.equal(await first.currentSequence(id), 5)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I-G trailing partial JSONL records are repaired using only the tail before checkpoint rebuild', async () => {
  const root = await tempRoot()
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const id = 'sequence-index-partial-tail'
    const first = new SessionStore(root)
    await first.append(id, { type: 'meta', ts: Date.now(), data: { initial: true } })
    await fs.appendFile(path.join(root, `${id}.jsonl`), '{"type":"provider.turn","data":{"partial":')
    const restarted = new SessionStore(root)
    const event = await restarted.append(id, { type: 'provider.turn', ts: Date.now(), data: { recovered: true } })
    assert.equal(event.sequence, 2)
    const loaded = await restarted.load(id)
    assert.equal(loaded.events.length, 2)
    assert.equal(loaded.events[1].data.recovered, true)
    assert.equal(await restarted.currentSequence(id), 2)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I-G lock release refuses to remove a lock whose owner token changed', async () => {
  const root = await tempRoot()
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const id = 'owner-token-change'
    const store = new SessionStore(root)
    await assert.rejects(() => store.withSessionMutation(id, async () => {
      const ownerPath = path.join(stateLockPath(root, id), 'owner.json')
      const owner = JSON.parse(await fs.readFile(ownerPath, 'utf8'))
      owner.token = crypto.randomBytes(16).toString('hex')
      await fs.writeFile(ownerPath, JSON.stringify(owner))
    }), error => error.code === 'ECOMPROMISED' && /ownership changed/.test(error.message))
    const owner = JSON.parse(await fs.readFile(path.join(stateLockPath(root, id), 'owner.json'), 'utf8'))
    assert.notEqual(owner.token, '')
    assert.equal(owner.pid, process.pid)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I-G does not reclaim a lock owned by another host on a shared filesystem', async () => {
  const root = await tempRoot()
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const id = 'remote-host-owner'
    const lock = stateLockPath(root, id)
    await fs.mkdir(lock, { recursive: true })
    await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify(ownerRecord({ host: 'another-host', pid: 2_000_000_000 })) + '\n')
    const store = new SessionStore(root, undefined, { stateLockWaitMs: 120 })
    await assert.rejects(() => store.withSessionMutation(id, async () => {}), error => error.code === 'ELOCKED')
    assert.equal((await fs.lstat(lock)).isDirectory(), true)
    assert.equal(store.stateLockDiagnostics().staleReclaims, 0)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I-G recovers a state lock after its owning process crashes without running release cleanup', async () => {
  const root = await tempRoot()
  let child
  try {
    const id = 'crashed-lock-owner'
    const modulePath = path.resolve('dist/session/store.js')
    child = spawn(process.execPath, ['--input-type=module', '-e', `
      import { SessionStore } from ${JSON.stringify(modulePath)};
      const store = new SessionStore(process.env.ROOT);
      await store.withSessionMutation(process.env.ID, async () => {
        process.stdout.write('LOCK_HELD\\n');
        await new Promise(() => {});
      });
    `], { env: { ...process.env, ROOT: root, ID: id }, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`child did not acquire its lock: ${stderr}`)), 5000)
      child.stdout.on('data', chunk => {
        if ((output + chunk).includes('LOCK_HELD')) { clearTimeout(timeout); resolve() }
      })
      child.once('error', error => { clearTimeout(timeout); reject(error) })
      child.once('close', code => { clearTimeout(timeout); reject(new Error(`child exited before acquiring its lock (${code}): ${stderr}`)) })
    })
    child.kill('SIGKILL')
    await new Promise(resolve => child.once('close', resolve))
    const { SessionStore } = await import('../dist/session/store.js')
    const store = new SessionStore(root, undefined, { stateLockWaitMs: 1500 })
    let entered = false
    await store.withSessionMutation(id, async () => { entered = true })
    assert.equal(entered, true)
    assert.equal(store.stateLockDiagnostics().staleReclaims, 1)
    assert.ok((await fs.readdir(root)).some(name => name.startsWith(`.${id}.state.lock.recovered.`)))
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14I-G startup sequence scan rejects interior gaps instead of allocating beyond a corrupt maximum', async () => {
  const root = await tempRoot()
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const id = 'sequence-gap-is-corruption'
    await fs.writeFile(path.join(root, `${id}.jsonl`), [
      JSON.stringify({ type: 'meta', ts: 1, data: {}, sequence: 1 }),
      JSON.stringify({ type: 'provider.turn', ts: 2, data: {}, sequence: 3 }),
      '',
    ].join('\n'))
    const store = new SessionStore(root)
    await assert.rejects(
      () => store.append(id, { type: 'provider.turn', ts: Date.now(), data: { shouldNotAppend: true } }),
      /sequence is not contiguous: expected 2, found 3/,
    )
    const text = await fs.readFile(path.join(root, `${id}.jsonl`), 'utf8')
    assert.equal(text.includes('shouldNotAppend'), false)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})
