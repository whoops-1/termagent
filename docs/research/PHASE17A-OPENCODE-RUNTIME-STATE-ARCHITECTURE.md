# Upstream Research: OpenCode & OpenClaude Runtime State Architecture (Phase 17A)

- **Upstream repositories inspected:**
  - OpenCode (`https://github.com/anomalyco/opencode`, commit `c7a2d9181997052aef8c5dfd0aedd42fed728f37`): `packages/util/src/global.ts`, `packages/core/src/project.ts`
  - Existing OpenClaude/TermAgent runtime store characterization: `docs/research/OPENCLAUDE-TERMAGENT-RUNTIME-STORE-REVIEW-2026-11-12.md`
- **Date:** 2026-12-30

## Upstream Comparison & Adopt/Adapt/Defer Decisions

| Capability | Upstream Pattern | Decision | TermAgent Mapping |
| --- | --- | --- | --- |
| Central runtime state root | OpenCode `Global.Path` (`data`, `cache`, `config`, `state`, `tmp`) + OpenClaude `OPENCLAUDE_CONFIG_DIR` | **Adapt** | `src/runtime/state-root.ts` (`resolveRuntimeStateRoot()`, `createRuntimePaths()`) with `TERMAGENT_STATE_ROOT` override while preserving `~/.termagent` default and explicit domain `RuntimeStateClass` (`DURABLE`, `DERIVED`, `ARTIFACT`, `SENSITIVE_DIAGNOSTIC`). |
| Filesystem-only VCS root & opaque project identity | OpenCode `Project.root()` (walks `.git`/`.hg` without executing VCS subprocesses) + canonical directory tracking | **Adapt** | `src/runtime/project-index.ts` (`findVcsRoot()`, `computeProjectId()` → `proj_<16-hex>`, `ProjectIndexStore` under `projects/index.json`). Raw absolute paths are never used as directory names. |
| Reference-safe retention & opaque snapshots | OpenClaude separated lifecycles + TermAgent `snapshots/<sessionId>/` Git boundary | **Adapt** | `src/runtime/lifecycle.ts` (`runRuntimeLifecycleSweep()`) protects referenced `tool-output://` IDs, active/running tasks, and recoverable snapshots while treating `snapshots/<sessionId>/` strictly as an opaque Git repo boundary. |
| Safe trace export isolation | TermAgent review finding (trace ZIPs beside live traces) | **Adopt** | `paths.resolveSafeTraceExportPath()` rejects any destination inside `provider-traces/` and defaults to `<stateRoot>/exports/`. |
| Versioned, resumable, rollback-safe migrations | OpenCode versioned migrations + TermAgent 17A safety gate | **Adapt** | `src/runtime/migration.ts` (`RuntimeMigrationManager`, `termagent-migration-v1`): dry-run SHA-256 manifest, copy-and-verify before source deletion, resumable status tracking, post-migration audit, and SHA-256-verified rollback. |
| Full SQLite session migration | OpenCode Drizzle/SQLite store | **Defer** | TermAgent keeps its zero-dependency canonical `SessionStore` JSONL contract and legacy flat-path reader intact during the Phase 17A index rollout. |
