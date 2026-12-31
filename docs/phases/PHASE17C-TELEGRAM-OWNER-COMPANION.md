# Phase 17C — Telegram Owner Companion (Single-User / Private)

## Architecture

Phase 17C adds a zero-dependency TypeScript Telegram Bot API companion owned by the runtime daemon (`src/notifications/telegram.ts`), wired directly into Phase 17B's `NotificationOutbox` as a `NotificationDeliveryAdapter`:

- **Registered State Domain (`src/runtime/state-root.ts`)**: `<stateRoot>/telegram` (`DURABLE`, owner: `TelegramCompanion`, mode `0o700`), persisting `state.json` (`0o600`, process-locked) with `owner`, hashed `pendingChallenge`, `failedAttempts`, `lastUpdateId`, and bounded `processedUpdateIds`.
- **Daemon-Only Token Isolation (`src/util/child-env.ts`)**: `sanitizeDaemonChildEnv()` scrubs `TERMAGENT_TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_TOKEN`, `TERMAGENT_TELEGRAM_WEBHOOK_SECRET`, and `TELEGRAM_WEBHOOK_SECRET` from shell (`src/tasks/shell-command.ts`), task worker (`src/tasks/manager.ts`), plugin hook (`src/plugins/hooks.ts`), and builtin tool (`src/tools/builtin.ts`) subprocesses. `TelegramCompanion` never persists the bot token to disk, masks chat IDs in `getStatus()`, and redacts tokens in all error strings via `redactTelegramError()`.
- **Owner Pairing & Scope**:
  - `createPairingChallenge()` generates a 128-bit one-time expiring code (5-minute default TTL) and persists only its SHA-256 hash.
  - `handleInboundUpdate()` requires the owner to start the bot (`/start <code>` or `/pair <code>`), enforces `chat.type === 'private'` and non-bot senders, applies sliding-window rate limiting on failed attempts, binds a single private chat, and supports explicit `revokeOwner()`.
  - Control/approval commands (`/approve`, `/deny`, `/run`, `/cancel`, etc.) are explicitly deferred until canonical `PermissionGate` multi-client parity is enabled.
- **Single Ingress Mode & Update Cursor**: Enforces one ingress mode (`polling`, `webhook`, or `none`). Persists `lastUpdateId` and `processedUpdateIds` to prevent duplicate update handling across restarts.
- **Delivery Discipline**: Formats opted-in outbox intents (`run.completed`, `run.failed`, `permission.required`, `task.completed`, `task.failed`, `milestone`, `schedule.report`, `daemon.degraded`, `daemon.recovered`, `owner.message`) with HTML escaping, 4096-character limit enforcement, per-chat pacing (`1100ms` default), HTTP 429 `retry_after` propagation back to `NotificationOutbox`, and ambiguous transport error classification (`unknown`). No token-per-message streaming.

## Verification

- Offline unit & integration tests: `tests/notifications/phase17c-telegram-companion.test.mjs`.
- Live end-to-end integration test executed in-memory against Cloudflare Workers AI (`@cf/qwen/qwen3.8-27b`) + `NotificationOutbox` + `TelegramCompanion` (`getMe` + `sendMessage` to paired private owner chat) without persisting any credentials.
