import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { TermAgentClient } from '../dist/client/client.js'
import { SessionEventBus } from '../dist/session/event-bus.js'
import { SessionStore } from '../dist/session/store.js'
import { toLiveEventEnvelope } from '../dist/protocol/session-events.js'
import { startServer, writeSse } from '../dist/server/http.js'

async function nextWithTimeout(iterator, timeoutMs = 4_000) {
  let timer
  try {
    return await Promise.race([
      iterator.next(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for SSE frame after ${timeoutMs}ms`)), timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function waitForSubscriberCount(events, sessionId, expected, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs
  while (events.subscriberCount(sessionId) !== expected) {
    if (Date.now() >= deadline) {
      throw new Error(`Expected ${expected} SSE subscribers, found ${events.subscriberCount(sessionId)}`)
    }
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

async function readDurableEvents(iterator, count) {
  const received = []
  while (received.length < count) {
    const next = await nextWithTimeout(iterator)
    if (next.done) throw new Error('SSE stream ended before the expected durable event batch arrived')
    if (next.value.event === 'event' && next.value.data?.durable === true) received.push(next.value.data)
  }
  return received
}

async function closeServer(server) {
  server.closeAllConnections?.()
  if (!server.listening) return
  await new Promise(resolve => server.close(() => resolve()))
}

async function createFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-14i-sse-fanout-'))
  const sessionsRoot = path.join(root, 'sessions')
  const events = new SessionEventBus()
  const store = new SessionStore(sessionsRoot, events)
  const sessionId = 'sse-fanout-session'
  await store.append(sessionId, {
    type: 'meta',
    ts: Date.now(),
    data: { id: sessionId, cwd: root, model: 'test-model', created: Date.now(), updated: Date.now() },
  })
  const runtime = {
    cwd: root,
    cfg: { maxOutputBytes: 100_000, providers: {}, routing: {}, smartRouting: {} },
    store,
    events,
    tasks: { history: async () => [], list: async () => [], get: async () => undefined },
    mcp: { clients: [] },
    customCommands: [],
    customAgents: [],
    skills: [],
    registry: { list: () => [] },
    getProvider: () => ({ id: 'test', model: 'test-model' }),
    isRunning: () => false,
    contextSnapshot: async id => ({ sessionId: id, tokens: 0, limit: 12_000, remaining: 12_000, utilization: 0 }),
    async runPrompt() { return '' },
  }
  const server = await startServer(runtime, { host: '127.0.0.1', port: 0, token: 'sse-fanout-token' })
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  return {
    root,
    events,
    store,
    sessionId,
    server,
    baseUrl,
    client: clientId => new TermAgentClient({ baseUrl, token: 'sse-fanout-token', clientId }),
    async close() {
      await closeServer(server)
      await rm(root, { recursive: true, force: true })
    },
  }
}

test('14I a stalled SSE writer is closed after a bounded drain wait', async () => {
  class SlowResponse extends EventEmitter {
    writableEnded = false
    destroyed = false
    frames = []
    write(frame) {
      this.frames.push(frame)
      return false
    }
    destroy() {
      this.destroyed = true
      this.emit('close')
      return this
    }
  }

  const response = new SlowResponse()
  const startedAt = Date.now()
  const written = await writeSse(response, 'event', { sequence: 7 }, 15)
  assert.equal(written, false)
  assert.equal(response.destroyed, true, 'the server must retire a peer that never drains')
  assert.equal(response.frames.length, 1)
  assert.ok(Date.now() - startedAt < 1_000, 'the timeout must be bounded')
  assert.equal(response.listenerCount('drain'), 0)
  assert.equal(response.listenerCount('close'), 0)
  assert.equal(response.listenerCount('error'), 0)
})

test('14I one slow live-event subscriber cannot block a healthy subscriber', () => {
  const events = new SessionEventBus()
  const slow = events.subscribe('isolated-live-session')
  const healthy = events.subscribe('isolated-live-session')
  const deliveredToHealthy = []
  try {
    for (let index = 0; index < 200; index++) {
      events.publishLive(toLiveEventEnvelope(
        'isolated-live-session',
        `live-${index}`,
        'session.text.delta',
        { streamId: `stream-${index}`, delta: `delta-${index}` },
      ))
      const batch = healthy.drainLiveWithGap()
      assert.equal(batch.overflowed, false)
      deliveredToHealthy.push(...batch.events)
    }

    const slowBatch = slow.drainLiveWithGap()
    assert.equal(deliveredToHealthy.length, 200)
    assert.deepEqual(deliveredToHealthy.map(event => event.eventId), Array.from({ length: 200 }, (_, index) => `live-${index}`))
    assert.equal(slowBatch.overflowed, true)
    assert.equal(slowBatch.events.length, 128, 'the slow subscriber remains within its fixed per-client buffer')
    assert.deepEqual(slowBatch.events.map(event => event.eventId), Array.from({ length: 128 }, (_, index) => `live-${index + 72}`))
    assert.equal(events.subscriberCount('isolated-live-session'), 2)
  } finally {
    slow.close()
    healthy.close()
  }
  assert.equal(events.subscriberCount(), 0)
})

test('14I twelve simultaneous HTTP clients receive identical ordered durable fan-out', async () => {
  const fixture = await createFixture()
  const peerCount = 12
  const eventCount = 32
  const aborts = Array.from({ length: peerCount }, () => new AbortController())
  const iterators = []
  try {
    const startAt = await fixture.store.currentSequence(fixture.sessionId)
    for (let index = 0; index < peerCount; index++) {
      const client = fixture.client(`fanout-peer-${index}`)
      iterators.push(client.streamEvents(fixture.sessionId, startAt, {
        signal: aborts[index].signal,
        reconnect: false,
        idleTimeoutMs: 0,
      })[Symbol.asyncIterator]())
    }

    const ready = await Promise.all(iterators.map(iterator => nextWithTimeout(iterator)))
    assert.equal(ready.every(result => !result.done && result.value.event === 'ready'), true)
    await waitForSubscriberCount(fixture.events, fixture.sessionId, peerCount)

    for (let index = 0; index < eventCount; index++) {
      await fixture.store.append(fixture.sessionId, {
        type: 'verification',
        ts: Date.now(),
        data: { label: `fanout-${index}`, status: 'passed' },
      })
    }

    const receivedByPeer = await Promise.all(iterators.map(iterator => readDurableEvents(iterator, eventCount)))
    const expectedSequences = Array.from({ length: eventCount }, (_, index) => startAt + index + 1)
    for (const [index, received] of receivedByPeer.entries()) {
      assert.deepEqual(received.map(event => event.sequence), expectedSequences, `peer ${index} must receive every sequence exactly once and in order`)
      assert.deepEqual(received.map(event => event.payload.label), Array.from({ length: eventCount }, (_, eventIndex) => `fanout-${eventIndex}`))
    }
  } finally {
    for (const abort of aborts) abort.abort()
    await Promise.all(iterators.map(iterator => iterator.return().catch(() => {})))
    await waitForSubscriberCount(fixture.events, fixture.sessionId, 0).catch(() => {})
    await fixture.close()
  }
})
