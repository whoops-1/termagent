# Phase 14J-D24 — OpenCode and OpenClaude skill-system adaptation notes

**Research date:** 2026-11-28  
**Target:** TermAgent 1.18.0, existing Phase 14J skill catalog, custom command registry, and security scanner

## Research method

Reviewed upstream repository source files through GitHub's repository-file interface. The implementation choices below are adaptations of observed source patterns, not a claim that TermAgent copied either upstream runtime wholesale. Upstream default branches can change, so these URLs identify the source locations reviewed rather than immutable release contracts.

## OpenCode

### Skill descriptor and content separation

Source: <https://github.com/anomalyco/opencode/blob/dev/packages/core/src/skill.ts>

The skill service holds skill metadata separately from lazily loaded content. Its preparation path includes the skill's base directory in the model-facing output and explains that relative paths are resolved against that directory. For on-disk `SKILL.md` entries, it samples the sibling file list and applies path validation before treating a relative path as a skill file.

**TermAgent adaptation:** D23 already established skill descriptors, deferred skill loading, command-registry aliases, and base-directory-aware invocation. D24 keeps this separation and enriches catalog metadata for discovery rather than flattening all content into the search index. It does not port OpenCode's Effect service architecture.

### Safe relative paths and remote skill download lifecycle

Source: <https://github.com/anomalyco/opencode/blob/dev/packages/core/src/skill/discovery.ts>

The discovery module validates individual path segments and complete relative paths, rejecting traversal, absolute paths, URL-like values, query/fragment characters, and invalid decoded segments. Remote index downloads use bounded concurrency. Versioned refreshes stage files in a temporary location, verify that the required skill entry exists, and replace the cached directory through a rename sequence with rollback on failure.

**TermAgent adaptation:** D24 does not add a remote skills registry or downloader. The transferable point for this increment was to preserve strict path and metadata boundaries while improving local catalog refresh correctness. The local catalog uses monotonic revisions, build epochs, and filesystem fingerprints. Remote index transport, staging, rollback, and version pinning remain outside this increment.

## OpenClaude

### Skill loading and frontmatter metadata

Source: <https://github.com/Twigpine/openclaude/blob/main/src/skills/loadSkillsDir.ts>

The loader parses skill fields such as `user-invocable`, `disable-model-invocation`, `allowed-tools`, `argument-hint`, and argument names into a common command descriptor. Missing `user-invocable` defaults to true in the reviewed source. Skill invocation retains the skill directory as its base directory and substitutes command arguments before returning the prompt content.

**TermAgent adaptation:** D23 already adapted the common descriptor and direct slash-command registration semantics. D24 preserves that registry integration and extends catalog extraction to structured metadata fields (`keywords`, `tags`, `category`, and `when_to_use`) without changing the slash invocation contract.

### Frontmatter parsing

Source: <https://github.com/Twigpine/openclaude/blob/main/src/utils/frontmatterParser.ts>

The parser extracts frontmatter only from a properly delimited leading block, parses the YAML mapping, and retries selected malformed unquoted-value cases after quoting problematic values. Its metadata model allows list-valued fields, and its validation helpers normalize/coerce fields according to their intended type. It also logs parsing failures with source context rather than silently treating malformed YAML as valid metadata.

YAML wrapper source: <https://github.com/Twigpine/openclaude/blob/main/src/utils/yaml.ts>

The reviewed wrapper uses Bun's YAML implementation when available and otherwise loads the `yaml` package. That is a complete-parser strategy rather than a hand-rolled YAML grammar.

**TermAgent adaptation:** TermAgent's dependency-free runtime constraint makes adding a third-party YAML package undesirable for this increment. D24 adds a deliberately bounded frontmatter parser supporting common YAML structures needed by skill/command metadata: nested mappings, sequences, sequence-of-mappings, inline collections, scalars, and folded/literal blocks. It handles BOM/CRLF and safe prototype-less mappings. It emits warnings for unsupported anchors, aliases, custom tags, and multi-document streams. This should not be represented as full YAML 1.2 parity with OpenClaude's package-backed parser.

## D24 implementation decisions

1. **Discovery:** Avoid embeddings because neither the existing TermAgent architecture nor the reviewed OpenCode skill service established an embedding-based local skill retrieval implementation to port. Instead improve the current lexical index with metadata fields, domain synonyms, morphology, and bounded edit-distance tolerance. This is intentionally deterministic, offline, and dependency-free.
2. **Cache invalidation:** Use unique process-wide snapshot revisions and build epochs so clearing a catalog cannot reuse a previously issued search cache key. Strengthen filesystem fingerprints with identity and high-resolution timestamps; refresh is scan-based, not event-watcher-based.
3. **Security scanning:** Interpret selected execution-oriented patterns in Markdown context. Clear documentation/example fences can change selected findings to warnings, but fences do not neutralize role escalation, prompt override, secrets, exfiltration, destructive root deletion, or safety-bypass findings.
4. **YAML:** Prefer an explicit supported subset over silently misparsing rich YAML. Unsupported syntax becomes a warning. Custom command block-scalar output is normalized to preserve existing behavior.

## Boundaries and future work

- True semantic/vector retrieval remains a separate future feature. It would require a model/provider policy, embedding lifecycle, cache versioning, offline behavior, latency budget, and fallback design; D24 does not simulate it with vague scoring.
- Filesystem watcher integration is not part of D24. The catalog detects changes when refreshed by scanning roots and comparing fingerprints.
- Security scanner behavior should continue to be tested against real skill corpora. D24 narrows selected false positives but intentionally does not relax critical rules.
- If full YAML compatibility becomes a requirement, it should be an explicit dependency/runtime decision with package-size and deployment implications rather than silently extending this subset indefinitely.
