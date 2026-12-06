import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { mergePendingInteractions, projectInteractionEvent } from '../web/app/interaction-state.js'

test('14I Web View permission cards are projected directly from durable asked/resolved events', () => {
  const asked = projectInteractionEvent({
    kind: 'session.permission.asked', sessionId: 'parent-session', sequence: 41, timestamp: 100,
    payload: { requestId: 'perm-child-1', tool: 'write_file', toolCallId: 'call-1', action: 'edit', resources: ['stories/a.txt'], taskId: 'task-1', specialistRole: 'coder', originSessionId: 'child-session' },
  })
  assert.equal(asked.request.status, 'pending')
  assert.equal(asked.request.sessionId, 'parent-session')
  assert.equal(asked.request.specialistRole, 'coder')

  const overrides = new Map([[asked.requestId, { sequence: asked.sequence, request: asked.request }]])
  const pending = mergePendingInteractions([], 40, overrides)
  assert.equal(pending.length, 1, 'an overlapping stale snapshot cannot hide a new permission')

  const resolved = projectInteractionEvent({ kind: 'session.permission.resolved', sessionId: 'parent-session', sequence: 42, payload: { requestId: 'perm-child-1' } })
  overrides.set(resolved.requestId, { sequence: resolved.sequence, request: resolved.request })
  assert.deepEqual(mergePendingInteractions([asked.request], 41, overrides), [], 'resolution removes the card immediately, even if snapshot still reports it pending')
  assert.deepEqual(mergePendingInteractions([], 42, overrides), [], 'the override is safely retired once a snapshot catches up')
})

test('14I foreground prompt stream suppresses its parallel EventBus copy to preserve transcript order', async () => {
  const app = await readFile(new URL('../web/app/app.js', import.meta.url), 'utf8')
  assert.match(app, /if \(state\.promptStreamActive \|\| Date\.now\(\) < state\.promptStreamSuppressUntil\) return;/)
  assert.match(app, /promptStreamActive = true/)
  assert.match(app, /handlePromptStreamFrame\(frame, promptSessionId\)/)
})


test('14I Web View binds permission, question and tool-card controls to real delegated actions', async () => {
  const app = await readFile(new URL('../web/app/app.js', import.meta.url), 'utf8');
  assert.equal([...app.matchAll(/feed\.addEventListener\('click'/g)].length, 1, 'tool toggles must not be double-dispatched');
  assert.equal([...app.matchAll(/feed\.addEventListener\('submit'/g)].length, 1, 'question forms must have one delegated submit handler');
  assert.match(app, /resolvePermission\(state\.activeId, requestId, decision\)/);
  assert.match(app, /rejectQuestion\(state\.activeId, requestId\)/);
  assert.match(app, /feed\.addEventListener\('submit'/);
  assert.match(app, /answerQuestion\(state\.activeId, requestId, answers\)/);
  assert.match(app, /data-tool-toggle/);
});

test('14I Web View clears the previous transcript and shows a session loader before fetching a different session', async () => {
  const app = await readFile(new URL('../web/app/app.js', import.meta.url), 'utf8');
  assert.match(app, /state\.loadingSession = true/);
  assert.match(app, /state\.messages = \[\]/);
  assert.match(app, /if \(state\.loadingSession\)/);
  assert.match(app, /session-loading/);
  assert.match(app, /state\.loadingSession = false/);
  assert.doesNotMatch(app, /\$\('#feedEmpty'\)\.hidden = false/);
});

test('14I Web View reconciles the canonical snapshot after SSE reconnect before clearing the lost state', async () => {
  const app = await readFile(new URL('../web/app/app.js', import.meta.url), 'utf8');
  const ready = app.indexOf("if (frame.event === 'ready') {");
  const next = app.indexOf("} else if (frame.event === 'connection')", ready);
  assert.notEqual(ready, -1);
  assert.notEqual(next, -1);
  const branch = app.slice(ready, next);
  assert.match(branch, /if \(state\.connectionLost\)/);
  assert.match(branch, /await refreshCurrent\(\)/);
  assert.ok(branch.indexOf('await refreshCurrent()') < branch.indexOf('state.connectionLost = false'),
    'the UI must not report full recovery until the canonical snapshot has been reconciled');
  assert.match(branch, /Live connection restored, but session reconciliation failed/);
});
