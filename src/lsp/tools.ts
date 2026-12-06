import path from 'node:path'
import { within } from '../util/fs.js'
import type { ToolContext, ToolDefinition } from '../tools/types.js'
import type { LspNavigationLocation, LspNavigationSymbol } from './documents.js'

const MAX_TOOL_RESULTS = 100
const MAX_TOOL_OUTPUT_BYTES = 48 * 1024

function scopedFile(context: ToolContext, value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('path is required')
  const target = path.resolve(context.cwd, value)
  if (!within(context.cwd, target)) throw new Error(`Path escapes project: ${value}`)
  if (context.scopePaths?.length && !context.scopePaths.some(scope => within(path.resolve(context.cwd, scope), target))) {
    throw new Error(`Path is outside the agent workspace scope: ${value}`)
  }
  return target
}

function point(value: unknown, name: string, fallback?: number): number {
  const number = value === undefined && fallback !== undefined ? fallback : Number(value)
  if (!Number.isSafeInteger(number) || number < 1) throw new Error(`${name} must be a 1-based positive integer`)
  return number
}

function rangeSummary(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ''
  const range = value as Record<string, any>
  const start = range.start
  const end = range.end
  if (!start || !end || !Number.isSafeInteger(start.line) || !Number.isSafeInteger(start.character)) return ''
  const startText = `${start.line + 1}:${start.character + 1}`
  if (!Number.isSafeInteger(end.line) || !Number.isSafeInteger(end.character)) return startText
  return `${startText}-${end.line + 1}:${end.character + 1}`
}

function displayPath(value: LspNavigationLocation | LspNavigationSymbol, cwd: string): string {
  if (!value.filePath) return value.uri
  return within(cwd, value.filePath) ? path.relative(cwd, value.filePath) || '.' : value.filePath
}

function formatLocations(items: LspNavigationLocation[], cwd: string): string[] {
  return items.slice(0, MAX_TOOL_RESULTS).map((item, index) => {
    const range = rangeSummary(item.range)
    const selection = rangeSummary(item.selectionRange)
    return `${index + 1}. ${displayPath(item, cwd)}${range ? `:${range}` : ''}${selection && selection !== range ? ` (selection ${selection})` : ''}${item.external ? ' [external dependency]' : ''} [server: ${item.serverId}]`
  })
}

function formatSymbols(items: LspNavigationSymbol[], cwd: string): string[] {
  return items.slice(0, MAX_TOOL_RESULTS).map((item, index) => {
    const range = rangeSummary(item.range)
    const indent = '  '.repeat(Math.min(8, item.depth))
    return `${index + 1}. ${indent}${item.name} (${item.kindName}${item.containerName ? ` · ${item.containerName}` : ''}) — ${displayPath(item, cwd)}${range ? `:${range}` : ''}${item.external ? ' [external dependency]' : ''} [server: ${item.serverId}]`
  })
}

function evidenceLocation(items: LspNavigationLocation[], context: ToolContext): Array<{ filePath: string; line?: number; serverId: string }> {
  return items.filter(item => item.filePath && !item.external && within(context.cwd, item.filePath))
    .filter(item => !context.scopePaths?.length || context.scopePaths.some(scope => within(path.resolve(context.cwd, scope), item.filePath!)))
    .slice(0, 64)
    .map(item => {
      const range = item.range && typeof item.range === 'object' ? item.range as Record<string, any> : undefined
      const start = range?.start && typeof range.start === 'object' ? range.start as Record<string, unknown> : undefined
      return {
        filePath: item.filePath!,
        ...(Number.isSafeInteger(start?.line) && Number(start!.line) >= 0 ? { line: Number(start!.line) + 1 } : {}),
        serverId: item.serverId,
      }
    })
}

function evidenceSymbols(items: LspNavigationSymbol[], context: ToolContext): Array<{ name: string; filePath: string; line?: number; kindName: string; serverId: string; containerName?: string }> {
  return items.filter(item => item.filePath && !item.external && within(context.cwd, item.filePath))
    .filter(item => !context.scopePaths?.length || context.scopePaths.some(scope => within(path.resolve(context.cwd, scope), item.filePath!)))
    .slice(0, 128)
    .map(item => {
      const range = item.range && typeof item.range === 'object' ? item.range as Record<string, any> : undefined
      const start = range?.start && typeof range.start === 'object' ? range.start as Record<string, unknown> : undefined
      return {
        name: item.name.slice(0, 256),
        filePath: item.filePath!,
        ...(Number.isSafeInteger(start?.line) && Number(start!.line) >= 0 ? { line: Number(start!.line) + 1 } : {}),
        kindName: item.kindName.slice(0, 64),
        serverId: item.serverId,
        ...(item.containerName ? { containerName: item.containerName.slice(0, 256) } : {}),
      }
    })
}

function boundedResult(title: string, lines: string[], metadata: Record<string, unknown>) {
  const output = lines.length ? lines.join('\n') : 'No matching symbols were returned by the language server.'
  const truncated = Buffer.byteLength(output, 'utf8') > MAX_TOOL_OUTPUT_BYTES
  let bounded = output
  if (truncated) {
    let bytes = 0
    const kept: string[] = []
    for (const line of lines) {
      const size = Buffer.byteLength(line + '\n', 'utf8')
      if (bytes + size > MAX_TOOL_OUTPUT_BYTES - 128) break
      kept.push(line)
      bytes += size
    }
    bounded = `${kept.join('\n')}\n[Output truncated; narrow the symbol query or inspect a specific file.]`
  }
  return { title, output: bounded, metadata: { lspNavigation: { ...metadata, returned: lines.length, truncated } } }
}

function requireCoordinator(context: ToolContext) {
  if (!context.lspDocuments) throw new Error('LSP navigation is unavailable for this run; no trusted language-server coordinator was supplied')
  return context.lspDocuments
}

function locationTool(name: 'lsp_definition' | 'lsp_references'): ToolDefinition {
  const references = name === 'lsp_references'
  return {
    name,
    risk: 'read',
    readOnly: true,
    concurrency: 'safe',
    parallelSafe: true,
    description: references
      ? 'Find references to the symbol at a 1-based path/line/character position using the trusted language server. The optional includeDeclaration defaults to true.'
      : 'Find the definition of the symbol at a 1-based path/line/character position using the trusted language server.',
    schema: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 4_096 },
        line: { type: 'integer', minimum: 1 },
        character: { type: 'integer', minimum: 1, default: 1, description: '1-based UTF-16 character position; defaults to the first character.' },
        ...(references ? { includeDeclaration: { type: 'boolean', default: true } } : {}),
      },
      required: ['path', 'line'],
      additionalProperties: false,
    },
    isAvailable: availability => availability?.lspAvailable === true,
    async preflight(args, context) {
      requireCoordinator(context)
      scopedFile(context, args.path)
      point(args.line, 'line')
      point(args.character, 'character', 1)
    },
    async execute(args, context) {
      const coordinator = requireCoordinator(context)
      const filePath = scopedFile(context, args.path)
      const position = { line: point(args.line, 'line'), character: point(args.character, 'character', 1) }
      const locations = references
        ? await coordinator.references(filePath, position, args.includeDeclaration !== false, context.abort)
        : await coordinator.definition(filePath, position, context.abort)
      const lines = formatLocations(locations, context.cwd)
      const recentNavigation = coordinator.retrievalEvidence(context.scopePaths).navigation.at(-1)
      return boundedResult(references ? 'Symbol references' : 'Symbol definition', lines, {
        operation: references ? 'references' : 'definition', path: filePath, position,
        serverIds: [...new Set(locations.map(item => item.serverId))],
        ...(recentNavigation?.sourceFilePath === filePath && recentNavigation.operation === (references ? 'references' : 'definition') && recentNavigation.symbolName
          ? { symbolName: recentNavigation.symbolName }
          : {}),
        locations: evidenceLocation(locations, context),
        resultCount: locations.length,
      })
    },
  }
}

export function createLspNavigationTools(): ToolDefinition[] {
  const documentSymbols: ToolDefinition = {
    name: 'lsp_document_symbols',
    risk: 'read',
    readOnly: true,
    concurrency: 'safe',
    parallelSafe: true,
    description: 'List the classes, functions, methods, variables and nested symbols declared in one file using its trusted language server.',
    schema: {
      type: 'object',
      properties: { path: { type: 'string', minLength: 1, maxLength: 4_096 } },
      required: ['path'],
      additionalProperties: false,
    },
    isAvailable: availability => availability?.lspAvailable === true,
    async preflight(args, context) { requireCoordinator(context); scopedFile(context, args.path) },
    async execute(args, context) {
      const filePath = scopedFile(context, args.path)
      const symbols = await requireCoordinator(context).documentSymbols(filePath, context.abort)
      return boundedResult('Document symbols', formatSymbols(symbols, context.cwd), {
        operation: 'documentSymbols', path: filePath, serverIds: [...new Set(symbols.map(item => item.serverId))],
        symbols: evidenceSymbols(symbols, context), resultCount: symbols.length,
      })
    },
  }

  const workspaceSymbols: ToolDefinition = {
    name: 'lsp_workspace_symbols',
    risk: 'read',
    readOnly: true,
    concurrency: 'safe',
    parallelSafe: true,
    description: 'Search symbols across the registered trusted language servers in the current workspace. Results are capped; narrow the query when necessary.',
    schema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 500 },
        limit: { type: 'integer', minimum: 1, maximum: MAX_TOOL_RESULTS, default: 50 },
      },
      required: ['query'],
      additionalProperties: false,
    },
    isAvailable: availability => availability?.lspAvailable === true,
    async preflight(args, context) {
      requireCoordinator(context)
      if (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 500) throw new Error('query must contain 1 to 500 characters')
    },
    async execute(args, context) {
      const symbols = await requireCoordinator(context).workspaceSymbols(args.query, Math.min(MAX_TOOL_RESULTS, Number(args.limit) || 50), context.abort)
      const visible = context.scopePaths?.length
        ? symbols.filter(item => item.filePath && context.scopePaths!.some(scope => within(path.resolve(context.cwd, scope), item.filePath!)))
        : symbols
      return boundedResult('Workspace symbols', formatSymbols(visible, context.cwd), {
        operation: 'workspaceSymbols', query: args.query, serverIds: [...new Set(visible.map(item => item.serverId))],
        symbols: evidenceSymbols(visible, context), resultCount: visible.length,
      })
    },
  }

  return [locationTool('lsp_definition'), locationTool('lsp_references'), documentSymbols, workspaceSymbols]
}
