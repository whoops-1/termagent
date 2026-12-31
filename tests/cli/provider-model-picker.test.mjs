import test from 'node:test'
import assert from 'node:assert/strict'
import { listProviderDescriptors } from '../../dist/providers/registry.js'
import {
  buildDraftForDescriptor,
  buildProviderPickerItems,
  expandBaseUrlInput,
  filterModelCatalogue,
  filterProviderPickerItems,
  formatContextWindow,
  formatHeadersInput,
  mergeModelCatalogue,
  parseHeadersInput,
  resolveCatalogProviderId,
} from '../../dist/cli/provider-model-picker.js'

test('buildProviderPickerItems groups Connected, Popular, and Other providers and supports alias search', () => {
  const descriptors = listProviderDescriptors()
  const profiles = [
    {
      name: 'my-cf',
      provider: 'cloudflare-workers-ai',
      descriptorId: 'cloudflare-workers-ai',
      model: '@cf/qwen/qwen3.8-27b',
      baseUrl: 'https://api.cloudflare.com/client/v4/accounts/abc123456/ai/v1',
      apiKeyConfigured: true,
    },
  ]
  const items = buildProviderPickerItems(profiles, 'my-cf', descriptors)
  assert.equal(items[0]?.category, 'Connected')
  assert.equal(items[0]?.kind, 'profile')
  assert.equal(items[0]?.active, true)

  const popular = items.filter(i => i.category === 'Popular')
  assert.ok(popular.length >= 5, 'Should include popular providers')
  assert.equal(popular[0]?.kind === 'descriptor' && popular[0].descriptor.id, 'openai')

  const claudeHits = filterProviderPickerItems(items, 'claude')
  assert.ok(claudeHits.some(i => i.kind === 'descriptor' && i.descriptor.id === 'anthropic'))

  const cfHits = filterProviderPickerItems(items, 'cf')
  assert.ok(cfHits.some(i => i.kind === 'profile' && i.name === 'my-cf'))
  assert.ok(cfHits.some(i => i.kind === 'descriptor' && i.descriptor.id === 'cloudflare-workers-ai'))
})

test('buildDraftForDescriptor deduplicates names and expandBaseUrlInput expands Cloudflare account IDs', () => {
  const cf = listProviderDescriptors().find(d => d.id === 'cloudflare-workers-ai')
  assert.ok(cf)
  const draft1 = buildDraftForDescriptor(cf, [])
  assert.equal(draft1.name, 'cloudflare')
  const draft2 = buildDraftForDescriptor(cf, ['cloudflare'])
  assert.equal(draft2.name, 'cloudflare-2')

  assert.equal(
    expandBaseUrlInput('1234567890abcdef', 'cloudflare-workers-ai'),
    'https://api.cloudflare.com/client/v4/accounts/1234567890abcdef/ai/v1',
  )
  assert.equal(
    expandBaseUrlInput('https://api.openai.com/v1', 'openai'),
    'https://api.openai.com/v1',
  )

  const parsed = parseHeadersInput('cf-aig-gateway-id:default, X-Env:prod')
  assert.deepEqual(parsed, { 'cf-aig-gateway-id': 'default', 'X-Env': 'prod' })
  assert.equal(formatHeadersInput(parsed), 'cf-aig-gateway-id:default, X-Env:prod')
})

test('mergeModelCatalogue pins active model, merges live + catalog metadata, and filters cleanly', () => {
  const merged = mergeModelCatalogue({
    activeModel: 'gpt-4.1',
    discovered: [
      { id: 'gpt-4o-mini', label: 'GPT-4o mini' },
      { id: 'gpt-4.1', label: 'GPT-4.1' },
    ],
    catalog: [
      { id: 'gpt-4o-mini', name: 'GPT-4o Mini', contextWindow: 128000, capabilities: { tools: true, vision: true } },
      { id: 'o3-mini', name: 'o3 mini', contextWindow: 200000, capabilities: { reasoning: true, tools: true } },
    ],
  })

  assert.equal(merged[0]?.id, 'gpt-4.1')
  assert.equal(merged[0]?.active, true)
  const mini = merged.find(m => m.id === 'gpt-4o-mini')
  assert.equal(mini?.source, 'live')
  assert.equal(mini?.contextWindow, 128000)
  assert.deepEqual(mini?.capabilities, ['tools', 'vision'])

  const filtered = filterModelCatalogue(merged, 'reasoning o3')
  assert.equal(filtered.length, 1)
  assert.equal(filtered[0]?.id, 'o3-mini')

  assert.equal(formatContextWindow(128000), '128k')
  assert.equal(formatContextWindow(1_000_000), '1M')
  assert.equal(resolveCatalogProviderId('gemini'), 'google')
  assert.equal(resolveCatalogProviderId('openai-compatible'), 'openai')
})
