# Phase 14I-E — Runtime parent completion barrier

## Upstream implementation review

Reviewed the supplied OpenClaude source archive, especially:

- `src/tools/TaskOutputTool/TaskOutputTool.tsx`: `waitForTaskCompletion()` polls task state until terminal or timeout, checks cancellation, and returns the latest task state on timeout without cancelling the worker.
- `src/tasks/LocalMainSessionTask.ts`: background task lifecycle and parent notification admission through the existing message queue.
- `src/utils/messageQueueManager.ts`: queued task notifications are delivered into the active conversation path rather than creating a second parent runtime.

These patterns informed a bounded, non-cancelling wait and notification-before-final-answer behavior. TermAgent retains its `TaskManager`, `SessionStore` notification mailbox and Agent loop.

## Implementation

- Injected the existing shared `TaskManager` into server Agents, standalone terminal Agents, and detached child-worker Agents.
- Before a no-tool response can be released as final, `Agent.run()` inspects direct child-agent tasks scoped to the current parent session/task/turn.
- Persistent background shell tasks are excluded from this barrier because services/watchers may intentionally remain running after the parent turn.
- Candidate final text is buffered while an unreconciled child agent exists; tool-call round text is still released after the provider round is classified as a tool round.
- Active child agents are waited concurrently through `TaskManager.wait()`; the wait does not cancel workers. `TERMAGENT_PARENT_CHILD_WAIT_MS` defaults to 30,000 ms and is clamped to 120,000 ms.
- The observed child IDs, counts, wait flag, timeout and reconciliation status are durably recorded through the existing `task.reconciliation` event.
- Terminal background-agent notifications that were not durably acknowledged are retried under the existing per-task lock. Pending completion notifications are consumed into the current parent turn before finalization. If a child completes during the wait, the first candidate final answer is discarded and a fresh provider response is requested with the notification in context.
- If children remain active after the bounded wait, the candidate final text is withheld and replaced with a deterministic not-complete status listing the outstanding task IDs. Workers remain active and can be observed/resumed later.
- The barrier applies recursively to child Agents because each worker receives the same TaskManager and passes its own `taskId` as the parent scope for grandchildren.

## Tests

`tests/phase14i-parent-completion-gate.test.mjs` covers:

1. Active child remains running: candidate success text is never streamed; the runtime returns a not-complete message with the task ID and persists a partial reconciliation event.
2. Terminal background child has a missed notification: the finalization barrier retries the idempotent notification, consumes it into the same turn, discards the premature candidate final text, and requests a fresh final response.

All fixtures are deterministic and use no external provider API.

## Verification

- `npm run build` — PASS
- `node scripts/verify-dist.mjs` — PASS
- `node dist/index.js --version` — `1.18.0`
- Focused Phase 14I/13I/Agent regression batch — 53/53 PASS
- Full repository suite: `node --test --test-concurrency=4 tests/*.test.mjs` — 766/766 PASS
- `npm pack --dry-run` — PASS (325 package files)
- No external provider API calls or AI tokens were used
- Physical Termux and live Web View/daemon validation were not performed

## Scope and limitations

This gate covers direct child-agent tasks launched in the current parent turn. It intentionally excludes persistent background shell processes. It uses a bounded wait, not an indefinite wait; a still-running child blocks the parent's completion claim and is reported explicitly. Semantic no-progress detection, paraphrase-level duplicate detection, multi-process lock crash injection, and notification/reconciliation races at daemon restart remain open.

Phase 14I remains IN PROGRESS. Phase 14H remains IN PROGRESS as a monitored risk.
