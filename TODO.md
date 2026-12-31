# TermAgent TODO

TermAgent implementation and capability roadmap. This plan follows the current architecture while preserving TermAgent's zero-dependency runtime foundation and Node/ANSI/VT portability. Mobile/Termux is a deployment target, not a feature ceiling. Full, mature capabilities should be adopted when their engineering value justifies them.

## Roadmap status semantics

Active roadmap entries use explicit status tags instead of a binary checkbox:

- `[ ]` planned or not started.
- `[impl]` implementation is present in the repository, but required verification is incomplete or the behavior is not yet established end-to-end.
- `[test]` automated regression coverage exists for the item, but the verification gate is not fully closed.
- `[verified]` the implementation and the relevant recorded verification evidence currently support the item.
- `[blocked]` current evidence contradicts the requirement, a required environment is unavailable, or a known gate prevents closure.

A phase-level `REOPENED` or `BLOCKED` status is authoritative for the phase gate. Individual `[verified]` entries mean only that those specific subclaims have supporting evidence; they do not imply that the surrounding phase is complete. Legacy `[x]` markers have been normalized to these explicit statuses.
## Phase 1 — Plugin contract and compatibility layer

- [verified] Define a validated plugin manifest contract compatible with the `.claude-plugin/plugin.json` shape.
- [verified] Support TermAgent's native `.termagent-plugin/plugin.json` alias without changing the compatible layout.
- [verified] Discover plugin package manifests without executing package code.
- [verified] Validate plugin names, versions, metadata, dependencies, and component paths.
- [verified] Enforce plugin-root-relative component paths and reject traversal/absolute paths.
- [verified] Preserve legacy local `.js`/`.mjs` plugin loading unchanged.
- [verified] Add focused manifest/package discovery tests and adversarial path/schema cases.
- [verified] Document the contract, compatibility rules, and next-phase boundaries.
- [verified] Run the full brutal verification gate: build, full test suite, package dry-run, source hygiene, and extracted-archive smoke.

## Phase 2 — Marketplace sources, cache, and installation

- [verified] Implement marketplace manifest schemas and persistent marketplace registrations.
- [verified] Support GitHub, git, URL, directory, and file marketplace sources.
- [verified] Add shallow/recorded/sparse checkout where applicable to reduce Termux data use.
- [verified] Add marketplace cache and refresh/reconciliation state.
- [verified] Add plugin installation metadata with source/revision/digest tracking.
- [verified] Add install/update/remove/orphaned/broken states.
- [verified] Add marketplace trust/source validation and explicit third-party install confirmation.
- [verified] Brutal-test network failures, corrupted manifests, path escapes, stale caches, and partial installs.

## Phase 3 — Skill catalog and descriptor index

- [verified] Replace body-based prompt selection with `SkillDescriptor` metadata.
- [verified] Discover project, global, and plugin-provided `SKILL.md` files.
- [verified] Build a local deterministic skill index with invalidation by path/mtime/size/digest.
- [verified] Namespace plugin skills to avoid collisions.
- [verified] Keep full skill bodies out of the base system prompt.
- [verified] Add descriptor listing and skill details surfaces.
- [verified] Brutal-test duplicate names, precedence, malformed frontmatter, symlinks, and large skill sets.

## Phase 4 — Explicit skill loading and agent discovery

- [verified] Add one shared `search_skills` tool.
- [verified] Add one shared `use_skill` tool.
- [verified] Make model-facing skill discovery descriptor-only until explicit load.
- [verified] Support explicit `/skill` invocation and namespaced plugin skills.
- [verified] Add deterministic relevance scoring with a minimum threshold instead of always returning top-N.
- [verified] Add mid-turn rediscovery signals: user input, write pivot, subagent spawn, and explicit discovery.
- [verified] Record skill search/load/skip decisions in session events.
- [verified] Brutal-test ambiguous prompts, no-match prompts, repeated discovery, and skill-loading loops.

## Phase 5 — Plugin component integration

- [verified] Integrate plugin commands with the existing custom-command system.
- [verified] Integrate plugin agents with the existing custom-agent system.
- [verified] Integrate plugin MCP servers with the existing MCP client and preserve provenance.
- [verified] Add declarative plugin hooks on top of existing lifecycle/permission infrastructure.
- [verified] Keep arbitrary executable plugin code as explicit local-only compatibility until a separate trust model exists.
- [verified] Brutal-test component collisions, deterministic activation ordering, failed component load, and permission propagation.

## Phase 6 — Plugin/marketplace TUI

- [verified] Add `/plugins` manager with installed/enabled/disabled/broken/update states.
- [verified] Add `/marketplace` browser with marketplace selection, search, plugin details, install, and trust confirmation.
- [verified] Add `/skills` browser with search, details, source, and plugin provenance.
- [verified] Preserve TermAgent's current modal input ownership and ANSI/VT renderer.
- [verified] Add compact component counts, source/revision display, and failure details.
- [verified] Brutal-test 60x20 and 80x24 layouts, long names, pagination, keyboard navigation, touch/mouse interaction, and cancellation.

## Phase 7 — Trust, integrity, and supply-chain hardening

- [verified] Add SHA-256/plugin revision verification and cached-integrity checks.
- [verified] Add marketplace reserved-name/source validation.
- [verified] Add plugin trust state and explicit approval persistence.
- [removed; 14J-D27] Skill-content linting and Markdown pattern classification were removed. Do not reintroduce keyword/pattern scanning of skill bodies; use source trust, digest/revocation, path containment, invocation controls and the normal tool permission boundary.
- [superseded by 14J-D27] D26 Markdown-context-aware scanner exceptions are historical; no skill-body scanner remains.
- [verified; 14J-D26] Route embedded custom-command shell interpolation through the existing `bash` ToolRegistry/PermissionGate/managed-shell path; fail closed without an authorized runner and enforce realpath workspace containment for `@file` references.
- [verified] Add revocation/blocklist support.
- [verified] Add safe realpath/root containment checks for every installed component.
- [verified] Brutal-test hostile manifests, symlinks, Unicode confusables, malicious URLs, and revoked content.

## Phase 8 — Dependency resolution, updates, and reconciliation

- [verified] Resolve plugin dependencies and allowed cross-marketplace dependencies.
- [verified] Add deterministic install/update ordering.
- [verified] Reconcile declared vs installed state on startup.
- [verified] Handle deleted marketplace entries, orphaned plugins, and interrupted installs.
- [verified] Add configurable auto-update behavior with safe defaults.
- [verified] Brutal-test dependency cycles, partial updates, stale revisions, concurrent changes, and rollback behavior.

## Phase 9 — Context-budget and performance optimization

- [verified] Account for skill descriptors and discovery results in the existing context budget.
- [verified] Bound loaded skill bodies and tool schemas before provider requests.
- [verified] Cache descriptor/index work between turns.
- [verified] Prefetch only where it reduces latency without excessive mobile-data cost.
- [verified] Add performance fixtures for 10/100/1000 skills and large plugin catalogs.
- [verified] Brutal-test low-memory/slow-storage conditions and context pressure.

## Phase 10 — Pure Skill Registry support

- [verified] Define a registry provider interface separate from full plugin packages.
- [verified] Support a lightweight `registry.json` + `SKILL.md` distribution format.
- [verified] Add trust/revocation metadata for remote skills.
- [verified] Allow remote skills to be installed without granting executable plugin permissions.
- [verified] Keep the plugin marketplace and pure skill registry as distinct distribution layers.
- [verified] Brutal-test remote skill fetch failure, stale metadata, digest mismatch, and offline cache behavior.

## Phase 11 — Release hardening and migration

- [verified] Add migration for existing `.termagent/skills`, `.claude/skills`, `.termagent/plugins`, and config entries.
- [verified] Add `/doctor` diagnostics for marketplace/plugin/skill state.
- [verified] Add full documentation and examples for plugin authors and skill authors.
- [verified] Add end-to-end fixtures covering install → enable → discover → use → update → disable → remove.
- [verified] Run complete release verification on every phase and before every version bump.
- [verified] Validate the extracted release artifact independently from the workspace.

## Phase 12 — UI/UX freeze before feature parity

This phase is intentionally UI/UX-only. Provider, model, tool, and other feature-parity work must not reopen the presentation architecture after Phase 12 is frozen. Follow `docs/research/TERMAGENT-UI-UX-RESEARCH-PLAN-2026-10-03.md` as the source of truth.

### 12A — Research and comparison

- [verified] Inspect the current TermAgent transcript, picker, diff, permission, question, Todo, dialog, focus, resize, and renderer behavior.
- [verified] Inspect the corresponding the implementation and reusable primitives.
- [verified] Inspect the corresponding the implementation and reusable primitives.
- [verified] Run a full current-vs-existing UI model/UX comparison and record independently discovered issues.
- [verified] Freeze exact command-picker geometry: bounded width, outer padding, row padding, fixed command-name column, description gap, footer, and height budgeting.
- [verified] Define the shared diff surface contract for transcript, `Ctrl+O`, and permission preview.
- [verified] Define the compact permission/question dock contract.
- [verified] Define transcript identity rules removing repeated `You`/`TermAgent` labels.

### 12B — Transcript and picker

- [verified] Remove `◆ You` and `◆ TermAgent` from normal transcript rendering without replacing them with another repeated speaker badge.
- [verified] Preserve the existing user left-border/panel semantics while making content the primary identity cue.
- [verified] Rebuild the command picker around the frozen 60-column bounded layout where space permits.
- [verified] Use a fixed **24-column command-name cell** and a **2-column name/description gap** for terminals at or above 56 columns.
- [verified] Use the stacked command/description fallback below 56 columns.
- [verified] Keep picker selection global so moving down past visible item 8 never jumps to item 1 unless the true end of the list is reached.
- [verified] Make visible picker rows height-aware.
- [verified] Remove ad-hoc description budgeting that subtracts non-rendered query/footer widths.
- [verified] Add deterministic picker snapshots at 40/48/56/60/64/80/120 columns.

**12B verification:** 339/339 full tests passed; production TypeScript build passed; all 107 generated production `.js` files passed `node --check`; focused Phase 12B picker/transcript/input/hardening tests passed; deterministic snapshots cover 40/48/56/60/64/80/120 columns.

### 12C — Shared diff system

- [verified] Replace the current primitive diff presentation with one shared renderer/model contract.
- [verified] Render real edit diffs inline in the main transcript.
- [verified] Render real apply-patch diffs inline in the main transcript.
- [verified] Make unified/split selection width-aware.
- [verified] Add line numbers, semantic backgrounds, syntax-aware content, and added/removed markers.
- [verified] Add explicit empty/clean, binary, untracked, large, and truncated states across the shared diff surface and its consumers.
- [verified] Rebuild `Ctrl+O` diff inspection around the shared diff renderer.
- [verified] Support list → detail → previous/next file navigation without a second diff implementation.
- [verified] Reuse the same diff renderer for permission edit previews.

**12C verification:** 352/352 full tests passed; production TypeScript build passed; all 107 generated production `.js` files passed `node --check`; focused diff/UI suite passed 32/32; package dry-run passed; CLI `--version` and `--help` passed; deterministic main and `Ctrl+O` diff visual snapshots were inspected at 90 and 140 columns.

### 12D — Compact permission/question interaction

- [verified] Convert permission requests from the current blocking/full-screen path into a compact dock above the prompt.
- [verified] Keep the conversation transcript visible while permission is pending.
- [verified] Keep permission dock input ownership explicit and prevent prompt leakage.
- [verified] Convert question requests into the same dock architecture.
- [verified] Keep question navigation/selection local to the dock.
- [verified] Ensure Escape/Enter ownership is deterministic for picker → dock → prompt transitions.
- [verified] Add permission/question PTY-style regression coverage with active-agent and resize scenarios.

**12D verification:** 358/358 full tests passed; production TypeScript build passed; all 107 generated production `.js` files passed `node --check`; focused Phase 12C + 12D diff/dock suite passed 24/24; CLI `--version` and `--help` passed; `npm pack --dry-run` passed; compact 80x20 and 48x20 dock/composer scenarios passed; permission/question visual QA snapshots were inspected.

### 12E — Todo and interaction consistency

- [verified] Keep completed Todo history persistent but hide the active Todo surface when no item is pending/in progress.
- [verified] Use one status vocabulary across Todo, tool rows, activity, and completion states.
- [verified] Centralize geometry calculations so border/padding width is counted exactly once.
- [verified] Ensure ANSI16, ANSI256, truecolor, and plain output have identical geometry.
- [verified] Ensure mouse filtering cannot move a picker selection through synthetic layout events.
- [verified] Ensure terminal clicks never interrupt an active agent turn unless the user explicitly cancels it.

**12E verification:** 365/365 full tests passed with forced exit; production TypeScript build passed; all 109 generated production `.js` files passed `node --check`; focused 12E/UI regression suite passed 26/26; `npm pack --dry-run`, CLI `--version`, CLI `--help`, and `--doctor --json` passed; deterministic 80x20/48x16 picker, shared diff, permission dock, and status visual QA snapshots were rendered and inspected; the supplied ANSI Shadow banner-font fix was applied in TypeScript with rectangular six-row word geometry.

### 12F — Responsive hardening and visual freeze

- [verified] Test 40x20, 48x20, 56x20, 60x24, 64x24, 80x24, 100x30, 120x30, and 160x40 layouts.
- [verified] Test resize while picker, diff, permission, question, and inspector surfaces are active.
- [verified] Test long command names, long descriptions, long paths, huge outputs, and 100+ changed files.
- [verified] Add deterministic visual snapshots for startup, transcript, picker, inline diff, diff inspector, permission dock, question dock, and narrow fallbacks.
- [verified] Add focus/ownership regression tests for every transient surface.
- [verified] Run the complete build, full regression suite, PTY suite, and clean extracted-artifact smoke test.
- [verified] Freeze the UI primitives and geometry contract before resuming feature parity.

**12F verification:** 391/391 regression tests passed across 47 test files using isolated per-file processes; focused 12F UI + PTY tests passed 26/26; production TypeScript build passed; all 109 generated production `.js` files passed `node --check`; deterministic visual snapshots passed; `npm pack --dry-run` passed; CLI `--version`, `--help`, and `--doctor --json` passed; source-hygiene scan passed. The production PTY helper now closes the renderer before exiting, preventing stale TTY handles from leaking into later regression files. A long-path regression was added to the 12F UI suite.

### Phase 12 gate

Phase 12 is complete. Implementation, focused UI tests, PTY tests, visual snapshots, full regression, build, package verification, source hygiene, and extracted-artifact smoke all pass. UI primitives and geometry are frozen; feature parity may resume only against this frozen UI contract.

## Phase 13 — tool/runtime capability and context correctness

This phase resumes feature parity after the Phase 12 UI freeze. Implementations must follow the documented interaction model state models and contracts, adapting them to TermAgent's existing runtime rather than inventing duplicate subsystems. TermAgent is a general-purpose coding-agent platform; mobile/Termux is a deployment target and portability requirement, not a capability ceiling. The zero-dependency foundation remains an architectural advantage, not a reason to omit high-value capabilities.

### 13A — Tool/runtime audit baseline

- [verified] Create a machine-readable inventory of every TermAgent built-in, plugin, MCP, skill, task, question, permission, and orchestration tool.
- [verified] For each tool, record existing implementation contract, existing implementation contract, input/output schema, permission point, cancellation, concurrency, persistence, context cost, and known TermAgent gap.
- [verified] Classify every gap as critical, high, medium, or intentional TermAgent-specific behavior.
- [verified] Add regression fixtures for every current tool before changing behavior.
- [verified] Keep the parity matrix and implementation decisions in `docs/phases/PHASE13-TOOL-PARITY.md`.

**13A status:** Complete. Baseline artifacts and contract fixtures are in place; the historical aggregate test-runner stall remains separately documented rather than being treated as a feature failure.

### 13B — Read tool: stateful, bounded, coverage-aware reading

- [verified] Add a session-scoped `ReadFileState` cache modeled on TermAgent's read-state/cache pattern.
- [verified] Track canonical path, file metadata, requested ranges, normalized content, partial/full-read state, and last use.
- [verified] Use bounded cache eviction without treating mobile as the design ceiling.
- [verified] Detect exact duplicate reads and return compact cache/unchanged information instead of replaying identical content.
- [verified] Detect overlapping reads and expose existing coverage so the model can continue from uncovered ranges.
- [verified] Return structured line/range/continuation metadata.
- [verified] Enforce byte/line caps independently of requested range.
- [verified] Preserve useful bounded evidence rather than blindly retaining only a prefix.
- [verified] Detect binary files/unsupported encodings before misleading text output.
- [verified] Warm/invalidate relevant caches after writes and edits.
- [verified] Preserve relevant read state through compaction.
- [verified] Add tests for identical, overlapping, changed, partial, full, large, binary, Unicode, and CRLF reads.

**13B status:** Complete. The read-state subsystem is now the basis for future semantic exploration coverage tracking.

### 13C — Write/Edit: stale-state safety and structured mutations

- [verified] Require fresh read evidence for existing-file mutation.
- [verified] Reject writes when the file changed after the read and require a reread.
- [verified] Use atomic/write-if-unchanged mutation semantics.
- [verified] Preserve BOM and line-ending behavior where appropriate.
- [verified] Separate path resolution/containment from mutation and preserve external-directory approval.
- [verified] Preserve exact-match edit semantics with structured replacement counts and diff metadata.
- [verified] Reject empty `oldText`, identical replacements, and ambiguous matches.
- [verified] Support optional `replaceAll` without weakening the default safety rule.
- [verified] Record mutation metadata suitable for undo/review/future LSP integration.
- [verified] Correctly invalidate/seed read state after mutation.
- [verified] Add concurrency, stale-write, BOM, CRLF, permission, diff, and partial-failure tests.

**13C status:** Complete.

### 13D — Search and filesystem discovery

- [verified] Use one shared bounded filesystem-search subsystem for `grep`, `glob`, directory listing, and repository discovery.
- [verified] Prefer ripgrep when available and preserve deterministic Node fallback semantics.
- [verified] Use regex-aware grep semantics.
- [verified] Return structured result/pagination/truncation metadata.
- [verified] Centralize ignored-path and hidden-directory policy.
- [verified] Enforce root/scope containment consistently.
- [verified] Deterministically sort result order by normalized path/line/text before pagination.
- [verified] Test empty, small, large, Unicode, regex, ignored, symlink, and narrow-scope searches.

**13D status:** Complete.

### 13E — Shell/Git execution

- [verified] Use durable structured command execution with task identity, cwd, timeout, exit status, cancellation, and output metadata.
- [verified] Parse likely affected paths/sensitive operations before execution.
- [verified] Retain complete output out-of-band and expose bounded previews.
- [verified] Promote long-running work to background tasks when appropriate.
- [verified] Detect likely interactive commands and fail/transition explicitly.
- [verified] Terminate process trees on cancellation.
- [verified] Distinguish timeout, cancellation, non-zero exit, and signal termination.
- [verified] Preserve argument-aware Git mutation policy and fail closed when classification is uncertain.
- [verified] Add comprehensive execution regression tests.

**13E/13F status:** Complete and verified through the Phase 13 tool parity work.

### 13F — Tool output storage and context budgeting

- [verified] Persist oversized tool output in managed storage with deterministic retention.
- [verified] Keep bounded model previews plus stable retrieval references.
- [verified] Bound by bytes and lines, not only JS string size.
- [verified] Preserve structured metadata and attachments independently from text previews.
- [verified] Make reconstruction idempotent by tool-call identity.
- [verified] Allow deliberate retrieval through `read_file`.
- [verified] Count schemas, calls, results, summaries, skills, and system notices in one context-budget model.
- [verified] Add large-output fixtures that do not trigger avoidable full-session compaction.

**13F status:** Complete.

### 13G — Tool-call lifecycle and provider-turn settlement

- [verified] Durably record tool calls before side effects.
- [verified] Execute local calls through the canonical ToolRegistry path.
- [verified] Persist typed success/failure/provider-executed outcomes.
- [verified] Settle all local tool calls before continuing the provider turn.
- [verified] Preserve tool provenance and provider metadata.
- [verified] Normalize interruption/decline/failure behavior into explicit lifecycle outcomes.
- [verified] Preserve existing provider-stream ordering and incremental publication behavior.
- [verified] Add lifecycle tests for parallel calls, failure, cancellation, provider errors, and incomplete results.

**13G status:** Complete.

### 13H — Compaction/context state

- [verified] Keep durable transcript unchanged while maintaining a bounded active projection.
- [verified] Preserve system instructions and whole recent turns atomically.
- [verified] Preserve tool/task/question/skill state required for continuation.
- [verified] Maintain projection/checkpoint hashes and compaction epochs.
- [verified] Rehydrate relevant state after compaction without re-reading all historical output.
- [verified] Add regression coverage for repeated compaction and context pressure.

**13H status:** Complete.

### 13I — Tasks/subagents/background execution

- [verified] Make task state durable and recoverable.
- [verified] Track child-session linkage, output references, lifecycle, notifications, resume/send-message queues, and scope conflicts.
- [verified] Preserve parent/child cancellation and permission inheritance rules.
- [verified] Keep completion notifications compact and retrieve full output deliberately.
- [verified] Prevent recursive unbounded task spawning by default.
- [verified] Add foreground/background/cancel/timeout/recovery/result retrieval tests.

**13I status:** Complete.

### 13J — Todo, Question, Skill, and workflow tools

- [verified] Make Todo session-owned and durable with structured old/new state.
- [verified] Keep completed history while removing inactive Todo UI from live context.
- [verified] Preserve deterministic verification nudges.
- [verified] Use stable question IDs, structured multi-question requests, answer/reject/cancel states, and durable replay.
- [verified] Keep skills descriptor-first and on-demand, with bounded content and security checks.
- [verified] Keep workflow/verification state separate from ordinary tool text.

**13J status:** Complete.

### 13K — Tool permissions, schemas, and registry architecture

- [verified] Make tool definitions typed/structured with input/output metadata, permissions, read-only/concurrency flags, and provenance.
- [verified] Validate arguments before execution.
- [verified] Make registry selection agent/mode/workflow/context aware.
- [verified] Separate local, plugin, MCP, and provider-hosted tools.
- [verified] Preserve tool provenance through session persistence.
- [verified] Keep permission evaluation resource-aware and external-directory-aware.
- [verified] Add registry/schema/permission/provenance tests.

**13K status:** Complete.

### 13L — Capability gaps and TermAgent-specific replacements

- [verified] Implement established style `apply_patch` with add/update/delete hunks, preflight validation, conditional mutation, batch permission, and explicit partial-failure reporting.
- [verified] Evaluate the implementation `batch` and record the selected-revision result rather than inventing an unavailable core tool.
- [verified] Evaluate the language-server integration and the language-server integration; record the architecture required for a real implementation instead of a fake shim.
- [verified] Evaluate webfetch/websearch as first-class network capabilities rather than permanently excluding them by deployment assumptions.
- [verified] Evaluate the implementation NotebookEdit and record the structured notebook subsystem it would require.
- [verified] Keep `repo_map` as a bounded structural view that complements search/read primitives.
- [verified] Move `verify_project` execution/result handling onto durable TaskManager infrastructure.

**13L status:** Complete. `apply_patch`, permission batching, durable verification, and registry integration are implemented. The selected baseline has no core `batch` or LSP tool; these remain capability candidates rather than missing hacks. TermAgent's richer LSP/NotebookEdit and network features remain candidates for future parity/recovery phases, not discarded because of mobile.

---

# Phase 13M-Preflight — Agent exploration and runtime hardening

This is a required hardening phase inserted before the Phase 13 rollout gate. It exists because the observed 33-tool-call `crypto.py` exploration session exposed a real gap between correct tools and efficient agent behavior.

### 13M-P1 — Canonical tool-call identity

- [verified] Replace raw `JSON.stringify(input)` identity checks with recursively canonicalized input serialization.
- [verified] Ensure object key order cannot create distinct repeat signatures.
- [verified] Normalize only semantically irrelevant representation differences; preserve meaningful values, ranges, paths, and selectors.
- [verified] Include tool name and execution scope in the canonical identity.
- [verified] Exclude ephemeral call IDs, managed output references, timestamps, and renderer-only metadata from repeat identity.
- [verified] Add direct regressions for reordered keys, equivalent defaults, array order where order is semantic, and distinct ranges.

**13M-P1 status:** Complete. the corresponding module now builds recursive stable JSON identities, `ToolLoopGuard` uses the canonical identity with SHA-256, and the agent includes workspace execution scope (`cwd` + scope paths). Focused agent/Phase 13 regression tests pass 159/159; production TypeScript build and all 122 generated JavaScript syntax checks pass; `npm pack --dry-run` includes the new canonical module. The repository-wide suite still reports unrelated failures outside P1 in this verification run; those are not in the changed P1 paths and are not being silently folded into this task.

### 13M-P2 — Read coverage and semantic exploration state

- [verified] Connect existing `ReadFileState`/`FileReadStateCache` evidence to agent-level exploration progress.
- [verified] Record requested range, previously covered ranges, newly covered ranges, and full-coverage status.
- [verified] Detect overlap that yields zero new information.
- [verified] Keep file metadata/version identity so changes invalidate old coverage.
- [verified] Add a structured `ExplorationState` model for discovered files, searches, read coverage, symbols, and meaningful progress.
- [verified] Keep exploration state derived/reconstructible rather than making it a replacement for durable session truth.

**13M-P2 status:** Implemented. `FileReadStateCache` now publishes structured read-coverage evidence to the agent; `ExplorationState` tracks bounded discovered files, read coverage, search novelty, symbols, file versions, and meaningful exploration progress; checkpoint restore reconstructs the derived projection. Focused P2 tests pass 6/6, Phase 13 + P2 integration tests pass 145/145, and the production TypeScript build passes. The final 13M gate later exercised every repository test file in isolation; see `docs/research/PHASE13M-HARDENING-REVALIDATION.md` for the aggregate-runner environment exception. Detailed design rationale and semantics are recorded in `docs/research/PHASE13M-P2-EXPLORATION-STATE.md`.

### 13M-P3 — Semantic no-progress detection

- [verified] Replace output-text/reference-based no-progress identity with a structured progress fingerprint.
- [verified] Track meaningful changes in discovered files, searched queries, read coverage, symbols, mutations, task state, and workflow state.
- [verified] Ensure `tool-output://` references and generated IDs cannot manufacture apparent progress.
- [verified] Make the detector cross-turn and cross-provider-message rather than only current-message local.
- [verified] Add regression scenarios with different syntactic calls producing identical semantic coverage.

**13M-P3 status:** Implementation present; end-to-end gate REOPENED on 2026-09-30. The Build-mode production trace showed that lifecycle-record churn could still manufacture apparent semantic progress after otherwise equivalent reads. The hardening patch removes tool lifecycle records from the semantic fingerprint and adds a direct regression proving different lifecycle IDs/timestamps/output references hash identically when semantic state is unchanged. Current focused hardening coverage passes 4/4 and the production build passes.

### 13M-P4 — Exploration intervention policy

- [verified] On first consecutive semantic no-progress action, emit a precise strategy-change nudge.
- [verified] On the second, reject or constrain the redundant action and recommend a different tool/range.
- [verified] On the third consecutive no-progress action, end the exploration subtask with an explicit reason and collected evidence.
- [verified] Keep the existing global loop guard as an emergency backstop rather than the primary detector.
- [verified] Make thresholds configurable for specialized agents without permitting unbounded values by default.

**13M-P4 status:** Implementation present; end-to-end gate REOPENED on 2026-09-30. The nudge → constrain → stop policy is now exercised by the Build-mode regression. The hardening pass also keeps constrained/failed reads out of `ExplorationState`, because a refusal or execution error is control flow rather than repository evidence. The dedicated intervention tests pass, the hardening regression passes 4/4, and the production build passes.

### 13M-P5 — Exploration routing and agent guidance

- [verified] Strengthen the dedicated Explore agent instructions to prefer `repo_map` for structure when useful, Glob for file-pattern discovery, Grep for content/symbol search, and Read for known paths/ranges.
- [verified] Tell agents to parallelize independent reads/searches where the caller can safely do so.
- [verified] Tell agents to continue from uncovered ranges instead of rereading covered ranges.
- [verified] Tell agents to switch strategy when no new information is gained.
- [verified] Use specialized subagents for broad exploration when that materially improves context efficiency.
- [verified] Keep routing adaptive; do not force a ceremonial repo_map → glob → grep → read sequence on every task.

**13M-P5 status:** `[verified]` production wiring completed in 13N-C. the corresponding module now serves as the authoritative model-facing routing helper for Explore turns and subsequent evidence-tracked rounds. Focused guidance tests and the production build pass. Runtime read/loop enforcement remains authoritative over advisory guidance.

### 13M-P6 — Exploration efficiency telemetry

- [verified] Record internal metrics for tool calls, useful calls, repeated calls, overlapping calls, new files, new ranges, search novelty, and termination reason.
- [verified] Reproduce the 33-call-shaped `crypto.py` exploration workload as an automated fixture.
- [verified] Establish a deterministic target that the reproduction terminates after useful exploration rather than exhausting the global read-only limit.
- [verified] Do not optimize toward a fixed call count if legitimate large-repository tasks require more work; measure semantic progress instead.

**13M-P6 status:** Implementation present; end-to-end gate REOPENED on 2026-09-30. Telemetry remains the runtime evidence layer, and the Build-mode regression now publishes semantic termination plus no-progress counts. The previous production failure means telemetry alone cannot be treated as proof of correctness. Current telemetry and hardening tests pass; full gate disposition is recorded in `docs/research/PHASE13M-HARDENING-REVALIDATION.md`.

### 13M-P7 — Client/runtime preparation for Web View

- [verified] Define canonical renderer-neutral `EventEnvelope` and `CommandEnvelope` schemas in the corresponding module.
- [verified] Define durable versus live-only event classification.
- [verified] Define monotonic durable event sequencing independent of JSONL array offsets.
- [verified] Define command idempotency and expected-sequence/expected-revision semantics.
- [verified] Define authoritative permission/question request state and first-writer-wins resolution.
- [verified] Define reconnect semantics based on durable event sequence plus authoritative snapshot reconciliation.
- [verified] Keep these as architecture/protocol preparation only; do not build the browser UI in this phase.

**13M-P7 status:** Complete at the preparation level. Added the dependency-free the corresponding module contract with validated `EventEnvelope`/`CommandEnvelope` schemas, known durable/live event classifications, independent durable-sequence helpers, command idempotency/fingerprint semantics, stale-state guards, permission/question first-writer-wins wire-state models, and reconnect/snapshot planning. The public `./protocol` package export is now reserved for future browser and VS Code clients. Browser UI, durable SessionStore sequencing, event-bus replay/tail, and HTTP route migration remain intentionally deferred to Phase 14.

### 13M gate

- [verified] Re-run the exact repeated-read fixture across multiple sessions and after compaction.
- [verified] Confirm reordered JSON arguments produce the same repeat identity.
- [verified] Confirm managed output references cannot make semantic fingerprints differ.
- [verified] Confirm legitimate overlapping reads with uncovered lines continue successfully.
- [verified] Confirm a legitimate long exploration task is not incorrectly terminated.
- [test] Build and run the affected runtime/client/protocol regression set.

**13M-Preflight gate status:** REOPENED on 2026-09-30. Dedicated component tests pass, but the Build-mode production trace invalidated the previous end-to-end completion claim. The current hardening evidence and remaining exceptions are recorded in `docs/research/PHASE13M-HARDENING-REVALIDATION.md`.

---

# Phase 13M — Verification and rollout gate

Phase 13M is intentionally separate from 13M-Preflight. Do not start this gate until 13M-Preflight is complete.

### 13M-A — Full parity matrix

- [verified] Run every Phase 13 tool contract against its focused fixtures.
- [verified] Verify built-in, plugin, MCP, provider-hosted, task, skill, question, permission, and workflow paths.
- [verified] Verify provenance, persistence, cancellation, permission, and context-budget contracts.

### 13M-B — Pathological context workloads

- [test] Reproduce the 1,372-line `crypto.py` exploration and verify semantic completion without redundant read loops; current focused fixtures exist, but the real Build-mode environment still needs revalidation.
- [verified] Test repositories from tiny to very large, with overlapping ranges and mixed tool strategies.
- [verified] Exercise repeated compaction, tool-output retrieval, long reasoning, background tasks, and context pressure.
- [verified] Include 10/50/100/500 tool-call scenarios.
- [verified] Include command outputs around 1 MB, 10 MB, and 100 MB with deterministic bounded projections.

### 13M-C — Deterministic replay and recovery

- [verified] Feed identical provider/tool streams into fresh sessions and compare durable projections.
- [verified] Verify event ordering, turn ordering, tool-call identity, task state, question/permission state, and compaction metadata.
- [verified] Test interrupted processes, partial JSONL writes, stale locks, task recovery, and session recovery.
- [verified] Verify replay does not depend on ephemeral tool-output references.

### 13M-D — Interruption boundaries

- [verified] Interrupt before tool execution.
- [verified] Interrupt during tool execution.
- [verified] Interrupt after tool completion but before continuation.
- [verified] Interrupt during provider streaming.
- [verified] Interrupt during compaction.
- [verified] Interrupt during background task settlement.
- [verified] Verify every interrupted state remains reconstructible and does not present false success.

### 13M-E — Runtime/package/release verification

- [verified] Run production build.
- [verified] Run focused Phase 13 tests.
- [blocked] Run complete regression suite; the aggregate runner remains non-terminating and the isolated baseline still has known failures.
- [verified] Run PTY/UI regression suite.
- [verified] Run `npm pack --dry-run` and inspect the package manifest.
- [verified] Run generated JavaScript syntax checks.
- [verified] Run source-hygiene/security scans.
- [verified] Extract the package/release artifact into a clean directory and repeat essential checks.
- [blocked] Verify supported Node/Termux/ARMv7 behavior; portability remains a requirement, not a feature ceiling. Physical ARMv7 hardware execution is unavailable on the current x86_64 verification host.

### 13M-F — Phase 13 completion gate

- [verified] Parity matrix complete.
- [verified] Repeated-read fixture passes.
- [verified] Deterministic replay passes.
- [verified] Interruption/recovery passes.
- [verified] Package/extracted-artifact checks pass.
- [blocked] No unresolved critical/high regression remains without an explicit documented disposition; the reopened exploration/platform gate is still active.

**Phase 13 completion rule:** Do not mark Phase 13 complete until every gate above passes or an explicit exception is documented in the phase report.

**13M rollout gate status:** REOPENED on 2026-09-30. A real Build-mode session contradicted the prior end-to-end completion claim: semantic intervention did not visibly intervene before the legacy exact-repeat backstop. The current patch fixes the observed lifecycle/progress and failed-tool evidence boundaries and adds an end-to-end Build regression plus compaction/restore coverage. Repository-wide per-file verification currently has 65 passing files and 9 pre-existing failing files reproduced against the untouched Phase 14A baseline; the aggregate `npm test` runner still does not terminate reliably. Physical ARMv7 execution remains unavailable on the x86_64 verification host. Full current evidence is in `docs/research/PHASE13M-HARDENING-REVALIDATION.md`.

**Phase 13 status:** REOPENED for 13M end-to-end hardening. Phase 14/Web work remains on hold until the exploration gate is closed again.

---

## 2026-09-30 — Production regression revalidation

The historical 13M completion claim is reopened by a real Build-mode session trace. The earlier Explore-mode trace remains evidence that coverage-aware reading can progress correctly; the two modes must not be treated as one identical failure.

### Behavioral evidence

- Build-mode session: 182 events, 56 tool-call records, repeated `crypto.py` reads, repeated context compactions, and no visible semantic nudge/constrain/stop before the legacy exact-repeat backstop blocked an identical call.
- Explore-mode session: 61 events and monotonic `crypto.py` coverage progression through previously missing ranges. An overlapping request was useful when it contained uncovered lines.

### Root cause identified in TermAgent

1. the corresponding module included tool lifecycle records in the semantic fingerprint. New call/turn/output-reference/timestamp values could therefore look like semantic progress even when exploration state did not change.
2. the corresponding module could feed failed/blocked tool settlements into exploration observation. A refusal is execution control flow, not new repository evidence.
3. the corresponding module treated a partially populated version record as a replacement for complete version evidence, allowing missing fields to disturb previously known coverage.

### Current hardening

- Semantic fingerprints now derive semantic exploration progress from durable domain state rather than lifecycle bookkeeping.
- Failed or constrained tools no longer mutate `ExplorationState`.
- Version changes are detected only from version fields actually present in the new observation, so incomplete metadata cannot erase valid coverage.
- Existing nudge → constrain → stop behavior remains authoritative, with semantic action constraints checked before tool execution.
- A deterministic Build-mode fixture based on the historical `crypto.py` read sequence verifies termination before the historical 19-read sequence is exhausted.
- A forced-compaction regression verifies coverage survives checkpoint persistence and is authoritative after a fresh `Agent` instance is restored.

### Verification evidence

- Production TypeScript build: PASS.
- Targeted Agent/P4/P6 regressions: 29/29 PASS.
- New 13M hardening regressions: 4/4 PASS.
- Repository-wide independent test-file run: 65 PASS, 9 FAIL across 74 test files. All 9 failures reproduce against the untouched `TermAgent-1.18.0-Phase14A.zip` baseline and are outside the changed exploration paths.
- Aggregate `npm test`: still subject to the repository's known non-termination behavior; this is not counted as a passing aggregate gate.
- ARMv7/Termux hardware execution: unavailable on the current x86_64 verification host.

### Gate disposition

The exploration machinery is hardened against the observed Build-mode failure, but Phase 13M is intentionally **REOPENED** until the current behavior is re-run in the real Termux/ARMv7 environment and the remaining repository baseline failures are separately disposed of. Phase 14 Web View work stays behind this gate.
# Phase 13N — the implementation-informed hardening and capability improvements

A complete review of the implementation `0.10.0`  surfaced several practical patterns worth adapting. These are additions to the existing TermAgent architecture, not a replacement implementation. Full notes: `docs/research/TERMAGENT-DESIGN-IDEAS.md`.

### 13N-A — Pre-execution semantic read gate

- [verified] Fix the corresponding module so a fully covered non-exact `read_file` request cannot fall through to a real filesystem read when `FileReadStateCache.lookup()` reports complete coverage.
- [verified] Preserve exact-cache hits, rehydration after compaction, overlap reads with uncovered ranges, and legitimate rereads after file-version drift.
- [verified] Add explicit classification for already-covered ranges where the existing cache result is insufficiently descriptive.
- [verified] Ensure cosmetic arguments cannot bypass the semantic read gate.
- [verified] Add end-to-end tests for `1-100 → 1-50`, `1-100 → 51-100`, `1-100 → 25-75`, and `1-100 → 51-150`.
- [verified] Add compaction/rehydration coverage for fully covered non-exact ranges.
- [verified] Add file-version-drift coverage proving stale coverage is invalidated.
- [verified] Verify constrained/blocked reads are rejected before filesystem execution rather than only after the round settles.

**13N-A status:** `[verified]` implementation and focused regression gate. The combined read-gate/hardening set passes 31/31. This does not close the broader Phase 13M rollout gate. Detailed notes: `docs/research/PHASE13N-A-READ-GATE.md`.

### 13N-B — Evidence-based exploration progress

- [verified] Define an explicit semantic evidence delta produced by each exploration-capable tool.
- [verified] Count new files, new ranges, newly reconstructed evidence, novel search results, symbols, and settled verification facts as meaningful progress only when genuinely new.
- [verified] Keep lifecycle IDs, timestamps, output references, retry counters, and UI-only changes out of progress semantics.
- [verified] Preserve the existing nudge → constrain → stop intervention policy.
- [verified] Keep the exact-identical-call doom-loop backstop as a separate safety layer.
- [verified] Add adversarial tests showing different but fully covered read ranges cannot manufacture progress.

**13N-B status:** `[verified]` at the focused implementation/regression level. `ExplorationState.observeTool()` now emits explicit evidence deltas for reads, searches, and verification; semantic progress excludes rehydration and lifecycle churn; and telemetry exposes the evidence dimensions without turning cosmetic or repeated calls into progress. The 13N-B suite passes 6/6 and the combined focused regression set passes 26/26.

### 13N-C — Production exploration guidance wiring

- [verified] Integrate the corresponding module into the authoritative production `Agent.run()` path.
- [verified] Make guidance consume current prompt intent and current evidence state, including no-progress streak and progress revision.
- [verified] Encourage one-batch independent read/search calls while preserving adaptive routing.
- [verified] Encourage continuation from uncovered ranges and strategy changes after no new evidence.
- [verified] Prevent guidance from becoming a fixed ceremonial `repo_map → glob → grep → read` script.

**13N-C status:** `[verified]` at the focused implementation/regression level. Production `Agent.run()` now injects bounded, dynamic exploration guidance into the provider request for Explore turns and subsequent evidence-tracked rounds. Guidance is recomputed from the current prompt, available exploration tools, `ExplorationState`, and telemetry; it does not mutate semantic state or act as runtime enforcement. The dedicated 13N-C suite passes 3/3 and the production build passes.

### 13N-D — Post-edit verification and verification ledger

- [verified] Research/adapt TermAgent's declarative post-edit hook pattern on top of the existing TaskManager/shell infrastructure, implemented as an opt-in configuration-driven post-mutation verifier rather than a second execution engine.
- [verified] Add bounded post-mutation verification commands with explicit `passed`/`failed`/`timeout`/`cancelled`/`no_command` states.
- [verified] Feed settled verification results into the durable session verification event, workflow observation, `ExplorationState` evidence, and the derived EvidenceLedger.
- [verified] Prevent successful automated verification from triggering redundant same-batch manual re-verification unless explicitly requested; `force=true` performs the explicit rerun.
- [verified] Define an `EvidenceLedger` projection for file coverage, searches, symbols, verification, mutations, tasks, and workflow state with bounded collections and a semantic fingerprint.
- [verified] Preserve the ledger as derived semantic state; `SessionStore` and `TaskManager` remain the authoritative durable truth.
- [verified] Preserve bounded verification previews plus durable task output paths/byte counts/truncation state as out-of-band full-output references.

**13N-D status:** `[verified]` at the focused implementation/regression level. The dedicated verification/ledger suite passes 9/9; the combined Phase 13M/13N focused regression gate passes 38/38. The broader repository aggregate test runner and physical ARMv7/Termux execution remain separate rollout gates. Detailed notes: `docs/research/PHASE13N-D-VERIFICATION-LEDGER.md`.

### 13N-E — LSP verification correctness

- [verified] Model LSP diagnostics as `unknown`, `running`, `provisional`, `clean`, `failed`, `timed_out`, or `cancelled`.
- [verified] Never render an unsettled zero-diagnostic publication as a clean result; an early empty publication remains provisional until quiescence and the minimum-settle policy are satisfied.
- [verified] Add quiescence/budget tests using asynchronous diagnostic publication sequences, including stale-to-final publications and budget expiry.
- [verified] Feed settled/provisional status into the verification ledger and keep diagnostic lifecycle timing/task identity out of semantic fingerprints.

**13N-E status:** `[verified]` at the diagnostic-state/evidence-contract level. The runtime now has a reusable asynchronous diagnostic state machine plus ledger integration, but it does not claim to be the language-server manager itself. Actual LSP process/session management remains the later Phase 16 capability work. Detailed notes: `docs/research/PHASE13N-E-LSP-VERIFICATION.md`.

### 13N-F — Provider reliability audit

- [verified] Re-audit tool-call delta accumulation against current design provider implementations; adapters accumulate partial tool-call arguments by provider-native stream identity before emitting normalized calls.
- [verified] Preserve opaque provider metadata exactly where round-trip requirements exist.
- [verified] Add deterministic retry/backoff fixtures, including `Retry-After`, stalled streams, and cancellation during backoff.
- [verified] Add stream-idle watchdog behavior with explicit user-visible stalled-stream state.
- [verified] Verify provider-specific reasoning parameters remain adapter-specific rather than leaking across providers.

**13N-F status:** `[verified]` at the provider reliability contract level. Typed HTTP errors now preserve status/headers/body and `Retry-After`; retries honor cancellation; SSE streams have a bounded idle watchdog; partial streamed output is never replayed automatically; provider metadata remains opaque; and reasoning options stay adapter-specific. Detailed notes: `docs/research/PHASE13N-F-PROVIDER-RELIABILITY.md`.

**Context-budget note (corrected during Phase 14H):** the 14F6 source does not default `maxContextTokens` to 12,000. `environmentDefaults()` leaves it unset unless `TERMAGENT_CONTEXT_WINDOW` is supplied; the previous `.termagent-example.json` explicitly carried a 12,000-token cap, and a project/global config can retain that explicit override. The active Agent route now resolves the context window from explicit config, provider profile, provider/model `extra` metadata, or a labelled conservative fallback. Check `/context` for the actual source before attributing a particular session's limit. The old fixed `7792` usable-token calculation is not a valid current default.

### 13N-G — Specialist sub-agent hardening

- [verified] Compare current TermAgent task/sub-agent contracts with TermAgent's restricted specialist roster pattern and TermAgent's per-agent permission model.
- [verified] Add explicit built-in specialist role tool allowlists and read-only/restricted-shell policies.
- [verified] Bound concurrent delegation centrally and make maximum delegation depth explicit.
- [verified] Preserve parent/child cancellation, inherited workspace scope, inherited permission rules, durable parent-task linkage, and estimated token usage accounting.
- [verified] Standardize bounded specialist result reports for parent-agent consumption while retaining full durable output separately.

**13N-G status:** `[verified]` for the specialist hardening contract. The specialist roster is production-wired through task/background-agent/parallel-agent creation and worker execution. Repository-wide aggregate tests remain blocked by the pre-existing 13B/13L expectation failures documented in the current regression report. Detailed notes: `docs/research/PHASE13N-G-SPECIALIST-HARDENING.md`.

### 13N-H — Checkpoint/branch UX

- [verified] Add immutable checkpoint UX over authoritative session state.
- [verified] Add checkpoint listing with labels, timestamps, and message counts.
- [verified] Add branch-from-checkpoint commands without copying mutable render state.
- [verified] Test checkpoint replay after compaction, interruption, and reconnect.

**13N-H status:** `[verified]` at the checkpoint/session UX level. Checkpoints persist an immutable message projection plus a durable workspace snapshot; restore appends a `checkpoint.restore` event and reconstructs active history from that point forward; branch-from-checkpoint leaves the source session untouched and can optionally restore the workspace. Checkpoint references accept exact IDs, unique prefixes, and displayed `#N` indexes. Legacy metadata-only checkpoints remain listable but cannot be restored or branched safely. Detailed notes: `docs/research/PHASE13N-H-CHECKPOINT-BRANCH-UX.md`.

### 13N-I — Semantic UI state, visual system, motion and exploration HUD

**13N-I closure rule:** this phase is one cohesive Terminal UI pass. Do not create separate future TODOs for individual theme, banner, animation, or exploration-HUD features.

#### Semantic foundation

- [verified] Promote picker data to structured semantic rows with label/detail/badge/status fields rather than display-string parsing.
- [verified] Cache stable transcript layout and rerender only changed/streaming entries.
- [verified] Register semantic hit targets during rendering for touch/mouse interaction.
- [verified] Ensure busy-state clicks cannot cancel the agent unless they target the explicit interrupt control.
- [verified] Extend the presentation system toward semantic theme tokens shared by future Terminal/Web/VS Code renderers.

#### Visual system completion

- [verified] Replace inconsistent palette names and hardcoded banner colors with the original TermAgent theme catalog and per-theme visual metadata.
- [verified] Add a dedicated theme picker with live preview, commit/rollback, semantic swatches, keyboard navigation, and touch-safe hit targets.
- [verified] Add user/project theme-file loading with validation and safe fallback.
- [verified] Add multiple original banner compositions with width-aware fallback instead of a single startup splash.
- [verified] Add a bounded ambient-effects engine for the banner band, with low-frame-rate redraw and a hard off switch.
- [verified] Add persistent banner style/effect preferences plus full/reduced/off motion modes.
- [verified] Add a reduced-motion accessibility profile that removes decorative shimmer/pulse while keeping state changes visible.
- [verified] Add the exploration HUD as a semantic projection of ExplorationState + ExplorationTelemetry, including file coverage, remaining ranges, discoveries, and verification state.
- [ ] Add the same exploration presentation contract to the future Web renderer without duplicating runtime state.
- [verified] Add accessibility/color-capability regression coverage for the new terminal visual system.
- [verified] Freeze the Terminal UI contracts after the dedicated 13N-I suite and relevant Phase 12 regressions pass.

#### Reconciled interaction completion

- [verified] Semantic Markdown tables with alignment-preserving responsive layout and mobile card fallback.
- [verified] Runtime-owned prompt queue with durable session events, edit/cancel/reorder, executing-vs-queued presentation, and stale execution recovery.
- [verified] Composer remains usable during agent turns with context/provider/model/state/queue information and responsive density.
- [verified] User messages use a separate semantic surface from the composer.
- [verified] Session-changing commands cannot race an active turn.
- [verified] Legacy experimental Markdown test now exercises the current renderer rather than the obsolete preview build.
- [verified] Parse text-encoded tool calls before transcript projection using incremental protocol framing rather than renderer masking.
- [verified] Reconcile split/incomplete XML, resolve names against the live tool registry, and route recovered calls through the existing permission/lifecycle executor.
- [verified] Keep native provider calls and text-recovered calls in one semantic call stream with no protocol markup leakage.

**13N-I status:** `[verified]` for the Terminal UI presentation layer and provider text-tool compatibility hardening. Themes, banner variants, bounded effects, motion modes, exploration HUD, semantic interaction, visual fallbacks, and text-tool protocol recovery are implemented and covered by focused regression tests. The future Web renderer remains a Phase 14 concern. Detailed notes: `docs/research/PHASE13N-I-SEMANTIC-UI-VISUAL-SYSTEM.md`.

### 13N-J-C — Shell service/process semantics

- [test] Keep semantic no-progress detection scoped away from operational shell/write rounds so distinct command attempts do not inherit an exploration stagnation streak.
- [test] Preserve descendants intentionally launched with an unquoted shell `&` after the shell leader exits, while retaining cleanup for unintended descendants and termination paths.
- [test] Surface EADDRINUSE as structured shell metadata plus model-facing guidance to inspect or reuse the existing service instead of launching another copy.

**13N-J-C status:** `[test]` after focused agent/process/shell regressions and a clean TypeScript build. Physical Termux/ARMv7 behavior remains unverified on the x86_64 host.

### 13N-J — Mobile process/release hardening

- [verified] Audit managed process cleanup for descendant-held pipes, process groups, bounded tails, stdin timeouts, and stop semantics. See `docs/research/PHASE13N-J-A-PROCESS-LIFECYCLE.md`.
- [verified] Add target-aware ARMv7 Android/Termux release automation with explicit Android ABI/target metadata, deterministic target-labeled bundles, and an ARMv7 QEMU CI smoke path.
- [verified] Add SHA-256 manifests and prebuilt-first installation with source-build fallback, target self-identification, and checksum verification before extraction.
- [ ] Run `termagent-device-smoke` on the real Termux ARMv7 phone before declaring platform support complete.

### 13N gate

- [ ] 13M read gate is closed first; no Web View implementation begins before redundant reads are blocked pre-execution.
- [ ] Evidence progress survives compaction/restart and does not treat lifecycle churn as semantic progress.
- [ ] Exploration guidance is either production-wired or explicitly retired.
- [ ] Verification ledger and post-edit verification tests pass.
- [ ] Provider retry/stream/cancellation fixtures pass.
- [ ] Structured UI/performance changes preserve the frozen Phase 12 contracts.
- [ ] ARMv7/Termux evidence is real when the platform is touched.

# Phase 14 — Runtime Reliability, Context, Provider Platform and Web View

Web View is a first-class client of TermAgent's canonical runtime. It is not an ANSI mirror. The browser, terminal, and future clients must observe and mutate the same session state through semantic events and commands. Phase 14 also closes reliability gaps exposed while using the runtime on a real repository: context capacity and compaction, instruction/skill continuity, background-agent orchestration, provider configuration, session-state locking, and live event delivery. These are shared-runtime concerns, not separate terminal-only or browser-only features.

**Phase 14 status: REOPENED / P0 reliability work added.** Phases 14A–14E have host-side implementation and focused regression evidence, and Phase 14F.1/.2/.3/.4 have verified partial sub-gates for owner fencing, SSE reconciliation, terminal daemon attachment, and cross-client state projection. The session UI showed `ctx 5k/12k`, and the supplied example configuration previously contained a 12K `maxContextTokens` cap; the 14F6 source default itself does not hardcode 12K. An existing project/global `maxContextTokens` or `TERMAGENT_CONTEXT_WINDOW` override can still intentionally cap a route, so `/context` provenance and the effective config must be checked before attributing a particular session’s cap. The uploaded 759-event session records 50 compaction events, while child-agent failures are not reliably fed into an already-running parent turn, child provider credentials can be omitted when only an in-memory key exists, the session-state lease can exhaust its acquisition window, and tool events can be persisted but not become visible in the live Web View until reconnect. These findings reopen the relevant 14B/14F live-delivery validation and require the new 14H–14J work below. Phase 14 remains incomplete until these issues, full terminal/browser parity, cross-client interaction/cancellation and recovery, performance measurements, the repository-wide regression gate, and physical mobile/deployment validation are closed.

### 14A — Canonical event log and interaction model

- [verified] Introduce a durable monotonic session-event sequence independent of JSONL array indexes.
- [verified] Make `SessionStore.append()` assign and persist the authoritative durable sequence atomically with the event.
- [verified] Define public durable event types for session lifecycle, user/assistant messages, reasoning/tool lifecycle, tasks, Todo, permissions, questions, compaction, mutations, diffs, skills, and provider state where user-visible.
- [verified] Define explicit live-only event types for high-frequency streaming deltas, activity, heartbeats, and connection state.
- [verified] Define `EventEnvelope` versioning and validation in the corresponding module.
- [verified] Define `CommandEnvelope` with `commandId`, `clientId`, `sessionId`, optional expected sequence/revision, kind, and payload.
- [verified] Make command handling idempotent and deterministic where duplicate delivery is possible.
- [verified] Define first-writer-wins semantics for permission/question resolution.
- [verified] Make pending permission/question requests durable/reconstructible rather than existing only inside an HTTP handler closure.

**14A status:** Complete. `SessionStore` now writes authoritative sequence/event metadata under the existing cross-process session-state lease, exposes durable event envelopes and paged replay by durable cursor, and retains compatibility mapping for legacy records that predate explicit sequence metadata. `CommandLedger` provides per-session/client/command idempotency, semantic command fingerprints, stale expected-sequence/revision checks, and durable receipts. Permission/question requests are reconstructed from session events and resolve with first-writer-wins semantics. Live-only event types remain unsequenced and non-durable. An incomplete final JSONL write is repaired before a subsequent append; newline-terminated corruption fails closed rather than being silently discarded.

### 14B — Event bus and reconnect-safe streaming

- [verified] Add a runtime-owned session event publisher/subscriber boundary.
- [verified] Replace the current 250 ms JSONL polling SSE implementation with race-free replay-then-tail semantics.
- [verified] Replay durable events after a supplied sequence cursor, then subscribe to newly committed durable events without gaps.
- [verified] Send a connection/ready frame that identifies the current durable sequence.
- [verified] Preserve heartbeat and explicit connection-state semantics.
- [verified] Ensure transport disconnects do not mutate session truth.
- [verified] Add an authoritative session snapshot endpoint for reconciliation after missed live-only events, alongside the existing context endpoint.
- [verified] Add reconnect/race regression coverage at the replay→tail handoff, cursor validation, and subscriber cleanup boundaries.

**14B status:** `[reopened for live end-to-end validation]` The runtime publisher/subscriber, replay→tail handoff, heartbeat/connection frames, cursor validation, snapshot reconciliation, reconnect behavior, and subscriber cleanup have focused regression coverage. However, the user-observed Web View session did not display tool calls while the agent was running; those calls appeared after the agent was stopped and the runtime reconnected. The transport/reducer path must be traced end-to-end and proven live before this sub-gate can be considered closed. Existing focused tests remain useful evidence but do not override this production symptom.

### 14C — HTTP API and dependency-free client SDK

- [verified] Refactor the corresponding module so route functions only adapt HTTP to canonical commands/services.
- [verified] Define stable session, history, event-stream, permission, question, task, diff, context, and runtime-status endpoints.
- [verified] Prefer durable history + durable event stream as the public synchronization contract.
- [verified] Add a typed dependency-free client API in the corresponding module for all Web View operations.
- [verified] Implement a fetch-based SSE reader with explicit auth headers and reconnect support; do not require browser `EventSource` when header-based auth is needed.
- [verified] Keep the protocol usable without the browser and without VS Code.
- [verified] Add schema/route drift tests.

**14C status:** `[verified]` implementation and focused HTTP/client regression gate. The stable plural checkpoint-create route was corrected after route-drift testing exposed the legacy singular-only handler. Phase 14C does not close the overall Phase 14 gate; browser implementation, security/pairing, two-way mirror verification, and the separate 13N rollout/platform gate remain open.

### 14D — Browser Web View application

**Status:** `[IMPLEMENTED; integration blocker closed by 14E.1; device validation open]`. The host-side browser application and focused rendering/client tests exist. Phase 14E.1 now connects the server-owned `PermissionGate` to the canonical durable interaction state, so browser Allow/Deny settles the exact wait awaited by the original tool execution; the server runtime no longer falls back to stdin for these requests. Physical Android/Brave behavior and live-provider interaction remain unverified. See `docs/phases/PHASE14E1-PERMISSION-RESOLVER.md` and the original source assessment for the pre-fix diagnosis.

- [verified] Add the browser application under `web/` without coupling it to Node runtime modules.
- [verified] Implement initial bootstrap/session discovery.
- [verified] Implement transcript projection from canonical events/state.
- [verified] Implement streaming assistant output from live events with durable completion reconciliation.
- [verified] Implement tool cards, expandable tool input/output, paths, task state, reasoning/activity, and diffs.
- [verified] Render permission/question surfaces from durable interaction state; Phase 14E.1 proves the browser decision resumes the original server-owned permission wait and the original tool call.
- [verified] Implement session switching, new sessions, abort, saved-session resume, compact, undo/redo, task inspection/continuation, and exposed session commands.
- [verified] Implement browser-local presentation state such as collapsed cards, scroll-follow, focus/theme preferences, panels, and responsive layout.
- [verified] Add accessible keyboard navigation and responsive layouts without changing runtime contracts.

**14D implementation notes:** the uploaded v4 prototype remains unchanged under `web/prototype/`; `web/app/` uses its exact stylesheet as the foundation and binds the layout to the existing typed client and durable event protocol. Focused verification is documented in `docs/phases/PHASE-14D-REPORT.md` and `docs/research/PHASE14D-WEB-VIEW.md`.

### 14E — Security, pairing, and remote access (IMPLEMENTED; deployment validation open)

**14E.1 status: `[verified]` permission resolver integration.** The server-owned gate awaits the canonical durable interaction state. Browser commands do not own a second promise: they commit through `SessionStore`, notify the runtime-local event bus, and settle the same wait that is already inside `PermissionGate.check()` / `ToolRegistry.execute()`. See `docs/phases/PHASE14E1-PERMISSION-RESOLVER.md`.

- [verified] Wire the server `PermissionGate` requester to the same durable `SessionStore` interaction resolution that HTTP/browser clients use; remove the server fallback to interactive stdin for server-owned permission requests. Browser allow/deny settles the original tool-call wait.
- [verified] Cover once/always/deny, first-writer-wins races, duplicate commands, stale/wrong-session IDs, timeout, cancellation/abort, graceful server shutdown and restart reconstruction, browser disconnect/reconnect, and concurrent requests at the 14E.1 integration boundary. Abrupt-crash orphan reconciliation remains deferred until 14F provides exclusive owner fencing.
- [verified] Keep local browser access as the default deployment mode; refuse non-loopback binds unless secure remote authentication is explicitly configured.
- [verified] Add one-time device pairing, opaque hashed device tokens, expiry, revocation, authenticated client identity, and workspace/session/task scopes.
- [verified] Validate Host/Origin and state-changing request provenance; bearer-only Authorization avoids ambient-cookie CSRF, with Fetch Metadata, JSON-only mutations, no CORS, and no URL credentials.
- [verified] Add request/mutation/pairing rate limits, pairing brute-force protection, command-scope authorization, bounded audit events, and safe error/log redaction.
- [verified] Keep provider credentials, raw process environment, custom-agent prompt bodies, token hashes, and unrelated configuration values out of browser projections.
- [verified] Security-test unauthenticated remote access, expired/revoked tokens, replay, wrong scope, bad Origin/Host, cross-site/CSRF-style requests, duplicate commands, and stale interactions.

**14E implementation status:** the code-level permission, pairing, TLS/origin, bearer-token, expiry/revocation, workspace-scope, and command-scope requirements have focused host-side evidence. The combined Phase 14A–14E.1 plus server regression set passes 43/43; the production build, release-artifact verification, and package dry-run pass. The repository-wide test command remains not green because of the known `/auto` CLI assertion and the aggregate runner timeout; no full-suite pass is claimed. Physical Android/Brave and production-network deployment checks remain open. The Web View currently supports self-revocation; revoke-other-device administration is a documented limitation. Physical Android/Brave validation remains open. Phase 14F.1 now adds workspace owner fencing and post-lock restart interaction reconciliation. See `docs/phases/PHASE14E-SECURITY-PAIRING-REMOTE-ACCESS.md` and `PROGRESS.md`.

### 14F — Two-way terminal/browser synchronization (REOPENED / P0; Option A ACCEPTED)

**Runtime topology decision (2026-11-01):** the project owner selected **Option A — one long-lived TermAgent runtime daemon**. It is the only owner of Agent instances, active turn controllers, PermissionGate waiters, SessionStore writes, TaskManager workers, providers and the runtime event bus. Terminal and browser are clients. See accepted `ADR-019`.

- [verified] Introduce the daemon lifecycle and exclusive workspace owner lease with process identity, local owner discovery, authenticated health/heartbeat metadata and stale-owner recovery. A second launch fails clearly with owner mode/PID/endpoint instead of silently creating a competing runtime. After acquiring the lease, startup reconciles orphaned pending permissions/questions and marks unmatched turns interrupted. See `docs/phases/PHASE14F1-DAEMON-OWNERSHIP.md`.
- [verified, partial] The interactive terminal now attaches to a ready workspace daemon before constructing local Agent state; standalone mode remains available when no server owns the workspace. The daemon-client command catalog and rich TTY parity are still incomplete. See `docs/phases/PHASE14F3-TERMINAL-DAEMON-CLIENT.md`.
- [verified, partial] Attached terminal prompts, queue operations, session operations, interactions and turn controls use the existing typed `TermAgentClient` command/event protocol over HTTP/SSE. Advanced standalone-only commands and full UI parity remain open.
- [verified] The daemon remains the only live runtime writer; `SessionEventBus` is a wakeup mechanism and JSONL + monotonic sequence is durable truth. Queue worker execution is daemon-owned; no cross-process event broker was added.
- [verified] Make SSE replay/tail recover from reconnect, slow consumers, write backpressure and live-buffer overflow; emit an explicit gap/reconciliation condition instead of silently dropping transient frames. Durable JSONL is replayed from the last sequence; a 1-second poll supplements process-local wakeups; live overflow emits a gap that triggers snapshot reconciliation. the durable session-event `writeSse()` path serializes writes through Node's `drain` signal. See `docs/phases/PHASE14F2-DURABLE-SSE-RECONCILIATION.md`.
- [verified, partial] Terminal interrupt/cancel and abort use daemon API commands that reach the daemon-owned active controller. Full cross-client cancellation/race coverage remains open.
- [verified; host 3-client E2E] Open terminal and Web View on the same session simultaneously and verify messages, reasoning/activity, tool calls/results, Todo, tasks, diffs, queue, checkpoints, permissions, questions, metadata and run status converge (`tests/server/phase14f-multiclient-convergence.test.mjs`, `tests/phase14i-live-agent-multiclient.test.mjs`).
- [verified; host 3-client E2E] Resolve permission from browser and question from terminal; verify both surfaces converge to the same durable winner. Verify terminal permission controls route through the same daemon interaction resolution.
- [verified; host E2E] Test two browsers plus terminal, duplicate commands, conflicting responses, queue edits, session switch, cancellation, daemon crash/restart, stale lock recovery and client attach/detach.
- [verified; host E2E] Disconnect Web View during streaming and reconnect from the last durable sequence; reconstruct state after browser and daemon restarts with explicit active-run recovery semantics.
- [ ] Run physical Android/Brave/Chrome tests for keyboard, viewport, orientation, dialogs, scrolling, background/foreground, offline/online, network handoff and long transcripts.

**14F exit criteria:** one enforced runtime owner; terminal and browser are clients of that owner; every client observes the same durable state; permission/question decisions are deterministic; cancellation reaches the owning daemon; reconnect and daemon recovery are documented and tested.

**14F.1 implementation status — `[verified]` owner foundation only (2026-11-01):** `src/server/daemon-owner.ts` creates a workspace-keyed exclusive lease with a random owner/token identity, PID and Linux process-start identity, safe metadata registration, heartbeat, stale-owner recovery guard, and compare-before-release. `serve()` and the standalone REPL acquire the same lease before runtime construction. `/health` publishes the safe owner projection and endpoint. On fenced startup, `SessionStore.recoverOrphanedRuntimeState()` durably cancels stranded permission/question requests and records unfinished turns as `interrupted`. Eleven focused tests (10 owner tests + 1 server-owner integration test) and the TypeScript build pass. The terminal currently fails clearly when a server already owns the workspace; it is not yet a shared-runtime client. Phase 14F's terminal attachment, true simultaneous browser/terminal convergence, and device tests remain unchecked. Full report: `docs/phases/PHASE14F1-DAEMON-OWNERSHIP.md`; upstream adaptation: `docs/research/PHASE14F-UPSTREAM-DAEMON-OWNER-ADAPTATION.md`.


**14F.2 implementation status — `[verified]` durable SSE/reconciliation sub-gate (2026-11-01):** `SessionEventBus` now reports timed wakeups and transient overflow; the SSE tail combines local wakeups with a 1-second durable JSONL poll, writes serially through response drain, and emits a `gap` frame when bounded live delivery drops frames. The Web View fetches a canonical snapshot on a gap without advancing its durable cursor from that frame. Upstream OpenCode V2 event-stream architecture was studied and adapted without adding a second feed abstraction or cross-process event broker. Focused event-stream/Web View tests pass 13/13; the full Phase 14A–14F focused set is recorded in `PROGRESS.md`. Terminal daemon-client attachment, shared command handling, full cross-client convergence and physical Android/Brave tests remain open. Report: `docs/phases/PHASE14F2-DURABLE-SSE-RECONCILIATION.md`; research: `docs/research/PHASE14F2-UPSTREAM-EVENT-STREAM-ADAPTATION.md`.

**14F.3 implementation status — `[verified, partial]` terminal daemon-client convergence (2026-11-03):** `src/cli/repl.ts` now attaches to an existing ready server owner before local runtime construction; `src/cli/daemon-client.ts` uses the existing `TermAgentClient` for prompt queueing, sessions, queue controls, interruption/abort, history operations and durable SSE/live events. Daemon-owned queue workers execute attached terminal prompts. Terminal pairing persists a workspace-bound device credential atomically with POSIX 0700/0600 permissions; `/device revoke` revokes and removes it. Auto-attach is loopback-only. `SessionStore` now uses `AsyncLocalStorage` for async-chain mutation reentrancy, and queue execution is kicked after the command ledger transaction completes. Durable assistant history repairs incomplete transient streaming. The daemon-client command catalog remains smaller than the standalone REPL, and rich TTY permission/question flows, full UI parity, remote attachment, detach/restart recovery with live clients, two-browser coverage and physical Android/Brave validation remain open. Focused Phase 14A–14F suite: **63/63 PASS**; F3 + owner integration: **7/7 PASS**. `npm test` remains not green: the `/auto` integration assertion fails alone; a Phase 13G failure seen in the aggregate run passed on isolated rerun; aggregate run timed out at test 203 after 600s. Reports: `docs/phases/PHASE14F3-TERMINAL-DAEMON-CLIENT.md`, `docs/research/PHASE14F3-UPSTREAM-TERMINAL-DAEMON-CLIENT-ADAPTATION.md`.


**14F.4 implementation status — `[verified, partial]` cross-client state convergence (2026-11-03):** `TerminalUI` now hydrates tool-call/result history by stable provider `callId`, and live/durable lifecycle updates reconcile concurrent same-name calls independently. The call ID is propagated through runtime activity/SSE and permission interaction projections so the terminal can associate a permission with its exact requesting tool call. A non-TTY attached terminal is passive and no longer auto-denies/cancels browser-owned interactions; failed interaction resolution remains retryable until durable state confirms settlement. Attached-mode `/diff`, task inspection, task cancellation, checkpoint/list/restore/branch commands use existing daemon APIs. New regressions cover call-ID hydration, passive-client question ownership and daemon diff/task/checkpoint/branch commands. Focused Phase 14 suite: **66/66 PASS**; build, distribution verification, version, browser syntax and package dry-run pass. Full repository test suite, rich interactive TTY parity, two-browser + terminal concurrency, client detach/reconnect and daemon crash/restart with live clients, and physical Android/Termux/Brave/Chrome validation remain open. Report: `docs/phases/PHASE14F4-CROSS-CLIENT-STATE-CONVERGENCE.md`; upstream adaptation: `docs/research/PHASE14F4-UPSTREAM-CLIENT-STATE-PROJECTION-ADAPTATION.md`.

### 14G — Optional WebSocket transport

**Status: DEFERRED.** Do not implement WebSocket in the current roadmap. Keep HTTP/SSE as the authoritative transport. Reopen only if measured end-to-end profiling shows an interaction/throughput problem that batching, incremental rendering, backpressure, and reconnect changes cannot solve.

### Phase 14 performance and mobile sub-gate

Before transport changes, collect reproducible p50/p95 and sample counts for: prompt submit→ack, agent start→first event, provider first token→browser, tool start→result, permission click→agent resume, SSE publish→browser receipt, event receipt→DOM render, session switch→ready, and cancel click→execution stopped. Correlate timestamps with request/command/event IDs; never infer numbers from user perception.

Then profile and address: repeated snapshot/status/Todo/queue/context/diff/task/checkpoint request fan-out; 160 ms durable-event refresh bursts; full transcript `innerHTML` reconstruction and repeated Markdown parsing on each text/reasoning delta; SSE `res.write()` backpressure; silent 128-frame live-buffer eviction; tab visibility/background reconnection; and incremental mobile rendering. Do not adopt WebSockets without benchmark evidence.

### 14H — Model-aware context, memory continuity, and instruction loading

**Purpose:** Remove TermAgent's artificial context ceiling and stop large-repository work from repeatedly rediscovering the same files. Extend the existing `context/budget.ts`, `context/state.ts`, `context/exploration.ts`, `context/evidence-ledger.ts`, `agent/compaction.ts`, `agent/compaction` checkpoint projection, instruction loader, and skill catalog. Do not replace these systems with a new memory subsystem.

- [implemented; focused tests pass] Resolve the effective input context window and output-token limit from the selected provider + model + endpoint/route metadata. Precedence is explicit user override → provider-profile metadata → provider/model `extra` metadata → clearly labelled 128K conservative fallback. `/context` reports source provenance; catalog/route-backed metadata expansion remains part of 14J.
- [implemented; focused tests pass] Remove the fixed 12K cap from the shipped example configuration and use route-aware capacity. The screenshot displayed `ctx 5k/12k`, but source inspection shows there is no global 12K default in `environmentDefaults()`; the prior example file explicitly carried `maxContextTokens: 12000`, and existing local config can still carry that intentional override. `/context` now identifies `user-config` and explains how to remove it. Actual route/catalog metadata coverage remains open. Note: 14F6 defaults `maxContextMessages`, `maxContextBytes`, `contextRecentTokens`, and `repoMapTokens` to `0`; these are not defaults of 80/36KB/3000/2600.
- [partially implemented; component breakdown is visible in `/context`] Complete one request-budget calculation for system prompt, project instructions, repository map/retrieval, skill descriptors and loaded skill bodies, tool schemas, tool calls/arguments, tool results, prior summaries, recent messages, images/multimodal payloads, reasoning, output reserve, and provider-specific framing/overhead. Multimodal and adapter-specific costs still need authoritative accounting.
- [implemented; focused tests pass] Normalize provider-reported usage for Anthropic, OpenAI-compatible Chat/Responses-style aliases, and Gemini. Cache/reasoning breakdowns remain subsets when the provider's input/output totals are inclusive; Anthropic's separately reported cache counts are added to effective input exactly once. `/context` exposes the latest provider report and estimate drift for the current process. Anthropic and Gemini now have optional provider-native input-count preflight on near-budget requests; OpenAI-compatible routes and unsupported gateways retain local estimation. This is not a universal tokenizer, and exact media payload/framing overhead remains open. Sanitized per-request usage is persisted as a durable provider event and restored into `/context` when a session is resumed (forks use the child's own history and do not inherit a parent measurement); a session-scoped durable aggregate is now exposed through the existing context snapshot and terminal/Web View `/usage` surfaces. The aggregate separates provider-reported and estimated requests, preserves inclusive token totals, reports cache/reasoning/tool-use breakdowns and weighted estimator drift, bounds route cardinality, and deliberately does not guess pricing. Workspace-wide aggregation and clean-equivalent drift replay remain open. A failed provider retry discards usage from the failed attempt.
- [partially implemented] Context and repository allocations use the resolved model window, output reserve is resolved separately, and physical payload/file/path caps remain independent safety limits. Audit every compaction threshold, recent-turn reserve, instruction/skill/schema share, and route-specific overhead at small, medium, 500K, and 1M windows before calling the scaling policy complete.
- [implemented] `maxContextMessages` is deprecated and ignored; the source has no active history-trimming consumer. Retain whole turns and valid assistant-tool-call/result groups, and compact based on the effective request budget.
- [partially implemented; focused tests pass; physical Termux validation open] Automatic compaction uses the complete `accountContext()` request estimate plus the latest durable provider-measured context anchor and an estimate of content added since that measurement. New provider usage events retain `estimateRequestTokens`; older records remain compatible through the message-estimate/schema fallback. A bounded median correction uses up to five recent samples for the exact provider/model/context-window route and never changes a global tokenizer multiplier. Successful micro-prune/full compaction now starts a new calibration epoch: clear the previous measured baseline and rolling samples, then warm-start the first request with a 75%-toward-prior ratio; the first new same-route usage measurement replaces that prior. Route changes still clear calibration completely. Two chronological Mercury-3 datasets (110 and 70 captures) show lower mean/P95 absolute replay error for this decayed prior than either full carry or full reset, but both are single-route and usable-budget misses remain; keep this policy under validation. Native Anthropic `messages/count_tokens` and Gemini `:countTokens` preflight remains available near 72% of usable capacity and the compacted request is recounted. Final/no-tool response branches now run the post-provider-response compaction hook before returning Ready. UI local/recomputed context figures carry `~`; provider-reported usage stays unmarked. OpenAI-compatible routes without native count rely on durable measured baselines after the first successful response. Exact wire framing, media attachment accounting, provider-specific hidden framing and physical provider verification remain open. Explicit provider overflow recovery remains one bounded compact-and-retry attempt for 400/413/422 context-limit responses.
- [partially implemented; focused tests pass] Improve compaction quality and continuity. The fitted summary retains all 11 structural headings, preserves original bullet/section association, prioritizes current state, deduplicates repeated facts, and keeps tool-call/result groups atomic. A four-cycle test verifies objective, requirements, decisions, exact file references, active Todo, verification evidence, budget, and complete tool units. Broader machine-state and real-trace multi-cycle audits remain open.
- [partially implemented; selective micro-prune implemented and tested] Summary fitting now uses section-aware prioritization, all structural headings, original line order, recent evidence, and duplicate suppression. Safe micro-pruning now removes only old successful archived read-only results while retaining a durable output reference; broader transcript-shortening levels and hierarchical summary merging still need validation against very long histories.
- [implemented; focused tests pass] Restore bounded read coverage into the next `Agent.run` from durable context checkpoints, revalidate current content by streaming SHA-256 plus scope/realpath/stat/line-count checks, and rehydrate only previously inspected ranges within a small prompt-evidence budget. Existing exploration/evidence/workflow/task projections are restored from machine state. Broad repository index cache warm-recovery and daemon recovery stress tests remain open.
- [implemented; focused tests pass] Repository map/retrieval allocations already scale with the resolved model window and retain independent resource ceilings (map ≤64K tokens/800 paths; retrieval ≤48K tokens/192KB/24 files, with per-file byte bounds). Explicit `repoMapTokens`/`maxContextBytes` overrides remain available. [ ] Add large-repository stress/quality coverage for prioritization, symbol/reference coverage, pagination, and index warm-recovery; do not remove mobile payload safety caps or dump the entire repository.
- [partially implemented] The existing bounded `ExplorationStateSnapshot` is persisted in context machine state and restored at the next `Agent.run`; it tracks discovered paths, inspected ranges/file identity, search signatures/results, symbols, verification facts, and progress. The evidence ledger separately preserves verification, task, mutation, and file evidence. Still audit whether dependency edges and durable output references are adequately connected to the working set, and prove no broad scan repeats after daemon restart/compaction.
- [implemented; focused tests pass] Existing hierarchical loader resolves global and root-to-workspace instruction files, then discovers nested instruction scopes for paths actually touched and persists their references. Restored paths are realpath-checked against workspace/global roots. Full ancestor precedence/conflict diagnostics, multi-agent scope tests, and large nested-tree stress remain open.
- [implemented; focused tests pass] Keep existing descriptor-first/progressive-disclosure loading. Persist loaded skill IDs/digests/paths and restore unchanged skill bodies after a new Agent.run/compaction; restored skill content now receives its explicit-skill context allocation even without a fresh explicit invocation. Preserve security/provenance checks; large skill catalogs and near-budget restoration remain open.
- [partially implemented] The four-cycle fixture exercises repeated compaction with oversized multi-turn inputs, and a separate 10,000-module fixture covers 10,002 repository paths, graph extraction, prioritization, bounded rendering, and warm-index reuse. Still add >80-message histories, multiple tool-schema sizes, nested `AGENTS.md` trees, explicit skills and near-budget combinations at several model windows, then verify memory bounds on Termux.
- [implemented; focused tests pass] Add opt-in, local provider-request trace capture at the existing `Agent.run()` → provider adapter boundary and an offline estimator replay analyzer. Captures preserve exact request messages/tool schemas, normalized provider usage, optional native input count, route/window provenance, estimator breakdown, and response/tool-call data; request hashes are verified before replay. Capture is disabled by default, writes atomic `0600` files in a `0700` directory, rejects records over 32 MiB, and never serializes provider configuration credentials or endpoint config. Exact prompt/response content is intentionally retained for token comparison and may itself contain pasted secrets or personal data; operators must keep traces private and review before sharing. The analyzer reports usage presence but cannot independently attest live provider origin. Two user-supplied Mercury-3 datasets are paired with durable session logs: 110/110 and 70/70 exact request/event matches, three and two completed compactions respectively. The 70-capture run contains two 84K usable-budget crossings and is accompanied by a screenshot of the application preflight guard at 84,100 > 84,000 after tool/schema bounding. The shadow replay compares carry/reset/decayed epoch policies; 75%-toward-prior decay gives the best mean/P95 absolute error across these two datasets, but both remain single-route and still show budget-crossing misses. See `docs/research/PHASE14H-REPLAY-ANALYSIS.md`, `docs/research/PHASE14H-CALIBRATION-EPOCHS-2026-11-12.md`, and `tools/phase14h-provider-trace-replay.mjs`.
- [implemented; regression tests pass] Reconcile dedicated durable `provider.usage` records in `tools/phase14h-session-replay.mjs` using the existing `aggregateProviderUsageEvents()` helper. Preserve compatibility with legacy usage embedded in `provider.turn`, avoid counting both representations for the same turn/round, and validate round identifiers without null/blank-to-zero coercion. The user-supplied 136-event session now reports 11/11 provider rounds with usage, 17/17 tool-result pairs and 3 baseline checkpoints; it has no compaction event and does not close the clean-equivalent compaction A/B gate. Single-route estimator drift is diagnostic only; do not apply a global multiplier. See `docs/research/PHASE14H-REPLAY-ANALYSIS.md`.
- [implemented; regression tests pass] Fix the provider-measured compaction gap using OpenCode's measured-plus-estimated compaction anchor pattern and OpenClaude's explicit output/headroom and failure-guard principles. The current `Agent.run()` reuses durable `provider.usage` reports, estimates only the delta since the latest report, uses a bounded route/model/window-specific correction from up to five samples, and performs compaction after final/no-tool responses before returning Ready. Old usage records remain compatible; route switches invalidate the baseline. Add `estimateRequestTokens` to new durable reports and mark reconstructed UI usage with `~`. Regression tests cover resumed OpenAI-compatible sessions and oversized final responses. The second supplied 1,024-event log has 90/90 provider-usage records and 0 compactions; replaying it is diagnostic only and does not itself validate the patched runtime. Upstream: https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/compaction.ts and https://github.com/Twigpine/openclaude/blob/main/src/services/compact/autoCompact.ts.
- [implemented; focused regression tests pass; real provider rejection unverified] Add bounded first-request overflow recovery at the existing provider stream boundary. Classify only explicit context-limit failures on HTTP 400/413/422, force one compact to a 72% usable-budget target, persist `provider-context-overflow` compaction events, and retry the request once using the compacted history. A second overflow is surfaced instead of looping; unrelated 400s, auth/rate-limit errors and cancellation do not enter this path. Reuse the existing `ProviderHttpError`, `Agent.run()` retry flow, `maybeCompact()`, and `compactMessages()`; no second retry or compaction subsystem. Upstream review: OpenClaude `autoCompact.ts` forced overflow reason and failure-cooldown design plus `compact.ts` bounded prompt-too-long retry/truncation; TermAgent adapts the safe compact-and-retry subset to its summary compactor. Tests cover common error signatures, unrelated errors, and end-to-end one-time recovery. The supplied screenshot is an application-level post-bounding preflight guard, not a provider rejection; obtain provider-backed overflow evidence before accepting the recovery path.
- [historical traces replayed; deterministic controlled policy harness implemented; provider-backed clean equivalent still open] The supplied 759-event/50-compaction trace and 415-event companion were replayed through the existing SessionStore projection. A new offline harness runs the same canonical route, schema, ordered messages/tool outcomes, additional request overhead, and workspace snapshot identifier against the legacy message/schema-only trigger and the current full request-footprint trigger. Its synthetic 14-request fixture produces 2 estimated-budget overflows under the legacy calculation and 0 under request-footprint-aware accounting (peak estimate 17,545 vs 13,668 tokens). This is a synthetic policy comparison, not proof of provider-tokenizer accuracy, latency/cost improvement, or production-session A/B improvement. Raw historical JSONL files with complete request payloads/provider usage are still required. See `docs/research/PHASE14H-REPLAY-ANALYSIS.md` and `docs/examples/phase14h-controlled-replay.example.json`.
- [candidate implemented; local build/focused tests pass; device validation open] Normal compaction now targets 90% of usable capacity to leave request-growth/model-estimation headroom; explicit provider-overflow recovery retains the more aggressive 72% target. The 84,100 > 84,000 screenshot predates this headroom build and therefore does not validate the candidate. Verify ordinary compaction occurs before the preflight guard and preserves task context on physical Termux.
- [offline calibration-policy comparison implemented] `phase14h-provider-trace-replay.mjs` now compares pre-fix ratio carry, full reset, and decayed priors (25/50/75%) without look-ahead. The 75% decay is the current runtime candidate because it improved mean and P95 absolute error in both supplied Mercury-3 sessions. Add further route/provider datasets and a clean-equivalent task-quality A/B before locking this policy.

### 14I — Background-agent orchestration, session-state integrity, and live event delivery

**Status:** IN PROGRESS (started 2026-11-12 by explicit user decision while Phase 14H remains open). Phase 14H's unclosed validation items remain known risks; do not mark 14H accepted. Fix any 14H regression that manifests during normal Phase 14I work rather than blocking all forward progress on exhaustive provider-backed testing.

**Purpose:** Make background work observable and actionable to the running parent agent, remove avoidable session lock contention, and ensure live events reach every attached client without requiring a reconnect. Reuse the existing `TaskManager`, task event log, `SessionStore`, `SessionEventBus`, daemon owner, `TermAgentClient`, tool lifecycle, and command ledger.

- [verified] Deliver persisted child-task completion/failure notifications to an already-running parent Agent at the next safe request boundary. The active turn consumes the durable mailbox before a follow-up request, so the result is not deferred to a later user turn. An idle parent keeps the result pending for its next normal turn; child completion does not trigger an extra provider request.
- [test] Make notification admission idempotent by task ID and atomically persist the model-visible turn message with its consumed marker. Retry terminal background-task notifications during task recovery when `parentNotified` was not persisted. Focused tests cover duplicate admission/consumption across separate SessionStore instances and recovery replay. Full crash-injection, daemon-restart and cross-process race coverage remain open.
- [partially implemented — Phase 14I-B/D/E] Parent orchestration persists `parentTurnId` alongside the existing `parentSessionId`/`parentTaskId` graph for `task`, `background_agent`, `parallel_agents`, persistent background shell, `bash`, `git`, and verification tasks. `task_status({all_children:true})` enumerates direct children for the current parent turn (or an explicit earlier-turn scope), distinguishes queued/running/completed/failed/cancelled/timed-out outcomes, and can wait for selected children concurrently for up to 120 seconds without cancelling them. Each observation is durably recorded as `session.task.reconciled`. The Agent system instructions require task-ID/scope retention, non-duplicative background work, and reconciliation before completion. `TaskManager.createAgent()` derives a durable launch fingerprint from parent/task/turn identity, resolved workspace, normalized prompt, sorted scopes, specialist role, and selected provider route; an atomic fingerprint lock rejects equivalent active launches even when `coordinated=true`. Re-launching an equivalent terminal task requires a `retry_reason` of at least 12 characters, and reuse of the same retry-reason fingerprint is rejected. `task_id` remains the preferred way to resume the same child context. A failed `parallel_agents` batch cancels children it already started rather than leaving orphan workers. Phase 14I-E adds a runtime finalization gate: direct child agents launched in the current parent turn are observed and waited concurrently for a bounded interval; reconciliation is durably recorded; missed terminal background-agent notifications are retried under the existing task lock; newly admitted completion notifications are consumed before the final answer; and candidate final text is withheld while child work is unresolved. If the wait expires, the parent response is replaced with an explicit not-complete status and outstanding task IDs. Persistent background shell processes are excluded from the finalization barrier. This is deterministic lifecycle gating, not semantic paraphrase detection; retry explanations are not semantically verified. Semantic no-progress detection, full cross-process race coverage, and stronger fan-out policy remain open. `parallel_agents` still defaults to non-blocking and retains its optional batch wait mode.
- [partially implemented — Phase 14I-F] Added multi-process race coverage for concurrent notification admission and consumption (four detached Node processes; 56 unique child notifications), duplicate terminal completion from independent TaskManager instances, and recovery after parent notification append but before task acknowledgement. The runtime/standalone TaskManager now binds the canonical SessionStore so in-process task notifications and reconciliation events immediately wake its SessionEventBus subscribers. Detached workers cannot share the daemon's in-memory bus; the existing HTTP SSE durable-sequence polling remains the cross-process fallback. Remaining: browser-driven terminal+browser active-turn delivery, turn-boundary races, parent wakeup while a provider stream is active, and full interaction parity. Phase 14I-I adds deterministic attached-client daemon-restart/replay coverage; preserve child output references for deliberate retrieval.
- [partially implemented — Phase 14I-D/E] Prevent exact/normalized duplicate agent launches and require a changed-cause explanation for an equivalent terminal retry through the shared TaskManager admission path used by `task`, `background_agent`, and `parallel_agents`. Preserve and resume existing `task_id` sessions. Phase 14I-E adds the runtime finalization barrier for current-turn direct child agents, bounded concurrent waiting, durable reconciliation, and completion-notification consumption before final text is released. Remaining: detect semantically equivalent paraphrases and repeated no-progress attempts; test simultaneous launches from distinct processes and recover launch-lock owner crashes; extend notification/reconciliation race coverage.
- [partially implemented — Phase 14I-C] Consolidated child provider snapshots in `src/tasks/task-provider.ts` and wired `task`, `background_agent`, and `parallel_agents` through the selected `subagent` route. Raw in-memory `apiKey` values are moved into a daemon-owned `TaskManager` credential map and referenced in task state only by an opaque ID. The manager sends the secret to the detached worker over a one-shot inherited file descriptor (fd 3), never through the process environment; the worker applies it only to its in-memory provider config. Environment-backed credentials retain the env-variable name only when available, with remote missing-key preflight failure. Terminal task resume rebinds a memory credential after manager restart only when provider/model/endpoint match. The full provider/account/adapter identity and credential lifecycle remain open.
- [partially implemented — Phase 14I-C] Each child stores a secret-free selected provider/model/base-URL snapshot while preserving the remaining safe `ProviderConfig` fields. Remote `apiKeyEnv` absence is rejected before spawn; local loopback routes may intentionally be keyless. Resumed tasks reject a changed provider/model/base URL rather than silently switching the existing child session. Provider/account IDs, adapter capability validation, auth-error classification and bounded transient retry policy remain open.
- [partially implemented — Phase 14I-C] Parallel agents, background agents and resumable task agents now share one snapshot builder and credential handoff. ProviderConfig fields such as variant, reasoning effort, output limits and `extra` survive the safe snapshot; the adapter/provider ID, model and base URL are fixed at selection time. Explicit account identity, provider-specific headers/capability resolution and a complete immutable route descriptor remain open.
- [partially implemented — Phase 14I-G] Reworked SessionStore state and turn leases, TaskManager task-record/scheduler/session locks, and TaskEventLog locks to use the shared `src/util/process-lock.ts` owner protocol. Bounded exponential backoff with jitter defaults to 30 seconds and is configurable with `TERMAGENT_PROCESS_LOCK_WAIT_MS` (100–120,000 ms); state leases retain `TERMAGENT_SESSION_LOCK_WAIT_MS`. Session turn admission deliberately uses a 100 ms fail-fast window to preserve the existing reject-rather-than-queue turn contract. Live, foreign-host, and uninspectable owners are never stolen merely because the wait elapsed. Legacy PID/token file locks remain readable during rolling upgrades. Physical Termux contention behavior remains unverified.
- [partially implemented — Phase 14I-G] The shared process-lock helper uses a versioned owner record containing host, PID, random ownership token, start timestamp, and Linux process-start identity (`/proc` boot ID + process start ticks). A reused PID is stale only when its process-start identity differs; an uninspectable or foreign-host owner is treated conservatively as live. Lock directories are fully initialized under unique pending names and atomically renamed into place. Stale/aged malformed locks are atomically quarantined to owner/inode-specific tombstone paths, and release compares ownership before retiring the lock. Legacy 1.18.0 file locks remain readable during rolling upgrades.
- [implemented; deterministic regression tests pass — Phase 14I-H] Restored the existing `recentProofs()` Web View renderer helper after the ordered-transcript refactor had retained its call site but dropped its declaration. Regression now guards the call/definition pair and durable `session.verification.completed` filtering; report: `docs/phases/PHASE14I-H-LIVE-WEBVIEW-TOOL-CARDS.md`.
- [implemented; deterministic regression tests pass — Phase 14I-H] Android Web View regressions: fixed pending-prompt insertion so the previous transcript remains intact during the next live run; wired permission Allow once / Always allow / Deny and question answer/reject buttons to existing authenticated interaction commands; added immediate session-switch clearing/loading UI, refresh-epoch invalidation and stale-stream guard; fixed the missing `#feedEmpty` null dereference and guarded optional panel nodes; wired tool-card disclosure/copy interactions; added bounded per-file collapsible edit diffs in chat from write/edit/apply-patch metadata. Added `web/app/tool-diffs.js` to the HTTP asset allowlist. Upstream OpenCode ordered timeline, BasicTool disclosure, file-group/patch and session loading patterns were reviewed and adapted. All 97 repository test files passed in five batches (826/826); aggregate invocation exceeded the 300-second command ceiling. Build, browser syntax, distribution and package checks pass; physical Brave/Termux verification remains open. Detailed report: `docs/phases/PHASE14I-H-WEBVIEW-INTERACTION-AND-TRANSCRIPT-REPAIR.md`.
- [implemented; deterministic regression tests pass — Phase 14I-H] The subsequent session-load report exposed further undefined production panel renderers (`renderPlan`, `renderActivity`, `renderEvidence`, `renderQueue`, `renderFiles`). Restored all five as DOM adapters over the dependency-free `web/app/session-panels.js` projections and added `/session-panels.js` to the explicit server asset allowlist. Tests cover plan/activity/evidence/queue/files projections plus real HTTP delivery of the app and module; TypeScript unresolved-identifier audit reports zero missing names in `app.js`. Four-worker full repository suite: 819/819 PASS. The serial `npm test` invocation timed out after test 267 without an assertion failure; it is not represented as a pass. Physical Brave/Termux verification remains open; report: `docs/phases/PHASE14I-H-WEBVIEW-SESSION-PANEL-RENDERERS.md`.
- [implemented; deterministic regression tests pass — Phase 14I-H] Project live tool lifecycle into the Web View transcript using the ordered foreground prompt stream for the originating client, EventBus events for other attached clients, durable `tool.call` records and SessionStore snapshots. The originating client suppresses the parallel EventBus copy while its prompt POST stream is active to avoid cross-transport reordering; all sources converge by stable `callId`. The active-turn timeline is anchored immediately after the latest user prompt, and live text/reasoning/tool blocks retain their original order while snapshots catch up. Activity badges now use small monochrome, activity-specific CSS loaders (including ripple, honeycomb, matrix, terminal, shield/permission, question, verification and thinking motifs); tool calls use the Lucide `square-terminal` SVG; cwd and provider/model metadata are width-constrained and ellipsized on mobile. No UI dependency was added. The Android reproduction follow-up also fixes child write permissions in `ask` mode by keeping writes promptable (not auto-approved) and brokering detached worker permission requests through the parent session; filters `kind: subagent` and legacy task-linked child sessions from the top-level session menu; retains task notifications in model context while redacting them from transcript-facing projections; and directly projects permission asked/resolved events into the browser with a 200 ms durable SSE poll, 100 ms worker fallback and sequence-aware optimistic removal. Existing explicit deny rules and coder shell/recursive-agent restrictions remain active. Regression coverage includes child permission broker, menu filtering, transcript redaction, direct interaction projection, live tool event/SSE delivery, active-turn ordering, snapshot reconciliation, loader selection and mobile header clipping. Latest focused suite 22/22 PASS; full repository verification is recorded in the current Phase 14I-H report. Physical Android/Brave validation, active-turn daemon restart and wider mobile network/multi-client E2E remain open. Report: `docs/phases/PHASE14I-H-LIVE-WEBVIEW-TOOL-CARDS.md`.
- [partially implemented — Phase 14I-G] JSONL appends now inspect/repair only the trailing record rather than parsing the full history to repair a partial tail. Added a recoverable `.<session>.sequence.json` checkpoint (terminal line hash + byte offset + sequence), updated every 32 events or 1 MiB. Each `SessionStore` instance performs one authoritative startup history scan; subsequent appends validate the checkpoint and replay only the suffix (up to 16 MiB, otherwise a full scan). JSONL remains authoritative; a crash between append and checkpoint update is recovered by replay. Interior sequence gaps are rejected rather than allocating beyond a corrupt maximum. `load()` and historical event projections still read the requested history; startup cost remains proportional to historical log size once per store instance, and physical Termux/long-log benchmarks remain open.
- [partially implemented — Phase 14I-G] `SessionStore.stateLockDiagnostics()` now exposes redacted in-memory aggregates for acquisition/contention/reclaim/timeout/retry counts, wait/hold timing, observed owner PID/process-identity hash, operation label, hashed session reference, JSONL bytes/sequence, and checkpoint failures/rebuilds. It does not expose prompts or credentials. Diagnostics are per store instance and are not yet persisted or surfaced through `/doctor`/Web View; turn/task/event-log lock diagnostics and actual-device instrumentation remain open.
- [partially implemented — Phase 14I-H] The foreground live transcript path and event ordering are now covered: prompt frames are kept as one ordered stream, tool cards are inserted after the latest user prompt at their original stream positions, and active snapshot reconciliation cannot pull them out of order. Remaining: browser-driven E2E with a real foreground run plus a second attached client, terminal + browser parity, daemon restart during an active provider stream, and exact reconnect convergence under mobile network interruption. Do not close this gate solely from unit/helper tests.
- [implemented with deterministic integration coverage — Phase 14I-I] `TermAgentClient.streamEvents()` and `streamTaskEvents()` now have a 45-second default idle watchdog (0 disables it), tied to the existing 15-second server heartbeat. A per-request AbortController terminates only the stalled connection so the existing durable-cursor reconnect loop can resume; caller cancellation remains separate. Only durable/live/heartbeat progress resets consecutive retry accounting, not a successful HTTP handshake or `ready` frame. Five regressions cover silent session/task streams, heartbeat survival, bounded ready-only retries, two-client live tool lifecycle delivery, and automatic same-address daemon-restart replay of events written while the daemon was down. Upstream OpenCode `packages/client/src/solid/connection.ts`, `packages/client/test/solid-connection.test.ts`, and `packages/core/src/bus.ts` were inspected and adapted; TermAgent retains SessionStore JSONL as authority and its existing explicit heartbeat/EventBus transport. Report: `docs/phases/PHASE14I-I-SSE-LIVENESS-AND-MULTI-CLIENT-RECOVERY.md`. Still open: live provider-backed terminal/browser E2E, UI reducer/snapshot parity, mobile background/network handoff, slow consumers/fan-out stress, and physical Termux/Brave verification.
- [partially implemented — Phase 14I-H] Tool-call start/input, result/output and call IDs render live; Activity loaders distinguish thinking, exploration/search, delegation, file mutation, terminal, permission, question and verification. Verify parity for reasoning, Todo, diff, permission/question, task progress and final-message events with an actual browser-driven concurrent session. Keep the durable event log authoritative; live events are a latency path, not a second source of truth.
- [partially implemented — Phase 14I-I] The client aborts silent session/task SSE streams and reconnects from the last delivered durable sequence; integration coverage proves exact ordered replay across one client disconnect and a daemon restart, without duplicate sequence delivery. The Web View now refreshes its authoritative snapshot after reconnect before reporting full recovery, repairing canonical messages/status/interactions/context and other projections that live-only deltas cannot reconstruct. Focused regression coverage verifies this ordering. Remaining: rendered-browser reducer/snapshot parity, detecting a connected-but-stalled reducer that continues receiving frames but stops applying them, provider-backed active-turn E2E, mobile background/network handoff, slow consumers/fan-out stress, and physical Termux/Brave verification. Report: `docs/phases/PHASE14I-I-SSE-LIVENESS-AND-MULTI-CLIENT-RECOVERY.md`.
- [partially implemented — Phase 14I-J] Bound each server SSE frame's `drain` wait to 40 seconds; if one response never drains, close only that response so its peer can resume from the last durable cursor. Preserve the existing serialized writer, per-client 128-frame live buffer, overflow-to-gap signal, durable JSONL replay, and post-reconnect snapshot reconciliation. Regression coverage: `tests/phase14i-sse-backpressure.test.mjs` proves a timed-out writer is retired, one slow subscriber cannot block a healthy subscriber, and twelve simultaneous HTTP/SSE clients each receive 32 durable events in identical sequence order. This is not yet a real TCP prolonged slow-reader test or large sustained fan-out benchmark. Research/decision: `docs/research/PHASE14I-J-UPSTREAM-DELIVERY-ADAPTATION.md`; report: `docs/phases/PHASE14I-J-SSE-BACKPRESSURE-AND-FANOUT.md`.
- [implemented; deterministic active-Agent integration passes — Phase 14I-K] `tests/phase14i-live-agent-multiclient.test.mjs` runs the real `createRuntime()`/Agent/ToolRegistry/PermissionGate/SessionStore stack behind the authenticated HTTP server with two independent browser-/terminal-labelled clients. A deterministic provider stream drives a permission-gated write, the existing `question` tool, and final assistant text. The browser resolves the permission; the terminal disconnects after its last permission cursor, reconnects and replays the committed resolution/tool lifecycle/question; the terminal answers the question; the browser observes its durable resolution. Both peers consume every durable sequence exactly once and finish with matching canonical snapshots. Stable `callId` remains identical across prompt `tool_start`/`tool_end`; lifecycle replay is `pending → running → completed`. The new test passes 1/1 and has passed three consecutive reruns. The test uses a deterministic in-process provider stream, not a live external model provider or rendered browser DOM. Final host verification: complete repository suite **843/843 PASS across 101 test files** (four workers), TypeScript build, release artifact verification, browser JS syntax, CLI version and package dry-run all PASS. Upstream adaptation: `docs/research/PHASE14I-K-UPSTREAM-LIVE-SESSION-ADAPTATION.md`; report: `docs/phases/PHASE14I-K-LIVE-AGENT-MULTICLIENT-E2E.md`.
- [partially implemented — Phase 14I-G/I/J/K] Existing coverage includes concurrent task notification admission, multi-process session/task writes, lock owner crash recovery, simultaneous SSE clients, daemon restart/replay, and an actual active Agent turn shared by two authenticated HTTP/SSE clients through permission, question, disconnect/replay and final snapshot convergence. Phase 14I-J adds a bounded server-side drain wait, per-subscriber live-buffer isolation coverage, and twelve-client durable fan-out coverage. Remaining stress/acceptance coverage: real external-provider streaming with terminal + rendered browser simultaneously, DOM/reducer parity for reasoning/Todo/task progress/diffs/final text, prolonged real TCP slow-reader behavior, sustained larger fan-out, high-volume concurrent parent appends, very long JSONL histories, daemon restart during provider generation, and real Termux lock/restart behavior. Verify no duplicate sequences, lost notifications, orphaned tool calls, or unexplained `Session state is busy` warnings.

### 14J — Universal provider platform, authentication, catalog, and `/provider` experience

**Purpose:** Replace the current three-way provider selection (OpenAI-compatible, Anthropic, Gemini) and catch-all OpenAI-compatible fallback with an extensible provider platform. “Support every type of provider” means supporting the relevant protocol families and authentication patterns through explicit adapters/descriptors, plus custom integrations; do not claim a proprietary protocol is supported merely because its name appears in a catalog.

**14J-0 — Upstream research and gap analysis: COMPLETE (2026-11-14).** The latest 1.18.0 Phase 14I-K source was audited alongside OpenCode source snapshot `b659188ac8238bc1ef4f39cc41437aea0e250637`, the supplied OpenClaude `0.31.0` archive, and LaudaCode provider workflow source. The report records the existing TermAgent provider inventory, verified upstream patterns, capability gaps, migration constraints, target boundaries, staged implementation proposal and acceptance matrix: `docs/research/PHASE14J-UPSTREAM-RESEARCH-AND-GAP-ANALYSIS.md`. This closes research only; no production code changed during 14J-0. The next implementation increment is recorded separately below.

**14J-A — Provider descriptor contract and strict adapter registry: HOST IMPLEMENTATION/VERIFICATION COMPLETE; Termux device validation pending.** The current increment is documented in `docs/phases/PHASE14J-A-PROVIDER-DESCRIPTOR-REGISTRY.md`.

**14J-B — Protocol adapter contract and conformance harness: HOST IMPLEMENTATION/VERIFICATION COMPLETE; Termux device validation pending.** The contract and test evidence are documented in `docs/protocol/PROVIDER-ADAPTER-CONTRACT.md` and `docs/phases/PHASE14J-B-PROTOCOL-ADAPTER-CONTRACT-AND-CONFORMANCE.md`.

**14J-C — Immutable provider route resolution and task propagation: CANONICAL HOST IMPLEMENTATION/VERIFICATION COMPLETE; phase acceptance remains open pending physical Termux validation.** The current implementation is documented in `docs/phases/PHASE14J-C-IMMUTABLE-PROVIDER-ROUTES.md`. Daemon and standalone CLI now share one route-authority factory; parent prompts resolve explicit/agent/command, role, smart-routing, default and fallback candidates into a per-run pinned execution before context sizing and Agent execution. Child task route propagation, route integrity, resume identity and worker preflight remain enforced with the existing FD 3 credential handoff. Host inventory refreshed 2026-11-16: **886/886 tests PASS across all 105 test files** in four bounded batches (zero failures/skips); focused fresh-extraction 14J-C route/parent integration tests 16/16. Build, dist verification, Web View syntax, CLI version, package dry-run and Linux x64 device-smoke rehearsal pass. Physical Termux/Android validation remains pending.

**14J-D.1 — API-key/environment credential account store and legacy migration: HOST IMPLEMENTATION, TESTING AND PACKAGING COMPLETE; PHYSICAL TERMUX VALIDATION PENDING; 14J-D REMAINS IN PROGRESS.** Added `src/providers/credentials.ts` and migrated `src/providers/manager.ts`/`src/config/config.ts` to store new API keys in `~/.termagent/credentials.json`, persist opaque account/credential references in profiles, and hydrate keys only into runtime memory. Environment-only profiles persist only the variable name. Legacy raw profile keys migrate automatically on config load with write-before-delete and rollback cleanup. Multiple accounts, account activation/label update/expiry/revocation/removal, cross-process store locking, atomic replacement, symlink rejection, mode `0700` directory/`0600` file, and persistent credential recovery for pinned child workers are implemented. Termux assurance is owner-only plaintext, not encryption or Android Keystore. OAuth/device-code/command/cloud identity, UI account management, refreshable tokens and physical device validation remain open. See `docs/phases/PHASE14J-D1-CREDENTIAL-ACCOUNT-STORE.md`.

**14J-D.2 — canonical credential service, daemon API and audit: HOST IMPLEMENTATION, FOCUSED TESTING AND PACKAGING COMPLETE; FULL REPOSITORY TEST INVENTORY AND PHYSICAL TERMUX VALIDATION PENDING.** Added the runtime-owned `ProviderCredentialService` facade over the D1 store, version-2 atomic bounded audit trail (500 metadata-only events), activation auditing, and authenticated provider credential CRUD/read/audit endpoints. Reads require `provider:read`; mutations require `provider:manage`. Newly paired devices receive read scope but not credential-management scope by default. D3 adds owner-authorized elevation. D1 version-1 records migrate on first mutation without dropping existing credentials. Focused host suites: 25/25 across D1 credentials, D2 daemon/store tests and Phase 14E security/pairing. See `docs/phases/PHASE14J-D2-CREDENTIAL-DAEMON-SERVICE-AND-AUDIT.md`.

**14J-D.3 — provider account clients and paired-device scope approval: HOST IMPLEMENTATION, FOCUSED REGRESSION VERIFICATION AND SOURCE-ARCHIVE PACKAGING COMPLETE; FULL TEST INVENTORY AND PHYSICAL TERMUX VALIDATION PENDING.** Added typed daemon credential SDK operations; Web View provider account/audit list, create, rename, revoke and remove surfaces; standalone `/connect` alias to the existing provider manager; daemon-attached `/connect`, `/provider accounts` and `/provider audit` read-only views; and owner-terminal approval for a paired device's `provider:manage` scope. Approval codes are process-local hashes, expire after two minutes, allow five guesses, are rate-limited, never returned over HTTP or persisted, and successful grants are atomically audited. Focused host groups pass 63/63 across D1/D2/D3, pairing/security, client SDK, terminal daemon client, Web View and provider manager tests. The final 3.4 MB source ZIP freshly extracts, rebuilds, passes distribution verification, reports CLI 1.18.0, and passes all 63 focused tests. It contains 1,000 entries and excludes the complete top-level `release/` directory while retaining `dist/`. Web View credential attachment/profile activation were deferred to and completed in D4. OAuth/PKCE/device-code, refresh, cloud/command auth, broader redaction review, full test inventory and physical device validation remain open. See `docs/phases/PHASE14J-D3-PROVIDER-ACCOUNT-CLIENTS-AND-DEVICE-SCOPE-APPROVAL.md`.


**14J-D.4 — provider profile APIs, Web View profile management and live router replacement: HOST IMPLEMENTATION, TARGETED REGRESSION VERIFICATION, SOURCE-ARCHIVE PACKAGING AND FRESH-EXTRACTION VERIFICATION COMPLETE; FULL TEST INVENTORY AND PHYSICAL TERMUX VALIDATION PENDING.** Added metadata-only profile catalog/save/remove/activate/credential-attach operations to the canonical daemon API and typed SDK; integrated profile listing, editing, activation, deletion and account attachment into the Runtime Web View panel. Paired devices may read profile metadata with `provider:read`; writes require `provider:manage` and owner-terminal approval. The runtime now validates a complete replacement provider configuration before mutating the stable router authority. New turns resolve against the updated configuration, while existing immutable route plans retain their original provider/credential snapshot. Failed validation restores the exact prior config bytes and leaves the active router unchanged. Profile projections use allowlisted metadata, redact credentials/headers/extra values and sensitive URL userinfo/query/hash, and constrain capability/provenance/variant fields. Profile removal responses no longer serialize the removed configuration object. Provider profiles remain distinct from credential accounts; attachment requires matching stable provider identity. Authentication methods are limited to descriptor-declared methods actually implemented in this build (API key, environment, none); OAuth/device-code/command/cloud identity and token refresh are not advertised. The final targeted host regression set passes **118/118 across 16 files** covering D1-D4, pairing/security, existing clients, route propagation and Web View panel paths. `npm run build`, `node scripts/verify-dist.mjs` and Web View JS syntax checks pass. Physical Termux/Android and the full repository test inventory remain unverified. Source ZIP packaging excludes the entire top-level `release/` directory while retaining `dist/`; release artifacts are verified separately. See `docs/phases/PHASE14J-D4-PROVIDER-PROFILES-WEB-VIEW-AND-LIVE-ROUTER.md`.

**14J-D.5 — descriptor-declared OAuth Authorization Code + PKCE S256 and token lifecycle: HOST IMPLEMENTATION, TARGETED D1–D5 REGRESSION VERIFICATION, SOURCE-ARCHIVE PACKAGING AND FRESH-EXTRACTION VERIFICATION COMPLETE; FULL TEST INVENTORY AND PHYSICAL TERMUX VALIDATION PENDING.** Added validated public-client OAuth configuration to provider descriptors, daemon-owned 10-minute state-bound authorization attempts, PKCE S256, pasted callback verification, bounded/no-redirect token exchange, credential store v3 OAuth access/refresh records, serialized per-account cross-process refresh (including separate-process contention verification), refresh-token rotation, compare-and-swap token updates, `invalid_grant` revocation, and transient-refresh fallback only while an access token remains valid. Added authenticated OAuth daemon routes, typed client SDK and Web View connect/reconnect flow; callback URLs are submitted in request bodies and cleared from the transient form. The selected D1–D5/14H/14I/13N regression invocation passes **117/117 across 15 test files**; build and dist verification pass. The built-in OpenAI-compatible, Anthropic and Gemini descriptors do not declare OAuth public-client registrations, so the flow is available only when trusted startup/plugin code registers a descriptor with a complete validated PKCE contract; no self-service descriptor registration UI exists yet. Device-code, command/cloud auth, implicit flow, client secrets, native callback listener, OS keychain integration, full repository inventory and physical Termux acceptance remain open. Credential storage remains owner-only plaintext at rest, not Android Keystore/encrypted. See `docs/phases/PHASE14J-D5-OAUTH-PKCE-AND-TOKEN-LIFECYCLE.md`.

**14J-D.6 — trusted local provider-plugin registration and OAuth edge-case hardening: HOST IMPLEMENTATION, FULL REPOSITORY TEST INVENTORY, SOURCE-ARCHIVE PACKAGING AND FRESH-EXTRACTION VERIFICATION COMPLETE; PHYSICAL TERMUX VALIDATION PENDING.** Extends the existing local plugin loader with exact-path `trustedProviderPlugins` opt-in and provider adapter/descriptor registration callbacks that feed the existing validated registry. Both daemon and standalone REPL load plugins before the second config hydration, allowing trusted plugin OAuth descriptors to resolve existing credential references before provider route construction. Adds typed descriptor authoring helpers under `@whoops-1/termagent/provider-plugins`, repairs four OAuth client-route inventory IDs, rejects callback URL userinfo, treats OAuth error payloads as failures even on HTTP 200, and retains the previously granted scopes when refresh responses omit `scope`. The provider-registration allowlist is an API capability gate, **not a JavaScript sandbox**; existing local JS plugins execute in-process with TermAgent privileges and must be treated as trusted code. Marketplace-installed static components remain declarative. The source includes the restored `src/release/targets.mjs`; generated top-level `release/` bundles remain excluded from the source ZIP. D6 docs and full verification are tracked in `docs/phases/PHASE14J-D6-TRUSTED-PROVIDER-PLUGINS-AND-AUTH-EXTENSIBILITY.md` and `docs/research/PHASE14J-D6-OPENCLAUDE-OPENCODE-PROVIDER-PLUGIN-ADAPTATION.md`. The complete repository inventory was executed in bounded groups: **112 test files, 931 tests total, 928 passed and 3 failed**. The three failures are the existing 14E.1 permission-shutdown, 14F6 live-activity first-stage, and 14I multi-client permission-SSE timeout tests; each reproduces on a clean D5 baseline extraction and is not introduced by D6. The D6/D5 OAuth/route/release focused acceptance set passes **34/34**; the D6 plugin file passes **6/6**; the release-target suite passes **10/10**. Build, generated distribution verification, Web View syntax and fresh-extraction checks pass. No dependency was added. Physical Termux/Android acceptance remains pending.

**14J-D.7 — provider-declared OAuth Device Authorization Grant (RFC 8628): HOST IMPLEMENTATION, FULL TEST INVENTORY, PACKAGING AND FRESH-EXTRACTION VERIFICATION COMPLETE; PHYSICAL TERMUX/BROWSER VALIDATION PENDING.** It extends the D5 OAuth manager and D1 credential store, adds validated `deviceCode` descriptor metadata, daemon start/status/cancel routes and typed SDK methods, and a Web View connect/reconnect sheet. The private device code remains daemon-only. All three routes require `provider:manage` because status exposes the short-lived user code. Device attempts are process-local; daemon restart requires a new attempt. The 114-file full inventory totals **942 tests: 939 passed and 3 failed**. The three failures (14E.1 permission shutdown, 14F6 immediate live stage, 14I multi-client SSE termination) reproduce on the original D6 baseline; a separate transient plugin-component EPIPE passed on full-batch retry and isolated rerun. The Phase 14J-A–D7 focused suite passes **99/99 including nested tests**; the 10 release-target tests pass. Build, dist verification, CLI `1.18.0`, Web View JavaScript syntax, package dry-run, and clean-extraction checks pass. The source ZIP includes `src/release/targets.mjs` and `dist/`, and excludes the entire top-level generated `release/` directory. Physical Termux/Android and rendered-browser validation remain separate acceptance gates.


**14J-D.8 — descriptor-declared provider command authentication: HOST IMPLEMENTATION, FULL REPOSITORY INVENTORY, SOURCE-ARCHIVE PACKAGING AND FRESH-EXTRACTION VERIFICATION COMPLETE; PHYSICAL TERMUX/WEB VIEW VALIDATION PENDING.** Adds validated `commandAuth` descriptor configuration (fixed argv, bounded timeout and safe label), a bounded daemon-owned subprocess attempt manager, command-auth profile gating, authenticated start/status/cancel routes, typed SDK methods and Web View Connect/Reconnect. Executables run with `shell:false`, inherited daemon environment and workspace cwd. stdout is capped at 16 KiB and must be strict UTF-8, non-empty and free of NUL/control characters. The command output is stored only through the existing D1 credential service. POSIX detached process groups are terminated with bounded TERM/KILL escalation; Windows currently terminates only the direct child. The manager revalidates provider identity/descriptor/auth mode before credential creation and attachment; newly created credentials are removed if attachment fails. APIs require `provider:manage`; argv, stdout, stderr and environment values are never returned in descriptor/attempt views. This is not a sandbox: the trusted executable inherits TermAgent user's OS privileges and environment. The focused D8 test files pass **15/15** after hardening. See `docs/phases/PHASE14J-D8-PROVIDER-COMMAND-AUTHENTICATION.md` and `docs/research/PHASE14J-D8-OPENCODE-COMMAND-AUTH-ADAPTATION.md`.

**14J-D.9 — terminal-native provider connect: HOST IMPLEMENTATION, FULL REPOSITORY INVENTORY, SOURCE ARCHIVE AND FRESH-EXTRACTION VERIFICATION COMPLETE; PHYSICAL TERMUX/ANDROID ACCEPTANCE PENDING.** Added `/connect [profile] [oauth|device-code|command]` and `/provider connect ...` with keyboard-selectable profile/method pickers. `/provider` remains the profile editor. Both daemon-attached and standalone TUI sessions are supported: daemon-attached sessions use the typed SDK and owner-approved `provider:manage`; the standalone owner calls the existing credential/OAuth/device-code/command-auth managers directly, without a loopback HTTP server or parallel credential store. OAuth callbacks are not echoed; device codes and OAuth tokens remain manager-side; command argv/stdout remain manager-side. Cancellation routes to the matching attempt manager, and standalone config mutations roll back if route replacement fails. D1–D9 focused authentication suites pass **125/125 across 16 files**; CLI/input/provider-manager compatibility tests pass **24/24 across 5 files**. Full repository inventory: **117 files, 968 tests; 965 pass and 3 known baseline failures** (14E.1 permission shutdown, 14F.6 first activity stage, 14I multi-client live stream), reproduced in isolation and previously recorded against earlier 14J baselines. No dependencies or parallel auth/credential subsystem were added. Physical Termux/Android acceptance remains pending. See `docs/phases/PHASE14J-D9-TUI-PROVIDER-CONNECT.md` and `docs/research/PHASE14J-D9-OPENCLAUDE-OPENCODE-TERMINAL-CONNECT-ADAPTATION.md`.

**14J-D.10 — provider-native model discovery: HOST IMPLEMENTATION, FOCUSED/FULL REGRESSION INVENTORY AND CLEAN-EXTRACTION PACKAGING COMPLETE; PHYSICAL TERMUX/ANDROID/BROWSER ACCEPTANCE PENDING.** Added adapter-declared `listModels()` support for OpenAI-compatible, Anthropic Messages and Gemini native APIs; normalized model IDs/labels/owners/context/output limits and reported capabilities through the existing adapter contract; added an authenticated `provider:read` daemon endpoint, typed SDK route, attached/standalone TUI `/models discover`, and a Web View discovery action. Daemon caching is five-minute fresh, 64-entry bounded, isolated by a non-reversible credential fingerprint, and may serve a last-known result for up to 24 hours after failed refresh. Requests are HTTPS-only for remote endpoints, reject redirects, cap responses at 1 MiB, and bound pagination/results. Discovery is read-only and does not overwrite a manually configured model. D10-focused suite passes **11/11**; complete D1–D10 provider/authentication group passes **136/136 across 17 files**; CLI/input/provider-UI compatibility passes **34/34 across 5 files**. Repository inventory: **118 test files / 979 tests; 976 pass and 3 known baseline failures** (14E.1 permission shutdown, 14F.6 first activity stage, 14I multi-client live stream). A transient plugin-hook `EPIPE` under four-worker execution passed in isolation and in the complete final batch rerun. Build, dist verification, CLI version `1.18.0`, all Web View JavaScript syntax checks and package dry-run pass. Source archive passes ZIP and fresh-extraction checks; physical Termux/Android/browser acceptance remains open. Public models.dev catalog, descriptor-specific custom discovery paths/headers, Ollama `/api/tags` metadata, cloud identity, persistent model metadata, and physical Termux/browser acceptance remain open. See `docs/phases/PHASE14J-D10-PROVIDER-NATIVE-MODEL-DISCOVERY.md` and `docs/research/PHASE14J-D10-OPENCODE-OPENCLAUDE-MODEL-DISCOVERY-ADAPTATION.md`.
**14J-D.11 — local and self-hosted model discovery: HOST IMPLEMENTATION, FULL REPOSITORY VERIFICATION, PACKAGING AND FRESH-EXTRACTION CHECKS COMPLETE; PHYSICAL TERMUX/REAL-RUNTIME ACCEPTANCE PENDING.** Added trusted descriptor-declared Ollama, LM Studio and vLLM discovery strategies while retaining the existing OpenAI-compatible adapter; added a llama.cpp descriptor that uses the standard `/models` route. Ollama discovery enriches `/api/tags` through bounded `/api/show` lookups and filters to completion models; LM Studio uses `/api/v1/models` and loaded-context metadata; vLLM checks `/health` before `/v1/models`. Discovery uses the existing profile credential, D10 daemon API/cache, TUI and Web View. Loopback-only HTTP, HTTPS remote endpoints, redirect rejection, response/time/request/overall bounds, cancellation, digest cache and credential isolation are covered. D11 tests pass **8/8 including nested assertions**; D10+D11 discovery tests pass **19/19**; all Phase 14J tests pass **144/144 across 18 files**. Repository inventory: **119 files / 987 assertions; 984 pass and 3 previously documented baseline failures** (14E.1, 14F.6 and 14I), each reproduced in isolation. Build, dist verification, CLI version, Web View syntax, package dry-run and fresh-extraction checks pass. No live local runtime or physical Termux test has been run. Public models.dev, arbitrary descriptor discovery paths/headers, persisted capability provenance and cloud identity remain open. See `docs/phases/PHASE14J-D11-LOCAL-SELF-HOSTED-MODEL-DISCOVERY.md` and `docs/research/PHASE14J-D11-OPENCODE-OPENCLAUDE-LOCAL-DISCOVERY-ADAPTATION.md`.
**14J-D.12 — public provider/model metadata catalogue: HOST IMPLEMENTATION, FULL PROVIDER/REPOSITORY REGRESSION, SOURCE-ARCHIVE PACKAGING AND CLEAN-EXTRACTION VERIFICATION COMPLETE; LIVE CATALOG/TERMUX/BROWSER ACCEPTANCE PENDING.** Added a separate read-only models.dev stable V1 catalogue at the fixed `https://models.dev/api.json` source. The service normalizes bounded provider/model metadata, limits provider/model result pages, offers provider/model search, records model dates, modality, capability, limits and token pricing, and derives only conservative candidate adapter mappings from explicit SDK package and API shape metadata. It does not create provider descriptors, dynamically load npm packages, configure endpoints, add profiles or change the selected model. The persistent `~/.termagent/cache/models-dev-v1.json` cache uses owner-only directory/file permissions, atomic writes, ETag conditional refresh, SHA-256 body digest, five-minute freshness, seven-day last-known-good fallback, a 12-second request deadline and an 8 MiB response cap. Redirects, non-JSON/malformed bodies, invalid top-level shapes and caller cancellation are rejected. Added authenticated `provider:read` daemon routes, typed SDK methods, attached/standalone TUI `/models catalog`, and Web View catalogue browsing. D12 focused suite passes **13/13 including nested assertions**. Tests use deterministic fixtures/mocked fetch; no live models.dev or physical Termux/WebView acceptance is claimed. The stable V1 catalogue is informational and remains separate from provider-native D10/D11 discovery and trusted provider descriptors. See `docs/phases/PHASE14J-D12-PUBLIC-PROVIDER-CATALOG.md` and `docs/research/PHASE14J-D12-MODELS-DEV-PUBLIC-CATALOG-ADAPTATION.md`.


**14J-D17 — Vertex retry resilience: HOST IMPLEMENTATION AND REGRESSION COVERAGE COMPLETE; LIVE GCP/TERMUX ACCEPTANCE PENDING.** The shared retry utility now caps provider-directed `Retry-After` at 15 minutes, retains bounded backoff/cancellation and classifies transient network-path failures. The D16 Vertex platform client preserves response headers, reacquires ADC credentials for every physical attempt and retries idempotent `GET` reads at most twice. POST/PATCH/DELETE are not automatically replayed, avoiding duplicate billable prediction work or ambiguous lifecycle mutations. See `docs/phases/PHASE14J-D17-GOOGLE-VERTEX-RETRY-RESILIENCE.md` and `docs/research/PHASE14J-D17-OPENCODE-OPENCLAUDE-RETRY-RESILIENCE.md`. Real GCP quota/IAM/model/region testing and physical Termux/Android validation remain open.

**14J-D18 — Provider stream retry/error reliability: HOST IMPLEMENTATION, FULL REPOSITORY REGRESSION, ARCHIVE PACKAGING AND CLEAN-EXTRACTION VERIFICATION COMPLETE; LIVE PROVIDER/TERMUX ACCEPTANCE PENDING.** Agent retries now stop when text or reasoning has crossed the caller-visible callback boundary, so a dropped stream cannot restart and duplicate an already-visible answer. Deferred text remains retryable until flushed. The shared classifier traverses bounded nested causes, recognizes common Undici/socket/network failures and provider-native transient codes, and excludes cancellation, explicit unsafe-retry errors, exhausted quota and deterministic client errors. OpenAI-compatible, Anthropic, Gemini/Vertex and Bedrock native in-band stream failures are normalized as `ProviderStreamError` within their adapters. D17's GET-only Vertex platform retry remains unchanged; billable/mutating calls are not broadened into retries. Focused D18 regression group passes **9/9**, combined D18/13N-F/Bedrock tests **48/48**, Phase 14J passes **236/236**, and the full inventory passes **1,075/1,079** across 126 test files with the same four documented D14/D14E.1/D14F.6/D14I baseline failures and no D18/14J failures. The D18 archive contains 1,088 files; fresh extraction rebuilds, verifies, passes Phase 14J **236/236** and has byte-identical 354-file `dist/`. See `docs/phases/PHASE14J-D18-PROVIDER-STREAM-RELIABILITY.md` and `docs/research/PHASE14J-D18-OPENCODE-OPENCLAUDE-PROVIDER-STREAM-RELIABILITY.md`.


- [verified; 14J-B] Version the factory-created `ProviderAdapter` contract and validate adapter identity, protocol, model and contract version at the registry boundary. Preserve the base `Provider` abstraction for router mocks and non-registry runtime tests.
- [verified; 14J-B] Enforce normalized stream event shapes, usage/token-count validity, one terminal `done`, no post-terminal events, incomplete-stream rejection and cancellation propagation without moving protocol parsing or retry/fallback policy into Agent/router code.
- [verified; 14J-B] Add an offline fragmented-SSE conformance harness for the three existing adapters covering native endpoint/auth/body shape, reasoning/text, tool calls/partial arguments, usage/cache/modality metadata, terminal semantics, cancellation and HTTP retry metadata. Future protocol families must pass the same suite before being advertised as supported.

- [verified; 14J-A] Define provider descriptor/profile metadata separating provider/vendor/gateway identity, endpoint, transport/protocol, model ID, auth/account references, custom headers/options, model capabilities and provenance. `ProviderProfile`/`ProviderConfig` accept the optional typed metadata contract, while existing fields remain compatible.
- [ ] Make the daemon-owned provider registry/configuration the single source of truth for terminal, Web View, parent agents, subagents, and background workers. The current registry is process/module-owned; provider-profile/registry mutation and terminal/Web View parity remain later 14J work.
- [verified; 14J-A] Replace hardcoded fallback dispatch with an extensible adapter registry. Preserve existing OpenAI-compatible, Anthropic Messages, and Gemini native implementations; reject unknown non-empty adapter/provider selectors instead of silently falling through to OpenAI-compatible. The omitted legacy selector still retains the historical default. Host tests/build/package verification pass; Android validation remains open.
- [host implementation complete — 14J-D13/D14/D15/D16/D17; external validation open] Azure OpenAI Chat Completions v1 uses the existing OpenAI-compatible adapter with Azure endpoint validation and separate API-key/Entra Bearer authentication; Azure Responses and deployment inventory remain unsupported. Amazon Bedrock has a dedicated ConverseStream/SigV4 adapter with image/document input, native token counting and model/inference-profile discovery, signed reasoning replay, model-aware prompt caching and AWS profile selection. Google Vertex ADC has separate Gemini and Anthropic Messages publisher transports; D16 adds Model Garden publisher discovery, text and Gemini Embedding 2 multimodal embeddings, Imagen generation, version-aware Model Registry operations, endpoint create/update/delete/deploy/undeploy/deployed-model mutation, tuning-job create/list/get/cancel/rebase, long-running operation polling, Model Garden EULA/enablement and IAM policy/permission inspection through scoped daemon APIs and the Web View. Live cloud IAM/model invocation, regional availability, billing/quota and physical Termux/Android validation remain pending. Keep provider-specific wire formats, event parsing, tool/reasoning semantics, multimodal payloads, usage, cancellation and error normalization inside their correct adapters.
- [host implementation complete — 14J-D23; embedding search/full YAML/device acceptance deferred] Project upstream-compatible skill command behavior through the existing skill/custom-command architecture: direct `/<skill>` aliases (for example `/unslop <prompt>`), completion metadata, independent human/model invocation gates, standalone/daemon tool registration, project/global discovery precedence, legacy Markdown and directory `SKILL.md` command loading, argument substitution and `allowed-tools` propagation. Preserve canonical digest/path/revocation/security checks and built-in/custom command precedence. Focused suites pass 39/39; full root inventory passes 1,154/1,154 across 129 files. See `docs/phases/PHASE14J-D23-SKILL-COMMAND-PARITY-AND-DISCOVERY.md` and the D23 upstream adaptation report.
- [host implementation complete — 14J-D22; physical terminal/device validation open] Fix ESC input ownership and active-turn interruption: PromptEditor and TerminalUI have one stdin owner, Ctrl+E/Ctrl+O are wired in standalone and daemon-attached prompts, ESC dismisses the current inspector before a subsequent ESC interrupts the active run, Vim idle behavior is preserved, and daemon cancellation uses the existing session interrupt endpoint. Raw-TTY/parser and daemon regressions pass. Physical Termux/Android keyboard, SSH/tmux and Bluetooth keyboard timing still require device validation. See D22 phase and upstream research reports.
- [host implementation complete — 14J-D21; external long-run/provider/device acceptance open] Remove implicit interactive/autonomous/specialist round ceilings (0/unset means unlimited), disable read-only/write-only/workflow no-progress count stops by default, widen exact/semantic loop thresholds, make Build-mode inspection interventions reuse current evidence rather than prompting repository-wide discovery, and allow `edit_file` to apply an exact unique targeted mutation against live file bytes without prior whole-file model reading. Preserve explicit positive step limits, exact-match/ambiguity checks, write-file full-read safety and optimistic concurrency checks. See D21 phase/research reports; ESC/TUI issue 2 remains separate.
- [verified host implementation — 14J-D19/D20; external invocation/device acceptance open] D19 added upstream-native image/PDF/text attachment lowering in Anthropic Messages, Gemini/Vertex Generate Content and OpenAI Chat Completions; preserved signed/redacted Anthropic reasoning replay; added Gemini 2.5 versus Gemini 3 tool-result media placement; and made unsupported formats/message positions fail explicitly. D20 closed the D14 Bedrock-only Agent admission regression, validates image/document input against registered adapter capabilities, denies explicitly non-vision models, marks media-bearing prompts for strong smart routing, and filters incompatible providers from immutable fallback plans before invocation. The four previously failing repository regressions were also fixed. OpenAI Responses remains a separate unimplemented protocol; generic audio/video attachments, provider-specific opaque reasoning dialects and Anthropic cache-breakpoint policy remain explicit gaps. Live cloud and physical-device acceptance remain open. See D19/D20 phase and research reports.
- [host implementation complete — 14J-D28; full repository/package and external-device acceptance tracked separately] Upgrade the existing MCP adapter to managed stdio and Streamable HTTP connections with automatic legacy/modern protocol negotiation, paginated tools/list, catalog-change notifications, bounded reconnect, per-server registration ownership, cancellation-safe disconnect/shutdown, owner-only config persistence, authenticated CLI/REST/SDK management, and plugin provenance. Every MCP tool is classified as write/edit risk and passes the existing PermissionGate; server annotations cannot grant read-only access. Research and explicit limitations: `docs/research/PHASE14J-D28-OPENCODE-OPENCLAUDE-MCP-ADAPTATION-2026-11-30.md`. At D28 the remaining MCP gaps were OAuth, resources/prompts and richer protocol operations; D29/D30 complete OAuth and core resource/prompt discovery/read/render paths. Remaining MCP scope is consolidated in “Remaining MCP work — explicitly deferred for a future phase” below; external interoperability and physical-device acceptance remain separate validation items.
- [host implementation complete — 14J-D29; external identity-provider and physical-device acceptance open] Add OAuth Authorization Code + PKCE S256 for remote Streamable HTTP MCP using RFC 9728/RFC 8414 discovery, public pre-registered/CIMD/DCR client handling, RFC 8707 resource binding, callback state/issuer verification, and the existing provider credential store with cross-process refresh lock/CAS and `invalid_grant` revocation. Expose `/mcp auth`, authenticated daemon REST and typed SDK start/status/complete/cancel operations. Credential references are bound to MCP server name, canonical URL and issuer; tokens remain in the existing owner-only plaintext credential store and never appear in MCP config/API projections. Insufficient-scope challenges are surfaced for explicit reauthorization; step-up preserves prior scopes and adds only server-requested scopes. See `docs/protocol/MCP-OAUTH.md`, the D29 phase report and D29 upstream research. D30 completes bounded resource/prompt discovery, read/render tools, namespaced prompt commands and attached-terminal daemon execution. Remaining MCP implementation scope is consolidated in “Remaining MCP work — explicitly deferred for a future phase” below; live identity-provider, browser callback and physical Termux/Android acceptance remain separate validation items.
- [host implementation complete — 14J-D30; full automated verification recorded in phase report; external-device and live-server acceptance open] Add capability-gated MCP resources, resource templates, prompts, resource reads and prompt rendering on top of the D28/D29 connection and OAuth implementation. Paginate with cursor-loop/item/page limits; tolerate only explicit method-not-found for the optional resource-template method; sanitize and bound catalog metadata and output, omit unsupported binary payloads and mark remote content as untrusted. Generate read-only list/read helper tools through the existing ToolRegistry/PermissionGate, expose prompts as namespaced slash commands in standalone and attached-terminal clients, and add `provider:read` daemon list/get routes with typed SDK methods. Modern 2026-07-28 subscriptions validate acknowledgement/correlation and graceful completion; legacy notifications remain supported. See `docs/protocol/MCP-RESOURCES-PROMPTS.md`, the D30 phase report and upstream research. Remaining MCP scope is consolidated in “Remaining MCP work — explicitly deferred for a future phase” below; live third-party and physical Termux/Android acceptance remain separate validation items.
- [host implementation complete — 14J-D32; automated verification and package acceptance recorded in phase report; external-device and live-server acceptance open] Implement MCP Roots for legacy `2025-11-25` connections: advertise `capabilities.roots`, return the active workspace through a properly escaped `file://` URI, and provide a per-server `roots: false` opt-out. Route server-originated JSON-RPC requests before response-ID matching, answer `roots/list` over stdio and Streamable HTTP session POST, and explicitly reject unsupported requests with `-32601`. Do not advertise Roots on `2026-07-28` until its `InputRequiredResult`/`inputRequests` flow is implemented. See `docs/protocol/MCP-ROOTS.md`, the D32 phase report and upstream research. Remaining MCP scope is consolidated in “Remaining MCP work — explicitly deferred for a future phase” below; modern Roots input requests and external/device acceptance remain separate tracked gaps.

**14J-D.34 — TUI provider picker hardening (HOST IMPLEMENTATION COMPLETE; physical device acceptance open).** The `/models` selector uses a structured row palette so stable profile IDs are returned without command-token slash normalization; picker callback failures are shown in the TUI. `/connect` nested profile/method picker reads opt into Escape cancellation so visually dismissing a palette also resolves the read and returns control to the main prompt. Raw-TTY PTY rehearsal typed `/connect`, selected a test Azure profile, changed active profiles through `/models`, cancelled `/connect`, and submitted `/help` without process exit. Focused input/provider/connect/route tests pass 52/52; full repository suite passes 1,251/1,251; a fresh ZIP extraction passes build, distribution verification, CLI version, 23/23 focused tests and raw-TTY rehearsal; final package dry-run passes. Physical Termux acceptance remains open; see `docs/phases/PHASE14J-D34-TUI-PROVIDER-PICKER-HARDENING-2026-12-04.md`.
- [host implementation complete — 14J-D31; full automated verification recorded in phase report; external-device and live-server acceptance open] Add per-resource MCP change subscriptions using `subscriptions/listen` and `notifications.resourceSubscriptions` on the 2026-07-28 protocol, with legacy `resources/subscribe` / `resources/unsubscribe` compatibility. Validate the initial acknowledgement, request-ID/subscription-ID correlation and acknowledged URI filter; safely replace listeners, ignore only known late acknowledgements after cancellation, and restore desired subscriptions after reconnect. Expose authenticated subscription status, subscribe/unsubscribe and a bounded process-local metadata-only update feed with cursors through the daemon API and typed SDK. Desired state and feed are memory-only and do not survive daemon restart. See `docs/protocol/MCP-RESOURCE-SUBSCRIPTIONS.md`, the D31 phase report and upstream research. Remaining MCP scope is consolidated in “Remaining MCP work — explicitly deferred for a future phase” below; modern Roots input requests and live third-party/physical Termux/Android acceptance remain separate tracked gaps.
- [host implementation complete — 14J-D16] Google Vertex's remaining platform capabilities are implemented as a separate domain client over the D15 ADC identity: project-scoped Model Garden publisher discovery; text embeddings and multimodal Gemini Embedding 2; validated Imagen output persisted in the workspace; endpoint/model inventory and version-aware model lifecycle; endpoint create/update/delete, deploy/undeploy and deployed-model scaling mutation; tuning-job create/list/get/cancel/rebase with long-running operation polling; Model Garden publisher details, EULA check/accept and enablement; and IAM policy/permission inspection. The authenticated daemon enforces read/manage scopes and project/location validation; access tokens remain memory-only. See the D16 phase and upstream-research reports. D17 preserves Vertex response headers and applies bounded retries only to idempotent platform reads; billable prediction and mutating methods are not automatically replayed. Live Google Cloud IAM, billing/quota/model invocation and physical Termux validation remain external acceptance items.
- [host implementation complete — 14J-D14] Amazon Bedrock ConverseStream supports Bedrock bearer API keys and AWS CLI/SigV4 identities; validated image/document input, Claude signed/redacted reasoning replay, CountTokens, foundation-model/system/application-inference-profile discovery, model-aware prompt caching/reasoning settings, Web View attachment upload and AWS named-profile selection are integrated through the existing provider, daemon and client contracts. Focused and Phase 14J host suites pass; live AWS/IAM/model invocation and physical Termux validation remain open. Google Vertex ADC/native transport is implemented separately in D15.
- [verified; host implementation] Build a broad, maintained provider catalog for hosted vendors and gateways (27 built-in descriptors including OpenAI, Anthropic, Google, OpenRouter, DeepSeek, Moonshot/Kimi, Mistral, Groq, Together, Fireworks, Cerebras, xAI, NVIDIA, Novita, Chutes, Perplexity, Cohere, Hugging Face, cloud-identity, and local runtimes) without equating catalog membership with verified protocol compatibility. Allow custom providers and custom model IDs when catalog data is absent or stale.
- [partially implemented — Phase 14J-D11] Support local/self-hosted inference targets including Ollama, LM Studio, llama.cpp servers, vLLM, and generic OpenAI-compatible endpoints. Ollama, LM Studio and vLLM have descriptor-declared discovery; llama.cpp reuses generic OpenAI-compatible `/models`. Additional runtimes, richer endpoint discovery, physical Termux verification and credential scenarios remain open. Keep local/no-key auth and cloud-hosted authentication distinct.
- [verified; 14J-D.7 host implementation] Implement descriptor-declared OAuth Device Authorization Grant (RFC 8628) with bounded polling, `authorization_pending`/`slow_down`/denial/expiry handling, daemon-only device codes, scope-gated status/cancel and reuse of the D1/D5 credential lifecycle. Physical Termux/browser validation remains pending.
- [verified; 14J-D.8 host implementation] Implement descriptor-declared provider command login using fixed argv, bounded stdout/timeout, cancellation and the existing credential/profile/router lifecycle. Physical Termux validation remains pending.
- [host implementation complete — 14J-D13/D14/D15; external validation open] Azure OpenAI Microsoft Entra identity uses a fixed Azure CLI token source with a short-lived in-memory cache and separate API-key mode. Amazon Bedrock uses the AWS CLI credential chain and SigV4 as a distinct cloud-identity method, with named AWS profile discovery/selection and runtime-only credentials. Google Vertex uses a separate Google ADC strategy through the fixed `gcloud auth application-default print-access-token` command, in-memory token caching and project/location-bound Gemini and Anthropic publisher transports. These are provider-specific implementations, not a generic cloud-identity abstraction. Live cloud identity/IAM verification and physical Termux validation remain open; custom header/form credentials are not implemented. Expose only methods actually supported by each provider descriptor.
- [verified; 14J-D.1] Store API keys separately from project/global provider profiles using opaque credential/account IDs; new profile saves never persist raw API-key values. The user-scoped store uses atomic replacement, a cross-process lock, symlink rejection, mode `0700` directory and `0600` file; Termux storage remains explicitly plaintext at rest.
- [verified; 14J-D.1] Support API-key, environment-variable and no-auth profile selection; environment values are never persisted. Support multiple accounts per provider identity, safe metadata listing, activation, label changes, expiry, revocation and removal.
- [verified; 14J-D.1] Automatically migrate legacy raw profile keys with write-before-delete and rollback cleanup; if storage migration fails, preserve the original config/key.
- [verified; 14J-D.1] Allow detached workers to recover a pinned persistent credential reference after manager restart, then hand the value to the worker only through the existing one-shot FD 3 channel.
- [verified; 14J-D.2] Add one runtime-owned typed credential-service facade, atomic bounded metadata-only audit events, and scope-gated authenticated daemon CRUD/read/audit APIs. New device pairings receive provider read scope but not provider management scope by default. Host targeted suites pass and the D2 source archive/release bundles are verified; the full repository inventory did not finish and Termux validation remains pending.
- [verified host implementation; 14J-D.3/D.4] Integrate credential accounts into terminal `/connect` and Web View account/profile management. Terminal `/connect` reuses the existing provider manager; daemon-attached `/connect`, `/provider accounts` and `/provider audit` are metadata-only clients; Web View supports account CRUD/audit, profile list/edit/activate/delete, and identity-bound account attachment through the canonical daemon API. Full physical Termux/Android validation remains open.
- [verified host implementation; 14J-D.3] Add owner-authorized paired-device `provider:manage` elevation. The daemon prints a one-time code only to the owner terminal, stores only its in-memory hash, enforces expiry/rate/attempt limits, persists successful scope grants and audit records, and never returns the code to the paired device over HTTP.
- [verified host implementation; 14J-D.4] Add metadata-only provider-profile APIs and Web View workflows for list/save/rename/remove/activate and identity-bound credential-account attachment. Validate replacement router state before publication, preserve immutable in-flight route plans, and roll back config bytes on failed router replacement. Paired-device mutations remain gated by owner-approved `provider:manage`.
- [verified; 14J-D.5/D.7/D.8] Add descriptor-declared OAuth/PKCE, device-code and provider-command methods individually, with their separate authorization and lifecycle contracts.
- [ ] Add cloud-identity methods individually where descriptors declare support; add provider-specific custom header/form credentials only where an adapter requires them.
- [partially implemented; 14J-D.10/D.11] Provider-native discovery exists for OpenAI-compatible `/models`, Anthropic `/models`, Gemini `/v1beta/models`, Ollama `/api/tags` + `/api/show`, LM Studio `/api/v1/models`, and vLLM `/health` + `/v1/models`. llama.cpp uses the generic OpenAI-compatible route. The daemon returns source, strategy, fetch timestamp, freshness and stale status, uses bounded caching/fallback, and leaves the configured model unchanged on failure. [verified host implementation; 14J-D.12] Add a separate cached, read-only models.dev V1 public provider/model metadata catalogue with fixed source URL, ETag/digest cache, stale fallback, pagination, safe metadata normalization, candidate adapter mapping, authenticated read APIs, TUI and Web View browsing. This catalogue is informational and does not become the executable provider registry. [ ] Add carefully validated provider-specific auth/header configuration, persisted/provider-scoped capability provenance, and more runtime descriptors where their metadata semantics are verified; perform live catalog and physical Termux/browser acceptance.
- [verified; host implementation] Define per-model capability and limit metadata (`src/providers/model-metadata.ts`, `src/context/model-limits.ts`): context window, max output, tool/function calling, streaming, vision/image input, audio/video where supported, reasoning controls, structured output, prompt caching, and supported request formats. Use verified per-model data for context sizing and tool availability; allow explicit user overrides with provenance.
- [verified; host implementation] Rebuild provider/model interaction around clear responsibilities: `/provider` (`list`, `use`, `remove`, `test`, `status`, interactive editor) manages provider profiles; `/connect` handles authentication/account connection; `/models` discovers, searches, previews, and selects models, preserving a manual model-ID path at all times across standalone and daemon-attached clients.
- [ ] Adapt LaudaCode's useful `/provider add/list/use/edit/remove`, test-before-save, authenticated model catalog fetch, and manual model-ID fallback. Adapt OpenCode's provider integration catalog, separate connect/model flows, OAuth/command/key/environment methods, account lifecycle, and model metadata. Adapt OpenClaude's descriptor-driven provider/vendor/gateway catalog, API-format selection, route metadata, provider validation, custom headers, local discovery, and secret handling. Reuse these designs in TermAgent's current architecture rather than copying their UI or implementation wholesale.
- [ ] Make API-format/adapter selection explicit for custom providers (for example Chat Completions, Responses, Responses-compatible, Anthropic Messages, Gemini native, and other verified protocols). Allow provider-specific options and headers with schema validation; never guess a protocol solely from a provider display name.
- [ ] Preserve existing provider configuration and behavior during schema migration: current profiles, environment-variable mappings, variants, model overrides, smart routing, role routes, fallback lists, retry policy, reasoning effort, custom headers, and working credentials must survive without requiring users to re-enter secrets.
- [verified host implementation — Phase 14J-C] Resolve a versioned immutable, secret-free route snapshot with provider descriptor + account/credential reference + endpoint + transport adapter + model + variant/capabilities. Daemon and standalone CLI share `createProviderRouteAuthority()`; explicit agent/command targets, role, eligible smart routing, default and bounded fallback selection are resolved to one pinned per-run execution before context sizing and Agent execution. Parent turns emit safe route diagnostics; child specialist, parallel and background tasks inherit the parent execution route when present, persist its identity and validate it in detached workers. Provider-profile/registry mutation APIs and terminal/Web View parity remain later 14J work; D.2 supplies only the credential-account API surface. Physical Termux validation is pending.
- [verified; host implementation] Define error-class-based fallback (`classifyProviderError()` in `src/providers/errors.ts` + `ProviderRouter.streamPlan()`). Only configured transient failures (network, timeout, rate limit, eligible server errors) may retry/fallback with bounded limits. Invalid credentials (401/403), quota (402), missing model (404), unsupported protocol/capability, overflow, malformed request (400/422), or cancellation fail fast with a precise redacted cause.
- [verified; host implementation] Add provider diagnostics and `/status` projections (`RuntimeStatus.providerDiagnostics` + `lockDiagnostics`, `ProviderRouter.diagnostics()`, `/status`, `/provider status`, `/doctor`) for selected provider/account/model/adapter, credential source (never secret value), context/output limits, capability flags, retries/fallbacks, and provider error category across terminal and Web View.
- [ ] Add adapter conformance tests for request URL/headers/body, response parsing, streaming/chunk fragmentation, tool-call IDs and metadata/signatures, tool-result round trips, multimodal payloads, reasoning, structured outputs, usage/cache fields, cancellation, retries, and 401/403 fail-fast behavior. Test every supported provider family, not just generic happy-path JSON.
- [verified; host implementation] Add provider security tests (`validateProviderEndpoint()` + `tests/providers/phase14j-catalog-and-fallback.test.mjs` + existing 14E/14J security suites) for endpoint validation, HTTPS defaults for remote endpoints, explicitly approved insecure/local exceptions, bounded redirects/responses, timeouts, credential redaction, auth refresh races, secret-store failures, and daemon restart.
- [ ] Add Termux/Android validation for provider setup, key entry, OAuth/device-code or command-based flows where supported, long provider/model lists, model search, manual IDs, disconnect/reconnect, and network loss. Ensure the `/provider` UX remains usable on narrow screens and does not require a desktop browser for API-key providers.

**Upstream references and adaptation rules:**

- **OpenCode V2:** use its provider catalog/integration model, `/connect` vs `/models` separation, declared key/OAuth/command/environment methods, provider-specific forms, multiple account lifecycle, custom provider configuration, and model metadata as architectural references. Keep HTTP/SSE and TermAgent's daemon-owned provider state; do not import OpenCode's dependency stack wholesale. References: [OpenCode provider CLI](https://dev.opencode.ai/v2/docs/cli/providers), [OpenCode provider configuration](https://dev.opencode.ai/v2/docs/providers/), [OpenCode provider catalog](https://opencode.ai/docs/providers/).
- **OpenClaude 0.31.0 source archive supplied in this project:** adapt `src/commands/provider/provider.tsx`, `src/components/ProviderManager.tsx`, `src/integrations/descriptors.ts`, `src/integrations/registry.ts`, `src/integrations/providerUiMetadata.ts`, `src/integrations/routeMetadata.ts`, `src/utils/providerDiscovery.ts`, `src/utils/providerValidation.ts`, `src/utils/providerProfile.ts`, and `src/utils/providerSecrets.ts` for descriptors, vendor/gateway catalogs, API-format selection, route metadata, validation, custom headers, local model discovery, OAuth and credential handling.
- **LaudaCode:** adapt the focused provider-management CLI workflow, authenticated catalog fetch, test-before-save behavior, manual model ID fallback, environment/config precedence, and provider status reporting. Its README primarily targets OpenAI-compatible endpoints, so use it as a compact Termux UX reference rather than as the native-protocol coverage target. References: [LaudaCode repository](https://github.com/Anon4You/Laudacode), [provider CLI](https://github.com/Anon4You/Laudacode/blob/main/src/cli.rs), [provider orchestration](https://github.com/Anon4You/Laudacode/blob/main/src/repl.rs).

**14H status:** Active / partially implemented. The runtime now anchors request estimation on the latest route-matching provider-measured context, estimates post-measurement deltas, applies a bounded route-scoped median correction, and checks compaction after final/no-tool responses. A bounded first-request provider-overflow compact-and-retry path is implemented. The UI marks local/recomputed values with `~`. New 2026-11-11 analysis pairs 110 exact provider captures with a 1,161-event durable session log: 110/110 usage records match by timestamp/route/input/output/full-request estimate, 11/11 turns match, and 3 compaction boundaries are replayed. The raw estimate has 40.5% weighted undercount, but a shadow replay of the existing runtime adaptive formula has +0.1% aggregate signed error, 3.5% mean absolute error, 2.1% p50, 13.7% p95, and 29.3% maximum absolute error. One request crossed the 84,000 usable budget at 84,381 while the adaptive prediction was 82,463; native token-count data was unavailable. This single Mercury-3 route confirms the value of existing route-scoped calibration, not a case for a global multiplier. The replay tool now supports `--session-log`, validates matching session identity, replays only prior measurements and compaction resets, and reports budget-crossing misses. Focused provider-trace replay tests: **9/9 PASS**. The 110 captures include 3 completed compactions, but this remains observational evidence, not clean-equivalent legacy-vs-current compaction A/B. The current full repository rerun after this analyzer change passed **85/85 test files; 744/744 tests** at serial concurrency. Remaining: independent provider/model traces, native tokenizer comparison where supported, cold-start and post-compaction calibration evaluation, controlled provider-backed A/B, explicit overflow-path validation, physical Android/Termux validation, workspace-wide usage analytics, multimodal/wire-framing costs, 500K+/1M and device-memory benchmarks, and richer subagent scope/conflict coverage. The previous device smoke was Linux x64 (`termux:false`). Phase 14H remains IN PROGRESS and is not accepted; at the user's explicit direction, Phase 14I may proceed in parallel with these known validation gaps, and any H regression encountered will be fixed when it manifests.

### Phase 14 gate

- [ ] Phases 14H, 14I, and 14J are complete and their implementation/research reports are linked from `PROGRESS.md`.
- [ ] The active provider/model/endpoint route supplies a verified context window and output limit, with explicit provenance and safe fallback for unknown models.
- [ ] Context accounting includes system/instruction/repository/skill/tool/message/multimodal/output costs; no stale sample/local 12K override or deprecated message-count truncation silently overrides a larger verified route window.
- [ ] Large repositories scale repository-map and retrieval allocations without dumping the entire codebase into the prompt or repeatedly rediscovering already-inspected files.
- [ ] Compaction is driven by the effective request budget, preserves recent complete turns and valid tool-call/result groups, retains machine-readable exploration/read/evidence/task/skill state, and does not cause repeated repository-wide exploration.
- [ ] Global, repository, and nested `AGENTS.md` / `TERMAGENT.md` / `CLAUDE.md` instruction scopes resolve deterministically for parent and child agents; relevant loaded skills survive compaction/restart without permanently loading every skill body.
- [ ] Parent agents receive in-flight child task completion/failure events and handle every launched task. Notifications are durable, delivered, consumed, and deduplicated across turn boundaries/restarts.
- [ ] Child agents resolve the exact daemon-owned provider/account credentials without persisting raw secrets. Provider 401/403 failures fail fast and cannot create retry/spawn loops.
- [ ] Session-state mutation remains sequence-safe under concurrent workers. The lock wait/recovery policy handles live, stale, malformed, and crashed owners without false `Session state is busy` failures or unsafe lock deletion.
- [ ] JSONL/event appends avoid unnecessary full-history rescans while preserving atomic durable sequence assignment and recovery after partial writes.
- [ ] Tool-call/activity/task events appear in the active Web View and attached terminal before a run is stopped. Reconnect replays missed durable events and reconciles state exactly once; the original “tool calls appear only after reconnect” symptom is covered by an end-to-end regression.
- [ ] Provider architecture distinguishes identity, account, credential, endpoint, protocol adapter, model, and capabilities. Unsupported formats fail explicitly rather than falling through to OpenAI-compatible.
- [ ] `/provider`, `/connect`, and `/models` cover provider lifecycle, supported authentication methods, model discovery/search, manual IDs, custom endpoints, local models, and safe diagnostics on mobile and Web View.
- [ ] Native provider adapters and OpenAI-compatible gateways pass adapter conformance tests for streaming, tools, metadata, multimodal requests, usage, cancellation, retries, and error classes.
- [ ] Provider/model state is daemon-owned and identical for terminal, browser, parent agents, subagents, and background tasks; credentials never appear in session/event/browser/log projections.
- [ ] Browser and terminal remain equivalent runtime clients; permissions/questions are deterministic; reconnect, daemon restart, task recovery, lock recovery, and cancellation are tested.
- [ ] Run the full repository test suite, focused 14A–14J suites, TypeScript/build/package checks, browser distribution/syntax checks, daemon restart/reconnect tests, and physical Termux/Android/Brave/Chrome validation. Record known unrelated failures explicitly; do not call a timed-out aggregate test run a pass.

---

# Phase 15 — VS Code integration (discontinued / deferred indefinitely)

**Roadmap decision (2026-11-01):** Phase 15 is no longer an active milestone. Do not allocate implementation or maintenance work to a VS Code extension while the browser/cloud roadmap is the primary target. Preserve the generic protocol, typed client, presentation-independent runtime, and extension-friendly contracts. The original 15A–15D specification is preserved unchanged in `docs/research/PHASE15-DEFERRED-SPEC.md`; reopening requires an explicit roadmap decision.

### Remaining MCP work — explicitly deferred for a future phase

The following MCP scope is intentionally deferred. Do not start it as part of Phase 16B; resume it only when explicitly scheduled:

- Sampling
- Elicitation
- MCP Tasks
- Server-originated requests
- Typed structured content
- Deprecated HTTP+SSE transport
- A dedicated Web View MCP/OAuth panel

Modern 2026-07-28 Roots `InputRequiredResult` / `inputRequests` support is also a known protocol gap; D32 deliberately does not advertise that capability until the input-request flow is implemented. Live third-party interoperability and physical Termux/Android acceptance remain separate validation items.

# Phase 16 — Selected capability completion

**Roadmap decision (2026-11-01):** actively complete 16A, 16B, 16D, 16E, and 16F. Defer 16C notebooks. Existing partial foundations are not considered completion; each capability requires the scoped deliverables and its own regression gate.

### 16A — LSP/code intelligence (SELECTED; 16A.1–16A.7 host implementations complete; physical device acceptance remains)

- [verified] Retain the existing 13N-E asynchronous diagnostic state tracker and EvidenceLedger integration as the diagnostics state contract.
- [verified] Separate the Agent's bounded diagnostic wait from diagnostic lifecycle: writes wait 1.5 seconds by default, pending snapshots remain live, the default no-publication lifecycle budget is 30 seconds, and late current-document publications can reopen timed-out state. Deliver late settled results once at the next safe Agent request boundary through the existing tracker; the fingerprint map is only a bounded delivery cursor. See `docs/phases/PHASE16A-DIAGNOSTIC-WAIT-ASYNC-PUBLICATION-2026-12-05.md`, `docs/research/PHASE16A-OPENCODE-OPENCLAUDE-ASYNC-DIAGNOSTICS-2026-12-05.md`, and `docs/protocol/LSP-MANAGER.md`. Focused regression: 24/24 PASS.
- [verified] Termux/Android initial clangd acceptance reported by the user: executable discovery, automatic launch, diagnostics, definition navigation, references and document symbols all passed. Repeat-write/late-publication retest, process cleanup and memory acceptance remain open.
- [verified] 16A.1: Add a provider-neutral LSP stdio JSON-RPC transport and workspace-scoped process manager with initialize/capability negotiation, lazy registration, stderr handling, bounded requests/timeouts/cancellation, graceful shutdown, process-group cleanup and opt-in bounded restart. See `docs/phases/PHASE16A1-LSP-PROCESS-MANAGER-2026-12-04.md`, `docs/research/PHASE16A1-OPENCLAUDE-LSP-MANAGER-ADAPTATION-2026-12-04.md`, and `docs/protocol/LSP-MANAGER.md`.
- [verified] 16A.2: Implement workspace-scoped document synchronization (`didOpen`/`didChange`/`didSave`/`didClose`), monotonic document versions, per-document ordering, stale-generation/version rejection, and `publishDiagnostics` routing into the existing tracker. Feed successful trusted Agent mutations through the optional `lspDocuments` injection and project bounded diagnostic batches into the existing EvidenceLedger. See `docs/phases/PHASE16A2-LSP-DOCUMENT-SYNC-DIAGNOSTICS-2026-12-04.md` and `docs/protocol/LSP-MANAGER.md`; focused suite 29/29 PASS; real clangd 17 host smoke reports error then clean after correction.
- [verified] 16A.3: Add capability-gated `textDocument/definition`, `textDocument/references`, `textDocument/documentSymbol`, and `workspace/symbol` operations to the document coordinator. Normalize `Location`/`LocationLink`/symbol results, preserve hierarchical symbol containers, validate 1-based UTF-16 positions, bound results/output and workspace-symbol startup concurrency, and fail explicitly when a server does not advertise the requested capability.
- [verified] Expose read-only `lsp_definition`, `lsp_references`, `lsp_document_symbols`, and `lsp_workspace_symbols` tools through the existing ToolRegistry. The Agent includes them only when a trusted `lspDocuments` coordinator is injected; Phase 16A.4 now supplies it from the standard terminal/server runtime when validated definitions exist. File requests respect workspace and agent scope boundaries.
- [verified] Add focused mock-server, Agent schema visibility, scope/capability, hierarchy and position regressions; 47/47 focused Phase 16A tests pass. A real clangd 17 host smoke returns definition, references, document symbols and workspace symbols. See `docs/phases/PHASE16A3-LSP-NAVIGATION-SYMBOLS-2026-12-04.md` and `docs/research/PHASE16A3-OPENCODE-OPENCLAUDE-LSP-NAVIGATION-2026-12-04.md`.
- [verified] 16A.4: Load explicit global and trusted workspace LSP definitions; require an explicit canonical-workspace `termagent lsp trust` action before parsing project LSP config; add status/untrust operations and a private atomic trust store; reject symlinked config directories, validate server cwd containment and overlays, and roll back invalid trust grants; inject one lazy coordinator into standalone terminal and daemon/server Agent turns and close it with runtime ownership. The runtime integration test confirms all four navigation tools enter the standard Agent schema without eager server startup. Combined focused Phase 16A regression: 55/55 PASS. See `docs/phases/PHASE16A4-TRUSTED-LSP-CONFIG-RUNTIME-2026-12-05.md` and `docs/research/PHASE16A4-OPENCODE-OPENCLAUDE-LSP-CONFIG-RUNTIME-2026-12-05.md`.
- [verified] 16A.5: Fuse bounded, already-observed LSP symbols and navigation into repository retrieval ranking/excerpt centering; attach scoped cached diagnostics to matching retrieved files as explicitly advisory evidence; preserve semantic declarations, navigation targets and bounded diagnostic detail in the existing EvidenceLedger/checkpoint projection for resumed verification context. The coordinator exposes only in-workspace, scope-filtered evidence and invalidates semantic caches on document content changes/closes. Retrieval never starts LSP processes, and unsupported languages retain the lexical/structural path. Symlinked workspace roots are canonicalized for evidence matching. Focused Phase 16A + phase-2 retrieval compatibility run: 102/102 PASS, including navigation-target weighting, symlink-root matching, out-of-root diagnostic rejection and checkpoint serialization/replay. See `docs/phases/PHASE16A5-LSP-RETRIEVAL-EVIDENCE-FUSION-2026-12-05.md` and `docs/research/PHASE16A5-OPENCODE-OPENCLAUDE-LSP-EVIDENCE-RETRIEVAL-2026-12-05.md`.
- [verified] 16A.6: Add private workspace-scoped process journals around the existing LSP manager. Persist only PID/start identity/process-group/session/cwd plus TermAgent owner identity; never persist process handles, stdio, JSON-RPC state, commands, arguments or environment. Startup recovery serializes through the existing process-lock helper, verifies owner death and Linux `/proc` identity before using the existing process-group terminator, skips live owners and mismatched/reused PIDs, and re-registers from current trusted config lazily. Four process-recovery tests cover killed-owner orphan cleanup, graceful journal removal, concurrent live runtimes and PID-reuse mismatch. Combined focused Phase 16A + Agent + diagnostics + retrieval compatibility: 106/106 PASS. See `docs/phases/PHASE16A6-LSP-DURABLE-PROCESS-RECOVERY-2026-12-05.md` and `docs/research/PHASE16A6-OPENCODE-OPENCLAUDE-LSP-PROCESS-RECOVERY-2026-12-05.md`.
- [verified] 16A.7 host implementation: Add the 34-entry OpenCode-documented LSP catalog, installed-executable discovery (PATH and workspace-local npm bins), project-marker gating, deterministic extension ownership, trusted config merge/override/disable behavior, and the read-only `termagent lsp list` inspection command. Termux detection now selects verified `pkg install` hints for `clangd` (the merged `clang` package), Dart, Deno, Gleam, Go/gopls, Lua, Rust/rust-analyzer, SourceKit LSP, Tinymist and ZLS, with `nodejs-lts` plus `npm`/Ruby prerequisites for supported npm/gem installation guidance. Catalog inspection is non-executing and no automatic downloads or installations occur. Physical Termux/Android acceptance remains open. See `docs/phases/PHASE16A7-LSP-BUILTIN-CATALOG-2026-12-05.md` and `docs/research/PHASE16A7-OPENCODE-OPENCLAUDE-LSP-CATALOG-2026-12-05.md`.
- [ ] Complete physical Termux/Android language-server installation, launch, process cleanup, memory and navigation acceptance.

### 16B — Web tools (SELECTED; host implementation complete, external/device acceptance open)

- [verified] Add agent-facing `web_fetch` and configured `web_search` through the existing built-in registry and `ToolRegistry`; no parallel web runtime.
- [verified] Define a dedicated `network` permission action. Web tools force an explicit prompt even in `auto` mode; network `deny` is a hard stop unless a matching operator allow rule exists.
- [verified] Add bounded Exa, SearXNG and generic JSON search adapters, result normalization, allow/block domain filters, strict URL filtering, API-key redaction and conditional search registration.
- [verified] Add public-only HTTP(S) fetch with DNS all-answer validation, pinned-IP dial, IPv4/IPv6 special-use rejection, same-origin redirect revalidation, cancellation, time/body bounds, MIME/encoding checks and source URL redaction.
- [verified] Preserve complete fetched results up to 2 MiB through the existing `ToolOutputStore`; use the existing bounded context reference projection rather than a second result store.
- [verified] Add 22 focused regressions for providers, permission, SSRF/DNS/redirects, content bounds, redaction, child-agent deny visibility and managed-output/context integration. See `tests/phase16b-web-tools.test.mjs`.
- [verified] Document upstream research, tool behavior, environment configuration, security boundaries and deliberate limitations in `docs/research/PHASE16B-OPENCLAUDE-OPENCODE-ZERO-WEB-TOOLS-ADAPTATION-2026-12-03.md` and `docs/protocol/WEB-TOOLS.md`.
- [verified] Full official and supplemental regression suites, clean build, distribution verification, package dry-run and source-archive integrity/checksum gates pass; see the Phase 16B report. Live provider interoperability and physical Termux/Android acceptance remain open.

### 16B.1 — Upstream provider and fetch parity (HOST IMPLEMENTATION COMPLETE; live acceptance open)

- [verified] Replace the initial `src/tools/web.ts` with the user-supplied, expanded implementation; retain its URL redaction, decoded-byte bounds, compression, charset handling, robust HTML scanner, metadata extraction, paging, caching and retry behavior.
- [verified] Adapt OpenCode's Exa, Firecrawl, Parallel, Tavily and TinyFish MCP/search adapters, including JSON/SSE response handling, TinyFish session initialization, structured results, publication metadata, bounded MCP bodies and explicit error handling.
- [verified] Adapt OpenClaude's Exa free tier, Ollama, You.com, Jina, Brave, Bing, Mojeek, Linkup, AnySearch and Keenable adapters alongside existing SearXNG/custom endpoints. AnySearch and Keenable remain explicit-only; paid/model-provider credentials are not silently reused.
- [verified] Add `auto` provider fallback with permission destination disclosure, retry-after-aware cooldowns, immediate visibility for authentication failures, and genuine-empty-result privacy behavior. Preserve legacy single-provider selection when the selector is unset.
- [verified] Add Exa free-tier objective/source metadata, result publication parsing, request spacing and quota cooldown behavior; add You.com `snippets[]` normalization and provider-specific auth headers.
- [verified] Extend `web_fetch` with 30–120 second request timeout configuration, bounded character paging, compressed response decoding, and raw HTML output while retaining TermAgent DNS pinning, public-address checks and same-site redirect restrictions.
- [verified] Add direct mocked adapter/protocol/security regressions. Latest focused Phase 16B/16B.1 suite: 47/47 PASS; full package/build/package gates recorded in the Phase 16B.1 report.
- [ ] Verify live external provider interoperability, billing/quota behavior and physical Termux/Android network acceptance.

### 16B.2 — Web tool orchestration and call consolidation (HOST IMPLEMENTATION COMPLETE)

- [verified] Remove empty `{}` `web_search` / `web_fetch` placeholder calls from useful mixed provider responses before assistant transcript persistence and lifecycle creation; preserve a lone malformed call for normal validation feedback.
- [verified] Add `web_research` as a composite tool that performs one search plus one-to-ten explicit page fetches using the existing `runSearch` / `runFetch` implementations.
- [verified] Combine search destination and all explicit fetch URLs into one forced `network` permission request; each fetch retains DNS pinning, public-address validation, same-site redirect checks, time/body bounds and untrusted-content handling.
- [verified] Canonicalize one local `web_search` plus one or more local `web_fetch` calls emitted in the same provider response into one `web_research` call before persistence, execution, output projection and the next provider request. Provider-hosted calls are not rewritten.
- [verified] Add regression coverage for empty placeholders, multiple fetch coalescing, provider-hosted non-coalescing, one combined permission prompt and end-to-end tool-result replay; focused orchestration/web/inventory run passes 61/61.
- [verified] Complete package suite passes 1,247/1,247; TypeScript build, distribution verifier, npm package dry-run and source archive integrity/checksum pass. See `docs/phases/PHASE16B2-WEB-TOOL-ORCHESTRATION-2026-12-04.md`.
- [ ] Repeat provider/device acceptance from Phase 16B.1 on live external endpoints and physical Termux/Android.

### 16C — Notebook/structured document editing (DEFERRED)

No implementation is scheduled. The deferred scope is preserved in `docs/research/PHASE16C-NOTEBOOKS-DEFERRED-SPEC.md`; do not add notebook dependencies as part of the selected Phase 16 roadmap.

### 16D — Structural repository intelligence (SELECTED; useful foundation exists)

- [verified] Retain the existing file inventory, cached source analyses, import edges, structural rank and token-bounded repository map.
- [verified] 16D.1: add SHA-256 content identity and bounded content-addressed analysis artifacts; reuse identical bytes across paths and metadata-only changes.
- [verified] 16D.1: persist versioned dependency/reference edges and structural ranks; incrementally invalidate changed sources, changed/deleted targets, import-resolution changes, and identifier document-frequency dependents. Incremental output matches a clean rebuild in regression coverage.
- [verified] 16D.2: expand language-aware structural analysis to Go, Rust, Java, C/C++, C#, Kotlin, PHP, Ruby and Swift, with Vue/Svelte script fallback; preserve and harden existing JS/TS/Python lexical parsing.
- [verified] 16D.2: add language-aware import resolution for Go modules, Rust crate modules, Java package paths, C/C++ quoted includes, and common C#/Kotlin/PHP/Ruby imports. Cache/analyzer/graph versions are bumped so prior analyses are not reused under changed semantics.
- [verified] Fuse lexical path/body matches, static symbols, already-observed LSP symbols/navigation, fresh previous-session reads/searches/symbols/mutations, dependency-graph neighbors and structural rank through weighted reciprocal-rank fusion. Prior reads are freshness-checked and can recenter excerpts; they do not suppress operations. Both terminal and daemon/API runtimes project the existing latest context checkpoint through one validated retrieval-evidence helper. Diagnostics remain advisory and do not create retrieval candidates. See `docs/phases/PHASE16D3-RETRIEVAL-EVIDENCE-FUSION-2026-12-06.md` and `docs/research/PHASE16D3-OPENCLAUDE-OPENCODE-RETRIEVAL-FUSION-ADAPTATION-2026-12-06.md`. Focused 16D.1–16D.3 + Phase 16A.5 + Phase 2 gate: 79/79 PASS.
- [verified] 16D.4: retain the existing `FileReadStateCache` pre-execution freshness/coverage gate and add a bounded Agent-run-local pre-execution page gate for equivalent `grep`, `glob` and `repo_map` operations. In-flight reservations suppress duplicate parallel calls; completed pages are reused without a second filesystem search; offset pagination and wider requests after a truncated result remain available. Failed/cancelled calls release reservations, and successful write/shell/provider-hosted operations invalidate the search view. Prior-turn checkpoint searches remain retrieval evidence and never suppress a new turn. Late search completions cannot repopulate a cache revision invalidated by a concurrent mutation. The existing 13M-P4 exact-call/no-progress safety ladder remains separate. See `docs/phases/PHASE16D4-EXPLORATION-AWARE-REDUNDANT-OPERATION-PREVENTION-2026-12-06.md` and `docs/research/PHASE16D4-OPENCODE-OPENCLAUDE-EXPLORATION-DEDUPE-ADAPTATION-2026-12-06.md`. New tests 14/14 PASS; combined 16D.1–16D.4, 16A.5, 13N read/evidence, 13M-P4 and Phase 9 context performance gate 98/98 PASS; Phase 14H continuity/replay and 10K-module fixture 31/31 PASS.
- [ ] Complete the full repository `npm test` gate on a sufficiently long-duration host; the 600-second run timed out after 106 passing test results and no reported failures, so focused regression passes are not a substitute for a completed full suite.
- [ ] Complete larger-repository and physical Termux/Android performance, memory, and filesystem acceptance.
- 16D.1 report/research: `docs/phases/PHASE16D1-CONTENT-HASH-GRAPH-INVALIDATION-2026-12-06.md`; `docs/research/PHASE16D1-OPENCLAUDE-CONTINUE-AIDER-ADAPTATION-2026-12-06.md`.
- 16D.2 report/research: `docs/phases/PHASE16D2-LANGUAGE-COVERAGE-PARSER-FALLBACKS-2026-12-06.md`; `docs/research/PHASE16D2-OPENCLAUDE-OPENCODE-LANGUAGE-ANALYSIS-ADAPTATION-2026-12-06.md`.

### 16E — Memory and project knowledge (SELECTED; host implementation complete)

- [verified] Define a workspace-scoped, provenance-bearing, inspectable knowledge record and lifecycle (`src/context/knowledge.ts`, `src/tools/knowledge.ts`, CLI `/memory`).
- [verified] Separate durable user/project knowledge (`origin: 'durable'`, persisted in `.termagent/knowledge/store.json`) from live repository-derived facts (`origin: 'repo-derived'`, rejected from durable persistence).
- [verified] Add explicit memory provenance and invalidation rules (manual/superseded invalidation, TTL expiration, SHA-256 workspace file-drift detection, re-verification, secret rejection, and workspace symlink/path containment).
- [verified] Add optional semantic/vector retrieval (`KnowledgeEmbeddingProvider` hybrid lexical + cosine scoring with graceful lexical degradation) without coupling core session truth or durable JSON storage to one storage engine.
- [verified] Make memory import/export inspectable and reversible (`termagent-knowledge-v1` checksum-verified bundles, `--dry-run` diff preview, automatic pre-import backup snapshots, and atomic `rollbackImport()`). See `docs/phases/PHASE16E-PROJECT-KNOWLEDGE.md`.

### 16F — Advanced provider protocol maturity (SELECTED; host implementation complete)

**Scope boundary:** Phase 14J now owns the provider registry, profile/auth lifecycle, model catalog, selected protocol adapters, provider manager, model capability metadata, and their conformance/security gate because the canonical Phase 14 daemon and Web View must manage the same provider state. Do not duplicate that work here.

- [verified] Preserve typed provider stream events, AbortSignal cancellation, retry/backoff, Retry-After handling, cancellation during backoff, idle-stream distinction and partial-output replay safeguards from 13N-F.
- [verified] Extend provider-specific structured-output (`ProviderResponseFormat`), prompt caching (`ProviderCachePolicy`, 4-breakpoint budget, gateway `anthropic/*` & `qwen/*` inline `cache_control`, `prompt_cache_key`, Gemini `cachedContent`), and advanced reasoning (`thinkingMode`, `thinkingBudgetTokens`, `fitThinkingBudget()`, Gemini `includeThoughts`) contracts across OpenAI-compatible, Anthropic, Gemini, and Bedrock adapters (`src/providers/cache-policy.ts`, `src/providers/types.ts`). Realtime audio/video/batch protocols explicitly deferred in `docs/research/PHASE16F-OPENCODE-GAP-ANALYSIS-AND-PROTOCOL-MATURITY.md`.
- [verified] Add zero-dependency deterministic HTTP cassette recorder/replay (`src/providers/recorder.ts`, `termagent-http-cassette-v1` with secret redaction and field-level `requestDiff()`) and differential conformance fixtures (`tests/providers/phase16f-advanced-protocol-conformance.test.mjs`), reusing `tests/providers/adapter-conformance-harness.mjs`.
- [verified] Evaluated transport adapter coverage against OpenCode `c7a2d918`; all 29 built-in descriptors (including `cloudflare-workers-ai` and `cloudflare-ai-gateway`) are covered by the 4 existing adapters, so no extra transport adapter is needed yet. Report: `docs/phases/PHASE16F-ADVANCED-PROVIDER-PROTOCOL-MATURITY.md`; research: `docs/research/PHASE16F-OPENCODE-GAP-ANALYSIS-AND-PROTOCOL-MATURITY.md`.

**Selected 16A/16B/16D/16E/16F scope is authoritative; 16C remains deferred.**

### Phase 16 gate

- [verified] Every deferred capability has an explicit adopt/adapt/rewrite/defer decision (recorded in `docs/research/PHASE16F-OPENCODE-GAP-ANALYSIS-AND-PROTOCOL-MATURITY.md` and prior 16A/16B/16D/16E research records).
- [verified] No capability is intentionally degraded solely because it is complex.
- [verified] New capabilities integrate with the canonical session/interaction/protocol architecture (live external provider and physical Termux/Android validation remain open).

---

# Phase 17 — Persistent runtime operations, notifications and Telegram companion (PLANNED)

This phase follows Phase 14 closure and the selected Phase 16 capabilities. It prepares TermAgent for reliable 24/7 operation without beginning Phase 18 cloud workspace deployment. The single daemon selected in Phase 14F is the only agent/runtime owner.

### 17A — Repository and runtime-state architecture migration and cleanup (host implementation complete)

- [verified] Follow `docs/REPO-STRUCTURE.md` and `AGENTS.md` when current layout blocks correct evolution.
- [verified] Keep new runtime-state domain modules under `src/runtime/` and mirror tests under `tests/runtime/`, keeping the browser app under `web/` and one authoritative owner per capability.
- [verified] Use `docs/research/OPENCLAUDE-TERMAGENT-RUNTIME-STORE-REVIEW-2026-11-12.md` and `docs/research/PHASE17A-OPENCODE-RUNTIME-STATE-ARCHITECTURE.md` (OpenCode `c7a2d918`) as the runtime-state characterization.
- [verified] Central runtime path resolver & configurable state root (`src/runtime/state-root.ts`): `resolveRuntimeStateRoot()` (`TERMAGENT_STATE_ROOT` override, `~/.termagent` default), explicit domain owners and state classes (`DURABLE`, `DERIVED`, `ARTIFACT`, `SENSITIVE_DIAGNOSTIC`), and `resolveSafeTraceExportPath()` isolating exports outside `provider-traces/`.
- [verified] Stable opaque project/workspace identity index (`src/runtime/project-index.ts`): `ProjectIndexStore` (`projects/index.json`, `proj_<16-hex>` IDs, symlink canonicalization, filesystem-only VCS discovery, and `indexLegacyFlatSessions()` preserving `SessionStore` JSONL and flat-path readers).
- [verified] Per-domain retention & reference-safe GC (`src/runtime/lifecycle.ts`): `runRuntimeLifecycleSweep()` protects referenced `tool-output://` artifacts, live/running tasks, and recoverable snapshots while treating `snapshots/<sessionId>/` strictly as an opaque Git boundary.
- [verified] Versioned, dry-run, SHA-256 manifest-verified, resumable, and rollback-compatible migration engine (`src/runtime/migration.ts`, `RuntimeMigrationManager`) supporting session-grouped task migration without deleting source paths until destination verification succeeds. Report: `docs/phases/PHASE17A-RUNTIME-STATE-ARCHITECTURE.md`.
- [ ] Physical Termux/Android verification and full repository `npm test` run on an extended host remain open.

### 17B — Runtime notification service and durable outbox

- [verified] Defined renderer/platform-neutral notification intents (`src/notifications/types.ts`, `intentFromRuntimeEvent()` in `src/notifications/outbox.ts`) sourced from canonical run/task/permission/milestone/schedule/daemon/owner runtime events.
- [verified] Added daemon-owned durable outbox (`NotificationOutbox` in `src/notifications/outbox.ts`, `<stateRoot>/notifications` registered in `src/runtime/state-root.ts`) with exact `dedupeKey` identity, `pending`/`claimed`/`delivered`/`failed`/`unknown`/`suppressed` states, exponential backoff + `Retry-After` metadata, and crash/restart recovery (`recoverStaleClaims()` distinguishing pre-dispatch `pending` recovery from post-dispatch `unknown`).
- [verified] Separated agent execution outcome from notification delivery outcome (`dispatchPending()` isolates adapter crashes and ambiguous transport timeouts inside outbox state without throwing or rerunning agent work).
- [verified] Added durable notification preferences by category, project/session/task mute filters, `minImportance`, timezone-aware quiet hours (with overnight wrap + `allowUrgent`), coalescing window, and sliding-window rate limits.
- [verified] Added boundary secret and sensitive-output redaction (`src/notifications/redact.ts`) before persistence or delivery and minimal metadata-only `audit.jsonl` records without raw payload dumps.
- [verified] Added policy-gated `notify_owner` tool (`src/notifications/tool.ts`) with no recipient/target argument (rejecting injected target keys at preflight, gated by `isOwnerPaired()`), without adding generic arbitrary-target `send_message` to `builtinTools()`. Report: `docs/phases/PHASE17B-NOTIFICATION-SERVICE-OUTBOX.md`.
- [ ] Physical Termux/Android verification and full repository `npm test` run on an extended host remain open.

### 17C — Telegram owner companion (initially single-user/private)

- [verified] Added optional zero-dependency TypeScript Telegram Bot API adapter owned by the runtime daemon (`TelegramCompanion` in `src/notifications/telegram.ts`, registered `<stateRoot>/telegram` in `src/runtime/state-root.ts`), plugging directly into `NotificationOutbox` as a `NotificationDeliveryAdapter`.
- [verified] Implemented explicit owner pairing (`createPairingChallenge()`, `/start <code>` & `/pair <code>`), 5-minute default expiry, SHA-256 hash-only storage, atomic one-time consumption, sliding-window failed-attempt rate limiting, explicit revocation (`revokeOwner()`), and strict single private chat scope (`chat.type === 'private'`, rejecting groups/channels/bots).
- [verified] Enforced daemon-only bot token isolation via `sanitizeDaemonChildEnv()` (`src/util/child-env.ts`) wired into shell, task worker, plugin hook, and builtin tool subprocesses, masked status output, and `redactTelegramError()` log/error scrubbing.
- [verified] Delivered opted-in canonical outbox notifications (`run.completed`, `run.failed`, `permission.required` with deep-links, `milestone`, `schedule.report`, `daemon.degraded`, `daemon.recovered`, `owner.message`) verified offline and live end-to-end with Cloudflare Workers AI (`@cf/qwen/qwen3.8-27b`) + Telegram Bot API (`getMe` + `sendMessage`).
- [verified] Enforced Telegram 4096-character limit with HTML escaping, per-chat pacing (`1100ms` default), HTTP 429 `retry_after` propagation, and ambiguous-delivery classification (`unknown`) with zero token-per-message streaming.
- [verified] Persisted inbound update cursor/dedup (`lastUpdateId`, `processedUpdateIds`) and enforced single ingress mode (`polling`, `webhook`, or `none`).
- [verified] Explicitly deferred Telegram approval/control commands (`/approve`, `/deny`, `/run`, `/cancel`, etc.) until canonical multi-client `PermissionGate` parity is enabled. Report: `docs/phases/PHASE17C-TELEGRAM-OWNER-COMPANION.md`.
- [ ] Physical Termux/Android verification and full repository `npm test` run on an extended host remain open.

### 17D — Scheduled and event-triggered automation

- [verified] Added user-owned one-shot (`at`) and recurring (`every`, 5-field `cron`) schedules (`src/automation/cron.ts`, `src/automation/manager.ts`, registered `<stateRoot>/automations` in `src/runtime/state-root.ts`) with pause/resume/edit/manual-trigger/remove and zero-dependency IANA timezone-aware next-run calculation (`Intl.DateTimeFormat`, missed-slot skipping).
- [verified] Executed scheduled agent runs in fresh, bounded sessions (`sched_*` / `whk_*`, `maxToolRounds`, `timeoutMs`, `allowedSkills`, `model`/`provider` policy) tracked in a durable process-locked execution ledger (`ledger.json`).
- [verified] Separated trigger admission (`admitDueSchedules`, `handleWebhookEvent`), execution (`AgentExecutionAdapter` / `ScriptExecutionAdapter`), and outbound delivery (`AutomationDeliverySink`, with `createOutboxDeliverySink()` bridging to Phase 17B `NotificationOutbox`) so delivery failures never fail or rerun jobs.
- [verified] Gated restricted script-only/no-agent mode behind `assertValidScriptIsolation()` requiring explicit verified workspace isolation (`verified: true`, absolute `workspaceRoot`) and bounded `timeoutMs`/`maxOutputBytes`.
- [verified] Added authenticated external event triggers (`registerWebhook`, `handleWebhookEvent`, `verifyHmacSha256Signature`) with SHA-256 hash-only secret storage, constant-time HMAC-SHA256 validation, event allowlists, delivery-ID dedupe into the same ledger, and untrusted JSON prompt framing (`formatUntrustedWebhookPrompt()`).
- [verified] Enforced recursive/runaway scheduling protection via `RecursiveSchedulingError` blocking scheduled-agent sessions from mutating schedules, 60-second minimum recurring interval, concurrency caps, and consecutive-failure auto-pause. Report: `docs/phases/PHASE17D-SCHEDULED-EVENT-AUTOMATION.md`.
- [ ] Physical Termux/Android verification and full repository `npm test` run on an extended host remain open.

### 17E — Daemon health, watchdog and operational recovery

- [verified] Exposed unified non-secret operational health (`collectDaemonHealth()` in `src/runtime/health.ts`) aggregating runtime owner, heartbeat staleness, provider connectivity probes, scheduler counts/failures, notification outbox backlog, Telegram companion status, and structured `degradedReasons`.
- [verified] Added bounded graceful shutdown (`performGracefulShutdown()`), task settlement, interrupted-run recovery (`recoverDaemonAfterRestart()` + `AutomationManager.recoverInterruptedRuns()`), and supervisor-compatible exit semantics (`SUPERVISOR_EXIT_CODES`).
- [verified] Added `DaemonWatchdog` distinguishing stale internal heartbeats (`WATCHDOG_STALE: 124`) from ordinary Telegram, provider, or network disconnects (`degraded`, `processFailure: false`).
- [verified] Emitted deduplicated `daemon.degraded` and `daemon.recovered` owner notifications on state transitions via `NotificationOutbox`.
- [verified] Verified abrupt kill, restart, network outage, Telegram 429/5xx, failed delivery, ambiguous send timeout, and scheduler restart in `tests/runtime/phase17e-daemon-health-watchdog.test.mjs`. Report: `docs/phases/PHASE17E-DAEMON-HEALTH-WATCHDOG.md`.
- [ ] Physical Termux/Android verification and full repository `npm test` run on an extended host remain open.

**Phase 17 exit criteria:** one daemon owns the runtime; owner notification routing is secure and auditable; delivery is restart-safe and distinct from execution; scheduled work is bounded/recoverable; operational health is observable. Phase 17 does not implement cloud workspaces or public multi-tenant deployment.

---

# Phase 18 — TermAgent Cloud Edition (future direction; NOT ACTIVE)

This is a strategic architecture direction only. Do not start deployment or build the cloud product until Phase 14 and selected Phase 16 capabilities have been audited and closed. Preserve these design constraints while implementing earlier work: TermAgent remains the single agent engine; local and cloud use the same Agent/ToolRegistry/provider/session/protocol contracts; a local or remote `ExecutionEnvironment` adapter owns filesystem/process operations; provider credentials remain in the control plane; untrusted build/test/shell commands run in a workspace sandbox rather than as children of the public API process.

Future workstreams are 18A cloud runtime foundation, 18B workspace manager/Git import, 18C sandboxed remote execution, 18D extension of the existing mobile-first Web View, 18E workflows built from existing specialist agents, and 18F persistence/recovery/observability/resource budgets. Phase 14F has selected a single-daemon topology: the same daemon/control-plane owner serves local terminal, browser and (after Phase 17) Telegram clients; cloud workspaces are execution adapters, not additional agent runtimes. Railway is the preferred control-plane candidate and its separate VM Sandbox API should be evaluated as the first workspace adapter; untrusted commands must never run as children of the control-plane service. Compare Railway Sandboxes with Daytona/E2B/Coder-style execution, including private-network reachability, persistent workspace lifecycle, resource caps and current cost, before selecting infrastructure.

**Entry gate:** Phase 14 secure remote access and single-daemon multi-client parity are complete; selected Phase 16 work and Phase 17 persistent operations/notification gates are complete; secrets are separated from workspace execution; workspace isolation/resource limits and persistent storage/recovery have been tested; cost/hosting review is current.

# TermAgent architecture owners

Keep protocol, session, tool, UI, plugin, skill, context, and release decisions tied to the owning module documented in `ARCHITECTURE.md` and `docs/REPO-STRUCTURE.md`.


# Historical completed work

The 1.7 execution-safety, semantic loop detection, completion gate, provider manager, and earlier UI primitives remain historical baseline work. Phase 12 supersedes the visual treatment of the transcript, picker, diff, permission/question interaction, and active Todo surfaces while preserving their underlying behavior and contracts.

# TODO maintenance rules

- [verified] Every phase implementation starts only after its upstream research/contract section is understood; the 2026-11-01 architecture/research review is recorded before 14E/14F implementation.
- [ ] Never mark a task complete from intention alone. Link completion to code/tests/report evidence.
- [ ] When a plan changes, update this file and `ARCHITECTURE.md` in the same planning change. External feature imports must cite the inspected upstream revision and record adopt/adapt/defer decisions; see `docs/research/TERMAGENT-HERMES-AGENT-RESEARCH-2026-11-01.md`.
- [ ] Keep historical reports immutable unless correcting a factual error; use current architecture/TODO documents for new decisions.
- [ ] A newly discovered architectural flaw may introduce a hardening phase before a rollout gate. Do not force flawed work through a numbered gate merely to preserve numbering purity.

# Phase gate rule

A phase is not marked complete until its implementation, focused regression tests, full suite, build, package dry-run, source-hygiene scan, extracted-artifact smoke test, and all phase-specific recovery/concurrency/replay checks pass. After a passing phase, stop and propose the next phase rather than silently starting it.


### XML / loop-safety follow-up

- [x] Prevent task execution metadata (`taskId`) from activating semantic exploration no-progress detection.
- [x] Regression-test three distinct `bash` verification calls followed by a fourth model response.


## 2026-11-12 — Phase 14H epoch calibration and runtime-store architecture review

Reviewed the user-supplied `~/.openclaude` and `~/.termagent` runtime trees and inspected OpenClaude `sessionStorage.ts`, `envUtils.ts`, `memdir/paths.ts`, and `autoCompact.ts`, plus OpenCode `session/compaction.ts` and `session/usage.ts`. This is a runtime-data comparison, not a source-repository comparison. TermAgent already has domain-owned session, snapshot, task, tool-output, repo-map, plugin and provider-trace stores; the inconsistency is mainly flat session/task/trace layouts and the lack of one central project/session path index. The 41k+ entries beneath TermAgent snapshots are Git object-store internals and remain opaque. Recorded future layout work under Phase 17A; no state migration is started in Phase 14H. See `docs/research/OPENCLAUDE-TERMAGENT-RUNTIME-STORE-REVIEW-2026-11-12.md` and the new runtime-state section in `ARCHITECTURE.md`.

Audited compaction calibration lifecycle: pre-compaction rolling ratios had survived a changed context projection. Implemented a bounded 75%-toward-prior one-request warm start after micro-prune/full compaction, while clearing old baseline/samples. The replay can compare carry/reset/decay25/50/75 without look-ahead. Across two supplied Mercury-3 datasets (110 and 70 captures), decay75 achieved mean/P95 absolute errors of 3.1%/11.4% and 4.7%/14.0%; it outperformed carry and full reset on mean/P95 in both. Budget-crossing misses remained (one and two respectively), so this does not resolve trigger timing. New report: `docs/research/PHASE14H-CALIBRATION-EPOCHS-2026-11-12.md`. `npm run build` PASS; focused Phase14H provider-trace/context-continuity tests 30/30 PASS; complete parallel repository suite 744/744 PASS; `node scripts/verify-dist.mjs` PASS; `npm pack --dry-run` PASS (325 files; 501.7 kB). The serialized `npm test` runner timed out at the 180-second execution limit without a final TAP summary and remains unresolved. Physical Termux/headroom validation, cross-provider data and provider-rejected overflow evidence remain open. Phase 14H remains IN PROGRESS and is not accepted. Phase 14I was authorized and started on 2026-11-12 without waiting for exhaustive H validation; unresolved H behavior remains a monitored risk.
