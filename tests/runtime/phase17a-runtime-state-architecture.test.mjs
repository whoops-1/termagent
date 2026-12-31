import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  createRuntimePaths,
  isPathInside,
  resolveRuntimeStateRoot,
} from '../../dist/runtime/state-root.js'
import {
  ProjectIndexStore,
  computeProjectId,
  findVcsRoot,
} from '../../dist/runtime/project-index.js'
import {
  runRuntimeLifecycleSweep,
} from '../../dist/runtime/lifecycle.js'
import {
  MIGRATION_MANIFEST_SCHEMA,
  RuntimeMigrationManager,
} from '../../dist/runtime/migration.js'

test('17A central runtime path resolver preserves default ~/.termagent, supports TERMAGENT_STATE_ROOT, and isolates trace exports', () => {
  const defaultRoot = resolveRuntimeStateRoot({ homeDir: '/tmp/fake-home', env: {} })
  assert.equal(defaultRoot, path.resolve('/tmp/fake-home/.termagent'))

  const customRoot = resolveRuntimeStateRoot({
    homeDir: '/tmp/fake-home',
    env: { TERMAGENT_STATE_ROOT: '/tmp/custom-termagent-state' },
  })
  assert.equal(customRoot, path.resolve('/tmp/custom-termagent-state'))

  const paths = createRuntimePaths({ stateRoot: '/tmp/custom-termagent-state', env: {} })
  assert.equal(paths.domains.sessions.stateClass, 'DURABLE')
  assert.equal(paths.domains.repomapCache.stateClass, 'DERIVED')
  assert.equal(paths.domains.providerTraces.stateClass, 'SENSITIVE_DIAGNOSTIC')
  assert.equal(paths.domains.snapshots.opaque, true)

  const exportFile = paths.resolveSafeTraceExportPath('trace-export.zip')
  assert.equal(isPathInside(paths.exportsDir, exportFile), true)
  assert.equal(isPathInside(paths.providerTracesDir, exportFile), false)

  // Reject trace export targeting inside the live provider-traces directory
  assert.throws(
    () => paths.resolveSafeTraceExportPath('leak.zip', paths.providerTracesDir),
    /must land outside the live provider-traces directory/,
  )
  assert.throws(
    () => paths.resolveSafeTraceExportPath('../escape.zip'),
    /Invalid export filename/,
  )
})

test('17A ProjectIndexStore assigns stable opaque project IDs, resolves symlinks, indexes legacy flat sessions, and handles concurrent writers', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-17a-proj-'))
  try {
    const stateRoot = path.join(tmp, 'state')
    const workspace = path.join(tmp, 'real-repo')
    const symlinkWorkspace = path.join(tmp, 'link-repo')
    await fs.mkdir(path.join(workspace, '.git'), { recursive: true })
    await fs.symlink(workspace, symlinkWorkspace)

    const vcsRoot = await findVcsRoot(workspace)
    assert.equal(vcsRoot, await fs.realpath(workspace))

    const paths = createRuntimePaths({ stateRoot, env: {} })
    const index = new ProjectIndexStore(paths)

    // Register via real path and attach via symlink: must converge on the same opaque projectId
    const p1 = await index.registerProject(workspace)
    assert.match(p1.projectId, /^proj_[a-f0-9]{16}$/)
    assert.ok(!p1.projectId.includes(path.sep))

    await Promise.all([
      index.attachSession(symlinkWorkspace, 'sess_alpha'),
      index.attachSession(workspace, 'sess_beta'),
      index.attachTask(symlinkWorkspace, 'task_1', 'sess_alpha'),
    ])

    const fetched = await index.getProjectByWorkspace(symlinkWorkspace)
    assert.ok(fetched)
    assert.equal(fetched.projectId, computeProjectId(await fs.realpath(workspace)))
    assert.deepEqual(fetched.sessionIds, ['sess_alpha', 'sess_beta'])
    assert.deepEqual(fetched.taskIds, ['task_1'])

    // Legacy flat sessions/<id>.jsonl indexing preserves files in place
    await fs.mkdir(paths.sessionsDir, { recursive: true })
    const legacyFile = path.join(paths.sessionsDir, 'sess_legacy.jsonl')
    await fs.writeFile(legacyFile, JSON.stringify({ id: 'sess_legacy', cwd: workspace }) + '\n')

    const indexed = await index.indexLegacyFlatSessions()
    assert.equal(indexed.indexedSessions, 1)
    const afterLegacy = await index.getProjectById(p1.projectId)
    assert.ok(afterLegacy?.sessionIds.includes('sess_legacy'))
    // Legacy flat file still exists untouched
    assert.ok(await fs.readFile(legacyFile, 'utf8'))
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
})

test('17A lifecycle retention protects referenced tool outputs, live tasks, and opaque Git snapshots while cleaning expired orphans', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-17a-gc-'))
  try {
    const paths = createRuntimePaths({ stateRoot: tmp, env: {} })
    await Promise.all([
      fs.mkdir(paths.sessionsDir, { recursive: true }),
      fs.mkdir(paths.toolOutputDir, { recursive: true }),
      fs.mkdir(paths.repomapCacheDir, { recursive: true }),
      fs.mkdir(paths.providerTracesDir, { recursive: true }),
      fs.mkdir(paths.tasksDir, { recursive: true }),
      fs.mkdir(path.join(paths.snapshotsDir, 'sess_active', '.git', 'objects'), { recursive: true }),
      fs.mkdir(path.join(paths.snapshotsDir, 'sess_orphan', '.git', 'objects'), { recursive: true }),
    ])

    // Durable session referencing tool-output://out_referenced
    await fs.writeFile(
      path.join(paths.sessionsDir, 'sess_active.jsonl'),
      JSON.stringify({ id: 'sess_active', cwd: tmp }) + '\n'
        + JSON.stringify({ type: 'tool.result', output: 'See tool-output://out_referenced for full output' }) + '\n',
    )

    const oldTime = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000)
    const makeOldFile = async (filePath, content) => {
      await fs.writeFile(filePath, content)
      await fs.utimes(filePath, oldTime, oldTime)
    }

    const refOut = path.join(paths.toolOutputDir, 'out_referenced.log')
    const orphanOut = path.join(paths.toolOutputDir, 'out_orphan.log')
    const oldCache = path.join(paths.repomapCacheDir, 'stale.json')
    const oldTrace = path.join(paths.providerTracesDir, 'stale-trace.json')
    const liveTask = path.join(paths.tasksDir, 'task_live.json')
    const doneTask = path.join(paths.tasksDir, 'task_done.json')

    await makeOldFile(refOut, 'referenced output payload')
    await makeOldFile(orphanOut, 'unreferenced output payload')
    await makeOldFile(oldCache, '{"derived":true}')
    await makeOldFile(oldTrace, '{"trace":true}')
    await makeOldFile(liveTask, JSON.stringify({ id: 'task_live', status: 'running' }))
    await makeOldFile(doneTask, JSON.stringify({ id: 'task_done', status: 'completed' }))
    await fs.writeFile(path.join(paths.snapshotsDir, 'sess_active', '.git', 'objects', 'keep'), 'git-obj')
    await fs.writeFile(path.join(paths.snapshotsDir, 'sess_orphan', '.git', 'objects', 'drop'), 'git-obj')
    await fs.utimes(path.join(paths.snapshotsDir, 'sess_active'), oldTime, oldTime)
    await fs.utimes(path.join(paths.snapshotsDir, 'sess_orphan'), oldTime, oldTime)

    // Dry-run removes nothing
    const dryReport = await runRuntimeLifecycleSweep(paths, { dryRun: true })
    assert.equal(dryReport.dryRun, true)
    assert.ok(dryReport.removed >= 4)
    assert.ok(dryReport.protectedCount >= 3)
    await fs.access(orphanOut)

    // Live sweep removes only expired unreferenced items and preserves all protected artifacts
    const execReport = await runRuntimeLifecycleSweep(paths, { dryRun: false })
    assert.equal(execReport.dryRun, false)
    assert.ok(execReport.reclaimedBytes > 0)

    // Protected items survive intact
    await fs.access(refOut)
    await fs.access(liveTask)
    await fs.access(path.join(paths.snapshotsDir, 'sess_active', '.git', 'objects', 'keep'))

    // Expired unreferenced items removed
    await assert.rejects(() => fs.access(orphanOut))
    await assert.rejects(() => fs.access(oldCache))
    await assert.rejects(() => fs.access(oldTrace))
    await assert.rejects(() => fs.access(doneTask))
    await assert.rejects(() => fs.access(path.join(paths.snapshotsDir, 'sess_orphan')))
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
})

test('17A RuntimeMigrationManager supports dry-run manifest, verified execution, resumability, audit, and full rollback', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-17a-mig-'))
  try {
    const paths = createRuntimePaths({ stateRoot: tmp, env: {} })
    await fs.mkdir(paths.tasksDir, { recursive: true })

    const taskStatePath = path.join(paths.tasksDir, 'task_42.json')
    const taskEventsPath = path.join(paths.tasksDir, 'task_42.events.jsonl')
    const taskStateBody = JSON.stringify({ id: 'task_42', sessionId: 'sess_99', status: 'completed' })
    const taskEventsBody = JSON.stringify({ seq: 1, type: 'task.created' }) + '\n'
    await fs.writeFile(taskStatePath, taskStateBody)
    await fs.writeFile(taskEventsPath, taskEventsBody)

    const manager = new RuntimeMigrationManager(paths)

    // 1. Dry-run plan writes manifest without moving files
    const planned = await manager.planGroupTasksBySession()
    assert.equal(planned.schema, MIGRATION_MANIFEST_SCHEMA)
    assert.equal(planned.status, 'planned')
    assert.equal(planned.entries.length, 2)
    await fs.access(taskStatePath)

    // 2. Execute without deleting sources first (verify-before-switch)
    const verified = await manager.executeMigration(planned.id, { removeSourceAfterVerify: false })
    assert.equal(verified.status, 'verified')
    const audit = await manager.auditMigration(planned.id)
    assert.equal(audit.ok, true)
    assert.equal(audit.verifiedCount, 2)
    await fs.access(taskStatePath)
    await fs.access(path.join(paths.sessionTasksDir('sess_99'), 'task_42.json'))

    // 3. Resume and remove sources after verification
    const completed = await manager.executeMigration(planned.id, { removeSourceAfterVerify: true })
    assert.equal(completed.status, 'completed')
    await assert.rejects(() => fs.access(taskStatePath))
    await fs.access(path.join(paths.sessionTasksDir('sess_99'), 'task_42.json'))

    // 4. Rollback restores original flat files byte-for-byte
    const rolledBack = await manager.rollbackMigration(planned.id)
    assert.equal(rolledBack.status, 'rolled_back')
    assert.equal(await fs.readFile(taskStatePath, 'utf8'), taskStateBody)
    assert.equal(await fs.readFile(taskEventsPath, 'utf8'), taskEventsBody)
    await assert.rejects(() => fs.access(path.join(paths.sessionTasksDir('sess_99'), 'task_42.json')))
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
})
