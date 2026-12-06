# Phase 14J-D23 — Skill command parity and discovery

**Date:** 2026-11-27  
**Baseline:** TermAgent 1.18.0 Phase 14J-D22  
**Status:** Host implementation and package verification complete

## Objective

Adapt the existing TermAgent skill catalog, loader, tool registry, custom-command registry and CLI/daemon invocation paths to the user-facing skill behavior present in current OpenCode and OpenClaude implementations. Do not introduce a second skill runtime or a new command execution engine.

## Implemented

### Direct skill slash commands

- Each discovered, user-invocable skill contributes a command entry to TermAgent's existing `CustomCommand` registry.
- A local skill named `unslop` can be run as `/unslop <prompt or user message>`.
- Existing `/skill <skill-id> [arguments]` remains available as a compatibility path.
- The standalone REPL and daemon-attached terminal both expose skill aliases.
- Skill command metadata includes the description and `argument-hint`; slash completion presents both in the command picker.
- Explicit custom commands and built-in TermAgent commands take precedence over skill aliases. Skill alias collisions are deterministic and receive stable numeric suffixes when appropriate.
- Plugin/registry skill aliases are namespaced to prevent them from obscuring local skills.

### Invocation and permissions

- A missing `user-invocable` field defaults to `true`; explicit `user-invocable: false` removes a skill from the direct user command surface.
- `disable-model-invocation: true` blocks model/tool-initiated loads but does not block an explicit human `/skill` or `/<skill>` invocation.
- Model-disabled skills are excluded from model-facing descriptor discovery.
- Skills blocked by the content security scanner are not registered as runnable aliases. Directory-style legacy command entries containing `SKILL.md` receive the same block check.
- Skill `allowed-tools` metadata reaches the Agent's tool allowlist for explicit command execution; the Agent's existing enforcement remains authoritative.
- Existing digest verification, root containment, registry revocation checks and skill security scanning remain in the canonical loader path.

### Upstream skill and command compatibility

- Catalog discovery supports TermAgent, OpenCode-style, OpenClaude-style, Agent Skills and Claude-compatible skill roots at project and user scope.
- Project-local skill definitions take precedence over global definitions.
- Legacy Markdown command folders are loaded through the existing custom command loader. A nested command directory containing `SKILL.md` is treated as a skill-style command and receives its base directory/resource context.
- Frontmatter support includes `argument-hint`, `arguments`, `allowed-tools`, `user-invocable`, `disable-model-invocation`, folded/literal strings and simple YAML block lists.
- Argument handling supports shell-style quoting without executing a shell, `$ARGUMENTS`, positional shorthand, indexed `$ARGUMENTS[n]`, named placeholders from `arguments:` and `${CLAUDE_SKILL_DIR}`.
- Substitution is performed in one pass so user-supplied strings such as `$&` or `$1` are not recursively interpreted as replacement tokens.
- Standalone and daemon runtimes register the skill discovery/load tools so model-side discovery is available in those modes.
- Daemon prompt queue metadata retains the explicit skill ID to the server-owned Agent invocation.

## Verification

Focused skill/catalog/custom-command/completion suites: **39/39 PASS**. The adjacent release-hardening suite passes **6/6**.

Complete root test inventory: **1,154/1,154 PASS across 129 test files**, executed in eight bounded groups with `--test-concurrency=1`; zero failures, skips or cancellations after rerunning the corrected source-hygiene group.

Release checks: TypeScript build, `scripts/verify-dist.mjs`, Web View JavaScript syntax, CLI version `1.18.0`, and npm package dry-run (**375 files; 689,213 bytes packed; 3,033,088 bytes unpacked**) pass.

The source archive `TermAgent-1.18.0-Phase14J-D23-Skill-Command-Parity-and-Discovery-2026-11-27.zip` contains **1,107 entries** and passes ZIP integrity. It excludes generated top-level `release/`, `node_modules/`, `.git/`, `.termagent/` and root `RESUME.md`, while retaining `src/release/targets.mjs`. The adjacent `.zip.sha256` sidecar records the archive checksum.

Fresh extraction rebuilds successfully, passes `verify-dist`, Web View syntax, CLI version and focused skill/release-hardening suites (**45/45**). All **358/358** extracted `dist/` files match the packaged distribution byte-for-byte. The queue-write contention stress test showed one transient 19/20 result in the first extracted run; it passed three isolated reruns and the complete six-test release-hardening file on the final run.

## Deliberate scope boundaries

- Discovery still uses TermAgent's lexical scoring and synonym rules. Embedding-based/vector semantic search has not been added.
- The frontmatter reader supports the subset used by common skill/command descriptors (scalars, folded/literal strings and simple lists); it is not a complete YAML implementation.
- The security scanner's existing hard-block patterns are not weakened. Some documentation examples can still be flagged; this increment only prevents blocked skills from appearing as runnable commands.
- No new dependencies or parallel skill/command runtime were introduced.
- Live external registry/provider access and physical Termux/Android command interaction are not required to validate this host-side increment and are not claimed here.

## Usage

```text
/unslop <prompt or user message>
/skill unslop <prompt or user message>
```

The direct form appears in `/commands` and slash completion. The argument hint and description are displayed in the command completion detail. Existing user invocation permissions continue to apply.
