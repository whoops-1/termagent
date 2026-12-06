# Phase 14I-J — Upstream event-delivery research and adaptation

Date: 2026-11-14

## Scope

The continuation targets two remaining Phase 14I reliability concerns in the existing HTTP/SSE path: a response that never emits Node's `drain` event, and whether one slow subscriber can degrade other attached clients. It does not introduce a new event transport, event broker, session store, or renderer.

## OpenCode source review

Inspected the current `dev` branch files from `anomalyco/opencode`:

- `packages/client/src/solid/connection.ts`, blob `01e6b75b28c1c84d705c74b5f5f31063cc03d6c0`: creates a request-scoped `AbortController`, treats keepalive bytes as activity, aborts a stalled stream after a 45-second default idle timeout, and reconnects through the existing connection loop. It batches client event callbacks at a short flush interval. TermAgent already adapted the core watchdog/reconnect ideas in Phase 14I-I; this continuation preserves the independent abort scope and durable cursor behavior.
- `packages/client/test/solid-connection.test.ts`, blob `60219ed73ea3339cb461dad379fc35c577d4443e`: tests idle replacement, keepalive survival, forced resync, disconnect recovery, and the fact that a volatile stream does not become a replay cursor. These guided the transport-level expectations, not a direct test-framework or UI import.
- `packages/core/src/bus.ts`, blob `42247d2768cebab03cf9408c7acb3d19a9a4081d`: keeps a process-wide live `PubSub.unbounded` stream separate from its per-aggregate durable log and durable wake subscriptions. TermAgent deliberately does **not** copy the unbounded live queue: it runs on memory-constrained Termux devices and already has a per-subscriber 128-frame live buffer, overflow indication, durable sequence replay, and canonical snapshot reconciliation.

## OpenClaude source review

Inspected the supplied `openclaude-main.zip` source, particularly `src/hooks/useRemoteSession.ts`. The remote viewer uses a WebSocket-backed `RemoteSessionManager`, a response watchdog, explicit reconnect/disconnect callbacks, bounded UUID tracking to suppress duplicate echoes, and clears transient in-progress task/tool indicators across a connection gap rather than letting stale activity remain visible. This is a useful remote-client lifecycle reference, but its WebSocket transport and client-managed remote projection are not copied into TermAgent. TermAgent retains HTTP/SSE and the daemon-owned `PermissionGate`, task graph, durable session event log, and snapshot APIs.

## TermAgent decision

1. Keep `SessionStore` JSONL plus monotonic sequence as durable truth. `SessionEventBus` remains a wakeup and bounded live-projection mechanism.
2. Keep the existing 128-frame per-subscriber live buffer and overflow-to-gap/snapshot contract. A slow subscriber has its own queue and does not hold a global publish lock or block another subscriber.
3. Bound the one remaining unbounded wait: `writeSse()` now waits at most 40 seconds for `drain`. The deadline is shorter than the client's default 45-second idle watchdog. On expiry, only that HTTP response is destroyed; the client can reconnect from its last durable sequence and run the existing authoritative snapshot reconciliation.
4. Preserve serialized response writes. Do not add concurrent heartbeat, live, and durable writers; do not adopt WebSocket or an unbounded process-wide client queue.

## Verification added

`tests/phase14i-sse-backpressure.test.mjs` covers:

- a non-draining response is closed after a short injected deadline and all temporary listeners are removed;
- one subscriber that never drains its live queue overflows only its own 128-frame buffer, while a second subscriber drains all 200 events without loss;
- twelve simultaneous authenticated HTTP/SSE clients each receive the same 32 durable events in exact sequence order.

These are deterministic host-side tests. They do not emulate a physical Android radio, a browser tab being background-suspended, a real TCP peer that stops reading for tens of seconds, or an actual provider-backed Agent run with a rendered browser and attached terminal.
