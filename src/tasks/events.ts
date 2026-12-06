import { promises as fs } from 'node:fs'
import path from 'node:path'
import { ensureDir } from '../util/fs.js'
import { acquireProcessLock, releaseProcessLock, type ProcessLockLease } from '../util/process-lock.js'

export type TaskEvent={seq:number;ts:number;type:string;data:any}
export class TaskEventLog{
 private queues=new Map<string,Promise<void>>()
 constructor(private root:string){ }
 private file(id:string){return path.join(this.root,`${id}.events.jsonl`)}
 private lockFile(id:string){return path.join(this.root,`.${id}.events.lock`)}
 private async acquireLock(id:string):Promise<ProcessLockLease>{
  await ensureDir(this.root)
  return await acquireProcessLock(this.lockFile(id),{operation:'task event log'})
 }
 private async releaseLock(lock:ProcessLockLease){
  await releaseProcessLock(lock)
 }
 async append(id:string,type:string,data:any){
  const previous=this.queues.get(id)||Promise.resolve(); let result=0
  const next=previous.then(async()=>{
    const lock=await this.acquireLock(id)
    try{
      await ensureDir(this.root)
      let seq=1
      try{
        const text=await fs.readFile(this.file(id),'utf8'); const lines=text.split('\n').filter(Boolean); if(lines.length)seq=Number(JSON.parse(lines[lines.length-1]).seq||0)+1
      }catch{}
      result=seq
      await fs.appendFile(this.file(id),JSON.stringify({seq,ts:Date.now(),type,data})+'\n')
    }finally{await this.releaseLock(lock)}
  })
  this.queues.set(id,next.catch(()=>{})); await next; return result
 }
 async read(id:string){try{return (await fs.readFile(this.file(id),'utf8')).split('\n').filter(Boolean).map((x:string)=>JSON.parse(x) as TaskEvent)}catch{return []}}
}
