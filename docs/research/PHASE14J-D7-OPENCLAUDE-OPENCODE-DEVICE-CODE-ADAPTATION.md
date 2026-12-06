# Phase 14J-D7 — Device authorization upstream research and adaptation

## Sources inspected

### Supplied OpenClaude snapshot

The uploaded `openclaude-main` source was searched and the following implementations were read:

- `src/services/github/deviceFlow.ts`
- `src/services/api/xaiOAuth.ts`

The GitHub flow demonstrates the RFC 8628 request/poll sequence: obtain `device_code`, `user_code`, `verification_uri`, expiry and polling interval, then POST the device-code grant to the token endpoint. Its state handling distinguishes `authorization_pending`, `slow_down`, user denial and expired tokens. The xAI flow adds a bounded request/response shape and an explicit verification URL trust policy. The source contains provider-specific registration values and endpoints; none are copied into TermAgent's general descriptor registry.

### OpenCode pinned source

Commit `b659188ac8238bc1ef4f39cc41437aea0e250637` was used for:

- `packages/core/src/integration.ts`
- `packages/core/src/credential.ts`
- `packages/schema/src/integration.ts`

OpenCode models OAuth, command, key, external and environment methods as distinct method types. Its integration service owns pending-attempt state, expiry, cancellation, completion and credential persistence. The separate credential service owns credential state and refresh coordination. The command method is a subprocess lifecycle that reads a credential from stdout; it is not conflated with OAuth. D7 therefore implements device authorization as an OAuth grant within the existing OAuth manager and explicitly leaves provider-command auth for another increment.

## Adopt / adapt / defer

| Upstream behavior | TermAgent decision |
|---|---|
| RFC 8628 device authorization request | Adapt into descriptor-declared `deviceCode` metadata |
| Public `user_code` and verification URI | Expose only through a `provider:manage`-gated attempt view |
| Private `device_code` polling | Keep in daemon memory only; never serialize to clients |
| `authorization_pending` | Continue at the negotiated interval |
| `slow_down` | Increase interval by at least five seconds, bounded to 120 seconds |
| `access_denied` / `expired_token` | Mark attempt terminal; clear device code |
| Token persistence | Reuse the D1 OAuth credential account store |
| Refresh coordination | Reuse D5 per-account cross-process refresh lock and compare/update behavior |
| Attempt cancellation | Abort polling and clear the in-memory device code |
| OpenCode command login | Defer as a separate subprocess-backed auth method |
| OpenCode Effect and DB layers | Do not port; preserve TermAgent's dependency-free Node services |
| Provider-specific OpenClaude OAuth configuration | Do not copy into the generic platform |

## Additional TermAgent-specific safeguards

- Validate endpoint schemes at descriptor registration and reject embedded credentials/fragments.
- Validate the returned verification URL against exact descriptor hostnames; reject non-HTTPS, URL userinfo, fragments and non-default ports.
- Reject ambiguous or oversized token/device responses and invalid token fields.
- Re-check expiry after the token request returns so a delayed successful response cannot create an account after the grant expired.
- Revalidate that the original profile still exists and has the same provider identity, descriptor and device-code auth method before persisting the token response.
- Use `provider:manage` for start, status and cancel. Status returns the user code and is therefore not a read-only provider operation.
- Do not persist the device code or authorization attempt; daemon restart requires a new authorization request.

## Scope decision

Device Authorization Grant is the correct D7 increment for mobile/headless TermAgent operation because it does not depend on a loopback callback listener or pasting a callback URL. Provider-command authentication remains independent: it involves process execution, stdout/stderr capture, exit status, cancellation/timeout and credential cleanup, so it is not merged into D7.
