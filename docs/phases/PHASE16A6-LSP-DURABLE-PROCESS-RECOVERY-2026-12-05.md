# Phase 16A.6 — durable LSP process recovery

Status: host implementation complete; physical Termux/Android acceptance remains open.

## Objective

Prevent detached language-server processes from being silently orphaned when TermAgent exits unexpectedly, without attempting to persist or revive live `ChildProcess` objects, pipes, JSON-RPC connections or server capabilities.

## Implementation

### `src/lsp/lifecycle.ts`

Added a workspace-scoped process recovery journal:

- state location: `$HOME/.termagent/lsp-state/<sha256(canonical-workspace)>/`;
- one `runtime-<uuid>.json` per active TermAgent runtime;
- atomic temporary-file write, file sync, rename and parent-directory sync where supported;
- private directory/file permissions (0700/0600 on POSIX);
- existing `acquireProcessLock`/`releaseProcessLock` serializes recovery scanning and new journal creation;
- owner identity consists of hostname, PID and Linux boot-ID/process-start ticks;
- child identity consists of server ID, PID, Linux boot-ID/process-start ticks, process-group ID, canonical cwd and start time.

The journal intentionally excludes executable command, args, environment, initialization data, credentials, LSP capabilities, messages, stdio handles, JSON-RPC transport and `ChildProcess` objects.

### Existing manager/server integration

`src/lsp/server.ts` calls the recovery hook after successful OS spawn and before sending LSP `initialize`. If the journal cannot be persisted, normal startup error handling terminates the new process. On graceful stop, startup failure or unexpected exit, the manager removes the corresponding process record after process cleanup. A failed journal update is surfaced without leaving the server state stuck in `stopping`.

`src/lsp/manager.ts` forwards the recovery callbacks through the existing manager/server ownership boundary. `src/lsp/runtime.ts` creates the recovery owner before loading current trusted definitions, connects its hooks to the existing document coordinator, and closes the journal after manager shutdown. `src/lsp/index.ts` exports the recovery API for existing module consumers.

### Recovery behavior

A new workspace runtime takes the existing recovery lock, scans journals for the exact canonical workspace, and first confirms that the previous TermAgent owner is dead. On Linux it verifies the child PID's process-start ID and verifies that its process-group ID and session are still equal to the recorded child PID and that `/proc/<pid>/cwd` resolves to the recorded workspace-contained directory. Only a fully matching orphan is passed to `terminateProcessGroup`.

Active runtime owners and identity mismatches are never signalled. A reused PID with a different process-start ID is discarded as stale metadata. Inaccessible or ambiguous identities are not killed. A fresh runtime rebuilds server instances from current trusted configuration and remains lazy; it does not restore or reuse a previous process handle. A matching file operation starts a new child generation.

## Upstream adaptation

OpenClaude's pinned LSP manager/server instance and OpenCode's workspace-scoped LSP service were inspected. Their relevant patterns are centralized manager ownership, extension routing, lazy start, bounded in-runtime crash recovery and deterministic shutdown. Neither inspected implementation persists live process objects or a durable orphan process registry. TermAgent reuses those lifecycle patterns and adds a metadata-only journal using its existing process-lock and process-group cleanup utilities. Research details: `docs/research/PHASE16A6-OPENCODE-OPENCLAUDE-LSP-PROCESS-RECOVERY-2026-12-05.md`.

## Focused verification

`npm run build` passes. The combined focused Phase 16A plus Agent integration, diagnostic, LSP retrieval and Phase 2 repository retrieval compatibility set passes **106/106**, zero failures, skips or cancellations.

The four Phase 16A.6 tests cover five behaviors: abrupt TermAgent `SIGKILL` and exact orphan process-group recovery; lazy reconstruction followed by a fresh child launch from current trusted config; graceful cleanup and journal removal; protection of a process owned by a second still-active runtime; and non-signalling when a reused PID has a mismatched process-start identity.

The combined invocation reports 106 assertions/tests across the Phase 16A and retrieval suites; the new recovery file itself contains four dedicated tests. Full repository tests were not run during this intermediate Phase 16A increment, following the requested focused-test cadence.

## Remaining acceptance

- Physical Termux/Android testing is still required: process/session behavior, orphan cleanup after force-stop, storage permissions, repeated runtime launch/shutdown, memory and a real configured language server.
- Non-Linux automatic orphan recovery is deliberately unavailable until a reliable process identity can be established without guessing.
- A narrow spawn-to-journal persistence interval and the non-atomic `/proc`-check-to-signal interval remain documented platform/API constraints.


## Release package verification

The final source archive is `TermAgent-1.18.0-Phase16A6-LSP-Durable-Recovery-2026-12-05.zip`. It contains **1,212 ZIP entries**, including **386 distribution files** and the required `src/release/targets.mjs`; the generated top-level `release/` directory is excluded. ZIP integrity passes, and the SHA-256 checksum is verified from the separate `.zip.sha256` sidecar.

A fresh extraction rebuilt successfully, passed `scripts/verify-dist.mjs`, and repeated the focused **106/106** test batch. The rebuilt distribution matched the source distribution byte-for-byte (**386/386 files**). `npm pack --dry-run --json` in the clean extraction reports **403 package files / 806,165 packed bytes / 3,564,187 unpacked bytes**. The package declares no new runtime dependency.
