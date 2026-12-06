# Phase 14J-D9 — OpenClaude/OpenCode terminal provider-connect adaptation

## Sources inspected

### OpenCode

Inspected the following OpenCode source at commit `c740f6dcb2805d6d627df1169c03ca792b181190`:

- `packages/cli/src/commands/handlers/auth/login.ts` — interactive integration selection, method selection, method-specific authentication, OAuth status polling, pasted redirect handling, command-auth status polling and finalizer-based attempt cancellation.
- `packages/app/src/providers/connect/dialog.tsx` — provider picker, connected/unconnected grouping, method-specific presentation and distinct authentication-method UI.
- `services/site/src/docs/content/cli/providers.mdx` — `/connect`, CLI login, multiple saved accounts, API-key/OAuth/command/environment method boundaries and provider-specific login behavior.

Source URLs:

- https://github.com/anomalyco/opencode/blob/c740f6dcb2805d6d627df1169c03ca792b181190/packages/cli/src/commands/handlers/auth/login.ts
- https://github.com/anomalyco/opencode/blob/c740f6dcb2805d6d627df1169c03ca792b181190/packages/app/src/providers/connect/dialog.tsx
- https://github.com/anomalyco/opencode/blob/c740f6dcb2805d6d627df1169c03ca792b181190/services/site/src/docs/content/cli/providers.mdx

The important implementation pattern is the separation between (1) choosing an integration, (2) choosing one of its declared authentication methods, and (3) managing a bounded authentication attempt. OAuth and command authentication have distinct status loops and cancellation behavior. The TUI does not need to own credential persistence; the daemon owns the attempt and the resulting credential.

### OpenClaude

Inspected the user-supplied `openclaude-main.zip` archive. Its package metadata identifies `@gitlawb/openclaude` version `0.31.0`. Relevant source files reviewed:

- `src/commands/provider/provider.tsx` — stateful provider wizard, provider/method selection, and the Codex OAuth step (`CodexOAuthStep`) with progress, errors and escape/cancel handling.
- `src/cli/handlers/auth.ts` — provider OAuth service invocation and token installation into the provider configuration/cache path.

OpenClaude provides useful patterns for a staged, stateful terminal wizard and provider-specific OAuth presentation. The inspected implementation is service-specific; it is not the same descriptor-driven generic authentication-method API exposed by the OpenCode integration model. TermAgent therefore borrows the wizard interaction pattern, not OpenClaude's provider-specific OAuth implementation.

## TermAgent adaptation

D9 keeps the existing TermAgent architecture and reuses:

- D6 trusted provider descriptors and their declared authentication method metadata;
- D5 OAuth/PKCE manager and callback validation;
- D7 RFC 8628 device-code manager and server-side polling;
- D8 trusted command-auth attempt manager;
- D1 credential store and D4 profile attachment/router replacement;
- the existing authenticated daemon APIs, typed `TermAgentClient` methods and `provider:manage` owner-approval mechanism;
- the existing `PromptEditor.openRowPalette()` and terminal completion renderer for provider and method selection.

No second credential store, provider registry, authentication service, subprocess runner, UI framework or npm dependency is introduced. `/connect` and `/provider connect` now select a configured provider profile and a method supported by that profile's trusted descriptor. `/provider accounts` and `/provider audit` remain separate metadata-only commands.

The OAuth step prints the daemon-generated authorization URL, asks the user to paste the resulting redirect URL, and submits it only through the authenticated completion request body. The redirect value is not echoed. Device-code and command flows poll daemon attempt status and cancel pending attempts when interrupted. A paired terminal that lacks `provider:manage` uses the existing terminal-delivered owner approval code and retries the protected operation once.

## Deliberate boundaries

- Only a profile whose trusted descriptor declares and fully configures a supported method appears in the connect picker.
- The default built-in descriptors do not thereby gain new OAuth, device-code or command registrations. Trusted plugin authors must register the required configuration.
- OAuth attempts and device/command attempts retain their existing process-local lifecycle; D9 does not add persistence across daemon restart.
- D9 does not add a native OAuth callback listener, cloud identity/default credentials, API-key-entry wizard, environment-variable management UI, account rename/delete UI, or a new Web View authentication flow.
- The command still executes on the daemon under its OS privileges and environment; the existing D8 trust boundary is unchanged.
- Physical Termux/Android and rendered-browser validation remain separate acceptance gates.
