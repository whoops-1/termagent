import type { ChatMessage } from '../session/store.js'

const MAX_TRACKED_ROUTES = 256

export function isThinkingSignatureError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  if (!message) return false
  return /signature/i.test(message) && /(?:thinking|reasoning|redacted|invalid|missing|required|empty|mismatch|corrupt)/i.test(message)
}

export function thinkingRouteKey(input: { provider?: string; model?: string; baseUrl?: string }): string {
  const provider = String(input.provider || 'unknown').trim().toLowerCase()
  const model = String(input.model || 'unknown').trim().toLowerCase()
  const baseUrl = String(input.baseUrl || '').trim().toLowerCase().replace(/\/+$/, '')
  return `${provider}|${model}|${baseUrl}`
}

/**
 * Tracks provider routes that rejected replayed thinking blocks missing valid
 * cryptographic signatures, so subsequent requests strip unsigned thinking
 * blocks automatically instead of failing repeatedly mid-turn.
 */
export class ThinkingSignatureTracker {
  private readonly rejected = new Set<string>()

  requiresSignature(routeKey: string): boolean {
    return this.rejected.has(routeKey)
  }

  markRejected(routeKey: string): void {
    if (!routeKey) return
    if (this.rejected.has(routeKey)) return
    if (this.rejected.size >= MAX_TRACKED_ROUTES) {
      const oldest = this.rejected.values().next().value
      if (oldest !== undefined) this.rejected.delete(oldest)
    }
    this.rejected.add(routeKey)
  }

  clear(): void {
    this.rejected.clear()
  }

  get size(): number {
    return this.rejected.size
  }
}

export const sharedThinkingSignatures = new ThinkingSignatureTracker()

/**
 * Return a shallow-copied message list with unsigned reasoning blocks removed
 * from assistant messages. Signed blocks and redacted blocks are preserved.
 */
export function stripUnsignedReasoning(messages: readonly ChatMessage[]): { messages: ChatMessage[]; stripped: number } {
  let stripped = 0
  const out = messages.map((message) => {
    if (message.role !== 'assistant') return message
    const msg = message as Record<string, any>
    let changed = false
    const next: Record<string, any> = { ...msg }

    if (Array.isArray(msg.reasoningParts)) {
      const kept = msg.reasoningParts.filter((part: any) => {
        if (!part || typeof part !== 'object') return false
        const hasSignature = typeof part.signature === 'string' && part.signature.length > 0
        const hasRedacted = typeof part.redactedData === 'string' && part.redactedData.length > 0
        if (hasSignature || hasRedacted) return true
        changed = true
        stripped++
        return false
      })
      if (changed) {
        if (kept.length) next.reasoningParts = kept
        else delete next.reasoningParts
      }
    }

    const hasSingleSig = typeof msg.reasoningSignature === 'string' && msg.reasoningSignature.length > 0
    const hasSingleRedacted = typeof msg.reasoningRedactedData === 'string' && msg.reasoningRedactedData.length > 0
    if (msg.reasoning && !hasSingleSig && !hasSingleRedacted && (!Array.isArray(next.reasoningParts) || next.reasoningParts.length === 0)) {
      delete next.reasoning
      changed = true
      stripped++
    }

    return changed ? (next as ChatMessage) : message
  })
  return { messages: stripped > 0 ? out : [...messages], stripped }
}
