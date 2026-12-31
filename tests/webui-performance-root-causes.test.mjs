import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { SessionEventBus } from '../dist/session/event-bus.js'

const root = resolve(import.meta.dirname, '..')

test('SessionEventBus: live token deltas wake subscriber without marking durableDirty', async () => {
  const bus = new SessionEventBus()
  const sub = bus.subscribe('sess_perf')
  try {
    assert.equal(sub.consumeDurableDirty(), false)

    for (let i = 0; i < 100; i++) {
      bus.publishLive({
        version: 1,
        eventId: `live_${i}`,
        sessionId: 'sess_perf',
        timestamp: Date.now(),
        durable: false,
        kind: 'session.text.delta',
        payload: { streamId: 's1', delta: 'a' },
      })
    }

    const woke = await sub.waitForChange(50)
    assert.equal(woke, true, 'live tokens should still wake SSE loop immediately')
    const drained = sub.drainLiveWithGap()
    assert.equal(drained.overflowed, false)
    assert.equal(drained.events.length, 1, 'consecutive text deltas should coalesce')
    assert.equal(drained.events[0].payload.delta.length, 100)
    assert.equal(sub.consumeDurableDirty(), false, 'live tokens must not trigger durable disk replay')

    bus.publishDurable({
      version: 1,
      eventId: 'dur_1',
      sequence: 1,
      sessionId: 'sess_perf',
      timestamp: Date.now(),
      durable: true,
      kind: 'session.turn.completed',
      payload: {},
    })

    const wokeDurable = await sub.waitForChange(50)
    assert.equal(wokeDurable, true)
    assert.equal(sub.consumeDurableDirty(), true, 'durable event must mark durableDirty')
    assert.equal(sub.consumeDurableDirty(), false, 'consumeDurableDirty must clear flag after reading')
  } finally {
    sub.close()
  }
})

test('HTTP SSE streamSessionEvents gates replay() on durableDirty or poll interval', () => {
  const httpSrc = readFileSync(resolve(root, 'src/server/http.ts'), 'utf8')
  assert.match(httpSrc, /const durableDirty = subscription\?\.consumeDurableDirty\(\) \?\? true/)
  assert.match(httpSrc, /if \(durableDirty\) \{[\s\S]*?await replay\(\)/)
  assert.match(httpSrc, /else if \(buffered\.events\.length === 0 \|\| now - lastReplayAt >= SSE_DURABLE_POLL_MS\) \{[\s\S]*?observedSequence !== cursor[\s\S]*?await replay\(\)/)
})

test('Web UI app.js avoids mid-stream HTTP/git-diff storms and full DOM nukes', () => {
  const appSrc = readFileSync(resolve(root, 'web/app/app.js'), 'utf8')

  // Two-phase non-blocking refreshCurrent with optional includeDiff
  assert.match(appSrc, /async function refreshCurrent\(\{ initial = false, includeDiff = true \} = \{\}\)/)
  assert.match(appSrc, /includeDiff \? state\.client\.getDiff\(id\) : Promise\.resolve\(state\.diff\)/)
  const phase1Idx = appSrc.indexOf('renderFeed();\n    renderInteractionsSummary();\n    renderSidebar();')
  const phase2Idx = appSrc.indexOf('const secondary = await Promise.allSettled([')
  assert.ok(phase1Idx > 0 && phase2Idx > phase1Idx, 'Phase 1 transcript paint must happen before Phase 2 secondary requests')

  // Mid-stream refresh suppression & liveTranscript in-place patching
  assert.match(appSrc, /if \(state\.promptStreamActive\) \{[\s\S]*?if \(outOfBandDuringStream\.has\(event\.kind\)\) scheduleRefresh\(\{ includeDiff: false \}\);/)
  assert.match(appSrc, /if \(state\.promptStreamActive && \$\('#liveTranscript'\)\) liveTranscriptScheduler\.schedule\(\);/)

  // Always mount #liveTranscript during liveTurn + 60fps scheduler + RAF inspector scheduler
  assert.match(appSrc, /if \(liveTurn\) items\.push\(`<div class="live-transcript" id="liveTranscript">\$\{liveTimelineHtml\}<\/div>`\);/)
  assert.match(appSrc, /const liveTranscriptScheduler = createFrameScheduler\([\s\S]*?minIntervalMs: 16/)
  assert.match(appSrc, /const inspectorScheduler = createFrameScheduler\(/)
})
