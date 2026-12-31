import { promises as fs } from 'node:fs'
import { resolveRuntimeStateRoot } from '../runtime/state-root.js'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { ensureDir } from '../util/fs.js'
import { analyzeSource, type FileAnalysis, type SymbolInfo } from './symbols.js'
import { estimateTokens } from './budget.js'
import { IGNORED_DIRECTORIES } from '../tools/filesystem-search.js'

const DEFAULT_IGNORES = new Set([...IGNORED_DIRECTORIES, 'coverage', '.turbo', '.termagent'])
const TEXT_EXTENSIONS = new Set(['.ts','.tsx','.js','.jsx','.mjs','.cjs','.json','.jsonc','.md','.mdx','.txt','.yml','.yaml','.toml','.ini','.env','.sh','.bash','.zsh','.py','.pyi','.go','.rs','.java','.kt','.kts','.c','.h','.cc','.cpp','.cxx','.hh','.hpp','.hxx','.cs','.php','.rb','.swift','.sql','.html','.css','.scss','.sass','.vue','.svelte','.xml','.gradle','.properties'])
const IMPORTANT_FILES = new Set(['package.json','tsconfig.json','vite.config.ts','vite.config.js','next.config.js','next.config.mjs','README.md','AGENTS.md','CLAUDE.md','TERMAGENT.md','Cargo.toml','pyproject.toml','go.mod','pom.xml','build.gradle','Makefile','.env.example'])
const CACHE_VERSION = 5
const ANALYZER_VERSION = 2
const GRAPH_VERSION = 2
const MAX_ANALYZABLE_FILE_BYTES = 2_000_000
const MAX_ANALYSIS_ARTIFACTS = 2_500
const MAX_ANALYSIS_ARTIFACT_BYTES = 20 * 1024 * 1024
const MAX_PERSISTED_GRAPH_EDGES = 500_000

type AnalysisArtifact = { analysis: FileAnalysis; lastUsedAt: number }
type CachedEntry = RepoFile & { analysis: FileAnalysis }
type PersistedGraph = {
  version: number
  workspaceRevision: string
  paths: string[]
  fileHashes: Record<string, string>
  edges: RepoEdge[]
  ranks: Record<string, number>
  savedAt: number
}
type CachePayload = {
  version: number
  root: string
  files: CachedEntry[]
  artifacts?: Record<string, AnalysisArtifact>
  graph?: PersistedGraph
  savedAt: number
}

export type RepoFile = { path:string; size:number; mtime:number; ctime:number; ext:string; kind:'source'|'config'|'doc'|'test'|'other'; structural:number; symbols:SymbolInfo[]; contentHash?:string }
export type RepoEdge = { from:string; to:string; weight:number; symbols:string[] }
export type RepositoryMap = {
  root:string
  generatedAt:number
  files:RepoFile[]
  languages:Record<string,number>
  important:string[]
  gitStatus:string[]
  summary:string
  edges:RepoEdge[]
  cache:{ hit:number; miss:number; contentHashHit:number; graph:'reused'|'incremental'|'rebuilt'; path:string }
}

function kindOf(rel:string, ext:string):RepoFile['kind'] {
  const p=rel.toLowerCase()
  if(/(^|\/)(test|tests|__tests__|spec|specs)(\/|$)|\.(test|spec)\.[^.]+$/.test(p)) return 'test'
  if(['.md','.mdx','.txt'].includes(ext) || /(^|\/)(readme|changelog)(\.|$)/i.test(p)) return 'doc'
  if(['.json','.jsonc','.yml','.yaml','.toml','.ini','.env','.config'].includes(ext) || IMPORTANT_FILES.has(path.basename(rel))) return 'config'
  if(TEXT_EXTENSIONS.has(ext)) return 'source'
  return 'other'
}

async function command(cmd:string,args:string[],cwd:string,timeoutMs=4000):Promise<string|null>{
  return await new Promise<string|null>(resolve=>{
    const child=spawn(cmd,args,{cwd,stdio:['ignore','pipe','ignore']})
    let out=''; let done=false
    const finish=(value:string|null)=>{if(done)return;done=true;clearTimeout(timer);resolve(value)}
    const timer=setTimeout(()=>{child.kill('SIGTERM');finish(null)},timeoutMs)
    child.stdout.on('data',(b:any)=>out+=b.toString())
    child.on('error',()=>finish(null)); child.on('close',(code:number|null)=>finish(code===0?out:null))
  })
}

async function fallbackFiles(root:string):Promise<string[]> {
  const out:string[]=[]
  async function walk(dir:string){
    for(const ent of await fs.readdir(dir,{withFileTypes:true})){
      if(DEFAULT_IGNORES.has(ent.name)) continue
      const full=path.join(dir,ent.name); const rel=path.relative(root,full)
      if(ent.isDirectory() && !ent.isSymbolicLink()) await walk(full)
      else if(ent.isFile() && out.length<20000) out.push(rel)
    }
  }
  await walk(root); return out
}

function isIgnoredPath(rel:string):boolean { const parts=rel.split(/[\\/]+/).filter(Boolean); return parts.some(p=>DEFAULT_IGNORES.has(p)) }

async function listFiles(root:string):Promise<string[]> {
  const git=await command('git',['ls-files','-z','--cached','--others','--exclude-standard','--recurse-submodules'],root,6000)
  if(git) return [...new Set(git.split('\0').filter(Boolean).filter(x=>!isIgnoredPath(x)))].slice(0,20000)
  const rgArgs=['--files','--hidden','--null']
  for(const ignored of DEFAULT_IGNORES) rgArgs.push('-g',`!${ignored}/**`)
  const rg=await command('rg',rgArgs,root,6000)
  if(rg) return [...new Set(rg.split('\0').filter(Boolean).filter(x=>!isIgnoredPath(x)))].slice(0,20000)
  return fallbackFiles(root)
}

async function gitStatus(root:string):Promise<string[]> {
  const out=await command('git',['status','--short'],root,3000)
  return out ? out.split(/\r?\n/).filter(Boolean).slice(0,80) : []
}

function cachePath(root:string):string {
  const digest=crypto.createHash('sha256').update(path.resolve(root)).digest('hex').slice(0,40)
  return path.join(resolveRuntimeStateRoot({ homeDir: process.env.HOME || process.cwd() }),'repomap-cache',`${digest}.json`)
}

async function readCache(file:string):Promise<CachePayload|undefined>{
  try {
    const payload=JSON.parse(await fs.readFile(file,'utf8')) as CachePayload
    if(!payload||payload.version!==CACHE_VERSION||typeof payload.root!=='string'||!Array.isArray(payload.files))return undefined
    const seen=new Set<string>()
    for(const entry of payload.files){
      if(!validCachedEntry(entry)||seen.has(entry.path))return undefined
      seen.add(entry.path)
    }
    if(!payload.artifacts||typeof payload.artifacts!=='object'||Array.isArray(payload.artifacts))payload.artifacts={}
    else payload.artifacts=Object.fromEntries(Object.entries(payload.artifacts).filter(([key,item])=>/^[a-f0-9]{64}$/.test(key)&&item&&validAnalysis(item.analysis)&&Number.isFinite(item.lastUsedAt)))
    if(!graphSnapshotValid(payload.graph))payload.graph=undefined
    return payload
  } catch { return undefined }
}

async function writeCache(file:string,payload:CachePayload){
  await ensureDir(path.dirname(file))
  const tmp=`${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`
  await fs.writeFile(tmp,JSON.stringify(payload),'utf8')
  await fs.rename(tmp,file)
}

function sha256(value:string|Uint8Array):string {
  return crypto.createHash('sha256').update(value).digest('hex')
}

function analysisArtifactKey(ext:string,contentHash:string):string {
  return sha256(`termagent-repomap-analysis\0${ANALYZER_VERSION}\0${ext}\0${contentHash}`)
}

function validAnalysis(value:unknown):value is FileAnalysis {
  if(!value||typeof value!=='object')return false
  const item=value as FileAnalysis
  if(typeof item.path!=='string'||!VALID_LANGUAGES.has(item.language)||!Array.isArray(item.symbols)||!Array.isArray(item.references)||!Array.isArray(item.imports))return false
  if(item.symbols.length>1000||item.references.length>4000||item.imports.length>400)return false
  if(!item.symbols.every(symbol=>symbol&&typeof symbol.name==='string'&&symbol.name.length<=512&&VALID_SYMBOL_KINDS.has(symbol.kind)&&Number.isSafeInteger(symbol.line)&&symbol.line>0&&typeof symbol.signature==='string'&&symbol.signature.length<=240))return false
  if(!item.references.every(reference=>reference&&typeof reference.name==='string'&&reference.name.length<=512&&Number.isSafeInteger(reference.line)&&reference.line>0&&VALID_REFERENCE_KINDS.has(reference.kind)))return false
  return item.imports.every(imp=>imp&&typeof imp.name==='string'&&imp.name.length<=512&&typeof imp.source==='string'&&imp.source.length<=4096&&(imp.imported===undefined||typeof imp.imported==='string'&&imp.imported.length<=512))
}

const VALID_LANGUAGES = new Set(['typescript','javascript','python','go','rust','java','c','cpp','csharp','kotlin','php','ruby','swift','unknown'])
const VALID_SYMBOL_KINDS = new Set(['function','class','interface','type','enum','variable','method','module'])
const VALID_REFERENCE_KINDS = new Set(['import','call','usage'])
const VALID_FILE_KINDS = new Set(['source','config','doc','test','other'])

function sameSymbols(a: SymbolInfo[], b: SymbolInfo[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!
    const y = b[i]!
    if (x.name !== y.name || x.kind !== y.kind || x.line !== y.line || x.signature !== y.signature) return false
  }
  return true
}

function validCachedEntry(value:unknown):value is CachedEntry {
  if(!value||typeof value!=='object')return false
  const file=value as CachedEntry
  return typeof file.path==='string'&&file.path.length>0&&!path.isAbsolute(file.path)&&!file.path.split(/[\\/]+/).includes('..')&&Number.isFinite(file.size)&&file.size>=0&&Number.isFinite(file.mtime)&&Number.isFinite(file.ctime)&&typeof file.ext==='string'&&VALID_FILE_KINDS.has(file.kind)&&Number.isFinite(file.structural)&&Array.isArray(file.symbols)&&validAnalysis(file.analysis)&&file.analysis.path===file.path&&sameSymbols(file.symbols,file.analysis.symbols)&&(file.contentHash===undefined||/^[a-f0-9]{64}$/.test(file.contentHash))
}

function pruneAnalysisArtifacts(artifacts:Record<string,AnalysisArtifact>):Record<string,AnalysisArtifact>{
  const entries=Object.entries(artifacts).filter(([,item])=>item&&validAnalysis(item.analysis)&&Number.isFinite(item.lastUsedAt))
    .sort((a,b)=>b[1].lastUsedAt-a[1].lastUsedAt)
  const kept:Record<string,AnalysisArtifact>={}
  let keptCount=0
  let usedBytes=0
  for(const [key,item] of entries){
    if(keptCount>=MAX_ANALYSIS_ARTIFACTS)break
    const bytes=Buffer.byteLength(JSON.stringify(item),'utf8')
    if(usedBytes+bytes>MAX_ANALYSIS_ARTIFACT_BYTES)continue
    kept[key]=item;keptCount++;usedBytes+=bytes
  }
  return kept
}

function resolveImport(from:string,source:string,available:Set<string>):string|undefined {
  if(!source.startsWith('.')) return undefined
  const base=path.posix.normalize(path.posix.join(path.posix.dirname(from),source)).replace(/^\.\//,'')
  const direct=[base]
  const ext=path.posix.extname(base)
  const extensions=['.ts','.tsx','.js','.jsx','.mjs','.cjs','.py','.go','.rs','.java','.c','.h','.cc','.cpp','.cxx','.hh','.hpp','.hxx','.cs','.kt','.kts','.php','.rb','.swift']
  if(!ext) direct.push(...extensions.map(x=>base+x))
  else direct.push(...extensions.map(x=>base.replace(ext,x)))
  const indexes=['index.ts','index.tsx','index.js','index.jsx','index.mjs','index.cjs','index.py','mod.rs','main.go']
  for(const item of [...direct,...indexes.map(x=>path.posix.join(base,x))]) if(available.has(item)) return item
  return undefined
}

function resolvePythonImport(from:string,source:string,available:Set<string>):string|undefined {
  const dots=(source.match(/^\.+/)||[''])[0].length; const raw=source.slice(dots)
  const fromDir=path.posix.dirname(from).split('/').filter(Boolean)
  const baseParts=fromDir.slice(0,Math.max(0,fromDir.length-(dots-1))).concat(raw.split('.').filter(Boolean))
  const base=baseParts.join('/')
  const candidates=[`${base}.py`,path.posix.join(base,'__init__.py')]
  if(!raw)candidates.unshift(path.posix.join(fromDir.slice(0,Math.max(0,fromDir.length-(dots-1))).join('/'),'__init__.py'))
  for(const candidate of candidates) if(available.has(candidate)) return candidate
  return undefined
}

function resolveQualifiedImport(source:string,available:Set<string>,extensions:string[]):string|undefined {
  const base=source.replace(/\\/g,'/').replace(/\./g,'/').replace(/^\/+|\/+$/g,'')
  const candidates=extensions.map(ext=>`${base}${ext}`)
  for(const candidate of candidates) if(available.has(candidate)) return candidate
  const suffixes=extensions.map(ext=>`/${base}${ext}`)
  for(const item of [...available].sort()) if(suffixes.some(suffix=>item.endsWith(suffix))) return item
  return undefined
}

function resolveGoImport(source:string,available:Set<string>,modulePath:string|undefined):string|undefined {
  if(!modulePath || !(source===modulePath || source.startsWith(`${modulePath}/`))) return undefined
  const suffix=source===modulePath?'':source.slice(modulePath.length+1)
  const prefix=suffix ? `${suffix}/` : ''
  return [...available].filter(item=>item.endsWith('.go') && (!prefix || item.startsWith(prefix) || item.includes(`/${prefix}`))).sort()[0]
}

function resolveRustImport(from:string,source:string,available:Set<string>):string|undefined {
  const segments=source.split('::').filter(Boolean)
  if(!segments.length || segments[0]==='std' || segments[0]==='alloc' || segments[0]==='core') return undefined
  const fromDir=path.posix.dirname(from)
  let base=''
  if(segments[0]==='crate') {
    const crateRoot=from.startsWith('src/') ? 'src' : path.posix.dirname(from)
    base=path.posix.join(crateRoot,...segments.slice(1))
  } else if(segments[0]==='self') {
    base=path.posix.join(fromDir,...segments.slice(1))
  } else if(segments[0]==='super') {
    base=path.posix.join(path.posix.dirname(fromDir),...segments.slice(1))
  } else {
    return undefined
  }
  const candidates=[`${base}.rs`,path.posix.join(base,'mod.rs')]
  for(const candidate of candidates) if(available.has(candidate)) return candidate
  return undefined
}

function resolveJavaImport(source:string,available:Set<string>):string|undefined {
  return resolveQualifiedImport(source,available,['.java'])
}

function resolveCInclude(from:string,source:string,available:Set<string>):string|undefined {
  const relative=path.posix.normalize(path.posix.join(path.posix.dirname(from),source))
  if(available.has(relative)) return relative
  if(!path.posix.extname(relative)) {
    for(const ext of ['.h','.hpp','.hh','.hxx','.c','.cc','.cpp','.cxx']) if(available.has(relative+ext)) return relative+ext
  }
  const base=path.posix.basename(source)
  const matches=[...available].filter(item=>path.posix.basename(item)===base).sort()
  return matches.length===1?matches[0]:undefined
}

function resolveLanguageImport(file:CachedEntry,source:string,available:Set<string>,goModulePath:string|undefined):string|undefined {
  switch(file.analysis.language) {
    case 'python': return resolvePythonImport(file.path,source,available)
    case 'go': return resolveGoImport(source,available,goModulePath)
    case 'rust': return resolveRustImport(file.path,source,available)
    case 'java': return resolveJavaImport(source,available)
    case 'c':
    case 'cpp': return resolveCInclude(file.path,source,available)
    case 'csharp': return resolveQualifiedImport(source,available,['.cs'])
    case 'kotlin': return resolveQualifiedImport(source,available,['.kt','.kts'])
    case 'php': return resolveQualifiedImport(source,available,['.php'])
    case 'ruby': return source.startsWith('.') ? resolveImport(file.path,source,available) : resolveQualifiedImport(source,available,['.rb'])
    case 'swift': return undefined
    default: return resolveImport(file.path,source,available)
  }
}

async function readGoModulePath(root:string):Promise<string|undefined> {
  try {
    const goMod=await fs.readFile(path.join(root,'go.mod'),'utf8')
    return goMod.match(/^\s*module\s+([^\s]+)\s*$/m)?.[1]
  } catch { return undefined }
}

function buildEdgesForSources(files:CachedEntry[],sourcePaths:Set<string>,goModulePath?:string):RepoEdge[] {
  if(!sourcePaths.size)return []
  const available=new Set(files.map(f=>f.path))
  const definitions=new Map<string,{file:string;kind:SymbolInfo['kind']}[]>()
  for(const f of files) for(const s of f.analysis.symbols){const list=definitions.get(s.name)||[];list.push({file:f.path,kind:s.kind});definitions.set(s.name,list)}
  const df=new Map<string,number>()
  for(const f of files){const names=new Set(f.analysis.references.map(r=>r.name));for(const name of names)df.set(name,(df.get(name)||0)+1)}
  const edges:RepoEdge[]=[]
  for(const f of files){
    if(!sourcePaths.has(f.path))continue
    const counts=new Map<string,{count:number;names:Set<string>}>()
    const importTargets=new Map<string,Map<string,string[]>>()
    const names=new Map<string,string[]>()
    for(const imp of f.analysis.imports){
      const target=resolveLanguageImport(f,imp.source,available,goModulePath)
      if(!target)continue
      const list=names.get(imp.name)||[];if(!list.includes(target))list.push(target);names.set(imp.name,list)
      const key=target;const entry=counts.get(key)||{count:0,names:new Set<string>()};entry.count++;entry.names.add(imp.name);counts.set(key,entry)
    }
    importTargets.set(f.path,names)
    const imports=importTargets.get(f.path)||new Map<string,string[]>()
    for(const ref of f.analysis.references.filter(r=>r.kind!=='import')){
      const targets=imports.get(ref.name)||[]
      for(const target of targets){
        const importedName=(f.analysis.imports.find(imp=>imp.name===ref.name&&importTargets.get(f.path)?.get(imp.name)?.includes(target))?.imported)||ref.name
        const defs=(definitions.get(importedName)||[]).filter(d=>d.file===target)
        if(defs.length||importedName==='default'||importedName==='*'){
          const entry=counts.get(target)||{count:0,names:new Set<string>()};entry.count+=0.35;entry.names.add(ref.name);counts.set(target,entry)
        }
      }
    }
    for(const [target,value] of counts){
      const names=[...value.names];let weight=value.count
      for(const name of names){const idf=Math.log((files.length+1)/((df.get(name)||0)+1))+1;weight+=Math.max(0,value.count/names.length)*idf*0.75}
      edges.push({from:f.path,to:target,weight,symbols:names.slice(0,12)})
    }
  }
  return edges
}

function structuralRank(paths:string[],edges:RepoEdge[]):Map<string,number>{
  const n=paths.length;const score=new Map(paths.map(p=>[p,1/Math.max(1,n)]));const outgoing=new Map<string,RepoEdge[]>();for(const e of edges){const a=outgoing.get(e.from)||[];a.push(e);outgoing.set(e.from,a)}
  for(let iter=0;iter<24;iter++){
    const next=new Map(paths.map(p=>[p,0.15/Math.max(1,n)]))
    for(const from of paths){const es=outgoing.get(from)||[];const total=es.reduce((s,e)=>s+e.weight,0);if(!total)continue;const base=score.get(from)||0;for(const e of es)next.set(e.to,(next.get(e.to)||0)+0.85*base*(e.weight/total))}
    for(const p of paths)score.set(p,next.get(p)||0)
  }
  const max=Math.max(...score.values(),1e-9)
  for(const p of paths)score.set(p,(score.get(p)||0)/max)
  return score
}

function graphSnapshotValid(graph:PersistedGraph|undefined):graph is PersistedGraph {
  if(!graph||graph.version!==GRAPH_VERSION||!/^([a-f0-9]{64})$/.test(graph.workspaceRevision)||!Array.isArray(graph.paths)||!Array.isArray(graph.edges)||!graph.fileHashes||typeof graph.fileHashes!=='object'||Array.isArray(graph.fileHashes)||!graph.ranks||typeof graph.ranks!=='object'||Array.isArray(graph.ranks)||!Number.isFinite(graph.savedAt))return false
  if(graph.paths.length>20000||graph.edges.length>MAX_PERSISTED_GRAPH_EDGES)return false
  const paths=new Set(graph.paths)
  if(paths.size!==graph.paths.length||graph.paths.some(p=>typeof p!=='string'||p.length===0||path.isAbsolute(p)||p.split(/[\\/]+/).includes('..')))return false
  if(!graph.edges.every(edge=>edge&&paths.has(edge.from)&&paths.has(edge.to)&&Number.isFinite(edge.weight)&&edge.weight>0&&Array.isArray(edge.symbols)&&edge.symbols.length<=12&&edge.symbols.every(name=>typeof name==='string'&&name.length<=512)))return false
  if(!graph.paths.every(p=>typeof graph.fileHashes[p]==='string'&&Number.isFinite(graph.ranks[p])&&graph.ranks[p]>=0))return false
  return true
}

function currentGraphHashes(files:CachedEntry[]):Record<string,string>{
  const hashes:Record<string,string>=Object.create(null)
  for(const file of files)hashes[file.path]=file.contentHash||`unparsed:${file.ext}:${file.kind}`
  return hashes
}

function graphRevision(paths:string[],hashes:Record<string,string>):string {
  const hash=crypto.createHash('sha256').update(`termagent-repomap-graph\0${GRAPH_VERSION}\0${ANALYZER_VERSION}\0`)
  for(const file of paths.slice().sort())hash.update(file).update('\0').update(hashes[file]||'').update('\n')
  return hash.digest('hex')
}

function buildGraphIncrementally(files:CachedEntry[],previous:PersistedGraph|undefined,previousFiles:Map<string,CachedEntry>,goModulePath?:string):{edges:RepoEdge[];ranks:Map<string,number>;snapshot:PersistedGraph;status:'reused'|'incremental'|'rebuilt'}{
  const paths=files.map(f=>f.path).sort()
  const hashes=currentGraphHashes(files)
  const revision=graphRevision(paths,hashes)
  if(graphSnapshotValid(previous)&&previous.workspaceRevision===revision){
    const ranks=new Map(paths.map(file=>[file,previous.ranks[file]!]))
    return {edges:previous.edges,ranks,snapshot:previous,status:'reused'}
  }

  let edges:RepoEdge[]
  let status:'incremental'|'rebuilt'='rebuilt'
  if(graphSnapshotValid(previous)&&previous.paths.every(file=>previousFiles.has(file)&&validAnalysis(previousFiles.get(file)?.analysis))){
    status='incremental'
    const currentPaths=new Set(paths)
    const oldPaths=new Set(previous.paths)
    const oldAvailable=oldPaths
    const available=new Set(paths)
    const changedPaths=new Set<string>()
    for(const file of paths)if(!oldPaths.has(file)||previous.fileHashes[file]!==hashes[file])changedPaths.add(file)
    for(const file of previous.paths)if(!currentPaths.has(file))changedPaths.add(file)

    const affectedSources=new Set<string>([...changedPaths].filter(file=>currentPaths.has(file)))
    for(const edge of previous.edges)if(changedPaths.has(edge.to)&&currentPaths.has(edge.from))affectedSources.add(edge.from)

    // The IDF component of every edge depends on the set of files mentioning
    // each identifier. When a changed/added/deleted file changes that set,
    // rebuild the outgoing edges of every current file that mentions one of
    // those identifiers; otherwise persisted edge weights could mix revisions.
    const changedReferenceNames=new Set<string>()
    const currentByPath=new Map(files.map(file=>[file.path,file]))
    for(const filePath of changedPaths){
      const before=previousFiles.get(filePath)
      const after=currentByPath.get(filePath)
      const beforeNames=new Set((before?.analysis.references||[]).map(ref=>ref.name))
      const afterNames=new Set((after?.analysis.references||[]).map(ref=>ref.name))
      for(const name of beforeNames)if(!afterNames.has(name))changedReferenceNames.add(name)
      for(const name of afterNames)if(!beforeNames.has(name))changedReferenceNames.add(name)
    }
    if(changedReferenceNames.size){
      for(const file of files)if(file.analysis.references.some(ref=>changedReferenceNames.has(ref.name)))affectedSources.add(file.path)
    }

    // Re-resolve imports against both path catalogs. This catches newly added
    // files that satisfy an import which was previously unresolved, and moves
    // where a path now resolves to a different candidate.
    for(const file of files){
      for(const imp of file.analysis.imports){
        const resolve=(pool:Set<string>)=>resolveLanguageImport(file,imp.source,pool,goModulePath)
        if(resolve(oldAvailable)!==resolve(available))affectedSources.add(file.path)
        const target=resolve(available)
        if(target&&changedPaths.has(target))affectedSources.add(file.path)
      }
    }

    const retained=previous.edges.filter(edge=>!affectedSources.has(edge.from)&&currentPaths.has(edge.from)&&currentPaths.has(edge.to))
    const rebuilt=buildEdgesForSources(files,affectedSources,goModulePath)
    edges=[...retained,...rebuilt].sort((a,b)=>a.from.localeCompare(b.from)||a.to.localeCompare(b.to))
  }else{
    edges=buildEdgesForSources(files,new Set(paths),goModulePath).sort((a,b)=>a.from.localeCompare(b.from)||a.to.localeCompare(b.to))
  }

  const ranks=structuralRank(paths,edges)
  const snapshot:PersistedGraph={
    version:GRAPH_VERSION,
    workspaceRevision:revision,
    paths,
    fileHashes:hashes,
    edges,
    ranks:Object.fromEntries(ranks),
    savedAt:Date.now(),
  }
  return {edges,ranks,snapshot,status}
}

export async function invalidateRepositoryCache(root:string){await fs.rm(cachePath(root),{force:true})}

export async function buildRepositoryMap(root:string):Promise<RepositoryMap> {
  const cwd=path.resolve(root)
  const paths=(await listFiles(cwd)).sort((a,b)=>a.localeCompare(b))
  const cacheFile=cachePath(cwd)
  const old=await readCache(cacheFile)
  const oldPayload=old?.root===cwd?old:undefined
  const oldFiles=new Map((oldPayload?.files||[]).map(f=>[f.path,f]))
  const artifacts:Record<string,AnalysisArtifact>={...(oldPayload?.artifacts||{})}
  const files:CachedEntry[]=[]
  let hit=0,miss=0,contentHashHit=0

  const slots: Array<CachedEntry | undefined> = new Array(paths.length)
  const STAT_CONCURRENCY = 16
  for (let base = 0; base < paths.length; base += STAT_CONCURRENCY) {
    const end = Math.min(paths.length, base + STAT_CONCURRENCY)
    await Promise.all(paths.slice(base, end).map(async (rel, offset) => {
      const full = path.join(cwd, rel)
      try {
        const st = await fs.stat(full); if (!st.isFile()) return
        const ext = path.extname(rel).toLowerCase(); const kind = kindOf(rel, ext); const prev = oldFiles.get(rel)
        const canAnalyze = TEXT_EXTENSIONS.has(ext) && st.size <= MAX_ANALYZABLE_FILE_BYTES
        if (prev && validCachedEntry(prev) && prev.size === st.size && Math.abs(prev.mtime - st.mtimeMs) < 0.01 && Math.abs((prev.ctime ?? -1) - st.ctimeMs) < 0.01 && prev.ext === ext && prev.kind === kind && (!canAnalyze || typeof prev.contentHash === 'string')) {
          slots[base + offset] = { ...prev, symbols: prev.analysis.symbols }; hit++; return
        }

        let analysis: FileAnalysis = { path: rel, language: 'unknown', symbols: [], references: [], imports: [] }
        let contentHash: string | undefined
        if (canAnalyze) {
          const data = await fs.readFile(full)
          contentHash = sha256(data)
          const artifactKey = analysisArtifactKey(ext, contentHash)
          const artifact = artifacts[artifactKey]
          if (artifact && validAnalysis(artifact.analysis)) {
            analysis = { ...artifact.analysis, path: rel }
            artifact.lastUsedAt = Date.now()
            hit++; contentHashHit++
          } else {
            analysis = analyzeSource(rel, data.toString('utf8'))
            artifacts[artifactKey] = { analysis: { ...analysis, path: '' }, lastUsedAt: Date.now() }
            miss++
          }
        } else {
          miss++
          if (TEXT_EXTENSIONS.has(ext) && st.size > MAX_ANALYZABLE_FILE_BYTES && prev && prev.size === st.size && prev.ext === ext && prev.analysis) {
            analysis = prev.analysis
          }
        }
        slots[base + offset] = { path: rel, size: st.size, mtime: st.mtimeMs, ctime: st.ctimeMs, ext, kind, structural: 0, symbols: analysis.symbols, analysis, ...(contentHash ? { contentHash } : {}) }
      } catch {}
    }))
  }
  for (const entry of slots) if (entry) files.push(entry)

  const goModulePath=await readGoModulePath(cwd)
  const graph=buildGraphIncrementally(files,oldPayload?.graph,oldFiles,goModulePath)
  for(const file of files)file.structural=graph.ranks.get(file.path)||0
  const languages:Record<string,number>={};const important:string[]=[]
  for(const f of files){if(f.kind==='source'||f.kind==='test')languages[f.ext||'<no extension>']=(languages[f.ext||'<no extension>']||0)+1;if(IMPORTANT_FILES.has(path.basename(f.path))||IMPORTANT_FILES.has(f.path))important.push(f.path)}
  const status=await gitStatus(cwd)
  const topLang=Object.entries(languages).sort((a,b)=>b[1]-a[1]).slice(0,8).map(([k,v])=>`${k}:${v}`).join(', ')
  const symbolCount=files.reduce((n,f)=>n+f.symbols.length,0)
  const summary=`${files.length} searchable files; ${symbolCount} symbols; ${graph.edges.length} reference edges; ${topLang||'no recognized source files'}; ${status.length} git changes`
  const cacheUnchanged=Boolean(oldPayload)&&miss===0&&contentHashHit===0&&oldPayload!.files.length===files.length&&graph.status==='reused'
  if(!cacheUnchanged){
    const prunedArtifacts=pruneAnalysisArtifacts(artifacts)
    const payload:CachePayload={version:CACHE_VERSION,root:cwd,files,artifacts:prunedArtifacts,graph:graph.snapshot,savedAt:Date.now()}
    await writeCache(cacheFile,payload).catch(()=>{})
  }
  return {
    root:cwd,
    generatedAt:Date.now(),
    files:files.map(f=>({path:f.path,size:f.size,mtime:f.mtime,ctime:f.ctime,ext:f.ext,kind:f.kind,structural:f.structural,symbols:f.symbols,...(f.contentHash?{contentHash:f.contentHash}:{})})),
    languages,
    important:[...new Set(important)].sort(),
    gitStatus:status,
    summary,
    edges:graph.edges,
    cache:{hit,miss,contentHashHit,graph:graph.status,path:cacheFile},
  }
}

export function formatRepositoryMap(map:RepositoryMap,maxPaths=140,maxTokens=2600,options:{focusFiles?:string[];focusSymbols?:string[]}={}):string {
  const focusFiles=new Set((options.focusFiles||[]).map(x=>x.toLowerCase()))
  const focusSymbols=new Set((options.focusSymbols||[]).map(x=>x.toLowerCase()))
  const selected=map.files.slice().sort((a,b)=>{
    const boost=(f:RepoFile)=>{
      let value=0
      if(focusFiles.has(f.path.toLowerCase()))value+=1000
      if(f.symbols.some(s=>focusSymbols.has(s.name.toLowerCase())))value+=700
      return value
    }
    return (boost(b)+b.structural*100)-(boost(a)+a.structural*100)||a.path.localeCompare(b.path)
  });const out:string[]=[];let used=0
  const push=(text:string)=>{const cost=estimateTokens(text);if(used+cost>maxTokens)return false;out.push(text);used+=cost;return true}
  push(`Repository: ${map.root}`);push(`Summary: ${map.summary}`);push(`Index cache: ${map.cache.hit} reused, ${map.cache.miss} parsed; graph ${map.cache.graph}`)
  if(map.gitStatus.length)push(`Git changes:\n${map.gitStatus.map(x=>`- ${x}`).join('\n')}`)
  if(map.important.length)push(`Important files:\n${map.important.slice(0,30).map(x=>`- ${x}`).join('\n')}`)
  const lines:string[]=[]
  for(const f of selected){if(lines.length>=maxPaths)break;const sig=f.symbols.slice(0,6).map(s=>`${s.kind} ${s.name} @${s.line}`).join(', ');lines.push(`- ${f.path}${f.structural>0.2?` [struct:${f.structural.toFixed(2)}]`:''}${sig?` :: ${sig}`:''}`)}
  push(`Structural file map (${Math.min(lines.length,maxPaths)}/${map.files.length}):\n${lines.join('\n')}`)
  return out.join('\n\n')
}
