import type { MarketplacePluginEntry, MarketplaceSource, PluginState } from '../../plugins/marketplace-types.js'
import type { SkillDescriptor, SkillDetails } from '../../skills/catalog.js'
import { widthOf } from './text-input.js'
import { background, foreground } from '../../design-system/ansi.js'
import { getTheme } from '../../design-system/theme.js'
import type { ColorCapability, Theme } from '../../design-system/types.js'
import { buildDiscoverItems } from './extensions-hub.js'

const RESET = '\x1b[0m'
const DIM = '\x1b[2m'
const BOLD = '\x1b[1m'
const CYAN = '\x1b[36m'
const GREEN = '\x1b[32m'
const YELLOW = '\x1b[33m'
const RED = '\x1b[31m'
const WHITE = '\x1b[37m'
const BG = '\x1b[48;5;235m'
const BG2 = '\x1b[48;5;236m'
const BORDER = '\x1b[38;5;67m'
const SELECT = '\x1b[48;5;60m'

export type PluginUIPlugin = PluginState & {
  components: { commands: number; agents: number; skills: number; mcp: number; hooks: number }
}

export type MarketplaceUI = {
  name: string
  owner: string
  description?: string
  source: MarketplaceSource
  status: 'ready' | 'broken'
  lastUpdated?: string
  revision?: string
  digest?: string
  plugins: MarketplacePluginEntry[]
  installLocation: string
}

export type SkillRegistryUI = {
  id: string
  url: string
  stale?: boolean
  error?: string
  skillCount: number
  lastFetchedAt?: string
}

export type DiscoverItemUI = {
  id: string
  kind: 'skills-sh' | 'popular-skill' | 'registry-skill' | 'marketplace-plugin'
  name: string
  title: string
  description: string
  category: string
  tags: string[]
  trust: string
  badge: string
  sourceLabel: string
  version?: string
  installed: boolean
  slug?: string
  registryId?: string
  skillId?: string
  marketplace?: string
  pluginName?: string
  skillsShSource?: string
  skillsShSkillId?: string
  skillsShUrl?: string
  installs?: number
}

export type MCPServerUI = {
  name: string
  transport: 'stdio' | 'http'
  state: string
  toolCount: number
  resourceCount?: number
  promptCount?: number
  enabled?: boolean
  plugin?: boolean
  protocolEra?: string
  error?: string
  serverInfo?: { name?: string; version?: string }
}

export type PluginManagerSnapshot = {
  plugins: PluginUIPlugin[]
  marketplaces: MarketplaceUI[]
  skills: SkillDescriptor[]
  discover?: DiscoverItemUI[]
  mcp?: MCPServerUI[]
  skillRegistries?: SkillRegistryUI[]
}

export type PluginManagerCallbacks = {
  refresh: () => Promise<PluginManagerSnapshot>
  togglePlugin: (marketplace: string, plugin: string, enabled: boolean) => Promise<void>
  removePlugin: (marketplace: string, plugin: string) => Promise<void>
  installPlugin: (marketplace: string, plugin: string, confirmed: boolean) => Promise<{ requiresConfirmation?: boolean; message?: string }>
  refreshMarketplace: (name: string) => Promise<void>
  removeMarketplace: (name: string) => Promise<void>
  skillDetails: (id: string) => Promise<SkillDetails | undefined>
  installPopularSkill?: (slug: string) => Promise<{ message?: string }>
  installSkillsSh?: (source: string, skillId: string) => Promise<{ message?: string }>
  searchSkillsSh?: (query: string) => Promise<DiscoverItemUI[]>
  installRegistrySkill?: (registryId: string, skillId: string, confirmed: boolean) => Promise<{ message?: string }>
  toggleMcp?: (name: string, connect: boolean) => Promise<{ message?: string }>
  reconnectMcp?: (name: string) => Promise<{ message?: string }>
  removeMcp?: (name: string) => Promise<{ message?: string }>
}

export type PluginManagerMode = 'plugins' | 'marketplaces' | 'skills' | 'discover' | 'mcp'
const TAB_ORDER: readonly PluginManagerMode[] = ['plugins', 'marketplaces', 'skills', 'discover', 'mcp']
type View = 'list' | 'detail' | 'confirm-trust' | 'confirm-remove'

type Row = { label: string; secondary?: string; value?: string }

function clip(text: string, max: number): string {
  if (max <= 0) return ''
  if (widthOf(text) <= max) return text
  if (max <= 1) return text.slice(0, max)
  let out = ''
  let used = 0
  for (const ch of Array.from(text)) {
    const w = widthOf(ch)
    if (used + w > max - 1) break
    out += ch
    used += w
  }
  return `${out}…`
}

function padRow(text: string, width: number): string {
  const plain = widthOf(text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''))
  return `${text}${' '.repeat(Math.max(0, width - plain))}`
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase()
}

function sourceLabel(source: MarketplaceSource): string {
  switch (source.source) {
    case 'github': return `github:${source.repo}${source.ref ? `@${source.ref}` : ''}${source.sha ? `#${source.sha.slice(0, 8)}` : ''}`
    case 'git': return `git:${source.url}${source.ref ? `@${source.ref}` : ''}${source.sha ? `#${source.sha.slice(0, 8)}` : ''}`
    case 'url': return `url:${source.url}`
    case 'directory': return `dir:${source.path}`
    case 'file': return `file:${source.path}`
  }
}

function pluginSourceLabel(entry: MarketplacePluginEntry): string {
  if (typeof entry.source === 'string') return `local:${entry.source}`
  if (entry.source.source === 'github') return `github:${entry.source.repo}${entry.source.ref ? `@${entry.source.ref}` : ''}`
  if (entry.source.source === 'git') return `git:${entry.source.url}${entry.source.ref ? `@${entry.source.ref}` : ''}`
  if (entry.source.source === 'git-subdir') return `git:${entry.source.url}:${entry.source.path}${entry.source.ref ? `@${entry.source.ref}` : ''}`
  if (entry.source.source === 'url') return `url:${entry.source.url}`
  return `${entry.source.source}:${entry.source.package}`
}

function digestShort(digest?: string): string {
  if (!digest) return 'none'
  return digest.startsWith('sha256:') ? `sha256:${digest.slice(7, 19)}…` : clip(digest, 22)
}

function stateLabel(plugin: PluginUIPlugin): { text: string; tone: string } {
  if (plugin.status === 'broken') return { text: 'BROKEN', tone: RED }
  if (plugin.status === 'orphaned') return { text: 'ORPHANED', tone: RED }
  if (plugin.status === 'update-available') return { text: 'UPDATE', tone: YELLOW }
  if (plugin.enabled === false) return { text: 'DISABLED', tone: DIM }
  return { text: 'ENABLED', tone: GREEN }
}

function mcpStateBadge(server: MCPServerUI): { text: string; dot: string; tone: string } {
  const s = (server.state || '').toLowerCase()
  if (s === 'connected' || s === 'ready') return { text: 'CONNECTED', dot: '●', tone: GREEN }
  if (s === 'connecting' || s === 'reconnecting' || s === 'starting') return { text: 'CONNECTING', dot: '◐', tone: YELLOW }
  if (s === 'needs_auth' || s === 'auth_required' || s === 'unauthorized') return { text: 'AUTH', dot: '→', tone: YELLOW }
  if (s === 'failed' || s === 'error') return { text: 'FAILED', dot: '✗', tone: RED }
  if (s === 'disabled' || server.enabled === false) return { text: 'DISABLED', dot: '○', tone: DIM }
  return { text: s ? s.toUpperCase() : 'IDLE', dot: '○', tone: DIM }
}

export class PluginManagerController {
  private mode: PluginManagerMode
  private view: View = 'list'
  private selected = 0
  private query = ''
  private searching = false
  private busy = false
  private message = ''
  private messageTone: 'info' | 'warn' | 'error' = 'info'
  private selectedSkillDetails?: SkillDetails
  private marketplacePluginSelected = 0
  private marketplacePluginDetail = false
  private pluginSearch = ''
  private liveDiscoverResults: DiscoverItemUI[] = []
  private liveDiscoverQuery = ''
  private trustTarget?: {
    kind: 'plugin' | 'registry-skill' | 'skills-sh'
    marketplace?: string
    plugin?: string
    registryId?: string
    skillId?: string
    skillsShSource?: string
    skillsShSkillId?: string
    action: 'install' | 'update'
  }
  private removeTarget?: {
    kind: 'plugin' | 'marketplace' | 'mcp'
    marketplace?: string
    plugin?: string
    mcpName?: string
  }
  private snapshot: PluginManagerSnapshot
  private lastHeight = 24
  private readonly theme: Theme
  private readonly capability: ColorCapability

  constructor(private readonly callbacks: PluginManagerCallbacks, snapshot: PluginManagerSnapshot, mode: PluginManagerMode = 'plugins', initialQuery = '', theme?: Theme, capability?: ColorCapability) {
    this.snapshot = snapshot
    this.mode = mode
    this.query = initialQuery
    this.theme = theme ?? getTheme()
    this.capability = capability ?? 'truecolor'
  }

  private c(hex: string, bg = false): string {
    return bg ? background(hex, this.capability) : foreground(hex, this.capability)
  }

  private get bg(): string { return this.c(this.theme.surface, true) }
  private get bg2(): string { return this.c(this.theme.surface, true) }
  private get border(): string { return this.c(this.theme.border) }
  private get selectBg(): string { return this.c(this.theme.selection, true) }
  private get accent(): string { return this.c(this.theme.accent) }
  private get ok(): string { return this.c(this.theme.success) }
  private get warn(): string { return this.c(this.theme.warning) }
  private get err(): string { return this.c(this.theme.error) }
  private get textColor(): string { return this.c(this.theme.text) }
  private get muted(): string { return this.c(this.theme.muted) }

  getMode(): PluginManagerMode { return this.mode }
  getSelectedIndex(): number { return this.selected }
  getQuery(): string { return this.query }
  isSearching(): boolean { return this.searching }

  private allDiscoverItems(): DiscoverItemUI[] {
    const base = this.snapshot.discover || buildDiscoverItems(this.snapshot.plugins, this.snapshot.marketplaces, this.snapshot.skills)
    if (!this.liveDiscoverResults.length || !this.query.trim()) return base
    const seen = new Set<string>()
    const merged: DiscoverItemUI[] = []
    for (const item of [...this.liveDiscoverResults, ...base]) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      merged.push(item)
    }
    return merged
  }

  private allMcpServers(): MCPServerUI[] {
    return this.snapshot.mcp || []
  }

  private setMessage(text: string, tone: 'info' | 'warn' | 'error' = 'info') {
    this.message = text
    this.messageTone = tone
  }

  private switchMode(next: PluginManagerMode) {
    this.mode = next
    this.view = 'list'
    this.query = ''
    this.pluginSearch = ''
    this.selected = 0
    this.marketplacePluginSelected = 0
    this.marketplacePluginDetail = false
    this.selectedSkillDetails = undefined
    this.liveDiscoverResults = []
    this.liveDiscoverQuery = ''
  }

  private filteredPlugins(): PluginUIPlugin[] {
    const q = normalize(this.query)
    return [...this.snapshot.plugins]
      .filter(p => !q || normalize(`${p.plugin} ${p.marketplace} ${p.status} ${p.version || ''} ${p.error || ''}`).includes(q))
      .sort((a, b) => a.plugin.localeCompare(b.plugin) || a.marketplace.localeCompare(b.marketplace))
  }

  private filteredMarketplaces(): MarketplaceUI[] {
    const q = normalize(this.query)
    return [...this.snapshot.marketplaces]
      .filter(m => !q || normalize(`${m.name} ${m.owner} ${m.description || ''} ${sourceLabel(m.source)} ${m.plugins.map(p => `${p.name} ${p.description || ''} ${(p.tags || []).join(' ')}`).join(' ')}`).includes(q))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  private filteredSkills(): SkillDescriptor[] {
    const q = normalize(this.query)
    return [...this.snapshot.skills]
      .filter(s => !q || normalize(`${s.id} ${s.name} ${s.description} ${s.source} ${s.pluginId || ''} ${s.marketplace || ''} ${s.category || ''} ${(s.tags || []).join(' ')}`).includes(q))
      .sort((a, b) => a.id.localeCompare(b.id))
  }

  private filteredDiscover(): DiscoverItemUI[] {
    const q = normalize(this.query)
    return [...this.allDiscoverItems()]
      .filter(item => !q || normalize(`${item.name} ${item.title} ${item.description} ${item.category} ${item.tags.join(' ')} ${item.sourceLabel} ${item.badge}`).includes(q))
  }

  private filteredMcp(): MCPServerUI[] {
    const q = normalize(this.query)
    return [...this.allMcpServers()]
      .filter(s => !q || normalize(`${s.name} ${s.transport} ${s.state} ${s.error || ''}`).includes(q))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  private rows(): unknown[] {
    if (this.mode === 'plugins') return this.filteredPlugins()
    if (this.mode === 'marketplaces') return this.filteredMarketplaces()
    if (this.mode === 'skills') return this.filteredSkills()
    if (this.mode === 'discover') return this.filteredDiscover()
    return this.filteredMcp()
  }

  private clampSelection() {
    const length = this.rows().length
    if (length === 0) { this.selected = 0; return }
    this.selected = Math.max(0, Math.min(this.selected, length - 1))
  }

  private currentMarketplace(): MarketplaceUI | undefined {
    return this.filteredMarketplaces()[this.selected]
  }

  private marketplacePluginRows(marketplace: MarketplaceUI): MarketplacePluginEntry[] {
    const q = normalize(this.pluginSearch)
    return marketplace.plugins.filter(p => !q || normalize(`${p.name} ${p.description || ''} ${p.category || ''} ${(p.tags || []).join(' ')}`).includes(q))
  }

  private currentMarketplacePluginRows(): MarketplacePluginEntry[] {
    const marketplace = this.currentMarketplace()
    return marketplace ? this.marketplacePluginRows(marketplace) : []
  }

  async refresh(preserveMessage?: string) {
    this.busy = true
    try {
      this.snapshot = await this.callbacks.refresh()
      this.clampSelection()
      if (preserveMessage) this.setMessage(preserveMessage, 'info')
      else this.setMessage('Refreshed extensions hub')
    } catch (error) {
      this.setMessage(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      this.busy = false
    }
  }

  private tabCounts(): Record<PluginManagerMode, number> {
    return {
      plugins: this.snapshot.plugins.length,
      marketplaces: this.snapshot.marketplaces.length,
      skills: this.snapshot.skills.length,
      discover: this.allDiscoverItems().length,
      mcp: this.allMcpServers().length,
    }
  }

  private renderTabBar(width: number): string {
    const counts = this.tabCounts()
    const tabs: Array<{ mode: PluginManagerMode; key: string; label: string; short: string }> = [
      { mode: 'plugins', key: '1', label: 'Plugins', short: 'Plg' },
      { mode: 'marketplaces', key: '2', label: 'Marketplaces', short: 'Mkt' },
      { mode: 'skills', key: '3', label: 'Skills', short: 'Skl' },
      { mode: 'discover', key: '4', label: 'Discover', short: 'Dsc' },
      { mode: 'mcp', key: '5', label: 'MCP', short: 'MCP' },
    ]
    const fullPlain = tabs.map(t => ` ${t.key} ${t.label} (${counts[t.mode]}) `).join('·')
    const compact = widthOf(fullPlain) > width
    const parts = tabs.map(tab => {
      const count = counts[tab.mode]
      const text = compact ? `${tab.key} ${tab.short}(${count})` : `${tab.key} ${tab.label} (${count})`
      if (tab.mode === this.mode) {
        return `${this.selectBg}${BOLD}${this.accent} ${text} ${RESET}`
      }
      return `${this.muted} ${text} ${RESET}`
    })
    return parts.join(`${this.muted}·${RESET}`)
  }

  private renderSearchBar(width: number): string {
    const activeQuery = (this.mode === 'marketplaces' && this.view === 'detail' && !this.marketplacePluginDetail)
      ? this.pluginSearch
      : this.query
    const placeholder = this.mode === 'discover'
      ? 'Press / to search skills.sh (Enter for live search)…'
      : this.mode === 'mcp'
        ? 'Press / to filter MCP servers…'
        : this.mode === 'skills'
          ? 'Press / to search installed skills…'
          : this.mode === 'marketplaces'
            ? 'Press / to search marketplaces…'
            : 'Press / to search installed plugins…'
    if (this.searching) {
      return `${this.accent}${BOLD}/${RESET} ${this.textColor}${clip(activeQuery, Math.max(8, width - 8))}${RESET}${this.accent}▌${RESET}`
    }
    if (activeQuery) {
      return `${this.accent}/${RESET} ${this.textColor}${clip(activeQuery, Math.max(8, width - 16))}${RESET} ${this.muted}(/ edit · Esc clear)${RESET}`
    }
    return `${this.muted}${clip(placeholder, Math.max(8, width - 2))}${RESET}`
  }

  private headerTitle(): string {
    if (this.mode === 'plugins') return 'Extensions · Plugins'
    if (this.mode === 'marketplaces') return 'Extensions · Marketplaces'
    if (this.mode === 'skills') return 'Extensions · Skills'
    if (this.mode === 'discover') return 'Extensions · Discover'
    return 'Extensions · MCP Servers'
  }

  private headerSubtitle(): string {
    const counts = this.tabCounts()
    if (this.mode === 'plugins') {
      const enabled = this.snapshot.plugins.filter(p => p.status === 'installed' && p.enabled !== false).length
      return `${enabled} enabled · ${counts.plugins} installed · Tab or 1-5 to switch`
    }
    if (this.mode === 'marketplaces') {
      const regs = this.snapshot.skillRegistries?.length || 0
      return `${counts.marketplaces} marketplace(s)${regs ? ` · ${regs} skill registr${regs === 1 ? 'y' : 'ies'}` : ''} · Tab or 1-5 to switch`
    }
    if (this.mode === 'skills') {
      return `${counts.skills} discovered skill(s) · Enter to inspect · Tab or 1-5 to switch`
    }
    if (this.mode === 'discover') {
      const installed = this.allDiscoverItems().filter(i => i.installed).length
      return `${counts.discover} skills.sh & marketplace items (${installed} installed) · / search · i install`
    }
    const connected = this.allMcpServers().filter(s => s.state === 'connected' || s.state === 'ready').length
    return `${connected}/${counts.mcp} MCP server(s) connected · Space/e toggle · Tab or 1-5`
  }

  private headerSummary(): string {
    const counts = this.tabCounts()
    if (this.mode === 'plugins') return `Plugin manager · ${counts.plugins} installed · ${counts.marketplaces} marketplaces · ${counts.skills} skills · ${counts.mcp} mcp`
    if (this.mode === 'marketplaces') return `Marketplace browser · ${counts.marketplaces} registered · ${counts.discover} discoverable`
    if (this.mode === 'skills') return `Skill browser · ${counts.skills} available · ${counts.discover} popular/discoverable`
    if (this.mode === 'discover') return `Discover · ${counts.discover} popular skills & marketplace plugins`
    return `MCP servers · ${counts.mcp} configured`
  }

  private renderListRow(index: number, width: number, selected: boolean, framed = false): string {
    const inner = Math.max(20, width)
    const prefix = selected ? '▸ ' : '  '
    const bg = selected ? this.selectBg : (framed ? '' : this.bg)
    const rowEnd = framed ? RESET : `${bg}${RESET}`
    const pad = (line: string) => framed ? padRow(line, inner) : padRow(line, inner)

    if (this.mode === 'plugins') {
      const item = this.filteredPlugins()[index]
      if (!item) return ''
      const state = stateLabel(item)
      const comp = item.components
      const counts = `cmd:${comp.commands} agt:${comp.agents} skl:${comp.skills} mcp:${comp.mcp} hk:${comp.hooks}`
      const leftWidth = Math.max(12, Math.floor(inner * 0.42))
      const left = clip(`${item.plugin}@${item.marketplace}`, leftWidth).padEnd(leftWidth)
      const mid = clip(state.text.padEnd(8), 8)
      const right = clip(`${item.version ? `v${item.version} ` : ''}${counts}`, Math.max(8, inner - leftWidth - 14))
      return `${bg}${selected ? BOLD : ''}${this.textColor}${pad(`${prefix}${left}  ${state.tone}${mid}${RESET}${bg}${this.textColor}  ${this.muted}${right}`)}${rowEnd}`
    }

    if (this.mode === 'marketplaces') {
      const item = this.filteredMarketplaces()[index]
      if (!item) return ''
      const leftWidth = Math.max(12, Math.floor(inner * 0.34))
      const left = clip(item.name, leftWidth).padEnd(leftWidth)
      const status = item.status === 'ready' ? `${this.ok}READY ${RESET}${bg}` : `${this.err}BROKEN${RESET}${bg}`
      const right = clip(`${item.plugins.length} plugins · ${sourceLabel(item.source)}`, Math.max(10, inner - leftWidth - 12))
      return `${bg}${selected ? BOLD : ''}${this.textColor}${pad(`${prefix}${left}  ${status}  ${this.muted}${right}`)}${rowEnd}`
    }

    if (this.mode === 'skills') {
      const item = this.filteredSkills()[index]
      if (!item) return ''
      const leftWidth = Math.max(14, Math.floor(inner * 0.34))
      const left = clip(item.id, leftWidth).padEnd(leftWidth)
      const src = clip(item.source.padEnd(8), 8)
      const right = clip(item.description, Math.max(10, inner - leftWidth - 14))
      return `${bg}${selected ? BOLD : ''}${this.textColor}${pad(`${prefix}${left}  ${this.accent}${src}${RESET}${bg}  ${this.muted}${right}`)}${rowEnd}`
    }

    if (this.mode === 'discover') {
      const item = this.filteredDiscover()[index]
      if (!item) return ''
      const nameWidth = Math.max(14, Math.floor(inner * 0.28))
      const badgeWidth = 11
      const left = clip(item.name, nameWidth)
      const badgeTone = item.installed
        ? this.ok
        : item.kind === 'skills-sh' || item.kind === 'popular-skill'
          ? this.accent
          : item.kind === 'registry-skill'
            ? this.ok
            : this.warn
      const badgeText = item.installed ? '✓ INSTALLED' : item.badge
      const badge = clip(badgeText, badgeWidth).padEnd(badgeWidth)
      const desc = clip(item.description, Math.max(10, inner - nameWidth - badgeWidth - 8))
      return `${bg}${selected ? BOLD : ''}${this.textColor}${pad(`${prefix}${left.padEnd(nameWidth)}  ${badgeTone}${badge}${RESET}${bg}  ${this.muted}${desc}`)}${rowEnd}`
    }

    const server = this.filteredMcp()[index]
    if (!server) return ''
    const badge = mcpStateBadge(server)
    const nameWidth = Math.max(14, Math.floor(inner * 0.30))
    const statusWidth = 12
    const left = clip(server.name, nameWidth)
    const statusText = `${badge.dot} ${badge.text}`
    const status = clip(statusText, statusWidth).padEnd(statusWidth)
    const detail = server.error
      ? `${this.err}${clip(server.error, Math.max(10, inner - nameWidth - statusWidth - 8))}`
      : `${this.muted}${clip(`${server.transport} · ${server.toolCount} tool(s)${server.promptCount ? ` · ${server.promptCount} prompt(s)` : ''}${server.plugin ? ' · plugin' : ''}`, Math.max(10, inner - nameWidth - statusWidth - 8))}`
    return `${bg}${selected ? BOLD : ''}${this.textColor}${pad(`${prefix}${left.padEnd(nameWidth)}  ${badge.tone}${status}${RESET}${bg}  ${detail}`)}${rowEnd}`
  }

  private detailRows(height = 24): Row[] {
    if (this.mode === 'plugins') {
      const item = this.filteredPlugins()[this.selected]
      if (!item) return [{ label: 'Selection', value: 'No plugin selected' }]
      const comp = item.components
      const rows: Row[] = [
        { label: 'Plugin', value: `${item.plugin}@${item.marketplace}` },
        { label: 'Status', value: `${stateLabel(item).text} (${item.status})` },
        { label: 'Version', value: item.version || 'unversioned' },
        { label: 'Marketplace', value: item.marketplace },
        { label: 'Revision', value: item.revision ? item.revision.slice(0, 12) : 'none' },
        { label: 'Digest', value: digestShort(item.digest) },
        { label: 'Components', value: `commands:${comp.commands} agents:${comp.agents} skills:${comp.skills} mcp:${comp.mcp} hooks:${comp.hooks}` },
        { label: 'Location', value: item.installPath || 'not installed' },
      ]
      if (item.error) rows.push({ label: 'Error', value: item.error })
      rows.push({ label: 'Actions', value: 'e enable/disable · u update · x remove · Esc back' })
      return rows
    }

    if (this.mode === 'marketplaces') {
      const marketplace = this.currentMarketplace()
      if (!marketplace) return [{ label: 'Selection', value: 'No marketplace selected' }]
      if (this.marketplacePluginDetail) {
        const entry = this.currentMarketplacePluginRows()[this.marketplacePluginSelected]
        if (!entry) return [{ label: 'Plugin', value: 'No plugin selected' }]
        const installed = this.snapshot.plugins.find(p => p.id === `${entry.name}@${marketplace.name}`)
        return [
          { label: 'Plugin', value: `${entry.name}@${marketplace.name}` },
          { label: 'Version', value: entry.version || 'unversioned' },
          { label: 'Status', value: installed ? `${stateLabel(installed).text} (${installed.status})` : 'not installed' },
          { label: 'Category', value: entry.category || 'uncategorized' },
          { label: 'Tags', value: entry.tags?.length ? entry.tags.join(', ') : 'none' },
          { label: 'Source', value: pluginSourceLabel(entry) },
          { label: 'Strict', value: entry.strict === false ? 'false (marketplace manifest)' : 'true' },
          { label: 'Description', value: entry.description || 'No description provided' },
          { label: 'Actions', value: 'i install with trust confirmation · Esc back to plugin list' },
        ]
      }
      if (height <= 20) {
        return [
          { label: 'Marketplace', value: `${marketplace.name} (${marketplace.owner})` },
          { label: 'Status', value: `${marketplace.status} · ${marketplace.plugins.length} plugins · ${marketplace.lastUpdated || 'never'}` },
          { label: 'Source', value: sourceLabel(marketplace.source) },
        ]
      }
      return [
        { label: 'Marketplace', value: marketplace.name },
        { label: 'Owner', value: marketplace.owner },
        { label: 'Status', value: marketplace.status },
        { label: 'Source', value: sourceLabel(marketplace.source) },
        { label: 'Updated', value: marketplace.lastUpdated || 'never' },
        { label: 'Revision', value: marketplace.revision ? marketplace.revision.slice(0, 12) : 'none' },
        { label: 'Digest', value: digestShort(marketplace.digest) },
        { label: 'Description', value: marketplace.description || 'No description provided' },
      ]
    }

    if (this.mode === 'discover') {
      const item = this.filteredDiscover()[this.selected]
      if (!item) return [{ label: 'Selection', value: 'No item selected' }]
      const kindLabel = item.kind === 'skills-sh'
        ? 'Agent Skill folder (skills.sh — clones SKILL.md + references/scripts/examples)'
        : item.kind === 'popular-skill'
          ? 'Pure Skill (Curated — zero plugin permissions)'
          : item.kind === 'registry-skill'
            ? 'Pure Skill (Registry — zero plugin permissions)'
            : 'Marketplace Plugin'
      const rows: Row[] = [
        { label: 'Name', value: item.title },
        { label: 'Type', value: kindLabel },
        { label: 'Status', value: item.installed ? 'Installed ✓' : 'Available to install' },
        { label: 'Trust', value: `${item.trust}${item.badge ? ` · ${item.badge}` : ''}${item.version ? ` · v${item.version}` : ''}` },
        { label: 'Source', value: item.sourceLabel },
      ]
      if (item.skillsShUrl) rows.push({ label: 'Directory', value: item.skillsShUrl })
      rows.push({ label: 'Description', value: item.description })
      rows.push({ label: 'Actions', value: item.installed ? 'Already installed · Esc back' : 'i install now · Esc back' })
      return rows
    }

    if (this.mode === 'mcp') {
      const server = this.filteredMcp()[this.selected]
      if (!server) return [{ label: 'Selection', value: 'No MCP server selected' }]
      const badge = mcpStateBadge(server)
      const rows: Row[] = [
        { label: 'Server', value: server.name },
        { label: 'Status', value: `${badge.dot} ${badge.text}` },
        { label: 'Transport', value: server.transport },
        { label: 'Capabilities', value: `${server.toolCount} tool(s) · ${server.resourceCount || 0} resource(s) · ${server.promptCount || 0} prompt(s)` },
        { label: 'Origin', value: server.plugin ? 'Plugin-managed MCP server' : 'User-configured MCP server' },
      ]
      if (server.serverInfo?.name) {
        rows.push({ label: 'Server info', value: `${server.serverInfo.name}${server.serverInfo.version ? ` v${server.serverInfo.version}` : ''}` })
      }
      if (server.protocolEra) rows.push({ label: 'Protocol', value: server.protocolEra })
      if (server.error) rows.push({ label: 'Error', value: server.error })
      if (badge.text === 'AUTH') {
        rows.push({ label: 'Sign in', value: `Run /mcp auth ${server.name} in chat to complete OAuth` })
      }
      rows.push({ label: 'Actions', value: 'e/Space toggle connect · r reconnect · x remove · Esc back' })
      return rows
    }

    const skill = this.filteredSkills()[this.selected]
    const details = this.selectedSkillDetails
    if (!skill) return [{ label: 'Selection', value: 'No skill selected' }]
    return [
      { label: 'Skill', value: skill.id },
      { label: 'Source', value: skill.source },
      { label: 'Description', value: skill.description },
      { label: 'Plugin', value: skill.pluginId || 'standalone' },
      { label: 'Invocable', value: skill.userInvocable === false ? 'model-only' : `yes (/${skill.name} or /skill ${skill.id})` },
      { label: 'File', value: details?.path || 'loading…' },
      { label: 'SHA-256', value: details ? digestShort(details.sha256) : 'loading…' },
      { label: 'Frontmatter', value: details ? Object.keys(details.frontmatter).join(', ') || 'none' : 'loading…' },
      { label: 'Warnings', value: details?.warnings?.length ? details.warnings.join('; ') : 'none' },
    ]
  }

  private renderFooterText(): string {
    if (this.searching) return 'Type to filter · Enter apply · Backspace delete · Esc cancel'
    if (this.view === 'confirm-trust') return 'y confirm & install · n/Esc cancel'
    if (this.view === 'confirm-remove') return 'y confirm removal · n/Esc cancel'
    if (this.view === 'detail') {
      if (this.mode === 'plugins') return 'e toggle · u update · x remove · Esc back'
      if (this.mode === 'marketplaces') return this.marketplacePluginDetail ? 'i install · Esc back' : '↑↓ select · Enter plugin · / filter · i install · r refresh · d remove · Esc back'
      if (this.mode === 'discover') return 'i install · Esc back'
      if (this.mode === 'mcp') return 'e/Space toggle · r reconnect · x remove · Esc back'
      return 'r reload details · Esc back'
    }
    if (this.mode === 'discover') return '↑↓ select · Enter details · i install · / search · Tab/1-5 tabs · Esc close'
    if (this.mode === 'mcp') return '↑↓ select · Space/e toggle · Enter details · r refresh · Tab/1-5 tabs · Esc close'
    return '↑↓ select · Enter details · / search · r refresh · 1-5/Tab switch · q/Esc close'
  }

  private renderBodyLines(innerWidth: number, maxRows: number, framed: boolean): string[] {
    const out: string[] = []
    const bg = framed ? '' : this.bg
    const wrapLine = (text: string) => framed ? padRow(text, innerWidth) : `${this.border}│${bg}${padRow(text, innerWidth)}${this.border}│${RESET}`

    if (this.view === 'confirm-trust' && this.trustTarget) {
      const targetName = this.trustTarget.kind === 'skills-sh'
        ? `${this.trustTarget.skillsShSkillId} from skills.sh (${this.trustTarget.skillsShSource})`
        : this.trustTarget.kind === 'registry-skill'
          ? `${this.trustTarget.skillId} (${this.trustTarget.registryId})`
          : `${this.trustTarget.plugin}@${this.trustTarget.marketplace}`
      const warnLines = [
        `${this.warn}${BOLD}Trust confirmation${RESET}`,
        `${this.textColor}Action: ${this.trustTarget.action} ${targetName}${RESET}`,
        this.trustTarget.kind === 'skills-sh'
          ? `${this.muted}Clones the skill folder (SKILL.md, references, scripts, examples; skips .git & node_modules).${RESET}`
          : this.trustTarget.kind === 'registry-skill'
            ? `${this.muted}Pure skills run as prompt instructions only (no hooks, MCP, or shell execution).${RESET}`
            : `${this.muted}Plugins may add commands, agents, skills, MCP servers, and hooks.${RESET}`,
        `${this.muted}Only install extensions from sources you trust.${RESET}`,
        `${this.ok}Press y to confirm${RESET}${this.muted}, or n / Esc to cancel.${RESET}`,
      ]
      for (const line of warnLines.slice(0, maxRows)) out.push(wrapLine(` ${line}`))
      return out
    }

    if (this.view === 'confirm-remove' && this.removeTarget) {
      const label = this.removeTarget.kind === 'marketplace'
        ? `marketplace ${this.removeTarget.marketplace}`
        : this.removeTarget.kind === 'mcp'
          ? `MCP server ${this.removeTarget.mcpName}`
          : `plugin ${this.removeTarget.plugin}@${this.removeTarget.marketplace}`
      const warnLines = [
        `${this.err}${BOLD}Confirm removal${RESET}`,
        `${this.textColor}Remove ${label}?${RESET}`,
        `${this.muted}This updates your local TermAgent configuration immediately.${RESET}`,
        `${this.err}Press y to remove${RESET}${this.muted}, or n / Esc to cancel.${RESET}`,
      ]
      for (const line of warnLines.slice(0, maxRows)) out.push(wrapLine(` ${line}`))
      return out
    }

    if (this.view === 'detail') {
      const rows = this.detailRows(this.lastHeight)
      if (this.mode === 'marketplaces' && !this.marketplacePluginDetail) {
        const marketplace = this.currentMarketplace()
        const entries = marketplace ? this.marketplacePluginRows(marketplace) : []
        const reserved = entries.length ? 8 : 3
        const maxDetails = Math.max(2, Math.min(rows.length, maxRows - reserved))
        for (const r of rows.slice(0, maxDetails)) {
          const line = ` ${this.accent}${r.label.padEnd(12)}${RESET} ${this.textColor}${clip(r.value || '', Math.max(10, innerWidth - 15))}${RESET}`
          out.push(wrapLine(line))
        }
        if (rows.length > maxDetails) {
          out.push(wrapLine(` ${this.muted}… ${rows.length - maxDetails} detail rows omitted for height${RESET}`))
        }
        if (marketplace) {
          out.push(wrapLine(` ${this.accent}${BOLD}Available plugins · ${entries.length}${this.pluginSearch ? ` · filter: ${this.pluginSearch}` : ''}${RESET}`))
          const availableForPlugins = Math.max(1, maxRows - out.length)
          const visibleCount = Math.min(6, availableForPlugins, entries.length)
          const start = entries.length <= visibleCount ? 0 : Math.min(Math.max(0, this.marketplacePluginSelected - Math.floor(visibleCount / 2)), entries.length - visibleCount)
          for (let i = start; i < Math.min(entries.length, start + visibleCount); i++) {
            const entry = entries[i]!
            const selected = i === this.marketplacePluginSelected
            const installed = this.snapshot.plugins.some(p => p.id === `${entry.name}@${marketplace.name}` && p.status === 'installed')
            const tag = installed ? `${this.ok}INSTALLED${RESET}` : `${this.muted}AVAILABLE${RESET}`
            const rowBg = selected ? this.selectBg : bg
            const nameWidth = Math.max(12, Math.floor(innerWidth * 0.30))
            const desc = clip(entry.description || '', Math.max(8, innerWidth - nameWidth - 16))
            const content = `${selected ? '▸ ' : '  '}${clip(entry.name, nameWidth).padEnd(nameWidth)}  ${tag}${rowBg}  ${this.muted}${desc}`
            out.push(framed ? `${rowBg}${padRow(content, innerWidth)}${RESET}` : `${this.border}│${rowBg}${padRow(content, innerWidth)}${this.border}│${RESET}`)
          }
          if (!entries.length) out.push(wrapLine(` ${this.muted}No matching plugins in this marketplace.${RESET}`))
        }
        return out
      }

      const maxDetails = Math.max(1, maxRows)
      for (const r of rows.slice(0, maxDetails)) {
        const line = ` ${this.accent}${r.label.padEnd(12)}${RESET} ${this.textColor}${clip(r.value || '', Math.max(10, innerWidth - 15))}${RESET}`
        out.push(wrapLine(line))
      }
      return out
    }

    // List view
    const list = this.rows()
    if (!list.length) {
      const emptyMsg = this.query
        ? `No ${this.mode} match "${this.query}". Press / to edit or Esc to clear.`
        : this.mode === 'plugins'
          ? 'No plugins installed yet. Press 4 (Discover) or 2 (Marketplaces) to browse.'
          : this.mode === 'marketplaces'
            ? 'No marketplaces registered yet. Add one with /marketplace or press 4 for Popular Skills.'
            : this.mode === 'skills'
              ? 'No skills installed yet. Press 4 (Discover) to browse and install popular skills!'
              : this.mode === 'mcp'
                ? 'No MCP servers configured. Add one in chat with /mcp add <name> <json-config>.'
                : 'No discoverable items available.'
      out.push(wrapLine(` ${this.muted}${clip(emptyMsg, Math.max(10, innerWidth - 2))}${RESET}`))

      // In marketplaces tab, also show configured skill registries if any exist!
      if (this.mode === 'marketplaces' && this.snapshot.skillRegistries?.length && out.length < maxRows) {
        out.push(wrapLine(''))
        out.push(wrapLine(` ${this.accent}${BOLD}Skill Registries · ${this.snapshot.skillRegistries.length}${RESET}`))
        for (const reg of this.snapshot.skillRegistries.slice(0, Math.max(0, maxRows - out.length))) {
          const status = reg.error ? `${this.err}ERROR${RESET}` : reg.stale ? `${this.warn}STALE${RESET}` : `${this.ok}READY${RESET}`
          out.push(wrapLine(`   ${clip(reg.id, 18).padEnd(18)}  ${status}  ${this.muted}${reg.skillCount} skills · ${clip(reg.url, Math.max(10, innerWidth - 36))}${RESET}`))
        }
      }
      return out
    }

    const showScroll = list.length > maxRows
    const visibleSlots = showScroll ? Math.max(1, maxRows - 1) : maxRows
    const start = list.length <= visibleSlots
      ? 0
      : Math.min(Math.max(0, this.selected - Math.floor(visibleSlots / 2)), list.length - visibleSlots)
    const end = Math.min(list.length, start + visibleSlots)
    for (let i = start; i < end; i++) {
      const row = this.renderListRow(i, innerWidth, i === this.selected, framed)
      out.push(framed ? row : `${this.border}│${row}${this.border}│${RESET}`)
    }
    if (showScroll) {
      out.push(wrapLine(` ${this.muted}Showing ${start + 1}–${end} of ${list.length} · ↑↓ / PgUp / PgDn${RESET}`))
    }
    return out
  }

  renderDialogContent(width: number, height: number): { title: string; subtitle: string; lines: string[]; footer: string } {
    const innerWidth = Math.max(40, width)
    const safeHeight = Math.max(8, height)
    this.lastHeight = Math.max(20, safeHeight + 6)
    this.clampSelection()

    const lines: string[] = []
    lines.push(this.renderTabBar(innerWidth))
    const showSearch = this.view === 'list' || (this.view === 'detail' && this.mode === 'marketplaces' && !this.marketplacePluginDetail)
    if (showSearch) {
      lines.push(this.renderSearchBar(innerWidth))
    } else if (this.view === 'detail') {
      lines.push(`${this.muted}← Press Esc to return to list${RESET}`)
    }
    if (this.busy || this.message) {
      const tone = this.busy ? this.accent : this.messageTone === 'error' ? this.err : this.messageTone === 'warn' ? this.warn : this.ok
      const text = this.busy ? 'Working…' : this.message
      lines.push(`${tone}${clip(text, innerWidth)}${RESET}`)
    }
    lines.push(`${this.border}${'─'.repeat(innerWidth)}${RESET}`)

    const bodyBudget = Math.max(3, safeHeight - lines.length)
    lines.push(...this.renderBodyLines(innerWidth, bodyBudget, true))

    return {
      title: this.headerTitle(),
      subtitle: this.headerSubtitle(),
      lines,
      footer: this.renderFooterText(),
    }
  }

  render(width: number, height: number): string[] {
    const w = Math.max(40, width)
    const h = Math.max(12, height)
    this.lastHeight = h
    this.clampSelection()
    const inner = w - 2
    const lines: string[] = []

    // Row 0: top border
    lines.push(`${this.border}┌${'─'.repeat(inner)}┐${RESET}`)
    // Row 1: header summary
    lines.push(`${this.border}│${this.bg2}${BOLD}${this.accent}${padRow(` ${clip(this.headerSummary(), inner - 1)}`, inner)}${RESET}${this.border}│${RESET}`)
    // Row 2: visible tab bar
    lines.push(`${this.border}│${this.bg}${padRow(` ${this.renderTabBar(inner - 2)}`, inner)}${RESET}${this.border}│${RESET}`)
    // Row 3: search bar / status
    const statusText = this.busy
      ? `${this.accent}Working…${RESET}`
      : this.message
        ? `${this.messageTone === 'error' ? this.err : this.messageTone === 'warn' ? this.warn : this.ok}${clip(this.message, inner - 2)}${RESET}`
        : this.renderSearchBar(inner - 2)
    lines.push(`${this.border}│${this.bg}${padRow(` ${statusText}`, inner)}${RESET}${this.border}│${RESET}`)
    // Row 4: divider (Row 5 is always first list item -> getSelectedRowTop() === 5!)
    lines.push(`${this.border}├${'─'.repeat(inner)}┤${RESET}`)

    // Body rows (reserve 2 rows at bottom: divider + footer)
    const bodyBudget = Math.max(3, h - lines.length - 2)
    const body = this.renderBodyLines(inner, bodyBudget, false)
    lines.push(...body.slice(0, bodyBudget))
    while (lines.length < h - 2) {
      lines.push(`${this.border}│${this.bg}${' '.repeat(inner)}${RESET}${this.border}│${RESET}`)
    }

    // Bottom footer + closing border (keep total <= h)
    const footer = clip(this.renderFooterText(), inner - 2)
    lines.push(`${this.border}│${this.bg2}${this.muted}${padRow(` ${footer}`, inner)}${RESET}${this.border}│${RESET}`)
    lines.push(`${this.border}└${'─'.repeat(inner)}┘${RESET}`)

    return lines.slice(0, h)
  }

  getSelectedRowTop(): number {
    return 5
  }

  private async triggerDiscoverInstall(item: DiscoverItemUI): Promise<void> {
    if (item.installed) {
      this.setMessage(`${item.name} is already installed.`, 'warn')
      return
    }
    if (item.kind === 'skills-sh' && item.skillsShSource && item.skillsShSkillId) {
      this.trustTarget = { kind: 'skills-sh', skillsShSource: item.skillsShSource, skillsShSkillId: item.skillsShSkillId, action: 'install' }
      this.view = 'confirm-trust'
      return
    }
    if (item.kind === 'popular-skill' && item.slug) {
      if (!this.callbacks.installPopularSkill) {
        this.setMessage('Popular skill installer is unavailable in this mode.', 'warn')
        return
      }
      this.busy = true
      try {
        const res = await this.callbacks.installPopularSkill(item.slug)
        await this.refresh(res.message || `Installed popular skill ${item.name}.`)
      } catch (error) {
        this.setMessage(error instanceof Error ? error.message : String(error), 'error')
      } finally {
        this.busy = false
      }
      return
    }
    if (item.kind === 'registry-skill' && item.registryId && item.skillId) {
      this.trustTarget = { kind: 'registry-skill', registryId: item.registryId, skillId: item.skillId, action: 'install' }
      this.view = 'confirm-trust'
      return
    }
    if (item.kind === 'marketplace-plugin' && item.marketplace && item.pluginName) {
      this.trustTarget = { kind: 'plugin', marketplace: item.marketplace, plugin: item.pluginName, action: 'install' }
      this.view = 'confirm-trust'
    }
  }

  async handleKey(ch: string): Promise<'close' | 'stay'> {
    if (this.view === 'confirm-trust') {
      if (ch === 'escape' || ch === 'n' || ch === 'N') {
        this.trustTarget = undefined
        this.view = this.mode === 'discover' ? 'list' : 'detail'
        this.setMessage('Cancelled.')
        return 'stay'
      }
      if (ch === 'y' || ch === 'Y' || ch === 'enter') {
        const target = this.trustTarget
        this.trustTarget = undefined
        this.view = this.mode === 'discover' ? 'list' : 'detail'
        if (!target) return 'stay'
        this.busy = true
        try {
          if (target.kind === 'skills-sh' && target.skillsShSource && target.skillsShSkillId) {
            if (!this.callbacks.installSkillsSh) throw new Error('skills.sh installer is unavailable.')
            const result = await this.callbacks.installSkillsSh(target.skillsShSource, target.skillsShSkillId)
            await this.refresh(result.message || `Installed ${target.skillsShSkillId} from skills.sh`)
          } else if (target.kind === 'registry-skill' && target.registryId && target.skillId) {
            if (!this.callbacks.installRegistrySkill) throw new Error('Registry skill installer is unavailable.')
            const result = await this.callbacks.installRegistrySkill(target.registryId, target.skillId, true)
            await this.refresh(result.message || `Installed ${target.skillId}`)
          } else if (target.marketplace && target.plugin) {
            const result = await this.callbacks.installPlugin(target.marketplace, target.plugin, true)
            await this.refresh(result.message || `${target.action === 'update' ? 'Updated' : 'Installed'} ${target.plugin}@${target.marketplace}`)
          }
        } catch (error) {
          this.setMessage(error instanceof Error ? error.message : String(error), 'error')
        } finally {
          this.busy = false
        }
        return 'stay'
      }
      return 'stay'
    }

    if (this.view === 'confirm-remove') {
      if (ch === 'escape' || ch === 'n' || ch === 'N') {
        this.removeTarget = undefined
        this.view = 'detail'
        this.setMessage('Cancelled.')
        return 'stay'
      }
      if (ch === 'y' || ch === 'Y' || ch === 'enter') {
        const target = this.removeTarget
        this.removeTarget = undefined
        this.view = 'list'
        if (!target) return 'stay'
        this.busy = true
        try {
          if (target.kind === 'marketplace' && target.marketplace) {
            await this.callbacks.removeMarketplace(target.marketplace)
            await this.refresh(`Removed marketplace ${target.marketplace}`)
          } else if (target.kind === 'mcp' && target.mcpName) {
            if (!this.callbacks.removeMcp) throw new Error('MCP removal is unavailable.')
            const res = await this.callbacks.removeMcp(target.mcpName)
            await this.refresh(res.message || `Removed MCP server ${target.mcpName}`)
          } else if (target.marketplace && target.plugin) {
            await this.callbacks.removePlugin(target.marketplace, target.plugin)
            await this.refresh(`Removed ${target.plugin}@${target.marketplace}`)
          }
        } catch (error) {
          this.setMessage(error instanceof Error ? error.message : String(error), 'error')
        } finally {
          this.busy = false
        }
        return 'stay'
      }
      return 'stay'
    }

    if (this.searching) {
      if (ch === 'escape') { this.searching = false; this.selected = 0; return 'stay' }
      if (ch === 'enter') {
        this.searching = false
        this.selected = 0
        if (this.mode === 'discover' && this.callbacks.searchSkillsSh && this.query.trim().length >= 2 && this.query.trim() !== this.liveDiscoverQuery) {
          this.busy = true
          const q = this.query.trim()
          try {
            const live = await this.callbacks.searchSkillsSh(q)
            this.liveDiscoverResults = live
            this.liveDiscoverQuery = q
            this.setMessage(live.length ? `Found ${live.length} live skills on skills.sh for "${q}"` : `No additional skills.sh matches for "${q}"`)
          } catch (error) {
            this.setMessage(`skills.sh search offline: ${error instanceof Error ? error.message : String(error)}`, 'warn')
          } finally {
            this.busy = false
          }
        }
        return 'stay'
      }
      if (ch === 'backspace') {
        if (this.mode === 'marketplaces' && this.view === 'detail' && !this.marketplacePluginDetail) this.pluginSearch = Array.from(this.pluginSearch).slice(0, -1).join('')
        else this.query = Array.from(this.query).slice(0, -1).join('')
        this.selected = 0
        this.marketplacePluginSelected = 0
        return 'stay'
      }
      if (ch.length === 1 && widthOf(ch) > 0 && ch >= ' ') {
        if (this.mode === 'marketplaces' && this.view === 'detail' && !this.marketplacePluginDetail) this.pluginSearch += ch
        else this.query += ch
        this.selected = 0
        this.marketplacePluginSelected = 0
        return 'stay'
      }
      return 'stay'
    }

    if (ch === 'escape' || ch === 'q') {
      if (this.view === 'detail') {
        if (this.mode === 'marketplaces' && this.marketplacePluginDetail) { this.marketplacePluginDetail = false; return 'stay' }
        this.view = 'list'; this.selectedSkillDetails = undefined; this.pluginSearch = ''; this.marketplacePluginSelected = 0; return 'stay'
      }
      if (ch === 'escape' && this.query) {
        this.query = ''
        this.selected = 0
        return 'stay'
      }
      return 'close'
    }

    if (ch === '/' && (this.view === 'list' || (this.view === 'detail' && this.mode === 'marketplaces' && !this.marketplacePluginDetail))) { this.searching = true; return 'stay' }
    if (ch === '1') { this.switchMode('plugins'); return 'stay' }
    if (ch === '2') { this.switchMode('marketplaces'); return 'stay' }
    if (ch === '3') { this.switchMode('skills'); return 'stay' }
    if (ch === '4') { this.switchMode('discover'); return 'stay' }
    if (ch === '5') { this.switchMode('mcp'); return 'stay' }
    if (this.view === 'list' && (ch === 'tab' || ch === 'right')) {
      const idx = TAB_ORDER.indexOf(this.mode)
      this.switchMode(TAB_ORDER[(idx + 1) % TAB_ORDER.length]!)
      return 'stay'
    }
    if (this.view === 'list' && (ch === 'shift-tab' || ch === 'left')) {
      const idx = TAB_ORDER.indexOf(this.mode)
      this.switchMode(TAB_ORDER[(idx - 1 + TAB_ORDER.length) % TAB_ORDER.length]!)
      return 'stay'
    }

    if (this.mode === 'marketplaces' && this.view === 'detail' && !this.marketplacePluginDetail) {
      const marketplace = this.currentMarketplace()
      const plugins = marketplace ? this.marketplacePluginRows(marketplace) : []
      if (ch === 'up' || ch === 'k') { this.marketplacePluginSelected = Math.max(0, this.marketplacePluginSelected - 1); return 'stay' }
      if (ch === 'down' || ch === 'j') { this.marketplacePluginSelected = Math.min(Math.max(0, plugins.length - 1), this.marketplacePluginSelected + 1); return 'stay' }
      if (ch === 'home') { this.marketplacePluginSelected = 0; return 'stay' }
      if (ch === 'end') { this.marketplacePluginSelected = Math.max(0, plugins.length - 1); return 'stay' }
      if (ch === 'enter' || ch === 'd') { if (plugins[this.marketplacePluginSelected]) this.marketplacePluginDetail = true; return 'stay' }
    }

    if (ch === 'up' || ch === 'k') { this.selected = Math.max(0, this.selected - 1); return 'stay' }
    if (ch === 'down' || ch === 'j') { this.selected = Math.min(Math.max(0, this.rows().length - 1), this.selected + 1); return 'stay' }
    if (ch === 'pageup') {
      const page = this.mode === 'marketplaces' && this.view === 'detail' ? 6 : 8
      if (this.mode === 'marketplaces' && this.view === 'detail' && !this.marketplacePluginDetail) this.marketplacePluginSelected = Math.max(0, this.marketplacePluginSelected - page)
      else this.selected = Math.max(0, this.selected - page)
      return 'stay'
    }
    if (ch === 'pagedown') {
      const page = this.mode === 'marketplaces' && this.view === 'detail' ? 6 : 8
      if (this.mode === 'marketplaces' && this.view === 'detail' && !this.marketplacePluginDetail) this.marketplacePluginSelected = Math.min(Math.max(0, this.currentMarketplacePluginRows().length - 1), this.marketplacePluginSelected + page)
      else this.selected = Math.min(Math.max(0, this.rows().length - 1), this.selected + page)
      return 'stay'
    }
    if (ch === 'home') { this.selected = 0; return 'stay' }
    if (ch === 'end') { this.selected = Math.max(0, this.rows().length - 1); return 'stay' }
    if (ch === 'r' && this.view === 'list') { await this.refresh(); return 'stay' }

    if (ch === 'enter') {
      if (this.view === 'list') {
        if (!this.rows().length) return 'stay'
        this.view = 'detail'
        if (this.mode === 'marketplaces') this.marketplacePluginSelected = 0
        if (this.mode === 'skills') {
          const selected = this.filteredSkills()[this.selected]
          if (selected) {
            this.busy = true
            try { this.selectedSkillDetails = await this.callbacks.skillDetails(selected.id) } catch (error) { this.setMessage(error instanceof Error ? error.message : String(error), 'error') }
            finally { this.busy = false }
          }
        }
        return 'stay'
      }
      if (this.view === 'detail' && this.mode === 'marketplaces' && this.marketplacePluginDetail) {
        const marketplace = this.currentMarketplace()
        const entry = this.currentMarketplacePluginRows()[this.marketplacePluginSelected]
        if (marketplace && entry) {
          const installed = this.snapshot.plugins.find(p => p.id === `${entry.name}@${marketplace.name}`)
          if (installed?.status !== 'installed') {
            this.trustTarget = { kind: 'plugin', marketplace: marketplace.name, plugin: entry.name, action: 'install' }
            this.view = 'confirm-trust'
          } else this.setMessage(`${entry.name} is already installed.`, 'warn')
        }
      }
      return 'stay'
    }

    if (this.mode === 'plugins') {
      const plugin = this.filteredPlugins()[this.selected]
      if (!plugin) return 'stay'
      if (ch === 'e') {
        if (plugin.status !== 'installed') { this.setMessage('Only installed plugins can be enabled or disabled.', 'warn'); return 'stay' }
        try {
          const enabled = plugin.enabled === false
          await this.callbacks.togglePlugin(plugin.marketplace, plugin.plugin, enabled)
          const successMessage = `${enabled ? 'Enabled' : 'Disabled'} ${plugin.plugin}@${plugin.marketplace}. Reload the session to apply component changes.`
          await this.refresh(successMessage)
        } catch (error) { this.setMessage(error instanceof Error ? error.message : String(error), 'error') }
      } else if (ch === 'd' && this.view === 'list') { this.view = 'detail' }
      else if (ch === 'u' && this.view === 'detail') { this.trustTarget = { kind: 'plugin', marketplace: plugin.marketplace, plugin: plugin.plugin, action: 'update' }; this.view = 'confirm-trust' }
      else if (ch === 'x' && this.view === 'detail') { this.removeTarget = { kind: 'plugin', marketplace: plugin.marketplace, plugin: plugin.plugin }; this.view = 'confirm-remove' }
      return 'stay'
    }

    if (this.mode === 'marketplaces') {
      const marketplace = this.currentMarketplace()
      if (!marketplace) return 'stay'
      if (this.view === 'detail' && ch === 'i') {
        const entry = this.currentMarketplacePluginRows()[this.marketplacePluginSelected]
        if (!entry) { this.setMessage('No plugins available in this marketplace.', 'warn'); return 'stay' }
        const installed = this.snapshot.plugins.find(p => p.id === `${entry.name}@${marketplace.name}`)
        if (installed?.status === 'installed') { this.setMessage(`${entry.name} is already installed.`, 'warn'); return 'stay' }
        this.trustTarget = { kind: 'plugin', marketplace: marketplace.name, plugin: entry.name, action: 'install' }; this.view = 'confirm-trust'
      } else if (this.view === 'detail' && ch === 'd') { this.removeTarget = { kind: 'marketplace', marketplace: marketplace.name }; this.view = 'confirm-remove' }
      else if (this.view === 'detail' && ch === 'r') {
        this.busy = true
        try { await this.callbacks.refreshMarketplace(marketplace.name); await this.refresh(`Refreshed ${marketplace.name}`) }
        catch (error) { this.setMessage(error instanceof Error ? error.message : String(error), 'error') }
        finally { this.busy = false }
      }
      return 'stay'
    }

    if (this.mode === 'discover') {
      const item = this.filteredDiscover()[this.selected]
      if (!item) return 'stay'
      if (ch === 'i') {
        await this.triggerDiscoverInstall(item)
      }
      return 'stay'
    }

    if (this.mode === 'mcp') {
      const server = this.filteredMcp()[this.selected]
      if (!server) return 'stay'
      if (ch === 'e' || ch === ' ') {
        if (!this.callbacks.toggleMcp) { this.setMessage('MCP toggle is unavailable in this mode.', 'warn'); return 'stay' }
        const isConnected = server.state === 'connected' || server.state === 'ready'
        this.busy = true
        try {
          const res = await this.callbacks.toggleMcp(server.name, !isConnected)
          await this.refresh(res.message || `${isConnected ? 'Disconnected' : 'Connected'} ${server.name}`)
        } catch (error) {
          this.setMessage(error instanceof Error ? error.message : String(error), 'error')
        } finally {
          this.busy = false
        }
      } else if (this.view === 'detail' && ch === 'r') {
        if (!this.callbacks.reconnectMcp) { this.setMessage('MCP reconnect is unavailable.', 'warn'); return 'stay' }
        this.busy = true
        try {
          const res = await this.callbacks.reconnectMcp(server.name)
          await this.refresh(res.message || `Reconnected ${server.name}`)
        } catch (error) {
          this.setMessage(error instanceof Error ? error.message : String(error), 'error')
        } finally {
          this.busy = false
        }
      } else if (this.view === 'detail' && ch === 'x') {
        this.removeTarget = { kind: 'mcp', mcpName: server.name }
        this.view = 'confirm-remove'
      }
      return 'stay'
    }

    if (this.mode === 'skills') {
      if (this.view === 'detail' && ch === 'r') {
        const skill = this.filteredSkills()[this.selected]
        if (skill) {
          this.busy = true
          try { this.selectedSkillDetails = await this.callbacks.skillDetails(skill.id); this.setMessage('Reloaded skill details') }
          catch (error) { this.setMessage(error instanceof Error ? error.message : String(error), 'error') }
          finally { this.busy = false }
        }
      }
    }
    return 'stay'
  }

  private marketplacePluginRowInfo(): { top: number; start: number; count: number } {
    const marketplace = this.currentMarketplace()
    if (!marketplace) return { top: 0, start: 0, count: 0 }
    const allEntries = this.marketplacePluginRows(marketplace)
    const max = 6
    const start = allEntries.length <= max ? 0 : Math.min(Math.max(0, this.marketplacePluginSelected - Math.floor(max / 2)), allEntries.length - max)
    return { top: 9 + this.detailRows(this.lastHeight).length, start, count: Math.min(max, allEntries.length - start) }
  }

  async mouseClick(row: number, button = 0): Promise<'close' | 'stay'> {
    if (button === 64 || button === 65) {
      const delta = button === 64 ? -3 : 3
      if (this.view === 'detail' && this.mode === 'marketplaces' && !this.marketplacePluginDetail) {
        const total = this.currentMarketplacePluginRows().length
        this.marketplacePluginSelected = Math.min(Math.max(0, total - 1), Math.max(0, this.marketplacePluginSelected + delta))
      } else {
        this.selected = Math.min(Math.max(0, this.rows().length - 1), Math.max(0, this.selected + delta))
      }
      return 'stay'
    }
    if (button !== 0) return 'stay'
    if (this.view === 'detail' && this.mode === 'marketplaces' && !this.marketplacePluginDetail) {
      const info = this.marketplacePluginRowInfo()
      const index = info.start + row - info.top
      const total = this.currentMarketplacePluginRows().length
      if (row >= info.top && row < info.top + info.count && index >= 0 && index < total) {
        this.marketplacePluginSelected = index
        this.marketplacePluginDetail = true
        return 'stay'
      }
      return 'stay'
    }
    if (this.view !== 'list') return 'stay'
    const index = row - this.getSelectedRowTop()
    if (index >= 0 && index < this.rows().length) {
      this.selected = index
      return this.handleKey('enter')
    }
    return 'stay'
  }
}
