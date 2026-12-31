# Phase 17E Research: OpenCode Supervisor vs. TermAgent Daemon Health & Watchdog

- **Date**: 2026-12-30
- **OpenCode reference commit**: `c7a2d9181997052aef8c5dfd0aedd42fed728f37`
- **Inspected OpenCode files**:
  - `packages/core/src/plugin/supervisor.ts`

## Key Findings

1. **Graceful degradation without crashing the host (`PluginSupervisor`)**: OpenCode retains running generations and records structured subsystem failures rather than letting a single auxiliary subsystem failure tear down the entire runtime process.
2. **No unified daemon watchdog/outbox/scheduler health snapshot in OpenCode**: TermAgent's single-daemon architecture (`DaemonOwnerLease` + `NotificationOutbox` + `TelegramCompanion` + `AutomationManager`) needs a unified non-secret operational health aggregator and supervisor exit-code contract.

## Adopt / Adapt / Defer Decisions

- **Adopt**: Non-fatal subsystem degradation semantics — external network, provider, or Telegram disconnects surface as structured `degradedReasons` without killing the daemon process.
- **Adapt**: Built `collectDaemonHealth()`, `DaemonWatchdog` (differentiating stale internal heartbeats from external transport outages and emitting deduplicated `daemon.degraded` / `daemon.recovered` owner notifications), `performGracefulShutdown()` (bounded timeout with `SUPERVISOR_EXIT_CODES`), and `recoverDaemonAfterRestart()` (reconciling stale outbox claims and interrupted automation runs).
- **Defer**: Cloud multi-tenant orchestration and remote sandbox supervision (Phase 18, not active).
