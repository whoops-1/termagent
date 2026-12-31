import { clip, paint, padRight, widthOf } from './ansi.js'
import type { ColorCapability, Theme } from './types.js'
import { contentWidth, centeredFrame } from './geometry.js'

export type SurfaceTone = 'normal' | 'info' | 'success' | 'warning' | 'error'

function toneColor(tone: SurfaceTone, theme: Theme) {
  if (tone === 'success') return theme.success
  if (tone === 'warning') return theme.warning
  if (tone === 'error') return theme.error
  if (tone === 'info') return theme.primary
  return theme.primary
}

export function renderDialogFrame(options: {
  width: number
  height: number
  title: string
  subtitle?: string
  content: string[]
  footer?: string
  theme: Theme
  capability: ColorCapability
  tone?: SurfaceTone
  maxWidth?: number
  preserveAnsi?: boolean
}) {
  const { width, height, title, subtitle, theme, capability } = options
  const frame = centeredFrame(width, options.maxWidth ?? 78, 28, options.maxWidth ?? 78)
  const modalWidth = frame.frameWidth
  const left = frame.left
  const right = frame.right
  const innerWidth = contentWidth(modalWidth, { borderLeft: 1, borderRight: 1, paddingLeft: 1, paddingRight: 1 })
  const accentColor = toneColor(options.tone ?? 'normal', theme)
  const prefix = paint(' '.repeat(left), { bg: theme.background, capability })
  const suffix = paint(' '.repeat(right), { bg: theme.background, capability })
  const borderL = paint('│', { fg: theme.border, bg: theme.panel, capability })
  const borderR = paint('│', { fg: theme.border, bg: theme.panel, capability })
  const padL = paint(' ', { bg: theme.panel, capability })
  const padR = paint(' ', { bg: theme.panel, capability })
  const preserveAnsi = options.preserveAnsi ?? true

  const panelBgOpen = capability === 'plain' ? '' : paint('', { bg: theme.panel, capability }).replace(/\x1b\[0m$/, '')
  const inner = (text: string, fg?: string, attrs?: Parameters<typeof paint>[1]['attrs']) => {
    const clipped = clip(text, innerWidth)
    const padLen = Math.max(0, innerWidth - widthOf(clipped))
    const rendered = preserveAnsi && !fg && !attrs
      ? `${panelBgOpen}${clipped.replace(/\x1b\[0m/g, `\x1b[0m${panelBgOpen}`)}${paint(' '.repeat(padLen), { bg: theme.panel, capability })}`
      : paint(`${clipped}${' '.repeat(padLen)}`, { fg: fg ?? theme.text, bg: theme.panel, attrs, capability })
    return `${prefix}${borderL}${padL}${rendered}${padR}${borderR}${suffix}`
  }

  const topRule = `${prefix}${paint(`╭${'─'.repeat(Math.max(0, modalWidth - 2))}╮`, { fg: theme.border, bg: theme.panel, capability })}${suffix}`
  const divider = `${prefix}${paint(`├${'─'.repeat(Math.max(0, modalWidth - 2))}┤`, { fg: theme.border, bg: theme.panel, capability })}${suffix}`
  const bottomRule = `${prefix}${paint(`╰${'─'.repeat(Math.max(0, modalWidth - 2))}╯`, { fg: theme.border, bg: theme.panel, capability })}${suffix}`

  const escHint = 'esc'
  const hasDiamond = title.startsWith('◆ ')
  const leadGlyph = hasDiamond ? '◆' : '■'
  const cleanTitle = hasDiamond ? title.slice(2) : title
  const titleBudget = Math.max(4, innerWidth - escHint.length - 4)
  const titleText = clip(cleanTitle, titleBudget)
  const titleGap = Math.max(1, innerWidth - widthOf(titleText) - 2 - escHint.length)
  const titleRow = `${prefix}${borderL}${padL}${paint(leadGlyph, { fg: accentColor, bg: theme.panel, capability })}${paint(' ', { bg: theme.panel, capability })}${paint(titleText, { fg: theme.text, bg: theme.panel, attrs: { bold: true }, capability })}${paint(' '.repeat(titleGap), { bg: theme.panel, capability })}${paint(escHint, { fg: theme.subtle, bg: theme.panel, capability })}${padR}${borderR}${suffix}`

  const rows: string[] = [topRule, titleRow]
  if (subtitle) rows.push(inner(subtitle, theme.muted))
  rows.push(divider)

  const footerRows = options.footer ? 2 : 0
  const available = Math.max(1, height - rows.length - 1 - footerRows)
  const content = options.content.slice(0, available)
  for (const item of content) rows.push(inner(item))
  while (rows.length < height - 1 - footerRows) rows.push(inner(''))
  if (options.footer) {
    rows.push(divider)
    rows.push(inner(options.footer, theme.subtle))
  }
  rows.push(bottomRule)

  return rows.slice(0, height).map(row => padRight(row, width))
}

export type DockFrameOptions = {
  width: number
  title: string
  content: string[]
  footer?: string
  theme: Theme
  capability: ColorCapability
  tone?: SurfaceTone
  maxWidth?: number
}

export function renderDockFrame(options: DockFrameOptions) {
  const width = Math.max(24, options.width)
  const frame = centeredFrame(width, options.maxWidth ?? width - 2, 20, options.maxWidth ?? width - 2)
  const frameWidth = frame.frameWidth
  const left = frame.left
  const right = frame.right
  const innerWidth = contentWidth(frameWidth, { borderLeft: 1, borderRight: 1, paddingLeft: 1, paddingRight: 1 })
  const color = toneColor(options.tone ?? 'normal', options.theme)
  const { theme, capability } = options
  const prefix = ' '.repeat(left)
  const suffix = ' '.repeat(right)
  const rail = paint('┃', { fg: color, bg: theme.panel, capability })
  const trailBorder = paint(' ', { bg: theme.panel, capability })

  const surfaceLine = (rendered: string, rawLen: number) => {
    const pad = paint(' '.repeat(Math.max(0, innerWidth - rawLen)), { bg: theme.panel, capability })
    return `${prefix}${rail}${paint(' ', { bg: theme.panel, capability })}${rendered}${pad}${trailBorder}${suffix}`
  }

  const rows: string[] = []
  const titleText = clip(options.title, Math.max(4, innerWidth - 2))
  rows.push(surfaceLine(
    `${paint('■', { fg: color, bg: theme.panel, capability })} ${paint(titleText, { fg: theme.text, bg: theme.panel, attrs: { bold: true }, capability })}`,
    widthOf(titleText) + 2,
  ))
  for (const value of options.content) {
    const clipped = clip(value, innerWidth)
    rows.push(surfaceLine(clipped, widthOf(clipped)))
  }
  if (options.footer) {
    const clipped = clip(options.footer, innerWidth)
    rows.push(surfaceLine(paint(clipped, { fg: theme.subtle, bg: theme.panel, capability }), widthOf(clipped)))
  }
  return rows.map((row) => padRight(row, width))
}

export function renderSectionHeader(title: string, width: number, theme: Theme, capability: ColorCapability, tone: SurfaceTone = 'normal') {
  const color = toneColor(tone, theme)
  const label = ` ${title} `
  return padRight(
    `${paint(label, { fg: color, attrs: { bold: true }, capability })}${paint('─'.repeat(Math.max(0, width - widthOf(label))), { fg: theme.border, capability })}`,
    width,
  )
}

export function renderStatusCallout(options: {
  width: number
  title: string
  detail?: string
  tone: SurfaceTone
  theme: Theme
  capability: ColorCapability
}) {
  const icon = options.tone === 'success' ? '✓' : options.tone === 'warning' ? '!' : options.tone === 'error' ? '×' : options.tone === 'info' ? 'i' : '·'
  const color = toneColor(options.tone, options.theme)
  const title = paint(`${icon} ${options.title}`, { fg: color, attrs: { bold: true }, capability: options.capability })
  const detail = options.detail ? ` ${paint(options.detail, { fg: options.theme.muted, capability: options.capability })}` : ''
  return padRight(clip(`  ${title}${detail}`, options.width), options.width)
}
