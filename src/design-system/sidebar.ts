import { clip, paint, padRight, widthOf } from './ansi.js'
import { renderProgressTrack, type ExplorationHUDModel } from './exploration-hud.js'
import { statusDescriptor, todoStatus } from './status.js'
import type { ColorCapability, Theme } from './types.js'

export type LspServerStatusItem = {
  id: string
  state: 'idle' | 'starting' | 'ready' | 'stopped' | 'error'
  errors?: number
  warnings?: number
}

export type LspStatusSnapshot = {
  enabled: boolean
  state: 'disabled' | 'idle' | 'starting' | 'ready' | 'error'
  servers: LspServerStatusItem[]
  errorCount: number
  warningCount: number
  message?: string
}

export type SidebarTodoItem = {
  id: string
  task: string
  status: 'pending' | 'in_progress' | 'done'
}

export type SidebarModel = {
  title?: string
  version: string
  cwd: string
  gitBranch?: string
  mode: string
  model: string
  provider: string
  turnActive: boolean
  exploration?: ExplorationHUDModel
  lsp?: LspStatusSnapshot
  contextTokens: number
  contextLimit: number
  contextEstimated?: boolean
  todos: SidebarTodoItem[]
  queuedCount?: number
  activeTools?: number
}

function wrapSidebarPlain(text: string, maxWidth: number, maxLines = 2): string[] {
  const safe = Math.max(6, maxWidth)
  const trimmed = text.trim()
  if (!trimmed) return []
  if (widthOf(trimmed) <= safe) return [trimmed]
  const words = trimmed.split(/\s+/)
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    if (!current) {
      if (widthOf(word) <= safe) {
        current = word
      } else {
        let rest = word
        while (rest.length > 0 && lines.length < maxLines) {
          let chunk = ''
          for (const ch of Array.from(rest)) {
            if (chunk && widthOf(chunk + ch) > safe) break
            chunk += ch
          }
          if (!chunk) chunk = Array.from(rest)[0] ?? ''
          lines.push(chunk)
          rest = rest.slice(chunk.length)
        }
      }
      continue
    }
    if (widthOf(`${current} ${word}`) <= safe) {
      current = `${current} ${word}`
    } else {
      lines.push(current)
      current = word
      if (lines.length >= maxLines) break
    }
  }
  if (current && lines.length < maxLines) lines.push(current)
  return lines.slice(0, maxLines)
}

function compactWorkspace(cwd: string, maxWidth = 28) {
  if (!cwd) return '.'
  const budget = Math.max(8, maxWidth)
  const home = process.env.HOME
  const normalized = home && cwd.startsWith(home) ? `~${cwd.slice(home.length) || '/'}` : cwd
  if (normalized.length <= budget) return normalized
  const parts = normalized.split(/[\\/]/).filter(Boolean)
  if (parts.length >= 2) {
    const tail2 = `…/${parts.slice(-2).join('/')}`
    if (tail2.length <= budget) return tail2
  }
  const tail1 = `…/${parts.at(-1) ?? ''}`
  if (tail1.length <= budget) return tail1
  return `…${normalized.slice(-(budget - 1))}`
}

function serverGlyph(state: LspServerStatusItem['state'], theme: Theme, capability: ColorCapability) {
  if (state === 'ready') return paint('●', { fg: theme.success, bg: theme.panel, capability })
  if (state === 'starting') return paint('◐', { fg: theme.info, bg: theme.panel, capability })
  if (state === 'error') return paint('×', { fg: theme.error, bg: theme.panel, capability })
  return paint('○', { fg: theme.subtle, bg: theme.panel, capability })
}

export function renderSidebar(options: {
  width: number
  height: number
  model: SidebarModel
  theme: Theme
  capability: ColorCapability
}) {
  const width = Math.max(20, options.width)
  const height = Math.max(10, options.height)
  const { model, theme, capability } = options
  const bg = theme.panel
  const padX = 2
  const innerWidth = Math.max(10, width - padX * 2)
  const sp = (n = 1) => paint(' '.repeat(n), { bg, capability })

  const row = (content = '') => {
    const clipped = clip(content, innerWidth)
    const rightPad = ' '.repeat(Math.max(0, width - padX - widthOf(clipped)))
    return padRight(`${sp(padX)}${clipped}${paint(rightPad, { bg, capability })}`, width)
  }

  const sectionHeading = (label: string, rightNote?: string) => {
    if (!rightNote) return row(paint(label, { fg: theme.text, bg, capability, attrs: { bold: true } }))
    const left = paint(label, { fg: theme.text, bg, capability, attrs: { bold: true } })
    const note = paint(clip(rightNote, Math.max(4, innerWidth - widthOf(label) - 2)), { fg: theme.muted, bg, capability })
    const gap = Math.max(1, innerWidth - widthOf(left) - widthOf(note))
    return row(`${left}${sp(gap)}${note}`)
  }

  const topBlocks: string[][] = []

  // Optional session title block (wrapped cleanly across up to 2 lines)
  if (model.title) {
    const titleLines = wrapSidebarPlain(model.title, innerWidth, 2)
    if (titleLines.length) {
      topBlocks.push(titleLines.map(line => row(paint(line, { fg: theme.text, bg, capability, attrs: { bold: true } }))))
    }
  }

  // Exploration block
  const exp = model.exploration
  const expRows: string[] = []
  if (exp?.visible) {
    const pctText = exp.percent !== undefined ? `${exp.percent}%` : exp.mode
    expRows.push(sectionHeading('Exploration', pctText))
    for (const line of wrapSidebarPlain(exp.subject, innerWidth, 2)) {
      expRows.push(row(paint(line, { fg: theme.primary, bg, capability })))
    }
    if (exp.percent !== undefined) {
      expRows.push(row(`${renderProgressTrack(exp.percent, Math.max(6, innerWidth - 5), theme, capability, theme.primary, bg)}${sp()}${paint(`${exp.percent}%`, { fg: theme.muted, bg, capability })}`))
    }
    if (exp.remainingLabel) expRows.push(row(paint(clip(exp.remainingLabel, innerWidth), { fg: theme.warning, bg, capability })))
    else if (exp.coveredLabel) expRows.push(row(paint(clip(exp.coveredLabel, innerWidth), { fg: theme.muted, bg, capability })))
    if (exp.discoveryLabel) expRows.push(row(paint(clip(exp.discoveryLabel, innerWidth), { fg: theme.muted, bg, capability })))
    expRows.push(row(paint(clip(`${exp.counts.files} files · ${exp.counts.ranges} ranges · ${exp.counts.searches} searches`, innerWidth), { fg: theme.subtle, bg, capability })))
  } else {
    expRows.push(sectionHeading('Exploration'))
    expRows.push(row(paint('Idle', { fg: theme.subtle, bg, capability })))
  }
  topBlocks.push(expRows)

  // LSP block
  const lsp = model.lsp
  const lspRows: string[] = [sectionHeading('LSP')]
  if (!lsp || !lsp.enabled || lsp.state === 'disabled') {
    lspRows.push(row(paint(clip(lsp?.message || 'LSPs are disabled', innerWidth), { fg: theme.muted, bg, capability })))
  } else if (!lsp.servers.length) {
    lspRows.push(row(paint('No active servers', { fg: theme.muted, bg, capability })))
  } else {
    for (const server of lsp.servers.slice(0, 3)) {
      const glyph = serverGlyph(server.state, theme, capability)
      const stateLabel = paint(server.state, { fg: server.state === 'error' ? theme.error : theme.subtle, bg, capability })
      const nameBudget = Math.max(4, innerWidth - 2 - widthOf(server.state) - 2)
      const name = paint(clip(server.id, nameBudget), { fg: theme.text, bg, capability })
      const gap = Math.max(1, innerWidth - 2 - widthOf(name) - widthOf(stateLabel))
      lspRows.push(row(`${glyph}${sp()}${name}${sp(gap)}${stateLabel}`))
    }
    if (lsp.errorCount > 0 || lsp.warningCount > 0) {
      lspRows.push(row(`${paint(`${lsp.errorCount} err`, { fg: lsp.errorCount ? theme.error : theme.muted, bg, capability })}${paint(' · ', { fg: theme.subtle, bg, capability })}${paint(`${lsp.warningCount} warn`, { fg: lsp.warningCount ? theme.warning : theme.muted, bg, capability })}`))
    }
  }
  topBlocks.push(lspRows)

  // Context block
  const ctxLimit = Math.max(1, model.contextLimit)
  const ctxPercent = Math.min(100, Math.round((model.contextTokens / ctxLimit) * 100))
  const tokLabel = `${model.contextEstimated ? '~' : ''}${model.contextTokens.toLocaleString()} tokens`
  const ctxColor = ctxPercent >= 85 ? theme.error : ctxPercent >= 65 ? theme.warning : theme.primary
  const contextRows: string[] = [
    sectionHeading('Context'),
    row(paint(clip(tokLabel, innerWidth), { fg: theme.muted, bg, capability })),
    row(`${renderProgressTrack(ctxPercent, Math.max(6, innerWidth - 11), theme, capability, ctxColor, bg)}${sp()}${paint(`${ctxPercent}% used`, { fg: theme.muted, bg, capability })}`),
  ]
  topBlocks.push(contextRows)

  // Todo block (wraps each task cleanly across up to 2 lines)
  const activeTodos = model.todos.filter(item => item.status !== 'done')
  const doneCount = model.todos.filter(item => item.status === 'done').length
  const todoRows: string[] = [
    sectionHeading('Todo', model.todos.length ? `${doneCount}/${model.todos.length}` : undefined),
  ]
  if (!model.todos.length) {
    todoRows.push(row(paint('No active tasks', { fg: theme.subtle, bg, capability })))
  } else {
    const shownTodos = (activeTodos.length ? activeTodos : model.todos).slice(0, 4)
    for (const item of shownTodos) {
      const descriptor = statusDescriptor(todoStatus(item.status))
      const color = item.status === 'in_progress' ? theme.primary : item.status === 'done' ? theme.success : theme.muted
      const markerWidth = widthOf(descriptor.marker) + 1
      const taskLines = wrapSidebarPlain(item.task, Math.max(6, innerWidth - markerWidth), 2)
      taskLines.forEach((line, idx) => {
        const lead = idx === 0 ? `${paint(descriptor.marker, { fg: color, bg, capability })}${sp()}` : sp(markerWidth)
        todoRows.push(row(`${lead}${paint(line, { fg: item.status === 'done' ? theme.muted : theme.text, bg, capability })}`))
      })
    }
    if (activeTodos.length > shownTodos.length) {
      todoRows.push(row(paint(`+${activeTodos.length - shownTodos.length} more`, { fg: theme.subtle, bg, capability })))
    }
  }
  topBlocks.push(todoRows)

  // Bottom anchor block
  const bottomRows: string[] = []
  const queueOrTools: string[] = []
  if (model.activeTools) queueOrTools.push(`${model.activeTools} tool${model.activeTools === 1 ? '' : 's'} active`)
  if (model.queuedCount) queueOrTools.push(`${model.queuedCount} queued`)
  if (queueOrTools.length) {
    bottomRows.push(row(paint(clip(queueOrTools.join(' · '), innerWidth), { fg: theme.info, bg, capability })))
  }
  const branchSuffix = model.gitBranch ? `:${model.gitBranch}` : ''
  const workspaceText = `${compactWorkspace(model.cwd, Math.max(8, innerWidth - branchSuffix.length))}${branchSuffix}`
  bottomRows.push(row(paint(clip(workspaceText, innerWidth), { fg: theme.muted, bg, capability })))
  const dot = paint('●', { fg: model.turnActive ? theme.info : theme.success, bg, capability })
  const brand = `${dot}${sp()}${paint('TermAgent', { fg: theme.text, bg, capability, attrs: { bold: true } })}${sp()}${paint(model.version, { fg: theme.muted, bg, capability })}`
  bottomRows.push(row(brand))

  const assemble = (compactGap: boolean): string[] => {
    const out: string[] = [row()]
    topBlocks.forEach((block, index) => {
      out.push(...block)
      if (index < topBlocks.length - 1 && !compactGap) out.push(row())
    })
    return out
  }

  let body = assemble(false)
  const budget = Math.max(0, height - bottomRows.length - 1)
  if (body.length > budget) body = assemble(true)
  if (body.length > budget) body = body.slice(0, budget)

  const fillerCount = Math.max(0, height - body.length - bottomRows.length)
  const filler = Array.from({ length: fillerCount }, () => row())
  return [...body, ...filler, ...bottomRows].slice(0, height)
}
