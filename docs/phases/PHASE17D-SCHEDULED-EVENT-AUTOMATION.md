# Phase 17D — Scheduled and Event-Triggered Automation

## Architecture

Phase 17D adds a single authoritative, daemon-owned automation manager under `<stateRoot>/automations` (registered as a `DURABLE` domain in `src/runtime/state-root.ts`):

- `src/automation/types.ts`: Canonical schedule (`at`, `every`, `cron`), session policy, script isolation policy, execution ledger, webhook trigger, and separated execution/delivery adapter contracts.
- `src/automation/cron.ts`: Zero-dependency IANA timezone-aware 5-field cron parser and `computeNextRunAt()` using `Intl.DateTimeFormat`, enforcing a 60-second minimum recurring interval and skipping missed downtime slots without burst catch-up.
- `src/automation/manager.ts`:
  - **User-owned schedule lifecycle**: `createSchedule()`, `editSchedule()`, `pauseSchedule()`, `resumeSchedule()`, `removeSchedule()`, `triggerManual()` (preserves next scheduled slot), and `admitDueSchedules()`.
  - **Fresh bounded sessions & durable ledger**: Each admitted run receives a fresh session ID (`sched_*` / `whk_*`), bounded `maxToolRounds`/`timeoutMs`, selected `model`/`provider`/`allowedSkills` policy, and durable tracking in `ledger.json`. Consecutive failures automatically pause runaway schedules.
  - **Separated interfaces**: Trigger admission (`admitDueSchedules`, `handleWebhookEvent`), execution (`AgentExecutionAdapter` / `ScriptExecutionAdapter`), and outbound delivery (`AutomationDeliverySink`, with `createOutboxDeliverySink()` bridging to Phase 17B's `NotificationOutbox`) are strictly decoupled so delivery failures never fail or rerun executed work.
  - **Restricted script-only mode**: `assertValidScriptIsolation()` fails closed unless `isolation.verified === true` with an absolute `workspaceRoot` and bounded `timeoutMs` / `maxOutputBytes`.
  - **Authenticated external webhooks**: `registerWebhook()` stores only the SHA-256 secret hash; `handleWebhookEvent()` verifies constant-time HMAC-SHA256 signatures (e.g. GitHub `X-Hub-Signature-256`), enforces event allowlists, deduplicates delivery IDs in the same ledger, and frames payloads via `formatUntrustedWebhookPrompt()`.
  - **Recursive scheduling prevention**: `assertCanMutateSchedules()` throws `RecursiveSchedulingError` if a scheduled-agent session (`isScheduledSession: true` or `scheduledDepth > 0`) attempts to create, edit, pause, resume, trigger, or register automations.

## Verification

- Covered by `tests/automation/phase17d-automation-scheduler.test.mjs`.
- Built and verified with `npm run build`, `node scripts/verify-dist.mjs`, and focused cross-phase regression tests.
