# Phase 16D.4 — Exploration-aware redundant operation prevention

**Status: host implementation complete.** Physical Termux/Android acceptance and large-repository performance/memory acceptance remain part of the Phase 16D acceptance gate.

## Objective

Use the existing `ExplorationState` and `FileReadStateCache` to stop equivalent exploration work before it repeats filesystem work. Keep this operational suppression separate from Phase 16D.3 retrieval relevance ranking.

## Existing layers retained

- `read_file` continues to use `FileReadStateCache` as the authority for file freshness, complete range coverage, overlap and rehydration. Fully covered non-exact ranges can be skipped; overlapping requests read only uncovered ranges; file-version drift invalidates prior coverage.
- `ExplorationState` continues to record semantic reads, search results, symbols and verification facts. Search observations remain durable checkpoint evidence for retrieval/continuity.
- `ToolLoopGuard` retains exact-call detection and the existing semantic no-progress nudge → constrain → stop ladder. It remains a broader loop-safety mechanism and is not repurposed as a query cache.

## New pre-execution search-page gate

`ExplorationState` now owns bounded, **Agent-run-local** completed and pending search-page records. These maps are deliberately omitted from `snapshot()` and restored state. Previous-turn search observations remain available as retrieval evidence, but never suppress a new search against a potentially changed filesystem.

Before local `grep`, `glob` or `repo_map` reaches `ToolRegistry.execute`, `Agent.runOne()` calls `beginSearchAction()`:

1. Build a canonical query identity from the tool kind, workspace path, pattern/focus selectors and search-affecting options. Output-size controls such as `maxResults` and `tokens` are not part of the semantic query identity.
2. Add the requested offset/page to form the page key.
3. Reserve that page synchronously before execution. A concurrent equivalent request is rejected while the first request is in flight.
4. After a successful result, commit bounded metadata (page, actual limit/token budget, truncation and `nextOffset`). No raw tool output is copied into the cache; the existing tool result remains in the conversation/output store.
5. On a failed or cancelled execution, release the reservation so a legitimate retry can run.

Equivalent completed pages in the current, unchanged Agent run are rejected before `ToolRegistry.execute`. The tool result tells the Agent to reuse the existing result or choose a genuinely different query/path/focus. Pagination remains supported: a different offset is a different page, and a wider first-page request is permitted only when the previous result was truncated. A byte-truncated grep/glob output may be retried with a smaller `maxResults` page.

## Invalidation and race handling

A successful workspace-changing operation invalidates run-local page suppression: write-risk tools, shell-risk tools, successful mutation metadata and provider-hosted calls. The next search is allowed to observe the updated workspace.

Each in-flight reservation carries the current search revision. If a write invalidates the search view while a search is still running, its late completion cannot repopulate the old preflight cache. The actual tool result is still settled normally; only stale suppression state is discarded.

The cache is bounded by the existing exploration search limit (96 records), and is not a new durable store. It does not replace or duplicate `FileReadStateCache`.

## Upstream study and adaptation

OpenClaude's pinned `doomLoop.ts` (`8e33fdbec59106e28fac668a595de96f57bced6f`) hashes the complete tool name/input identity, tracks consecutive identical calls per agent, and blocks repeated calls before execution. Its tool executor calls this guard in `toolExecution.ts`. This is a useful exact-call safety backstop, but it does not express TermAgent's completed search-page state, pagination metadata, workspace mutation invalidation or existing read-coverage semantics.

OpenCode's pinned `grep.ts`, `glob.ts` and `ripgrep.ts` (`8688d2f7d4b706852ffb888705b3fc06b4aed8a1`) keep search bounded, use limit+1 to report truncation, and return explicit `truncated`/continuation information. They do not expose the same freshness-aware exploration state. TermAgent preserves its current bounded filesystem search implementation and adds the pre-execution page gate using existing exploration observations.

## Verification

- New Phase 16D.4 context and Agent regressions: **14/14 PASS** (completed-page suppression, in-flight reservation, parallel duplicate calls, pagination, widening a truncated first page, smaller output retry, grep/glob/repo-map identities, mutation invalidation, late-completion race, and prior-turn restore behavior).
- Existing 13N-A file-read gate, 13N-B evidence progress, 13M-P4 semantic intervention and 13N-C/D integration regressions remain green.
- Combined Phase 16D.1–16D.4, Phase 16A.5 LSP retrieval, read/evidence/loop-guard and Phase 9 performance gate: **98/98 PASS**.
- Phase 14H context continuity/replay group: **31/31 PASS**, including the 10,000-module repository-map scaling fixture.
- TypeScript build: PASS; `node scripts/verify-dist.mjs`: PASS; `npm pack --dry-run --json`: PASS (405 package files, zero production dependencies).
- Final ZIP clean extraction: build and distribution verification PASS; CLI reports version `1.18.0`; generated `dist/` matches the packaged distribution **388/388 files byte-for-byte**; `src/release/targets.mjs` is present and top-level generated `release/` is absent.
- Clean-extraction focused compatibility gate: **119/119 PASS** in the initial fresh extraction. On the final ZIP revision, the Phase 16D.4 context/Agent tests passed separately (**14/14**), and Phase 14H continuity, session-replay and controlled-replay files passed separately (**31/31**). A repeat all-in-one 119-test invocation on the final ZIP revision hit its 300-second limit after printing 116 passing results and no reported failure; the isolated constituent gates completed cleanly.

The configured full repository `npm test` command was attempted with a 600-second process limit. It exceeded that window after printing 106 passing test results and no reported test failures before termination. This is not counted as a full-suite pass. The focused gates above are the completed regression evidence; the full-suite timeout remains an outstanding verification limitation.

## Boundaries and remaining acceptance

- This increment gates `grep`, `glob` and `repo_map`; it leaves arbitrary shell commands outside search deduplication.
- Exact repeated `read_file` requests remain governed by the existing `FileReadStateCache` gate. This increment does not introduce a second read cache.
- This is same-Agent-run suppression only. New user turns and restored checkpoints always permit a fresh search.
- A successful shell-risk action invalidates conservatively even if the shell command was read-only; this avoids incorrectly carrying a search page across an opaque command that may have mutated files.
- Physical Termux/Android acceptance and larger real-world workload latency/memory profiling remain open for Phase 16D overall.
