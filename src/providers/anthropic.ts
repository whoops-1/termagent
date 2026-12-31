import type { ChatMessage } from '../session/store.js'
import type { ToolRegistry } from '../tools/registry.js'
import { PROVIDER_ADAPTER_CONTRACT_VERSION, type ProviderAdapter, type ProviderConfig, ProviderTokenCount, ProviderUsage, StreamEvent } from './types.js'
import { sseLines } from './sse.js'
import { ProviderHttpError, ProviderStreamError, responseHeaders } from './errors.js'
import { discoverAnthropicModels } from './model-discovery.js'
import { googleVertexProjectLocation, googleVertexAnthropicModelPath } from './google-vertex.js'
import { discoverGoogleVertexPublisherModels } from './google-vertex-platform.js'
import { applySafeCustomHeaders } from './openai-compatible.js'
import {
  ANTHROPIC_MIN_THINKING_BUDGET,
  effortToThinkingBudget,
  fitThinkingBudget,
  planCacheBreakpoints,
  validateResponseFormat,
} from './cache-policy.js'

export class AnthropicProvider implements ProviderAdapter {
  readonly id = 'anthropic'
  readonly contractVersion = PROVIDER_ADAPTER_CONTRACT_VERSION
  readonly adapterId = 'anthropic'
  readonly protocol = 'anthropic-messages' as const
  readonly model: string
  readonly config: ProviderConfig
  private tokenCountingUnavailable = false

  constructor(private cfg: ProviderConfig) {
    this.model = cfg.model
    this.config = cfg
  }

  listModels(signal: AbortSignal) {
    if (this.cfg.descriptorId === 'google-vertex-anthropic') return discoverGoogleVertexPublisherModels(this.cfg, 'anthropic', signal)
    return discoverAnthropicModels(this.cfg, signal)
  }

  async countTokens(messages: ChatMessage[], tools: ReturnType<ToolRegistry['schemas']>, signal: AbortSignal): Promise<ProviderTokenCount | undefined> {
    const isVertex = this.cfg.descriptorId === 'google-vertex-anthropic'
    if ((!this.cfg.apiKey && !isVertex) || (isVertex && !this.cfg.resolveAuthToken) || this.tokenCountingUnavailable || signal.aborted) return undefined
    const generated = buildAnthropicRequest(this.cfg, messages, tools)
    const countFields = ['model', 'messages', 'system', 'tools', 'thinking', 'tool_choice', 'output_config', 'cache_control', 'speed']
    const body = Object.fromEntries(countFields.filter(key => generated[key] !== undefined).map(key => [key, generated[key]]))
    let url = this.cfg.baseUrl.replace(/\/$/, '') + '/messages/count_tokens'
    let headers: Record<string, string> = { 'content-type': 'application/json', 'x-api-key': this.cfg.apiKey || '', 'anthropic-version': '2023-06-01' }
    applySafeCustomHeaders(headers, this.cfg.headers)
    if (isVertex) {
      const { project, location, root } = googleVertexProjectLocation(this.cfg)
      const token = await this.cfg.resolveAuthToken!(signal)
      delete (body as Record<string, unknown>).model
      ;(body as Record<string, unknown>).anthropic_version = 'vertex-2023-10-16'
      url = `${root}/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}${googleVertexAnthropicModelPath('count-tokens', 'rawPredict')}`
      headers = { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'anthropic-version': '2023-06-01', 'x-goog-user-project': project }
      applySafeCustomHeaders(headers, this.cfg.headers)
    }

    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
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
      const result = await response.json() as { input_tokens?: unknown }
      if (typeof result.input_tokens !== 'number' || !Number.isFinite(result.input_tokens) || result.input_tokens < 0) return undefined
      return { inputTokens: Math.floor(result.input_tokens), source: 'anthropic-count-tokens' }
    } catch {
      return undefined
    }
  }

  async *stream(messages:ChatMessage[],tools:ReturnType<ToolRegistry['schemas']>,signal:AbortSignal):AsyncGenerator<StreamEvent>{
    const isVertex = this.cfg.descriptorId === 'google-vertex-anthropic'
    if (!this.cfg.apiKey && (!isVertex || !this.cfg.resolveAuthToken)) throw new Error('No Anthropic API key or Google Vertex ADC identity configured.')
    const baseBody = buildAnthropicRequest(this.cfg, messages, tools)
    const explicitMaxTokens = this.cfg.maxOutputTokens || this.cfg.maxTokens
    const defaultMaxTokens = typeof baseBody.thinking?.budget_tokens === 'number'
      ? Math.max(4096, baseBody.thinking.budget_tokens + 1024)
      : 4096
    const body:any = {
      ...baseBody,
      max_tokens: explicitMaxTokens || defaultMaxTokens,
      stream: true,
    }
    let url = this.cfg.baseUrl.replace(/\/$/,'')+'/messages'
    let headers: Record<string, string> = {'content-type':'application/json','x-api-key':this.cfg.apiKey || '', 'anthropic-version':'2023-06-01'}
    applySafeCustomHeaders(headers, this.cfg.headers)
    if (isVertex) {
      const { project, location, root } = googleVertexProjectLocation(this.cfg)
      const token = await this.cfg.resolveAuthToken!(signal)
      delete body.model
      body.anthropic_version = 'vertex-2023-10-16'
      url = `${root}/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(location)}${googleVertexAnthropicModelPath(this.cfg.model, 'streamRawPredict')}`
      headers = { 'content-type':'application/json', authorization:`Bearer ${token}`, 'anthropic-version':'2023-06-01', 'x-goog-user-project':project }
      applySafeCustomHeaders(headers, this.cfg.headers)
    }
    const res=await fetch(url,{method:'POST',headers,body:JSON.stringify(body),signal})
    if(!res.ok){const body=await res.text();throw new ProviderHttpError(res.status,body,responseHeaders(res))}; if(!res.body)throw new Error('Anthropic returned no stream')
    const calls=new Map<number,{id:string;name:string;args:string}>()
    const reasoningSignatures=new Map<number,string>()
    let usageRaw:Record<string,unknown>|undefined
    for await(const payload of sseLines(res.body,signal,{idleTimeoutMs:this.cfg.streamIdleTimeoutMs??90000})){if(!payload)continue;let e:any;try{e=JSON.parse(payload)}catch{continue}
      if (e.type === 'error') {
        const failure = isRecord(e.error) ? e.error : {}
        throw new ProviderStreamError('Anthropic', String(failure.type || 'unknown'), String(failure.message || e.message || 'provider stream failed'), typeof failure.status === 'number' ? failure.status : undefined)
      }
      if(e.type==='message_start' && isRecord(e.message?.usage)) usageRaw=mergeAnthropicUsageRaw(usageRaw,e.message.usage)
      if(e.type==='content_block_start'){
        const index=Number.isInteger(e.index)?e.index:0
        const contentBlock=isRecord(e.content_block)?e.content_block:{}
        if(contentBlock.type==='tool_use')calls.set(index,{id:String(contentBlock.id||`tool_${index}`),name:String(contentBlock.name||''),args:''})
        if(contentBlock.type==='thinking'){
          if(typeof contentBlock.signature==='string'&&contentBlock.signature)reasoningSignatures.set(index,contentBlock.signature)
          if(typeof contentBlock.thinking==='string'&&contentBlock.thinking)yield {type:'reasoning',delta:contentBlock.thinking,blockIndex:index,...(reasoningSignatures.has(index)?{signature:reasoningSignatures.get(index)}:{})}
        }
        if(contentBlock.type==='redacted_thinking'&&typeof contentBlock.data==='string')yield {type:'reasoning',delta:'',blockIndex:index,redactedData:contentBlock.data}
      }
      else if(e.type==='content_block_delta'){
        const index=Number.isInteger(e.index)?e.index:0
        if(e.delta?.type==='text_delta'&&e.delta.text)yield {type:'text',delta:e.delta.text}
        if(e.delta?.type==='thinking_delta'&&e.delta.thinking)yield {type:'reasoning',delta:e.delta.thinking,blockIndex:index,...(reasoningSignatures.has(index)?{signature:reasoningSignatures.get(index)}:{})}
        if(e.delta?.type==='signature_delta'&&typeof e.delta.signature==='string'&&e.delta.signature){const nextSig=(reasoningSignatures.get(index)||'')+e.delta.signature;reasoningSignatures.set(index,nextSig);yield {type:'reasoning',delta:'',blockIndex:index,signature:nextSig}}
        if(e.delta?.type==='input_json_delta'&&calls.has(index)){calls.get(index)!.args+=e.delta.partial_json||''}
      }
      else if(e.type==='message_delta'){
        if(isRecord(e.usage)) usageRaw=mergeAnthropicUsageRaw(usageRaw,e.usage)
        if(e.delta?.stop_reason){
          for(const c of calls.values())yield {type:'tool_call',call:{id:c.id,type:'function',function:{name:c.name,arguments:c.args}}}
          calls.clear()
          const usage=normalizeAnthropicUsage(usageRaw)
          if(usage) yield {type:'usage',usage}
          yield {type:'done',finishReason:e.delta.stop_reason}
          return
        }
      }
    }
  }
}

export function buildAnthropicRequest(cfg: ProviderConfig, messages: ChatMessage[], tools: ReturnType<ToolRegistry['schemas']>): Record<string, any> {
  const systemMessages = messages.filter(message => message.role === 'system')
  if (systemMessages.some(message => message.images?.length || message.documents?.length)) throw new Error('Anthropic Messages system prompts support text only; move attachments to a user message.')
  const system = systemMessages.map(message => message.content || '').filter(Boolean).join('\n\n')
  const lowerImage = (image: NonNullable<ChatMessage['images']>[number]) => ({
    type: 'image',
    source: { type: 'base64', media_type: image.mediaType, data: image.data },
  })
  const lowerDocument = (document: NonNullable<ChatMessage['documents']>[number]): Record<string, unknown> => {
    if (document.mediaType === 'application/pdf') return {
      type: 'document',
      source: { type: 'base64', media_type: document.mediaType, data: document.data },
      ...(document.filename ? { title: document.filename } : {}),
    }
    if (['text/plain', 'text/markdown', 'text/csv', 'text/html'].includes(document.mediaType)) {
      const text = Buffer.from(document.data, 'base64').toString('utf8')
      return { type: 'text', text: `
[Attached document: ${document.filename}]
${text}` }
    }
    throw new Error(`Anthropic Messages does not support ${document.mediaType} attachments directly. Convert the document to PDF or text before sending.`)
  }
  const lowerMedia = (message: ChatMessage): any[] => [
    ...(message.images || []).map(lowerImage),
    ...(message.documents || []).map(lowerDocument),
  ]
  const input = messages.filter(message => message.role !== 'system').map(message => {
    if (message.role === 'user') {
      const content: any[] = []
      if (message.content) content.push({ type: 'text', text: message.content })
      content.push(...lowerMedia(message))
      return { role: 'user', content: content.length ? content : '' }
    }
    if (message.role === 'assistant') {
      if (message.images?.length || message.documents?.length) throw new Error('Anthropic Messages assistant history does not support media attachments; attach media to a user or tool-result message.')
      const content: any[] = []
      const reasoningParts = message.reasoningParts?.length
        ? message.reasoningParts
        : message.reasoning
          ? [{ text: message.reasoning, signature: message.reasoningSignature, redactedData: message.reasoningRedactedData }]
          : []
      // Anthropic requires signed thinking blocks for models that emit signatures.
      // Unsigned historical reasoning is omitted rather than replayed as invalid protocol state.
      for (const part of reasoningParts) {
        if (part.redactedData) content.push({ type: 'redacted_thinking', data: part.redactedData })
        else if (part.signature && part.text) content.push({ type: 'thinking', thinking: part.text, signature: part.signature })
      }
      if (message.content) content.push({ type: 'text', text: message.content })
      for (const call of message.tool_calls || []) content.push({ type: 'tool_use', id: call.id, name: call.function.name, input: safeJson(call.function.arguments) })
      return { role: 'assistant', content: content.length ? content : '' }
    }
    const content: any[] = []
    if (message.content) content.push({ type: 'text', text: message.content })
    content.push(...lowerMedia(message))
    return { role: 'user', content: [{ type: 'tool_result', tool_use_id: message.tool_call_id || '', content: content.length ? content : '' }] }
  })
  const anthropicTools: Array<Record<string, any>> = tools.map((tool: any) => ({
    name: tool.function.name,
    description: tool.function.description,
    input_schema: tool.function.parameters,
  }))
  const cachePlan = planCacheBreakpoints({
    policy: cfg.cache,
    toolCount: anthropicTools.length,
    systemCount: system ? 1 : 0,
    messageRoles: input.map(item => String(item.role || '')),
  })
  const cacheControl = cachePlan
    ? { type: 'ephemeral', ...(cachePlan.hint.ttl ? { ttl: cachePlan.hint.ttl } : {}) }
    : undefined

  if (cachePlan?.markLastTool && anthropicTools.length > 0 && cacheControl) {
    anthropicTools[anthropicTools.length - 1] = {
      ...anthropicTools[anthropicTools.length - 1],
      cache_control: cacheControl,
    }
  }
  if (cachePlan && cacheControl) {
    for (const msgIdx of cachePlan.messageIndices) {
      const target = input[msgIdx]
      if (!target) continue
      if (typeof target.content === 'string') {
        target.content = [{ type: 'text', text: target.content, cache_control: cacheControl }]
      } else if (Array.isArray(target.content) && target.content.length > 0) {
        const lastIdx = target.content.length - 1
        const lastPart = target.content[lastIdx]
        if (lastPart && typeof lastPart === 'object') {
          target.content[lastIdx] = { ...lastPart, cache_control: cacheControl }
        }
      }
    }
  }

  const body: Record<string, any> = { model: cfg.model, messages: input }
  if (system) {
    body.system = cachePlan && cachePlan.systemIndices.length > 0 && cacheControl
      ? [{ type: 'text', text: system, cache_control: cacheControl }]
      : system
  }
  if (anthropicTools.length) body.tools = anthropicTools

  const explicitMaxTokens = cfg.maxOutputTokens || cfg.maxTokens
  if (cfg.thinkingMode === 'adaptive') {
    body.thinking = { type: 'adaptive' }
    if (cfg.reasoningEffort) {
      body.output_config = { ...(isRecord(body.output_config) ? body.output_config : {}), effort: cfg.reasoningEffort }
    }
  } else if (cfg.thinkingMode !== 'disabled' && (cfg.thinkingBudgetTokens !== undefined || cfg.reasoningEffort)) {
    const requested = cfg.thinkingBudgetTokens ?? effortToThinkingBudget(cfg.reasoningEffort!)
    const fitted = explicitMaxTokens
      ? fitThinkingBudget(requested, explicitMaxTokens, ANTHROPIC_MIN_THINKING_BUDGET)
      : Math.max(ANTHROPIC_MIN_THINKING_BUDGET, Math.floor(requested))
    if (fitted !== undefined) {
      body.thinking = { type: 'enabled', budget_tokens: fitted }
    }
  }

  if (cfg.responseFormat) {
    const format = validateResponseFormat(cfg.responseFormat)
    if (format.type === 'json_schema') {
      body.output_config = {
        ...(isRecord(body.output_config) ? body.output_config : {}),
        format: { type: 'json_schema', schema: format.schema },
      }
    }
  }

  if (cfg.extra && typeof cfg.extra === 'object') Object.assign(body, cfg.extra)
  return body
}

function safeJson(s:string){try{return JSON.parse(s||'{}')}catch{return {}}}


/**
 * Anthropic repeats request usage in message_start and message_delta. The final
 * delta is authoritative, but some gateways omit unchanged fields; deep-merging
 * snapshots preserves those values without adding the same request twice.
 */
function mergeAnthropicUsageRaw(previous:Record<string,unknown>|undefined,next:Record<string,unknown>):Record<string,unknown>{
  if(!previous)return {...next}
  const merged:Record<string,unknown>={...previous}
  for(const [key,value] of Object.entries(next)){
    if(isRecord(value)&&isRecord(merged[key])) merged[key]={...(merged[key] as Record<string,unknown>),...value}
    else if(value!==undefined) merged[key]=value
  }
  return merged
}

function normalizeAnthropicUsage(raw:Record<string,unknown>|undefined):ProviderUsage|undefined{
  if(!raw)return undefined
  const number=(value:unknown):number|undefined=>typeof value==='number'&&Number.isFinite(value)&&value>=0?Math.floor(value):undefined
  const records=Array.isArray(raw.iterations)&&raw.iterations.length
    ? raw.iterations.filter(isRecord)
    : [raw]
  if(!records.length)return undefined
  const counters=['input_tokens','cache_read_input_tokens','cache_creation_input_tokens','output_tokens']
  const hasCounters=records.some(item=>counters.some(key=>number(item[key])!==undefined)||number(isRecord(item.output_tokens_details)?item.output_tokens_details.thinking_tokens:undefined)!==undefined)
  if(!hasCounters)return undefined
  const sum=(key:string,detail?:string):number|undefined=>{
    const values=records.map(item=>detail&&isRecord(item[detail])?number((item[detail] as Record<string,unknown>)[key]):number(item[key])).filter((n):n is number=>n!==undefined)
    return values.length?values.reduce((total,value)=>total+value,0):undefined
  }
  const nonCachedInputTokens=sum('input_tokens')??0
  const cacheReadTokens=sum('cache_read_input_tokens')
  const cacheWriteTokens=sum('cache_creation_input_tokens')
  const outputTokens=sum('output_tokens')??0
  const reasoningTokens=sum('thinking_tokens','output_tokens_details')
  const last=records[records.length-1]
  const contextInput=number(last.input_tokens)
  const contextRead=number(last.cache_read_input_tokens)
  const contextWrite=number(last.cache_creation_input_tokens)
  const hasContextCounters=contextInput!==undefined||contextRead!==undefined||contextWrite!==undefined
  const inclusiveInput=nonCachedInputTokens+(cacheReadTokens??0)+(cacheWriteTokens??0)
  const providerTotal=number(raw.total_tokens)
  return {
    inputTokens:nonCachedInputTokens,
    outputTokens,
    totalTokens:providerTotal??inclusiveInput+outputTokens,
    ...(hasContextCounters?{contextTokens:(contextInput??0)+(contextRead??0)+(contextWrite??0)}:{}),
    ...(cacheReadTokens===undefined?{}:{cacheReadTokens}),
    ...(cacheWriteTokens===undefined?{}:{cacheWriteTokens}),
    ...(reasoningTokens===undefined?{}:{reasoningTokens}),
    cacheTokensExcludedFromInput:true,
  }
}

function isRecord(value:unknown):value is Record<string,unknown>{return Boolean(value)&&typeof value==='object'&&!Array.isArray(value)}
