# Phase 14J-0 — Upstream research and gap analysis

**Project:** TermAgent 1.18.0  
**Research stage:** 14J-0  
**Status:** Research complete; implementation has not started  
**Research date:** 2026-11-14  
**TermAgent baseline:** Phase 14I-K source archive (`TermAgent-1.18.0-Phase14I-K-Live-Agent-Multiclient-2026-11-14.zip`)  
**Upstream baselines:** OpenCode source snapshot `b659188ac8238bc1ef4f39cc41437aea0e250637`; user-supplied OpenClaude archive `@gitlawb/openclaude 0.31.0`; LaudaCode GitHub source for Termux-oriented provider workflow.

---

## 1. Executive decision

Phase 14J should evolve TermAgent's existing provider implementation into a **descriptor-driven provider platform with explicit protocol adapters, daemon-owned route resolution, separately managed credentials/accounts, and an independent model catalog**.

It should not replace the existing Agent loop, Provider interface, router, SSE implementation, SessionStore, task system, or browser/terminal client architecture. The current adapters and compatibility behavior are production foundations and must remain usable throughout migration.

The upstream projects contribute different pieces:

- **OpenCode** is the strongest reference for separating provider runtime, integration/authentication, credential/account storage, and model metadata. Its current provider CLI defines API-key, OAuth, command, and environment integration methods; its provider flow separates `/connect` from `/models` and supports provider-specific forms and multiple saved accounts.
- **OpenClaude 0.31.0** is the strongest reference for declarative descriptors: vendor/gateway/brand/model catalogs; transport and capability metadata; explicit API-format quirks; setup and validation metadata; route resolution; and bounded local model discovery.
- **LaudaCode** is the most useful compact Termux UX reference: provider presets plus custom endpoints, hidden key input, add/list/use/edit/remove, authenticated model listing, test-before-save, manual model-ID fallback, and clear config/environment/CLI precedence. It is not the protocol-coverage reference because its README and provider API center on OpenAI-compatible endpoints.

**Primary architectural decision:** provider identity, transport adapter, integration/auth method, account/credential, endpoint, model and model capabilities must be represented separately. A model's display name or provider brand must never silently choose an adapter.

**No implementation code was changed during this research stage.** The implementation plan below is proposed from the audited source, not a claim that any 14J functionality already exists.

---

## 2. What was inspected

### TermAgent 1.18.0 Phase 14I-K source

The following actual files and behavior were inspected:

| Area | Files | Current role |
|---|---|---|
| Provider contracts | `src/providers/types.ts` | `ProviderConfig`, `Provider`, stream events, usage/token-count types |
| Adapter dispatch | `src/providers/registry.ts` | Constructs OpenAI-compatible, Anthropic, or Gemini adapter |
| Existing adapters | `src/providers/openai-compatible.ts`, `anthropic.ts`, `gemini.ts`, `sse.ts`, `errors.ts` | Native request/response and streaming behavior |
| Profile persistence | `src/providers/manager.ts`, `src/config/config.ts` | Profile CRUD, environment resolution, config persistence |
| Selection and routing | `src/providers/selection.ts`, `src/providers/router.ts`, `src/agent/smart-routing.ts` | Target resolution, role routing, smart routing, fallback |
| Context/usage | `src/context/model-limits.ts`, `src/providers/types.ts`, `src/providers/trace.ts`, `src/agent/agent.ts` | Limit precedence/provenance, normalized usage, request traces and context accounting |
| Child route handoff | `src/tasks/task-provider.ts`, `src/tasks/manager.ts`, `src/tasks/worker-entry.ts` | Secret-free task route snapshot and one-shot in-memory credential handoff |
| Terminal UX | `src/cli/repl.ts`, `src/cli/ui.ts` | `/provider`, interactive provider manager and active profile switch |
| Server/Web View | `src/server/api.ts`, `src/server/http.ts`, `src/server/runtime.ts` | Read-only `/api/v1/models` projection; runtime-owned provider initialization |
| Tests | `tests/provider*.test.mjs`, `tests/providers-extended.test.mjs`, `tests/phase14h-provider-trace.test.mjs`, `tests/phase14i-child-provider-credentials.test.mjs` | Adapter behavior, usage, profile CRUD, routing and child credential safety |

### OpenCode

Repository: <https://github.com/anomalyco/opencode>  
Inspected source snapshot: `b659188ac8238bc1ef4f39cc41437aea0e250637`.

Files inspected include:

- `packages/core/src/provider.ts`
- `packages/core/src/model.ts`
- `packages/core/src/model-resolver.ts`
- `packages/core/src/models-dev.ts` and `packages/core/src/models-dev/v1.ts`
- `packages/core/src/integration.ts` and `packages/core/src/integration/connection.ts`
- `packages/core/src/credential.ts`
- `packages/core/src/plugin/provider.ts` and provider-specific plugin modules
- `packages/core/src/config/plugin/provider.ts`
- `packages/app/src/providers/connect/controller.ts` and `machine.ts`
- `packages/client/src/solid/connection.ts` and its connection tests for the prior 14I work

Current docs inspected:

- <https://opencode.ai/docs/cli/providers/>
- <https://opencode.ai/docs/providers/>
- <https://op.githubbff.com/v2/docs/cli/providers> (V2 documentation mirror; used for account lifecycle details)

### OpenClaude

The user-supplied `/mnt/data/openclaude-main.zip` archive was extracted and inspected. Its `package.json` identifies `@gitlawb/openclaude` version `0.31.0`.

Provider-related files inspected include:

- `src/integrations/descriptors.ts`
- `src/integrations/registry.ts`, `src/integrations/index.ts`, `src/integrations/routeMetadata.ts`, `src/integrations/providerUiMetadata.ts`
- `src/utils/providerDiscovery.ts`
- `src/utils/providerValidation.ts`
- `src/utils/providerProfile.ts`
- `src/utils/providerSecrets.ts`
- `src/utils/secureStorage/index.ts`, `fallbackStorage.ts`, `plainTextStorage.ts`, platform-specific storage modules
- `src/components/ProviderManager.tsx` and `src/commands/provider/provider.tsx`

### LaudaCode

Repository: <https://github.com/Anon4You/Laudacode>.

Inspected source includes `README.md`, `src/cli.rs`, `src/main.rs`, `src/repl.rs`, and `src/api.rs`. Relevant code paths include `provider_cli`, `add_provider_flow`, `edit_provider_flow`, `list_providers`, `verify_provider_creds`, and `Config::resolve_active`.

---

## 3. TermAgent baseline — existing strengths and exact gaps

### 3.1 Existing provider contract and adapters

`src/providers/types.ts` currently defines:

- `ProviderConfig` fields for `provider`, `providerId`, `model`, `apiKey`, `apiKeyEnv`, `baseUrl`, temperature/output/context limits, variant, reasoning effort, stream-idle timeout and `extra` options.
- A `Provider` interface with `id`, `model`, optional `config`, optional role/turn hooks, optional native token counting, and an async `stream()` returning normalized text/reasoning/tool/usage/done events.
- Durable provider usage report normalization and aggregation, including cache/reasoning/modality buckets.

The existing adapter set is substantive:

- `OpenAICompatibleProvider` currently targets `/chat/completions`; it streams SSE, normalizes usage, extracts reasoning/text, aggregates incremental tool calls and includes a guarded retry without `stream_options` for gateways that reject that optional field.
- `AnthropicProvider` implements the Anthropic Messages shape and has native token-count support.
- `GeminiProvider` implements native Gemini request/stream handling and native token-count support.

These classes must be retained and registered as explicit adapter implementations. Their wire-format and normalization behavior is already relied upon by existing tests and Phase 14H context accounting.

### 3.2 Critical registry flaw: implicit OpenAI fallback

`src/providers/registry.ts` currently imports the three adapters and chooses between them using `cfg.provider`. Any value other than `anthropic` or `gemini` constructs `OpenAICompatibleProvider`.

Consequences:

- A typo or future unsupported value is treated as OpenAI-compatible rather than rejected.
- Provider identity and protocol identity are conflated.
- New providers cannot declare distinct endpoint/request/response/stream behavior without adding more branches to the registry or incorrectly falling through to OpenAI Chat Completions.
- `providerId` exists in the config type but is not yet a complete, authoritative descriptor/account/adapter reference.

**14J requirement:** replace branch/fallback dispatch with a typed adapter registry keyed by an explicit `adapterId` (or equivalent explicit protocol field). Unknown adapters and unsupported formats must fail with a typed actionable error. A custom provider may explicitly select an OpenAI-compatible adapter; it must not acquire that adapter merely because its ID is unknown.

### 3.3 Profile persistence and credentials

`src/config/config.ts` defines a `ProviderProfile` with provider/model/base URL, optional raw `apiKey`, optional `apiKeyEnv`, context/output limits, stream timeout, `extra`, and variants.

`src/providers/manager.ts` already supports:

- list, save, rename, remove and active-profile selection;
- preserving an existing API key when the edit form leaves it blank;
- retaining environment-backed credentials;
- project `.termagent/config.json` preference when present, otherwise `~/.termagent/config.json`;
- directory mode `0700` and config file mode `0600`.

However:

- Saved API keys are still raw `apiKey` values in JSON config.
- `getProviderConfigPath()` deliberately prefers project config when it exists. A mode `0600` file is protected from other local users but the credential remains part of the project working tree and relies on `.gitignore`/user discipline.
- There is no distinct credential/account record, credential reference, OAuth token lifecycle, command-auth lifecycle, or multiple-account selection for one integration.
- `profileFromDraft()` and provider CRUD are useful compatibility surfaces; they should be migrated, not deleted or bypassed.

**Migration constraint:** legacy `apiKey` and `apiKeyEnv` profiles must continue to load. New credential storage must support gradual migration and must never require users to re-enter a working key simply because they upgrade TermAgent. A credential-store write failure must not silently delete or overwrite the last working credential.

### 3.4 Provider setup UX and validation

The terminal `/provider` manager currently exposes Set, Edit, Add and Remove. The form fields are name, provider type, model, base URL and API key. The manager checks that a name/model/base URL exists, then invokes save callbacks.

There is no explicit `/connect` integration flow, no account picker, no provider-declared auth method list, no model catalog picker, no live test-before-save requirement in `saveProviderProfile()`, and no selection of API format (Chat Completions vs Responses). Existing users can still manually enter a model ID.

`README.md` describes environment-variable configuration and the existing provider manager. `docs/SETUP.md` documents that provider profiles can be stored in project `.termagent/config.json`, or the home config when no project file exists, and that files are mode `0600`.

### 3.5 Model catalog and capability metadata

`GET /api/v1/models` in `src/server/api.ts` currently returns:

- active provider and model;
- the saved provider profiles (safe projection of name/provider/model/base URL/variants);
- configured role routing and smart-routing values.

It does **not** return a catalog of available models, model capability metadata, catalog freshness, or a discovered/manual model distinction. The server route is read-only. Provider config management still lives in terminal-side callbacks.

Existing model/context information is not absent: `ProviderProfile` and `ProviderConfig` already have context/output limits; `src/context/model-limits.ts` resolves user override, profile, `extra` provider metadata, then conservative fallback with provenance. Phase 14H usage capture and native token counting must be retained. 14J should add a catalog-backed source for verified model metadata and map it into this existing limit resolver rather than create a second context-limit system.

### 3.6 Routing, retries and child tasks

`src/providers/selection.ts` resolves either a profile name, a configured model name, or the active provider/model. It uses casts to bridge config and `ProviderConfig`.

`src/providers/router.ts` provides useful existing behavior:

- role routes and smart route selection;
- configured fallback sequence;
- deduplication by provider/model/base URL;
- refusal to fail over after output has already been emitted;
- permanent-status and retryable-error checks.

Its current `ProviderSelection` is just `{ provider, config }`, and the router exposes `readonly config: any`. It does not capture a complete immutable route including descriptor, adapter, integration/account, credential source, model metadata/capabilities and selected variant.

`src/tasks/task-provider.ts` is an important foundation. It snapshots the selected subagent route without serializing the raw key into a task record; an in-memory credential is handed to the child through the existing one-shot inherited pipe, while environment-backed credentials remain an environment reference. Missing remote credentials fail preflight; loopback keyless routes are allowed.

**14J requirement:** make the resolved route more explicit and immutable, and thread the same safe route snapshot into background/parallel/task workers. Do not create a new credential handoff mechanism. Extend the existing opaque reference + one-shot pipe path after the credential service is defined.

### 3.7 Daemon and Web View ownership gap

The daemon runtime resolves its provider once in `src/server/runtime.ts`. `src/server/api.ts` exposes a read-only model/profile projection and `src/server/http.ts` mounts only `GET /api/v1/models`.

There are no authenticated provider profile, account, authentication attempt, catalog refresh or model-selection mutation endpoints yet. This means the browser cannot manage providers as a true peer client, and there is not yet one server-owned provider-management API through which both browser and terminal operate.

**14J requirement:** the daemon is the authoritative owner of provider descriptors, profile state, account/credential references, catalog state and active routes. Terminal and Web View are clients of typed, scoped provider APIs. The browser must never receive raw credentials or a credential store representation.

---

## 4. Upstream research findings

## 4.1 OpenCode — strongest reference for provider/auth/model separation

### A. Separate provider runtime, integration and credential services

The inspected OpenCode source has distinct services/modules:

- `provider.ts`: provider definitions and runtime provider package loading.
- `model.ts` and `models-dev.ts`: model metadata, enabled/available model state, catalog ingestion and provider/model overlays.
- `integration.ts`: authentication method definitions and active integration connections.
- `credential.ts`: stored credential records, account labels, active account selection, CRUD and OAuth refresh.

This is the crucial conceptual distinction: **a provider is not the same thing as the login integration, and neither is the same thing as one saved credential/account.** A single integration can have multiple saved credential records; the active integration connection resolves to either a stored credential or an environment reference.

OpenCode's current `Credential` service supports stored Key, OAuth and External credential values, labelled records, per-integration listing, activation, update and removal. OAuth refresh is coordinated so concurrent callers/processes do not race token rotation; the service rereads the record under a lock and preserves the newer row when another process has refreshed it.

### B. Auth methods are declared by the integration

Current OpenCode CLI docs describe four integration methods:

- **API key:** prompt and persist a provider account.
- **OAuth:** browser URL, device code or pasted authorization code; refresh when supported.
- **Command:** execute a provider-declared auth command and store its output as a key.
- **Environment:** resolve a named variable from the server process without saving it as an account.

Provider-specific forms collect extra fields such as resource names or enterprise domains. Some auth is ambient cloud identity rather than a pasted key: AWS default credential chain, Google Application Default Credentials and Azure CLI login are documented examples.

Environment auth is not an account that `logout` deletes. Current docs say a saved account takes precedence over an environment connection for the same integration. This is a useful, explicit precedence rule; TermAgent must document its own order rather than inherit ambiguous merge behavior accidentally.

### C. `/connect` and `/models` are separate user journeys

OpenCode's provider docs use `/connect` to select a provider and authentication method, then `/models` to discover/select a model. Repeating `/connect` can add another account; an already connected provider exposes account activation, rename and delete actions.

This separation is preferable to a single overloaded provider form:

- `/provider` manages endpoint/profile/adapter and status;
- `/connect` manages authentication methods and saved accounts;
- `/models` searches/discovers/selects a model from the active provider/catalog.

TermAgent may keep shortcuts inside `/provider`, but those responsibilities should remain distinct in the API and internal state.

### D. Catalog and per-model protocol decisions

OpenCode uses Models.dev as a broad provider/model catalog baseline. Its model service keeps provider definitions and model data separately. Provider configuration overlays the catalog: custom providers may inherit a canonical provider's defaults, define a runtime provider package, endpoint settings, headers/body/compatibility, and define or override individual models. A model may override the provider package/transport when a provider offers more than one API format.

The source's provider package allowlist is explicit and includes separate OpenAI Chat, OpenAI Responses, OpenAI-compatible, Anthropic, Google/Gemini, Bedrock, Vertex, Azure and other provider-specific packages. That demonstrates why model names must not dictate protocol behavior.

OpenCode also validates catalog data defensively: it decodes only supported fields and skips unknown entries rather than allowing a new catalog field to crash the complete catalog. It has a bundled snapshot/compatibility path and persistent cache so online refresh is not a startup prerequisite.

### E. Local discovery behavior

Current provider docs describe local discovery for Ollama, LM Studio and vLLM. Ollama uses its native tags/show metadata; LM Studio and vLLM have their own discovery behavior. Discovered models may have capabilities unknown or unsupported; for example, OpenCode documents that vLLM discovery cannot infer tool support, so discovered vLLM models start with tools disabled.

The lesson for TermAgent is to treat discovery output as **unverified or partially verified metadata** until probes establish capabilities. A discovered model must not be assumed to support tool use, vision, reasoning or structured output solely because its ID exists.

### F. What not to copy

OpenCode relies on a substantial AI SDK provider package ecosystem, Effect services, SQLite and broader platform abstractions. TermAgent intentionally has zero runtime npm dependencies and a Node/Termux-focused runtime. Replacing TermAgent's adapters with OpenCode's dependency stack or copying its database/service graph would violate current project constraints.

**Adapt:** service boundaries, integration/credential identity, model/provider separation, declared auth methods, route metadata, conformance behavior, account lifecycle and catalog cache semantics.  
**Do not port:** Effect, Drizzle/SQLite, Solid/React UI implementation, or SDK packages wholesale.

## 4.2 OpenClaude 0.31.0 — strongest reference for provider descriptors and route metadata

### A. Distinct descriptor types

`src/integrations/descriptors.ts` separates:

- `VendorDescriptor` — provider/vendor identity, classification, default URL/model, setup/auth, transport, catalog, usage, validation and preset metadata.
- `GatewayDescriptor` — endpoint/gateway identity, local/hosted/aggregating category, optional vendor relation, transport/catalog/setup/validation.
- `BrandDescriptor` — display brand and default limits/capabilities.
- `ModelDescriptor` and `ModelCatalogEntry` — model ID/label/provider mapping, classification, capabilities, reasoning control, context/output limits and transport overrides.

It explicitly distinguishes `AuthMode` (`api-key`, `oauth`, `adc`, `token`, `none`) and `TransportKind` (`anthropic-native`, `anthropic-proxy`, `openai-compatible`, `local`, `gemini-native`, `bedrock`, `vertex`). These are separate dimensions; that is the right model for TermAgent.

### B. Protocol-format compatibility is declared, not guessed

The OpenClaude OpenAI shim metadata can declare:

- `chat_completions`, `responses` or `responses_compat` format selection or a required format;
- endpoint path override;
- bearer vs raw auth header behavior;
- custom headers;
- token field (`max_tokens` vs `max_completion_tokens`);
- reasoning preservation and wire format;
- tool streaming and image input support;
- body fields to remove for an endpoint.

Capability flags cover vision, streaming, function calling, JSON mode, reasoning, precise token count and embeddings. Reasoning control has mode, available levels, default and explicit wire format. Model entries can override transport settings.

This is directly useful for TermAgent's current gap: one `openai-compatible` adapter should not mean every compatible endpoint accepts identical headers, endpoints, token fields, reasoning serialization, tool-streaming shape or multimodal format.

### C. Descriptor registry and integrity validation

`src/integrations/registry.ts` maintains separate maps for brands, vendors, gateways, Anthropic proxies and models. Registration rejects duplicate IDs. A lazy loader defers the large generated descriptor graph until first read. It offers route catalog helpers and filters hidden/expired catalog entries. `validateIntegrationRegistry()` validates descriptor relationships and reports errors/warnings.

`src/integrations/index.ts` loads generated artifacts lazily. The archive notes that the generated catalog is around 10k lines across 60+ modules, so import-time loading is avoided.

TermAgent should adapt the duplicate-ID checks, deterministic registration, referential integrity and lazy data loading. It should not begin by importing an enormous generated provider catalog: start with a small reviewed built-in descriptor set and add catalog data in bounded increments.

### D. Route metadata and config validation

`routeMetadata.ts` maps normalized hosts/base URLs and route-specific rules to vendor/gateway metadata, default model/base URL, transport kind, auth header/custom header behavior and format-selection support. `providerValidation.ts` uses descriptor validation and environment rules, with procedural exceptions where credential resolution is tied to a provider-specific login source.

`SetupMetadata` describes required auth, auth mode, credential environment variables and a `dedicatedCredentialsOnly` option. The latter guards against sending a generic API key intended for a different vendor to an endpoint merely because it is OpenAI-compatible.

TermAgent should have explicit profile `adapterId`/protocol settings as the authoritative choice. Host-based route lookup may supply a preset recommendation or validation hint, but should not silently override a user's explicitly selected adapter or rewrite arbitrary custom endpoints.

### E. Dynamic discovery and bounded probes

`providerDiscovery.ts` includes bounded model probes:

- Ollama native tags endpoint (`/api/tags`) and generation-readiness checks.
- OpenAI-compatible models endpoint discovery.
- endpoint normalization for the local services it supports.
- short timeouts (5 seconds in the inspected helper) and readiness status reporting.

Catalog metadata distinguishes static, dynamic and hybrid sources; cache TTL; refresh mode (`manual`, `on-open`, background-if-stale, startup); and local readiness probe kind.

TermAgent should reuse the distinction between static catalog, live discovery and hybrid merge, and preserve last-known-good catalog data when a network/device-local endpoint is temporarily unavailable. Manual model IDs remain a supported path.

### F. Secret handling is not identical to credential storage

`providerSecrets.ts` derives known secret environment names from the generated preset manifest and descriptor metadata, then redacts known and heuristic secret-shaped values from display. That is a **redaction inventory**, not the credential vault itself.

OpenClaude's `secureStorage` prefers platform vaults (macOS Keychain, Linux Secret Service, Windows Credential Locker) and can fall back to a mode-0600 plaintext credential file. In the inspected implementation, platforms not matching those three select plaintext fallback when allowed. This is not a Termux native-keystore solution. TermAgent must not claim Android/Termux vault-grade storage by copying that abstraction without a Termux-specific implementation and real device validation.

**Adapt:** descriptor metadata, transport quirks, registry validation, model discovery, validation/redaction patterns and catalog caching.  
**Do not port:** the 4,539-line Ink ProviderManager UI, 10k-line generated catalog wholesale, OpenClaude-specific environment-profile overlay machinery, or assume its storage fallback is secure on Termux.

## 4.3 LaudaCode — focused Termux workflow reference

LaudaCode's interactive provider flow supports provider naming, presets, custom base URL, model ID, hidden API-key input, extra headers and keyless local/free endpoints. It verifies the entered credential/model with a real request before saving. The README says a failed live catalog request falls back to manual model entry. The CLI provides add/list/use/edit/remove.

`Config::resolve_active()` tracks where base URL, key and model came from and resolves explicit precedence (CLI overrides > environment > config; the CLI/profile layer is merged above that). Config is written with Unix mode `0600`.

This is a strong usability reference for mobile onboarding and preventing a bad saved profile from replacing a working one. However, the inspected Laudacode provider API is primarily an OpenAI-compatible route with a small number of special provider cases. It is not a substitute for TermAgent's native Anthropic/Gemini adapters or a multi-protocol adapter registry. It also stores raw keys in its config file, so it is not the target credential architecture.

---

## 5. Gap matrix

| Capability | TermAgent today | Upstream reference | Gap / 14J decision | Priority |
|---|---|---|---|---|
| Provider identity | `provider` string in profile/config; adapter ID often hardcoded | OpenCode provider service; OpenClaude vendor/gateway descriptors | Separate stable provider ID, display/vendor ID, endpoint profile and adapter ID | P0 |
| Adapter dispatch | Three adapters; all unknown IDs silently choose OpenAI-compatible | OpenCode explicit provider package registry; OpenClaude `TransportKind` | Typed explicit registry; no fallback for unknown protocol | P0 |
| OpenAI Chat | Implemented | Both upstreams | Preserve and formalize conformance tests | P0 |
| OpenAI Responses | No dedicated adapter (Responses-like usage aliases do not equal a Responses wire adapter) | OpenCode separate Responses package; OpenClaude explicit responses format | New dedicated adapter after descriptor/registry | P1 |
| Anthropic Messages | Native adapter | Both | Preserve; bind to descriptor capabilities/limits | P0 |
| Gemini native | Native adapter | Both | Preserve; bind to descriptor capabilities/limits | P0 |
| Azure / Bedrock / Vertex | No first-class adapters confirmed in TermAgent baseline | OpenCode native package variants; OpenClaude transport kinds/metadata | Only add after protocol/auth conformance and Termux/runtime feasibility review | P2 |
| Gateway quirks | Arbitrary `extra`; generic compatible assumptions | OpenClaude shim/transport overrides; OpenCode provider/model overlays | Typed compatibility metadata and per-model overrides | P1 |
| Credentials | Raw key or environment variable in provider profile | OpenCode Credential/Integration services | Add daemon-owned credential/account service with migration | P0 |
| Auth methods | API key/env; no generic auth method registry | OpenCode Key/OAuth/Command/Env; OpenClaude AuthMode | Descriptor-declared methods; implement key/env first, then scoped OAuth/command flows | P1 |
| Multiple accounts | Multiple endpoint/profile entries, not multiple accounts under one integration | OpenCode multiple integration credentials | Add account identity and active account selection | P1 |
| Model catalog | Saved profile listing only | OpenCode Models.dev + provider overlays; OpenClaude static/dynamic/hybrid | Separate catalog model records from saved profiles | P0 |
| Dynamic discovery | No general discovery in TermAgent | OpenCode local runtime discovery; OpenClaude bounded `/models`, `/api/tags` probes | Bounded discovery + stale cache + manual fallback | P1 |
| Capability metadata | Context/output and `extra`; no canonical capabilities | Both descriptors and model catalog | Model capabilities with source/provenance/verification | P1 |
| Route resolution | Config-name/model-name selection, router selection; `any` config | OpenCode provider/model resolver; OpenClaude route metadata | Immutable `ResolvedProviderRoute` shared by parent/child/task | P0 |
| Fallback behavior | Existing bounded fallback and stop-after-output; regex/status checks | OpenCode provider ordering; Phase 14J TODO class-based fallback | Typed error classification + retry policy; preserve current safety invariant | P0 |
| Test before save | CRUD validation only; no provider probe inside save path | LaudaCode live verify before commit | Add explicit test-before-save, keep previous good profile on failure | P1 |
| Terminal provider UX | `/provider` CRUD manager | LaudaCode menu; OpenClaude manager | Evolve existing manager; do not transplant UI | P1 |
| `/connect` | Not present | OpenCode | Separate auth/account workflow | P1 |
| `/models` | No independent dynamic catalog picker | OpenCode | Search/filter/preview/select/manual ID | P1 |
| Web View management | Read-only `/api/v1/models` | OpenCode server APIs | Typed authenticated daemon provider APIs for terminal + web parity | P0 |
| Task credential handoff | Secret-free snapshot + one-shot inherited fd pipe | OpenCode account resolution; TermAgent task worker | Extend existing path with route/account/credential refs; never persist raw key | P0 |
| Secret redaction | Existing safe API projections and child task redaction, but no single descriptor-derived provider secret inventory found | OpenClaude `providerSecrets.ts` | Central descriptor-derived redaction and logs/status tests | P1 |
| Termux secure storage | 0600 file config; no native vault implementation established | OpenClaude Linux/macOS/Windows storage | Explicitly document storage assurance; do not assume desktop vault APIs exist on Termux | P0 |
| Offline behavior | Manual profile config still works | OpenCode snapshot/cache; OpenClaude static/hybrid cache | Catalog outage must not break existing configured models | P1 |

---

## 6. Proposed target architecture

This is the proposed TermAgent model. It is intentionally smaller than either upstream architecture and reuses TermAgent's daemon, provider interface, config loader, SessionStore, EventBus and task handoff.

### 6.1 Separate records

1. **Provider descriptor** — stable provider ID, label, vendor/canonical relation, default endpoint/model, supported auth methods, catalog policy, allowed adapter IDs, endpoint requirements and safe setup hints.
2. **Gateway/endpoint profile** — user's configured endpoint, selected adapter/API format, headers/body options, environment bindings, provider-specific settings and profile label. Multiple profiles may point to one provider descriptor.
3. **Protocol adapter** — explicit implementation of the existing `Provider` runtime contract, selected only by `adapterId`. It owns wire request serialization, streaming parser, usage normalization, tool-call preservation, error classification and cancellation.
4. **Integration/auth method** — provider-declared way to obtain a credential: key, environment, OAuth/device/code, command, external/ambient identity. Provider endpoint identity and authentication identity must remain decoupled.
5. **Credential/account** — opaque stable ID, integration/provider linkage, user-facing label, credential type, active selection, expiry/refresh metadata and secret value stored only in daemon-owned credential storage.
6. **Model catalog entry** — model/provider ID, provider-facing model ID, label, supported API/adapter override if necessary, capability flags, context/output limits, status/source, verified timestamp and freshness.
7. **Resolved provider route** — immutable request-time snapshot combining profile/provider descriptor, adapter, endpoint, integration/account/credential reference, provider model ID, model capabilities/limits, variant/settings, retry policy and provenance. The resolved route is passed unchanged to Agent requests and task/subagent snapshots.

These records may live in a small number of TypeScript modules/services; the separation is semantic and contract-level, not a requirement to create many microservices or new processes.

### 6.2 Authority and boundaries

- **Daemon owns** provider profile state, credential resolution, authentication attempts, model catalog cache, active account selection and route resolution.
- **Terminal and Web View own presentation only.** Both call the same authenticated, scope-checked provider APIs.
- **Agent and subagents consume immutable route snapshots.** They do not independently search configs, select credentials or reinterpret provider IDs.
- **Session events and tasks never contain raw credentials.** Status and model APIs return only credential source/type/availability and opaque safe IDs when needed.
- **Existing JSON config remains a compatibility import/export surface** during the migration. It must not be the second authority after daemon-owned provider state is introduced.

### 6.3 Dependency constraint

Keep provider transport and descriptor contracts dependency-free where possible. Do not add the OpenCode AI SDK package tree, Effect, SQLite, or OpenClaude's runtime/UI dependency graph. New auth features should be built with existing Node.js primitives and bounded HTTP/process wrappers. Any dependency proposal requires a separate proof that Node 22+/Termux ARM support, installation size, licensing and maintenance justify it.

---

## 7. Data and config migration plan

### Existing fields that must remain readable

- top-level `provider`, `model`, `baseUrl`, `apiKeyEnv`;
- `providers` map and profile fields `provider`, `model`, `baseUrl`, `apiKey`, `apiKeyEnv`;
- `temperature`, `maxTokens`, `maxOutputTokens`, `contextWindow`, `streamIdleTimeoutMs`, `extra`, `variants`;
- fallback provider list, role routes, smart-routing configuration and reasoning effort;
- provider-specific headers/options currently encoded in `extra` where applicable.

### Migration rules

1. Read old configs using an explicit versioned decoder; do not rewrite on load.
2. On migration, assign stable profile IDs while preserving existing profile names as aliases/display labels.
3. Preserve old adapter mappings for known values `openai-compatible`, `anthropic`, `gemini`.
4. For unknown legacy provider strings, do not silently reinterpret them. Provide a migration report asking the user to choose an adapter or mark a known preset; do not change the active route until confirmed. Preserve the raw legacy value so recovery is possible.
5. Keep raw `apiKey` usable during the transition. When a credential is migrated, write/verify the new credential first, persist an opaque `credentialRef`, and only then remove the legacy key from config. If storage fails, keep the old config and emit a safe warning.
6. A blank key during profile edit must continue to mean “keep current credential”, matching the current UI and tests.
7. Environment credentials must remain environment references, not copied into saved config or persisted credential storage.
8. Profile names and current model IDs must continue to resolve in smart routes, fallback lists, subagent route selection and saved task records.
9. The active route must not change until the requested new route has passed validation; in-flight requests and existing task snapshots retain their original resolved route.

### Credential storage decision still required before implementation

OpenClaude's desktop Keychain/Secret Service/Credential Locker with plaintext fallback cannot be assumed to be a secure Termux implementation. TermAgent currently guarantees file permissions (directory `0700`, file `0600`) but this is not encryption or an Android Keystore vault.

The first credential-store design must explicitly distinguish:

- native secure storage available;
- owner-only file storage available but plaintext;
- storage unavailable or permission failure.

No silent downgrade should be described as “secure”. The Termux experience must document the actual guarantee and have a recovery/export story. A future encrypted vault may be evaluated, but its key management and unlock UX must be designed before introducing encryption; storing an encryption key next to ciphertext does not improve protection.

---

## 8. Recommended implementation stages

The research stage is **14J-0**. The following stages are proposed and remain unstarted.

### 14J-A — Provider descriptor contract and registry

- Define strict TypeScript schemas/interfaces for provider, gateway/profile, adapter, auth methods, model metadata and provenance.
- Register current OpenAI-compatible, Anthropic and Gemini implementations as descriptors/adapters without changing existing behavior.
- Add duplicate ID, invalid adapter reference, invalid auth method and bad descriptor relation validation.
- Unknown provider/adapter must fail explicitly; remove catch-all fallback only after legacy mappings and migration tests are in place.
- Begin with a small hand-reviewed built-in descriptor catalog; lazy-load optional larger catalogs.

**Acceptance:** all current profile fixtures route to the same existing adapter; unknown adapter fails with an actionable typed error; no configuration migration or runtime behavior drift.

### 14J-B — Explicit protocol adapter contract and route conformance

- Make adapter ID/protocol explicit in the resolved route.
- Preserve the current `Provider.stream()` normalized events and native token count hooks as the adapter boundary.
- Formalize error categories: authentication, authorization, model-not-found, unsupported-format/capability, malformed request, rate limit, transient network/timeout, provider/server failure, interrupted/partial-stream.
- Add a standard conformance suite and migrate existing adapters into it.
- Add OpenAI Responses as a separate adapter only after baseline contract is stable; do not treat Responses-style usage aliases on Chat Completions as an implementation of the Responses protocol.

**Acceptance:** every adapter test covers URL/headers/body, fragmented stream, tool-call identity/arguments, reasoning, usage/cache, cancellation, error category and retry/fallback boundary.

### 14J-C — Immutable route resolution and task propagation

- Add `ResolvedProviderRoute` and a single resolver for default, role, smart-routing, fallback and explicit profile/model selection.
- Replace `ProviderRouter.config:any` and selection casts with typed route/config outputs.
- Resolve descriptor, adapter, endpoint, account/credential reference, model metadata, variant and capability/limit provenance once per request.
- Extend `childProviderSnapshot()` with secret-free route identity and opaque credential reference, retaining its existing one-shot pipe for memory-only secret material.
- In-flight Agent requests do not mutate when the active provider changes.

**Acceptance:** terminal, server, parent, child and background task resolve the same route; a route switch during a running turn affects only the next request boundary defined by policy; no task/session/event contains raw key material.

### 14J-D — Credential/account service and safe migration

- Define daemon-owned key/environment/opaque-credential account records and provider-declared auth methods.
- Add key entry and environment-only auth first; then OAuth/device-code/command/external methods one family at a time.
- Add create/list/get/activate/rename/remove/update and expiry/status semantics, with safe audit events and redaction.
- Implement legacy `apiKey` migration with write-before-delete and rollback/recovery rules.
- Establish Termux storage assurance and failure UX before describing any new storage as secure.

**Acceptance:** existing keys survive migration and restart; multiple accounts can exist for one integration; environment sources remain non-persisted; concurrent refresh cannot overwrite newer tokens; secret store failure never deletes last working config.

### 14J-E — Model catalog and capability metadata

- Define catalog source kinds: built-in/static, provider-native dynamic discovery, custom/manual and hybrid.
- Add provider-declared bounded discovery paths (initially authenticated OpenAI-compatible `/models` and Ollama `/api/tags`; further local providers only with tested endpoint contracts).
- Cache catalog with timestamp, source, TTL/freshness, last success and last error; stale cache remains available during temporary outages.
- Merge static metadata with dynamic inventory without asserting unsupported capabilities. Manual model IDs always remain possible.
- Map verified context/output limits into `resolveContextLimits()`; add capabilities for streaming, tools, vision, reasoning, JSON/structured outputs and modalities with explicit confidence/provenance.

**Acceptance:** model picker search/filter/selection is independent of profile CRUD; discovery is bounded and cancellable; manual model IDs work offline; an unknown capability is not treated as supported.

### 14J-F — Provider API and shared terminal/Web View UX

- Add authenticated daemon provider endpoints for descriptors, profiles, active route, auth methods/attempts, credential account metadata, catalog refresh/search/selection and safe diagnostics.
- Use explicit read/write scopes and current daemon authorization policy.
- Adapt existing `/provider` manager; expose separate `/connect` and `/models` workflows; add CLI equivalents where sensible.
- Make Web View a peer client of the same APIs, not a direct config writer.
- Test-before-save for new/edited API-key profiles; preserve previous working profile on failed probe; manual ID path if discovery fails.

**Acceptance:** terminal and Web View show matching provider/account/model state; neither sees secret values; permissions and cancellation work across clients; a daemon restart reconstructs active state.

### 14J-G — Catalog expansion and additional protocol families

- Add provider families only when a concrete descriptor, adapter and conformance fixture exist.
- Candidate ordering after OpenAI Responses: Azure OpenAI, Bedrock and Vertex based on a feasibility review of signing/auth dependencies and Termux availability; native Gemini and Anthropic remain maintained.
- Generic OpenAI-compatible gateways use explicit Chat vs Responses format and configurable per-model overrides.
- Do not promise that every vendor/gateway works because it appears in a catalog.

**Acceptance:** each marketed protocol family has request/response/stream/tool/error/auth coverage. Unsupported endpoints fail explicitly.

### 14J-H — Security, reliability and device acceptance

- Endpoint/URL validation, HTTPS defaults for remote services, loopback exceptions, redirects and response size caps, bounded discovery timeouts, cancellation and request limits.
- Credential redaction across errors, process argv/env, logs, tasks, session events, Web View status and traces.
- Error-class fallback policy: bounded transient-only fallback; auth/format/model/permission failures fail fast; never retry after partial output unless protocol guarantees safe continuation.
- Live provider-backed CLI + Web View run; daemon restart during provider generation; model-catalog outage/cache tests; OAuth refresh races; Termux setup and narrow-screen UI.

**Acceptance:** full test suite, focused provider/14J suite, build/package/browser checks, device smoke and real provider-backed testing all pass. Phase 14J cannot be declared complete based solely on mocks.

---

## 9. Test and acceptance matrix

| Area | Minimum tests |
|---|---|
| Descriptor registry | Duplicate IDs, dangling adapter/provider/model references, malformed descriptors, lazy load, deterministic lookup |
| Adapter selection | Existing OpenAI-compatible/Anthropic/Gemini unchanged; explicit Responses; unknown adapter fails; profile migration |
| HTTP protocol | URL construction, auth header modes, provider custom headers, request body, token field, extra body merge, endpoint paths |
| Stream parsing | Arbitrary chunk boundaries, comments/heartbeats, partial JSON/SSE, tool-call deltas, metadata/signatures, finish reasons, disconnect |
| Tool protocol | Tool-call/result round trip, ID preservation, argument assembly, provider-specific tool metadata passthrough |
| Model metadata | Limits and capability provenance, manual override precedence, unknown model fallback, disabled/deprecated/hide/expiry |
| Discovery | 401/403, 404 unsupported endpoint, timeout, offline, stale cache, malformed/oversized data, cancellation, local loopback |
| Credentials | Key add/update/activate/remove, env not persisted, multiple accounts, OAuth expiry/refresh race, command timeout/output size, redaction |
| Migration | Existing config with raw key, env-only profile, variants, role routing, fallback, smart routes, malformed/unknown provider, interrupted migration |
| Daemon authority | concurrent terminal/web changes, stale clients, request-time route snapshots, daemon restart, task child reuse, no raw credential in projections |
| Fallback/retry | transient retry budget, Retry-After, 429, 5xx, 401/403 fail-fast, missing model fail-fast, no retry after emitted output, user cancel |
| Mobile | narrow screen, hidden input, scrollable model catalog, search, local endpoint, no-key model, flaky network, background/resume, no browser requirement for API key |

### 14J release gates

A stage is complete only after focused tests, full repository tests, TypeScript build, distribution verification, package dry-run and documentation updates. A provider family is not “supported” until its adapter conformance suite passes. The Phase 14J final gate also requires real Termux use and a real provider-backed terminal/Web View session.

---

## 10. Explicit non-goals and guardrails

- Do not replace the Agent loop, SessionStore, EventBus, daemon or task manager.
- Do not create a new provider process/service or microservice.
- Do not add OpenCode's Effect/SQLite/AI SDK dependency stack wholesale.
- Do not copy the OpenClaude ProviderManager UI or the complete generated catalog.
- Do not silently route unknown providers to OpenAI-compatible.
- Do not infer a protocol from a model brand/name or URL alone when the user's explicit adapter selection conflicts.
- Do not store raw keys in task JSON, session events, browser state, server status, traces or logs.
- Do not remove legacy `apiKey` config until its replacement credential has been successfully persisted and verified.
- Do not make network catalog refresh mandatory for startup or manual custom-model usage.
- Do not claim desktop keychain parity on Termux without a tested platform implementation.
- Do not treat a model appearing in a public catalog as proof that the endpoint, account or capability works.

---

## 11. Research conclusion and next work item

**14J-0 is complete.** The next authorized implementation increment should be **14J-A: provider descriptor contract and registry**, beginning with a source-level inventory of every current provider ID/config value/test fixture so the legacy mapping is exhaustive. Implement the descriptor contract around the existing three adapters first; no new protocol adapter, credential migration or UI redesign should be mixed into that first increment.

Before 14J-D credential migration begins, make and document the Termux credential-storage decision. Before 14J-F adds Web View provider mutations, define the typed server API and daemon-owned mutation boundary. Keep Phase 14H and remaining 14I validation items visible and active in parallel; this research does not close either phase.

