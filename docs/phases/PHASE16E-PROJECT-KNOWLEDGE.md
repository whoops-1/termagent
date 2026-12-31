# Phase 16E — Memory & Project Knowledge + Cloudflare Workers AI

## Scope Delivered

### 1. Cloudflare Workers AI Provider & Transport Hardening
- **`src/providers/registry.ts`**:
  - Added `cloudflare-workers-ai` (`kind: 'vendor'`, `vendorId: 'cloudflare'`, `adapterId: 'openai-compatible'`, `protocol: 'openai-chat-completions'`, `authMethods: ['api-key', 'environment']`, canonical endpoint `https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1`, default model `@cf/meta/llama-3.3-70b-instruct-fp8-fast`).
  - Hardened `validateProviderEndpoint()`: rejects unreplaced template placeholders (`YOUR_ACCOUNT_ID`, `YOUR_RESOURCE`, `{...}`, `<...>`, and percent-encoded variants), expands loopback detection to `127.0.0.0/8` and `localhost.localdomain` (matching `model-discovery.ts`), and strips trailing slashes on `pathname` only so query parameters remain intact.
- **`src/providers/model-metadata.ts`**:
  - Added verified Cloudflare Workers AI flagship model entries: `@cf/meta/llama-3.3-70b-instruct-fp8-fast` (128K context / 8,192 output, tools), `@cf/qwen/qwen2.5-coder-32b-instruct` (32,768 context / 8,192 output, tools), and `@cf/deepseek-ai/deepseek-r1-distill-qwen-32b` (80K context / 8,192 output, reasoning).
- **`src/providers/openai-compatible.ts`**:
  - Added `buildOpenAICompatibleChatUrl()` to strip multiple trailing slashes, keep query parameters after `/chat/completions`, and fail fast on unreplaced endpoint placeholders.
  - Added `applySafeCustomHeaders()` so configured `ProviderConfig.headers` (e.g., `HTTP-Referer`, `X-Title`, `cf-aig-metadata`) are applied safely while rejecting invalid header names, CRLF/control-character injection, and reserved auth/transport headers (`authorization`, `api-key`, `host`, `content-length`, `content-type`, `transfer-encoding`, `connection`, `proxy-authorization`, `cookie`).

### 2. Phase 16E — Workspace-Scoped Project Knowledge (`src/context/knowledge.ts`, `src/tools/knowledge.ts`)
- **Single Authoritative Owner**: `ProjectKnowledgeStore` persists durable workspace knowledge in `.termagent/knowledge/store.json` using owner-only permissions (`0o700`/`0o600`), cross-process directory locks (`acquireProcessLock`/`releaseProcessLock`), and atomic temp-file renames.
- **Durable vs. Repository-Derived Separation**:
  - Durable records (`origin: 'durable'`) cover `user-note`, `project-decision`, `convention`, `constraint`, and `workflow`.
  - Repository-derived facts (`origin: 'repo-derived'`, e.g., `AGENTS.md` / `TERMAGENT.md`) are collected live via `collectDerivedRepoFacts()` and are explicitly rejected from durable `save()` and `importKnowledge()`.
- **Provenance & Explicit Invalidation**:
  - Every record tracks `version`, `source`, `author`, `sessionId`, `turnId`, `createdAt`, `updatedAt`, `verifiedAt`, optional `expiresAt`, `contentHash`, and workspace-contained `fileRefs` (SHA-256 hashed at capture time; rejects `..` traversal and symlinks escaping the workspace).
  - Secret-pattern checks prevent raw API keys, Bearer tokens, and private key blocks from being persisted.
  - `checkInvalidations()` detects TTL expiration (`ttl-expired`) and referenced file content/existence drift (`file-drift`), marking records `stale` without deleting history; `invalidate()` records manual/superseded invalidation; `verify({ refreshFileRefs: true })` re-hashes and reactivates verified records.
- **Optional Semantic Retrieval Without Storage Coupling**:
  - Built-in zero-dependency BM25-style lexical retrieval works out of the box.
  - Optional pluggable `KnowledgeEmbeddingProvider` enables hybrid lexical + cosine-similarity scoring without coupling durable JSON storage to any vector database, and degrades cleanly to lexical retrieval if the embedder fails.
- **Inspectable, Reversible Import/Export & CLI/Agent Surface**:
  - `exportKnowledge()` emits checksum-verified `termagent-knowledge-v1` bundles.
  - `importKnowledge()` supports `dryRun` diff preview, `merge`/`replace` modes, checksum verification, automatic pre-import backup snapshots under `.termagent/knowledge/backups/`, and atomic `rollbackImport(backupId)`.
  - Exposed builtin tools `knowledge_search`, `knowledge_save`, and `knowledge_invalidate` in `src/tools/builtin.ts`, plus CLI `/memory [list|check|derived|export|import|backups|rollback]` commands in `src/cli/repl.ts`.

### 3. Daemon HTTP API, SDK Client, Attached Terminal & Web View (`/memory`)
- **Protocol & HTTP API (`src/protocol/api.ts`, `src/server/api.ts`, `src/server/http.ts`)**:
  - Advertises `'knowledge'` in `/api/v1/info`.
  - Exposes `/api/v1/knowledge` (`GET` list/search, `POST` save), `/api/v1/knowledge/:id` (`GET`, `POST /invalidate`, `POST /verify`), `/api/v1/knowledge/check` (`POST`), `/api/v1/knowledge/derived` (`GET`), `/api/v1/knowledge/export` (`GET`), `/api/v1/knowledge/import` (`POST`), `/api/v1/knowledge/backups` (`GET`), and `/api/v1/knowledge/backups/:backupId/rollback` (`POST`).
  - Enforces `workspace:read` on `GET` and `workspace:write` on `POST`, mapping validation/secret/path errors to HTTP `400` and missing records/backups to HTTP `404`.
- **SDK Client & Attached Terminal (`src/client/client.ts`, `src/cli/daemon-client.ts`)**:
  - Added typed knowledge methods on `TermAgentClient` and full `/memory [list|search|check|derived|export|import|backups|rollback]` commands in the attached terminal daemon client.
- **Web View (`web/app/index.html`, `web/app/app.js`)**:
  - Added sidebar **Memory** button (`#memoryBtn` with live `#memoryCount` badge) and `/memory` slash command.
  - Added interactive sheets for searching/filtering durable records, adding new records, checking file-drift/TTL staleness, re-verifying or invalidating records, viewing live `repo-derived` facts, exporting checksum-verified JSON bundles, previewing dry-run imports, and rolling back pre-import backups.

## Verification
- Verified on Linux x64 (Node `v22.14.0`):
  - `npm run build` (`tsc -p tsconfig.json`): PASS
  - `node scripts/verify-dist.mjs`: PASS
  - `tests/context/phase16e-project-knowledge.test.mjs`: PASS
  - `tests/providers/phase14j-catalog-and-fallback.test.mjs` & `tests/phase14j-a-provider-descriptor-registry.test.mjs`: PASS
  - `npm pack --dry-run`: PASS
- Not verified in this environment: physical Android/Termux device execution and live Cloudflare Workers AI network requests.
