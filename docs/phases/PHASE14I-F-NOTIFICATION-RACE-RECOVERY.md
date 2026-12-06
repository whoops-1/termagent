# Phase 14I-F — Notification race and recovery hardening (partial)

**Status:** Implemented for deterministic lifecycle/concurrency scenarios; Phase 14I remains in progress.

## Upstream patterns reviewed

OpenClaude's `src/tasks/LocalAgentTask/LocalAgentTask.tsx` uses one task-state update to guard the `notified` flag before enqueueing a `task-notification` message. Its `src/utils/messageQueueManager.ts` places task notifications in the shared command queue at lower priority than user input, preserving FIFO order within a priority. This establishes a clear admission-before-delivery pattern and prevents duplicate model-visible notifications in the process-local task state.

TermAgent uses a different durability boundary: `SessionStore.appendTaskNotificationOnce()` treats `taskId` as the idempotency key and persists the notification to the parent session JSONL. `consumeTaskNotifications()` atomically writes each model-visible message with its task notification identity. The existing task graph, task event log and session store remain authoritative; no new broker or queue was created.

OpenCode's current task/session conventions were also checked: the parent retains the child `task_id` and resumes the same child context instead of duplicating active background work. Phase 14I-F does not change that identity or launch contract.

## Implementation

- Added `tests/phase14i-notification-races.test.mjs` and `tests/fixtures/phase14i-notification-worker.mjs`.
- Four independent Node processes race eight shared notification IDs plus twelve unique IDs per process. The expected parent log contains 56 unique `task.notification` events.
- Four independent processes race to consume notifications for one active turn. Exactly 56 messages with distinct `taskNotification.taskId` values are admitted; later consumption returns no messages.
- Twelve child tasks are completed concurrently through two independent `TaskManager` instances. Each task has exactly one durable parent notification, and its task record reaches `parentNotified=true`.
- A deterministic crash-window test forces task event logging to fail after the parent JSONL notification append. A newly constructed `TaskManager.recover()` retries delivery and acknowledgement twice; the parent notification and `parent_notified` task event remain singular.
- `TaskManager.setSessionStore()` binds the canonical runtime `SessionStore`. `src/server/runtime.ts` and `src/cli/repl.ts` now pass their already-owned store to the manager. `notifyParentCompletion()` and `recordChildReconciliation()` use this store when bound, so durable writes publish on the runtime's `SessionEventBus`.
- Detached workers remain separate processes and cannot publish into the daemon's in-memory event bus. This is intentional: their durable appends are observed by the existing HTTP SSE poll of the authoritative session sequence (1 second interval), preserving cross-process correctness without a second notification system.

## Verification

- Focused Phase 14I-F notification race suite: 4/4 passed.
- TypeScript build: passed.
- Full repository suite `node --test --test-concurrency=4 tests/*.test.mjs`: 770/770 passed on a clean run. One additional repeated run encountered a transient `EPIPE` in the untouched pre-tool plugin-hook test; `tests/plugin-components-phase5.test.mjs` passes 12/12 in isolation.
- TypeScript build and `node scripts/verify-dist.mjs`: passed; CLI version `1.18.0`; `npm pack --dry-run`: passed with 325 package files.
- The default serial `npm test` exceeded a 240-second cap after 243 tests; a concurrency-2 attempt exceeded 180 seconds after 439 tests. These are incomplete timed-out runs, not passes and not reported assertion failures.
- No external provider/API requests or AI tokens were used.

## Remaining scope

This increment does not claim full notification delivery closure. Still required: live terminal plus browser E2E while an Agent turn remains active; notification arriving at exact tool/turn/finalization boundaries; provider stream and parent wakeup behavior; browser and terminal reconnect convergence; daemon restart with attached SSE clients; slow SSE consumers; and physical Termux/Android validation. The session-state lock contention and process-start identity work also remain open in TODO.
