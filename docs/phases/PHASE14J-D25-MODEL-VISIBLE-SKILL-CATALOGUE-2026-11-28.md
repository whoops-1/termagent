# Phase 14J-D25 — Model-visible skill catalogue and lightweight discovery

**Date:** 2026-11-28  
**Base:** TermAgent 1.18.0, Phase 14J-D24  
**Status:** Complete — implementation, focused regression suites, package acceptance, and fresh-extraction rebuild verified

## Scope

D24 improved the deterministic lexical matcher, but the Agent still replaced its initial full descriptor listing with only the first query's lexical matches. That meant a skill whose description used different wording could be hidden from the model before it had a chance to inspect the description. D25 fixes this mismatch without introducing embeddings, a second retrieval service, new dependencies, or a new invocation path.

## Changes

### 1. Keep the full eligible catalogue visible

`discoverSkills()` now returns both the ranked search results and the complete descriptor snapshot from the same catalog load. The Agent uses the ranked hits to order the model-facing listing, then retains all other eligible skill descriptions behind them.

This means lexical search improves ordering rather than deciding which skills the model is allowed to consider. Skills marked `disable-model-invocation` and skills blocked by the existing security scanner remain excluded from the model-facing list. The descriptor budget remains bounded; when the list cannot fit, the listing says that entries were omitted and directs the model to `search_skills` for more candidates.

### 2. Make descriptions more useful to the model

The compact descriptor listing now includes `when_to_use` guidance when it adds information beyond the description. Likely matches are placed first, with remaining descriptors sorted deterministically by ID. Full `SKILL.md` bodies are still not included in the listing.

The system prompt now explicitly tells the model that these are descriptors, asks it to read the description and use guidance, and directs it to call the existing `skill` tool with the exact ID when a skill applies. The full instructions are loaded only by that tool.

### 3. Small deterministic ranking improvements

- Give curated `keywords`/`tags` and `when_to_use` terms more weight than generic description text.
- Split common identifier forms such as `editFile`, `HTTPServer`, and `task42` into searchable tokens.
- Add a small set of common frontend, backend, terminal, and observability vocabulary aliases.
- Keep the existing threshold, bounded typo tolerance, bounded search-result cache, and dependency-free design.

No embeddings, external service, local model, persistent vector index, filesystem watcher, or additional ranking subsystem was added.

## Upstream adaptation

D25 follows the observed OpenClaude/OpenCode pattern: advertise compact descriptions and usage guidance to the model, defer full skill content until invocation, and keep the invocation identifier exact. TermAgent's lexical matcher is retained as an ordering hint and as the `search_skills` tool's retrieval mechanism; it no longer hides every non-matching descriptor from the Agent.

See `docs/research/PHASE14J-D25-OPENCODE-OPENCLAUDE-SKILL-DISCOVERY.md` for the source review.

## Verification

- `npm run build` — passed.
- `node scripts/verify-dist.mjs` — passed; `node dist/index.js --version` — `1.18.0`.
- `npm pack --dry-run --json` — passed; 377 package files.
- WebView JavaScript syntax — 7/7 files passed `node --check`.
- Fresh ZIP extraction — build and distribution verification passed; all archived `dist/` files were byte-identical after rebuild.
- Phase archive excludes top-level `release/`, `.git/`, `node_modules/`, `.termagent/`, and root `RESUME.md`; `src/release/targets.mjs` is retained.
- Skill-system suite (`skill-catalog-phase3`, `skill-commands-d23`, `skill-discovery-phase4`, `skill-frontmatter-d24`, `skill-registry-phase10`, and `skills`) — **66/66 passed**.
- `tests/agent.test.mjs` — **24/24 passed**.
- A monolithic `npm test` run exceeded the 240-second command window after reporting 62 passing subtests; it did not complete the full 130-file inventory. The affected skill and Agent suites were rerun separately and passed. This is not reported as a full-repository test pass.

## Files changed

- `src/skills/catalog.ts`
- `src/skills/discovery.ts`
- `src/agent/agent.ts`
- `tests/skill-discovery-phase4.test.mjs`
- `tests/skill-frontmatter-d24.test.mjs`
- `CHANGELOG.md`
