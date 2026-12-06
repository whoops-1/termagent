/**
 * Provider identity and transport contracts.
 *
 * Provider IDs identify the service or route selected by a user. Adapter IDs
 * identify the wire protocol implementation. They are deliberately separate:
 * many vendors and gateways can use one adapter, and one vendor may expose
 * multiple protocols.
 */

export type ProviderProtocol =
  | 'openai-chat-completions'
  | 'anthropic-messages'
  | 'gemini-native'
  | (string & {})

export type ProviderAuthMethod =
  | 'api-key'
  | 'environment'
  | 'none'
  | 'oauth'
  | 'device-code'
  | 'command'
  | 'cloud-identity'
  | 'custom'

export type ProviderDescriptorKind = 'vendor' | 'gateway' | 'custom'
export type ProviderMetadataSource = 'catalog' | 'provider-discovery' | 'profile' | 'user' | 'inferred'
export type ProviderCapabilitySupport = 'supported' | 'model-dependent' | 'optional' | 'unsupported'

export interface ProviderModelCapabilities {
  tools?: boolean
  streaming?: boolean
  vision?: boolean
  audio?: boolean
  video?: boolean
  reasoning?: boolean
  structuredOutput?: boolean
  promptCaching?: boolean
  nativeTokenCounting?: boolean
}

export interface ProviderMetadataProvenance {
  source: ProviderMetadataSource
  observedAt?: number
  updatedAt?: number
  detail?: string
}

/** Safe identity and account references carried by a provider profile/route. */
export interface ProviderProfileMetadata {
  /** Descriptor identity, independent of the selected transport adapter. */
  descriptorId?: string
  /** Stable vendor/service identity, e.g. `deepseek` or `anthropic`. */
  providerId?: string
  vendorId?: string
  gatewayId?: string
  /** Explicit wire adapter. `provider` remains the legacy adapter selector. */
  adapterId?: string
  protocol?: ProviderProtocol
  /** Auth/account references only. Secret values remain in the legacy key fields or future credential service. */
  authMethod?: ProviderAuthMethod
  /** Selected local AWS shared-config profile for AWS CLI-backed Bedrock identity. This is not secret material. */
  awsProfile?: string
  /** Google Cloud project and Vertex location; identifiers only, never credentials. */
  vertexProject?: string
  vertexLocation?: string
  accountId?: string
  credentialRef?: string
  /** Provider-specific headers; adapters decide which names are safe for their protocol. */
  headers?: Record<string, string>
  /** Per-model capability overrides; omission means unknown, not false. */
  capabilities?: ProviderModelCapabilities
  capabilityProvenance?: ProviderMetadataProvenance
  contextWindowProvenance?: ProviderMetadataProvenance
  maxOutputTokensProvenance?: ProviderMetadataProvenance
}

/** Capabilities of a protocol implementation, not a guarantee for every model. */
export interface ProviderProtocolCapabilities {
  streaming: ProviderCapabilitySupport
  toolCalls: ProviderCapabilitySupport
  imageInput: ProviderCapabilitySupport
  /** Whether this protocol can lower PDF/document attachments into native request content. */
  documentInput?: ProviderCapabilitySupport
  reasoning: ProviderCapabilitySupport
  nativeTokenCounting: ProviderCapabilitySupport
  /** Whether the adapter implements provider-native model listing. Omitted means unsupported. */
  modelDiscovery?: ProviderCapabilitySupport
}

/** Registration metadata for one executable transport adapter. */
export interface ProviderAdapterDescriptor {
  id: string
  label: string
  protocol: ProviderProtocol
  capabilities: Readonly<ProviderProtocolCapabilities>
}

/** Trusted discovery implementation selected by a provider descriptor. */
export type ProviderModelDiscoveryStrategy = 'ollama' | 'lmstudio' | 'vllm'

export interface ProviderModelDiscoveryConfiguration {
  strategy: ProviderModelDiscoveryStrategy
}

/** User-facing provider/vendor/gateway descriptor which selects an adapter. */
/** Shared public-client token endpoint contract. Client secrets are never accepted. */
export interface ProviderOAuthTokenConfiguration {
  tokenUrl: string
  clientId: string
  scopes: readonly string[]
  /** OAuth Resource Indicator for the protected resource being accessed. */
  resource?: string
}

/** OAuth 2.1 public-client metadata. PKCE S256 is mandatory. */
export interface ProviderOAuthConfiguration extends ProviderOAuthTokenConfiguration {
  authorizationUrl: string
  redirectUri: string
  /** Provider-specific, non-secret parameters such as audience or prompt. */
  authorizationParams?: Readonly<Record<string, string>>
}

/** RFC 8628 OAuth Device Authorization Grant metadata for headless/mobile clients. */
export interface ProviderDeviceCodeConfiguration extends ProviderOAuthTokenConfiguration {
  deviceAuthorizationUrl: string
  /** Provider-specific, non-secret parameters; client_id and scope are reserved. */
  deviceAuthorizationParams?: Readonly<Record<string, string>>
  /** Additional HTTPS hostnames permitted for verification URLs. Defaults to the device endpoint host. */
  verificationUriHosts?: readonly string[]
}

/** Trusted local command that prints one provider credential to stdout. Executed without a shell. */
export interface ProviderCommandAuthConfiguration {
  /** Fixed argv vector; argv[0] is the executable. No shell expansion or interpolation is performed. */
  command: readonly string[]
  /** Hard process deadline. Defaults to 30 seconds and is capped at 120 seconds. */
  timeoutMs?: number
  /** Safe display label only; the command and arguments are never projected to clients. */
  label?: string
}

export interface ProviderCommandAuthSummary {
  label: string
  timeoutMs: number
}

/** Fixed provider-owned cloud identity strategy. Secrets and access tokens are never part of this descriptor. */
export type ProviderCloudIdentityConfiguration =
  | { strategy: 'azure-cli'; scope: string; label?: string }
  | { strategy: 'aws-cli'; label?: string }
  | { strategy: 'google-adc'; label?: string }

export interface ProviderCloudIdentitySummary {
  strategy: ProviderCloudIdentityConfiguration['strategy']
  label: string
}

export type ProviderDescriptorCatalogEntry = Omit<ProviderDescriptor, 'commandAuth' | 'cloudIdentity'> & {
  commandAuth?: ProviderCommandAuthSummary
  cloudIdentity?: ProviderCloudIdentitySummary
}

export interface ProviderDescriptor {
  id: string
  label: string
  kind: ProviderDescriptorKind
  adapterId: string
  protocol: ProviderProtocol
  authMethods: readonly ProviderAuthMethod[]
  vendorId?: string
  gatewayId?: string
  defaultBaseUrl?: string
  defaultModel?: string
  /** Uses a provider-native local-runtime catalog instead of the adapter's standard /models endpoint. */
  modelDiscovery?: ProviderModelDiscoveryConfiguration
  oauth?: ProviderOAuthConfiguration
  deviceCode?: ProviderDeviceCodeConfiguration
  /** Trusted local executable used to obtain a credential, when command auth is declared. */
  commandAuth?: ProviderCommandAuthConfiguration
  /** Provider-specific CLI/SDK default-credential chain; tokens are resolved in memory at request time. */
  cloudIdentity?: ProviderCloudIdentityConfiguration
}
