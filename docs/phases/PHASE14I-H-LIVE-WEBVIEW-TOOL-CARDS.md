# Phase 14I-H — Live Web View tool-card projection

**Status:** Implemented in source; deterministic regression suite passes. Phase 14I remains IN PROGRESS. This increment is named 14I-H and is separate from the broader Phase 14H compaction/headroom calibration work, which remains open and is not accepted by this change.

## Problem and diagnosis

The browser had two live paths: the authenticated foreground `POST /prompt` stream and the durable session SSE stream. To avoid duplicate text/tool activity, `handleLiveEvent()` deliberately ignored the parallel EventBus copy while the foreground prompt stream was active. The foreground `tool_start` and `tool_end` handlers only updated the activity inspector and run bar; they did not add a tool-call projection to the transcript. The transcript renderer created cards only from `state.messages[*].tool_calls`. Consequently, when the message snapshot had not yet caught up, an active tool could be executing and producing activity while its transcript card was absent until a later refresh or reconnect.

The durable source already existed: `Agent` appends the assistant message/tool-call group and `ToolCallLifecycle` appends versioned `tool.call` state records (`pending`, `running`, `completed`, `error`, `interrupted`). `legacyEventKind()` maps those records to durable `session.tool.called` envelopes. There was no need to create another runtime event, session store, task manager, or SSE transport.

## Upstream study and adaptation

- OpenCode's `packages/core/src/session/message-updater.ts` projects durable `session.tool.input.started`, `session.tool.input.ended`, and `session.tool.called` records into a normalized assistant tool part; terminal success/failure becomes a corresponding completed/error tool state. Its [tool-progress test](https://github.com/anomalyco/opencode/blob/77b26fdebd1a3c2b38bd15c94e40721284651306/packages/core/test/session-tool-progress.test.ts) verifies that ephemeral progress remains live-only while terminal settlement is durable. Sources reviewed at commit [`77b26fde`](https://github.com/anomalyco/opencode/tree/77b26fdebd1a3c2b38bd15c94e40721284651306): [message-updater.ts](https://github.com/anomalyco/opencode/blob/77b26fdebd1a3c2b38bd15c94e40721284651306/packages/core/src/session/message-updater.ts). TermAgent already persists lifecycle records and message/tool results; this increment adapts the projection approach at the Web View boundary rather than replacing the existing store/protocol.
- The supplied OpenClaude `src/cli/transports/SSETransport.ts` retains a sequence high-water mark, sends `from_sequence_num` plus `Last-Event-ID` on reconnect, and tracks a bounded set of seen sequence values. The [GitHub implementation](https://github.com/Twigpine/openclaude/blob/0c6b6f9ed4863a3bb8cea8c0233527da89d1937a/src/cli/transports/SSETransport.ts) was checked against the uploaded source. TermAgent already has durable sequence replay, event IDs, cursor reconciliation and snapshot recovery, so those mechanisms remain unchanged; the tests exercise reconnection through the existing `TermAgentClient.streamEvents()` contract.

## Implementation

- Added `web/app/tool-transcript.js` as a pure, dependency-free browser projection helper. It merges foreground prompt frames, live activity events and durable tool lifecycle envelopes by stable `callId`.
- `app.js` now maintains a bounded transient `liveToolCalls` map. It is presentation-only; `SessionStore` JSONL and the canonical snapshot remain authoritative.
- Foreground `tool_start` creates an in-progress card immediately. `tool_end` updates the same card with bounded captured output and lifecycle outcome.
- Live runtime activity for runs initiated from another attached client can create the same projection using `callId`; the durable lifecycle event then fills its arguments and state.
- Durable `session.tool.called` replay/live events update the same record and immediately rerender the feed. Pending/running events cannot regress a terminal record.
- Once a snapshot contains the canonical assistant `tool_calls` entry, the transient card is filtered out and the persisted card takes over. This prevents duplicate cards during refresh/reconnect convergence.
- Tool-card visual status now gives explicit `error`/`interrupted` lifecycle precedence over the presence of output, fixing an adjacent bug where a failed tool with an `ERROR:` result could be shown as successful.
- Tool output and argument previews are bounded; the transient map has a fixed 128-call maximum. Existing authenticated static asset serving now exposes `/tool-transcript.js`.

## Regression coverage

Added `tests/phase14i-webview-live-tool-cards.test.mjs` covering:

1. Foreground start renders one running card and end updates the same call ID.
2. Error output retains error status and does not replace the original arguments.
3. Pending/running/completed records converge to one card; the snapshot replaces the transient projection without duplication.
4. A late running event cannot regress terminal state, the transient projection is capped at 128 entries, and capacity pressure does not evict the terminal record currently being merged.
5. Authenticated SSE replay across disconnect/reconnect receives the terminal lifecycle record and converges with the canonical snapshot.

`tests/phase14d-webview.test.mjs` also verifies the new module is served through the existing authenticated Web View shell's public static assets.

## Verification

- `npm run build`: PASS.
- `node --check web/app/app.js`: PASS.
- `node --check web/app/tool-transcript.js`: PASS.
- Focused Web View + live tool-card + existing live-activity/event-stream regression batch: 21/21 PASS.
- Full repository suite: `node --test --test-concurrency=4 tests/*.test.mjs` — **796/796 PASS** (32.4 seconds).
- One initial full-suite attempt exposed a pre-existing asynchronous cleanup race in the Phase 13E managed-shell test fixture (`ENOTEMPTY` while removing its task directory). The fixture now retries transient directory cleanup; its 13 tests pass independently and the subsequent full suite passed cleanly.
- `npm run build`: PASS; `node scripts/verify-dist.mjs`: PASS; `node dist/index.js --version`: `1.18.0`.
- `npm pack --dry-run`: PASS; 328 files, 517.0 kB package size, 2.2 MB unpacked.


## Reliability correction — user-supplied Android reproduction (2026-11-13)

The follow-up screenshots and `mwevqqw1-98890083.jsonl` exposed four related gaps in the live interaction path and one session-listing leak. The session trace showed that the parent was using `ask` mode, but `PermissionGate.deriveChildPolicy()` treated the child `allowedTools` set as an auto-execution allowlist and removed write tools from the child catalog. The detached worker also had no usable interactive stdin, so a child-originated permission request could not be answered from the parent Web View. The same trace showed completion notifications persisted as ordinary user-role model messages and then projected directly into the transcript.

The correction adapts OpenCode's durable message projection and OpenClaude's parent-owned task/SSE interaction principles to TermAgent's existing `PermissionGate`, `TaskManager`, `SessionStore`, EventBus and HTTP event stream:

- **Live tool lifecycle path:** the runtime publishes a `runtime.activity.changed` tool-start event containing the stable `callId`, tool name and bounded input. The originating browser uses its ordered foreground prompt POST stream as the only live transcript source while that stream is active, suppressing the parallel EventBus copy to avoid transport-order races. Other attached clients consume the EventBus stream. Both update the same `callId` projection, preserving idempotency; durable lifecycle events and snapshots reconcile the result.
- **Subagent write permissions:** in `ask` mode, `deriveChildPolicy()` retains promptable write tools in the child's tool catalog unless a static/explicit deny applies. This is not implicit approval: each concrete action/resource still passes through `PermissionGate.check()`. The coder specialist still excludes shell and recursive agent tools. Detached worker requests are durably mirrored to the parent session's permission interaction with `originSessionId`, `taskId` and `specialistRole`, and the worker waits for that parent-owned resolution instead of trying to prompt on ignored worker stdin. Explicit deny rules and `deny` mode continue to block writes.
- **Session menu hygiene:** child sessions are created with `kind: 'subagent'` metadata. `listSessions()` filters these from the top-level session menu while keeping them addressable to task management. For older child sessions without the marker, the existing task graph's `childSessionId` relation provides a compatibility filter; normal user branches/forks are not filtered globally.
- **Notification privacy in the transcript:** `SessionStore.load()` remains the complete model history, including task notifications required by the parent Agent. A new transcript-facing `visibleMessages()` projection omits messages tied to a `taskNotification.taskId` (and safely recognizes legacy `<task-notification>` payloads). The session history, message list, snapshot and status count use the visible projection. This removes internal task notification XML from user-facing chat without discarding model context or durable records.
- **Permission interaction latency and reconciliation:** durable session SSE polling is now configured at 200 ms for changes made by detached processes that cannot publish to the daemon's in-memory EventBus. Worker-side fallback resolution checks at 100 ms. The browser directly projects durable permission/question asked/resolved events into pending interaction state rather than waiting for the multi-endpoint snapshot refresh. Permission actions optimistically remove the answered card and install a sequence-aware tombstone so an older snapshot cannot resurrect it; failure restores the card. A durable resolved event from another attached client removes the same card immediately.

### Additional regression coverage

Added `tests/phase14i-subagent-permission-broker.test.mjs` and `tests/phase14i-webview-interaction-state.test.mjs`, and extended `tests/phase14i-webview-live-tool-cards.test.mjs`. Coverage includes child coder write-tool admission in `ask` mode with explicit-deny and specialist restrictions; detached child write permission mirrored to and approved from the parent session; top-level session-list filtering for current and legacy subagents; model-history retention with transcript API redaction; direct permission asked/resolved projection against stale snapshots; tool EventBus updates during a foreground prompt; and a real local HTTP/SSE detached-process test for permission event delivery.

### Follow-up verification

- `npm run build`: PASS.
- `node --check web/app/app.js`, `tool-transcript.js`, and `interaction-state.js`: PASS.
- Focused permission/Web View/live-tool suite: **13/13 PASS**, repeated three consecutive times (**39/39 executions PASS**).
- Full repository suite: `node --test --test-concurrency=4 tests/*.test.mjs` — **804/804 PASS**.
- `node scripts/verify-dist.mjs`: PASS; `node dist/index.js --version`: `1.18.0`.
- `npm pack --dry-run`: PASS; 329 package files, 520.0 kB packed, 2.3 MB unpacked.

The detached-process permission delivery test uses the existing durable SSE poll and observed the event within the 900 ms test ceiling; the configured poll interval is 200 ms. This is a measured regression bound on the local test server, not a hard real-device network SLA. No provider-backed generation was run. Physical Android/Brave testing is still required to confirm the browser rendering and mobile network behavior on-device.

## Ordered live transcript, activity loaders and mobile header — 2026-11-13

The next Android screenshots showed that active cards could still render above their corresponding assistant text even though they converged to the right order after the run. The cause was the renderer, not the tool-call map: it rendered every canonical message first, then appended the transient stream sequence. A tool call already present in a partially refreshed assistant snapshot could therefore be drawn before the more recent foreground stream text.

The renderer now splits the canonical history at the latest user prompt. While a run has an ordered live sequence, the sequence is inserted immediately after that prompt and before incomplete current-turn assistant snapshots. Current-turn text/reasoning snapshots are suppressed while that sequence is authoritative; unmatched canonical tool calls remain as a fallback after it. Once the run settles, canonical history leads again and any not-yet-projected live suffix remains as a temporary recovery fallback. The live sequence remains bounded to 256 blocks, individual text blocks to 32,000 characters, and tool records to 128.

The existing OpenCode session UI was reviewed at commit [`f6e0c2d`](https://github.com/anomalyco/opencode/tree/f6e0c2d0833ffe772035f221fed923e1cd5fb408), especially [tool-renderer.tsx](https://github.com/anomalyco/opencode/blob/f6e0c2d0833ffe772035f221fed923e1cd5fb408/packages/session-ui/src/tools/tool-renderer.tsx), [current-tool-state.ts](https://github.com/anomalyco/opencode/blob/f6e0c2d0833ffe772035f221fed923e1cd5fb408/packages/session-ui/src/message/current-tool-state.ts), and the [file-change timeline stories](https://github.com/anomalyco/opencode/blob/f6e0c2d0833ffe772035f221fed923e1cd5fb408/packages/session-ui/src/timeline/file-changes.stories.tsx). OpenCode renders tool calls as parts of an ordered session content timeline; that is the relevant design principle adapted here, rather than maintaining a separate appended tool activity region.

For compact activity affordances, Uiverse's [open-source loader collection](https://uiverse.io/loaders) and its [dark loader gallery](https://uiverse.io/loaders?theme=dark) were reviewed. Selected visual motifs from the supplied examples (AlexRuix's ripple grid, Boryana Krasteva's honeycomb, Shoh2008's matrix columns, and AlexRuix's compact box movement) were adapted into a small monochrome `currentColor` vocabulary, alongside purpose-specific terminal, permission, question and verification indicators. The larger Nawsome Banter loader was not installed because its 72px footprint is unsuitable for 18px activity slots. Loaders honour `prefers-reduced-motion`; all animation is local CSS with no package or network dependency. Uiverse states that its UI elements are distributed under the MIT License; attribution and notice are retained in `docs/licenses/Uiverse-MIT.txt`.

The tool-call glyph uses the `square-terminal` path from [Lucide](https://github.com/lucide-icons/lucide/blob/main/icons/square-terminal.svg), embedded into the existing SVG sprite rather than adding an icon package. The icon's ISC notice is retained in `docs/licenses/Lucide-ISC.txt`. The workspace and provider/model header labels now occupy two minmax-constrained columns, use text ellipsis and preserve full values as title attributes. The pre-existing v4 prototype stylesheet prefix is preserved byte-for-byte; all new styles remain appended overrides.

Added `splitTranscriptAtLatestUser()` and focused coverage for stream order, repeated tool-start deduplication, anchoring after the latest user prompt, partial snapshot reconciliation, bounded sequence growth, loader classification, SVG icon wiring, header truncation and reduced-motion support.

### Latest verification for ordered transcript and UI polish

- Focused ordered-transcript + live-tool/SSE + Web View batch: **22/22 PASS**, repeated three times (**66/66 executions PASS**).
- Expanded Phase 14I/Web View integration batch: **77/77 PASS** (`phase14i-*.test.mjs`, `phase14d-webview.test.mjs`, `phase14f6-live-activity.test.mjs`).
- `npm run build`, browser JavaScript syntax checks, `node scripts/verify-dist.mjs`, `node dist/index.js --version` (`1.18.0`) and `npm pack --dry-run` all PASS (330 package files; 522.3 kB packed, 2.3 MB unpacked).
- The aggregate `node --test --test-concurrency=4 tests/*.test.mjs` invocation did not terminate within the 300-second command ceiling in this execution; a serial/force-exit attempt also stalled before reaching the later file set. No assertion failure was reported in the captured output. This is recorded as incomplete full-suite verification, not a pass. The 77-test affected integration batch and the separate focused UI batch completed normally.
- The physical Android/Brave screenshot pass remains open.
- Browser layout was verified by source-level and integration checks; physical Brave/Termux screenshot validation remains open.

## Limits / still open

- No physical Android/Termux browser test was possible in this execution environment.
- No real provider call was made; lifecycle and streaming tests are deterministic and provider-independent.
- This closes the observed foreground/attached-client transcript projection gap, not all terminal/browser event convergence. Active-turn daemon attach timing, restart during an active provider stream, multi-client permission/question races and mobile network interruption remain separate Phase 14I validation areas.
- Phase 14H compaction/headroom/provider-backed validation remains IN PROGRESS and is not altered or accepted here.



## Session-load hotfix — `recentProofs` helper restored (2026-11-13)

The public Web View loaded its HTML successfully through Cloudflare, but selecting a session failed during `renderFeed()` with `ReferenceError: recentProofs is not defined`. This was introduced during the ordered-transcript renderer replacement: the call and proof markup were retained, but the existing helper declaration below the former renderer had been omitted. The preceding Phase 14I-H archive still contained the intended helper, which filters the last three `session.verification.completed` durable events and derives a bounded label plus success/failure state.

Restored that implementation unchanged in behavior and added a regression in `tests/phase14i-live-transcript-order.test.mjs` that asserts the renderer call is backed by a declared helper using the durable verification event kind and classifies failed/error outcomes. This preserves the existing verification-proof UI without creating a new proof subsystem or changing the event protocol. Focused regression batch: **18/18 PASS** after adding an HTTP static-asset assertion that verifies `/app.js` serves the helper. Full repository suite: **812/812 PASS** (33.7 seconds). One intermediate full-suite rerun exposed two unrelated timing flakes (`ENOTEMPTY` in a Phase 13N shell-test fixture and `EPIPE` in a plugin-hook child process); both affected files passed independently (**23/23**) and the subsequent complete rerun passed **812/812** with no failures. `npm run build`, `node scripts/verify-dist.mjs`, `node dist/index.js --version` (`1.18.0`), browser module syntax checks and `npm pack --dry-run` passed (330 package files; 522.5 kB packed; 2.3 MB unpacked). Physical Brave/Termux revalidation remains open.
