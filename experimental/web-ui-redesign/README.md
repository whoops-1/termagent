# Web UI Redesign Prototype (Draft)

Self-contained mobile-first HTML/CSS/JS prototype for the TermAgent Web View redesign.

- **Status:** Draft prototype only — production `web/app/` is untouched on `main`.
- **Entry point:** `prototype.html` (zero external font/CDN dependencies, inline SVG favicon).
- **Design system:** Anodized Graphite dark mode and Warm Cotton Paper light mode, single brass accent (`#CF9448` / `#9A6118`), `4px` spacing grid, `16px` line icons, sentence case, `tabular-nums`, `prefers-reduced-motion`.
- **Coverage:**
  - Scenarios: `Live run`, `Approval`, `Subagents`, `Done`, `Idle`
  - Collapsible reasoning traces, grouped exploration clusters, inline subagent delegation tree + child transcript sheet, collapsible unified/split diff cards with `Collapse all` / `Expand all` + `Files in this run`
  - All 10 Workspace sections: Subagents, Tasks, Checkpoints, Memory, Extensions (`Skills`, `Marketplace`, `Plugins`), Providers (`Profiles`, `Catalog`, `Accounts`), MCP, Automations (`Schedules`, `Health`), Telegram companion, Runtime
  - Frontend-only UX upgrades: `⌘K` command palette, turn jump rail & `Turns (N)` popover, transcript filter chips (`All`, `Edits`, `Shell`, `Agents`, `Errors`), cost & context breakdown, `localStorage` session pinning & `Recent | Branch` grouping, smart error recovery strip, desktop split diff toggle, mobile swipe gestures + `Latest` pill, Focus mode, and copy/quote output actions.
- **Verification:** Verified at `1440×900` and `390×844` in dark and light themes with 0 console/JS errors and 0px horizontal overflow.
