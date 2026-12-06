# Phase 16D.2 — OpenClaude/OpenCode language-analysis research and adaptation

**Research date:** 2026-12-06

## OpenClaude — repository map (primary structural-analysis reference)

Inspected pinned revision:

`8e33fdbec59106e28fac668a595de96f57bced6f`

Relevant upstream sources:

- `docs/repo-map.md`
- `src/context/repoMap/gitFiles.ts`
- `src/context/repoMap/parser.ts`
- `src/context/repoMap/queries.ts`
- `src/context/repoMap/symbolExtractor.ts`
- `src/context/repoMap/cache.ts`
- `src/context/repoMap/graph.ts`
- `src/context/repoMap/index.ts`

The upstream documentation describes a structural map built from tracked/untracked files, tree-sitter symbol and reference extraction, a directed file-reference graph with IDF weighting, PageRank ranking and token-bounded signatures. The pinned implementation supports TypeScript/TSX, JavaScript, Python, Go, Rust, Java, C and C++. Its query definitions capture language-specific declarations, calls, type references, import bindings and module/namespace shapes.

Its parser loads `web-tree-sitter` plus bundled grammars from `tree-sitter-wasms`. The per-file cache fingerprint uses modification time and size; rendered results are separately cached. The repository map is optional and does not require LSP to be configured.

### TermAgent adaptation

TermAgent already has the authoritative `src/context/symbols.ts` analyzer and `src/context/repository.ts` cache/graph pipeline. The implementation extended those modules instead of transplanting the upstream repo-map module or adding a second index.

The language family and capture intent were adapted to bounded lexical analyzers because TermAgent's current package/runtime is dependency-light and must remain deployable on Termux/ARM devices without a grammar/WASM installation step. The fallback is not claimed to be AST-equivalent to tree-sitter. Comment/string masking preserves source offsets and prevents common lexical false positives. LSP symbols/navigation continue to offer semantic precision where configured.

## OpenCode — semantic language intelligence reference

Inspected current upstream files:

- `packages/opencode/src/tool/lsp.ts`
- `packages/opencode/src/lsp/lsp.ts`
- CLI docs for `debug lsp symbols` and `debug lsp document-symbols`

The core LSP tool exposes operations including go-to-definition, find-references, hover, document symbols, workspace symbols, implementation and call hierarchy. The LSP service centralizes workspace clients, routes by extension/root, starts clients lazily and exposes document/workspace symbol requests.

This is not a standalone source-analysis parser or repository map equivalent to OpenClaude's tree-sitter repo map. TermAgent therefore keeps two complementary paths: dependency-free structural fallback analysis for repository inventory/retrieval, and existing trusted LSP observations for semantic navigation/evidence. The Phase 16D.2 change does not duplicate the LSP client, trust model or document lifecycle.

## Aider — tag/query lineage

OpenClaude's pinned `queries.ts` explicitly attributes its TypeScript, JavaScript and Python tag-query sources to Aider's tree-sitter language queries and adapts Go, Rust, Java, C and C++ definitions/references on top. Aider's `aider/repomap.py` also demonstrates definition/reference-driven repository ranking and token-limited maps.

TermAgent adopts the broad extraction concepts—definitions, methods, types, calls, import paths and symbol references—rather than shipping tree-sitter query files or its runtime dependencies.

## Exact TermAgent changes

- Added language routing for Go, Rust, Java, C, C++, C#, Kotlin, PHP, Ruby and Swift; `.h` is routed through the C++-superset fallback; `.vue` and `.svelte` route through the JavaScript fallback.
- Added Go, Rust, Java, C/C++, C#, Kotlin, PHP, Ruby and Swift declaration/import scanners.
- Added position-preserving comment/string masking, including nested Rust/Swift block comments and selected raw/triple string forms.
- Added language-specific in-workspace import resolution for Go modules, Rust crate modules, Java package paths and quoted C/C++ includes, plus common qualified imports for C#/Kotlin/PHP and Ruby relative requires.
- Bumped cache schema 4→5, analyzer version 1→2 and graph version 1→2 so prior cached analyses cannot be mistaken for outputs from the expanded analyzers.
- Added focused tests for language routing, representative symbol extraction, import-to-file graph edges, comment/string false positives, content cache persistence and old 16D.1 graph regressions.

## Boundaries and limitations

The lexical analyzers do not perform semantic binding, overload resolution, macro/preprocessor evaluation, type checking or complete AST construction. Go root module resolution does not yet model nested modules or `go.work`; Rust resolution covers common module paths only; Java resolution is path-based; C/C++ include resolution does not reproduce full compiler include search rules; Vue/Svelte script extraction does not parse templates or styles. The correct behavior when a construct cannot be confidently resolved is to omit the edge rather than invent a local target.

No `web-tree-sitter`, `tree-sitter-wasms`, Tree-sitter native package, SQLite, graphology or other production dependency was added.
