# Phase 17A Completion Report: Runtime-State Architecture, Project Index, Lifecycle & Migrations

- **Status:** Host implementation and characterization/regression coverage complete (physical Termux/Android verification remains open).
- **Research record:** `docs/research/PHASE17A-OPENCODE-RUNTIME-STATE-ARCHITECTURE.md` and `docs/research/OPENCLAUDE-TERMAGENT-RUNTIME-STORE-REVIEW-2026-11-12.md`.
- **Dependencies added:** Zero production dependencies (Node 22+ built-ins only).

## Summary of Changes

1. **Central Runtime Path Resolver (`src/runtime/state-root.ts`)**
   - `resolveRuntimeStateRoot()` supports explicit `stateRoot` and `TERMAGENT_STATE_ROOT` while preserving `~/.termagent` by default.
   - `createRuntimePaths()` registers explicit domain owners, state classes (`DURABLE`, `DERIVED`, `ARTIFACT`, `SENSITIVE_DIAGNOSTIC`), opaque boundaries (`snapshots`), per-session task/trace path helpers, and `resolveSafeTraceExportPath()` (enforcing that trace exports land outside `provider-traces/`).

2. **Stable Project / Workspace Identity Index (`src/runtime/project-index.ts`)**
   - `ProjectIndexStore` maintains an atomic, lock-safe `<stateRoot>/projects/index.json` (`termagent-project-index-v1`, `0o700`/`0o600`).
   - Canonicalizes symlinks, discovers VCS roots filesystem-only (`findVcsRoot()`), derives opaque `proj_<16-hex>` IDs (never raw absolute paths as directory names), and indexes legacy flat `sessions/<id>.jsonl` without modifying them.

3. **Per-Domain Lifecycle & Reference-Safe GC (`src/runtime/lifecycle.ts`)**
   - `runRuntimeLifecycleSweep()` supports `dryRun` (default) and live execution with per-domain retention windows.
   - Protects all `tool-output://` IDs referenced in durable session logs, live/running tasks, and recoverable snapshots for active/existing sessions; treats `snapshots/<sessionId>/` strictly as an opaque boundary.

4. **Versioned Migration Engine (`src/runtime/migration.ts`)**
   - `RuntimeMigrationManager` (`termagent-migration-v1`) provides dry-run SHA-256 manifest planning (`planGroupTasksBySession()`), resumable copy-and-verify execution (`executeMigration()`), post-migration audit (`auditMigration()`), and SHA-256-verified rollback (`rollbackMigration()`).

5. **Live Cloudflare Workers AI Verification & Bug Fix**
   - Live smoke test against Cloudflare Workers AI (`@cf/qwen/qwen3.8-27b` with `cf-aig-gateway-id: default`) caught and fixed an empty `tools: []` rejection bug in `src/providers/openai-compatible.ts` (now omits `tools` when empty).
   - Verified both live streaming + reasoning + usage and live Phase 16F `json_schema` structured output against `@cf/qwen/qwen3.8-27b`, and added `@cf/qwen/qwen3.8-27b` to `src/providers/model-metadata.ts`.
