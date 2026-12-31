# Phase 17C Research: OpenCode Pairing vs. TermAgent Telegram Owner Companion

- **Date**: 2026-12-30
- **OpenCode reference commit**: `c7a2d9181997052aef8c5dfd0aedd42fed728f37`
- **Inspected OpenCode files**:
  - `packages/server/src/pairing.ts`

## Key Findings

1. **One-time expiring pairing challenges (`ServerPairing`)**: OpenCode issues 128-bit `randomBytes(16).toString('base64url')` codes with a 5-minute TTL and atomic one-time consumption.
2. **No Telegram Bot API adapter in OpenCode**: OpenCode's pairing service is for desktop/server pairing and does not include a Telegram notification transport, per-chat pacing, or Telegram update cursor persistence.

## Adopt / Adapt / Defer Decisions

- **Adopt**: 128-bit `base64url` one-time pairing codes with 5-minute default TTL and atomic consumption.
- **Adapt**: Persist only the SHA-256 hash of the active pairing challenge under `<stateRoot>/telegram/state.json` (`0o600`), add sliding-window failed-attempt rate limiting, restrict pairing to a single `private` chat initiated by the owner (`/start <code>` or `/pair <code>`), add explicit revocation, and scrub daemon-only Telegram tokens from all shell/task/tool/plugin child environments (`src/util/child-env.ts`).
- **Defer**: Interactive Telegram approval/control commands (`/approve`, `/deny`, `/run`, `/cancel`) remain explicitly deferred until canonical multi-client `PermissionGate` routing is implemented and parity-tested.
