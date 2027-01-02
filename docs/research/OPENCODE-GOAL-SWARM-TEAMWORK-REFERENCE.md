# OpenCode Feature Import Reference: `/goal`, `/swarm`, `/teamwork`, `/review`, `/init`

Reference repo: `anomalyco/opencode` at commit `a1316180`.

## Provenance (honest split)

### Directly adapted from OpenCode `a1316180`
- **`/goal`** — ported from `packages/core/src/plugin/goal.ts`, `packages/schema/src/goal.ts`, and `packages/core/src/plugin/goal/{kickoff,continuation,judge,reminder}.txt` into `src/agent/goal.ts`:
  - Per-session durable state machine (`active | paused | complete`) scoped by `sessionId` so forked child sessions never inherit a parent's goal.
  - Process `boot` ID guard: active goals from a prior daemon/process restore as `paused`.
  - Independent read-only LLM judge (`done | continue | blocked | paused | wait`), retry once on malformed JSON, context-overflow compaction retry once before pausing, `<untrusted_objective>` XML escaping, single-pass template rendering, balanced user-message excerpt budget, monotonic revision check (`sameGoalRevision`) so `/goal pause` and `/goal clear` win races.
  - Stall detection (`GOAL_MAX_STALLS = 3` consecutive no-progress or repeated-reason rounds) and round cap (`TERMAGENT_GOAL_MAX_ROUNDS`, default `50`, range `1..100`).
  - TermAgent adaptation: when the judge returns `wait` for active background tasks, `/goal` pauses cleanly with the running task IDs and instructs the user to run `/goal resume` after they finish rather than blocking an HTTP request or spinning.
- **`/review [target]`** — adapted from `packages/core/src/plugin/command/review.txt` into `src/agent/orchestration.ts` (read-only `explore` mode, full-file context reading, bug-first severity report).
- **`/init [focus]`** — adapted from `packages/core/src/plugin/command/initialize.txt` into `src/agent/orchestration.ts` (manifest/config/CI-first `AGENTS.md` creation/update).

### Native TermAgent additions (not built-in slash commands in OpenCode `a1316180`)
OpenCode `a1316180` does not ship `/swarm` or `/teamwork` slash commands. TermAgent builds both natively on top of its existing `parallel_agents`, `TaskManager`, and `SPECIALIST_ROLES` (`researcher`, `planner`, `coder`, `reviewer`, `tester`, `general`) modules:
- **`/swarm [--agents 2-4] <task>`** — autonomous `build` coordinator that partitions work into 2–4 strictly non-overlapping workspace scopes, invokes `parallel_agents` with `wait_for_completion: true`, reconciles outcomes, and verifies with `verify_project`.
- **`/teamwork [--plan-only] <task>`** — role-based pipeline (`researcher`/`planner` → `coder` → `reviewer` → `tester`) in autonomous `build` mode, or read-only `plan` mode with `--plan-only`.

## Follow-up OpenCode candidates not yet imported
- Managed git worktrees (`packages/core/src/worktree.ts`, `packages/server/src/handlers/worktree.ts`).
- Home-directory user memory (`packages/core/src/plugin/home-memory.ts`).
- Model-family prompt tuning (`packages/core/src/plugin/optimize.ts`).
- Tool-input JSON repair (`packages/core/src/plugin/tool-input-repair.ts`).
