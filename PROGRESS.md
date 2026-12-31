# 2026-12-30 — Phase 17 daemon HTTP API, TermAgentClient SDK & CLI wiring

Wired all Phase 17 operational health, notification outbox, Telegram owner companion, and scheduled/event-triggered automation capabilities across the daemon HTTP API (`src/server/api.ts`, `src/server/http.ts`), canonical protocol paths (`src/protocol/api.ts`), typed `TermAgentClient` SDK (`src/client/client.ts`), and attached terminal CLI (`src/cli/daemon-client.ts`: `/health`, `/notify`, `/telegram`, `/schedule`). Advertised `'operational-health'`, `'notifications'`, `'telegram-companion'`, and `'automations'` in `/api/v1/info` features, enforced `workspace:write` scope on all mutations, and fixed `TermAgentClient.remove()` to include `content-type: application/json` for CSRF-compliant `DELETE` requests. Verified end-to-end against a live in-process HTTP daemon in `tests/runtime/phase17-daemon-http-sdk.test.mjs` (43/43 focused cross-phase tests passing).

---

# 2026-12-30 — Phase 17E daemon health, watchdog and operational recovery (Phase 17 host completion)

Completed host implementation of **Phase 17E — Daemon health, watchdog and operational recovery** (`src/runtime/health.ts`, `AutomationManager.recoverInterruptedRuns()` in `src/automation/manager.ts`), closing all five Phase 17 workstreams (17A–17E). Added `collectDaemonHealth()` aggregating runtime owner, heartbeat, provider connectivity, scheduler health, outbox backlog, Telegram companion state, and structured `degradedReasons`; `DaemonWatchdog` distinguishing stale internal heartbeats (`WATCHDOG_STALE: 124`) from ordinary Telegram/network outages (`degraded`, `processFailure: false`) while emitting deduplicated `daemon.degraded`/`daemon.recovered` owner notifications; bounded graceful shutdown (`performGracefulShutdown()`) with `SUPERVISOR_EXIT_CODES`; and unified restart recovery (`recoverDaemonAfterRestart()`) reconciling stale outbox claims and interrupted automation runs. Verified abrupt kill, restart, network outage, Telegram 429/5xx, failed delivery, ambiguous timeout, and scheduler restart in `tests/runtime/phase17e-daemon-health-watchdog.test.mjs`. See `docs/research/PHASE17E-OPENCODE-SUPERVISOR-WATCHDOG.md` and `docs/phases/PHASE17E-DAEMON-HEALTH-WATCHDOG.md`.

---

# 2026-12-30 — Phase 17D scheduled and event-triggered automation

Completed host implementation of **Phase 17D — Scheduled and event-triggered automation** (`src/automation/{types,cron,manager,index}.ts`, registered `<stateRoot>/automations` in `src/runtime/state-root.ts`). Added zero-dependency IANA timezone-aware 5-field cron and `at`/`every` scheduling with pause/resume/edit/manual-trigger/remove and missed-slot skipping, fresh bounded agent session execution with selected skill/model policy and durable execution ledger (`ledger.json`), separated trigger/execution/delivery interfaces with a Phase 17B `NotificationOutbox` delivery bridge, verified-isolation-gated script-only mode (`assertValidScriptIsolation()`), authenticated GitHub/HMAC-SHA256 webhook triggers with hash-only secret storage, delivery-ID dedupe, and untrusted prompt framing, plus `RecursiveSchedulingError` and consecutive-failure auto-pause runaway guards. See `docs/research/PHASE17D-OPENCODE-SCHEDULER-AUTOMATION.md` and `docs/phases/PHASE17D-SCHEDULED-EVENT-AUTOMATION.md`.

---

# 2026-12-30 — Phase 17C Telegram owner companion (single-user/private)

Completed host implementation of **Phase 17C — Telegram owner companion** (`src/notifications/telegram.ts`, `src/util/child-env.ts`, registered `<stateRoot>/telegram` in `src/runtime/state-root.ts`). Implemented the daemon-owned TypeScript `TelegramCompanion` adapter (`NotificationDeliveryAdapter`) with 128-bit one-time expiring pairing challenges (SHA-256 hash-only persistence), private-chat-only scope, sliding-window failed-attempt rate limiting, revocation, single ingress mode (`polling` | `webhook` | `none`) with persisted `lastUpdateId`/`processedUpdateIds` cursor/dedupe, HTML formatting capped below Telegram's 4096-char limit, per-chat pacing, HTTP 429 `retry_after` propagation, ambiguous-delivery `unknown` classification, explicit deferral of control/approval commands, and daemon-only bot token scrubbing (`sanitizeDaemonChildEnv()`) across shell, task, plugin, and tool child processes. Verified offline (`tests/notifications/phase17c-telegram-companion.test.mjs`) and live end-to-end against Cloudflare Workers AI (`@cf/qwen/qwen3.8-27b`) + Telegram Bot API (`getMe` and private owner `sendMessage`) with zero credentials persisted. See `docs/research/PHASE17C-OPENCODE-PAIRING-TELEGRAM.md` and `docs/phases/PHASE17C-TELEGRAM-OWNER-COMPANION.md`.

---

# 2026-12-29 — Phase 16F, Phase 17A runtime state architecture, and Phase 17B durable notification outbox

Completed **Phase 16F** (canonical `ProviderResponseFormat`, `ProviderCachePolicy`, `thinkingMode`, `src/providers/cache-policy.ts`, and zero-dependency HTTP cassette recorder/replay `src/providers/recorder.ts`), verified live Cloudflare Workers AI (`@cf/qwen/qwen3.8-27b`) streaming and `json_schema` structured output (catching and fixing the empty `tools: []` HTTP 400 edge case in `src/providers/openai-compatible.ts`), and completed **Phase 17A** (central runtime path resolver `src/runtime/state-root.ts`, opaque project identity index `src/runtime/project-index.ts`, reference-safe lifecycle/GC `src/runtime/lifecycle.ts`, and versioned SHA-256 migration engine `src/runtime/migration.ts`).

Completed host implementation of **Phase 17B — Runtime notification service and durable outbox** (`src/notifications/types.ts`, `src/notifications/redact.ts`, `src/notifications/outbox.ts`, `src/notifications/tool.ts`, registered `<stateRoot>/notifications` as a `DURABLE` domain in `src/runtime/state-root.ts`). Features canonical event-to-intent mapping, boundary secret redaction, minimal metadata-only `audit.jsonl`, exact dedupe and coalescing, preference suppression (category, importance, project/session/task mutes), overnight-aware quiet hours with urgent bypass, sliding-window rate limits, exponential backoff + `Retry-After`, crash-safe stale-claim recovery (`pending` vs post-dispatch `unknown`), delivery error isolation from agent execution, and the policy-gated `notify_owner` tool with no recipient argument. See `docs/research/PHASE17B-OPENCODE-NOTIFICATION-OUTBOX.md` and `docs/phases/PHASE17B-NOTIFICATION-SERVICE-OUTBOX.md`.

---

# 2026-12-29 — Cloudflare Workers AI catalog, transport hardening, and Phase 16E project knowledge

Added **Cloudflare Workers AI** (`cloudflare-workers-ai`) to the built-in provider descriptor catalog (`src/providers/registry.ts`, 28 total descriptors) alongside verified `@cf/...` flagship model metadata (`src/providers/model-metadata.ts`: `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, `@cf/qwen/qwen2.5-coder-32b-instruct`, `@cf/deepseek-ai/deepseek-r1-distill-qwen-32b`). Fixed endpoint and transport edge cases: `validateProviderEndpoint()` and `buildOpenAICompatibleChatUrl()` now reject unreplaced template placeholders (`YOUR_ACCOUNT_ID`, `YOUR_RESOURCE`, `{...}`, `<...>`), strip multiple trailing slashes while preserving query strings, and `OpenAICompatibleProvider` now applies validated non-reserved custom `headers` while blocking reserved auth/framing overrides and CRLF injection.

Started and completed the host implementation of **Phase 16E — Memory and project knowledge** (`src/context/knowledge.ts`, `src/tools/knowledge.ts`, wired into `src/tools/builtin.ts` and CLI `/memory` in `src/cli/repl.ts`): workspace-scoped process-locked durable knowledge store, strict separation from live `repo-derived` facts, secret rejection, workspace path/symlink containment, manual/TTL/file-drift invalidation and re-verification, zero-dependency BM25 lexical + optional pluggable `KnowledgeEmbeddingProvider` hybrid retrieval with graceful degradation, and checksum-verified inspectable import/export with automatic pre-import backups and atomic rollback. Extended Phase 16E across the daemon HTTP API (`/api/v1/knowledge*`, `workspace:read`/`workspace:write` scoped), `TermAgentClient` SDK, attached terminal `/memory` commands (`src/cli/daemon-client.ts`), and Web View (`#memoryBtn`, `/memory` slash command, search/create/drift-check/re-verify/invalidate/repo-derived/export/import/rollback sheets). See `docs/phases/PHASE16E-PROJECT-KNOWLEDGE.md`.

---

# 2026-12-06 — Phase 16D.1–16D.4 repository intelligence completion

Completed the selected Phase 16D host implementation across four increments. D1 adds SHA-256 content identity, reusable bounded analysis artifacts, persisted dependency/reference edges and incremental invalidation whose output is checked against a clean rebuild. D2 broadens structural language analysis and import resolution across Go, Rust, Java, C/C++, C#, Kotlin, PHP, Ruby and Swift, with Vue/Svelte script fallbacks. D3 fuses lexical, structural, already-observed LSP, fresh prior-session and dependency-graph evidence through the existing retrieval pipeline. D4 adds an Agent-run-local pre-execution page gate for equivalent `grep`, `glob` and `repo_map` operations, with in-flight reservations, safe pagination, truncation-aware retries and invalidation after successful mutation/provider-hosted work. It reuses the existing file-read cache, exploration state and no-progress guard; no second read cache, durable search store or production dependency was introduced.

The new D4 tests pass **14/14**. Existing read-gate/no-progress cases pass **35/35**; the cross-phase 16D.1–16D.4, 16A.5, 13N, 13M-P4 and Phase 9 focused gate passes **98/98**; Phase 14H continuity/replay tests pass **31/31** when run as their three bounded files. Build, `scripts/verify-dist.mjs`, npm pack dry-run and clean-extraction build/version checks pass. The packaged `dist/` matches **388/388** files byte-for-byte.

The final 119-test combined attempt timed out after 116 passing results without a reported assertion failure; the configured full `npm test` attempt also timed out after 106 passing results without a final TAP summary. Neither is a completed full-suite pass. Full repository test completion on a longer-lived host, larger real-world repository performance/memory acceptance and physical Termux/Android validation remain open. See `TODO.md`, the D1–D4 phase reports in `docs/phases/`, and the corresponding upstream adaptation records in `docs/research/`.

## 2026-12-06 — Phase 16D release preparation and repository hygiene

Prepared the Phase 16D source tree for the next npm release. Root-level and docs-root phase reports were consolidated under `docs/phases/`; handoffs, administrative reports, retired roadmaps and versioned UI designs were filed under `docs/archive/`; research, active plans, sample configuration, testing standards and captures were placed under `docs/research/`, `docs/plans/`, `docs/examples/`, `docs/testing/` and `docs/assets/`; the old visual harnesses were moved to `tools/`. Root now contains only canonical project documentation and the essential package/build/license files. Updated the repository map to describe actual source owners and explicitly identify the VS Code extension as a future integration, not an existing directory. Refreshed README project status and links, this progress ledger, the current moved-file references, and the concise agent instructions in `AGENTS.md`.

Bumped the package/runtime/client metadata from `1.18.0` to `1.19.0` across `package.json`, `src/version.ts`, CLI fallback metadata, MCP/LSP client identity and the provider-catalog User-Agent; rebuilt `dist/`. Verification: `npm run build` PASS, `scripts/verify-dist.mjs` PASS, CLI reports `1.19.0`, Phase 16D and cross-phase focused gate **98/98 PASS**, Phase 14H continuity/replay **31/31 PASS**, and `npm pack --dry-run --json` reports **405 files / 829,153 packed bytes / 3,669,191 unpacked bytes** with no development-only docs, tests, tools or examples in the package. A clean source-only archive (788 entries) was re-extracted: build and distribution verification pass, CLI reports `1.19.0`, the extracted focused Agent/context/replay group passes **45/45**, and rebuilt `dist/` is byte-identical across **388/388** files. Final source ZIP: `TermAgent-1.19.0-Phase16D-Repository-Cleanup-and-Release-Prep-2026-12-06.zip` (1,232 entries); ZIP integrity, SHA-256 sidecar, final extraction, `verify-dist` and the 388-file `dist/` comparison pass. It excludes generated top-level `release/`, `.git/`, `node_modules/`, `.termagent/` and `RESUME.md`. Full repository `npm test` remains incomplete as recorded above. npm registry version availability could not be checked from this environment.

---

# 2026-12-05 — Phase 16A diagnostic wait and asynchronous publication correction

Separated the caller's diagnostic wait deadline from the lifetime of the tracked LSP diagnostic run. `LspDiagnosticTracker.waitForSettled()` now returns a live `running`/`provisional` snapshot after its 1.5-second default wait window instead of terminalizing the entry. The independent default lifecycle budget is 30 seconds (`lifecycleBudgetMs`; legacy `budgetMs` remains supported). A later publication can reopen a timed-out or previously settled current-document run and restarts its lifecycle clock; explicit cancellation remains terminal.

Adapted OpenClaude's pinned asynchronous diagnostics-delivery pattern rather than adding another diagnostics store: its `passiveFeedback.ts` registers `publishDiagnostics` notifications with `LSPDiagnosticRegistry`, and the registry coalesces bounded pending diagnostics for the next model query (250ms debounce, 2s max delay in the inspected revision). TermAgent keeps `LspDiagnosticTracker` as its only diagnostic state owner and adds only a bounded semantic-fingerprint delivery cursor in `LspDocumentCoordinator`. `collectDiagnosticUpdates()` returns newly settled snapshots once; `Agent.run` injects them as a system notification at the next safe provider-request boundary. OpenCode's `packages/opencode/src/lsp/lsp.ts` similarly separates `touchFile()` from the read-only `diagnostics()` projection, but `touchFile()` still awaits its requested diagnostics mode; OpenCode issue #41218 documents the 5s/10s wait failure mode for slow language servers. TermAgent does not copy that blocking wait behavior.

Corrected the session-log interpretation: the first `main.cpp` write attempt failed because the file had not yet been read; the subsequent successful write call took 7.873 seconds and its tool result showed that the file mutation succeeded while the 5-second diagnostic wait timed out. The five user-reported physical Termux clangd tests had already passed before this correction.

Added tracker regressions for non-terminal caller wait expiry, late publication after a timed-out run, and rejection after cancellation; coordinator coverage for delayed `publishDiagnostics` and one-time delivery; and Agent coverage proving late diagnostics are attached before the next provider request. `npm run build` PASS; focused diagnostic/coordinator/Agent/navigation regression: **24/24 PASS**. Expanded Phase 16A transport/manager/documents/navigation/config/recovery/catalog, Agent, diagnostics, retrieval and Phase 2 context compatibility: **118/118 PASS**, zero failures/skips/cancellations. `node scripts/verify-dist.mjs` reports release artifacts verified. The full repository suite was not run. Clean extraction `/tmp/termagent-clean-verify` rebuilt successfully, passed `verify-dist`, repeated **118/118** focused tests and matched all **388/388** packaged `dist/` files byte-for-byte. The verified ZIP has **1,310 entries**, includes `src/release/targets.mjs`, excludes top-level generated `release/`, `.git/`, `node_modules/`, `.termagent/` and root `RESUME.md`; ZIP integrity and SHA-256 pass. `npm pack --dry-run` reports 405 package files (813,274 packed / 3,592,581 unpacked bytes). Physical Termux repeat-write acceptance remains open.

Research: `docs/research/PHASE16A-OPENCODE-OPENCLAUDE-ASYNC-DIAGNOSTICS-2026-12-05.md`. Phase report: `docs/phases/PHASE16A-DIAGNOSTIC-WAIT-ASYNC-PUBLICATION-2026-12-05.md`.

---

# 2026-12-05 — Phase 16A.6 durable LSP process recovery

Added `src/lsp/lifecycle.ts` to persist a private per-workspace journal for the existing LSP manager. The journal records the owning TermAgent host/PID/Linux process-start identity and bounded server process metadata: server ID, child PID, process-group ID, child process-start identity, canonical server working directory and start time. It deliberately excludes `ChildProcess` instances, stdin/stdout/stderr handles, JSON-RPC transport/connection state, negotiated capabilities, commands, arguments, environment variables and initialization options. Trusted configuration remains the authority for server definitions.

At workspace-runtime initialization, recovery takes the existing `acquireProcessLock` and scans only runtime journals for that canonical workspace. It skips a journal while its prior owner is alive. On Linux, it signals an orphan process group only when the child PID's boot-ID/start-tick identity, process-group ID, session ID and real cwd still match the record and the cwd remains inside the workspace. If the PID has been reused or identity is unavailable/mismatched, it never signals the process. Cleanup reuses the existing `terminateProcessGroup`; no new process control primitive or dependency was added. Runtime-specific journals let concurrent active runtimes coexist without reaping one another.

A fresh runtime never revives old protocol state: it creates normal manager instances from the latest trusted configuration, remains stopped/lazy, and starts a fresh child only on the next matching file operation. Normal shutdown removes the journal after server cleanup. A failed cleanup/journal update retains the record for a future owner to retry. Linux `/proc` identity is the supported automatic orphan-recovery path, including the Linux kernel used by Termux. Other platforms fail closed when equivalent identity cannot be proven and do not attempt stale process-group signalling. Physical Termux/Android acceptance remains open. A narrow crash interval remains between OS spawn success and completion of the durable journal write; the write occurs before LSP initialize, and failure to persist triggers child cleanup. Node process APIs cannot make the identity check and signal atomic, so identity is checked immediately before the bounded process-group cleanup.

Upstream study: OpenClaude's pinned `LSPServerManager`/`LSPServerInstance` centralizes extension routing, lazy process ownership, bounded recovery and shutdown; OpenCode's inspected LSP service is also runtime-scoped, and its V2 porting issue identifies process ownership/configuration and cleanup as migration scope. Neither inspected upstream source provided a durable serialized live-process handle; TermAgent adapts their lifecycle ownership while adding a metadata-only recovery journal. Reports: `docs/research/PHASE16A6-OPENCODE-OPENCLAUDE-LSP-PROCESS-RECOVERY-2026-12-05.md` and `docs/phases/PHASE16A6-LSP-DURABLE-PROCESS-RECOVERY-2026-12-05.md`.

Focused regression: **106/106 PASS** across Phase 16A transport/manager/document/navigation/config/recovery, Agent sync/navigation tools, diagnostics, LSP retrieval and Phase 2 repository retrieval compatibility. The four new Phase 16A.6 cases prove recovery after abrupt TermAgent SIGKILL, normal shutdown journal removal, live-owner concurrency protection, PID-reuse mismatch non-signalling, and fresh lazy launch from current trusted config after recovery. `npm run build` and `node scripts/verify-dist.mjs` pass. Full repository tests were not run, in accordance with the phase-focused test cadence. The final source ZIP has **1,212 entries**, including **386 `dist/` files** and `src/release/targets.mjs`, excluding generated top-level `release/`, `.git/`, `node_modules/`, `.termagent/` and root `RESUME.md`; ZIP integrity and the separate SHA-256 sidecar pass. Clean extraction rebuild and verifier pass; extracted focused tests repeat **106/106**, and all **386/386 `dist/` files** are byte-identical. `npm pack --dry-run --json` reports **403 files / 806,165 packed bytes / 3,564,187 unpacked bytes**. Physical Termux/Android acceptance remains open.

---

# 2026-12-04 — Phase 16B.1 Web-tool upstream parity

Replaced `src/tools/web.ts` with the expanded implementation supplied for this continuation, then compared and extended it against pinned OpenCode and OpenClaude implementations. Preserved TermAgent's existing dependency-free ToolRegistry/PermissionGate/network-permission/cancellation/ToolOutputStore architecture and its DNS pinning and public-address restrictions.

Expanded `web_search` beyond Exa/SearXNG/custom with Exa hosted MCP, Firecrawl MCP, Parallel MCP, Tavily, TinyFish MCP (including session initialization), Ollama local/hosted, You.com, Jina, Brave, Bing, Mojeek, Linkup, AnySearch and Keenable. Keyless search retains the Exa MCP → DuckDuckGo HTML → DuckDuckGo Lite chain. Added upstream Exa objective/source metadata, SSE/JSON response parsing, quota metadata recognition, request spacing and cooldown; normalized additional result shapes and publication metadata. Provider-specific auth headers are applied, credentials are redacted, and model-provider keys are never reused for search. `auto` adds an explicit permission-visible fallback chain with Retry-After-aware cooldown, immediate 401/403 surfacing and no fan-out on valid empty results. AnySearch and Keenable are explicit-only.

Expanded `web_fetch` from the supplied implementation with OpenCode-compatible timeout configuration and raw HTML mode, retaining bounded decoded-byte handling, gzip/deflate/Brotli, charset decoding, robust HTML-to-Markdown/plain-text extraction, metadata, paging/cache, and transient retry. Existing TermAgent SSRF controls remain stricter than upstream cross-site redirect traversal: only same-site redirects are followed and each hop is revalidated.

Focused Phase 16B/16B.1 web suite: **47/47 PASS**. Full official package test suite: **1,242/1,242 across 139 files** (136 root test files and 3 MCP files). Supplemental agent/context/protocol/experimental suites: **138/138 across 20 files**. Combined: **1,380/1,380 across 159 files**, zero failures, skips or cancellations. `npm run build` and `node scripts/verify-dist.mjs` pass; distribution contains **366 files**. `npm pack --dry-run --json` reports **383 files / 766,311 packed bytes / 3,384,347 unpacked bytes**; package declares no runtime, development or optional dependencies.

The phase guide, protocol guide, project README, TODO and this progress record capture the behavior and open acceptance boundary. Live provider interoperability/billing/quota behavior and physical Termux/Android testing remain unverified. PDF/binary extraction, authenticated browser sessions, JavaScript rendering and provider-management UI remain outside this increment.

Phase report: `docs/phases/PHASE16B1-WEB-TOOLS-UPSTREAM-PARITY-2026-12-04.md`. Upstream research: `docs/research/PHASE16B1-OPENCLAUDE-OPENCODE-WEB-PROVIDER-PARITY-2026-12-04.md`. Provider and security contract: `docs/protocol/WEB-TOOLS.md`.

Source ZIP: `TermAgent-1.18.0-Phase16B1-Web-Tools-Upstream-Parity-2026-12-04.zip` (**1,156 entries**, including 366 `dist` files; excludes generated top-level `release/`, `.git/`, `node_modules/`, `.termagent/` and root `RESUME.md`; retains `src/release/targets.mjs`). ZIP CRC and SHA-256 are verified; the checksum is distributed as a sidecar.

---

# 2026-12-03 — Phase 16B Web tools

Completed Phase 16B by adapting the web/search tool boundaries studied in OpenCode, OpenClaude and Twigpine/Zero. The research report is `docs/research/PHASE16B-OPENCLAUDE-OPENCODE-ZERO-WEB-TOOLS-ADAPTATION-2026-12-03.md`; the operator setup/behavior guide is `docs/protocol/WEB-TOOLS.md`.

Added `web_fetch` to the existing built-in registry and conditional `web_search` registration for Exa, SearXNG and a generic JSON search endpoint. Search supports normalized URL/title/snippet results, bounded output, allow/block domain filters, strict result URL validation and configured-key redaction. Fetch is limited to public standard-port HTTP(S), validates every DNS answer, pins the chosen IP, blocks private/special-use IPv4 and IPv6 targets, manually validates same-origin redirects, bounds response size/time, rejects binary/unsupported encodings, converts HTML with the existing dependency-free implementation and redacts URL query values. Remote web content is labeled untrusted.

Both tools use the existing `ToolRegistry`, `PermissionGate`, cancellation signal and `ToolOutputStore`. Added `network` permission with forced approval even in auto mode; global deny blocks network access unless an explicit allow rule applies. Child-agent catalogs hide network tools under deny while honoring tool/action/resource-scoped operator allow rules. No new runtime dependency or parallel web service/result store was introduced.

Verification: **1,217/1,217 official tests across 139 files**, **138/138 supplemental tests across 20 files**, **1,355/1,355 combined**; zero failures/skips/cancellations. Final focused Phase 16B suite: **22/22**. `npm run build`, `node scripts/verify-dist.mjs` and all 8 Web View/prototype JavaScript syntax checks pass. `npm pack --dry-run`: 383 files / 746,505 packed bytes / 3,308,085 unpacked bytes, with zero dependencies. Clean-extraction rebuild is byte-identical (**366/366 `dist` files**). Source ZIP: 1,241 entries / 1,154 files / 366 distribution files; ZIP integrity and SHA-256 sidecar pass. See `docs/phases/PHASE16B-WEB-TOOLS-2026-12-03.md` and the archive checksum sidecar. Live provider interoperability/billing and physical Termux/Android acceptance remain open.

---

# 2026-12-01 — Phase 14J-D32 MCP Roots and legacy server-request routing

Resumed from the D31 archive, restored the packaged source, and inspected the existing MCP client/manager and config/API projections. Upstream study covered OpenCode's roots opt-out and workspace handler, OpenClaude's typed `ListRootsRequestSchema` handler, and the official 2025-11-25 and 2026-07-28 Roots specifications. D32 follows the upstream legacy behavior without inventing the modern input-request protocol.

Legacy `initialize` advertises `capabilities.roots: {}` by default. A per-server `roots: false` opts out. `roots/list` returns one root for the active TermAgent workspace using `pathToFileURL` and a workspace basename; special path characters are escaped. The child process `cwd` is not substituted for the workspace. Server-initiated JSON-RPC requests are dispatched before response correlation, so request IDs are preserved. Stdio and legacy Streamable HTTP session responses use the existing transport; HTTP replies carry the MCP protocol/session headers and can refresh the existing OAuth credential. Unsupported requests receive `-32601`; malformed `roots/list` parameters receive `-32602`.

Modern `2026-07-28` discovery does not advertise Roots: the current specification places Roots access inside `InputRequiredResult`/`inputRequests`, which remains unsupported. Config validation, plugin parsing, SDK draft typing, manager snapshots and the `mcp-roots` feature flag reflect the opt-out/effective setting.

Focused D32 Roots suite: **5/5 PASS**. Official package inventory: **1,195/1,195 across 138 files** (135 root files plus three `tests/mcp` files), zero failures/skips/cancellations. Supplemental nested agent/context/protocol/experimental UI suites: **138/138 across 20 files**. Combined: **1,333/1,333 across 158 files**. Tests were run serially in bounded per-file batches; a combined supplemental invocation exceeded its outer command window, then the suite passed in smaller batches. `npm run build`, `node scripts/verify-dist.mjs` and all 8 Web View/prototype JavaScript syntax checks pass. A clean extraction rebuilds `dist` byte-identically (**364/364 files**). `npm pack --dry-run --json` reports **381 files / 3,270,763 unpacked bytes**; `package.json` declares no runtime, development or optional dependencies. The final source ZIP has passed integrity and SHA-256 verification; it excludes generated top-level `release/`, `.git/`, `node_modules/`, `.termagent/` and root `RESUME.md`, while retaining `src/release/targets.mjs`. Live third-party and physical Termux/Android/browser acceptance remain open.

Phase report: `docs/phases/PHASE14J-D32-MCP-ROOTS-2026-12-01.md`. Upstream research: `docs/research/PHASE14J-D32-OPENCLAUDE-OPENCODE-MCP-ROOTS-2026-12-01.md`. Protocol guide: `docs/protocol/MCP-ROOTS.md`.

---

# 2026-11-30 — Phase 14J-D31 MCP per-resource subscriptions

Resumed the D30 MCP connection baseline and inspected the existing `MCPClient`, `MCPManager`, daemon API/HTTP routes and typed SDK before changing behavior. Researched OpenCode's per-connection MCP client and capability-gated listener model, OpenClaude's existing MCP SDK transport/client usage, the official MCP 2026-07-28 subscriptions specification and the TypeScript SDK subscription guide. D31 extends the established connection and manager instead of adding a new transport or watcher.

Modern connections now include selected resource URIs in `subscriptions/listen` as `notifications.resourceSubscriptions`; acknowledgement and every notification are correlated through `io.modelcontextprotocol/subscriptionId`. The client validates that the server-honored URI set is a subset of what TermAgent requested. Listener replacement awaits cancellation and suppresses only late acknowledgements from known cancelled request IDs. Legacy connections use `resources/subscribe` and `resources/unsubscribe`; resource update notifications are accepted only for locally subscribed URIs.

`MCPManager` owns desired URIs and restores them after connection replacement. The daemon exposes status, subscribe/unsubscribe and a bounded 256-entry process-local metadata-only update feed. Feed records expose server, URI, timestamp and monotonic process-local sequence, never resource contents; cursor metadata exposes the retained-window boundary. The state is in-memory and does not survive daemon restart. New typed SDK methods and route scopes use `provider:read` for status/feed and `provider:manage` for mutations.

Focused D31 protocol and API regression coverage: **6/6 PASS**. Official package test inventory: **1,190/1,190 across 137 files** (135 root files plus two `tests/mcp` files), zero failures, skips or cancellations. Supplemental nested agent/context/protocol/experimental UI suites: **140/140 across 20 files**. Combined: **1,330/1,330 across 157 files**. Tests were run serially in bounded batches; the monolithic `npm test` command exceeded the outer execution window when attempted as one process, so the final package count is the sum of the completed per-file TAP results. `npm run build`, `node scripts/verify-dist.mjs` and all 8 Web View/prototype JavaScript syntax checks pass. A clean extraction rebuilds `dist` byte-identically (**364/364 files**). `npm pack --dry-run --json` reports **381 files / 734,839 packed bytes / 3,263,731 unpacked bytes**; `package.json` declares no runtime, development or optional dependencies. The final source ZIP has **1,231 entries**, includes 364 `dist` files and `src/release/targets.mjs`, and contains no generated top-level `release/`, `.git/`, `node_modules/`, `.termagent/` or root `RESUME.md`. ZIP integrity and its SHA-256 sidecar pass. Live third-party and physical Termux/Android/browser acceptance remain open.

Phase report: `docs/phases/PHASE14J-D31-MCP-RESOURCE-SUBSCRIPTIONS-2026-11-30.md`. Upstream research: `docs/research/PHASE14J-D31-OPENCLAUDE-OPENCODE-MCP-RESOURCE-SUBSCRIPTIONS-2026-11-30.md`. Protocol/API guide: `docs/protocol/MCP-RESOURCE-SUBSCRIPTIONS.md`.

---

# 2026-11-30 — Phase 14J-D30 MCP resources and prompts

Resumed from the completed D29 OAuth baseline and inspected TermAgent's MCP client/manager, daemon runtime, API route table, client SDK, standalone REPL and daemon-attached terminal command path. Studied OpenCode's typed per-connection capability/catalog operations (`packages/core/src/mcp/client.ts`, `connection.ts`), OpenClaude's resource pagination and list/read tools plus prompt-to-command projection, and the official MCP 2026-07-28 subscriptions specification/TypeScript SDK. Adapted those behaviors into the existing connection manager, ToolRegistry, PermissionGate and daemon ownership model; no second MCP runtime and no new dependencies.

D30 adds bounded/paginated resource, resource-template and prompt discovery; `resources/read` and `prompts/get`; read-only catalog helper tools; namespaced prompt slash commands in standalone and daemon-attached terminals; and read-scoped daemon/API SDK catalog and execution routes. Modern `subscriptions/listen` checks acknowledgement and subscription-ID correlation, handles graceful completion, refreshes changed catalogs and performs bounded reconnect; legacy stdio/HTTP notification paths remain supported. External metadata and content are sanitized and size-bounded, terminal escapes are removed, binary/image/audio bodies are not forwarded as raw data, and prompt/resource content is explicitly marked untrusted. Remote MCP server tools remain write/edit-risk; only TermAgent-generated list/read helpers are read-only.

Focused D30 protocol/catalog suite: **7/7 PASS**. Official package test inventory: **1,185/1,185 across 136 files** (135 root files plus the `tests/mcp` D30 suite). Additional nested agent/context/protocol/experimental UI test suites: **140/140 across 20 files**. Combined: **1,325/1,325 across 156 files**, zero failures, skips or cancellations. The full package inventory was run in bounded sequential batches because the monolithic runner previously exceeded its outer execution window. Build and release gates are recorded below after final verification.

Phase report: `docs/phases/PHASE14J-D30-MCP-RESOURCES-AND-PROMPTS-2026-11-30.md`. Upstream research: `docs/research/PHASE14J-D30-OPENCLAUDE-OPENCODE-MCP-RESOURCES-PROMPTS-2026-11-30.md`. Protocol and API guide: `docs/protocol/MCP-RESOURCES-PROMPTS.md`.

Release verification: TypeScript build and distribution verification pass; all 8 Web View/prototype JS files pass syntax checks; `dist` rebuilds identically from a clean extraction (**364/364 files**); `npm pack --dry-run` reports **381 files / 729,981 packed bytes / 3,236,457 unpacked bytes**. No dependencies are declared. The source ZIP contains 1,226 entries (364 distribution files), excludes generated top-level `release/`, `.git/`, `node_modules/`, `.termagent/` and root `RESUME.md`, preserves `src/release/targets.mjs`, and has a separately verified SHA-256 sidecar. Live external MCP server and device/browser tests remain unverified.

---

# 2026-11-30 — Phase 14J-D29 MCP OAuth 2.1 and credential lifecycle

Resumed from the completed D28 MCP lifecycle baseline. Studied OpenCode's `packages/core/src/mcp/oauth.ts` and MCP client auth path; OpenClaude's `src/services/mcp/auth.ts`, MCP client and refresh-lock implementation; and the official MCP 2026-07-28 authorization, client-registration and security specifications. D29 adapts these features into the existing TermAgent `MCPManager`, D5 provider OAuth helpers, D1 provider credential store, daemon REST API and typed client SDK. No parallel credential store or permission system and no new dependencies.

Remote Streamable HTTP MCP now supports RFC 9728/RFC 8414/OIDC metadata discovery, public pre-registered client IDs, configured CIMD when advertised, and public DCR when advertised. Authorization uses PKCE S256, random state and the RFC 8707 resource indicator. Callback origin/path/state/issuer are verified. Credential identity is bound to server name, canonical MCP URL and authorization-server issuer; token refresh reuses the existing cross-process refresh lock/CAS and `invalid_grant` revocation. MCP config/API projections retain only non-secret metadata and opaque credential references. The terminal `/mcp auth` flow accepts a pasted complete redirect URL; daemon routes support start/status/complete/cancel with provider scopes. A 401 can trigger one refresh/retry; a 403 insufficient-scope challenge is surfaced for explicit reauthorization.

The manager's generation fencing and cancellation signal now abort discovery, registration and token exchange, and clean up credentials if cancellation races persistence. Focused D29/D28/D5 OAuth and 14C route/SDK parity suites: **51/51 PASS**. Full package test inventory: **1,178/1,178 across 135 top-level test files**; additional nested agent/context/protocol/experimental UI suites: **138/138 across 20 files**. Combined automated coverage: **1,316/1,316 across 155 files**. `npm run build`, `scripts/verify-dist.mjs`, `npm pack --dry-run`, Web View JavaScript syntax checks and clean-extraction byte-identical comparison all pass (364 distribution files). The final source ZIP contains 1,221 entries (364 distribution files), passes ZIP integrity and SHA-256 verification, excludes generated/runtime-private paths, and retains `src/release/targets.mjs`. Live third-party authorization-server interoperability and physical Termux/Android/browser acceptance are not claimed. See `docs/phases/PHASE14J-D29-MCP-OAUTH-2.1-AND-CREDENTIAL-LIFECYCLE-2026-11-30.md`, `docs/research/PHASE14J-D29-OPENCLAUDE-OPENCODE-MCP-OAUTH-ADAPTATION-2026-11-30.md` and `docs/protocol/MCP-OAUTH.md`.

---

# Prior checkpoint — Phase 14J-D28 MCP lifecycle and transport upgrade

D28 implemented stdio and Streamable HTTP MCP transports, modern/legacy protocol negotiation, catalog refresh, cancellation-safe lifecycle, secure config persistence, `/mcp` management and write/edit classification for every external MCP tool. The complete D28 implementation and verification are preserved in its dedicated phase report and upstream research document.

---


Removed the Markdown `SKILL.md` pattern scanner instead of continuing to add exceptions for third-party skill content. Skill text is a user-selected trust decision. The scanner and its status metadata are removed from catalog discovery, slash-command registration, local loading, pure-registry install/cache/verification, `/doctor`, and the management UI. The actual enforcement boundaries remain: caller-aware invocation controls, registry trust approvals, source/version/digest identity, revocation, bounded remote transport and file size, regular-file checks, path/realpath containment, and SHA-256 verification. D26's permission-gated custom-command shell runner and bounded workspace-contained `@file` handling are retained.

Phase report: `docs/phases/PHASE14J-D27-REMOVE-MARKDOWN-SKILL-CONTENT-SCANNER-2026-11-28.md`. Upstream research: `docs/research/PHASE14J-D27-OPENCODE-OPENCLAUDE-LAYERED-SKILL-SECURITY.md`.

---

# 2026-11-27 — Phase 14J-D23 skill command parity and discovery

Resumed from the D22 source baseline and studied the current OpenCode skill slash-command discovery/registry behavior and OpenClaude skill loading, frontmatter, legacy command folders and argument substitution. D23 connects TermAgent's canonical skill catalog/loader to the existing `CustomCommand` registry instead of adding a second command runtime.

User-invocable skills now appear as direct slash commands (`/unslop <prompt or user message>`) in standalone and daemon-attached clients; `/skill <id> [arguments]` remains available. Completion carries the skill description and argument hint. Built-in and explicit custom commands win over generated aliases; blocked skills are not registered. Model-disabled skills remain manually invocable but are excluded from model-facing discovery. Missing `user-invocable` defaults to true; explicit false disables direct human invocation. Skill `allowed-tools` reaches the existing Agent allowlist. The `search_skills`/`skill`/`use_skill` tools are registered in standalone and daemon runtimes, and the daemon preserves the selected skill ID through queued prompt metadata.

Catalog compatibility includes TermAgent/OpenCode/OpenClaude/Agent Skills/Claude-compatible project and user roots with nearest project precedence, legacy Markdown commands, and directory-style `SKILL.md` command definitions. The parser supports quoted arguments, `$ARGUMENTS`, positional/indexed/named placeholders and skill-directory context without shell execution or a new dependency. Existing digest, root containment, registry revocation and security checks remain in the canonical loader.

Verification: focused skill/catalog/custom-command/completion suites **39/39 PASS**; complete root test inventory **1,154/1,154 PASS across 129 files**, executed in eight bounded batches (zero failures, skips or cancellations after rerunning the one corrected source-hygiene batch). TypeScript build, `scripts/verify-dist.mjs`, Web View JavaScript syntax, CLI version `1.18.0`, and npm package dry-run (**375 files; 689,213 bytes packed; 3,033,088 bytes unpacked**) pass. The source ZIP contains **1,107 entries**, excludes generated top-level `release/`, `node_modules/`, `.git/`, `.termagent/` and root `RESUME.md`, and passes ZIP integrity; its adjacent `.zip.sha256` sidecar records the checksum. Fresh extraction rebuilds and verifies; focused skill and release-hardening tests pass **45/45**, and all **358/358** `dist/` files are byte-identical. The queue-write stress test had one transient 19/20 result on its first extracted run; three isolated retries and the complete six-test file passed. Physical Termux/Android slash-command interaction remains an external validation gate.

Phase report: `docs/phases/PHASE14J-D23-SKILL-COMMAND-PARITY-AND-DISCOVERY.md`. Upstream research: `docs/research/PHASE14J-D23-OPENCODE-OPENCLAUDE-SKILL-COMMAND-ADAPTATION.md`. Remaining skill-system follow-up: embedding-based search, complete YAML support, global-root live cache invalidation measurement, and security scanner context-aware false-positive evaluation.

---

# 2026-11-27 — Phase 14J-D22 ESC overlay dismissal and active-turn interruption

Resumed from the completed D21 source and inspected the current PromptEditor, TerminalUI, standalone REPL and daemon-attached client paths. Compared OpenCode's current `session.interrupt` prompt command and session interrupt API with its reported dialog-focus and raw-ESC parser regressions. Reviewed OpenClaude's public TUI/input changelog and background-session lifecycle; no equivalent public foreground ESC-interrupt contract was found, so no such behavior was inferred or attributed to it.

Fixed split stdin ownership by making `TerminalUI.syncTurnInputOwnership()` attach only one input listener and defer completely to PromptEditor while the editor is reading. Both standalone and daemon-attached editors now register Ctrl+E/Ctrl+O and route keys to the topmost inspector overlay. ESC closes an active inspector first; the next standalone ESC interrupts the active Agent turn. With no inspector, one ESC interrupts directly. Active-turn ESC is checked before Vim insert-mode handling, while idle ESC still returns Vim to normal mode when the callback declines. CSI/navigation/mouse/paste controls are distinguished from bare ESC and coalesced ESC bursts are tested.

Standalone interruption aborts the existing turn controller and propagates through the Agent execution signal. In daemon-attached mode the same controller's one-shot abort listener invokes the existing authenticated `client.interrupt(session.id)` method, cancelling the server-owned run. No second input framework, cancellation protocol or dependency was added. D21 execution limits, loop guards, exploration guidance and file editing were not changed.

Verification: the combined D22 input/UI/inspector/TTY/daemon-client suite passes **65/65**; latest input test file passes **8/8** including raw TTY control-byte routing; adjacent CLI/production-PTY/permission/daemon-owner/live-activity/multi-client suites pass **43/43**. The complete current root inventory across **128 files** passes **1,109/1,109** in nine bounded groups: first 16 files split into 71/71 and 55/55 to stay within command windows, plus seven already-green groups of 181, 131, 107, 166, 118, 180 and 100 tests. Zero failures, skips or cancellations. TypeScript build, `scripts/verify-dist.mjs`, all `web/app/*.js` syntax checks, CLI `1.18.0` and npm package dry-run (371 files) pass. Fresh-extraction results are recorded below after the final archive. Physical Termux/Android keyboard, SSH/tmux and external keyboard validation remains open.

Upstream research: `docs/research/PHASE14J-D22-OPENCODE-OPENCLAUDE-TUI-INPUT-OWNERSHIP.md`. Phase report: `docs/phases/PHASE14J-D22-ESC-OVERLAY-AND-ACTIVE-TURN-INTERRUPTION.md`.

---

# 2026-11-27 — Phase 14J-D21 long-run execution and targeted editing

Resumed from the completed D20 source and researched OpenClaude's optional custom-agent `maxSteps` behavior and OpenCode's separation between exact targeted edit and whole-file write. Adapted those contracts to TermAgent's existing `Agent`, `ExecutionWorkflow`, specialist-worker, semantic-loop-guard and file-mutation components; no parallel execution or mutation framework and no new dependency were introduced.

Removed default interactive/autonomous/specialist total step ceilings: `maxToolRounds` now defaults to 0/unlimited, custom agent `steps` and positive environment/config values remain explicit opt-ins, and autonomous work no longer defaults to 40 steps. Read-only/write-only round-count stops and workflow no-progress ceilings are disabled by default. Exact identical calls and semantic exploration no-progress now default to 32; semantic nudge/constrain begin at 8/16. The no-progress thresholds remain configurable, meaningful progress resets the semantic streak, and operational shell/write rounds are not counted as exploration stagnation.

Build-mode exploration no longer repeatedly injects broad guidance after a read. When a real exploration intervention occurs during implementation, it explicitly directs the agent to continue from prior context and take the next concrete implementation/verification step, inspecting only the uncertainty blocking it. Explore mode and autonomous planning retain structured discovery guidance.

Changed `edit_file` so it does not require the model to read an entire existing file first. It reads live bytes while holding the existing path mutation lock, checks exact unique `oldText` by default (or explicit replace-all), preserves BOM/line endings, rejects stale/missing/ambiguous anchors, and commits only against the content hash it inspected. `write_file` remains protected by the complete-read requirement because it replaces the whole file.

Focused verification: **125/125 PASS** across Agent, specialist, semantic guard, workflow, exploration, read-cache and file-mutation tests. This includes 60+ tool-round and 45+ autonomous-step behavior, explicit-cap finalization, default 32-round exact/semantic protection, Build-specific nudges, a 12,000-line targeted edit without a prior full read, and preserved full-read protection for whole-file overwrite. The complete root test inventory passes **1,101/1,101** across **128 test files**, executed in eight bounded batches (zero failures, skips or cancellations). Release gates pass: TypeScript build, `verify-dist`, Web View JavaScript syntax, CLI `1.18.0`, and npm package dry-run (**371 files**). The D21 source archive contains **1,182 files** and is approximately **3.9 MiB**; it excludes generated top-level `release/`, `node_modules/`, `.git/`, `.termagent/` and root `RESUME.md`, while retaining `src/release/targets.mjs`. Fresh extraction rebuilds successfully, passes `verify-dist` and the focused suite (**125/125**), passes Web View syntax and CLI checks, and reproduces all **354/354** compiled `dist/` files byte-for-byte. The adjacent `.zip.sha256` file records the archive checksum. Archive: `TermAgent-1.18.0-Phase14J-D33-Long-Run-Execution-and-Targeted-Editing-2026-11-27.zip`.

Upstream references and implementation mapping: `docs/research/PHASE14J-D21-OPENCODE-OPENCLAUDE-LONG-RUN-AND-EDITING-ADAPTATION.md`. Phase specification: `docs/phases/PHASE14J-D21-LONG-RUN-EXECUTION-AND-TARGETED-EDITING.md`. Issue 2 (ESC/TUI behavior) is intentionally untouched.

---

# 2026-11-27 — Phase 14J-D20 formal acceptance audit

Resumed from the checksum-verified D19 source archive, inspected the repository guidance and current provider/Agent/router code, and rechecked the D19 OpenCode/OpenClaude protocol-parity research. Reviewed OpenCode's current attachment documentation and its distinction between accepting a file and proving that the chosen model/provider can consume that media. Adapted this invariant to TermAgent's existing adapter registry and immutable route authority; no parallel provider runtime or new dependency was added.

Closed an integration defect where D19 had added native image/document lowering to Anthropic, Gemini/Vertex and OpenAI Chat Completions, but the older D14 Agent guard still admitted new media only for Bedrock. `Agent.run()` now checks the registered adapter's declared image/document protocol capabilities before persistence and rejects images for models explicitly declared `vision: false`. The registry carries optional `documentInput` metadata (model-dependent for OpenAI-compatible, Anthropic and Gemini; supported for Bedrock). Runtime route creation carries image/document flags; smart routing sees non-text input and selects the strong model slot. The immutable `ProviderRouter` plan filters every fallback candidate by the same media capabilities and fails before provider invocation when no compatible route exists.

Resolved four previously recorded repository regressions: restored the exact Web View v4 CSS foundation prefix by moving attachment rules into the extension section; corrected the permission-shutdown, live-activity and multi-client tests to stub the selected provider behind the stable routing facade. No production routing behavior was replaced to satisfy the tests. The D14 phase report now marks its original Bedrock-only attachment admission as a historical boundary superseded by D19/D20.

Verification: D20 focused **6/6 PASS**; final complete Phase 14J suite **250/250 PASS**, zero failures/skips/cancellations. The full **128-file** repository inventory completed **1,092/1,092 PASS** before the final route-filter regression test was added. The final post-filter Phase 14J family was rerun and passed 250/250. A second complete root-suite invocation exceeded the grouped execution window, so no final post-filter aggregate for all root files is claimed. The four formerly failing files each pass in isolation (8/8, 9/9, 2/2 and 1/1). Build, dist verification, Web View syntax, CLI `1.18.0`, npm pack dry-run (371 files; 678,406 packed bytes) and clean-extraction gates pass. The verified D20 ZIP contains 1,094 entries; fresh extraction rebuilds and passes Phase 14J 250/250, with all 354 `dist/` files byte-identical. Live cloud credentials and physical Termux/Android validation are not claimed. See `docs/phases/PHASE14J-D20-FORMAL-ACCEPTANCE-AUDIT.md` and `docs/research/PHASE14J-D20-OPENCODE-OPENCLAUDE-ACCEPTANCE-ADAPTATION.md`.

---

# 2026-11-24 — Phase 14J-D18 provider stream reliability

Resumed from the checksum-verified D17 archive and inspected the current Agent retry boundary, shared retry classifier, native OpenAI-compatible/Anthropic/Gemini SSE parsers and Bedrock EventStream parser. Compared the implementation with OpenCode's `model-retry.ts`, provider error classifier and session runner output-aware retry policy, and OpenClaude's bounded retry loop, stream reader cancellation/trace handling and separate Vertex transports. Research and exact upstream links are recorded in `docs/research/PHASE14J-D18-OPENCODE-OPENCLAUDE-PROVIDER-STREAM-RELIABILITY.md`.

Fixed the streamed-output replay hazard in `src/agent/agent.ts`: each physical attempt records whether text or reasoning crossed the callback boundary. Failures after caller-visible output are tagged `safeToRetry: false`; pre-output failures remain eligible for the existing bounded retry. Deferred text stays buffered until a successful provider turn is ready to flush. Extended `src/util/retry.ts` to traverse a bounded nested cause chain, recognize Undici headers/body/connect/socket timeouts, broken pipes and transient provider-native error codes, and fail closed for aborts, explicit unsafe retry, account quota exhaustion and deterministic 4xx rejections. Added `ProviderStreamError` and native error-frame mapping in OpenAI-compatible, Anthropic, Gemini/Vertex and Bedrock adapters. D17 Vertex platform GET-only retry and no-replay mutation/prediction policy is unchanged. No new dependency or provider runtime was added.

Verification: D18 focused **9/9 PASS**; combined D18 + 13N-F + Bedrock regression files **48/48 PASS**; complete Phase 14J **236/236 PASS** across 221 top-level tests and nested assertions; full repository inventory **1,075/1,079 PASS** across all 126 test files (four unchanged D17 baseline failures, zero skips/cancellations); `npm run build`, `scripts/verify-dist.mjs`, all `web/app/*.js` syntax checks, CLI `1.18.0` and `npm pack --dry-run` (371 files, 675.1 kB packed) PASS. The four existing failures are the D14 CSS foundation assertion, D14E.1 graceful permission-shutdown timeout, D14F.6 external fixture fetch, and D14I Undici stream termination. No D18 or Phase 14J test failed. Release archive `TermAgent-1.18.0-Phase14J-D18-Provider-Stream-Reliability-2026-11-24.zip` contains 1,088 file entries (3,943,930 compressed bytes; 10,966,734 uncompressed bytes). The external SHA-256 checksum file validates. The ZIP excludes generated top-level `release/`, `node_modules/`, `.git/`, `.termagent/` and root `RESUME.md`, while retaining `src/release/targets.mjs`. Fresh extraction build, distribution verification, Web View JS syntax, CLI `1.18.0` and Phase 14J **236/236** pass; all 354 `dist/` files are byte-identical. Package and clean-extraction verification are complete. Live provider and physical Termux/Android acceptance are not claimed.

---

# 2026-11-23 — Phase 14J-D17 Google Vertex retry resilience

Resumed from the checksum-verified D16 archive and first inspected the repository guidance, D16 phase/research notes, provider architecture and existing retry implementation. Compared the current OpenCode `model-retry.ts` and V2 session contract with OpenClaude's dedicated Vertex gateway, Gemini/Anthropic Vertex transports and ADC resolver. Adapted the proven bounded retry, provider-directed delay, cancellation and safe-one-shot principles without creating a new retry subsystem or changing either Vertex message protocol.

Moved the generic reusable retry implementation to `src/util/retry.ts` while preserving `src/agent/retry.ts` as a compatibility re-export. Provider-directed `Retry-After` is now a capped 15-minute minimum over local backoff; transient socket/network-path errors are recognized, and cancellation/explicitly unsafe partial output remain non-retryable. The D16 Vertex platform client now keeps response headers when constructing `ProviderHttpError`, retries only idempotent `GET` calls (two retries after the initial attempt), and resolves ADC credentials separately for each physical retry. Billable POST predictions/embeddings/image generation and all POST/PATCH/DELETE lifecycle operations are not automatically replayed. Added regression coverage for throttling, socket reset, response metadata, bounded attempts, cancellation, ADC re-resolution and no-replay of billable/mutating requests. Updated architecture, TODO, phase and upstream-research documentation. No dependency was added.

Verification: D17 focused tests **7/7 PASS**; complete Phase 14J suite **227/227 PASS** across 212 top-level tests and nested assertions. All **125** repository test files were exercised in bounded groups: **1,066/1,070 PASS**. Four previously recorded baseline failures remain: `phase14d-webview.test.mjs` exact v4 stylesheet-prefix assertion; `phase14e1-permission-resolver.test.mjs` graceful-shutdown pending-permission timeout; `phase14f6-live-activity.test.mjs` external fixture `fetch failed`; and `phase14i-live-agent-multiclient.test.mjs` Undici `terminated`. No D17 or Phase 14J failure occurred. The all-at-once `npm test` invocation exceeded the execution window without a TAP summary; the entire inventory was then exercised file-by-file/in bounded groups.

Release verification: `npm run build`, `scripts/verify-dist.mjs`, CLI `1.18.0`, all `web/app/*.js` syntax checks and `npm pack --dry-run` pass (371 files; 673,429 packed bytes; 2,976,694 unpacked bytes). Archive `TermAgent-1.18.0-Phase14J-D17-Google-Vertex-Retry-Resilience-2026-11-23.zip` contains 1,172 entries and 354 compiled `dist/` files. It excludes generated top-level `release/`, `node_modules/`, `.git/`, `.termagent/` and root `RESUME.md`, while retaining `src/release/targets.mjs`. ZIP integrity and exclusions pass. Fresh extraction rebuilds and verifies successfully; all 354 `dist/` files are byte-identical, Phase 14J is **227/227**, and npm package dry-run matches. The Google Cloud CLI and local ADC file were not present, so no real GCP invocation or physical Termux/Android validation is claimed. The D17 host increment and packaging are complete; Phase 14J external acceptance, Phase 14H and remaining Phase 14I acceptance remain open.

---

# 2026-11-23 — Phase 14J-D16 Google Vertex platform capability completion

Completed the Vertex platform capabilities explicitly deferred from D15 by adding `src/providers/google-vertex-platform.ts` as a bounded, project/location-scoped domain client over the existing D15 Google ADC resolver. The implementation does not create a second provider runtime or duplicate the Gemini/Anthropic request protocols. Upstream adaptation is recorded in `docs/research/PHASE14J-D16-OPENCODE-OPENCLAUDE-GOOGLE-VERTEX-PLATFORM-ADAPTATION.md`; the implementation and external acceptance boundary are described in `docs/phases/PHASE14J-D16-GOOGLE-VERTEX-PLATFORM-CAPABILITIES.md`.

Completed the previously deferred capabilities: Model Garden publisher-model list/detail discovery with bounded pagination, cursor-cycle protection and version/action metadata; text embeddings and multimodal Gemini Embedding 2 (`embedContent`) for text/image/PDF/video/audio; Imagen image generation with validated PNG/JPEG/WebP output saved under the workspace and served only through an authenticated file route; Model Registry inventory/get/delete with `model@version` identity; endpoint list/get/create/patch/delete, model deploy/undeploy and strict deployed-model replica/autoscaling/logging mutation; tuning-job list/get/create/cancel/rebase; long-running-operation polling; publisher-model details, EULA check/accept and model enablement; IAM policy and permission inspection. The daemon exposes typed SDK routes with `provider:read` for inspection and `provider:manage` for mutation/generation. All operations enforce project/location scoping, bounded request/response handling, redirect rejection, strict payload/resource validation, and runtime-only ADC tokens. Mutating/deploying operations in the Web View require explicit confirmation. No Google SDK or npm dependency was added.

Verification on the working source: focused D16 tests **10/10**; all D1–D16 provider/authentication tests **177/177**; complete Phase 14J family **220/220**. All 124 repository test files were exercised in bounded batches: **1,059/1,063 passed**, zero skips. The four failures are outside D16 and match the previously recorded baseline: `phase14d-webview.test.mjs` exact v4 stylesheet-prefix assertion; `phase14e1-permission-resolver.test.mjs` graceful shutdown timeout with one pending permission; `phase14f6-live-activity.test.mjs` external provider-thinking fixture `fetch failed`; and `phase14i-live-agent-multiclient.test.mjs` event-stream timeout followed by Undici `terminated`. No D16 or Phase 14J failure occurred. Final packaging: `TermAgent-1.18.0-Phase14J-D16-Google-Vertex-Platform-Capabilities-2026-11-23.zip` contains 1,079 entries (10,904,943 uncompressed bytes) and preserves the 352-file compiled `dist/`; it excludes top-level generated `release/`, `node_modules/`, `.git/`, `.termagent/` and root `RESUME.md`, while preserving `src/release/targets.mjs`. `npm run build`, `scripts/verify-dist.mjs`, all `web/app/*.js` syntax checks, CLI version `1.18.0`, and `npm pack --dry-run` pass (369 package files; 672.3 kB packed; 3.0 MB unpacked). Clean extraction rebuilds successfully; D1–D16 **177/177**, Phase 14J **220/220**, Web View syntax and distribution verification pass; all 352 extracted `dist/` files are byte-identical to the packaged build. ZIP integrity passes. Host implementation and packaging are complete; live Google Cloud project/IAM/model availability, cost/quota and physical Termux/Android validation remain open. `~/RESUME.md` is marked `done` only after final archive verification.

# 2026-11-23 — Phase 14J-D15 Google Vertex ADC and native publisher transports

Implemented Google Vertex AI as two explicit provider descriptors while reusing TermAgent's existing Gemini-native and Anthropic Messages adapters. `google-vertex-gemini` uses the Google publisher `streamGenerateContent` and `countTokens` routes; `google-vertex-anthropic` uses the Anthropic publisher `streamRawPredict` and `count-tokens:rawPredict` routes. The transports share project/location/host resolution, but retain the two provider-specific wire formats and response parsers. No parallel protocol runtime, Google SDK or npm dependency was added.

Added a shell-free Google ADC token resolver around the fixed `gcloud auth application-default print-access-token --scopes https://www.googleapis.com/auth/cloud-platform --quiet` command. Execution has a bounded timeout and output size, strict token validation, waiter-aware process cancellation, a conservative in-memory cache and correct cancellation even when a cached token is available. Tokens never enter provider profiles, credential storage, daemon metadata or Web View payloads. Requests use Bearer auth and `x-goog-user-project`; project/location precedence and global, jurisdictional multi-region and regional Vertex hosts are validated. Google Vertex profiles expose ADC in the existing `/connect`, daemon profile API and Web View form. Signed Gemini reasoning and tool-call thought signatures are preserved in session history and replayed, including model-family function-call ID behavior.

Upstream adaptation is documented in `docs/research/PHASE14J-D15-OPENCODE-OPENCLAUDE-GOOGLE-VERTEX-ADAPTATION.md`. The Vertex platform limitations called out in the D15 handover were subsequently closed by D16; see the newer D16 entry above. The implementation follows OpenCode's shared project/location/ADC and provider registration design, OpenCode's Gemini thought-signature replay handling, and OpenClaude's separate Gemini Vertex and Anthropic Vertex publisher transports. Vertex publisher-model discovery, embeddings, image generation, tuned-model lifecycle and the wider Vertex control plane remain outside this increment; model IDs are entered manually. Google ADC requires the Google Cloud CLI to be available in the same environment as TermAgent (for example, inside its Debian proot).

Verification on the working source: focused D15 tests **15/15**; complete Phase 14J-D provider/authentication suite **167/167**; full Phase 14J family **210/210**. The 123-file repository test inventory was executed in 11 bounded batches: **1,049/1,053 passed**. Four remaining failures are outside D15: `phase14d-webview.test.mjs` asserts that production CSS begins with the exact prototype stylesheet (already false in the supplied D14 archive); `phase14e1-permission-resolver.test.mjs` times out waiting for an in-flight permission during graceful shutdown; `phase14f6-live-activity.test.mjs` fails to fetch its provider-thinking fixture; and `phase14i-live-agent-multiclient.test.mjs` gets an Undici `terminated` stream error. The previously stale 14J-A descriptor-registry expectation was updated for the two new Vertex descriptors and its batch now passes. These four failures do not overlap the 14J-D suite. Mock ADC/HTTP tests do not establish live GCP credentials, IAM permissions, quota setup, model availability, regional invocation or physical Termux/Android acceptance.

The daemon now maps invalid Vertex project/location metadata to HTTP 400. An authenticated API integration test verifies project/location profile persistence/listing, validation, and the absence of ADC token material from API responses and saved configuration. D15 host implementation is complete; live Google Cloud and physical-device checks remain external acceptance gates. The source archive `TermAgent-1.18.0-Phase14J-D15-Google-Vertex-ADC-Native-Transport-2026-11-23.zip` is packaged with source, tests, docs and compiled `dist/`; the top-level generated `release/`, `node_modules/` and project-root `RESUME.md` are excluded, while `src/release/targets.mjs` is preserved. ZIP integrity, clean extraction, TypeScript rebuild, distribution verification, CLI version, Web View syntax, D-provider **167/167**, Phase 14J **210/210**, and byte-identical compiled `dist/` (350 files) pass. `~/RESUME.md` is marked `done` only after this final packaging gate.

---

# 2026-11-22 — Phase 14J-D14 Bedrock capability completion and host acceptance

Completed the remaining Bedrock capabilities identified in the D14 handover by extending the existing native `amazon-bedrock` / `bedrock-converse` adapter and TermAgent's established Agent, session, daemon, typed-client, TUI and Web View paths. No second provider runtime, AWS SDK or npm dependency was added. Google Vertex ADC/native transport was deliberately left untouched and remains the next independent provider increment.

Added validated image/document attachments to the canonical chat-message contract, authenticated prompt API, Agent history and Web View composer. Validation covers supported MIME types, base64 integrity, safe filenames, image dimensions, per-file sizes, request counts and a combined decoded-byte ceiling; the Converse lowering emits native image/document blocks and ensures document-bearing messages include text. Ordered signed/redacted reasoning blocks are now preserved in assistant history and replayed with their signatures instead of being flattened into unsigned text.

Added native Bedrock `CountTokens` using a SigV4-signed Converse-shaped payload, including system/messages/tools and supported additional request fields; unsupported operation/model responses fall back to TermAgent's local estimator without hiding authentication/authorization failures. Added SigV4 control-plane discovery for foundation models, system-defined inference profiles and application inference profiles, including application-profile detail inspection, bounded pagination/response handling, repeat-token detection, abort propagation and limited concurrency. Discovery uses a distinct control-plane endpoint and is not enabled through bearer API-key invocation.

Added AWS CLI profile-name enumeration and a named-profile choice in the existing provider `/connect` flow. Profile enumeration does not resolve credentials or invoke `credential_process`; the selected profile is used only when credentials are actually resolved. Named profile identity is included in immutable provider-route fingerprints and model-discovery cache identity, without putting resolved keys/session tokens in durable metadata.

Completed model-specific Bedrock reasoning and prompt-cache behavior. Explicit caching uses an exact model capability allowlist aligned to AWS's published Converse matrix, supported cache locations and checkpoint budgets, 5-minute/1-hour TTL rules and ordering; unsupported variants do not inherit support via broad prefix matching. Updated the D14 phase report, upstream adaptation research, architecture, TODO and changelog to replace the earlier deferred-feature statements with the implemented scope.

Verification on the current source: focused Bedrock suite **24/24**; complete Phase 14J D1–D14 regression suite **195/195** across 180 top-level tests; adjacent Agent/provider/native-token-count/context-budget/session-replay/HTTP-SDK regression group **46/46**. `npm run build`, `scripts/verify-dist.mjs`, CLI version `1.18.0`, all `web/app/*.js` syntax checks and `npm pack --dry-run` pass (363 package files; 642,428 packed bytes; 2,834,775 unpacked bytes). The broader repository-wide test inventory was not rerun to completion in this increment; historical baseline has three unrelated integration failures recorded in the prior D14 report. No real AWS account/IAM/model invocation, rendered Android Web View or physical Termux run is claimed. Created `TermAgent-1.18.0-Phase14J-D14-Bedrock-Capability-Completion-2026-11-22.zip` with 1,151 entries (10,571,013 uncompressed bytes), compiled `dist/`, tests and docs; the archive excludes top-level generated `release/`, `node_modules/`, `.git/` and project-root `RESUME.md`, while preserving `src/release/targets.mjs`. ZIP integrity and clean extraction to `/mnt/data/ta-final-clean-extract/TermAgent-1.18.0` pass. The clean extraction rebuilds, passes distribution verification, reports CLI `1.18.0`, passes Web View syntax checks, Phase 14J **195/195**, adjacent regressions **46/46**, and has a compiled `dist/` tree byte-identical to the packaged build. SHA-256 is recorded in the adjacent `.zip.sha256.txt` file. Host implementation/testing/packaging is complete; live AWS/IAM/model and physical Termux/Android/browser checks remain external gates.

---

# 2026-11-21 — Phase 14J-D14 Amazon Bedrock ConverseStream and AWS cloud identity

D14 adapts OpenClaude's dedicated `bedrock` transport and OpenCode's native Bedrock Converse, EventStream and SigV4 implementation to TermAgent's existing provider adapter/descriptor/profile architecture. Added a distinct `amazon-bedrock` / `bedrock-converse` adapter; it is not dispatched through the OpenAI-compatible protocol. The adapter serializes system/chat/tool messages to Converse, parses AWS binary EventStream frames with prelude and message CRC validation, streams text and reasoning deltas, assembles tool-use input, normalizes usage and finish reasons, surfaces AWS error/exception frames, and rejects streams missing the terminal `messageStop` event.

Added two separate auth paths. Bedrock API keys use Bearer auth. AWS cloud identity requires AWS CLI v2 with `configure export-credentials` support and invokes the fixed `aws configure export-credentials --format process` command through `spawn` with `shell:false`, no arbitrary command input, a 10-second deadline, bounded stdout, strict UTF-8/JSON validation and runtime-only credential objects; the native Node crypto signer uses SigV4 service `bedrock`, the regional endpoint scope and optional session token. Cloud identity never uses ambient Bedrock bearer fallback and cannot be combined with API-key/environment/credential-store material. No new dependency or SDK was added. The Web View auth label/help text now follows the selected descriptor's actual identity strategy rather than showing Azure guidance for every cloud identity option.

Upstream research and adaptation details are documented in `docs/research/PHASE14J-D14-OPENCODE-OPENCLAUDE-AWS-BEDROCK-ADAPTATION.md`; the D14 implementation and deliberate limits are documented in `docs/phases/PHASE14J-D14-AWS-BEDROCK-CONVERSESTREAM.md`. The focused D14 tests pass **16/16** and the complete Phase 14J D1–D14 suite passes **187/187**. The repository-wide inventory covers **122** root-level test files and **1,030** tests: **1,027 passed, 3 failed**. The only failures are the same D13-baseline integration issues: `phase14e1-permission-resolver.test.mjs` waits for an in-flight permission during graceful shutdown, `phase14f6-live-activity.test.mjs` has a provider-thinking fixture fetch failure, and `phase14i-live-agent-multiclient.test.mjs` has an Undici `terminated` rejection. Each reproduces in isolation with the previously observed signature; no new D14 failure occurred. TypeScript build, `scripts/verify-dist.mjs`, CLI `1.18.0`, all `web/app/*.js` syntax checks and npm package dry-run (**361 files / 2,777,033 unpacked bytes**) pass. User supplies the model or inference-profile ID and configures AWS CLI credentials/`AWS_PROFILE`; automatic profile enumeration, Bedrock model discovery, images/documents, token counting and complete model-specific reasoning options remain deferred. Live AWS account/region/IAM and physical Termux validation are not claimed.
The source package is `TermAgent-1.18.0-Phase14J-D14-Amazon-Bedrock-ConverseStream-2026-11-21.zip`. It includes `src/`, compiled `dist/`, tests and documentation, preserves `src/release/targets.mjs`, and omits generated top-level `release/`, `node_modules/` and root `RESUME.md`. ZIP integrity and clean extraction to `/mnt/data/termagent-d14-final-clean-extract/TermAgent-1.18.0` pass. The fresh extraction rebuilds, passes release verification, reports CLI `1.18.0`, passes Web View syntax, D14 **16/16**, Phase 14J **187/187** and npm package dry-run (**361 files**); its compiled `dist/` is byte-identical to the working build. The external `~/RESUME.md` is marked done only after this packaging gate.

# 2026-11-21 — Phase 14J-D13 Azure OpenAI Microsoft Entra cloud identity

D13 adds one provider-specific cloud-identity method: Azure OpenAI using an already signed-in Azure CLI. It uses the current Azure OpenAI v1 endpoint shape and the existing OpenAI-compatible Chat Completions adapter; API-key mode uses Azure's `api-key` header while Entra identity uses a Bearer access token from `az account get-access-token` with the fixed `https://cognitiveservices.azure.com/.default` scope. Tokens remain in memory only, refresh with a five-minute margin and are never saved to profile/config/credential storage or browser projections. The Azure descriptor exposes this method in both TUI and Web View. Endpoint validation is limited to HTTPS resource hosts under `*.openai.azure.com` and `/openai/v1`.

Upstream research: OpenCode revision `844a6aa6feeb1a1e56f05af2436eec3ee8582653` (`packages/core/src/plugin/provider/azure.ts`, `integration.ts`, `google-vertex.ts`, and `amazon-bedrock.ts`) plus the supplied OpenClaude `src/integrations/descriptors.ts`, `src/integrations/gateways/bedrock.ts`, `vertex.ts`, registry and providerSecrets files. OpenCode's fixed CLI token command, token refresh margin and API-key/Entra header distinction were adapted to TermAgent's trusted provider descriptor, existing `ProviderConfig`, `AbortSignal` and process-group helper. OpenClaude's separate `adc` auth mode and `bedrock`/`vertex` transports reinforce that AWS and GCP need distinct provider-specific implementations rather than being treated as generic API keys or Azure Bearer tokens.

D13 tests currently pass **13/13**. The full Phase 14J suite, repository inventory, release checks and clean-extraction package gate are still running. Mock Azure CLI and provider HTTP fixtures prove local process/routing/persistence behavior only; real Azure RBAC/deployment and physical Termux validation have not been performed. AWS Bedrock SigV4, Google Vertex ADC, Azure deployment inventory and custom header/form authentication remain open. See `docs/phases/PHASE14J-D13-AZURE-ENTRA-CLOUD-IDENTITY.md` and `docs/research/PHASE14J-D13-OPENCODE-OPENCLAUDE-AZURE-CLOUD-IDENTITY-ADAPTATION.md`.

---

# 2026-11-21 — Phase 14J-D12 Public provider/model metadata catalogue

Resumed from the verified D11 source and continued the provider-platform roadmap. Inspected OpenCode `anomalyco/opencode` at `b3b30005e455b4c3fd9d551fd456ef3c830fc878` (`packages/core/src/models-dev.ts`, `models-dev/v1.ts`, `plugin/models-dev.ts`, catalog snapshot updater and provider CLI docs), the current `anomalyco/models.dev` repository schema/generator/filter/API documentation, and the supplied OpenClaude provider descriptor/discovery source. Adapted the stable models.dev V1 metadata contract and OpenCode's ETag/digest/stale-cache lifecycle to TermAgent's existing fetch/runtime, daemon authorization, strict adapter registry, typed SDK, TUI and Web View. No dependency, second provider registry, dynamic package loader or provider profile mutation was added.

Added `src/providers/public-catalog.ts` with fixed `https://models.dev/api.json` source, allowlisted metadata normalization, provider/model search and bounded pagination, safe HTTPS documentation links, model types/families/status/dates/limits/modalities/capabilities/pricing, conservative SDK package/API-shape candidate mapping, 8 MiB body limit, 12-second whole-request deadline, UTF-8/JSON/content-type validation, redirect rejection and caller-abort handling. The public `npm` package name is metadata only. The OpenAI SDK default Responses shape is not mapped to the current Chat Completions adapter; only an explicit completions shape is considered a candidate. Catalog records never create descriptors, configure endpoints, import npm packages, create credential accounts, save profiles or select models.

Added persistent `~/.termagent/cache/models-dev-v1.json` with 0700 directory / 0600 file permissions on POSIX, atomic writes, owner/symlink/regular-file checks, ETag conditional refresh, SHA-256 content digest, five-minute freshness and seven-day last-known-good fallback. Added authenticated `provider:read` list/provider-model routes, `TermAgentClient` methods, attached TUI `/models catalog`, standalone terminal browsing, Web View search/provider/model views, and the advertised feature flag. The catalog is a read-only public metadata layer; it does not certify entitlement, live endpoint access or protocol compatibility.

D12 focused test file passes **13/13 assertions**. All Phase 14J D1–D12 tests pass **157/157 assertions across 19 files** in bounded batches. The complete repository inventory covers **120 test files / 1,000 assertions: 997 pass and 3 fail**. The three failures are the same repeatable baseline issues recorded before D12: `phase14e1-permission-resolver.test.mjs` graceful shutdown of an in-flight permission, `phase14f6-live-activity.test.mjs` initial preparation/provider-thinking stage fetch, and `phase14i-live-agent-multiclient.test.mjs` shared live Agent stream termination. Each was rerun in isolation and reproduced. A first full-inventory pass briefly exposed `phase4-release-hardening.test.mjs` scanning comments for external upstream project names; the source comment was rewritten to keep upstream references in documentation only, and the file passed 6/6 on rerun.

TypeScript build, distribution verification, CLI `1.18.0`, all `web/app/*.js` syntax checks, and `npm pack --dry-run` (**355 package files**) pass. Created `TermAgent-1.18.0-Phase14J-D12-Public-Provider-Model-Catalog-2026-11-21.zip` with 1,046 entries (338 `dist/`, 171 `src/`); it retains `src/release/targets.mjs` and excludes the top-level generated `release/`, nested stale project copy, `node_modules/` and project-root `RESUME.md`. ZIP integrity passes. Fresh extraction to `/mnt/data/termagent-d12-final-clean-extract/TermAgent-1.18.0` rebuilds, passes dist verification, reports CLI `1.18.0`, passes all Phase 14J D1–D12 tests **157/157**, Web View JavaScript syntax and package dry-run (355 files); extracted and working `dist/` trees are byte-identical. Catalogue tests use fixture data and mocked fetch; no live models.dev download, real external provider credentials, physical Termux/Android run, or rendered mobile Web View test is claimed. Public cache has no bundled offline snapshot: a first cold/offline catalogue view reports unavailable while manually configured provider profiles remain unaffected. Cloud identity, custom descriptor-specific auth/header configuration, persistent provider-scoped model-capability provenance, and actual catalog-to-profile onboarding remain later 14J work.

# 2026-11-21 — Phase 14J-D11 Local and self-hosted model discovery

Resumed from the verified D10 clean extraction. Before implementation, inspected OpenCode at revision `cfbf3f717169162a505187cc578895bda1e35a11`: `packages/core/src/plugin/provider/local.ts`, `ollama.ts`, `lmstudio.ts`, `vllm.ts`, their three provider tests and provider documentation. Also inspected the supplied OpenClaude `src/utils/providerDiscovery.ts` and descriptor/registry/route metadata implementation. Reused the existing TermAgent profile/credential/adapter/model-discovery path; no dependencies or separate runtime were introduced.

Added trusted descriptor discovery strategies for Ollama, LM Studio and vLLM. Ollama reads `/api/tags` then enriches models through bounded four-way `/api/show` requests, returns only completion models, maps family/families, format, size, parameter size, quantization, context, tools and vision, and caches show metadata by endpoint, digest and a one-way credential fingerprint. LM Studio reads `/api/v1/models`, returns LLM models and resolves effective context from loaded instances or the reported maximum. vLLM checks `/health`, reads `/v1/models`, filters entries to the vLLM owner, and reports context without guessing tool support. Added a llama.cpp descriptor that reuses generic OpenAI-compatible `/models`.

Discovery strategies are an explicit allowlist validated against the existing OpenAI-compatible adapter; no arbitrary user path, parser callback or command is accepted. Existing D10 daemon auth, cache, typed SDK, TUI and Web View remain the shared route. Added request-body abort handling, a single 10-second HTTP-exchange deadline, a 60-second Ollama total deadline, 1 MiB response bounds, loopback-only HTTP, remote HTTPS, redirect rejection, bounded entries/concurrency and digest/credential isolation. Corrected an existing TUI output duplication discovered during integration.

D11 focused tests: **8/8 PASS** (including nested redirect assertion). Combined D10+D11 discovery tests: **19/19 PASS**. All Phase 14J tests: **144/144 PASS across 18 files**. Full repository inventory: **119 test files / 987 assertions; 984 PASS and 3 known baseline failures**. The three failures are `phase14e1-permission-resolver.test.mjs` (graceful shutdown of in-flight permission), `phase14f6-live-activity.test.mjs` (initial preparation/provider-thinking fixture fetch) and `phase14i-live-agent-multiclient.test.mjs` (two-client live Agent/SSE turn); each failed again when rerun in isolation, matching the earlier D10 baseline. `npm run build`, `scripts/verify-dist.mjs`, CLI `1.18.0`, all `web/app/*.js` syntax checks and `npm pack --dry-run` (353 package files) pass. The final source ZIP passes integrity and a fresh extraction rebuilds and passes D1–D11 144/144 plus the same package checks. No real Ollama/LM Studio/vLLM endpoint or physical Termux device was exercised. See `docs/phases/PHASE14J-D11-LOCAL-SELF-HOSTED-MODEL-DISCOVERY.md` and `docs/research/PHASE14J-D11-OPENCODE-OPENCLAUDE-LOCAL-DISCOVERY-ADAPTATION.md`.

---

# 2026-11-21 — Phase 14J-D10 Provider-native model discovery

Resumed from the D9 source archive. Reviewed the OpenCode V2 model-discovery implementation at `anomalyco/opencode` revision `b3b30005e455b4c3fd9d551fd456ef3c830fc878` (`packages/core/src/models-dev.ts`, `packages/core/src/plugin/models-dev.ts`, `packages/core/src/models-dev/v1.ts`, and provider CLI documentation). The important distinction is that OpenCode's authenticated `/connect` flow and its provider/model catalog are separate. Its public models.dev catalog has a bundled snapshot, versioned cache, short refresh interval, ETag/digest handling, tolerant decoding and stale/best-effort behavior. Reviewed the supplied OpenClaude `src/utils/providerDiscovery.ts`, `src/integrations/descriptors.ts`, `src/integrations/registry.ts`, `src/integrations/providerUiMetadata.ts`, and `src/integrations/routeMetadata.ts` for bounded native endpoint probing and descriptor-aware model discovery. Adapted the relevant ideas into TermAgent's existing adapter/daemon/profile authority; no external dependency, second provider registry or model database was added.

Added optional `ProviderAdapter.listModels(signal)` with descriptor-declared capability metadata, implementations for OpenAI-compatible `/models`, Anthropic `/models` with cursor pagination, and Gemini `/v1beta/models` with page-token pagination and `generateContent` filtering. Provider output is normalized and allowlisted at the adapter contract boundary. Added authenticated `GET /api/v1/providers/profiles/:name/models` (`provider:read`), typed client SDK, attached and standalone `/models discover` TUI commands, and a Web View profile discovery action. Discovery only lists models; it never overwrites the user's manually selected model. Requests are bounded by a 10-second timeout, 1 MiB response cap, five pages, 2,000 results, HTTPS for remote endpoints, loopback-only HTTP and redirect rejection. Daemon cache is five-minute fresh, max 64 entries, credential-fingerprint isolated and can serve a last-known result for up to 24 hours after failed refresh.

Verification: D10 focused **11/11 PASS**; complete D1–D10 provider/authentication group **136/136 PASS across 17 files**; CLI/input/provider-UI compatibility **34/34 PASS across 5 files**. Repository inventory: **118 files / 979 tests; 976 PASS and 3 known baseline failures**. The three failures are unchanged from previous 14J baselines: `phase14e1-permission-resolver.test.mjs` (graceful shutdown of in-flight permission), `phase14f6-live-activity.test.mjs` (first preparation/provider-thinking stage fixture fetch), and `phase14i-live-agent-multiclient.test.mjs` (shared multi-client live Agent stream). A plugin-hook `EPIPE` during one concurrent pass passed on isolated rerun and the final complete batch rerun. Serial batch execution timed out without a failing assertion; bounded parallel batches completed all 118 files.

Build, `scripts/verify-dist.mjs`, CLI `1.18.0`, all Web View JavaScript syntax checks, and package dry-run pass. Created `TermAgent-1.18.0-Phase14J-D10-Provider-Native-Model-Discovery-2026-11-21.zip`: **1,123 entries, 3,771,392 bytes compressed**. It includes 356 `dist/` entries and `src/release/targets.mjs`; top-level generated `release/`, the stale nested `TermAgent-1.18.0/` duplicate, `node_modules/` and project-root `RESUME.md` are absent. `unzip -t` is clean. Fresh extraction at `/mnt/data/termagent-d10-final-clean-extract` passes `npm run build`, `scripts/verify-dist.mjs`, CLI `1.18.0`, every Web View JavaScript syntax check, D1–D10 **136/136**, and `npm pack --dry-run` (353 package files; 602,464 packed bytes; 2,660,893 unpacked bytes). Physical Termux/Android, rendered-browser and real provider endpoint validation remain open; public models.dev catalog, custom discovery descriptor paths/headers, Ollama-specific metadata and cloud identity remain future 14J work.

# 2026-11-19 — Phase 14J-D8 Provider Command Authentication

Resumed from the D7 source archive and continued the provider-authentication roadmap. Studied the pinned OpenCode implementation at `b659188ac8238bc1ef4f39cc41437aea0e250637`, especially `packages/core/src/integration.ts`, `packages/schema/src/integration.ts`, and `packages/core/src/credential.ts`. OpenCode models command authentication as a distinct method, owns subprocess attempt lifecycle separately from credential persistence, and reads the successful credential from stdout. Reviewed the supplied OpenClaude authentication source as well; the inspected CLI OAuth/token implementations do not provide the same generic provider-declared command method. Adapted the OpenCode pattern into TermAgent's existing descriptor registry, D1 credential service, D4 profile attachment/router replacement, daemon runtime, protocol, SDK and Web View. No upstream framework or runtime dependency was added.

Added validated descriptor `commandAuth` metadata: fixed argv vector (1–64 items), per-entry and aggregate byte limits, safe label and bounded 1–120 second timeout (30 seconds by default). The registry requires the `command` auth-method/configuration pair and descriptor catalogs expose only label/timeout metadata, never executable path or arguments. Profiles can be saved disconnected in command mode but cannot activate until an account is attached.

Added `src/providers/command-auth.ts`, a bounded process-local attempt manager with random attempt IDs, duplicate-profile prevention, terminal retention and daemon-shutdown cleanup. Commands execute directly with `shell:false`, no stdin, ignored stderr and workspace cwd; the process inherits the TermAgent daemon environment. stdout is capped at 16 KiB, must decode as strict UTF-8, be non-empty and contain no NUL/control characters. Failed exits, unavailable commands, read errors, timeout, overflow and cancellation produce generic attempt errors without exposing raw output or OS diagnostics. POSIX starts a detached process group and uses the existing bounded TERM/KILL group-termination helper. Windows currently guarantees direct-child termination only. Attempts are process-local; credentials already stored remain available after daemon restart.

Connected the command manager to authenticated daemon start/status/cancel routes, typed SDK methods, route inventory and Web View Connect/Reconnect. All three endpoints require `provider:manage`; status does not reveal command args/output. Successful output is stored as a standard provider API-key credential and attached to the originating profile through existing D4 identity checks and hot router replacement. Revalidates provider identity/descriptor/auth mode before creating the credential and rechecks expected descriptor/auth mode at final attachment; a credential created before attachment failure is removed. The trust boundary is explicit: trusted commands inherit the daemon environment and run with the TermAgent user's OS privileges; `shell:false` is not a sandbox, and argv may be visible through local process inspection. Native TUI `/connect command` and cloud identity remain deferred.

Added D8 unit and HTTP tests for descriptor validation/redaction, profile gating, success/failure, nonzero exit, output overflow and invalid UTF-8, cancellation, timeout, unavailable executable, profile mutation races before credential creation and attachment, shutdown process reaping, route/SDK parity, secret projection and paired-device scope enforcement. The D8-focused suite passes **15/15**. The complete Phase 14J A–D8 plus release-target run passes **124/124** including nested adapter subtests; the separate D8 run also passes 15/15. `npm run build`, `scripts/verify-dist.mjs`, CLI version `1.18.0`, all `web/app/*.js` syntax checks and `npm pack --dry-run` pass.

The complete repository inventory covers **116 test files / 957 test cases**. The first bounded sweep reported 952 passes and five failures. Two additional concurrency-sensitive failures (`phase1-hardening` process-lock overlap and `phase13e` foreground shell promotion) passed when their containing files were rerun in isolation (40/40 across both files). Three existing failures reproduce when run alone: `phase14e1-permission-resolver.test.mjs` (graceful shutdown of an in-flight permission), `phase14f6-live-activity.test.mjs` (immediate preparation/provider-thinking stage fixture), and `phase14i-live-agent-multiclient.test.mjs` (shared multi-client live Agent stream). These are the same three baseline failures documented in D6/D7; D8 introduces no failures in the Phase 14J focused suite. The reconciled inventory is **954 passing / 3 repeatable baseline failures**.

Documentation updated: `docs/phases/PHASE14J-D8-PROVIDER-COMMAND-AUTHENTICATION.md`, `docs/research/PHASE14J-D8-OPENCODE-COMMAND-AUTH-ADAPTATION.md`, `docs/AUTHORING-PLUGINS.md`, `ARCHITECTURE.md`, `TODO.md` and `CHANGELOG.md`. Created `TermAgent-1.18.0-Phase14J-D8-Provider-Command-Authentication-2026-11-19.zip` with 1,025 entries. The source archive includes `src/release/targets.mjs`, all source/tests/docs and the 332-file compiled `dist/`; it excludes the entire top-level generated `release/` directory and contains no project-root `RESUME.md`. `unzip -t` reports no errors. A fresh extraction at `/mnt/data/termagent-d8-clean-extract` rebuilds successfully, passes `scripts/verify-dist.mjs`, reports CLI `1.18.0`, passes all Web View JavaScript syntax checks and passes the complete Phase 14J A–D8 plus release-target suite **124/124**. Package dry-run is also clean. Physical Termux/Android and rendered-browser validation remain pending; Phase 14J-D and Phase 14 remain open.

---

# 2026-11-18 — Phase 14J-D7 OAuth Device Authorization Grant

Resumed from the verified 1.18.0 Phase 14J-D6 source archive and continued the provider authentication roadmap from the documented D5 gaps. Inspected the supplied OpenClaude `src/services/github/deviceFlow.ts` and `src/services/api/xaiOAuth.ts`, plus pinned OpenCode `packages/core/src/integration.ts`, `packages/core/src/credential.ts` and `packages/schema/src/integration.ts` at `b659188ac8238bc1ef4f39cc41437aea0e250637`. Adapted the RFC 8628 device authorization request/poll lifecycle into TermAgent's existing descriptor registry, D5 OAuth manager, D1 credential account store, D4 profile activation/router replacement, daemon API and typed SDK. OpenCode command-auth remains a distinct future capability; its subprocess lifecycle was not merged into OAuth device flow.

Added validated `ProviderDeviceCodeConfiguration` (`deviceAuthorizationUrl`, token URL, public client ID, scopes, optional provider params and exact verification-host allowlist). Device and token endpoints require HTTPS and redirects are rejected. Verification URIs must be HTTPS, host-allowlisted, have no userinfo/fragment and use the default port. The manager handles `authorization_pending`, bounded `slow_down` (+5 seconds minimum), access denial, explicit token expiry, malformed responses, cancellation and token-endpoint failures. It rechecks expiry after the token response returns, revalidates provider identity/descriptor/profile before account creation, stores tokens only in the existing OAuth credential store, and uses the existing D5 refresh/rotation/CAS path on later hydration. The private `device_code` remains daemon-memory only and is scrubbed after terminal state. Attempts do not survive daemon restart.

Added authenticated daemon start/status/cancel routes, typed SDK operations and `CLIENT_ROUTE_IDS` entries. All three routes require `provider:manage`; status is not provider-read-only because it returns the short-lived user code. The Web View only offers device-code for a descriptor with validated device configuration, opens the provider verification URI, displays the user code, polls daemon status and refreshes the profile/account panel on completion. No built-in OpenAI-compatible, Anthropic or Gemini descriptor declares device-code support by default; trusted provider plugins must explicitly register a descriptor. A TUI-native `/connect device` flow is deferred; D7's current initiation surfaces are the authenticated daemon API and Web View.

Security review added regressions for non-default verification URI ports, late token responses after grant expiry, `authorization_pending` followed by access denial, and paired-device enforcement. A paired device without `provider:manage` cannot start, inspect (and thereby read a user code), or cancel a device authorization. The D7 suite passes **13/13** (11 unit/lifecycle tests and 2 HTTP tests); the complete Phase 14J A–D7 suite passes **99/99 including nested adapter subtests**.

The full repository test inventory was executed in bounded groups because the aggregate `npm test` command exceeds the tool's execution window. All **114 test files / 942 tests** were run: **939 passed, 3 failed**. The only repeatable failures are `tests/phase14e1-permission-resolver.test.mjs` (graceful in-flight permission shutdown timeout), `tests/phase14f6-live-activity.test.mjs` (immediate live-stage fixture fetch failure), and `tests/phase14i-live-agent-multiclient.test.mjs` (live stream terminated during multi-client test). These three were already documented as D6 baseline failures and reproduce again in the current inventory. One `EPIPE` in `plugin-components-phase5.test.mjs` was transient: the isolated file and its complete 20-file batch passed on retry. No D7 test failed.

Verification: `npm run build` PASS; `node scripts/verify-dist.mjs` PASS; `node dist/index.js --version` → `1.18.0`; all `web/app/*.js` syntax checks PASS; Phase 13N-J release target tests **10/10 PASS**; `npm pack --dry-run` PASS (347 files; 582,608 bytes packed; 2,561,994 bytes unpacked). The D7 phase and upstream adaptation reports are `docs/phases/PHASE14J-D7-OAUTH-DEVICE-AUTHORIZATION-GRANT.md` and `docs/research/PHASE14J-D7-OPENCLAUDE-OPENCODE-DEVICE-CODE-ADAPTATION.md`. No new runtime dependency was added. Physical Termux/Android, browser rendering, and a real provider's Device Authorization Grant remain unvalidated. Phase 14J-D and Phase 14 remain IN PROGRESS.

---

# 2026-11-14 — Phase 14I-I SSE liveness, snapshot reconciliation and multi-client recovery

Resumed Phase 14I from the verified 1.18.0 Phase 14I-H archive. Reviewed current OpenCode [`connection.ts`](https://github.com/anomalyco/opencode/blob/024a1462f55aa64243b859729b2d0816b42b17e3/packages/client/src/solid/connection.ts) and [`solid-connection.test.ts`](https://github.com/anomalyco/opencode/blob/024a1462f55aa64243b859729b2d0816b42b17e3/packages/client/test/solid-connection.test.ts) for the 45-second idle watchdog, request-scoped abort and reconnect behavior, plus [`bus.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/bus.ts) for subscribe-before-replay durable sequence recovery. TermAgent already had the correct canonical source of truth (SessionStore JSONL), in-process wakeup bus, detached-worker durable polling and explicit 15-second JSON heartbeat. Kept those owners and adapted only the missing client-side liveness protection; no parallel event bus or session store was introduced. OpenClaude's task queue remains a local notification mechanism, not the transport for multi-client durable recovery.

`TermAgentClient.streamEvents()` and `streamTaskEvents()` now apply a configurable `idleTimeoutMs` (45,000 ms default; `0` disables it). A per-attempt AbortController aborts only a stalled HTTP request and is linked to, but remains separate from, the caller's lifetime signal. The existing reconnect loop retains the last delivered durable sequence. Only durable/live/heartbeat frames reset consecutive retry accounting; HTTP 200 and `ready` alone do not reset it, so a half-open connection cannot create an endless ready-only retry loop. The Web View now refreshes its canonical session snapshot after reconnect before clearing its lost-connection state; a failed reconciliation remains visibly warned and can retry on a later ready frame.

Added six focused recovery checks: silent session stream recovery from its cursor, explicit watchdog opt-out, ready-only retry budget behavior, heartbeat survival, task stream watchdog/replay, and two attached clients converging through live tool lifecycle events and a same-address daemon restart with durable events written while the daemon was down. A separate Web View regression verifies that canonical snapshot reconciliation is awaited before declaring full recovery. The multi-client HTTP test uses real TermAgent server routes, SessionStore JSONL, SessionEventBus subscriptions, detached writes, and a replacement daemon; it does not claim a provider-backed active generation or rendered-browser test.

Verification: focused Phase 14I + 14D + 14C acceptance group **110/110 PASS** (serial); complete repository suite **839/839 PASS** (four workers; zero skipped); `npm run build` PASS; `node scripts/verify-dist.mjs` PASS; `node --check web/app/*.js` PASS; CLI reports `1.18.0`; `npm pack --dry-run --json` PASS (333 files, 530,220 bytes packed, 2,301,562 bytes unpacked). No package dependencies were added; `package.json` still declares zero runtime and development dependencies.

Still open: provider-backed long-running Agent with terminal and browser attached simultaneously; rendered-browser parity for permissions/questions, reasoning, Todo, tasks, diffs and final output; slow SSE consumer/backpressure and higher fan-out stress; parent notification while a provider stream is active; network handoff/background foreground validation on physical Termux/Android and Brave/Chrome; Phase 14I-G physical lock contention/large-log measurements. Phase 14I remains **IN PROGRESS**. Phase 14H context/compaction acceptance remains **IN PROGRESS** and separate. No physical Android test was run. Full report: `docs/phases/PHASE14I-I-SSE-LIVENESS-AND-MULTI-CLIENT-RECOVERY.md`.

---

# 2026-11-14 — Phase 14I-H collapsible tool cards, synchronized live activity and stream rendering performance

The latest Android feedback reported that tool cards still would not expand, the header and transcript live-activity capsule could show different phases, and the Web View felt slower than terminal output. Inspected the delivered interaction-repair source and current upstream OpenCode disclosure implementation before editing. Found two duplicate delegated `feed` listeners in `app.js`: two click listeners toggled the same stable tool ID open and then closed during one tap; two question submit listeners also performed redundant form dispatch. Removed the duplicate registrations and kept one ID-keyed disclosure update with button `aria-expanded`/`aria-controls` state. The tool disclosure state is copied immutably by `toggleExpandedTool()` so one card cannot mutate another card's open state.

The run bar and bottom live-activity capsule now both derive from `state.runLabel`; `renderRunbar()` synchronizes the capsule whenever the label changes, including permission resolution. Repeated one-second heartbeat updates no longer recreate the activity SVG unless the label actually changes. Token and tool progress no longer rebuild the complete transcript on every event: a cancellable `requestAnimationFrame` scheduler updates only `#liveTranscript`, coalesces bursts, and caps expensive DOM/Markdown projection to approximately 40 updates per second (24 ms minimum interval). The scheduler is served as `/live-render-scheduler.js` by the explicit HTTP asset map.

Upstream reference: OpenCode `packages/session-ui/src/tools/tool-renderer.tsx` (commit `cbe71595e1f370ff91b3081872b96bbe56519c41`) controls each tool disclosure by stable tool ID and wires `open` / `onOpenChange` into `ToolDisplay`; adapted that model to the existing no-framework TermAgent DOM. No runtime dependencies added.

The first focused HTTP run caught that the new module was not present in the compiled `dist/server/http.js`; rebuilt before serving it and then the HTTP static-asset test passed. The final focused Web View/SSE/permission/transcript suite passed **40/40**. All **98 repository test files** passed in bounded batches: 162 + 213 + 137 (the Phase 14H/14I integration range split into four smaller groups) + 209 + 111 = **832/832 PASS**, with zero skips. A combined 20-file Phase 14H/14I run stalled under four-worker contention; splitting it into four two-worker groups completed all 137 tests. The final 18-file batch passed 111/111 with two workers; its first four-worker attempt had one unrelated terminal viewport timing failure, and the exact batch then passed on rerun. No changed Web View test failed in the final run. `npm run build`, browser JavaScript syntax, `node scripts/verify-dist.mjs`, CLI `1.18.0`, and `npm pack --dry-run` passed (333 package files; 529.4 kB packed; 2.3 MB unpacked). Physical Brave/Termux validation remains open. Phase 14I remains IN PROGRESS; Phase 14H compaction/headroom calibration remains open.

---

# 2026-11-14 — Phase 14I-H Web View transcript, interactions and session handoff repair

Reproduced and traced the four Android Web View failures against the current Phase 14I-H source before editing. Fixed pending-prompt placement so a not-yet-persisted prompt is appended after the complete previous transcript and its ordered live stream follows it; once durable, the latest-user anchor takes over. Added real delegated click/submit handlers for Allow once / Always allow / Deny, question answers and rejection using the existing authenticated client commands, with optimistic in-flight state and snapshot recovery. Session switching now clears prior session content immediately, shows a loading indicator, invalidates stale refresh epochs and prevents an old selection from starting a stale SSE stream. Initial status and snapshot reads now run concurrently, as does the initial event-history read with other session panels. Removed the null `#feedEmpty.hidden` dereference and guarded optional panel DOM updates. Tool cards now have delegated disclosure/copy handlers. Added bounded, escaped inline collapsible file-diff previews from `write_file`, `edit_file` and `apply_patch` metadata, preserving metadata on live lifecycle records and serving the new `tool-diffs.js` asset. Upstream patterns reviewed from OpenCode's ordered timeline, BasicTool disclosure, file-group/patch renderer and session timeline loading. No runtime dependencies added.

Verification: focused Web View/SSE/permission/panel suite **31/31 PASS**; Phase 14I test family **82/82 PASS**; Phase 14H family **40/40 PASS**; all 97 repository test files passed in five bounded batches (**826/826 PASS**, zero skips). A single aggregate invocation hit the 300-second command ceiling before finishing; the successful batches cover every test file. Hardened an unrelated Phase 13N-J process-test cleanup race with bounded removal retries; its file passed 11/11. `npm run build`, browser JS syntax, `node scripts/verify-dist.mjs`, CLI `1.18.0` and `npm pack --dry-run` passed (332 package files, 528.3 kB packed, 2.3 MB unpacked). Physical Brave/Termux validation remains open. Detailed report: `docs/phases/PHASE14I-H-WEBVIEW-INTERACTION-AND-TRANSCRIPT-REPAIR.md`.

---

# 2026-11-14 — Phase 14I-H Web View transcript, interactions and session handoff repair

Reproduced and traced four Android Web View failures against the current Phase 14I-H source before editing. Fixed pending-prompt placement so a not-yet-persisted prompt is appended after the complete previous transcript and its ordered live stream follows it; once durable, the latest-user anchor takes over. Added real delegated click/submit handlers for Allow once / Always allow / Deny, question answers and rejection using the existing authenticated client commands, with optimistic in-flight state and snapshot recovery. Session switching now clears prior session content immediately, shows a loading indicator, invalidates stale refresh epochs and prevents an old selection from starting a stale SSE stream. Removed the null `#feedEmpty.hidden` dereference and guarded optional panel DOM updates. Tool cards now have delegated disclosure/copy handlers. Added bounded, escaped inline collapsible file-diff previews from `write_file`, `edit_file` and `apply_patch` tool metadata, preserving metadata on live lifecycle records and serving the new `tool-diffs.js` asset. Upstream patterns reviewed from OpenCode's ordered timeline, BasicTool disclosure, file-group/patch renderer and session timeline loading. No dependencies added. Detailed report: `docs/phases/PHASE14I-H-WEBVIEW-INTERACTION-AND-TRANSCRIPT-REPAIR.md`.

---

# 2026-11-13 — Phase 14I-H Web View session-panel renderer restoration

The next Android report showed `Session could not be loaded: renderPlan is not defined` after the prior `recentProofs()` hotfix. Auditing the entire production `web/app/app.js` call graph revealed that this was not a single missing symbol: all five panel renderers invoked by `renderAll()` were absent (`renderPlan`, `renderActivity`, `renderEvidence`, `renderQueue`, and `renderFiles`). The earlier fix restored the first missing helper in `renderFeed()` but did not detect the subsequent unresolved references, which is why the next error appeared only after that path was repaired.

Added dependency-free `web/app/session-panels.js` pure projections, then restored the five small DOM adapters in `app.js`. The projections cover durable todo plan state, activity timeline, de-duplicated tool/evidence counts, workspace/task/cursor/context metrics, active prompt queue with queued-item cancellation, Git diff files, bounded diff preview, and read/changed file activity. Escaped user/runtime strings before HTML insertion. Registered `/session-panels.js` in the explicit `WEB_ASSETS` map so the relative ES-module import is actually served by the HTTP server. No external dependencies or parallel state were added.

Added seven panel projection/wiring tests and extended the real HTTP static-asset test to fetch the new module and inspect the served app's required definitions. A TypeScript parser unresolved-reference audit on `web/app/app.js` returned zero TS2304/TS2552 diagnostics. Focused HTTP/panel suite: **15/15 PASS**. `npm run build`, `node scripts/verify-dist.mjs`, CLI version `1.18.0`, and `npm pack --dry-run` passed (331 package files, 525.3 kB packed, 2.3 MB unpacked). Full repository test run with `node --test --test-concurrency=4 tests/*.test.mjs`: **819/819 PASS**, 0 failures/0 skips, 32.8s. The configured serial `npm test` run stalled after test 267 and hit the 300s command ceiling without an assertion failure; the successful four-worker full run is the full-suite verification reported here. Physical Brave/Termux + public Cloudflare-hostname revalidation remains open. Phase 14I remains IN PROGRESS; Phase 14H compaction/headroom validation remains open. Detailed report: `docs/phases/PHASE14I-H-WEBVIEW-SESSION-PANEL-RENDERERS.md`.

---

# 2026-11-13 — Phase 14I-H Web View session-load hotfix

The Android screenshot showed `Session could not be loaded: recentProofs is not defined`. The ordered-transcript `renderFeed()` still called the existing verification-proof renderer, but its function declaration had been accidentally dropped when the old feed renderer was replaced. Restored the existing helper from the immediately preceding Phase 14I-H source line, preserving its last-three durable `session.verification.completed` events, success/failure classification and bounded command/message labels. Added a regression that asserts both the renderer call and helper definition/filter remain paired. This is a missing-helper regression fix, not a new proof subsystem.

Focused live-transcript, Web View interaction and live tool-card regression tests: **17/17 PASS**. Browser module syntax check: PASS. Full repository suite: **812/812 PASS** (33.7 seconds). An intermediate rerun had unrelated `ENOTEMPTY`/`EPIPE` timing flakes in Phase 13N shell and plugin-hook tests; the affected files passed independently (23/23), followed by a clean complete rerun. `npm run build`, `node scripts/verify-dist.mjs`, CLI version `1.18.0`, browser-module syntax checks and `npm pack --dry-run` passed (330 package files; 522.5 kB packed; 2.3 MB unpacked). The HTTP static-asset regression also checks that `/app.js` actually serves the restored helper. Physical Brave/Termux revalidation remains with the user. Restart the TermAgent server and reload the Web View after installing the archive so the corrected `web/app/app.js` is served.

---

# 2026-11-13 — Phase 14I-H ordered live transcript and activity UI polish

The next Android screenshots isolated a renderer ordering bug: `renderFeed()` appended the live sequence after all canonical messages, so a tool call already visible in a partially refreshed assistant message could appear above the text that preceded it in the foreground stream. The browser now splits history at the latest user prompt and inserts the ordered live text/reasoning/tool blocks directly after it. While active, incomplete assistant snapshots for that turn no longer render ahead of the stream; tool cards retain their original `callId` slot across lifecycle updates. After settlement, canonical messages take over and unmatched stream suffixes remain as a recovery fallback. Sequence and preview bounds remain enforced.

Reviewed OpenCode's ordered session content/tool renderer at commit `f6e0c2d` (`packages/session-ui/src/tools/tool-renderer.tsx`, `message/current-tool-state.ts`, and the file-change timeline stories). Adapted the content-timeline principle without importing its framework or creating a second event/store path. Reviewed Uiverse's open-source loader gallery and adapted compact ripple-grid, honeycomb, matrix-column and box-motion motifs from the user-provided examples into monochrome, currentColor CSS indicators. Added distinct permission, question, terminal and verification loaders; reduced-motion mode leaves static marks. Reused Lucide `square-terminal` SVG geometry in the existing sprite with its ISC notice. Mobile cwd and provider/model values now occupy two minmax-constrained columns with ellipsis and full-value title attributes. No runtime or npm dependency added; the supplied v4 stylesheet remains the unchanged prefix.

Added `splitTranscriptAtLatestUser()` and regressions for latest-user anchoring, ordered tool placement, snapshot reconciliation, bounded stream state, activity-loader mapping and UI wiring. Focused UI batch **22/22 PASS** (repeated three times; **66/66 executions PASS**); expanded Phase 14I/Web View integration batch **77/77 PASS**. `npm run build`, browser JavaScript syntax checks, release artifact verification, CLI version check and `npm pack --dry-run` passed (330 package files; 522.3 kB packed; 2.3 MB unpacked). The aggregate all-files test invocation did not terminate within the 300-second command ceiling; a serial/force-exit retry also stalled before reaching the later file set, with no assertion failure in captured output. The full suite is therefore incomplete for this execution, not marked green. Physical Brave/Termux visual validation remains open. Phase 14I remains IN PROGRESS; Phase 14H compaction/headroom validation remains open. Research and notices: `docs/research/WEBVIEW-LIVE-TIMELINE-AND-MICRO-ANIMATIONS-2026-11-13.md` and `docs/licenses/`. Detailed report: `docs/phases/PHASE14I-H-LIVE-WEBVIEW-TOOL-CARDS.md`.

---

# 2026-11-13 — Phase 14I-H live interaction and subagent permission correction

Used the supplied Android Web View screenshots and the user's 97-sequence session JSONL to investigate the missing live tool cards, blocked child file writes, subagent sessions appearing in the session menu, task-notification markup leaking into chat, and delayed permission cards/settlement. The trace showed the parent `ask` policy was excluding child write tools at catalog derivation, and detached child workers had no interactive stdin. Task notifications were durable model-context messages but were also being returned to transcript-facing APIs.

Fixed the live tool path so the runtime publishes an independent tool-start EventBus event and the browser accepts it while the foreground prompt stream is active, deduplicating prompt/EventBus updates by `callId`. In `ask` mode, child write tools remain promptable unless explicitly denied; approval is not automatic. Detached workers now broker permission requests through the parent session's durable interaction record, including child/task/role provenance, and wait for that parent-owned resolution. Child sessions carry a `subagent` kind and are filtered from the top-level session menu, with task-graph compatibility filtering for older child sessions. `SessionStore.load()` retains task notifications for model context while `visibleMessages()` removes them from transcript APIs. Permission asked/resolved events now update browser state directly; the 200 ms durable SSE poll and 100 ms worker fallback reduce cross-process detection delay, while sequence-aware optimistic removal prevents a resolved card from reappearing from a stale snapshot.

Added child-permission, session-menu, notification-redaction and interaction-state regressions; extended live tool/SSE tests with a real local HTTP stream and detached-process permission event. Focused 13-test suite passed three consecutive runs (**39/39 executions**); full repository suite **804/804 PASS**. Build, browser module syntax checks, release artifact verification and CLI version **1.18.0** passed. `npm pack --dry-run` passed with 329 package files (520.0 kB packed; 2.3 MB unpacked). No external provider API calls were made. Physical Android/Brave validation remains open; local test timing is not a device/network SLA. Detailed report: `docs/phases/PHASE14I-H-LIVE-WEBVIEW-TOOL-CARDS.md`.

Phase 14I remains IN PROGRESS. Phase 14H compaction/headroom/provider-backed validation remains open and is not accepted by this increment.

---

# 2026-11-13 — Phase 14I-H live Web View tool-card projection

Resumed from the Phase 14I-G source archive and traced the active browser event path from Agent callbacks through the foreground prompt SSE, SessionEventBus, durable `tool.call` JSONL records, session event SSE, snapshot projection and transcript rendering. The foreground prompt stream intentionally suppresses its duplicate EventBus copy, but its `tool_start`/`tool_end` handlers were only updating the activity/run-bar surfaces. Because the transcript renderer only drew cards from the persisted assistant `tool_calls` snapshot, active tools could be missing from the transcript while the snapshot lagged.

Reviewed OpenCode's `packages/core/src/session/message-updater.ts` / tool-progress tests: durable tool start/call/success/failure are projected into one normalized tool message part, while ephemeral progress does not become a second source of truth. Reviewed the supplied OpenClaude `SSETransport.ts`: it resumes with a sequence high-water mark and `Last-Event-ID`, with bounded seen-sequence deduplication. Adapted only the relevant projection/replay principles to TermAgent's existing `ToolCallLifecycle`, `SessionStore`, authenticated `TermAgentClient` stream and snapshot contract.

Added `web/app/tool-transcript.js`, a dependency-free, bounded presentation projection keyed by `callId`. Foreground tool-start creates a running card immediately; tool-end updates that same card with its captured output and outcome; durable lifecycle events and non-foreground live events reconcile the same ID. When the snapshot contains the persisted assistant tool call, the transient card is filtered out. Fixed error status precedence for tool calls that have an output message but settled in an error/interrupted state. Added authenticated static serving for the module and regression tests for live start/end, argument retention, error status, map bounds, no terminal-state regression, snapshot convergence and actual SSE disconnect/reconnect replay.

Verification: `npm run build` PASS; browser module syntax checks PASS; focused Web View + live tool-card + live-activity/event-stream regression batch **21/21 PASS**; full repository suite **796/796 PASS** (`node --test --test-concurrency=4 tests/*.test.mjs`, 32.4s); `node scripts/verify-dist.mjs` PASS; CLI reports `1.18.0`; `npm pack --dry-run` PASS (328 files, 517.0 kB package, 2.2 MB unpacked). The initial full-suite run exposed a transient `ENOTEMPTY` cleanup race in the Phase 13E managed-shell test fixture; fixture cleanup now retries transient directory-entry races, and the subsequent full suite passed cleanly. No real provider calls were made. Physical Android/Termux browser validation remains open. Phase 14I remains IN PROGRESS and Phase 14H remains IN PROGRESS as a monitored risk; this increment does not close or accept Phase 14H.

---

# 2026-11-13 — Phase 14I-G shared process-lock migration continuation

The initial Phase 14I-G implementation had hardened the SessionStore state lease but left the turn lease and TaskManager/TaskEventLog locks on short PID-only lock files. Reviewed the upstream OpenClaude `settingsFileTransaction.ts` and `transcriptFileLock.ts` ownership/recovery patterns already documented in the G report, then extracted the proven protocol into `src/util/process-lock.ts`. Migrated SessionStore state and turn leases, TaskManager task-record and scheduler/session locks, and TaskEventLog locks to the shared helper. It publishes complete version-2 owner directories atomically, checks host/PID/process-start identity, preserves legacy PID/token lock files during rolling upgrades, quarantines malformed/dead owners safely, uses bounded exponential backoff with jitter, and retires only the exact owner token. State-lock diagnostics remain intact.

Added seven migration tests for v2 publication/release, legacy live/dead owners, modified-owner release refusal, multi-process TaskEventLog sequence integrity, TaskManager lock adoption, SessionStore turn lock adoption, and crash recovery after owner process exit. Verification: `npm run build` PASS; focused lock + session + task + Phase 3 regression batch **63/63 PASS**; full repository suite `node --test --test-concurrency=4 tests/*.test.mjs` **791/791 PASS** after correcting the fail-fast turn-admission compatibility behavior and making the concurrent fixture cleanup retry transient directory-entry races. `node scripts/verify-dist.mjs` and `npm pack --dry-run` checks are recorded in the release verification. No external AI/provider API calls. Physical Termux and Web View validation remain open.

Phase 14I-G remains partial; Phase 14I and monitored-risk Phase 14H remain IN PROGRESS.

---

# 2026-11-13 — Phase 14I-G session-state lock integrity and sequence checkpoint

Reviewed OpenClaude's `settingsFileTransaction.ts` and `transcriptFileLock.ts`, adapting its versioned host/PID/token/process-start owner identity, initialized pending lock directory, atomic publication, owner-checked retirement, stale-owner recovery tombstones, and bounded asynchronous waiting to TermAgent's existing `SessionStore`. OpenCode code searches did not surface a directly reusable session-state lock implementation; no OpenCode lock design is claimed here.

`SessionStore` state leases now use version-2 owner directories, Linux process-start identity (boot ID plus `/proc/<pid>/stat` start ticks), host-aware conservative liveness, token-specific recovery tombstones, compare-before-retire release, and bounded exponential backoff with jitter. The default wait is 30 seconds; `TERMAGENT_SESSION_LOCK_WAIT_MS` is clamped between 100 ms and 120 seconds. Legacy file-style state locks remain readable for rolling upgrades. A timeout does not reclaim an owner whose liveness is unknown. Corrected diagnostics to report the *observed previous owner* rather than the new lease holder.

The JSONL append path now repairs only its trailing line and uses a rebuildable terminal-hash sequence checkpoint refreshed every 32 events or 1 MiB. Each SessionStore instance scans the authoritative JSONL once at startup; later appends validate the checkpoint and replay the suffix (up to 16 MiB), falling back to a full scan when necessary. JSONL remains source of truth. Invalid checkpoints recover from the log, and interior sequence gaps are rejected. Added redacted in-memory lock/sequence diagnostics.

Added 14 focused lock/index tests, including eight independent concurrent writers, actual SIGKILL of a process holding a state lock followed by recovery, PID reuse, owner token mutation during release, restart/checkpoint replay, corrupted checkpoint, partial tail, and interior sequence-gap rejection. The first full-suite run exposed that a test's deliberately colocated workspace/session root let `SnapshotStore.restore()` delete the active state lock and roll back the session log. Fixed the existing SnapshotStore integration by passing the current session JSONL, sequence checkpoint, turn lock and state-lock artifacts as per-session workspace exclusions. The v0.9 checkpoint regression now verifies the append-only log retains the later message and that the restore appends its own contiguous semantic event. Verification: `npm run build` PASS; focused state-lock + Phase 14A event + Phase 3 + v0.9 checkpoint regression set **60/60 PASS**; Phase 14I-G's 14-test suite passed five consecutive repetitions (**70/70** executions); expanded nine-file Phase 14I integration batch **95/95 PASS**; full repository suite `node --test --test-concurrency=4 tests/*.test.mjs` **784/784 PASS**. `node scripts/verify-dist.mjs` PASS; CLI reports `1.18.0`; `npm pack --dry-run` PASS (325 files, 515.7 kB tarball, 2.2 MB unpacked). No external AI/provider API calls. Physical Termux and Web View E2E remain untested.

Partial scope: the legacy SessionStore turn lease and TaskManager/TaskEventLog locks are not migrated in this increment. Diagnostics are not yet exposed via `/doctor`/Web View. Startup sequence validation remains one full scan per SessionStore instance; no numeric speed-up claim is made. Physical Termux validation and large-log benchmarking remain open. Phase 14I and Phase 14H remain IN PROGRESS. Full report: `docs/phases/PHASE14I-G-SESSION-LOCKS-AND-SEQUENCE-INDEX.md`.

---

# 2026-11-13 — Phase 14I-F notification race and recovery hardening

Resumed from the Phase 14I-E source archive. Reviewed OpenClaude's `LocalAgentTask.tsx` and `messageQueueManager.ts`: completion notification admission is guarded by an atomic per-task `notified` state transition before enqueueing the model-visible notification. Preserved TermAgent's stronger durable task-ID idempotency in `SessionStore` and the existing task graph rather than adding a queue/broker. OpenCode's resumable child-session/task identity remains the governing rule for continuing existing work.

Added `tests/phase14i-notification-races.test.mjs` plus a detached-process fixture. Four independent Node processes concurrently raced eight shared notification IDs plus twelve unique IDs each; exactly 56 unique durable notifications were admitted with strictly increasing unique session sequences. Four independent consumers then raced the same mailbox; exactly 56 notification messages were durably admitted once. Two independent `TaskManager` instances raced duplicate terminal completion for 12 child tasks; exactly one parent notification was recorded per child. A deterministic crash-window test fails task-event acknowledgement after the parent JSONL append, then constructs a fresh manager and runs recovery twice; the parent notification and task acknowledgement remain singular.

Fixed a real same-process wakeup gap: `TaskManager.notifyParentCompletion()` and `recordChildReconciliation()` previously created a detached `SessionStore` with no runtime `SessionEventBus`. Added `TaskManager.setSessionStore()` and bind the canonical store in `src/server/runtime.ts` and `src/cli/repl.ts`. In-process durable task events now wake attached subscribers immediately; detached workers continue to rely on the HTTP SSE durable-sequence poll because their process cannot share the daemon's in-memory event bus.

Focused Phase 14I-F race tests: 4/4 PASS and then 5 additional consecutive repetitions (20/20 test executions passed). TypeScript build PASS. Full repository suite `node --test --test-concurrency=4 tests/*.test.mjs`: 770/770 PASS on a clean run. One separate repeated full-suite run surfaced an intermittent `EPIPE` in the untouched `tests/plugin-components-phase5.test.mjs` pre-tool hook failure test; that file passes 12/12 when run alone. The default serial `npm test` command exceeded a 240-second cap after 243 tests, and a concurrency-2 run exceeded a 180-second cap after 439 tests; neither produced a failure report before termination. `node scripts/verify-dist.mjs` PASS; CLI reports 1.18.0; `npm pack --dry-run` PASS (325 files). No provider/API calls used. Physical Termux/browser E2E remains untested.

# 2026-11-13 — Phase 14I-E runtime parent completion barrier

Reviewed OpenClaude's `TaskOutputTool.waitForTaskCompletion()`, `LocalMainSessionTask` and `messageQueueManager` in the supplied upstream source archive. Adapted its bounded non-cancelling wait and active-parent notification behavior to TermAgent's existing Agent loop, `TaskManager` and `SessionStore`.

The same TaskManager is now injected into server, terminal and detached child-worker Agents. Before a no-tool response is released as final, the Agent observes direct child-agent tasks launched in the current parent session/task/turn. It waits concurrently for active child agents using `TaskManager.wait()` (default 30 seconds, configurable with `TERMAGENT_PARENT_CHILD_WAIT_MS`, capped at 120 seconds), records a durable reconciliation event, and consumes any newly admitted completion notifications into the active turn. It also retries a missed terminal background-agent notification under the existing per-task lock before releasing the final answer. Candidate final text is buffered while child work is unresolved. If the child completes during the wait, the premature candidate answer is discarded and a fresh response is requested with the child notification in context. If work remains active at timeout, the candidate text is never streamed; the runtime returns an explicit not-complete status with outstanding task IDs. Workers are not cancelled. Persistent background shell services are excluded from this barrier.

Added `tests/phase14i-parent-completion-gate.test.mjs`: active-child final-text suppression and durable partial reconciliation; missed terminal notification repair, consumption, and fresh final response. Updated the older Phase 3 parallel rollback assertion to match the intended Phase 14I-D behavior (workers are cancelled, not merely marked failed). `npm run build` PASS; focused Phase 14I/13I/Agent regression batch 53/53 PASS; full repository suite with concurrency 4 766/766 PASS; release artifact verification PASS; CLI version 1.18.0; `npm pack --dry-run` PASS (325 files). No external provider API calls or AI tokens used. Physical Termux/Web View validation not performed.

Phase 14I remains IN PROGRESS. Phase 14H remains IN PROGRESS as a monitored risk. Remaining Phase 14I work includes notification race/restart stress, session-state lock ownership and diagnostics, JSONL indexing, and live terminal/Web View event convergence. See `docs/phases/PHASE14I-E-PARENT-COMPLETION-GATE.md`.

---

# 2026-11-12 — Phase 14I-D durable child launch admission and duplicate prevention

Resumed from Phase 14I-C. Studied OpenCode's current `packages/opencode/src/tool/task.ts`: it preserves child-session identity through `task_id` and explicitly tells the parent not to duplicate the work of an active background child. Reviewed the supplied OpenClaude task registry/worker flow for shared task identity and terminal-state admission. Adapted those invariants to TermAgent's existing `TaskManager` rather than adding a new scheduler or task subsystem.

`TaskManager.createAgent()` now derives a stable launch fingerprint from the parent session/task/turn, resolved workspace, normalized prompt, sorted workspace scopes, specialist role and selected provider route. Fingerprint-specific lock admission serializes equivalent launches before task creation. Equivalent queued/running work is rejected even when the caller is using `coordinated=true`; the error points the parent to `task_status` or the existing `task_id` resume path. An equivalent terminal task requires an explicit `retry_reason` (12–500 characters), and a previously used retry-reason fingerprint cannot be reused for another equivalent retry. The reason is appended to the child prompt so the worker can directly address it. This verifies explicit declaration, not semantic truth of the changed cause; semantic paraphrase/no-progress detection remains open.

`task`, `background_agent`, and each entry in `parallel_agents` forward the same retry field into the shared admission path. `parallel_agents` now cancels workers already started by a batch if a later child cannot be admitted or spawned, preventing the earlier batch members from being left running after an overall launch error. `task_id` resume semantics are unchanged.

Added deterministic regressions for concurrent duplicate admission in coordinated mode, punctuation/case/whitespace normalization, changed and repeated retry reasons, persistence across TaskManager restart, independent turn/workspace scopes, background-agent retry forwarding, and parallel batch rollback after a later duplicate rejection.

Verification for this increment: `npm run build` PASS; `node --test tests/phase14i-parent-orchestration.test.mjs` **10/10 PASS**; expanded nine-file compatibility regression batch **57/57 PASS**; `node scripts/verify-dist.mjs` PASS; `node dist/index.js --version` reports `1.18.0`; `npm pack --dry-run` PASS (325 package files; ~509.1 kB tarball; 2.2 MB unpacked). No provider API calls or external AI/API tokens were used. The full repository suite and physical Termux/Web View validation were not run for this increment.

Phase 14I remains IN PROGRESS. Phase 14H remains IN PROGRESS as a monitored risk under the existing user decision. Next Phase 14I work: hard parent completion gate, notification race/restart stress, session lock ownership/diagnostics and live terminal/Web View convergence. See `docs/phases/PHASE14I-D-DURABLE-CHILD-LAUNCH-DEDUPLICATION.md`.

---

# 2026-11-12 — Phase 14I-C unified child-provider credential handoff

Compared the child-provider paths against the supplied OpenClaude worker/task flow and OpenCode's provider-service authentication boundary. Adapted the relevant invariant to TermAgent's detached-process architecture: provider route selection happens once in the parent, but raw credentials never enter durable task state. Consolidated the duplicated `parallel_agents`, `background_agent` and `task` snapshot logic behind `childProviderSnapshot()` and selected `ProviderRouter` subagent routes explicitly.

The existing `TaskManager` now owns an in-memory map keyed by an opaque persisted credential reference. If the selected API key exists only in memory, `spawnWorker()` sends it over a one-shot inherited fd 3 pipe; it is not added to environment variables or command arguments. `worker-entry.ts` consumes/closes that descriptor and removes the handoff marker before provider construction. The worker combines the credential with the secret-free provider snapshot only in process memory. Environment-backed credentials preserve only their environment-variable reference when available. Remote missing-key preflight fails clearly; intentionally keyless loopback routes remain supported. Resuming a terminal `task_id` with the same provider/model/base URL refreshes its safe snapshot and rebinds the memory credential after a manager restart; a changed route is rejected rather than silently changing the existing child session.

Added deterministic tests for memory/environment credential classification, exact subagent-route selection, remote missing-key preflight, local keyless routes, secret absence from task/event files, fd 3 handoff, daemon-manager restart/rebind, worker config normalization, and wiring through background/parallel/task tools. Focused Phase 14I credential + parent reconciliation + background report + Phase 13I task subset: **26/26 PASS**. Expanded nine-file compatibility batch (including Phase 14F.5 subagents, Phase 13N-G specialists, tool contracts, runtime features and release hardening): **52/52 PASS**. `npm run build`: PASS. No external provider calls or API tokens were used. Full repository suite was not rerun in this increment; the earlier full-suite attempt timed out at its configured command limit. No physical Termux or live browser/daemon test was performed.

Remaining Phase 14I work: full provider/account/adapter identity and credential lifecycle, hard parent completion gating and duplicate/no-progress prevention, notification race/restart stress, session lock ownership/hold-time diagnostics, durable JSONL indexing, and live terminal/Web View convergence. Phase 14I remains IN PROGRESS; Phase 14H remains IN PROGRESS and is treated as a monitored risk under the user's explicit decision to continue without exhaustive provider-backed validation.

---

# 2026-11-12 — Phase 14I-B parent-turn child reconciliation continuation

Continued Phase 14I-B beyond parallel batch waits. Compared the supplied OpenClaude task-output implementation with OpenCode's current `packages/opencode/src/tool/task.ts`: preserve `task_id` identity for resumable children; do not poll or duplicate background work; wait with a bounded, non-cancelling observation when the result is required; and return background completion to the parent through its existing conversation path.

Added durable `parentTurnId` to existing task records and threaded the active Agent turn through `ToolContext` into `task`, `background_agent`, `parallel_agents`, persistent background shell, `bash`, `git`, and verification task creation. Extended the existing `task_status` tool with `all_children: true`, so the parent can enumerate direct children of its current session/task and, by default, only children launched in the current turn. `include_previous_turns: true` opts into older children. Optional blocking waits observe all children concurrently, distinguish queued/running/completed/failed/cancelled/timed_out, cap timeouts at 120 seconds, and never cancel timed-out workers. Result/error previews are bounded. Parent observations are durably written to the existing SessionStore as `task.reconciliation` / `session.task.reconciled`. Agent instructions now require retaining child IDs/scopes, avoiding duplicate work and repeated polling, and reconciling current-turn children before declaring completion.

This is a model-level completion contract rather than a hard runtime finalization barrier. No new task manager, task broker, or worker runtime was introduced. Remaining parent orchestration gaps include hard completion gating, repeated no-progress launch detection and deterministic retry-cause controls. Provider credential resolution, session locks, live Web View event convergence, and restart/stress coverage remain open.

Verification: `npm run build` PASS; `node scripts/verify-dist.mjs` PASS; `npm pack --dry-run` PASS (325 package files; 505.4 kB package, 2.2 MB unpacked); focused tests `tests/phase14i-parent-orchestration.test.mjs`, `tests/phase14i-background-report-delivery.test.mjs`, and `tests/phase13i-tasks.test.mjs` **19/19 PASS**. The full `npm test` command was attempted with a 180-second execution cap and exceeded it during the early UI groups; no assertion failure appeared in captured output, but the global suite is not marked passed. Tests use local deterministic task fixtures; no provider requests or external AI/API tokens were used. Physical Termux/Web View validation was not run for this continuation. See `docs/phases/PHASE14I-B-PARALLEL-RECONCILIATION.md`.

Phase 14I remains IN PROGRESS. Phase 14H remains IN PROGRESS and stays a monitored risk; no 14H acceptance claim is made.

---

# 2026-11-12 — Phase 14I-B parallel child outcome reconciliation

Resumed from the Phase 14I-A source archive and continued the next explicit TODO item. Reviewed OpenClaude `src/tools/TaskOutputTool/TaskOutputTool.tsx` and its bounded blocking/non-blocking wait contract. Adapted that pattern to the existing TermAgent `TaskManager.wait()` primitive inside `parallel_agents`; no new task manager or worker runtime was introduced.

`parallel_agents` retains its non-blocking default and adds opt-in `wait_for_completion` with a validated 0–120,000 ms per-child `timeout_ms` (30,000 ms default). The aggregate observes every launched child concurrently and distinguishes completed, failed, cancelled, and timed-out states. Timeout is observational and leaves workers running; timed-out items include their queued/running state. Child IDs and output/session references are preserved, while result/error previews are capped at 2,000/1,000 characters and full logs are excluded.

Verification: `npm run build` PASS; `node --test tests/phase14i-parent-orchestration.test.mjs tests/phase14i-background-report-delivery.test.mjs tests/phase13i-tasks.test.mjs` **16/16 PASS**; `node scripts/verify-dist.mjs` PASS; `npm pack --dry-run` PASS (325 package files; ~503.5 kB tarball). Deterministic local task workers only; no provider requests or external AI/API tokens. See `docs/phases/PHASE14I-B-PARALLEL-RECONCILIATION.md`.

Still open: reconciliation across separately launched background/task calls, parent decision gating, duplicate/no-progress launch prevention, unified child-provider credential resolution, session lock integrity, live terminal/Web View event convergence, and crash/restart stress coverage. Phase 14I remains IN PROGRESS; Phase 14H remains IN PROGRESS and is treated as a monitored risk per the user's instruction.

# 2026-11-12 — Phase 14I-A durable background task reports and active-turn delivery

User authorized Phase 14I to begin while Phase 14H remains IN PROGRESS, to avoid further exhaustive provider-backed testing/token expenditure. Phase 14H is not marked accepted; its physical Termux/headroom, cross-provider and real provider-rejected overflow checks remain known open risks. Any Phase 14H regression encountered during normal work will be addressed when it appears.

Inspected current OpenCode `SessionSubagentReport`, `SubagentCompletion`, restart recovery and background-job implementations, plus OpenClaude's `LocalMainSessionTask` and shared message queue. Adapted their durable report-before-delivery, stable task-ID idempotency, parent synthetic-message admission and active-loop notification patterns using TermAgent's existing `TaskManager`, `SessionStore`, state lease, JSONL and `Agent.run()` loop. No new queue service, event broker, dependency, or model runtime was introduced.

Fixed the active-parent gap: `Agent.run()` now drains durable child completion/failure notifications before each subsequent model request in the same turn, not just once at the next user turn. An idle parent does not trigger a new model call; the result remains pending until its next ordinary user turn. A consumed notification is represented by one durable `message` event containing the `taskNotification` identity, making model-visible message admission and acknowledgement a single append. Notification admission is idempotent by task ID. `TaskManager.recover()` retries terminal background reports when the task record did not persist `parentNotified`, without duplicating an already admitted parent notification.

Verification: `npm run build` PASS. `node --test tests/phase14i-background-report-delivery.test.mjs tests/phase13i-tasks.test.mjs` PASS (14/14). The combined focused command including Phase 14H provider-trace and context-continuity tests passed 44/44 after the final single-event acknowledgement refinement. The Phase 14I tests cover concurrent duplicate admission/consumption through independent `SessionStore` instances, current-turn delivery on the request after a tool round, and recovery replay without duplicate parent events. These use a deterministic mock provider; no external AI/API tokens were used.

Still open in Phase 14I: explicit parent-level task orchestration/status reconciliation; unified child-provider credential snapshot/resolution; lock contention and ownership diagnostics; live SSE/client event convergence; multi-process crash/restart and stress tests. This increment does not close Phase 14I or the full Phase 14 gate. Full implementation report: `docs/phases/PHASE14I-A-BACKGROUND-TASK-REPORTS.md`.

---

# 2026-11-11 — Phase 14H adaptive-estimator shadow replay

Resumed Phase 14H using the user-supplied `provider-traces.zip` (110 captures) and matching `mwbs4kru-6f3f02ae.jsonl` (1,161 durable events). The replay validates the session identity through the trace's SHA-256 session hash and matches all 110 captures to durable `provider.usage` events by turn/round, timestamp, provider, model, context window, input/output counts, and full-request estimate. All 11 turns match, and the three completed compaction boundaries are replayed. The files contain prompt, tool, code and response content, so the raw trace/session data remains excluded from the source archive.

The first (raw) replay confirms a 40.5% weighted undercount by the local full-request estimator. However, a shadow replay of the existing `Agent.run()` calibration formula tells a different story: aggregate signed adaptive prediction error is +0.1% (slight overestimation), mean absolute per-request error 3.5%, p50 2.1%, p95 13.7%, maximum 29.3%. Ten of 11 turns seed calibration from prior persisted usage; 106 requests are measured-baseline-backed, 109 use the rolling route ratio, and none have a native token count. The first request is a cold start and is predicted from the raw local estimate only.

One request crossed the usable budget: 84,381 provider-observed input against 84,000 usable. Adaptive prediction was 82,463, so the request exceeded the budget by 381 tokens; the predictor was 2.27% low. The largest absolute adaptive error is a conservative post-compaction overestimate (39,285 versus 30,377, 29.3%). The three compactions show provider-observed input declining afterward, but this chronology is observational, not a clean-equivalent A/B. This single `openai-compatible/mercury-3` route supports the current route-scoped calibration strategy; it is not evidence for a global multiplier or for all providers.

Reviewed OpenCode `packages/core/src/util/token.ts` (generic chars/4 estimate) and OpenClaude `src/services/tokenEstimation.ts` plus `src/utils/requestSizeBreakdown.ts` (optional provider counts, content categories/bounds, and request contributor allocation). The upstream rough heuristics are not a suitable replacement for TermAgent's route-scoped online calibration on this dataset. No runtime token-estimation behavior was changed in this iteration. The replay utility now accepts `--session-log`, refuses mismatched session identity, simulates predictions without looking ahead to the current response usage, resets measured baselines across compaction and route changes, and explicitly prints budget-crossing misses and calibration source distribution.

Added deterministic regression tests for no-lookahead, persisted-usage seeding across turns, compaction baseline reset, route-change reset and identity mismatch refusal. Focused provider trace suite: **9/9 PASS**. The complete current repository suite passed **85/85 test files; 744/744 tests PASS** at serial concurrency. `npm run build`, `node scripts/verify-dist.mjs`, `node dist/index.js --version` (`1.18.0`), and `npm pack --dry-run` (325 files; 501.5 kB tarball) also PASS. No provider calls were made by the replay. Native count comparison, controlled provider-backed compaction A/B, another route/model, overflow-path validation using a provider rejection, and physical Termux verification remain open. Phase 14H remains **IN PROGRESS**; Phase 14I has not started.

Replay command:

```sh
npm run phase14h:provider-replay -- "$HOME/.termagent/provider-traces" --session-log /path/to/session.jsonl
```

Research references:
- https://github.com/anomalyco/opencode/blob/dev/packages/core/src/util/token.ts
- https://github.com/Twigpine/openclaude/blob/main/src/services/tokenEstimation.ts
- https://github.com/Twigpine/openclaude/blob/main/src/utils/requestSizeBreakdown.ts

---

# 2026-11-10 — Phase 14H provider-measured compaction trigger repair

Resumed from the second user-supplied session log (`mwai6tsy-80da7804.jsonl`). The 1,024-event trace contains 9 committed turns, 90/90 provider-reported usage rounds, 131/131 paired tool calls/results, 9 baseline checkpoints, and zero compaction events/full-compaction checkpoints. Across those reports it records 12,043,265 inclusive input tokens (1,693,999 uncached + 10,349,266 cache read), 87,501 output tokens, and 12,130,766 total tokens. Its weighted message-estimate drift is +31.9%. The trace's analyzer reports 122,998 reconstructed message-estimate tokens and 0 compactions. The durable log does not independently attest that the provider usage originated from a live endpoint.

The failure had two causes in the existing `Agent.run()` path: automatic compaction only used the local estimated request footprint (ignoring prior durable provider-measured input occupancy), and final/no-tool response branches returned before invoking the post-round compaction hook. Consequently a route without a native count endpoint could keep reporting >200K measured input while the local estimate remained much lower and the turn returned to Ready without a compaction event.

Reviewed current OpenCode `packages/core/src/session/compaction.ts` (`Estimate = measured + estimated`, last provider-measured prompt as anchor, estimate only subsequent deltas) and OpenClaude `src/services/compact/autoCompact.ts` (output reservation, forced overflow recovery and bounded failure handling). Adapted the measured-plus-estimated anchor using TermAgent's existing `provider.usage` JSONL events, request-accounting helper, `Agent.run()` and compactor. New usage events persist `estimateRequestTokens` (full request footprint, including tool schemas and multimodal estimate); old events remain supported with the existing message-estimate plus schema fallback. The runtime derives a short, bounded, route/model/window-scoped median correction from up to five recent measured samples; it is not global and resets on route changes. The compaction trigger compares local estimate, route-corrected estimate, measured anchor plus added-request delta, and any native input count. The post-provider-response hook now also runs after a final no-tool response and terminal tool-blocked branches, so over-budget usage causes compaction before returning Ready. The UI marks post-compaction/reconstructed local values with `~` while provider-measured live usage remains unmarked.

Regression coverage reproduces both failures: (1) resumed OpenAI-compatible route where last provider-measured context exceeds the local estimate and compaction must occur before the next request; (2) provider-reported oversized final response where compaction must occur before the run returns. Existing native-count preflight and old-report compatibility remain covered. No extra usage store, tokenizer dependency, compaction subsystem, or new provider route was added.

Verification: complete repository inventory **104/104 test files; 874/874 tests PASS**, executed serially in bounded batches. Focused Phase 14H continuity/controlled replay/provider trace/session replay and semantic UI gate **47/47 PASS**. `tsc -p tsconfig.json --pretty false` PASS; `node scripts/verify-dist.mjs` PASS; `npm pack --dry-run` PASS (**325 files**, 500.8 kB package); `node dist/index.js --version` reports `1.18.0`; `TERMAGENT_ALLOW_NON_ANDROID=1 npm run device:smoke` PASS on Linux x64 only (`termux:false`). No physical Android/Termux test or live provider request was performed. The uploaded 1,024-event trace itself still has zero compactions; the new tests validate the corrected runtime paths, not a provider-backed replay of that historical request stream. Phase 14H remains **IN PROGRESS**; Phase 14I has not started.

---

# 2026-11-10 — Phase 14H durable session usage replay reconciliation

Resumed Phase 14H from a user-supplied 136-event durable session log (`mwah4u1t-68024136`). The log contains 3 committed turns, 11 `provider.usage` records marked as provider-reported, 17 completed tool calls with 17 matching tool results, and 3 baseline context checkpoints. It records no compaction event and no full-compaction checkpoint, so it cannot support a clean-equivalent compaction A/B. All 11 usage records are from the single recorded route `openai-compatible/mercury-3`; their origin is not independently attested by the log analyzer.

The replay initially reported `0/33` provider usage events because it searched only `provider.turn` lifecycle payloads. The current runtime persists usage as a distinct durable `provider.usage` event. Fixed `tools/phase14h-session-replay.mjs` to use the existing `aggregateProviderUsageEvents()` from `dist/providers/types.js`, recognize dedicated events, retain compatibility with older usage embedded in `provider.turn`, and avoid double-counting the legacy copy when the dedicated event exists. Added strict round-key parsing so null/blank round identifiers are not coerced to round zero. No new usage store, estimator, or aggregation path was introduced.

The corrected replay reports **11/11 provider rounds recorded**, 314,389 inclusive input tokens (76,440 uncached + 237,949 cache read), 5,631 output tokens, and 320,020 total tokens. Cache reads represent approximately **75.7%** of reported input. The weighted message-estimate drift is **+19.7% relative to provider-measured context**; this is not the same denominator as the provider-trace replay's full-request drift. All usage records belong to one route and one session, so do not apply a global estimator multiplier from this sample. Native count drift is unavailable for this route in the supplied trace.

Upstream review was refreshed against OpenCode's explicit `SessionEvent.UsageRecorded` flow and non-overlapping usage normalization (`packages/core/src/session/usage.ts`, `packages/ai/src/schema/events.ts`, `packages/core/src/session/compaction.ts`), plus OpenClaude's VCR and request-size contributor breakdown (`src/services/vcr.ts`, `src/utils/requestSizeBreakdown.ts`). TermAgent reuses its existing durable usage event and shared aggregation helper. References: https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/usage.ts ; https://github.com/anomalyco/opencode/blob/dev/packages/core/src/session/compaction.ts ; https://github.com/Twigpine/openclaude/blob/main/src/services/vcr.ts ; https://github.com/Twigpine/openclaude/blob/main/src/utils/requestSizeBreakdown.ts .

Verification: `node --check` on replay tool and test: PASS; Phase 14H continuity/controlled replay/provider trace/session replay focused suite: **34/34 PASS** (serial). The replay output for the supplied session has 0 sequence/epoch mismatches, 17/17 tool pairs, 0 duplicate result IDs, and 3 baseline checkpoints. The four-worker full repository run was attempted after this patch but hit the 240-second execution limit after test 446 without an assertion failure or final TAP summary; this is inconclusive, not a pass. `npm run build`, `node scripts/verify-dist.mjs`, `npm pack --dry-run` (325 files), and `node dist/index.js --version` (`1.18.0`) pass. No physical Termux validation was performed. Phase 14H remains **IN PROGRESS**; Phase 14I has not started.

---

# 2026-11-10 — Phase 14H opt-in provider trace capture and replay

Reviewed OpenCode's Claude Agent recorded-session fake-process approach (`specs/v2/claude-agent-provider.md`, `packages/core/test/plugin/provider/claude-agent/lib/fake-claude.ts`) and OpenClaude's VCR capture/normalization path (`src/services/vcr.ts`) plus request-size breakdown (`src/utils/requestSizeBreakdown.ts`). Adapted the applicable pattern to TermAgent's existing `Agent.run()` → provider-adapter boundary; no alternate provider runner, SDK, storage service, or second estimator was introduced.

Added `src/providers/trace.ts` and wired it into successful provider rounds. `TERMAGENT_PROVIDER_TRACE_DIR` opts in to atomic request-trace files containing exact provider-boundary messages/tool schemas, route/window provenance, local request-component estimates, normalized provider usage, optional provider-native count, and response/tool-call content. Capture is disabled by default, uses `0700` directories and `0600` files, writes atomically, enforces a 32 MiB record ceiling, and excludes provider configuration/credentials/endpoints. Exact prompt and response text is not scrubbed because that would invalidate exact-payload comparisons; it can contain pasted secrets or personal data and requires private handling.

Added `tools/phase14h-provider-trace-replay.mjs` and `npm run phase14h:provider-replay`. The analyzer validates the request SHA-256, recomputes TermAgent's existing `accountContext()` and message estimates, and compares those with captured provider usage and optional native counts. It reports whether provider-usage values are present, but cannot independently authenticate whether a trace came from a live provider or a synthetic/test adapter. No real live-provider trace has been collected in this environment. The clean-equivalent legacy-vs-current compaction A/B remains open because it still needs chronological production request states and deterministic recorded tool outcomes.

A review caught and corrected two overclaims before packaging: the trace metadata now distinguishes provider configuration credentials from possible secrets inside prompt/response content, and the analyzer no longer labels any file containing usage fields as intrinsically `providerBacked`.

Verification: `npm run build` PASS; provider trace focused tests **6/6 PASS**; combined Phase 14H/provider-native-count tests **37/37 PASS**; the complete repository inventory **84/84 test files, 733/733 tests PASS** when run in serial batches with zero failures. The single combined `npm test` process exceeded the available tool time limit before printing its final TAP summary; the full file set was instead executed successfully in batches. `node --check tools/phase14h-provider-trace-replay.mjs` PASS; `node scripts/verify-dist.mjs` PASS; `npm pack --dry-run` PASS (**325 package files**); `node dist/index.js --version` reports `1.18.0`; device smoke passes as Linux x64 only (`termux:false`). No physical Android/Termux run is claimed.

Phase 14H remains **IN PROGRESS**. Next: capture traces from a real configured provider, review/redact before sharing, and build a clean-equivalent replay using matching request chronology and recorded tool outcomes. Workspace-wide usage semantics, exact multimodal/framing costs, broader summary-shortening audits, 500K/1M and constrained-memory benchmarks, nested subagent scope cases, and physical Termux checks also remain open. Do not begin Phase 14I until 14H acceptance is closed.

---

# 2026-11-09 — Phase 14H durable provider-usage history projection

Adapted OpenCode's session-level usage normalization and aggregation pattern to TermAgent's existing `provider.usage` JSONL events. The aggregator validates persisted records, streams through the event list without constructing a second event-sized array, groups by provider/model (bounded to 32 route buckets plus an overflow bucket), and reports request counts, inclusive token totals, cache/reasoning/tool-use breakdowns, measured context average/peak, and weighted estimator drift. Inclusive totals remain authoritative: cache and reasoning fields are breakdowns and are never added to them again. No pricing is guessed and no cost is displayed.

The terminal `/usage` command now reads the durable event history. The existing context snapshot now includes the same per-session usage aggregate, so `/usage` in Web View and its context inspector consume the daemon's canonical projection. No new API route, data store, telemetry service, or dependency was introduced. The provider usage data remains session-scoped; workspace-wide aggregation across all sessions is still open.

Upstream review: OpenCode `packages/core/src/session/usage.ts`, `packages/core/src/session/stats.ts`, and `packages/core/test/session-stats.test.ts` (commit `2f0e2dbbff4b271b122399b89a1d8965c2a40fe0`). Adapted its normalization/additive aggregation and durable-history testing principles, not its Effect/Drizzle/SQLite implementation. OpenClaude's supplied `src/services/tokenEstimation.ts` and `src/utils/requestSizeBreakdown.ts` informed the existing provider usage and context-estimate boundaries; no second accounting system was copied. See `docs/research/PHASE14H-HISTORICAL-USAGE-AGGREGATION.md`.

Verification for this slice: TypeScript build PASS; browser JavaScript syntax PASS; combined Phase 14H, provider-native-count, HTTP SDK and Web View focused suites **42/42 PASS**. The HTTP test writes a durable usage event and verifies both the context API and initial snapshot aggregate it without double-counting. The full repository test runner did not reach a final TAP summary in this environment: the four-worker run hit a 180-second tool limit and the serial run hit a 360-second tool limit without printing an assertion failure at the point of interruption. These runs are **inconclusive**, not passes or confirmed test failures; full-suite completion remains pending. `node scripts/verify-dist.mjs` and `npm pack --dry-run` PASS (323 package files). Phase 14H remains **IN PROGRESS**.

---

# 2026-11-09 — Phase 14H provider-native input-count preflight

Reviewed OpenCode's lightweight `packages/core/src/util/token.ts` estimator and OpenClaude 0.31.0's `src/services/tokenEstimation.ts` API-count path. Implemented the optional provider-boundary pattern in TermAgent's existing Anthropic and Gemini adapters; no tokenizer dependency or parallel accounting service was introduced.

Both adapters reuse their existing request-lowering helpers and strip generation-only fields before calling the native count endpoint. Anthropic uses `/v1/messages/count_tokens` and reads `input_tokens`; Gemini uses `/v1beta/models/{model}:countTokens` and reads `totalTokens`. The Agent only preflights when the local estimate reaches 72% of usable capacity, uses the larger local/native value, passes the pre-compaction count to the durable compaction-start diagnostic, then recounts the compacted projection before generation. The compaction completion record no longer repeats the stale pre-compaction value as an after measurement. Unsupported 404/405/501 endpoints are cached per provider instance; request-specific 400s and transient errors fall back; 401/403 remain fail-fast. OpenAI-compatible gateways retain local estimates.

A review caught and corrected a diagnostic accuracy issue: the first draft copied the pre-compaction native count into the completion record's after snapshot. The final code records it only in the before snapshot; the Agent's separate post-compaction preflight is the measurement used for admission. The canonical `ChatMessage` contract remains text/tool-only, so no live image/audio/video attachment or exact media-cost claim is made.

Focused provider + Phase 14H tests: **26/26 PASS** after adding request-specific 400 retry behavior, Gemini unsupported/auth handling, and the stale diagnostic-snapshot regression. `npm run build`: PASS. Full repository suite: **726/726 PASS** with four workers (28.0s) and **726/726 PASS** serially (96.6s). `node scripts/verify-dist.mjs`: PASS. `npm pack --dry-run`: PASS (323 files; 2,161,270 unpacked bytes). `TERMAGENT_ALLOW_NON_ANDROID=1 npm run device:smoke`: PASS as a Linux x64 rehearsal only (`termux:false`). No physical Android/Termux validation was performed. Phase 14H remains **IN PROGRESS**; Phase 14I has not started.

---

# 2026-11-09 — Phase 14H continuation: request-footprint compaction diagnostics

Reviewed OpenClaude's `autoCompact.ts`, `apiMicrocompact.ts`, `microCompact.ts`, and `requestSizeBreakdown.ts`, plus OpenCode's request accounting and session compaction patterns. Kept TermAgent's existing `accountContext()`, `maybeCompact()`, compactor, `SessionStore`, tool-output archive, and `/context` command; no duplicate context or telemetry subsystem was introduced.

Automatic compaction now uses the same request-footprint estimator used while constructing provider requests, including its tool-schema and multimodal estimates, instead of a text-message/schema-only trigger. The text-history budget subtracts schemas, additional request tokens, and multimodal estimate because those costs are not shortened by the current text compactor. Trigger origin is recorded (`turn-entry`, `route-change`, `provider-request`, `post-tool-round`).

Compaction emits a durable start record and a completion record with method, reason, trigger, message/schema/multimodal/additional-token components, before/after request estimate, usable tokens, headroom, removed/pruned/retained counts, and timestamp. `/context` shows the latest completed automatic compaction. This improves diagnosis but remains heuristic rather than provider-native or exact serialized request accounting.

Added nested instruction restoration integration coverage through a fresh `Agent.run()`: saved paths restore, changed content is reloaded, and sibling instruction scopes do not leak. Added an automatic-compaction regression that retains a recent multimodal estimate while checking durable before/after headroom. Expanded repository-map stress coverage from 1,000 to **10,000 modules** / **10,002 indexed paths**.

Verification: Phase 14H continuity **16/16 PASS**; full repository suite **716/716 PASS** at four-worker concurrency (27.8s); full repository suite **716/716 PASS** at serial concurrency (82.7s); `npm run build` PASS; `node scripts/verify-dist.mjs` PASS; CLI version **1.18.0**. Earlier Phase 13I exit/order and serial-runner failures did not reproduce on these complete reruns.

Remaining 14H work: controlled clean-equivalent/provider-backed replay; native tokenizer and precise multimodal/provider framing accounting; aggregate usage analytics; broader transcript shortening and real-trace multi-cycle quality; 500K+/1M repository/context and constrained-memory benchmarks; subagent instruction/skill conflict and restart cases; physical Android/Termux validation. The image estimate is synthetic coverage of the existing accounting hook and does not establish live multimodal transport support. Phase 14H remains **IN PROGRESS**.

---

# TermAgent Progress

# Phase 14F.4 — Cross-client state convergence (2026-11-03)

- Added stable provider `callId` propagation through Agent, runtime activity callbacks, API/SSE events and terminal transcript entries. `TerminalUI.hydrate()` reconstructs assistant tool calls and joins tool-role results by `tool_call_id`; live lifecycle events update that same entry. Concurrent calls with the same visible tool name remain independent.
- Persisted `toolCallId` on permission-request event/state projections, so reconnect and terminal permission UI can associate the request with the exact provider tool call instead of guessing from tool name or latest active tool. Resolution remains on the existing durable Phase 14E.1 first-writer-wins path.
- Fixed passive attached terminal behavior: a non-TTY terminal no longer auto-denies a permission or cancels a question it cannot render. Interaction resolver state is only retired after a confirmed durable resolution/no-longer-pending state; transient errors remain retryable.
- Expanded daemon-client projection for tool lifecycle, Todo, task notifications, workflow progress, verification, workspace mutations/diff invalidation, provider status, context/checkpoints, compaction, queue changes and undo/redo reconciliation.
- Added attached-terminal `/diff`, `/tasks`, `/task-log`, `/task-output`, `/cancel`, `/interrupt`, `/checkpoint`, `/checkpoints`, `/restore` and `/branch` commands backed by existing daemon APIs. This remains a subset of standalone REPL command coverage.
- Studied OpenCode's keyed tool-part/lifecycle reconciliation, event subscription/connection patterns and server-owned-runtime/TUI-client architecture. Adapted stable call identity and reconciliation to TermAgent's existing `TermAgentClient`, JSONL durable sequence, SSE gap and snapshot model; no second runtime, event system, broker or WebSocket was added. Research: `docs/research/PHASE14F4-UPSTREAM-CLIENT-STATE-PROJECTION-ADAPTATION.md`; report: `docs/phases/PHASE14F4-CROSS-CLIENT-STATE-CONVERGENCE.md`.
- Verification: TypeScript production build PASS; focused Phase 14A–14F regression suite **66/66 PASS**; release artifact verification PASS; `dist/index.js --version` reports `1.18.0`; Web View JavaScript syntax PASS; `npm pack --dry-run` PASS (317 package files).
- Remaining: rich interactive TTY permission/question parity, two browsers plus terminal under concurrent load, attach/detach and daemon crash/restart with live clients, physical Android/Termux/Brave/Chrome tests, performance measurements and a green repository-wide test gate. Phase 14F remains OPEN.

# Phase 14F.3 — Terminal daemon client convergence (2026-11-03)

- Converted the interactive terminal entry path to discover and attach to a ready workspace server owner before constructing a local Agent runtime. The attached client validates `/api/info` plus `/health` against the registered owner ID/PID/mode/state and canonical workspace path. A race during owner acquisition rechecks and attaches to the server instead of creating a second runtime.
- Added a terminal daemon-client adapter using the existing `TermAgentClient`, command API, durable queue, JSONL sequence cursor, transient SSE frames and snapshot reconciliation. Server daemon queue workers own prompt execution; terminal prompts never call a local Agent while attached.
- Added terminal pairing with the existing one-time device code flow and persisted a workspace-bound terminal device credential under `~/.termagent/devices/` using atomic writes and POSIX 0700/0600 permissions. `/device revoke` revokes the device server-side and removes the local credential. Automatic attachment remains loopback-only; explicit remote attach is deferred.
- Routed queue edits/cancel/reorder, session operations, mode/agent metadata, interrupt/abort, compact, undo/redo, fork, permission and question responses through the daemon API. The existing TerminalUI and question/permission modals are reused. The initial daemon-client slash-command catalog is deliberately a subset of standalone REPL commands; provider/model/plugin/marketplace/theme/skills administration and some advanced terminal utilities are not yet exposed in attached mode.
- Added durable assistant-response reconciliation: if the transient stream prefix is missing or differs, replace it with the canonical persisted assistant message rather than leaving a partial response in the terminal. SSE gap frames trigger a fresh snapshot and pending interaction/queue/Todo reconciliation.
- The integration exposed a `SessionStore` nested-mutation race: process-wide mutation-depth tracking could treat unrelated concurrent worker tasks as nested and skip the file lease, leading to duplicate durable sequence numbers. Replaced it with async-call-chain-scoped `AsyncLocalStorage` reentrancy. Queue worker startup is scheduled after the `CommandLedger` transaction completes so the worker cannot race the command receipt append.
- Studied OpenCode's `service.ts`, `service-probe.ts`, Promise/Effect service lifecycle, CLI `server-connection.ts`, `service-config.ts`, and its project architecture guidance that the TUI is an HTTP/SSE client of a daemon-owned runtime. Adapted the discovery/probe/connection principles to TermAgent's existing owner lease and `TermAgentClient`. OpenClaude's supplied lockfile remained a no-op stub and was not copied. Research: `docs/research/PHASE14F3-UPSTREAM-TERMINAL-DAEMON-CLIENT-ADAPTATION.md`; report: `docs/phases/PHASE14F3-TERMINAL-DAEMON-CLIENT.md`.
- Verification: TypeScript build PASS; full Phase 14A–14F focused suite **63/63 PASS**; dedicated F3 + owner integration tests **7/7 PASS**; release artifact verification PASS; version reports `1.18.0`; Web View JS syntax PASS; `npm pack --dry-run` PASS (317 files).
- Repository-wide `npm test` remains not green: `/auto` CLI integration fails alone with actual `before\n` vs expected `after\n`; the aggregate run also showed a Phase 13G interruption assertion failure that passed when its file was rerun alone (15/15). The aggregate suite reached test 203 before the 600-second command timeout. No full-suite pass is claimed.
- Remaining: rich TTY permission/question behavior and full simultaneous-client UI parity need interactive tests; complete standalone slash-command parity, remote terminal attach, attach/detach and daemon crash/restart with live clients, two browsers + terminal, physical Android/Termux/Brave validation and a green repository-wide regression gate remain open. Phase 14F is not complete.

# Phase 14F.2 — Durable SSE tail, backpressure and transient-gap reconciliation (2026-11-01)

- Kept the daemon-owned JSONL session log and monotonic sequence as durable truth; the EventBus remains a local wakeup optimization. Added a bounded 1-second durable-tail poll so SSE also notices writes made by daemon-managed child workers that do not share the in-memory bus.
- Added an explicit overflow marker to each bounded 128-frame live subscriber buffer. The SSE stream emits a `gap` frame with `snapshotRequired` and the latest durable sequence when transient frames are dropped; the Web View reconciles from the canonical snapshot without treating the gap as a durable event.
- Added a serialized durable session-event SSE writer that waits for Node's `drain` event and stops on response close/error. Heartbeats and paired-device re-authorization now run inside the same stream loop, avoiding concurrent frame producers during replay/backpressure.
- Studied OpenCode's V2 event-stream architecture and adapted its core delivery principles to TermAgent's existing JSONL + cursor + wakeup model; no second event-feed abstraction, distributed broker, or WebSocket was added. Research: `docs/research/PHASE14F2-UPSTREAM-EVENT-STREAM-ADAPTATION.md`; report: `docs/phases/PHASE14F2-DURABLE-SSE-RECONCILIATION.md`.
- Verification: `npm run build` PASS; browser JavaScript syntax PASS; focused event stream + Web View tests **13/13 PASS**; combined Phase 14A–14F focused regression gate **58/58 PASS** (includes prior A–E.1, owner/server, and new 14F.2 coverage).
- Combined focused command: `node --test tests/phase14a-event-interaction.test.mjs tests/phase14b-event-stream.test.mjs tests/phase14c-http-sdk.test.mjs tests/phase14d-webview.test.mjs tests/phase14e-security.test.mjs tests/phase14e1-permission-resolver.test.mjs tests/phase14f-daemon-owner.test.mjs tests/phase14f-server-owner.test.mjs tests/server.test.mjs` — **58/58 PASS**.
- Release checks: `node scripts/verify-dist.mjs` PASS; `node dist/index.js --version` reports `1.18.0`; `npm pack --dry-run` PASS (313 packaged files).
- Remaining: interactive TerminalUI is still not a daemon client; canonical terminal command/event attachment, interrupt/question/permission convergence, two-browser + terminal tests, detach/reconnect/recovery through real clients, and physical Android/Termux/Brave validation remain open. Phase 14F is not complete.

# Phase 14F.1 — Exclusive daemon ownership and restart reconciliation (2026-11-01)

- Added a workspace-keyed exclusive runtime owner lease shared by `termagent --serve` and the standalone terminal entry point. Owner creation is exclusive, separate workspaces remain independent, and duplicate launches fail clearly instead of silently opening a second Agent runtime.
- Added private registration/lease files with POSIX `0700`/`0600` modes, random owner and lease identities, PID/process-start identity, owner mode, endpoint, lifecycle state and heartbeat metadata. The safe owner projection is included in authenticated `/health`; local `readDaemonOwner()` only returns a matching live process.
- Added guarded stale-owner reclaim with process identity checks, Linux/Android `/proc/<pid>/stat` start-time validation, and token-checked release so an old owner cannot delete a successor's lock.
- Made server startup acquire ownership before constructing the runtime and release it after HTTP server/runtime shutdown. Added an explicit `termagent.shutdown()` lifecycle hook.
- Made standalone TUI startup acquire the same owner lease before migrations/session/task recovery/runtime setup. Until terminal-client attachment lands, invoking the TUI while a server owns the workspace exits clearly rather than creating a duplicate runtime.
- Added owner-fenced restart reconciliation: stranded permission waits are cancelled with `daemon-restart`, unanswered questions are cancelled with a recovery client identity, and unmatched started turns get a durable `interrupted` record/event. No unfinished turn is marked successful.
- Adapted OpenCode's registration/probe/ensure/stop identity and compare-before-release patterns. Inspected the supplied OpenClaude source: its current `src/server/lockfile.ts` is explicitly an inert no-op stub and was not copied. Research: `docs/research/PHASE14F-UPSTREAM-DAEMON-OWNER-ADAPTATION.md`; report: `docs/phases/PHASE14F1-DAEMON-OWNERSHIP.md`.
- Verification: TypeScript production build PASS; focused Phase 14F tests PASS, 11/11, including concurrent owner acquisition, stale PID/PID reuse, modes, successor-safe release, interaction/turn recovery, health metadata, duplicate-server rejection and shutdown/reacquisition.
- Remaining: interactive TerminalUI is not yet a daemon client, so simultaneous terminal + browser operation is not yet supported; SSE backpressure/gap handling is now implemented and host-tested in Phase 14F.2; client attach/detach, full convergence tests, and physical Android/Termux/Brave validation remain open. Phase 14F is not complete.

# Phase 14E — Security, pairing, and remote access (2026-11-01)

- Kept Web View local-only by default. Non-loopback listeners now require explicit remote mode, TLS, and an HTTPS public origin; reverse-proxy mode can terminate TLS while TermAgent stays on loopback.
- Added one-time five-minute pairing codes, 256-bit per-device bearer credentials, 30-day expiry by default, hash-only auth-state storage, 0700/0600 filesystem modes, workspace binding, and device self-revocation.
- Bound command client identity to authenticated device IDs and enforced workspace read/write, interaction-resolution, task-control, and self-revocation scopes.
- Added strict Host/Origin checks, Fetch Metadata rejection, JSON-only mutations, no CORS or query-string tokens/cookies, per-source request/mutation/pairing limits, and bounded pairing/revocation audit records.
- Minimized API data projections: provider credentials and environment are omitted, routing/config output is allowlisted, and internal server errors are not returned over HTTP/SSE.
- Adapted OpenCode's centralized authorization + one-time pairing flow, OpenClaude's explicit bearer-header pattern, and TermAgent's existing workspace-aware API/command/event primitives. Research: `docs/research/PHASE14E-UPSTREAM-SECURITY-PAIRING.md`; full report: `docs/phases/PHASE14E-SECURITY-PAIRING-REMOTE-ACCESS.md`.
- Added six focused integration tests including a generated-cert direct HTTPS smoke test and a TLS-terminating reverse-proxy test.
- Verification: `npm run build` PASS; `node --check web/app/app.js` PASS; `node scripts/verify-dist.mjs` PASS; `npm pack --dry-run` PASS; focused Phase 14A–14E.1 plus HTTP-server regressions PASS, 43/43.
- Aggregate `npm test` is not green: the `/auto` CLI end-to-end assertion fails with the same `Expected: after / Actual: before` result documented against the pristine Phase 14D checkpoint. The full runner exceeded 480 seconds after more than 269 tests had started; no full-suite pass is claimed.
- Limits at the Phase 14E checkpoint: no physical Android/Brave or production-network validation and no revoke-other-device UI. Phase 14F.1 now serializes server/terminal runtime startup per workspace and performs owner-fenced interaction recovery; full terminal-client attachment remains open.

# Phase 14E.1 — Server-owned permission resolver integration (2026-11-01)

- Connected the server-owned `PermissionGate` to the existing durable `SessionStore.waitForInteractionResolution()` path. Browser Allow/Once/Always and Deny now settle the exact permission wait blocking the original `ToolRegistry.execute()` call; server-owned requests no longer fall back to `readline`/`process.stdin`.
- Kept the existing durable event log and first-writer-wins store authoritative. HTTP remains a command adapter and the runtime-local event bus is only a wakeup mechanism; no second HTTP-owned promise or duplicate in-memory resolver map was added.
- Hardened interaction waiting across subscribe/read, timeout, `AbortSignal`, and simultaneous durable replies; persisted permission cancellation reasons and ensured an aborted turn cannot start the protected tool after a concurrent approval.
- Added independent fallback permission identities for concurrent calls that have no provider tool-call ID.
- Made graceful runtime close abort and await in-flight runs, including the period before `Agent.run()` starts.
- Upstream behavior study: OpenCode deferred permission requests, Cline pending approval resolvers, and the request-ID callback lifecycle in the supplied OpenClaude gRPC server. The implementation adapts the pattern to TermAgent's durable store rather than copying the upstream in-memory maps.
- Verification: `npm run build` PASS; focused `tests/phase14e1-permission-resolver.test.mjs` PASS 9/9. The aggregate `npm test` is not green: the CLI `/auto` end-to-end assertion fails identically on the pristine checkpoint, and the full runner exceeded 240 seconds. No full-suite pass is claimed.
- Remaining boundaries at this checkpoint: hard-crash orphan reconciliation was still deferred here and is now implemented after the 14F.1 owner lease; secure pairing/remote access were delivered in 14E, while physical Android/Brave validation remains open. See `docs/phases/PHASE14E1-PERMISSION-RESOLVER.md`.

## Loop safety fix

- Fixed normal Build-mode turns with no configured tool-round limit repeatedly continuing after successful work.
- Added full-input repeated-call detection plus a bounded write-only-round guard; a safety stop disables tools and requests a final text-only summary.
- Interactive configuration now defaults to 50 tool rounds while preserving explicit `0` as an unlimited escape hatch.
- Reproduced the screenshot failure with a live OpenAI-compatible SSE provider and confirmed three distinct rewrites stop on the fourth text-only turn.
- Verification: build and 181/181 tests passing.

## Phase 5 parity pass

- Fixed a real user-facing context-budget failure where generated repository/skills context could exceed the available message budget before the provider request. Dynamic context is now bounded to the computed request budget.
- Added a native interactive `/provider` manager with Set provider, Edit provider, Add provider, Remove provider, and Done actions backed by persistent profiles.
- Provider profile editing now supports real cursor movement, Delete, and Ctrl+U line clearing instead of append-only text entry.
- Exact slash commands now execute on the first Enter when the typed command is already an exact completion.
- Completed the implementation review across session/workflow, model/agent selection, input, tools, context, extensibility, API, and worker-safety behavior.
- Added interactive model, custom-agent, session, and task selection surfaces while keeping the existing `PromptEditor` and terminal renderer as the shared UI primitives.
- Added model variants, reasoning effort metadata, per-agent/per-command model selection, and opt-in per-turn smart routing.
- Added interactive question handling in the TUI plus an API/SSE question lifecycle.
- Added configurable keybindings, rule-based permission overrides, safe parallel read scheduling, bounded tool-output summarization, and context inspection.
- Fixed the fast background-worker exit race discovered by the full-suite parity regression.
- Verification after the worker fix and parity additions: full repository test gate, clean build, package dry-run, source hygiene scan, and clean extracted-artifact verification.
- Physical ARMv7/Termux runtime validation remains pending because this environment has no ARMv7 Android device.

## Phase 5 hardening

- Fixed snapshot creation with ignored build/state directories by resolving ignore rules over an explicit file candidate set and staging only allowed paths through NUL-safe pathspec input.
- Added a permanent regression covering ignored `dist/` and `.termagent/` directories during snapshot creation and restore.
- Command completion now ranks exact command triggers ahead of longer prefix matches while preserving fuzzy matching.
- Added regression coverage for `/checkpoint` versus `/checkpoints` selection.
- Verification: build, full test suite, package dry-run, and compiled CLI smoke with ignored directories.

## 1.1.5 UI architecture hardening

- Added a renderer-independent `SelectModel` based on TermAgent's focused `Select` interaction pattern.
- Kept permission selection isolated from the prompt editor so approval keystrokes cannot leak into the composer.
- Added Home/End and Space selection semantics alongside Up/Down, j/k, Enter and numeric shortcuts.
- Added a dedicated 1.1.5 UI design note.
- Added regression coverage for selection focus and submit/cancel behavior.

## 1.1.4 UI hardening

- Ported the implementation style declarative cursor approach: logical cursor state is rendered into the prompt frame instead of relying on the terminal's implicit caret.
- Consolidated prompt rendering around the shared visual-row layout used by the editor for wrapped multiline input.
- Fixed composer state so a submitted prompt is cleared before the agent turn and cannot remain as a second copy below the conversation.
- Made permission requests a true UI-owned modal/select state with exclusive stdin ownership while pending.
- Added explicit `awaiting approval` tool state so the UI never labels a tool as running before approval is granted.
- Used standard ANSI inverse-video cursor rendering for broader Termux compatibility.
- Added a permission stdin regression test covering once/always/deny selection.
- Added PTY screenshot verification at 80x24 and 60x20 for multiline cursor editing and shell approval.

## 1.1.2 UI rewrite

- Reworked interactive UI around an TermAgent-inspired separation between logical input state, visual row layout, and terminal cursor coordinates.
- Added row-diff rendering with absolute terminal coordinates to avoid line-drift and stale-prompt artifacts.
- Fixed submitted prompts being left in the input surface by repainting the editor on reset.
- Added a permission modal that owns stdin while a tool approval is pending.
- Connected `PermissionGate` to the interactive UI instead of `readline` for TTY sessions.
- Added Allow once / Always allow / Reject navigation and single-key shortcuts.
- Kept the fallback `readline` permission path for non-TTY use.

## 1.1.2

- Paused the planned 1.2 API expansion to repair the interactive TUI first.
- Replaced the interactive prompt's incremental line erasure with a persistent alternate-screen renderer.
- Added TermAgent-style session header, conversation viewport, bottom prompt surface and footer controls.
- Added TermAgent-style agent cycling (`Tab`/`Shift+Tab`) plus command/variant shortcut wiring (`Ctrl+P`/`Ctrl+T`).
- Fixed multiline backspace/delete repaint corruption by separating logical input state from terminal rendering.
- Changed Up/Down behavior to move vertically inside multiline input before falling back to history.
- Added bare Escape handling and model-turn interrupt propagation through AbortSignal.
- Prevented aborted provider calls from entering retry backoff.
- Removed the default tool-step ceiling for built-in modes; `TERMAGENT_MAX_TOOL_ROUNDS` remains available as an explicit cap.
- Changed the step boundary to a final text-only response instead of a hard tool-loop exception.
- Kept the non-TTY line-oriented execution path unchanged.

Verification target: TypeScript build, full test suite, interactive PTY smoke test, multiline editing/delete behavior, interrupt smoke test, shortcut smoke test, and uncapped/capped agent-loop regression coverage.

## 1.1.0

- Added reusable runtime composition in the corresponding module.
- Added Node built-in HTTP/SSE server in the corresponding module.
- Added server lifecycle entrypoint in the corresponding module.
- Added CLI `--serve`, `--host`, `--port`, and `--token` options.
- Added session/task/agent/skill HTTP endpoints.
- Added streamed model/tool events over SSE.
- Kept existing Agent/ToolRegistry/SessionStore/TaskManager as the execution core.
- Added server design/setup documentation.

Verification target: build, unit suite, HTTP integration, SSE integration, auth, session APIs, task APIs, and extracted-archive smoke test.

- Added zero-credential `examples/mock-provider.mjs` for real-device smoke testing.
- Added `docs/DEVICE_TEST.md` with ARMv7 Termux validation steps.

## 1.1.6 UI fixes
- Automatic slash-command picker with 8 visible filtered options and keyboard selection.
- Conversation viewport scroll with PageUp/PageDown, Ctrl+Up/Down, SGR mouse wheel, and a right-hand rail.
- Empty provider responses now retry and surface an explicit error instead of silently returning to the prompt.
## 1.1.6 verification

- `npm run build`: PASS.
- `npm test`: PASS, 41/41 tests.
- Added real prompt-level tests for automatic slash picker activation, filtering, arrow selection, and scroll key direction.
- Added conversation viewport scroll regression coverage.
- PTY verification from the compiled binary covered command picker, submission/composer reset, permission selector, and conversation scrolling.
- No runtime UI package or native terminal dependency added.

- Fixed a UI data-flow bug where streamed assistant text was received by the agent callbacks but no assistant entry was created, so the reply was invisible in the conversation.
- Final automated suite: 42/42 tests passing.
- Final PTY screenshots inspected at 80x24 and 60x20 for slash picker, submission, permission approval, and conversation scrolling.

## 1.5.0 UI interaction hardening

- Fixed command-picker navigation so the eight visible rows are only a viewport. Selection moves through the full result list and preserves the global selected index.
- Added the implementation style command palette path for `Ctrl+P`, reusing the same selection model rather than printing an unselectable command dump.
- Fixed model-turn mouse handling so touch/click sequences are ignored while mouse-wheel events still scroll the conversation. Split SGR mouse sequences are covered by regression tests.
- Added live activity phases for thinking, explicit reasoning, writing, tools, permission requests, retries, and compaction.
- Added a provider-reasoning panel that is collapsed by default and toggled with `Ctrl+E` or `/thinking`.
- Ensured streamed assistant text always materializes a visible assistant entry, fixing turns that previously received provider output but displayed no answer.
- Added explicit retry behavior for empty provider responses.
- Added independent conversation scrolling with a fixed prompt/composer.
- Added PTY screenshot verification for the command picker, filter/selection, multiline editing, mouse-safe running turns, reasoning expansion, permission approval, response rendering, and chat scrolling.
- Added a feature matrix comparing TermAgent capabilities with current TermAgents behavior and identified the remaining Q1-Q4 gaps.

### 1.5.0 verification

- `npm run build`: PASS.
- `npm test`: PASS, 49/49 tests.
- PTY screenshots manually inspected at 80x24 and 60x20.
- Slash-picker selection was exercised beyond the eighth visible row.
- `Ctrl+P` command palette was exercised with filtering and keyboard selection.
- Mouse-click interruption was exercised using SGR press/release sequences during an active model turn.
- Permission flow was exercised end-to-end with the model turn continuing after approval.
### Post-verification fix: standalone Escape handling

A final PTY pass found an input-state edge case after closing `Ctrl+P`: the terminal sends a bare ESC as an incomplete escape sequence until we can distinguish it from a split mouse/control sequence. Without a timeout, the editor could retain `escapeBuffer='\x1b'` and silently consume subsequent typed characters. The editor now promotes a lone ESC to the normal completion-close path after a short 70ms grace period, while real multi-byte terminal sequences continue through the sequence parser.

Post-fix verification:
- Rebuilt `dist` from source.
- Full `npm test`: 49/49 PASS.
- Real PTY CLI flow: `Ctrl+P` -> navigate beyond 8 rows -> filter -> Escape -> type new prompt -> submit -> active-turn mouse click -> `Ctrl+E` -> permission -> approval -> final streamed response: PASS.
- PTY raw output confirmed the post-Escape prompt text reached the model turn and the click did not generate an interrupt.
## Phase 1: Transactional turns (implemented after 1.5.0)

- Added a private Git-backed snapshot store that never touches the project's real Git index.
- Agent turns now record before/after filesystem snapshots and tag persisted messages with the turn ID.
- Added `/undo` and `/redo` to the CLI command layer and command palette.
- Added HTTP `POST /api/v1/sessions/:id/undo` and `/redo` endpoints.
- Undo/redo refuse to overwrite manual filesystem changes when the working tree no longer matches the expected turn boundary.
- Starting a new turn after undo creates a new history branch and clears the redo stack.
- Added regression coverage for restore, redo, working-tree drift, and branching.
- Verification: TypeScript build passes; all 52 tests pass.

The snapshot design is intentionally implemented using TermAgent TermAgent's snapshot/revert model rather than modifying the user's Git repository directly. TermAgent documents snapshots as the mechanism behind session undo/revert and also notes their potential indexing/disk costs, so TermAgent keeps the snapshot repository private and excludes high-noise directories such as `node_modules`, `dist`, and `.git`.
### Phase 1 hostile verification standard

Phase 1 was re-run under an adversarial test cycle instead of relying on the original happy-path regressions. The hardened suite now covers:

- concurrent snapshot creation across multiple `SnapshotStore` instances;
- concurrent turns across multiple `SessionStore` instances;
- concurrent undo requests and serialized history mutation;
- provider failure after a successful filesystem mutation;
- repeated multi-turn undo/redo, including state reconstruction after `SessionStore` recreation;
- manual working-tree drift, including files that become newly Git-ignored during a turn;
- preservation of pre-existing Git-ignored user files;
- refusal to overwrite an ignored path that blocks a snapshot-required path;
- binary files, symlinks, executable permissions, file/directory type changes, and user Git index isolation;
- working-directory/session mismatch protection;
- invalid snapshot identifier rejection;
- truncated final JSONL recovery and fatal middle-of-log corruption;
- a model-based history fuzz test of 250 randomized operations, repeated across four independent seeds;
- full project build and full regression suite after the hardening pass.

The snapshot implementation now serializes operations per snapshot store, session turns are explicitly busy while running, ignored files are preserved during restore, protected overlay snapshots prevent ignore-rule changes from bypassing drift detection, snapshot trees are recorded against Git garbage collection, and session logs tolerate a torn final line while still rejecting internal corruption. Session turn leases also serialize separate TermAgent processes and recover after an owner process dies.

During the hostile rerun we found and fixed: first-use snapshot repository initialization races; cross-process session races; catastrophic deletion of Git-ignored user files during restore; ignore-rule changes that could bypass manual-edit detection; unreferenced snapshot trees that Git GC could delete; and test/cleanup paths that were doing expensive Git maintenance on every turn.

Final hostile verification after the last fixes: 26 Phase 1 hardening tests plus 3 original Phase 1 tests pass; the actual CLI undo/redo flow and HTTP undo/redo endpoints pass; four model-based fuzz runs of 250 operations each pass; separate-process snapshot initialization, turn contention, and dead-owner recovery pass; and the full repository gate is rerun from a clean build before packaging; the final repository gate is 79/79 tests with a clean TypeScript build, followed by archive extraction and smoke verification.

This test discipline is now the Phase standard for subsequent work: resulting behavior is inspected first, adversarial regressions are added before declaring a phase complete, concurrency and recovery are tested explicitly, stateful features get model-based stress coverage, and the entire repository is rebuilt and re-tested after the final fix.
## Phase 2: Context intelligence

Implemented after the hardened Phase 1 baseline. The change stayed within TermAgent's dependency-light Node/ANSI architecture and did not add native runtime dependencies.

### Repository map and retrieval

- Added cached per-file analysis under `~/.termagent/repomap-cache` with atomic cache writes and invalidation.
- Added NUL-safe Git/ripgrep enumeration with a Node filesystem fallback.
- Added TypeScript/JavaScript/Python symbol extraction for functions, classes, interfaces/types/enums/variables/methods plus imports and references.
- Added CommonJS, combined/default/named/namespace/side-effect JavaScript imports and Python relative/package imports.
- Added import-alias usage references, IDF-weighted dependency edges, and PageRank-style structural ranking.
- Added fused lexical/content/symbol/graph retrieval with file, UTF-8 byte, and token bounds plus focused-file/focused-symbol selection.
- Added the `repo_map` read-only tool and `/repomap` CLI surface with token/focus/stats/invalidation controls.

### Context budget and compaction

- Added conservative Unicode-aware token estimation and request-budget calculation.
- Agent now estimates the complete request, including the newly persisted user prompt and tool schemas, before provider execution.
- Added deterministic structured compaction with objective/details/work-state/next-move/relevant-file sections.
- Recent user/assistant/tool units are kept atomically, tool errors are preserved, and previous compaction summaries roll forward into later summaries.
- System instructions are preserved exactly when they fit; irreducible system/schema overflow fails before provider execution rather than truncating instructions.
- Server and background-agent runtimes now pass the same compaction configuration knobs as the CLI.

### Phase 2 verification

The phase was stress-tested beyond the original happy paths. Targeted context tests cover cache reuse/invalidation, content-only retrieval, symbol-centered retrieval, graph neighborhoods, aliases, side-effect/CommonJS/Python imports, same-name graph explosion, Unicode byte bounds, pathological analyzer caps, corrupted caches, concurrent cache builds, repeated compaction, tool-call/result atomicity, prompt-added overflow, system/schema overflow, and rolling-summary preservation. CLI `/repomap` and the `repo_map` tool are exercised end-to-end.

Final repository gate after a clean build: **118/118 tests passed**, with zero failures, skips, cancellations, or TODO tests. The complete suite includes the Phase 1 hostile verification set plus the Phase 2 context and integration regressions. The release archive was then smoke-checked after extraction.

### Bugs found and fixed during the Phase 2 hostile pass

- content-search parsing that incorrectly handled ripgrep NUL records; fixed by using newline-safe content matching while retaining NUL-safe repository enumeration;
- compaction summaries that could consume the recent tail; fixed by reserving recent context before sizing the summary;
- repeated compaction that dropped earlier summaries; fixed by folding the previous summary into the next summary source;
- imported-name ambiguity that caused noisy same-name graph cross-talk; fixed by resolving imports to their actual target definitions;
- import aliases omitted from weighted usage references; fixed by recording alias usages;
- CommonJS and Python package/relative imports missing from graph edges; fixed with explicit resolvers;
- size/mtime-only cache invalidation that missed same-size edits with restored mtimes; fixed with ctime in the cache key/validation;
- context checks that ignored the newly submitted user prompt; fixed by persisting it before preflight compaction;
- tool/schema overflow paths that could reach the provider; fixed with a hard preflight failure;
- compaction that could split tool-call/result pairs; fixed with atomic tool units;
- UTF-16 string-length budgeting that violated UTF-8 byte limits; fixed with byte-accurate accounting and safe truncation;
- pathological files able to generate unbounded symbol/reference arrays; fixed with per-file analysis caps;
- repository-map output capable of exceeding its requested token budget; fixed with estimator-based rendering bounds.

The Phase verification standard remains mandatory for later phases: inspect the relevant implementation first, adversarial regressions, concurrency/recovery where relevant, stateful fuzzing, resource/platform checks, full rebuild, full suite, and extracted-artifact smoke verification.
## Phase 3: Execution intelligence

- Added a persisted autonomous workflow controller with planning, building, verification, iteration, complete, and blocked states. Completion requires a real successful verification result.
- Added repeated-tool/no-progress guards and bounded autonomous step and verification-failure limits.
- Added phase-aware tool filtering and a second execution-time authorization check.
- Added cross-process-safe TaskManager state updates and TaskEventLog sequence allocation with stale-lock recovery.
- Added per-session TodoWrite state with cross-process read-modify-write serialization.
- Added bounded `parallel_agents` scheduling with explicit in-project, non-overlapping workspace scopes, a four-agent session cap, and cross-process admission locking.
- Scoped workers cannot recursively launch agent workers and cannot use arbitrary shell or Git tools; file-writing tools enforce scope boundaries.
- Added structured verification results and automatic verification-command detection for Node, Make, Python, Rust, and Go with bounded timeouts.
- Added role-aware provider routing for planning, building, verification, and subagent work while retaining no-fallback-after-output and permanent-error behavior.

### Phase 3 hardening findings

- Fixed terminal-state mutation, verification-failure transition ordering, cross-process TodoWrite lost updates, scheduler TOCTOU admission races, provider adapter/model deduplication, out-of-project parallel scopes, task event sequence races, and stale state-lock recovery.
- The adversarial suite covers state corruption, randomized workflow transitions, cross-process persistence, stale owners, scope violations, recursive worker suppression, provider fallback boundaries, actual local OpenAI-compatible streaming, verification timeouts, and full autonomous lifecycle enforcement.

### Phase 3 verification target

The phase must pass the full `docs/testing/PHASE_TEST_STANDARD.md` gate: clean build, targeted execution tests, full repository suite, real CLI/API surfaces where affected, cross-process stress, and an extracted archive smoke check.

### Phase 3 final hardening pass

The execution layer was re-run under the standing Phase test standard after the initial implementation, including focused lifecycle tests, process-boundary stress, failure injection, provider-routing integration, and real CLI execution.

Additional bugs found and fixed after the first green Phase 3 run:

- Background shell tasks did not persist their worker PID immediately, leaving task status vulnerable to stale `queued` state and making recovery unreliable.
- Worker spawn failures could leave durable tasks permanently queued. Worker launch now waits for the process `spawn` event, persists the PID before returning success, and marks failed launches explicitly.
- Orphaned queued tasks without a PID are now converted to explicit failures during startup recovery instead of remaining indistinguishable from live work.
- Partial `parallel_agents` launches now roll back every task created by the failed launch so a mid-batch spawn failure cannot leave a mixture of queued/running zombies.
- Provider routers cannot be persisted as a fake worker provider. Background and parallel agent tools resolve the concrete `subagent` provider before writing durable task state, so workers can reconstruct the provider in a separate process.
- CLI and server startup now construct the provider router before registering background/parallel agent tools, preventing those tools from accidentally capturing the pre-routing provider instance.

Final Phase 3 verification:

- Clean TypeScript build: PASS.
- Focused Phase 3 execution + CLI end-to-end tests: 34/34 PASS.
- Full repository suite after the final fixes: 149/149 PASS, zero failures/skips/cancellations.
- Stateful workflow fuzzing: four independent seeds, 500 transitions per seed, all invariants preserved.
- Cross-process TodoWrite, task-event, scheduler admission, task-update, stale-lock recovery, and worker-state tests: PASS.
- Real local OpenAI-compatible SSE streaming through provider routing: PASS.
- Real CLI `/auto` lifecycle with file mutation and detected project verification: PASS.
- Provider-routing persistence tests for background and parallel workers: PASS.
- The final source tree is archived and will be rebuilt/tested again after extraction before release.

## Phase 4: Interaction, API, and SDK

- Added bounded prompt history search and reverse-history navigation.
- Added prompt-local undo/redo with bounded edit history and draft replacement resets.
- Added Vim insert/normal editing for the terminal prompt, including Unicode-safe deletion.
- Added external-editor prompt composition using `$VISUAL`/`$EDITOR`, safe argument splitting, mode-600 temp files, and conversation export.
- Added durable cross-process prompt stash and queue state with atomic writes and stale-lock recovery.
- Added richer tool-step presentation and bounded per-file Git diff rendering with statistics and UTF-8 byte limits.
- Added structured task list/detail formatting and terminal task inspection support.
- Added session, task, model, agent, skill, and tool discovery endpoints.
- Added session status, diff, durable event pagination, and long-lived SSE event streaming.
- Added streaming prompt events for reasoning, text, tool start/end, completion, and errors.
- Added a dependency-free typed JavaScript client under `termagent/client` with cancellation-aware streaming readers.
- Added package versioning, declaration output, public package metadata, contribution/security/conduct documents, and Phase 4 API/interaction documentation.
- Removed external project names from repository source/docs and added a release regression that scans the complete tree.

### Phase 4 hardening findings

- Fixed provider configuration defaults being captured at module import, which caused multiple runtimes in one process to reuse stale endpoints.
- Fixed queued task cancellation being overwritten by late worker startup/final status updates; cancellation is now terminal.
- Fixed worker PID persistence and spawn failure handling, including orphaned queued-task recovery and partial parallel-launch rollback.
- Fixed background/parallel worker provider persistence so durable tasks reconstruct concrete providers rather than transient router objects.
- Fixed package client export regression coverage for conditional `types` + `import` exports.
- Fixed SDK stream cleanup so early iterator termination cancels the underlying response reader.
- Fixed safe UTF-8 diff truncation when ANSI color output is enabled.
- Fixed draft queue persistence with atomic writes and cross-process leases.
- Fixed external editor command parsing so quoted editor commands do not require a shell.

### Phase 4 verification

- Clean TypeScript build: PASS.
- Full repository test suite: **161/161 PASS**, zero failures/skips/cancellations.
- Interactive CLI regressions for history, Vim, stash/queue, diff, details, palette, scrolling, reasoning, permissions, and undo/redo: PASS.
- HTTP API and client SDK tests including paged events, model/tool/agent discovery, prompt SSE, cancellation, and stream cleanup: PASS.
- Cross-process prompt queue, task cancellation, worker lifecycle, and scheduler tests: PASS.
- Real local OpenAI-compatible HTTP/SSE provider exercise through the runtime/router: PASS.
- Repository independence scan including generated `dist`: PASS; no prohibited external project names remain.
- `npm pack --dry-run`: PASS; package contains runtime, declarations, documentation, and no development test tree.
- Final extracted-archive build/test smoke check is required before release.

## 1.8.0 Phase 1 — plugin contract and compatibility layer (historical)

- Added the corresponding module for plugin manifest/package metadata types.
- Added the corresponding module for compatible `.claude-plugin/plugin.json` parsing plus native `.termagent-plugin/plugin.json` support.
- Added the corresponding module for metadata-only package discovery from project, user, and configured plugin roots.
- Legacy `.js`/`.mjs` plugin execution remains unchanged; manifest discovery never imports executable package files.
- Added plugin-root-relative path validation, duplicate component-path detection, metadata/identity checks, dependency identifier validation, and dual-manifest ambiguity rejection.
- Added `docs/phases/PHASE8-PLUGIN-MARKETPLACE.md` and copied the complete research implementation plan to `PLUGIN-MARKETPLACE-IMPLEMENTATION-PLAN.md` so a future chat can resume from the same roadmap.

### Phase 1 brutal verification

- `npm run build`: PASS.
- Focused plugin manifest suite: PASS, 10/10 tests.
- Full repository suite: PASS, 200/200 tests.
- `npm pack --dry-run`: PASS, package contains the new compiled plugin manifest modules and phase documentation.
- CLI smoke: `node dist/index.js --version` => `1.8.0`; help output PASS.
- Source-hygiene scan over executable source/tests/config: PASS.
- Real package extraction smoke: PASS; extracted `dist/plugins/loader.js` successfully discovered and parsed a plugin manifest without executing a sibling `index.mjs`.
- Adversarial checks covered traversal, absolute/Windows paths, duplicate component paths, malformed identity/version/author metadata, dual manifest ambiguity, malformed package isolation, and non-execution during discovery.

## Historical resume point after Phase 1

The 1.8.0 Phase 1 checkpoint above is retained as historical context. The active baseline is now documented under the 1.9.0 Phase 2 section below.

## 1.9.0 Phase 2 — marketplace sources, cache, and installation

Phase 2 was implemented after a fresh implementation review of marketplace state, caching, and installation helpers and current the plugin system resolution/metadata patterns. The implementation is intentionally smaller and dependency-free for ARMv7/Termux.

### Implemented

- Added the corresponding module with marketplace/plugin source unions, manifest, persisted registration, installed-plugin, lifecycle-state, and progress types.
- Added the corresponding module with compatible marketplace validation, GitHub/git/URL/directory/file retrieval, shallow/recorded/sparse Git checkout, private persistent state, atomic JSON writes, refresh, removal, and reconciliation.
- Added the corresponding module with explicit third-party confirmation, local/remote Git plugin materialization, safe source-root containment, symlink rejection, manifest validation, content SHA-256, revision tracking, idempotent installation paths, update detection, remove, broken, and orphaned states.
- Kept npm/pip plugin sources catalog-visible for manifest compatibility but deferred their executable installation to the later dependency/update phase.
- Kept remote JavaScript execution out of the marketplace install path. The existing legacy `.js`/`.mjs` loader remains the only executable plugin compatibility path in this phase.
- Aligned storage with the rollout plan: marketplace registrations/cache under `~/.termagent/marketplaces/`, installed state/cache under `~/.termagent/plugins/`.
- Added `tests/plugin-marketplace-phase2.test.mjs` with 12 adversarial tests.

### Focused verification

- `npm run build` — PASS.
- `node --test --test-concurrency=1 tests/plugin-marketplace-phase2.test.mjs` — 12/12 PASS.
- `npm test` — 212/212 PASS.

### Phase 2 brutal verification

- `npm run build`: PASS.
- Focused marketplace/install suite: PASS, 12/12 tests.
- Full repository suite: PASS, 212/212 tests, zero failures/skips/cancellations.
- `node dist/index.js --version`: `1.9.0`.
- CLI help smoke: PASS.
- Source-hygiene scan over executable source/tests/config: PASS; no prohibited external-project references.
- `npm pack --dry-run`: PASS; package includes the compiled marketplace/install modules and phase documentation.
- Actual npm package extraction smoke: PASS; extracted CLI and marketplace API were loaded successfully.

### Resume point

TermAgent baseline is now `1.10.0`, Phase 1, Phase 2, and Phase 3 are complete. The next phase is Phase 4: explicit skill loading and agent discovery.
## 1.10.0 Phase 3 — skill catalog and descriptor index

Implemented the corresponding module and converted runtime/REPL/worker skill context to descriptor-only listings. The catalog discovers project/global skills, local plugin package skills, and installed marketplace plugin skills. Plugin IDs are namespaced as `<plugin>@<marketplace>:<skill>`. Realpath-based traversal prevents symlink cycles and ignores skills that resolve outside their configured root. Each index entry fingerprints resolved path + size + mtime + SHA-256 digest, with parsed frontmatter metadata and warnings retained only in `SkillDetails`.

The previous the corresponding module remains as a descriptor-only compatibility wrapper. Full `SKILL.md` bodies are no longer used for automatic prompt selection. The runtime no longer registers the old per-skill body-loading tool. Phase 4 remains responsible for `search_skills`, `use_skill`, `/skill`, and explicit/mid-turn skill loading.

### Phase 3 focused verification

- `npm run build`: PASS.
- Skill catalog suite: PASS, 13/13.
- Legacy skills regression updated for descriptor-only behavior: PASS, 1/1.

### Phase 3 release checkpoint

The implementation and focused tests are complete. Final release gating below records the complete verification before the Phase 4 handoff.
## 1.11.0 Phase 4 — explicit skill loading and agent discovery

Implemented the Phase 4 runtime on top of the 1.10.0 `SkillCatalog`. Added the corresponding module for deterministic thresholded descriptor search and the corresponding module for exact body loading with root containment and SHA-256 verification. Replaced the legacy skill tool surface with two shared tools: `search_skills` and `use_skill`.

The agent now performs turn-zero user-input discovery and mid-turn write-pivot/subagent-spawn rediscovery, updating the system prompt with descriptor metadata only. Explicit `/skill <id> [args]` invocation uses the same live loader and suppresses automatic rediscovery so the loaded `SKILL.md` cannot become a recursive search query. Plugin skill names use the Phase 3 namespace format. Search/load/skip decisions are persisted as `skill.search`, `skill.load`, and `skill.skip` session events. Full `use_skill` output bypasses generic tool-result summarization so loaded instructions remain intact.

A final hardening adjustment records `skill.skip` when a direct `/skill` invocation fails before loading, preserving a complete decision trail.

### Phase 4 focused verification

- Phase 4 skill discovery suite: PASS, 12/12.
- Full repository suite after the final Phase 4 code changes: PASS, 237/237.
- Clean TypeScript build: PASS.

### Phase 4 final release checkpoint

- Clean TypeScript build: PASS.
- Phase 4 focused skill-discovery tests: 12/12 PASS.
- Full repository suite after the final Phase 4 code and version changes: 237/237 PASS, zero failures/skips/cancellations.
- Release/source-hygiene hardening suite: 6/6 PASS.
- CLI version smoke: PASS, reports 1.11.0.
- npm pack dry-run: PASS, 197 package files.
- Actual npm package extraction: PASS.
- Extracted artifact API smoke: PASS for `SkillCatalog` search/invocation modules and the two shared skill tools.
- Final project archive integrity: PASS.

Phase 4 is complete. The next phase remains Phase 5 plugin component integration and is not started by this checkpoint.

## 1.12.0 Phase 5 — plugin component integration

Implemented the installed-plugin component activation layer on top of the 1.9 marketplace installation state. the corresponding module loads only durable `installed` records, verifies the package manifest name matches the installed-state identity, resolves component paths inside the installed-plugin root, and processes records in deterministic plugin-ID order. Commands and agents are merged with TermAgent's existing custom definition path and are namespaced to the plugin so identical filenames across marketplaces do not collide.

Plugin MCP servers are converted into TermAgent's existing stdio MCP configuration and retain plugin ID/name/marketplace/server provenance through `MCPClient` and into each generated tool. Declarative command hooks are loaded from `hooks/hooks.json` and manifest hook declarations, receive JSON context on stdin plus plugin-root/event environment variables, and run through the existing `PermissionGate`. A failing `PreToolUse` hook blocks the underlying tool; post-tool and lifecycle failures are isolated to hook status handling. Arbitrary JavaScript from marketplace packages is not imported, preserving the separate trust boundary for executable legacy plugins.

Additional hardening added before the final gate: manifest/state identity mismatch now blocks activation, and installed plugin iteration is deterministic regardless of JSON insertion order. Focused tests cover namespacing, executable-entrypoint non-import, MCP provenance, permission propagation, pre-tool blocking, command allowlists, agent disallow lists, sibling failure isolation, and manifest identity mismatch.

### Phase 5 focused verification

- Build: PASS.
- Phase 5 component suite: **12/12 PASS**.
- Full repository suite: **248/248 PASS**, zero failures/skips/cancellations.
- Release/source-hygiene hardening suite: **6/6 PASS**.

### Phase 5 final gate

The implementation remains declarative for marketplace plugins. Plugin dependency resolution/install ordering remains Phase 8; trust/integrity policy hardening remains Phase 7; manager UI and enable/disable flows remain Phase 6.
## 1.13.0 Phase 6 — plugin/marketplace TUI

Phase 6 is complete. The terminal UI is implemented as the corresponding module on top of the existing ANSI/VT `TerminalUI`. It provides `/plugins`, `/marketplace`, and `/skills` flows, bounded keyboard navigation, page-up/page-down, search, nested marketplace plugin details, trust/remove confirmations, enable/disable, mouse click/wheel input, and responsive 60x20 metadata compaction.

The UI is intentionally callback-driven: marketplace/plugin/skill persistence and component activation stay in the previously completed Phase 2-5 services. `TerminalUI.openPluginManager()` establishes modal ownership, disables editor focus, and restores raw-mode state on exit. The plugin manager input parser buffers split SGR/X10/CSI sequences so mouse packets cannot leak their numeric bytes into section switching or prompt input.

### Phase 6 focused verification

- 14/14 UI-focused regression tests passed.
- Covered list/detail rendering, 60x20 and 80x24 constraints, long-name clipping, pagination, search, plugin enable/disable, trust confirmation, remove cancellation, marketplace plugin selection, SGR/X10 mouse handling, mouse wheel movement, split escape-sequence buffering, and skill detail inspection.

### Screenshot QA

- `01-plugin-list-60x20.png`: plugin list/footer and long-name clipping.
- `02-plugin-detail-80x24.png`: revision/digest/component detail layout.
- `03-trust-confirm-60x20.png`: install trust confirmation at narrow width.
- `04-skill-detail-80x24.png`: skill provenance and SHA-256 detail.
- `05-marketplace-detail-80x24.png`: marketplace metadata and plugin browser.
- `06-marketplace-plugin-detail-80x24.png`: nested marketplace plugin detail.
- `07-marketplace-detail-60x20.png`: compact small-terminal marketplace layout after visual correction.
- `08-remove-confirm-60x20.png`: destructive-action confirmation at narrow width.

### Phase 6 final gate

- Build: PASS.
- Full repository suite: **263/263 PASS**.
- Release/source-hygiene suite: **6/6 PASS**.
- CLI version: **1.13.0**.
- Package dry-run and extracted-package API/CLI smoke: PASS.
- Final archive integrity: PASS.

Phase 7 followed this completed Phase 6 boundary.
### Phase 7 completed — trust, integrity, and supply-chain hardening

TermAgent 1.14 implements the security boundary planned for the plugin marketplace and skill systems. Plugin installs now carry deterministic content digests and Git revisions; remote marketplace caches are verified before use; reserved marketplace names are checked against exact official-source identity; trust approvals persist only for an exact source/digest/revision tuple; local blocklists and revocations are enforced at install and activation boundaries; installed components use realpath containment; and skills are scanned for hidden/role-injection/exfiltration/execution patterns before descriptor exposure and body loading.

The security policy is stored atomically under `~/.termagent/plugins/security.json` with private permissions. Policy corruption fails closed. The Phase 7 code intentionally does not add a remote security-feed dependency.

Focused Phase 7 adversarial coverage now includes 13 tests for reserved-name URL impersonation, hostile manifests, marketplace cache tampering, exact trust persistence/invalidation, installed digest tampering, source and installed-root symlink escapes, revocation/blocklists, skill Unicode/role/exfiltration/concealed-execution scanning, warning-only Unicode confusables, and corrupted security policy.

Release gate completed:

- `npm run build` — PASS.
- `npm test` — **276/276 PASS**.
- `tests/plugin-security-phase7.test.mjs` — **13/13 PASS**.
- `tests/phase4-release-hardening.test.mjs` — **6/6 PASS**.
- `node dist/index.js --version` — `1.14.0`.
- `npm pack --dry-run` — PASS; final package contains 219 files.
- Extracted npm package CLI/security API smoke — PASS.
- Source-hygiene scan — PASS.
- Final ZIP integrity and extracted-release smoke — PASS.

## 1.15.0 Phase 8 — dependency resolution, updates, and reconciliation

Phase 8 adds the plugin lifecycle layer. the corresponding module performs deterministic metadata-only dependency resolution, preserving dependency-first install order, detecting cycles and missing dependencies, qualifying bare references against their declaring marketplace, and blocking cross-marketplace dependencies unless the root marketplace explicitly allowlists the destination. the corresponding module serializes lifecycle mutations and treats multi-plugin installation as a transaction, restoring the previous installation metadata snapshot and removing only paths introduced by the failed transaction.

the corresponding module runs before component discovery at startup. It removes abandoned marketplace/plugin staging directories, re-evaluates installed records against current marketplace entries and on-disk content, preserves explicit orphaned state for deleted marketplace entries, and marks enabled plugins with unsatisfied dependencies as broken. `update-available` remains an active pending-replacement state so current commands/agents/MCP/hooks/skills do not disappear before the replacement is installed.

the corresponding module refreshes only marketplaces with auto-update enabled and then updates enabled plugins in deterministic marketplace/plugin-ID order. Official the the marketplace implementation names use the established safe default policy; third-party marketplaces default to off. `TERMAGENT_AUTO_UPDATE=0|false|off|no` disables the background updater globally.

### Phase 8 focused verification

- Phase 8 lifecycle suite: **12/12 PASS**.
- Coverage includes deterministic dependency order, cycles, missing dependencies, root-scoped cross-marketplace allowlists, transactional rollback, concurrent installs, pending-update activation, orphan/dependency reconciliation, stale stored revisions, interrupted staging cleanup, marketplace auto-update configuration, local update application, and global auto-update disablement.

### Phase 8 final release gate

- `npm run build` — PASS.
- `npm test` — **288/288 PASS**, zero failures/skips/cancellations.
- `tests/phase4-release-hardening.test.mjs` — **6/6 PASS**.
- `node dist/index.js --version` — `1.15.0`.
- `npm pack --dry-run` — PASS; package contains **225 files**.
- Actual npm package extraction — PASS; extracted CLI reports `1.15.0`; dependency resolver module imports successfully; Phase 8 documentation is present.
- Source-hygiene scan — PASS; no `node_modules` tree or package entries.

Phase 8 is complete. Phase 9 remains untouched.

## 1.16.0 Phase 9 — context-budget and performance optimization

Phase 9 is complete. Context budgeting now reserves explicit space for tool schemas, project instructions, repository context, skill descriptors, and explicitly loaded skill bodies. Tool schemas are compacted deterministically before provider requests, while catastrophically oversized single definitions fail before execution. Per-round workflow notices are also fitted into the remaining request budget.

Skill indexing is now metadata-first on warm builds: unchanged files reuse previously parsed descriptors/security findings/digests without re-reading `SKILL.md`. Concurrent catalog loads share one in-flight build, catalog generations drive deterministic search-cache invalidation, and project/search caches are bounded to protect long-lived Termux processes. The CLI no longer eagerly scans the complete skill catalog at startup; `/skills` loads it on demand. No remote prefetch was introduced.

Model-facing `use_skill` output is bounded with head/tail preservation, while direct `loadSkill()` still returns the exact full body after live digest/security verification. The existing tool registry now caches rendered raw schemas until a tool is added/replaced.

### Phase 9 performance fixtures

- 10 skills: cold ≈ 11.1 ms, warm ≈ 2.7 ms.
- 100 skills: cold ≈ 28.6 ms, warm ≈ 15.8 ms.
- 1,000 skills: cold ≈ 229.8 ms, warm ≈ 129.9 ms.
- 300 plugin packages: discovery completed without errors in well under the 10 s fixture ceiling.
- Low-memory run: Phase 9 suite passed with Node `--max-old-space-size=64`.

### Phase 9 focused verification

- Phase 9 context/performance suite: **10/10 PASS**.
- Full repository suite: **298/298 PASS**.
- Low-memory Phase 9 suite: **10/10 PASS**.
- Release/source-hygiene suite: **6/6 PASS**.

### Phase 9 final release gate

- `npm run build` — PASS.
- `npm test` — **298/298 PASS**, zero failures/skips/cancellations.
- `node dist/index.js --version` — `1.16.0`.
- `npm pack --dry-run` — PASS; package contains **226 files**.
- Actual npm package extraction/smoke — PASS; extracted CLI reports `1.16.0`; catalog module loads and exposes Phase 9 stats.
- Final ZIP integrity/extracted-release smoke — PASS after final archive creation.

Phase 9 completes the context/performance boundary. Phase 10 remains untouched.

## 1.17.0 Phase 10 — pure skill registry support

Phase 10 implementation is complete in the current workspace.

### Implemented

- Added the corresponding module with a transport-independent `SkillRegistryProvider` contract and the production HTTP provider.
- Added registry state, installed-skill state, trust approvals, revocations, registry/skill caches, stale-state tracking, and atomic persistence under `~/.termagent/skill-registries/`.
- Added array-root and object-root registry parsing, strict namespace/name/version/trust/digest validation, relative remote source resolution, bounded remote reads, timeout handling, HTTPS enforcement, localhost HTTP fixtures, and redirected-response revalidation.
- Added exact SHA-256 verification for registry metadata and `SKILL.md` content, plus frontmatter name/version identity checks.
- Added offline last-known-good registry caching with stale metadata detection and explicit `allowStale` installation override.
- Added persistent exact-match trust approval and revocation state, including fail-closed revocation fetch behavior when no known-good cache exists.
- Added pure-skill installation that does not touch plugin installation state or executable plugin permissions.
- Added symlink/root containment protection for cache and installed skill paths and live verification before invocation.
- Added `registry` provenance to the shared `SkillCatalog` and live registry revocation/digest/security checks in the corresponding module.
- Added `/skill-registry` and `/skills` registry-management commands.
- Reused the existing module so remote registry skills are scanned with the same content-security boundary used by local and plugin skills.
- Updated the registry catalog warm path to reuse prior indexed registry descriptors when file metadata is unchanged.
- Added 17 focused Phase 10 regression tests covering transport, parsing, integrity, trust, revocation, stale/offline behavior, cache tampering, symlink containment, path-state tampering, redirect validation, and remote size limits.

Phase 10 is not considered complete until the documentation, full suite, build, package dry-run, source-hygiene scan, and extracted release smoke tests below all pass.

### Phase 10 final release gate

- `npm run build` — PASS.
- `npm test` — **315/315 PASS**, zero failures/skips/cancellations.
- `tests/skill-registry-phase10.test.mjs` — **17/17 PASS**.
- `tests/phase4-release-hardening.test.mjs` — **6/6 PASS**.
- `node dist/index.js --version` — `1.17.0`.
- `npm pack --dry-run` — PASS; package contains **229 files**.
- Actual npm package extraction/smoke — PASS; extracted CLI reports `1.17.0`, public registry provider/installation exports load, and Phase 10 documentation is present.
- Source-hygiene scan — PASS; no `node_modules` tree in the release workspace.
- Final ZIP integrity and extracted-release smoke — PASS after final archive creation.

Phase 10 completes the pure-skill registry boundary. Phase 11 remains untouched.
## 1.18.0 Phase 11 — release hardening and migration

Phase 11 implementation is complete. Legacy project/global skill roots and `.termagent/plugins` are adopted in place, while legacy configuration aliases are migrated into canonical `plugins` and `skillPaths` fields. Project/global configs are backed up before edits, migration state is stored atomically in `~/.termagent/migrations.json`, and repeated startup runs are idempotent.

`/doctor` and `termagent --doctor` now expose structured health checks for environment, configuration, migration state, marketplaces, plugin lifecycle/security state, pure skill registry health, skill catalog health, and storage permissions. `--json` emits the same report for automation. Doctor reports malformed migration state as an error without crashing the command.

Phase 11 adds full authoring documentation and checked-in examples, plus an isolated E2E lifecycle covering marketplace/plugin install, enablement, discovery, invocation, update, disablement, and removal. A release-surface regression suite also checks global config migration, configured skill-path discovery, doctor JSON, diagnostics on corrupted migration state, and authoring fixtures.

The phase is complete only after the final build, focused suite, full repository suite, release hardening suite, package dry-run, source-hygiene scan, actual npm extraction/smoke, final ZIP integrity check, and independent extracted-release smoke all pass. Phase 12 remains untouched.

## 1.18.0 Phase 13M-P3 — semantic no-progress detection

Phase 13M-P3 is complete at the subphase level. the corresponding module now projects cumulative semantic repository/execution state instead of deriving progress from tool-result text or transport references. The projection covers exploration discovery/read coverage/searches/symbols, Todo state, mutation evidence, task lifecycle state, and autonomous workflow state, then canonicalizes and SHA-256 hashes that projection.

The semantic projection intentionally excludes `tool-output://` references, managed output paths, call/turn IDs, generated Todo/task/child-session IDs, timestamps, and workflow loop counters. Equivalent searches are collapsed by semantic query/path/result evidence instead of raw tool arguments. Restored `ExplorationState` coverage is authoritative across Agent turn boundaries even though `FileReadStateCache` is recreated per run, so a fresh process cannot manufacture progress by rereading already-covered ranges.

The agent recomputes the semantic fingerprint after every provider/tool round. A changed fingerprint counts as meaningful progress; an unchanged fingerprint enters the existing semantic loop guard. Raw identical-call and prolonged read-only guards remain independent backstops.

### Phase 13M-P3 verification

- `tests/agent/phase13m-p3-semantic-progress.test.mjs` — **6/6 PASS**.
- Combined Agent/P2/P3 regression — **32/32 PASS**.
- Full Phase 13 A-L + P2 + P3 suite — **151/151 PASS**.
- `npm run build` — **PASS**.
- Generated JavaScript syntax — **124/124 PASS**.
- `npm pack --dry-run` — **PASS** with `TERM=xterm` in the non-TTY verification environment.

The repository-wide `npm test` aggregate still does not reach a clean completion. The latest run timed out after reaching test 364 and exposed eight pre-existing/unrelated failures in `/auto` E2E, Phase 12F resize, Phase 2 context/tool-budget tests, a Phase 13F diff test, client SDK contract, and the source external-name hygiene test. Those failures are retained as separate rollout-gate work and are not being counted as P3 failures.

Detailed implementation and design and implementation notes are in `docs/research/PHASE13M-P3-SEMANTIC-PROGRESS.md`.

## Phase 13M-P4 — Exploration intervention policy

- Added a three-stage semantic exploration intervention ladder: first no-progress round produces a strategy-change nudge, the second constrains the redundant exploration action on the next model turn, and the third stops the exploration subtask with a bounded evidence summary.
- Reused the existing `ToolLoopGuard` rather than adding a parallel loop detector. Constrained exploration identity is semantic for `read_file`, `grep`, `glob`, and `repo_map`, so cosmetic probe/output arguments cannot bypass the intervention while legitimate ranges and queries remain available.
- Intervention notices remain transient model-context messages and are not persisted as session history. Meaningful semantic progress clears previous constraints.
- Added bounded specialized-agent configuration through `TERMAGENT_SEMANTIC_NUDGE_THRESHOLD`, `TERMAGENT_SEMANTIC_CONSTRAIN_THRESHOLD`, and `TERMAGENT_SEMANTIC_LOOP_THRESHOLD`; semantic stop thresholds are capped at 12.
- Added focused P4 tests covering escalation, reset, legitimate alternative ranges/searches, bounded configuration, bounded/evidence-rich messages, real Agent enforcement, and transient-notice persistence behavior.
- Verification: Phase 13A-L + P2 + P3 + P4 focused tests 177/177; frozen UI/PTy regression 45/45; production TypeScript build PASS; generated production JavaScript syntax 125/125 PASS; `npm pack --dry-run` PASS.
- Repository-wide `npm test` remains a gate blocker because the aggregate run still encounters previously known failures in `/auto`, Phase 12F resize, multiple Phase 2 context tests, and Phase 13F diff behavior and then times out before completing the complete suite. P4 is therefore implementation-complete but not phase-gate-complete.
## 1.18.0 Phase 13M-P5 — exploration routing and agent guidance

Phase 13M-P5 adds an adaptive exploration-guidance layer instead of another discovery subsystem. the corresponding module infers a qualitative thoroughness level and selects intent-appropriate tool preferences across `repo_map`, `glob`, `grep`, and `read_file`. Explore system prompts now receive the actual user prompt, so the routing reflects the requested investigation rather than only project instructions.

The guidance preserves the distinct discovery/search/read responsibilities, adds TermAgent's independent-call parallelization guidance, and explicitly directs the agent to continue from uncovered read ranges, follow truncated-result continuation, switch strategy on no-progress, and avoid duplicated delegated searches. Build mode also receives bounded subagent/delegation guidance when specialized task tools are available; Explore remains read-only. No fixed discovery sequence or fixed call count is enforced.

### Phase 13M-P5 verification

- `tests/agent/phase13m-p5-exploration-routing.test.mjs` — **4/4 PASS**.
- Combined P2 + P3 + P4 + P5 suite — **18/18 PASS**.
- Selected Phase 13A-L + P2-P5 regression set — **86/86 PASS**.
- `npm run build` — **PASS**.

Repository-wide `npm test` remains a separate rollout-gate blocker because the aggregate suite still contains unrelated failures and timeout behavior documented by the Phase 13 hardening reports.
## 1.18.0 Phase 13M-P6 — exploration efficiency telemetry

Phase 13M-P6 adds runtime-derived `ExplorationTelemetry` without introducing a second tracing or session-state system. The telemetry reuses P2 `ExplorationObservation` evidence and the P4 semantic exploration-action identity, recording tool calls, useful calls, semantically repeated calls, overlapping reads, cumulative newly discovered files, newly covered range segments, novel searches, tool-bearing rounds, no-progress rounds, and categorized termination reason.

Telemetry is emitted through an internal `Agent.run()` callback and is intentionally not persisted into `SessionStore`. Tool attempts are counted exactly once at settlement, including constrained/rejected actions; assistant-only final response rounds do not count as exploration rounds. Read observations now expose an explicit overlap flag computed from requested range versus previous coverage.

A deterministic `tests/fixtures/phase13m-p6-crypto-33-call.json` workload contains 33 potential tool calls over a 1,372-line `crypto.py`: five useful range reads followed by syntactically varied rereads. The Agent regression confirms semantic termination before the potential-call workload is exhausted and records the expected telemetry. A second forty-read Explore regression confirms legitimate long exploration remains governed by semantic progress rather than a fixed call ceiling.

### Phase 13M-P6 verification

- `tests/agent/phase13m-p6-exploration-telemetry.test.mjs` — **3/3 PASS**.
- Selected Phase 13/P2-P6 agent regression set — **PASS**.
- `npm run build` — **PASS**.
- Generated JavaScript syntax checks — **PASS**.
- `npm pack --dry-run` — **PASS**.

The complete repository rollout gate remains separate and continues to inherit previously documented unrelated failures/timeouts. P7 and the final 13M gate remain pending.

## 1.19.0 Phase 13M-P7 — client/runtime protocol preparation

Phase 13M-P7 establishes the stable protocol seam required for the future Web View and VS Code clients. the corresponding module now owns versioned renderer-neutral event and command envelopes, durable/live event classification, independent durable-sequence semantics, command idempotency and stale-state guards, permission/question wire-state models with first-writer-wins resolution semantics, and reconnect/reconciliation contracts. The protocol is transport-neutral and has no HTTP, SSE, browser, or VS Code dependency.

The public package now exposes `./protocol` so future clients can consume the same contract without importing runtime or presentation modules. Phase 14 remains responsible for assigning and persisting durable sequences, implementing the runtime event bus, migrating HTTP/SSE routes to canonical commands/events, and building the browser client.
## Phase 13M — final verification and rollout gate

The historical Phase 13M completion result is **REOPENED as of 2026-09-30**. A real Build-mode `crypto.py` session contradicted the earlier end-to-end claim: semantic intervention did not visibly intervene before the legacy exact-repeat backstop, while the Explore-mode trace progressed through uncovered ranges normally.

The revalidation hardened the existing architecture rather than replacing it. the corresponding module no longer uses tool lifecycle bookkeeping as semantic progress evidence; failed/constrained tools do not mutate `ExplorationState`; and partial version metadata cannot erase already-known read coverage. The deterministic Build regression now terminates before the historical 19-read sequence is exhausted, and the forced-compaction/fresh-Agent regression preserves authoritative coverage across checkpoint restore.

Current evidence:
- Production TypeScript build — **PASS**.
- Targeted Agent/P4/P6 regression set — **29/29 PASS**.
- New 13M hardening regressions — **4/4 PASS**.
- Repository-wide independent test-file verification — **65 PASS, 9 FAIL across 74 files**. All nine failing files reproduce against the untouched Phase 14A baseline and are retained as separate pre-existing gate work.
- Aggregate `npm test` — **not a passing gate**; the multi-file runner again failed to terminate under the verification harness.
- Physical ARMv7/Termux execution — unavailable on the current x86_64 host.

Full current evidence is recorded in `docs/research/PHASE13M-HARDENING-REVALIDATION.md`. Phase 14 Web View work remains behind the reopened exploration gate.

### 2026-09-30 13M revalidation note

The Phase 14A implementation remains in the repository, but the next Web View/multi-client phase must not be treated as the active priority while the reopened exploration gate is unresolved. See `docs/research/PHASE13M-HARDENING-REVALIDATION.md`.

## 1.19.0 Phase 14A — canonical event log and interaction model

Phase 14A is complete. TermAgent now persists public event metadata (`eventId`, protocol version, category, kind, durable flag, and monotonic sequence) with each new session event. `SessionStore` serializes cross-process sequence assignment with its existing state lease and exposes durable-event pages keyed by sequence rather than JSONL offsets. Legacy records without explicit metadata remain readable through deterministic compatibility projection.

the corresponding module is the stable renderer-neutral contract for durable/live event envelopes, command envelopes, command idempotency fingerprints, expected sequence/revision guards, permission/question state, first-writer-wins resolution, and reconnect/reconciliation planning. the corresponding module provides deterministic duplicate-command admission and durable command receipts.

Permission/question requests are reconstructible from session events and survive process restart. Concurrent resolution is first-writer-wins and later resolution attempts converge on the authoritative stored result. The Web View preparation explicitly leaves high-frequency deltas, activity, heartbeats, and connection state live-only.

A robustness pass also added trailing JSONL recovery: a genuinely incomplete final write is truncated before the next durable append, while newline-terminated corruption is rejected rather than silently discarded.

### Phase 14A verification

- `tests/phase14a-event-interaction.test.mjs` — **13/13 PASS**.
- `npm run build` — **PASS**.
- Cross-process sequence assignment — **PASS**.
- Cross-process duplicate command admission — **PASS**.
- Legacy sequence compatibility — **PASS**.
- Live-only envelope validation/factory — **PASS**.
- Incomplete-tail repair and corrupt-tail fail-closed behavior — **PASS**.
- `CommandLedger` duplicate, semantic-conflict, and stale-command behavior — **PASS**.
- Permission/question reconstruction and first-writer-wins resolution — **PASS**.

Detailed implementation notes are in `docs/research/PHASE14A-CANONICAL-EVENT-INTERACTION.md`. Phase 14B remains intentionally unstarted; the current HTTP/SSE polling implementation is preserved until the runtime event publisher/subscriber boundary is implemented.

## 1.19.0 Phase 13N-A — pre-execution semantic read gate

Phase 13N-A closes the remaining semantic-read execution gap uncovered by the reopened Phase 13M Build-mode trace. `FileReadStateCache.lookup()` now exposes an explicit `already-covered` classification for fully covered non-exact ranges while preserving exact `unchanged`, post-compaction `rehydrated`, partial `overlap`, and fresh/miss behavior.

The `read_file` builtin returns the already-covered result before invoking the content-reading stream, and file text/binary inspection is delayed until actual content access is necessary. Cache coverage is now derived only from complete source segments, an ephemeral context-visible coverage union distinguishes redundant reads from legitimate rehydration after compaction, and durable read-state projections exclude incomplete segments. Cosmetic arguments therefore cannot turn an already-covered semantic range back into a filesystem read.

A related context-budget edge exposed by the new cheaper cache results was also hardened without changing the existing compaction architecture: `maybeCompact()` can reserve additional request overhead, request construction rechecks the final bounded request, and token truncation reserves its marker budget.

#
## Phase 13N-C — Production exploration guidance wiring

Status: `[verified]` at the focused implementation/regression level.

Implemented the existing the corresponding module through the authoritative `Agent.run()` request path instead of leaving it as an unused helper. Guidance is bounded before insertion, recomputed from the live user prompt and current exploration evidence, and updated with the no-progress streak. It explicitly encourages batching independent read/search calls, continuing from uncovered ranges, and changing strategy after no new semantic evidence while preserving adaptive rather than ceremonial routing.

Verification: production TypeScript build passes; the dedicated 13N-C guidance suite passes 3/3. The broader repository aggregate test runner remains a separate known gate and is not represented as green by this phase.

Roadmap status tags are now explicit (`[ ]`, `[impl]`, `[test]`, `[verified]`, `[blocked]`); a phase gate can remain REOPENED even when individual subclaims are verified.

## Phase 13N-A verification

- `npm run build` — **PASS**.
- New 13N-A read-gate suite — **7/7 PASS**.
- Phase 13M-P4 intervention suite — **6/6 PASS**.
- Phase 13B read-state suite — **14/14 PASS**.
- Phase 13M hardening suite — **4/4 PASS**.
- Combined focused regression set — **31/31 PASS**.
- Physical ARMv7/Termux execution remains unavailable on the current x86_64 verification host.
- Repository-wide aggregate `npm test` remains a separate known gate issue because of pre-existing failures and process-lifecycle timeout behavior documented in the Phase 13M revalidation report.

The implementation details and exact semantics are recorded in `docs/research/PHASE13N-A-READ-GATE.md`. The next TODO item is 13N-B, evidence-based exploration progress.
## 1.19.0 Phase 13N-B — evidence-based exploration progress

13N-B converts exploration observations into explicit evidence deltas while preserving the existing `ExplorationState`/`ToolLoopGuard` architecture. Read observations distinguish newly covered ranges from already-known coverage and from post-compaction rehydration; rehydration is visible as reconstructed evidence but does not reset semantic no-progress detection. `grep`, `glob`, and `repo_map` deduplicate discovered files, symbols, and search result keys before counting them as progress. Settled verification metadata can contribute a stable semantic fact, with verification command text hashed so sensitive literals are not retained in the semantic state.

The P6 telemetry projection now exposes the additional evidence dimensions `reconstructedEvidence`, `novelSearchResults`, `newSymbols`, and `settledVerificationFacts` while preserving the older efficiency counters. Cosmetic grep arguments continue to collapse to the same semantic call identity, so they cannot manufacture repeat/progress evidence.

### Phase 13N-B verification

- `npm run build` — **PASS**.
- `tests/agent/phase13n-b-evidence-progress.test.mjs` — **6/6 PASS**.
- Combined Phase 13M hardening/P4/P6 + 13N-A/B focused set — **26/26 PASS**.
- Aggregate `npm test` remains a separate known repository-level gate issue.
- Physical ARMv7/Termux execution remains unavailable on the current x86_64 verification host.

Detailed evidence and source boundaries are recorded in `docs/research/PHASE13N-B-EVIDENCE-PROGRESS.md`. The next TODO item is 13N-C, production exploration-guidance wiring.

## 2026-10-01 — Phase 13N-D verification ledger

Implemented 13N-D on top of the existing TaskManager, managed-shell, lifecycle, workflow, ExplorationState, and SessionStore infrastructure. `verify_project` now has explicit settled verification states, bounded previews, durable task output references, and a `force` escape hatch for explicit reruns. Successful configured mutations can trigger one automatic verification per mutation batch; a later same-batch `verify_project` call is served from the successful automatic result unless `force=true`.

Added the derived `EvidenceLedger` projection with bounded files/searches/symbols/verifications/mutations/tasks/workflow state. Ledger fingerprints deliberately ignore lifecycle IDs, task IDs, output paths, output sizes, truncation flags, and other presentation/runtime identities. The ledger is persisted inside `ContextMachineState` checkpoints while SessionStore and TaskManager remain authoritative.

The new durable verification event maps to `session.verification.completed` with category `verification`. Automatic verification results are also fed into `ExplorationState` as settled semantic evidence and into workflow observation.

Verification: `npm run build` PASS; dedicated 13N-D suite 9/9 PASS; combined 13M/P4/P6 + 13N-A/B/C/D focused suite 38/38 PASS. Repository-wide `npm test` remains a known non-terminating/legacy gate, and ARMv7/Termux hardware is unavailable on the x86_64 verification host.
## 2026-10-02 — Phase 13N-E LSP verification correctness

Implemented the LSP diagnostic truth model on top of the existing evidence/verification architecture. the corresponding module models `unknown`, `running`, `provisional`, `clean`, `failed`, `timed_out`, and `cancelled`; coalesces repeated publications by retaining the latest bounded diagnostic set; requires quiescence before settlement; and applies a minimum settle window specifically to empty diagnostic publications so an early zero-result notification cannot be presented as clean.

The tracker exposes a bounded verification record and a semantic fingerprint that ignores publication timing/count lifecycle churn. `EvidenceLedger` now carries bounded LSP state, and lifecycle metadata with `lspDiagnostics` is normalized automatically. Provisional states are deliberately excluded from `ExplorationState` semantic progress; terminal LSP states become stable verification facts. Machine-context rendering includes the LSP count only when non-zero, avoiding unnecessary context-budget pressure.

The implementation uses a diagnostic registry/coalescing path with explicit quiescence and budget rules. It does not add a new language-server process manager in this phase; that remains deferred to the dedicated LSP/code-intelligence capability phase.

Verification: `npm run build` PASS; dedicated 13N-E suite 12/12 PASS; combined Phase 13M/13N focused regression set 78/79 PASS with the single 13B tiny-budget compaction test reproducing unchanged against the 13N-D baseline. Aggregate `npm test` remains a separate repository-level runner gate, and physical ARMv7/Termux execution remains unavailable on the x86_64 verification host.

## Phase 13N-F — Provider reliability

- Provider HTTP failures now retain status, response headers, bounded response body, and parsed `Retry-After` information.
- Retry backoff now observes cancellation and accepts deterministic jitter injection for regression fixtures.
- SSE provider streams now have a bounded idle watchdog; pre-output stalls may retry, while post-output stalls fail closed to avoid duplicate visible responses.
- Provider-specific reasoning parameters remain isolated to the OpenAI-compatible, Anthropic, and Gemini adapters.
- Opaque provider tool metadata remains round-trip safe through the durable lifecycle/session path.
- Status callbacks surface stalled-provider state through the existing terminal activity mechanism.
- Phase 13N-F dedicated suite: **9/9 PASS**.
- Combined focused Phase 13M/P4/P6/P7 + 13N-A/B/C/D/E/F + provider-adapter gate: **67/67 PASS**.
- `npm run build`: **PASS**.
## Phase 13N-G — Specialist sub-agent hardening

Status: `[verified]` at the specialist delegation contract level.

Implemented named specialist roles (`general`, `researcher`, `planner`, `coder`, `reviewer`, `tester`) with role-scoped tool allowlists, explicit read-only/restricted-shell policies, inherited parent workspace scopes, centrally bounded concurrency, explicit delegation depth, recursive parent-task cancellation, durable parentTaskId linkage, and estimated token-usage accounting. Specialist reports are bounded for parent context while full worker output remains in the durable task output store.

Verification: 5/5 phase-specific tests pass; 140/142 broader focused 13M/13N-adjacent tests pass. The two remaining failures reproduce as pre-existing expectation mismatches in Phase 13B and Phase 13L and are not caused by 13N-G.

## 2026-10-02 — Phase 13N-H checkpoint/branch UX

Implemented checkpoint/branch UX on top of the existing SessionStore and SnapshotStore rather than creating a second session model. Manual checkpoints now persist an immutable message projection, SHA-256 message hash, source sequence, workspace snapshot ID, label, and model/provider metadata. Checkpoint snapshots are retained during normal turn-snapshot cleanup.

Restore is a durable state transition: it refuses to run during an active turn, restores the checkpoint workspace snapshot, appends a `checkpoint.restore` event containing the immutable message projection, and causes subsequent session loads to treat pre-restore messages/context checkpoints as abandoned history. Branch-from-checkpoint creates a new session linked to the source session/checkpoint, copies semantic conversation state only, does not copy mutable UI/render buffers, and can optionally restore the checkpoint workspace.

Checkpoint references support exact IDs, unique prefixes, and the `#N` index shown by `/checkpoints`. The terminal exposes `/checkpoints`, `/checkpoint`, `/restore`, `/branch <checkpoint-id> [--restore]`, and `/fork checkpoint <checkpoint-id>`. The authenticated HTTP API exposes checkpoint list/create/restore/branch routes. Older metadata-only checkpoints remain listable but fail closed for restore/branch because they do not contain a trustworthy immutable message/workspace target.

### Phase 13N-H verification

- `npm run build` — **PASS**.
- `tests/phase13n-h-checkpoints.test.mjs` — **8/8 PASS**.
- Combined focused checkpoint/provider/specialist/compaction/task/protocol/server set — **59/59 PASS**.
- HTTP checkpoint create/list/branch/restore coverage — **PASS**.
- Aggregate repository `npm test` remains a separate blocked gate: the run reached 478 passing tests before hanging in the existing provider-manager long-lived process test.
- Two older expectation mismatches also remain documented outside the H scope: the 13B tiny-budget compaction expectation and the legacy 13L timeout expectation.
- Physical ARMv7/Termux execution remains unavailable on the verification host.
## 2026-10-03 — Phase 13N-I XML tool-call pipeline hardening

The first compatibility attempt was not sufficient. The uploaded trace showed the provider emitting the complete XML request as assistant text, while the old streaming gate withheld it and the late recovery path rejected the concrete `shell` spelling because the real registry exposes `bash`. When recovery failed, the old finish path re-injected the held XML through `onText`, which is why the terminal rendered the protocol markup.

Replaced that path with `XmlToolCallStreamParser`, an incremental protocol adapter that sits directly on provider text deltas before assistant transcript emission. It keeps partial XML framing in bounded buffers, resolves tool names against the live `ToolRegistry`, supports the observed `shell` → `bash` compatibility spelling, parses structured parameters/JSON wrappers, reconciles incomplete frames at finish, and feeds recovered calls into the same `calls` collection used by native provider tool calls. No alternate executor was introduced.

Upstream research confirmed the split between protocol parsing and rendering: mature reference implementations normalize provider output into semantic text/tool events before session projection, keep assistant content separate from tool calls, and use stateful XML framing with explicit argument and finish-time reconciliation.

Verification: the exact screenshot-shaped reproduction now executes the registered `bash` tool once, produces a semantic tool-call lifecycle, and emits no `<tool_call>`, `<function=`, or `<parameter=` text to the assistant transcript. The focused XML compatibility suite is **15/15 PASS**; the broader provider/tool/agent regression selection is **127/127 PASS**; the Phase 4 release-hygiene file is **6/6 PASS**; and `npm run build` is **PASS**. The repository-level `npm test` gate was also exercised with a 125-second cap: it reached 324 passing tests, 2 unrelated expectation failures (`/auto` E2E and the documented tiny-budget 13B expectation), then stopped producing progress at test 326 without a final TAP summary. Physical Termux/ARMv7 execution remains unverified on this host.

Detailed notes: `docs/research/PHASE13N-I-TEXT-TOOL-CALL-COMPAT.md`.

## 2026-10-03 — Phase 13N-I reconciled semantic UI, visual system, queue and mobile pass

Rebased the final 13N-I work onto the authoritative `TermAgent-1.18.0-Phase13N-I-Complete-Visual-System-HUD.zip` snapshot after discovering that the previously supplied source archive was stale. The richer visual system from that snapshot was preserved; the missing Markdown table, queue, composer, live-input, user-surface, and protocol projection work was merged selectively.

The semantic Markdown renderer now handles real tables without ANSI-string guessing. Headers, separator alignment, empty cells, escaped pipes, Unicode display width, inline formatting, wrapping, compact grids, and mobile cards are represented before terminal painting. Declared column alignment is preserved for headers and body cells.

Prompt submission now remains live while an agent turn runs. The runtime-owned `SessionPromptQueue` persists queue transitions as session events, supports editing/cancellation/reordering, keeps executing work non-editable, gives numeric queue commands a queued-only interpretation, and recovers stale `executing` entries after a process restart. Queue rendering exposes running work separately from editable pending prompts, and the same row geometry is used for touch targets.

The composer is a semantic, responsive surface rather than a disabled input rectangle. It carries agent state, provider/model, context usage, tool count, queue count and actionable hints while the underlying `PromptEditor` remains active. User messages now have their own transcript surface. Session-changing operations that could invalidate an in-flight turn are blocked until that turn finishes.

### Phase 13N-I verification

- `npm run build` — **PASS**.
- Reconciled focused UI/UX gate — **129/129 PASS**.
- Current Markdown regression test — **4/4 PASS**.
- Phase 12F deterministic visual snapshots — **PASS**.
- Mobile sanity views at 60×24 and 40×20 — **PASS**.
- The repository-wide aggregate runner remains a separate blocked gate because the existing provider-manager long-lived process does not terminate. No partial aggregate pass count is treated as a green result.
- Physical ARMv7/Termux execution remains the 13N-J rollout gate.

Detailed notes: `docs/research/PHASE13N-I-SEMANTIC-UI-VISUAL-SYSTEM.md`.

## 13N-J-A — Mobile process lifecycle hardening

Started from the repaired 13N-I tree and adapted the existing durable `TaskManager` / managed-shell runtime using the recorded process-group and bounded-process patterns. Added reusable POSIX process-group signalling/escalation and timed child-stdin writes, cleaned up descendant groups after foreground shell completion, kept explicitly backgrounded tasks cancellable, and made shell previews obey their UTF-8 byte budget including truncation markers.

Verification: `npm run build` PASS; combined 13N-J-A + 13E + 13I process/task gate **32/32 PASS**. Physical ARMv7/Termux execution remains open on the x86_64 host. Release engineering is deferred to 13N-J-B.
## 2026-10-04 — Phase 13N-J-C shell service/process semantics

The uploaded Termux trace showed a second failure after the XML parser fix: the semantic no-progress guard remained active after earlier repository exploration and counted later bash rounds as stagnant execution, even when the commands differed. The guard is now scoped away from operational shell/write rounds, while the existing exact repeated-call protection remains intact.

The same trace also exposed shell lifetime ambiguity around commands containing `&`. The managed shell path now detects intentional shell background syntax, preserves surviving descendants after a successful shell-leader exit, and records `backgroundChildrenPreserved` in task/result metadata. Ordinary unintended descendants and timeout/cancellation/output-limit paths still use process-group cleanup.

Bash results now surface `EADDRINUSE` as structured metadata and include explicit model-facing guidance to reuse or inspect an already-running service rather than launching another copy. Persistent services are additionally directed toward TermAgent's durable background execution path.

Verification: `npm run build` PASS; focused XML/tool-call + shell/process gate **41/41 PASS**. Full repository aggregation remains a separate gate and physical ARMv7/Termux smoke is still unverified on the x86_64 host.

## 2026-10-03 — Phase 13N-J-B Android/ARMv7 release engineering

Added explicit release target metadata for `android-armv7`, `android-arm64`, `linux-armv7`, `linux-arm64`, and `linux-x64`; deterministic target-labeled bundle generation; `release-manifest.json`; `SHA256SUMS`; and a prebuilt-first Termux-aware installer with source-build fallback. Because TermAgent has no native runtime addon, the application bundle remains JavaScript and the target labels describe runtime/installer compatibility rather than a native TermAgent binary.

Verification: `npm run build` PASS; release tests 10/10 PASS; combined 13N-J-A + 13N-I/provider/specialist/checkpoint gate 75/75 PASS; generated JavaScript syntax 145/145 PASS; `npm pack --dry-run` PASS; deterministic multi-target release bundles and SHA-256 manifest generation PASS; workflow YAML and installer syntax PASS. Physical Termux/ARMv7 smoke remains the final 13N-J platform gate.


## 13N-N: shell loop-safety correction

- Root cause confirmed from the uploaded session trace: the affected turn executed three distinct `bash` calls, while each shell result carried a `taskId` in execution metadata.
- `containsSemanticMetadata()` treated `taskId` as semantic state, activating the exploration no-progress guard during ordinary shell execution.
- The semantic fingerprint intentionally excludes tool-lifecycle bookkeeping, so the three shell rounds appeared identical and triggered the existing threshold of 3.
- Corrected metadata classification so only `mutation` and `todo` state can activate that semantic guard.
- Added an agent-level regression reproducing three distinct shell verification calls with task metadata and requiring the fourth provider response.


## Phase 14B — Event bus and reconnect-safe streaming

Implemented a runtime-owned durable session event bus, race-free replay-then-tail SSE handoff, explicit durable cursor validation, subscriber cleanup, and an authoritative session snapshot endpoint. The server no longer uses the previous 250 ms JSONL polling loop for durable session events. Focused 14B regressions cover replay/tail handoff and ahead-of-head cursor rejection; broader package/release verification remains a separate gate.


## 2026-10-04 — Phase 14B implementation slice

Implemented the runtime-owned session event bus and race-free replay→tail event stream, replacing 250 ms durable JSONL polling. Added explicit connection/ready/heartbeat frames, cursor validation, reconnect-safe durable replay, subscriber cleanup, and an authoritative `/snapshot` reconciliation endpoint plus client accessor. Focused Phase 14A/14B/server regressions pass 17/17; production TypeScript build passes. The overall Phase 14 gate remains open, and the separate 13N real-device/platform gate is still pending.

## 2026-10-08 — Phase 14C HTTP API and dependency-free client SDK

Implemented Phase 14C on top of the canonical SessionStore, CommandLedger, TaskManager, SessionPromptQueue, protocol envelopes, and Phase 14B event bus. `src/server/http.ts` now acts as the HTTP/SSE transport adapter while `src/server/api.ts` owns service/command adaptation. The stable API covers session/history/events/event-stream/status/diff/context/snapshot, permissions/questions, Todo/queue, checkpoints, tasks, prompting/commands, and runtime capability discovery.

Added `src/client/client.ts` as a typed dependency-free consumer using standard Fetch APIs. JSON requests and SSE carry explicit merged headers and bearer auth; the SSE reader advances only on durable event sequence and reconnects explicitly after transport termination. Browser `EventSource` is not required.

Route/schema drift tests compare the public route inventory with the client inventory and enforce unique method/path pairs. The implementation uncovered and corrected a genuine checkpoint route mismatch: the stable client contract uses plural `/checkpoints`, while the old server exposed only singular `/checkpoint`; the plural route is now canonical and the singular path remains a compatibility alias.

Verification: Phase 14A + 14B + 14C focused HTTP/event/client suite **22/22 PASS**; Phase 14C dedicated suite **4/4 PASS**; Phase 4 public-client regressions **2/2 PASS**; Phase 5 parity **9/9 PASS**; existing server regression **1/1 PASS**; Phase 13N release regression **10/10 PASS**; production TypeScript build **PASS**. Overall Phase 14 remains open for 14D+ and security/two-way-mirror gates; the separate real Termux/ARMv7 rollout gate remains open.

Detailed design/research: `docs/research/PHASE14C-HTTP-API-CLIENT-SDK.md`.

## 2026-10-09 — Phase 14D Web View implementation

Implemented the browser Web View against the existing Phase 14C `TermAgentClient` and Phase 14B durable replay/live event stream. The user's uploaded v4 prototype remains byte-for-byte intact under `web/prototype/`; production assets in `web/app/` preserve the v4 component layout and begin with its exact stylesheet. Runtime status, text/reasoning deltas, tool activity/output and other live events are projected into the v4 surface; completed output reconciles against the authoritative session snapshot/history.

The server now allowlists static Web View routes while retaining configured bearer-token enforcement on health/API/session data. The browser token is memory-only. `termagent --serve` prints the Web View root URL. The dependency-free client remains the only browser/runtime boundary, with no React, Node browser coupling, or new frontend dependencies.

The UI includes session switching/creation, run status/stop, live text/reasoning, expandable tool cards, task and diff inspection, Todo/proof UI, shared permission/question controls, prompt queue submission/removal, context/runtime view, compact/undo/redo, checkpoints, task continuation, slash commands, focus/theme preferences, safe Markdown including scrollable tables, and keyboard/focus handling. Per v4's own design constraints, no Motion/GSAP package was introduced; only the supplied restrained CSS/reduced-motion approach is retained.

Verification: `npm run build` PASS; browser app syntax PASS; Phase 14D tests **6/6 PASS**; combined Phase 14B/14C/14D HTTP/SSE/client gate **13/13 PASS**; Chromium smoke at 390×844, 768×900 and 1440×960 had no page errors and no page-level horizontal overflow. Prompt submission and Options-sheet open/close were exercised. The browser screenshot smoke used a deterministic fake client fixture; it is not a real-provider or physical Android/Termux test. Phase 14E pairing/security and Phase 14F two-client convergence remain open.

Detailed report: `docs/phases/PHASE-14D-REPORT.md`. Research and architecture lineage: `docs/research/PHASE14D-WEB-VIEW.md`.


## 2026-11-01 — Phase 14 / selected Phase 16 / Cloud Edition architecture review

Completed a source-based architecture audit using the supplied Phase14D-Mobile-Fetch-Fix full-source archive. No product implementation or runtime behavior was changed. The archive has no `.git` metadata; the separate older Git snapshot and accessible GitHub `main` were checked and are not substitutes for this newer Phase 14D source.

Confirmed P0 issue: the server `PermissionGate` has no `setRequester()` adapter and falls back to stdin readline; browser `permission.resolve` persists a separate durable state change and does not resolve the original blocked tool request. Confirmed cross-process issue: `SessionEventBus` is process-local, and cross-store append probe advanced durable sequence without waking the first store's subscriber. SSE heartbeat does not replay that missed durable sequence. The existing session turn lease and CommandLedger idempotency remain useful foundations.

Audited Web View request fan-out, full-transcript rendering on stream deltas, SSE backpressure and transient-buffer behavior; identified profiling targets but collected no end-to-end performance timings. Audited security gaps around optional auth on non-loopback binds, environment inheritance into shell/workers/hooks, and lack of OS-level workspace sandboxing.

Reviewed selected Phase 16 capabilities: 16A has a diagnostic tracker but no language-server process manager; 16B has no safe agent-facing web tools; 16D has a useful lexical/structural graph foundation; 16E lacks a unified provenance-aware persistent project memory; 16F has provider retry/stream/cancellation foundations with remaining capability/schema/record-replay contracts.

Focused scratch-copy verification: `npm run build` PASS; Phase 14A–D/permission/13N-F tests **38/38 PASS**; Phase13N-E LSP diagnostic + server HTTP tests **13/13 PASS**. A deliberately separate two-store event-bus probe reproduced the missed-wakeup failure. No complete-suite green claim and no physical Android test are made.

Created `docs/research/TERMAGENT-ARCHITECTURE-ASSESSMENT-2026-11-01.md`, `docs/research/TERMAGENT-PLATFORM-RESEARCH-2026-11-01.md`, proposed ADR-018–020, preserved Phase 15 specification as deferred history, and updated the active roadmap/architecture. Awaiting approval before Phase 14E/14F or Phase 16 implementation.


## 2026-11-01 Hermes Agent research and runtime-owner decision

- Project owner selected Option A: one long-lived TermAgent runtime daemon; ADR-019 is now accepted. Terminal, browser and future Telegram clients attach to the same Agent/session/permission/task authority.
- Researched Hermes Agent at inspected revision `a4994d4ead8f9c915b485cec5689909b349a49df`, including its Telegram adapter, gateway/session routing, outbound sender, cron scheduler/delivery, memory, skills, delegation and security model.
- Key finding: Hermes explicitly keeps generic `send_message` out of the default model-callable tool registry; scheduler/CLI/notifier code owns outbound delivery. The planned TermAgent design follows this separation with a daemon-owned notification service and durable outbox.
- Added Telegram Bot API constraints to the design: bot cannot initiate a private chat before the user starts it; `getUpdates` and webhook are mutually exclusive; updates are retained for at most 24 hours; respect per-chat send pacing and 429 retry-after; token stays daemon-only.
- Added proposed ADR-021 and Phase 17 planning for owner pairing, notifications, Telegram adapter, durable scheduling and daemon health. Phase 17/Telegram work is not started.
- Documentation-only changes; no product source, compiled output, package metadata or tests were modified in this research pass. Immediate next proposed implementation remains Phase 14E.1.

## 2026-11-04 — Phase 14H context and memory continuity implementation slice

Resumed Phase 14H from the Phase 14F6 source snapshot. Corrected the earlier context-limit diagnosis against source: `environmentDefaults()` does not impose a 12K window; the supplied sample configuration previously did, and a user-owned `.termagent/config.json` can still intentionally impose it. Removed that fixed cap from `.termagent-example.json`, documented exact context/output resolution and source provenance, and improved `/context` diagnostics to show the active route and its effective budgets.

Extended the existing per-turn `FileReadStateCache` using the durable `ContextMachineState` checkpoint rather than creating a parallel memory store. Up to 64 read-state records can be restored after a new turn/restart, but only after workspace/scope and realpath containment, metadata, SHA-256, line count and resource-limit checks. Revalidation streams file bytes and captures only previously inspected complete ranges; oversized/pathological files are skipped. Prompt evidence remains separately bounded. Fixed restored skill content to receive the explicit-skill context allocation after restart/compaction, while retaining descriptor-first discovery and ID/digest validation. Existing hierarchical instruction loading and safe path restoration are now explicitly tested as part of this workstream.

Focused build and regression verification:
- `npm run build`: **PASS**.
- Phase 14H + Phase 13B/13H + context/repository/skill focused suites: **114/114 PASS**.
- `node scripts/verify-dist.mjs`: **PASS**.
- `npm pack --dry-run`: **PASS**.
- `npm run release:build -- android-armv7 android-arm64` using a temporary release directory: **PASS** (bundle generation only; does not mean Android was executed).
- `TERMAGENT_ALLOW_NON_ANDROID=1 npm run device:smoke`: **PASS** as a Linux x64 rehearsal only; it reports `termux:false`, so it is not physical Termux validation.

The full `npm test` aggregate was attempted but did **not** pass: it surfaced failures in four loop-guard assertions (`tests/agent.test.mjs` returned status `Thinking` instead of the expected loop-guard status), the `/auto` CLI E2E assertion (`before\n` remained instead of `after\n`), and the Phase 13F context accounting assertion (`191` vs expected `211`). The aggregate then stalled and was terminated at the 600-second timeout while reporting test 230, without a final TAP summary. The loop-guard and Phase 13F failures were reproduced in an isolated run (**24/29 pass, 5 fail**). These failures are not counted as Phase 14H passes and need separate triage before the overall Phase 14 gate.

Still open for 14H: supplied JSONL replay and comparative compaction measurements, large-repository stress/warm-index reuse, compaction summary/threshold audit, provider tokenizer/estimation drift, restart/subagent nested-instruction/skill edge cases, and physical Termux/Android memory and latency checks. Phase 14H remains **IN PROGRESS**; 14I has not started.

Detailed report: `docs/phases/PHASE14H-CONTEXT-MEMORY-INSTRUCTION-LOADING.md`. Upstream research: `docs/research/PHASE14H-CONTEXT-MEMORY-UPSTREAM-ADAPTATION.md`.


## 2026-11-05 — Phase 14H durable session replay and compaction summary correction

Added `tools/phase14h-session-replay.mjs`, which replays supplied JSONL traces through the existing `SessionStore` projection without executing historical tools or calling a provider. The 759-event/50-compaction trace has 102/102 tool-call/result pairs intact, 19 repeated exact exploration calls across compaction epochs, and 0 provider-usage records. Its compaction footprint had p50 7,419 and p95 7,550 estimated tokens against a 7,792-token usable budget. The 415-event companion trace was analyzed separately but is not a controlled clean-equivalent workload.

A one-pass current-compactor counterfactual reduced the 759-event reconstructed message projection from 28,684 to 4,382 estimated tokens and retained seven complete tool-call/result pairs. This does not demonstrate a lower incremental compaction count or latency. The replay exposed that the fitted summary omitted `## Work State` and `## Todo` headings; `src/agent/compaction.ts` now preserves all required structural headings and a regression test asserts this under a constrained budget.

Verification in this slice: TypeScript build PASS; new replay/summary tests **3/3 PASS**. A full 14H focused gate, package checks, and the repository-wide suite remain to be run after this slice. Phase 14H remains IN PROGRESS; the controlled replay, provider usage reconciliation, large-repository stress, full regression gate, and physical Termux verification remain open.


## 2026-11-05 — Phase 14H multi-cycle, repository-scale, and regression gate continuation

Corrected the summary-fitting implementation based on repeated-compaction coverage: section priority now applies to content rather than detaching bullets from their headings, selected content returns in original order, repeated facts are deduplicated, and the newest completed/blocked evidence is preferred under a tight summary budget. A four-cycle synthetic regression passes while checking the active objective, requirement, decision, relevant paths, active Todo ID, verification evidence, structural skeleton, token budget, and complete tool call/result units.

Added a 1,000-module TypeScript repository fixture (1,002 indexed paths). It passes dependency graph extraction, focused symbol/file prioritization, bounded 64K-token/800-path map rendering, and cold/warm index checks. The warm pass reports 1,002 cache hits and zero misses. This is host-side fixture evidence only, not proof of million-token model context or physical Termux resource behavior.

The supplied JSONL replay was rerun with the built code. The 759-event trace records 50 full compactions, 102/102 tool-call/result pairs, 19 repeated exploration calls across compaction epochs, and no provider usage telemetry. Current one-pass counterfactual: 28,684 → 4,205 estimated message tokens with 10 messages retained and no orphaned retained call. The 415-event companion one-pass check is 25,188 → 4,475. These are not controlled A/B or provider replay measurements.

Verification: TypeScript build PASS; focused Phase 14H/context/agent/E2E suite **180/180 PASS**; complete repository suite **704/704 PASS** using `node --test --test-concurrency=4 tests/*.test.mjs`. The package's serialized `npm test` runner (`--test-concurrency=1`) still stalled after reporting test 258 during a 15-minute run, without a final TAP result. This runner behavior remains an open engineering issue even though the complete parallel test run is green. Package/release checks and physical Android validation are recorded separately in the final phase report.

Phase 14H remains IN PROGRESS. Remaining acceptance work: clean-equivalent deterministic replay, provider tokenizer/usage drift, full multimodal/provider overhead accounting, staged pruning, expanded large-workspace and near-budget tests, nested instruction/subagent restart cases, serialized runner diagnosis, and physical Termux memory/latency verification. Phase 14I has not started.


## 2026-11-05 — Phase 14H provider usage normalization and retry telemetry isolation

Inspected the current OpenCode `packages/ai/src/protocols/openai-chat.ts` usage mapper and adapted its standard Chat usage fields, provider cache aliases, nested reasoning/cache details, and choice-level usage fallback in TermAgent's existing OpenAI-compatible adapter. Also compared the supplied OpenClaude 0.31.0 `LocalAgentTask` and token utility behavior for Anthropic's separate uncached-input/cache-read/cache-write reporting. Verified Gemini usage semantics against Google's `UsageMetadata` reference: effective prompt includes cached content, candidate and thought tokens are output, and cached prompt count is a subset.

TermAgent now normalizes usage for OpenAI-compatible, Gemini, and Anthropic adapters without counting cache subsets twice. `/context` surfaces the most recent provider report, local input estimate and drift, and cache/reasoning breakdown. The telemetry is deliberately process-local at this stage. Fixed retry isolation so provider usage captured by a failed stream attempt cannot leak into the report for a subsequent retry. Added a regression where the first attempt emits inflated usage and fails, and the retry succeeds without usage; the resulting report is correctly marked estimated instead of reusing the failed attempt's figures.

Validation in this slice: `npm run build` PASS; focused provider/context tests **24/24 PASS**. The full four-worker suite has now been rerun with the expanded inventory: **707/707 PASS** in 28.9 seconds. The serial aggregate rerun still did not produce a final TAP result before the execution limit; its latest visible TAP event was test 285 while the checkpoint test file was active. That file passes 8/8 in isolation, so no individual assertion has been identified as the cause. The serial aggregate runner remains slow/unresolved; the last diagnostic reached test 263 while the `phase13l-missing-capabilities` file, which passes on its own, was active. No single test has yet been confirmed as the serial blocker.

This remains an incomplete 14H sub-gate: tokenizer accuracy, multimodal and provider framing/tool-use accounting, durable usage history, clean-equivalent provider replay, staged pruning, broader restart/subagent checks, and physical Termux validation are still outstanding.


Final verification refresh for this continuation: `npm run build` PASS; `node --test --test-concurrency=4 tests/*.test.mjs` **707/707 PASS** (28.9 seconds); `node scripts/verify-dist.mjs` PASS; `npm pack --dry-run` PASS (323 package files, 488.7 kB tarball); Android ARMv7 and ARM64 release bundles regenerated with the latest source. The serial runner did not reach a final summary within this environment's execution limit; the last emitted TAP event was #285 and the active checkpoint test file passes independently. No physical Android or Termux claim is made.

Correction to the historical Phase 14H test count above: the 704/704 result predates the final provider-usage and retry-isolation regression cases. The current test inventory is **707/707 PASS** with four workers (not 704). The serialized runner's latest attempt did not produce a final TAP summary within the execution limit; its final visible test was #285. The active checkpoint test file passes 8/8 when isolated, so the serial aggregate issue remains unlocalized.


## 2026-11-06 — Phase 14H provider usage and context occupancy reconciliation

Continued provider usage research from the remaining 14H gaps. Inspected OpenCode's current OpenAI Chat usage mapper, Anthropic Messages usage/iteration mapper, and Claude-agent per-message usage tracker at revision `324c89dd63854eb7e0132733645f7a46ef5a71e8`. Verified Gemini `UsageMetadata.totalTokenCount` semantics against Google's current REST reference: the total includes prompt, candidate, tool-use-prompt, and thoughts tokens, while cached content is a subset of prompt tokens.

Updated the existing Anthropic adapter to deep-merge `message_start` and final `message_delta` usage snapshots, preserve final cache/input details, sum beta per-iteration billing usage, and report the final iteration's context occupancy separately. Updated the existing Gemini adapter to include tool-use prompt tokens on the input side and retain supplied prompt/cache/candidate/tool-use modality details. Extended the existing `ProviderUsage` contract and `/context` live report with optional final-request occupancy, tool-use prompt count, and modality details. Context meter and drift calculations now use final-request context occupancy when an adapter can provide it.

Regression coverage added for final Anthropic stream usage, Anthropic iteration totals versus final context occupancy, and Gemini tool-use/modality reporting. Focused run: `node --test tests/phase13n-f-provider-reliability.test.mjs tests/phase14h-context-continuity.test.mjs` — **28/28 PASS** after `tsc -p tsconfig.json`.

Remaining: provider-native tokenizers, exact non-text payload and framing overhead, durable usage history, controlled provider-backed replay, serial runner diagnosis, broader restart/subagent tests, and physical Termux validation. Phase 14H remains IN PROGRESS; Phase 14I has not started.


Final verification refresh for the 2026-11-06 provider-usage continuation: `tsc -p tsconfig.json` PASS; focused provider/context tests **28/28 PASS**; complete repository suite `node --test --test-concurrency=4 tests/*.test.mjs` **711/711 PASS** on the final rerun (32.8 seconds). The first complete run had one transient worker exit-state assertion; `phase13i-tasks.test.mjs` passed 11/11 in isolation and the full rerun was green. `node scripts/verify-dist.mjs` PASS; `npm pack --dry-run` PASS (323 files, 490.1 kB tarball); Android ARMv7 and ARM64 release bundles regenerated. A bounded serial `npm test` attempt did not finish within 420 seconds and emitted no failing assertion before termination; it is not marked as either a passing or failing complete run. No physical Android/Termux validation was performed.


## 2026-11-06 — Phase 14H selective staged micro-pruning

Inspected OpenClaude 0.31.0 `apiMicrocompact.ts` and OpenCode `session/compaction.ts` at `324c89dd63854eb7e0132733645f7a46ef5a71e8`. Adapted the selective clear-tool-result principle to TermAgent's existing `microPruneToolResults()` rather than adding a separate compaction path. TermAgent now prunes only old results from registry-declared read-only tools (`risk: read` and `readOnly: true`) that have a valid durable ToolOutputStore reference and a completed successful lifecycle. Recent turns, shell/write results, missing-reference results, failures, deferred/interrupted results and previously pruned markers remain intact. The marker preserves tool name, call ID and full-output reference. The stored output and durable session log are untouched; only the prompt projection changes. Pruning is idempotent across repeated passes.

Regression tests added for the archived read-only happy path, recent paired results, shell/write and unarchived-output protection, failed lifecycle protection, and idempotence. Build PASS; focused run `tests/phase13h-compaction-context.test.mjs`, `tests/phase14h-context-continuity.test.mjs`, and `tests/phase13n-f-provider-reliability.test.mjs` passed **43/43**. The full repository suite, release artifact verification, package dry-run, Android bundle generation and physical Termux checks remain to be refreshed after this change. Phase 14H remains IN PROGRESS; Phase 14I has not started.


Final verification refresh for the selective staged micro-pruning slice: TypeScript build PASS; focused context/compaction/provider gate **43/43 PASS**; full parallel repository suite **713/713 PASS** with four workers (29.1 seconds); `node scripts/verify-dist.mjs` PASS; `npm pack --dry-run` PASS (323 files, 490.7 kB package); Android ARMv7/ARM64 bundle generation PASS; device smoke PASS on Linux x64 only (`termux:false`). The serialized package test command remains unvalidated end-to-end; this slice also had a bounded two-worker run time out after test 485 without an emitted assertion failure. No physical Android/Termux validation was performed. Phase 14H remains IN PROGRESS.


## 2026-11-06 — Phase 14H durable provider usage history

Connected the existing `ProviderUsage` normalization and `SessionStore` append-only event log. Each completed provider round now appends a typed durable `session.provider.usage` event containing a bounded, secret-free report with request/context occupancy, cache/reasoning/tool-use/modality breakdowns, estimator drift, context-window provenance, provider/model labels, and turn/round identity. The durable event is intentionally not a conversation message and does not enter future model context.

Added a strict report normalizer: required token fields must be finite and non-negative; counts and labels are bounded; modality groups and entries are allowlisted/capped; unsupported keys/groups and invalid values are dropped. `/context` restores the newest valid usage report when the application starts on a resumed session, when `/resume` selects a session, and whenever `/fork` switches to the child session’s own event history (a child without a usage event correctly reports none). A telemetry event write failure is non-fatal to the provider turn and is surfaced as a status warning.

Tests verify durable kind/category, event persistence/reload, no message projection pollution, configured API-key exclusion, modality sanitation, malformed-latest fallback and report restoration. `npm run build`: PASS. Focused Phase 14H continuity test file: **14/14 PASS**. Full repository gate, dist verification, package/release checks are being refreshed after this slice. Phase 14H remains IN PROGRESS; native tokenizers, exact multimodal/framing costs, aggregate usage analytics, controlled provider replay, serial runner diagnosis and physical Termux checks remain open.


Final verification refresh for durable provider usage history — 2026-11-06: TypeScript build PASS; Phase 14H context-continuity suite **14/14 PASS**; complete parallel repository suite `node --test --test-concurrency=4 tests/*.test.mjs` **714/714 PASS** on a clean rerun in 29.6 seconds. An earlier full rerun had one transient failure that did not reproduce on the next complete run. `node scripts/verify-dist.mjs` PASS; `npm pack --dry-run` PASS (323 files; 492.1 kB); Android ARMv7/ARM64 bundle generation PASS; device smoke PASS as Linux x64 rehearsal only (`termux:false`). No physical Android/Termux validation was performed. The serialized `npm test` runner remains unresolved and no full serial result is claimed. Phase 14H remains IN PROGRESS.


Final rerun after tightening usage-report input bounds — 2026-11-06: context normalizer now caps modality enumeration work (at most 64 inspected keys per group and 12 accepted entries), strips control characters from display identifiers, requires a positive context window, and bounds timestamps to the JavaScript Date range. Context-continuity suite **14/14 PASS**. Complete four-worker repository suite **714/714 PASS** (29.2 seconds). A previous attempt failed one Phase 13I real-worker assertion (`failed` rather than expected `exited`); `tests/phase13i-tasks.test.mjs` passed 11/11 independently, and the subsequent full suite passed. Build PASS; distribution verification PASS; package dry-run PASS (323 files, 492.2 kB); ARMv7/ARM64 bundle generation PASS. Device smoke remains Linux x64 only (`termux:false`).

## 2026-11-09 — Phase 14H deterministic controlled replay

Added `tools/phase14h-controlled-replay.mjs` and `docs/examples/phase14h-controlled-replay.example.json`. The harness replays the same canonical, ordered request workload twice: the former message/schema-only compaction accounting and the current complete request-footprint accounting. It fingerprints route, schemas, ordered messages/tool outcomes, additional request overhead, and workspace snapshot identifier, then reports compaction counts, budget-overflow requests, request-size estimates, removed messages, and tool-call/result integrity.

The synthetic 14-request fixture yielded 5 compactions / 2 requests still above the estimated usable budget / 17,545 peak tokens for the legacy calculation versus 6 compactions / 0 over-budget requests / 13,668 peak tokens for the request-footprint-aware calculation. This is useful deterministic policy evidence, but it is not a provider-backed A/B experiment and does not validate tokenization, true cost, latency, or Android memory. The 759-event and 415-event historical JSONL sources are not included in this archive as raw logs; they must not be described as having been used by this new controlled harness.

Upstream review: OpenCode's current session compaction implementation keeps the recently used conversation beside a structured summary and treats estimate/overflow recovery as part of its compaction policy; the supplied OpenClaude source adds conservative summary output reservation and a consecutive-failure cooldown circuit breaker. TermAgent retains its own `accountContext`, `ContextBudget`, `compactMessages`, and durable checkpoint contracts; this continuation adds only a developer replay harness and does not fork the runtime compactor. See `docs/research/PHASE14H-REPLAY-ANALYSIS.md`.

Focused tests: `tests/phase14h-controlled-replay.test.mjs` — 3/3 PASS. Build PASS. Full suite, distribution/package checks, and final archive verification are pending for this continuation. Phase 14H remains IN PROGRESS; no physical Termux validation is claimed.

Final verification refresh for the 2026-11-09 controlled-replay continuation: focused Phase 14H continuity/replay suite **23/23 PASS**; full repository suite **719/719 PASS** with four workers (28.4 seconds) and **719/719 PASS** serially (95.6 seconds); `npm run build` PASS; `node scripts/verify-dist.mjs` PASS; `npm pack --dry-run` PASS (323 package files); device smoke PASS only as Linux x64 rehearsal (`termux:false`). The earlier serial invocation that stopped after test 234 had no TAP summary and is superseded by the completed 719/719 serial rerun. No physical Android/Termux validation was performed. Phase 14H remains IN PROGRESS because this offline synthetic policy replay is not a clean-equivalent provider-backed replay and provider-native tokenizer/framing costs, large-window/device-memory scaling, richer subagent conflict/restart coverage, and Termux validation remain open.


## 2026-11-11 — Phase 14H bounded provider context-overflow recovery

Resumed the Phase 14H context-overflow gap using the current OpenClaude implementation as the reference. Inspected `src/services/compact/autoCompact.ts` for the explicit `context-overflow` force reason, summary headroom policy and retry-storm protection, plus `src/services/compact/compact.ts` for bounded prompt-too-long recovery. Also rechecked OpenCode's measured/estimated compaction anchor in `packages/core/src/session/compaction.ts`. TermAgent keeps its existing `ProviderHttpError`, `Agent.run()` retry flow, `maybeCompact()`, `compactMessages()` and durable event store; no parallel recovery subsystem was added.

Added `isProviderContextOverflowError()` for explicit context-limit failures on HTTP 400/413/422. In `Agent.run()`, the first such failure forces one compaction toward 72% of usable context, records `provider-context-overflow` start/completion events, and retries once with the compacted history. A second rejection is surfaced; auth/rate-limit/unrelated errors and cancellation do not enter the recovery path. Forced compaction also applies the smaller target to safe micro-prune completion checks.

Regression tests cover common context-overflow signatures, rejection of unrelated/ambiguous errors, and an end-to-end mock provider that rejects its first request then succeeds after compaction. Focused Phase 14H context + provider-overflow tests: **23/23 PASS**; TypeScript build and `scripts/verify-dist.mjs` PASS. Full repository suite, package dry-run, source-hygiene checks and archive generation remain pending. No live-provider or physical Termux validation is claimed. Phase 14H remains IN PROGRESS; Phase 14I has not started.

## 2026-11-14 — Phase 14I reconnect snapshot reconciliation

Resumed Phase 14I from the verified `1.18.0` source archive. First re-read the current Phase 14I TODO/report and inspected the existing client SSE reconnect loop, canonical `/snapshot` path, durable interaction projection, and ordered live transcript reducers. The archive already contained Phase 14I-I's 45-second session/task SSE idle watchdog and deterministic two-client disconnect/daemon-restart replay test; this continuation did not duplicate that transport work.

Upstream research: inspected OpenCode's current `packages/client/src/solid/connection.ts` and `packages/client/test/solid-connection.test.ts` for request-scoped stream abort, idle liveness, keepalive handling, reconnect and foreground/network resync. Reviewed OpenClaude's `src/hooks/useRemoteSession.ts` for remote stream projection and permission callbacks, and OpenCode issue #13947 for the state-drift class caused by reconnects without a canonical refresh. Adapted the missing piece to TermAgent's existing architecture: after the Web View receives a reconnect `ready` frame, it now awaits `refreshCurrent()` (the existing authoritative snapshot and panel refresh) before clearing `connectionLost` and reporting full recovery. If the snapshot refresh fails, the UI distinguishes transport recovery from incomplete session reconciliation. SessionStore JSONL remains authoritative; no new event bus, session store, permission manager, dependency, or parallel transport was introduced.

Added a regression asserting the snapshot refresh occurs before the recovery state is cleared. Phase 14I focused suite: **94/94 PASS**. Complete repository inventory: **838/838 tests PASS across all 99 test files**, executed in bounded batches because the single aggregate invocation exceeded this environment's command window; the timed-out aggregate attempt emitted no failing assertion. `npm run build` PASS; `node --check web/app/app.js` PASS; `node scripts/verify-dist.mjs` PASS; `npm pack --dry-run` PASS (333 files; 530,220 bytes packed); `node dist/index.js --version` reports `1.18.0`.

This is deterministic integration/source-contract coverage, not a real rendered-browser or provider-backed dual-client E2E. Still open: actual active provider turn with terminal and browser attached, permission/question resolution from either client during that turn, rendered DOM/reducer parity, daemon restart during live provider generation, mobile background/network handoff, slow SSE consumer/fan-out stress, long JSONL and real Termux lock contention, `/doctor` lock diagnostics, and physical Termux/Brave validation. Phase 14I remains IN PROGRESS. Phase 14H remains separately IN PROGRESS; this work does not accept or close it.


# 2026-11-14 — Phase 14I-K live Agent multi-client acceptance

Added `tests/phase14i-live-agent-multiclient.test.mjs` to close the host-side active-turn acceptance gap. The test constructs the actual `createRuntime()` composition, authenticated HTTP server, SessionStore, SessionEventBus, Agent, ToolRegistry and PermissionGate. Two independent TermAgentClient peers attach before a deterministic provider stream begins. The real Agent loop then requests a permission-gated write, asks an interactive question, and produces final text. The browser peer grants the permission; the terminal peer disconnects after its last delivered cursor, reconnects and replays the durable resolution and tool lifecycle, then answers the pending question. The browser observes the question resolution. The test checks the same stable tool call ID in prompt `tool_start`/`tool_end`, `pending → running → completed` durable lifecycle order, contiguous exactly-once event sequences for each peer, one tool execution, matching final snapshots, and no pending interactions. The test passed 1/1 and then passed three consecutive reruns.

Upstream review: OpenCode `packages/client/src/solid/connection.ts` (Git blob `01e6b75b28c1c84d705c74b5f5f31063cc03d6c0`), `packages/client/test/solid-connection.test.ts` (blob `60219ed73ea3339cb461dad379fc35c577d4443e`), and `packages/core/src/bus.ts` (blob `42247d2768cebab03cf9408c7acb3d19a9a4081d`); supplied OpenClaude 0.31.0 `src/hooks/useRemoteSession.ts` and `src/remote/RemoteSessionManager.ts`. Adapted their liveness, session-scoped projection and durable-replay concepts to TermAgent's existing HTTP/SSE, daemon-owned interactions and JSONL authority; no production event store, permission manager, session manager or transport was added. Full rationale: `docs/research/PHASE14I-K-UPSTREAM-LIVE-SESSION-ADAPTATION.md`.

Focused serial acceptance group (Phase 14I + Phase 14C SDK + Phase 14D Web View + child-provider credential handoff): **114/114 PASS**. `npm run build`: PASS; `node scripts/verify-dist.mjs`: PASS; `node --check web/app/*.js`: PASS; `node dist/index.js --version`: `1.18.0`; `npm pack --dry-run --json`: PASS (333 files; 530,576 bytes packed; 2,302,633 bytes unpacked). The integration uses a deterministic in-process provider stream; it exercises the real Agent/runtime and HTTP/SSE clients, not a live external provider or rendered browser DOM. The fresh complete four-worker repository suite passed **843/843 across all 101 test files** in 31.3 seconds, with zero failures or skips; this supersedes the earlier 841/842 attempt that had one transient plugin-hook `EPIPE`. Physical Termux/Android/Brave validation was not performed.

Phase 14I remains IN PROGRESS. Remaining: live external-provider multi-client run; rendered browser DOM/reducer parity; daemon restart during provider generation; real TCP sustained slow-reader/fan-out testing; large JSONL/lock contention and `/doctor` diagnostics; physical Termux network/background validation. Phase 14H remains separately IN PROGRESS. Phase 14J research has since been opened as stage 14J-0; implementation remains unstarted.


# 2026-11-14 — Phase 14J-0 upstream research and gap analysis

Opened Phase 14J as a research-first stage. Audited the latest 1.18.0 Phase 14I-K source across provider contracts/adapters, profile persistence, selection/routing, context limits, usage accounting, child-worker credential handoff, terminal provider manager, authenticated server API and Web View-facing model projection. Inspected OpenCode source at `b659188ac8238bc1ef4f39cc41437aea0e250637` (provider/model/integration/credential services, provider packages, custom provider overlays and connect state machine), the supplied OpenClaude 0.31.0 archive (descriptor registry, transport/capability metadata, route metadata, validation, model discovery, secret redaction and storage implementations), and LaudaCode's provider CLI/workflow as the Termux UX reference.

Research finding: TermAgent already has useful working foundations—OpenAI-compatible Chat Completions, native Anthropic and Gemini adapters, profile CRUD, role/smart routing, bounded fallback, model limit provenance, provider usage normalization, and a safe child-task credential pipe. The most important gaps are implicit catch-all adapter selection, conflation of provider and protocol identity, lack of a separate integration/account credential model, no independent model catalog/discovery, no full immutable route object, and no daemon-owned provider mutation APIs for Web View parity. The report also documents compatibility/migration and Termux storage constraints, the target architecture, staged 14J-A through 14J-H proposal, and conformance/security/device acceptance matrix.

Created `docs/research/PHASE14J-UPSTREAM-RESEARCH-AND-GAP-ANALYSIS.md` and linked it from `TODO.md`. No production code or runtime dependencies were changed; no implementation phase has started. 14J-0 is complete. Recommended next increment: 14J-A provider descriptor contract and strict adapter registry, preserving existing adapter behavior and legacy profile mappings. Phase 14H and remaining Phase 14I validation remain open in parallel.


# 2026-11-14 — Phase 14J-A provider descriptor contract and strict adapter registry

Resumed from the 14J-0 upstream research baseline. Re-read the provider gap analysis, current Phase 14J requirements, repository instructions, and the current provider/profile/selection/router/child-worker code. Implemented the first provider-platform increment without replacing the existing adapter classes or changing runtime dependencies.

Added `src/providers/descriptors.ts` for explicit provider, vendor, gateway, adapter, protocol, auth-method, account-reference, capability and provenance contracts. Replaced the catch-all selection in `src/providers/registry.ts` with separate adapter and provider-descriptor registries. The three existing adapters remain registered with explicit Chat Completions, Anthropic Messages and Gemini Native protocol IDs. Runtime registration validates IDs, factories, capability values, descriptor kind, adapter reference, protocol match, vendor/gateway IDs and declared auth methods. Unknown non-empty provider/adapter selections now raise `ERR_UNSUPPORTED_PROVIDER_ADAPTER`; omitted selectors retain the existing default for backward compatibility.

Extended `ProviderConfig` and `ProviderProfile` with optional metadata, updated the terminal provider picker to derive built-in choices/default endpoints from descriptors, and hardened profile editing so hidden profile options/limits/headers/provenance and credentials are not dropped. Descriptor switching resets stale vendor identity. Child task route equivalence now considers descriptor/adapter/protocol, provider identity, auth/account/credential references, endpoint/model, route settings, headers, extra options and capabilities while keeping raw credential material out of task persistence.

Focused regression passes **29/29** across the new 14J-A registry tests, existing provider adapters, profile manager, routing and 14I child credential handoff. The full repository test inventory passes **856/856 across all 102 test files** in five bounded batches. One concurrency-sensitive lock test emitted an `ELOCKED` unhandled rejection in the first batch run; it passed alone (**27/27**) and the full first batch passed on rerun (**162/162**). The aggregate all-files invocation exceeded the command window without a TAP summary, so the complete inventory was verified in bounded batches. `npm run build`, `scripts/verify-dist.mjs`, all Web View JS syntax checks, CLI version, and `npm pack --dry-run` passed (335 package files; 535,402 bytes packed; 2,322,309 bytes unpacked). Source-hygiene scan found no `.env`, log, temporary, package tarball, auth database or session-log artifacts. The extracted ZIP passed CLI version and release-artifact verification. The updated source archive is `TermAgent-1.18.0-Phase14J-A-Provider-Descriptor-Registry-2026-11-14.zip`. This 14J-A source has not been installed or tested on Termux; the user's physical-device test covered the prior 14I-K build. Phase 14J is not complete, and Phase 14H plus remaining Phase 14I acceptance items remain open.


# 2026-11-15 — Phase 14J-B protocol adapter contract and conformance harness

Resumed from the Phase 14J-A provider descriptor registry. Re-read `AGENTS.md`, the current 14J roadmap and research report, then inspected OpenCode source snapshot `b659188ac8238bc1ef4f39cc41437aea0e250637` (`packages/ai/src/route/client.ts`, protocol modules for OpenAI Chat and Anthropic Messages, provider error classification, adapter tests and recorded-test runner) and the supplied OpenClaude 0.31.0 descriptor/registry sources. Adapted OpenCode's explicit protocol serializer/framing/normalized event boundary and deterministic conformance tests, plus OpenClaude's explicit API-format declarations. Kept TermAgent's native `fetch`/SSE implementation, ProviderRouter/Agent retry ownership and Node-only dependency profile; no external runtime/package stack was added.

Added `PROVIDER_ADAPTER_CONTRACT_VERSION = 1`, a required `contractVersion` on factory-created `ProviderAdapter` instances, and explicit adapter identity/protocol. The registry now validates factory result identity, contract version, protocol, model and stream methods, then applies `src/providers/contract.ts` to validate normalized stream events, usage/token counts, mandatory terminal `done`, no events after terminal, and cancellation behavior. Deterministic contract violations fail with `PROVIDER_ADAPTER_CONTRACT` and are not treated as transient Agent retry candidates. Existing `Provider` remains the base interface for non-registry test doubles.

Tightened the existing adapters only where protocol lifecycle correctness required it: OpenAI Chat preserves finish reason, waits for `[DONE]` before successful terminal completion and retains usage-only trailing chunks; Anthropic Messages exits after `message_delta.stop_reason`; Gemini Native exits after candidate `finishReason` and uses per-stream monotonic function-call IDs. Added offline fragmented-CRLF/SSE harness and conformance coverage for the three adapters: native URL/headers/body, system/tool serialization, text/reasoning, tool-call argument accumulation, usage/cache/modality normalization, terminal lifecycle, HTTP status/Retry-After, cancellation, bad custom events, missing `done`, post-terminal events, and invalid native count results.

The stricter `[DONE]` requirement surfaced unrealistic OpenAI mock servers in the existing HTTP/CLI integration tests. Updated those fixtures to emit the actual Chat Completions terminal frame instead of weakening the runtime contract. Focused provider/registry/adapter group: **51/51 PASS**. Full repository suite: **870/870 PASS across 103 test files**, four workers, 31.8 seconds, zero failures/skips/cancellations. `npm run build`, `scripts/verify-dist.mjs`, every Web View JavaScript syntax check, CLI version check and package dry-run passed. Package dry-run: 337 files, 539,156 bytes packed, 2,336,962 bytes unpacked. No new dependencies.

Created `docs/protocol/PROVIDER-ADAPTER-CONTRACT.md`, `docs/phases/PHASE14J-B-PROTOCOL-ADAPTER-CONTRACT-AND-CONFORMANCE.md`, and updated `TODO.md` and `ARCHITECTURE.md`. Phase 14J-B is host-verified; physical Termux/Android testing of this new archive remains pending. Phase 14J-A device validation, Phase 14H and the remaining Phase 14I acceptance gates remain open. No later Phase 14J stage was started.


# 2026-11-15 — Phase 14J-C immutable provider route resolution and task propagation

Resumed from the verified Phase 14J-B source. Re-read `AGENTS.md`, `docs/REPO-STRUCTURE.md`, `ARCHITECTURE.md`, the Phase 14J roadmap/research report and the current provider/router/task/worker code. Inspected OpenCode at `b659188ac8238bc1ef4f39cc41437aea0e250637`, especially `packages/core/src/model-resolver.ts`, `provider.ts`, `model.ts`, `integration.ts` and `credential.ts`; inspected the supplied OpenClaude 0.31.0 `src/services/api/agentRouting.ts`, route metadata, and provider descriptor/config modules. Adapted their separation of resolved model/route identity, protocol/provider identity, capability/limit metadata and credential references. Kept TermAgent's existing ProviderRouter, TaskManager, task JSON, detached worker, and FD 3 credential handoff; no new runtime dependency or parallel runtime subsystem was introduced.

Added `src/providers/route.ts` with a versioned immutable `ProviderRouteSnapshot`, canonical SHA-256 identity, deep-frozen metadata, schema checks and tamper/integrity validation. The snapshot binds provider/vendor/gateway and descriptor identity, adapter/protocol, endpoint, model/variant, account and credential references, capability and limit provenance, and selected generation settings. It intentionally excludes raw API keys, environment values/names, custom headers and arbitrary `extra` payloads. `ProviderRouter.select(role)` now returns a frozen config copy plus the corresponding route snapshot. `childProviderSnapshot()` reuses the selected `subagent` route. Child specialist/task, parallel and background launch paths pass the same route snapshot into `TaskManager`; the durable task record stores it, duplicate launch identity includes its fingerprint, and resume requires the same route. Legacy task records and direct TaskManager callers retain compatible config-derived route identity. Worker startup validates snapshot integrity and exact instantiated adapter/protocol/endpoint/model agreement before creating the child Agent. Public task/event projections do not expose the snapshot. Memory-only secrets continue to travel exclusively through the existing one-shot inherited FD 3 channel.

Added `tests/phase14j-c-immutable-provider-route.test.mjs` for route immutability and secret exclusion, stable identity across credential rotation, identity changes for model/account/capability/endpoint, subagent-role selection, tamper/mismatch rejection, and durable TaskManager persistence. Existing 14I credential/parent orchestration tests caught a compatibility issue in duplicate-launch fingerprinting when older TaskManager callers had no explicit snapshot; the manager now derives the same route fingerprint from its safe provider config, and the regression passes.

Focused provider/route/credential group: **48/48 PASS**. Phase 14I parent orchestration plus 14J-C route group: **15/15 PASS**. Complete repository inventory: **875/875 PASS across 104 test files**, verified in bounded batches (the lock/SSE-heavy fourth batch was serial after a parallel batch exceeded the execution window). `npm run build`, `scripts/verify-dist.mjs`, every `web/app/*.js` syntax check, CLI version, and package dry-run all pass. Package dry-run: 339 files; 541,695 bytes packed; 2,349,058 bytes unpacked. `package.json` remains at zero dependencies and zero devDependencies. Physical Termux/Android validation has not been performed. The route-snapshot/task-propagation substage is host-verified, but Phase 14J-C acceptance remains open: the canonical resolver must still be applied to every parent request-selection path, with in-flight route pinning and parent-turn diagnostics. Later 14J stages have not started. Phase 14H and the remaining Phase 14I acceptance gates remain open.

# 2026-11-15 — Phase 14J-C canonical parent route resolver and architecture review

Continued Phase 14J-C from the delivered immutable-route/task-propagation baseline. Audited the daemon and standalone terminal request paths against OpenCode's `packages/core/src/model-resolver.ts` and OpenClaude's `src/services/api/agentRouting.ts`, preserving TermAgent's ProviderRouter, existing config/profile resolution, Agent loop, task runtime and FD 3 credential handoff rather than introducing another resolver subsystem.

The review found that route snapshots existed for child work, but not every parent request used one canonical per-run execution. In particular, standalone REPL prompts could bypass the daemon's route resolution; custom agent/command model overrides could be ignored or accidentally interpreted as profile names; mutable shared router state could influence an in-flight turn; and invalid configured role/smart/fallback targets could silently degrade. It also found that nested metadata freezing did not cover array members, URL validation permitted credential-bearing user-info/query parameters, and router identity projections could expose the internal `router` name rather than the concrete provider.

Added `src/providers/authority.ts` as the shared configuration-to-router composition used by `src/server/runtime.ts` and `src/cli/repl.ts`. Updated `src/providers/selection.ts` with consistent profile/model-target resolution and fail-closed `requireProviderTarget()`. Both runtime entrypoints now resolve explicit custom-agent/custom-command targets, role routes, eligible smart-routing targets, defaults and configured fallback candidates through the same authority. Every parent prompt receives a per-run `ProviderExecution` before context sizing and Agent execution. The run pins its selected route while tracking the actual fallback candidate. The CLI routes normal prompts, skills, custom commands/agents and `/auto` through the same resolver; custom command model overrides take precedence over custom-agent overrides. Daemon and CLI provider/profile changes rebuild the authority from the updated config.

Tightened `src/providers/router.ts` and `src/providers/route.ts`: route snapshots and nested arrays/objects are deeply frozen; credential-bearing endpoint URL components are rejected; deduplication uses canonical route identity; runtime adapter config references are frozen for the life of the run; public router identity reflects the selected concrete provider; disabled smart routing creates no synthetic decision. Child launches inherit the parent turn's concrete execution route rather than globally reselecting a subagent route. Parent `provider.turn` diagnostics record provider/adapter/protocol/model/role/plan/source/fallback information without credential values. Added shared-authority, route pinning, adapter config immutability, endpoint security, parent diagnostics and disabled-smart-routing regressions. Added daemon integration tests proving a custom-agent override reaches the configured endpoint/model and invalid target fails before dispatch.

Focused 14J-C/CLI/14I-task/provider regression group: **123/123 PASS** across 14 test files at concurrency 2. Complete repository inventory excluding `tests/plugin-components-phase5.test.mjs`: **874/874 PASS** across 104 files at concurrency 4. The excluded plugin component/hooks suite passed independently: **12/12 PASS**. That subprocess test intermittently emits `write EPIPE` when run concurrently with other test files, so the repository-wide result is reported as two verified runs rather than a single all-files aggregate. `npm run build`, `scripts/verify-dist.mjs`, Web View JS syntax checks, CLI version check and package dry-run passed. Package dry-run: 341 files, 545,099 packed bytes, 2,363,931 unpacked bytes. No runtime dependency was added; `package.json` remains dependency-free.

Phase 14J-C canonical host implementation is complete; phase acceptance remains open for physical Termux/Android validation. Phase 14H and remaining Phase 14I gates remain open. No Phase 14J-D work has begun.


# 2026-11-16 — Phase 14J-C2 fresh-extraction verification and release preparation

Resumed from the delivered Phase 14J-C2 verified-release archive and extracted it into a clean working directory. Added the root `RESUME.md` checkpoint with its single required status line. No feature implementation was restarted and no Phase 14J-D work was begun.

Fresh-extraction focused route/parent integration tests passed **16/16**. The complete 105-file repository test inventory passed **886/886** with zero failures, skips or cancellations in four bounded batches (238, 226, 231 and 191 tests); the aggregate invocation exceeded the command window, so bounded batches were used without omitting test files. `npm run build` passed on Node.js `v22.16.0` / Linux x86_64; `node scripts/verify-dist.mjs` passed; all 7 `web/app/*.js` files passed `node --check`; the CLI reports `1.18.0`; and `npm pack --dry-run --json` passed (341 files, 545,099 packed bytes, 2,363,931 unpacked bytes). `TERMAGENT_ALLOW_NON_ANDROID=1 npm run device:smoke` passed only as a Linux x64 rehearsal (`termux:false`, zero native addons). `package.json` remains at zero dependencies and the source-hygiene scan found no matching credential/runtime artifacts. `npm run release:build -- android-armv7 android-arm64` generated verified Android target bundles: ARMv7 SHA-256 `ab5e2392273a5c941f23de1836fc4b079f2180632a59f390825257f5164f8562`; ARM64 SHA-256 `4408762e4dc4a9f0a554773daaf9f9e6f1b51ec28d201be8751602cbb98ac316`. These are JavaScript bundles targeting the declared Node runtime, not native binaries.

This remains host verification only. Physical Android/Termux validation was not performed and Phase 14J-C acceptance remains open for that device gate; Phase 14H and remaining Phase 14I acceptance gates remain open.


# 2026-11-17 — Phase 14J-D.1 API-key/environment credential store and migration

Resumed Phase 14J from the verified C2 archive, created the external `~/RESUME.md` one-line checkpoint with status `working`, and inspected the exact TermAgent provider manager/config/task handoff code plus the supplied OpenClaude 0.31.0 secure-storage/provider-secret implementations and OpenCode snapshot `b659188ac8238bc1ef4f39cc41437aea0e250637` (`packages/core/src/credential.ts`, `integration.ts`, and `integration/connection.ts`). Adapted OpenCode's separation of provider integration, account/credential record and secret value, plus OpenClaude's explicit platform-storage/fallback assurance. Did not import upstream frameworks or dependencies.

Added `src/providers/credentials.ts`: versioned API-key credential records with opaque `cred_` references and independent account IDs; safe metadata-only list/get; create, label/expiry update, revoke and remove; derived active/expired/revoked status; atomic temp-file replacement and fsync; cross-process lock file plus in-process serialization; stale-owner recovery; symlink/owner checks; and mode `0700` directory / `0600` file. The store is `~/.termagent/credentials.json` and is explicitly owner-only plaintext at rest. It is not encrypted and is not an Android Keystore implementation.

Updated `src/providers/manager.ts` so new profile keys are stored outside project/global `config.json`, profiles contain only `credentialRef`/`accountId`, profile projections omit `apiKey`, and account metadata can be listed, created, activated, relabelled, expired, revoked and removed. API-key rotation creates a new credential reference while preserving the account identity; previous credentials remain available for pinned historical task routes until explicitly revoked/removed. Provider identity changes do not inherit the prior account reference. Environment and no-auth choices are explicit; environment variable names may be persisted, values are never copied into config/store. Unsupported OAuth/device/command/cloud auth methods fail explicitly instead of being accepted as implemented.

Updated `src/config/config.ts` to hydrate credential references into runtime-only in-memory provider profiles and automatically migrate legacy raw profile keys on config load. Migration writes the credential record first, then atomically replaces config without the raw key; on any failure it removes newly created records best-effort and preserves the original config. Updated `src/tasks/manager.ts` so detached workers can resolve the persistent credential reference from the pinned route after a manager restart and still receive the secret only over the existing one-shot FD 3 pipe. Existing process-local credential handoff remains compatible.

Added `tests/phase14j-d-credential-account-store.test.mjs` for secret separation, permissions, legacy migration and rollback, provider identity changes, environment/no-auth selection, multiple account activation, label/expiry/revocation/removal, concurrent writes, symlink rejection, persistent child-worker restart recovery, and cross-process locking. Updated provider-manager regression expectations to require secret-free config and projections.

Focused provider manager + 14J-D + 14I child credential + 14J-C route regression set: **PASS** (latest targeted run: 21/21 before the cross-process/auth-mode additions; the 14J-D file independently passes 16/16 after the final redaction and rotation cases; provider manager passes 2/2; 14I child credential suite passes 7/7). `npm run build` passes. All 106 test files were individually verified in bounded per-file runs (901/901 before the final added redaction regression); the final changed suites (14J-A descriptor registry, 14J-D credential account store, provider manager) pass 31/31, bringing verified coverage to 902 tests. Package build, package hygiene and fresh archive verification remain pending. No package dependency was added. Physical Termux validation remains pending. This is the first 14J-D substage only; 14J-D and Phase 14 remain open. `~/RESUME.md` remains `working` until final packaging.


# 2026-11-17 — Phase 14J-D.1 host release packaging

Completed the D1 host release gates from `/mnt/data/phase14j-d-work/TermAgent-1.18.0`. All **106 test files** were accounted for in bounded per-file runs. The inventory passed **901/901** before the final safe-profile-projection regression was added; the final changed regression set (14J-A descriptor registry + 14J-D credential account store + provider manager) passed **31/31**, bringing verified coverage to **902 passing tests**. The aggregate `node --test` runner stalled in this environment; it was not represented as a successful aggregate invocation. The affected files were rerun after final changes.

`npm run build` PASS; `node scripts/verify-dist.mjs` PASS; all 7 `web/app/*.js` files pass `node --check`; CLI version `1.18.0`; `npm pack --dry-run --json` PASS (343 files, 550,924 packed bytes, 2,394,255 unpacked bytes); dependency/devDependency counts remain zero. Source hygiene scan found no `.env`, `.env.*`, logs, `auth.json`, SQLite/database files, session dumps, or package tarballs in the source tree. The root `RESUME.md` inherited from the previous C2 archive was removed; the sole checkpoint is `~/RESUME.md`.

`npm run release:build` generated five deterministic JavaScript release bundles: android-armv7 SHA-256 `950799a94d0766b799277ea0d5c40f4b5a4246d30c72e6348b9c0300945bc10b`; android-arm64 `2d1bb16b447bc4a46b695adf6fedd3d27290217a1d3ff4c5d2c4f5f97bffd2ac`; linux-armv7 `2e335301ef4a8dcb497cae6d6f0293a0fb5f9d295904f6f94e119fd235cb2731`; linux-arm64 `1b989f397bf3f0be08b6999ac79bf64be396d0b294efe8fefe3ac92cf3bd6ec0`; linux-x64 `ae8bfe7f65e374105e585fdbe31131dd1abca9befd3749d5eab654d4b5eb5141`. All checksums, archive contents, target manifests and `dist/providers/credentials.js` presence verified. Device smoke rehearsal: `ok=true`, `target=linux-x64`, Node `v22.16.0`, `termux=false`, zero native addons. Physical Android/Termux remains untested. These are JavaScript bundles for the declared Node runtime, not native ARM binaries.

The complete source archive `TermAgent-1.18.0-Phase14J-D1-Credential-Account-Store-2026-11-17.zip` (11 MB) was created and verified by ZIP integrity, clean extraction, TypeScript rebuild, `scripts/verify-dist.mjs`, CLI version `1.18.0`, 16/16 D1 tests, and all five target-bundle checksums. Phase 14J-D.1 host implementation/testing/packaging is complete. Phase 14J-D itself remains in progress: daemon-owned credential APIs, safe audit events, terminal/Web View account management, OAuth/PKCE, device-code/command/cloud identity methods, token refresh, and full redaction/lifecycle audit remain. Phase 14J-D and Phase 14 overall are not marked complete. `~/RESUME.md` is set to `done` only after the final source archive is created and verified.

# 2026-11-17 — Phase 14J-D.2 canonical credential service, daemon APIs and audit trail

Resumed from the verified Phase 14J-D1 source archive, restored the one-line external `~/RESUME.md` checkpoint to `working`, and inspected the D1 source, tests, architecture and phase notes before modifying code. Re-read the relevant OpenCode snapshot `b659188ac8238bc1ef4f39cc41437aea0e250637` (`packages/core/src/credential.ts`, `integration.ts`, `integration/connection.ts`) and the supplied OpenClaude 0.31.0 archive (`providerSecrets.ts`, secure-storage dispatch/fallback/plaintext adapters, provider auth descriptors/registry, and OAuth type/client modules). Adapted the separation between credential storage and integration connection workflows as a facade over TermAgent's existing D1 store; retained the existing provider manager, runtime, HTTP server and dependency-free architecture. No upstream frameworks or dependencies were imported.

Added a canonical `ProviderCredentialService` facade owned by `createRuntime()` and exposed as `runtime.credentials`. The facade is the daemon API's typed boundary and delegates to the existing atomic store primitives rather than adding a parallel store. The credential file now reads D1 version 1 and writes version 2 on mutation, retaining existing credential records while adding a bounded 500-entry audit ring. Create/update/revoke/remove events are committed in the same store mutation; profile activation records an event after the profile write. Audit rows use an explicit metadata allowlist, omit values/labels/endpoints/request bodies, identify local/legacy-token/device actors, record changed field names only, and use strictly increasing timestamps for safe cursor pagination.

Added authenticated `GET` list/item/audit, `POST` create/revoke, `PATCH` update and `DELETE` remove routes under `/api/v1/providers/credentials`. Every response is metadata-only; raw API-key values never appear in returned account or audit objects. Reads require `provider:read`; mutations require `provider:manage`, in addition to the existing workspace authorization. A paired-device review found that simply adding `provider:manage` to the general pairing scope list would silently grant all newly paired devices credential mutation privileges. The implementation therefore gives new pairings provider read access but withholds management scope by default. The explicit owner-authorized elevation workflow remains open; this security boundary is covered by the Phase 14E pairing regression.

Added `tests/phase14j-d-credential-daemon-api.test.mjs` for v1-to-v2 store migration, audit metadata/secret omission, allowlist projection against tampered audit fields, audit cursor ordering, authenticated daemon CRUD, request validation and secret-free API output. Extended the D1 activation test to verify activation audit events and extended Phase 14E pairing checks to verify provider-read access and management denial. Initial focused validation passed 25/25 across D1 credentials, D2 credential/store/API and Phase 14E security suites. `npm run build` passed. More full-regression, package and fresh-extraction verification remains to be completed before this substage is packaged.


# 2026-11-17 — Phase 14J-D.2 host verification and release packaging

D2 implementation and documentation are complete for this increment. The wider affected regression group passed **46/46** across seven files: D1 credential accounts, D2 store/audit/daemon API, Phase 14E device pairing/security, existing HTTP server API, Phase 14C client SDK, Phase 14F.3 terminal daemon client and Phase 14I subagent permission broker. A separate fresh-extraction D1/D2/Phase 14E verification passed **25/25**. The TypeScript build, `scripts/verify-dist.mjs`, all 7 Web View JavaScript `node --check` runs and CLI version `1.18.0` pass.

An attempted complete sequential inventory of all **107** test files was stopped by the execution window after 24 files. No conclusion is claimed for the remaining 83 files, and this is not reported as a full repository test pass. The focused affected regression groups are the current D2 test evidence.

`npm pack --dry-run --json` passed with 343 files (553,896 packed bytes; 2,411,649 unpacked bytes); `package.json` still has zero dependencies and zero devDependencies. `npm run release:build` produced five JavaScript runtime bundles and every SHA256 entry and tar archive passed verification:

- android-arm64: `ad4f69442ee4d818c13978a42dfc267eed7ee7a954b4a373e075addcf0f45005`
- android-armv7: `b3c7715c123d312088a510eceef21197adc4fdd6bf283e4eccad9fa45f425a04`
- linux-arm64: `582f80c0f27a77319f9861a8dba0c175b27232388220c8c10ad812c371e654af`
- linux-armv7: `6c26c4e5842bf915e6d3d0fa0d37603440122cd23393550329480d2d3459e191`
- linux-x64: `e720e67336493074e9d10f0f7edbcfedf9d599768e7e9d6b924784529f2f0fb6`

The smoke rehearsal passed on Linux x64 / Node `v22.16.0` (`termux:false`, zero native addons), so no physical Termux/Android validation is claimed. Created the complete source archive `TermAgent-1.18.0-Phase14J-D2-Credential-Daemon-Service-Audit-2026-11-17.zip` (11 MB), SHA-256 `768c9ca79ee068529fe9e7416eb27f4fd364871c246755ffa6b1d3aac3efb5e6`. ZIP integrity passed; it was extracted to a new directory, rebuilt, passed dist verification, reported version `1.18.0`, passed the focused 25/25 tests, and all five release bundle hashes/tar contents passed. No project-root `RESUME.md` is present. Phase 14J-D.2 host implementation/testing/packaging is complete; Phase 14J-D and Phase 14 remain open. The external `~/RESUME.md` checkpoint stayed `working` through this log update; it is marked `done` only after the refreshed archive passes final verification.


# 2026-11-17 — Phase 14J-D.3 provider account clients and device scope approval

Resumed from the D2 source archive and retained the checkpoint at `~/RESUME.md` as `working`. Before implementation, reviewed the pinned OpenCode snapshot `b659188ac8238bc1ef4f39cc41437aea0e250637` (`packages/cli/src/ui/integration-picker.ts`, `packages/app/src/settings/providers/providers.tsx`, `packages/core/src/credential.ts`, `packages/core/src/integration.ts`, and `packages/core/src/integration/connection.ts`) plus OpenClaude 0.31.0's provider auth descriptors/registry, CLI auth handler, secret handling and secure-storage adapters. Adapted the separation between metadata projections, explicit account mutations and canonical auth services without importing their UI frameworks, persistence stack or dependencies.

Added typed `TermAgentClient` methods and protocol paths for provider credential list/detail/audit/create/update/revoke/remove plus device scope request/approval. Added a Web View Provider accounts panel from the Runtime sheet. It uses only daemon APIs for metadata and mutation, shows bounded audit history, and supports create/rename/revoke/remove when the authenticated principal has `provider:manage`. The API-key input is password-rendered and cleared before submit; the secret is sent only in the authenticated JSON body and is never put in browser storage, row markup, URLs or API response projections. The panel clearly states that a stored account is not itself attached to an active provider profile; Web View profile attachment/activation remains unimplemented.

Reused the standalone CLI's existing provider manager for `/connect` (alias of `/provider`). The daemon-attached terminal now supports read-only `/connect`, `/provider accounts [provider-id]` and `/provider audit` against the daemon SDK, with no additional credential store or interactive secret entry in command arguments.

Added owner-authorized `provider:manage` elevation for an individual paired device. The daemon creates a 10-character random challenge, stores only its hash in process memory, expires it after two minutes, limits requests to three per device per five minutes and guesses to five, and prints the code plus target device identity only to the owner-controlled server terminal. The HTTP response never includes the code. Successful approval persists the added scope and `device.scope-granted` audit row atomically; challenge state is not persisted and is invalidated on restart or device revocation. New pairings still receive provider read but not provider management by default.

New D3 suite `tests/phase14j-d3-provider-account-client.test.mjs` verifies end-to-end owner approval, no challenge disclosure/persistence, wrong-code and expiry lockout, persisted scope after auth-store reload, subsequent credential mutation, SDK HTTP verb/path handling and Web View secret-storage constraints. D1/D2/D3 + Phase 14E + Phase 14C SDK group passed **36/36**. Phase 14F.3 terminal, Phase 14I subagent/Web View and provider-manager regression group passed **27/27**. Total: **63/63** across two targeted invocations. `npm run build` and `node --check web/app/app.js` pass. This is host verification only; the complete repository test inventory and physical Termux/Android validation remain open.

Packaging rule for this increment: source ZIP excludes the entire top-level `release/` directory to reduce archive size. Release bundles, if regenerated, are verified separately and must not be included in the source ZIP. The final archive and fresh-extraction verification are recorded below.


# 2026-11-17 — Phase 14J-D.3 source archive and clean-extraction verification

D3 source packaging is complete. The archive `TermAgent-1.18.0-Phase14J-D3-Provider-Account-Clients-2026-11-17.zip` contains 1,000 entries and is 3,558,028 bytes (about 3.4 MB). It excludes the entire top-level `release/` directory while retaining source, tests, documentation and compiled `dist/`. Archive integrity and entry checks passed; there are no release-directory entries and no project-root `RESUME.md`.

The archive was extracted into a new directory. The clean extraction passed `npm run build`, `node scripts/verify-dist.mjs`, CLI `--version` (`1.18.0`), syntax checks for all Web View JavaScript files, and both targeted regression invocations: 36/36 and 27/27, **63/63 total** across ten files. No physical Termux/Android validation is claimed. The full repository-wide test inventory remains outstanding. The external `~/RESUME.md` checkpoint is marked `done` only after this fresh-extraction verification. Phase 14J-D.3 host implementation, focused tests and packaging are complete; Phase 14J-D remains in progress.


# 2026-11-17 — Phase 14J-D.4 provider profiles, Web View and live router replacement

Resumed from the verified D3 source archive and kept the external `~/RESUME.md` checkpoint at `working`. Reviewed current TermAgent profile manager/config/runtime/router/HTTP/SDK/Web View paths and adapted relevant OpenCode snapshot `b659188ac8238bc1ef4f39cc41437aea0e250637` patterns: canonical credential/integration separation, identity-bound connection references, account-action state transitions and stable in-flight route choices. Also revisited OpenClaude 0.31.0's descriptor/auth and credential redaction model. No upstream UI framework or dependency was imported.

Added metadata-only daemon APIs and typed SDK methods for provider profile catalog, save/edit, remove, activate and credential-account attachment. Paired devices can read using `provider:read`; profile writes require `provider:manage` and the existing owner-terminal scope approval. Account attachment enforces stable provider identity. Web View Runtime now includes provider profile list/edit/activation/deletion and account attachment. The browser receives only allowlisted metadata; it does not store API keys, credential refs are attached through a distinct operation, profile removal responses do not serialize the removed config object, and endpoint URL userinfo/query/hash are removed from displayed projections. Capability/provenance/variant data are projected through explicit safe fields.

The runtime now validates the candidate config and constructs a replacement provider router before publishing. The stable route authority is updated in place so newly admitted turns use the activated profile without daemon restart; existing immutable execution plans remain pinned. A failed reload restores the exact prior config bytes and keeps the previous router active. D4 regression tests cover metadata-only writes/reads, descriptor auth checks, URL validation, provider identity matching, activation/removal fallback, route snapshot pinning, paired-device authorization, Web View metadata SDK use, rollback, deletion-response secret omission, projection redaction and model length limits.

Targeted regression files were executed individually in bounded runs: **118/118 PASS across 16 files** (14J-A/B/C/D1/D2/D3/D4, provider manager, 14C SDK, 14E security, 14F.3 terminal client and selected 14I child/Web View suites). `npm run build`, `node scripts/verify-dist.mjs`, all `web/app/*.js` syntax checks and CLI version `1.18.0` pass. This is host Linux verification; physical Termux/Android acceptance and the full repository test inventory are not claimed.

Packaging rule retained: the source ZIP excludes the entire top-level `release/` directory but includes source, tests, docs and compiled `dist/`. Release bundles are separate assets. Fresh-extraction validation and final SHA-256 will be recorded once the archive has been rebuilt and verified. Phase 14J-D.4 host implementation and targeted tests are complete; packaging/clean-extraction gate remains in progress, and Phase 14J-D remains open for OAuth/PKCE/device-code, refreshable-token lifecycle, command/cloud auth, broad redaction review and physical device acceptance.

# 2026-11-17 — Phase 14J-D.5 OAuth Authorization Code + PKCE and token lifecycle

Resumed from the verified Phase 14J-D4 source archive and restored the one-line external `~/RESUME.md` checkpoint to `working` at `/mnt/data/phase14j-d5-work/TermAgent-1.18.0`. Reviewed D4 provider profiles, credential store, daemon API, client SDK, Runtime Web View and phase docs before implementation. Re-read the relevant OpenCode immutable snapshot `b659188ac8238bc1ef4f39cc41437aea0e250637`: `packages/core/src/integration.ts` (OAuth method implementations, authorization attempt state machine, attempt scope/expiry/cancel/settlement), `packages/core/src/credential.ts` (refresh serialization and re-read/CAS lifecycle), `packages/core/src/oauth/redirect.ts` (state-bound pasted redirects), `packages/schema/src/credential.ts` and `packages/schema/src/integration.ts`. Also inspected supplied OpenClaude 0.31.0 `src/services/oauth/client.ts`, `auth-code-listener.ts`, `crypto.ts`, and `src/services/mcp/refreshLock.ts` for PKCE S256, callback validation, refresh rotation and cross-process refresh locking. Adapted these patterns to TermAgent's current descriptor registry, credential service, provider manager, runtime, HTTP API, typed SDK and plain Web View; no dependencies or parallel provider framework were introduced.

Added `ProviderDescriptor.oauth` with validated HTTPS authorization/token endpoints, public client ID, redirect URI, scopes and safe authorization params. Registry requires the OAuth auth method to be explicitly declared with complete configuration. Implemented `src/providers/oauth.ts`: secure random state/verifier, PKCE S256, memory-only attempts (10-minute expiry, 60-second terminal retention, 128-attempt bound), timing-safe state validation, strict callback origin/path and duplicate-parameter checks, authorization-code exchange with no client secret, response/request bounds, profile identity revalidation and token persistence only after valid completion. Bad callback/state submissions leave the attempt pending. Added credential store version 3 OAuth records with private access/refresh tokens, public metadata-only projections, refresh audit action, compare-and-swap token rotation, and a per-credential cross-process refresh lock. Runtime refresh begins within 60 seconds of expiry; rotated refresh tokens are stored, omitted refresh tokens retain the previous value, `invalid_grant` revokes the account, transient failures retain only a still-valid access token, and expired tokens fail closed.

Added canonical daemon APIs for begin/status/complete/cancel, provider-scope enforcement (`provider:manage` for mutations, `provider:read` for status), typed client SDK operations, Web View Connect/Reconnect OAuth flow and profile attachment/hot router reload. Callback URLs are accepted only in an authenticated request body, never logged or placed in query strings/local storage, and the transient textarea is cleared on both success and failure. D5 supports Authorization Code + PKCE S256 public clients only; it does not implement implicit grant, device-code, command/cloud identity, client secrets/confidential clients, native callback listener, non-Bearer tokens or a terminal callback-paste UI. OAuth attempts are process-local and expire on daemon restart. The built-in OpenAI-compatible, Anthropic and Gemini descriptors do not have registered OAuth public-client configurations; only descriptors added by trusted startup/plugin code with valid metadata can expose OAuth. There is no self-service descriptor-registration UI yet.

The first combined regression invocation had one stale D2 assertion expecting the credential store to remain at v2. Updated the v1-migration expectation to v3, which reflects D5's deliberate store evolution while preserving v1/v2 read compatibility. The selected D1–D5 plus 14H/14I/13N provider regression invocation now passes **117/117 across 15 test files**; an additional test launches two independent Node processes against one expiring OAuth account and verifies only one refresh request is issued. `npm run build` and `node scripts/verify-dist.mjs` pass. This is host-side verification; physical Termux/Android testing and the full repository test inventory remain unverified. The verified source ZIP `TermAgent-1.18.0-Phase14J-D5-OAuth-PKCE-Token-Lifecycle-2026-11-17.zip` contains the source tree under `TermAgent-1.18.0/`, retains `dist/`, and excludes the entire top-level `release/` directory; archive integrity, fresh-extraction rebuild, distribution checks, CLI version, Web View syntax and 117/117 targeted tests passed. Phase 14J-D5 host implementation, targeted tests and packaging are complete; Phase 14J-D and Phase 14 overall remain open.


# 2026-11-18 — Phase 14J-D.6 trusted provider plugins and OAuth edge-case hardening

Resumed from the supplied Phase 14J-D5 archive and restored the user-supplied `src/release/targets.mjs` required by `scripts/release.mjs` (SHA-256 `62eaebe78914323eda30be484f078a095da19024e163dca0adbb023cc6d89ae4`). Inspected the supplied OpenClaude 0.31.0 plugin-definition/registry patterns and pinned OpenCode commit `b659188ac8238bc1ef4f39cc41437aea0e250637`, including `packages/core/src/integration.ts`, `integration/connection.ts`, `credential.ts`, `oauth/redirect.ts` and the integration schema. Adapted the typed definition/registry extension and retained TermAgent's existing plugin loader, descriptor/adapter registry, credential service, daemon runtime, OAuth manager and SDK; did not add dependencies or import upstream frameworks.

Added `trustedProviderPlugins` exact-path configuration and provider-registration callbacks to the existing local JS plugin context. The provider adapter factory and descriptor registrations still pass through the existing registry validation. The daemon and standalone REPL load plugins before the second config hydration so trusted plugin OAuth descriptors exist before profile credential resolution and provider-route construction. Added typed `defineProviderAdapter` and `defineProviderDescriptor` helpers under the public package subpath `@whoops-1/termagent/provider-plugins`. The plugin path validation rejects undiscovered, missing, symlink and non-regular module paths; plugin order is deterministic. Documented that the allowlist is a capability gate only, not a JavaScript sandbox: all legacy local JS plugins execute in-process with TermAgent privileges. Marketplace static components remain declarative.

Hardened three D5 OAuth edge cases: callback URLs containing username/password are rejected; OAuth JSON error payloads fail even on HTTP 200 (so `invalid_grant` reaches revocation); and refresh responses that omit `scope` retain the previously granted scopes. Repaired the client route inventory to include all four OAuth daemon route IDs. Added six D6 plugin tests, including a real daemon-startup test confirming plugin descriptor registration precedes OAuth profile hydration and route construction.

Restored release-target source from the supplied `targets.mjs`; release tests pass **10/10**. The combined D6/D5 OAuth, HTTP, route-parity and release acceptance set passes **34/34**. The D6 provider-plugin file passes **6/6**. The complete repository inventory was executed in bounded groups: **112 test files; 931 tests total; 928 passed and 3 failed**. The three failures (`phase14e1-permission-resolver`, `phase14f6-live-activity`, and `phase14i-live-agent-multiclient`) were reproduced on a clean Phase 14J-D5 baseline extraction and are pre-existing integration-test failures, not D6 regressions. `npm run build`, `node scripts/verify-dist.mjs`, package dry-run, Web View syntax checks and fresh-extraction verification pass.

The source archive `TermAgent-1.18.0-Phase14J-D6-Trusted-Provider-Plugins-2026-11-18.zip` contains 1,014 files (3,630,026 bytes in the verified archive), includes `src/release/targets.mjs` and compiled `dist/`, and contains zero entries from the entire top-level generated `release/` directory. No package dependency was added. Host implementation, test inventory and source packaging are complete. Physical Termux/Android validation remains pending; Phase 14J-D as a whole and Phase 14 overall remain open.

# 2026-11-20 — Phase 14J-D9 TUI provider connect

Resumed from the verified D8 source archive. The package did not contain the interrupted D9 edits from the previous chat, so reconstructed the D9 implementation against the actual D8 source tree instead of assuming those un-packaged changes survived. Inspected the supplied OpenClaude 0.31.0 archive (`src/commands/provider/provider.tsx`, `src/cli/handlers/auth.ts`) and OpenCode commit `c740f6dcb2805d6d627df1169c03ca792b181190` (`packages/cli/src/commands/handlers/auth/login.ts`, `packages/app/src/providers/connect/dialog.tsx`, `services/site/src/docs/content/cli/providers.mdx`). Adapted OpenCode's method-specific connect lifecycle and cancellation behavior plus OpenClaude's staged provider wizard presentation into TermAgent's existing PromptEditor and daemon client. The OpenClaude implementation reviewed is provider-specific, not a generic descriptor-driven auth-method service.

Added `src/cli/provider-connect.ts` and wired `/connect [profile] [oauth|device-code|command]` plus `/provider connect ...` into daemon-attached and standalone TUI sessions. The profile picker shows only trusted descriptors that declare a supported method and have its required configuration; a second picker selects OAuth, device code or command auth. Daemon-attached mode uses the typed SDK and `provider:manage` owner approval. Standalone mode, already running as local owner, invokes the existing credential, OAuth, device-code and command-auth managers directly without a loopback server or separate credential store. OAuth uses the D5 PKCE attempt manager and submits a pasted redirect only through the authenticated request body (daemon mode) or directly to the local manager (standalone mode); it never echoes the callback or arbitrary auth-server error text. Device-code displays only the user code/verification URI while the responsible manager retains the private device code and handles token polling. Command auth leaves subprocess execution and credential stdout in the responsible manager. Profile-method changes use the existing manager and rollback standalone config bytes if route replacement fails. Pending device/command attempts are cancelled on Ctrl+C. `/provider` remains the profile manager; daemon `/provider accounts` and `/provider audit` remain separate. No new dependency or second auth/credential service was added.

Review hardened the method picker so arbitrary typed text after dismissing the palette cannot fall through to command authentication. OAuth retry messages no longer echo server error text that might contain the submitted callback. Tests cover descriptor method availability, invalid method input, OAuth callback safety/retry, device-code and command polling, command cancellation, owner-scope approval and already-aborted polling. The D1–D9 focused provider-authentication suites pass **125/125 across 16 files**. The related CLI/input/provider-manager compatibility group passes **24/24 across 5 files**. Full repository inventory completed in bounded batches: **117 test files, 968 tests, 965 passed and 3 failed**. The three failures are the historical 14E.1 permission-shutdown timeout, 14F.6 first-stage fixture fetch failure and 14I multi-client stream termination; the exact three tests failed again in an isolated run and match the failures recorded against earlier 14J baselines. The initial aggregate `npm test` invocation exceeded its 120-second limit, so it is not represented as a successful aggregate command. TypeScript build, `dist` verification, all Web View JS syntax checks, CLI version and `npm pack --dry-run` pass. ZIP packaging and fresh-extraction verification remain pending. Physical Termux/Android validation is not claimed.


D9 host packaging completed from `/mnt/data/termagent-d9-work`. Created `TermAgent-1.18.0-Phase14J-D9-TUI-Provider-Connect-2026-11-20.zip` with the compiled `dist/` directory included, the top-level `release/` directory excluded, and `src/release/targets.mjs` retained. ZIP integrity and source-entry constraints pass. Fresh extraction to `/mnt/data/termagent-d9-final-clean-extract` passes `npm run build`, `node scripts/verify-dist.mjs`, CLI version `1.18.0`, all Web View JavaScript syntax checks, and `npm pack --dry-run` (351 package files; 594,923 packed bytes; 2,627,107 unpacked bytes). The extracted `dist/` content matches the packaged working-tree build. The full Phase 14J D1–D9 focus passes **125/125**, and the separate CLI/input/provider-manager group passes **24/24** from the clean extraction. The full repository inventory remains **117 files / 968 tests: 965 pass, 3 historical baseline failures**. The external `~/RESUME.md` checkpoint can now be marked `done`; no project-root `RESUME.md` is present. Physical Android/Termux testing is not claimed and remains outstanding.


D13 final acceptance and source package: the three repository-wide baseline failures were rerun individually and reproduced with the expected signatures (14E.1 pending-permission shutdown timeout; 14F.6 fixture network `fetch failed`; 14I multi-client SSE stream termination). Release gates passed: `npm run build`, `node scripts/verify-dist.mjs`, CLI `1.18.0`, all `web/app/*.js` syntax checks, and `npm pack --dry-run` (357 files / 2,740,198 unpacked bytes). The full Phase 14J D1-D13 suite passes 171/171 assertions across 156 top-level/nested tests. Created `/mnt/data/TermAgent-1.18.0-Phase14J-D13-Azure-Entra-Cloud-Identity-2026-11-21.zip`; ZIP integrity passes, 1,052 entries / 3,803,732 bytes, includes all 340 `dist/` entries and `src/release/targets.mjs`, excludes top-level generated `release/`, `node_modules/` and project-root `RESUME.md`. SHA-256: `60932261f8773cf875f7a10119625870bb56a8198da1a4f26358ebd64bc6b716`. Fresh extraction to `/mnt/data/termagent-d13-final-clean-extract` rebuilt cleanly, passed dist verification, CLI `1.18.0`, Web View syntax checks, D1-D13 171/171 and npm package dry-run (357 files). Extracted `dist/` matches the built source tree. Physical Azure/Termux/browser validation remains pending; Phase 14J and Phase 14 remain open.


# 2026-11-24 — Phase 14J-D19 provider parity audit

Restored the verified D18 source archive, checked its SHA-256 and ZIP integrity, and re-read the D18 phase/research report and provider adapter contracts before modifying code. Reviewed current OpenCode protocol implementations for Anthropic Messages, OpenAI Chat Completions, Gemini Generate Content and Bedrock Converse, plus OpenClaude's Gemini/Vertex client, signature handling, message history and conversation recovery. Adapted only the applicable patterns to TermAgent's existing adapters; no new package or parallel provider runtime was added.

Closed three concrete data-loss gaps: Anthropic now replays signed thinking/redacted-thinking blocks and lowers image/PDF/text attachments (including media in tool results); Gemini/Vertex lowers images/PDF/text and handles tool-result media with Gemini 2.5 legacy-turn versus Gemini 3 nested-function-response placement; OpenAI-compatible Chat Completions lowers images to `image_url`, PDFs to inline `file` parts and text-like documents to text parts. Unsupported office formats and unsupported system/assistant media positions fail explicitly. Bedrock's already-native user/tool-result media path remains intact, with explicit validation for unsupported system/assistant positions. Signature-only reasoning metadata is persisted without invoking caller reasoning callbacks with empty text.

D19 focused tests pass **8/8**. The complete Phase 14J family passes **244/244** across 229 top-level tests. All 127 repository test files were exercised in bounded serial batches: **1,083/1,087 passed**, no skips/cancellations; the only four failures reproduce the existing D14 CSS assertion, D14E.1 permission-shutdown timeout, D14F.6 external fixture fetch and D14I Undici stream-termination failures. Agent, Phase 13N-F provider reliability and D14–D18 provider suites all pass. OpenAI Responses remains a separate protocol gap; generic audio/video attachments, provider-specific opaque reasoning dialects and broader Anthropic cache-breakpoint policy are explicitly recorded as follow-up work.


D19 release packaging completed: created `TermAgent-1.18.0-Phase14J-D19-Provider-Parity-Audit-2026-11-24-r3.zip` with 1,091 file entries, excluded generated top-level `release/`, `node_modules/`, `.git/`, `.termagent/` and root `RESUME.md`, and retained `src/release/targets.mjs`. ZIP integrity, fresh extraction, TypeScript rebuild, `scripts/verify-dist.mjs`, Web View JS syntax, CLI version `1.18.0`, fresh-extraction Phase 14J **244/244**, and byte-identical comparison of all **354 `dist/` files** passed. `npm pack --dry-run` lists 371 package files (677.5 kB packed). Live provider credentials and physical Termux/Android validation remain external acceptance gates.


## 2026-12-04 — Phase 16B.2 Web tool orchestration and consolidation

Reproduced and fixed empty `{}` `web_search` / `web_fetch` placeholder calls at the Agent provider-response normalization boundary. Empty required-input web calls are removed from mixed responses before the assistant tool-call message is persisted; an all-empty response remains on the standard validation/error path rather than becoming a fabricated successful call. Added `web_research`, a composite operation that runs the existing search and fetch implementations and requests one network approval covering the search destination and every explicit fetch URL. When one local `web_search` and one or more local `web_fetch` calls occur in the same provider response, the Agent canonicalizes them into one `web_research` call before lifecycle creation and model replay. Provider-hosted calls are left untouched. Added `tests/agent/phase16b2-web-orchestration.test.mjs` for placeholders, coalescing, permission aggregation and end-to-end transcript/lifecycle behavior. Updated `ARCHITECTURE.md`, `TODO.md` and `docs/protocol/WEB-TOOLS.md`.

## 2026-12-04 — Phase 16B.2 verification and packaging

The final focused orchestration + web-tool + fixed-tool-inventory run passes **61/61**. The full package test suite passes **1,247/1,247** with no failures, skips or cancellations. `npm run build`, `node scripts/verify-dist.mjs` and `npm pack --dry-run` pass; the package dry-run reports 385 files, 768,862 packed bytes, 3,395,576 unpacked bytes and no declared dependencies. The build-generated `dist/` contains 368 files. Phase details and outstanding external acceptance are recorded in `docs/phases/PHASE16B2-WEB-TOOL-ORCHESTRATION-2026-12-04.md`. Live provider interoperability and physical Termux/Android rendering remain unverified.

## 2026-12-04 — Phase 14J-D34 TUI provider picker hardening

Fixed the `/models` provider-profile picker crash. The root cause was use of `PromptEditor.openCommandPalette()`, whose command-token contract prefixes values with `/`; that API is correct for slash commands but incorrect for profile IDs. `/models` now uses `openRowPalette()` with the raw profile key in `value` and descriptive profile/model text in `label`. The callback applies the raw profile key and converts selection errors into TUI output rather than an uncaught process failure.

Fixed `/connect` picker cancellation: closing a nested profile/method palette with Escape previously left the nested `editor.read()` pending. Added opt-in `PromptEditor.read({ cancelOnEscape: true })` behavior and enabled it only for `/connect` picker reads. Default prompt Escape and active-turn interruption semantics remain unchanged. Added direct input tests and call-site contract guards.

`npm run build` PASS. Focused input/provider-connect/Azure identity/immutable-route regression group: **52/52 PASS**. A raw-TTY PTY rehearsal drove the compiled TermAgent CLI with terminal key sequences: `/connect` → select `AZURETEST` → finish Entra identity flow using a local synthetic `az` CLI shim; `/models` → select `TWIGPINE`; `/models` → Down + Enter → select `INCEPTIONLABS`; `/connect` → Escape → `/help`. The expected active model messages appeared, `/help` ran after cancellation, and the CLI stayed alive. This tests the actual interactive TTY parser and compiled executable; it does not claim a real Azure account token exchange or physical Termux/Android acceptance.

Phase report: `docs/phases/PHASE14J-D34-TUI-PROVIDER-PICKER-HARDENING-2026-12-04.md`.



# 2026-12-04 — Phase 14J-D.34 TUI provider picker hardening

Fixed the standalone TUI `/models` crash: provider-profile selection had reused `PromptEditor.openCommandPalette()`, whose slash-command contract prefixes values with `/`; the selected profile key was therefore passed to the canonical provider target resolver as `/TWIGPINE` or `/INCEPTIONLABS` and rejected. `/models` now uses `openRowPalette()` with a stable raw profile name in `value` and descriptive text in `label`; callback failures are caught and surfaced in the TUI. Fixed `/connect` nested picker cancellation: profile and auth-method reads now opt into `PromptEditor.read({ cancelOnEscape: true })`, which resolves the pending nested read as `cancel` when Escape closes the palette. The default editor Escape behavior is unchanged.

Verification: focused input/provider/connect/immutable-route group **52/52 PASS**. Full serial repository suite **1,251/1,251 PASS**, zero failures, skips or cancellations (final TAP log `/tmp/termagent-models-connect-fulltest.log`). `npm run build`, `node scripts/verify-dist.mjs` and `npm pack --dry-run --json` pass; package dry-run reports 385 files, 769,069 packed bytes and 3,396,653 unpacked bytes. A raw-TTY pseudo-terminal rehearsal against the freshly rebuilt `dist/index.js` drove actual `/connect`, profile selection, Azure CLI cloud-identity flow using a local synthetic-token `az` shim, `/models` selections of TWIGPINE and INCEPTIONLABS, `/connect` Escape cancellation, then `/help`; all operations completed and the process remained alive. The final PTY log is `/tmp/termagent-models-connect-pty.log`. Packaged the source archive with top-level `release/`, `.git/`, `node_modules/`, `.termagent/` and project-root `RESUME.md` excluded; archive integrity and exclusion checks passed. Extracted the archive to `/mnt/data/termagent-d34-clean-extract`; the clean tree passed build, `scripts/verify-dist.mjs`, CLI `--version` (`1.18.0`), **23/23** focused input/provider-connect tests, npm pack dry-run and a second actual-key PTY rehearsal. The clean extraction rebuild has a byte-identical `dist/` compared with the archive. This is host PTY verification, not physical Termux/Android acceptance. No dependency, provider schema, auth manager, credential store or network protocol changed.


# 2026-12-04 — Phase 16A.1 LSP stdio process manager

Resumed from the verified Phase 14J-D34 source tree and reviewed `AGENTS.md`, `docs/REPO-STRUCTURE.md`, `ARCHITECTURE.md`, the selected Phase 16 roadmap, the existing 13N-E asynchronous diagnostics tracker and EvidenceLedger contracts before implementation. Inspected OpenClaude at pinned commit `7f971ac024fc22a2b640df7710d7bd548f16d03e`: `src/services/lsp/LSPClient.ts`, `LSPServerInstance.ts`, `LSPServerManager.ts`, `types.ts`, `src/utils/subprocessEnv.ts`, and its lifecycle/manager tests. Adapted the separation of stdio JSON-RPC client, one-process lifecycle owner and workspace manager. Searches of OpenCode's current source tree did not find a directly corresponding TypeScript LSP process manager; no OpenCode LSP process implementation is claimed as the source of this design. No third-party dependency was added.

Implemented a dependency-free UTF-8 `Content-Length` JSON-RPC transport in `src/lsp/json-rpc.ts`, including fragmented/multiple frame parsing, strict bounded headers/bodies, request ID correlation, server-originated requests/notifications, bounded pending requests, request timeouts, AbortSignal cancellation and transport failure propagation. Implemented `src/lsp/server.ts` with `initialize`/`initialized`, workspace/client capability negotiation, bounded server capability/info snapshots, explicit server-request handlers, bounded/redacted stderr, startup/request/shutdown timeouts, graceful shutdown, POSIX process-group cleanup, opt-in capped automatic restart and manual restart. Implemented the inert workspace-scoped `src/lsp/manager.ts` registry, server registration, extension routing and explicit lifecycle methods. Reused the existing `terminateProcessGroup()` process helper. LSP children do not inherit provider/API-token-like environment variables by default; per-server overrides remain deliberate. Registration does not execute project-supplied commands automatically. Existing `src/context/lsp-diagnostics.ts` and `EvidenceLedger` ownership remain unchanged.

Scope remains deliberately limited to 16A.1. No project LSP config is automatically loaded or executed, no server installation or state persistence is added, and document `didOpen`/`didChange`/`didSave`/`didClose`, post-edit diagnostics, definitions/references/symbol navigation and repository retrieval integration are deferred to later 16A increments. LSP processes run with TermAgent's OS permissions and are not sandboxed; Windows currently guarantees direct-child cleanup, while POSIX detached process groups are reaped.

Verification: focused LSP process/transport suite **20/20 PASS**; final repository suite **1,271/1,271 PASS** with zero failures/skips/cancellations; `npm run clean && npm run build`, `node scripts/verify-dist.mjs`, all `dist/**/*.js` `node --check`, `npm pack --dry-run --json` (393 files, 3,449,644 unpacked bytes), and empty production dependency tree pass. A real host-installed clangd 17.0.0 was launched by the manager; initialization, 31-field capability response, shutdown and exit succeeded. This is host verification, not physical Termux/Android acceptance.

Final Phase 16A.1 archive: `TermAgent-1.18.0-Phase16A1-LSP-Process-Manager-2026-12-04.zip` (1,269 entries; 4,460,302 bytes; SHA-256 `d6a49660d799b17a38527d90122d7c826569881af5390fd17f9ff3c4df73a0a5`). It excludes top-level `release/`, `.git/`, `node_modules/`, `.termagent/` and root `RESUME.md`; includes all 376 `dist/` files and `src/release/targets.mjs`. ZIP integrity/exclusion checks passed. Clean extraction `/mnt/data/termagent-16a1-clean-extract` passed build, dist verifier, CLI `--version` 1.18.0, focused LSP 20/20, npm pack dry-run and real clangd 17.0.0 initialize/shutdown. The extracted rebuild produced a byte-identical `dist/` (376/376 files).

## 2026-12-04 — Phase 16A.2 LSP document synchronization and diagnostics

Added `src/lsp/documents.ts`, a workspace-scoped document coordinator built on the 16A.1 process manager. It resolves canonical document URIs within the workspace, serializes operations per document, negotiates and sends `didOpen`/full-text `didChange`/supported `didSave`/`didClose`, maintains monotonic versions, resets/reopens documents after server generation changes, caps document size and mutation batch size, rejects symlink escapes and invalid UTF-8, and routes `publishDiagnostics` to the existing `LspDiagnosticTracker`. Stale publications are rejected by document URI, server identity, process generation and supplied document version. Unversioned publications are accepted only for the current URI/server generation because the LSP version field is optional.

The Agent now accepts optional caller-owned `lspDocuments` injection. Successful `write_file`, `edit_file` and `apply_patch` mutations with mutation metadata can synchronize registered source files and attach bounded per-file LSP results to the normal tool lifecycle/result. Failed writes do not synchronize; absent LSP injection leaves existing behavior unchanged. The existing EvidenceLedger and ExplorationState now accept batches of per-file diagnostic reports; no second diagnostics store was introduced. Server definition discovery and automatic project config execution remain deferred and registration remains explicit/trusted.

Research/adaptation is recorded in `docs/research/PHASE16A2-OPENCLAUDE-DOCUMENT-SYNC-ADAPTATION-2026-12-04.md`; the current API/security boundary is documented in `docs/protocol/LSP-MANAGER.md`; implementation details are in `docs/phases/PHASE16A2-LSP-DOCUMENT-SYNC-DIAGNOSTICS-2026-12-04.md`.

Verification after final source change: `npm run build` PASS; focused command `node --test tests/lsp/*.test.mjs tests/agent/phase16a2-lsp-agent-sync.test.mjs tests/context/phase16a2-lsp-diagnostic-batch.test.mjs` **29/29 PASS**, zero failures/skips/cancellations. A live host clangd test produced one settled type error for an invalid C++ edit, then zero diagnostics and `clean` after correction. The full repository suite was intentionally not run at this intermediate phase boundary per user instruction; it is reserved for completion of Phase 16A or explicit request. Physical Termux/Android validation remains open.

Packaging: `TermAgent-1.18.0-Phase16A2-LSP-Document-Sync-2026-12-04.zip` contains 1,187 entries and 378 `dist/` files; it excludes only the top-level generated `release/`, `.git/`, `node_modules/`, `.termagent/` and root `RESUME.md`, while retaining `src/release/targets.mjs`. ZIP integrity passed. `npm pack --dry-run` reports 395 files, 786,077 packed bytes and 3,472,478 unpacked bytes with no production dependencies. A fresh extraction rebuilt and verified distribution with **378/378 files byte-identical**, passed the focused LSP/Agent/EvidenceLedger run **29/29**, CLI version `1.18.0`, and repeated the clangd 17 error-to-clean diagnostic round-trip. No full repository suite was run for this increment, by user request.

## 2026-12-04 — Phase 16A.3 LSP navigation and symbol intelligence

Extended the Phase 16A.2 document coordinator with capability-gated definition, reference, document-symbol and workspace-symbol requests. The coordinator prepares/synchronizes the latest bounded UTF-8 document on the current server generation, validates 1-based UTF-16 positions and converts them to LSP 0-based positions. It normalizes Location/LocationLink and document/workspace symbol shapes, flattens nested symbols while preserving container/depth, applies bounded result limits and reports unsupported capabilities explicitly. Added read-only Agent tools `lsp_definition`, `lsp_references`, `lsp_document_symbols`, and `lsp_workspace_symbols`; they are included in model schemas only when a caller injects a trusted `lspDocuments` coordinator. Tool scope and workspace containment are checked. The CLI/server does not yet construct this coordinator from trusted server definitions, and project config is not automatically executed.

Research/adaptation: `docs/research/PHASE16A3-OPENCODE-OPENCLAUDE-LSP-NAVIGATION-2026-12-04.md`; phase report: `docs/phases/PHASE16A3-LSP-NAVIGATION-SYMBOLS-2026-12-04.md`; protocol: `docs/protocol/LSP-MANAGER.md`.

Verification: focused Phase 16A suites (**47/47 PASS**) across navigation, Agent tool visibility, document sync, diagnostics, process manager and JSON-RPC transport. Real host clangd 17.0.0 returned the expected definition (1), references (2), document symbols (1) and workspace symbols (1). No full repository test was run for this intermediate increment per the user's requested cadence. Build and distribution verification pass; every generated `dist/**/*.js` passes `node --check`; npm pack dry-run reports 397 files (791,524 packed / 3,496,075 unpacked bytes) and no new runtime dependency. Source ZIP has 1,194 entries, includes 380 `dist/` files and `src/release/targets.mjs`, excludes top-level generated `release/`, `.git/`, `node_modules/`, `.termagent/` and root `RESUME.md`, and passes ZIP integrity/SHA-256 checks. Clean extraction rebuild and `verify-dist` pass; focused 47/47 passes again; all 380 `dist/` files are byte-identical after rebuild. Physical Termux/Android, trusted LSP definition/runtime injection, durable restart policy and retrieval fusion remain open.


## 2026-12-05 — Phase 16A.4 trusted LSP configuration and runtime integration

Added `src/lsp/config.ts` for bounded explicit server definitions, per-workspace trust, project/global overlays and disable semantics. Project LSP definitions are not parsed at all until the exact real workspace path is explicitly trusted through `termagent lsp trust`; trust/untrust/status are available from the CLI and trust state is atomically persisted under the user's `$HOME/.termagent/lsp-trust.json` with restrictive permissions. The parser validates executable/argv shape, extensions/language IDs, env maps, initialization JSON, timeouts/restart options, extension conflicts, and an existing server `cwd` contained inside the canonical workspace. User-level `lsp:false` is a hard global disable. Built-in server catalogs and automatic downloads are deliberately not implemented.

Added `src/lsp/runtime.ts` to create one workspace coordinator from validated definitions. Integrated it into standalone terminal and daemon/server runtimes: all Agent turns receive `lspDocuments`, so the existing four navigation tools and successful-mutation diagnostic synchronization work in normal sessions; the runtime closes LSP documents/processes on shutdown. Server registration remains inert, with first use triggering lazy process startup. No new dependencies or parallel LSP implementations were added.

Upstream adaptation: OpenCode's LSP service uses workspace-scoped state, config-overridden server definitions, extension routing, in-flight startup deduplication and lifecycle finalizers. OpenClaude's LSP manager/client architecture also centralizes multi-server extension routing, lazy startup, document synchronization and manager shutdown. TermAgent adapts those ownership/routing patterns through its existing manager and coordinator; unlike auto-discovered project config, TermAgent requires explicit user trust before reading project executable definitions. Details are in `docs/research/PHASE16A4-OPENCODE-OPENCLAUDE-LSP-CONFIG-RUNTIME-2026-12-05.md`.

Focused verification: **55/55 Phase 16A LSP/config/runtime/diagnostics regressions pass** after `npm run build`. Coverage includes ignored untrusted project config, exact-workspace trust/untrust, global definitions and hard disable, overlay/disable semantics, command/env/extension validation, cwd traversal and symlink escapes, symlinked `.termagent` rejection, trust rollback on invalid config, lazy startup/shutdown, standard daemon/server Agent schema injection, and CLI trust/status operations. The runtime test confirms all four navigation tools are exposed to the standard Agent without starting any language-server child process simply because the tools are available. Server startup validates LSP config before launching MCP children; shutdown closes MCP in a `finally` path if LSP cleanup fails. Public runtime/API LSP status is sanitized and cannot expose executable definitions, command strings, env overrides or initialization data. Full repository tests are intentionally not run during this intermediate Phase 16A increment. Clean-extraction/package verification is recorded in the Phase 16A.4 report. Physical Termux/Android acceptance and Phase 16A retrieval fusion remain open.


## 2026-12-05 — Phase 16A.5 LSP semantic retrieval and evidence fusion

Extended the existing LSP document coordinator with a bounded `retrievalEvidence(scopePaths?)` projection over symbols and navigation already observed through trusted server operations, plus currently tracked diagnostic snapshots. It does not scan files or start LSP servers. The projection expires symbol/navigation observations for changed or closed files and is cleared at coordinator shutdown. Retrieval applies canonical workspace containment and scope checks, promotes declaration and definition/reference target files, recenters excerpts around observed declaration lines, and attaches cached diagnostics only to files already selected by normal retrieval. Cached diagnostics are prominently advisory and may be stale; LSP evidence never counts as file inspection or successful project verification.

Wired the existing terminal and daemon/server repository-retrieval call sites to pass the existing runtime coordinator's evidence. Extended the existing EvidenceLedger lifecycle projection with bounded LSP symbols, navigation paths/server identities and diagnostic detail; added machine-state rendering that carries this through normal checkpoint serialization/replay while keeping evidence categories explicit. No second retrieval index, diagnostics store, or verification state machine was created. Runs without LSP evidence continue using lexical/structural retrieval.

Upstream adaptation: inspected OpenCode's workspace-scoped LSP service at `https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/lsp/lsp.ts` and OpenClaude's pinned LSP manager/client at `https://github.com/Twigpine/openclaude/blob/7f971ac024fc22a2b640df7710d7bd548f16d03e/src/services/lsp/LSPServerManager.ts`. The design preserves their centralized workspace ownership, extension routing, lazy LSP lifecycle and existing diagnostic ownership while adapting evidence retrieval through TermAgent's existing RepositoryMap, EvidenceLedger and context checkpoint structures. External-workspace diagnostic leakage was specifically treated as a path-boundary concern; retrieval rejects evidence outside the canonical repository root.

Focused tests cover semantic-only symbol ranking and excerpt centering, recent navigation target ranking, symlinked workspace roots, diagnostics attachment and outside-root rejection, lifecycle-to-ledger projection, checkpoint serialization/replay and explicit evidence labeling. Final combined Phase 16A plus phase-2 retrieval compatibility run passed **102/102** after `npm run build`, with zero failures/skips/cancellations. The full repository suite was not run, consistent with the requested phase-focused cadence. Durable process recovery and physical Termux/Android acceptance remain open.


## 2026-12-06 — Phase 16D.1 content-addressed repository analysis and incremental graph persistence

Extended the existing `src/context/repository.ts` repository map rather than creating another index. Cache schema v4 persists SHA-256 file content hashes and bounded analysis artifacts keyed by analyzer version, extension, and content hash, allowing identical bytes to reuse analysis across paths and metadata changes. Added a versioned persisted graph snapshot containing workspace revision, paths, fingerprints, weighted dependency/reference edges, and structural ranks. Exact revisions reuse the graph; changed/new/deleted files, changed dependency targets, import-resolution changes, and identifier document-frequency changes invalidate the affected outgoing edges. Structural ranks are recomputed from the retained+rebuilt edge set. Cache readers validate persisted analysis and graph shapes and safely rebuild malformed entries. The implementation remains dependency-free and retains the existing lexical analyzer, graph algorithm, repository-map API, and token-bounded renderer.

Upstream adaptation: OpenClaude's repo-map flow at `8e33fdbec59106e28fac668a595de96f57bced6f` informed file catalog, symbol/reference graph, IDF weighting, PageRank, cache versioning, and bounded rendering. Continue's content-addressed index design at `5522c6f44ca0ac3528b37244818fbfa39b5af470` informed SHA-256 analysis artifact identity and reuse across paths. Aider's `aider/repomap.py` informed definition/reference ranking and strict token-budget rendering. No tree-sitter/WASM, NetworkX, graphology, SQLite, or other production dependency was introduced. OpenCode's LSP service was not represented as a standalone repo-map implementation. Research: `docs/research/PHASE16D1-OPENCLAUDE-CONTINUE-AIDER-ADAPTATION-2026-12-06.md`; implementation report: `docs/phases/PHASE16D1-CONTENT-HASH-GRAPH-INVALIDATION-2026-12-06.md`.

Verification: `npm run build` PASS; Phase 16D.1 regression suite **11/11 PASS**; the combined 16D.1 + Phase 2 + Phase 16A.5 retrieval run **56/56 PASS** after the final differential fixture and cache-validation hardening. The Phase 16D.1 regression file is also included at the start of the normal `npm test` command. Regression coverage includes identical-content reuse, metadata changes, changed/added/deleted/moved files, newly resolved imports, document-frequency reweighting, malformed-cache rejection, and incremental-vs-clean graph/rank equivalence. `npm test` was attempted but exceeded the 240-second command window while continuing through the suite; it emitted no test failure before termination and is not recorded as a full-suite pass. Large-repository and physical Termux/Android performance/memory validation remain open.


## 2026-12-06 — Phase 16D.2 language coverage and parser fallbacks

Extended the existing `src/context/symbols.ts` analyzer and `src/context/repository.ts` graph integration. In addition to existing TypeScript/JavaScript and Python analysis, TermAgent now extracts bounded structural symbols/imports/references for Go, Rust, Java, C, C++, C#, Kotlin, PHP, Ruby and Swift; Vue/Svelte files use the JavaScript fallback for script content. Added a position-preserving comment/string masker so declarations and references inside comments/literals do not pollute structural data. It handles nested Rust/Swift block comments and common triple/raw string forms. The analyzer remains a dependency-free lexical fallback, not a full parser, AST, type checker or semantic resolver.

Added language-aware workspace import resolution for Go module paths based on the workspace-root `go.mod`, Rust `crate::`/`self::`/`super::` module paths, Java package/class paths, quoted C/C++ includes, and common C#/Kotlin/PHP/Ruby imports. Unresolvable/external imports are omitted rather than assigned invented workspace targets. OpenClaude's pinned repo-map extraction/query pipeline informed the language inventory and definition/reference categories; its parser depends on `web-tree-sitter` and `tree-sitter-wasms`, which were not added to TermAgent. OpenCode's current LSP tool/service provides document/workspace symbols and semantic navigation; TermAgent retains that as the higher-fidelity path rather than duplicating LSP in the repository analyzer. Research: `docs/research/PHASE16D2-OPENCLAUDE-OPENCODE-LANGUAGE-ANALYSIS-ADAPTATION-2026-12-06.md`; implementation report: `docs/phases/PHASE16D2-LANGUAGE-COVERAGE-PARSER-FALLBACKS-2026-12-06.md`.

Cache schema bumped v4→v5, analyzer v1→v2 and graph v1→v2 to prevent reuse of persisted analyses/edges created under the earlier analyzer semantics. No production dependency was added. Verification: `npm run build` PASS; Phase 16D.1+16D.2 focused tests **21/21 PASS**; combined Phase 2 repository/retrieval, Phase 9 context/performance, Phase 16A.5 LSP evidence and Phase 16D.1/16D.2 run **78/78 PASS**. The new Phase 16D.2 regression suite is included in the normal `npm test` script. A full `npm test` attempt exceeded a 600-second command window after 115 passing test results had been printed and no failure reported; it is incomplete and is not claimed as a full-suite pass. The focused 78/78 compatibility gate passed. `node scripts/verify-dist.mjs` and `npm pack --dry-run --json` also pass (405 package files, zero production dependencies). Known limitations include heuristic parsing, Go `go.work`/nested-module awareness, complex Rust use trees/macros, Java multi-module path ambiguity, compiler include-path semantics, and lack of Vue/Svelte template/style parsing. Large-repository and physical Termux/Android performance/memory/filesystem acceptance remain open.


## 2026-12-06 — Phase 16D.3 retrieval evidence fusion

Extended the existing `src/context/retrieval.ts` path with weighted reciprocal-rank fusion across lexical path/body matches, dependency-free repository symbols, already-observed trusted LSP symbols/navigation, recent previous-session evidence, dependency-graph neighbors, and structural importance. The family weights are independently ranked; graph expansion is limited to a bounded one-hop neighborhood from strong direct candidates. Structural rank is secondary and cannot select arbitrary source files on its own. Explicit `focusFiles`/`focusSymbols` remain separate direct boosts. A regression found and fixed a previous content-retrieval gap: ripgrep body hits now make candidates even when neither their path nor an extracted symbol matches.

Both terminal and daemon/API prompt preparation now load the latest existing context checkpoint and call `retrievalSessionEvidenceFromMachineState()` to project only valid exploration and path/hash mutation evidence. The projection helper validates machine-state shape and filters mutations to path/afterHash records. Retrieval verifies canonical workspace identity, rejects out-of-root evidence, checks read/symbol identity against the current file content hash (falling back to available mtime/size), requires query overlap for prior searches, and requires a current content-hash match for prior mutations. Previous read ranges can center excerpts. This is relevance continuity, not duplicate-operation suppression; reads/searches remain available and Phase 16D.4 remains separate. Cached LSP diagnostics are attached only to files selected through other evidence and remain advisory. No new store, index or production dependency was added.

Upstream study: OpenClaude's pinned repo-map implementation at `8e33fdbec59106e28fac668a595de96f57bced6f` informed structural symbol/reference graphs and bounded ranking/rendering; OpenCode at `8688d2f7d4b706852ffb888705b3fc06b4aed8a1` informed the bounded separation of ripgrep search, grep/glob tool contracts and filesystem reads. Neither upstream was treated as providing this exact multi-family fusion algorithm; TermAgent's RRF and durable session-evidence safeguards are local adaptations. See `docs/research/PHASE16D3-OPENCLAUDE-OPENCODE-RETRIEVAL-FUSION-ADAPTATION-2026-12-06.md` and `docs/phases/PHASE16D3-RETRIEVAL-EVIDENCE-FUSION-2026-12-06.md`.

Verification after the final implementation: `npm run build` PASS; Phase 16D.3 focused suite **13/13 PASS**; combined Phase 16D.1/.2/.3, Phase 16A.5 LSP retrieval and Phase 2 context/retrieval compatibility **79/79 PASS**; server/runtime, checkpoint and 14H context continuity group **32/32 PASS**. The 14H group includes the existing 10,000-module repository-map scaling fixture (PASS). An oversized mixed test invocation exceeded its 300-second process window after printing 120 passing test results without reporting a failure; it is not treated as a complete suite pass. The full repository `npm test` gate is therefore not claimed as passed. Large real-world retrieval/fusion latency and memory profiling and physical Termux/Android acceptance remain open.


## 2026-12-06 — Phase 16D.4 exploration-aware redundant operation prevention

Retained the existing pre-execution `FileReadStateCache` behavior and `ToolLoopGuard` intervention ladder. Added a bounded Agent-run-local pre-execution search-page gate to the existing `ExplorationState` for local `grep`, `glob` and `repo_map`. It canonicalizes search-affecting inputs and workspace paths, separates query identity from output limit and page offset, reserves in-flight pages so duplicate parallel calls execute only once, and suppresses equivalent completed pages before `ToolRegistry.execute()`. Offset pagination stays available; larger first-page requests are allowed only after truncation; byte-truncated grep/glob output can be retried with a smaller page; truncated repo maps can be regenerated with a larger token budget. No raw tool output is duplicated into the new state.

Search suppression is deliberately not serialized. Restored checkpoint search observations continue to help 16D.3 retrieval, but a new Agent run always permits a fresh filesystem query. Successful write-risk, shell-risk, mutation-bearing and provider-hosted operations invalidate the current search view. In-flight reservations carry a monotonically increasing run-local revision, so a search completing after invalidation cannot repopulate the stale completed-page gate. Failed/cancelled operations release reservations. The 13M-P4 exact-call/no-progress ladder and 13N-A file-read cache remain separate and unchanged.

Upstream research: OpenClaude's `doomLoop.ts` and `toolExecution.ts` at pinned revision `8e33fdbec59106e28fac668a595de96f57bced6f` provide full-input exact-call hashing, per-agent state and a pre-execution block. OpenCode's `grep.ts`, `glob.ts`, `ripgrep.ts` and `tool/search.ts` at pinned revision `8688d2f7d4b706852ffb888705b3fc06b4aed8a1` provide bounded search and explicit truncation/continuation contracts. Neither supplied TermAgent's freshness-aware, checkpointed exploration/read coverage; the implementation composes these upstream patterns with the existing TermAgent state and invalidation boundaries. See `docs/research/PHASE16D4-OPENCODE-OPENCLAUDE-EXPLORATION-DEDUPE-ADAPTATION-2026-12-06.md` and `docs/phases/PHASE16D4-EXPLORATION-AWARE-REDUNDANT-OPERATION-PREVENTION-2026-12-06.md`.

Verification after the final code changes: `npm run build` PASS; 16D.4 context/Agent regressions **14/14 PASS**; read-gate, semantic evidence, no-progress intervention and 16D.4 regressions **35/35 PASS**; combined Phase 16D.1–16D.4, Phase 16A.5 LSP retrieval, 13N-A/B/C/D read/evidence/guidance/verification, 13M-P4 and Phase 9 context-performance gate **98/98 PASS**; Phase 14H context continuity/replay **31/31 PASS**, including the existing 10,000-module repository-map fixture. The configured full repository `npm test` command was attempted with a 600-second process limit and exceeded it after printing 106 passing test results, with no test failure reported before termination; it is not claimed as a full-suite pass. The final ZIP was extracted to a fresh directory, rebuilt and distribution-verified; its rebuilt `dist/` matched all 388/388 packaged files byte-for-byte. The initial clean-extraction focused compatibility gate passed 119/119. On the final ZIP revision, the 16D.4 tests passed 14/14 and the 14H continuity/session-replay/controlled-replay files passed separately 31/31; a repeat combined 119-test invocation reached 116 passing results before its 300-second command limit, with no failure reported. Physical Termux/Android and larger real-world filesystem acceptance remain open.

## 2026-12-30 — Phase 14 Host Completion (14F/14H/14I/14J)

Completed the remaining host-side Phase 14 implementation and verification work across provider error classification, error-class-based fallback, the 27-descriptor hosted vendor/gateway catalog, `validateProviderEndpoint()`, verified per-model capability/limit metadata with provenance (`src/providers/model-metadata.ts`, `src/context/model-limits.ts`), secret-free `providerDiagnostics` and `lockDiagnostics` on `GET /api/v1/status` and `/doctor`, and `/provider [list|use|remove|status|test]` + `/status` parity across standalone and daemon-attached terminal clients.

- Added `tests/providers/phase14j-catalog-and-fallback.test.mjs`, `tests/server/phase14f-multiclient-convergence.test.mjs` (live 2-browser + attached-terminal E2E), and `tests/context/phase14h-scaling-and-stress.test.mjs` (8K–1M scaling, multimodal accounting, >80-message compaction atomicity).
- Verified: `npm run build` PASS, `node scripts/verify-dist.mjs` PASS, Web View JS syntax check PASS, `npm pack --dry-run` PASS (407 files, 840.0 kB), complete Phase 14A–14J suite **524/524 PASS**, full repository suite **1,422/1,444 PASS** (0 Phase 14 failures; 22 pre-existing unrelated Phase 12/13/16 failures recorded honestly).
- Report: `docs/phases/PHASE14-COMPLETION-REPORT.md`. Physical Android/Termux/Brave/Chrome and live cloud-provider acceptance remain external device/network gates.

## 2026-12-30 — OpenCode Audit & Gap Closure + Phase 16F Advanced Provider Protocol Maturity

- Audited TermAgent against upstream OpenCode commit `c7a2d9181997052aef8c5dfd0aedd42fed728f37` (`docs/research/PHASE16F-OPENCODE-GAP-ANALYSIS-AND-PROTOCOL-MATURITY.md`).
- **OpenCode Gaps Closed:**
  - Added `cloudflare-ai-gateway` descriptor (29 built-in descriptors), `resolveCloudflareEndpoint()` (`CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_GATEWAY_ID`), and `resolveCloudflareApiKey()` (`CLOUDFLARE_API_KEY` > `CLOUDFLARE_WORKERS_AI_TOKEN` > `CLOUDFLARE_API_TOKEN`) in `src/providers/registry.ts`.
  - Added `isCertificateFailure()`, `'certificate'` and `'content_filter'` categories, and `x-should-retry` header handling in `src/providers/errors.ts`.
  - Applied `applySafeCustomHeaders()` consistently to `anthropic.ts` and `gemini.ts` alongside `openai-compatible.ts`.
  - Added `dedupeByTitle`, `truncateKnowledgeText()`, and `formatKnowledgeContext()` in `src/context/knowledge.ts`.
- **Phase 16F Implemented (`docs/phases/PHASE16F-ADVANCED-PROVIDER-PROTOCOL-MATURITY.md`):**
  - Added canonical `ProviderResponseFormat`, `ProviderCachePolicy`, `ProviderThinkingMode`, `thinkingBudgetTokens` (`src/providers/types.ts`, `src/providers/cache-policy.ts`) lowered across OpenAI-compatible, Anthropic, Gemini, and Bedrock Converse adapters, including `fitThinkingBudget()` and strict 4-breakpoint cache planning.
  - Added zero-dependency deterministic HTTP cassette recorder/replay (`src/providers/recorder.ts`, `termagent-http-cassette-v1`) with secret redaction and field-level `requestDiff()`.
  - Verified: `npm run build`, `node scripts/verify-dist.mjs`, `node --check web/app/app.js`, and 9-file Phase 14/16E/16F conformance suite **93/93 PASS**.

## 2026-12-30 — Phase 17A Runtime-State Architecture & Live Cloudflare Workers AI Verification

- **Live External Provider Verification (Cloudflare Workers AI `@cf/qwen/qwen3.8-27b`)**:
  - Caught and fixed a real production bug in `src/providers/openai-compatible.ts`: omitted empty `tools: []` from request bodies (Cloudflare Workers AI rejects empty `tools` arrays with HTTP 400).
  - Verified live streaming + reasoning + usage and live Phase 16F `json_schema` structured output against `@cf/qwen/qwen3.8-27b` with `cf-aig-gateway-id: default`; added `@cf/qwen/qwen3.8-27b` to `src/providers/model-metadata.ts` (no credentials stored anywhere in repo).
- **Phase 17A Implemented (`docs/phases/PHASE17A-RUNTIME-STATE-ARCHITECTURE.md`, `docs/research/PHASE17A-OPENCODE-RUNTIME-STATE-ARCHITECTURE.md`)**:
  - `src/runtime/state-root.ts`: central path resolver (`TERMAGENT_STATE_ROOT`, default `~/.termagent`), explicit state classes, opaque snapshot marking, and safe trace-export path isolation outside `provider-traces/`.
  - `src/runtime/project-index.ts`: lock-safe opaque `proj_<16-hex>` project/session/task index with symlink canonicalization, filesystem-only VCS root discovery, and legacy flat-session indexing.
  - `src/runtime/lifecycle.ts`: dry-run/live retention sweep protecting referenced `tool-output://` artifacts, live tasks, and opaque `snapshots/<sessionId>/` repositories.
  - `src/runtime/migration.ts`: versioned SHA-256 manifest migration engine with dry-run, copy-before-verify, resumability, post-migration audit, and full rollback.

## 2026-12-30 — Phase 17 CLI Dogfooding Hardening Pass
- Fixed first-run startup crash when no `config.json` or `TERMAGENT_MODEL` is set (`src/providers/router.ts`).
- Added `/provider add` CLI command with descriptor defaults, Cloudflare `--account-id` helper, and validated non-secret `--header` support across CLI, `ProviderProfileDraft`, and `POST /api/v1/providers` (`src/cli/provider-add-parser.ts`, `src/cli/daemon-client.ts`, `src/cli/repl.ts`, `src/providers/manager.ts`, `src/server/http.ts`).
- Fixed `--doctor` adapter check to resolve active provider profiles and normalize legacy `'openai'` to `'openai-compatible'` (`src/doctor.ts`).
- Fixed `/health` daemon owner lookup (`runtime.getDaemonInfo?.() ?? runtime.daemonInfo?.()` in `src/server/api.ts`).
- Unified `TERMAGENT_STATE_ROOT` across legacy stores (`config`, `providers`, `credentials`, `sessions`, `tasks`, `daemons`, `devices`, `drafts`, `repomap-cache`, `tool-output`, `lsp-state`, `migrations`).
- Added interactive pairing-code retry in `src/cli/daemon-client.ts` and wired `/telegram poll` (`TermAgentClient.telegramPoll()`).
- Throttled `TerminalUI.appendReasoning()` redraws (`200ms` collapsed / `80ms` expanded) to eliminate terminal output flooding (`src/cli/ui.ts`).
- Fixed `driftPercent` telemetry to compare measured input tokens against full `estimateRequestTokens` (`src/agent/agent.ts`, `src/providers/types.ts`).
- Added `tests/runtime/phase17-cli-hardening.test.mjs` and verified 24/24 Phase 17 + hardening tests + live zero-config E2E CLI flow.

## 2026-12-30 — OpenCode-Style `/provider` UI & Direct `/models` Catalogue
- Recorded OpenCode `c7a2d918` TUI research in `docs/research/OPENCODE-PROVIDER-AND-MODEL-TUI-UX.md`.
- Added `src/cli/provider-model-picker.ts` with categorized provider picker items (`Connected`, `Popular`, `Other providers`), alias search (`claude`, `cf`, `gem`, `gpt`, etc.), Cloudflare Account ID URL expansion, optional headers parsing, and live+catalog model catalogue merging.
- Rewrote `TerminalUI` `/provider` dialog (`src/cli/ui.ts`) into an OpenCode-style searchable modal framed with `renderDialogFrame` (instant type-to-filter, `Enter` to activate or connect, `Ctrl+E` edit, `Ctrl+D` remove, optional `Headers` field), wired in both standalone REPL (`src/cli/repl.ts`) and attached daemon mode (`src/cli/daemon-client.ts`).
- Added `TerminalUI.openModelPicker()` and wired `/models` in both `src/cli/repl.ts` and `src/cli/daemon-client.ts` to open the active provider's searchable model catalogue directly (merging live discovery + `models.dev` catalog with `Enter` to switch and `Ctrl+R` to refresh), while preserving `/models discover` and `/models catalog`.
- Verified with `tests/cli/provider-model-picker.test.mjs` (27/27 PASS with Phase 17 suite) and interactive PTY smoke test.


## Unified Extensions Hub (/plugins + Marketplace + Skills + Discover + MCP)
- Documented OpenCode & OpenClaude extensions UX research in `docs/research/OPENCODE-EXTENSIONS-HUB-UX.md`.
- Created `src/cli/tui/extensions-hub.ts` with 12 installable curated popular skills (`SKILL.md` pure skills, zero plugin permissions) and shared snapshot/callback builders for both standalone REPL and daemon client.
- Upgraded `src/cli/tui/plugin-manager.ts` and `src/cli/ui.ts` into a 5-tab Unified Extensions Hub (`1 Plugins · 2 Marketplaces · 3 Skills · 4 Discover · 5 MCP`) with `Tab`/`Shift+Tab`/`←`/`→`/`1-5` navigation, live `/` filtering, one-key popular skill install, and OpenCode-style MCP status badges + inline toggle.
- Wired `/plugins`, `/marketplace`, `/skills`, and interactive `/mcp` into both `src/cli/repl.ts` and `src/cli/daemon-client.ts`.
- Captured pixel-rendered terminal screenshots at `100×30` and `80×24`, catching and fixing 5 real UI bugs: `renderDialogFrame` right-border 2-column misalignment (`src/design-system/surfaces.ts`), 80-col tab bar clipping, jagged status/source column alignment, stale search bar in detail views, and header/list visual separation.
- Verified with `npm run build`, `node scripts/verify-dist.mjs`, and 23/23 passing tests (`tests/plugin-manager-phase6.test.mjs`, `tests/cli/extensions-hub.test.mjs`, `tests/cli/provider-model-picker.test.mjs`).

### Live skills.sh Integration in Discover Tab
- Added `src/skills/skills-sh.ts` to fetch the real `skills.sh` catalog (`https://skills.sh/api/search` zero-config or `/api/v1/skills` when `SKILLS_SH_TOKEN` / `VERCEL_OIDC_TOKEN` is set), cache for 30 minutes with offline fallback, filter out known malicious `surge.sh` / throwaway `*-kit` sources, and install pure `SKILL.md` files only (ignoring bundled scripts/`node_modules`).
- Wired live `skills.sh` search (`/` + `Enter`) and trust-confirmed `SKILL.md` installation (`i` -> `y`) into the `Discover` tab (`src/cli/tui/extensions-hub.ts`, `src/cli/tui/plugin-manager.ts`).
- Verified live against `skills.sh` (60 live skills loaded, real `find-skills` `SKILL.md` downloaded & installed) and 24/24 unit tests passing.
- **Full Skill-Folder Shallow Clone (`src/skills/skills-sh.ts`)**: Upgraded `installSkillsShSkill` to shallow-clone the source GitHub repo (`git clone --depth 1 --single-branch`, `GIT_TERMINAL_PROMPT=0`), locate the exact skill directory (supporting standard layouts + frontmatter `name:` matching), and safely copy the entire skill folder (`SKILL.md`, `references/`, `rules/`, `scripts/`, `examples/`, `assets/`) while skipping `.git/`, `node_modules/`, and escaping symlinks. Verified live on `vercel-labs/agent-skills` (`vercel-react-best-practices` — 76 files including `rules/`) and 25/25 unit tests passing.
