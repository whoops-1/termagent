# Phase 17B Research: OpenCode vs. TermAgent Notification Service & Durable Outbox

- **Date**: 2026-12-29
- **OpenCode reference commit**: `c7a2d9181997052aef8c5dfd0aedd42fed728f37`
- **Inspected OpenCode files**:
  - `packages/core/src/automation/event.ts`
  - `packages/core/src/database/migration/20260811161259_execution_claim_attempts.ts`

## Key Findings

1. **No standalone durable notification outbox in OpenCode**: OpenCode's automation layer models inbound event triggers and execution claim attempts, but does not implement a standalone platform-neutral notification outbox with quiet hours, coalescing, rate limiting, and secret redaction.
2. **Claim/attempt lease pattern (`execution_claim_attempts`)**: OpenCode's explicit claim-lease tracking for background execution reinforces separating `claimed` state from terminal completion so crashed workers can be recovered deterministically.

## Adopt / Adapt / Defer Decisions

- **Adopt (Claim Lease + Recovery Pattern)**: Durable `pending -> claimed -> delivered | failed | unknown` state machine with explicit `claimOwner`, `claimedAt`, `claimExpiresAt`, and `dispatchedAt` markers.
- **Adapt (Ambiguous-Delivery Safety)**: Differentiate pre-dispatch crashes (safely returned to `pending`) from post-dispatch crashes/timeouts (transitioned to `unknown` rather than blindly re-sending external notifications).
- **Adapt (Boundary Redaction & Minimal Audit)**: Redact secrets and sensitive command output before writing to `outbox.json` and emit minimal `audit.jsonl` entries containing only metadata/status/redacted errors (no raw notification payload text).
- **Defer**: Channel-specific Telegram transport (`17C`), scheduled automation (`17D`), and daemon health/watchdog exposure (`17E`).
