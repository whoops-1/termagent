# Phase 14J-D.4 — Provider profiles, Web View management and live router replacement

**Status:** D4 host implementation, targeted regression verification, source archive packaging and fresh-extraction verification are complete. The full repository test inventory and physical Termux/Android acceptance remain pending. Phase 14J-D as a whole remains in progress.

## Upstream basis

This increment extends the existing TermAgent provider profile, runtime, router, daemon API and Web View implementation. It does not add a second provider manager or a new persistence subsystem.

The design was checked against OpenCode snapshot `b659188ac8238bc1ef4f39cc41437aea0e250637`, particularly:

- `packages/core/src/credential.ts`: canonical credential service, metadata records and credential refresh ownership.
- `packages/core/src/integration.ts` and `packages/core/src/integration/connection.ts`: account/connection identity separate from labels and credential values.
- `packages/app/src/settings/providers/accounts.ts` and `account-actions.ts`: account view projection and shared activate/rename/remove actions.
- `packages/app/src/settings/providers/machine.ts` and `providers.tsx`: explicit UI state transitions for asynchronous mutation and catalog refresh.
- `packages/cli/src/ui/integration-picker.ts`: compact, searchable terminal choice rendering.
- `packages/core/src/oauth/redirect.ts`: state-bound pasted OAuth redirect validation, relevant to the later OAuth increment.

OpenClaude 0.31.0's provider descriptor/registry and secret handling were used as a secondary reference for descriptor-declared auth support and safe metadata projection. No upstream UI framework, persistence library or runtime dependency was copied.

## Implementation

### Canonical daemon profile APIs

Added typed protocol paths, API route metadata and `TermAgentClient` methods for:

- listing the profile catalog and safe profile projections;
- saving a profile or editing an existing profile;
- removing a profile;
- activating a profile;
- attaching an existing credential account to a profile.

Profile reads require `provider:read`; all mutations require `provider:manage`. Paired devices receive read scope by default. The existing owner-terminal approval process is the only D3 path that elevates a paired device to management scope.

Profile writes are metadata-only. Credential values and arbitrary secret-bearing fields such as `apiKey`, `headers`, `extra`, `credentialRef` and `accountId` are not accepted through the profile write API. Account attachment is a distinct operation and requires the credential's stable provider identity to match the profile identity.

### Safe projections

`listProviderProfiles()` returns an explicit metadata projection. It omits raw keys, headers and arbitrary `extra`; strips URL userinfo, query and fragment components from displayed endpoint URLs; retains only recognized capability booleans, supported provenance fields, and bounded variant fields; and does not expose arbitrary nested metadata. Removing a profile does not serialize the removed configuration object back to the caller.

Legacy configuration compatibility is preserved. Existing profile endpoint query/userinfo values are not silently deleted by read operations; they are sanitized in the UI/API projection. New endpoints still require an absolute HTTP or HTTPS URL with a hostname and enforce model/base-URL length limits.

### Live router replacement

The runtime has a stable provider-route authority. A profile mutation now follows this sequence:

1. serialize the mutation against other profile writes;
2. snapshot the prior configuration bytes;
3. persist the requested change;
4. load and validate the resulting configuration and build a replacement router;
5. publish the replacement into the stable authority only after validation succeeds;
6. if any step fails, restore the exact previous config bytes and retain/reload the prior router.

New turns use the activated provider profile without daemon restart. Existing in-flight route plans remain pinned to their original immutable candidate and credential snapshot. Removing the active profile selects the remaining configured fallback according to the existing config manager behavior.

### Web View

The Runtime provider surface now includes profile list, create/edit, activate, delete and account-attachment workflows. The profile UI uses typed daemon SDK operations only. It does not place secrets in local storage, browser URLs, profile row markup or API response objects. Auth choices are limited to methods that are both declared by the selected provider descriptor and implemented in the current build: API key, environment variable and no-auth.

## Verification

Targeted host regression suites were run individually in bounded invocations:

| Test file | Passed |
|---|---:|
| `phase14j-a-provider-descriptor-registry.test.mjs` | 13/13 |
| `phase14j-b-provider-adapter-conformance.test.mjs` | 14/14 |
| `phase14j-c-immutable-provider-route.test.mjs` | 15/15 |
| `phase14j-c-parent-route-integration.test.mjs` | 1/1 |
| `phase14j-d-credential-account-store.test.mjs` | 16/16 |
| `phase14j-d-credential-daemon-api.test.mjs` | 3/3 |
| `phase14j-d3-provider-account-client.test.mjs` | 4/4 |
| `phase14j-d4-provider-profile-api.test.mjs` | 5/5 |
| `provider-manager.test.mjs` | 2/2 |
| `phase14c-http-sdk.test.mjs` | 7/7 |
| `phase14e-security.test.mjs` | 6/6 |
| `phase14f3-terminal-daemon-client.test.mjs` | 9/9 |
| `phase14i-child-provider-credentials.test.mjs` | 7/7 |
| `phase14i-subagent-permission-broker.test.mjs` | 4/4 |
| `phase14i-webview-interaction-state.test.mjs` | 5/5 |
| `phase14i-webview-session-panels.test.mjs` | 7/7 |
| **Total** | **118/118** |

Additional checks before packaging:

- `npm run build` — pass.
- `node scripts/verify-dist.mjs` — pass.
- D4 profile API + provider manager fresh focused run — 7/7 pass.
- Physical Termux/Android acceptance — not performed.
- Full repository test inventory — not claimed by this increment.

## Packaging rule

The source ZIP must exclude the entire top-level `release/` directory to keep the source archive small. The compiled `dist/` directory remains included. Release bundles, when generated, are independently verified and are not bundled into the source ZIP. The archive must not contain a project-root `RESUME.md`; the one-line checkpoint lives at `~/RESUME.md` outside the repository.

## Source archive closeout

Created `TermAgent-1.18.0-Phase14J-D4-Provider-Profiles-Live-Routing-2026-11-17.zip` at approximately 3.58 MB with 1,001 entries. The archive excludes the complete top-level `release/` directory and contains no project-root `RESUME.md`; it retains 326 compiled `dist/` files alongside source, tests and documentation. ZIP integrity passed. A fresh extraction passed the TypeScript build, `scripts/verify-dist.mjs`, all Web View JavaScript syntax checks, CLI version `1.18.0`, and the complete D4 targeted acceptance set (**118/118 across 16 test files**). The external `~/RESUME.md` checkpoint was changed to `done` only after these checks.

## Deferred from D4

OAuth/PKCE and device-code authorization, refreshable-token lifecycle, command/cloud identity, model discovery, application of arbitrary custom provider headers, complete repository-wide test inventory and physical Termux/Android acceptance remain future work. The current UI/API must not advertise auth modes that the current runtime cannot execute.
