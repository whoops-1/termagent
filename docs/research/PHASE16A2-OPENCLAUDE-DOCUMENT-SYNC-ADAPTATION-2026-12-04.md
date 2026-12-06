# Phase 16A.2 — OpenClaude document synchronization adaptation

## Research basis

Inspected OpenClaude at pinned commit `7f971ac024fc22a2b640df7710d7bd548f16d03e`, including:

- `src/services/lsp/LSPServerManager.ts`
- `src/services/lsp/LSPServerInstance.ts`
- `src/services/lsp/LSPClient.ts`
- `src/services/lsp/types.ts`
- `src/services/lsp/LSPServerManager.test.ts`
- `src/services/lsp/LSPServerInstance.test.ts`

The upstream separation of transport/client, server process lifecycle and multi-server/document coordination was retained from 16A.1. For this increment, the most relevant contracts are serialized document lifecycle operations, monotonically increasing document versions, `didOpen`/`didChange`/`didSave`/`didClose`, negotiated `textDocumentSync`, process-generation tracking and invalidation of document state when a server becomes unavailable.

## Adopt / adapt / defer

| Area | Decision | TermAgent adaptation |
|---|---|---|
| Document lifecycle | Adapt | `src/lsp/documents.ts` coordinates open/change/save/close and checks server-advertised synchronization capabilities. |
| Per-document ordering | Adopt | Mutations for one canonical URI are serialized; independent files may proceed concurrently. |
| Versioning | Adopt | Each full-text change increments an integer version; a new process generation reopens at version 1. |
| Server generation | Adopt | Publications are rejected when their server identity/generation no longer owns the document. |
| Diagnostics | Adapt | `publishDiagnostics` feeds the existing `LspDiagnosticTracker`; no new diagnostics store/state machine is introduced. |
| Workspace/file identity | Adapt | Canonical file URI and realpath containment are checked against the workspace root before reading document content. |
| Agent mutation hook | Adapt | The Agent accepts an optional caller-injected coordinator and synchronizes only successful mutations carrying existing mutation metadata. |
| Provider dependency | Defer/rewrite | Do not import `vscode-jsonrpc` or LSP protocol packages; use the 16A.1 built-in JSON-RPC transport. |
| Project config discovery | Defer | Do not automatically execute project-supplied language-server commands; trust/configuration remains a separate increment. |
| Navigation queries | Defer | Definition/reference/symbol requests are Phase 16A.3. |

## Implementation boundaries

The coordinator is explicitly workspace scoped. It reads only changed files covered by a registered extension mapping, validates canonical path containment, rejects symlink escape, rejects invalid UTF-8 and bounds document size (1 MiB default, 8 MiB maximum). An `apply_patch` batch is capped at 64 paths. A successful file mutation is not rolled back if a language server is unavailable; the tool result receives an explicit failed diagnostic report instead.

A publication must match the currently tracked URI, server identity and process generation. If a server includes `version`, it must exactly match the active document version. The LSP allows an omitted version; these unversioned messages are accepted only for the active server generation and current URI, since a version comparison cannot be performed.

The existing `LspDiagnosticTracker` remains authoritative for provisional/settled state and quiescence. The existing EvidenceLedger accepts a batch of per-file diagnostic reports while preserving legacy single-report compatibility.

## Verification

Focused test command:

```sh
npm run build && node --test \
  tests/lsp/*.test.mjs \
  tests/agent/phase16a2-lsp-agent-sync.test.mjs \
  tests/context/phase16a2-lsp-diagnostic-batch.test.mjs
```

The current focused result is **29/29 passing** (the LSP document tests, process/transport tests, Agent injection tests and Context/EvidenceLedger batch tests). A one-off live host smoke used clangd 17.0.0: the coordinator launched the real server, opened a C++ source containing an intentional type error, received a settled error diagnostic, then synchronized a corrected file and received a settled clean result. Physical Termux/Android acceptance remains outstanding.

Per the project's current test policy, the full repository test suite is not run during intermediate 16A increments. It is reserved for Phase 16A completion or an explicit user request.
