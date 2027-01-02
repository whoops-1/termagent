export type OrchestrationKind = 'swarm' | 'teamwork' | 'review' | 'init'

export interface OrchestrationCommand {
  kind: OrchestrationKind
  prompt: string
  mode: 'build' | 'plan' | 'explore'
  autonomous: boolean
  label: string
}

export const SWARM_USAGE = 'Usage: /swarm [--agents 2-4] <task>'
export const TEAMWORK_USAGE = 'Usage: /teamwork [--plan-only] <task>'

export function parseSwarmCommand(rawArg: string): OrchestrationCommand {
  let rest = String(rawArg || '').trim()
  let maxAgents = 4
  const flagMatch = /^--agents(?:=|\s+)(\S+)(?:\s+([\s\S]*))?$/i.exec(rest)
  if (flagMatch) {
    const parsed = Number(flagMatch[1])
    if (!Number.isInteger(parsed) || parsed < 2 || parsed > 4) {
      throw new Error('Swarm --agents must be an integer between 2 and 4.')
    }
    maxAgents = parsed
    rest = (flagMatch[2] ?? '').trim()
  }
  if (!rest) throw new Error(SWARM_USAGE)
  return {
    kind: 'swarm',
    mode: 'build',
    autonomous: true,
    label: `Swarm (${maxAgents} max workers)`,
    prompt: [
      `SWARM MODE (coordinator with up to ${maxAgents} parallel scoped workers):`,
      '',
      `Task:\n${rest}`,
      '',
      'Execution protocol:',
      '1. Inspect the repository first (`repo_map`, `glob`, `read_file`) and create a concise `todo` plan.',
      `2. Partition the task into 2 to ${maxAgents} independent workstreams with strictly NON-OVERLAPPING workspace path scopes.`,
      '3. Check `task_status(all_children=true)` if prior tasks exist, then launch the workers concurrently with `parallel_agents` using `wait_for_completion: true` and an appropriate `role` (`researcher`, `coder`, `reviewer`, `tester`) for each scope.',
      '4. Do not edit files inside an active worker scope while its worker is running.',
      '5. If any worker times out or fails, inspect `task_status` / `task_output`, resolve remaining work cleanly, and integrate all outputs.',
      '6. Run `verify_project` after integration. Do not declare completion until verification passes or report the exact blocker.',
      '7. Return a compact summary listing each worker (task ID, role, scope, status) and the verification evidence.',
    ].join('\n'),
  }
}

export function parseTeamworkCommand(rawArg: string): OrchestrationCommand {
  let rest = String(rawArg || '').trim()
  let planOnly = false
  if (/^--plan-only(?:\s+|$)/i.test(rest)) {
    planOnly = true
    rest = rest.replace(/^--plan-only\s*/i, '').trim()
  }
  if (!rest) throw new Error(TEAMWORK_USAGE)

  if (planOnly) {
    return {
      kind: 'teamwork',
      mode: 'plan',
      autonomous: false,
      label: 'Teamwork (plan-only)',
      prompt: [
        'TEAMWORK MODE (PLAN-ONLY — read-only researcher + planner handoff):',
        '',
        `Task:\n${rest}`,
        '',
        'Execution protocol:',
        '1. Use `task` with specialist roles `researcher` and `planner` (read-only) to inspect the codebase and map affected files, symbols, risks, dependencies, and tests.',
        '2. Do NOT modify any files or run arbitrary shell commands.',
        '3. Synthesize a concise ordered implementation and verification plan naming exact file paths, scope boundaries for parallel `coder` work, review risks, and test commands.',
      ].join('\n'),
    }
  }

  return {
    kind: 'teamwork',
    mode: 'build',
    autonomous: true,
    label: 'Teamwork (research → code → review → test)',
    prompt: [
      'TEAMWORK MODE (role-based engineering team pipeline):',
      '',
      `Task:\n${rest}`,
      '',
      'Coordinate the built-in specialist roles in order using `todo`, `task` / `parallel_agents`, and `verify_project`:',
      '1. RESEARCH & PLAN (`researcher` / `planner`, read-only): map the relevant code, constraints, and acceptance criteria; establish the `todo` plan before editing.',
      '2. IMPLEMENT (`coder` or disjoint `parallel_agents` coders): execute minimal, focused edits following repository conventions.',
      '3. REVIEW (`reviewer`, read-only): inspect the actual changes and surrounding context for bugs, edge cases, regressions, and security issues. Fix any real issues found.',
      '4. VERIFY (`tester` / `verify_project`): run project verification and targeted checks; iterate on any failures until green or report the exact blocker.',
      '5. Return a compact handoff summary covering each stage (research/plan, implementation, review findings & fixes, verification output).',
    ].join('\n'),
  }
}

// See docs/research/ for command provenance.
export function parseReviewCommand(rawArg: string): OrchestrationCommand {
  const raw = String(rawArg || '').trim()
  const target = raw.toLowerCase() === 'working tree' ? '' : raw
  const targetDirective = target
    ? `Target to review: ${target}\n- If it looks like a commit hash, run \`git show ${target}\`.\n- If it looks like a branch name, run \`git diff ${target}...HEAD\`.\n- If it looks like a PR URL or number, run \`gh pr view ${target}\` and \`gh pr diff ${target}\`.`
    : 'No target specified: review the uncommitted working tree (`git status --short`, `git diff`, and `git diff --cached`).'
  return {
    kind: 'review',
    mode: 'explore',
    autonomous: false,
    label: target ? `Review (${target})` : 'Review (working tree)',
    prompt: [
      'Perform a thorough, read-only code review focused on real bugs and regressions. Do NOT edit files.',
      '',
      targetDirective,
      '',
      'Review protocol:',
      '1. Gather the diff and list any untracked files.',
      '2. Diffs alone are not enough: read the full modified files to understand control flow, error handling, and repo conventions.',
      '3. Primary focus — bugs: logic errors, off-by-one mistakes, missing guards, null/empty/race edge cases, security/auth issues, swallowed errors, and unintended behavior changes.',
      '4. Secondary focus — structure and obvious performance problems (O(n²) on unbounded input, N+1 queries, hot-path blocking I/O).',
      '5. Only flag issues you are confident are real bugs in the changed code. Do not review untouched code and do not nitpick style.',
      '6. Present findings ordered by severity (Critical / Warning / Note) with exact file paths, line references, why it fails, and the concrete fix. If no real issues are found, say so clearly.',
    ].join('\n'),
  }
}

// See docs/research/ for command provenance.
export function parseInitCommand(rawArg: string): OrchestrationCommand {
  const raw = String(rawArg || '').trim()
  const focus = raw.toLowerCase() === 'repository defaults' ? '' : raw
  return {
    kind: 'init',
    mode: 'build',
    autonomous: false,
    label: 'Initialize AGENTS.md',
    prompt: [
      'Create or update `AGENTS.md` at the repository root.',
      '',
      'Keep it compact and high-signal: every line should answer "Would an agent likely miss this without help?"',
      ...(focus ? ['', `User-provided focus or constraints (honor these):\n${focus}`] : []),
      '',
      'How to investigate:',
      '- Read manifests, build/test/lint/typecheck configs, CI workflows, and any existing `AGENTS.md`, `CLAUDE.md`, or rules files first.',
      '- Inspect a small number of representative entrypoints only where architecture is still unclear.',
      '- Prefer executable sources of truth (package scripts, CI, configs) over stale prose.',
      '',
      'What to capture:',
      '- Exact build, test (including single-test), lint, and typecheck commands and ordering when it matters.',
      '- Directory/module boundaries and real entrypoints.',
      '- Repo-specific conventions, generated artifacts, and testing quirks.',
      '- Preserve valuable existing instructions when updating an existing `AGENTS.md`.',
    ].join('\n'),
  }
}

export function buildOrchestrationCommand(kind: OrchestrationKind, rawArg: string): OrchestrationCommand {
  switch (kind) {
    case 'swarm': return parseSwarmCommand(rawArg)
    case 'teamwork': return parseTeamworkCommand(rawArg)
    case 'review': return parseReviewCommand(rawArg)
    case 'init': return parseInitCommand(rawArg)
  }
}
