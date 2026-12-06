# MCP resource subscriptions — Phase 14J-D31

D31 adds per-resource change subscriptions to the existing MCP connection and manager. It does not add a second transport or a durable resource cache.

## Protocol compatibility

### Modern protocol (`2026-07-28`)

TermAgent uses the connection's existing `subscriptions/listen` stream and adds the selected URIs to `params.notifications.resourceSubscriptions`. The requested filter is sent together with the already-supported tools, resources-catalog and prompt-catalog change filters. Acknowledgements must arrive as `notifications/subscriptions/acknowledged`, correlate to the request ID through `_meta.io.modelcontextprotocol/subscriptionId`, and include a `notifications` object. The acknowledged resource URI list and notification flags must be a subset of what TermAgent requested. Notifications are accepted only for an acknowledged, still-live subscription ID and only when their URI is present in that subscription's acknowledged resource filter.

The client uses one listener per MCP connection. Adding or removing a URI replaces that listener with a new filter; it does not create a parallel event stream. A cancellation can race the server's first acknowledgement, so a late acknowledgement for a locally cancelled request ID is ignored. Unknown or duplicate acknowledgements remain protocol errors. Streamable HTTP uses the listener's SSE response; stdio demultiplexes notifications by subscription ID.

### Legacy protocol (`2025-11-25` initialize era)

When `resources.subscribe` is advertised, TermAgent calls `resources/subscribe` and `resources/unsubscribe`. Resource-update notifications are accepted only for URIs that TermAgent has subscribed to. Stdio notifications use the existing JSON-RPC channel; legacy Streamable HTTP notifications arrive on the existing GET event stream. No additional polling or HTTP transport is introduced.

## Runtime and persistence model

The manager tracks desired resource URIs as **LIVE** state. It restores them when a server connection is replaced or reconnects during the lifetime of the same daemon process. A manual disconnect does not erase the desired list; removing the MCP server does. The desired list is not written to MCP configuration, project state, or session history, and is not restored after a daemon restart.

The update feed is also **LIVE** state. It records only update metadata (`sequence`, `server`, `uri`, `timestamp`) in a bounded 256-entry in-memory ring. It does not copy resource contents into the event feed. Consumers should use the existing resource-read operation/tool when they need the latest content. The sequence is process-local, not a durable cursor; `oldestSequence` lets a client detect that its cursor predates the retained window. Updates can be lost while the daemon is offline or after restart.

## Daemon API

All routes require device authentication. Reads use `provider:read`; subscription mutations use `provider:manage`.

- `GET /api/v1/mcp/resources/subscriptions` returns servers with a non-empty desired URI set, along with protocol era, requested URIs and currently active URIs.
- `GET /api/v1/mcp/resources/updates?after=0&limit=100` returns a bounded update page with `nextSequence`, `currentSequence`, `oldestSequence` and `hasMore`. The limit is 1–256.
- `POST /api/v1/mcp/:name/resources/subscribe` with `{ "uri": "..." }` requests an update subscription.
- `POST /api/v1/mcp/:name/resources/unsubscribe` with `{ "uri": "..." }` removes one requested subscription.

URIs must be non-empty, no longer than 4096 characters and contain no whitespace or control characters. A modern server may acknowledge a subset of the requested filter; `requested` therefore can contain a URI that is not yet in `active`.

The typed `TermAgentClient` exposes `listMCPResourceSubscriptions()`, `listMCPResourceUpdates(after, limit)`, `subscribeMCPResource(server, uri)` and `unsubscribeMCPResource(server, uri)`.

## Boundaries

A resource-update notification is a signal that a resource may have changed, not proof of its new contents. Resource content remains external untrusted data and is subject to the D30 output bounds and sanitization when read. Subscription status and update history are in-memory only. The update feed is not a durable event bus and must not be treated as one.
