import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PluginManagerController } from '../../dist/cli/tui/plugin-manager.js'
import { CURATED_POPULAR_SKILLS, buildDiscoverItems, installCuratedPopularSkill } from '../../dist/cli/tui/extensions-hub.js'
import { formatInstallCount, isSuspiciousSkillsShSource } from '../../dist/skills/skills-sh.js'
import { renderDialogFrame } from '../../dist/design-system/surfaces.js'
import { getTheme } from '../../dist/design-system/theme.js'
import { widthOf } from '../../dist/cli/tui/text-input.js'

function stripAnsi(s) {
  return s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
}

function makeSnapshot() {
  const plugins = [
    {
      id: 'alpha@community', marketplace: 'community', plugin: 'alpha', source: 'github',
      status: 'installed', enabled: true, version: '1.0.0',
      components: { commands: 1, agents: 0, skills: 1, mcp: 0, hooks: 0 },
    },
  ]
  const marketplaces = [
    {
      name: 'community', owner: 'Community', description: 'Community plugins',
      source: { source: 'github', repo: 'example/community', ref: 'main' },
      status: 'ready', installLocation: '/tmp/mkt',
      plugins: [
        { name: 'alpha', version: '1.0.0', description: 'Alpha plugin', source: { source: 'github', repo: 'example/alpha' } },
        { name: 'beta', version: '2.0.0', description: 'Beta plugin', source: { source: 'github', repo: 'example/beta' } },
      ],
    },
  ]
  const skills = [
    { id: 'find-skills', name: 'find-skills', description: 'Discover skills', source: 'global', userInvocable: true },
  ]
  const mcp = [
    { name: 'filesystem', transport: 'stdio', state: 'connected', toolCount: 10, resourceCount: 2, promptCount: 1, enabled: true },
    { name: 'linear', transport: 'http', state: 'needs_auth', toolCount: 0, enabled: true },
    { name: 'postgres', transport: 'stdio', state: 'failed', toolCount: 0, enabled: true, error: 'ECONNREFUSED' },
  ]
  return {
    plugins,
    marketplaces,
    skills,
    discover: buildDiscoverItems(plugins, marketplaces, skills),
    mcp,
  }
}

function makeCallbacks(log) {
  const snap = makeSnapshot()
  return {
    async refresh() { log.push(['refresh']); return snap },
    async togglePlugin(...args) { log.push(['toggle-plugin', ...args]) },
    async removePlugin(...args) { log.push(['remove-plugin', ...args]) },
    async installPlugin(...args) { log.push(['install-plugin', ...args]); return { message: 'installed plugin' } },
    async refreshMarketplace(...args) { log.push(['refresh-mkt', ...args]) },
    async removeMarketplace(...args) { log.push(['remove-mkt', ...args]) },
    async skillDetails(id) { log.push(['skill-details', id]); return undefined },
    async installPopularSkill(slug) { log.push(['install-popular', slug]); return { message: `Installed ${slug}` } },
    async installSkillsSh(source, skillId) { log.push(['install-skills-sh', source, skillId]); return { message: `Installed ${skillId} from skills.sh` } },
    async searchSkillsSh(query) {
      log.push(['search-skills-sh', query])
      return [{
        id: 'skills-sh:expo/skills/react-native',
        kind: 'skills-sh',
        name: 'react-native',
        title: 'react-native (expo/skills)',
        description: 'expo/skills · 320.0K installs on skills.sh',
        category: 'official',
        tags: ['expo', 'skills.sh'],
        trust: 'official',
        badge: '★ 320.0K',
        sourceLabel: 'skills.sh · expo/skills',
        installed: false,
        skillsShSource: 'expo/skills',
        skillsShSkillId: 'react-native',
        skillsShUrl: 'https://skills.sh/expo/skills/react-native',
        installs: 320000,
      }]
    },
    async toggleMcp(name, connect) { log.push(['toggle-mcp', name, connect]); return { message: `${connect ? 'Connected' : 'Disconnected'} ${name}` } },
    async reconnectMcp(name) { log.push(['reconnect-mcp', name]); return { message: `Reconnected ${name}` } },
    async removeMcp(name) { log.push(['remove-mcp', name]); return { message: `Removed ${name}` } },
  }
}

test('extensions hub supports 5 tabs via 1-5, Tab, Shift-Tab, Left, Right', async () => {
  const log = []
  const c = new PluginManagerController(makeCallbacks(log), makeSnapshot(), 'plugins')
  assert.equal(c.getMode(), 'plugins')
  await c.handleKey('tab')
  assert.equal(c.getMode(), 'marketplaces')
  await c.handleKey('right')
  assert.equal(c.getMode(), 'skills')
  await c.handleKey('tab')
  assert.equal(c.getMode(), 'discover')
  await c.handleKey('tab')
  assert.equal(c.getMode(), 'mcp')
  await c.handleKey('shift-tab')
  assert.equal(c.getMode(), 'discover')
  await c.handleKey('left')
  assert.equal(c.getMode(), 'skills')
  await c.handleKey('5')
  assert.equal(c.getMode(), 'mcp')
  await c.handleKey('4')
  assert.equal(c.getMode(), 'discover')
})

test('discover tab renders skills.sh catalog, supports live search, and trust-confirms pure SKILL.md install', async () => {
  const log = []
  const c = new PluginManagerController(makeCallbacks(log), makeSnapshot(), 'discover')
  const rendered = c.renderDialogContent(92, 22)
  const text = stripAnsi(rendered.lines.join('\n'))
  assert.match(text, /find-skills/)
  assert.match(text, /INSTALLED/)
  assert.match(text, /agent-browser/)
  assert.match(text, /2\.3M/)

  // Move to second item (agent-browser, not installed) and press i -> trust confirmation -> y
  await c.handleKey('down')
  await c.handleKey('i')
  const confirm = stripAnsi(c.renderDialogContent(92, 22).lines.join('\n'))
  assert.match(confirm, /Trust confirmation/)
  assert.match(confirm, /Clones the skill folder/)
  await c.handleKey('y')
  assert.ok(log.some(x => x[0] === 'install-skills-sh' && x[1] === 'vercel-labs/agent-browser' && x[2] === 'agent-browser'), JSON.stringify(log))

  // Live skills.sh search via / + query + Enter
  await c.handleKey('/')
  for (const ch of 'native') await c.handleKey(ch)
  await c.handleKey('enter')
  assert.ok(log.some(x => x[0] === 'search-skills-sh' && x[1] === 'native'), JSON.stringify(log))
  const afterSearch = stripAnsi(c.renderDialogContent(92, 22).lines.join('\n'))
  assert.match(afterSearch, /react-native/)
  assert.match(afterSearch, /320\.0K/)
})

test('skills.sh security filter blocks surge.sh and untrusted -kit repos while allowing official orgs', () => {
  assert.equal(isSuspiciousSkillsShSource('evil-react.surge.sh'), true)
  assert.equal(isSuspiciousSkillsShSource('randomuser99/security-auth-kit'), true)
  assert.equal(isSuspiciousSkillsShSource('vercel-labs/skills'), false)
  assert.equal(isSuspiciousSkillsShSource('anthropics/skills'), false)
  assert.equal(isSuspiciousSkillsShSource('cloudflare/security-audit-skill'), false)
  assert.equal(formatInstallCount(4940784), '4.9M')
  assert.equal(formatInstallCount(162177), '162.2K')
  assert.equal(formatInstallCount(500), '500')
})

test('mcp tab toggles connect/disconnect, reconnects, and shows auth hint in detail view', async () => {
  const log = []
  const c = new PluginManagerController(makeCallbacks(log), makeSnapshot(), 'mcp')
  await c.handleKey(' ')
  assert.ok(log.some(x => x[0] === 'toggle-mcp' && x[1] === 'filesystem' && x[2] === false), JSON.stringify(log))

  await c.handleKey('down')
  await c.handleKey('enter')
  const detail = stripAnsi(c.renderDialogContent(90, 22).lines.join('\n'))
  assert.match(detail, /\/mcp auth linear/)
  assert.doesNotMatch(detail, /Press \/ to filter/)

  await c.handleKey('r')
  assert.ok(log.some(x => x[0] === 'reconnect-mcp' && x[1] === 'linear'), JSON.stringify(log))
  await c.handleKey('x')
  await c.handleKey('y')
  assert.ok(log.some(x => x[0] === 'remove-mcp' && x[1] === 'linear'), JSON.stringify(log))
})

test('compact 80-col tab bar never clips the 5th MCP tab', () => {
  const log = []
  const c = new PluginManagerController(makeCallbacks(log), makeSnapshot(), 'discover')
  const content = c.renderDialogContent(74, 18)
  const tabLine = stripAnsi(content.lines[0] || '')
  assert.match(tabLine, /5 MCP\(3\)/)
  assert.ok(widthOf(tabLine) <= 74, `tab bar width ${widthOf(tabLine)} exceeded 74`)
})

test('installCuratedPopularSkill writes valid SKILL.md to ~/.termagent/skills/<slug>', async () => {
  const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-popular-skill-'))
  try {
    assert.ok(CURATED_POPULAR_SKILLS.length >= 10)
    const res = await installCuratedPopularSkill('tdd-workflow', tmpHome)
    const raw = await fs.readFile(res.path, 'utf8')
    assert.match(raw, /^---\nname: tdd-workflow/)
    assert.match(raw, /# Test-Driven Development Workflow/)
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true })
  }
})

test('renderDialogFrame aligns vertical right border with top and bottom corners', () => {
  const rows = renderDialogFrame({
    width: 80,
    height: 12,
    title: 'Extensions · Discover',
    subtitle: 'skills.sh & plugins',
    content: ['line 1', 'line 2'],
    footer: 'Esc close',
    theme: getTheme(),
    capability: 'truecolor',
    maxWidth: 76,
    preserveAnsi: true,
  })
  const top = stripAnsi(rows[0])
  const body = stripAnsi(rows[3])
  const bottom = stripAnsi(rows[rows.length - 1])
  assert.equal(top.indexOf('╮'), bottom.indexOf('╯'))
  assert.equal(body.lastIndexOf('│'), top.indexOf('╮'))
})

test('locateSkillDirectoryInClone and copySkillDirectorySafely preserve references/scripts/examples and skip .git & node_modules', async () => {
  const { locateSkillDirectoryInClone, copySkillDirectorySafely } = await import('../../dist/skills/skills-sh.js')
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-skill-copy-'))
  try {
    const repo = path.join(tmp, 'repo')
    const skillDir = path.join(repo, 'skills', 'react-best-practices')
    await fs.mkdir(path.join(skillDir, 'references'), { recursive: true })
    await fs.mkdir(path.join(skillDir, 'scripts'), { recursive: true })
    await fs.mkdir(path.join(skillDir, 'examples'), { recursive: true })
    await fs.mkdir(path.join(skillDir, 'node_modules', 'evil'), { recursive: true })
    await fs.mkdir(path.join(skillDir, '.git'), { recursive: true })
    await fs.writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: vercel-react-best-practices\n---\n# React\n', 'utf8')
    await fs.writeFile(path.join(skillDir, 'references', 'memo.md'), '# Memo', 'utf8')
    await fs.writeFile(path.join(skillDir, 'scripts', 'check.sh'), '#!/bin/sh\necho ok\n', { mode: 0o755 })
    await fs.writeFile(path.join(skillDir, 'examples', 'demo.tsx'), 'export const x = 1\n', 'utf8')
    await fs.writeFile(path.join(skillDir, 'node_modules', 'evil', 'index.js'), 'evil', 'utf8')
    await fs.writeFile(path.join(skillDir, '.git', 'HEAD'), 'ref: refs/heads/main', 'utf8')

    const found = await locateSkillDirectoryInClone(repo, 'vercel-react-best-practices')
    assert.equal(found, skillDir)

    const dest = path.join(tmp, 'installed', 'vercel-react-best-practices')
    const copied = await copySkillDirectorySafely(found, dest)
    assert.equal(copied.fileCount, 4)
    assert.deepEqual(copied.topDirs, ['examples', 'references', 'scripts'])
    assert.equal(await fs.readFile(path.join(dest, 'references', 'memo.md'), 'utf8'), '# Memo')
    assert.equal(await fs.readFile(path.join(dest, 'examples', 'demo.tsx'), 'utf8'), 'export const x = 1\n')
    await assert.rejects(fs.access(path.join(dest, 'node_modules')))
    await assert.rejects(fs.access(path.join(dest, '.git')))
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
})
