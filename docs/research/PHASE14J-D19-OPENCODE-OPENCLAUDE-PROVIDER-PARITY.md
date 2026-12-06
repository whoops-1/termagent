# Phase 14J-D19 — OpenCode/OpenClaude provider parity audit

**Research date:** 2026-11-24  
**Implementation target:** TermAgent 1.18.0, Phase 14J-D19  
**Audit focus:** canonical attachment lowering, Anthropic signed reasoning replay, and unsupported-media behavior.

## Upstream implementation reviewed

### OpenCode

Reviewed the current `dev` implementations:

- `packages/ai/src/protocols/anthropic-messages.ts`
- `packages/ai/src/protocols/openai-chat.ts`
- `packages/ai/src/protocols/gemini.ts`
- `packages/ai/src/protocols/utils/gemini-generate-content.ts`
- `packages/ai/src/protocols/bedrock-converse.ts`

Relevant implementation patterns:

- Anthropic Messages lowers image media to base64/URL/file image blocks, PDF and text documents to document/text blocks, tool-result media to native nested content, signed thinking to `thinking` blocks, and opaque safety-filtered reasoning to `redacted_thinking`. It retains the reasoning signature across streamed `signature_delta` events and reattaches it when the reasoning block closes.
- OpenAI Chat Completions lowers images to `image_url` parts, PDFs to inline `file` parts, and rejects media formats that the protocol does not support. Tool-result files are handled as a following user attachment turn rather than serialized as base64 text.
- Gemini Generate Content lowers images and supported media to `inlineData`/`fileData`, preserves `thoughtSignature` on reasoning and function-call parts, and uses model-aware handling for media returned by tools.
- Bedrock Converse has a provider-specific media lowering path; system content and assistant-history content are not interchangeable with user/tool-result media blocks.

### OpenClaude

Reviewed current `main` implementations and tests:

- `src/services/api/geminiVertexClient.ts`
- `src/services/api/geminiVertexClient.test.ts`
- `src/utils/messages.ts`
- `src/utils/conversationRecovery.ts`
- `src/bridge/inboundMessages.ts`
- `src/utils/attachments.ts`

OpenClaude confirms two important compatibility rules: Gemini/Vertex tool-call thought signatures must be replayed unchanged, and Anthropic thinking/redacted-thinking blocks are structured history that must not be flattened into ordinary text. Its media pipeline keeps image bytes as native image content and reports unsupported/invalid attachments rather than pretending they were sent.

## TermAgent audit findings

The D18 baseline already had canonical attachment fields (`ChatMessage.images`, `ChatMessage.documents`), provider-specific Bedrock media lowering, Gemini Vertex tool-call signatures, and ordered Bedrock reasoning parts. However:

1. Anthropic Messages silently omitted user/tool-result images and documents, and omitted signed/redacted reasoning from assistant history. Its stream parser emitted reasoning text but discarded `signature_delta` and `redacted_thinking` metadata.
2. Gemini/Vertex silently omitted canonical image and document attachments from user/tool messages.
3. OpenAI-compatible Chat Completions sent canonical attachment metadata fields without lowering them to `image_url` or inline PDF `file` parts.
4. Several adapters could silently ignore attachments placed in system or unsupported assistant-history positions.

These were actual adapter-boundary losses: the session retained attachment data, but the provider request did not contain it.

## Audited but intentionally not conflated with existing protocols

- OpenCode exposes OpenAI Responses as a distinct protocol from Chat Completions. TermAgent's current OpenAI-compatible adapter is Chat Completions; D19 does not route Responses requests through that adapter.
- The current canonical attachment contract carries images and documents, not audio/video inference assets. Vertex platform embeddings support a separate multimodal API, but that does not imply generic Gemini chat audio/video support.
- OpenAI-compatible structured reasoning metadata has vendor/model-specific dialects (including opaque fields); D19 does not invent a universal mapping from Anthropic/Vertex signatures.
- Prompt-cache breakpoint placement and provider-hosted/server-tool protocols require explicit model/provider metadata and remain outside this adapter media fix.

## Adaptation implemented

1. **Anthropic Messages:** lower images to native base64 image blocks, PDFs to native document blocks, and text/Markdown/CSV/HTML attachments to text blocks. Tool-result media remains nested in `tool_result.content`. Replay only signed thinking blocks and opaque redacted-thinking blocks; unsigned historical reasoning is omitted because model-specific signature requirements are not available in the current profile contract. Capture streamed `signature_delta` and `redacted_thinking` as reasoning metadata events with stable block indices.
2. **Gemini and Vertex:** lower images to `inlineData`, PDFs to `inlineData`, and text/Markdown/CSV/HTML documents to text parts. Media in tool-result turns is retained adjacent to the function response. Unsupported office formats fail explicitly instead of being silently dropped.
3. **OpenAI-compatible Chat Completions:** lower images to data-URL `image_url` parts, PDFs to inline `file` parts, and text-like documents to text parts. Unsupported formats and attachments on non-user messages fail explicitly.
4. **System/assistant media boundaries:** reject media in protocol positions that the implemented adapter does not lower, rather than returning a request that silently loses it. Bedrock's existing user/tool-result media behavior remains intact.
5. **Agent reasoning callbacks:** signature-only reasoning metadata is persisted into the assistant history but does not publish an empty reasoning delta to caller callbacks or mark caller-visible output as started.

No new dependency, provider runtime, or public API contract version was introduced.

## Verification

The D19 regression suite covers Anthropic signed/redacted reasoning replay, Anthropic/Gemini/OpenAI-compatible attachment lowering, explicit rejection of unsupported document formats and invalid message positions, and persistence of signature-only reasoning metadata. Full Phase 14J and repository test results are recorded in `docs/phases/PHASE14J-D19-PROVIDER-PARITY-AUDIT.md` after the final regression and packaging pass.

## Upstream source links

- OpenCode Anthropic Messages: <https://github.com/anomalyco/opencode/blob/dev/packages/ai/src/protocols/anthropic-messages.ts>
- OpenCode OpenAI Chat: <https://github.com/anomalyco/opencode/blob/dev/packages/ai/src/protocols/openai-chat.ts>
- OpenCode Gemini: <https://github.com/anomalyco/opencode/blob/dev/packages/ai/src/protocols/gemini.ts>
- OpenCode Gemini media lowering: <https://github.com/anomalyco/opencode/blob/dev/packages/ai/src/protocols/utils/gemini-generate-content.ts>
- OpenCode Bedrock Converse: <https://github.com/anomalyco/opencode/blob/dev/packages/ai/src/protocols/bedrock-converse.ts>
- OpenClaude Gemini/Vertex client: <https://github.com/Twigpine/openclaude/blob/main/src/services/api/geminiVertexClient.ts>
- OpenClaude Gemini/Vertex tests: <https://github.com/Twigpine/openclaude/blob/main/src/services/api/geminiVertexClient.test.ts>
- OpenClaude message history handling: <https://github.com/Twigpine/openclaude/blob/main/src/utils/messages.ts>
- OpenClaude conversation recovery: <https://github.com/Twigpine/openclaude/blob/main/src/utils/conversationRecovery.ts>
