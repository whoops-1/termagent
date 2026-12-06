import test from 'node:test'
import { EventEmitter } from 'node:events'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { defaultCompletions } from '../dist/cli/input.js'

test('interactive completion resolves commands, agents, and project files', async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'termagent-input-'))
  await writeFile(path.join(cwd, 'app.ts'), 'export const app = 1')
  const complete = defaultCompletions(['help', 'model', 'agent'], ['reviewer'], cwd)
  assert.deepEqual(await complete('/he', 3), ['/help', '/model', '/agent'])
  assert.deepEqual(await complete('/agent re', 10), ['/agent reviewer'])
  assert.deepEqual(await complete('@ap', 3), ['app.ts'])
})
test('slash menu opens, filters, navigates, accepts with arrows, and scroll keys target chat', async()=>{
  const { PromptEditor } = await import('../dist/cli/input.js')
  const seen=[]
  const scrolls=[]
  const editor=new PromptEditor({
    completions:()=>[
      '/help','/model','/provider','/agent','/agents','/commands','/plan','/build','/explore','/sessions'
    ],
    onCompletion:(state)=>seen.push(state),
    onScroll:(delta)=>scrolls.push(delta),
    onChange:()=>{},
    getColumns:()=>80,
  })

  const drive = async (seq) => {
    const result = await editor.handleSequence(seq)
    await new Promise(resolve => setTimeout(resolve, 0))
    return result
  }

  await drive('/')
  const slash = seen.at(-1)
  assert.equal(slash.kind, 'command')
  assert.equal(slash.items.length, 10)
  assert.equal(slash.index, 0)
  assert.equal(slash.items[0], '/help')

  await drive('h')
  const filtered = seen.at(-1)
  assert.equal(filtered.kind, 'command')
  assert.deepEqual(filtered.items, ['/help'])
  assert.equal(filtered.query, 'h')

  // Re-open and exercise keyboard selection rather than the editor history.
  await drive('\x1b')
  await drive('\x08')
  await drive('\x1b[B')
  assert.equal(seen.at(-1).index, 1)
  // Eight visible rows are a viewport, not the selection limit. Move through
  // the ninth and tenth entries without wrapping back to the first.
  for (let i = 0; i < 8; i++) await drive('\x1b[B')
  assert.equal(seen.at(-1).index, 9)
  assert.equal(seen.at(-1).items[9], '/sessions')
  // The picker window is only eight rows tall; selection itself is not capped at eight.
  // Walk back to the second item and accept it to prove navigation remains global.
  for (let i = 0; i < 8; i++) await drive('\x1b[A')
  assert.equal(seen.at(-1).index, 1)
  const enterResult = await drive('\r')
  assert.equal(enterResult, null)
  assert.equal(editor.snapshot().value, '/model')
  assert.equal(editor.snapshot().cursor, '/model'.length)
  assert.equal(seen.at(-1), null)

  await drive('\x1b[5~')
  await drive('\x1b[6~')
  await drive('\x1b[1;5A')
  await drive('\x1b[1;5B')
  await drive('\x1b[1;5H')
  await drive('\x1b[1;5F')
  assert.deepEqual(scrolls, [5, -5, 3, -3, 1000000, -1000000])
})
test('command completion ranks an exact command above longer prefix matches', async () => {
  const { PromptEditor } = await import('../dist/cli/input.js')
  const seen = []
  const editor = new PromptEditor({
    completions: () => ['/checkpoints', '/checkpoint', '/restore'],
    onCompletion: state => seen.push(state),
    onChange: () => {},
  })

  await editor.handleSequence('/')
  for (const ch of 'checkpoint') await editor.handleSequence(ch)

  const state = seen.at(-1)
  assert.equal(state.items[0], '/checkpoint')
  assert.equal(state.index, 0)
  const result = await editor.handleSequence('\r')
  assert.deepEqual(result, { type: 'submit', value: '/checkpoint' })
  assert.equal(editor.snapshot().value, '')
})

test('exact slash command submits on the first Enter instead of requiring a second Enter', async () => {
  const { PromptEditor } = await import('../dist/cli/input.js')
  const editor = new PromptEditor({
    completions: () => ['/provider', '/providers'],
    onChange: () => {},
  })
  await editor.handleSequence('/')
  for (const ch of 'provider') await editor.handleSequence(ch)
  const result = await editor.handleSequence('\r')
  assert.deepEqual(result, { type: 'submit', value: '/provider' })
  assert.equal(editor.snapshot().value, '')
})

test('Ctrl+P command palette filters and submits without modifying the draft', async () => {
  const { PromptEditor } = await import('../dist/cli/input.js')
  const seen = []
  const palette = Array.from({ length: 12 }, (_, i) => `cmd-${i + 1}`)
  let editor
  editor = new PromptEditor({
    onChange: () => {},
    onCompletion: state => seen.push(state),
    onShortcut: async name => { if (name === 'commands') editor.openCommandPalette(palette) },
  })
  await editor.handleSequence('\x10')
  assert.equal(seen.at(-1).kind, 'palette')
  assert.equal(seen.at(-1).items.length, 12)
  assert.equal(editor.snapshot().value, '')

  for (let i = 0; i < 9; i++) await editor.handleSequence('\x1b[B')
  assert.equal(seen.at(-1).index, 9)
  const submit = await editor.handleSequence('\r')
  assert.deepEqual(submit, { type: 'submit', value: '/cmd-10' })
  assert.equal(editor.snapshot().value, '')

  editor.openCommandPalette(['/help', '/model', '/permissions', '/checkpoint'])
  await editor.handleSequence('che')
  assert.deepEqual(seen.at(-1).items, ['/checkpoint'])
  assert.equal(seen.at(-1).query, 'che')
  await editor.handleSequence('\x7f')
  assert.deepEqual(seen.at(-1).items, ['/checkpoint'])
  assert.equal(seen.at(-1).query, 'ch')
})

test('active-turn Escape interrupts before Vim insert-mode Escape handling', async () => {
  const { PromptEditor } = await import('../dist/cli/input.js')
  let interrupted = 0
  const editor = new PromptEditor({
    onChange: () => {},
    onEscape: () => { interrupted++; return true },
  })
  editor.setVimMode(true)
  await editor['handleSequence']?.('i')
  assert.equal(editor.isVimNormal(), false, 'fixture starts in Vim insert mode')
  await editor['handleSequence']?.('\x1b')
  assert.equal(interrupted, 1, 'active turn receives Escape')
  assert.equal(editor.isVimNormal(), false, 'handled Escape does not merely switch Vim mode')
})

test('idle Escape still returns Vim insert mode to normal mode when interrupt declines', async () => {
  const { PromptEditor } = await import('../dist/cli/input.js')
  let interrupted = 0
  const editor = new PromptEditor({
    onChange: () => {},
    onEscape: () => { interrupted++; return false },
  })
  editor.setVimMode(true)
  await editor['handleSequence']?.('i')
  await editor['handleSequence']?.('\x1b')
  assert.equal(interrupted, 1, 'the callback gets a chance to interrupt')
  assert.equal(editor.isVimNormal(), true, 'declined interrupt preserves normal Vim Escape semantics')
})


test('raw TTY read routes Ctrl+E/Ctrl+O overlays and Escape before active-turn interruption', async () => {
  const { PromptEditor } = await import('../dist/cli/input.js')
  const input = new EventEmitter()
  input.isTTY = true
  input.setRawMode = () => input
  input.resume = () => input
  input.pause = () => input
  input.setEncoding = () => input
  const output = new EventEmitter()
  output.isTTY = true
  output.columns = 80
  output.rows = 24
  output.write = () => true
  const stdinDescriptor = Object.getOwnPropertyDescriptor(process, 'stdin')
  const stdoutDescriptor = Object.getOwnPropertyDescriptor(process, 'stdout')
  Object.defineProperty(process, 'stdin', { configurable: true, get: () => input })
  Object.defineProperty(process, 'stdout', { configurable: true, get: () => output })
  const events = []
  let overlay = false
  let interrupted = false
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
  const editor = new PromptEditor({
    onChange: () => {},
    onShortcut: async name => { events.push(name); overlay = name === 'thinking' || name === 'details' },
    isOverlayActive: () => overlay,
    isModalActive: () => overlay,
    onOverlayKey: key => { events.push(`overlay:${key}`); if (key === 'escape') overlay = false },
    onEscape: () => { events.push('interrupt'); interrupted = true; return true },
  })
  try {
    const pendingRead = editor.read()

    input.emit('data', '\x05') // Ctrl+E
    await delay(10)
    assert.equal(overlay, true)
    assert.deepEqual(events, ['thinking'])

    input.emit('data', '\x1b')
    await delay(100)
    assert.equal(overlay, false, 'Escape closes the reasoning overlay through the real TTY parser')
    assert.equal(interrupted, false, 'closing the overlay does not cancel the run')

    input.emit('data', '\x0f') // Ctrl+O
    await delay(10)
    assert.equal(overlay, true)
    assert.deepEqual(events, ['thinking', 'overlay:escape', 'details'])

    input.emit('data', '\x1b')
    await delay(100)
    assert.equal(overlay, false, 'Escape also closes tool details')
    assert.equal(interrupted, false)

    input.emit('data', '\x1b')
    await delay(100)
    assert.equal(interrupted, true, 'the next bare Escape reaches active-turn cancellation')

    input.emit('data', '\x03')
    const result = await pendingRead
    assert.deepEqual(result, { type: 'cancel' })
  } finally {
    Object.defineProperty(process, 'stdin', stdinDescriptor)
    Object.defineProperty(process, 'stdout', stdoutDescriptor)
  }
})

test('structured provider palette keeps profile IDs separate from their display labels', async () => {
  const { PromptEditor } = await import('../dist/cli/input.js')
  const selected = []
  const editor = new PromptEditor({ onChange: () => {} })
  editor.openRowPalette([
    { id: 'provider-profile:TWIGPINE', label: 'TWIGPINE :: qwen/qwen3-coder', value: 'TWIGPINE' },
    { id: 'provider-profile:INCEPTIONLABS', label: 'INCEPTIONLABS :: mercury-coder', value: 'INCEPTIONLABS' },
  ], 'palette', async value => { selected.push(value) })

  await editor.handleSequence('\r')
  assert.deepEqual(selected, ['TWIGPINE'])
  assert.equal(editor.snapshot().value, '')
})

test('nested palette reads resolve as cancelled when Escape closes the picker', async () => {
  const { PromptEditor } = await import('../dist/cli/input.js')
  const input = new EventEmitter()
  input.isTTY = true
  input.setRawMode = () => input
  input.resume = () => input
  input.pause = () => input
  input.setEncoding = () => input
  const output = new EventEmitter()
  output.isTTY = true
  output.columns = 80
  output.rows = 24
  output.write = () => true
  const stdinDescriptor = Object.getOwnPropertyDescriptor(process, 'stdin')
  const stdoutDescriptor = Object.getOwnPropertyDescriptor(process, 'stdout')
  Object.defineProperty(process, 'stdin', { configurable: true, get: () => input })
  Object.defineProperty(process, 'stdout', { configurable: true, get: () => output })
  try {
    const editor = new PromptEditor({ onChange: () => {} })
    editor.openRowPalette([{ id: 'provider:test', label: 'Test profile', value: 'test' }])
    const pending = editor.read({ cancelOnEscape: true })
    input.emit('data', '\x1b')
    const result = await pending
    assert.deepEqual(result, { type: 'cancel' })
  } finally {
    Object.defineProperty(process, 'stdin', stdinDescriptor)
    Object.defineProperty(process, 'stdout', stdoutDescriptor)
  }
})
