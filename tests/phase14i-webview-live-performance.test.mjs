import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createFrameScheduler } from '../web/app/live-render-scheduler.js'
import { toggleExpandedTool } from '../web/app/tool-transcript.js'

const read = path => readFile(new URL(path, import.meta.url), 'utf8')

test('14I Web View disclosure state toggles exactly one stable tool ID and preserves other cards', () => {
  const initial = new Set(['call-a'])
  const opened = toggleExpandedTool(initial, 'call-b')
  assert.deepEqual([...opened.expandedTools], ['call-a', 'call-b'])
  assert.equal(opened.open, true)
  assert.deepEqual([...initial], ['call-a'], 'the original disclosure state is not mutated')

  const closed = toggleExpandedTool(opened.expandedTools, 'call-b')
  assert.deepEqual([...closed.expandedTools], ['call-a'])
  assert.equal(closed.open, false)
})

test('14I Web View coalesces bursty token events into one live transcript render per frame', () => {
  const queued = new Map()
  const cancelled = []
  let nextId = 1
  let renders = 0
  const scheduler = createFrameScheduler(
    () => { renders += 1 },
    callback => { const id = nextId++; queued.set(id, callback); return id },
    id => { cancelled.push(id); queued.delete(id) },
  )

  for (let index = 0; index < 200; index += 1) scheduler.schedule()
  assert.equal(queued.size, 1, 'a burst of token events requests only one frame')
  assert.equal(renders, 0)
  const [id, callback] = queued.entries().next().value
  queued.delete(id)
  callback()
  assert.equal(renders, 1)
  assert.equal(scheduler.pending, false)

  scheduler.schedule()
  scheduler.flush()
  assert.equal(renders, 2)
  assert.equal(queued.size, 0)
  assert.ok(cancelled.length >= 1)
})

test('14I Web View caps expensive live transcript projection at about 40 frames per second', () => {
  const queued = new Map()
  let nextId = 1
  let clock = 0
  let renders = 0
  const scheduler = createFrameScheduler(
    () => { renders += 1 },
    callback => { const id = nextId++; queued.set(id, callback); return id },
    id => queued.delete(id),
    { minIntervalMs: 24, now: () => clock },
  )

  const frame = () => {
    const [id, callback] = queued.entries().next().value
    queued.delete(id)
    callback()
  }

  scheduler.schedule()
  frame()
  assert.equal(renders, 1)
  scheduler.schedule()
  clock = 16
  frame()
  assert.equal(renders, 1, 'a frame inside the minimum interval is deferred')
  assert.equal(queued.size, 1)
  clock = 24
  frame()
  assert.equal(renders, 2, 'the coalesced render runs as soon as the interval elapses')
  scheduler.dispose()
  assert.equal(queued.size, 0)
})

test('14I Web View has one delegated transcript click listener for tool disclosure', async () => {
  const app = await read('../web/app/app.js')
  assert.equal([...app.matchAll(/feed\.addEventListener\('click'/g)].length, 1,
    'a single click must never toggle the same card twice')
  assert.match(app, /toggleExpandedTool\(state\.expandedTools, id\)/)
  assert.match(app, /article\?\.classList\.toggle\('is-open', open\)/)
  assert.match(app, /aria-controls="\$\{esc\(bodyId\)\}"/)
})

test('14I live activity header and transcript capsule read the same run label', async () => {
  const app = await read('../web/app/app.js')
  assert.match(app, /function setRunLabel\(label\)[\s\S]*?state\.runLabel = next;[\s\S]*?renderRunbar\(\);/)
  assert.match(app, /function renderRunbar\(\)[\s\S]*?syncLiveActivityCapsule\(\);/)
  assert.match(app, /function syncLiveActivityCapsule\(\)[\s\S]*?const next = state\.runLabel \|\| 'Working';[\s\S]*?label && label\.textContent !== next[\s\S]*?activityLoaderMarkup\(next\)/)
  assert.match(app, /id="liveStage"[\s\S]*?class="live-stage-label"/)
  assert.match(app, /session\.permission\.resolved' \|\| event\.kind === 'session\.question\.resolved'\) setRunLabel\('Thinking'\)/)
})

test('14I token streaming updates only the live transcript region, not the full history', async () => {
  const app = await read('../web/app/app.js')
  const streamHandler = app.slice(app.indexOf('function handlePromptStreamFrame('), app.indexOf('\nasync function submitPrompt()'))
  assert.match(streamHandler, /liveTranscriptScheduler\.schedule\(\)/)
  assert.doesNotMatch(streamHandler, /renderFeed\(\)/)
  assert.match(app, /const liveTranscriptScheduler = createFrameScheduler\(renderLiveTranscript[\s\S]*?minIntervalMs: (?:16|24)[\s\S]*?setTimer:/)
  assert.match(app, /const host = \$\('#liveTranscript'\);[\s\S]*?host\.innerHTML = renderLiveTranscriptBlocks/)
  assert.match(app, /class="live-transcript" id="liveTranscript"/)
})
