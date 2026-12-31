import { spawn } from 'node:child_process'
import { terminateProcessGroup, signalProcessGroup } from '../util/child-process.js'
import type { ProviderCloudIdentityConfiguration } from './descriptors.js'

export type AwsBedrockCredentials = Readonly<{
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
}>

type AwsCliCredentialsResponse = {
  Version?: unknown
  AccessKeyId?: unknown
  SecretAccessKey?: unknown
  SessionToken?: unknown
  Expiration?: unknown
}

const AWS_CLI_TIMEOUT_MS = 10_000
const MAX_CREDENTIAL_RESPONSE_BYTES = 16 * 1024
const MAX_AWS_PROFILE_OUTPUT_BYTES = 64 * 1024

function abortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) return signal.reason
  const error = new Error('AWS credential resolution was cancelled')
  error.name = 'AbortError'
  return error
}

function safeCredential(value: unknown, label: string, max = 12_000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`AWS CLI returned an invalid ${label}.`)
  }
  return value
}

function parseAwsCliCredentials(raw: string, now = Date.now()): AwsBedrockCredentials {
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { throw new Error('AWS CLI returned an invalid credential response.') }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('AWS CLI returned an invalid credential response.')
  const response = parsed as AwsCliCredentialsResponse
  if (response.Version !== 1) throw new Error('AWS CLI returned an unsupported credential response version.')
  const accessKeyId = safeCredential(response.AccessKeyId, 'access key ID', 256)
  const secretAccessKey = safeCredential(response.SecretAccessKey, 'secret access key', 1024)
  const sessionToken = response.SessionToken === undefined ? undefined : safeCredential(response.SessionToken, 'session token')
  if (response.Expiration !== undefined) {
    if (typeof response.Expiration !== 'string') throw new Error('AWS CLI returned an invalid credential expiration.')
    const expiresAt = Date.parse(response.Expiration)
    if (!Number.isFinite(expiresAt) || expiresAt <= now + 15_000 || expiresAt > now + 7 * 24 * 60 * 60_000) {
      throw new Error('AWS CLI returned expired or implausible temporary credentials.')
    }
  }
  return Object.freeze({ accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) })
}

/**
 * Resolve AWS credentials through the AWS CLI's own provider chain. This delegates
 * SSO, credential_process, role chaining, web identity, container and instance
 * credentials to the installed AWS CLI without importing an AWS SDK.
 *
 * The command and argv are fixed, shell execution is disabled, stdout is bounded,
 * and credential material is returned only to the in-memory request signer.
 */
export async function readAwsCliCredentials(
  timeoutMs = AWS_CLI_TIMEOUT_MS,
  signal?: AbortSignal,
  profile?: string,
): Promise<AwsBedrockCredentials> {
  if (signal?.aborted) throw abortError(signal)
  const args = ['configure', 'export-credentials', '--format', 'process']
  const child = spawn('aws', args, {
    shell: false,
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    ...(profile ? { env: { ...process.env, AWS_PROFILE: profile } } : {}),
  })
  const chunks: any[] = []
  let size = 0
  let settled = false
  let timer: ReturnType<typeof setTimeout> | undefined

  return new Promise<AwsBedrockCredentials>((resolve, reject) => {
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
    timer = setTimeout(() => fail(new Error(`AWS CLI credential resolution timed out after ${timeoutMs}ms.`)), timeoutMs)
    child.once('error', (error: Error) => {
      fail(new Error(`Unable to start AWS CLI (aws): ${error.message}. Install AWS CLI v2 with export-credentials support and configure an AWS identity first.`))
    })
    child.stdout?.on('data', (chunk: any) => {
      if (settled) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.byteLength
      if (size > MAX_CREDENTIAL_RESPONSE_BYTES) {
        fail(new Error('AWS CLI credential response exceeded the 16 KiB limit.'))
        return
      }
      chunks.push(buffer)
    })
    child.once('close', (code: number | null, exitSignal: string | null) => {
      if (settled) return
      settled = true
      cleanup()
      if (code !== 0) {
        reject(new Error(`AWS CLI v2 could not resolve credentials (exit ${code ?? exitSignal ?? 'unknown'}). Run aws login or aws sso login, or configure a valid AWS credential source.`))
        return
      }
      try {
        const output = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))
        resolve(parseAwsCliCredentials(output))
      } catch (error) {
        reject(error instanceof Error ? error : new Error('AWS CLI returned invalid credentials.'))
      }
    })
  })
}

export function createAwsCliCredentialsResolver(
  configuration: ProviderCloudIdentityConfiguration,
  options: { timeoutMs?: number; profile?: string } = {},
): (signal?: AbortSignal) => Promise<AwsBedrockCredentials> {
  if (configuration.strategy !== 'aws-cli') throw new Error('Unsupported AWS cloud-identity configuration.')
  const timeoutMs = options.timeoutMs ?? AWS_CLI_TIMEOUT_MS
  const SAFETY_MARGIN_MS = 60_000
  const DEFAULT_TTL_MS = 5 * 60_000
  let cached: { creds: AwsBedrockCredentials; expiresAtMs: number } | undefined
  let inflight: Promise<AwsBedrockCredentials> | undefined
  return async (signal?: AbortSignal) => {
    if (signal?.aborted) throw abortError(signal)
    if (cached && Date.now() < cached.expiresAtMs - SAFETY_MARGIN_MS) return cached.creds
    if (!inflight) {
      inflight = readAwsCliCredentials(timeoutMs, undefined, options.profile)
        .then(creds => {
          const expiresAtMs = Date.now() + DEFAULT_TTL_MS
          cached = { creds, expiresAtMs }
          return creds
        })
        .finally(() => { inflight = undefined })
    }
    if (!signal) return await inflight
    return await new Promise<AwsBedrockCredentials>((resolve, reject) => {
      const onAbort = () => reject(abortError(signal))
      signal.addEventListener('abort', onAbort, { once: true })
      inflight!.then(
        creds => { signal.removeEventListener('abort', onAbort); resolve(creds) },
        err => { signal.removeEventListener('abort', onAbort); reject(err) },
      )
    })
  }
}

/** List local AWS CLI profile names without resolving credentials or executing profile helpers. */
export async function listAwsCliProfiles(
  timeoutMs = 5_000,
  signal?: AbortSignal,
): Promise<string[]> {
  if (signal?.aborted) throw abortError(signal)
  const child = spawn('aws', ['configure', 'list-profiles'], {
    shell: false,
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  const chunks: Uint8Array[] = []
  let size = 0
  let settled = false
  let timer: ReturnType<typeof setTimeout> | undefined

  return new Promise<string[]>((resolve, reject) => {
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
    timer = setTimeout(() => fail(new Error(`AWS CLI profile discovery timed out after ${timeoutMs}ms.`)), timeoutMs)
    child.once('error', (error: Error) => {
      fail(new Error(`Unable to start AWS CLI (aws): ${error.message}. Install AWS CLI v2 to enumerate named profiles.`))
    })
    child.stdout?.on('data', (chunk: any) => {
      if (settled) return
      const buffer = Buffer.from(chunk)
      size += buffer.byteLength
      if (size > MAX_AWS_PROFILE_OUTPUT_BYTES) {
        fail(new Error('AWS CLI profile list exceeded the 64 KiB safety limit.'))
        return
      }
      chunks.push(buffer)
    })
    child.once('close', (code: number | null, exitSignal: string | null) => {
      if (settled) return
      settled = true
      cleanup()
      if (code !== 0) {
        reject(new Error(`AWS CLI could not list profiles (exit ${code ?? exitSignal ?? 'unknown'}).`))
        return
      }
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))
        const profiles = [...new Set(text.split(/\r?\n/).map(item => item.trim()).filter(item =>
          item.length > 0 && item.length <= 128 && !/[\u0000-\u001f\u007f\[\]]/.test(item),
        ))].slice(0, 256)
        resolve(profiles)
      } catch {
        reject(new Error('AWS CLI returned an invalid UTF-8 profile list.'))
      }
    })
  })
}

/** Verify the current AWS CLI identity without returning or persisting its credentials. */
export async function verifyAwsCliIdentity(configuration: ProviderCloudIdentityConfiguration, profile?: string): Promise<void> {
  await createAwsCliCredentialsResolver(configuration, { profile })(AbortSignal.timeout(AWS_CLI_TIMEOUT_MS + 1_000))
}
