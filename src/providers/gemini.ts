import type { ChatMessage } from '../session/store.js'
import type { ToolRegistry } from '../tools/registry.js'
import { PROVIDER_ADAPTER_CONTRACT_VERSION, type ProviderAdapter, type ProviderConfig, ProviderTokenCount, StreamEvent } from './types.js'
import { ProviderHttpError, ProviderStreamError, responseHeaders } from './errors.js'
import { discoverGeminiModels } from './model-discovery.js'
import { googleVertexProjectLocation, googleVertexGeminiModelPath } from './google-vertex.js'
import { discoverGoogleVertexPublisherModels } from './google-vertex-platform.js'
import { applySafeCustomHeaders } from './openai-compatible.js'
import {
  effortToThinkingBudget,
  fitThinkingBudget,
  GEMINI_MIN_THINKING_BUDGET,
  validateGeminiCachedContent,
  validateResponseFormat,
} from './cache-policy.js'

const GEMINI_SKIP_THOUGHT_SIGNATURE_VALIDATOR = 'skip_thought_signature_validator'

function geminiSupportsFunctionCallIds(model: string): boolean {
  const normalized = model.replace(/^models\//, '')
  const match = /^gemini(?:-live)?-(\d+)/i.exec(normalized)
  return match !== null && Number(match[1]) >= 3
}

function vertexThoughtSignature(call: ChatMessage['tool_calls'] extends Array<infer T> | undefined ? T : never): string | undefined {
  const providerMetadata = call.providerMetadata
  const vertex = providerMetadata && typeof providerMetadata === 'object'
    ? (providerMetadata as Record<string, unknown>).vertex
    : undefined
  if (!vertex || typeof vertex !== 'object') return undefined
  const signature = (vertex as Record<string, unknown>).thoughtSignature
  return typeof signature === 'string' && signature.trim() ? signature : undefined
}

export class GeminiProvider implements ProviderAdapter {
  readonly id = 'gemini'
  readonly contractVersion = PROVIDER_ADAPTER_CONTRACT_VERSION
  readonly adapterId = 'gemini'
  readonly protocol = 'gemini-native' as const
  readonly model: string
  readonly config: ProviderConfig
  private tokenCountingUnavailable = false

  constructor(private cfg: ProviderConfig) {
    this.model = cfg.model
    this.config = cfg
  }

  listModels(signal: AbortSignal) {
    if (this.cfg.descriptorId === 'google-vertex-gemini') return discoverGoogleVertexPublisherModels(this.cfg, 'google', signal)
    return discoverGeminiModels(this.cfg, signal)
  }

  async countTokens(messages: ChatMessage[], tools: ReturnType<ToolRegistry['schemas']>, signal: AbortSignal): Promise<ProviderTokenCount | undefined> {
    const isVertex = this.cfg.descriptorId === 'google-vertex-gemini'
    if ((!this.cfg.apiKey && !isVertex) || (isVertex && !this.cfg.resolveAuthToken) || this.tokenCountingUnavailable || signal.aborted) return undefined
    const generated = buildGeminiRequest(this.cfg, messages, tools)
    const countBody: Record<string, unknown> = {}
    for (const key of ['contents', 'systemInstruction', 'tools', 'cachedContent']) {
      if (generated[key] !== undefined) countBody[key] = generated[key]
    }
    let url = `${this.cfg.baseUrl.replace(/\/$/, '')}/v1beta/models/${encodeURIComponent(this.cfg.model)}:countTokens`
    let headers: Record<string, string> = { 'content-type': 'application/json', 'x-goog-api-key': this.cfg.apiKey || '' }
    if (isVertex) {
      const { project, location, root } = googleVertexProjectLocation(this.cfg)
      const token = await this.cfg.resolveAuthToken!(signal)
      url = `${root}/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}${googleVertexGeminiModelPath(this.cfg.model, 'countTokens')}`
      headers = { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-goog-user-project': project }
      applySafeCustomHeaders(headers, this.cfg.headers)
    }
    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(countBody),
        signal,
      })
    } catch (error) {
      if (signal.aborted) throw error
      return undefined
    }

    if (!response.ok) {
      const responseBody = await response.text()
      if (response.status === 401 || response.status === 403) throw new ProviderHttpError(response.status, responseBody, responseHeaders(response))
      if ([404, 405, 501].includes(response.status)) this.tokenCountingUnavailable = true
      return undefined
    }

    try {
      const result = await response.json() as { totalTokens?: unknown; total_tokens?: unknown }
      const count = usageNumber(result.totalTokens ?? result.total_tokens)
      return count === undefined ? undefined : { inputTokens: count, source: 'gemini-count-tokens' }
    } catch {
      return undefined
    }
  }

  async *stream(messages:ChatMessage[],tools:ReturnType<ToolRegistry['schemas']>,signal:AbortSignal):AsyncGenerator<StreamEvent>{
    const isVertex = this.cfg.descriptorId === 'google-vertex-gemini'
    if(!this.cfg.apiKey && (!isVertex || !this.cfg.resolveAuthToken))throw new Error('No Gemini API key or Google Vertex ADC identity configured.')
    const body = buildGeminiRequest(this.cfg, messages, tools)
    let url=`${this.cfg.baseUrl.replace(/\/$/,'')}/v1beta/models/${encodeURIComponent(this.cfg.model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(this.cfg.apiKey || '')}`
    let headers: Record<string, string> = {'content-type':'application/json'}
    applySafeCustomHeaders(headers, this.cfg.headers)
    if (isVertex) {
      const { project, location, root } = googleVertexProjectLocation(this.cfg)
      const token = await this.cfg.resolveAuthToken!(signal)
      url = `${root}/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}${googleVertexGeminiModelPath(this.cfg.model, 'streamGenerateContent')}?alt=sse`
      headers = {'content-type':'application/json', authorization:`Bearer ${token}`, 'x-goog-user-project':project}
      applySafeCustomHeaders(headers, this.cfg.headers)
    }
    const res=await fetch(url,{method:'POST',headers,body:JSON.stringify(body),signal});if(!res.ok){const body=await res.text();throw new ProviderHttpError(res.status,body,responseHeaders(res))};if(!res.body)throw new Error('Gemini returned no stream')
    let toolCallSequence=0
    const {sseLines}=await import('./sse.js')
    for await(const payload of sseLines(res.body,signal,{idleTimeoutMs:this.cfg.streamIdleTimeoutMs??90000})){
      if(!payload)continue
      let j:any
      try{j=JSON.parse(payload)}catch{continue}
      if (j.error && typeof j.error === 'object') {
        const failure = j.error as Record<string, unknown>
        const rawCode = failure.status ?? failure.code ?? failure.type ?? 'unknown'
        const numericCode = Number(failure.code)
        const rpcCodes: Record<string, string> = { '4': 'DEADLINE_EXCEEDED', '8': 'RESOURCE_EXHAUSTED', '13': 'INTERNAL', '14': 'UNAVAILABLE' }
        const providerCode = typeof rawCode === 'number' && rpcCodes[String(rawCode)] ? rpcCodes[String(rawCode)] : String(rawCode)
        const status = typeof failure.httpStatus === 'number' ? failure.httpStatus : Number.isInteger(numericCode) && numericCode >= 400 && numericCode <= 599 ? numericCode : undefined
        throw new ProviderStreamError(isVertex ? 'Google Vertex' : 'Gemini', providerCode, String(failure.message || 'provider stream failed'), status)
      }
      const u=j.usageMetadata
      if(u){
        const promptTokens=usageNumber(u.promptTokenCount)||0
        const reportedToolUsePromptTokens=usageNumber(u.toolUsePromptTokenCount)
        const toolUsePromptTokens=reportedToolUsePromptTokens??0
        const candidatesTokens=usageNumber(u.candidatesTokenCount)||0
        const reasoningTokens=usageNumber(u.thoughtsTokenCount)||0
        const modalityTokens=normalizeGeminiModalityUsage(u)
        yield {type:'usage',usage:{inputTokens:promptTokens+toolUsePromptTokens,contextTokens:promptTokens+toolUsePromptTokens,outputTokens:candidatesTokens+reasoningTokens,totalTokens:usageNumber(u.totalTokenCount)??promptTokens+toolUsePromptTokens+candidatesTokens+reasoningTokens,cacheReadTokens:usageNumber(u.cachedContentTokenCount),reasoningTokens,...(reportedToolUsePromptTokens===undefined?{}:{toolUsePromptTokens:reportedToolUsePromptTokens}),...(modalityTokens?{modalityTokens}:{})}}
      }
      for(let partIndex=0;partIndex<(j.candidates?.[0]?.content?.parts||[]).length;partIndex++){
        const part=j.candidates[0].content.parts[partIndex]
        if(part.text&&part.thought)yield {type:'reasoning',delta:part.text,...(isVertex?{blockIndex:partIndex}:{}),...(isVertex&&typeof part.thoughtSignature==='string'?{signature:part.thoughtSignature}:{})}
        else if(part.text)yield {type:'text',delta:part.text}
        if(part.functionCall){
          toolCallSequence++
          const id=typeof part.functionCall.id==='string'&&part.functionCall.id.trim()?part.functionCall.id:`gemini_${toolCallSequence}`
          const providerMetadata=isVertex&&typeof part.thoughtSignature==='string'&&part.thoughtSignature.trim()?{vertex:{thoughtSignature:part.thoughtSignature}}:undefined
          yield {type:'tool_call',call:{id,type:'function',function:{name:part.functionCall.name,arguments:JSON.stringify(part.functionCall.args||{})}},...(providerMetadata?{providerMetadata}:{})}
        }
      }
      if(j.candidates?.[0]?.finishReason){yield {type:'done',finishReason:j.candidates[0].finishReason};return}
    }
  }
}

export function buildGeminiRequest(cfg: ProviderConfig, messages: ChatMessage[], tools: ReturnType<ToolRegistry['schemas']>): Record<string, any> {
  const isVertex = cfg.descriptorId === 'google-vertex-gemini'
  const systemMessages = messages.filter(item => item.role === 'system')
  if (systemMessages.some(item => item.images?.length || item.documents?.length)) throw new Error('Gemini system instructions support text only; move attachments to a user message.')
  const systemContent = systemMessages.map(item => item.content || '').filter(Boolean).join('\n\n')
  const systemMessage = systemContent ? { role: 'system' as const, content: systemContent } : undefined
  const contents: any[] = []
  const legacyToolMedia = /gemini-2[.-]5(?:[.-]|$)/i.test(cfg.model)
  let pendingToolMedia: any[] | undefined
  const flushToolMedia = () => {
    if (!pendingToolMedia?.length) return
    contents.push({ role: 'user', parts: [{ text: 'Attached media from tool result:' }, ...pendingToolMedia] })
    pendingToolMedia = undefined
  }
  const lowerAttachments = (message: ChatMessage): any[] => {
    const parts: any[] = []
    for (const image of message.images || []) parts.push({ inlineData: { mimeType: image.mediaType, data: image.data } })
    for (const document of message.documents || []) {
      if (document.mediaType === 'application/pdf') {
        parts.push({ inlineData: { mimeType: document.mediaType, data: document.data } })
      } else if (['text/plain', 'text/markdown', 'text/csv', 'text/html'].includes(document.mediaType)) {
        parts.push({ text: `\n[Attached document: ${document.filename}]\n${Buffer.from(document.data, 'base64').toString('utf8')}` })
      } else {
        throw new Error(`Gemini generateContent does not support ${document.mediaType} attachments directly. Convert the document to PDF or text before sending.`)
      }
    }
    return parts
  }
  for (const message of messages.filter(item => item.role !== 'system')) {
    if (message.role !== 'tool') flushToolMedia()
    if (message.role === 'assistant') {
      const parts: any[] = []
      const reasoningParts = message.reasoningParts?.length
        ? message.reasoningParts
        : message.reasoning
          ? [{ text: message.reasoning, signature: message.reasoningSignature, redactedData: message.reasoningRedactedData }]
          : []
      for (const part of reasoningParts) {
        if (!part.text) continue
        parts.push({ text: part.text, thought: true, ...(part.signature ? { thoughtSignature: part.signature } : {}) })
      }
      if (message.content) parts.push({ text: message.content })
      parts.push(...lowerAttachments(message))
      const calls = message.tool_calls || []
      const hasSignedCall = calls.some(call => Boolean(vertexThoughtSignature(call)))
      for (let index = 0; index < calls.length; index++) {
        const call = calls[index]
        const functionCall: Record<string, unknown> = { name: call.function.name, args: safeJson(call.function.arguments) }
        if (isVertex && geminiSupportsFunctionCallIds(cfg.model)) functionCall.id = call.id
        const signature = isVertex ? vertexThoughtSignature(call) : undefined
        const replaySignature = signature || (isVertex && !hasSignedCall && index === 0 ? GEMINI_SKIP_THOUGHT_SIGNATURE_VALIDATOR : undefined)
        parts.push({ functionCall, ...(replaySignature ? { thoughtSignature: replaySignature } : {}) })
      }
      contents.push({ role: 'model', parts })
    } else if (message.role === 'tool') {
      const call = messages.find(item => item.role === 'assistant' && item.tool_calls?.some(toolCall => toolCall.id === message.tool_call_id))?.tool_calls?.find(toolCall => toolCall.id === message.tool_call_id)
      const name = call?.function.name || message.name || 'tool'
      const attachments = lowerAttachments(message)
      const textAttachments = attachments.filter(part => typeof part.text === 'string').map(part => part.text)
      const mediaAttachments = attachments.filter(part => part.inlineData || part.fileData)
      const functionResponse: Record<string, unknown> = { name, response: { output: [message.content || '', ...textAttachments].filter(Boolean).join('\n') } }
      if (isVertex && geminiSupportsFunctionCallIds(cfg.model) && message.tool_call_id) functionResponse.id = message.tool_call_id
      if (legacyToolMedia) {
        contents.push({ role: 'user', parts: [{ functionResponse }] })
        if (mediaAttachments.length) (pendingToolMedia ??= []).push(...mediaAttachments)
      } else {
        if (mediaAttachments.length) functionResponse.parts = mediaAttachments
        contents.push({ role: 'user', parts: [{ functionResponse }] })
      }
    } else {
      const parts: any[] = []
      if (message.content) parts.push({ text: message.content })
      parts.push(...lowerAttachments(message))
      contents.push({ role: 'user', parts: parts.length ? parts : [{ text: ' ' }] })
    }
  }

  const generationConfig: Record<string, unknown> = { temperature: cfg.temperature ?? 0.2 }
  const maxOutputTokens = cfg.maxOutputTokens ?? cfg.maxTokens
  if (maxOutputTokens) generationConfig.maxOutputTokens = maxOutputTokens
  if (cfg.thinkingMode === 'disabled') {
    generationConfig.thinkingConfig = { thinkingBudget: 0, includeThoughts: false }
  } else if (cfg.thinkingBudgetTokens !== undefined || cfg.reasoningEffort) {
    const requested = cfg.thinkingBudgetTokens ?? effortToThinkingBudget(cfg.reasoningEffort!)
    const fitted = fitThinkingBudget(requested, maxOutputTokens, GEMINI_MIN_THINKING_BUDGET)
    if (fitted !== undefined) {
      generationConfig.thinkingConfig = { thinkingBudget: fitted, includeThoughts: true }
    }
  }
  if (cfg.responseFormat) {
    const format = validateResponseFormat(cfg.responseFormat)
    if (format.type === 'json_object') {
      generationConfig.responseMimeType = 'application/json'
    } else if (format.type === 'json_schema') {
      generationConfig.responseMimeType = 'application/json'
      generationConfig.responseJsonSchema = format.schema
    }
  }

  const body: Record<string, any> = { contents, generationConfig }
  const system = systemMessage?.content
  if (system) body.systemInstruction = { parts: [{ text: system }] }
  if (cfg.cache?.cachedContent) {
    body.cachedContent = validateGeminiCachedContent(cfg.cache.cachedContent)
  }
  if (cfg.extra && typeof cfg.extra === 'object') Object.assign(body, cfg.extra)
  const declarations = tools.map((tool: any) => ({ name: tool.function.name, description: tool.function.description, parameters: tool.function.parameters }))
  if (declarations.length) body.tools = [{ functionDeclarations: declarations }]
  flushToolMedia()
  return body
}

function usageNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined
}

function safeJson(s:string){try{return JSON.parse(s||'{}')}catch{return {}}}


function normalizeGeminiModalityUsage(usage:any){
  const categories=[
    ['promptTokensDetails','prompt'],
    ['cacheTokensDetails','cached'],
    ['candidatesTokensDetails','candidates'],
    ['toolUsePromptTokensDetails','toolUsePrompt'],
  ] as const
  const result:any={}
  for(const [source,target] of categories){
    const rows=usage?.[source]
    if(!Array.isArray(rows))continue
    const counts:Record<string,number>={}
    for(const row of rows){
      if(!row||typeof row!=='object'||typeof row.modality!=='string')continue
      const count=usageNumber(row.tokenCount)
      if(count===undefined)continue
      const modality=row.modality.trim().toLowerCase().replace(/[^a-z0-9_-]/g,'')
      if(!modality)continue
      counts[modality]=(counts[modality]||0)+count
    }
    if(Object.keys(counts).length)result[target]=counts
  }
  return Object.keys(result).length?result:undefined
}
