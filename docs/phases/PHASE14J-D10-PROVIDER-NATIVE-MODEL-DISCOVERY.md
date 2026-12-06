# Phase 14J-D10 — Provider-native model discovery

**Date:** 2026-11-21  
**Status:** Host implementation, complete D1–D10 regression, repository inventory and fresh-extraction packaging verification complete; physical Termux/Android/browser acceptance pending.

## Implemented

- Added an optional `listModels(signal)` operation to the existing provider adapter interface.
- Added adapter capability metadata so discovery is advertised only for adapters that implement it.
- Implemented native model-list requests for OpenAI-compatible, Anthropic Messages and Gemini native endpoints.
- Added cursor/page-token handling with loop protection and fixed page/result limits.
- Added safe normalized model metadata: ID, label, owner where available, context window, maximum output tokens, and explicitly reported capability flags.
- Enforced strict adapter-output normalization so unknown provider response fields cannot enter the client response.
- Added an authenticated provider-profile model endpoint guarded by `provider:read`, plus typed route, SDK and client inventory registration.
- Added five-minute in-memory daemon caching, explicit refresh, bounded LRU eviction, credential-fingerprint cache isolation, and bounded stale fallback.
- Added an attached-terminal `/models discover [profile] [--refresh]` command, standalone TUI discovery, and a Web View action for read-only model discovery.
- Preserved the selected profile model. Discovery results are a listing and do not silently mutate provider configuration.

## Security and failure handling

- Credentials are resolved and used on the daemon/standalone owner side; raw credentials are not projected in discovery results.
- Redirects are rejected. Remote endpoints must use HTTPS; HTTP is restricted to loopback.
- Each response is limited to 1 MiB. Requests have a 10-second deadline, and model pagination/results are bounded.
- Cancellation propagates through the adapter and HTTP request. A disconnected HTTP client aborts the provider request.
- A stale result is returned only when the previous successful result is at most 24 hours old. Authentication/network/catalog failure does not erase the configured model.
- Discovery endpoint errors map to gateway/timeout status codes rather than appearing as daemon-internal failures.

## Upstream research

See `docs/research/PHASE14J-D10-OPENCODE-OPENCLAUDE-MODEL-DISCOVERY-ADAPTATION.md` for the exact OpenCode revision, OpenClaude source files, adaptation decisions and explicit non-goals.

## Verification

D10 focused suite: **11/11 PASS**. The complete D1–D10 provider/authentication group passes **136/136 across 17 files**; CLI/input/provider-UI compatibility passes **34/34 across 5 files**. Repository inventory: **118 test files / 979 assertions; 976 pass, 3 fail**. The three failures are the same previously documented baseline issues: `phase14e1-permission-resolver.test.mjs` graceful shutdown timeout, `phase14f6-live-activity.test.mjs` first-stage fixture fetch, and `phase14i-live-agent-multiclient.test.mjs` live stream termination. A transient plugin-hook `EPIPE` appeared only under a four-worker run and passed in isolation and in the complete final batch rerun. `npm run build`, `node scripts/verify-dist.mjs`, CLI version `1.18.0`, all Web View JavaScript syntax checks and `npm pack --dry-run` pass. The source archive `TermAgent-1.18.0-Phase14J-D10-Provider-Native-Model-Discovery-2026-11-21.zip` contains 1,123 entries (3,771,392 bytes compressed), includes 356 `dist/` entries and `src/release/targets.mjs`, and excludes the top-level generated `release/`, stale nested project duplicate, `node_modules/` and root `RESUME.md`. `unzip -t` passes. Fresh extraction rebuild, dist verification, CLI `1.18.0`, all Web View JavaScript syntax checks, D1–D10 **136/136**, and package dry-run (353 files) pass. Physical Termux/Android/browser validation remains pending.

## Remaining acceptance

- Physical Termux/Android validation of provider-native discovery over the supported protocols remains open.
- Rendered-browser behavior and real provider endpoint acceptance remain open.
- Exercise provider-native discovery on a physical Android/Termux device and browser. Host-side tests do not establish those device behaviors.
- Public models.dev catalog refresh, descriptor-specific custom discovery paths/headers, cloud identity, persistent discovery metadata/capability provenance and model selection remain future Phase 14J work.
