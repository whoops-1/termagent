import { clip, paint, padRight, widthOf } from './ansi.js'
import { renderMarkdown } from './markdown.js'
import type { ColorCapability, Theme } from './types.js'
import { toolStatus } from './status.js'
import { contentWidth } from './geometry.js'
import { SPINNER_FRAMES } from './motion.js'

export type TranscriptTool = {
  name: string
  summary: string
  running?: boolean
  waiting?: boolean
  failed?: boolean
  frame?: number
  durationMs?: number
  additions?: number
  deletions?: number
  hasDiff?: boolean
}

export type TranscriptSystem = {
  text: string
  tone?: 'dim' | 'warn' | 'error'
}

export type AssistantTurnMeta = {
  mode?: string
  model?: string
  durationMs?: number
}

function renderRailSurfaceRow(
  text: string,
  width: number,
  railColor: string,
  surfaceColor: string,
  textColor: string,
  capability: ColorCapability,
) {
  const innerWidth = Math.max(1, width - 4)
  const body = `  ${clip(text, innerWidth)}`
  const padLen = Math.max(0, width - 1 - widthOf(body))
  const rail = paint('┃', { fg: railColor, bg: surfaceColor, capability })
  const content = paint(body, { fg: textColor, bg: surfaceColor, capability })
  const trail = padLen > 0 ? paint(' '.repeat(padLen), { bg: surfaceColor, capability }) : ''
  return `${rail}${content}${trail}`
}

export function renderUserTurn(options: {
  text: string
  width: number
  theme: Theme
  capability: ColorCapability
}) {
  const { text, width, theme, capability } = options
  const bodyWidth = Math.max(8, contentWidth(width, { borderLeft: 1, borderRight: 0, paddingLeft: 2, paddingRight: 2 }))
  const body = renderMarkdown(text, { width: bodyWidth, theme, capability })
  const blankRail = renderRailSurfaceRow('', width, theme.user, theme.surface, theme.text, capability)
  const rows = [
    blankRail,
    ...body.map(line => renderRailSurfaceRow(line, width, theme.user, theme.surface, theme.text, capability)),
    blankRail,
    '',
  ]
  return rows.map(row => padRight(row, width))
}

export function renderAssistantTurn(options: {
  text: string
  reasoning?: string
  width: number
  theme: Theme
  capability: ColorCapability
  reasoningVisible?: boolean
  meta?: AssistantTurnMeta
}) {
  const { text, reasoning, width, theme, capability, reasoningVisible = false, meta } = options
  const rows: string[] = []
  const bodyWidth = Math.max(8, contentWidth(width, { borderLeft: 0, borderRight: 0, paddingLeft: 2, paddingRight: 2 }))
  if (reasoning) {
    const chars = reasoning.length.toLocaleString()
    const hintLabel = width >= 48 ? '[ctrl+e to inspect]' : '[ctrl+e]'
    const charsLabel = width >= 48 ? `· ${chars} chars` : `· ${chars}c`
    const reasoningSummary = `${paint('~', { fg: theme.reasoning, capability })} ${paint('Thought', { fg: theme.muted, capability })} ${paint(charsLabel, { fg: theme.subtle, capability })} ${paint(hintLabel, { fg: theme.subtle, capability })}`
    rows.push(`  ${reasoningSummary}`)
    if (reasoningVisible) {
      const reasoningLines = renderMarkdown(reasoning, { width: Math.max(8, bodyWidth - 2), theme, capability })
      rows.push(...reasoningLines.map(line => `  ${paint('│', { fg: theme.border, capability })} ${paint(line, { fg: theme.muted, capability })}`))
    }
    rows.push('')
  }
  if (text) {
    const body = renderMarkdown(text, { width: bodyWidth, theme, capability })
    rows.push(...body.map(line => `  ${line}`))
  } else if (!reasoning) {
    rows.push(`  ${paint('~ Thinking…', { fg: theme.subtle, capability })}`)
  }
  if (meta && (meta.mode || meta.model)) {
    const modeLabel = meta.mode ? meta.mode[0]!.toUpperCase() + meta.mode.slice(1) : 'Build'
    const parts = [
      paint('■', { fg: theme.primary, capability }),
      paint(modeLabel, { fg: theme.muted, capability, attrs: { bold: true } }),
      ...(meta.model ? [paint('·', { fg: theme.subtle, capability }), paint(meta.model, { fg: theme.subtle, capability })] : []),
      ...(meta.durationMs != null && meta.durationMs >= 1000 ? [paint('·', { fg: theme.subtle, capability }), paint(`${(meta.durationMs / 1000).toFixed(1)}s`, { fg: theme.subtle, capability })] : []),
    ]
    rows.push('')
    rows.push(`  ${parts.join(' ')}`)
  }
  rows.push('')
  return rows.map(row => padRight(row, width))
}

// Tool call glyph & verb table imported from experimental TermAgent design system
function toolMeta(name: string, summary: string): { glyph: string; verb: string; detail: string; kind: 'read' | 'edit' | 'exec' | 'other' } {
  const cleanSummary = summary.trim()
  const n = name.toLowerCase()
  switch (n) {
    case 'grep':
    case 'search':
    case 'ripgrep':
    case 'grep_search':
      return { glyph: '✱', verb: 'Grep', detail: cleanSummary, kind: 'read' }
    case 'glob':
    case 'find_files':
    case 'list_files':
    case 'ls':
      return { glyph: '✱', verb: 'Glob', detail: cleanSummary, kind: 'read' }
    case 'repo_map':
      return { glyph: '✱', verb: 'Map', detail: cleanSummary, kind: 'read' }
    case 'read_file':
    case 'read':
    case 'view_file':
      return { glyph: '▪', verb: 'Read', detail: cleanSummary, kind: 'read' }
    case 'edit_file':
    case 'edit':
      return { glyph: '±', verb: 'Edit', detail: cleanSummary, kind: 'edit' }
    case 'apply_patch':
    case 'patch_file':
      return { glyph: '±', verb: 'Patch', detail: cleanSummary, kind: 'edit' }
    case 'write_file':
    case 'write':
    case 'create_file':
      return { glyph: '±', verb: 'Write', detail: cleanSummary, kind: 'edit' }
    case 'bash':
    case 'shell':
    case 'run_command':
    case 'exec':
      return { glyph: '$', verb: '', detail: cleanSummary.replace(/^\$\s*/, ''), kind: 'exec' }
    case 'question':
    case 'ask_user':
      return { glyph: '~', verb: 'Asking', detail: cleanSummary, kind: 'other' }
    case 'task':
    case 'background_agent':
    case 'parallel_agent':
    case 'subagent':
    case 'agent':
      return { glyph: '◈', verb: 'Agent', detail: cleanSummary, kind: 'other' }
    case 'verify_project':
      return { glyph: '≡', verb: 'Verify', detail: cleanSummary, kind: 'other' }
    case 'todo_write':
    case 'todo_read':
    case 'todo':
      return { glyph: '≡', verb: 'Todo', detail: cleanSummary, kind: 'other' }
    case 'web_search':
    case 'search_web':
      return { glyph: '◇', verb: 'Web', detail: cleanSummary, kind: 'read' }
    case 'web_fetch':
    case 'fetch_url':
      return { glyph: '◇', verb: 'Fetch', detail: cleanSummary, kind: 'read' }
    default:
      if (n.startsWith('lsp_')) return { glyph: '◈', verb: name.replace(/^lsp_/i, 'LSP '), detail: cleanSummary, kind: 'other' }
      return { glyph: '▪', verb: name, detail: cleanSummary, kind: 'other' }
  }
}

function wrapPlain(text: string, maxWidth: number): string[] {
  const safe = Math.max(8, maxWidth)
  if (!text || widthOf(text) <= safe) return [text]
  const words = text.split(/(\s+)/)
  const out: string[] = []
  let line = ''
  for (const part of words) {
    if (!part) continue
    if (line && widthOf(line + part) > safe) {
      out.push(line.trimEnd())
      line = part.trimStart()
      while (widthOf(line) > safe) {
        let chunk = ''
        for (const ch of Array.from(line)) {
          if (chunk && widthOf(chunk + ch) > safe) break
          chunk += ch
        }
        out.push(chunk)
        line = line.slice(chunk.length)
      }
    } else {
      line += part
    }
  }
  if (line.trim()) out.push(line.trimEnd())
  return out.length ? out : ['']
}

export function renderToolActivity(options: {
  tool: TranscriptTool
  width: number
  theme: Theme
  capability: ColorCapability
}) {
  const { tool, width, theme, capability } = options
  const uiStatus = toolStatus({ running: tool.running, waiting: tool.waiting, failed: tool.failed })
  const meta = toolMeta(tool.name, tool.summary)
  const glyph = uiStatus === 'failed'
    ? '×'
    : uiStatus === 'waiting'
      ? '▲'
      : uiStatus === 'working'
        ? (SPINNER_FRAMES[(tool.frame ?? 0) % SPINNER_FRAMES.length] ?? '~')
        : meta.glyph
  const glyphColor = uiStatus === 'failed'
    ? theme.error
    : uiStatus === 'waiting'
      ? theme.warning
      : uiStatus === 'working'
        ? theme.primary
        : meta.kind === 'edit'
          ? theme.primary
          : meta.kind === 'exec'
            ? theme.assistant
            : theme.tool

  const labelRaw = meta.verb ? `  ${glyph} ${meta.verb}` : `  ${glyph}`
  const labelPainted = `  ${paint(glyph, { fg: glyphColor, capability })}${meta.verb ? ` ${paint(meta.verb, { fg: uiStatus === 'working' ? theme.text : theme.muted, capability, attrs: uiStatus === 'working' ? { bold: true } : undefined })}` : ''}`

  const tailParts: string[] = []
  let tailRawLen = 0
  if (tool.hasDiff) {
    const addRaw = `+${tool.additions ?? 0}`
    const delRaw = `-${tool.deletions ?? 0}`
    tailParts.push(`${paint(addRaw, { fg: theme.success, capability })} ${paint(delRaw, { fg: theme.error, capability })}`)
    tailRawLen += addRaw.length + 1 + delRaw.length + 2
  }
  if (uiStatus === 'waiting') {
    tailParts.push(paint('awaiting approval', { fg: theme.warning, capability }))
    tailRawLen += 19
  } else if (uiStatus === 'failed') {
    tailParts.push(paint('failed', { fg: theme.error, capability }))
    tailRawLen += 8
  } else if (uiStatus === 'working') {
    tailParts.push(paint('running…', { fg: theme.primary, capability }))
    tailRawLen += 10
  } else if (tool.durationMs != null && tool.durationMs >= 200) {
    const dur = `${(tool.durationMs / 1000).toFixed(1)}s`
    tailParts.push(paint(dur, { fg: theme.subtle, capability }))
    tailRawLen += dur.length + 2
  }

  const tail = tailParts.length ? `  ${tailParts.join('  ')}` : ''
  const firstBudget = Math.max(12, width - widthOf(labelRaw) - tailRawLen - 2)

  // Wrap long tool arguments onto indented continuation lines instead of clipping with "..."
  const summaryLines = meta.detail && meta.detail !== '{}' ? wrapPlain(meta.detail, firstBudget) : []
  const firstSummary = summaryLines[0]
    ? ` ${paint(summaryLines[0], { fg: uiStatus === 'working' ? theme.text : theme.subtle, capability })}`
    : ''

  const rows = [padRight(`${labelPainted}${firstSummary}${tail}`, width)]
  for (let i = 1; i < Math.min(3, summaryLines.length); i++) {
    rows.push(padRight(`      ${paint(summaryLines[i]!, { fg: theme.subtle, capability })}`, width))
  }
  return rows
}

export function renderSystemRow(options: {
  system: TranscriptSystem
  width: number
  theme: Theme
  capability: ColorCapability
}) {
  const { system, width, theme, capability } = options
  const color = system.tone === 'error' ? theme.error : system.tone === 'warn' ? theme.warning : theme.subtle
  const icon = system.tone === 'error' ? '×' : system.tone === 'warn' ? '!' : '·'
  const bodyWidth = Math.max(8, contentWidth(width, { borderLeft: 1, borderRight: 0, paddingLeft: 2, paddingRight: 2 }))
  const lines = system.text.split(/\r?\n/)
  const out = lines.flatMap(line => {
    const chunks = renderMarkdown(line, { width: bodyWidth, theme, capability })
    return chunks.map(chunk => `  ${paint(icon, { fg: color, capability })} ${paint(chunk, { fg: system.tone === 'error' ? theme.error : system.tone === 'warn' ? theme.warning : theme.muted, capability })}`)
  })
  out.push('')
  return out.map(line => padRight(line, width))
}
