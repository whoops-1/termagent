import { clip, paint, padRight, widthOf } from './ansi.js'
import { applyBannerEffect, normalizeBannerEffect, type BannerEffect } from './effects.js'
import type { BannerStyle, ColorCapability, Theme } from './types.js'
import { BANNER_WORD, BANNER_WORD_LINES, composeBannerWordmark, compose3DWord } from './banner-font.js'

export const BANNER_STYLES: ReadonlyArray<{ id: BannerStyle; label: string; detail: string }> = [
  { id: 'showcase', label: 'Showcase', detail: 'Architectural wordmark with refined tonal finish' },
  { id: 'split', label: 'Split Signal', detail: 'Two-band identity for wide terminals' },
  { id: 'signal', label: 'Signal', detail: 'Compact framed identity for medium screens' },
  { id: 'minimal', label: 'Minimal', detail: 'Single-line mark for constrained screens' },
]

function center(value: string, width: number) {
  const left = Math.max(0, Math.floor((width - widthOf(value)) / 2))
  return `${' '.repeat(left)}${value}`
}

function lerpHex(a: string, b: string, t: number) {
  const parse = (value: string) => {
    const clean = value.replace(/^#/, '')
    return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)]
  }
  const aa = parse(a), bb = parse(b)
  const mix = aa.map((v, i) => Math.round(v + (bb[i]! - v) * t))
  return `#${mix.map(v => v.toString(16).padStart(2, '0')).join('')}`
}

function renderGradientLine(text: string, gradient: readonly string[], lineProgress: number, capability: ColorCapability, pulse = 0) {
  if (!text) return ''
  const stops = gradient.length >= 2 ? gradient : [gradient[0] ?? '#ffffff', gradient[0] ?? '#ffffff']
  let out = ''
  const count = Math.max(1, Array.from(text).length - 1)
  Array.from(text).forEach((char, index) => {
    const t = Math.max(0, Math.min(1, lineProgress * 0.45 + (index / count) * 0.55 + pulse))
    const segment = t * (stops.length - 1)
    const left = Math.min(stops.length - 2, Math.floor(segment))
    const local = segment - left
    out += paint(char, { fg: lerpHex(stops[left]!, stops[left + 1]!, local), capability, attrs: { bold: true } })
  })
  return out
}

function compactLine(width: number, version: string, theme: Theme, capability: ColorCapability) {
  const label = `${paint('■', { fg: theme.primary, capability })} ${paint('TermAgent', { fg: theme.text, capability, attrs: { bold: true } })} ${paint(`v${version}`, { fg: theme.subtle, capability })}`
  return [padRight(center(clip(label, width), width), width)]
}

export function bannerWidth(_version: string) {
  const rows = composeBannerWordmark(BANNER_WORD_LINES, 1)
  return Math.max(...rows.map(widthOf))
}

export function renderBanner(options: {
  width: number
  version: string
  theme: Theme
  capability: ColorCapability
  style?: BannerStyle
  effect?: BannerEffect
  frame?: number
  animations?: boolean
}) {
  const width = Math.max(24, options.width)
  const version = options.version
  const theme = options.theme
  const capability = options.capability
  const style = options.style ?? theme.banner?.style ?? 'showcase'
  const effect = options.animations === false ? 'off' : normalizeBannerEffect(options.effect)
  const frame = options.frame ?? 0
  const gradient = theme.banner?.gradient ?? [theme.text, theme.primary]
  const tagline = theme.banner?.tagline ?? 'Local coding agent'

  if (width < 48 || style === 'minimal') return compactLine(width, version, theme, capability)

  let rows: string[]
  if (style === 'signal') {
    const title = `${paint('■', { fg: theme.primary, capability })} ${paint('TERMAGENT', { fg: theme.text, capability, attrs: { bold: true } })}  ${paint(`v${version}`, { fg: theme.subtle, capability })}`
    const sub = paint(tagline, { fg: theme.muted, capability })
    rows = [
      '',
      padRight(center(title, width), width),
      padRight(center(sub, width), width),
    ]
  } else {
    const logoRows = composeBannerWordmark(BANNER_WORD_LINES, 1)
    const pulse = effect === 'pulse' ? ((Math.sin(frame / 3) + 1) / 2) * 0.03 : 0
    rows = ['']
    rows.push(...logoRows.map((row, i) => {
      const painted = renderGradientLine(clip(row, width), gradient, logoRows.length <= 1 ? 0 : i / (logoRows.length - 1), capability, pulse)
      return padRight(center(painted, width), width)
    }))
    rows.push('')
    if (style === 'split') {
      const line = `${paint('■', { fg: theme.primary, capability })} ${paint(tagline, { fg: theme.text, capability })}  ${paint('·', { fg: theme.border, capability })}  ${paint(`v${version}`, { fg: theme.muted, capability })}`
      rows.push(padRight(center(line, width), width))
    } else {
      const meta = `${paint('■', { fg: theme.primary, capability })} ${paint(`TermAgent v${version}`, { fg: theme.text, capability, attrs: { bold: true } })}  ${paint('·', { fg: theme.subtle, capability })}  ${paint(tagline, { fg: theme.muted, capability })}`
      rows.push(padRight(center(meta, width), width))
      if (width >= 64) {
        const shortcuts = [
          `${paint('/provider', { fg: theme.text, capability })} ${paint('connect', { fg: theme.subtle, capability })}`,
          `${paint('/models', { fg: theme.text, capability })} ${paint('catalog', { fg: theme.subtle, capability })}`,
          `${paint('/plugins', { fg: theme.text, capability })} ${paint('extensions', { fg: theme.subtle, capability })}`,
          `${paint('ctrl+p', { fg: theme.text, capability })} ${paint('commands', { fg: theme.subtle, capability })}`,
        ].join(paint('   ', { fg: theme.subtle, capability }))
        rows.push(padRight(center(shortcuts, width), width))
      }
    }
  }

  return applyBannerEffect({ rows, width, frame, effect, theme, capability })
}

export function renderBannerStyleRows(theme: Theme, activeStyle: BannerStyle = theme.banner?.style ?? 'showcase') {
  return BANNER_STYLES.map(item => ({
    id: `banner:${item.id}`,
    label: item.label,
    value: item.id,
    detail: item.detail,
    badge: item.id === activeStyle ? 'active' : 'style',
    status: item.id === activeStyle ? 'active' as const : 'default' as const,
    swatches: theme.banner?.gradient ? [...theme.banner.gradient] : [theme.primary, theme.secondary, theme.accent],
  }))
}

// Retain the original helper for external consumers and existing visual tests.
export function bannerWordmarkRows() {
  return compose3DWord(BANNER_WORD, 1)
}
