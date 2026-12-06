# Phase 14J-D23 — Upstream skill/command adaptation research

**Research date:** 2026-11-27

## Sources inspected

### OpenCode

- Skills documentation: `https://opencode.ai/docs/skills/`
- Skills discovery and command construction source: `https://github.com/anomalyco/opencode/tree/dev/packages/opencode/src/skill`
- Command registry and slash command handling: `https://github.com/anomalyco/opencode/tree/dev/packages/opencode/src/command`

Relevant observed behavior:

- Discovered skills are exposed as slash commands using their skill name (`/<skill-name>`).
- Skill text acts as the command prompt/template.
- Explicitly defined commands take precedence over generated skill aliases with the same name.
- Discovery uses multiple project/global roots, with nearer project definitions preferred.

### OpenClaude

- Skill directory loader: `https://github.com/Twigpine/openclaude/blob/main/src/skills/loadSkillsDir.ts`
- Argument substitution: `https://github.com/Twigpine/openclaude/blob/main/src/skills/argumentSubstitution.ts`
- Skill frontmatter and command loading paths: `https://github.com/Twigpine/openclaude/tree/main/src/skills`

Relevant observed behavior:

- Skills are user-invocable by default unless explicitly disabled.
- `disable-model-invocation` and `user-invocable` are separate controls.
- Frontmatter carries argument hints, argument names and allowed tools.
- Argument substitution supports `$ARGUMENTS`, indexed arguments, positional shorthand, named arguments and the skill directory variable.
- Legacy command directories can include ordinary Markdown commands and directory-style `SKILL.md` command definitions.

## TermAgent adaptation

The existing TermAgent architecture has a canonical skill catalog/loader, a `CustomCommand` registry, an Agent-level allowed-tool enforcement path and both standalone and daemon-attached CLI frontends. D23 connects these existing components:

1. Catalog descriptors become skill command entries in the existing registry.
2. Explicit command selection calls the canonical skill loader and digest/security checks; it does not bypass the loader.
3. Command metadata is projected to CLI completion and daemon API metadata.
4. The daemon receives an explicit skill ID through its existing queued-prompt metadata and loads it in the server-owned runtime.
5. `allowed-tools` is passed into the existing Agent allowlist; no separate tool executor is added.
6. The parser is intentionally dependency-free and performs no shell execution or variable expansion.

## Compatibility decisions

- Built-in TermAgent and explicit user/plugin commands win over generated aliases.
- Local project skill IDs keep their local names. Plugin/registry skills are namespaced.
- Human invocation is permitted independently of model invocation; `disable-model-invocation` is not treated as a global disable switch.
- Blocked skill content does not receive a runnable command alias.
- Existing TermAgent one-based `$1` positional shorthand is preserved while `$0` and `$ARGUMENTS[n]` are accepted for interoperability.

## Not copied

- Upstream UI frameworks, persistence schemas, command executors or external shell-parser packages.
- A full YAML dependency.
- Embedding/vector skill search. The existing lexical scorer remains in place pending a separate measured relevance evaluation.
- Any weakening of TermAgent's current skill security scanner.

These choices preserve TermAgent's existing dependency-free runtime, digest validation, security boundaries, command precedence and daemon ownership model.
