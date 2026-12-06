# Phase 14J-D27 — Remove Markdown skill-content scanner

**Date:** 2026-11-28  
**Baseline:** TermAgent 1.18.0, Phase 14J-D26  
**Scope:** Remove static pattern analysis of `SKILL.md` bodies while retaining runtime trust, integrity, path, invocation, and tool-execution controls.

## Decision

TermAgent no longer statically scans skill Markdown for prompt-injection phrases, hidden Unicode, script tags, URLs, shell examples, credential-path strings, exfiltration patterns, or other textual indicators. Skill Markdown is user-selected instruction content. The user chooses the source and author; TermAgent does not attempt to maintain a growing list of content-specific exceptions for every third-party skill.

This change follows the inspected OpenClaude/OpenCode skill pipeline, which does not rely on a separate Markdown skill-body scanner. Their controls are placed at skill discovery, explicit invocation, trust/permission checks, remote-skill restrictions, path validation, and actual tool execution.

## Removed

- Deleted `src/skills/security.ts` and its generated `dist/skills/security.js` / declaration.
- Removed scanner calls from catalog parsing, local skill invocation, legacy `SKILL.md` custom-command registration, registry download/cache/install/verification.
- Removed scanner-only descriptor fields (`securityStatus`, `securityFindings`) and scanner warnings from model discovery, slash-command filtering, `/doctor`, and the skill-management UI.
- Removed the scanner-specific `RemoteSkillArtifact` fields from the registry provider contract.
- Kept frontmatter parser diagnostics (`warnings`) because they describe malformed or unsupported metadata, not judgments about the Markdown body.

## Runtime protections retained

### Invocation and discovery

- `user-invocable: false` continues to prevent human slash-command invocation.
- `disable-model-invocation: true` continues to prevent autonomous/model invocation while allowing an explicitly requested human invocation where permitted.
- Search and model-facing catalogue filtering still enforce `disable-model-invocation`; lexical relevance remains an ordering aid, not a security classifier.

### Local skill loading

- Resolve the skill through the existing catalog.
- Require a real, regular `SKILL.md` file beneath its configured root.
- Resolve root and file realpaths and reject symlink/path escapes.
- Compare the loaded body against the catalog-discovery SHA-256 digest, rejecting post-discovery content changes.
- Keep explicit human/model invocation gates separate.

### Pure registry

- Keep explicit trust confirmation and exact source/version/digest/trust approval semantics.
- Keep local and fetched revocation handling.
- Keep bounded remote request timeouts and payload sizes, HTTPS/redirect validation, registry metadata identity, exact skill frontmatter identity, digest verification, safe installation paths, symlink rejection, and atomic installation behavior.
- Cached and installed content remains digest-checked; the scanner is no longer part of cache reuse or installed-skill verification.

### Tool execution and file access

- D26's custom-command shell interpolation still requires an injected authorized runner and routes through the registered `bash` tool and `PermissionGate`.
- D26's custom-command `@file` handling still enforces byte limits, sensitive-file restrictions, and workspace realpath containment.
- Loading Markdown does not grant its author permission to execute a tool. Subsequent tool calls continue through the ordinary tool registry and permission path.
- Marketplace plugin trust/security remains separate and unchanged; executable plugin code is not skill Markdown.

## Upstream adaptation

The implementation research is recorded in `docs/research/PHASE14J-D27-OPENCODE-OPENCLAUDE-LAYERED-SKILL-SECURITY.md`. The important upstream pattern is to protect the operation that consumes a skill rather than infer whether its prose is safe:

- OpenClaude validates skill existence and `disable-model-invocation`, applies skill-specific deny rules, and routes embedded shell execution through its normal permission checker before invoking the shell tool. Remote MCP skills have hooks and `allowed-tools` stripped and do not execute inline shell macros.
- OpenCode advertises only permitted skills with descriptions, resolves the requested ID, checks skill permission at invocation, and validates relative skill paths before reading/download operations.
- Neither inspected skill-loading path uses a standalone Markdown body scanner.

## Tests

Regression coverage has been changed from scanner outcomes to the intended boundaries:

- Local Markdown containing prompt-like prose, script tags, shell examples, URLs, and sensitive-looking path strings remains discoverable and loadable.
- Such Markdown remains registerable as a direct skill command and as a legacy directory-style `SKILL.md` custom command.
- Explicitly approved registry Markdown is installable when its exact identity and digest match.
- Registry digest mismatch, revocation, stale-metadata, cache tampering, symlink/path escape, and trust-approval checks remain enforced.
- Model-disabled and non-user-invocable behavior remains enforced.
- D26 shell-runner permission denial/approval, macro-injection, bounded file reads, sensitive-file handling, and workspace containment tests remain active.

## Compatibility

No new dependency, scanner replacement, external service, or new runtime subsystem is introduced. Registry providers now return the simpler artifact shape `{ content, sha256, bytes, url }`; callers no longer need to return scanner status/findings. Older locally installed skill content is not modified. Existing registry installed-state records do not persist scanner findings, so no data migration is required.

## Verification results

- `npm run build`: passed.
- `node scripts/verify-dist.mjs`: passed.
- `node dist/index.js --version`: reports `1.18.0`.
- Focused skill, registry, doctor, command, shell-permission, plugin-security, and Phase 14E regression group: **82/82 passed**.
- Additional legacy skill catalog, discovery, skills-tool, and custom-command group: **29/29 passed**.
- WebView JavaScript syntax checks: passed.
- `npm pack --dry-run --json`: 375 package files; no dependency additions.
- Generated skill scanner artifacts are absent from both source and `dist/` (D27 distribution: 358 files; D26: 360).
- The complete `npm test` command did not finish within the 240-second execution limit. It emitted output through test subtest 203 before timeout and produced no final summary; this is recorded as incomplete, not as a pass.
- The source archive contains 1,117 files, including 358 `dist/` files; it retains `src/release/targets.mjs` and excludes only generated top-level `release/` plus `.git/`, `node_modules/`, `.termagent/`, and root `RESUME.md`.
- Fresh extraction rebuild and `verify-dist` passed; the 358 extracted `dist/` files are byte-identical to the packaged build. The focused verification group passes **111/111** again from the clean extraction. ZIP integrity and SHA-256 verification passed.
