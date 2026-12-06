# Phase 16A.2 — LSP document synchronization and diagnostics

**Status:** Host implementation complete; physical Termux/Android acceptance remains open.

## Scope delivered

Phase 16A.2 connects the Phase 16A.1 process manager to the existing diagnostics state and evidence architecture. It does not implement navigation queries, trusted project config discovery, or retrieval fusion.

### Document coordinator

Added `src/lsp/documents.ts` and exported its public API from `src/lsp/index.ts`. The workspace-scoped coordinator:

- resolves canonical file URIs and enforces lexical and realpath workspace containment;
- routes files through explicitly registered server extension mappings;
- reads only bounded UTF-8 text (1 MiB default; configurable up to 8 MiB);
- serializes lifecycle operations per document URI;
- sends `textDocument/didOpen`, full-text `textDocument/didChange`, supported `textDocument/didSave`, and `textDocument/didClose` according to negotiated server capabilities;
- increments document versions for changes and reopens a document at version 1 after a server process generation changes;
- caps one mutation batch at 64 files;
- closes deleted files and skips unsupported/unregistered file extensions.

Registration remains explicit and lazy. The coordinator does not discover or execute arbitrary project LSP commands. It must be constructed by a trusted caller and injected into the Agent deliberately.

### Diagnostics

The coordinator listens for `textDocument/publishDiagnostics` and forwards normalized, bounded publications into the existing `LspDiagnosticTracker`. It rejects messages whose URI is not tracked, whose server identity/process generation is stale, or whose supplied document version does not match the current version. LSP permits the `version` field to be omitted; those publications can only be checked against the active document URI and server generation.

The tracker remains the single owner of provisional/settled diagnostic state and its quiescence/budget semantics. The coordinator does not add another diagnostic lifecycle or persistent store. Closing a file cancels its active tracker state.

### Agent and evidence integration

Added optional `Agent.run({ lspDocuments })` injection. After successful `write_file`, `edit_file` or `apply_patch` operations with mutation metadata, the Agent asks the injected coordinator to synchronize affected supported files. Settled diagnostics are attached to the normal tool result as bounded `metadata.lspDiagnostics` and a concise diagnostic summary is made available to the model. Batched file mutations are supported by the existing EvidenceLedger and ExplorationState projections.

The integration is deliberately optional: without `lspDocuments`, Agent tool behavior and output are unchanged. LSP failures do not roll back a successful file mutation; they are represented as failed per-file verification reports. Failed file mutations do not initiate LSP synchronization.

## Security and resource constraints

- No change to server configuration trust: only explicitly registered definitions are eligible; project files are not auto-discovered or executed.
- File paths are constrained to the canonical workspace root, including symlink resolution.
- UTF-8 decoding is fatal; binary/invalid documents are not sent.
- Document and mutation-batch sizes are bounded.
- Diagnostic messages, sources and entry count are bounded.
- LSP process credentials/environment handling from 16A.1 remains in force.

## Verification

The focused verification command was run after the final source change:

```sh
npm run build && node --test \
  tests/lsp/*.test.mjs \
  tests/agent/phase16a2-lsp-agent-sync.test.mjs \
  tests/context/phase16a2-lsp-diagnostic-batch.test.mjs
```

Result: **29/29 passing**, zero failures, skips or cancellations. This includes all 16A.1 process/transport tests and 16A.2 document, Agent and EvidenceLedger tests. The full repository suite was intentionally not run for this intermediate increment, in accordance with the user's instruction to run it only when Phase 16A is complete or explicitly requested.

A live host interoperability check used the installed clangd.17 language server. The coordinator launched clangd, synchronized a C++ file with an intentional type error and received a settled `failed` diagnostic (one error). It then synchronized a corrected version of the same document and received a settled `clean` diagnostic (zero errors/warnings). The process generation remained stable and shutdown was clean.

## Remaining Phase 16A work

- trusted server-definition discovery/configuration UX and installation lifecycle;
- durable process recovery across TermAgent restarts;
- definitions, references, document/workspace symbols and agent-facing query tools (16A.3);
- language-aware retrieval fusion with structural repository intelligence and recent exploration state;
- physical Termux/Android acceptance.

Phase 16A.2 is complete as a host implementation increment. Phase 16A as a whole remains in progress.

## Packaging checkpoint

The source archive is `TermAgent-1.18.0-Phase16A2-LSP-Document-Sync-2026-12-04.zip`. It contains the complete source, focused tests, documentation and compiled `dist/`; it excludes only the top-level generated `release/`, `.git/`, `node_modules/`, `.termagent/` and root `RESUME.md`. The package dry-run reports 395 files, 786,077 packed bytes and 3,472,478 unpacked bytes, with no production dependencies. A clean extraction rebuilt all 378 distribution files byte-for-byte identically, passed the LSP/Agent/EvidenceLedger focused tests, and repeated the clangd 17 diagnostic-error → corrected-clean round-trip. The ZIP contains 1,187 entries and passed its integrity check.
