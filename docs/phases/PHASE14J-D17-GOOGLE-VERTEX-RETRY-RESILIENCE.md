# Phase 14J-D17 — Google Vertex retry resilience

**Host implementation status: complete for this increment after build, focused/full regression and clean-extraction packaging checks.** Real Google Cloud validation and physical Termux/Android acceptance remain external gates.

## Scope

D17 hardens the existing D16 Google Vertex platform client without replacing the D15 ADC resolver, native Gemini/Anthropic transports, provider registry or authenticated daemon/SDK boundary. It also makes the existing shared retry helper reusable from provider transports.

## Implementation

- Moved the generic bounded retry implementation to `src/util/retry.ts`; `src/agent/retry.ts` remains a compatibility re-export, preserving current Agent and ProviderRouter import paths.
- Capped a parsed provider-requested retry delay at 15 minutes and treated it as a minimum over local exponential backoff.
- Added retry classification for common network-path/socket failures while suppressing abort/cancellation and explicit unsafe-partial-output cases.
- Preserved HTTP response headers when D16 Vertex platform requests construct `ProviderHttpError`, including `Retry-After`, `Retry-After-Ms` and request correlation metadata.
- Added at most two retries (three physical attempts total) for Vertex platform `GET` requests only.
- Resolves the ADC access token separately for each physical attempt so a request delayed by quota backoff can use refreshed credentials.
- Leaves POST, PATCH and DELETE untouched by the retry wrapper. This is important for potentially billable predictions/embeddings/image generation and state-changing resource operations whose delivery may be ambiguous.
- Retains caller cancellation during retry backoff and the existing per-request timeout, response-size limit, redirect rejection and no-store behavior.

## Upstream adaptation

D17 adapts OpenCode's bounded retry scheduling, provider-directed minimum delays, cancellation and conservative treatment of one-shot operations. It also follows OpenClaude's separate Vertex transport boundaries and preservation of HTTP response headers. The exact upstream implementation and deliberate differences are recorded in `docs/research/PHASE14J-D17-OPENCODE-OPENCLAUDE-RETRY-RESILIENCE.md`.

## Verification

- D17 focused reliability tests: **7/7 PASS**.
- Complete Phase 14J suite: **227/227 PASS** across 212 top-level tests and nested assertions.
- All **125** repository test files were exercised in bounded groups: **1,066/1,070 PASS**. Four pre-existing unrelated failures reproduced: `phase14d-webview.test.mjs` exact v4 stylesheet-prefix assertion; `phase14e1-permission-resolver.test.mjs` graceful shutdown timeout with one pending permission; `phase14f6-live-activity.test.mjs` external provider-thinking fixture fetch failure; and `phase14i-live-agent-multiclient.test.mjs` Undici `terminated` stream error. No D17 or Phase 14J test failed. The single `npm test` all-at-once command exceeded the execution window without a summary; every test file was subsequently exercised in bounded groups.
- `npm run build`, `node scripts/verify-dist.mjs`, CLI version `1.18.0`, every `web/app/*.js` syntax check and `npm pack --dry-run` pass. The package dry run contains **371 files**, **673,429 packed bytes** and **2,976,694 unpacked bytes**.
- Source archive: `TermAgent-1.18.0-Phase14J-D17-Google-Vertex-Retry-Resilience-2026-11-23.zip`; **1,172 entries**. It includes the 354-file compiled `dist/`, excludes top-level generated `release/`, `node_modules/`, `.git/`, `.termagent/` and root `RESUME.md`, and retains `src/release/targets.mjs`. ZIP integrity and forbidden-entry checks pass.
- Fresh extraction rebuilds, passes distribution verification, CLI/version and Web View syntax checks, the full Phase 14J suite (**227/227**) and `npm pack --dry-run`; all **354** extracted `dist/` files are byte-identical to the packaged build.

## External validation boundary

The host tests use deterministic fetch/credential fixtures. The Google Cloud CLI and local ADC file were not present in the build environment, so no live Google Cloud invocation was attempted. The tests do not prove that a real principal has Vertex permissions, that a model is enabled in a particular region, that quota retry metadata reflects a live service, or that billable operations succeed. No physical Termux/Android run is claimed in this phase report.
