import { promises as fs } from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { RepositoryMap, RepoFile } from './repository.js'
import { estimateTokens } from './budget.js'
import type { LspRetrievalDiagnostic, LspRetrievalEvidence } from '../lsp/documents.js'
import type { ExplorationStateSnapshot } from './exploration.js'
import type { ContextMutationEvidence } from './state.js'

const STOP=new Set('the a an and or to of in on for with from into is are was were be this that it as at by fix add update make use how why what where which does do can could should would about please project code file files'.split(' '))
const DEFAULT_TOTAL_TOKENS=7_000
const RRF_K=60
const FUSION_WEIGHTS={lexical:1,symbols:1.18,lsp:1.35,session:1.05,graph:0.58,structural:0.28} as const

type SearchHit={path:string;lines:number[]}
type Candidate={
  file:RepoFile
  score:number
  hitLines:number[]
  contentHits:number
  symbolHits:number
  lspSymbolHits:number
  lexicalEvidence:number
  symbolEvidence:number
  lspEvidence:number
  sessionEvidence:number
  graphEvidence:number
  structuralEvidence:number
  focus:number
  labels:Set<string>
}

export type RetrievalSessionEvidence={
  exploration?:ExplorationStateSnapshot
  mutations?:ContextMutationEvidence[]
}

/** Project only the durable exploration/mutation fields used by retrieval. */
export function retrievalSessionEvidenceFromMachineState(machineState:unknown):RetrievalSessionEvidence|undefined{
  if(!machineState||typeof machineState!=='object'||Array.isArray(machineState))return undefined
  const state=machineState as Record<string,unknown>
  const raw=state.exploration
  let exploration:ExplorationStateSnapshot|undefined
  if(raw&&typeof raw==='object'&&!Array.isArray(raw)){
    const value=raw as Record<string,unknown>
    if(value.version===1&&typeof value.cwd==='string'&&Array.isArray(value.files)&&Array.isArray(value.reads)&&Array.isArray(value.searches)&&Array.isArray(value.symbols)){
      exploration=value as unknown as ExplorationStateSnapshot
    }
  }
  const mutations=Array.isArray(state.mutations)
    ?state.mutations.filter((item):item is ContextMutationEvidence=>Boolean(item&&typeof item==='object'&&!Array.isArray(item)&&typeof (item as Record<string,unknown>).path==='string'&&typeof (item as Record<string,unknown>).afterHash==='string')).slice(-32)
    :[]
  if(!exploration&&!mutations.length)return undefined
  return {...(exploration?{exploration}:{}),...(mutations.length?{mutations}:{})}
}

export type RetrievalOptions={maxFiles?:number;maxBytes?:number;maxTokens?:number;maxFileBytes?:number;focusFiles?:string[];focusSymbols?:string[];lspEvidence?:LspRetrievalEvidence;sessionEvidence?:RetrievalSessionEvidence}

function byteLength(text:string):number{return Buffer.byteLength(text,'utf8')}
function truncateUtf8(text:string,maxBytes:number):string{
  if(maxBytes<=0)return ''
  if(byteLength(text)<=maxBytes)return text
  let out='';let used=0
  for(const ch of text){const n=byteLength(ch);if(used+n>maxBytes)break;out+=ch;used+=n}
  return out
}

function tokens(input:string):string[]{
  return input.toLowerCase().replace(/[^a-z0-9_./:-]+/g,' ').split(/\s+/).filter(t=>t.length>1&&!STOP.has(t)).slice(0,100)
}

function lexicalScore(file:RepoFile,qs:string[]):number{
  const p=file.path.toLowerCase();const base=path.basename(p).toLowerCase();let s=0
  for(const t of qs){
    if(p===t||base===t)s+=16
    else if(base.includes(t))s+=10
    else if(p.includes(t))s+=6
  }
  return s
}

function symbolScore(file:RepoFile,qs:string[]):{score:number;hits:number[]}{
  let score=0;const hits:number[]=[]
  for(const symbol of file.symbols){const n=symbol.name.toLowerCase();for(const q of qs){if(n===q){score+=24;hits.push(symbol.line)}else if(n.includes(q)||q.includes(n)){score+=11;hits.push(symbol.line)}}}
  return {score,hits:[...new Set(hits)].sort((a,b)=>a-b)}
}

function escapeRegex(input:string):string{return input.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}

async function lexicalSearch(root:string,qs:string[]):Promise<SearchHit[]> {
  if(!qs.length) return []
  const pattern=qs.slice(0,24).map(escapeRegex).join('|')
  return await new Promise<SearchHit[]>(resolve=>{
    const child=spawn('rg',['-n','-i','--hidden','--no-heading','--color','never','-m','8','-g','!.git/**','-g','!node_modules/**','-g','!dist/**','-g','!build/**',pattern,'.'],{cwd:root,stdio:['ignore','pipe','ignore']})
    let out='';let done=false
    const finish=(hits:SearchHit[])=>{if(done)return;done=true;clearTimeout(timer);resolve(hits)}
    const timer=setTimeout(()=>{child.kill('SIGTERM');finish([])},5000)
    child.stdout.on('data',(b:any)=>{out+=b.toString();if(out.length>180_000){child.kill('SIGTERM')}})
    child.on('error',()=>finish([]));child.on('close',(code:number|null)=>{
      if(code!==0&&code!==1){finish([]);return}
      const map=new Map<string,Set<number>>()
      for(const line of out.split(/\r?\n/)){
        const m=line.match(/^(.+?):(\d+):(.*)$/)
        if(!m)continue
        const rel=m[1].replace(/^\.\//,'');const n=Number(m[2]);const set=map.get(rel)||new Set<number>();set.add(n);map.set(rel,set)
      }
      finish([...map.entries()].slice(0,160).map(([p,lines])=>({path:p,lines:[...lines].sort((a,b)=>a-b)})))
    })
  })
}

function lineHits(text:string,qs:string[]):number[]{const lines=text.split(/\r?\n/);const hits:number[]=[];for(let i=0;i<lines.length;i++){const lower=lines[i].toLowerCase();let matched=0;for(const t of qs)if(lower.includes(t))matched++;if(matched)hits.push(i+1)}return hits}

async function excerpt(file:RepoFile,hits:number[],budgetBytes:number,maxFileBytes:number,root:string):Promise<string>{
  try{
    if(file.size>2_000_000||['.png','.jpg','.jpeg','.gif','.webp','.pdf'].includes(file.ext))return ''
    const text=(await fs.readFile(path.join(root,file.path),'utf8')).slice(0,maxFileBytes*4);const lines=text.split(/\r?\n/);const centers=[...new Set(hits.filter(line=>Number.isSafeInteger(line)&&line>0))].slice(0,8);if(!centers.length)centers.push(1)
    const ranges:{start:number;end:number}[]=[]
    for(const c of centers){const start=Math.max(1,c-18),end=Math.min(lines.length,c+34);const prior=ranges.at(-1);if(prior&&start<=prior.end+2)prior.end=Math.max(prior.end,end);else ranges.push({start,end})}
    let out=''
    for(const r of ranges){const block=lines.slice(r.start-1,r.end).map((line:string,i:number)=>`${r.start+i}: ${line}`).join('\n');const next=out?`${out}\n…\n${block}`:block;if(byteLength(next)>budgetBytes)break;out=next}
    if(!out&&lines.length)out=truncateUtf8(lines.slice(0,Math.max(1,Math.floor(budgetBytes/32))).map((line:string,i:number)=>`${i+1}: ${line}`).join('\n'),budgetBytes)
    return out.slice(0,budgetBytes)
  }catch{return ''}
}

function freshSessionFile(file:RepoFile,state:ExplorationStateSnapshot['files'][number]|undefined):boolean{
  if(!state)return false
  if(typeof state.contentHash==='string'&&state.contentHash&&typeof file.contentHash==='string')return state.contentHash===file.contentHash
  const hasSize=Number.isFinite(state.size)
  const hasMtime=Number.isFinite(state.mtimeMs)
  if(!hasSize&&!hasMtime)return false
  if(hasSize&&state.size!==file.size)return false
  if(hasMtime&&Math.abs(Number(state.mtimeMs)-file.mtime)>0.01)return false
  return true
}

function addRankedFamily(candidates:Candidate[],field:'lexicalEvidence'|'symbolEvidence'|'lspEvidence'|'sessionEvidence'|'graphEvidence'|'structuralEvidence',weight:number):void{
  const ranked=candidates.filter(item=>item[field]>0).sort((a,b)=>b[field]-a[field]||a.file.path.localeCompare(b.file.path))
  ranked.forEach((item,index)=>{item.score+=weight/(RRF_K+index+1)})
}

function uniqueLines(values:readonly number[]):number[]{return [...new Set(values.filter(value=>Number.isSafeInteger(value)&&value>0))].sort((a,b)=>a-b).slice(0,32)}

export async function retrieveContext(map:RepositoryMap,query:string,opts:RetrievalOptions={}):Promise<string>{
  const maxFiles=Math.max(1,opts.maxFiles??6)
  const tokenBudget=Math.max(300,opts.maxTokens??(opts.maxBytes?Math.floor(opts.maxBytes/4):DEFAULT_TOTAL_TOKENS))
  const byteBudget=Math.max(300,Math.min(opts.maxBytes??tokenBudget*4,tokenBudget*4))
  const maxFileBytes=Math.max(1024,Math.min(128*1024,Math.floor(opts.maxFileBytes||Math.max(16_000,byteBudget/Math.max(1,maxFiles)))))
  const qs=tokens(query);const focusFiles=new Set((opts.focusFiles||[]).map(x=>x.toLowerCase()));const focusSymbols=new Set((opts.focusSymbols||[]).map(x=>x.toLowerCase()))
  const contentHits=await lexicalSearch(map.root,qs)
  const contentMap=new Map(contentHits.map(h=>[h.path,h]))
  const candidates:Candidate[]=map.files.map(file=>({file,score:0,hitLines:[],contentHits:0,symbolHits:0,lspSymbolHits:0,lexicalEvidence:0,symbolEvidence:0,lspEvidence:0,sessionEvidence:0,graphEvidence:0,structuralEvidence:0,focus:0,labels:new Set<string>()}))
  const candidateByPath=new Map(candidates.map(item=>[item.file.path.toLowerCase(),item]))
  const evidenceSymbols = opts.lspEvidence?.symbols ?? []
  const evidenceNavigation = opts.lspEvidence?.navigation ?? []
  // The LSP coordinator stores canonical real paths. Repository indexing keeps
  // the user-supplied root spelling, which may be a symlink; resolve both into
  // the same canonical path space before attaching semantic evidence.
  const canonicalRepositoryRoot = await fs.realpath(map.root).catch(() => path.resolve(map.root))
  const pathCache=new Map<string,string|undefined>()
  const relativeEvidencePath=async(filePath:string):Promise<string|undefined>=>{
    if(pathCache.has(filePath))return pathCache.get(filePath)
    const absolute=path.isAbsolute(filePath)?filePath:path.resolve(map.root,filePath)
    const canonical=await fs.realpath(absolute).catch(()=>path.resolve(absolute))
    const relative=path.relative(canonicalRepositoryRoot,canonical)
    const result=!relative||relative==='.'||path.isAbsolute(relative)||relative==='..'||relative.startsWith(`..${path.sep}`)?undefined:relative.split(path.sep).join('/').toLowerCase()
    pathCache.set(filePath,result);return result
  }

  const evidenceDiagnostics=new Map<string,LspRetrievalDiagnostic>()
  for(const diagnostic of opts.lspEvidence?.diagnostics??[]){const relative=await relativeEvidencePath(diagnostic.filePath);if(relative)evidenceDiagnostics.set(relative,diagnostic)}
  const lspSymbolsByPath=new Map<string,Array<{name:string;line?:number}>>()
  for(const symbol of evidenceSymbols){const relative=await relativeEvidencePath(symbol.filePath);if(!relative||!symbol.name)continue;const list=lspSymbolsByPath.get(relative)??[];list.push({name:symbol.name,...(symbol.line?{line:symbol.line}:{})});lspSymbolsByPath.set(relative,list)}
  const lspNavigationBoost=new Map<string,number>()
  for(const observation of evidenceNavigation){
    const name=observation.symbolName?.toLowerCase()
    if(!name||!qs.some(token=>name===token||name.includes(token)||token.includes(name)))continue
    const source=observation.sourceFilePath?await relativeEvidencePath(observation.sourceFilePath):undefined
    if(source)lspNavigationBoost.set(source,(lspNavigationBoost.get(source)||0)+12)
    for(const targetPath of observation.targetFilePaths){const target=await relativeEvidencePath(targetPath);if(target)lspNavigationBoost.set(target,(lspNavigationBoost.get(target)||0)+48)}
  }

  for(const item of candidates){
    const file=item.file;const lexical=lexicalScore(file,qs);const sym=symbolScore(file,qs);const hit=contentMap.get(file.path)
    const contentBoost=hit?(10+Math.min(18,hit.lines.length*2)):0
    const lspPath=file.path.toLowerCase()
    const lspMatches=(lspSymbolsByPath.get(lspPath)||[]).filter(entry=>qs.some(token=>entry.name.toLowerCase()===token||entry.name.toLowerCase().includes(token)||token.includes(entry.name.toLowerCase())))
    const lspSymbolScore=lspMatches.reduce((total,entry)=>total+(qs.some(token=>entry.name.toLowerCase()===token)?42:22),0)
    const lspLines=lspMatches.flatMap(entry=>entry.line?[entry.line]:[])
    if(lexical>0||hit){item.lexicalEvidence=lexical+contentBoost;item.labels.add(hit?'content match':'path match')}
    if(sym.score>0){item.symbolEvidence=sym.score;item.symbolHits=sym.hits.length;item.labels.add('symbol match')}
    if(lspSymbolScore>0){item.lspEvidence+=lspSymbolScore;item.lspSymbolHits=lspMatches.length;item.labels.add('LSP symbol match')}
    if(lspNavigationBoost.has(lspPath)){item.lspEvidence+=lspNavigationBoost.get(lspPath)!;item.labels.add('LSP navigation')}
    item.hitLines.push(...sym.hits,...lspLines,...(hit?.lines||[]))
    item.contentHits=hit?.lines.length||0
    if(focusFiles.has(lspPath)){item.focus+=40;item.labels.add('explicit file focus')}
    if(sym.hits.some(line=>focusSymbols.has(file.symbols.find(symbol=>symbol.line===line)?.name.toLowerCase()||''))){item.focus+=32;item.labels.add('explicit symbol focus')}
  }

  // Recent session evidence comes from the durable previous-turn checkpoint.
  // It is relevance evidence, never a prohibition on re-reading a file. Read
  // observations are used only while their recorded file identity still matches.
  const session=opts.sessionEvidence
  const exploration=session?.exploration
  let sessionEvidenceUsed=false
  if(exploration){
    const evidenceRoot=await fs.realpath(exploration.cwd).catch(()=>path.resolve(exploration.cwd))
    if(evidenceRoot===canonicalRepositoryRoot){
      const states=new Map<string,ExplorationStateSnapshot['files'][number]>()
      for(const state of exploration.files.slice(-256)){
        const relative=await relativeEvidencePath(state.canonicalPath);if(relative&&candidateByPath.has(relative))states.set(relative,state)
      }
      const readSeen=new Set<string>()
      const reads=exploration.reads.slice(-48)
      for(let index=reads.length-1;index>=0&&readSeen.size<12;index--){
        const read=reads[index]!;const relative=await relativeEvidencePath(read.canonicalPath);if(!relative||readSeen.has(relative))continue
        const item=candidateByPath.get(relative);if(!item||!freshSessionFile(item.file,states.get(relative)))continue
        readSeen.add(relative)
        const age=reads.length-1-index
        item.sessionEvidence+=Math.max(4,17-age*0.9)
        item.labels.add('recent session read')
        sessionEvidenceUsed=true
        const ranges=read.newlyCovered.length?read.newlyCovered:read.resultingCoverage
        for(const range of ranges.slice(0,6))item.hitLines.push(Math.floor((range.startLine+range.endLine)/2))
      }

      // Reuse a prior search result only when the current request has meaningful
      // token overlap with the recorded search; unrelated old searches do not
      // contaminate new retrieval.
      const searches=exploration.searches.slice(-32)
      for(let index=searches.length-1;index>=0;index--){
        const search=searches[index]!
        const searchTerms=tokens([search.query||'',search.path||'',search.include||''].join(' '))
        const overlap=qs.filter(token=>searchTerms.some(term=>term===token||term.includes(token)||token.includes(term)))
        if(!overlap.length)continue
        const strength=Math.min(16,5+overlap.length*3)
        for(const filePath of search.discoveredFiles.slice(0,64)){
          const relative=await relativeEvidencePath(filePath);if(!relative)continue
          const item=candidateByPath.get(relative);if(!item)continue
          item.sessionEvidence+=strength;item.labels.add('matching recent search');sessionEvidenceUsed=true
        }
      }

      for(const symbol of exploration.symbols.slice(-256)){
        if(!symbol.path||!symbol.name)continue
        const matched=qs.filter(token=>symbol.name.toLowerCase()===token||symbol.name.toLowerCase().includes(token)||token.includes(symbol.name.toLowerCase()))
        if(!matched.length)continue
        const relative=await relativeEvidencePath(symbol.path);if(!relative)continue
        const item=candidateByPath.get(relative);if(!item||!freshSessionFile(item.file,states.get(relative)))continue
        item.sessionEvidence+=matched.some(token=>symbol.name.toLowerCase()===token)?30:16
        item.labels.add('recent session symbol');sessionEvidenceUsed=true
        if(symbol.line)item.hitLines.push(symbol.line)
      }
    }
  }

  // Recently modified files are a strong continuity hint on follow-up turns,
  // but only when the current content hash still matches the recorded mutation.
  const changedSeen=new Set<string>()
  for(const mutation of (session?.mutations||[]).slice(-32).reverse()){
    if(!mutation.afterHash||changedSeen.size>=8)continue
    const relative=await relativeEvidencePath(mutation.path);if(!relative||changedSeen.has(relative))continue
    const item=candidateByPath.get(relative);if(!item||item.file.contentHash!==mutation.afterHash)continue
    changedSeen.add(relative);item.sessionEvidence+=20;item.labels.add('recently changed in session');sessionEvidenceUsed=true
  }

  // Build a small graph neighborhood around direct query/session evidence.
  // Structural rank is used to order that neighborhood, not to make unrelated
  // repository files candidates by themselves.
  const direct=candidates.filter(item=>item.lexicalEvidence>0||item.symbolEvidence>0||item.lspEvidence>0||item.sessionEvidence>0||item.focus>0)
    .sort((a,b)=>(b.lexicalEvidence+b.symbolEvidence+b.lspEvidence+b.sessionEvidence)-(a.lexicalEvidence+a.symbolEvidence+a.lspEvidence+a.sessionEvidence)||b.file.structural-a.file.structural||a.file.path.localeCompare(b.file.path))
    .slice(0,Math.max(12,maxFiles*4))
  const directPaths=new Set(direct.map(item=>item.file.path))
  const graphScores=new Map<string,number>()
  for(let index=0;index<direct.length;index++){
    const seed=direct[index]!;const seedWeight=1/(1+index*0.12)
    for(const edge of map.edges){
      if(edge.from!==seed.file.path&&edge.to!==seed.file.path)continue
      const other=edge.from===seed.file.path?edge.to:edge.from
      if(other===seed.file.path)continue
      graphScores.set(other,(graphScores.get(other)||0)+Math.min(12,Math.sqrt(Math.max(0,edge.weight))*3)*seedWeight)
    }
  }
  for(const [filePath,score] of graphScores){const item=candidateByPath.get(filePath.toLowerCase());if(!item)continue;item.graphEvidence=score;item.labels.add('dependency relation')}
  for(const item of candidates){
    if(item.lexicalEvidence>0||item.symbolEvidence>0||item.lspEvidence>0||item.sessionEvidence>0||item.graphEvidence>0||item.focus>0){
      item.structuralEvidence=item.file.structural
    }
  }

  addRankedFamily(candidates,'lexicalEvidence',FUSION_WEIGHTS.lexical)
  addRankedFamily(candidates,'symbolEvidence',FUSION_WEIGHTS.symbols)
  addRankedFamily(candidates,'lspEvidence',FUSION_WEIGHTS.lsp)
  addRankedFamily(candidates,'sessionEvidence',FUSION_WEIGHTS.session)
  addRankedFamily(candidates,'graphEvidence',FUSION_WEIGHTS.graph)
  addRankedFamily(candidates,'structuralEvidence',FUSION_WEIGHTS.structural)
  for(const item of candidates)if(item.focus>0)item.score+=0.05

  const retrievalFamilies:string[]=[]
  if(candidates.some(item=>item.lexicalEvidence>0))retrievalFamilies.push('lexical')
  if(candidates.some(item=>item.symbolEvidence>0))retrievalFamilies.push('symbol')
  if(candidates.some(item=>item.lspEvidence>0))retrievalFamilies.push('LSP')
  if(sessionEvidenceUsed)retrievalFamilies.push('recent session')
  if(candidates.some(item=>item.graphEvidence>0))retrievalFamilies.push('dependency graph')
  if(candidates.some(item=>item.structuralEvidence>0))retrievalFamilies.push('structural rank')
  const retrievalMode=retrievalFamilies.join(' + ')||'no matching evidence'

  const chosen=candidates.filter(item=>item.score>0).sort((a,b)=>b.score-a.score||b.file.structural-a.file.structural||a.file.path.localeCompare(b.file.path)).slice(0,Math.max(maxFiles*4,24))
  const selectedHasCachedDiagnostics=chosen.some(item=>evidenceDiagnostics.has(item.file.path.toLowerCase()))
  const sections:string[]=[];let usedBytes=0
  for(const item of chosen){
    if(sections.length>=maxFiles||usedBytes>=byteBudget)break
    const raw=await fs.readFile(path.join(map.root,item.file.path),'utf8').catch(()=>null);if(raw===null)continue
    const hits=uniqueLines([...item.hitLines,...lineHits(raw,qs)]).slice(0,8);const remain=Math.max(180,byteBudget-usedBytes-96);const body=await excerpt(item.file,hits,Math.min(maxFileBytes,remain),maxFileBytes,map.root);if(!body)continue
    const diagnostic=evidenceDiagnostics.get(item.file.path.toLowerCase())
    const diagnosticLines=diagnostic?.diagnostics.slice(0,4).map(entry=>{
      const severity=entry.severity===1?'error':entry.severity===2?'warning':'info'
      return `- ${severity}${entry.line?` at line ${entry.line}`:''}: ${entry.message}`
    })??[]
    const diagnosticContext=diagnosticLines.length?`\n\nCached LSP diagnostics (${diagnostic!.status}; re-check after edits):\n${diagnosticLines.join('\n')}`:''
    if(diagnostic)item.labels.add('cached LSP diagnostics')
    if(item.file.structural>0.2)item.labels.add(`structural ${item.file.structural.toFixed(2)}`)
    const label=[...item.labels].join('; ')||'related repository context'
    const section=`### ${item.file.path} (${label})\n${body}${diagnosticContext}`
    const freshness=selectedHasCachedDiagnostics?'; cached LSP evidence is advisory and may be stale':''
    const prospective=`Relevant repository context (${retrievalMode} evidence fusion${freshness}; verify with tools):\n\n${[...sections,section].join('\n\n')}`
    if(estimateTokens(prospective)>tokenBudget||byteLength(prospective)>byteBudget){if(sections.length)break;sections.push(truncateUtf8(section,Math.max(100,byteBudget-90)));usedBytes=byteBudget;break}
    sections.push(section);usedBytes=byteLength(prospective)
  }
  if(!sections.length)return ''
  const freshness=selectedHasCachedDiagnostics?'; cached LSP evidence is advisory and may be stale':''
  return truncateUtf8(`Relevant repository context (${retrievalMode} evidence fusion${freshness}; verify with tools):\n\n${sections.join('\n\n')}`,byteBudget)
}
