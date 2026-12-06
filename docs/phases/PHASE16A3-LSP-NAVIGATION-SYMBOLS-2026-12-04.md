# Phase 16A.3 — LSP navigation and symbol intelligence

Date: 2026-12-04  
Status: Host implementation complete; trusted server-definition/runtime wiring, repository retrieval fusion and physical Termux/Android acceptance remain open.

## Scope delivered

Built on the Phase 16A.1 stdio JSON-RPC process manager and Phase 16A.2 document coordinator. No alternate LSP process, session, document or diagnostics subsystem was introduced.

The document coordinator now provides capability-gated operations for:

- `textDocument/definition`
- `textDocument/references`
- `textDocument/documentSymbol`
- `workspace/symbol`

Position-based APIs accept 1-based line and UTF-16 character coordinates from the Agent/tool layer, validate them against the current UTF-8 document, synchronize the latest document to the current server generation, and convert to LSP 0-based coordinates. Definition results normalize both `Location` and `LocationLink`. Document/workspace symbols normalize supported `DocumentSymbol`, `SymbolInformation` and `WorkspaceSymbol` shapes; nested document symbols are flattened while retaining container name and depth. Results and exposed text are bounded. Missing server capabilities are surfaced as unsupported rather than silently replaced by approximate text search.

## Agent tools

Added read-only built-ins:

- `lsp_definition`
- `lsp_references`
- `lsp_document_symbols`
- `lsp_workspace_symbols`

The tool registry exposes them to model schemas only when `Agent.run()` receives a caller-owned trusted `lspDocuments` coordinator. Preflight and execution enforce workspace and Agent `scopePaths` containment. This is intentionally not automatic project config discovery: server definitions must be registered by a trusted runtime owner. Current standalone CLI/server runtime does not yet construct and inject that coordinator, so the API/tool extension is ready for that integration but is not advertised as enabled in an unconfigured runtime.

## Upstream adaptation

Reviewed OpenCode's LSP service API and OpenClaude's pinned LSP manager/client architecture. Adapted the capability-gated request pattern and response normalization into TermAgent's existing manager/document lifecycle. No third-party LSP library or dependency was added. The adaptation report records the upstream references and decisions.

## Verification

Focused Phase 16A command covers navigation, Agent tool visibility/execution, document synchronization, diagnostic batching, process manager and JSON-RPC transport. Result: **47/47 PASS**, with zero failures, skips or cancellations.

A host-installed clangd 17.0.0 interoperability smoke used a real C++ fixture and verified: one definition result, two references, one document symbol, and one workspace symbol. Results matched expected source locations. This is host interoperability evidence, not physical Termux/Android acceptance.

`npm run build`, `node scripts/verify-dist.mjs`, and `node --check` for all generated `dist/**/*.js` files pass. `npm pack --dry-run --json` reports 397 files, 791,524 packed bytes and 3,496,075 unpacked bytes, with no runtime dependency added. The source archive contains 1,194 entries, including all 380 distribution files and `src/release/targets.mjs`, while excluding only the top-level generated `release/`, `.git/`, `node_modules/`, `.termagent/` and root `RESUME.md`. ZIP integrity and SHA-256 sidecar are verified. A fresh extraction rebuilt successfully; `verify-dist` passed, the focused 47-test group passed again, and the rebuilt `dist/` was byte-identical (380/380 files) to the packaged distribution. The full repository suite was **not run** for this intermediate increment, per the project test cadence: run focused tests during active phase work and reserve the full suite for Phase 16A completion or explicit user request.

## Remaining Phase 16A work

- Trusted server-definition source/configuration and runtime injection (no project config auto-execution).
- Durable/recoverable server lifecycle policy.
- Definition/reference/symbol evidence fusion with lexical/structural/recent-session retrieval and exploration state.
- Additional capability-gated queries such as hover, implementation, type definition and call hierarchy, only where required and supported.
- Physical Termux/Android acceptance.

## Files

- `src/lsp/documents.ts` — navigation types, document preparation and queries.
- `src/lsp/tools.ts` — read-only Agent navigation tools.
- `src/lsp/index.ts` — public exports.
- `src/tools/types.ts`, `src/tools/registry.ts`, `src/tools/builtin.ts`, `src/agent/agent.ts` — optional coordinator propagation and schema visibility.
- `tests/lsp/phase16a3-lsp-navigation.test.mjs` and `tests/agent/phase16a3-lsp-agent-tools.test.mjs` — focused regressions.
