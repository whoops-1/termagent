# Phase 16D.1 — Content-addressed repository analysis and incremental graph persistence

**Status:** Host implementation complete; this is an increment of Phase 16D, not completion of the full structural-repository-intelligence phase.

## Scope

Phase 16D.1 strengthens the existing `src/context/repository.ts` repository map. It does not introduce a second indexer, new runtime dependencies, SQLite, or a new parser. The existing `analyzeSource`, repository inventory, import resolver, structural ranker, token-budgeted renderer, and retrieval integration remain the foundation.

## Implementation

### Content-addressed analysis cache

- The repository cache schema is now version 4.
- Analyzed file bytes receive a SHA-256 content hash.
- Parsed-analysis artifacts are keyed by SHA-256 over an analyzer-version marker, normalized file extension, and content hash. The file path is deliberately excluded so identical source content can reuse an analysis artifact at another path.
- The cached analysis is rebound to the current relative path before it enters the workspace file catalog.
- Metadata checks remain the inexpensive unchanged-file fast path. A changed metadata fingerprint triggers a content read/hash; identical bytes reuse the content-addressed artifact rather than reparsing.
- Analysis artifacts are bounded to 2,500 entries and 20 MiB. Files over 2 MB remain outside the parser budget and do not cause unbounded reads.

### Persisted dependency/reference graph

- A versioned graph snapshot stores workspace revision, indexed paths, file fingerprints, weighted edges, and structural ranks in the existing workspace cache file.
- An exact workspace revision reuses the persisted graph and ranks.
- Changed/new files rebuild their outgoing edges; deleted paths and changed targets invalidate inbound edges.
- Imports are resolved against both the previous and current path catalogs, so adding a previously missing target or moving a dependency invalidates importers whose resolution changes.
- Since edge weights include identifier document-frequency weighting, changed reference-name membership triggers recomputation for all files mentioning the affected identifiers. This prevents edge weights from mixing graph revisions.
- PageRank-style structural ranks are recomputed from the updated edge set.
- Invalid or malformed cached analyses and graph snapshots fail closed and are rebuilt.

### Runtime and API compatibility

- Existing `buildRepositoryMap`, `formatRepositoryMap`, and `invalidateRepositoryCache` APIs remain in place.
- Repository map output retains the existing file inventory, symbols, imports, git status, summary, and token budget.
- Cache reporting now distinguishes metadata reuse, content-hash artifact reuse, parsing misses, and graph reuse/incremental rebuild/full rebuild.
- No production dependency was added.

## Upstream adaptation

- OpenClaude's pinned repository-map implementation provided the closest end-to-end reference for file enumeration, per-file symbol/reference extraction, IDF-weighted dependency graph construction, PageRank ranking, token-bounded rendering, and cache versioning. Its cache fingerprint is based on mtime/size; TermAgent retains that fast path but adds content-addressed artifacts and precise graph invalidation.
- Continue's indexing implementation informed the content-addressed artifact key and separation between a per-workspace catalog and reusable content-hash artifacts.
- Aider's repo map informed definition/reference graph ranking and the importance of a strict context/token budget. Its Python/tree-sitter dependencies were not copied.
- No standalone equivalent repository-map subsystem was identified in the inspected OpenCode source tree. OpenCode's LSP service remains relevant to semantic navigation and is not represented as the source of this graph-cache implementation.

References:

- OpenClaude repo-map documentation: <https://github.com/Twigpine/openclaude/blob/8e33fdbec59106e28fac668a595de96f57bced6f/docs/repo-map.md>
- OpenClaude repo-map cache: <https://github.com/Twigpine/openclaude/blob/8e33fdbec59106e28fac668a595de96f57bced6f/src/context/repoMap/cache.ts>
- OpenClaude graph/index: <https://github.com/Twigpine/openclaude/tree/8e33fdbec59106e28fac668a595de96f57bced6f/src/context/repoMap>
- Continue indexing design: <https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/indexing/README.md>
- Continue refresh/index cache: <https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/indexing/refreshIndex.ts>
- Aider repository map: <https://github.com/Aider-AI/aider/blob/main/aider/repomap.py>

## Verification

- `npm run build` — PASS.
- The Phase 16D.1 regression file is included in the regular `npm test` command and runs before the longer repository suite.
- `node --test tests/context/phase16d1-content-hash-graph.test.mjs` — **11/11 PASS**.
- Combined targeted run `node --test tests/context/phase16d1-content-hash-graph.test.mjs tests/phase2-context.test.mjs tests/context/phase16a5-lsp-retrieval.test.mjs` — **56/56 PASS** after the final differential regression and cache-validation hardening.
- Coverage includes content hash persistence, identical-content reuse across paths, same-bytes metadata changes, changed/added/deleted/moved paths, unresolved-import resolution, identifier document-frequency invalidation, malformed cache rejection, and incremental-vs-clean-rebuild graph/rank equivalence.
- `npm test` was attempted but exceeded the 240-second execution window while still running; no test failure had been emitted before termination. It is not recorded as a full-suite pass.

## Remaining Phase 16D work

- Expand language coverage and improve parser/lexical fallback quality.
- Fuse lexical, structural, symbol, and recent-session evidence more comprehensively.
- Use exploration state to avoid redundant reads/searches.
- Conduct larger-repository and physical Termux/Android performance/memory validation.
