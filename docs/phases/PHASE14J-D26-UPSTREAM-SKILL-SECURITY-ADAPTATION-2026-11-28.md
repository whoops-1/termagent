# Phase 14J-D26 — Upstream skill-security adaptation

**Date:** 2026-11-28  
**Base:** TermAgent 1.18.0, Phase 14J-D25  
**Status:** Complete — implementation, verification, archive packaging and clean-extraction rebuild verified.

## Scope

The 2026-11-28 skill-system audit still reproduced two false positives in `design-taste-frontend`: a `node -e` sample in a fenced Bash example was treated as active hidden execution, and an inline-code filename placeholder containing `<script>` was treated as an HTML script tag. The audit requested context-aware analysis without weakening real prompt-injection and exfiltration protections.

The upstream review found no standalone Markdown skill-content scanner to copy verbatim in either OpenClaude or OpenCode. Their security model is layered: shell commands embedded in OpenClaude prompt content go through its normal tool-permission checker; remote MCP skill content has hooks and `allowed-tools` stripped and inline shell execution disabled; OpenCode resolves skill IDs through its catalog, applies skill permissions, and validates relative paths for local/remote skill files. D26 adapts those concrete boundaries to TermAgent's existing modules rather than creating a parallel scanner or permission system.

## Changes

### 1. Markdown-aware skill scanning

- Recognize fenced documentation examples in Bash, sh, zsh, shell, console, terminal, HTML, Markdown, JSON/YAML, and common source-code languages.
- Selected example-oriented findings (`curl`/external fetch, encoded evaluation, script tags, and interpreter `-c`/`-e` snippets) are downgraded to warnings inside recognized documentation fences.
- Mask inline-code spans for markup-only checks, preserving offsets and line numbers. Literal names such as `.taste-skill/chrome-<script>` no longer trigger the active HTML script-tag rule.
- Keep high-impact rules blocking inside fenced code: hidden Unicode/tag and bidi controls, instruction overrides, fake role markers, credential/secret exposure, exfiltration endpoints, destructive root deletion, and safety bypasses.
- Retain the scanner at descriptor discovery and immediately before full-body invocation. The descriptor is not a permanent trust decision; live content is rescanned on load.

### 2. Remove the shell-interpolation permission bypass

The previous custom-command interpolation helper launched `sh -lc` directly. That path bypassed `ToolRegistry.execute()` and its `PermissionGate`, unlike OpenClaude's `executeShellCommandsInPrompt()` path, which checks permissions before calling the shell tool.

- Remove direct child-process shell spawning from `src/agent/interpolation.ts`.
- Require a caller-supplied shell runner whenever a template contains `!` shell interpolation. Without one, interpolation fails closed.
- The standalone CLI supplies a runner that invokes the already-registered `bash` tool through `ToolRegistry.execute()`, preserving configured shell approval mode, permission rules, managed-shell timeout/output behavior, and task lifecycle.
- Tests exercise both denial (the tool does not execute) and approval (the registered tool executes exactly once).
- Template-authored macros are expanded before user arguments are substituted. Opaque placeholders prevent shell output and file contents from being reinterpreted as additional macros. Arguments inserted into shell command placeholders are escaped for the surrounding POSIX shell quote context.
- The CLI parses quoted slash-command arguments once and passes their token boundaries through interpolation; `$ARGUMENTS`, `$1`, `$2`, and `$ARGUMENTS[n]` do not lose quoted whitespace.

### 3. Realpath-safe `@file` references

The prior lexical containment check could be bypassed by a symlink inside the workspace pointing outside it. File references now require upstream-style safe relative paths, resolve the workspace and target realpaths, and require the resolved regular file to remain inside the resolved workspace. Reads are bounded by the configured UTF-8 byte budget. Direct `@file` interpolation also refuses environment files and common credential/key paths; user-supplied arguments are not re-scanned as file references. Shell output and file contents are held in opaque slots and are never reinterpreted as additional macros. Regression tests cover symlink escapes, credential files, bounded reads, and user-argument/output macro injection.

## Upstream decisions

| Upstream behavior | TermAgent adaptation |
| --- | --- |
| OpenClaude checks permissions before executing `!` shell snippets through its shell tool. | Use TermAgent's registered `bash` tool through `ToolRegistry.execute()` and the existing `PermissionGate`. |
| OpenClaude removes `hooks` and `allowed-tools` from remote MCP skill resources and prevents inline shell execution for those resources. | TermAgent's installed registry skills remain declarative, verified by digest/revocation/path rules, and never grant shell approval merely by listing `allowed-tools`; actual tool execution remains permission-gated. No new MCP skill subsystem is introduced. |
| OpenCode validates skill path segments and relative paths, checks skill permissions, and keeps loading behind exact catalog IDs. | Preserve TermAgent canonical skill invocation and add realpath containment to template `@file` references. |
| No dedicated upstream Markdown skill-content scanner was found. | Keep TermAgent's existing scanner, fix Markdown context handling, and retain its stronger prompt-injection/secret/exfiltration rules. |

## Verification

- `npm run build` — passed.
- Latest targeted run (`skill-security-permission-gate-d26`, `v09`, `skill-commands-d23`, `skill-frontmatter-d24`) — **38/38 passed**.
- `node scripts/verify-dist.mjs` — passed (`Release artifacts verified.`).
- `node dist/index.js --version` — returned `1.18.0`.
- `npm pack --dry-run` — passed; 377 files in the package payload.
- The repository test inventory contains 151 test files / 1,284 subtests after the two final regressions were added. Individually exercised results: **1,280 passed, 4 failed**. All four failures were reproduced against an untouched extraction of the D25 release archive, confirming they predate D26: (1) Phase 13F tool-output token bound (1,559 vs expected under 1,500); (2) Phase 13J skill descriptor heading assertion still expects the pre-D25 heading; (3) Phase 5 oversized dynamic-context prompt preservation; and (4) Phase 9 descriptor/context-budget assertion. These unrelated baseline assertions were not altered in D26.
- Regression coverage includes the audit's shell-fence and inline `<script>` patterns, actual `<script>` outside code, critical prompt/security findings inside code fences, runner-required fail-closed behavior, PermissionGate denial/approval, argument and macro isolation, shell-context quoting, sensitive-file refusal, bounded UTF-8 `@file` reads, and symlinked `@file` escape rejection.


## Release artifact

- Archive: `TermAgent-1.18.0-Phase14J-D26-Upstream-Skill-Security-Adaptation-2026-11-28.zip`
- Source archive contains 1,118 files, including the 360-file `dist/` tree and `src/release/targets.mjs`.
- The generated top-level `release/`, `.git/`, `node_modules/`, `.termagent/`, and root `RESUME.md` are excluded.
- Fresh extraction rebuilt successfully; all 360 `dist/` files were byte-identical before and after the rebuild.
- ZIP integrity and SHA-256 sidecar verification passed.
