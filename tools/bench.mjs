#!/usr/bin/env node
/**
 * Zero-dependency micro-benchmark harness for TermAgent.
 *
 * Usage:
 *   node tools/bench.mjs
 *   node tools/bench.mjs --save baseline.json
 *   node tools/bench.mjs --compare baseline.json
 *   node tools/bench.mjs --json
 *   node tools/bench.mjs --only session,budget
 *   node tools/bench.mjs --skip-cli
 */
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const DIST = path.join(ROOT, 'dist')

function parseArgs(argv) {
  const out = { json: false, save: '', compare: '', only: null, skipCli: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--json') out.json = true
    else if (arg === '--skip-cli') out.skipCli = true
    else if (arg === '--save' && argv[i + 1]) out.save = path.resolve(argv[++i])
    else if (arg === '--compare' && argv[i + 1]) out.compare = path.resolve(argv[++i])
    else if (arg === '--only' && argv[i + 1]) {
      out.only = argv[++i].split(',').map(s => s.trim()).filter(Boolean)
    }
  }
  return out
}

function shouldRun(name, only) {
  if (!only || !only.length) return true
  return only.some(prefix => name === prefix || name.startsWith(prefix))
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const n = sorted.length
  const sum = sorted.reduce((acc, v) => acc + v, 0)
  const pct = p => sorted[Math.min(n - 1, Math.floor(p * n))]
  return {
    iterations: n,
    minMs: round(sorted[0]),
    medianMs: round(pct(0.5)),
    p95Ms: round(pct(0.95)),
    maxMs: round(sorted[n - 1]),
    meanMs: round(sum / n),
  }
}

function round(n) {
  return Math.round(n * 1000) / 1000
}

async function measure(iterations, fn, { warmup = 1 } = {}) {
  for (let i = 0; i < warmup; i++) await fn(i)
  const samples = []
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now()
    await fn(i)
    samples.push(performance.now() - t0)
  }
  return stats(samples)
}

async function loadDist(relPath) {
  return import(pathToFileURL(path.join(DIST, relPath)).href)
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const results = {}
  const notes = {}
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-bench-'))
  const oldHome = process.env.HOME
  const oldStateRoot = process.env.TERMAGENT_STATE_ROOT

  try {
    // 1. CLI cold-start
    if (!args.skipCli && shouldRun('cli.coldStart', args.only)) {
      const bin = path.join(DIST, 'index.js')
      results['cli.coldStart'] = await measure(8, () => {
        execFileSync(process.execPath, [bin, '--version'], { stdio: 'pipe' })
      }, { warmup: 1 })
    }

    // 2. SessionStore benchmarks (list, listForWorkspace, load, append)
    if (shouldRun('session', args.only)) {
      const { SessionStore } = await loadDist('session/store.js')
      const sessionRoot = path.join(tmpRoot, 'sessions')
      const workspace = path.join(tmpRoot, 'workspace')
      await fs.mkdir(sessionRoot, { recursive: true })
      await fs.mkdir(workspace, { recursive: true })
      const store = new SessionStore(sessionRoot)

      const payloadChunk = 'x'.repeat(2400)
      const sessionIds = []
      const count = 40
      const eventsPerSession = 50
      for (let i = 0; i < count; i++) {
        const s = await store.create(workspace, 'mock-model')
        sessionIds.push(s.id)
        const lines = []
        for (let j = 0; j < eventsPerSession; j++) {
          lines.push(JSON.stringify({
            type: 'message',
            ts: 1700000000000 + i * 1000 + j,
            sequence: j + 2,
            data: { role: j % 2 === 0 ? 'user' : 'assistant', content: `${i}:${j}:${payloadChunk}` },
          }))
        }
        await fs.appendFile(path.join(sessionRoot, `${s.id}.jsonl`), lines.join('\n') + '\n', 'utf8')
      }

      if (shouldRun('session.list', args.only)) {
        results['session.list'] = await measure(5, () => store.list(), { warmup: 1 })
      }
      if (shouldRun('session.listForWorkspace', args.only)) {
        results['session.listForWorkspace'] = await measure(5, () => store.listForWorkspace(workspace), { warmup: 1 })
      }

      // Large session for load() and append()
      const big = await store.create(workspace, 'mock-model')
      const bigLines = []
      const bigEvents = 2000
      for (let j = 0; j < bigEvents; j++) {
        bigLines.push(JSON.stringify({
          type: 'message',
          ts: 1700000000000 + j,
          data: { role: j % 2 === 0 ? 'user' : 'assistant', content: `event-${j}-` + 'a'.repeat(400) },
        }))
      }
      await fs.appendFile(path.join(sessionRoot, `${big.id}.jsonl`), bigLines.join('\n') + '\n', 'utf8')

      if (shouldRun('session.loadUnsequenced2k', args.only)) {
        results['session.loadUnsequenced2k'] = await measure(5, () => store.load(big.id), { warmup: 1 })
      }

      if (shouldRun('session.append50Large', args.only)) {
        const appendTarget = await store.create(workspace, 'mock-model')
        const seedLines = []
        for (let j = 0; j < 2000; j++) {
          seedLines.push(JSON.stringify({
            type: 'message',
            ts: 1700000000000 + j,
            sequence: j + 2,
            data: { role: 'assistant', content: `seed-${j}-` + 'b'.repeat(400) },
          }))
        }
        await fs.appendFile(path.join(sessionRoot, `${appendTarget.id}.jsonl`), seedLines.join('\n') + '\n', 'utf8')
        let seq = 0
        results['session.append50Large'] = await measure(3, async () => {
          for (let k = 0; k < 50; k++) {
            await store.appendMessage(appendTarget.id, { role: 'user', content: `msg-${seq++}` })
          }
        }, { warmup: 0 })
      }
    }

    // 3. Context budget truncation
    if (shouldRun('budget', args.only)) {
      const { truncateToTokenBudget, truncateAroundTokenBudget } = await loadDist('context/budget.js')
      const largeText = Array.from({ length: 12000 }, (_, i) => `line ${i}: const value = ${i} // 日本語テスト café 🚀`).join('\n')
      if (shouldRun('budget.truncateToTokenBudget', args.only)) {
        results['budget.truncateToTokenBudget'] = await measure(8, () => {
          truncateToTokenBudget(largeText, 24000)
        }, { warmup: 1 })
      }
      if (shouldRun('budget.truncateAroundTokenBudget', args.only)) {
        results['budget.truncateAroundTokenBudget'] = await measure(8, () => {
          truncateAroundTokenBudget(largeText, 24000)
        }, { warmup: 1 })
      }
    }

    // 4. Repository map warm cache hit
    if (shouldRun('repo.buildWarm', args.only)) {
      const benchHome = path.join(tmpRoot, 'repo-home')
      await fs.mkdir(benchHome, { recursive: true })
      process.env.HOME = benchHome
      process.env.TERMAGENT_STATE_ROOT = path.join(benchHome, '.termagent')
      const { buildRepositoryMap } = await loadDist('context/repository.js')
      // Prime cache once
      await buildRepositoryMap(ROOT)
      results['repo.buildWarm'] = await measure(5, () => buildRepositoryMap(ROOT), { warmup: 1 })
      if (oldHome === undefined) delete process.env.HOME
      else process.env.HOME = oldHome
      if (oldStateRoot === undefined) delete process.env.TERMAGENT_STATE_ROOT
      else process.env.TERMAGENT_STATE_ROOT = oldStateRoot
    }

    // 5. ANSI widthOf, clip, stripAnsi
    if (shouldRun('ansi', args.only)) {
      const { widthOf, clip, stripAnsi, paint } = await loadDist('design-system/ansi.js')
      const styled = paint('Hello 世界 café 🚀 ', { fg: '#7aa2f7', attrs: { bold: true }, capability: 'truecolor' })
        + paint('https://example.com/path/to/resource?a=1&b=2', { fg: '#9ece6a', capability: 'truecolor' })
        + '\x1b]8;;https://example.com\x07link\x1b]8;;\x07 trailing'
      results['ansi.ops10k'] = await measure(5, () => {
        for (let i = 0; i < 10000; i++) {
          widthOf(styled)
          clip(styled, 32)
          stripAnsi(styled)
        }
      }, { warmup: 1 })
    }

    // 6. Markdown render
    if (shouldRun('markdown', args.only)) {
      const { renderMarkdown } = await loadDist('design-system/markdown.js')
      const { getTheme } = await loadDist('design-system/theme.js')
      const theme = getTheme('termagent')
      const sample = [
        '# Architecture Update',
        '',
        'Updated `snake_case_identifier` and [documentation](https://example.com/docs) with **bold** and *italic* text.',
        '',
        '| Module | Status | Latency | Notes |',
        '| --- | --- | --- | --- |',
        '| store | fast | 1.2ms | Streaming first-line list |',
        '| budget | fast | 0.8ms | Linear accumulation |',
        '| diff | fast | 2.1ms | Pure-JS Myers diff |',
        '',
        '```ts',
        'const url = "https://example.com" // real comment',
        'export function compute(value: number) { return value * 2 }',
        '```',
        '',
        '10. First multi-digit item wrapping across narrow widths for alignment testing',
        '11. Second multi-digit item with **strong** emphasis',
      ].join('\n')
      results['markdown.render100'] = await measure(5, () => {
        for (let i = 0; i < 100; i++) {
          renderMarkdown(sample, { width: 80, theme, capability: 'truecolor' })
        }
      }, { warmup: 1 })
    }

    // 7. In-memory text diff
    if (shouldRun('diff.renderText10', args.only)) {
      const { renderTextDiff } = await loadDist('diff/render.js')
      const oldLines = Array.from({ length: 400 }, (_, i) => `export const line${i} = ${i} // unchanged payload`)
      const newLines = [...oldLines]
      newLines[25] = 'export const line25 = 999 // modified'
      newLines.splice(120, 0, 'export const insertedA = true', 'export const insertedB = false')
      newLines.splice(260, 2)
      newLines[350] = 'export const line350 = "updated"'
      const oldText = oldLines.join('\n') + '\n'
      const newText = newLines.join('\n') + '\n'
      results['diff.renderText10'] = await measure(5, async () => {
        for (let i = 0; i < 10; i++) {
          await renderTextDiff('src/sample.ts', oldText, newText)
        }
      }, { warmup: 1 })
    }

    // 8. Web live-render-scheduler busy-spin check
    if (shouldRun('web.scheduler', args.only)) {
      const { createFrameScheduler } = await import(pathToFileURL(path.join(ROOT, 'web/app/live-render-scheduler.js')).href)
      let nowMs = 1000
      let rafScheduled = 0
      let renders = 0
      let pendingRaf = null
      const pendingTimers = []
      const origNow = Date.now
      const origSetTimeout = globalThis.setTimeout
      const origClearTimeout = globalThis.clearTimeout
      // Use controlled timer stub to count frame requests cleanly without sleeping
      let nextTimerId = 1
      globalThis.setTimeout = (fn, ms) => {
        const id = nextTimerId++
        pendingTimers.push({ id, fn, at: nowMs + Math.max(0, ms || 0) })
        return id
      }
      globalThis.clearTimeout = id => {
        const idx = pendingTimers.findIndex(t => t.id === id)
        if (idx >= 0) pendingTimers.splice(idx, 1)
      }
      const fakeRequestFrame = cb => {
        rafScheduled++
        pendingRaf = cb
        return rafScheduled
      }
      const fakeCancelFrame = () => { pendingRaf = null }
      Date.now = () => nowMs
      try {
        const scheduler = createFrameScheduler(() => { renders++ }, fakeRequestFrame, fakeCancelFrame, { minIntervalMs: 80 })
        scheduler.schedule()
        if (pendingRaf) { const cb = pendingRaf; pendingRaf = null; cb() }
        // Trigger second update 1ms later and advance 16ms ticks up to 80ms
        nowMs += 1
        scheduler.schedule()
        for (let step = 0; step < 5; step++) {
          nowMs += 16
          if (pendingRaf) { const cb = pendingRaf; pendingRaf = null; cb() }
          const due = pendingTimers.filter(t => t.at <= nowMs)
          for (const t of due) {
            const idx = pendingTimers.indexOf(t)
            if (idx >= 0) pendingTimers.splice(idx, 1)
            t.fn()
            if (pendingRaf) { const cb = pendingRaf; pendingRaf = null; cb() }
          }
        }
        notes['web.scheduler'] = { rafScheduled, renders, busySpinDetected: rafScheduled > 2 }
        scheduler.cancel()
      } finally {
        Date.now = origNow
        globalThis.setTimeout = origSetTimeout
        globalThis.clearTimeout = origClearTimeout
      }
    }

    const report = {
      schema: 'termagent-bench-v1',
      timestamp: new Date().toISOString(),
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
      results,
      notes,
      memoryMb: round(process.memoryUsage().rss / 1024 / 1024),
    }

    let baseline = null
    if (args.compare) {
      baseline = JSON.parse(await fs.readFile(args.compare, 'utf8'))
    }
    if (args.save) {
      await fs.mkdir(path.dirname(args.save), { recursive: true })
      await fs.writeFile(args.save, JSON.stringify(report, null, 2) + '\n', 'utf8')
    }

    if (args.json) {
      console.log(JSON.stringify(report, null, 2))
      return
    }

    console.log(`TermAgent Benchmark (${report.node}, ${report.platform}, RSS ${report.memoryMb} MB)`)
    console.log('─'.repeat(86))
    console.log(
      'Benchmark'.padEnd(32)
      + 'Median'.padStart(11)
      + 'P95'.padStart(11)
      + 'Min'.padStart(11)
      + (baseline ? 'vs Base'.padStart(14) : ''),
    )
    console.log('─'.repeat(86))
    for (const [name, s] of Object.entries(results)) {
      let delta = ''
      if (baseline?.results?.[name]) {
        const baseMed = baseline.results[name].medianMs
        const pct = baseMed > 0 ? ((s.medianMs - baseMed) / baseMed) * 100 : 0
        const sign = pct > 0 ? '+' : ''
        const ratio = baseMed > 0 && s.medianMs > 0 ? baseMed / s.medianMs : 1
        delta = `${sign}${pct.toFixed(1)}% (${ratio.toFixed(2)}×)`
      }
      console.log(
        name.padEnd(32)
        + `${s.medianMs.toFixed(2)}ms`.padStart(11)
        + `${s.p95Ms.toFixed(2)}ms`.padStart(11)
        + `${s.minMs.toFixed(2)}ms`.padStart(11)
        + (baseline ? delta.padStart(14) : ''),
      )
    }
    if (Object.keys(notes).length) {
      console.log('─'.repeat(86))
      for (const [name, data] of Object.entries(notes)) {
        console.log(`${name}: ${JSON.stringify(data)}`)
      }
    }
    if (args.save) console.log(`Saved: ${args.save}`)
  } finally {
    if (oldHome === undefined) delete process.env.HOME
    else process.env.HOME = oldHome
    if (oldStateRoot === undefined) delete process.env.TERMAGENT_STATE_ROOT
    else process.env.TERMAGENT_STATE_ROOT = oldStateRoot
    await fs.rm(tmpRoot, { recursive: true, force: true })
  }
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
