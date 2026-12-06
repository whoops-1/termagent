# Phase 14J-D.2 — credential service, daemon API and audit trail

**Status:** host implementation, focused regression verification and release packaging complete. The full 107-file regression inventory was not completed in this increment; physical Termux/Android validation is also pending. Phase 14J-D remains in progress.

## Upstream study and adaptation

### OpenCode

Inspected the pinned OpenCode snapshot `b659188ac8238bc1ef4f39cc41437aea0e250637`:

- `packages/core/src/credential.ts`
- `packages/core/src/integration.ts`
- `packages/core/src/integration/connection.ts`

OpenCode separates the global credential record/service from integration connection workflows. Credential identity, integration/provider identity, a selected connection, and secret material are distinct concepts. Its OAuth refresh operation serializes work by credential ID, re-reads the persisted credential while holding the lock, and returns the newer stored value if another actor changed it during refresh. Integration methods and authorization attempts live in a separate integration service instead of being mixed into credential persistence.

TermAgent retains its existing provider descriptor/manager and file-backed credential store. D2 adds a typed facade owned by the canonical runtime; it does not add a second store, import OpenCode's Effect/Drizzle/SQLite stack, or move provider routing into the HTTP layer. Refresh remains deferred until OAuth credentials and provider-declared refresh support exist.

### OpenClaude

Inspected the supplied OpenClaude `0.31.0` archive, in particular:

- `src/utils/providerSecrets.ts`
- `src/utils/secureStorage/index.ts`
- `src/utils/secureStorage/fallbackStorage.ts`
- `src/utils/secureStorage/plainTextStorage.ts`
- `src/integrations/descriptors.ts`
- `src/integrations/registry.ts`
- OAuth type/client and MCP auth modules

The useful patterns are descriptor-derived auth capabilities, a central secret redaction surface, explicit storage assurance/fallback behavior, and normalized token lifecycle types. TermAgent continues to report owner-only plaintext on Termux; it does not claim that filesystem permissions are encryption or an Android-native vault. D2 does not advertise OAuth/device/command/cloud methods before their descriptor and lifecycle implementations exist.

## Implementation

### Canonical runtime service

- `createRuntime()` creates one `ProviderCredentialService` and exposes it as `runtime.credentials`.
- `createProviderCredentialService()` is a facade over the existing D1 atomic store functions. It does not duplicate persistence or introduce a parallel manager.
- The daemon API calls this runtime-owned service. Existing CLI/provider manager operations continue through the same underlying store.
- Provider-account activation from the existing manager path now records an activation event after the profile/config write succeeds.

### Version-2 audit store

`~/.termagent/credentials.json` now supports store version 2, containing the existing credential records plus a bounded audit array. Version-1 D1 files remain readable; the first successful mutation writes the version-2 structure atomically without dropping existing credentials.

Audit events are appended in the same locked/atomic store mutation as create, metadata update, revoke, and remove operations. Activation is recorded after the profile selection is written. The audit ring retains the latest 500 entries, and event timestamps are strictly increasing so an `after` timestamp cursor cannot skip two events created during the same millisecond.

The audit allowlist contains only:

- action and timestamp;
- opaque credential reference;
- provider and account identifiers;
- actor type (`local`, `legacy-token`, or `device`) and opaque device ID when applicable;
- changed metadata field names (`label`, `expiresAt`) for update events.

Credential values, labels, endpoint URLs, arbitrary request-body properties, authorization tokens and provider headers are not written to audit events. Audit reads reconstruct an allowlisted object rather than returning arbitrary parsed properties from disk.

### Authenticated daemon API

Added the following HTTP API under `/api/v1/providers/credentials`:

- `GET /` — list metadata, optionally filtered by `providerId`.
- `GET /:credentialId` — read one metadata record.
- `GET /audit?after=<timestamp>&limit=<1-500>` — bounded chronological audit page.
- `POST /` — create an API-key account.
- `PATCH /:credentialId` — update label and/or expiry (`null` clears expiry).
- `POST /:credentialId/revoke` — revoke an account.
- `DELETE /:credentialId` — remove the credential record while retaining the removal audit event.

Responses are metadata-only. The API never returns secret material. Request fields are type-checked; the `value` field is accepted only on create and is not echoed. `errorStatus()` maps missing credential references to 404 and validation failures to 400.

### Device authorization

The HTTP layer requires both the existing workspace scope and a provider-specific scope:

- reads require `provider:read`;
- mutations require `provider:manage`.

Local access and legacy static bearer-token access currently include both provider scopes. Newly paired devices receive `provider:read`, but not `provider:manage`. This avoids silently granting every newly paired browser/device the ability to replace or revoke provider credentials. An explicit owner-authorized device-scope elevation workflow is not implemented in D2; such devices therefore cannot mutate provider credentials unless separately granted the management scope.

## Verification

Focused host test run:

- D1 credential account-store suite: 16/16 PASS.
- D2 store/audit/daemon API suite: 3/3 PASS.
- Phase 14E pairing/security suite: 6/6 PASS.
- Combined: **25/25 PASS**.
- `npm run build`: PASS.
- Broader affected HTTP/client/security regression group: **46/46 PASS** across seven test files, including server API, SDK and terminal/subagent integration.
- Fresh-extraction archive verification: rebuild PASS, `scripts/verify-dist.mjs` PASS, CLI version `1.18.0`, focused D1/D2/Phase 14E suites **25/25 PASS**, five release bundle checksums and tar contents PASS.
- `npm pack --dry-run --json`: 343 files, 553,896 packed bytes, 2,411,649 unpacked bytes; zero dependencies and zero devDependencies.
- `TERMAGENT_ALLOW_NON_ANDROID=1 npm run device:smoke`: PASS on Linux x64 / Node v22.16.0 only (`termux:false`, zero native addons). This is not Termux validation.

Coverage includes version-1-to-version-2 store migration; preservation of old credentials; audit actor and changed-field metadata; monotonically increasing audit cursors; audit secret/label omission; allowlist projection against tampered extra audit fields; auth requirement; metadata-only create/get/update responses; revoke/remove; input validation; paired-device provider read access; and denial of provider mutation without `provider:manage`.

This verification was performed on the host Linux environment. An attempted serial run of all 107 test files was cut off by the execution window after 24 files; that partial run is not counted as full-repository acceptance. The 46/46 affected regression set and 25/25 fresh-extraction focused set are the accepted test claims for D2. Physical Android/Termux behavior remains unverified.

## Remaining Phase 14J-D work

- Terminal `/connect` and Web View provider-account management using the same daemon-owned service and APIs.
- Explicit owner-authorized provider scope elevation for paired devices.
- Provider-declared OAuth authorization-code/PKCE and device-code flows, including state validation, expiry, cancellation and callback handling.
- Refreshable OAuth token lifecycle with per-credential in-process and cross-process refresh serialization, stale-result protection and restart recovery.
- Provider CLI/command and cloud-identity methods only where descriptors declare support.
- Expanded end-to-end redaction checks across daemon events, logs, error messages, task/session projections and worker restart/revocation paths.
- Physical Termux validation and any separately justified Android-native storage integration.
