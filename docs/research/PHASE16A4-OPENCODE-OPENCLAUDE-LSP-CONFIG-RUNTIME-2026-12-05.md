# Phase 16A.4 — OpenCode/OpenClaude LSP configuration and runtime adaptation

**Date:** 2026-12-05  
**TermAgent baseline:** existing Phase 16A.1 transport/process manager, 16A.2 document coordinator/diagnostics and 16A.3 navigation tools.  
**Upstream sources:** OpenCode `dev`; OpenClaude commit `7f971ac024fc22a2b640df7710d7bd548f16d03e`.

## Upstream implementation reviewed

### OpenCode

Inspected `packages/opencode/src/lsp/lsp.ts` on the `dev` branch:

- `Service` state is allocated with `InstanceState.make`, making server/client state scoped to a workspace instance.
- The service assembles a server catalog, honors the LSP disable switch, and applies user-provided server overrides/disable entries.
- File routing uses the file extension and server root resolution.
- A `spawning` map shares an in-flight startup so simultaneous requests do not create duplicate clients for the same server/root.
- Server processes are created lazily when a file needs a compatible client.
- The instance finalizer shuts down active clients.

Primary source: <https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/lsp/lsp.ts> (the relevant service/state/config block is around lines 1401–1555; extension selection and shared startup are around lines 1561–1705).

The important architectural lesson for TermAgent was not to copy OpenCode's complete built-in catalog or its `Effect` service implementation. It was to preserve single-workspace ownership, config layering, extension routing, duplicate-start protection and lifecycle cleanup. TermAgent already had its own manager/coordinator and per-server in-flight startup behavior, so the configuration layer binds to those existing services.

### OpenClaude

Inspected the following files at the pinned OpenClaude revision:

- `src/services/lsp/LSPServerManager.ts`
- `src/services/lsp/LSPServerInstance.ts`
- `src/services/lsp/LSPClient.ts`
- `src/services/lsp/config.ts`
- `src/services/lsp/types.ts`

Pinned source links:

- <https://github.com/Twigpine/openclaude/blob/7f971ac024fc22a2b640df7710d7bd548f16d03e/src/services/lsp/LSPServerManager.ts>
- <https://github.com/Twigpine/openclaude/blob/7f971ac024fc22a2b640df7710d7bd548f16d03e/src/services/lsp/LSPServerInstance.ts>
- <https://github.com/Twigpine/openclaude/blob/7f971ac024fc22a2b640df7710d7bd548f16d03e/src/services/lsp/LSPClient.ts>
- <https://github.com/Twigpine/openclaude/blob/7f971ac024fc22a2b640df7710d7bd548f16d03e/src/services/lsp/config.ts>

The manager loads configured plugin servers, maps extensions to one or more compatible server IDs, routes documents by extension, lazily starts compatible instances and synchronizes open/change/save/close operations. It serializes operations per canonical document identity, tracks document revisions and server generations, and clears manager-owned state at shutdown. The per-server instance owns a start promise, lifecycle state, startup timeout, generation, crash state and bounded recovery budget. The client owns stdio process creation, JSON-RPC initialization/connection, server callbacks and graceful stop.

OpenClaude's configuration source is plugin-based: its `getAllLspServers()` builds a scoped server set from enabled plugins rather than reading arbitrary project LSP settings. TermAgent does not claim to copy OpenClaude's plugin configuration strategy; that project has a separate trust/provenance model.

## TermAgent adaptation decisions

| Concern | Upstream pattern | TermAgent adaptation |
|---|---|---|
| Runtime ownership | Workspace/instance-scoped service or manager | Existing `createWorkspaceLspRuntime()` owns one existing `LspDocumentCoordinator` per terminal/server runtime. |
| Config layering | OpenCode merges catalog defaults and config overrides; OpenClaude loads scoped plugin declarations | TermAgent reads explicit user config and overlays explicit project config only after canonical workspace trust. No built-in catalog is shipped. |
| Project trust | Upstream configuration has its own product-specific provenance model | User must explicitly run `termagent lsp trust`; before that, project LSP JSON is not parsed. Trust is keyed by the real workspace path. |
| Extension routing | Server manager maps extensions to server identities | Existing `LspServerManager` retains exclusive extension ownership and document coordinator routes through it. Duplicate extension ownership is rejected before runtime construction. |
| Lazy start | Start when a matching document/query needs the server | Definitions are validated/registered during runtime construction, but registration does not spawn a process. Existing server start deduplication handles concurrent use. |
| Document state | Per-document serialization, generation/revision checks | Existing TermAgent coordinator retains serialized document sync and stale generation/version filtering into `LspDiagnosticTracker`. |
| Shutdown | Instance finalizers/manager shutdown | Terminal and server runtime close the existing coordinator after accepted turns complete. MCP shutdown is protected with `finally`. |
| Process config | Command/argv, cwd, env, initialization options, timeouts/recovery | Explicit schema with strict bounds; cwd and config parent paths are constrained to the canonical workspace; inherited credential-like variables are filtered by the existing LSP child manager. |

## Why TermAgent does not implement OpenCode's default server catalog

TermAgent's Phase 16A scope is to establish a trustworthy adapter/runtime surface, not to silently download toolchains or run project-provided executables. Built-in server definitions and installation flows are separate product and supply-chain choices. The user explicitly installs the executable and supplies a command/argv definition. Global user definitions are available directly; project definitions require a per-workspace trust action. A successful trust action is not a sandbox: the selected executable runs under the user's OS permissions.

## Resulting code ownership

- `src/lsp/config.ts`: config resolution, validation, trust store and overlay semantics.
- `src/lsp/runtime.ts`: one runtime-owned coordinator and sanitized trust snapshot.
- `src/lsp/manager.ts`: unchanged owner of process registration, lazy starts and extension routing.
- `src/lsp/documents.ts`: unchanged owner of document state, diagnostics synchronization and semantic queries.
- `src/server/runtime.ts` and `src/cli/repl.ts`: construct/inject/close the coordinator.
- `src/agent/agent.ts` and `src/tools/builtin.ts`: unchanged Agent/tool contracts; no duplicate LSP-specific tool registry.

No new runtime dependency was introduced.
