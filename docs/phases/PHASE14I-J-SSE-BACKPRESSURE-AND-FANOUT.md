# Phase 14I-J — SSE backpressure isolation and multi-client fan-out

**Status:** Implemented with deterministic host-side coverage; Phase 14I remains IN PROGRESS.

## Problem

The Phase 14I-I client watchdog can abort a stream that stops delivering bytes, and the server already serializes SSE writes through `ServerResponse`'s `drain` event. However, `writeSse()` previously waited indefinitely if a peer remained connected but never drained. That could leave one request handler and its session subscription alive indefinitely.

## Implementation

- Added a 40-second per-frame drain deadline to the existing `writeSse()` helper.
- When the deadline expires, the helper returns `false` and destroys only the stalled response. The existing stream-handler `close` cleanup releases that subscriber.
- Kept all writes serialized through the existing SSE loop. Heartbeats, durable replay, live frames, and gap signals still share one writer.
- Kept `SessionEventBus`'s per-subscriber 128-frame transient buffer. The new tests prove one undrained subscriber can overflow its own queue while another drains every event.
- Kept JSONL + durable sequence as the replay source. After a timed-out connection, the existing client resumes from its last durable sequence and performs snapshot reconciliation after reconnect.

No dependencies, transports, event stores, or broker abstractions were added.

## Upstream reference

See `docs/research/PHASE14I-J-UPSTREAM-DELIVERY-ADAPTATION.md` for inspected OpenCode source revisions and the supplied OpenClaude remote-session implementation. The implementation adapts OpenCode's request-scoped stall handling while deliberately retaining TermAgent's bounded per-client queue rather than OpenCode's unbounded live PubSub.

## Verification

- `tests/phase14i-sse-backpressure.test.mjs`: **3/3 PASS**.
- Build: PASS.

The tests cover bounded drain timeout, subscriber queue isolation, and twelve-client durable fan-out. They are host-side integration/unit tests, not a real socket-level prolonged slow-reader test.

## Still open

- Real TCP slow-reader/backpressure behavior over a prolonged interval and higher fan-out stress.
- A provider-backed Agent turn with terminal and browser attached simultaneously; all tool lifecycle transitions must be visible before the run stops.
- Permission/question resolution from either attached client during an active turn, reconnect mid-turn, and exact transcript/DOM convergence.
- Daemon restart during provider generation, parent notification while the provider stream is active, and mobile network/background handoff.
- Long JSONL/lock contention measurements and physical Termux/Brave validation.
- Phase 14H context/compaction acceptance remains a separate open gate.
