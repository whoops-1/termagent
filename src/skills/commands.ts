import type { CustomCommand } from '../agent/custom.js'
import { listSkillDescriptors, type SkillDescriptor } from './catalog.js'

export const RESERVED_SKILL_COMMAND_NAMES = [
  'help', 'model', 'models', 'variants', 'status', 'sessions', 'resume', 'new', 'plan', 'build', 'explore',
  'mode', 'agent', 'agents', 'theme', 'effect', 'banner', 'animations', 'context', 'thinking', 'repomap', 'history', 'editor', 'export', 'marketplace-auto-update', 'queue', 'interrupt', 'cancel', 'abort', 'compact', 'undo', 'redo',
  'fork', 'branch', 'diff', 'tasks', 'subagents', 'subagent-send', 'subagent-resume',
  'task-log', 'task-output', 'checkpoint', 'checkpoints', 'restore', 'permissions',
  'questions', 'device', 'provider', 'connect', 'quit', 'exit', 'skill', 'skills',
  'skill-registry', 'commands', 'auto', 'clear', 'doctor', 'usage', 'details', 'vim',
  'stash', 'marketplace', 'plugins', 'settings', 'config', 'provider', 'plan', 'build', 'explore',
  'sessions', 'resume', 'fork', 'skills', 'doctor', 'permissions', 'compact', 'diff', 'undo', 'redo',
  'clear', 'auto', 'vim', 'queue', 'tasks', 'task-log', 'checkpoints', 'checkpoint', 'restore', 'cancel',
  'repomap', 'editor', 'export', 'thinking', 'details', 'history', 'plugins', 'marketplace-auto-update',
  'new', 'mode', 'branch', 'subagents', 'task-output', 'questions', 'device',
  'goal', 'swarm', 'teamwork', 'review', 'init', 'worktree', 'home-memory', 'btw',
]

export type RegisteredSkillCommand = CustomCommand & {
  source: 'skill'
  skillId: string
}

/**
 * Turn a discovered skill into a safe terminal command name. Local skills keep
 * their declared directory name (for example `unslop` -> `/unslop`). Namespaced
 * plugin/registry skills receive a stable prefix to avoid hiding local skills.
 */
export function skillCommandName(skill: SkillDescriptor): string {
  const raw = skill.pluginId || skill.source === 'registry'
    ? `${skill.pluginName || skill.pluginId || skill.id}-${skill.name}`
    : skill.name
  const normalized = raw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32)
  return normalized || 'skill'
}

export function registerSkillCommands(
  skills: SkillDescriptor[],
  reservedNames: string[] = [],
): RegisteredSkillCommand[] {
  const reserved = new Set(reservedNames.map(name => name.toLowerCase()))
  const used = new Set(reserved)
  const commands: RegisteredSkillCommand[] = []
  for (const skill of [...skills].sort((a, b) => a.id.localeCompare(b.id))) {
    if (skill.userInvocable === false) continue
    const base = skillCommandName(skill)
    // Native and explicit custom commands win. Skills only register aliases
    // when no command with the same name already exists (shared command-registry precedence).
    if (reserved.has(base)) continue
    let name = base
    let suffix = 2
    while (used.has(name)) {
      const tail = `-${suffix++}`
      name = `${base.slice(0, Math.max(1, 32 - tail.length))}${tail}`
    }
    used.add(name)
    commands.push({
      name,
      description: skill.description,
      template: '',
      argumentHint: skill.argumentHint,
      source: 'skill',
      skillId: skill.id,
    })
  }
  return commands
}

export async function loadSkillCommands(cwd: string, reservedNames: string[] = []): Promise<RegisteredSkillCommand[]> {
  return registerSkillCommands(await listSkillDescriptors(cwd), reservedNames)
}
