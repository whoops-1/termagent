# Changelog

## 1.19.0 — 2026-12-06

### Phase 16D — repository intelligence

- Added SHA-256 content-addressed source analysis and incremental dependency/reference graph invalidation, with clean-rebuild equivalence coverage.
- Expanded structural language analysis and import resolution across Go, Rust, Java, C/C++, C#, Kotlin, PHP, Ruby and Swift, with Vue/Svelte script fallbacks.
- Fused lexical, structural, already-observed LSP and freshness-checked previous-session evidence through the existing retrieval pipeline.
- Added run-local pre-execution suppression for duplicate grep/glob/repository-map pages, including safe pagination, truncation retries and mutation invalidation. Existing read-state and no-progress guards remain authoritative for their own scopes.

### Phase 16A and 16B — diagnostics, LSP and web tools

- Added capability-gated LSP navigation, trusted workspace configuration, lazy process ownership/recovery and the 34-entry built-in language-server catalog with Termux installation guidance.
- Kept LSP diagnostic wait deadlines separate from diagnostic lifecycle, allowing late publications to reach the Agent at a safe provider-request boundary.
- Added web search/fetch provider parity and `web_research` orchestration that consolidates local search/fetch calls under one explicit network permission request.
- Preserved TermAgent's existing runtime owners, bounded output and network controls; no production dependencies were added.

### Phase 16A.3 — LSP navigation

Added capability-gated definition, reference, document-symbol and workspace-symbol operations on the existing LSP document coordinator, plus read-only Agent tools that are visible only when a trusted LSP coordinator is injected. Position inputs use validated 1-based UTF-16 coordinates; server-native result shapes and nested symbols are normalized with bounded outputs. Focused Phase 16A tests pass 47/47 and host clangd 17.0.0 verified all four queries. Trusted server configuration/runtime injection, retrieval fusion and physical Termux acceptance remain open.

### Detailed Phase 16A/16B implementation records

### Phase 16A.6 — durable LSP process recovery

- Added private per-workspace runtime journals that persist only verified process identity metadata, never child-process handles, protocol streams, capabilities or executable configuration.
- Added stale-owner recovery guarded by host/PID/process-start identity and Linux process-group/session/cwd verification; live runtime owners and mismatched/reused PIDs are never signalled.
- Reuses the existing process lock and process-group termination utilities. Recovered runtimes register current trusted server definitions but remain lazy until a matching file is synchronized.
- Added regression coverage for abrupt TermAgent owner death, graceful shutdown, concurrent live runtimes and PID-reuse protection. Physical Termux/Android acceptance remains open.

### Phase 16A.5 — LSP semantic retrieval and evidence fusion

- Added bounded, workspace/scope-filtered retrieval evidence from already-observed LSP symbols, navigation results and tracked diagnostics; retrieval does not start language servers.
- Fused semantic declarations and recent navigation into existing repository candidate ranking and excerpt centering; matching cached diagnostics are attached as advisory context only.
- Normalized LSP declaration, navigation and diagnostic detail into the existing EvidenceLedger and checkpoint context, with explicit distinctions between semantic candidates, file inspection and project verification.
- Added canonical-root/symlink handling, out-of-workspace evidence rejection, document-change/close cache invalidation and compatibility coverage for lexical/structural fallback.

### Phase 16A.4 — trusted LSP configuration and runtime integration

- Added explicit user-level and trusted workspace-level LSP server definitions, strict validation, overlay/disable semantics and canonical workspace trust persisted atomically in a private user trust store.
- Added `termagent lsp status|trust|untrust [--path <workspace>]`; untrusted project LSP config is ignored and never parsed or launched. Trusted server working directories are restricted to existing directories inside the canonical workspace.
- Wired one lazily-started workspace LSP coordinator into standalone terminal and daemon/server Agent turns, exposing navigation tools when trusted definitions exist and synchronizing existing successful edit mutations. Runtime teardown closes all LSP processes.
- No built-in server catalog, automatic installation, new runtime dependency or OS sandbox was added.

### Phase 16B — public web search and fetch

- Added `web_fetch` and configured `web_search` built-ins using the existing tool registry, cancellation and managed-output projection.
- Added Exa, SearXNG and generic JSON search backends with domain allow/block filters, bounded normalized results, explicit provider selection and credential redaction.
- Added a forced `network` permission action so outbound search/fetch requests ask even in auto mode; network deny blocks absent a matching explicit allow rule.
- Added public-only URL validation, DNS all-answer checks, pinned-IP HTTP(S) requests, redirect revalidation, response/time/MIME bounds and untrusted page labeling.
- No runtime dependencies or second web-result store were added. Search credentials are redacted from provider errors and echoed result fields; global network deny also hides web tools from child-agent catalogs unless explicitly allowed. See `docs/protocol/WEB-TOOLS.md`, the Phase 16B upstream research report and phase report.
- Verification: **1,217/1,217 official tests across 139 files** plus **138/138 supplemental tests across 20 files**; build, dist verification, Web JS syntax, package dry-run, clean-extraction rebuild and source archive SHA-256 checks pass. Live provider/device acceptance remains open.


### Phase 14J-D.32 — MCP Roots and legacy server-request routing

- Added the legacy MCP Roots capability and `roots/list` handler; the single returned root is the active TermAgent workspace converted with `pathToFileURL`.
- Added per-server `roots: false` opt-out, boolean validation, plugin configuration preservation, snapshot projection and typed API draft support. Roots default to enabled on legacy connections.
- Routed server-originated JSON-RPC requests before pending response-ID lookup. Unsupported methods receive `-32601`; malformed roots parameters receive `-32602`.
- Reused existing stdio and legacy Streamable HTTP session transports. HTTP responses carry protocol/session headers and use the existing OAuth token refresh path.
- Kept Roots out of 2026-07-28 discovery until the newer `InputRequiredResult`/`inputRequests` flow is implemented. No new runtime dependency.
- Verification: see D32 phase report for focused, package, supplemental and release-gate results.


### Phase 14J-D.31 — MCP per-resource subscriptions

- Added per-resource change subscriptions through the existing MCP connection. Modern 2026-07-28 servers receive URI filters through `subscriptions/listen`; legacy servers use `resources/subscribe` and `resources/unsubscribe`.
- Validate the initial subscription acknowledgement, request/subscription ID correlation and the server-honored URI filter. Listener replacement waits for cancellation; only acknowledgements belonging to known cancelled listeners are ignored.
- Persist desired URIs in the daemon-owned manager for the daemon lifetime and restore them after an MCP reconnect. Expose authenticated status, subscribe/unsubscribe and a 256-entry process-local metadata-only update feed with bounded cursors and gap indicators.
- Added typed daemon SDK methods and regressions for modern stdio/Streamable HTTP, legacy stdio/HTTP, unsubscribe filtering, manager reconnect restoration and API authorization/validation. No new runtime dependencies.
- Remaining MCP work: modern Roots input requests, sampling, elicitation, MCP Tasks, additional server-originated requests, typed structured content and binary/image/audio projections, deprecated standalone HTTP+SSE, dedicated Web View MCP/OAuth management and live external/device acceptance.
- Verification: package test inventory **1,190/1,190 across 137 files**, supplemental nested suites **140/140 across 20 files**, combined **1,330/1,330**; build, dist verification, Web JS syntax, clean-extraction byte comparison and package dry-run pass. The 1,231-entry source archive passes ZIP and SHA-256 checks; see the D31 phase report and `PROGRESS.md`.

### Phase 14J-D.30 — MCP resources and prompts

- Added capability-gated, paginated MCP `resources/list`, optional `resources/templates/list`, `prompts/list`, `resources/read` and `prompts/get` operations over the existing D28/D29 connection manager.
- Added read-only generated list/read tools through the existing ToolRegistry and PermissionGate. Remote server tools remain write/edit-risk regardless of remote annotations.
- Projected prompts into namespaced `/mcp:<server>:<prompt>` commands in both standalone and daemon-attached terminals. Attached terminals retrieve prompt metadata and execute prompts through authenticated read-scoped daemon routes and the typed client SDK, without a second MCP connection.
- Added modern subscription acknowledgement/ID validation, graceful-close handling, catalog refresh and bounded reconnect; preserved legacy stdio/HTTP notifications.
- Bounded pagination, metadata and rendered output; sanitize external catalog data and terminal escapes, omit unsupported binary/image/audio content, and label resource/prompt output as untrusted. No new runtime dependencies.
- Verification: official test inventory **1,185/1,185 across 136 files**; additional nested tests **140/140 across 20 files**; combined **1,325/1,325 across 156 files**. TypeScript build, distribution verification, all 8 Web View/prototype JavaScript syntax checks, clean-extraction byte comparison (**364/364 files**) and `npm pack --dry-run` (**381 files**) pass. No dependencies are declared. Live third-party and physical Termux/Android validation remain open.

### Phase 14J-D.29 — MCP OAuth 2.1 and credential lifecycle

- Added OAuth Authorization Code + PKCE S256 for remote Streamable HTTP MCP with RFC 9728 protected-resource and RFC 8414/OIDC authorization-server discovery, callback state/issuer validation, and RFC 8707 resource binding.
- Added public pre-registered client, advertised CIMD and advertised DCR paths. Confidential client credentials are rejected; authorization servers must explicitly advertise S256 and public-client `none` token authentication.
- Reused the existing provider OAuth/credential services for authorization-code exchange, token refresh locking/CAS and `invalid_grant` revocation. MCP configuration stores only non-secret metadata and an opaque credential reference; token values never enter API/list projections.
- Added `/mcp auth <name>`, authenticated daemon OAuth attempt start/status/complete/cancel routes and typed client SDK methods. Discovery, registration and token exchange are bounded and cancellation-aware; stale attempts cannot publish credentials.
- Added exact server/issuer credential binding, 401 refresh/retry, explicit insufficient-scope reporting and prior-scope-preserving reauthorization. No new dependencies or parallel credential/permission subsystems.
- Verification: 1,178/1,178 root tests across 135 files plus 138/138 nested suites across 20 files (1,316/1,316 total); clean build, distribution verification, Web View syntax, clean-extraction byte comparison and `npm pack --dry-run` passed. Live external authorization-server interoperability, real-browser callback workflow and physical Termux/Android behavior remain open. The deprecated HTTP+SSE transport and dedicated Web View management UI remain unsupported.

### Phase 14J-D.28 — MCP lifecycle, transport and permission upgrade

- Replaced the minimal stdio-only MCP adapter with a daemon-owned connection manager and stdio/Streamable HTTP clients, including modern `2026-07-28` discovery and legacy initialize/session negotiation.
- Added paginated tool discovery, catalog-change refresh, modern `subscriptions/listen`, bounded request/response streams, cancellation-safe disconnect/shutdown, and bounded exponential reconnect.
- Added `/mcp` list/add/connect/disconnect/reconnect/remove operations plus authenticated daemon REST routes and typed client SDK methods.
- Classified external MCP tools as write/edit risk by default; server annotations cannot grant local read-only authority. All calls continue through the existing ToolRegistry and PermissionGate.
- Added owner-only MCP config persistence, secret-free list projections, transport-owned HTTP header protection and plugin-provenance enforcement. No dependencies or parallel permission/registry frameworks were added.
- Corrected context accounting to recognize the current skill-descriptor heading and to honor provider output caps smaller than 256 tokens. Updated regression checks to measure bounded tool-result projection directly.
- Verification: all 1,159 tests across 133 root test files passed; clean-extraction build, byte-identical distribution, `npm pack --dry-run`, archive integrity and SHA-256 passed. Live external MCP servers and physical Termux/Android testing remain outstanding.

### Phase 14J-D.27 — Remove static Markdown skill-content scanning

- Removed the `src/skills/security.ts` Markdown pattern scanner and every discovery, command-registration, loading, registry-install, registry-verification, doctor, and UI dependency on scanner findings.
- Skill Markdown is treated as user-selected instruction content. TermAgent no longer blocks or hides skills because their text contains prompt phrases, shell examples, script tags, URLs, credential-path strings, or other pattern matches.
- Preserved layered runtime controls: caller-aware `user-invocable`/`disable-model-invocation`, explicit registry trust approval, source/version/digest identity, local/remote revocation, bounded transport and file size, regular-file checks, realpath/path containment, and SHA-256 verification.
- Preserved the D26 custom-command execution boundary: embedded shell interpolation requires an authorized runner and goes through the registered `bash` tool and `PermissionGate`; `@file` references remain bounded and workspace-contained.
- Removed scanner-only descriptor metadata and status UI. Frontmatter parse warnings remain distinct and available.
- Added regressions proving ordinary and suspicious-looking Markdown is discoverable, registerable, installable after trust approval, and loadable without bypassing digest, revocation, path, or tool permission checks. No dependency or replacement scanner was added.
- Upstream basis: OpenCode and OpenClaude do not rely on a dedicated Markdown skill-content scanner; they enforce trust, identity, permission, path, and execution boundaries. See the D27 research and phase reports.

### Phase 14J-D.26 — Upstream skill-security adaptation and permission-gated interpolation

- Made skill scanning Markdown-context-aware: fenced documentation samples and inline-code markup placeholders no longer trigger the audit's false positives. Only selected example-oriented rules downgrade to warnings; critical prompt, Unicode, credential, exfiltration, destructive and safety-bypass rules remain blocking.
- Removed direct `sh -lc` execution from custom-command interpolation. Embedded `!` commands now require an injected runner; the CLI routes them through the registered `bash` tool and existing `ToolRegistry`/`PermissionGate`/managed-shell path. Interpolation fails closed without an authorized runner.
- Added realpath containment to `@file` references so workspace symlinks cannot expose files outside the workspace.
- Added regressions for audit patterns, critical findings inside fences, permission denial/approval, missing runners and symlink escape.
- Adapted upstream layered security controls; neither OpenClaude nor OpenCode contains a standalone Markdown skill-content scanner to copy verbatim. See the D26 phase and upstream adaptation reports.

### Phase 14J-D.25 — Model-visible skill catalogue and lightweight discovery

- Kept the complete eligible skill descriptor catalogue visible to the model after lexical discovery, with ranked candidates first instead of allowing lexical matches to hide differently worded skills.
- Added curated `when_to_use` guidance to compact model-facing descriptions and instructed the model to load applicable skills by exact ID through the existing `skill` tool; full `SKILL.md` bodies remain deferred until invocation.
- Improved lightweight matching with stronger weights for curated keywords/tags and use guidance, plus camelCase/PascalCase/digit token splitting and a small set of common developer-vocabulary aliases.
- Preserved bounded descriptor and search-result budgets, security/permission filtering, deterministic ordering, and the dependency-free implementation. No embeddings or new runtime subsystem were added.
- Added regressions for full-catalogue visibility, metadata-first ranking, identifier tokenization, descriptor ordering and budget truncation. See the D25 phase and upstream adaptation reports.

### Phase 14J-D.24 — Skill discovery, cache correctness and frontmatter

- Expanded skill matching with bidirectional domain synonym groups, metadata-aware scoring (`keywords`, `tags`, `category`, `when_to_use`), simple morphology and bounded typo tolerance; retained thresholding and bounded result caches without an embeddings dependency.
- Replaced project-local catalog generation counters with process-wide monotonic revisions so clear/eviction cannot reuse old search-cache keys. Catalog scans now detect same-size rewrites with restored modification times through inode/change-time fingerprints and rebuild results when project or global skill roots change.
- Made Markdown-fence security checks context-aware for documented execution examples. Only selected example-oriented rules can downgrade to warnings; prompt overrides, fake roles, credential exposure, exfiltration endpoints, destructive root deletion and safety-bypass findings remain blocking.
- Added a dependency-free YAML frontmatter reader for nested mappings, sequences, inline flow collections, quoted/scalar values and folded/literal block strings. Unsupported anchors, aliases and custom tags produce warnings; existing command block-string formatting is preserved for compatibility.
- Added D24 regressions for metadata matching, fuzzy discovery, frontmatter structures, same-size file rewrites, project/global cache invalidation and security example handling. See the D24 phase and upstream adaptation reports.

### Phase 14J-D.23 — Skill command parity and discovery

- Exposed eligible installed skills through the existing custom-command registry as direct `/<skill-name>` commands, including `/unslop <prompt>`; retained `/skill <id> [arguments]` as a compatibility route.
- Added skill command descriptions and `argument-hint` metadata to slash completion and daemon command listings. Built-in and explicitly configured custom commands retain precedence over generated skill aliases.
- Separated human invocation permission from model invocation: absent `user-invocable` defaults to true, explicit false disables human command registration, and `disable-model-invocation` blocks only model/tool loading.
- Registered skill discovery/load tools in standalone and daemon runtimes, propagated explicit skill IDs to server-owned turns, and applied skill `allowed-tools` through the existing Agent allowlist.
- Adapted project/global skill roots, project-over-global precedence, legacy Markdown command folders and directory-style `SKILL.md` commands. Added quoted argument parsing, `$ARGUMENTS`, indexed/positional/named placeholders and skill-directory context without shell execution or new dependencies.
- Preserved the canonical loader's path containment, digest, revocation and security checks; blocked skill content is not advertised as a runnable alias.
- Added D23 regression and end-to-end coverage. Discovery remains lexical, frontmatter remains a supported subset rather than full YAML, and existing security scanner false-positive policy is unchanged. See the D23 phase and upstream adaptation reports.

### Phase 14J-D.22 — ESC overlay dismissal and active-turn interruption

- Fixed single-owner stdin routing between `PromptEditor`, active-turn input and reasoning/tool inspectors; the UI no longer competes with the editor for terminal input.
- Wired Ctrl+E/Ctrl+O inspector shortcuts into daemon-attached prompt editing and route overlay navigation/dismissal before hidden prompt editing.
- Made a standalone ESC dismiss the topmost inspector first, then interrupt the active Agent turn on the next press; a bare ESC without an inspector interrupts an active turn.
- Routed active-turn ESC ahead of Vim insert-mode handling while preserving idle Vim Escape behavior when no run is active.
- Connected daemon-attached ESC cancellation to the existing session interrupt API through the turn AbortController; no parallel cancellation protocol or dependency was added.
- Added raw-TTY and parser regressions for Ctrl+E/Ctrl+O, overlay dismissal, active-turn interruption, Vim handling, coalesced ESC input and exclusive stdin ownership. See the D22 phase and upstream research reports.


### Phase 14J-D.21 — Long-run execution and targeted editing

- Removed implicit total tool-round/step ceilings from interactive, autonomous and built-in specialist runs. Positive configured limits still work, including text-only finalization at the explicit boundary.
- Disabled read-only, write-only and autonomous no-progress round-count stops by default. Increased identical-call and semantic exploration thresholds to 32; semantic nudge/constrain thresholds now begin at 8/16.
- Made Build-mode exploration interventions context-aware: continue from current evidence and inspect only what blocks the next implementation/verification step instead of mapping the repository.
- Removed the full-file-read precondition from `edit_file`; it now validates exact unique anchors against live file bytes under the existing mutation lock and retains optimistic concurrency protection. `write_file` keeps its full-read requirement for whole-file replacement.
- Added long-run, no-progress, Build-guidance and 12,000-line targeted-edit regression coverage. See the D21 phase and upstream adaptation reports.

### Phase 14J-D.20 — Formal acceptance audit

- Connected D19's native Anthropic, Gemini/Vertex and OpenAI Chat Completions image/document serializers to normal Agent prompt execution by replacing the historical Bedrock-only admission guard with registered adapter capability checks.
- Added an explicit `documentInput` protocol capability; rejects image input for models declared `vision: false` and rejects media before persistence when the selected adapter does not declare support.
- Propagated image/document presence into immutable route planning, excluded media-incompatible fallback candidates and failed before provider invocation when no configured route can accept the requested media.
- Marked attachment-bearing turns as non-text for the existing smart router so they select the strong model slot.
- Restored the exact Web View v4 stylesheet prefix and corrected three test stubs to target the selected provider behind the stable router facade, resolving the four previously recorded repository test failures.
- Added six D20 end-to-end/route regression tests. Complete Phase 14J verification passes 250/250; full root inventory passed 1,092/1,092 before the final route-filter regression was added, and the post-filter Phase 14J family was rerun successfully. See the D20 phase and upstream adaptation reports for verification boundaries.

### Phase 14J-D.19 — Provider parity audit

- Closed multimodal request-lowering gaps in the existing Anthropic Messages, Gemini/Vertex Generate Content and OpenAI-compatible Chat Completions adapters: image inputs, PDF inputs and text-like attachments now reach the provider in native protocol parts instead of being silently omitted.
- Preserved Anthropic signed thinking and opaque redacted-thinking blocks across streaming and durable assistant-history replay; signature-only events are stored without publishing empty reasoning deltas to callers.
- Added Gemini 2.5-compatible tool-result media placement and Gemini 3 nested function-response media handling.
- Reject unsupported office-document formats and media in unsupported system/assistant message positions rather than silently discarding them. Existing Bedrock user/tool-result media lowering remains provider-native.
- Audited OpenCode's separate OpenAI Responses protocol and the current gaps in generic audio/video attachments, provider-specific reasoning dialects and cache breakpoints; these remain explicit follow-up work rather than being misrepresented as supported by Chat Completions.
- No new dependency or provider runtime was added. See the D19 phase and upstream research reports.

### Phase 14J-D.16 — Google Vertex platform capabilities

- Added project-scoped Model Garden publisher-model discovery for Google and Anthropic publishers, including bounded pagination, duplicate/cursor protection, callable model IDs, and descriptive version/launch-stage/action metadata. Catalogue discovery remains distinct from proof of project/location invocation access.
- Added Google Vertex text embeddings through the publisher `:predict` API and Gemini Embedding 2 multimodal embeddings through `:embedContent`, with validated text, image, PDF, audio and video inputs and normalized finite vectors.
- Added Imagen publisher `:predict` image generation, strict output-format/signature validation, bounded large responses, workspace-local 0600 image files, authenticated image retrieval, and Web View previews/enhanced prompts.
- Added tuned-model and endpoint control-plane lifecycle operations: model inventory/get/delete including versioned model IDs; endpoint create/patch/delete/deploy/undeploy and deployed-model replica/autoscaling mutation; tuning-job create/list/get/cancel/rebase; and long-running operation polling.
- Added Model Garden publisher-model details, EULA check/accept, model enablement, IAM policy inspection and test-permission calls. Read operations require `provider:read`; mutations require `provider:manage` and all resource paths are constrained to the selected project/location.
- Added a Vertex tools panel in the Web View and typed daemon/client API routes. ADC tokens remain in memory; image bytes are stored in the active workspace rather than returned as base64.
- Adapted the existing Gemini/Anthropic adapters, ADC resolver and provider-profile architecture; no Google SDK or new npm runtime dependency was added. See the D16 phase report and upstream adaptation research.


### Phase 14J-D.15 — Google Vertex ADC and native transports

- Added Google Vertex Gemini and Claude-on-Vertex provider descriptors that reuse TermAgent’s existing Gemini native and Anthropic Messages adapters with their provider-specific Vertex publisher endpoints.
- Added Google Application Default Credentials through the fixed, shell-free `gcloud auth application-default print-access-token` command with bounded execution/output, waiter-aware cancellation, and a short-lived in-memory token cache. Tokens are never written to profiles, credential storage, daemon responses, or Web View metadata.
- Added project/location profile metadata, regional and multi-region Vertex endpoint selection, and `x-goog-user-project` quota-project headers.
- Added native Gemini `streamGenerateContent`/`countTokens` and Anthropic `streamRawPredict`/`count-tokens:rawPredict` routes, preserving the existing protocol parsers, tool calls, usage and cancellation behavior. Gemini signed reasoning and function-call thought signatures are now retained through durable history and replayed on follow-up requests.
- Added Google ADC selection in the existing `/connect`, provider profile APIs and Web View profile form, with authenticated API coverage for project/location persistence and token non-disclosure. Invalid project/location metadata returns a client validation error. Model IDs are entered manually because publisher model access depends on the configured project and location; Vertex publisher model discovery is not implemented in this increment.
- Adapted OpenCode’s shared Vertex ADC/project/location design and OpenClaude’s separate Gemini and Anthropic Vertex transports without adding a runtime package or parallel provider registry.


### Phase 14J-D.14 — Amazon Bedrock capability completion

- Added canonical image/document attachments through the Agent, durable session history, authenticated daemon prompt API and Web View composer, with MIME/base64/filename/dimension/count/per-file/aggregate validation and native Converse block lowering.
- Preserved ordered signed/redacted Bedrock reasoning blocks in assistant history and replayed their signatures rather than flattening them into unsigned text.
- Added SigV4-native Bedrock `CountTokens` with Converse-shaped messages/system/tools and safe fallback when unsupported; authentication and authorization errors remain visible.
- Added Bedrock control-plane foundation-model and system/application inference-profile discovery, bounded pagination/JSON handling, cancellation and application-profile detail inspection.
- Added AWS CLI profile-name enumeration and named-profile selection in `/connect`; enumeration does not resolve credentials or invoke profile helpers, and named identity participates in immutable route/cache identity.
- Added exact AWS-matrix prompt-cache capability gates, model-aware cache locations, budgets and ordered 5-minute/1-hour checkpoint handling, plus model-family reasoning settings.
- Updated D14/architecture/TODO/research documentation. Google Vertex ADC/native transport remains the next independent increment.


### Phase 14J-D.13 — Azure OpenAI Microsoft Entra cloud identity

- Added a trusted Azure OpenAI descriptor using the existing OpenAI-compatible Chat Completions adapter and current `/openai/v1` endpoint shape.
- Added Azure CLI Entra token acquisition with fixed `az account get-access-token` argv and the Cognitive Services `.default` scope; tokens are bounded, expiry-validated, cached in memory only and refreshed before expiry.
- Added single-flight refresh with waiter-aware cancellation; the final cancelled waiter terminates the CLI process group/child instead of leaving credential work running.
- Kept Azure API-key and Entra auth distinct (`api-key` header versus Bearer token), with strict Azure resource endpoint validation and rejection of mixed credentials.
- Added descriptor-declared cloud-identity selection in standalone/attached TUI and Web View profile workflows. Profile verification persists only the auth method, never the short-lived access token.
- Adapted OpenCode's Azure CLI identity flow and OpenClaude's separation of ADC auth from provider transport; AWS Bedrock SigV4 and Google Vertex ADC remain deferred provider-specific work.


### Phase 14J-D.12 — Public provider/model metadata catalogue

- Added a read-only models.dev stable V1 metadata catalogue at a fixed HTTPS source, with bounded provider/model normalization, search and pagination.
- Added conservative candidate adapter mappings based only on explicit SDK package and API shape metadata; unsupported/unknown catalog entries do not create executable providers or load npm packages.
- Added owner-only persistent cache, atomic writes, ETag conditional refresh, SHA-256 digest, five-minute freshness and seven-day last-known-good fallback.
- Added request/response bounds, 12-second overall timeout, UTF-8/JSON and content-type validation, redirect rejection and cancellation handling.
- Added authenticated `provider:read` daemon routes, typed SDK methods, terminal `/models catalog`, standalone catalogue lookup and Web View browsing/search. The catalogue is informational and does not mutate provider profiles or selected models.
- Adapted OpenCode's models.dev normalization/cache lifecycle and OpenClaude's descriptor/discovery separation without importing their dependency stack or creating a second provider registry.


### Phase 14J-D.11 — Local and self-hosted model discovery

- Added descriptor-declared Ollama, LM Studio and vLLM discovery through the existing OpenAI-compatible adapter; added a llama.cpp descriptor using the existing `/models` route.
- Added Ollama model metadata enrichment through `/api/show`, completion filtering, bounded concurrency, digest-aware caching and safe model metadata projection.
- Added LM Studio loaded-context and capability normalization, and vLLM health-gated discovery with conservative capability reporting.
- Added loopback-only HTTP / remote HTTPS validation, redirect rejection, bounded response and discovery deadlines, cancellation-aware body reads and credential-isolated metadata caches.
- Adapted OpenCode local-runtime discovery and OpenClaude endpoint/descriptor discovery patterns without adding a dependency or a parallel provider registry.

### Phase 14J-D.10 — Provider-native model discovery

- Added normalized native model listing to the existing OpenAI-compatible, Anthropic Messages and Gemini adapters.
- Added bounded request/response handling, redirect rejection, cursor pagination, model metadata normalization and a scope-gated daemon discovery endpoint.
- Added typed SDK/route support, TUI `/models discover`, and a Web View profile-panel discovery action. Discovery is read-only and never silently changes the selected model.
- Added bounded daemon caching with credential-fingerprint isolation and last-known-good stale fallback.
- Adapted OpenCode's `/connect` versus `/models` separation and models.dev caching principles, plus OpenClaude's bounded provider-discovery patterns. The public models.dev catalog remains separate future work.

### Phase 14J-D.9 — TUI provider connect

- Added `/connect` and `/provider connect` with keyboard-selectable provider-profile and descriptor-declared authentication-method pickers.
- Reused the existing OAuth/PKCE, RFC 8628 device-code and trusted command-auth managers in both standalone and daemon-attached TUI modes. Standalone mode uses the local owner managers; daemon-attached mode uses the typed SDK and daemon-owned attempts.
- Added authenticated owner-scope elevation for paired terminals, safe redirect submission/retry, attempt polling and cancellation. The standalone profile-write path validates router replacement and rolls back invalid config mutations.
- Added D9 regression coverage and documented the OpenCode/OpenClaude upstream adaptation. No dependencies or parallel credential/authentication subsystem were introduced.

### Phase 14J-D.8 — Provider command authentication

- Added descriptor-declared trusted command authentication using a fixed argv vector and `shell: false`; no command string or shell expansion is accepted.
- Added daemon-owned start/status/cancel attempts with bounded execution, 16 KiB strict-UTF-8 stdout validation, cancellation and daemon-shutdown cleanup.
- Reused the existing provider credential store and profile/router attachment lifecycle; revalidated profile identity, descriptor and auth mode before persistence and attachment.
- Added authenticated daemon routes, typed SDK methods and Web View Connect/Reconnect workflow. All command-auth routes require `provider:manage`; catalog and attempt views never return executable arguments or output.
- Documented the full trust boundary: local commands inherit TermAgent's environment and OS privileges; POSIX terminates process groups while Windows currently guarantees direct-child termination.
- Added command-auth unit and HTTP regression coverage. Native TUI `/connect command`, cloud identity and physical Termux/browser validation remain deferred.


### Phase 14J-D.7 — OAuth Device Authorization Grant

- Added provider-descriptor-declared OAuth Device Authorization Grant (RFC 8628) using the existing OAuth manager and D1/D5 credential lifecycle.
- Added bounded device polling with `authorization_pending`, `slow_down`, denial and expiry handling; validates provider verification hosts and rechecks grant expiry after network response.
- Added authenticated daemon start/status/cancel routes and typed SDK methods. All three require `provider:manage` because status exposes the short-lived user code.
- Added Web View provider-profile Connect/Reconnect device authorization flow. The private device code and access/refresh tokens remain daemon-side.
- Added unit and HTTP coverage for token persistence, profile identity revalidation, cancellation, expiry, URL trust, redaction, router reload and paired-device scope enforcement.
- Device attempts remain process-local; pending flows must be restarted after daemon restart. Physical Termux/Android and rendered-browser validation remain open.

### Phase 14F.6 — Live activity and reconnection reliability

- Routed foreground Web View prompts through the existing SSE `streamPrompt()` client so status, reasoning, response text, tool lifecycle, questions and completion are presented while the run is in progress.
- Published “Preparing workspace context” before context retrieval and “Thinking” before the provider emits its first token; added an inline mobile live-stage indicator.
- Exposed event-stream connection lifecycle to the client and separated live-event connectivity from actual server health, with health-probed stream replacement from the last durable cursor.
- Added prompt-stream heartbeats and hardened SSE frame parsing for split LF/CRLF/CR boundaries.
- Preserved permission policy: tool/shell permission-denied output is surfaced as an explicit activity result, never auto-approved or bypassed.
- Adapted OpenCode's explicit SSE lifecycle and shared activity-stream patterns to TermAgent's existing runtime, JSONL durability and HTTP/SSE protocol.
- Verified TypeScript build, Web View syntax, and 75/75 Phase 14 regression tests; physical Android Brave validation remains outstanding. The repository-wide test command exceeded its 240-second limit and is not claimed as passing.

### Phase 14F.5 — First-class Subagents workspace

- Added a session-scoped hierarchical Subagents workspace built from the existing TaskManager parent/child graph, with role, scope, status, duration, activity, usage, and nested delegation visibility.
- Added worker turn/tool lifecycle activity and durable task-event SSE replay/tail so detached child workers update the Web View without creating a second agent runtime.
- Added bounded child-transcript, event-history and output reads; safe public task/event projections omit provider credentials, worker tokens, permission rules, process identity, raw output tails and prompt-bearing event payloads.
- Added Web View details and live follow-up/cancel/resume controls, plus daemon terminal `/subagents`, `/subagent-send`, and `/subagent-resume` commands.
- Adapted OpenCode child-session tracking and OpenClaude teammate-detail patterns to TermAgent's TaskManager, TaskEventLog, SessionStore and existing Web View. No unsupported pause control was added.
- Verified the Phase 14F.5 tests (4/4) and focused Phase 13I/14A–14F.5 regression set (81/81). The complete test command remains blocked by the `/auto` E2E assertion also reproduced against the Phase 14F.4 baseline and by the aggregate run timeout; see the Phase 14F.5 report.

### Phase 14F.4 — Cross-client state convergence

- Reconstructed terminal tool transcripts by stable provider call ID and propagated call identity through live runtime events, durable tool lifecycle records and permission requests.
- Kept non-interactive daemon-attached terminals passive so they do not reject or cancel browser-owned permissions/questions they cannot render.
- Expanded attached-terminal daemon projections for tool lifecycle, Todo/tasks, workflow/verification, diffs, checkpoints, compaction, queues and history reconciliation.
- Added attached-terminal diff, task, cancel/interrupt, checkpoint, restore and branch commands using existing daemon APIs.
- Adapted upstream keyed tool lifecycle reconciliation to TermAgent's existing HTTP/SSE, durable event and snapshot protocol; full multi-client TTY/mobile parity remains open.

### Phase 14F.3 — Terminal daemon client convergence

- Made terminal startup attach to a ready workspace daemon before constructing local Agent runtime state, while retaining the standalone path when no server owns the workspace.
- Added terminal device pairing and owner-only per-workspace credential persistence with `/device revoke`.
- Routed terminal prompts, queue/session operations, turn controls, permissions and questions through the daemon-owned runtime and existing HTTP/SSE protocol.
- Added durable assistant-history reconciliation for incomplete transient streams and server-owned queue-worker recovery.
- Fixed asynchronous SessionStore mutation reentrancy with `AsyncLocalStorage` and moved queue-worker kickoff outside the command-ledger mutation.
- Documented the initial daemon-client command subset and remaining TTY parity, remote attach, mobile validation and repository-wide test limitations.

### Phase 14F.2 — Durable SSE tail, backpressure and transient-gap reconciliation

- Kept the append-only JSONL event log as truth and added a bounded one-second SSE durable-tail poll to complement process-local EventBus wakeups.
- Made durable session-event SSE writes honor Node response backpressure, with stream-serialized heartbeats and authorization re-checks.
- Added explicit transient live-buffer overflow signaling and Web View snapshot reconciliation without advancing the durable cursor from a gap frame.
- Added regression coverage for detached-worker durable writes, buffer overflow, browser reconciliation, and waiting for response drain.

### Phase 14F.1 — Exclusive daemon ownership and restart reconciliation

- Added a workspace-keyed exclusive owner lease shared by server and standalone terminal startup, with process identity, heartbeat, endpoint metadata and guarded stale-owner recovery.
- Added authenticated health discovery of safe daemon metadata, and an explicit server shutdown lifecycle hook that releases the owner after runtime shutdown.
- Prevented a second terminal/server runtime from silently opening the same workspace; until terminal attachment is implemented, the second launcher fails with owner details.
- Reconciled orphaned permission and question requests after fenced startup and recorded unmatched started turns as interrupted.
- Adapted OpenCode service registration/probe/recovery behavior; inspected but did not port the supplied OpenClaude no-op lockfile stub.

### Phase 14E — Security, pairing, and remote access

- Kept loopback-only Web View access as the default and made direct non-loopback binds fail closed without explicit HTTPS device pairing.
- Added direct HTTPS and TLS-terminating reverse-proxy deployment modes with exact public Host/Origin validation.
- Added one-time short-lived pairing codes, random per-device bearer tokens, hash-only owner-mode persistence, token expiry, and device self-revocation.
- Added workspace/session/task authorization scopes and server-assigned command client identity; permission/question and task mutations require dedicated scopes.
- Added JSON-only mutation requests, Fetch Metadata checks, no CORS/query credentials/cookies, bounded per-source request and pairing limits, and audit records.
- Minimized browser configuration projections and redacted internal HTTP/SSE errors.
- Added direct TLS, reverse-proxy, workspace, scope, expiry, revocation, replay, Origin/Host, and CSRF-style integration tests.

### Phase 14E.1 — Server-owned permission resolver integration

- Connected the server `PermissionGate` requester to the canonical durable `SessionStore` interaction wait, so browser Allow/Once/Always and Deny settle the exact permission wait already awaited by the original `ToolRegistry.execute()` call.
- Kept browser HTTP handlers as command adapters; the existing durable store and runtime-local event bus remain authoritative instead of introducing an HTTP-owned or duplicate in-memory promise registry.
- Made interaction waiting race-safe across subscribe/read, durable reply, timeout and `AbortSignal`; re-read durable state after timeout/abort races so the first committed resolution wins.
- Persisted cancellation reasons for interrupted, timed-out and failed permission waits, and prevented an already-aborted turn from starting a tool even when approval committed concurrently.
- Added unique fallback permission identities for concurrent direct tool calls that do not carry provider tool-call IDs.
- Registered active run completion before asynchronous context retrieval and made graceful runtime shutdown abort and await active turns before closing MCP clients.
- Added nine focused permission-resolver integration/regression tests.

### Phase 14D — Browser Web View

- Bound the supplied v4 mobile-first Web View prototype to the existing typed HTTP/SSE client without replacing the runtime, protocol, or session store.
- Added allowlisted Web View static asset routes and browser URL output for `termagent --serve`; API/session data remains bearer-token protected.
- Projected canonical session snapshots, durable replay events and bounded transient run events into transcript, tool, reasoning, activity, permission/question, plan, queue, task, diff and verification surfaces.
- Added mobile-first session navigation, live composer/queue interactions, slash suggestions, context/runtime panels, checkpoints, task continuation, compact/undo/redo, accessible sheet/tab controls and dependency-free Markdown tables.
- Preserved the uploaded prototype unchanged and added no frontend dependencies or animation library.
- Added focused static-asset/auth/SSE/reconciliation/coalescing/design-foundation tests.


### Phase 14C — HTTP API and dependency-free client SDK

- Added a stable renderer-neutral HTTP API for sessions, history, durable event replay/streaming, runtime status, context/snapshot, permissions, questions, Todo/queue, tasks, diffs, checkpoints, and capability discovery.
- Kept `src/server/http.ts` at the transport boundary and routed state-changing operations through the canonical `CommandEnvelope`/`CommandLedger` path.
- Added a typed dependency-free `src/client` API based on standard Fetch APIs.
- Added header-authenticated fetch-based SSE parsing with durable cursor tracking, reconnect backoff, and cancellation.
- Added route/schema drift tests and corrected the stable plural checkpoint-create route while retaining the legacy singular compatibility alias.
- Kept durable SessionStore history/events authoritative for recovery; live-only connection/heartbeat/streaming fragments remain transport events.

### 13N-J-C shell service/process semantics

- Scoped semantic no-progress detection away from operational shell/write rounds so unrelated command execution cannot inherit an exploration stagnation streak.
- Preserved intentional shell background descendants after a successful shell-leader exit while keeping process-group cleanup for ordinary foreground commands and cancellation/timeout paths.
- Added durable `backgroundChildrenPreserved` task/result metadata for the shell lifecycle.
- Added structured `EADDRINUSE` detection and model-facing guidance to inspect/reuse an existing endpoint before another launch.
- Strengthened shell guidance to use durable background execution for persistent servers and watchers.

### 13N-J mobile runtime and release hardening

- Hardened managed process lifecycle around POSIX process groups, descendant cleanup, bounded output tails, timed stdin, and deterministic stop/cancel semantics.
- Added target-aware Android/ARMv7 release bundles, SHA-256 manifests, archive self-verification, prebuilt-first installation, source-build fallback, and ARMv7 CI smoke coverage.
- Added `termagent-device-smoke` for physical Termux validation and kept the real-device ARMv7 gate explicit instead of treating emulation as Android proof.

### 13N-I terminal interaction hardening

- Added semantic Markdown tables with alignment, Unicode-aware width handling, responsive wrapping, and compact fallback layouts.
- Added a runtime-owned durable prompt queue with queued/executing/completed/cancelled/failed states, edit/cancel/reorder operations, and automatic draining.
- Kept the composer interactive during live turns and made ordinary input/mouse activity non-cancelling.
- Added the richer semantic theme, banner, motion, and Exploration HUD system from the Complete Visual System + HUD snapshot.
- Replaced the post-hoc XML regex/gate compatibility path with a bounded incremental text-tool protocol parser that runs before transcript projection.
- Added split-stream handling, wrapperless calls, multiple calls, parameter variants, JSON wrappers, schema-aware registry resolution, finish-time reconciliation, and a compatibility mapping from model `shell` to TermAgent `bash`.
- Routed XML-recovered calls into the existing semantic tool-call, permission, loop-guard, lifecycle, and result pipeline; the renderer never receives internal tool-call XML.
- Fixed interactive shutdown so the terminal goodbye always includes the exact `termagent --resume <session-id>` command.
- Refreshed the public documentation and design notes so they describe current TermAgent behavior directly.
- Removed historical source/provenance wording from public documentation, design notes, tests, and generated output; the repository now describes its own architecture and behavior directly.

### Verification

- 13N-J-B release suite: **10/10 PASS**.
- Combined focused 13N-J-A + 13N-I regression gate: **75/75 PASS** before the final shutdown-only patch.
- Shutdown regression: **1/1 PASS** after passing the active session ID to `TerminalUI.leave()`.
- XML text-tool compatibility suite: **15/15 PASS**; broader provider/tool/agent gate: **127/127 PASS**.
- `npm run build` — **PASS**.
- `npm pack --dry-run` — **PASS**.
- Repository-wide aggregate test remains a separate gate because the known provider-manager test process does not terminate.

## 1.18.0

### Phase 11 release hardening and migration

- Added non-destructive, idempotent migration for legacy project/global skill roots, `.termagent/plugins`, and legacy plugin/skill config aliases.
- Added atomic config backups and centralized migration records under `~/.termagent/migrations.json`; legacy user content is adopted in place rather than moved or deleted.
- Added `/doctor` and `termagent --doctor` diagnostics covering environment, configuration, migration, marketplaces, installed plugins, plugin security policy, pure skill registries, skill catalog health, and storage permissions.
- Added machine-readable `--doctor --json` output for scripts and CI.
- Added documented plugin and skill authoring guides plus minimal declarative plugin and pure-skill examples.
- Added an end-to-end lifecycle fixture covering install → enable → discover → use → update → disable → remove, including disabled-plugin skill suppression.
- Added release-surface regressions for global migration, configured skill paths, migration corruption, CLI doctor JSON, authoring examples, and help output.
- Hardened configured skill-path discovery to use the effective project/global configuration after migration.

### Verification

- Phase 11 focused suite: **10/10 PASS**.
- Full repository suite: **325/325 PASS**.
- Release/source-hygiene suite: **6/6 PASS**.
- Clean build, package dry-run, extracted package smoke, final archive integrity, and extracted-release smoke must pass before this release is considered complete.

## 1.17.0

### Phase 10 pure skill registry support

- Added a transport-independent `SkillRegistryProvider` for declarative `registry.json` + `SKILL.md` distribution.
- Added dedicated registry, cache, installed-skill, trust, and revocation state under `~/.termagent/skill-registries/`.
- Added bounded 30-second remote fetches, 512 KiB registry / 256 KiB revocation / 64 KiB skill limits, HTTPS enforcement with localhost HTTP fixtures, and redirect destination validation.
- Added required SHA-256 skill pins, exact frontmatter name/version checks, cached-body integrity checks, and stale last-known-good registry handling.
- Added exact-match trust approvals bound to registry, skill, source, version, digest, and trust tier.
- Added fail-closed remote revocation handling with separate cached revocation state.
- Added pure-skill installation that never grants plugin commands, agents, MCP servers, hooks, or executable plugin permissions.
- Added registry provenance to the shared skill catalog plus live digest, security, path-containment, and revocation checks before invocation.
- Added `/skill-registry` management commands and registry-aware `/skills` install/uninstall flows.
- Added 17 focused Phase 10 tests covering remote failure, stale metadata, cache tampering, digest mismatch, revocations, redirect validation, symlinks, and size limits.

### Verification

- Phase 10 focused suite: 17/17 PASS.

## 1.16.0

### Phase 9 context-budget and performance optimization

- Added explicit context-section budgeting for instructions, repository context, skill descriptors, and explicitly loaded skill bodies.
- Added deterministic tool-schema bounding with required-property preservation and a fail-closed path for catastrophically oversized single-tool definitions.
- Added bounded skill-body tool output that preserves both the beginning and ending sections when truncation is required.
- Added per-session tool schema rendering cache, descriptor-field/search-result caches, concurrent skill catalog build coalescing, generation-aware invalidation, and bounded project cache eviction.
- Changed the CLI skill catalog to load on demand, avoiding unnecessary skill-directory scans during ordinary startup; no remote prefetch is introduced.
- Added performance coverage for 10/100/1000 skills, 300-plugin catalogs, concurrent discovery, cache invalidation, bounded context requests, 64 MB Node heap execution, and project-cache eviction.

### Verification

- Phase 9 focused suite: **10/10 PASS**.
- Full repository suite: **298/298 PASS**.
- Low-memory Phase 9 run (`--max-old-space-size=64`): **10/10 PASS**.
- Release/source-hygiene suite: **6/6 PASS**.
- Build, package dry-run, extracted-package smoke, and final archive integrity checks passed.

## 1.15.0

### Phase 8 dependency resolution, updates, and reconciliation

- Added marketplace-aware dependency resolution with dependencies-first deterministic ordering, cycle detection, missing-dependency diagnostics, and a root-marketplace allowlist for explicit cross-marketplace dependencies.
- Made plugin lifecycle writes process-serialized and made multi-plugin installs transactional so dependencies installed before a later failure are rolled back with their published paths and installation metadata.
- Added startup reconciliation for interrupted staging directories, deleted marketplace entries, orphaned installs, dependency failures, and current content/revision drift.
- Added configurable marketplace auto-update defaults: official marketplaces may default on, third-party marketplaces default off, and `TERMAGENT_AUTO_UPDATE=0|false|off|no` disables the background cycle globally.
- Kept `update-available` installations active until the replacement version is successfully published, preserving the current session while an update is pending.
- Added Phase 8 regression coverage for dependency graphs, cycles, rollback, concurrency, interrupted operations, stale stored revisions, reconciliation, active pending updates, and update opt-out behavior.

## 1.14.0

### Phase 7 trust, integrity, and supply-chain hardening

- Added deterministic SHA-256 plugin tree verification plus Git revision checks for recorded plugin and marketplace sources.
- Added cached marketplace manifest integrity checks so edited remote caches are reported as broken instead of silently trusted.
- Added reserved marketplace-name validation using exact official GitHub host/organization matching, rejecting lookalike hosts and direct URL impersonation.
- Added persistent plugin trust approvals keyed by source fingerprint, content digest, and revision, with explicit confirmation required again after any trust input changes.
- Added a private, atomic `~/.termagent/plugins/security.json` policy store supporting plugin/marketplace blocklists, revoked digests/revisions, and plugin trust approvals.
- Added fail-closed policy parsing so malformed security policy data cannot silently disable protections.
- Added a skill-content security scanner covering hidden Unicode, role/system injection markers, secret-exfiltration patterns, unsafe fetch helpers, concealed execution, destructive confirmation bypasses, and Unicode confusables.
- Added live skill rescanning before body loading and removed blocked skill descriptors from model-facing discovery.
- Added realpath/root containment checks for installed plugins and declared command, agent, MCP, and hook components, with no activation on digest or containment failures.
- Added focused Phase 7 adversarial coverage for hostile manifests, URL impersonation, cache tampering, trust invalidation, digest tampering, symlink escapes, revocation/blocklists, Unicode/role injection, and corrupted policy state.

### Verification

- Phase 7 focused suite: 13/13 PASS.
- Full repository suite: 276/276 PASS.
- Release/source-hygiene suite: 6/6 PASS.
- Clean build, package dry-run, extracted package smoke, and final archive integrity checks passed.

## 1.13.0

### Phase 6 plugin/marketplace TUI

- Added a full-screen `/plugins` manager using the existing ANSI/VT renderer and modal stdin ownership.
- Added installed plugin state display for enabled, disabled, broken, orphaned, and update-available plugins with compact component counts and revision/digest metadata.
- Added `/marketplace` browsing with marketplace details, plugin filtering, plugin detail pages, install actions, refresh/remove actions, and explicit trust confirmation before installation or update.
- Added `/skills` browsing with search, plugin provenance, version/source metadata, and on-demand skill detail inspection.
- Added keyboard navigation, page navigation, mouse selection, mouse-wheel navigation, split CSI/SGR input buffering, and cancellation handling without leaking input into the prompt or blocking permission/question modals.
- Added responsive 60x20 marketplace detail rendering so provenance fields remain visible while plugin rows are prioritized on small terminals.
- Added UI regression coverage plus screenshot-based visual QA fixtures for 60x20 and 80x24 layouts, long names, pagination, dialogs, marketplace plugin details, and mouse interaction.

### Verification

- Phase 6 focused suite: 14/14 PASS.
- Full repository suite: 263/263 PASS.
- Release/source-hygiene suite: 6/6 PASS.
- Clean build, package dry-run, extracted package smoke, and final archive integrity checks passed.

## 1.12.0

### Phase 5 plugin component integration

- Integrated installed plugin commands into the existing custom-command path with namespaced identities and plugin provenance.
- Integrated installed plugin agents into the existing custom-agent path with namespaced identities and tool/disallow metadata.
- Integrated declarative plugin MCP servers into the existing MCP client and propagated plugin provenance onto generated MCP tools.
- Added declarative plugin lifecycle hooks routed through the shared permission gate, including pre-tool blocking and post-tool/lifecycle status handling.
- Added manifest/state identity verification and deterministic installed-plugin processing before activation.
- Kept remote marketplace JavaScript execution disabled; legacy local `.js`/`.mjs` plugins remain the explicit compatibility path.

### Verification

- Phase 5 focused suite: 11/11 PASS.
- Full repository suite: 248/248 PASS.
- Release/source-hygiene suite: 6/6 PASS.
- Clean build, package dry-run, extracted package smoke, and final archive integrity checks passed.

## 1.11.0

### Explicit skill loading and agent discovery

- Added shared `search_skills` and `use_skill` tools on top of the Phase 3 `SkillCatalog`.
- Added deterministic relevance scoring with a minimum threshold and top-score delta filter, keeping weak descriptor matches out of model-facing discovery.
- Added automatic turn-zero discovery plus write-pivot and subagent-spawn rediscovery using descriptor metadata only.
- Added exact skill loading with realpath containment and SHA-256 digest verification before exposing full `SKILL.md` content.
- Added explicit `/skill <id> [args]` invocation, including namespaced plugin skills, with automatic discovery suppressed for the explicit body.
- Added `skill.search`, `skill.load`, and `skill.skip` session events for discovery and invocation decisions.
- Added loop protection coverage for repeated `use_skill` calls and preserved loaded skill output without tool-result summarization.

Phase gate: build, focused Phase 4 skill-discovery tests, full repository suite, source-hygiene scan, CLI/API smoke checks, package dry-run, and extracted-artifact verification must pass before Phase 4 is considered complete.

## 1.10.0

### Skill catalog and descriptor index

- Replaced body-based automatic skill selection with a descriptor-first `SkillCatalog`.
- Added project/global `SKILL.md` discovery plus local and installed plugin-provided skills.
- Added deterministic `SkillDescriptor` IDs, plugin provenance/version metadata, and `SkillDetails` inspection data.
- Added nested discovery, realpath-based symlink deduplication/root containment, and SHA-256 content fingerprints combined with path, mtime, and size.
- Removed full `SKILL.md` bodies from base runtime prompts; legacy loader helpers are now descriptor-only compatibility wrappers.
- Deferred `search_skills`, `use_skill`, `/skill`, and mid-turn discovery to Phase 4.

## 1.9.0

### Plugin marketplace sources, cache, and installation state

- Added compatible `.claude-plugin/marketplace.json` validation plus support for GitHub, git, URL, directory, and file marketplace sources.
- Added dependency-free marketplace persistence under `~/.termagent/marketplaces/` with atomic state writes and private permissions.
- Added shallow, recorded-SHA, and sparse Git materialization using the system `git` executable, with non-interactive credential/SSH behavior.
- Added cache refresh/reconciliation with transactional replacement so stale good caches survive failed refreshes.
- Added plugin installation materialization under `~/.termagent/plugins/cache/` with source, revision, SHA-256 digest, version, and lifecycle state metadata.
- Added explicit third-party install confirmation and install/update/remove/broken/orphaned state handling without auto-executing downloaded JavaScript.
- Added 12 focused adversarial marketplace/install tests covering traversal, corrupt state, network failure, sparse checkout, stored revisions, confirmation, updates, and partial installs.

Phase gate: build, full test suite, focused marketplace tests, package dry-run, source-hygiene scan, and extracted-artifact smoke test must pass before Phase 2 is considered complete.

## 1.8.0

### Plugin contract and compatibility layer

- Added validated plugin manifest support for compatible `.claude-plugin/plugin.json` packages and the native `.termagent-plugin/plugin.json` alias.
- Added metadata-only plugin package discovery without executing package code.
- Added manifest validation for identifiers, metadata, dependencies, and component paths with plugin-root containment checks.
- Preserved legacy local `.js`/`.mjs` plugin loading unchanged.
- Added adversarial manifest/path tests and documented the full plugin marketplace + skill discovery rollout plan.

Phase gate: build, full test suite, package dry-run, source-hygiene scan, and extracted-artifact smoke test must pass before Phase 1 is considered complete.

## 1.7.0

### Execution safety and task visibility

- Preserved the active user objective and live todo/completion state across automatic context compaction instead of reconstructing the objective from only removed messages.
- Added semantic no-progress loop detection across repeated tool cycles, covering patterns such as status checks → file inspection → unchanged todo state.
- Added a completion gate that requests a final text-only response immediately after all explicit non-autonomous todo items are marked done.
- Expanded the todo tool with atomic bulk updates so a model can update multiple existing todo items in one call without receiving an `Unknown todo: undefined` error from an `items` payload.
- Added a persistent main-chat todo panel with `[x]`, `[>]`, and `[ ]` task states plus compact progress counts.
- Kept prompt input disabled during active agent turns; only interruption/navigation/inspection controls are processed until the turn completes or is interrupted.
- Added regression tests for compaction preservation, semantic loop prevention, completion gating, todo rendering, and active-turn input isolation.


- Added compact transcript/tool-use and separate reasoning/permission interaction patterns.
- Added explicit task/step presentation and task-state concepts.
- Adapted these behaviors to the existing TermAgent Node/ANSI/VT architecture instead of replacing the renderer.

## 1.6.0

### Interaction rework

- Reworked the main terminal transcript so tool calls stay compact instead of dumping arguments, output, and diffs inline.
- Added dedicated full-screen inspectors for streamed reasoning, tool arguments/results, and file diffs.
- Added a two-stage diff viewer with changed-file selection and per-file detail navigation.
- Moved permission and question prompts into blocking full-screen views while preserving the existing permission resolver and selection model.
- Added `Ctrl+E` for reasoning inspection and `Ctrl+O` for the latest tool details.
- Added `/thinking`, `/details`, and `/diff` interactive inspector behavior without replacing the existing Node/ANSI renderer.
- Kept mouse clicks non-destructive and made mouse-wheel scrolling work inside inspectors.
- Preserved the existing `/provider` manager and Termux input architecture.


- Added modal/permission/tool interaction state to the terminal REPL.
- Added compact tool/thinking entries with detailed inspection support.
- Added approval-time diff presentation for file edits and writes.
- Added reusable blocking permission presentation.
- Added changed-file navigation and detailed diff inspection.
- Adapted to TermAgent's existing ANSI/VT renderer rather than copying the framework-specific UI runtime.

## 1.5.0

### Phase 5

- Fixed oversized repository/skills context blocking turns when the configured request budget is smaller than the generated dynamic context; dynamic context is now token-bounded while core instructions remain preserved.
- Added a full interactive `/provider` manager with Set provider, Edit provider, Add provider, Remove provider, and Done actions, persisted provider profiles, and a guided configuration form.
- Exact slash commands now submit immediately when the typed command already matches the selected completion.
- Added configurable prompt keybindings and interactive model, agent, session, and task selection.
- Added per-profile model variants with reasoning/output controls and provider-specific request extras.
- Added opt-in per-turn smart routing and per-agent/per-command model targets.
- Added interactive question tools with TUI and SSE/API response paths.
- Added rule-based permission overrides, safe parallel execution for explicitly independent read tools, and bounded model-context summaries for oversized tool output.
- Added session context inspection and a richer task inspector/log surface.
- Fixed a fast background-worker exit race that could leave durable tasks stuck in `running`.

- Fixed snapshot creation when ignored build/state directories are present by resolving ignore rules against an explicit candidate path set before staging.
- Command completion now ranks an exact trigger above longer prefix matches.
### Loop safety

- Added a normal-turn safety cap of 50 tool rounds by default, with `TERMAGENT_MAX_TOOL_ROUNDS` available for explicit tuning or `0` for an intentional unlimited mode.
- Added repeated-tool-call detection and a three-consecutive-write-only-round guard so a model that keeps restarting a completed task is forced into a text-only summary instead of looping indefinitely.
- Added regression coverage for identical-call loops, distinct repeated rewrites, and the configured turn-cap behavior.
### Patch updates

- File write/edit tool calls now carry structured unified diffs into the terminal UI.
- Write/edit permission prompts show a bounded proposed-change preview before approval.
- Inline tool results show file paths, additions/deletions, and changed lines without requiring `/diff`.
### Added

- Interactive history search and prompt draft undo/redo.
- Vim-style prompt editing.
- External-editor prompt composition and conversation export.
- Prompt stash and durable queue support.
- Tool execution detail visibility and richer Git diff output.
- Session event streaming over HTTP/SSE.
- Dependency-free JavaScript client SDK.
- Structured task presentation and task detail views.
- Public provider, agent, skill, model, and tool discovery endpoints.

### Hardened

- Cross-process task and queue synchronization.
- Streaming interruption and session status reporting.
- Unicode-safe terminal editing and output sizing.
- Atomic persistence for draft, task, and session-related state.

## Historical release notes

## 2026-10-04

### Phase 14B — reconnect-safe session events

- Added a runtime-owned session event wakeup bus backed by durable SessionStore sequence reads.
- Replaced durable-event SSE polling with replay-then-tail semantics and explicit connection/heartbeat frames.
- Added reconnect-safe cursor handling and an authoritative session snapshot endpoint.

### Phase 14B — Event streaming

- Added a runtime-owned durable session event publisher/subscriber boundary.
- Replaced durable-event SSE polling with replay-then-tail wakeups keyed by persisted sequence.
- Added explicit ready/cursor semantics and a session snapshot reconciliation endpoint.

## Earlier implementation notes

### Phase 14J-D.30 — MCP resources and prompts

- Added capability-gated, paginated MCP `resources/list`, optional `resources/templates/list`, `prompts/list`, `resources/read` and `prompts/get` operations over the existing D28/D29 connection manager.
- Added read-only generated list/read tools through the existing ToolRegistry and PermissionGate. Remote server tools remain write/edit-risk regardless of remote annotations.
- Projected prompts into namespaced `/mcp:<server>:<prompt>` commands in both standalone and daemon-attached terminals. Attached terminals retrieve prompt metadata and execute prompts through authenticated read-scoped daemon routes and the typed client SDK, without a second MCP connection.
- Added modern subscription acknowledgement/ID validation, graceful-close handling, catalog refresh and bounded reconnect; preserved legacy stdio/HTTP notifications.
- Bounded pagination, metadata and rendered output; sanitize external catalog data and terminal escapes, omit unsupported binary/image/audio content, and label resource/prompt output as untrusted. No new runtime dependencies.
- Verification: official test inventory **1,185/1,185 across 136 files**; additional nested tests **140/140 across 20 files**; combined **1,325/1,325 across 156 files**. TypeScript build, distribution verification, all 8 Web View/prototype JavaScript syntax checks, clean-extraction byte comparison (**364/364 files**) and `npm pack --dry-run` (**381 files**) pass. No dependencies are declared. Live third-party and physical Termux/Android validation remain open.

### Phase 14J-D.24 — Skill discovery, cache correctness and frontmatter

- Expanded skill matching with bidirectional domain synonym groups, metadata-aware scoring (`keywords`, `tags`, `category`, `when_to_use`), simple morphology and bounded typo tolerance; retained thresholding and bounded result caches without an embeddings dependency.
- Replaced project-local catalog generation counters with process-wide monotonic revisions so clear/eviction cannot reuse old search-cache keys. Catalog scans now detect same-size rewrites with restored modification times through inode/change-time fingerprints and rebuild results when project or global skill roots change.
- Made Markdown-fence security checks context-aware for documented execution examples. Only selected example-oriented rules can downgrade to warnings; prompt overrides, fake roles, credential exposure, exfiltration endpoints, destructive root deletion and safety-bypass findings remain blocking.
- Added a dependency-free YAML frontmatter reader for nested mappings, sequences, inline flow collections, quoted/scalar values and folded/literal block strings. Unsupported anchors, aliases and custom tags produce warnings; existing command block-string formatting is preserved for compatibility.
- Added D24 regressions for metadata matching, fuzzy discovery, frontmatter structures, same-size file rewrites, project/global cache invalidation and security example handling. See the D24 phase and upstream adaptation reports.

### Phase 14E — Security, pairing, and remote access

- Kept loopback-only Web View access as the default and made direct non-loopback binds fail closed without explicit HTTPS device pairing.
- Added direct HTTPS and TLS-terminating reverse-proxy deployment modes with exact public Host/Origin validation.
- Added one-time short-lived pairing codes, random per-device bearer tokens, hash-only owner-mode persistence, token expiry, and device self-revocation.
- Added workspace/session/task authorization scopes and server-assigned command client identity; permission/question and task mutations require dedicated scopes.
- Added JSON-only mutation requests, Fetch Metadata checks, no CORS/query credentials/cookies, bounded per-source request and pairing limits, and audit records.
- Minimized browser configuration projections and redacted internal HTTP/SSE errors.
- Added direct TLS, reverse-proxy, workspace, scope, expiry, revocation, replay, Origin/Host, and CSRF-style integration tests.

### Loop-safety correction

- Fixed the semantic no-progress guard incorrectly treating shell/task execution metadata (`taskId`) as semantic progress state.
- Distinct shell verification commands no longer terminate a normal turn after three executions merely because they did not change repository state.
- Existing identical-call and exploration no-progress protections remain in place.
