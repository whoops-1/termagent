# Phase 14I-K — Upstream live-session and interaction adaptation

Date: 2026-11-14

## Scope

The remaining Phase 14I acceptance gap was not another event transport. It was proof that a live Agent turn, durable tool lifecycle, permission wait, interactive question, and final response all converge across two attached clients when one disconnects mid-turn.

This increment retains TermAgent's current HTTP/SSE API and daemon-owned runtime. It adds no second session manager, remote interaction queue, WebSocket transport, event store, or permission gate.

## OpenCode source review

Inspected the current `dev` revision of `anomalyco/opencode`:

- [`packages/client/src/solid/connection.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/client/src/solid/connection.ts), Git blob `01e6b75b28c1c84d705c74b5f5f31063cc03d6c0`: each request has its own abort controller; bytes including keepalives reset an idle watchdog; stalled streams are aborted and returned through the existing reconnect loop; foreground/network lifecycle can force resynchronization. TermAgent already adapted the liveness portion in Phase 14I-I and the snapshot-reconciliation contract in Phase 14I-I's follow-up. This increment uses the same expectation that a peer reconnects as a new transport attempt, not as a new session owner.
- [`packages/client/test/solid-connection.test.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/client/test/solid-connection.test.ts), Git blob `60219ed73ea3339cb461dad379fc35c577d4443e`: the focused tests cover idle replacement, keepalive survival, forced resync, stream close/error, and avoiding volatile event-ID replay. The TermAgent E2E applies the important recovery expectation at the session level: replay every durable event after the peer's last delivered sequence.
- [`packages/core/src/bus.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/bus.ts), Git blob `42247d2768cebab03cf9408c7acb3d19a9a4081d`: OpenCode separates its volatile live PubSub from the ordered durable aggregate log. Its durable tail subscribes to a wake channel before reading the captured sequence watermark, replays the log, emits a sync marker, and then tails by rereading sequence state after wakeups. TermAgent already has the equivalent ownership split: SessionStore JSONL and monotonic sequence are truth; SessionEventBus is a bounded wake/live path; the HTTP route replays the log and polls as a cross-process fallback. Do not replace TermAgent's bounded per-client event buffer with OpenCode's unbounded live PubSub.

## OpenClaude source review

Inspected the supplied `@gitlawb/openclaude` 0.31.0 source archive (`openclaude-main.zip`), especially:

- `src/hooks/useRemoteSession.ts`: remote SDK message projection, task/tool progress tracking, permission callback handling, duplicate user-echo suppression, and clearing transient in-progress indicators when the connection is lost.
- `src/remote/RemoteSessionManager.ts`: session-scoped remote message callbacks and permission control requests/responses over its WebSocket manager.

The useful design point is that remote interaction is still associated with the active session and that transient tool/task indicators must not be trusted across a disconnect. TermAgent does **not** copy OpenClaude's WebSocket manager or client-side permission queue. Its existing authenticated command API resolves the daemon-owned `PermissionGate` and persisted question request.

## TermAgent adaptation

The integration test exercises the actual TermAgent composition rather than a parallel fake runtime:

1. Create a real `createRuntime()` workspace, `SessionStore`, `SessionEventBus`, `PermissionGate`, `ToolRegistry`, `Agent`, HTTP server and authenticated `TermAgentClient` instances.
2. Attach one browser-labelled client and one terminal-labelled client to the same session's durable event stream before starting the turn.
3. Use a deterministic in-process provider stream to drive three Agent request rounds: a permission-gated write tool, the existing `question` tool, and a final assistant message. This keeps the orchestration deterministic while exercising the actual Agent/tool/interaction path. It is not a live external model-provider test.
4. Resolve the permission from the browser client. Assert the original tool wait is released once, the write tool executes once, and both attached peers observe the durable resolution.
5. Disconnect the terminal event stream after its permission-asked cursor. Reconnect it after the permission resolution and replay the events already committed during the gap, including tool lifecycle and question-asked records.
6. Answer the question from the terminal client. The browser receives the durable question resolution while the same Agent turn remains active.
7. Wait for the actual Agent final response, compare both `/snapshot` results, and assert both clients consumed every durable sequence exactly once through the same final sequence.

The test reuses `SessionStore.getInteractionState()`, `pendingInteractions()`, `TermAgentClient.streamEvents()`, `streamPrompt()`, `resolvePermission()`, `answerQuestion()`, and `getSnapshot()`. No production runtime implementation change was needed; the missing requirement was an integration acceptance test joining the already-existing boundaries.

## Verification boundaries

The test proves authenticated HTTP/SSE peer behavior, the real Agent execution loop with a deterministic mock provider stream, prompt-stream tool frames, server-owned permission/question resolution, terminal disconnect/reconnect replay, ordered tool lifecycle, and final snapshot convergence.

It does not prove:

- a real external provider's streaming protocol or latency;
- a rendered browser DOM or physical terminal UI consuming this exact scenario;
- daemon process restart while the provider is still generating;
- physical Android/Termux/Brave background-network handoff.

Those remain explicit Phase 14I acceptance work and must not be inferred from this host-side test.
