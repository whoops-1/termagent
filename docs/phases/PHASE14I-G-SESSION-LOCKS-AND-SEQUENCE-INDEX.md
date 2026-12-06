# Phase 14I-G — Session lock integrity and JSONL sequence checkpoint (partial)

Date: 2026-11-13  
TermAgent version: 1.18.0  
Status: Phase 14I remains IN PROGRESS; Phase 14H remains IN PROGRESS as a monitored risk.

## Scope

Harden `SessionStore` state mutation ownership, remove the fixed short lock retry window, reduce repeated JSONL history scans during appends, and expose redacted lock/sequence diagnostics. This increment deliberately reuses the current `SessionStore`, append-only session JSONL, event bus, `SESSION_LOCKS`, and `AsyncLocalStorage` mutation context. It does not introduce another state store or locking service.

## Upstream research and adaptation

Inspected the OpenClaude implementation in:

- [`settingsFileTransaction.ts`](https://github.com/Twigpine/openclaude/blob/b932e2b933e4a7ecddc4ef0ef950aa72f1c33302/src/utils/settings/settingsFileTransaction.ts) — versioned host/PID/token/process-start identity, safe publication of a fully initialized pending lock directory, owner comparison before release, dead-owner recovery by rename, and tombstones that prevent a delayed contender from stealing a successor's lock.
- [`transcriptFileLock.ts`](https://github.com/Twigpine/openclaude/blob/b932e2b933e4a7ecddc4ef0ef950aa72f1c33302/src/utils/transcriptFileLock.ts) — bounded asynchronous lock acquisition, stale-lock handling, same-process held-lock tracking, and aborting work when a lock is compromised.

Adapted the ownership and publication invariants to TermAgent's asynchronous Node.js/Termux state lease. The upstream synchronous settings transaction was not transplanted wholesale. Searches of the current OpenCode repository did not locate a directly reusable session-state lock implementation; this increment does not attribute the lock protocol to OpenCode.

## Implementation

### Shared process-lock protocol — continuation

The initial G increment had duplicated the versioned owner-directory protocol inside `SessionStore` while leaving turn, task-record, scheduler/session, and task-event-log locks on short PID-only lock files. This continuation extracts the proven owner protocol into `src/util/process-lock.ts` and migrates those remaining callers. The shared helper supports version-2 host/PID/token/process-start identity, complete pending-directory publication, conservative foreign-host and unknown-identity handling, dead-owner recovery tombstones, aged-malformed-lock quarantine with inode checks, legacy file-lock compatibility, bounded exponential backoff with jitter, and compare-before-retire release.

`SessionStore` state leases now use the shared helper while retaining their existing redacted wait/hold/reclaim/sequence diagnostics. The legacy turn lease, `TaskManager` per-task and named scheduler/session locks, and `TaskEventLog` locks also use the same helper. This removes the former 20/40/60-attempt short retry loops and the PID-only `process.kill(pid, 0)` stale-owner decisions from those paths. `TERMAGENT_PROCESS_LOCK_WAIT_MS` configures shared helper waits (default 30 seconds, clamped to 100–120,000 ms); state leases continue to use `TERMAGENT_SESSION_LOCK_WAIT_MS`. Session turn admission intentionally uses a 100 ms fail-fast contention window so a second client cannot silently queue and start a second turn after the first has finished. Old file-style PID/token lock records are readable during rolling upgrades and are never reclaimed while their owner PID is live.

### Versioned owner record and atomic publication

`.<session>.state.lock` is now a mode-0700 directory containing `owner.json`. Version 2 records host, PID, random token, start timestamp, and Linux process identity derived from boot ID plus process start ticks. The owner record is first written under a unique pending directory and that directory is atomically renamed into the published lock path. Existing legacy file-format locks remain readable during rolling upgrades; a live legacy PID is conservatively not reclaimed.

On Linux/Android, a lock is considered stale on PID reuse only when the recorded process-start identity differs from the current process at that PID. A missing `/proc` identity is not evidence of death. Foreign-host locks are never reclaimed from local PID evidence. Confirmed-dead owners are renamed to token-specific recovery tombstones. Malformed locks receive a grace period and are quarantined only after an inode/device identity check. Release verifies the owner token, atomically renames the current lock to an owner-specific retired path, verifies the moved record, and removes only that retired directory.

The state lock now uses exponential backoff with jitter. Default wait is 30 seconds; `TERMAGENT_SESSION_LOCK_WAIT_MS` can configure it and is clamped between 100 ms and 120 seconds. A timeout never authorizes stealing a live lock. This replaces the former roughly 600 ms fixed retry ceiling for the SessionStore state lease only.

### JSONL tail repair and durable sequence checkpoint

The append path now reads the trailing event line in bounded reverse chunks rather than loading/parsing the complete session history to inspect its tail. A valid final record without a newline gets a newline; an invalid unterminated final record is truncated; a newline-terminated malformed record is rejected.

The sidecar `.<session>.sequence.json` records checkpoint version, sequence, byte boundary, terminal-line offset/length, and SHA-256. The JSONL remains authoritative. Each `SessionStore` instance scans the complete history once to validate sequence continuity and interior corruption. Later appends validate the checkpoint's terminal record and replay only the contiguous suffix; suffixes above 16 MiB fall back to a complete scan. The checkpoint refreshes every 32 events or 1 MiB, not every append. A crash after JSONL append but before checkpoint publication is recovered from the suffix. Invalid checkpoints rebuild from JSONL. Startup scans reject interior sequence gaps instead of assigning a new sequence beyond a corrupt maximum.

### Snapshot isolation for session artifacts

The checkpoint-restore regression exposed that a custom `SessionStore` root can overlap the workspace path. In that layout, a workspace snapshot could otherwise treat the active state-lock directory, turn lock, sequence checkpoint, and session JSONL as disposable workspace files. `SessionStore.snapshotStore()` now passes those session-specific artifacts to the existing `SnapshotStore` as exclusions. Workspace restore therefore cannot delete the lock while its owner is active or roll back the append-only event log/checkpoint. This preserves the existing SnapshotStore and its restore semantics without moving the lock protocol to a new root. The v0.9 checkpoint regression now asserts that the later message remains in the durable log, the restore action is appended as a separate event, and sequences remain contiguous.

### Diagnostics

`SessionStore.stateLockDiagnostics()` returns per-instance in-memory aggregates for acquisition/contention/reclaim/timeout/retry counts, wait/hold duration, operation kind, observed owner PID and hashed process identity, hashed session reference, JSONL bytes and sequence, and checkpoint write/rebuild counters. It does not reveal prompts, credentials, raw session IDs, or message contents.

## Tests added

`tests/phase14i-session-lock-integrity.test.mjs` covers:

1. Atomic owner directory publication and redacted diagnostics.
2. Linux PID reuse using process-start identity.
3. Live owner protection and bounded contention timeout.
4. Legacy state-lock compatibility.
5. Aged malformed-lock quarantine preserving inode identity.
6. Eight independent writers appending to one JSONL with contiguous sequences.
7. Checkpoint cadence and avoidance of repeated full-history scans after startup validation.
8. New SessionStore restart validation followed by suffix replay.
9. Invalid checkpoint rebuild without sequence gaps or duplicates.
10. Partial-tail repair before checkpoint recovery.
11. Compare-before-retire release when an owner token changes.
12. Foreign-host lock protection.
13. Actual owner-process SIGKILL followed by stale-lock recovery.
14. Rejection of interior sequence gaps during startup scan.
15. Workspace checkpoint restore preserves colocated session JSONL/lock/checkpoint artifacts.

`tests/phase14i-process-lock-migration.test.mjs` additionally covers shared v2 lock publication/release, legacy live/dead owners, modified-owner release refusal, independent-process TaskEventLog writes, TaskManager record/scheduler locks, SessionStore turn leases, and recovery after the owner process exits without cleanup.

## Verification

- `npm run build` — PASS.
- Shared process-lock migration + state-lock + Phase 3 + task lifecycle regression batch — **63/63 PASS**.
- `node --test tests/phase14i-session-lock-integrity.test.mjs tests/phase14a-event-interaction.test.mjs tests/phase3-execution.test.mjs` — **58/58 PASS** before the workspace snapshot exclusion addition; rerun with v0.9 checkpoint regression — **60/60 PASS** across the same files plus `tests/v09.test.mjs`.
- Full repository suite after shared lock migration: `node --test --test-concurrency=4 tests/*.test.mjs` — **791/791 PASS**. The first run exposed a fail-fast turn-admission compatibility issue and a transient fixture-cleanup race; both were corrected before this clean run.
- Original state-lock stress stability: 14/14 passed in five consecutive executions (**70/70**). Shared-lock migration suite: 7/7 PASS; cross-process TaskEventLog sequence test and owner-crash recovery are included.
- `node scripts/verify-dist.mjs` — PASS; `node dist/index.js --version` — `1.18.0`; `npm pack --dry-run` — PASS (327 files, 515.2 kB package; 2.2 MB unpacked).
- ZIP integrity and checksum are verified for the delivered source archive.
- No provider-backed tests or external AI/API calls are required for this work.

## Remaining limitations

- State, turn, task-record, scheduler/session, and task-event-log locks now share the common ownership/recovery protocol. Per-lock diagnostics beyond SessionStore state leases are not yet aggregated.
- Linux/Android process-start identity is covered by host-side tests; physical Termux process lifecycle and filesystem semantics still need verification. Other platforms conservatively fall back to PID liveness.
- Diagnostics are in-memory per SessionStore instance and are not yet surfaced through `/doctor` or Web View.
- Each new SessionStore process still performs one full authoritative sequence scan. Suffix replay is capped at 16 MiB, after which a full scan is used. `load()` and history projections still read the requested event history.
- No performance improvement percentage is claimed; representative Termux/large-log benchmarks remain to be performed.

Phase 14I-G is a partial implementation. Phase 14I remains IN PROGRESS, and Phase 14H remains IN PROGRESS as a monitored risk.
