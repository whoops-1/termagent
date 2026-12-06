import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRuntime } from '../dist/server/runtime.js'
import { startServer } from '../dist/server/http.js'
import { TermAgentClient } from '../dist/client/client.js'

function savedEnv() {
  return Object.fromEntries([
    'HOME', 'TERMAGENT_PROVIDER', 'TERMAGENT_BASE_URL', 'TERMAGENT_API_KEY',
    'TERMAGENT_MODEL', 'TERMAGENT_APPROVALS', 'TERMAGENT_TASK_ROOT',
  ].map(name => [name, process.env[name]]))
}

function restoreEnv(saved) {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

async function waitFor(check, description, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error(`Timed out waiting for ${description}`)
}

async function nextWithTimeout(iterator, timeoutMs = 4000) {
  let timer
  try {
    return await Promise.race([
      iterator.next(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out waiting for session event stream frame')), timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function readDurableUntil(iterator, cursor, predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs
  const seen = []
  while (Date.now() < deadline) {
    const next = await nextWithTimeout(iterator, Math.max(1, deadline - Date.now()))
    if (next.done) break
    const frame = next.value
    if (frame.event === 'event' && frame.data?.durable === true) {
      cursor.value = Number(frame.data.sequence)
      seen.push(frame.data)
      if (predicate(frame.data)) return { event: frame.data, seen }
    }
  }
  throw new Error('Expected durable session event was not received')
}

async function waitForReady(iterator) {
  while (true) {
    const next = await nextWithTimeout(iterator)
    if (next.done) throw new Error('Session event stream closed before ready')
    if (next.value.event === 'ready') return next.value.data
  }
}

async function waitForSubscribers(events, sessionId, expected) {
  await waitFor(() => events.subscriberCount(sessionId) === expected, `${expected} active session subscribers`)
}

function addWriteProbe(runtime) {
  let executions = 0
  runtime.registry.add({
    name: 'phase14i_live_write_probe',
    description: 'Deterministic Phase 14I live Agent permission probe',
    risk: 'write',
    schema: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
      additionalProperties: false,
    },
    permission: { action: 'edit', resources: args => [args.path] },
    execute: async args => {
      executions++
      return { output: `executed:${args.path}` }
    },
  })
  return () => executions
}

function providerCall(id, name, args) {
  return {
    type: 'tool_call',
    call: { id, type: 'function', function: { name, arguments: JSON.stringify(args) } },
  }
}

test('14I live Agent turn is shared by browser and terminal peers through permission, question, disconnect and replay', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-phase14i-live-agent-'))
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-phase14i-live-home-'))
  const oldEnv = savedEnv()
  let runtime
  let server
  let runtimeClosed = false
  let stage = 'setup'
  let browserIterator
  let terminalIterator
  let reconnectedTerminalIterator
  const browserAbort = new AbortController()
  const terminalAbort = new AbortController()
  const reconnectedAbort = new AbortController()

  try {
    await mkdir(path.join(root, '.termagent'), { recursive: true })
    await writeFile(path.join(root, '.termagent', 'config.json'), JSON.stringify({ approvals: 'ask', maxToolRounds: 5 }))
    process.env.HOME = home
    process.env.TERMAGENT_PROVIDER = 'openai-compatible'
    process.env.TERMAGENT_BASE_URL = 'http://127.0.0.1:1/v1'
    process.env.TERMAGENT_API_KEY = 'phase14i-test'
    process.env.TERMAGENT_MODEL = 'phase14i-live-agent-test'
    process.env.TERMAGENT_APPROVALS = 'ask'
    process.env.TERMAGENT_TASK_ROOT = path.join(home, '.termagent', 'tasks')

    runtime = await createRuntime(root)
    server = await startServer(runtime, { host: '127.0.0.1', port: 0, token: 'phase14i-live-agent-token' })
    const baseUrl = `http://127.0.0.1:${server.address().port}`
    const browser = new TermAgentClient({ baseUrl, token: 'phase14i-live-agent-token', clientId: 'browser-peer' })
    const terminal = new TermAgentClient({ baseUrl, token: 'phase14i-live-agent-token', clientId: 'terminal-peer' })
    const session = await runtime.store.create(root, 'phase14i-live-agent')
    const executions = addWriteProbe(runtime)

    const provider = runtime.getProvider().select("building").provider
    let providerCalls = 0
    provider.stream = async function* (_messages, _tools, signal) {
      if (signal.aborted) throw new Error('provider request interrupted')
      providerCalls++
      if (providerCalls === 1) {
        yield providerCall('call-live-write-01', 'phase14i_live_write_probe', { path: 'src/phase14i-live.txt' })
        yield { type: 'done', finishReason: 'tool_calls' }
        return
      }
      if (providerCalls === 2) {
        yield providerCall('call-live-question-01', 'question', {
          questions: [{
            id: 'keep-change',
            header: 'Keep change?',
            question: 'Should the generated change be kept?',
            options: [{ label: 'Keep it' }, { label: 'Discard it' }],
            multiple: false,
            custom: false,
          }],
        })
        yield { type: 'done', finishReason: 'tool_calls' }
        return
      }
      if (providerCalls === 3) {
        yield { type: 'text', delta: 'The live multi-client check completed.' }
        yield { type: 'done', finishReason: 'stop' }
        return
      }
      throw new Error(`Unexpected provider request ${providerCalls}`)
    }

    stage = 'attach peers'
    const startAt = await runtime.store.currentSequence(session.id)
    browserIterator = browser.streamEvents(session.id, startAt, { signal: browserAbort.signal, reconnect: false })[Symbol.asyncIterator]()
    terminalIterator = terminal.streamEvents(session.id, startAt, { signal: terminalAbort.signal, reconnect: false })[Symbol.asyncIterator]()
    await Promise.all([waitForReady(browserIterator), waitForReady(terminalIterator)])
    await waitForSubscribers(runtime.events, session.id, 2)

    stage = 'start Agent prompt'
    const promptFrames = []
    const promptRun = (async () => {
      for await (const frame of browser.streamPrompt(session.id, 'Run the live multi-client integration check.')) {
        promptFrames.push(frame)
      }
    })()

    stage = 'wait for permission request'
    const browserCursor = { value: startAt }
    const terminalCursor = { value: startAt }
    const [permissionBrowser, permissionTerminal] = await Promise.all([
      readDurableUntil(browserIterator, browserCursor, event => event.kind === 'session.permission.asked'),
      readDurableUntil(terminalIterator, terminalCursor, event => event.kind === 'session.permission.asked'),
    ])
    const permissionRequest = (await runtime.store.pendingInteractions(session.id)).find(item => item.kind === 'permission')
    assert.ok(permissionRequest, 'the real Agent tool call must create a durable permission interaction')
    assert.equal(runtime.isRunning(session.id), true, 'the Agent turn must remain active while permission is pending')
    assert.equal(permissionBrowser.event.sequence, permissionTerminal.event.sequence)
    assert.equal(permissionBrowser.event.payload.requestId, permissionRequest.requestId)

    stage = 'disconnect terminal and resolve permission'
    terminalAbort.abort()
    await terminalIterator.return().catch(() => {})
    await waitForSubscribers(runtime.events, session.id, 2)

    const permissionReply = await browser.resolvePermission(session.id, permissionRequest.requestId, 'once', { commandId: 'browser-live-allow' })
    assert.equal(permissionReply.receipt.status, 'accepted')
    assert.equal(permissionReply.result.applied, true)
    stage = 'observe permission resolution'
    const permissionResolved = await readDurableUntil(
      browserIterator,
      browserCursor,
      event => event.kind === 'session.permission.resolved' && event.payload.requestId === permissionRequest.requestId,
    )
    assert.equal(permissionResolved.event.payload.resolution.clientId, 'browser-peer')
    const resolvedPermissionState = await runtime.store.getInteractionState(session.id, permissionRequest.requestId)
    assert.equal(resolvedPermissionState.status, 'resolved')
    assert.equal(resolvedPermissionState.resolution.clientId, 'browser-peer')
    await waitForSubscribers(runtime.events, session.id, 1)

    // The terminal reconnects only after permission resolution committed. It must replay
    // that decision and the next question from the canonical log, not a volatile buffer.
    stage = 'terminal reconnect and replay'
    reconnectedTerminalIterator = terminal.streamEvents(session.id, terminalCursor.value, {
      signal: reconnectedAbort.signal,
      reconnect: false,
    })[Symbol.asyncIterator]()
    await waitForReady(reconnectedTerminalIterator)
    const replayedQuestion = await readDurableUntil(
      reconnectedTerminalIterator,
      terminalCursor,
      event => event.kind === 'session.question.asked',
    )
    assert.ok(replayedQuestion.seen.some(event => event.kind === 'session.permission.resolved'), 'reconnect must replay the permission resolution')
    const questionRequest = (await runtime.store.pendingInteractions(session.id)).find(item => item.kind === 'question')
    assert.ok(questionRequest, 'the Agent must reach its interactive question after permission is granted')
    assert.equal(runtime.isRunning(session.id), true, 'the Agent turn must remain active while the question is pending')
    assert.equal(replayedQuestion.event.payload.requestId, questionRequest.requestId)

    stage = 'browser observes question'
    const browserQuestion = await readDurableUntil(
      browserIterator,
      browserCursor,
      event => event.kind === 'session.question.asked' && event.payload.requestId === questionRequest.requestId,
    )
    assert.equal(browserQuestion.event.sequence, replayedQuestion.event.sequence)

    stage = 'terminal answers question'
    const answer = await terminal.answerQuestion(session.id, questionRequest.requestId, [['Keep it']], { commandId: 'terminal-live-answer' })
    assert.equal(answer.receipt.status, 'accepted')
    assert.equal(answer.result.applied, true)
    stage = 'browser observes question resolution'
    const browserQuestionResolved = await readDurableUntil(
      browserIterator,
      browserCursor,
      event => event.kind === 'session.question.resolved' && event.payload.requestId === questionRequest.requestId,
    )
    assert.equal(browserQuestionResolved.event.payload.clientId, 'terminal-peer')
    const resolvedQuestionState = await runtime.store.getInteractionState(session.id, questionRequest.requestId)
    assert.equal(resolvedQuestionState.status, 'replied')
    assert.equal(resolvedQuestionState.resolution.clientId, 'terminal-peer')

    stage = 'await Agent turn completion'
    await promptRun
    await waitFor(() => !runtime.isRunning(session.id), 'Agent turn completion')
    stage = 'compare final snapshots'
    const browserSnapshot = await browser.getSnapshot(session.id)
    const terminalSnapshot = await terminal.getSnapshot(session.id)
    assert.equal(browserSnapshot.sequence, terminalSnapshot.sequence)
    assert.deepEqual(browserSnapshot.state.messages, terminalSnapshot.state.messages)
    assert.deepEqual(browserSnapshot.state.pendingInteractions, [])
    assert.deepEqual(terminalSnapshot.state.pendingInteractions, [])
    assert.match(JSON.stringify(browserSnapshot.state.messages), /The live multi-client check completed\./)

    const promptEventNames = promptFrames.map(frame => frame.event)
    assert.ok(promptEventNames.includes('tool_start'), 'the prompt stream must project the foreground tool start')
    assert.ok(promptEventNames.includes('tool_end'), 'the prompt stream must project the foreground tool result')
    assert.ok(promptEventNames.includes('question'), 'the prompt stream must project the question while it is pending')
    assert.ok(promptEventNames.includes('done'), 'the prompt stream must complete after the question is answered')
    assert.equal(promptFrames.find(frame => frame.event === 'tool_start').data.callId, 'call-live-write-01')
    assert.equal(promptFrames.find(frame => frame.event === 'tool_end').data.callId, 'call-live-write-01')
    assert.equal(executions(), 1, 'the permission-gated write executes exactly once')
    assert.equal(providerCalls, 3, 'one real Agent loop turn advances through write, question and final response')

    stage = 'drain terminal reconnect stream'
    const finalSequence = browserSnapshot.sequence
    const terminalTail = []
    while (terminalCursor.value < finalSequence) {
      const next = await nextWithTimeout(reconnectedTerminalIterator)
      assert.equal(next.done, false)
      if (next.value.event !== 'event' || next.value.data?.durable !== true) continue
      terminalCursor.value = Number(next.value.data.sequence)
      terminalTail.push(next.value.data)
    }
    const browserFinal = await readDurableUntil(browserIterator, browserCursor, event => event.sequence === finalSequence)
    const browserEvents = [
      ...permissionBrowser.seen,
      ...permissionResolved.seen,
      ...browserQuestion.seen,
      ...browserQuestionResolved.seen,
      ...browserFinal.seen,
    ]
    const terminalEvents = [
      ...permissionTerminal.seen,
      ...replayedQuestion.seen,
      ...terminalTail,
    ]
    const expectedSequences = Array.from({ length: finalSequence - startAt }, (_, index) => startAt + index + 1)
    assert.deepEqual(browserEvents.map(event => event.sequence), expectedSequences, 'browser receives every durable sequence exactly once while staying connected')
    assert.deepEqual(terminalEvents.map(event => event.sequence), expectedSequences, 'terminal receives every durable sequence exactly once across disconnect and replay')
    const writeLifecycle = terminalEvents
      .filter(event => event.kind === 'session.tool.called' && event.payload.callId === 'call-live-write-01')
      .map(event => event.payload.state)
    assert.deepEqual(writeLifecycle, ['pending', 'running', 'completed'], 'replay preserves each tool-call lifecycle transition in order')
    assert.ok(terminalEvents.some(event => event.kind === 'session.question.resolved' && event.payload.requestId === questionRequest.requestId))
    assert.equal(browserCursor.value, finalSequence)
    assert.equal(terminalCursor.value, finalSequence)
  } catch (error) {
    console.error(`14I live Agent test failed during stage: ${stage}`, error)
    throw error
  } finally {
    browserAbort.abort()
    stage = 'disconnect terminal and resolve permission'
    terminalAbort.abort()
    reconnectedAbort.abort()
    await Promise.all([
      browserIterator?.return?.().catch(() => {}),
      terminalIterator?.return?.().catch(() => {}),
      reconnectedTerminalIterator?.return?.().catch(() => {}),
    ])
    if (server) {
      server.closeAllConnections?.()
      if (server.listening) await new Promise(resolve => server.close(resolve))
    }
    if (runtime && !runtimeClosed) {
      await runtime.close()
      runtimeClosed = true
    }
    restoreEnv(oldEnv)
    await rm(root, { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
  }
})
