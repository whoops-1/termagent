import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PromptEditor } from '../dist/cli/input.js'
import { renderComposer } from '../dist/design-system/composer.js'
import { renderMarkdown } from '../dist/design-system/markdown.js'
import { renderToolActivity } from '../dist/design-system/transcript.js'
import { stripAnsi } from '../dist/design-system/ansi.js'
import { getTheme } from '../dist/design-system/theme.js'
import { TerminalUI } from '../dist/cli/ui.js'

const THEME = getTheme('dark')

class MockInput extends EventEmitter {
  isTTY = true
  setRawMode() {}
  resume() {}
  pause() {}
}

function captureOutput(columns = 120, rows = 32) {
  const writes = []
  const output = {
    columns,
    rows,
    isTTY: true,
    write(chunk) { writes.push(String(chunk)); return true },
    on() {},
    off() {},
  }
  return { writes, output }
}

test('OpenCode ASCII tool glyphs render cleanly and wrap long arguments without ellipsis', () => {
  const cases = [
    ['grep', '✱', 'Grep'],
    ['glob', '✱', 'Glob'],
    ['repo_map', '✱', 'Map'],
    ['read_file', '▪', 'Read'],
    ['edit_file', '±', 'Edit'],
    ['apply_patch', '±', 'Patch'],
    ['write_file', '±', 'Write'],
    ['bash', '$', ''],
    ['web_search', '◇', 'Web'],
    ['web_fetch', '◇', 'Fetch'],
    ['task', '◈', 'Agent'],
    ['verify_project', '≡', 'Verify'],
    ['todo_write', '≡', 'Todo'],
    ['question', '~', 'Asking'],
  ]
  for (const [name, glyph, label] of cases) {
    const rows = renderToolActivity({
      tool: {
        name,
        summary: 'src/design-system/very-long-module-name/and-deeply-nested-path/component-renderer.ts with extra flags --strict --verify',
        running: false,
      },
      width: 64,
      theme: THEME,
      capability: 'truecolor',
    })
    const plain = rows.map(stripAnsi).join('\n')
    const expected = label ? `${glyph} ${label}` : `${glyph} `
    assert.ok(plain.includes(expected), `expected ${expected} in:\n${plain}`)
    assert.ok(rows.length >= 2, `expected long tool summary to wrap across lines for ${name}`)
    assert.ok(!plain.includes('…') && !plain.includes('...'), `unexpected ellipsis in tool row for ${name}:\n${plain}`)
  }
})

test('PromptEditor inserts newlines via backslash+Enter, Ctrl+J, Shift+Enter, and Alt+Enter', async () => {
  const editor = new PromptEditor({
    onChange() {},
    getColumns: () => 80,
  })
  for (const ch of 'line1\\') await editor.handleSequence(ch)
  await editor.handleSequence('\r')
  for (const ch of 'line2') await editor.handleSequence(ch)
  await editor.handleSequence('\n')
  for (const ch of 'line3') await editor.handleSequence(ch)
  await editor.handleSequence('\x1b[13;2u')
  for (const ch of 'line4') await editor.handleSequence(ch)
  await editor.handleSequence('\x1b\r')
  for (const ch of 'line5') await editor.handleSequence(ch)
  const result = await editor.handleSequence('\r')
  assert.deepEqual(result, { type: 'submit', value: 'line1\nline2\nline3\nline4\nline5' })
})

test('Composer wraps lengthy prompts across multiple rows with zero ellipsis truncation', () => {
  const longPrompt = 'Please refactor the markdown table layout engine so every long cell wraps cleanly across multiple lines without ever clipping content with dots or losing ANSI styling'
  const rows = renderComposer({
    width: 72,
    inputLines: [longPrompt],
    inputCursor: { row: 0, column: longPrompt.length },
    showCursor: true,
    meta: { state: 'ready', mode: 'build', model: 'claude-sonnet-4-5', provider: 'anthropic' },
    theme: THEME,
    capability: 'truecolor',
  })
  const plain = rows.map(stripAnsi).join('\n')
  assert.ok(!plain.includes('…') && !plain.includes('...'), `composer clipped prompt:\n${plain}`)
  assert.ok(plain.includes('refactor') && plain.includes('styling'), `composer dropped prompt words:\n${plain}`)
})

test('Markdown tables, headings, and code blocks wrap long content without ellipsis truncation', () => {
  const md = [
    '# A very long architecture heading that exceeds sixty columns and should wrap onto a second line cleanly',
    '',
    '| Component | Current Behavior | Target Wrapping Behavior |',
    '| --- | --- | --- |',
    '| Markdown Table | Collapsed columns and clipped long values with ellipsis | Distributes widths by max cell size and wraps every cell across lines |',
    '| Reasoning Inspector | Passed raw terminal width into narrow dialog frame | Wraps strictly to dialogInnerWidth and supports vertical scrolling |',
    '',
    '```ts',
    'export const veryLongConfigurationLine = { wrapMode: "word-boundary", preserveAnsiColors: true, neverClipWithEllipsis: true }',
    '```',
  ].join('\n')
  const rows = renderMarkdown(md, { width: 68, theme: THEME, capability: 'truecolor' })
  const plain = rows.map(stripAnsi).join('\n')
  assert.ok(!plain.includes('…') && !plain.includes('...'), `markdown clipped content:\n${plain}`)
  assert.ok(plain.includes('neverClipWithEllipsis'), 'code block should wrap full identifier without clipping')
  assert.ok(plain.includes('vertical') && plain.includes('scrolling'), 'table cell should wrap full sentence without clipping')
})

test('Ctrl+E reasoning and Ctrl+O tool inspectors wrap to dialogInnerWidth and scroll cleanly', async () => {
  const { writes, output } = captureOutput(110, 26)
  const ui = new TerminalUI({
    title: 'wrap-check',
    model: 'claude-sonnet-4-5',
    provider: 'anthropic',
    mode: 'build',
    cwd: process.cwd(),
    output,
  })
  try {
    ui.enter()
    const longReasoning = Array.from({ length: 18 }, (_, i) =>
      `Step ${i + 1}: Inspecting the full terminal layout budget and verifying that long analytical sentences wrap cleanly inside the modal frame without any horizontal clipping.`
    ).join('\n')
    ui.appendReasoning(longReasoning)
    ui.appendAssistant('Done analyzing.')
    ui.startTool('grep', { pattern: 'renderDialogFrame|tableLayout|promptTextWidth', path: 'src/design-system' })
    ui.endTool('grep', Array.from({ length: 25 }, (_, i) => `src/design-system/file-${i}.ts:${i * 10}: export function renderWrappedComponent${i}(width: number)`).join('\n'))

    // Open Ctrl+E Reasoning Inspector
    writes.length = 0
    ui.openReasoningView()
    ui.render(true)
    const reasoningFrame = stripAnsi(writes.join(''))
    assert.ok(reasoningFrame.includes('Step 1:'), 'reasoning inspector shows top lines')
    assert.ok(reasoningFrame.includes('more rows'), 'reasoning inspector shows scroll indicator')
    assert.ok(!reasoningFrame.includes('…'), `reasoning inspector clipped line:\n${reasoningFrame}`)

    // Scroll down in Ctrl+E
    ui['onInspectorData']?.('\x1b[6~') // PgDn
    ui.render(true)
    const scrolledReasoning = stripAnsi(writes.slice(-2).join(''))
    assert.ok(scrolledReasoning.includes('↑ '), 'reasoning inspector scrolled down')

    // Open Ctrl+O Tool Inspector
    writes.length = 0
    ui.openLatestToolDetails()
    ui.render(true)
    const toolFrame = stripAnsi(writes.slice(-2).join(''))
    assert.ok(toolFrame.includes('renderWrappedComponent0'), 'tool inspector shows wrapped output')
    assert.ok(toolFrame.includes('more rows'), 'tool inspector shows scroll indicator')
    assert.ok(!toolFrame.includes('…'), `tool inspector clipped line:\n${toolFrame}`)
  } finally {
    ui.leave()
  }
})

import { renderSidebar } from '../dist/design-system/sidebar.js'

test('Imported sidebar renders Exploration, LSP, Context track, wrapped Todo, and git branch anchor', () => {
  const rows = renderSidebar({
    width: 30,
    height: 36,
    model: {
      title: 'Overhaul CLI toolMeta glyphs and sidebar',
      version: '1.19.0',
      cwd: '/home/dev/projects/termagent',
      gitBranch: 'main',
      mode: 'build',
      model: 'claude-sonnet-4-5',
      provider: 'anthropic',
      turnActive: false,
      lsp: {
        enabled: true,
        state: 'ready',
        servers: [{ id: 'typescript', state: 'ready', errors: 0, warnings: 1 }],
        errorCount: 0,
        warningCount: 1,
      },
      contextTokens: 42810,
      contextLimit: 128000,
      todos: [
        { id: '1', task: 'Copy toolMeta glyphs', status: 'done' },
        { id: '2', task: 'Import sidebar with LSP and Exploration blocks', status: 'in_progress' },
      ],
    },
    theme: THEME,
    capability: 'truecolor',
  })
  const plain = rows.map(stripAnsi).join('\n')
  assert.ok(plain.includes('Exploration'), 'sidebar renders Exploration section')
  assert.ok(plain.includes('LSP') && plain.includes('typescript') && plain.includes('ready'), 'sidebar renders LSP server status')
  assert.ok(plain.includes('Context') && plain.includes('33% used') && plain.includes('━'), 'sidebar renders sleek context progress track')
  assert.ok(plain.includes('Todo') && plain.includes('1/2'), 'sidebar renders Todo counter')
  assert.ok(plain.includes(':main') && plain.includes('TermAgent 1.19.0'), 'sidebar renders workspace:branch and brand anchor')
})
