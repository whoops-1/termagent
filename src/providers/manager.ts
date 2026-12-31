import path from 'node:path'
import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import { exists } from '../util/fs.js'
import type { Config, ProviderProfile } from '../config/config.js'
import type { ProviderAuthMethod } from './descriptors.js'
import type { ProviderCredentialActor } from './credentials.js'
import {
  createProviderCredential,
  getProviderCredential,
  getProviderCredentialSecret,
  getProviderCredentialStorePath,
  listProviderCredentials,
  removeProviderCredential,
  recordProviderCredentialActivation,
  revokeProviderCredential,
  updateProviderCredential,
  type ProviderCredentialAccount,
} from './credentials.js'
import { getProviderAdapter, getProviderDescriptor } from './registry.js'
import { resolveProviderOAuthAccessToken } from './oauth.js'
import { verifyAzureCliIdentity } from './cloud-identity.js'
import { verifyAwsCliIdentity } from './aws-bedrock-identity.js'
import { verifyGoogleAdcIdentity } from './google-vertex-identity.js'
import { resolveGoogleVertexProject, resolveGoogleVertexLocation, validateGoogleVertexProject, validateGoogleVertexLocation } from './google-vertex.js'
import { validateBedrockBaseUrl } from './bedrock.js'
import { resolveRuntimeStateRoot } from '../runtime/state-root.js'

export type ProviderManagerProfile = Omit<ProviderProfile, 'apiKey' | 'headers' | 'extra'> & {
  name: string
  apiKeyConfigured: boolean
}

export type ProviderManagerSnapshot = {
  profiles: ProviderManagerProfile[]
  activeName?: string
}

export type ProviderProfileDraft = {
  name: string
  /** Selected provider descriptor ID (legacy adapter IDs remain valid). */
  provider: string
  model: string
  baseUrl: string
  apiKey?: string
  apiKeyEnv?: string
  authMethod?: ProviderAuthMethod
  descriptorId?: string
  adapterId?: string
  providerId?: string
  vendorId?: string
  gatewayId?: string
  awsProfile?: string | null
  vertexProject?: string | null
  vertexLocation?: string | null
  headers?: Record<string, string>
}

const HOME = () => process.env.HOME || process.cwd()

export async function getProviderConfigPath(cwd: string): Promise<string> {
  const projectPath = path.join(cwd, '.termagent', 'config.json')
  if (await exists(projectPath)) return projectPath
  return path.join(resolveRuntimeStateRoot({ homeDir: HOME() }), 'config.json')
}

async function readConfigObject(filePath: string): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8')) as Record<string, unknown>
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return {}
    throw new Error(`Invalid TermAgent config: ${filePath}: ${(error as Error).message}`)
  }
}

async function writeConfigObject(filePath: string, config: Record<string, unknown>): Promise<void> {
  const directory = path.dirname(filePath)
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') await fs.chmod(directory, 0o700)
  const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`
  const handle = await fs.open(temporary, 'wx', 0o600)
  try {
    await handle.writeFile(`${JSON.stringify(config, null, 2)}\n`, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await fs.rename(temporary, filePath)
    if (process.platform !== 'win32') await fs.chmod(filePath, 0o600).catch(() => undefined)
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

function validateEnvironmentName(value: string): string {
  const name = value.trim()
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) throw new Error('Environment credential must use a valid environment-variable name')
  return name
}

function validateAwsProfile(value: string): string {
  const profile = value.trim()
  if (!profile || profile.length > 128 || /[\u0000-\u001f\u007f\[\]]/.test(profile)) {
    throw new Error('AWS profile name must be 1–128 characters and cannot contain control characters or brackets.')
  }
  return profile
}

function validateProviderBaseUrl(value: string): string {
  const input = value.trim()
  let endpoint: URL
  try { endpoint = new URL(input) } catch { throw new Error('Base URL must be a valid absolute HTTP or HTTPS URL.') }
  if (!['http:', 'https:'].includes(endpoint.protocol) || !endpoint.hostname) {
    throw new Error('Base URL must use HTTP or HTTPS and include a hostname.')
  }
  // Preserve legacy endpoint compatibility (some gateways use query parameters),
  // while still rejecting non-network URL schemes and malformed endpoints.
  return input.replace(/\/$/, '')
}

function validateAzureOpenAIBaseUrl(value: string): string {
  let endpoint: URL
  try { endpoint = new URL(value) } catch { throw new Error('Azure OpenAI base URL must be a valid HTTPS URL.') }
  const hostname = endpoint.hostname.toLowerCase()
  if (endpoint.protocol !== 'https:' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.openai\.azure\.com$/.test(hostname) || hostname.startsWith('your_resource.') || endpoint.port ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname.replace(/\/+$/, '') !== '/openai/v1') {
    throw new Error('Azure OpenAI requires an HTTPS resource endpoint ending in /openai/v1, for example https://my-resource.openai.azure.com/openai/v1.')
  }
  return endpoint.toString().replace(/\/$/, '')
}

function providerIdentity(profile: ProviderProfile): string {
  return profile.providerId || profile.vendorId || profile.gatewayId || profile.descriptorId || profile.provider
}

function safeCapabilities(value: ProviderProfile['capabilities']): ProviderProfile['capabilities'] {
  if (!value || typeof value !== 'object') return undefined
  const keys = ['tools', 'streaming', 'vision', 'audio', 'video', 'reasoning', 'structuredOutput', 'promptCaching', 'nativeTokenCounting'] as const
  const result: Record<string, boolean> = {}
  for (const key of keys) if (typeof value[key] === 'boolean') result[key] = value[key]!
  return Object.keys(result).length ? result : undefined
}

function safeProvenance(value: ProviderProfile['capabilityProvenance']): ProviderProfile['capabilityProvenance'] {
  if (!value || typeof value !== 'object') return undefined
  const sources = new Set(['catalog', 'provider-discovery', 'profile', 'user', 'inferred'])
  if (!sources.has(value.source)) return undefined
  return {
    source: value.source,
    ...(Number.isSafeInteger(value.observedAt) ? { observedAt: value.observedAt } : {}),
    ...(Number.isSafeInteger(value.updatedAt) ? { updatedAt: value.updatedAt } : {}),
  }
}

/** Keep profile-name references valid when a profile is renamed or removed. */
function updateProfileReferences(config: Record<string, unknown>, previous: string, next?: string): void {
  const routing = config.routing
  if (routing && typeof routing === 'object' && !Array.isArray(routing)) {
    for (const [role, target] of Object.entries(routing as Record<string, unknown>)) {
      if (target !== previous) continue
      if (next) (routing as Record<string, unknown>)[role] = next
      else delete (routing as Record<string, unknown>)[role]
    }
  }

  if (Array.isArray(config.fallbackProviders)) {
    config.fallbackProviders = (config.fallbackProviders as unknown[])
      .flatMap(target => target === previous ? (next ? [next] : []) : [target])
  }

  const smart = config.smartRouting
  if (smart && typeof smart === 'object' && !Array.isArray(smart)) {
    const record = smart as Record<string, unknown>
    let affected = false
    for (const key of ['simpleModel', 'strongModel']) {
      if (record[key] !== previous) continue
      affected = true
      record[key] = next || ''
    }
    if (affected && (!record.simpleModel || !record.strongModel)) record.enabled = false
  }
}

function profileHasSameIdentity(existing: ProviderProfile | undefined, selectedId: string, descriptorId: string | undefined, adapterId: string, requestedProviderId?: string): boolean {
  if (!existing || (existing.adapterId || existing.provider) !== adapterId) return false
  if (existing.descriptorId) return Boolean(descriptorId && existing.descriptorId === descriptorId)
  const currentIdentity = providerIdentity(existing)
  if (requestedProviderId && requestedProviderId !== currentIdentity) return false
  return existing.provider === selectedId || existing.providerId === selectedId || !requestedProviderId
}

async function hydrateProfile(profile: ProviderProfile): Promise<ProviderProfile> {
  if (!profile.credentialRef) return { ...profile, apiKey: profile.apiKey || (profile.apiKeyEnv ? process.env[profile.apiKeyEnv] : undefined) }
  let secret: string | undefined
  if (profile.authMethod === 'oauth' || profile.authMethod === 'device-code') {
    const descriptor = getProviderDescriptor(profile.descriptorId || profile.provider)
    const tokenConfig = profile.authMethod === 'device-code' ? descriptor?.deviceCode : descriptor?.oauth
    if (!tokenConfig) throw new Error(`Provider descriptor for profile "${profile.provider}" has no ${profile.authMethod} token configuration.`)
    secret = await resolveProviderOAuthAccessToken(profile.credentialRef, tokenConfig)
  } else {
    secret = await getProviderCredentialSecret(profile.credentialRef)
  }
  if (!secret) throw new Error(`Provider credential ${profile.credentialRef} is unavailable or expired. Reconnect or select another account.`)
  return { ...profile, apiKey: secret }
}

export async function listProviderProfiles(cwd: string, cfg: Config): Promise<ProviderManagerSnapshot> {
  const profiles = await Promise.all(Object.entries(cfg.providers || {}).map(async ([name, profile]) => {
    const credential = profile.credentialRef ? await getProviderCredential(profile.credentialRef) : undefined
    let safeBaseUrl = profile.baseUrl
    try {
      const endpoint = new URL(profile.baseUrl)
      endpoint.username = ''
      endpoint.password = ''
      endpoint.search = ''
      endpoint.hash = ''
      safeBaseUrl = endpoint.toString().replace(/\/$/, '')
    } catch { safeBaseUrl = '[custom endpoint]' }
    const safeVariants = profile.variants
      ? Object.fromEntries(Object.entries(profile.variants).map(([variantName, variant]) => [variantName, {
          ...(variant.reasoningEffort ? { reasoningEffort: variant.reasoningEffort } : {}),
          ...(Number.isFinite(variant.temperature) ? { temperature: variant.temperature } : {}),
          ...(Number.isFinite(variant.maxTokens) ? { maxTokens: variant.maxTokens } : {}),
        }]))
      : undefined
    return {
      provider: profile.provider,
      ...(profile.adapterId ? { adapterId: profile.adapterId } : {}),
      ...(profile.protocol ? { protocol: profile.protocol } : {}),
      ...(profile.descriptorId ? { descriptorId: profile.descriptorId } : {}),
      ...(profile.providerId ? { providerId: profile.providerId } : {}),
      ...(profile.vendorId ? { vendorId: profile.vendorId } : {}),
      ...(profile.gatewayId ? { gatewayId: profile.gatewayId } : {}),
      ...(profile.authMethod ? { authMethod: profile.authMethod } : {}),
      ...(profile.awsProfile ? { awsProfile: profile.awsProfile } : {}),
      ...(profile.vertexProject ? { vertexProject: profile.vertexProject } : {}),
      ...(profile.vertexLocation ? { vertexLocation: profile.vertexLocation } : {}),
      ...(profile.accountId ? { accountId: profile.accountId } : {}),
      ...(profile.credentialRef ? { credentialRef: profile.credentialRef } : {}),
      ...(profile.apiKeyEnv ? { apiKeyEnv: profile.apiKeyEnv } : {}),
      ...(safeCapabilities(profile.capabilities) ? { capabilities: safeCapabilities(profile.capabilities) } : {}),
      ...(safeProvenance(profile.capabilityProvenance) ? { capabilityProvenance: safeProvenance(profile.capabilityProvenance) } : {}),
      ...(safeProvenance(profile.contextWindowProvenance) ? { contextWindowProvenance: safeProvenance(profile.contextWindowProvenance) } : {}),
      ...(safeProvenance(profile.maxOutputTokensProvenance) ? { maxOutputTokensProvenance: safeProvenance(profile.maxOutputTokensProvenance) } : {}),
      ...(profile.temperature !== undefined ? { temperature: profile.temperature } : {}),
      ...(profile.maxTokens !== undefined ? { maxTokens: profile.maxTokens } : {}),
      ...(profile.maxOutputTokens !== undefined ? { maxOutputTokens: profile.maxOutputTokens } : {}),
      ...(profile.contextWindow !== undefined ? { contextWindow: profile.contextWindow } : {}),
      ...(profile.streamIdleTimeoutMs !== undefined ? { streamIdleTimeoutMs: profile.streamIdleTimeoutMs } : {}),
      ...(safeVariants ? { variants: safeVariants } : {}),
      model: profile.model,
      baseUrl: safeBaseUrl,
      name,
      apiKeyConfigured: Boolean(credential?.status === 'active' || profile.apiKey || (profile.apiKeyEnv && process.env[profile.apiKeyEnv]) || profile.authMethod === 'cloud-identity'),
    }
  }))
  const activeName = cfg.providers?.[cfg.provider] ? cfg.provider : undefined
  return { profiles, activeName }
}

export function profileFromDraft(draft: ProviderProfileDraft, existing?: ProviderProfile): ProviderProfile {
  const selectedId = (draft.descriptorId || draft.provider).trim()
  const descriptor = getProviderDescriptor(selectedId)
  const legacyAdapter = getProviderAdapter(selectedId)
  const existingAdapter = existing?.adapterId ? getProviderAdapter(existing.adapterId) : undefined
  const existingIdentityMatches = Boolean(existing && (existing.providerId === selectedId || existing.provider === selectedId))
  if (draft.descriptorId && !descriptor) throw new Error(`Unknown provider descriptor "${draft.descriptorId}". Choose a registered provider type.`)
  if (!descriptor && !legacyAdapter && !draft.adapterId && !(existingIdentityMatches && existingAdapter)) {
    throw new Error(`Unknown provider descriptor or adapter "${selectedId}". Choose a registered provider type.`)
  }
  const adapterId = draft.adapterId?.trim() || descriptor?.adapterId || legacyAdapter?.id || (existingIdentityMatches ? existingAdapter?.id : undefined)
  if (!adapterId || !getProviderAdapter(adapterId)) throw new Error(`Unknown provider adapter "${adapterId || selectedId}". Choose a registered provider type.`)
  const adapter = getProviderAdapter(adapterId)!
  if (descriptor && descriptor.protocol !== adapter.protocol) throw new Error(`Provider descriptor "${descriptor.id}" does not match adapter "${adapterId}".`)

  const requestedProviderId = draft.providerId?.trim() || descriptor?.vendorId || descriptor?.gatewayId
  const sameIdentity = profileHasSameIdentity(existing, selectedId, descriptor?.id, adapterId, requestedProviderId)
  const vendorId = draft.vendorId?.trim() || descriptor?.vendorId || (sameIdentity ? existing?.vendorId : undefined)
  const gatewayId = draft.gatewayId?.trim() || descriptor?.gatewayId || (sameIdentity ? existing?.gatewayId : undefined)
  const profile: ProviderProfile = {
    ...(existing || {}),
    provider: adapterId,
    adapterId,
    protocol: descriptor?.protocol || adapter.protocol,
    ...(descriptor ? { descriptorId: descriptor.id } : { descriptorId: undefined }),
    providerId: draft.providerId?.trim() || descriptor?.vendorId || descriptor?.gatewayId || (sameIdentity ? (existing?.providerId || existing?.vendorId || existing?.gatewayId || selectedId) : draft.name.trim()),
    ...(vendorId ? { vendorId } : { vendorId: undefined }),
    ...(gatewayId ? { gatewayId } : { gatewayId: undefined }),
    model: draft.model.trim(),
    baseUrl: draft.baseUrl.trim(),
  }
  if (draft.awsProfile !== undefined) {
    if (draft.awsProfile === null || draft.awsProfile.trim() === '') delete profile.awsProfile
    else {
      if (descriptor?.cloudIdentity?.strategy !== 'aws-cli') throw new Error('AWS profiles can only be selected for AWS CLI-backed provider identities.')
      profile.awsProfile = validateAwsProfile(draft.awsProfile)
    }
  } else if (!sameIdentity) {
    delete profile.awsProfile
  }
  if (draft.vertexProject !== undefined || draft.vertexLocation !== undefined || descriptor?.cloudIdentity?.strategy === 'google-adc') {
    if (descriptor?.cloudIdentity?.strategy !== 'google-adc') throw new Error('Google Vertex project and location can only be selected for Google ADC provider identities.')
    const requestedProject = draft.vertexProject === null ? '' : draft.vertexProject?.trim()
    const requestedLocation = draft.vertexLocation === null ? '' : draft.vertexLocation?.trim()
    const priorProject = sameIdentity ? existing?.vertexProject : undefined
    const priorLocation = sameIdentity ? existing?.vertexLocation : undefined
    const project = requestedProject || priorProject || resolveGoogleVertexProject()
    if (!project) throw new Error('Google Vertex requires a project ID. Enter one in the profile or set GOOGLE_CLOUD_PROJECT.')
    profile.vertexProject = validateGoogleVertexProject(project)
    profile.vertexLocation = validateGoogleVertexLocation(requestedLocation || priorLocation || resolveGoogleVertexLocation())
  } else if (!sameIdentity) {
    delete profile.vertexProject
    delete profile.vertexLocation
  }
  // A provider identity change must never carry an account or credential reference
  // from the previous provider, even when both use the same wire adapter.
  if (sameIdentity && existing?.credentialRef) profile.credentialRef = existing.credentialRef
  if (sameIdentity && existing?.accountId) profile.accountId = existing.accountId
  if (!sameIdentity) { delete profile.credentialRef; delete profile.accountId; delete profile.authMethod }
  if (draft.headers !== undefined) {
    const validatedHeaders: Record<string, string> = {}
    for (const [rawKey, rawVal] of Object.entries(draft.headers)) {
      const key = String(rawKey).trim()
      const val = String(rawVal).trim()
      if (!key || !/^[A-Za-z0-9-]+$/.test(key) || key.length > 128) throw new Error(`Invalid provider header name: ${rawKey}`)
      if (!val || /[\r\n]/.test(val) || val.length > 1024) throw new Error(`Invalid provider header value for ${key}`)
      if (/^(?:authorization|proxy-authorization|cookie|x-api-key|api-key)$/i.test(key)) {
        throw new Error(`Header "${key}" cannot be stored in profile headers; use apiKey or apiKeyEnv instead.`)
      }
      validatedHeaders[key] = val
    }
    if (Object.keys(validatedHeaders).length) profile.headers = validatedHeaders
    else delete profile.headers
  }
  const envName = draft.apiKeyEnv?.trim() || existing?.apiKeyEnv
  if (envName) profile.apiKeyEnv = validateEnvironmentName(envName)
  else delete profile.apiKeyEnv
  delete profile.apiKey
  return profile
}

export async function saveProviderProfile(cwd: string, draft: ProviderProfileDraft, existingName?: string): Promise<{ name: string; profile: ProviderProfile; path: string }> {
  const name = draft.name.trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) throw new Error('Provider name must be 1-64 characters and use only letters, numbers, ., _, or -.')
  if (!draft.model.trim()) throw new Error('Model is required.')
  if (draft.model.trim().length > 256) throw new Error('Model must be 256 characters or fewer.')
  if (!draft.baseUrl.trim()) throw new Error('Base URL is required.')
  if (draft.baseUrl.trim().length > 2048) throw new Error('Base URL must be 2,048 characters or fewer.')
  let baseUrl = validateProviderBaseUrl(draft.baseUrl)

  const filePath = await getProviderConfigPath(cwd)
  const config = await readConfigObject(filePath)
  const providers = (config.providers && typeof config.providers === 'object' && !Array.isArray(config.providers) ? config.providers : {}) as Record<string, ProviderProfile>
  const existing = existingName ? providers[existingName] : undefined
  if (existingName && !existing) throw new Error(`Unknown provider profile: ${existingName}`)
  const profile = profileFromDraft({ ...draft, baseUrl }, existing)
  profile.baseUrl = baseUrl
  const sameIdentity = Boolean(existing && providerIdentity(existing) === providerIdentity(profile))
  const enteredKey = draft.apiKey?.trim()
  const requestedAuth = draft.authMethod
  const descriptor = profile.descriptorId ? getProviderDescriptor(profile.descriptorId) : undefined
  if (descriptor?.id === 'azure-openai') baseUrl = validateAzureOpenAIBaseUrl(baseUrl)
  if (descriptor?.id === 'amazon-bedrock') baseUrl = validateBedrockBaseUrl(baseUrl)
  profile.baseUrl = baseUrl
  const linkedCredential = profile.credentialRef ? await getProviderCredential(profile.credentialRef) : undefined
  const inferredCredentialAuth = profile.credentialRef ? (linkedCredential?.type || 'api-key') : undefined
  const effectiveAuth = requestedAuth || (enteredKey ? 'api-key' : inferredCredentialAuth || (sameIdentity && existing?.apiKey
    ? 'api-key'
    : sameIdentity && existing?.authMethod === 'cloud-identity' ? 'cloud-identity'
    : profile.apiKeyEnv ? 'environment' : 'none'))
  if (descriptor && !descriptor.authMethods.includes(effectiveAuth)) {
    throw new Error(`Authentication method "${effectiveAuth}" is not supported by provider descriptor "${descriptor.id}". Supported methods: ${descriptor.authMethods.join(', ')}.`)
  }
  if (effectiveAuth === 'oauth' && (!descriptor?.oauth || !descriptor.authMethods.includes('oauth'))) {
    throw new Error('OAuth authentication requires a provider descriptor with validated public-client PKCE configuration.')
  }
  if (effectiveAuth === 'device-code' && (!descriptor?.deviceCode || !descriptor.authMethods.includes('device-code'))) {
    throw new Error('Device-code authentication requires a provider descriptor with validated public-client device authorization configuration.')
  }
  if (effectiveAuth === 'command' && (!descriptor?.commandAuth || !descriptor.authMethods.includes('command'))) {
    throw new Error('Command authentication requires a trusted provider descriptor with a validated commandAuth configuration.')
  }
  if (effectiveAuth === 'cloud-identity' && (!descriptor?.cloudIdentity || !descriptor.authMethods.includes('cloud-identity'))) {
    throw new Error('Cloud identity requires a provider descriptor with a supported provider-specific identity strategy.')
  }
  if (requestedAuth && !['api-key', 'environment', 'none', 'oauth', 'device-code', 'command', 'cloud-identity'].includes(requestedAuth)) {
    throw new Error(`Provider authentication method "${requestedAuth}" is not implemented yet. This increment supports api-key, environment, none, descriptor-declared oauth, device-code, command and provider-specific cloud identity.`)
  }
  if (effectiveAuth === 'environment' && enteredKey) throw new Error('Choose either an API key or environment-variable authentication, not both.')
  if (effectiveAuth === 'none' && enteredKey) throw new Error('No-auth mode cannot be saved with an API key value.')
  if ((effectiveAuth === 'oauth' || effectiveAuth === 'device-code' || effectiveAuth === 'command' || effectiveAuth === 'cloud-identity') && (enteredKey || draft.apiKeyEnv?.trim())) throw new Error(`${effectiveAuth === 'oauth' ? 'OAuth' : effectiveAuth === 'device-code' ? 'Device-code' : effectiveAuth === 'command' ? 'Command-auth' : 'Cloud-identity'} mode cannot include an API key or environment-variable credential.`)
  if (effectiveAuth === 'api-key' && !enteredKey && !profile.credentialRef && !(sameIdentity && existing?.apiKey)) throw new Error('API-key authentication requires a key or an existing credential account.')
  let createdCredential: ProviderCredentialAccount | undefined
  let inMemorySecret: string | undefined

  if (effectiveAuth === 'oauth' || effectiveAuth === 'device-code') {
    const tokenConfig = effectiveAuth === 'device-code' ? descriptor!.deviceCode! : descriptor!.oauth!
    const attached = sameIdentity && profile.credentialRef ? await getProviderCredential(profile.credentialRef) : undefined
    if (profile.credentialRef && attached?.type !== 'oauth') {
      delete profile.credentialRef
      delete profile.accountId
    }
    if (attached?.type === 'oauth' && attached.providerId !== providerIdentity(profile)) {
      delete profile.credentialRef
      delete profile.accountId
    }
    if (profile.credentialRef) {
      inMemorySecret = await resolveProviderOAuthAccessToken(profile.credentialRef, tokenConfig)
      if (!inMemorySecret) throw new Error('The attached OAuth account is expired or revoked. Reconnect the provider before saving this profile.')
    }
    profile.authMethod = effectiveAuth
    delete profile.apiKeyEnv
  } else if (effectiveAuth === 'command') {
    const attached = sameIdentity && profile.credentialRef ? await getProviderCredential(profile.credentialRef) : undefined
    if (profile.credentialRef && (attached?.type !== 'api-key' || attached.providerId !== providerIdentity(profile))) {
      delete profile.credentialRef
      delete profile.accountId
    }
    if (profile.credentialRef) {
      inMemorySecret = await getProviderCredentialSecret(profile.credentialRef)
      if (!inMemorySecret) throw new Error('The attached command-auth account is expired or revoked. Reconnect the provider before saving this profile.')
    }
    profile.authMethod = 'command'
    delete profile.apiKeyEnv
  } else if (effectiveAuth === 'cloud-identity') {
    // Azure CLI owns the identity lifecycle. Validate the current CLI login, but never persist its short-lived token.
    if (descriptor!.cloudIdentity!.strategy === 'azure-cli') await verifyAzureCliIdentity(descriptor!.cloudIdentity!)
    else if (descriptor!.cloudIdentity!.strategy === 'aws-cli') await verifyAwsCliIdentity(descriptor!.cloudIdentity!, profile.awsProfile)
    else if (descriptor!.cloudIdentity!.strategy === 'google-adc') await verifyGoogleAdcIdentity(descriptor!.cloudIdentity!)
    delete profile.credentialRef
    delete profile.accountId
    delete profile.apiKeyEnv
    delete profile.apiKey
    profile.authMethod = 'cloud-identity'
  } else if (effectiveAuth === 'none') {
    delete profile.credentialRef
    delete profile.accountId
    delete profile.apiKeyEnv
    profile.authMethod = 'none'
  } else if (requestedAuth === 'environment') {
    if (!profile.apiKeyEnv) throw new Error('Environment authentication requires apiKeyEnv.')
    delete profile.credentialRef
    delete profile.accountId
    profile.authMethod = 'environment'
  } else if (enteredKey) {
    createdCredential = await createProviderCredential({
      providerId: providerIdentity(profile),
      accountId: sameIdentity ? existing?.accountId : undefined,
      label: name,
      value: draft.apiKey!,
    })
    profile.credentialRef = createdCredential.id
    profile.accountId = createdCredential.accountId
    profile.authMethod = 'api-key'
    delete profile.apiKeyEnv
    inMemorySecret = draft.apiKey
  } else if (profile.credentialRef) {
    inMemorySecret = await getProviderCredentialSecret(profile.credentialRef)
    if (!inMemorySecret) throw new Error(`Provider credential ${profile.credentialRef} is unavailable. Enter a new key or select another account.`)
    profile.authMethod = 'api-key'
    delete profile.apiKeyEnv
  } else if (sameIdentity && existing?.apiKey) {
    // Legacy migration is write-before-delete: the old config remains untouched
    // until the credential record is durable and the new profile reference lands.
    createdCredential = await createProviderCredential({
      providerId: providerIdentity(profile),
      accountId: existing.accountId,
      label: name,
      value: existing.apiKey,
    })
    profile.credentialRef = createdCredential.id
    profile.accountId = createdCredential.accountId
    profile.authMethod = 'api-key'
    delete profile.apiKeyEnv
    inMemorySecret = existing.apiKey
  } else if (profile.apiKeyEnv) {
    delete profile.credentialRef
    delete profile.accountId
    profile.authMethod = 'environment'
  } else {
    profile.authMethod = 'none'
    delete profile.accountId
    delete profile.credentialRef
  }
  delete profile.apiKey

  providers[name] = profile
  if (existingName && existingName !== name) {
    delete providers[existingName]
    updateProfileReferences(config, existingName, name)
  }
  config.providers = providers
  const requiresConnectedAccount = effectiveAuth === 'oauth' || effectiveAuth === 'device-code' || effectiveAuth === 'command'
  const shouldSelect = (!config.provider && (!requiresConnectedAccount || Boolean(profile.credentialRef))) ||
    (existingName && config.provider === existingName && (!requiresConnectedAccount || Boolean(profile.credentialRef)))
  if (shouldSelect) {
    config.provider = name
    config.model = profile.model
    config.baseUrl = profile.baseUrl
    config.apiKeyEnv = profile.apiKeyEnv || ''
  }
  if (existingName && config.provider === existingName && requiresConnectedAccount && !profile.credentialRef) {
    throw new Error(`Connect a ${effectiveAuth === 'device-code' ? 'device-code' : effectiveAuth === 'command' ? 'command-auth' : 'OAuth'} account before changing the active profile to ${effectiveAuth} authentication.`)
  }
  try {
    await writeConfigObject(filePath, config)
  } catch (error) {
    if (createdCredential) await removeProviderCredential(createdCredential.id).catch(() => false)
    throw error
  }

  const hydrated = { ...profile, apiKey: inMemorySecret || (profile.apiKeyEnv ? process.env[profile.apiKeyEnv] : undefined) }
  return { name, profile: hydrated, path: filePath }
}

export async function removeProviderProfile(cwd: string, name: string): Promise<{ removed: ProviderProfile; path: string; nextActive?: string }> {
  const filePath = await getProviderConfigPath(cwd)
  const config = await readConfigObject(filePath)
  const providers = (config.providers && typeof config.providers === 'object' && !Array.isArray(config.providers) ? config.providers : {}) as Record<string, ProviderProfile>
  const removed = providers[name]
  if (!removed) throw new Error(`Unknown provider profile: ${name}`)
  delete providers[name]
  config.providers = providers

  let nextActive: string | undefined
  if (config.provider === name) {
    const remaining = Object.keys(providers)
    nextActive = remaining[0]
    if (nextActive) {
      const next = providers[nextActive]!
      config.provider = nextActive
      config.model = next.model
      config.baseUrl = next.baseUrl
      config.apiKeyEnv = next.apiKeyEnv || ''
    } else {
      delete config.provider
      delete config.model
      delete config.baseUrl
      delete config.apiKeyEnv
    }
  }
  updateProfileReferences(config, name, nextActive)
  await writeConfigObject(filePath, config)
  const { apiKey: _secret, ...safeRemoved } = removed
  // Credential accounts outlive profile labels. Explicit account removal/revocation
  // is a separate operation, so detached tasks can retain their pinned credential.
  return { removed: safeRemoved, path: filePath, nextActive }
}

export async function setActiveProviderProfile(cwd: string, name: string): Promise<{ profile: ProviderProfile; path: string }> {
  const filePath = await getProviderConfigPath(cwd)
  const config = await readConfigObject(filePath)
  const providers = (config.providers && typeof config.providers === 'object' && !Array.isArray(config.providers) ? config.providers : {}) as Record<string, ProviderProfile>
  const stored = providers[name]
  if (!stored) throw new Error(`Unknown provider profile: ${name}`)
  if ((stored.authMethod === 'oauth' || stored.authMethod === 'device-code' || stored.authMethod === 'command') && !stored.credentialRef) throw new Error(`${stored.authMethod === 'device-code' ? 'Device-code' : stored.authMethod === 'command' ? 'Command-auth' : 'OAuth'} provider profile has no connected account. Complete sign-in before activating it.`)
  if (stored.authMethod === 'cloud-identity') {
    const descriptor = getProviderDescriptor(stored.descriptorId || stored.provider)
    if (!descriptor?.cloudIdentity) throw new Error('This provider no longer declares its cloud-identity strategy.')
    if (descriptor.cloudIdentity.strategy === 'azure-cli') await verifyAzureCliIdentity(descriptor.cloudIdentity)
    else if (descriptor.cloudIdentity.strategy === 'aws-cli') await verifyAwsCliIdentity(descriptor.cloudIdentity, stored.awsProfile)
    else if (descriptor.cloudIdentity.strategy === 'google-adc') await verifyGoogleAdcIdentity(descriptor.cloudIdentity)
  }
  const profile = await hydrateProfile(stored)
  config.provider = name
  config.model = profile.model
  config.baseUrl = profile.baseUrl
  config.apiKeyEnv = profile.apiKeyEnv || ''
  await writeConfigObject(filePath, config)
  return { profile, path: filePath }
}

export async function useEnvironmentProvider(cwd: string): Promise<{ path: string }> {
  const filePath = await getProviderConfigPath(cwd)
  const config = await readConfigObject(filePath)
  delete config.provider
  delete config.model
  delete config.baseUrl
  delete config.apiKeyEnv
  await writeConfigObject(filePath, config)
  return { path: filePath }
}

export async function listProviderCredentialAccounts(providerId?: string): Promise<ProviderCredentialAccount[]> {
  return listProviderCredentials(providerId)
}

export async function getProviderCredentialAccount(id: string): Promise<ProviderCredentialAccount | undefined> {
  return getProviderCredential(id)
}

export async function createProviderCredentialAccount(input: { providerId: string; value: string; label?: string; accountId?: string; expiresAt?: number }): Promise<ProviderCredentialAccount> {
  return createProviderCredential(input)
}

export async function renameProviderCredentialAccount(id: string, label: string): Promise<ProviderCredentialAccount> {
  return updateProviderCredential(id, { label })
}

export async function setProviderCredentialExpiry(id: string, expiresAt: number | null): Promise<ProviderCredentialAccount> {
  return updateProviderCredential(id, { expiresAt })
}

export async function revokeProviderCredentialAccount(id: string): Promise<ProviderCredentialAccount> {
  return revokeProviderCredential(id)
}

export async function removeProviderCredentialAccount(id: string): Promise<boolean> {
  return removeProviderCredential(id)
}

export async function activateProviderCredentialAccount(cwd: string, profileName: string, credentialId: string, options: { actor?: ProviderCredentialActor; recordAudit?: boolean; authMethod?: ProviderAuthMethod; expectedDescriptorId?: string } = {}): Promise<{ profile: ProviderProfile; path: string }> {
  const filePath = await getProviderConfigPath(cwd)
  const config = await readConfigObject(filePath)
  const providers = (config.providers && typeof config.providers === 'object' && !Array.isArray(config.providers) ? config.providers : {}) as Record<string, ProviderProfile>
  const current = providers[profileName]
  if (!current) throw new Error(`Unknown provider profile: ${profileName}`)
  const currentDescriptorId = current.descriptorId || current.provider
  if (options.expectedDescriptorId && currentDescriptorId !== options.expectedDescriptorId) throw new Error('Provider profile changed during command authentication')
  const account = await getProviderCredential(credentialId)
  if (!account) throw new Error(`Unknown provider credential: ${credentialId}`)
  if (account.providerId !== providerIdentity(current)) throw new Error('Credential account belongs to a different provider identity')
  let secret: string | undefined
  let attachedAuthMethod: ProviderAuthMethod = options.authMethod || (current.authMethod === 'command' && account.type === 'api-key' ? 'command' : account.type)
  if (attachedAuthMethod === 'command' && current.authMethod !== 'command') throw new Error('Provider profile changed during command authentication')
  if (account.type === 'oauth') {
    const descriptor = getProviderDescriptor(current.descriptorId || current.provider)
    if (current.authMethod === 'device-code') {
      if (!descriptor?.deviceCode || !descriptor.authMethods.includes('device-code')) throw new Error('This provider profile does not implement OAuth device-code authentication')
      secret = await resolveProviderOAuthAccessToken(credentialId, descriptor.deviceCode)
      attachedAuthMethod = 'device-code'
    } else {
      if (!descriptor?.oauth || !descriptor.authMethods.includes('oauth')) throw new Error('This provider profile does not implement OAuth PKCE authentication')
      secret = await resolveProviderOAuthAccessToken(credentialId, descriptor.oauth)
      attachedAuthMethod = 'oauth'
    }
  } else {
    if (attachedAuthMethod === 'command') {
      const descriptor = getProviderDescriptor(current.descriptorId || current.provider)
      if (!descriptor?.commandAuth || !descriptor.authMethods.includes('command')) throw new Error('This provider profile does not implement command authentication')
    } else if (attachedAuthMethod !== 'api-key') {
      throw new Error('The selected authentication method is incompatible with an API-key credential account')
    }
    secret = await getProviderCredentialSecret(credentialId)
  }
  if (!secret) throw new Error('Credential account is expired or revoked')
  const profile: ProviderProfile = { ...current, credentialRef: account.id, accountId: account.accountId, authMethod: attachedAuthMethod }
  delete profile.apiKey
  delete profile.apiKeyEnv
  providers[profileName] = profile
  config.providers = providers
  if (config.provider === profileName) config.apiKeyEnv = ''
  await writeConfigObject(filePath, config)
  if (options.recordAudit !== false) await recordProviderCredentialActivation(credentialId, { actor: options.actor })
  return { profile: { ...profile, apiKey: secret }, path: filePath }
}

export function getProviderCredentialStorageInfo(): { path: string; assurance: 'owner-only-plaintext'; encryptedAtRest: false } {
  return { path: getProviderCredentialStorePath(), assurance: 'owner-only-plaintext', encryptedAtRest: false }
}
