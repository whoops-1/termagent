# Phase 14J-D.3 — provider account clients and owner scope approval

**Status:** D3 host implementation, focused regression verification and source-archive packaging complete. Phase 14J-D remains in progress. D4 subsequently completed the provider-profile Web View workflows and live-router integration; physical Termux/Android validation remains open.

## Upstream study and adaptation

### OpenCode

Reviewed the pinned OpenCode snapshot `b659188ac8238bc1ef4f39cc41437aea0e250637`:

- `packages/cli/src/ui/integration-picker.ts`
- `packages/app/src/settings/providers/providers.tsx`
- `packages/core/src/credential.ts`
- `packages/core/src/integration.ts`
- `packages/core/src/integration/connection.ts`

The CLI picker provides searchable categorized choices, connected markers and a bounded viewport. The provider settings surface keeps catalog projection and account mutation effects separate; actions such as activation/removal are explicit, and asynchronous failures are reported through user notifications. Core credential persistence remains distinct from integration authorization/connection state.

TermAgent adapts those boundaries to its existing provider manager, dependency-free `TermAgentClient`, daemon HTTP routes and plain JavaScript Web View. It does not import SolidJS, Clack, Effect, Drizzle or another upstream framework. Provider profile activation remains owned by the existing provider manager rather than being reimplemented inside the browser account panel.

### OpenClaude

Reviewed the supplied OpenClaude 0.31.0 source archive:

- `src/integrations/descriptors.ts`
- `src/integrations/registry.ts`
- `src/cli/handlers/auth.ts`
- `src/utils/providerSecrets.ts`
- secure-storage dispatch/fallback/plaintext adapters

The adapted ideas are descriptor-aware auth capability boundaries, one central secret lifecycle, explicit storage assurance, and sanitized user-facing auth failures. OAuth, PKCE, device-code and cloud identity remain unadvertised until their provider descriptors and credential lifecycle implementations exist.

## Implementation

### Typed daemon client

Added typed route definitions, path builders and `TermAgentClient` operations for:

- listing credential-account metadata and reading one account;
- listing bounded audit history;
- creating, renaming/updating, revoking and removing credential accounts;
- requesting and completing owner approval for `provider:manage`.

Credential values appear only in the authenticated create request body. They are not URL parameters, response fields or SDK-side persistent state.

### Web View account and audit panel

The Runtime sheet now links to a Provider accounts panel backed exclusively by the canonical daemon API. It lists account metadata and recent audit events, and when authorized it supports create, rename, revoke and remove operations. The API-key input uses password presentation, is cleared before the request is sent, and its value is never copied to browser storage or an account row. At the D3 boundary, the panel explicitly distinguished stored credentials from attachment to an active provider profile. Profile listing/editing/activation and account attachment were deliberately left to D4 and are now documented in `PHASE14J-D4-PROVIDER-PROFILES-WEB-VIEW-AND-LIVE-ROUTER.md`.

Paired devices without `provider:manage` see a read-only account view and an owner-approval request action. Local and legacy-token sessions with full provider scopes can manage accounts directly.

### Terminal client parity

The standalone terminal `/connect` command aliases the existing provider profile manager; it does not add another account store or profile editor. When attached to a daemon, `/connect` and `/provider accounts [provider-id]` list safe account metadata, while `/provider audit` displays recent metadata-only audit events through the typed client SDK.

### Owner-authorized provider scope elevation

Newly paired devices still receive `provider:read` and not `provider:manage` by default. A paired device can request owner approval for its own `provider:manage` scope:

1. The daemon generates a random 10-character hexadecimal code and stores only its hash in process memory.
2. The code expires after two minutes. Requests are rate-limited to three per device per five minutes; a challenge allows five guesses.
3. The server prints the device name, device ID, scope and code to the owner-controlled terminal. The code is not returned by the request endpoint, written to the auth-state file, included in audit records or emitted in browser projections.
4. The same paired device submits the terminal-delivered code. On success the daemon atomically persists the added scope and a `device.scope-granted` audit record.
5. Challenges are process-local and disappear on restart; approval must be requested again. Revoking a device removes any outstanding challenge.

The browser is not treated as the authority granting its own scope: it can only submit the code received from the owner terminal. Once granted, the same existing device token authenticates with the updated scope on subsequent requests.

## Verification

Focused host regression set:

- D1 credential account store: 16/16 PASS.
- D2 daemon credential API and audit: 3/3 PASS.
- D3 account client, approval and Web View tests: 4/4 PASS.
- Phase 14E pairing and scope security: 6/6 PASS.
- Phase 14C HTTP/client SDK: 5/5 PASS.
- Combined D1/D2/D3/14E/14C group: **36/36 PASS**.
- Phase 14F.3 terminal daemon client: 9/9 PASS.
- Phase 14I subagent broker and Web View session panel/interaction tests: 15/15 PASS.
- Existing provider manager: 2/2 PASS.
- Combined second regression group: **27/27 PASS**.
- Total across these two test invocations: **63/63 PASS**.
- `npm run build`: PASS.
- `node --check web/app/app.js`: PASS.

D3 coverage verifies that paired devices cannot mutate provider credentials before owner approval; the request response does not contain the challenge code; wrong guesses, expiry and five-attempt lockout fail closed; granted scope and audit persist across auth-store reload; credential CRUD is permitted afterward; typed SDK methods use the intended HTTP verbs and never place secret values in URLs; and the Web View uses metadata projections and transient password input. Existing terminal/provider manager and Web View interaction regressions also pass.

This is host Linux verification. No physical Termux/Android test is claimed. The full repository-wide test inventory has not been rerun for D3. The final source ZIP was built and freshly extracted; ZIP integrity, clean-extraction build, distribution verification, CLI version, JavaScript syntax and all 63 focused regression tests passed. The archive contains 1,000 entries and is 3,558,028 bytes (approximately 3.4 MB). The entire top-level `release/` directory is excluded; compiled `dist/` remains included. No project-root `RESUME.md` is included. Release bundles, if required, must be distributed as separate assets.

## Remaining Phase 14J-D work after D4

- Provider-descriptor integration workflows for OAuth authorization-code/PKCE and device-code, with state validation, expiry, cancellation and callback handling.
- Refreshable OAuth token lifecycle, serialized refresh, stale-result protection and restart recovery.
- Provider CLI/command and cloud-identity auth methods only where descriptors declare support.
- Broader secret redaction audit across logs, errors, daemon events, task/session projections and revocation/restart paths.
- Full repository test inventory and physical Termux/Android validation.
