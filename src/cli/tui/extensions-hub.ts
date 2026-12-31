import { promises as fs } from 'node:fs'
import path from 'node:path'
import { loadInstalledPluginComponents } from '../../plugins/components.js'
import {
  getMarketplace,
  loadKnownMarketplaces,
  refreshMarketplace,
  removeMarketplace,
} from '../../plugins/marketplace.js'
import {
  installPlugin,
  listPluginStates,
  removePlugin,
  setPluginEnabled,
} from '../../plugins/plugin-install.js'
import type { KnownMarketplace, PluginState } from '../../plugins/marketplace-types.js'
import { getSkillDetails, listSkillDescriptors } from '../../skills/catalog.js'
import {
  installSkillFromRegistry,
  listRegistrySkills,
  listSkillRegistries,
  type SkillRegistryConfig,
  type SkillRegistryEntry,
} from '../../skills/registry.js'
import {
  FALLBACK_SKILLS_SH_CATALOG,
  fetchSkillsShCatalog,
  formatInstallCount,
  installSkillsShSkill,
  searchSkillsSh,
  type SkillsShEntry,
} from '../../skills/skills-sh.js'
import type {
  DiscoverItemUI,
  MarketplaceUI,
  MCPServerUI,
  PluginManagerCallbacks,
  PluginManagerSnapshot,
  PluginUIPlugin,
  SkillRegistryUI,
} from './plugin-manager.js'

export type CuratedPopularSkill = {
  slug: string
  name: string
  title: string
  category: 'engineering' | 'testing' | 'security' | 'devops' | 'docs'
  description: string
  tags: string[]
  popularity: string
  content: string
}

export const CURATED_POPULAR_SKILLS: readonly CuratedPopularSkill[] = [
  {
    slug: 'code-review',
    name: 'code-review',
    title: 'Code Review Checklist',
    category: 'engineering',
    description: 'Structured PR & diff review covering correctness, edge cases, security, and maintainability.',
    tags: ['review', 'pr', 'quality'],
    popularity: '★ Popular',
    content: `---
name: code-review
version: 1.0.0
description: Structured code review covering correctness, edge cases, security, and maintainability.
category: engineering
tags:
  - review
  - pr
  - quality
user-invocable: true
---

# Code Review Checklist

When reviewing code changes or pull requests:

1. **Correctness & Edge Cases**: Verify boundary conditions, null/undefined handling, concurrency, and error paths.
2. **Security**: Check input validation, injection risks, secret exposure, authz/authn checks, and path traversal.
3. **Architecture & Maintainability**: Confirm minimal diff scope, clear naming, single responsibility, and no dead code.
4. **Tests & Verification**: Ensure behavioral changes include focused regression tests and pass build/typecheck.
5. **Output Format**: Group findings by severity (Blocker, Major, Minor, Nit) with exact file/line references and concrete fixes.
`,
  },
  {
    slug: 'tdd-workflow',
    name: 'tdd-workflow',
    title: 'Test-Driven Development',
    category: 'testing',
    description: 'Red-green-refactor loop for writing minimal failing tests before implementing production fixes.',
    tags: ['tdd', 'tests', 'verification'],
    popularity: '★ Popular',
    content: `---
name: tdd-workflow
version: 1.0.0
description: Red-green-refactor workflow for writing failing tests before implementing production changes.
category: testing
tags:
  - tdd
  - tests
  - verification
user-invocable: true
---

# Test-Driven Development Workflow

1. **Red**: Write the smallest deterministic test that reproduces the bug or specifies the new requirement. Run it and confirm it fails for the expected reason.
2. **Green**: Implement the cleanest minimal code change to make the test pass without breaking existing suites.
3. **Refactor**: Clean up duplication, improve types/names, and re-run the full relevant test suite to verify zero regressions.
`,
  },
  {
    slug: 'security-audit',
    name: 'security-audit',
    title: 'Security & Secret Audit',
    category: 'security',
    description: 'Audit codebases for OWASP vulnerabilities, command injection, credential leaks, and unsafe defaults.',
    tags: ['security', 'audit', 'owasp'],
    popularity: '★ Popular',
    content: `---
name: security-audit
version: 1.0.0
description: Audit codebases for OWASP vulnerabilities, command injection, credential leaks, and unsafe defaults.
category: security
tags:
  - security
  - audit
  - owasp
user-invocable: true
---

# Security & Secret Audit

1. **Secrets & Credentials**: Scan for hardcoded API keys, tokens, private keys, or credentials leaked into logs/artifacts.
2. **Injection & Execution**: Inspect shell execution, SQL queries, template rendering, and path joins for untrusted input.
3. **Access Control**: Verify authentication, authorization boundaries, CORS, CSRF, and least-privilege defaults.
4. **Dependencies & Supply Chain**: Flag unsafe deserialization, unpinned remote fetches, or overly permissive file permissions.
`,
  },
  {
    slug: 'debug-detective',
    name: 'debug-detective',
    title: 'Root-Cause Debugger',
    category: 'engineering',
    description: 'Systematic hypothesis-driven debugging: reproduce first, isolate variables, prove root cause, verify fix.',
    tags: ['debug', 'root-cause', 'triage'],
    popularity: '★ Popular',
    content: `---
name: debug-detective
version: 1.0.0
description: Systematic hypothesis-driven debugging to isolate root causes and verify fixes cleanly.
category: engineering
tags:
  - debug
  - root-cause
  - triage
user-invocable: true
---

# Root-Cause Debugger

1. **Reproduce Reliably**: Capture exact command, inputs, environment, and failing output before editing code.
2. **Narrow the Blast Radius**: Bisect state, logs, or inputs to isolate the smallest failing unit.
3. **Form & Test Hypotheses**: Verify each hypothesis with evidence instead of guessing or stacking speculative patches.
4. **Fix & Lock In**: Patch the underlying root cause (not just the symptom) and add a regression test.
`,
  },
  {
    slug: 'refactor-architect',
    name: 'refactor-architect',
    title: 'Safe Refactoring Guide',
    category: 'engineering',
    description: 'Incremental structural refactoring that preserves external behavior, public APIs, and test coverage.',
    tags: ['refactor', 'architecture', 'cleanup'],
    popularity: '★ Popular',
    content: `---
name: refactor-architect
version: 1.0.0
description: Incremental structural refactoring that preserves external behavior and test coverage.
category: engineering
tags:
  - refactor
  - architecture
  - cleanup
user-invocable: true
---

# Safe Refactoring Guide

1. **Baseline First**: Run existing tests and typechecks before moving or rewriting any code.
2. **Small Reversible Steps**: Separate mechanical moves/renames from logic changes.
3. **Preserve Contracts**: Keep exported types, CLI flags, and error semantics backward-compatible unless explicitly asked.
4. **Verify After Every Step**: Re-run build and targeted tests after each structural step.
`,
  },
  {
    slug: 'git-commit-craft',
    name: 'git-commit-craft',
    title: 'Conventional Git Commits',
    category: 'engineering',
    description: 'Craft clean, atomic conventional commits and PR descriptions grounded in actual staged diffs.',
    tags: ['git', 'commits', 'pr'],
    popularity: '★ Popular',
    content: `---
name: git-commit-craft
version: 1.0.0
description: Craft clean, atomic conventional commits and PR descriptions grounded in staged diffs.
category: engineering
tags:
  - git
  - commits
  - pr
user-invocable: true
---

# Conventional Git Commits

1. Inspect \`git status\` and \`git diff --staged\` before drafting.
2. Use Conventional Commits format: \`type(scope): concise imperative summary\` (\`feat\`, \`fix\`, \`refactor\`, \`test\`, \`docs\`, \`chore\`).
3. Explain **why** in the body when non-obvious; list breaking changes explicitly.
4. Never stage secrets, build noise, or unrelated local files.
`,
  },
  {
    slug: 'api-designer',
    name: 'api-designer',
    title: 'REST & JSON API Designer',
    category: 'engineering',
    description: 'Design consistent HTTP endpoints, pagination, idempotency, error envelopes, and schema validation.',
    tags: ['api', 'rest', 'http'],
    popularity: 'Trending',
    content: `---
name: api-designer
version: 1.0.0
description: Design consistent HTTP endpoints, pagination, idempotency, and structured error envelopes.
category: engineering
tags:
  - api
  - rest
  - http
user-invocable: true
---

# REST & JSON API Designer

1. **Resource Modeling**: Use plural nouns, clear HTTP verbs, and predictable status codes (200/201/204/400/401/403/404/409/429).
2. **Validation & Errors**: Validate request schemas at boundaries and return structured machine-readable error codes.
3. **Pagination & Stability**: Prefer cursor pagination for large lists and keep responses backward-compatible.
`,
  },
  {
    slug: 'perf-profiler',
    name: 'perf-profiler',
    title: 'Performance Profiler',
    category: 'engineering',
    description: 'Measure latency, memory, and hot loops with benchmarks before applying targeted optimizations.',
    tags: ['performance', 'profiling', 'latency'],
    popularity: 'Trending',
    content: `---
name: perf-profiler
version: 1.0.0
description: Measure latency, memory, and hot loops with benchmarks before applying targeted optimizations.
category: engineering
tags:
  - performance
  - profiling
  - latency
user-invocable: true
---

# Performance Profiler

1. **Measure First**: Establish a repeatable baseline benchmark (p50/p95 latency, memory, or throughput).
2. **Locate the Bottleneck**: Profile CPU, I/O, allocations, and redraws rather than optimizing cold paths.
3. **Compare Before vs. After**: Keep optimizations only when backed by measurable improvement and clear readability.
`,
  },
  {
    slug: 'docs-writer',
    name: 'docs-writer',
    title: 'Technical Docs & README',
    category: 'docs',
    description: 'Write crisp READMEs, quickstarts, API guides, and changelogs verified against actual code.',
    tags: ['docs', 'readme', 'changelog'],
    popularity: 'Trending',
    content: `---
name: docs-writer
version: 1.0.0
description: Write crisp READMEs, quickstarts, API guides, and changelogs verified against actual code.
category: docs
tags:
  - docs
  - readme
  - changelog
user-invocable: true
---

# Technical Docs & README Writer

1. Lead with a concrete 30-second quickstart and runnable example verified against the current CLI/API.
2. Document prerequisites, configuration flags, and common failure modes accurately.
3. Avoid stale commands, invented flags, or filler prose.
`,
  },
  {
    slug: 'sql-optimizer',
    name: 'sql-optimizer',
    title: 'SQL & Schema Optimizer',
    category: 'engineering',
    description: 'Review SQL queries, indexes, migrations, and N+1 patterns for safety and low-latency execution.',
    tags: ['sql', 'database', 'indexes'],
    popularity: 'Curated',
    content: `---
name: sql-optimizer
version: 1.0.0
description: Review SQL queries, indexes, migrations, and N+1 patterns for safety and low-latency execution.
category: engineering
tags:
  - sql
  - database
  - indexes
user-invocable: true
---

# SQL & Schema Optimizer

1. Inspect \`EXPLAIN\` / query plans for full table scans, sort spills, and missing composite indexes.
2. Eliminate N+1 query loops with batching or joins.
3. Verify migrations are backward-compatible and safe under concurrent traffic.
`,
  },
  {
    slug: 'docker-compose',
    name: 'docker-compose',
    title: 'Docker & Container Craft',
    category: 'devops',
    description: 'Author minimal multi-stage Dockerfiles, healthchecks, non-root users, and clean Compose stacks.',
    tags: ['docker', 'containers', 'devops'],
    popularity: 'Curated',
    content: `---
name: docker-compose
version: 1.0.0
description: Author minimal multi-stage Dockerfiles, healthchecks, non-root users, and clean Compose stacks.
category: devops
tags:
  - docker
  - containers
  - devops
user-invocable: true
---

# Docker & Container Craft

1. Use multi-stage builds and slim pinned base images to minimize attack surface and image size.
2. Run processes as a non-root user and exclude secrets via \`.dockerignore\`.
3. Add explicit \`HEALTHCHECK\` probes and deterministic startup dependencies.
`,
  },
  {
    slug: 'ci-cd-pipeline',
    name: 'ci-cd-pipeline',
    title: 'CI/CD Pipeline Builder',
    category: 'devops',
    description: 'Design fast, cached CI pipelines with pinned actions, matrix tests, and safe release gates.',
    tags: ['ci', 'cd', 'github-actions'],
    popularity: 'Curated',
    content: `---
name: ci-cd-pipeline
version: 1.0.0
description: Design fast, cached CI pipelines with pinned actions, matrix tests, and safe release gates.
category: devops
tags:
  - ci
  - cd
  - github-actions
user-invocable: true
---

# CI/CD Pipeline Builder

1. Separate fast checks (lint, typecheck, unit tests) from slower integration/build jobs.
2. Pin third-party actions/images and use least-privilege \`permissions:\` tokens.
3. Cache package managers cleanly and fail fast on broken artifacts or secret leaks.
`,
  },
]

export function curatedSkillsDir(homeDir = process.env.HOME || process.cwd()): string {
  return path.join(homeDir, '.termagent', 'skills')
}

export async function installCuratedPopularSkill(slug: string, homeDir = process.env.HOME || process.cwd()): Promise<{ path: string; skill: CuratedPopularSkill }> {
  const skill = CURATED_POPULAR_SKILLS.find(item => item.slug === slug || item.name === slug)
  if (!skill) throw new Error(`Unknown popular skill: ${slug}`)
  const targetDir = path.join(curatedSkillsDir(homeDir), skill.slug)
  await fs.mkdir(targetDir, { recursive: true })
  const targetFile = path.join(targetDir, 'SKILL.md')
  await fs.writeFile(targetFile, skill.content, 'utf8')
  return { path: targetFile, skill }
}

export function skillsShEntryToDiscoverItem(
  entry: SkillsShEntry,
  installedSkillNames: Set<string>,
): DiscoverItemUI {
  const installsLabel = formatInstallCount(entry.installs)
  return {
    id: `skills-sh:${entry.id}`,
    kind: 'skills-sh',
    name: entry.name,
    title: `${entry.name} (${entry.source})`,
    description: entry.description || `${entry.source} · ${installsLabel} installs on skills.sh`,
    category: entry.official ? 'official' : 'community',
    tags: [entry.source.split('/')[0] || 'skills.sh', 'skills.sh'],
    trust: entry.official ? 'official' : 'community',
    badge: `★ ${installsLabel}`,
    sourceLabel: `skills.sh · ${entry.source}`,
    installed: installedSkillNames.has(entry.skillId.toLowerCase()) || installedSkillNames.has(entry.name.toLowerCase()) || installedSkillNames.has(entry.id.toLowerCase()),
    skillsShSource: entry.source,
    skillsShSkillId: entry.skillId,
    skillsShUrl: entry.url,
    installs: entry.installs,
  }
}

export function buildDiscoverItems(
  plugins: PluginUIPlugin[],
  marketplaces: MarketplaceUI[],
  skills: { id: string; name: string }[],
  registryEntries: Array<{ registryId: string; entry: SkillRegistryEntry }> = [],
  skillsShEntries: readonly SkillsShEntry[] = FALLBACK_SKILLS_SH_CATALOG,
): DiscoverItemUI[] {
  const installedSkillNames = new Set(skills.flatMap(s => [s.id.toLowerCase(), s.name.toLowerCase()]))
  const installedPluginIds = new Set(plugins.filter(p => p.status === 'installed').map(p => p.id.toLowerCase()))
  const items: DiscoverItemUI[] = []

  for (const entry of skillsShEntries) {
    items.push(skillsShEntryToDiscoverItem(entry, installedSkillNames))
  }

  for (const { registryId, entry } of registryEntries) {
    items.push({
      id: `registry:${registryId}:${entry.id}`,
      kind: 'registry-skill',
      name: entry.id,
      title: entry.title || entry.name,
      description: entry.description,
      category: entry.category || 'registry',
      tags: entry.tags || [],
      trust: entry.trust,
      badge: entry.trust,
      sourceLabel: `registry:${registryId}`,
      version: entry.version,
      installed: installedSkillNames.has(entry.id.toLowerCase()) || installedSkillNames.has(entry.name.toLowerCase()),
      registryId,
      skillId: entry.id,
    })
  }

  for (const marketplace of marketplaces) {
    for (const entry of marketplace.plugins) {
      const fullId = `${entry.name}@${marketplace.name}`
      items.push({
        id: `marketplace:${fullId}`,
        kind: 'marketplace-plugin',
        name: entry.name,
        title: fullId,
        description: entry.description || `Plugin from ${marketplace.name}`,
        category: entry.category || 'plugin',
        tags: entry.tags || [],
        trust: 'marketplace',
        badge: marketplace.name,
        sourceLabel: `marketplace:${marketplace.name}`,
        version: entry.version,
        installed: installedPluginIds.has(fullId.toLowerCase()),
        marketplace: marketplace.name,
        pluginName: entry.name,
      })
    }
  }

  return items
}

export type ExtensionsHubMcpBridge = {
  list: () => Promise<MCPServerUI[]>
  connect: (name: string) => Promise<string>
  disconnect: (name: string) => Promise<string>
  reconnect: (name: string) => Promise<string>
  remove: (name: string) => Promise<string>
}

export async function buildExtensionsHubSnapshot(options: {
  cwd: string
  mcp?: ExtensionsHubMcpBridge
}): Promise<PluginManagerSnapshot> {
  const [states, known, freshSkills, activeComponents, registries, mcpServers, skillsShResult] = await Promise.all([
    listPluginStates().catch(() => [] as PluginState[]),
    loadKnownMarketplaces().catch(() => ({} as Record<string, KnownMarketplace>)),
    listSkillDescriptors(options.cwd).catch(() => []),
    loadInstalledPluginComponents({ includeDisabled: true }).catch(() => ({
      commands: [] as Array<{ plugin: { pluginId: string } }>,
      agents: [] as Array<{ plugin: { pluginId: string } }>,
      mcpServers: {} as Record<string, { pluginId: string }>,
      hooks: {} as Record<string, Array<{ pluginId: string }>>,
      errors: [] as Array<{ plugin: string; component: string; error: string }>,
    })),
    listSkillRegistries().catch(() => [] as SkillRegistryConfig[]),
    options.mcp ? options.mcp.list().catch(() => [] as MCPServerUI[]) : Promise.resolve([] as MCPServerUI[]),
    fetchSkillsShCatalog().catch(() => ({ skills: [...FALLBACK_SKILLS_SH_CATALOG], fromCache: true, live: false })),
  ])

  const componentCounts = new Map<string, { commands: number; agents: number; skills: number; mcp: number; hooks: number }>()
  for (const plugin of activeComponents.commands) {
    const c = componentCounts.get(plugin.plugin.pluginId) || { commands: 0, agents: 0, skills: 0, mcp: 0, hooks: 0 }
    c.commands++
    componentCounts.set(plugin.plugin.pluginId, c)
  }
  for (const plugin of activeComponents.agents) {
    const c = componentCounts.get(plugin.plugin.pluginId) || { commands: 0, agents: 0, skills: 0, mcp: 0, hooks: 0 }
    c.agents++
    componentCounts.set(plugin.plugin.pluginId, c)
  }
  for (const server of Object.values(activeComponents.mcpServers)) {
    const c = componentCounts.get(server.pluginId) || { commands: 0, agents: 0, skills: 0, mcp: 0, hooks: 0 }
    c.mcp++
    componentCounts.set(server.pluginId, c)
  }
  for (const specs of Object.values(activeComponents.hooks)) {
    for (const spec of specs || []) {
      const c = componentCounts.get(spec.pluginId) || { commands: 0, agents: 0, skills: 0, mcp: 0, hooks: 0 }
      c.hooks++
      componentCounts.set(spec.pluginId, c)
    }
  }
  for (const skill of freshSkills) {
    if (skill.pluginId) {
      const c = componentCounts.get(skill.pluginId) || { commands: 0, agents: 0, skills: 0, mcp: 0, hooks: 0 }
      c.skills++
      componentCounts.set(skill.pluginId, c)
    }
  }

  const plugins: PluginUIPlugin[] = states.map(state => ({
    ...state,
    enabled: state.enabled !== false,
    components: componentCounts.get(state.id) || { commands: 0, agents: 0, skills: 0, mcp: 0, hooks: 0 },
  }))

  const marketplaces: MarketplaceUI[] = []
  for (const [name, state] of Object.entries(known)) {
    try {
      const data = await getMarketplace(name)
      marketplaces.push({
        name: data.marketplace.name,
        owner: data.marketplace.owner.name,
        description: data.marketplace.metadata?.description,
        source: data.state.source,
        status: data.state.status,
        lastUpdated: data.state.lastUpdated,
        revision: data.state.revision,
        digest: data.state.digest,
        plugins: data.marketplace.plugins,
        installLocation: data.installLocation,
      })
    } catch {
      marketplaces.push({
        name,
        owner: 'unknown',
        source: state.source,
        status: 'broken',
        lastUpdated: state.lastUpdated,
        revision: state.revision,
        digest: state.digest,
        plugins: [],
        installLocation: state.installLocation,
      })
    }
  }

  const registryEntries: Array<{ registryId: string; entry: SkillRegistryEntry }> = []
  const skillRegistries: SkillRegistryUI[] = []
  for (const reg of registries) {
    let count = 0
    try {
      const listed = await listRegistrySkills(reg.id, { allowStale: true })
      count = listed.skills.length
      for (const entry of listed.skills) registryEntries.push({ registryId: reg.id, entry })
    } catch {
      // Offline or uncached registry: still display registry metadata.
    }
    skillRegistries.push({
      id: reg.id,
      url: reg.url,
      stale: Boolean(reg.stale),
      error: reg.error,
      skillCount: count,
      lastFetchedAt: reg.lastFetchedAt,
    })
  }

  const discover = buildDiscoverItems(plugins, marketplaces, freshSkills, registryEntries, skillsShResult.skills)

  return {
    plugins,
    marketplaces,
    skills: freshSkills,
    discover,
    mcp: mcpServers,
    skillRegistries,
  }
}

export function createExtensionsHubCallbacks(options: {
  cwd: string
  setStatus?: (message: string) => void
  mcp?: ExtensionsHubMcpBridge
}): PluginManagerCallbacks {
  return {
    refresh: () => buildExtensionsHubSnapshot(options),
    togglePlugin: async (marketplace, plugin, enabled) => {
      await setPluginEnabled(marketplace, plugin, enabled)
    },
    removePlugin: async (marketplace, plugin) => {
      await removePlugin(marketplace, plugin)
    },
    installPlugin: async (marketplace, plugin, confirmed) => {
      const result = await installPlugin(marketplace, plugin, {
        thirdPartyConfirmed: confirmed,
        onProgress: message => options.setStatus?.(message),
      })
      return {
        message: result.status,
        requiresConfirmation: result.error?.includes('confirmation') || false,
      }
    },
    refreshMarketplace: async name => {
      await refreshMarketplace(name, event => {
        options.setStatus?.(
          event.type === 'fetch'
            ? `fetching ${event.source}`
            : event.type === 'validate'
              ? `validating ${event.marketplace}`
              : `ready ${event.marketplace}`,
        )
      })
    },
    removeMarketplace: async name => {
      await removeMarketplace(name)
    },
    skillDetails: async id => getSkillDetails(options.cwd, id),
    installPopularSkill: async slug => {
      const installed = await installCuratedPopularSkill(slug)
      return { message: `Installed popular skill "${installed.skill.name}" (pure skill, zero plugin permissions).` }
    },
    installSkillsSh: async (source, skillId) => {
      options.setStatus?.(`cloning ${source} for ${skillId}…`)
      const installed = await installSkillsShSkill(source, skillId)
      const dirs = installed.topDirs.length ? ` (${installed.topDirs.map(d => `${d}/`).join(', ')})` : ''
      return { message: `Installed "${installed.skillId}" from ${source} · ${installed.fileCount} file(s)${dirs}` }
    },
    searchSkillsSh: async query => {
      const [live, freshSkills] = await Promise.all([
        searchSkillsSh(query, 30),
        listSkillDescriptors(options.cwd).catch(() => []),
      ])
      const installedNames = new Set(freshSkills.flatMap(s => [s.id.toLowerCase(), s.name.toLowerCase()]))
      return live.map(entry => skillsShEntryToDiscoverItem(entry, installedNames))
    },
    installRegistrySkill: async (registryId, skillId, confirmed) => {
      const installed = await installSkillFromRegistry(registryId, skillId, { confirm: confirmed, allowStale: true })
      return { message: `Installed registry skill ${installed.id}@${installed.version} from ${installed.registryId}.` }
    },
    toggleMcp: options.mcp
      ? async (name, connect) => ({ message: connect ? await options.mcp!.connect(name) : await options.mcp!.disconnect(name) })
      : undefined,
    reconnectMcp: options.mcp
      ? async name => ({ message: await options.mcp!.reconnect(name) })
      : undefined,
    removeMcp: options.mcp
      ? async name => ({ message: await options.mcp!.remove(name) })
      : undefined,
  }
}
