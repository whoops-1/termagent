import type { ChatMessage, ToolCall } from '../session/store.js'
import type { ToolRegistry } from '../tools/registry.js'
import { PROVIDER_ADAPTER_CONTRACT_VERSION, type ProviderAdapter, type ProviderConfig, ProviderUsage, StreamEvent } from './types.js'
import { sseLines } from './sse.js'
import { ProviderHttpError, ProviderStreamError, responseHeaders } from './errors.js'
import { discoverOpenAICompatibleModels } from './model-discovery.js'
import { resolveCloudflareApiKey, resolveCloudflareEndpoint } from './registry.js'
import { planCacheBreakpoints, resolveGatewayExplicitCache, validateResponseFormat } from './cache-policy.js'
import { defaultTextVerbosity, isDefaultVerbosityEnabled } from '../agent/prompt-tuning.js'

export type { ProviderAdapter, ProviderAdapter as Provider, StreamEvent }

const RESERVED_CUSTOM_HEADERS = new Set([
  'authorization',
  'api-key',
  'x-api-key',
  'x-goog-api-key',
  'x-goog-user-project',
  'anthropic-version',
  'host',
  'content-length',
  'content-type',
  'transfer-encoding',
  'connection',
  'proxy-authorization',
  'cookie',
])

const ENDPOINT_PLACEHOLDER_RE = /(?:YOUR_[A-Z0-9_]+|\{[^\s{}]+\}|<[^\s<>]+>|%7[bB][^\s%]+%7[dD]|%3[cC][^\s%]+%3[eE])/

export function buildOpenAICompatibleChatUrl(baseUrl: string): string {
  const trimmed = String(baseUrl || '').trim()
  if (!trimmed) throw new Error('Provider baseUrl is required.')
  const placeholder = trimmed.match(ENDPOINT_PLACEHOLDER_RE)
  if (placeholder) {
    throw new Error(`Provider baseUrl contains an unreplaced placeholder (${placeholder[0]}). Replace it with your actual account or resource value.`)
  }
  try {
    const parsed = new URL(trimmed)
    const normalizedPath = parsed.pathname.replace(/\/+$/, '')
    return `${parsed.origin}${normalizedPath}/chat/completions${parsed.search}`
  } catch {
    return `${trimmed.replace(/\/+$/, '')}/chat/completions`
  }
}

export function applySafeCustomHeaders(
  target: Record<string, string>,
  customHeaders?: Record<string, string>,
): void {
  if (!customHeaders || typeof customHeaders !== 'object') return
  for (const [rawName, rawValue] of Object.entries(customHeaders)) {
    const name = rawName.trim()
    if (!name || name.length > 64 || !/^[A-Za-z0-9-]+$/.test(name)) {
      throw new Error(`Invalid custom provider header name: ${JSON.stringify(rawName)}`)
    }
    const lower = name.toLowerCase()
    if (RESERVED_CUSTOM_HEADERS.has(lower)) {
      throw new Error(`Custom provider header "${name}" is reserved and cannot override authentication or transport framing.`)
    }
    if (typeof rawValue !== 'string' || rawValue.length > 2_048 || /[\u0000-\u001f\u007f]/.test(rawValue)) {
      throw new Error(`Invalid value for custom provider header "${name}".`)
    }
    target[name] = rawValue
  }
}

export class OpenAICompatibleProvider implements ProviderAdapter {
  readonly id='openai-compatible'; readonly contractVersion=PROVIDER_ADAPTER_CONTRACT_VERSION; readonly adapterId='openai-compatible'; readonly protocol='openai-chat-completions' as const; readonly model:string; readonly config:ProviderConfig
  constructor(private cfg:ProviderConfig){this.model=cfg.model;this.config=cfg}
  listModels(signal: AbortSignal) { return discoverOpenAICompatibleModels(this.cfg, signal) }
  async *stream(messages:ChatMessage[],tools:ReturnType<ToolRegistry['schemas']>,signal:AbortSignal):AsyncGenerator<StreamEvent>{
    if(!this.cfg.model) throw new Error('No model configured. Set TERMAGENT_MODEL.')
    const headers:Record<string,string>={'content-type':'application/json'}
    applySafeCustomHeaders(headers, this.cfg.headers)
    const resolvedApiKey = this.cfg.apiKey || ((this.cfg.descriptorId === 'cloudflare-workers-ai' || this.cfg.descriptorId === 'cloudflare-ai-gateway') ? resolveCloudflareApiKey() : undefined)
    if (this.cfg.resolveAuthToken) headers.authorization = `Bearer ${await this.cfg.resolveAuthToken(signal)}`
    else if (resolvedApiKey) {
      if (this.cfg.descriptorId === 'azure-openai') headers['api-key'] = resolvedApiKey
      else headers.authorization = `Bearer ${resolvedApiKey}`
    }
    const resolvedBaseUrl = resolveCloudflareEndpoint(this.cfg.descriptorId, this.cfg.baseUrl)
    const url = buildOpenAICompatibleChatUrl(resolvedBaseUrl)
    const body = buildOpenAICompatibleRequest(this.cfg, messages, tools)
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
    if (!signal.aborted) throw new ProviderStreamError('openai-compatible', 'incomplete_stream', `OpenAI-compatible stream ended before [DONE] (finish reason: ${finishReason})`)
  }
}


/** Build an OpenAI Chat Completions request body with Phase 16F structured output, caching, and reasoning lowering. */
export function buildOpenAICompatibleRequest(
  cfg: ProviderConfig,
  messages: ChatMessage[],
  tools: ReturnType<ToolRegistry['schemas']>,
): Record<string, any> {
  const loweredMessages = lowerOpenAICompatibleMessages(messages)
  const loweredTools = tools.map(tool => ({ ...tool, function: { ...tool.function } })) as Array<Record<string, any>>

  const gatewayCap = resolveGatewayExplicitCache(cfg.model)
  const cachePlan = cfg.cache && (gatewayCap || cfg.cache.mode === 'explicit')
    ? planCacheBreakpoints({
        policy: cfg.cache,
        capability: gatewayCap,
        toolCount: loweredTools.length,
        systemCount: loweredMessages.filter(m => m.role === 'system').length,
        messageRoles: loweredMessages.map(m => String(m.role || '')),
      })
    : undefined

  if (cachePlan) {
    const cacheControl = { type: 'ephemeral', ...(cachePlan.hint.ttl ? { ttl: cachePlan.hint.ttl } : {}) }
    if (cachePlan.markLastTool && loweredTools.length > 0) {
      loweredTools[loweredTools.length - 1] = { ...loweredTools[loweredTools.length - 1], cache_control: cacheControl }
    }
    let systemIdx = 0
    for (let i = 0; i < loweredMessages.length; i++) {
      const msg = loweredMessages[i]
      const shouldMarkSystem = msg.role === 'system' && cachePlan.systemIndices.includes(systemIdx++)
      const shouldMarkMessage = msg.role !== 'system' && cachePlan.messageIndices.includes(i)
      if (!shouldMarkSystem && !shouldMarkMessage) continue
      if (typeof msg.content === 'string') {
        msg.content = [{ type: 'text', text: msg.content, cache_control: cacheControl }]
      } else if (Array.isArray(msg.content) && msg.content.length > 0) {
        const lastIdx = msg.content.length - 1
        msg.content = msg.content.map((part: any, idx: number) => idx === lastIdx && part && typeof part === 'object' ? { ...part, cache_control: cacheControl } : part)
      }
    }
  }

  const body: Record<string, any> = {
    model: cfg.model,
    messages: loweredMessages,
    stream: true,
    stream_options: { include_usage: true },
    temperature: cfg.temperature ?? 0.2,
    ...(loweredTools.length ? { tools: loweredTools } : {}),
  }
  if (cfg.thinkingMode !== 'disabled' && cfg.reasoningEffort) {
    body.reasoning_effort = cfg.reasoningEffort
  }
  const resolvedVerbosity = cfg.textVerbosity ?? (
    isDefaultVerbosityEnabled()
      ? defaultTextVerbosity({ model: cfg.model, provider: cfg.provider, baseUrl: cfg.baseUrl })
      : undefined
  )
  if (resolvedVerbosity && body.verbosity === undefined) {
    body.verbosity = resolvedVerbosity
  }
  if (cfg.cache?.promptCacheKey && typeof cfg.cache.promptCacheKey === 'string' && cfg.cache.promptCacheKey.trim()) {
    body.prompt_cache_key = cfg.cache.promptCacheKey.trim().slice(0, 128)
  }
  if (cfg.responseFormat) {
    const format = validateResponseFormat(cfg.responseFormat)
    if (format.type === 'text') {
      body.response_format = { type: 'text' }
    } else if (format.type === 'json_object') {
      body.response_format = { type: 'json_object' }
    } else {
      body.response_format = {
        type: 'json_schema',
        json_schema: {
          name: format.name,
          ...(format.description ? { description: format.description } : {}),
          schema: format.schema,
          strict: format.strict !== false,
        },
      }
    }
  }
  if (cfg.extra && typeof cfg.extra === 'object') Object.assign(body, cfg.extra)
  const maxOutputTokens = cfg.maxOutputTokens ?? cfg.maxTokens
  if (maxOutputTokens) body.max_tokens = maxOutputTokens
  return body
}

/** Lower canonical attachments to the OpenAI Chat Completions content-part contract. */
function lowerOpenAICompatibleMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
  return messages.map(message => {
    const hasMedia = Boolean(message.images?.length || message.documents?.length)
    if (!hasMedia) {
      const wire: Record<string, unknown> = { role: message.role, content: message.content ?? '' }
      if (message.tool_calls?.length) wire.tool_calls = message.tool_calls
      if (message.tool_call_id) wire.tool_call_id = message.tool_call_id
      if ((message as { name?: string }).name) wire.name = (message as { name?: string }).name
      return wire
    }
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
