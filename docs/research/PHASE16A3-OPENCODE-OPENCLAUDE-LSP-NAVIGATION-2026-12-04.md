# Phase 16A.3 — OpenCode/OpenClaude LSP navigation adaptation

Date: 2026-12-04

## Sources inspected

1. OpenCode LSP service (current development branch): https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/lsp/lsp.ts
2. OpenClaude pinned source, commit `7f971ac024fc22a2b640df7710d7bd548f16d03e`: https://github.com/Twigpine/openclaude/tree/7f971ac024fc22a2b640df7710d7bd548f16d03e
   - `src/services/lsp/LSPServerManager.ts`
   - `src/services/lsp/LSPServerInstance.ts`
   - `src/services/lsp/LSPClient.ts`
3. LSP specification overview: https://microsoft.github.io/language-server-protocol/

## Relevant upstream patterns

OpenCode's LSP service exposes definition, references, document symbols and workspace symbols as capability-aware language-server requests. Its workspace-symbol flow normalizes heterogeneous response data and applies a bounded result contract. OpenClaude separates JSON-RPC client/stdio ownership, per-process lifecycle and the manager that routes requests to the appropriate server and tracks document synchronization. These are complementary patterns: the manager/document layer prepares the correct live document, while the protocol service makes a server-native request and normalizes its response.

## TermAgent adaptation

TermAgent already has those owners from 16A.1 and 16A.2: `src/lsp/json-rpc.ts`, `src/lsp/server.ts`, `src/lsp/manager.ts` and `src/lsp/documents.ts`. Phase 16A.3 extends the existing document coordinator instead of adding another client or a competing symbol index. Queries are sent over the already negotiated server instance and therefore reuse cancellation, request timeout, generation checks and transport bounds.

The coordinator checks the negotiated server capability before requesting each feature. Position inputs are 1-based at the Agent boundary and converted to LSP's 0-based positions after validating against the synchronized document. `LocationLink` is supported alongside `Location`; nested document symbols are flattened but keep their parent/container and nesting depth. Workspace symbol calls are issued only to explicitly registered servers, with bounded concurrency and result counts. Unsupported capabilities stay explicit.

Four Agent-facing operations are registered as read-only tools: `lsp_definition`, `lsp_references`, `lsp_document_symbols` and `lsp_workspace_symbols`. They are hidden from model tool schemas unless the caller injects a trusted document coordinator. Both the project root and any Agent `scopePaths` are enforced. This preserves TermAgent's trust boundary: parsing a workspace does not run an executable found in its files.

## Deliberate non-adoptions

- No `vscode-jsonrpc`, `vscode-languageserver-protocol` or other dependency is added; the existing bounded Node built-in JSON-RPC transport is reused.
- No project-local LSP config is discovered or executed automatically. Trusted server-definition UX and runtime construction/injection remain a separate Phase 16A task.
- No generic semantic-search fallback is passed off as LSP navigation.
- No duplicated diagnostics tracker, document cache or process manager is introduced.
- Repository retrieval fusion is deferred until the trusted runtime injection and navigation evidence can be applied consistently.

## Compatibility and verification

The actual installed clangd 17.0.0 was exercised with a C++ project fixture. Definition returned the expected header location; references returned both uses; document-symbol and workspace-symbol requests returned the expected `add` declaration. Mock-server tests cover capability absence, LocationLink, nested symbols, scope restrictions, 1-based position conversion, tool schema visibility and bounded results.
