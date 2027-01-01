import process from 'node:process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { PermissionChoice, PermissionRequest } from '../tools/permissions.js'
import type { QuestionPrompt, QuestionResponse } from '../tools/types.js'
import type { CompletionItem, CompletionState, PromptMouseEvent } from './input.js'
import { clamp, layoutTextInput, promptTextWidth, widthOf } from './tui/text-input.js'
import { paint } from '../design-system/ansi.js'
import { SelectModel } from './tui/select.js'
import { renderTextDiff } from '../diff/render.js'
import type { DiffResult } from '../diff/render.js'
import { within } from '../util/fs.js'
import type { ProviderManagerProfile, ProviderManagerSnapshot, ProviderProfileDraft } from '../providers/manager.js'
import { getProviderDescriptor, listProviderDescriptors } from '../providers/registry.js'
import {
  buildCloudflareBaseUrl,
  buildDraftForDescriptor,
  buildProviderPickerItems,
  expandBaseUrlInput,
  extractCloudflareIdsFromBaseUrl,
  filterModelCatalogue,
  filterProviderPickerItems,
  formatContextWindow,
  formatHeadersInput,
  isCloudflareProviderId,
  parseHeadersInput,
  type ModelCatalogueEntry,
  type ProviderPickerItem,
} from './provider-model-picker.js'
import type { TodoItem } from '../tools/todo.js'
import { PluginManagerController, type PluginManagerCallbacks, type PluginManagerMode, type PluginManagerSnapshot } from './tui/plugin-manager.js'
import { TelegramManagerController, type TelegramManagerCallbacks, type TelegramManagerScreen } from './tui/telegram-manager.js'
import { detectColorCapability } from '../design-system/ansi.js'
import { renderActivity } from '../design-system/activity.js'
import { animationFrame, elapsedSecondsSince, renderCompletion, renderStartup } from '../design-system/motion.js'
import { renderBanner } from '../design-system/banner.js'
import { normalizeBannerEffect, type BannerEffect } from '../design-system/effects.js'
import { buildExplorationHUDModel, renderExplorationHUD } from '../design-system/exploration-hud.js'
import type { ExplorationStateSnapshot } from '../context/exploration.js'
import type { ExplorationTelemetrySnapshot } from '../agent/exploration-telemetry.js'
import { renderFooter } from '../design-system/footer.js'
import { renderComposer, composerStateFrom, type ComposerMeta } from '../design-system/composer.js'
import { renderQueuePanel, queuePanelEntries } from '../design-system/queue.js'
import type { QueuedPrompt } from '../session/prompt-queue.js'
import { getTheme, THEMES } from '../design-system/theme.js'
import { renderMarkdown } from '../design-system/markdown.js'
import { COMMAND_PICKER_GEOMETRY, pickerLayout, renderPicker, type PickerRow } from '../design-system/picker.js'
import { renderGoodbye } from '../design-system/goodbye.js'
import { renderDialogFrame, renderDockFrame } from '../design-system/surfaces.js'
import { renderTip } from '../design-system/tips.js'
import { renderAssistantTurn, renderSystemRow, renderToolActivity, renderUserTurn } from '../design-system/transcript.js'
import { statusDescriptor, todoStatus } from '../design-system/status.js'
import { contentWidth } from '../design-system/geometry.js'
import { normalizeDiffMetadata, parseDiffDocument, renderDiffFile, renderDiffFiles, type DiffFile as SharedDiffFile, type DiffView } from '../design-system/diff.js'
import type { BannerStyle, ColorCapability, Theme } from '../design-system/types.js'
import { HitTargetRegistry } from '../design-system/hit-targets.js'
import { TranscriptRenderCache, type TranscriptRenderResult } from '../design-system/transcript-cache.js'
import { renderSidebar, type LspStatusSnapshot, type SidebarModel } from '../design-system/sidebar.js'

type Entry =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string; reasoning?: string }
  | { kind: 'tool'; name: string; args: string; callId?: string; output?: string; running?: boolean; waiting?: boolean; startedAt?: number; durationMs?: number; metadata?: unknown }
  | { kind: 'system'; text: string; tone?: 'dim' | 'warn' | 'error' }

type InputState = { value: string; cursor: number }
type ActivityPhase = 'idle' | 'thinking' | 'reasoning' | 'writing' | 'tool' | 'permission' | 'question' | 'retrying' | 'compacting' | 'done' | 'error'
type ActivityState = { phase: ActivityPhase; label: string; startedAt: number }

type UIOptions = {
  title: string
  model: string
  provider: string
  mode: string
  cwd: string
  version?: string
  theme?: string
  themes?: Readonly<Record<string, Theme>>
  bannerStyle?: BannerStyle
  effect?: BannerEffect
  animations?: boolean
  motion?: 'full' | 'reduced' | 'off'
  output?: { write(chunk: string): boolean; columns?: number; rows?: number; on?(event: string, listener: () => void): void; off?(event: string, listener: () => void): void }
  input?: typeof process.stdin
  onMouseTarget?: (id: string) => void | Promise<void>
  onQueueAction?: (action: 'edit' | 'cancel' | 'up' | 'down', id: string) => void | Promise<void>
}

type ToolDiff = { path: string; text: string; additions: number; deletions: number }
type InspectorFile = SharedDiffFile
type InspectorState =
  | { kind: 'reasoning'; scroll: number }
  | { kind: 'tool'; index: number; scroll: number }
  | { kind: 'diff'; title: string; files: InspectorFile[]; selected: number; view: 'list' | 'detail'; scroll: number }

type PendingPermission = {
  request: PermissionRequest & { toolCallId?: string }
  preview?: ToolDiff
  resolve: (choice: PermissionChoice) => void
  reject?: (error: unknown) => void
  abort?: () => void
  selected: SelectModel<PermissionChoice>
}

type PendingQuestion = {
  questions: QuestionPrompt[]
  index: number
  selections: string[][]
  selected: number
  custom: string
  editingCustom: boolean
  resolve: (response: QuestionResponse) => void
  signal?: AbortSignal
  abort: () => void
}

type ProviderManagerCallbacks = {
  refresh: () => ProviderManagerSnapshot | Promise<ProviderManagerSnapshot>
  setActive: (name: string) => string | void | Promise<string | void>
  save: (draft: ProviderProfileDraft, existingName?: string) => string | void | Promise<string | void>
  remove: (name: string) => string | void | Promise<string | void>
}

type ProviderManagerField = 'name' | 'provider' | 'model' | 'accountId' | 'gatewayId' | 'baseUrl' | 'apiKey' | 'headers'

type ProviderManagerFormValues = ProviderProfileDraft & { headersText?: string; accountId?: string; gatewayId?: string }

type PendingProviderManager = {
  callbacks: ProviderManagerCallbacks
  profiles: ProviderManagerProfile[]
  activeName?: string
  screen: 'list' | 'form' | 'confirm-remove'
  query: string
  selected: number
  formField: number
  formFields: ProviderManagerFormValues
  formCursors: Record<ProviderManagerField, number>
  existingName?: string
  removeName?: string
  error?: string
  message?: string
  resolve: (value: string | undefined) => void
}

export type ModelPickerCallbacks = {
  providerLabel: string
  activeModel?: string
  load: (refresh?: boolean) => Promise<{ models: ModelCatalogueEntry[]; note?: string }>
  select: (modelId: string) => string | void | Promise<string | void>
}

type PendingModelPicker = {
  callbacks: ModelPickerCallbacks
  providerLabel: string
  activeModel?: string
  models: ModelCatalogueEntry[]
  query: string
  selected: number
  loading: boolean
  note?: string
  error?: string
  resolve: (value: string | undefined) => void
}

const CSI = '\x1b['
const RESET = '\x1b[0m'
const DIM = '\x1b[2m'
const BOLD = '\x1b[1m'
const BLUE = '\x1b[34m'
const CYAN = '\x1b[36m'
const GREEN = '\x1b[32m'
const YELLOW = '\x1b[33m'
const RED = '\x1b[31m'
const WHITE = '\x1b[37m'
const BG = '\x1b[48;5;235m'
const BG2 = '\x1b[48;5;236m'
const BORDER = '\x1b[38;5;67m'
const SELECT = '\x1b[48;5;60m'

const COMMAND_DESCRIPTIONS: Record<string, string> = {
  help: 'Show available commands',
  model: 'Show the current model',
  theme: 'Change visual theme',
  effect: 'Choose banner motion effect',
  banner: 'Choose banner composition',
  animations: 'Toggle UI motion',
  provider: 'Switch provider profile',
  agent: 'Choose an agent mode',
  agents: 'List available agents',
  commands: 'List custom commands',
  plan: 'Switch to read-only planning',
  build: 'Switch to development mode',
  explore: 'Switch to read-only exploration',
  sessions: 'List saved sessions',
  resume: 'Resume a saved session',
  fork: 'Fork the current session',
  branch: 'Create a branch from a checkpoint',
  skills: 'Browse discovered skills',
  plugins: 'Manage installed plugins',
  marketplace: 'Browse registered marketplaces',
  doctor: 'Run environment diagnostics',
  permissions: 'Show permission mode',
  compact: 'Compact conversation context',
  thinking: 'Open reasoning inspector',
  diff: 'Show working tree diff',
  tasks: 'List background tasks',
  'task-log': 'Show background task events',
  checkpoints: 'List session checkpoints',
  checkpoint: 'Create a checkpoint',
  restore: 'Restore a checkpoint and workspace',
  cancel: 'Cancel a background task',
  history: 'Search session history',
  editor: 'Open the external editor',
  export: 'Export the current conversation',
  details: 'Open latest tool details',
  stash: 'Stash the current prompt draft',
  queue: 'Queue a prompt for later',
  models: 'List configured models and routing roles',
  vim: 'Toggle Vim-style prompt editing',
  auto: 'Run an autonomous coding task',
  telegram: 'Set up and manage Telegram owner companion',
  notify: 'Inspect notification outbox and preferences',
  health: 'Inspect daemon health and watchdog status',
  schedule: 'Manage scheduled automations',
  clear: 'Clear the visible conversation',
  quit: 'Exit TermAgent',
  exit: 'Exit TermAgent',
}

function visibleAnsiWidth(s: string) {
  return widthOf(s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''))
}

function clip(s: string, maxWidth: number) {
  if (maxWidth <= 0) return ''
  let out = ''
  let used = 0
  for (let i = 0; i < s.length;) {
    if (s[i] === '\x1b') {
      const match = s.slice(i).match(/^\x1b\[[0-9;?]*[A-Za-z]/)
      if (match) { out += match[0]; i += match[0].length; continue }
    }
    const cp = s.codePointAt(i) || 0
    const ch = String.fromCodePoint(cp)
    const w = widthOf(ch)
    if (used + w > maxWidth) break
    out += ch
    used += w
    i += ch.length
  }
  return out
}

function padRow(s: string, width: number) {
  return `${s}${' '.repeat(Math.max(0, width - visibleAnsiWidth(s)))}`
}

function wrapText(text: string, width: number) {
  const safeWidth = Math.max(10, width)
  const result: string[] = []
  for (const logical of text.replace(/\r\n/g, '\n').split('\n')) {
    if (!logical) { result.push(''); continue }
    let row = ''
    let rowWidth = 0
    for (const token of logical.split(/(\s+)/)) {
      const tokenWidth = widthOf(token)
      if (!row && tokenWidth <= safeWidth) { row = token; rowWidth = tokenWidth; continue }
      if (row && rowWidth + tokenWidth <= safeWidth) { row += token; rowWidth += tokenWidth; continue }
      if (row) result.push(row.replace(/\s+$/, ''))
      row = ''; rowWidth = 0
      for (const ch of Array.from(token)) {
        const w = widthOf(ch)
        if (row && rowWidth + w > safeWidth) { result.push(row); row = ''; rowWidth = 0 }
        row += ch; rowWidth += w
      }
    }
    result.push(row.replace(/\s+$/, ''))
  }
  return result
}
function normalizeToolDiffFiles(metadata: unknown): SharedDiffFile[] {
  return normalizeDiffMetadata(metadata)
}

function normalizeToolDiff(metadata: unknown): ToolDiff | null {
  const files = normalizeToolDiffFiles(metadata)
  if (!files.length) return null
  if (files.length === 1) {
    const file = files[0]!
    return { path: file.path, text: file.patch, additions: file.additions, deletions: file.deletions }
  }
  return {
    path: `${files.length} files`,
    text: files.map((file) => file.patch).join('\n'),
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
  }
}

async function previewToolDiff(cwd: string, toolName: string, args: any): Promise<ToolDiff | null> {
  if (toolName !== 'write_file' && toolName !== 'edit_file') return null
  const rawPath = typeof args?.path === 'string' ? args.path : ''
  if (!rawPath) return null
  const target = path.resolve(cwd, rawPath)
  if (!within(cwd, target)) return null
  try {
    const stat = await fs.stat(target).catch(() => undefined)
    if (stat && stat.size > 512 * 1024) return null
    let previous = ''
    try { previous = await fs.readFile(target, 'utf8') } catch {
      if (toolName === 'edit_file') return null
    }
    let next = ''
    if (toolName === 'write_file') {
      next = String(args?.content ?? '')
    } else {
      const oldText = String(args?.oldText ?? '')
      const newText = String(args?.newText ?? '')
      const count = previous.split(oldText).length - 1
      if (!args?.all && count !== 1) return null
      next = args?.all ? previous.split(oldText).join(newText) : previous.replace(oldText, newText)
    }
    const relative = path.relative(cwd, target) || path.basename(target)
    const diff = await renderTextDiff(relative, previous, next, { maxBytes: 24000 })
    if (!diff.text) return null
    return { path: relative, text: diff.text, additions: diff.additions, deletions: diff.deletions }
  } catch {
    return null
  }
}

function compactPath(cwd: string) {
  const home = process.env.HOME || ''
  if (home && cwd.startsWith(home)) return `~${cwd.slice(home.length)}`
  return cwd
}

async function readGitBranch(cwd: string): Promise<string | undefined> {
  let current = path.resolve(cwd)
  for (let i = 0; i < 6; i++) {
    try {
      const head = (await fs.readFile(path.join(current, '.git', 'HEAD'), 'utf8')).trim()
      if (head.startsWith('ref: ')) return head.slice(5).replace(/^refs\/heads\//, '')
      return head.slice(0, 7) || undefined
    } catch {}
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return undefined
}

export type { LspStatusSnapshot }

export class TerminalUI {
  private entries: Entry[] = []
  private input: InputState = { value: '', cursor: 0 }
  private status = ''
  private activity: ActivityState = { phase: 'idle', label: '', startedAt: 0 }
  private vimMode = false
  private turnEscape = ''
  private turnEscapeTimer: ReturnType<typeof setTimeout> | undefined
  private statusTone: 'dim' | 'warn' | 'error' = 'dim'
  private todos: TodoItem[] = []
  private activeTool: Entry & { kind: 'tool' } | null = null
  private completion: CompletionState | null = null
  private startupUntil = 0
  private completionFlashUntil = 0
  private completionLabel = ''
  private scrollOffset = 0
  private permission: PendingPermission | null = null
  private question: PendingQuestion | null = null
  private questionEscape = ''
  private questionEscapeTimer: ReturnType<typeof setTimeout> | undefined
  private active = false
  private turnActive = false
  private promptFocused = false
  private renderQueued = false
  private renderTimer: ReturnType<typeof setTimeout> | undefined
  private startupTimer: ReturnType<typeof setTimeout> | undefined
  private lastRenderAt = 0
  private reasoningRenderTimer: ReturnType<typeof setTimeout> | undefined
  private lastReasoningRenderAt = 0
  private previousFrame: string[] = []
  private lastSize = { width: 0, height: 0 }
  private permissionEscape = ''
  private permissionEscapeTimer: ReturnType<typeof setTimeout> | undefined
  private providerManager: PendingProviderManager | null = null
  private pluginManager: PluginManagerController | null = null
  private pluginManagerResolver: ((value: string | undefined) => void) | null = null
  private pluginManagerEscape = ''
  private pluginManagerEscapeTimer: ReturnType<typeof setTimeout> | undefined
  private pluginManagerInputBuffer = ''
  private telegramManager: TelegramManagerController | null = null
  private telegramManagerResolver: ((value: string | undefined) => void) | null = null
  private telegramManagerEscape = ''
  private telegramManagerEscapeTimer: ReturnType<typeof setTimeout> | undefined
  private telegramManagerInputBuffer = ''
  private telegramManagerPasteBuffer: string | null = null
  private providerManagerEscape = ''
  private providerManagerEscapeTimer: ReturnType<typeof setTimeout> | undefined
  private modelPicker: PendingModelPicker | null = null
  private modelPickerEscape = ''
  private modelPickerEscapeTimer: ReturnType<typeof setTimeout> | undefined
  private inspector: InspectorState | null = null
  private inspectorEscape = ''
  private inspectorEscapeTimer: ReturnType<typeof setTimeout> | undefined
  private editorReading = false
  private turnAbort: AbortController | null = null
  private activityTimer: ReturnType<typeof setInterval> | undefined
  private motionTimer: ReturnType<typeof setInterval> | undefined
  private bannerStyle: BannerStyle
  private bannerStyleExplicit = false
  private bannerEffect: BannerEffect
  private animations = true
  private motionMode: 'full' | 'reduced' | 'off' = 'full'
  private explorationSnapshot: ExplorationStateSnapshot | undefined
  private explorationTelemetry: ExplorationTelemetrySnapshot | undefined
  private readonly output: NonNullable<UIOptions['output']>
  private readonly inputStream: typeof process.stdin
  private theme: Theme
  private readonly colorCapability: ColorCapability
  private readonly hitTargets = new HitTargetRegistry()
  private readonly transcriptCache = new TranscriptRenderCache<string>()
  private readonly entryRevisions = new WeakMap<Entry, number>()
  private queueItems: QueuedPrompt[] = []
  private contextTokens = 0
  private contextLimit = 128000
  private contextEstimated = false
  private activeTools = 0
  private explorationTool = ''
  private explorationToolArgs: unknown
  private gitBranch: string | undefined
  private lspStatus: LspStatusSnapshot = {
    enabled: false,
    state: 'disabled',
    servers: [],
    errorCount: 0,
    warningCount: 0,
    message: 'LSPs are disabled',
  }

  constructor(private readonly options: UIOptions) {
    this.output = options.output ?? process.stdout
    this.inputStream = options.input ?? process.stdin
    const catalog = options.themes ?? THEMES
    this.theme = catalog[options.theme?.toLowerCase() ?? ''] ?? getTheme(options.theme ?? 'termagent')
    this.bannerStyleExplicit = options.bannerStyle !== undefined
    this.bannerStyle = options.bannerStyle ?? this.theme.banner?.style ?? 'showcase'
    this.bannerEffect = normalizeBannerEffect(options.effect ?? 'off')
    this.motionMode = options.motion ?? (options.animations === false ? 'off' : 'full')
    this.animations = this.motionMode !== 'off'
    this.colorCapability = detectColorCapability({ TERM: process.env.TERM, COLORTERM: process.env.COLORTERM, NO_COLOR: process.env.NO_COLOR })
  }

  enter() {
    if (this.active) return
    this.active = true
    this.output.write(`${CSI}?1049h${CSI}H${CSI}2J${CSI}?25l${CSI}?7l${CSI}?1000h${CSI}?1006h${CSI}1 q`)
    this.output.on?.('resize', this.onResize)
    this.lastSize = { width: 0, height: 0 }
    void this.refreshGitBranch()
    this.previousFrame = []
    this.promptFocused = true
    this.startupUntil = Date.now() + 900
    this.completionFlashUntil = 0
    this.ensureMotionTimer()
    this.render()
    this.startupTimer = setTimeout(() => { this.startupTimer = undefined; this.scheduleRender() }, 950)
  }

  leave(sessionId?: string) {
    if (!this.active) return
    this.cancelPermission('deny')
    this.cancelQuestion()
    this.cancelProviderManager()
    this.cancelPluginManager()
    this.cancelTelegramManager()
    this.closeInspector(false)
    this.endAgentTurn()
    this.output.off?.('resize', this.onResize)
    if (this.startupTimer) clearTimeout(this.startupTimer)
    if (this.renderTimer) clearTimeout(this.renderTimer)
    if (this.reasoningRenderTimer) clearTimeout(this.reasoningRenderTimer)
    if (this.turnEscapeTimer) clearTimeout(this.turnEscapeTimer)
    if (this.questionEscapeTimer) clearTimeout(this.questionEscapeTimer)
    if (this.permissionEscapeTimer) clearTimeout(this.permissionEscapeTimer)
    if (this.providerManagerEscapeTimer) clearTimeout(this.providerManagerEscapeTimer)
    if (this.pluginManagerEscapeTimer) clearTimeout(this.pluginManagerEscapeTimer)
    if (this.telegramManagerEscapeTimer) clearTimeout(this.telegramManagerEscapeTimer)
    if (this.modelPickerEscapeTimer) clearTimeout(this.modelPickerEscapeTimer)
    if (this.inspectorEscapeTimer) clearTimeout(this.inspectorEscapeTimer)
    if (this.activityTimer) clearInterval(this.activityTimer)
    if (this.motionTimer) clearInterval(this.motionTimer)
    this.startupTimer = undefined
    this.renderTimer = undefined
    this.reasoningRenderTimer = undefined
    this.turnEscapeTimer = undefined
    this.questionEscapeTimer = undefined
    this.permissionEscapeTimer = undefined
    this.providerManagerEscapeTimer = undefined
    this.pluginManagerEscapeTimer = undefined
    this.modelPickerEscapeTimer = undefined
    this.inspectorEscapeTimer = undefined
    this.activityTimer = undefined
    this.motionTimer = undefined
    this.output.write(`${CSI}0 q${CSI}?25h${CSI}?7h${CSI}?1000l${CSI}?1006l${CSI}?1049l`)
    this.active = false
    this.previousFrame = []
    if (sessionId) {
      const width = Math.max(24, this.output.columns || process.stdout.columns || 80)
      const goodbye = renderGoodbye({ width, sessionId, theme: this.theme, capability: this.colorCapability })
      this.output.write(`\n${goodbye.join('\n')}\n`)
    }
  }

  setInput(value: string, cursor = value.length) {
    this.input = { value, cursor: clamp(cursor, 0, Array.from(value).length) }
    this.promptFocused = !this.permission && !this.question && !this.providerManager && !this.modelPicker && !this.pluginManager && !this.inspector
    this.scheduleRender()
  }

  hydrate(messages: any[]) {
    this.entries = []
    this.activeTool = null
    this.activeTools = 0
    const tools = new Map<string, Entry & { kind: 'tool' }>()
    for (const message of messages || []) {
      if (message?.role === 'user' && typeof message.content === 'string') {
        this.entries.push({ kind: 'user', text: message.content })
      } else if (message?.role === 'assistant') {
        if (typeof message.content === 'string' || typeof message.reasoning === 'string') {
          this.entries.push({ kind: 'assistant', text: typeof message.content === 'string' ? message.content : '', reasoning: typeof message.reasoning === 'string' ? message.reasoning : undefined })
        }
        for (const call of Array.isArray(message.tool_calls) ? message.tool_calls : []) {
          const id = typeof call?.id === 'string' ? call.id : undefined
          const name = typeof call?.function?.name === 'string' ? call.function.name : 'tool'
          const raw = call?.function?.arguments
          let args: unknown = raw ?? {}
          if (typeof raw === 'string') {
            try { args = JSON.parse(raw) } catch { args = raw }
          }
          const entry: Entry & { kind: 'tool' } = {
            kind: 'tool', name, args: safeJson(args, 5000), ...(id ? { callId: id } : {}),
            running: false, waiting: false, output: 'Awaiting tool result…',
          }
          this.entries.push(entry)
          if (id) tools.set(id, entry)
        }
      } else if (message?.role === 'tool') {
        const id = typeof message.tool_call_id === 'string' ? message.tool_call_id : undefined
        let target = id ? tools.get(id) : undefined
        if (!target && id) target = [...this.entries].reverse().find(entry => entry.kind === 'tool' && entry.callId === id) as Entry & { kind: 'tool' } | undefined
        if (!target) {
          target = [...this.entries].reverse().find(entry => entry.kind === 'tool' && entry.name === message.name && entry.output === 'Awaiting tool result…') as Entry & { kind: 'tool' } | undefined
        }
        const output = typeof message.content === 'string' ? message.content : ''
        if (target) {
          target.output = output
          target.running = false
          target.waiting = false
          target.durationMs = target.startedAt ? Math.max(0, Date.now() - target.startedAt) : undefined
          this.bumpEntry(target)
        } else {
          this.entries.push({ kind: 'tool', name: typeof message.name === 'string' ? message.name : 'tool', args: '{}', ...(id ? { callId: id } : {}), output, running: false })
        }
      }
    }
    this.trimEntries()
    this.scrollOffset = 0
    this.scheduleRender()
  }

  setTitle(title: string) { this.options.title = title; this.scheduleRender() }
  setCompletion(state: CompletionState | null) { this.completion = state; this.scheduleRender() }

  async handleMouse(event: PromptMouseEvent) {
    if (event.button === 64) { this.scroll(3); return true }
    if (event.button === 65) { this.scroll(-3); return true }
    if (event.action !== 'press' || event.button !== 0) return false
    return await this.hitTargets.dispatch(event.column, event.row, { busy: this.turnActive })
  }

  hitTargetSnapshot() { return this.hitTargets.list() }
  transcriptCacheStats() { return this.transcriptCache.stats() }
  setTodos(items: TodoItem[] | null | undefined) {
    this.todos = Array.isArray(items) ? items.map(item => ({ id: String(item.id), task: String(item.task), status: item.status })) : []
    this.scheduleRender()
  }

  scroll(delta: number) {
    const amount = Number.isFinite(delta) ? delta : 0
    this.scrollOffset = Math.max(0, this.scrollOffset + amount)
    this.scheduleRender()
  }

  scrollToTop() { this.scrollOffset = Number.MAX_SAFE_INTEGER; this.scheduleRender() }
  scrollToBottom() { this.scrollOffset = 0; this.scheduleRender() }
  setMode(mode: string) { this.options.mode = mode; this.scheduleRender() }

  setQueue(items: QueuedPrompt[]) {
    this.queueItems = items.filter(item => item.status === 'queued').map(item => ({ ...item }))
    this.scheduleRender()
  }

  queuedCount() { return this.queueItems.length }

  setContextUsage(inputTokens: number, limit = this.contextLimit, estimated = false) {
    this.contextTokens = Math.max(0, Math.round(inputTokens))
    this.contextLimit = Math.max(1, Math.round(limit))
    this.contextEstimated = estimated
    this.scheduleRender()
  }

  setExplorationSnapshot(snapshot: ExplorationStateSnapshot | undefined, telemetry: ExplorationTelemetrySnapshot | undefined) {
    this.explorationSnapshot = snapshot
    this.explorationTelemetry = telemetry
    this.scheduleRender()
  }
  setTheme(name: string) {
    const catalog = this.options.themes ?? THEMES
    const theme = catalog[name.toLowerCase()] ?? getTheme(name)
    if (!theme || (!catalog[name.toLowerCase()] && !THEMES[name.toLowerCase()])) return false
    this.theme = theme
    if (!this.bannerStyleExplicit) this.bannerStyle = theme.banner?.style ?? 'showcase'
    this.previousFrame = []
    this.ensureMotionTimer()
    this.scheduleRender()
    return true
  }

  getThemeName() { return this.theme.name }
  getTheme() { return this.theme }
  getThemeId() {
    const catalog = this.options.themes ?? THEMES
    return Object.entries(catalog).find(([, value]) => value === this.theme)?.[0] ?? this.theme.name.toLowerCase().replace(/\s+/g, '-')
  }
  setBannerStyle(style: BannerStyle) {
    if (!['showcase','split','signal','minimal'].includes(style)) return false
    this.bannerStyleExplicit = true
    this.bannerStyle = style
    this.previousFrame = []
    this.scheduleRender()
    return true
  }
  getBannerStyle() { return this.bannerStyle }
  setBannerEffect(effect: BannerEffect) {
    this.bannerEffect = normalizeBannerEffect(effect)
    this.ensureMotionTimer()
    this.previousFrame = []
    this.scheduleRender()
    return true
  }
  getBannerEffect() { return this.bannerEffect }
  setAnimations(enabled: boolean) { this.setMotionMode(enabled ? 'full' : 'off') }
  getAnimations() { return this.motionMode !== 'off' }
  setMotionMode(mode: 'full' | 'reduced' | 'off') {
    this.motionMode = mode
    this.animations = mode !== 'off'
    if (this.motionTimer) { clearInterval(this.motionTimer); this.motionTimer = undefined }
    this.ensureMotionTimer()
    this.previousFrame = []
    this.scheduleRender()
  }
  getMotionMode() { return this.motionMode }
  private async refreshGitBranch() {
    const branch = await readGitBranch(this.options.cwd)
    if (branch !== this.gitBranch) {
      this.gitBranch = branch
      if (this.active && this.entries.length > 0 && (this.output.columns || 80) >= 116) this.scheduleRender()
    }
  }

  setExploration(snapshot: ExplorationStateSnapshot | undefined, telemetry: ExplorationTelemetrySnapshot | undefined) {
    this.explorationSnapshot = snapshot
    this.explorationTelemetry = telemetry
    this.scheduleRender()
  }

  setLspStatus(status: LspStatusSnapshot) {
    this.lspStatus = status
    this.scheduleRender()
  }

  setModel(model: string, provider = this.options.provider) {
    this.options.model = model
    this.options.provider = provider
    this.scheduleRender()
  }

  addUser(text: string) {
    this.entries.push({ kind: 'user', text })
    if (!this.entries.slice(0, -1).some(x => x.kind === 'user')) {
      const firstLine = text.trim().split(/\r?\n/, 1)[0] || 'Session'
      this.options.title = firstLine.length > 56 ? `${firstLine.slice(0, 53)}...` : firstLine
    }
    this.trimEntries()
    this.scrollOffset = 0
    this.scheduleRender()
  }

  setActivity(phase: ActivityPhase, label = '') {
    this.activity = { phase, label, startedAt: this.activity.phase === phase && this.activity.startedAt ? this.activity.startedAt : Date.now() }
    const live = phase === 'thinking' || phase === 'reasoning' || phase === 'writing' || phase === 'tool' || phase === 'permission' || phase === 'question' || phase === 'retrying' || phase === 'compacting'
    if (live) {
      // The activity row is the canonical live status. Do not render a second
      // stale status line saying the same thing, which wastes the tiny mobile
      // viewport and makes the UI look like two independent state machines.
      this.status = ''
      if (!this.activityTimer) this.activityTimer = setInterval(() => this.scheduleRender(), 1000)
      this.ensureMotionTimer()
    }
    if (phase === 'idle' || phase === 'done' || phase === 'error') {
      if (this.activityTimer) clearInterval(this.activityTimer)
      this.activityTimer = undefined
    }
    this.scheduleRender()
  }

  toggleThinking() {
    if (this.inspector?.kind === 'reasoning') this.closeInspector()
    else this.openReasoningView()
    return this.isThinkingVisible()
  }

  isThinkingVisible() { return this.inspector?.kind === 'reasoning' }
  toggleToolDetails() {
    if (this.inspector?.kind === 'tool') this.closeInspector()
    else this.openLatestToolDetails()
    return this.areToolDetailsVisible()
  }
  areToolDetailsVisible() { return this.inspector?.kind === 'tool' }

  setVimMode(enabled: boolean) { this.vimMode = enabled; this.scheduleRender() }

  appendReasoning(text: string) {
    if (!text) return
    let last = this.entries[this.entries.length - 1]
    if (!last || last.kind !== 'assistant') {
      const assistant: Entry & { kind: 'assistant' } = { kind: 'assistant', text: '', reasoning: '' }
      this.entries.push(assistant)
      last = assistant
    }
    if (last.kind === 'assistant') { last.reasoning = `${last.reasoning || ''}${text}`; this.bumpEntry(last) }
    this.setActivity('reasoning', 'reasoning')
    this.scheduleReasoningRender()
  }

  private scheduleReasoningRender() {
    if (!this.active) return
    const minIntervalMs = this.isThinkingVisible() ? 80 : 200
    const now = Date.now()
    const elapsed = now - this.lastReasoningRenderAt
    if (elapsed >= minIntervalMs) {
      if (this.reasoningRenderTimer) {
        clearTimeout(this.reasoningRenderTimer)
        this.reasoningRenderTimer = undefined
      }
      this.lastReasoningRenderAt = now
      this.scheduleRender()
      return
    }
    if (!this.reasoningRenderTimer) {
      this.reasoningRenderTimer = setTimeout(() => {
        this.reasoningRenderTimer = undefined
        this.lastReasoningRenderAt = Date.now()
        this.scheduleRender()
      }, Math.max(16, minIntervalMs - elapsed))
    }
  }

  startAssistant() {
    // TermAgent's prompt state is separate from message history. When a turn
    // begins, the composer is emptied and focus moves to the running-turn UI.
    this.turnActive = true
    this.promptFocused = true
    this.input = { value: '', cursor: 0 }
    this.activeTool = null
    const last = this.entries[this.entries.length - 1]
    if (!last || last.kind !== 'assistant' || last.text || last.reasoning) {
      this.entries.push({ kind: 'assistant', text: '', reasoning: '' })
    }
    this.setActivity('thinking', 'thinking')
    this.scheduleRender()
  }

  beginAgentTurn(controller: AbortController) {
    if (!this.active) return
    this.turnActive = true
    this.promptFocused = true
    this.turnAbort = controller
    this.turnEscape = ''
    this.syncTurnInputOwnership()
    this.hideCursor()
  }

  endAgentTurn() {
    if (this.reasoningRenderTimer) {
      clearTimeout(this.reasoningRenderTimer)
      this.reasoningRenderTimer = undefined
    }
    this.turnAbort = null
    this.turnActive = false
    this.turnEscape = ''
    const tail = this.entries[this.entries.length - 1]
    if (tail?.kind === 'assistant' && !tail.text && !tail.reasoning) this.entries.pop()
    if (this.turnEscapeTimer) { clearTimeout(this.turnEscapeTimer); this.turnEscapeTimer = undefined }
    this.promptFocused = !this.inspector && !this.pluginManager && !this.providerManager && !this.modelPicker && !this.permission && !this.question
    this.hideCursor()
    this.setActivity('idle', '')
    this.explorationTool = ''
    this.explorationToolArgs = undefined
    this.activeTools = 0
    this.activeTool = null
    this.completionLabel = this.entries.some(entry => entry.kind === 'tool') ? 'Turn complete · changes applied' : 'Turn complete'
    this.completionFlashUntil = Date.now() + 900
    this.syncTurnInputOwnership()
    this.scheduleRender()
  }

  private bumpEntry(entry: Entry) {
    this.entryRevisions.set(entry, (this.entryRevisions.get(entry) ?? 0) + 1)
  }

  private entryRevision(entry: Entry) { return this.entryRevisions.get(entry) ?? 0 }

  private interruptTurn() {
    if (!this.turnAbort || !this.turnActive || this.turnAbort.signal.aborted) return false
    this.turnAbort.abort()
    this.setActivity('done', 'interrupting')
    this.setStatus('interrupting…', 'warn')
    return true
  }

  /** Interrupt the active turn when the prompt editor owns stdin. */
  interruptActiveTurn() { return this.interruptTurn() }

  /** Keep exactly one TTY input owner for the active editor/turn/inspector state. */
  private syncTurnInputOwnership() {
    if (!this.inputStream.isTTY || this.permission || this.question || this.providerManager || this.modelPicker || this.pluginManager || this.telegramManager) return
    this.inputStream.off('data', this.onTurnInput)
    this.inputStream.off('data', this.onInspectorData)
    if (this.editorReading) return
    if (this.inspector || this.turnActive) {
      this.inputStream.setRawMode?.(true)
      this.inputStream.resume()
      this.inputStream.setEncoding('utf8')
      this.inputStream.on('data', this.inspector ? this.onInspectorData : this.onTurnInput)
    } else {
      this.inputStream.setRawMode?.(false)
      this.inputStream.pause?.()
    }
  }

  appendAssistant(text: string) {
    let last = this.entries[this.entries.length - 1]
    if (!last || last.kind !== 'assistant') {
      const assistant: Entry & { kind: 'assistant' } = { kind: 'assistant', text: '', reasoning: '' }
      this.entries.push(assistant)
      last = assistant
    }
    if (last.kind === 'assistant') { last.text += text; this.bumpEntry(last) }
    this.setActivity('writing', 'writing response')
    this.trimEntries()
    this.scheduleRender()
  }

  reconcileAssistantMessage(text: string, reasoning?: string) {
    let lastUser = -1
    for (let index = 0; index < this.entries.length; index++) {
      if (this.entries[index]?.kind === 'user') lastUser = index
    }
    let assistant: (Entry & { kind: 'assistant' }) | undefined
    for (let index = lastUser + 1; index < this.entries.length; index++) {
      const entry = this.entries[index]
      if (entry?.kind === 'assistant') assistant = entry
    }
    if (!assistant) {
      assistant = { kind: 'assistant', text: '', reasoning: '' }
      this.entries.push(assistant)
    }
    assistant.text = text
    if (typeof reasoning === 'string') assistant.reasoning = reasoning
    this.bumpEntry(assistant)
    this.trimEntries()
    this.scheduleRender()
  }

  startTool(name: string, args: unknown, callId?: string) {
    let entry = callId
      ? this.entries.find(item => item.kind === 'tool' && item.callId === callId) as Entry & { kind: 'tool' } | undefined
      : undefined
    if (entry) {
      const wasActive = Boolean(entry.running || entry.waiting)
      entry.name = name
      entry.args = safeJson(args, 5000)
      entry.running = true
      entry.waiting = false
      entry.output = undefined
      if (!entry.startedAt || !wasActive) entry.startedAt = Date.now()
      this.bumpEntry(entry)
      if (!wasActive) this.activeTools += 1
    } else {
      entry = { kind: 'tool', name, args: safeJson(args, 5000), ...(callId ? { callId } : {}), running: true, waiting: false, startedAt: Date.now() }
      this.entries.push(entry)
      this.activeTools += 1
    }
    this.activeTool = entry
    if (['read_file','grep','glob','repo_map','verify_project'].includes(name)) {
      this.explorationTool = name
      this.explorationToolArgs = args
    }
    this.setActivity('tool', `running ${name}`)
    this.trimEntries()
    this.scheduleRender()
  }

  updateToolLifecycle(record: Record<string, any>) {
    const callId = typeof record.callId === 'string' ? record.callId : undefined
    const name = typeof record.name === 'string' ? record.name : typeof record.tool === 'string' ? record.tool : 'tool'
    let args = record.parsedArguments ?? record.arguments
    if (args === undefined && typeof record.argumentsRaw === 'string') {
      try { args = JSON.parse(record.argumentsRaw) } catch { args = record.argumentsRaw }
    }
    const state = String(record.state || record.status || '')
    if (state === 'pending') {
      let entry = callId ? this.entries.find(item => item.kind === 'tool' && item.callId === callId) as Entry & { kind: 'tool' } | undefined : undefined
      if (!entry) {
        entry = { kind: 'tool', name, args: safeJson(args ?? {}, 5000), ...(callId ? { callId } : {}), running: false, waiting: true, startedAt: Date.now() }
        this.entries.push(entry)
        this.activeTools += 1
      } else {
        if (!entry.running && !entry.waiting) this.activeTools += 1
        entry.name = name
        entry.args = safeJson(args ?? {}, 5000)
        entry.running = false
        entry.waiting = true
        this.bumpEntry(entry)
      }
      this.activeTool = entry
      this.setActivity('permission', `waiting for ${name}`)
      this.scheduleRender()
      return
    }
    if (state === 'running') {
      this.startTool(name, args ?? {}, callId)
      return
    }
    if (['completed', 'error', 'interrupted'].includes(state)) {
      const summary = typeof record.error === 'string' && record.error
        ? record.error
        : state === 'interrupted' ? 'Interrupted' : ''
      this.endTool(name, summary, record.metadata, callId)
    }
  }

  endTool(name: string, output: string, metadata?: any, callId?: string) {
    const target = (callId
      ? this.entries.find(x => x.kind === 'tool' && x.callId === callId)
      : undefined) as Entry & { kind: 'tool' } | undefined
      || (this.activeTool?.name === name
        ? this.activeTool
        : [...this.entries].reverse().find(x => x.kind === 'tool' && x.name === name && (x.running || x.waiting)) as Entry & { kind: 'tool' } | undefined)
    if (target) {
      const wasActive = Boolean(target.running || target.waiting)
      target.running = false
      target.waiting = false
      if (output) target.output = output
      if (metadata !== undefined) target.metadata = metadata
      target.durationMs = target.startedAt ? Math.max(0, Date.now() - target.startedAt) : undefined
      this.bumpEntry(target)
      if (wasActive) this.activeTools = Math.max(0, this.activeTools - 1)
    } else {
      this.entries.push({ kind: 'tool', name, args: '{}', ...(callId ? { callId } : {}), output: output || '', running: false, metadata })
    }
    this.activeTool = [...this.entries].reverse().find(x => x.kind === 'tool' && (x.running || x.waiting)) as Entry & { kind: 'tool' } | undefined || null
    this.activeTools = this.entries.filter(x => x.kind === 'tool' && (x.running || x.waiting)).length
    if (!this.permission) this.setActivity(this.activeTool ? (this.activeTool.waiting ? 'permission' : 'tool') : 'thinking', this.activeTool ? (this.activeTool.waiting ? `waiting for ${this.activeTool.name}` : `running ${this.activeTool.name}`) : 'thinking')
    this.scheduleRender()
  }

  system(text: string, tone: 'dim' | 'warn' | 'error' = 'dim') {
    this.entries.push({ kind: 'system', text, tone })
    this.trimEntries()
    this.scheduleRender()
  }

  setStatus(text: string, tone: 'dim' | 'warn' | 'error' = 'dim') {
    this.status = text
    this.statusTone = tone
    this.scheduleRender()
  }

  clearStatus() { this.status = ''; this.scheduleRender() }
  clearConversation() { this.entries = []; this.activeTool = null; this.activeTools = 0; this.scrollOffset = 0; this.scheduleRender() }
  isPermissionActive() { return this.permission !== null }
  isQuestionActive() { return this.question !== null }
  isProviderManagerActive() { return this.providerManager !== null }
  isModelPickerActive() { return this.modelPicker !== null }
  isPluginManagerActive() { return this.pluginManager !== null }
  isTelegramManagerActive() { return this.telegramManager !== null }
  isInspectorActive() { return this.inspector !== null }
  setEditorReading(active: boolean) {
    if (this.editorReading === active) return
    this.editorReading = active
    this.syncTurnInputOwnership()
  }
  isInputOverlayActive() { return this.inspector !== null }
  async handleInputOverlayKey(key: string) {
    if (!this.inspector) return false
    if (key === 'escape') { this.closeInspector(); return true }
    if (key === 'up') { this.inspectorScroll(-1); return true }
    if (key === 'down') { this.inspectorScroll(1); return true }
    if (key === 'pageup') { this.inspectorScroll(-Math.max(3, Math.floor((this.output.rows || 24) / 2))); return true }
    if (key === 'pagedown') { this.inspectorScroll(Math.max(3, Math.floor((this.output.rows || 24) / 2))); return true }
    if (key === 'left') { this.moveDiffSelection(-1); return true }
    if (key === 'right') { this.moveDiffSelection(1); return true }
    return false
  }

  openReasoningView() {
    if (!this.active) return
    const index = [...this.entries].reverse().findIndex(e => e.kind === 'assistant' && Boolean(e.reasoning))
    if (index < 0) {
      this.system('No reasoning is available for inspection yet.')
      return
    }
    this.openInspector({ kind: 'reasoning', scroll: 0 })
  }

  openLatestToolDetails() {
    if (!this.active) return
    const index = this.latestToolIndex()
    if (index < 0) {
      this.system('No tool call is available for inspection yet.')
      return
    }
    this.openInspector({ kind: 'tool', index, scroll: 0 })
  }

  openWorkingTreeDiff(result: DiffResult, title = 'Working tree') {
    if (!this.active) return
    const files = this.diffInspectorFiles(result)
    this.openInspector({ kind: 'diff', title, files, selected: 0, view: 'list', scroll: 0 })
  }

  async openProviderManager(callbacks: ProviderManagerCallbacks): Promise<string | undefined> {
    if (!this.active || !this.inputStream.isTTY) return undefined
    this.closeInspector(false)
    this.cancelPluginManager()
    this.cancelTelegramManager()
    this.cancelModelPicker()
    if (this.permission) this.cancelPermission('deny')
    if (this.question) this.cancelQuestion()
    this.completion = null
    const snapshot = await callbacks.refresh()
    return await new Promise<string | undefined>((resolve) => {
      const initial: ProviderManagerFormValues = {
        name: '',
        provider: listProviderDescriptors()[0]?.id || 'openai-compatible',
        model: '',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: '',
        headersText: '',
      }
      this.providerManager = {
        callbacks,
        profiles: [...snapshot.profiles],
        activeName: snapshot.activeName,
        screen: 'list',
        query: '',
        selected: 0,
        formField: 0,
        formFields: initial,
        formCursors: { name: 0, provider: 0, model: 0, accountId: 0, gatewayId: 0, baseUrl: initial.baseUrl.length, apiKey: 0, headers: 0 },
        resolve,
      }
      this.promptFocused = false
      this.providerManagerEscape = ''
      this.setActivity('idle', '')
      this.status = ''
      if (this.inputStream.isTTY) {
        this.inputStream.setRawMode?.(true)
        this.inputStream.resume()
        this.inputStream.setEncoding('utf8')
      }
      this.render()
      this.inputStream.on('data', this.onProviderManagerData)
    })
  }

  async openModelPicker(callbacks: ModelPickerCallbacks): Promise<string | undefined> {
    if (!this.active || !this.inputStream.isTTY) return undefined
    this.closeInspector(false)
    this.cancelPluginManager()
    this.cancelTelegramManager()
    this.cancelProviderManager()
    if (this.permission) this.cancelPermission('deny')
    if (this.question) this.cancelQuestion()
    this.completion = null
    return await new Promise<string | undefined>((resolve) => {
      const pending: PendingModelPicker = {
        callbacks,
        providerLabel: callbacks.providerLabel,
        activeModel: callbacks.activeModel,
        models: callbacks.activeModel ? [{ id: callbacks.activeModel, source: 'active', active: true }] : [],
        query: '',
        selected: 0,
        loading: true,
        resolve,
      }
      this.modelPicker = pending
      this.promptFocused = false
      this.modelPickerEscape = ''
      this.setActivity('idle', '')
      this.status = ''
      if (this.inputStream.isTTY) {
        this.inputStream.setRawMode?.(true)
        this.inputStream.resume()
        this.inputStream.setEncoding('utf8')
      }
      this.render()
      this.inputStream.on('data', this.onModelPickerData)
      void this.loadModelPickerData(false)
    })
  }

  private async loadModelPickerData(refresh: boolean) {
    const pending = this.modelPicker
    if (!pending) return
    pending.loading = true
    pending.error = undefined
    this.scheduleRender()
    try {
      const res = await pending.callbacks.load(refresh)
      if (this.modelPicker !== pending) return
      pending.models = res.models
      pending.note = res.note
      pending.loading = false
      const filtered = filterModelCatalogue(pending.models, pending.query)
      pending.selected = Math.min(pending.selected, Math.max(0, filtered.length - 1))
      this.scheduleRender()
    } catch (error) {
      if (this.modelPicker !== pending) return
      pending.loading = false
      pending.error = error instanceof Error ? error.message : String(error)
      this.scheduleRender()
    }
  }

  private closeModelPicker(message?: string) {
    const pending = this.modelPicker
    if (!pending) return
    this.inputStream.off('data', this.onModelPickerData)
    if (this.modelPickerEscapeTimer) { clearTimeout(this.modelPickerEscapeTimer); this.modelPickerEscapeTimer = undefined }
    this.modelPicker = null
    this.modelPickerEscape = ''
    if (this.inputStream.isTTY) {
      this.inputStream.setRawMode?.(false)
      this.inputStream.pause?.()
    }
    this.promptFocused = !this.turnActive
    if (message) this.system(message)
    pending.resolve(message)
    this.scheduleRender()
  }

  private cancelModelPicker() {
    if (this.modelPicker) this.closeModelPicker()
  }

  private onModelPickerData = (chunk: string | Uint8Array) => {
    const pending = this.modelPicker
    if (!pending) return
    const text = typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)
    for (const ch of text) {
      if (!this.modelPicker) return
      if (this.modelPickerEscape) {
        if (this.modelPickerEscapeTimer) { clearTimeout(this.modelPickerEscapeTimer); this.modelPickerEscapeTimer = undefined }
        this.modelPickerEscape += ch
        const seq = this.modelPickerEscape
        if (seq === `${CSI}A`) { this.moveModelPicker(-1); this.modelPickerEscape = ''; continue }
        if (seq === `${CSI}B`) { this.moveModelPicker(1); this.modelPickerEscape = ''; continue }
        if (seq === `${CSI}5~`) { this.moveModelPicker(-8); this.modelPickerEscape = ''; continue }
        if (seq === `${CSI}6~`) { this.moveModelPicker(8); this.modelPickerEscape = ''; continue }
        if (seq.length > 10) this.modelPickerEscape = ''
        continue
      }
      if (ch === '\x1b') {
        this.modelPickerEscape = '\x1b'
        this.modelPickerEscapeTimer = setTimeout(() => {
          if (this.modelPickerEscape === '\x1b') {
            this.modelPickerEscape = ''
            if (pending.query) { pending.query = ''; pending.selected = 0; this.scheduleRender() }
            else this.closeModelPicker()
          }
        }, 70)
        continue
      }
      if (ch === '\x03') { this.cancelModelPicker(); return }
      if (ch === '\x12') { void this.loadModelPickerData(true); continue }
      if (ch === '\x15') { pending.query = ''; pending.selected = 0; this.scheduleRender(); continue }
      if (ch === '\x7f' || ch === '\b') {
        if (pending.query) {
          const chars = Array.from(pending.query)
          chars.pop()
          pending.query = chars.join('')
          pending.selected = 0
          this.scheduleRender()
        }
        continue
      }
      if (ch === '\r' || ch === '\n') {
        const filtered = filterModelCatalogue(pending.models, pending.query)
        const chosen = filtered[pending.selected]
        if (chosen) {
          void Promise.resolve(pending.callbacks.select(chosen.id))
            .then(msg => this.closeModelPicker(msg || `Active model: ${chosen.id}`))
            .catch(err => { pending.error = err instanceof Error ? err.message : String(err); this.scheduleRender() })
        }
        continue
      }
      if (ch >= ' ' && widthOf(ch) > 0) {
        pending.query += ch
        pending.selected = 0
        pending.error = undefined
        this.scheduleRender()
      }
    }
  }

  private moveModelPicker(delta: number) {
    const pending = this.modelPicker
    if (!pending) return
    const filtered = filterModelCatalogue(pending.models, pending.query)
    if (!filtered.length) return
    pending.selected = (pending.selected + delta + filtered.length) % filtered.length
    this.scheduleRender()
  }
  async openPluginManager(callbacks: PluginManagerCallbacks, mode: PluginManagerMode = 'plugins', initialQuery = ''): Promise<string | undefined> {
    if (!this.active || !this.inputStream.isTTY || this.turnActive) return undefined
    this.closeInspector(false)
    this.cancelTelegramManager()
    if (this.permission) this.cancelPermission('deny')
    if (this.question) this.cancelQuestion()
    this.completion = null
    let snapshot: PluginManagerSnapshot
    try {
      snapshot = await callbacks.refresh()
    } catch (error) {
      this.system(`Plugin manager: ${error instanceof Error ? error.message : String(error)}`, 'error')
      return undefined
    }
    return await new Promise<string | undefined>((resolve) => {
      this.pluginManager = new PluginManagerController(callbacks, snapshot, mode, initialQuery, this.theme, this.colorCapability)
      this.pluginManagerResolver = resolve
      this.pluginManagerEscape = ''
      this.promptFocused = false
      this.status = ''
      this.setActivity('idle', '')
      if (this.inputStream.isTTY) {
        this.inputStream.setRawMode?.(true)
        this.inputStream.resume()
        this.inputStream.setEncoding('utf8')
      }
      this.render()
      this.inputStream.on('data', this.onPluginManagerData)
    })
  }

  private closePluginManager(message?: string) {
    if (!this.pluginManager) return
    this.inputStream.off('data', this.onPluginManagerData)
    if (this.pluginManagerEscapeTimer) { clearTimeout(this.pluginManagerEscapeTimer); this.pluginManagerEscapeTimer = undefined }
    this.pluginManager = null
    this.pluginManagerEscape = ''
    this.pluginManagerInputBuffer = ''
    if (this.inputStream.isTTY) {
      this.inputStream.setRawMode?.(false)
      this.inputStream.pause?.()
    }
    this.promptFocused = !this.turnActive
    const resolve = this.pluginManagerResolver
    this.pluginManagerResolver = null
    if (message) this.system(message)
    resolve?.(message)
    this.scheduleRender()
  }

  private cancelPluginManager() {
    if (this.pluginManager) this.closePluginManager()
  }

  async openTelegramManager(callbacks: TelegramManagerCallbacks, initialScreen: TelegramManagerScreen = 'overview'): Promise<string | undefined> {
    if (!this.active || !this.inputStream.isTTY || this.turnActive) return undefined
    this.closeInspector(false)
    this.cancelPluginManager()
    this.cancelProviderManager()
    this.cancelModelPicker()
    if (this.permission) this.cancelPermission('deny')
    if (this.question) this.cancelQuestion()
    this.completion = null
    let snapshot: Awaited<ReturnType<TelegramManagerCallbacks['refresh']>>
    try {
      snapshot = await callbacks.refresh()
    } catch (error) {
      this.system(`Telegram: ${error instanceof Error ? error.message : String(error)}`, 'error')
      return undefined
    }
    return await new Promise<string | undefined>((resolve) => {
      const controller = new TelegramManagerController(
        callbacks,
        snapshot,
        this.theme,
        this.colorCapability,
        initialScreen,
        () => { if (this.telegramManager === controller) this.scheduleRender() },
      )
      this.telegramManager = controller
      this.telegramManagerResolver = resolve
      this.telegramManagerEscape = ''
      this.telegramManagerInputBuffer = ''
      this.telegramManagerPasteBuffer = null
      this.promptFocused = false
      this.status = ''
      this.setActivity('idle', '')
      if (this.inputStream.isTTY) {
        this.inputStream.setRawMode?.(true)
        this.inputStream.resume()
        this.inputStream.setEncoding('utf8')
      }
      this.render()
      this.inputStream.on('data', this.onTelegramManagerData)
    })
  }

  private closeTelegramManager(message?: string) {
    if (!this.telegramManager) return
    this.inputStream.off('data', this.onTelegramManagerData)
    if (this.telegramManagerEscapeTimer) { clearTimeout(this.telegramManagerEscapeTimer); this.telegramManagerEscapeTimer = undefined }
    this.telegramManager.dispose()
    this.telegramManager = null
    this.telegramManagerEscape = ''
    this.telegramManagerInputBuffer = ''
    this.telegramManagerPasteBuffer = null
    if (this.inputStream.isTTY) {
      this.inputStream.setRawMode?.(false)
      this.inputStream.pause?.()
    }
    this.promptFocused = !this.turnActive
    const resolve = this.telegramManagerResolver
    this.telegramManagerResolver = null
    if (message) this.system(message)
    resolve?.(message)
    this.scheduleRender()
  }

  private cancelTelegramManager() {
    if (this.telegramManager) this.closeTelegramManager()
  }

  private onTelegramManagerData = (chunk: string | Uint8Array) => {
    const manager = this.telegramManager
    if (!manager) return
    const decoded = typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)
    let text = this.telegramManagerInputBuffer + decoded
    this.telegramManagerInputBuffer = ''

    const runKey = async (key: string) => {
      const result = await manager.handleKey(key)
      if (this.telegramManager !== manager) return
      if (result === 'close') this.closeTelegramManager()
      this.scheduleRender()
    }

    let i = 0
    while (i < text.length) {
      if (this.telegramManagerPasteBuffer !== null) {
        const endIdx = text.indexOf('\x1b[201~', i)
        if (endIdx < 0) {
          this.telegramManagerPasteBuffer += text.slice(i)
          break
        }
        this.telegramManagerPasteBuffer += text.slice(i, endIdx)
        const pasted = this.telegramManagerPasteBuffer
        this.telegramManagerPasteBuffer = null
        i = endIdx + 6
        void runKey(`paste:${pasted}`)
        continue
      }
      const remainder = text.slice(i)
      if (remainder.startsWith('\x1b[200~')) {
        this.telegramManagerPasteBuffer = ''
        i += 6
        continue
      }
      if (remainder.startsWith(`${CSI}A`)) { void runKey('up'); i += 3; continue }
      if (remainder.startsWith(`${CSI}B`)) { void runKey('down'); i += 3; continue }
      if (remainder.startsWith(`${CSI}C`)) { void runKey('right'); i += 3; continue }
      if (remainder.startsWith(`${CSI}D`)) { void runKey('left'); i += 3; continue }
      if (/^\x1b\[[0-9;?]*$/.test(remainder)) {
        this.telegramManagerInputBuffer = remainder
        break
      }
      const ch = text[i]!
      if (ch === '\x1b') {
        if (remainder === '\x1b') {
          this.telegramManagerEscape = '\x1b'
          if (this.telegramManagerEscapeTimer) clearTimeout(this.telegramManagerEscapeTimer)
          this.telegramManagerEscapeTimer = setTimeout(() => {
            if (this.telegramManagerEscape === '\x1b') {
              this.telegramManagerEscape = ''
              void runKey('escape')
            }
          }, 120)
          i++
          continue
        }
        i++
        continue
      }
      if (this.telegramManagerEscape) {
        this.telegramManagerEscape = ''
        if (this.telegramManagerEscapeTimer) { clearTimeout(this.telegramManagerEscapeTimer); this.telegramManagerEscapeTimer = undefined }
      }
      if (ch === '\x03') { void runKey('ctrl+c'); i++; continue }
      if (ch === '\x12') { void runKey('ctrl+r'); i++; continue }
      if (ch === '\x15') { void runKey('ctrl+u'); i++; continue }
      if (ch === '\t') { void runKey('tab'); i++; continue }
      if (ch === '\r' || ch === '\n') { void runKey('enter'); i++; continue }
      if (ch === '\x7f' || ch === '\b') { void runKey('backspace'); i++; continue }
      void runKey(ch)
      i++
    }
  }

  private onPluginManagerData = (chunk: string | Uint8Array) => {
    const manager = this.pluginManager
    if (!manager) return
    const decoded = typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)
    const text = this.pluginManagerInputBuffer + decoded
    this.pluginManagerInputBuffer = ''
    let i = 0

    const runKey = async (key: string) => {
      const result = await manager.handleKey(key)
      if (this.pluginManager !== manager) return
      if (result === 'close') this.closePluginManager()
      this.scheduleRender()
    }

    while (i < text.length) {
      const remainder = text.slice(i)

      // SGR mouse sequences are frequently split across Node stream chunks.
      // Keep the incomplete sequence buffered instead of feeding its digits to
      // the manager, which could accidentally switch sections (e.g. `2`).
      if (remainder.startsWith('\x1b[<')) {
        const match = remainder.match(/^\x1b\[<(\d+);(\d+);(\d+)([mM])/ )
        if (match) {
          const code = Number(match[1]); const row = Number(match[3]); const final = match[4]
          if (final === 'M') {
            const button = code === 64 || code === 65 ? code : code & 3
            void manager.mouseClick(row, button).then(result => { if (result === 'close') this.closePluginManager(); this.scheduleRender() })
          } else if (code === 64 || code === 65) {
            void manager.mouseClick(0, code).then(() => this.scheduleRender())
          }
          i += match[0].length
          continue
        }
        if (/^\x1b\[<[0-9;]*$/.test(remainder)) {
          this.pluginManagerInputBuffer = remainder
          break
        }
      }

      // Legacy X10 mouse packets are exactly 6 bytes. Buffer incomplete packets.
      if (remainder.startsWith('\x1b[M')) {
        if (remainder.length < 6) {
          this.pluginManagerInputBuffer = remainder
          break
        }
        const code = (remainder.charCodeAt(3) || 32) - 32
        const row = (remainder.charCodeAt(5) || 32) - 32
        if (code === 64 || code === 65) void manager.mouseClick(row, code).then(() => this.scheduleRender())
        else if ((code & 3) === 0) void manager.mouseClick(row, 0).then(result => { if (result === 'close') this.closePluginManager(); this.scheduleRender() })
        i += 6
        continue
      }

      if (remainder.startsWith(`${CSI}A`)) { void runKey('up'); i += 3; continue }
      if (remainder.startsWith(`${CSI}B`)) { void runKey('down'); i += 3; continue }
      if (remainder.startsWith(`${CSI}C`)) { void runKey('right'); i += 3; continue }
      if (remainder.startsWith(`${CSI}D`)) { void runKey('left'); i += 3; continue }
      if (remainder.startsWith(`${CSI}H`)) { void runKey('home'); i += 3; continue }
      if (remainder.startsWith(`${CSI}F`)) { void runKey('end'); i += 3; continue }
      if (remainder.startsWith(`${CSI}Z`)) { void runKey('shift-tab'); i += 3; continue }
      if (remainder.startsWith(`${CSI}5~`)) { void runKey('pageup'); i += 4; continue }
      if (remainder.startsWith(`${CSI}6~`)) { void runKey('pagedown'); i += 4; continue }

      // Buffer a split CSI prefix for arrow/page sequences.
      if (/^\x1b\[[0-9;?]*$/.test(remainder)) {
        this.pluginManagerInputBuffer = remainder
        break
      }

      const ch = text[i]!
      if (ch === '\x1b') {
        if (remainder === '\x1b') {
          this.pluginManagerEscape = '\x1b'
          if (this.pluginManagerEscapeTimer) clearTimeout(this.pluginManagerEscapeTimer)
          this.pluginManagerEscapeTimer = setTimeout(() => {
            if (this.pluginManagerEscape === '\x1b') {
              this.pluginManagerEscape = ''
              void runKey('escape')
            }
          }, 180)
          i++
          continue
        }
        i++
        continue
      }
      if (this.pluginManagerEscape) {
        this.pluginManagerEscape = ''
        if (this.pluginManagerEscapeTimer) { clearTimeout(this.pluginManagerEscapeTimer); this.pluginManagerEscapeTimer = undefined }
        i++
        continue
      }
      if (ch === '\x03') { this.closePluginManager('Plugin manager cancelled.'); i++; continue }
      if (ch === '\x7f' || ch === '\b') { void runKey('backspace'); i++; continue }
      if (ch === '\t') { void runKey('tab'); i++; continue }
      if (ch === '\r' || ch === '\n') { void runKey('enter'); i++; continue }
      if (ch === ' ') { void runKey(' '); i++; continue }
      if (ch.length === 1) { void runKey(ch); i++; continue }
      i++
    }
  }

  private closeProviderManager(message?: string) {
    const pending = this.providerManager
    if (!pending) return
    this.inputStream.off('data', this.onProviderManagerData)
    if (this.providerManagerEscapeTimer) { clearTimeout(this.providerManagerEscapeTimer); this.providerManagerEscapeTimer = undefined }
    this.providerManager = null
    this.providerManagerEscape = ''
    if (this.inputStream.isTTY) {
      this.inputStream.setRawMode?.(false)
      this.inputStream.pause?.()
    }
    this.promptFocused = !this.turnActive
    if (message) this.system(message)
    pending.resolve(message)
    this.scheduleRender()
  }

  private cancelProviderManager() {
    if (this.providerManager) this.closeProviderManager()
  }

  private providerPickerFilteredItems(): ProviderPickerItem[] {
    const pending = this.providerManager
    if (!pending) return []
    const all = buildProviderPickerItems(pending.profiles, pending.activeName, listProviderDescriptors())
    return filterProviderPickerItems(all, pending.query)
  }

  private async refreshProviderManager() {
    const pending = this.providerManager
    if (!pending) return
    try {
      const snapshot = await pending.callbacks.refresh()
      if (!this.providerManager) return
      pending.profiles = [...snapshot.profiles]
      pending.activeName = snapshot.activeName
      const items = this.providerPickerFilteredItems()
      pending.selected = Math.min(pending.selected, Math.max(0, items.length - 1))
      pending.error = undefined
      this.scheduleRender()
    } catch (error) {
      pending.error = error instanceof Error ? error.message : String(error)
      this.scheduleRender()
    }
  }

  private providerFormFields(): ProviderManagerField[] {
    const provider = this.providerManager?.formFields.provider
    if (provider === 'cloudflare-ai-gateway') {
      return ['name', 'provider', 'model', 'accountId', 'gatewayId', 'baseUrl', 'apiKey', 'headers']
    }
    if (isCloudflareProviderId(provider)) {
      return ['name', 'provider', 'model', 'accountId', 'baseUrl', 'apiKey', 'headers']
    }
    return ['name', 'provider', 'model', 'baseUrl', 'apiKey', 'headers']
  }

  private providerTypeOptions() {
    return listProviderDescriptors().map(descriptor => descriptor.id)
  }

  private providerFormValue(field: ProviderManagerField) {
    if (!this.providerManager) return ''
    if (field === 'headers') return this.providerManager.formFields.headersText ?? ''
    return String(this.providerManager.formFields[field] ?? '')
  }

  private providerDefaultBaseUrl(provider: string) {
    return getProviderDescriptor(provider)?.defaultBaseUrl || ''
  }

  private setProviderFormValue(field: ProviderManagerField, value: string, cursor = value.length) {
    const pending = this.providerManager
    if (!pending) return
    if (field === 'headers') pending.formFields.headersText = value
    else pending.formFields[field] = value
    pending.formCursors[field] = Math.max(0, Math.min(cursor, Array.from(value).length))
    if ((field === 'accountId' || field === 'gatewayId') && isCloudflareProviderId(pending.formFields.provider)) {
      const nextUrl = buildCloudflareBaseUrl(
        pending.formFields.provider,
        pending.formFields.accountId,
        pending.formFields.gatewayId,
        pending.formFields.baseUrl,
      )
      pending.formFields.baseUrl = nextUrl
      pending.formCursors.baseUrl = nextUrl.length
    }
  }

  private selectProviderType(delta: number) {
    const pending = this.providerManager
    if (!pending) return
    const options = this.providerTypeOptions()
    const current = Math.max(0, options.indexOf(pending.formFields.provider))
    const next = options[(current + delta + options.length) % options.length]!
    const oldDefault = this.providerDefaultBaseUrl(pending.formFields.provider)
    pending.formFields.provider = next
    pending.formFields.descriptorId = next
    pending.formCursors.provider = 0
    if (isCloudflareProviderId(next)) {
      const cf = extractCloudflareIdsFromBaseUrl(pending.formFields.baseUrl, next)
      const acc = pending.formFields.accountId || cf.accountId || (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim()
      const gw = pending.formFields.gatewayId || cf.gatewayId || (process.env.CLOUDFLARE_GATEWAY_ID || '').trim()
      pending.formFields.accountId = acc
      pending.formFields.gatewayId = gw
      pending.formCursors.accountId = acc.length
      pending.formCursors.gatewayId = gw.length
      pending.formFields.baseUrl = buildCloudflareBaseUrl(next, acc, gw)
      pending.formCursors.baseUrl = pending.formFields.baseUrl.length
    } else if (!pending.formFields.baseUrl || pending.formFields.baseUrl === oldDefault) {
      pending.formFields.baseUrl = this.providerDefaultBaseUrl(next)
      pending.formCursors.baseUrl = pending.formFields.baseUrl.length
    }
    const maxIndex = Math.max(0, this.providerFormFields().length - 1)
    if (pending.formField > maxIndex) pending.formField = maxIndex
    this.scheduleRender()
  }

  private openProviderEditForm(profile: ProviderManagerProfile) {
    const pending = this.providerManager
    if (!pending) return
    const headersText = formatHeadersInput((profile as { headers?: Record<string, string> }).headers)
    const providerId = profile.descriptorId || profile.adapterId || profile.provider
    const cf = extractCloudflareIdsFromBaseUrl(profile.baseUrl, providerId)
    pending.formFields = {
      name: profile.name,
      provider: providerId,
      descriptorId: profile.descriptorId,
      adapterId: profile.adapterId,
      model: profile.model || '',
      accountId: cf.accountId,
      gatewayId: cf.gatewayId,
      baseUrl: profile.baseUrl || '',
      apiKey: '',
      apiKeyEnv: profile.apiKeyEnv,
      headersText,
    }
    pending.formCursors = {
      name: profile.name.length,
      provider: 0,
      model: (profile.model || '').length,
      accountId: cf.accountId.length,
      gatewayId: cf.gatewayId.length,
      baseUrl: (profile.baseUrl || '').length,
      apiKey: 0,
      headers: headersText.length,
    }
    pending.existingName = profile.name
    pending.formField = 0
    pending.error = undefined
    pending.screen = 'form'
    this.scheduleRender()
  }

  private async submitProviderManagerSelection() {
    const pending = this.providerManager
    if (!pending) return
    pending.error = undefined
    try {
      if (pending.screen === 'list') {
        const items = this.providerPickerFilteredItems()
        const item = items[pending.selected]
        if (!item) return
        if (item.kind === 'environment') {
          const message = await pending.callbacks.setActive('__environment__')
          this.closeProviderManager(message || 'Using environment/default provider.')
          return
        }
        if (item.kind === 'profile') {
          const message = await pending.callbacks.setActive(item.name)
          this.closeProviderManager(message || `Active provider: ${item.name}`)
          return
        }
        const draft = buildDraftForDescriptor(item.descriptor, pending.profiles.map(pr => pr.name))
        const isCf = isCloudflareProviderId(draft.provider)
        const cfAccountId = isCf ? (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim() : ''
        const cfGatewayId = draft.provider === 'cloudflare-ai-gateway' ? (process.env.CLOUDFLARE_GATEWAY_ID || '').trim() : ''
        const initialBaseUrl = isCf
          ? buildCloudflareBaseUrl(draft.provider, cfAccountId, cfGatewayId, draft.baseUrl)
          : draft.baseUrl
        pending.formFields = { ...draft, baseUrl: initialBaseUrl, accountId: cfAccountId, gatewayId: cfGatewayId, headersText: '' }
        pending.formCursors = {
          name: draft.name.length,
          provider: 0,
          model: draft.model.length,
          accountId: cfAccountId.length,
          gatewayId: cfGatewayId.length,
          baseUrl: initialBaseUrl.length,
          apiKey: 0,
          headers: 0,
        }
        pending.existingName = undefined
        pending.formField = isCf && !cfAccountId ? 3 : (initialBaseUrl && !initialBaseUrl.includes('{') && !initialBaseUrl.includes('YOUR_') ? 2 : 3)
        pending.screen = 'form'
        this.scheduleRender()
        return
      }

      if (pending.screen === 'confirm-remove') {
        if (pending.selected === 0) {
          const name = pending.removeName
          if (!name) return
          const message = await pending.callbacks.remove(name)
          await this.refreshProviderManager()
          pending.message = message || `Removed provider: ${name}`
          pending.screen = 'list'
          pending.selected = 0
          pending.removeName = undefined
          this.scheduleRender()
        } else {
          pending.screen = 'list'
          pending.removeName = undefined
          this.scheduleRender()
        }
        return
      }

      if (pending.screen === 'form') {
        let rawBaseUrl = pending.formFields.baseUrl
        if (isCloudflareProviderId(pending.formFields.provider)) {
          const acc = (pending.formFields.accountId || '').trim()
          const gw = (pending.formFields.gatewayId || '').trim()
          if (acc) {
            rawBaseUrl = buildCloudflareBaseUrl(pending.formFields.provider, acc, gw, rawBaseUrl)
          }
          if (rawBaseUrl.includes('YOUR_ACCOUNT_ID')) {
            throw new Error('Cloudflare Account ID is required.')
          }
          if (pending.formFields.provider === 'cloudflare-ai-gateway' && rawBaseUrl.includes('YOUR_GATEWAY_ID')) {
            throw new Error('Cloudflare Gateway ID is required.')
          }
        }
        const expandedBaseUrl = expandBaseUrlInput(rawBaseUrl, pending.formFields.provider)
        if (!pending.formFields.name.trim()) throw new Error('Provider name is required.')
        if (!pending.formFields.model.trim()) throw new Error('Model is required.')
        if (!expandedBaseUrl) throw new Error('Base URL is required.')
        const parsedHeaders = parseHeadersInput(pending.formFields.headersText || '')
        const { headersText: _ignored, accountId: _acc, gatewayId: _gw, ...restDraft } = pending.formFields
        const finalDraft: ProviderProfileDraft = {
          ...restDraft,
          baseUrl: expandedBaseUrl,
          ...(parsedHeaders ? { headers: parsedHeaders } : {}),
        }
        const isNew = !pending.existingName
        const message = await pending.callbacks.save(finalDraft, pending.existingName)
        if (isNew) {
          await pending.callbacks.setActive(finalDraft.name)
          this.closeProviderManager(message || `Connected and activated ${finalDraft.name} (${finalDraft.model}).`)
          return
        }
        await this.refreshProviderManager()
        pending.message = message || `Saved provider: ${finalDraft.name}`
        pending.screen = 'list'
        pending.selected = 0
        pending.formField = 0
        pending.existingName = undefined
        this.scheduleRender()
      }
    } catch (error) {
      pending.error = error instanceof Error ? error.message : String(error)
      this.scheduleRender()
    }
  }

  private onProviderManagerData = (chunk: string | Uint8Array) => {
    const pending = this.providerManager
    if (!pending) return
    const text = typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)
    for (const ch of text) {
      if (!this.providerManager) return
      if (this.providerManagerEscape) {
        if (this.providerManagerEscapeTimer) { clearTimeout(this.providerManagerEscapeTimer); this.providerManagerEscapeTimer = undefined }
        this.providerManagerEscape += ch
        const seq = this.providerManagerEscape
        if (seq === `${CSI}A`) { this.providerManagerMove(-1); this.providerManagerEscape = ''; continue }
        if (seq === `${CSI}B`) { this.providerManagerMove(1); this.providerManagerEscape = ''; continue }
        if (seq === `${CSI}5~`) { this.providerManagerMove(-8); this.providerManagerEscape = ''; continue }
        if (seq === `${CSI}6~`) { this.providerManagerMove(8); this.providerManagerEscape = ''; continue }
        if (seq === `${CSI}C`) {
          if (this.providerManager?.screen === 'form') {
            const field = this.providerFormFields()[pending.formField]!
            if (field === 'provider') this.selectProviderType(1)
            else {
              const length = Array.from(this.providerFormValue(field)).length
              pending.formCursors[field] = Math.min(length, (pending.formCursors[field] ?? length) + 1)
              this.scheduleRender()
            }
          }
          this.providerManagerEscape = ''
          continue
        }
        if (seq === `${CSI}D`) {
          if (this.providerManager?.screen === 'form') {
            const field = this.providerFormFields()[pending.formField]!
            if (field === 'provider') this.selectProviderType(-1)
            else {
              pending.formCursors[field] = Math.max(0, (pending.formCursors[field] ?? 0) - 1)
              this.scheduleRender()
            }
          }
          this.providerManagerEscape = ''
          continue
        }
        if (seq === `${CSI}H`) {
          if (this.providerManager?.screen === 'form') {
            const field = this.providerFormFields()[pending.formField]!
            pending.formCursors[field] = 0
            this.scheduleRender()
          }
          this.providerManagerEscape = ''
          continue
        }
        if (seq === `${CSI}F`) {
          if (this.providerManager?.screen === 'form') {
            const field = this.providerFormFields()[pending.formField]!
            pending.formCursors[field] = Array.from(this.providerFormValue(field)).length
            this.scheduleRender()
          }
          this.providerManagerEscape = ''
          continue
        }
        if (seq === `${CSI}3~`) {
          if (this.providerManager?.screen === 'form') {
            const field = this.providerFormFields()[pending.formField]!
            if (field !== 'provider') {
              const chars = Array.from(this.providerFormValue(field))
              const cursor = pending.formCursors[field] ?? chars.length
              if (cursor < chars.length) {
                chars.splice(cursor, 1)
                this.setProviderFormValue(field, chars.join(''), cursor)
              }
              this.scheduleRender()
            }
          }
          this.providerManagerEscape = ''
          continue
        }
        if (seq.length > 10) this.providerManagerEscape = ''
        continue
      }
      if (ch === '\x1b') {
        this.providerManagerEscape = '\x1b'
        this.providerManagerEscapeTimer = setTimeout(() => { if (this.providerManagerEscape === '\x1b') { this.providerManagerEscape=''; this.providerManagerBack() } }, 70)
        continue
      }
      if (ch === '\x03') { this.cancelProviderManager(); return }
      if (ch === '\x05' && pending.screen === 'list') {
        const item = this.providerPickerFilteredItems()[pending.selected]
        if (item?.kind === 'profile') this.openProviderEditForm(item.profile)
        continue
      }
      if (ch === '\x04' && pending.screen === 'list') {
        const item = this.providerPickerFilteredItems()[pending.selected]
        if (item?.kind === 'profile') {
          pending.removeName = item.name
          pending.selected = 0
          pending.screen = 'confirm-remove'
          this.scheduleRender()
        }
        continue
      }
      if (ch === '\x15') {
        if (pending.screen === 'list') {
          pending.query = ''
          pending.selected = 0
          this.scheduleRender()
        } else if (pending.screen === 'form') {
          const field = this.providerFormFields()[pending.formField]!
          if (field !== 'provider') {
            this.setProviderFormValue(field, '', 0)
            this.scheduleRender()
          }
        }
        continue
      }
      if (ch === '\t') { this.providerManagerMove(1); continue }
      if (ch === '\x7f' || ch === '\b') {
        if (pending.screen === 'list') {
          if (pending.query) {
            const chars = Array.from(pending.query)
            chars.pop()
            pending.query = chars.join('')
            pending.selected = 0
            this.scheduleRender()
          }
        } else if (pending.screen === 'form') {
          const field = this.providerFormFields()[pending.formField]!
          if (field !== 'provider') {
            const current = this.providerFormValue(field)
            const chars = Array.from(current)
            const cursor = pending.formCursors[field] ?? chars.length
            if (cursor > 0) {
              chars.splice(cursor - 1, 1)
              this.setProviderFormValue(field, chars.join(''), cursor - 1)
            }
          }
          this.scheduleRender()
        }
        continue
      }
      if (ch === '\r' || ch === '\n') {
        if (pending.screen === 'form') {
          const fields = this.providerFormFields()
          if (pending.formField < fields.length - 1) {
            pending.formField++
            const nextField = fields[pending.formField]!
            pending.formCursors[nextField] = Array.from(this.providerFormValue(nextField)).length
            pending.error = undefined
            this.scheduleRender()
          } else {
            void this.submitProviderManagerSelection()
          }
        } else {
          void this.submitProviderManagerSelection()
        }
        continue
      }
      if (pending.screen === 'list') {
        if (ch >= ' ' && widthOf(ch) > 0) {
          pending.query += ch
          pending.selected = 0
          pending.error = undefined
          this.scheduleRender()
        }
        continue
      }
      if (pending.screen === 'confirm-remove') {
        if (ch === '1' || ch === 'y' || ch === 'Y') { pending.selected = 0; void this.submitProviderManagerSelection(); continue }
        if (ch === '2' || ch === 'n' || ch === 'N') { pending.selected = 1; void this.submitProviderManagerSelection(); continue }
        continue
      }
      if (pending.screen === 'form') {
        const field = this.providerFormFields()[pending.formField]!
        if (field !== 'provider' && ch >= ' ' && widthOf(ch) > 0) {
          const chars = Array.from(this.providerFormValue(field))
          const cursor = pending.formCursors[field] ?? chars.length
          chars.splice(cursor, 0, ch)
          this.setProviderFormValue(field, chars.join(''), cursor + 1)
          this.scheduleRender()
        }
      }
    }
  }

  private providerManagerMove(delta: number) {
    const pending = this.providerManager
    if (!pending) return
    if (pending.screen === 'form') {
      const count = this.providerFormFields().length
      pending.formField = (pending.formField + delta + count) % count
    } else if (pending.screen === 'confirm-remove') {
      pending.selected = (pending.selected + delta + 2) % 2
    } else {
      const items = this.providerPickerFilteredItems()
      if (items.length > 0) pending.selected = (pending.selected + delta + items.length) % items.length
    }
    pending.error = undefined
    this.scheduleRender()
  }

  private providerManagerBack() {
    const pending = this.providerManager
    if (!pending) return
    if (pending.screen === 'list') {
      if (pending.query) {
        pending.query = ''
        pending.selected = 0
        this.scheduleRender()
        return
      }
      this.closeProviderManager()
      return
    }
    pending.screen = 'list'
    pending.error = undefined
    pending.removeName = undefined
    this.scheduleRender()
  }

  async requestRemotePermission(request: {
    requestId: string
    sessionId: string
    tool: string
    toolCallId?: string
    action: string
    resources: string[]
    signal?: AbortSignal
  }): Promise<PermissionChoice> {
    const summary = [
      `Action: ${request.action}`,
      ...(request.resources.length ? request.resources.map(resource => `Resource: ${resource}`) : ['Resources: not specified']),
      'Tool arguments are not included in the shared permission summary.',
    ].join('\n')
    const tool = {
      name: request.tool,
      description: 'Permission request received from the shared daemon runtime.',
      schema: { type: 'object', properties: {} },
      risk: request.action === 'shell' ? 'shell' : 'write',
    } as PermissionRequest['tool']
    return this.requestPermission({
      requestId: request.requestId,
      sessionId: request.sessionId,
      tool,
      args: {},
      toolCallId: request.toolCallId,
      action: request.action as PermissionRequest['action'],
      resources: request.resources,
      signal: request.signal,
      remoteSummary: summary,
      skipPreview: true,
    } as PermissionRequest)
  }

  async requestPermission(request: PermissionRequest): Promise<PermissionChoice> {
    if (!this.active || !this.inputStream.isTTY) return 'deny'
    this.closeInspector(false)
    if (this.permission) this.cancelPermission('deny')
    const extendedRequest = request as PermissionRequest & { skipPreview?: boolean }
    const preview = extendedRequest.skipPreview ? undefined : await previewToolDiff(this.options.cwd, request.tool.name, request.args)
    return await new Promise<PermissionChoice>((resolve, reject) => {
      const pending: PendingPermission = {
        request,
        preview: preview || undefined,
        resolve,
        reject,
        selected: new SelectModel<PermissionChoice>([
          { value: 'once', label: 'Allow once', key: '1' },
          { value: 'always', label: 'Always allow', key: '2' },
          { value: 'deny', label: 'Reject', key: '3' },
        ]),
      }
      pending.abort = () => this.resolvePermission('deny')
      this.permission = pending
      this.promptFocused = false
      this.setActivity('permission', 'permission required')
      const toolCallId = (request as PermissionRequest & { toolCallId?: string }).toolCallId
      const activeTool = toolCallId
        ? this.entries.find(entry => entry.kind === 'tool' && entry.callId === toolCallId) as Entry & { kind: 'tool' } | undefined
        : this.activeTool
      if (activeTool && activeTool.name === request.tool.name) {
        activeTool.waiting = true
        activeTool.running = false
        this.bumpEntry(activeTool)
      }
      // The approval row itself is the status indicator. Keeping a second
      // 'awaiting permission' body line wastes scarce terminal height.
      this.status = ''
      this.statusTone = 'warn'
      this.permissionEscape = ''
      const signal = request.signal
      if (signal) {
        if (signal.aborted) return this.resolvePermission('deny')
        signal.addEventListener('abort', pending.abort, { once: true })
      }
      this.inputStream.on('data', this.onPermissionData)
      this.render()
    })
  }

  private resolvePermission(choice: PermissionChoice) {
    const pending = this.permission
    if (!pending) return
    const signal = pending.request.signal
    if (signal && pending.abort) signal.removeEventListener('abort', pending.abort)
    this.inputStream.off('data', this.onPermissionData)
    this.permission = null
    this.permissionEscape = ''
    const requestCallId = (pending.request as PermissionRequest & { toolCallId?: string }).toolCallId
    const permissionTool = requestCallId
      ? this.entries.find(entry => entry.kind === 'tool' && entry.callId === requestCallId) as Entry & { kind: 'tool' } | undefined
      : this.activeTool
    if (permissionTool) {
      if (choice === 'once' || choice === 'always') {
        permissionTool.waiting = false
        permissionTool.running = true
        this.bumpEntry(permissionTool)
        this.activeTool = permissionTool
        this.status = `running ${permissionTool.name}…`
        this.setActivity('tool', `running ${permissionTool.name}`)
        this.statusTone = 'dim'
      } else {
        permissionTool.waiting = false
        permissionTool.running = false
        this.bumpEntry(permissionTool)
        this.activeTool = [...this.entries].reverse().find(entry => entry.kind === 'tool' && (entry.running || entry.waiting)) as Entry & { kind: 'tool' } | undefined || null
        this.activeTools = this.entries.filter(entry => entry.kind === 'tool' && (entry.running || entry.waiting)).length
        this.status = `permission denied for ${permissionTool.name}`
        this.statusTone = 'warn'
      }
    }
    if (this.permissionEscapeTimer) { clearTimeout(this.permissionEscapeTimer); this.permissionEscapeTimer = undefined }
    pending.resolve(choice)
    this.promptFocused = !this.turnActive
    this.scheduleRender()
  }

  private cancelPermission(choice: PermissionChoice) { if (this.permission) this.resolvePermission(choice) }

  private onTurnInput = (chunk: string | Uint8Array) => {
    if (!this.turnAbort || this.permission || this.question) return
    const text = typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)
    let i = 0

    while (i < text.length) {
      const ch = text[i]!
      if (ch === '\x03') {
        this.interruptTurn()
        i++
        continue
      }

      if (ch === '\x05') {
        this.openReasoningView()
        i++
        continue
      }

      if (ch === '\x0f') {
        this.openLatestToolDetails()
        i++
        continue
      }

      // ESC is meaningful only when it is actually a standalone interrupt.
      // Mouse clicks, wheel events, cursor keys and other terminal controls are
      // all ESC-prefixed, so they must be recognized before considering ESC an
      // interrupt. In particular, SGR mouse reports may arrive split across
      // multiple stdin chunks on mobile terminals.
      if (ch === '\x1b') {
        // A second bare Escape can arrive in the same read() call before the
        // standalone-Escape timer fires. Treat the first press as an interrupt
        // instead of accumulating an unrecognized ESC ESC sequence forever.
        if (this.turnEscape === '\x1b') {
          if (this.turnEscapeTimer) { clearTimeout(this.turnEscapeTimer); this.turnEscapeTimer = undefined }
          this.turnEscape = ''
          this.interruptTurn()
          i++
          continue
        }
        const remainder = text.slice(i)
        if (remainder.startsWith('\x1b[<')) {
          const match = remainder.match(/^\x1b\[<(\d+);(\d+);(\d+)([mM])/)
          if (match) {
            const code = Number(match[1])
            const event: PromptMouseEvent = { button: code, column: Math.max(0, Number(match[2]) - 1), row: Math.max(0, Number(match[3]) - 1), action: match[4] === 'm' ? 'release' : 'press', protocol: 'sgr' }
            if (code === 64) this.scroll(3)
            else if (code === 65) this.scroll(-3)
            else void this.handleMouse(event)
            i += match[0].length
            continue
          }
          this.turnEscape += remainder
          i = text.length
          continue
        }

        if (remainder.startsWith('\x1b[M')) {
          // Legacy X10 mouse format: ESC [ M Cb Cx Cy. We only need the
          // wheel buttons here. Clicks are intentionally ignored.
          if (remainder.length >= 6) {
            const code = (remainder.charCodeAt(3) || 32) - 32
            const event: PromptMouseEvent = { button: code, column: Math.max(0, (remainder.charCodeAt(4) || 32) - 33), row: Math.max(0, (remainder.charCodeAt(5) || 32) - 33), action: 'press', protocol: 'x10' }
            if (code === 64) this.scroll(3)
            else if (code === 65) this.scroll(-3)
            else void this.handleMouse(event)
            i += 6
            continue
          }
          this.turnEscape += remainder
          i = text.length
          continue
        }

        if (remainder.startsWith('\x1b[')) {
          const match = remainder.match(/^\x1b\[[0-9;?]*[A-Za-z~]/)
          if (match) {
            const seq = match[0]
            if (seq === `${CSI}5~`) this.scroll(5)
            else if (seq === `${CSI}6~`) this.scroll(-5)
            // All other CSI sequences are navigation/mouse/control input and
            // must not interrupt a running model turn.
            i += seq.length
            continue
          }
          this.turnEscape += remainder
          i = text.length
          continue
        }

        // A bare ESC remains an interrupt, but give a split terminal sequence
        // enough time to arrive before treating it as one. 300ms is deliberate
        // for Termux/mobile touch input, where event delivery can be bursty.
        this.turnEscape = '\x1b'
        if (this.turnEscapeTimer) clearTimeout(this.turnEscapeTimer)
        this.turnEscapeTimer = setTimeout(() => {
          if (this.turnEscape === '\x1b') {
            this.turnEscape = ''
            this.interruptTurn()
          }
        }, 300)
        i++
        continue
      }

      // If a previous chunk ended halfway through an ESC sequence, combine
      // the fragments and consume it now using the same parser.
      if (this.turnEscape) {
        this.turnEscape += ch
        const seq = this.turnEscape
        if (/^\x1b\[<(\d+);(\d+);(\d+)[mM]$/.test(seq)) {
          const match = /^\x1b\[<(\d+);(\d+);(\d+)([mM])$/.exec(seq)
          if (match) {
            const code = Number(match[1])
            const event: PromptMouseEvent = { button: code, column: Math.max(0, Number(match[2]) - 1), row: Math.max(0, Number(match[3]) - 1), action: match[4] === 'm' ? 'release' : 'press', protocol: 'sgr' }
            if (code === 64) this.scroll(3)
            else if (code === 65) this.scroll(-3)
            else void this.handleMouse(event)
          }
          this.turnEscape = ''
          if (this.turnEscapeTimer) { clearTimeout(this.turnEscapeTimer); this.turnEscapeTimer = undefined }
          i++
          continue
        }
        if (/^\x1b\[[0-9;?]*[A-Za-z~]$/.test(seq)) {
          this.turnEscape = ''
          if (this.turnEscapeTimer) { clearTimeout(this.turnEscapeTimer); this.turnEscapeTimer = undefined }
          i++
          continue
        }
        if (seq.length > 64) this.turnEscape = ''
        i++
        continue
      }

      i++
      // Normal text and touch-generated bytes are ignored while the agent owns
      // the turn. Only explicit Ctrl+C and Ctrl+E above have meaning here.
    }
  }

  private onPermissionData = (chunk: string | Uint8Array) => {
    if (!this.permission) return
    const text = typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)
    for (const ch of text) {
      if (this.permissionEscape) {
        if (this.permissionEscapeTimer) { clearTimeout(this.permissionEscapeTimer); this.permissionEscapeTimer = undefined }
        this.permissionEscape += ch
        if (this.permissionEscape === `${CSI}A`) { this.movePermission(-1); this.permissionEscape = ''; continue }
        if (this.permissionEscape === `${CSI}B`) { this.movePermission(1); this.permissionEscape = ''; continue }
        if (this.permissionEscape === `${CSI}C` || this.permissionEscape === `${CSI}D`) { this.permissionEscape = ''; continue }
        if (this.permissionEscape.length > 8) this.permissionEscape = ''
        continue
      }
      if (ch === '\x1b') {
        this.permissionEscape = ch
        this.permissionEscapeTimer = setTimeout(() => {
          if (this.permissionEscape === '\x1b') {
            this.permissionEscape = ''
            this.resolvePermission('deny')
          }
        }, 50)
        continue
      }
      if (ch === '\x03') { this.resolvePermission('deny'); continue }
      const key = ch === '\r' || ch === '\n' ? 'enter' : ch.toLowerCase()
      if (ch === 'y') { this.permission.selected.setSelected(0); this.resolvePermission('once'); continue }
      if (ch === 'a') { this.permission.selected.setSelected(1); this.resolvePermission('always'); continue }
      if (ch === 'n' || ch === 'd') { this.permission.selected.setSelected(2); this.resolvePermission('deny'); continue }
      const action = this.permission.selected.handleKey(key)
      if (action?.type === 'submit') { this.resolvePermission(action.value); continue }
      if (action?.type === 'move') { this.scheduleRender(); continue }
    }
  }

  async requestQuestion(questions: QuestionPrompt[], signal?: AbortSignal): Promise<QuestionResponse> {
    if (!this.active || !this.inputStream.isTTY) return { status: 'cancelled', answers: [] }
    this.closeInspector(false)
    if (this.permission) this.resolvePermission('deny')
    if (this.question) this.finishQuestion({ status: 'rejected', answers: [] })
    const normalized = questions.map((q, i) => ({
      id: q.id || `q_${i + 1}`,
      question: String(q.question || `Question ${i + 1}`),
      header: String(q.header || `Q${i + 1}`).slice(0, 30),
      options: Array.isArray(q.options) ? q.options.map((o:any) => ({ label: String(o?.label || ''), description: o?.description ? String(o.description) : undefined })).filter((o:any) => o.label) : [],
      multi: Boolean(q.multiple ?? q.multi),
      multiple: Boolean(q.multiple ?? q.multi),
      custom: q.custom !== false,
    }))
    if (!normalized.length) return { status: 'cancelled', answers: [] }
    return await new Promise<QuestionResponse>((resolve) => {
      const pending: PendingQuestion = { questions: normalized, index: 0, selections: normalized.map(() => []), selected: 0, custom: '', editingCustom: false, resolve, signal, abort: () => this.finishQuestion({ status: 'cancelled', answers: [] }) }
      this.question = pending
      this.promptFocused = false
      this.setActivity('question', 'question required')
      this.status = ''
      if (signal) {
        if (signal.aborted) return this.finishQuestion({ status: 'cancelled', answers: [] })
        signal.addEventListener('abort', pending.abort, { once: true })
      }
      this.inputStream.on('data', this.onQuestionData)
      this.render()
    })
  }

  private questionOptions() {
    if (!this.question) return []
    const q = this.question.questions[this.question.index]!
    return [...(q.options || []), ...(q.custom !== false ? [{ label: 'Type your own answer', description: 'Enter a custom response.' }] : [])]
  }

  private moveQuestion(delta: number) {
    if (!this.question || this.question.editingCustom) return
    const total = this.questionOptions().length
    if (!total) return
    this.question.selected = (this.question.selected + delta + total) % total
    this.scheduleRender()
  }

  private toggleQuestionSelection() {
    const pending = this.question
    if (!pending) return
    const q = pending.questions[pending.index]!
    if (!q.multi) return
    const options = this.questionOptions()
    const choice = options[pending.selected]?.label || ''
    const customChoice = q.custom !== false && pending.selected === options.length - 1
    if (!choice || customChoice) return
    const set = pending.selections[pending.index] || []
    const at = set.indexOf(choice)
    if (at >= 0) set.splice(at, 1)
    else set.push(choice)
    pending.selections[pending.index] = set
    this.scheduleRender()
  }

  private acceptQuestionSelection() {
    const pending = this.question
    if (!pending) return
    const q = pending.questions[pending.index]!
    const options = this.questionOptions()
    const choice = options[pending.selected]?.label || ''
    const customChoice = q.custom !== false && pending.selected === options.length - 1
    if (customChoice) {
      pending.editingCustom = true
      this.scheduleRender()
      return
    }
    if (!choice) return
    if (q.multi) {
      if (!(pending.selections[pending.index] || []).length) pending.selections[pending.index] = [choice]
      this.advanceQuestion()
      return
    }
    pending.selections[pending.index] = [choice]
    this.advanceQuestion()
  }

  private advanceQuestion() {
    const pending = this.question
    if (!pending) return
    pending.editingCustom = false
    pending.custom = ''
    if (pending.index >= pending.questions.length - 1) { this.finishQuestion({ status: 'replied', answers: pending.selections.map(x => [...x]) }); return }
    pending.index++
    pending.selected = 0
    this.scheduleRender()
  }

  private finishQuestion(response: QuestionResponse) {
    const pending = this.question
    if (!pending) return
    pending.signal?.removeEventListener('abort', pending.abort)
    this.inputStream.off('data', this.onQuestionData)
    this.question = null
    this.questionEscape = ''
    if (this.questionEscapeTimer) { clearTimeout(this.questionEscapeTimer); this.questionEscapeTimer = undefined }
    this.setActivity(this.activeTool ? 'tool' : 'thinking', this.activeTool ? `running ${this.activeTool.name}` : 'thinking')
    this.promptFocused = !this.turnActive
    pending.resolve(response)
    this.scheduleRender()
  }

  private cancelQuestion() {
    this.finishQuestion({ status: 'rejected', answers: [] })
  }

  private onQuestionData = (chunk: string | Uint8Array) => {
    const pending = this.question
    if (!pending) return
    const text = typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)
    for (const ch of text) {
      if (!this.question) return
      if (this.questionEscape) {
        this.questionEscape += ch
        if (this.questionEscape === `${CSI}A`) { this.moveQuestion(-1); this.questionEscape = ''; if (this.questionEscapeTimer) { clearTimeout(this.questionEscapeTimer); this.questionEscapeTimer = undefined }; continue }
        if (this.questionEscape === `${CSI}B`) { this.moveQuestion(1); this.questionEscape = ''; if (this.questionEscapeTimer) { clearTimeout(this.questionEscapeTimer); this.questionEscapeTimer = undefined }; continue }
        if (this.questionEscape.length > 8) { this.questionEscape = ''; if (this.questionEscapeTimer) { clearTimeout(this.questionEscapeTimer); this.questionEscapeTimer = undefined } }
        continue
      }
      if (ch === '\x1b') {
        this.questionEscape = '\x1b'
        if (this.questionEscapeTimer) clearTimeout(this.questionEscapeTimer)
        this.questionEscapeTimer = setTimeout(() => {
          if (this.questionEscape === '\x1b') { this.questionEscape = ''; this.cancelQuestion() }
        }, 60)
        continue
      }
      if (pending.editingCustom) {
        if (ch === '\r' || ch === '\n') {
          pending.selections[pending.index] = pending.custom.trim() ? [pending.custom.trim()] : []
          this.advanceQuestion()
        } else if (ch === '\x7f' || ch === '\b') pending.custom = Array.from(pending.custom).slice(0, -1).join('')
        else if (ch.length === 1 && widthOf(ch) > 0 && ch >= ' ') pending.custom += ch
        this.scheduleRender(); continue
      }
      if (ch === '\x03') { this.cancelQuestion(); return }
      if (ch === '\r' || ch === '\n') { this.acceptQuestionSelection(); continue }
      if (ch === ' ') { this.toggleQuestionSelection(); continue }
      if (ch === 'j') { this.moveQuestion(1); continue }
      if (ch === 'k') { this.moveQuestion(-1); continue }
      if (ch >= '1' && ch <= '9') { const idx=Number(ch)-1; const total=this.questionOptions().length; if(idx<total) { pending.selected=idx; this.scheduleRender() }; continue }
      const options=this.questionOptions(); const q=pending.questions[pending.index]!
      if (q.custom !== false && pending.selected === options.length - 1 && ch >= ' ') { pending.editingCustom=true; pending.custom += ch }
      this.scheduleRender()
    }
  }

  private movePermission(delta: number) {
    if (!this.permission) return
    this.permission.selected.move(delta)
    this.scheduleRender()
  }

  private confirmPermission() {
    this.resolvePermission(this.permission!.selected.selected.value)
  }

  private hideCursor() {
    this.output.write(`${CSI}?25l`)
  }

  render() {
    this.renderQueued = false
    this.ensureMotionTimer()
    this.renderTimer = undefined
    if (!this.active) return

    const width = Math.max(24, this.output.columns || process.stdout.columns || 80)
    const height = Math.max(10, this.output.rows || process.stdout.rows || 24)
    const sizeChanged = width !== this.lastSize.width || height !== this.lastSize.height
    this.lastSize = { width, height }

    const footerLines = 1
    const completionActive = Boolean(this.completion?.items.length) && !this.inspector && !this.permission && !this.question && !this.providerManager && !this.modelPicker && !this.pluginManager && !this.telegramManager
    const showSplash = this.entries.length === 0 && !this.turnActive && !completionActive
    const inspectorActive = Boolean(this.inspector)
    const modalActive = inspectorActive || Boolean(this.providerManager || this.modelPicker || this.pluginManager || this.telegramManager)
    const showSidebar = !showSplash && !modalActive && width >= 112 && height >= 16
    const sidebarWidth = showSidebar ? Math.min(34, Math.max(28, Math.floor(width * 0.25))) : 0
    const mainWidth = showSidebar ? width - sidebarWidth - 1 : width

    let headerLines = showSplash ? this.header(mainWidth) : this.compactHeader(mainWidth)
    const inputInner = promptTextWidth(mainWidth)
    const preview = layoutTextInput(this.input.value, this.input.cursor, inputInner, mainWidth < 48 ? 3 : 6)
    const inputRows = Math.max(1, Math.min(mainWidth < 48 ? 3 : 6, preview.totalRows))
    const composerMeta = this.composerMeta()
    const composerPreview = renderComposer({
      width: mainWidth,
      inputLines: preview.rows.map(row => row.text),
      inputCursor: { row: preview.cursorRow, column: preview.cursorColumn },
      showCursor: this.promptFocused && !this.permission && !this.question && !this.providerManager && !this.modelPicker && !this.pluginManager && !this.inspector,
      hiddenAbove: preview.hiddenAbove,
      hiddenBelow: preview.hiddenBelow,
      meta: composerMeta,
      theme: this.theme,
      capability: this.colorCapability,
    })
    const composerRows = composerPreview.length
    const queuePreview = !modalActive ? renderQueuePanel({ width: mainWidth, items: this.queueItems, theme: this.theme, capability: this.colorCapability }) : []
    const queueRows = queuePreview.length
    const permissionRows = this.permission ? this.permissionBox(mainWidth).length : 0
    const questionRows = this.question ? this.questionBox(mainWidth).length : 0
    const dockRows = permissionRows + questionRows
    const providerManagerRows = this.providerManager ? this.providerManagerBox(width).length : 0
    const pluginManagerRows = this.pluginManager ? height : 0
    const liveRows = !modalActive && !this.permission && !this.question && this.isLiveActivity() ? 1 : 0
    const statusRows = !modalActive && !this.permission && !this.question && this.status ? 1 : 0
    const completionRows = !modalActive && this.completionFlashUntil > Date.now() ? 1 : 0
    const startupRows = showSplash && !modalActive && this.startupUntil > Date.now() ? 1 : 0
    const todoRows = !modalActive && !showSidebar ? this.todoPanelLines(mainWidth).length : 0
    const explorationPreview = !modalActive ? this.explorationPanelRows(mainWidth, height) : []
    const explorationRows = explorationPreview.length
    const nonMenuRows = composerRows + queueRows + explorationRows + todoRows + dockRows + liveRows + statusRows + completionRows + startupRows
    // Keep the splash banner only when the viewport can still afford the
    // minimum live body. Otherwise the banner pushes the composer/footer
    // below the terminal edge on short mobile sessions (for example 56x20).
    if (showSplash && headerLines.length > 1) {
      const minBodyRows = mainWidth >= 60 ? 1 : 3
      const fits = height - headerLines.length - footerLines - nonMenuRows >= minBodyRows
      if (!fits) headerLines = this.compactHeader(mainWidth)
    }
    const menuBudget = Math.max(1, height - headerLines.length - footerLines - nonMenuRows)
    const menuPreview = !modalActive && this.completion?.items.length ? this.commandMenu(mainWidth, menuBudget) : []
    const menuRows = menuPreview.length
    const bottomRows = this.providerManager ? providerManagerRows
      : this.pluginManager ? pluginManagerRows
      : inspectorActive ? footerLines
      : nonMenuRows + menuRows
    const bodyHeight = Math.max(3, height - headerLines.length - bottomRows - footerLines)

    this.hitTargets.clear()
    let screen: string[] = []
    if (this.inspector) {
      screen = this.renderInspectorScreen(width, height)
    } else if (this.pluginManager || this.providerManager || this.modelPicker) {
      screen = this.renderBlockingModalScreen(width, height)
    } else {
      screen.push(...headerLines)
      if (startupRows) screen.push(this.startupRow(mainWidth))
      if (explorationRows) screen.push(...explorationPreview)
      const body = this.bodyLines(mainWidth)
      const maxScroll = Math.max(0, body.length - bodyHeight)
      this.scrollOffset = clamp(this.scrollOffset, 0, maxScroll)
      const startRow = Math.max(0, body.length - bodyHeight - this.scrollOffset)
      const visible = body.slice(startRow, startRow + bodyHeight)
      while (visible.length < bodyHeight) visible.unshift('')
      const shown = visible.slice(0, bodyHeight)
      if (maxScroll > 0 && shown.length) shown[shown.length - 1] = appendScrollRail(shown[shown.length - 1]!, this.scrollOffset / maxScroll, mainWidth)
      screen.push(...shown)

      if (this.completion?.items.length) {
        const menuTop = screen.length
        screen.push(...menuPreview)
        this.registerCompletionTargets(mainWidth, menuTop, menuBudget)
      }
      if (todoRows) screen.push(...this.todoPanelLines(mainWidth))
      if (this.permission) screen.push(...this.permissionBox(mainWidth))
      else if (this.question) screen.push(...this.questionBox(mainWidth))
      if (!this.permission && !this.question && this.isLiveActivity()) screen.push(this.activityRow(mainWidth))
      if (!this.permission && !this.question && this.status) screen.push(this.statusRow(mainWidth))
      if (completionRows) screen.push(this.completionRow(mainWidth))
      if (queueRows) {
        const queueTop = screen.length
        screen.push(...queuePreview)
        this.registerQueueTargets(mainWidth, queueTop)
      }
      screen.push(...composerPreview)
      const footer = this.footer(mainWidth)
      screen.push(...footer)
      if (this.turnActive && !this.inspector && !this.permission && !this.question) {
        this.hitTargets.register({
          id: 'interrupt',
          x: 0,
          y: Math.max(0, height - footer.length),
          width: Math.max(1, widthOf(' • esc interrupt')),
          height: 1,
          priority: 100,
          allowWhileBusy: true,
          onActivate: () => { this.interruptTurn() },
        })
      }
      if (showSidebar) {
        while (screen.length < height) screen.push('')
        const sidebar = this.renderSidebarRail(sidebarWidth, height)
        const divider = paint('│', { fg: this.theme.border, bg: this.theme.background, capability: this.colorCapability })
        screen = screen.slice(0, height).map((leftRow, idx) => {
          const fittedLeft = padRow(clip(leftRow || '', mainWidth), mainWidth)
          const rightRow = sidebar[idx] ?? paint(' '.repeat(sidebarWidth), { bg: this.theme.panel, capability: this.colorCapability })
          return `${fittedLeft}${divider}${rightRow}`
        })
      }
    }

    const rows = screen.slice(0, height)
    while (rows.length < height) rows.push('')
    const fittedRows = rows.map((row) => padRow(clip(row || '', width), width))

    let out = `${CSI}?2026h`
    if (sizeChanged) {
      out += `${CSI}?25l${CSI}?7l${CSI}H${CSI}2J`
      this.previousFrame = []
    } else {
      out += `${CSI}?25l${CSI}?7l`
    }

    let wroteRows = false
    for (let i = 0; i < fittedRows.length; i++) {
      const next = fittedRows[i]!
      if (!sizeChanged && this.previousFrame[i] === next) continue
      out += `${CSI}${i + 1};1H${CSI}2K${next}${RESET}`
      wroteRows = true
    }

    if (sizeChanged || wroteRows) {
      out += `${CSI}?2026l`
      this.output.write(out)
    }
    this.lastRenderAt = Date.now()
    this.previousFrame = fittedRows
  }

  private renderBlockingModalScreen(width: number, height: number) {
    if (this.pluginManager) return this.renderPluginManagerScreen(width, height)
    if (this.telegramManager) return this.renderTelegramManagerScreen(width, height)
    if (this.modelPicker) return this.renderModelPickerScreen(width, height)
    const pending = this.providerManager!
    const content = this.providerManagerContent(Math.min(86, width - 6), Math.max(8, height - 10))
    const title = pending.screen === 'form'
      ? (pending.existingName ? `Edit provider · ${pending.existingName}` : `Connect ${providerLabel(pending.formFields.provider)}`)
      : pending.screen === 'confirm-remove'
        ? 'Remove provider'
        : 'Connect a provider'
    const activeProfile = pending.activeName ? pending.profiles.find(pr => pr.name === pending.activeName) : undefined
    const subtitle = pending.screen === 'list'
      ? `Active: ${activeProfile ? `${activeProfile.name} (${activeProfile.model || 'unset'})` : 'environment/default'} · ${pending.profiles.length} saved`
      : pending.screen === 'form'
        ? 'Enter advances fields · blank API key keeps existing secret'
        : `Remove saved profile "${pending.removeName || ''}"`
    const footer = pending.screen === 'list'
      ? 'Type to filter · ↑↓ move · Enter select/connect · Ctrl+E edit · Ctrl+D remove · Esc close'
      : pending.screen === 'form'
        ? '↑↓/Tab field · ←→ provider · Ctrl+U clear · Enter next/save · Esc back'
        : '↑↓ select · Enter confirm · Esc cancel'
    return renderDialogFrame({
      width,
      height,
      title,
      subtitle,
      content,
      footer,
      theme: this.theme,
      capability: this.colorCapability,
      tone: pending.screen === 'confirm-remove' ? 'warning' : 'info',
      maxWidth: Math.min(92, width - 2),
      preserveAnsi: true,
    })
  }

  private renderModelPickerScreen(width: number, height: number) {
    const pending = this.modelPicker!
    const inner = Math.min(86, Math.max(24, width - 8))
    const filtered = filterModelCatalogue(pending.models, pending.query)
    const content: string[] = []
    const searchDisplay = pending.query
      ? `${BOLD}${CYAN}Search:${RESET} ${paintCursor(clip(pending.query, inner - 10), Array.from(pending.query).length)}`
      : `${BOLD}${CYAN}Search:${RESET} ${DIM}Type to filter models by ID, family, or capability…${RESET}`
    content.push(searchDisplay)
    if (pending.note) content.push(`${DIM}${clip(pending.note, inner)}${RESET}`)
    content.push('')
    const maxVisible = Math.max(5, Math.min(16, height - 13))
    if (pending.loading && !filtered.length) {
      content.push(`${DIM}Discovering models for ${pending.providerLabel}…${RESET}`)
    } else if (!filtered.length) {
      content.push(`${DIM}No models match "${pending.query}". Press Esc to clear filter or Ctrl+R to refresh.${RESET}`)
    } else {
      let start = Math.max(0, pending.selected - Math.floor(maxVisible / 2))
      if (start + maxVisible > filtered.length) start = Math.max(0, filtered.length - maxVisible)
      const slice = filtered.slice(start, start + maxVisible)
      for (let i = 0; i < slice.length; i++) {
        const idx = start + i
        const entry = slice[i]!
        const selected = idx === pending.selected
        const marker = selected ? `${GREEN}›${RESET}` : ' '
        const activeDot = entry.active ? `${GREEN}●${RESET} ` : '  '
        const ctx = formatContextWindow(entry.contextWindow)
        const caps = entry.capabilities?.length ? entry.capabilities.slice(0, 3).join(',') : ''
        const metaParts = [ctx, caps, entry.source === 'live' ? 'live' : entry.source === 'catalog' ? 'catalog' : ''].filter(Boolean)
        const meta = metaParts.length ? `  ${DIM}${metaParts.join(' · ')}${RESET}` : ''
        const idText = `${selected ? BOLD : ''}${entry.id}${RESET}`
        const rowText = `${marker} ${activeDot}${idText}${meta}`
        content.push(selected ? paintOptionBackground(clip(rowText, inner), this.theme, this.colorCapability) : clip(rowText, inner))
      }
      if (filtered.length > maxVisible) {
        content.push(`${DIM}… showing ${start + 1}-${start + slice.length} of ${filtered.length} models${RESET}`)
      }
    }
    if (pending.error) content.push(`${RED}${clip(pending.error, inner)}${RESET}`)
    return renderDialogFrame({
      width,
      height,
      title: `Select model · ${pending.providerLabel}`,
      subtitle: `${filtered.length} of ${pending.models.length} models · active: ${pending.activeModel || '(unset)'}${pending.loading ? ' · loading…' : ''}`,
      content,
      footer: 'Type to filter · ↑↓ move · Enter select · Ctrl+R refresh · Esc close',
      theme: this.theme,
      capability: this.colorCapability,
      tone: 'info',
      maxWidth: Math.min(92, width - 2),
      preserveAnsi: true,
    })
  }

  private renderInspectorScreen(width: number, height: number) {
    const inspector = this.inspector!
    const dialogMaxWidth = Math.max(24, Math.min(96, width))
    const dialogInnerWidth = Math.max(20, dialogMaxWidth - 4)
    const contentHeight = Math.max(4, height - 7)
    const content: string[] = inspector.kind === 'reasoning'
      ? this.reasoningInspectorLines(dialogInnerWidth, contentHeight, inspector)
      : inspector.kind === 'tool'
        ? this.toolInspectorLines(dialogInnerWidth, inspector, contentHeight)
        : this.diffInspectorLines(dialogInnerWidth, contentHeight, inspector)

    const header = this.inspectorSubtitle(inspector, dialogInnerWidth)
    return renderDialogFrame({
      width,
      height,
      title: this.inspectorTitle(inspector),
      subtitle: header,
      content,
      footer: this.inspectorFooter(inspector, dialogInnerWidth).trim(),
      theme: this.theme,
      capability: this.colorCapability,
      tone: inspector.kind === 'diff' ? 'info' : inspector.kind === 'tool' ? 'normal' : 'info',
      maxWidth: dialogMaxWidth,
      preserveAnsi: true,
    })
  }

  private renderPluginManagerScreen(width: number, height: number) {
    const manager = this.pluginManager!
    const dialogMaxWidth = Math.max(24, Math.min(96, width))
    const innerWidth = Math.max(20, dialogMaxWidth - 4)
    const innerHeight = Math.max(8, height - 7)
    const content = manager.renderDialogContent(innerWidth, innerHeight)
    return renderDialogFrame({
      width,
      height,
      title: content.title,
      subtitle: content.subtitle,
      content: content.lines,
      footer: content.footer,
      theme: this.theme,
      capability: this.colorCapability,
      tone: 'info',
      maxWidth: dialogMaxWidth,
      preserveAnsi: true,
    })
  }

  private renderTelegramManagerScreen(width: number, height: number) {
    const manager = this.telegramManager!
    const dialogMaxWidth = Math.max(24, Math.min(96, width))
    const innerWidth = Math.max(20, dialogMaxWidth - 4)
    const innerHeight = Math.max(8, height - 7)
    const content = manager.renderDialogContent(innerWidth, innerHeight)
    return renderDialogFrame({
      width,
      height,
      title: content.title,
      subtitle: content.subtitle,
      content: content.lines,
      footer: content.footer,
      theme: this.theme,
      capability: this.colorCapability,
      tone: content.tone,
      maxWidth: dialogMaxWidth,
      preserveAnsi: true,
    })
  }

  private inspectorTitle(inspector: InspectorState) {
    if (inspector.kind === 'reasoning') return '◆ Reasoning'
    if (inspector.kind === 'tool') {
      const entry = this.entries[inspector.index]
      return `◆ Tool details${entry?.kind === 'tool' ? ` · ${entry.name}` : ''}`
    }
    return `◆ ${inspector.title}`
  }

  private inspectorSubtitle(inspector: InspectorState, width: number) {
    if (inspector.kind === 'reasoning') return 'Full streamed reasoning · read-only inspector'
    if (inspector.kind === 'tool') {
      const toolCount = this.entries.filter(e => e.kind === 'tool').length
      const pos = this.toolOrdinal(inspector.index)
      return `${pos}/${toolCount} · ↑↓ scroll · ←→ previous/next tool`
    }
    if (!inspector.files.length) return 'No changed files'
    return `${inspector.files.length} file${inspector.files.length === 1 ? '' : 's'} · ${inspector.view === 'list' ? 'select a file' : 'file detail'}`
  }

  private inspectorFooter(inspector: InspectorState, width: number) {
    if (inspector.kind === 'reasoning') return padFooter('↑↓ scroll   PgUp/PgDn page   Esc close', width)
    if (inspector.kind === 'tool') return padFooter('↑↓ scroll   ←→ tool   d diff   Esc close', width)
    return inspector.view === 'list'
      ? padFooter('↑↓ file   Enter open   Esc close', width)
      : padFooter('↑↓ scroll   ←→ file   Esc back', width)
  }

  private sliceInspectorLines(lines: string[], contentHeight: number, inspector: { scroll: number }) {
    const maxWindow = Math.max(1, contentHeight)
    if (lines.length <= maxWindow) {
      inspector.scroll = 0
      return lines
    }
    const maxScroll = Math.max(0, lines.length - maxWindow)
    inspector.scroll = Math.max(0, Math.min(inspector.scroll, maxScroll))
    const hasTop = inspector.scroll > 0
    const bodySlots = Math.max(1, maxWindow - (hasTop ? 1 : 0))
    const hasBottom = inspector.scroll + bodySlots < lines.length
    const finalSlots = Math.max(1, maxWindow - (hasTop ? 1 : 0) - (hasBottom ? 1 : 0))
    const visible = lines.slice(inspector.scroll, inspector.scroll + finalSlots)
    if (hasTop) visible.unshift(`${DIM}  ↑ ${inspector.scroll} more rows${RESET}`)
    if (inspector.scroll + finalSlots < lines.length) {
      visible.push(`${DIM}  ↓ ${lines.length - (inspector.scroll + finalSlots)} more rows${RESET}`)
    }
    return visible
  }

  private reasoningInspectorLines(innerWidth: number, contentHeight: number, inspector: Extract<InspectorState, { kind: 'reasoning' }>) {
    const entry = [...this.entries].reverse().find(e => e.kind === 'assistant' && Boolean(e.reasoning))
    if (!entry || entry.kind !== 'assistant') return [`  ${DIM}No reasoning available.${RESET}`]
    const wrapBudget = Math.max(12, innerWidth - 2)
    const lines: string[] = []
    lines.push(`  ${DIM}${entry.reasoning!.length.toLocaleString()} characters${RESET}`)
    lines.push('')
    for (const line of wrapText(entry.reasoning || '', wrapBudget)) lines.push(`  ${line}`)
    return this.sliceInspectorLines(lines, contentHeight, inspector)
  }

  private toolInspectorLines(innerWidth: number, inspector: Extract<InspectorState, { kind: 'tool' }>, contentHeight?: number) {
    const entry = this.entries[inspector.index]
    if (!entry || entry.kind !== 'tool') return [`  ${DIM}Tool call no longer exists.${RESET}`]
    const wrapBudget = Math.max(12, innerWidth - 4)
    const lines: string[] = []
    const status = statusDescriptor(entry.waiting ? 'waiting' : entry.running ? 'working' : 'done').label
    lines.push(`  ${BOLD}${entry.name}${RESET}  ${DIM}${status}${entry.durationMs != null ? ` · ${(entry.durationMs / 1000).toFixed(2)}s` : ''}${RESET}`)
    lines.push('')
    lines.push(`  ${CYAN}Arguments${RESET}`)
    for (const line of wrapText(entry.args, wrapBudget).slice(0, 400)) lines.push(`    ${DIM}${line}${RESET}`)
    if (entry.output) {
      lines.push('')
      lines.push(`  ${CYAN}Output${RESET}`)
      const outLines = wrapText(entry.output, wrapBudget)
      const visible = outLines.slice(0, 800)
      for (const line of visible) lines.push(`    ${DIM}${line}${RESET}`)
      if (outLines.length > visible.length) lines.push(`    ${DIM}… output truncated (${outLines.length - visible.length} more lines)${RESET}`)
    }
    const diff = (entry.name === 'write_file' || entry.name === 'edit_file') ? normalizeToolDiff(entry.metadata) : null
    if (diff) {
      lines.push('')
      lines.push(`  ${CYAN}Changes${RESET} · ${BOLD}${diff.path || 'file'}${RESET} ${GREEN}+${diff.additions}${RESET} ${RED}-${diff.deletions}${RESET}`)
      lines.push(`    ${DIM}Press d to open the diff inspector.${RESET}`)
    }
    return contentHeight != null ? this.sliceInspectorLines(lines, contentHeight, inspector) : lines
  }

  private diffInspectorLines(innerWidth: number, contentHeight: number, inspector: Extract<InspectorState, { kind: 'diff' }>) {
    if (inspector.view === 'list') {
      if (!inspector.files.length) return [`  ${DIM}No changed files.${RESET}`]
      const rows: string[] = []
      inspector.files.forEach((file, index) => {
        const selected = index === inspector.selected
        const marker = selected ? `${GREEN}›${RESET}` : ' '
        const stats = file.binary ? `${DIM}binary${RESET}` : `${GREEN}+${file.additions}${RESET} ${RED}-${file.deletions}${RESET}`
        const status = file.status && !file.binary && file.status !== 'modified' ? ` ${DIM}${file.status}${RESET}` : ''
        const pathBudget = Math.max(12, innerWidth - 22)
        const wrappedPath = wrapText(file.path, pathBudget)
        wrappedPath.forEach((segment, segIdx) => {
          if (segIdx === 0) rows.push(`  ${marker} ${selected ? BOLD : ''}${segment}${RESET} ${stats}${status}`)
          else rows.push(`    ${selected ? BOLD : ''}${segment}${RESET}`)
        })
      })
      return this.sliceInspectorLines(rows, contentHeight, inspector)
    }

    const file = inspector.files[inspector.selected]
    if (!file) return [`  ${DIM}No file selected.${RESET}`]

    const contentRows = renderDiffFile({
      width: Math.max(24, innerWidth),
      file,
      theme: this.theme,
      capability: this.colorCapability,
      view: this.diffViewForWidth(innerWidth),
      maxRows: Math.max(1, contentHeight + 80),
    })
    return this.sliceInspectorLines(contentRows, contentHeight, inspector)
  }

  private diffViewForWidth(width: number): DiffView {
    return width >= 120 ? 'split' : 'unified'
  }

  private latestToolIndex() {
    for (let i = this.entries.length - 1; i >= 0; i--) if (this.entries[i]?.kind === 'tool') return i
    return -1
  }

  private toolOrdinal(index: number) {
    let ordinal = 0
    for (let i = 0; i <= index; i++) if (this.entries[i]?.kind === 'tool') ordinal++
    return ordinal
  }

  private diffInspectorFiles(result: DiffResult): InspectorFile[] {
    if (!result?.text || !result.files.length || result.text === 'No changes.') return []
    const parsed = parseDiffDocument(result.text)
    return parsed.files
  }

  private toolDiffFiles(entry: Entry & { kind: 'tool' }): InspectorFile[] {
    return normalizeToolDiffFiles(entry.metadata)
  }

  private openInspector(state: InspectorState) {
    if (!this.active || this.providerManager) return
    if (this.permission) this.cancelPermission('deny')
    if (this.question) this.cancelQuestion()
    this.completion = null
    this.inspector = state
    this.promptFocused = false
    this.inspectorEscape = ''
    this.setActivity('idle', '')
    this.status = ''
    this.syncTurnInputOwnership()
    this.render()
  }

  private closeInspector(render = true) {
    if (!this.inspector) return
    this.inputStream.off('data', this.onInspectorData)
    if (this.inspectorEscapeTimer) { clearTimeout(this.inspectorEscapeTimer); this.inspectorEscapeTimer = undefined }
    this.inspector = null
    this.inspectorEscape = ''
    if (this.turnActive) {
      this.promptFocused = false
      this.setActivity(this.activeTool ? (this.activeTool.waiting ? 'permission' : 'tool') : 'thinking', this.activeTool ? (this.activeTool.waiting ? 'permission required' : `running ${this.activeTool.name}`) : 'thinking')
    } else {
      this.promptFocused = true
    }
    this.syncTurnInputOwnership()
    if (render) this.render()
  }

  private inspectorScroll(delta: number) {
    if (!this.inspector) return
    if (this.inspector.kind === 'diff' && this.inspector.view === 'list') {
      this.moveDiffSelection(delta)
      return
    }
    if (this.inspector.kind === 'reasoning' || this.inspector.kind === 'tool' || this.inspector.kind === 'diff') {
      this.inspector.scroll = Math.max(0, this.inspector.scroll + delta)
      this.scheduleRender()
    }
  }

  private moveDiffSelection(delta: number) {
    const inspector = this.inspector
    if (!inspector || inspector.kind !== 'diff' || inspector.view !== 'list' || !inspector.files.length) return
    inspector.selected = (inspector.selected + delta + inspector.files.length) % inspector.files.length
    inspector.scroll = 0
    this.scheduleRender()
  }

  private moveToolInspector(delta: number) {
    const inspector = this.inspector
    if (!inspector || inspector.kind !== 'tool') return
    const tools = this.entries.map((entry, index) => entry.kind === 'tool' ? index : -1).filter(index => index >= 0)
    if (!tools.length) return
    const current = Math.max(0, tools.indexOf(inspector.index))
    const next = tools[(current + delta + tools.length) % tools.length]!
    inspector.index = next
    inspector.scroll = 0
    this.scheduleRender()
  }

  private openInspectorDiffFromTool() {
    const inspector = this.inspector
    if (!inspector || inspector.kind !== 'tool') return
    const entry = this.entries[inspector.index]
    if (!entry || entry.kind !== 'tool') return
    const files = this.toolDiffFiles(entry)
    if (!files.length) return
    this.inspector = { kind: 'diff', title: `Changes · ${entry.name}`, files, selected: 0, view: 'list', scroll: 0 }
    this.scheduleRender()
  }

  private onInspectorData = (chunk: string | Uint8Array) => {
    const inspector = this.inspector
    if (!inspector) return
    const text = typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk)
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!
      const remainder = text.slice(i)
      if (!this.inspectorEscape && remainder.startsWith('\x1b[<')) {
        const match = remainder.match(/^\x1b\[<(\d+);(\d+);(\d+)([mM])/)
        if (match) {
          const code = Number(match[1])
          if (code === 64) this.inspectorScroll(3)
          else if (code === 65) this.inspectorScroll(-3)
          i += match[0].length - 1
          continue
        }
      }
      if (!this.inspectorEscape && remainder.startsWith('\x1b[M') && remainder.length >= 6) {
        const code = (remainder.charCodeAt(3) || 32) - 32
        if (code === 64) this.inspectorScroll(3)
        else if (code === 65) this.inspectorScroll(-3)
        i += 5
        continue
      }
      if (this.inspectorEscape) {
        if (this.inspectorEscape === '\x1b' && ch === '\x1b') {
          if (this.inspectorEscapeTimer) { clearTimeout(this.inspectorEscapeTimer); this.inspectorEscapeTimer = undefined }
          this.inspectorEscape = ''
          this.closeInspector()
          this.interruptTurn()
          continue
        }
        if (this.inspectorEscapeTimer) { clearTimeout(this.inspectorEscapeTimer); this.inspectorEscapeTimer = undefined }
        this.inspectorEscape += ch
        const seq = this.inspectorEscape
        if (seq === `${CSI}A`) { this.inspectorScroll(-1); this.inspectorEscape = ''; continue }
        if (seq === `${CSI}B`) { this.inspectorScroll(1); this.inspectorEscape = ''; continue }
        if (seq === `${CSI}5~`) { this.inspectorScroll(-8); this.inspectorEscape = ''; continue }
        if (seq === `${CSI}6~`) { this.inspectorScroll(8); this.inspectorEscape = ''; continue }
        if (seq === `${CSI}C`) {
          if (this.inspector?.kind === 'tool') this.moveToolInspector(1)
          else if (this.inspector?.kind === 'diff' && this.inspector.view === 'detail' && this.inspector.files.length) {
            this.inspector.selected = (this.inspector.selected + 1) % this.inspector.files.length
            this.inspector.scroll = 0
            this.scheduleRender()
          }
          this.inspectorEscape = ''
          continue
        }
        if (seq === `${CSI}D`) {
          if (this.inspector?.kind === 'tool') this.moveToolInspector(-1)
          else if (this.inspector?.kind === 'diff' && this.inspector.view === 'detail' && this.inspector.files.length) {
            this.inspector.selected = (this.inspector.selected - 1 + this.inspector.files.length) % this.inspector.files.length
            this.inspector.scroll = 0
            this.scheduleRender()
          }
          this.inspectorEscape = ''
          continue
        }
        if (seq.startsWith(`${CSI}<`)) continue
        if (seq.length > 24) this.inspectorEscape = ''
        continue
      }
      if (ch === '\x03') {
        if (this.turnAbort) this.turnAbort.abort()
        this.closeInspector()
        continue
      }
      if (ch === '\x1b') {
        this.inspectorEscape = '\x1b'
        this.inspectorEscapeTimer = setTimeout(() => {
          if (this.inspectorEscape === '\x1b') {
            this.inspectorEscape = ''
            if (this.inspector?.kind === 'diff' && this.inspector.view === 'detail') {
              this.inspector.view = 'list'
              this.inspector.scroll = 0
              this.scheduleRender()
            } else this.closeInspector()
          }
        }, 70)
        continue
      }
      if (ch === 'j' || ch === 'arrowdown') { this.inspectorScroll(1); continue }
      if (ch === 'k' || ch === 'arrowup') { this.inspectorScroll(-1); continue }
      if (ch === 'd' && inspector.kind === 'tool') { this.openInspectorDiffFromTool(); continue }
      if ((ch === '\r' || ch === '\n') && this.inspector?.kind === 'diff' && this.inspector.view === 'list') {
        if (this.inspector.files.length) { this.inspector.view = 'detail'; this.inspector.scroll = 0; this.scheduleRender() }
        continue
      }
    }
  }

  private todoPanelLines(width: number) {
    const activeItems = this.todos.filter(item => item.status !== 'done')
    if (!activeItems.length) return []
    const inner = Math.max(20, contentWidth(width, { borderLeft: 0, borderRight: 0, paddingLeft: 2, paddingRight: 2 }))
    const done = this.todos.filter(item => item.status === 'done').length
    const maxItems = width < 58 ? 3 : width < 80 ? 4 : 5
    const visible = activeItems.slice(0, maxItems)
    const rows: string[] = []
    rows.push(padRow(`${BG2}${DIM}  Todo ${done}/${this.todos.length}${RESET}`, width))
    for (const item of visible) {
      const descriptor = statusDescriptor(todoStatus(item.status))
      const markerColor = item.status === 'in_progress' ? CYAN : DIM
      const marker = `${markerColor}${descriptor.marker}${RESET}`
      const task = clip(item.task, Math.max(1, inner - 5))
      rows.push(padRow(`${BG2}  ${marker} ${task}${RESET}`, width))
    }
    if (visible.length < activeItems.length) rows.push(padRow(`${BG2}  ${DIM}… ${activeItems.length - visible.length} more${RESET}`, width))
    return rows
  }

  private bodyLines(width: number) {
    const lines: string[] = []
    const themeKey = this.theme.name
    const capability = this.colorCapability
    const reasoningVisible = this.isThinkingVisible()
    const diffView = this.diffViewForWidth(width)
    for (let idx = 0; idx < this.entries.length; idx++) {
      const entry = this.entries[idx]!
      const prevEntry = idx > 0 ? this.entries[idx - 1] : undefined
      if (prevEntry?.kind === 'tool' && entry.kind === 'assistant') {
        lines.push('')
      }
      const key = `${width}|${themeKey}|${capability}|${reasoningVisible ? 'reasoning' : 'collapsed'}|${diffView}`
      const rendered: TranscriptRenderResult<string> = this.transcriptCache.getOrRender(entry, key, this.entryRevision(entry), () => {
        if (entry.kind === 'user') {
          return { lines: renderUserTurn({ text: entry.text, width, theme: this.theme, capability }) }
        }
        if (entry.kind === 'assistant') {
          const isStreamingLast = this.turnActive && entry === this.entries[this.entries.length - 1]
          const meta = !isStreamingLast && entry.text
            ? { mode: this.options.mode, model: this.options.model }
            : undefined
          return { lines: renderAssistantTurn({ text: entry.text, reasoning: entry.reasoning, width, theme: this.theme, capability, reasoningVisible, meta }) }
        }
        if (entry.kind === 'tool') {
          const diffFiles = entry.running || entry.waiting ? [] : normalizeToolDiffFiles(entry.metadata)
          const toolLines = renderToolActivity({
            width,
            theme: this.theme,
            capability,
            tool: {
              name: entry.name,
              summary: toolSummary(entry.name, entry.args),
              running: entry.running,
              waiting: entry.waiting,
              durationMs: entry.durationMs,
              additions: diffFiles.reduce((sum, file) => sum + file.additions, 0),
              deletions: diffFiles.reduce((sum, file) => sum + file.deletions, 0),
              hasDiff: diffFiles.length > 0,
            },
          })
          let lines = [...toolLines]
          if (diffFiles.length) {
            lines.push(...renderDiffFiles({
              width: Math.max(24, width - 2),
              files: diffFiles,
              theme: this.theme,
              capability,
              view: diffView,
              maxRows: width < 56 ? 8 : width < 80 ? 12 : 18,
              gapRows: 0,
            }))
            lines.push('')
          }
          return { lines }
        }
        return { lines: renderSystemRow({ system: { text: entry.text, tone: entry.tone }, width, theme: this.theme, capability }) }
      })
      lines.push(...rendered.lines)
    }
    return lines
  }

  private completionPickerRows(): PickerRow[] {
    const source: CompletionItem[] = this.completion?.rows?.length
      ? this.completion.rows
      : (this.completion?.items ?? []).map((value, index) => ({ id: `value:${index}:${value}`, label: value, value }))
    return source.map(row => {
      const commandName = row.id.startsWith('command:') ? row.id.slice('command:'.length) : ''
      return {
        id: row.id,
        label: row.label,
        detail: row.detail ?? (commandName ? COMMAND_DESCRIPTIONS[commandName] : this.completion?.kind === 'file' ? 'file' : undefined),
        badge: row.badge,
        status: row.status,
        value: row.value,
        disabled: row.disabled,
        key: row.key,
        swatches: row.swatches ? [...row.swatches] : undefined,
      }
    })
  }

  private registerCompletionTargets(width: number, menuTop: number, availableRows: number) {
    const completion = this.completion
    if (!completion?.items.length) return
    const pickerWidth = Math.min(COMMAND_PICKER_GEOMETRY.maxWidth, Math.max(COMMAND_PICKER_GEOMETRY.minWidth, width - 4))
    const stacked = width < COMMAND_PICKER_GEOMETRY.stackedBreakpoint
    const rows = this.completionPickerRows()
    const layout = pickerLayout({
      total: rows.length,
      selectedIndex: Math.max(0, Math.min(completion.index, rows.length - 1)),
      maxVisible: 8,
      availableRows,
      commandStacked: stacked,
      framed: true,
      hasQuery: ['palette','theme','effect','banner'].includes(completion.kind),
      hasFooter: true,
    })
    for (let i = layout.window.start; i < layout.window.end; i++) {
      const row = rows[i]
      if (!row) continue
      this.hitTargets.register({
        id: `picker:${i}`,
        x: 0,
        y: menuTop + layout.listOffsetRows + (i - layout.window.start) * layout.rowHeight,
        width: pickerWidth,
        height: layout.rowHeight,
        priority: 20,
        disabled: Boolean(row.disabled),
        onActivate: () => { void this.options.onMouseTarget?.(`picker:${i}`) },
      })
    }
  }

  private scheduleRender() {
    if (!this.active || this.renderQueued) return
    this.renderQueued = true
    const elapsed = Date.now() - this.lastRenderAt
    const delay = this.turnActive && elapsed < 16 ? 16 - elapsed : 0
    this.renderTimer = setTimeout(() => this.render(), delay)
  }

  private onResize = () => {
    this.previousFrame = []
    this.scheduleRender()
  }

  private trimEntries() { if (this.entries.length > 160) this.entries.splice(0, this.entries.length - 160) }

  private motionIntervalMs() {
    if (this.motionMode !== 'full') return 0
    if (this.theme.motion?.intensity === 'lively') return 90
    if (this.theme.motion?.intensity === 'subtle') return 130
    if (this.theme.motion?.intensity === 'calm') return 220
    return 0
  }

  private ensureMotionTimer() {
    const interval = this.motionIntervalMs()
    const needsMotion = interval > 0 && (this.bannerEffect !== 'off' || this.isLiveActivity() || this.startupUntil > Date.now())
    if (!this.active || !needsMotion) {
      if (this.motionTimer) clearInterval(this.motionTimer)
      this.motionTimer = undefined
      return
    }
    if (this.motionTimer) return
    this.motionTimer = setInterval(() => this.scheduleRender(), interval)
  }

  private explorationPanelRows(width: number, height: number) {
    if (!this.turnActive || !this.explorationSnapshot || !this.explorationTelemetry) return []
    const model = buildExplorationHUDModel(this.explorationSnapshot, this.explorationTelemetry, this.activeTool?.name, true)
    if (!model.visible) return []
    return renderExplorationHUD({
      width,
      theme: this.theme,
      capability: this.colorCapability,
      model,
      compact: width < 58 || height < 18,
    })
  }

  private header(width: number) {
    const version = this.options.version ?? '1.19.0'
    return renderBanner({
      width,
      version,
      theme: this.theme,
      capability: this.colorCapability,
      style: this.bannerStyle,
      effect: this.motionMode === 'reduced' ? 'off' : this.bannerEffect,
      frame: this.motionMode === 'full' ? animationFrame(Date.now(), Math.max(16, this.motionIntervalMs() || 120)) : 0,
      animations: this.motionMode === 'full',
    })
  }

  private compactHeader(width: number) {
    const cap = this.colorCapability
    const titleRaw = (this.options.title || 'TermAgent').trim()
    const pct = this.contextLimit > 0 ? Math.min(100, Math.round((this.contextTokens / this.contextLimit) * 100)) : 0
    const rightRaw = this.contextTokens > 0
      ? `${this.contextTokens.toLocaleString()}  ${pct}%`
      : `v${this.options.version ?? '1.19.0'}`
    const leftBudget = Math.max(8, width - rightRaw.length - 8)
    const clippedTitle = clip(titleRaw, leftBudget)
    const rail = paint('┃', { fg: this.theme.primary, bg: this.theme.panel, capability: cap })
    const mark = paint(' ■ ', { fg: this.theme.primary, bg: this.theme.panel, capability: cap })
    const titlePainted = paint(clippedTitle, { fg: this.theme.text, bg: this.theme.panel, capability: cap, attrs: { bold: true } })
    const rightPainted = paint(`${rightRaw} `, { fg: this.theme.subtle, bg: this.theme.panel, capability: cap })
    const gapLen = Math.max(1, width - 1 - 3 - widthOf(clippedTitle) - rightRaw.length - 1)
    const gap = paint(' '.repeat(gapLen), { bg: this.theme.panel, capability: cap })
    return [
      `${rail}${mark}${titlePainted}${gap}${rightPainted}`,
      '',
    ]
  }

  private sidebarModel(): SidebarModel {
    const exploration = (this.explorationSnapshot && this.explorationTelemetry)
      ? buildExplorationHUDModel(this.explorationSnapshot, this.explorationTelemetry, this.activeTool?.name, this.turnActive)
      : undefined
    return {
      title: this.entries.length ? this.options.title : undefined,
      version: this.options.version ?? '1.19.0',
      cwd: this.options.cwd,
      gitBranch: this.gitBranch,
      mode: this.options.mode || 'build',
      model: this.options.model || 'unconfigured',
      provider: this.options.provider || 'provider',
      turnActive: this.turnActive,
      exploration,
      lsp: this.lspStatus,
      contextTokens: this.contextTokens,
      contextLimit: this.contextLimit,
      contextEstimated: this.contextEstimated,
      todos: this.todos.map(item => ({ id: item.id, task: item.task, status: item.status })),
      queuedCount: this.queueItems.length,
      activeTools: this.activeTools,
    }
  }

  private renderSidebarRail(width: number, height: number) {
    return renderSidebar({
      width,
      height,
      model: this.sidebarModel(),
      theme: this.theme,
      capability: this.colorCapability,
    })
  }

  private startupRow(width: number) {
    return renderStartup({
      width,
      frame: this.motionMode === 'full' ? animationFrame(Date.now(), 120) : 0,
      theme: this.theme,
      capability: this.colorCapability,
    })
  }

  private completionRow(width: number) {
    return renderCompletion({
      width,
      label: clip(this.completionLabel || 'Turn complete', Math.max(8, width - 6)),
      now: Date.now(),
      animate: this.motionMode === 'full',
      theme: this.theme,
      capability: this.colorCapability,
    })
  }
  private isLiveActivity() {
    return this.activity.phase === 'thinking' || this.activity.phase === 'reasoning' || this.activity.phase === 'writing' || this.activity.phase === 'tool' || this.activity.phase === 'permission' || this.activity.phase === 'question' || this.activity.phase === 'retrying' || this.activity.phase === 'compacting'
  }

  private activityRow(width: number) {
    const phase = this.activity.phase === 'thinking' || this.activity.phase === 'reasoning' ? 'thinking'
      : this.activity.phase === 'writing' ? 'writing'
        : this.activity.phase === 'tool' ? 'tool'
          : this.activity.phase === 'permission' ? 'permission'
            : this.activity.phase === 'question' ? 'question'
              : this.activity.phase === 'retrying' ? 'retrying'
                : this.activity.phase === 'compacting' ? 'compacting'
                  : this.activity.phase === 'done' ? 'done' : 'error'
    return renderActivity({
      width,
      phase,
      label: this.activity.label,
      elapsedSeconds: elapsedSecondsSince(this.activity.startedAt),
      frame: this.motionMode === 'full' ? animationFrame(Date.now(), 80) : 0,
      theme: this.theme,
      capability: this.colorCapability,
    })
  }

  private statusRow(width: number) {
    if (!this.status) return ''
    const color = this.statusTone === 'error' ? this.theme.error : this.statusTone === 'warn' ? this.theme.warning : this.theme.muted
    return padRow(paint(`  ${clip(this.status, Math.max(8, width - 4))}`, { fg: color, bg: this.theme.panel, capability: this.colorCapability }), width)
  }

  private registerQueueTargets(width: number, top: number) {
    if (!this.queueItems.length || width < 48) return
    for (const entry of queuePanelEntries(this.queueItems, width)) {
      if (!entry.controls) continue
      const row = top + entry.row
      const editWidth = width >= 64 ? 6 : 2
      const editX = Math.max(0, width - (width >= 64 ? 14 : 8))
      this.hitTargets.register({ id: `queue:edit:${entry.item.id}`, x: editX, y: row, width: editWidth, height: 1, priority: 40, allowWhileBusy: true, onActivate: () => { void this.options.onQueueAction?.('edit', entry.item.id) } } as any)
      const cancelX = Math.max(0, width - 5)
      this.hitTargets.register({ id: `queue:cancel:${entry.item.id}`, x: cancelX, y: row, width: 2, height: 1, priority: 40, allowWhileBusy: true, onActivate: () => { void this.options.onQueueAction?.('cancel', entry.item.id) } } as any)
    }
  }

  private composerMeta(): ComposerMeta {
    const state = composerStateFrom({
      turnActive: this.turnActive,
      queuedCount: this.queueItems.length,
      permission: Boolean(this.permission),
      question: Boolean(this.question),
      statusTone: this.statusTone,
      activityPhase: this.activity.phase,
    })
    return {
      state,
      provider: this.options.provider || 'provider',
      model: this.options.model || 'unconfigured',
      mode: this.options.mode || 'build',
      contextTokens: this.contextTokens,
      contextLimit: this.contextLimit,
      contextEstimated: this.contextEstimated,
      queuedCount: this.queueItems.length,
      activeTools: this.activeTools,
      connection: state === 'error' ? 'error' : 'connected',
      workspace: compactPath(this.options.cwd),
      modelLine: `${this.options.mode ? this.options.mode[0]!.toUpperCase() + this.options.mode.slice(1) : 'Build'} · ${this.options.model || 'No model'} ${this.options.provider || 'provider'}`,
    }
  }

  private promptBox(width: number, totalRows: number, layout: ReturnType<typeof layoutTextInput>, showCursor: boolean) {
    const rows: string[] = []
    const inner = promptTextWidth(width)
    for (const [i, row] of layout.rows.entries()) {
      const atTop = layout.hiddenAbove && i === 0
      const atBottom = layout.hiddenBelow && i === layout.rows.length - 1
      const marker = atTop ? '↑ ' : '  '
      const suffix = atBottom ? '  ↓' : ''
      const cursorHere = showCursor && i === layout.cursorRow
      const text = cursorHere ? paintCursor(row.text, layout.cursorColumn) : row.text
      const used = widthOf(marker) + widthOf(text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')) + widthOf(suffix)
      const available = Math.max(0, inner - used)
      const body = `${marker}${text}${' '.repeat(available)}${suffix}`
      const paintedBody = paint(body, { fg: this.theme.text, bg: this.theme.panel, capability: this.colorCapability })
      const content = `${paint('│', { fg: this.theme.border, capability: this.colorCapability })}${paintedBody}`
      rows.push(padRow(content, width))
    }
    if (!rows.length && showCursor) {
      const body = `  ${cursorBlock()}${' '.repeat(Math.max(0, inner - 2))}`
      rows.push(padRow(`${paint('│', { fg: this.theme.border, capability: this.colorCapability })}${paint(body, { fg: this.theme.text, bg: this.theme.panel, capability: this.colorCapability })}`, width))
    }
    const modeLabel = this.options.mode ? this.options.mode[0]!.toUpperCase() + this.options.mode.slice(1) : 'Build'
    const model = this.options.model || 'No model'
    const modelLine = `${modeLabel} · ${model} ${providerLabel(this.options.provider)}`
    rows.push(padRow(`${paint('│', { fg: this.theme.border, capability: this.colorCapability })}${paint(` ${clip(modelLine, Math.max(1, width - 1) )}`, { fg: this.theme.text, bg: this.theme.panel, capability: this.colorCapability, attrs: { bold: true } })}`, width))
    if (width >= 64 && !this.turnActive) {
      const tip = renderTip({ width: Math.max(24, width - 2), theme: this.theme, capability: this.colorCapability })
      rows.push(padRow(`${paint('│', { fg: this.theme.border, capability: this.colorCapability })}${paint(` ${tip}`, { bg: this.theme.panel, capability: this.colorCapability })}`, width))
    }
    while (rows.length < totalRows) rows.push(padRow(paint(' '.repeat(width), { bg: this.theme.panel, capability: this.colorCapability }), width))
    return rows.slice(0, totalRows)
  }

  private commandMenu(width: number, availableRows: number) {
    const completion = this.completion!
    const rows = this.completionPickerRows()
    const selectedIndex = Math.max(0, Math.min(completion.index, rows.length - 1))
    const pickerWidth = Math.min(COMMAND_PICKER_GEOMETRY.maxWidth, Math.max(COMMAND_PICKER_GEOMETRY.minWidth, width - 4))
    const visualKind = completion.kind === 'theme' || completion.kind === 'effect' || completion.kind === 'banner'
    const title = completion.kind === 'palette' ? 'Command palette' : completion.kind === 'theme' ? 'Theme studio' : completion.kind === 'effect' ? 'Banner atmosphere' : completion.kind === 'banner' ? 'Banner style' : 'Commands'
    const footer = visualKind ? '↑↓ preview · Enter apply · Esc revert' : '↑↓ select · Enter run · Esc close'
    return renderPicker({
      width: pickerWidth,
      selectedIndex,
      maxVisible: visualKind ? 6 : 8,
      availableRows,
      query: ['palette','theme','effect','banner'].includes(completion.kind) ? completion.query : undefined,
      title,
      footer,
      commandLayout: width >= COMMAND_PICKER_GEOMETRY.stackedBreakpoint ? true : 'stacked',
      commandNameWidth: COMMAND_PICKER_GEOMETRY.fixedNameWidth,
      commandDescriptionGap: COMMAND_PICKER_GEOMETRY.descriptionGap,
      commandItemPaddingLeft: COMMAND_PICKER_GEOMETRY.itemPaddingLeft,
      commandItemPaddingRight: COMMAND_PICKER_GEOMETRY.itemPaddingRight,
      theme: this.theme,
      capability: this.colorCapability,
      rows,
    })
  }

  private permissionBox(width: number) {
    const request = this.permission!.request
    const tool = request.tool.name
    const inner = Math.max(18, width - 10)
    const compact = width < 64
    const preview = this.permission!.preview
    const content: string[] = []
    const title = tool === 'bash' ? 'Run shell command?' : `Allow ${tool}?`
    const remoteSummary = (request as PermissionRequest & { remoteSummary?: string }).remoteSummary
    const requestText = remoteSummary || (tool === 'bash' ? `$ ${String(request.args?.command ?? safeJson(request.args))}` : safeJson(request.args))
    content.push(`${BOLD}${title}${RESET}`)
    for (const line of wrapText(requestText, inner).slice(0, compact ? 1 : 2)) content.push(`${DIM}${line}${RESET}`)
    if (preview) {
      content.push(`${CYAN}changes${RESET} · ${BOLD}${preview.path || 'file'}${RESET} ${GREEN}+${preview.additions}${RESET} ${RED}-${preview.deletions}${RESET}`)
      const shared: SharedDiffFile = { path: preview.path || 'file', patch: preview.text, additions: preview.additions, deletions: preview.deletions }
      const rendered = renderDiffFile({
        width: Math.max(24, width - 8),
        file: shared,
        theme: this.theme,
        capability: this.colorCapability,
        view: 'unified',
        maxRows: compact ? 3 : 5,
        showHeader: false,
      })
      for (const row of rendered) content.push(row)
    }

    const options = [
      ['1', 'Allow once'],
      ['2', 'Always allow'],
      ['3', 'Reject'],
    ] as const
    const selected = this.permission!.selected.selectedIndex
    const optionCells = options.map((option, i) => {
      const label = `[${option[0]}] ${option[1]}`
      return i === selected ? `${GREEN}›${RESET} ${BOLD}${label}${RESET}` : `  ${label}`
    })
    const optionBudget = Math.max(18, width - 8)
    const optionLine = compact
      ? optionCells.join('  ')
      : optionCells.map((item, i) => i === selected ? `${paintOptionBackground(item, this.theme, this.colorCapability)}` : item).join('   ')
    if (widthOf(optionLine) <= optionBudget) {
      content.push(optionLine)
    } else {
      for (let i = 0; i < optionCells.length; i++) {
        const cell = i === selected && !compact
          ? paintOptionBackground(optionCells[i]!, this.theme, this.colorCapability)
          : optionCells[i]!
        content.push(clip(cell, optionBudget))
      }
    }
    return renderDockFrame({
      width,
      title: `Permission required · ${tool}`,
      content,
      footer: '↑↓ select · Enter confirm · 1/2/3 quick select · Esc reject',
      theme: this.theme,
      capability: this.colorCapability,
      tone: 'warning',
      maxWidth: Math.min(96, width - 2),
    })
  }

  private providerManagerBox(width: number) {
    return this.providerManagerContent(Math.min(86, Math.max(24, width - 8)), 14)
  }

  private providerManagerContent(inner: number, maxRows: number): string[] {
    const pending = this.providerManager!
    const content: string[] = []

    if (pending.screen === 'list') {
      const searchDisplay = pending.query
        ? `${BOLD}${CYAN}Search:${RESET} ${paintCursor(clip(pending.query, inner - 10), Array.from(pending.query).length)}`
        : `${BOLD}${CYAN}Search:${RESET} ${DIM}Type to filter saved profiles or 29+ providers…${RESET}`
      content.push(searchDisplay)
      if (pending.message) content.push(`${GREEN}${clip(pending.message, inner)}${RESET}`)
      content.push('')

      const items = this.providerPickerFilteredItems()
      if (!items.length) {
        content.push(`${DIM}No providers match "${pending.query}". Press Esc to clear filter.${RESET}`)
      } else {
        const visibleCount = Math.max(5, Math.min(14, maxRows - 2))
        let start = Math.max(0, pending.selected - Math.floor(visibleCount / 2))
        if (start + visibleCount > items.length) start = Math.max(0, items.length - visibleCount)
        const slice = items.slice(start, start + visibleCount)
        let lastCategory = ''
        for (let i = 0; i < slice.length; i++) {
          const idx = start + i
          const item = slice[i]!
          if (item.category !== lastCategory) {
            if (lastCategory) content.push('')
            content.push(`${DIM}${BOLD}${item.category.toUpperCase()}${RESET}`)
            lastCategory = item.category
          }
          const selected = idx === pending.selected
          const marker = selected ? `${GREEN}›${RESET}` : ' '
          const dot = item.kind !== 'descriptor' && item.active ? `${GREEN}●${RESET} ` : item.kind === 'profile' ? `${CYAN}○${RESET} ` : '  '
          const row = `${marker} ${dot}${selected ? BOLD : ''}${item.label}${RESET}  ${DIM}${item.subtitle}${RESET}`
          content.push(selected ? paintOptionBackground(clip(row, inner), this.theme, this.colorCapability) : clip(row, inner))
        }
        if (items.length > visibleCount) {
          content.push(`${DIM}… showing ${start + 1}-${start + slice.length} of ${items.length} providers${RESET}`)
        }
      }
    } else if (pending.screen === 'confirm-remove') {
      content.push(`${BOLD}${YELLOW}Remove saved provider "${pending.removeName || 'unknown'}"?${RESET}`)
      content.push(`${DIM}This removes the profile from your TermAgent config.${RESET}`)
      content.push('')
      const options = ['[1] Remove', '[2] Cancel']
      options.forEach((label, i) => {
        const selected = pending.selected === i
        const row = `${selected ? `${GREEN}›${RESET}` : ' '} ${selected ? BOLD : ''}${label}${RESET}`
        content.push(selected ? paintOptionBackground(row, this.theme, this.colorCapability) : row)
      })
    } else {
      const fields = this.providerFormFields()
      const labels: Record<ProviderManagerField, string> = {
        name: 'Name',
        provider: 'Provider',
        model: 'Model',
        accountId: 'Account ID',
        gatewayId: 'Gateway ID',
        baseUrl: 'Base URL',
        apiKey: 'API key',
        headers: 'Headers (optional)',
      }
      fields.forEach((field, i) => {
        const selected = pending.formField === i
        let value = this.providerFormValue(field)
        if (field === 'apiKey') value = value ? '•'.repeat(Math.min(28, value.length)) : (pending.existingName ? '(leave blank to keep)' : '(optional if env set)')
        else if (field === 'accountId' && !value && !selected) value = '(Cloudflare Account ID — auto-fills Base URL)'
        else if (field === 'gatewayId' && !value && !selected) value = '(Cloudflare Gateway ID)'
        else if (field === 'headers' && !value && !selected) value = '(e.g. cf-aig-gateway-id:default)'
        else if (field === 'provider') value = `${providerLabel(value)} (${value})  ←→`
        else if (selected) value = paintCursor(value, pending.formCursors[field] ?? Array.from(value).length)
        const row = `${selected ? `${GREEN}›${RESET}` : ' '} ${BOLD}${labels[field]}:${RESET} ${clip(value, Math.max(12, inner - labels[field].length - 6))}`
        content.push(selected ? paintOptionBackground(row, this.theme, this.colorCapability) : row)
      })
    }

    if (pending.error) {
      content.push('')
      content.push(`${RED}${clip(pending.error, inner)}${RESET}`)
    }
    return content
  }

  private questionBox(width: number) {
    const pending = this.question!
    const q = pending.questions[pending.index]!
    const options = this.questionOptions()
    const inner = Math.max(18, width - 10)
    const maxOptions = width < 56 ? 3 : 4
    let start = Math.max(0, pending.selected - maxOptions + 1)
    if (start + maxOptions > options.length) start = Math.max(0, options.length - maxOptions)
    const visible = options.slice(start, start + maxOptions)
    const content: string[] = []
    const mode = q.multi ? 'select all that apply' : 'choose one'
    content.push(`${BOLD}${clip(q.question, inner)}${RESET}`)
    content.push(`${DIM}${pending.questions.length > 1 ? `Question ${pending.index + 1}/${pending.questions.length} · ` : ''}${mode}${RESET}`)
    for (let offset = 0; offset < visible.length; offset++) {
      const index = start + offset
      const option = visible[offset]!
      const selected = index === pending.selected
      const checked = q.multi && (pending.selections[pending.index] || []).includes(option.label)
      const marker = selected ? `${GREEN}›${RESET}` : ' '
      const prefix = q.multi ? `[${checked ? '✓' : ' '}] ` : ''
      content.push(`${marker} ${BOLD}${index + 1}. ${prefix}${clip(option.label, Math.max(12, inner - 7))}${RESET}`)
    }
    if (start > 0 || start + visible.length < options.length) {
      content.push(`${DIM}… showing ${start + 1}-${start + visible.length} of ${options.length}${RESET}`)
    }
    if (pending.editingCustom) {
      content.push(`${CYAN}answer:${RESET} ${paintCursor(clip(pending.custom, Math.max(1, inner - 8)), Math.min(Array.from(pending.custom).length, Math.max(0, inner - 9)))}`)
    }
    content.push(`${DIM}↑↓ select · Enter ${pending.editingCustom ? 'save' : q.multi ? 'toggle' : 'choose'} · ${q.custom !== false ? 'type for custom' : ''}${q.custom !== false ? ' · ' : ''}Esc dismiss${RESET}`)
    return renderDockFrame({
      width,
      title: `Question${pending.questions.length > 1 ? ` · ${pending.index + 1}/${pending.questions.length}` : ''}`,
      content,
      theme: this.theme,
      capability: this.colorCapability,
      tone: 'info',
      maxWidth: Math.min(96, width - 2),
    })
  }

  private footer(width: number) {
    const context = this.inspector ? 'inspector' : this.providerManager || this.pluginManager ? 'modal' : this.permission || this.question ? 'dock' : this.completion?.items.length ? 'picker' : this.isLiveActivity() ? 'activity' : 'prompt'
    return renderFooter({
      width,
      cwd: compactPath(this.options.cwd),
      context,
      theme: this.theme,
      capability: this.colorCapability,
      vim: this.vimMode,
      turnActive: this.turnActive,
    })
  }
}
function paintOptionBackground(value: string, theme: Theme, capability: ColorCapability) {
  return paint(value.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''), { fg: theme.text, bg: theme.selection, capability, attrs: { bold: true } })
}
function stripPluginManagerChrome(value: string) {
  // Keep the plugin manager's semantic row backgrounds intact. The modal
  // frame owns the outer border/surface, but selected rows still need their
  // background to survive so the picker remains visually obvious.
  return value
    .replace(/^(?:\s*│\s?)+/, '')
    .replace(/\s+$/, '')
}

function stripModalChrome(value: string) {
  return value
    .replace(/\x1b\[48;5;(235|236)m/g, '')
    .replace(/\x1b\[39m/g, '\x1b[39m')
    .replace(/\x1b\[0m\x1b\[48;5;(235|236)m/g, '\x1b[0m')
}



function appendScrollRail(row: string, ratio: number, width: number) {
  const plain = visibleAnsiWidth(row)
  const position = Math.max(0, Math.min(1, ratio))
  const rail = position <= 0 ? '▲' : position >= 1 ? '▼' : '│'
  if (plain >= width) return `${clip(row, Math.max(1, width - 1))}${DIM}${rail}${RESET}`
  return `${row}${' '.repeat(Math.max(0, width - plain - 1))}${DIM}${rail}${RESET}`
}

function cursorBlock() {
  // Explicit background cursor: unlike a terminal hardware caret this is
  // part of the frame, so it cannot drift to a line below the composer.
  return '\x1b[7m \x1b[27m'
}

function paintCursor(text: string, column: number) {
  let used = 0
  const chars = Array.from(text)
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!
    const w = widthOf(ch)
    if (column < used + w) {
      // Use inverse video so the cursor is visible on stock ANSI terminals
      // and remains portable across Termux color palettes.
      return `${chars.slice(0, i).join('')}\x1b[7m${ch}\x1b[27m${chars.slice(i + 1).join('')}`
    }
    used += w
  }
  return `${text}${cursorBlock()}`
}

function ellipsize(value: string, maxWidth: number) {
  if (visibleAnsiWidth(value) <= maxWidth) return value
  if (maxWidth <= 1) return '…'
  return `${clip(value, maxWidth - 1)}…`
}

function safeJson(value: unknown, maxLength = 260) {
  try {
    const s = JSON.stringify(value)
    const limit = Math.max(40, maxLength)
    return s && s.length > limit ? `${s.slice(0, limit - 3)}...` : s || '{}'
  } catch { return '{}' }
}

function padFooter(value: string, width: number) {
  return `${value}${' '.repeat(Math.max(0, width - visibleAnsiWidth(value)))}`
}

function toolSummary(name: string, argsJson: string) {
  try {
    const args = JSON.parse(argsJson || '{}')
    if (name === 'bash' || name === 'shell') return `$ ${String(args.command || '')}`
    if (typeof args.path === 'string') return args.path
    if (typeof args.file === 'string') return args.file
    if (typeof args.pattern === 'string') return `/${args.pattern}/`
    if (typeof args.query === 'string') return args.query
  } catch {}
  return argsJson || '{}'
}

function providerLabel(provider: string) {
  if (!provider) return 'Provider'
  return getProviderDescriptor(provider)?.label || provider
}

function shortTitle(title: string) {
  const first = title.split(/[\\/]/).filter(Boolean).pop() || title || 'Session'
  return first.length > 46 ? `${first.slice(0, 43)}...` : first
}
