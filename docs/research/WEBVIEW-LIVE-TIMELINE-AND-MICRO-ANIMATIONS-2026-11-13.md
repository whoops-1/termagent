# Web View live transcript and micro-animation research — 2026-11-13

## Ordered tool-call placement

### OpenCode

Reviewed OpenCode at commit `f6e0c2d0833ffe772035f221fed923e1cd5fb408`:

- `packages/session-ui/src/tools/tool-renderer.tsx`
- `packages/session-ui/src/message/current-tool-state.ts`
- `packages/session-ui/src/timeline/file-changes.stories.tsx`

OpenCode's UI renders tool calls as typed parts inside the session's ordered assistant content. Streaming and settled tool state are normalized by call identity and displayed in that content timeline; tool cards are not appended as an unrelated activity area after the response. TermAgent adopts the relevant principle in its existing lightweight browser: one bounded ordered sequence of text, reasoning and tool-call blocks, anchored directly after the latest user prompt while a run is active. `callId` remains the stable update identity. No OpenCode frontend framework, store or dependency is imported.

Source links:

- https://github.com/anomalyco/opencode/blob/f6e0c2d0833ffe772035f221fed923e1cd5fb408/packages/session-ui/src/tools/tool-renderer.tsx
- https://github.com/anomalyco/opencode/blob/f6e0c2d0833ffe772035f221fed923e1cd5fb408/packages/session-ui/src/message/current-tool-state.ts
- https://github.com/anomalyco/opencode/blob/f6e0c2d0833ffe772035f221fed923e1cd5fb408/packages/session-ui/src/timeline/file-changes.stories.tsx

### TermAgent ordering adaptation

The foreground client uses the prompt POST stream as its single ordered source for the active run. It does not mix a separately buffered EventBus copy into that same stream, because independent transports can arrive in different orders. Other attached clients continue to consume the ordered EventBus path. Durable lifecycle records and the canonical snapshot remain the reconciliation authority.

At render time, canonical history is split at the latest user prompt. While an ordered live sequence exists, it is inserted immediately after that prompt and before partial assistant snapshots from the same turn. This avoids a partially refreshed canonical tool call appearing above the foreground text that preceded it. On settlement, canonical history takes over; any stream suffix not represented by the snapshot stays visible as a bounded recovery fallback.

## Activity loader component research

Uiverse's loader collection offers CSS and Tailwind loader components, including a dark-themed listing. Its site states that published UI elements are MIT licensed. The user supplied several Uiverse examples; those informed the selected compact motifs rather than adding a UI library or copying full component structures.

Reviewed:

- Ripple grid motif by AlexRuix.
- Honeycomb motif by Boryana Krasteva.
- Matrix columns motif by Shoh2008.
- Box-movement motif by AlexRuix.
- Nawsome's larger Banter loader; not selected because its 72px footprint is too large for the Web View's 18–24px status slots.

The production adaptations are monochrome (`currentColor`), compact, CSS-only, and respect `prefers-reduced-motion`. They are classified by activity: exploration/search, delegation/subagents, file mutation, terminal/shell, permission, question, verification and general thinking. The permission shield and question-bubble marks are intentionally distinct so the user can infer the waiting state without relying on a color dot.

Research links:

- https://uiverse.io/loaders
- https://uiverse.io/loaders?theme=dark
- https://uiverse.io/ (site-wide MIT statement)

Attributions and the MIT notice are retained in `docs/licenses/Uiverse-MIT.txt`.

## Tool-call icon

The tool-call glyph uses Lucide's `square-terminal` SVG path embedded into the existing SVG sprite. It is a familiar terminal metaphor, small at 18px, stroke-based, theme-aware and dependency-free. Lucide's repository publishes the icon set under ISC; the notice is retained in `docs/licenses/Lucide-ISC.txt`.

Sources:

- https://github.com/lucide-icons/lucide/blob/main/icons/square-terminal.svg
- https://github.com/lucide-icons/lucide/blob/main/LICENSE

## Header layout

The mobile header uses a two-column minmax grid, with independent clipping/ellipsis for workspace path and provider/model metadata. Full untruncated values remain available through `title` attributes. The existing v4 prototype stylesheet remains the byte-for-byte prefix of production CSS; this work only appends scoped overrides.

## Scope and verification

No runtime subsystem, transport, store, theme or npm dependency was introduced. Browser state remains bounded; durable SessionStore history remains authoritative. The focused transcript/Web View suite covers order anchoring, repeated start deduplication, partial snapshot reconciliation, loader mapping, icon wiring, reduced-motion CSS and header clipping. The wider Phase 14I/Web View integration batch also covers permission brokerage, child sessions, task-notification transcript redaction, durable SSE replay and shared process-lock regressions.

Physical Brave/Termux visual testing remains an open validation item.
