export type VisualInputRow = { text: string; start: number; end: number }

export type TextInputLayout = {
  rows: VisualInputRow[]
  cursorRow: number
  cursorColumn: number
  totalRows: number
  viewportCharOffset: number
  viewportCharEnd: number
  hiddenAbove: boolean
  hiddenBelow: boolean
}

export function widthOf(value: string) {
  let width = 0
  for (const ch of Array.from(value)) {
    const c = ch.codePointAt(0) || 0
    if (
      (c >= 0x1100 && c <= 0x115f) || (c >= 0x2329 && c <= 0x232a) ||
      (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe10 && c <= 0xfe6f) ||
      (c >= 0xff01 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) ||
      (c >= 0x1f300 && c <= 0x1faff)
    ) width += 2
    else width += 1
  }
  return width
}

export function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n))
}

export function promptTextWidth(columns: number) {
  // Exact inner text width inside the composer dock:
  // ┃ (1) + " ❯ " (3) + right margin/caret/scroll indicator (3) = 7 cells.
  return Math.max(10, Math.max(20, columns) - 7)
}

/**
 * Word-aware visual line layout for multi-line prompt input.
 * Wraps cleanly at word boundaries when possible (falling back to character
 * wrap only for single tokens wider than the box) so prompt text never gets
 * truncated with "..." at the edge of the terminal.
 */
export function layoutTextInput(value: string, cursor: number, width: number, maxVisibleLines: number): TextInputLayout {
  const safeWidth = Math.max(8, width)
  const chars = Array.from(value)
  const cursorIndex = clamp(cursor, 0, chars.length)
  const rows: VisualInputRow[] = []

  let rowStart = 0
  let rowChars: string[] = []
  let rowWidth = 0
  let lastBreakIdx = -1 // index within rowChars right after whitespace

  const pushRow = (end: number) => {
    rows.push({ text: rowChars.join(''), start: rowStart, end })
    rowChars = []
    rowWidth = 0
    lastBreakIdx = -1
    rowStart = end
  }

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!
    if (ch === '\n') {
      pushRow(i)
      rowStart = i + 1
      continue
    }
    const w = widthOf(ch)
    if (rowChars.length && rowWidth + w > safeWidth) {
      if (lastBreakIdx > 0) {
        // Wrap cleanly at the last word boundary in this row
        const keep = rowChars.slice(0, lastBreakIdx)
        const carry = rowChars.slice(lastBreakIdx)
        const splitPos = rowStart + keep.length
        rows.push({ text: keep.join(''), start: rowStart, end: splitPos })
        rowStart = splitPos
        rowChars = carry
        rowWidth = carry.reduce((sum, item) => sum + widthOf(item), 0)
        lastBreakIdx = -1
        for (let k = 0; k < rowChars.length; k++) {
          if (/\s/.test(rowChars[k]!)) lastBreakIdx = k + 1
        }
        // If carried token + new char still exceeds safeWidth, hard-wrap
        if (rowChars.length && rowWidth + w > safeWidth) {
          pushRow(i)
        }
      } else {
        pushRow(i)
      }
    }
    rowChars.push(ch)
    rowWidth += w
    if (/\s/.test(ch)) lastBreakIdx = rowChars.length
  }
  pushRow(chars.length)

  let cursorRow = rows.length - 1
  let cursorColumn = 0
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!
    const belongs = cursorIndex < row.end ||
      (cursorIndex === row.end && i === rows.length - 1) ||
      (cursorIndex === row.end && rows[i + 1]?.start !== cursorIndex)
    if (!belongs) continue
    cursorRow = i
    cursorColumn = widthOf(chars.slice(row.start, cursorIndex).join(''))
    break
  }

  const maxLines = Math.max(1, maxVisibleLines)
  let windowStart = 0
  if (rows.length > maxLines) {
    windowStart = clamp(cursorRow - Math.max(1, Math.floor(maxLines / 2)), 0, rows.length - maxLines)
  }
  const windowRows = rows.slice(windowStart, windowStart + maxLines)
  const first = windowRows[0]
  const last = windowRows[windowRows.length - 1]

  return {
    rows: windowRows,
    cursorRow: cursorRow - windowStart,
    cursorColumn,
    totalRows: rows.length,
    viewportCharOffset: first?.start ?? 0,
    viewportCharEnd: last?.end ?? chars.length,
    hiddenAbove: windowStart > 0,
    hiddenBelow: windowStart + maxLines < rows.length,
  }
}

export function visualCursorColumn(value: string, cursor: number, width: number) {
  return layoutTextInput(value, cursor, width, Number.MAX_SAFE_INTEGER).cursorColumn
}
