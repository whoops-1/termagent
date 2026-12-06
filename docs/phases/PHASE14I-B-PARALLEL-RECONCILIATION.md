# Phase 14I-B — Parent-task orchestration and parallel reconciliation

Date: 2026-11-12  
Status: **PARTIAL IMPLEMENTATION — focused tests pass**

## Upstream implementation research

Reviewed the supplied OpenClaude source archive and the upstream `src/tools/TaskOutputTool/TaskOutputTool.tsx` implementation. Its task-output path supports explicit blocking/non-blocking observation; the wait loop returns the latest task state on timeout rather than cancelling the worker. Its task UX also keeps background work separate from repeated model polling.

Reviewed OpenCode's current [`packages/opencode/src/tool/task.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/tool/task.ts). The implementation preserves child session identity through `task_id` resumption, automatically injects completed/failed background results into the parent, and explicitly instructs the parent not to sleep/poll or duplicate the same work while a background child runs. TermAgent adapts those semantics to its existing task records, parent graph, session mailbox and tool contracts; it does not adopt OpenCode's Effect/background-job runtime.

## Implementation

### Turn-scoped durable child identity

- Added optional `parentTurnId` to the existing `TaskRecord` and persisted it through the existing `TaskManager` JSON/task-event record.
- Added `ToolContext.turnId`, populated from the active `Agent.run()` turn.
- Threaded the turn identity through `task`, `background_agent`, `parallel_agents`, the persistent `background` shell tool, managed `bash`/`git` shell commands, and verification shell commands.
- Retained the existing `parentSessionId`, `parentTaskId`, `scopePaths`, delegation depth and specialist role. No new task registry was introduced.

### Parent-owned child reconciliation

- Added `TaskManager.childTasks()` to return direct child agents and persistent background shell tasks for a parent session/task. The default query is scoped to the active parent turn; `include_previous_turns` deliberately expands the query.
- Extended the existing `task_status` tool: an ID still performs the original one-task lookup, while `all_children: true` enumerates the direct child set. The optional `block: true` waits for all selected tasks concurrently, with a 30-second default and 120-second maximum.
- Model-facing status values are `queued`, `running`, `completed`, `failed`, `cancelled`, or `timed_out`. `timed_out` is an observation result and includes the underlying worker state; it never cancels the worker.
- Results and errors are bounded to 2,000 and 1,000 characters. Full task logs are not injected into the parent model context. Child session IDs and output paths remain references for deliberate retrieval.
- Each non-empty reconciliation is durably appended to the parent session as `task.reconciliation`, projected to the durable protocol event kind `session.task.reconciled`.
- Added Agent system guidance to retain child IDs and scopes, avoid overlapping/duplicate work and repeated polling, and reconcile current-turn children before declaring completion.

This decision contract is prompt-level guidance, not a hard runtime completion barrier. It does not yet prevent a model from ignoring reconciliation instructions or prove that every possible launch route is tracked under all restart scenarios.

### Parallel batch behavior

`parallel_agents` keeps its non-blocking default and its existing opt-in `wait_for_completion`/`timeout_ms` batch reconciliation. The batch still waits concurrently and returns every child ID with a bounded result/error preview. Scope validation and active-agent fan-out limits remain in the existing tool/manager paths.

## Regression coverage

`tests/phase14i-parent-orchestration.test.mjs` covers:

1. Mixed parallel child outcomes and bounded result/error projection.
2. Non-blocking default and timeout validation.
3. Current-turn direct-child reconciliation, including a persistent shell task.
4. Exclusion of earlier-turn children by default and explicit inclusion on request.
5. Durable parent-session reconciliation event with the correct child IDs and turn ID.
6. Timeout does not cancel queued/running children.
7. Backward-compatible single-ID `task_status` lookup and invalid empty query rejection.
8. Nested reconciliation uses `parentTaskId` and does not include sibling tasks.

## Verification

- `npm run build` — PASS.
- Focused Phase 14I parent orchestration + background report delivery + Phase 13I task regression suites — **19/19 PASS**.
- Deterministic local task fixtures only; no provider calls or external AI/API tokens.
- `node scripts/verify-dist.mjs` — PASS.
- `npm pack --dry-run` — PASS (325 package files; 505.4 kB package, 2.2 MB unpacked).
- Full `npm test` was attempted with a 180-second execution cap; the run exceeded that cap after progressing through the early UI test groups. No assertion failure was reported in the captured output, but the global suite is **not marked passed**.
- Physical Termux testing and live daemon/Web View checks have not been run for this increment.

## Remaining scope

- Hard runtime completion gating so an agent cannot silently finalize while required child work remains active.
- Repeated no-progress launch detection, stable scope/fingerprint deduplication, and changed-cause requirements before retrying deterministic failures.
- Multi-process notification/reconciliation races, reconnect and daemon-restart stress tests.
- Follow-on provider work is partially implemented in Phase 14I-C: shared route snapshots and process-local fd 3 credential handoff are now covered; full account/adapter identity and lifecycle remain open. See `PHASE14I-C-CHILD-PROVIDER-CREDENTIAL-HANDOFF.md`.
- Session-state lock ownership/hold-time diagnostics and JSONL append/index integrity.
- Live terminal/Web View event convergence and connected-but-stalled subscriber recovery.

Phase 14I remains IN PROGRESS. Phase 14H remains IN PROGRESS and is treated as a monitored risk under the user's explicit decision to continue without exhaustive provider-backed validation.
