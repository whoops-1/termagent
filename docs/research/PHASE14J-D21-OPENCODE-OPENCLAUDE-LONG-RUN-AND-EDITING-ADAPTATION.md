# Phase 14J-D21 — OpenCode/OpenClaude long-run and editing adaptation

## OpenClaude: optional step budgets

Source inspected: `https://github.com/Twigpine/openclaude/blob/main/docs/agent-routing.md` (Agent Routing and Step Limits).

The current documentation says custom-agent `maxSteps` is a positive-integer opt-in. When omitted, or invalid such as `0`, the default remains unlimited. When a custom positive cap is reached, the sub-agent stops making tool calls and returns a concise summary of completed work, findings, remaining tasks and whether another run is needed.

TermAgent adaptation:

- Keep the existing `Agent.maxRounds`, config `maxToolRounds`, custom-agent `steps`, and `TERMAGENT_AUTONOMOUS_MAX_STEPS` surfaces.
- Interpret `0`/unset as unlimited rather than applying a hidden built-in default.
- Retain the explicit text-only finalization behavior only when a positive cap is intentionally configured.
- Remove hidden per-role limits from built-in specialist workers.

No OpenClaude provider/session runtime or unrelated agent framework was copied.

## OpenCode: edit versus full write

Source inspected: `https://github.com/anomalyco/opencode/blob/dev/services/site/src/docs/content/tools.mdx` (Files: Read, Edit and Write).

The documentation separates bounded reads from exact targeted edits and whole-file replacement. `edit` supplies `oldString` and `newString`, requires the old text to match exactly once unless replace-all is requested, and is explicitly recommended for focused changes. `write` creates or completely replaces a file from full `content`.

TermAgent adaptation:

- `edit_file` no longer depends on a previous `FileReadStateCache` full-file authorization record.
- It still uses TermAgent's `safePath`, keyed mutation lock, exact match count, replace-all opt-in, BOM/line-ending handling and `writeIfUnchanged` optimistic concurrency check.
- `write_file` remains a whole-file replacement tool and keeps the existing full-read/freshness precondition.

This preserves TermAgent's stronger in-process stale-write protections while removing the unnecessary model-side requirement to transmit every line of a large file before a localized edit.

## Execution-policy adaptation

TermAgent keeps its semantic and identical-call loop detectors because they protect against actual repetitive calls; the adaptation changes their defaults and scope rather than removing all loop protection. Total step budgets are opt-in, read-only/write-only/no-progress count stops are off by default, and exact/semantic thresholds are longer. Build-mode nudges are phase-aware and ask for the next implementation step, not a repository-wide survey.

No new dependencies, parallel tool framework or new file-mutation subsystem were introduced.
