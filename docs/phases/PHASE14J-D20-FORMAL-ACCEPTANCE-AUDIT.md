# Phase 14J-D20 — Formal Acceptance Audit

**Date:** 2026-11-27  
**Baseline:** checksum-verified TermAgent 1.18.0 D19 source archive  
**Status:** host implementation and acceptance evidence complete for this increment; live cloud and physical-device acceptance remain open.

## Objective

Audit the D1–D19 provider platform against the actual execution path and repository tests. The purpose was to verify that provider capabilities work through the existing Agent, immutable route authority and protocol adapters—not only in direct adapter unit tests—and to correct acceptance defects found without creating a parallel provider runtime.

## Upstream implementation review

D20 re-read the existing D19 OpenCode/OpenClaude protocol-parity research and inspected OpenCode's current attachment documentation. The upstream contract makes an important distinction: accepting an attachment in the client does not prove the selected model/provider can consume it; format and capability checks must be performed against both the protocol and model/provider constraints. OpenCode documents model-dependent image/PDF input and rejects unsupported media rather than treating every attachment as universally valid. OpenClaude's Gemini/Vertex transport and message handling remain the reference for native `inlineData` and durable attachment/reasoning behavior. See the links in `docs/research/PHASE14J-D19-OPENCODE-OPENCLAUDE-PROVIDER-PARITY.md` and the D20 research note.

TermAgent adapts that principle to its existing architecture: protocol support is declared by the registered adapter, model-level vision denial is respected, and route planning removes media-incompatible fallback candidates. No OpenCode/AI SDK runtime or new dependency is copied into TermAgent.

## Findings and implementation

### 1. D19 attachment lowering was unreachable through the normal Agent path

The D19 adapters correctly lowered canonical media to native Anthropic Messages, Gemini/Vertex Generate Content and OpenAI Chat Completions parts. However, the earlier D14 Agent admission guard still allowed newly submitted image/document attachments only for Amazon Bedrock. Direct adapter tests therefore passed while normal Agent execution rejected the other three providers.

**Correction:** `src/agent/agent.ts` now resolves the registered adapter and validates the requested image/document types against its declared protocol capabilities before any media is persisted. It also rejects image input when the selected model configuration explicitly declares `vision: false`. The canonical attachment payload then follows the existing Agent-to-adapter path. The registry adds the optional `documentInput` capability and declares the existing native behavior: model-dependent support for OpenAI-compatible, Anthropic and Gemini/Vertex; supported for Bedrock.

### 2. Media turns did not provide routing context to smart routing

Before D20, smart routing only saw prompt text. An image/PDF-only or media-centric turn could therefore be classified as a simple text prompt.

**Correction:** Agent turn context now carries `hasNonTextContent`; runtime route creation carries image/document-specific flags. The existing smart router selects its strong model when non-text attachments are present.

### 3. A fallback route could select a provider unable to accept the media

Validating only the initial provider did not constrain the immutable candidate plan. A permitted pre-output fallback could still select an unknown or text-only adapter for the same image/document request.

**Correction:** `ProviderRouter.resolveRoute()` now filters candidates using the registered adapter's image/document protocol capabilities and the selected model's explicit `vision: false` declaration. Media-incompatible candidates are excluded from the immutable route plan. When no compatible configured route remains, resolution fails before the first provider request with an explicit image/document capability error. Text-only requests retain their existing candidate behavior and order.

### 4. Four previously known repository test failures were stale or violated a stylesheet-prefix contract

- `phase14d-webview.test.mjs`: attachment-specific CSS had been inserted inside the prototype stylesheet foundation, breaking the exact v4-prefix contract. The attachment rules were moved into the extension section, preserving both styling and the original prefix.
- `phase14e1-permission-resolver.test.mjs`: the shutdown test stubbed the stable `ProviderRouter` facade rather than the selected provider instance. It now stubs the existing `select("building").provider` seam.
- `phase14f6-live-activity.test.mjs`: same stale facade stub; it now stubs the selected provider.
- `phase14i-live-agent-multiclient.test.mjs`: same stale facade stub; it now stubs the selected provider.

These test fixes preserve production routing behavior and make the simulations exercise the execution path that the runtime actually invokes.

## Files changed

- `src/providers/descriptors.ts` — optional document-input protocol capability.
- `src/providers/registry.ts` — validation and declarations for document-input support.
- `src/agent/agent.ts` — adapter-based admission, model vision denial and media turn context.
- `src/providers/router.ts` — immutable route candidate filtering for image/document requests.
- `src/server/runtime.ts` — image/document flags in route creation.
- `src/session/media.ts` — provider-neutral attachment size/count validation messages.
- `web/app/styles.css` — restore exact prototype stylesheet prefix and retain attachment styles in extensions.
- `tests/phase14j-d20-acceptance.test.mjs` — six end-to-end/regression tests.
- `tests/phase14e1-permission-resolver.test.mjs`, `tests/phase14f6-live-activity.test.mjs`, `tests/phase14i-live-agent-multiclient.test.mjs` — stub the selected provider rather than the stable router facade.
- `docs/phases/`, `docs/research/`, `ARCHITECTURE.md`, `TODO.md`, `PROGRESS.md`, and `CHANGELOG.md` — audit record and status updates.

## Verification evidence

- D20 focused acceptance: **6/6 PASS**.
- Complete Phase 14J test family after the final route-filter change: **250/250 PASS**, zero failures, skips or cancellations.
- Full repository inventory: all **128** root test files completed before the final route-filter regression was added: **1,092/1,092 PASS**. This includes the four formerly failing files. After the last route-filter/test addition, the complete Phase 14J suite was rerun and passed 250/250; a second all-repository invocation exceeded the execution window in a multi-file batch, so a final post-change repository-wide aggregate is not claimed.
- The four previously failing files were each run separately after their corrections and passed: Web View **8/8**, permission resolver **9/9**, live activity **2/2**, multi-client **1/1**.
- Source build, `scripts/verify-dist.mjs`, all `web/app/*.js` syntax checks, CLI `1.18.0`, and npm package dry-run (**371 files; 678,406 packed bytes; 2,997,235 unpacked bytes**) pass.
- Release archive `TermAgent-1.18.0-Phase14J-D20-Formal-Acceptance-Audit-2026-11-27.zip`: **1,094 entries**. A matching `.sha256` sidecar is supplied with the archive.
- The archive excludes generated top-level `release/`, `node_modules/`, `.git/`, `.termagent/` and root `RESUME.md`; it retains `src/release/targets.mjs`. ZIP integrity and exclusions pass.
- Fresh extraction build, distribution verification, Web View JS syntax, CLI `1.18.0`, npm pack dry-run and Phase 14J **250/250** pass. All **354** compiled `dist/` files are byte-identical to the packaged source tree.
- The repository remains dependency-free at runtime; no provider SDK/runtime was added.

## Acceptance boundary and remaining work

D20 verifies host-side capability admission, adapter lowering reachability, media-aware smart routing, immutable fallback filtering and the identified repository regressions. It does **not** claim live-provider acceptance or physical Termux/Android acceptance.

The larger Phase 14J gaps remain: a distinct OpenAI Responses API adapter; canonical generic audio/video inference attachments; provider-specific opaque reasoning dialects; expanded Anthropic prompt-cache breakpoint policy; and broader provider/server-tool protocol coverage. Live Azure/AWS/Vertex identities, project IAM, billing/quota and real-model invocation still require cloud credentials and environments. Phase 14H controlled compaction/tokenizer/headroom benchmarks and Phase 14I provider-backed browser/terminal, daemon-restart, network-interruption and physical-device tests remain separate acceptance work.

## Upstream references

- OpenCode attachment behavior and the requirement to match supported formats against provider/model capabilities: https://github.com/anomalyco/opencode/blob/dev/services/site/src/docs/content/attachments.mdx
- OpenCode provider transform/model capability handling (upstream source; capability model is used as design reference, not imported as a dependency): https://github.com/anomalyco/opencode/tree/dev/packages/opencode/src/provider
- OpenClaude Gemini/Vertex and attachment/message handling: see the exact source links in `docs/research/PHASE14J-D19-OPENCODE-OPENCLAUDE-PROVIDER-PARITY.md`.
