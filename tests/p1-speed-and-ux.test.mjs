import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { SessionStore } from '../dist/session/store.js'
import { estimateTokens, truncateAroundTokenBudget, truncateToTokenBudget } from '../dist/context/budget.js'
import { renderTextDiff } from '../dist/diff/render.js'
import { clip, paint, RESET, stripAnsi, widthOf } from '../dist/design-system/ansi.js'
import { renderMarkdown } from '../dist/design-system/markdown.js'
import { highlightLine } from '../dist/design-system/syntax.js'
import { getTheme } from '../dist/design-system/theme.js'
import { renderExplorationHUD } from '../dist/design-system/exploration-hud.js'
import { renderComposer } from '../dist/design-system/composer.js'
import { TerminalUI } from '../dist/cli/ui.js'
import { createFrameScheduler } from '../web/app/live-render-scheduler.js'

const theme = getTheme('termagent')

test('P1 SessionStore list/listForWorkspace/load/durableEvents/trailing-newline work cleanly', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-p1-store-'))
  const ws = path.join(dir, 'workspace')
  await fs.mkdir(ws, { recursive: true })
  try {
    const store = new SessionStore(dir)
    const s = await store.create(ws, 'mock-model')
    await store.appendMessage(s.id, { role: 'user', content: 'first prompt' })
    await store.appendMessage(s.id, { role: 'assistant', content: 'first reply' })

    // Append extra trailing blank lines to exercise chunked backward newline scan.
    const file = path.join(dir, `${s.id}.jsonl`)
    await fs.appendFile(file, '\n\n\n', 'utf8')
    await store.appendMessage(s.id, { role: 'user', content: 'after blanks' })

    const listed = await store.list()
    assert.equal(listed.length, 1)
    assert.equal(listed[0].id, s.id)

    const wsListed = await store.listForWorkspace(ws)
    assert.equal(wsListed.length, 1)
    assert.equal(wsListed[0].id, s.id)

    const loaded = await store.load(s.id)
    assert.equal(loaded.messages.length, 3)
    assert.equal(loaded.messages[2].content, 'after blanks')

    const current = await store.currentSequence(s.id)
    const emptyTail = await store.durableEvents(s.id, current)
    assert.equal(emptyTail.events.length, 0)
    assert.equal(emptyTail.hasMore, false)
    assert.equal(emptyTail.currentSequence, current)

    const fromStart = await store.durableEvents(s.id, 0)
    assert.ok(fromStart.events.length >= 3)
    assert.equal(fromStart.currentSequence, current)

    // Unsequenced legacy session load preserves monotonic fallback sequence.
    const legacyId = 'legacy-p1'
    await fs.writeFile(path.join(dir, `${legacyId}.jsonl`), [
      JSON.stringify({ type: 'meta', ts: 1, data: { id: legacyId, cwd: ws, model: 'm', createdAt: 1 } }),
      JSON.stringify({ type: 'message', ts: 2, data: { role: 'user', content: 'hello' } }),
      JSON.stringify({ type: 'message', ts: 3, data: { role: 'assistant', content: 'world' } }),
    ].join('\n') + '\n', 'utf8')
    const legacy = await store.load(legacyId)
    assert.equal(legacy.messages.length, 2)
    assert.equal(legacy.events[1].sequence, 2)
    assert.equal(legacy.events[2].sequence, 3)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('P1 budget truncation is exact and surrogate-safe across ASCII, CJK, and emoji', () => {
  const sample = 'alpha beta gamma\n日本語テスト\n🚀✨🚀✨🚀\n' .repeat(50)
  const head = truncateToTokenBudget(sample, 120)
  assert.ok(head.includes('[truncated to fit context budget]'))
  assert.ok(estimateTokens(head) <= 120)
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(head), 'must not leave lone high surrogate')
  assert.ok(!/(?<![\ud800-\udbff])[\udc00-\udfff]/.test(head), 'must not leave lone low surrogate')

  const around = truncateAroundTokenBudget(sample, 120)
  assert.ok(around.includes('[truncated to fit context budget; middle omitted]'))
  assert.ok(estimateTokens(around) <= 120)
  assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(around), 'around must not leave lone high surrogate')
  assert.ok(!/(?<![\ud800-\udbff])[\udc00-\udfff]/.test(around), 'around must not leave lone low surrogate')
})

test('P1 pure-JS renderTextDiff generates valid unified hunks, binary detection, and UTF-8 truncation', async () => {
  const empty = await renderTextDiff('a.ts', 'same\n', 'same\n')
  assert.equal(empty.text, '')
  assert.equal(empty.additions, 0)
  assert.equal(empty.deletions, 0)

  const changed = await renderTextDiff('src/a.ts', 'one\ntwo\nthree\n', 'one\nTWO\nthree\nfour\n')
  assert.match(changed.text, /^--- a\/src\/a\.ts/m)
  assert.match(changed.text, /^\+\+\+ b\/src\/a\.ts/m)
  assert.match(changed.text, /@@ -\d+,\d+ \+\d+,\d+ @@/)
  assert.equal(changed.additions, 2)
  assert.equal(changed.deletions, 1)

  const added = await renderTextDiff('new.ts', '', 'hello\nworld\n')
  assert.match(added.text, /^--- \/dev\/null/m)
  assert.equal(added.additions, 2)
  assert.equal(added.deletions, 0)

  const binary = await renderTextDiff('bin.dat', 'a\0b', 'a\0c')
  assert.equal(binary.binary, true)

  const hugeOld = 'line 🚀\n'.repeat(400)
  const hugeNew = 'changed 世界\n'.repeat(400)
  const truncated = await renderTextDiff('big.txt', hugeOld, hugeNew, { maxBytes: 1024 })
  assert.ok(Buffer.byteLength(truncated.text, 'utf8') <= 1024)
  assert.ok(truncated.text.endsWith('… diff truncated'))
})

test('P1 ansi.ts handles OSC-8 strip, grapheme width, nested paint resets, and styled clip', () => {
  assert.equal(stripAnsi('\x1b]8;;https://example.com\x07docs\x1b]8;;\x07'), 'docs')
  assert.equal(widthOf('e\u0301'), 1, 'combining accent keeps width 1')
  assert.equal(widthOf('👨‍👩‍👧‍👦'), 2, 'ZWJ family emoji has width 2')
  assert.equal(widthOf('🇺🇸'), 2, 'regional indicator flag has width 2')
  assert.equal(widthOf('世界'), 4, 'CJK characters have width 2 each')

  const inner = paint('mid', { fg: '#9ece6a', capability: 'truecolor' })
  const outer = paint(`a ${inner} b`, { fg: '#7aa2f7', attrs: { bold: true }, capability: 'truecolor' })
  assert.ok(outer.includes(`${RESET}\x1b[38;2;`), 'nested paint must reopen outer style after RESET')

  const styled = paint('hello wonderful world', { fg: '#7aa2f7', attrs: { bold: true }, capability: 'truecolor' })
  const clipped = clip(styled, 10)
  assert.ok(clipped.includes('\x1b[38;2;'), 'clip must preserve ANSI styling')
  assert.ok(clipped.endsWith(RESET), 'clip must terminate open style with RESET')
  assert.equal(widthOf(clipped), 10)
})

test('P1 markdown, syntax, NO_COLOR composer, and ExplorationHUD fixes hold', () => {
  const md = renderMarkdown('Use `a` and snake_case_name plus _italic_ text.\n\n10. first wrapped line item here\n11. second item', { width: 22, theme, capability: 'plain' })
  assert.ok(md.some(line => line.includes('snake_case_name')))
  const styledMd = renderMarkdown('snake_case_name and _em_', { width: 40, theme, capability: 'truecolor' })
  assert.ok(styledMd[0].includes('snake_case_name'), 'snake_case must not be split by italic tags')
  assert.ok(styledMd[0].includes('\x1b[3m'), 'standalone _em_ must still render italic')

  const card = renderMarkdown('| Very Long Header Column | Col B | Col C |\n| --- | --- | --- |\n| value one | value two | value three |', { width: 38, theme, capability: 'plain' })
  assert.ok(card.join('\n').includes('Column:'), 'wrapped card header lines must not be dropped')

  const jsUrl = highlightLine('const u = "https://example.com" // real comment', 'js', theme, 'truecolor')
  assert.ok(stripAnsi(jsUrl).includes('"https://example.com" // real comment'))
  const urlIndex = jsUrl.indexOf('https://example.com')
  assert.ok(urlIndex >= 0 && !jsUrl.slice(0, urlIndex + 'https://example.com'.length).includes('\x1b[2;3m'), 'URL inside string must not be styled as comment')

  const spacedCall = highlightLine('myFunc (1, 0xffn)', 'js', theme, 'truecolor')
  assert.ok(stripAnsi(spacedCall) === 'myFunc (1, 0xffn)')

  const rustLine = highlightLine('pub fn main() -> () {}', 'rust', theme, 'truecolor')
  assert.ok(rustLine.includes('\x1b['))

  const plainComposer = renderComposer({
    width: 60,
    inputLines: ['hello'],
    showCursor: true,
    inputCursor: { row: 0, column: 2 },
    theme,
    capability: 'plain',
    meta: { mode: 'build', model: 'mock', state: 'ready' },
  })
  assert.ok(!plainComposer.join('\n').includes('\x1b['), 'plain composer must emit zero ANSI escapes')

  const hud = renderExplorationHUD({
    width: 44,
    theme,
    capability: 'plain',
    compact: false,
    model: {
      visible: true,
      mode: 'reading',
      subject: 'src/cli/ui.ts',
      percent: 60,
      coveredLabel: 'Lines 1-100',
      remainingLabel: 'Lines 101-160',
      discoveryLabel: 'grep renderFrame',
      verificationLabel: 'tsc ok',
      counts: { files: 3, ranges: 4, searches: 2, symbols: 5 },
    },
  })
  for (let i = 1; i < hud.length - 1; i++) {
    assert.ok(hud[i].startsWith('│') && hud[i].endsWith('│'), `HUD row ${i} missing border: ${hud[i]}`)
    assert.equal(widthOf(hud[i]), 44)
  }
  assert.equal(widthOf(hud[0]), 44)
  assert.equal(widthOf(hud.at(-1)), 44)
})

test('P1 TerminalUI restores auto-wrap (?7h) on exit and uses DEC 2026 sync output', () => {
  const writes = []
  const ui = new TerminalUI({
    cwd: os.tmpdir(),
    model: 'mock',
    mode: 'build',
    output: {
      columns: 80,
      rows: 24,
      write: chunk => { writes.push(String(chunk)) },
      on: () => {},
      off: () => {},
    },
    input: { on: () => {}, off: () => {} },
    themeName: 'termagent',
  })
  ui.enter()
  const enterWrite = writes.join('')
  assert.ok(enterWrite.includes('\x1b[?2026h') && enterWrite.includes('\x1b[?2026l'), 'render must emit DEC 2026 sync markers')
  writes.length = 0
  ui.leave()
  const leaveWrite = writes.join('')
  assert.ok(leaveWrite.includes('\x1b[?7h'), 'leave() must restore auto-wrap with ?7h')
  assert.ok(!leaveWrite.includes('\x1b[?7l'), 'leave() must not emit ?7l')
})

test('P1 createFrameScheduler avoids rAF busy-spin with timer delay', () => {
  let nowMs = 1000
  let rafCount = 0
  let renders = 0
  let pendingRaf = null
  const timers = []
  let tid = 1
  const origNow = Date.now
  Date.now = () => nowMs
  try {
    const scheduler = createFrameScheduler(
      () => { renders++ },
      cb => { rafCount++; pendingRaf = cb; return rafCount },
      () => { pendingRaf = null },
      {
        minIntervalMs: 80,
        setTimer: (fn, ms) => { const id = tid++; timers.push({ id, fn, at: nowMs + ms }); return id },
        clearTimer: id => { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1) },
      },
    )
    scheduler.schedule()
    assert.equal(rafCount, 1)
    pendingRaf(); pendingRaf = null
    assert.equal(renders, 1)
    nowMs = 1001
    scheduler.schedule()
    assert.equal(rafCount, 1, 'should defer via timer instead of spinning rAF')
    assert.equal(timers.length, 1)
    nowMs = 1080
    const due = timers.shift()
    due.fn()
    assert.equal(rafCount, 2)
    pendingRaf(); pendingRaf = null
    assert.equal(renders, 2)
    scheduler.dispose()
  } finally {
    Date.now = origNow
  }
})

test('P1 SessionPromptQueue supports steer mode and atomic consumePendingSteer', async () => {
  const { SessionPromptQueue } = await import('../dist/session/prompt-queue.js')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-p1-queue-'))
  try {
    const store = new SessionStore(dir)
    const s = await store.create(dir, 'mock-model')
    const queue = new SessionPromptQueue(store)

    const queued = await queue.enqueue(s.id, 'normal next turn')
    const steer = await queue.enqueue(s.id, 'switch focus to tests', { mode: 'steer' })
    assert.equal(queued.mode, undefined)
    assert.equal(steer.mode, 'steer')

    const drained = await queue.consumePendingSteer(s.id)
    assert.equal(drained.length, 1)
    assert.equal(drained[0].id, steer.id)
    assert.equal(drained[0].status, 'completed')

    const remaining = await queue.list(s.id)
    assert.equal(remaining.length, 1)
    assert.equal(remaining[0].id, queued.id)

    const again = await queue.consumePendingSteer(s.id)
    assert.equal(again.length, 0)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('P1 SnapshotStore caps oversized untracked files and deduplicates createTurnEndPair', async () => {
  const { SnapshotStore } = await import('../dist/session/snapshot.js')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-p1-snap-ws-'))
  const snapRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-p1-snap-store-'))
  const prevCap = process.env.TERMAGENT_SNAPSHOT_MAX_FILE_BYTES
  try {
    process.env.TERMAGENT_SNAPSHOT_MAX_FILE_BYTES = '1024'
    await fs.writeFile(path.join(root, 'small.txt'), 'hello snapshot\n', 'utf8')
    await fs.writeFile(path.join(root, 'huge.bin'), 'x'.repeat(4096), 'utf8')
    const manager = new SnapshotStore({ root, storeDir: snapRoot })
    const before = await manager.create('before-turn')
    await fs.writeFile(path.join(root, 'small.txt'), 'updated snapshot\n', 'utf8')
    const pair = await manager.createTurnEndPair(before)
    assert.equal(pair.afterSnapshot, pair.afterProtectedSnapshot, 'identical trees should reuse the same snapshot id')
  } finally {
    if (prevCap === undefined) delete process.env.TERMAGENT_SNAPSHOT_MAX_FILE_BYTES
    else process.env.TERMAGENT_SNAPSHOT_MAX_FILE_BYTES = prevCap
    await fs.rm(root, { recursive: true, force: true })
    await fs.rm(snapRoot, { recursive: true, force: true })
  }
})

test('P1 renderPicker closes right borders and renderFooter avoids conflicting esc hints', async () => {
  const { renderPicker } = await import('../dist/design-system/picker.js')
  const { renderFooter } = await import('../dist/design-system/footer.js')

  const empty = renderPicker({
    options: [],
    selectedIndex: 0,
    width: 40,
    title: 'Commands',
    theme,
    capability: 'plain',
  })
  assert.ok(empty[1].startsWith('│') && empty[1].endsWith('│'), `empty picker row missing border: ${empty[1]}`)
  assert.equal(widthOf(empty[1]), 40)

  const framed = renderPicker({
    options: [{ label: '/help', description: 'Show help' }],
    selectedIndex: 0,
    width: 40,
    title: 'Palette',
    query: '',
    footer: 'Enter run · Esc close',
    theme,
    capability: 'plain',
  })
  for (let i = 1; i < framed.length - 1; i++) {
    assert.ok(framed[i].startsWith('│') && framed[i].endsWith('│'), `picker row ${i} missing border: ${framed[i]}`)
    assert.equal(widthOf(framed[i]), 40)
  }

  const dockFooter = renderFooter({
    width: 48,
    cwd: '/workspace/project',
    context: 'dock',
    theme,
    capability: 'plain',
    turnActive: true,
  })[0]
  assert.ok(dockFooter.includes('esc interrupt'), 'dock footer must keep esc interrupt during active turn')
  assert.ok(!dockFooter.includes('esc cancel'), 'dock footer must not show conflicting esc cancel alongside esc interrupt')
  assert.equal(widthOf(dockFooter), 48)
})

