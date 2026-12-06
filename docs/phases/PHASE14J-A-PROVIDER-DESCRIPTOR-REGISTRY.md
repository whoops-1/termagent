# Phase 14J-A — Provider descriptor contract and strict adapter registry

**Project:** TermAgent 1.18.0  
**Status:** Host implementation and verification complete; Termux validation pending  
**Started:** 2026-11-14  
**Upstream research:** `docs/research/PHASE14J-UPSTREAM-RESEARCH-AND-GAP-ANALYSIS.md`

## Objective

Introduce an extensible provider descriptor and protocol adapter contract without replacing TermAgent's existing provider implementations, router, profile store, runtime, or worker credential handoff. Provider identity must no longer imply a wire protocol. Unknown protocol/adapter selection must fail explicitly instead of falling through to OpenAI-compatible behavior.

## Upstream sources inspected and decisions

### OpenClaude 0.31.0 — adapt

Inspected the supplied source archive's:

- `src/integrations/descriptors.ts`
- `src/integrations/registry.ts`
- `src/integrations/routeMetadata.ts`
- `src/integrations/providerUiMetadata.ts`
- `src/utils/providerDiscovery.ts`
- `src/utils/providerValidation.ts`
- `src/utils/providerProfile.ts`
- `src/utils/providerSecrets.ts`

Adapted the descriptor/registry split, separate provider identity from API-format selection, declared authentication methods, route metadata, and validation of descriptor-to-transport relationships. Deferred broad provider and model catalogs, OAuth implementations, and secret-store behavior to their later Phase 14J stages. OpenClaude's broader integration/UI/runtime structures were not imported.

### OpenCode — adapt

Inspected source snapshot `b659188ac8238bc1ef4f39cc41437aea0e250637`, including `packages/core/src/provider.ts`, `model.ts`, `models-dev.ts`, `integration.ts`, `credential.ts`, `plugin/provider.ts`, `config/plugin/provider.ts`, and the provider connect state machine. Adapted the conceptual separation between provider descriptor, model, authentication integration, account/credential and actual provider implementation. Deferred its database/Effect service graph, AI SDK package loader, credential store and OAuth/connect UX; those do not fit TermAgent's current Node-only and dependency-light architecture as direct imports.

### LaudaCode — preserve/adapt

Inspected `src/cli.rs`, `src/main.rs`, `src/repl.rs`, `src/api.rs`, `src/config.rs`, and README. Retained the compact provider profile and Termux-first management direction. Its OpenAI-compatible endpoint workflow is not treated as proof of native protocol coverage.

## TermAgent implementation

### New descriptor contract — `src/providers/descriptors.ts`

Defines:

- `ProviderProtocol`: explicit current protocols plus an extensible string type for future registered adapters.
- `ProviderAuthMethod`: declared auth method vocabulary (API key, environment, no-key, OAuth, device code, command, cloud identity, custom).
- `ProviderDescriptorKind`: vendor, gateway or custom.
- `ProviderDescriptor`: user-visible identity, descriptor-to-adapter link, protocol, supported auth methods and optional endpoint/model defaults.
- `ProviderAdapterDescriptor`: executable adapter identity and protocol-level feature declarations.
- `ProviderProfileMetadata`: descriptor/vendor/gateway identity, adapter/protocol, account and credential references, custom headers, model capabilities, and metadata provenance.
- `ProviderModelCapabilities` and provenance types. Missing capability values remain unknown rather than false.

The auth vocabulary and account references are schema metadata only at this stage; they do not claim that OAuth, device-code, command or cloud-identity authentication is implemented.

### Strict adapter registry — `src/providers/registry.ts`

- Replaces the previous three-branch plus catch-all factory with two registries: executable protocol adapters and user-facing provider descriptors.
- Registers the existing OpenAI-compatible Chat Completions, Anthropic Messages and Gemini native adapters.
- Registers corresponding generic/vendor descriptors.
- Supports explicit custom adapter and descriptor registration without changing the provider factory.
- Rejects duplicate IDs, invalid IDs, malformed capability declarations, invalid/empty auth method lists, unknown adapter references, descriptor/protocol mismatches and inconsistent profile selection.
- `createProvider()` normalizes `adapterId` and `protocol` in the resolved config and preserves the selected provider identity separately.
- Exposes `UnsupportedProviderAdapterError` (`ERR_UNSUPPORTED_PROVIDER_ADAPTER`) for unknown adapters.
- Retains the old `provider` selector and the legacy default when the selector is absent. An unrecognized non-empty legacy selector now fails rather than silently choosing OpenAI Chat Completions.

### Profile/config compatibility

- `ProviderProfile` and `ProviderConfig` accept the optional descriptor metadata contract.
- Provider edits preserve unexposed metadata, variants, limits, extra settings, custom headers, key/key-environment fields and other existing profile fields.
- Descriptor switching clears stale vendor/gateway/provider identity when it no longer matches the selected descriptor.
- Existing custom vendor identities can still be edited when the profile already records a registered `adapterId`; this is not a global inference rule for unknown provider IDs.
- `src/cli/ui.ts` obtains its provider choices and default endpoints from the descriptor registry instead of duplicating a hardcoded list.
- Child route equality includes descriptor/adapter/protocol, provider/vendor/gateway, auth/account/credential references, endpoint/model, model settings and capability/extra/header metadata. Environment-vs-in-memory credential delivery remains equivalent when the logical account/route is unchanged; secret material is not compared or serialized. Child snapshots reject credential-bearing custom header names until the credential service can hand them off through a secret reference; existing `apiKey`/`apiKeyEnv` + inherited-fd behavior remains authoritative.

## Existing behavior preserved

The three original adapter classes and their request, SSE, tool-call, usage, retry and cancellation behavior are unchanged. No new runtime dependency was added. The existing `TaskManager` inherited-fd credential transfer remains the only child-worker secret handoff. No model discovery API, auth credential store, OAuth flow, provider mutation API, Responses adapter or additional provider protocol has been added.

## Acceptance tests added

`tests/phase14j-a-provider-descriptor-registry.test.mjs` verifies:

1. the three existing adapters and their explicit protocol contracts are registered;
2. all three legacy adapter selectors continue to construct the same adapter classes;
3. unknown provider selectors are rejected instead of receiving the OpenAI-compatible adapter;
4. provider/vendor identity can be independent from adapter/protocol identity;
5. protocol and descriptor selection mismatch and unsupported auth declarations fail;
6. a custom adapter and descriptor can register and be selected without changing the factory;
7. duplicate, malformed capability, missing factory, invalid auth and invalid descriptor registrations fail;
8. profile edits preserve hidden metadata and stale identity is cleared on a descriptor switch;
9. child task route equality notices changes in adapter, descriptor, account, credential reference, auth method, endpoint, model settings and capabilities.

Existing provider, profile manager, routing and child-credential regression suites are retained as compatibility tests.

## Scope limits / remaining gaps

- The registry is currently process/module-owned; daemon mutation APIs and shared terminal/Web View provider state are later 14J-F work.
- Only three built-in descriptors/adapters exist. There is no broad vendor catalog yet.
- OpenAI Responses, Azure OpenAI, Bedrock, Vertex, local discovery and other protocols are not implemented by this stage.
- Auth method types beyond API key/environment/no-key are declarative only.
- There is no dedicated credential vault or multiple-account lifecycle yet.
- Custom headers/capabilities/provenance are accepted as profile metadata but are not yet validated/applied by every adapter. Credential-bearing custom header values are not a supported secret transport and child-task snapshot creation fails closed for sensitive header names.
- The current provider manager does not expose all new metadata as editable fields yet.

## Verification record — 2026-11-14

- Focused provider/registry/profile/routing/child-credential regression group: **29/29 PASS**.
- Entire repository test inventory: **856/856 PASS across all 102 test files**, executed in five bounded batches to avoid the aggregate runner's command timeout.
- One unrelated concurrent-lock test (`phase1-hardening.test.mjs`, concurrent turns on one session) emitted an `ELOCKED` unhandled rejection on the first batch run. The file passed independently at serial concurrency (**27/27**), and the complete first batch passed on rerun (**162/162**). The final batch totals are 856 passing tests and zero remaining failures/skips.
- `npm run build`: PASS.
- `node scripts/verify-dist.mjs`: PASS.
- `node --check` for every `web/app/*.js`: PASS.
- `node dist/index.js --version`: `1.18.0`.
- `npm pack --dry-run --json`: PASS; 335 files, 535,402 bytes packed, 2,322,309 bytes unpacked.
- Source-hygiene scan: no `.env`, log, temporary, `.tgz`, auth database or session-log artifacts found.
- Source archive ZIP integrity: PASS; extracted artifact reports version `1.18.0` and passes `scripts/verify-dist.mjs` again.
- No package dependency was added.

Source archive: `TermAgent-1.18.0-Phase14J-A-Provider-Descriptor-Registry-2026-11-14.zip`

The aggregate `node --test --test-concurrency=4 tests/*.test.mjs` invocation exceeded the environment command window without a final TAP summary; all 102 files were subsequently completed in bounded batches as recorded above.

Physical Termux validation applies to the earlier 14I-K build only. This 14J-A build has not yet been installed or tested on Android. The terminal provider picker changes are small and registry-driven, but compatibility on the user's Android/Termux installation remains an explicit rollout check.
