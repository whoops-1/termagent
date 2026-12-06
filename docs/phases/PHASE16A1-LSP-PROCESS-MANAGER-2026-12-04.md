# Phase 16A.1 — LSP stdio process manager

**Status:** Host implementation complete; the later 16A document/diagnostic/navigation integrations remain open.  
**Date:** 2026-12-04

## Implemented

- Added `src/lsp/json-rpc.ts`, a zero-dependency LSP stdio transport using byte-counted `Content-Length` frames, JSON-RPC 2.0 correlation, fragmented/multi-frame parsing, bounded headers/messages, request cancellation and failure propagation.
- Added `src/lsp/server.ts`, a one-server lifecycle owner with `initialize`/`initialized`, workspace and client capability negotiation, server capability/info snapshots, notification/request handlers, bounded stderr capture/redaction, request/startup/shutdown timeouts, graceful shutdown and opt-in bounded exponential restart.
- Added `src/lsp/manager.ts`, an inert workspace-scoped registration/extension-routing registry with start/stop/restart/shutdown methods.
- Added POSIX process-group cleanup through the existing `terminateProcessGroup()` helper. Unexpected exits also reap descendants that inherit stdio; replacement generations wait for the previous child's final `close` event.
- Scrubbed credential-like inherited environment variables from LSP child processes by default. Explicit server-scoped `env` values are passed deliberately; the internal environment and initialization options are not exposed through the returned server instance.
- Bounded initialize options, negotiated capabilities, stderr, message sizes, pending requests and per-server environment overrides.
- Kept the existing `src/context/lsp-diagnostics.ts` and `EvidenceLedger` ownership unchanged.

## Verification

- `npm run build`: PASS.
- `node --test tests/lsp/*.test.mjs`: **20/20 PASS**.
- The tests launch real fake-LSP child processes and validate initialization/capabilities, server requests/notifications, timeout/cancel, stop-during-initialize, missing executable, bounded restarts, inherited-stdio descendant cleanup, lazy extension registration, graceful shutdown, environment scrubbing and framing limits.
- A separate live process smoke launched the host's real `clangd` 17.0.0 through `LspServerManager`, completed `initialize`/`initialized`, observed 31 capability fields, and completed `shutdown`/`exit` cleanly. The binary is not bundled by TermAgent; physical Termux/Android and alternate language-server interoperability remain outstanding.
- Full package suite, distribution verification, npm package dry-run, archive and clean-extraction checks are recorded after final validation below.

## Deliberate non-goals

This increment does not load LSP definitions automatically from project files or start servers merely because a workspace is opened. It does not install language servers or persist server process state across TermAgent restarts. It does not implement document synchronization, diagnostics after edits, definitions/references/symbol queries, or LSP-backed repository retrieval. The process API is an explicit seam for those later 16A increments.

LSP executables are not sandboxed: they execute as the TermAgent user. `shell:false`, explicit registration, environment scrubbing and bounded process/transport behavior reduce risks but do not provide OS-level containment. Windows currently terminates the direct child only; POSIX can terminate the detached process group.


## Final acceptance and packaging

- Final `npm test`: **1,271/1,271 PASS**, zero failures, skips or cancellations (`/tmp/termagent-phase16a1-fulltest-r3.log`).
- Final `node --test tests/lsp/*.test.mjs`: **20/20 PASS**.
- `npm run clean && npm run build`: PASS; `node scripts/verify-dist.mjs`: PASS; all generated `dist/**/*.js` files pass `node --check`.
- `npm pack --dry-run --json`: 393 files, 3,449,644 unpacked bytes, no package dependencies. `npm ls --omit=dev --depth=0` reports an empty dependency tree.
- Source archive `TermAgent-1.18.0-Phase16A1-LSP-Process-Manager-2026-12-04.zip`: 1,269 entries, 4,460,302 bytes; SHA-256 `d6a49660d799b17a38527d90122d7c826569881af5390fd17f9ff3c4df73a0a5`. The top-level generated `release/`, `.git/`, `node_modules/`, `.termagent/` and project-root `RESUME.md` are excluded; all 376 compiled `dist/` files and `src/release/targets.mjs` are included. ZIP integrity and exclusion checks pass.
- Clean extraction to `/mnt/data/termagent-16a1-clean-extract` passes `npm run build`, `node scripts/verify-dist.mjs`, CLI `--version` (`1.18.0`), `node --test tests/lsp/*.test.mjs` (**20/20 PASS**) and npm pack dry-run (393 files). The rebuilt `dist/` is byte-identical across all 376 files. A second clangd 17.0.0 initialize/capabilities/shutdown smoke from the clean extraction passes.
- Host clangd 17.0.0 interop passed. Physical Termux/Android acceptance remains open.
