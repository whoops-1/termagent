import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { createRuntime } from '../../dist/server/runtime.js'
import { startServer } from '../../dist/server/http.js'
import { TermAgentClient } from '../../dist/client/client.js'

function savedEnv() {
  return Object.fromEntries([
    'HOME', 'TERMAGENT_PROVIDER', 'TERMAGENT_BASE_URL', 'TERMAGENT_API_KEY',
    'TERMAGENT_MODEL', 'TERMAGENT_APPROVALS', 'TERMAGENT_TASK_ROOT',
  ].map(name => [name, process.env[name]]))
}

function restoreEnv(snapshot) {
  for (const [name, value] of Object.entries(snapshot)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

async function nextWithTimeout(iterator, timeoutMs = 8_000, label = 'SSE frame') {
  return await Promise.race([
    iterator.next(),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), timeoutMs)),
  ])
}

async function waitForReady(iterator) {
  while (true) {
    const step = await nextWithTimeout(iterator, 5_000, 'ready frame')
    if (step.done) throw new Error('Event stream closed before ready frame')
    if (step.value.event === 'ready') return step.value.data
  }
}

async function readDurableUntil(iterator, cursor, seqs, predicate, label = 'durable event') {
  const seen = []
  while (true) {
    const step = await nextWithTimeout(iterator, 8_000, label)
    if (step.done) throw new Error(`Event stream closed before ${label}`)
    const frame = step.value
    if (frame.event !== 'event' || frame.data?.durable !== true) continue
    const seq = Number(frame.data.sequence)
    assert.ok(Number.isFinite(seq) && seq > cursor.value, `Expected strictly increasing sequence > ${cursor.value}, got ${seq}`)
    cursor.value = seq
    seqs.push(seq)
    seen.push(frame.data)
    if (predicate(frame.data)) return { event: frame.data, seen }
  }
}

test('14F/14B/14I two browsers and attached terminal converge live across permission, question, conflicts, disconnect/replay, and status diagnostics', async () => {
  const env = savedEnv()
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-14f-3client-'))
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-14f-3client-state-'))
  process.env.HOME = stateDir
  process.env.TERMAGENT_PROVIDER = 'openai-compatible'
  process.env.TERMAGENT_BASE_URL = 'https://api.openai.com/v1'
  process.env.TERMAGENT_API_KEY = 'sk-neverleakthistoken99999'
  process.env.TERMAGENT_MODEL = 'gpt-4.1'
  process.env.TERMAGENT_APPROVALS = 'ask'
  process.env.TERMAGENT_TASK_ROOT = path.join(stateDir, 'tasks')

  let runtime
  let server
  const aborts = []
  const iterators = []
  try {
    runtime = await createRuntime(workspace)
    server = await startServer(runtime, { host: '127.0.0.1', port: 0, token: 'test-token-14f' })
    const baseUrl = `http://127.0.0.1:${server.address().port}`

    let round = 0
    const activeProvider = runtime.getProvider().select('building').provider
    activeProvider.stream = async function* () {
      round += 1
      if (round === 1) {
        yield {
          type: 'tool_call',
          call: {
            id: 'call_write_1',
            type: 'function',
            function: {
              name: 'write_file',
              arguments: JSON.stringify({ path: 'converged.txt', content: 'three-client-ok\n' }),
            },
          },
        }
        yield { type: 'done', finishReason: 'tool_calls' }
        return
      }
      if (round === 2) {
        yield {
          type: 'tool_call',
          call: {
            id: 'call_question_1',
            type: 'function',
            function: {
              name: 'question',
              arguments: JSON.stringify({
                questions: [{
                  id: 'deploy-target',
                  header: 'Deploy target',
                  question: 'Which environment?',
                  options: [{ label: 'staging' }, { label: 'prod' }],
                  multiple: false,
                  custom: false,
                }],
              }),
            },
          },
        }
        yield { type: 'done', finishReason: 'tool_calls' }
        return
      }
      yield { type: 'text', delta: 'All three clients converged cleanly.' }
      yield { type: 'done', finishReason: 'stop' }
    }

    const browser1 = new TermAgentClient({ baseUrl, token: 'test-token-14f', clientId: 'browser-1' })
    const browser2 = new TermAgentClient({ baseUrl, token: 'test-token-14f', clientId: 'browser-2' })
    const terminal = new TermAgentClient({ baseUrl, token: 'test-token-14f', clientId: 'terminal-1' })

    // Verify /api/v1/status exposes safe providerDiagnostics + lockDiagnostics without secrets
    const runtimeStatus = await terminal.status()
    assert.ok(runtimeStatus.providerDiagnostics, 'Runtime status must include providerDiagnostics')
    assert.equal(runtimeStatus.providerDiagnostics.active.contextWindow, 1_047_576)
    assert.equal(runtimeStatus.providerDiagnostics.active.contextSource, 'catalog')
    assert.ok(!JSON.stringify(runtimeStatus).includes('sk-neverleakthistoken99999'), 'Status must never leak secrets')
    assert.ok(runtimeStatus.lockDiagnostics, 'Runtime status must include lockDiagnostics')

    const session = await runtime.store.create(workspace, 'gpt-4.1')
    const startAt = await runtime.store.currentSequence(session.id)

    const b1Abort = new AbortController()
    const b2Abort = new AbortController()
    const termAbort = new AbortController()
    aborts.push(b1Abort, b2Abort, termAbort)

    const b1Iter = browser1.streamEvents(session.id, startAt, { signal: b1Abort.signal, reconnect: false })[Symbol.asyncIterator]()
    const b2Iter = browser2.streamEvents(session.id, startAt, { signal: b2Abort.signal, reconnect: false })[Symbol.asyncIterator]()
    const termIter = terminal.streamEvents(session.id, startAt, { signal: termAbort.signal, reconnect: false })[Symbol.asyncIterator]()
    iterators.push(b1Iter, b2Iter, termIter)

    await Promise.all([waitForReady(b1Iter), waitForReady(b2Iter), waitForReady(termIter)])

    const b1Cursor = { value: startAt }
    const b2Cursor = { value: startAt }
    const termCursor = { value: startAt }
    const b1Seqs = []
    const b2Seqs = []
    const termSeqs = []

    const promptFrames = []
    const promptRun = (async () => {
      for await (const frame of browser1.streamPrompt(session.id, 'Write converged.txt and ask target')) {
        promptFrames.push(frame)
      }
    })()

    // 14B live delivery check: all three peers observe permission.asked WHILE the agent turn is running
    const [permB1, permB2, permTerm] = await Promise.all([
      readDurableUntil(b1Iter, b1Cursor, b1Seqs, e => e.kind === 'session.permission.asked', 'browser1 permission.asked'),
      readDurableUntil(b2Iter, b2Cursor, b2Seqs, e => e.kind === 'session.permission.asked', 'browser2 permission.asked'),
      readDurableUntil(termIter, termCursor, termSeqs, e => e.kind === 'session.permission.asked', 'terminal permission.asked'),
    ])
    assert.equal(runtime.isRunning(session.id), true, 'Agent turn must still be active when live events arrive')
    assert.equal(permB1.event.sequence, permB2.event.sequence)
    assert.equal(permB2.event.sequence, permTerm.event.sequence)
    const permId = permB1.event.payload.requestId

    // Disconnect Browser 1 mid-stream before permission resolution
    b1Abort.abort()
    await b1Iter.return().catch(() => {})

    // Browser 1 resolves permission with 'once'; Browser 2 sends conflicting 'deny'; Browser 1 sends duplicate commandId
    const resWinner = await browser1.resolvePermission(session.id, permId, 'once', { commandId: 'cmd-perm-1' })
    const resConflict = await browser2.resolvePermission(session.id, permId, 'deny', { commandId: 'cmd-perm-2' })
    const resDuplicate = await browser1.resolvePermission(session.id, permId, 'once', { commandId: 'cmd-perm-1' })
    assert.equal(resWinner.receipt.status, 'accepted')
    assert.equal(resWinner.result.applied, true)
    assert.equal(resDuplicate.receipt.status, 'duplicate')
    assert.equal(resConflict.result.applied, false, 'Conflicting loser must not overwrite first writer')

    // Browser 2 and Terminal observe the question while Browser 1 is still offline
    const [qB2, qTerm] = await Promise.all([
      readDurableUntil(b2Iter, b2Cursor, b2Seqs, e => e.kind === 'session.question.asked', 'browser2 question.asked'),
      readDurableUntil(termIter, termCursor, termSeqs, e => e.kind === 'session.question.asked', 'terminal question.asked'),
    ])
    assert.equal(qB2.event.sequence, qTerm.event.sequence)
    const qId = qTerm.event.payload.requestId

    // Terminal answers the question
    const qRes = await terminal.answerQuestion(session.id, qId, [['staging']], { commandId: 'cmd-q-1' })
    assert.equal(qRes.receipt.status, 'accepted')
    assert.equal(qRes.result.applied, true)

    // Wait for Agent turn to complete
    await promptRun

    const finalSeq = await runtime.store.currentSequence(session.id)

    // Browser 1 reconnects from its last durable cursor and catches up cleanly to finalSeq
    const b1ReAbort = new AbortController()
    aborts.push(b1ReAbort)
    const b1ReIter = browser1.streamEvents(session.id, b1Cursor.value, { signal: b1ReAbort.signal, reconnect: false })[Symbol.asyncIterator]()
    iterators.push(b1ReIter)
    await waitForReady(b1ReIter)

    await Promise.all([
      readDurableUntil(b1ReIter, b1Cursor, b1Seqs, e => e.sequence === finalSeq, 'browser1 catch-up to finalSeq'),
      readDurableUntil(b2Iter, b2Cursor, b2Seqs, e => e.sequence === finalSeq, 'browser2 catch-up to finalSeq'),
      readDurableUntil(termIter, termCursor, termSeqs, e => e.sequence === finalSeq, 'terminal catch-up to finalSeq'),
    ])

    // Verify all 3 clients converged on identical snapshots and strictly unique durable sequences
    const [snapB1, snapB2, snapTerm] = await Promise.all([
      browser1.getSnapshot(session.id),
      browser2.getSnapshot(session.id),
      terminal.getSnapshot(session.id),
    ])
    assert.equal(snapB1.sequence, finalSeq)
    assert.equal(snapB2.sequence, finalSeq)
    assert.equal(snapTerm.sequence, finalSeq)
    assert.equal(snapB1.state.messages.length, snapTerm.state.messages.length)
    assert.deepEqual(b1Seqs, b2Seqs, 'Reconnected Browser 1 must observe the exact same durable sequence list as Browser 2')
    assert.deepEqual(b2Seqs, termSeqs, 'Browser 2 and Terminal must observe the exact same durable sequence list')

    // Verify the write_file mutation succeeded
    const written = await fs.readFile(path.join(workspace, 'converged.txt'), 'utf8')
    assert.equal(written, 'three-client-ok\n')
  } finally {
    for (const ctrl of aborts) ctrl.abort()
    for (const iter of iterators) await iter.return().catch(() => {})
    if (server) {
      server.closeAllConnections?.()
      await new Promise(resolve => server.close(() => resolve()))
    }
    if (runtime) await runtime.shutdown?.().catch(() => {})
    restoreEnv(env)
    await fs.rm(workspace, { recursive: true, force: true }).catch(() => {})
    await fs.rm(stateDir, { recursive: true, force: true }).catch(() => {})
  }
})
