# HTTP API and Client SDK

TermAgent exposes a small JSON/HTTP API for integrations, remote terminals, and automation. The default server listens on localhost.

## Endpoints

### Runtime

- `GET /health`
- `GET /api/v1/info`
- `GET /api/v1/models`
- `GET /api/v1/agents`
- `GET /api/v1/skills`
- `GET /api/v1/tools`

### Sessions

- `GET /api/v1/sessions`
- `POST /api/v1/sessions`
- `GET /api/v1/sessions/:id`
- `GET /api/v1/sessions/:id/messages?after=N`
- `GET /api/v1/sessions/:id/events?after=N`
- `GET /api/v1/sessions/:id/events/stream?after=N`
- `GET /api/v1/sessions/:id/status`
- `GET /api/v1/sessions/:id/diff`
- `POST /api/v1/sessions/:id/prompt`
- `POST /api/v1/sessions/:id/interrupt`
- `POST /api/v1/sessions/:id/undo`
- `POST /api/v1/sessions/:id/redo`
- `POST /api/v1/sessions/:id/fork`
- `GET /api/v1/sessions/:id/checkpoints`
- `POST /api/v1/sessions/:id/checkpoint`

### Provider credentials

All credential endpoints are authenticated. Responses are metadata-only: they never return API-key values.

- `GET /api/v1/providers/credentials?providerId=<provider-id>` — list account metadata; `providerId` is optional.
- `GET /api/v1/providers/credentials/:credentialId` — read one account's metadata.
- `GET /api/v1/providers/credentials/audit?after=<timestamp>&limit=<1-500>` — read bounded audit events. The first page returns the oldest events still in the bounded audit ring; subsequent pages use the greatest returned `at` timestamp as `after`.
- `POST /api/v1/providers/credentials` — create an API-key account. JSON body: `{ "providerId": "openai-compatible", "value": "...", "label": "optional", "expiresAt": 1800000000000 }`.
- `PATCH /api/v1/providers/credentials/:credentialId` — update `label` and/or `expiresAt`; use `null` to clear expiry.
- `POST /api/v1/providers/credentials/:credentialId/revoke` — revoke an account without deleting its audit history.
- `DELETE /api/v1/providers/credentials/:credentialId` — permanently remove an account record while retaining its removal audit event.

Read endpoints require `provider:read`; mutations require `provider:manage`, in addition to the normal workspace HTTP scope. Local access and legacy static bearer tokens currently receive both scopes. Newly paired devices receive `provider:read` but **not** `provider:manage` by default; credential mutation is not silently granted to every newly paired browser/device. An explicit device-scope elevation workflow is not part of D2 yet.

Audit records contain action, timestamp, credential/provider/account references, actor and changed metadata-field names only. They do not contain credential values, labels, endpoint URLs, or request bodies. The audit ring retains at most 500 records.

### Tasks

- `GET /api/v1/tasks`
- `GET /api/v1/tasks/:id`
- `GET /api/v1/tasks/:id/events`
- `POST /api/v1/tasks/:id/cancel`

## Authentication

Set `TERMAGENT_SERVER_TOKEN` or pass `--token` to require a bearer token. Clients send `Authorization: Bearer <token>`.

## Prompt streaming

The streaming prompt endpoint emits these events as available:

- `reasoning`
- `text`
- `tool_start`
- `tool_end`
- `done`
- `error`

## Session event streaming

The session event stream emits a `ready` event, followed by persisted session events with an offset. Heartbeats keep idle connections discoverable to proxies and clients.

## Client SDK

Import the dependency-free client with:

```js
import { TermAgentClient } from 'termagent/client'

const client = new TermAgentClient({ baseUrl: 'http://127.0.0.1:4096' })
const sessions = await client.listSessions()
```

The SDK uses standard `fetch`, `Headers`, `URL`, and streaming Web APIs available in modern Node.js runtimes. It has no additional runtime dependency.
