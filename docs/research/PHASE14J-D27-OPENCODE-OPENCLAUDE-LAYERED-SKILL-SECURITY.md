# Phase 14J-D27 — OpenCode/OpenClaude layered skill-security research

**Date:** 2026-11-28  
**Target:** TermAgent 1.18.0, Phase 14J-D26 skill catalog, invocation, registry, and tool-permission paths.

## Finding

The inspected OpenCode and OpenClaude skill pipelines do not perform keyword/pattern classification of the Markdown skill body before advertising or loading it. They place controls around identity, invocation, trust, filesystem access, and actual execution. TermAgent's D26 `src/skills/security.ts` scanner was therefore not an upstream feature to port; it added a separate text-policy layer whose rule list created false positives for ordinary third-party skills.

D27 removes that scanner and its dependent metadata/filtering. It retains the runtime boundaries already present in TermAgent and the D26 permission-gated command interpolation work.

## OpenClaude

### Skill command discovery and invocation

`src/tools/SkillTool/SkillTool.ts`:

- Resolves the name against the known command list, including locally registered skills and MCP skills.
- Validates that the command exists and is prompt-based.
- Rejects a skill carrying `disableModelInvocation` on the model Skill tool path.
- Implements `checkPermissions()` with skill-name-specific deny rules. This is an invocation/permission decision, not a Markdown phrase scan.

Source: [OpenClaude SkillTool.ts](https://github.com/Twigpine/openclaude/blob/12651f7aa2ac8a2be2b888dc7c83aadaafc5dc30/src/tools/SkillTool/SkillTool.ts)

### Embedded shell commands

`src/utils/promptShellExecution.ts` recognizes the explicit `!` inline/block command forms, then calls `hasPermissionsToUseTool()` for the selected Bash/PowerShell tool before calling the tool. It reuses tool result handling and permission behavior rather than launching a shell directly.

Source: [OpenClaude promptShellExecution.ts](https://github.com/Twigpine/openclaude/blob/12651f7aa2ac8a2be2b888dc7c83aadaafc5dc30/src/utils/promptShellExecution.ts)

### Remote MCP skill restrictions (OpenClaude-specific)

`src/skills/mcpSkills.ts` treats remote MCP skills as untrusted in ways tied to actual execution authority: it discards hooks and `allowed-tools` and notes that inline shell commands are not executed for remote skills. This prevents remote Markdown metadata from silently creating session hooks or auto-approving tool calls. TermAgent does not expose this exact remote-MCP skill source path, so D27 does not claim to adapt this specific control.

Source: [OpenClaude mcpSkills.ts](https://github.com/Twigpine/openclaude/blob/12651f7aa2ac8a2be2b888dc7c83aadaafc5dc30/src/skills/mcpSkills.ts)

## OpenCode

### Skill catalogue and advertised entries

`packages/core/src/skill/instructions.ts` advertises skills only when they pass the active skill permission policy, have a description, and are not marked `autoinvoke: false`. The model receives ID, name, and description; full skill bodies remain deferred.

Source: [OpenCode skill instructions](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/skill/instructions.ts)

### Explicit load permission

`packages/core/src/tool/plugin/skill.ts` resolves the requested ID from the skill service and calls the permission service's `assert()` for the skill action before preparing and returning its instructions and resource directory.

Source: [OpenCode skill tool](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/tool/plugin/skill.ts)

### Filesystem and remote source validation

`packages/core/src/skill/discovery.ts` validates safe path segments and relative paths, rejects encoded traversal and absolute/URL paths, enforces same-origin remote file URLs, checks destination containment, limits concurrency, and stages versioned replacements before swapping them into place.

Source: [OpenCode skill discovery](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/skill/discovery.ts)

The `packages/core/src/skill.ts` catalogue also validates virtual file paths, filters skill availability through permission policy, and resolves/loads content as a catalog operation.

Source: [OpenCode skill service](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/skill.ts)

## TermAgent mapping

| Upstream pattern | TermAgent implementation retained |
|---|---|
| Human invocation differs from model invocation | `user-invocable` and `disable-model-invocation` in `src/skills/catalog.ts`, `invoker.ts`, and `commands.ts` |
| Explicit skill permission before load | Existing skill tool and invocation/permission paths |
| Tool permission before embedded shell execution | D26 authorized runner through `ToolRegistry.execute()` and `PermissionGate` |
| Remote MCP skill restrictions | OpenClaude-specific; not represented as a TermAgent skill source in D27 |
| Safe relative paths and root containment | `within()`, `realpath()`, regular-file checks, and registry install/cache containment |
| Content identity and version checks | SHA-256 catalog/load checks, registry version/source identity and revocation state |
| Bounded remote downloads and staged replacement | Existing pure-registry fetch/install flow |

## Decision

Remove the static Markdown scanner entirely. Do not replace it with an embedding classifier, an LLM judging step, a new allowlist, or a larger regex collection. The user owns the decision to install/use a skill source. TermAgent should enforce its own runtime promises: an installed skill cannot bypass invocation rules, trust approval, content identity, path boundaries, or the permission gates governing real tool execution.
