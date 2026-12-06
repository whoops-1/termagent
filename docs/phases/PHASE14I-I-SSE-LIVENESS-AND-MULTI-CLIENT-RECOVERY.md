# Phase 14I-I — SSE liveness and multi-client recovery

**Status:** Implemented with deterministic integration coverage; Phase 14I remains IN PROGRESS.

## Problem

The authenticated session and task event endpoints already replay the durable sequence log, publish runtime wakeups, poll the durable store for detached-worker writes, and emit an explicit heartbeat every 15 seconds. However, `TermAgentClient` previously waited indefinitely on `ReadableStreamDefaultReader.read()`. A half-open mobile connection could therefore remain stuck forever: no clean EOF, no thrown error, and no reconnect attempt. A successful HTTP handshake or a `ready` frame could also reset retry accounting even when the stream never delivered usable progress.

## Upstream research and adaptation

Reviewed OpenCode's current client connection implementation and its focused connection tests:

- [`packages/client/src/solid/connection.ts`](https://github.com/anomalyco/opencode/blob/024a1462f55aa64243b859729b2d0816b42b17e3/packages/client/src/solid/connection.ts) implements a 45-second idle watchdog, aborts the active stream request when it stalls, and returns through the existing reconnect loop. Its comment explains that the server sends a keepalive every 15 seconds.
- [`packages/client/test/solid-connection.test.ts`](https://github.com/anomalyco/opencode/blob/024a1462f55aa64243b859729b2d0816b42b17e3/packages/client/test/solid-connection.test.ts) tests silent-stream replacement, keepalive survival, forced resynchronization, close/error reconnects, and the rule that reconnecting the volatile stream must not imply replay from an event ID.
- [`packages/core/src/bus.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/bus.ts) implements durable aggregate-log replay by subscribing to the durable wakeup channel before reading the history, capturing a sequence watermark, replaying through that watermark, then rereading from the latest sequence after each wake. [`packages/core/src/session.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session.ts) exposes this as a public ordered session log with a `Synced` marker.

TermAgent already has the corresponding durable ownership boundaries: append-only SessionStore JSONL is authoritative; SessionEventBus provides only in-process wakeups; the HTTP SSE route replays by durable sequence and polls for detached-worker writes. This increment therefore adapts OpenCode's **client-side liveness watchdog**, not its event bus or session store. It keeps TermAgent's explicit JSON `heartbeat` frames (rather than switching to comment keepalives), existing durable cursor, retry loop, and caller-owned cancellation signal. OpenClaude's task message queue was not reused as a transport because it is an in-process volatile queue, while this recovery path must span attached clients and daemon replacement.

## Implementation

`src/client/client.ts` now adds `EventStreamOptions.idleTimeoutMs`:

- Default: 45,000 ms, three times the existing 15-second server heartbeat interval.
- `0`: disables the idle watchdog for callers that explicitly need the previous unbounded-read behavior.
- Applies to both `streamEvents()` and `streamTaskEvents()`.
- The watchdog races the next parsed SSE frame against the idle deadline. On timeout it aborts only the current HTTP request using a per-attempt `AbortController` linked to, but distinct from, the caller's `AbortSignal`.
- The existing outer generator then uses its normal reconnect path and last delivered durable sequence. The caller's signal remains available to stop the whole subscription.
- Durable/session live frames and heartbeat frames reset consecutive retry accounting. A `ready` frame or HTTP 200 handshake alone does not, preventing endless ready-only reconnect loops from resetting `maxRetries`.
- Request listeners and the active reader are cleaned up at the end of each attempt.
- On browser SSE recovery, `web/app/app.js` now reconciles the canonical session snapshot with `refreshCurrent()` before clearing the lost-connection state or showing the fully-recovered banner. If reconciliation fails, the UI keeps the warning and retries reconciliation on a later ready frame instead of treating the replay transport alone as full state recovery.

No new runtime, event bus, durable store, HTTP route, or npm dependency was introduced.

## Regression coverage

`tests/phase14i-event-stream-recovery.test.mjs` adds six tests:

1. A silently stalled session SSE connection is aborted, reconnects from the last delivered durable sequence, and receives the next durable event without replaying the first.
2. Setting `idleTimeoutMs: 0` disables the watchdog and preserves an intentionally unbounded stream read.
3. Repeated `ready`-only connections do not reset the configured consecutive retry budget.
4. A healthy quiet stream remains connected when explicit heartbeat frames arrive before the idle deadline.
5. Task event streams use the same watchdog and resume from the last task-event sequence.
6. Two attached clients receive the same live tool lifecycle event. After one client disconnects, the remaining peer receives the completion and tool-result events. The daemon is then stopped, additional durable events are appended by a detached SessionStore while it is down, and the still-attached peer reconnects to the restarted server at the same address and replays the missing events in exact sequence order without duplicates.

The multi-client test exercises the real HTTP/SSE route, TermAgentClient, SessionStore JSONL, SessionEventBus subscriptions, detached durable writes, and a daemon replacement. A separate Web View source regression verifies that snapshot reconciliation is awaited before the UI clears its lost-connection state; it does not simulate a live browser DOM. The combined Phase 14I/14D/14C focused group includes that regression.

## Verification

Verification: focused Phase 14I + 14D + 14C acceptance group **110/110 PASS** (serial); complete repository suite **839/839 PASS** (four workers; zero skipped); `npm run build` PASS; `node scripts/verify-dist.mjs` PASS; `node --check web/app/*.js` PASS; CLI reports `1.18.0`; `npm pack --dry-run --json` PASS (333 files, 530,220 bytes packed, 2,301,562 bytes unpacked). The package still declares zero runtime and development dependencies. Physical device validation remains separate.

## Still open

- Physical Termux/Android and Brave/Chrome validation, including background/foreground and network handoff behavior.
- A provider-backed active turn with terminal and browser attached simultaneously, including permission/question resolution from either client.
- Browser DOM reconciliation for reasoning, Todo, task progress, diffs, permissions/questions, and final-message parity.
- Slow SSE consumers, high fan-out, long-running streams, daemon restart during a live provider generation, and parent notification while the provider stream is active.
- Phase 14I-G physical Termux lock contention/large-log measurements and exposing redacted diagnostics through `/doctor` or Web View.
- Phase 14H context/compaction acceptance remains separate and open.

This report does not close Phase 14I or Phase 14H.

## Browser snapshot reconciliation follow-up (2026-11-14)

A reconnect now triggers an authoritative `refreshCurrent()` after the new SSE `ready` frame and before the Web View clears its `connectionLost` state or reports full recovery. Durable replay still fills the sequence gap; the snapshot repairs canonical messages, status, pending interactions, context, Todo, queue, diff, tasks, checkpoints, and subagent projections. This matters because live text/reasoning deltas are intentionally transient and cannot be reconstructed from the durable event cursor alone. If snapshot reconciliation fails, the UI reports that the transport is back but the session projection is not yet reconciled; it does not display the success banner.

### Upstream research

- OpenCode client connection: [`packages/client/src/solid/connection.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/client/src/solid/connection.ts) — inspected its 45-second idle watchdog, request-scoped abort/reconnect, and optional page lifecycle/network resynchronization. TermAgent already implemented the watchdog in this substage; the new browser change adapts the recovery principle while preserving TermAgent's durable cursor and heartbeat protocol.
- OpenCode connection tests: [`packages/client/test/solid-connection.test.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/client/test/solid-connection.test.ts) — reviewed tests for stalled streams, keepalives, forced resync, and reconnect behavior.
- OpenClaude remote session hook: [`src/hooks/useRemoteSession.ts`](https://github.com/Gitlawb/openclaude/blob/main/src/hooks/useRemoteSession.ts) — reviewed its remote stream projection for assistant/tool updates and permission callbacks. TermAgent retains its own server-owned PermissionGate and durable interaction events rather than adopting OpenClaude's client-side manager queue.
- OpenCode reconnect drift report: [issue #13947](https://github.com/anomalyco/opencode/issues/13947) — documents the class of UI state drift after reconnect and the need to refresh canonical state after connection restoration.

### Verification

- `tests/phase14i-webview-interaction-state.test.mjs` plus `tests/phase14i-event-stream-recovery.test.mjs`: **10/10 PASS** after the reconnect reconciliation change.
- `npm run build`: PASS.
- `node --check web/app/app.js`: PASS.
- `node scripts/verify-dist.mjs`: PASS.

This follow-up is deterministic source-contract coverage, not a rendered-browser test. Provider-backed terminal/browser E2E, DOM-level reducer parity, slow consumers/fan-out stress, mobile background/network handoff, and physical Termux/Brave verification remain open. Phase 14I remains IN PROGRESS.

## Final verification refresh (2026-11-14)

- Phase 14I focused suite: **94/94 PASS** (`node --test --test-concurrency=3 tests/phase14i-*.test.mjs`).
- Complete repository inventory: **838/838 PASS across all 99 test files**, run in bounded batches. The one-shot aggregate command exceeded the execution window without reporting a failing assertion; the individual file batches completed successfully.
- `npm run build`: PASS.
- `node --check web/app/app.js`: PASS.
- `node scripts/verify-dist.mjs`: PASS.
- `npm pack --dry-run`: PASS (333 package files; 530,220 bytes packed).
- `node dist/index.js --version`: `1.18.0`.

The package test script remains serial (`--test-concurrency=1`); this verification used bounded Node test batches and does not claim a complete `npm test` invocation. No physical Android/Termux or rendered-browser test was performed.
