import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startServer } from '../../dist/server/http.js'
import { createRuntime } from '../../dist/server/runtime.js'
import { TermAgentClient, TermAgentError } from '../../dist/client/client.js'

test('16E daemon HTTP API, SDK client, and Web View /memory integration', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-p16e-http-'))
  await fs.mkdir(path.join(dir, 'src'), { recursive: true })
  await fs.writeFile(path.join(dir, 'src', 'service.ts'), 'export const VERSION = 1\n', 'utf8')
  await fs.writeFile(path.join(dir, 'AGENTS.md'), '# Workspace Rules\nZero production dependencies.\n', 'utf8')

  const prevEnv = {
    HOME: process.env.HOME,
    TERMAGENT_PROVIDER: process.env.TERMAGENT_PROVIDER,
    TERMAGENT_MODEL: process.env.TERMAGENT_MODEL,
    TERMAGENT_BASE_URL: process.env.TERMAGENT_BASE_URL,
    TERMAGENT_API_KEY: process.env.TERMAGENT_API_KEY,
    TERMAGENT_TASK_ROOT: process.env.TERMAGENT_TASK_ROOT,
  }
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-p16e-state-'))
  process.env.HOME = stateDir
  process.env.TERMAGENT_PROVIDER = 'openai-compatible'
  process.env.TERMAGENT_MODEL = 'gpt-4.1'
  process.env.TERMAGENT_BASE_URL = 'https://api.openai.com/v1'
  process.env.TERMAGENT_API_KEY = 'sk-test-dummy-key-1234567890'
  process.env.TERMAGENT_TASK_ROOT = path.join(stateDir, 'tasks')
  const runtime = await createRuntime(dir)
  const server = await startServer(runtime, { host: '127.0.0.1', port: 0 })
  const addr = server.address()
  const baseUrl = `http://127.0.0.1:${addr.port}`
  const client = new TermAgentClient({ baseUrl })

  try {
    // 1. Server info advertises knowledge feature
    const info = await client.info()
    assert.ok(info.features.includes('knowledge'))

    // 2. Save, list, get, search durable project knowledge over HTTP
    const { record: saved } = await client.saveKnowledge({
      kind: 'project-decision',
      title: 'Keep daemon single-process',
      content: 'Run HTTP API and Web View inside the single workspace daemon.',
      tags: ['daemon', 'architecture'],
      fileRefs: ['src/service.ts'],
    })
    assert.match(saved.id, /^know_[a-f0-9]{16}$/)
    assert.equal(saved.status, 'active')

    const listed = await client.listKnowledge()
    assert.equal(listed.records.length, 1)
    assert.equal(listed.records[0].id, saved.id)

    const fetched = await client.getKnowledge(saved.id)
    assert.equal(fetched.record.title, 'Keep daemon single-process')

    const searched = await client.searchKnowledge('single workspace daemon')
    assert.equal(searched.records.length, 1)
    assert.equal(searched.records[0].id, saved.id)
    assert.equal(searched.retrievalMode, 'lexical')

    // 3. Rejects secrets and repo-derived writes with HTTP 400
    await assert.rejects(
      () => client.saveKnowledge({
        kind: 'user-note',
        title: 'Bad secret',
        content: 'Token is Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_payload',
      }),
      err => err instanceof TermAgentError && err.status === 400,
    )
    await assert.rejects(
      () => client.saveKnowledge({
        origin: 'repo-derived',
        kind: 'convention',
        title: 'Derived',
        content: 'Must not persist.',
      }),
      err => err instanceof TermAgentError && err.status === 400,
    )

    // 4. Live repository-derived facts endpoint
    const derived = await client.derivedRepoFacts()
    assert.ok(derived.facts.some(fact => fact.origin === 'repo-derived' && fact.sourcePath === 'AGENTS.md'))

    // 5. File drift detection -> stale -> re-verify over HTTP
    await fs.writeFile(path.join(dir, 'src', 'service.ts'), 'export const VERSION = 2\n', 'utf8')
    const drift = await client.checkKnowledgeInvalidations()
    assert.equal(drift.markedStale.length, 1)
    assert.equal(drift.markedStale[0].id, saved.id)
    assert.equal(drift.markedStale[0].trigger, 'file-drift')

    const verified = await client.verifyKnowledge(saved.id, { refreshFileRefs: true })
    assert.equal(verified.record.status, 'active')

    // 6. Export -> dry-run import -> replace import -> backups -> rollback
    const exported = await client.exportKnowledge(true)
    assert.equal(exported.recordCount, 1)

    const { record: second } = await client.saveKnowledge({
      kind: 'convention',
      title: 'Temporary second note',
      content: 'Will be replaced and then restored via rollback.',
    })
    assert.equal((await client.listKnowledge()).records.length, 2)

    const preview = await client.importKnowledge(exported, { mode: 'replace', dryRun: true })
    assert.equal(preview.dryRun, true)
    assert.equal(preview.removed.length, 1)
    assert.equal((await client.listKnowledge()).records.length, 2)

    const applied = await client.importKnowledge(exported, { mode: 'replace', dryRun: false })
    assert.equal(applied.dryRun, false)
    assert.ok(applied.backupId)
    assert.equal((await client.listKnowledge()).records.length, 1)

    const { backups } = await client.listKnowledgeBackups()
    assert.equal(backups.length, 1)
    assert.equal(backups[0].backupId, applied.backupId)

    const rolledBack = await client.rollbackKnowledgeImport(applied.backupId)
    assert.equal(rolledBack.recordCount, 2)
    const afterRollback = await client.listKnowledge()
    assert.ok(afterRollback.records.some(r => r.id === second.id))

    // 7. Manual invalidation over HTTP
    const inv = await client.invalidateKnowledge(second.id, { reason: 'No longer needed' })
    assert.equal(inv.record.status, 'invalidated')
    assert.equal((await client.listKnowledge()).records.length, 1)

    // 8. Web View HTML and JS expose /memory UI controls
    const html = await (await fetch(`${baseUrl}/`)).text()
    assert.ok(html.includes('id="memoryBtn"'))
    assert.ok(html.includes('id="memoryCount"'))
    assert.ok(html.includes('id="i-memory"'))

    const appJs = await (await fetch(`${baseUrl}/app.js`)).text()
    assert.ok(appJs.includes("command: '/memory'"))
    assert.ok(appJs.includes('async function openMemory('))
    assert.ok(appJs.includes('rollbackKnowledgeImport'))
  } finally {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
    await runtime.close?.()
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await fs.rm(stateDir, { recursive: true, force: true })
    await fs.rm(dir, { recursive: true, force: true })
  }
})
