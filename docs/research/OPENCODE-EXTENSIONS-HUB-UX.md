# OpenCode & OpenClaude Extensions Hub TUI Research

- **Date**: 2026-12-29
- **Upstream reference**: OpenCode `c7a2d9181997052aef8c5dfd0aedd42fed728f37`
  - `packages/tui/src/component/dialog-mcp.tsx`
  - `packages/tui/src/component/dialog-skill.tsx`
  - `packages/tui/src/component/dialog-select.tsx`
- **TermAgent targets**:
  - `src/cli/tui/plugin-manager.ts`
  - `src/cli/tui/extensions-hub.ts` (new shared snapshot/callbacks + curated popular skills catalog)
  - `src/cli/ui.ts` (`renderPluginManagerScreen`, `onPluginManagerData`)
  - `src/cli/repl.ts` & `src/cli/daemon-client.ts`

## Key Upstream Patterns Observed

1. **Unified Extension Management (OpenCode + OpenClaude Pattern)**
   - Users think of plugins, skills, marketplaces, and MCP servers as one mental model ("extensions & capabilities"), rather than four disconnected slash commands.
   - OpenCode's `DialogMcp` shows every MCP server in a searchable list with instant semantic status badges (`Connected`, `Connecting`, `Failed`, `Needs Auth`, `Disabled`), inline toggle action (`Space`/`Enter`/`e`), and error detail inspection.
   - OpenCode's `DialogSkill` presents skills in a searchable list with crisp name + single-line clipped description and direct inspection/invocation.
   - OpenClaude merges plugin management with marketplace discovery so users can browse available items and install them directly from the same TUI dialog without memorizing separate registry URLs or CLI subcommands.

2. **Root Cause of UX Gaps in TermAgent's Existing `/plugins` Modal**
   - `TerminalUI.renderPluginManagerScreen()` sliced `raw.slice(4, raw.length - 1)`, silently discarding the header, search bar, and mode switcher from the framed modal!
   - `PluginManagerController` only had 3 modes (`plugins`, `marketplaces`, `skills`) with no `discover` (popular skills + marketplace catalog) tab and no `mcp` tab.
   - `onPluginManagerData` did not forward `Tab`, `Shift+Tab`, `Left`, or `Right` keys for effortless tab switching.
   - `src/cli/daemon-client.ts` did not wire `/plugins`, `/marketplace`, or `/skills` to `ui.openPluginManager`, leaving daemon mode without the TUI extensions hub.

## Adopt / Adapt / Defer Decisions

| Pattern | Decision | TermAgent Implementation |
| --- | --- | --- |
| Visible top tab bar with counts | **Adopt** | `1 Plugins` · `2 Marketplaces` · `3 Skills` · `4 Discover` · `5 MCP`, switchable via `1–5`, `Tab`/`Shift+Tab`, `←`/`→` |
| Unified Discover feed (popular skills + marketplace plugins + skill registries) | **Adapt** | Built-in curated popular skills catalog (real installable `SKILL.md` templates, zero plugin permissions) merged with configured skill registries and marketplace plugins, with category & trust badges and one-key install (`i`) |
| OpenCode `DialogMcp` status badges & inline toggle | **Adopt** | `MCP` tab with `CONNECTED`, `CONNECTING`, `FAILED`, `AUTH`, `DISABLED` badges, tool/resource/prompt counts, `e`/`Space` connect/disconnect toggle, `r` reconnect, `Enter` detail & error inspection |
| Frameless modal chrome inside `renderDialogFrame` | **Adapt** | Keep `PluginManagerController.render(w, h)` standalone-compatible (preserving all Phase 6 tests and `getSelectedRowTop() === 5`) while exposing structured tab bar + search bar + body + footer to `TerminalUI.renderPluginManagerScreen()` |
| Daemon + Standalone parity | **Adopt** | Shared `buildExtensionsHubSnapshot` / `createExtensionsHubCallbacks` helper wired into both `repl.ts` and `daemon-client.ts` for `/plugins`, `/marketplace`, `/skills`, and interactive `/mcp` |
| Remote OAuth browser flow inside TUI | **Defer** | Surface `AUTH` badge + remediation hint (`/mcp auth <name>`) in MCP detail view; keep existing `/mcp auth` flow intact |
