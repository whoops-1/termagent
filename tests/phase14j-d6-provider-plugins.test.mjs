import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { ToolRegistry } from '../dist/tools/registry.js'
import { PermissionGate } from '../dist/tools/permissions.js'
import { loadPlugins } from '../dist/plugins/loader.js'
import { getProviderAdapter, getProviderDescriptor } from '../dist/providers/registry.js'
import { loadConfig } from '../dist/config/config.js'

const oauth = {
  authorizationUrl: 'https://identity.example.test/authorize',
  tokenUrl: 'https://identity.example.test/token',
  clientId: 'd6-public-client',
  redirectUri: 'http://localhost:1457/callback',
  scopes: ['profile', 'models:read'],
}

async function withPluginRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd6-plugin-'))
  const pluginDir = path.join(root, '.termagent', 'plugins')
  await mkdir(pluginDir, { recursive: true })
  try { await run({ root, pluginDir }) }
  finally { await rm(root, { recursive: true, force: true }) }
}

function adapterPluginSource(adapterId, protocol, descriptorId) {
  return `export default async ({ registerProviderAdapter, registerProviderDescriptor, providerRegistrationTrusted }) => {
    if (!providerRegistrationTrusted) throw new Error('provider plugin trust flag was not set')
    registerProviderAdapter({
      id: ${JSON.stringify(adapterId)}, label: 'D6 fixture adapter', protocol: ${JSON.stringify(protocol)},
      capabilities: { streaming: 'supported', toolCalls: 'supported', imageInput: 'unsupported', reasoning: 'optional', nativeTokenCounting: 'unsupported' }
    }, () => ({}))
    registerProviderDescriptor({
      id: ${JSON.stringify(descriptorId)}, label: 'D6 fixture provider', kind: 'custom',
      adapterId: ${JSON.stringify(adapterId)}, protocol: ${JSON.stringify(protocol)}, authMethods: ['oauth'],
      oauth: ${JSON.stringify(oauth)}
    })
  }`
}

test('14J-D6 explicitly trusted plugin registers an adapter and validated OAuth descriptor', async () => {
  await withPluginRoot(async ({ root, pluginDir }) => {
    const adapterId = 'phase14jd6-plugin-adapter'
    const descriptorId = 'phase14jd6-plugin-descriptor'
    const pluginFile = path.join(pluginDir, 'provider.mjs')
    await writeFile(pluginFile, adapterPluginSource(adapterId, 'phase14jd6-wire', descriptorId))
    const registry = new ToolRegistry(new PermissionGate('auto'))

    await loadPlugins(root, registry, [], { trustedProviderPlugins: ['.termagent/plugins/provider.mjs'] })

    assert.equal(getProviderAdapter(adapterId).protocol, 'phase14jd6-wire')
    const descriptor = getProviderDescriptor(descriptorId)
    assert.equal(descriptor.adapterId, adapterId)
    assert.equal(descriptor.oauth.clientId, oauth.clientId)
    assert.equal(descriptor.authMethods.includes('oauth'), true)
  })
})

test('14J-D6 untrusted local plugin cannot use the provider registration capability', async () => {
  await withPluginRoot(async ({ root, pluginDir }) => {
    const descriptorId = 'phase14jd6-untrusted-descriptor'
    await writeFile(path.join(pluginDir, 'untrusted.mjs'), `export default ({ registerProviderDescriptor }) => registerProviderDescriptor({
      id: ${JSON.stringify(descriptorId)}, label: 'Untrusted', kind: 'custom', adapterId: 'openai-compatible',
      protocol: 'openai-chat-completions', authMethods: ['api-key']
    })`)
    const registry = new ToolRegistry(new PermissionGate('auto'))
    await assert.rejects(
      () => loadPlugins(root, registry),
      /not trusted to register providers/,
    )
    assert.equal(getProviderDescriptor(descriptorId), undefined)
  })
})

test('14J-D6 trusted module path must resolve to a discovered regular plugin file', async () => {
  await withPluginRoot(async ({ root }) => {
    const registry = new ToolRegistry(new PermissionGate('auto'))
    await assert.rejects(
      () => loadPlugins(root, registry, [], { trustedProviderPlugins: ['.termagent/plugins/missing.mjs'] }),
      /Trusted provider plugin does not exist/,
    )
  })
})

test('14J-D6 daemon loads trusted provider descriptors before OAuth profile hydration and route creation', async () => {
  await withPluginRoot(async ({ root, pluginDir }) => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd6-home-'))
    const previousHome = process.env.HOME
    const descriptorId = 'phase14jd6-runtime-oauth-descriptor'
    const pluginFile = path.join(pluginDir, 'oauth-provider.mjs')
    const pluginSource = `export default ({ registerProviderDescriptor }) => registerProviderDescriptor({
      id: ${JSON.stringify(descriptorId)}, label: 'D6 Runtime OAuth', kind: 'custom',
      adapterId: 'openai-compatible', protocol: 'openai-chat-completions', authMethods: ['oauth'],
      oauth: ${JSON.stringify(oauth)}
    })`
    await writeFile(pluginFile, pluginSource)
    await writeFile(path.join(root, '.termagent', 'config.json'), JSON.stringify({
      provider: 'oauth-fixture', model: 'fixture-model',
      trustedProviderPlugins: ['.termagent/plugins/oauth-provider.mjs'],
      providers: {
        'oauth-fixture': {
          provider: 'openai-compatible', adapterId: 'openai-compatible', protocol: 'openai-chat-completions',
          descriptorId, providerId: 'd6-runtime-provider', authMethod: 'oauth',
          model: 'fixture-model', baseUrl: 'https://api.example.test/v1',
        },
      },
    }, null, 2))
    process.env.HOME = home
    let runtime
    try {
      const { createRuntime } = await import('../dist/server/runtime.js')
      runtime = await createRuntime(root)
      const attempt = await runtime.oauth.start('oauth-fixture')
      assert.equal(attempt.status, 'pending')
      assert.equal(new URL(attempt.authorizationUrl).searchParams.get('client_id'), oauth.clientId)
      assert.equal((await runtime.oauth.cancel(attempt.id)).cancelled, true)
      assert.equal(runtime.getProvider().model, 'fixture-model')
    } finally {
      if (runtime) await runtime.close()
      if (previousHome === undefined) delete process.env.HOME
      else process.env.HOME = previousHome
      await rm(home, { recursive: true, force: true })
    }
  })
})


test('14J-D6 trustedProviderPlugins config is normalized and rejects malformed paths', async () => {
  await withPluginRoot(async ({ root }) => {
    const configDir = path.join(root, '.termagent')
    await writeFile(path.join(configDir, 'config.json'), JSON.stringify({
      trustedProviderPlugins: [' .termagent/plugins/provider.mjs ', '.termagent/plugins/provider.mjs'],
    }))
    const loaded = await loadConfig(root)
    assert.deepEqual(loaded.trustedProviderPlugins, ['.termagent/plugins/provider.mjs'])

    await writeFile(path.join(configDir, 'config.json'), JSON.stringify({ trustedProviderPlugins: [''] }))
    await assert.rejects(() => loadConfig(root), /trustedProviderPlugins must be an array of non-empty plugin module paths/)
  })
})

test('14J-D6 typed descriptor helpers are available through the public package subpath', async () => {
  const helpers = await import('@whoops-1/termagent/provider-plugins')
  const descriptor = helpers.defineProviderDescriptor({
    id: 'phase14jd6-helper-descriptor', label: 'Helper descriptor', kind: 'custom',
    adapterId: 'openai-compatible', protocol: 'openai-chat-completions', authMethods: ['api-key'],
  })
  const adapter = helpers.defineProviderAdapter({
    id: 'phase14jd6-helper-adapter', label: 'Helper adapter', protocol: 'phase14jd6-helper-wire',
    capabilities: { streaming: 'supported', toolCalls: 'supported', imageInput: 'unsupported', reasoning: 'optional', nativeTokenCounting: 'unsupported' },
  })
  assert.equal(descriptor.id, 'phase14jd6-helper-descriptor')
  assert.equal(adapter.id, 'phase14jd6-helper-adapter')
})
