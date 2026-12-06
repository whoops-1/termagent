import { spawn } from 'node:child_process'
import { terminateProcessGroup, signalProcessGroup } from '../util/child-process.js'
import type { ProviderCloudIdentityConfiguration } from './descriptors.js'

export const GOOGLE_CLOUD_PLATFORM_SCOPE = 'https://www.googleapis.com/auth/cloud-platform'
const GCLOUD_TIMEOUT_MS = 12_000
const MAX_TOKEN_BYTES = 16 * 1024
const TOKEN_CACHE_MS = 45 * 60_000

type CachedToken = { accessToken: string; expiresAt: number }
type RefreshFlight = { promise: Promise<CachedToken>; controller: AbortController; waiters: number }

function abortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) return signal.reason
  const error = new Error('Google ADC token resolution was cancelled')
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

async function readGcloudAdcToken(timeoutMs: number, signal?: AbortSignal): Promise<CachedToken> {
  if (signal?.aborted) throw abortError(signal)
  const args = [
    'auth', 'application-default', 'print-access-token',
    '--scopes', GOOGLE_CLOUD_PLATFORM_SCOPE,
    '--quiet',
  ]
  const child = spawn('gcloud', args, {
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
      } else child.kill('SIGTERM')
    }
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      cleanup()
      terminate()
      reject(error)
    }
    const onAbort = () => fail(abortError(signal))

    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) { onAbort(); return }
    timer = setTimeout(() => fail(new Error(`Google Cloud CLI ADC token resolution timed out after ${timeoutMs}ms.`)), timeoutMs)
    child.once('error', (error: Error) => {
      fail(new Error(`Unable to start Google Cloud CLI (gcloud): ${error.message}. Install the Google Cloud CLI and run gcloud auth application-default login, or configure GOOGLE_APPLICATION_CREDENTIALS.`))
    })
    child.stdout?.on('data', (chunk: any) => {
      if (settled) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.byteLength
      if (size > MAX_TOKEN_BYTES) {
        fail(new Error('Google Cloud CLI ADC token response exceeded the 16 KiB safety limit.'))
        return
      }
      chunks.push(buffer)
    })
    child.once('close', (code: number | null, exitSignal: string | null) => {
      if (settled) return
      settled = true
      cleanup()
      if (code !== 0) {
        reject(new Error(`Google Cloud CLI could not resolve Application Default Credentials (exit ${code ?? exitSignal ?? 'unknown'}). Run gcloud auth application-default login or configure GOOGLE_APPLICATION_CREDENTIALS.`))
        return
      }
      try {
        const token = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)).trim()
        if (!token || token.length > 12_000 || /[\s\u0000-\u001f\u007f]/.test(token)) {
          throw new Error('Google Cloud CLI returned an invalid access token.')
        }
        resolve({ accessToken: token, expiresAt: Date.now() + TOKEN_CACHE_MS })
      } catch (error) {
        reject(error instanceof Error ? error : new Error('Google Cloud CLI returned an invalid access token.'))
      }
    })
  })
}

/**
 * Resolve Google ADC through the installed gcloud CLI. Token material remains
 * in memory, is cached conservatively, and is never persisted or projected to
 * the Web View. The fixed argv is executed without a shell.
 */
export function createGoogleAdcTokenResolver(
  configuration: ProviderCloudIdentityConfiguration,
  options: { timeoutMs?: number } = {},
): (signal?: AbortSignal) => Promise<string> {
  if (configuration.strategy !== 'google-adc') throw new Error('Unsupported Google cloud-identity configuration.')
  const timeoutMs = options.timeoutMs ?? GCLOUD_TIMEOUT_MS
  let cached: CachedToken | undefined
  let pending: RefreshFlight | undefined
  return async (signal?: AbortSignal) => {
    if (signal?.aborted) throw abortError(signal)
    if (cached && cached.expiresAt > Date.now() + 60_000) return cached.accessToken
    let flight = pending
    if (!flight) {
      const controller = new AbortController()
      const created: RefreshFlight = { promise: Promise.resolve({ accessToken: '', expiresAt: 0 }), controller, waiters: 0 }
      created.promise = readGcloudAdcToken(timeoutMs, controller.signal).then(value => {
        cached = value
        return value
      }).finally(() => { if (pending === created) pending = undefined })
      pending = created
      flight = created
    }
    flight.waiters += 1
    try {
      return (await raceAbort(flight.promise, signal)).accessToken
    } finally {
      flight.waiters = Math.max(0, flight.waiters - 1)
      if (flight.waiters === 0 && pending === flight) flight.controller.abort()
    }
  }
}

/** Validate the active ADC identity without retaining or returning its token. */
export async function verifyGoogleAdcIdentity(configuration: ProviderCloudIdentityConfiguration): Promise<void> {
  await createGoogleAdcTokenResolver(configuration)(AbortSignal.timeout(GCLOUD_TIMEOUT_MS + 1_000))
}
