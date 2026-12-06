# Phase 14J-D9 — TUI provider connect

## Status and scope

D9 adds terminal-native provider authentication entry points on top of the existing D5–D8 authentication managers. It does not close Phase 14J-D or Phase 14 overall. Host implementation, repository test inventory, source-archive packaging and fresh-extraction verification are complete. Physical Termux/Android acceptance remains separate.

The terminal now supports `/connect [profile] [oauth|device-code|command]` and `/provider connect [profile] [oauth|device-code|command]`. Both use the existing `PromptEditor` row palette to select a saved provider profile and one authentication method declared by its trusted provider descriptor. `/provider` continues to open the existing profile-management UI; `/provider accounts` and `/provider audit` remain available in daemon-attached mode. Help output documents the new commands and optional profile/method arguments.

Both terminal ownership modes are supported. A daemon-attached terminal uses the typed daemon SDK and the daemon's existing authentication managers; paired-device requests continue to require `provider:manage`. The normal standalone TUI is already the local daemon owner, so it reuses the same OAuth, credential and command-auth manager modules directly—without starting an HTTP loopback server or introducing another credential store. Its config mutation path validates router replacement and restores the prior config bytes when validation fails.

## Authentication journeys

### OAuth Authorization Code + PKCE

The TUI starts a D5 OAuth attempt through the daemon SDK or the local OAuth manager, displays the authorization URL and expiry, and asks the user to paste the full redirect URL after browser approval. In daemon mode the redirect is passed only to the authenticated OAuth completion API body; standalone mode passes it directly to the local manager. It is never echoed in the TUI, and retry output deliberately avoids printing arbitrary authentication-server error text that might contain submitted callback data. Invalid callbacks can be retried up to three times while the attempt remains pending. Empty input cancels the attempt.

### Device Authorization Grant

The TUI starts a D7 device-code attempt, displays the verification URI and one-time user code, then polls the manager's safe attempt status. The daemon (daemon-attached mode) or local owner process (standalone mode) remains responsible for the private `device_code`, provider polling, `authorization_pending`, `slow_down`, expiry, denial, token persistence and profile attachment. The TUI never receives the private device code or OAuth tokens.

### Trusted command authentication

The TUI starts a D8 command attempt and polls its status. The daemon (daemon-attached mode) or local owner process (standalone mode) remains responsible for executing the trusted fixed-argv command, capturing and validating stdout, persisting the credential, attaching the profile and cleaning up the child process. The TUI does not receive the credential output or executable arguments.

Daemon-attached flows reuse the existing `provider:manage` authorization boundary. When a paired terminal lacks the scope, it requests owner-terminal approval, accepts the one-time approval code, applies the grant and retries the original operation once. No approval code is shown to the requesting device before the owner enters it there. The standalone terminal is the owner and does not need a paired-device elevation flow.

## UI and cancellation

Provider and method choices are rendered by the established keyboard-navigable palette. Selection is validated against the profile's available methods; arbitrary typed text cannot be treated as a command-auth method. While waiting on device-code or command attempts, Ctrl+C aborts the local wait and calls the matching cancellation method. The OAuth prompt uses the existing editor cancel path and cancels its attempt when the user provides no redirect value. Terminal status indicators are cleared on exit and failure.

## Security and compatibility

- The connect catalog is derived from metadata-only provider profile and descriptor projections.
- The selected method must be declared in the trusted descriptor and have its required validated configuration.
- Profile-method changes are sent through `saveProviderProfile()` using an explicit metadata allowlist; credential values, environment API-key fields and opaque credential/account references are never copied into a profile write. Standalone config writes are rolled back if the replacement provider configuration cannot be built.
- OAuth callback URLs are sent in request bodies, not URL query strings, terminal output or browser storage.
- Credential persistence, token refresh, process execution and router attachment remain daemon-owned.
- Existing D5–D8 API and credential security rules are unchanged; `/connect` adds no direct credential-store access.
- Existing dependencies are reused; no new runtime dependency is added.

## Verification

D9 adds `src/cli/provider-connect.ts` and `tests/phase14j-d9-provider-connect.test.mjs`, plus direct standalone-TUI wiring to the existing local authentication managers. The D1–D9 provider-authentication suites pass **125/125 across 16 files**; the CLI/input/provider-manager compatibility group passes **24/24 across 5 files**. The full bounded repository inventory covered **117 files and 968 tests: 965 passed, with the same three historical failures reproduced in isolation** (14E.1 permission shutdown, 14F.6 first activity-stage fixture fetch, and 14I multi-client stream termination). The initial aggregate `npm test` timed out at 120 seconds and is not claimed as a pass. The D9 source archive excludes the top-level `release/` directory while retaining `src/release/targets.mjs` and compiled `dist/`; a fresh extraction rebuild, release verification, CLI version, Web View syntax, npm package dry-run and the focused D1–D9/compatibility suites all pass. This remains host verification only. Physical Android/Termux validation was not performed and Phase 14J-C acceptance remains open for that device gate; Phase 14H and remaining Phase 14I acceptance gates remain open.
