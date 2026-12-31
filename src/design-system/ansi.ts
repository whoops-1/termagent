import type { ColorCapability, TextAttrs } from './types.js'

export const ESC = '\x1b['
export const RESET = `${ESC}0m`

export function detectColorCapability(env: Record<string, string | undefined>): ColorCapability {
  if (env.NO_COLOR !== undefined || env.TERM === 'dumb') return 'plain'
  const colorTerm = (env.COLORTERM ?? '').toLowerCase()
  const term = (env.TERM ?? '').toLowerCase()
  if (colorTerm === 'truecolor' || colorTerm === '24bit') return 'truecolor'
  if (term.includes('256color')) return 'ansi256'
  return 'ansi16'
}

export function styleSequence(attrs: TextAttrs = {}) {
  const codes: string[] = []
  if (attrs.bold) codes.push('1')
  if (attrs.dim) codes.push('2')
  if (attrs.italic) codes.push('3')
  if (attrs.underline) codes.push('4')
  if (attrs.inverse) codes.push('7')
  return codes.length ? `${ESC}${codes.join(';')}m` : ''
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, '')
  if (clean.length === 3) {
    return [
      Number.parseInt(clean[0] + clean[0], 16),
      Number.parseInt(clean[1] + clean[1], 16),
      Number.parseInt(clean[2] + clean[2], 16),
    ]
  }
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [255, 255, 255]
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ]
}

const ANSI16: Array<[number, number, number]> = [
  [0, 0, 0], [128, 0, 0], [0, 128, 0], [128, 128, 0],
  [0, 0, 128], [128, 0, 128], [0, 128, 128], [192, 192, 192],
  [128, 128, 128], [255, 0, 0], [0, 255, 0], [255, 255, 0],
  [0, 0, 255], [255, 0, 255], [0, 255, 255], [255, 255, 255],
]

function distance(a: [number, number, number], b: [number, number, number]) {
  const dr = a[0] - b[0]
  const dg = a[1] - b[1]
  const db = a[2] - b[2]
  return dr * dr + dg * dg + db * db
}

function rgbToAnsi256(rgb: [number, number, number]) {
  const [r, g, b] = rgb
  const cube = [0, 95, 135, 175, 215, 255]
  const ri = Math.max(0, Math.min(5, Math.round((r - 95) / 40)))
  const gi = Math.max(0, Math.min(5, Math.round((g - 95) / 40)))
  const bi = Math.max(0, Math.min(5, Math.round((b - 95) / 40)))
  const cubeCode = 16 + 36 * ri + 6 * gi + bi
  const cubeRgb: [number, number, number] = [cube[ri]!, cube[gi]!, cube[bi]!]
  const gray = Math.round((r + g + b) / 3)
  const grayIndex = Math.max(0, Math.min(23, Math.round((gray - 8) / 10)))
  const grayValue = 8 + grayIndex * 10
  const grayCode = 232 + grayIndex
  return distance(rgb, cubeRgb) <= distance(rgb, [grayValue, grayValue, grayValue]) ? cubeCode : grayCode
}

export function foreground(hex: string, capability: ColorCapability) {
  if (capability === 'plain' || !hex) return ''
  const rgb = hexToRgb(hex)
  if (capability === 'truecolor') return `${ESC}38;2;${rgb[0]};${rgb[1]};${rgb[2]}m`
  if (capability === 'ansi256') return `${ESC}38;5;${rgbToAnsi256(rgb)}m`
  let best = 0
  let bestDistance = Number.POSITIVE_INFINITY
  for (let i = 0; i < ANSI16.length; i++) {
    const d = distance(rgb, ANSI16[i]!)
    if (d < bestDistance) { bestDistance = d; best = i }
  }
  if (best < 8) return `${ESC}${30 + best}m`
  return `${ESC}${90 + best - 8}m`
}

export function background(hex: string, capability: ColorCapability) {
  if (capability === 'plain' || !hex) return ''
  const rgb = hexToRgb(hex)
  if (capability === 'truecolor') return `${ESC}48;2;${rgb[0]};${rgb[1]};${rgb[2]}m`
  if (capability === 'ansi256') return `${ESC}48;5;${rgbToAnsi256(rgb)}m`
  let best = 0
  let bestDistance = Number.POSITIVE_INFINITY
  for (let i = 0; i < ANSI16.length; i++) {
    const d = distance(rgb, ANSI16[i]!)
    if (d < bestDistance) { bestDistance = d; best = i }
  }
  if (best < 8) return `${ESC}${40 + best}m`
  return `${ESC}${100 + best - 8}m`
}

export function paint(text: string, options: { fg?: string; bg?: string; attrs?: TextAttrs; capability: ColorCapability }) {
  if (options.capability === 'plain') return text
  const prefix = `${foreground(options.fg ?? '', options.capability)}${background(options.bg ?? '', options.capability)}${styleSequence(options.attrs)}`
  if (!prefix) return text
  // Re-open the outer style after any embedded full reset so nested paint()
  // calls never strip the enclosing bold/border/header color mid-row.
  const body = text.includes(RESET) ? text.replaceAll(RESET, `${RESET}${prefix}`) : text
  return `${prefix}${body}${RESET}`
}

const ANSI_SEQUENCE_RE = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|\[[0-9;?]*[ -/]*[@-~])/g
let cachedSegmenter: Intl.Segmenter | undefined | null = null

function getGraphemeSegmenter(): Intl.Segmenter | undefined {
  if (cachedSegmenter !== null) return cachedSegmenter
  cachedSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : undefined
  return cachedSegmenter
}

function needsGraphemeSegmentation(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    // Fast skip for printable ASCII and standard box-drawing/punctuation.
    if (code < 0x0300) continue
    if (code >= 0x2500 && code <= 0x25ff) continue
    if (code === 0x2022 || code === 0x2026 || code === 0x2190 || code === 0x2192) continue
    // Only invoke Intl.Segmenter when a combining mark, joiner, variation
    // selector, skin-tone modifier, or regional indicator flag is present.
    if (
      code === 0x200d ||
      code === 0x200c ||
      code === 0x200b ||
      code === 0xfe0f ||
      code === 0xfe0e ||
      (code >= 0x0300 && code <= 0x036f) ||
      (code >= 0x1ab0 && code <= 0x1aff) ||
      (code >= 0x1dc0 && code <= 0x1dff) ||
      (code >= 0x20d0 && code <= 0x20ff) ||
      (code >= 0xfe00 && code <= 0xfe0f) ||
      (code >= 0xfe20 && code <= 0xfe2f)
    ) return true
    if (code === 0xd83c && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1)
      if ((next >= 0xdffb && next <= 0xdfff) || (next >= 0xdde6 && next <= 0xddff)) return true
    }
  }
  return false
}

export function stripAnsi(value: string) {
  return value.includes('\x1b') ? value.replace(ANSI_SEQUENCE_RE, '') : value
}

function isZeroWidthCodePoint(code: number): boolean {
  return (
    code === 0 ||
    code < 32 ||
    (code >= 0x7f && code < 0xa0) ||
    code === 0x00ad ||
    code === 0x200b ||
    code === 0x200c ||
    code === 0x200d ||
    code === 0x2060 ||
    code === 0xfeff ||
    (code >= 0x0300 && code <= 0x036f) ||
    (code >= 0x1ab0 && code <= 0x1aff) ||
    (code >= 0x1dc0 && code <= 0x1dff) ||
    (code >= 0x20d0 && code <= 0x20ff) ||
    (code >= 0xfe00 && code <= 0xfe0f) ||
    (code >= 0xfe20 && code <= 0xfe2f) ||
    (code >= 0x1f3fb && code <= 0x1f3ff) ||
    (code >= 0xe0100 && code <= 0xe01ef)
  )
}

function isWideCodePoint(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2329 && code <= 0x232a) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff01 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  )
}

function codePointWidth(code: number): number {
  if (isZeroWidthCodePoint(code)) return 0
  return isWideCodePoint(code) ? 2 : 1
}

function graphemeWidth(grapheme: string): number {
  let sawBase = false
  let hasEmojiPresentation = false
  let hasTextPresentation = false
  let regionalCount = 0
  for (let i = 0; i < grapheme.length;) {
    const code = grapheme.codePointAt(i) ?? 0
    i += code > 0xffff ? 2 : 1
    if (code === 0xfe0f) { hasEmojiPresentation = true; continue }
    if (code === 0xfe0e) { hasTextPresentation = true; continue }
    if (code >= 0x1f1e6 && code <= 0x1f1ff) { regionalCount++; continue }
    if (isZeroWidthCodePoint(code)) continue
    sawBase = true
    if (isWideCodePoint(code)) return 2
  }
  if (regionalCount >= 2) return 2
  if (hasEmojiPresentation && !hasTextPresentation && sawBase) return 2
  if (regionalCount === 1) return 2
  return sawBase ? 1 : 0
}

function splitGraphemes(text: string): string[] {
  if (!text) return []
  const segmenter = getGraphemeSegmenter()
  if (segmenter) {
    const out: string[] = []
    for (const seg of segmenter.segment(text)) out.push(seg.segment)
    return out
  }
  return Array.from(text)
}

function plainWidth(text: string): number {
  if (!text) return 0
  let width = 0
  let allSimple = true
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 32 && code < 127) { width += 1; continue }
    allSimple = false
    break
  }
  if (allSimple) return width
  if (!needsGraphemeSegmentation(text)) {
    let w = 0
    for (let i = 0; i < text.length;) {
      const code = text.codePointAt(i) ?? 0
      w += codePointWidth(code)
      i += code > 0xffff ? 2 : 1
    }
    return w
  }
  let w = 0
  for (const grapheme of splitGraphemes(text)) w += graphemeWidth(grapheme)
  return w
}

export function widthOf(value: string) {
  return plainWidth(stripAnsi(value))
}

function takePlainPrefix(plain: string, remaining: number): { text: string; width: number; overflowed: boolean } {
  if (!needsGraphemeSegmentation(plain)) {
    let used = 0
    let offset = 0
    while (offset < plain.length) {
      const code = plain.codePointAt(offset) ?? 0
      const step = code > 0xffff ? 2 : 1
      const w = codePointWidth(code)
      if (used + w > remaining) return { text: plain.slice(0, offset), width: used, overflowed: true }
      used += w
      offset += step
    }
    return { text: plain, width: used, overflowed: false }
  }
  let used = 0
  let out = ''
  for (const grapheme of splitGraphemes(plain)) {
    const w = graphemeWidth(grapheme)
    if (used + w > remaining) return { text: out, width: used, overflowed: true }
    out += grapheme
    used += w
  }
  return { text: out, width: used, overflowed: false }
}

export function clip(value: string, maxWidth: number, ellipsis = '…') {
  if (maxWidth <= 0) return ''
  if (widthOf(value) <= maxWidth) return value
  if (maxWidth === 1) return ellipsis.slice(0, 1)
  const target = maxWidth - plainWidth(ellipsis)
  if (!value.includes('\x1b')) {
    return `${takePlainPrefix(value, target).text}${ellipsis}`
  }
  // Preserve ANSI styling sequences across the visible prefix and close any
  // active SGR state after the ellipsis so colors never bleed into borders.
  let out = ''
  let used = 0
  let sawStyle = false
  let lastIndex = 0
  ANSI_SEQUENCE_RE.lastIndex = 0
  let match: RegExpExecArray | null
  let done = false
  while ((match = ANSI_SEQUENCE_RE.exec(value)) !== null) {
    const plain = value.slice(lastIndex, match.index)
    if (plain) {
      const taken = takePlainPrefix(plain, target - used)
      out += taken.text
      used += taken.width
      if (taken.overflowed) { done = true; break }
    }
    const seq = match[0]
    out += seq
    if (seq.startsWith(ESC) && seq.endsWith('m')) sawStyle = seq !== RESET
    lastIndex = match.index + seq.length
  }
  if (!done && lastIndex < value.length) {
    out += takePlainPrefix(value.slice(lastIndex), target - used).text
  }
  return sawStyle ? `${out}${ellipsis}${RESET}` : `${out}${ellipsis}`
}

export function padRight(value: string, targetWidth: number) {
  return `${value}${' '.repeat(Math.max(0, targetWidth - widthOf(value)))}`
}
