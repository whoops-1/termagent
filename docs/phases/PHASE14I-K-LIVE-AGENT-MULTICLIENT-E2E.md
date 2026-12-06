# Phase 14I-K — Live Agent multi-client acceptance

**Status:** Implemented with deterministic host-side HTTP/runtime integration coverage; Phase 14I remains IN PROGRESS.

## Gap addressed

Phase 14I-I already verified two clients receiving durable events and recovery across a daemon restart. That test used explicit SessionStore writes. It did not run an active Agent turn through real tool execution and a pending permission/question interaction while both clients were attached.

## Test added

`tests/phase14i-live-agent-multiclient.test.mjs` creates the production runtime composition with `createRuntime()`, starts the real authenticated HTTP server, and attaches two independent `TermAgentClient` instances to one session.

A deterministic mock provider stream drives the actual Agent loop through three requests:

- A custom write-risk probe tool. The Agent blocks on the existing `PermissionGate`; both peers receive `session.permission.asked`. The browser client resolves the request; the tool executes exactly once and the durable resolution records `browser-peer` as the winner.
- The existing `question` tool. The Agent waits on the persisted question interaction while the turn remains active. The terminal client reconnects from the last delivered sequence, replays the permission resolution and intervening tool lifecycle, receives the already-persisted question, and answers it. The browser peer receives the durable resolution from `terminal-peer`.
- A final assistant text response. The test waits for the actual Agent turn to finish and compares both canonical `/snapshot` results.

The browser prompt POST stream is also checked for the same stable `callId` across `tool_start` and `tool_end`, plus the question and final `done` frame. The terminal and browser event sequences are each checked against the full expected contiguous range. Tool lifecycle states must replay in order: `pending → running → completed`.

## Architectural decision

No production runtime feature or new event abstraction was needed. The existing ownership model is correct for this scenario:

- `SessionStore` JSONL and monotonic sequence remain durable truth.
- `SessionEventBus` remains a live wakeup path.
- `PermissionGate` and question resolution remain daemon-owned and first-writer-wins.
- Both peer identities use the existing authenticated command routes.
- The reconnecting peer rebuilds state from durable events and the canonical snapshot.

Upstream review and rationale: `docs/research/PHASE14I-K-UPSTREAM-LIVE-SESSION-ADAPTATION.md`.

## Verification

- New active-turn test: **1/1 PASS**, repeated three consecutive times.
- Combined Phase 14I + Phase 14C SDK + Phase 14D Web View + child-provider credential integration group: **114/114 PASS** (serial).
- `npm run build`: PASS.
- Complete repository suite: **843/843 PASS across all 101 test files** (`node --test --test-concurrency=4 tests/*.test.mjs`, 31.3 seconds; zero failures/skips).
- `node scripts/verify-dist.mjs`: PASS.
- `node --check web/app/*.js`: PASS.
- `node dist/index.js --version`: `1.18.0`.
- `npm pack --dry-run --json`: PASS (333 package files; 530,576 bytes packed; 2,302,633 bytes unpacked).

The test uses a deterministic in-process mock provider stream. It exercises the real Agent loop and HTTP/SSE client/server routes, but not an external model provider or a rendered browser DOM.

## Still open

- Real provider-backed terminal + browser active generation and tool/permission/question/final-response parity.
- Rendered browser DOM/reducer parity for reasoning, Todo, task progress, diffs and session switching.
- Daemon restart during live provider generation and parent notification while provider streaming.
- Real TCP prolonged slow-reader behavior and sustained fan-out beyond the twelve-client fixture.
- Large JSONL/process-lock profiling and redacted lock diagnostics through `/doctor`/Web View.
- Physical Termux/Android and Brave/Chrome network handoff/background testing.
- Phase 14H context/compaction acceptance remains a separate open phase.

This substage does not close Phase 14I or Phase 14H and does not start Phase 14J.
