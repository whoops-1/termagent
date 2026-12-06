# Phase 14I-C — Child-provider credential handoff

Date: 2026-11-12  
Status: **PARTIAL IMPLEMENTATION — focused tests pass**

## Upstream implementation research

Reviewed the supplied OpenClaude source archive and its task/worker lifecycle. Reviewed OpenCode's provider-service boundary, where the active provider authentication is resolved for the request rather than serialized into child-session/task data. TermAgent has detached Node worker processes, so it adapts that separation using its existing `TaskManager`: select a child provider route in the parent, persist only a safe route snapshot, and pass a process-memory credential to the child through an inherited pipe. No new provider service, credential database or worker runtime was introduced.

## Implementation

### One provider snapshot path

- Added `childProviderSnapshot()` to `src/tasks/task-provider.ts` and removed the duplicated snapshot helpers from `parallel.ts` and `background.ts`.
- Resolve `ProviderRouter` explicitly with `select('subagent')`; do not infer a child route from whichever parent provider happened to be most recently active.
- Preserve the selected provider ID/adapter, model, base URL and remaining non-secret `ProviderConfig` fields, including variant/reasoning/output/context/extra settings.
- Remove `apiKey` before persisting task records. Keep an `apiKeyEnv` reference only if that environment variable is present in the parent; reject a missing remote environment credential before launch. Local loopback endpoints may intentionally remain keyless.
- `task`, `background_agent` and `parallel_agents` all pass the same safe snapshot and any memory-only credential to the existing `TaskManager`.

### Process-local secret handoff

- `TaskManager.createAgent()` sanitizes the provider snapshot even if a caller passes `apiKey` directly. It stores an opaque `providerCredentialRef` in the task and retains the secret only in its process-local map.
- For memory-only keys, `spawnWorker()` opens an inherited child file descriptor 3 and sends the key through that pipe. No secret appears in environment variables, argv, task JSON, task event payloads, task output, or logs.
- `worker-entry.ts` reads and closes fd 3, deletes the non-secret handoff marker from its environment, and passes the value to `runTaskWorker()`.
- `normalizeProvider()` refuses a worker start when the task has a credential reference but the handoff is absent. The returned `apiKey` is applied only to the worker's in-memory provider config.
- When a manager restarts, a memory-only credential is intentionally unavailable. The task fails fast with a clear rebind instruction rather than falling back to an unauthenticated request or reading a secret from disk.
- Resuming a terminal `task_id` snapshots the current selected route, requires matching provider/model/base URL, refreshes the safe snapshot and rebinds the in-memory credential before spawning. A different route is rejected to preserve child-session continuity.
- Worker environment now also receives the TaskManager's configured session root so detached workers use the same configured session store.

This is a daemon-owned, process-local credential reference, not a persistent vault. The user must reselect the same route after process restart for a memory-only key to be rebound. Environment-backed values remain dependent on the parent environment being available to the worker process.

## Regression coverage

`tests/phase14i-child-provider-credentials.test.mjs` covers:

1. Memory-only key is separated from the persisted snapshot.
2. Environment-backed key keeps only its variable name.
3. ProviderRouter selects the `subagent` route.
4. Missing remote environment key fails preflight; keyless loopback route is allowed.
5. Task JSON and event logs contain no raw key.
6. fd 3 transfers the key to a spawned child without exposing it in `process.env`.
7. Restarted TaskManager refuses a stale opaque reference until rebind.
8. A resumed `task_id` rebinds the same route's credential and passes it to the worker.
9. Background-agent and parallel-agent tools use the shared snapshot path.
10. Worker provider normalization requires the private handoff and restores the key only in memory.
11. The actual detached `worker-entry.js` consumes fd 3 and successfully authenticates to a local mock provider with the selected memory-only key.

## Verification

- `npm run build` — PASS.
- Core Phase 14I child credential + parent reconciliation + background report delivery + Phase 13I task subset — **26/26 PASS**. Expanded nine-file compatibility batch (including Phase 14F.5 subagents, Phase 13N-G specialists, tool contracts, runtime features and release hardening) — **52/52 PASS**.
- Deterministic local fixtures only; no provider endpoint was contacted and no external AI/API tokens were consumed.
- Full repository test suite was not rerun for this increment. The previous complete-suite attempt exceeded its configured execution cap and was not marked as passed.
- No physical Termux test or live terminal/Web View test was performed.

## Remaining scope

- A complete immutable provider/account/adapter descriptor and explicit account identity.
- Credential lifecycle (OAuth/device flow, refresh, expiry, account switching, secure vault) and daemon restart UX beyond same-route rebind.
- Provider-specific capability/endpoint validation and 401/403 versus transient-error classification with bounded retries.
- Hard parent completion gating, no-progress/duplicate launch prevention, session lock integrity, JSONL sequence indexing, notification crash/race coverage and live event convergence.

Phase 14I remains IN PROGRESS. Phase 14H remains IN PROGRESS and is treated as a monitored risk under the user's explicit decision to proceed without exhaustive provider-backed validation.
