import test from 'node:test'
import assert from 'node:assert/strict'

const { ExplorationState } = await import('../../dist/context/exploration.js')
const { buildEvidenceLedger } = await import('../../dist/context/evidence-ledger.js')

function explorationSnapshot() {
  return {
    version: 1,
    cwd: '/repo',
    scopePaths: [],
    discoveredFiles: [],
    files: [],
    reads: [],
    searches: [],
    symbols: [],
    progressRevision: 1,
    settledVerificationFacts: [],
  }
}

test('16A.2: multi-file LSP diagnostic arrays become settled exploration evidence', () => {
  const exploration = new ExplorationState('/repo')
  const result = exploration.observeTool('apply_patch', {}, {
    lspDiagnostics: [
      { serverId: 'typescript', filePath: '/repo/src/a.ts', status: 'clean', diagnosticCount: 0, errorCount: 0, warningCount: 0, diagnostics: [] },
      { serverId: 'typescript', filePath: '/repo/src/b.ts', status: 'failed', diagnosticCount: 1, errorCount: 1, warningCount: 0, diagnostics: [{ message: 'type error', severity: 1 }] },
      { serverId: 'typescript', filePath: '/repo/src/c.ts', status: 'provisional', diagnosticCount: 0, errorCount: 0, warningCount: 0, diagnostics: [] },
    ],
  })
  assert.equal(result.meaningful, true)
  assert.equal(exploration.snapshot().settledVerificationFacts.length, 2)
})

test('16A.2: EvidenceLedger normalizes batched LSP diagnostic results', () => {
  const lifecycle = [{
    callId: 'patch-1',
    turnId: 'turn-1',
    name: 'apply_patch',
    state: 'completed',
    outcome: 'success',
    arguments: {},
    metadata: {
      lspDiagnostics: [
        { serverId: 'typescript', filePath: '/repo/src/a.ts', status: 'clean', diagnosticCount: 0, errorCount: 0, warningCount: 0, timestamp: 1 },
        { serverId: 'typescript', filePath: '/repo/src/b.ts', status: 'failed', diagnosticCount: 2, errorCount: 2, warningCount: 0, timestamp: 2 },
      ],
    },
    startedAt: 1,
    endedAt: 2,
  }]
  const ledger = buildEvidenceLedger({ exploration: explorationSnapshot(), lifecycle })
  assert.deepEqual(ledger.lspDiagnostics, [
    { serverId: 'typescript', filePath: '/repo/src/a.ts', status: 'clean', diagnosticCount: 0, errorCount: 0, warningCount: 0 },
    { serverId: 'typescript', filePath: '/repo/src/b.ts', status: 'failed', diagnosticCount: 2, errorCount: 2, warningCount: 0 },
  ])
})
