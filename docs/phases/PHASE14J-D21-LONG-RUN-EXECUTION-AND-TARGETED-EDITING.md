# Phase 14J-D21 — Long-run execution and targeted editing

Status: **host implementation complete; repository and release verification recorded in PROGRESS.md**

## Problem statement

Long-running work in a large repository exposed policy limits that had been introduced while investigating an earlier small-context failure. After context budgeting and compaction were improved, the old execution limits continued to force early finalization. Build-mode guidance also repeated broad exploration instructions after useful context was already available, and `edit_file` required complete-file read evidence even for a narrow exact replacement.

## Upstream behavior studied

- OpenClaude's current agent-routing documentation defines `maxSteps` as an optional positive-integer limit for custom agents. When omitted or set to an invalid value such as zero, the documented default is unlimited. TermAgent adopts the explicit-limit model while retaining its existing `maxToolRounds` and specialist configuration surfaces.
- OpenCode's tool documentation distinguishes a focused `edit` operation (exact old text, exactly one match unless replace-all is selected) from `write`, which replaces the complete file. TermAgent adopts this separation while retaining its own mutation lock, file-format preservation and optimistic concurrency check.

References inspected: `https://github.com/Twigpine/openclaude/blob/main/docs/agent-routing.md` and `https://github.com/anomalyco/opencode/blob/dev/services/site/src/docs/content/tools.mdx`.

## Implementation

### 1. No implicit total round/step budget

- `maxToolRounds` now defaults to `0`, meaning unlimited. A positive `TERMAGENT_MAX_TOOL_ROUNDS` or positive config value still opts into a hard cap.
- Built-in Build, Plan and Explore profiles have no implicit round count.
- Built-in specialist roles and task workers inherit unlimited execution unless a positive role/configured limit is supplied.
- Autonomous workflow has no default 40-step cap. `TERMAGENT_AUTONOMOUS_MAX_STEPS` remains an opt-in positive-integer limit.
- When an explicit cap is configured, TermAgent preserves the existing final text-only request at the limit. The normal default does not remove tools after an arbitrary number of calls.

### 2. Less aggressive loop protection

- Identical canonical tool calls are stopped after 32 consecutive repeats by default, rather than the previous lower threshold. Autonomous workflow duplicate-call protection uses the same default.
- Semantic exploration no-progress protection allows 32 consecutive no-progress rounds. Its default intervention thresholds are nudge at 8 and constrain at 16. These thresholds remain configurable.
- Read-only and write-only round-count stops are disabled by default; consecutive reads or writes alone do not prove a loop.
- Autonomous workflow no-progress blocking is disabled by default. Verification-failure protection remains bounded because repeatedly failing verification is a different condition from legitimate long implementation work.
- Operational shell and write rounds do not inherit an exploration-only stagnation streak. Meaningful repository or task progress clears the semantic streak.

### 3. Build-mode guidance is task-aware

- Build prompts no longer re-inject broad exploration guidance simply because one read activated exploration tracking.
- Broad repository mapping remains available for Explore mode and autonomous planning, where it is useful.
- A strategy intervention during Build mode tells the agent to continue from existing conversation, shell results and retrieved evidence, and to inspect only a specific uncertainty blocking the next implementation or verification step. It does not tell the agent to map the repository or restart discovery.
- The system prompt explicitly directs the agent to continue from relevant existing context rather than rescan unrelated directories.

### 4. Targeted edit does not require a full prior read

`edit_file` now performs the safety work itself against the live file under the existing per-path mutation lock:

1. Resolve and validate the target path with the existing workspace boundary.
2. Read the current bytes while holding the lock.
3. Require `oldText` to match exactly once by default; `all: true` explicitly requests every occurrence.
4. Reject missing or ambiguous anchors with recovery guidance.
5. Preserve BOM and line-ending behavior.
6. Commit only if the file still matches the bytes inspected, using the existing `writeIfUnchanged` path.

This removes the model-side requirement to read all lines before a small edit. Relevant context may come from a bounded `read_file` range, `grep`, or shell output. The mutation itself still verifies the actual current file; the model cannot bypass exact-match or stale-write protection.

`write_file` is deliberately unchanged for existing files: because it replaces the whole file, it still requires a complete fresh read before the destructive replacement.

## Configuration

| Setting | Default after D21 |
| --- | ---: |
| `maxToolRounds` / `TERMAGENT_MAX_TOOL_ROUNDS` | `0` (unlimited) |
| `TERMAGENT_AUTONOMOUS_MAX_STEPS` | unset / `0` (unlimited) |
| `TERMAGENT_REPEAT_TOOL_THRESHOLD` | `32` |
| `TERMAGENT_SEMANTIC_LOOP_THRESHOLD` | `32` |
| `TERMAGENT_SEMANTIC_NUDGE_THRESHOLD` | `8` |
| `TERMAGENT_SEMANTIC_CONSTRAIN_THRESHOLD` | `16` |
| `TERMAGENT_READ_LOOP_ROUNDS` | disabled |
| `TERMAGENT_WRITE_LOOP_ROUNDS` | disabled |
| `TERMAGENT_WORKFLOW_NO_PROGRESS_ROUNDS` | disabled |
| `TERMAGENT_WORKFLOW_REPEAT_TOOL_CALLS` | `32` |
| `TERMAGENT_VERIFY_MAX_ITERATIONS` | `3` |

Use positive values to opt into bounded execution or stricter guard thresholds. Full configuration descriptions are in `docs/CONFIGURATION.md`.

## Regression coverage

The D21 tests cover:

- more than 50 interactive tool rounds without a default stop;
- more than 40 autonomous work steps without a default stop;
- explicit tool/step caps still forcing text-only finalization;
- specialist workers without hidden role ceilings;
- extended exact-call and semantic no-progress thresholds;
- disabled-by-default read-only/write-only round stops and workflow no-progress ceiling;
- Build-mode exploration interventions that direct the agent toward the next implementation step rather than broad discovery;
- `edit_file` on a 12,000-line file without a prior whole-file read;
- missing/ambiguous/stale edit anchors, BOM/CRLF preservation and concurrent-write protection;
- `write_file` retaining the complete-read requirement.

## Verification

The combined focused suite `tests/agent.test.mjs`, `tests/agent/*.test.mjs`, `tests/phase3-execution.test.mjs`, and `tests/phase13c-write-edit.test.mjs` passes **125/125** after the D21 guard defaults and Build-mode guidance changes. The full root test inventory passes **1,101/1,101** across **128 test files** in eight bounded batches, with zero failures, skips or cancellations. Release verification passes: TypeScript build, `scripts/verify-dist.mjs`, all Web View JavaScript syntax checks, CLI `1.18.0`, and npm package dry-run (**371 files**). The source archive contains **1,182 files** (approximately **3.9 MiB**) and excludes generated top-level `release/`, `node_modules/`, `.git/`, `.termagent/` and root `RESUME.md`, while retaining `src/release/targets.mjs`. A fresh extraction rebuilds, passes distribution verification and the focused suite (**125/125**), passes Web View syntax and CLI checks, and reproduces all **354/354** compiled `dist/` files byte-for-byte. The archive checksum is supplied in the adjacent `.zip.sha256` file. Detailed batch counts and release metadata are recorded in `PROGRESS.md`.

## Deliberate boundaries

- No change was made to the ESC key, Ctrl+E, Ctrl+O, TUI modal dismissal or active-turn cancellation. Those belong to the user's separate issue 2.
- This phase removes TermAgent's arbitrary default turn/step ceilings; it cannot override external provider request limits, process termination, network failures or user-configured limits.
