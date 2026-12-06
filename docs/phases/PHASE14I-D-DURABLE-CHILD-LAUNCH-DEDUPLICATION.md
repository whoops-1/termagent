# Phase 14I-D — Durable child launch admission and duplicate prevention

**Status:** Partial implementation; Phase 14I remains in progress.

## Why this increment exists

Phase 14I-B added current-turn child reconciliation and durable task result delivery. Phase 14I-C unified provider snapshots and secure credential handoff. The remaining orchestration path still relied too heavily on Agent prompt instructions to avoid launching the same child work repeatedly. In particular, `coordinated=true` bypasses workspace overlap checks, so the TaskManager needed an independent duplicate-admission rule.

## Upstream patterns studied

- OpenCode `packages/opencode/src/tool/task.ts` preserves child-session identity through `task_id`. The tool description explicitly instructs the parent not to sleep/poll or duplicate the active background task's work and to work on non-overlapping tasks instead.
- OpenClaude's existing TaskOutput/task registry path keeps task identity and lifecycle state shared between the launcher and worker. The bounded wait behavior remains the Phase 14I-B adaptation; this increment reuses its task-state discipline.

References reviewed:
- https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/tool/task.ts
- Supplied OpenClaude source archive: `src/tools/TaskOutputTool/TaskOutputTool.tsx` and `src/tasks/LocalAgentTask/LocalAgentTask.tsx`

## TermAgent adaptation

The existing `TaskManager.createAgent()` is the single admission authority. It derives a durable SHA-256 fingerprint from:

- parent session, parent task and parent turn identity;
- resolved working directory;
- normalized prompt text;
- sorted absolute workspace scopes;
- specialist role;
- selected provider identity, model and base URL.

Prompt normalization applies Unicode NFKC, line-ending and whitespace normalization, case folding, generated task/session-ID normalization, and trailing sentence punctuation removal. API keys are stripped before provider configuration is persisted and are never included in the fingerprint.

A fingerprint-specific named lock serializes equivalent create attempts before task records are inspected and persisted. The rules are:

1. An equivalent queued/running child is rejected, even when `coordinated=true`; the error includes the existing task ID and points to `task_status` or `task_id` resume.
2. An equivalent terminal child is not silently relaunched. The caller must resume the existing task with `task_id` or provide `retry_reason` (12–500 characters) describing a materially changed cause/configuration.
3. The normalized retry-reason digest is saved on the task. Reusing the same retry reason for the same launch fingerprint is rejected; a distinct cause may create a new attempt.
4. The retry cause is appended to the worker prompt so the child can explicitly address it.

`task`, `background_agent` and `parallel_agents` all forward the retry reason to this shared TaskManager contract. Existing `task_id` resume behavior is preserved.

The parallel launcher also handles partial failure safely. If a later child fails TaskManager admission or worker startup after earlier children in the same batch have started, those earlier workers are cancelled. This replaces the previous behavior that could mark task records failed without ensuring the already-started worker process was stopped.

## Important limitations

This is exact/formatting-normalized deduplication, not semantic similarity. Two materially equivalent prompts paraphrased differently may still have different fingerprints. The retry requirement enforces an explicit changed-cause explanation, but does not semantically verify the factual materiality of that explanation. Hard parent final-response gating is not implemented by this increment. Cross-process lock contention, owner-crash recovery and race stress testing remain open.

No new task manager, queue, broker, dependency, or execution runtime was added.

## Tests and verification

`tests/phase14i-parent-orchestration.test.mjs` now covers:

- concurrent duplicate admission under coordinated mode;
- case/whitespace/punctuation normalization;
- terminal retry requiring a changed cause;
- rejection of a previously used retry reason;
- restart persistence and separation by parent turn/workspace scope;
- retry-reason forwarding through `background_agent`;
- parallel batch rollback when a later child is rejected.

Build and focused-test results are recorded in `PROGRESS.md` and the current handoff. No provider APIs or external AI/API tokens are used by these tests.
