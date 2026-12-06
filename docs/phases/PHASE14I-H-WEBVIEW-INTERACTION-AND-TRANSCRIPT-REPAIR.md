# Phase 14I-H — Web View transcript, interactions and session handoff repair

Date: 2026-11-14  
Status: Implemented in source; automated verification recorded below. Physical Brave/Termux verification remains open.

## User-observed failures

The supplied Android screenshots showed four regressions in the public Web View:

1. A new foreground prompt was inserted before the prior transcript turn. During the run, prior assistant/tool content appeared to be replaced or displaced by the new live activity, then returned after completion.
2. Permission decision buttons did not resolve the underlying request.
3. Switching sessions retained the previous transcript until the next snapshot arrived and could throw `Cannot set properties of null (setting 'hidden')`.
4. Tool cards did not expand, and file-edit diffs were not visible inline in the chat.

## Context trace before edits

Inspected the current Phase 14I-H panel-renderer source ZIP, `web/app/app.js`, `tool-transcript.js`, `interaction-state.js`, `session-panels.js`, the Web View shell and stylesheet, the HTTP static-asset allowlist, `TermAgentClient` command methods, `createApi`/HTTP command routing, `SessionStore` interaction state, tool lifecycle persistence, write/edit/apply-patch metadata, and the existing Phase 14I Web View/SSE/permission tests.

Upstream implementation references reviewed:

- OpenCode `packages/session-ui/src/tools/tool-renderer.tsx` — ordered content/tool timeline projection.
- OpenCode `packages/session-ui/src/components/basic-tool.tsx` — controlled disclosure state and trigger semantics.
- OpenCode `packages/session-ui/src/timeline-next/tools/file-group.tsx` and `patch.tsx` — group file edits from tool metadata and disclose each file's diff.
- OpenCode `packages/app/src/session/timeline/interaction.ts` — session-scoped timeline loading and stale async result handling.

Adapted the patterns to TermAgent's existing DOM/SSE/SessionStore architecture; no SolidJS/React or new runtime dependencies were introduced.

## Changes

### Transcript ordering

Added `planLiveTranscriptPlacement()` to the existing transient transcript projection. If the newly submitted prompt has not yet appeared in the durable snapshot, the renderer now preserves the complete canonical transcript first, appends the pending user prompt, then appends the ordered live text/reasoning/tool stream. Once the prompt is durable, the existing latest-user anchor is used. This prevents a pending prompt from being inserted before the previous user turn and prevents the active stream from displacing prior completed content.

### Permission and question actions

Added delegated click and submit handling on the transcript feed:

- `Allow once`, `Always allow`, and `Deny` call the existing authenticated `TermAgentClient.resolvePermission()` command.
- Question answers and rejection call the existing `answerQuestion()` / `rejectQuestion()` commands.
- Cards are optimistically removed while a request is resolving, duplicate submissions are blocked, and a failed request restores the server snapshot instead of silently discarding the interaction.
- Durable interaction events and snapshot sequence reconciliation remain authoritative.

### Session switching and null DOM access

- Switching sessions now aborts the previous event stream, invalidates in-flight refresh epochs, clears the previous transcript and session-scoped projections, and immediately renders a loading state.
- A response for an old session cannot start a stale SSE stream after a newer session has become active.
- Session snapshot and status requests start concurrently; the initial event-history read runs alongside the other panel requests.
- The empty-transcript renderer no longer dereferences a `#feedEmpty` node that may have been replaced by a prior render.
- Optional panel DOM updates are guarded, preventing null-node `hidden`/`textContent` exceptions.

### Tool cards and file diffs

- Added feed-level delegated handling for `[data-tool-toggle]` and output-copy actions. Expanded tool IDs remain stable across re-renders and lifecycle updates.
- Added `web/app/tool-diffs.js`, a bounded, escaped renderer for tool-provided diff metadata. It supports `write_file`, `edit_file`, and `apply_patch` metadata, including multiple patch files, and renders each changed file in a native collapsible `<details>` section with additions/deletions and colored diff lines.
- Live tool lifecycle records now retain their metadata so the same diff preview is available before and after the durable snapshot catches up.
- Registered `/tool-diffs.js` in the explicit HTTP static-asset allowlist.

## Verification

Focused Web View/SSE/permission/panel suite: **31/31 PASS**. The complete 14I test family: **82/82 PASS**. The 14H family: **40/40 PASS**. All 97 repository test files were then verified in five bounded batches: 334 + 97 + 40 + 82 + 273 = **826/826 PASS**, with zero skips. A single all-files invocation exceeded the 300-second tool ceiling before reaching the final files, so complete coverage is reported from the successful batches rather than claiming that invocation completed. A transient `ENOTEMPTY` cleanup race in the Phase 13N-J process fixture was hardened with bounded `fs.rm` retries; the file then passed 11/11.

Release checks: `npm run build` PASS; browser module `node --check` PASS; `node scripts/verify-dist.mjs` PASS; `node dist/index.js --version` => `1.18.0`; `npm pack --dry-run` PASS (332 package files, 528.3 kB packed, 2.3 MB unpacked).

Required checks for this increment:

- TypeScript build.
- Browser module syntax checks.
- Real HTTP static asset fetch for `/tool-diffs.js`.
- API integration tests for once/always/deny permission decisions and question answers.
- Transcript placement tests for pending and durable prompts.
- File-diff rendering tests for multi-file patch metadata and new-file content.
- Complete repository test suite with four-worker execution.
- Distribution verification, CLI version, package dry-run and ZIP integrity.

Physical Android/Brave validation is still required; automated tests cannot fully simulate mobile browser layout, pointer behavior, Cloudflare Access, or an actual concurrent model run. No Playwright/Puppeteer/jsdom browser runtime is installed in this project environment, so interaction coverage uses pure projection tests, HTTP/API integration and delegated-handler wiring assertions.

## Scope status

Phase 14I remains IN PROGRESS. Phase 14H compaction/headroom calibration remains open as a monitored risk. No Phase 14J or Phase 18 work is started by this increment.


## Follow-up: tool disclosure, live activity synchronization and browser render cost — 2026-11-14

A subsequent mobile check showed that the previous delegated tool-card control still appeared inert, the run-bar and bottom live capsule could disagree, and streaming remained expensive on phone hardware. Inspected the current `app.js` before editing and compared with OpenCode's stable-ID `toolOpen` / `onToolOpenChange` wiring in `packages/session-ui/src/tools/tool-renderer.tsx` (commit `cbe71595e1f370ff91b3081872b96bbe56519c41`).

The tool card issue was caused by two identical `feed.addEventListener('click', ...)` registrations. Each handler toggled the same stable call ID, so a single tap opened then immediately closed the card. Removed the duplicate and retained one delegated handler. The similarly duplicated `submit` registration for question cards was also removed. The remaining disclosure path updates the card class, `aria-expanded` and controlled body region in one operation; the helper copies the expanded-ID set rather than mutating the existing set.

The activity mismatch occurred because durable permission/question events updated `state.runLabel` through the run bar, while the existing bottom capsule markup was not refreshed. Both surfaces now derive from the same run label and a common sync routine. The capsule updates its text and activity loader only when the label changes, avoiding SVG/DOM churn during the one-second heartbeat. Permission-resolved and question-resolved events therefore move both surfaces to `Thinking` in the same event turn.

For streaming cost, the previous handler called `renderFeed()` for each foreground token and live EventBus delta, rebuilding all session history and Markdown. A new `web/app/live-render-scheduler.js` coalesces bursts and updates only the `#liveTranscript` subtree, preserving the existing history DOM and scroll position. It caps expensive Markdown/DOM projection to roughly 40fps with a 24ms minimum interval while events continue accumulating between frames. `flush`, `cancel`, and `dispose` are available for lifecycle control. The module is registered as `/live-render-scheduler.js` in `WEB_ASSETS`; the HTTP test fetches that exact asset.

Regression coverage verifies: one delegated click listener; one question submit listener; stable per-ID disclosure toggling; activity header/capsule shared state; frame burst coalescing; throttled render scheduling; and live-only transcript updates rather than full history rerender. The HTTP static-asset test initially failed because the compiled `dist/server/http.js` had not yet been rebuilt after the new asset map entry; after `npm run build`, the static route returned 200 and the focused Web View/SSE suite passed **39/39**. Complete repository coverage is verified in bounded batches in the release report.


### Follow-up verification — 2026-11-14

Final targeted suite after the scheduler throttle and activity-capsule update: **40/40 PASS** (six Web View/SSE/permission/transcript test files). All 98 repository test files were covered in bounded batches: 162 + 213 + 137 + 209 + 111 = **832/832 PASS**, zero skips. The integration-heavy file range was split into four two-worker groups after a combined 20-file, four-worker command exceeded the environment timeout. The last 18-file batch passed 111/111 on a two-worker rerun; an earlier four-worker attempt had one timing-sensitive terminal viewport assertion, and the isolated UI file also passed 19/19.

Final release checks: `npm run build` PASS; `node scripts/verify-dist.mjs` PASS; `node dist/index.js --version` => `1.18.0`; every `web/app/*.js` file passed `node --check`; `npm pack --dry-run` PASS (333 package files; 529.4 kB packed; 2.3 MB unpacked). Physical Brave/Termux latency and interaction measurements remain outstanding.
