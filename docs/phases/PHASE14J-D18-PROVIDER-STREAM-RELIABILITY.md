# Phase 14J-D18 — Provider stream reliability

**Status:** HOST IMPLEMENTATION, FULL REPOSITORY REGRESSION, ARCHIVE PACKAGING AND CLEAN-EXTRACTION VERIFICATION COMPLETE. Live provider/Termux acceptance remains external.

## Scope and implementation

D18 adapts the upstream retry/error handling patterns documented in `docs/research/PHASE14J-D18-OPENCODE-OPENCLAUDE-PROVIDER-STREAM-RELIABILITY.md` to existing TermAgent modules. No new dependency or parallel provider runtime was added.

- `src/agent/agent.ts` now tracks caller-visible text and reasoning for each physical provider attempt. If the provider fails after a callback has received output, the error is marked `safeToRetry: false`, preventing a replay from restarting the same answer and duplicating streamed content. Deferred text remains eligible for retry until it is actually flushed.
- `src/util/retry.ts` now examines a bounded nested `cause` chain, recognizes common Undici header/body/connect/socket failures, `EPIPE` and `ECONNABORTED`, honors abort and unsafe-retry markers throughout the chain, and classifies transient provider-native error codes. Exhausted account quota and deterministic client errors remain terminal.
- `src/providers/errors.ts` adds `ProviderStreamError`, preserving provider, native error code and optional status.
- `src/providers/openai-compatible.ts`, `src/providers/anthropic.ts`, `src/providers/gemini.ts` and `src/providers/bedrock.ts` now normalize native in-stream error messages/frames through that error type.
- D17's Vertex platform idempotency boundary is unchanged: only bounded GET reads are retried; embeddings, predictions, image generation and mutation operations are not automatically replayed.

## Test evidence

- D18-focused suite: **9/9 passed**.
- Combined D18, existing 13N-F provider reliability and D14 Bedrock regression files: **48/48 passed**.
- Complete Phase 14J suite: **236/236 passed** across 221 top-level tests and nested assertions.
- `npm run build`: passed.
- Complete repository inventory: **1,075/1,079 passed** across all **126** top-level test files, with **4 failures**, no skips and no cancellations. The failures are unchanged from D17: `phase14d-webview.test.mjs` exact stylesheet-foundation assertion; `phase14e1-permission-resolver.test.mjs` graceful-shutdown pending-permission timeout; `phase14f6-live-activity.test.mjs` external provider-thinking fixture fetch failure; and `phase14i-live-agent-multiclient.test.mjs` Undici `terminated` during live stream teardown. No D18-specific or Phase 14J test failed.
- `scripts/verify-dist.mjs`: passed; all `web/app/*.js` syntax checks: passed; CLI version: `1.18.0`; `npm pack --dry-run`: passed (371 package files, 675.1 kB packed, approximately 3.0 MB unpacked).

All 126 test files were exercised in bounded, serial groups. The four baseline failures were independently reproduced and their messages/locations match the D17 record.

## Acceptance boundary

No live provider credentials were used. Live OpenAI-compatible gateway, Anthropic, Gemini/Vertex, Bedrock, network-flap, token-refresh and quota behavior have not been independently exercised against production endpoints. Physical Termux/Android stream cancellation, memory pressure, sleep/wake and reconnect behavior remain outstanding. D18 closes host-side output replay protection and normalized native stream-error handling, not Phase 14J's external acceptance gates.


## Release verification

- Release archive: `TermAgent-1.18.0-Phase14J-D18-Provider-Stream-Reliability-2026-11-24.zip` (**1,088 file entries**). The separately supplied `.sha256.txt` checksum validates successfully.
- ZIP exclusions verified: no generated top-level `release/`, `node_modules/`, `.git/`, `.termagent/` or root `RESUME.md`; `src/release/targets.mjs` is retained.
- Fresh temporary extraction: `npm run build`, `scripts/verify-dist.mjs`, Web View JavaScript syntax checks and CLI version `1.18.0` all pass. All **354 `dist/` files are byte-identical** to the packaged distribution.
- Fresh-extraction Phase 14J suite: **236/236 passed** across 221 top-level tests.
- Packaging is complete. Live provider credentials and physical Termux/Android validation are still outstanding and are not inferred from these offline checks.
