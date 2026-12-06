# Phase 16D.1 upstream research and adaptation notes

## OpenClaude

Inspected the repository-map implementation at `8e33fdbec59106e28fac668a595de96f57bced6f`, especially:

- `docs/repo-map.md`
- `src/context/repoMap/gitFiles.ts`
- `src/context/repoMap/symbolExtractor.ts`
- `src/context/repoMap/graph.ts`
- `src/context/repoMap/pagerank.ts`
- `src/context/repoMap/cache.ts`
- `src/context/repoMap/index.ts`

The upstream flow enumerates tracked/untracked non-ignored files, extracts definition/reference tags, builds a directed graph weighted by symbol specificity/document frequency, ranks files using PageRank, and renders signatures within a token budget. It caches parsed tags per file using mtime and size and persists a rendered-map cache. The docs describe Tree-sitter WASM coverage for TypeScript, JavaScript, Python, Go, Rust, Java, C and C++.

TermAgent retained its existing lexical analyzer and weighted repository graph rather than importing OpenClaude's `web-tree-sitter`, grammars, graphology, or WASM runtime. The adaptation adds content-addressed analysis reuse, graph snapshots, and dependency-aware invalidation to the existing JSON cache. Parser/language parity remains a later 16D increment.

## Continue

Inspected the indexing design and refresh implementation at `5522c6f44ca0ac3528b37244818fbfa39b5af470`:

- `core/indexing/README.md`
- `core/indexing/refreshIndex.ts`

Continue separates a workspace/branch catalog from a global artifact cache. Its cache key is a hash of file contents, allowing an artifact to be reused when the same bytes reappear in another branch. It uses timestamps to cheaply find candidate changes, then calculates content hashes when needed. It marks work complete only as index updates commit their results.

TermAgent adopts the content identity principle but keeps a single per-workspace JSON cache and its current analyzer. The artifact key includes the analyzer version and extension in addition to the SHA-256 content hash, preventing cross-language or cross-analyzer collisions.

## Aider

Inspected `aider/repomap.py`. Its repository map extracts definition and reference tags, caches tag extraction, builds a directed reference graph, applies PageRank with personalization for files already in the conversation and user-mentioned identifiers, and limits the rendered map by a model token budget. It uses tree-sitter/grep-ast, Pygments, NetworkX, and diskcache; those dependencies were not adopted.

## OpenCode

Searched the inspected OpenCode source for a standalone repository-map/index implementation. No directly corresponding subsystem was identified in the inspected results. OpenCode's existing LSP service is relevant to language-server semantic operations, but it is not treated as the source for this content-addressed repository graph.

## TermAgent design decisions

1. Keep `src/context/repository.ts` and `src/context/symbols.ts` as the canonical repository-map and analysis path.
2. Keep the metadata fast path, then use SHA-256 content identity when file metadata changes.
3. Reuse analysis by `(analyzer version, extension, content hash)`, not by path.
4. Persist graph paths, fingerprints, weighted edges and ranks with a schema version.
5. Recompute only affected outgoing edges for changed sources, changed targets, changed import resolutions, and files impacted by identifier document-frequency changes.
6. Recompute structural ranks from the updated graph and compare against a clean rebuild in tests.
7. Bound artifact count/bytes, file analysis size and graph edge count. Keep the runtime dependency-free and avoid large parser WASM bundles in this increment.
