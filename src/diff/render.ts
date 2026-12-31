import { spawn } from 'node:child_process'

export type DiffFile = { path: string; additions: number; deletions: number; binary?: boolean }
export type DiffResult = { text: string; files: DiffFile[]; additions: number; deletions: number }

export type TextDiffResult = { text: string; additions: number; deletions: number; binary?: boolean }

function runGit(cwd: string, args: string[]) {
  return new Promise<string>((resolve) => {
    const p = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let text = ''
    p.stdout.on('data', (b: any) => { text += b.toString() })
    p.on('close', () => resolve(text))
    p.on('error', () => resolve(''))
  })
}

function splitLinesPreserveNoNewline(text: string): { lines: string[]; noNewline: boolean } {
  if (!text) return { lines: [], noNewline: false }
  const normalized = text.replace(/\r\n/g, '\n')
  const noNewline = !normalized.endsWith('\n')
  const body = noNewline ? normalized : normalized.slice(0, -1)
  return { lines: body.split('\n'), noNewline }
}

type DiffOp = { kind: 'equal' | 'delete' | 'insert'; oldIndex: number; newIndex: number; line: string }

function myersDiff(a: string[], b: string[]): DiffOp[] {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }

  const ops: DiffOp[] = []
  for (let i = 0; i < start; i++) ops.push({ kind: 'equal', oldIndex: i, newIndex: i, line: a[i]! })

  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  const n = midA.length
  const m = midB.length
  const maxD = Math.min(n + m, 2000)

  if (n === 0) {
    for (let j = 0; j < m; j++) ops.push({ kind: 'insert', oldIndex: start, newIndex: start + j, line: midB[j]! })
  } else if (m === 0) {
    for (let i = 0; i < n; i++) ops.push({ kind: 'delete', oldIndex: start + i, newIndex: start, line: midA[i]! })
  } else {
    const offset = maxD
    const v = new Int32Array(2 * maxD + 1)
    const trace: Int32Array[] = []
    let found = -1
    for (let d = 0; d <= maxD; d++) {
      trace.push(v.slice())
      for (let k = -d; k <= d; k += 2) {
        const idx = k + offset
        let x: number
        if (k === -d || (k !== d && v[idx - 1]! < v[idx + 1]!)) x = v[idx + 1]!
        else x = v[idx - 1]! + 1
        let y = x - k
        while (x < n && y < m && midA[x] === midB[y]) { x++; y++ }
        v[idx] = x
        if (x >= n && y >= m) { found = d; break }
      }
      if (found >= 0) break
    }
    if (found < 0) {
      // Bound worst-case CPU/RAM on very divergent large files.
      for (let i = 0; i < n; i++) ops.push({ kind: 'delete', oldIndex: start + i, newIndex: start, line: midA[i]! })
      for (let j = 0; j < m; j++) ops.push({ kind: 'insert', oldIndex: endA, newIndex: start + j, line: midB[j]! })
    } else {
      const midOps: DiffOp[] = []
      let x = n
      let y = m
      for (let d = found; d >= 0; d--) {
        const prev = trace[d]!
        const k = x - y
        let prevK: number
        if (d === 0) prevK = 0
        else if (k === -d || (k !== d && prev[k - 1 + offset]! < prev[k + 1 + offset]!)) prevK = k + 1
        else prevK = k - 1
        const prevX = d === 0 ? 0 : prev[prevK + offset]!
        const prevY = d === 0 ? 0 : prevX - prevK
        while (x > prevX && y > prevY) {
          x--
          y--
          midOps.push({ kind: 'equal', oldIndex: start + x, newIndex: start + y, line: midA[x]! })
        }
        if (d > 0) {
          if (x === prevX) {
            y--
            midOps.push({ kind: 'insert', oldIndex: start + x, newIndex: start + y, line: midB[y]! })
          } else {
            x--
            midOps.push({ kind: 'delete', oldIndex: start + x, newIndex: start + y, line: midA[x]! })
          }
        }
      }
      for (let i = midOps.length - 1; i >= 0; i--) ops.push(midOps[i]!)
    }
  }

  for (let i = 0; i < a.length - endA; i++) {
    ops.push({ kind: 'equal', oldIndex: endA + i, newIndex: endB + i, line: a[endA + i]! })
  }
  return ops
}

/**
 * Create a bounded unified patch for an in-memory file change without spawning
 * git or touching temporary files. Falls back to clean block hunks on highly
 * divergent files so memory and CPU stay bounded on Termux/ARMv7.
 */
export async function renderTextDiff(filePath: string, oldText: string, newText: string, opts: { maxBytes?: number } = {}): Promise<TextDiffResult> {
  if (oldText === newText) return { text: '', additions: 0, deletions: 0 }
  if (oldText.includes('\0') || newText.includes('\0')) {
    return { text: '', additions: 0, deletions: 0, binary: true }
  }

  const label = String(filePath).replaceAll('\\', '/')
  const oldParsed = splitLinesPreserveNoNewline(oldText)
  const newParsed = splitLinesPreserveNoNewline(newText)
  const ops = myersDiff(oldParsed.lines, newParsed.lines)
  const context = 3

  const changed: number[] = []
  for (let i = 0; i < ops.length; i++) if (ops[i]!.kind !== 'equal') changed.push(i)
  if (!changed.length) return { text: '', additions: 0, deletions: 0 }

  const hunks: Array<{ start: number; end: number }> = []
  let hStart = Math.max(0, changed[0]! - context)
  let hEnd = Math.min(ops.length - 1, changed[0]! + context)
  for (let i = 1; i < changed.length; i++) {
    const idx = changed[i]!
    const nextStart = Math.max(0, idx - context)
    const nextEnd = Math.min(ops.length - 1, idx + context)
    if (nextStart <= hEnd + 1) hEnd = Math.max(hEnd, nextEnd)
    else {
      hunks.push({ start: hStart, end: hEnd })
      hStart = nextStart
      hEnd = nextEnd
    }
  }
  hunks.push({ start: hStart, end: hEnd })

  const output: string[] = [
    oldParsed.lines.length === 0 ? '--- /dev/null' : `--- a/${label}`,
    newParsed.lines.length === 0 ? '+++ /dev/null' : `+++ b/${label}`,
  ]
  let additions = 0
  let deletions = 0
  for (const hunk of hunks) {
    let oldCount = 0
    let newCount = 0
    let oldStart = 0
    let newStart = 0
    let oldSet = false
    let newSet = false
    const body: string[] = []
    for (let i = hunk.start; i <= hunk.end; i++) {
      const op = ops[i]!
      if (op.kind === 'equal') {
        if (!oldSet) { oldStart = op.oldIndex + 1; oldSet = true }
        if (!newSet) { newStart = op.newIndex + 1; newSet = true }
        oldCount++
        newCount++
        body.push(` ${op.line}`)
      } else if (op.kind === 'delete') {
        if (!oldSet) { oldStart = op.oldIndex + 1; oldSet = true }
        if (!newSet) { newStart = op.newIndex; newSet = true }
        oldCount++
        deletions++
        body.push(`-${op.line}`)
        if (oldParsed.noNewline && op.oldIndex === oldParsed.lines.length - 1) body.push('\\ No newline at end of file')
      } else {
        if (!oldSet) { oldStart = op.oldIndex; oldSet = true }
        if (!newSet) { newStart = op.newIndex + 1; newSet = true }
        newCount++
        additions++
        body.push(`+${op.line}`)
        if (newParsed.noNewline && op.newIndex === newParsed.lines.length - 1) body.push('\\ No newline at end of file')
      }
    }
    output.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`)
    output.push(...body)
  }

  let text = output.join('\n').trimEnd()
  const maxBytes = Math.max(1024, Number(opts.maxBytes || 12000))
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    const suffix = '\n… diff truncated'
    text = truncateUtf8(text, Math.max(1, maxBytes - Buffer.byteLength(suffix, 'utf8'))) + suffix
  }
  return { text, additions, deletions }
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let bytes = 0
  let offset = 0
  while (offset < text.length) {
    const cp = text.codePointAt(offset) || 0
    const charBytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4
    if (bytes + charBytes > maxBytes) break
    bytes += charBytes
    offset += cp > 0xffff ? 2 : 1
  }
  return text.slice(0, offset)
}

export async function gitDiff(cwd: string, staged = false): Promise<string> {
  const result = await renderGitDiff(cwd, { staged })
  return result.text || 'No changes.'
}

export async function renderGitDiff(cwd: string, opts: { staged?: boolean; color?: boolean; maxBytes?: number } = {}): Promise<DiffResult> {
  const args = ['diff', '--no-ext-diff', '--unified=3', '--no-color']
  if (opts.staged) args.push('--cached')
  const raw = await runGit(cwd, args)
  if (!raw) return { text: 'No changes.', files: [], additions: 0, deletions: 0 }
  const files: DiffFile[] = []
  let current: DiffFile | undefined
  const output: string[] = []
  let additions = 0
  let deletions = 0
  for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
    if (line.startsWith('diff --git ')) {
      const match = line.match(/^diff --git a\/(.+) b\/(.+)$/)
      const file = match?.[2] || match?.[1] || 'unknown'
      current = { path: file, additions: 0, deletions: 0 }
      files.push(current)
    }
    if (line.startsWith('Binary files ')) {
      if (current) current.binary = true
      output.push(line)
      continue
    }
    if (line.startsWith('+') && !line.startsWith('+++')) { additions++; if (current) current.additions++ }
    if (line.startsWith('-') && !line.startsWith('---')) { deletions++; if (current) current.deletions++ }
    output.push(line)
  }
  let text = output.join('\n').trimEnd()
  if (opts.maxBytes && Buffer.byteLength(text, 'utf8') > opts.maxBytes) {
    const suffix='\n… diff truncated'
    if(opts.maxBytes<=Buffer.byteLength(suffix,'utf8')) text=truncateUtf8(suffix,opts.maxBytes)
    else text=truncateUtf8(text,opts.maxBytes-Buffer.byteLength(suffix,'utf8'))+suffix
  }
  let rendered = opts.color === false ? text : colorizeDiff(text)
  if (opts.maxBytes && Buffer.byteLength(rendered, 'utf8') > opts.maxBytes) rendered = truncateUtf8(text, opts.maxBytes)
  return { text: rendered, files, additions, deletions }
}

function colorizeDiff(text: string) {
  const reset = '\x1b[0m'
  const green = '\x1b[32m'
  const red = '\x1b[31m'
  const cyan = '\x1b[36m'
  return text.split('\n').map(line => {
    if (line.startsWith('+++') || line.startsWith('---')) return `${cyan}${line}${reset}`
    if (line.startsWith('+')) return `${green}${line}${reset}`
    if (line.startsWith('-')) return `${red}${line}${reset}`
    if (line.startsWith('@@')) return `${cyan}${line}${reset}`
    return line
  }).join('\n')
}
