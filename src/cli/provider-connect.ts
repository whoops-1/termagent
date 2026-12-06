import type {
  ProviderCommandAuthAttempt,
  ProviderDeviceCodeAttempt,
  ProviderOAuthAttempt,
  ProviderProfileCatalog,
  ProviderProfileWrite,
} from '../protocol/api.js'
import type { ProviderManagerProfile } from '../providers/manager.js'
import { getProviderDescriptor } from '../providers/registry.js'
import { resolveGoogleVertexProject, resolveGoogleVertexLocation } from '../providers/google-vertex.js'

export type ProviderConnectMethod = 'oauth' | 'device-code' | 'command' | 'cloud-identity'
export type ProviderConnectStatus = 'pending' | 'completing' | 'complete' | 'failed' | 'cancelled' | 'expired'

export type ProviderConnectProfile = {
  profile: ProviderManagerProfile
  descriptorLabel: string
  methods: ProviderConnectMethod[]
}

export type ProviderConnectClient = {
  saveProviderProfile(input: ProviderProfileWrite, existingName?: string): Promise<ProviderProfileCatalog>
  startProviderOAuth(profileName: string): Promise<ProviderOAuthAttempt>
  getProviderOAuthAttempt(id: string): Promise<ProviderOAuthAttempt>
  completeProviderOAuth(id: string, redirectUrl: string): Promise<unknown>
  cancelProviderOAuth(id: string): Promise<{ cancelled: boolean }>
  startProviderDeviceCode(profileName: string): Promise<ProviderDeviceCodeAttempt>
  getProviderDeviceCodeAttempt(id: string): Promise<ProviderDeviceCodeAttempt>
  cancelProviderDeviceCode(id: string): Promise<{ cancelled: boolean }>
  startProviderCommandAuth(profileName: string): Promise<ProviderCommandAuthAttempt>
  getProviderCommandAuthAttempt(id: string): Promise<ProviderCommandAuthAttempt>
  cancelProviderCommandAuth(id: string): Promise<{ cancelled: boolean }>
  requestProviderManageApproval(): Promise<{ requested: true; expiresAt: number; scope: 'provider:manage' }>
  approveProviderManageApproval(code: string): Promise<{ device: Record<string, unknown> }>
  listAwsProfiles?(): Promise<{ profiles: string[] }>
}

export type ProviderConnectIO = {
  ask: (message: string) => Promise<string | undefined>
  write: (message: string, tone?: 'dim' | 'warn' | 'error') => void
  setStatus?: (message: string) => void
  clearStatus?: () => void
  signal?: AbortSignal
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  choose?: (message: string, items: Array<{ id: string; label: string; value: string; detail?: string }>) => Promise<string | undefined>
}

const SUPPORTED_METHODS: readonly ProviderConnectMethod[] = ['oauth', 'device-code', 'command', 'cloud-identity']
const TERMINAL = new Set<ProviderConnectStatus>(['complete', 'failed', 'cancelled', 'expired'])

export function resolveProviderConnectMethod(
  selection: unknown,
  methods: readonly ProviderConnectMethod[],
): ProviderConnectMethod | undefined {
  if (typeof selection !== 'string') return undefined
  return methods.find(method => method === selection)
}

export function listProviderConnectProfiles(catalog: ProviderProfileCatalog): ProviderConnectProfile[] {
  const descriptors = new Map(catalog.descriptors.map(descriptor => [descriptor.id, descriptor]))
  const result: ProviderConnectProfile[] = []
  for (const profile of catalog.profiles) {
    const descriptor = descriptors.get(profile.descriptorId || profile.provider)
    if (!descriptor) continue
    const methods = SUPPORTED_METHODS.filter(method => {
      if (!descriptor.authMethods.includes(method)) return false
      if (method === 'oauth') return Boolean(descriptor.oauth)
      if (method === 'device-code') return Boolean(descriptor.deviceCode)
      if (method === 'command') return Boolean(descriptor.commandAuth)
      return Boolean(descriptor.cloudIdentity)
    })
    if (!methods.length) continue
    result.push({ profile, descriptorLabel: descriptor.label, methods: [...methods] })
  }
  return result.sort((a, b) => a.profile.name.localeCompare(b.profile.name))
}

function isMissingManageScope(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const value = error as { status?: unknown; message?: unknown }
  return value.status === 403 && typeof value.message === 'string' && /scope/i.test(value.message)
}

async function withManageApproval<T>(
  client: ProviderConnectClient,
  io: ProviderConnectIO,
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation()
  } catch (error) {
    if (!isMissingManageScope(error)) throw error
    try {
      await client.requestProviderManageApproval()
    } catch {
      throw new Error('This paired terminal needs provider:manage approval. Run Connect from the daemon owner terminal or pair this device with provider-management access.')
    }
    io.write('Owner approval is required. Check the daemon owner terminal for the one-time provider:manage code; it is not shown on this device.', 'warn')
    const code = (await io.ask('Enter the one-time owner approval code:'))?.trim()
    if (!code) throw new Error('Provider-management approval was cancelled.')
    await client.approveProviderManageApproval(code)
    return await operation()
  }
}

function profileWriteForMethod(profile: ProviderManagerProfile, method: ProviderConnectMethod): ProviderProfileWrite {
  return {
    name: profile.name,
    provider: profile.provider,
    model: profile.model,
    baseUrl: profile.baseUrl,
    authMethod: method,
    ...(profile.descriptorId ? { descriptorId: profile.descriptorId } : {}),
    ...(profile.adapterId ? { adapterId: profile.adapterId } : {}),
    ...(profile.providerId ? { providerId: profile.providerId } : {}),
    ...(profile.vendorId ? { vendorId: profile.vendorId } : {}),
    ...(profile.gatewayId ? { gatewayId: profile.gatewayId } : {}),
    ...(profile.awsProfile ? { awsProfile: profile.awsProfile } : {}),
    ...(profile.vertexProject ? { vertexProject: profile.vertexProject } : {}),
    ...(profile.vertexLocation ? { vertexLocation: profile.vertexLocation } : {}),
  }
}

function abortError(): Error {
  const error = new Error('Provider authentication cancelled')
  error.name = 'AbortError'
  return error
}

async function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw abortError()
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(done, Math.max(0, ms))
    const onAbort = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      reject(abortError())
    }
    function done() {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export async function waitForProviderAttempt<T extends { status: ProviderConnectStatus }>(options: {
  read: () => Promise<T>
  intervalMs: number
  signal?: AbortSignal
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}): Promise<T> {
  const sleep = options.sleep || defaultSleep
  while (true) {
    if (options.signal?.aborted) throw abortError()
    const attempt = await options.read()
    if (TERMINAL.has(attempt.status)) return attempt
    await sleep(Math.max(250, Math.min(30_000, Math.floor(options.intervalMs))), options.signal)
  }
}

function profileMethodLabel(method: ProviderConnectMethod): string {
  if (method === 'oauth') return 'OAuth · browser authorization'
  if (method === 'device-code') return 'Device code · sign in on another device'
  if (method === 'command') return 'Command · run trusted local authentication'
  return 'Cloud identity · provider-native CLI credentials'
}

export async function connectProviderProfile(options: {
  client: ProviderConnectClient
  profile: ProviderManagerProfile
  method: ProviderConnectMethod
  io: ProviderConnectIO
}): Promise<{ status: ProviderConnectStatus; profileName: string }> {
  const { client, profile, method, io } = options
  const signal = io.signal
  let attemptId: string | undefined
  let settled = false
  const sleep = io.sleep || defaultSleep

  try {
    if (signal?.aborted) throw abortError()
    if (profile.authMethod !== method || method === 'cloud-identity') {
      let write = profileWriteForMethod(profile, method)
      if (method === 'cloud-identity') {
        const identity = getProviderDescriptor(profile.descriptorId || profile.provider)?.cloudIdentity
        if (identity?.strategy === 'aws-cli') {
          io.write('Choose which AWS CLI identity TermAgent should use. Profile discovery lists names only; it does not execute credential helpers.', 'dim')
          const discovered = await client.listAwsProfiles?.()
          const names = [...new Set((discovered?.profiles || []).filter(name => typeof name === 'string' && name.length > 0 && name.length <= 128))].slice(0, 256)
          const choices = [
            { id: 'aws:default', label: 'Default credential chain', value: 'default', detail: 'Use environment, AWS_PROFILE, SSO, web identity or container identity' },
            ...names.map(name => ({ id: `aws:${name}`, label: name, value: name, detail: 'Named AWS shared-config profile' })),
          ]
          let selected = io.choose ? await io.choose('Choose an AWS profile:', choices) : undefined
          if (!io.choose) {
            const answer = (await io.ask(`AWS profile [default${names.length ? `, ${names.join(', ')}` : ''}]:`))?.trim()
            selected = answer === undefined ? undefined : (answer || 'default')
          }
          if (selected === undefined) {
            settled = true
            io.write('AWS identity selection cancelled.', 'warn')
            return { status: 'cancelled', profileName: profile.name }
          }
          if (selected !== 'default' && !names.includes(selected)) throw new Error('Choose one of the listed AWS profiles or the default credential chain.')
          write = { ...write, awsProfile: selected === 'default' ? null : selected }
          io.write(selected === 'default' ? 'Using the default AWS credential chain.' : `Using AWS profile "${selected}".`, 'dim')
        } else {
          if (identity?.strategy === 'google-adc') {
            io.write('Google Vertex uses Application Default Credentials from the Google Cloud CLI. Run gcloud auth application-default login first; tokens stay in memory and are not stored in TermAgent.', 'dim')
            const currentProject = profile.vertexProject || resolveGoogleVertexProject()
            const projectAnswer = (await io.ask(`Google Cloud project ID${currentProject ? ` [${currentProject}]` : ''}:`))?.trim()
            if (projectAnswer === undefined) {
              settled = true
              io.write('Google Vertex project selection cancelled.', 'warn')
              return { status: 'cancelled', profileName: profile.name }
            }
            const project = projectAnswer || currentProject
            if (!project) throw new Error('A Google Cloud project ID is required for Vertex AI.')
            const currentLocation = profile.vertexLocation || resolveGoogleVertexLocation()
            const locationAnswer = (await io.ask(`Vertex location [${currentLocation}]:`))?.trim()
            if (locationAnswer === undefined) {
              settled = true
              io.write('Google Vertex location selection cancelled.', 'warn')
              return { status: 'cancelled', profileName: profile.name }
            }
            write = { ...write, vertexProject: project, vertexLocation: locationAnswer || currentLocation }
          } else {
            io.write('Checking the active Azure CLI identity. Run az login first if this device is not signed in.', 'dim')
          }
        }
      }
      await withManageApproval(client, io, () => client.saveProviderProfile(write, profile.name))
    }

    if (method === 'cloud-identity') {
      settled = true
      const identity = getProviderDescriptor(profile.descriptorId || profile.provider)?.cloudIdentity
      io.write(identity?.strategy === 'aws-cli'
        ? `Connected ${profile.name} using AWS CLI-resolved credentials. Temporary AWS credentials are resolved for each request and are not stored in TermAgent.`
        : identity?.strategy === 'google-adc'
          ? `Connected ${profile.name} using Google Application Default Credentials for project ${profile.vertexProject || 'configured project'} (${profile.vertexLocation || 'global'}). Access tokens are refreshed in memory and are not stored in TermAgent.`
          : `Connected ${profile.name} using Microsoft Entra ID through Azure CLI. The access token is refreshed in memory and is not stored in TermAgent.`, 'dim')
      return { status: 'complete', profileName: profile.name }
    }

    if (method === 'oauth') {
      const attempt = await withManageApproval(client, io, () => client.startProviderOAuth(profile.name))
      attemptId = attempt.id
      io.write(`Open this authorization URL in your browser:\n${attempt.authorizationUrl}`, 'dim')
      io.write(`This authorization expires at ${new Date(attempt.expiresAt).toLocaleTimeString()}. Do not share the URL.`, 'warn')
      for (let retry = 0; retry < 3; retry++) {
        const redirectUrl = (await io.ask('After approval, paste the complete redirect URL here:'))?.trim()
        if (!redirectUrl) {
          await client.cancelProviderOAuth(attempt.id).catch(() => undefined)
          settled = true
          io.write('OAuth sign-in cancelled.', 'warn')
          return { status: 'cancelled', profileName: profile.name }
        }
        if (redirectUrl.length > 8192) {
          io.write('The redirect URL is too long. Paste the full browser redirect URL, not the authorization URL.', 'error')
          continue
        }
        try {
          await client.completeProviderOAuth(attempt.id, redirectUrl)
          settled = true
          io.write(`Connected ${profile.name} with OAuth. The credential is attached to this provider profile.`, 'dim')
          return { status: 'complete', profileName: profile.name }
        } catch (error) {
          const latest = await client.getProviderOAuthAttempt(attempt.id).catch(() => undefined)
          if (latest?.status === 'complete') {
            settled = true
            io.write(`Connected ${profile.name} with OAuth.`, 'dim')
            return { status: 'complete', profileName: profile.name }
          }
          if (latest && TERMINAL.has(latest.status)) {
            settled = true
            throw new Error(latest.error || (error instanceof Error ? error.message : 'OAuth authorization failed'))
          }
          if (retry === 2) throw error
          // Never echo an auth server's error text here: it may include the pasted redirect URL or code.
          io.write('The redirect was not accepted. Check the copied URL and try again.', 'warn')
        }
      }
      throw new Error('OAuth authorization could not be completed.')
    }

    if (method === 'device-code') {
      const attempt = await withManageApproval(client, io, () => client.startProviderDeviceCode(profile.name))
      attemptId = attempt.id
      io.write(`Open ${attempt.verificationUriComplete || attempt.verificationUri} in a browser.`, 'dim')
      io.write(`Enter this one-time code: ${attempt.userCode}`, 'warn')
      io.write('Waiting for device authorization. Press Ctrl+C to cancel.', 'dim')
      io.setStatus?.(`Waiting for ${profile.name} device authorization…`)
      const result = await waitForProviderAttempt({
        read: () => client.getProviderDeviceCodeAttempt(attempt.id),
        intervalMs: Math.max(500, attempt.intervalMs),
        signal,
        sleep,
      })
      settled = true
      if (result.status !== 'complete') throw new Error(result.error || `Device authorization ${result.status}.`)
      io.write(`Connected ${profile.name} with device authorization. The credential is attached to this provider profile.`, 'dim')
      return { status: 'complete', profileName: profile.name }
    }

    const attempt = await withManageApproval(client, io, () => client.startProviderCommandAuth(profile.name))
    attemptId = attempt.id
    io.write(`Running ${profile.name} trusted authentication command. Press Ctrl+C to cancel.`, 'dim')
    io.setStatus?.(`Authenticating ${profile.name}…`)
    const result = await waitForProviderAttempt({
      read: () => client.getProviderCommandAuthAttempt(attempt.id),
      intervalMs: 500,
      signal,
      sleep,
    })
    settled = true
    if (result.status !== 'complete') throw new Error(result.error || `Command authentication ${result.status}.`)
    io.write(`Connected ${profile.name} with command authentication. The credential is attached to this provider profile.`, 'dim')
    return { status: 'complete', profileName: profile.name }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      if (attemptId) {
        if (method === 'device-code') await client.cancelProviderDeviceCode(attemptId).catch(() => undefined)
        else if (method === 'command') await client.cancelProviderCommandAuth(attemptId).catch(() => undefined)
        else await client.cancelProviderOAuth(attemptId).catch(() => undefined)
      }
      settled = true
      io.write('Provider authentication cancelled.', 'warn')
      return { status: 'cancelled', profileName: profile.name }
    }
    io.write(error instanceof Error ? error.message : 'Provider authentication failed.', 'error')
    throw error
  } finally {
    io.clearStatus?.()
    if (attemptId && !settled) {
      if (method === 'device-code') await client.cancelProviderDeviceCode(attemptId).catch(() => undefined)
      else if (method === 'command') await client.cancelProviderCommandAuth(attemptId).catch(() => undefined)
      else await client.cancelProviderOAuth(attemptId).catch(() => undefined)
    }
  }
}

export function providerConnectMethodLabel(method: ProviderConnectMethod): string {
  return profileMethodLabel(method)
}
