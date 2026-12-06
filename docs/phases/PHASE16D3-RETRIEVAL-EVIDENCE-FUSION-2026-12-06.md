# Phase 16D.3 — Retrieval evidence fusion

## Status

Host implementation complete. The new retrieval fusion path is integrated into both the standalone terminal and daemon/API runtime. Large-repository evidence-fusion profiling and physical Termux/Android acceptance remain open.

## Existing architecture retained

This increment extends the existing `src/context/retrieval.ts` path. It does not introduce a second repository index, vector database, session evidence store, or retrieval service. It consumes:

- The existing `RepositoryMap` file inventory, cached symbols, import/reference edges and structural ranks from `src/context/repository.ts`.
- Bounded ripgrep body matches from the existing lexical search.
- The current analyzer's definition symbols.
- Already-observed, in-scope LSP symbols and navigation from the 16A.5 document coordinator.
- Previous-turn `ExplorationStateSnapshot` and file mutation evidence from the existing durable context checkpoint.
- Explicit caller-provided file and symbol focus.

## Fusion model

Each evidence family contributes an independently ranked result list. TermAgent uses weighted reciprocal-rank fusion with `k = 60`:

`score(file) += familyWeight / (60 + rank(file) + 1)`

Current family weights are:

| Evidence family | Weight | Meaning |
|---|---:|---|
| Lexical | 1.00 | File-path match or bounded ripgrep body match |
| Static symbol | 1.18 | Definition extracted by the existing repository analyzer |
| Observed LSP | 1.35 | Already-observed LSP symbol or navigation result |
| Recent session | 1.05 | Fresh prior read, query-matching search result, current path-scoped symbol or current mutation |
| Dependency graph | 0.58 | One-hop dependency/reference neighbor of a strong direct candidate |
| Structural rank | 0.28 | Existing repository structural importance, used only to refine an independently supported candidate |

The family lists are sorted deterministically by their within-family score and path. Explicit `focusFiles`/`focusSymbols` retain a separate direct boost and are not mislabeled as recent-session evidence.

Structural rank is deliberately not a standalone candidate generator. A source file is not retrieved merely because it is a source file or has a high structural rank. A direct lexical, symbol, LSP, session or explicit-focus signal must first support the candidate. This removes the old generic source-file baseline that could return unrelated files for a query with no matches.

The dependency graph expands only a bounded one-hop neighborhood around the strongest direct candidates. Graph evidence remains distinct from lexical or symbol evidence so a dependency is visible as a related file rather than falsely described as a direct text match.

## Previous-session evidence

Both `src/cli/repl.ts` and `src/server/runtime.ts` load the latest durable context checkpoint before a new provider request. They pass only the existing exploration snapshot and path/hash mutation records through `retrievalSessionEvidenceFromMachineState()`.

The projection helper rejects malformed or incomplete machine-state shapes and ignores unrelated checkpoint fields. The retrieval layer then applies the following rules:

- The recorded exploration workspace must resolve to the same canonical root as the active repository.
- Previous read observations are used only when the recorded file identity still matches current content hash, or the available mtime/size fallback.
- Recent read line ranges can center a retrieved excerpt around the already-inspected area; this improves continuity but does not suppress the Agent's ability to read the file again.
- A previous grep/glob/repository-map result contributes only when its recorded query/path/include terms meaningfully overlap the new prompt.
- Path-scoped symbol observations require a matching current file identity.
- A previous mutation contributes only when its recorded `afterHash` matches the current repository-map content hash.
- Every evidence path is canonicalized and rejected if it resolves outside the active workspace.

This is relevance evidence only. It is not a permission, a claim that the current request has already been completed, or a command to skip reads/searches. The operation-avoidance behavior is reserved for Phase 16D.4.

## LSP diagnostics boundary

LSP symbols and navigation can influence retrieval ranking. Cached diagnostics do not create candidates or raise a file's score; they are attached only to files selected by other evidence and remain labeled advisory, with an explicit reminder to re-check after edits. Retrieval does not launch language servers.

## Regression coverage

`tests/context/phase16d3-evidence-fusion.test.mjs` covers:

1. Recent reads and prior line-range excerpt centering.
2. Query-matching prior search results.
3. Current path-scoped session symbols and line hints.
4. Current content-hash-matching mutations.
5. Stale read and mutation rejection after file changes.
6. Dependency-neighbor evidence as a distinct family.
7. Cross-workspace evidence rejection.
8. Deterministic ranking independent of repository file/edge ordering.
9. Content-only lexical matches without a filename/symbol match.
10. No unrelated source-file selection from a structural baseline.
11. Stale/missing path-scoped symbol identity rejection.
12. Explicit focus not being mislabeled as session evidence.
13. Safe projection of only exploration and path/hash mutation data from machine state.

## Verification

- `npm run build`: PASS.
- Phase 16D.3 focused tests: **13/13 PASS**.
- Combined Phase 16D.1 + 16D.2 + 16D.3 + Phase 16A.5 LSP retrieval + Phase 2 context/retrieval: **79/79 PASS** after the final checkpoint-projection helper refactor.
- Daemon/server, checkpoint, session continuity and repository-scale compatibility group: **32/32 PASS** after the final checkpoint-projection helper refactor.
- A later oversized combined test invocation exceeded its 300-second process window after printing 120 passing test results and no failure. That invocation is incomplete and is not counted as a full-suite pass.

No production dependency was added. The full repository `npm test` gate is not claimed as passed.

## Remaining acceptance

- Profile evidence fusion cold/warm query latency, memory and output quality on large real-world repositories, beyond the existing 10,000-module repository-map compatibility fixture.
- Repeat the focused and performance gates on physical Termux/Android.
- Phase 16D.4 remains separate: use exploration evidence to avoid redundant reads/searches, without allowing stale or incomplete evidence to suppress necessary inspection.
