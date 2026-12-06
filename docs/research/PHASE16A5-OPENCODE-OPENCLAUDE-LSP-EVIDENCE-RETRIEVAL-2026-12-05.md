# Phase 16A.5 — OpenCode/OpenClaude LSP evidence and retrieval adaptation

**Date:** 2026-12-05  
**TermAgent baseline:** Phase 16A.1–16A.4 workspace LSP process manager, document coordinator, diagnostics tracker, navigation tools and trusted runtime.  
**Reviewed upstream sources:** OpenCode `dev`; OpenClaude pinned revision `7f971ac024fc22a2b640df7710d7bd548f16d03e`.

## Upstream review

### OpenCode

Reviewed `packages/opencode/src/lsp/lsp.ts`:

<https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/lsp/lsp.ts>

The service owns LSP clients at workspace-instance scope, selects compatible servers from file extensions/root resolution, deduplicates in-flight starts, lazily initializes servers, and exposes definitions, references, document/workspace symbols and diagnostics through the same service. Diagnostics are part of LSP service behavior rather than a second independent retrieval daemon. The broader implementation also makes workspace boundaries important: diagnostics from unrelated/external workspaces must not leak into current project context.

### OpenClaude

Reviewed the manager, instance, client and config at the pinned revision:

- <https://github.com/Twigpine/openclaude/blob/7f971ac024fc22a2b640df7710d7bd548f16d03e/src/services/lsp/LSPServerManager.ts>
- <https://github.com/Twigpine/openclaude/blob/7f971ac024fc22a2b640df7710d7bd548f16d03e/src/services/lsp/LSPServerInstance.ts>
- <https://github.com/Twigpine/openclaude/blob/7f971ac024fc22a2b640df7710d7bd548f16d03e/src/services/lsp/LSPClient.ts>
- <https://github.com/Twigpine/openclaude/blob/7f971ac024fc22a2b640df7710d7bd548f16d03e/src/services/lsp/config.ts>

The manager centralizes server extension routing, lazy startup and document synchronization, while the instance/client own process state, JSON-RPC lifecycle, generations and shutdown. An attachment-oriented pattern is also visible in the LSP diagnostic attachment helpers: current pending diagnostics are projected into the existing conversation context rather than creating another independent diagnostic authority.

## TermAgent decisions

TermAgent already has the matching owners, so this increment did not copy another LSP manager or build a second index:

| Concern | Existing TermAgent owner | Phase 16A.5 adaptation |
|---|---|---|
| Workspace LSP ownership and lazy process lifecycle | `src/lsp/manager.ts`, `src/lsp/documents.ts` | Keep the existing coordinator as the one source of already-observed symbols/navigation/diagnostics. |
| Diagnostics state and settling | `src/context/lsp-diagnostics.ts` | Read the existing tracker snapshots; do not invent another diagnostic state machine. |
| Repository discovery/ranking | `src/context/repository.ts`, `src/context/retrieval.ts` | Consume a bounded projection of LSP observations in the existing retrieval pipeline; no server starts or project-wide semantic scan. |
| Durable evidence and replay | `src/context/evidence-ledger.ts`, `src/context/state.ts` | Normalize LSP tool lifecycle metadata into the existing ledger and checkpoint summary. |
| Runtime injection | `src/cli/repl.ts`, `src/server/runtime.ts` | Pass the existing workspace runtime's observed evidence to retrieval. |

### Retrieval rules

- Observed declaration symbols can promote candidate files and recenter excerpts around the symbol line.
- Recent definition/reference navigation can promote in-workspace target files, with a smaller score contribution for the source file.
- Cached diagnostic details attach only to files already selected by ordinary retrieval; they do not create candidates by themselves.
- Cached diagnostics are labeled advisory and may be stale. They do not imply that tests/build/verification succeeded.
- Semantic symbols/navigation are candidates, not evidence that the file was read. `readCoverage` remains the actual inspection evidence.
- Canonical repository-root comparison rejects out-of-root evidence and supports workspaces opened by a symlink path.
- Changed or closed documents invalidate semantic cache observations. Runtime cache is bounded and cleared on shutdown; it is not a live process/session store.
- If no LSP evidence is available, lexical/structural retrieval remains unchanged for unsupported languages and ordinary sessions.

## Verification coverage

Focused regressions cover observed semantic-only symbols, excerpt recentering, navigation target ordering, symlinked roots, out-of-repository diagnostic rejection, advisory diagnostic attachment, lifecycle metadata normalization, checkpoint serialization/replay and evidence classification. The full repository test suite is deliberately reserved for the end of Phase 16A or an explicit user request.

No new runtime dependency, parallel LSP manager, second repository index, or competing verification ledger was introduced.
