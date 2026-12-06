# Phase 14J-D26 — OpenClaude/OpenCode skill-security research

**Reviewed:** 2026-11-28  
**Repositories:** `Twigpine/openclaude` (`main`, reviewed commit `12651f7aa2ac8a2be2b888dc7c83aadaafc5dc30`), `anomalyco/opencode` (`dev`, reviewed source revision `59af60fbf44b6144e1c2e1051e7f8fd576c8d8d9` at inspection time).

## Finding: no upstream Markdown scanner to copy verbatim

The inspected repositories do not expose a dedicated content scanner comparable to TermAgent's `src/skills/security.ts`. They rely on narrower security boundaries around execution, trust, loading, permissions, and path resolution. D26 therefore adopts those behaviors in TermAgent's existing architecture and fixes the audit's scanner context problem locally.

## OpenClaude

### Embedded shell execution

`src/utils/promptShellExecution.ts` parses special inline `!` and fenced ` ```! ` syntaxes, chooses the configured shell tool, calls `hasPermissionsToUseTool()` for each command, rejects any result other than `allow`, and only then calls the shell tool. This is the directly relevant precedent for command-template interpolation. TermAgent's previous `src/agent/interpolation.ts` instead used a bare `spawn('sh', ['-lc', command])`; D26 replaces that path with `ToolRegistry.execute('bash', ...)`, so the existing local permission gate, managed shell and task handling remain authoritative. D26 also prevents argument text or shell output from being re-parsed as more template macros, escapes substituted shell arguments according to their surrounding quote context, and preserves quoted argument token boundaries in the CLI.

### Remote MCP skills

`src/skills/mcpSkills.ts` reads remote skill resources, sanitizes Unicode, parses their frontmatter, then explicitly discards `hooks` and `allowed-tools`. Its code comments explain that remote hooks could register local shell hooks and `allowed-tools` could auto-approve local tool calls. `src/skills/loadSkillsDir.ts` also skips inline shell-command execution for `loadedFrom === 'mcp'`.

TermAgent does not implement this same MCP-resource-as-skill ingestion path. Its pure registry skills are declarative Markdown and are subject to registry trust, digest, revocation, path-containment and live content-security checks. Marketplace plugins are a separate trust-bearing declarative component package; local executable JS plugins are intentionally fully trusted process code. D26 does not invent a new MCP skill source or duplicate plugin trust controls.

## OpenCode

### Skill catalog and permissions

`packages/core/src/skill.ts` stores skills in a catalog, resolves exact IDs, represents content as inline or lazy-loaded effects, filters skills through `PermissionPolicy`, and checks the `skill` permission at invocation. It keeps supporting-file paths relative to the skill root.

`packages/core/src/skill/instructions.ts` advertises only the exact skill ID, name and description for permitted auto-invokable skills. Full content remains behind the skill tool.

### Path safety and remote catalogs

`packages/core/src/skill/discovery.ts` validates each skill name as a safe segment and each file as a safe relative path. It rejects absolute paths, `..`, backslashes, NUL, URL/query/hash values and unsafe URI-decoded path segments; downloaded resources must remain same-origin and destinations must remain under the skill root. Version refreshes stage into a temporary directory and replace the cached root atomically.

TermAgent already has canonical skill-loader realpath checks. D26 applies the same resolved-path principle to custom-command `@file` references, closing a separate symlink-following read outside the workspace. It also applies safe-relative-path validation and denies direct expansion of environment and common credential/key files, bounds reads to the configured UTF-8 byte budget, and keeps user arguments, shell output and file contents inert rather than treating them as further macro syntax.

## Upstream-to-TermAgent mapping

| Concern | Upstream evidence | D26 decision |
| --- | --- | --- |
| Shell in prompt/skill templates | OpenClaude `src/utils/promptShellExecution.ts` | Execute only via existing TermAgent `bash` tool and `PermissionGate`; fail closed if no runner is supplied. |
| Remote content capabilities | OpenClaude `src/skills/mcpSkills.ts` | No new MCP skill importer. Keep registry skills declarative and plugins in their existing trust domain. |
| Skill identity and permissions | OpenCode `packages/core/src/skill.ts`, `skill/instructions.ts` | Retain TermAgent canonical catalog/invoker and exact-ID loading. |
| Path traversal/symlink risk | OpenCode `packages/core/src/skill/discovery.ts` | Resolve and contain `@file` references by realpath, not just lexical prefix. |
| Markdown security scanning | No matching upstream scanner found | Retain TermAgent's scanner and make it Markdown-context-aware while keeping critical findings blocking. |

## Source links

- OpenClaude shell execution: https://github.com/Twigpine/openclaude/blob/12651f7aa2ac8a2be2b888dc7c83aadaafc5dc30/src/utils/promptShellExecution.ts
- OpenClaude remote MCP skills: https://github.com/Twigpine/openclaude/blob/12651f7aa2ac8a2be2b888dc7c83aadaafc5dc30/src/skills/mcpSkills.ts
- OpenClaude skill loader: https://github.com/Twigpine/openclaude/blob/12651f7aa2ac8a2be2b888dc7c83aadaafc5dc30/src/skills/loadSkillsDir.ts
- OpenCode skill catalog: https://github.com/anomalyco/opencode/blob/59af60fbf44b6144e1c2e1051e7f8fd576c8d8d/packages/core/src/skill.ts
- OpenCode skill instruction projection: https://github.com/anomalyco/opencode/blob/59af60fbf44b6144e1c2e1051e7f8fd576c8d8d/packages/core/src/skill/instructions.ts
- OpenCode skill path/discovery validation: https://github.com/anomalyco/opencode/blob/59af60fbf44b6144e1c2e1051e7f8fd576c8d8d/packages/core/src/skill/discovery.ts
- OpenCode skill user documentation: https://github.com/anomalyco/opencode/blob/dev/services/site/src/docs/content/skills.mdx
