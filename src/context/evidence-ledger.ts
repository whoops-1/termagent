import crypto from 'node:crypto'
import { canonicalJson } from '../util/canonical.js'
import type { ExplorationStateSnapshot } from './exploration.js'
import type { ToolCallLifecycleRecord } from '../agent/tool-call-lifecycle.js'
import type { TaskRecord } from '../tasks/manager.js'
import type { ContextMutationEvidence } from './state.js'
import type { LspDiagnosticStatus } from './lsp-diagnostics.js'

export const EVIDENCE_LEDGER_VERSION = 1 as const

export interface EvidenceLedgerVerification {
  tool: string
  status: string
  ok: boolean
  exitCode?: number
  signal?: string
  termination?: string
  commandFingerprint?: string
  taskId?: string
  outputPath?: string
  outputBytes?: number
  outputTruncated?: boolean
  source: 'tool' | 'automatic'
}

export interface EvidenceLedgerLspDiagnostic {
  serverId: string
  filePath: string
  status: LspDiagnosticStatus
  diagnosticCount: number
  errorCount: number
  warningCount: number
  reason?: string
  diagnostics?: Array<{ message: string; severity?: number; line?: number; source?: string; code?: string | number }>
}

export interface EvidenceLedgerLspSymbol {
  serverId: string
  name: string
  filePath: string
  line?: number
  kindName: string
  containerName?: string
}

export interface EvidenceLedgerLspNavigation {
  operation: 'definition' | 'references' | 'documentSymbols' | 'workspaceSymbols'
  sourceFilePath?: string
  symbolName?: string
  targetFilePaths: string[]
  resultCount: number
  serverIds: string[]
}

export interface EvidenceLedgerTask {
  id: string
  kind?: string
  status?: string
  termination?: string
  exitCode?: number
  outputTruncated?: boolean
  outputPath?: string
  outputBytes?: number
}

export interface EvidenceLedgerSnapshot {
  version: typeof EVIDENCE_LEDGER_VERSION
  progressRevision: number
  fingerprint: string
  files: ExplorationStateSnapshot['files']
  searches: ExplorationStateSnapshot['searches']
  symbols: ExplorationStateSnapshot['symbols']
  verifications: EvidenceLedgerVerification[]
  lspDiagnostics: EvidenceLedgerLspDiagnostic[]
  lspSymbols: EvidenceLedgerLspSymbol[]
  lspNavigation: EvidenceLedgerLspNavigation[]
  mutations: ContextMutationEvidence[]
  tasks: EvidenceLedgerTask[]
  workflow?: unknown
}

function stableFingerprint(input: Omit<EvidenceLedgerSnapshot, 'fingerprint'>): string {
  const semantic = {
    files: input.files,
    searches: input.searches.map(item => ({
      kind: item.kind,
      signature: item.signature,
      query: item.query,
      path: item.path,
      include: item.include,
      discoveredFiles: item.discoveredFiles,
      symbols: item.symbols,
      resultKeys: item.resultKeys,
    })),
    symbols: input.symbols,
    verifications: input.verifications.map(item => ({
      tool: item.tool,
      status: item.status,
      ok: item.ok,
      exitCode: item.exitCode,
      signal: item.signal,
      termination: item.termination,
      commandFingerprint: item.commandFingerprint,
    })),
    lspDiagnostics: input.lspDiagnostics.map(item => ({
      serverId: item.serverId,
      filePath: item.filePath,
      status: item.status,
      diagnosticCount: item.diagnosticCount,
      errorCount: item.errorCount,
      warningCount: item.warningCount,
      diagnostics: item.diagnostics ?? [],
    })),
    lspSymbols: input.lspSymbols,
    lspNavigation: input.lspNavigation,
    mutations: input.mutations.map(item => ({
      path: item.path,
      operation: item.operation,
      beforeHash: item.beforeHash ?? null,
      afterHash: item.afterHash,
      additions: item.additions,
      deletions: item.deletions,
    })),
    tasks: input.tasks.map(item => ({
      kind: item.kind,
      status: item.status,
      termination: item.termination,
      exitCode: item.exitCode,
    })),
    workflow: input.workflow,
  }
  return crypto.createHash('sha256').update(canonicalJson(semantic)).digest('hex')
}

function verificationFromLifecycle(records: readonly ToolCallLifecycleRecord[]): EvidenceLedgerVerification[] {
  const out: EvidenceLedgerVerification[] = []
  for (const record of records) {
    const metadata = record.metadata
    if (!metadata || typeof metadata !== 'object') continue
    const metadataRecord = metadata as Record<string, unknown>
    const verification = (metadataRecord as any).verification
    if (!verification || typeof verification !== 'object') continue
    const status = typeof verification.status === 'string' ? verification.status : record.outcome === 'success' ? 'passed' : 'failed'
    const task = metadataRecord.task && typeof metadataRecord.task === 'object' ? metadataRecord.task as Record<string, unknown> : undefined
    out.push({
      tool: record.name,
      status,
      ok: verification.ok === true || (status === 'passed' && record.outcome === 'success'),
      ...(Number.isSafeInteger(Number(verification.exitCode)) ? { exitCode: Number(verification.exitCode) } : {}),
      ...(typeof verification.signal === 'string' ? { signal: verification.signal } : {}),
      ...(typeof verification.termination === 'string' ? { termination: verification.termination } : {}),
      ...(typeof verification.commandFingerprint === 'string' ? { commandFingerprint: verification.commandFingerprint } : {}),
      ...(typeof task?.taskId === 'string' ? { taskId: task.taskId } : {}),
      ...(typeof task?.outputPath === 'string' ? { outputPath: task.outputPath } : {}),
      ...(Number.isFinite(Number(task?.outputBytes)) ? { outputBytes: Number(task!.outputBytes) } : {}),
      ...(task?.outputTruncated !== undefined ? { outputTruncated: Boolean(task.outputTruncated) } : {}),
      source: 'tool',
    })
  }
  return out.slice(-32)
}
function lspDiagnosticsFromLifecycle(records: readonly ToolCallLifecycleRecord[]): EvidenceLedgerLspDiagnostic[] {
  const out: EvidenceLedgerLspDiagnostic[] = []
  for (const record of records) {
    const metadata = record.metadata
    if (!metadata || typeof metadata !== 'object') continue
    const value = (metadata as Record<string, unknown>).lspDiagnostics
    const items = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : []
    for (const candidate of items) {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue
      const item = candidate as Record<string, unknown>
      if (typeof item.serverId !== 'string' || typeof item.filePath !== 'string') continue
      const status = typeof item.status === 'string' ? item.status as LspDiagnosticStatus : 'unknown'
      if (!['unknown', 'running', 'provisional', 'clean', 'failed', 'timed_out', 'cancelled'].includes(status)) continue
      const diagnostics = Array.isArray(item.diagnostics) ? item.diagnostics.slice(0, 8).flatMap(candidate => {
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return []
        const detail = candidate as Record<string, unknown>
        if (typeof detail.message !== 'string') return []
        return [{
          message: detail.message.slice(0, 400),
          ...(Number.isSafeInteger(detail.severity) && Number(detail.severity) >= 1 && Number(detail.severity) <= 4 ? { severity: Number(detail.severity) } : {}),
          ...(Number.isSafeInteger(detail.line) && Number(detail.line) >= 1 ? { line: Number(detail.line) } : {}),
          ...(typeof detail.source === 'string' ? { source: detail.source.slice(0, 96) } : {}),
          ...(typeof detail.code === 'string' || Number.isSafeInteger(detail.code) ? { code: detail.code as string | number } : {}),
        }]
      }) : []
      out.push({
        serverId: item.serverId.slice(0, 128),
        filePath: item.filePath.slice(0, 4_096),
        status,
        diagnosticCount: Math.max(0, Number(item.diagnosticCount) || 0),
        errorCount: Math.max(0, Number(item.errorCount) || 0),
        warningCount: Math.max(0, Number(item.warningCount) || 0),
        ...(diagnostics.length ? { diagnostics } : {}),
        ...(typeof item.reason === 'string' && item.reason ? { reason: item.reason.slice(0, 512) } : {}),
      })
    }
  }
  return out.slice(-64)
}

function lspNavigationFromLifecycle(records: readonly ToolCallLifecycleRecord[]): { symbols: EvidenceLedgerLspSymbol[]; navigation: EvidenceLedgerLspNavigation[] } {
  const symbols: EvidenceLedgerLspSymbol[] = []
  const navigation: EvidenceLedgerLspNavigation[] = []
  for (const record of records) {
    if (!record.metadata || typeof record.metadata !== 'object') continue
    const metadata = record.metadata as Record<string, unknown>
    const raw = metadata.lspNavigation
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const item = raw as Record<string, unknown>
    const operation = item.operation
    if (!['definition', 'references', 'documentSymbols', 'workspaceSymbols'].includes(String(operation))) continue
    const serverIds = Array.isArray(item.serverIds)
      ? [...new Set(item.serverIds.filter((value): value is string => typeof value === 'string' && value.trim().length > 0).map(value => value.slice(0, 128)))].slice(0, 16)
      : []
    const targetFilePaths = Array.isArray(item.locations)
      ? [...new Set(item.locations.flatMap(value => value && typeof value === 'object' && !Array.isArray(value) && typeof (value as Record<string, unknown>).filePath === 'string' ? [(value as Record<string, unknown>).filePath as string] : []))].slice(0, 64).map(value => value.slice(0, 4_096))
      : Array.isArray(item.symbols)
        ? [...new Set(item.symbols.flatMap(value => value && typeof value === 'object' && !Array.isArray(value) && typeof (value as Record<string, unknown>).filePath === 'string' ? [(value as Record<string, unknown>).filePath as string] : []))].slice(0, 64).map(value => value.slice(0, 4_096))
        : []
    navigation.push({
      operation: operation as EvidenceLedgerLspNavigation['operation'],
      ...(typeof item.path === 'string' ? { sourceFilePath: item.path.slice(0, 4_096) } : {}),
      ...(typeof item.symbolName === 'string' ? { symbolName: item.symbolName.slice(0, 256) } : {}),
      targetFilePaths,
      resultCount: Math.max(0, Number(item.resultCount) || targetFilePaths.length),
      serverIds,
    })
    if (Array.isArray(item.symbols)) {
      for (const candidate of item.symbols.slice(0, 128)) {
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue
        const symbol = candidate as Record<string, unknown>
        if (typeof symbol.name !== 'string' || typeof symbol.filePath !== 'string') continue
        symbols.push({
          name: symbol.name.slice(0, 256),
          filePath: symbol.filePath.slice(0, 4_096),
          serverId: typeof symbol.serverId === 'string' ? symbol.serverId.slice(0, 128) : serverIds[0] ?? 'unknown',
          kindName: typeof symbol.kindName === 'string' ? symbol.kindName.slice(0, 64) : 'Unknown',
          ...(Number.isSafeInteger(symbol.line) && Number(symbol.line) >= 1 ? { line: Number(symbol.line) } : {}),
          ...(typeof symbol.containerName === 'string' ? { containerName: symbol.containerName.slice(0, 256) } : {}),
        })
      }
    }
  }
  const symbolMap = new Map<string, EvidenceLedgerLspSymbol>()
  for (const symbol of symbols) symbolMap.set(`${symbol.serverId}\0${symbol.filePath}\0${symbol.name}\0${symbol.line ?? 0}`, symbol)
  return { symbols: [...symbolMap.values()].slice(-512), navigation: navigation.slice(-64) }
}

export function buildEvidenceLedger(input: {
  exploration: ExplorationStateSnapshot
  lifecycle?: readonly ToolCallLifecycleRecord[]
  mutations?: readonly ContextMutationEvidence[]
  tasks?: readonly TaskRecord[]
  automaticVerifications?: readonly EvidenceLedgerVerification[]
  lspDiagnostics?: readonly EvidenceLedgerLspDiagnostic[]
  workflow?: unknown
}): EvidenceLedgerSnapshot {
  const verifications = [
    ...verificationFromLifecycle(input.lifecycle ?? []),
    ...(input.automaticVerifications ?? []),
  ].slice(-32)
  const lspDiagnostics = [
    ...lspDiagnosticsFromLifecycle(input.lifecycle ?? []),
    ...(input.lspDiagnostics ?? []),
  ].slice(-64)
  const lspNavigation = lspNavigationFromLifecycle(input.lifecycle ?? [])
  const tasks = (input.tasks ?? []).map(task => ({
    id: String(task.id),
    ...(task.kind ? { kind: task.kind } : {}),
    ...(task.status ? { status: task.status } : {}),
    ...(task.termination ? { termination: task.termination } : {}),
    ...(Number.isSafeInteger(Number(task.exitCode)) ? { exitCode: Number(task.exitCode) } : {}),
    ...(task.outputTruncated !== undefined ? { outputTruncated: Boolean(task.outputTruncated) } : {}),
    ...(typeof task.outputPath === 'string' ? { outputPath: task.outputPath } : {}),
    ...(Number.isFinite(Number(task.outputBytes)) ? { outputBytes: Number(task.outputBytes) } : {}),
  })).slice(-64)
  const draft: Omit<EvidenceLedgerSnapshot, 'fingerprint'> = {
    version: EVIDENCE_LEDGER_VERSION,
    progressRevision: input.exploration.progressRevision,
    files: input.exploration.files.slice(-256),
    searches: input.exploration.searches.slice(-96),
    symbols: input.exploration.symbols.slice(-512),
    verifications,
    lspDiagnostics,
    lspSymbols: lspNavigation.symbols,
    lspNavigation: lspNavigation.navigation,
    mutations: [...(input.mutations ?? [])].slice(-32),
    tasks,
    workflow: input.workflow,
  }
  return { ...draft, fingerprint: stableFingerprint(draft) }
}
