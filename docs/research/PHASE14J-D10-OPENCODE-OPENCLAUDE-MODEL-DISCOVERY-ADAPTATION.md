# Phase 14J-D10 — OpenCode/OpenClaude model-discovery adaptation

**Date:** 2026-11-21  
**Scope:** Provider-native model listing for the three existing TermAgent protocol adapters.  
**Status:** Host implementation and focused verification; Android/Termux validation remains open.

## Upstream implementations inspected

### OpenCode

Repository: `anomalyco/opencode`  
Pinned revision: `b3b30005e455b4c3fd9d551fd456ef3c830fc878`

Inspected:

- `packages/core/src/models-dev.ts`
- `packages/core/src/plugin/models-dev.ts`
- `packages/core/src/models-dev/v1.ts`
- `services/site/src/docs/content/cli/providers.mdx`

The OpenCode implementation distinguishes two different concerns:

1. Provider integration (`/connect`) establishes identity and authentication.
2. Model discovery/catalog (`/models`) retrieves provider/model metadata after a provider is usable.

Its public models.dev catalog is a separately managed metadata source. The inspected implementation has tolerant schema decoding, provider/API compatibility resolution, a bundled snapshot floor, a versioned cache, a five-minute refresh interval, conditional ETag requests, body digests, refresh events, and best-effort cache writes. It skips unknown or unsupported catalog entries instead of making the entire catalog unusable. A catalog entry does not by itself make a protocol implementation available in the current build.

### OpenClaude

Source: user-supplied OpenClaude source archive.  
Inspected:

- `src/utils/providerDiscovery.ts`
- `src/integrations/descriptors.ts`
- `src/integrations/registry.ts`
- `src/integrations/providerUiMetadata.ts`
- `src/integrations/routeMetadata.ts`

The inspected discovery utilities implement bounded Ollama `/api/tags` probing and OpenAI-compatible `/models` listing, including model identity normalization, configured endpoint handling, API-key headers, and timeout/error containment. The descriptor model separates a catalog source from its discovery mechanism (`openai-compatible`, `ollama`, or custom), TTL and manual-refresh policy.

## TermAgent adaptation

TermAgent already has a registered adapter contract and a daemon-owned provider profile/router. D10 extends those existing boundaries instead of introducing a second model registry:

- `ProviderAdapter.listModels(signal)` is optional. The adapter descriptor advertises `modelDiscovery: supported` only when the implementation provides the method.
- The OpenAI-compatible adapter queries the configured base URL's `/models` endpoint with bearer authentication when configured.
- The Anthropic adapter queries `/models` with `anthropic-version`, `x-api-key`, and bounded `after_id` pagination.
- The Gemini adapter queries `/v1beta/models`, uses `x-goog-api-key`, follows bounded page tokens, and retains only models that advertise `generateContent` support.
- Adapter results pass through the existing adapter-contract proxy. It validates and allowlists model IDs, labels, owner, context/output limits and capability flags, dropping arbitrary provider response fields.
- The authenticated daemon endpoint is `GET /api/v1/providers/profiles/:name/models`; it requires `provider:read`. It resolves the saved profile and credential on the daemon, calls its registered adapter, and projects normalized metadata only.
- The typed SDK, attached TUI `/models discover`, standalone TUI discovery, and Web View profile panel all use the same adapter list operation. Web View discovery is read-only; it does not change the selected model.

## Resource and cache constraints

- Network timeout: 10 seconds.
- Response body maximum: 1 MiB, checked against both Content-Length and streamed bytes.
- Maximum projected results: 2,000 models; provider pagination is bounded to five pages of at most 1,000 entries each.
- Redirects are rejected. Remote endpoints require HTTPS; HTTP is permitted only for loopback hosts.
- Daemon discovery cache: five-minute freshness window, 24-hour maximum stale age, and 64-entry LRU-style bound.
- Cache identity includes profile, adapter, endpoint, auth/account references, and a SHA-256 credential fingerprint. The raw key/token is not used as the cache key or returned to clients.
- A failed refresh can return the last successful result while it remains within the stale-age bound. A catalog failure never overwrites the profile's manually configured model.
- A direct standalone TUI invocation performs a live provider query; the daemon-backed path additionally uses the bounded in-memory cache.

## Scope deliberately not claimed as complete

- The public models.dev/OpenCode-style cached catalog is not part of D10; it is a separate future increment.
- D10 does not yet add descriptor-specific discovery paths, arbitrary custom request headers, or Ollama `/api/tags`-specific size/family/quantization metadata. Local OpenAI-compatible servers that expose the standard `/models` endpoint can be queried through the existing adapter.
- Discovery is observational. It does not automatically select or persist a discovered model, nor does it infer protocol compatibility from a provider name.
- Cloud identity/default credentials (AWS, Azure, GCP), richer provider forms, dynamic model capability persistence, and physical Android/Termux validation remain open.

## Why this design

OpenCode's split between connection and model selection, plus its cache/stale-data policy, is retained. OpenClaude's bounded endpoint probing and descriptor-aware discovery ideas are used as references. TermAgent keeps its own dependency-free Fetch implementation, typed adapter contract, daemon route authority, existing client SDK and provider profile store. No second runtime, event bus, database, provider registry, or external dependency was added.
