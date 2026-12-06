# Phase 14J-D12 — Public provider/model catalogue

**Date:** 2026-11-21  
**Status:** Host implementation, full source-tree verification, source-archive packaging and fresh-extraction verification complete. Live models.dev/Termux/WebView acceptance remains pending.

## Implemented

Added a separate read-only models.dev V1 catalog service without making external provider metadata executable configuration.

- Fixed source: `https://models.dev/api.json`.
- Normalized provider/model catalog with model type, family, status, dates, limits, modalities, capabilities and available token prices.
- Conservative mappings to existing TermAgent adapter IDs based on known SDK package/protocol metadata. The official OpenAI SDK's default Responses shape is not marked compatible; only explicit Chat Completions shape is a candidate.
- Provider and model search with bounded pagination.
- Persistent `~/.termagent/cache/models-dev-v1.json`, owner-only POSIX directory/file permissions, atomic replacement, ETag conditional fetch, SHA-256 digest, five-minute freshness and seven-day stale fallback.
- Twelve-second request deadline, 8 MiB body cap, UTF-8/JSON validation, redirect rejection and caller cancellation.
- Authenticated `provider:read` APIs, typed SDK methods, terminal `/models catalog`, standalone terminal catalog lookup, and Web View Browse/Search/Provider/Model catalogue views.
- Catalog reads never expose env-variable names, credentials, endpoint fields or provider profile secrets. They do not create descriptors, dynamically import npm packages, save provider profiles or change the selected model.

## Upstream adaptation

See `docs/research/PHASE14J-D12-MODELS-DEV-PUBLIC-CATALOG-ADAPTATION.md`. The implementation adapts OpenCode's stable catalog schema normalization, package/shape-aware compatibility, ETag/digest refresh and last-known-good cache policy. It keeps TermAgent's existing Node/Fetch runtime, credential boundary, adapter registry, daemon authorization and peer clients. The OpenClaude descriptor/discovery split is retained; no arbitrary descriptor or endpoint is created from public catalog data.

## Verification

- TypeScript build: PASS.
- D12 public-catalog tests: **13/13 PASS** (including nested cases).
- All Web View `web/app/*.js` syntax checks: PASS.
- The complete Phase 14J D1–D12 regression group passes **157/157 assertions across 19 test files**. The full repository inventory passes **997/1,000 assertions across 120 test files**; three previously documented baseline failures remain and reproduced in isolation: 14E.1 permission shutdown, 14F.6 initial live-activity stage delivery, and 14I multi-client live streaming. Build, `scripts/verify-dist.mjs`, CLI version `1.18.0`, all `web/app/*.js` syntax checks and `npm pack --dry-run` (355 files) pass. The source archive contains **1,046 entries** (338 compiled `dist/` files and 171 `src/` files), retains `src/release/targets.mjs`, and excludes the top-level generated `release/`, stale nested project copy, `node_modules/` and project-root `RESUME.md`. Fresh extraction rebuilds, verifies `dist/`, reports CLI `1.18.0`, passes the complete Phase 14J suite **157/157**, passes Web View syntax checks and passes `npm pack --dry-run` (355 files). Working-tree and extracted `dist/` trees are byte-identical.
- Tests use deterministic fixture catalogs and mocked fetch. No real models.dev response, real provider credential or physical Termux/WebView test is claimed.

## Remaining

- Live models.dev endpoint/response-size and schema smoke test.
- Physical Termux/Android and rendered mobile Web View checks.
- No bundled snapshot is supplied; a first catalog view without network/cache reports an error, while manually configured provider profiles remain unaffected.
- Cloud identity, broader authenticated provider discovery and persistent profile-level model-capability provenance remain future 14J work.
