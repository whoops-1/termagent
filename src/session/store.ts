import { promises as fs } from 'node:fs'
import { resolveRuntimeStateRoot } from '../runtime/state-root.js'
import path from 'node:path'
import crypto from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { ensureDir } from '../util/fs.js'
import { SnapshotStore } from './snapshot.js'
import { enrichStoredEvent, toDurableEventEnvelope, legacyEventKind, legacyEventCategory } from '../protocol/session-events.js'
import { SessionEventBus } from './event-bus.js'
import type { CommandReceipt, DurableEventEnvelope, EventCategory, EventKind, InteractionRequestState, PermissionRequestState, QuestionRequestState, PermissionResolution, QuestionResolution } from '../protocol/types.js'
import { firstWriterWins } from '../protocol/types.js'
import { canonicalJson } from '../util/canonical.js'
import { acquireProcessLock, releaseProcessLock, type ProcessLockLease } from '../util/process-lock.js'

export type ChatMessage = import('../protocol/api.js').ChatMessage
export type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string }; providerMetadata?: Record<string, unknown> }
export type SessionEvent = { type:'message'|'meta'|'compaction'|'context.checkpoint'|'context.instructions'|'branch'|'summary'|'todo'|'workflow'|'goal'|'checkpoint'|'checkpoint.restore'|'turn'|'undo'|'redo'|'skill.search'|'skill.load'|'skill.skip'|'question.asked'|'question.replied'|'question.rejected'|'question.cancelled'|'permission.asked'|'permission.resolved'|'permission.cancelled'|'command.receipt'|'tool.call'|'provider.turn'|'provider.usage'|'task.notification'|'task.notification.consumed'|'task.reconciliation'|'prompt.queue'|'mutation'|'diff'|'verification'; ts:number; data:any; eventId?:string; version?:1; sequence?:number; durable?:true; category?:EventCategory; kind?:EventKind }
export type SessionMeta = import('../protocol/api.js').SessionMeta
export type TurnRecord = { id:string; prompt?:string; beforeSnapshot:string; afterSnapshot?:string; afterProtectedSnapshot?:string; started:number; committed?:number; interruptedAt?:number; beforeMessageCount:number; afterMessageCount?:number; status:'started'|'committed'|'failed'|'interrupted'; recovery?:{reason:'daemon-restart';ownerId:string} }

const SESSION_LOCKS = new Map<string, Promise<void>>()
const SESSION_BUSY = new Set<string>()
type TurnLease = ProcessLockLease
type StateLockLease = ProcessLockLease & { operation:string; sessionRef:string }
export type SessionStateLockDiagnostics = {
  acquisitions:number; contentions:number; staleReclaims:number; timeouts:number; retries:number;
  waitMsTotal:number; waitMsMax:number; holdMsTotal:number; holdMsMax:number;
  lastOperation?:string; lastSessionRef?:string; lastWaitMs?:number; lastHoldMs?:number;
  lastRetryCount?:number; lastOwnerPid?:number; lastProcessIdentityRef?:string; lastLogBytes?:number; lastSequence?:number; sequenceIndexWriteFailures:number; sequenceIndexRebuilds:number
}

const STATE_LOCK_DEFAULT_WAIT_MS = 30_000
const STATE_LOCK_MAX_WAIT_MS = 120_000
const SEQUENCE_CHECKPOINT_EVENT_INTERVAL = 32
const SEQUENCE_CHECKPOINT_BYTE_INTERVAL = 1024 * 1024
const SEQUENCE_SUFFIX_MAX_BYTES = 16 * 1024 * 1024

function configuredLockWaitMs(value?:number):number {
  const env=Number(process.env.TERMAGENT_SESSION_LOCK_WAIT_MS)
  const candidate=value ?? (Number.isFinite(env)&&env>0?env:STATE_LOCK_DEFAULT_WAIT_MS)
  return Math.max(100,Math.min(STATE_LOCK_MAX_WAIT_MS,Math.floor(candidate)))
}


export class SessionStore {
  readonly root:string
  private readonly stateLockWaitMs:number
  private readonly stateLockDiagnosticsValue:SessionStateLockDiagnostics={acquisitions:0,contentions:0,staleReclaims:0,timeouts:0,retries:0,waitMsTotal:0,waitMsMax:0,holdMsTotal:0,holdMsMax:0,sequenceIndexWriteFailures:0,sequenceIndexRebuilds:0}
  private readonly validatedSequenceIndexes=new Set<string>()
  private snapshots = new Map<string, SnapshotStore>()
  private readonly mutationContext = new AsyncLocalStorage<ReadonlySet<string>>()
  readonly events?: SessionEventBus
  constructor(root=process.env.TERMAGENT_SESSION_ROOT||path.join(resolveRuntimeStateRoot({ homeDir: process.env.HOME || process.cwd() }),'sessions'), eventBus?: SessionEventBus, options:{stateLockWaitMs?:number}={}) { this.root=root; this.events=eventBus; this.stateLockWaitMs=configuredLockWaitMs(options.stateLockWaitMs) }
  /** Aggregate, redacted state-lock timings. Session IDs are represented only by short SHA-256 references. */
  stateLockDiagnostics():SessionStateLockDiagnostics{return {...this.stateLockDiagnosticsValue}}
  private snapshotStore(cwd:string, id:string) {
    let store=this.snapshots.get(id)
    if(!store){
      const workspace=path.resolve(cwd)
      const sessionArtifacts=[this.file(id),this.sequenceIndexFile(id),this.turnLockFile(id),this.stateLockFile(id)]
        .map(file=>path.relative(workspace,path.resolve(file)))
        .filter(relative=>relative!==''&&relative!=='..'&&!relative.startsWith(`..${path.sep}`)&&!path.isAbsolute(relative))
      store=new SnapshotStore({root:cwd,storeRoot:path.join(path.dirname(this.root),'snapshots',id),excludePaths:sessionArtifacts})
      this.snapshots.set(id,store)
    }
    return store
  }
  async create(cwd:string,model:string,parent?:{id:string;at:number;checkpointId?:string;snapshotId?:string;kind?:'subagent'}) {
    await ensureDir(this.root); const id=`${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`
    const meta:SessionMeta={id,cwd,model,created:Date.now(),updated:Date.now(),...(parent?{parentId:parent.id,branchPoint:parent.at,parentCheckpointId:parent.checkpointId,parentSnapshotId:parent.snapshotId,...(parent.kind?{kind:parent.kind}:{})}: {})}
    await this.append(id,{type:'meta',ts:Date.now(),data:meta}); if(parent) await this.append(id,{type:'branch',ts:Date.now(),data:parent})
    return meta
  }
  file(id:string){return path.join(this.root,`${id}.jsonl`)}
  private leases = new Map<string, TurnLease>()

  private async withSessionLock<T>(id:string,fn:()=>Promise<T>):Promise<T>{
    const key=this.file(id)
    const previous=SESSION_LOCKS.get(key)??Promise.resolve()
    let release!:()=>void
    const next=new Promise<void>(resolve=>{release=resolve})
    const queued=previous.then(()=>next)
    SESSION_LOCKS.set(key,queued)
    await previous
    try{return await fn()}finally{release();if(SESSION_LOCKS.get(key)===queued)SESSION_LOCKS.delete(key)}
  }

  private turnLockFile(id:string){return path.join(this.root,`.${id}.turn.lock`)}
  private stateLockFile(id:string){return path.join(this.root,`.${id}.state.lock`)}

  private async acquireTurnLease(id:string):Promise<TurnLease>{
    let lease:TurnLease
    try{lease=await acquireProcessLock(this.turnLockFile(id),{waitMs:100,operation:'session turn admission'})}
    catch(error){if((error as {code?:string}).code==='ELOCKED')throw Object.assign(new Error('Session is busy: another process is running a turn'),{code:'ELOCKED'});throw error}
    this.leases.set(id,lease)
    return lease
  }

  private async releaseTurnLease(id:string){
    const lease=this.leases.get(id)
    if(!lease)return
    this.leases.delete(id)
    await releaseProcessLock(lease)
  }

  private async acquireMutationLease(id:string){
    return await this.acquireTurnLease(id)
  }

  private async acquireStateLease(id:string,operation='append'):Promise<StateLockLease>{
    const lockPath=this.stateLockFile(id)
    const sessionRef=crypto.createHash('sha256').update(id).digest('hex').slice(0,12)
    try{
      const lease=await acquireProcessLock(lockPath,{waitMs:this.stateLockWaitMs,operation:`session state ${operation}`})
      const diagnostics=this.stateLockDiagnosticsValue
      diagnostics.acquisitions++
      if(lease.retries>0)diagnostics.contentions++
      diagnostics.staleReclaims+=lease.staleReclaims
      diagnostics.retries+=lease.retries
      diagnostics.waitMsTotal+=lease.waitedMs
      diagnostics.waitMsMax=Math.max(diagnostics.waitMsMax,lease.waitedMs)
      diagnostics.lastOperation=operation
      diagnostics.lastSessionRef=sessionRef
      diagnostics.lastWaitMs=Math.round(lease.waitedMs)
      diagnostics.lastRetryCount=lease.retries
      diagnostics.lastOwnerPid=lease.lastOwnerPid
      diagnostics.lastProcessIdentityRef=lease.lastOwnerProcessIdentityRef
      return {...lease,operation,sessionRef}
    }catch(error){
      const failure=error as {code?:string;waitedMs?:number;retries?:number;staleReclaims?:number;lastOwnerPid?:number;lastOwnerProcessIdentityRef?:string}
      if(failure.code==='ELOCKED'){
        const diagnostics=this.stateLockDiagnosticsValue
        const waitedMs=failure.waitedMs??this.stateLockWaitMs
        diagnostics.timeouts++
        diagnostics.contentions++
        diagnostics.retries+=failure.retries??0
        diagnostics.staleReclaims+=failure.staleReclaims??0
        diagnostics.waitMsTotal+=waitedMs
        diagnostics.waitMsMax=Math.max(diagnostics.waitMsMax,waitedMs)
        diagnostics.lastOperation=operation
        diagnostics.lastSessionRef=sessionRef
        diagnostics.lastWaitMs=Math.round(waitedMs)
        diagnostics.lastRetryCount=failure.retries??0
        diagnostics.lastOwnerPid=failure.lastOwnerPid
        diagnostics.lastProcessIdentityRef=failure.lastOwnerProcessIdentityRef
        throw Object.assign(new Error(`Session state is busy: lock wait exceeded ${Math.round(waitedMs)}ms after ${failure.retries??0} retries${failure.lastOwnerPid?` (owner PID ${failure.lastOwnerPid})`:''}`),{code:'ELOCKED'})
      }
      throw error
    }
  }

  private async releaseStateLease(lease:StateLockLease){
    await releaseProcessLock(lease)
    const holdMs=Math.max(0,performance.now()-lease.acquiredAt),diagnostics=this.stateLockDiagnosticsValue
    diagnostics.holdMsTotal+=holdMs
    diagnostics.holdMsMax=Math.max(diagnostics.holdMsMax,holdMs)
    diagnostics.lastHoldMs=Math.round(holdMs)
    diagnostics.lastOperation=lease.operation
    diagnostics.lastSessionRef=lease.sessionRef
    diagnostics.lastWaitMs=Math.round(lease.waitedMs)
    diagnostics.lastRetryCount=lease.retries
  }
  async withSessionMutation<T>(id:string,fn:()=>Promise<T>):Promise<T>{
    // Re-entrancy must be scoped to the current async call chain. A process-wide
    // per-session depth counter lets an unrelated concurrent worker mistake an
    // in-flight transaction for its own nested call and skip the lease. That
    // can allocate duplicate durable sequence numbers under daemon load.
    const inherited=this.mutationContext.getStore()
    if(inherited?.has(id))return await fn()
    return await this.withSessionLock(id,async()=>{
      const lease=await this.acquireStateLease(id,'mutation')
      const active=new Set(inherited??[])
      active.add(id)
      try{return await this.mutationContext.run(active,fn)}finally{await this.releaseStateLease(lease)}
    })
  }

  private async readEventsRaw(id:string):Promise<SessionEvent[]>{
    const text=await fs.readFile(this.file(id),'utf8')
    const lines=text.split('\n')
    const events:SessionEvent[]=[]
    let lastNonEmpty=-1
    for(let i=lines.length-1;i>=0;i--){if(lines[i]?.trim()){lastNonEmpty=i;break}}
    for(let i=0;i<=lastNonEmpty;i++){
      const line=lines[i]
      if(!line?.trim())continue
      try{events.push(JSON.parse(line) as SessionEvent)}
      catch(error){
        if(i===lastNonEmpty)break
        throw new Error(`Corrupt session log at line ${i+1}: ${(error as Error).message}`)
      }
    }
    return events
  }

  private sequenceIndexFile(id:string){return path.join(this.root,`.${id}.sequence.json`)}

  private async readFileRange(file:string,start:number,length:number):Promise<string | undefined>{
    const handle=await fs.open(file,'r')
    try{
      const output=Buffer.allocUnsafe(length)
      let position=start,remaining=length,offset=0
      while(remaining>0){
        const size=Math.min(64*1024,remaining),buffer=output.subarray(offset,offset+size)
        const {bytesRead}=await handle.read(buffer,0,size,position)
        if(bytesRead<=0)return undefined
        position+=bytesRead;remaining-=bytesRead;offset+=bytesRead
      }
      return output.toString('utf8')
    }finally{await handle.close()}
  }

  private async readSequenceIndex(id:string):Promise<{sequence:number;bytes:number;lastLineStart:number;lastLineBytes:number;lastLineSha256:string}|undefined>{
    const file=this.file(id),indexFile=this.sequenceIndexFile(id)
    let index:any,info:Awaited<ReturnType<typeof fs.stat>>
    try{[index,info]=await Promise.all([fs.readFile(indexFile,'utf8').then(JSON.parse),fs.stat(file)])}
    catch(error){if((error as {code?:string}).code==='ENOENT')return undefined;return undefined}
    if(index?.version!==1||!Number.isSafeInteger(index.sequence)||index.sequence<1||!Number.isSafeInteger(index.bytes)||index.bytes>info.size
      ||!Number.isSafeInteger(index.lastLineStart)||!Number.isSafeInteger(index.lastLineBytes)||index.lastLineBytes<2
      ||index.lastLineStart<0||index.lastLineStart+index.lastLineBytes+1!==index.bytes
      ||typeof index.lastLineSha256!=='string')return undefined
    const lastLine=await this.readFileRange(file,index.lastLineStart,index.lastLineBytes)
    if(!lastLine||crypto.createHash('sha256').update(lastLine).digest('hex')!==index.lastLineSha256)return undefined
    try{const event=JSON.parse(lastLine) as SessionEvent;if(Number(event.sequence)!==index.sequence)return undefined}catch{return undefined}
    // The append-only JSONL remains authoritative. The full history is scanned
    // once per SessionStore process; this checkpoint validates its terminal
    // record and byte boundary on subsequent appends.
    return {sequence:index.sequence,bytes:index.bytes,lastLineStart:index.lastLineStart,lastLineBytes:index.lastLineBytes,lastLineSha256:index.lastLineSha256}
  }

  private async writeSequenceIndex(id:string,sequence:number,line:string){
    const file=this.file(id),target=this.sequenceIndexFile(id),lineBytes=Buffer.byteLength(line)
    let temporary:string|undefined
    try{
      const info=await fs.stat(file)
      const existing=await this.readSequenceIndex(id)
      const shouldCheckpoint=!existing || sequence-existing.sequence>=SEQUENCE_CHECKPOINT_EVENT_INTERVAL || info.size-existing.bytes>=SEQUENCE_CHECKPOINT_BYTE_INTERVAL
      const diagnostics=this.stateLockDiagnosticsValue
      diagnostics.lastLogBytes=info.size
      diagnostics.lastSequence=sequence
      if(!shouldCheckpoint)return
      const index={version:1,sequence,bytes:info.size,lastLineStart:info.size-lineBytes-1,lastLineBytes:lineBytes,lastLineSha256:crypto.createHash('sha256').update(line).digest('hex')}
      temporary=`${target}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
      await fs.writeFile(temporary,JSON.stringify(index)+'\n',{encoding:'utf8',mode:0o600,flag:'wx'})
      await fs.rename(temporary,target)
    }catch{
      // The JSONL append has already succeeded. A checkpoint failure must not
      // turn a committed event into an apparent failed operation; a later
      // append can recover by scanning the authoritative log.
      this.validatedSequenceIndexes.delete(id)
      this.stateLockDiagnosticsValue.sequenceIndexWriteFailures++
      if(temporary)await fs.rm(temporary,{force:true}).catch(()=>{})
    }
  }

  private async sequenceAfterCheckpoint(id:string,index:{sequence:number;bytes:number}):Promise<number>{
    const file=this.file(id),info=await fs.stat(file),suffixBytes=info.size-index.bytes
    if(suffixBytes===0)return index.sequence
    if(suffixBytes<0)throw new Error('Session sequence checkpoint points beyond the durable JSONL log')
    if(suffixBytes>SEQUENCE_SUFFIX_MAX_BYTES)return await this.scanDurableSequence(id)
    const handle=await fs.open(file,'r')
    try{
      const buffer=Buffer.allocUnsafe(suffixBytes)
      const {bytesRead}=await handle.read(buffer,0,suffixBytes,index.bytes)
      if(bytesRead!==suffixBytes)throw new Error('Unable to read complete session JSONL suffix after sequence checkpoint')
      const text=buffer.toString('utf8')
      if(!text.endsWith('\n'))throw new Error('Session JSONL suffix contains an incomplete trailing event')
      let expected=index.sequence+1
      const lines=text.split('\n')
      for(let i=0;i<lines.length-1;i++){
        const line=lines[i]!
        if(!line.trim())continue
        let event:SessionEvent
        try{event=JSON.parse(line) as SessionEvent}catch(error){throw new Error(`Corrupt session log after sequence checkpoint at suffix line ${i+1}: ${(error as Error).message}`)}
        const candidate=Number.isSafeInteger(event.sequence)&&Number(event.sequence)>0?Number(event.sequence):expected
        if(candidate!==expected)throw new Error(`Session durable event sequence is not contiguous after checkpoint: expected ${expected}, found ${candidate}`)
        expected++
      }
      return expected-1
    }finally{await handle.close()}
  }

  private async scanDurableSequence(id:string):Promise<number>{
    let events:SessionEvent[]=[]
    try{events=await this.readEventsRaw(id)}catch(error){if((error as {code?:string}).code==='ENOENT')return 0;throw error}
    let expected=1
    for(let i=0;i<events.length;i++){
      const candidate=Number.isSafeInteger(events[i]?.sequence)&&Number(events[i]?.sequence)>0?Number(events[i]!.sequence):expected
      if(candidate!==expected)throw new Error(`Session durable event sequence is not contiguous: expected ${expected}, found ${candidate} at event ${i+1}`)
      expected++
    }
    return expected-1
  }

  private async nextDurableSequence(id:string):Promise<number>{
    if(!this.validatedSequenceIndexes.has(id)){
      const maximum=await this.scanDurableSequence(id)
      const index=await this.readSequenceIndex(id)
      this.validatedSequenceIndexes.add(id)
      if(index&&index.sequence>maximum)this.stateLockDiagnosticsValue.sequenceIndexRebuilds++
      return maximum+1
    }
    const index=await this.readSequenceIndex(id)
    if(index)return (await this.sequenceAfterCheckpoint(id,index))+1
    this.stateLockDiagnosticsValue.sequenceIndexRebuilds++
    return (await this.scanDurableSequence(id))+1
  }

  private async readTrailingEventLine(id:string):Promise<{lineStart:number;line:string;terminated:boolean}|undefined>{
    const file=this.file(id),handle=await fs.open(file,'r')
    try{
      const info=await handle.stat()
      if(info.size===0)return undefined
      const last=Buffer.allocUnsafe(1)
      await handle.read(last,0,1,info.size-1)
      const terminated=last[0]===10
      let endExclusive=terminated?info.size-1:info.size
      // Ignore trailing empty JSONL records using chunked backward reads.
      const nlBuf=Buffer.allocUnsafe(Math.min(4096,endExclusive))
      while(endExclusive>0){
        const length=Math.min(nlBuf.length,endExclusive)
        const start=endExclusive-length
        const {bytesRead}=await handle.read(nlBuf,0,length,start)
        if(bytesRead<=0)break
        let nonNewline=-1
        for(let i=bytesRead-1;i>=0;i--){
          if(nlBuf[i]!==10){nonNewline=i;break}
        }
        if(nonNewline>=0){endExclusive=start+nonNewline+1;break}
        endExclusive=start
      }
      if(endExclusive===0)return undefined
      let cursor=endExclusive,lineStart=0
      while(cursor>0){
        const length=Math.min(64*1024,cursor),start=cursor-length,chunk=Buffer.allocUnsafe(length)
        const {bytesRead}=await handle.read(chunk,0,length,start)
        if(bytesRead<=0)break
        const newline=chunk.subarray(0,bytesRead).lastIndexOf(10)
        if(newline>=0){lineStart=start+newline+1;break}
        cursor=start
      }
      const length=endExclusive-lineStart
      const bytes=Buffer.allocUnsafe(length)
      const {bytesRead}=await handle.read(bytes,0,length,lineStart)
      if(bytesRead!==length)throw new Error('Unable to read complete trailing session event')
      if(bytes.toString('utf8').trim().length===0)return undefined
      return {lineStart,line:bytes.toString('utf8'),terminated}
    }finally{await handle.close()}
  }

  private async repairTrailingPartialEvent(id:string){
    let trailing:{lineStart:number;line:string;terminated:boolean}|undefined
    try{trailing=await this.readTrailingEventLine(id)}catch(error){if((error as {code?:string}).code==='ENOENT')return;throw error}
    if(!trailing)return
    try{
      JSON.parse(trailing.line)
      if(!trailing.terminated)await fs.appendFile(this.file(id),'\n')
    }catch(error){
      if(error instanceof SyntaxError){
        if(trailing.terminated)throw new Error(`Corrupt trailing session event: ${(error as Error).message}`)
        await fs.truncate(this.file(id),trailing.lineStart)
        return
      }
      throw error
    }
  }

  private async appendCore(id:string,event:SessionEvent){
    await ensureDir(this.root)
    await this.repairTrailingPartialEvent(id)
    const sequence=await this.nextDurableSequence(id)
    const enriched=enrichStoredEvent(id,event,sequence)
    const line=JSON.stringify(enriched)
    await fs.appendFile(this.file(id),line+'\n')
    await this.writeSequenceIndex(id,sequence,line)
    this.events?.publishDurable(toDurableEventEnvelope(id,enriched,sequence))
    return enriched
  }

  private async appendUnlocked(id:string,event:SessionEvent){
    if(this.mutationContext.getStore()?.has(id))return await this.appendCore(id,event)
    const lease=await this.acquireStateLease(id,'append')
    try{return await this.appendCore(id,event)}finally{await this.releaseStateLease(lease)}
  }

  async append(id:string,event:SessionEvent){
    if(this.mutationContext.getStore()?.has(id)) return await this.appendUnlocked(id,event)
    return await this.withSessionLock(id,()=>this.appendUnlocked(id,event))
  }
  async currentSequence(id:string):Promise<import('../protocol/types.js').DurableSequence>{
    if(this.validatedSequenceIndexes.has(id)){
      const index=await this.readSequenceIndex(id)
      if(index)return await this.sequenceAfterCheckpoint(id,index) as import('../protocol/types.js').DurableSequence
      this.stateLockDiagnosticsValue.sequenceIndexRebuilds++
    }
    const maximum=await this.scanDurableSequence(id)
    this.validatedSequenceIndexes.add(id)
    return maximum as import('../protocol/types.js').DurableSequence
  }

  async revision(id:string):Promise<string>{
    let events:SessionEvent[]=[]
    try{events=await this.readEventsRaw(id)}catch(error){
      if((error as {code?:string}).code==='ENOENT')return crypto.createHash('sha256').update(`${id}\0empty`).digest('hex')
      throw error
    }
    const last=events.at(-1)
    const sequence=await this.currentSequence(id)
    const eventId=last?.eventId ?? (last ? enrichStoredEvent(id,last,Number(sequence||events.length)).eventId : 'none')
    return crypto.createHash('sha256').update(canonicalJson({sessionId:id,sequence,eventId})).digest('hex')
  }

  async durableEvents(id:string,after=0,limit=100):Promise<{events:DurableEventEnvelope[];hasMore:boolean;currentSequence:import('../protocol/types.js').DurableSequence}>{
    if(after<0||!Number.isSafeInteger(after))throw new Error('Invalid durable event cursor')
    const size=Math.max(1,Math.min(100,Math.floor(limit)))
    const current=await this.currentSequence(id)
    if(after===current)return {events:[],hasMore:false,currentSequence:current}
    const rawEvents=await this.readEventsRaw(id)
    const mapped:DurableEventEnvelope[]=[]
    for(let i=0;i<rawEvents.length;i++){
      const raw=rawEvents[i]!
      const sequence=Number.isSafeInteger(raw.sequence)&&Number(raw.sequence)>0?Number(raw.sequence):i+1
      if(sequence<=after)continue
      const event=enrichStoredEvent(id,raw,sequence) as SessionEvent
      mapped.push(toDurableEventEnvelope(id,event,sequence))
    }
    let previous=after
    for(const event of mapped){
      if(event.sequence<=previous) throw new Error(`Session durable event sequence is not strictly increasing: ${previous} -> ${event.sequence}`)
      previous=event.sequence
    }
    const page=mapped.slice(0,size)
    return {events:page,hasMore:mapped.length>size,currentSequence:current}
  }

  async getCommandReceipt(id:string,key:string):Promise<{key:string;fingerprint:string;receipt:CommandReceipt}|undefined>{
    const loaded=await this.load(id)
    for(let i=loaded.events.length-1;i>=0;i--){
      const event=loaded.events[i]
      if(event?.type!=='command.receipt')continue
      if(String(event.data?.key||'')!==key)continue
      if(!event.data?.receipt)return undefined
      return {key,fingerprint:String(event.data.fingerprint||''),receipt:event.data.receipt as CommandReceipt}
    }
    return undefined
  }

  async appendCommandReceipt(id:string,key:string,fingerprint:string,receipt:CommandReceipt){
    await this.append(id,{type:'command.receipt',ts:Date.now(),data:{key,fingerprint,receipt}})
  }

  async interactionStates(id:string):Promise<InteractionRequestState[]>{
    const loaded=await this.load(id)
    const states=new Map<string,InteractionRequestState>()
    for(const event of loaded.events){
      const data=event.data||{}
      const requestId=typeof data.requestId==='string'?data.requestId:''
      if(!requestId)continue
      if(event.type==='permission.asked'){
        const prior=states.get(requestId)
        if(prior && prior.kind==='permission' && prior.status!=='pending') continue
        states.set(requestId,{kind:'permission',requestId,sessionId:id,revision:Math.max(Number(data.revision||1),prior?.revision||0),status:'pending',tool:String(data.tool||''),...(typeof data.toolCallId==='string'?{toolCallId:data.toolCallId}:{}),action:String(data.action||''),resources:Array.isArray(data.resources)?data.resources.map(String):[],...(typeof data.originSessionId==='string'?{originSessionId:data.originSessionId}:{}),...(typeof data.taskId==='string'?{taskId:data.taskId}:{}),...(typeof data.specialistRole==='string'?{specialistRole:data.specialistRole}:{}),createdAt:Number(data.createdAt||event.ts)})
        continue
      }
      if(event.type==='permission.resolved' || event.type==='permission.cancelled'){
        const prior=states.get(requestId)
        if(!prior||prior.kind!=='permission')continue
        const status=event.type==='permission.cancelled'?'cancelled':'resolved'
        states.set(requestId,{...prior,status,resolvedAt:Number(data.resolvedAt||event.ts),revision:prior.revision+1,...(event.type==='permission.cancelled'&&typeof data.reason==='string'?{cancelReason:data.reason}:{}),resolution:event.type==='permission.resolved'?data.resolution:undefined})
        continue
      }
      if(event.type==='question.asked'){
        const questions=Array.isArray(data.questions)?data.questions.map((q:any,i:number)=>({id:String(q?.id||`q_${i+1}`),question:String(q?.question||''),...(Array.isArray(q?.options)?{options:q.options.map((o:any)=>({label:String(o?.label||''),description:o?.description===undefined?undefined:String(o.description)})).filter((o:any)=>o.label)}:{}),...(q?.multiple!==undefined||q?.multi!==undefined?{multi:Boolean(q?.multiple??q?.multi)}:{})})):[]
        const prior=states.get(requestId)
        if(prior && prior.kind==='question' && prior.status!=='pending') continue
        states.set(requestId,{kind:'question',requestId,sessionId:id,revision:Math.max(Number(data.revision||1),prior?.revision||0),status:'pending',questions,createdAt:Number(data.createdAt||event.ts)})
        continue
      }
      if(event.type==='question.replied' || event.type==='question.rejected' || event.type==='question.cancelled'){
        const prior=states.get(requestId)
        if(!prior||prior.kind!=='question')continue
        states.set(requestId,{...prior,status:event.type==='question.replied'?'replied':event.type==='question.rejected'?'rejected':'cancelled',resolvedAt:Number(data.resolvedAt||event.ts),revision:prior.revision+1,resolution:{commandId:String(data.commandId||''),clientId:String(data.clientId||'runtime'),disposition:event.type==='question.replied'?'replied':event.type==='question.rejected'?'rejected':'cancelled',...(Array.isArray(data.answers)?{answers:data.answers.map((a:any)=>Array.isArray(a)?a.map(String):[String(a)])}:{})}})
      }
    }
    return [...states.values()]
  }


  async waitForInteractionResolution(id:string,requestId:string,signal?:AbortSignal,timeoutMs=86_400_000){
    // Subscribe before reading the durable projection. The event bus is only a
    // wakeup; the append-only session log remains the source of truth.
    const subscription=this.events?.subscribe(id)
    const timeout=Math.max(1,timeoutMs)
    let timer:ReturnType<typeof setTimeout>|undefined
    let abortListener:(()=>void)|undefined
    try {
      const timeoutPromise=new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(new Error(`Interaction request timed out: ${requestId}`)),timeout)
      })
      // A shutdown can abort before the first durable-state read finishes. Mark
      // these long-lived race branches handled immediately; Promise.race below
      // still observes and propagates their rejection to the waiter.
      void timeoutPromise.catch(()=>undefined)
      const abortPromise=signal ? new Promise<never>((_,reject)=>{
        abortListener=()=>reject(new Error(`Interaction ${requestId} cancelled`))
        signal.addEventListener('abort',abortListener,{once:true})
        if(signal.aborted)abortListener()
      }) : undefined
      if(abortPromise)void abortPromise.catch(()=>undefined)

      while(true){
        const state=await this.getInteractionState(id,requestId)
        if(!state) throw new Error(`Interaction request not found: ${requestId}`)
        if(state.status!=='pending') return state
        if(signal?.aborted) throw new Error(`Interaction ${requestId} cancelled`)
        const changed=subscription?.waitForChange() ?? new Promise<boolean>(resolve=>setTimeout(()=>resolve(true),100))
        try {
          await Promise.race([changed,timeoutPromise,...(abortPromise?[abortPromise]:[])])
        } catch(error) {
          // An abort/timeout can race with a durable reply. Re-read before
          // rejecting so the committed first-writer decision always wins.
          const latest=await this.getInteractionState(id,requestId)
          if(latest && latest.status!=='pending') return latest
          throw error
        }
      }
    } finally {
      if(signal&&abortListener) signal.removeEventListener('abort',abortListener)
      if(timer)clearTimeout(timer)
      subscription?.close()
    }
  }

  async pendingInteractions(id:string):Promise<InteractionRequestState[]>{
    return (await this.interactionStates(id)).filter(state=>state.status==='pending')
  }

  /**
   * Reconcile runtime-owned state left pending by a process that exited without
   * graceful shutdown. Call only after the workspace daemon lease is acquired.
   */
  async recoverOrphanedRuntimeState(cwd:string,ownerId:string,preserveSessionIds:ReadonlySet<string>=new Set()){
    const workspace=path.resolve(cwd)
    const sessions=await this.listForWorkspace(workspace)
    let permissionsCancelled=0
    let questionsCancelled=0
    let turnsInterrupted=0
    let taskSessionsPreserved=0
    for(const meta of sessions){
      const id=String(meta.id||'')
      if(!id)continue
      if(preserveSessionIds.has(id)){taskSessionsPreserved++;continue}
      const loaded=await this.load(id)
      if(!loaded.meta||path.resolve(loaded.meta.cwd)!==workspace)continue
      for(const interaction of await this.pendingInteractions(id)){
        try{
          if(interaction.kind==='permission'){
            const result=await this.cancelPermission(id,interaction.requestId,'daemon-restart')
            if(result.applied)permissionsCancelled++
          }else{
            const result=await this.resolveQuestion(id,interaction.requestId,{
              commandId:`daemon-recovery-${ownerId}-${interaction.requestId}`,
              clientId:`daemon-recovery:${ownerId}`,
              disposition:'cancelled',
            })
            if(result.applied)questionsCancelled++
          }
        }catch(error){
          // A reply committed during recovery wins. Other errors remain visible
          // to the caller rather than silently leaving runtime state ambiguous.
          const latest=await this.getInteractionState(id,interaction.requestId).catch(()=>undefined)
          if(latest?.status==='pending')throw error
        }
      }
      const turnState=new Map<string,{turn:TurnRecord;terminal:boolean}>()
      for(const event of loaded.events){
        if(event.type!=='turn'||!event.data||typeof event.data!=='object')continue
        const turn=event.data as TurnRecord
        if(!turn.id)continue
        if(turn.status==='started')turnState.set(turn.id,{turn,terminal:false})
        else if(['committed','failed','interrupted'].includes(turn.status)){
          const current=turnState.get(turn.id)
          if(current)current.terminal=true
        }
      }
      for(const {turn,terminal} of turnState.values()){
        if(terminal)continue
        const interruptedAt=Date.now()
        await this.append(id,{type:'turn',ts:interruptedAt,data:{
          ...turn,
          status:'interrupted',
          interruptedAt,
          recovery:{reason:'daemon-restart',ownerId},
        }})
        turnsInterrupted++
      }
    }
    return {sessionsChecked:sessions.length,taskSessionsPreserved,permissionsCancelled,questionsCancelled,turnsInterrupted}
  }

  private async readFirstLine(filePath:string,maxBytes=1024*1024):Promise<string>{
    const handle=await fs.open(filePath,'r')
    try{
      const chunkSize=8192
      const chunk=Buffer.allocUnsafe(chunkSize)
      const parts:Uint8Array[]=[]
      let total=0
      let position=0
      while(total<maxBytes){
        const toRead=Math.min(chunkSize,maxBytes-total)
        const {bytesRead}=await handle.read(chunk,0,toRead,position)
        if(bytesRead<=0)break
        const view=chunk.subarray(0,bytesRead)
        const nl=view.indexOf(10)
        if(nl>=0){
          parts.push(view.subarray(0,nl))
          return Buffer.concat(parts).toString('utf8')
        }
        parts.push(Buffer.from(view))
        total+=bytesRead
        position+=bytesRead
      }
      return Buffer.concat(parts).toString('utf8')
    }finally{
      await handle.close()
    }
  }

  async listForWorkspace(cwd:string){
    await ensureDir(this.root)
    const workspace=path.resolve(cwd)
    const files=(await fs.readdir(this.root)).filter((name:string)=>name.endsWith('.jsonl')).sort().reverse()
    const output:any[]=[]
    for(const file of files){
      try{
        const first=await this.readFirstLine(path.join(this.root,file))
        const meta=JSON.parse(first).data
        if(meta&&typeof meta.id==='string'&&typeof meta.cwd==='string'&&path.resolve(meta.cwd)===workspace)output.push(meta)
      }catch{}
    }
    return output
  }

  async getInteractionState(id:string,requestId:string):Promise<InteractionRequestState|undefined>{
    return (await this.interactionStates(id)).find(state=>state.requestId===requestId)
  }

  async resolvePermission(id:string,requestId:string,resolution:PermissionResolution){
    return await this.withSessionMutation(id,async()=>{
      const request=await this.getInteractionState(id,requestId)
      if(!request||request.kind!=='permission')throw new Error(`Permission request not found: ${requestId}`)
      const result=firstWriterWins(request,resolution)
      if(result.applied){
        await this.append(id,{type:resolution.decision==='deny'?'permission.resolved':'permission.resolved',ts:Date.now(),data:{requestId,resolvedAt:result.request.resolvedAt,resolution}})
      }
      return result
    })
  }

  async cancelPermission(id:string,requestId:string,reason='cancelled'){
    return await this.withSessionMutation(id,async()=>{
      const request=await this.getInteractionState(id,requestId)
      if(!request||request.kind!=='permission')throw new Error(`Permission request not found: ${requestId}`)
      if(request.status!=='pending')return {applied:false as const,reason:'already-resolved' as const,request}
      const resolvedAt=Date.now()
      await this.append(id,{type:'permission.cancelled',ts:resolvedAt,data:{requestId,reason,resolvedAt}})
      const cancelled=await this.getInteractionState(id,requestId)
      if(!cancelled||cancelled.kind!=='permission')throw new Error(`Permission request disappeared while being cancelled: ${requestId}`)
      return {applied:true as const,request:cancelled}
    })
  }

  async resolveQuestion(id:string,requestId:string,resolution:QuestionResolution){
    return await this.withSessionMutation(id,async()=>{
      const request=await this.getInteractionState(id,requestId)
      if(!request||request.kind!=='question')throw new Error(`Question request not found: ${requestId}`)
      const result=firstWriterWins(request,resolution)
      if(result.applied){
        const eventType=resolution.disposition==='replied'?'question.replied':resolution.disposition==='rejected'?'question.rejected':'question.cancelled'
        await this.append(id,{type:eventType,ts:Date.now(),data:{requestId,commandId:resolution.commandId,clientId:resolution.clientId,answers:resolution.answers??[],resolvedAt:result.request.resolvedAt}})
      }
      return result
    })
  }

  private async assertCwd(id:string,cwd:string){
    const loaded=await this.load(id)
    const expected=path.resolve(loaded.meta?.cwd||'')
    const actual=path.resolve(cwd)
    if(!loaded.meta) throw new Error(`Invalid session: ${id}`)
    if(expected!==actual) throw new Error(`Session belongs to ${loaded.meta.cwd}; refusing to operate on ${cwd}`)
  }

  /**
   * Admit a task completion exactly once. The task ID is the idempotency key,
   * so a worker/recovery retry after a crash cannot create duplicate parent
   * messages when the notification append succeeded but task state did not.
   */
  async appendTaskNotificationOnce(id:string,notification:Record<string,unknown>):Promise<boolean>{
    const taskId=String(notification.taskId||'').trim()
    if(!taskId) throw new Error('Task notification requires a taskId')
    return await this.withSessionMutation(id,async()=>{
      const loaded=await this.load(id)
      const exists=loaded.events.some((event:SessionEvent)=>event.type==='task.notification'&&String(event.data?.taskId||'')===taskId)
      if(exists) return false
      await this.appendUnlocked(id,{type:'task.notification',ts:Date.now(),data:{...notification,taskId}})
      return true
    })
  }

  /**
   * Consume pending task results into the current turn atomically. Persisting
   * the model-visible message and its consumed marker under one session
   * mutation prevents a crash between acknowledgement and message append
   * from losing a child result.
   */
  async consumeTaskNotifications(id:string,turnId:string):Promise<Array<{notification:any;message:ChatMessage}>>{
    if(!turnId) throw new Error('Task notification consumption requires an active turnId')
    return await this.withSessionMutation(id,async()=>{
      const loaded=await this.load(id)
      const notifications=loaded.events.filter((event:SessionEvent)=>event.type==='task.notification').map(event=>event.data).filter(Boolean)
      const consumed=new Set(loaded.events.flatMap((event:SessionEvent)=>{
        if(event.type==='task.notification.consumed') return [String(event.data?.taskId||'')]
        if(event.type==='message'&&event.data?.taskNotification?.taskId) return [String(event.data.taskNotification.taskId)]
        return []
      }))
      const seen=new Set<string>()
      const pending=notifications.filter((item:any)=>{
        const taskId=String(item?.taskId||'')
        if(!taskId||consumed.has(taskId)||seen.has(taskId)) return false
        seen.add(taskId)
        return true
      })
      const admitted:Array<{notification:any;message:ChatMessage}> = []
      for(const item of pending){
        const status=String(item.status||'completed')
        const summary=String(item.summary||'No completion summary was recorded.').trim()
        const taskId=String(item.taskId)
        const childSessionId=item.childSessionId?String(item.childSessionId):''
        const outputPath=item.outputPath?String(item.outputPath):''
        const noteParts=[`<task-notification id="${taskId}" state="${status}">`,summary,childSessionId?`child_session=${childSessionId}`:'',outputPath?`output_path=${outputPath}`:'','</task-notification>'].filter(Boolean)
        const message:ChatMessage={role:'user',content:noteParts.join('\n')}
        await this.appendUnlocked(id,{type:'message',ts:Date.now(),data:{message,turnId,taskNotification:{taskId,completedAt:item.completedAt}}})
        admitted.push({notification:item,message})
      }
      return admitted
    })
  }

  async appendTodo(id:string,items:any[],previous?:any[]){await this.append(id,{type:'todo',ts:Date.now(),data:{items,previous:previous||[]}})}
  async getTodo(id:string){const loaded=await this.load(id);const e=[...loaded.events].reverse().find((x:SessionEvent)=>x.type==='todo');return Array.isArray(e?.data?.items)?e.data.items:[]}
  async appendQuestionAsked(id:string,data:any){await this.append(id,{type:'question.asked',ts:Date.now(),data:{...data,createdAt:data.createdAt??Date.now(),revision:data.revision??1}})}
  async appendQuestionReplied(id:string,data:any){await this.append(id,{type:'question.replied',ts:Date.now(),data:{...data,resolvedAt:data.resolvedAt??Date.now()}})}
  async appendQuestionRejected(id:string,data:any){await this.append(id,{type:'question.rejected',ts:Date.now(),data:{...data,resolvedAt:data.resolvedAt??Date.now()}})}
  async appendQuestionCancelled(id:string,data:any){await this.append(id,{type:'question.cancelled',ts:Date.now(),data:{...data,resolvedAt:data.resolvedAt??Date.now()}})}
  async getQuestion(id:string,requestId:string){const loaded=await this.load(id);for(let i=loaded.events.length-1;i>=0;i--){const e=loaded.events[i];if(e?.type==='question.replied' || e?.type==='question.rejected' || e?.type==='question.cancelled'){if(String(e.data?.requestId||'')===requestId)return e.data}}return undefined}
  async getQuestionState(id:string,requestId:string){const pending=await this.pendingInteractions(id);const current=pending.find(state=>state.kind==='question'&&state.requestId===requestId);if(current)return current;const loaded=await this.load(id);for(let i=loaded.events.length-1;i>=0;i--){const e=loaded.events[i];if(String(e?.data?.requestId||'')!==requestId)continue;if(e.type==='question.asked'){const states=await this.pendingInteractions(id);return states.find(state=>state.kind==='question'&&state.requestId===requestId)}if(['question.replied','question.rejected','question.cancelled'].includes(e.type)){const all=await this.pendingInteractions(id);return all.find(state=>state.kind==='question'&&state.requestId===requestId)} }return undefined}
  async appendPermissionAsked(id:string,data:any){await this.append(id,{type:'permission.asked',ts:Date.now(),data:{...data,createdAt:data.createdAt??Date.now(),revision:data.revision??1}})}
  async appendPermissionResolved(id:string,data:any){await this.append(id,{type:'permission.resolved',ts:Date.now(),data:{...data,resolvedAt:data.resolvedAt??Date.now()}})}
  async appendPermissionCancelled(id:string,data:any){await this.append(id,{type:'permission.cancelled',ts:Date.now(),data:{...data,resolvedAt:data.resolvedAt??Date.now()}})}
  async appendWorkflow(id:string,data:any){await this.append(id,{type:'workflow',ts:Date.now(),data})}
  async saveContextCheckpoint(id:string,data:any){
    return await this.withSessionLock(id,async()=>{
      const loaded=await this.load(id)
      const history=this.historyState(loaded.events)
      const latest=loaded.events.filter((event:SessionEvent)=>event.type==='context.checkpoint').at(-1)?.data
      if(latest && latest.turnId && !history.active.includes(latest.turnId) && latest.turnId!==data.turnId) {
        await this.appendUnlocked(id,{type:'context.checkpoint',ts:Date.now(),data})
        return data
      }
      if(latest && latest.sessionId===id && latest.turnId===data.turnId && latest.epoch===data.epoch && latest.projectionHash===data.projectionHash && latest.summaryRevision===data.summaryRevision) return latest
      await this.appendUnlocked(id,{type:'context.checkpoint',ts:Date.now(),data})
      return data
    })
  }
  async latestContextCheckpoint(id:string){
    const loaded=await this.load(id)
    const state=this.historyState(loaded.events)
    for(let i=loaded.events.length-1;i>=0;i--){
      const event=loaded.events[i]
      if(event?.type!=='context.checkpoint' || !event.data) continue
      const sequence=Number(event.sequence||i+1)
      if(sequence<=state.resetSequence) continue
      const turnId=event.data.turnId
      if(turnId && !state.active.includes(turnId)) continue
      return event.data
    }
    return undefined
  }
  private liveSnapshotIds(state:{active:string[];redo:string[];turns:Map<string,TurnRecord>},events:SessionEvent[]=[]) {
    const keep=new Set<string>()
    for (const id of [...state.active,...state.redo]) {
      const turn=state.turns.get(id)
      if (!turn) continue
      keep.add(turn.beforeSnapshot)
      if (turn.afterSnapshot) keep.add(turn.afterSnapshot)
      if (turn.afterProtectedSnapshot) keep.add(turn.afterProtectedSnapshot)
    }
    for (const event of events) {
      if (event.type!=='checkpoint') continue
      const snapshotId=event.data?.snapshotId
      if (typeof snapshotId==='string' && snapshotId) keep.add(snapshotId)
    }
    return keep
  }
  async beginTurn(id:string,cwd:string,messages:ChatMessage[],prompt?:string){
    if(SESSION_BUSY.has(this.file(id))) throw new Error('Session is busy: another turn is already running')
    await this.acquireMutationLease(id)
    SESSION_BUSY.add(this.file(id))
    const beginTurnResult:{turn?:TurnRecord}={}
    try {
      await this.withSessionLock(id,async()=>{
        const loaded=await this.load(id)
        await this.assertCwd(id,cwd)
        const state=this.historyState(loaded.events)
        const branching=state.redo.length>0
        let refreshed=loaded
        let refreshedState=state
        if(branching){
          await this.appendUnlocked(id,{type:'branch',ts:Date.now(),data:{reason:'new-turn'}})
          refreshed=await this.load(id)
          refreshedState=this.historyState(refreshed.events)
        }
        const snapshots=this.snapshotStore(cwd,id)
        await snapshots.cleanupIfDue(this.liveSnapshotIds(refreshedState,refreshed.events),branching)
        const snapshot=await snapshots.create('before-turn')
        const turn:TurnRecord={id:crypto.randomBytes(8).toString('hex'),prompt,beforeSnapshot:snapshot,started:Date.now(),beforeMessageCount:messages.length,status:'started'}
        await this.appendUnlocked(id,{type:'turn',ts:turn.started,data:turn})
        beginTurnResult.turn=turn
      })
      return beginTurnResult.turn!
    } catch(error) {
      SESSION_BUSY.delete(this.file(id))
      await this.releaseTurnLease(id).catch(()=>{})
      throw error
    }
  }
  async commitTurn(id:string,cwd:string,turn:TurnRecord,messages:ChatMessage[]){
    if(!SESSION_BUSY.has(this.file(id))) throw new Error('Turn is not active')
    try {
      return await this.withSessionLock(id,async()=>{
        await this.assertCwd(id,cwd)
        const snapshots=this.snapshotStore(cwd,id)
        const {afterSnapshot,afterProtectedSnapshot}=await snapshots.createTurnEndPair(turn.beforeSnapshot)
        const committed:TurnRecord={...turn,afterSnapshot,afterProtectedSnapshot,afterMessageCount:messages.length,committed:Date.now(),status:'committed'}
        await this.appendUnlocked(id,{type:'turn',ts:committed.committed!,data:committed})
        return committed
      })
    } finally {
      SESSION_BUSY.delete(this.file(id))
      await this.releaseTurnLease(id).catch(()=>{})
    }
  }
  private historyState(events:SessionEvent[]){
    const active:string[]=[]; const redo:string[]=[]; const turns=new Map<string,TurnRecord>();
    let resetSequence=0
    let restoredBaseMessages:ChatMessage[]|undefined
    for(let index=0;index<events.length;index++){
      const e=events[index]
      const sequence=Number.isSafeInteger(e.sequence)&&Number(e.sequence)>0?Number(e.sequence):index+1
      if(e.type==='checkpoint.restore'){
        resetSequence=sequence
        active.length=0
        redo.length=0
        restoredBaseMessages=Array.isArray(e.data?.messages)?structuredClone(e.data.messages):[]
        continue
      }
      if(e.type==='turn' && e.data?.status==='committed'){ const t=e.data as TurnRecord; turns.set(t.id,t); active.push(t.id); redo.length=0 }
      else if(e.type==='undo'){ const id=e.data?.turnId; if(active[active.length-1]===id){ active.pop(); redo.push(id) } }
      else if(e.type==='redo'){ const id=e.data?.turnId; if(redo[redo.length-1]===id){ redo.pop(); active.push(id) } }
      else if(e.type==='branch'){ redo.length=0 }
    }
    return {active,redo,turns,resetSequence,restoredBaseMessages}
  }
  async undo(id:string,cwd:string){
    if(SESSION_BUSY.has(this.file(id))) throw new Error('Session is busy: cannot undo while a turn is running')
    const lease=await this.acquireMutationLease(id)
    try{
      return await this.withSessionLock(id,async()=>{
        if(SESSION_BUSY.has(this.file(id))) throw new Error('Session is busy: cannot undo while a turn is running')
        await this.assertCwd(id,cwd)
      const loaded=await this.load(id); const state=this.historyState(loaded.events); const turnId=state.active[state.active.length-1]; if(!turnId) throw new Error('Nothing to undo')
      const turn=state.turns.get(turnId)!; if(!turn.afterSnapshot) throw new Error('Turn has no completed snapshot')
      const snapshots=this.snapshotStore(cwd,id)
      const current=await snapshots.create('undo-check',undefined,false)
      if(current!==turn.afterSnapshot) throw new Error('Working tree changed since the last agent turn; refusing to undo automatically. Review /diff first.')
      if(turn.afterProtectedSnapshot){
        const protectedCurrent=await snapshots.create('undo-protected-check',turn.beforeSnapshot,false)
        if(protectedCurrent!==turn.afterProtectedSnapshot) throw new Error('Working tree changed since the last agent turn; refusing to undo automatically. Review /diff first.')
      }
      await snapshots.restore(turn.beforeSnapshot)
        await this.appendUnlocked(id,{type:'undo',ts:Date.now(),data:{turnId}})
        return {turn,messages:(await this.load(id)).messages}
      })
    } finally {
      await this.releaseTurnLease(id).catch(()=>{})
    }
  }
  async redo(id:string,cwd:string){
    if(SESSION_BUSY.has(this.file(id))) throw new Error('Session is busy: cannot redo while a turn is running')
    const lease=await this.acquireMutationLease(id)
    try{
      return await this.withSessionLock(id,async()=>{
        if(SESSION_BUSY.has(this.file(id))) throw new Error('Session is busy: cannot redo while a turn is running')
        await this.assertCwd(id,cwd)
      const loaded=await this.load(id); const state=this.historyState(loaded.events); const turnId=state.redo[state.redo.length-1]; if(!turnId) throw new Error('Nothing to redo')
      const turn=state.turns.get(turnId)!; if(!turn.afterSnapshot) throw new Error('Turn has no completed snapshot')
      const snapshots=this.snapshotStore(cwd,id)
      const current=await snapshots.create('redo-check',undefined,false)
      if(current!==turn.beforeSnapshot) throw new Error('Working tree changed since undo; refusing to redo automatically. Review /diff first.')
      await snapshots.restore(turn.afterSnapshot)
        await this.appendUnlocked(id,{type:'redo',ts:Date.now(),data:{turnId}})
        return {turn,messages:(await this.load(id)).messages}
      })
    } finally {
      await this.releaseTurnLease(id).catch(()=>{})
    }
  }
  async checkpoint(id:string,messages:ChatMessage[],data:any={}){
    return await this.withSessionLock(id,async()=>{
      const loaded=await this.load(id)
      if(!loaded.meta) throw new Error(`Invalid session: ${id}`)
      const snapshots=this.snapshotStore(loaded.meta.cwd,id)
      const snapshot=await snapshots.create(data.label||'checkpoint')
      const sourceSequence=await this.currentSequence(id)
      const messageSnapshot=structuredClone(messages)
      const messageHash=crypto.createHash('sha256').update(canonicalJson(messageSnapshot)).digest('hex')
      const cp={schemaVersion:1,id:crypto.randomBytes(5).toString('hex'),ts:Date.now(),sourceSequence,messageCount:messageSnapshot.length,messageHash,snapshotId:snapshot,label:data.label||'manual',agent:data.agent,provider:data.provider,model:data.model,messages:messageSnapshot}
      await this.appendUnlocked(id,{type:'checkpoint',ts:cp.ts,data:cp})
      return cp
    })
  }
  async listCheckpoints(id:string){
    const loaded=await this.load(id)
    return loaded.events.filter((e:SessionEvent)=>e.type==='checkpoint').map((e:SessionEvent)=>{
      const d=e.data||{}
      return {schemaVersion:Number(d.schemaVersion||1),id:String(d.id),ts:Number(d.ts||e.ts),label:String(d.label||'manual'),messageCount:Number(d.messageCount||0),sourceSequence:Number(d.sourceSequence||e.sequence||0),snapshotId:d.snapshotId?String(d.snapshotId):undefined,agent:d.agent,provider:d.provider,model:d.model,messageHash:d.messageHash?String(d.messageHash):undefined}
    })
  }
  private resolveCheckpoint(checkpoints:any[],ref:string){
    const key=String(ref||'').trim().replace(/^#/,'')
    if(!key) return undefined
    const index=Number(key)
    if(Number.isInteger(index)&&index>=1&&index<=checkpoints.length) return checkpoints[index-1]
    const exact=checkpoints.find((cp:any)=>cp?.id===key)
    if(exact) return exact
    const prefix=checkpoints.filter((cp:any)=>typeof cp?.id==='string'&&cp.id.startsWith(key))
    return prefix.length===1?prefix[0]:undefined
  }
  async restoreCheckpoint(id:string,checkpointId:string){
    if(SESSION_BUSY.has(this.file(id))) throw new Error('Session is busy: cannot restore a checkpoint while a turn is running')
    return await this.withSessionMutation(id,async()=>{
      const loaded=await this.load(id)
      const checkpoints=loaded.events.filter((e:SessionEvent)=>e.type==='checkpoint').map((e:SessionEvent)=>e.data)
      const cp=this.resolveCheckpoint(checkpoints,checkpointId)
      if(!cp) throw new Error(`Checkpoint not found or ambiguous: ${checkpointId}`)
      if(!Array.isArray(cp.messages)) throw new Error(`Checkpoint ${checkpointId} is legacy metadata-only and cannot be restored safely`)
      if(cp.snapshotId){
        const snapshots=this.snapshotStore(loaded.meta?.cwd||'',''+id)
        await snapshots.restore(String(cp.snapshotId))
      }
      await this.appendUnlocked(id,{type:'checkpoint.restore',ts:Date.now(),data:{checkpointId:String(cp.id),messages:structuredClone(cp.messages),sourceSequence:Number(cp.sourceSequence||0),snapshotId:cp.snapshotId?String(cp.snapshotId):undefined,restoredAt:Date.now()}})
      const refreshed=await this.load(id)
      return {meta:refreshed.meta,messages:refreshed.messages,checkpoint:cp}
    })
  }
  async forkFromCheckpoint(id:string,checkpointId:string,options:{restoreWorkspace?:boolean}={}){
    const loaded=await this.load(id)
    if(!loaded.meta) throw new Error(`Invalid session: ${id}`)
    if(SESSION_BUSY.has(this.file(id))) throw new Error('Session is busy: cannot branch while a turn is running')
    const checkpoints=loaded.events.filter((e:SessionEvent)=>e.type==='checkpoint').map((e:SessionEvent)=>e.data)
    const cp=this.resolveCheckpoint(checkpoints,checkpointId)
    if(!cp) throw new Error(`Checkpoint not found or ambiguous: ${checkpointId}`)
    if(!Array.isArray(cp.messages)) throw new Error(`Checkpoint ${checkpointId} is legacy metadata-only and cannot be branched safely`)
    if(options.restoreWorkspace && cp.snapshotId){
      const snapshots=this.snapshotStore(loaded.meta.cwd,id)
      await snapshots.restore(String(cp.snapshotId))
    }
    const child=await this.create(loaded.meta.cwd,loaded.meta.model,{id,at:Number(cp.messageCount||0),checkpointId:String(cp.id),snapshotId:cp.snapshotId?String(cp.snapshotId):undefined})
    // Branching only copies immutable semantic state. Render/UI buffers are intentionally not persisted here.
    await this.append(child.id,{type:'branch',ts:Date.now(),data:{reason:'checkpoint',parentSessionId:id,checkpointId:String(cp.id),sourceSequence:Number(cp.sourceSequence||0),snapshotId:cp.snapshotId?String(cp.snapshotId):undefined,restoreWorkspace:Boolean(options.restoreWorkspace)}})
    for(const message of structuredClone(cp.messages)) await this.appendMessage(child.id,message)
    return child
  }
  async load(id:string){
    const rawEvents=await this.readEventsRaw(id)
    const events=rawEvents.map((event,index)=>enrichStoredEvent(id,event,Number.isSafeInteger(event.sequence)&&Number(event.sequence)>0?Number(event.sequence):index+1) as SessionEvent)
    const meta=events.find((e:SessionEvent)=>e.type==='meta')?.data as SessionMeta|undefined
    const indexedMessages:Array<{event:SessionEvent;index:number}>=[]
    for(let i=0;i<events.length;i++){
      const e=events[i]!
      if(e.type==='message') indexedMessages.push({event:e,index:i})
    }
    const state=this.historyState(events)
    const ordered=state.active.map(id=>state.turns.get(id)).filter(Boolean) as TurnRecord[]
    const rawWithSequence=indexedMessages.map(({event:e,index})=>({sequence:Number.isSafeInteger(e.sequence)&&Number(e.sequence)>0?Number(e.sequence):index+1,raw:e.data?.message ? {message:e.data.message as ChatMessage,turnId:e.data.turnId as string|undefined} : {message:e.data as ChatMessage}}))
    const base=rawWithSequence.filter(x=>x.sequence>state.resetSequence&&!x.raw.turnId).map(x=>x.raw.message)
    const byTurn=new Map<string,ChatMessage[]>()
    for(const x of rawWithSequence) if(x.sequence>state.resetSequence&&x.raw.turnId){const list=byTurn.get(x.raw.turnId)||[];list.push(x.raw.message);byTurn.set(x.raw.turnId,list)}
    const messages=[...(state.restoredBaseMessages||[]),...base]
    for(const turn of ordered) messages.push(...(byTurn.get(turn.id)||[]))
    return {meta,messages,events}
  }
  /**
   * Return transcript-safe messages while retaining task notifications in the
   * canonical history used by Agent.run(). Internal child results are model
   * context, not user-authored chat messages.
   */
  visibleMessages(loaded:{messages:ChatMessage[];events:SessionEvent[]}):ChatMessage[]{
    const internal=new Set(loaded.events
      .filter((event:SessionEvent)=>event.type==='message'&&event.data?.taskNotification?.taskId&&event.data?.message)
      .map((event:SessionEvent)=>event.data.message as ChatMessage))
    return loaded.messages.filter((message:ChatMessage)=>{
      if(internal.has(message)) return false
      return !(message.role==='user'&&typeof message.content==='string'&&/^<task-notification\b/i.test(message.content.trim()))
    })
  }
  async loadVisible(id:string){
    const loaded=await this.load(id)
    return {...loaded,messages:this.visibleMessages(loaded)}
  }

  async appendMessage(id:string,message:ChatMessage,turnId?:string){ await this.append(id,{type:'message',ts:Date.now(),data:turnId?{message,turnId}:message}) }
  async fork(id:string,at?:number){
    const loaded=await this.load(id); if(!loaded.meta) throw new Error(`Invalid session: ${id}`)
    const messages=loaded.messages; const point=Math.max(0,Math.min(at??messages.length,messages.length));
    const child=await this.create(loaded.meta.cwd,loaded.meta.model,{id,at:point})
    for(const m of messages.slice(0,point)) await this.appendMessage(child.id,m)
    return child
  }
  async list(){await ensureDir(this.root);const files=(await fs.readdir(this.root)).filter((x:string)=>x.endsWith('.jsonl')).sort().reverse();const out:any[]=[];for(const f of files.slice(0,50)){try{const first=await this.readFirstLine(path.join(this.root,f));out.push(JSON.parse(first).data)}catch{}}return out}
}
