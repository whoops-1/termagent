import type { ChatMessage, ToolCall } from '../session/store.js'
import type { ToolRegistry } from '../tools/registry.js'
import { PROVIDER_ADAPTER_CONTRACT_VERSION, type ProviderAdapter, type ProviderConfig, ProviderUsage, StreamEvent } from './types.js'
import { sseLines } from './sse.js'
import { ProviderHttpError, ProviderStreamError, responseHeaders } from './errors.js'
import { discoverOpenAICompatibleModels } from './model-discovery.js'

export type { ProviderAdapter, ProviderAdapter as Provider, StreamEvent }

export class OpenAICompatibleProvider implements ProviderAdapter {
  readonly id='openai-compatible'; readonly contractVersion=PROVIDER_ADAPTER_CONTRACT_VERSION; readonly adapterId='openai-compatible'; readonly protocol='openai-chat-completions' as const; readonly model:string; readonly config:ProviderConfig
  constructor(private cfg:ProviderConfig){this.model=cfg.model;this.config=cfg}
  listModels(signal: AbortSignal) { return discoverOpenAICompatibleModels(this.cfg, signal) }
  async *stream(messages:ChatMessage[],tools:ReturnType<ToolRegistry['schemas']>,signal:AbortSignal):AsyncGenerator<StreamEvent>{
    if(!this.cfg.model) throw new Error('No model configured. Set TERMAGENT_MODEL.')
    const headers:any={'content-type':'application/json'}
    if (this.cfg.resolveAuthToken) headers.authorization = `Bearer ${await this.cfg.resolveAuthToken(signal)}`
    else if (this.cfg.apiKey) {
      if (this.cfg.descriptorId === 'azure-openai') headers['api-key'] = this.cfg.apiKey
      else headers.authorization = `Bearer ${this.cfg.apiKey}`
    }
    const url=this.cfg.baseUrl.replace(/\/$/,'')+'/chat/completions'
    const body:any={model:this.cfg.model,messages:lowerOpenAICompatibleMessages(messages),stream:true,stream_options:{include_usage:true},temperature:this.cfg.temperature??0.2,tools}; if(this.cfg.reasoningEffort) body.reasoning_effort=this.cfg.reasoningEffort; if(this.cfg.extra&&typeof this.cfg.extra==='object') Object.assign(body,this.cfg.extra)
    const maxOutputTokens=this.cfg.maxOutputTokens??this.cfg.maxTokens; if(maxOutputTokens) body.max_tokens=maxOutputTokens
    let res=await fetch(url,{method:'POST',headers,body:JSON.stringify(body),signal})
    // A few OpenAI-compatible gateways reject the optional usage extension.
    // Retry once without it, but never hide any other authentication/request error.
    if(!res.ok && res.status===400){
      const errorBody=await res.clone().text()
      if(/stream_options|include_usage|unknown parameter|unsupported parameter/i.test(errorBody)){
        delete body.stream_options
        res=await fetch(url,{method:'POST',headers,body:JSON.stringify(body),signal})
      }
    }
    if(!res.ok){const errorBody=await res.text();throw new ProviderHttpError(res.status,errorBody,responseHeaders(res))}
    if(!res.body) throw new Error('Provider returned no stream')
    const calls=new Map<number,{id:string;name:string;args:string}>()
    let finishReason='stop'
    for await(const payload of sseLines(res.body,signal,{idleTimeoutMs:this.cfg.streamIdleTimeoutMs??90000})){
      if(!payload)continue; if(payload==='[DONE]'){yield* flush(calls);yield {type:'done',finishReason};return}
      let json:any; try{json=JSON.parse(payload)}catch{continue};
      if (json.error) {
        const failure = typeof json.error === 'object' && json.error !== null ? json.error : { message: json.error }
        throw new ProviderStreamError('OpenAI-compatible', String(failure.code || failure.type || 'unknown'), String(failure.message || 'provider stream failed'), typeof failure.status === 'number' ? failure.status : undefined)
      }
      const choice=json.choices?.[0]
      const normalizedUsage=normalizeOpenAICompatibleUsage(json.usage) ?? normalizeOpenAICompatibleUsage(choice?.usage)
      if(normalizedUsage) yield {type:'usage',usage:normalizedUsage}
      const delta=choice?.delta
      const reasoning = extractReasoning(delta)
      if(reasoning)yield {type:'reasoning',delta:reasoning}
      const content = extractText(delta?.content)
      if(content)yield {type:'text',delta:content}
      for(const tc of delta?.tool_calls||[]){const idx=tc.index??0;const cur=calls.get(idx)||{id:tc.id||`call_${idx}`,name:'',args:''};if(tc.id)cur.id=tc.id;if(tc.function?.name)cur.name=tc.function.name;if(tc.function?.arguments)cur.args+=tc.function.arguments;calls.set(idx,cur)}
      if(choice?.finish_reason){yield* flush(calls);calls.clear();finishReason=choice.finish_reason}
    }
    // OpenAI-compatible gateways may send a final usage-only chunk after the
    // choice finish_reason. The [DONE] frame, not finish_reason, terminates the
    // HTTP stream and commits the normalized terminal event.
    if (!signal.aborted) throw new Error(`OpenAI-compatible stream ended before [DONE] (finish reason: ${finishReason})`)
  }
}

/** Lower canonical attachments to the OpenAI Chat Completions content-part contract. */
function lowerOpenAICompatibleMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
  return messages.map(message => {
    const hasMedia = Boolean(message.images?.length || message.documents?.length)
    if (!hasMedia) return { ...message }
    if (message.role !== 'user') {
      throw new Error(`OpenAI Chat Completions cannot lower attachments on ${message.role} messages. Attach media to a user message instead.`)
    }
    const content: any[] = []
    if (message.content) content.push({ type: 'text', text: message.content })
    for (const image of message.images || []) {
      content.push({ type: 'image_url', image_url: { url: `data:${image.mediaType};base64,${image.data}` } })
    }
    for (const document of message.documents || []) {
      if (document.mediaType === 'application/pdf') {
        content.push({ type: 'file', file: { filename: document.filename || 'document.pdf', file_data: `data:application/pdf;base64,${document.data}` } })
      } else if (['text/plain', 'text/markdown', 'text/csv', 'text/html'].includes(document.mediaType)) {
        content.push({ type: 'text', text: `\n[Attached document: ${document.filename}]\n${Buffer.from(document.data, 'base64').toString('utf8')}` })
      } else {
        throw new Error(`OpenAI Chat Completions does not support ${document.mediaType} attachments directly. Convert the document to PDF or text before sending.`)
      }
    }
    if (!content.length) content.push({ type: 'text', text: ' ' })
    return { role: 'user', content }
  })
}

function* flush(calls:Map<number,{id:string;name:string;args:string}>):Generator<StreamEvent>{for(const c of calls.values())yield {type:'tool_call',call:{id:c.id,type:'function',function:{name:c.name,arguments:c.args}}}}

function extractReasoning(delta:any): string {
  if(!delta)return ''
  const direct = delta.reasoning_content ?? delta.reasoning ?? delta.thinking
  if(typeof direct === 'string') return direct
  if(Array.isArray(delta.content)) {
    return delta.content.filter((x:any)=>x && (x.type==='reasoning' || x.type==='thinking' || x.type==='output_thinking')).map((x:any)=>typeof x.text==='string'?x.text:typeof x.reasoning==='string'?x.reasoning:'').join('')
  }
  return ''
}

function extractText(content:any): string {
  if(typeof content==='string') return content
  if(!Array.isArray(content)) return ''
  return content.filter((x:any)=>!x || x.type==='text' || x.type==='output_text').map((x:any)=>typeof x==='string'?x:(typeof x?.text==='string'?x.text:'' )).join('')
}


/**
 * Normalize usage variants seen on OpenAI Chat-compatible routes. Input/output
 * token totals are inclusive totals on these APIs; cache and reasoning values
 * are detail subsets and must not be added a second time. This follows the
 * field precedence used by established OpenAI Chat adapters while accepting
 * Responses-style detail names some gateways surface on their compatibility
 * endpoint.
 */
export function normalizeOpenAICompatibleUsage(value: unknown): ProviderUsage | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const usage = value as Record<string, any>
  const number = (...values: unknown[]): number | undefined => {
    for (const value of values) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue
      return Math.floor(value)
    }
    return undefined
  }

  const inputTokens = number(usage.prompt_tokens, usage.input_tokens)
  const outputTokens = number(usage.completion_tokens, usage.output_tokens)
  if (inputTokens === undefined && outputTokens === undefined) return undefined

  const cacheReadTokens = number(
    usage.prompt_tokens_details?.cached_tokens,
    usage.input_tokens_details?.cached_tokens,
    usage.prompt_cache_hit_tokens,
    usage.cached_tokens,
    usage.cache_read_input_tokens,
  )
  const cacheWriteTokens = number(
    usage.prompt_tokens_details?.cache_write_tokens,
    usage.input_tokens_details?.cache_write_tokens,
    usage.cache_created_input_tokens,
  )
  const reasoningTokens = number(
    usage.completion_tokens_details?.reasoning_tokens,
    usage.output_tokens_details?.reasoning_tokens,
  )
  const totalTokens = number(usage.total_tokens)

  return {
    inputTokens: inputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    ...(totalTokens === undefined ? {} : { totalTokens }),
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
    ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
  }
}
