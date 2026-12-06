# TermAgent Architecture

## Architecture capability posture

TermAgent is a general-purpose coding-agent platform with a zero-dependency foundation. Mobile/Termux compatibility is a supported deployment target and portability requirement, not a ceiling on feature scope or architectural ambition. New capabilities should be evaluated on correctness, security, maintainability, extensibility, and value. Resource cost should be engineered and bounded where appropriate, but should not by itself be used to discard a mature, high-value capability.

The architecture therefore prefers full semantic implementations with clean extension points over deliberately degraded feature subsets. Optional integrations such as LSP, Web View, network tools, richer indexing, and advanced plugin capabilities may be layered onto the same core without changing the authoritative runtime model. VS Code remains a possible future host, but its Phase 15 implementation is discontinued/deferred indefinitely.

## Runtime-state root and storage ownership

The user-scoped runtime root is `~/.termagent/` (or an explicitly configured equivalent). It is not the source repository and must not be treated as one. Durable truth, derived caches, reconstructable artifacts, and diagnostics have different owners and retention rules:

| Current path | Owner | State class | Notes |
|---|---|---|---|
| `sessions/<sessionId>.jsonl` | `SessionStore` | Durable | Canonical session event history and replay source. |
| `snapshots/<sessionId>/` | `SnapshotStore` | Artifact / reconstructable | Private Git object store; its internal contents are Git-owned and opaque. |
| `tasks/<taskId>.json` + `*.events.jsonl` | `TaskManager` / `TaskEventLog` | Durable | Task state and task event history; current layout is flat. |
| `tool-output/` | `ToolOutputStore` | Artifact / referenced | Large outputs are referenced by `tool-output://` identities and have a bounded default retention policy. |
| `repomap-cache/` | repository index | Derived | Rebuildable workspace index/cache; never durable session truth. |
| `provider-traces/` | provider trace capture | Diagnostic / sensitive | Explicit opt-in; exact prompt/response content may contain secrets or personal data. Keep private and retention-bounded. |
| `plugins/` | plugin registry/install layer | Durable + cache | Installation state, trust state and downloaded materializations have different lifecycles. |
| `config.json`, `migrations.json` | config/migration layer | Durable | Provider profiles contain metadata and opaque credential references; legacy profile-key migration is write-before-delete. |
| `credentials.json` | provider credential store | Durable / secret | `~/.termagent/credentials.json`; owner-only plaintext API-key records, atomic writes, cross-process lock; no encryption/Android Keystore claim. |

The 2026-11-12 comparison of the supplied OpenClaude and TermAgent runtime trees identified a useful upstream pattern: OpenClaude groups much of its session/task/agent state under project- and session-specific namespaces, while TermAgent currently keeps session JSONL files and task state/event files in flat roots. TermAgent already separates snapshots, tool output, repo-map cache, plugins, and provider traces by domain; the next improvement is consistent project/session scoping, centralized path policy, and explicit lifecycle/retention boundaries—not a wholesale copy of OpenClaude's schema.

Future storage-layout work is assigned to Phase 17A, after Phase 14 closure and the selected Phase 16 work. Start with a central path resolver and project/session indexes while retaining current canonical session paths. Any later move of sessions or task records must be versioned, atomic, idempotent, lock-safe, restart-recoverable, and backward-compatible with flat legacy paths. Never delete an old path until the migrated record is verified. Do not move or shard files inside `snapshots/<sessionId>/` Git repositories; manage those repositories only at their enclosing session boundary. Keep user-created trace archives/exports outside the active application trace directory.

Research record: `docs/research/OPENCLAUDE-TERMAGENT-RUNTIME-STORE-REVIEW-2026-11-12.md`.
## Phase 3 execution intelligence

the corresponding module is the execution controller used by autonomous runs. It persists planning, building, verification, iteration, and terminal blocked/complete states through `SessionStore`, filters tools by phase, and requires a successful `verify_project` result before completion. Recovery is bounded by autonomous step, verification-failure, repeated-tool, and no-progress limits.

the corresponding module and the corresponding module use filesystem leases and atomic replacement to keep task records and event sequences safe across separate TermAgent processes. `parallel_agents` adds cross-process session admission control and explicit in-project workspace scopes. Scoped workers remove recursive agent-launch, arbitrary shell, and Git capabilities while the existing file tools enforce scope boundaries.

the corresponding module supports role-specific provider selection for planning, building, verification, and subagent work while preserving the existing retry/fallback rule that a provider that has already emitted output must not silently hand the turn to a different model.

The execution architecture is organized around explicit agent phases, durable task workers, provider routing, verification, and bounded recovery while keeping the runtime Node-only for ARMv7 Termux.

## Phase 2 context intelligence

Phase 2 consolidates repository intelligence into four layers. the corresponding module enumerates workspace files with Git/ripgrep/Node fallbacks, caches per-file analysis outside the project, extracts TypeScript/JavaScript/Python and additional Go/Rust/Java/C/C++/C#/Kotlin/PHP/Ruby/Swift symbols, resolves common language-specific import forms, and builds a directed dependency graph. Vue/Svelte files use the JavaScript script-content fallback. These analyzers are bounded lexical structural fallbacks, not full AST/type checkers; configured LSP servers remain the semantic source for navigation and richer symbol resolution. Structural rank combines dependency counts with inverse document frequency and PageRank-style propagation.

the corresponding module fuses lexical path matches, bounded `rg` content matches, symbol-definition proximity, explicit focus selectors, and graph-neighbor boosts. Results are capped by file count, UTF-8 bytes, and token estimates. The `repo_map` tool and `/repomap` CLI expose the same structural view without requiring a model request.

the corresponding module owns conservative, Unicode-aware token estimation and request-budget calculations. `Agent` performs the budget check after the user prompt is persisted and before the first provider request, so the new turn cannot create an avoidable context overflow. Tool schemas are counted as part of the request.

the corresponding module keeps the durable JSONL transcript unchanged while producing a bounded active projection. System instructions are preserved exactly when they fit, recent whole turns are retained atomically, previous summaries are folded into later summaries, and tool-call/result evidence is not split. When the irreducible system/schema budget is too large, the agent fails before calling the provider instead of silently truncating instructions.

Repository intelligence and compaction stay Node-only and native-dependency free for ARMv7 Termux.
## Phase 4 application and service architecture

Phase 4 establishes the application/runtime boundary independently of any one presentation surface. The terminal is a client of the runtime, not the owner of agent/session semantics. The same principle applies to the Web View and to any future host adapter; VS Code is not an active implementation target.

```text
                         Canonical Runtime
                              |
          +-------------------+-------------------+
          |                   |                   |
     SessionStore        TaskManager        Interaction/Events
          |                   |                   |
          +-------------------+-------------------+
                              |
                     Client Transport Layer
                     /          |          \
                  HTTP/JSON    SSE      future WS
                   /            |            \
                  /             |             \
        Terminal Client     Web View Client    Future host adapter
          (ANSI/VT)          (HTML/CSS/JS)       (Webview)

All clients submit semantic commands to the same runtime and receive the same
canonical session/runtime events. No client executes agent/tool side effects
directly.
```

the corresponding module, the corresponding module, and the corresponding module remain independent utilities. `PromptEditor` owns terminal-local draft editing, while the runtime owns durable session state, agent execution, task state, permissions, questions, tool lifecycle, and canonical interaction events. A presentation client may have its own transient layout/scroll state, but user actions that affect the session are submitted through the shared interaction contract.

The client SDK is dependency-free and generated directly from the public TypeScript API surface. Streaming methods use cancellation-aware readers and always release the underlying response body. The protocol is transport-neutral: HTTP + SSE is the initial local/remote transport, while a future WebSocket transport may be added without changing command/event semantics.

## 0.4 session resilience

The active model context is a projection of the durable JSONL session. the corresponding module performs conservative token estimation and replaces older active messages with a bounded local summary while leaving durable events intact. `SessionStore.fork()` creates a new durable session with parent metadata and a copied history prefix.

Provider resilience is separated from model protocols. `src/util/retry.ts` owns cancellation-aware bounded retry scheduling and transient-failure classification; `src/agent/retry.ts` preserves the Agent-facing import contract. ProviderRouter owns model fallback decisions. A provider transport may add a narrower transport-local retry only for operations whose HTTP semantics are idempotent; it must not replay billable or state-changing operations after ambiguous delivery. Google Vertex platform `GET` requests use this rule with a bounded attempt count, provider-directed delay ceiling and response-header preservation.

## Provider platform contract (Phase 14J)

Provider identity and protocol identity are separate. `src/providers/descriptors.ts` defines provider/vendor/gateway descriptors, adapter protocol declarations, auth-method vocabulary, model capability metadata, and provenance. `src/providers/registry.ts` owns the current process-local registration maps: one maps explicit adapter IDs to executable factories; the other maps provider descriptors to an already registered adapter/protocol. A descriptor never implements a protocol by itself.

The built-in executable adapters are OpenAI Chat Completions (`openai-compatible`), Anthropic Messages (`anthropic`), Gemini native (`gemini`), Amazon Bedrock ConverseStream (`amazon-bedrock`), and Google Vertex publisher transports through the existing Gemini and Anthropic adapters (`google-vertex-gemini`, `google-vertex-anthropic`). The former catch-all dispatch is removed: an unknown non-empty provider/adapter selector fails with `ERR_UNSUPPORTED_PROVIDER_ADAPTER`; only an omitted legacy selector retains the historical OpenAI-compatible default. Custom providers may select a registered adapter explicitly, but a vendor name or catalog entry alone never proves wire compatibility.

Provider profiles retain `provider` as the legacy adapter selector and may also carry `adapterId`, `protocol`, `descriptorId`, `providerId`, `vendorId`, `gatewayId`, auth/account references, custom headers/options, capability data, and metadata provenance. Phase 14J-D.1 adds a separate API-key credential/account store and environment/no-auth selection; D.2 adds the canonical runtime credential-service facade, bounded atomic metadata-only audit trail, and scope-gated daemon credential APIs; D.3 adds typed SDK/account clients, Web View credential management and owner-terminal paired-device scope approval. D.4 adds metadata-only provider-profile CRUD/activation/credential attachment APIs and Web View integration. Provider profile writes validate a replacement configuration before atomically updating the stable runtime router authority: new turns use the new profile, while already-resolved immutable route plans remain pinned. Failed router validation rolls config back to its prior bytes. Profile metadata projections use explicit field allowlists and do not disclose raw keys, headers, arbitrary extra values, or endpoint URL userinfo/query/hash. The store uses opaque `credentialRef` values and independent `accountId` values; runtime config hydration is memory-only, and child workers resolve a pinned persistent reference before using the existing FD 3 handoff. Legacy raw profile keys migrate on config load with write-before-delete and rollback cleanup. Termux assurance is owner-only plaintext at rest, not encryption or Android Keystore protection. D5 adds descriptor-declared OAuth Authorization Code + PKCE S256 using only public-client metadata, daemon-memory state/verifier attempts, state-validated pasted redirects, credential-store version-3 OAuth records, serialized token refresh and safe `invalid_grant` revocation. Refresh tokens and access tokens remain in the same owner-only plaintext credential file and never enter metadata projections. Built-in OpenAI-compatible, Anthropic and Gemini descriptors do not declare OAuth public-client registrations, so only descriptors registered by trusted startup/plugin code with validated OAuth metadata expose the flow; there is no self-service descriptor-registration UI yet. Cloud identity is descriptor-specific: D13 adds Azure CLI Microsoft Entra identity for Azure OpenAI; D14 adds AWS CLI-resolved credentials plus SigV4 for Bedrock; D15 adds Google ADC via the fixed `gcloud auth application-default print-access-token` command for Gemini and Anthropic publisher transports on Vertex. Google access tokens are held only in a bounded in-memory cache and are never persisted or projected. Project and location identifiers are non-secret profile/route metadata. Generic cloud identity, implicit grant, confidential-client secrets, native callback listener and OS keychain storage remain unimplemented; D8 adds provider-declared local command authentication as a separate subprocess-backed method. Provider-native model discovery for the OpenAI-compatible, Anthropic and Gemini adapters is implemented in D10. D11 adds allowlisted descriptor strategies for Ollama (`/api/tags` + `/api/show`), LM Studio (`/api/v1/models`) and vLLM (`/health` + `/v1/models`); llama.cpp uses the existing generic OpenAI-compatible `/models` path. These remain one adapter/daemon/profile authority, not separate provider runtimes. D12 adds a separate read-only models.dev V1 metadata catalogue with a fixed source URL, bounded normalization, explicit SDK/package-shape candidate mapping, persistent owner-only ETag/digest cache, stale fallback, `provider:read` APIs, typed SDK, TUI and Web View views. Public catalogue entries never register descriptors, dynamically load npm packages, add profiles, or change model selection. Arbitrary per-descriptor discovery paths/headers, persisted model-capability provenance and broader cloud-identity support remain later 14J work. D7 adds OAuth Device Authorization Grant as a separate descriptor-declared public-client flow; see the D7 phase report.
D6 extends the existing local `.js`/`.mjs` plugin loader with exact-path `trustedProviderPlugins` opt-in callbacks for registering validated adapter factories and provider descriptors; the package subpath `@whoops-1/termagent/provider-plugins` exports typed authoring helpers. Daemon and standalone REPL load these modules before the second config hydration so plugin OAuth descriptors are available while profiles and routes are built. This is not a plugin sandbox: all local JavaScript plugins already execute in-process with TermAgent privileges, and the allowlist only gates the provider-registration callbacks. Marketplace-installed components continue through the declarative loader and do not gain remote JavaScript execution. D6 also rejects callback URL userinfo, treats OAuth error bodies as failures even on HTTP 200, and retains granted scopes when refresh responses omit `scope`; see `docs/phases/PHASE14J-D6-TRUSTED-PROVIDER-PLUGINS-AND-AUTH-EXTENSIBILITY.md`.
D7 adds descriptor-declared OAuth Device Authorization Grant (RFC 8628) through the existing D5 OAuth manager and D1 OAuth credential store. The daemon validates the device endpoint response and exact verification host allowlist, polls `authorization_pending` and bounded `slow_down` states, handles denial/expiry/cancellation, and attaches successful tokens to the original provider profile before hot-reloading the stable router. The private device code remains daemon-memory only; start, status and cancel all require `provider:manage` because status includes the short-lived user code. Device attempts are process-local and must be restarted after daemon restart. The Web View only offers this option when a trusted descriptor explicitly declares validated device-code configuration. No built-in provider declares device-code support by default. See `docs/phases/PHASE14J-D7-OAUTH-DEVICE-AUTHORIZATION-GRANT.md`.

D8 adds descriptor-declared provider command authentication as a separate method from OAuth and API-key entry. A trusted descriptor provides a validated fixed argv vector, timeout and display label. The daemon executes it with `shell:false`, bounds stdout to 16 KiB, requires strict UTF-8 and a successful exit, and stores the resulting credential through the existing D1 account service. The command attempt manager revalidates provider identity, descriptor and auth mode before credential creation and attachment; attachment rechecks descriptor/auth mode to close a concurrent profile-edit race. Start/status/cancel require `provider:manage`; descriptor catalog and attempt projections never expose argv, stdout, stderr or environment values. The executable inherits the daemon environment and OS privileges, so the local plugin/executable is fully trusted and not sandboxed. POSIX cancellation terminates the detached process group; Windows currently guarantees only direct-child termination. Attempts are process-local. The authenticated Web View and typed SDK expose connect/reconnect; see `docs/phases/PHASE14J-D8-PROVIDER-COMMAND-AUTHENTICATION.md`. D9 adds terminal-native `/connect` and `/provider connect`: the existing terminal palette selects a profile and a method declared by its trusted descriptor, then invokes the same D5 OAuth, D7 device-code or D8 command-auth daemon APIs through the typed client. The terminal only handles public authorization instructions, a user-pasted OAuth redirect and safe attempt status; credentials, tokens, private device codes, command stdout and subprocess execution remain daemon-owned. Device-code and command attempts are cancelled on Ctrl+C, and missing paired-device `provider:manage` scope is elevated through the existing owner-terminal approval workflow. See `docs/phases/PHASE14J-D9-TUI-PROVIDER-CONNECT.md` and `docs/research/PHASE14J-D9-OPENCLAUDE-OPENCODE-TERMINAL-CONNECT-ADAPTATION.md`.

D10 adds provider-native model listing as an optional capability on the existing adapter contract. OpenAI-compatible routes query `/models`, Anthropic Messages queries `/models` with bounded cursor pagination, and Gemini queries `/v1beta/models` with generation-method filtering and bounded page-token traversal. The adapter contract validates and allowlists every projected model field. An authenticated `provider:read` endpoint, typed SDK, TUI and Web View all use the same daemon-owned provider profile and registered adapter; discovery never mutates the configured model. Daemon results use a 5-minute in-memory freshness cache (maximum 64 entries), a credential fingerprint in cache identity, and up to 24 hours of last-known-good fallback. Requests reject redirects, require HTTPS except loopback HTTP, time out after 10 seconds, cap streamed response bodies at 1 MiB, and bound pagination/results. This is provider-native discovery, not the separate public models.dev metadata catalog. Descriptor-specific custom paths/headers, Ollama `/api/tags` metadata, persistent discovery metadata, catalog model selection and cloud identity remain open. See `docs/phases/PHASE14J-D10-PROVIDER-NATIVE-MODEL-DISCOVERY.md` and `docs/research/PHASE14J-D10-OPENCODE-OPENCLAUDE-MODEL-DISCOVERY-ADAPTATION.md`.

D12 adds the public models.dev stable V1 catalogue as a separate read-only metadata service. It uses a fixed HTTPS source, allowlisted normalization, explicit SDK-package/API-shape candidate mapping, bounded search/pagination, an owner-only persistent cache with atomic writes, ETag/digest refresh, five-minute freshness and seven-day last-known-good fallback. The daemon exposes only authenticated `provider:read` catalogue routes; the typed client, attached/standalone TUI and Web View consume the same projection. It does not auto-create provider descriptors, install/load packages, configure endpoints, save profiles or select a model. This is metadata for inspection, not proof that a provider account has access or that the current TermAgent adapter can execute every catalog entry. No bundled snapshot is included; on a cold offline install the public catalogue view reports that it is unavailable while manually configured profiles remain usable. See `docs/phases/PHASE14J-D12-PUBLIC-PROVIDER-CATALOG.md` and `docs/research/PHASE14J-D12-MODELS-DEV-PUBLIC-CATALOG-ADAPTATION.md`.

Provider execution routes are represented by the versioned, secret-free `ProviderRouteSnapshot` in `src/providers/route.ts`. Its canonical fingerprint binds provider/vendor/gateway and descriptor identity, adapter/protocol, endpoint, model/variant, account and credential references, capability/limit provenance, and selected generation settings. Raw keys, environment values/names, custom headers and arbitrary `extra` payloads are excluded. `src/providers/authority.ts` composes the same `ProviderRouter` authority for both daemon runtime and standalone CLI; request admission resolves explicit agent/command targets, role routes, eligible smart-routing targets and the default route through the same validated selection functions. Each request receives a per-run execution facade before context sizing and Agent execution, pinning the route plan for the in-flight turn while recording the actual fallback candidate when a permitted pre-output fallback occurs. Parent `provider.turn` diagnostics expose safe route metadata only. Child task admission inherits the parent execution route when present, persists the same snapshot, includes its fingerprint in duplicate-launch identity, and detached workers validate integrity and agreement with the instantiated adapter/endpoint/model before execution. Route metadata and runtime adapter configuration are recursively frozen; route endpoints reject embedded credentials and sensitive URL query parameters. The existing FD 3 handoff remains the only path for memory-only child credentials. Task public projections do not expose the snapshot. Legacy task records without a snapshot continue through the existing config-equivalence path. See `docs/phases/PHASE14J-C-IMMUTABLE-PROVIDER-ROUTES.md`.

Factory-created adapters implement the versioned `ProviderAdapter` contract (`contractVersion: 1`, explicit `adapterId`, and `protocol`). `src/providers/contract.ts` validates factory identity and wraps each adapter stream at the registry boundary. Normalized stream events are checked before they enter Agent state; usage and native token-count values must be non-negative safe integers; successful streams require one terminal `done` event and may not emit after it. An incomplete or malformed stream fails deterministically rather than being accepted as an answer. Protocol-native serialization/parsing remains inside each adapter; Agent and `ProviderRouter` retain ownership of logical model retry/fallback. Narrow transport-local retries are permitted only for idempotent operations (for example, bounded Vertex platform `GET` requests) and must not replay billable predictions or state mutations. The existing `Provider` base interface remains usable for test doubles/non-registry implementations. The OpenAI, Anthropic and Gemini adapters have deterministic fragmented-SSE conformance tests; D14 adds Bedrock-native AWS EventStream framing/CRC, Converse request lowering, tool/reasoning/usage event mapping, SigV4 and bearer API-key tests. This does not imply support for future unimplemented protocols. See `docs/protocol/PROVIDER-ADAPTER-CONTRACT.md`.

The child-task route comparison includes provider/adapter/protocol and descriptor identity, account/credential references, endpoint/model, and route-affecting metadata. The existing task credential handoff remains authoritative; raw keys are not part of route identity or durable task records. Provider mutations are daemon-owned through the runtime API and typed client SDK, with read and manage scopes separated. The terminal and Web View now share the credential-account and provider-profile services; account attachment remains identity-bound and all profile/credential browser views are metadata-only. Profile activation replaces the stable router configuration for future turns without mutating in-flight route snapshots. D5 adds descriptor-declared Authorization Code + PKCE S256, in-memory state/verifier attempts, state-validated pasted callbacks, OAuth credential records and serialized refresh; D7 adds descriptor-declared RFC 8628 Device Authorization Grant through the same credential store, with daemon-only device codes and `provider:manage`-gated user-code status; see the D5 and D7 phase reports. The D7 Web View flow remains available; D9 adds `/connect` to both daemon-attached and standalone TUI modes, reusing the same OAuth/device/command authentication managers. The standalone owner invokes those managers locally; daemon-attached terminals use the authenticated typed SDK and paired-device `provider:manage` scope. D13 adds Azure OpenAI Microsoft Entra cloud identity as a descriptor-declared method over the existing OpenAI-compatible Chat Completions adapter. Azure CLI token acquisition uses fixed shell-free argv and an in-memory five-minute-refresh cache; API-key mode uses the Azure `api-key` header and Entra mode uses Bearer auth. D14 adds a dedicated Amazon Bedrock ConverseStream adapter with AWS bearer API-key and AWS CLI credential-chain/SigV4 auth. Its EventStream parser validates prelude/message CRCs, maps incremental text/reasoning/tool events and usage, surfaces AWS error frames, and rejects a missing terminal messageStop. AWS credentials are resolved at request time and are never persisted; cloud-identity mode never falls back to an ambient bearer token. The D14 capability completion adds validated image/document attachments through the canonical prompt API and Web View composer, ordered signed/redacted Claude reasoning replay, native Bedrock CountTokens with conservative local fallback, signed control-plane discovery of foundation models and system/application inference profiles, exact allowlisted cache-capability lowering, model-family thinking controls, and safe AWS named-profile listing/selection without executing credential helpers during enumeration. Media stays in durable session messages for replay and is size/type bounded before persistence. Bedrock cache/feature support remains model- and region-dependent; the adapter deliberately opts in only exact model IDs verified by the current AWS Converse cache matrix. Live AWS/IAM/model invocation and physical Termux validation remain external acceptance items. D15 adds Google Vertex ADC with separate Gemini publisher `streamGenerateContent`/`countTokens` and Anthropic publisher `streamRawPredict`/`count-tokens:rawPredict` routes, while reusing the existing protocol adapters. D16 adds a project/location-scoped Vertex platform domain client for Model Garden publisher discovery, text and Gemini Embedding 2 multimodal embeddings, Imagen image generation, Model Registry and tuned-model lifecycle, endpoint deployment/scaling management, long-running operations, EULA/enablement and read-only IAM inspection. These operations use the existing ADC resolver and authenticated daemon/typed SDK; generated image bytes are stored in the workspace and fetched through a bounded authenticated route. Discovery metadata does not imply invocation access. D17 adds shared bounded retry utilities and a conservative retry wrapper for idempotent Vertex platform reads. The wrapper preserves response headers/`Retry-After`, re-resolves ADC for each physical attempt, and never automatically replays prediction or mutation methods. D18 makes Agent retry decisions aware of caller-visible streamed output: once text or reasoning has been delivered through a callback, a later stream failure is marked unsafe to retry from the beginning, while deferred/unflushed text and pre-output transport failures retain the bounded retry path. The shared classifier follows nested transport causes, recognizes transient Undici/provider-native codes, and excludes aborts, deterministic client rejections and exhausted account quota. Each native adapter parses its own in-band error frames into `ProviderStreamError`; no wire-format parsing moves into Agent or the shared retry utility. Live GCP/provider/Termux validation remains open.
D19 adds canonical image, PDF and text-document lowering inside the existing Anthropic Messages, Gemini/Vertex Generate Content and OpenAI Chat Completions adapters, while Bedrock keeps its native Converse representation. D20 closes the end-to-end admission gap: the Agent checks the registered adapter's declared `imageInput`/`documentInput` capabilities before media persistence, and explicit model `vision: false` metadata blocks image input. The runtime supplies media-kind flags to the existing immutable route authority; `ProviderRouter` filters every candidate/fallback by protocol capability and explicit model vision denial, failing before the provider call when no compatible route exists. Media-bearing turns also mark existing smart-routing context as non-text so the strong model slot is selected. Protocol serialization remains in adapters; the Agent/router do not construct provider-native media parts. D14's original Bedrock-only attachment statement is historical and is superseded by D19/D20; see the D14, D19 and D20 phase reports.

## Web search and fetch — Phase 16B

`web_search`, `web_fetch` and `web_research` are ordinary built-in
`ToolDefinition`s registered by `src/tools/builtin.ts`. They do not create a
web service runtime, parallel network permission framework, or second result
store. Search and combined research are registered only when a search provider
is available; public-page fetch is always available. All three use the existing
`ToolRegistry`, cancellation context and `PermissionGate` with a forced
`network` action. A `risk: read` label describes the absence of local mutation,
not permission to transmit data without the network prompt. An explicit network
deny is hard-stop behavior unless a matching operator allow rule overrides it.

`web_research` is the composite path for one search plus explicit page fetches.
Its single permission request names both the selected search destination and
every URL being fetched. It delegates to the same bounded `runSearch` and
`runFetch` implementations as the standalone tools, retaining their provider,
SSRF, MIME, timeout, cache and content-trust behavior. When a model emits one
local `web_search` and one or more local `web_fetch` calls in the same provider
response, the Agent coalesces them into one `web_research` call before
persisting the assistant tool-call message and lifecycle. Empty required-input
web placeholders are removed when valid sibling calls exist. Provider-hosted
calls are not rewritten.

`web_search` normalizes provider hits and applies allow/block domain filtering
before results reach the model. `web_fetch` resolves every address, rejects a
hostname if any answer is private/special-use, pins the chosen public IP at the
HTTP(S) dial while preserving the original hostname for Host/SNI, and manually
revalidates same-origin redirects. Body/time limits, MIME and encoding checks,
URL-secret redaction and untrusted-content labeling bound the remote input.

Fetched output flows through the Agent's existing `ToolOutputStore` and bounded
context reference projection. This preserves the complete page up to the
configured fetch limit without adding a parallel web cache. Proxy forwarding,
private/authenticated fetching, browser cookies, JavaScript rendering and
binary downloads are deliberately outside this increment. Provider setup and
limits are documented in `docs/protocol/WEB-TOOLS.md`; upstream analysis is in
`docs/research/PHASE16B-OPENCLAUDE-OPENCODE-ZERO-WEB-TOOLS-ADAPTATION-2026-12-03.md`.

## Skills and diagnostics
Skills are loaded as Markdown instruction bundles at runtime and selected lexically per user turn. Diagnostics are implemented with Node built-ins so ARMv7 Android remains the baseline.

## 0.6 Autonomous and Background Execution

Autonomous mode is not a second agent implementation. It reuses the existing Agent, ToolRegistry, repository retrieval, skills, SessionStore, retry and compaction layers, with an explicit workflow instruction and a verification tool.

Background work is represented by durable JSON task records. A detached Node worker executes shell or agent tasks and writes bounded output/status. The worker entrypoint is resolved from the installed module rather than the caller's argv, so tests and installed CLI usage share the same worker path. Startup recovery checks worker PIDs and marks vanished work failed.

Parallel agent work is deliberately explicit. `parallel_agents` creates independent durable jobs rather than executing concurrent edits inside the foreground session. This keeps failure/recovery isolated and lets the user inspect each task separately.

## 0.7 Agent Profiles

TermAgent now has explicit `build`, `plan`, and `explore` profiles in the corresponding module. `Agent.run()` filters the tool catalog by each tool's declared risk before sending schemas to the provider. Execution applies a second policy check. This keeps policy enforcement explicit while retaining TermAgent's Node-only runtime.

The CLI exposes `/agent`, `/build`, `/plan`, and `/explore`. Autonomous `/auto` always forces build mode.
## Interactive terminal architecture

the corresponding module owns only the TTY editor lifecycle. The CLI loop remains in the corresponding module, while the existing agent, provider, tools, sessions, background workers, MCP, plugins, skills, and context modules remain unchanged in their responsibilities. When stdin/stdout are TTYs, `PromptEditor` takes raw input and returns a complete prompt. When they are not TTYs, `repl.ts` uses a standard line iterator so shell pipes and automated tests remain line-oriented.

The editor does not allocate a persistent screen buffer or install a UI framework. It redraws only the small region it owns, computes terminal display width for common wide Unicode characters, and uses bracketed paste so pasted newlines are inserted instead of accidentally submitting the prompt.

## 1.1.5 UI selection architecture

Permission selection is implemented as a renderer-independent `SelectModel` in the corresponding module, keeping selection state independent from its terminal presentation. The model owns focused option, movement, keyboard shortcuts, submit, and cancel semantics; `TerminalUI` owns drawing and terminal input ownership. This keeps the permission modal deterministic without importing React, Ink, or a heavyweight terminal UI framework.

## 1.1.4 UI hardening

The terminal UI keeps logical prompt state independent from rendered rows, the cursor position is application state, and approval dialogs own input while active. The renderer paints a complete logical frame using absolute row addressing; it does not depend on where the terminal cursor happened to be left by the previous frame.

`PromptEditor` owns input editing. the corresponding module owns visual layout. `TerminalUI` owns message/tool/status/permission state and turns that state into screen rows. `repl.ts` owns the agent session loop but does not paint terminal rows.

The cursor is now declarative: the renderer paints an inverse-video cell at the layout-derived cursor row/column while the hardware cursor stays hidden. This lets the renderer declare the cursor position without relying on terminal side effects.

The permission pipeline is:

```text
Agent
  -> ToolRegistry
    -> PermissionGate
      -> TerminalUI.requestPermission()
        -> permission state + selection
        -> exclusive stdin handler
        -> once / always / deny
      -> execute or fail closed
```

No a heavyweight terminal UI framework, React, Yoga, native PTY, SQLite addon, or architecture-specific UI binary was added.

## 1.1.6 interaction model
The command picker is part of UI state rather than the prompt's rendered rows. The conversation viewport has an independent scroll offset, so prompt editing and history navigation cannot move the same cursor or erase each other.

## 1.5.0 UI interaction state machine

The Q1 UI pass extends the previous prompt/cursor separation into a single explicit interaction state model. `PromptEditor` owns logical draft text and cursor position. `TerminalUI` owns conversation rows, activity, completion, reasoning visibility, scroll offset, and permission focus. Only one modal interaction owns stdin at a time.

```text
stdin
  -> PromptEditor
       | submit / edit / scroll / palette
       v
    REPL + TerminalUI state
       |
       +--> command picker / command palette
       +--> conversation viewport
       +--> activity state
       +--> reasoning panel
       +--> permission SelectModel
       |
       v
  full ANSI/VT frame
```

### Completion viewport

The completion list is never truncated to eight items for navigation. The model retains the full filtered array and selected global index; `TerminalUI.commandMenu()` renders a window of at most eight rows around that index plus a range indicator. This avoids the previous eighth-row wrap bug. `Ctrl+P` opens the same selection engine without inserting text into the prompt.

### Semantic provider pickers and nested cancellation

`PromptEditor.openCommandPalette()` is reserved for slash-command tokens and intentionally normalizes values to a leading `/`. Non-command identities such as provider profile names must use `openRowPalette()` with the stable ID in `value` and display text in `label`; a display label must never be parsed back into an identity. `/models` follows this contract and catches selection errors at the UI boundary. `PromptEditor.read({ cancelOnEscape: true })` is an opt-in mode for nested picker reads such as standalone `/connect`: Escape closes the active picker and resolves the nested read as `cancel`, allowing the command to unwind and restore the main prompt. The default `read()` Escape contract remains unchanged, including active-turn interruption. See `docs/phases/PHASE14J-D34-TUI-PROVIDER-PICKER-HARDENING-2026-12-04.md`.

### Active-turn mouse handling

When an agent turn is active, `TerminalUI.onTurnInput` ignores button press/release sequences and consumes wheel events as viewport scrolls. Escape is treated as an interrupt only after a short delayed decision, allowing split mouse/CSI sequences from Termux to be recognized first. This prevents touch input from becoming an accidental abort.

### Activity and reasoning

Agent callbacks update explicit activity phases. Provider adapters emit only reasoning that is explicitly present in the provider payload. Reasoning is stored on the assistant entry separately from visible response text and is rendered as a collapsible panel. `Ctrl+E` changes only display state; it does not change the model's reasoning capability. The Agent treats delivery through `onText` or `onReasoning` as a physical-attempt replay boundary: a provider failure after either callback has emitted is terminal for that attempt rather than restarting the same logical output and duplicating what the user has already seen.

### Permission ownership

`PermissionGate` delegates interactive requests to `TerminalUI.requestPermission()`. The permission selector attaches its own stdin handler and removes it before resolving. Once the choice is accepted, tool execution continues; on denial it fails closed. The prompt editor is not active while the selector owns stdin.
## 1.8 plugin package contract

TermAgent now has a metadata-only plugin package layer in front of the existing legacy plugin loader. A package is identified by either compatible `.claude-plugin/plugin.json` or native `.termagent-plugin/plugin.json`. `discoverPluginPackages()` scans explicit project/user/configured roots and only inspects package roots or direct child package directories; it does not recursively traverse vendored directories and does not import executable code.

The manifest contract is intentionally close to the validated schema shape: identifiers and semver-like versions are validated, component declarations may point to `commands`, `agents`, `skills`, and `outputStyles`, command mappings may carry metadata, dependencies may be qualified with `@marketplace`, and optional metadata/MCP/hooks/config fields are retained for later phase integration. Component file/directory declarations must use `./...` relative paths with no absolute paths or traversal segments. `resolvePluginComponentPath()` repeats root containment checks at resolution time.

This phase does not perform network access, installation, updating, executable remote plugin loading, or trust decisions. Legacy `.js`/`.mjs` local plugins continue through the corresponding module exactly as before. Phase 2 adds the marketplace distribution/state layer on top of this contract.

## 1.9 marketplace distribution and installation state

Phase 2 adds a manifest-driven marketplace layer without changing the Phase 1 executable-plugin compatibility boundary. the corresponding module validates marketplace manifests, persists registrations, materializes remote Git/URL catalogs, refreshes them transactionally, and reconciles broken cache state. the corresponding module materializes one marketplace plugin into the user installation cache and records provenance/integrity metadata.

The persistent layout follows the implementation plan while preserving the existing legacy plugin directory:

```text
~/.termagent/
├── marketplaces/
│   ├── known.json
│   └── cache/<marketplace>/
└── plugins/
    ├── installed.json
    ├── cache/<marketplace>/<plugin>/<version>__<digest>/
    └── *.js / *.mjs                 # legacy local plugins, unchanged
```

The marketplace state machine is deliberately split from executable loading:

```text
marketplace source
    -> fetch / clone
    -> validate marketplace.json
    -> private cache
    -> catalog entry

catalog entry
    -> explicit third-party confirmation when applicable
    -> materialize plugin to temp path
    -> validate plugin manifest (unless strict:false)
    -> SHA-256 content digest + revision
    -> atomic installation state update
```

Remote marketplace refreshes use a staged directory and a backup of the previous live cache. State is saved only after the new materialization passes validation, so failed network or filesystem work keeps the previous cache available. Git uses the system executable with shallow history, optional sparse checkout, recorded SHA support, disabled Git hooks, non-interactive credentials, and strict SSH host checking.

Phase 2 intentionally does not activate downloaded JavaScript plugins, resolve npm/pip dependencies, or add marketplace UI commands. Those remain later phases so distribution, installation, trust, execution, and skill discovery stay separable.
## 1.10.0 skill catalog

TermAgent now has a descriptor-first skill catalog. the corresponding module discovers project/global skills and plugin-provided skills, parses only discovery metadata, namespaces plugin skills, and stores path/mtime/size/SHA-256 fingerprints for deterministic invalidation. Full `SKILL.md` bodies are not part of the base prompt. Runtime entry points expose a compact descriptor listing; Phase 4 owns explicit body loading through `use_skill`.
## 1.11.0 explicit skill loading and agent discovery

Phase 4 adds a shared skill discovery/loading pair on top of the Phase 3 catalog. the corresponding module performs descriptor-only relevance ranking with a minimum threshold and bounded delta from the top result. the corresponding module exposes exactly two model-facing tools: `search_skills` returns descriptors/relevance only, while `use_skill` loads one exact skill through the corresponding module.

The invoker rechecks live catalog membership, user/model invocation flags, realpath root containment, regular-file status, `SKILL.md` naming, and SHA-256 equality before returning the full body. This makes the catalog a discovery index rather than a trust boundary.

the corresponding module performs automatic discovery from user input and rediscovery after successful writes or subagent creation. Each normalized signal/query pair is processed once per run and the system prompt is updated with the compact descriptor results. Full skill bodies are excluded from automatic discovery.

The CLI's `/skill` path uses the same live invoker with the user-invocation policy enabled, records `skill.load`/`skill.skip` events, and passes the explicit body as task instructions with automatic discovery suppressed. Plugin skill IDs remain namespaced using `<plugin>@<marketplace>:<skill>`.

Phase 4 does not activate arbitrary plugin commands/agents/MCP, add plugin manager UI, or introduce a remote skill registry. Those remain isolated later phases.

## 1.11.1 skill commands and human invocation

The skill catalog projects user-invocable skill descriptors into the existing `CustomCommand` registry. A skill named `unslop` is invoked as `/unslop <prompt or user message>`; the original `/skill <id> [arguments]` route remains available. Built-in and explicitly configured commands take precedence over generated aliases. The standalone CLI and daemon-attached CLI expose the same aliases and completion metadata.

Human invocation and model invocation are independent policies. Missing `user-invocable` defaults to true, explicit false suppresses the human command, and `disable-model-invocation` excludes the skill from model-facing discovery/loading without preventing explicit human use. Invocation always returns through the canonical skill loader, preserving live catalog membership, digest validation, realpath containment, revocation and caller-aware invocation controls; TermAgent does not scan or classify skill Markdown bodies. Skill `allowed-tools` is passed to the existing Agent tool allowlist.

Skill command arguments are parsed without shell-style argument re-evaluation. The current parser supports quoted arguments, `$ARGUMENTS`, positional/indexed/named substitutions and the skill base-directory variable. Explicit `!` command-template interpolation is a separate, permission-gated shell operation through the canonical `bash` tool. Frontmatter supports the common metadata subset used by installed skills; this is not a complete YAML parser. Discovery ranking remains lexical/synonym-based; embedding search is not part of this implementation.

## 1.12.0 plugin component integration

Phase 5 connects the installed marketplace-plugin state to TermAgent's existing command, agent, MCP, permission, and lifecycle infrastructure without activating arbitrary plugin JavaScript. the corresponding module reads only plugins whose installation state is `installed`, verifies the installed manifest identity against durable state, resolves declared component paths inside the installation root, and exposes namespaced commands/agents plus plugin-provenanced MCP definitions.

Commands and agents are merged into the existing custom definitions rather than introducing a second registry. Plugin commands use `<plugin>:<path>` names and carry the plugin allowlist/provenance. Plugin agents use `<plugin>:<agent>` names and carry tool/disallow/skill metadata. Installed plugin records are processed in deterministic ID order, and malformed plugins are isolated so a sibling plugin can still activate.

MCP servers are converted into the `MCPServer` configuration shape, supporting stdio and Streamable HTTP endpoints, and carry plugin provenance through `MCPManager`/`MCPClient` into every MCP tool. Logical plugin server keys are namespaced to avoid collisions with ordinary MCP servers.

### MCP server runtime and management — Phase 14J-D28

MCP uses the existing runtime owner and tool execution boundary. `MCPManager` owns configured server lifecycle; `MCPClient` owns one protocol connection; each connection receives only its own `ToolRegistry` registration handles. The daemon runtime starts configured servers with bounded concurrency, while the standalone CLI uses the same manager. A tool-catalog refresh installs the replacement registrations before retiring the old set, and disconnect/shutdown cancels pending handshakes so stale connections cannot publish tools afterward.

The implemented transports are stdio and Streamable HTTP. Protocol auto-negotiation supports the modern `2026-07-28` discovery era and the legacy initialize/session era. The client handles paginated `tools/list`, tool-list change notifications, bounded request/response buffers, configurable timeouts, and bounded reconnect attempts. It does not yet implement the deprecated standalone HTTP+SSE transport, MCP OAuth, resources/prompts/Roots, sampling/elicitation, server-initiated requests, or typed structured-content results; see `docs/research/PHASE14J-D28-OPENCODE-OPENCLAUDE-MCP-ADAPTATION-2026-11-30.md` for the exact boundary.

### MCP OAuth and credential lifecycle — Phase 14J-D29

Remote Streamable HTTP MCP servers can use OAuth Authorization Code + PKCE S256 through the existing daemon-owned `MCPManager`. The OAuth manager reuses `src/providers/oauth.ts` for PKCE, callback parsing, bounded token exchange and refresh, and `src/providers/credentials.ts` for the credential store, per-credential cross-process refresh lock, compare-and-swap rotation and `invalid_grant` revocation. No parallel token vault or permission system is introduced.

The manager performs RFC 9728 protected-resource discovery and RFC 8414/OIDC authorization-server discovery, validates issuer and resource coverage, and requires the server to advertise both PKCE S256 and public-client `token_endpoint_auth_method=none`. Client registration follows existing credentials → configured CIMD URL when advertised → DCR when advertised → explicit operator configuration. DCR responses containing client secrets are rejected; TermAgent does not invent a public CIMD hosting endpoint. Authorization includes the RFC 8707 resource indicator. Callback state, redirect origin/path and authorization-server issuer are validated before exchange.

The active credential is bound to the MCP server name, canonical server URL and authorization-server issuer. MCP config stores non-secret OAuth metadata and an opaque `credentialRef`; access and refresh tokens remain in `~/.termagent/credentials.json` under the existing owner-only permissions. That file is plaintext at rest, not encryption-backed. The CLI `/mcp auth <name>` prints the authorization URL and accepts the complete browser redirect URL; it does not launch a callback listener. The daemon exposes attempt start/status/complete/cancel routes with `provider:manage` for mutations and `provider:read` for status. A 401 can cause one token refresh/retry; a 403 insufficient-scope challenge is surfaced and requires a new authorization attempt, which retains previously configured scopes and adds only the requested challenge scopes.

Explicit D29 limitations: OAuth is not implemented for stdio or deprecated standalone HTTP+SSE; Web View has no dedicated MCP/OAuth management panel; live third-party identity-provider and physical Termux/browser validation remain open. MCP resources/prompts/Roots/sampling/elicitation/tasks, server-originated requests and typed structured content also remain separate future MCP increments. See `docs/protocol/MCP-OAUTH.md`, `docs/phases/PHASE14J-D29-MCP-OAUTH-2.1-AND-CREDENTIAL-LIFECYCLE-2026-11-30.md` and the D29 upstream adaptation report.


### MCP resources, prompts and prompt-command projection — Phase 14J-D30

D30 extends the D28 transport and D29 OAuth connection without adding another MCP runtime. `MCPClient` discovers capability-gated `resources/list`, optional `resources/templates/list` and `prompts/list`; it supports paginated reads, `resources/read` and `prompts/get` with request bounds and cancellation. Only explicit JSON-RPC method-not-found is treated as an unsupported optional resource-template method. Catalog refresh uses the existing modern `subscriptions/listen` path and legacy notification mechanisms, including acknowledgement/correlation validation, graceful completion and bounded retry.

Each connected server with the relevant capabilities receives generated read-only helper tools for listing/reading resources and listing/rendering prompts. These generated helpers use the same `ToolRegistry` and `PermissionGate`; they are read-only because their operations list/read external data. This does not change the separate policy for external server tools, which remain write/edit-risk even when the remote server advertises a read-only annotation. Server-provided resource/prompt content and catalog metadata are bounded, sanitized, and identified as untrusted data.

MCP prompts also become namespaced command descriptors (`mcp:<server>:<prompt>`), with required/optional argument hints and deterministic collision handling. The standalone REPL uses the same manager; an attached terminal retrieves prompt catalog/execute results from authenticated `provider:read` daemon routes and does not establish an independent MCP connection. The daemon SDK exposes list/get operations. D30 did not implement roots, sampling, elicitation, Tasks, server-initiated requests, binary/image/audio decoding, typed structured-content projection, deprecated standalone HTTP+SSE, or a dedicated Web View MCP/OAuth panel. D31 added per-resource subscriptions and D32 added legacy Roots; the remaining MCP work is explicitly deferred in `TODO.md`. Live third-party and physical Termux/Android validation remain open. See `docs/protocol/MCP-RESOURCES-PROMPTS.md`, the D30 phase report and upstream research.

### MCP per-resource subscriptions — Phase 14J-D31

D31 extends the existing connection-owned notification stream; it does not create a second transport or watcher. For a modern 2026-07-28 connection, the client folds selected resource URIs into `subscriptions/listen` as `notifications.resourceSubscriptions`. The first acknowledgement is correlated to the JSON-RPC request ID through `io.modelcontextprotocol/subscriptionId`; the acknowledged URI set is validated against the requested set before an update can be published. Replacing a filter closes and awaits the previous listener, and late acknowledgements for cancelled listener IDs are ignored without weakening validation for unknown IDs. On legacy connections the client uses `resources/subscribe` and `resources/unsubscribe`, while filtering updates to URIs that TermAgent actually requested.

`MCPManager` owns desired subscription state and reapplies it when a server reconnects. The daemon exposes read-only subscription status and a bounded, process-local 256-entry metadata-only update feed; update records contain server, URI, timestamp and sequence, never resource contents. `oldestSequence` and `nextSequence` let clients detect when a cursor has fallen behind the retained window. The desired subscriptions and event feed are intentionally in-memory: they survive connection replacement while the daemon remains alive, but not a daemon restart. Authenticated routes use `provider:read` for status/feed and `provider:manage` for subscribe/unsubscribe. The typed SDK exposes matching list/subscribe/unsubscribe methods. URI validation, acknowledgement correlation and legacy notification filtering are covered by D31 regression tests. See `docs/protocol/MCP-RESOURCE-SUBSCRIPTIONS.md`, the D31 phase report and upstream research.

### MCP Roots and legacy server-request routing — Phase 14J-D32

D32 adapts the workspace-root behavior used by OpenCode and OpenClaude into the existing `MCPClient`. Legacy `2025-11-25` initialization advertises `capabilities.roots: {}` by default; per-server `roots: false` opts out. On `roots/list`, TermAgent returns exactly the active manager workspace as a `file://` URI created with `pathToFileURL`, plus its directory basename. The configured MCP child process `cwd` does not replace the workspace root. No `listChanged` capability is advertised because this single root is static for the connection lifetime.

Server-initiated JSON-RPC requests are dispatched before ordinary pending-response ID matching. Stdio replies reuse the child channel; legacy Streamable HTTP replies are POSTed with the active session/protocol headers and the existing OAuth token-refresh path. Unsupported server requests return `-32601`; malformed roots parameters return `-32602`. Config validation, declarative plugin parsing, the `MCPServerDraft` SDK type and server snapshot projection preserve the boolean roots opt-out. Advertising this capability reveals the workspace path to the configured server, so administrators can disable it per server. It does not grant arbitrary local filesystem access or bypass ToolRegistry/PermissionGate policy.

D32 deliberately does not advertise roots in `2026-07-28` discovery: that protocol represents roots through `InputRequiredResult`/`inputRequests`, not the legacy `roots/list` exchange. The modern input-request flow, multiple/dynamic roots, `notifications/roots/list_changed`, and server-originated methods other than legacy `roots/list` remain unsupported. See `docs/protocol/MCP-ROOTS.md`, the D32 phase report and upstream research.

MCP tool schemas and server annotations do not grant local authority. Every external MCP tool currently uses `risk: write`, `readOnly: false`, `permission.action: edit`, and `concurrency: unsafe`, then passes through the single `PermissionGate`. A server's `readOnlyHint` is not trusted to lower this local policy. Remote headers can be configured explicitly and are never returned by the server-list API. Server config persistence uses atomic owner-only filesystem permissions (`0700` parent, `0600` file), but configured header secrets are plaintext at rest rather than encrypted.

The standalone and daemon-attached clients expose `/mcp list|add|connect|disconnect|reconnect|remove`. The authenticated daemon API exposes `/api/v1/mcp` and per-server lifecycle actions through the existing `provider:read` and owner-approved `provider:manage` scopes. No independent MCP management service or pairing scope is created.

Declarative plugin hooks are loaded from `hooks/hooks.json` and manifest hook files. The Phase 5 hook manager supports command hooks on the existing lifecycle events used by TermAgent, sends a JSON hook context over stdin, exposes plugin-root/event metadata as environment variables, and routes hook execution through the shared `PermissionGate` before spawning `sh`. Pre-tool hook failures therefore block the underlying tool; post-tool and lifecycle hook failures are isolated and surfaced as status without corrupting the agent turn.

Plugin component activation is intentionally separate from arbitrary executable plugin entrypoints. The existing legacy `.js`/`.mjs` loader remains the explicit local compatibility path. Remote marketplace content is declarative in Phase 5; dependency resolution, enable/disable management UI, trust UI, and deeper supply-chain checks remain later phases.
## 1.13.0 Phase 6 — plugin/marketplace terminal UI

Phase 6 adds a terminal-native UI layer on top of the existing marketplace, plugin component, and skill catalog APIs. the corresponding module is a stateful controller rather than a second UI runtime: it renders fixed-width ANSI frames, owns list/detail/confirmation state, and exposes asynchronous callbacks to the existing persistence and activation services.

The controller provides three related browsers: `/plugins` for installed lifecycle state, `/marketplace` for registered marketplace/plugin discovery and trust-gated installation, and `/skills` for descriptor browsing and on-demand detail loading. Plugin rows show compact command/agent/skill/MCP/hook counts; detail views surface source, revision, digest, installation path, and failures. Marketplace plugin rows use a separate selection state so browsing a marketplace does not disturb the top-level marketplace selection.

`TerminalUI` treats the plugin manager as a blocking modal alongside the existing permission, question, provider, and inspector views. It temporarily owns stdin, disables prompt focus, preserves the current raw-mode lifecycle, and restores the editor on close. Mouse input supports SGR and legacy X10 packets, including buffering of split escape sequences and correct wheel codes. Keyboard navigation uses bounded global selection, page-up/page-down, explicit detail transitions, and dedicated cancellation paths.

Small terminals are handled deliberately. At 60x20, marketplace detail metadata is compacted to source/status/revision/digest so the available-plugin list remains useful and the footer never scrolls off-screen. At 80x24, the fuller owner/updated/about metadata remains visible. Action success messages are applied after refresh so the user sees what actually changed instead of a generic refresh message.
\n\n## 1.14 trust, integrity, and supply-chain hardening\n\nPhase 7 adds a security boundary around installed marketplace plugins and prompt-only skills. The implementation stays dependency-light and uses the existing Node.js filesystem, Git, ANSI/VT, and permission infrastructure. No downloaded plugin JavaScript is imported.\n\n### Security state\n\n```text\n~/.termagent/plugins/\n├── installed.json\n├── cache/<marketplace>/<plugin>/<version>__<digest>/\n└── security.json\n```\n\n`security.json` is private (`0700` parent directory, `0600` file) and is written with a temporary file + rename. It contains optional plugin/marketplace blocklists, revocation records for plugin IDs, digests, and Git revisions, plus persistent trust approvals. An approval records a source fingerprint, exact content digest, optional exact revision, and approval timestamp.\n\nTrust is intentionally exact-match rather than name-based:\n\n```text\nplugin id + source fingerprint + digest + revision\n                    │\n             ┌──────┴──────┐\n             │             │\n          approved     invalidated / unapproved\n             │             │\n          reuse      require confirmation\n```\n\nChanging any trust input invalidates the old approval. This prevents a previously approved marketplace entry from silently inheriting trust after its source, revision, or content changes.\n\n### Integrity\n\nMarketplace manifests fetched from remote sources carry a SHA-256 digest. Reading a cached remote marketplace recomputes the manifest digest and fails on mismatch. Plugin packages use a deterministic SHA-256 tree digest over sorted paths and file bytes; symlinks are rejected. Installed plugin state stores both the digest and, when available, the Git revision. Pinned plugin sources must materialize exactly the requested commit.\n\n`getPluginState()` and `loadInstalledPluginComponents()` recompute the installed plugin digest before exposing components. A mismatch produces a broken state and prevents command, agent, MCP, or hook activation.\n\n### Realpath containment\n\nLexical `./` validation is only the first layer. Before installed component reads, the loader resolves realpaths and verifies that the result remains inside the installed plugin root. Declared command/agent/MCP/hook files and recursive Markdown discovery apply this check before content is read. Installed plugin roots are also checked against the private plugin cache root.\n\n### Marketplace identity\n\nReserved marketplace names use exact official-source validation based on the implementation behavior: official GitHub sources must resolve to `github.com` and the `anthropics` organization. Host/path substring tricks such as `github.com.attacker.com`, `evilgithub.com`, or attacker-controlled parent domains are rejected. Direct URL sources cannot claim reserved official marketplace names.\n\n### Skill security\n\nSkills remain declarative Markdown, and TermAgent does not pattern-scan their text. The source and author are a user trust decision; the runtime does not infer trustworthiness from keywords, script-tag strings, shell samples, Unicode markers, or prompt-like phrases. Local loading still verifies the exact `SKILL.md` file, configured-root realpath containment, and the digest observed during catalog discovery. Pure-registry installation still requires explicit trust approval and validates source/version/digest identity, size, path containment, and revocation state. Once loaded, skill text does not gain execution privileges: tool calls continue through the existing tool registry and permission policy. `disable-model-invocation` and `user-invocable` remain separate invocation controls.\n\nCustom-command `!` shell interpolation does not spawn a shell itself. The interpolation API requires an injected shell runner and fails closed when one is absent; the standalone CLI supplies a runner that calls the registered `bash` tool through `ToolRegistry.execute()`, so normal `PermissionGate` rules, approval prompts, managed-shell timeout/output handling and task lifecycle apply before execution. `@file` references resolve through real paths and must remain inside the workspace, including after symlink resolution. These execution and path boundaries adapt the layered OpenClaude/OpenCode behavior; neither upstream exposes a separate Markdown skill-content scanner to copy verbatim.\n\n### Policy failure mode\n\nSecurity policy parsing is fail-closed. Missing policy means no additional restrictions; malformed JSON or schema data is an error and therefore blocks operations that require policy evaluation rather than silently treating corruption as an empty policy.\n\nPhase 7 deliberately does not add a new remote security-feed dependency. Revocations and blocklists are represented locally so the runtime remains deterministic and usable offline. A remote registry/automated feed can be layered on later without weakening the local enforcement chokepoints.\n
## 1.15.0 Phase 8 — dependency, update, and reconciliation lifecycle

Phase 8 keeps the Phase 7 trust and integrity boundary intact while adding a small lifecycle layer modeled on the earlier lifecycle behavior.

### Dependency graph

the corresponding module builds a metadata-only graph from validated marketplace manifests. Bare dependencies inherit the declaring plugin's marketplace; qualified dependencies use `plugin@marketplace`. Resolution uses a deterministic DFS and returns dependencies before the requested root. Cycles and missing dependencies fail before any filesystem mutation. Cross-marketplace dependencies are denied unless the root marketplace explicitly lists the destination marketplace in `allowCrossMarketplaceDependenciesOn`.

### Install transaction

the corresponding module serializes marketplace/plugin state mutations through one process-local lifecycle queue. A dependency closure is installed sequentially in resolver order. Each newly published versioned install path is tracked. If a later dependency or root install fails, the previous `installed.json` snapshot is restored and only paths created by the current transaction are removed. Existing installations are not deleted as part of rollback.

### Pending updates

`update-available` represents a valid installed version with newer marketplace/source material available. Component and skill loaders continue using the currently installed version until the replacement is installed successfully. This follows TermAgent's non-in-place update model, where the active session is not mutated mid-turn.

### Reconciliation

the corresponding module cleans abandoned marketplace/plugin staging directories and re-checks every installed record against its marketplace entry and installed content. Deleted catalog entries become `orphaned`; missing/tampered content becomes `broken`; dependency checks use the still-active installed/update-available set. The reconciliation result is persisted before normal component discovery starts.

### Auto-update

the corresponding module refreshes only marketplaces whose stored/default auto-update setting is enabled, processes them in sorted order, then processes enabled installed plugins in sorted ID order. Official marketplace names follow the documented interaction model safe default policy; third-party marketplaces remain opt-in. `TERMAGENT_AUTO_UPDATE` provides a global disable switch suitable for offline or bandwidth-sensitive Termux sessions. Updates remain background-only for the running session and become active after the next component-load cycle/restart.
## 1.16.0 Phase 9 — context-budget and performance optimization

Phase 9 keeps TermAgent's existing dependency-light provider and terminal architecture while making context size a first-class bounded resource. the corresponding module now partitions the request budget into tool schemas, instructions, repository context, skill descriptors, and explicit skill content. Tool schemas are deterministically compacted or dropped by priority when they exceed their allocation; a catastrophically oversized single definition is rejected rather than reduced into an unreliable contract.

the corresponding module counts discovered skill descriptors inside the same request budget and limits explicitly loaded skill text to its allocated section. Per-provider-round notices are also budgeted before being appended to the request, so workflow reminders cannot silently push an otherwise valid request over the configured limit.

the corresponding module caches raw rendered tool schemas until the registry mutates. Filtering and request-specific context bounding remain in the Agent because those depend on the active permissions and workflow state.

the corresponding module uses metadata-first warm reuse: unchanged skill files reuse their previously parsed descriptor and digest without reading the body again. Concurrent callers share one in-flight build; project caches are bounded and touched as an LRU; descriptor/search caches avoid repeated tokenization and ranking work. Catalog generations invalidate search results deterministically when the selected descriptor set changes.

the corresponding module and the corresponding module keep exact full-body loading available to direct invocations while bounding the model-facing `use_skill` tool result. Truncation preserves both head and tail content because procedures often put critical verification or cleanup information near the end.

The CLI no longer eagerly scans the complete skill catalog during ordinary startup. `/skills` loads descriptors on demand, while the agent discovers skills only when the skill tools are registered. No network prefetch is added, preserving the Termux/mobile-data constraint.

## 1.17.0 Phase 10 — pure skill registry support

Phase 10 adds a declarative skill distribution layer that is deliberately separate from the executable plugin marketplace. the corresponding module owns registry transport, validation, caching, trust approval, revocations, installation, and installed-state verification. The public `SkillRegistryProvider` interface keeps transport independent from the plugin subsystem and lets tests inject deterministic providers.

The registry accepts the current the skill registry array-root `registry.json` shape as well as an object with a `skills` array. Every entry requires a namespace-qualified ID, description, semver-like version, trust tier, HTTPS source, and SHA-256 content digest. Relative sources and revocation URLs resolve from the registry URL. Remote reads are bounded and timed, and the final redirected response URL is revalidated.

Pure skill state is isolated under `~/.termagent/skill-registries/`. Registry caches and installed skills use atomic writes and home-directory containment checks. Installed records are accepted by the catalog only when the recorded path equals the derived `<registry>/<skill>/<version>/SKILL.md` path and realpath containment succeeds. Cached or installed `SKILL.md` content is checked for size, exact frontmatter name/version identity, and the published digest. Markdown text is not statically pattern-scanned; explicit trust, revocation, path, identity, and integrity checks remain.

Registry metadata uses last-known-good caching. A failed registry refresh can return cached metadata while marking it stale; installation refuses stale metadata unless the caller explicitly supplies `allowStale`. Revocations are cached separately. Fresh cached revocations can survive a temporary fetch failure, while the absence of a known-good list causes non-404 revocation-fetch failures to fail closed.

Trust approvals are bound to `registryId + skillId + source + version + sha256 + trust`. Any changed trust input invalidates the approval, and confirmed approval is stored only after the candidate content passes size, identity and integrity checks. Trust metadata never becomes executable permission: installing a pure registry skill modifies only pure-skill state and the shared `SkillCatalog`, not plugin enablement or plugin component registration.

The catalog merges registry skills alongside project/global/plugin skills but keeps source provenance. the corresponding module performs a live revocation check, registry-install-root containment check, regular-file validation, and digest recheck immediately before returning a registry skill body to the agent. This preserves the Phase 4 descriptor-first discovery model while adding a remote, auditable distribution source.

## 1.18.1 Phase 14H — model-aware context and durable memory continuity

Phase 14H extends the existing context budget, repository intelligence, compaction checkpoint, instruction loader, skill catalog, and file-read cache. It does not introduce a parallel memory service. The active route resolves input context and output limits independently: explicit configuration overrides provider-profile values, then provider/model metadata, then a conservative 128K fallback whose source is surfaced in `/context`. Unknown endpoints are never assumed to support the largest marketed context window. The sample configuration no longer inserts a fixed 12K cap; a pre-existing explicit `maxContextTokens` setting remains an intentional user override until removed.

Provider usage is normalized at the adapter boundary. OpenAI-compatible routes accept the standard Chat usage shape and common Responses-style aliases, including nested cached/reasoning detail fields and usage attached to a choice. Gemini reports prompt plus tool-use-prompt tokens as input, candidate plus thinking tokens as output, and retains cached-token and modality breakdowns as subsets/details; its provider total is authoritative. Anthropic reports uncached input separately from cache read/write input; streamed `message_start` and `message_delta` usage snapshots are merged right-biased, per-iteration billing counts are summed, and the final iteration's request context is kept distinct from aggregate turn billing. Cache subsets are added exactly once when calculating effective input. The CLI's `/context` command exposes latest provider usage, final-request context occupancy, tool-use-prompt counts, modality breakdowns, local estimate and drift. Each completed provider request writes a compact `session.provider.usage` durable event containing only bounded numeric usage fields and sanitized provider/model identifiers; it excludes API keys, endpoints, raw request bodies, and provider metadata. The latest valid report is restored when a session is resumed; fork switches to the child's own event history and does not inherit a usage measurement from a different branch. Conversation message projection remains unchanged. This is per-request history, not yet an aggregate analytics view. Anthropic and Gemini now expose optional provider-native input-count preflight through their existing adapters; the Agent invokes it only near the usable context threshold, compares it conservatively with the local estimate, and recounts after compaction. OpenAI-compatible routes and unsupported gateways retain local estimation. This is a native count API, not a universal local tokenizer. Complete image/audio/video request-cost and provider-specific hidden framing reconciliation remain follow-up work because the current canonical ChatMessage contract does not carry live media attachment parts. Usage from a failed stream attempt is discarded before retry so it cannot be mistaken for the successful request's accounting.

The durable JSONL replay harness uses the existing `SessionStore` projection to audit compaction/checkpoint epochs, tool-call/result pairing, repeated exploration signatures, and summary-section retention. Replay exposed a summary-fitting omission; the fitter now protects all structural headings, selects content by section priority while preserving original order, and deduplicates repeated facts. A four-cycle continuity regression verifies objective, requirements, decisions, exact file references, active Todo, verification evidence, and atomic tool-call/result groups. A synthetic 1,000-module repository fixture checks graph extraction, focus prioritization, map bounds, and warm index reuse. Historical traces still lack provider usage and complete request payloads, so they cannot prove estimator drift or a clean A/B compaction improvement. See `docs/research/PHASE14H-REPLAY-ANALYSIS.md` and `docs/phases/PHASE14H-CONTEXT-MEMORY-INSTRUCTION-LOADING.md`.

The context budget remains token-driven. `maxContextMessages` is deprecated and ignored; repository map/retrieval limits scale with model capacity while retaining separate hard caps for path counts, file counts, bytes, and prompt payload size. These are device/resource safety limits, not an artificial model-window ceiling. Provider-reported cache input tokens are counted in request occupancy. `/context` displays the sanitized selected endpoint, model/window and output sources, request estimate, usable/remaining capacity, compaction target, recent retention, component breakdown, and repository allocations.

The adaptive request estimator anchors each request to the latest durable provider-measured usage and adds the estimated delta since that measurement, with a bounded median correction scoped to provider/model/context-window. Successful micro-prune and full compaction start a new calibration epoch: the old measured baseline and rolling samples are cleared, and the first request receives a one-request prior shrunk 75% toward a neutral ratio of 1. The next valid same-route provider measurement replaces that prior. Route changes clear calibration entirely. This 75% transition is supported by two supplied single-route chronological replay datasets but remains a validation candidate pending additional provider/device evidence; replay and experiment details are recorded in `docs/research/PHASE14H-CALIBRATION-EPOCHS-2026-11-12.md`.

Normal compaction targets 90% of usable capacity to leave room for request growth and estimation uncertainty. Explicit provider context-overflow recovery uses a 72% target and retries only once. These policies remain subject to physical Termux/provider validation; an application preflight guard is not evidence of a provider-side overflow rejection.


Staged micro-pruning is selective and operates only on the active prompt projection. It requires an older completed successful result, a registry declaration of both `risk: 'read'` and `readOnly: true`, and a valid durable `tool-output://<sha256>` reference. Shell/write outputs, failure/deferred/interrupted results, recent turns, and results that are not archived are retained verbatim. The replacement marker preserves tool/call identity and the full-output reference; the persisted SessionStore event and ToolOutputStore content are not deleted. Reapplying micro-pruning is idempotent.

Context checkpoint state now restores bounded file-read coverage into the new per-turn `FileReadStateCache`. The restore path validates workspace/scope containment (including realpaths), file size and metadata, SHA-256 content identity, total line count, and resource budgets while streaming large files rather than loading them wholesale. Only previously read complete ranges are rehydrated, and prompt evidence is separately capped. Read coverage remains an optimization hint, never an authorization or correctness substitute.

Hierarchical instructions continue to use the existing loader: global and ancestor instructions load at startup, nested instructions load only for relevant touched paths, and saved paths are revalidated against allowed roots on restoration. Loaded skills remain progressive-disclosure content; the prompt budget now explicitly allocates for a restored skill body even when no new explicit skill invocation is present. Skill IDs and digests are checked before restoration so changed content does not silently inherit stale instructions.

Upstream adaptation: OpenCode's session compaction implementation informed staged history reduction, preserving a recent verbatim tail, structured work-state summaries, and the distinction between compacted prose and machine-owned state. OpenClaude's context compaction/restore path informed retaining the actual loaded skill instructions across compaction. LaudaCode's bounded AGENTS.md and descriptor-first skill behavior reinforced small, progressive instruction loading. TermAgent keeps its own state schema, checkpoint log, daemon ownership and mobile safety budgets.

## 1.18.0 Phase 11 — release hardening and migration

Phase 11 closes the extension rollout with a non-destructive adoption layer, structured diagnostics, authoring references, and a full lifecycle fixture. the corresponding module normalizes legacy project and global config aliases into canonical `plugins` and `skillPaths`, records observed legacy roots and executable plugin files, creates a pre-migration config backup before changing a file, and persists idempotent migration records atomically in `~/.termagent/migrations.json`. Existing `.termagent/skills`, `.claude/skills`, and `.termagent/plugins` content stays in place and remains supported by the compatibility loaders.

the corresponding module resolves configured skill roots through the effective `loadConfig()` result, so migrated project or global `skillPaths` participate in normal descriptor-first discovery without a second configuration parser. Disabled marketplace plugins are excluded from plugin-skill discovery while their installed files remain intact for re-enable/update operations.

the corresponding module reports structured health checks grouped into environment, configuration, migration, marketplaces, plugins, skills, and storage. It does not refresh remote marketplaces or registries. `termagent --doctor --json` serializes the same report for external automation, while `/doctor --json` exposes it inside the interactive CLI. Invalid migration state is surfaced as a diagnostic error instead of aborting the diagnostic process.

Authoring guidance lives in `docs/AUTHORING-PLUGINS.md` and `docs/AUTHORING-SKILLS.md`, with declarative reference fixtures under `docs/examples/`. The plugin example contains only a manifest, Markdown command, and Markdown skill; the pure-skill example contains only `SKILL.md` content and no executable surface.

The Phase 11 E2E fixture exercises the complete marketplace/plugin/skill lifecycle in isolated temporary state. It verifies that updates become visible only after a successful replacement, disabling removes plugin skills from the catalog and invocation path, and removal clears installed plugin state. Release packaging is independently extracted and smoke-tested so workspace-only assumptions cannot mask missing or stale `dist` output.
## Phase 13N-H — Checkpoint and branch state model

Checkpoint state is a durable projection over the authoritative session log, not a copy of terminal render state. A checkpoint captures an immutable conversation projection and a workspace snapshot reference. Restore is represented by a durable `checkpoint.restore` event; session reconstruction ignores pre-restore active history and stale context checkpoints. Branching creates a new session linked to the checkpoint and copies semantic conversation state only. Workspace restoration is explicit for branching and implicit for direct restore.

Checkpoint snapshots participate in snapshot retention so ordinary turn cleanup cannot invalidate an advertised checkpoint. Legacy metadata-only checkpoints remain listable for compatibility but are rejected for restore/branch because message and workspace state cannot be reconstructed safely.

## Phase 13N-I — Semantic UI, visual system, motion and exploration HUD

The terminal renderer exposes one semantic presentation layer between runtime/session state and ANSI painting. Picker/completion rows, themes, banners, effects, exploration state, and hit targets carry structured data first; rendering is a projection of that data. `HitTargetRegistry` records coordinate geometry and activation policy during rendering, while `TranscriptRenderCache` reuses stable entry layouts with explicit revision invalidation. Render caches and hit targets remain presentation-only and never become session truth.

Themes use grouped `ThemeTokens` plus banner and motion metadata. User/project theme files are validated and merged without overwriting built-in identifiers, and visual preview changes remain transient until committed. Multiple banner compositions are width-aware and ambient effects are constrained to the banner band. Full/reduced/off motion controls whether decorative animation runs, and the renderer schedules a timer only while actual motion is needed.

The Exploring HUD is derived from existing `ExplorationStateSnapshot` and `ExplorationTelemetrySnapshot`; it does not create a second coverage or discovery store. Disjoint coverage is preserved as disjoint evidence instead of being flattened into a misleading range. This is deliberate preparation for Phase 14, where the same semantic state can be projected into a Web View.

### Text-encoded tool-call protocol boundary

Providers may encode tool requests inside streamed text instead of emitting native tool-call events. TermAgent treats that text as a provider protocol, not as assistant prose. `XmlToolCallStreamParser` runs before `Agent` calls the transcript `onText` sink and splits the input into two semantic outputs: visible assistant text and recovered `ToolCall` values.

The parser uses incremental, bounded state so partial `<tool_call>`, `<function=...>`, parameter, and closing tags remain buffered across arbitrary stream chunk boundaries. Resolved calls are checked against the live `ToolDefinition` registry, then appended to the same semantic call collection as provider-native calls. The parser never executes tools and never bypasses `PermissionGate`; all calls continue through the existing lifecycle, loop guard, tool registry, result persistence, and UI projection.

Finish-time reconciliation can promote an otherwise unambiguous incomplete frame, while unknown tools, malformed structures, fenced examples, and unrecognized XML-like prose stay out of the execution path. The transcript renderer therefore has no special XML-hiding responsibility because internal protocol markup never reaches it.

```text
provider stream
     |
     v
text/native normalization
     |
     +--> assistant text --------------------+
     |                                       |
     +--> semantic ToolCall -----------------+--> Agent lifecycle
                                                 |
                                      ToolRegistry + PermissionGate
                                                 |
                                      durable tool.call / result events
                                                 |
                                      Terminal / future Web projections
```

## Future Web View / multi-client presentation architecture

Web View is a planned first-class client surface. It is not a second UI implementation of the terminal and must not be built by mirroring rendered ANSI output. The source of truth is the semantic runtime/session state and event stream; TerminalUI and Web View are independent projections of that state. The protocol remains presentation-independent for possible future hosts, but VS Code integration is not an active milestone.

### Accepted runtime ownership decision — single daemon (Option A, 2026-11-01)

The project owner selected one long-lived TermAgent runtime daemon. This decision is recorded in accepted ADR-019. The daemon owns the Agent loop, providers, ToolRegistry, PermissionGate waiters, SessionStore writes, TaskManager workers, active turn controllers and runtime event publisher. The terminal UI and browser Web View are clients of that daemon; they do not each construct a competing Agent for the same session. Future Telegram adapters are also daemon-owned clients/transports and never create a second agent engine.

```text
                    TERMAGENT DAEMON (single owner)
 +-------------------------------------------------------------------+
 | Agent / ProviderRouter / ToolRegistry / PermissionGate             |
 | SessionStore / CommandLedger / TaskManager / active controllers    |
 | SessionEventBus / interaction services / runtime scheduler        |
 | NotificationService + outbox (planned Phase 17)                    |
 +------------------------------+------------------------------------+
                                |
                  canonical commands + event stream
              +-----------------+------------------+
              |                 |                  |
        HTTP + SSE        local IPC adapter    Telegram adapter
          Browser          Terminal client     (planned Phase 17)
```

The daemon enforces an exclusive owner lock/lease with process identity and stale-owner recovery. A second runtime startup must attach to the existing daemon or fail clearly; it must not open another live writer against the same sessions. Durable JSONL events and monotonic sequence cursors remain truth. The in-daemon EventBus is only a wakeup mechanism; a client reconnect reconciles from the last durable cursor/snapshot. Cross-process event brokers are not required for the selected one-daemon topology and remain deferred unless multi-daemon operation is explicitly approved.

The legacy standalone terminal workflow must remain supported, but a session must have exactly one active runtime owner. The local CLI's shared-runtime mode should connect through the canonical client/command contract, not a second Agent/PermissionGate/TaskManager. A local transport such as a Unix domain socket is allowed if it reuses the same versioned command and event schemas; HTTP/SSE remains the browser and remote-client contract.


#### Phase 14F.1 owner implementation state

`src/server/daemon-owner.ts` now implements the first owner-boundary slice. A canonical workspace path maps to a private owner record; both `server/index.ts:serve()` and the standalone `cli/repl.ts:start()` acquire it before creating runtime state. The lock records a random owner/token identity, PID, Linux process-start identity when available, mode and start time. A separate atomic metadata record tracks starting/ready/stopping state, heartbeat and the server endpoint. POSIX modes are `0700` for the daemon state directory and `0600` for lock/metadata files. Stale reclaim uses a short recovery guard and revalidates the recorded token; release also compares the token before deleting the owner. `/health` returns only the safe public projection, and `readDaemonOwner()` filters out stale process records.

After an owner lease is acquired, startup scans sessions for that workspace. Pending permissions and questions are durably cancelled as orphaned, and unmatched started turns become `interrupted`; no synthetic success or automatic workspace rollback is created. The new durable `session.turn.interrupted` kind lets event consumers refresh their projections. The owner guard currently makes a competing standalone terminal or server invocation fail clearly. The TUI is not yet attached as a daemon client, so simultaneous terminal/browser runtime sharing is not claimed until the next 14F implementation slice. See `docs/phases/PHASE14F1-DAEMON-OWNERSHIP.md` and `docs/research/PHASE14F-UPSTREAM-DAEMON-OWNER-ADAPTATION.md`.

### Future owner notifications and Telegram companion (planned Phase 17)

Notifications are a runtime service, not a free-form platform API exposed to every model call. Canonical run/task/permission/runtime events create bounded notification intents. A durable outbox owns destination, deduplication, retry state, redaction, quiet hours and rate limits. Telegram is the first planned adapter and initially targets one explicitly paired private owner chat. The Telegram adapter uses the Bot API and maps any future inbound control messages into canonical daemon commands; it never owns sessions or permissions. See `docs/decisions/ADR-021-runtime-notifications-telegram-companion.md` and the Hermes research report.

### Core principle

```text
                         TermAgent Runtime
                               |
               +---------------+---------------+
               |                               |
        Durable session events          Live runtime events
               |                               |
               +---------------+---------------+
                               |
                        Client event model
                    /           |           \\
                   /            |            \\
              Terminal       Browser       Future hosts
              renderer        renderer       (deferred)
                   |             |             |
                   +-------------+-------------+
                                 |
                         semantic commands
                                 |
                         Interaction Gateway
                                 |
              +------------------+------------------+
              |                  |                  |
          prompt/send       permission         question
          steer/queue       decision            answer
          abort/resume      tool approval       response
```

The single daemon runtime is authoritative. A client never becomes a competing agent runner merely because it can display or control a session. Terminal and browser actions therefore converge on the same command handlers and durable state transitions.

### Canonical session/runtime events

The future public protocol should expose a versioned, renderer-neutral event envelope:

```text
EventEnvelope {
  version
  eventId
  sessionId
  sequence        // durable monotonic cursor where applicable
  timestamp
  kind            // session | tool | task | permission | question | ui | runtime
  durable         // replayable or live-only
  payload
}
```

Durable events include, at minimum, user prompts accepted into the session, assistant text/reasoning/tool-call/result events, permission requests and decisions, question requests and answers, Todo/task state changes, session lifecycle transitions, compaction state changes, and mutation/diff metadata required for faithful reconstruction of the current session view. High-frequency token/activity/connection events may remain live-only.

The transport must preserve the distinction between replayable session history and live-only activity. A reconnecting client can rebuild authoritative state from durable events and a cursor, then resume live activity. This follows the useful separation already present in the implementation session-event design, where durable session events are exposed as a replayable SSE stream while instance-wide live events are a distinct non-replay stream.

### Canonical interaction commands

Client actions that change runtime state use a versioned command model rather than client-specific HTTP handlers:

```text
CommandEnvelope {
  version
  commandId       // idempotency key
  clientId
  sessionId
  expectedSequence? / expectedRevision?
  kind
  payload
}
```

Required command families include:

- prompt submission, steer, queue, resume, abort/cancel;
- permission decisions, including once/always/deny semantics;
- question answers, multi-select answers, custom answers, reject/cancel;
- task controls and explicit result retrieval;
- future client-neutral session commands such as fork, rename, compact, or model/agent selection where those become public runtime operations.

Purely visual actions such as scroll position, collapsed panels, selected tabs, and browser window geometry remain client-local unless explicitly promoted to shared session state.

### Two-way mirror semantics

The Web View is a live mirror of the same session, not a copy of the terminal transcript. When the runtime emits a permission request or question, every connected client receives the same semantic request. The first valid decision is applied by the authoritative runtime, persisted, and then emitted as the resulting state transition so every other client converges on the same state.

This requires deterministic concurrency semantics:

```text
web clicks Approve -----\\
                         > Interaction Gateway -> one durable decision
terminal clicks Deny ---/                               |
                                                        v
                                              Permission.Resolved event
                                                        |
                                      +-----------------+-----------------+
                                      |                                   |
                                  terminal                              web
                                  updates                             updates
```

Commands must therefore be idempotent and, where appropriate, guarded by an expected state/revision so stale clients cannot silently overwrite a newer decision. Duplicate command delivery must settle to the same durable result instead of executing the underlying side effect twice.

### Rendering contract

The semantic event/state model must be rich enough to represent all important terminal surfaces without prescribing their visual geometry:

```text
transcript
assistant response + streaming state
reasoning
activity / current operation
file reads and search results
shell/task execution
Todo state
inline diffs and diff inspection
permission requests
question requests
errors / completion state
session metadata / agent / model
plugin/MCP/skill activity and provenance
```

TerminalUI continues to own ANSI/VT layout, raw input, picker geometry, and terminal-specific focus. Web View may render the same semantics using richer cards, panels, syntax highlighting, diff views, file trees, progress indicators, and responsive layouts. A future host may reuse that browser-grade presentation through the same runtime protocol; VS Code work is deferred indefinitely.

### Shell lifecycle semantics

The `bash` tool is a one-shot managed-shell boundary backed by `TaskManager`; persistent work should use the durable background task path. The shell runner treats an explicit, unquoted `&` as intentional child-process lifetime syntax. When the shell leader exits successfully while such a child remains in the same process group, the runner records `backgroundChildrenPreserved` and does not classify that child as an orphan to clean up.

This distinction is deliberately separate from cancellation, timeout, output-limit, and stdin-timeout handling. Those termination paths still signal the managed process group so a command cannot escape cleanup merely by containing shell syntax. An `EADDRINUSE` result is represented as shell metadata so clients can reason about endpoint ownership without scraping human-readable terminal output.

Loop-safety semantics are likewise separated: exact repeated-call protection is keyed by tool identity plus input, while semantic no-progress detection is reserved for exploration/state-reasoning rounds. Operational shell/write rounds reset the semantic stagnation streak rather than being counted as repository-evidence rounds.

### API and transport requirements

The existing HTTP/SSE layer is therefore an architectural seam, not merely a terminal-adjacent convenience API. Future work should keep the following separations explicit:

```text
Runtime domain logic
        |
        +-- Session/Event model
        +-- Interaction command model
        +-- Authorization / PermissionGate
        +-- TaskManager
        +-- ToolRegistry
        |
        +-- Transport adapters
             +-- local HTTP + SSE
             +-- local IPC adapter (optional terminal transport)
             +-- future WebSocket (deferred)
        |
        +-- Client adapters
             +-- terminal
             +-- browser Web View
             +-- Telegram adapter / notifications (planned Phase 17)
```

No business logic should depend on Express-like request objects, browser APIs, DOM state, ANSI escape sequences, or a particular client. This keeps the same runtime usable from Termux, a local browser tab, a remote browser client, and an IDE integration.

### Connection and recovery

Each client maintains:

```text
connectionId
clientId
sessionId
lastDurableSequence
subscriptions
local UI state
```

The durable event cursor is the recovery primitive. On reconnect, the client requests events after its last durable sequence, reconciles any authoritative session snapshot/state needed by the protocol, and resumes live events. High-frequency live activity is not required to be perfectly replayable; durable state is.

The protocol should support heartbeats, explicit connection state, server-side session validation, bounded event payloads, and clear behavior when a client disconnects during a pending question/permission interaction.

### Security boundary

Local Web View may bind to a local interface by default, while remote access must be an explicit configuration choice. Authentication/authorization, origin checks, CSRF protection for browser-mediated state-changing requests, session scoping, and command idempotency belong in the transport/control plane. Browser code must never receive credentials or internal permission secrets that are unnecessary for presentation.

Any future editor integration should use the same authenticated local/runtime contract rather than creating a privileged second execution path in an extension.

### Future editor integration (deferred; no active Phase 15 work)

The intended path is:

```text
TermAgent runtime
       |
       +-- HTTP/SSE protocol
               |
        VS Code extension
               |
        VS Code Webview panel
               |
     browser-style TermAgent UI
```

A future editor host may provide launch/attach, workspace/session discovery, authentication to the local TermAgent instance, notifications, and panel lifecycle. It must not reimplement agent execution, permissions, tasks, or tool semantics.

### Web View implementation blueprint

The Web View design plan for Web View is documented in `docs/research/WEB-VIEW-RESEARCH.md` and is treated as part of the architecture contract. The first production seam is HTTP command submission plus a durable SSE event stream; WebSocket remains an optional transport over the same protocol.

The Phase 14B baseline used a 250ms JSONL polling loop and request-local question completion. Later Phase 14C/14E work moved interaction state into the durable SessionStore and canonical command ledger; Phase 14F.1 added exclusive daemon ownership. Phase 14F.2 now tails durable JSONL from the last sequence with local EventBus wakeups plus a bounded one-second fallback poll, handles SSE response backpressure, and emits explicit transient-gap frames that trigger snapshot reconciliation. The remaining multi-client gap is terminal attachment to the daemon, not a second browser event publisher.

The `SessionStore` remains append-only JSONL durable truth, and Phase 14A now persists an authoritative monotonic durable sequence in every newly appended event. Legacy records may be assigned a compatibility sequence during migration/read projection, but new public replay semantics must not depend on array offsets. Phase 14B will build the runtime publisher/subscriber around this sequence.

The implementation boundary is:

```text
src/session       durable truth + sequence + replay
       |
src/interaction  commands + pending requests + idempotency
       |
src/protocol     versioned command/event schemas
       |
src/server      HTTP/SSE/future WS transport adapters
       |
src/client      dependency-free protocol client
       |
  +----+----------------+
  |                     |
src/cli              web/ / future hosts
ANSI renderer        independent projections
```

A permission/question answer is a command that resolves authoritative request state. The resulting durable event is what every renderer observes. A repeated command is idempotently settled; a stale command is rejected or reported as already resolved rather than executing the underlying side effect twice.

For browser authentication, the protocol should support authenticated fetch-based SSE rather than depending on the browser `EventSource` API when custom authorization headers are required. Browser pairing/session credentials must remain scoped and revocable, and provider credentials must never enter browser presentation state.

The Web View application itself belongs outside the Node runtime source tree. `web/` may use an independent frontend toolchain or framework without adding those dependencies to the TermAgent runtime package. A future VS Code extension, if the roadmap is reopened, belongs under `extensions/vscode/` and communicates through the extension-host message API rather than allowing a Webview to own privileged runtime access.

### Phase 14A implementation state

Phase 14A is implemented in the current runtime. the corresponding module owns durable sequence assignment and replay-compatible event metadata; the corresponding module owns the renderer-neutral command/event contract; and the corresponding module owns command admission/idempotency semantics. Permission and question requests are reconstructed from the durable session event log, so their pending/resolved state is not tied to an HTTP request lifetime.

The implementation uses the existing JSONL store plus a cross-process session-state lease to serialize sequence assignment and append the sequence metadata in the same durable event record. This is intentionally a pre-event-bus implementation. Phase 14B will replace polling with a runtime-owned publisher/subscriber boundary and race-free replay-then-tail delivery without moving durable truth out of `SessionStore`.

Legacy session records without sequence metadata are mapped to compatibility cursors during read/migration paths. New writes always persist `eventId`, protocol version, category, kind, durable marker, and sequence in the stored event. Live-only protocol frames carry `sequence: null` and are never persisted as durable session events.

Command admission is deterministic for duplicate delivery: the same client/session/command identifier with the same semantic fingerprint returns the previous receipt, while reuse with different semantics is rejected. Expected sequence/revision checks prevent stale clients from silently overwriting newer state. Permission/question resolution is first-writer-wins and persisted as the resulting durable state transition.

### Multi-client correctness invariants

The following invariants are mandatory before Web View is considered production-ready:

```text
1. One authoritative runtime state.
2. One canonical command vocabulary.
3. One canonical event vocabulary.
4. Durable events have monotonic replay cursors.
5. Live deltas never become durable truth.
6. Duplicate commands are idempotent where retry is possible.
7. Stale/concurrent decisions converge deterministically.
8. Replay + live tail has no event-loss race.
9. Terminal/Web/future hosts never execute agent tools independently.
10. Reconnect reconstructs state from durable truth.
```

### Future editor-host posture (deferred indefinitely)

If an editor integration is reopened in the future, it should use the canonical client/protocol and daemon APIs. A host may offer native chat or a custom Webview, but must remain a client and privileged bridge rather than own a second Agent runtime. No VS Code extension implementation or maintenance is scheduled in the active roadmap.

### ExplorationState and read-coverage projection

Phase 13M-P2 introduces a derived exploration projection in the corresponding module. It consumes structured evidence already produced by the authoritative `FileReadStateCache` instead of creating a second read cache.

`FileReadStateCache` remains responsible for file freshness, cached text segments, read requests, and the complete/fresh evidence required by mutation safety. `ExplorationState` answers a different question: what useful repository evidence has this agent already observed? It tracks bounded discovered-file paths, per-file line coverage, search signatures, symbols, file-version identity, recent observations, and a meaningful-progress revision.

The projection is checkpointed with the existing context-machine state and restored into a fresh runtime object. It is explicitly **derived/reconstructible**, so it never replaces `SessionStore` durable truth. A changed file version invalidates its previous exploration coverage. A read whose requested range is already fully covered reports zero new coverage, while a read that extends coverage reports only the newly observed ranges. Search metadata similarly records novelty without retaining arbitrary tool output.

This separation is important for later semantic no-progress detection: P3 can consume the same structured progress evidence without depending on rendered text, managed `tool-output://` references, or ephemeral call IDs.

### SemanticProgressState and cumulative no-progress detection

Phase 13M-P3 introduces the corresponding module as the single semantic projection consumed by the agent loop guard. It deliberately sits above individual tool-call outputs. The projection combines exploration coverage/discovery, Todo state, successful mutation evidence, task lifecycle state, and autonomous workflow state, then canonicalizes and hashes that semantic projection.

The projection excludes transport and renderer plumbing that can change without repository progress: tool-output references, output paths, call IDs, turn IDs, timestamps, generated Todo/task identifiers, workflow repeat counters, and other execution bookkeeping. Task state is grouped internally by the observed task identity, but the identity itself is not fingerprinted. This means a restarted or retried task with a new generated ID does not look like progress unless its meaningful state changes.

Search novelty is also semantic rather than purely syntactic. The persisted exploration search signature remains useful for cache/observation identity, but the P3 fingerprint collapses equivalent searches using their kind, query/path, discovered files, and discovered symbols. Thus changing an irrelevant argument such as a probe or output limit cannot manufacture progress when the repository evidence is unchanged. Reads use the restored `ExplorationState` coverage as the authority when a fresh per-run `FileReadStateCache` is recreated, preventing cross-turn rereads from appearing novel merely because the cache process-local state was lost.

The detector runs after each provider/tool round, not only inside one provider message. The cumulative projection is checkpoint-restored with `ExplorationState`, so semantic history survives compaction and later Agent runs. A fingerprint change indicates meaningful state evolution; an unchanged fingerprint feeds the existing semantic loop guard. The existing raw repeat and read-only guards remain complementary safety mechanisms rather than sources of semantic truth.

### Exploration routing and agent guidance

Phase 13M-P5 adds the corresponding module as the routing/guidance layer for repository exploration. It does not replace `repo_map`, `glob`, `grep`, `read_file`, or the existing task system. Instead, it classifies the user's exploration intent and gives the model an adaptive tool preference: structural requests may start with `repo_map`, file-pattern requests may start with `glob`, symbol/content requests may start with `grep`, and requests naming concrete files may start directly with `read_file`.

The guidance explicitly rejects a ceremonial `repo_map → glob → grep → read` sequence. It tells the agent to continue from uncovered ranges, follow search continuation metadata, parallelize independent inspection calls when safe, and switch strategy when an action produces no new evidence. Thoroughness is qualitative (`quick`, `medium`, `very-thorough`) rather than a fixed call-count target.

When the active tool set exposes `task`, `background_agent`, or `parallel_agents`, build-mode guidance permits a bounded specialized subagent for broad independent exploration and tells the parent not to duplicate that work. Explore mode itself remains read-only because its active tool set does not expose write/shell capabilities.

The actual user prompt is passed into Explore-mode guidance so routing reflects the task being investigated, not merely project-level instructions. This keeps exploration intent separate from generic repository instructions and preserves P6's future semantic-efficiency telemetry boundary.

### Exploration efficiency telemetry

Phase 13M-P6 adds the corresponding module as runtime-derived diagnostic state. It consumes the existing `ExplorationObservation` evidence and the P4 semantic exploration-action identity instead of inspecting rendered tool output. Counters cover tool calls, useful calls, semantically repeated calls, overlapping reads, cumulative new files, newly covered range segments, novel searches, tool-bearing rounds, no-progress rounds, and categorized termination reason.

Telemetry is deliberately not persisted as session truth. The Agent exposes an internal `onExplorationTelemetry` callback so tests and runtime diagnostics can observe snapshots without adding another durable event family. Tool attempts are counted at settlement so constrained/rejected actions count once and final assistant-only response rounds do not become fake exploration no-progress rounds.

The 33-call `crypto.py` regression is represented as a deterministic potential-call fixture and is verified to stop on semantic no-progress before exhausting that workload. A separate forty-read regression demonstrates that legitimate long exploration is not capped by a historical call count. Future adaptive routing may consume these metrics, but the metrics themselves are never a termination threshold.

### Client/runtime protocol preparation

Phase 13M-P7 defines the transport-neutral contract in the corresponding module. The protocol package contains the versioned `EventEnvelope` and `CommandEnvelope`, known durable/live event classification, durable sequence helpers, command idempotency/fingerprint semantics, compare-and-set guards, wire-level permission/question request state, first-writer-wins resolution semantics, and reconnect/reconciliation models. It is deliberately lower-level than HTTP/SSE/WebSocket and imports no presentation or transport APIs.

Durable events carry a positive monotonic `sequence`; sequence `0` is a cursor only. Live-only events carry no durable sequence and can never advance recovery state. The sequence is an independent runtime value and must not be derived from JSONL array indexes. Known event kinds are classified centrally, while unknown future kinds remain extensible only when their durability is explicitly declared.

Command idempotency is scoped to `sessionId + clientId + commandId`. A canonical command fingerprint covers meaningful command content so a retry with the same key can be replayed deterministically, while reusing the same key for different semantics can be rejected as an idempotency conflict. `expectedSequence`/`expectedRevision` provide stale-client guards for concurrency-sensitive commands.

Permission and question request models in the corresponding module are wire contracts only. The authoritative mutable request state remains reserved for the corresponding module. `firstWriterWins()` freezes the required semantic rule: a pending request accepts exactly one valid resolution; subsequent concurrent or duplicate resolutions become deterministic `already-resolved` results and cannot overwrite the winner.

Reconnect uses the client's `lastDurableSequence` plus an optional known revision. The contract supports either durable replay from that cursor or authoritative snapshot reconciliation followed by replay when the cursor/revision is no longer sufficient. P7 does not yet persist sequences, replace polling SSE, or implement replay/tail; those responsibilities remain Phase 14 runtime work.

### Current architecture gaps reserved for Web View

The following are known future changes rather than accidental omissions:

- public durable session sequence numbers;
- runtime event bus and replay/tail synchronization;
- canonical command admission/idempotency;
- durable pending permission/question state;
- stable protocol schemas under the corresponding module;
- client-neutral interaction service under the corresponding module;
- a fuller public client SDK;
- browser `web/` application;
- VS Code extension under `extensions/vscode`.

### Agent exploration intervention policy

The semantic exploration state from P2/P3 is now coupled to an intervention ladder in `ToolLoopGuard`, rather than using a hard stop as the first response to semantic churn.

```text
semantic no-progress
        |
        +--> 1: nudge -> change strategy
        |
        +--> 2: constrain redundant exploration action
        |
        +--> 3: stop exploration with bounded evidence
```

The default ladder is 1 / 2 / 3 consecutive no-progress rounds and is independently configurable for specialized agents, with a hard maximum of 12 semantic stop rounds. Constrained exploration identities intentionally ignore cosmetic probe/output arguments while preserving meaningful path, range, query, and selector differences.

The intervention message is derived/live context, not durable session truth. A meaningful semantic progress change clears prior constrained actions. The final exploration-stop notice is supplied to the model together with the existing loop-safety reason so the model can summarize what was actually established without making additional tool calls.

### Architectural rule

**Never mirror ANSI output into Web View. Mirror semantic state/events into multiple renderers.**

That single rule prevents the future Web View and VS Code client from becoming reverse-engineering projects. It also preserves the Phase 12 frozen terminal UI while allowing the browser/IDE presentation to evolve independently.

## Phase 13 completion gate

Phase 13 P1-P7 implementation work exists, but the 13M end-to-end rollout gate is reopened pending pre-execution semantic read hardening. The current verification contract and reopened status are recorded in `docs/research/PHASE13M-HARDENING-REVALIDATION.md`. Canonical tool identity, derived exploration coverage, cumulative semantic progress, intervention, adaptive routing, efficiency telemetry, and renderer-neutral protocol preparation remain implemented components, but they are not treated as a closed stable baseline until the production Build-mode exploration regression is fixed and reverified.

The rollout gate intentionally used isolated test-file execution because the default Node multi-file test runner can retain process-level handles across a large aggregate run even when every individual test file passes. This is a verification-harness behavior, not a production runtime contract. The production package remains zero-runtime-dependency and no native binary artifacts were found in `dist`. Physical ARMv7/Termux execution was not available on the x86_64 verification host and is explicitly documented rather than claimed.

Phase 14 must start from the P7 protocol contract and the Web View blueprint already recorded in this architecture. No browser implementation is implied by completion of Phase 13.

## Phase 13N-E — LSP diagnostic verification state

Status: `[verified]` at the diagnostic-state/evidence-contract level.

the corresponding module provides a reusable asynchronous diagnostic tracker rather than a second LSP process manager. A diagnostic run moves through `unknown → running → provisional → clean/failed/timed_out/cancelled` as evidence arrives. Every `textDocument/publishDiagnostics` publication replaces the bounded current set for that file and resets the quiescence window. An empty publication is not allowed to settle immediately; it requires both the configured quiet window and the minimum empty-result settle time. The caller wait window is separate from the diagnostic lifecycle budget: a caller that stops waiting receives a live `running`/`provisional` snapshot and does not mark the tracked run timed out. The default caller wait is 1.5 seconds; the default no-publication lifecycle budget is 30 seconds. A lifecycle `timed_out` snapshot can be reopened by a later publication for the still-current document version; explicit document cancellation remains terminal. Error-severity diagnostics settle as `failed`; warning/info/hint-only diagnostics can settle as `clean` once quiescent.

The tracker deliberately treats publication timing, publication count, and other lifecycle churn as non-semantic. Its semantic fingerprint contains the server/file identity, settled/provisional state, and bounded diagnostic content. `EvidenceLedger` stores bounded LSP verification state, and lifecycle records carrying `metadata.lspDiagnostics` are normalized automatically. Only terminal LSP states contribute to `ExplorationState` semantic verification facts, so a provisional zero-diagnostic publication cannot manufacture exploration progress.

This phase uses asynchronous diagnostic coalescing and explicit uncertainty. It intentionally remains separate from language-server process/session ownership. Phase 16A.1 adds the provider-neutral stdio process manager in `src/lsp/`; Phase 16A.2 adds document synchronization and forwards validated `publishDiagnostics` into this tracker without replacing it. Phase 16A.3 adds capability-gated definition, reference, document-symbol and workspace-symbol queries; repository retrieval fusion and additional semantic queries remain later Phase 16A increments.

## Phase 16A.1 — LSP process and transport ownership

`src/lsp/json-rpc.ts` owns the LSP stdio `Content-Length` transport and bounded JSON-RPC request correlation. It must not reuse the MCP newline-delimited JSON framing. `src/lsp/server.ts` owns one language-server child process, initialize/capability negotiation, request/notification handlers, bounded stderr, shutdown, timeouts and opt-in restart. `src/lsp/manager.ts` owns explicit workspace-scoped registration and extension routing.

Registration is inert: opening a workspace or parsing an untrusted project must not start a configured executable. A trusted configuration/runtime layer must explicitly register and start a server. Child processes use `shell:false`; inherited credential-like environment variables are scrubbed, and a server receives additional secrets only through its explicit per-server environment map. POSIX servers run in a detached process group so termination also reaps forked workers; Windows currently guarantees direct-child termination only. This is not an OS sandbox: a started language server runs with TermAgent's user permissions.

The process manager and `LspDiagnosticTracker` have different owners. `src/lsp/` owns process/protocol lifecycle; `src/context/lsp-diagnostics.ts` owns asynchronous semantic diagnostic verification. Phase 16A.1 does not synchronize documents; Phase 16A.2 adds that integration without replacing either owner.

## Phase 16A.2 — LSP document synchronization and diagnostics

`src/lsp/documents.ts` owns workspace-scoped document identity and lifecycle notifications. It serializes operations per canonical file URI, sends `didOpen`/full-text `didChange`/supported `didSave`/`didClose`, tracks monotonic document versions and server process generations, validates workspace realpath containment, and routes `publishDiagnostics` only to the current server/document generation. Versioned publications must match the current document version; unversioned LSP publications are accepted only for the active URI/server generation because the protocol provides no version comparison for them.

The coordinator feeds the existing `LspDiagnosticTracker`; it does not create a second diagnostic state machine. Existing EvidenceLedger and ExplorationState projections accept bounded per-file diagnostic reports, including one batch from `apply_patch`. `Agent.run({ lspDocuments })` is an optional caller-owned injection. After successful write/edit/apply-patch mutations carrying mutation metadata, the Agent synchronizes affected registered source files and waits at most 1.5 seconds for settled diagnostics. If the wait expires, the successful mutation result contains a `running`/`provisional` snapshot and an explicit pending reason; the tracker remains live. The coordinator's bounded fingerprint map is only a delivery cursor, not another diagnostics store: `collectDiagnosticUpdates()` advances the existing tracker and returns newly settled snapshots once, and the Agent attaches them as a system notification at the next safe provider-request boundary. Late publications therefore remain useful without blocking the write call. Without a coordinator, mutation behavior is unchanged. LSP synchronization failure never rolls back a successful file mutation; it is visible as a failed diagnostic report. Trusted server registration/configuration remains explicit and is not automatically discovered from project files.

## Phase 16A.3 — LSP navigation and symbol intelligence

`src/lsp/documents.ts` now owns capability-gated navigation requests in addition to document synchronization. It ensures the target workspace document is read as bounded UTF-8 text and synchronized to the current server generation before a position-based query. Tool inputs use 1-based line and UTF-16 character positions; the coordinator validates the position against the synchronized document and converts it to LSP's 0-based coordinates.

The coordinator supports `textDocument/definition`, `textDocument/references`, `textDocument/documentSymbol`, and `workspace/symbol`. It normalizes `Location`, `LocationLink`, `SymbolInformation`, `DocumentSymbol` and `WorkspaceSymbol` response shapes, flattens nested document symbols while retaining container names/depth, and bounds URI/name/range/result data. Workspace-symbol server startup is explicit and concurrency-bounded. Unsupported capabilities fail with a clear error; no text-search fallback is mislabeled as semantic navigation.

`src/lsp/tools.ts` supplies read-only `lsp_definition`, `lsp_references`, `lsp_document_symbols`, and `lsp_workspace_symbols` tool definitions. `builtinTools()` registers the definitions, but `Agent.buildSchemas()` exposes them only when a trusted `lspDocuments` coordinator is injected. Phase 16A.4 now injects the coordinator from the standard terminal and daemon/server runtimes whenever validated definitions exist. Tool preflight enforces project and agent `scopePaths` containment, and results are bounded. Without trusted definitions, the tools are hidden and ordinary Agent behavior is unchanged.

The focused Phase 16A.3 suite passes 47/47; actual clangd 17 host verification exercised definition, references, document symbols and workspace symbols. Retrieval fusion and physical Termux/Android acceptance remain open.

## Phase 16A.4 — trusted LSP configuration and runtime ownership

`src/lsp/config.ts` reads explicit user-level server definitions and project-level definitions only when the exact canonical workspace is present in the private user trust store. Project configuration is not parsed while untrusted. Trusted project definitions overlay global definitions by server ID; explicit disable entries remove inherited IDs. Global `lsp: false` remains a hard disable. Server commands, arguments, environment, extension mappings and initialization options pass through strict validation; a server working directory must resolve to an existing directory inside the canonical workspace root. Configuration and trust-store parent directories must not be symlinks. No built-in server catalog or automatic language-server installation is included.

`src/lsp/runtime.ts` builds one coordinator from the validated definitions. Both the standalone terminal and daemon/server runtime own this coordinator, pass it to every Agent turn, and shut it down after active turns finish. Registration stays inert; first use starts only the server responsible for the target extension. `termagent lsp status|trust|untrust` manages explicit project trust; trust changes apply after runtime restart. The trust file is user-owned, atomically written with restrictive permissions, and keyed by real workspace paths. This is a capability trust decision, not an OS sandbox: trusted language-server commands execute with TermAgent's user privileges.

The four navigation tools are available in normal terminal/server Agent sessions when validated server definitions exist. Without definitions, no coordinator is injected and those tools remain absent. Phase 16A.6 adds metadata-only durable process recovery; physical Termux/Android acceptance remains open.

## Phase 16A.5 — LSP evidence fusion with repository retrieval and verification context

The existing `LspDocumentCoordinator` exposes `retrievalEvidence(scopePaths?)`, a bounded derived projection of semantic information that has already been observed through normal LSP tool/document operations. It is deliberately not a workspace scan: repository retrieval does not start a language server, issue a workspace-symbol query, or force a document synchronization. If there is no observed LSP evidence, the existing lexical/structural retrieval path is retained.

`src/context/retrieval.ts` combines that projection with the existing `RepositoryMap`. Observed declarations can add semantic file candidates and recenter excerpts at the declaration line. A recent definition/reference observation can promote its in-workspace target files (with a smaller source-file contribution). Cached diagnostics attach only to files already selected by retrieval; they are labeled cached/advisory and prompt re-check after edits. Evidence paths are canonicalized against the repository root and rejected when they fall outside it. LSP evidence is always supplementary: it does not count as file inspection, test execution or successful verification.

The coordinator cache is `DERIVED` and runtime-local. It is bounded to 512 symbols and 32 navigation observations; diagnostic projection is bounded to 64 tracked documents and eight diagnostic details per file. Content changes and explicit close invalidate matching symbol/navigation observations, and shutdown clears the cache. A newly started diagnostic run is not presented as settled evidence. No live process handles or transient coordinator caches are serialized.

Agent LSP tool results already use the regular tool lifecycle metadata contract. `EvidenceLedger` now normalizes bounded LSP declaration/navigation/diagnostic detail into its existing snapshot and semantic fingerprint; the context machine-state renderer carries those details through checkpoint serialization/replay while explicitly distinguishing semantic candidates from actual file inspection and diagnostics from project verification. This preserves evidence for resumed reasoning without turning it into proof that a file was read or a build passed.

The terminal and daemon/server prompt retrieval paths pass the existing runtime coordinator's observed evidence into `retrieveContext`. No second index, retrieval engine, diagnostic store or permission system was introduced. Unsupported languages and runs without an LSP coordinator continue using the lexical/structural fallback.

## Phase 16A.6 — durable LSP process recovery

`src/lsp/lifecycle.ts` adds a workspace-scoped durable process journal around the existing process manager. It stores only a runtime owner identity and bounded child metadata (`serverId`, PID, process-group ID when available, Linux process-start identity, canonical working directory and start time). It never persists a `ChildProcess`, stdio stream, JSON-RPC connection, negotiated capability object, command, arguments, environment or initialization data. The current trusted configuration remains the sole source of executable definitions.

When a new workspace LSP runtime is created, it takes the existing cross-process `acquireProcessLock` for that workspace and examines prior runtime journals. A previous journal is eligible for cleanup only when its TermAgent owner is proven dead (host/PID/process-start identity). On Linux, each child is signalled only if its current `/proc` process-start identity, process-group ID, session ID and real working directory still match the private record, and the process group remains rooted in that workspace. PID reuse, inaccessible process metadata, mismatched cwd/group/session or a live owner is never signalled. Recovery uses the existing `terminateProcessGroup` helper; it does not add another process-cleanup mechanism.

A recovered runtime does not rehydrate a live process or transport. It registers the currently trusted definitions in the normal manager, remains lazy/stopped, and starts a fresh process from current configuration only on the next matching document operation. A normal shutdown removes the journal after successful process cleanup. If cleanup or journal update fails, the remaining process record is retained so a later runtime can retry after its owner exits. Multiple simultaneously active runtimes are isolated by runtime-specific journals and the existing recovery lock.

Linux (including Termux) is the supported automatic orphan-recovery path because `/proc` provides boot ID, start ticks, process group, session and cwd identity. Other platforms fail closed and do not signal a stale process when equivalent identity cannot be proven; physical Termux/Android acceptance remains outstanding. There is an unavoidable narrow interval between the OS reporting a successful spawn and the durable PID journal write; the server is journaled before LSP initialization begins, and failure to persist immediately terminates that child. The PID identity check and signal cannot be made atomic with Node's portable process APIs, so the implementation minimizes the window and never signals after a detected identity mismatch.

## Phase 13N-D — post-edit verification and EvidenceLedger

Status: `[verified]` at the focused implementation/regression level.

Post-edit verification is implemented as a configuration-driven declarative hook layered on the existing `TaskManager` + `startManagedShell()` execution path. It is opt-in (`postEditVerification.enabled`) and defaults to disabled, so enabling it is an explicit shell-execution policy choice. Successful `write_file`, `edit_file`, and `apply_patch` mutations can trigger one verification command per settled mutation batch. The result is represented with explicit settled states (`passed`, `failed`, `timeout`, `cancelled`, `no_command`) and persisted as `session.verification.completed`.

A successful automatic verification is retained as an in-run semantic result for the current mutation fingerprint. A later `verify_project` request for the same batch is served from that result unless the model explicitly sets `force=true`; a forced verification still executes through the normal tool registry. The automatic path deliberately does not synthesize a provider tool-call lifecycle record, because it is runtime-owned work; the durable verification event, system notice, workflow observation, and evidence projection carry its semantic linkage.

`EvidenceLedger` is a bounded derived projection over exploration files/searches/symbols, verification results, mutations, tasks, and workflow state. Its semantic fingerprint excludes lifecycle identifiers, task identifiers, output paths, output sizes, and output truncation flags, while preserving the actual durable semantic result. Full verification output remains in the TaskManager output artifact; the ledger retains only bounded metadata/references.

The implementation keeps `SessionStore` event history and `TaskManager` records authoritative. The ledger is rebuilt into `ContextMachineState` checkpoints and is therefore available after compaction/restart without becoming a second source of truth.

## Specialist delegation

TermAgent specialist workers use explicit, role-scoped capability contracts built around the restricted specialist roster and per-agent permission model. The runtime intersects the selected role allowlist with the parent permission-derived tool set before creating the child task, then the worker enforces the same role contract again.

Specialist roles are `general`, `researcher`, `planner`, `coder`, `reviewer`, and `tester`. Read-only roles cannot mutate files; `coder` can use file mutation tools but not arbitrary shell; `tester` can invoke `verify_project` but not arbitrary shell. Child scopes inherit the parent's declared workspace scope when no narrower scope is supplied.

Task linkage stores `parentTaskId`, `delegationDepth`, `specialistRole`, permission policy, workspace scope, and estimated token usage. Parent cancellation recursively cancels tracked descendants. Central concurrency and depth limits prevent unbounded delegation even when tasks are created through different entry points.


### Semantic loop-safety boundary

TermAgent keeps execution bookkeeping separate from semantic progress. Shell/task metadata such as `taskId` identifies a runtime task but does not itself mean the agent changed repository state, advanced a todo state, or produced exploration evidence. The semantic no-progress detector therefore only activates from true semantic metadata (`mutation`, `todo`), workflow state, or exploration observations. This prevents ordinary verification commands from being mistaken for repeated semantic exploration just because their durable task records contain stable bookkeeping fields.

## Phase 14B — Session event streaming

The server exposes durable session events through a runtime-owned `SessionEventBus` plus `SessionStore` durable sequence reads. The bus is a bounded wakeup mechanism, not an event store: subscribers register before historical replay, durable commits mark the session dirty, and the stream re-queries persisted rows after each wake by sequence. This gives replay-then-tail handoff without a replay/sleep race while keeping durable storage authoritative.

The event stream emits renderer-neutral durable envelopes and a `ready` frame containing the current durable sequence. A cursor ahead of the authoritative sequence is rejected explicitly. The `/snapshot` endpoint provides a reconstructible session/meta/message/interaction/context view for clients that need authoritative reconciliation after live-only data is missed.

## Phase 14C — HTTP contract and dependency-free client

Phase 14C exposes the canonical runtime through a stable HTTP contract without moving session truth into the HTTP layer. `src/server/http.ts` handles transport-only concerns (auth, request decoding, status/headers, JSON limits, SSE framing, and path/query conversion). `src/server/api.ts` adapts validated requests to existing runtime services and the durable command ledger.

`src/protocol/api.ts` is the public route/data inventory and `src/protocol/types.ts` remains the canonical EventEnvelope/CommandEnvelope model. `src/client/client.ts` is deliberately dependency-free: it consumes only protocol types plus standard Fetch/Streams/Abort APIs, so a browser, Node process, test harness, or future editor integration can share the same client without importing TermAgent runtime modules.

The public synchronization contract is durable session history plus the replay-then-tail durable event stream established in Phase 14B. The client tracks the latest durable sequence and reconnects explicitly with that cursor. Live-only events such as connection state and heartbeat never advance durable sequence state. Fetch-based SSE is used instead of `EventSource` because header-based authentication must work consistently.

Command mutations preserve the existing `CommandLedger` idempotency/stale-state contract. Permission and question resolution continue to use the durable first-writer-wins state stored by `SessionStore`. The browser therefore becomes a consumer/commander of canonical semantic state instead of a scraper of terminal output.

## Phase 14D browser Web View implementation

`web/prototype/` is the unmodified supplied v4 prototype. `web/app/` is the production browser client that preserves the prototype's component placement and stylesheet while projecting runtime state. It imports the compiled dependency-free `TermAgentClient` and shared protocol helpers through allowlisted HTTP asset paths; it does not import Node runtime modules or use a separate browser-side session/execution store.

The UI bootstraps from a session snapshot, uses the durable session cursor for reconnect/replay, renders transient live frames as provisional activity, and reconciles completed runs from persisted state. Static presentation assets may load without a bearer token, but health, runtime, session, command, and event data are protected by the configured local, legacy-token, or paired-device mode. Paired device tokens exist only in page memory. Phase 14E adds one-time pairing, hash-only device-token persistence, expiry/revocation, workspace and command scopes, Host/Origin and Fetch Metadata checks, JSON-only state changes, rate limits, and safe API projections. Cross-client convergence and exclusive runtime ownership remain Phase 14F.


## 2026-11-01 architecture review — multi-client runtime and cloud readiness

The source-level audit in `docs/research/TERMAGENT-ARCHITECTURE-ASSESSMENT-2026-11-01.md` records the Phase 14D checkpoint diagnosis. Phase 14E.1 closes its server-owned permission-wait defect, and Phase 14E implements the browser-facing security/pairing boundary. Terminal/browser attachment to one authoritative runtime remains a separate Phase 14F deliverable; physical Android and production-network validation remain open.

### Permission resolver integration — Phase 14E.1

The CLI continues to use its local `PermissionGate.setRequester()` adapter in `src/cli/repl.ts`. The server composition in `src/server/runtime.ts` now installs a server-owned requester that awaits `SessionStore.waitForInteractionResolution(sessionId, requestId, signal)`. `src/server/api.ts` remains a command adapter: browser decisions are committed through the existing canonical `SessionStore.resolvePermission()` path, not through an HTTP-owned promise. The runtime-local `SessionEventBus` wakes the waiter; it then re-reads the durable interaction projection and returns the first-writer decision to the exact `PermissionGate.check()` invocation already awaited by `ToolRegistry.execute()`. Consequently, an accepted browser Allow/Once/Always lets the original execution continue, and Deny blocks it, without a second stdin prompt.

The waiter subscribes before reading durable state, races wakeup with timeout and `AbortSignal`, and re-reads the durable state after a timeout/abort wakeup so a decision committed by the first writer is not lost to a simultaneous cancellation. Pending waits are cancelled durably when the request is interrupted, times out, or its requester fails. The permission projection retains a cancellation reason. Runtime shutdown aborts in-flight turns and awaits their completion before closing MCP clients. The request ID uses a fresh random component when no provider tool-call ID exists, so independent direct calls with identical arguments do not collide.

This integration deliberately reuses the canonical store and runtime-local wakeup bus rather than adding a second in-memory promise registry. It does not make the bus cross-process: Option A requires one daemon owner, enforced in Phase 14F.1 by the workspace lease. A graceful shutdown is covered; an abrupt process crash destroys the in-memory Agent continuation. After the new owner lease is acquired, startup recovery now marks pending permission/question requests as cancelled and unmatched started turns as interrupted. Do not sweep pending records while multiple unfenced runtimes may still be alive. The terminal is not yet attached as a daemon client; terminal/browser parity remains a 14F deliverable. See `docs/phases/PHASE14E1-PERMISSION-RESOLVER.md`.

### Security, pairing, and remote access — Phase 14E

`src/server/security.ts` owns the one-time pairing code, per-device bearer credentials, expiry, revocation, workspace association, and bounded audit history. Codes are single-use and short-lived; device tokens are high-entropy random values returned once to the browser and stored only as SHA-256 hashes in an owner-only auth-state file. The browser retains the token in memory and sends it in the Authorization header. No cookie or query-string credential is used. Revocation is persisted and rechecked on request boundaries, including periodic checks for long-lived prompt and SSE connections.

`src/server/http.ts` keeps loopback as the default bind and rejects a non-loopback bind unless remote mode is explicitly enabled with TLS certificate/key and an HTTPS public origin. A reverse proxy may terminate TLS while TermAgent stays bound to loopback; it must preserve the public Host header. Host and Origin are checked exactly, cross-site Fetch Metadata is rejected, state changes require JSON, CORS is not enabled, and per-source request/mutation/pairing rate limits are applied. Forwarded client-IP headers are not trusted. Device command identity is derived from the authenticated device record, not browser-supplied IDs. Workspace/session/task ownership is checked by `createApi()`, while interaction and task mutations require their dedicated scopes.

The data projection in `src/server/api.ts` allowlists model routing and variant settings, omits provider secrets and custom-agent prompt bodies, and redacts internal 5xx details from HTTP/SSE output. The provider credential API returns only account metadata and a bounded audit projection; `provider:read` gates reads and `provider:manage` gates mutations. Newly paired devices receive only provider read access by default; scope elevation is a future owner-authorized flow. Static Web View assets remain public, but API/runtime data is authenticated in pairing mode. The current UI supports self-revocation; owner-facing revoke-other-device management is not included. The auth store is process-owned and must not be shared by unsupervised server instances before Phase 14F owner fencing.

The upstream patterns and adaptation rationale are recorded in `docs/research/PHASE14E-UPSTREAM-SECURITY-PAIRING.md`; implementation and verification are recorded in `docs/phases/PHASE14E-SECURITY-PAIRING-REMOTE-ACCESS.md`.

### Runtime ownership and event authority

`SessionEventBus` is intentionally an in-memory wakeup mechanism attached to the daemon-owned `SessionStore`. JSONL remains the durable source of truth. The two-store probe demonstrated that a competing process does not notify the daemon's bus; under accepted Option A, that competing runtime is unsupported and must be prevented by the daemon owner lock rather than supported with a distributed event broker. `activeControllers` is process-local by design because the daemon is the only runtime owner; terminal/browser interruption must route through the daemon command API. Reconnects use durable sequence replay and authoritative snapshot reconciliation. Preserve the existing session turn lease and command idempotency/fencing.

Phase 14F.2 hardens the browser tail without weakening this single-owner rule. `src/server/http.ts` waits for response drain before writing further frames, serializes heartbeat/auth checks with replay/live delivery, polls durable sequence at a bounded interval as a fallback to in-process wakeups, and sends an explicit `gap` frame if the 128-frame transient buffer overflowed. Phase 14I-J adds a 40-second per-frame drain deadline: a response that never drains is closed independently, allowing its client to reconnect from the last durable cursor. The Web View then reconciles from `/snapshot`; the gap never advances the durable cursor. The per-subscriber live buffer remains bounded rather than adopting an unbounded shared queue. This fallback supports daemon-managed child workers that append durable records without sharing the parent EventBus, not a second runtime writer. See `docs/phases/PHASE14F2-DURABLE-SSE-RECONCILIATION.md` and `docs/phases/PHASE14I-J-SSE-BACKPRESSURE-AND-FANOUT.md`.

### Active-turn peer convergence — Phase 14I-K

A terminal peer and a browser peer may remain attached to the same daemon-owned Agent turn. The foreground client receives ordered `tool_start`/`tool_end` prompt frames; all attached peers receive the canonical session event stream. These are complementary projections, not separate executions. Stable `callId` is the identity used to merge a live tool card with its durable `tool.call` lifecycle and later message snapshot.

Permission and question interactions remain owned by the runtime and persisted in the same SessionStore. Either authenticated peer can submit the existing resolution command; the store's first-writer-wins decision releases the original Agent wait. A disconnected peer resumes from its last delivered durable sequence and replays the already-committed interaction and tool lifecycle before reconciling with `/snapshot`. The deterministic active-Agent integration test covers permission resolution from the browser, question resolution from the terminal, terminal reconnect mid-turn, exact sequence replay, and matching final snapshots. It uses a controlled provider stream rather than an external model endpoint, and it does not replace rendered-browser or physical-device validation. See `docs/phases/PHASE14I-K-LIVE-AGENT-MULTICLIENT-E2E.md` and `docs/research/PHASE14I-K-UPSTREAM-LIVE-SESSION-ADAPTATION.md`.

### Local/cloud execution seam

The shared agent engine remains the canonical orchestration layer. Before cloud execution, built-in filesystem and process tools need an explicit workspace execution interface with a local adapter and a future sandbox-backed adapter. `shell-command.ts`, task worker spawn paths, and plugin hooks currently inherit broad `process.env`; this is not an acceptable cloud secret boundary. A tool-level path check does not sandbox arbitrary shell processes. Cloud execution requires child environment allowlisting, secret separation, workspace filesystem/process isolation, resource limits and egress policy. See proposed ADRs 018–020.

### Browser performance contract

Retain HTTP/SSE unless measurements prove it inadequate. Instrument the end-to-end path before changing transport. Phase 14F.2 adds serialized SSE writes through Node's `drain` signal and explicit gap/snapshot reconciliation for the bounded live buffer. Remaining likely amplification points include request fan-out, durable-event-triggered full refresh, and full-feed `innerHTML` reconstruction on live deltas. See the performance sub-gate in `TODO.md`; no latency numbers are claimed by this review.

### Roadmap choices

- Phase 14 is reopened for permission runtime integration, secure pairing/remote access, single-daemon ownership, terminal/browser client parity, durable replay and real Android validation.
- Phase 14G WebSocket is deferred pending measurement.
- Phase 15 VS Code implementation is discontinued as an active milestone and deferred indefinitely; preserve generic API/client/protocol seams. Its former specification is retained in `docs/research/PHASE15-DEFERRED-SPEC.md`.
- Phase 16 selected subphases are 16A, 16B, 16D, 16E and 16F. Phase 16C notebooks are deferred.
- Phase 18 Cloud Edition is a future direction only, not authorized implementation work.


## Single runtime daemon and client ownership

Accepted on 2026-11-01 (Option A). `src/server/runtime.ts` composition becomes the daemon-owned runtime authority. Its `PermissionGate`, `TaskManager`, `SessionStore`, active turn controllers, provider instances and event publisher live for the daemon lifetime. Terminal and browser clients submit canonical commands through `src/client`/`src/protocol`; no client owns a second controller for the same session. Exclusive owner locking, startup discovery, graceful shutdown and stale owner recovery are Phase 14F requirements.

A second independent process writing the same JSONL session or creating a second `SessionEventBus` is unsupported in this topology. The previously observed two-store missed-wakeup remains a valid characterization test for accidental duplicate owners, but Phase 14F should prevent this state rather than add a distributed event broker pre-emptively. Reconnect correctness continues to use durable sequence replay and authoritative snapshots.

The Telegram design is intentionally separate from generic tools. `NotificationService` converts canonical runtime events or constrained owner notification intents into durable outbox records. `TelegramAdapter` sends only to the paired owner destination. It does not accept arbitrary recipient IDs from the model, does not hold provider credentials, and does not bypass permission/question interactions.


### Terminal daemon-client convergence — Phase 14F.3

`src/cli/repl.ts` now probes the workspace owner before constructing the standalone Agent runtime. If a ready server owner exists, the terminal attaches through `src/cli/daemon-client.ts`; it verifies `/api/info` and `/health` against the owner ID/PID/mode/state and confirms the canonical workspace path. A start race rechecks for the server owner after exclusive owner acquisition fails. The original standalone path remains when no server owns the workspace. Automatic terminal attachment is loopback-only; remote endpoint attachment is intentionally not inferred from the Web View's remote-access configuration.

The attached terminal is an HTTP/SSE client built on the existing dependency-free `TermAgentClient`. Prompts enter the daemon-owned durable `SessionPromptQueue`; the server queue worker executes them using the daemon's Agent, provider, ToolRegistry, PermissionGate, SessionStore and active controllers. Terminal session, queue, turn-control, history, permission and question operations call the server API/command ledger. Durable JSONL event sequence remains the recovery cursor; transient live deltas are provisional. SSE gap detection fetches a canonical snapshot, and final durable assistant history replaces a partial/missing terminal stream prefix. Terminal device credentials are stored per workspace under `~/.termagent/devices/` with atomic writes and POSIX owner-only permissions; self-revocation removes both the server-side device grant and the local credential. The browser continues to keep its paired token in memory.

The first daemon-client increment deliberately supports a smaller slash-command surface than the standalone REPL. Advanced provider/model configuration, plugin/marketplace/skills management, theme/effect customization and other standalone-only utilities are not yet fully exposed in attached mode. The existing TerminalUI is reused, but rich interactive TTY permission/question behavior and complete cross-client state parity still require interactive verification.

Integration found a durable append race: a per-session global mutation-depth counter could allow unrelated async queue-worker work to be treated as nested under another command mutation, bypassing the store lease. `SessionStore` now uses `AsyncLocalStorage` to make nested-mutation ownership specific to the actual async call chain. `session.queue` schedules the daemon worker only after the `CommandLedger` transaction settles, preventing a worker append from racing the receipt append. This is a reentrancy fix, not a second lock or broker.

OpenCode's registration/probe/ensure and CLI server-connection patterns informed this adaptation. TermAgent retains its workspace owner lease, workspace-scoped pairing, `TermAgentClient`, command ledger, and durable JSONL/SSE protocol. See `docs/research/PHASE14F3-UPSTREAM-TERMINAL-DAEMON-CLIENT-ADAPTATION.md` and the verification/limitations in `docs/phases/PHASE14F3-TERMINAL-DAEMON-CLIENT.md`.

### Background task reports and active-turn admission — Phase 14I-A

Background task completion remains owned by the existing `TaskManager` and parent `SessionStore`; no second task broker or notification service is introduced. `TaskManager.notifyParentCompletion()` now admits the compact completion record through `SessionStore.appendTaskNotificationOnce()`, which serializes the append under the existing cross-process session mutation lease and uses `taskId` as the idempotency key. The notification retains the task/child identity, terminal state, bounded summary and output artifact path; it does not inline the child transcript or full output.

At the start of an Agent turn and before each subsequent provider request, `Agent.run()` drains pending task results at a safe request boundary. A child completion during a parent tool round therefore becomes a user-role structured runtime message before the next request in that same turn. An idle parent does not wake a new model request solely to report completion; the durable notification remains pending for the next normal user turn. The model-visible message carries its task-notification consumption identity in the same JSONL event, so message admission and acknowledgement are one durable append rather than two serialized writes. Older `task.notification.consumed` events remain recognized for compatibility. Repeated admission is deduplicated both by stable task ID and by consumed state.

`TaskManager.recover()` also retries terminal background tasks whose persisted task record still has `parentNotified !== true`. If the process died after the parent JSONL append but before the task record was updated, the store's task-ID idempotency check prevents a duplicate notification and recovery can finish the acknowledgement. This is an at-least-once recovery pattern over an idempotent durable append, not a claim of exactly-once process execution.

OpenCode's current `SubagentReport`/`SubagentCompletion` flow informed the durable report-before-delivery, stable notification ID, synthetic parent message, and acknowledgement-after-admission pattern. OpenClaude's `LocalMainSessionTask` and `messageQueueManager` informed low-priority notification delivery to the active query loop. TermAgent deliberately keeps its JSONL/session mutation path authoritative and drains only at existing Agent loop boundaries, avoiding a new volatile queue, a competing parent Agent, or an automatic extra model turn. Remaining 14I work includes full task-outcome orchestration, provider credential snapshot consistency, session lock contention/diagnostics, end-to-end live event convergence, and crash/restart stress coverage. Focused report: `docs/phases/PHASE14I-A-BACKGROUND-TASK-REPORTS.md`.

### Parallel child outcome reconciliation — Phase 14I-B (partial)

`parallel_agents` retains its existing non-blocking default and accepts `wait_for_completion` plus a bounded `timeout_ms` (0–120,000 ms). When enabled, it observes every task ID returned by the launch batch concurrently through the existing `TaskManager.wait()` primitive. The aggregate distinguishes `completed`, `failed`, `cancelled`, and `timed_out`; a timed-out record also reports whether its worker was still `queued` or `running`. Timeout is observational and never cancels the child. Result/error previews are bounded (2,000/1,000 characters), and child session/output paths are returned as deliberate retrieval references rather than inlining task logs.

The separately launched `task`, `background_agent`, and persistent background shell paths now persist `parentTurnId` beside `parentSessionId` and `parentTaskId`. `ToolContext.turnId` is populated at the Agent's existing active-turn boundary and passed into the existing task-creation calls, including managed `bash`, `git`, and verification shell jobs. `TaskManager.childTasks()` projects only direct children of the current parent task/session and, by default, only those launched in the current turn; `include_previous_turns` is explicit so old completed tasks do not pollute a new turn's reconciliation. The existing `task_status` tool now accepts `all_children: true`, optionally waits for all selected children concurrently, and returns bounded result/error previews with the actual child IDs and states. It maps `exited` to the model-facing `completed` state and exposes `timed_out` separately while preserving the underlying queued/running state. The wait is capped at 120 seconds and does not cancel workers.

Every non-empty reconciliation writes a compact `task.reconciliation` event to the parent `SessionStore`, surfaced as durable event kind `session.task.reconciled`; task results and output logs remain in their existing task records/artifacts. Agent system instructions now direct the parent to retain task IDs/scopes, avoid duplicate work and active polling, and reconcile current-turn children before declaring completion. This is a model-level decision contract, not a hard runtime final-response barrier, so a future increment must still test and enforce the parent completion gate and repeated no-progress launch/retry controls.

This adapts OpenClaude's `TaskOutputTool` blocking/non-blocking wait and timeout behavior, and OpenCode's resumable `task_id` plus background notification/no-duplicate-work contract, while preserving TermAgent's durable TaskManager, task event log, SessionStore and current task tools. Focused report: `docs/phases/PHASE14I-B-PARALLEL-RECONCILIATION.md`.



### Child-agent provider credential handoff — Phase 14I-C (partial)

Child agents use the single `childProviderSnapshot()` path in `src/tasks/task-provider.ts`. A `ProviderRouter` is resolved once for the `subagent` role; the persisted task receives the selected provider/model/base URL and the remaining non-secret provider configuration. `apiKey` is removed before task JSON or task events are written. If the selected route uses a currently available environment variable, only its variable name is persisted. A remote route that names a missing `apiKeyEnv` fails before worker spawn; a loopback endpoint may intentionally be keyless.

For a memory-only credential, `TaskManager` creates an opaque `providerCredentialRef` and retains the raw value only in its process-local map. `spawnWorker()` opens an inherited one-shot pipe at child descriptor 3 and writes the credential to that pipe; it is not copied into an environment variable, command argument, task record, event payload, or output. `worker-entry.ts` consumes and closes descriptor 3, removes the handoff marker from its environment, and passes the value to `runTaskWorker()`. The worker adds it to the provider config only in process memory before constructing the provider. If a daemon restarts and the referenced memory credential is unavailable, spawn fails with an explicit rebind instruction. Resuming a terminal `task_id` rebinds credentials only after the selected provider/model/base URL match the stored route.

This is intentionally a process-local handoff, not a persistent credential vault. The user must reselect the same configured route after a manager restart for a memory-only key to be rebound. Full account identity, OAuth/refresh flows, provider-specific capability/adapter validation, auth-failure classification, and bounded transient retry policy remain outside this partial increment. No raw secret is recoverable from the task record after restart.


### Durable child launch admission and duplicate prevention — Phase 14I-D (partial)

The existing `TaskManager.createAgent()` is the authoritative admission boundary for `task`, `background_agent`, and `parallel_agents`. It derives a stable SHA-256 launch fingerprint from parent session/task/turn identity, resolved working directory, a normalized prompt, sorted absolute workspace scopes, specialist role, and the selected provider/model/base URL. Prompt normalization applies Unicode NFKC, line-ending/whitespace normalization, case folding, ignores generated task/session UUIDs, and strips trailing sentence punctuation. The raw prompt and provider credential are not part of the fingerprint payload; only the digest is persisted on the existing `TaskRecord`.

Admission is serialized by a fingerprint-specific named lock before existing tasks are inspected and a new task is persisted. An equivalent queued/running child is rejected with its stable task ID, including when the launch is marked `coordinated`. An equivalent terminal child is not silently relaunched: the caller must either resume the existing child through `task_id` or supply `retry_reason` (12–500 characters) describing the materially changed cause/configuration. The normalized retry-reason digest is persisted; reusing a previously used retry reason for the same fingerprint is rejected. The explanation is an explicit audit/model contract, not an NLP-based proof that the underlying cause really changed.

`parallel_agents` already validates declared scopes before launch. If an authoritative TaskManager admission rejection or worker-start failure occurs later in the batch, it now cancels children started earlier by that batch, rather than marking their records failed while their worker PIDs might remain alive. Existing active-agent, delegation-depth, scope, and bounded batch constraints remain in force. `task_id` resume behavior is preserved.

This adapts OpenCode's resumable `task_id` identity and instruction not to duplicate background task work, plus OpenClaude's shared task registry/completion-state discipline. It intentionally adds no separate scheduler, queue, task broker, or duplicate-detection subsystem. Current controls catch exact and formatting-normalized duplicate prompts; semantic paraphrase/no-progress detection, a hard parent final-response barrier, simultaneous cross-process race and crash-injection coverage, and a richer retry-cause model remain open.


### Parent completion barrier — Phase 14I-E (partial)

The existing `Agent.run()` now treats its no-tool response as a candidate final answer when a `TaskManager` is available. Before releasing that answer, it queries the existing task graph for direct child-agent tasks in the current parent session/task/turn. Persistent background shell processes are intentionally excluded: a long-running service is not automatically equivalent to delegated agent work that must be reconciled before the parent can report its result.

Candidate final text is buffered while an unreconciled child agent exists. The Agent waits for active children concurrently using the existing non-cancelling `TaskManager.wait()` primitive, with a bounded timeout controlled by `TERMAGENT_PARENT_CHILD_WAIT_MS` (default 30 seconds; maximum 120 seconds). It then records the observed task IDs, terminal/active counts, wait duration and reconciliation state in the parent `SessionStore` using the existing `task.reconciliation` event. Before finalization, terminal background-agent notifications whose task record still has `parentNotified !== true` are retried under the existing per-task lock; notification admission remains idempotent by task ID. Completion notifications are consumed into the active turn before a final answer is released. If a child completes during the wait and its notification is admitted, the first candidate answer is discarded and the Agent requests a fresh answer with the notification already in context.

If a child remains queued/running after the bounded wait, the candidate final text is never streamed. Instead the runtime returns an explicit blocked/not-complete status naming the outstanding task IDs; it does not cancel those workers or claim their results were reconciled. The same `TaskManager` instance is injected into server, standalone terminal and detached child-worker Agents so nested delegation is checked against the correct parent task scope. This is a bounded finalization barrier, not an indefinite wait or a semantic judgement of whether the parent has independently completed useful work. Cross-process races, child completion exactly at the finalization boundary, and full daemon-restart stress remain in the broader Phase 14I test scope.

The design adapts OpenClaude's `TaskOutputTool` bounded wait semantics (timeout returns the current state without cancelling the task) and its `LocalMainSessionTask`/message-queue notification path. It preserves TermAgent's existing task graph, TaskManager wait primitive, active-turn notification mailbox, and durable SessionStore; no new task broker or completion service is introduced. Regression report: `docs/phases/PHASE14I-E-PARENT-COMPLETION-GATE.md`.

### Notification race recovery and canonical event wakeups — Phase 14I-F (partial)

`TaskManager` now supports binding the runtime's canonical `SessionStore` through `setSessionStore()`. The server runtime and standalone CLI bind their existing store immediately after constructing the manager. Same-process task completion notifications and `task.reconciliation` records therefore use the exact store instance that owns the runtime's `SessionEventBus`, publishing durable wakeups to attached subscribers. Detached worker processes cannot share that in-memory bus; they continue writing the same append-only session JSONL through their own `SessionStore`, and the HTTP SSE loop polls the durable sequence as the cross-process fallback. The event bus remains a wakeup optimization, never the source of durable truth.

The Phase 14I-F deterministic stress suite launches four independent Node processes against one parent session. Each races eight shared notification IDs and twelve worker-specific IDs; the durable log must contain exactly 56 unique notifications and strictly increasing unique sequences. Four independent processes then race to consume the mailbox; exactly 56 model-visible notification messages must be admitted once. Additional cases race duplicate terminal completion through two independent `TaskManager` instances and simulate a crash after the parent notification append succeeded but before the child task's `parent_notified` acknowledgement. A newly constructed manager must recover that window repeatedly without duplicating the parent notification or task acknowledgement. The test suite also asserts that same-process task completion and reconciliation wake the canonical event bus immediately.

This is focused cross-process lifecycle coverage, not full terminal/browser E2E validation. Connected-client replay during daemon restart, active provider-stream wakeup, exact live tool-card convergence, and physical Termux validation remain open. Report: `docs/phases/PHASE14I-F-NOTIFICATION-RACE-RECOVERY.md`.


### Session-state lock ownership and sequence checkpoints — Phase 14I-G (partial)

The durable state mutation boundary remains `SessionStore.withSessionMutation()` / `append()` and the append-only `<session>.jsonl` event log. The append-only session JSONL remains authoritative. State, turn, task-record, scheduler/session, and task-event-log lock callers now share the owner-identity protocol in `src/util/process-lock.ts`; the state lease retains SessionStore-specific sequence and wait/hold diagnostics. This does not replace the SessionStore, task event log, or TaskManager. In-process serialization (`SESSION_LOCKS`) and async re-entrancy (`AsyncLocalStorage`) remain in place, while the state lease protects cooperating processes that share the session root.

State lock ownership is recorded in a mode-0700 directory at `.<session>.state.lock/owner.json`. A version-2 owner contains host, PID, opaque random token, start timestamp, and Linux process identity composed from boot ID plus `/proc/<pid>/stat` start ticks. The owner directory is prepared at a unique pending path and atomically renamed into the lock location, so readers never observe a published owner directory before its record is complete. Linux PID reuse is detected by comparing process-start identities; foreign-host and uninspectable owners are treated as live. Legacy 1.18.0 file-style lock records remain readable and are conservatively treated as live while their PID is alive.

The shared process-lock wait uses exponential backoff with jitter and a bounded deadline (30 seconds by default; `TERMAGENT_PROCESS_LOCK_WAIT_MS` is clamped to 100–120,000 ms). Session state locks retain the `TERMAGENT_SESSION_LOCK_WAIT_MS` override with the same bounds. Session turn admission uses a 100 ms fail-fast window so concurrent clients cannot queue a second turn behind the first. A timeout does not itself authorize lock removal. Confirmed-dead owners are renamed to token-specific non-empty recovery tombstones. Old malformed owner records are quarantined only after a grace period and an inode/device identity check. Release first verifies the exact owner token, atomically retires the lock by renaming it to the owner's unique pending path, verifies the moved record, and only then deletes that retired directory. This compare/retire pattern prevents a delayed releaser from deleting a successor's lease.

`SessionStore.stateLockDiagnostics()` exposes per-instance, in-memory aggregates for acquisitions, contentions, stale reclaims, timeouts, retries, wait/hold totals and maxima, operation kind, observed owner PID and hashed process identity, a hashed session reference, JSONL byte count and durable sequence, plus sequence-index write failures/rebuilds. It deliberately omits prompts, message contents, provider credentials, and raw session identifiers. The diagnostics are not yet persisted or exposed through `/doctor` or Web View.

Trailing partial-record repair now reads the terminal JSONL line in bounded reverse chunks. A valid record missing only its final newline is completed; an invalid unterminated tail is truncated to its starting offset; a newline-terminated malformed event is treated as corruption and rejected. Durable sequence allocation uses a rebuildable `.<session>.sequence.json` checkpoint containing the checkpoint sequence, byte boundary, terminal line offset/length, and SHA-256 digest. The append-only JSONL remains authoritative. New SessionStore instances validate the existing history once and then use the checkpoint plus a contiguous suffix replay; the suffix path is capped at 16 MiB before falling back to an authoritative scan. The checkpoint is refreshed every 32 events or after 1 MiB of appended data, avoiding a sidecar rewrite on every event. A crash after JSONL append but before checkpoint update is recovered by replaying the suffix. Interior sequence gaps are rejected rather than silently allocating above a corrupt maximum.

When a configured SessionStore root overlaps its workspace, `SessionStore.snapshotStore()` excludes that session's JSONL, sequence checkpoint, turn lock, and state-lock artifacts from workspace snapshots. A checkpoint restore must not delete the active lock or roll back the append-only session log. The regression test verifies the later message remains in the log and the restore is represented by a new semantic event with contiguous sequence.

This adapts OpenClaude's `src/utils/settings/settingsFileTransaction.ts` ownership model (host/PID/token/process-start identity, initialized pending directory, atomic publication, owner-checked retirement and recovery tombstones) and the related conservative process-liveness approach in `src/utils/transcriptFileLock.ts`. It is adapted to TermAgent's async Node/Termux SessionStore and JSONL sequence contract; the upstream synchronous settings transaction is not copied wholesale. GitHub sources: `https://github.com/Twigpine/openclaude/blob/b932e2b933e4a7ecddc4ef0ef950aa72f1c33302/src/utils/settings/settingsFileTransaction.ts` and `https://github.com/Twigpine/openclaude/blob/b932e2b933e4a7ecddc4ef0ef950aa72f1c33302/src/utils/transcriptFileLock.ts`. Code-search attempts against OpenCode did not identify a directly reusable state-lock implementation, so no OpenCode lock behavior is claimed for this increment.

### Live Web View tool transcript projection — Phase 14I-H (partial)

The Web View transcript now projects active tool calls from the existing semantic event paths instead of waiting for a refreshed message snapshot. Foreground `tool_start`/`tool_end` prompt frames, attached-client `runtime.activity.changed` / `session.tool.output.delta` events, and durable `session.tool.called` lifecycle records all merge into one bounded browser-side map keyed by the provider/runtime `callId`. This is presentation state only: `ToolCallLifecycle`, `SessionStore` JSONL and `/snapshot` remain authoritative.

A tool call is rendered immediately while its durable assistant message projection is catching up. When a snapshot contains the canonical `assistant.tool_calls` identity, the transient card is suppressed and the persisted card renders instead; durable event replay updates the same ID rather than creating a second card. Explicit error/interrupted lifecycle states win over the mere presence of output, so an error result cannot be rendered as a success. The helper caps transient entries at 128 and clips argument/output previews. It introduces no dependency, new event family, runtime store, queue or transport.

This adapts OpenCode's durable session message-part projector in `packages/core/src/session/message-updater.ts` (tool-input start/end, called/running, success and failure become normalized tool parts) while retaining TermAgent's simpler durable tool-call record contract. The supplied OpenClaude `SSETransport.ts` informed the reconnect review: sequence high-water marks and bounded duplicate tracking are useful transport properties, but TermAgent continues to rely on its existing durable cursor/event-ID replay and canonical snapshot reconciliation. See `docs/phases/PHASE14I-H-LIVE-WEBVIEW-TOOL-CARDS.md`.

For the foreground client, the ordered prompt POST stream is the sole live ordering source while a prompt is active; its duplicate EventBus copy is suppressed during the stream and a short settle guard. Other attached clients consume the EventBus live path. Both paths update the same bounded `callId` projection, while durable tool records and snapshots remain authoritative. The active transcript sequence is anchored immediately after the latest user prompt so partial snapshots cannot move tool cards above their preceding text. Detached child permissions are parent-owned interactions: `PermissionGate.deriveChildPolicy()` leaves write tools available for prompting in `ask` mode, while the runtime still requires a concrete action/resource decision and respects explicit deny rules. The detached worker persists the request into the parent session and waits for the parent's durable resolution; worker stdio is never used as an interaction channel. Child sessions are tagged `kind: subagent` and hidden only from the top-level session menu (legacy task-linked children are filtered via `TaskManager` records but remain addressable). Task completion notifications stay in complete `SessionStore.load()` history for model context but are removed from `visibleMessages()` projections used by transcript APIs. Permission asked/resolved events are projected directly into browser interaction state; 200 ms durable event polling covers detached processes without a shared EventBus, and sequence-aware tombstones prevent stale snapshots from resurrecting resolved requests. See the reliability correction section in `docs/phases/PHASE14I-H-LIVE-WEBVIEW-TOOL-CARDS.md`.

The shared lock helper now covers the legacy turn lease and TaskManager/TaskEventLog lock paths as well as SessionStore state leases. Remaining: validate crash recovery and PID identity on physical Android/Termux; expose diagnostics through `/doctor` and Web View; profile large real-world JSONL histories; and determine whether per-SessionStore startup validation can be safely shared without weakening corruption detection. `load()` and history views necessarily read the requested events. Phase 14I and Phase 14H remain in progress.

## Phase 16D.2 — Structural language analysis and fallback boundaries

The existing repository analyzer in `src/context/symbols.ts` remains the single owner of dependency-free structural fallback analysis. It classifies source files, emits bounded definition/reference/import records, and feeds the existing content-addressed analysis cache and persisted dependency graph in `src/context/repository.ts`. It does not create a second parser service or index.

The analyzer covers TypeScript/TSX, JavaScript/JSX, Python, Go, Rust, Java, C/C++, C#, Kotlin, PHP, Ruby and Swift. Vue/Svelte are routed through the JavaScript script-content fallback. Go module paths, Rust crate-relative modules, Java package paths, quoted C/C++ includes and selected C#/Kotlin/PHP/Ruby imports resolve to workspace files only when a target can be grounded. Unresolved or ambiguous imports are omitted instead of creating speculative graph edges.

These analyzers are bounded lexical structural fallbacks, not complete language grammars. Their comment/string masker preserves source line positions and excludes common comment/literal false positives, but the scanners do not perform full AST construction, name binding, macro/preprocessor expansion, overload resolution or type checking. A configured and trusted LSP server remains the preferred semantic source for navigation and richer language intelligence. Repository analysis never starts an LSP server.

Because the accepted symbol and import vocabulary changed, the derived repository cache schema, analyzer version and graph version are independently versioned and bumped. The cache remains rebuildable derived state under `~/.termagent/repomap-cache/`; it is not session truth. No Tree-sitter/WASM, SQLite, graphology or additional production dependency is introduced by this increment.

Research and implementation records: `docs/research/PHASE16D2-OPENCLAUDE-OPENCODE-LANGUAGE-ANALYSIS-ADAPTATION-2026-12-06.md` and `docs/phases/PHASE16D2-LANGUAGE-COVERAGE-PARSER-FALLBACKS-2026-12-06.md`.


### Phase 16D.3 — Retrieval evidence fusion

`src/context/retrieval.ts` remains the single bounded repository retrieval path. It fuses independent ranked lists for lexical path/body matches, repository-analyzer symbols, already-observed LSP symbols/navigation, recent durable session evidence, dependency-graph neighbors, and structural rank using weighted reciprocal-rank fusion. Structural importance is a secondary ordering signal and cannot by itself turn every source file into a candidate. A bounded one-hop graph neighborhood is expanded only from strong direct candidates. Explicit focus remains a separate direct boost.

Previous-turn evidence is loaded from the existing latest context checkpoint by both `src/cli/repl.ts` and `src/server/runtime.ts`. `retrievalSessionEvidenceFromMachineState()` projects only the existing exploration snapshot and path/content-hash mutation evidence; malformed/incomplete checkpoint shapes and unrelated state fields are ignored. Retrieval requires canonical workspace identity, rejects out-of-root evidence, checks previous read and path-scoped symbol file identity against current content hash (or available mtime/size), uses prior search results only when query terms overlap the new prompt, and promotes a prior mutation only when its `afterHash` matches the current file hash. Recent read ranges can center excerpts but do not block future reads. This is relevance continuity, not operation deduplication; suppression of redundant reads/searches is reserved for Phase 16D.4.

LSP ranking uses only observations already made through the trusted 16A.5 coordinator; retrieval never launches a language server. Cached diagnostics do not create candidates and are attached only to independently selected files, prominently labeled advisory. No second index, session store, vector service or production dependency was introduced.

Research and implementation records: `docs/research/PHASE16D3-OPENCLAUDE-OPENCODE-RETRIEVAL-FUSION-ADAPTATION-2026-12-06.md` and `docs/phases/PHASE16D3-RETRIEVAL-EVIDENCE-FUSION-2026-12-06.md`.


### Phase 16D.4 — Exploration-aware redundant operation prevention

The existing `FileReadStateCache` remains the authority for `read_file` freshness, range coverage, overlap and rehydration. It already performs its decision before reading file lines and invalidates prior coverage when the current file version changes. `ExplorationState` remains the durable/derived semantic evidence projection, while `ToolLoopGuard` retains exact-call and semantic no-progress interventions.

A separate bounded map inside the current `ExplorationState` instance now tracks **only current-Agent-run** completed and in-flight pages for local `grep`, `glob` and `repo_map`. The Agent calls `beginSearchAction()` after scoped-instruction loading and `PreToolUse`, immediately before local tool execution. Query identities preserve path, search pattern/focus, include/exclude and search-affecting flags; output limits are excluded from query identity and offset is the page identity. Equivalent in-flight calls are reserved once, and an already completed page is returned as a pre-execution intervention instead of reaching `ToolRegistry.execute()` again. No raw search output is copied into this map.

Pagination remains explicit: a different offset is a separate page; a wider first page is permitted only when the previous page was truncated; byte-clipped grep/glob output can be retried with a narrower `maxResults`; and a truncated repository map can be rerun with a larger token budget. Failed/cancelled calls release their reservation. Successful write-risk, shell-risk, mutation-bearing and provider-hosted calls invalidate the current search view. Reservations carry an in-memory revision so a search finishing after a workspace mutation cannot recreate a stale suppression record. This state is not serialized: checkpoint searches remain useful retrieval evidence, but a new user/Agent run always gets a fresh search gate.

This is operation suppression, not relevance ranking. Phase 16D.3 still decides which files are relevant; Phase 16D.4 decides whether an equivalent local search page has already executed in the current unchanged run. Arbitrary shell commands remain outside query deduplication. No second read cache, durable search store or production dependency was introduced.

Research and implementation records: `docs/research/PHASE16D4-OPENCODE-OPENCLAUDE-EXPLORATION-DEDUPE-ADAPTATION-2026-12-06.md` and `docs/phases/PHASE16D4-EXPLORATION-AWARE-REDUNDANT-OPERATION-PREVENTION-2026-12-06.md`.
