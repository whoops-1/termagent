export type ModelPromptFamily = 'claude' | 'gpt' | 'gemini' | 'kimi' | 'meta'

export interface ModelPromptMatch {
  readonly id?: string
  readonly name?: string
  readonly family?: string
}

export interface ModelPromptTuning {
  readonly family: ModelPromptFamily
  readonly appendix: string
}

const FAMILY_GUIDANCE: Record<ModelPromptFamily, string> = {
  claude: [
    'MODEL GUIDANCE (comment hygiene): Match surrounding comment density—where code has no comments, add none unless explaining a non-obvious invariant or contract. User and project instructions take precedence.',
  ].join('\n'),
  gpt: [
    'MODEL GUIDANCE (execution discipline): Execute requested changes directly and concisely. Keep diffs minimal and scoped to the task, batch independent read-only tool calls in parallel, and verify changed behavior with tool output before concluding.',
  ].join('\n'),
  gemini: [
    'MODEL GUIDANCE (evidence grounding): Ground every cited path, symbol, and command result in tool output from this session. Keep edits targeted, verify changes directly before reporting success, and write crisp factual summaries.',
  ].join('\n'),
  kimi: [
    'MODEL GUIDANCE (delegation discipline): Handle known lookups and brief checks directly unless asked to delegate. Once a subagent starts, wait for its result instead of repeating the same work yourself.',
  ].join('\n'),
  meta: [
    'MODEL GUIDANCE (scope restraint): Answer questions and advice requests without editing files. When asked to change code, make the smallest change that satisfies the request and avoid unrequested extra docs, formats, or entry points. Lead with the direct outcome.',
  ].join('\n'),
}

export function isModelPromptTuningEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = String(env.TERMAGENT_MODEL_PROMPT_TUNING ?? '').trim().toLowerCase()
  return raw !== '0' && raw !== 'false' && raw !== 'off' && raw !== 'disabled'
}

/**
 * Resolve concise, original model-family prompt guidance.
 * When catalog `family` metadata is present, it takes sole precedence so
 * unrelated names (e.g. `kimiko`) do not false-match by substring.
 */
export function resolveModelFamilyPrompt(match?: ModelPromptMatch | string): ModelPromptTuning | undefined {
  if (!match) return undefined
  const model = typeof match === 'string' ? { id: match } : match
  const catalogFamily = String(model.family || '').trim().toLowerCase()
  const detected = catalogFamily
    ? detectFromCatalogFamily(catalogFamily)
    : detectFromIdentifier(`${model.id || ''} ${model.name || ''}`.toLowerCase())
  if (!detected) return undefined
  return { family: detected, appendix: FAMILY_GUIDANCE[detected] }
}

function detectFromCatalogFamily(family: string): ModelPromptFamily | undefined {
  if (family.startsWith('claude') || family === 'anthropic') return 'claude'
  if (family.startsWith('kimi') || family.startsWith('moonshot')) return 'kimi'
  if (family.startsWith('gemini') || family.startsWith('gemma')) return 'gemini'
  if (family.startsWith('gpt') || /^o[1-9](?:\b|-)/.test(family) || family === 'openai') return 'gpt'
  if (family.startsWith('llama') || family.startsWith('muse') || family === 'meta') return 'meta'
  return undefined
}

function detectFromIdentifier(text: string): ModelPromptFamily | undefined {
  if (!text.trim()) return undefined
  if (/\bclaude\b/.test(text)) return 'claude'
  if (/\bkimi\b/.test(text)) return 'kimi'
  if (/\bgemini\b/.test(text)) return 'gemini'
  if (/\bgpt(?:[-_.0-9]|\b)|\bo[134](?:-mini|-pro|-preview|\b)/.test(text)) return 'gpt'
  if (/\bmuse(?:[-_. ]|\b)|\bllama[-_. ]?[34]/.test(text)) return 'meta'
  return undefined
}
