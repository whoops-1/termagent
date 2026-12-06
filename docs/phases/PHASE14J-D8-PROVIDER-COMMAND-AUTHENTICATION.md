# Phase 14J-D8 — Provider Command Authentication

## Status and boundary

D8 adds provider-declared command authentication to the existing provider profile and credential lifecycle. The host implementation, full test inventory, source archive and fresh-extraction verification are complete. It does not close Phase 14J-D or Phase 14 overall. Physical Termux/Android validation and a rendered-browser acceptance pass remain separate gates.

D8 adds a daemon-owned subprocess attempt manager and connects it to the existing provider descriptor registry, D1 credential-account store, D4 profile attachment and stable router replacement, authenticated daemon API, typed client SDK and Web View. It does not create a second credential store, provider router, plugin loader or subprocess framework.

## Upstream adaptation

D8 is based on OpenCode's explicit separation of authentication methods and its command-authentication attempt lifecycle. OpenClaude's checked-in authentication implementation was also reviewed; its CLI authentication code is OAuth/token-oriented and does not provide the same generic descriptor-declared subprocess method.

- OpenCode models `command` as a distinct provider integration method rather than treating it as OAuth or API-key entry.
- Its integration service spawns the configured argv, collects stdout, reports a nonzero exit as failure, and persists a successful credential through the separate credential service.
- Its attempt service owns pending/terminal state, expiry, cancellation and process cleanup; the credential service owns stored credentials.

TermAgent adapts this to its existing `ProviderDescriptor`, `ProviderCredentialService`, daemon runtime, profile manager, router reload and Node `child_process`/`src/util/child-process.ts` process-group utilities. OpenCode's Effect runtime, database and integration schemas are not ported.

References:

- OpenCode integration service, pinned commit: https://github.com/anomalyco/opencode/blob/b659188ac8238bc1ef4f39cc41437aea0e250637/packages/core/src/integration.ts
- OpenCode integration schema, pinned commit: https://github.com/anomalyco/opencode/blob/b659188ac8238bc1ef4f39cc41437aea0e250637/packages/schema/src/integration.ts
- OpenCode credential service, pinned commit: https://github.com/anomalyco/opencode/blob/b659188ac8238bc1ef4f39cc41437aea0e250637/packages/core/src/credential.ts
- OpenClaude snapshot: `src/cli/handlers/auth.ts` and `src/services/oauth/`; these were reviewed as OAuth/token flows, not as a generic provider command-auth contract.

## Descriptor contract

A trusted provider descriptor must declare `command` in `authMethods` and provide `commandAuth`:

- `command`: an argv vector, 1–64 strings; argv[0] is the executable and remaining entries are arguments. It is never interpreted by a shell.
- `timeoutMs`: integer from 1,000 through 120,000 milliseconds; default 30,000 milliseconds.
- `label`: safe display label up to 80 characters; default `Command authentication`.

The registry rejects blank/control-character argv values, unreasonable argument lengths and oversized aggregate argv. The descriptor catalog exposes only the safe label and timeout summary. Executable path and arguments are never returned to clients.

A profile can be saved in `command` mode while disconnected, but it cannot become active until a credential account is attached. Only a descriptor with validated `commandAuth` can select the method.

## Execution and attempt lifecycle

1. A caller with `provider:manage` starts command authentication for a saved profile whose current descriptor declares command auth.
2. The daemon resolves the validated descriptor configuration and creates a random, process-local attempt ID. A second active attempt for the same profile is rejected; the in-memory attempt map is bounded.
3. The executable is started directly with `spawn(executable, argv, { shell: false })`, in TermAgent's workspace directory. Stdin and stderr are ignored; stdout alone is treated as credential output.
4. Execution is bounded by the descriptor timeout. Stdout is limited to 16 KiB, decoded with fatal UTF-8 validation, trimmed, and rejected if empty or if it contains NUL/control characters. Nonzero exits, unavailable executables, read errors, malformed output, overflow, timeout and cancellation yield generic status messages; stdout/stderr and OS error details are not returned to clients.
5. POSIX platforms start a detached child process group and use the existing process-group termination utility with bounded TERM-to-KILL escalation. Windows falls back to signaling the direct child process and a bounded force-kill timer; it does not claim POSIX process-tree semantics.
6. Before storing a credential, the manager rechecks that the originating profile still exists and has the same provider identity, descriptor and `command` auth method. The credential is created in the existing provider credential store.
7. The profile attachment path rechecks the expected descriptor and `command` auth mode immediately before writing the profile, closing the profile-mutation race between command completion and attachment. The existing account-identity check remains authoritative.
8. Successful attachment updates the existing stable provider router. If attachment fails after credential creation, the new account is removed. The attempt records only safe metadata and a generic status.
9. Cancellation, timeout and daemon shutdown abort the command. Daemon shutdown awaits active attempt completion so the child is reaped before runtime shutdown returns. Terminal attempts are retained briefly for status polling, then removed.

Attempts are process-local. A daemon restart ends pending attempts; the user must start a new authentication command. Credentials already persisted and attached remain in the existing D1 credential store.

## Security and trust boundary

- Start, status and cancel require `provider:manage`. A paired device without owner-approved management scope cannot launch the executable or inspect/cancel the attempt.
- Attempt responses omit executable paths, argv, stdout, stderr, environment values and credential contents. They expose only attempt metadata, state, generic error text and the resulting credential reference.
- The executable receives the TermAgent process environment and runs with the TermAgent workspace as its current working directory. Any environment secrets available to the daemon are therefore also available to the command.
- The executable runs with the operating-system permissions of the TermAgent user. `shell: false` only prevents shell parsing/expansion; it does not sandbox or constrain the executable.
- Process arguments may be visible to local operating-system process-inspection tools while the command runs. Do not put secrets in argv; obtain them through the trusted executable's own secure mechanism and emit only the required credential on stdout.
- Only configure command authentication from reviewed, explicitly trusted local provider plugins. The `trustedProviderPlugins` allowlist gates registration callbacks; it is not a sandbox for imported JavaScript or spawned executables.
- Credentials use the existing owner-only credential-store protections. Storage remains plaintext at rest on Termux; no Android Keystore encryption is introduced.

## Client integration

The daemon exposes:

- `POST /api/v1/providers/command-auth`
- `GET /api/v1/providers/command-auth/:attemptId`
- `DELETE /api/v1/providers/command-auth/:attemptId`

All three require `provider:manage`. The typed SDK provides start/status/cancel methods and `CLIENT_ROUTE_IDS` contains all three routes. The Web View profile editor offers command auth only for descriptors with validated `commandAuth`, and the profile card provides Run/Reconnect. The Web View polls only attempt metadata; it never renders command output.

TUI-native `/connect command` interaction is deferred. The command-auth API and typed SDK can be used by future terminal flows without changing the daemon-owned manager.

## Tests and verification

`tests/phase14j-d8-command-auth.test.mjs` covers descriptor validation/catalog redaction, disconnected-profile gating, credential persistence and attach, nonzero exit/error redaction, cancellation, oversized and invalid UTF-8 stdout, profile mutation before credential creation and before attachment, unavailable executable, daemon shutdown/reaping, and timeout termination.

`tests/phase14j-d8-command-auth-http.test.mjs` covers authenticated start/status/cancel, route inventory/typed SDK parity, Web View-compatible attempt projections, credential secrecy and paired-device `provider:manage` enforcement.

The D8-focused suite passes **15/15**. The complete Phase 14J A–D8 plus release-target run passes **124/124**, including nested adapter subtests. The complete repository inventory covers **116 test files / 957 test cases**: two concurrency-sensitive failures passed on isolated rerun, while three pre-existing baseline failures reproduce individually (`phase14e1-permission-resolver`, `phase14f6-live-activity` and `phase14i-live-agent-multiclient`), leaving **954 passing / 3 baseline failures**. D8 adds no failures in the Phase 14J focused suite. Build, distribution verification, CLI version, Web View syntax and npm package dry-run pass. Fresh-extraction checks and archive verification are recorded after packaging in `PROGRESS.md`.

## Deferred

- TUI-native `/connect command` workflow.
- Cloud identity/default credentials (AWS, Azure, GCP) and custom authentication providers.
- Persistent attempts and process recovery after daemon restart.
- Windows process-tree termination equivalent to POSIX process-group termination.
- OS keychain/Android Keystore encryption.
- Physical Termux/Android and rendered-browser acceptance.
