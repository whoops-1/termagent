import crypto from 'node:crypto'
import { VERSION } from '../version.js'
import type { MCPServer, MCPServerOAuthConfiguration } from '../config/config.js'
import type { ProviderCredentialAccount, ProviderCredentialService } from '../providers/credentials.js'
import {
  createOAuthPkceChallenge,
  createOAuthPkceVerifier,
  exchangeProviderOAuthAuthorizationCode,
  parseOAuthRedirect,
} from '../providers/oauth.js'

type JsonRecord = Record<string, unknown>
type OAuthMetadata = {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  code_challenge_methods_supported: string[]
  registration_endpoint?: string
  client_id_metadata_document_supported?: boolean
  authorization_response_iss_parameter_supported?: boolean
  scopes_supported?: string[]
  token_endpoint_auth_methods_supported?: string[]
}
type ResourceMetadata = {
  resource?: string
  authorization_servers: string[]
  scopes_supported?: string[]
}

type Attempt = {
  id: string
  name: string
  serverUrl: string
  state: string
  verifier: string
  redirectUri: string
  issuer: string
  authorizationUrl: string
  tokenUrl: string
  clientId: string
  resource: string
  scopes: string[]
  requiresIssuer: boolean
  resourceMetadataUrl?: string
  clientMetadataUrl?: string
  createdAt: number
  expiresAt: number
  status: 'pending' | 'completing' | 'complete' | 'failed' | 'cancelled' | 'expired'
  controller: AbortController
  error?: string
}

export type MCPOAuthAttemptView = {
  id: string
  server: string
  authorizationUrl: string
  redirectUri: string
  scopes: string[]
  createdAt: number
  expiresAt: number
  status: Attempt['status']
  error?: string
}

export type MCPOAuthCompletion = {
  account: ProviderCredentialAccount
  configuration: MCPServerOAuthConfiguration
}

const ATTEMPT_TTL_MS = 10 * 60_000
const MAX_ATTEMPTS = 128
const MAX_JSON_BYTES = 64 * 1024
const CALLBACK_REDIRECT_URI = 'http://127.0.0.1:1455/oauth/callback'
const TOKEN_TIMEOUT_MS = 15_000

function safeRecord(value: unknown): JsonRecord | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : undefined
}

function secureUrl(raw: unknown, label: string, allowLocalHttp = false): URL {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 4_096) throw new Error(`${label} is missing or invalid`)
  let url: URL
  try { url = new URL(raw) } catch { throw new Error(`${label} is not a valid URL`) }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase())
  if ((url.protocol !== 'https:' && !(allowLocalHttp && local && url.protocol === 'http:')) || url.username || url.password || url.hash) {
    throw new Error(`${label} must use HTTPS without credentials or a fragment`)
  }
  return url
}

function safeScopes(value: unknown, fallback: readonly string[] = []): string[] {
  if (value === undefined) return [...fallback]
  if (!Array.isArray(value) || value.length > 128 || value.some(item => typeof item !== 'string' || !item.trim() || item.length > 256 || /[\u0000-\u001f\u007f]/.test(item))) {
    throw new Error('MCP OAuth scopes must be an array of at most 128 non-empty strings')
  }
  return [...new Set(value.map(item => (item as string).trim()))]
}

function parseWwwAuthenticate(header: string | null): { resourceMetadataUrl?: string; scopes?: string[] } {
  if (!header || header.length > 8_192) return {}
  const resource = /(?:^|[,\s])resource_metadata\s*=\s*"([^"\\]{1,2048})"/i.exec(header)?.[1]
  const scope = /(?:^|[,\s])scope\s*=\s*"([^"\\]{1,2048})"/i.exec(header)?.[1]
  return {
    ...(resource ? { resourceMetadataUrl: resource } : {}),
    ...(scope ? { scopes: safeScopes(scope.split(/\s+/).filter(Boolean)) } : {}),
  }
}

async function fetchBoundedJson(url: URL, label: string, fetcher: typeof fetch, parentSignal?: AbortSignal): Promise<JsonRecord> {
  const timeoutSignal = AbortSignal.timeout(TOKEN_TIMEOUT_MS)
  const signal = parentSignal ? AbortSignal.any([parentSignal, timeoutSignal]) : timeoutSignal
  try {
    const response = await fetcher(url, {
      headers: { accept: 'application/json' },
      signal,
      redirect: 'error',
    })
    if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}`)
    const length = Number(response.headers.get('content-length'))
    if (Number.isFinite(length) && length > MAX_JSON_BYTES) throw new Error(`${label} response was too large`)
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > MAX_JSON_BYTES) throw new Error(`${label} response was too large`)
    const parsed = safeRecord(JSON.parse(text))
    if (!parsed) throw new Error(`${label} returned an invalid JSON object`)
    return parsed
  } catch (error) {
    if (parentSignal?.aborted) throw new Error(`${label} was cancelled`)
    if (error instanceof Error && /returned HTTP|response was too large|invalid JSON/.test(error.message)) throw error
    throw new Error(`${label} could not be reached`)
  }
}

async function fetchChallenge(serverUrl: string, fetcher: typeof fetch, parentSignal?: AbortSignal): Promise<{ resourceMetadataUrl?: string; scopes?: string[] }> {
  try {
    const timeoutSignal = AbortSignal.timeout(5_000)
    const signal = parentSignal ? AbortSignal.any([parentSignal, timeoutSignal]) : timeoutSignal
    const response = await fetcher(serverUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'termagent', version: VERSION } } }),
      signal,
      redirect: 'error',
    })
    return parseWwwAuthenticate(response.headers.get('www-authenticate'))
  } catch {
    if (parentSignal?.aborted) throw new Error('MCP OAuth discovery was cancelled')
    return {}
  }
}

function resourceMetadataCandidates(serverUrl: string): URL[] {
  const target = secureUrl(serverUrl, 'MCP server URL', true)
  const path = target.pathname === '/' ? '' : target.pathname.replace(/\/$/, '')
  return [
    new URL(`/.well-known/oauth-protected-resource${path}`, target.origin),
    new URL('/.well-known/oauth-protected-resource', target.origin),
  ]
}

function resourceIsCovered(targetRaw: string, resourceRaw: string): boolean {
  const target = new URL(targetRaw)
  const resource = new URL(resourceRaw)
  if (target.hash || resource.hash || target.origin !== resource.origin || target.username || target.password || resource.username || resource.password) return false
  const prefix = resource.pathname.replace(/\/$/, '')
  return prefix === '' || prefix === '/' || target.pathname === prefix || target.pathname.startsWith(`${prefix}/`)
}

async function discoverResourceMetadata(input: {
  serverUrl: string
  configuredUrl?: string
  challengedUrl?: string
  fetcher: typeof fetch
  signal?: AbortSignal
}): Promise<{ metadata?: ResourceMetadata; url?: string }> {
  const candidates: URL[] = []
  for (const raw of [input.challengedUrl, input.configuredUrl]) {
    if (raw) candidates.push(secureUrl(raw, 'Protected resource metadata URL', true))
  }
  if (!candidates.length) candidates.push(...resourceMetadataCandidates(input.serverUrl))
  const seen = new Set<string>()
  for (const candidate of candidates) {
    const key = candidate.toString()
    if (seen.has(key)) continue
    seen.add(key)
    try {
      const body = await fetchBoundedJson(candidate, 'Protected resource metadata', input.fetcher, input.signal)
      if (!Array.isArray(body.authorization_servers) || !body.authorization_servers.length || body.authorization_servers.length > 16) {
        throw new Error('Protected resource metadata does not list an authorization server')
      }
      const authorizationServers = body.authorization_servers.map((value) => secureUrl(value, 'Authorization server issuer').toString())
      const resource = typeof body.resource === 'string' ? body.resource : undefined
      if (resource && !resourceIsCovered(input.serverUrl, resource)) throw new Error('Protected resource metadata names a different resource')
      return {
        metadata: {
          ...(resource ? { resource } : {}),
          authorization_servers: authorizationServers,
          ...(Array.isArray(body.scopes_supported) ? { scopes_supported: safeScopes(body.scopes_supported) } : {}),
        },
        url: candidate.toString(),
      }
    } catch (error) {
      if (input.signal?.aborted) throw new Error('MCP OAuth discovery was cancelled')
      if (/names a different resource|does not list an authorization server/.test((error as Error).message)) throw error
    }
  }
  return {}
}

function authorizationMetadataUrls(issuerRaw: string): URL[] {
  const issuer = secureUrl(issuerRaw, 'Authorization server issuer')
  const suffix = issuer.pathname === '/' ? '' : issuer.pathname.replace(/\/$/, '')
  return [
    new URL(`/.well-known/oauth-authorization-server${suffix}`, issuer.origin),
    new URL(`/.well-known/openid-configuration${suffix}`, issuer.origin),
  ]
}

async function discoverAuthorizationMetadata(issuerRaw: string, fetcher: typeof fetch, signal?: AbortSignal): Promise<OAuthMetadata> {
  const issuer = secureUrl(issuerRaw, 'Authorization server issuer').toString().replace(/\/$/, '')
  let lastError: unknown
  for (const candidate of authorizationMetadataUrls(issuerRaw)) {
    try {
      const body = await fetchBoundedJson(candidate, 'Authorization server metadata', fetcher, signal)
      const foundIssuer = typeof body.issuer === 'string' ? body.issuer : ''
      if (foundIssuer.replace(/\/$/, '') !== issuer) throw new Error('Authorization server metadata issuer does not match the discovered issuer')
      const authorizationEndpoint = secureUrl(body.authorization_endpoint, 'OAuth authorization endpoint').toString()
      const tokenEndpoint = secureUrl(body.token_endpoint, 'OAuth token endpoint').toString()
      if (!Array.isArray(body.code_challenge_methods_supported) || !body.code_challenge_methods_supported.includes('S256')) {
        throw new Error('Authorization server metadata does not advertise PKCE S256; TermAgent will not use an insecure authorization-code flow')
      }
      const registrationEndpoint = body.registration_endpoint === undefined ? undefined : secureUrl(body.registration_endpoint, 'OAuth client registration endpoint').toString()
      const tokenMethods = Array.isArray(body.token_endpoint_auth_methods_supported)
        ? body.token_endpoint_auth_methods_supported.filter((item): item is string => typeof item === 'string')
        : []
      // OAuth metadata defaults an omitted token_endpoint_auth_methods_supported to
      // client_secret_basic. TermAgent stores no client secrets, so only proceed
      // when the AS explicitly advertises the public-client "none" method.
      if (!tokenMethods.includes('none')) {
        throw new Error('Authorization server does not advertise public OAuth clients with token_endpoint_auth_method=none')
      }
      return {
        issuer: foundIssuer,
        authorization_endpoint: authorizationEndpoint,
        token_endpoint: tokenEndpoint,
        code_challenge_methods_supported: ['S256'],
        ...(registrationEndpoint ? { registration_endpoint: registrationEndpoint } : {}),
        ...(body.client_id_metadata_document_supported === true ? { client_id_metadata_document_supported: true } : {}),
        ...(body.authorization_response_iss_parameter_supported === true ? { authorization_response_iss_parameter_supported: true } : {}),
        ...(Array.isArray(body.scopes_supported) ? { scopes_supported: safeScopes(body.scopes_supported) } : {}),
        ...(tokenMethods ? { token_endpoint_auth_methods_supported: tokenMethods } : {}),
      }
    } catch (error) {
      if (signal?.aborted) throw new Error('MCP OAuth discovery was cancelled')
      if (/issuer does not match|does not advertise PKCE S256|does not advertise public OAuth clients/.test((error as Error).message)) throw error
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Authorization server metadata could not be discovered')
}

async function registerPublicClient(input: {
  endpoint: string
  redirectUri: string
  fetcher: typeof fetch
  signal?: AbortSignal
}): Promise<string> {
  const endpoint = secureUrl(input.endpoint, 'OAuth client registration endpoint')
  const timeoutSignal = AbortSignal.timeout(TOKEN_TIMEOUT_MS)
  const signal = input.signal ? AbortSignal.any([input.signal, timeoutSignal]) : timeoutSignal
  try {
    const response = await input.fetcher(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        client_name: 'TermAgent',
        redirect_uris: [input.redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
      signal,
      redirect: 'error',
    })
    if (!response.ok) throw new Error(`OAuth client registration failed (HTTP ${response.status})`)
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > MAX_JSON_BYTES) throw new Error('OAuth client registration response was too large')
    const body = safeRecord(JSON.parse(text))
    if (typeof body?.client_id !== 'string' || !body.client_id.trim() || body.client_id.length > 2_048 || /[\u0000-\u001f\u007f]/.test(body.client_id)) throw new Error('OAuth client registration did not return a valid client_id')
    if (body.token_endpoint_auth_method !== undefined && body.token_endpoint_auth_method !== 'none') throw new Error('OAuth server registered TermAgent as a confidential client; TermAgent only supports public clients with PKCE')
    if ('client_secret' in body || 'client_secret_expires_at' in body) throw new Error('OAuth server returned confidential client credentials; TermAgent only supports public clients with PKCE')
    return body.client_id
  } catch (error) {
    if (input.signal?.aborted) throw new Error('MCP OAuth client registration was cancelled')
    throw error
  }
}

async function validateClientMetadataDocument(input: { url: string; redirectUri: string; fetcher: typeof fetch; signal?: AbortSignal }): Promise<string> {
  const url = secureUrl(input.url, 'OAuth Client ID Metadata Document URL')
  if (url.pathname === '/' || !url.pathname) throw new Error('OAuth Client ID Metadata Document URL must include a path')
  const body = await fetchBoundedJson(url, 'OAuth Client ID Metadata Document', input.fetcher, input.signal)
  if (body.client_id !== url.toString() || typeof body.client_name !== 'string' || !body.client_name.trim() || body.client_name.length > 128 || /[\u0000-\u001f\u007f]/.test(body.client_name) || !Array.isArray(body.redirect_uris) || !body.redirect_uris.includes(input.redirectUri)) {
    throw new Error('OAuth Client ID Metadata Document must match its URL, include client_name and register the configured redirect URI')
  }
  return url.toString()
}

function safeView(attempt: Attempt): MCPOAuthAttemptView {
  return {
    id: attempt.id,
    server: attempt.name,
    authorizationUrl: attempt.authorizationUrl,
    redirectUri: attempt.redirectUri,
    scopes: [...attempt.scopes],
    createdAt: attempt.createdAt,
    expiresAt: attempt.expiresAt,
    status: attempt.status,
    ...(attempt.error ? { error: attempt.error } : {}),
  }
}

export function mcpOAuthProviderId(name: string, serverUrl: string, issuer: string): string {
  const canonicalUrl = secureUrl(serverUrl, 'MCP server URL', true).toString()
  const canonicalIssuer = secureUrl(issuer, 'Authorization server issuer').toString().replace(/\/$/, '')
  const hash = crypto.createHash('sha256').update(`${name}\n${canonicalUrl}\n${canonicalIssuer}`).digest('hex').slice(0, 32)
  return `mcp-${hash}`
}

function stableIdentity(name: string, serverUrl: string, issuer: string): { providerId: string; accountId: string } {
  const providerId = mcpOAuthProviderId(name, serverUrl, issuer)
  return { providerId, accountId: providerId.replace(/^mcp-/, 'mcp_') }
}

export function mcpOAuthResourceMatchesServer(serverUrl: string, resource: string): boolean {
  try { return resourceIsCovered(serverUrl, resource) } catch { return false }
}

export class MCPOAuthManager {
  private readonly attempts = new Map<string, Attempt>()
  private readonly starting = new Map<string, { generation: string; controller: AbortController }>()
  constructor(
    private readonly credentials: ProviderCredentialService,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  private cleanup(): void {
    const now = this.now()
    for (const [id, attempt] of this.attempts) {
      if (attempt.status === 'pending' && attempt.expiresAt <= now) {
        attempt.status = 'expired'
        attempt.state = ''
        attempt.verifier = ''
      }
      if (attempt.status !== 'pending' && attempt.status !== 'completing' && attempt.expiresAt + 60_000 <= now) this.attempts.delete(id)
    }
    this.enforceCapacity()
  }

  private enforceCapacity(): void {
    while (this.attempts.size + this.starting.size > MAX_ATTEMPTS) {
      const oldestTerminal = [...this.attempts.entries()]
        .filter(([, attempt]) => attempt.status !== 'pending' && attempt.status !== 'completing')
        .sort((a, b) => a[1].createdAt - b[1].createdAt)[0]
      if (!oldestTerminal) throw new Error('Too many MCP OAuth attempts are active; cancel an older attempt first')
      this.attempts.delete(oldestTerminal[0])
    }
  }

  private assertStartCurrent(name: string, generation: string): void {
    const current = this.starting.get(name)
    if (!current || current.generation !== generation || current.controller.signal.aborted) throw new Error(`MCP OAuth sign-in for "${name}" was superseded or cancelled`)
  }

  async start(name: string, config: MCPServer): Promise<MCPOAuthAttemptView> {
    this.cleanup()
    if (config.pluginId) throw new Error('Plugin-managed MCP authentication must be configured by the plugin owner')
    if (!['http', 'remote', 'streamable-http'].includes(config.type || '')) throw new Error('MCP OAuth authentication is available only for remote HTTP servers')
    if (!config.url) throw new Error(`MCP server "${name}" requires a URL`)
    const target = secureUrl(config.url, 'MCP server URL', true)
    if ([...this.attempts.values()].some(attempt => attempt.name === name && attempt.status === 'completing')) {
      throw new Error(`MCP OAuth sign-in for "${name}" is already completing`)
    }

    const generation = crypto.randomUUID()
    this.starting.get(name)?.controller.abort(new DOMException(`MCP OAuth sign-in for "${name}" was superseded`, 'AbortError'))
    const controller = new AbortController()
    this.starting.set(name, { generation, controller })
    for (const attempt of this.attempts.values()) {
      if (attempt.name !== name || attempt.status !== 'pending') continue
      attempt.status = 'cancelled'
      attempt.state = ''
      attempt.verifier = ''
      attempt.controller.abort(new DOMException(`MCP OAuth sign-in for "${name}" was superseded`, 'AbortError'))
    }

    try {
      this.enforceCapacity()
      const challenge = await fetchChallenge(target.toString(), this.fetcher, controller.signal)
      this.assertStartCurrent(name, generation)
      const resourceMetadata = await discoverResourceMetadata({
        serverUrl: target.toString(),
        configuredUrl: config.oauth?.resourceMetadataUrl,
        challengedUrl: challenge.resourceMetadataUrl,
        fetcher: this.fetcher,
        signal: controller.signal,
      })
      this.assertStartCurrent(name, generation)

      const configuredIssuer = config.oauth?.authorizationServer
      const issuer = configuredIssuer || resourceMetadata.metadata?.authorization_servers[0]
      if (!issuer) throw new Error(`MCP server "${name}" did not advertise OAuth metadata. Configure oauth.authorizationServer or oauth.resourceMetadataUrl.`)
      if (resourceMetadata.metadata && !resourceMetadata.metadata.authorization_servers.includes(secureUrl(issuer, 'Authorization server issuer').toString())) {
        throw new Error('Configured OAuth authorization server is not listed by the protected resource metadata')
      }
      const metadata = await discoverAuthorizationMetadata(issuer, this.fetcher, controller.signal)
      this.assertStartCurrent(name, generation)

      const redirectUri = config.oauth?.redirectUri || CALLBACK_REDIRECT_URI
      const redirect = new URL(redirectUri)
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(redirect.hostname.toLowerCase())
      if ((redirect.protocol !== 'https:' && !(redirect.protocol === 'http:' && local)) || redirect.username || redirect.password || redirect.hash) {
        throw new Error('MCP OAuth redirectUri must use HTTPS or a localhost HTTP URL')
      }
      const resource = resourceMetadata.metadata?.resource || config.oauth?.resource || target.toString()
      if (!resourceIsCovered(target.toString(), resource)) throw new Error('OAuth resource identifier does not cover the configured MCP server URL')
      // Step-up authorization must retain the previous grant and add the scopes
      // requested by the current WWW-Authenticate challenge. `scopes_supported`
      // is an allow-list, not a request: asking for every supported scope would
      // silently broaden consent on first sign-in.
      const scopes = safeScopes([...new Set([...(config.oauth?.scopes || []), ...(challenge.scopes || [])])])

      let clientId = config.oauth?.clientId
      let clientMetadataUrl: string | undefined
      if (!clientId && config.oauth?.clientMetadataUrl) {
        if (!metadata.client_id_metadata_document_supported) {
          throw new Error('The authorization server does not advertise Client ID Metadata Document support for oauth.clientMetadataUrl')
        }
        clientId = await validateClientMetadataDocument({ url: config.oauth.clientMetadataUrl, redirectUri, fetcher: this.fetcher, signal: controller.signal })
        this.assertStartCurrent(name, generation)
        clientMetadataUrl = clientId
      }
      if (!clientId && !metadata.registration_endpoint && metadata.client_id_metadata_document_supported) {
        throw new Error('This authorization server supports Client ID Metadata Documents. Configure oauth.clientMetadataUrl with a hosted HTTPS client metadata document.')
      }
      if (!clientId && metadata.registration_endpoint) {
        clientId = await registerPublicClient({ endpoint: metadata.registration_endpoint, redirectUri, fetcher: this.fetcher, signal: controller.signal })
        this.assertStartCurrent(name, generation)
      }
      if (!clientId) throw new Error('MCP OAuth requires oauth.clientId, a supported oauth.clientMetadataUrl, or an authorization server with Dynamic Client Registration enabled')

      const state = crypto.randomBytes(32).toString('base64url')
      const verifier = createOAuthPkceVerifier()
      const authorization = new URL(metadata.authorization_endpoint)
      authorization.searchParams.set('response_type', 'code')
      authorization.searchParams.set('client_id', clientId)
      authorization.searchParams.set('redirect_uri', redirectUri)
      authorization.searchParams.set('state', state)
      authorization.searchParams.set('code_challenge', createOAuthPkceChallenge(verifier))
      authorization.searchParams.set('code_challenge_method', 'S256')
      authorization.searchParams.set('resource', resource)
      if (scopes.length) authorization.searchParams.set('scope', scopes.join(' '))

      const createdAt = this.now()
      const attempt: Attempt = {
        id: `mcp_oauth_${crypto.randomBytes(16).toString('hex')}`,
        name,
        serverUrl: target.toString(),
        state,
        verifier,
        redirectUri,
        issuer: metadata.issuer,
        authorizationUrl: authorization.toString(),
        tokenUrl: metadata.token_endpoint,
        clientId,
        resource,
        scopes,
        requiresIssuer: metadata.authorization_response_iss_parameter_supported === true,
        ...(resourceMetadata.url ? { resourceMetadataUrl: resourceMetadata.url } : {}),
        ...(clientMetadataUrl ? { clientMetadataUrl } : {}),
        createdAt,
        expiresAt: createdAt + ATTEMPT_TTL_MS,
        status: 'pending',
        controller: new AbortController(),
      }
      this.assertStartCurrent(name, generation)
      this.attempts.set(attempt.id, attempt)
      return safeView(attempt)
    } finally {
      if (this.starting.get(name)?.generation === generation) this.starting.delete(name)
    }
  }

  async status(id: string, expectedServer?: string): Promise<MCPOAuthAttemptView> {
    this.cleanup()
    const attempt = this.attempts.get(id)
    if (!attempt || !/^mcp_oauth_[a-f0-9]{32}$/.test(id) || (expectedServer && attempt.name !== expectedServer)) throw new Error('MCP OAuth attempt not found or expired')
    return safeView(attempt)
  }

  async complete(id: string, redirectUrl: string, expectedServer?: string): Promise<MCPOAuthCompletion> {
    this.cleanup()
    const attempt = this.attempts.get(id)
    if (!attempt || !/^mcp_oauth_[a-f0-9]{32}$/.test(id) || (expectedServer && attempt.name !== expectedServer)) throw new Error('MCP OAuth attempt not found or expired')
    if (attempt.status !== 'pending') throw new Error('MCP OAuth attempt is no longer pending')
    attempt.status = 'completing'
    let callback: ReturnType<typeof parseOAuthRedirect>
    try {
      callback = parseOAuthRedirect(redirectUrl, attempt.redirectUri, attempt.state)
    } catch (error) {
      attempt.status = 'pending'
      throw error
    }
    if (attempt.requiresIssuer && !('issuer' in callback && callback.issuer)) {
      attempt.status = 'pending'
      throw new Error('The authorization server requires an issuer (iss) parameter in its authorization response')
    }
    if ('issuer' in callback && callback.issuer !== undefined && callback.issuer !== attempt.issuer) {
      attempt.status = 'pending'
      throw new Error('The authorization response issuer does not match the discovered authorization server')
    }
    if ('error' in callback) {
      attempt.status = 'failed'
      attempt.error = `Authorization was denied (${callback.error})`
      attempt.state = ''
      attempt.verifier = ''
      throw new Error(attempt.error)
    }
    try {
      const tokens = await exchangeProviderOAuthAuthorizationCode({
        oauth: { tokenUrl: attempt.tokenUrl, clientId: attempt.clientId, scopes: attempt.scopes, resource: attempt.resource },
        code: callback.code,
        redirectUri: attempt.redirectUri,
        codeVerifier: attempt.verifier,
        fetcher: this.fetcher,
        now: this.now,
        signal: attempt.controller.signal,
      })
      if (attempt.controller.signal.aborted) throw new Error('MCP OAuth sign-in was cancelled')
      const identity = stableIdentity(attempt.name, attempt.serverUrl, attempt.issuer)
      const account = await this.credentials.createOAuth({
        providerId: identity.providerId,
        accountId: identity.accountId,
        label: attempt.name,
        accessToken: tokens.accessToken,
        ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
        ...(tokens.expiresAt === undefined ? {} : { expiresAt: tokens.expiresAt }),
        scopes: tokens.scopes,
      })
      if (attempt.controller.signal.aborted) {
        await this.credentials.remove(account.id).catch(() => false)
        throw new Error('MCP OAuth sign-in was cancelled')
      }
      attempt.status = 'complete'
      attempt.state = ''
      attempt.verifier = ''
      return {
        account,
        configuration: {
          ...(attempt.resourceMetadataUrl ? { resourceMetadataUrl: attempt.resourceMetadataUrl } : {}),
          ...(attempt.clientMetadataUrl ? { clientMetadataUrl: attempt.clientMetadataUrl } : {}),
          authorizationServer: attempt.issuer,
          authorizationUrl: new URL(attempt.authorizationUrl).origin + new URL(attempt.authorizationUrl).pathname,
          tokenUrl: attempt.tokenUrl,
          clientId: attempt.clientId,
          redirectUri: attempt.redirectUri,
          resource: attempt.resource,
          scopes: tokens.scopes,
          credentialRef: account.id,
        },
      }
    } catch (error) {
      if (attempt.controller.signal.aborted) {
        attempt.status = 'cancelled'
        attempt.error = 'MCP OAuth sign-in was cancelled'
      } else {
        attempt.status = 'failed'
        attempt.error = error instanceof Error ? error.message : 'MCP OAuth authorization failed'
      }
      attempt.state = ''
      attempt.verifier = ''
      throw error instanceof Error ? error : new Error('MCP OAuth authorization failed')
    }
  }

  cancel(id: string, expectedServer?: string): { cancelled: boolean } {
    this.cleanup()
    const attempt = this.attempts.get(id)
    if (!attempt || (expectedServer && attempt.name !== expectedServer) || !['pending', 'completing'].includes(attempt.status)) return { cancelled: false }
    attempt.status = 'cancelled'
    attempt.state = ''
    attempt.verifier = ''
    attempt.controller.abort(new DOMException('MCP OAuth sign-in was cancelled', 'AbortError'))
    return { cancelled: true }
  }

  cancelForServer(name: string): void {
    const starting = this.starting.get(name)
    if (starting) {
      this.starting.delete(name)
      starting.controller.abort(new DOMException(`MCP OAuth sign-in for "${name}" was cancelled`, 'AbortError'))
    }
    for (const attempt of this.attempts.values()) {
      if (attempt.name !== name || !['pending', 'completing'].includes(attempt.status)) continue
      attempt.status = 'cancelled'
      attempt.state = ''
      attempt.verifier = ''
      attempt.controller.abort(new DOMException(`MCP OAuth sign-in for "${name}" was cancelled`, 'AbortError'))
    }
  }
}
