# OpenCode Research: `/provider` & `/models` TUI UX

**Reference**: OpenCode `c7a2d9181997052aef8c5dfd0aedd42fed728f37`
**Inspected files**:
- `packages/tui/src/component/dialog-integration.tsx`
- `packages/tui/src/component/dialog-model.tsx`

## Key UX Patterns Observed in OpenCode

1. **Direct Searchable Provider List (`DialogIntegration`)**:
   - Opens straight into a single searchable list grouped into `Connected` / `Popular` / `Services` (no 5-option nested menu).
   - Search matches provider display name, ID, and related search terms (`claude` -> Anthropic, `google` -> Gemini, etc.).
   - Priority-ordered popular providers appear first so users find common providers immediately without scrolling through 29+ entries.
   - Selecting an unconnected provider jumps straight into a pre-filled setup form; selecting a connected provider activates or manages it directly.

2. **Direct Searchable Model Catalogue (`DialogModel`)**:
   - Opening `/models` immediately presents the searchable model catalogue for the active/connected provider (rather than requiring a separate `/models discover` subcommand).
   - Live filtering by typing directly in the dialog, with active model highlighted and context/capability metadata inline.
   - Pressing `Enter` switches the active model immediately and closes the dialog cleanly.

## Adopt / Adapt / Defer Decisions for TermAgent

- **Adopt**:
  - Replace the 5-option nested `/provider` menu with a single OpenCode-style searchable list (`Connected`, `Popular`, `Other providers`) inside TermAgent's `renderDockFrame` design system.
  - Pre-fill provider setup forms from `listProviderDescriptors()` defaults, add an optional `Headers` field (for non-secret headers like `cf-aig-gateway-id`), and auto-activate newly added profiles.
  - Wire `/provider` TUI dialog in **both** standalone REPL (`src/cli/repl.ts`) and attached daemon mode (`src/cli/daemon-client.ts`).
  - Make `/models` open an interactive searchable **Model Catalogue** for the selected/active provider (combining live `discoverProviderModels` / `listModels` with TermAgent's `models.dev` public catalog fallback), with `Enter` switching the active profile's model immediately and `Ctrl+R` forcing a refresh.
- **Adapt**:
  - Keep all existing CLI subcommands (`/provider list|add|use|remove|status|test|accounts|audit|connect`, `/models discover`, `/models catalog`) 100% backward-compatible for non-TTY scripts and power users.
  - Keep TermAgent's strict credential isolation: daemon mode stores API keys via `createProviderCredential` + `attachProviderCredential` and rejects secret headers on profile metadata writes.
- **Defer**:
  - Per-model favorites/recents persistence across restarts and multi-account OAuth sub-dialogs inside the TUI (OAuth/device-code/command auth continue through `/connect`).
