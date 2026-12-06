# Phase 16D.2 — Language coverage and parser fallbacks

**Status:** Host implementation complete. This is an increment of Phase 16D, not completion of structural repository intelligence.

## Scope

Extend the existing `src/context/symbols.ts` analyzer and `src/context/repository.ts` import-graph integration. Do not introduce a second repository index or a required parser runtime dependency. The repository map continues to use the same file inventory, content-addressed analysis cache, persistent dependency graph, structural ranker, renderer and retrieval interface.

## Implementation

### Language routing and symbol extraction

The existing TypeScript/JavaScript and Python analyzers remain in place and now share a bounded analysis builder and a source masker. Added language-aware extraction for:

- Go: functions, receiver methods, structs, interfaces, aliases, import blocks and package references.
- Rust: functions, impl/trait methods, structs, enums, traits, type aliases, modules, `use` trees and crate-relative module imports.
- Java: classes, records, interfaces, annotation types, enums, constructors, methods and package/static imports.
- C: struct/union/enum definitions, typedef aliases, function definitions/prototypes and quoted includes.
- C++: classes/structs/unions/enums, namespaces, aliases, methods/functions/prototypes and quoted includes. `.h` uses the C++-superset fallback, allowing both C and C++ header shapes.
- C#: type declarations, methods and namespace imports.
- Kotlin: classes/interfaces/objects/type aliases, functions/methods and imports.
- PHP: classes/interfaces/traits/enums, functions/methods and `use` imports.
- Ruby: classes/modules/methods and `require_relative` dependencies.
- Swift: classes/structs/enums/protocols/type aliases, functions/methods and import declarations.
- Vue and Svelte files are routed through the JavaScript lexical fallback so script-block declarations/imports can contribute; this is not a full single-file-component parser.

The new parser path remains explicitly heuristic. It is not a language grammar, type checker or substitute for a configured LSP server.

### Parser fallback hardening

A position-preserving source masker removes comments and string literals from declaration/reference scans while retaining line offsets. It handles line/block comments, nested Rust/Swift block comments, Python/Java/Kotlin/Swift triple-quoted strings, Go raw strings, Rust raw strings and C++ raw strings. Import parsing uses the comment-stripped view which preserves import string literals. This avoids phantom symbols and references taken from comments and ordinary/raw strings.

### Dependency resolution

The existing dependency graph builder now dispatches import resolution by source language:

- Go module imports resolve against the workspace root `go.mod` module path and package-relative Go files.
- Rust `crate::`, `self::` and `super::` imports resolve to `.rs` module files and `mod.rs` directories.
- Java qualified package/class imports resolve to matching `.java` files below common source roots.
- C/C++ quoted includes resolve relative to the including file, with unique workspace-basename fallback only when unambiguous.
- C#, Kotlin and PHP qualified imports use extension-appropriate package/class path matching; Ruby `require_relative` uses relative path resolution.

External Go, Rust, Java, C/C++ and framework imports that cannot be grounded inside the workspace do not create invented local edges.

### Cache compatibility

The analyzer semantics changed, so the cache schema is now v5, analyzer version v2 and graph version v2. Previous analysis artifacts are naturally invalidated and regenerated through the existing cache path. No manual cache migration or project-local cache files are needed; the cache remains under `~/.termagent/repomap-cache/`.

## Upstream adaptation

OpenClaude's pinned repo-map implementation supplied the language family inventory, tag categories, per-file extraction/cache pattern and graph integration. Its actual runtime uses `web-tree-sitter` and `tree-sitter-wasms`; TermAgent adapted the observable extraction intent to its current dependency-free parser fallback rather than adding those runtime packages. OpenCode's current core exposes LSP navigation, document symbols and workspace symbols; these remain the higher-fidelity semantic path when a project has a trusted, installed language server. Aider's repository-map/tag-query approach informed definitions, references and function/type distinction.

Detailed sources and adaptation boundaries: `docs/research/PHASE16D2-OPENCLAUDE-OPENCODE-LANGUAGE-ANALYSIS-ADAPTATION-2026-12-06.md`.

## Verification

- `npm run build`: PASS.
- Phase 16D.1 + 16D.2 focused tests: **21/21 PASS**.
- Combined Phase 2 repository/retrieval, Phase 9 context/performance, Phase 16A.5 LSP evidence and Phase 16D.1/16D.2 run: **78/78 PASS**.
- The 16D.2 regression file is included in the regular `npm test` script.
- No production dependencies were added.

A full `npm test` run was attempted with a 600-second command window. It exceeded that window after 115 tests had reported passing, with no test failure reported before termination; the run is incomplete and is not claimed as a full-suite pass. The focused 78/78 compatibility gate is complete. Large-repository load, multi-module workspace edge cases, and physical Termux/Android CPU/memory/filesystem acceptance remain open.

## Known limitations

- These analyzers are bounded lexical fallbacks. They do not perform full AST parsing, name binding, overload resolution, macro expansion, preprocessor evaluation, type inference or semantic dispatch.
- Complex multiline/nested import grammars and advanced language constructs may be missed.
- Go module resolution currently uses the workspace-root `go.mod`; nested modules and `go.work` workspace catalogs are not yet modeled.
- Rust module resolution covers common `crate`, `self` and `super` paths; macro-generated modules and all nested use-tree combinations are not modeled.
- Java package matching is path-based and may be ambiguous in multi-module repositories with duplicate package/class paths.
- C/C++ include resolution handles quoted workspace includes, not full compiler include-path or preprocessor semantics.
- Vue/Svelte use the JavaScript fallback and do not parse template/style semantics.
- LSP remains the preferred source of semantic correctness where a trusted server is available. The repository analyzer does not start language servers.

Phase 16D.2 is host-complete; it does not complete Phase 16D.
