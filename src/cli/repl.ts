import process from 'node:process'
import path from 'node:path'
import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import readline from 'node:readline/promises'
import { loadConfig, resolveProviderConfig, saveUIPreferences } from '../config/config.js'
import { loadInstructions } from '../context/instructions.js'
import { migrateLegacyState } from '../migration.js'
import { buildRepositoryMap, formatRepositoryMap, invalidateRepositoryCache } from '../context/repository.js'
import { retrieveContext, retrievalSessionEvidenceFromMachineState } from '../context/retrieval.js'
import { compactMessages } from '../agent/compaction.js'
import { accountContext, createContextBudget, deriveRepositoryContextBudget, estimateMessagesTokens } from '../context/budget.js'
import { contextLimitsFor, repositoryBudgetFor } from '../context/runtime-budget.js'
import { projectionHash } from '../context/state.js'
import { createProvider, getProviderDescriptor, listProviderAdapters, listProviderDescriptorCatalog, validateProviderEndpoint } from '../providers/registry.js'
import { describeCredentialSource, type ProviderRouter } from '../providers/router.js'
import { resolveModelCapabilities } from '../providers/model-metadata.js'
import { ProjectKnowledgeStore } from '../context/knowledge.js'
import { classifyProviderError } from '../providers/errors.js'
import { getPublicProviderCatalog } from '../providers/public-catalog.js'
import { aggregateProviderUsageEvents, latestProviderUsageFromEvents, type ProviderUsageReport } from '../providers/types.js'
import { createProviderRouteAuthority } from '../providers/authority.js'
import { listAwsCliProfiles } from '../providers/aws-bedrock-identity.js'
import { requireProviderTarget, resolveProviderTargetConfig } from '../providers/selection.js'
import { activateProviderCredentialAccount, getProviderConfigPath, listProviderProfiles, removeProviderProfile, saveProviderProfile, setActiveProviderProfile, useEnvironmentProvider, type ProviderProfileDraft } from '../providers/manager.js'
import { createProviderCredentialService, type ProviderCredentialActor } from '../providers/credentials.js'
import { createProviderOAuthManager } from '../providers/oauth.js'
import { createProviderCommandAuthManager } from '../providers/command-auth.js'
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
import { renderGitDiff } from '../diff/render.js'
import { searchHistory, formatHistory, userPromptHistory } from './history.js'
import { editExternally, exportConversation, markdownConversation } from './external-editor.js'
import { PromptQueueStore } from './prompt-queue.js'
import { SessionPromptQueue, type QueuedPrompt } from '../session/prompt-queue.js'
import { formatTaskDetail, formatTaskList } from '../tasks/format.js'
import { Agent } from '../agent/agent.js'
import { createWorkspaceLspRuntime } from '../lsp/runtime.js'
import { loadSkill, renderSkillInvocationContent } from '../skills/invoker.js'
import { parseSkillArguments } from '../skills/arguments.js'
import { skillTools } from '../tools/skills.js'
import { loadSkillCommands, RESERVED_SKILL_COMMAND_NAMES } from '../skills/commands.js'
import { doctor } from '../doctor.js'
import { verifyTool } from '../tools/verify.js'
import { agentModeTool } from '../tools/agent-mode.js'
import { activeTodoItems, todoTool } from '../tools/todo.js'
import { parallelAgentTool } from '../tools/parallel.js'
import { GoalController, describeGoal, parseGoalCommand } from '../agent/goal.js'
import { buildOrchestrationCommand } from '../agent/orchestration.js'
import { WorktreeManager } from '../runtime/worktrees.js'
import { HomeMemoryStore, buildHomeMemoryMaintenancePrompt, collectMaintenanceTranscripts } from '../context/home-memory.js'
import { SIDE_THREAD_MAX_ENTRIES, SIDE_THREAD_NOTICE, type SideThreadEntry } from '../session/side-thread.js'
import { banner, error, toolEnd, toolStart } from './renderer.js'
import { loadCustomAgents, loadCustomCommands } from '../agent/custom.js'
import { loadInstalledPluginComponents } from '../plugins/components.js'
import { installPlugin, listPluginStates, removePlugin, setPluginEnabled } from '../plugins/plugin-install.js'
import { getMarketplace, loadKnownMarketplaces, refreshMarketplace, removeMarketplace, reconcileMarketplaces, getMarketplaceAutoUpdate, setMarketplaceAutoUpdate } from '../plugins/marketplace.js'
import { listSkillDescriptors, getSkillDetails } from '../skills/catalog.js'
import { addSkillRegistry, getSkillRegistry, installSkillFromRegistry, listInstalledRegistrySkills, listRegistrySkills, listSkillRegistries, refreshSkillRegistry, removeSkillRegistry, uninstallRegistrySkill } from '../skills/registry.js'
import type { PluginManagerMode } from './tui/plugin-manager.js'
import { createExtensionsHubCallbacks } from './tui/extensions-hub.js'
import { PluginHookManager } from '../plugins/hooks.js'
import { reconcilePluginStateOnStartup } from '../plugins/reconcile.js'
import { autoUpdatePluginsInBackground } from '../plugins/updates.js'
import { interpolateCommandTemplate } from '../agent/interpolation.js'
import { PromptEditor, defaultCompletionItems, defaultCompletions, type CompletionItem, type EditorShortcut } from './input.js'
import { connectProviderProfile, listProviderConnectProfiles, providerConnectMethodLabel, resolveProviderConnectMethod, type ProviderConnectMethod } from './provider-connect.js'
import { parseProviderAddCommand } from './provider-add-parser.js'
import { mergeModelCatalogue, resolveCatalogProviderId } from './provider-model-picker.js'
import type { ProviderProfileCatalog, ProviderProfileWrite } from '../protocol/api.js'
import { TerminalUI, type LspStatusSnapshot } from './ui.js'
import { listThemes, loadThemeCatalog, THEMES } from '../design-system/theme.js'
import { renderEffectPickerRows } from '../design-system/effects.js'
import { renderBannerStyleRows } from '../design-system/banner.js'
import { acquireDaemonOwner, readDaemonOwner, type DaemonOwnerPublicInfo } from '../server/daemon-owner.js'
import { startDaemonClient } from './daemon-client.js'
import {
  NotificationOutbox,
  TelegramCompanion,
  TelegramRuntimeService,
  createNotifyOwnerTool,
  type TelegramIngressMode,
} from '../notifications/index.js'

async function waitForExistingServerOwner(cwd:string):Promise<DaemonOwnerPublicInfo|undefined>{
 let owner=await readDaemonOwner(cwd)
 if(owner?.mode!=='server') return undefined
 for(let attempt=0;attempt<150;attempt++){
   if(owner.state==='ready'&&owner.endpoint) return owner
   await new Promise(resolve=>setTimeout(resolve,100))
   owner=await readDaemonOwner(cwd)
   if(owner?.mode!=='server') return undefined
 }
 throw new Error('A TermAgent server owns this workspace but did not become ready within 15 seconds.')
}

export async function start(cwd=process.cwd(),resume?:string){
 const existingServer=await waitForExistingServerOwner(cwd)
 if(existingServer) return await startDaemonClient(cwd,resume,existingServer)
 let daemonOwner
 let lspRuntime: Awaited<ReturnType<typeof createWorkspaceLspRuntime>> | undefined
 try{
   daemonOwner=await acquireDaemonOwner(cwd,{mode:'terminal'})
 }catch(error){
   const concurrentServer=await waitForExistingServerOwner(cwd)
   if(concurrentServer) return await startDaemonClient(cwd,resume,concurrentServer)
   throw error
 }
 try {
 try { await migrateLegacyState(cwd) } catch (migrationError) { console.warn(`startup migration: ${(migrationError as Error).message}`) }
 let cfg=await loadConfig(cwd); const themeCatalog=await loadThemeCatalog(cwd); const store=new SessionStore(); const tasks=new TaskManager(); tasks.setSessionStore(store); await tasks.recover(); const activeTaskSessions=new Set((await tasks.list()).filter(task=>task.status==='running'&&task.pid&&typeof task.cwd==='string'&&path.resolve(task.cwd)===path.resolve(cwd)).flatMap(task=>[task.childSessionId,task.sessionId].filter((id):id is string=>Boolean(id)))); await store.recoverOrphanedRuntimeState(cwd,daemonOwner.id,activeTaskSessions); let session:any; let messages:any[]=[]; let initialTodo:any[]=[]; let initialUsage:ProviderUsageReport|undefined
 if(resume){const loaded=await store.load(resume);session=loaded.meta;messages=loaded.messages;initialUsage=latestProviderUsageFromEvents(loaded.events);const latest=[...loaded.events].reverse().find((e:any)=>e.type==='todo');if(Array.isArray(latest?.data?.items))initialTodo=activeTodoItems(latest.data.items)}else session=await store.create(cwd,cfg.model)
 const gate=new PermissionGate(cfg.approvals, process.stdin, process.stdout, cfg.permissionRules || []); const registry=new ToolRegistry(gate)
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
 // A trusted provider plugin may define the OAuth descriptor needed while
 // hydrating existing credential references, so load it before resolving the route.
 await loadPlugins(cwd,registry,cfg.plugins||[],{trustedProviderPlugins:cfg.trustedProviderPlugins||[]})
 cfg=await loadConfig(cwd)
 lspRuntime=await createWorkspaceLspRuntime(cwd)
 let providerCfg:any=resolveProviderConfig(cfg); let provider:any=createProvider(providerCfg)
 let uiRef:TerminalUI|null=null
 registry.add(backgroundTool(tasks)); registry.add(taskStatusTool(tasks)); registry.add(taskCancelTool(tasks)); registry.add(verifyTool(cfg.shellTimeoutMs,cfg.maxOutputBytes,tasks))
 let agentMode='build'; let selectedCustom:any=undefined; const todoState:any[]=[...initialTodo]
 const clearCompletedTodoState=()=>{if(todoState.length && !todoState.some((item:any)=>item.status!=='done')){todoState.splice(0,todoState.length);uiRef?.setTodos(todoState)}}
 registry.add(agentModeTool(()=>agentMode,(m)=>{agentMode=m})); registry.add(todoTool(todoState,async items=>store.appendTodo(session.id,items),items=>uiRef?.setTodos(items)))
 const buildProvider=()=>createProviderRouteAuthority(
   cfg,
   createProvider(providerCfg),
   (from,to,reason)=>uiRef?.system(`provider route: ${from} → ${to} (${reason.slice(0,160)})`,'warn'),
 )
 provider=buildProvider()
 const applyProviderTarget=(target:string)=>{
   const next=resolveProviderTargetConfig(cfg,target)
   if(!next) throw new Error(`Unknown configured model/provider: ${target}`)
   providerCfg=next as any
   provider=buildProvider()
   registry.add(backgroundAgentTool(tasks,provider,provider.config,registry))
   registry.add(parallelAgentTool(tasks,provider,provider.config||providerCfg,registry))
   registry.add(taskTool(provider,store,registry,tasks,provider.config))
   uiRef?.setModel(`${providerCfg.model}${providerCfg.variant?` [${providerCfg.variant}]`:''}`,providerCfg.provider||cfg.provider)
   return provider
 }
 registry.add(backgroundAgentTool(tasks,provider,provider.config,registry)); registry.add(parallelAgentTool(tasks,provider,provider.config||providerCfg,registry)); registry.add(taskTool(provider,store,registry,tasks,provider.config))
 const reloadStandaloneProviderConfiguration=async()=>{
   const nextCfg=await loadConfig(cwd)
   const nextProviderCfg=resolveProviderConfig(nextCfg)
   const nextProvider=createProviderRouteAuthority(
     nextCfg,
     createProvider(nextProviderCfg),
     (from,to,reason)=>uiRef?.system(`provider route: ${from} → ${to} (${reason.slice(0,160)})`,'warn'),
   )
   cfg=nextCfg
   providerCfg=nextProviderCfg
   provider=nextProvider
   registry.add(backgroundAgentTool(tasks,provider,provider.config,registry))
   registry.add(parallelAgentTool(tasks,provider,provider.config||providerCfg,registry))
   registry.add(taskTool(provider,store,registry,tasks,provider.config))
   uiRef?.setModel(`${providerCfg.model}${providerCfg.variant?` [${providerCfg.variant}]`:''}`,providerCfg.provider||cfg.provider)
 }
 // The standalone TUI is the daemon owner, so it uses the same credential,
 // OAuth, device-code and command-auth managers directly instead of going
 // through an HTTP loopback or creating a second credential implementation.
 const localCredentials=createProviderCredentialService()
 const localActor:ProviderCredentialActor={type:'local'}
 const localProviderOAuth=createProviderOAuthManager({
   credentials:localCredentials,
   getProfile:name=>cfg.providers?.[name],
   onDeviceCodeComplete:async(profileName,account,actor)=>{
     const owner=actor||localActor
     try{
       await activateProviderCredentialAccount(cwd,profileName,account.id,{actor:owner,recordAudit:false})
       await localCredentials.recordActivation(account.id,owner)
       await reloadStandaloneProviderConfiguration()
     }catch(connectError){
       await localCredentials.remove(account.id,owner).catch(()=>false)
       throw connectError
     }
   },
 })
 const localProviderCommandAuth=createProviderCommandAuthManager({
   credentials:localCredentials,
   getProfile:name=>cfg.providers?.[name],
   cwd,
   onComplete:async(profileName,account,actor,descriptorId)=>{
     try{
       await activateProviderCredentialAccount(cwd,profileName,account.id,{actor,recordAudit:false,authMethod:'command',expectedDescriptorId:descriptorId})
       await localCredentials.recordActivation(account.id,actor)
       await reloadStandaloneProviderConfiguration()
     }catch(connectError){
       await localCredentials.remove(account.id,actor).catch(()=>false)
       throw connectError
     }
   },
 })
 const localProviderCatalog=async():Promise<ProviderProfileCatalog>=>({
   ...(await listProviderProfiles(cwd,cfg)),
   adapters:listProviderAdapters(),
   descriptors:listProviderDescriptorCatalog(),
 })
 const localProviderConnectClient={
   async listAwsProfiles(){return {profiles:await listAwsCliProfiles()}},
   async saveProviderProfile(input:ProviderProfileWrite,existingName?:string){
     const configPath=await getProviderConfigPath(cwd)
     let previous:Uint8Array|undefined
     try{previous=await fs.readFile(configPath)}catch(readError){if(!readError||typeof readError!=='object'||(readError as {code?:string}).code!=='ENOENT')throw readError}
     try{
       await saveProviderProfile(cwd,input,existingName)
       await reloadStandaloneProviderConfiguration()
     }catch(saveError){
       if(previous){await fs.writeFile(configPath,previous,{mode:0o600});if(process.platform!=='win32')await fs.chmod(configPath,0o600).catch(()=>undefined)}
       else await fs.rm(configPath,{force:true}).catch(()=>undefined)
       await reloadStandaloneProviderConfiguration().catch(()=>undefined)
       throw saveError
     }
     return localProviderCatalog()
   },
   startProviderOAuth:(profileName:string)=>localProviderOAuth.start(profileName),
   getProviderOAuthAttempt:(id:string)=>localProviderOAuth.status(id),
   async completeProviderOAuth(id:string,redirectUrl:string){
     const completed=await localProviderOAuth.complete(id,redirectUrl,localActor)
     try{
       await activateProviderCredentialAccount(cwd,completed.profileName,completed.account.id,{actor:localActor,recordAudit:false})
       await localCredentials.recordActivation(completed.account.id,localActor)
       await reloadStandaloneProviderConfiguration()
       return {account:completed.account,...(await localProviderCatalog())}
     }catch(connectError){
       await localCredentials.remove(completed.account.id,localActor).catch(()=>false)
       throw connectError
     }
   },
   cancelProviderOAuth:(id:string)=>localProviderOAuth.cancel(id),
   startProviderDeviceCode:(profileName:string)=>localProviderOAuth.startDeviceCode(profileName,localActor),
   getProviderDeviceCodeAttempt:(id:string)=>localProviderOAuth.statusDeviceCode(id),
   cancelProviderDeviceCode:(id:string)=>localProviderOAuth.cancelDeviceCode(id),
   startProviderCommandAuth:(profileName:string)=>localProviderCommandAuth.start(profileName,localActor),
   getProviderCommandAuthAttempt:(id:string)=>localProviderCommandAuth.status(id),
   cancelProviderCommandAuth:(id:string)=>localProviderCommandAuth.cancel(id),
   async requestProviderManageApproval(){throw new Error('The standalone terminal already owns provider-management access.')},
   async approveProviderManageApproval(){throw new Error('Provider-management pairing approval is not used by the standalone terminal.')},
 }
 try {
   const marketplaceReconcile = await reconcileMarketplaces()
   const pluginReconcile = await reconcilePluginStateOnStartup()
   const summary = [
     marketplaceReconcile.broken.length ? `${marketplaceReconcile.broken.length} marketplace(s) broken` : '',
     pluginReconcile.dependencyBroken.length ? `${pluginReconcile.dependencyBroken.length} plugin dependency issue(s)` : '',
     pluginReconcile.cleaned.length ? `${pluginReconcile.cleaned.length} interrupted staging item(s) cleaned` : '',
   ].filter(Boolean)
   if (summary.length) console.warn(`startup reconciliation: ${summary.join('; ')}`)
 } catch (reconcileError) {
   console.warn(`startup plugin reconciliation failed: ${(reconcileError as Error).message}`)
 }
 const pluginComponents=await loadInstalledPluginComponents(); pluginComponents.errors.forEach(e=>output(`[plugin:${e.plugin}:${e.component}] ${e.error}`,'warn')); const hookManager=new PluginHookManager(pluginComponents.hooks,gate,(status)=>uiRef?.setStatus(status)); const mcp=new MCPManager({servers:{...cfg.mcp,...pluginComponents.mcpServers},cwd,registry,credentials:localCredentials}); await mcp.startAll()
 const standaloneSkillBudget=contextLimitsFor(provider,cfg,'subagent')
 skillTools(async(sessionID,event)=>{await store.append(sessionID,{type:`skill.${event.action}` as any,ts:Date.now(),data:event})},{maxBodyTokens:Math.min(48_000,Math.max(2_048,Math.floor(standaloneSkillBudget.contextWindow*0.14)))}).forEach(tool=>registry.add(tool))
 const instructions=await loadInstructions(cwd); const customAgents=[...(await loadCustomAgents(cwd)),...pluginComponents.agents]; const baseCommands=[...(await loadCustomCommands(cwd)),...pluginComponents.commands]; const skillCommands=await loadSkillCommands(cwd,[...RESERVED_SKILL_COMMAND_NAMES,...baseCommands.map(command=>command.name)]); const customCommands=[...baseCommands,...skillCommands,...mcp.promptCommands([...baseCommands,...skillCommands].map(command=>command.name))]
 let repositoryMap=await buildRepositoryMap(cwd)
 const interactive=Boolean(process.stdin.isTTY&&process.stdout.isTTY)
 const promptStore=new PromptQueueStore(cwd)
 const runtimeQueue=new SessionPromptQueue(store)
 let handleQueueAction:(action:'edit'|'cancel'|'up'|'down',id:string)=>Promise<void> = async()=>{}
 let dispatchInteractiveInput:(value:string)=>Promise<boolean> = async value=>handleInput(value)
 const ui=interactive ? new TerminalUI({title: pathBasename(cwd),model:providerCfg.model,provider:cfg.provider,mode:agentMode,cwd,theme:cfg.ui?.theme,themes:themeCatalog,bannerStyle:cfg.ui?.bannerStyle,effect:cfg.ui?.effect,animations:cfg.ui?.animations !== false,motion:cfg.ui?.motion ?? (cfg.ui?.animations === false ? 'off' : 'full'),onMouseTarget:async(id)=>{
   if(!id.startsWith('picker:')) return
   const index=Number(id.slice('picker:'.length))
   if(!Number.isInteger(index)||index<0) return
   const result=await editor.clickCompletion(index)
   if(result?.type==='submit') await dispatchInteractiveInput(result.value)
 },onQueueAction:async(action,id)=>{await handleQueueAction(action,id)}}) : null
 uiRef=ui
 if(ui){
   gate.setRequester(request => ui.requestPermission(request))
   ui.hydrate(messages)
   ui.setTodos(todoState); ui.setLspStatus(projectUiLspStatus(lspRuntime))
   ui.setContextUsage(estimateMessagesTokens(messages), contextLimitsFor(provider,cfg).contextWindow, true)
   ui.enter()
 } else banner(`${cfg.provider}:${providerCfg.model}`,cwd)

 // Upgrades are deliberately background-only: the current session keeps the
 // already-loaded component set and picks up installed versions after restart.
 autoUpdatePluginsInBackground({onProgress:(message)=>uiRef?.setStatus(message)})
 const commands=[...new Set(['help','model','models','variants','provider','agent','agents','commands','theme','effect','banner','animations','plugins','marketplace','marketplace-auto-update','skill','skill-registry','plan','build','explore','sessions','resume','fork','skills','doctor','permissions','context','compact','thinking','details','undo','redo','diff','repomap','history','editor','export','stash','queue','vim','tasks','task-log','checkpoints','checkpoint','restore','cancel','auto','telegram','notify','clear','quit','exit',...customCommands.map(command=>command.name)])]
 let mcpCommandNames=new Set(customCommands.filter(command=>command.source==='mcp').map(command=>command.name))
 mcp.onPromptCatalogChanged(()=>{
   const fixed=customCommands.filter(command=>command.source!=='mcp')
   const next=mcp.promptCommands(fixed.map(command=>command.name))
   customCommands.splice(0,customCommands.length,...fixed,...next)
   for(const name of mcpCommandNames){const index=commands.indexOf(name);if(index>=0)commands.splice(index,1)}
   for(const command of next){if(!commands.includes(command.name))commands.push(command.name)}
   mcpCommandNames=new Set(next.map(command=>command.name))
 })
 const builtinAgentModes=['build','plan','explore'] as const
 let processingQueue=false
 const usageTelemetry:{latest?:ProviderUsageReport}={latest:initialUsage}
 let activeTurnPromise:Promise<unknown>|null=null
 let editingQueuedId:string|undefined
 const agentShortcut=async(name:EditorShortcut)=>{
   if(name==='variants'){
     const variants=providerCfg && (providerCfg as any).variants ? Object.keys((providerCfg as any).variants) : []
     if(!variants.length){ output('no model variants configured for the active provider','warn'); return }
     const current=String((providerCfg as any).variant||'default')
     const next=variants[(variants.indexOf(current)+1+variants.length)%variants.length] || variants[0]
     const variant=(providerCfg as any).variants[next]||{}
     providerCfg={...providerCfg,variant:next,reasoningEffort:variant.reasoningEffort,temperature:variant.temperature??providerCfg.temperature,maxTokens:variant.maxTokens??providerCfg.maxTokens,extra:variant.extra}
     provider=buildProvider()
     ui?.setModel(`${providerCfg.model} [${next}]`,providerCfg.provider||cfg.provider)
     output(`model variant: ${next}`)
     return
   }
   if(name==='commands'){
     editor.openCommandPalette(commands.map(x=>`/${x}`))
     return
   }
   if(name==='thinking'){ ui?.openReasoningView(); return }
   if(name==='details'){ ui?.openLatestToolDetails(); return }
   if(name==='history'){
     editor.openHistoryPalette(userPromptHistory(messages).slice(-120).reverse())
     return
   }
   if(name==='editor'){
     const result=await editExternally(editor.value(),cwd,'.txt')
     editor.setValue(result.text)
     output(`editor: ${result.editor}`)
     return
   }
   if(name==='sessions'){
     const sessions=await store.list()
     if(!sessions.length){output('no saved sessions','warn');return}
     editor.openCommandPalette(sessions.map((s:any)=>`/resume ${s.id} · ${s.model} · ${s.cwd}`), async(value)=>{const id=String(value).match(/^\/resume\s+(\S+)/)?.[1];if(id)await resumeSession(id)})
     return
   }
   if(name==='stash'){
     const draft=editor.value()
     if(!draft.trim()){output('prompt draft is empty','warn');return}
     await promptStore.stash(draft)
     editor.setValue('')
     output('prompt draft stashed')
     return
   }
   const current=Math.max(0,builtinAgentModes.indexOf(agentMode as typeof builtinAgentModes[number]))
   const next=name==='agents-reverse'
     ? (current-1+builtinAgentModes.length)%builtinAgentModes.length
     : (current+1)%builtinAgentModes.length
   agentMode=builtinAgentModes[next]!
   selectedCustom=undefined
   ui?.setMode(agentMode)
   output(`agent mode: ${agentMode}`)
 }
 let visualPreview: { kind: 'theme'|'effect'|'banner'; theme?: string; effect?: string; banner?: string } | null = null
 const beginVisualPreview=(kind:'theme'|'effect'|'banner')=>{
   if (!ui) return
   if (!visualPreview || visualPreview.kind!==kind) visualPreview={kind,theme:ui.getThemeId(),effect:ui.getBannerEffect(),banner:ui.getBannerStyle()}
 }
 const restoreVisualPreview=()=>{
   if (!ui || !visualPreview) return
   if (visualPreview.theme) ui.setTheme(visualPreview.theme)
   if (visualPreview.effect) ui.setBannerEffect(visualPreview.effect as any)
   if (visualPreview.banner) ui.setBannerStyle(visualPreview.banner as any)
   visualPreview=null
 }
 const persistVisualPreference=async(kind:'theme'|'effect'|'banner',value:string)=>{
   if (!ui) return
   beginVisualPreview(kind)
   if(kind==='theme') ui.setTheme(value)
   if(kind==='effect') ui.setBannerEffect(value as any)
   if(kind==='banner') ui.setBannerStyle(value as any)
   const patch=kind==='theme'?{theme:ui.getThemeId()}:kind==='effect'?{effect:ui.getBannerEffect()}:{bannerStyle:ui.getBannerStyle()}
   await saveUIPreferences(cwd,patch)
   visualPreview=null
   output(`${kind}: ${kind==='theme'?ui.getThemeName():kind==='effect'?ui.getBannerEffect():ui.getBannerStyle()}`)
 }
 const historyFromMessages=messages.filter(m=>m.role==='user' && typeof m.content==='string').map(m=>m.content as string)
 const editor=new PromptEditor({
  prompt:'',secondaryPrompt:'',history:historyFromMessages,
  completions:defaultCompletionItems([
    ...commands.filter(name => !customCommands.some(command => command.name === name)),
    ...customCommands.map(command => ({ name: command.name, description: command.description, argumentHint: command.argumentHint })),
  ],customAgents.map(a=>a.name),cwd),
  onChange:(value,cursor)=>ui?.setInput(value,cursor),
  onCompletion:(state, reason)=>{
    ui?.setCompletion(state)
    if (!ui) return
    if (state?.kind === 'theme' || state?.kind === 'effect' || state?.kind === 'banner') {
      const row = state.rows[state.index]
      if (row && !row.disabled) {
        if (state.kind === 'theme') ui.setTheme(row.value)
        else if (state.kind === 'effect') ui.setBannerEffect(row.value as any)
        else ui.setBannerStyle(row.value as any)
      }
      return
    }
    // The editor tells us why a visual palette closed. Escape restores the
    // previous selection, while Enter has already applied and persisted it.
    if (reason === 'cancel') restoreVisualPreview()
  },
  onScroll:(delta)=>{if(delta<=-100000)ui?.scrollToTop();else if(delta>=100000)ui?.scrollToBottom();else ui?.scroll(delta)},
  onMouse:(event)=>{void ui?.handleMouse(event)},
  onShortcut:agentShortcut,
  keybinds: cfg.keybinds as any,
  onEscape:()=>ui?.interruptActiveTurn() ?? false,
  onOverlayKey:async key=>{ await ui?.handleInputOverlayKey(key) },
  isOverlayActive:()=>Boolean(ui?.isInputOverlayActive()),
  onReadStateChange:(active)=>ui?.setEditorReading(active),
  isModalActive:()=>Boolean(ui?.isProviderManagerActive() || ui?.isPluginManagerActive() || ui?.isTelegramManagerActive() || ui?.isPermissionActive() || ui?.isQuestionActive() || ui?.isInspectorActive())
 })
 const output=(text:string,tone:'dim'|'warn'|'error'='dim')=>ui?ui.system(text,tone):console.log(text)
 const showError=(e:unknown)=>ui?ui.system((e as Error).message||String(e),'error'):error(e)
 const providerManagerCallbacks = {
   refresh: () => listProviderProfiles(cwd, cfg),
   setActive: async (name:string) => {
     if (name === '__environment__') {
       const envCfg=await loadConfig(cwd)
       await useEnvironmentProvider(cwd)
       cfg.provider=envCfg.provider; cfg.model=envCfg.model; cfg.baseUrl=envCfg.baseUrl; cfg.apiKeyEnv=envCfg.apiKeyEnv
       providerCfg=resolveProviderConfig(cfg) as any
       provider=buildProvider(); registry.add(taskTool(provider,store,registry,tasks,provider.config)); registry.add(backgroundAgentTool(tasks,provider,provider.config,registry)); registry.add(parallelAgentTool(tasks,provider,provider.config||providerCfg,registry))
       ui?.setModel(`${providerCfg.model || 'No model'}`, providerCfg.provider||cfg.provider)
       return 'Using environment/default provider for this session.'
     }
     const result=await setActiveProviderProfile(cwd,name)
     if(!cfg.providers) cfg.providers={}
     cfg.provider=name; cfg.model=result.profile.model; cfg.baseUrl=result.profile.baseUrl; cfg.apiKeyEnv=result.profile.apiKeyEnv||''; cfg.providers[name]=result.profile
     providerCfg={...result.profile,apiKey:result.profile.apiKey||process.env[result.profile.apiKeyEnv||'']}
     provider=buildProvider(); registry.add(taskTool(provider,store,registry,tasks,provider.config)); registry.add(backgroundAgentTool(tasks,provider,provider.config,registry)); registry.add(parallelAgentTool(tasks,provider,provider.config||providerCfg,registry))
     ui?.setModel(`${providerCfg.model}${providerCfg.variant?` [${providerCfg.variant}]`:''}`,name)
     return `Provider switched to ${name}.`
   },
   save: async (draft:ProviderProfileDraft,existingName?:string) => {
     const wasActive=Boolean(existingName && cfg.provider===existingName)
     const result=await saveProviderProfile(cwd,draft,existingName)
     if(!cfg.providers) cfg.providers={}
     if(existingName && existingName!==result.name) delete cfg.providers[existingName]
     cfg.providers[result.name]=result.profile
     const shouldActivate=!existingName || wasActive
     if(shouldActivate){
       await setActiveProviderProfile(cwd,result.name)
       cfg.provider=result.name; cfg.model=result.profile.model; cfg.baseUrl=result.profile.baseUrl; cfg.apiKeyEnv=result.profile.apiKeyEnv||''
       providerCfg={...result.profile,apiKey:result.profile.apiKey||process.env[result.profile.apiKeyEnv||'']}
       provider=buildProvider(); registry.add(taskTool(provider,store,registry,tasks,provider.config)); registry.add(backgroundAgentTool(tasks,provider,provider.config,registry)); registry.add(parallelAgentTool(tasks,provider,provider.config||providerCfg,registry))
       ui?.setModel(`${providerCfg.model}${providerCfg.variant?` [${providerCfg.variant}]`:''}`,result.name)
       return `Saved and activated ${result.name}.`
     }
     return `Saved ${result.name}.`
   },
   remove: async (name:string) => {
     const result=await removeProviderProfile(cwd,name)
     if(cfg.providers) delete cfg.providers[name]
     if(result.nextActive && cfg.providers?.[result.nextActive]) {
       cfg.provider=result.nextActive; cfg.model=cfg.providers[result.nextActive].model; cfg.baseUrl=cfg.providers[result.nextActive].baseUrl; cfg.apiKeyEnv=cfg.providers[result.nextActive].apiKeyEnv||''
       providerCfg={...cfg.providers[result.nextActive],apiKey:cfg.providers[result.nextActive].apiKey||process.env[cfg.providers[result.nextActive].apiKeyEnv||'']}
       provider=buildProvider(); registry.add(taskTool(provider,store,registry,tasks,provider.config)); registry.add(backgroundAgentTool(tasks,provider,provider.config,registry)); registry.add(parallelAgentTool(tasks,provider,provider.config||providerCfg,registry)); ui?.setModel(providerCfg.model,result.nextActive)
     }
     return `Removed ${name}.`
   }
 }
 const pluginManagerCallbacks=createExtensionsHubCallbacks({
   cwd,
   setStatus:(message)=>ui?.setStatus(message),
   mcp:{
     list:async()=>mcp.list(),
     connect:async(name)=>{const s=await mcp.connect(name); return `${s.name}: ${s.state} · ${s.toolCount} tool(s)`},
     disconnect:async(name)=>{const s=await mcp.disconnect(name); return `${s.name}: ${s.state}`},
     reconnect:async(name)=>{const s=await mcp.reconnect(name); return `${s.name}: ${s.state} · ${s.toolCount} tool(s)`},
     remove:async(name)=>{await mcp.remove(name); return `Removed MCP server ${name}.`},
   },
 })

 const resumeSession=async(id:string)=>{
   const loaded=await store.load(id); session=loaded.meta; messages=loaded.messages; usageTelemetry.latest=latestProviderUsageFromEvents(loaded.events)
   await runtimeQueue.recoverStaleExecuting(session.id)
   const latest=[...loaded.events].reverse().find((e:any)=>e.type==='todo')
   todoState.splice(0,todoState.length,...(Array.isArray(latest?.data?.items)?activeTodoItems(latest.data.items):[]))
   ui?.clearConversation(); ui?.hydrate(messages); ui?.setContextUsage(estimateMessagesTokens(messages), contextLimitsFor(provider,cfg).contextWindow, true); await syncQueue(); output(`resumed ${id}`)
 }
 const requestQuestion=async(questions:any[],signal?:AbortSignal)=>ui?ui.requestQuestion(questions,signal):questions.map(()=>[])
 const selectRequestProvider=(custom:any,userText:string,mode:string,explicitTarget?:string,autonomous=false)=>{
   const enforcedAutonomous=Boolean(autonomous)&&Boolean(registry.get('todo'))&&Boolean(registry.get('verify_project'))
   const role=enforcedAutonomous?'planning':mode==='plan'?'planning':mode==='build'?'building':mode
   const target=explicitTarget||custom?.model
   const explicitProvider=target
     ? requireProviderTarget(cfg,String(target),explicitTarget?'custom command model':`custom agent ${String(custom?.name||'').trim()||'(unnamed)'}`)
     : undefined
   return provider.createExecution({role,userText,turnNumber:messages.length+1,explicitProvider})
 }
 const turnCommands=new Set(['auto','skill'])
 const blockedWhileTurn=new Set(['resume','restore','fork','branch','checkpoint','compact','clear','undo','redo','provider','connect','quit','exit'])
 const commandName=(input:string)=>input.slice(1).trim().split(/\s+/,1)[0]?.toLowerCase() || ''
 const isTurnInput=(input:string)=>{
   if(!input.trim()) return false
   if(!input.startsWith('/')) return true
   const command=commandName(input)
   return turnCommands.has(command) || customCommands.some(cmd=>cmd.name===command)
 }
 const queueTarget=(raw:string,items:QueuedPrompt[])=>{
   const token=raw.trim()
   if(!token) return undefined
   const numeric=Number(token)
   if(Number.isInteger(numeric)&&numeric>=1) return items[numeric-1]
   return items.find(item=>item.id===token)
 }
 const syncQueue=async()=>{ ui?.setQueue(await runtimeQueue.list(session.id)); }
 await runtimeQueue.recoverStaleExecuting(session.id)
 await syncQueue()
 const runStandaloneProviderConnect=async(args:string[])=>{
   if(!interactive || !ui){output('Provider sign-in requires an interactive terminal. Run /connect in the TermAgent TUI.','warn');return}
   const choices=listProviderConnectProfiles(await localProviderCatalog())
   if(!choices.length){output('No saved provider profile has a supported interactive authentication method (OAuth, device code, trusted command, or supported cloud identity). Configure a provider profile and trusted descriptor first, then run /connect.','warn');return}
   const choose=async(message:string,rows:CompletionItem[]):Promise<string|undefined>=>{
     output(message)
     editor.openRowPalette(rows,'palette')
     const selected=await editor.read({cancelOnEscape:true})
     if(selected.type!=='submit'){
       editor.closeCommandPalette()
       return undefined
     }
     return selected.value
   }
   let selectedProfile=args[0]?choices.find(choice=>choice.profile.name===args[0]):undefined
   if(args[0]&&!selectedProfile)throw new Error(`No connectable provider profile named "${args[0]}" was found.`)
   if(!selectedProfile){
     const profileName=await choose('Choose a provider profile to connect:',choices.map(choice=>({
       id:`provider:${choice.profile.name}`,
       label:choice.profile.name,
       value:choice.profile.name,
       detail:`${choice.descriptorLabel} · ${choice.methods.join(', ')}`,
       badge:choice.profile.authMethod&&choice.methods.includes(choice.profile.authMethod as ProviderConnectMethod)?'configured':'auth setup',
     })))
     if(!profileName)return
     selectedProfile=choices.find(choice=>choice.profile.name===profileName)
   }
   if(!selectedProfile)return
   if(args.length>2)throw new Error('Usage: /connect [profile] [oauth|device-code|command|cloud-identity]')
   const explicitMethod=args[1]
   let selectedMethod=explicitMethod&&selectedProfile.methods.includes(explicitMethod as ProviderConnectMethod)
     ? explicitMethod as ProviderConnectMethod
     : undefined
   if(explicitMethod&&!selectedMethod)throw new Error(`Authentication method "${explicitMethod}" is not available for ${selectedProfile.profile.name}. Available: ${selectedProfile.methods.join(', ')}.`)
   if(!selectedMethod&&selectedProfile.methods.length===1)selectedMethod=selectedProfile.methods[0]
   if(!selectedMethod){
     const methodValue=await choose(`Choose an authentication method for ${selectedProfile.profile.name}:`,selectedProfile.methods.map(method=>({
       id:`auth:${method}`,
       label:providerConnectMethodLabel(method),
       value:method,
       badge:selectedProfile!.profile.authMethod===method?'configured':undefined,
     })))
     const validMethod=resolveProviderConnectMethod(methodValue,selectedProfile.methods)
     if(!validMethod){editor.closeCommandPalette();output('No valid authentication method was selected. Choose one of the listed methods.','warn');return}
     selectedMethod=validMethod
   }
   const controller=new AbortController()
   const onSigint=()=>controller.abort(new Error('Interrupted by user'))
   process.on('SIGINT',onSigint)
   try{
     await connectProviderProfile({
       client:localProviderConnectClient,
       profile:selectedProfile.profile,
       method:selectedMethod,
       io:{
         ask:async message=>{output(message);const answer=await editor.read();return answer.type==='submit'?answer.value:undefined},
         write:output,
         setStatus:message=>ui?.setStatus(message),
         clearStatus:()=>ui?.clearStatus(),
         choose: (message, items) => choose(message, items.map(item => ({ id: item.id, label: item.label, value: item.value, detail: item.detail }))),
         signal:controller.signal,
       },
     })
   }finally{process.off('SIGINT',onSigint)}
 }
 const executeExplicitSkill = async (skillId: string, taskArgs: string) => {
   let loaded
   try {
     loaded = await loadSkill(cwd, skillId, { requireUserInvocable: true })
   } catch (error) {
     await store.append(session.id, { type: 'skill.skip', ts: Date.now(), data: { action: 'skip', id: skillId.replace(/^\//, ''), source: 'slash', reason: error instanceof Error ? error.message : String(error) } } as any)
     throw error
   }
   const task = taskArgs.trim() || `Apply skill ${loaded.descriptor.id} to the current task and project.`
   const content = await renderSkillInvocationContent(loaded, taskArgs)
   await store.append(session.id, { type: 'skill.load', ts: Date.now(), data: { action: 'load', id: loaded.descriptor.id, source: 'slash', sha256: loaded.sha256 } } as any)
   clearCompletedTodoState()
   ui?.setStatus('working…')
   const requestProvider = selectRequestProvider(selectedCustom, task, agentMode)
   const requestRole = agentMode === 'plan' ? 'planning' : agentMode === 'build' ? 'building' : 'default'
   const skillRepoBudget = repositoryBudgetFor(requestProvider, cfg, requestRole, repositoryMap.files.length, task, messages.length + 1)
   await providerRun(requestProvider, registry, store, session, messages, cwd, instructions, formatRepositoryMap(repositoryMap, skillRepoBudget.mapPaths, skillRepoBudget.mapTokens), task, cfg, '(automatic skill discovery suppressed for explicit skill invocation)', false, agentMode, selectedCustom, ui, requestQuestion, { id: loaded.descriptor.id, content, sha256: loaded.sha256 }, loaded.descriptor.allowedTools, hookManager, usageTelemetry, tasks, lspRuntime?.documents)
   repositoryMap = await buildRepositoryMap(cwd)
 }
 const handleInput = async (raw:string,fromQueue=false):Promise<boolean> => {
   const input=raw.trimEnd(); if(!input.trim()) return false
   try {
    const loadRetrievalSessionEvidence=async()=>{
      const checkpoint=await store.latestContextCheckpoint(session.id)
      return retrievalSessionEvidenceFromMachineState(checkpoint?.machineState)
    }
    if(editingQueuedId && fromQueue===false && !input.startsWith('/queue ')){
      await runtimeQueue.edit(session.id, editingQueuedId, input)
      editingQueuedId=undefined
      await syncQueue()
      ui?.setStatus('queued prompt updated')
      return false
    }
    if(input==='/quit'||input==='/exit') return true
    ui?.setInput('', 0)
    ui?.addUser(input)
    if(input==='/help'){output('/help  /mcp [list|add <name> <json-config>|connect|disconnect|reconnect|auth|remove]  /telegram [status|setup|pair|poll|verify|test [msg]|dispatch|revoke|token clear|webhook clear]  /notify [list|prefs|audit|recover]  /theme  /effect  /banner  /animations  /model  /models  /provider  /connect [profile] [oauth|device-code|command|cloud-identity]  /agent [build|plan|explore|custom]  /agents  /commands  /skill <id> [args]  /<skill-name> [args]  /variants\n/plugins  /marketplace  /marketplace-auto-update <name> [on|off]  /skills [query|install|uninstall|installed|registries]  /skill-registry [list|add|remove|refresh|search|install|installed|uninstall]\n/plan  /build  /explore  /sessions  /resume <id>  /fork [message-count|checkpoint <id>]  /branch <checkpoint-id> [--restore]  /history [query]  /doctor  /context  /usage\n/permissions  /compact  /thinking  /undo  /redo  /diff  /details  /repomap [--tokens N] [--focus PATH] [--focus-symbols NAME] [--stats|--invalidate]\n/editor  /export  /vim  /stash [list|clear]  /queue [prompt|clear]  /tasks  /task-log <id>  /checkpoints  /checkpoint  /restore <id>  /cancel <id>  /auto <task>  /goal <objective|pause|resume|clear>  /swarm [--agents 2-4] <task>  /teamwork [--plan-only] <task>  /review [target]  /init [focus]  /worktree [list|create|remove|prune]  /home-memory [status|list|read|write|rm|search|maintain]  /btw <question|clear>  /clear  /quit');return false}
    if(input==='/telegram' || input.startsWith('/telegram ')){
      const parts=input.slice('/telegram'.length).trim().split(/\s+/).filter(Boolean)
      const sub=(parts[0]||'').toLowerCase()
      const telegramCallbacks={
        refresh:async()=>{
          const [status,preferences,pending]=await Promise.all([
            telegramCompanion.getStatus().then(s=>({...s,pollingActive:telegramService.isPairingLoopActive()})),
            notificationOutbox.getPreferences().catch(()=>undefined),
            notificationOutbox.list({status:'pending'}).catch(()=>[]),
          ])
          return {status,preferences,pendingCount:pending.length}
        },
        configureToken:async(botToken:string,options?:{clearWebhook?:boolean})=>{
          const res=await telegramCompanion.configureBotToken(botToken,{verify:true,clearWebhook:options?.clearWebhook})
          if(res.status.hasPendingChallenge && !res.status.paired && res.status.ingressMode==='polling' && !res.webhookActive) telegramService.ensurePairingPoller()
          return {...res,status:{...res.status,pollingActive:telegramService.isPairingLoopActive()}}
        },
        clearToken:async()=>{
          const res=await telegramCompanion.clearBotToken()
          if(!res.status.tokenConfigured) telegramService.stopPairingPoller()
          return {...res,status:{...res.status,pollingActive:telegramService.isPairingLoopActive()}}
        },
        verify:async()=>{
          const res=await telegramCompanion.verifyBot()
          return {...res,status:{...res.status,pollingActive:telegramService.isPairingLoopActive()}}
        },
        clearWebhook:async()=>{
          const res=await telegramCompanion.deleteWebhook({dropPendingUpdates:false})
          if(res.status.hasPendingChallenge && !res.status.paired && res.status.ingressMode==='polling') telegramService.ensurePairingPoller()
          return {...res,status:{...res.status,pollingActive:telegramService.isPairingLoopActive()}}
        },
        createPairing:async()=>{
          const ch=await telegramCompanion.createPairingChallenge()
          telegramService.ensurePairingPoller()
          return {...ch,pollingActive:telegramService.isPairingLoopActive()}
        },
        poll:async()=>{
          const updates=await telegramCompanion.pollUpdates()
          const paired=updates.some(u=>u.action==='paired')
          if(paired) telegramService.stopPairingPoller()
          return {processed:updates.length,paired,status:{...(await telegramCompanion.getStatus()),pollingActive:telegramService.isPairingLoopActive()}}
        },
        dispatch:async()=>notificationOutbox.dispatchPending(telegramCompanion,{maxBatch:10}),
        sendTest:async()=>telegramService.sendTestMessage(),
        revoke:async()=>{
          await telegramCompanion.revokeOwner()
          telegramService.stopPairingPoller()
          return {revoked:true,status:{...(await telegramCompanion.getStatus()),pollingActive:telegramService.isPairingLoopActive()}}
        },
        updatePreferences:async(patch:any)=>({preferences:await notificationOutbox.updatePreferences(patch)}),
      }
      if((!sub||sub==='setup'||sub==='wizard'||sub==='ui') && interactive && ui){
        await ui.openTelegramManager(telegramCallbacks,sub==='setup'?'token':'overview')
        return false
      }
      if(!sub||sub==='status'){
        const st=await telegramCompanion.getStatus()
        const botPart=st.bot?.username?` · bot=@${st.bot.username}`:''
        const ownerPart=st.paired?` · paired=${st.owner?.username?`@${st.owner.username} `:''}(${st.owner?.chatIdMasked||'owner'})`:' · paired=no'
        const errPart=st.lastError?` · lastError=${st.lastError}`:''
        output(`Telegram companion: ingress=${st.ingressMode} · token=${st.tokenConfigured?st.tokenSource:'missing'}${botPart}${ownerPart} · lastUpdateId=${st.lastUpdateId}${errPart}`)
        if(!st.tokenConfigured) output('Setup: run /telegram in interactive mode (or open Telegram in Web View) to paste your @BotFather token.','warn')
        return false
      }
      if(sub==='pair'){
        const ch=await telegramCallbacks.createPairing()
        output(`One-time Telegram pairing code (expires ${new Date(ch.expiresAt).toISOString()}): /start ${ch.code}`)
        if(ch.deepLink) output(`Open in Telegram: ${ch.deepLink}`)
        if(ch.pollingActive) output('Auto-polling is active; your bot will reply as soon as you send /start.')
        return false
      }
      if(sub==='verify'){
        const res=await telegramCallbacks.verify()
        output(`Verified @${res.bot.username||res.bot.id}${res.webhookWarning?` · warning: ${res.webhookWarning}`:' · polling ready'}`)
        return false
      }
      if(sub==='test'){
        const custom=parts.slice(1).join(' ').trim()
        const res=await telegramService.sendTestMessage(custom?{summary:custom}:{})
        output(`Telegram test message: status=${res.record.status}${res.record.externalId?` (${res.record.externalId})`:''}${res.record.lastError?` · ${res.record.lastError}`:''}`)
        return false
      }
      if(sub==='token'){
        if((parts[1]||'').toLowerCase()==='clear'){
          const res=await telegramCallbacks.clearToken()
          output(res.envTokenActive?'Stored token removed; TERMAGENT_TELEGRAM_BOT_TOKEN env var is still active.':'Stored Telegram bot token removed.')
          return false
        }
        output('Do not pass raw bot tokens in slash commands (they are saved in history). Run /telegram setup to enter your token safely with masked input.','warn')
        return false
      }
      if(sub==='webhook' && (parts[1]||'').toLowerCase()==='clear'){
        await telegramCallbacks.clearWebhook()
        output('Telegram webhook cleared. Polling mode is ready.')
        return false
      }
      if(sub==='revoke'){ await telegramCallbacks.revoke(); output('Telegram owner pairing revoked.'); return false }
      if(sub==='dispatch'){
        const res=await telegramCallbacks.dispatch()
        output(`Telegram dispatch: attempted=${res.attempted}, delivered=${res.delivered}, retried=${res.retried}, failed=${res.failed}, unknown=${res.unknown}`)
        return false
      }
      if(sub==='poll'){
        const res=await telegramCallbacks.poll()
        output(`Telegram poll: processed=${res.processed}${res.paired?' · owner paired':''}`)
        return false
      }
      output('Usage: /telegram [status|setup|pair|poll|verify|test [msg]|dispatch|revoke|token clear|webhook clear]','warn')
      return false
    }
    if(input==='/notify' || input.startsWith('/notify ')){
      const parts=input.slice('/notify'.length).trim().split(/\s+/).filter(Boolean)
      const sub=(parts[0]||'list').toLowerCase()
      if(sub==='list'){
        const records=await notificationOutbox.list()
        if(!records.length) output('Notification outbox is empty.')
        else for(const rec of records.slice(-20)) output(`${rec.id} · ${rec.status} · ${rec.category} (${rec.importance}) · ${rec.title}`)
        return false
      }
      if(sub==='prefs'){
        const prefs=await notificationOutbox.getPreferences()
        output(`Notifications enabled=${prefs.enabled} · minImportance=${prefs.minImportance} · coalesce=${prefs.coalesceWindowMs}ms · rateLimit=${prefs.rateLimit.maxPerWindow}/${prefs.rateLimit.windowMs}ms`)
        return false
      }
      if(sub==='audit'){
        const entries=await notificationOutbox.readAuditLog(20)
        if(!entries.length) output('No notification audit entries yet.')
        else for(const e of entries) output(`${new Date(e.ts).toISOString()} · ${e.id} · ${e.status} · ${e.category}${e.reason?` (${e.reason})`:''}`)
        return false
      }
      if(sub==='recover'){
        const r=await notificationOutbox.recoverStaleClaims()
        output(`Recovered ${r.recoveredPending} stale pending claim(s); marked ${r.markedUnknown} post-dispatch claim(s) unknown.`)
        return false
      }
      output('Usage: /notify [list|prefs|audit|recover]','warn')
      return false
    }
    if(input==='/mcp' && ui){ await ui.openPluginManager(pluginManagerCallbacks,'mcp'); return false }
    if(input==='/mcp' || input.startsWith('/mcp ')){
      const args=input.slice(4).trim().split(/\s+/).filter(Boolean)
      const action=(args.shift()||'list').toLowerCase()
      const name=args.shift()
      if(action==='list'){
        const servers=mcp.list()
        output(servers.length?servers.map(server=>`${server.name} · ${server.transport} · ${server.state} · ${server.toolCount} tool(s) · ${server.resourceCount||0} resource(s) · ${server.promptCount||0} prompt(s)${server.plugin?' · plugin':''}${server.error?` · ${server.error}`:''}`).join('\n'):'No MCP servers configured')
        return false
      }
      if(action==='add'){
        if(!name||!args.length)throw new Error('Usage: /mcp add <name> <json-config>')
        const config=JSON.parse(args.join(' '))
        const server=await mcp.add(name,config)
        output(`${server.name}: ${server.state} · ${server.toolCount} tool(s)${server.error?` · ${server.error}`:''}`)
        return false
      }
      if(!name)throw new Error(`Usage: /mcp ${action} <name>`)
      if(action==='auth'){
        const attempt=await mcp.startOAuth(name)
        output(`Open this authorization URL in your browser:\n${attempt.authorizationUrl}`)
        output(`After approval, paste the complete redirect URL here. The callback URI is ${attempt.redirectUri}. Do not paste access tokens or passwords.`)
        let completed=false
        for(let tryNumber=0;tryNumber<3&&!completed;tryNumber++){
          const answer=await editor.read()
          if(answer.type!=='submit'||!answer.value.trim()){
            mcp.cancelOAuth(name,attempt.id)
            output(`MCP OAuth sign-in for ${name} was cancelled.`,'warn')
            return false
          }
          try{
            const result=await mcp.completeOAuth(name,attempt.id,answer.value.trim())
            output(`${result.server.name}: OAuth configured · ${result.server.state} · ${result.server.toolCount} tool(s)${result.server.error?` · ${result.server.error}`:''}`)
            completed=true
          }catch(error){
            if(tryNumber===2)throw error
            output(`OAuth redirect was not accepted: ${(error as Error).message}. Paste the complete redirect URL again.`,'warn')
          }
        }
        return false
      }
      if(action==='connect'||action==='reconnect'||action==='disconnect'){
        const server=action==='connect'?await mcp.connect(name):action==='reconnect'?await mcp.reconnect(name):await mcp.disconnect(name)
        output(`${server.name}: ${server.state} · ${server.toolCount} tool(s)${server.error?` · ${server.error}`:''}`)
        return false
      }
      if(action==='remove'){
        const result=await mcp.remove(name)
        output(result.removed?`Removed MCP server ${name}`:`MCP server ${name} was not configured`)
        return false
      }
      throw new Error('Usage: /mcp [list|add <name> <json-config>|connect|disconnect|reconnect|auth|remove]')
    }
    if(input==='/agent'){output(`${agentMode} · ${agentMode==='build'?'full development access':agentMode==='plan'?'read-only planning':'read-only exploration'}`);return false}
    if(input==='/theme' || input.startsWith('/theme ')){
      const requested = input.slice('/theme'.length).trim().toLowerCase()
      const themes=listThemes(themeCatalog)
      if(!requested && interactive && ui){
        beginVisualPreview('theme')
        editor.openThemePalette(themes.map(theme=>({id:`theme:${theme.id}`,label:theme.label,value:theme.id,detail:theme.detail,badge:theme.id===ui.getThemeId()?'selected':'theme',status:theme.id===ui.getThemeId()?'active':'default',swatches:theme.swatches} as any)),async value=>{await persistVisualPreference('theme',String(value))},ui.getThemeId())
        return false
      }
      if(!requested){output(`theme: ${ui?.getThemeName() ?? 'TermAgent'}
available: ${themes.map(t=>t.id).join(', ')}`);return false}
      if(ui && (themeCatalog[requested] || THEMES[requested])) { await persistVisualPreference('theme',requested); return false }
      throw new Error(`Unknown theme: ${requested}`)
    }
    if(input==='/effect' || input.startsWith('/effect ')){
      const requested=input.slice('/effect'.length).trim().toLowerCase()
      if(!requested && interactive && ui){
        beginVisualPreview('effect')
        editor.openEffectPalette(renderEffectPickerRows(ui.getTheme(), ui.getBannerEffect()),async value=>{await persistVisualPreference('effect',String(value))},ui.getBannerEffect())
        return false
      }
      if(!requested){output(`effect: ${ui?.getBannerEffect() ?? 'off'}
available: off, drift, glyphfall, spark, ripple, dust, pulse`);return false}
      if(ui && ['off','drift','glyphfall','spark','ripple','dust','pulse'].includes(requested)){await persistVisualPreference('effect',requested);return false}
      throw new Error(`Unknown banner effect: ${requested}`)
    }
    if(input==='/banner' || input.startsWith('/banner ')){
      const requested=input.slice('/banner'.length).trim().toLowerCase()
      if(!requested && interactive && ui){
        beginVisualPreview('banner')
        editor.openBannerPalette(renderBannerStyleRows(ui.getTheme(),ui.getBannerStyle()),async value=>{await persistVisualPreference('banner',String(value))},ui.getBannerStyle())
        return false
      }
      if(!requested){output(`banner: ${ui?.getBannerStyle() ?? 'showcase'}
available: showcase, split, signal, minimal`);return false}
      if(ui && ['showcase','split','signal','minimal'].includes(requested)){await persistVisualPreference('banner',requested);return false}
      throw new Error(`Unknown banner style: ${requested}`)
    }
    if(input==='/animations' || input==='/animations on' || input==='/animations off' || input==='/animations reduced'){
      if(!ui){output(`motion: ${cfg.ui?.motion ?? (cfg.ui?.animations===false?'off':'full')}`);return false}
      const raw=input.slice('/animations'.length).trim().toLowerCase()
      const mode=raw==='reduced'?'reduced':raw==='off'?'off':raw==='on'?'full':ui.getMotionMode()==='off'?'full':'off'
      ui.setMotionMode(mode)
      await saveUIPreferences(cwd,{motion:mode,animations:mode!=='off'})
      output(`motion: ${mode}`)
      return false
    }
    if(input==='/history'||input.startsWith('/history ')){const q=input.slice(8).trim();output(formatHistory(searchHistory(messages,q,40)));return false}
    if(input==='/variants'){const variants=(providerCfg as any).variants||{};output(Object.keys(variants).length ? [`active: ${String((providerCfg as any).variant||'default')}`, ...Object.entries(variants).map(([n,v]:any[])=>`${n}${v?.reasoningEffort?` · reasoning=${v.reasoningEffort}`:''}`)].join('\n') : 'no model variants configured');return false}
    if(input==='/models discover' || input.startsWith('/models discover ')){
      const args=input.slice('/models discover'.length).trim().split(/\s+/).filter(Boolean)
      const refresh=args.includes('--refresh')
      const target=args.find(value=>value!=='--refresh') || cfg.provider
      const profile=cfg.providers?.[target]
      if(args.length && !profile && target!==cfg.provider) throw new Error(`Unknown configured provider profile: ${target}`)
      const discoveryConfig=profile ? resolveProviderConfig(cfg,target) : providerCfg
      const adapter=createProvider(discoveryConfig)
      const descriptor=listProviderAdapters().find(item=>item.id===adapter.adapterId)
      if(descriptor?.capabilities.modelDiscovery!=='supported' || typeof adapter.listModels!=='function'){
        throw new Error(`Provider adapter "${adapter.adapterId}" does not support provider-native model discovery`)
      }
      const controller=new AbortController()
      const onSigint=()=>controller.abort(new Error('Model discovery interrupted'))
      process.once('SIGINT',onSigint)
      try{
        output(`Discovering models for ${target}…`)
        const models=await adapter.listModels(controller.signal)
        const discoveryMethod=discoveryConfig.descriptorId?.startsWith('google-vertex-') ? 'google-vertex-publisher' : discoveryConfig.descriptorId ? getProviderDescriptor(discoveryConfig.descriptorId)?.modelDiscovery?.strategy || 'adapter' : 'adapter'
        output(`${models.length} models · ${adapter.adapterId} · ${discoveryMethod} discovery${refresh?' · forced live fetch':''}`)
        for(const model of models.slice(0,100)){
          const limits=[model.contextWindow?`context ${model.contextWindow.toLocaleString()}`:'',model.maxOutputTokens?`output ${model.maxOutputTokens.toLocaleString()}`:''].filter(Boolean)
          const details=[model.family,model.parameterSize,model.quantizationLevel,model.publisherVersionId?`version ${model.publisherVersionId}`:undefined,model.launchStage,model.versionState,model.sizeBytes?`${(model.sizeBytes/1024**3).toFixed(1)} GiB`:undefined].filter(Boolean)
          const actions=model.supportedActions?.length?`actions ${model.supportedActions.join(',')}`:undefined
          output(`  ${model.id}${model.label!==model.id?` · ${model.label}`:''}${details.length?` · ${details.join(' / ')}`:''}${limits.length?` · ${limits.join(' / ')}`:''}${actions?` · ${actions}`:''}`)
        }
        if(models.length>100) output(`  … ${models.length-100} more models omitted from this terminal view`)
      }finally{process.off('SIGINT',onSigint)}
      return false
    }
    if(input==='/models' || input==='/models --refresh'){
      const forceRefresh = input.includes('--refresh')
      const activeProfileName = cfg.providers?.[cfg.provider] ? cfg.provider : undefined
      const activeProfile = activeProfileName ? cfg.providers?.[activeProfileName] : undefined
      const providerLabel = activeProfileName || providerCfg.descriptorId || providerCfg.provider || provider.id
      const catalogProviderId = resolveCatalogProviderId(providerCfg.descriptorId || providerCfg.provider || provider.id)
      const loadCatalogue = async (refresh = false) => {
        let discovered: Array<{ id: string; label?: string; contextWindow?: number; maxOutputTokens?: number; family?: string; capabilities?: Record<string, unknown> }> = []
        let liveNote = ''
        try {
          const adapter = createProvider(providerCfg)
          const desc = listProviderAdapters().find(item => item.id === adapter.adapterId)
          if (desc?.capabilities.modelDiscovery === 'supported' && typeof adapter.listModels === 'function') {
            const controller = new AbortController()
            const timer = setTimeout(() => controller.abort(), 12_000)
            try {
              discovered = await adapter.listModels(controller.signal)
              liveNote = `${discovered.length} live`
            } finally { clearTimeout(timer) }
          }
        } catch (err) {
          liveNote = `live unavailable (${(err instanceof Error ? err.message : String(err)).slice(0, 70)})`
        }
        let catalogModels: Array<{ id: string; name?: string; contextWindow?: number; outputTokens?: number; family?: string; capabilities?: object }> = []
        if (catalogProviderId) {
          try {
            const cat = await getPublicProviderCatalog({ providerId: catalogProviderId, limit: 150, refresh })
            catalogModels = cat.models || []
          } catch {}
        }
        const models = mergeModelCatalogue({ activeModel: providerCfg.model || provider.model, discovered, catalog: catalogModels })
        const note = [liveNote, catalogModels.length ? `${catalogModels.length} catalog` : ''].filter(Boolean).join(' · ')
        return { models, note }
      }
      if (interactive && ui) {
        await ui.openModelPicker({
          providerLabel,
          activeModel: providerCfg.model || provider.model,
          load: (refresh) => loadCatalogue(Boolean(refresh || forceRefresh)),
          select: async (modelId: string) => {
            if (activeProfileName && activeProfile) {
              await saveProviderProfile(cwd, {
                name: activeProfileName,
                provider: activeProfile.descriptorId || activeProfile.provider,
                descriptorId: activeProfile.descriptorId,
                adapterId: activeProfile.adapterId,
                model: modelId,
                baseUrl: activeProfile.baseUrl,
                ...(activeProfile.apiKeyEnv ? { apiKeyEnv: activeProfile.apiKeyEnv } : {}),
                ...(activeProfile.authMethod ? { authMethod: activeProfile.authMethod } : {}),
                ...(activeProfile.headers ? { headers: activeProfile.headers } : {}),
              }, activeProfileName)
              cfg = await loadConfig(cwd)
              providerCfg = resolveProviderConfig(cfg)
            } else {
              providerCfg = { ...providerCfg, model: modelId }
            }
            provider = buildProvider()
            registry.add(taskTool(provider, store, registry, tasks, provider.config))
            registry.add(backgroundAgentTool(tasks, provider, providerCfg))
            registry.add(parallelAgentTool(tasks, provider, providerCfg))
            ui?.setModel(providerCfg.model, activeProfileName || providerCfg.provider)
            return `Active model switched to ${modelId}.`
          },
        })
        return false
      }
      const { models, note } = await loadCatalogue(forceRefresh)
      output(`Model catalogue · ${providerLabel} · ${models.length} models${note ? ` (${note})` : ''}`)
      for (const m of models.slice(0, 60)) {
        const marker = m.active ? ' ← active' : ''
        const ctx = m.contextWindow ? ` · ${Math.round(m.contextWindow / 1000)}k` : ''
        output(`  ${m.id}${marker}${ctx} · ${m.source}`)
      }
      if (models.length > 60) output(`  … ${models.length - 60} more models`)
      return false
    }
    if(input==='/details'){if(ui) ui.openLatestToolDetails(); else output('tool details are only available in interactive mode');return false}
    if(input==='/vim'){const enabled=!editor.isVimMode();editor.setVimMode(enabled);ui?.setVimMode(enabled);output(`vim mode: ${enabled?'enabled':'disabled'}`);return false}
    if(input==='/stash'){const value=await promptStore.popStash();if(value){editor.setValue(value);output('restored stashed prompt')}else output('no stashed prompt','warn');return false}
    if(input==='/stash clear'){await promptStore.clearStash();output('stashed prompt cleared');return false}
    if(input==='/stash list'){const state=await promptStore.list();output(state.stash?`stashed prompt: ${state.stash.length} chars`:'no stashed prompt');return false}
    if(input==='/queue' || input.startsWith('/queue ')){
      const args=input.slice('/queue'.length).trim()
      const items=await runtimeQueue.list(session.id,false)
      if(!args){ const active=items.filter(item=>item.status==='queued'||item.status==='executing'); const queued=active.filter(item=>item.status==='queued'); const lines=active.filter(item=>item.status==='executing').map(q=>`running  ${q.content.replace(/\s+/g,' ').slice(0,160)}`); lines.push(...queued.map((q,i)=>`${i+1}. queued  ${q.content.replace(/\s+/g,' ').slice(0,160)}`)); output(lines.length ? lines.join('\n') : 'queue empty'); return false }
      const parts=args.split(/\s+/).filter(Boolean)
      const action=parts[0]?.toLowerCase()
      if(action==='clear'){ for(const item of items.filter(q=>q.status==='queued')) await runtimeQueue.cancel(session.id,item.id); await syncQueue(); output('queued prompts cleared'); return false }
      const queuedItems=items.filter(item=>item.status==='queued')
      const targetForAction=(raw:string)=>{ const token=raw.trim(); if(!token) return undefined; const numeric=Number(token); if(Number.isInteger(numeric)&&numeric>=1) return queuedItems[numeric-1]; return queuedItems.find(item=>item.id===token) }
      if(action==='edit'){ const item=targetForAction(parts[1]||''); if(!item) throw new Error('Usage: /queue edit <queued-number|id>'); editingQueuedId=item.id; editor.setValue(item.content); ui?.setStatus('editing queued prompt · Enter saves changes'); return false }
      if(action==='remove'||action==='cancel'){ const item=targetForAction(parts[1]||''); if(!item) throw new Error('Usage: /queue remove <queued-number|id>'); await runtimeQueue.cancel(session.id,item.id); await syncQueue(); output(`cancelled queued prompt ${item.id.slice(-8)}`); return false }
      if(action==='up'||action==='down'){ const item=targetForAction(parts[1]||''); if(!item) throw new Error(`Usage: /queue ${action} <queued-number|id>`); await runtimeQueue.move(session.id,item.id,action==='up'?-1:1); await syncQueue(); return false }
      const queued=await runtimeQueue.enqueue(session.id,args,{sourceClient:'terminal'}); await syncQueue(); output(`queued prompt ${queued.position+1}`); return false
    }
    if(input==='/editor'){const result=await editExternally('',cwd,'.txt');editor.setValue(result.text);return false}
    if(input==='/export'){const markdown=markdownConversation(messages,session);await exportConversation(markdown,cwd);output('conversation exported to the external editor');return false}
    if(input==='/agents'){
      if(interactive && customAgents.length){
        editor.openCommandPalette(customAgents.map(a=>`${a.name} :: ${a.mode} · ${a.description}`), async(value)=>{const name=String(value).split(' :: ',1)[0];const custom=customAgents.find(a=>a.name===name);if(!custom)throw new Error(`Unknown agent: ${name}`);selectedCustom=custom;agentMode=custom.mode==='subagent'?'build':custom.mode;ui?.setMode(agentMode);output(`custom agent: ${name}`)})
        return false
      }
      for(const a of customAgents)output(`${a.name}  ${a.mode}  ${a.description}`);return false
    }
    if(input==='/commands'){for(const c of customCommands)output(`/${c.name}  ${c.description}`);return false}
    if(input.startsWith('/task-log ')){for(const e of await tasks.history(input.slice(10).trim()))output(`${e.seq} ${new Date(e.ts).toISOString()} ${e.type} ${JSON.stringify(e.data).slice(0,500)}`);return false}
    if(input==='/plan'||input==='/build'||input==='/explore'){agentMode=input.slice(1);ui?.setMode(agentMode);output(`agent mode: ${agentMode}`);return false}
    if(input.startsWith('/agent ')){const m=input.slice(7).trim();if(['build','plan','explore'].includes(m)){agentMode=m;selectedCustom=undefined;ui?.setMode(agentMode);output(`agent mode: ${agentMode}`);return false}const custom=customAgents.find(a=>a.name===m);if(!custom)throw new Error(`Unknown agent: ${m}`);agentMode=m;selectedCustom=custom;ui?.setMode(agentMode);output(`custom agent: ${m}`);return false}
    if(input==='/model'){output(`${provider.model} (${provider.id}) @ ${providerCfg.baseUrl}`);return false}
    if(input==='/models catalog' || input.startsWith('/models catalog ')){
      const args=input.slice('/models catalog'.length).trim().split(/\s+/).filter(Boolean)
      const refresh=args.includes('--refresh')
      const filtered=args.filter(value=>value!=='--refresh')
      const searchAll=(filtered[0]||'').toLowerCase()==='search'
      const providerId=searchAll?undefined:filtered[0]
      const query=searchAll?filtered.slice(1).join(' '):filtered.slice(providerId?1:0).join(' ')
      const result=await getPublicProviderCatalog({...(providerId?{providerId}:{}),...(query?{query}:{}),refresh,limit:50})
      output(`models.dev · ${result.total} ${providerId?'models':'providers'} · ${result.cacheStatus}${result.stale?' [stale]':''}${result.warning?` · ${result.warning}`:''}`)
      if(providerId){for(const model of result.models||[]){const caps=Object.entries(model.capabilities||{}).filter(([,enabled])=>enabled===true).map(([name])=>name);output(`  ${model.id} · ${model.name}${model.contextWindow?` · context ${model.contextWindow.toLocaleString()}`:''}${model.outputTokens?` · output ${model.outputTokens.toLocaleString()}`:''}${caps.length?` · ${caps.join(', ')}`:''}${model.matchingAdapterId?` · candidate ${model.matchingAdapterId}`:' · no mapped adapter'}`)}}
      else{for(const providerItem of result.providers||[])output(`  ${providerItem.id} · ${providerItem.name} · ${providerItem.modelCount} models · ${providerItem.matchingModelCount} candidate matches${providerItem.matchingAdapterId?` · ${providerItem.matchingAdapterId}`:''}`)}
      output('Public catalogue metadata only; it does not register a provider or change the selected model.')
      return false
    }
    if(input==='/provider' || input==='/connect' || input.startsWith('/connect ') || /^\/provider\s+connect(?:\s|$)/i.test(input)){
      const commandArgs=input.startsWith('/connect')?input.slice('/connect'.length).trim().split(/\s+/).filter(Boolean):input.replace(/^\/provider\s+connect/i,'').trim().split(/\s+/).filter(Boolean)
      if(input==='/provider'){if(interactive && ui){await ui.openProviderManager(providerManagerCallbacks as any);return false}}
      else{await runStandaloneProviderConnect(commandArgs);return false}
      const names=Object.keys(cfg.providers||{})
      const lines=[`active: ${providerCfg.provider||provider.id} · ${providerCfg.model||'unconfigured'} @ ${providerCfg.baseUrl}`]
      if(names.length) lines.push(...names.map(n=>{const profile=(cfg.providers||{})[n] as any;return `${n} :: ${profile?.model||'unconfigured'} @ ${profile?.baseUrl||''}`}))
      else lines.push('no configured provider profiles. Use /provider or /connect in an interactive terminal to add one.')
      output(lines.join('\n'));return false
    }
    const switchSession = async (child:any, messagePrefix:string) => {
      if(activeTurnPromise || processingQueue) throw new Error('Cannot switch sessions while an agent turn is active')
      editingQueuedId=undefined
      session=child
      const loaded=await store.load(child.id)
      messages=loaded.messages
      usageTelemetry.latest=latestProviderUsageFromEvents(loaded.events)
      await runtimeQueue.recoverStaleExecuting(session.id)
      const latest=[...loaded.events].reverse().find((e:any)=>e.type==='todo')
      todoState.splice(0,todoState.length,...(Array.isArray(latest?.data?.items)?activeTodoItems(latest.data.items):[]))
      ui?.clearConversation(); ui?.hydrate(messages); ui?.setContextUsage(estimateMessagesTokens(messages), contextLimitsFor(provider,cfg).contextWindow, true)
      await syncQueue()
      output(`${messagePrefix} ${child.id}`)
    }
    if(input==='/fork'){const child=await store.fork(session.id,messages.length);await switchSession(child,'forked');return false}
    if(input.startsWith('/fork checkpoint ')){const checkpointId=input.slice('/fork checkpoint '.length).trim();if(!checkpointId)throw new Error('Usage: /fork checkpoint <checkpoint-id>');const child=await store.forkFromCheckpoint(session.id,checkpointId);await switchSession(child,`forked from checkpoint ${checkpointId}`);return false}
    if(input.startsWith('/fork ')){const n=Number(input.slice(6).trim());const child=await store.fork(session.id,Number.isFinite(n)?n:messages.length);await switchSession(child,'forked');return false}
    if(input.startsWith('/branch ')){
      const args=input.slice('/branch '.length).trim().split(/\s+/).filter(Boolean)
      const checkpointId=args.find(x=>!x.startsWith('--'))
      if(!checkpointId)throw new Error('Usage: /branch <checkpoint-id> [--restore]')
      const child=await store.forkFromCheckpoint(session.id,checkpointId,{restoreWorkspace:args.includes('--restore')})
      await switchSession(child,`branched from checkpoint ${checkpointId}${args.includes('--restore')?' · workspace restored':' · workspace unchanged'}`)
      return false
    }
    if(input==='/status'){
      const limits=contextLimitsFor(provider,cfg)
      const caps=resolveModelCapabilities(providerCfg)
      const diag=typeof (provider as Partial<ProviderRouter>).diagnostics==='function'?(provider as ProviderRouter).diagnostics():undefined
      const enabledCaps=Object.entries(caps.capabilities).filter(([,v])=>v===true).map(([k])=>k)
      const lock=store.stateLockDiagnostics()
      output([
        `Session ${session.id} · ${providerCfg.provider||provider.id}:${providerCfg.model||provider.model}`,
        `Adapter: ${providerCfg.adapterId||provider.adapterId||providerCfg.provider||provider.id}${providerCfg.protocol||provider.protocol?` (${providerCfg.protocol||provider.protocol})`:''} · auth=${describeCredentialSource(providerCfg)}`,
        `Limits: context ${limits.contextWindow.toLocaleString()} (${limits.contextSource}) · output ${limits.maxOutputTokens.toLocaleString()} (${limits.outputSource})`,
        `Capabilities (${caps.provenance.source}): ${enabledCaps.length?enabledCaps.join(', '):'none'}`,
        ...(diag?[`Routing: fallbacks=${diag.fallbacks} · errors=${diag.errors}${diag.lastError?` · lastError=${diag.lastError.category}`:''}`]:[]),
        `Locks: acquisitions=${lock.acquisitions} · contentions=${lock.contentions} · timeouts=${lock.timeouts}`,
      ].join('\n'))
      return false
    }
    if(input==='/memory' || input.startsWith('/memory ')){
      const rest=input.slice(7).trim()
      const parts=rest.split(/\s+/).filter(Boolean)
      const action=(parts[0]||'list').toLowerCase()
      const store=new ProjectKnowledgeStore(cwd)
      if(action==='list'){
        const records=await store.list({includeStale:true,includeInvalidated:parts.includes('--all')})
        if(!records.length) output('No durable project knowledge records stored in this workspace.')
        else output(records.map(rec=>`${rec.id} · ${rec.kind} · ${rec.status} · ${rec.title}${rec.tags.length?` [${rec.tags.join(', ')}]`:''}`).join('\n'))
        return false
      }
      if(action==='check'){
        const report=await store.checkInvalidations()
        if(!report.markedStale.length) output(`Checked ${report.checked} knowledge records: all active records are fresh.`)
        else output(`Checked ${report.checked} records; marked ${report.markedStale.length} stale:\n`+report.markedStale.map(item=>`- ${item.id} (${item.trigger}): ${item.reason}`).join('\n'))
        return false
      }
      if(action==='derived'){
        const facts=await store.collectDerivedRepoFacts()
        if(!facts.length) output('No repository-derived instruction facts found.')
        else output(facts.map(fact=>`[repo-derived · ${fact.scope}] ${fact.sourcePath} (${fact.sha256.slice(0,12)})`).join('\n'))
        return false
      }
      if(action==='export'){
        const target=parts[1]
        if(!target) throw new Error('Usage: /memory export <file.json>')
        const resolved=path.resolve(cwd, target)
        const bundle=await store.exportKnowledge({includeInvalidated:parts.includes('--all')})
        await fs.mkdir(path.dirname(resolved),{recursive:true})
        await fs.writeFile(resolved, `${JSON.stringify(bundle,null,2)}\n`, { encoding: 'utf8', mode: 0o600 })
        output(`Exported ${bundle.recordCount} durable knowledge records to ${path.relative(cwd, resolved) || target} (checksum ${bundle.checksum.slice(0,12)}).`)
        return false
      }
      if(action==='import'){
        const target=parts.find((p,i)=>i>0 && !p.startsWith('--'))
        if(!target) throw new Error('Usage: /memory import <file.json> [--dry-run] [--replace]')
        const resolved=path.resolve(cwd, target)
        const bundle=JSON.parse(await fs.readFile(resolved,'utf8'))
        const result=await store.importKnowledge(bundle,{dryRun:parts.includes('--dry-run'),mode:parts.includes('--replace')?'replace':'merge',actor:'cli'})
        output(`${result.dryRun?'[DRY RUN] ':''}Import (${result.mode}): +${result.added.length} added, ~${result.updated.length} updated, =${result.unchanged.length} unchanged, -${result.removed.length} removed (total=${result.totalAfter})${result.backupId?` · backup=${result.backupId}`:''}`)
        return false
      }
      if(action==='backups'){
        const backups=await store.listBackups()
        if(!backups.length) output('No knowledge import backups available.')
        else output(backups.map(b=>`${b.backupId} · ${b.recordCount} records · ${b.reason}`).join('\n'))
        return false
      }
      if(action==='rollback'){
        const backupId=parts[1]
        if(!backupId) throw new Error('Usage: /memory rollback <backupId>')
        const res=await store.rollbackImport(backupId)
        output(`Rolled back project knowledge to ${res.restoredBackupId} (${res.recordCount} records restored).`)
        return false
      }
      throw new Error('Usage: /memory [list|check|derived|export <file>|import <file> [--dry-run] [--replace]|backups|rollback <backupId>]')
    }
    if(input.startsWith('/provider ')){
      const rest=input.slice(10).trim()
      const parts=rest.split(/\s+/).filter(Boolean)
      const action=(parts[0]||'').toLowerCase()
      if(action==='add'){
        const parsed=parseProviderAddCommand(rest.replace(/^add\s*/i,''))
        const draftWithKey=parsed.apiKey?{...parsed.draft,apiKey:parsed.apiKey}:parsed.draft
        await saveProviderProfile(cwd,draftWithKey)
        if(parsed.activate) await setActiveProviderProfile(cwd,parsed.draft.name)
        cfg=await loadConfig(cwd)
        if(parsed.activate){
          providerCfg=resolveProviderConfig(cfg)
          provider=buildProvider()
          registry.add(taskTool(provider,store,registry,tasks,provider.config))
          registry.add(backgroundAgentTool(tasks,provider,providerCfg))
          registry.add(parallelAgentTool(tasks,provider,providerCfg))
          ui?.setModel(providerCfg.model,parsed.draft.name)
        }
        output(`Saved provider profile ${parsed.draft.name} (${parsed.draft.provider} · ${parsed.draft.model})${parsed.activate?' · active':''}.`)
        return false
      }
      if(action==='list'){
        const snapshot=await listProviderProfiles(cwd, cfg)
        if(!snapshot.profiles.length) output('No saved provider profiles. Use /provider in an interactive terminal to add one.')
        else output(snapshot.profiles.map(item=>`${item.name}${item.name===snapshot.activeName?' ← active':''} · ${item.providerId||item.provider}/${item.adapterId||item.provider} · ${item.model||'(unset)'} · auth=${item.authMethod||'default'}`).join('\n'))
        return false
      }
      if(action==='status'){
        const limits=contextLimitsFor(provider,cfg)
        const caps=resolveModelCapabilities(providerCfg)
        const diag=typeof (provider as Partial<ProviderRouter>).diagnostics==='function'?(provider as ProviderRouter).diagnostics():undefined
        const enabledCaps=Object.entries(caps.capabilities).filter(([,v])=>v===true).map(([k])=>k)
        output([
          `Active: ${providerCfg.providerId||providerCfg.provider||provider.id} · model=${providerCfg.model||provider.model} · adapter=${providerCfg.adapterId||provider.adapterId||providerCfg.provider||provider.id}`,
          `Auth: ${describeCredentialSource(providerCfg)}${providerCfg.accountId?` · account=${providerCfg.accountId}`:''}`,
          `Limits: context ${limits.contextWindow.toLocaleString()} (${limits.contextSource}) · output ${limits.maxOutputTokens.toLocaleString()} (${limits.outputSource})`,
          `Capabilities (${caps.provenance.source}): ${enabledCaps.length?enabledCaps.join(', '):'none'}`,
          ...(diag?[`Routing: fallbacks=${diag.fallbacks} · errors=${diag.errors}${diag.lastError?` · lastError=${diag.lastError.category} (${diag.lastError.reason})`:''}`]:[]),
        ].join('\n'))
        return false
      }
      if(action==='remove' || action==='rm'){
        const target=parts.slice(1).join(' ').trim()
        if(!target) throw new Error('Usage: /provider remove <profile>')
        await removeProviderProfile(target, cwd)
        output(`Removed provider profile ${target}.`)
        return false
      }
      if(action==='test'){
        const target=parts.slice(1).join(' ').trim()
        const targetCfg=target?cfg.providers?.[target]:providerCfg
        if(!targetCfg) throw new Error(`Unknown provider profile: ${target}`)
        try{
          if(targetCfg.baseUrl) validateProviderEndpoint(targetCfg.baseUrl)
          const resolved={...targetCfg,apiKey:targetCfg.apiKey||process.env[targetCfg.apiKeyEnv||'']}
          const instance=createProvider(resolved)
          if(instance.listModels){
            const discovered=await instance.listModels(new AbortController().signal)
            output(`Provider ${target||resolved.provider} OK · ${discovered.length} models discovered`)
          } else {
            output(`Provider ${target||resolved.provider} config & adapter valid (model discovery not supported by adapter).`)
          }
        }catch(error){
          const classified=classifyProviderError(error)
          throw new Error(`Provider test failed (${classified.category}): ${classified.reason}`)
        }
        return false
      }
      const name=action==='use'?parts.slice(1).join(' ').trim():rest
      if(!name) throw new Error('Usage: /provider [list|add <name> --provider <id> --model <m> [--url <u>|--account-id <id>] [--api-key <k>|--api-key-env <E>] [--header K:V] [--use]|use <name>|remove <name>|status|test [name]|connect [profile] [method]]')
      const p=cfg.providers?.[name]
      if(!p) throw new Error(`Unknown provider profile: ${name}`)
      providerCfg={...p,apiKey:p.apiKey||process.env[p.apiKeyEnv||'']}
      provider=buildProvider()
      registry.add(taskTool(provider,store,registry,tasks,provider.config))
      registry.add(backgroundAgentTool(tasks,provider,providerCfg))
      registry.add(parallelAgentTool(tasks,provider,providerCfg))
      ui?.setModel(providerCfg.model,name)
      output(`provider switched to ${name}`)
      return false
    }
    if(input==='/plugins' || input.startsWith('/plugins ')){
      if(!ui) {output('plugin manager is only available in interactive mode','warn');return false}
      const parts=input.slice('/plugins'.length).trim().split(/\s+/).filter(Boolean)
      const first=(parts[0]||'').toLowerCase()
      const modeMap:Record<string,PluginManagerMode>={plugins:'plugins',marketplaces:'marketplaces',marketplace:'marketplaces',skills:'skills',discover:'discover',popular:'discover',mcp:'mcp'}
      const mode:PluginManagerMode=modeMap[first]||'plugins'
      const query=modeMap[first]?parts.slice(1).join(' '):parts.join(' ')
      await ui.openPluginManager(pluginManagerCallbacks,mode,query)
      return false
    }
    if(input==='/marketplace-auto-update' || input.startsWith('/marketplace-auto-update ')){
      const parts=input.slice('/marketplace-auto-update'.length).trim().split(/\s+/).filter(Boolean)
      const name=parts[0]||''
      if(!name) throw new Error('Usage: /marketplace-auto-update <name> [on|off]')
      if(parts.length===1){ output(`${name}: auto-update ${await getMarketplaceAutoUpdate(name) ? 'on' : 'off'}`); return false }
      const value=parts[1].toLowerCase()
      if(value!=='on'&&value!=='off') throw new Error('Usage: /marketplace-auto-update <name> [on|off]')
      const enabled=await setMarketplaceAutoUpdate(name,value==='on')
      output(`${name}: auto-update ${enabled ? 'on' : 'off'}`)
      return false
    }
    if(input==='/marketplace' || input.startsWith('/marketplace ')){if(!ui){output('marketplace browser is only available in interactive mode','warn');return false} const query=input.slice('/marketplace'.length).trim(); await ui.openPluginManager(pluginManagerCallbacks,'marketplaces',query); return false}
    if(input==='/skill-registry' || input.startsWith('/skill-registry ')){
      const parts=input.slice('/skill-registry'.length).trim().split(/\s+/).filter(Boolean)
      const action=parts.shift()||'list'
      if(action==='list'){
        const registries=await listSkillRegistries()
        output(registries.length ? registries.map(r=>`${r.id}  ${r.url}${r.stale?'  [stale]':''}${r.error?`  [${r.error}]`:''}`).join('\n') : 'no skill registries configured')
        return false
      }
      if(action==='add'){
        const id=parts.shift()||''; const url=parts.shift()||''; const revocationsUrl=parts.shift()
        if(!id||!url) throw new Error('Usage: /skill-registry add <id> <registry.json URL> [revocations.json URL]')
        await addSkillRegistry(id,url,revocationsUrl?{revocationsUrl}:{}); output(`skill registry added: ${id}`); return false
      }
      if(action==='remove' || action==='rm'){
        const id=parts.shift()||''; if(!id) throw new Error('Usage: /skill-registry remove <id>'); await removeSkillRegistry(id); output(`skill registry removed: ${id}`); return false
      }
      if(action==='refresh'){
        const id=parts.shift()||''; if(!id) throw new Error('Usage: /skill-registry refresh <id>')
        const result=await refreshSkillRegistry(id); output(`${id}: ${result.fromCache?'offline cache':'refreshed'}${result.stale?' [stale]':''} · ${result.document.skills.length} skills`); return false
      }
      if(action==='search'){
        const id=parts.shift()||''; const query=parts.join(' '); if(!id) throw new Error('Usage: /skill-registry search <id> [query]')
        const result=await listRegistrySkills(id,{query,allowStale:true}); output(result.skills.length ? result.skills.map(skill=>`${skill.id}@${skill.version}  ${skill.trust}  ${skill.description}`).join('\n') : 'no matching registry skills'); return false
      }
      if(action==='install'){
        const id=parts.shift()||''; const skillId=parts.shift()||''; const confirmed=parts.includes('--yes')||parts.includes('--confirm'); const allowStale=parts.includes('--allow-stale')
        if(!id||!skillId) throw new Error('Usage: /skill-registry install <registry-id> <namespace/skill> [--yes] [--allow-stale]')
        const installed=await installSkillFromRegistry(id,skillId,{confirm:confirmed,allowStale}); output(`installed pure skill ${installed.id}@${installed.version} from ${installed.registryId} (no plugin permissions granted)`); return false
      }
      if(action==='installed'){
        const installed=await listInstalledRegistrySkills(); output(installed.length ? installed.map(skill=>`${skill.id}@${skill.version}  ${skill.status}  ${skill.registryId}`).join('\n') : 'no pure registry skills installed'); return false
      }
      if(action==='remove-skill' || action==='uninstall'){
        const id=parts.shift()||''; if(!id) throw new Error('Usage: /skill-registry uninstall <namespace/skill>'); await uninstallRegistrySkill(id); output(`uninstalled pure skill: ${id}`); return false
      }
      throw new Error('Usage: /skill-registry [list|add|remove|refresh|search|install|installed|uninstall]')
    }
    if(input==='/skills' || input.startsWith('/skills ')){
      const raw=input.slice('/skills'.length).trim()
      const sub=raw.split(/\s+/)
      if(sub[0]==='install' || sub[0]==='uninstall' || sub[0]==='remove' || sub[0]==='installed' || sub[0]==='registries'){
        if(sub[0]==='registries'){
          const registries=await listSkillRegistries(); output(registries.length ? registries.map(r=>`${r.id}  ${r.url}`).join('\n') : 'no skill registries configured'); return false
        }
        if(sub[0]==='installed'){const installed=await listInstalledRegistrySkills(); output(installed.length ? installed.map(skill=>`${skill.id}@${skill.version}  ${skill.status}  ${skill.registryId}`).join('\n') : 'no pure registry skills installed'); return false}
        const skillId=sub[1]||''
        if(!skillId) throw new Error(`Usage: /skills ${sub[0]} <namespace/skill>`)
        if(sub[0]==='install'){
          const at=skillId.indexOf('/')
          if(at<=0) throw new Error('Pure registry skill ids must be namespace/name; use /skill-registry install <registry-id> <namespace/skill>')
          const registries=await listSkillRegistries()
          const registry=registries.find(r=>r.id===skillId.slice(0,at).toLowerCase())
          if(!registry) throw new Error(`No configured skill registry matches namespace '${skillId.slice(0,at)}'`)
          const installed=await installSkillFromRegistry(registry.id,skillId,{confirm:sub.includes('--yes')||sub.includes('--confirm'),allowStale:sub.includes('--allow-stale')}); output(`installed pure skill ${installed.id}@${installed.version} from ${installed.registryId} (no plugin permissions granted)`); return false
        }
        await uninstallRegistrySkill(skillId); output(`uninstalled pure skill: ${skillId}`); return false
      }
      if(!ui){const descriptors=await listSkillDescriptors(cwd);for(const skill of descriptors)output(`${skill.id}  ${skill.description}`);return false}
      await ui.openPluginManager(pluginManagerCallbacks,'skills',raw); return false
    }
    if(input==='/doctor' || input.startsWith('/doctor ')){const args=input.slice('/doctor'.length).trim().split(/\s+/).filter(Boolean);const d=await doctor(cwd);if(args.includes('--json')){output(JSON.stringify(d,null,2));return false} for(const group of ['environment','configuration','migration','marketplaces','plugins','skills','storage']){const rows=d.checks.filter(item=>item.group===group);if(!rows.length)continue;output(`\n${group.toUpperCase()}`);for(const item of rows){const mark=item.status==='ok'?'✓':item.status==='warn'?'!':'✗';output(`${mark} ${item.label}: ${item.value}${item.detail?` · ${item.detail}`:''}`);if(item.remediation)output(`  → ${item.remediation}`)}} output(`\ndoctor: ${d.counts.ok} ok · ${d.counts.warn} warnings · ${d.counts.error} errors`);return false}
    if(input==='/permissions'){output(`approvals=${cfg.approvals}`);if(cfg.permissionRules?.length)for(const r of cfg.permissionRules)output(`${r.decision} ${r.tool}${r.pattern?`  ${r.pattern}`:''}`);return false}
    if(input==='/usage'){
      const history=await store.load(session.id)
      const usage=aggregateProviderUsageEvents(history.events)
      if(!usage.requests){output('no provider usage history recorded for this session');return false}
      output(formatProviderUsageAggregate(usage))
      return false
    }
    if(input==='/context'){
      const role=agentMode==='plan'?'planning':agentMode==='build'?'building':agentMode==='explore'?'default':'default'
      const latestPrompt=[...messages].reverse().find((message:any)=>message.role==='user'&&typeof message.content==='string')?.content || ''
      const limits=contextLimitsFor(provider,cfg,role,latestPrompt,messages.length)
      const budget=createContextBudget({maxContextTokens:limits.contextWindow,maxOutputTokens:limits.maxOutputTokens,threshold:cfg.compactionThreshold,reserveTokens:cfg.contextReserveTokens,recentTokens:cfg.contextRecentTokens})
      const accounting=accountContext(messages,registry.schemas() as any)
      const repoBudget=repositoryBudgetFor(provider,cfg,role,repositoryMap.files.length,latestPrompt,messages.length)
      const activeConfig=provider.getActiveConfig?.()||provider.config
      let endpoint='unknown'
      try { const parsed=new URL(activeConfig?.baseUrl||''); endpoint=`${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/$/,'')}` } catch {}
      const percentage=limits.contextWindow?Math.round(accounting.total/limits.contextWindow*100):0
      const limitNote=limits.contextSource==='user-config'
        ? '\nlimit note: an explicit maxContextTokens / TERMAGENT_CONTEXT_WINDOW override is capping this route; remove it to use provider/model metadata'
        : limits.contextSource==='conservative-fallback'
          ? '\nlimit note: this route has no verified context-window metadata; the 128,000-token conservative fallback is being used'
          : ''
      const lastUsage=usageTelemetry.latest
      const contextHistory=await store.load(session.id)
      const latestCompaction=[...contextHistory.events].reverse().find((event:any)=>event.type==='compaction' && event.data?.reason==='estimated-request-footprint-exceeded-budget' && event.data?.after)
      const compactData=latestCompaction?.data
      const compactionLine=compactData
        ? `\nlast automatic compaction: ${compactData.method||'unknown method'} · trigger ${compactData.trigger||'unknown'} · ${Number(compactData.before?.estimatedRequestTokens||0).toLocaleString()} → ${Number(compactData.after?.estimatedRequestTokens||0).toLocaleString()} tokens · ${Number(compactData.after?.headroomTokens||0).toLocaleString()} headroom · ${Number(compactData.removedMessages||0)} messages removed · ${Number(compactData.prunedToolResults||0)} tool results pruned · ${Number(compactData.retainedMessages||0)} messages retained · ${new Date(latestCompaction.ts).toLocaleString()}`
        : ''
      const usageLine=lastUsage
        ? `\nlast provider report: ${lastUsage.provider}/${lastUsage.model} · input ${lastUsage.inputTokens.toLocaleString()} (${lastUsage.nonCachedInputTokens.toLocaleString()} uncached + ${(lastUsage.cacheReadTokens||0).toLocaleString()} read-cache + ${(lastUsage.cacheWriteTokens||0).toLocaleString()} write-cache) · output ${lastUsage.outputTokens.toLocaleString()}${lastUsage.reasoningTokens!==undefined?` (${lastUsage.reasoningTokens.toLocaleString()} reasoning)`:''} ${lastUsage.toolUsePromptTokens!==undefined?` · tool-use input ${lastUsage.toolUsePromptTokens.toLocaleString()}`:''}${lastUsage.contextTokens!==undefined?` · final request context ${lastUsage.contextTokens.toLocaleString()}`:''} · total ${lastUsage.totalTokens.toLocaleString()} · estimator ${lastUsage.estimateInputTokens.toLocaleString()}${lastUsage.driftPercent!==undefined?` · drift ${lastUsage.driftPercent>0?'+':''}${lastUsage.driftPercent}%`:''}${formatUsageModalities(lastUsage.modalityTokens)}${lastUsage.estimated?' · provider usage unavailable; estimate only':''}${lastUsage.recordedAt?` · recorded ${new Date(lastUsage.recordedAt).toLocaleString()}`:''}`
        : '\nlast provider report: no completed request usage in this process yet'
      output(`model: ${limits.provider}/${limits.model}\nendpoint: ${endpoint}\ncontext window: ${limits.contextWindow.toLocaleString()} tokens (${limits.contextSource})\noutput reserve: ${limits.maxOutputTokens.toLocaleString()} tokens (${limits.outputSource})\nrequest estimate: ${accounting.total.toLocaleString()} tokens (${percentage}%)\nusable before compaction: ${budget.usableTokens.toLocaleString()}\nremaining usable: ${Math.max(0,budget.usableTokens-accounting.total).toLocaleString()}\ncompaction threshold: ${(budget.threshold*100).toFixed(0)}% · target after compaction: ${budget.compactTargetTokens.toLocaleString()}\nrecent-turn retention target: ${budget.recentTokens.toLocaleString()}\nmessages: ${messages.length} · tool results: ${messages.filter((m:any)=>m.role==='tool').length}\ntool schemas: ${accounting.toolDefinitions} · tool calls: ${accounting.toolCalls} · tool results: ${accounting.toolResults}\ninstructions: ${accounting.instructions} · repository: ${accounting.repository} · system/other: ${accounting.systemNotices+accounting.other}\nskill descriptors: ${accounting.skillDescriptors} · loaded skills: ${accounting.loadedSkills}\nsummaries: ${accounting.summaries} · multimodal: ${accounting.multimodal}\nrepository budgets: map ${repoBudget.mapTokens.toLocaleString()} tokens / ${repoBudget.mapPaths} paths · retrieval ${repoBudget.retrievalTokens.toLocaleString()} tokens / ${repoBudget.retrievalFiles} files / ${repoBudget.retrievalBytes.toLocaleString()} bytes\nestimator: conservative character/token heuristic; compare with provider-reported prompt usage in the live meter${usageLine}${compactionLine}${limitNote}`)
      return false
    }
    if(input==='/thinking'){if(ui) ui.openReasoningView(); else output('reasoning inspection is only available in interactive mode');return false}
    if(input==='/repomap'||input.startsWith('/repomap ')){
      const parts=input.slice(8).trim().split(/\s+/).filter(Boolean)
      const role=agentMode==='plan'?'planning':agentMode==='build'?'building':'default'
      const repoBudget=repositoryBudgetFor(provider,cfg,role,repositoryMap.files.length)
      let tokens=repoBudget.mapTokens
      const focusFiles:string[]=[];const focusSymbols:string[]=[];let stats=false;let invalidate=false
      for(let i=0;i<parts.length;i++){const part=parts[i];if(part==='--tokens')tokens=Number(parts[++i]||tokens);else if(part==='--focus')focusFiles.push(parts[++i]||'');else if(part==='--focus-symbols')focusSymbols.push(parts[++i]||'');else if(part==='--stats')stats=true;else if(part==='--invalidate')invalidate=true}
      if(invalidate)await invalidateRepositoryCache(cwd)
      repositoryMap=await buildRepositoryMap(cwd)
      output(formatRepositoryMap(repositoryMap,repoBudget.mapPaths,Math.max(256,Math.min(tokens||repoBudget.mapTokens,64_000)),{focusFiles,focusSymbols}))
      if(stats)output(`cache: ${repositoryMap.cache.hit} reused, ${repositoryMap.cache.miss} parsed\nfiles: ${repositoryMap.files.length}\nsymbols: ${repositoryMap.files.reduce((n,f)=>n+f.symbols.length,0)}\nedges: ${repositoryMap.edges.length}\nauto budget: ${repoBudget.mapTokens} tokens / ${repoBudget.mapPaths} paths`)
      return false
    }
    if(input==='/undo'){const result=await store.undo(session.id,cwd);messages=result.messages;ui?.clearConversation();ui?.hydrate(messages);output(`undid turn ${result.turn.id}`);return false}
    if(input==='/redo'){const result=await store.redo(session.id,cwd);messages=result.messages;ui?.clearConversation();ui?.hydrate(messages);output(`redid turn ${result.turn.id}`);return false}
    if(input==='/sessions'){const sessions=await store.list();if(interactive){if(!sessions.length){output('no saved sessions','warn');return false}editor.openCommandPalette(sessions.map((s:any)=>`/resume ${s.id} · ${s.model} · ${s.cwd}`), async(value)=>{const id=String(value).match(/^\/resume\s+(\S+)/)?.[1];if(id)await resumeSession(id)});return false}for(const s of sessions)output(`${s.id}  ${s.model}  ${s.cwd}`);return false}
    if(input==='/checkpoints'){
      const checkpoints=await store.listCheckpoints(session.id)
      if(!checkpoints.length){output('no checkpoints','warn');return false}
      for(const c of checkpoints) output(`${c.id}  ${new Date(c.ts).toISOString()}  ${c.messageCount} messages  ${c.label||'manual'}${c.snapshotId?'  · snapshot '+String(c.snapshotId).slice(0,12):''}`)
      return false
    }
    if(input==='/tasks'){
      const taskList=await tasks.list()
      if(interactive && taskList.length){
        editor.openCommandPalette(taskList.map(t=>`${t.id} :: ${t.status} · ${String(t.command||t.prompt||'').replace(/\s+/g,' ').slice(0,120)}`), async(value)=>{const id=String(value).split(' :: ',1)[0];const task=await tasks.get(id);output(formatTaskDetail(task));const history=await tasks.history(id);if(history.length)output(`events: ${history.length} · latest: ${history.at(-1)?.type||'unknown'}`)})
        return false
      }
      output(formatTaskList(taskList));return false
    }
    if(input.startsWith('/tasks ')){const task=await tasks.get(input.slice(7).trim());output(formatTaskDetail(task));if(task.output)output(`\n${task.output}`);return false}
    if(input.startsWith('/cancel ')){output((await tasks.cancel(input.slice(8).trim())).status);return false}
    if(input==='/diff'){const diff=await renderGitDiff(cwd,{color:false,maxBytes:cfg.maxOutputBytes});if(ui){ui.openWorkingTreeDiff(diff,'Working tree')}else{output(diff.text);if(diff.files.length)output(`\n${diff.files.map(f=>`${f.path}  +${f.additions} -${f.deletions}${f.binary?' · binary':''}`).join('\n')}`)}return false}
    if(input==='/clear'){messages=[];ui?.clearConversation();output('conversation cleared for this session');return false}
    if(input==='/skill' || input.startsWith('/skill ')){
      const match = input.match(/^\/skill\s+(\S+)(?:\s+([\s\S]*))?$/)
      const skillId = match?.[1] || ''
      if (!skillId) throw new Error('Usage: /skill <skill-id> [task arguments]')
      await executeExplicitSkill(skillId, match?.[2] || '')
      return false
    }
    if(input==='/compact'){const compactLimits=contextLimitsFor(provider,cfg,agentMode==='plan'?'planning':agentMode==='build'?'building':'default',[...messages].reverse().find((message:any)=>message.role==='user')?.content||'',messages.length);const c=compactMessages(messages,compactLimits.contextWindow,{maxOutputTokens:compactLimits.maxOutputTokens,threshold:cfg.compactionThreshold,reserveTokens:cfg.contextReserveTokens,recentTokens:cfg.contextRecentTokens});messages.splice(0,messages.length,...c.messages);if(c.removed){const loaded=await store.load(session.id);const prior=await store.latestContextCheckpoint(session.id);const activeTurn=[...loaded.events].reverse().find((e:any)=>e.type==='turn'&&e.data?.status==='committed')?.data;const epoch=Number(prior?.epoch||0)+1;const summaryRevision=Number(prior?.summaryRevision||0)+1;const id=crypto.randomBytes(8).toString('hex');const machine={...(prior?.machineState||{}),version:1,sessionId:session.id,turnId:activeTurn?.id,epoch,checkpointId:id,sourceEventCount:loaded.events.length,projectionHash:projectionHash(messages),summaryRevision,createdAt:Date.now()};await store.append(session.id,{type:'compaction',ts:Date.now(),data:{removed:c.removed,tokens:c.budget.usableTokens,summary:c.summary,budget:c.budget,manual:true,stage:'full-compaction',epoch,summaryRevision}});await store.saveContextCheckpoint(session.id,{version:1,id,sessionId:session.id,turnId:activeTurn?.id,epoch,sourceEventCount:loaded.events.length,projectionHash:machine.projectionHash,summaryRevision,summary:c.summary,messages:messages.filter(m=>m.role!=='system'),machineState:machine,stage:'full-compaction',createdAt:Date.now()});}output(c.removed?`context compacted (${c.removed} messages removed from active context)`:'context already within budget');return false}
    if(input==='/checkpoint'){const cp=await store.checkpoint(session.id,messages,{agent:agentMode,provider:provider.id,model:provider.model});output(`checkpoint saved: ${cp.id}`);return false}
    if(input.startsWith('/resume ')){await resumeSession(input.slice(8).trim());return false}
    if(input.startsWith('/restore ')){const parts=input.slice(9).trim().split(/\s+/);const checkpointId=parts[0];if(!checkpointId)throw new Error('Usage: /restore <checkpoint-id>');const restored=await store.restoreCheckpoint(session.id,checkpointId);messages=restored.messages;ui?.clearConversation();ui?.hydrate(messages);output(`restored checkpoint ${restored.checkpoint.id} · workspace restored`);return false}
    if(input.startsWith('/') && !/^\/(?:auto|goal|swarm|teamwork|review|init|worktree|home-memory|btw)(?:\s|$)/.test(input)){
      const commandText=input.slice(1)
      const commandMatch=/^(\S+)(?:\s+([\s\S]*))?$/.exec(commandText)
      const commandName=commandMatch?.[1]?.toLowerCase()
      const rawCommandArgs=commandMatch?.[2]??''
      const commandArgs=parseSkillArguments(rawCommandArgs)
      const cmd=customCommands.find(c=>c.name.toLowerCase()===commandName)
      if(cmd){
        if(cmd.skillId){await executeExplicitSkill(cmd.skillId,rawCommandArgs);return false}
        clearCompletedTodoState();ui?.setStatus('working…');let rendered:string;if(cmd.mcpPrompt){const definition=cmd.mcpPrompt.arguments; if(commandArgs.length>definition.length)throw new Error(`Usage: /${cmd.name}${cmd.argumentHint?` ${cmd.argumentHint}`:''}`);const promptArgs:Record<string,string>=Object.create(null);for(let index=0;index<definition.length;index++){const argument=definition[index]!;const value=commandArgs[index];if(value===undefined){if(argument.required)throw new Error(`Missing required MCP prompt argument: ${argument.name}`);continue}promptArgs[argument.name]=value}rendered=await mcp.executePromptCommand(cmd.mcpPrompt.server,cmd.mcpPrompt.promptName,promptArgs)}else{rendered=await interpolateCommandTemplate(cmd.template,commandArgs,cwd,cfg.maxOutputBytes||12000,cmd.baseDir,async(command)=>{const shellContext={sessionID:session.id,agent:agentMode,cwd,abort:new AbortController().signal,toolCallId:crypto.randomUUID()};const result=await registry.execute('bash',{command},shellContext);return result.output})}const agentName=cmd.agent||agentMode;const custom=customAgents.find(a=>a.name===agentName);const prompt=custom?`${custom.prompt}\n\nUSER COMMAND:\n${rendered}`:rendered;const mode=custom?.mode==='subagent'?'build':(['build','plan','explore'].includes(agentName)?agentName:'build');const requestProvider=selectRequestProvider(custom,prompt,mode,cmd.model);const requestRole=mode==='plan'?'planning':mode==='build'?'building':'default';const commandRepoBudget=repositoryBudgetFor(requestProvider,cfg,requestRole,repositoryMap.files.length,prompt,messages.length+1);await providerRun(requestProvider,registry,store,session,messages,cwd,instructions,formatRepositoryMap(repositoryMap,commandRepoBudget.mapPaths,commandRepoBudget.mapTokens),prompt,cfg,'(automatic skill discovery is performed by the agent)',false,mode,custom,ui,requestQuestion,undefined,cmd.allowedTools,hookManager,usageTelemetry,tasks,lspRuntime?.documents);repositoryMap=await buildRepositoryMap(cwd);return false}
    }
    if(input==='/btw' || input.startsWith('/btw ')){
      const sideStore=(globalThis as any).__termagentSideThreads ?? ((globalThis as any).__termagentSideThreads=new Map<string,SideThreadEntry[]>())
      const question=input.slice(4).trim()
      const history:SideThreadEntry[]=sideStore.get(session.id)||[]
      if(!question){
        output(history.length?history.map(e=>`[btw] Q: ${e.question}\n      A: ${e.answer}`).join('\n'):'No /btw side questions yet. Usage: /btw <question> | clear')
        return false
      }
      if(question.toLowerCase()==='clear'){
        sideStore.delete(session.id)
        output('Side thread cleared.')
        return false
      }
      const sideProvider=selectRequestProvider(undefined,question,'explore',undefined,false)
      const sideBudget=repositoryBudgetFor(sideProvider,cfg,'default',repositoryMap.files.length,question,messages.length+1)
      const repoHint=formatRepositoryMap(repositoryMap,sideBudget.mapPaths,Math.min(2_000,sideBudget.mapTokens))
      const retrieved=await retrieveContext(repositoryMap,question,{maxFiles:Math.min(6,sideBudget.retrievalFiles),maxBytes:Math.min(16_000,sideBudget.retrievalBytes),maxTokens:Math.min(4_000,sideBudget.retrievalTokens),maxFileBytes:Math.min(8_000,sideBudget.retrievalFileBytes)})
      const sideMessages:any[]=[
        ...messages.slice(-24).map(m=>({...m})),
        {role:'system',content:`${SIDE_THREAD_NOTICE}\n\nRepository hints:\n${repoHint}\n\n${retrieved}`},
        ...history.flatMap(e=>[{role:'user',content:e.question},{role:'assistant',content:e.answer}]),
        {role:'user',content:question},
      ]
      ui?.setStatus('/btw thinking…')
      let answer=''
      for await(const ev of sideProvider.stream(sideMessages,[],new AbortController().signal)){
        if(ev.type==='text') answer+=ev.delta
      }
      ui?.clearStatus()
      const entry:SideThreadEntry={id:`btw_${crypto.randomBytes(6).toString('hex')}`,question,answer:answer.trim()||'(no response)',ts:Date.now()}
      sideStore.set(session.id,[...history,entry].slice(-SIDE_THREAD_MAX_ENTRIES))
      output(`[btw] ${entry.answer}`)
      return false
    }
    if(input==='/worktree' || input.startsWith('/worktree ')){
      const wt=new WorktreeManager()
      const rest=input.slice('/worktree'.length).trim()
      const parts=rest.split(/\s+/).filter(Boolean)
      const action=(parts[0]||'list').toLowerCase()
      if(action==='list'){
        const res=await wt.list(cwd)
        output(res.entries.length?res.entries.map(e=>`${e.type}${e.managed?' [managed]':''} · ${e.branch||'(detached)'} · ${e.directory}`).join('\n'):'No git worktrees found.')
        return false
      }
      if(action==='create'){
        let name:string|undefined; let branch:string|undefined; let from:string|undefined
        for(let i=1;i<parts.length;i++){
          if(parts[i]==='--branch' && parts[i+1]){ branch=parts[++i]; continue }
          if(parts[i]==='--from' && parts[i+1]){ from=parts[++i]; continue }
          if(!parts[i]!.startsWith('--') && !name) name=parts[i]
        }
        const created=await wt.create(cwd,{name,branch,from})
        output(`Created worktree: ${created.directory}${created.branch?` (branch ${created.branch})`:''}`)
        return false
      }
      if(action==='remove' || action==='rm'){
        const force=parts.includes('--force')
        const target=parts.slice(1).find(p=>!p.startsWith('--'))
        if(!target){ output('Usage: /worktree remove <name-or-path> [--force]'); return false }
        const removed=await wt.remove(cwd,{target,force})
        output(`Removed worktree: ${removed.directory}`)
        return false
      }
      if(action==='prune'){
        const res=await wt.prune(cwd)
        output(`Pruned ${res.pruned} stale managed worktree record(s). Active worktrees: ${res.entries.length}`)
        return false
      }
      output('Usage: /worktree [list|create [name] [--branch <branch>] [--from <ref>]|remove <name-or-path> [--force]|prune]')
      return false
    }
    if(input==='/home-memory' || input.startsWith('/home-memory ')){
      const hm=new HomeMemoryStore()
      const rest=input.slice('/home-memory'.length).trim()
      const parts=rest.split(/\s+/).filter(Boolean)
      const action=(parts[0]||'status').toLowerCase()
      if(action==='status'){
        const st=await hm.status()
        output(`Home memory (${st.enabled?'enabled':'disabled'}): ${st.rootDir}\nskills: ${st.skillsDir}\nfiles: total=${st.counts.total} (memory=${st.counts.memory}, projects=${st.counts.projects}, docs=${st.counts.docs}, scripts=${st.counts.scripts})${st.state?`\nlast maintenance: ${new Date(st.state.lastRunAt).toISOString()}`:''}`)
        return false
      }
      if(action==='list'){
        const entries=await hm.list(parts[1])
        output(entries.length?entries.map(e=>`${e.relativePath} (${e.size}B)`).join('\n'):'Home memory is empty.')
        return false
      }
      if(action==='read'){
        if(!parts[1]){ output('Usage: /home-memory read <memory|docs|scripts>/<file>'); return false }
        const note=await hm.read(parts[1])
        output(`${note.relativePath}${note.truncated?' [truncated]':''}:\n${note.content}`)
        return false
      }
      if(action==='write'){
        const rel=parts[1]
        const content=rest.slice(action.length).trim().slice((rel||'').length).trim()
        if(!rel || !content){ output('Usage: /home-memory write <memory|docs|scripts>/<file> <content>'); return false }
        const saved=await hm.write(rel,content)
        output(`Saved ${saved.relativePath} (${saved.bytes}B).`)
        return false
      }
      if(action==='rm' || action==='remove' || action==='delete'){
        if(!parts[1]){ output('Usage: /home-memory rm <memory|docs|scripts>/<file>'); return false }
        const res=await hm.remove(parts[1])
        output(`Removed ${res.relativePath}.`)
        return false
      }
      if(action==='search'){
        const q=rest.slice(action.length).trim()
        if(!q){ output('Usage: /home-memory search <query>'); return false }
        const hits=await hm.search(q)
        output(hits.length?hits.map(h=>`${h.relativePath}:${h.line}: ${h.text}`).join('\n'):'No matching home-memory notes.')
        return false
      }
      if(action==='maintain'){
        const force=parts.includes('--force')
        const check=force?{due:true,state:await hm.readState()}:await hm.isMaintenanceDue()
        if(!check.due){ output((check as any).initializedWatermark?'Initialized home-memory maintenance watermark.':'Home-memory maintenance is not due yet (pass --force to run now).'); return false }
        const since=check.state?.lastRunAt??0
        const metas=await store.list()
        const inputs=[]
        for(const meta of metas.slice(0,50)){
          if(meta.updated<since && !force) continue
          const loaded=await store.load(meta.id).catch(()=>null)
          if(loaded) inputs.push({id:meta.id,title:meta.title||meta.id,cwd:meta.cwd||cwd,updatedAt:meta.updated||Date.now(),messages:loaded.messages})
        }
        const transcripts=collectMaintenanceTranscripts(inputs,force?0:since,check.state?.lastSessionId)
        if(!transcripts){ await hm.writeState({...(check.state||{}),lastRunAt:Date.now()}); output('No new conversations since the last maintenance pass.'); return false }
        const prompt=buildHomeMemoryMaintenancePrompt(hm.rootDir,hm.skillsDir,transcripts)
        await hm.writeState({...(check.state||{}),lastRunAt:Date.now()})
        clearCompletedTodoState(); ui?.setStatus('home-memory maintenance…')
        const requestProvider=selectRequestProvider(undefined,prompt,'build',undefined,false)
        const budget=repositoryBudgetFor(requestProvider,cfg,'building',repositoryMap.files.length,prompt,messages.length+1)
        await providerRun(requestProvider,registry,store,session,messages,cwd,instructions,formatRepositoryMap(repositoryMap,budget.mapPaths,budget.mapTokens),prompt,cfg,'(automatic skill discovery is performed by the agent)',false,'build',undefined,ui,requestQuestion,undefined,undefined,hookManager,usageTelemetry,tasks,lspRuntime?.documents)
        return false
      }
      output('Usage: /home-memory [status|list [scope]|read <path>|write <path> <text>|rm <path>|search <query>|maintain [--force]]')
      return false
    }
    if(input==='/goal' || input.startsWith('/goal ')){
      const goalController=new GoalController(store)
      const parsed=parseGoalCommand(input.slice(5).trim())
      if(parsed.action==='status'){ output(describeGoal(await goalController.get(session.id))); return false }
      if(parsed.action==='pause'){ const g=await goalController.pause(session.id); output(describeGoal(g)); return false }
      if(parsed.action==='clear'){ await goalController.clear(session.id); output('Goal cleared.'); return false }
      clearCompletedTodoState(); ui?.setStatus('goal starting…')
      const goalLabel=parsed.action==='start'?parsed.objective:'resume goal'
      const requestProvider=selectRequestProvider(undefined,goalLabel,'build',undefined,false)
      const goalRepoBudget=repositoryBudgetFor(requestProvider,cfg,'building',repositoryMap.files.length,goalLabel,messages.length+1)
      const repositoryOverview=formatRepositoryMap(repositoryMap,goalRepoBudget.mapPaths,goalRepoBudget.mapTokens)
      const retrieved=await retrieveContext(repositoryMap,goalLabel,{maxFiles:goalRepoBudget.retrievalFiles,maxBytes:goalRepoBudget.retrievalBytes,maxTokens:goalRepoBudget.retrievalTokens,maxFileBytes:goalRepoBudget.retrievalFileBytes,lspEvidence:lspRuntime?.documents?.retrievalEvidence(),sessionEvidence:await loadRetrievalSessionEvidence()})
      await store.checkpoint(session.id,messages,{label:'goal-start',agent:'build',provider:requestProvider.id,model:requestProvider.model}).catch(()=>{})
      const goalAbort=new AbortController()
      const goalResult=await goalController.run({
        sessionId:session.id,
        action:parsed.action,
        objective:parsed.action==='start'?parsed.objective:undefined,
        maxRounds:parsed.action==='start'?parsed.maxRounds:undefined,
        messages,
        signal:goalAbort.signal,
        provider:requestProvider,
        runTurn:async(turnPrompt)=>{
          const out=await providerRun(requestProvider,registry,store,session,messages,cwd,instructions,`${repositoryOverview}\n\n${retrieved}`,turnPrompt,cfg,'(automatic skill discovery is performed by the agent)',false,'build',undefined,ui,requestQuestion,undefined,undefined,hookManager,usageTelemetry,tasks,lspRuntime?.documents)
          if(out===undefined){ goalAbort.abort(new Error('Interrupted by user')); return '' }
          return out
        },
        listBackgroundTasks:async(sid)=>{
          const active=await tasks.childTasks(sid,undefined,{includePreviousTurns:true,limit:20})
          return active.filter(task=>task.status==='queued'||task.status==='running').map(task=>`${task.id} (${task.kind}: ${task.status})`)
        },
        onStatus:(status)=>{ ui?.setStatus(status); if(!ui) output(`[${status}]`) },
        onText:(delta)=>{ ui?.appendAssistant(delta); if(!ui) process.stdout.write(delta) },
      })
      ui?.clearStatus()
      if(goalResult.goal && goalResult.goal.status!=='active') output(describeGoal(goalResult.goal))
      repositoryMap=await buildRepositoryMap(cwd)
      return false
    }
    const orchMatch=/^\/(swarm|teamwork|review|init)(?:\s+([\s\S]*))?$/.exec(input)
    if(orchMatch){
      const orchKind=orchMatch[1] as 'swarm'|'teamwork'|'review'|'init'
      const cmd=buildOrchestrationCommand(orchKind,orchMatch[2]||'')
      clearCompletedTodoState(); ui?.setStatus(`${cmd.label}…`)
      const requestProvider=selectRequestProvider(undefined,cmd.prompt,cmd.mode,undefined,cmd.autonomous)
      const role=cmd.autonomous?'planning':cmd.mode==='plan'?'planning':cmd.mode==='build'?'building':'default'
      const orchBudget=repositoryBudgetFor(requestProvider,cfg,role,repositoryMap.files.length,cmd.prompt,messages.length+1)
      const repositoryOverview=formatRepositoryMap(repositoryMap,orchBudget.mapPaths,orchBudget.mapTokens)
      const retrieved=await retrieveContext(repositoryMap,cmd.prompt,{maxFiles:orchBudget.retrievalFiles,maxBytes:orchBudget.retrievalBytes,maxTokens:orchBudget.retrievalTokens,maxFileBytes:orchBudget.retrievalFileBytes,lspEvidence:lspRuntime?.documents?.retrievalEvidence(),sessionEvidence:await loadRetrievalSessionEvidence()})
      await providerRun(requestProvider,registry,store,session,messages,cwd,instructions,`${repositoryOverview}\n\n${retrieved}`,cmd.prompt,cfg,'(automatic skill discovery is performed by the agent)',cmd.autonomous,cmd.mode,undefined,ui,requestQuestion,undefined,undefined,hookManager,usageTelemetry,tasks,lspRuntime?.documents)
      repositoryMap=await buildRepositoryMap(cwd)
      return false
    }
    if(input==='/auto' || input.startsWith('/auto ')){const taskPrompt=input.slice(5).trim();if(!taskPrompt){output('Usage: /auto <task>');return false}clearCompletedTodoState();ui?.setStatus('working…');const requestProvider=selectRequestProvider(undefined,taskPrompt,'build',undefined,true);const taskRepoBudget=repositoryBudgetFor(requestProvider,cfg,'planning',repositoryMap.files.length,taskPrompt,messages.length+1);const repositoryOverview=formatRepositoryMap(repositoryMap,taskRepoBudget.mapPaths,taskRepoBudget.mapTokens);const retrieved=await retrieveContext(repositoryMap,taskPrompt,{maxFiles:taskRepoBudget.retrievalFiles,maxBytes:taskRepoBudget.retrievalBytes,maxTokens:taskRepoBudget.retrievalTokens,maxFileBytes:taskRepoBudget.retrievalFileBytes,lspEvidence:lspRuntime?.documents?.retrievalEvidence(),sessionEvidence:await loadRetrievalSessionEvidence()});await providerRun(requestProvider,registry,store,session,messages,cwd,instructions,`${repositoryOverview}\n\n${retrieved}`,taskPrompt,cfg,'(automatic skill discovery is performed by the agent)',true,'build',undefined,ui,requestQuestion,undefined,undefined,hookManager,usageTelemetry,tasks,lspRuntime?.documents);repositoryMap=await buildRepositoryMap(cwd);return false}
    clearCompletedTodoState()
    ui?.setStatus('working…');const requestProvider=selectRequestProvider(selectedCustom,input,agentMode);const requestRole=agentMode==='plan'?'planning':agentMode==='build'?'building':'default';const requestRepoBudget=repositoryBudgetFor(requestProvider,cfg,requestRole,repositoryMap.files.length,input,messages.length+1);const repositoryOverview=formatRepositoryMap(repositoryMap,requestRepoBudget.mapPaths,requestRepoBudget.mapTokens);const retrieved=await retrieveContext(repositoryMap,input,{maxFiles:requestRepoBudget.retrievalFiles,maxBytes:requestRepoBudget.retrievalBytes,maxTokens:requestRepoBudget.retrievalTokens,maxFileBytes:requestRepoBudget.retrievalFileBytes,lspEvidence:lspRuntime?.documents?.retrievalEvidence(),sessionEvidence:await loadRetrievalSessionEvidence()});await providerRun(requestProvider,registry,store,session,messages,cwd,instructions,`${repositoryOverview}\n\n${retrieved}`,input,cfg,'(automatic skill discovery is performed by the agent)',false,agentMode,selectedCustom,ui,requestQuestion,undefined,undefined,hookManager,usageTelemetry,tasks,lspRuntime?.documents);repositoryMap=await buildRepositoryMap(cwd);return false
   } catch(e){showError(e);ui?.clearStatus();return false}
 }

 const drainPromptQueue=async()=>{
   if(processingQueue || activeTurnPromise)return
   processingQueue=true
   try{
     while(true){
       const next=await runtimeQueue.claimNext(session.id)
       if(!next)break
       await syncQueue()
       output(`running queued prompt: ${next.content.replace(/\s+/g,' ').slice(0,100)}`)
       const run=handleInput(next.content,true)
       activeTurnPromise=run
       let exit=false
       try{ exit=await run }catch(error){ await runtimeQueue.fail(session.id,next.id,error); await syncQueue(); throw error }finally{ if(activeTurnPromise===run)activeTurnPromise=null }
       if(exit){ await runtimeQueue.fail(session.id,next.id,'session exit requested'); await syncQueue(); break }
       await runtimeQueue.complete(session.id,next.id)
       await syncQueue()
     }
   }finally{processingQueue=false;await syncQueue()}
 }

 handleQueueAction=async(action,id)=>{
   try{
     const items=await runtimeQueue.list(session.id)
     const item=items.find(value=>value.id===id)
     if(!item) return
     if(action==='edit'){ editingQueuedId=item.id; editor.setValue(item.content); ui?.setStatus('editing queued prompt · Enter saves changes'); return }
     if(action==='cancel'){ await runtimeQueue.cancel(session.id,id) }
     else if(action==='up'){ await runtimeQueue.move(session.id,id,-1) }
     else if(action==='down'){ await runtimeQueue.move(session.id,id,1) }
     await syncQueue()
   }catch(error){showError(error)}
 }

 dispatchInteractiveInput=async(value)=>{
   const trimmed=value.trim()
   const command=trimmed.startsWith('/') ? commandName(trimmed) : ''
   if(activeTurnPromise && command && blockedWhileTurn.has(command)){
     output(`/${command} is unavailable while the current turn is running`,'warn')
     return false
   }
   if(editingQueuedId && !trimmed.startsWith('/queue ')){
     return await handleInput(value)
   }
   if(isTurnInput(value)){
     if(activeTurnPromise || processingQueue){
       const queued=await runtimeQueue.enqueue(session.id,value,{sourceClient:'terminal'})
       editor.setValue('')
       await syncQueue()
       output(`queued prompt ${queued.position+1}`)
       return false
     }
     const run=handleInput(value)
     activeTurnPromise=run
     void run.catch(error=>showError(error)).finally(()=>{
       if(activeTurnPromise===run)activeTurnPromise=null
       void drainPromptQueue()
     })
     return false
   }
   return await handleInput(value)
 }
 await daemonOwner.update({state:'ready'})
 if(interactive){
   while(true){
     const result=await editor.read()
     if(result.type==='exit') break
     if(result.type==='cancel') continue
     const shouldExit=await dispatchInteractiveInput(result.value)
     if(shouldExit) break
   }
 } else {
   const lineReader=readline.createInterface({input:process.stdin,output:process.stdout})
   for await(const line of lineReader){
     const shouldExit=await handleInput(String(line))
     if(shouldExit) break
   }
   lineReader.close()
 }
 await localProviderCommandAuth.close()
 telegramService.close()
 await mcp.close()
 ui?.leave(session.id)
 } finally {
   await lspRuntime?.shutdown().catch(error=>console.warn(`LSP shutdown: ${error instanceof Error ? error.message : String(error)}`))
   await daemonOwner.release()
 }
}

async function providerRun(provider:any,registry:any,store:any,session:any,messages:any[],cwd:string,instructions:string,repositoryContext:string,input:string,cfg:any,skillsContext='(none loaded)',autonomous=false,mode='build',customAgent?:any,ui?:TerminalUI|null,onQuestion?:(questions:any[],signal?:AbortSignal)=>Promise<string[][]|import('../tools/types.js').QuestionResponse>,explicitSkill?:{id:string;content:string;sha256:string},allowedTools?:string[],hookManager?:PluginHookManager,usageTelemetry?:{latest?:ProviderUsageReport},taskManager?:TaskManager,lspDocuments?:import('../lsp/documents.js').LspDocumentCoordinator){
 const skillDescriptors=await listSkillDescriptors(cwd); const agent=new Agent(provider,registry,store,cfg.maxToolRounds,cfg.maxContextTokens||0,cfg.retryMax||4,(s:string)=>{if(ui){if(/^retry\b/i.test(s))ui.setActivity('retrying',s);else if(/^compacted context/i.test(s))ui.setActivity('compacting',s);else ui.setStatus(s)}else console.log(`\n[${s}]`)},skillDescriptors,{threshold:cfg.compactionThreshold,reserveTokens:cfg.contextReserveTokens,recentTokens:cfg.contextRecentTokens},hookManager,{maxLines:cfg.toolOutputMaxLines,maxBytes:cfg.toolOutputMaxBytes,retentionDays:cfg.toolOutputRetentionDays},cfg.postEditVerification,taskManager);
  if(autonomous) await store.checkpoint(session.id,messages,{label:'auto-start',agent:mode,provider:provider.id,model:provider.model})
 ui?.startAssistant()
 ui?.setStatus('thinking…')
 const controller=new AbortController()
 const interactive=Boolean(process.stdin.isTTY&&process.stdout.isTTY)
 if(interactive && ui){
   ui.beginAgentTurn(controller)
 } else if(interactive){
   process.stdin.setRawMode?.(true); process.stdin.resume(); process.stdin.setEncoding('utf8')
 }
 try {
   let explorationSnapshot:any
   let explorationTelemetry:any
   const publishExploration=()=>ui?.setExploration(explorationSnapshot,explorationTelemetry)
   const out=await agent.run({sessionId:session.id,messages,cwd,instructions,repositoryContext,skillsContext,prompt:input,onReasoning:(s:string)=>{ui?.appendReasoning(s)},onText:(s:string)=>{ui?.appendAssistant(s);if(!ui)process.stdout.write(s)},onTool:(n:string,a:any)=>{ui?.startTool(n,a);if(ui&&lspDocuments)ui.setLspStatus(projectUiLspStatus({documents:lspDocuments,trust:{serverIds:lspDocuments.manager.list().map(s=>s.id),projectConfigIgnored:false}}));if(!ui)toolStart(n,a)},onToolResult:(n:string,o:string,m:any)=>{ui?.endTool(n,o,m);if(ui&&lspDocuments)ui.setLspStatus(projectUiLspStatus({documents:lspDocuments,trust:{serverIds:lspDocuments.manager.list().map(s=>s.id),projectConfigIgnored:false}}));if(!ui)toolEnd(n,o)},onQuestion,onTodo:(items:any[])=>ui?.setTodos(items),onUsage:(usage:ProviderUsageReport)=>{if(usageTelemetry)usageTelemetry.latest=usage;ui?.setContextUsage(usage.contextTokens??usage.inputTokens,usage.contextWindow||cfg.maxContextTokens||128000,false)},onContextEstimate:(tokens:number,limit:number)=>ui?.setContextUsage(tokens,limit,true),onExplorationState:(snapshot:any)=>{explorationSnapshot=snapshot;publishExploration()},onExplorationTelemetry:(snapshot:any)=>{explorationTelemetry=snapshot;publishExploration()},autonomous,mode,customAgent,signal:controller.signal,skillDiscoverySuppressed:Boolean(explicitSkill),explicitSkill,allowedTools,lspDocuments}  as any)
   ui?.clearStatus()
   return typeof out==='string'?out:''
 } catch(e){
   if(controller.signal.aborted){ ui?.system('interrupted','warn'); return undefined }
   throw e
 } finally {
   if(interactive && ui){
     ui.endAgentTurn()
   } else if(interactive){
     process.stdin.setRawMode?.(false); process.stdin.pause?.()
   }
 }
}

function pathBasename(cwd:string){ return cwd.split(/[\\/]/).filter(Boolean).pop() || cwd }



function formatProviderUsageAggregate(value:ReturnType<typeof aggregateProviderUsageEvents>):string{
 const n=(count:number)=>count.toLocaleString()
 const time=(stamp:number|undefined)=>stamp===undefined?'unknown':new Date(stamp).toLocaleString()
 const lines=[
  `provider usage history · ${n(value.requests)} requests (${n(value.providerReportedRequests)} provider-reported · ${n(value.estimatedRequests)} estimated)`,
  `tokens · input ${n(value.inputTokens)} (${n(value.nonCachedInputTokens)} uncached) · output ${n(value.outputTokens)} · total ${n(value.totalTokens)}`,
  `breakdowns · cache read ${n(value.cacheReadTokens)} · cache write ${n(value.cacheWriteTokens)} · reasoning ${n(value.reasoningTokens)} · tool-use input ${n(value.toolUsePromptTokens)}`,
  `estimator · ${n(value.estimateInputTokens)} estimated input tokens across all requests${value.driftPercent===undefined?'':` · measured drift ${value.driftPercent>0?'+':''}${value.driftPercent}% across ${n(value.driftSamples)} measured requests`}`,
 ]
 if(value.contextSamples)lines.push(`final request context · average ${n(value.averageContextTokens||0)} · peak ${n(value.peakContextTokens||0)} across ${n(value.contextSamples)} measured requests`)
 lines.push(`recorded · ${time(value.firstRecordedAt)} → ${time(value.lastRecordedAt)}`)
 if(value.routes.length){
  lines.push('by provider/model:')
  for(const route of value.routes){
   lines.push(`  ${route.provider}/${route.model} · ${n(route.requests)} requests (${n(route.estimatedRequests)} estimated) · input ${n(route.inputTokens)} · output ${n(route.outputTokens)} · total ${n(route.totalTokens)} · cache ${n(route.cacheReadTokens)} read / ${n(route.cacheWriteTokens)} write`)
  }
 }
 lines.push('cache, reasoning and tool-use values are breakdowns; they are not added again to the inclusive total. No cost estimate is shown because TermAgent does not have verified pricing for every route.')
 return lines.join('\n')
}

function formatUsageModalities(value:any):string{
  if(!value||typeof value!=='object')return ''
  const labels=[['prompt','prompt'],['cached','cached'],['candidates','output'],['toolUsePrompt','tool-use']] as const
  const groups:string[]=[]
  for(const [key,label] of labels){
    const entries=Object.entries(value[key]||{}).filter((entry):entry is [string,number]=>typeof entry[1]==='number'&&Number.isFinite(entry[1]))
    if(entries.length)groups.push(`${label} ${entries.map(([name,count])=>`${name}:${count.toLocaleString()}`).join(',')}`)
  }
  return groups.length?` · modalities ${groups.join('; ')}`:''
}

function projectUiLspStatus(runtime?: { documents?: import('../lsp/documents.js').LspDocumentCoordinator; trust: { serverIds: string[]; projectConfigIgnored: boolean } }): LspStatusSnapshot {
  if (!runtime || !runtime.documents || !runtime.trust.serverIds.length) {
    return {
      enabled: false,
      state: 'disabled',
      servers: [],
      errorCount: 0,
      warningCount: 0,
      message: runtime?.trust.projectConfigIgnored ? 'Project LSP untrusted' : 'LSPs are disabled',
    }
  }
  const snapshots = runtime.documents.manager.list()
  const diagnostics = runtime.documents.diagnostics()
  const byServer = new Map<string, { errors: number; warnings: number }>()
  let errorCount = 0
  let warningCount = 0
  for (const diag of diagnostics) {
    errorCount += diag.errorCount
    warningCount += diag.warningCount
    const prev = byServer.get(diag.serverId) || { errors: 0, warnings: 0 }
    prev.errors += diag.errorCount
    prev.warnings += diag.warningCount
    byServer.set(diag.serverId, prev)
  }
  const servers: LspStatusSnapshot['servers'] = snapshots.map(snap => {
    const counts = byServer.get(snap.id)
    const rawState = String(snap.state)
    const mappedState: LspStatusSnapshot['servers'][number]['state'] =
      rawState === 'failed' || rawState === 'error' ? 'error'
      : rawState === 'running' || rawState === 'ready' ? 'ready'
      : rawState === 'starting' ? 'starting'
      : rawState === 'stopped' ? 'stopped'
      : 'idle'
    return {
      id: snap.id,
      state: mappedState,
      errors: counts?.errors ?? 0,
      warnings: counts?.warnings ?? 0,
    }
  })
  const state = servers.some(s => s.state === 'error')
    ? 'error'
    : servers.some(s => s.state === 'ready')
      ? 'ready'
      : servers.some(s => s.state === 'starting')
        ? 'starting'
        : 'idle'
  return { enabled: true, state, servers, errorCount, warningCount }
}
