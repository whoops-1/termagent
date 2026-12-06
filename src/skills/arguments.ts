/**
 * Parse a slash-command argument tail using shell-style quoting without running
 * a shell or expanding variables. This mirrors the upstream skill-command
 * contract while keeping user input inert prompt data.
 */
export function parseSkillArguments(raw: string): string[] {
  if (!raw.trim()) return []
  const args: string[] = []
  let value = ''
  let quote: "'" | '"' | null = null
  let escaped = false
  let started = false

  for (let index = 0; index < raw.length; index++) {
    const char = raw[index]!
    if (escaped) {
      value += char
      escaped = false
      started = true
      continue
    }
    if (quote === "'") {
      if (char === "'") quote = null
      else value += char
      started = true
      continue
    }
    if (char === '\\') {
      escaped = true
      started = true
      continue
    }
    if (quote === '"') {
      if (char === '"') quote = null
      else value += char
      started = true
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      started = true
      continue
    }
    if (/\s/.test(char)) {
      if (started) args.push(value)
      value = ''
      started = false
      continue
    }
    value += char
    started = true
  }

  // Match the upstream graceful fallback for malformed quotes rather than
  // making a typo in quoting prevent direct invocation altogether.
  if (quote || escaped) return raw.split(/\s+/).filter(Boolean)
  if (started) args.push(value)
  return args
}

/**
 * Substitute skill/command arguments in one pass. Replacing from callbacks
 * means literal values such as "$&", "$1" or "$ARGUMENTS" are never parsed
 * again as JavaScript replacement syntax or as another placeholder.
 *
 * TermAgent keeps its established one-based $1/$2 shorthand and also accepts
 * zero-based $0 and $ARGUMENTS[0] forms.
 */
export function substituteSkillArguments(
  content: string,
  rawArguments: string,
  argumentNames: string[] = [],
  baseDir?: string,
): string {
  return substituteSkillArgumentValues(content, parseSkillArguments(rawArguments), rawArguments, argumentNames, baseDir)
}

/** Substitute already-parsed command arguments without losing token boundaries. */
export function substituteSkillArgumentValues(
  content: string,
  parsed: string[],
  rawArguments = parsed.join(' '),
  argumentNames: string[] = [],
  baseDir?: string,
): string {
  const named = new Map(argumentNames.map((name, index) => [name, parsed[index] ?? '']))
  return content.replace(
    /\$\{CLAUDE_SKILL_DIR\}|\$ARGUMENTS\[(\d+)\]|\$ARGUMENTS\b|\$(\d+)\b|\$([A-Za-z_][A-Za-z0-9_]*)/g,
    (match, indexed: string | undefined, positional: string | undefined, name: string | undefined) => {
      if (match === '${CLAUDE_SKILL_DIR}') return baseDir ?? match
      if (indexed !== undefined) return parsed[Number(indexed)] ?? ''
      if (match === '$ARGUMENTS') return rawArguments
      if (positional !== undefined) {
        const number = Number(positional)
        return parsed[number === 0 ? 0 : number - 1] ?? ''
      }
      if (name && named.has(name)) return named.get(name) ?? ''
      return match
    },
  )
}
