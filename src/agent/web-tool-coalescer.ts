import type { ToolCall } from '../session/store.js'

type WebSearchArgs = {
  query: string
  limit?: number
  allowed_domains?: string[]
  blocked_domains?: string[]
}

type WebFetchArgs = {
  url: string
  max_bytes?: number
  format?: 'markdown' | 'text' | 'raw' | 'html'
  max_chars?: number
  offset?: number
  timeout_seconds?: number
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function parseArgs(call: ToolCall): Record<string, unknown> | undefined {
  const raw = call.function.arguments
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    return record(JSON.parse(raw))
  } catch {
    return undefined
  }
}

function usableWebCall(call: ToolCall): boolean {
  if (call.function.name !== 'web_search' && call.function.name !== 'web_fetch') return true
  const args = parseArgs(call)
  if (!args) return true // Keep malformed JSON on the normal validation/error path.
  if (call.function.name === 'web_search') {
    return Object.prototype.hasOwnProperty.call(args, 'query')
  }
  return Object.prototype.hasOwnProperty.call(args, 'url')
}

/**
 * Drop empty required-argument web calls when the same provider response also
 * contains meaningful work. A lone malformed call is retained so the normal
 * ToolRegistry validation path can explain the failure to the model.
 */
export function removeEmptyWebToolCalls(calls: readonly ToolCall[]): {
  calls: ToolCall[]
  removedCallIds: string[]
} {
  const filtered = calls.filter(usableWebCall)
  if (filtered.length === 0 || filtered.length === calls.length) {
    return { calls: [...calls], removedCallIds: [] }
  }
  const retained = new Set(filtered)
  return {
    calls: filtered,
    removedCallIds: calls.filter(call => !retained.has(call)).map(call => call.id),
  }
}

/**
 * Convert one parallel web_search + one-or-more web_fetch calls into a single
 * web_research call. It only coalesces local tool calls; provider-hosted web
 * search remains under the provider's native execution contract.
 */
export function coalesceWebSearchFetchCalls(
  calls: readonly ToolCall[],
  canCoalesce: (call: ToolCall) => boolean = () => true,
): { calls: ToolCall[]; removedCallIds: string[]; coalesced: boolean } {
  const searches = calls.filter(call => call.function.name === 'web_search')
  const fetches = calls.filter(call => call.function.name === 'web_fetch')
  if (searches.length !== 1 || fetches.length === 0 || fetches.length > 10) {
    return { calls: [...calls], removedCallIds: [], coalesced: false }
  }

  const searchCall = searches[0]!
  if (!canCoalesce(searchCall) || !fetches.every(canCoalesce)) {
    return { calls: [...calls], removedCallIds: [], coalesced: false }
  }

  const searchArgs = parseArgs(searchCall) as WebSearchArgs | undefined
  const fetchArgs = fetches.map(parseArgs) as Array<WebFetchArgs | undefined>
  if (!searchArgs || typeof searchArgs.query !== 'string' || searchArgs.query.trim().length < 2) {
    return { calls: [...calls], removedCallIds: [], coalesced: false }
  }
  if (fetchArgs.some(args => !args || typeof args.url !== 'string' || !args.url.trim())) {
    return { calls: [...calls], removedCallIds: [], coalesced: false }
  }

  const compositeArgs = {
    query: searchArgs.query,
    ...(Number.isInteger(searchArgs.limit) ? { limit: searchArgs.limit } : {}),
    ...(Array.isArray(searchArgs.allowed_domains) ? { allowed_domains: searchArgs.allowed_domains } : {}),
    ...(Array.isArray(searchArgs.blocked_domains) ? { blocked_domains: searchArgs.blocked_domains } : {}),
    fetches: fetchArgs,
  }
  const composite: ToolCall = {
    ...searchCall,
    function: {
      name: 'web_research',
      arguments: JSON.stringify(compositeArgs),
    },
  }
  const firstIndex = Math.min(calls.indexOf(searchCall), ...fetches.map(call => calls.indexOf(call)))
  const removed = new Set<ToolCall>([searchCall, ...fetches])
  const output = [...calls].filter(call => !removed.has(call))
  output.splice(firstIndex, 0, composite)
  return {
    calls: output,
    removedCallIds: fetches.map(call => call.id),
    coalesced: true,
  }
}
