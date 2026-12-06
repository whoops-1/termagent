/**
 * Dependency-free YAML frontmatter reader for skills and Markdown commands.
 *
 * The accepted surface is the data-oriented YAML used by skill descriptors:
 * mappings, nested mappings, sequences, flow collections, quoted/plain scalar
 * values, booleans/numbers/null, and literal/folded block scalars. Anchors,
 * aliases, custom tags, and multi-document streams are deliberately rejected
 * with warnings rather than partially interpreted.
 */
export type FrontmatterValue =
  | string
  | number
  | boolean
  | null
  | FrontmatterValue[]
  | { [key: string]: FrontmatterValue }

export type FrontmatterDocument = {
  meta: Record<string, FrontmatterValue>
  body: string
  warnings: string[]
  present: boolean
}

type ParsedBlock = { value: FrontmatterValue; next: number }

function indentation(line: string): number {
  return line.match(/^ */)?.[0].length ?? 0
}

function isIgnorable(line: string): boolean {
  return !line.trim() || line.trimStart().startsWith('#')
}

function stripComment(value: string): string {
  let quote: '"' | "'" | undefined
  let escaped = false
  let square = 0
  let curly = 0
  for (let i = 0; i < value.length; i++) {
    const char = value[i]!
    if (quote === '"') {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quote = undefined
      continue
    }
    if (quote === "'") {
      if (char === "'" && value[i + 1] === "'") { i++; continue }
      if (char === "'") quote = undefined
      continue
    }
    if (char === '"' || char === "'") quote = char
    else if (char === '[') square++
    else if (char === ']') square = Math.max(0, square - 1)
    else if (char === '{') curly++
    else if (char === '}') curly = Math.max(0, curly - 1)
    else if (char === '#' && square === 0 && curly === 0 && (i === 0 || /\s/.test(value[i - 1]!))) {
      return value.slice(0, i).trimEnd()
    }
  }
  return value.trimEnd()
}

function findMappingColon(value: string): number {
  let quote: '"' | "'" | undefined
  let escaped = false
  let square = 0
  let curly = 0
  for (let i = 0; i < value.length; i++) {
    const char = value[i]!
    if (quote === '"') {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quote = undefined
      continue
    }
    if (quote === "'") {
      if (char === "'" && value[i + 1] === "'") { i++; continue }
      if (char === "'") quote = undefined
      continue
    }
    if (char === '"' || char === "'") quote = char
    else if (char === '[') square++
    else if (char === ']') square = Math.max(0, square - 1)
    else if (char === '{') curly++
    else if (char === '}') curly = Math.max(0, curly - 1)
    else if (char === ':' && square === 0 && curly === 0 && (i === value.length - 1 || /\s/.test(value[i + 1]!))) return i
  }
  return -1
}

function splitFlow(value: string): string[] {
  const out: string[] = []
  let start = 0
  let quote: '"' | "'" | undefined
  let escaped = false
  let square = 0
  let curly = 0
  for (let i = 0; i < value.length; i++) {
    const char = value[i]!
    if (quote === '"') {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quote = undefined
      continue
    }
    if (quote === "'") {
      if (char === "'" && value[i + 1] === "'") { i++; continue }
      if (char === "'") quote = undefined
      continue
    }
    if (char === '"' || char === "'") quote = char
    else if (char === '[') square++
    else if (char === ']') square--
    else if (char === '{') curly++
    else if (char === '}') curly--
    else if (char === ',' && square === 0 && curly === 0) {
      out.push(value.slice(start, i).trim())
      start = i + 1
    }
  }
  const last = value.slice(start).trim()
  if (last) out.push(last)
  return out
}

function parseScalar(rawValue: string, warnings: string[], line: number): FrontmatterValue {
  const value = stripComment(rawValue).trim()
  if (!value) return null
  if (value.startsWith('!') || value.startsWith('&') || value.startsWith('*')) {
    warnings.push(`frontmatter line ${line}: YAML tags, anchors, and aliases are not supported`)
    return value
  }
  if (value.startsWith('"') && value.endsWith('"')) {
    try { return JSON.parse(value) as string } catch {
      warnings.push(`frontmatter line ${line}: invalid double-quoted scalar`)
      return value.slice(1, -1)
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'")
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim()
    return inner ? splitFlow(inner).map(part => parseScalar(part, warnings, line)) : []
  }
  if (value.startsWith('{') && value.endsWith('}')) {
    const result: Record<string, FrontmatterValue> = Object.create(null)
    const inner = value.slice(1, -1).trim()
    for (const part of inner ? splitFlow(inner) : []) {
      const colon = findMappingColon(part)
      if (colon < 1) { warnings.push(`frontmatter line ${line}: invalid flow mapping entry`); continue }
      const key = String(parseScalar(part.slice(0, colon).trim(), warnings, line))
      result[key] = parseScalar(part.slice(colon + 1), warnings, line)
    }
    return result
  }
  if (/^(?:true|false)$/i.test(value)) return value.toLowerCase() === 'true'
  if (/^(?:null|~)$/i.test(value)) return null
  if (/^[-+]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?$/.test(value)) {
    const numeric = Number(value)
    if (Number.isFinite(numeric)) return numeric
  }
  return value
}

function nextContentLine(lines: string[], from: number): number {
  let index = from
  while (index < lines.length && isIgnorable(lines[index]!)) index++
  return index
}

function parseBlockScalar(
  lines: string[],
  from: number,
  parentIndent: number,
  indicator: string,
): { value: string; next: number } {
  const collected: string[] = []
  let next = from
  let contentIndent: number | undefined
  while (next < lines.length) {
    const line = lines[next]!
    if (line.trim()) {
      const indent = indentation(line)
      if (indent <= parentIndent) break
      contentIndent ??= indent
      collected.push(line.slice(Math.min(contentIndent, indent)))
    } else {
      collected.push('')
    }
    next++
  }
  const folded = indicator.startsWith('>')
  let value = folded
    ? collected.reduce((out, part, index) => out + (index === 0 ? '' : (part === '' || collected[index - 1] === '' ? '\n' : ' ')) + part, '')
    : collected.join('\n')
  const chomp = indicator[1]
  if (chomp === '-') value = value.replace(/\n+$/, '')
  else if (chomp === '+') value += value.endsWith('\n') || value.length === 0 ? '' : '\n'
  else value = value.replace(/\n+$/, '') + (collected.length ? '\n' : '')
  return { value, next }
}

function parseYamlBlock(
  lines: string[],
  start: number,
  indent: number,
  warnings: string[],
): ParsedBlock {
  let index = nextContentLine(lines, start)
  if (index >= lines.length) return { value: null, next: index }
  const first = lines[index]!
  const actualIndent = indentation(first)
  if (actualIndent < indent) return { value: null, next: index }
  indent = actualIndent
  const sequence = /^-(?:\s+|$)/.test(first.slice(indent))

  if (sequence) {
    const items: FrontmatterValue[] = []
    while (index < lines.length) {
      const line = lines[index]!
      if (isIgnorable(line)) { index++; continue }
      const currentIndent = indentation(line)
      if (currentIndent < indent) break
      if (currentIndent !== indent || !line.slice(indent).startsWith('-')) break
      const rest = line.slice(indent + 1).trimStart()
      const lineNumber = index + 1
      index++
      if (!rest) {
        const nestedIndex = nextContentLine(lines, index)
        if (nestedIndex < lines.length && indentation(lines[nestedIndex]!) > indent) {
          const nested = parseYamlBlock(lines, nestedIndex, indentation(lines[nestedIndex]!), warnings)
          items.push(nested.value)
          index = nested.next
        } else items.push(null)
        continue
      }
      const colon = findMappingColon(rest)
      if (colon > 0) {
        const object: Record<string, FrontmatterValue> = Object.create(null)
        const key = rest.slice(0, colon).trim().replace(/^(?:"([^"]+)"|'([^']+)')$/, '$1$2')
        const raw = rest.slice(colon + 1).trim()
        if (!key) warnings.push(`frontmatter line ${lineNumber}: empty mapping key`)
        else if (raw === '|' || raw === '|-' || raw === '|+' || raw === '>' || raw === '>-' || raw === '>+') {
          const block = parseBlockScalar(lines, index, indent + 1, raw)
          object[key] = block.value
          index = block.next
        } else if (raw) object[key] = parseScalar(raw, warnings, lineNumber)
        else {
          const nestedIndex = nextContentLine(lines, index)
          if (nestedIndex < lines.length && indentation(lines[nestedIndex]!) > indent + 1) {
            const nested = parseYamlBlock(lines, nestedIndex, indentation(lines[nestedIndex]!), warnings)
            object[key] = nested.value
            index = nested.next
          } else object[key] = null
        }
        const continuationIndex = nextContentLine(lines, index)
        if (continuationIndex < lines.length && indentation(lines[continuationIndex]!) > indent) {
          const continuation = parseYamlBlock(lines, continuationIndex, indentation(lines[continuationIndex]!), warnings)
          if (continuation.value && typeof continuation.value === 'object' && !Array.isArray(continuation.value)) {
            Object.assign(object, continuation.value)
            index = continuation.next
          }
        }
        items.push(object)
      } else {
        items.push(parseScalar(rest, warnings, lineNumber))
        const nestedIndex = nextContentLine(lines, index)
        if (nestedIndex < lines.length && indentation(lines[nestedIndex]!) > indent) {
          warnings.push(`frontmatter line ${nestedIndex + 1}: nested data under a scalar sequence item was ignored`)
        }
      }
    }
    return { value: items, next: index }
  }

  const object: Record<string, FrontmatterValue> = Object.create(null)
  while (index < lines.length) {
    const line = lines[index]!
    if (isIgnorable(line)) { index++; continue }
    const currentIndent = indentation(line)
    if (currentIndent < indent) break
    if (currentIndent > indent) {
      warnings.push(`frontmatter line ${index + 1}: unexpected indentation`)
      index++
      continue
    }
    const content = line.slice(indent)
    if (/^-(?:\s+|$)/.test(content)) break
    const colon = findMappingColon(content)
    if (colon < 1) {
      warnings.push(`frontmatter line ${index + 1}: expected key: value`)
      index++
      continue
    }
    const lineNumber = index + 1
    const key = content.slice(0, colon).trim().replace(/^(?:"([^"]+)"|'([^']+)')$/, '$1$2')
    const raw = content.slice(colon + 1).trim()
    index++
    if (!key) { warnings.push(`frontmatter line ${lineNumber}: empty mapping key`); continue }
    if (raw === '|' || raw === '|-' || raw === '|+' || raw === '>' || raw === '>-' || raw === '>+') {
      const block = parseBlockScalar(lines, index, indent, raw)
      object[key] = block.value
      index = block.next
      continue
    }
    if (raw) {
      object[key] = parseScalar(raw, warnings, lineNumber)
      continue
    }
    const nestedIndex = nextContentLine(lines, index)
    if (nestedIndex < lines.length && indentation(lines[nestedIndex]!) > indent) {
      const nested = parseYamlBlock(lines, nestedIndex, indentation(lines[nestedIndex]!), warnings)
      object[key] = nested.value
      index = nested.next
    } else object[key] = null
  }
  return { value: object, next: index }
}

function parseYaml(text: string, warnings: string[]): Record<string, FrontmatterValue> {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  if (lines.some(line => line.includes('\t') && line.match(/^\s*\t/))) {
    warnings.push('frontmatter contains tab indentation; YAML indentation must use spaces')
  }
  const parsed = parseYamlBlock(lines, 0, 0, warnings).value
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  warnings.push('frontmatter root must be a YAML mapping')
  return Object.create(null)
}

export function parseFrontmatterDocument(markdown: string): FrontmatterDocument {
  const normalized = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  if (lines[0]?.trim() !== '---') {
    return { meta: Object.create(null), body: markdown, warnings: [], present: false }
  }
  const end = lines.findIndex((line, index) => index > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line))
  if (end < 0) {
    return { meta: Object.create(null), body: markdown, warnings: ['frontmatter is not closed with ---'], present: true }
  }
  const warnings: string[] = []
  const meta = parseYaml(lines.slice(1, end).join('\n'), warnings)
  return { meta, body: lines.slice(end + 1).join('\n'), warnings, present: true }
}
