# Phase 16D.3 — OpenClaude/OpenCode retrieval research and adaptation

This note records the upstream code actually inspected for the retrieval evidence-fusion increment. It distinguishes upstream mechanisms from TermAgent's own fusion design; neither inspected project provides the exact weighted multi-family retrieval pipeline implemented here.

## OpenClaude — structural repository map

Pinned revision: `8e33fdbec59106e28fac668a595de96f57bced6f`.

Inspected:

- `docs/repo-map.md`
- `src/context/repoMap/gitFiles.ts`
- `src/context/repoMap/symbolExtractor.ts`
- `src/context/repoMap/queries.ts`
- `src/context/repoMap/graph.ts`
- `src/context/repoMap/pagerank.ts`
- `src/context/repoMap/index.ts`
- `src/context/repoMap/cache.ts`
- `src/context/repoMap/renderer.ts`
- `src/context/repoMap/types.ts`

The upstream map enumerates tracked and untracked, non-ignored source files; extracts definition/reference tags with Tree-sitter queries; builds a directed file graph weighted by reference frequency and inverse document frequency; applies PageRank; and renders signatures under a token budget. It caches per-file tags and rendered maps on disk. The inspected cache uses path plus mtime/size fingerprints, while TermAgent's preceding 16D.1 work already advanced the existing local cache to content-hash identities and incrementally invalidated graph persistence.

OpenClaude's repository map is a structural candidate/ranking source, not a complete replacement for lexical search or a durable record of what the Agent inspected in a prior turn. TermAgent therefore uses the existing local structural rank and dependency graph as two separate retrieval evidence families rather than copying the RepoMap service or adding Tree-Sitter dependencies.

## OpenCode — bounded lexical/search tool primitives

Inspected commit: `8688d2f7d4b706852ffb888705b3fc06b4aed8a1`.

Inspected:

- `packages/core/src/tool/plugin/grep.ts`
- `packages/core/src/tool/plugin/glob.ts`
- `packages/core/src/ripgrep.ts`
- `packages/core/src/tool/search.ts`
- `packages/core/src/tool/read-filesystem.ts`
- `packages/core/src/session/context.ts`
- Current CLI documentation listing `opencode debug lsp diagnostics`, `symbols`, and `document-symbols` inspection commands.

OpenCode keeps the process-oriented ripgrep adapter separate from tool permissions, result formatting and model-visible output. Its search helper bounds execution with a timeout and requests one item beyond the limit so truncation can be reported without repeating the search. Grep and glob have distinct typed outputs; read operations use bounded line/byte pages. These boundaries informed TermAgent's treatment of lexical match paths/line numbers as one source of evidence and the rule that evidence fusion must remain inside the existing bounded retrieval budget.

The inspected OpenCode tree did not expose a matching standalone repository-map evidence-fusion implementation at these paths. OpenCode's LSP diagnostic and symbol inspection capabilities are related semantic facilities, but TermAgent's LSP observations continue to come from its own existing trusted 16A.5 coordinator. No OpenCode behavior is claimed for TermAgent's prior-session evidence weighting.

## TermAgent adaptation

TermAgent adapts the upstream ideas through its existing `RepositoryMap`, `ExplorationStateSnapshot`, `EvidenceLedger`, LSP document coordinator and context checkpoint. The weighted RRF mechanism, weights, previous-session freshness checks and dependency-neighbor expansion are TermAgent-specific design decisions, not copied upstream algorithms.

The resulting ranking keeps evidence categories distinct:

- lexical body/path matches;
- repository-analyzer symbol matches;
- already-observed LSP symbols/navigation;
- fresh prior-session reads/searches/symbols/mutations;
- dependency/reference-graph neighbors;
- structural rank as a bounded secondary signal.

Prior read evidence is matched against canonical workspace identity and current file identity. Prior mutation evidence requires the recorded after-hash to equal the current file content hash. Prior search evidence must overlap the new query. Out-of-root paths and other-workspace session state are ignored. Diagnostics are attached only to otherwise-selected files and remain advisory.

The terminal and server use the same projection helper to extract only exploration and path/hash mutation records from the latest durable machine-state checkpoint. No new store, dependency, vector index, permission, LSP process launch or tool-suppression behavior was added.

## References

- OpenClaude repo-map guide: `https://github.com/Twigpine/openclaude/blob/8e33fdbec59106e28fac668a595de96f57bced6f/docs/repo-map.md`
- OpenClaude graph: `https://github.com/Twigpine/openclaude/blob/8e33fdbec59106e28fac668a595de96f57bced6f/src/context/repoMap/graph.ts`
- OpenClaude repository-map index: `https://github.com/Twigpine/openclaude/blob/8e33fdbec59106e28fac668a595de96f57bced6f/src/context/repoMap/index.ts`
- OpenClaude cache: `https://github.com/Twigpine/openclaude/blob/8e33fdbec59106e28fac668a595de96f57bced6f/src/context/repoMap/cache.ts`
- OpenCode grep: `https://github.com/anomalyco/opencode/blob/8688d2f7d4b706852ffb888705b3fc06b4aed8a1/packages/core/src/tool/plugin/grep.ts`
- OpenCode glob: `https://github.com/anomalyco/opencode/blob/8688d2f7d4b706852ffb888705b3fc06b4aed8a1/packages/core/src/tool/plugin/glob.ts`
- OpenCode ripgrep adapter: `https://github.com/anomalyco/opencode/blob/8688d2f7d4b706852ffb888705b3fc06b4aed8a1/packages/core/src/ripgrep.ts`
- OpenCode bounded search helper: `https://github.com/anomalyco/opencode/blob/8688d2f7d4b706852ffb888705b3fc06b4aed8a1/packages/core/src/tool/search.ts`
- OpenCode filesystem reads: `https://github.com/anomalyco/opencode/blob/8688d2f7d4b706852ffb888705b3fc06b4aed8a1/packages/core/src/tool/read-filesystem.ts`
