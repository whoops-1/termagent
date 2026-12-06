import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { within } from '../util/fs.js'
import { substituteSkillArgumentValues } from '../skills/arguments.js'

export type CommandTemplateShellRunner = (command: string) => Promise<string>

type ShellQuoteContext = "'" | '"' | null

const SHELL_ARGUMENT_RE = /\$\{CLAUDE_SKILL_DIR\}|\$ARGUMENTS\[(\d+)\]|\$ARGUMENTS\b|\$(\d+)\b/g
const SHELL_MACRO_RE = /!`([^`]+)`/g
const FILE_REFERENCE_RE = /(^|[\s=(])@((?:[^\s`]+))/g
const SENSITIVE_FILE_SEGMENT_RE = /^(?:\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.config|\.npmrc|\.pypirc|\.netrc|id_rsa[^/]*|id_ed25519[^/]*|credentials?(?:\.[^/]*)?|secrets?(?:\.[^/]*)?|service-account[^/]*\.json)$/i
const SENSITIVE_FILE_EXTENSION_RE = /\.(?:pem|key|p12|pfx|keystore)$/i
const ENV_SAMPLE_NAMES = new Set(['.env.example', '.env.sample', '.env.template', '.env.dist'])

function isSafeRelativeFileReference(reference: string): boolean {
  if (!reference || reference.includes('\\') || reference.includes('\u0000') || reference.includes('?') || reference.includes('#')) return false
  if (path.posix.isAbsolute(reference) || path.win32.isAbsolute(reference)) return false
  if (/^[a-z][a-z0-9+.-]*:/i.test(reference)) return false
  return reference.split('/').every(segment => {
    try {
      const decoded = decodeURIComponent(segment)
      return decoded.length > 0 && decoded !== '.' && decoded !== '..' && !decoded.includes('/') && !decoded.includes('\\') && !decoded.includes('\u0000')
    } catch {
      return false
    }
  })
}

export async function interpolateCommandTemplate(
  template: string,
  args: string[],
  cwd: string,
  maxBytes = 12000,
  baseDir?: string,
  runShellCommand?: CommandTemplateShellRunner,
) {
  const outputLimit = Number.isFinite(maxBytes) ? Math.max(1, Math.floor(maxBytes)) : 12000
  const slots: string[] = []
  const slotPrefix = `\u0000TERMAGENT_TEMPLATE_${crypto.randomBytes(12).toString('hex')}_`
  const park = (value: string) => `${slotPrefix}${slots.push(value) - 1}\u0000`
  let out = template

  // Only template-authored shell blocks are executable. Opaque slots prevent
  // shell output, file contents, and user arguments from being scanned again.
  const hasShellMacros = [...template.matchAll(new RegExp(SHELL_MACRO_RE.source, SHELL_MACRO_RE.flags))].length > 0
  if (hasShellMacros) {
    if (!runShellCommand) {
      throw new Error('Embedded shell interpolation requires an authorized shell runner')
    }
    out = await replaceAsync(out, new RegExp(SHELL_MACRO_RE.source, SHELL_MACRO_RE.flags), async (command) => {
      const renderedCommand = substituteShellArguments(command, args, baseDir)
      return park(truncate(await runShellCommand(renderedCommand), outputLimit))
    })
  }

  // @file references are also limited to template-authored text. In
  // particular, an argument such as "@.env" remains data and cannot trigger
  // a hidden filesystem read when it is substituted below.
  const root = await fs.realpath(cwd).catch(() => null)
  out = await replaceAsync(out, new RegExp(FILE_REFERENCE_RE.source, FILE_REFERENCE_RE.flags), async (prefix, ref) => {
    if (!root || ref.includes('$') || !isSafeRelativeFileReference(ref) || isSensitiveFileReference(ref)) return prefix + `@${ref}`
    const target = path.resolve(root, ref)
    if (!within(root, target)) return prefix + `@${ref}`

    // Lexical containment is insufficient when a workspace symlink points
    // outside the project. Resolve the final target before reading it.
    const realTarget = await fs.realpath(target).catch(() => null)
    if (!realTarget || !within(root, realTarget)) return prefix + `@${ref}`
    if (isSensitiveFileReference(path.relative(root, realTarget))) return prefix + `@${ref}`

    const stats = await fs.stat(realTarget).catch(() => null)
    if (!stats?.isFile()) return prefix + `@${ref}`
    const content = await readBoundedUtf8File(realTarget, outputLimit)
    return prefix + park(`FILE ${ref}:\n\`\`\`\n${content}\n\`\`\``)
  })

  // Substitute normal prompt arguments once, after template macros have been
  // isolated. Replacement values are never reinterpreted as shell or file
  // macros. Parked command/file output is restored only after substitution.
  out = substituteSkillArgumentValues(out, args, args.join(' '), [], baseDir)
  const escapedPrefix = slotPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  out = out.replace(new RegExp(`${escapedPrefix}(\\d+)\\u0000`, 'g'), (_match, index: string) => slots[Number(index)] ?? '')

  if (baseDir) {
    let resources: string[] = []
    try {
      resources = (await fs.readdir(baseDir, { withFileTypes: true }))
        .filter((entry: { name: string; isDirectory(): boolean }) => entry.name !== 'SKILL.md')
        .map((entry: { name: string; isDirectory(): boolean }) => `${entry.isDirectory() ? 'dir' : 'file'}: ${entry.name}`)
        .sort()
        .slice(0, 24)
    } catch {}
    const resourceText = resources.length
      ? `\nSkill resources (relative to base directory):\n${resources.map(item => `- ${item}`).join('\n')}`
      : ''
    out = `Base directory for this skill: ${baseDir}${resourceText}\n\n${out}`
  }

  return out
}

function substituteShellArguments(command: string, parsed: string[], baseDir?: string): string {
  return command.replace(SHELL_ARGUMENT_RE, (match, indexed: string | undefined, positional: string | undefined, offset: number) => {
    const quote = shellQuoteContext(command, offset)
    if (match === '${CLAUDE_SKILL_DIR}') return baseDir ? quoteShellValue(baseDir, quote) : match
    if (indexed !== undefined) return quoteShellValue(parsed[Number(indexed)] ?? '', quote)
    if (match === '$ARGUMENTS') {
      return quote === null
        ? parsed.map(value => quoteShellValue(value, null)).join(' ')
        : quoteShellValue(parsed.join(' '), quote)
    }
    if (positional !== undefined) {
      const index = Number(positional) === 0 ? 0 : Number(positional) - 1
      return quoteShellValue(parsed[index] ?? '', quote)
    }
    return match
  })
}

function shellQuoteContext(command: string, end: number): ShellQuoteContext {
  let quote: ShellQuoteContext = null
  let escaped = false
  for (let index = 0; index < end; index++) {
    const char = command[index]
    if (escaped) {
      escaped = false
      continue
    }
    if (char === '\\' && quote !== "'") {
      escaped = true
      continue
    }
    if (quote === "'") {
      if (char === "'") quote = null
      continue
    }
    if (quote === '"') {
      if (char === '"') quote = null
      continue
    }
    if (char === "'") quote = "'"
    else if (char === '"') quote = '"'
  }
  return quote
}

function quoteShellValue(value: string, context: ShellQuoteContext): string {
  if (context === "'") return value.replace(/'/g, "'\\''")
  if (context === '"') return value.replace(/[\\"$`]/g, '\\$&')
  return `'${value.replace(/'/g, "'\\''")}'`
}

function isSensitiveFileReference(reference: string): boolean {
  const normalized = reference.replace(/\\/g, '/').replace(/^\.\//, '')
  const segments = normalized.split('/').filter(Boolean)
  if (!segments.length) return true
  const basename = segments[segments.length - 1]!
  if ((/^\.env(?:\..*)?$/i.test(basename) || /^\.envrc$/i.test(basename)) && !ENV_SAMPLE_NAMES.has(basename.toLowerCase())) return true
  if (segments.some(segment => SENSITIVE_FILE_SEGMENT_RE.test(segment))) return true
  return SENSITIVE_FILE_EXTENSION_RE.test(basename)
}

async function replaceAsync(str: string, re: RegExp, fn: (...args: string[]) => Promise<string>) {
  const matcher = new RegExp(re.source, re.flags)
  const matches = [...str.matchAll(matcher)]
  if (!matches.length) return str
  const parts: string[] = []
  let cursor = 0
  for (const match of matches) {
    const start = match.index ?? 0
    parts.push(str.slice(cursor, start), await fn(...match.slice(1)))
    cursor = start + match[0].length
  }
  parts.push(str.slice(cursor))
  return parts.join('')
}

async function readBoundedUtf8File(filePath: string, maxBytes: number): Promise<string> {
  const handle = await fs.open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(maxBytes + 1)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return truncate(buffer.subarray(0, bytesRead).toString('utf8'), maxBytes)
  } finally {
    await handle.close()
  }
}

function truncate(value: string, maxBytes: number) {
  const buffer = Buffer.from(value, 'utf8')
  if (buffer.byteLength <= maxBytes) return value
  let end = maxBytes
  while (end > 0 && end < buffer.byteLength && (buffer[end]! & 0xc0) === 0x80) end--
  return `${buffer.subarray(0, end).toString('utf8')}\n[truncated at ${maxBytes} bytes]`
}
