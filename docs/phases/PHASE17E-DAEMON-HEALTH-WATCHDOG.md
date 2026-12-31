# Phase 17E — Daemon Health, Watchdog & Operational Recovery

## Architecture

Phase 17E completes Phase 17 by unifying operational health, watchdog evaluation, bounded graceful shutdown, and restart recovery in `src/runtime/health.ts` (plus `AutomationManager.recoverInterruptedRuns()` in `src/automation/manager.ts`):

- **Unified Operational Health (`collectDaemonHealth()`)**: Aggregates non-secret status across the runtime owner (`DaemonOwnerPublicInfo`), internal heartbeat staleness, provider connectivity probes, scheduler counts/recent failures, notification outbox backlog (including `unknown` ambiguous deliveries), Telegram companion pairing/connectivity, and structured `degradedReasons`.
- **Watchdog & Deduplicated Transitions (`DaemonWatchdog`)**:
  - Treats ordinary Telegram disconnects, provider/network outages, and outbox backlogs as `degraded` (`processFailure: false`) — never tearing down a healthy daemon process.
  - Flags `processFailure: true` with `SUPERVISOR_EXIT_CODES.WATCHDOG_STALE` (`124`) only when the internal daemon heartbeat remains stale across `maxStaleTicks` consecutive checks.
  - Emits one deduplicated `daemon.degraded` notification on `healthy -> degraded` and one deduplicated `daemon.recovered` notification on `degraded -> healthy` via `NotificationOutbox`.
- **Bounded Graceful Shutdown (`performGracefulShutdown()`)**: Stops scheduler admission, awaits in-flight task settlement up to a strict `timeoutMs` budget, flushes outbox state, releases the daemon owner lease, and returns supervisor-compatible exit codes (`0` clean, `143` graceful timeout, `1` fatal, `75` temp failure, `78` config error, `124` watchdog stale).
- **Operational Restart Recovery (`recoverDaemonAfterRestart()`)**: Reconciles stale outbox claims (`pending` for pre-dispatch crashes, `unknown` for post-dispatch crashes) and marks interrupted `'running'` automation ledger entries `'failed'` without blindly re-running side-effectful jobs.

## Verification

- Covered by `tests/runtime/phase17e-daemon-health-watchdog.test.mjs`, including the full chaos/recovery matrix (abrupt kill, restart, network outage, Telegram 429/5xx, failed delivery, ambiguous send timeout, and scheduler restart).
- Built and verified with `npm run build`, `node scripts/verify-dist.mjs`, and cross-phase regression tests.
