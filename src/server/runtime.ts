import process from 'node:process'
import path from 'node:path'
import crypto from 'node:crypto'
import { loadConfig, resolveProviderConfig, type Config, type ProviderProfile } from '../config/config.js'
import { loadInstructions } from '../context/instructions.js'
import { compactMessages } from '../agent/compaction.js'
import { buildRepositoryMap, formatRepositoryMap } from '../context/repository.js'
import { retrieveContext, retrievalSessionEvidenceFromMachineState } from '../context/retrieval.js'
import { repositoryBudgetFor, contextLimitsFor } from '../context/runtime-budget.js'
import { createContextBudget, estimateMessagesTokens } from '../context/budget.js'
import { aggregateProviderUsageEvents } from '../providers/types.js'
import { createProvider } from '../providers/registry.js'
import { createProviderRouteAuthority } from '../providers/authority.js'
import { createProviderCredentialService } from '../providers/credentials.js'
import { createProviderOAuthManager } from '../providers/oauth.js'
import { createProviderCommandAuthManager } from '../providers/command-auth.js'
import { activateProviderCredentialAccount } from '../providers/manager.js'
import { requireProviderTarget } from '../providers/selection.js'
import { SessionStore } from '../session/store.js'
import { PermissionGate } from '../tools/permissions.js'
import { ToolRegistry } from '../tools/registry.js'
import { builtinTools } from '../tools/builtin.js'
import { taskTool } from '../tools/task.js'
import { questionTool } from '../tools/question.js'
import { backgroundTool, taskStatusTool, taskCancelTool, backgroundAgentTool } from '../tools/background.js'
import { TaskManager } from '../tasks/manager.js'
import { loadPlugins } from '../plugins/loader.js'
import { MCPManager } from '../mcp/manager.js'
import { Agent } from '../agent/agent.js'
import { createWorkspaceLspRuntime } from '../lsp/runtime.js'
import { projectionHash } from '../context/state.js'
import { loadSkillCatalog, listSkillDescriptors } from '../skills/catalog.js'
import { loadSkill, renderSkillInvocationContent } from '../skills/invoker.js'
import { loadSkillCommands, RESERVED_SKILL_COMMAND_NAMES } from '../skills/commands.js'
import { skillTools } from '../tools/skills.js'
import { verifyTool } from '../tools/verify.js'
import { agentModeTool } from '../tools/agent-mode.js'
import { sessionTodoTool } from '../tools/session-todo.js'
import { parallelAgentTool } from '../tools/parallel.js'
import { loadCustomAgents, loadCustomCommands } from '../agent/custom.js'
import { GoalController } from '../agent/goal.js'
import { buildOrchestrationCommand, type OrchestrationKind } from '../agent/orchestration.js'
import { WorktreeManager } from '../runtime/worktrees.js'
import { HomeMemoryStore, buildHomeMemoryMaintenancePrompt, collectMaintenanceTranscripts } from '../context/home-memory.js'
import { SIDE_THREAD_MAX_ENTRIES, SIDE_THREAD_NOTICE, type SideThreadEntry } from '../session/side-thread.js'
import { loadInstalledPluginComponents } from '../plugins/components.js'
import { PluginHookManager } from '../plugins/hooks.js'
import { SessionEventBus } from '../session/event-bus.js'
import { CommandLedger } from '../interaction/ledger.js'
import { SessionPromptQueue } from '../session/prompt-queue.js'
import { toLiveEventEnvelope } from '../protocol/session-events.js'
import type { ChatDocumentAttachment, ChatImageAttachment } from '../protocol/api.js'
import type { LiveEventKind } from '../protocol/types.js'
import type { QuestionPrompt, QuestionResponse } from '../tools/types.js'
import type { DaemonOwnerPublicInfo } from './daemon-owner.js'
import {
  NotificationOutbox,
  TelegramCompanion,
  TelegramRuntimeService,
  createNotifyOwnerTool,
  intentFromRuntimeEvent,
  type TelegramIngressMode,
} from '../notifications/index.js'

export type Runtime = Awaited<ReturnType<typeof createRuntime>>

export async function createRuntime(cwd:string, daemonInfo?:()=>DaemonOwnerPublicInfo) {
  let cfg=await loadConfig(cwd)
  const credentials=createProviderCredentialService()
  let reloadProviderConfiguration: (() => Promise<unknown>) | undefined
  const oauth=createProviderOAuthManager({
    credentials,
    getProfile: name => cfg.providers?.[name],
    onDeviceCodeComplete: async (profileName, account, actor) => {
      try {
        await activateProviderCredentialAccount(cwd, profileName, account.id, { actor, recordAudit: false })
        await credentials.recordActivation(account.id, actor)
        if (!reloadProviderConfiguration) throw new Error('Provider runtime is not ready to activate the device-code account')
        await reloadProviderConfiguration()
      } catch (error) {
        await credentials.remove(account.id, actor).catch(() => false)
        throw error
      }
    },
  })
  const commandAuth=createProviderCommandAuthManager({
    credentials,
    getProfile: name => cfg.providers?.[name],
    cwd,
    onComplete: async (profileName, account, actor, descriptorId) => {
      try {
        await activateProviderCredentialAccount(cwd, profileName, account.id, { actor, recordAudit: false, authMethod: 'command', expectedDescriptorId: descriptorId })
        await credentials.recordActivation(account.id, actor)
        if (!reloadProviderConfiguration) throw new Error('Provider runtime is not ready to activate the command-auth account')
        await reloadProviderConfiguration()
      } catch (error) {
        await credentials.remove(account.id, actor).catch(() => false)
        throw error
      }
    },
  })
  const events=new SessionEventBus()
  const store=new SessionStore(undefined,events)
  const tasks=new TaskManager()
  tasks.setSessionStore(store)
  await tasks.recover()
  if(daemonInfo){
    const activeTaskSessions=new Set((await tasks.list())
      .filter(task=>task.status==='running'&&task.pid&&typeof task.cwd==='string'&&path.resolve(task.cwd)===path.resolve(cwd))
      .flatMap(task=>[task.childSessionId,task.sessionId].filter((id):id is string=>Boolean(id))))
    await store.recoverOrphanedRuntimeState(cwd,daemonInfo().id,activeTaskSessions)
  }
  const ledger=new CommandLedger(store)
  const queue=new SessionPromptQueue(store)
  const gate=new PermissionGate(cfg.approvals, process.stdin, process.stdout, cfg.permissionRules || [], store)
  gate.setRequester(async request => {
    const resolved=await store.waitForInteractionResolution(request.sessionId,request.requestId,request.signal)
    if(resolved.kind!=='permission')throw new Error(`Interaction ${request.requestId} is not a permission request`)
    if(resolved.status!=='resolved'||!resolved.resolution)return 'deny'
    return resolved.resolution.decision
  })
  const registry=new ToolRegistry(gate)
  const notificationOutbox=new NotificationOutbox()
  const telegramIngressEnv=(process.env.TERMAGENT_TELEGRAM_INGRESS_MODE||'polling').trim().toLowerCase()
  const telegramIngressMode:TelegramIngressMode=telegramIngressEnv==='webhook'||telegramIngressEnv==='none'?telegramIngressEnv:'polling'
  const envTelegramToken=(process.env.TERMAGENT_TELEGRAM_BOT_TOKEN||process.env.TELEGRAM_BOT_TOKEN||'').trim()||undefined
  const telegramCompanion=new TelegramCompanion({
    botToken:envTelegramToken,
    tokenSource:envTelegramToken?'env':undefined,
    webhookSecret:process.env.TERMAGENT_TELEGRAM_WEBHOOK_SECRET||process.env.TELEGRAM_WEBHOOK_SECRET,
    ingressMode:telegramIngressMode,
  })
  const telegramService=new TelegramRuntimeService({
    outbox:notificationOutbox,
    telegram:telegramCompanion,
    projectId:path.basename(path.resolve(cwd)),
  })
  registry.add(createNotifyOwnerTool({
    outbox:notificationOutbox,
    policy:{
      isOwnerPaired:()=>telegramCompanion.isOwnerPaired(),
      projectId:path.basename(path.resolve(cwd)),
    },
    onEnqueued:async(_id,signal)=>{ await telegramService.flushNow(5,signal) },
  }))
  void telegramCompanion.getStatus().then(st=>{ if(st.tokenConfigured && st.hasPendingChallenge && !st.paired && st.ingressMode==='polling') telegramService.ensurePairingPoller() }).catch(()=>undefined)
  builtinTools({timeout:cfg.shellTimeoutMs,maxOutput:cfg.maxOutputBytes,toolOutputMaxLines:cfg.toolOutputMaxLines,toolOutputMaxBytes:cfg.toolOutputMaxBytes,toolOutputRetentionDays:cfg.toolOutputRetentionDays}).forEach(t=>registry.add(t)); registry.add(questionTool(store))
  // Provider descriptors must be registered before the second config hydration:
  // OAuth profiles resolve their credential through the descriptor's token endpoint.
  await loadPlugins(cwd,registry,cfg.plugins||[],{trustedProviderPlugins:cfg.trustedProviderPlugins||[]})
  cfg=await loadConfig(cwd)
  let providerCfg:any=resolveProviderConfig(cfg)
  let provider:any=createProvider(providerCfg)
  registry.add(backgroundTool(tasks)); registry.add(taskStatusTool(tasks)); registry.add(taskCancelTool(tasks));
  registry.add(verifyTool(cfg.shellTimeoutMs,cfg.maxOutputBytes,tasks))
  let agentMode='build'; let selectedCustom:any=undefined
  registry.add(agentModeTool(()=>agentMode,(m)=>{agentMode=m})); registry.add(sessionTodoTool(store))
  // Keep one routing authority even when only a single provider is configured.
  // Daemon requests and the standalone REPL use this same authority factory.
  // It validates every configured target at startup rather than silently
  // ignoring an invalid role, fallback, or smart-routing profile.
  const routeAuthority=createProviderRouteAuthority(cfg,provider)
  // Keep the router as the stable runtime provider handle even in the simple
  // single-provider case. Provider profile changes update this router in place.
  provider=routeAuthority
  registry.add(backgroundAgentTool(tasks,routeAuthority,routeAuthority.config,registry)); registry.add(parallelAgentTool(tasks,routeAuthority,routeAuthority.config||providerCfg,registry))
  registry.add(taskTool(routeAuthority,store,registry,tasks,routeAuthority.config))
  const pluginComponents=await loadInstalledPluginComponents()
  pluginComponents.errors.forEach(e=>console.error(`[plugin:${e.plugin}:${e.component}] ${e.error}`))
  const hookManager=new PluginHookManager(pluginComponents.hooks,gate)
  // Validate trusted LSP configuration before launching MCP child processes.
  const lspRuntime=await createWorkspaceLspRuntime(cwd)
  const mcp=new MCPManager({servers:{...cfg.mcp,...pluginComponents.mcpServers},cwd,registry,credentials}); await mcp.startAll()
  const skillContextLimits=contextLimitsFor(provider,cfg,'subagent')
  skillTools(async (sessionID,event)=>{ await store.append(sessionID,{type:`skill.${event.action}` as any,ts:Date.now(),data:event}) }, { maxBodyTokens: Math.min(48_000,Math.max(2_048,Math.floor(skillContextLimits.contextWindow*0.14))) }).forEach(t=>registry.add(t))
  const instructions=await loadInstructions(cwd)
  const skillCatalog=await loadSkillCatalog(cwd); const skills=skillCatalog.list()
  const customAgents=[...(await loadCustomAgents(cwd)),...pluginComponents.agents]
  const baseCommands=[...(await loadCustomCommands(cwd)),...pluginComponents.commands]
  const skillCommands=await loadSkillCommands(cwd,[...RESERVED_SKILL_COMMAND_NAMES,...baseCommands.map(command=>command.name)])
  const customCommands=[...baseCommands,...skillCommands,...mcp.promptCommands([...baseCommands,...skillCommands].map(command=>command.name))]
  mcp.onPromptCatalogChanged(()=>{
    const fixed=customCommands.filter((command:any)=>command.source!=='mcp')
    const next=[...fixed,...mcp.promptCommands(fixed.map((command:any)=>command.name))]
    customCommands.splice(0,customCommands.length,...next)
  })
  const activeControllers=new Map<string,AbortController>()
  const activeRunCompletions=new Map<string,Promise<void>>()
  const queueWorkers=new Map<string,Promise<void>>()
  let shuttingDown=false
  let kickQueue:(sessionId:string)=>Promise<void> = async()=>{}
  const goalController=new GoalController(store)
  const worktrees=new WorktreeManager()
  const homeMemory=new HomeMemoryStore()
  const sideThreads=new Map<string, SideThreadEntry[]>()
  let repositoryMap=await buildRepositoryMap(cwd)
  const runtime:any = {
    cwd,cfg,store,events,registry,tasks,mcp,lsp:lspRuntime.trust,instructions,skills,customAgents,customCommands,ledger,queue,credentials,oauth,commandAuth,notificationOutbox,telegramCompanion,telegramService,goalController,worktrees,homeMemory,getDaemonInfo:()=>daemonInfo?.(),getProvider:()=>provider,getProviderCfg:()=>providerCfg,
    async getGoal(sessionId:string){ return await goalController.get(sessionId) },
    async pauseGoal(sessionId:string,reason?:string){ return await goalController.pause(sessionId,reason) },
    async clearGoal(sessionId:string){ await goalController.clear(sessionId); return { goal: null } },
    getSideThread(sessionId:string){ return [...(sideThreads.get(sessionId)||[])] },
    clearSideThread(sessionId:string){ sideThreads.delete(sessionId) },
    async askSideThread(sessionId:string,question:string,opts:{signal?:AbortSignal}={}){
      const trimmed=String(question||'').trim()
      if(!trimmed) throw new Error('Usage: /btw <question> | clear')
      const loaded=await store.load(sessionId)
      const history=sideThreads.get(sessionId)||[]
      const selectedProvider=routeAuthority.createExecution({role:'explore',userText:trimmed,turnNumber:loaded.messages.length+1,hasNonTextContent:false,hasImageContent:false,hasDocumentContent:false})
      const sideBudget=repositoryBudgetFor(selectedProvider,cfg,'default',repositoryMap.files.length,trimmed,loaded.messages.length+1)
      const repoHint=formatRepositoryMap(repositoryMap,sideBudget.mapPaths,Math.min(2_000,sideBudget.mapTokens))
      const retrieved=await retrieveContext(repositoryMap,trimmed,{maxFiles:Math.min(6,sideBudget.retrievalFiles),maxBytes:Math.min(16_000,sideBudget.retrievalBytes),maxTokens:Math.min(4_000,sideBudget.retrievalTokens),maxFileBytes:Math.min(8_000,sideBudget.retrievalFileBytes)})
      const sideMessages:any[]=[
        ...loaded.messages.slice(-24).map(m=>({...m})),
        {role:'system',content:`${SIDE_THREAD_NOTICE}\n\nRepository hints:\n${repoHint}\n\n${retrieved}`},
        ...history.flatMap(entry=>[{role:'user',content:entry.question},{role:'assistant',content:entry.answer}]),
        {role:'user',content:trimmed},
      ]
      const controller=new AbortController()
      const forward=()=>{ if(!controller.signal.aborted) controller.abort(opts.signal?.reason) }
      if(opts.signal){ if(opts.signal.aborted) forward(); else opts.signal.addEventListener('abort',forward,{once:true}) }
      let answer=''
      try {
        for await(const event of selectedProvider.stream(sideMessages,[],controller.signal)){
          if(event.type==='text') answer+=event.delta
        }
      } finally {
        opts.signal?.removeEventListener('abort',forward)
      }
      const entry:SideThreadEntry={id:`btw_${crypto.randomBytes(6).toString('hex')}`,question:trimmed,answer:answer.trim()||'(no response)',ts:Date.now()}
      const next=[...history,entry].slice(-SIDE_THREAD_MAX_ENTRIES)
      sideThreads.set(sessionId,next)
      return {entry,entries:next}
    },
    async reloadProviderConfiguration(){
      // Build and validate the replacement completely before publishing it. Any
      // invalid routing target or unavailable credential leaves the live router
      // untouched; already-running ProviderExecution objects remain pinned.
      const nextCfg=await loadConfig(cwd)
      const nextProviderCfg=resolveProviderConfig(nextCfg)
      const nextBaseProvider=createProvider(nextProviderCfg)
      const nextAuthority=createProviderRouteAuthority(nextCfg,nextBaseProvider)
      Object.assign(cfg,nextCfg)
      routeAuthority.replaceConfiguration(nextAuthority)
      providerCfg=nextProviderCfg
      provider=routeAuthority
      return {provider:provider.id,model:provider.model}
    },
    getMode:()=>agentMode,setMode:(m:string)=>{agentMode=m;selectedCustom=undefined},getCustom:()=>selectedCustom,
    setCustom:(a:any)=>{selectedCustom=a},getRepository:()=>repositoryMap,
    async refresh(){ repositoryMap=await buildRepositoryMap(cwd); return repositoryMap },
    async runPrompt(sessionId:string,messages:any[],prompt:string,opts:{mode?:string;customAgent?:any;autonomous?:boolean;orchestration?:OrchestrationKind;goal?:{action:'start'|'resume';maxRounds?:number};skill?:string;images?:ChatImageAttachment[];documents?:ChatDocumentAttachment[];signal?:AbortSignal;onText?:(s:string)=>void;onReasoning?:(s:string)=>void;onTool?:(n:string,a:any,callId?:string)=>void;onToolResult?:(n:string,o:string,m?:any)=>void;onQuestion?:(questions:any[],signal?:AbortSignal)=>Promise<string[][]|import('../tools/types.js').QuestionResponse>;onStatus?:(s:string)=>void;allowedTools?:string[]}={}){
      // Register ownership before any asynchronous context retrieval. Shutdown
      // must be able to abort every accepted run, not only runs that have
      // reached Agent.run() already.
      if(activeControllers.has(sessionId)) throw new Error('Session is busy: another prompt is already running')
      const controller=new AbortController()
      const forwardAbort=()=>{if(!controller.signal.aborted)controller.abort(opts.signal?.reason)}
      if(opts.signal){
        if(opts.signal.aborted)forwardAbort()
        else opts.signal.addEventListener('abort',forwardAbort,{once:true})
      }
      let finishRun!:()=>void
      const runCompletion=new Promise<void>(resolve=>{finishRun=resolve})
      activeRunCompletions.set(sessionId,runCompletion)
      activeControllers.set(sessionId,controller)
      let finalState:'completed'|'failed'|'interrupted'='completed'
      let emitIdle:(()=>void)|undefined
      const streamId=`run_${crypto.randomBytes(8).toString('hex')}`
      let liveEventNo=0
      const emitLive=(kind:LiveEventKind,payload:Record<string,unknown>)=>events.publishLive(toLiveEventEnvelope(sessionId,`${streamId}_${++liveEventNo}`,kind,{streamId,...payload}))
      const onText=(delta:string)=>{emitLive('session.text.delta',{delta});opts.onText?.(delta)}
      const onReasoning=(delta:string)=>{emitLive('session.reasoning.delta',{delta});opts.onReasoning?.(delta)}
      const describeToolActivity=(name:string)=>{
        const tool=name.toLowerCase()
        if(['task','background_agent','parallel_agents'].includes(tool)) return 'Delegating to subagents'
        if(['read_file','list_files','grep','glob','repo_map','search_files','find_files','web_search'].includes(tool)) return 'Exploring workspace'
        if(['write_file','edit_file','apply_patch','delete_file'].includes(tool)) return 'Editing files'
        if(tool==='bash'||tool==='shell') return 'Running terminal command'
        if(tool.includes('test')||tool==='verify') return 'Running verification'
        return `Using ${name}`
      }
      const onTool=(name:string,args:unknown,callId?:string)=>{
        emitLive('runtime.activity.changed',{state:'tool',phase:'started',name,activityLabel:describeToolActivity(name),callId,args})
        opts.onTool?.(name,args,callId)
      }
      const onToolResult=(name:string,output:string,metadata?:unknown)=>{
        const toolLifecycle=metadata&&typeof metadata==='object'?(metadata as Record<string,any>).toolLifecycle:undefined
        const callId=toolLifecycle&&typeof toolLifecycle.callId==='string'?toolLifecycle.callId:undefined
        emitLive('session.tool.output.delta',{name,output,metadata,complete:true,...(callId?{callId}:{})})
        opts.onToolResult?.(name,output,metadata)
      }
      const onStatus=(message:string)=>{
        emitLive('runtime.activity.changed',{state:'working',message,activityLabel:message})
        opts.onStatus?.(message)
      }
      emitIdle=()=>emitLive('runtime.status.changed',{state:'idle',phase:finalState,endedAt:Date.now()})
      emitLive('runtime.status.changed',{state:'working',phase:'started',startedAt:Date.now()})
      emitLive('runtime.activity.changed',{state:'preparing',phase:'context',message:'Preparing workspace context',activityLabel:'Preparing workspace context'})
      opts.onStatus?.('Preparing workspace context')
      try {
        const expandedOrchestration = opts.orchestration ? buildOrchestrationCommand(opts.orchestration, prompt) : undefined
        const effectivePrompt = expandedOrchestration ? expandedOrchestration.prompt : prompt
        const effectiveAutonomous = opts.goal ? false : (expandedOrchestration ? expandedOrchestration.autonomous : opts.autonomous)
        const explicitSkillInvocation = opts.skill
          ? await loadSkill(cwd, opts.skill, { requireUserInvocable: true })
          : undefined
        const explicitSkill = explicitSkillInvocation
          ? { id: explicitSkillInvocation.descriptor.id, content: await renderSkillInvocationContent(explicitSkillInvocation, effectivePrompt), sha256: explicitSkillInvocation.sha256 }
          : undefined
        if (explicitSkillInvocation) {
          await store.append(sessionId, { type: 'skill.load', ts: Date.now(), data: { action: 'load', id: explicitSkillInvocation.descriptor.id, source: 'slash', sha256: explicitSkillInvocation.sha256 } } as any)
        }
        const mode = opts.goal
          ? 'build'
          : expandedOrchestration
            ? expandedOrchestration.mode
            : (effectiveAutonomous && !opts.customAgent ? 'build' : (opts.mode||agentMode))
        const custom=opts.customAgent
        const explicitProvider=custom?.model ? requireProviderTarget(cfg,custom.model,`custom agent ${String(custom.name||'').trim()||'(unnamed)'}`) : undefined
        const enforcedAutonomous=Boolean(effectiveAutonomous)&&Boolean(registry.get('todo'))&&Boolean(registry.get('verify_project'))
        const role=enforcedAutonomous?'planning':mode==='plan'?'planning':mode==='build'?'building':mode
        const selectedProvider=routeAuthority.createExecution({role,userText:effectivePrompt,turnNumber:messages.length+1,hasNonTextContent:Boolean(opts.images?.length||opts.documents?.length),hasImageContent:Boolean(opts.images?.length),hasDocumentContent:Boolean(opts.documents?.length),explicitProvider})
        const repoBudget=repositoryBudgetFor(selectedProvider,cfg,role,repositoryMap.files.length,effectivePrompt,messages.length+1)
        const repositoryOverview=formatRepositoryMap(repositoryMap,repoBudget.mapPaths,repoBudget.mapTokens)
        const retrievalCheckpoint=await store.latestContextCheckpoint(sessionId)
        const retrievalSessionEvidence=retrievalSessionEvidenceFromMachineState(retrievalCheckpoint?.machineState)
        const retrieved=await retrieveContext(repositoryMap,effectivePrompt,{maxFiles:repoBudget.retrievalFiles,maxBytes:repoBudget.retrievalBytes,maxTokens:repoBudget.retrievalTokens,maxFileBytes:repoBudget.retrievalFileBytes,lspEvidence:lspRuntime.documents?.retrievalEvidence(),sessionEvidence:retrievalSessionEvidence})
        if(controller.signal.aborted) throw controller.signal.reason || new Error('Prompt interrupted')
        if(effectiveAutonomous || opts.goal){
          try {
            await store.checkpoint(sessionId,messages,{label:opts.goal?'goal-start':'auto-start',agent:mode,provider:selectedProvider.id,model:selectedProvider.model})
          } catch(cpError) {
            onStatus(`${opts.goal?'goal-start':'auto-start'} checkpoint skipped: ${cpError instanceof Error?cpError.message:String(cpError)}`)
          }
        }
        const agent=new Agent(selectedProvider,registry,store,cfg.maxToolRounds,cfg.maxContextTokens||0,cfg.retryMax||4,onStatus,skills,{threshold:cfg.compactionThreshold,reserveTokens:cfg.contextReserveTokens,recentTokens:cfg.contextRecentTokens},hookManager,{maxLines:cfg.toolOutputMaxLines,maxBytes:cfg.toolOutputMaxBytes,retentionDays:cfg.toolOutputRetentionDays},cfg.postEditVerification,tasks)
        let result: string
        if(opts.goal){
          const goalResult = await goalController.run({
            sessionId,
            action: opts.goal.action,
            objective: opts.goal.action === 'start' ? prompt : undefined,
            maxRounds: opts.goal.maxRounds,
            messages,
            signal: controller.signal,
            provider: selectedProvider,
            runTurn: async (turnPrompt) => {
              return await agent.run({sessionId,messages,cwd,instructions,repositoryContext:`${repositoryOverview}\n\n${retrieved}`,skillsContext:'(automatic skill discovery is performed by the agent)',prompt:turnPrompt,lspDocuments:lspRuntime.documents,onText,onReasoning,onTool,onToolResult,onQuestion:opts.onQuestion,images:opts.images,documents:opts.documents,autonomous:false,mode:'build',customAgent:opts.customAgent,explicitSkill,signal:controller.signal,allowedTools:opts.allowedTools ?? explicitSkillInvocation?.descriptor.allowedTools} as any)
            },
            listBackgroundTasks: async (sid) => {
              const active = await tasks.childTasks(sid, undefined, { includePreviousTurns: true, limit: 20 })
              return active
                .filter(task => task.status === 'queued' || task.status === 'running')
                .map(task => `${task.id} (${task.kind}: ${task.status})`)
            },
            compactMessages: async () => {
              const compacted = await runtime.compactSession(sessionId)
              if (compacted.removed && Array.isArray(compacted.messages)) {
                messages.splice(0, messages.length, ...compacted.messages)
                return true
              }
              return false
            },
            onStatus,
            onText,
          })
          result = goalResult.text
        } else {
          result = await agent.run({sessionId,messages,cwd,instructions,repositoryContext:`${repositoryOverview}\n\n${retrieved}`,skillsContext:'(automatic skill discovery is performed by the agent)',prompt:effectivePrompt,lspDocuments:lspRuntime.documents,onText,onReasoning,onTool,onToolResult,onQuestion:opts.onQuestion,images:opts.images,documents:opts.documents,autonomous:effectiveAutonomous,mode,customAgent:opts.customAgent,explicitSkill,signal:controller.signal,allowedTools:opts.allowedTools ?? explicitSkillInvocation?.descriptor.allowedTools} as any)
        }
        void (async()=>{
          if(!(await telegramCompanion.isOwnerPaired())) return
          const prefs=await notificationOutbox.getPreferences()
          if(prefs.categories['run.completed']!==true) return
          const intent=intentFromRuntimeEvent({type:'run.completed',projectId:path.basename(path.resolve(cwd)),sessionId,runId:streamId,title:'Agent run completed',summary:typeof result==='string'&&result.trim()?result.slice(0,260):'The requested task finished.'})
          if(intent){ await notificationOutbox.enqueue(intent); telegramService.scheduleDispatchSoon() }
        })().catch(()=>undefined)
        return result
      } catch(error) {
        finalState=controller.signal.aborted?'interrupted':'failed'
        if(!controller.signal.aborted){
          const errText=error instanceof Error?error.message:String(error)
          void (async()=>{
            if(!(await telegramCompanion.isOwnerPaired())) return
            const intent=intentFromRuntimeEvent({type:'run.failed',projectId:path.basename(path.resolve(cwd)),sessionId,runId:streamId,title:'Agent run failed',error:errText})
            if(intent){ await notificationOutbox.enqueue(intent); telegramService.scheduleDispatchSoon() }
          })().catch(()=>undefined)
        }
        throw error
      } finally {
        if(opts.signal)opts.signal.removeEventListener('abort',forwardAbort)
        activeControllers.delete(sessionId)
        activeRunCompletions.delete(sessionId)
        try { emitIdle?.() } finally {
          finishRun()
          if(!shuttingDown) queueMicrotask(()=>{ void kickQueue(sessionId) })
        }
      }
    },
    async contextSnapshot(sessionId:string){
      const x=await store.load(sessionId)
      const contextCheckpoint=await store.latestContextCheckpoint(sessionId)
      const projectedMessages=Array.isArray(contextCheckpoint?.messages) ? contextCheckpoint.messages : x.messages
      const limits=contextLimitsFor(provider,cfg,agentMode==='plan'?'planning':agentMode==='build'?'building':'default')
      const tokens=estimateMessagesTokens(projectedMessages)
      const limit=limits.contextWindow
      const budget=createContextBudget({maxContextTokens:limit,maxOutputTokens:limits.maxOutputTokens,reserveTokens:cfg.contextReserveTokens,recentTokens:cfg.contextRecentTokens})
      return {sessionId,tokens,limit,contextSource:limits.contextSource,provider:limits.provider,model:limits.model,maxOutputTokens:limits.maxOutputTokens,usableTokens:budget.usableTokens,remaining:Math.max(0,budget.usableTokens-tokens),utilization:limit?tokens/limit:0,messageCount:projectedMessages.length,toolMessages:projectedMessages.filter((m:any)=>m.role==='tool').length,usage:aggregateProviderUsageEvents(x.events),updated:x.meta?.updated,checkpoint:contextCheckpoint?{id:contextCheckpoint.id,epoch:contextCheckpoint.epoch,stage:contextCheckpoint.stage,summaryRevision:contextCheckpoint.summaryRevision}:undefined}
    },
    async compactSession(sessionId:string){
      const x=await store.load(sessionId)
      const limits=contextLimitsFor(provider,cfg)
      const budget=limits.contextWindow
      const compacted=compactMessages(x.messages,budget,{maxOutputTokens:limits.maxOutputTokens,threshold:1,reserveTokens:cfg.contextReserveTokens||0,recentTokens:cfg.contextRecentTokens||0})
      if(compacted.removed){
        const prior=await store.latestContextCheckpoint(sessionId)
        const loaded=await store.load(sessionId)
        const activeTurn=[...loaded.events].reverse().find((e:any)=>e.type==='turn'&&e.data?.status==='committed')?.data
        const epoch=Number(prior?.epoch||0)+1
        const summaryRevision=Number(prior?.summaryRevision||0)+1
        const machine={...(prior?.machineState||{}),version:1,sessionId,turnId:activeTurn?.id,epoch,checkpointId:crypto.randomBytes(8).toString('hex'),sourceEventCount:loaded.events.length,projectionHash:projectionHash(compacted.messages),summaryRevision,createdAt:Date.now()}
        await store.append(sessionId,{type:'compaction',ts:Date.now(),data:{removed:compacted.removed,tokens:compacted.budget.usableTokens,summary:compacted.summary,budget:compacted.budget,manual:true,api:true,stage:'full-compaction',epoch,summaryRevision}})
        await store.saveContextCheckpoint(sessionId,{version:1,id:machine.checkpointId,sessionId,turnId:activeTurn?.id,epoch,sourceEventCount:loaded.events.length,projectionHash:machine.projectionHash,summaryRevision,summary:compacted.summary,messages:compacted.messages.filter((m:any)=>m.role!=='system'),machineState:machine,stage:'full-compaction',createdAt:Date.now()})
      }
      return {messages:compacted.messages,removed:compacted.removed,budget:compacted.budget,summary:compacted.summary}
    },
    interrupt(sessionId:string){ const controller=activeControllers.get(sessionId); if(!controller) return false; controller.abort(); return true },
    isRunning(sessionId:string){ return activeControllers.has(sessionId) },
    kickQueue(sessionId:string){ return kickQueue(sessionId) },
    async recoverQueuedPrompts(){
      if(!daemonInfo) return
      const sessions=await store.list()
      const workspace=path.resolve(cwd)
      for(const session of sessions){
        if(!session.cwd || path.resolve(session.cwd)!==workspace) continue
        await queue.recoverStaleExecuting(session.id)
        const pending=await queue.list(session.id,true)
        if(pending.some(item=>item.status==='queued')) void kickQueue(session.id)
      }
    },
    async close(){
      shuttingDown=true
      telegramService.close()
      await commandAuth.close()
      for(const controller of activeControllers.values())controller.abort()
      await Promise.all([...activeRunCompletions.values()])
      await Promise.all([...queueWorkers.values()])
      try {
        await lspRuntime.shutdown()
      } finally {
        await mcp.close()
      }
    }
  }

  kickQueue=(sessionId:string):Promise<void>=>{
    // Queue execution belongs to the exclusive daemon owner. Standalone local
    // REPL runtimes retain their existing in-process queue drain.
    if(!daemonInfo || shuttingDown) return Promise.resolve()
    const current=queueWorkers.get(sessionId)
    if(current) return current
    let worker:Promise<void>
    worker=(async()=>{
      while(!shuttingDown){
        // A direct prompt request may already own the session. Wait rather than
        // failing or stealing the queued item; runPrompt remains the final
        // synchronous owner check for the narrow admission race.
        if(activeControllers.has(sessionId)){
          await new Promise(resolve=>setTimeout(resolve,75))
          continue
        }
        const next=await queue.claimNext(sessionId)
        if(!next) break
        try{
          const loaded=await store.load(sessionId)
          const validOrchestrations = new Set(['swarm', 'teamwork', 'review', 'init'])
          await runtime.runPrompt(sessionId,loaded.messages,next.content,{
            mode:typeof next.metadata?.mode==='string'?next.metadata.mode:agentMode,
            autonomous:Boolean(next.metadata?.autonomous),
            orchestration:typeof next.metadata?.orchestration==='string'&&validOrchestrations.has(next.metadata.orchestration)?next.metadata.orchestration as OrchestrationKind:undefined,
            customAgent:typeof next.metadata?.agent==='string'?customAgents.find((item:any)=>item.name===next.metadata!.agent):undefined,
            skill:typeof next.metadata?.skill==='string'?next.metadata.skill:undefined,
            onQuestion:async(questions:QuestionPrompt[],signal?:AbortSignal):Promise<QuestionResponse>=>{
              const pending=await store.pendingInteractions(sessionId)
              // The durable interaction projection intentionally omits UI-only
              // fields such as header/custom. Match the stable question content,
              // not the richer in-memory prompt object.
              const normalized=questions.map((question,index)=>({
                id:String(question.id||`q_${index+1}`),
                question:String(question.question||''),
                ...(Array.isArray(question.options)?{options:question.options.map(option=>({label:String(option.label||''),...(option.description===undefined?{}:{description:String(option.description)})})).filter(option=>option.label)}:{}),
                ...(question.multiple!==undefined||question.multi!==undefined?{multi:Boolean(question.multiple??question.multi)}:{}),
              }))
              const request=[...pending].reverse().find((item:any)=>item.kind==='question'&&JSON.stringify(item.questions)===JSON.stringify(normalized))
              if(!request) throw new Error('Question request was not persisted before waiting for its answer')
              const resolved=await store.waitForInteractionResolution(sessionId,request.requestId,signal)
              if(resolved.kind!=='question') throw new Error(`Interaction ${request.requestId} changed kind unexpectedly`)
              return {
                requestId:request.requestId,
                status:resolved.status==='replied'?'replied':resolved.status==='rejected'?'rejected':'cancelled',
                answers:resolved.resolution?.answers||[],
              }
            },
          })
          await queue.complete(sessionId,next.id)
        }catch(error){
          const message=error instanceof Error?error.message:String(error)
          if(shuttingDown || /^Session is busy:/.test(message)){
            await queue.requeue(sessionId,next.id).catch(()=>undefined)
            if(!shuttingDown) await new Promise(resolve=>setTimeout(resolve,75))
            continue
          }
          await queue.fail(sessionId,next.id,error).catch(queueError=>console.error('queue item failure persistence:',queueError))
        }
      }
    })().catch(error=>{
      console.error(`daemon queue worker failed for ${sessionId}:`,error)
    }).finally(async()=>{
      if(queueWorkers.get(sessionId)===worker) queueWorkers.delete(sessionId)
      if(!shuttingDown){
        try{
          const pending=await queue.list(sessionId,true)
          if(pending.some(item=>item.status==='queued')) void kickQueue(sessionId)
        }catch(error){ console.error(`daemon queue recovery failed for ${sessionId}:`,error) }
      }
    })
    queueWorkers.set(sessionId,worker)
    return worker
  }
  reloadProviderConfiguration = () => runtime.reloadProviderConfiguration()
  return runtime
}
