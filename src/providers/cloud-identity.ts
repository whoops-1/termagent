import { spawn } from 'node:child_process'
import { terminateProcessGroup, signalProcessGroup } from '../util/child-process.js'
import type { ProviderCloudIdentityConfiguration } from './descriptors.js'

const AZURE_SCOPE = 'https://cognitiveservices.azure.com/.default'
const AZURE_TIMEOUT_MS = 10_000
const MAX_TOKEN_RESPONSE_BYTES = 16 * 1024
const TOKEN_REFRESH_SKEW_MS = 5 * 60_000

type AzureCliTokenResponse = {
  accessToken?: unknown
  expires_on?: unknown
  expiresOn?: unknown
}

type CachedToken = { accessToken: string; expiresAt: number }

function abortError(signal?: AbortSignal): Error {
  const reason = signal?.reason
  if (reason instanceof Error) return reason
  const error = new Error('Cloud identity token request was cancelled')
  error.name = 'AbortError'
  return error
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(abortError(signal))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value) },
      error => { signal.removeEventListener('abort', onAbort); reject(error) },
    )
  })
}

function parseExpiry(value: AzureCliTokenResponse, now: number): number {
  let expiresAt: number | undefined
  if (typeof value.expires_on === 'number' && Number.isFinite(value.expires_on)) {
    expiresAt = value.expires_on * 1000
  } else if (typeof value.expires_on === 'string' && value.expires_on.trim()) {
    const numeric = Number(value.expires_on)
    expiresAt = Number.isFinite(numeric) ? numeric * 1000 : Date.parse(value.expires_on)
  } else if (typeof value.expiresOn === 'string') {
    expiresAt = Date.parse(value.expiresOn)
  }
  if (!Number.isFinite(expiresAt) || (expiresAt as number) <= now + 30_000 || (expiresAt as number) > now + 24 * 60 * 60_000) {
    throw new Error('Azure CLI returned an invalid or already-expired access-token expiration.')
  }
  return expiresAt as number
}

async function readAzureCliToken(scope: string, timeoutMs: number, signal?: AbortSignal): Promise<CachedToken> {
  if (signal?.aborted) throw abortError(signal)
  const args = ['account', 'get-access-token', '--scope', scope, '--output', 'json']
  const child = spawn('az', args, {
    shell: false,
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  const chunks: any[] = []
  let size = 0
  let settled = false
  let timer: ReturnType<typeof setTimeout> | undefined

  return new Promise<CachedToken>((resolve, reject) => {
    const cleanup = () => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const terminate = () => {
      if (child.pid) {
        signalProcessGroup(child.pid, 'SIGTERM')
        void terminateProcessGroup(child.pid, { graceMs: 500, pollMs: 20 })
      } else {
        child.kill('SIGTERM')
      }
    }
    const fail = (error: any) => {
      if (settled) return
      settled = true
      cleanup()
      terminate()
      reject(error)
    }
    const onAbort = () => fail(abortError(signal))

    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) { onAbort(); return }
    timer = setTimeout(() => fail(new Error(`Azure CLI token request timed out after ${timeoutMs}ms. Ensure Azure CLI is installed and signed in with az login.`)), timeoutMs)
    child.once('error', (error: any) => fail(new Error(`Unable to start Azure CLI (az): ${error.message}`)))
    child.stdout?.on('data', (chunk: any) => {
      if (settled) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.byteLength
      if (size > MAX_TOKEN_RESPONSE_BYTES) {
        fail(new Error('Azure CLI token response exceeded the 16 KiB limit.'))
        return
      }
      chunks.push(buffer)
    })
    child.once('close', (code: any, signal: any) => {
      if (settled) return
      settled = true
      cleanup()
      if (code !== 0) {
        reject(new Error(`Azure CLI could not obtain a Microsoft Entra token (exit ${code ?? signal ?? 'unknown'}). Run az login and verify the active account.`))
        return
      }
      let parsed: unknown
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))
        parsed = JSON.parse(text)
      } catch {
        reject(new Error('Azure CLI returned an invalid token response.'))
        return
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        reject(new Error('Azure CLI returned an invalid token response.'))
        return
      }
      const token = parsed as AzureCliTokenResponse
      if (typeof token.accessToken !== 'string' || !token.accessToken.trim() || token.accessToken.length > 12_000 || /[\u0000-\u001f\u007f]/.test(token.accessToken)) {
        reject(new Error('Azure CLI returned an invalid access token.'))
        return
      }
      try {
        resolve({ accessToken: token.accessToken, expiresAt: parseExpiry(token, Date.now()) })
      } catch (error) {
        reject(error instanceof Error ? error : new Error('Azure CLI returned an invalid token expiration.'))
      }
    })
  })
}

/** Creates a runtime-only, memory-cached resolver for the fixed Azure CLI identity flow. */
export function createAzureCliTokenResolver(
  configuration: ProviderCloudIdentityConfiguration,
  options: { timeoutMs?: number; refreshSkewMs?: number } = {},
): (signal?: AbortSignal) => Promise<string> {
  if (configuration.strategy !== 'azure-cli' || configuration.scope !== AZURE_SCOPE) {
    throw new Error('Unsupported Azure cloud-identity configuration.')
  }
  const timeoutMs = options.timeoutMs ?? AZURE_TIMEOUT_MS
  const refreshSkewMs = options.refreshSkewMs ?? TOKEN_REFRESH_SKEW_MS
  let cached: CachedToken | undefined
  let pending: { promise: Promise<CachedToken>; controller: AbortController; waiters: number } | undefined

  return async (signal?: AbortSignal): Promise<string> => {
    if (signal?.aborted) throw abortError(signal)
    const now = Date.now()
    if (cached && cached.expiresAt - now > refreshSkewMs) return cached.accessToken
    let flight = pending
    if (!flight) {
      const controller = new AbortController()
      const created: { promise: Promise<CachedToken>; controller: AbortController; waiters: number } = { promise: undefined as unknown as Promise<CachedToken>, controller, waiters: 0 }
      created.promise = readAzureCliToken(configuration.scope, timeoutMs, controller.signal)
        .then(token => { cached = token; return token })
        .finally(() => { if (pending === created) pending = undefined })
      pending = created
      flight = created
    }
    flight.waiters += 1
    try {
      return (await raceAbort(flight.promise, signal)).accessToken
    } finally {
      flight.waiters = Math.max(0, flight.waiters - 1)
      // Shared refresh work survives while any request still needs it. The last cancelled waiter
      // tears down the CLI process group instead of leaving an orphaned credential command.
      if (flight.waiters === 0 && pending === flight) flight.controller.abort()
    }
  }
}

/** Verifies a current Azure CLI login without persisting or returning its token to callers. */
export async function verifyAzureCliIdentity(configuration: ProviderCloudIdentityConfiguration): Promise<void> {
  await createAzureCliTokenResolver(configuration)(AbortSignal.timeout(AZURE_TIMEOUT_MS + 1_000))
}

export const AZURE_COGNITIVE_SERVICES_SCOPE = AZURE_SCOPE
