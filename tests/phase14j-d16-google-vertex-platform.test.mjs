import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { GoogleVertexPlatformClient } from '../dist/providers/google-vertex-platform.js'
import { GeminiProvider } from '../dist/providers/gemini.js'
import { createProvider, getProviderDescriptor } from '../dist/providers/registry.js'
import { API_ROUTES, apiPath } from '../dist/protocol/api.js'
import { CLIENT_ROUTE_IDS, TermAgentClient } from '../dist/client/client.js'

const originalFetch = global.fetch
const originalPath = process.env.PATH
const originalHome = process.env.HOME

async function fakeGcloud(token = 'ya29.d16-platform-token') {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d16-gcloud-'))
  const executable = path.join(root, 'gcloud')
  await writeFile(executable, `#!/bin/sh\nprintf '%s' '${token}'\n`, { mode: 0o700 })
  await chmod(executable, 0o700)
  process.env.PATH = `${root}${path.delimiter}${originalPath || ''}`
  return { root, restore() { process.env.PATH = originalPath } }
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

function apiRequest(base, method, pathname, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? '' : JSON.stringify(body)
    const req = http.request(new URL(pathname, base), {
      method,
      headers: { 'content-type': 'application/json', ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}), ...headers },
    }, res => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: data }))
    })
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

function vertexConfig(overrides = {}) {
  const descriptor = getProviderDescriptor(overrides.descriptorId || 'google-vertex-gemini')
  return {
    descriptorId: descriptor.id,
    adapterId: descriptor.adapterId,
    protocol: descriptor.protocol,
    authMethod: 'cloud-identity',
    baseUrl: 'https://aiplatform.googleapis.com',
    model: 'gemini-2.5-flash',
    vertexProject: 'd16-google-project',
    vertexLocation: 'us-central1',
    resolveAuthToken: async signal => {
      if (signal?.aborted) throw signal.reason
      return 'ya29.d16-platform-token'
    },
    ...overrides,
  }
}

test('14J-D16 exposes typed Vertex platform routes to browser and terminal SDK clients', async () => {
  const routes = [
    ['provider-profile-vertex-embeddings.create', 'POST', '/api/v1/providers/profiles/:name/vertex/embeddings'],
    ['provider-profile-vertex-images.create', 'POST', '/api/v1/providers/profiles/:name/vertex/images'],
    ['provider-profile-vertex-control.execute', 'POST', '/api/v1/providers/profiles/:name/vertex/control'],
  ]
  routes.push(['provider-profile-vertex-image.get', 'GET', '/api/v1/providers/profiles/:name/vertex/images/:file'])
  for (const [id, method, pathName] of routes) {
    assert.deepEqual(API_ROUTES.find(route => route.id === id), { id, method, path: pathName })
    assert.ok(CLIENT_ROUTE_IDS.includes(id))
  }
  assert.equal(apiPath.googleVertexEmbeddings('vertex'), '/api/v1/providers/profiles/vertex/vertex/embeddings')
  assert.equal(apiPath.googleVertexImages('vertex'), '/api/v1/providers/profiles/vertex/vertex/images')
  assert.equal(apiPath.googleVertexControl('vertex'), '/api/v1/providers/profiles/vertex/vertex/control')

  const seen = []
  const client = new TermAgentClient({
    baseUrl: 'https://termagent.example', token: 'paired-token',
    fetch: async (url, options) => {
      seen.push({ url: String(url), method: options.method, body: JSON.parse(options.body), auth: options.headers.get('authorization') })
      return json({ model: 'gemini-embedding-001', dimensions: 2, embeddings: [[0.1, 0.2]] })
    },
  })
  const result = await client.googleVertexEmbeddings('vertex', { texts: ['Hello'] })
  assert.equal(result.dimensions, 2)
  assert.equal(seen[0].method, 'POST')
  assert.equal(seen[0].auth, 'Bearer paired-token')
})

test('14J-D16 discovers Model Garden publisher models with bounded cursor pagination and ADC headers', async () => {
  const pages = []
  global.fetch = async (url, options) => {
    const parsed = new URL(url)
    pages.push({ url: parsed, headers: options.headers })
    if (!parsed.searchParams.has('pageToken')) {
      return json({ publisherModels: [{ name: 'publishers/google/models/gemini-2.5-flash', versionId: '006', launchStage: 'GA', versionState: 'VERSION_STATE_STABLE', supportedActions: { deploy: {}, openGenie: {} }, displayName: 'Gemini 2.5 Flash', description: 'Fast model' }], nextPageToken: 'next-page' })
    }
    return json({ publisherModels: [{ name: 'publishers/google/models/imagen-4.0-generate-001', displayName: 'Imagen 4 Generate' }] })
  }
  try {
    const provider = new GeminiProvider(vertexConfig())
    const models = await provider.listModels(new AbortController().signal)
    assert.equal(pages.length, 2)
    assert.equal(pages[0].url.href.startsWith('https://us-central1-aiplatform.googleapis.com/v1beta1/publishers/google/models?'), true)
    assert.equal(pages[0].url.searchParams.has('listAllVersions'), false)
    assert.equal(pages[1].url.searchParams.get('pageToken'), 'next-page')
    assert.equal(pages[0].headers.authorization, 'Bearer ya29.d16-platform-token')
    assert.equal(pages[0].headers['x-goog-user-project'], 'd16-google-project')
    assert.deepEqual(models.map(item => item.id), ['gemini-2.5-flash', 'imagen-4.0-generate-001'])
    assert.equal(models[0].id.includes('@'), false)
    assert.equal(models[0].publisherVersionId, '006')
    assert.equal(models[0].launchStage, 'GA')
    assert.equal(models[0].versionState, 'VERSION_STATE_STABLE')
    assert.deepEqual(models[0].supportedActions, ['deploy', 'openGenie'])
    assert.equal(JSON.stringify(models).includes('ya29.'), false)
  } finally { global.fetch = originalFetch }
})

test('14J-D16 rejects repeated catalog cursors and ignores names outside the selected publisher', async () => {
  let calls = 0
  global.fetch = async url => {
    calls += 1
    const parsed = new URL(url)
    if (!parsed.searchParams.has('pageToken')) {
      return json({ publisherModels: [
        { name: 'publishers/anthropic/models/claude-sonnet-4-6', displayName: 'Wrong publisher' },
        { name: 'publishers/google/models/gemini-2.5-flash', displayName: 'Gemini Flash' },
      ], nextPageToken: 'same-cursor' })
    }
    return json({ publisherModels: [], nextPageToken: 'same-cursor' })
  }
  try {
    const client = new GoogleVertexPlatformClient(vertexConfig())
    await assert.rejects(client.listPublisherModels('google'), /repeated pagination token/)
    assert.equal(calls, 2)
  } finally { global.fetch = originalFetch }
})

test('14J-D16 uses Vertex predict embeddings for text models and embedContent for Gemini Embedding 2', async () => {
  const requests = []
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), body: JSON.parse(options.body), headers: options.headers })
    if (String(url).includes(':embedContent')) return json({ embedding: { values: [0.1, 0.2, 0.3] }, statistics: { tokenCount: 4, truncated: false } })
    return json({ predictions: [
      { embeddings: { values: [0.01, 0.02], statistics: { tokenCount: 2, truncated: false } } },
      { embeddings: { values: [0.03, 0.04], statistics: { tokenCount: 3, truncated: true } } },
    ] })
  }
  try {
    const client = new GoogleVertexPlatformClient(vertexConfig())
    const predicted = await client.embed({ texts: ['first', 'second'], model: 'text-embedding-005', outputDimensionality: 2, taskType: 'RETRIEVAL_DOCUMENT' })
    assert.equal(requests[0].url, 'https://us-central1-aiplatform.googleapis.com/v1/projects/d16-google-project/locations/us-central1/publishers/google/models/text-embedding-005:predict')
    assert.deepEqual(requests[0].body.instances, [{ content: 'first' }, { content: 'second' }])
    assert.equal(predicted.dimensions, 2)
    assert.deepEqual(predicted.embeddings, [[0.01, 0.02], [0.03, 0.04]])
    assert.deepEqual(predicted.statistics, [{ tokenCount: 2, truncated: false }, { tokenCount: 3, truncated: true }])

    const content = await client.embed({ texts: ['multimodal-ready text'], model: 'gemini-embedding-2', outputDimensionality: 3, taskType: 'RETRIEVAL_QUERY' })
    assert.equal(requests[1].url.endsWith('/models/gemini-embedding-2:embedContent'), true)
    assert.deepEqual(requests[1].body.content, { role: 'user', parts: [{ text: 'multimodal-ready text' }] })
    assert.deepEqual(content.embeddings, [[0.1, 0.2, 0.3]])

    const multimodalBytes = Buffer.from('fixture-image').toString('base64')
    const audioBytes = Buffer.from('fixture-audio').toString('base64')
    const multimodal = await client.embed({
      texts: ['Describe this clip'], model: 'gemini-embedding-2',
      media: [
        { mimeType: 'image/png', data: multimodalBytes },
        { mimeType: 'audio/wav', data: audioBytes },
      ],
    })
    assert.deepEqual(requests[2].body.content.parts, [
      { text: 'Describe this clip' },
      { inlineData: { mimeType: 'image/png', data: multimodalBytes } },
      { inlineData: { mimeType: 'audio/wav', data: audioBytes } },
    ])
    assert.deepEqual(multimodal.embeddings, [[0.1, 0.2, 0.3]])
  } finally { global.fetch = originalFetch }
})

test('14J-D16 rejects invalid embedding inputs and response vectors', async () => {
  const client = new GoogleVertexPlatformClient(vertexConfig())
  await assert.rejects(client.embed({ texts: [] }), /between 1 and 250 texts/)
  await assert.rejects(client.embed({ texts: ['a'], outputDimensionality: 4096 }), /between 1 and 3072/)
  await assert.rejects(client.embed({ texts: ['a'], model: 'gemini-embedding-001', media: [{ mimeType: 'image/png', data: 'aGVsbG8=' }] }), /require Gemini Embedding 2/)
  await assert.rejects(client.embed({ texts: ['a'], model: 'gemini-embedding-2', media: [{ mimeType: 'application/x-executable', data: 'aGVsbG8=' }] }), /does not support media type/)
  global.fetch = async () => json({ predictions: [{ embeddings: { values: [0.1, 'not-a-number'] } }] })
  try { await assert.rejects(client.embed({ texts: ['hello'] }), /invalid embedding vector/) }
  finally { global.fetch = originalFetch }
})

test('14J-D16 generates Imagen output as validated binary data without returning base64', async () => {
  const requests = []
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), body: JSON.parse(options.body), headers: options.headers })
    return json({ predictions: [{ bytesBase64Encoded: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/xXcAAAAASUVORK5CYII=', mimeType: 'image/png', prompt: 'enhanced prompt' }] })
  }
  try {
    const client = new GoogleVertexPlatformClient(vertexConfig())
    const result = await client.generateImages({ prompt: 'A small blue robot', model: 'imagen-4.0-generate-001', sampleCount: 1, aspectRatio: '1:1' })
    assert.equal(requests[0].url, 'https://us-central1-aiplatform.googleapis.com/v1/projects/d16-google-project/locations/us-central1/publishers/google/models/imagen-4.0-generate-001:predict')
    assert.deepEqual(requests[0].body.instances, [{ prompt: 'A small blue robot' }])
    assert.equal(result.images[0].mimeType, 'image/png')
    assert.equal(result.images[0].bytes[0], 137)
    assert.equal(result.images[0].enhancedPrompt, 'enhanced prompt')
    await assert.rejects(client.generateImages({ prompt: 'x', sampleCount: 5 }), /between 1 and 4/)
    await assert.rejects(client.generateImages({ prompt: 'x', seed: -1, addWatermark: false }), /between 1 and 2147483647/)
    await assert.rejects(client.generateImages({ prompt: 'x', addWatermark: 'false' }), /addWatermark must be a boolean/)
    await assert.rejects(client.generateImages({ prompt: 'x', aspectRatio: '2:1' }), /aspectRatio is not supported/)
    global.fetch = async () => new Response(JSON.stringify({ predictions: [] }), { headers: { 'content-type': 'application/json', 'content-length': String(17 * 1024 * 1024) } })
    await assert.rejects(client.generateImages({ prompt: 'large response fixture' }), /unexpected prediction count/)
  } finally { global.fetch = originalFetch }
})

test('14J-D16 exposes endpoint, deployment, model, tuning-job, operation and Model Garden lifecycle operations', async () => {
  const requests = []
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), method: options.method, body: options.body ? JSON.parse(options.body) : undefined })
    return json({ name: 'projects/d16-google-project/locations/us-central1/operations/op-1', done: false })
  }
  try {
    const client = new GoogleVertexPlatformClient(vertexConfig())
    await client.listEndpoints()
    await client.getEndpoint('endpoint-1')
    await client.createEndpoint({ displayName: 'Test endpoint', endpointId: 'test-endpoint' })
    await client.patchEndpoint('endpoint-1', { displayName: 'Updated endpoint' })
    await client.deployModel('endpoint-1', { deployedModel: { model: 'projects/d16-google-project/locations/us-central1/models/tuned-model' } })
    await client.undeployModel('endpoint-1', { deployedModelId: '123' })
    await client.mutateDeployedModel('endpoint-1', { deployedModel: { id: '123', dedicatedResources: { minReplicaCount: 1, maxReplicaCount: 3 } }, updateMask: 'dedicatedResources.minReplicaCount,dedicatedResources.maxReplicaCount' })
    await client.deleteEndpoint('endpoint-1')
    await client.listModels()
    await client.getModel('tuned-model')
    await client.getModel('tuned-model@2')
    await client.deleteModel('tuned-model')
    await client.listTuningJobs()
    await client.createTuningJob({ baseModel: 'gemini-2.5-flash', tunedModelDisplayName: 'Tuned flash', supervisedTuningSpec: { trainingDatasetUri: 'gs://d16-datasets/train.jsonl' } })
    await client.getTuningJob('tuning-job-1')
    await client.cancelTuningJob('tuning-job-1')
    await client.rebaseTunedModel({ tunedModelRef: { tunedModel: 'projects/d16-google-project/locations/us-central1/models/tuned-model@1' }, deployToSameEndpoint: false, artifactDestination: { outputUriPrefix: 'gs://d16-artifacts/rebases' } })
    await client.getOperation('projects/d16-google-project/locations/us-central1/operations/op-1')
    await client.getPublisherModel('llama-3.3-70b-instruct-maas')
    await client.checkModelEula('llama-3.3-70b-instruct-maas')
    await client.acceptModelEula('llama-3.3-70b-instruct-maas')
    await client.enablePublisherModel('llama-3.3-70b-instruct-maas')
    await client.getIamPolicy('projects/d16-google-project/locations/us-central1/endpoints/endpoint-1', 3)
    await client.testIamPermissions('projects/d16-google-project/locations/us-central1/endpoints/endpoint-1', ['aiplatform.endpoints.get'])
    assert.equal(requests[0].url, 'https://us-central1-aiplatform.googleapis.com/v1/projects/d16-google-project/locations/us-central1/endpoints?pageSize=100')
    const createEndpoint = requests.find(item => item.method === 'POST' && item.url.endsWith('/endpoints?endpointId=test-endpoint'))
    assert.ok(createEndpoint)
    assert.equal(requests.some(item => item.url.endsWith('/endpoints/endpoint-1:patch')), false)
    assert.equal(requests.some(item => item.url.includes('/endpoints/endpoint-1?updateMask=displayName') && item.method === 'PATCH'), true)
    assert.equal(requests.some(item => item.url.endsWith('/endpoints/endpoint-1:deployModel')), true)
    const mutation = requests.find(item => item.url.endsWith('/endpoints/endpoint-1:mutateDeployedModel'))
    assert.equal(mutation.body.updateMask, 'dedicatedResources.minReplicaCount,dedicatedResources.maxReplicaCount')
    assert.equal(requests.some(item => item.url.endsWith('/tuningJobs:rebaseTunedModel') && item.body.artifactDestination.outputUriPrefix === 'gs://d16-artifacts/rebases/'), true)
    assert.equal(requests.some(item => item.method === 'DELETE' && item.url.endsWith('/endpoints/endpoint-1')), true)
    assert.equal(requests.some(item => item.url.endsWith('/publishers/google/models/llama-3.3-70b-instruct-maas')), true)
    assert.equal(requests.some(item => item.url.endsWith('/endpoints/endpoint-1:getIamPolicy')), true)
    assert.equal(requests.some(item => item.url.includes('/tuningJobs') && item.method === 'POST'), true)
    assert.equal(requests.some(item => item.url.endsWith('/modelGardenEula:accept')), true)
    assert.equal(requests.some(item => item.url.endsWith('/models/llama-3.3-70b-instruct-maas:enableModel')), true)
    assert.equal(requests.at(-1).url.endsWith('/endpoints/endpoint-1:testIamPermissions'), true)
    assert.equal(JSON.stringify(requests).includes('ya29.'), false)
  } finally { global.fetch = originalFetch }
})

test('14J-D16 validates project-scoped resources and mutation payloads before network access', async () => {
  const requests = []
  global.fetch = async url => { requests.push(String(url)); return json({}) }
  try {
    const client = new GoogleVertexPlatformClient(vertexConfig())
    await assert.rejects(client.getOperation('projects/other-project/locations/us-central1/operations/x'), /configured Vertex project and location/)
    await assert.rejects(client.getEndpoint('../other'), /unsupported characters/)
    await assert.rejects(client.getEndpoint('projects/d16-google-project/locations/us-central1/endpoints/../other'), /unsupported characters/)
    await assert.rejects(client.getPublisherModel('publishers/anthropic/models/claude-sonnet-4-6'), /must belong to the google publisher/)
    await assert.rejects(client.getIamPolicy('projects/d16-google-project/locations/europe-west4/endpoints/endpoint-1'), /configured Vertex location/)
    await assert.rejects(client.patchEndpoint('endpoint-1', { unexpected: true }), /unsupported fields/)
    await assert.rejects(client.deployModel('endpoint-1', { deployedModel: { model: 'projects/other-project/locations/us-central1/models/model-1' } }), /configured Vertex project and location/)
    await assert.rejects(client.createEndpoint({ displayName: 'bad', iamPolicy: {} }), /unsupported fields/)
    await assert.rejects(client.createTuningJob({ baseModel: 'gemini-2.5-flash', supervisedTuningSpec: { trainingDatasetUri: 'projects/other-project/locations/us-central1/datasets/dataset-1' } }), /configured Vertex project and location/)
    await assert.rejects(client.createTuningJob({ baseModel: 'gemini-2.5-flash', supervisedTuningSpec: { trainingDatasetUri: 'file:///etc/passwd' } }), /gs:\/\//)
    await assert.rejects(client.testIamPermissions('projects/other/locations/us/endpoints/x', ['aiplatform.endpoints.get']), /configured Vertex project/)
    await assert.rejects(client.createEndpoint({ displayName: 'bad', endpointId: 42 }), /endpointId must be a string/)
    await assert.rejects(client.undeployModel('endpoint-1', { deployedModelId: 42 }), /deployedModelId must be a string/)
    await assert.rejects(client.mutateDeployedModel('endpoint-1', { deployedModel: { id: '123', dedicatedResources: { maxReplicaCount: -1 } }, updateMask: 'dedicatedResources.maxReplicaCount' }), /integer between 0 and 10000/)
    await assert.rejects(client.mutateDeployedModel('endpoint-1', { deployedModel: { id: '123' }, updateMask: 'model' }), /updateMask contains a field/)
    await assert.rejects(client.mutateDeployedModel('endpoint-1', { deployedModel: { id: '123' }, updateMask: 'dedicatedResources.minReplicaCount' }), /has no value in deployedModel/)
    await assert.rejects(client.rebaseTunedModel({ tunedModelRef: { tunedModel: 'projects/other/locations/us-central1/models/tuned-model@1' } }), /configured Vertex project and location/)
    await assert.rejects(client.rebaseTunedModel({ tunedModelRef: { tunedModel: 'projects/d16-google-project/locations/us-central1/models/tuned-model@1', tuningJob: 'projects/d16-google-project/locations/us-central1/tuningJobs/job-1' } }), /exactly one supported/)
    await assert.rejects(client.embed({ texts: ['hello'], autoTruncate: 'false' }), /autoTruncate must be a boolean/)
    assert.equal(requests.length, 0)
  } finally { global.fetch = originalFetch }
})

test('14J-D16 provider discovery method identifies the separate Model Garden publisher catalog', async () => {
  const fake = await fakeGcloud()
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d16-workspace-'))
  const home = path.join(root, 'home')
  const cwd = path.join(root, 'workspace')
  await mkdir(home, { recursive: true })
  await mkdir(path.join(cwd, '.termagent'), { recursive: true })
  await writeFile(path.join(cwd, '.termagent', 'config.json'), JSON.stringify({ approvals: 'auto' }))
  const keys = ['HOME', 'TERMAGENT_BASE_URL', 'TERMAGENT_API_KEY', 'TERMAGENT_MODEL', 'TERMAGENT_APPROVALS']
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]))
  global.fetch = async () => json({ publisherModels: [{ name: 'publishers/google/models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' }] })
  let runtime
  try {
    process.env.HOME = home
    process.env.TERMAGENT_BASE_URL = 'http://127.0.0.1:9'
    process.env.TERMAGENT_API_KEY = 'd16-runtime-test-key'
    process.env.TERMAGENT_MODEL = 'd16-runtime-model'
    process.env.TERMAGENT_APPROVALS = 'auto'
    const { createRuntime } = await import('../dist/server/runtime.js')
    runtime = await createRuntime(cwd)
    const { createApi } = await import('../dist/server/api.js')
    const api = createApi(runtime)
    await api.saveProviderProfile({
      name: 'vertex-discovery', provider: 'google', model: 'gemini-2.5-flash',
      descriptorId: 'google-vertex-gemini', adapterId: 'gemini', baseUrl: 'https://aiplatform.googleapis.com',
      authMethod: 'cloud-identity', vertexProject: 'd16-google-project', vertexLocation: 'us-central1',
    })
    const result = await api.discoverProviderModels('vertex-discovery', new AbortController().signal, true)
    assert.equal(result.discoveryMethod, 'google-vertex-publisher')
    assert.equal(result.models[0].id, 'gemini-2.5-flash')
  } finally {
    if (runtime) await runtime.close()
    for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value
    global.fetch = originalFetch
    fake.restore()
    await rm(fake.root, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
  }
})

test('14J-D16 authenticated HTTP flow exposes embeddings, Imagen files and Vertex control-plane operations', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d16-http-'))
  const home = path.join(root, 'home')
  const cwd = path.join(root, 'workspace')
  await mkdir(home, { recursive: true })
  await mkdir(path.join(cwd, '.termagent'), { recursive: true })
  await writeFile(path.join(cwd, '.termagent', 'config.json'), JSON.stringify({ approvals: 'auto' }))
  const keys = ['HOME', 'TERMAGENT_BASE_URL', 'TERMAGENT_API_KEY', 'TERMAGENT_MODEL', 'TERMAGENT_APPROVALS']
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]))
  const fake = await fakeGcloud()
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/xXcAAAAASUVORK5CYII='
  const seen = []
  let runtime
  let server
  try {
    process.env.HOME = home
    process.env.TERMAGENT_BASE_URL = 'http://127.0.0.1:9'
    process.env.TERMAGENT_API_KEY = 'd16-http-runtime-key'
    process.env.TERMAGENT_MODEL = 'd16-http-runtime-model'
    process.env.TERMAGENT_APPROVALS = 'auto'
    global.fetch = async (url, options) => {
      const href = String(url)
      seen.push({ url: href, method: options.method, headers: options.headers })
      if (href.includes(':embedContent')) return json({ embedding: { values: [0.25, 0.5, 0.75] }, statistics: { tokenCount: 7 } })
      if (href.includes('imagen-4.0-generate-001:predict')) return json({ predictions: [{ bytesBase64Encoded: png, mimeType: 'image/png', prompt: 'A tiny red fox' }] })
      if (href.endsWith('/endpoints?pageSize=100')) return json({ endpoints: [{ name: 'projects/d16-google-project/locations/us-central1/endpoints/endpoint-1' }] })
      if (href.endsWith('/endpoints/endpoint-1:mutateDeployedModel')) return json({ name: 'projects/d16-google-project/locations/us-central1/operations/mutate-1', done: false })
      if (href.endsWith('/tuningJobs:rebaseTunedModel')) return json({ name: 'projects/d16-google-project/locations/us-central1/operations/rebase-1', done: false })
      return json({ name: 'projects/d16-google-project/locations/us-central1/operations/op-1', done: false })
    }
    const { createRuntime } = await import('../dist/server/runtime.js')
    const { startServer } = await import('../dist/server/http.js')
    runtime = await createRuntime(cwd)
    server = await startServer(runtime, { host: '127.0.0.1', port: 0, token: 'd16-vertex-http-token' })
    const base = `http://127.0.0.1:${server.address().port}`
    const auth = { authorization: 'Bearer d16-vertex-http-token' }
    const saved = await apiRequest(base, 'POST', '/api/v1/providers/profiles', {
      name: 'vertex-platform', provider: 'google', model: 'gemini-embedding-2',
      descriptorId: 'google-vertex-gemini', adapterId: 'gemini',
      baseUrl: 'https://aiplatform.googleapis.com', authMethod: 'cloud-identity',
      vertexProject: 'd16-google-project', vertexLocation: 'us-central1',
    }, auth)
    assert.equal(saved.status, 200, saved.body)

    const embedded = await apiRequest(base, 'POST', '/api/v1/providers/profiles/vertex-platform/vertex/embeddings', {
      texts: ['a small cat'], model: 'gemini-embedding-2',
      media: [{ mimeType: 'image/png', data: Buffer.from('cat image').toString('base64') }],
    }, auth)
    assert.equal(embedded.status, 200, embedded.body)
    assert.deepEqual(JSON.parse(embedded.body).embeddings, [[0.25, 0.5, 0.75]])

    const generated = await apiRequest(base, 'POST', '/api/v1/providers/profiles/vertex-platform/vertex/images', {
      prompt: 'A tiny red fox', model: 'imagen-4.0-generate-001', sampleCount: 1,
    }, auth)
    assert.equal(generated.status, 200, generated.body)
    const imageResult = JSON.parse(generated.body)
    assert.equal(imageResult.images.length, 1)
    assert.equal(imageResult.images[0].path.startsWith('.termagent/generated/vertex/imagen-'), true)
    assert.equal(generated.body.includes(png), false)
    const filename = path.basename(imageResult.images[0].path)
    const image = await apiRequest(base, 'GET', `/api/v1/providers/profiles/vertex-platform/vertex/images/${filename}`, null, auth)
    assert.equal(image.status, 200, image.body.length > 0)

    const inventory = await apiRequest(base, 'POST', '/api/v1/providers/profiles/vertex-platform/vertex/control', { operation: 'endpoints.list' }, auth)
    assert.equal(inventory.status, 200, inventory.body)
    assert.equal(JSON.parse(inventory.body).endpoints[0].name.endsWith('/endpoint-1'), true)
    const mutated = await apiRequest(base, 'POST', '/api/v1/providers/profiles/vertex-platform/vertex/control', {
      operation: 'endpoints.mutateDeployedModel', resourceId: 'endpoint-1',
      payload: { deployedModel: { id: '123', dedicatedResources: { minReplicaCount: 1 } }, updateMask: 'dedicatedResources.minReplicaCount' },
    }, auth)
    assert.equal(mutated.status, 200, mutated.body)
    const rebased = await apiRequest(base, 'POST', '/api/v1/providers/profiles/vertex-platform/vertex/control', {
      operation: 'tuningJobs.rebase',
      payload: { tunedModelRef: { tunedModel: 'projects/d16-google-project/locations/us-central1/models/tuned-model@1' }, deployToSameEndpoint: false },
    }, auth)
    assert.equal(rebased.status, 200, rebased.body)
    const badResource = await apiRequest(base, 'POST', '/api/v1/providers/profiles/vertex-platform/vertex/control', {
      operation: 'endpoints.deploy', resourceId: 'endpoint-1',
      payload: { deployedModel: { model: 'projects/attacker-project/locations/us-central1/models/model-1' } },
    }, auth)
    assert.equal(badResource.status, 400, badResource.body)

    const configText = await readFile(path.join(cwd, '.termagent', 'config.json'), 'utf8')
    assert.equal(configText.includes('ya29.d16-platform-token'), false)
    assert.equal(seen.every(item => item.headers.authorization === 'Bearer ya29.d16-platform-token'), true)
  } finally {
    global.fetch = originalFetch
    if (server) await new Promise(resolve => server.close(resolve))
    if (runtime) await runtime.close()
    for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value
    fake.restore()
    await rm(fake.root, { recursive: true, force: true })
    await rm(root, { recursive: true, force: true })
  }
})
