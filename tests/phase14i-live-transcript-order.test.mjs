import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  appendLiveTranscriptDelta,
  projectTransientTranscriptBlocks,
  splitTranscriptAtLatestUser,
  upsertLiveTranscriptToolBlock,
  upsertLiveToolCall,
} from '../web/app/tool-transcript.js'
import { activityLoaderKind, activityLoaderMarkup, ACTIVITY_LOADER_KINDS } from '../web/app/activity-loaders.js'

const read = path => readFile(new URL(path, import.meta.url), 'utf8')

test('14I live transcript keeps streamed text, tool cards and following text in arrival order', () => {
  let blocks = []
  let calls = new Map()
  blocks = appendLiveTranscriptDelta(blocks, 'text', "I'll retry the parallel agents now.", 'run-1')
  blocks = upsertLiveTranscriptToolBlock(blocks, 'call-parallel', 20)
  calls = upsertLiveToolCall(calls, { callId: 'call-parallel', name: 'parallel_agents', args: { count: 4 } }, { state: 'running', now: 20 })
  calls = upsertLiveToolCall(calls, { callId: 'call-parallel', name: 'parallel_agents', output: '4 children launched' }, { state: 'completed', output: '4 children launched', now: 30 })
  blocks = appendLiveTranscriptDelta(blocks, 'text', 'The four agents completed successfully.', 'run-1')

  assert.deepEqual(blocks.map(block => block.type), ['text', 'tool', 'text'])
  assert.equal(blocks[0].content, "I'll retry the parallel agents now.")
  assert.equal(blocks[1].callId, 'call-parallel')
  assert.equal(blocks[2].content, 'The four agents completed successfully.')
  assert.equal(calls.get('call-parallel').state, 'completed')
  assert.equal(calls.get('call-parallel').output, '4 children launched')
})

test('14I live transcript deduplicates repeated tool-start frames without moving the card', () => {
  let blocks = []
  blocks = appendLiveTranscriptDelta(blocks, 'text', 'Before tool.', 'run-2')
  blocks = upsertLiveTranscriptToolBlock(blocks, 'call-1', 2)
  blocks = appendLiveTranscriptDelta(blocks, 'text', 'After tool.', 'run-2')
  const repeated = upsertLiveTranscriptToolBlock(blocks, 'call-1', 3)
  assert.equal(repeated, blocks)
  assert.deepEqual(repeated.map(block => block.type), ['text', 'tool', 'text'])
})

test('14I live sequence is anchored immediately after the latest user prompt', () => {
  const messages = [
    { role: 'user', content: 'Older prompt' },
    { role: 'assistant', content: 'Older answer' },
    { role: 'user', content: 'Retry the agents' },
    { role: 'assistant', content: 'Partial streamed snapshot' },
    { role: 'tool', tool_call_id: 'call-new', content: 'done' },
  ];
  const split = splitTranscriptAtLatestUser(messages);
  assert.deepEqual(split.before.map(message => message.content), ['Older prompt', 'Older answer', 'Retry the agents']);
  assert.deepEqual(split.after.map(message => message.role), ['assistant', 'tool']);
  assert.equal(split.latestUserIndex, 2);
});

test('14I active snapshot reconciliation preserves ordered tool slots and trims persisted text prefixes', () => {
  const blocks = [
    { type: 'text', content: 'I will create the file now.', streamId: 'run-3' },
    { type: 'tool', callId: 'call-write', timestamp: 4 },
    { type: 'text', content: 'Then I will verify it.', streamId: 'run-3' },
  ]
  const partialSnapshot = [
    { role: 'user', content: 'Create and verify the file.' },
    { role: 'assistant', content: 'I will create the file' , tool_calls: [{ id: 'call-write' }] },
  ]
  const active = projectTransientTranscriptBlocks(partialSnapshot, blocks, { preservePersistedTools: true })
  assert.deepEqual(active.map(block => block.type), ['text', 'tool', 'text'])
  assert.equal(active[0].content, 'I will create the file now.')
  assert.equal(active[1].callId, 'call-write')

  const laterCanonical = [
    { role: 'user', content: 'Run the tool.' },
    { role: 'assistant', content: 'Before the tool.' },
    { role: 'tool', tool_call_id: 'call-order', content: 'result' },
    { role: 'assistant', content: 'After the tool.' },
  ]
  const liveSequence = [
    { type: 'text', content: 'Before the tool.', streamId: 'run-order' },
    { type: 'tool', callId: 'call-order', timestamp: 2 },
    { type: 'text', content: 'After the tool.', streamId: 'run-order' },
  ]
  const projectedSequence = projectTransientTranscriptBlocks(laterCanonical, liveSequence, { preservePersistedTools: true })
  assert.deepEqual(projectedSequence.map(block => block.type), ['text', 'tool', 'text'])

  const settled = projectTransientTranscriptBlocks([
    { role: 'user', content: 'Create and verify the file.' },
    { role: 'assistant', content: 'I will create the file now.', tool_calls: [{ id: 'call-write' }] },
    { role: 'tool', tool_call_id: 'call-write', content: 'created' },
    { role: 'assistant', content: 'Then I will verify it.' },
  ], blocks)
  assert.deepEqual(settled, [], 'canonical transcript takes over after the run settles')
})

test('14I live transcript enforces a bounded event-block count and bounded text growth', () => {
  let blocks = []
  for (let index = 0; index < 300; index++) {
    blocks = appendLiveTranscriptDelta(blocks, 'text', `block-${index}\n`, `run-${index}`)
  }
  assert.equal(blocks.length, 256)
  blocks = appendLiveTranscriptDelta(blocks, 'text', 'x'.repeat(40_000), 'large')
  assert.equal(blocks.at(-1).content.length, 32_000)
})

test('14I activity loaders use distinct terminal-style animations for each activity family', () => {
  assert.equal(activityLoaderKind('Thinking'), 'thinking')
  assert.equal(activityLoaderKind('Exploring workspace'), 'ripple')
  assert.equal(activityLoaderKind('Delegating to subagents'), 'honeycomb')
  assert.equal(activityLoaderKind('Editing files'), 'matrix')
  assert.equal(activityLoaderKind('Running terminal command'), 'terminal')
  assert.equal(activityLoaderKind('Waiting for permission'), 'permission')
  assert.equal(activityLoaderKind('Waiting for your answer'), 'question')
  assert.equal(activityLoaderKind('Running verification'), 'verify')
  assert.equal(new Set(ACTIVITY_LOADER_KINDS).size, ACTIVITY_LOADER_KINDS.length)
  assert.match(activityLoaderMarkup('Delegating to subagents'), /activity-loader--honeycomb/)
  assert.match(activityLoaderMarkup('Waiting for your answer'), /activity-loader--question/)
})

test('14I Web View defines the durable verification proof helper used by transcript rendering', async () => {
  const app = await read('../web/app/app.js')
  assert.match(app, /const proofs = recentProofs\(\);/)
  assert.match(app, /function recentProofs\(\)\s*\{[\s\S]*?state\.historyEvents\.filter\(\(event\) => event\.kind === 'session\.verification\.completed'\)/)
  assert.match(app, /payload\.status !== 'failed'.*payload\.status !== 'error'/)
})

test('14I Web View renders the ordered live timeline, unique tool glyph and compact accessible header', async () => {
  const app = await read('../web/app/app.js')
  const html = await read('../web/app/index.html')
  const css = await read('../web/app/styles.css')
  assert.match(app, /appendLiveTranscriptDelta\(state\.liveBlocks, 'text'/)
  assert.match(app, /upsertLiveTranscriptToolBlock\(state\.liveBlocks, payload\.callId/)
  assert.match(app, /projectTransientTranscriptBlocks\(state\.messages, state\.liveBlocks/)
  assert.match(app, /planLiveTranscriptPlacement\(state\.messages, state\.pendingPrompt, liveTurn\)/)
  assert.match(app, /pendingAfterCanonical/)
  assert.match(app, /if \(state\.promptStreamActive \|\| Date\.now\(\) < state\.promptStreamSuppressUntil\) return;/)
  assert.match(app, /class="live-transcript" id="liveTranscript"/)
  assert.match(app, /\$\{liveTimelineHtml\}/)
  assert.match(app, /if \(!hasOrderedLiveTurn && orderedLive\.length\)/)
  assert.match(app, /icon\('tool-call', 'tool-ico'\)/)
  assert.match(html, /id="i-tool-call"/)
  assert.match(html, /class="run-indicator" id="runDot"/)
  assert.match(css, /\.meta:last-child \{ min-width: 0; overflow: hidden; text-overflow: ellipsis/)
  assert.match(css, /prefers-reduced-motion: reduce/)
  assert.match(css, /grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\)/)
  assert.doesNotMatch(app, /liveText|liveReasoning/)
})
