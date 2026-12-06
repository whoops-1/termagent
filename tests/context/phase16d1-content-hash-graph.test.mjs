import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, rename, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { buildRepositoryMap, invalidateRepositoryCache } from '../../dist/context/repository.js'

async function temp(prefix) { return mkdtemp(path.join(tmpdir(), prefix)) }
async function cleanup(root) {
  await invalidateRepositoryCache(root).catch(() => {})
  await rm(root, { recursive: true, force: true })
}

async function writeFixture(root) {
  await mkdir(path.join(root, 'src'), { recursive: true })
  await mkdir(path.join(root, 'lib'), { recursive: true })
  await writeFile(path.join(root, 'lib', 'auth.ts'), 'export function authenticateUser(token: string) { return token.length > 0 }\n')
  await writeFile(path.join(root, 'src', 'client.ts'), "import { authenticateUser } from '../lib/auth'\nexport function login(token: string) { return authenticateUser(token) }\n")
  await writeFile(path.join(root, 'src', 'unrelated.ts'), 'export function formatDate(value: string) { return value }\n')
}

test('16D.1: repository cache persists content hashes and a versioned graph snapshot', async () => {
  const root = await temp('termagent-16d1-snapshot-')
  await writeFixture(root)
  try {
    const first = await buildRepositoryMap(root)
    assert.equal(first.cache.graph, 'rebuilt')
    const cached = JSON.parse(await readFile(first.cache.path, 'utf8'))
    assert.equal(cached.version, 5)
    assert.equal(cached.graph.version, 2)
    assert.match(cached.graph.workspaceRevision, /^[a-f0-9]{64}$/)
    assert.ok(cached.graph.paths.includes('src/client.ts'))
    assert.ok(cached.graph.edges.some(edge => edge.from === 'src/client.ts' && edge.to === 'lib/auth.ts'))
    assert.match(cached.files.find(file => file.path === 'src/client.ts').contentHash, /^[a-f0-9]{64}$/)

    const second = await buildRepositoryMap(root)
    assert.equal(second.cache.graph, 'reused')
    assert.equal(second.cache.miss, 0)
    assert.equal(second.cache.contentHashHit, 0)
    assert.deepEqual(second.edges, first.edges)
  } finally {
    await cleanup(root)
  }
})

test('16D.1: identical content at a different path reuses the content-addressed analysis artifact', async () => {
  const root = await temp('termagent-16d1-artifact-')
  await mkdir(root, { recursive: true })
  const source = 'export function sharedSymbol(value: string) { return value.trim() }\n'
  await writeFile(path.join(root, 'a.ts'), source)
  await writeFile(path.join(root, 'b.ts'), source)
  try {
    const map = await buildRepositoryMap(root)
    assert.equal(map.cache.miss, 1)
    assert.equal(map.cache.contentHashHit, 1)
    const a = map.files.find(file => file.path === 'a.ts')
    const b = map.files.find(file => file.path === 'b.ts')
    assert.equal(a.contentHash, b.contentHash)
    assert.ok(a.symbols.some(symbol => symbol.name === 'sharedSymbol'))
    assert.ok(b.symbols.some(symbol => symbol.name === 'sharedSymbol'))
    const cached = JSON.parse(await readFile(map.cache.path, 'utf8'))
    assert.equal(Object.keys(cached.artifacts).length, 1)
    assert.equal(cached.files.find(file => file.path === 'b.ts').analysis.path, 'b.ts')
  } finally {
    await cleanup(root)
  }
})

test('16D.1: metadata-only change with identical bytes reuses analysis by content hash', async () => {
  const root = await temp('termagent-16d1-same-content-')
  await mkdir(root, { recursive: true })
  const file = path.join(root, 'same.ts')
  await writeFile(file, 'export function stillSame() { return 1 }\n')
  try {
    const first = await buildRepositoryMap(root)
    const original = await (await import('node:fs/promises')).stat(file)
    await utimes(file, original.atime, new Date(original.mtimeMs + 5000))
    const second = await buildRepositoryMap(root)
    assert.equal(second.cache.miss, 0)
    assert.equal(second.cache.contentHashHit, 1)
    assert.equal(second.cache.graph, 'reused')
    assert.equal(second.files[0].contentHash, first.files[0].contentHash)
  } finally {
    await cleanup(root)
  }
})

test('16D.1: changed source updates only affected outgoing graph edges', async () => {
  const root = await temp('termagent-16d1-incremental-')
  await writeFixture(root)
  await mkdir(path.join(root, 'lib'), { recursive: true })
  await writeFile(path.join(root, 'lib', 'format.ts'), 'export function formatDate(value: string) { return value }\n')
  try {
    const first = await buildRepositoryMap(root)
    assert.ok(first.edges.some(edge => edge.from === 'src/client.ts' && edge.to === 'lib/auth.ts'))

    await writeFile(path.join(root, 'src', 'client.ts'), "import { formatDate } from '../lib/format'\nexport function display(value: string) { return formatDate(value) }\n")
    const next = await buildRepositoryMap(root)
    assert.equal(next.cache.graph, 'incremental')
    assert.ok(!next.edges.some(edge => edge.from === 'src/client.ts' && edge.to === 'lib/auth.ts'))
    assert.ok(next.edges.some(edge => edge.from === 'src/client.ts' && edge.to === 'lib/format.ts'))
    assert.ok(next.edges.some(edge => edge.from === 'src/client.ts' && edge.to === 'lib/format.ts'))
    assert.equal(next.cache.miss, 1)
  } finally {
    await cleanup(root)
  }
})

test('16D.1: a newly added file resolves previously unresolved imports without rebuilding unrelated edges', async () => {
  const root = await temp('termagent-16d1-new-import-target-')
  await mkdir(path.join(root, 'src'), { recursive: true })
  await writeFile(path.join(root, 'src', 'caller.ts'), "import { lateBound } from '../lib/later'\nexport const run = () => lateBound()\n")
  await writeFile(path.join(root, 'src', 'other.ts'), 'export function stable() { return 1 }\n')
  try {
    const first = await buildRepositoryMap(root)
    assert.ok(!first.edges.some(edge => edge.from === 'src/caller.ts'))
    await mkdir(path.join(root, 'lib'), { recursive: true })
    await writeFile(path.join(root, 'lib', 'later.ts'), 'export function lateBound() { return 2 }\n')

    const next = await buildRepositoryMap(root)
    assert.equal(next.cache.graph, 'incremental')
    assert.ok(next.edges.some(edge => edge.from === 'src/caller.ts' && edge.to === 'lib/later.ts'))
  } finally {
    await cleanup(root)
  }
})

test('16D.1: deleting a dependency invalidates inbound edges even when importers are unchanged', async () => {
  const root = await temp('termagent-16d1-delete-target-')
  await writeFixture(root)
  try {
    const first = await buildRepositoryMap(root)
    assert.ok(first.edges.some(edge => edge.from === 'src/client.ts' && edge.to === 'lib/auth.ts'))
    await rm(path.join(root, 'lib', 'auth.ts'))
    const next = await buildRepositoryMap(root)
    assert.equal(next.cache.graph, 'incremental')
    assert.ok(!next.edges.some(edge => edge.to === 'lib/auth.ts'))
    assert.ok(next.files.some(file => file.path === 'src/client.ts'))
  } finally {
    await cleanup(root)
  }
})

test('16D.1: corrupted persisted graph is rejected and rebuilt safely', async () => {
  const root = await temp('termagent-16d1-corrupt-graph-')
  await writeFixture(root)
  try {
    const first = await buildRepositoryMap(root)
    const cache = JSON.parse(await readFile(first.cache.path, 'utf8'))
    cache.graph.edges = [{ from: 'missing.ts', to: 'lib/auth.ts', weight: 1, symbols: ['x'] }]
    await writeFile(first.cache.path, JSON.stringify(cache))

    const rebuilt = await buildRepositoryMap(root)
    assert.equal(rebuilt.cache.graph, 'rebuilt')
    assert.ok(rebuilt.edges.some(edge => edge.from === 'src/client.ts' && edge.to === 'lib/auth.ts'))
  } finally {
    await cleanup(root)
  }
})

test('16D.1: rename and move invalidation does not preserve edges to the former path', async () => {
  const root = await temp('termagent-16d1-move-')
  await writeFixture(root)
  try {
    const first = await buildRepositoryMap(root)
    assert.ok(first.edges.some(edge => edge.from === 'src/client.ts' && edge.to === 'lib/auth.ts'))
    await rename(path.join(root, 'lib', 'auth.ts'), path.join(root, 'lib', 'identity.ts'))
    const moved = await buildRepositoryMap(root)
    assert.equal(moved.cache.graph, 'incremental')
    assert.ok(!moved.edges.some(edge => edge.to === 'lib/auth.ts'))
    assert.ok(!moved.edges.some(edge => edge.from === 'src/client.ts'))
  } finally {
    await cleanup(root)
  }
})

test('16D.1: changing identifier document frequency recomputes every affected edge weight', async () => {
  const root = await temp('termagent-16d1-idf-')
  await mkdir(path.join(root, 'lib'), { recursive: true })
  await mkdir(path.join(root, 'src'), { recursive: true })
  await writeFile(path.join(root, 'lib', 'auth.ts'), 'export function authenticateUser(token: string) { return token.length > 0 }\n')
  await writeFile(path.join(root, 'src', 'client.ts'), "import { authenticateUser } from '../lib/auth'\nexport function login(token: string) { return authenticateUser(token) }\n")
  await writeFile(path.join(root, 'src', 'unrelated.ts'), 'export function stable() { return 1 }\n')
  try {
    const first = await buildRepositoryMap(root)
    const original = first.edges.find(edge => edge.from === 'src/client.ts' && edge.to === 'lib/auth.ts')
    assert.ok(original)

    // This new import adds authenticateUser to another file's document-frequency
    // set. The existing client edge must be recomputed using the new IDF value.
    await writeFile(path.join(root, 'src', 'another-client.ts'), "import { authenticateUser } from '../lib/auth'\n")
    const next = await buildRepositoryMap(root)
    const updated = next.edges.find(edge => edge.from === 'src/client.ts' && edge.to === 'lib/auth.ts')
    const newEdge = next.edges.find(edge => edge.from === 'src/another-client.ts' && edge.to === 'lib/auth.ts')
    assert.equal(next.cache.graph, 'incremental')
    assert.ok(updated)
    assert.ok(newEdge)
    assert.ok(updated.weight < original.weight, 'IDF should decrease as the identifier appears in more files')

    const expectedIdf = Math.log((next.files.length + 1) / 3) + 1
    const expectedClientWeight = 1.35 + 1.35 * expectedIdf * 0.75
    assert.ok(Math.abs(updated.weight - expectedClientWeight) < 1e-9, `expected ${expectedClientWeight}, received ${updated.weight}`)
  } finally {
    await cleanup(root)
  }
})

test('16D.1: malformed cached analyses are discarded instead of crashing repository mapping', async () => {
  const root = await temp('termagent-16d1-malformed-cache-')
  await writeFixture(root)
  try {
    const first = await buildRepositoryMap(root)
    const cached = JSON.parse(await readFile(first.cache.path, 'utf8'))
    const entry = cached.files.find(file => file.path === 'src/client.ts')
    entry.analysis.references = [null]
    await writeFile(first.cache.path, JSON.stringify(cached))

    const rebuilt = await buildRepositoryMap(root)
    assert.ok(rebuilt.files.some(file => file.path === 'src/client.ts' && file.symbols.length > 0))
    assert.ok(rebuilt.edges.some(edge => edge.from === 'src/client.ts' && edge.to === 'lib/auth.ts'))
  } finally {
    await cleanup(root)
  }
})

test('16D.1: incremental graph output matches a clean rebuild after mixed workspace changes', async () => {
  const root = await temp('termagent-16d1-differential-')
  await writeFixture(root)
  try {
    await buildRepositoryMap(root)
    await writeFile(path.join(root, 'lib', 'auth.ts'), 'export function verifyIdentity(token: string) { return token.length > 2 }\n')
    await writeFile(path.join(root, 'src', 'client.ts'), "import { verifyIdentity } from '../lib/auth'\nexport function login(token: string) { return verifyIdentity(token) }\n")
    await writeFile(path.join(root, 'src', 'new-client.ts'), "import { verifyIdentity } from '../lib/auth'\nexport const check = (token: string) => verifyIdentity(token)\n")
    await rm(path.join(root, 'src', 'unrelated.ts'))

    const incremental = await buildRepositoryMap(root)
    assert.equal(incremental.cache.graph, 'incremental')

    await invalidateRepositoryCache(root)
    const clean = await buildRepositoryMap(root)
    assert.equal(clean.cache.graph, 'rebuilt')
    assert.deepEqual(incremental.edges, clean.edges)
    assert.deepEqual(
      incremental.files.map(file => [file.path, file.structural]),
      clean.files.map(file => [file.path, file.structural]),
    )
  } finally {
    await cleanup(root)
  }
})
