# Phase 14J-D.1 — API-key/environment credential account store

**Status:** host implementation, regression verification and release packaging complete; physical Termux validation and the remaining Phase 14J-D work are not complete.

## Upstream implementation patterns inspected

- OpenCode snapshot `b659188ac8238bc1ef4f39cc41437aea0e250637`: `packages/core/src/credential.ts`, `packages/core/src/integration.ts`, and `packages/core/src/integration/connection.ts`. Adapted its separation of provider integration identity, connection/account choice, credential record identity, and secret value. Did not import its Effect/Drizzle/SQLite service stack.
- Supplied OpenClaude 0.31.0 archive: `src/utils/providerSecrets.ts`, `src/utils/secureStorage/index.ts`, `fallbackStorage.ts`, `plainTextStorage.ts`, platform storage adapters, `src/integrations/descriptors.ts`, and `src/integrations/registry.ts`. Adapted descriptor-aware auth declarations and explicit platform storage assurance. Did not assume its Linux/macOS/Windows native vaults exist on Android/Termux.

## Implementation

- Added `src/providers/credentials.ts` with a versioned credential file at `~/.termagent/credentials.json`.
- API-key values are stored in credential records. Provider profiles persist only opaque `credentialRef` and independent `accountId` values.
- Credential metadata operations support create/list/get metadata, label update, expiry update, revoke, remove, and status derivation (`active`, `expired`, `revoked`). Secret retrieval is a separate internal operation and refuses expired/revoked records.
- Multiple credential accounts may exist for one provider identity. A profile can activate one account. API-key rotation creates a new credential reference while preserving account identity; old records are retained until explicitly revoked/removed so existing task route snapshots can continue to resolve their pinned credential.
- Provider profiles support `api-key`, `environment`, and `none` auth modes. Environment-variable names may be stored; values are not persisted. Unsupported OAuth/device-code/command/cloud-identity methods fail explicitly in this increment.
- New profile saves store API keys separately. `listProviderProfiles()` removes raw keys from its projection and reports only whether a credential is configured.
- `loadConfig()` hydrates referenced secrets into runtime memory and automatically migrates legacy profile `apiKey` values. Migration writes the credential first and atomically replaces the config second. If storage or config replacement fails, newly created records are removed best-effort and the original config remains intact.
- `TaskManager.spawnWorker()` can recover a persistent credential referenced by a pinned `ProviderRouteSnapshot` after manager restart. It still sends the secret to the worker only over the existing one-shot inherited FD 3 channel.
- Store writes use atomic temporary-file replacement, file/directory sync, in-process serialization, cross-process lock files, dead-owner recovery, symlink rejection, and owner/mode checks. The credential directory is mode `0700`; the file is mode `0600`.

## Storage assurance

The Termux implementation is **owner-only plaintext at rest**. It is not encrypted and is not Android Keystore-backed. A process running under the same Android/Termux UID can read the credential file. This is documented in `SECURITY.md`, `docs/SETUP.md`, `docs/CONFIGURATION.md`, and `ARCHITECTURE.md`. No fake encryption key or colocated ciphertext key was introduced.

## Verification

- `npm run build`: PASS.
- Focused Phase 14J-D credential-account suite: **16/16 PASS** after the cross-process locking and auth-mode cases were added.
- Provider-manager suite: **2/2 PASS**.
- Phase 14I child credential handoff suite: **7/7 PASS**.
- Phase 14J-C route regression suite was also rerun during development and passed.
- All 106 test files were individually verified in bounded per-file runs: 901/901 tests passed before the final profile-projection regression was added. The final changed suites (14J-A descriptor registry, 14J-D credential account store, and provider manager) were rerun together: 31/31 passed, bringing verified coverage to 902 passing tests. `npm run build`, `scripts/verify-dist.mjs`, all 7 Web View JavaScript syntax checks, CLI version, package dry-run, source-hygiene scan, and all five release target bundle checks passed. Package dry-run: 343 files, 550,924 packed bytes, 2,394,255 unpacked bytes. Release bundles were generated and checksum/tar-content verified for android-armv7, android-arm64, linux-armv7, linux-arm64, and linux-x64. Device smoke rehearsal passed only on Linux x64 (`termux:false`, zero native addons); physical Termux validation remains pending. The aggregate `node --test` runner stalled in this environment, so test acceptance used per-file bounded runs with all 106 files accounted for; no files were omitted. The complete source archive `TermAgent-1.18.0-Phase14J-D1-Credential-Account-Store-2026-11-17.zip` was created, extracted into a clean directory, rebuilt, passed `scripts/verify-dist.mjs`, reported CLI version `1.18.0`, passed the 16/16 credential-account suite, and passed all five bundled target checksums.
- Physical Termux/Android validation remains pending.

## Remaining Phase 14J-D work

- Daemon-owned typed credential/account APIs and safe audit events.
- Terminal/Web View account management and `/connect` flow.
- OAuth authorization-code/PKCE, device-code, provider command, and cloud identity methods, added only where provider descriptors declare support.
- Refreshable token lifecycle and concurrent refresh semantics.
- Full credential redaction audit across daemon events, logs, error messages, task/session projections, and worker restart/revocation paths.
- Device-level storage/permission/recovery validation and a future design decision for any encrypted or Android-native vault.
