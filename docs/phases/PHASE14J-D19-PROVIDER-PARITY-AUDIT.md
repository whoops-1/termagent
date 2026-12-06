# Phase 14J-D19 — Provider parity audit

**Status:** HOST IMPLEMENTATION, FULL PHASE/REPOSITORY REGRESSION AND RELEASE PACKAGING COMPLETE. Live provider/Termux acceptance remains external.

## Scope

Audit the existing TermAgent provider adapters against OpenCode and OpenClaude, then close concrete protocol-boundary gaps without introducing a new provider architecture.

## Changes

- `src/providers/anthropic.ts`
  - Replays signed `thinking` and opaque `redacted_thinking` blocks from canonical assistant history.
  - Captures streamed `signature_delta` and redacted-thinking blocks as indexed reasoning metadata events.
  - Lowers user images, PDF documents and text-like documents to Anthropic Messages content blocks.
  - Preserves media inside tool-result content blocks.
  - Rejects unsupported office documents and media in unsupported system/assistant positions.
- `src/providers/gemini.ts`
  - Lowers images and PDFs to Gemini `inlineData` parts.
  - Lowers text/Markdown/CSV/HTML attachments to text parts.
  - Preserves tool-result media adjacent to its function response, using nested function-response parts for Gemini 3 and a following user media turn for Gemini 2.5 compatibility.
  - Rejects unsupported office formats and system-instruction attachments.
- `src/providers/openai-compatible.ts`
  - Lowers images to `image_url` data URLs and PDFs to inline `file` parts.
  - Lowers text-like attachments to text content parts.
  - Rejects unsupported formats and attachments on non-user messages.
- `src/providers/bedrock.ts`
  - Makes unsupported system/assistant attachment positions explicit instead of silently dropping media.
- `src/agent/agent.ts`
  - Persists signature-only reasoning metadata without sending empty reasoning deltas to caller callbacks.

Research and implementation rationale: `docs/research/PHASE14J-D19-OPENCODE-OPENCLAUDE-PROVIDER-PARITY.md`.

## Test evidence

- D19 provider parity suite: **8/8 passed**.
- Complete Phase 14J family: **244/244 passed** across 229 top-level tests.
- Complete repository inventory: **1,083/1,087 passed** across all **127** test files, no skips or cancellations. The four failures are unchanged baseline cases: `phase14d-webview.test.mjs` stylesheet-foundation assertion; `phase14e1-permission-resolver.test.mjs` graceful-shutdown pending-permission timeout; `phase14f6-live-activity.test.mjs` external provider-thinking fixture fetch; and `phase14i-live-agent-multiclient.test.mjs` Undici `terminated` during stream teardown. No D19 or Phase 14J tests failed.
- `tsc -p tsconfig.json`: passed.

## Release verification

- `scripts/verify-dist.mjs`: passed; Web View JavaScript syntax checks passed; CLI version is `1.18.0`; `npm pack --dry-run` passed.
- Fresh temporary extraction: build and distribution verification passed; all compiled `dist/` files match the packaged distribution byte-for-byte.
- Fresh-extraction Phase 14J suite: **244/244 passed**.
- Release archive: `TermAgent-1.18.0-Phase14J-D19-Provider-Parity-Audit-2026-11-24-r3.zip` (**1,091 file entries**). The matching `.sha256.txt` file is shipped beside the archive.
- ZIP integrity and clean extraction passed. All **354 `dist/` files** are byte-identical after fresh-extraction rebuild. CLI version is `1.18.0`.
- Release archive excludes generated top-level `release/`, `node_modules/`, `.git/`, `.termagent/` and root `RESUME.md`; `src/release/targets.mjs` is retained.
- `npm pack --dry-run` passed (371 package files, 677.5 kB packed, approximately 3.0 MB unpacked).

## Remaining parity boundaries recorded by the audit

- OpenCode has a distinct OpenAI Responses API protocol in addition to Chat Completions. TermAgent's OpenAI-compatible adapter remains Chat Completions only; this audit does not mislabel one wire protocol as the other. A Responses adapter requires its own protocol descriptor and conformance suite.
- The current canonical attachment contract represents images and documents, not audio/video prompt assets. Gemini/Vertex audio/video inference input therefore remains unsupported through the generic session attachment path, even though separate Vertex platform embedding APIs accept audio/video inputs.
- OpenAI-compatible provider-specific structured reasoning dialects (for example, opaque Copilot/OpenRouter reasoning details) are not replayed generically because they require vendor/model metadata and cannot safely be treated as one universal signature field.
- Anthropic prompt-cache breakpoint policy and the broader OpenCode provider-specific tool/server-tool surface remain separate follow-up work; this increment preserves the current cache/tool contract rather than guessing provider semantics.

These items remain explicit follow-ups in `TODO.md`; D19 closes the confirmed media/reasoning data-loss defects found in the existing adapter paths, not every feature exposed by the upstream runtimes.

## Acceptance boundary

No live provider credentials were used. Real Anthropic, Gemini/Vertex, OpenAI-compatible gateway and Bedrock image/PDF/document invocation, live media-policy behavior, and physical Termux/Android validation remain external acceptance items. The host implementation is complete; production endpoint and device behavior are not inferred from mocks.
