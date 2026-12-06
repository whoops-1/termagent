# Phase 14J-D8 — OpenCode command-authentication adaptation

## Sources inspected

Pinned OpenCode commit `b659188ac8238bc1ef4f39cc41437aea0e250637`:

- `packages/core/src/integration.ts`
- `packages/schema/src/integration.ts`
- `packages/core/src/credential.ts`

The `Integration.CommandImplementation` and `CommandMethod` schema define command authentication as a method distinct from OAuth, API-key, external and environment methods. The command method carries an argv array. The integration service starts it with stdin ignored, reads stdout as the credential, captures stderr for a failure message, rejects nonzero exit/empty output, bounds the attempt lifetime, and persists the credential via the credential service. Credential persistence and OAuth refresh are separate responsibilities.

OpenClaude snapshot reviewed:

- `src/cli/handlers/auth.ts`
- `src/services/oauth/`

These files provide provider-specific CLI OAuth/token behavior; the inspected OpenClaude source did not define the same generic descriptor-owned command-auth method. D8 therefore follows OpenCode's subprocess-method separation and keeps OpenClaude's OAuth patterns separate.

## Adopt / adapt / defer

| Upstream pattern | TermAgent decision |
|---|---|
| Explicit `command` authentication method | Add descriptor-declared `commandAuth` configuration |
| argv array | Preserve an argv vector and invoke with `shell: false`; do not accept a shell command string |
| stdout contains credential | Accept bounded stdout only after successful exit and strict UTF-8/control-character validation |
| separate credential persistence service | Reuse the D1 `ProviderCredentialService` and account model |
| pending/terminal command attempts | Add a daemon-owned in-memory attempt manager with random IDs, duplicate-profile prevention and bounded retention |
| cancellation and scope cleanup | Reuse existing process-group termination utility on POSIX; bounded direct-child fallback on Windows |
| integration connection activation | Reuse D4 profile attachment, identity checks and stable router reload |
| OpenCode Effect/Drizzle/SQLite implementation | Do not port; retain dependency-free Node.js services |
| TUI connect command | Defer; D8 exposes authenticated daemon APIs, typed SDK and Web View UI |

## TermAgent-specific safeguards

- Validate descriptor argv length/content and cap total bytes before execution.
- Never return argv, executable, stdout, stderr, environment values or raw OS errors in the attempt view.
- Cap credential stdout at 16 KiB, require strict UTF-8, reject empty values and control characters, and clear collected byte buffers after parsing.
- Use explicit timeout bounds and terminate the child on timeout, cancellation and daemon shutdown.
- On POSIX, run in a detached process group and terminate the complete group through the existing process utility. On Windows, only direct-child termination is guaranteed by this increment.
- Recheck profile provider identity, descriptor and auth method before credential persistence and again immediately before attachment.
- Remove a newly created credential if profile attachment fails.
- Require `provider:manage` for start, status and cancel because status is scoped to the privileged authentication operation.
- Clearly disclose that the trusted executable inherits TermAgent's environment, current working directory and OS permissions. `shell:false` is not a sandbox; arguments can be visible to local process inspection tools.

## Outcome

D8 adds command authentication as a distinct provider method. It is not an OAuth flow and does not change D5/D7 credential formats. The command's stdout is stored as a normal API-key credential account and attached through the existing D4 profile/router path. Cloud identity and provider-specific custom auth remain separate future work.
