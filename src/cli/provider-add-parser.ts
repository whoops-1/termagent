import type { ProviderProfileDraft } from '../providers/manager.js'
import { getProviderDescriptor } from '../providers/registry.js'

export interface ParsedProviderAddCommand {
  draft: ProviderProfileDraft
  apiKey?: string
  activate: boolean
}

function tokenizeArgs(input: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let escape = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (escape) {
      current += ch
      escape = false
      continue
    }
    if (ch === '\\' && quote !== "'") {
      escape = true
      continue
    }
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (escape) current += '\\'
  if (quote) throw new Error('Unterminated quote in /provider add arguments.')
  if (current) tokens.push(current)
  return tokens
}

export const PROVIDER_ADD_USAGE =
  'Usage: /provider add <name> --provider <id> --model <model> [--url <baseUrl>] [--account-id <id>] [--api-key-env <ENV>] [--api-key <key>] [--header <Key:Value>] [--use]'

export function parseProviderAddCommand(rawArgs: string): ParsedProviderAddCommand {
  const tokens = tokenizeArgs(rawArgs.trim())
  if (!tokens.length) throw new Error(PROVIDER_ADD_USAGE)

  let name = ''
  let provider = ''
  let descriptorId: string | undefined
  let adapterId: string | undefined
  let model = ''
  let baseUrl = ''
  let accountId = ''
  let apiKeyEnv: string | undefined
  let apiKey: string | undefined
  let activate = false
  const headers: Record<string, string> = {}

  const readValue = (index: number, flag: string, inline?: string): { value: string; nextIndex: number } => {
    if (inline !== undefined) return { value: inline, nextIndex: index }
    const next = tokens[index + 1]
    if (next === undefined) throw new Error(`Missing value for ${flag}. ${PROVIDER_ADD_USAGE}`)
    return { value: next, nextIndex: index + 1 }
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (!token.startsWith('--')) {
      if (!name) {
        name = token
        continue
      }
      throw new Error(`Unexpected positional argument "${token}". ${PROVIDER_ADD_USAGE}`)
    }
    const eqIdx = token.indexOf('=')
    const flag = eqIdx === -1 ? token : token.slice(0, eqIdx)
    const inline = eqIdx === -1 ? undefined : token.slice(eqIdx + 1)

    if (flag === '--use' || flag === '--activate') {
      activate = true
      continue
    }
    if (flag === '--provider' || flag === '--type') {
      const r = readValue(i, flag, inline)
      provider = r.value.trim()
      i = r.nextIndex
      continue
    }
    if (flag === '--descriptor') {
      const r = readValue(i, flag, inline)
      descriptorId = r.value.trim()
      i = r.nextIndex
      continue
    }
    if (flag === '--adapter') {
      const r = readValue(i, flag, inline)
      adapterId = r.value.trim()
      i = r.nextIndex
      continue
    }
    if (flag === '--model') {
      const r = readValue(i, flag, inline)
      model = r.value.trim()
      i = r.nextIndex
      continue
    }
    if (flag === '--url' || flag === '--base-url') {
      const r = readValue(i, flag, inline)
      baseUrl = r.value.trim()
      i = r.nextIndex
      continue
    }
    if (flag === '--account-id') {
      const r = readValue(i, flag, inline)
      accountId = r.value.trim()
      i = r.nextIndex
      continue
    }
    if (flag === '--api-key-env') {
      const r = readValue(i, flag, inline)
      apiKeyEnv = r.value.trim()
      i = r.nextIndex
      continue
    }
    if (flag === '--api-key') {
      const r = readValue(i, flag, inline)
      apiKey = r.value.trim()
      i = r.nextIndex
      continue
    }
    if (flag === '--header' || flag === '-H') {
      const r = readValue(i, flag, inline)
      const colon = r.value.indexOf(':')
      if (colon <= 0) throw new Error(`Invalid --header "${r.value}". Expected Key:Value.`)
      const key = r.value.slice(0, colon).trim()
      const value = r.value.slice(colon + 1).trim()
      if (!key || !value) throw new Error(`Invalid --header "${r.value}". Header name and value must be non-empty.`)
      headers[key] = value
      i = r.nextIndex
      continue
    }
    throw new Error(`Unknown option "${flag}". ${PROVIDER_ADD_USAGE}`)
  }

  if (!name) throw new Error(`Provider profile name is required. ${PROVIDER_ADD_USAGE}`)
  const requestedProvider = provider || descriptorId || 'openai-compatible'
  const normalizedProvider = requestedProvider === 'cloudflare' ? 'cloudflare-workers-ai' : requestedProvider
  const descriptor = getProviderDescriptor(descriptorId || normalizedProvider)

  if (!model) throw new Error(`--model is required. ${PROVIDER_ADD_USAGE}`)
  if (!baseUrl) {
    if ((normalizedProvider === 'cloudflare-workers-ai' || descriptor?.id === 'cloudflare-workers-ai') && accountId) {
      if (!/^[a-zA-Z0-9_-]{8,128}$/.test(accountId)) {
        throw new Error('Invalid Cloudflare --account-id format.')
      }
      baseUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`
    } else if (descriptor?.defaultBaseUrl && !descriptor.defaultBaseUrl.includes('{')) {
      baseUrl = descriptor.defaultBaseUrl
    } else {
      throw new Error(`--url is required for provider "${normalizedProvider}" (or pass --account-id for cloudflare-workers-ai).`)
    }
  }

  const draft: ProviderProfileDraft = {
    name,
    provider: normalizedProvider,
    model,
    baseUrl,
    ...(descriptorId ? { descriptorId } : descriptor ? { descriptorId: descriptor.id } : {}),
    ...(adapterId ? { adapterId } : {}),
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
    ...(Object.keys(headers).length ? { headers } : {}),
  }

  return { draft, apiKey, activate }
}
