# Phase 14J-D25 — OpenCode and OpenClaude skill-discovery adaptation

**Research date:** 2026-11-28  
**Target:** TermAgent 1.18.0, existing Phase 14J-D24 skill catalog and Agent discovery flow

## OpenClaude

### Compact model-facing listing

Source: <https://github.com/Twigpine/openclaude/blob/12651f7aa2ac8a2be2b888dc7c83aadaafc5dc30/src/tools/SkillTool/prompt.ts>

The SkillTool prompt constructs a compact list of skill names and descriptions. It adds `whenToUse` to the description when present, caps each entry at 250 characters, and applies a total character budget derived from 1% of the context window, with an 8,000-character maximum. When the listing exceeds its budget, it trims non-bundled descriptions or falls back to names rather than sending full skill bodies.

The source comments explicitly state that the listing is for discovery and the Skill tool loads full content on invocation.

Source: <https://github.com/Twigpine/openclaude/blob/12651f7aa2ac8a2be2b888dc7c83aadaafc5dc30/src/skills/loadSkillsDir.ts>

The loader parses metadata such as description, `when_to_use`, `disable-model-invocation`, `user-invocable`, and allowed tools into a shared command descriptor. Invocation later resolves the skill's directory and prepares its complete Markdown content.

### TermAgent adaptation

D25 adds the missing `when_to_use` context to TermAgent's model-facing descriptor summary and keeps the complete eligible catalogue available after the first lexical discovery pass. It uses the existing 5,000-character skill summary budget and existing skill tool rather than adding a second listing/runtime subsystem.

## OpenCode

### Description-first discovery and exact-ID loading

Source: <https://github.com/anomalyco/opencode/blob/59af60fbf44b6144e1c2e1051e7f8fd576c8d8d9/services/site/src/docs/content/skills.mdx>

The documentation says OpenCode advertises a skill when it is relevant, using its description, and the agent loads its instructions with the `skill` tool rather than inserting every skill body into every prompt. Its loading flow requires the exact skill ID, checks skill permission, loads the Markdown body, and supplies the base directory plus a sample of supporting paths.

Source: <https://github.com/anomalyco/opencode/blob/dev/packages/core/src/skill.ts>

The skill service keeps catalog metadata and content separate, supports lazy content loading, validates skill-relative paths, and prepares model output with base-directory context and a bounded sample of sibling files.

### TermAgent adaptation

D25 retains TermAgent's existing descriptor catalog, permission filtering, `skill` invocation tool, and bounded supporting-file output. It makes sure the model receives the descriptions before it must select an exact ID. Ranked lexical matches are an ordering hint; they are not an allowlist of what the model may consider.

## Decision

No embedding-based semantic search is added. The upstream code reviewed here demonstrates compact descriptor advertisement followed by deferred loading; it does not establish an embedding-based skill retrieval implementation to port. TermAgent therefore improves the existing deterministic search and model-facing descriptions only.
