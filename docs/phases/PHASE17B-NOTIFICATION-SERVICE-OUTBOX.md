# Phase 17B — Runtime Notification Service & Durable Outbox

## Architecture

Phase 17B introduces a single authoritative, daemon-owned notification outbox under `<stateRoot>/notifications` (registered as a `DURABLE` domain in `src/runtime/state-root.ts`):

- `src/notifications/types.ts`: Canonical `NotificationCategory`, `NotificationImportance`, `NotificationStatus`, `NotificationIntent`, `NotificationPreferences`, `NotificationOutboxRecord`, `NotificationAuditRecord`, and `NotificationDeliveryAdapter` contracts.
- `src/notifications/redact.ts`: `redactNotificationText()` strips private keys, Bearer/Basic headers, API tokens (`sk-`, `cfut_`, `AIza`, `ghp_`, `AKIA`, `xox*`, Telegram bot tokens), URL query secrets, and `KEY=...` assignments at the outbox boundary before persistence or delivery.
- `src/notifications/outbox.ts`:
  - `intentFromRuntimeEvent()` converts canonical runtime events (`run.completed`, `run.failed`, `permission.required`, `task.completed`, `task.failed`, `milestone`, `schedule.report`, `daemon.degraded`, `daemon.recovered`, `owner.message`) into renderer- and transport-neutral intents.
  - `NotificationOutbox` persists `outbox.json`, `preferences.json`, and minimal `audit.jsonl` (metadata only, no raw payload text) under cross-process locking (`acquireProcessLock`) and atomic `0o600` writes.
  - Enforces exact `dedupeKey` idempotency, preference suppression (global, category, `minImportance`, muted project/session/task), coalescing windows, timezone-aware quiet hours (including overnight wrap and `allowUrgent` bypass), and sliding-window rate limits.
  - Supports crash/restart recovery via `recoverStaleClaims()`: pre-dispatch expired claims return to `pending`; post-dispatch expired claims transition to `unknown` so ambiguous external deliveries are never blindly re-sent.
  - `dispatchPending()` strictly isolates delivery errors from agent/runtime execution: adapter failures and ambiguous transport timeouts update outbox state without throwing into callers or rerunning agent work.
- `src/notifications/tool.ts`: Policy-gated `createNotifyOwnerTool()` exposing `notify_owner` with **no recipient/target argument** (rejects injected target keys at preflight), gated by `isOwnerPaired()` and `allowModelNotify()`. No generic arbitrary-target `send_message` tool is added to `createBuiltinTools()`.

## Verification

- Covered by `tests/notifications/phase17b-notifications-outbox.test.mjs`.
- Built and verified with `npm run build`, `node scripts/verify-dist.mjs`, and focused regression suites.
