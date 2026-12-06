# Phase 14J-D34 — TUI provider picker hardening

**Status:** host implementation complete; physical Termux/Android acceptance remains open.

## Findings and fixes

### `/models` selected a command token instead of a provider profile key

The provider-profile selector used `PromptEditor.openCommandPalette()`. That API is deliberately for slash commands and normalizes every value to a leading `/`. A profile such as `TWIGPINE` was therefore returned as `/TWIGPINE`; the handler passed it to the canonical provider-target resolver, which correctly rejected it as an unknown profile. The failure escaped the picker callback and terminated the CLI process.

The selector now uses `openRowPalette()` with the raw profile name in `value` and a separate descriptive `label` containing the profile/model. The callback resolves the raw key and reports a selection error in the TUI instead of allowing it to escape as an uncaught rejection.

### `/connect` Escape closed the visual palette but left its nested prompt read pending

The standalone `/connect` helper opens a row palette and awaits a nested `PromptEditor.read()`. Previously, Escape cleared the palette UI but did not resolve the nested read, leaving the terminal waiting without the palette visible. `PromptEditor.read()` now accepts an opt-in `cancelOnEscape` option. When enabled for a nested picker read, Escape clears the active picker and resolves `{ type: 'cancel' }`. `/connect` uses this option for both profile and authentication-method selection. Ordinary prompt Escape behavior and active-turn interruption behavior are unchanged.

## Verification

- TypeScript build: PASS.
- Focused input/provider/connect/cloud-identity/immutable-route tests: **52/52 PASS**.
- Raw-TTY interactive rehearsal using a PTY and actual key sequences: PASS. Started `node dist/index.js`; typed `/connect`, selected `AZURETEST`, completed the Azure CLI identity flow against a local `az` shim; typed `/models`, selected `TWIGPINE`; reopened `/models`, used Down + Enter to select `INCEPTIONLABS`; reopened `/connect`, pressed Escape, then typed `/help`. Both profiles activated, cancellation returned to the normal prompt, `/help` executed, and the process remained alive. The shim returned a synthetic test token only; no real Azure account or credential was used.
- The raw TTY rehearsal exercised the compiled `dist/` build, not direct handler calls.
- Full repository test inventory: **1,251/1,251 PASS**, zero failures, skips or cancellations (serial `npm test`, final TAP summary).
- Final `npm run build`, `node scripts/verify-dist.mjs` and `npm pack --dry-run --json`: PASS; package dry-run reports 385 files, 769,069 packed bytes and 3,396,653 unpacked bytes.
- The source archive passed ZIP integrity and exclusion checks, then was extracted into a fresh directory. The extracted tree passed `npm run build`, `node scripts/verify-dist.mjs`, CLI `--version` (`1.18.0`), and **23/23** input/provider-connect regressions. Its raw-TTY `/connect` + `/models` rehearsal also passed, and the clean rebuild produced a `dist/` byte-for-byte identical to the archived one. `npm pack --dry-run --json` in the extraction remains 385 files / 769,069 packed bytes / 3,396,653 unpacked bytes.
- The fresh extraction was tested as a user-facing TUI with actual PTY key sequences: `/connect`, profile selection and synthetic Azure CLI identity completion, both `/models` profile selections, Escape cancellation and subsequent `/help` all passed while the process remained alive.

## Scope and compatibility

No provider/profile schema, authentication manager, provider route contract, credential store, or network protocol changed. The fix reuses `PromptEditor` and the existing local/daemon provider-connect managers. No dependency was added. Physical Termux/Android device acceptance is not claimed by the host PTY rehearsal.
