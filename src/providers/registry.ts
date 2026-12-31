import process from 'node:process'
import type { ProviderAdapter, ProviderConfig } from './types.js'
import type { ProviderAdapterDescriptor, ProviderDescriptor, ProviderAuthMethod, ProviderCapabilitySupport, ProviderOAuthConfiguration, ProviderOAuthTokenConfiguration, ProviderDeviceCodeConfiguration, ProviderCommandAuthConfiguration, ProviderDescriptorCatalogEntry, ProviderModelDiscoveryConfiguration, ProviderCloudIdentityConfiguration } from './descriptors.js'
import { OpenAICompatibleProvider } from './openai-compatible.js'
import { AnthropicProvider } from './anthropic.js'
import { GeminiProvider } from './gemini.js'
import { discoverLMStudioModels, discoverOllamaModels, discoverVLLMModels } from './model-discovery.js'
import { assertProviderAdapter, enforceProviderAdapterContract } from './contract.js'
import { createAzureCliTokenResolver, AZURE_COGNITIVE_SERVICES_SCOPE } from './cloud-identity.js'
import { createAwsCliCredentialsResolver } from './aws-bedrock-identity.js'
import { createGoogleAdcTokenResolver } from './google-vertex-identity.js'
import { AmazonBedrockProvider } from './bedrock.js'

export type ProviderAdapterFactory = (config: ProviderConfig) => ProviderAdapter

type RegisteredAdapter = {
  descriptor: ProviderAdapterDescriptor
  create: ProviderAdapterFactory
}

const adapters = new Map<string, RegisteredAdapter>()
const descriptors = new Map<string, ProviderDescriptor>()

function cleanId(value: string, kind: string): string {
  const id = value.trim()
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(id)) {
    throw new Error(`Invalid ${kind} ID: ${JSON.stringify(value)}`)
  }
  return id
}

const CAPABILITY_SUPPORT = new Set<ProviderCapabilitySupport>([
  'supported', 'model-dependent', 'optional', 'unsupported',
])

function freezeAdapterDescriptor(input: ProviderAdapterDescriptor): ProviderAdapterDescriptor {
  if (!input || typeof input !== 'object') throw new Error('Provider adapter descriptor must be an object')
  const id = cleanId(input.id, 'provider adapter')
  if (typeof input.label !== 'string' || !input.label.trim()) throw new Error(`Provider adapter ${id} requires a label`)
  if (typeof input.protocol !== 'string' || !input.protocol.trim()) throw new Error(`Provider adapter ${id} requires a protocol`)
  if (!input.capabilities || typeof input.capabilities !== 'object') {
    throw new Error(`Provider adapter ${id} requires protocol capabilities`)
  }
  for (const key of ['streaming', 'toolCalls', 'imageInput', 'documentInput', 'reasoning', 'nativeTokenCounting', 'modelDiscovery'] as const) {
    if (key === 'modelDiscovery' && input.capabilities[key] === undefined) continue
    if (key === 'documentInput' && input.capabilities[key] === undefined) continue
    const support = input.capabilities[key] as ProviderCapabilitySupport | undefined
    if (!support || !CAPABILITY_SUPPORT.has(support)) {
      throw new Error(`Provider adapter ${id} has an invalid ${key} capability value`)
    }
  }
  return Object.freeze({
    ...input,
    id,
    label: input.label.trim(),
    protocol: input.protocol.trim(),
    capabilities: Object.freeze({ ...input.capabilities }),
  })
}

function freezeOAuthTokenConfiguration(input: ProviderOAuthTokenConfiguration, descriptorId: string, label: string): ProviderOAuthTokenConfiguration {
  let token: URL
  try { token = new URL(input.tokenUrl) } catch { throw new Error(`Provider descriptor ${descriptorId} has an invalid ${label} tokenUrl`) }
  if (token.protocol !== 'https:' || !token.hostname || token.username || token.password || token.hash) {
    throw new Error(`Provider descriptor ${descriptorId} ${label} tokenUrl must be an HTTPS URL without embedded credentials or fragments`)
  }
  const clientId = String(input.clientId || '').trim()
  if (!clientId || clientId.length > 512 || /[\u0000-\u001f\u007f]/.test(clientId)) throw new Error(`Provider descriptor ${descriptorId} requires an OAuth public client ID`)
  if (!Array.isArray(input.scopes) || input.scopes.length > 128 || input.scopes.some(scope => typeof scope !== 'string' || !scope.trim() || scope.length > 256 || /[\u0000-\u001f\u007f]/.test(scope))) {
    throw new Error(`Provider descriptor ${descriptorId} has invalid OAuth scopes`)
  }
  return Object.freeze({ tokenUrl: token.toString(), clientId, scopes: Object.freeze([...new Set(input.scopes)]) })
}

function freezeOAuthParams(input: Readonly<Record<string, string>> | undefined, reserved: Set<string>, descriptorId: string, label: string): Readonly<Record<string, string>> | undefined {
  const params: Record<string, string> = {}
  for (const [key, value] of Object.entries(input || {})) {
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(key) || reserved.has(key) || typeof value !== 'string' || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new Error(`Provider descriptor ${descriptorId} has invalid ${label} parameters`)
    }
    params[key] = value
  }
  return Object.keys(params).length ? Object.freeze(params) : undefined
}

function freezeDeviceCodeConfiguration(input: ProviderDeviceCodeConfiguration, descriptorId: string): ProviderDeviceCodeConfiguration {
  let endpoint: URL
  try { endpoint = new URL(input.deviceAuthorizationUrl) } catch { throw new Error(`Provider descriptor ${descriptorId} has an invalid device authorization URL`) }
  if (endpoint.protocol !== 'https:' || !endpoint.hostname || endpoint.username || endpoint.password || endpoint.hash) {
    throw new Error(`Provider descriptor ${descriptorId} deviceAuthorizationUrl must be an HTTPS URL without embedded credentials or fragments`)
  }
  const token = freezeProviderOAuthTokenConfiguration(input, descriptorId, 'device-code')
  const hosts = [...new Set([endpoint.hostname.toLowerCase(), ...(input.verificationUriHosts || []).map(host => {
    if (typeof host !== 'string' || !host.trim()) throw new Error(`Provider descriptor ${descriptorId} has an invalid verification URI hostname`)
    const value = host.trim().toLowerCase()
    if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*$/.test(value)) throw new Error(`Provider descriptor ${descriptorId} has an invalid verification URI hostname`)
    return value
  })])]
  const params = freezeOAuthParams(input.deviceAuthorizationParams, new Set(['client_id', 'scope']), descriptorId, 'device authorization')
  return Object.freeze({ ...token, deviceAuthorizationUrl: endpoint.toString(), ...(params ? { deviceAuthorizationParams: params } : {}), verificationUriHosts: Object.freeze(hosts) })
}

function freezeProviderOAuthTokenConfiguration(input: ProviderOAuthTokenConfiguration, descriptorId: string, label: string): ProviderOAuthTokenConfiguration {
  return freezeOAuthTokenConfiguration(input, descriptorId, label)
}

function freezeOAuthConfiguration(input: ProviderOAuthConfiguration, descriptorId: string): ProviderOAuthConfiguration {
  const endpoint = (raw: string, field: string): string => {
    let value: URL
    try { value = new URL(raw) } catch { throw new Error(`Provider descriptor ${descriptorId} has an invalid OAuth ${field}`) }
    if (value.protocol !== 'https:' || !value.hostname || value.username || value.password || value.hash) {
      throw new Error(`Provider descriptor ${descriptorId} OAuth ${field} must be an HTTPS URL without embedded credentials or fragments`)
    }
    return value.toString()
  }
  const authorizationUrl = endpoint(input.authorizationUrl, 'authorizationUrl')
  const tokenUrl = endpoint(input.tokenUrl, 'tokenUrl')
  const clientId = String(input.clientId || '').trim()
  if (!clientId || clientId.length > 512 || /[\u0000-\u001f\u007f]/.test(clientId)) throw new Error(`Provider descriptor ${descriptorId} requires an OAuth public client ID`)
  let redirect: URL
  try { redirect = new URL(input.redirectUri) } catch { throw new Error(`Provider descriptor ${descriptorId} has an invalid OAuth redirect URI`) }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(redirect.hostname)
  if (!['https:', ...(loopback ? ['http:'] : [])].includes(redirect.protocol) || !redirect.hostname || redirect.username || redirect.password || redirect.search || redirect.hash) {
    throw new Error(`Provider descriptor ${descriptorId} OAuth redirect URI must be HTTPS or loopback HTTP without query, fragment or credentials`)
  }
  if (!Array.isArray(input.scopes) || input.scopes.length > 128 || input.scopes.some(scope => typeof scope !== 'string' || !scope.trim() || scope.length > 256 || /[\u0000-\u001f\u007f]/.test(scope))) {
    throw new Error(`Provider descriptor ${descriptorId} has invalid OAuth scopes`)
  }
  const params = freezeOAuthParams(input.authorizationParams, new Set(['response_type', 'client_id', 'redirect_uri', 'scope', 'state', 'code_challenge', 'code_challenge_method']), descriptorId, 'OAuth authorization')
  return Object.freeze({
    authorizationUrl,
    tokenUrl,
    clientId,
    redirectUri: redirect.toString(),
    scopes: Object.freeze([...new Set(input.scopes)]),
    ...(params ? { authorizationParams: params } : {}),
  })
}


function freezeCloudIdentityConfiguration(
  input: ProviderCloudIdentityConfiguration | undefined,
  descriptorId: string,
): ProviderCloudIdentityConfiguration | undefined {
  if (input === undefined) return undefined
  if (!input || typeof input !== 'object') throw new Error(`Provider descriptor ${descriptorId} has an invalid cloud-identity configuration`)
  if (input.strategy === 'azure-cli') {
    if (input.scope !== AZURE_COGNITIVE_SERVICES_SCOPE) throw new Error(`Provider descriptor ${descriptorId} has an unsupported cloud-identity scope`)
    const label = input.label === undefined ? 'Microsoft Entra ID (Azure CLI)' : input.label.trim()
    if (!label || label.length > 100 || /[\u0000-\u001f\u007f]/.test(label)) throw new Error(`Provider descriptor ${descriptorId} has an invalid cloud-identity label`)
    return Object.freeze({ strategy: 'azure-cli', scope: AZURE_COGNITIVE_SERVICES_SCOPE, label })
  }
  if (input.strategy === 'aws-cli') {
    const label = input.label === undefined ? 'AWS IAM / SSO via AWS CLI' : input.label.trim()
    if (!label || label.length > 100 || /[\u0000-\u001f\u007f]/.test(label)) throw new Error(`Provider descriptor ${descriptorId} has an invalid cloud-identity label`)
    return Object.freeze({ strategy: 'aws-cli', label })
  }
  if (input.strategy === 'google-adc') {
    const label = input.label === undefined ? 'Google Application Default Credentials (gcloud CLI)' : input.label.trim()
    if (!label || label.length > 100 || /[\u0000-\u001f\u007f]/.test(label)) throw new Error(`Provider descriptor ${descriptorId} has an invalid cloud-identity label`)
    return Object.freeze({ strategy: 'google-adc', label })
  }
  throw new Error(`Provider descriptor ${descriptorId} has an unsupported cloud-identity strategy or scope`)
}

function freezeCommandAuthConfiguration(input: ProviderCommandAuthConfiguration, descriptorId: string): ProviderCommandAuthConfiguration {
  if (!Array.isArray(input.command) || input.command.length < 1 || input.command.length > 64) {
    throw new Error(`Provider descriptor ${descriptorId} commandAuth requires an argv array with 1-64 entries`)
  }
  const command = input.command.map((part, index) => {
    if (typeof part !== 'string' || !part.trim() || part.length > (index === 0 ? 512 : 2_048) || /[\u0000-\u001f\u007f]/.test(part)) {
      throw new Error(`Provider descriptor ${descriptorId} commandAuth contains an invalid argv entry`)
    }
    return part
  })
  const total = command.reduce((size, part) => size + Buffer.byteLength(part, 'utf8'), 0)
  if (total > 16_384) throw new Error(`Provider descriptor ${descriptorId} commandAuth argv is too large`)
  const timeoutMs = input.timeoutMs === undefined ? 30_000 : input.timeoutMs
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 120_000) {
    throw new Error(`Provider descriptor ${descriptorId} commandAuth timeoutMs must be between 1,000 and 120,000`)
  }
  const label = input.label === undefined ? 'Command authentication' : input.label.trim()
  if (!label || label.length > 80 || /[\u0000-\u001f\u007f]/.test(label)) {
    throw new Error(`Provider descriptor ${descriptorId} commandAuth label is invalid`)
  }
  return Object.freeze({ command: Object.freeze(command), timeoutMs, label })
}

function freezeModelDiscoveryConfiguration(
  input: ProviderModelDiscoveryConfiguration | undefined,
  descriptorId: string,
  adapter: RegisteredAdapter,
): ProviderModelDiscoveryConfiguration | undefined {
  if (input === undefined) return undefined
  if (!input || typeof input !== 'object' || !['ollama', 'lmstudio', 'vllm'].includes(input.strategy)) {
    throw new Error(`Provider descriptor ${descriptorId} has an unsupported model-discovery strategy`)
  }
  if (adapter.descriptor.id !== 'openai-compatible' || adapter.descriptor.capabilities.modelDiscovery !== 'supported') {
    throw new Error(`Provider descriptor ${descriptorId} model discovery requires the OpenAI-compatible adapter with discovery support`)
  }
  return Object.freeze({ strategy: input.strategy })
}

function freezeProviderDescriptor(input: ProviderDescriptor): ProviderDescriptor {
  if (!input || typeof input !== 'object') throw new Error('Provider descriptor must be an object')
  const id = cleanId(input.id, 'provider descriptor')
  if (typeof input.label !== 'string' || !input.label.trim()) throw new Error(`Provider descriptor ${id} requires a label`)
  if (!['vendor', 'gateway', 'custom'].includes(input.kind)) {
    throw new Error(`Provider descriptor ${id} has an invalid kind`)
  }
  const adapter = adapters.get(input.adapterId)
  if (!adapter) throw new Error(`Provider descriptor ${id} references unknown adapter ${input.adapterId}`)
  if (input.protocol !== adapter.descriptor.protocol) {
    throw new Error(`Provider descriptor ${id} protocol ${input.protocol} does not match adapter ${input.adapterId} protocol ${adapter.descriptor.protocol}`)
  }
  if (!Array.isArray(input.authMethods) || input.authMethods.length === 0) {
    throw new Error(`Provider descriptor ${id} must declare at least one authentication method`)
  }
  const authMethods = [...new Set(input.authMethods)]
  if (authMethods.some(method => !isProviderAuthMethod(method))) {
    throw new Error(`Provider descriptor ${id} contains an unsupported authentication method`)
  }
  if (authMethods.includes('oauth') && !input.oauth) {
    throw new Error(`Provider descriptor ${id} declares OAuth without public-client PKCE configuration`)
  }
  if (!authMethods.includes('oauth') && input.oauth) {
    throw new Error(`Provider descriptor ${id} configures OAuth but does not declare the oauth auth method`)
  }
  if (authMethods.includes('device-code') && !input.deviceCode) throw new Error(`Provider descriptor ${id} declares device-code without device authorization configuration`)
  if (!authMethods.includes('device-code') && input.deviceCode) throw new Error(`Provider descriptor ${id} configures device-code but does not declare the device-code auth method`)
  if (authMethods.includes('command') && !input.commandAuth) throw new Error(`Provider descriptor ${id} declares command authentication without commandAuth configuration`)
  if (!authMethods.includes('command') && input.commandAuth) throw new Error(`Provider descriptor ${id} configures commandAuth but does not declare the command auth method`)
  if (authMethods.includes('cloud-identity') && !input.cloudIdentity) throw new Error(`Provider descriptor ${id} declares cloud-identity without a trusted cloudIdentity configuration`)
  if (!authMethods.includes('cloud-identity') && input.cloudIdentity) throw new Error(`Provider descriptor ${id} configures cloudIdentity but does not declare the cloud-identity auth method`)
  const oauth = input.oauth ? freezeOAuthConfiguration(input.oauth, id) : undefined
  const deviceCode = input.deviceCode ? freezeDeviceCodeConfiguration(input.deviceCode, id) : undefined
  const commandAuth = input.commandAuth ? freezeCommandAuthConfiguration(input.commandAuth, id) : undefined
  const cloudIdentity = input.cloudIdentity ? freezeCloudIdentityConfiguration(input.cloudIdentity, id) : undefined
  const modelDiscovery = freezeModelDiscoveryConfiguration(input.modelDiscovery, id, adapter)
  return Object.freeze({
    ...input,
    id,
    label: input.label.trim(),
    ...(input.vendorId ? { vendorId: cleanId(input.vendorId, 'vendor') } : {}),
    ...(input.gatewayId ? { gatewayId: cleanId(input.gatewayId, 'gateway') } : {}),
    ...(input.defaultBaseUrl !== undefined ? { defaultBaseUrl: input.defaultBaseUrl.trim() } : {}),
    authMethods: Object.freeze(authMethods),
    ...(oauth ? { oauth } : {}),
    ...(deviceCode ? { deviceCode } : {}),
    ...(commandAuth ? { commandAuth } : {}),
    ...(cloudIdentity ? { cloudIdentity } : {}),
    ...(modelDiscovery ? { modelDiscovery } : {}),
  })
}

const AUTH_METHODS = new Set<ProviderAuthMethod>([
  'api-key', 'environment', 'none', 'oauth', 'device-code', 'command', 'cloud-identity', 'custom',
])

function isProviderAuthMethod(value: string): value is ProviderAuthMethod {
  return AUTH_METHODS.has(value as ProviderAuthMethod)
}

/** Register a new transport implementation. Duplicate IDs fail instead of replacing a live adapter. */
export function registerProviderAdapter(descriptor: ProviderAdapterDescriptor, create: ProviderAdapterFactory): void {
  const frozen = freezeAdapterDescriptor(descriptor)
  if (typeof create !== 'function') throw new Error(`Provider adapter ${frozen.id} requires a factory function`)
  if (adapters.has(frozen.id)) throw new Error(`Duplicate provider adapter ID: ${frozen.id}`)
  adapters.set(frozen.id, { descriptor: frozen, create })
}

/** Register a provider/vendor/gateway descriptor against an already registered adapter. */
export function registerProviderDescriptor(descriptor: ProviderDescriptor): void {
  const frozen = freezeProviderDescriptor(descriptor)
  if (descriptors.has(frozen.id)) throw new Error(`Duplicate provider descriptor ID: ${frozen.id}`)
  descriptors.set(frozen.id, frozen)
}

export function getProviderAdapter(id: string): ProviderAdapterDescriptor | undefined {
  return adapters.get(id)?.descriptor
}

export function listProviderAdapters(): ProviderAdapterDescriptor[] {
  return [...adapters.values()].map(item => item.descriptor)
}

export function getProviderDescriptor(id: string): ProviderDescriptor | undefined {
  return descriptors.get(id)
}

export function listProviderDescriptors(): ProviderDescriptor[] {
  return [...descriptors.values()]
}

/** Safe browser/client projection. Executable paths and arguments stay daemon-only. */
export function listProviderDescriptorCatalog(): ProviderDescriptorCatalogEntry[] {
  return [...descriptors.values()].map(descriptor => {
    const { commandAuth, cloudIdentity, ...metadata } = descriptor
    return {
      ...metadata,
      ...(commandAuth ? { commandAuth: { label: commandAuth.label || 'Command authentication', timeoutMs: commandAuth.timeoutMs || 30_000 } } : {}),
      ...(cloudIdentity ? { cloudIdentity: { strategy: cloudIdentity.strategy, label: cloudIdentity.label || 'Cloud identity' } } : {}),
    }
  })
}

export class UnsupportedProviderAdapterError extends Error {
  readonly code = 'ERR_UNSUPPORTED_PROVIDER_ADAPTER'
  readonly adapterId: string
  readonly supportedAdapters: string[]

  constructor(adapterId: string) {
    const supported = [...adapters.keys()].sort()
    super(`Unsupported provider adapter "${adapterId}". Supported adapters: ${supported.join(', ') || '(none)'}. Set adapterId to a registered adapter; provider names do not select a protocol automatically.`)
    this.name = 'UnsupportedProviderAdapterError'
    this.adapterId = adapterId
    this.supportedAdapters = supported
  }
}

function resolveAdapterId(config: ProviderConfig): string {
  const explicit = config.adapterId?.trim()
  if (explicit) return explicit

  const legacy = config.provider?.trim()
  if (legacy) return legacy

  if (config.protocol) {
    const matches = [...adapters.values()].filter(item => item.descriptor.protocol === config.protocol)
    if (matches.length === 1) return matches[0]!.descriptor.id
    if (matches.length > 1) {
      throw new Error(`Provider protocol "${config.protocol}" is ambiguous. Set adapterId explicitly.`)
    }
    throw new UnsupportedProviderAdapterError(config.protocol)
  }

  // Preserve the historic default for profiles that omit a provider selector.
  return 'openai-compatible'
}

function validateProviderSelection(config: ProviderConfig, adapter: RegisteredAdapter): void {
  if (config.protocol && config.protocol !== adapter.descriptor.protocol) {
    throw new Error(`Provider protocol mismatch: adapter "${adapter.descriptor.id}" uses "${adapter.descriptor.protocol}", but the profile requests "${config.protocol}".`)
  }

  if (config.descriptorId) {
    const descriptor = descriptors.get(config.descriptorId)
    if (!descriptor) {
      throw new Error(`Unknown provider descriptor "${config.descriptorId}". Register the provider descriptor before selecting it.`)
    }
    if (descriptor.adapterId !== adapter.descriptor.id || descriptor.protocol !== adapter.descriptor.protocol) {
      throw new Error(`Provider descriptor "${descriptor.id}" selects ${descriptor.adapterId}/${descriptor.protocol}, not ${adapter.descriptor.id}/${adapter.descriptor.protocol}.`)
    }
    if (config.authMethod && !descriptor.authMethods.includes(config.authMethod)) {
      throw new Error(`Authentication method "${config.authMethod}" is not supported by provider descriptor "${descriptor.id}".`)
    }
  }
}

registerProviderAdapter({
  id: 'openai-compatible',
  label: 'OpenAI Chat Completions',
  protocol: 'openai-chat-completions',
  capabilities: {
    streaming: 'supported',
    toolCalls: 'supported',
    imageInput: 'model-dependent',
    documentInput: 'model-dependent',
    reasoning: 'model-dependent',
    nativeTokenCounting: 'unsupported',
    modelDiscovery: 'supported',
  },
}, config => new OpenAICompatibleProvider(config))

registerProviderAdapter({
  id: 'anthropic',
  label: 'Anthropic Messages',
  protocol: 'anthropic-messages',
  capabilities: {
    streaming: 'supported',
    toolCalls: 'supported',
    imageInput: 'model-dependent',
    documentInput: 'model-dependent',
    reasoning: 'supported',
    nativeTokenCounting: 'optional',
    modelDiscovery: 'supported',
  },
}, config => new AnthropicProvider(config))

registerProviderAdapter({
  id: 'gemini',
  label: 'Gemini Native',
  protocol: 'gemini-native',
  capabilities: {
    streaming: 'supported',
    toolCalls: 'supported',
    imageInput: 'model-dependent',
    documentInput: 'model-dependent',
    reasoning: 'model-dependent',
    nativeTokenCounting: 'optional',
    modelDiscovery: 'supported',
  },
}, config => new GeminiProvider(config))

registerProviderAdapter({
  id: 'amazon-bedrock',
  label: 'Amazon Bedrock Converse',
  protocol: 'bedrock-converse',
  capabilities: {
    streaming: 'supported',
    toolCalls: 'supported',
    imageInput: 'supported',
    documentInput: 'supported',
    reasoning: 'model-dependent',
    nativeTokenCounting: 'supported',
    modelDiscovery: 'supported',
  },
}, config => new AmazonBedrockProvider(config))

registerProviderDescriptor({
  id: 'openai-compatible',
  label: 'Custom OpenAI-compatible endpoint',
  kind: 'custom',
  adapterId: 'openai-compatible',
  protocol: 'openai-chat-completions',
  authMethods: ['api-key', 'environment', 'none'],
  defaultBaseUrl: 'https://api.openai.com/v1',
})

registerProviderDescriptor({
  id: 'anthropic',
  label: 'Anthropic',
  kind: 'vendor',
  vendorId: 'anthropic',
  adapterId: 'anthropic',
  protocol: 'anthropic-messages',
  authMethods: ['api-key', 'environment'],
  defaultBaseUrl: 'https://api.anthropic.com/v1',
})

registerProviderDescriptor({
  id: 'gemini',
  label: 'Google Gemini',
  kind: 'vendor',
  vendorId: 'google',
  adapterId: 'gemini',
  protocol: 'gemini-native',
  authMethods: ['api-key', 'environment'],
  defaultBaseUrl: 'https://generativelanguage.googleapis.com',
})


registerProviderDescriptor({
  id: 'google-vertex-gemini',
  label: 'Google Vertex AI · Gemini',
  kind: 'vendor',
  vendorId: 'google',
  adapterId: 'gemini',
  protocol: 'gemini-native',
  authMethods: ['cloud-identity'],
  defaultBaseUrl: 'https://aiplatform.googleapis.com',
  cloudIdentity: { strategy: 'google-adc', label: 'Google Cloud ADC (gcloud)' },
})

registerProviderDescriptor({
  id: 'google-vertex-anthropic',
  label: 'Google Vertex AI · Claude',
  kind: 'vendor',
  vendorId: 'anthropic',
  adapterId: 'anthropic',
  protocol: 'anthropic-messages',
  authMethods: ['cloud-identity'],
  defaultBaseUrl: 'https://aiplatform.googleapis.com',
  cloudIdentity: { strategy: 'google-adc', label: 'Google Cloud ADC (gcloud)' },
})

registerProviderDescriptor({
  id: 'amazon-bedrock',
  label: 'Amazon Bedrock',
  kind: 'vendor',
  vendorId: 'aws',
  adapterId: 'amazon-bedrock',
  protocol: 'bedrock-converse',
  authMethods: ['api-key', 'environment', 'cloud-identity'],
  defaultBaseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com',
  cloudIdentity: {
    strategy: 'aws-cli',
    label: 'AWS IAM Identity Center / IAM via AWS CLI',
  },
})

registerProviderDescriptor({
  id: 'azure-openai',
  label: 'Azure OpenAI',
  kind: 'vendor',
  vendorId: 'azure',
  adapterId: 'openai-compatible',
  protocol: 'openai-chat-completions',
  authMethods: ['api-key', 'cloud-identity'],
  defaultBaseUrl: 'https://YOUR_RESOURCE.openai.azure.com/openai/v1',
  cloudIdentity: {
    strategy: 'azure-cli',
    scope: AZURE_COGNITIVE_SERVICES_SCOPE,
    label: 'Microsoft Entra ID (Azure CLI)',
  },
})

function applyDescriptorModelDiscovery(adapter: ProviderAdapter, config: ProviderConfig): ProviderAdapter {
  const strategy = config.descriptorId ? descriptors.get(config.descriptorId)?.modelDiscovery?.strategy : undefined
  if (!strategy) return adapter
  const listModels: NonNullable<ProviderAdapter['listModels']> = signal => {
    if (strategy === 'ollama') return discoverOllamaModels(config, signal)
    if (strategy === 'lmstudio') return discoverLMStudioModels(config, signal)
    return discoverVLLMModels(config, signal)
  }
  return new Proxy(adapter, {
    get(target, property) {
      if (property === 'listModels') return listModels
      const value = Reflect.get(target, property, target) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/** Create a provider only through a registered, explicitly selected adapter. */
export function createProvider(config: ProviderConfig): ProviderAdapter {
  const adapterId = resolveAdapterId(config)
  const adapter = adapters.get(adapterId)
  if (!adapter) throw new UnsupportedProviderAdapterError(adapterId)

  validateProviderSelection(config, adapter)

  const selectedDescriptor = config.descriptorId ? descriptors.get(config.descriptorId) : undefined
  const cloudIdentity = config.authMethod === 'cloud-identity' ? selectedDescriptor?.cloudIdentity : undefined
  if (config.authMethod === 'cloud-identity' && !cloudIdentity) {
    throw new Error(`Provider descriptor "${config.descriptorId || adapterId}" does not implement a supported cloud-identity strategy.`)
  }
  if (config.authMethod === 'cloud-identity' && (config.apiKey || config.apiKeyEnv || config.credentialRef)) {
    throw new Error('Cloud-identity profiles cannot also carry API-key, environment, or credential-store references.')
  }
  const resolved: ProviderConfig = {
    ...config,
    adapterId: adapter.descriptor.id,
    protocol: adapter.descriptor.protocol,
    apiKey: config.apiKey || (config.apiKeyEnv ? process.env[config.apiKeyEnv] : undefined),
    ...(cloudIdentity?.strategy === 'azure-cli' ? { resolveAuthToken: createAzureCliTokenResolver(cloudIdentity) } : {}),
    ...(cloudIdentity?.strategy === 'aws-cli' ? { resolveAwsCredentials: createAwsCliCredentialsResolver(cloudIdentity, { profile: config.awsProfile || (typeof config.extra?.awsProfile === 'string' ? config.extra.awsProfile : undefined) }) } : {}),
    ...(cloudIdentity?.strategy === 'google-adc' ? { resolveAuthToken: createGoogleAdcTokenResolver(cloudIdentity) } : {}),
  }
  const instance = adapter.create(resolved)
  assertProviderAdapter(instance, adapter.descriptor, resolved)
  return enforceProviderAdapterContract(applyDescriptorModelDiscovery(instance, resolved))
}

registerProviderDescriptor({
  id: 'ollama',
  label: 'Ollama (local model runtime)',
  kind: 'vendor',
  vendorId: 'ollama',
  adapterId: 'openai-compatible',
  protocol: 'openai-chat-completions',
  authMethods: ['none', 'api-key', 'environment'],
  defaultBaseUrl: 'http://127.0.0.1:11434/v1',
  modelDiscovery: { strategy: 'ollama' },
})

registerProviderDescriptor({
  id: 'lmstudio',
  label: 'LM Studio (local model runtime)',
  kind: 'vendor',
  vendorId: 'lmstudio',
  adapterId: 'openai-compatible',
  protocol: 'openai-chat-completions',
  authMethods: ['none', 'api-key', 'environment'],
  defaultBaseUrl: 'http://127.0.0.1:1234/v1',
  modelDiscovery: { strategy: 'lmstudio' },
})

registerProviderDescriptor({
  id: 'vllm',
  label: 'vLLM (self-hosted inference)',
  kind: 'vendor',
  vendorId: 'vllm',
  adapterId: 'openai-compatible',
  protocol: 'openai-chat-completions',
  authMethods: ['none', 'api-key', 'environment'],
  defaultBaseUrl: 'http://127.0.0.1:8000/v1',
  modelDiscovery: { strategy: 'vllm' },
})

registerProviderDescriptor({
  id: 'llama-cpp',
  label: 'llama.cpp (local inference server)',
  kind: 'vendor',
  vendorId: 'llamacpp',
  adapterId: 'openai-compatible',
  protocol: 'openai-chat-completions',
  authMethods: ['none', 'api-key', 'environment'],
  defaultBaseUrl: 'http://127.0.0.1:8080/v1',
})

const PLACEHOLDER_PATTERN = /(?:YOUR_[A-Z0-9_]+|\{[^\s{}]+\}|<[^\s<>]+>|%7[bB][^\s%]+%7[dD]|%3[cC][^\s%]+%3[eE])/

export function findUnreplacedEndpointPlaceholder(rawUrl: string): string | undefined {
  const match = String(rawUrl || '').match(PLACEHOLDER_PATTERN)
  return match ? match[0] : undefined
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === 'localhost'
    || lower === 'localhost.localdomain'
    || lower === '::1'
    || lower === '[::1]'
    || /^127(?:\.\d{1,3}){3}$/.test(lower)
}

export interface ValidatedProviderEndpoint {
  readonly url: string
  readonly hostname: string
  readonly protocol: 'https:' | 'http:'
  readonly loopback: boolean
}

/**
 * Validate a provider base URL before making outbound requests.
 * Remote endpoints require HTTPS. Plain HTTP is allowed only for explicit
 * loopback hosts (or when an insecure exception is explicitly approved).
 * Embedded credentials, URL fragments, and unreplaced template placeholders are always rejected.
 */
export function validateProviderEndpoint(
  rawUrl: string,
  options: { allowInsecureRemote?: boolean } = {},
): ValidatedProviderEndpoint {
  const trimmed = String(rawUrl || '').trim()
  const placeholder = findUnreplacedEndpointPlaceholder(trimmed)
  if (placeholder) {
    throw new Error(`Provider endpoint URL contains an unreplaced placeholder (${placeholder}). Replace it with your actual account or resource value.`)
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid provider endpoint URL: ${JSON.stringify(rawUrl)}`)
  }
  if (!parsed.hostname) throw new Error('Provider endpoint URL must include a hostname')
  if (parsed.username || parsed.password) throw new Error('Provider endpoint URL must not embed credentials')
  if (parsed.hash) throw new Error('Provider endpoint URL must not include a fragment')
  const hostname = parsed.hostname.toLowerCase()
  const loopback = isLoopbackHost(hostname)
  const normalizedPath = parsed.pathname.replace(/\/+$/, '')
  const normalizedUrl = `${parsed.origin}${normalizedPath}${parsed.search}`
  if (parsed.protocol === 'https:') {
    return Object.freeze({ url: normalizedUrl, hostname, protocol: 'https:', loopback })
  }
  if (parsed.protocol === 'http:' && (loopback || options.allowInsecureRemote === true)) {
    return Object.freeze({ url: normalizedUrl, hostname, protocol: 'http:', loopback })
  }
  throw new Error(`Provider endpoint "${parsed.origin}" must use HTTPS (plain HTTP is allowed only for local loopback hosts).`)
}

// Maintained built-in hosted vendor and gateway descriptors (OpenAI Chat Completions adapter).
// Catalog membership declares the verified wire protocol and canonical base URL; it does not
// bypass explicit adapter selection or model capability checks.
const HOSTED_OPENAI_COMPATIBLE_DESCRIPTORS: readonly ProviderDescriptor[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    kind: 'vendor',
    vendorId: 'openai',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    kind: 'gateway',
    gatewayId: 'openrouter',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    kind: 'vendor',
    vendorId: 'deepseek',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
  },
  {
    id: 'moonshot',
    label: 'Moonshot / Kimi',
    kind: 'vendor',
    vendorId: 'moonshot',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://api.moonshot.ai/v1',
    defaultModel: 'kimi-k2-0711-preview',
  },
  {
    id: 'mistral',
    label: 'Mistral AI',
    kind: 'vendor',
    vendorId: 'mistral',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-large-latest',
  },
  {
    id: 'groq',
    label: 'Groq',
    kind: 'vendor',
    vendorId: 'groq',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
  },
  {
    id: 'together',
    label: 'Together AI',
    kind: 'gateway',
    gatewayId: 'together',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://api.together.xyz/v1',
  },
  {
    id: 'fireworks',
    label: 'Fireworks AI',
    kind: 'gateway',
    gatewayId: 'fireworks',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://api.fireworks.ai/inference/v1',
  },
  {
    id: 'cerebras',
    label: 'Cerebras',
    kind: 'vendor',
    vendorId: 'cerebras',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://api.cerebras.ai/v1',
  },
  {
    id: 'xai',
    label: 'xAI (Grok)',
    kind: 'vendor',
    vendorId: 'xai',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-3',
  },
  {
    id: 'nvidia',
    label: 'NVIDIA NIM',
    kind: 'gateway',
    gatewayId: 'nvidia',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
  },
  {
    id: 'novita',
    label: 'Novita AI',
    kind: 'gateway',
    gatewayId: 'novita',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://api.novita.ai/v3/openai',
  },
  {
    id: 'chutes',
    label: 'Chutes',
    kind: 'gateway',
    gatewayId: 'chutes',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://llm.chutes.ai/v1',
  },
  {
    id: 'perplexity',
    label: 'Perplexity',
    kind: 'vendor',
    vendorId: 'perplexity',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://api.perplexity.ai',
  },
  {
    id: 'cohere',
    label: 'Cohere (OpenAI-compatible)',
    kind: 'vendor',
    vendorId: 'cohere',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://api.cohere.ai/compatibility/v1',
  },
  {
    id: 'huggingface',
    label: 'Hugging Face Inference Router',
    kind: 'gateway',
    gatewayId: 'huggingface',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://router.huggingface.co/v1',
  },
  {
    id: 'cloudflare-workers-ai',
    label: 'Cloudflare Workers AI',
    kind: 'vendor',
    vendorId: 'cloudflare',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1',
    defaultModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  },
  {
    id: 'cloudflare-ai-gateway',
    label: 'Cloudflare AI Gateway',
    kind: 'gateway',
    vendorId: 'cloudflare',
    gatewayId: 'cloudflare-ai-gateway',
    adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions',
    authMethods: ['api-key', 'environment'],
    defaultBaseUrl: 'https://gateway.ai.cloudflare.com/v1/YOUR_ACCOUNT_ID/YOUR_GATEWAY_ID/compat',
  },
]

const CLOUDFLARE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/

export const CLOUDFLARE_API_KEY_ENV_NAMES = Object.freeze([
  'CLOUDFLARE_API_KEY',
  'CLOUDFLARE_WORKERS_AI_TOKEN',
  'CLOUDFLARE_API_TOKEN',
] as const)

/**
 * Resolve Cloudflare Workers AI / AI Gateway template placeholders from
 * explicit options or environment variables (`CLOUDFLARE_ACCOUNT_ID`,
 * `CLOUDFLARE_GATEWAY_ID`), adapted from OpenCode's Cloudflare provider plugins.
 */
export function resolveCloudflareEndpoint(
  descriptorId: string | undefined,
  baseUrl: string,
  options: {
    accountId?: string
    gatewayId?: string
    env?: Record<string, string | undefined>
  } = {},
): string {
  if (descriptorId !== 'cloudflare-workers-ai' && descriptorId !== 'cloudflare-ai-gateway') {
    return baseUrl
  }
  const env = options.env ?? process.env
  let resolved = String(baseUrl || '').trim()
  const rawAccountId = (options.accountId ?? env.CLOUDFLARE_ACCOUNT_ID ?? '').trim()
  if (rawAccountId && resolved.includes('YOUR_ACCOUNT_ID')) {
    if (!CLOUDFLARE_ID_RE.test(rawAccountId)) {
      throw new Error(`Invalid Cloudflare Account ID: ${JSON.stringify(rawAccountId)}`)
    }
    resolved = resolved.replaceAll('YOUR_ACCOUNT_ID', encodeURIComponent(rawAccountId))
  }
  if (descriptorId === 'cloudflare-ai-gateway') {
    const rawGatewayId = (options.gatewayId ?? env.CLOUDFLARE_GATEWAY_ID ?? '').trim()
    if (rawGatewayId && resolved.includes('YOUR_GATEWAY_ID')) {
      if (!CLOUDFLARE_ID_RE.test(rawGatewayId)) {
        throw new Error(`Invalid Cloudflare Gateway ID: ${JSON.stringify(rawGatewayId)}`)
      }
      resolved = resolved.replaceAll('YOUR_GATEWAY_ID', encodeURIComponent(rawGatewayId))
    }
  }
  return resolved
}

/** Resolve Cloudflare API token from OpenCode-compatible environment variable fallback order. */
export function resolveCloudflareApiKey(env: Record<string, string | undefined> = process.env): string | undefined {
  for (const name of CLOUDFLARE_API_KEY_ENV_NAMES) {
    const value = env[name]?.trim()
    if (value) return value
  }
  return undefined
}

for (const descriptor of HOSTED_OPENAI_COMPATIBLE_DESCRIPTORS) {
  registerProviderDescriptor(descriptor)
}
