import { clip, paint, widthOf } from '../../design-system/ansi.js'
import type { ColorCapability, Theme } from '../../design-system/types.js'
import type { NotificationCategory, NotificationImportance, NotificationPreferences } from '../../notifications/types.js'
import type { TelegramBotIdentity, TelegramCompanionStatus, TelegramPairingChallenge } from '../../notifications/telegram.js'
import type { DispatchBatchSummary } from '../../notifications/outbox.js'
import type { TelegramTestMessageResult } from '../../notifications/worker.js'

export type TelegramManagerStatus = TelegramCompanionStatus & { pollingActive?: boolean }
export type TelegramManagerScreen = 'overview' | 'token' | 'pairing' | 'prefs' | 'confirm-revoke' | 'confirm-clear-token'

export interface TelegramManagerCallbacks {
  refresh(): Promise<{ status: TelegramManagerStatus; preferences?: NotificationPreferences; pendingCount?: number }>
  configureToken(botToken: string, options?: { clearWebhook?: boolean }): Promise<{ ok: true; bot?: TelegramBotIdentity; webhookActive: boolean; webhookUrl?: string; webhookWarning?: string; envOverrideWarning?: string; status: TelegramManagerStatus }>
  clearToken(): Promise<{ removed: boolean; envTokenActive: boolean; status: TelegramManagerStatus }>
  verify(): Promise<{ ok: true; bot: TelegramBotIdentity; webhookActive: boolean; webhookUrl?: string; webhookWarning?: string; status: TelegramManagerStatus }>
  clearWebhook(): Promise<{ ok: boolean; status: TelegramManagerStatus }>
  createPairing(): Promise<TelegramPairingChallenge & { pollingActive?: boolean }>
  poll(): Promise<{ processed: number; paired?: boolean; status?: TelegramManagerStatus }>
  dispatch(): Promise<DispatchBatchSummary>
  sendTest(): Promise<TelegramTestMessageResult>
  revoke(): Promise<{ revoked: boolean; status: TelegramManagerStatus }>
  updatePreferences?(patch: Partial<NotificationPreferences>): Promise<{ preferences: NotificationPreferences }>
}

export interface TelegramManagerContent {
  title: string
  subtitle: string
  lines: string[]
  footer: string
  tone: 'info' | 'success' | 'warning' | 'error'
}

type OverviewAction = {
  id: string
  label: string
  detail: string
  danger?: boolean
}

const IMPORTANCE_ORDER: NotificationImportance[] = ['low', 'normal', 'high', 'urgent']
const CATEGORY_ITEMS: ReadonlyArray<{ key: NotificationCategory; label: string; defaultOn: boolean }> = [
  { key: 'owner.message', label: 'Agent messages (notify_owner)', defaultOn: true },
  { key: 'run.failed', label: 'Run failed', defaultOn: true },
  { key: 'run.completed', label: 'Run completed (opt-in)', defaultOn: false },
  { key: 'permission.required', label: 'Permission required', defaultOn: true },
  { key: 'task.completed', label: 'Background task completed', defaultOn: true },
  { key: 'task.failed', label: 'Background task failed', defaultOn: true },
  { key: 'schedule.report', label: 'Scheduled reports', defaultOn: true },
  { key: 'daemon.degraded', label: 'Daemon degraded', defaultOn: true },
  { key: 'daemon.recovered', label: 'Daemon recovered', defaultOn: true },
]

function formatRemaining(expiresAt: number, now = Date.now()): string {
  const sec = Math.max(0, Math.floor((expiresAt - now) / 1000))
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

function maskTokenDisplay(token: string): string {
  if (!token) return ''
  return '•'.repeat(Math.min(44, token.length))
}

export class TelegramManagerController {
  private screen: TelegramManagerScreen = 'overview'
  private status: TelegramManagerStatus
  private preferences?: NotificationPreferences
  private pendingCount = 0
  private selected = 0
  private tokenInput = ''
  private clearWebhookOnSave = true
  private pairing?: TelegramPairingChallenge & { pollingActive?: boolean }
  private notice?: { text: string; tone: 'ok' | 'warn' | 'err' }
  private busy = false
  private pollTimer?: ReturnType<typeof setTimeout>
  private closed = false
  private onChange?: () => void

  constructor(
    private readonly callbacks: TelegramManagerCallbacks,
    initial: { status: TelegramManagerStatus; preferences?: NotificationPreferences; pendingCount?: number },
    private readonly theme: Theme,
    private readonly capability: ColorCapability,
    initialScreen: TelegramManagerScreen = 'overview',
    onChange?: () => void,
  ) {
    this.status = initial.status
    this.preferences = initial.preferences
    this.pendingCount = initial.pendingCount ?? 0
    this.screen = initialScreen
    this.onChange = onChange
    if (this.screen === 'pairing' && this.status.tokenConfigured && !this.status.paired) {
      void this.startPairingFlow()
    }
  }

  getScreen(): TelegramManagerScreen {
    return this.screen
  }

  dispose(): void {
    this.closed = true
    this.tokenInput = ''
    this.stopPollTimer()
  }

  private emit(): void {
    this.onChange?.()
  }

  private stopPollTimer(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
      this.pollTimer = undefined
    }
  }

  private schedulePollTick(delayMs = 2_500): void {
    this.stopPollTimer()
    if (this.closed || this.screen !== 'pairing' || !this.pairing || this.status.paired || this.status.ingressMode !== 'polling') return
    if (Date.now() > this.pairing.expiresAt) return
    this.pollTimer = setTimeout(() => {
      this.pollTimer = undefined
      void this.runPairingPoll(true)
    }, delayMs)
    ;(this.pollTimer as any)?.unref?.()
  }

  private async refreshState(): Promise<void> {
    const snap = await this.callbacks.refresh()
    this.status = snap.status
    if (snap.preferences) this.preferences = snap.preferences
    if (typeof snap.pendingCount === 'number') this.pendingCount = snap.pendingCount
  }

  private async startPairingFlow(): Promise<void> {
    if (!this.status.tokenConfigured) {
      this.notice = { text: 'Configure a bot token first before pairing.', tone: 'warn' }
      this.screen = 'token'
      this.emit()
      return
    }
    this.busy = true
    this.notice = undefined
    this.emit()
    try {
      this.pairing = await this.callbacks.createPairing()
      this.status = { ...this.status, hasPendingChallenge: true, pairingExpiresAt: this.pairing.expiresAt }
      this.screen = 'pairing'
      this.notice = { text: 'Waiting for /start in Telegram (auto-polling every 2.5s)…', tone: 'ok' }
      this.schedulePollTick(1_500)
    } catch (error) {
      this.notice = { text: error instanceof Error ? error.message : String(error), tone: 'err' }
      this.screen = 'overview'
    } finally {
      this.busy = false
      this.emit()
    }
  }

  private async runPairingPoll(auto: boolean): Promise<void> {
    if (this.closed || this.busy) return
    this.busy = true
    if (!auto) this.emit()
    try {
      const res = await this.callbacks.poll()
      if (res.status) this.status = res.status
      else await this.refreshState()
      if (res.paired || this.status.paired) {
        this.stopPollTimer()
        this.pairing = undefined
        this.screen = 'overview'
        this.selected = 0
        this.notice = {
          text: `Paired with ${this.status.owner?.username ? `@${this.status.owner.username}` : 'your private chat'}! Send a test message to confirm.`,
          tone: 'ok',
        }
      } else if (!auto) {
        this.notice = { text: `Polled ${res.processed} update(s). Still waiting for /start.`, tone: 'warn' }
      }
      if (this.screen === 'pairing' && !this.status.paired) {
        this.schedulePollTick(2_500)
      }
    } catch (error) {
      this.notice = { text: error instanceof Error ? error.message : String(error), tone: 'err' }
      if (this.screen === 'pairing') this.schedulePollTick(6_000)
    } finally {
      this.busy = false
      this.emit()
    }
  }

  private overviewActions(): OverviewAction[] {
    const actions: OverviewAction[] = [
      {
        id: 'token',
        label: this.status.tokenConfigured ? 'Update bot token' : 'Set bot token (Step 1)',
        detail: this.status.tokenConfigured ? `source: ${this.status.tokenSource}` : 'paste from @BotFather',
      },
      {
        id: 'pair',
        label: this.status.paired ? 'Re-pair / new pairing code' : 'Create pairing code & listen (Step 3)',
        detail: this.status.tokenConfigured ? 'opens auto-polling code' : 'requires bot token',
      },
      {
        id: 'test',
        label: 'Send test message (Step 4)',
        detail: this.status.paired ? 'verifies outbox → Telegram' : 'requires pairing',
      },
      {
        id: 'verify',
        label: 'Verify bot connection',
        detail: this.status.bot?.username ? `@${this.status.bot.username}` : 'calls Telegram getMe',
      },
    ]
    if (this.status.webhookActive) {
      actions.push({
        id: 'clear-webhook',
        label: 'Clear active webhook',
        detail: 'required for polling mode',
        danger: true,
      })
    }
    if (this.callbacks.updatePreferences) {
      actions.push({
        id: 'prefs',
        label: 'Notification preferences',
        detail: this.preferences ? (this.preferences.enabled ? `enabled · min ${this.preferences.minImportance}` : 'disabled') : 'configure categories',
      })
    }
    actions.push(
      { id: 'poll', label: 'Poll updates now', detail: `mode: ${this.status.ingressMode}` },
      { id: 'dispatch', label: 'Dispatch pending notifications', detail: `${this.pendingCount} pending` },
    )
    if (this.status.paired) {
      actions.push({ id: 'revoke', label: 'Revoke paired owner', detail: this.status.owner?.chatIdMasked || 'unlink chat', danger: true })
    }
    if (this.status.tokenSource === 'store') {
      actions.push({ id: 'clear-token', label: 'Remove stored bot token', detail: 'deletes credentials.json', danger: true })
    }
    return actions
  }

  private prefRowCount(): number {
    // 0: enabled, 1: minImportance, 2..: categories, last 3: quietHours enabled/start/end
    return 2 + CATEGORY_ITEMS.length + 3
  }

  private async runOverviewAction(id: string): Promise<void> {
    if (this.busy) return
    if (id === 'token') {
      this.tokenInput = ''
      this.notice = undefined
      this.screen = 'token'
      return
    }
    if (id === 'pair') {
      await this.startPairingFlow()
      return
    }
    if (id === 'prefs') {
      this.selected = 0
      this.notice = undefined
      this.screen = 'prefs'
      return
    }
    if (id === 'revoke') {
      this.selected = 0
      this.screen = 'confirm-revoke'
      return
    }
    if (id === 'clear-token') {
      this.selected = 0
      this.screen = 'confirm-clear-token'
      return
    }

    this.busy = true
    this.notice = undefined
    this.emit()
    try {
      if (id === 'verify') {
        const res = await this.callbacks.verify()
        this.status = res.status
        this.notice = {
          text: res.webhookWarning
            ? `Verified @${res.bot.username || res.bot.id}, warning: ${res.webhookWarning}`
            : `Verified @${res.bot.username || res.bot.id} (${res.bot.firstName || 'bot'}).`,
          tone: res.webhookWarning ? 'warn' : 'ok',
        }
      } else if (id === 'clear-webhook') {
        const res = await this.callbacks.clearWebhook()
        this.status = res.status
        this.notice = { text: 'Webhook cleared. Polling mode is ready.', tone: 'ok' }
      } else if (id === 'test') {
        const res = await this.callbacks.sendTest()
        this.status = res.status
        if (res.record.status === 'delivered') {
          this.notice = { text: `Test message delivered (${res.record.externalId || 'sent'}).`, tone: 'ok' }
        } else {
          this.notice = { text: `Test message status: ${res.record.status}${res.record.lastError ? ` · ${res.record.lastError}` : ''}`, tone: res.record.status === 'pending' ? 'warn' : 'err' }
        }
        await this.refreshState().catch(() => undefined)
      } else if (id === 'poll') {
        const res = await this.callbacks.poll()
        if (res.status) this.status = res.status
        await this.refreshState().catch(() => undefined)
        this.notice = { text: `Polled ${res.processed} update(s)${res.paired ? ' · owner paired!' : ''}.`, tone: 'ok' }
      } else if (id === 'dispatch') {
        const res = await this.callbacks.dispatch()
        await this.refreshState().catch(() => undefined)
        this.notice = { text: `Dispatched: delivered=${res.delivered}, retried=${res.retried}, failed=${res.failed}, unknown=${res.unknown}.`, tone: res.failed > 0 || res.unknown > 0 ? 'warn' : 'ok' }
      }
    } catch (error) {
      this.notice = { text: error instanceof Error ? error.message : String(error), tone: 'err' }
    } finally {
      this.busy = false
      this.emit()
    }
  }

  private async togglePreferenceAt(index: number, dir = 1): Promise<void> {
    if (!this.callbacks.updatePreferences || !this.preferences || this.busy) return
    let patch: Partial<NotificationPreferences> | undefined
    if (index === 0) {
      patch = { enabled: !this.preferences.enabled }
    } else if (index === 1) {
      const cur = IMPORTANCE_ORDER.indexOf(this.preferences.minImportance)
      patch = { minImportance: IMPORTANCE_ORDER[(cur + dir + IMPORTANCE_ORDER.length) % IMPORTANCE_ORDER.length] }
    } else if (index < 2 + CATEGORY_ITEMS.length) {
      const item = CATEGORY_ITEMS[index - 2]!
      const currentVal = this.preferences.categories[item.key]
      const effective = currentVal === undefined ? item.defaultOn : currentVal
      patch = { categories: { [item.key]: !effective } }
    } else {
      const q = this.preferences.quietHours ?? { enabled: false, startHour: 22, endHour: 7, timezoneOffsetMinutes: -new Date().getTimezoneOffset(), allowUrgent: true }
      const qIdx = index - (2 + CATEGORY_ITEMS.length)
      if (qIdx === 0) patch = { quietHours: { ...q, enabled: !q.enabled } }
      else if (qIdx === 1) patch = { quietHours: { ...q, startHour: (q.startHour + dir + 24) % 24 } }
      else if (qIdx === 2) patch = { quietHours: { ...q, endHour: (q.endHour + dir + 24) % 24 } }
    }
    if (!patch) return
    this.busy = true
    try {
      const res = await this.callbacks.updatePreferences(patch)
      this.preferences = res.preferences
      this.notice = { text: 'Preferences saved.', tone: 'ok' }
    } catch (error) {
      this.notice = { text: error instanceof Error ? error.message : String(error), tone: 'err' }
    } finally {
      this.busy = false
      this.emit()
    }
  }

  async handleKey(key: string): Promise<'stay' | 'close'> {
    if (key === 'ctrl+c') {
      this.dispose()
      return 'close'
    }

    if (this.screen === 'token') {
      if (key === 'escape') {
        this.tokenInput = ''
        this.screen = 'overview'
        this.notice = undefined
        return 'stay'
      }
      if (key === 'ctrl+u') {
        this.tokenInput = ''
        return 'stay'
      }
      if (key === 'tab') {
        this.clearWebhookOnSave = !this.clearWebhookOnSave
        return 'stay'
      }
      if (key === 'backspace') {
        const chars = Array.from(this.tokenInput)
        chars.pop()
        this.tokenInput = chars.join('')
        return 'stay'
      }
      if (key === 'enter') {
        const raw = this.tokenInput.trim()
        if (!raw) {
          this.notice = { text: 'Paste a bot token from @BotFather (or press Esc to cancel).', tone: 'warn' }
          return 'stay'
        }
        this.busy = true
        this.notice = { text: 'Verifying token with Telegram getMe…', tone: 'ok' }
        this.emit()
        try {
          const res = await this.callbacks.configureToken(raw, { clearWebhook: this.clearWebhookOnSave })
          this.tokenInput = ''
          this.status = res.status
          this.screen = 'overview'
          this.selected = 1
          const label = res.bot?.username ? `@${res.bot.username}` : (res.bot?.firstName || 'bot')
          const warning = res.envOverrideWarning || res.webhookWarning
          this.notice = {
            text: warning ? `Saved ${label} · note: ${warning}` : `Connected ${label}! Next: create pairing code.`,
            tone: warning ? 'warn' : 'ok',
          }
        } catch (error) {
          this.notice = { text: error instanceof Error ? error.message : String(error), tone: 'err' }
        } finally {
          this.busy = false
          this.emit()
        }
        return 'stay'
      }
      if (key.length === 1 && key >= ' ' && widthOf(key) > 0) {
        this.tokenInput += key
      } else if (key.startsWith('paste:')) {
        const pasted = key.slice('paste:'.length).replace(/[\r\n\t]+/g, '').trim()
        this.tokenInput += pasted
      }
      return 'stay'
    }

    if (this.screen === 'pairing') {
      if (key === 'escape') {
        this.stopPollTimer()
        this.screen = 'overview'
        return 'stay'
      }
      if (key === 'p' || key === 'enter') {
        await this.runPairingPoll(false)
        return 'stay'
      }
      if (key === 'n') {
        await this.startPairingFlow()
        return 'stay'
      }
      return 'stay'
    }

    if (this.screen === 'prefs') {
      const total = this.prefRowCount()
      if (key === 'escape') {
        this.screen = 'overview'
        this.selected = 0
        return 'stay'
      }
      if (key === 'up') { this.selected = (this.selected - 1 + total) % total; return 'stay' }
      if (key === 'down') { this.selected = (this.selected + 1) % total; return 'stay' }
      if (key === 'enter' || key === ' ' || key === 'right') { await this.togglePreferenceAt(this.selected, 1); return 'stay' }
      if (key === 'left') { await this.togglePreferenceAt(this.selected, -1); return 'stay' }
      return 'stay'
    }

    if (this.screen === 'confirm-revoke' || this.screen === 'confirm-clear-token') {
      if (key === 'escape') { this.screen = 'overview'; this.selected = 0; return 'stay' }
      if (key === 'up' || key === 'down' || key === 'left' || key === 'right' || key === 'tab') {
        this.selected = this.selected === 0 ? 1 : 0
        return 'stay'
      }
      if (key === 'enter') {
        if (this.selected === 1) {
          this.busy = true
          this.emit()
          try {
            if (this.screen === 'confirm-revoke') {
              const res = await this.callbacks.revoke()
              this.status = res.status
              this.notice = { text: 'Telegram owner pairing revoked.', tone: 'ok' }
            } else {
              const res = await this.callbacks.clearToken()
              this.status = res.status
              this.notice = {
                text: res.envTokenActive
                  ? 'Stored token removed; env token is still active.'
                  : 'Stored bot token removed.',
                tone: res.envTokenActive ? 'warn' : 'ok',
              }
            }
          } catch (error) {
            this.notice = { text: error instanceof Error ? error.message : String(error), tone: 'err' }
          } finally {
            this.busy = false
            this.screen = 'overview'
            this.selected = 0
            this.emit()
          }
        } else {
          this.screen = 'overview'
          this.selected = 0
        }
      }
      return 'stay'
    }

    // overview
    const actions = this.overviewActions()
    if (key === 'escape') {
      this.dispose()
      return 'close'
    }
    if (key === 'up') { this.selected = (this.selected - 1 + actions.length) % actions.length; return 'stay' }
    if (key === 'down') { this.selected = (this.selected + 1) % actions.length; return 'stay' }
    if (key === 'r' || key === 'ctrl+r') {
      this.busy = true
      this.emit()
      try {
        await this.refreshState()
        this.notice = { text: 'Status refreshed.', tone: 'ok' }
      } catch (error) {
        this.notice = { text: error instanceof Error ? error.message : String(error), tone: 'err' }
      } finally {
        this.busy = false
        this.emit()
      }
      return 'stay'
    }
    if (key === 'enter') {
      const action = actions[Math.min(this.selected, actions.length - 1)]
      if (action) await this.runOverviewAction(action.id)
    }
    return 'stay'
  }

  renderDialogContent(innerWidth: number, _innerHeight: number): TelegramManagerContent {
    const cap = this.capability
    const t = this.theme
    const p = (text: string, fg: string, bold = false) => paint(text, { fg, bg: t.panel, attrs: bold ? { bold: true } : undefined, capability: cap })

    const s1 = this.status.tokenConfigured ? p('✓ Bot', t.success, true) : p('1 Bot', t.warning, true)
    const s2 = this.status.bot?.username ? p(`✓ @${this.status.bot.username}`, t.success, true) : p('2 Verify', this.status.tokenConfigured ? t.muted : t.subtle)
    const s3 = this.status.paired ? p('✓ Paired', t.success, true) : p('3 Pair', this.status.tokenConfigured ? t.muted : t.subtle)
    const s4 = p('4 Test', this.status.paired ? t.primary : t.subtle)
    const stepper = `${s1}  ›  ${s2}  ›  ${s3}  ›  ${s4}`

    const lines: string[] = [clip(stepper, innerWidth)]
    if (this.notice) {
      const color = this.notice.tone === 'ok' ? t.success : this.notice.tone === 'warn' ? t.warning : t.error
      lines.push(p(clip(this.notice.text, innerWidth), color))
    }
    lines.push('')

    if (this.screen === 'token') {
      lines.push(p('First-time setup with @BotFather:', t.text, true))
      lines.push(p('1. Open Telegram, message @BotFather, send /newbot', t.muted))
      lines.push(p('2. Choose a name & username ending in "bot"', t.muted))
      lines.push(p('3. Paste the API token below (never echoed or logged)', t.muted))
      lines.push('')
      const masked = maskTokenDisplay(this.tokenInput)
      const fieldText = masked ? `${masked}▏` : 'Paste token here (e.g. 123456789:AAH…)▏'
      lines.push(`${p('Token:', t.primary, true)} ${p(clip(fieldText, Math.max(10, innerWidth - 8)), masked ? t.text : t.subtle)}`)
      lines.push(p(`Auto-clear conflicting webhook on save: ${this.clearWebhookOnSave ? '[x] yes' : '[ ] no'}  (Tab)`, t.muted))
      lines.push('')
      lines.push(p('Saved strictly to ~/.termagent/telegram/credentials.json (0600).', t.subtle))
      return {
        title: '◆ Telegram · Bot Token Setup',
        subtitle: this.busy ? 'Validating token with Telegram…' : 'Write-only masked input · never sent to agent or shell',
        lines,
        footer: 'Paste/type token · Tab webhook option · Enter verify & save · Ctrl+U clear · Esc back',
        tone: 'info',
      }
    }

    if (this.screen === 'pairing') {
      if (!this.pairing) {
        lines.push(p('Generating one-time pairing code…', t.muted))
      } else {
        const rem = formatRemaining(this.pairing.expiresAt)
        lines.push(p(`One-time pairing code (expires in ${rem}):`, t.text, true))
        lines.push(p(`  /start ${this.pairing.code}`, t.primary, true))
        if (this.pairing.deepLink) {
          lines.push('')
          lines.push(p('Open in Telegram:', t.muted))
          lines.push(p(`  ${clip(this.pairing.deepLink, Math.max(12, innerWidth - 2))}`, t.text))
        }
        lines.push('')
        lines.push(p('Auto-polling Telegram every 2.5s — your bot will reply as soon as it pairs.', t.subtle))
      }
      return {
        title: '◆ Telegram · Pair Private Chat',
        subtitle: this.busy ? 'Polling Telegram…' : 'Single-user private chat only · groups and bots rejected',
        lines,
        footer: 'p/Enter poll now · n new code · Esc back',
        tone: 'info',
      }
    }

    if (this.screen === 'prefs') {
      if (!this.preferences) {
        lines.push(p('Preferences unavailable.', t.muted))
      } else {
        const rows: Array<{ label: string; value: string }> = [
          { label: 'Notifications enabled', value: this.preferences.enabled ? '[x] on' : '[ ] off' },
          { label: 'Minimum importance', value: `< ${this.preferences.minImportance} >` },
          ...CATEGORY_ITEMS.map(item => {
            const val = this.preferences!.categories[item.key]
            const effective = val === undefined ? item.defaultOn : val
            return { label: item.label, value: effective ? '[x] on' : '[ ] off' }
          }),
          { label: 'Quiet hours enabled', value: this.preferences.quietHours?.enabled ? '[x] on' : '[ ] off' },
          { label: 'Quiet hours start (hour)', value: `< ${String(this.preferences.quietHours?.startHour ?? 22).padStart(2, '0')}:00 >` },
          { label: 'Quiet hours end (hour)', value: `< ${String(this.preferences.quietHours?.endHour ?? 7).padStart(2, '0')}:00 >` },
        ]
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i]!
          const active = i === this.selected
          const marker = active ? p('›', t.primary, true) : ' '
          const labelWidth = Math.max(12, innerWidth - 18)
          const left = clip(row.label, labelWidth).padEnd(labelWidth)
          lines.push(`${marker} ${p(left, active ? t.text : t.muted, active)} ${p(row.value, active ? t.primary : t.subtle, active)}`)
        }
      }
      return {
        title: '◆ Telegram · Notification Preferences',
        subtitle: 'Applies immediately to outbox filtering and quiet hours',
        lines,
        footer: '↑↓ move · Enter/Space/←→ toggle · Esc back',
        tone: 'info',
      }
    }

    if (this.screen === 'confirm-revoke' || this.screen === 'confirm-clear-token') {
      const msg = this.screen === 'confirm-revoke'
        ? 'Unlink the currently paired Telegram private chat? Future notifications will be blocked until re-paired.'
        : 'Delete the stored Telegram bot token from credentials.json?'
      lines.push(p(clip(msg, innerWidth), t.text))
      lines.push('')
      const opts = ['Cancel', this.screen === 'confirm-revoke' ? 'Revoke owner' : 'Remove token']
      for (let i = 0; i < opts.length; i++) {
        const active = i === this.selected
        lines.push(`${active ? p('›', t.warning, true) : ' '} ${p(opts[i]!, i === 1 && active ? t.error : active ? t.text : t.muted, active)}`)
      }
      return {
        title: this.screen === 'confirm-revoke' ? '◆ Revoke Telegram Owner' : '◆ Remove Bot Token',
        subtitle: 'Confirm action',
        lines,
        footer: '↑↓/Tab select · Enter confirm · Esc cancel',
        tone: 'warning',
      }
    }

    // overview
    const botLabel = this.status.bot?.username ? `@${this.status.bot.username}` : (this.status.tokenConfigured ? 'configured (not verified)' : 'missing')
    const ownerLabel = this.status.paired
      ? `${this.status.owner?.username ? `@${this.status.owner.username} ` : ''}(${this.status.owner?.chatIdMasked || 'paired'})`
      : 'not paired'
    lines.push(`${p('Bot:', t.muted)} ${p(botLabel, this.status.tokenConfigured ? t.text : t.warning)}  ·  ${p('Source:', t.muted)} ${p(this.status.tokenSource, t.text)}  ·  ${p('Mode:', t.muted)} ${p(this.status.ingressMode, t.text)}`)
    lines.push(`${p('Owner:', t.muted)} ${p(ownerLabel, this.status.paired ? t.success : t.muted)}  ·  ${p('Outbox pending:', t.muted)} ${p(String(this.pendingCount), t.text)}`)
    if (this.status.webhookActive) {
      lines.push(p(clip(`Webhook active: ${this.status.webhookUrl || 'yes'} (clear for polling)`, innerWidth), t.warning))
    }
    if (this.status.lastError) {
      lines.push(p(clip(`Last error: ${this.status.lastError}`, innerWidth), t.error))
    }
    lines.push('')
    const actions = this.overviewActions()
    const maxSel = Math.max(0, actions.length - 1)
    if (this.selected > maxSel) this.selected = maxSel
    for (let i = 0; i < actions.length; i++) {
      const action = actions[i]!
      const active = i === this.selected
      const marker = active ? p('›', action.danger ? t.error : t.primary, true) : ' '
      const labelColor = action.danger ? (active ? t.error : t.warning) : (active ? t.text : t.muted)
      const row = `${action.label}  ·  ${action.detail}`
      lines.push(`${marker} ${p(clip(row, Math.max(12, innerWidth - 3)), labelColor, active)}`)
    }
    return {
      title: '◆ Telegram Companion',
      subtitle: this.busy ? 'Working…' : 'Bot token, owner pairing, test ping & notify_owner preferences',
      lines,
      footer: '↑↓ move · Enter select · r refresh · Esc close',
      tone: this.status.lastError ? 'warning' : 'info',
    }
  }
}
