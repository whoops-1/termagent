# Phase 16D.4 — OpenCode/OpenClaude exploration and deduplication research

## OpenClaude: exact repeated-call doom-loop guard

Pinned revision: `8e33fdbec59106e28fac668a595de96f57bced6f`

Inspected:

- `src/utils/doomLoop.ts`
- `src/services/tools/toolExecution.ts`

`doomLoop.ts` computes a SHA-256 digest over the full serialized tool input plus tool name. State is keyed per agent, tracks consecutive identical calls, and blocks once its configurable threshold is reached (default 3). The executor invokes `checkDoomLoop()` before dispatching the tool. A non-blocked call or successful result clears the consecutive-block latch; repeated actual guard blocks can eventually terminate the turn. The source comments explain why a prefix-truncated signature was unsafe: distinct writes with a shared long prefix could be falsely treated as identical.

Adaptation: retain TermAgent's existing `ToolLoopGuard` exact-call backstop and semantic no-progress ladder. Phase 16D.4 does not replace these mechanisms or adopt a generic “same tool input forever” rule. Instead, it adds a narrower semantic key for a completed search page within one Agent run. That key intentionally ignores cosmetic output limits while preserving search-affecting fields, uses a separate page offset, and is invalidated after successful workspace-changing operations.

Source links:

- https://github.com/Twigpine/openclaude/blob/8e33fdbec59106e28fac668a595de96f57bced6f/src/utils/doomLoop.ts
- https://github.com/Twigpine/openclaude/blob/8e33fdbec59106e28fac668a595de96f57bced6f/src/services/tools/toolExecution.ts

## OpenCode: bounded filesystem search contracts

Pinned revision: `8688d2f7d4b706852ffb888705b3fc06b4aed8a1`

Inspected:

- `packages/core/src/tool/plugin/grep.ts`
- `packages/core/src/tool/plugin/glob.ts`
- `packages/core/src/ripgrep.ts`
- `packages/core/src/tool/search.ts`

The grep/glob tool wrappers expose bounded search with explicit limits and truncation indicators. `ToolSearch.bounded()` requests one item beyond the visible limit to determine whether more results exist and reports a timeout with a request to narrow the query. The ripgrep service normalizes filesystem result paths and bounds search output. These interfaces establish that pagination/truncation is part of the search contract, not incidental presentation text.

Adaptation: TermAgent's builtin grep/glob already returns `offset`, `limit`, `truncated` and `nextOffset`; the Phase 16D.4 page key includes offset, so the next page remains executable. A larger first-page limit is allowed only when the previous page was truncated. When the rendered grep/glob output was byte-clipped despite an otherwise complete result, a narrower `maxResults` retry remains valid. `repo_map` permits a larger token budget only when its prior output was truncated.

Source links:

- https://github.com/anomalyco/opencode/blob/8688d2f7d4b706852ffb888705b3fc06b4aed8a1/packages/core/src/tool/plugin/grep.ts
- https://github.com/anomalyco/opencode/blob/8688d2f7d4b706852ffb888705b3fc06b4aed8a1/packages/core/src/tool/plugin/glob.ts
- https://github.com/anomalyco/opencode/blob/8688d2f7d4b706852ffb888705b3fc06b4aed8a1/packages/core/src/ripgrep.ts
- https://github.com/anomalyco/opencode/blob/8688d2f7d4b706852ffb888705b3fc06b4aed8a1/packages/core/src/tool/search.ts

## What was not copied

Neither inspected upstream implementation supplied TermAgent's existing `FileReadStateCache`, durable `ExplorationState`, bounded semantic read ranges, cross-turn checkpoint reconstruction or freshness-aware search observation contract. We therefore did not add a generic filesystem read cache, a second exploration store, SQLite, new runtime dependency, or permanent cross-turn search suppression.

The final design composes the already-implemented TermAgent layers:

1. `FileReadStateCache` remains the read freshness/coverage authority.
2. `ExplorationState` remains the semantic evidence/checkpoint projection.
3. `ToolLoopGuard` remains the exact-call and no-progress safety layer.
4. A small ephemeral search-page reservation/completion map prevents equivalent local grep/glob/repo-map pages from reaching filesystem execution twice within one unchanged Agent run.

Successful write/shell/provider-hosted operations invalidate that map. A monotonically increasing in-memory revision prevents a search that completes after invalidation from repopulating a stale suppression record. No raw search output is copied into the new map; completed tool output remains in the existing session/tool-output path.
