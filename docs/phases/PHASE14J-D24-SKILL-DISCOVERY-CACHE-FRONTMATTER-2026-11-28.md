# Phase 14J-D24 — Skill discovery, cache correctness, security examples, and frontmatter

**Date:** 2026-11-28  
**Base:** TermAgent 1.18.0, Phase 14J-D23  
**Status:** Complete — implementation, tests, distribution validation, packaging, and clean-extraction rebuild verified

## Scope

D23 delivered direct skill slash-command aliases, command-registry integration, explicit user-vs-model invocation handling, and standalone/daemon skill tool registration. The D23 skill-system audit still identified four areas needing follow-up:

1. Discovery depended too heavily on literal token overlap.
2. Project-local catalog generations could be reused after cache clear/eviction, and file fingerprints could miss same-size rewrites with a restored modification time.
3. Security scanning treated code examples in Markdown as executable intent, producing avoidable hard blocks.
4. Frontmatter parsing did not cover common structured YAML values such as nested maps, sequences, and folded/literal block strings.

D24 adapts upstream design patterns to TermAgent's existing modules; it does not add a second skill runtime or an external runtime dependency.

## Changes

### 1. Intent-aware discovery

`src/skills/discovery.ts` now combines the existing lexical score with descriptor metadata (`keywords`, `tags`, `category`, and `when_to_use`), an expanded bidirectional domain synonym vocabulary, lightweight morphology, and bounded edit-distance typo tolerance. Existing thresholding and bounded result caching remain in place. The default candidate delta was adjusted to preserve relevant PR/security matches while avoiding unrelated low-confidence suggestions.

This is a more tolerant metadata- and vocabulary-aware lexical search. It is **not** vector search, embeddings, or an LLM-based semantic retrieval system; no embedding model or service was added.

### 2. Catalog cache correctness

`src/skills/catalog.ts` now assigns process-wide monotonically increasing catalog revisions rather than project-local counters. Catalog build epochs prevent a cleared in-flight build from publishing an obsolete snapshot. Search cache keys therefore cannot collide with a prior revision when a project cache is cleared or evicted.

Catalog reads refresh the relevant roots and compare stronger file fingerprints including device, inode, size, nanosecond modification time, and nanosecond change time. This detects a same-length file rewrite even when the original modification time is restored. Global skill-root additions and removals are reflected when another project's catalog is refreshed; this is scan/fingerprint-based invalidation, not a background filesystem watcher.

### 3. Context-aware Markdown security examples

`src/skills/security.ts` now tracks Markdown fenced blocks and recognizes clearly documented execution examples. A selected set of execution-example-oriented patterns can be downgraded to warnings when they appear in explanatory/documentation fences. A plain shell fence does not become trusted merely because it is fenced.

Critical findings remain blocking, including prompt overrides, fake role escalation, credential exposure, exfiltration endpoints, safety-bypass instructions, destructive root deletion, and concealed Unicode control content. The contextual exception is deliberately narrow; this does not make arbitrary inline snippets or all fenced code safe.

### 4. Structured frontmatter subset

`src/skills/frontmatter.ts` introduces a dependency-free YAML frontmatter reader. It supports scalar strings/numbers/booleans/null, nested mappings, sequences, sequence-of-mappings, inline flow collections, quoted values, and folded/literal block strings. It handles BOM and CRLF input, anchors the opening/closing delimiters, uses prototype-less mappings, and returns parse warnings for malformed or unsupported constructs.

`src/skills/catalog.ts`, `src/agent/custom.ts`, `src/skills/registry.ts`, and `src/cli/tui/plugin-manager.ts` now consume structured metadata without assuming every value is a string. The custom-command parser preserves the established multiline block-scalar formatting behavior for compatibility.

This is a **frontmatter-focused YAML subset**, not a complete YAML 1.2 implementation. Anchors, aliases, custom tags, and multi-document streams are intentionally unsupported and reported as warnings rather than resolved.

## D23 audit status

| Audit item | D24 status | Notes |
|---|---|---|
| Caller-aware `disable-model-invocation` | Already addressed in D23 | Human slash invocation remains distinct from model/tool loading. |
| `user-invocable` default | Already addressed in D23 | Missing value defaults to user-invocable; explicit `false` hides the user alias. |
| Skill tools registered in session scopes | Already addressed in D23 | Standalone and daemon paths register the skill tools. |
| Semantic discovery gap | Improved, not fully closed | Metadata, synonyms, morphology, and typo tolerance; still lexical, not embedding-based. |
| Global/project cache invalidation | Addressed for catalog refresh paths | Unique revisions, build epochs, and filesystem fingerprints; refresh is scan-based rather than watcher-driven. |
| Security scanner false positives | Partially addressed | Selected execution-example rules downgrade in documented fences; critical rules still block. Broader corpus testing remains useful. |
| Complete YAML frontmatter | Common structures addressed | This is not full YAML 1.2; anchors, aliases, tags, and multi-document streams remain unsupported. |

## Tests and verification

D24-focused serial suite:

```text
76 tests passed, 0 failed
```

Phase 14J provider/integration acceptance suite:

```text
250 tests passed, 0 failed
```

Repository test inventory, run in bounded batches after the monolithic command exceeded the execution window:

```text
130 test files
1,129 tests passed, 0 failed
```

The final discovery morphology adjustment and its regression assertions were followed by a fresh D24-focused run (76/76) and a fresh TypeScript build. The full 130-file batch total was obtained before that narrow discovery-only adjustment; the changed discovery-focused suite was rerun afterward.

Release acceptance:

- `npm run build` — passed.
- `node scripts/verify-dist.mjs` — passed.
- `node dist/index.js --version` — `1.18.0`.
- `npm pack --dry-run --json` — passed; 377 package files, with `dist/index.js` included.
- WebView JavaScript syntax — 8/8 files passed `node --check`.
- Final archive — 1,113 files; excludes top-level `release/`, `.git/`, `node_modules/`, `.termagent/`, and root `RESUME.md`; includes `src/release/targets.mjs`.
- Fresh extraction — TypeScript build and distribution verifier passed; all 360/360 archived `dist/` files were byte-identical after rebuild.

## Files changed

- `src/skills/frontmatter.ts` (new)
- `src/skills/catalog.ts`
- `src/skills/discovery.ts`
- `src/skills/security.ts`
- `src/agent/custom.ts`
- `src/skills/registry.ts`
- `src/cli/tui/plugin-manager.ts`
- `tests/skill-frontmatter-d24.test.mjs` (new)
- `CHANGELOG.md`

## Upstream references

See `docs/research/PHASE14J-D24-OPENCODE-OPENCLAUDE-SKILL-ADAPTATION.md` for the upstream source review and the specific patterns adapted.
