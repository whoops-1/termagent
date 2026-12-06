import type { ProviderAdapterDescriptor } from './descriptors.js'
import { PROVIDER_ADAPTER_CONTRACT_VERSION, type ProviderAdapter, type ProviderConfig, type ProviderDiscoveredModel, type ProviderTokenCount, type ProviderUsage, type StreamEvent } from './types.js'

/**
 * Raised when a registered adapter violates the stable TermAgent provider
 * boundary. These failures are deterministic and must not be retried as
 * transient network/provider errors.
 */
export class ProviderAdapterContractError extends Error {
  readonly code = 'PROVIDER_ADAPTER_CONTRACT'
  readonly adapterId: string

  constructor(adapterId: string, detail: string) {
    super(`Provider adapter "${adapterId}" violated contract v1: ${detail}`)
    this.name = 'ProviderAdapterContractError'
    this.adapterId = adapterId
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function validateUsage(adapterId: string, value: unknown): asserts value is ProviderUsage {
  if (!isRecord(value)) throw new ProviderAdapterContractError(adapterId, 'usage must be an object')
  for (const field of ['inputTokens', 'outputTokens'] as const) {
    if (!isTokenCount(value[field])) {
      throw new ProviderAdapterContractError(adapterId, `usage.${field} must be a non-negative safe integer`)
    }
  }
  for (const field of [
    'totalTokens',
    'contextTokens',
    'cacheReadTokens',
    'cacheWriteTokens',
    'reasoningTokens',
    'toolUsePromptTokens',
  ] as const) {
    if (value[field] !== undefined && !isTokenCount(value[field])) {
      throw new ProviderAdapterContractError(adapterId, `usage.${field} must be a non-negative safe integer`)
    }
  }
  if (value.cacheTokensExcludedFromInput !== undefined && typeof value.cacheTokensExcludedFromInput !== 'boolean') {
    throw new ProviderAdapterContractError(adapterId, 'usage.cacheTokensExcludedFromInput must be boolean')
  }
  if (value.modalityTokens !== undefined) {
    if (!isRecord(value.modalityTokens)) {
      throw new ProviderAdapterContractError(adapterId, 'usage.modalityTokens must be an object')
    }
    for (const group of ['prompt', 'cached', 'candidates', 'toolUsePrompt'] as const) {
      const counts = value.modalityTokens[group]
      if (counts === undefined) continue
      if (!isRecord(counts) || Object.values(counts).some(count => !isTokenCount(count))) {
        throw new ProviderAdapterContractError(adapterId, `usage.modalityTokens.${group} must contain non-negative safe integers`)
      }
    }
  }
}

function validateToolCall(adapterId: string, value: unknown, label: string): void {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id.trim()) {
    throw new ProviderAdapterContractError(adapterId, `${label}.id must be a non-empty string`)
  }
  if (value.type !== 'function' || !isRecord(value.function)) {
    throw new ProviderAdapterContractError(adapterId, `${label} must be a normalized function tool call`)
  }
  if (typeof value.function.name !== 'string' || !value.function.name.trim()) {
    throw new ProviderAdapterContractError(adapterId, `${label}.function.name must be a non-empty string`)
  }
  if (typeof value.function.arguments !== 'string') {
    throw new ProviderAdapterContractError(adapterId, `${label}.function.arguments must be a string`)
  }
}

/** Validate an untrusted adapter event before it enters Agent/runtime state. */
export function assertProviderStreamEvent(adapterId: string, value: unknown): asserts value is StreamEvent {
  if (!isRecord(value) || typeof value.type !== 'string') {
    throw new ProviderAdapterContractError(adapterId, 'stream event must be an object with a type')
  }
  switch (value.type) {
    case 'text':
    case 'reasoning':
      if (typeof value.delta !== 'string') {
        throw new ProviderAdapterContractError(adapterId, `${value.type}.delta must be a string`)
      }
      return
    case 'usage':
      validateUsage(adapterId, value.usage)
      return
    case 'tool_call':
      validateToolCall(adapterId, value.call, 'tool_call.call')
      if (value.providerExecuted !== undefined && typeof value.providerExecuted !== 'boolean') {
        throw new ProviderAdapterContractError(adapterId, 'tool_call.providerExecuted must be boolean')
      }
      return
    case 'tool_result':
      validateToolCall(adapterId, value.call, 'tool_result.call')
      if (typeof value.output !== 'string') {
        throw new ProviderAdapterContractError(adapterId, 'tool_result.output must be a string')
      }
      if (value.error !== undefined && typeof value.error !== 'string') {
        throw new ProviderAdapterContractError(adapterId, 'tool_result.error must be a string')
      }
      if (value.providerExecuted !== undefined && typeof value.providerExecuted !== 'boolean') {
        throw new ProviderAdapterContractError(adapterId, 'tool_result.providerExecuted must be boolean')
      }
      return
    case 'done':
      if (value.finishReason !== undefined && typeof value.finishReason !== 'string') {
        throw new ProviderAdapterContractError(adapterId, 'done.finishReason must be a string when present')
      }
      return
    default:
      throw new ProviderAdapterContractError(adapterId, `unknown normalized event type "${value.type}"`)
  }
}

/** Validate the factory result against the registered descriptor before exposing it. */
export function assertProviderAdapter(
  adapter: unknown,
  descriptor: ProviderAdapterDescriptor,
  config: ProviderConfig,
): asserts adapter is ProviderAdapter {
  if (!isRecord(adapter)) throw new ProviderAdapterContractError(descriptor.id, 'factory must return an adapter object')
  if (adapter.contractVersion !== PROVIDER_ADAPTER_CONTRACT_VERSION) {
    throw new ProviderAdapterContractError(descriptor.id, `instance contractVersion must equal ${PROVIDER_ADAPTER_CONTRACT_VERSION}`)
  }
  if (adapter.id !== descriptor.id) {
    throw new ProviderAdapterContractError(descriptor.id, `instance id must equal registered adapter ID "${descriptor.id}"`)
  }
  if (adapter.adapterId !== descriptor.id) {
    throw new ProviderAdapterContractError(descriptor.id, `instance adapterId must equal "${descriptor.id}"`)
  }
  if (adapter.protocol !== descriptor.protocol) {
    throw new ProviderAdapterContractError(descriptor.id, `instance protocol must equal "${descriptor.protocol}"`)
  }
  if (adapter.model !== config.model) {
    throw new ProviderAdapterContractError(descriptor.id, 'instance model must match the resolved provider configuration')
  }
  if (typeof adapter.stream !== 'function') {
    throw new ProviderAdapterContractError(descriptor.id, 'instance must implement stream(messages, tools, signal)')
  }
  if (adapter.countTokens !== undefined && typeof adapter.countTokens !== 'function') {
    throw new ProviderAdapterContractError(descriptor.id, 'countTokens must be a function when provided')
  }
  if (adapter.listModels !== undefined && typeof adapter.listModels !== 'function') {
    throw new ProviderAdapterContractError(descriptor.id, 'listModels must be a function when provided')
  }
  if (descriptor.capabilities.modelDiscovery === 'supported' && typeof adapter.listModels !== 'function') {
    throw new ProviderAdapterContractError(descriptor.id, 'descriptor advertises model discovery but the adapter does not implement listModels(signal)')
  }
  if (adapter.config !== undefined && (!isRecord(adapter.config) || adapter.config.model !== config.model)) {
    throw new ProviderAdapterContractError(descriptor.id, 'instance config model must match the resolved model')
  }
}

function validateTokenCount(adapterId: string, value: unknown): asserts value is ProviderTokenCount {
  if (!isRecord(value) || !isTokenCount(value.inputTokens) || typeof value.source !== 'string' || !value.source.trim()) {
    throw new ProviderAdapterContractError(adapterId, 'countTokens must return undefined or { inputTokens, source }')
  }
}

/** Normalize adapter model metadata and discard every field outside the public contract. */
export function normalizeProviderDiscoveredModels(adapterId: string, value: unknown): ProviderDiscoveredModel[] {
  if (!Array.isArray(value) || value.length > 2_000) {
    throw new ProviderAdapterContractError(adapterId, 'listModels must return an array containing at most 2,000 models')
  }
  const result: ProviderDiscoveredModel[] = []
  const ids = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) throw new ProviderAdapterContractError(adapterId, 'model entries must be objects')
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    const label = typeof item.label === 'string' ? item.label.trim() : ''
    if (!id || id.length > 256 || /[\u0000-\u001f\u007f]/.test(id)) {
      throw new ProviderAdapterContractError(adapterId, 'model.id must be a non-empty safe string no longer than 256 characters')
    }
    if (!label || label.length > 160 || /[\u0000-\u001f\u007f]/.test(label)) {
      throw new ProviderAdapterContractError(adapterId, 'model.label must be a non-empty safe string no longer than 160 characters')
    }
    if (ids.has(id)) continue
    ids.add(id)
    const optionalText = (key: string, max: number) => {
      const candidate = item[key]
      if (candidate === undefined) return undefined
      if (typeof candidate !== 'string' || !candidate.trim() || candidate.length > max || /[\u0000-\u001f\u007f]/.test(candidate)) {
        throw new ProviderAdapterContractError(adapterId, `model.${key} must be a safe string when present`)
      }
      return candidate.trim()
    }
    const optionalNumber = (key: string) => {
      const candidate = item[key]
      if (candidate === undefined) return undefined
      if (!Number.isSafeInteger(candidate) || Number(candidate) < 1) {
        throw new ProviderAdapterContractError(adapterId, `model.${key} must be a positive safe integer when present`)
      }
      return Number(candidate)
    }
    const contextWindow = optionalNumber('contextWindow')
    const maxOutputTokens = optionalNumber('maxOutputTokens')
    const owner = optionalText('owner', 96)
    const family = optionalText('family', 96)
    const format = optionalText('format', 48)
    const parameterSize = optionalText('parameterSize', 48)
    const quantizationLevel = optionalText('quantizationLevel', 48)
    const sizeBytes = optionalNumber('sizeBytes')
    const publisherVersionId = optionalText('publisherVersionId', 64)
    const launchStage = optionalText('launchStage', 48)
    const versionState = optionalText('versionState', 48)
    let supportedActions: string[] | undefined
    if (item.supportedActions !== undefined) {
      const knownActions = new Set(['viewRestApi', 'openNotebook', 'createApplication', 'openFineTuningPipeline', 'openPromptTuningPipeline', 'openGenie', 'deploy', 'multiDeployVertex', 'deployGke', 'openGenerationAiStudio', 'requestAccess', 'openEvaluationPipeline', 'openNotebooks', 'openFineTuningPipelines', 'fineTune'])
      if (!Array.isArray(item.supportedActions) || item.supportedActions.length > 32) {
        throw new ProviderAdapterContractError(adapterId, 'model.supportedActions must be an array containing at most 32 action names')
      }
      supportedActions = [...new Set(item.supportedActions.map(action => {
        if (typeof action !== 'string' || !knownActions.has(action)) {
          throw new ProviderAdapterContractError(adapterId, 'model.supportedActions contains an unknown action name')
        }
        return action
      }))]
    }
    let families: string[] | undefined
    if (item.families !== undefined) {
      if (!Array.isArray(item.families) || item.families.length > 16) {
        throw new ProviderAdapterContractError(adapterId, 'model.families must be an array containing at most 16 strings')
      }
      families = [...new Set(item.families.map(value => {
        if (typeof value !== 'string' || !value.trim() || value.trim().length > 96 || /[\u0000-\u001f\u007f]/.test(value)) {
          throw new ProviderAdapterContractError(adapterId, 'model.families entries must be safe strings no longer than 96 characters')
        }
        return value.trim()
      }))]
    }
    let capabilities: ProviderDiscoveredModel['capabilities'] | undefined
    if (item.capabilities !== undefined) {
      if (!isRecord(item.capabilities)) throw new ProviderAdapterContractError(adapterId, 'model.capabilities must be an object when present')
      const entries: Record<string, boolean> = {}
      for (const key of ['tools', 'streaming', 'vision', 'audio', 'video', 'reasoning'] as const) {
        const candidate = item.capabilities[key]
        if (candidate === undefined) continue
        if (typeof candidate !== 'boolean') throw new ProviderAdapterContractError(adapterId, `model.capabilities.${key} must be boolean`)
        entries[key] = candidate
      }
      if (Object.keys(entries).length) capabilities = entries as ProviderDiscoveredModel['capabilities']
    }
    result.push({
      id,
      label,
      ...(owner ? { owner } : {}),
      ...(family ? { family } : {}),
      ...(families?.length ? { families } : {}),
      ...(format ? { format } : {}),
      ...(sizeBytes ? { sizeBytes } : {}),
      ...(parameterSize ? { parameterSize } : {}),
      ...(quantizationLevel ? { quantizationLevel } : {}),
      ...(publisherVersionId ? { publisherVersionId } : {}),
      ...(launchStage ? { launchStage } : {}),
      ...(versionState ? { versionState } : {}),
      ...(supportedActions?.length ? { supportedActions } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      ...(maxOutputTokens ? { maxOutputTokens } : {}),
      ...(capabilities ? { capabilities } : {}),
    })
  }
  return result
}

function abortError(): Error {
  const error = new Error('Provider request aborted')
  Object.assign(error, { code: 'ABORT_ERR' })
  return error
}

/**
 * Enforce the normalized stream lifecycle: typed events, one final `done`,
 * and no successful EOF before that terminal event. The provider-specific
 * parser remains responsible for its native wire format and must stop its
 * iterator immediately after emitting `done`.
 */
export async function* enforceProviderStreamContract(
  adapterId: string,
  source: AsyncGenerator<StreamEvent>,
  signal: AbortSignal,
): AsyncGenerator<StreamEvent> {
  const iterator = source[Symbol.asyncIterator]()
  let closed = false
  let terminal = false
  try {
    while (true) {
      if (signal.aborted) throw abortError()
      const next = await iterator.next()
      if (next.done) {
        closed = true
        break
      }
      if (signal.aborted) throw abortError()
      assertProviderStreamEvent(adapterId, next.value)
      if (next.value.type === 'done') {
        terminal = true
        yield next.value
        const trailing = await iterator.next()
        if (!trailing.done) {
          throw new ProviderAdapterContractError(adapterId, 'stream emitted an event after its terminal done event')
        }
        closed = true
        return
      }
      yield next.value
    }
    if (signal.aborted) throw abortError()
    if (!terminal) throw new ProviderAdapterContractError(adapterId, 'stream ended without a terminal done event')
  } finally {
    if (!closed && typeof iterator.return === 'function') {
      try {
        await iterator.return(undefined)
      } catch {
        // Preserve the original protocol/transport failure during cleanup.
      }
    }
  }
}

/**
 * Preserve the adapter instance and its method receiver while putting one
 * validation boundary around streaming and native token counting.
 */
export function enforceProviderAdapterContract(adapter: ProviderAdapter): ProviderAdapter {
  const stream: ProviderAdapter['stream'] = (messages, tools, signal) =>
    enforceProviderStreamContract(adapter.adapterId, adapter.stream(messages, tools, signal), signal)

  const countTokens = adapter.countTokens
    ? (async (messages: Parameters<NonNullable<ProviderAdapter['countTokens']>>[0],
      tools: Parameters<NonNullable<ProviderAdapter['countTokens']>>[1],
      signal: AbortSignal) => {
      const result = await adapter.countTokens!(messages, tools, signal)
      if (result !== undefined) validateTokenCount(adapter.adapterId, result)
      return result
    })
    : undefined

  const listModels = adapter.listModels
    ? async (signal: AbortSignal) => normalizeProviderDiscoveredModels(adapter.adapterId, await adapter.listModels!(signal))
    : undefined

  return new Proxy(adapter, {
    get(target, property) {
      if (property === 'stream') return stream
      if (property === 'countTokens') return countTokens
      if (property === 'listModels') return listModels
      const value = Reflect.get(target, property, target) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
