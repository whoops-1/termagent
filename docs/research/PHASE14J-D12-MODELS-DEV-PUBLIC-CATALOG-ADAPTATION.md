# Phase 14J-D12 — OpenCode/models.dev public catalogue adaptation

**Date:** 2026-11-21  
**Scope:** Read-only public provider/model metadata catalog.  
**Status:** Host implementation and deterministic verification complete; live catalog and physical Termux/WebView acceptance pending.

## Upstream source inspection

### OpenCode

Repository: `anomalyco/opencode`  
Inspected at revision: `b3b30005e455b4c3fd9d551fd456ef3c830fc878`

Exact files inspected:

- `packages/core/src/models-dev.ts`
- `packages/core/src/models-dev/v1.ts`
- `packages/core/src/plugin/models-dev.ts`
- `packages/core/script/update-models-snapshot.ts`
- `services/site/src/docs/content/cli/providers.mdx`
- `services/site/src/docs/content/providers.mdx`

The inspected implementation treats the external models.dev metadata source as a distinct catalog layer, not as the executable provider registry and not as a login method. It decodes only fields the runtime consumes, skips malformed/unknown records, resolves the API implementation using explicit model/provider package metadata and API shape, and does not assume that every catalog entry has a loadable implementation.

Its cache behavior supplied the principal adaptation patterns: a versioned cache key, cached raw catalog body, ETag conditional requests, SHA-256 body digest, a five-minute refresh interval, bounded request timeout, one in-flight refresh/lock, best-effort cache writes, and use of a bundled/cache snapshot while remote refresh is unavailable. Identical catalog bodies do not trigger downstream catalog rebuilding. The V1 compatibility conversion reads provider-level and model-level `npm` values and model-level `shape`; the OpenAI SDK is treated as Responses-first unless a completions shape is explicitly declared. Unknown API packages are not treated as supported runtimes.

OpenCode's full implementation also has a bundled boot-time snapshot, a richer Effect/KV service, an experimental V2 catalog and a large SDK-entrypoint registry. TermAgent does not copy those dependencies, dynamic package loading or the provider transformation lifecycle.

### models.dev

Inspected the current `anomalyco/models.dev` repository source:

- `packages/core/src/schema.ts`
- `packages/core/src/schema-v2.ts`
- `packages/core/src/generate.ts`
- `packages/core/src/filter.ts`
- `README.md`

The stable public V1 endpoint is `https://models.dev/api.json`. The catalog separates provider identity/SDK metadata from model metadata (model type, family, release/update dates, modalities, limits, capabilities and cost). The experimental V2 schema is API/protocol-oriented and carries more granular API-specific metadata. This increment consumes the stable V1 shape to avoid coupling TermAgent to the experimental API.

### OpenClaude

Source: user-supplied OpenClaude source archive (`openclaude-main`). The previously inspected `src/utils/providerDiscovery.ts`, descriptor, registry, provider UI metadata and route metadata files reinforce the separation of provider discovery source, strategy, descriptor identity and protocol route. They do not justify converting arbitrary catalog names into executable provider descriptors.

## TermAgent adaptation

TermAgent already has a strict adapter registry, trusted provider descriptors, daemon-owned provider profiles, `provider:read`, a typed SDK, a TUI and a Web View. D12 adds one metadata service under `src/providers/public-catalog.ts`; it does not extend or bypass the executable adapter registry.

### Source and normalization

- The source URL is fixed to `https://models.dev/api.json`; callers cannot supply a URL or turn this feature into a network proxy.
- Only bounded, allowlisted public metadata is projected. Invalid providers/models are skipped independently; invalid top-level catalog shape fails closed.
- Model metadata includes identity/type/family/status and dates, context/input/output limits, modalities, tool/reasoning/structured-output/temperature/vision/audio/video capabilities and available input/output/cache prices.
- SDK package names are informational. A small explicit mapping identifies only known package/protocol shapes that correspond to TermAgent's current adapters: Anthropic Messages, Gemini native, OpenAI-compatible, and explicit OpenAI Chat Completions shape. The OpenAI SDK's default Responses shape is not mapped because TermAgent does not currently implement Responses.
- No catalog entry dynamically loads an npm package, registers a descriptor, configures an endpoint, authenticates an account or selects a model. A matching adapter is labelled a *candidate*, not a compatibility guarantee.
- Provider documentation links are retained only when they are valid HTTPS URLs without credentials, query or fragment components. Catalog endpoint/API fields and environment-variable names are not returned to clients.

### Cache and request controls

- Cache file: `~/.termagent/cache/models-dev-v1.json`.
- Cache directory/file permissions are enforced as 0700/0600 on POSIX; symlinks, non-regular files and files owned by another UID are rejected.
- The cache stores the public raw catalog, timestamp, body digest and ETag; no provider credentials or profile settings are part of it.
- Five-minute freshness, conditional `If-None-Match`, digest-aware refresh, a 12-second overall request timeout, strict UTF-8 JSON, an 8 MiB response bound and a seven-day last-known-good stale window.
- One in-flight refresh is shared by concurrent callers in a process. Cache writes are atomic; transient fetch failures preserve the last valid cache. No cache/no network means the *catalog view* is unavailable, but manually configured provider profiles and model IDs remain unchanged and usable.

### Client behavior

- `GET /api/v1/providers/catalog` lists/searches providers.
- `GET /api/v1/providers/catalog/:providerId/models` lists/searches one provider's models.
- Both routes require `provider:read`, honor client disconnect cancellation, and project no credential or profile secret data.
- The typed `TermAgentClient` exposes both queries.
- Attached and standalone terminals expose `/models catalog`; Web View provider profiles expose **Browse public model catalogue**. Search, provider drill-down and stale/fresh state are presented as metadata.
- The catalogue is observational. It does not replace provider-native D10/D11 discovery and does not alter current model selection.

## Deliberate scope boundary

D12 does not implement dynamic provider-descriptor registration, automatic profile creation, test-before-save, custom discovery headers/path rules, cloud identity (AWS/Azure/GCP), a bundled snapshot, public catalog mutations, protocol adapters not present in TermAgent, or model capability persistence back into provider profiles. Those require separate trusted configuration and validation work. The stable V1 catalog is metadata; model presence does not certify protocol compatibility, API entitlement, endpoint reachability, pricing applicability or account access.

## Verification evidence

`tests/phase14j-d12-public-provider-catalog.test.mjs` covers route/SDK parity, V1 projection and conservative adapter mapping, ETag/304, fresh caching, persisted owner-only cache, stale fallback after outage, redirect/size/content-type/JSON/shape rejection, cancellation, and the authenticated `provider:read` HTTP route. All tests use deterministic fixtures; no live models.dev catalog download has been used as a test oracle.


## Verification summary

- D12 focused regression: **13/13 assertions PASS**.
- Complete Phase 14J D1–D12 regression: **157/157 assertions PASS across 19 files**.
- Full repository inventory: **997/1,000 assertions PASS across 120 files**. The three repeatable baseline failures are the previously documented 14E.1 permission shutdown, 14F.6 initial live-activity stage delivery, and 14I multi-client live-stream failure; each was rerun in isolation.
- Build, `scripts/verify-dist.mjs`, CLI version `1.18.0`, Web View JavaScript syntax and `npm pack --dry-run` pass.
- All catalogue tests use deterministic fixture payloads and mocked fetch. No live models.dev response or physical Android/Termux/browser acceptance is claimed.
