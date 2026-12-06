import path from 'node:path'

export type SourceLanguage =
  | 'typescript'
  | 'javascript'
  | 'python'
  | 'go'
  | 'rust'
  | 'java'
  | 'c'
  | 'cpp'
  | 'csharp'
  | 'kotlin'
  | 'php'
  | 'ruby'
  | 'swift'
  | 'unknown'

export type SymbolKind =
  | 'function'
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'variable'
  | 'method'
  | 'module'
export type Reference = { name: string; line: number; kind: 'import' | 'call' | 'usage' }
export type SymbolInfo = { name: string; kind: SymbolKind; line: number; signature: string }
export type FileAnalysis = {
  path: string
  language: SourceLanguage
  symbols: SymbolInfo[]
  references: Reference[]
  imports: { name: string; source: string; imported?: string }[]
}

type ImportInfo = FileAnalysis['imports'][number]

type AnalysisBuilder = {
  path: string
  language: SourceLanguage
  symbols: SymbolInfo[]
  references: Reference[]
  imports: ImportInfo[]
  seenSymbols: Set<string>
  seenReferences: Set<string>
  importLines: Set<number>
}

const LANGUAGE_BY_EXT: Record<string, SourceLanguage> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.py': 'python',
  '.pyi': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.c': 'c',
  '.h': 'cpp',
  '.cc': 'cpp',
  '.cpp': 'cpp',
  '.cxx': 'cpp',
  '.hh': 'cpp',
  '.hpp': 'cpp',
  '.hxx': 'cpp',
  '.cs': 'csharp',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.php': 'php',
  '.rb': 'ruby',
  '.swift': 'swift',
  '.vue': 'javascript',
  '.svelte': 'javascript',
}

const MAX_SYMBOLS_PER_FILE = 1000
const MAX_REFERENCES_PER_FILE = 4000
const MAX_IMPORTS_PER_FILE = 400
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/
const IDENTIFIERS = /[A-Za-z_$][\w$]*/g

export function languageFor(file: string): SourceLanguage {
  const ext = path.extname(file).toLowerCase()
  return Object.hasOwn(LANGUAGE_BY_EXT, ext) ? LANGUAGE_BY_EXT[ext]! : 'unknown'
}

function cleanSignature(line: string): string {
  return line.trim().replace(/\s+/g, ' ').slice(0, 240)
}

function createBuilder(file: string, language: SourceLanguage): AnalysisBuilder {
  return {
    path: file,
    language,
    symbols: [],
    references: [],
    imports: [],
    seenSymbols: new Set(),
    seenReferences: new Set(),
    importLines: new Set(),
  }
}

function addSymbol(builder: AnalysisBuilder, symbol: SymbolInfo): void {
  if (builder.symbols.length >= MAX_SYMBOLS_PER_FILE) return
  const key = `${symbol.kind}:${symbol.name}:${symbol.line}`
  if (builder.seenSymbols.has(key)) return
  builder.seenSymbols.add(key)
  builder.symbols.push(symbol)
}

function addReference(builder: AnalysisBuilder, reference: Reference): void {
  if (builder.references.length >= MAX_REFERENCES_PER_FILE) return
  const key = `${reference.kind}:${reference.name}:${reference.line}`
  if (builder.seenReferences.has(key)) return
  builder.seenReferences.add(key)
  builder.references.push(reference)
}

function addImport(
  builder: AnalysisBuilder,
  name: string,
  source: string,
  imported: string | undefined,
  line: number,
): void {
  if (!name || !source || builder.imports.length >= MAX_IMPORTS_PER_FILE) return
  const key = `${name}\0${source}\0${imported ?? ''}`
  if (!builder.imports.some(item => `${item.name}\0${item.source}\0${item.imported ?? ''}` === key)) {
    builder.imports.push({ name, source, ...(imported === undefined ? {} : { imported }) })
  }
  builder.importLines.add(line)
  if (IDENTIFIER.test(name)) addReference(builder, { name, line, kind: 'import' })
}

function lineOf(offset: number, starts: number[]): number {
  let low = 0
  let high = starts.length
  while (low + 1 < high) {
    const mid = (low + high) >>> 1
    if (starts[mid]! <= offset) low = mid
    else high = mid
  }
  return low + 1
}

function lineStarts(text: string): number[] {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1)
  return starts
}

/**
 * Mask comments and optionally string literals without changing offsets or line
 * numbers. This is the dependency-free parser fallback used when no native or
 * external parser is present; it prevents declarations/calls inside comments
 * and ordinary strings from contaminating the structural index.
 */
function maskNonCode(text: string, language: SourceLanguage, maskStrings: boolean): string {
  const chars = text.split('')
  const lineComments = new Set<SourceLanguage>([
    'typescript', 'javascript', 'go', 'rust', 'java', 'c', 'cpp', 'csharp',
    'kotlin', 'swift', 'php',
  ])
  const hashComments = new Set<SourceLanguage>(['python', 'ruby', 'php'])
  const blockComments = !['python', 'ruby'].includes(language)
  const nestedBlockComments = language === 'rust' || language === 'swift'
  let i = 0
  let blockDepth = 0
  let quote = ''
  let tripleQuote = false
  let escaped = false

  const blank = (index: number) => {
    if (chars[index] !== '\n' && chars[index] !== '\r') chars[index] = ' '
  }

  while (i < chars.length) {
    const current = chars[i]!
    const next = chars[i + 1] ?? ''

    if (blockDepth > 0) {
      if (nestedBlockComments && current === '/' && next === '*') {
        blank(i); blank(i + 1); blockDepth++; i += 2; continue
      }
      if (current === '*' && next === '/') {
        blank(i); blank(i + 1); blockDepth--; i += 2; continue
      }
      blank(i); i++; continue
    }

    if (quote) {
      if (maskStrings) blank(i)
      if (escaped) {
        escaped = false
        i++
        continue
      }
      if (current === '\\') {
        escaped = true
        i++
        continue
      }
      if (tripleQuote && current === quote && next === quote && chars[i + 2] === quote) {
        if (maskStrings) { blank(i + 1); blank(i + 2) }
        quote = ''
        tripleQuote = false
        i += 3
        continue
      }
      if (!tripleQuote && current === quote) quote = ''
      i++
      continue
    }

    if (blockComments && current === '/' && next === '*') {
      blank(i); blank(i + 1); blockDepth = 1; i += 2; continue
    }
    if (lineComments.has(language) && current === '/' && next === '/') {
      while (i < chars.length && chars[i] !== '\n') blank(i++)
      continue
    }
    if (hashComments.has(language) && current === '#') {
      while (i < chars.length && chars[i] !== '\n') blank(i++)
      continue
    }

    if (language === 'rust' && (current === 'r' || (current === 'b' && next === 'r'))) {
      const rawPrefix = text.slice(i).match(/^(?:br|r)(#{0,8})\"/)
      if (rawPrefix) {
        const terminator = `\"${rawPrefix[1] ?? ''}`
        const end = text.indexOf(terminator, i + rawPrefix[0].length)
        const stop = end < 0 ? chars.length : end + terminator.length
        if (maskStrings) for (let index = i; index < stop; index++) blank(index)
        i = stop
        continue
      }
    }
    if (language === 'cpp' && current === 'R' && next === '"') {
      const rawPrefix = text.slice(i).match(/^R\"([^ ()\\\t\\r\\n]{0,16})\(/)
      if (rawPrefix) {
        const terminator = `)${rawPrefix[1]}\"`
        const end = text.indexOf(terminator, i + rawPrefix[0].length)
        const stop = end < 0 ? chars.length : end + terminator.length
        if (maskStrings) for (let index = i; index < stop; index++) blank(index)
        i = stop
        continue
      }
    }
    if (language === 'swift' && current === '#') {
      const rawPrefix = text.slice(i).match(/^(#+)(\"{1,3})/)
      if (rawPrefix) {
        const terminator = `${rawPrefix[2]}${rawPrefix[1]}`
        const end = text.indexOf(terminator, i + rawPrefix[0].length)
        const stop = end < 0 ? chars.length : end + terminator.length
        if (maskStrings) for (let index = i; index < stop; index++) blank(index)
        i = stop
        continue
      }
    }

    if (current === '"' || current === "'" || (current === '`' && ['typescript', 'javascript', 'go'].includes(language))) {
      quote = current
      tripleQuote = ['python', 'java', 'kotlin', 'swift'].includes(language) && next === current && chars[i + 2] === current
      if (maskStrings) blank(i)
      if (tripleQuote) {
        if (maskStrings) { blank(i + 1); blank(i + 2) }
        i += 3
      } else {
        i++
      }
      escaped = false
      continue
    }
    i++
  }
  return chars.join('')
}

function collectNamedReferences(builder: AnalysisBuilder, code: string): void {
  const names = new Set<string>()
  for (const symbol of builder.symbols) names.add(symbol.name)
  for (const item of builder.imports) if (IDENTIFIER.test(item.name)) names.add(item.name)
  if (!names.size) return

  const codeLines = code.split(/\r?\n/)
  const definitionsByLine = new Map<number, Set<string>>()
  for (const symbol of builder.symbols) {
    const set = definitionsByLine.get(symbol.line) ?? new Set<string>()
    set.add(symbol.name)
    definitionsByLine.set(symbol.line, set)
  }

  for (let i = 0; i < codeLines.length; i++) {
    const lineNumber = i + 1
    if (builder.importLines.has(lineNumber)) continue
    const line = codeLines[i]!
    const definitionNames = definitionsByLine.get(lineNumber) ?? new Set<string>()
    const skippedDefinition = new Set<string>()
    for (const match of line.matchAll(IDENTIFIERS)) {
      const name = match[0]
      if (!names.has(name)) continue
      if (definitionNames.has(name) && !skippedDefinition.has(name)) {
        skippedDefinition.add(name)
        continue
      }
      const after = line.slice((match.index ?? 0) + name.length)
      const isCall = /^\s*\(/.test(after) || /^\s*\.\s*[A-Za-z_$][\w$]*\s*\(/.test(after) || /^\s*::\s*(?:<[^>]*>\s*)?\(/.test(after)
      addReference(builder, { name, line: lineNumber, kind: isCall ? 'call' : 'usage' })
    }
  }
}

function finish(builder: AnalysisBuilder, code: string): FileAnalysis {
  collectNamedReferences(builder, code)
  return {
    path: builder.path,
    language: builder.language,
    symbols: builder.symbols.slice(0, MAX_SYMBOLS_PER_FILE),
    references: builder.references.slice(0, MAX_REFERENCES_PER_FILE),
    imports: builder.imports.slice(0, MAX_IMPORTS_PER_FILE),
  }
}

function analyzeJavaScript(file: string, text: string, language: 'typescript' | 'javascript'): FileAnalysis {
  const builder = createBuilder(file, language)
  const commented = maskNonCode(text, language, false).split(/\r?\n/)
  const code = maskNonCode(text, language, true)
  const codeLines = code.split(/\r?\n/)
  const exportRe = /^\s*export\s+(?:default\s+)?(?:async\s+)?(function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/
  const declRe = /^\s*(?:(?:export|declare|abstract|public|private|protected|static|async)\s+)*(function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/
  const varRe = /^\s*(?:(?:export|const|let|var)\s+)([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/

  for (let i = 0; i < commented.length; i++) {
    const line = commented[i]!
    const codeLine = codeLines[i] ?? ''
    const lineNumber = i + 1
    const sideEffect = line.match(/^\s*import\s*["']([^"']+)["']/)
    if (sideEffect) {
      addImport(builder, '*', sideEffect[1]!, '*', lineNumber)
      continue
    }
    const im = line.match(/^\s*import\s+(.+?)\s+from\s*["']([^"']+)["']/)
    if (im) {
      const clause = im[1]!.trim().replace(/^type\s+/, '')
      const source = im[2]!
      const addNamed = (body: string) => {
        for (const item of body.split(',')) {
          const parts = item.trim().replace(/^type\s+/, '').split(/\s+as\s+/).map(x => x.trim())
          const imported = parts[0] ?? ''
          const name = parts.at(-1) ?? ''
          if (IDENTIFIER.test(name)) addImport(builder, name, source, imported, lineNumber)
        }
      }
      if (clause.startsWith('{') && clause.endsWith('}')) addNamed(clause.slice(1, -1))
      else if (clause.startsWith('*')) {
        const match = clause.match(/^\*\s+as\s+([A-Za-z_$][\w$]*)$/)
        if (match) addImport(builder, match[1]!, source, '*', lineNumber)
      } else {
        const comma = clause.indexOf(',')
        const first = (comma < 0 ? clause : clause.slice(0, comma)).trim()
        if (IDENTIFIER.test(first)) addImport(builder, first, source, 'default', lineNumber)
        if (comma >= 0) {
          const rest = clause.slice(comma + 1).trim()
          if (rest.startsWith('{') && rest.endsWith('}')) addNamed(rest.slice(1, -1))
        }
      }
      continue
    }

    const req = line.match(/^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*["']([^"']+)["']\s*\)/)
    if (req) {
      addImport(builder, req[1]!, req[2]!, '*', lineNumber)
      continue
    }
    const destructReq = line.match(/^\s*(?:const|let|var)\s*\{([^}]+)\}\s*=\s*require\s*\(\s*["']([^"']+)["']\s*\)/)
    if (destructReq) {
      for (const item of destructReq[1]!.split(',')) {
        const parts = item.trim().split(/\s*:\s*/).map(value => value.trim())
        const imported = parts[0]!
        const name = parts.at(-1) ?? ''
        if (IDENTIFIER.test(name) && IDENTIFIER.test(imported)) addImport(builder, name, destructReq[2]!, imported, lineNumber)
      }
      continue
    }

    const exported = codeLine.match(exportRe)
    const declaration = codeLine.match(declRe)
    if (exported) addSymbol(builder, { name: exported[2]!, kind: exported[1] as SymbolKind, line: lineNumber, signature: cleanSignature(line) })
    else if (declaration) addSymbol(builder, { name: declaration[2]!, kind: declaration[1] as SymbolKind, line: lineNumber, signature: cleanSignature(line) })
    const variable = codeLine.match(varRe)
    if (variable) addSymbol(builder, { name: variable[1]!, kind: 'function', line: lineNumber, signature: cleanSignature(line) })
    const method = codeLine.match(/^\s*(?:public|private|protected|static|async|get|set)?\s*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/)
    if (method && !['if', 'for', 'while', 'switch', 'catch', 'function'].includes(method[1]!)) {
      addSymbol(builder, { name: method[1]!, kind: 'method', line: lineNumber, signature: cleanSignature(line) })
    }
  }

  for (const match of maskNonCode(text, language, false).matchAll(/^\s*export\s+\{\s*([^}]+)\s*\}\s*from\s*["']([^"']+)["']/gm)) {
    const line = lineOf(match.index ?? 0, lineStarts(text))
    for (const item of match[1]!.split(',')) {
      const parts = item.trim().replace(/^type\s+/, '').split(/\s+as\s+/).map(value => value.trim())
      const imported = parts[0]
      const name = parts.at(-1)
      if (name && imported) addImport(builder, name, match[2]!, imported, line)
    }
  }
  return finish(builder, code)
}

function analyzePython(file: string, text: string): FileAnalysis {
  const builder = createBuilder(file, 'python')
  const commented = maskNonCode(text, 'python', false).split(/\r?\n/)
  const code = maskNonCode(text, 'python', true)
  const codeLines = code.split(/\r?\n/)
  const fromRe = /^\s*from\s+([.A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s+import\s+(.+)$/
  const importRe = /^\s*import\s+(.+)$/

  for (let i = 0; i < commented.length; i++) {
    const line = commented[i]!
    const codeLine = codeLines[i] ?? ''
    const lineNumber = i + 1
    const def = codeLine.match(/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/)
    if (def) addSymbol(builder, { name: def[1]!, kind: 'function', line: lineNumber, signature: cleanSignature(line) })
    const cls = codeLine.match(/^\s*class\s+([A-Za-z_]\w*)\b/)
    if (cls) addSymbol(builder, { name: cls[1]!, kind: 'class', line: lineNumber, signature: cleanSignature(line) })

    const from = line.match(fromRe)
    if (from) {
      const source = from[1]!
      for (const part of from[2]!.replace(/[()]/g, '').split(',')) {
        const raw = part.trim().split(/\s+as\s+/)
        const imported = raw[0]!.trim()
        const name = raw.at(-1)!.trim()
        if (IDENTIFIER.test(name) && name !== '*') addImport(builder, name, source, imported, lineNumber)
      }
      continue
    }
    const imported = line.match(importRe)
    if (imported) {
      for (const part of imported[1]!.split(',')) {
        const raw = part.trim().split(/\s+as\s+/)
        const source = raw[0]!.trim()
        const name = (raw.at(-1) || source).trim().split('.')[0]!
        if (IDENTIFIER.test(name)) addImport(builder, name, source, '*', lineNumber)
      }
    }
  }
  return finish(builder, code)
}

function analyzeGo(file: string, text: string): FileAnalysis {
  const builder = createBuilder(file, 'go')
  const commented = maskNonCode(text, 'go', false).split(/\r?\n/)
  const code = maskNonCode(text, 'go', true)
  const codeLines = code.split(/\r?\n/)
  let inImportBlock = false

  for (let i = 0; i < commented.length; i++) {
    const raw = commented[i]!
    const line = codeLines[i] ?? ''
    const lineNumber = i + 1
    if (/^\s*import\s*\(/.test(line)) { inImportBlock = true; continue }
    if (inImportBlock && /^\s*\)/.test(line)) { inImportBlock = false; continue }

    const importText = (inImportBlock ? raw : raw.replace(/^\s*import\s+/, '')).trim()
    if (inImportBlock || /^\s*import\s+/.test(line)) {
      const match = importText.match(/^(?:(\.|_|[A-Za-z_]\w*)\s+)?"([^"]+)"/)
      if (match) {
        const alias = match[1]
        if (alias !== '_' && alias !== '.') {
          const name = alias || match[2]!.split('/').at(-1)!.replace(/-.*$/, '')
          addImport(builder, name, match[2]!, '*', lineNumber)
        }
      }
      continue
    }

    const functionMatch = line.match(/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(/)
    if (functionMatch) {
      const isMethod = /^\s*func\s*\(/.test(line)
      addSymbol(builder, { name: functionMatch[1]!, kind: isMethod ? 'method' : 'function', line: lineNumber, signature: cleanSignature(raw) })
    }
    const typeMatch = line.match(/^\s*type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/)
    if (typeMatch) addSymbol(builder, { name: typeMatch[1]!, kind: typeMatch[2] === 'struct' ? 'class' : 'interface', line: lineNumber, signature: cleanSignature(raw) })
    else {
      const alias = line.match(/^\s*type\s+([A-Za-z_]\w*)\s+/)
      if (alias) addSymbol(builder, { name: alias[1]!, kind: 'type', line: lineNumber, signature: cleanSignature(raw) })
    }
  }
  return finish(builder, code)
}

function parseRustUse(builder: AnalysisBuilder, statement: string, line: number): void {
  const parsePath = (value: string, prefix = '') => {
    const item = value.trim().replace(/^\{/, '').replace(/\}$/, '').trim()
    if (!item) return
    if (item.startsWith('{')) {
      parsePath(item.slice(1, -1), prefix)
      return
    }
    const aliasParts = item.split(/\s+as\s+/)
    const pathText = aliasParts[0]!.trim()
    const alias = aliasParts[1]?.trim()
    const segments = pathText.split('::').filter(Boolean)
    const sourceSegments = [...prefix.split('::').filter(Boolean), ...segments]
    if (!sourceSegments.length) return
    const imported = sourceSegments.at(-1)!
    const name = alias || imported
    if (name === 'self') {
      const parent = sourceSegments.slice(0, -1)
      const binding = parent.at(-1)
      if (binding) addImport(builder, binding, parent.join('::'), '*', line)
      return
    }
    if (name === '*') {
      addImport(builder, '*', sourceSegments.join('::'), '*', line)
      return
    }
    if (sourceSegments.length === 2 && ['crate', 'self', 'super'].includes(sourceSegments[0]!)) {
      addImport(builder, name, sourceSegments.join('::'), '*', line)
      return
    }
    const moduleSource = sourceSegments.slice(0, -1).join('::') || sourceSegments[0]!
    if (IDENTIFIER.test(name)) addImport(builder, name, moduleSource, imported, line)
  }

  const body = statement.replace(/^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+/, '').replace(/;\s*$/, '').trim()
  const brace = body.indexOf('{')
  if (brace >= 0) {
    const prefix = body.slice(0, brace).replace(/::$/, '')
    const inner = body.slice(brace + 1, body.lastIndexOf('}'))
    for (const item of inner.split(',')) parsePath(item, prefix)
  } else parsePath(body)
}

function analyzeRust(file: string, text: string): FileAnalysis {
  const builder = createBuilder(file, 'rust')
  const commented = maskNonCode(text, 'rust', false).split(/\r?\n/)
  const code = maskNonCode(text, 'rust', true)
  const codeLines = code.split(/\r?\n/)
  let braceDepth = 0
  const implDepths: number[] = []

  for (let i = 0; i < commented.length; i++) {
    const raw = commented[i]!
    const line = codeLines[i] ?? ''
    const lineNumber = i + 1
    const use = raw.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+(.+);\s*$/)
    if (use) { parseRustUse(builder, raw, lineNumber); continue }
    const module = line.match(/^\s*mod\s+([A-Za-z_]\w*)\s*;/)
    if (module) addImport(builder, module[1]!, `crate::${module[1]}`, '*', lineNumber)

    const isImpl = /^\s*(?:unsafe\s+)?impl\b/.test(line)
    const beforeDepth = braceDepth
    const opens = (line.match(/\{/g) || []).length
    const closes = (line.match(/\}/g) || []).length
    const insideImpl = braceDepth > 0 || implDepths.some(depth => depth <= beforeDepth) || isImpl

    const fn = line.match(/^\s*(?:(?:pub(?:\([^)]*\))?|async|unsafe|const|extern(?:\s+"[^"]+")?)\s+)*fn\s+([A-Za-z_]\w*)\s*\(/)
    if (fn) addSymbol(builder, { name: fn[1]!, kind: insideImpl ? 'method' : 'function', line: lineNumber, signature: cleanSignature(raw) })
    const typePatterns: Array<[RegExp, SymbolKind]> = [
      [/^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)/, 'class'],
      [/^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_]\w*)/, 'enum'],
      [/^\s*(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_]\w*)/, 'interface'],
      [/^\s*(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_]\w*)/, 'type'],
      [/^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\s*\{/, 'module'],
    ]
    for (const [pattern, kind] of typePatterns) {
      const match = line.match(pattern)
      if (match) { addSymbol(builder, { name: match[1]!, kind, line: lineNumber, signature: cleanSignature(raw) }); break }
    }

    let depth = beforeDepth
    for (const _ of line.matchAll(/\{/g)) {
      depth++
      if (isImpl && depth === beforeDepth + 1) implDepths.push(depth)
    }
    depth -= closes
    braceDepth = Math.max(0, depth)
    while (implDepths.length && implDepths.at(-1)! > braceDepth) implDepths.pop()
    if (opens === 0 && closes > 0) while (implDepths.length && implDepths.at(-1)! > braceDepth) implDepths.pop()
  }
  return finish(builder, code)
}

function analyzeJava(file: string, text: string): FileAnalysis {
  const builder = createBuilder(file, 'java')
  const commented = maskNonCode(text, 'java', false).split(/\r?\n/)
  const code = maskNonCode(text, 'java', true)
  const codeLines = code.split(/\r?\n/)
  let braceDepth = 0
  const classDepths: number[] = []

  for (let i = 0; i < commented.length; i++) {
    const raw = commented[i]!
    const line = codeLines[i] ?? ''
    const lineNumber = i + 1
    const imp = raw.match(/^\s*import\s+(static\s+)?([\w$.]+)\s*;/)
    if (imp) {
      const parts = imp[2]!.split('.')
      if (imp[1]) {
        const method = parts.pop()!
        addImport(builder, method, parts.join('.'), method, lineNumber)
      } else {
        const name = parts.at(-1)!
        addImport(builder, name, parts.join('.'), name, lineNumber)
      }
      continue
    }

    const typePatterns: Array<[RegExp, SymbolKind]> = [
      [/^\s*(?:(?:public|protected|private|abstract|final|static|sealed|non-sealed)\s+)*(?:@interface)\s+([A-Za-z_$][\w$]*)/, 'interface'],
      [/^\s*(?:(?:public|protected|private|abstract|final|static|sealed|non-sealed)\s+)*(?:class|record)\s+([A-Za-z_$][\w$]*)/, 'class'],
      [/^\s*(?:(?:public|protected|private|abstract|static)\s+)*interface\s+([A-Za-z_$][\w$]*)/, 'interface'],
      [/^\s*(?:(?:public|protected|private|static)\s+)*enum\s+([A-Za-z_$][\w$]*)/, 'enum'],
    ]
    for (const [pattern, kind] of typePatterns) {
      const match = line.match(pattern)
      if (match) { addSymbol(builder, { name: match[1]!, kind, line: lineNumber, signature: cleanSignature(raw) }); break }
    }

    const classOpen = /\b(?:class|record|interface|enum)\s+[A-Za-z_$][\w$]*[^;]*\{/.test(line)
    const constructor = line.match(/^\s*(?:(?:public|protected|private)\s+)?([A-Z][A-Za-z0-9_$]*)\s*\{/)
    const method = line.match(/^\s*(?:(?:public|protected|private|static|final|abstract|synchronized|native|default)\s+)*(?:[A-Za-z_$][\w$.[\]<>?, ]*\s+)+([A-Za-z_$][\w$]*)\s*\([^;]*\)\s*(?:throws\s+[\w., ]+)?\s*(?:\{|;|$)/)
    if (constructor && classDepths.length) addSymbol(builder, { name: constructor[1]!, kind: 'method', line: lineNumber, signature: cleanSignature(raw) })
    else if (method && !['if', 'for', 'while', 'switch', 'catch', 'return', 'new'].includes(method[1]!)) {
      addSymbol(builder, { name: method[1]!, kind: classDepths.length || classOpen ? 'method' : 'function', line: lineNumber, signature: cleanSignature(raw) })
    }
    const opens = (line.match(/\{/g) || []).length
    const closes = (line.match(/\}/g) || []).length
    if (classOpen && opens) classDepths.push(braceDepth + 1)
    braceDepth = Math.max(0, braceDepth + opens - closes)
    while (classDepths.length && classDepths.at(-1)! > braceDepth) classDepths.pop()
  }
  return finish(builder, code)
}

function parseCIncludes(builder: AnalysisBuilder, lines: string[]): void {
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i]!.match(/^\s*#\s*include\s*"([^"]+)"/)
    if (match) addImport(builder, '*', match[1]!, '*', i + 1)
  }
}

function analyzeC(file: string, text: string, language: 'c' | 'cpp'): FileAnalysis {
  const builder = createBuilder(file, language)
  const commented = maskNonCode(text, language, false).split(/\r?\n/)
  const code = maskNonCode(text, language, true)
  const codeLines = code.split(/\r?\n/)
  parseCIncludes(builder, commented)
  let braceDepth = 0
  const classDepths: number[] = []

  for (let i = 0; i < codeLines.length; i++) {
    const line = codeLines[i]!
    const raw = commented[i] ?? ''
    const lineNumber = i + 1
    const typeMatch = line.match(/^\s*(?:(?:typedef)\s+)?(struct|union|enum|class|namespace)\s+([A-Za-z_]\w*(?:::\w+)*)?\s*(?:\{|;)/)
    if (typeMatch && typeMatch[2]) {
      const kind: SymbolKind = typeMatch[1] === 'enum' ? 'enum' : typeMatch[1] === 'namespace' ? 'module' : 'class'
      addSymbol(builder, { name: typeMatch[2]!.split('::').at(-1)!, kind, line: lineNumber, signature: cleanSignature(raw) })
    }
    const alias = line.match(/^\s*using\s+([A-Za-z_]\w*)\s*=/)
    if (alias) addSymbol(builder, { name: alias[1]!, kind: 'type', line: lineNumber, signature: cleanSignature(raw) })
    const typedef = line.match(/^\s*typedef\b.*\b([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*;/)
    if (typedef) addSymbol(builder, { name: typedef[1]!, kind: 'type', line: lineNumber, signature: cleanSignature(raw) })

    const functionMatch = line.match(/^\s*(?:(?:template\s*<[^>]*>\s*)|(?:(?:static|inline|extern|constexpr|virtual|explicit|friend|register|unsigned|signed|long|short)\s+))*(?:[A-Za-z_][\w:<>.,*&~]*\s+)+((?:[A-Za-z_]\w*::)*~?[A-Za-z_]\w*|operator\s*[^\s(]+)\s*\(/)
    const ctorMatch = language === 'cpp' && classDepths.length
      ? line.match(/^\s*(?:explicit\s+)?(~?[A-Za-z_]\w*)\s*\(/)
      : null
    const name = functionMatch?.[1] ?? ctorMatch?.[1]
    if (name && !['if', 'for', 'while', 'switch', 'catch', 'sizeof', 'return', 'new', 'delete'].includes(name)) {
      const finalName = name.split('::').at(-1)!.replace(/^~/, '')
      const kind: SymbolKind = name.includes('::') || ctorMatch ? 'method' : classDepths.length ? 'method' : 'function'
      addSymbol(builder, { name: finalName, kind, line: lineNumber, signature: cleanSignature(raw) })
    }

    const opens = (line.match(/\{/g) || []).length
    const closes = (line.match(/\}/g) || []).length
    if (/\b(?:class|struct|union|namespace)\s+[A-Za-z_]\w*[^;]*\{/.test(line) && opens) classDepths.push(braceDepth + 1)
    braceDepth = Math.max(0, braceDepth + opens - closes)
    while (classDepths.length && classDepths.at(-1)! > braceDepth) classDepths.pop()
  }
  return finish(builder, code)
}

function analyzeCSharp(file: string, text: string): FileAnalysis {
  const builder = createBuilder(file, 'csharp')
  const commented = maskNonCode(text, 'csharp', false).split(/\r?\n/)
  const code = maskNonCode(text, 'csharp', true)
  const codeLines = code.split(/\r?\n/)
  let braceDepth = 0
  const typeDepths: number[] = []
  for (let i = 0; i < codeLines.length; i++) {
    const line = codeLines[i]!
    const raw = commented[i] ?? ''
    const lineNumber = i + 1
    const using = raw.match(/^\s*using\s+(?:(\w+)\s*=\s*)?([\w.]+)\s*;/)
    if (using) {
      const segments = using[2]!.split('.')
      const name = using[1] || segments.at(-1)!
      addImport(builder, name, using[2]!, segments.at(-1), lineNumber)
      continue
    }
    const type = line.match(/^\s*(?:(?:public|internal|private|protected|abstract|sealed|static|partial|new)\s+)*(?:class|struct|record|interface|enum)\s+([A-Za-z_]\w*)/)
    if (type) {
      const kind: SymbolKind = /\binterface\b/.test(line) ? 'interface' : /\benum\b/.test(line) ? 'enum' : 'class'
      addSymbol(builder, { name: type[1]!, kind, line: lineNumber, signature: cleanSignature(raw) })
    }
    const method = line.match(/^\s*(?:(?:public|internal|private|protected|static|virtual|override|abstract|async|sealed|extern|new|unsafe)\s+)*(?:[A-Za-z_][\w.<>,?\[\]]*\s+)+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:\{|=>|;)/)
    if (method && !['if', 'for', 'foreach', 'while', 'switch', 'catch', 'using', 'lock'].includes(method[1]!)) {
      addSymbol(builder, { name: method[1]!, kind: type ? 'method' : typeDepths.length ? 'method' : 'function', line: lineNumber, signature: cleanSignature(raw) })
    }
    const opens = (line.match(/\{/g) || []).length
    const closes = (line.match(/\}/g) || []).length
    if (/\b(?:class|struct|record|interface|enum)\s+[A-Za-z_]\w*[^;]*\{/.test(line) && opens) typeDepths.push(braceDepth + 1)
    braceDepth = Math.max(0, braceDepth + opens - closes)
    while (typeDepths.length && typeDepths.at(-1)! > braceDepth) typeDepths.pop()
  }
  return finish(builder, code)
}

function analyzeKotlin(file: string, text: string): FileAnalysis {
  const builder = createBuilder(file, 'kotlin')
  const commented = maskNonCode(text, 'kotlin', false).split(/\r?\n/)
  const code = maskNonCode(text, 'kotlin', true)
  const codeLines = code.split(/\r?\n/)
  let braceDepth = 0
  const classDepths: number[] = []
  for (let i = 0; i < codeLines.length; i++) {
    const line = codeLines[i]!
    const raw = commented[i] ?? ''
    const lineNumber = i + 1
    const imported = raw.match(/^\s*import\s+([\w.]+)(?:\s+as\s+(\w+))?\s*$/)
    if (imported) {
      const parts = imported[1]!.split('.')
      addImport(builder, imported[2] || parts.at(-1)!, imported[1]!, parts.at(-1), lineNumber)
      continue
    }
    const type = line.match(/^\s*(?:(?:public|private|protected|internal|open|abstract|sealed|data|enum|annotation|expect|actual)\s+)*(class|interface|object|typealias)\s+([A-Za-z_]\w*)/)
    if (type) {
      const kind: SymbolKind = type[1] === 'interface' ? 'interface' : type[1] === 'typealias' ? 'type' : 'class'
      addSymbol(builder, { name: type[2]!, kind, line: lineNumber, signature: cleanSignature(raw) })
    }
    const fn = line.match(/^\s*(?:(?:public|private|protected|internal|open|override|inline|suspend|tailrec|operator|infix|external)\s+)*fun\s+(?:(?:[A-Za-z_]\w*)\.)?([A-Za-z_]\w*)\s*\(/)
    if (fn) addSymbol(builder, { name: fn[1]!, kind: classDepths.length ? 'method' : 'function', line: lineNumber, signature: cleanSignature(raw) })
    const opens = (line.match(/\{/g) || []).length
    const closes = (line.match(/\}/g) || []).length
    if (/\b(?:class|interface|object)\s+[A-Za-z_]\w*[^;]*\{/.test(line) && opens) classDepths.push(braceDepth + 1)
    braceDepth = Math.max(0, braceDepth + opens - closes)
    while (classDepths.length && classDepths.at(-1)! > braceDepth) classDepths.pop()
  }
  return finish(builder, code)
}

function analyzePhp(file: string, text: string): FileAnalysis {
  const builder = createBuilder(file, 'php')
  const commented = maskNonCode(text, 'php', false).split(/\r?\n/)
  const code = maskNonCode(text, 'php', true)
  const codeLines = code.split(/\r?\n/)
  let braceDepth = 0
  const classDepths: number[] = []
  for (let i = 0; i < codeLines.length; i++) {
    const line = codeLines[i]!
    const raw = commented[i] ?? ''
    const lineNumber = i + 1
    const use = raw.match(/^\s*use\s+([\\A-Za-z_][\\\w]*)(?:\s+as\s+(\w+))?\s*;/)
    if (use) {
      const source = use[1]!.replace(/^\\/, '')
      const parts = source.split('\\')
      addImport(builder, use[2] || parts.at(-1)!, source, parts.at(-1), lineNumber)
      continue
    }
    const type = line.match(/^\s*(?:(?:abstract|final|readonly)\s+)*(class|interface|trait|enum)\s+([A-Za-z_]\w*)/)
    if (type) {
      const kind: SymbolKind = type[1] === 'interface' || type[1] === 'trait' ? 'interface' : type[1] === 'enum' ? 'enum' : 'class'
      addSymbol(builder, { name: type[2]!, kind, line: lineNumber, signature: cleanSignature(raw) })
    }
    const fn = line.match(/^\s*(?:(?:public|protected|private|static|final|abstract)\s+)*function\s+&?([A-Za-z_]\w*)\s*\(/)
    if (fn) addSymbol(builder, { name: fn[1]!, kind: classDepths.length ? 'method' : 'function', line: lineNumber, signature: cleanSignature(raw) })
    const opens = (line.match(/\{/g) || []).length
    const closes = (line.match(/\}/g) || []).length
    if (/\b(?:class|interface|trait|enum)\s+[A-Za-z_]\w*[^;]*\{/.test(line) && opens) classDepths.push(braceDepth + 1)
    braceDepth = Math.max(0, braceDepth + opens - closes)
    while (classDepths.length && classDepths.at(-1)! > braceDepth) classDepths.pop()
  }
  return finish(builder, code)
}

function analyzeRuby(file: string, text: string): FileAnalysis {
  const builder = createBuilder(file, 'ruby')
  const commented = maskNonCode(text, 'ruby', false).split(/\r?\n/)
  const code = maskNonCode(text, 'ruby', true)
  const codeLines = code.split(/\r?\n/)
  for (let i = 0; i < codeLines.length; i++) {
    const line = codeLines[i]!
    const raw = commented[i] ?? ''
    const lineNumber = i + 1
    const require = raw.match(/^\s*require_relative\s+["']([^"']+)["']/)
    if (require) addImport(builder, '*', require[1]!, '*', lineNumber)
    const type = line.match(/^\s*(class|module)\s+([A-Z][A-Za-z0-9_:]*)/)
    if (type) addSymbol(builder, { name: type[2]!.split('::').at(-1)!, kind: type[1] === 'module' ? 'module' : 'class', line: lineNumber, signature: cleanSignature(raw) })
    const fn = line.match(/^\s*def\s+(?:self\.)?([A-Za-z_]\w*[!?=]?)/)
    if (fn) addSymbol(builder, { name: fn[1]!, kind: 'method', line: lineNumber, signature: cleanSignature(raw) })
  }
  return finish(builder, code)
}

function analyzeSwift(file: string, text: string): FileAnalysis {
  const builder = createBuilder(file, 'swift')
  const commented = maskNonCode(text, 'swift', false).split(/\r?\n/)
  const code = maskNonCode(text, 'swift', true)
  const codeLines = code.split(/\r?\n/)
  let braceDepth = 0
  const typeDepths: number[] = []
  for (let i = 0; i < codeLines.length; i++) {
    const line = codeLines[i]!
    const raw = commented[i] ?? ''
    const lineNumber = i + 1
    const imp = raw.match(/^\s*import\s+([A-Za-z_]\w*)\s*$/)
    if (imp) { addImport(builder, imp[1]!, imp[1]!, '*', lineNumber); continue }
    const type = line.match(/^\s*(?:(?:public|private|internal|open|final|indirect|distributed)\s+)*(class|struct|enum|protocol|actor|typealias)\s+([A-Za-z_]\w*)/)
    if (type) {
      const kind: SymbolKind = type[1] === 'protocol' ? 'interface' : type[1] === 'enum' ? 'enum' : type[1] === 'typealias' ? 'type' : 'class'
      addSymbol(builder, { name: type[2]!, kind, line: lineNumber, signature: cleanSignature(raw) })
    }
    const fn = line.match(/^\s*(?:(?:public|private|internal|open|static|class|mutating|override|final|convenience|required|nonisolated|async|throws|rethrows)\s+)*func\s+([A-Za-z_]\w*)\s*\(/)
    if (fn) addSymbol(builder, { name: fn[1]!, kind: typeDepths.length ? 'method' : 'function', line: lineNumber, signature: cleanSignature(raw) })
    const opens = (line.match(/\{/g) || []).length
    const closes = (line.match(/\}/g) || []).length
    if (/\b(?:class|struct|enum|protocol|actor)\s+[A-Za-z_]\w*[^;]*\{/.test(line) && opens) typeDepths.push(braceDepth + 1)
    braceDepth = Math.max(0, braceDepth + opens - closes)
    while (typeDepths.length && typeDepths.at(-1)! > braceDepth) typeDepths.pop()
  }
  return finish(builder, code)
}

export function analyzeSource(file: string, text: string): FileAnalysis {
  const language = languageFor(file)
  switch (language) {
    case 'typescript':
    case 'javascript': return analyzeJavaScript(file, text, language)
    case 'python': return analyzePython(file, text)
    case 'go': return analyzeGo(file, text)
    case 'rust': return analyzeRust(file, text)
    case 'java': return analyzeJava(file, text)
    case 'c': return analyzeC(file, text, 'c')
    case 'cpp': return analyzeC(file, text, 'cpp')
    case 'csharp': return analyzeCSharp(file, text)
    case 'kotlin': return analyzeKotlin(file, text)
    case 'php': return analyzePhp(file, text)
    case 'ruby': return analyzeRuby(file, text)
    case 'swift': return analyzeSwift(file, text)
    default: return { path: file, language, symbols: [], references: [], imports: [] }
  }
}

export function symbolLineMap(analysis: FileAnalysis): Map<number, SymbolInfo> {
  return new Map(analysis.symbols.map(symbol => [symbol.line, symbol]))
}
