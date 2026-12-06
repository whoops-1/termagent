import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const ENV_KEYS = ['HOME', 'TERMAGENT_PROVIDER', 'TERMAGENT_MODEL', 'TERMAGENT_BASE_URL', 'TERMAGENT_API_KEY', 'TERMAGENT_APPROVALS', 'TERMAGENT_TASK_ROOT', 'TERMAGENT_SESSION_ROOT']
const saveEnv = () => Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]))
const restoreEnv = previous => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

test('14J-C daemon parent prompt resolves custom-agent override once and rejects unknown model targets', async () => {
  const previous = saveEnv()
  const previousFetch = global.fetch
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jc-parent-route-'))
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jc-parent-home-'))
  let runtime
  const requests = []
  try {
    await mkdir(path.join(root, '.termagent'), { recursive: true })
    await writeFile(path.join(root, '.termagent', 'config.json'), JSON.stringify({
      provider: 'openai-compatible',
      model: 'base-model',
      baseUrl: 'https://base.example/v1',
      approvals: 'auto',
      maxToolRounds: 1,
      providers: {
        reviewer: { provider: 'openai-compatible', model: 'review-model', baseUrl: 'https://review.example/v1' },
        planner: { provider: 'anthropic', model: 'planner-model', baseUrl: 'https://planner.example/v1' },
      },
      routing: { planning: 'planner' },
    }))
    process.env.HOME = home
    process.env.TERMAGENT_TASK_ROOT = path.join(home, '.termagent', 'tasks')
    process.env.TERMAGENT_SESSION_ROOT = path.join(home, '.termagent', 'sessions')
    for (const key of ['TERMAGENT_PROVIDER', 'TERMAGENT_MODEL', 'TERMAGENT_BASE_URL', 'TERMAGENT_API_KEY', 'TERMAGENT_APPROVALS']) delete process.env[key]

    global.fetch = async (url, options) => {
      requests.push({ url: String(url), body: JSON.parse(options.body) })
      const frames = [
        { choices: [{ delta: { content: 'routed response' } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] },
      ]
      const payload = `${frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('')}data: [DONE]\n\n`
      return new Response(payload, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }

    const { createRuntime } = await import('../dist/server/runtime.js')
    runtime = await createRuntime(root)
    const session = await runtime.store.create(root, 'base-model')
    await runtime.runPrompt(session.id, [], 'Review the current implementation.', {
      mode: 'plan',
      customAgent: { name: 'reviewer', model: 'reviewer', mode: 'primary', prompt: 'Review carefully.' },
    })

    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, 'https://review.example/v1/chat/completions')
    assert.equal(requests[0].body.model, 'review-model')
    const loaded = await runtime.store.load(session.id)
    const routeEvent = loaded.events.find(event => event.type === 'provider.turn' && event.data?.providerRouteSource)
    assert.ok(routeEvent)
    assert.equal(routeEvent.data.providerRouteSource, 'explicit')
    assert.equal(routeEvent.data.providerRouteModel, 'review-model')

    const invalidSession = await runtime.store.create(root, 'base-model')
    await assert.rejects(() => runtime.runPrompt(invalidSession.id, [], 'Should not dispatch.', {
      customAgent: { name: 'broken-agent', model: 'missing-profile', mode: 'primary', prompt: '' },
    }), /custom agent broken-agent references unknown provider profile\/model/)
    assert.equal(requests.length, 1)
  } finally {
    global.fetch = previousFetch
    if (runtime) await runtime.close()
    restoreEnv(previous)
    await rm(root, { recursive: true, force: true })
    await rm(home, { recursive: true, force: true })
  }
})
