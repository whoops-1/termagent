import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import { terminateProcessGroup } from '../util/child-process.js'
import type { ProviderDescriptor, ProviderProfileMetadata } from './descriptors.js'
import type { ProviderCredentialActor, ProviderCredentialAccount, ProviderCredentialService } from './credentials.js'
import { getProviderDescriptor } from './registry.js'

const MAX_ATTEMPTS = 128
const TERMINAL_RETENTION_MS = 60_000
const MAX_CREDENTIAL_OUTPUT_BYTES = 16_384
const DEFAULT_TIMEOUT_MS = 30_000

type CommandProfile = ProviderProfileMetadata & { provider: string }
type AttemptStatus = 'pending' | 'completing' | 'complete' | 'failed' | 'cancelled' | 'expired'

type PendingCommandAttempt = {
  id: string
  profileName: string
  providerId: string
  descriptorId: string
  createdAt: number
  expiresAt: number
  updatedAt: number
  status: AttemptStatus
  error?: string
  credentialId?: string
  actor: ProviderCredentialActor
  controller: AbortController
  completion?: Promise<void>
  terminalAt?: number
}

export interface ProviderCommandAuthAttemptView {
  id: string
  profileName: string
  descriptorId: string
  createdAt: number
  expiresAt: number
  updatedAt: number
  status: AttemptStatus
  error?: string
  credentialId?: string
}

export interface ProviderCommandAuthManager {
  start(profileName: string, actor?: ProviderCredentialActor): Promise<ProviderCommandAuthAttemptView>
  status(id: string): Promise<ProviderCommandAuthAttemptView>
  cancel(id: string): Promise<{ cancelled: boolean }>
  close(): Promise<void>
}

class CommandExecutionError extends Error {
  constructor(readonly code: 'unavailable' | 'timeout' | 'output-too-large' | 'empty-output' | 'invalid-output' | 'failed' | 'cancelled') {
    super(code)
    this.name = 'CommandExecutionError'
  }
}

function providerIdentity(profile: CommandProfile): string {
  return profile.providerId || profile.vendorId || profile.gatewayId || profile.descriptorId || profile.provider
}

function descriptorFor(profile: CommandProfile): ProviderDescriptor {
  const id = profile.descriptorId || profile.provider
  const descriptor = getProviderDescriptor(id)
  if (!descriptor) throw new Error(`Provider profile references unknown descriptor: ${id}`)
  if (!descriptor.authMethods.includes('command') || !descriptor.commandAuth) {
    throw new Error(`Provider descriptor "${descriptor.id}" does not implement command authentication in this build`)
  }
  return descriptor
}

function safeView(attempt: PendingCommandAttempt): ProviderCommandAuthAttemptView {
  return {
    id: attempt.id,
    profileName: attempt.profileName,
    descriptorId: attempt.descriptorId,
    createdAt: attempt.createdAt,
    expiresAt: attempt.expiresAt,
    updatedAt: attempt.updatedAt,
    status: attempt.status,
    ...(attempt.error ? { error: attempt.error } : {}),
    ...(attempt.credentialId ? { credentialId: attempt.credentialId } : {}),
  }
}

function errorMessage(error: unknown): string {
  if (!(error instanceof CommandExecutionError)) return 'Provider authentication could not be completed'
  switch (error.code) {
    case 'unavailable': return 'The configured authentication command is unavailable on this device'
    case 'timeout': return 'The authentication command timed out'
    case 'output-too-large': return 'The authentication command produced too much output'
    case 'empty-output': return 'The authentication command returned no credential'
    case 'invalid-output': return 'The authentication command returned invalid credential output'
    case 'cancelled': return 'Authentication command was cancelled'
    default: return 'The authentication command exited unsuccessfully'
  }
}

function runCredentialCommand(input: {
  command: readonly string[]
  cwd: string
  timeoutMs: number
  signal: AbortSignal
}): Promise<string> {
  return new Promise((resolve, reject) => {
    if (input.signal.aborted) return reject(new CommandExecutionError('cancelled'))
    const executable = input.command[0]
    if (!executable) return reject(new CommandExecutionError('unavailable'))
    const detached = process.platform !== 'win32'
    let child
    try {
      child = spawn(executable, input.command.slice(1), {
        cwd: input.cwd,
        env: process.env,
        shell: false,
        detached,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    } catch {
      reject(new CommandExecutionError('unavailable'))
      return
    }

    const chunks: Uint8Array[] = []
    let outputBytes = 0
    let outputTooLarge = false
    let timedOut = false
    let spawnUnavailable = false
    let spawnFailed = false
    let outputReadFailed = false
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let forceTimer: ReturnType<typeof setTimeout> | undefined
    let terminationStarted = false

    const terminate = () => {
      if (terminationStarted) return
      terminationStarted = true
      if (child.pid && detached) {
        void terminateProcessGroup(child.pid, { graceMs: 500, pollMs: 25 }).catch(() => undefined)
      } else {
        try { child.kill('SIGTERM') } catch {}
        forceTimer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 500)
      }
    }
    const onAbort = () => terminate()
    input.signal.addEventListener('abort', onAbort, { once: true })

    timer = setTimeout(() => {
      timedOut = true
      terminate()
    }, input.timeoutMs)

    child.stdout?.on('data', (chunk: Uint8Array) => {
      const value = Buffer.from(chunk)
      outputBytes += value.byteLength
      if (outputBytes > MAX_CREDENTIAL_OUTPUT_BYTES) {
        outputTooLarge = true
        value.fill(0)
        terminate()
        return
      }
      chunks.push(value)
    })
    child.stdout?.on('error', () => {
      outputReadFailed = true
      terminate()
    })
    child.on('error', (error: Error & { code?: string }) => {
      if (error.code === 'ENOENT' || error.code === 'EACCES') spawnUnavailable = true
      else spawnFailed = true
    })
    child.on('close', (code: number | null) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (forceTimer) clearTimeout(forceTimer)
      input.signal.removeEventListener('abort', onAbort)
      const clearChunks = () => { for (const chunk of chunks) chunk.fill(0) }
      if (input.signal.aborted) { clearChunks(); reject(new CommandExecutionError('cancelled')); return }
      if (timedOut) { clearChunks(); reject(new CommandExecutionError('timeout')); return }
      if (outputTooLarge) { clearChunks(); reject(new CommandExecutionError('output-too-large')); return }
      if (spawnUnavailable) { clearChunks(); reject(new CommandExecutionError('unavailable')); return }
      if (spawnFailed || outputReadFailed || code !== 0) { clearChunks(); reject(new CommandExecutionError('failed')); return }
      const output = Buffer.concat(chunks)
      clearChunks()
      let token: string
      try { token = new TextDecoder('utf-8', { fatal: true }).decode(output).trim() }
      catch { output.fill(0); reject(new CommandExecutionError('invalid-output')); return }
      output.fill(0)
      if (!token) { reject(new CommandExecutionError('empty-output')); return }
      if (token.includes('\u0000') || /[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(token)) {
        reject(new CommandExecutionError('invalid-output'))
        return
      }
      resolve(token)
    })
  })
}

export function createProviderCommandAuthManager(options: {
  credentials: ProviderCredentialService
  getProfile: (name: string) => CommandProfile | undefined
  cwd: string
  now?: () => number
  onComplete: (profileName: string, account: ProviderCredentialAccount, actor: ProviderCredentialActor, descriptorId: string) => Promise<void>
}): ProviderCommandAuthManager {
  const attempts = new Map<string, PendingCommandAttempt>()
  const now = options.now || Date.now

  function cleanup() {
    const time = now()
    for (const [id, attempt] of attempts) {
      if (attempt.status === 'pending' && time >= attempt.expiresAt) {
        attempt.status = 'expired'
        attempt.updatedAt = time
        attempt.terminalAt = time
        attempt.controller.abort()
      } else if (attempt.status !== 'pending' && attempt.status !== 'completing' && attempt.terminalAt !== undefined && time - attempt.terminalAt > TERMINAL_RETENTION_MS) {
        attempts.delete(id)
      }
    }
  }

  async function execute(attempt: PendingCommandAttempt, descriptor: ProviderDescriptor): Promise<void> {
    let account: ProviderCredentialAccount | undefined
    try {
      const commandAuth = descriptor.commandAuth
      if (!commandAuth) throw new CommandExecutionError('unavailable')
      const secret = await runCredentialCommand({
        command: commandAuth.command,
        cwd: options.cwd,
        timeoutMs: commandAuth.timeoutMs || DEFAULT_TIMEOUT_MS,
        signal: attempt.controller.signal,
      })
      if (attempt.status !== 'pending') return
      if (now() >= attempt.expiresAt) {
        attempt.status = 'expired'
        attempt.updatedAt = now()
        attempt.terminalAt = attempt.updatedAt
        return
      }
      const currentProfile = options.getProfile(attempt.profileName)
      if (!currentProfile || currentProfile.authMethod !== 'command' || providerIdentity(currentProfile) !== attempt.providerId || (currentProfile.descriptorId || currentProfile.provider) !== attempt.descriptorId) {
        throw new Error('Provider profile changed during command authentication')
      }
      attempt.status = 'completing'
      attempt.updatedAt = now()
      account = await options.credentials.create({ providerId: attempt.providerId, value: secret, label: attempt.profileName }, attempt.actor)
      attempt.credentialId = account.id
      await options.onComplete(attempt.profileName, account, attempt.actor, attempt.descriptorId)
      attempt.status = 'complete'
      attempt.updatedAt = now()
      attempt.terminalAt = attempt.updatedAt
    } catch (error) {
      if (account) {
        await options.credentials.remove(account.id, attempt.actor).catch(() => false)
        delete attempt.credentialId
      }
      if (attempt.status === 'cancelled' || attempt.status === 'expired') return
      attempt.status = 'failed'
      attempt.error = errorMessage(error)
      attempt.updatedAt = now()
      attempt.terminalAt = attempt.updatedAt
    }
  }

  return {
    async start(profileName, actor = { type: 'local' }) {
      cleanup()
      const profile = options.getProfile(profileName)
      if (!profile) throw new Error(`Unknown provider profile: ${profileName}`)
      if (profile.authMethod !== 'command') throw new Error('Provider profile must be saved with command authentication before connecting')
      const descriptor = descriptorFor(profile)
      if ([...attempts.values()].some(item => item.profileName === profileName && (item.status === 'pending' || item.status === 'completing'))) {
        throw new Error(`Provider command authentication is already running for profile "${profileName}"`)
      }
      if (attempts.size >= MAX_ATTEMPTS) throw new Error('Too many provider command authentication attempts; retry after cleanup')
      const createdAt = now()
      const timeoutMs = descriptor.commandAuth!.timeoutMs || DEFAULT_TIMEOUT_MS
      const attempt: PendingCommandAttempt = {
        id: `command_${crypto.randomBytes(16).toString('hex')}`,
        profileName,
        providerId: providerIdentity(profile),
        descriptorId: descriptor.id,
        createdAt,
        expiresAt: createdAt + timeoutMs + 5_000,
        updatedAt: createdAt,
        status: 'pending',
        actor,
        controller: new AbortController(),
      }
      attempts.set(attempt.id, attempt)
      attempt.completion = execute(attempt, descriptor)
      void attempt.completion
      return safeView(attempt)
    },
    async status(id) {
      cleanup()
      const attempt = attempts.get(id)
      if (!attempt || !/^command_[a-f0-9]{32}$/i.test(id)) throw new Error('Provider command authentication attempt not found or expired')
      return safeView(attempt)
    },
    async cancel(id) {
      cleanup()
      const attempt = attempts.get(id)
      if (!attempt || !/^command_[a-f0-9]{32}$/i.test(id)) throw new Error('Provider command authentication attempt not found or expired')
      if (attempt.status !== 'pending') return { cancelled: false }
      attempt.status = 'cancelled'
      attempt.updatedAt = now()
      attempt.terminalAt = attempt.updatedAt
      attempt.controller.abort()
      return { cancelled: true }
    },
    async close() {
      const active = [...attempts.values()].filter(item => item.status === 'pending' || item.status === 'completing')
      for (const attempt of active) {
        if (attempt.status === 'pending') {
          attempt.status = 'cancelled'
          attempt.updatedAt = now()
          attempt.terminalAt = attempt.updatedAt
          attempt.controller.abort()
        }
      }
      await Promise.allSettled(active.map(item => item.completion).filter((value): value is Promise<void> => Boolean(value)))
    },
  }
}
