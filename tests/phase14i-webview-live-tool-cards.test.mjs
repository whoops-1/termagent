import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { SessionEventBus } from '../dist/session/event-bus.js'
import { SessionStore } from '../dist/session/store.js'
import { startServer } from '../dist/server/http.js'
import { TermAgentClient } from '../dist/client/client.js'
import { toLiveEventEnvelope } from '../dist/protocol/session-events.js'
import { CommandLedger } from '../dist/interaction/ledger.js'
import { planLiveTranscriptPlacement, projectTransientToolCalls, toolCallVisualStatus, upsertLiveToolCall } from '../web/app/tool-transcript.js'
import { renderToolDiffMarkup } from '../web/app/tool-diffs.js'

async function tempRoot() {
  return mkdtemp(path.join(os.tmpdir(), 'termagent-phase14i-tool-cards-'))
}

function fakeRuntime(store, events, cwd) {
  return {
    cwd,
    cfg: { maxOutputBytes: 100000, providers: {}, routing: {}, smartRouting: {} },
    store,
    ledger: new CommandLedger(store),
    events,
    tasks: { history: async () => [], list: async () => [], get: async () => undefined },
    mcp: { clients: [] },
    customCommands: [], customAgents: [], skills: [],
    registry: { list: () => [] },
    getProvider: () => ({ id: 'test', model: 'test-model' }),
    isRunning: () => false,
    contextSnapshot: async sessionId => ({ sessionId, tokens: 0, limit: 12000, remaining: 12000, utilization: 0 }),
    async runPrompt() { return '' },
  }
}

async function fixture() {
  const root = await tempRoot()
  const events = new SessionEventBus()
  const store = new SessionStore(path.join(root, 'sessions'), events)
  const sessionId = 'live-tool-card-session'
  await store.append(sessionId, {
    type: 'meta', ts: Date.now(),
    data: { id: sessionId, cwd: root, model: 'test-model', created: Date.now(), updated: Date.now() },
  })
  const server = await startServer(fakeRuntime(store, events, root), { host: '127.0.0.1', port: 0, token: 'tool-card-token' })
  const client = new TermAgentClient({ baseUrl: `http://127.0.0.1:${server.address().port}`, token: 'tool-card-token', clientId: 'tool-card-test' })
  return {
    root, events, store, sessionId, server, client,
    async close() {
      server.closeAllConnections?.()
      await new Promise(resolve => server.close(resolve))
      await rm(root, { recursive: true, force: true })
    },
  }
}

async function nextWithTimeout(iterator, timeoutMs = 2000) {
  let timer
  try {
    return await Promise.race([
      iterator.next(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out waiting for SSE frame')), timeoutMs) }),
    ])
  } finally { clearTimeout(timer) }
}

function applyDurableToolEvent(map, event) {
  if (event?.durable !== true || !['session.tool.called', 'session.tool.started', 'session.tool.completed', 'session.tool.failed'].includes(event.kind)) return map
  return upsertLiveToolCall(map, event.payload, { now: Number(event.timestamp || Date.now()) })
}

test('14I Web View projects a tool card immediately from foreground tool_start and updates the same card at tool_end', () => {
  let live = new Map()
  live = upsertLiveToolCall(live, { callId: 'call-live-1', name: 'read_file', args: { path: 'src/index.ts' } }, { state: 'running', now: 10 })
  assert.equal(live.size, 1)
  let visible = projectTransientToolCalls([], live)
  assert.equal(visible.length, 1)
  assert.equal(visible[0].name, 'read_file')
  assert.deepEqual(JSON.parse(visible[0].argumentsRaw), { path: 'src/index.ts' })
  assert.equal(toolCallVisualStatus(visible[0]), 'running')

  live = upsertLiveToolCall(live, {
    callId: 'call-live-1', name: 'read_file', output: 'file contents',
    metadata: { toolLifecycle: { callId: 'call-live-1', state: 'completed', outcome: 'success' } },
  }, { state: 'completed', output: 'file contents', now: 20 })
  visible = projectTransientToolCalls([], live)
  assert.equal(live.size, 1, 'tool_end must update the existing card, not append another')
  assert.equal(visible.length, 1)
  assert.equal(visible[0].output, 'file contents')
  assert.equal(toolCallVisualStatus(visible[0], true), 'done')
})

test('14I Web View retains arguments and error status when output is attached', () => {
  let live = upsertLiveToolCall(new Map(), {
    callId: 'call-error-1', name: 'bash', argumentsRaw: '{"command":"exit 1"}', parsedArguments: { command: 'exit 1' }, state: 'running',
  }, { now: 10 })
  live = upsertLiveToolCall(live, {
    callId: 'call-error-1', name: 'bash', output: 'ERROR: command failed',
    metadata: { toolLifecycle: { callId: 'call-error-1', state: 'error', outcome: 'error' } },
  }, { state: 'error', output: 'ERROR: command failed', now: 20 })
  const [visible] = projectTransientToolCalls([], live)
  assert.equal(visible.argumentsRaw, '{"command":"exit 1"}')
  assert.equal(visible.output, 'ERROR: command failed')
  assert.equal(toolCallVisualStatus(visible, true), 'error', 'an error must not become a success because it has output')
})

test('14I Web View bounds transient tool state and does not regress terminal lifecycle', () => {
  let live = new Map()
  live = upsertLiveToolCall(live, { callId: 'call-bound-1', name: 'bash', args: { command: 'pwd' }, state: 'completed' }, { now: 1 })
  live = upsertLiveToolCall(live, { callId: 'call-bound-1', name: 'bash', state: 'running' }, { now: 2 })
  assert.equal(live.get('call-bound-1').state, 'completed', 'late running frames cannot regress a terminal call')
  for (let index = 0; index < 140; index++) {
    live = upsertLiveToolCall(live, { callId: `call-bound-${index + 2}`, name: 'read_file', args: { path: `file-${index}.txt` } }, { state: 'running', now: index + 3 })
  }
  assert.equal(live.size, 128, 'transient tool projections have a hard memory bound')
  assert.ok(live.has('call-bound-141'))

  // Capacity pressure must not discard the terminal event currently being merged.
  live = new Map(Array.from({ length: 128 }, (_, index) => [`running-${index}`, { id: `running-${index}`, state: 'running' }]))
  live = upsertLiveToolCall(live, { callId: 'latest-terminal', name: 'bash', state: 'error' }, { now: 500 })
  assert.equal(live.size, 128)
  assert.equal(live.get('latest-terminal').state, 'error')
})

test('14I Web View converges live lifecycle updates with snapshot messages without duplicate cards', () => {
  const call = { id: 'call-converge-1', function: { name: 'grep', arguments: '{"pattern":"TODO"}' } }
  let live = new Map()
  live = applyDurableToolEvent(live, {
    durable: true, kind: 'session.tool.called', timestamp: 100,
    payload: { callId: call.id, name: 'grep', argumentsRaw: call.function.arguments, parsedArguments: { pattern: 'TODO' }, state: 'pending' },
  })
  live = applyDurableToolEvent(live, {
    durable: true, kind: 'session.tool.called', timestamp: 110,
    payload: { callId: call.id, name: 'grep', argumentsRaw: call.function.arguments, parsedArguments: { pattern: 'TODO' }, state: 'running' },
  })
  assert.equal(projectTransientToolCalls([], live).length, 1)
  live = applyDurableToolEvent(live, {
    durable: true, kind: 'session.tool.called', timestamp: 120,
    payload: { callId: call.id, name: 'grep', argumentsRaw: call.function.arguments, parsedArguments: { pattern: 'TODO' }, state: 'completed', outputReference: 'tool-output://call-converge-1' },
  })
  assert.equal(projectTransientToolCalls([], live).length, 1, 'pending/running/completed records update one stable call ID')

  const snapshotMessages = [
    { role: 'assistant', content: null, tool_calls: [call] },
    { role: 'tool', tool_call_id: call.id, name: 'grep', content: 'src/file.ts:1: TODO' },
  ]
  assert.equal(projectTransientToolCalls(snapshotMessages, live).length, 0, 'the canonical snapshot replaces the transient projection')
  const reconnected = new Map()
  for (const event of [
    { durable: true, kind: 'session.tool.called', timestamp: 100, payload: { callId: call.id, name: 'grep', argumentsRaw: call.function.arguments, state: 'pending' } },
    { durable: true, kind: 'session.tool.called', timestamp: 110, payload: { callId: call.id, name: 'grep', argumentsRaw: call.function.arguments, state: 'running' } },
    { durable: true, kind: 'session.tool.called', timestamp: 120, payload: { callId: call.id, name: 'grep', argumentsRaw: call.function.arguments, state: 'completed' } },
  ]) reconnected.set('unused', applyDurableToolEvent(reconnected.get('unused') || new Map(), event))
  const replayed = reconnected.get('unused')
  assert.equal(replayed.size, 1, 'durable replay is idempotent by tool call ID')
  assert.equal(replayed.get(call.id).state, 'completed')
  assert.equal(projectTransientToolCalls(snapshotMessages, replayed).length, 0)
})

test('14I Web View authenticated SSE replays tool lifecycle through disconnect and reconnect', async () => {
  const f = await fixture()
  let abort = new AbortController()
  let iterator = f.client.streamEvents(f.sessionId, 0, { signal: abort.signal, reconnect: false })[Symbol.asyncIterator]()
  try {
    await f.store.appendMessage(f.sessionId, {
      role: 'assistant', content: null,
      tool_calls: [{ id: 'call-stream-1', type: 'function', function: { name: 'read_file', arguments: '{"path":"README.md"}' } }],
    })
    await f.store.append(f.sessionId, { type: 'tool.call', ts: Date.now(), data: {
      sessionId: f.sessionId, turnId: 'turn-stream-1', callId: 'call-stream-1', name: 'read_file',
      argumentsRaw: '{"path":"README.md"}', parsedArguments: { path: 'README.md' }, state: 'running', startedAt: Date.now(),
    } })
    let ready = false
    let live = new Map()
    const deadline = Date.now() + 2500
    while (Date.now() < deadline) {
      const frame = await nextWithTimeout(iterator)
      if (frame.done) break
      if (frame.value.event === 'ready') ready = true
      if (frame.value.event === 'event') {
        live = applyDurableToolEvent(live, frame.value.data)
        if (live.get('call-stream-1')?.state === 'running') break
      }
    }
    assert.equal(ready, true)
    assert.equal(projectTransientToolCalls([], live).length, 1, 'running tool card is reconstructible before a refreshed message snapshot')
    const cursor = Number(live.get('call-stream-1') ? (await f.store.currentSequence(f.sessionId)) : 0)

    abort.abort()
    await iterator.return().catch(() => {})
    await f.store.append(f.sessionId, { type: 'tool.call', ts: Date.now(), data: {
      sessionId: f.sessionId, turnId: 'turn-stream-1', callId: 'call-stream-1', name: 'read_file',
      argumentsRaw: '{"path":"README.md"}', parsedArguments: { path: 'README.md' }, state: 'completed', endedAt: Date.now(),
    } })
    await f.store.appendMessage(f.sessionId, { role: 'tool', tool_call_id: 'call-stream-1', name: 'read_file', content: 'README contents' })

    abort = new AbortController()
    iterator = f.client.streamEvents(f.sessionId, cursor - 1, { signal: abort.signal, reconnect: false })[Symbol.asyncIterator]()
    let replayed = new Map()
    let terminalSeen = false
    const reconnectDeadline = Date.now() + 2500
    while (Date.now() < reconnectDeadline) {
      const frame = await nextWithTimeout(iterator)
      if (frame.done) break
      if (frame.value.event === 'event') {
        replayed = applyDurableToolEvent(replayed, frame.value.data)
        if (replayed.get('call-stream-1')?.state === 'completed') { terminalSeen = true; break }
      }
    }
    assert.equal(terminalSeen, true, 'reconnect replays the terminal lifecycle event from the durable cursor')
    assert.equal(replayed.size, 1, 'replay does not create a duplicate tool card')
    assert.equal(replayed.get('call-stream-1').state, 'completed')
    const snapshot = await f.client.getSnapshot(f.sessionId)
    assert.equal(snapshot.state.messages.filter(message => message.role === 'assistant').flatMap(message => message.tool_calls || []).filter(call => call.id === 'call-stream-1').length, 1)
    assert.equal(projectTransientToolCalls(snapshot.state.messages, replayed).length, 0, 'snapshot state wins over the transient replay projection')
  } finally {
    abort.abort()
    await iterator.return().catch(() => {})
    await f.close()
  }
})


test('14I Web View receives independent live tool-start events over the session EventBus', async () => {
  const f = await fixture()
  const abort = new AbortController()
  const iterator = f.client.streamEvents(f.sessionId, 0, { signal: abort.signal, reconnect: false })[Symbol.asyncIterator]()
  try {
    let ready = false
    const readyDeadline = Date.now() + 2000
    while (Date.now() < readyDeadline) {
      const frame = await nextWithTimeout(iterator)
      if (frame.done) break
      if (frame.value.event === 'ready') { ready = true; break }
    }
    assert.equal(ready, true)

    f.events.publishLive(toLiveEventEnvelope(f.sessionId, 'live-tool-start-1', 'runtime.activity.changed', {
      state: 'tool', phase: 'started', name: 'parallel_agents', callId: 'call-parallel-live',
      args: { tasks: [{ paths: ['stories/a.txt'] }, { paths: ['stories/b.txt'] }] },
    }))

    let live = new Map()
    let received = false
    const deadline = Date.now() + 1000
    while (Date.now() < deadline) {
      const frame = await nextWithTimeout(iterator)
      if (frame.done) break
      if (frame.value.event !== 'live') continue
      const event = frame.value.data
      if (event?.kind !== 'runtime.activity.changed' || event.payload?.callId !== 'call-parallel-live') continue
      live = upsertLiveToolCall(live, event.payload, { state: 'running', now: Number(event.timestamp || Date.now()) })
      received = true
      break
    }
    assert.equal(received, true, 'the live EventBus path must carry tool-start before the prompt finishes')
    const [card] = projectTransientToolCalls([], live)
    assert.equal(card.name, 'parallel_agents')
    assert.equal(card.state, 'running')
    assert.deepEqual(JSON.parse(card.argumentsRaw).tasks.map(task => task.paths[0]), ['stories/a.txt', 'stories/b.txt'])
  } finally {
    abort.abort()
    await iterator.return().catch(() => {})
    await f.close()
  }
})

test('14I Web View observes detached-process permission events within the durable poll budget', async () => {
  const f = await fixture()
  const detachedStore = new SessionStore(path.join(f.root, 'sessions')) // deliberately no shared EventBus
  const abort = new AbortController()
  const iterator = f.client.streamEvents(f.sessionId, 0, { signal: abort.signal, reconnect: false })[Symbol.asyncIterator]()
  try {
    let ready = false
    const readyDeadline = Date.now() + 2000
    while (Date.now() < readyDeadline) {
      const frame = await nextWithTimeout(iterator)
      if (frame.done) break
      if (frame.value.event === 'ready') { ready = true; break }
    }
    assert.equal(ready, true)

    const started = Date.now()
    await detachedStore.append(f.sessionId, { type: 'permission.asked', ts: started, data: {
      requestId: 'perm-detached-latency', tool: 'write_file', action: 'edit', resources: ['stories/a.txt'], createdAt: started,
    } })
    let elapsed = -1
    let received = false
    const deadline = Date.now() + 900
    while (Date.now() < deadline) {
      const frame = await nextWithTimeout(iterator)
      if (frame.done) break
      if (frame.value.event !== 'event') continue
      const event = frame.value.data
      if (event?.kind === 'session.permission.asked' && event.payload?.requestId === 'perm-detached-latency') {
        elapsed = Date.now() - started
        received = true
        break
      }
    }
    assert.equal(received, true, 'detached worker events must not wait for the old one-second poll interval')
    assert.ok(elapsed >= 0 && elapsed < 900, `permission event delivery took ${elapsed} ms`)
  } finally {
    abort.abort()
    await iterator.return().catch(() => {})
    await f.close()
  }
})


test('14I Web View places a not-yet-persisted prompt after the complete previous transcript', () => {
  const messages = [
    { role: 'user', content: 'First prompt' },
    { role: 'assistant', content: 'First answer' },
    { role: 'user', content: 'Second previous prompt' },
    { role: 'assistant', content: 'Second previous answer' },
  ];
  const placement = planLiveTranscriptPlacement(messages, 'Third prompt', true);
  assert.deepEqual(placement.before, messages);
  assert.deepEqual(placement.after, []);
  assert.equal(placement.pendingPrompt, 'Third prompt');
  assert.equal(placement.pendingAfterCanonical, true);
  assert.equal(placement.liveAfterCanonical, true);
});

test('14I Web View anchors a live stream after its durable user prompt', () => {
  const messages = [
    { role: 'user', content: 'First prompt' },
    { role: 'assistant', content: 'First answer' },
    { role: 'user', content: 'Second prompt' },
    { role: 'assistant', content: 'partial second answer' },
  ];
  const placement = planLiveTranscriptPlacement(messages, 'Second prompt', true);
  assert.equal(placement.before.length, 3);
  assert.equal(placement.after.length, 1);
  assert.equal(placement.pendingAfterCanonical, false);
});

test('14I Web View keeps tool metadata and renders collapsible per-file diffs', () => {
  const metadata = { patch: { files: [{ resource: 'src/a.ts', type: 'update', additions: 1, deletions: 1, diff: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new' }] } };
  const live = upsertLiveToolCall(new Map(), { callId: 'edit-1', name: 'apply_patch', metadata }, { state: 'completed' });
  assert.equal(live.get('edit-1').metadata.patch.files[0].resource, 'src/a.ts');
  const html = renderToolDiffMarkup(live.get('edit-1').metadata);
  assert.match(html, /<details class="file-diff">/);
  assert.match(html, /src\/a\.ts/);
  assert.match(html, /diff-line-add/);
  assert.match(html, /diff-line-del/);
});

test('14I Web View renders a bounded creation preview from write_file metadata and arguments', () => {
  const html = renderToolDiffMarkup({ fileDiff: { path: 'new.txt', additions: 2, deletions: 0 }, mutation: { operation: 'create' } }, { path: 'new.txt', content: 'one\ntwo' });
  assert.match(html, /new\.txt/);
  assert.match(html, /\+one/);
  assert.match(html, /\+two/);
});

test('14I Web View permission decisions resolve the durable request through the authenticated API', async () => {
  const f = await fixture();
  try {
    for (const [requestId, decision] of [['web-permission-once', 'once'], ['web-permission-always', 'always'], ['web-permission-deny', 'deny']]) {
      await f.store.appendPermissionAsked(f.sessionId, { requestId, tool: 'write_file', action: 'edit', resources: ['notes.txt'] });
      await f.client.resolvePermission(f.sessionId, requestId, decision);
      const state = await f.store.getInteractionState(f.sessionId, requestId);
      assert.equal(state.status, 'resolved');
      assert.equal(state.resolution.decision, decision);
    }
    assert.equal((await f.store.pendingInteractions(f.sessionId)).length, 0);
    await f.store.appendQuestionAsked(f.sessionId, { requestId: 'web-question-answer', questions: [{ id: 'q1', question: 'Continue?', options: [{ label: 'Yes' }, { label: 'No' }] }] });
    await f.client.answerQuestion(f.sessionId, 'web-question-answer', [['Yes']]);
    assert.equal((await f.store.pendingInteractions(f.sessionId)).length, 0);
  } finally { await f.close(); }
});
