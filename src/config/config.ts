import path from 'node:path'
import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import { exists } from '../util/fs.js'
import type { ProviderProfileMetadata } from '../providers/descriptors.js'
import { createProviderCredential, getProviderCredentialSecret, removeProviderCredential } from '../providers/credentials.js'
import { getProviderDescriptor } from '../providers/registry.js'
import { resolveProviderOAuthAccessToken } from '../providers/oauth.js'
import { resolveRuntimeStateRoot } from '../runtime/state-root.js'

export type ApprovalMode='ask'|'auto'|'deny'
export interface ProviderVariant{reasoningEffort?:'low'|'medium'|'high'|'max';temperature?:number;maxTokens?:number;extra?:Record<string,unknown>}
export interface ProviderProfile extends ProviderProfileMetadata {provider:string;model:string;baseUrl:string;apiKeyEnv?:string;apiKey?:string;temperature?:number;maxTokens?:number;maxOutputTokens?:number;contextWindow?:number;streamIdleTimeoutMs?:number;extra?:Record<string,unknown>;variants?:Record<string,ProviderVariant>}
export interface MCPServerOAuthConfiguration {
 clientId?: string
 clientMetadataUrl?: string
 authorizationServer?: string
 authorizationUrl?: string
 tokenUrl?: string
 resourceMetadataUrl?: string
 resource?: string
 redirectUri?: string
 scopes?: string[]
 credentialRef?: string
}
export interface MCPServer {
 type?: 'stdio'|'http'|'remote'|'streamable-http'
 command?: string
 args?: string[]
 env?: Record<string,string>
 cwd?: string
 url?: string
 headers?: Record<string,string>
 enabled?: boolean
 /** Expose the active workspace as a legacy MCP root; defaults to enabled. */
 roots?: boolean
 startupTimeoutMs?: number
 requestTimeoutMs?: number
 toolTimeoutMs?: number
 oauth?: MCPServerOAuthConfiguration
 pluginId?: string
 pluginName?: string
 marketplace?: string
 serverName?: string
}
export type PermissionDecision='ask'|'allow'|'deny'
function envNonNegativeInt(name:string,fallback:number){ const raw=process.env[name]; if(raw===undefined||raw.trim()==='') return fallback; const value=Number(raw); return Number.isSafeInteger(value)&&value>=0 ? value : fallback }
export interface PermissionRule{tool:string;decision:PermissionDecision;pattern?:string}
export interface SmartRoutingConfig{enabled:boolean;simpleModel:string;strongModel:string;simpleMaxChars?:number;simpleMaxWords?:number}
export interface PostEditVerificationConfig{enabled:boolean;command?:string;timeoutMs?:number;maxOutputBytes?:number;tools?:string[]}
export interface UIPreferences{theme?:string;bannerStyle?:'showcase'|'split'|'signal'|'minimal';effect?:'off'|'drift'|'glyphfall'|'spark'|'ripple'|'dust'|'pulse';animations?:boolean;motion?:'full'|'reduced'|'off'}
export interface LspServerSetting {
 disabled?:boolean
 command?:string|string[]
 args?:string[]
 cwd?:string
 env?:Record<string,string>
 extensions?:string[]|Record<string,string>
 languageId?:string
 initialization?:unknown
 initializationOptions?:unknown
 startupTimeoutMs?:number
 requestTimeoutMs?:number
 shutdownTimeoutMs?:number
 maxMessageBytes?:number
 maxRestarts?:number
 restartOnCrash?:boolean
 restartDelayMs?:number
}
export interface Config{lsp?:false|Record<string,LspServerSetting>;provider:string;model:string;baseUrl:string;apiKeyEnv:string;approvals:ApprovalMode;maxToolRounds:number;maxOutputBytes:number;shellTimeoutMs:number;/** @deprecated Transcript retention is token-based; legacy values are ignored. */ maxContextMessages:number; maxContextBytes:number;compactionThreshold:number;contextReserveTokens:number;contextRecentTokens:number;repoMapTokens:number;providers?:Record<string,ProviderProfile>;routing?:{default?:string;planning?:string;building?:string;verification?:string;subagent?:string};smartRouting?:SmartRoutingConfig;postEditVerification?:PostEditVerificationConfig;keybinds?:Record<string,string|string[]>;permissionRules?:PermissionRule[];mcp?:Record<string,MCPServer>;plugins?:string[];/** Exact local plugin module paths explicitly trusted to register provider adapters/descriptors. */ trustedProviderPlugins?:string[];skillPaths?:string[];fallbackProviders?:string[];maxContextTokens?:number;retryMax?:number;streamIdleTimeoutMs?:number;toolOutputMaxLines?:number;toolOutputMaxBytes?:number;toolOutputRetentionDays?:number;ui?:UIPreferences}
function environmentDefaults():Config{
 const envProvider=process.env.TERMAGENT_PROVIDER||'openai-compatible'
 return {provider:envProvider,model:process.env.TERMAGENT_MODEL||'',baseUrl:process.env.TERMAGENT_BASE_URL||(envProvider==='anthropic'?'https://api.anthropic.com/v1':envProvider==='gemini'?'https://generativelanguage.googleapis.com':'https://api.openai.com/v1'),apiKeyEnv:process.env.TERMAGENT_API_KEY?'TERMAGENT_API_KEY':envProvider==='anthropic'?'ANTHROPIC_API_KEY':envProvider==='gemini'?'GEMINI_API_KEY':'OPENAI_API_KEY',approvals:(process.env.TERMAGENT_APPROVALS as ApprovalMode)||'ask',maxToolRounds:envNonNegativeInt('TERMAGENT_MAX_TOOL_ROUNDS',0),maxOutputBytes:20000,shellTimeoutMs:120000,maxContextMessages:0,maxContextBytes:0,compactionThreshold:0.82,contextReserveTokens:0,contextRecentTokens:0,repoMapTokens:0,providers:{},mcp:{},plugins:[],trustedProviderPlugins:[],fallbackProviders:[],maxContextTokens:envNonNegativeInt('TERMAGENT_CONTEXT_WINDOW',0)||undefined,retryMax:4,streamIdleTimeoutMs:90000,toolOutputMaxLines:2000,toolOutputMaxBytes:50*1024,toolOutputRetentionDays:7,ui:{theme:'termagent',effect:'off',animations:true,motion:'full'},routing:{},smartRouting:{enabled:false,simpleModel:'',strongModel:''},postEditVerification:{enabled:false,tools:['write_file','edit_file','apply_patch']},keybinds:{},permissionRules:[]}
}

function normalizeTrustedProviderPlugins(value: unknown): string[] {
 if(value===undefined)return []
 if(!Array.isArray(value)||value.some(item=>typeof item!=='string'||!item.trim())){
  throw new Error('Invalid config: trustedProviderPlugins must be an array of non-empty plugin module paths')
 }
 return [...new Set(value.map(item=>(item as string).trim()))]
}
async function writeMigratedConfig(filePath:string, file:Record<string,unknown>):Promise<void>{
 const directory=path.dirname(filePath)
 await fs.mkdir(directory,{recursive:true,mode:0o700})
 if(process.platform!=='win32')await fs.chmod(directory,0o700)
 const temporary=`${filePath}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`
 const handle=await fs.open(temporary,'wx',0o600)
 try{await handle.writeFile(`${JSON.stringify(file,null,2)}\n`,'utf8');await handle.sync()}finally{await handle.close()}
 try{await fs.rename(temporary,filePath);if(process.platform!=='win32')await fs.chmod(filePath,0o600).catch(()=>undefined)}catch(error){await fs.rm(temporary,{force:true}).catch(()=>undefined);throw error}
}

async function migrateLegacyProviderKeys(filePath:string|undefined,file:Partial<Config>):Promise<void>{
 if(!filePath||!file.providers)return
 const providers={...file.providers}
 const created:string[]=[]
 let changed=false
 try{
  for(const [name,raw] of Object.entries(providers)){
   if(!raw||typeof raw!=='object')continue
   const profile={...raw}
   if(typeof profile.apiKey!=='string'||!profile.apiKey.trim())continue
   const existingSecret=profile.credentialRef?await getProviderCredentialSecret(profile.credentialRef):undefined
   if(!existingSecret){
    const providerId=profile.providerId||profile.vendorId||profile.gatewayId||profile.descriptorId||profile.provider
    const credential=await createProviderCredential({providerId:String(providerId||name),accountId:profile.accountId,label:name,value:profile.apiKey})
    created.push(credential.id)
    profile.credentialRef=credential.id
    profile.accountId=credential.accountId
    profile.authMethod='api-key'
   }
   delete profile.apiKey
   providers[name]=profile
   changed=true
  }
  if(!changed)return
  const next={...file,providers}
  await writeMigratedConfig(filePath,next as Record<string,unknown>)
  file.providers=providers
 }catch(error){
  await Promise.all(created.map(id=>removeProviderCredential(id).catch(()=>false)))
  throw new Error(`Provider credential migration failed; the original config was preserved: ${(error as Error).message}`)
 }
}

export async function loadConfig(cwd:string):Promise<Config>{
 const defaults=environmentDefaults()
 const globalConfig=path.join(resolveRuntimeStateRoot({ homeDir: process.env.HOME || cwd }),'config.json')
 const projectConfig=path.join(cwd,'.termagent','config.json')
 let globalFile:Partial<Config>={}
 let projectFile:Partial<Config>={}
 let hasProject=false
 let sourcePath:string|undefined
 if(await exists(globalConfig)){
  try{globalFile=JSON.parse(await fs.readFile(globalConfig,'utf8'));sourcePath=globalConfig}catch(e){throw new Error(`Invalid config: ${globalConfig}: ${(e as Error).message}`)}
 }
 if(projectConfig!==globalConfig && await exists(projectConfig)){
  try{projectFile=JSON.parse(await fs.readFile(projectConfig,'utf8'));hasProject=true;sourcePath=projectConfig}catch(e){throw new Error(`Invalid config: ${projectConfig}: ${(e as Error).message}`)}
 }
 const file:Partial<Config>={...globalFile,...projectFile}
 if(globalFile.providers||projectFile.providers) file.providers={...(globalFile.providers||{}),...(projectFile.providers||{})}
 if(globalFile.ui||projectFile.ui) file.ui={...(globalFile.ui||{}),...(projectFile.ui||{})}
 if(globalFile.routing||projectFile.routing) file.routing={...(globalFile.routing||{}),...(projectFile.routing||{})}
 if(globalFile.mcp||projectFile.mcp) file.mcp={...(globalFile.mcp||{}),...(projectFile.mcp||{})}
 if(globalFile.postEditVerification||projectFile.postEditVerification){const pev={...defaults.postEditVerification,...(globalFile.postEditVerification||{}),...(projectFile.postEditVerification||{})};file.postEditVerification={...pev,enabled:Boolean(pev.enabled)}}
 await migrateLegacyProviderKeys(sourcePath,hasProject?projectFile:globalFile)
 if(hasProject && projectFile.providers) file.providers={...(globalFile.providers||{}),...projectFile.providers}
 const merged={...defaults,...file}
 merged.trustedProviderPlugins=normalizeTrustedProviderPlugins([...(globalFile.trustedProviderPlugins||[]),...(projectFile.trustedProviderPlugins||[])])
 if(file.ui) merged.ui={...defaults.ui,...file.ui}
 if(file.postEditVerification) merged.postEditVerification={...defaults.postEditVerification,...file.postEditVerification}
 if(file.providers){
  merged.providers={...defaults.providers,...file.providers}
  for(const [name,profile] of Object.entries(merged.providers)){
   if(profile.credentialRef&&!profile.apiKey){
    if(profile.authMethod==='oauth'||profile.authMethod==='device-code'){
     // Avoid eager network OAuth refreshes for inactive profiles during startup,
     // while still hydrating locally stored non-expired access tokens.
     if(name!==merged.provider){
      profile.apiKey=await getProviderCredentialSecret(profile.credentialRef)
     }else{
      const descriptor=getProviderDescriptor(profile.descriptorId||profile.provider)
      const tokenConfig=profile.authMethod==='device-code'?descriptor?.deviceCode:descriptor?.oauth
      profile.apiKey=tokenConfig?await resolveProviderOAuthAccessToken(profile.credentialRef,tokenConfig):undefined
     }
    }else{
     profile.apiKey=await getProviderCredentialSecret(profile.credentialRef)
    }
   }
  }
 }
 if(file.routing) merged.routing={...defaults.routing,...file.routing}
 if(file.mcp) merged.mcp={...defaults.mcp,...file.mcp}
 return merged
}
export function resolveProviderConfig(cfg:Config,name?:string):ProviderProfile{
 const key=name||cfg.provider; const profile=cfg.providers?.[key]
 if(profile){const apiKey=profile.apiKey||process.env[profile.apiKeyEnv||''];if(profile.credentialRef&&!apiKey)throw new Error(`Provider profile "${key}" references an unavailable credential. Reconnect or select another account.`);return {...profile,apiKey,apiKeyEnv:profile.apiKeyEnv}}
 return {provider:cfg.provider,model:cfg.model,baseUrl:cfg.baseUrl,apiKey:process.env[cfg.apiKeyEnv],apiKeyEnv:cfg.apiKeyEnv,streamIdleTimeoutMs:cfg.streamIdleTimeoutMs,contextWindow:undefined}
}

export async function saveUIPreferences(cwd:string, patch:UIPreferences):Promise<void>{
 const candidates=[path.join(cwd,'.termagent','config.json'),path.join(resolveRuntimeStateRoot({ homeDir: process.env.HOME || cwd }),'config.json')];
 let filePath=candidates[0]!; let raw:Record<string,unknown>={};
 for(const candidate of candidates){ if(await exists(candidate)){ filePath=candidate; raw=JSON.parse(await fs.readFile(candidate,'utf8')) as Record<string,unknown>; break } }
 const current=raw.ui&&typeof raw.ui==='object'&&!Array.isArray(raw.ui)?raw.ui as Record<string,unknown>:{ };
 raw.ui={...current,...patch};
 await fs.mkdir(path.dirname(filePath),{recursive:true,mode:0o700});
 const tmp=`${filePath}.${process.pid}.${Date.now()}.tmp`
 await fs.writeFile(tmp,`${JSON.stringify(raw,null,2)}\n`,{mode:0o600});
 try{await fs.chmod(tmp,0o600)}catch{}
 await fs.rename(tmp,filePath);
 try{await fs.chmod(filePath,0o600)}catch{}
}
