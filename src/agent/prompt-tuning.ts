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

export function isModelEditPolicyEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = String(env.TERMAGENT_MODEL_EDIT_POLICY ?? '').trim().toLowerCase()
  return raw !== '0' && raw !== 'false' && raw !== 'off' && raw !== 'disabled'
}

/**
 * GPT-5+ and GPT-6+ models (excluding GPT-4 and open-weight `oss` variants) edit
 * more reliably with `apply_patch`; other models prefer `edit_file`/`write_file`.
 */
export function modelUsesPatchEditing(model?: ModelPromptMatch | string): boolean {
  if (!model) return false
  const id = (typeof model === 'string' ? model : `${model.id || ''} ${model.name || ''}`).trim().toLowerCase()
  if (!id.includes('gpt-') || id.includes('oss') || id.includes('gpt-4')) return false
  return /\bgpt-(?:[5-9]|\d{2,})(?:[._\s-]|$)/.test(id)
}

/**
 * Returns edit tool names to hide for the active model while guaranteeing at
 * least one edit mechanism stays visible whenever registered.
 */
export function disallowedModelEditTools(
  model: ModelPromptMatch | string | undefined,
  available: { hasApplyPatch: boolean; hasEditOrWrite: boolean },
  env: Record<string, string | undefined> = process.env,
): string[] {
  if (!model || !isModelEditPolicyEnabled(env)) return []
  if (modelUsesPatchEditing(model)) {
    return available.hasApplyPatch ? ['edit_file', 'write_file'] : []
  }
  const id = (typeof model === 'string' ? model : `${model.id || ''} ${model.name || ''}`).toLowerCase()
  const knownNonPatch = Boolean(resolveModelFamilyPrompt(model)) || id.includes('gpt-4') || id.includes('oss')
  return knownNonPatch && available.hasEditOrWrite ? ['apply_patch'] : []
}

export function isDefaultVerbosityEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = String(env.TERMAGENT_DEFAULT_VERBOSITY ?? '').trim().toLowerCase()
  return raw !== '0' && raw !== 'false' && raw !== 'off' && raw !== 'disabled'
}

/**
 * Returns default `'low'` text verbosity for OpenAI/Azure GPT-5+ and GPT-6+
 * models (excluding `-chat` / `-image` variants) so responses stay concise.
 * Third-party OpenAI-compatible endpoints are left unset unless configured
 * explicitly to avoid HTTP 400 on unknown fields.
 */
export function defaultTextVerbosity(input: {
  model?: string
  provider?: string
  baseUrl?: string
}): 'low' | undefined {
  const rawModel = String(input.model || '').trim().toLowerCase()
  if (!rawModel) return undefined
  const provider = String(input.provider || '').trim().toLowerCase()
  const baseUrl = String(input.baseUrl || '').trim().toLowerCase()
  const isOfficialOpenAI = provider === 'openai' || provider === 'azure' || /^https:\/\/api\.openai\.com(?:\/|$)/.test(baseUrl) || /\.openai\.azure\.com(?:\/|$)/.test(baseUrl)
  const isGatewayOpenAI = (rawModel.startsWith('openai/') || rawModel.startsWith('openai.')) && provider !== 'ollama' && provider !== 'lmstudio'
  if (!isOfficialOpenAI && !isGatewayOpenAI) return undefined

  const modelId = rawModel.startsWith('openai/') ? rawModel.slice('openai/'.length) : rawModel.startsWith('openai.') ? rawModel.slice('openai.'.length) : rawModel
  if (modelId.includes('-chat') || modelId.includes('-image')) return undefined
  if (modelId.includes('gpt-6')) return 'low'
  if (/(?:^|[/.])gpt-5\.[1-6](?:[.:-]|$)/.test(modelId) || /(?:^|[/.])gpt-5(?:-(?:mini|nano)(?:[.:-]|$)|$)/.test(modelId)) {
    return 'low'
  }
  return undefined
}
