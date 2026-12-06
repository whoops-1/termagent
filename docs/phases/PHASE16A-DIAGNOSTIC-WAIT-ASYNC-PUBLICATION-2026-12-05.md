# Phase 16A — Diagnostic wait and asynchronous publication correction

**Date:** 2026-12-05  
**Status:** Host implementation complete; physical Termux repeat-write acceptance pending.

## Problem

A TermAgent write/edit/apply-patch mutation awaited `LspDiagnosticTracker.waitForSettled()`. The tracker used the same 5,000ms `budgetMs` for the caller's wait and the diagnostic run's lifetime. On expiry, `status()` stored `timed_out`; `publish()` rejected all terminal entries. A slow language server could therefore publish valid diagnostics after the deadline only for TermAgent to discard them. The JSONL session confirms that the successful `main.cpp` write returned successfully while its post-write diagnostic wait expired.

## Implementation

- Split the caller wait deadline from the diagnostic lifecycle budget.
- Default caller wait: 1,500ms (`waitBudgetMs`). A caller timeout returns a live `running`/`provisional` snapshot with an explicit pending reason; it does not call `finish()` or persist `timed_out`.
- Default no-publication lifecycle budget: 30,000ms (`lifecycleBudgetMs`). The old `budgetMs` option remains a compatibility alias.
- Accept late publications for current documents after `timed_out`, `clean` or `failed`, resetting the diagnostic run's start time and publication count. `cancelled` remains terminal.
- Add `LspDocumentCoordinator.collectDiagnosticUpdates()`. It advances the existing tracker, emits newly settled snapshots once and uses only a bounded 64-key semantic-fingerprint delivery cursor. It does not own diagnostic payloads or create a parallel state machine.
- Inject late settled snapshots into the next safe Agent provider request as a bounded system notification.
- Make the coordinator's public `diagnostics()` projection advance tracker status rather than return a stale raw copy.

## Upstream adaptation

OpenClaude's pinned `passiveFeedback.ts` and `LSPDiagnosticRegistry.ts` were inspected at `7f971ac024fc22a2b640df7710d7bd548f16d03e`. OpenClaude registers `publishDiagnostics` notifications asynchronously and delivers pending diagnostics on the next query; it coalesces a burst (250ms debounce, 2,000ms maximum delay), caps/deduplicates the attachment and treats empty publications as clears. TermAgent adapts asynchronous next-request delivery while reusing its one existing `LspDiagnosticTracker` instead of introducing a second registry/state owner.

OpenCode's current `packages/opencode/src/lsp/lsp.ts` separates `touchFile()` from a read-only `diagnostics()` projection, but `touchFile()` still awaits a selected document/full diagnostic wait. OpenCode issue #41218 records the practical problem with hardcoded 5s/10s waits for slow servers. TermAgent uses a bounded initial wait plus asynchronous publication delivery to avoid turning a slow server into a false clean result.

Detailed source adaptation: `docs/research/PHASE16A-OPENCODE-OPENCLAUDE-ASYNC-DIAGNOSTICS-2026-12-05.md`.

## Verification

`npm run build`: PASS.

Focused regression command:

```bash
node --test --test-concurrency=1 \
  tests/context/phase13n-e-lsp-diagnostics.test.mjs \
  tests/lsp/phase16a2-lsp-documents.test.mjs \
  tests/agent/phase16a2-lsp-agent-sync.test.mjs \
  tests/agent/phase16a3-lsp-agent-tools.test.mjs
```

**24/24 PASS**, zero failures, skips or cancellations. Tests cover existing diagnostic lifecycle behavior, non-terminal caller wait expiry, late publication after a lifecycle timeout, permanent cancellation, delayed server publication and one-time Agent delivery before the next provider request.

The full repository suite was not run. Clean extraction rebuilt successfully, passed `node scripts/verify-dist.mjs`, repeated **118/118** focused tests and matched all **388/388** packaged `dist/` files byte-for-byte. The final ZIP has **1,310 entries**, excludes generated top-level `release/`, `.git/`, `node_modules/`, `.termagent/` and root `RESUME.md`, retains `src/release/targets.mjs`, and passed ZIP integrity/SHA-256 verification. `npm pack --dry-run` reports 405 package files (813,274 packed / 3,592,581 unpacked bytes). The user previously reported five functional Termux/clangd checks as passing; this exact wait/late-publication correction still requires repeat-write testing on the physical Termux device. Process cleanup and memory acceptance also remain open.

Archive: `TermAgent-1.18.0-Phase16A-Diagnostic-Async-Publication-2026-12-05.zip`  
SHA-256: `742aea936956f87fb637b8d4d7a7ca6c5d9112b793847bdc398f59615a2a396d`.
