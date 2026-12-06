import test from 'node:test'
import assert from 'node:assert/strict'

const mockProvider = (id, model, config) => ({ id, model, config, async *stream() { yield { type: 'done' } } })

test('14J-C resolves a stable immutable route identity without retaining credential material', async () => {
  const { childProviderSnapshot } = await import('../dist/tasks/task-provider.js')
  const secret = 'never-persist-this-provider-secret'
  const selected = childProviderSnapshot(mockProvider('openai-compatible', 'model-a', {
    provider: 'deepseek', providerId: 'deepseek', vendorId: 'deepseek', adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions', descriptorId: 'openai-compatible', authMethod: 'api-key',
    accountId: 'account-main', credentialRef: 'credential-main',
    baseUrl: 'https://gateway.example/v1', model: 'model-a', apiKey: secret,
    contextWindow: 64000, maxOutputTokens: 8192, capabilities: { tools: true, reasoning: true },
    capabilityProvenance: { source: 'catalog', observedAt: 123 },
  }))

  assert.equal(selected.credential, secret)
  assert.equal(selected.route.providerId, 'deepseek')
  assert.equal(selected.route.adapterId, 'openai-compatible')
  assert.equal(selected.route.protocol, 'openai-chat-completions')
  assert.equal(selected.route.accountId, 'account-main')
  assert.equal(selected.route.model, 'model-a')
  assert.match(selected.route.id, /^[a-f0-9]{64}$/)
  assert.equal(Object.isFrozen(selected.route), true)
  assert.equal(Object.isFrozen(selected.route.capabilities), true)
  assert.equal(JSON.stringify(selected.route).includes(secret), false)
  assert.equal(JSON.stringify(selected.config).includes(secret), false)
})

test('14J-C route identity is stable for credential rotation but changes for route/capability changes', async () => {
  const { createProviderRouteSnapshot } = await import('../dist/providers/route.js')
  const base = {
    provider: 'deepseek', providerId: 'deepseek', adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions', accountId: 'main', credentialRef: 'credential-1',
    baseUrl: 'https://gateway.example/v1', model: 'model-a', apiKey: 'secret-one',
    contextWindow: 64000, capabilities: { tools: true },
  }
  const provider = mockProvider('openai-compatible', 'model-a', base)
  const first = createProviderRouteSnapshot(provider, base)
  const rotatedSecret = { ...base, apiKey: 'secret-two' }
  const rotated = createProviderRouteSnapshot(mockProvider('openai-compatible', 'model-a', rotatedSecret), rotatedSecret)
  assert.equal(first.id, rotated.id)
  assert.notEqual(first.id, createProviderRouteSnapshot(mockProvider('openai-compatible', 'model-b', { ...base, model: 'model-b' }), { ...base, model: 'model-b' }).id)
  assert.notEqual(first.id, createProviderRouteSnapshot(provider, { ...base, accountId: 'other' }).id)
  assert.notEqual(first.id, createProviderRouteSnapshot(provider, { ...base, capabilities: { tools: false } }).id)
  assert.notEqual(first.id, createProviderRouteSnapshot(provider, { ...base, baseUrl: 'https://other.example/v1' }).id)
})

test('14J-C child route resolution snapshots the selected subagent role, not the router primary', async () => {
  const { childProviderSnapshot } = await import('../dist/tasks/task-provider.js')
  const { ProviderRouter } = await import('../dist/providers/router.js')
  const primary = mockProvider('openai-compatible', 'main-model', {
    provider: 'openai-compatible', adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
    model: 'main-model', baseUrl: 'https://primary.example/v1',
  })
  const child = mockProvider('anthropic', 'child-model', {
    provider: 'anthropic', adapterId: 'anthropic', protocol: 'anthropic-messages',
    model: 'child-model', baseUrl: 'https://child.example/v1', accountId: 'child-account',
  })
  const snapshot = childProviderSnapshot(new ProviderRouter([primary], undefined, { subagent: [child] }))
  assert.equal(snapshot.route.adapterId, 'anthropic')
  assert.equal(snapshot.route.protocol, 'anthropic-messages')
  assert.equal(snapshot.route.model, 'child-model')
  assert.equal(snapshot.route.endpoint, 'https://child.example/v1')
})

test('14J-C route snapshots reject tampering before a worker can use a different provider route', async () => {
  const { assertProviderRouteMatches, assertProviderRouteSnapshotIntegrity, createProviderRouteSnapshot } = await import('../dist/providers/route.js')
  const { createProvider } = await import('../dist/providers/registry.js')
  const config = { provider: 'openai-compatible', model: 'model-a', baseUrl: 'https://api.example/v1' }
  const provider = createProvider(config)
  const route = createProviderRouteSnapshot(provider, config)
  assert.doesNotThrow(() => assertProviderRouteMatches(route, provider, config))
  assert.throws(() => assertProviderRouteSnapshotIntegrity({ ...route, endpoint: 'https://tampered.example/v1' }), /integrity check failed/)
  const changedProvider = createProvider({ ...config, model: 'model-b' })
  assert.throws(() => assertProviderRouteMatches(route, changedProvider, { ...config, model: 'model-b' }), /Provider route snapshot mismatch/)
})

test('14J-C TaskManager persists the route snapshot while keeping the API key out of durable task state', async () => {
  const { promises: fs } = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { TaskManager } = await import('../dist/tasks/manager.js')
  const { childProviderSnapshot } = await import('../dist/tasks/task-provider.js')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-14jc-route-'))
  const secret = 'route-persistence-secret-must-not-hit-disk'
  try {
    const snapshot = childProviderSnapshot(mockProvider('openai-compatible', 'model-a', {
      provider: 'openai-compatible', adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
      model: 'model-a', baseUrl: 'https://api.example/v1', apiKey: secret, accountId: 'account-a',
    }))
    const manager = new TaskManager(path.join(root, 'tasks'), false, path.join(root, 'sessions'))
    const task = await manager.createAgent('route persistence', root, snapshot.config, ['.'], 'parent', {
      providerCredential: snapshot.credential,
      providerRoute: snapshot.route,
    })
    const persisted = await fs.readFile(path.join(root, 'tasks', `${task.id}.json`), 'utf8')
    assert.equal(task.providerRoute.id, snapshot.route.id)
    assert.equal(JSON.parse(persisted).providerRoute.id, snapshot.route.id)
    assert.equal(persisted.includes(secret), false)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14J-C canonical resolver applies explicit, role, smart and default routing priority', async () => {
  const { ProviderRouter } = await import('../dist/providers/router.js')
  const make = (id, model, overrides = {}) => mockProvider(id, model, {
    provider: id, adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
    baseUrl: `https://${id}.example/v1`, model, ...overrides,
  })
  const base = make('base', 'base-model')
  const planning = make('planning', 'planning-model')
  const simple = make('simple', 'simple-model')
  const strong = make('strong', 'strong-model')
  const explicit = make('explicit', 'explicit-model')
  const router = new ProviderRouter([base], undefined, {
    planning: [planning], simple: [simple], strong: [strong],
  }, { enabled: true, simpleModel: 'simple-model', strongModel: 'strong-model' })

  const roleRoute = router.resolveRoute({ role: 'planning', userText: 'write a plan', turnNumber: 4 })
  assert.equal(roleRoute.source, 'role')
  assert.equal(roleRoute.candidates[0].provider.id, 'planning')
  assert.equal(roleRoute.candidates[1].provider.id, 'base')

  const smartRoute = router.resolveRoute({ role: 'build', userText: 'hi', turnNumber: 2 })
  assert.equal(smartRoute.source, 'smart')
  assert.equal(smartRoute.decision?.complexity, 'simple')
  assert.equal(smartRoute.candidates[0].provider.id, 'simple')

  const defaultRoute = router.resolveRoute({ role: 'explore', userText: 'hi', turnNumber: 2 })
  assert.equal(defaultRoute.source, 'default')
  assert.equal(defaultRoute.candidates[0].provider.id, 'base')

  const explicitRoute = router.resolveRoute({ role: 'planning', userText: 'architect a system', turnNumber: 4, explicitProvider: explicit })
  assert.equal(explicitRoute.source, 'explicit')
  assert.equal(explicitRoute.candidates[0].provider.id, 'explicit')
  assert.equal(explicitRoute.candidates[1].provider.id, 'base')
})

test('14J-C route deduplication distinguishes accounts and protocol adapters', async () => {
  const { ProviderRouter } = await import('../dist/providers/router.js')
  const provider = (id, overrides = {}) => mockProvider('same-adapter', 'same-model', {
    provider: 'same-vendor', adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
    baseUrl: 'https://gateway.example/v1', model: 'same-model', ...overrides,
  })
  const first = provider('first', { accountId: 'account-a', credentialRef: 'credential-a' })
  const second = provider('second', { accountId: 'account-b', credentialRef: 'credential-b' })
  const router = new ProviderRouter([first, second])
  const plan = router.resolveRoute({ role: 'default' })
  assert.equal(plan.candidates.length, 2)
  assert.notEqual(plan.candidates[0].route.id, plan.candidates[1].route.id)

  const alternateProtocol = provider('alternate', {
    accountId: 'account-a', credentialRef: 'credential-a',
    adapterId: 'anthropic', protocol: 'anthropic-messages',
  })
  const mixed = new ProviderRouter([first, alternateProtocol]).resolveRoute()
  assert.equal(mixed.candidates.length, 2)
  assert.notEqual(mixed.candidates[0].identity, mixed.candidates[1].identity)
})

test('14J-C per-run execution pins a route across shared router mutations and reports fallback selection', async () => {
  const { ProviderRouter } = await import('../dist/providers/router.js')
  const provider = (id, model, config, stream) => ({ id, model, config, async *stream() { yield* stream() } })
  const down = provider('base', 'base-model', {
    provider: 'base', adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
    baseUrl: 'https://base.example/v1', model: 'base-model',
  }, async function* () { throw new Error('network unavailable') })
  const planning = mockProvider('planning', 'planning-model', {
    provider: 'planning', adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
    baseUrl: 'https://planning.example/v1', model: 'planning-model',
  })
  const router = new ProviderRouter([down], undefined, { planning: [planning] })
  const buildRun = router.createExecution({ role: 'default', userText: 'ordinary', turnNumber: 2 })
  const planningRun = router.createExecution({ role: 'planning', userText: 'design', turnNumber: 2 })

  router.setRole('planning')
  router.setTurnContext({ userText: 'architect a distributed system', turnNumber: 3 })
  assert.equal(buildRun.getActiveConfig().model, 'base-model')
  assert.equal(planningRun.getActiveConfig().model, 'planning-model')

  assert.equal(buildRun.getActiveConfig().model, 'base-model')
  assert.equal(buildRun.getRouteResolution().candidateIndex, 0)

  const fallbackPrimary = provider('primary', 'primary-model', {
    provider: 'primary', adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
    baseUrl: 'https://primary.example/v1', model: 'primary-model',
  }, async function* () { throw new Error('network unavailable') })
  const backup = mockProvider('backup', 'backup-model', {
    provider: 'backup', adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
    baseUrl: 'https://backup.example/v1', model: 'backup-model',
  })
  const fallbackRouter = new ProviderRouter([fallbackPrimary, backup])
  const run = fallbackRouter.createExecution({ role: 'default' })
  for await (const _event of run.stream([], [], new AbortController().signal)) {}
  assert.equal(run.getActiveConfig().model, 'backup-model')
  assert.equal(run.getRouteResolution().candidateIndex, 1)
  assert.equal(run.getRouteResolution().providerId, 'backup')
})

test('14J-C route metadata is deeply immutable and endpoints cannot carry credentials', async () => {
  const { createProviderRouteSnapshot } = await import('../dist/providers/route.js')
  const provider = mockProvider('openai-compatible', 'model-a', {
    provider: 'vendor', adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
    baseUrl: 'https://gateway.example/v1', model: 'model-a',
    capabilities: { modalities: ['text', { name: 'image', features: ['input'] }] },
  })
  const route = createProviderRouteSnapshot(provider, provider.config)
  assert.equal(Object.isFrozen(route.capabilities.modalities), true)
  assert.equal(Object.isFrozen(route.capabilities.modalities[1]), true)
  assert.equal(Object.isFrozen(route.capabilities.modalities[1].features), true)
  assert.throws(() => createProviderRouteSnapshot(provider, { ...provider.config, baseUrl: 'https://user:pass@gateway.example/v1' }), /must not embed credentials/)
  assert.throws(() => createProviderRouteSnapshot(provider, { ...provider.config, baseUrl: 'https://gateway.example/v1?api_key=secret' }), /credential-bearing query parameter/)
  assert.throws(() => createProviderRouteSnapshot(provider, { ...provider.config, baseUrl: 'file:///tmp/provider' }), /HTTP\(S\)/)
})

test('14J-C child launches inherit the parent turn route rather than reselecting the global subagent route', async () => {
  const { ProviderRouter } = await import('../dist/providers/router.js')
  const { childProviderSnapshot } = await import('../dist/tasks/task-provider.js')
  const parentSecret = 'parent-route-secret'
  const parent = mockProvider('parent-adapter', 'parent-model', {
    provider: 'parent-vendor', adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
    baseUrl: 'https://parent.example/v1', model: 'parent-model', apiKey: parentSecret,
    accountId: 'parent-account', credentialRef: 'parent-credential',
  })
  const specialist = mockProvider('specialist-adapter', 'specialist-model', {
    provider: 'specialist-vendor', adapterId: 'anthropic', protocol: 'anthropic-messages',
    baseUrl: 'https://specialist.example/v1', model: 'specialist-model', apiKey: 'specialist-secret',
  })
  const router = new ProviderRouter([parent], undefined, { subagent: [specialist] })
  const execution = router.createExecution({ role: 'default', userText: 'parent turn' })
  const selected = childProviderSnapshot(router, router.config, {
    config: execution.getActiveConfig(), route: execution.getActiveRoute(),
  })
  assert.equal(selected.route.id, execution.getActiveRoute().id)
  assert.equal(selected.route.model, 'parent-model')
  assert.equal(selected.config.model, 'parent-model')
  assert.equal(selected.credential, parentSecret)
  assert.equal(JSON.stringify(selected.route).includes(parentSecret), false)
  assert.equal(JSON.stringify(selected.config).includes(parentSecret), false)
})

test('14J-C parent provider.turn events record the resolved route without credentials', async () => {
  const { promises: fs } = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-14j-c-parent-route-'))
  try {
    const { SessionStore } = await import('../dist/session/store.js')
    const { ToolRegistry } = await import('../dist/tools/registry.js')
    const { PermissionGate } = await import('../dist/tools/permissions.js')
    const { Agent } = await import('../dist/agent/agent.js')
    const { ProviderRouter } = await import('../dist/providers/router.js')
    const secret = 'parent-provider-api-key'
    const provider = {
      ...mockProvider('openai-compatible', 'model-a', {
        provider: 'vendor-a', adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
        baseUrl: 'https://provider.example/v1', model: 'model-a', apiKey: secret,
        accountId: 'account-a', credentialRef: 'credential-a',
      }),
      async *stream() { yield { type: 'text', delta: 'answer' }; yield { type: 'done', finishReason: 'stop' } },
    }
    const router = new ProviderRouter([provider])
    const execution = router.createExecution({ role: 'building', userText: 'answer this', turnNumber: 2 })
    const sessions = new SessionStore(path.join(root, 'sessions'))
    const session = await sessions.create(root, 'model-a')
    const registry = new ToolRegistry(new PermissionGate('auto'))
    const agent = new Agent(execution, registry, sessions, 1, 8_000, 1)
    await agent.run({ sessionId: session.id, messages: [], cwd: root, instructions: '', prompt: 'answer this', mode: 'build' })
    const loaded = await sessions.load(session.id)
    const turns = loaded.events.filter(event => event.type === 'provider.turn')
    assert.ok(turns.length >= 2)
    assert.equal(turns[0].data.providerRouteId, execution.getActiveRoute().id)
    assert.equal(turns[0].data.providerRouteProvider, 'vendor-a')
    assert.equal(turns[0].data.providerRouteModel, 'model-a')
    assert.equal(turns[0].data.providerRouteSource, 'default')
    assert.equal(JSON.stringify(turns).includes(secret), false)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('14J-C shared route authority validates config and resolves active identity for both runtimes', async () => {
  const { createProvider } = await import('../dist/providers/registry.js')
  const { createProviderRouteAuthority } = await import('../dist/providers/authority.js')
  const { resolveProviderTargetConfig } = await import('../dist/providers/selection.js')
  const cfg = {
    provider: 'openai-compatible', model: 'base-model', baseUrl: 'https://base.example/v1', apiKeyEnv: 'BASE_KEY',
    fallbackProviders: ['backup'],
    providers: {
      planner: { provider: 'anthropic', model: 'planner-model', baseUrl: 'https://planner.example/v1' },
      backup: { provider: 'openai-compatible', model: 'backup-model', baseUrl: 'https://backup.example/v1' },
      simple: { provider: 'openai-compatible', model: 'simple-model', baseUrl: 'https://simple.example/v1' },
      strong: { provider: 'anthropic', model: 'strong-model', baseUrl: 'https://strong.example/v1' },
    },
    routing: { planning: 'planner' },
    smartRouting: { enabled: true, simpleModel: 'simple', strongModel: 'strong' },
  }
  const authority = createProviderRouteAuthority(cfg, createProvider({
    provider: cfg.provider, model: cfg.model, baseUrl: cfg.baseUrl,
  }))
  const base = authority.createExecution({ role: 'building', userText: 'hello there', turnNumber: 2 })
  const planned = authority.createExecution({ role: 'planning', userText: 'design a subsystem', turnNumber: 2 })
  const commandOverride = authority.createExecution({
    role: 'planning', userText: 'review this', turnNumber: 3,
    explicitProvider: createProvider(resolveProviderTargetConfig(cfg, 'strong-model')),
  })
  assert.equal(base.id, 'openai-compatible')
  assert.equal(base.model, 'simple-model')
  assert.equal(base.getRouteResolution().source, 'smart')
  assert.equal(planned.id, 'anthropic')
  assert.equal(planned.model, 'planner-model')
  assert.equal(planned.getRouteResolution().source, 'role')
  assert.equal(commandOverride.model, 'strong-model')
  assert.equal(commandOverride.getRouteResolution().source, 'explicit')
  assert.equal(resolveProviderTargetConfig(cfg, 'strong-model').model, 'strong-model')
  assert.equal(resolveProviderTargetConfig(cfg, 'does-not-exist'), undefined)
  assert.throws(() => createProviderRouteAuthority({ ...cfg, routing: { planning: 'missing' } }, createProvider({
    provider: cfg.provider, model: cfg.model, baseUrl: cfg.baseUrl,
  })), /routing\.planning references unknown provider/)
  assert.throws(() => createProviderRouteAuthority({ ...cfg, fallbackProviders: ['missing'] }, createProvider({
    provider: cfg.provider, model: cfg.model, baseUrl: cfg.baseUrl,
  })), /fallbackProviders\[0\] references unknown provider/)
  assert.throws(() => createProviderRouteAuthority({ ...cfg, smartRouting: { enabled: true, simpleModel: '', strongModel: 'strong' } }, createProvider({
    provider: cfg.provider, model: cfg.model, baseUrl: cfg.baseUrl,
  })), /simpleModel and strongModel must both name/)
})

test('14J-C route-plan facade keeps actual provider identity instead of exposing the router implementation label', async () => {
  const { ProviderRouter } = await import('../dist/providers/router.js')
  const first = mockProvider('vendor-a', 'model-a', { provider: 'vendor-a', adapterId: 'openai-compatible', protocol: 'openai-chat-completions', baseUrl: 'https://a.example/v1', model: 'model-a' })
  const role = mockProvider('vendor-b', 'model-b', { provider: 'vendor-b', adapterId: 'anthropic', protocol: 'anthropic-messages', baseUrl: 'https://b.example/v1', model: 'model-b' })
  const router = new ProviderRouter([first], undefined, { planning: [role] })
  assert.equal(router.id, 'vendor-a')
  assert.equal(router.model, 'model-a')
  router.setRole('planning')
  assert.equal(router.id, 'vendor-b')
  assert.equal(router.model, 'model-b')
})

test('14J-C resolving a route deep-freezes the adapter config that the live stream actually uses', async () => {
  const { ProviderRouter } = await import('../dist/providers/router.js')
  const config = {
    provider: 'vendor-a', adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
    baseUrl: 'https://provider.example/v1', model: 'model-a',
    extra: { metadata: [{ name: 'routing', options: ['stable'] }] },
  }
  const provider = mockProvider('openai-compatible', 'model-a', config)
  const execution = new ProviderRouter([provider]).createExecution({ role: 'default' })
  assert.equal(Object.isFrozen(config), true)
  assert.equal(Object.isFrozen(config.extra), true)
  assert.equal(Object.isFrozen(config.extra.metadata[0].options), true)
  assert.throws(() => { config.extra.metadata[0].options.push('mutated') }, TypeError)
  assert.equal(execution.getActiveRoute().model, 'model-a')
})

test('14J-C disabled smart routing produces no routing decision or misleading route metadata', async () => {
  const { ProviderRouter } = await import('../dist/providers/router.js')
  const provider = mockProvider('vendor-a', 'model-a', {
    provider: 'vendor-a', adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
    baseUrl: 'https://provider.example/v1', model: 'model-a',
  })
  const router = new ProviderRouter([provider], undefined, {}, {
    enabled: false, simpleModel: '', strongModel: '',
  })
  const execution = router.createExecution({ role: 'building', userText: 'implement feature', turnNumber: 2 })
  assert.equal(execution.routingDecision(), null)
  assert.equal(execution.getRouteResolution().decision, undefined)
})
