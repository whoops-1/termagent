import type { ProviderDescriptor } from '../providers/descriptors.js'
import type { ProviderManagerProfile, ProviderProfileDraft } from '../providers/manager.js'

export const POPULAR_PROVIDER_PRIORITY: Readonly<Record<string, number>> = {
  openai: 0,
  anthropic: 1,
  gemini: 2,
  'cloudflare-workers-ai': 3,
  openrouter: 4,
  'github-copilot': 5,
  deepseek: 6,
  groq: 7,
  ollama: 8,
  xai: 9,
}

const PROVIDER_SEARCH_ALIASES: Readonly<Record<string, readonly string[]>> = {
  openai: ['gpt', 'chatgpt', 'o1', 'o3', 'o4'],
  anthropic: ['claude', 'sonnet', 'opus', 'haiku'],
  gemini: ['google', 'gemma'],
  'cloudflare-workers-ai': ['cf', 'cloudflare', 'workers', 'aig', 'gateway'],
  'cloudflare-ai-gateway': ['cf', 'cloudflare', 'aig', 'gateway'],
  openrouter: ['router', 'aggregator'],
  'github-copilot': ['copilot', 'gh'],
  ollama: ['local', 'llama'],
  'lm-studio': ['local', 'lmstudio'],
  xai: ['grok'],
  'amazon-bedrock': ['aws', 'bedrock'],
  'azure-openai': ['azure', 'microsoft'],
  'google-vertex-gemini': ['vertex', 'gcp', 'google'],
  'google-vertex-anthropic': ['vertex', 'claude', 'gcp'],
}

export type ProviderPickerItem =
  | {
      kind: 'profile'
      category: 'Connected'
      id: string
      name: string
      label: string
      subtitle: string
      active: boolean
      profile: ProviderManagerProfile
      searchText: string
    }
  | {
      kind: 'environment'
      category: 'Connected'
      id: '__environment__'
      name: '__environment__'
      label: 'Environment / default'
      subtitle: string
      active: boolean
      searchText: string
    }
  | {
      kind: 'descriptor'
      category: 'Popular' | 'Other providers'
      id: string
      label: string
      subtitle: string
      descriptor: ProviderDescriptor
      searchText: string
    }

export function buildProviderPickerItems(
  profiles: readonly ProviderManagerProfile[],
  activeName: string | undefined,
  descriptors: readonly ProviderDescriptor[],
): ProviderPickerItem[] {
  const items: ProviderPickerItem[] = []

  const sortedProfiles = [...profiles].sort((a, b) => {
    if (a.name === activeName) return -1
    if (b.name === activeName) return 1
    return a.name.localeCompare(b.name)
  })

  for (const profile of sortedProfiles) {
    const descId = profile.descriptorId || profile.provider
    const desc = descriptors.find(d => d.id === descId)
    const providerTitle = desc?.label || descId
    const authBadge = profile.authMethod === 'cloud-identity'
      ? 'cloud identity'
      : profile.apiKeyConfigured
        ? 'key configured'
        : profile.apiKeyEnv
          ? `env:${profile.apiKeyEnv}`
          : 'no key'
    const aliases = PROVIDER_SEARCH_ALIASES[descId] || []
    items.push({
      kind: 'profile',
      category: 'Connected',
      id: `profile:${profile.name}`,
      name: profile.name,
      label: profile.name,
      subtitle: `${providerTitle} · ${profile.model || '(no model)'} · ${authBadge}`,
      active: profile.name === activeName,
      profile,
      searchText: [profile.name, providerTitle, descId, profile.provider, profile.model, ...aliases].join(' ').toLowerCase(),
    })
  }

  if (sortedProfiles.length > 0) {
    items.push({
      kind: 'environment',
      category: 'Connected',
      id: '__environment__',
      name: '__environment__',
      label: 'Environment / default',
      subtitle: 'Use TERMAGENT_* environment variables',
      active: !activeName,
      searchText: 'environment default env termagent',
    })
  }

  const sortedDescriptors = [...descriptors].sort((a, b) => {
    const pa = POPULAR_PROVIDER_PRIORITY[a.id] ?? 99
    const pb = POPULAR_PROVIDER_PRIORITY[b.id] ?? 99
    if (pa !== pb) return pa - pb
    return a.label.localeCompare(b.label)
  })

  for (const descriptor of sortedDescriptors) {
    const category = descriptor.id in POPULAR_PROVIDER_PRIORITY ? 'Popular' : 'Other providers'
    const aliases = PROVIDER_SEARCH_ALIASES[descriptor.id] || []
    const authHint = descriptor.authMethods.includes('api-key')
      ? 'API key'
      : descriptor.authMethods[0] || 'auth'
    items.push({
      kind: 'descriptor',
      category,
      id: `descriptor:${descriptor.id}`,
      label: descriptor.label,
      subtitle: `${descriptor.id} · ${authHint}`,
      descriptor,
      searchText: [descriptor.label, descriptor.id, descriptor.vendorId || '', descriptor.adapterId, ...aliases].join(' ').toLowerCase(),
    })
  }

  return items
}

export function filterProviderPickerItems(items: readonly ProviderPickerItem[], query: string): ProviderPickerItem[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!tokens.length) return [...items]
  return items.filter(item => tokens.every(token => item.searchText.includes(token)))
}

export function buildDraftForDescriptor(
  descriptor: ProviderDescriptor,
  existingNames: readonly string[],
): ProviderProfileDraft {
  const existing = new Set(existingNames.map(n => n.toLowerCase()))
  const baseSlug = descriptor.id === 'cloudflare-workers-ai'
    ? 'cloudflare'
    : descriptor.id.replace(/[^a-zA-Z0-9._-]/g, '-')
  let name = baseSlug
  let counter = 2
  while (existing.has(name.toLowerCase())) {
    name = `${baseSlug}-${counter++}`
  }

  const defaultBaseUrl = descriptor.defaultBaseUrl && !descriptor.defaultBaseUrl.includes('{')
    ? descriptor.defaultBaseUrl
    : descriptor.defaultBaseUrl || ''

  return {
    name,
    provider: descriptor.id,
    descriptorId: descriptor.id,
    adapterId: descriptor.adapterId,
    model: '',
    baseUrl: defaultBaseUrl,
    apiKey: '',
  }
}

export function isCloudflareProviderId(providerId: string | undefined): boolean {
  return providerId === 'cloudflare-workers-ai' || providerId === 'cloudflare-ai-gateway' || providerId === 'cloudflare'
}

export function extractCloudflareIdsFromBaseUrl(
  baseUrl: string | undefined,
  providerId: string | undefined,
): { accountId: string; gatewayId: string } {
  const raw = String(baseUrl || '').trim()
  if (!raw || !isCloudflareProviderId(providerId)) return { accountId: '', gatewayId: '' }
  const isPlaceholder = (v: string) => !v || /^YOUR_/i.test(v) || /^\{.+\}$/.test(v)
  if (providerId === 'cloudflare-ai-gateway') {
    const m = raw.match(/gateway\.ai\.cloudflare\.com\/v1\/([^/?#]+)(?:\/([^/?#]+))?/i)
    const acc = m?.[1] ? decodeURIComponent(m[1]) : ''
    const gw = m?.[2] ? decodeURIComponent(m[2]) : ''
    return {
      accountId: isPlaceholder(acc) ? '' : acc,
      gatewayId: isPlaceholder(gw) ? '' : gw,
    }
  }
  const m = raw.match(/api\.cloudflare\.com\/client\/v4\/accounts\/([^/?#]+)/i)
  const acc = m?.[1] ? decodeURIComponent(m[1]) : ''
  return { accountId: isPlaceholder(acc) ? '' : acc, gatewayId: '' }
}

export function buildCloudflareBaseUrl(
  providerId: string | undefined,
  accountId: string | undefined,
  gatewayId?: string | undefined,
  currentBaseUrl?: string | undefined,
): string {
  const acc = String(accountId || '').trim() || 'YOUR_ACCOUNT_ID'
  if (providerId === 'cloudflare-ai-gateway') {
    const gw = String(gatewayId || '').trim() || 'YOUR_GATEWAY_ID'
    const current = String(currentBaseUrl || '').trim()
    const suffixMatch = current.match(/gateway\.ai\.cloudflare\.com\/v1\/[^/?#]+\/[^/?#]+(\/.*)?$/i)
    const suffix = suffixMatch?.[1] && suffixMatch[1] !== '/' ? suffixMatch[1] : '/compat'
    return `https://gateway.ai.cloudflare.com/v1/${encodeURIComponent(acc)}/${encodeURIComponent(gw)}${suffix}`
  }
  return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(acc)}/ai/v1`
}

export function expandBaseUrlInput(rawBaseUrl: string, providerId: string): string {
  const trimmed = rawBaseUrl.trim()
  if (!trimmed) return ''
  if ((providerId === 'cloudflare-workers-ai' || providerId === 'cloudflare') && !/^https?:\/\//i.test(trimmed)) {
    if (/^[a-zA-Z0-9_-]{8,128}$/.test(trimmed)) {
      return `https://api.cloudflare.com/client/v4/accounts/${trimmed}/ai/v1`
    }
  }
  return trimmed
}

export function parseHeadersInput(raw: string): Record<string, string> | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const result: Record<string, string> = {}
  const entries = trimmed.split(',').map(s => s.trim()).filter(Boolean)
  for (const entry of entries) {
    const colon = entry.indexOf(':')
    if (colon <= 0) throw new Error(`Invalid header "${entry}". Use Key:Value (comma-separated for multiple).`)
    const key = entry.slice(0, colon).trim()
    const val = entry.slice(colon + 1).trim()
    if (!key || !val) throw new Error(`Invalid header "${entry}". Header name and value must be non-empty.`)
    result[key] = val
  }
  return Object.keys(result).length ? result : undefined
}

export function formatHeadersInput(headers?: Record<string, string>): string {
  if (!headers) return ''
  return Object.entries(headers).map(([k, v]) => `${k}:${v}`).join(', ')
}

export interface ModelCatalogueEntry {
  id: string
  label?: string
  contextWindow?: number
  maxOutputTokens?: number
  capabilities?: string[]
  family?: string
  source: 'live' | 'catalog' | 'active'
  active?: boolean
}

export function resolveCatalogProviderId(providerOrDescriptorId: string): string | undefined {
  const id = providerOrDescriptorId.trim().toLowerCase()
  if (!id) return undefined
  const map: Record<string, string> = {
    'openai-compatible': 'openai',
    openai: 'openai',
    anthropic: 'anthropic',
    gemini: 'google',
    google: 'google',
    'google-vertex-gemini': 'google-vertex',
    'google-vertex-anthropic': 'google-vertex-anthropic',
    'cloudflare-workers-ai': 'cloudflare-workers-ai',
    'cloudflare-ai-gateway': 'cloudflare-ai-gateway',
    openrouter: 'openrouter',
    groq: 'groq',
    deepseek: 'deepseek',
    xai: 'xai',
    mistral: 'mistral',
    cohere: 'cohere',
    perplexity: 'perplexity',
    together: 'togetherai',
    fireworks: 'fireworks-ai',
    cerebras: 'cerebras',
    'github-copilot': 'github-copilot',
    'amazon-bedrock': 'amazon-bedrock',
    'azure-openai': 'azure',
    ollama: 'ollama',
  }
  return map[id] || id
}

export function mergeModelCatalogue(input: {
  activeModel?: string
  discovered?: readonly Array<{ id: string; label?: string; contextWindow?: number; maxOutputTokens?: number; family?: string; capabilities?: object }>[number][]
  catalog?: readonly Array<{ id: string; name?: string; contextWindow?: number; outputTokens?: number; family?: string; capabilities?: object }>[number][]
}): ModelCatalogueEntry[] {
  const byId = new Map<string, ModelCatalogueEntry>()
  const extractCaps = (raw?: object): string[] => {
    if (!raw) return []
    return Object.entries(raw)
      .filter(([, v]) => v === true)
      .map(([k]) => k)
      .filter(k => ['reasoning', 'tools', 'vision', 'streaming', 'structuredOutput'].includes(k))
      .slice(0, 4)
  }

  for (const item of input.discovered || []) {
    const id = String(item.id || '').trim()
    if (!id) continue
    byId.set(id, {
      id,
      label: item.label && item.label !== id ? item.label : undefined,
      contextWindow: item.contextWindow,
      maxOutputTokens: item.maxOutputTokens,
      family: item.family,
      capabilities: extractCaps(item.capabilities),
      source: 'live',
      active: id === input.activeModel,
    })
  }

  for (const item of input.catalog || []) {
    const id = String(item.id || '').trim()
    if (!id) continue
    const existing = byId.get(id)
    if (existing) {
      if (!existing.label && item.name && item.name !== id) existing.label = item.name
      if (!existing.contextWindow && item.contextWindow) existing.contextWindow = item.contextWindow
      if (!existing.maxOutputTokens && item.outputTokens) existing.maxOutputTokens = item.outputTokens
      if (!existing.family && item.family) existing.family = item.family
      if ((!existing.capabilities || !existing.capabilities.length) && item.capabilities) {
        existing.capabilities = extractCaps(item.capabilities)
      }
      continue
    }
    byId.set(id, {
      id,
      label: item.name && item.name !== id ? item.name : undefined,
      contextWindow: item.contextWindow,
      maxOutputTokens: item.outputTokens,
      family: item.family,
      capabilities: extractCaps(item.capabilities),
      source: 'catalog',
      active: id === input.activeModel,
    })
  }

  const active = input.activeModel?.trim()
  if (active && !byId.has(active)) {
    byId.set(active, {
      id: active,
      source: 'active',
      active: true,
    })
  }

  return [...byId.values()].sort((a, b) => {
    if (a.active && !b.active) return -1
    if (!a.active && b.active) return 1
    if (a.source === 'live' && b.source !== 'live') return -1
    if (a.source !== 'live' && b.source === 'live') return 1
    return a.id.localeCompare(b.id)
  })
}

export function filterModelCatalogue(entries: readonly ModelCatalogueEntry[], query: string): ModelCatalogueEntry[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!tokens.length) return [...entries]
  return entries.filter(entry => {
    const haystack = [entry.id, entry.label || '', entry.family || '', ...(entry.capabilities || [])].join(' ').toLowerCase()
    return tokens.every(token => haystack.includes(token))
  })
}

export function formatContextWindow(tokens?: number): string {
  if (!tokens || tokens <= 0) return ''
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`
  }
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`
  return String(tokens)
}
