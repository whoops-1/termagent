import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  deriveEvidence,
  renderActivityMarkup,
  renderFilesView,
  renderPlanMarkup,
  renderQueueMarkup,
} from '../web/app/session-panels.js'

const read = relative => readFile(new URL(relative, import.meta.url), 'utf8')

test('14I Web View defines every production panel renderer invoked during session initialization', async () => {
  const app = await read('../web/app/app.js')
  for (const name of ['renderPlan', 'renderActivity', 'renderEvidence', 'renderQueue', 'renderFiles']) {
    assert.match(app, new RegExp(`function ${name}\\s*\\(`), `${name} must have a production implementation`)
  }
  assert.match(app, /from '\.\/session-panels\.js'/)
  assert.match(app, /renderPlan\(\);[\s\S]*renderActivity\(\);[\s\S]*renderEvidence\(\);[\s\S]*renderQueue\(\);[\s\S]*renderFiles\(\);/)
})

test('14I Web View plan projection covers pending/current/completed steps and paused state', () => {
  const projection = renderPlanMarkup([
    { id: 'a', task: 'Inspect workspace', status: 'done' },
    { id: 'b', task: 'Run tests <safe>', status: 'in_progress' },
    { id: 'c', task: 'Report', status: 'pending' },
  ], 'stopped')
  assert.equal(projection.paused, true)
  assert.match(projection.html, /data-s="done"/)
  assert.match(projection.html, /data-s="current"/)
  assert.match(projection.html, /data-s="todo"/)
  assert.match(projection.html, /Run tests &lt;safe&gt;/)
})

test('14I Web View activity projection escapes tool labels and keeps newest activity at the end', () => {
  const html = renderActivityMarkup([
    { title: 'Newest', sub: 'finished', at: 190_000, s: 'done' },
    { title: '<script>older</script>', sub: 'started', at: 100_000, s: 'running' },
  ], 200_000)
  assert.ok(html.indexOf('&lt;script&gt;older&lt;/script&gt;') < html.indexOf('Newest'))
  assert.match(html, /data-s="running"/)
  assert.match(html, /data-s="done"/)
  assert.doesNotMatch(html, /<script>/)
})

test('14I Web View evidence counts stable call IDs once and projects workspace/tasks/cursor/context', () => {
  const evidence = deriveEvidence({
    messages: [{ role: 'assistant', tool_calls: [{ id: 'call-a' }, { id: 'call-b' }] }],
    toolLifecycle: new Map([['call-a', {}], ['call-c', {}]]),
    liveToolCalls: new Map([['call-c', {}], ['call-d', {}]]),
    tasks: [{ status: 'running' }, { status: 'queued' }, { status: 'completed' }],
    cwd: '/data/data/com.termux/files/home/project',
    cursor: 42,
    context: { tokens: 12_500, limit: 100_000 },
  })
  assert.equal(evidence.toolCalls, 4)
  assert.equal(evidence.workspace, '…/home/project')
  assert.equal(evidence.tasks, '2 active')
  assert.equal(evidence.sequence, 'seq 42')
  assert.equal(evidence.context, '13k / 100k · 13%')
})

test('14I Web View queue projection includes only active prompts and supports cancellation', () => {
  const html = renderQueueMarkup([
    { id: 'q1', status: 'queued', position: 1, content: 'First prompt' },
    { id: 'q2', status: 'executing', position: 0, content: 'Current prompt' },
    { id: 'q3', status: 'completed', position: 2, content: 'Old prompt' },
  ])
  assert.match(html, /Queued/)
  assert.match(html, /First prompt/)
  assert.match(html, /data-action="cancel-queue" data-queue-id="q1"/)
  assert.doesNotMatch(html, /Old prompt/)
  assert.equal(renderQueueMarkup([{ id: 'q3', status: 'completed', content: 'done' }]), '')
})

test('14I Web View file panels project safe changed/read files and bounded diff output', () => {
  const view = renderFilesView({
    text: 'diff --git a/src/a.ts b/src/a.ts\n+safe',
    files: [{ path: 'src/<a>.ts', additions: 2, deletions: 1 }],
  }, new Map([
    ['src/read.ts', { path: 'src/read.ts', status: 'Read', time: 1 }],
    ['src/write.ts', { path: 'src/write.ts', status: 'Changed', time: 2 }],
  ]))
  assert.match(view.changedHtml, /src\/&lt;a&gt;\.ts/)
  assert.match(view.changedHtml, /\+2 \/ −1/)
  assert.match(view.readHtml, /src\/write\.ts/)
  assert.match(view.readHtml, /src\/read\.ts/)
  assert.equal(view.hasChanges, true)
  assert.match(view.diffText, /diff --git/)
})

test('14I Web View serves the new panel module as a first-party JavaScript asset', async () => {
  const http = await read('../src/server/http.ts')
  const app = await read('../web/app/app.js')
  assert.match(http, /\['\/session-panels\.js', \{ file: path\.resolve\(SERVER_DIR, '\.\.\/\.\.\/web\/app\/session-panels\.js'/)
  assert.match(app, /from '\.\/session-panels\.js'/)
})
