import type { SessionEvent, SessionMeta } from '../session/store.js'

export const FORK_NOTICE = `<fork-notice>
This conversation is a fork of another conversation, copied up to the branch point. The original conversation keeps running independently and may still be active, as may other forks.
- Work started before the fork belongs to the original session: background subagents, background shells, schedules, and earlier promised follow-ups. Their results and notifications go to the original, never here, and you cannot resume those subagents from this fork. Do not wait for them, redo them, or claim their results as yours; inspect current files, git state, PRs, or CI if needed.
- Files, repositories, branches, and external services are shared with the original. Before modifying something the original was working on (uncommitted changes, branches, worktrees, PRs, deploys), check its current state and place diverging work on a new branch or managed worktree (/worktree create).
- Otherwise work normally: new tasks need no extra branches or questions.
</fork-notice>`

export function isForkedSession(
  meta: Pick<SessionMeta, 'parentId' | 'kind'> | undefined,
  events: readonly Pick<SessionEvent, 'type'>[] = [],
): boolean {
  if (meta?.kind === 'subagent') return false
  if (typeof meta?.parentId === 'string' && meta.parentId.trim()) return true
  return events.some(event => event.type === 'branch')
}
