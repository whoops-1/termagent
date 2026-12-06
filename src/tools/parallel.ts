import path from 'node:path'
import { TaskManager } from '../tasks/manager.js'
import type { Provider, ProviderConfig } from '../providers/types.js'
import { childProviderSnapshot } from '../tasks/task-provider.js'
import type { ToolDefinition } from './types.js'
import { ToolRegistry } from './registry.js'
import { within } from '../util/fs.js'
import { specialistRole, specialistRoleNames, restrictSpecialistTools } from '../agent/specialists.js'

type ParallelTask={prompt:string;paths:string[];role:string;retryReason?:string}
function normalizePaths(cwd:string,paths:string[]):string[]{return [...new Set(paths.map(x=>path.resolve(cwd,String(x))))].sort()}
function overlaps(a:string,b:string){return a===b||a.startsWith(b+path.sep)||b.startsWith(a+path.sep)}
export function parallelAgentTool(manager:TaskManager,provider:Provider,providerConfig:ProviderConfig,parentRegistry?:ToolRegistry):ToolDefinition {
  return {
    name:'parallel_agents', risk:'shell',
    description:'Launch 2-4 independent coding agents concurrently with non-overlapping workspace scopes. Equivalent duplicate child launches are rejected even in coordinated mode; retry_reason explains a materially changed cause for an equivalent terminal task. Optionally wait for and reconcile every launched task before returning; timed-out tasks remain running and can be checked later with task_status.',
    schema:{
      type:'object',
      properties:{
        tasks:{
          type:'array',minItems:2,maxItems:4,
          items:{type:'object',properties:{prompt:{type:'string',minLength:1},paths:{type:'array',minItems:1,items:{type:'string'}},role:{type:'string',enum:specialistRoleNames()},retry_reason:{type:'string',minLength:12,maxLength:500,description:'For an equivalent prior task, explain the materially changed cause or configuration.'}},required:['prompt','paths']}
        },
        wait_for_completion:{type:'boolean',description:'Wait for all launched agents to reach a terminal state before returning.'},
        timeout_ms:{type:'number',minimum:0,maximum:120000,description:'Maximum wait per child in milliseconds; timed-out children are not cancelled.'}
      },
      required:['tasks']
    },
    async execute(a:any,c:any){
      if(!Array.isArray(a.tasks)||a.tasks.length<2||a.tasks.length>4)throw new Error('parallel_agents requires 2-4 tasks')
      const waitForCompletion=a.wait_for_completion===true
      const timeoutMs=a.timeout_ms===undefined?30_000:Number(a.timeout_ms)
      if(!Number.isFinite(timeoutMs)||timeoutMs<0||timeoutMs>120_000)throw new Error('parallel_agents timeout_ms must be between 0 and 120000')
      const tasks=(a.tasks as any[]).map((x:any)=>({prompt:String(x.prompt||'').trim(),paths:normalizePaths(c.cwd,Array.isArray(x.paths)?x.paths.map(String):[]),role:typeof x.role==='string'?x.role:'general',retryReason:typeof x.retry_reason==='string'?x.retry_reason:undefined} as ParallelTask))
      for(const [index,task] of tasks.entries()){
        if(!task.prompt)throw new Error(`parallel task ${index+1} has no prompt`)
        if(!task.paths.length)throw new Error(`parallel task ${index+1} must declare at least one workspace path`)
        for(const scope of task.paths) if(!within(c.cwd,scope)) throw new Error(`Parallel task ${index+1} scope escapes the project: ${path.relative(c.cwd,scope)||scope}`)
      }
      for(let i=0;i<tasks.length;i++)for(let j=i+1;j<tasks.length;j++)for(const left of tasks[i]!.paths)for(const right of tasks[j]!.paths){
        if(overlaps(left,right))throw new Error(`Parallel tasks ${i+1} and ${j+1} overlap at ${path.relative(c.cwd,left)||'.'} / ${path.relative(c.cwd,right)||'.'}; run them sequentially instead.`)
      }
      const active=await manager.activeAgentTasks(c.sessionID)
      if(active.length+tasks.length>4) throw new Error(`Parallel agent limit exceeded: ${active.length} already active for this session; at most 4 may run concurrently.`)
      for(const candidate of tasks){
        for(const existing of active){
          for(const left of candidate.paths) for(const right of (existing.scopePaths||[]).map(x=>path.resolve(c.cwd,x))){
            if(overlaps(left,right)) throw new Error(`Parallel task overlaps active task ${existing.id} at ${path.relative(c.cwd,left)||'.'} / ${path.relative(c.cwd,right)||'.'}; wait for it to finish or choose another scope.`)
          }
        }
      }
      return await manager.withSessionLock(c.sessionID,async()=>{
      const lockedActive=await manager.activeAgentTasks(c.sessionID)
      if(lockedActive.length+tasks.length>4) throw new Error(`Parallel agent limit exceeded: ${lockedActive.length} already active for this session; at most 4 may run concurrently.`)
      for(const candidate of tasks){
        for(const existing of lockedActive){
          for(const left of candidate.paths) for(const right of (existing.scopePaths||[]).map(x=>path.resolve(c.cwd,x))){
            if(overlaps(left,right)) throw new Error(`Parallel task overlaps active task ${existing.id} at ${path.relative(c.cwd,left)||'.'} / ${path.relative(c.cwd,right)||'.'}; wait for it to finish or choose another scope.`)
          }
        }
      }
      const ids:string[]=[]
      const created:string[]=[]
      const providerSnapshot=childProviderSnapshot(provider,providerConfig,{config:c.providerConfig,route:c.providerRoute})
      const persisted=providerSnapshot.config
      const policy=parentRegistry?parentRegistry.gate.deriveChildPolicy(parentRegistry.list()):{mode:'deny' as const,rules:[],allowedTools:[]}
      try{
        for(const task of tasks){
          const relPaths=task.paths.map(p=>path.relative(c.cwd,p)||'.')
          const role=specialistRole(task.role)
          const allowedTools=restrictSpecialistTools(role.name,policy.allowedTools)
          if(role.name!=='general' && !allowedTools.length) throw new Error(`Specialist role '${role.name}' has no tools permitted by the parent policy.`)
          const t=await manager.createAgent(task.prompt,c.cwd,persisted,relPaths,c.sessionID,{allowedTools,specialistRole:role.name,delegationDepth:(c.delegationDepth||0)+1,parentTaskId:c.taskId,parentTurnId:c.turnId,background:true,coordinated:true,permissionMode:policy.mode,permissionRules:policy.rules,providerCredential:providerSnapshot.credential,providerRoute:providerSnapshot.route,retryReason:task.retryReason});created.push(t.id)
          const pid=await manager.spawnWorker(t.id)
          const current=await manager.attachPid(t.id,pid);if(current.status==='cancelled'){try{process.kill(pid,'SIGTERM')}catch{}}
          await manager.event(t.id,'scope',{paths:relPaths});ids.push(t.id)
        }
      }catch(error){
        for(const id of created){
          // A later child can fail admission (for example, an equivalent task
          // already exists). Roll back workers that this batch already started
          // instead of merely marking their records failed and orphaning PIDs.
          try{
            const current=await manager.get(id)
            if(current.status==='queued'||current.status==='running') await manager.cancel(id)
          }catch{}
        }
        throw error
      }
      if(!waitForCompletion) return {output:`Started ${ids.length} bounded parallel agents: ${ids.join(', ')}. Declared workspace paths do not overlap. Use task_status to observe results.`,metadata:{taskIds:ids,status:'running',background:true,coordinated:true,allowedTools:policy.allowedTools,roles:tasks.map(task=>task.role)}}
      // Reuse TaskManager.wait for each child concurrently. A timeout is an observation
      // boundary, not cancellation: unfinished workers remain durable and resumable.
      const outcomes=await Promise.all(ids.map(async id=>{
        const task=await manager.wait(id,timeoutMs,c.abort,false)
        const timedOut=task.status==='queued'||task.status==='running'
        return {taskId:id,status:timedOut?'timed_out':task.status==='exited'?'completed':task.status,...(timedOut?{workerStatus:task.status}:{}),result:task.result?task.result.slice(0,2_000):undefined,resultTruncated:Boolean(task.result&&task.result.length>2_000),error:task.error?task.error.slice(0,1_000):undefined,errorTruncated:Boolean(task.error&&task.error.length>1_000),childSessionId:task.childSessionId||task.sessionId||undefined,outputPath:task.outputPath||undefined,timedOut}
      }))
      const counts=outcomes.reduce<Record<string,number>>((result,item)=>{result[item.status]=(result[item.status]||0)+1;return result},{})
      const settled=outcomes.every(item=>!item.timedOut)
      return {output:JSON.stringify({summary:settled?'All parallel tasks reached terminal states':'Parallel task wait timed out; unfinished tasks remain active',counts,tasks:outcomes},null,2),metadata:{taskIds:ids,status:settled?'reconciled':'partially_reconciled',background:!settled,coordinated:true,waited:true,timeoutMs,counts}}
    })
    }
  }
}
