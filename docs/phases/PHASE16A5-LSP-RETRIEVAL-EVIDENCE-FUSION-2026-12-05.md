# Phase 16A.5 — LSP semantic retrieval and evidence fusion

**Date:** 2026-12-05  
**Status:** Host implementation complete; durable process recovery and physical device acceptance remain open.

## What changed

- Added bounded `LspDocumentCoordinator.retrievalEvidence(scopePaths?)` for symbols, navigation observations and current tracked diagnostics already observed by trusted LSP operations.
- Fused observed declarations and recent navigation into the existing `retrieveContext()` candidate ranking and excerpt centering. Definition/reference targets receive a stronger relevance boost than the query source file.
- Attached cached diagnostics only to files already selected by ordinary retrieval. Diagnostic snippets are explicitly marked cached/advisory and may be stale.
- Passed the existing coordinator evidence to terminal and daemon/server retrieval call sites. No LSP process is started by retrieval.
- Extended lifecycle-to-`EvidenceLedger` normalization to preserve bounded LSP symbols, navigation target paths/server identity and diagnostic details.
- Rendered the evidence in the existing context machine-state projection. Checkpoint serialization/replay retains the data and explicitly distinguishes semantic candidates from inspected files and diagnostics from successful build/test verification.
- Canonicalized the repository root before matching LSP real paths, rejected out-of-root evidence, invalidated symbol/navigation cache entries when documents change or close, and cleared the runtime cache on shutdown.

## Ownership and state classification

- Runtime-local LSP semantic cache: `DERIVED`; bounded, not serialized.
- EvidenceLedger declaration/navigation/diagnostic projections: durable through the existing context checkpoint lifecycle.
- Language-server processes and process handles: `LIVE`; not serialized.
- Existing repository index and lexical/structural retrieval remain authoritative fallback; no parallel index was added.

## Bounds and deliberate behavior

- 512 cached symbols; 32 navigation observations.
- 64 tracked documents in the diagnostic projection; up to eight detail records per file.
- Only trusted coordinator observations are included. External targets and evidence outside scope/repository are excluded.
- Navigation target files receive a stronger score than the source file.
- Diagnostics do not create a retrieval candidate by themselves and are only attached after an ordinary file candidate is selected.
- No LSP activity/coordinator means the pre-existing lexical/structural retrieval path remains unchanged.
- LSP semantic evidence is not read coverage, and diagnostics are not a substitute for `verify_project`, tests or builds.

## Verification

Final focused command:

```sh
npm run build && node --test --test-concurrency=1 \
  tests/lsp/phase16a1-lsp-transport.test.mjs \
  tests/lsp/phase16a1-lsp-manager.test.mjs \
  tests/lsp/phase16a2-lsp-documents.test.mjs \
  tests/lsp/phase16a3-lsp-navigation.test.mjs \
  tests/lsp/phase16a4-lsp-config-runtime.test.mjs \
  tests/agent/phase16a2-lsp-agent-sync.test.mjs \
  tests/agent/phase16a3-lsp-agent-tools.test.mjs \
  tests/context/phase13n-e-lsp-diagnostics.test.mjs \
  tests/context/phase16a2-lsp-diagnostic-batch.test.mjs \
  tests/context/phase16a5-lsp-retrieval.test.mjs \
  tests/phase2-context.test.mjs
```

Result: **102/102 PASS**, zero failed/skipped/cancelled. `npm run build` passed. The full repository suite is intentionally not run during this intermediate Phase 16A increment. Physical Termux/Android acceptance remains open.
