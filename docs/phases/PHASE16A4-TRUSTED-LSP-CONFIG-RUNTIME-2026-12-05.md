# Phase 16A.4 — trusted LSP configuration and runtime integration

**Date:** 2026-12-05  
**Status:** Host implementation complete; retrieval fusion and physical-device acceptance remain open.

## Scope

Complete the missing configuration and runtime-ownership layer for the existing Phase 16A.1–16A.3 LSP transport, process manager, document coordinator, diagnostics projection and navigation tools. Reuse the existing LSP manager and coordinator. Do not add a second process manager, JSON-RPC implementation, diagnostic tracker or result store.

## Implementation

### Configuration and trust

- Added `src/lsp/config.ts` for explicit LSP definitions in the user's `$HOME/.termagent/config.json` and the workspace's `.termagent/config.json`.
- User-level definitions can be loaded without per-project approval. Project definitions are not parsed until the canonical real workspace path is explicitly approved with `termagent lsp trust`.
- Trust records live in `$HOME/.termagent/lsp-trust.json`; writes use a temporary file, sync and atomic rename with restrictive file/directory permissions.
- `termagent lsp status`, `trust` and `untrust` expose the trust workflow. Trust changes take effect after the current runtime is restarted.
- Project definitions overlay global definitions by ID. `disabled: true` removes an inherited ID. Workspace `lsp: false` clears inherited servers for that workspace; user-level `lsp: false` is a hard disable.
- Commands accept either a string plus `args`, or an argv array. No shell parsing is used. Definitions are strictly validated and bounded, including extension ownership, language IDs, environment maps, initialization data, timeouts and restart settings.
- Server `cwd` must resolve to an existing directory within the canonical workspace. Configuration files and `.termagent` parents reject symlinked paths. Invalid trusted definitions fail closed; an attempted trust grant is rolled back if validation fails.
- No built-in server catalog, automatic server installation or OS sandbox was added. Trust authorizes the configured command to run with the user's TermAgent privileges.

### Runtime integration

- Added `src/lsp/runtime.ts`, which builds one workspace-scoped document coordinator from validated definitions. Its public trust/status snapshot deliberately strips executable definitions, command strings, environment overrides and initialization data before exposure to runtime/API consumers. Registration remains inert; only the first matching document sync/navigation call starts that server.
- Wired the coordinator into the standalone REPL and daemon/server runtime. Agent turns now receive `lspDocuments` in both standard runtime modes, so all four existing navigation tools are exposed when definitions exist, and successful write/edit/apply-patch mutations can use the existing diagnostic synchronization path.
- Runtime shutdown waits for accepted Agent runs and then shuts down LSP processes. MCP shutdown remains protected by `finally` if LSP shutdown reports an error.
- Server startup validates trusted LSP config before starting MCP child processes.

## Focused verification

The focused Phase 16A command covers the Phase 16A.1 transport and process manager, 16A.2 document sync and diagnostics, 16A.3 navigation/Agent tools, 16A.4 config/trust/runtime/CLI, and the existing 13N-E diagnostic tracker contract.

**Latest focused result:** 55/55 passed after a clean TypeScript build. Coverage specifically includes:

- ignored untrusted project config and exact-canonical-path trust;
- global definitions, hard global disable, project overlays and inherited-definition tombstones;
- invalid command/env/extension/cwd settings, traversal and symlink escape rejection;
- rejection of symlinked workspace `.termagent` configuration directories;
- rollback of trust when definition validation fails;
- restrictive trust-store file mode and lazy server startup/shutdown;
- runtime-level Agent schema visibility of all four navigation tools without eager child-process startup;
- runtime/API status projection contains no executable LSP definition payload;
- CLI status/trust/untrust behavior without spawning servers;
- prior transport, process lifecycle, synchronization, diagnostics, navigation, evidence and tool-scope regressions.

The previously recorded clangd 17 host smoke for Phase 16A.3 covered definition, references, document symbols and workspace symbols. No physical Termux/Android acceptance was performed for this increment.

A full repository test run was intentionally not performed during this intermediate Phase 16A increment, following the project's requested test cadence.

## Remaining Phase 16A work

- Fuse LSP navigation/symbol/diagnostic evidence into repository retrieval and verification, while retaining lexical/structural fallback for unsupported languages.
- Durable process-state/recovery policy across TermAgent restarts.
- Physical Termux/Android installation, launch, process cleanup, memory and navigation acceptance.
- Additional semantic methods (hover, implementation, type-definition, call hierarchy, completion/rename) are not part of this increment.

See `docs/protocol/LSP-MANAGER.md` and `docs/research/PHASE16A4-OPENCODE-OPENCLAUDE-LSP-CONFIG-RUNTIME-2026-12-05.md`.

## Package and clean-extraction verification

- Source ZIP: `TermAgent-1.18.0-Phase16A4-Trusted-LSP-Runtime-2026-12-05.zip` (1,203 entries; 4,451,497 bytes). The generated top-level `release/`, `.git/`, `node_modules/`, `.termagent/` and root `RESUME.md` are excluded; `src/release/targets.mjs` is retained.
- ZIP integrity passes and the SHA-256 sidecar is supplied next to the archive.
- Rebuilding from a clean extraction passes `npm run build` and `node scripts/verify-dist.mjs`; all 384 generated `dist/` files are byte-identical to the source build, and every emitted JavaScript file passes `node --check`.
- The focused Phase 16A regression command passes again from the clean extraction: **55/55**, with no failures, skips or cancellations.
- `npm pack --dry-run --json` reports 401 files (797,406 packed bytes; 3,522,576 unpacked bytes).
