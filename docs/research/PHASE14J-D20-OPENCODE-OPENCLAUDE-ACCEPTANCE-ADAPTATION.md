# Phase 14J-D20 — OpenCode/OpenClaude Acceptance Adaptation

D20 does not introduce a new provider protocol. It closes the gap between D19's native attachment serializers and the established TermAgent Agent/route execution path.

## Upstream behavior reviewed

OpenCode's current attachment documentation states that a client accepting a file does not guarantee that the file becomes model-visible input. Supported image/PDF types still have to satisfy the selected model/provider's input capabilities and protocol limits. Text-only models may reject image input; PDFs require PDF-capable models; unsupported audio/video and binary types are not sent as media. This is the relevant design point for D20: validate the chosen route against the requested media rather than treating UI/attachment acceptance as universal support.

The live documentation reviewed on 2026-11-27 is:

- https://github.com/anomalyco/opencode/blob/dev/services/site/src/docs/content/attachments.mdx
- https://github.com/anomalyco/opencode/tree/dev/packages/opencode/src/provider

OpenClaude references remain the exact Gemini/Vertex and message/attachment source links recorded in `PHASE14J-D19-OPENCODE-OPENCLAUDE-PROVIDER-PARITY.md`.

## TermAgent adaptation

TermAgent already has a validated provider-adapter registry and immutable provider route plans. D20 reuses those boundaries:

1. Add optional `documentInput` metadata beside the existing `imageInput` protocol capability. Missing document metadata is deliberately treated as unsupported for admission/routing; it is not inferred from a provider name.
2. Gate Agent persistence on the selected adapter's declared capability, and reject images when the selected model explicitly declares `vision: false`.
3. Pass `hasNonTextContent`, `hasImageContent` and `hasDocumentContent` to the existing per-turn routing context. Media-bearing turns prefer the existing strong smart-routing slot.
4. Filter every immutable fallback candidate, not just the first selected provider. Unknown adapters, unsupported media protocols and explicit non-vision models are removed before the provider call. A route with no compatible candidate fails closed.
5. Keep native request lowering in the existing Anthropic, Gemini/Vertex and OpenAI Chat Completions adapters; no protocol translation is moved into Agent or router code.

This is not a claim that every model behind an adapter supports every media type. OpenAI-compatible, Anthropic and Gemini descriptors are `model-dependent`; an explicit model-level vision denial is enforced for images. Provider/model size, MIME, region and account limits still apply at invocation time.

## Why not copy an upstream abstraction

OpenCode's model capability and unsupported-parts pipeline is built around its own model catalog, message types and SDK transport. TermAgent uses a small TypeScript adapter registry and canonical image/document records. Copying that stack would introduce a parallel provider/model runtime and duplicate already-working protocol serialization. The D20 change instead transfers the invariant—media capability must be checked at admission and across the full fallback plan—into TermAgent's established descriptors and route authority.
