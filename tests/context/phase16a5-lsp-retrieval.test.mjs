import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const { buildRepositoryMap, invalidateRepositoryCache } = await import('../../dist/context/repository.js')
const { retrieveContext } = await import('../../dist/context/retrieval.js')
const { ExplorationState } = await import('../../dist/context/exploration.js')
const { buildEvidenceLedger } = await import('../../dist/context/evidence-ledger.js')
const { renderMachineState } = await import('../../dist/context/state.js')

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'termagent-16a5-retrieval-'))
  await mkdir(path.join(root, 'src'), { recursive: true })
  await writeFile(path.join(root, 'src', 'semantic.ts'), [
    'export class LocalName {',
    '  method() { return 1 }',
    '}',
    'export function unrelated() { return 2 }',
  ].join('\n'))
  await writeFile(path.join(root, 'src', 'plain.ts'), 'export const status = "ok"\n')
  await invalidateRepositoryCache(root)
  return root
}

test('16A.5: observed LSP symbols add semantic candidates and recenter excerpts without lexical matches', async () => {
  const root = await fixture()
  try {
    const map = await buildRepositoryMap(root)
    const retrieved = await retrieveContext(map, 'SemanticOnlyNeedle', {
      maxFiles: 1,
      maxBytes: 2_400,
      maxTokens: 600,
      lspEvidence: {
        symbols: [{ serverId: 'typescript', name: 'SemanticOnlyNeedle', kindName: 'Function', filePath: path.join(root, 'src', 'semantic.ts'), line: 3, depth: 0 }],
        diagnostics: [],
        navigation: [],
      },
    })
    assert.match(retrieved, /src\/semantic\.ts/)
    assert.match(retrieved, /LSP symbol match/)
    assert.match(retrieved, /3:/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16A.5: matching recent LSP navigation promotes the observed target file', async () => {
  const root = await fixture()
  try {
    const map = await buildRepositoryMap(root)
    const retrieved = await retrieveContext(map, 'NavigationOnlyName', {
      maxFiles: 1,
      maxBytes: 2_400,
      maxTokens: 600,
      lspEvidence: {
        symbols: [],
        diagnostics: [],
        navigation: [{
          operation: 'definition',
          sourceFilePath: path.join(root, 'src', 'plain.ts'),
          symbolName: 'NavigationOnlyName',
          targetFilePaths: [path.join(root, 'src', 'semantic.ts')],
          resultCount: 1,
        }],
      },
    })
    assert.match(retrieved, /src\/semantic\.ts/)
    assert.doesNotMatch(retrieved, /src\/plain\.ts/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16A.5: canonical LSP evidence matches repository roots opened through a symlink', async () => {
  const root = await fixture()
  const alias = `${root}-alias`
  try {
    await (await import('node:fs/promises')).symlink(root, alias, 'dir')
    const map = await buildRepositoryMap(alias)
    const retrieved = await retrieveContext(map, 'CanonicalSemanticName', {
      maxFiles: 1,
      maxBytes: 2_400,
      maxTokens: 600,
      lspEvidence: {
        symbols: [{ serverId: 'typescript', name: 'CanonicalSemanticName', kindName: 'Function', filePath: path.join(root, 'src', 'semantic.ts'), line: 2, depth: 0 }],
        diagnostics: [],
        navigation: [],
      },
    })
    assert.match(retrieved, /src\/semantic\.ts/)
    assert.match(retrieved, /LSP symbol match/)
  } finally {
    await rm(alias, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
  }
})

test('16A.5: cached LSP diagnostics are attached only to matching retrieved files and labeled advisory', async () => {
  const root = await fixture()
  try {
    const map = await buildRepositoryMap(root)
    const retrieved = await retrieveContext(map, 'status', {
      maxFiles: 1,
      maxBytes: 2_400,
      maxTokens: 600,
      lspEvidence: {
        symbols: [],
        navigation: [],
        diagnostics: [{
          serverId: 'typescript',
          filePath: path.join(root, 'src', 'plain.ts'),
          status: 'failed',
          errorCount: 1,
          warningCount: 0,
          diagnostics: [{ message: 'Type is not assignable', severity: 1, line: 1 }],
        }],
      },
    })
    assert.match(retrieved, /plain\.ts/)
    assert.match(retrieved, /Cached LSP diagnostics/)
    assert.match(retrieved, /Type is not assignable/)
    assert.match(retrieved, /may be stale/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16A.5: retrieval rejects LSP diagnostics that point outside the repository root', async () => {
  const root = await fixture()
  const outside = await mkdtemp(path.join(tmpdir(), 'termagent-16a5-outside-'))
  try {
    const map = await buildRepositoryMap(root)
    const retrieved = await retrieveContext(map, 'status', {
      maxFiles: 1,
      maxBytes: 2_400,
      maxTokens: 600,
      lspEvidence: {
        symbols: [],
        navigation: [],
        diagnostics: [{
          serverId: 'untrusted',
          filePath: path.join(outside, 'plain.ts'),
          status: 'failed',
          errorCount: 1,
          warningCount: 0,
          diagnostics: [{ message: 'must not enter repository context', severity: 1, line: 1 }],
        }],
      },
    })
    assert.match(retrieved, /src\/plain\.ts/)
    assert.doesNotMatch(retrieved, /must not enter repository context/)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('16A.5: lifecycle navigation, symbol, and diagnostic detail enter the existing evidence ledger', () => {
  const exploration = new ExplorationState('/repo').snapshot()
  const ledger = buildEvidenceLedger({
    exploration,
    lifecycle: [{
      callId: 'lsp-call-1',
      turnId: 'turn-1',
      sessionId: 'session-1',
      name: 'lsp_document_symbols',
      state: 'completed',
      outcome: 'success',
      argumentsRaw: '{}',
      metadata: {
        lspNavigation: {
          operation: 'documentSymbols',
          path: '/repo/src/a.ts',
          serverIds: ['typescript'],
          resultCount: 1,
          symbols: [{ name: 'SemanticOnlyNeedle', filePath: '/repo/src/a.ts', line: 12, kindName: 'Function', serverId: 'typescript' }],
        },
        lspDiagnostics: [{
          serverId: 'typescript', filePath: '/repo/src/a.ts', status: 'failed', diagnosticCount: 1,
          errorCount: 1, warningCount: 0, diagnostics: [{ message: 'Broken type', severity: 1, line: 12 }],
        }],
      },
    }, {
      callId: 'lsp-call-2',
      turnId: 'turn-1',
      sessionId: 'session-1',
      name: 'lsp_definition',
      state: 'completed',
      outcome: 'success',
      argumentsRaw: '{}',
      metadata: {
        lspNavigation: {
          operation: 'definition',
          path: '/repo/src/use.ts',
          symbolName: 'SemanticOnlyNeedle',
          serverIds: ['typescript'],
          resultCount: 1,
          locations: [{ filePath: '/repo/src/a.ts', line: 12, serverId: 'typescript' }],
        },
      },
    }],
  })
  assert.equal(ledger.lspSymbols.length, 1)
  assert.equal(ledger.lspSymbols[0].name, 'SemanticOnlyNeedle')
  assert.equal(ledger.lspNavigation.length, 2)
  assert.equal(ledger.lspNavigation[1].symbolName, 'SemanticOnlyNeedle')
  assert.deepEqual(ledger.lspNavigation[1].targetFilePaths, ['/repo/src/a.ts'])
  assert.equal(ledger.lspDiagnostics[0].diagnostics[0].message, 'Broken type')
  assert.match(ledger.fingerprint, /^[a-f0-9]{64}$/)
})

test('16A.5: machine context distinguishes semantic symbol evidence from actual file inspection', () => {
  const exploration = new ExplorationState('/repo').snapshot()
  const ledger = buildEvidenceLedger({
    exploration,
    lifecycle: [{
      callId: 'call', turnId: 'turn', sessionId: 's', name: 'lsp_workspace_symbols', state: 'completed', outcome: 'success', argumentsRaw: '{}',
      metadata: {
        lspNavigation: { operation: 'workspaceSymbols', serverIds: ['gopls'], resultCount: 1, symbols: [{ name: 'Handler', filePath: '/repo/handler.go', kindName: 'Function', line: 5, serverId: 'gopls' }] },
        lspDiagnostics: [{ serverId: 'gopls', filePath: '/repo/handler.go', status: 'failed', diagnosticCount: 1, errorCount: 1, warningCount: 0, diagnostics: [{ message: 'invalid handler type', severity: 1, line: 5 }] }],
      },
    }],
  })
  const state = {
    version: 1, sessionId: 's', epoch: 1, checkpointId: 'cp', sourceEventCount: 1, projectionHash: 'hash', summaryRevision: 0,
    readCoverage: [], toolOutputReferences: [], activeTaskIds: [], todo: [], mutations: [], createdAt: 1, evidenceLedger: ledger,
  }
  const serialized = JSON.stringify(state)
  const restored = JSON.parse(serialized)
  assert.equal(restored.evidenceLedger.lspDiagnostics[0].diagnostics[0].message, 'invalid handler type')
  const rendered = renderMachineState(restored, 800)
  assert.match(rendered, /lspSymbols= \(semantic declarations observed/)
  assert.match(rendered, /candidates, not file inspection/)
  assert.match(rendered, /Handler \/repo\/handler\.go:5/)
  assert.match(rendered, /diagnostic evidence; not a substitute for project verification/)
  assert.match(rendered, /invalid handler type/)
})
