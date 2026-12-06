# Phase 14I-H — Web View session panel renderer restoration

**Date:** 2026-11-13  
**Version:** TermAgent 1.18.0  
**Status:** Implemented; full automated suite passed. Physical Brave/Termux validation remains open.

## Reproduction

After the earlier hotfix restored `recentProofs()`, opening a session advanced further into `renderAll()` and failed with:

```text
Session could not be loaded: renderPlan is not defined
```

This was not an isolated missing `renderPlan()` declaration. A complete audit of the production `web/app/app.js` showed that all five inspector/composer renderers called from normal session initialization had no implementation:

- `renderPlan()`
- `renderActivity()`
- `renderEvidence()`
- `renderQueue()`
- `renderFiles()`

The visual v4 prototype still contained conceptual implementations for the Plan, Activity, Evidence and Queue surfaces, but the production client did not. The missing `renderPlan()` was simply the first unresolved call reached by `renderAll()`. Fixing it alone would have exposed the next missing function.

## Implementation

Added `web/app/session-panels.js`, a dependency-free set of pure projections for production Web View panels. These reuse the prototype's existing panel concepts while consuming TermAgent's real browser state and protocol shapes:

- Plan: maps durable todo items to pending/current/completed rows and preserves stopped/paused state.
- Activity: renders the bounded activity history in chronological order with escaped labels and relative times.
- Evidence: derives unique tool-call count from canonical messages, lifecycle and live maps; projects workspace, active task count, durable sequence cursor and context usage.
- Queue: renders only active `queued`/`executing` prompt entries, allows cancellation of a queued item through the existing delegated `cancel-queue` action, and excludes terminal history.
- Files: renders Git diff file counts, bounded diff preview and recent read/changed paths with HTML escaping.

`web/app/app.js` now contains the five small DOM adapters and delegates the mapping to `session-panels.js`. No new state store was introduced; the canonical `state` object remains authoritative.

Added `/session-panels.js` to the explicit `WEB_ASSETS` allowlist in `src/server/http.ts`. Without this route, the browser's new relative ES-module import would fail with an HTTP 404 even though `app.js` itself loaded.

## Regression coverage

Added `tests/phase14i-webview-session-panels.test.mjs` covering:

- all five production renderer definitions and `renderAll()` wiring;
- todo lifecycle and stopped state;
- escaped, chronological activity rows;
- deduplicated tool counts across canonical/live sources;
- workspace/task/cursor/context evidence;
- active-only prompt queue and cancellation wiring;
- safe diff/read-file projection;
- the app's import and static asset route.

Extended `tests/phase14d-webview.test.mjs` to fetch `/session-panels.js` from a running HTTP server and assert the served `/app.js` contains every required panel renderer.

A TypeScript parser diagnostic pass over `web/app/app.js` found **zero unresolved identifier references** (TS2304/TS2552).

## Verification

- `npm run build`: PASS
- `node --test tests/phase14i-webview-session-panels.test.mjs tests/phase14d-webview.test.mjs`: **15/15 PASS**
- `node --test --test-concurrency=4 tests/*.test.mjs`: **819/819 PASS**, 0 failures, 0 skipped, ~32.8 seconds
- `node scripts/verify-dist.mjs`: PASS
- `node dist/index.js --version`: `1.18.0`
- `npm pack --dry-run`: PASS; 331 package files, 525.3 kB packed, 2.3 MB unpacked

The package's configured serial `npm test` runner stalled after test 267 and hit the 300-second command ceiling without recording an assertion failure. The four-worker full-suite run completed successfully with all 819 tests passing. The serial-runner timeout is recorded separately; it is not reported as a test pass.

## Remaining validation

The actual mobile browser must still be reloaded against the updated archive to verify session selection, panel content and module loading on Brave/Termux behind Cloudflare Tunnel. The HTTP test verifies static asset delivery and server integration, but it is not a physical-device browser test.

Phase 14I remains IN PROGRESS. Phase 14H compaction/headroom/provider-backed validation remains open and is not accepted by this increment.
