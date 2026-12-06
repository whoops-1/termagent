# Phase 16A — OpenCode/OpenClaude asynchronous LSP diagnostics research

**Date:** 2026-12-05  
**OpenClaude revision:** `7f971ac024fc22a2b640df7710d7bd548f16d03e`  
**OpenCode source:** `anomalyco/opencode`, `dev`, `packages/opencode/src/lsp/lsp.ts`

## TermAgent failure evidence

The uploaded Termux session JSONL shows that the initial `main.cpp` write attempt failed before mutation because the file had not yet been read. The subsequent successful write call took 7.873 seconds and returned `wrote 926 bytes`; the mutation succeeded, but the appended LSP report was `timed_out` with `diagnostic budget 5000ms expired`. The remaining LSP operations (definition, references, document symbols) completed successfully. The five functional Termux tests reported by the user all passed before this correction.

The source-level failure was a coupled deadline: `LspDiagnosticTracker.waitForSettled()` called `status()` until the same `budgetMs` expired. `status()` then permanently stored `timed_out`, and `publish()` rejected every terminal snapshot. A `publishDiagnostics` notification arriving after that deadline could therefore be discarded. Separately, the Agent awaited `afterMutation()` before returning a write tool result.

## OpenClaude implementation inspected

Pinned files:

- [`passiveFeedback.ts`](https://github.com/Twigpine/openclaude/blob/7f971ac024fc22a2b640df7710d7bd548f16d03e/src/services/lsp/passiveFeedback.ts)
- [`LSPDiagnosticRegistry.ts`](https://github.com/Twigpine/openclaude/blob/7f971ac024fc22a2b640df7710d7bd548f16d03e/src/services/lsp/LSPDiagnosticRegistry.ts)

`passiveFeedback.ts` registers `textDocument/publishDiagnostics` handlers on LSP server instances. It validates notification payloads, normalizes them into diagnostic-file records and calls `registerPendingLSPDiagnostic()` for asynchronous delivery. Empty diagnostic publications are registered too; in LSP they clear the previous diagnostics for a file, and the registry clears the pending/delivered entry without emitting an empty attachment.

`LSPDiagnosticRegistry.ts` is a delivery registry, not another LSP client or process manager. It holds bounded pending notifications by server/file, tracks first and latest timestamps for coalescing, deduplicates delivered diagnostics, prioritizes recently active files and caps attachment volume. The inspected revision uses a 250ms stable-publication debounce and a 2,000ms maximum delay. Pending diagnostic attachments are read at the next model query. This is the upstream pattern adapted here: accept asynchronous server publications independently from the mutation's bounded wait, then deliver them at a later request boundary.

TermAgent deliberately does not copy OpenClaude's second diagnostic registry. `LspDiagnosticTracker` remains the sole owner of diagnostic truth. The new `reportedDiagnosticFingerprints` map in `LspDocumentCoordinator` is only a bounded 64-key delivery cursor that suppresses duplicate delivery; it stores no diagnostic payload or lifecycle state.

## OpenCode implementation inspected

- [`packages/opencode/src/lsp/lsp.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/lsp/lsp.ts)
- [Issue #41218 — slow language servers and hardcoded diagnostic waits](https://github.com/anomalyco/opencode/issues/41218)

The current `lsp.ts` service exposes `touchFile(input, diagnostics?: "document" | "full")` and a separate read-only `diagnostics()` projection. `touchFile()` notifies clients that the file changed and, when a diagnostics mode is requested, awaits each client's `waitForDiagnostics()`; `diagnostics()` separately reads the diagnostics already held by clients. This confirms the useful split between file synchronization and diagnostic inspection, but the touch operation remains wait-oriented.

OpenCode issue #41218, opened 2026-08-08, documents the failure mode of hardcoded 5-second document and 10-second full-diagnostics waits: a slow language server may not finish before the caller gives up, making incomplete results indistinguishable from an empty/clean result. TermAgent avoids treating a caller wait deadline as a terminal diagnostic result.

## TermAgent adaptation

1. `waitForSettled()` has a caller wait window (default 1,500ms). When it expires, it returns a cloned `running`/`provisional` snapshot with a pending reason and leaves the tracker entry live.
2. The independent no-publication lifecycle budget defaults to 30,000ms. `lifecycleBudgetMs` is the explicit option; `budgetMs` remains a backward-compatible alias for existing callers/tests.
3. `publish()` accepts a late publication for the still-current document after `timed_out`, `clean` or `failed`, reopens the tracker state and restarts the lifecycle clock. `cancelled` remains terminal so a closed document cannot be resurrected.
4. `LspDocumentCoordinator.collectDiagnosticUpdates()` advances the existing tracker and returns newly settled `clean`/`failed`/`timed_out` snapshots once. Its bounded fingerprint cursor is not a second diagnostics store.
5. `Agent.run()` drains those updates at safe provider-request boundaries and appends a bounded system notification. The original write remains successful and its result makes pending diagnostics explicit; late diagnostics are made available before a later model response.
6. The existing workspace containment, server-generation, document-version, diagnostic-size, quiescence and minimum empty-settle protections remain in force.

## Regression coverage

- Caller wait expiry returns live pending state instead of terminalizing it.
- A late publication after a timed-out tracker state is accepted and can settle as failed.
- Explicit cancellation still rejects late publications.
- A mock server publishes diagnostics after the mutation wait window; the coordinator emits the settled update once.
- The Agent adds the late diagnostic to the next provider request.

No runtime dependency was added, and no second diagnostic state machine was introduced.
