import { clip, paint, padRight, widthOf } from './ansi.js'
import type { ColorCapability, Theme } from './types.js'

export type ComposerState = 'ready' | 'working' | 'queued' | 'question' | 'permission' | 'compacting' | 'error'

export type ComposerMeta = {
  state?: ComposerState
  provider?: string
  model?: string
  mode?: string
  contextTokens?: number
  contextLimit?: number
  contextEstimated?: boolean
  queuedCount?: number
  activeTools?: number
  workspace?: string
  connection?: 'connected' | 'unknown' | 'error'
  hint?: string
  tip?: string
  modelLine?: string
}

function compactTokens(value: number | undefined) {
  if (value == null || !Number.isFinite(value)) return '0'
  if (value >= 1000000) return `${(value / 1000000).toFixed(1)}M`
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 10000 ? 0 : 1)}K`
  return String(Math.max(0, Math.round(value)))
}

function stateLabel(state: ComposerState, queued: number) {
  switch (state) {
    case 'working': return queued ? `Working · ${queued} queued` : 'Working'
    case 'queued': return `${queued} queued`
    case 'question': return 'Needs answer'
    case 'permission': return 'Permission required'
    case 'compacting': return 'Compacting'
    case 'error': return 'Error'
    default: return ''
  }
}

function stateIcon(state: ComposerState) {
  switch (state) {
    case 'working': return '◐'
    case 'queued': return '⋯'
    case 'question': return '?'
    case 'permission': return '!'
    case 'compacting': return '↻'
    case 'error': return '×'
    default: return '●'
  }
}

function railColorFor(state: ComposerState, mode: string | undefined, theme: Theme) {
  if (state === 'error') return theme.error
  if (state === 'permission') return theme.warning
  if (state === 'question') return theme.info
  if (state === 'compacting') return theme.secondary
  if (state === 'working') return theme.primary
  const m = (mode ?? '').toLowerCase()
  if (m === 'plan' || m === 'explore' || m === 'ask') return theme.secondary
  return theme.primary
}

function cursorText(value: string, column: number, capability: ColorCapability) {
  if (capability === 'plain') return value
  const chars = Array.from(value)
  let used = 0
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!
    const w = widthOf(ch)
    if (column < used + w) return `${chars.slice(0, i).join('')}\x1b[7m${ch}\x1b[27m${chars.slice(i + 1).join('')}`
    used += w
  }
  return `${value}\x1b[7m \x1b[27m`
}

function wrapInputLine(line: string, maxWidth: number): string[] {
  const safe = Math.max(8, maxWidth)
  if (!line || widthOf(line) <= safe) return [line]
  const out: string[] = []
  let cur = ''
  let curW = 0
  for (const ch of Array.from(line)) {
    const w = widthOf(ch)
    if (cur && curW + w > safe) {
      out.push(cur)
      cur = ch
      curW = w
    } else {
      cur += ch
      curW += w
    }
  }
  if (cur) out.push(cur)
  return out
}

function densityFor(width: number): 'wide' | 'medium' | 'small' {
  if (width >= 80) return 'wide'
  if (width >= 50) return 'medium'
  return 'small'
}

function surfaceRow(width: number, railColor: string, inner: string, theme: Theme, capability: ColorCapability) {
  const rail = paint('┃', { fg: railColor, bg: theme.panel, capability })
  const padLen = Math.max(0, width - 1 - widthOf(inner))
  const fill = padLen > 0 ? paint(' '.repeat(padLen), { bg: theme.panel, capability }) : ''
  return `${rail}${inner}${fill}`
}

export function composerStateFrom(input: {
  turnActive: boolean
  queuedCount: number
  permission: boolean
  question: boolean
  statusTone?: 'dim' | 'warn' | 'error'
  activityPhase?: string
}): ComposerState {
  if (input.permission) return 'permission'
  if (input.question) return 'question'
  if (input.statusTone === 'error') return 'error'
  if (input.activityPhase === 'compacting') return 'compacting'
  if (input.turnActive) return 'working'
  return input.queuedCount ? 'queued' : 'ready'
}

export function renderComposer(options: {
  width: number
  inputLines: string[]
  inputCursor?: { row: number; column: number }
  showCursor?: boolean
  hiddenAbove?: boolean
  hiddenBelow?: boolean
  meta: ComposerMeta
  theme: Theme
  capability: ColorCapability
  hint?: string
}) {
  const width = Math.max(24, options.width)
  const density = densityFor(width)
  const { meta, theme, capability } = options
  const state = meta.state ?? 'ready'
  const queued = meta.queuedCount ?? 0
  const railColor = railColorFor(state, meta.mode, theme)
  const out: string[] = []

  // Exact inner text width matching promptTextWidth(width) = width - 7
  const innerBudget = Math.max(10, width - 7)
  const rawInputLines = options.inputLines.length ? options.inputLines : ['']
  const maxInputRows = density === 'wide' ? 6 : density === 'medium' ? 5 : 4

  // Guarantee no input line ever clips with "...": re-wrap if a caller passes an unwrapped line
  const expanded: Array<{ text: string; sourceRow: number; colOffset: number }> = []
  rawInputLines.forEach((line, sourceRow) => {
    const chunks = wrapInputLine(line, innerBudget)
    let offset = 0
    for (const chunk of chunks) {
      expanded.push({ text: chunk, sourceRow, colOffset: offset })
      offset += widthOf(chunk)
    }
  })

  const rawCursorRow = options.inputCursor?.row ?? 0
  const rawCursorCol = options.inputCursor?.column ?? 0
  let visualCursorRow = expanded.length - 1
  let visualCursorCol = rawCursorCol
  for (let i = 0; i < expanded.length; i++) {
    const item = expanded[i]!
    if (item.sourceRow !== rawCursorRow) continue
    const endCol = item.colOffset + widthOf(item.text)
    const isLastForSource = i === expanded.length - 1 || expanded[i + 1]!.sourceRow !== rawCursorRow
    if (rawCursorCol <= endCol || isLastForSource) {
      visualCursorRow = i
      visualCursorCol = Math.max(0, rawCursorCol - item.colOffset)
      break
    }
  }

  const start = Math.max(0, Math.min(visualCursorRow - Math.floor(maxInputRows / 2), Math.max(0, expanded.length - maxInputRows)))
  const visibleInput = expanded.slice(start, start + maxInputRows)
  const isEmpty = rawInputLines.length === 1 && !rawInputLines[0]

  // Crisp top hairline rule (Claude Code inspired separation)
  out.push(paint('─'.repeat(width), { fg: theme.border, capability }))

  // Prompt input rows — NEVER truncated with "..."
  visibleInput.forEach((item, index) => {
    const globalIdx = start + index
    const atTop = (options.hiddenAbove || start > 0) && index === 0
    const atBottom = (options.hiddenBelow || start + visibleInput.length < expanded.length) && index === visibleInput.length - 1
    const prefixGlyph = atTop ? '↑' : index === 0 ? '❯' : '·'
    const prefix = paint(` ${prefixGlyph} `, {
      fg: index === 0 ? railColor : theme.subtle,
      bg: theme.panel,
      capability,
      attrs: index === 0 ? { bold: true } : undefined,
    })
    const suffix = atBottom ? paint(' ↓', { fg: theme.subtle, bg: theme.panel, capability }) : ''
    const isCursorRow = options.showCursor && options.inputCursor && globalIdx === visualCursorRow

    let content: string
    if (isEmpty && index === 0 && !isCursorRow) {
      const placeholder = density === 'small' ? 'Ask TermAgent…' : 'Ask TermAgent anything…  (/ commands · \\↵ or ctrl+j newline)'
      content = paint(clip(placeholder, innerBudget), { fg: theme.subtle, bg: theme.panel, capability })
    } else if (isEmpty && index === 0 && isCursorRow) {
      const placeholder = density === 'small' ? ' Ask…' : ' Ask TermAgent anything…  (/ commands · \\↵ newline)'
      const glyph = capability === 'plain' ? ' ' : paint('\x1b[7m \x1b[27m', { fg: theme.text, bg: theme.panel, capability })
      content = `${glyph}${paint(clip(placeholder, Math.max(0, innerBudget - 1)), { fg: theme.subtle, bg: theme.panel, capability })}`
    } else {
      const rendered = isCursorRow ? cursorText(item.text, visualCursorCol, capability) : item.text
      content = paint(rendered, { fg: theme.text, bg: theme.panel, capability })
    }

    out.push(surfaceRow(width, railColor, `${prefix}${content}${suffix}`, theme, capability))
  })

  // Integrated calm metadata bar inside the bottom of the composer surface
  const modeRaw = meta.mode ? meta.mode[0]!.toUpperCase() + meta.mode.slice(1) : 'Build'
  const modeColor = railColorFor('ready', meta.mode, theme)
  const modelRaw = meta.model || 'unconfigured'
  const providerRaw = meta.provider ? ` ${meta.provider}` : ''

  const statusText = density === 'small' && state === 'working' && queued
    ? `Working·${queued}q`
    : stateLabel(state, queued)
  const ctxPct = meta.contextLimit && meta.contextTokens
    ? Math.min(100, Math.round((meta.contextTokens / meta.contextLimit) * 100))
    : 0
  const ctxText = meta.contextTokens
    ? `${meta.contextEstimated ? '~' : ''}${compactTokens(meta.contextTokens)} (${ctxPct}%)`
    : ''

  const rightSegments: string[] = []
  let rightRawWidth = 0
  if (meta.connection === 'error') {
    rightSegments.push(paint('offline', { fg: theme.error, bg: theme.panel, capability }))
    rightRawWidth += 7
  }
  if (statusText) {
    const icon = stateIcon(state)
    const seg = `${icon} ${statusText}`
    rightSegments.push(paint(seg, { fg: railColor, bg: theme.panel, capability }))
    rightRawWidth += widthOf(seg) + (rightSegments.length > 1 ? 3 : 0)
  }
  if (ctxText && density !== 'small') {
    rightSegments.push(paint(ctxText, { fg: theme.subtle, bg: theme.panel, capability }))
    rightRawWidth += widthOf(ctxText) + (rightSegments.length > 1 ? 3 : 0)
  }

  const leftBudget = Math.max(4, width - 4 - rightRawWidth - (rightSegments.length ? 2 : 0))
  const modeClipped = clip(modeRaw, leftBudget)
  const modePainted = paint(modeClipped, { fg: modeColor, bg: theme.panel, capability, attrs: { bold: true } })
  const sep = paint('  ', { bg: theme.panel, capability })
  const remainingForModel = Math.max(0, leftBudget - widthOf(modeClipped) - 2)
  const modelClipped = remainingForModel >= 3 ? clip(modelRaw, remainingForModel) : ''
  const modelPainted = modelClipped ? paint(modelClipped, { fg: theme.text, bg: theme.panel, capability }) : ''
  const remainingForProvider = Math.max(0, remainingForModel - widthOf(modelClipped))
  const providerClipped = density !== 'small' && remainingForProvider > 3 ? clip(providerRaw, remainingForProvider) : ''
  const providerPainted = providerClipped ? paint(providerClipped, { fg: theme.subtle, bg: theme.panel, capability }) : ''

  const leftInner = ` ${modePainted}${modelPainted ? `${sep}${modelPainted}` : ''}${providerPainted}`
  const rightInner = rightSegments.length ? rightSegments.join(paint(' · ', { fg: theme.border, bg: theme.panel, capability })) : ''
  const gapLen = Math.max(1, width - 1 - widthOf(leftInner) - widthOf(rightInner) - 1)
  const gap = paint(' '.repeat(gapLen), { bg: theme.panel, capability })
  const metaRow = rightInner ? `${leftInner}${gap}${rightInner} ` : leftInner

  out.push(surfaceRow(width, railColor, metaRow, theme, capability))
  out.push(paint('─'.repeat(width), { fg: theme.border, capability }))

  return out.map(row => padRight(row, width))
}
