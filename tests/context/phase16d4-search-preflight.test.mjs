import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import { mkdtemp, rm } from 'node:fs/promises'

const { ExplorationState } = await import('../../dist/context/exploration.js')

async function workspace() {
  return mkdtemp(path.join(os.tmpdir(), 'termagent-16d4-search-gate-'))
}

test('16D.4: blocks an identical completed grep page despite cosmetic output-limit changes', async () => {
  const root = await workspace()
  try {
    const state = new ExplorationState(root)
    const args = { pattern: 'refreshCredential', path: 'src', maxResults: 20, offset: 0 }
    assert.deepEqual(state.beginSearchAction('grep', args, 'grep-1'), { allowed: true })
    state.observeTool('grep', args, {
      search: {
        pattern: args.pattern,
        path: path.join(root, 'src'),
        offset: 0,
        limit: 20,
        discoveredFiles: [path.join(root, 'src', 'auth.ts')],
        truncated: false,
      },
    }, 'grep-1')

    const repeated = state.beginSearchAction('grep', { ...args, maxResults: 200 }, 'grep-2')
    assert.equal(repeated.allowed, false)
    assert.equal(repeated.kind, 'completed-page')
    assert.match(repeated.reason, /already completed.*complete result/i)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.4: reserves an in-flight page to prevent concurrent duplicate filesystem searches', async () => {
  const root = await workspace()
  try {
    const state = new ExplorationState(root)
    const args = { pattern: 'needle', path: '.', maxResults: 10 }
    assert.deepEqual(state.beginSearchAction('grep', args, 'first'), { allowed: true })
    const duplicate = state.beginSearchAction('grep', { ...args, maxResults: 100 }, 'second')
    assert.equal(duplicate.allowed, false)
    assert.equal(duplicate.kind, 'in-flight')

    state.cancelSearchAction('first')
    assert.deepEqual(state.beginSearchAction('grep', args, 'retry-after-failure'), { allowed: true })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.4: allows the next offset and a wider first page when the previous page was truncated', async () => {
  const root = await workspace()
  try {
    const state = new ExplorationState(root)
    const args = { pattern: 'needle', path: 'src', maxResults: 10, offset: 0 }
    assert.deepEqual(state.beginSearchAction('grep', args, 'page-1'), { allowed: true })
    state.observeTool('grep', args, {
      search: {
        pattern: 'needle',
        path: path.join(root, 'src'),
        offset: 0,
        limit: 10,
        truncated: true,
        nextOffset: 10,
        discoveredFiles: [],
      },
    }, 'page-1')

    assert.deepEqual(state.beginSearchAction('grep', { ...args, offset: 10 }, 'page-2'), { allowed: true })
    state.cancelSearchAction('page-2')
    assert.deepEqual(state.beginSearchAction('grep', { ...args, maxResults: 30 }, 'wider-page'), { allowed: true })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.4: uses search options and scope paths in the query identity', async () => {
  const root = await workspace()
  try {
    const state = new ExplorationState(root, ['src'])
    const args = { pattern: 'needle', path: 'src', include: '*.ts', maxResults: 10 }
    assert.deepEqual(state.beginSearchAction('grep', args, 'first'), { allowed: true })
    state.observeTool('grep', args, {
      search: { pattern: 'needle', path: path.join(root, 'src'), include: '*.ts', limit: 10, truncated: false, discoveredFiles: [] },
    }, 'first')

    assert.deepEqual(state.beginSearchAction('grep', { ...args, include: '*.tsx' }, 'different-include'), { allowed: true })
    state.cancelSearchAction('different-include')
    assert.deepEqual(state.beginSearchAction('glob', { pattern: '**/*.ts', path: 'src' }, 'different-tool'), { allowed: true })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.4: allows a larger repo map only when the previous map was truncated', async () => {
  const root = await workspace()
  try {
    const state = new ExplorationState(root)
    const args = { focusFiles: ['src/agent.ts'], focusSymbols: ['run'], tokens: 1024 }
    assert.deepEqual(state.beginSearchAction('repo_map', args, 'map-1'), { allowed: true })
    state.observeTool('repo_map', args, {
      repositoryMap: { files: [], symbols: [], mapTokens: 1024, truncated: true },
    }, 'map-1')

    assert.deepEqual(state.beginSearchAction('repo_map', { ...args, tokens: 2048 }, 'map-wider'), { allowed: true })
    state.cancelSearchAction('map-wider')
    const duplicate = state.beginSearchAction('repo_map', args, 'map-duplicate')
    assert.equal(duplicate.allowed, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.4: mutation invalidation clears completed and pending search-page state', async () => {
  const root = await workspace()
  try {
    const state = new ExplorationState(root)
    const args = { pattern: 'needle', path: '.', maxResults: 10 }
    assert.deepEqual(state.beginSearchAction('grep', args, 'before-write'), { allowed: true })
    state.observeTool('grep', args, {
      search: { pattern: 'needle', path: root, limit: 10, truncated: false, discoveredFiles: [] },
    }, 'before-write')
    state.invalidateSearchPreflight()
    assert.deepEqual(state.beginSearchAction('grep', args, 'after-write'), { allowed: true })
    state.invalidateSearchPreflight()
    assert.deepEqual(state.beginSearchAction('grep', args, 'pending-before-write'), { allowed: true })
    state.invalidateSearchPreflight()
    assert.deepEqual(state.beginSearchAction('grep', args, 'after-pending-write'), { allowed: true })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.4: restored prior-turn searches are evidence, never preflight suppression', async () => {
  const root = await workspace()
  try {
    const previous = new ExplorationState(root)
    const args = { pattern: 'needle', path: '.', maxResults: 10 }
    previous.observeTool('grep', args, {
      search: { pattern: 'needle', path: root, limit: 10, truncated: false, discoveredFiles: [] },
    })
    const resumed = new ExplorationState(root)
    resumed.restore(previous.snapshot())
    assert.deepEqual(resumed.beginSearchAction('grep', args, 'new-turn'), { allowed: true })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.4: non-search tools are outside the preflight gate', async () => {
  const root = await workspace()
  try {
    const state = new ExplorationState(root)
    assert.deepEqual(state.beginSearchAction('read_file', { path: 'src/a.ts' }, 'read'), { allowed: true })
    assert.deepEqual(state.beginSearchAction('bash', { command: 'pwd' }, 'shell'), { allowed: true })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.4: allows a narrower grep retry when rendered output was byte-truncated', async () => {
  const root = await workspace()
  try {
    const state = new ExplorationState(root)
    const args = { pattern: 'needle', path: 'src', maxResults: 100, offset: 0 }
    assert.deepEqual(state.beginSearchAction('grep', args, 'large-output'), { allowed: true })
    state.observeTool('grep', args, {
      search: { pattern: 'needle', path: path.join(root, 'src'), limit: 100, truncated: false, outputTruncated: true, discoveredFiles: [] },
    }, 'large-output')
    assert.deepEqual(state.beginSearchAction('grep', { ...args, maxResults: 10 }, 'narrow-output'), { allowed: true })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.4: an in-flight result cannot repopulate the gate after a workspace mutation invalidated it', async () => {
  const root = await workspace()
  try {
    const state = new ExplorationState(root)
    const args = { pattern: 'needle', path: 'src', maxResults: 10 }
    assert.deepEqual(state.beginSearchAction('grep', args, 'search-in-flight'), { allowed: true })
    state.invalidateSearchPreflight()
    state.observeTool('grep', args, {
      search: { pattern: 'needle', path: path.join(root, 'src'), limit: 10, truncated: false, discoveredFiles: [] },
    }, 'search-in-flight')
    assert.deepEqual(state.beginSearchAction('grep', args, 'search-after-mutation'), { allowed: true })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('16D.4: glob duplicates use normalized path, pattern and hidden-mode identity', async () => {
  const root = await workspace()
  try {
    const state = new ExplorationState(root)
    const args = { pattern: '**/*.ts', path: 'src', hidden: false, maxResults: 25 }
    assert.deepEqual(state.beginSearchAction('glob', args, 'glob-1'), { allowed: true })
    state.observeTool('glob', args, {
      glob: { pattern: '**/*.ts', path: path.join(root, 'src'), limit: 25, truncated: false, discoveredFiles: [] },
    }, 'glob-1')
    const duplicate = state.beginSearchAction('glob', { ...args, path: path.join(root, 'src'), maxResults: 100 }, 'glob-2')
    assert.equal(duplicate.allowed, false)
    assert.deepEqual(state.beginSearchAction('glob', { ...args, hidden: true }, 'glob-hidden'), { allowed: true })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
