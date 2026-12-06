# TermAgent LSP Manager (Phase 16A.1–16A.7)

This document describes the LSP stdio process manager and the workspace document/diagnostics coordinator. The implementation uses Node built-ins only; it does not add `vscode-jsonrpc` or another runtime dependency.

## Ownership

- `src/lsp/json-rpc.ts`: LSP stdio `Content-Length` framing and JSON-RPC request/response correlation.
- `src/lsp/server.ts`: one child process, initialize handshake, capabilities, request/notification handlers, stderr, shutdown and optional bounded restart.
- `src/lsp/manager.ts`: workspace-scoped server registry, explicit registration, lifecycle and file-extension routing.
- `src/lsp/documents.ts`: workspace document identity, `didOpen`/`didChange`/`didSave`/`didClose`, monotonic document versions, per-document serialization, `publishDiagnostics` validation, edit-batch synchronization, diagnostics snapshots, and capability-gated navigation/symbol requests.
- `src/lsp/tools.ts`: read-only Agent tool definitions for definition, references, document symbols and workspace symbols; these are visible only when the runtime supplies a trusted coordinator.
- `src/lsp/config.ts`: global/project LSP definition parsing, exact canonical workspace trust, safe overlay/disable semantics and private atomic trust-store persistence.
- `src/lsp/runtime.ts`: one workspace-scoped coordinator per CLI/server runtime; registers validated definitions without starting language servers and shuts the coordinator down with its owner.
- `src/context/lsp-diagnostics.ts`: authoritative asynchronous diagnostic-verification tracker. The coordinator feeds this tracker; it does not introduce a second diagnostic state machine.
- `src/context/evidence-ledger.ts` and `src/context/exploration.ts`: bounded projection of settled diagnostic evidence and semantic verification facts.
- `src/agent/agent.ts`: optional `Agent.run({ lspDocuments })` integration. Successful write/edit/apply-patch results carrying canonical mutation metadata can be synchronized and receive bounded LSP feedback in the tool result.

## Built-in catalog (Phase 16A.7)

`src/lsp/catalog.ts` contains 34 metadata entries matching the current OpenCode LSP documentation: Astro, Bash, C/C++, C#, Clojure, Dart, Deno, Elixir, ESLint, F#, Gleam, Go, Haskell, Java, Julia, Kotlin, Lua, Nix, OCaml, Oxlint, PHP/Intelephense, Prisma, Python/Pyright, Razor, Ruby, Rust, Swift, Svelte, Terraform, Typst/Tinymist, TypeScript/JavaScript, Vue, YAML and Zig. The catalog is metadata, not a bundled set of binaries.

`termagent lsp list` reports which catalog executables resolve on the current host and in the workspace `node_modules/.bin`; it does not start a server or install anything. Project-specific entries such as Deno, Astro, Prisma, Svelte and Vue are eligible only when their project marker or declared package dependency is found. ESLint and Oxlint are supplemental entries because their extensions overlap the primary language servers; activate either with an explicit server definition. If several built-in servers claim an extension, the catalog uses deterministic precedence and assigns that extension to only one manager entry. Explicit user definitions take precedence over built-in defaults.

LSP remains disabled when the `lsp` setting is omitted. Set `lsp: true` or `lsp: {}` to enable every available, eligible built-in entry. An object also accepts per-server overrides and custom definitions; `{ "typescript": { "disabled": true } }` disables that built-in. `lsp: false` disables all servers. Only executables actually found on PATH or in a supported project-local `.bin` directory become active definitions. Project-local `.bin` executables are considered for activation only after the exact canonical workspace is trusted; the read-only catalog listing may still report their presence beforehand. No server is auto-downloaded or auto-installed; this is intentionally conservative for Termux and restricted environments. On Termux, `termagent lsp list` detects the Termux environment and shows `pkg install` guidance only for mappings verified against official Termux package recipes (including `clang`, `dart`, `deno`, `gleam`, `gopls`/`golang`, `lua-language-server`, `rust-analyzer`/`rust`, `sourcekit-lsp`/`swift`, `tinymist`, and `zls`). npm and Ruby-based instructions include the corresponding `nodejs-lts` plus `npm`, or `ruby`, prerequisite. Other entries retain their generic install guidance; TermAgent does not claim that an executable exists for every Android ABI.

The catalog's launcher mappings are TermAgent defaults based on the documented server requirements and each server's supported CLI. They can be overridden in configuration when a distribution packages a server with a different executable name or arguments. Termux/Android availability depends on the device architecture and the packages available for that architecture; a catalog entry does not imply that a compatible binary exists.

## Explicit trusted registration

```ts
import { createLspDocumentCoordinator } from './lsp/index.js'

const lsp = createLspDocumentCoordinator({ workspaceRoot: process.cwd() })
lsp.registerServer({
  id: 'typescript',
  command: 'typescript-language-server',
  args: ['--stdio'],
  extensions: {
    '.ts': 'typescript',
    '.tsx': 'typescriptreact',
    '.js': 'javascript',
    '.jsx': 'javascriptreact',
  },
  restartOnCrash: true,
  maxRestarts: 2,
})

// Registration remains inert. The first explicit trusted document operation
// lazily starts the registered executable.
const result = await lsp.syncFile(
  `${process.cwd()}/src/index.ts`,
  'export const answer: number = 42\n',
)
console.log(result?.status, result?.diagnostics)
await lsp.shutdown()
```

A server definition is executable configuration and must come from an explicitly trusted configuration/runtime layer. Merely opening a workspace or registering a server does not spawn the executable. Phase 16A.4 adds that configuration/runtime layer; see the following trust section. `Agent.run` receives the workspace coordinator only when at least one validated definition is available; when absent, write/edit behavior is unchanged.

## Workspace configuration and trust (Phase 16A.4–16A.7)

TermAgent reads LSP settings from the user's `$HOME/.termagent/config.json` and, only after workspace trust, the workspace's `.termagent/config.json`. User-level settings are available without per-project trust. Workspace definitions overlay user-level entries by server ID; an entry with `disabled: true` removes an inherited ID, and project `lsp: false` clears inherited definitions for that workspace. A user-level `lsp: false` is a hard global disable and cannot be overridden by a project. `lsp: true` and `lsp: {}` enable available built-in catalog entries; object entries override or extend that catalog. An explicit custom or supplemental entry takes ownership of any overlapping built-in extensions, while conflicts between explicit user-defined entries remain configuration errors.

Example workspace configuration:

```json
{
  "lsp": {
    "typescript": {
      "command": ["typescript-language-server", "--stdio"],
      "cwd": ".",
      "extensions": {
        ".ts": "typescript",
        ".tsx": "typescriptreact"
      },
      "restartOnCrash": true,
      "maxRestarts": 2
    }
  }
}
```

`command` may be a single executable string or an argv array; with a string, use the separate `args` array. `extensions` may be a string array (optionally paired with one `languageId`) or an extension-to-language-ID object. `initialization` and `initializationOptions` are accepted aliases. A server's `cwd` must exist as a directory and resolve inside the canonical workspace root. Definitions are bounded and validated before registration; unknown keys, duplicate extension ownership, malformed environment maps, symlinked config directories and symlink/traversal working-directory escapes fail closed. A trust grant is rolled back if validating the newly trusted project config fails. Explicit per-server `env` overrides are passed through the existing child-environment filtering; inherited credential-like variables are not exposed automatically.

Project config is inert until the user explicitly trusts the exact canonical workspace directory. Use `termagent lsp list` to inspect the catalog without starting processes (project-local binaries are not activated until workspace trust is granted), and `termagent lsp status` to inspect trust state:

```sh
termagent lsp list
termagent lsp status
termagent lsp trust
termagent lsp untrust
termagent lsp status --path /absolute/path/to/workspace
```

Trust is stored in `$HOME/.termagent/lsp-trust.json`, written atomically with mode `0600` (containing directory mode `0700`). The trust record uses the workspace's real path, so aliases resolve to the same trusted workspace. When untrusted, project LSP config is not parsed or executed; the status command reports that it was ignored. `trust` and `untrust` take effect on the next TermAgent runtime start; restart an already-running terminal/server after changing trust. Trusting a workspace authorizes its LSP command definitions to run with the user's OS permissions. This is not a process sandbox.

Both the standalone terminal and daemon/server runtime create one coordinator from the validated configuration, inject it into every Agent turn and close it during runtime shutdown. The public `lsp` status snapshot contains workspace trust and server IDs only; executable definitions, command strings, env overrides and initialization data are stripped before it is exposed through runtime/API status. Registration remains lazy: an LSP child starts only when a matching document is synchronized or a navigation operation requests it. Invalid trusted definitions abort runtime startup with a configuration error rather than silently enabling a partial set.

## Document lifecycle

`LspDocumentCoordinator` provides:

- `syncFile(filePath, content, options?)`: resolve a workspace-contained canonical file identity, select the server by extension, ensure it is running, then send `textDocument/didOpen` for a new server generation or `textDocument/didChange` for an already-open document. Changes use full-document synchronization, increment a monotonic version, and optionally send `didSave` when the negotiated server capability requests it.
- `saveFile(filePath, options?)`: send `didSave` only for a tracked document and a server that advertises save synchronization.
- `closeFile(filePath)`: send `didClose` when supported, forget local document state and cancel its diagnostic run.
- `afterMutation(mutation, { cwd, signal }?)`: accept the existing mutation metadata shape (single-file or `files[]` batch), cap work at 64 files, synchronize supported UTF-8 files up to 1 MiB by default, close deleted documents, and return bounded per-file diagnostic summaries. Unsupported extensions and missing server registrations are skipped.
- `diagnostics(filePath?)`: return the coordinator's current tracker snapshots.
- `shutdown()`: unsubscribe notification handlers, close tracked documents and stop the manager.

Document operations are serialized per canonical file URI. The coordinator checks negotiated `textDocumentSync` support instead of sending unsupported lifecycle notifications. It checks workspace path containment and resolves symlinks against the canonical workspace root before reading or sending contents. Documents are capped at 1 MiB by default (configurable up to 8 MiB); edit batches are capped at 64 files.


## Navigation and symbol queries (Phase 16A.3)

The document coordinator exposes:

- `prepareDocument(filePath, signal?)`: canonicalize and validate a workspace-contained regular UTF-8 text file, enforce the configured byte cap, start its registered server lazily, and ensure the latest on-disk contents are synchronized for the current server generation. Identical content in an already-open generation does not cause another `didChange`.
- `definition(filePath, { line, character }, signal?)`: send `textDocument/definition` and normalize both `Location` and `LocationLink` responses.
- `references(filePath, { line, character }, includeDeclaration?, signal?)`: send `textDocument/references` with the requested declaration policy.
- `documentSymbols(filePath, signal?)`: send `textDocument/documentSymbol`; nested `DocumentSymbol.children` are flattened with their parent `containerName` and `depth` retained.
- `workspaceSymbols(query, maxResults?, signal?)`: query the registered trusted servers that advertise `workspaceSymbolProvider`; server startup concurrency is capped at four and the returned list is capped at 100 by default/tool schema.

Tool/model positions are **1-based**. The coordinator validates line and UTF-16 character boundaries against the synchronized document, then converts them to the LSP protocol's zero-based `Position`. LSP positions count UTF-16 code units, matching JavaScript string indexing. Output positions are rendered back as 1-based line/character ranges.

The implementation checks negotiated capability values (`definitionProvider`, `referencesProvider`, `documentSymbolProvider`, `workspaceSymbolProvider`) before sending requests. An unsupported method fails explicitly. It does not guess support or replace semantic results with grep/text-search results. LocationLink target ranges and selection ranges are normalized; symbol names, URIs, ranges, recursion depth and result counts are bounded.

The Agent-facing tools are `lsp_definition`, `lsp_references`, `lsp_document_symbols`, and `lsp_workspace_symbols`. They are registered with the existing built-ins but omitted from model schemas unless `Agent.run({ lspDocuments })` receives a coordinator from a trusted caller. File paths are checked against the project root and any narrower `scopePaths`; workspace-symbol results are also scope-filtered. Without the coordinator injection, no LSP tools are advertised and ordinary behavior remains unchanged.

Example:

```ts
const definition = await lsp.definition('src/main.ts', { line: 18, character: 9 })
const references = await lsp.references('src/main.ts', { line: 18, character: 9 }, true)
const documentSymbols = await lsp.documentSymbols('src/main.ts')
const workspaceSymbols = await lsp.workspaceSymbols('createServer', 50)
```

`workspace/symbol` is an explicit query and can start all registered trusted servers lazily (at most four concurrent starts). The terminal and daemon/server runtime now construct and inject the coordinator from user-level or explicitly trusted workspace definitions. Project configuration remains inert before the explicit trust action.

## Diagnostics and stale-result handling

The server's `textDocument/publishDiagnostics` notification is routed into the existing `LspDiagnosticTracker`. Each publication replaces the current bounded diagnostic set for that server/document. Diagnostics are normalized to at most 40 entries per publication, with bounded message/source fields.

The coordinator accepts a publication only when:

1. the URI is currently tracked;
2. the publishing server identity matches the tracked server;
3. the server process generation still matches the document's generation; and
4. when the server supplies a document version, it exactly matches the current document version.

LSP permits servers to omit the optional diagnostic version. Such unversioned publications are accepted only for the currently tracked server generation and URI; a version-based stale-publication comparison is not possible for them. Closing or replacing a document cancels/invalidates the prior tracker identity. A restarted server generation causes the next synchronization to issue a fresh `didOpen` at version 1.

The tracker retains `unknown → running → provisional → clean/failed/timed_out/cancelled` observation states and requires quiescence before settlement. The caller wait is not the diagnostic lifetime: `waitForSettled()` defaults to a 1.5-second caller window and returns a live `running`/`provisional` snapshot with a pending reason when that window expires. The independent default lifecycle budget is 30 seconds and is configurable through `lifecycleBudgetMs` (`budgetMs` remains a backward-compatible alias). A lifecycle timeout is not allowed to discard a later `publishDiagnostics` notification for the still-current document; a late publication reopens the run and restarts its lifecycle clock. Explicit cancellation after document close or runtime shutdown remains terminal.

After a successful mutation, `afterMutation()` waits only for the caller window. Its result can therefore truthfully say that analysis is still pending instead of making a slow server look clean or holding the write tool open for the full lifecycle budget. The coordinator's `collectDiagnosticUpdates()` advances the same tracker, returns newly settled `clean`/`failed`/`timed_out` snapshots once, and uses a bounded semantic-fingerprint map solely as a delivery cursor. The Agent drains this method before each provider request and appends late results as a bounded system notification. The map is not a second diagnostics store; document/version/process identity and the diagnostic evidence remain in the existing coordinator and `LspDiagnosticTracker`.

No empty diagnostic publication is treated as immediately clean. Errors/warnings and settled status flow to the EvidenceLedger through the existing `metadata.lspDiagnostics` lifecycle projection; batch mutation results and late results are supported without creating another ledger.

## Retrieval and evidence fusion (Phase 16A.5)

`retrievalEvidence(scopePaths?)` returns a bounded, read-only projection of semantic information already observed by this coordinator:

- declaration symbols from prior `documentSymbols` and `workspaceSymbols` calls;
- recent definition/reference source and in-workspace target paths, including a bounded identifier extracted at the queried position;
- current tracked diagnostic snapshots only after the existing tracker has a settled/advisory publication state.

The projection is runtime-local derived cache state. It does not scan the workspace, query language servers, or start server processes. It is bounded to 512 symbols, 32 navigation observations, 64 tracked documents and eight diagnostic details per document. A content-changing synchronization or `closeFile` invalidates semantic symbol/navigation observations for the affected file; shutdown clears the cache. Scope filtering is applied to source and target paths and to diagnostics/symbols.

The CLI and daemon/server retrieval paths pass the existing projection to `retrieveContext`. Matching observed declarations can boost file candidates and center excerpts at declaration lines. Matching recent navigation promotes in-workspace target files more strongly than the source file. Cached diagnostics attach only after normal retrieval selects their file; they are labeled advisory and may be stale. Diagnostic paths are canonicalized and rejected outside the repository root. Retrieval does not claim that LSP diagnostics prove a project build or test passed.

LSP tool lifecycle metadata is normalized into the existing `EvidenceLedger` snapshot: bounded symbol facts, navigation paths/server IDs, and diagnostic details. These fields survive the normal context-machine checkpoint serialization/replay. The machine-state renderer explicitly labels semantic declarations as candidates rather than inspected files and diagnostic state as evidence rather than project verification. No parallel index, retrieval store or verification state machine is introduced. Without LSP activity or a trusted coordinator, lexical/structural retrieval remains the fallback.

## Agent mutation integration

`Agent.run({ lspDocuments })` is an optional injection point owned by the caller/runtime. After a successful `write_file`, `edit_file` or `apply_patch` operation with mutation metadata, the Agent asks the coordinator to synchronize the affected files. When diagnostics settle, a bounded summary is appended to the tool result and `metadata.lspDiagnostics` is persisted with the normal tool result/lifecycle. LSP synchronization failure does not roll back a successful file mutation; it is surfaced as a per-file failed diagnostic report. Failed mutations are never synchronized. Without an injected coordinator, output and behavior are unchanged.

The runtime owns the coordinator and passes it only after server definitions and workspace trust have been validated. Callers that construct custom Agents may still use the optional injection surface directly.

## Server definition and lifecycle

`LspServerDefinition` supports:

- `id`: bounded stable identifier.
- `command` and `args`: executable plus explicit argv; no shell command string parsing.
- `cwd`: optional working directory; defaults to manager `workspaceRoot`.
- `extensions`: non-empty extension-to-language-ID map.
- `env`: explicit server-scoped environment overrides. Credential-like inherited variables are stripped before overrides are applied.
- `initializationOptions`: bounded JSON-serializable server-specific data.
- `startupTimeoutMs`, `requestTimeoutMs`, `shutdownTimeoutMs` and `maxMessageBytes`.
- `restartOnCrash`, `maxRestarts` and `restartDelayMs`: automatic restart is disabled unless opted in.

The JSON-RPC transport defaults to at most 256 concurrent pending requests, a 16 KiB header limit and a 5 s stdin write timeout. The negotiated server-capabilities object is copied and capped at 256 KiB before exposure.

## Process environment and trust

The child receives normal path/home/temp/locale/terminal variables from the parent, but credential-like inherited variables are removed. A server may receive a required secret only when it is explicitly included in that server definition's `env` map.

The manager does not read or execute project LSP configuration by itself. A trusted configuration/runtime layer must validate and register a server definition before starting it. The process is not sandboxed and runs with TermAgent's OS privileges; `shell:false` prevents shell interpretation of argv but is not a security sandbox.

## Durable process recovery (Phase 16A.6)

The workspace runtime stores a private journal under `$HOME/.termagent/lsp-state/<workspace-sha256>/`. Each runtime has its own `runtime-<uuid>.json` file, written atomically with restrictive permissions. The journal contains only:

- previous TermAgent owner host, PID and Linux process-start identity;
- LSP server ID and child PID;
- Linux child process-start identity, process-group ID and session identity (the process group/session are checked from `/proc` during recovery);
- canonical server working directory and child start time.

It never serializes a `ChildProcess`, stdio streams, JSON-RPC requests/connections, server capabilities, commands, arguments, environment variables, initialization options or credentials. Current trusted LSP configuration is reloaded normally and remains the only source of executable definitions.

Startup recovery is serialized with the existing `src/util/process-lock.ts` helper. A journal is eligible only after the prior TermAgent owner is proven dead by host/PID/process-start identity. On Linux, each child is terminated through the existing `terminateProcessGroup` only after its current boot-ID/start-tick identity, process-group ID, session ID and real cwd match the journal and the cwd remains inside the canonical workspace. A live owner, PID reuse, missing `/proc` data, mismatched group/session/cwd or a non-Linux platform without equivalent identity is not signalled. This is intentionally fail-closed; an orphan process that cannot be proven to match may remain running rather than risk killing an unrelated process.

Recovered runtimes do not restore live handles or restart servers eagerly. They register current trusted definitions, and a new child is spawned lazily when a matching document is next prepared/synchronized. Graceful shutdown removes the journal after cleanup; cleanup failure retains the record for a later runtime to retry. Concurrent runtimes use separate journals and do not stop each other's servers. Linux/Termux has the supported automatic recovery implementation; physical Termux/Android testing remains outstanding.

The OS spawn-to-journal-write interval cannot be eliminated entirely with the current child-process API. The record is fsynced/renamed immediately after spawn succeeds and before LSP initialization begins; journal failure causes the just-spawned child to be terminated. Linux identity checks and process-group signalling are separate kernel operations, so there remains a narrow TOCTOU interval; the process identity is verified immediately before signalling.

## Deliberate Phase 16A boundaries

Not implemented yet:

- automatic language-server installation/update and a GUI installer; built-in catalog entries are resolved locally and never installed automatically;
- hover, implementation/type-definition/call hierarchy, completion/rename, advanced partial-result/progress handling;
- physical Termux/Android validation.

Unsupported languages continue to use existing lexical/structural repository analysis. Phase 16A host implementations now include durable process recovery; physical Termux/Android acceptance remains open.
