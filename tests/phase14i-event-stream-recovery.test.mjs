import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { SessionEventBus } from '../dist/session/event-bus.js'
import { SessionStore } from '../dist/session/store.js'
import { startServer } from '../dist/server/http.js'
import { TermAgentClient } from '../dist/client/client.js'

function sseResponse(frames) {
  const body = frames.map(({ event, data }) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('')
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

function openEndedSseResponse(frames, signal) {
  const encoded = new TextEncoder().encode(frames.map(({ event, data }) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''))
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoded)
      signal.addEventListener('abort', () => {
        try { controller.error(new Error('SSE request aborted')) } catch {}
      }, { once: true })
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

async function nextWithTimeout(iterator, timeoutMs = 1_500) {
  let timer
  try {
    return await Promise.race([
      iterator.next(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out waiting for SSE frame')), timeoutMs) }),
    ])
  } finally { clearTimeout(timer) }
}

async function readUntil(iterator, predicate, timeoutMs = 2_500) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const next = await nextWithTimeout(iterator, Math.max(1, deadline - Date.now()))
    if (next.done) break
    if (predicate(next.value)) return next.value
  }
  throw new Error('Expected SSE frame was not received before the deadline')
}

async function waitForSubscriberCount(events, sessionId, expected) {
  const deadline = Date.now() + 1_500
  while (events.subscriberCount(sessionId) !== expected) {
    if (Date.now() >= deadline) throw new Error(`Expected ${expected} subscribers, got ${events.subscriberCount(sessionId)}`)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

function fakeRuntime(store, events, cwd) {
  return {
    cwd,
    cfg: { maxOutputBytes: 100_000, providers: {}, routing: {}, smartRouting: {} },
    store,
    events,
    tasks: { history: async () => [], list: async () => [], get: async () => undefined },
    mcp: { clients: [] },
    customCommands: [], customAgents: [], skills: [],
    registry: { list: () => [] },
    getProvider: () => ({ id: 'test', model: 'test-model' }),
    isRunning: () => false,
    contextSnapshot: async sessionId => ({ sessionId, tokens: 0, limit: 12_000, remaining: 12_000, utilization: 0 }),
    async runPrompt() { return '' },
  }
}

async function closeServer(server) {
  server.closeAllConnections?.()
  if (!server.listening) return
  await new Promise(resolve => server.close(() => resolve()))
}

async function createFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-14i-stream-recovery-'))
  const sessionsRoot = path.join(root, 'sessions')
  const events = new SessionEventBus()
  const store = new SessionStore(sessionsRoot, events)
  const sessionId = 'stream-recovery-session'
  await store.append(sessionId, {
    type: 'meta', ts: Date.now(),
    data: { id: sessionId, cwd: root, model: 'test-model', created: Date.now(), updated: Date.now() },
  })
  const server = await startServer(fakeRuntime(store, events, root), { host: '127.0.0.1', port: 0, token: 'stream-recovery-token' })
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  return {
    root, sessionsRoot, events, store, sessionId, server, baseUrl,
    client: id => new TermAgentClient({ baseUrl, token: 'stream-recovery-token', clientId: id }),
    async close() {
      await closeServer(server)
      await rm(root, { recursive: true, force: true })
    },
  }
}

test('14I reconnects a silently stalled session SSE stream from its last durable sequence', async () => {
  const calls = []
  let firstSignal
  const responses = [
    sseResponse([
      { event: 'ready', data: { type: 'ready', currentSequence: 2, replayAfter: 1 } },
      { event: 'event', data: { durable: true, sequence: 2, kind: 'session.message.assistant', eventId: 'e-2' } },
    ]),
  ]
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    if (calls.length === 1) {
      firstSignal = init.signal
      return openEndedSseResponse([
        { event: 'ready', data: { type: 'ready', currentSequence: 1, replayAfter: 0 } },
        { event: 'event', data: { durable: true, sequence: 1, kind: 'session.message.user', eventId: 'e-1' } },
      ], init.signal)
    }
    const response = responses.shift()
    if (!response) throw new Error('Unexpected extra reconnect')
    return response
  }
  const client = new TermAgentClient({ baseUrl: 'http://example.test', fetch: fakeFetch })
  const iterator = client.streamEvents('s', 0, {
    idleTimeoutMs: 35,
    initialRetryDelayMs: 0,
    maxRetries: 1,
  })[Symbol.asyncIterator]()
  const received = []
  try {
    for (let index = 0; index < 6; index++) {
      const next = await nextWithTimeout(iterator)
      if (next.done) break
      received.push(next.value)
      if (next.value.event === 'event' && next.value.data.sequence === 2) break
    }
    assert.deepEqual(received.filter(frame => frame.event === 'event').map(frame => frame.data.sequence), [1, 2])
    assert.equal(firstSignal.aborted, true, 'the per-connection request must be aborted when its stream goes silent')
    assert.equal(calls.length, 2)
    assert.match(calls[1].url, /after=1$/, 'reconnect must resume after the last delivered durable sequence')
  } finally {
    await iterator.return().catch(() => {})
  }
})

test('14I idleTimeoutMs zero preserves an explicitly unbounded quiet stream read', async () => {
  let timer
  const encoder = new TextEncoder()
  const fakeFetch = async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('event: ready\ndata: {"replayAfter":0}\n\n'))
      timer = setTimeout(() => {
        controller.enqueue(encoder.encode('event: event\ndata: {"durable":true,"sequence":1,"eventId":"e1"}\n\n'))
        controller.close()
      }, 35)
    },
    cancel() { clearTimeout(timer) },
  }), { headers: { 'content-type': 'text/event-stream' } })
  const client = new TermAgentClient({ baseUrl: 'http://example.test', fetch: fakeFetch })
  const frames = []
  for await (const frame of client.streamEvents('s', 0, { idleTimeoutMs: 0, maxRetries: 0 })) frames.push(frame)
  assert.deepEqual(frames.map(frame => frame.event), ['ready', 'event'])
})

test('14I ready-only reconnects cannot reset the consecutive retry budget', async () => {
  let calls = 0
  const fakeFetch = async (_url, init = {}) => {
    calls++
    return openEndedSseResponse([
      { event: 'ready', data: { replayAfter: 0 } },
    ], init.signal)
  }
  const client = new TermAgentClient({ baseUrl: 'http://example.test', fetch: fakeFetch })
  const frames = []
  for await (const frame of client.streamEvents('s', 0, {
    idleTimeoutMs: 12,
    initialRetryDelayMs: 0,
    maxRetries: 2,
  })) frames.push(frame)

  assert.equal(calls, 3, 'maxRetries counts consecutive reconnects, not successful HTTP handshakes')
  assert.deepEqual(frames.map(frame => frame.event), ['ready', 'ready', 'ready'])
})

test('14I heartbeat frames keep a healthy but otherwise quiet SSE stream alive', async () => {
  let calls = 0
  const fakeFetch = async () => {
    calls++
    const encoder = new TextEncoder()
    const timers = []
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('event: ready\ndata: {"replayAfter":0}\n\n'))
        timers.push(setTimeout(() => controller.enqueue(encoder.encode('event: heartbeat\ndata: {"timestamp":1}\n\n')), 12))
        timers.push(setTimeout(() => controller.enqueue(encoder.encode('event: event\ndata: {"durable":true,"sequence":1,"eventId":"e1"}\n\n')), 30))
        timers.push(setTimeout(() => controller.close(), 38))
      },
      cancel() { for (const timer of timers) clearTimeout(timer) },
    })
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  }
  const client = new TermAgentClient({ baseUrl: 'http://example.test', fetch: fakeFetch })
  const frames = []
  for await (const frame of client.streamEvents('s', 0, {
    idleTimeoutMs: 24,
    maxRetries: 0,
  })) frames.push(frame)
  assert.deepEqual(frames.map(frame => frame.event), ['ready', 'heartbeat', 'event'])
  assert.equal(calls, 1, 'a heartbeat received before the idle deadline must reset the watchdog')
})

test('14I applies the same silent-stream watchdog to task event subscriptions', async () => {
  const calls = []
  let firstSignal
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    if (calls.length === 1) {
      firstSignal = init.signal
      return openEndedSseResponse([
        { event: 'ready', data: { replayAfter: 3 } },
        { event: 'event', data: { seq: 4, type: 'task.progress' } },
      ], init.signal)
    }
    return sseResponse([
      { event: 'ready', data: { replayAfter: 4 } },
      { event: 'event', data: { seq: 5, type: 'task.completed' } },
    ])
  }
  const client = new TermAgentClient({ baseUrl: 'http://example.test', fetch: fakeFetch })
  const iterator = client.streamTaskEvents('task-1', 3, {
    idleTimeoutMs: 35,
    initialRetryDelayMs: 0,
    maxRetries: 1,
  })[Symbol.asyncIterator]()
  const received = []
  try {
    for (let index = 0; index < 6; index++) {
      const next = await nextWithTimeout(iterator)
      if (next.done) break
      received.push(next.value)
      if (next.value.event === 'event' && next.value.data.seq === 5) break
    }
    assert.deepEqual(received.filter(frame => frame.event === 'event').map(frame => frame.data.seq), [4, 5])
    assert.equal(firstSignal.aborted, true)
    assert.equal(calls.length, 2)
    assert.match(calls[1].url, /after=4$/)
  } finally {
    await iterator.return().catch(() => {})
  }
})

test('14I two attached clients converge across disconnect and server restart using durable replay', async () => {
  const f = await createFixture()
  let restartedServer
  const firstAbort = new AbortController()
  const secondAbort = new AbortController()
  let firstIterator
  let secondIterator
  try {
    const firstClient = f.client('web-peer')
    const secondClient = f.client('terminal-peer')
    const startAt = await f.store.currentSequence(f.sessionId)
    firstIterator = firstClient.streamEvents(f.sessionId, startAt, { signal: firstAbort.signal, reconnect: false })[Symbol.asyncIterator]()
    secondIterator = secondClient.streamEvents(f.sessionId, startAt, { signal: secondAbort.signal, reconnect: true, initialRetryDelayMs: 10 })[Symbol.asyncIterator]()
    assert.equal((await nextWithTimeout(firstIterator)).value.event, 'ready')
    assert.equal((await nextWithTimeout(secondIterator)).value.event, 'ready')
    await waitForSubscriberCount(f.events, f.sessionId, 2)

    const running = await f.store.append(f.sessionId, { type: 'tool.call', ts: Date.now(), data: {
      sessionId: f.sessionId, turnId: 'turn-concurrent', callId: 'call-concurrent', name: 'read_file',
      argumentsRaw: '{"path":"README.md"}', parsedArguments: { path: 'README.md' }, state: 'running', startedAt: Date.now(),
    } })
    const isRunning = frame => frame.event === 'event' && frame.data.kind === 'session.tool.called' && frame.data.payload.callId === 'call-concurrent'
    const [firstRunning, secondRunning] = await Promise.all([
      readUntil(firstIterator, isRunning),
      readUntil(secondIterator, isRunning),
    ])
    assert.equal(firstRunning.data.sequence, running.sequence)
    assert.equal(secondRunning.data.sequence, running.sequence)

    firstAbort.abort()
    await firstIterator.return().catch(() => {})
    await waitForSubscriberCount(f.events, f.sessionId, 1)

    const completed = await f.store.append(f.sessionId, { type: 'tool.call', ts: Date.now(), data: {
      sessionId: f.sessionId, turnId: 'turn-concurrent', callId: 'call-concurrent', name: 'read_file',
      argumentsRaw: '{"path":"README.md"}', parsedArguments: { path: 'README.md' }, state: 'completed', endedAt: Date.now(),
    } })
    await f.store.appendMessage(f.sessionId, { role: 'tool', tool_call_id: 'call-concurrent', name: 'read_file', content: 'README contents' })
    const toolResultSequence = await f.store.currentSequence(f.sessionId)
    const isCompleted = frame => frame.event === 'event' && frame.data?.sequence === completed.sequence
    const isToolResult = frame => frame.event === 'event' && frame.data?.sequence === toolResultSequence
    const [secondCompleted, secondToolResult] = await Promise.all([
      readUntil(secondIterator, isCompleted),
      readUntil(secondIterator, isToolResult),
    ])
    assert.deepEqual([secondCompleted.data.sequence, secondToolResult.data.sequence], [running.sequence + 1, running.sequence + 2])

    const port = f.server.address().port
    await closeServer(f.server)

    // Recreate the daemon-owned bus/store against the same durable session log.
    // Writes between daemon instances use a detached store to model worker commits.
    const detachedStore = new SessionStore(f.sessionsRoot)
    const afterRestart = await detachedStore.append(f.sessionId, { type: 'verification', ts: Date.now(), data: {
      label: 'Restart recovery verification', status: 'passed',
    } })
    await detachedStore.appendMessage(f.sessionId, { role: 'assistant', content: 'Recovered after daemon restart.' })
    const afterRestartMessageSequence = await detachedStore.currentSequence(f.sessionId)
    const restartedEvents = new SessionEventBus()
    const restartedStore = new SessionStore(f.sessionsRoot, restartedEvents)
    restartedServer = await startServer(fakeRuntime(restartedStore, restartedEvents, f.root), {
      host: '127.0.0.1', port, token: 'stream-recovery-token',
    })

    // The original connected peer must notice the dead socket, reconnect to the
    // same daemon address, and replay every durable event written while it was down.
    const restartedReady = await readUntil(secondIterator, frame =>
      frame.event === 'ready' && frame.data?.replayAfter === toolResultSequence)
    assert.equal(restartedReady.data.replayAfter, toolResultSequence)
    const replayed = []
    while (replayed.length < 2) {
      const next = await nextWithTimeout(secondIterator)
      if (next.done) break
      if (next.value.event === 'event') replayed.push(next.value.data)
    }
    assert.deepEqual(replayed.map(event => event.sequence), [afterRestart.sequence, afterRestartMessageSequence])
    assert.deepEqual(replayed.map(event => event.kind), [
      'session.verification.completed', 'session.message.assistant',
    ])
    assert.equal(new Set(replayed.map(event => event.sequence)).size, replayed.length, 'replay must not duplicate durable sequence numbers')
  } finally {
    firstAbort.abort()
    secondAbort.abort()
    await firstIterator?.return().catch(() => {})
    await secondIterator?.return().catch(() => {})
    if (restartedServer) await closeServer(restartedServer)
    await f.close()
  }
})
