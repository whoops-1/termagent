import type { ChatMessage } from '../session/store.js'

export interface ContextBudgetOptions {
  maxContextTokens: number
  maxOutputTokens?: number
  threshold?: number
  reserveTokens?: number
  recentTokens?: number
}

export interface ContextBudget {
  maxContextTokens: number
  maxOutputTokens: number
  threshold: number
  reserveTokens: number
  recentTokens: number
  usableTokens: number
  compactTargetTokens: number
  toolSchemaTokens: number
  skillDescriptorTokens: number
  explicitSkillTokens: number
  safetyReserveTokens: number
}

export interface ContextSectionBudget {
  instructions: number
  repository: number
  skillDescriptors: number
  explicitSkill: number
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export function normalizeThreshold(value: number | undefined, fallback = 0.82): number {
  const numeric = typeof value === 'number' ? value : Number.NaN
  if (!Number.isFinite(numeric)) return fallback
  if (numeric <= 0) return fallback
  if (numeric > 1) return clamp(numeric / 100, 0.1, 1)
  return clamp(numeric, 0.1, 1)
}

function estimateTextTokens(text: string): number {
  let ascii = 0
  let latin = 0
  let dense = 0
  let emoji = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0) || 0
    if (cp <= 0x7f) ascii++
    else if (
      (cp >= 0x0900 && cp <= 0x097f) ||
      (cp >= 0x0980 && cp <= 0x0dff) ||
      (cp >= 0x0600 && cp <= 0x06ff) ||
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0x3040 && cp <= 0x30ff)
    ) dense++
    else if (cp >= 0x1f000 && cp <= 0x1faff) emoji++
    else latin++
  }
  return Math.ceil(ascii / 4 + latin / 3 + dense / 1.8 + emoji / 1.3)
}

export function estimateTokens(value: unknown): number {
  if (value == null) return 0
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return estimateTextTokens(text)
}

function tokenWeightBucket(cp: number): 0 | 1 | 2 | 3 {
  if (cp <= 0x7f) return 0
  if (
    (cp >= 0x0900 && cp <= 0x097f) ||
    (cp >= 0x0980 && cp <= 0x0dff) ||
    (cp >= 0x0600 && cp <= 0x06ff) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0x3040 && cp <= 0x30ff)
  ) return 2
  if (cp >= 0x1f000 && cp <= 0x1faff) return 3
  return 1
}

function scoreBuckets(ascii: number, latin: number, dense: number, emoji: number): number {
  return Math.ceil(ascii / 4 + latin / 3 + dense / 1.8 + emoji / 1.3)
}

function fitPrefixLength(text: string, maxTokens: number): number {
  let ascii = 0
  let latin = 0
  let dense = 0
  let emoji = 0
  let offset = 0
  while (offset < text.length) {
    const cp = text.codePointAt(offset) || 0
    const step = cp > 0xffff ? 2 : 1
    const bucket = tokenWeightBucket(cp)
    if (bucket === 0) ascii++
    else if (bucket === 1) latin++
    else if (bucket === 2) dense++
    else emoji++
    if (scoreBuckets(ascii, latin, dense, emoji) > maxTokens) break
    offset += step
  }
  return offset
}

function fitSuffixStart(text: string, maxTokens: number): number {
  let ascii = 0
  let latin = 0
  let dense = 0
  let emoji = 0
  let offset = text.length
  while (offset > 0) {
    let start = offset - 1
    // Keep UTF-16 surrogate pairs intact when scanning backwards.
    const low = text.charCodeAt(start)
    if (low >= 0xdc00 && low <= 0xdfff && start > 0) {
      const high = text.charCodeAt(start - 1)
      if (high >= 0xd800 && high <= 0xdbff) start--
    }
    const cp = text.codePointAt(start) || 0
    const bucket = tokenWeightBucket(cp)
    if (bucket === 0) ascii++
    else if (bucket === 1) latin++
    else if (bucket === 2) dense++
    else emoji++
    if (scoreBuckets(ascii, latin, dense, emoji) > maxTokens) break
    offset = start
  }
  return offset
}

export function truncateToTokenBudget(text: string, maxTokens: number): string {
  if (!text || maxTokens <= 0) return ''
  if (estimateTokens(text) <= maxTokens) return text
  const marker = '\n[truncated to fit context budget]'
  const markerTokens = estimateTokens(marker)

  // The old implementation budgeted only for the source text and appended the
  // truncation marker afterwards. That could make an already-budgeted request
  // exceed the context limit by a handful of tokens, especially when the
  // remaining budget was tiny. Reserve the marker before finding the prefix.
  if (markerTokens >= maxTokens) {
    const end = fitPrefixLength(text, maxTokens)
    return text.slice(0, Math.max(1, end)).trimEnd()
  }

  const bodyBudget = maxTokens - markerTokens
  const end = fitPrefixLength(text, bodyBudget)
  const cut = text.slice(0, Math.max(1, end)).trimEnd()
  return `${cut}${marker}`
}
export function truncateAroundTokenBudget(text: string, maxTokens: number): string {
  if (!text || maxTokens <= 0) return ''
  if (estimateTokens(text) <= maxTokens) return text

  const marker = '\n[truncated to fit context budget; middle omitted]\n'
  const markerTokens = estimateTokens(marker)
  if (markerTokens >= maxTokens) return truncateToTokenBudget(marker.trim(), maxTokens)

  const bodyBudget = maxTokens - markerTokens
  const headBudget = Math.max(1, Math.floor(bodyBudget * 0.68))
  const tailBudget = Math.max(1, bodyBudget - headBudget)

  const head = text.slice(0, fitPrefixLength(text, headBudget)).trimEnd()
  const tail = text.slice(fitSuffixStart(text, tailBudget)).trimStart()
  return `${head}${marker}${tail}`
}

export function estimateMessageTokens(message: ChatMessage): number {
  let tokens = 6 + estimateTokens(message.content || '')
  if (message.reasoning) tokens += estimateTokens(message.reasoning)
  if (message.tool_calls) tokens += estimateTokens(message.tool_calls) + 4
  if (message.tool_call_id) tokens += estimateTokens(message.tool_call_id) + 2
  if (message.name) tokens += estimateTokens(message.name) + 2
  return tokens
}

export function estimateMessagesTokens(messages: readonly ChatMessage[]): number {
  return messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0)
}
export interface ContextAccounting {
  toolDefinitions: number
  toolCalls: number
  toolResults: number
  summaries: number
  skills: number
  systemNotices: number
  instructions: number
  repository: number
  skillDescriptors: number
  loadedSkills: number
  multimodal: number
  other: number
  total: number
}

function messageCategoryTokens(messages: readonly ChatMessage[], predicate: (message: ChatMessage) => boolean): number {
  return messages.reduce((sum, message) => sum + (predicate(message) ? estimateMessageTokens(message) : 0), 0)
}

/**
 * Break down the same estimated request footprint used by the context budget
 * into the major sources that can consume model context. This mirrors
 * TermAgent's explicit tool-output budgeting without introducing a second
 * incompatible token estimator.
 */
export function accountContext(
  messages: readonly ChatMessage[],
  tools: readonly Record<string, unknown>[] = [],
): ContextAccounting {
  const systemMessages = messages.filter(message => message.role === 'system')
  const toolResults = messageCategoryTokens(messages, message => message.role === 'tool')
  const toolCalls = messageCategoryTokens(messages, message => message.role === 'assistant' && Boolean(message.tool_calls?.length))
  // These are mutually exclusive accounting buckets. A single system prompt
  // can contain both a skill section and a summary heading (for example, the
  // compacted prompt's `## Next Move` after `## Skills`). Counting the full
  // message in both buckets made the breakdown exceed the request total.
  const isSkillMessage = (message: ChatMessage) =>
    typeof message.content === 'string' && /## Skills|skill discovery|explicit skill/i.test(message.content || '')
  const isSummaryMessage = (message: ChatMessage) =>
    typeof message.content === 'string' && /Earlier conversation summary|## (?:Objective|Important Details|Work State|Todo|Next Move|Relevant Files)/i.test(message.content || '')
  const summaries = systemMessages
    .filter(message => isSummaryMessage(message) && !isSkillMessage(message))
    .reduce((sum, message) => sum + estimateMessageTokens(message), 0)
  const skills = systemMessages
    .filter(isSkillMessage)
    .reduce((sum, message) => sum + estimateMessageTokens(message), 0)
  const instructionTokens = systemMessages.filter(message => /Project instructions:/i.test(message.content || '')).reduce((sum, message) => sum + estimateTokens((message.content || '').split('Repository context:')[0]), 0)
  const repositoryTokens = systemMessages.filter(message => /Repository context:/i.test(message.content || '')).reduce((sum, message) => sum + estimateTokens((message.content || '').split('Repository context:')[1] || ''), 0)
  const skillDescriptorTokens = systemMessages.reduce((sum, message) => {
    const content = message.content || ''
    const heading = /(?:Relevant skills \(descriptors only\)|Available skills \(likely matches first; descriptors only\)):/i.exec(content)
    if (!heading || heading.index === undefined) return sum
    const afterHeading = content.slice(heading.index + heading[0].length)
    const descriptorSection = afterHeading.split(/\n\n(?:Explicitly loaded skill:|Restored skill context:)/i)[0] || ''
    return sum + estimateTokens(descriptorSection)
  }, 0)
  const loadedSkillTokens = systemMessages.filter(message => /<restored_skill|<skill>/i.test(message.content || '')).reduce((sum, message) => sum + estimateMessageTokens(message), 0)
  const multimodal = messages.reduce((sum, message) => {
    const imageCount = Array.isArray(message.images) ? message.images.length : 0
    const documentCount = Array.isArray(message.documents) ? message.documents.length : 0
    // Media payload tokens are model-specific. Reserve a bounded placeholder per
    // attachment; Bedrock's CountTokens operation replaces this estimate when
    // the request is close enough to the context limit and AWS identity is available.
    return sum + imageCount * 1_024 + documentCount * 2_048
  }, 0)
  const systemTotal = messageCategoryTokens(systemMessages, () => true)
  const systemNotices = Math.max(0, systemTotal - summaries - skills)
  const toolDefinitions = estimateToolSchemasTokens(tools)
  const other = Math.max(0, estimateMessagesTokens(messages) - toolResults - toolCalls - messageCategoryTokens(systemMessages, () => true))
  const total = estimateMessagesTokens(messages) + toolDefinitions + multimodal
  return { toolDefinitions, toolCalls, toolResults, summaries, skills, systemNotices, instructions:instructionTokens, repository:repositoryTokens, skillDescriptors:skillDescriptorTokens, loadedSkills:loadedSkillTokens, multimodal, other, total }
}
export function estimateToolSchemasTokens(
  tools: readonly Record<string, unknown>[],
): number {
  return estimateTokens(tools)
}

export function createContextBudget(options: ContextBudgetOptions): ContextBudget {
  const maxContextTokens = Math.max(256, Math.floor(options.maxContextTokens || 128_000))
  const outputHardLimit = Math.max(128, Math.floor(maxContextTokens * 0.40))
  const maxOutputTokens = options.maxOutputTokens === undefined
    ? Math.min(outputHardLimit, 32_768, Math.max(512, Math.floor(maxContextTokens * 0.08)))
    : Math.min(outputHardLimit, Math.max(0, Math.floor(options.maxOutputTokens)))
  const threshold = normalizeThreshold(options.threshold)
  const safetyReserveTokens = options.reserveTokens === undefined || options.reserveTokens <= 0
    ? Math.min(Math.floor(maxContextTokens * 0.20), Math.max(512, Math.min(65_536, Math.ceil(maxContextTokens * 0.05))))
    : Math.min(Math.floor(maxContextTokens * 0.35), Math.max(0, Math.floor(options.reserveTokens)))
  const reserveTokens = Math.max(maxOutputTokens, safetyReserveTokens)
  const thresholdLimit = Math.floor(maxContextTokens * threshold)
  const usableTokens = Math.max(1, thresholdLimit - reserveTokens)
  // Keep a meaningful recent tail on large models. The 128k hard ceiling is a
  // memory-safety limit for retained transcript data, not a model context cap.
  const recentTokens = options.recentTokens === undefined || options.recentTokens <= 0
    ? Math.min(usableTokens, 128_000, Math.max(256, Math.floor(maxContextTokens * 0.24)))
    : Math.min(Math.floor(maxContextTokens * 0.55), usableTokens, Math.max(0, Math.floor(options.recentTokens)))
  const compactTargetTokens = Math.max(1, Math.floor(Math.min(usableTokens * 0.72, maxContextTokens * 0.62)))
  const toolSchemaTokens = Math.min(32_000, Math.max(256, Math.floor(usableTokens * 0.12)))
  const skillDescriptorTokens = Math.min(8_000, Math.max(128, Math.floor(usableTokens * 0.025)))
  const explicitSkillTokens = Math.min(48_000, Math.max(256, Math.floor(usableTokens * 0.14)))
  return { maxContextTokens, maxOutputTokens, threshold, reserveTokens, recentTokens, usableTokens, compactTargetTokens, toolSchemaTokens, skillDescriptorTokens, explicitSkillTokens, safetyReserveTokens }
}

export interface RepositoryContextBudget {
  mapTokens: number
  mapPaths: number
  retrievalTokens: number
  retrievalBytes: number
  retrievalFiles: number
  retrievalFileBytes: number
}

/** Scale repository context with the actual model window while retaining hard
 * output bounds that keep indexing/retrieval safe on low-memory devices. */
export function deriveRepositoryContextBudget(maxContextTokens: number, options: { mapTokens?: number; maxBytes?: number; repositoryFiles?: number } = {}): RepositoryContextBudget {
  const window = Math.max(256, Math.floor(maxContextTokens || 128_000))
  const mapCeiling = Math.min(64_000, Math.max(256, Math.floor(window * 0.40)))
  const autoMap = Math.min(32_000, mapCeiling, Math.max(Math.min(2_600, Math.floor(window * 0.12)), Math.floor(window * 0.055)))
  const mapTokens = options.mapTokens && options.mapTokens > 0 ? Math.min(mapCeiling, Math.floor(options.mapTokens)) : autoMap
  const retrievalCeiling = Math.min(48_000, Math.max(256, Math.floor(window * 0.25)))
  const autoRetrieval = Math.min(retrievalCeiling, Math.max(Math.min(7_000, retrievalCeiling), Math.floor(window * 0.075)))
  const retrievalTokens = options.maxBytes && options.maxBytes > 0
    ? Math.min(retrievalCeiling, Math.max(256, Math.floor(options.maxBytes / 4)))
    : autoRetrieval
  const retrievalBytes = Math.min(192 * 1024, retrievalCeiling * 4, options.maxBytes && options.maxBytes > 0 ? Math.max(1_024, Math.floor(options.maxBytes)) : retrievalTokens * 4)
  const repositoryFiles = Math.max(0, Math.floor(options.repositoryFiles || 0))
  const retrievalFiles = Math.min(24, Math.max(2, Math.ceil(window / 48_000)), repositoryFiles || 24)
  const retrievalFileBytes = Math.min(64 * 1024, Math.max(8 * 1024, Math.floor(retrievalBytes / Math.max(1, retrievalFiles))))
  const mapPaths = Math.min(800, Math.max(32, Math.ceil(mapTokens / 24)), repositoryFiles || 800)
  return { mapTokens, mapPaths, retrievalTokens, retrievalBytes, retrievalFiles, retrievalFileBytes }
}

export function allocateContextSections(
  availableTokens: number,
  options: { explicitSkill?: boolean } = {},
): ContextSectionBudget {
  const total = Math.max(1, Math.floor(availableTokens))
  const weights = options.explicitSkill
    ? { instructions: 0.42, repository: 0.28, skillDescriptors: 0.08, explicitSkill: 0.22 }
    : { instructions: 0.48, repository: 0.42, skillDescriptors: 0.10, explicitSkill: 0 }

  const minimums = options.explicitSkill
    ? { instructions: 16, repository: 16, skillDescriptors: 16, explicitSkill: 32 }
    : { instructions: 16, repository: 16, skillDescriptors: 16, explicitSkill: 0 }
  const minSum = minimums.instructions + minimums.repository + minimums.skillDescriptors + minimums.explicitSkill
  if (total <= minSum) {
    let remainder = total
    const result = {
      instructions: Math.min(minimums.instructions, remainder),
      repository: 0,
      skillDescriptors: 0,
      explicitSkill: 0,
    }
    remainder -= result.instructions
    if (remainder > 0) {
      result.repository = Math.min(minimums.repository, remainder)
      remainder -= result.repository
    }
    if (remainder > 0) {
      result.skillDescriptors = Math.min(minimums.skillDescriptors, remainder)
      remainder -= result.skillDescriptors
    }
    if (remainder > 0 && options.explicitSkill) result.explicitSkill = remainder
    return result
  }

  const weighted = {
    instructions: Math.floor(total * weights.instructions),
    repository: Math.floor(total * weights.repository),
    skillDescriptors: Math.floor(total * weights.skillDescriptors),
    explicitSkill: options.explicitSkill ? Math.floor(total * weights.explicitSkill) : 0,
  }
  weighted.instructions = Math.max(minimums.instructions, weighted.instructions)
  weighted.repository = Math.max(minimums.repository, weighted.repository)
  weighted.skillDescriptors = Math.max(minimums.skillDescriptors, weighted.skillDescriptors)
  weighted.explicitSkill = Math.max(minimums.explicitSkill, weighted.explicitSkill)

  let used = weighted.instructions + weighted.repository + weighted.skillDescriptors + weighted.explicitSkill
  if (used > total) {
    for (const key of ['explicitSkill', 'repository', 'instructions', 'skillDescriptors'] as const) {
      while (used > total && weighted[key] > minimums[key]) {
        weighted[key]--
        used--
      }
    }
  }
  if (used < total) weighted.repository += total - used
  return weighted
}

export function fitsBudget(messages: readonly ChatMessage[], budget: ContextBudget): boolean {
  return estimateMessagesTokens(messages) <= budget.usableTokens
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function compactSchemaValue(value: any, targetTokens: number, depth = 0): any {
  if (targetTokens <= 0) return undefined
  if (typeof value === 'string') {
    return truncateToTokenBudget(value, Math.max(8, targetTokens))
  }
  if (Array.isArray(value)) {
    if (estimateTokens(value) <= targetTokens) return value
    const out: any[] = []
    for (const item of value) {
      if (out.length >= 16) break
      const candidate = compactSchemaValue(item, Math.max(8, Math.floor(targetTokens / Math.max(1, Math.min(value.length, 16)))), depth + 1)
      if (candidate !== undefined) out.push(candidate)
      if (estimateTokens(out) >= targetTokens) break
    }
    return out
  }
  if (!value || typeof value !== 'object') return value

  const out: Record<string, any> = { ...value }
  for (const key of ['description', 'title'] as const) {
    if (typeof out[key] === 'string') out[key] = truncateToTokenBudget(out[key], key === 'description' ? 90 : 24)
  }
  for (const key of ['examples'] as const) delete out[key]
  if (Array.isArray(out.enum) && out.enum.length > 16) out.enum = out.enum.slice(0, 16)
  if (Array.isArray(out.oneOf) && out.oneOf.length > 12) out.oneOf = out.oneOf.slice(0, 12)
  if (Array.isArray(out.anyOf) && out.anyOf.length > 12) out.anyOf = out.anyOf.slice(0, 12)
  if (Array.isArray(out.allOf) && out.allOf.length > 12) out.allOf = out.allOf.slice(0, 12)

  if (out.properties && typeof out.properties === 'object' && !Array.isArray(out.properties)) {
    const required = new Set(Array.isArray(out.required) ? out.required.map(String) : [])
    const keys = Object.keys(out.properties)
    const ordered = [...keys.filter(k => required.has(k)), ...keys.filter(k => !required.has(k))]
    const properties: Record<string, any> = {}
    const perProperty = Math.max(12, Math.floor(Math.max(32, targetTokens * 0.7) / Math.max(1, Math.min(ordered.length, 20))))
    for (const key of ordered.slice(0, 20)) {
      const property = compactSchemaValue(out.properties[key], perProperty, depth + 1)
      if (property !== undefined) properties[key] = property
    }
    out.properties = properties
    if (out.required) out.required = out.required.filter((key: string) => Object.hasOwn(properties, key))
  }

  if (depth < 4) {
    for (const key of ['items', 'additionalProperties', 'not', 'if', 'then', 'else', 'contains'] as const) {
      if (out[key] && typeof out[key] === 'object') out[key] = compactSchemaValue(out[key], Math.max(16, Math.floor(targetTokens * 0.3)), depth + 1)
    }
  }

  if (estimateTokens(out) <= targetTokens) return out

  if (out.properties && typeof out.properties === 'object') {
    const required = new Set(Array.isArray(out.required) ? out.required.map(String) : [])
    const keys = Object.keys(out.properties)
    for (let i = keys.length - 1; i >= 0 && estimateTokens(out) > targetTokens; i--) {
      const key = keys[i]!
      if (!required.has(key)) delete out.properties[key]
    }
    if (out.required) out.required = out.required.filter((key: string) => Object.hasOwn(out.properties, key))
  }

  if (estimateTokens(out) <= targetTokens) return out
  if (out.properties) return { type: 'object', properties: out.properties, ...(out.required?.length ? { required: out.required } : {}) }
  return { type: out.type || 'string' }
}

export type BoundToolSchemas = {
  tools: any[]
  originalTokens: number
  estimatedTokens: number
  dropped: string[]
}

const CORE_TOOL_PRIORITY = new Map([
  ['read_file', 100], ['write_file', 100], ['edit_file', 100], ['grep', 98], ['glob', 96], ['bash', 94],
  ['git', 92], ['repo_map', 90], ['search_skills', 88], ['use_skill', 88], ['todo', 86], ['verify_project', 86],
  ['workflow_phase', 84], ['question', 82],
])

export function boundToolSchemas(
  input: readonly any[],
  maxTokens: number,
): BoundToolSchemas {
  const limit = Math.max(128, Math.floor(maxTokens))
  const originalTokens = estimateToolSchemasTokens(input)
  if (originalTokens <= limit) {
    return { tools: input.map(cloneJson), originalTokens, estimatedTokens: originalTokens, dropped: [] }
  }

  // Preserve the existing safety behavior for catastrophically oversized
  // single-tool definitions. A schema that dwarfs the entire context budget
  // should be rejected rather than reduced until it no longer describes the
  // tool faithfully. Smaller overages are bounded below.
  const grossSingleToolLimit = Math.max(4096, limit * 8)
  const grossOversized = input.find(tool => estimateTokens(tool) > grossSingleToolLimit)
  if (grossOversized) {
    return {
      tools: [],
      originalTokens,
      estimatedTokens: 0,
      dropped: input.map(tool => String(tool?.function?.name || 'unknown')),
    }
  }

  const perTool = Math.max(64, Math.floor(limit / Math.max(1, input.length)))
  const candidates = input.map((tool, index) => {
    const fn = tool?.function && typeof tool.function === 'object' ? tool.function : {}
    const name = typeof fn.name === 'string' ? fn.name : `tool-${index}`
    const compact = cloneJson(tool)
    if (compact?.function?.description) compact.function.description = truncateToTokenBudget(String(compact.function.description), 100)
    if (compact?.function?.parameters) compact.function.parameters = compactSchemaValue(compact.function.parameters, perTool)
    return { tool: compact, name, priority: CORE_TOOL_PRIORITY.get(name) || 20 }
  })

  candidates.sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name))
  const selected: Record<string, unknown>[] = []
  const dropped: string[] = []
  let used = 0
  for (const candidate of candidates) {
    const cost = estimateTokens(candidate.tool)
    if (used + cost <= limit || selected.length === 0) {
      if (cost <= limit - used || selected.length === 0) {
        const fitted = cost <= limit - used ? candidate.tool : compactSchemaValue(candidate.tool, Math.max(64, limit), 0)
        const fittedCost = estimateTokens(fitted)
        if (used + fittedCost <= limit) {
          selected.push(fitted)
          used += fittedCost
          continue
        }
      }
    }
    dropped.push(candidate.name)
  }

  selected.sort((a, b) => String((a as any).function?.name || '').localeCompare(String((b as any).function?.name || '')))
  return { tools: selected, originalTokens, estimatedTokens: estimateToolSchemasTokens(selected), dropped }
}
