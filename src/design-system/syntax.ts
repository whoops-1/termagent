import { paint } from './ansi.js'
import type { ColorCapability, Theme } from './types.js'

const ALIASES: Record<string, string> = {
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript',
  py: 'python', sh: 'bash', shell: 'bash', zsh: 'bash',
  yml: 'yaml', md: 'markdown', text: 'plaintext', txt: 'plaintext',
  rs: 'rust', golang: 'go', cpp: 'c', cc: 'c', cxx: 'c', h: 'c', hpp: 'c',
}

const KEYWORDS: Record<string, Set<string>> = {
  javascript: new Set('const let var function return if else for while import from export class extends new async await try catch finally throw true false null undefined typeof in of switch case break continue default'.split(/\s+/)),
  typescript: new Set('const let var function return if else for while import from export class extends new async await try catch finally throw true false null undefined typeof in of switch case break continue default interface type implements public private protected readonly enum unknown any number string boolean void never satisfies as'.split(/\s+/)),
  python: new Set('def class return if elif else for while import from as async await try except finally raise True False None and or not in is lambda yield with pass break continue'.split(/\s+/)),
  bash: new Set('if then elif else fi for in do done case esac function export local readonly unset source return exit while until'.split(/\s+/)),
  go: new Set('package import func var const type struct interface map chan go defer return if else for range switch case default break continue select true false nil'.split(/\s+/)),
  rust: new Set('fn let mut const pub mod use struct enum trait impl for in while loop match if else return async await move ref where self Self true false Some None Ok Err'.split(/\s+/)),
  java: new Set('package import public private protected class interface enum extends implements static final void int long double boolean return if else for while switch case break continue new try catch finally throw throws true false null this super'.split(/\s+/)),
  c: new Set('include define const static extern struct union enum typedef return if else for while do switch case break continue sizeof void int long char float double bool true false NULL nullptr class namespace template auto'.split(/\s+/)),
  sql: new Set('SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE JOIN LEFT RIGHT INNER OUTER ON GROUP BY ORDER ASC DESC LIMIT OFFSET HAVING AS AND OR NOT NULL IS CREATE TABLE DROP ALTER INDEX'.split(/\s+/)),
  json: new Set(['true', 'false', 'null']),
  yaml: new Set(['true', 'false', 'null']),
  toml: new Set(['true', 'false']),
}

const HASH_COMMENT_LANGS = new Set(['python', 'bash', 'yaml', 'toml'])
const DOUBLE_DASH_COMMENT_LANGS = new Set(['sql'])
const NUMBER_RE = /^(?:0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?n?)$/
const TOKEN_RE = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?n?)\b|[A-Za-z_$][\w$-]*|===|!==|==|!=|=>|<=|>=|&&|\|\||[{}()[\].,:;]|[+*/%=!?<>-]|\s+|.)/g

function languageName(language: string) {
  const normalized = language.toLowerCase().trim()
  return ALIASES[normalized] ?? normalized
}

function findCommentStart(line: string, marker: string): number {
  let quote = ''
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (quote) {
      if (ch === '\\') { i++; continue }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === '\'' || ch === '`') { quote = ch; continue }
    if (line.startsWith(marker, i)) return i
  }
  return -1
}

function styleToken(token: string, language: string, theme: Theme, capability: ColorCapability, nextNonSpace: string) {
  if (!token || /^\s+$/.test(token)) return token
  if (NUMBER_RE.test(token)) return paint(token, { fg: theme.syntaxNumber, capability })
  if (/^(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)$/.test(token)) return paint(token, { fg: theme.syntaxString, capability })
  const lookup = language === 'sql' ? token.toUpperCase() : token
  if (KEYWORDS[language]?.has(lookup)) return paint(token, { fg: theme.syntaxKeyword, capability, attrs: { bold: true } })
  if (/^[A-Za-z_$][\w$-]*$/.test(token) && nextNonSpace.startsWith('(')) return paint(token, { fg: theme.syntaxFunction, capability })
  if (/^[{}()[\].,:;]$/.test(token)) return paint(token, { fg: theme.syntaxPunctuation, capability })
  if (/^(?:===|!==|==|!=|=>|<=|>=|&&|\|\||[+*/%=!?<>-])$/.test(token)) return paint(token, { fg: theme.syntaxOperator, capability })
  if (/^[A-Z][A-Za-z0-9_$-]*$/.test(token)) return paint(token, { fg: theme.syntaxType, capability })
  return token
}

export function highlightLine(line: string, languageInput: string, theme: Theme, capability: ColorCapability) {
  const language = languageName(languageInput)
  if (language === 'plaintext' || language === 'markdown') return line

  const marker = HASH_COMMENT_LANGS.has(language)
    ? '#'
    : DOUBLE_DASH_COMMENT_LANGS.has(language)
      ? '--'
      : '//'
  const commentIndex = findCommentStart(line, marker)

  let code = line
  let comment = ''
  if (commentIndex >= 0) {
    code = line.slice(0, commentIndex)
    comment = line.slice(commentIndex)
  }

  const tokens = code.match(TOKEN_RE) ?? []
  let out = ''
  for (let i = 0; i < tokens.length; i++) {
    let nextNonSpace = ''
    for (let j = i + 1; j < tokens.length; j++) {
      if (!/^\s+$/.test(tokens[j]!)) { nextNonSpace = tokens[j]!; break }
    }
    out += styleToken(tokens[i]!, language, theme, capability, nextNonSpace)
  }
  if (comment) out += paint(comment, { fg: theme.syntaxComment, capability, attrs: { dim: true, italic: true } })
  return out
}
