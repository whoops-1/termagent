# Phase 17D Research: OpenCode Automation Lifecycle vs. TermAgent Scheduler & Webhooks

- **Date**: 2026-12-30
- **OpenCode reference commit**: `c7a2d9181997052aef8c5dfd0aedd42fed728f37`
- **Inspected OpenCode files**:
  - `packages/core/src/automation/lifecycle.ts`
  - `packages/core/src/automation/event.ts`

## Key Findings

1. **Trigger & lifecycle model (`lifecycle.ts`)**: OpenCode models `at`, `every`, and `cron` triggers separately from in-flight execution, keeps manual runs from consuming scheduled slots, skips missed downtime slots so restarts never burst catch-up runs, and tracks `runCount` + consecutive `failures`.
2. **Untrusted event prompt framing (`event.ts`)**: OpenCode escapes backticks (`` ` `` -> `\u0060`) and Unicode line separators (`\u0085`, `\u2028`, `\u2029`) when injecting external event payloads into prompts, explicitly marking them as untrusted data rather than user instructions.
3. **Zero-dependency gap**: OpenCode relies on `effect` (`Cron`, `Schema`) and SQLite Drizzle tables, whereas TermAgent is strictly zero-production-dependency and file-backed under `~/.termagent`.

## Adopt / Adapt / Defer Decisions

- **Adopt**: `at`/`every`/`cron` triggers, manual triggers that preserve the next scheduled slot, missed-slot skipping on downtime, consecutive-failure tracking, and untrusted JSON prompt escaping.
- **Adapt**: Built a zero-dependency IANA timezone-aware 5-field cron calculator using Node's `Intl.DateTimeFormat` (`src/automation/cron.ts`), persisted schedules/ledger/webhooks under `<stateRoot>/automations` (`0o600`, process-locked), added HMAC-SHA256 webhook verification (`X-Hub-Signature-256`) with delivery-ID dedupe into the same admission ledger, added `RecursiveSchedulingError` to block scheduled-agent sessions from creating or mutating schedules, and gated script-only mode behind verified workspace isolation and bounded resource limits.
- **Defer**: Daemon health/watchdog aggregation across scheduler backlog and outbox state (Phase 17E).
