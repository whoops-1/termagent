# Phase 14J-C — Immutable provider route resolution and task propagation

**Status:** Canonical resolver host implementation and verification complete; Phase 14J-C acceptance remains open pending physical Termux validation and remaining Phase 14H/14I integration gates.  
**Baseline:** Phase 14J-B, TermAgent 1.18.0.  
**Upstream references:** OpenCode `b659188ac8238bc1ef4f39cc41437aea0e250637`; supplied OpenClaude 0.31.0 archive.

## Upstream patterns adapted

OpenCode's `packages/core/src/model-resolver.ts` distinguishes the selected catalog reference from the API model identifier and returns a resolved runtime model with its capabilities, limits, cache/transport settings and selected variant. Its provider/integration/credential services keep provider configuration and credential material as separate concerns. OpenClaude's `src/services/api/agentRouting.ts` resolves a named agent route through explicit routing configuration and a model/provider configuration instead of inferring a route from a display label; its route metadata helpers keep route identity separate from API-format identity.

TermAgent adapts those boundaries to its existing `Provider`, `ProviderRouter`, `ProviderConfig`, `TaskManager`, and detached-worker architecture. The shared resolver composition is based on `src/providers/authority.ts`, while the existing router owns selection and per-run pinning. It does not import OpenCode's Effect/AI SDK/database stack or OpenClaude's UI/runtime.

## Implementation

- Added `src/providers/route.ts` with versioned `ProviderRouteSnapshot` identity, canonical SHA-256 fingerprinting, deep-frozen metadata snapshots, secret-free validation and integrity checks.
- A route snapshot records provider/vendor/gateway and descriptor identity, adapter/protocol, endpoint, model/variant, auth method, account and credential references, capability/provenance metadata, context/output limits and request-level generation settings.
- Raw API keys, environment variable values/names, arbitrary headers and arbitrary `extra` payloads are excluded from the route snapshot. This prevents credential material and unreviewed provider payloads from entering the durable route identity.
- `src/providers/authority.ts` composes the shared routing authority from app configuration. Both `src/server/runtime.ts` and the standalone `src/cli/repl.ts` use this factory, preventing the terminal from bypassing the route-selection system that the daemon uses.
- `src/providers/selection.ts` resolves a target consistently as a provider profile, model alias, or provider/model reference. `requireProviderTarget()` fails closed for invalid configured routes and explicit agent/command overrides instead of silently falling back to the base provider.
- The canonical resolution priority is explicit agent/command target, configured role route, eligible smart-routing route, then default provider, with configured fallback candidates owned by the router. Enabled smart routing requires both simple and strong targets to resolve. Disabled smart routing produces no synthetic routing decision.
- Each parent request creates a per-run `ProviderExecution` before context sizing and Agent execution. Its route plan and active candidate are pinned for the turn; shared router state changes cannot switch an in-flight request. Fallback changes are tracked on that run and the actual selected candidate is exposed to safe diagnostics.
- Daemon prompt handling resolves mode, role, autonomous planning target and custom-agent model override once. Standalone REPL prompt, `/auto`, skill, custom command and custom-agent paths use the same per-request resolver. Custom command model overrides take precedence over custom-agent overrides. Provider switching/profile selection rebuilds the shared authority from the new configuration.
- Parent Agent `provider.turn` diagnostics record the resolved provider, adapter/protocol, model, plan/role/source and fallback candidate/index/count. Diagnostics contain no credential values or raw config.
- Router identity/config/model projections now reflect the active concrete provider instead of exposing the internal `router` label. Child specialist/task, parallel and background launches inherit the parent execution route when launched inside a parent turn rather than independently reselecting a global subagent route.
- Route snapshots deep-freeze nested metadata, including arrays and array members. Endpoint validation accepts absolute HTTP(S) endpoints and rejects URL user-info, fragments and credential-bearing query parameters. Candidate deduplication and persisted child-task validation use canonical route identity/fingerprint.
- The resolved runtime provider config is also recursively frozen for the lifetime of the execution plan, so the adapter's actual config reference cannot be mutated after route resolution. Provider configurations are treated as immutable inputs; config updates create a new router/turn execution.
- Child route snapshots are persisted on `TaskRecord.providerRoute`; the existing safe provider config remains the worker's execution configuration. `TaskManager.createAgent()` validates snapshot integrity and endpoint/model agreement before task admission.
- The route fingerprint is included in duplicate-launch identity so two otherwise identical tasks routed to different provider accounts, protocols, models, endpoints or capability snapshots are not treated as the same launch.
- Detached workers validate the durable route snapshot against the provider actually instantiated before starting the Agent. Tampered route metadata or a changed adapter/model/endpoint fails before model execution.
- Task resume compares immutable route identity. Legacy tasks without a route snapshot retain the prior config-comparison compatibility path.
- Existing memory-only credential handoff remains unchanged: API keys are stripped from task config and route snapshots, and the secret is delivered only through the existing one-shot inherited FD 3 path. Environment-backed credentials remain resolved by the worker environment.
- Task event/public task projections do not expose the route snapshot. The route is durable task-internal metadata, not browser/client payload.

## Tests added

`tests/phase14j-c-immutable-provider-route.test.mjs` now covers:

1. Immutable, secret-free route snapshots and adapter/provider separation.
2. Stable identity across raw secret rotation, and changed identity for model/account/capability/endpoint changes.
3. Selection of the configured subagent route and deduplication by full route identity.
4. Worker route mismatch, snapshot tampering and credential-bearing endpoint rejection.
5. Durable TaskManager route persistence without API-key persistence.
6. Per-run route pinning across shared-router mutations and fallback-candidate reporting.
7. Child launches inheriting the parent turn's concrete route.
8. Parent `provider.turn` diagnostics matching the resolved route without credential leakage.
9. Shared authority validation, active provider identity and immutable adapter config references.
10. Disabled smart-routing behavior without false route decisions.

`tests/phase14j-c-parent-route-integration.test.mjs` verifies that the daemon custom-agent model override reaches the configured endpoint/model, records the corresponding explicit route diagnostic, and rejects an unknown custom-agent target before dispatch. Existing CLI end-to-end tests exercise standalone REPL/provider and `/auto` behavior. Phase 14I child-credential and completion-gate tests, plus 14J-A/B adapter contracts, remain regression requirements.

## Deliberate boundaries / remaining work

- The host implementation now routes parent requests from both daemon and standalone CLI through one shared authority and one per-run execution plan. The 14J-C acceptance gate remains open pending physical Termux/Android validation; the remaining Phase 14H and Phase 14I acceptance items are separate project gates.
- This increment does not create a new credential store, OAuth/account lifecycle, model catalog, daemon provider-management API, or provider UI. Those remain later 14J stages.
- The route fingerprint intentionally excludes secret bytes. Credential rotation is handled by the existing credential handoff/reference lifecycle; raw secret-derived hashes are not persisted.
- The current provider router may still perform its existing bounded fallback before any output. The route snapshot here freezes the selected task route; it does not redesign fallback policy or claim that a failed primary route can never transition to an already-configured backup.
- Parent-turn route diagnostics are implemented. Daemon-owned provider/account mutation APIs remain later 14J work.
- Physical Termux/Android validation is not represented by host test results.

## Host verification — refreshed 2026-11-16

- Focused 14J-C route and parent integration tests: **16/16 PASS** from a fresh extraction.
- Full repository inventory: **886/886 PASS across all 105 test files**, zero failures/skips/cancellations, executed in four bounded batches because the single aggregate command exceeded the execution window. Batch totals: 238 + 226 + 231 + 191 = 886.
- `npm run build`: PASS on Node.js `v22.16.0`, Linux `x86_64`.
- `node scripts/verify-dist.mjs`: PASS.
- `node --check` for every `web/app/*.js`: PASS (7 files).
- `node dist/index.js --version`: `1.18.0`.
- `npm pack --dry-run --json`: PASS (341 files; 545,099 bytes packed; 2,363,931 bytes unpacked).
- `npm run release:build -- android-armv7 android-arm64`: PASS; both Android target tarballs were listed and their `TARGET-INFO.json` records inspected. These are JavaScript release bundles for the declared Node runtime class, not native binaries.
- Android ARMv7 SHA-256: `ab5e2392273a5c941f23de1836fc4b079f2180632a59f390825257f5164f8562`.
- Android ARM64 SHA-256: `4408762e4dc4a9f0a554773daaf9f9e6f1b51ec28d201be8751602cbb98ac316`.
- `npm run device:smoke` with `TERMAGENT_ALLOW_NON_ANDROID=1`: PASS as a Linux x64 rehearsal (`termux:false`, zero native addons). This is not Android/Termux validation.
- `package.json`: zero runtime dependencies and zero devDependencies.
- Source-hygiene scan: no `.env`, log, package tarball, auth, SQLite, DB, or session-log artifacts found.
- Physical Termux/Android validation: **NOT RUN**; the available host is Linux x86_64 and cannot represent the user's device.
