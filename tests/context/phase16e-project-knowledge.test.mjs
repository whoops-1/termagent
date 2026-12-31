import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ProjectKnowledgeStore,
  PROJECT_KNOWLEDGE_EXPORT_FORMAT,
} from '../../dist/context/knowledge.js'
import { builtinTools } from '../../dist/tools/builtin.js'
import { ToolRegistry } from '../../dist/tools/registry.js'
import { PermissionGate } from '../../dist/tools/permissions.js'

async function makeTempWorkspace() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-p16e-'))
  await fs.mkdir(path.join(dir, 'src'), { recursive: true })
  await fs.writeFile(path.join(dir, 'src', 'auth.ts'), 'export const AUTH_VERSION = 1\n', 'utf8')
  await fs.writeFile(path.join(dir, 'AGENTS.md'), '# Repo Rules\nAlways use strict TypeScript ESM.\n', 'utf8')
  return dir
}

test('16E lifecycle, provenance, durable vs repo-derived separation, and secret/path safety', async () => {
  const dir = await makeTempWorkspace()
  const outsideFile = path.join(os.tmpdir(), `termagent-outside-${Date.now()}.txt`)
  await fs.writeFile(outsideFile, 'outside secret', 'utf8')
  const escapeLink = path.join(dir, 'src', 'escape.txt')
  await fs.symlink(outsideFile, escapeLink)

  try {
    const store = new ProjectKnowledgeStore(dir)

    // Save durable knowledge with provenance and workspace file reference
    const saved = await store.save({
      kind: 'project-decision',
      title: 'Use Argon2id for password hashing',
      content: 'All new authentication flows must hash user passwords with Argon2id.',
      tags: ['Security', 'Auth', 'auth'],
      source: 'user',
      author: 'developer',
      sessionId: 'sess_123',
      fileRefs: ['src/auth.ts'],
    }, 1_700_000_000_000)

    assert.match(saved.id, /^know_[a-f0-9]{16}$/)
    assert.equal(saved.version, 1)
    assert.equal(saved.origin, 'durable')
    assert.equal(saved.status, 'active')
    assert.deepEqual(saved.tags, ['auth', 'security'])
    assert.equal(saved.provenance.fileRefs.length, 1)
    assert.equal(saved.provenance.fileRefs[0].path, 'src/auth.ts')
    assert.match(saved.provenance.fileRefs[0].sha256, /^[a-f0-9]{64}$/)

    // Updating bumps version while preserving createdAt
    const updated = await store.save({
      id: saved.id,
      kind: 'project-decision',
      title: 'Use Argon2id for password hashing',
      content: 'All new authentication flows must hash user passwords with Argon2id (64 MiB memory cost).',
      tags: ['security', 'auth'],
      fileRefs: ['src/auth.ts'],
    }, 1_700_000_010_000)
    assert.equal(updated.version, 2)
    assert.equal(updated.provenance.createdAt, 1_700_000_000_000)
    assert.equal(updated.provenance.updatedAt, 1_700_000_010_000)

    // Strict separation: repo-derived facts cannot be persisted into durable store
    await assert.rejects(
      () => store.save({
        origin: 'repo-derived',
        kind: 'convention',
        title: 'Copied from AGENTS.md',
        content: 'Do not persist derived facts.',
      }),
      /Repository-derived facts cannot be saved/i,
    )

    // Repo-derived facts are collected live without modifying store.json
    const derived = await store.collectDerivedRepoFacts()
    assert.ok(derived.some(fact => fact.origin === 'repo-derived' && fact.sourcePath === 'AGENTS.md'))
    const storedList = await store.list({ includeInvalidated: true, includeStale: true })
    assert.equal(storedList.length, 1)
    assert.equal(storedList[0].origin, 'durable')

    // Rejects raw secrets in durable knowledge
    await assert.rejects(
      () => store.save({
        kind: 'user-note',
        title: 'API key note',
        content: 'Use sk-proj-1234567890abcdefghij for staging.',
      }),
      /appears to contain a secret/i,
    )

    // Rejects path traversal and symlink escapes in fileRefs
    await assert.rejects(
      () => store.save({
        kind: 'constraint',
        title: 'Escape attempt',
        content: 'Trying to hash a file outside workspace.',
        fileRefs: ['../outside.txt'],
      }),
      /escapes workspace root/i,
    )
    await assert.rejects(
      () => store.save({
        kind: 'constraint',
        title: 'Symlink escape attempt',
        content: 'Trying to hash a symlink escaping workspace.',
        fileRefs: ['src/escape.txt'],
      }),
      /symlink escapes workspace root/i,
    )
  } finally {
    await fs.rm(outsideFile, { force: true })
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('16E explicit invalidation rules: file drift, TTL expiration, manual invalidation, and re-verification', async () => {
  const dir = await makeTempWorkspace()
  try {
    const store = new ProjectKnowledgeStore(dir)
    const t0 = 1_700_000_000_000

    const fileBacked = await store.save({
      kind: 'convention',
      title: 'Auth module contract',
      content: 'AUTH_VERSION stays 1 until v2 migration completes.',
      fileRefs: ['src/auth.ts'],
    }, t0)

    const expiring = await store.save({
      kind: 'workflow',
      title: 'Temporary freeze window',
      content: 'Hold deploys until Friday.',
      expiresAt: t0 + 60_000,
    }, t0)

    // Fresh check finds no drift
    const fresh = await store.checkInvalidations(t0 + 1_000)
    assert.equal(fresh.markedStale.length, 0)

    // Modify referenced file and advance clock past TTL
    await fs.writeFile(path.join(dir, 'src', 'auth.ts'), 'export const AUTH_VERSION = 2\n', 'utf8')
    const drifted = await store.checkInvalidations(t0 + 120_000)
    assert.equal(drifted.markedStale.length, 2)
    assert.ok(drifted.markedStale.some(m => m.id === fileBacked.id && m.trigger === 'file-drift'))
    assert.ok(drifted.markedStale.some(m => m.id === expiring.id && m.trigger === 'ttl-expired'))

    const staleRecord = await store.get(fileBacked.id)
    assert.equal(staleRecord?.status, 'stale')
    assert.equal(staleRecord?.invalidation?.trigger, 'file-drift')

    // Re-verify without refresh fails; with refresh updates hash and restores active
    await assert.rejects(() => store.verify(fileBacked.id, { refreshFileRefs: false }), /failed check/i)
    const reverified = await store.verify(fileBacked.id, { refreshFileRefs: true, now: t0 + 130_000 })
    assert.equal(reverified.status, 'active')
    assert.notEqual(reverified.provenance.fileRefs[0].sha256, fileBacked.provenance.fileRefs[0].sha256)

    // Manual invalidation with superseding record keeps audit history and hides from default search
    const replacement = await store.save({
      kind: 'workflow',
      title: 'Post-freeze deploy cadence',
      content: 'Deploy every Tuesday.',
    }, t0 + 140_000)
    const invalidated = await store.invalidate(expiring.id, {
      reason: 'Freeze window ended',
      by: 'developer',
      supersededBy: replacement.id,
      now: t0 + 145_000,
    })
    assert.equal(invalidated.status, 'invalidated')
    assert.equal(invalidated.invalidation?.trigger, 'superseded')
    assert.equal(invalidated.invalidation?.supersededBy, replacement.id)

    const defaultSearch = await store.search({ query: 'freeze' })
    assert.equal(defaultSearch.hits.length, 0)
    const auditSearch = await store.search({ query: 'freeze', includeInvalidated: true })
    assert.equal(auditSearch.hits.length, 1)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('16E lexical retrieval, optional pluggable semantic retrieval, and graceful degradation', async () => {
  const dir = await makeTempWorkspace()
  try {
    const store = new ProjectKnowledgeStore(dir)
    const r1 = await store.save({
      kind: 'project-decision',
      title: 'Database connection pooling',
      content: 'Keep pool size under 10 for ARMv7 Termux SQLite WAL workloads.',
      tags: ['sqlite', 'performance'],
    })
    const r2 = await store.save({
      kind: 'convention',
      title: 'CLI color palette',
      content: 'Use monochrome ASCII fallback when NO_COLOR is set.',
      tags: ['cli', 'ui'],
    })

    // Zero-dependency lexical search
    const lex = await store.search({ query: 'termux sqlite pool' })
    assert.equal(lex.retrievalMode, 'lexical')
    assert.equal(lex.hits[0]?.record.id, r1.id)
    assert.ok(lex.hits[0].matchedTerms.includes('sqlite'))

    // Optional pluggable semantic/vector embedder (no storage coupling)
    const fakeEmbedder = {
      id: 'test-cosine-v1',
      async embed(texts) {
        return texts.map(t => {
          if (/terminal|theme|monochrome|color/i.test(t)) return [1, 0]
          return [0, 1]
        })
      },
    }
    const hybrid = await store.search({ query: 'terminal theme', embedder: fakeEmbedder })
    assert.equal(hybrid.retrievalMode, 'hybrid')
    assert.equal(hybrid.embedderId, 'test-cosine-v1')
    assert.equal(hybrid.hits[0]?.record.id, r2.id)
    assert.equal(hybrid.hits[0]?.semanticScore, 1)

    // Graceful degradation when embedder fails
    const brokenEmbedder = {
      id: 'broken-embedder',
      async embed() { throw new Error('embedding endpoint offline') },
    }
    const degraded = await store.search({ query: 'sqlite', embedder: brokenEmbedder })
    assert.equal(degraded.retrievalMode, 'lexical')
    assert.match(degraded.degradedReason || '', /embedding endpoint offline/)
    assert.equal(degraded.hits[0]?.record.id, r1.id)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('16E inspectable export, dry-run diff, reversible import with backup rollback, and concurrency', async () => {
  const dirA = await makeTempWorkspace()
  const dirB = await makeTempWorkspace()
  try {
    const storeA = new ProjectKnowledgeStore(dirA)
    const storeB = new ProjectKnowledgeStore(dirB)

    // Parallel saves under process lock must not drop records
    await Promise.all([
      storeA.save({ kind: 'convention', title: 'Rule 1', content: 'No semicolons.' }),
      storeA.save({ kind: 'convention', title: 'Rule 2', content: 'Single quotes.' }),
      storeA.save({ kind: 'constraint', title: 'Rule 3', content: 'Zero runtime dependencies.' }),
    ])
    assert.equal((await storeA.list()).length, 3)

    const bundle = await storeA.exportKnowledge()
    assert.equal(bundle.format, PROJECT_KNOWLEDGE_EXPORT_FORMAT)
    assert.equal(bundle.recordCount, 3)
    assert.match(bundle.checksum, /^[a-f0-9]{64}$/)

    // Tampered checksum is rejected
    await assert.rejects(
      () => storeB.importKnowledge({ ...bundle, checksum: '0'.repeat(64) }),
      /checksum mismatch/i,
    )

    // Seed storeB with 1 existing record so replace + rollback is verifiable
    const originalB = await storeB.save({ kind: 'user-note', title: 'Local B note', content: 'Only in B.' })

    // Dry run previews exact diff without mutating storeB
    const preview = await storeB.importKnowledge(bundle, { mode: 'replace', dryRun: true })
    assert.equal(preview.dryRun, true)
    assert.equal(preview.added.length, 3)
    assert.equal(preview.removed.length, 1)
    assert.equal((await storeB.list()).length, 1)

    // Real import creates automatic backup snapshot
    const applied = await storeB.importKnowledge(bundle, { mode: 'replace', actor: 'test-suite' })
    assert.equal(applied.dryRun, false)
    assert.ok(applied.backupId)
    assert.equal((await storeB.list()).length, 3)

    const backups = await storeB.listBackups()
    assert.equal(backups.length, 1)
    assert.equal(backups[0].backupId, applied.backupId)
    assert.equal(backups[0].recordCount, 1)

    // Rollback restores storeB to exact pre-import state
    const restored = await storeB.rollbackImport(applied.backupId)
    assert.equal(restored.recordCount, 1)
    const afterRollback = await storeB.list()
    assert.equal(afterRollback.length, 1)
    assert.equal(afterRollback[0].id, originalB.id)
  } finally {
    await fs.rm(dirA, { recursive: true, force: true })
    await fs.rm(dirB, { recursive: true, force: true })
  }
})

test('16E builtin knowledge tools register cleanly and enforce read/write lifecycle', async () => {
  const dir = await makeTempWorkspace()
  try {
    const gate = new PermissionGate({ rules: [{ action: '*', pattern: '*', decision: 'allow' }] })
    const registry = new ToolRegistry(gate)
    for (const tool of builtinTools({ timeout: 5_000, maxOutput: 10_000 })) registry.add(tool)

    const saveTool = registry.get('knowledge_save')
    const searchTool = registry.get('knowledge_search')
    const invalidateTool = registry.get('knowledge_invalidate')
    assert.ok(saveTool && searchTool && invalidateTool)
    assert.equal(searchTool.risk, 'read')
    assert.equal(saveTool.risk, 'write')
    assert.equal(invalidateTool.risk, 'write')

    const ctx = { sessionID: 'sess_tool', agent: 'build', cwd: dir, abort: new AbortController().signal, turnId: 'turn_1' }
    const savedRes = await saveTool.execute({
      kind: 'project-decision',
      title: 'Prefer native fetch',
      content: 'Use Node 22 built-in fetch with zero external HTTP libraries.',
      tags: ['runtime'],
      fileRefs: ['src/auth.ts'],
    }, ctx)
    const savedId = savedRes.metadata.knowledge.id
    assert.match(savedId, /^know_[a-f0-9]{16}$/)

    const searchRes = await searchTool.execute({ query: 'native fetch', includeDerivedRepoFacts: true }, ctx)
    assert.ok(searchRes.output.includes('Prefer native fetch'))
    assert.ok(searchRes.output.includes('Repository-derived facts (non-durable'))

    const invRes = await invalidateTool.execute({ id: savedId, action: 'invalidate', reason: 'Superseded by policy' }, ctx)
    assert.equal(invRes.metadata.knowledge.status, 'invalidated')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
