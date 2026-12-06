import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, realpath, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'

const { buildRepositoryMap, invalidateRepositoryCache } = await import('../../dist/context/repository.js')
const { retrieveContext } = await import('../../dist/context/retrieval.js')

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'termagent-16d3-fusion-'))
  await mkdir(path.join(root, 'src'), { recursive: true })
  await invalidateRepositoryCache(root)
  return root
}

function emptyExploration(cwd) {
  return {
    version: 1,
    cwd,
    scopePaths: [],
    discoveredFiles: [],
    files: [],
    reads: [],
    searches: [],
    symbols: [],
    progressRevision: 0,
  }
}

async function fileIdentity(root, file) {
  const absolute = path.join(root, file.path)
  const [canonicalPath, metadata] = await Promise.all([realpath(absolute), stat(absolute)])
  return { canonicalPath, mtimeMs: metadata.mtimeMs, size: metadata.size, contentHash: file.contentHash }
}

const retrievalOptions = {
  maxFiles: 1,
  maxBytes: 3_200,
  maxTokens: 800,
  maxFileBytes: 2_400,
}

test('16D.3: recent session reads promote the relevant file and recenter the excerpt on previously inspected lines', async () => {
  const root = await fixture()
  try {
    const content = Array.from({ length: 90 }, (_, index) => `const row${index + 1} = ${index + 1};`).join('\n')
    await writeFile(path.join(root, 'src', 'current-work.ts'), content)
    const map = await buildRepositoryMap(root)
    const file = map.files.find(item => item.path === 'src/current-work.ts')
    const identity = await fileIdentity(root, file)
    const exploration = emptyExploration(root)
    exploration.files.push({
      ...identity,
      totalLines: 90,
      coveredRanges: [{ startLine: 55, endLine: 65 }],
      fullCoverage: false,
    })
    exploration.reads.push({
      canonicalPath: identity.canonicalPath,
      requestedRange: { startLine: 55, endLine: 65 },
      previouslyCovered: [],
      newlyCovered: [{ startLine: 55, endLine: 65 }],
      resultingCoverage: [{ startLine: 55, endLine: 65 }],
      fullCoverage: false,
      overlap: false,
      overlapNoNewInfo: false,
      versionKey: JSON.stringify({ mtimeMs: identity.mtimeMs, size: identity.size, contentHash: identity.contentHash }),
    })

    const output = await retrieveContext(map, 'continue editing this task', {
      ...retrievalOptions,
      sessionEvidence: { exploration },
    })
    assert.match(output, /src\/current-work\.ts/)
    assert.match(output, /recent session read/)
    assert.match(output, /55: const row55/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.3: query-matching prior grep results contribute a session evidence family', async () => {
  const root = await fixture()
  try {
    await writeFile(path.join(root, 'src', 'worker.ts'), 'export const workerState = 1\n')
    const map = await buildRepositoryMap(root)
    const exploration = emptyExploration(root)
    exploration.searches.push({
      kind: 'grep',
      signature: 'previous-credential-refresh-search',
      query: 'credential refresh',
      discoveredFiles: ['src/worker.ts'],
      symbols: [],
      resultKeys: ['result-1'],
    })

    const output = await retrieveContext(map, 'credential refresh implementation', {
      ...retrievalOptions,
      sessionEvidence: { exploration },
    })
    assert.match(output, /src\/worker\.ts/)
    assert.match(output, /matching recent search/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.3: recent session symbols are fused into candidates and provide excerpt line hints', async () => {
  const root = await fixture()
  try {
    const content = Array.from({ length: 32 }, (_, index) => `const value${index + 1} = ${index + 1};`).join('\n')
    await writeFile(path.join(root, 'src', 'worker.ts'), content)
    const map = await buildRepositoryMap(root)
    const identity = await fileIdentity(root, map.files.find(item => item.path === 'src/worker.ts'))
    const exploration = emptyExploration(root)
    exploration.files.push({ ...identity, totalLines: 32, coveredRanges: [], fullCoverage: false })
    exploration.symbols.push({ name: 'CredentialRefreshCoordinator', path: identity.canonicalPath, line: 24, kind: 'class' })

    const output = await retrieveContext(map, 'CredentialRefreshCoordinator', {
      ...retrievalOptions,
      sessionEvidence: { exploration },
    })
    assert.match(output, /src\/worker\.ts/)
    assert.match(output, /recent session symbol/)
    assert.match(output, /24: const value24/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.3: a current content-hash-matching mutation promotes the changed file on a follow-up prompt', async () => {
  const root = await fixture()
  try {
    await writeFile(path.join(root, 'src', 'state.ts'), 'export const durableState = true\n')
    const map = await buildRepositoryMap(root)
    const file = map.files.find(item => item.path === 'src/state.ts')
    const identity = await fileIdentity(root, file)
    const output = await retrieveContext(map, 'continue the implementation', {
      ...retrievalOptions,
      sessionEvidence: {
        mutations: [{ path: identity.canonicalPath, operation: 'write', afterHash: file.contentHash }],
      },
    })
    assert.match(output, /src\/state\.ts/)
    assert.match(output, /recently changed in session/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.3: stale read and mutation evidence is rejected after the file content changes', async () => {
  const root = await fixture()
  try {
    const filePath = path.join(root, 'src', 'state.ts')
    await writeFile(filePath, 'export const oldState = true\n')
    const before = await buildRepositoryMap(root)
    const oldFile = before.files.find(item => item.path === 'src/state.ts')
    const identity = await fileIdentity(root, oldFile)
    await writeFile(filePath, 'export const replacementState = false\n')
    const after = await buildRepositoryMap(root)
    const exploration = emptyExploration(root)
    exploration.files.push({ ...identity, totalLines: 1, coveredRanges: [{ startLine: 1, endLine: 1 }], fullCoverage: true })
    exploration.reads.push({
      canonicalPath: identity.canonicalPath,
      requestedRange: { startLine: 1, endLine: 1 },
      previouslyCovered: [],
      newlyCovered: [{ startLine: 1, endLine: 1 }],
      resultingCoverage: [{ startLine: 1, endLine: 1 }],
      fullCoverage: true,
      overlap: false,
      overlapNoNewInfo: false,
      versionKey: JSON.stringify({ contentHash: identity.contentHash }),
    })
    const output = await retrieveContext(after, 'continue the implementation', {
      ...retrievalOptions,
      sessionEvidence: {
        exploration,
        mutations: [{ path: identity.canonicalPath, operation: 'write', afterHash: oldFile.contentHash }],
      },
    })
    assert.doesNotMatch(output, /src\/state\.ts/)
    assert.doesNotMatch(output, /recent session/)
    assert.doesNotMatch(output, /recently changed/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.3: dependency neighbors are ranked as a separate evidence family around directly relevant files', async () => {
  const root = await fixture()
  try {
    await writeFile(path.join(root, 'src', 'router.ts'), 'export function resolveSession() { return true }\n')
    await writeFile(path.join(root, 'src', 'auth.ts'), 'export function authenticate() { return true }\n')
    await writeFile(path.join(root, 'src', 'unrelated.ts'), 'export function renderDashboard() { return true }\n')
    const map = await buildRepositoryMap(root)
    map.edges.push({ from: 'src/router.ts', to: 'src/auth.ts', weight: 4, symbols: ['authenticate'] })

    const output = await retrieveContext(map, 'resolveSession', {
      ...retrievalOptions,
      maxFiles: 2,
    })
    assert.match(output, /src\/router\.ts/)
    assert.match(output, /src\/auth\.ts/)
    assert.match(output, /dependency relation/)
    assert.doesNotMatch(output, /src\/unrelated\.ts/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.3: evidence from another workspace is ignored', async () => {
  const root = await fixture()
  const outside = await fixture()
  try {
    await writeFile(path.join(root, 'src', 'plain.ts'), 'export const plain = true\n')
    await writeFile(path.join(outside, 'outside.ts'), 'export const outside = true\n')
    const map = await buildRepositoryMap(root)
    const exploration = emptyExploration(outside)
    exploration.symbols.push({ name: 'ContinuationOnlySymbol', path: path.join(outside, 'outside.ts'), line: 1, kind: 'variable' })

    const output = await retrieveContext(map, 'ContinuationOnlySymbol', {
      ...retrievalOptions,
      sessionEvidence: { exploration, mutations: [{ path: path.join(outside, 'outside.ts'), operation: 'write', afterHash: 'a'.repeat(64) }] },
    })
    assert.equal(output, '')
    assert.doesNotMatch(output, /outside\.ts/)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})

test('16D.3: fused ranking is deterministic when repository file and edge order changes', async () => {
  const root = await fixture()
  try {
    await writeFile(path.join(root, 'src', 'a.ts'), 'export function queryAnchor() { return 1 }\n')
    await writeFile(path.join(root, 'src', 'b.ts'), 'export function relatedWorker() { return 2 }\n')
    await writeFile(path.join(root, 'src', 'c.ts'), 'export function unrelatedWorker() { return 3 }\n')
    const map = await buildRepositoryMap(root)
    map.edges.push({ from: 'src/a.ts', to: 'src/b.ts', weight: 2, symbols: ['relatedWorker'] })
    const first = await retrieveContext(map, 'queryAnchor', { ...retrievalOptions, maxFiles: 2 })
    const second = await retrieveContext({ ...map, files: [...map.files].reverse(), edges: [...map.edges].reverse() }, 'queryAnchor', { ...retrievalOptions, maxFiles: 2 })
    assert.equal(first, second)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.3: content-only lexical matches become candidates even when the file path and symbols do not match', async () => {
  const root = await fixture()
  try {
    await writeFile(path.join(root, 'src', 'engine.ts'), 'export function runEngine() {\n  return credentialRotationPolicy()\n}\n')
    await writeFile(path.join(root, 'src', 'unrelated.ts'), 'export function renderDashboard() { return true }\n')
    const map = await buildRepositoryMap(root)
    const output = await retrieveContext(map, 'credentialRotationPolicy', {
      ...retrievalOptions,
      maxFiles: 1,
    })
    assert.match(output, /src\/engine\.ts/)
    assert.match(output, /content match/)
    assert.doesNotMatch(output, /src\/unrelated\.ts/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.3: an empty or unrelated query does not select every source file by a structural baseline', async () => {
  const root = await fixture()
  try {
    await writeFile(path.join(root, 'src', 'engine.ts'), 'export function runEngine() { return true }\n')
    const map = await buildRepositoryMap(root)
    const output = await retrieveContext(map, 'explain the unrelated deployment concept', {
      ...retrievalOptions,
      sessionEvidence: { exploration: emptyExploration(root) },
    })
    assert.equal(output, '')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.3: path-scoped session symbol evidence is ignored when the recorded file identity is missing or stale', async () => {
  const root = await fixture()
  try {
    const filePath = path.join(root, 'src', 'worker.ts')
    await writeFile(filePath, 'export function replacementCoordinator() { return true }\n')
    const map = await buildRepositoryMap(root)
    const stale = await fileIdentity(root, map.files.find(item => item.path === 'src/worker.ts'))
    stale.contentHash = '0'.repeat(64)
    const exploration = emptyExploration(root)
    exploration.files.push({ ...stale, totalLines: 1, coveredRanges: [], fullCoverage: false })
    exploration.symbols.push({ name: 'CredentialRefreshCoordinator', path: stale.canonicalPath, line: 1, kind: 'class' })
    const output = await retrieveContext(map, 'CredentialRefreshCoordinator', {
      ...retrievalOptions,
      sessionEvidence: { exploration },
    })
    assert.equal(output, '')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.3: explicit focus does not get mislabeled as recent session evidence', async () => {
  const root = await fixture()
  try {
    await writeFile(path.join(root, 'src', 'focused.ts'), 'export function implementFeature() { return true }\n')
    const map = await buildRepositoryMap(root)
    const output = await retrieveContext(map, 'continue', {
      ...retrievalOptions,
      focusFiles: ['src/focused.ts'],
    })
    assert.match(output, /src\/focused\.ts/)
    assert.match(output, /explicit file focus/)
    assert.doesNotMatch(output, /recent session/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.3: checkpoint projection accepts only the bounded exploration and path/hash mutation evidence retrieval consumes', async () => {
  const { retrievalSessionEvidenceFromMachineState } = await import('../../dist/context/retrieval.js')
  assert.equal(retrievalSessionEvidenceFromMachineState(undefined), undefined)
  assert.equal(retrievalSessionEvidenceFromMachineState({ exploration: { cwd: '/tmp' } }), undefined)
  const projected = retrievalSessionEvidenceFromMachineState({
    version: 1,
    sessionId: 'session',
    exploration: {
      version: 1,
      cwd: '/tmp/workspace',
      files: [],
      reads: [],
      searches: [],
      symbols: [],
    },
    mutations: [
      { path: '/tmp/workspace/file.ts', operation: 'write', afterHash: 'a'.repeat(64) },
      { operation: 'write', afterHash: 'b'.repeat(64) },
    ],
    evidenceLedger: { unrelated: true },
    workflow: { unrelated: true },
  })
  assert.deepEqual(projected.exploration.cwd, '/tmp/workspace')
  assert.deepEqual(projected.mutations, [
    { path: '/tmp/workspace/file.ts', operation: 'write', afterHash: 'a'.repeat(64) },
  ])
  assert.equal(Object.hasOwn(projected, 'evidenceLedger'), false)
  assert.equal(Object.hasOwn(projected, 'workflow'), false)
})
