# Phase 14I-A — Durable background task reports and active-turn delivery

**Date:** 2026-11-12  
**Project:** TermAgent 1.18.0  
**Phase:** 14I — IN PROGRESS  
**Increment:** 14I-A  
**Scope:** Parent visibility for background task completion/failure, idempotent notification admission, same-turn injection and recovery retry.

## User-directed phase sequencing

Phase 14H remains IN PROGRESS. Its physical Termux/headroom validation, cross-provider evidence and real provider-rejected overflow evidence are still open. The user explicitly authorized Phase 14I to begin without spending further large amounts of provider/API tokens on exhaustive Phase 14H validation. Do not mark Phase 14H accepted. Treat its open checks as known risks and fix an H regression if one manifests during subsequent work.

## Diagnosis

Before this increment, `Agent.run()` called `SessionStore.consumeTaskNotifications()` only once, immediately after `beginTurn()`. A background child completing while the parent was already reasoning appended a durable `task.notification`, but the active Agent did not read it again. The parent therefore saw the result only on a later user turn. In addition, consumption wrote `task.notification.consumed` before `Agent.run()` separately appended the model-visible message. A process interruption between those writes could acknowledge a notification without persisting it into the turn. `TaskManager.recover()` also did not consistently retry already-terminal background tasks left with `parentNotified !== true`.

## Upstream implementation review

The following source implementations were inspected before adapting the design:

- OpenCode `packages/core/src/session/execution/subagent-report.ts` — resolves child completion, writes a durable report before post-commit delivery, uses stable notification identity, admits a synthetic message to the parent, handles conflicts, and wakes an active parent execution.
- OpenCode `packages/core/src/session/subagent-completion.ts` — formats completed/failed/cancelled child outcomes and acknowledges the background notification only after parent admission.
- OpenCode `packages/core/src/session/execution/restart.ts` — replays pending background notifications after restart and retains durable notification state until admission.
- OpenClaude `src/tasks/LocalMainSessionTask.ts` — uses a one-shot notified state and emits compact task completion notifications.
- OpenClaude `src/utils/messageQueueManager.ts` — places system/task notifications in the lower-priority command queue and notifies active query-loop subscribers.

Source links:

- https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/execution/subagent-report.ts
- https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/subagent-completion.ts
- https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/execution/restart.ts
- https://github.com/Twigpine/openclaude/blob/main/src/tasks/LocalMainSessionTask.ts
- https://github.com/Twigpine/openclaude/blob/main/src/utils/messageQueueManager.ts

## TermAgent adaptation

1. `SessionStore.appendTaskNotificationOnce()` serializes notification admission through the existing `withSessionMutation()` lease and checks the parent's JSONL for an existing `task.notification` with the same `taskId` before appending.
2. `SessionStore.consumeTaskNotifications(sessionId, turnId)` selects unread notifications, deduplicates by task ID, and appends one model-visible `message` event containing both the turn message and its `taskNotification` consumption identity. The message is the acknowledgement; this avoids a crash gap between separate message and consumed-marker appends. Legacy `task.notification.consumed` events remain readable.
3. `Agent.run()` drains pending notifications at turn entry and before every subsequent model request after a round. This makes a completion during a tool round available to the next request in the same turn.
4. The drain does not launch a new model request. If a parent turn is idle or has already returned its final response, the completion remains durable until the next ordinary user turn. This intentionally avoids a background-completion-triggered provider call and unnecessary token consumption.
5. `TaskManager.notifyParentCompletion()` uses the idempotent store append, preserving a bounded summary and output path reference without reading/inlining the full child output.
6. `TaskManager.recover()` retries terminal background tasks that still have `parentNotified !== true`. If notification admission already happened before a crash, task-ID idempotency prevents a duplicate parent message.

This reuses existing `TaskManager`, `SessionStore`, session lock, JSONL event, and Agent loop primitives. It does not add a queue service, event broker, dependency, or second Agent runtime.

## Changed files

- `src/session/store.ts`
- `src/tasks/manager.ts`
- `src/agent/agent.ts`
- `tests/phase14i-background-report-delivery.test.mjs`
- `TODO.md`
- `ARCHITECTURE.md`

## Verification

- `npm run build` — PASS.
- `node --test tests/phase14i-background-report-delivery.test.mjs tests/phase13i-tasks.test.mjs` — 14/14 PASS.
- Combined Phase 14I/task/Phase 14H regression command: `node --test tests/phase14i-background-report-delivery.test.mjs tests/phase13i-tasks.test.mjs tests/phase14h-provider-trace.test.mjs tests/phase14h-context-continuity.test.mjs` — 44/44 PASS.
- The active-turn regression uses a deterministic in-process mock Provider and a local test tool. It does not contact a real model endpoint or consume external AI/API tokens.

## What this increment proves

- A completion admitted during an active parent's tool round is included in the next provider request in that same turn.
- The parent model sees a compact structured notification, not the full child output.
- Duplicate notification admission and concurrent consumption through separate `SessionStore` instances are idempotent under the local test harness.
- The model-visible message and consumed identity are persisted in a single durable JSONL event.
- Recovery retries terminal background notifications whose parent acknowledgement was not saved, without duplicating the parent task-notification event.

## Remaining Phase 14I scope

- Parent-level task orchestration/reconciliation across multiple launched children, including timeouts, retries and no-progress detection.
- Child provider credential resolution and unified provider snapshots.
- Session lock contention, process identity, stale-lock recovery and write-amplification diagnostics.
- Live event delivery and convergence across terminal and Web View clients, including SSE reconnect and active tool lifecycle updates.
- Crash-injection, daemon restart, genuine cross-process contention and multi-worker stress coverage.

No claims are made about full Phase 14I completion, cross-client live-event closure, physical Termux testing of this increment, or production crash consistency beyond the tested store transaction boundaries.

### Final verification/hygiene note

After the 44/44 combined focused run, the existing provider-trace test's fake credential fixture was renamed from a key-shaped `sk-ant-test-...` literal to `synthetic-test-credential-...`; its redaction assertions remain intact. The updated provider-trace suite passed 9/9, the new Phase 14I suite passed 3/3, and the existing task suite passed 11/11 when run as separate commands. A later attempt to run the full 14H context-continuity file alone reached 18 passing subtests but hit the command timeout before a final TAP summary; that attempt is inconclusive. No external provider requests were made. The final source scan reported zero high-confidence provider-key/private-key patterns and found no `.env`, PEM/key, or raw JSONL evidence files.
