# Phase 16A.7 — Built-in LSP catalog

Status: host implementation complete; initial physical Termux/Android clangd functional checks passed; post-timeout-fix repeat-write and resource acceptance remain open

## Goal

Provide OpenCode-style catalog discovery and configuration on top of TermAgent's completed Phase 16A process manager, document synchronization, diagnostics, navigation, trust boundary, retrieval evidence and durable recovery.

## Implemented

- Added the 34 server IDs and extension families documented by current OpenCode LSP docs.
- Added read-only executable discovery on PATH and workspace-local npm binaries. Project-local binaries are activated only after exact-workspace trust; the inventory can report them before trust without executing them.
- Added project marker checks for Deno, Astro, Prisma, Svelte and Vue; Vue also checks declared package dependencies.
- Added `lsp: true` and `lsp: {}` catalog activation, per-server overrides/disable, and custom server overlay.
- Added deterministic extension ownership to fit the existing single-server-per-extension manager contract. Overlapping extensions are reassigned individually, not by dropping an entire language-server entry. ESLint and Oxlint are explicit opt-in supplemental servers.
- Added `termagent lsp list`; it does not spawn servers or install dependencies.
- Added Termux-aware install guidance backed by the official package recipes inspected at commit `7624b41fe75c04119e82fc9adb4630b08f60d32e`: `clang`, `dart`, `deno`, `gleam`, `golang`/`gopls`, `lua-language-server`, `rust`/`rust-analyzer`, `swift`/SourceKit LSP, `tinymist`, and `zls`. npm guidance explicitly includes `nodejs-lts` plus `npm`; RubyGems guidance includes `ruby`. Unverified language-server packages are not suggested.
- No automatic downloads or installation; installation guidance is displayed for missing tools. Project-local executables are inventory-visible before trust but only activated after exact-workspace trust.

## Intentional differences from OpenCode

OpenCode documents automatic downloads for some built-ins. TermAgent does not download or install language servers. It only activates a definition if its executable is already discoverable, and project LSP commands remain subject to the existing exact-workspace trust rules. Actual Termux/Android binary availability must be discovered on that device; the catalog is not a claim of ARMv7 binary support.

The current TermAgent LSP manager routes one server per extension. Therefore, competing built-ins are resolved rather than all started for the same file. ESLint/Oxlint are surfaced as supplemental catalog entries and require explicit configuration to claim overlapping extensions.

## Acceptance criteria

- [x] Catalog inventory matches the 34 entries in current OpenCode documentation.
- [x] Catalog inspection performs no process spawn or network install.
- [x] Project-local executable discovery works for Node `.bin` tools.
- [x] Deno is project-marker gated and takes precedence over TypeScript for its file types.
- [x] `lsp: true`, empty object, explicit overrides and server disable behavior are tested.
- [x] CLI can list catalog availability without starting servers; a sentinel-based regression proves that discovered executables are not run.
- [x] Termux host detection and verified package-manager install guidance are covered by automated tests.
- [x] Original focused LSP compatibility run: 76/76 tests passed across LSP, Agent, diagnostics and retrieval. The subsequent asynchronous-diagnostics correction passed the expanded Phase 16A + Agent + diagnostics + Phase 2 regression set: 118/118.
- [x] Original catalog checkpoint clean extraction build passed; `dist` matched byte-for-byte across 388/388 files.
- [x] Follow-on diagnostic async-publication archive contains 1,310 entries and 388 `dist/` files; it retains `src/release/targets.mjs`, excludes generated top-level `release/`, and passed ZIP integrity/checksum verification. Clean extraction repeated build, `verify-dist` and 118/118 focused tests; all 388/388 `dist/` files matched byte-for-byte.
- [x] Initial physical Termux/Android clangd functional acceptance reported by the user: clangd executable detection, automatic TermAgent launch, intentional-error diagnostics, definition navigation, references and document symbols all passed.
- [ ] Repeat the physical Termux write/mutation test against the diagnostic wait/late-publication correction; verify no `diagnostic budget 5000ms expired` result is produced and late diagnostics reach a later model request.
- [ ] Complete physical process cleanup/restart and memory/stability acceptance.

## Host verification

- Host: Linux/x64. Termux package guidance is tested on the host; physical Android device results are recorded separately below.
- Catalog inventory: 34 entries; 2/34 executables were present on this host (`clangd` and `sourcekit-lsp`) during the recorded CLI inventory check. No language server was launched by the inventory command.
- Focused regression at the 16A.7 catalog checkpoint: 76/76 passed. After the diagnostic wait/async-publication correction, the expanded Phase 16A transport/manager/documents/navigation/config/recovery/catalog, Agent, diagnostics, retrieval and Phase 2 context compatibility run passed 118/118. The full repository test suite was not run.
- Clean archive extraction rebuilt successfully; 388/388 `dist` files matched the working tree.
- Packaged source archive: `TermAgent-1.18.0-Phase16A7-LSP-Builtin-Catalog-Termux-Guidance-2026-12-05.zip` (1,218 files); top-level generated `release/` omitted and `src/release/targets.mjs` retained. ZIP integrity and SHA-256 verification passed.

## User-reported physical Termux acceptance

On 2026-12-05, the user reported all five initial functional checks passing with `/data/data/com.termux/files/usr/bin/clangd`: executable detection, automatic launch by TermAgent, diagnostics after an intentional source error, definition navigation, and references/document symbols. The same session exposed a `diagnostic budget 5000ms expired` message on a successful write; the JSONL analysis and correction are recorded in `docs/phases/PHASE16A-DIAGNOSTIC-WAIT-ASYNC-PUBLICATION-2026-12-05.md`. The new correction has not yet been re-tested on the physical device.
