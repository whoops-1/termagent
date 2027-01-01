import crypto from 'node:crypto'
import type { ToolContext, ToolDefinition, ToolResult } from '../tools/types.js'
import type { NotificationOutbox } from './outbox.js'
import type { NotificationImportance } from './types.js'

const FORBIDDEN_TARGET_KEYS = new Set([
  'recipient',
  'recipients',
  'to',
  'target',
  'chatId',
  'chat_id',
  'userId',
  'user_id',
  'channel',
  'channelId',
  'email',
  'phone',
  'webhook',
  'url',
])

const ALLOWED_IMPORTANCE = new Set<NotificationImportance>(['low', 'normal', 'high', 'urgent'])

export interface NotifyOwnerPolicy {
  /** Must return true only when a single private owner channel is explicitly paired and active. */
  readonly isOwnerPaired: () => boolean | Promise<boolean>
  /** Optional policy gate to disable model-initiated owner notifications. Defaults to true when paired. */
  readonly allowModelNotify?: () => boolean | Promise<boolean>
  /** Optional project identity attached to enqueued owner messages. */
  readonly projectId?: string
}

export interface NotifyOwnerToolDeps {
  readonly outbox: NotificationOutbox
  readonly policy: NotifyOwnerPolicy
  /** Optional immediate dispatch hook so paired owners receive notifications promptly. */
  readonly onEnqueued?: (recordId: string, signal?: AbortSignal) => Promise<void>
}

const NOTIFY_OWNER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'summary'],
  properties: {
    title: {
      type: 'string',
      description: 'Short plain-text title for the paired owner notification (max 140 characters).',
      maxLength: 140,
    },
    summary: {
      type: 'string',
      description: 'Concise plain-text summary for the paired owner (max 500 characters). Never include secrets or credentials.',
      maxLength: 500,
    },
    importance: {
      type: 'string',
      enum: ['low', 'normal', 'high', 'urgent'],
      description: 'Optional urgency level. Defaults to high.',
    },
  },
}

/**
 * Policy-gated model-facing `notify_owner` tool.
 *
 * Security invariants:
 * - Has NO recipient/target argument and rejects any injected target keys.
 * - May target only the paired owner under explicit runtime policy.
 * - Enqueues into the daemon-owned NotificationOutbox (secrets redacted at the boundary).
 * - Never added as a generic arbitrary-target messaging tool.
 */
export function createNotifyOwnerTool(deps: NotifyOwnerToolDeps): ToolDefinition {
  return {
    name: 'notify_owner',
    description: 'Send a concise status, milestone, blocker, or requested update to the paired TermAgent owner on Telegram. Use when the user asks to be notified or when an important long-running task finishes or needs attention. Do not mirror ordinary replies or include secrets. No recipient argument is accepted.',
    schema: NOTIFY_OWNER_SCHEMA,
    inputSchema: NOTIFY_OWNER_SCHEMA,
    risk: 'write',
    readOnly: false,
    concurrency: 'safe',
    parallelSafe: true,
    kind: 'local',
    provenance: { kind: 'builtin', source: 'notifications' },
    permission: {
      action: 'network',
      resources: () => ['telegram:owner'],
    },
    async preflight(args: Record<string, unknown>) {
      if (!args || typeof args !== 'object' || Array.isArray(args)) {
        throw new Error('notify_owner requires an object with title and summary')
      }
      for (const key of Object.keys(args)) {
        if (FORBIDDEN_TARGET_KEYS.has(key)) {
          throw new Error(`notify_owner does not accept a target or recipient argument ("${key}"); notifications may only target the paired owner`)
        }
        if (key !== 'title' && key !== 'summary' && key !== 'importance') {
          throw new Error(`notify_owner received unsupported argument "${key}"`)
        }
      }
      if (typeof args.title !== 'string' || args.title.trim().length === 0) {
        throw new Error('notify_owner requires a non-empty string title')
      }
      if (typeof args.summary !== 'string' || args.summary.trim().length === 0) {
        throw new Error('notify_owner requires a non-empty string summary')
      }
      if (args.importance !== undefined && !ALLOWED_IMPORTANCE.has(args.importance as NotificationImportance)) {
        throw new Error(`notify_owner importance must be one of low, normal, high, urgent`)
      }
    },
    async execute(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
      await this.preflight?.(args, ctx)

      const paired = await deps.policy.isOwnerPaired()
      if (!paired) {
        return {
          title: 'notify_owner blocked',
          output: 'Notification not queued: no owner channel is currently paired. Tell the user to run /telegram in the TUI or open Telegram in the Web View to pair their bot.',
          metadata: { queued: false, delivered: false, reason: 'owner_not_paired' },
        }
      }

      const allowed = deps.policy.allowModelNotify ? await deps.policy.allowModelNotify() : true
      if (!allowed) {
        return {
          title: 'notify_owner blocked',
          output: 'Notification not queued: model-initiated owner notifications are disabled by policy.',
          metadata: { queued: false, delivered: false, reason: 'policy_disabled' },
        }
      }

      const title = String(args.title).trim()
      const summary = String(args.summary).trim()
      const importance: NotificationImportance = (args.importance as NotificationImportance) ?? 'high'
      const keyBasis = ctx.toolCallId || ctx.turnId || crypto.createHash('sha256').update(`${title}\n${summary}`).digest('hex').slice(0, 12)
      const dedupeKey = `owner.message:${ctx.sessionID}:${keyBasis}`

      const result = await deps.outbox.enqueue({
        dedupeKey,
        category: 'owner.message',
        importance,
        title,
        summary,
        projectId: deps.policy.projectId,
        sessionId: ctx.sessionID,
        taskId: ctx.taskId,
        sourceEventType: 'tool.notify_owner',
      })

      let latest = result.record
      if (result.action !== 'suppressed' && deps.onEnqueued) {
        await deps.onEnqueued(result.record.id, ctx.abort).catch(() => undefined)
        latest = (await deps.outbox.get(result.record.id)) ?? result.record
      }

      const statusLine = result.action === 'suppressed'
        ? `Owner notification suppressed by notification preferences (${latest.suppressionReason ?? 'policy'}).`
        : latest.status === 'delivered'
          ? `Owner notification delivered to paired Telegram chat (id: ${latest.id}${latest.externalId ? `, message: ${latest.externalId}` : ''}).`
          : latest.status === 'failed'
            ? `Owner notification failed to deliver (id: ${latest.id}, error: ${latest.lastError ?? 'unknown error'}).`
            : latest.status === 'unknown'
              ? `Owner notification delivery outcome is unknown (id: ${latest.id}, error: ${latest.lastError ?? 'ambiguous transport error'}).`
              : `Owner notification ${result.action} (id: ${latest.id}, status: ${latest.status}${latest.lastError ? `, lastError: ${latest.lastError}` : ''}).`

      return {
        title: `notify_owner (${latest.status === 'delivered' ? 'delivered' : result.action})`,
        output: statusLine,
        metadata: {
          queued: result.action !== 'suppressed',
          delivered: latest.status === 'delivered',
          action: result.action,
          id: latest.id,
          status: latest.status,
          externalId: latest.externalId,
          suppressionReason: latest.suppressionReason,
          lastError: latest.lastError,
        },
      }
    },
  }
}
