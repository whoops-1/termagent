import { promises as fs } from 'node:fs'
import path from 'node:path'
import { exists } from '../util/fs.js'
import { substituteSkillArguments } from '../skills/arguments.js'
import { parseFrontmatterDocument } from '../skills/frontmatter.js'

export type CustomAgent = { name:string; description:string; mode:'primary'|'subagent'|'all'; model?:string; prompt:string; permission?:Record<string,any>; hidden?:boolean; steps?:number; tools?:string[]; disallowedTools?:string[]; skills?:string[]; plugin?:{pluginId:string;pluginName:string;marketplace:string;version:string;installPath:string} }
export type CustomCommand = { name:string; description:string; agent?:string; model?:string; subtask?:boolean; template:string; allowedTools?:string[]; argumentHint?:string; source?:'custom'|'skill'|'mcp'; skillId?:string; baseDir?:string; mcpPrompt?:{server:string;promptName:string;arguments:Array<{name:string;required:boolean}>}; plugin?:{pluginId:string;pluginName:string;marketplace:string;version:string;installPath:string} }

function preserveLegacyCommandBlockScalarShape(value: unknown): unknown {
  if (typeof value === 'string') return value.includes('\n') ? value.replace(/\n+$/, '') : value
  if (Array.isArray(value)) return value.map(preserveLegacyCommandBlockScalarShape)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, preserveLegacyCommandBlockScalarShape(item)]))
  }
  return value
}

export function parseFrontmatterText(text: string) {
  const parsed = parseFrontmatterDocument(text)
  const meta = preserveLegacyCommandBlockScalarShape(parsed.meta) as Record<string, any>
  return {
    meta,
    body: parsed.body.trim(),
    warnings: parsed.warnings,
  }
}

async function scan(dir:string, suffix:string){const out:string[]=[];if(!(await exists(dir)))return out;for(const e of await fs.readdir(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())out.push(...await scan(p,suffix));else if(e.name.endsWith(suffix))out.push(p)}return out}
function unique<T>(xs:T[]){return [...new Set(xs)]}
export async function loadCustomAgents(cwd:string):Promise<CustomAgent[]>{
 const home=process.env.HOME||cwd; const dirs=unique([path.join(cwd,'.termagent','agents'),path.join(cwd,'.termagent','agent'),path.join(home,'.termagent','agents'),path.join(home,'.termagent','agent')]);
 const files=(await Promise.all(dirs.map(d=>scan(d,'.md')))).flat(); const out:CustomAgent[]=[]
 for(const f of files){const parsed=parseFrontmatterText(await fs.readFile(f,'utf8'));const name=path.basename(f,'.md');out.push({name,description:String(parsed.meta.description||name),mode:(parsed.meta.mode==='primary'||parsed.meta.mode==='all')?parsed.meta.mode:'subagent',model:parsed.meta.model,prompt:parsed.body,permission:parsed.meta.permission,hidden:Boolean(parsed.meta.hidden),steps:parsed.meta.steps})}
 return out
}
export async function loadCustomCommands(cwd: string): Promise<CustomCommand[]> {
  const home = process.env.HOME || cwd
  const dirs = unique([
    path.join(cwd, '.termagent', 'commands'),
    path.join(cwd, '.termagent', 'command'),
    path.join(cwd, '.openclaude', 'commands'),
    path.join(cwd, '.opencode', 'commands'),
    path.join(cwd, '.claude', 'commands'),
    path.join(home, '.termagent', 'commands'),
    path.join(home, '.openclaude', 'commands'),
    path.join(home, '.config', 'opencode', 'commands'),
    path.join(home, '.claude', 'commands'),
  ])
  const out: CustomCommand[] = []
  const names = new Set<string>()
  for (const dir of dirs) {
    for (const file of await scan(dir, '.md')) {
      const relative = path.relative(dir, file).split(path.sep)
      const fileName = relative.pop() || ''
      const segments = fileName.toLowerCase() === 'skill.md'
        ? [...relative]
        : [...relative, fileName.replace(/\.md$/i, '')]
      const name = segments.filter(Boolean).join(':')
      if (!name || names.has(name.toLowerCase())) continue
      names.add(name.toLowerCase())
      const content = await fs.readFile(file, 'utf8')
      const parsed = parseFrontmatterText(content)
      if (parsed.meta['user-invocable'] === false) continue
      const isSkillDocument = fileName.toLowerCase() === 'skill.md'
      out.push({
        name,
        description: String(parsed.meta.description || name),
        agent: parsed.meta.agent,
        model: parsed.meta.model,
        subtask: Boolean(parsed.meta.subtask),
        template: parsed.body,
        allowedTools: Array.isArray(parsed.meta['allowed-tools']) ? parsed.meta['allowed-tools'].map(String) : undefined,
        argumentHint: typeof parsed.meta['argument-hint'] === 'string' ? parsed.meta['argument-hint'] : undefined,
        ...(isSkillDocument ? { baseDir: path.dirname(file) } : {}),
        source: 'custom',
      })
    }
  }
  return out
}

export function renderCommand(command:CustomCommand,args:string[]){return substituteSkillArguments(command.template,args.join(' '),[],command.baseDir)}
