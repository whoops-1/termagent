import { clip, paint, padRight, widthOf } from './ansi.js'
import type { ColorCapability, Theme } from './types.js'

export type FooterContext = 'prompt' | 'picker' | 'modal' | 'inspector' | 'activity' | 'dock'

function keyPair(key: string, label: string, theme: Theme, capability: ColorCapability) {
  return `${paint(key, { fg: theme.text, capability })} ${paint(label, { fg: theme.subtle, capability })}`
}

function compactCwd(cwd: string, maxWidth: number) {
  if (!cwd) return ''
  const home = process.env.HOME || ''
  const friendly = home && cwd.startsWith(home) ? `~${cwd.slice(home.length)}` : cwd
  if (widthOf(friendly) <= maxWidth) return friendly
  if (maxWidth <= 4) return clip(friendly, maxWidth)
  return `…${friendly.slice(-(maxWidth - 1))}`
}

export function renderFooter(options: {
  width: number
  cwd: string
  context: FooterContext
  theme: Theme
  capability: ColorCapability
  vim?: boolean
  turnActive?: boolean
}) {
  const { width, theme, capability } = options
  const wide = width >= 78
  const medium = width >= 54

  const pairs: Array<[string, string]> = options.context === 'inspector'
    ? [['↑↓', 'scroll'], ['pgup/dn', 'page'], ['esc', 'close']]
    : options.context === 'picker'
      ? [['↑↓', 'select'], ['↵', 'choose'], ['esc', 'close']]
      : options.context === 'modal' || options.context === 'dock'
        ? (options.turnActive ? [['↑↓', 'select'], ['↵', 'confirm']] : [['↑↓', 'select'], ['↵', 'confirm'], ['esc', 'cancel']])
        : options.context === 'activity'
          ? (wide ? [['tab', 'mode'], ['ctrl+e', 'thought'], ['ctrl+o', 'details']] : [['ctrl+e', 'thought'], ['ctrl+o', 'details']])
          : wide
            ? [['tab', 'mode'], ['ctrl+p', 'commands'], ['ctrl+e', 'thought'], ['ctrl+o', 'details']]
            : medium
              ? [['tab', 'mode'], ['ctrl+p', 'commands']]
              : [['ctrl+p', 'cmds']]

  const right = pairs.map(([k, l]) => keyPair(k, l, theme, capability)).join('   ')
  const rightW = widthOf(right)

  let left: string
  if (options.turnActive) {
    const dot = paint('•', { fg: theme.primary, capability })
    const vim = options.vim ? paint('  vim', { fg: theme.secondary, capability }) : ''
    left = ` ${dot} ${keyPair('esc', 'interrupt', theme, capability)}${vim}`
  } else {
    const leftBudget = Math.max(6, width - rightW - 4)
    const vimRaw = options.vim ? ' · vim' : ''
    const pathText = compactCwd(options.cwd, Math.max(4, leftBudget - vimRaw.length))
    const vimPainted = options.vim ? paint(' · vim', { fg: theme.secondary, capability }) : ''
    left = ` ${paint(pathText, { fg: theme.subtle, capability })}${vimPainted}`
  }

  let activePairs = pairs
  let renderedRight = activePairs.map(([k, l]) => keyPair(k, l, theme, capability)).join('   ')
  while (activePairs.length > 1 && widthOf(left) + widthOf(renderedRight) + 2 > width) {
    activePairs = activePairs.slice(1)
    renderedRight = activePairs.map(([k, l]) => keyPair(k, l, theme, capability)).join('   ')
  }
  const finalRight = widthOf(renderedRight) <= width - 2 ? renderedRight : clip(renderedRight, Math.max(0, width - 2))
  const finalRightW = widthOf(finalRight)
  if (widthOf(left) + finalRightW + 2 > width) {
    left = clip(left, Math.max(0, width - finalRightW - 2))
  }
  const gap = Math.max(1, width - widthOf(left) - finalRightW - 1)
  return [padRight(`${left}${' '.repeat(gap)}${finalRight} `, width)]
}
