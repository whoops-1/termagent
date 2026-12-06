# Phase 16A.1 — OpenClaude LSP process-manager adaptation

**Date:** 2026-12-04  
**Upstream examined:** `Twigpine/openclaude` commit `7f971ac024fc22a2b640df7710d7bd548f16d03e`  
**Scope:** LSP server process/transport lifecycle only. Diagnostics after edits, document synchronization, definitions/references, and repository retrieval integration remain later Phase 16A increments.

## Upstream implementation reviewed

The OpenClaude LSP implementation was inspected at the pinned revision, including:

- `src/services/lsp/LSPClient.ts` — subprocess stdio setup, JSON-RPC connection, process error/close handling, initialize/initialized exchange, server-initiated requests and graceful shutdown.
- `src/services/lsp/LSPServerInstance.ts` — one-server lifecycle state machine, startup timeout, initialization options/capability negotiation, server capabilities, generation tracking, health state and bounded crash recovery.
- `src/services/lsp/LSPServerManager.ts` — multiple server instances, extension routing, lazy start, shared initialization and manager shutdown.
- `src/services/lsp/types.ts` and `src/utils/subprocessEnv.ts` — typed server configuration and subprocess environment behavior.
- Focused `LSPServerInstance`, `LSPServerManager`, and manager-availability tests — concurrent starts, stop-during-start, crash/restart, initialization failure and extension routing.

OpenCode's currently searched source tree did not yield a directly corresponding TypeScript LSP process manager, so no OpenCode LSP implementation is claimed as the source of the process-management design in this increment. The JSON-RPC wire contract follows the LSP stdio framing and lifecycle used by the inspected OpenClaude client.

## Adopt / adapt decisions

| Area | Decision | TermAgent implementation |
|---|---|---|
| Ownership split | Adapt | `src/lsp/json-rpc.ts` owns Content-Length framing and JSON-RPC request correlation; `src/lsp/server.ts` owns one process and its lifecycle; `src/lsp/manager.ts` owns workspace-scoped server registration and extension routing. |
| JSON-RPC dependency | Rewrite | Replaced `vscode-jsonrpc` with a bounded Node-built-in transport. LSP uses byte-counted `Content-Length` frames; it is not the newline-delimited JSON transport used by TermAgent MCP. |
| Server initialization | Adapt | Sends `initialize`, conservative client capabilities, workspace root/folder and per-server `initializationOptions`, validates the initialize result, stores server capabilities/info, then sends `initialized`. |
| Process lifecycle | Adapt | Uses `spawn()` with `shell:false`, pipes, explicit cwd/argv/environment, bounded startup/shutdown and graceful `shutdown`/`exit`. |
| Process recovery | Adapt | Automatic restart is opt-in and bounded (max five attempts) with capped exponential delay. Manual restart resets the recovery counter. |
| Process trees | Adapt | POSIX detached process groups reuse TermAgent's existing `terminateProcessGroup()` utility; Windows currently guarantees direct-child termination only. A regression covers a launcher that exits while a descendant inherits stdio. |
| Server callbacks | Adapt | Supports registered server-initiated request/notification handlers and safe built-in responses for workspace folders/configuration and selected client requests. Unsupported server requests receive JSON-RPC method-not-found. |
| Stderr | Adapt | Separate from stdout protocol framing. Stderr lines are sanitized, redacted and retained in a bounded ring with an optional callback. |
| Subprocess environment | Adapt | Inherited credential-like environment variables are removed by default; server-specific variables can be deliberately passed in the server definition. |
| Registration | Intentionally stricter | Manager registration is inert. It does not start a project-configured executable merely because a workspace was opened. Trusted runtime/configuration code must explicitly register and start a server. |
| Diagnostics and document state | Defer | The existing `src/context/lsp-diagnostics.ts` and `EvidenceLedger` remain the authoritative verification-state layer. This manager does not yet open/change/close documents or interpret diagnostics. |

## TermAgent contracts

### Transport

- UTF-8 JSON-RPC 2.0 payloads use `Content-Length` measured in bytes.
- The parser tolerates fragmented headers/bodies and multiple frames in one stdout chunk.
- Duplicate/missing/invalid lengths, invalid JSON, invalid JSON-RPC versions, oversized messages and oversized incomplete headers fail the transport.
- A failed or timed-out stdin write fails the whole transport: the write may have been partially delivered, so continuing would risk stream desynchronization.
- Requests have bounded timeouts and optional `AbortSignal` cancellation. Timeout/cancellation sends `$/cancelRequest`; the process remains usable if the transport is otherwise healthy.
- Pending requests are rejected together on transport failure/disposal; concurrent pending calls are bounded (default 256).
- Negotiated server capabilities are deep-copied and bounded to 256 KiB before the manager exposes them.

### Process manager

`createLspServerManager({ workspaceRoot })` accepts explicit definitions containing a stable ID, executable command, argv array, absolute cwd (defaulting to workspace root), extension-to-language-ID map, optional per-server env/init options, timeouts, message bound and restart policy. It exposes registration, lookup, extension routing, ensure/start/stop/restart/list and shutdown operations.

The manager is in-memory in this increment. It does not load arbitrary project files, install language servers, persist process state across TermAgent restarts, or start a server automatically at workspace-open time. Those are separate trust/configuration and durable-lifecycle decisions.

### Security and trust

- `shell:false` means command/argv are passed directly; shell syntax in arguments is not evaluated.
- Provider/API-token-like variables (including API keys, access/auth/refresh/session tokens, credentials, secrets, passwords, private keys and `GOOGLE_APPLICATION_CREDENTIALS`) are stripped from the inherited environment. An explicit server-scoped `env` may reintroduce a value intentionally.
- stdout is reserved for protocol frames. stderr is not parsed as protocol and is bounded/redacted before callbacks/snapshots.
- Process registration is inert; a trusted caller must decide that a server command is authorized before invoking `start()` or `ensureServerForFile()`.
- This is process lifecycle isolation, not a sandbox. Once launched, a language server runs with the OS permissions of TermAgent and can access files/network available to that user. Platform-level sandboxing is not included.

## Verification

The `tests/lsp/` suite uses real child Node processes as controllable fake language servers, not only mocked spawn functions. It covers initialize/capability negotiation, server requests/notifications, concurrent starts, request timeout and cancellation, initialization timeout, stop during initialization, missing executable, opt-in restart, descendants inheriting stdio, lazy manager registration, extension ownership, graceful shutdown, credential environment scrubbing, fragmented/multi-frame transport parsing, UTF-8 byte lengths, invalid/duplicate/oversized frames and write timeout.

Latest focused result: **20/20 passed**. Full repository verification is recorded in the phase report after completion.
