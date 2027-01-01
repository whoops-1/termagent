import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createRuntimePaths } from '../runtime/state-root.js'
import { acquireProcessLock, releaseProcessLock } from '../util/process-lock.js'
import { redactNotificationText } from './redact.js'
import type {
  NotificationDeliveryAdapter,
  NotificationDeliveryResult,
  NotificationOutboxRecord,
} from './types.js'

export const TELEGRAM_STATE_SCHEMA = 'termagent-telegram-companion-v1'
export const TELEGRAM_CREDENTIALS_SCHEMA = 'termagent-telegram-credentials-v1'
export const TELEGRAM_MAX_MESSAGE_LENGTH = 4096
const TELEGRAM_SAFE_TEXT_LIMIT = 3900
const MAX_PROCESSED_UPDATES = 256
export const TELEGRAM_BOT_TOKEN_RE = /^\d{5,15}:[A-Za-z0-9_-]{20,120}$/

export type TelegramIngressMode = 'none' | 'polling' | 'webhook'
export type TelegramTokenSource = 'option' | 'env' | 'store' | 'none'

export interface TelegramOwnerPairing {
  readonly chatId: number
  readonly userId?: number
  readonly username?: string
  readonly firstName?: string
  readonly pairedAt: number
  readonly pairedVia: 'start' | 'pair' | 'explicit'
}

export interface TelegramPendingChallenge {
  readonly codeHash: string
  readonly createdAt: number
  readonly expiresAt: number
  readonly consumedAt?: number
}

export interface TelegramBotIdentity {
  readonly id: number
  readonly username?: string
  readonly firstName?: string
  readonly verifiedAt?: number
}

export interface TelegramWebhookInfo {
  readonly active: boolean
  readonly url?: string
  readonly pendingUpdateCount?: number
  readonly lastErrorMessage?: string
}

export interface TelegramCompanionState {
  readonly schema: typeof TELEGRAM_STATE_SCHEMA
  readonly updatedAt: number
  readonly ingressMode: TelegramIngressMode
  readonly owner?: TelegramOwnerPairing
  readonly pendingChallenge?: TelegramPendingChallenge
  readonly failedAttempts: number[]
  readonly lastUpdateId: number
  readonly processedUpdateIds: number[]
  readonly bot?: TelegramBotIdentity
  readonly webhookActive?: boolean
  readonly webhookUrl?: string
  readonly lastPollAt?: number
  readonly lastError?: string
}

export interface TelegramChat {
  readonly id: number
  readonly type: 'private' | 'group' | 'supergroup' | 'channel' | string
  readonly username?: string
  readonly first_name?: string
}

export interface TelegramUser {
  readonly id: number
  readonly is_bot?: boolean
  readonly username?: string
  readonly first_name?: string
}

export interface TelegramMessage {
  readonly message_id: number
  readonly date?: number
  readonly text?: string
  readonly chat: TelegramChat
  readonly from?: TelegramUser
}

export interface TelegramUpdate {
  readonly update_id: number
  readonly message?: TelegramMessage
}

export interface TelegramInboundResult {
  readonly updateId: number
  readonly handled: boolean
  readonly action:
    | 'duplicate_ignored'
    | 'non_private_rejected'
    | 'bot_sender_rejected'
    | 'rate_limited'
    | 'paired'
    | 'invalid_code'
    | 'expired_code'
    | 'already_paired'
    | 'deferred_control_command'
    | 'ignored'
  readonly replyText?: string
  readonly replySent?: boolean
  readonly replyError?: string
  readonly owner?: TelegramOwnerPairing
}

export interface TelegramCompanionStatus {
  readonly ingressMode: TelegramIngressMode
  readonly tokenConfigured: boolean
  readonly tokenSource: TelegramTokenSource
  readonly paired: boolean
  readonly owner?: Omit<TelegramOwnerPairing, 'chatId' | 'userId'> & { readonly chatIdMasked: string }
  readonly bot?: TelegramBotIdentity
  readonly webhookActive?: boolean
  readonly webhookUrl?: string
  readonly hasPendingChallenge: boolean
  readonly pairingExpiresAt?: number
  readonly lastUpdateId: number
  readonly lastPollAt?: number
  readonly lastError?: string
}

export interface TelegramPairingChallenge {
  readonly code: string
  readonly expiresAt: number
  readonly ttlMs: number
  readonly botUsername?: string
  readonly deepLink?: string
}

export interface TelegramCompanionOptions {
  /** Daemon-only Telegram Bot API token. Never persisted to state.json or exposed to child processes. */
  readonly botToken?: string
  /** Optional explicit source label when botToken is supplied (defaults to 'option'). */
  readonly tokenSource?: Exclude<TelegramTokenSource, 'none' | 'store'>
  /** Whether to read/write <telegramDir>/credentials.json (0600) when no explicit token is active. Defaults to true. */
  readonly useCredentialStore?: boolean
  readonly apiBaseUrl?: string
  readonly ingressMode?: TelegramIngressMode
  readonly webhookSecret?: string
  readonly stateRoot?: string
  readonly telegramDir?: string
  /** Minimum delay between sends to the same chat (default 1100ms). */
  readonly minChatIntervalMs?: number
  /** Pairing challenge TTL in milliseconds (default 5 minutes). */
  readonly pairingTtlMs?: number
  /** Maximum failed pairing attempts per rate-limit window (default 5). */
  readonly maxFailedPairingAttempts?: number
  /** Failed pairing rate-limit window in milliseconds (default 15 minutes). */
  readonly pairingRateLimitWindowMs?: number
  readonly fetchImpl?: typeof globalThis.fetch
  readonly now?: () => number
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

const DEFERRED_CONTROL_COMMANDS = new Set([
  '/approve',
  '/deny',
  '/reject',
  '/cancel',
  '/stop',
  '/run',
  '/exec',
  '/shell',
  '/allow',
])

const CATEGORY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  'run.completed': 'Run Completed',
  'run.failed': 'Run Failed',
  'permission.required': 'Permission Required',
  'task.completed': 'Task Completed',
  'task.failed': 'Task Failed',
  'milestone': 'Milestone',
  'schedule.report': 'Scheduled Report',
  'daemon.degraded': 'Daemon Degraded',
  'daemon.recovered': 'Daemon Recovered',
  'owner.message': 'TermAgent Update',
})

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex')
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function maskChatId(chatId: number): string {
  const s = String(chatId)
  if (s.length <= 4) return '****'
  return `${'*'.repeat(s.length - 4)}${s.slice(-4)}`
}

function isAmbiguousTelegramError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? '')
  const code = (error as { code?: string } | null)?.code ?? ''
  return /abort|timeout|timed out|ETIMEDOUT|ECONNRESET|EPIPE|socket hang up|network/i.test(`${code} ${msg}`)
}

async function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('Aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function atomicWriteJson(filePath: string, payload: unknown): Promise<void> {
  const dir = path.dirname(filePath)
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`
  await fs.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await fs.chmod(tmp, 0o600).catch(() => undefined)
  await fs.rename(tmp, filePath)
}

/**
 * Strip the bot token and any other secrets from Telegram API error messages before logging or persisting.
 */
export function redactTelegramError(raw: unknown, botToken?: string): string {
  let msg = raw instanceof Error ? raw.message : String(raw ?? '')
  if (botToken && botToken.length > 0) {
    msg = msg.split(botToken).join('[REDACTED_BOT_TOKEN]')
  }
  return redactNotificationText(msg, 240)
}

/**
 * Format an outbox notification record into a compact, HTML-escaped Telegram message
 * strictly respecting Telegram's 4096-character message limit (no token-by-token streaming).
 */
export function formatTelegramNotification(record: NotificationOutboxRecord): string {
  const label = CATEGORY_LABELS[record.category] ?? record.category
  const safeTitle = escapeHtml(redactNotificationText(record.title, 140))
  const safeSummary = escapeHtml(redactNotificationText(record.summary, 2800))

  const lines: string[] = [
    `<b>[${escapeHtml(label)}]</b> ${safeTitle}`,
    '',
    safeSummary,
  ]

  const metaParts: string[] = []
  if (record.projectId) metaParts.push(`project: ${escapeHtml(record.projectId)}`)
  if (record.sessionId) metaParts.push(`session: ${escapeHtml(record.sessionId)}`)
  if (record.taskId) metaParts.push(`task: ${escapeHtml(record.taskId)}`)
  if (record.coalescedCount > 0) metaParts.push(`+${record.coalescedCount} coalesced`)
  if (metaParts.length > 0) {
    lines.push('', `<code>${metaParts.join(' | ')}</code>`)
  }

  if (record.deepLink) {
    const safeLink = escapeHtml(redactNotificationText(record.deepLink, 300))
    lines.push(`Open: <code>${safeLink}</code>`)
  }

  const combined = lines.join('\n')
  if (combined.length <= TELEGRAM_SAFE_TEXT_LIMIT) return combined
  return `${combined.slice(0, TELEGRAM_SAFE_TEXT_LIMIT - 1)}…`
}

/**
 * Single authoritative TypeScript Telegram owner companion adapter owned by the runtime daemon.
 * Implements `NotificationDeliveryAdapter` for `NotificationOutbox.dispatchPending()`.
 */
export class TelegramCompanion implements NotificationDeliveryAdapter {
  readonly channel = 'telegram'
  readonly dir: string
  readonly statePath: string
  readonly credentialsPath: string
  readonly ingressMode: TelegramIngressMode
  private readonly lockPath: string
  private readonly explicitBotToken?: string
  private readonly explicitTokenSource?: Exclude<TelegramTokenSource, 'none' | 'store'>
  private readonly useCredentialStore: boolean
  private readonly apiBaseUrl: string
  private readonly webhookSecret?: string
  private readonly minChatIntervalMs: number
  private readonly pairingTtlMs: number
  private readonly maxFailedPairingAttempts: number
  private readonly pairingRateLimitWindowMs: number
  private readonly fetchImpl: typeof globalThis.fetch
  private readonly nowFn: () => number
  private readonly sleepFn: (ms: number, signal?: AbortSignal) => Promise<void>
  private lastSendAtMs = 0

  constructor(options: TelegramCompanionOptions = {}) {
    const paths = createRuntimePaths({ stateRoot: options.stateRoot })
    this.dir = options.telegramDir ?? paths.telegramDir
    this.statePath = path.join(this.dir, 'state.json')
    this.credentialsPath = path.join(this.dir, 'credentials.json')
    this.lockPath = path.join(this.dir, '.telegram.lock')
    this.explicitBotToken = options.botToken?.trim() || undefined
    this.explicitTokenSource = this.explicitBotToken ? (options.tokenSource ?? 'option') : undefined
    this.useCredentialStore = options.useCredentialStore ?? true
    this.apiBaseUrl = (options.apiBaseUrl?.trim() || 'https://api.telegram.org').replace(/\/+$/, '')
    this.ingressMode = options.ingressMode ?? 'polling'
    this.webhookSecret = options.webhookSecret?.trim() || undefined
    this.minChatIntervalMs = Math.max(0, options.minChatIntervalMs ?? 1_100)
    this.pairingTtlMs = Math.max(10_000, options.pairingTtlMs ?? 5 * 60_000)
    this.maxFailedPairingAttempts = Math.max(1, options.maxFailedPairingAttempts ?? 5)
    this.pairingRateLimitWindowMs = Math.max(10_000, options.pairingRateLimitWindowMs ?? 15 * 60_000)
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.nowFn = options.now ?? (() => Date.now())
    this.sleepFn = options.sleep ?? defaultSleep
  }

  private async readStoredToken(): Promise<string | undefined> {
    if (!this.useCredentialStore) return undefined
    try {
      const raw = await fs.readFile(this.credentialsPath, 'utf8')
      const parsed = JSON.parse(raw) as { schema?: string; botToken?: unknown }
      if (parsed.schema === TELEGRAM_CREDENTIALS_SCHEMA && typeof parsed.botToken === 'string') {
        const trimmed = parsed.botToken.trim()
        return trimmed || undefined
      }
      return undefined
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return undefined
      return undefined
    }
  }

  private async resolveTokenInfo(): Promise<{ token?: string; source: TelegramTokenSource }> {
    if (this.explicitBotToken) {
      return { token: this.explicitBotToken, source: this.explicitTokenSource ?? 'option' }
    }
    const stored = await this.readStoredToken()
    if (stored) return { token: stored, source: 'store' }
    return { token: undefined, source: 'none' }
  }

  private async updateState(fn: (state: TelegramCompanionState, nowMs: number) => TelegramCompanionState): Promise<TelegramCompanionState> {
    const nowMs = this.nowFn()
    return this.withLock('telegram:update-state', async () => {
      const state = await this.readStateUnlocked(nowMs)
      const next = fn(state, nowMs)
      await this.writeStateUnlocked(next)
      return next
    })
  }

  private defaultState(nowMs: number): TelegramCompanionState {
    return {
      schema: TELEGRAM_STATE_SCHEMA,
      updatedAt: nowMs,
      ingressMode: this.ingressMode,
      failedAttempts: [],
      lastUpdateId: 0,
      processedUpdateIds: [],
    }
  }

  private async withLock<T>(operation: string, fn: () => Promise<T>): Promise<T> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 })
    const lease = await acquireProcessLock(this.lockPath, { operation })
    try {
      return await fn()
    } finally {
      await releaseProcessLock(lease)
    }
  }

  private async readStateUnlocked(nowMs: number): Promise<TelegramCompanionState> {
    try {
      const raw = await fs.readFile(this.statePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<TelegramCompanionState>
      if (parsed.schema === TELEGRAM_STATE_SCHEMA) {
        return {
          schema: TELEGRAM_STATE_SCHEMA,
          updatedAt: parsed.updatedAt ?? nowMs,
          ingressMode: this.ingressMode,
          owner: parsed.owner,
          pendingChallenge: parsed.pendingChallenge,
          failedAttempts: Array.isArray(parsed.failedAttempts) ? parsed.failedAttempts : [],
          lastUpdateId: typeof parsed.lastUpdateId === 'number' ? parsed.lastUpdateId : 0,
          processedUpdateIds: Array.isArray(parsed.processedUpdateIds) ? parsed.processedUpdateIds : [],
          bot: parsed.bot,
          webhookActive: parsed.webhookActive,
          webhookUrl: parsed.webhookUrl,
          lastPollAt: parsed.lastPollAt,
          lastError: parsed.lastError,
        }
      }
      return this.defaultState(nowMs)
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT') return this.defaultState(nowMs)
      throw error
    }
  }

  private async writeStateUnlocked(state: TelegramCompanionState): Promise<void> {
    await atomicWriteJson(this.statePath, state)
  }

  async isOwnerPaired(): Promise<boolean> {
    const state = await this.readStateUnlocked(this.nowFn())
    return Boolean(state.owner && Number.isSafeInteger(state.owner.chatId))
  }

  async getStatus(nowMs = this.nowFn()): Promise<TelegramCompanionStatus> {
    const [state, tokenInfo] = await Promise.all([
      this.readStateUnlocked(nowMs),
      this.resolveTokenInfo(),
    ])
    const hasPendingChallenge = Boolean(
      state.pendingChallenge &&
      !state.pendingChallenge.consumedAt &&
      state.pendingChallenge.expiresAt > nowMs,
    )
    return {
      ingressMode: this.ingressMode,
      tokenConfigured: Boolean(tokenInfo.token),
      tokenSource: tokenInfo.source,
      paired: Boolean(state.owner),
      ...(state.owner
        ? {
            owner: {
              chatIdMasked: maskChatId(state.owner.chatId),
              username: state.owner.username,
              firstName: state.owner.firstName,
              pairedAt: state.owner.pairedAt,
              pairedVia: state.owner.pairedVia,
            },
          }
        : {}),
      ...(state.bot ? { bot: state.bot } : {}),
      ...(state.webhookActive !== undefined ? { webhookActive: state.webhookActive } : {}),
      ...(state.webhookUrl ? { webhookUrl: state.webhookUrl } : {}),
      hasPendingChallenge,
      ...(hasPendingChallenge && state.pendingChallenge ? { pairingExpiresAt: state.pendingChallenge.expiresAt } : {}),
      lastUpdateId: state.lastUpdateId,
      ...(state.lastPollAt !== undefined ? { lastPollAt: state.lastPollAt } : {}),
      ...(state.lastError ? { lastError: state.lastError } : {}),
    }
  }

  /**
   * Generate a one-time, expiring pairing challenge.
   * Only the SHA-256 hash of the pairing code is persisted on disk.
   */
  async createPairingChallenge(nowMs = this.nowFn()): Promise<TelegramPairingChallenge> {
    const code = crypto.randomBytes(16).toString('base64url')
    const expiresAt = nowMs + this.pairingTtlMs
    let botUsername: string | undefined
    await this.withLock('telegram:create-challenge', async () => {
      const state = await this.readStateUnlocked(nowMs)
      botUsername = state.bot?.username
      const next: TelegramCompanionState = {
        ...state,
        updatedAt: nowMs,
        pendingChallenge: {
          codeHash: sha256Hex(code),
          createdAt: nowMs,
          expiresAt,
        },
      }
      await this.writeStateUnlocked(next)
    })
    const deepLink = botUsername
      ? `https://t.me/${encodeURIComponent(botUsername)}?start=${encodeURIComponent(code)}`
      : undefined
    return {
      code,
      expiresAt,
      ttlMs: this.pairingTtlMs,
      ...(botUsername ? { botUsername } : {}),
      ...(deepLink ? { deepLink } : {}),
    }
  }

  /**
   * Revoke the currently paired owner and clear any pending pairing challenge.
   */
  async revokeOwner(nowMs = this.nowFn()): Promise<void> {
    await this.withLock('telegram:revoke-owner', async () => {
      const state = await this.readStateUnlocked(nowMs)
      const next: TelegramCompanionState = {
        ...state,
        updatedAt: nowMs,
        owner: undefined,
        pendingChallenge: undefined,
      }
      await this.writeStateUnlocked(next)
    })
  }

  /**
   * Process a single inbound Telegram update (from either long polling or webhook).
   * Enforces update_id dedupe/cursor persistence, private-chat-only scope, pairing rate limits,
   * one-time code expiry/consumption, and explicit deferral of control/approval commands.
   */
  async handleInboundUpdate(update: TelegramUpdate, nowMs = this.nowFn()): Promise<TelegramInboundResult> {
    return this.withLock('telegram:inbound-update', async () => {
      const state = await this.readStateUnlocked(nowMs)
      const updateId = update.update_id

      // 1. Dedupe & cursor check
      if (
        !Number.isSafeInteger(updateId) ||
        updateId <= state.lastUpdateId ||
        state.processedUpdateIds.includes(updateId)
      ) {
        return { updateId, handled: false, action: 'duplicate_ignored' }
      }

      const nextProcessed = [...state.processedUpdateIds, updateId].slice(-MAX_PROCESSED_UPDATES)
      const nextLastUpdateId = Math.max(state.lastUpdateId, updateId)
      const baseNext: TelegramCompanionState = {
        ...state,
        updatedAt: nowMs,
        lastUpdateId: nextLastUpdateId,
        processedUpdateIds: nextProcessed,
      }

      const msg = update.message
      if (!msg || !msg.chat) {
        await this.writeStateUnlocked(baseNext)
        return { updateId, handled: false, action: 'ignored' }
      }

      // 2. Enforce private chat scope only (no groups, supergroups, or channels)
      if (msg.chat.type !== 'private') {
        await this.writeStateUnlocked(baseNext)
        return {
          updateId,
          handled: false,
          action: 'non_private_rejected',
          replyText: 'TermAgent Telegram companion only supports a single private chat with the owner.',
        }
      }

      // 3. Reject messages from bots
      if (msg.from?.is_bot) {
        await this.writeStateUnlocked(baseNext)
        return { updateId, handled: false, action: 'bot_sender_rejected' }
      }

      const text = (msg.text ?? '').trim()
      const [rawCmd, ...restArgs] = text.split(/\s+/)
      const cmd = (rawCmd ?? '').toLowerCase().split('@')[0]

      // 4. Deferred control/approval commands (must stay deferred until PermissionGate multi-client parity)
      if (DEFERRED_CONTROL_COMMANDS.has(cmd)) {
        await this.writeStateUnlocked(baseNext)
        return {
          updateId,
          handled: true,
          action: 'deferred_control_command',
          replyText: 'Telegram approval and control commands are deferred until canonical multi-client PermissionGate routing is enabled. Use your TermAgent terminal or Web View.',
        }
      }

      // 5. Handle owner pairing via `/start <code>` or `/pair <code>`
      if (cmd === '/start' || cmd === '/pair') {
        const candidateCode = restArgs.join(' ').trim()

        if (state.owner && state.owner.chatId === msg.chat.id) {
          await this.writeStateUnlocked(baseNext)
          return {
            updateId,
            handled: true,
            action: 'already_paired',
            owner: state.owner,
            replyText: 'This private chat is already paired with TermAgent.',
          }
        }

        if (state.owner && state.owner.chatId !== msg.chat.id) {
          await this.writeStateUnlocked(baseNext)
          return {
            updateId,
            handled: false,
            action: 'already_paired',
            replyText: 'TermAgent is already paired with another owner chat. Revoke the existing pairing on the host first.',
          }
        }

        // Sliding-window rate limit for failed pairing attempts
        const recentFailures = state.failedAttempts.filter(ts => (nowMs - ts) <= this.pairingRateLimitWindowMs)
        if (recentFailures.length >= this.maxFailedPairingAttempts) {
          await this.writeStateUnlocked({ ...baseNext, failedAttempts: recentFailures })
          return {
            updateId,
            handled: false,
            action: 'rate_limited',
            replyText: 'Too many failed pairing attempts. Please wait and generate a new pairing code on the host.',
          }
        }

        const challenge = state.pendingChallenge
        if (!challenge || challenge.consumedAt || !candidateCode) {
          await this.writeStateUnlocked({ ...baseNext, failedAttempts: [...recentFailures, nowMs] })
          return {
            updateId,
            handled: false,
            action: 'invalid_code',
            replyText: 'Invalid or missing pairing code. Generate a pairing code on your TermAgent host and send /start <code>.',
          }
        }

        if (nowMs > challenge.expiresAt) {
          await this.writeStateUnlocked({
            ...baseNext,
            pendingChallenge: undefined,
            failedAttempts: [...recentFailures, nowMs],
          })
          return {
            updateId,
            handled: false,
            action: 'expired_code',
            replyText: 'Pairing code expired. Generate a fresh code on your TermAgent host.',
          }
        }

        const candidateHash = sha256Hex(candidateCode)
        if (!timingSafeHexEqual(candidateHash, challenge.codeHash)) {
          await this.writeStateUnlocked({ ...baseNext, failedAttempts: [...recentFailures, nowMs] })
          return {
            updateId,
            handled: false,
            action: 'invalid_code',
            replyText: 'Invalid pairing code.',
          }
        }

        // One-time atomic consumption & owner binding
        const owner: TelegramOwnerPairing = {
          chatId: msg.chat.id,
          userId: msg.from?.id,
          username: msg.from?.username ?? msg.chat.username,
          firstName: msg.from?.first_name ?? msg.chat.first_name,
          pairedAt: nowMs,
          pairedVia: cmd === '/pair' ? 'pair' : 'start',
        }
        await this.writeStateUnlocked({
          ...baseNext,
          owner,
          pendingChallenge: { ...challenge, consumedAt: nowMs },
          failedAttempts: [],
        })
        return {
          updateId,
          handled: true,
          action: 'paired',
          owner,
          replyText: 'Paired with TermAgent. Opted-in notifications will now be delivered to this private chat.',
        }
      }

      await this.writeStateUnlocked(baseNext)
      return { updateId, handled: false, action: 'ignored' }
    })
  }

  /**
   * Handle an inbound webhook HTTP body (only permitted when `ingressMode === 'webhook'`).
   */
  async handleWebhookRequest(
    update: TelegramUpdate,
    secretTokenHeader?: string,
    nowMs = this.nowFn(),
  ): Promise<TelegramInboundResult> {
    if (this.ingressMode !== 'webhook') {
      throw new Error(`Telegram webhook ingress is disabled (configured ingressMode: "${this.ingressMode}")`)
    }
    if (this.webhookSecret) {
      const provided = secretTokenHeader ?? ''
      if (!timingSafeHexEqual(sha256Hex(provided), sha256Hex(this.webhookSecret))) {
        throw new Error('Invalid Telegram webhook secret token')
      }
    }
    return this.handleInboundUpdate(update, nowMs)
  }

  private async sendTextMessage(
    token: string,
    chatId: number,
    text: string,
    options: { parseMode?: 'HTML'; signal?: AbortSignal } = {},
  ): Promise<{ ok: boolean; externalId?: string; error?: string; status?: number; retryAfterMs?: number; ambiguous?: boolean }> {
    const url = `${this.apiBaseUrl}/bot${token}/sendMessage`
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          ...(options.parseMode ? { parse_mode: options.parseMode } : {}),
          disable_web_page_preview: true,
        }),
        signal: options.signal,
      })
    } catch (error) {
      return {
        ok: false,
        ambiguous: isAmbiguousTelegramError(error),
        error: redactTelegramError(error, token),
      }
    }

    const payload = await response.json().catch(() => ({})) as {
      ok?: boolean
      description?: string
      error_code?: number
      parameters?: { retry_after?: number }
      result?: { message_id?: number }
    }

    if (response.status === 429 || payload.error_code === 429) {
      const retryAfterSec = typeof payload.parameters?.retry_after === 'number' && payload.parameters.retry_after > 0
        ? payload.parameters.retry_after
        : 5
      return {
        ok: false,
        status: 429,
        retryAfterMs: retryAfterSec * 1000,
        error: `Telegram rate limited (429): retry after ${retryAfterSec}s`,
      }
    }

    if (!response.ok || !payload.ok) {
      return {
        ok: false,
        status: response.status,
        error: `Telegram API error (${response.status}): ${redactTelegramError(payload.description ?? 'unknown error', token)}`,
      }
    }

    return {
      ok: true,
      externalId: payload.result?.message_id !== undefined ? `tg:${payload.result.message_id}` : undefined,
    }
  }

  private async getMeWithToken(token: string, signal?: AbortSignal): Promise<TelegramBotIdentity> {
    const url = `${this.apiBaseUrl}/bot${token}/getMe`
    let response: Response
    try {
      response = await this.fetchImpl(url, { method: 'GET', signal })
    } catch (error) {
      throw new Error(`Telegram getMe failed: ${redactTelegramError(error, token)}`)
    }
    const payload = await response.json().catch(() => ({})) as {
      ok?: boolean
      description?: string
      result?: { id: number; username?: string; first_name?: string }
    }
    if (!response.ok || !payload.ok || !payload.result) {
      throw new Error(
        `Telegram getMe error (${response.status}): ${redactTelegramError(payload.description ?? 'unknown error', token)}`,
      )
    }
    return {
      id: payload.result.id,
      username: payload.result.username,
      firstName: payload.result.first_name,
      verifiedAt: this.nowFn(),
    }
  }

  private async getWebhookInfoWithToken(token: string, signal?: AbortSignal): Promise<TelegramWebhookInfo> {
    const url = `${this.apiBaseUrl}/bot${token}/getWebhookInfo`
    let response: Response
    try {
      response = await this.fetchImpl(url, { method: 'GET', signal })
    } catch (error) {
      throw new Error(`Telegram getWebhookInfo failed: ${redactTelegramError(error, token)}`)
    }
    const payload = await response.json().catch(() => ({})) as {
      ok?: boolean
      description?: string
      result?: { url?: string; pending_update_count?: number; last_error_message?: string }
    }
    if (!response.ok || !payload.ok || !payload.result) {
      throw new Error(
        `Telegram getWebhookInfo error (${response.status}): ${redactTelegramError(payload.description ?? 'unknown error', token)}`,
      )
    }
    const rawUrl = typeof payload.result.url === 'string' && payload.result.url.trim()
      ? redactTelegramError(payload.result.url.trim(), token)
      : undefined
    return {
      active: Boolean(rawUrl),
      ...(rawUrl ? { url: rawUrl } : {}),
      ...(typeof payload.result.pending_update_count === 'number' ? { pendingUpdateCount: payload.result.pending_update_count } : {}),
      ...(payload.result.last_error_message ? { lastErrorMessage: redactTelegramError(payload.result.last_error_message, token) } : {}),
    }
  }

  /**
   * Remove an active Telegram webhook (for switching cleanly back to polling mode).
   */
  async deleteWebhook(options: { dropPendingUpdates?: boolean; signal?: AbortSignal } = {}): Promise<{ ok: boolean; status: TelegramCompanionStatus }> {
    const { token } = await this.resolveTokenInfo()
    if (!token) throw new Error('Telegram bot token is not configured')
    const url = `${this.apiBaseUrl}/bot${token}/deleteWebhook`
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ drop_pending_updates: Boolean(options.dropPendingUpdates) }),
        signal: options.signal,
      })
    } catch (error) {
      throw new Error(`Telegram deleteWebhook failed: ${redactTelegramError(error, token)}`)
    }
    const payload = await response.json().catch(() => ({})) as { ok?: boolean; description?: string }
    if (!response.ok || !payload.ok) {
      throw new Error(
        `Telegram deleteWebhook error (${response.status}): ${redactTelegramError(payload.description ?? 'unknown error', token)}`,
      )
    }
    await this.updateState((state, nowMs) => ({
      ...state,
      updatedAt: nowMs,
      webhookActive: false,
      webhookUrl: undefined,
      lastError: undefined,
    }))
    return { ok: true, status: await this.getStatus() }
  }

  /**
   * Verify bot identity and webhook status without exposing the bot token.
   */
  async verifyBot(signal?: AbortSignal): Promise<{ ok: true; bot: TelegramBotIdentity; webhookActive: boolean; webhookUrl?: string; webhookWarning?: string; status: TelegramCompanionStatus }> {
    const { token } = await this.resolveTokenInfo()
    if (!token) throw new Error('Telegram bot token is not configured')
    let bot: TelegramBotIdentity
    try {
      bot = await this.getMeWithToken(token, signal)
    } catch (error) {
      const safe = redactTelegramError(error, token)
      await this.updateState((state, nowMs) => ({ ...state, updatedAt: nowMs, lastError: safe }))
      throw error
    }
    let webhookInfo: TelegramWebhookInfo = { active: false }
    try {
      webhookInfo = await this.getWebhookInfoWithToken(token, signal)
    } catch {
      // Non-fatal: getMe already proved the bot token is valid.
    }
    await this.updateState((state, nowMs) => ({
      ...state,
      updatedAt: nowMs,
      bot,
      webhookActive: webhookInfo.active,
      webhookUrl: webhookInfo.url,
      lastError: undefined,
    }))
    const webhookWarning = webhookInfo.active && this.ingressMode === 'polling'
      ? `Bot currently has an active webhook (${webhookInfo.url}); polling will return HTTP 409 until it is cleared.`
      : undefined
    return {
      ok: true,
      bot,
      webhookActive: webhookInfo.active,
      ...(webhookInfo.url ? { webhookUrl: webhookInfo.url } : {}),
      ...(webhookWarning ? { webhookWarning } : {}),
      status: await this.getStatus(),
    }
  }

  /**
   * Validate a bot token live via Telegram `getMe`, persist it strictly in `<telegramDir>/credentials.json` (0600),
   * and cache only the non-secret bot identity in `state.json`.
   */
  async configureBotToken(
    rawToken: string,
    options: { verify?: boolean; clearWebhook?: boolean; signal?: AbortSignal } = {},
  ): Promise<{ ok: true; bot?: TelegramBotIdentity; webhookActive: boolean; webhookUrl?: string; webhookWarning?: string; envOverrideWarning?: string; status: TelegramCompanionStatus }> {
    if (!this.useCredentialStore) {
      throw new Error('Telegram credential store is disabled for this companion instance')
    }
    const token = String(rawToken ?? '').trim()
    if (!token) throw new Error('Telegram bot token is required')
    if (!TELEGRAM_BOT_TOKEN_RE.test(token)) {
      throw new Error('Invalid Telegram bot token format. Copy the full token from @BotFather (e.g. 123456789:AAH...).')
    }

    let bot: TelegramBotIdentity | undefined
    let webhookInfo: TelegramWebhookInfo = { active: false }
    if (options.verify !== false) {
      bot = await this.getMeWithToken(token, options.signal)
      try {
        webhookInfo = await this.getWebhookInfoWithToken(token, options.signal)
      } catch {
        // Non-fatal
      }
      if (webhookInfo.active && options.clearWebhook) {
        const delRes = await this.fetchImpl(`${this.apiBaseUrl}/bot${token}/deleteWebhook`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ drop_pending_updates: false }),
          signal: options.signal,
        }).catch(() => undefined)
        const delPayload = delRes ? await delRes.json().catch(() => ({})) as { ok?: boolean } : {}
        if (delRes?.ok && delPayload.ok) {
          webhookInfo = { active: false }
        }
      }
    }

    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 })
    await atomicWriteJson(this.credentialsPath, {
      schema: TELEGRAM_CREDENTIALS_SCHEMA,
      updatedAt: this.nowFn(),
      botToken: token,
    })

    await this.updateState((state, nowMs) => {
      const botChanged = Boolean(bot && state.bot?.id !== undefined && state.bot.id !== bot.id)
      return {
        ...state,
        updatedAt: nowMs,
        ...(botChanged ? { owner: undefined, pendingChallenge: undefined, lastUpdateId: 0, processedUpdateIds: [] } : {}),
        ...(bot ? { bot } : {}),
        webhookActive: webhookInfo.active,
        webhookUrl: webhookInfo.url,
        lastError: undefined,
      }
    })

    const webhookWarning = webhookInfo.active && this.ingressMode === 'polling'
      ? `Bot currently has an active webhook (${webhookInfo.url}); clear it before polling updates.`
      : undefined
    const envOverrideWarning = this.explicitBotToken
      ? 'Token saved, but an environment or explicit bot token currently takes precedence until removed/restarted.'
      : undefined

    return {
      ok: true,
      ...(bot ? { bot } : {}),
      webhookActive: webhookInfo.active,
      ...(webhookInfo.url ? { webhookUrl: webhookInfo.url } : {}),
      ...(webhookWarning ? { webhookWarning } : {}),
      ...(envOverrideWarning ? { envOverrideWarning } : {}),
      status: await this.getStatus(),
    }
  }

  /**
   * Remove the stored bot token from `<telegramDir>/credentials.json`.
   */
  async clearBotToken(): Promise<{ removed: boolean; envTokenActive: boolean; status: TelegramCompanionStatus }> {
    let removed = false
    try {
      await fs.unlink(this.credentialsPath)
      removed = true
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') throw error
    }
    const envTokenActive = Boolean(this.explicitBotToken)
    if (!envTokenActive) {
      await this.updateState((state, nowMs) => ({
        ...state,
        updatedAt: nowMs,
        bot: undefined,
        webhookActive: undefined,
        webhookUrl: undefined,
        lastError: undefined,
      }))
    }
    return {
      removed,
      envTokenActive,
      status: await this.getStatus(),
    }
  }

  /**
   * Poll Telegram `getUpdates` once (only permitted when `ingressMode === 'polling'`),
   * process each inbound update durably, and deliver any private-chat replies back to Telegram.
   */
  async pollUpdates(options: { timeoutSeconds?: number; limit?: number; signal?: AbortSignal } = {}): Promise<TelegramInboundResult[]> {
    if (this.ingressMode !== 'polling') {
      throw new Error(`Telegram polling ingress is disabled (configured ingressMode: "${this.ingressMode}")`)
    }
    const { token } = await this.resolveTokenInfo()
    if (!token) {
      throw new Error('Telegram bot token is not configured')
    }

    const state = await this.readStateUnlocked(this.nowFn())
    const offset = state.lastUpdateId > 0 ? state.lastUpdateId + 1 : 0
    const timeout = Math.max(0, Math.min(50, Math.floor(options.timeoutSeconds ?? 0)))
    const limit = Math.max(1, Math.min(100, Math.floor(options.limit ?? 20)))

    const url = `${this.apiBaseUrl}/bot${token}/getUpdates`
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(offset > 0 ? { offset } : {}),
          timeout,
          limit,
          allowed_updates: ['message'],
        }),
        signal: options.signal,
      })
    } catch (error) {
      const safeErr = `Telegram getUpdates failed: ${redactTelegramError(error, token)}`
      await this.updateState((cur, nowMs) => ({ ...cur, updatedAt: nowMs, lastError: safeErr })).catch(() => undefined)
      throw new Error(safeErr)
    }

    const payload = await response.json().catch(() => ({})) as {
      ok?: boolean
      description?: string
      result?: TelegramUpdate[]
    }
    if (!response.ok || !payload.ok || !Array.isArray(payload.result)) {
      const safeDesc = redactTelegramError(payload.description ?? 'unknown error', token)
      const msg = response.status === 409
        ? `Telegram getUpdates conflict (409): another poller or active webhook is using this bot. Clear the webhook or stop the other poller. (${safeDesc})`
        : `Telegram getUpdates error (${response.status}): ${safeDesc}`
      await this.updateState((cur, nowMs) => ({ ...cur, updatedAt: nowMs, lastError: msg })).catch(() => undefined)
      throw new Error(msg)
    }

    await this.updateState((cur, nowMs) => ({
      ...cur,
      updatedAt: nowMs,
      lastPollAt: nowMs,
      lastError: undefined,
    }))

    const results: TelegramInboundResult[] = []
    for (const update of payload.result) {
      const result = await this.handleInboundUpdate(update)
      const msg = update.message
      if (result.replyText && msg?.chat?.type === 'private' && !msg.from?.is_bot && Number.isSafeInteger(msg.chat.id)) {
        const sent = await this.sendTextMessage(token, msg.chat.id, result.replyText, { signal: options.signal })
        results.push({
          ...result,
          replySent: sent.ok,
          ...(sent.error ? { replyError: sent.error } : {}),
        })
      } else {
        results.push(result)
      }
    }
    return results
  }

  /**
   * Verify bot identity via Telegram `getMe` without exposing the bot token.
   */
  async getMe(signal?: AbortSignal): Promise<TelegramBotIdentity> {
    const { token } = await this.resolveTokenInfo()
    if (!token) {
      throw new Error('Telegram bot token is not configured')
    }
    return this.getMeWithToken(token, signal)
  }

  /**
   * Deliver a single notification record to the paired private owner chat.
   * Respects per-chat pacing, HTML formatting, 4096-char limit, 429 retry_after,
   * and ambiguous-delivery classification (`unknown`).
   */
  async deliver(record: NotificationOutboxRecord, signal?: AbortSignal): Promise<NotificationDeliveryResult> {
    const { token } = await this.resolveTokenInfo()
    if (!token) {
      return { outcome: 'failed', error: 'Telegram bot token is not configured' }
    }

    const state = await this.readStateUnlocked(this.nowFn())
    if (!state.owner) {
      return { outcome: 'failed', error: 'No Telegram owner chat is paired' }
    }

    // Per-chat pacing
    const nowMs = this.nowFn()
    const elapsed = nowMs - this.lastSendAtMs
    if (this.lastSendAtMs > 0 && elapsed < this.minChatIntervalMs) {
      try {
        await this.sleepFn(this.minChatIntervalMs - elapsed, signal)
      } catch (error) {
        return { outcome: 'failed', error: redactTelegramError(error, token) }
      }
    }

    const text = formatTelegramNotification(record)
    this.lastSendAtMs = this.nowFn()
    const sent = await this.sendTextMessage(token, state.owner.chatId, text, {
      parseMode: 'HTML',
      signal,
    })

    if (sent.status === 429 && sent.retryAfterMs) {
      return {
        outcome: 'failed',
        retryAfterMs: sent.retryAfterMs,
        error: sent.error,
      }
    }

    if (!sent.ok) {
      return {
        outcome: sent.ambiguous ? 'unknown' : 'failed',
        error: sent.error ?? 'Telegram API send failed',
      }
    }

    return {
      outcome: 'delivered',
      externalId: sent.externalId,
    }
  }
}
