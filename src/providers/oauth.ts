import crypto from 'node:crypto'
import type { ProviderDescriptor, ProviderOAuthConfiguration, ProviderOAuthTokenConfiguration, ProviderDeviceCodeConfiguration } from './descriptors.js'
import { createProviderCredentialService, type ProviderCredentialAccount, type ProviderCredentialActor, type ProviderCredentialService } from './credentials.js'
import { getProviderDescriptor } from './registry.js'

const ATTEMPT_LIFETIME_MS = 10 * 60 * 1000
const TERMINAL_RETENTION_MS = 60 * 1000
const TOKEN_REQUEST_TIMEOUT_MS = 15_000
const REFRESH_MARGIN_MS = 60_000
const MAX_ATTEMPTS = 128
const MAX_REDIRECT_LENGTH = 8_192
const MAX_DEVICE_CODE_LIFETIME_MS = 24 * 60 * 60 * 1000
const MAX_DEVICE_POLL_INTERVAL_MS = 120_000
const DEVICE_CODE_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code'

type OAuthProfile = {
  provider: string
  descriptorId?: string
  authMethod?: string
  providerId?: string
  vendorId?: string
  gatewayId?: string
}

type AttemptStatus = 'pending' | 'completing' | 'complete' | 'failed' | 'cancelled' | 'expired'

type PendingAttempt = {
  id: string
  profileName: string
  providerId: string
  descriptorId: string
  oauth: ProviderOAuthConfiguration
  state: string
  verifier: string
  authorizationUrl: string
  createdAt: number
  expiresAt: number
  status: AttemptStatus
  updatedAt: number
  terminalAt?: number
  error?: string
  credentialId?: string
}

export interface ProviderOAuthAttemptView {
  id: string
  profileName: string
  descriptorId: string
  authorizationUrl: string
  createdAt: number
  expiresAt: number
  status: AttemptStatus
  updatedAt: number
  error?: string
  credentialId?: string
}

type PendingDeviceCodeAttempt = {
  id: string
  profileName: string
  providerId: string
  descriptorId: string
  config: ProviderDeviceCodeConfiguration
  deviceCode: string
  userCode: string
  verificationUri: string
  verificationUriComplete?: string
  intervalMs: number
  createdAt: number
  expiresAt: number
  status: AttemptStatus
  updatedAt: number
  terminalAt?: number
  error?: string
  credentialId?: string
  actor?: ProviderCredentialActor
  controller: AbortController
}

export interface ProviderDeviceCodeAttemptView {
  id: string
  profileName: string
  descriptorId: string
  userCode: string
  verificationUri: string
  verificationUriComplete?: string
  intervalMs: number
  createdAt: number
  expiresAt: number
  status: AttemptStatus
  updatedAt: number
  error?: string
  credentialId?: string
}

export interface ProviderOAuthManager {
  start(profileName: string): Promise<ProviderOAuthAttemptView>
  status(id: string): Promise<ProviderOAuthAttemptView>
  complete(id: string, redirectUrl: string, actor?: ProviderCredentialActor): Promise<{ profileName: string; account: ProviderCredentialAccount }>
  cancel(id: string): Promise<{ cancelled: boolean }>
  startDeviceCode(profileName: string, actor?: ProviderCredentialActor): Promise<ProviderDeviceCodeAttemptView>
  statusDeviceCode(id: string): Promise<ProviderDeviceCodeAttemptView>
  cancelDeviceCode(id: string): Promise<{ cancelled: boolean }>
  accessToken(credentialId: string, oauth: ProviderOAuthTokenConfiguration): Promise<string | undefined>
}

class OAuthTokenError extends Error {
  constructor(message: string, readonly oauthCode?: string) {
    super(message)
    this.name = 'OAuthTokenError'
  }
}

/** Resolve an OAuth access token for configuration hydration, refreshing under the store's per-account lock. */
export async function resolveProviderOAuthAccessToken(
  credentialId: string,
  oauth: ProviderOAuthTokenConfiguration,
  credentials: ProviderCredentialService = createProviderCredentialService(),
  fetcher: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<string | undefined> {
  const initial = await credentials.oauthTokens(credentialId)
  if (!initial) return undefined
  const expired = (expiresAt: number | undefined, currentTime: number) => expiresAt !== undefined && expiresAt <= currentTime
  const needsRefresh = (expiresAt: number | undefined, currentTime: number) => expiresAt !== undefined && expiresAt <= currentTime + REFRESH_MARGIN_MS
  if (!needsRefresh(initial.expiresAt, now())) return initial.accessToken
  if (!initial.refreshToken) return expired(initial.expiresAt, now()) ? undefined : initial.accessToken

  return credentials.withRefreshLock(credentialId, async () => {
    const current = await credentials.oauthTokens(credentialId)
    if (!current) return undefined
    if (!needsRefresh(current.expiresAt, now())) return current.accessToken
    if (!current.refreshToken) return expired(current.expiresAt, now()) ? undefined : current.accessToken
    try {
      const rotated = await requestOAuthToken(fetcher, oauth, {
        grant_type: 'refresh_token',
        refresh_token: current.refreshToken,
        client_id: oauth.clientId,
        ...(oauth.resource ? { resource: oauth.resource } : {}),
      }, now, current.scopes)
      const updated = await credentials.replaceOAuthTokens(credentialId, current.updatedAt, {
        accessToken: rotated.accessToken,
        ...(rotated.refreshToken ? { refreshToken: rotated.refreshToken } : {}),
        ...(rotated.expiresAt === undefined ? {} : { expiresAt: rotated.expiresAt }),
        ...(rotated.scopes.length ? { scopes: rotated.scopes } : {}),
      })
      // A revoke or manual replacement while the request was in flight wins over this refresh.
      return (await credentials.oauthTokens(credentialId))?.accessToken
    } catch (error) {
      if (error instanceof OAuthTokenError && error.oauthCode === 'invalid_grant') {
        await credentials.revoke(credentialId)
        return undefined
      }
      // Keep a still-valid access token during transient token-endpoint failures.
      if (!expired(current.expiresAt, now())) return current.accessToken
      throw error
    }
  })
}

function safeView(attempt: PendingAttempt): ProviderOAuthAttemptView {
  return {
    id: attempt.id,
    profileName: attempt.profileName,
    descriptorId: attempt.descriptorId,
    authorizationUrl: attempt.authorizationUrl,
    createdAt: attempt.createdAt,
    expiresAt: attempt.expiresAt,
    status: attempt.status,
    updatedAt: attempt.updatedAt,
    ...(attempt.error ? { error: attempt.error } : {}),
    ...(attempt.credentialId ? { credentialId: attempt.credentialId } : {}),
  }
}

function providerIdentity(profile: OAuthProfile): string {
  return profile.providerId || profile.vendorId || profile.gatewayId || profile.descriptorId || profile.provider
}

function descriptorFor(profile: OAuthProfile): ProviderDescriptor {
  const id = profile.descriptorId || profile.provider
  const descriptor = getProviderDescriptor(id)
  if (!descriptor) throw new Error(`Provider profile references unknown descriptor: ${id}`)
  if (!descriptor.authMethods.includes('oauth') || !descriptor.oauth) {
    throw new Error(`Provider descriptor "${descriptor.id}" does not implement OAuth PKCE authentication in this build`)
  }
  return descriptor
}

export function createOAuthPkceVerifier(): string {
  return crypto.randomBytes(32).toString('base64url')
}

export function createOAuthPkceChallenge(verifier: string): string {
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new Error('OAuth PKCE verifier is invalid')
  return crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url')
}

function challengeFor(verifier: string): string {
  return createOAuthPkceChallenge(verifier)
}

function equalSecret(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export function parseOAuthRedirect(redirectUrl: string, redirectUri: string, expectedState: string): { code: string; issuer?: string } | { error: string; issuer?: string } {
  if (typeof redirectUrl !== 'string' || redirectUrl.length === 0 || redirectUrl.length > MAX_REDIRECT_LENGTH) {
    throw new Error('Paste the complete authorization redirect URL')
  }
  let received: URL
  let expected: URL
  try {
    received = new URL(redirectUrl.trim())
    expected = new URL(redirectUri)
  } catch {
    throw new Error('The authorization redirect is not a valid URL')
  }
  if (received.origin !== expected.origin || received.pathname !== expected.pathname || received.hash || received.username || received.password) {
    throw new Error('This redirect URL does not match the provider callback configured for this sign-in')
  }
  const stateValues = received.searchParams.getAll('state')
  if (stateValues.length !== 1 || !equalSecret(stateValues[0]!, expectedState)) {
    throw new Error('This redirect URL belongs to a different sign-in')
  }
  const issuers = received.searchParams.getAll('iss')
  if (issuers.length > 1 || (issuers.length === 1 && (!issuers[0] || issuers[0].length > 2_048))) {
    throw new Error('The authorization redirect contains an invalid issuer value')
  }
  const issuer = issuers.length === 1 ? issuers[0] : undefined
  const codes = received.searchParams.getAll('code')
  const errors = received.searchParams.getAll('error')
  if (codes.length > 1 || errors.length > 1 || (codes.length && errors.length)) {
    throw new Error('The provider returned an ambiguous authorization result')
  }
  if (errors.length) {
    const safeCode = /^[A-Za-z0-9_.-]{1,80}$/.test(errors[0]!) ? errors[0]! : 'authorization_denied'
    return { error: safeCode, ...(issuer ? { issuer } : {}) }
  }
  if (codes.length !== 1 || !codes[0] || codes[0].length > 4_096) {
    throw new Error('The redirect URL does not contain a valid authorization code')
  }
  return { code: codes[0], ...(issuer ? { issuer } : {}) }
}

function tokenExpiry(expiresIn: unknown, currentTime = Date.now()): number | undefined {
  if (expiresIn === undefined || expiresIn === null || expiresIn === '') return undefined
  const seconds = Number(expiresIn)
  if (!Number.isFinite(seconds) || !Number.isSafeInteger(Math.floor(seconds)) || seconds < 0 || seconds > 10 * 365 * 24 * 60 * 60) {
    throw new OAuthTokenError('The provider returned an invalid token lifetime')
  }
  return currentTime + Math.floor(seconds * 1000)
}

function tokenScopes(scope: unknown, fallback: readonly string[]): string[] {
  if (typeof scope !== 'string' || !scope.trim()) return [...fallback]
  const values = scope.split(/[\s,]+/).filter(Boolean)
  if (values.length > 128 || values.some(value => value.length > 256)) throw new OAuthTokenError('The provider returned invalid OAuth scopes')
  return [...new Set(values)]
}

function parseTokenRecord(record: Record<string, unknown>, now: () => number, fallbackScopes: readonly string[]) {
  if (typeof record.access_token !== 'string' || !record.access_token.trim() || record.access_token.length > 16_384) {
    throw new OAuthTokenError('The provider token response did not contain a valid access token')
  }
  if (record.refresh_token !== undefined && (typeof record.refresh_token !== 'string' || !record.refresh_token.trim() || record.refresh_token.length > 16_384)) {
    throw new OAuthTokenError('The provider token response contained an invalid refresh token')
  }
  if (record.token_type !== undefined && (typeof record.token_type !== 'string' || record.token_type.toLowerCase() !== 'bearer')) {
    throw new OAuthTokenError('This provider returned an unsupported OAuth token type')
  }
  const expiresAt = tokenExpiry(record.expires_in, now())
  return {
    accessToken: record.access_token,
    ...(typeof record.refresh_token === 'string' ? { refreshToken: record.refresh_token } : {}),
    ...(expiresAt === undefined ? {} : { expiresAt }),
    scopes: tokenScopes(record.scope, fallbackScopes),
  }
}

function parseJsonRecord(text: string, context: string): Record<string, unknown> {
  if (text.length > 64 * 1024) throw new OAuthTokenError(`${context} response was too large`)
  let body: unknown
  try { body = text ? JSON.parse(text) : {} }
  catch { throw new OAuthTokenError(`${context} returned invalid JSON`) }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new OAuthTokenError(`${context} returned an invalid response`)
  return body as Record<string, unknown>
}

function safeDeviceVerificationUri(raw: unknown, config: ProviderDeviceCodeConfiguration, field: string): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (typeof raw !== 'string' || raw.length > 2048) throw new OAuthTokenError(`The provider returned an invalid ${field}`)
  let url: URL
  try { url = new URL(raw) } catch { throw new OAuthTokenError(`The provider returned an invalid ${field}`) }
  const hosts = config.verificationUriHosts || [new URL(config.deviceAuthorizationUrl).hostname]
  if (url.protocol !== 'https:' || url.port || !hosts.some(host => url.hostname.toLowerCase() === host.toLowerCase()) || url.username || url.password || url.hash) {
    throw new OAuthTokenError(`The provider returned an untrusted ${field}`)
  }
  return url.toString()
}

function waitForDevicePoll(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('Device authorization was cancelled'))
    const timer = setTimeout(done, ms)
    function done() { signal.removeEventListener('abort', abort); resolve() }
    function abort() { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(new Error('Device authorization was cancelled')) }
    signal.addEventListener('abort', abort, { once: true })
  })
}

export async function requestOAuthToken(
  fetcher: typeof fetch,
  oauth: ProviderOAuthTokenConfiguration,
  fields: Record<string, string>,
  now: () => number = Date.now,
  fallbackScopes: readonly string[] = oauth.scopes,
  signal?: AbortSignal,
): Promise<{
  accessToken: string
  refreshToken?: string
  expiresAt?: number
  scopes: string[]
}> {
  let response: Response
  try {
    response = await fetcher(oauth.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(fields),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS)]) : AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS),
      redirect: 'error',
    })
  } catch {
    if (signal?.aborted) throw new OAuthTokenError('OAuth token exchange was cancelled')
    throw new OAuthTokenError('The OAuth token endpoint could not be reached')
  }

  let text: string
  try { text = await response.text() }
  catch { throw new OAuthTokenError('The OAuth token endpoint returned an unreadable response') }
  if (text.length > 64 * 1024) throw new OAuthTokenError('The OAuth token endpoint response was too large')
  let body: unknown
  try { body = text ? JSON.parse(text) : {} }
  catch { throw new OAuthTokenError('The OAuth token endpoint returned invalid JSON') }
  const record = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const oauthCode = typeof record.error === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(record.error) ? record.error : undefined
  if (oauthCode || !response.ok) {
    const message = oauthCode === 'invalid_grant'
      ? 'The provider rejected the OAuth grant; reconnect this account'
      : oauthCode
        ? `The provider rejected the OAuth grant (${oauthCode})`
        : `OAuth token exchange failed (HTTP ${response.status})`
    throw new OAuthTokenError(message, oauthCode)
  }
  // An omitted scope on refresh retains the original grant. Never widen it
  // back to the descriptor's requested scope set during token rotation.
  return parseTokenRecord(record, now, fallbackScopes)
}

/** Exchange an OAuth authorization code using the shared bounded token parser. */
export async function exchangeProviderOAuthAuthorizationCode(input: {
  oauth: ProviderOAuthTokenConfiguration
  code: string
  redirectUri: string
  codeVerifier: string
  fetcher?: typeof fetch
  now?: () => number
  signal?: AbortSignal
}): Promise<{ accessToken: string; refreshToken?: string; expiresAt?: number; scopes: string[] }> {
  if (!input.code || input.code.length > 4_096) throw new Error('OAuth authorization code is invalid')
  if (!input.redirectUri || input.redirectUri.length > 2_048) throw new Error('OAuth redirect URI is invalid')
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(input.codeVerifier)) throw new Error('OAuth PKCE verifier is invalid')
  return requestOAuthToken(input.fetcher || fetch, input.oauth, {
    grant_type: 'authorization_code',
    code: input.code,
    client_id: input.oauth.clientId,
    redirect_uri: input.redirectUri,
    code_verifier: input.codeVerifier,
    ...(input.oauth.resource ? { resource: input.oauth.resource } : {}),
  }, input.now || Date.now, input.oauth.scopes, input.signal)
}

/**
 * Refresh a selected credential after an expiry or 401. The existing credential
 * lock and compare-and-swap path serialize refresh-token rotation across clients
 * and processes; a concurrent refresh wins if the rejected access token changed.
 */
export async function refreshProviderOAuthAccessToken(
  credentialId: string,
  oauth: ProviderOAuthTokenConfiguration,
  credentials: ProviderCredentialService = createProviderCredentialService(),
  fetcher: typeof fetch = fetch,
  now: () => number = Date.now,
  rejectedAccessToken?: string,
): Promise<string | undefined> {
  return credentials.withRefreshLock(credentialId, async () => {
    const current = await credentials.oauthTokens(credentialId)
    if (!current) return undefined
    if (rejectedAccessToken !== undefined && current.accessToken !== rejectedAccessToken) return current.accessToken
    if (!current.refreshToken) return undefined
    try {
      const rotated = await requestOAuthToken(fetcher, oauth, {
        grant_type: 'refresh_token',
        refresh_token: current.refreshToken,
        client_id: oauth.clientId,
        ...(oauth.resource ? { resource: oauth.resource } : {}),
      }, now, current.scopes.length ? current.scopes : oauth.scopes)
      const updated = await credentials.replaceOAuthTokens(credentialId, current.updatedAt, {
        accessToken: rotated.accessToken,
        ...(rotated.refreshToken ? { refreshToken: rotated.refreshToken } : {}),
        ...(rotated.expiresAt === undefined ? {} : { expiresAt: rotated.expiresAt }),
        scopes: rotated.scopes.length ? rotated.scopes : current.scopes,
      })
      return (await credentials.oauthTokens(credentialId))?.accessToken
    } catch (error) {
      if (error instanceof OAuthTokenError && error.oauthCode === 'invalid_grant') {
        await credentials.revoke(credentialId)
        return undefined
      }
      throw error
    }
  })
}

export function createProviderOAuthManager(options: {
  credentials: ProviderCredentialService
  getProfile: (name: string) => OAuthProfile | undefined
  fetch?: typeof fetch
  now?: () => number
  onDeviceCodeComplete?: (profileName: string, account: ProviderCredentialAccount, actor?: ProviderCredentialActor) => Promise<void>
}): ProviderOAuthManager {
  const attempts = new Map<string, PendingAttempt>()
  const deviceAttempts = new Map<string, PendingDeviceCodeAttempt>()
  const fetcher = options.fetch || fetch
  const now = options.now || Date.now

  function cleanup(): void {
    const time = now()
    for (const [id, attempt] of attempts) {
      if (attempt.status === 'pending' && attempt.expiresAt <= time) {
        attempt.status = 'expired'
        attempt.updatedAt = time
        attempt.terminalAt = time
        attempt.state = ''
        attempt.verifier = ''
      } else if (attempt.status !== 'pending' && attempt.status !== 'completing' && (attempt.terminalAt || 0) + TERMINAL_RETENTION_MS <= time) {
        attempts.delete(id)
      }
    }
    if (attempts.size > MAX_ATTEMPTS) {
      const oldest = [...attempts.values()]
        .filter(item => item.status !== 'pending' && item.status !== 'completing')
        .sort((a, b) => a.updatedAt - b.updatedAt)
      while (attempts.size > MAX_ATTEMPTS && oldest.length) attempts.delete(oldest.shift()!.id)
    }
    for (const [id, attempt] of deviceAttempts) {
      if (attempt.status === 'pending' && attempt.expiresAt <= time) {
        attempt.status = 'expired'
        attempt.updatedAt = time
        attempt.terminalAt = time
        attempt.deviceCode = ''
        attempt.controller.abort()
      } else if (attempt.status !== 'pending' && (attempt.terminalAt || 0) + TERMINAL_RETENTION_MS <= time) {
        deviceAttempts.delete(id)
      }
    }
    if (attempts.size + deviceAttempts.size > MAX_ATTEMPTS) {
      const oldest = [...deviceAttempts.values()].filter(item => item.status !== 'pending').sort((a, b) => a.updatedAt - b.updatedAt)
      while (attempts.size + deviceAttempts.size > MAX_ATTEMPTS && oldest.length) deviceAttempts.delete(oldest.shift()!.id)
    }
  }

  async function start(profileName: string): Promise<ProviderOAuthAttemptView> {
    cleanup()
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(profileName)) throw new Error('Invalid provider profile name')
    const profile = options.getProfile(profileName)
    if (!profile) throw new Error(`Unknown provider profile: ${profileName}`)
    if (profile.authMethod !== 'oauth') throw new Error('Provider profile must be saved with OAuth authentication before starting sign-in')
    const descriptor = descriptorFor(profile)
    if (attempts.size + deviceAttempts.size >= MAX_ATTEMPTS) throw new Error('Too many provider authorization attempts are active; cancel an older attempt first')
    const oauth = descriptor.oauth!
    const state = crypto.randomBytes(32).toString('base64url')
    const verifier = crypto.randomBytes(32).toString('base64url')
    const authorization = new URL(oauth.authorizationUrl)
    for (const [key, value] of Object.entries(oauth.authorizationParams || {})) authorization.searchParams.set(key, value)
    authorization.searchParams.set('response_type', 'code')
    authorization.searchParams.set('client_id', oauth.clientId)
    authorization.searchParams.set('redirect_uri', oauth.redirectUri)
    authorization.searchParams.set('scope', oauth.scopes.join(' '))
    authorization.searchParams.set('state', state)
    authorization.searchParams.set('code_challenge', challengeFor(verifier))
    authorization.searchParams.set('code_challenge_method', 'S256')
    const createdAt = now()
    const id = `oauth_${crypto.randomBytes(16).toString('hex')}`
    const attempt: PendingAttempt = {
      id,
      profileName,
      providerId: providerIdentity(profile),
      descriptorId: descriptor.id,
      oauth,
      state,
      verifier,
      authorizationUrl: authorization.toString(),
      createdAt,
      expiresAt: createdAt + ATTEMPT_LIFETIME_MS,
      status: 'pending',
      updatedAt: createdAt,
    }
    attempts.set(id, attempt)
    return safeView(attempt)
  }

  async function status(id: string): Promise<ProviderOAuthAttemptView> {
    cleanup()
    const attempt = attempts.get(id)
    if (!attempt || !/^oauth_[a-f0-9]{32}$/i.test(id)) throw new Error('Provider OAuth attempt not found or expired')
    return safeView(attempt)
  }

  async function complete(id: string, redirectUrl: string, actor?: ProviderCredentialActor): Promise<{ profileName: string; account: ProviderCredentialAccount }> {
    cleanup()
    const attempt = attempts.get(id)
    if (!attempt || !/^oauth_[a-f0-9]{32}$/i.test(id)) throw new Error('Provider OAuth attempt not found or expired')
    if (attempt.status !== 'pending') throw new Error('Provider OAuth attempt is no longer pending')
    attempt.status = 'completing'
    attempt.updatedAt = now()
    let callback: ReturnType<typeof parseOAuthRedirect>
    try {
      callback = parseOAuthRedirect(redirectUrl, attempt.oauth.redirectUri, attempt.state)
    } catch (error) {
      // A wrong URL/state is a rejected paste, not a terminal failure. The user may submit the correct URL.
      attempt.status = 'pending'
      attempt.updatedAt = now()
      throw error
    }
    if ('error' in callback) {
      attempt.status = 'failed'
      attempt.error = `Provider authorization was denied (${callback.error})`
      attempt.terminalAt = now()
      attempt.state = ''
      attempt.verifier = ''
      attempt.updatedAt = attempt.terminalAt
      throw new Error(attempt.error)
    }

    try {
      const tokens = await requestOAuthToken(fetcher, attempt.oauth, {
        grant_type: 'authorization_code',
        code: callback.code,
        client_id: attempt.oauth.clientId,
        redirect_uri: attempt.oauth.redirectUri,
        code_verifier: attempt.verifier,
      }, now)
      // Ensure the original profile has not been deleted or switched to a different provider while the browser was open.
      const currentProfile = options.getProfile(attempt.profileName)
      if (!currentProfile || currentProfile.authMethod !== 'oauth' || providerIdentity(currentProfile) !== attempt.providerId || descriptorFor(currentProfile).id !== attempt.descriptorId) {
        throw new Error('The provider profile changed during authorization; restart the connection flow')
      }
      const account = await options.credentials.createOAuth({
        providerId: attempt.providerId,
        accessToken: tokens.accessToken,
        ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
        ...(tokens.expiresAt === undefined ? {} : { expiresAt: tokens.expiresAt }),
        scopes: tokens.scopes,
        label: attempt.profileName,
      }, actor)
      attempt.status = 'complete'
      attempt.credentialId = account.id
      attempt.terminalAt = now()
      attempt.updatedAt = attempt.terminalAt
      attempt.state = ''
      attempt.verifier = ''
      return { profileName: attempt.profileName, account }
    } catch (error) {
      attempt.status = 'failed'
      attempt.error = error instanceof OAuthTokenError ? error.message : error instanceof Error ? error.message : 'Provider authorization failed'
      attempt.terminalAt = now()
      attempt.updatedAt = attempt.terminalAt
      attempt.state = ''
      attempt.verifier = ''
      throw error instanceof Error ? error : new Error('Provider authorization failed')
    }
  }

  async function cancel(id: string): Promise<{ cancelled: boolean }> {
    cleanup()
    const attempt = attempts.get(id)
    if (!attempt || !/^oauth_[a-f0-9]{32}$/i.test(id)) return { cancelled: false }
    if (attempt.status !== 'pending') return { cancelled: false }
    attempt.status = 'cancelled'
    attempt.updatedAt = now()
    attempt.terminalAt = attempt.updatedAt
    attempt.state = ''
    attempt.verifier = ''
    return { cancelled: true }
  }

  function safeDeviceView(attempt: PendingDeviceCodeAttempt): ProviderDeviceCodeAttemptView {
    return {
      id: attempt.id,
      profileName: attempt.profileName,
      descriptorId: attempt.descriptorId,
      userCode: attempt.userCode,
      verificationUri: attempt.verificationUri,
      ...(attempt.verificationUriComplete ? { verificationUriComplete: attempt.verificationUriComplete } : {}),
      intervalMs: attempt.intervalMs,
      createdAt: attempt.createdAt,
      expiresAt: attempt.expiresAt,
      status: attempt.status,
      updatedAt: attempt.updatedAt,
      ...(attempt.error ? { error: attempt.error } : {}),
      ...(attempt.credentialId ? { credentialId: attempt.credentialId } : {}),
    }
  }

  function deviceDescriptorFor(profile: OAuthProfile): { descriptor: ProviderDescriptor; config: ProviderDeviceCodeConfiguration } {
    const id = profile.descriptorId || profile.provider
    const descriptor = getProviderDescriptor(id)
    if (!descriptor || !descriptor.authMethods.includes('device-code') || !descriptor.deviceCode) {
      throw new Error(`Provider descriptor "${id}" does not implement OAuth device-code authentication in this build`)
    }
    return { descriptor, config: descriptor.deviceCode }
  }

  async function requestDeviceCode(config: ProviderDeviceCodeConfiguration, signal: AbortSignal): Promise<{
    deviceCode: string; userCode: string; verificationUri: string; verificationUriComplete?: string; expiresAt: number; intervalMs: number
  }> {
    let response: Response
    try {
      response = await fetcher(config.deviceAuthorizationUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ client_id: config.clientId, scope: config.scopes.join(' '), ...(config.deviceAuthorizationParams || {}) }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS)]),
        redirect: 'error',
      })
    } catch {
      throw new OAuthTokenError('The OAuth device authorization endpoint could not be reached')
    }
    let text: string
    try { text = await response.text() } catch { throw new OAuthTokenError('The OAuth device authorization endpoint returned an unreadable response') }
    const record = parseJsonRecord(text, 'OAuth device authorization endpoint')
    if (!response.ok || typeof record.error === 'string') {
      const code = typeof record.error === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(record.error) ? record.error : undefined
      throw new OAuthTokenError(code ? `The provider rejected device authorization (${code})` : `OAuth device authorization failed (HTTP ${response.status})`, code)
    }
    const deviceCode = record.device_code
    const userCode = record.user_code
    if (typeof deviceCode !== 'string' || !deviceCode.trim() || deviceCode.length > 16_384 || /[\u0000-\u001f\u007f]/.test(deviceCode)) {
      throw new OAuthTokenError('The provider returned an invalid device_code')
    }
    if (typeof userCode !== 'string' || !userCode.trim() || userCode.length > 128 || /[\u0000-\u001f\u007f]/.test(userCode)) {
      throw new OAuthTokenError('The provider returned an invalid user_code')
    }
    const verificationUri = safeDeviceVerificationUri(record.verification_uri, config, 'verification_uri')
    if (!verificationUri) throw new OAuthTokenError('The provider did not return a verification_uri')
    const verificationUriComplete = safeDeviceVerificationUri(record.verification_uri_complete, config, 'verification_uri_complete')
    const expiresIn = record.expires_in === undefined ? 900 : Number(record.expires_in)
    if (!Number.isFinite(expiresIn) || !Number.isSafeInteger(Math.floor(expiresIn)) || expiresIn <= 0 || expiresIn * 1000 > MAX_DEVICE_CODE_LIFETIME_MS) {
      throw new OAuthTokenError('The provider returned an invalid device-code lifetime')
    }
    const intervalSeconds = record.interval === undefined ? 5 : Number(record.interval)
    if (!Number.isFinite(intervalSeconds) || !Number.isSafeInteger(Math.floor(intervalSeconds)) || intervalSeconds <= 0 || intervalSeconds > 120) {
      throw new OAuthTokenError('The provider returned an invalid device-code polling interval')
    }
    return {
      deviceCode,
      userCode: userCode.trim(),
      verificationUri,
      ...(verificationUriComplete ? { verificationUriComplete } : {}),
      expiresAt: now() + Math.floor(expiresIn * 1000),
      intervalMs: Math.floor(intervalSeconds * 1000),
    }
  }

  async function pollDeviceCode(attempt: PendingDeviceCodeAttempt): Promise<void> {
    const signal = attempt.controller.signal
    try {
      while (attempt.status === 'pending' && !signal.aborted) {
        if (now() >= attempt.expiresAt) {
          attempt.status = 'expired'
          attempt.error = 'The device code expired. Start a new sign-in.'
          break
        }
        await waitForDevicePoll(Math.min(attempt.intervalMs, Math.max(0, attempt.expiresAt - now())), signal)
        if (attempt.status !== 'pending' || signal.aborted) return
        if (now() >= attempt.expiresAt) {
          attempt.status = 'expired'
          attempt.error = 'The device code expired. Start a new sign-in.'
          break
        }
        let response: Response
        try {
          response = await fetcher(attempt.config.tokenUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
            body: new URLSearchParams({ grant_type: DEVICE_CODE_GRANT_TYPE, client_id: attempt.config.clientId, device_code: attempt.deviceCode }),
            signal: AbortSignal.any([signal, AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS)]),
            redirect: 'error',
          })
        } catch {
          if (signal.aborted) return
          throw new OAuthTokenError('The OAuth device token endpoint could not be reached')
        }
        let text: string
        try { text = await response.text() } catch { throw new OAuthTokenError('The OAuth device token endpoint returned an unreadable response') }
        const record = parseJsonRecord(text, 'OAuth device token endpoint')
        if (attempt.status !== 'pending' || signal.aborted) return
        // A slow token endpoint must not turn an already-expired device grant into a connected account.
        if (now() >= attempt.expiresAt) {
          attempt.status = 'expired'
          attempt.error = 'The device code expired. Start a new sign-in.'
          break
        }
        const code = typeof record.error === 'string' ? record.error : undefined
        if (code === 'authorization_pending') { attempt.updatedAt = now(); continue }
        if (code === 'slow_down') {
          const suggested = record.interval === undefined ? attempt.intervalMs / 1000 + 5 : Number(record.interval)
          if (!Number.isFinite(suggested) || suggested <= 0) throw new OAuthTokenError('The provider returned an invalid slow_down interval')
          attempt.intervalMs = Math.min(MAX_DEVICE_POLL_INTERVAL_MS, Math.max(attempt.intervalMs + 5_000, Math.floor(suggested * 1000)))
          attempt.updatedAt = now()
          continue
        }
        if (code === 'access_denied' || code === 'authorization_denied') {
          attempt.status = 'failed'
          attempt.error = 'The provider denied device authorization.'
          break
        }
        if (code === 'expired_token') {
          attempt.status = 'expired'
          attempt.error = 'The device code expired. Start a new sign-in.'
          break
        }
        if (code || !response.ok) {
          const safeCode = code && /^[A-Za-z0-9_.-]{1,80}$/.test(code) ? code : undefined
          throw new OAuthTokenError(safeCode ? `The provider rejected device authorization (${safeCode})` : `OAuth device token exchange failed (HTTP ${response.status})`, safeCode)
        }
        const tokens = parseTokenRecord(record, now, attempt.config.scopes)
        const currentProfile = options.getProfile(attempt.profileName)
        const currentDescriptor = currentProfile ? deviceDescriptorFor(currentProfile).descriptor : undefined
        if (!currentProfile || currentProfile.authMethod !== 'device-code' || providerIdentity(currentProfile) !== attempt.providerId || currentDescriptor?.id !== attempt.descriptorId) {
          throw new Error('The provider profile changed during device authorization; restart the connection flow')
        }
        const account = await options.credentials.createOAuth({
          providerId: attempt.providerId,
          accessToken: tokens.accessToken,
          ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
          ...(tokens.expiresAt === undefined ? {} : { expiresAt: tokens.expiresAt }),
          scopes: tokens.scopes,
          label: attempt.profileName,
        }, attempt.actor)
        try {
          await options.onDeviceCodeComplete?.(attempt.profileName, account, attempt.actor)
        } catch (error) {
          await options.credentials.remove(account.id, attempt.actor).catch(() => false)
          throw error
        }
        attempt.status = 'complete'
        attempt.credentialId = account.id
        attempt.updatedAt = now()
        attempt.terminalAt = attempt.updatedAt
        attempt.deviceCode = ''
        return
      }
    } catch (error) {
      if (signal.aborted && attempt.status === 'cancelled') return
      if (attempt.status === 'pending') {
        attempt.status = 'failed'
        attempt.error = error instanceof Error ? error.message : 'Device authorization failed'
      }
    } finally {
      attempt.deviceCode = ''
      attempt.updatedAt = now()
      if (attempt.status !== 'pending') attempt.terminalAt = attempt.updatedAt
    }
  }

  async function startDeviceCode(profileName: string, actor?: ProviderCredentialActor): Promise<ProviderDeviceCodeAttemptView> {
    cleanup()
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(profileName)) throw new Error('Invalid provider profile name')
    const profile = options.getProfile(profileName)
    if (!profile) throw new Error(`Unknown provider profile: ${profileName}`)
    if (profile.authMethod !== 'device-code') throw new Error('Provider profile must be saved with device-code authentication before starting sign-in')
    const { descriptor, config } = deviceDescriptorFor(profile)
    if (attempts.size + deviceAttempts.size >= MAX_ATTEMPTS) throw new Error('Too many provider authorization attempts are active; cancel an older attempt first')
    const controller = new AbortController()
    const requested = await requestDeviceCode(config, controller.signal)
    const createdAt = now()
    const id = `device_${crypto.randomBytes(16).toString('hex')}`
    const attempt: PendingDeviceCodeAttempt = {
      id,
      profileName,
      providerId: providerIdentity(profile),
      descriptorId: descriptor.id,
      config,
      deviceCode: requested.deviceCode,
      userCode: requested.userCode,
      verificationUri: requested.verificationUri,
      ...(requested.verificationUriComplete ? { verificationUriComplete: requested.verificationUriComplete } : {}),
      intervalMs: requested.intervalMs,
      createdAt,
      expiresAt: requested.expiresAt,
      status: 'pending',
      updatedAt: createdAt,
      ...(actor ? { actor } : {}),
      controller,
    }
    deviceAttempts.set(id, attempt)
    void pollDeviceCode(attempt)
    return safeDeviceView(attempt)
  }

  async function statusDeviceCode(id: string): Promise<ProviderDeviceCodeAttemptView> {
    cleanup()
    const attempt = deviceAttempts.get(id)
    if (!attempt || !/^device_[a-f0-9]{32}$/i.test(id)) throw new Error('Provider device-code attempt not found or expired')
    return safeDeviceView(attempt)
  }

  async function cancelDeviceCode(id: string): Promise<{ cancelled: boolean }> {
    cleanup()
    const attempt = deviceAttempts.get(id)
    if (!attempt || !/^device_[a-f0-9]{32}$/i.test(id) || attempt.status !== 'pending') return { cancelled: false }
    attempt.status = 'cancelled'
    attempt.updatedAt = now()
    attempt.terminalAt = attempt.updatedAt
    attempt.deviceCode = ''
    attempt.controller.abort()
    return { cancelled: true }
  }

  async function accessToken(credentialId: string, oauth: ProviderOAuthTokenConfiguration): Promise<string | undefined> {
    return resolveProviderOAuthAccessToken(credentialId, oauth, options.credentials, fetcher, now)
  }

  return { start, status, complete, cancel, startDeviceCode, statusDeviceCode, cancelDeviceCode, accessToken }
}
