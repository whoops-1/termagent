# Phase 16A.6 — OpenCode/OpenClaude LSP process-recovery research

Date: 2026-12-05

## Research scope

This increment addresses only LSP process ownership after an unexpected TermAgent process exit. The research question was whether the upstream implementations persist live language-server processes or instead own them as runtime-scoped child processes, and which patterns can be adapted safely to TermAgent's existing `src/lsp/` manager.

## OpenClaude

Pinned source revision: `7f971ac024fc22a2b640df7710d7bd548f16d03e`.

Inspected:

- [`LSPServerManager.ts`](https://github.com/Twigpine/openclaude/blob/7f971ac024fc22a2b640df7710d7bd548f16d03e/src/services/lsp/LSPServerManager.ts)
- [`LSPServerInstance.ts`](https://github.com/Twigpine/openclaude/blob/7f971ac024fc22a2b640df7710d7bd548f16d03e/src/services/lsp/LSPServerInstance.ts)
- [`LSPClient.ts`](https://github.com/Twigpine/openclaude/blob/7f971ac024fc22a2b640df7710d7bd548f16d03e/src/services/lsp/LSPClient.ts)
- [`config.ts`](https://github.com/Twigpine/openclaude/blob/7f971ac024fc22a2b640df7710d7bd548f16d03e/src/services/lsp/config.ts)

The manager centralizes server definitions, extension routing, lazy startup, document synchronization and shutdown. The server instance owns one client and its in-memory lifecycle state. Startup failures and unexpected transport exits move the instance into a recoverable failed state; the restart budget is bounded by `maxRestarts` and the manager's lifecycle methods retain one owner for each server. Shutdown stops every registered server and clears manager-owned state. The inspected code does not serialize `ChildProcess`, streams or JSON-RPC connections into a durable registry.

## OpenCode

Inspected the current LSP service source:

- [`packages/opencode/src/lsp/lsp.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/lsp/lsp.ts)

The service keeps workspace/runtime process state in maps for known servers, active clients, failed servers and in-flight starts. It routes files by extension, deduplicates starts and has lifecycle cleanup. This is a runtime-scoped service, not a serialized live-process handle store.

Also inspected the [OpenCode V2 LSP migration issue #38528](https://github.com/anomalyco/opencode/issues/38528). Its stated migration scope includes LSP configuration resolution, process ownership, mutation/diagnostic wiring and cleanup during shutdown/reload. It does not establish that V2 has a durable orphan-process journal. The implementation therefore does not claim to copy a durable process persistence mechanism from OpenCode.

## Adaptation decision

TermAgent already has the relevant owners and utilities:

- `src/lsp/manager.ts` owns registered `LspServerInstance`s and extension routing.
- `src/lsp/server.ts` owns each child process, JSON-RPC transport, crash handling and process-group cleanup.
- `src/lsp/runtime.ts` owns the workspace coordinator and runtime teardown.
- `src/util/process-lock.ts` provides an existing cross-process owner lock with PID/start identity.
- `src/util/child-process.ts` provides the existing bounded POSIX process-group terminator.

Phase 16A.6 extends these boundaries. It does not add another server manager, process-spawning abstraction, lock format or process terminator.

### Durable journal contents

A private per-workspace directory is keyed by SHA-256 of the canonical workspace root. Each TermAgent runtime writes one atomic `runtime-<uuid>.json` file. A journal contains only:

- owner host, PID and Linux process-start identity;
- runtime UUID and canonical workspace root;
- server ID, child PID, process-group ID (when available), child boot-ID/start-tick identity, canonical working directory and start time.

No commands, argv, environment variables, initialization options, credentials, server capabilities, diagnostics, `ChildProcess` values, file descriptors, stdio streams or JSON-RPC state are persisted. Current definitions are always reloaded from the existing trusted LSP configuration path.

### Recovery rules

A new runtime acquires the existing workspace `recovery.lock`, scans only that workspace's runtime journals, and considers a record only after the old TermAgent owner is proven dead. On Linux it reads `/proc` for the child PID and compares the boot ID/start ticks, process group, session and real cwd against the journal. It requires the child to remain in its own detached process group/session and its cwd to remain inside the canonical workspace. Only then does it call the existing `terminateProcessGroup` helper.

A live owner, different host, missing process metadata, PID/start-identity mismatch, group/session mismatch or cwd mismatch is never signalled. PID reuse removes the stale metadata entry without signalling the unrelated process. If identity cannot be established on a platform without the Linux `/proc` fields, recovery fails closed and leaves the process alone.

The new runtime never rehydrates a process handle. It creates manager instances from current trusted configuration, leaves them stopped, and starts a new process lazily when a matching document is prepared. Graceful shutdown removes its journal after successful process cleanup. Failed cleanup retains the record for a later runtime to retry. Distinct runtime UUID journals allow concurrent active runtimes; the owner identity prevents one runtime from reaping another runtime's children.

## Known limits

- Automatic orphan reaping currently uses Linux `/proc` process identity. This covers Linux and is the intended Termux path; macOS and Windows fail closed rather than guessing process identity.
- There is a narrow unavoidable interval between the OS `spawn` event and successful atomic journal persistence. The record is written before LSP initialization starts; journal failure causes the newly started child to be cleaned up.
- The `/proc` identity read and subsequent process-group signal are separate operations. Node's portable process API does not provide an atomic PID-identity-and-signal operation. The identity check is done immediately before the bounded group terminator, and any observed mismatch prevents signalling.
- The process-group model covers descendants that remain in the detached group. A worker that deliberately creates a new session is outside that group and is not followed by this journal.
- Host tests cannot establish Android/Termux process semantics, background restrictions, storage behavior or device-specific server stability. Physical Termux/Android acceptance remains open.

