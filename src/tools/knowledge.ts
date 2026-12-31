import { ProjectKnowledgeStore, type KnowledgeKind } from '../context/knowledge.js'
import type { ToolDefinition } from './types.js'

function formatRecordSummary(record: {
  id: string
  kind: string
  status: string
  title: string
  tags: readonly string[]
  content: string
  provenance: { source: string; author: string; updatedAt: number; fileRefs: readonly { path: string }[] }
  invalidation?: { trigger: string; reason: string }
}, score?: number): string {
  const header = [
    `[${record.id}] (${record.kind} · ${record.status}) ${record.title}`,
    ...(score !== undefined ? [`score=${score.toFixed(3)}`] : []),
    ...(record.tags.length ? [`tags=${record.tags.join(',')}`] : []),
  ].join(' · ')
  const refs = record.provenance.fileRefs.length
    ? `\n  fileRefs: ${record.provenance.fileRefs.map(ref => ref.path).join(', ')}`
    : ''
  const inv = record.invalidation
    ? `\n  invalidation (${record.invalidation.trigger}): ${record.invalidation.reason}`
    : ''
  return `${header}\n  provenance: ${record.provenance.source} by ${record.provenance.author} (updated ${new Date(record.provenance.updatedAt).toISOString()})${refs}${inv}\n  ${record.content}`
}

export function createKnowledgeTools(): ToolDefinition[] {
  const knowledgeSearch: ToolDefinition = {
    name: 'knowledge_search',
    risk: 'read',
    parallelSafe: true,
    description: 'Search workspace-scoped durable project knowledge (decisions, conventions, constraints, workflows, user notes). Optionally checks referenced files for drift and can include live repository-derived instruction summaries separately.',
    schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query (empty string lists recent matching records).' },
        kinds: {
          type: 'array',
          items: { type: 'string', enum: ['user-note', 'project-decision', 'convention', 'constraint', 'workflow'] },
        },
        tags: { type: 'array', items: { type: 'string' } },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        includeStale: { type: 'boolean' },
        includeInvalidated: { type: 'boolean' },
        checkDrift: { type: 'boolean' },
        includeDerivedRepoFacts: { type: 'boolean' },
      },
    },
    async execute(args, ctx) {
      const store = new ProjectKnowledgeStore(ctx.cwd)
      const result = await store.search({
        query: typeof args.query === 'string' ? args.query : '',
        kinds: Array.isArray(args.kinds) ? args.kinds as KnowledgeKind[] : undefined,
        tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
        limit: typeof args.limit === 'number' ? args.limit : 10,
        includeStale: args.includeStale !== false,
        includeInvalidated: args.includeInvalidated === true,
        checkDrift: args.checkDrift === true,
        signal: ctx.abort,
      })
      const derived = args.includeDerivedRepoFacts === true
        ? await store.collectDerivedRepoFacts()
        : []

      const sections: string[] = []
      if (result.hits.length === 0) {
        sections.push('No matching durable project knowledge records found.')
      } else {
        sections.push(
          `Durable project knowledge (${result.hits.length}/${result.totalExamined}, mode=${result.retrievalMode}):\n`
          + result.hits.map(hit => formatRecordSummary(hit.record, hit.score)).join('\n\n'),
        )
      }
      if (derived.length > 0) {
        sections.push(
          `Repository-derived facts (non-durable, ${derived.length}):\n`
          + derived.map(fact => `- [${fact.scope}] ${fact.sourcePath} (sha256=${fact.sha256.slice(0, 12)}): ${fact.excerpt.slice(0, 160).replace(/\s+/g, ' ')}`).join('\n'),
        )
      }
      return {
        title: 'Project knowledge search',
        output: sections.join('\n\n'),
        metadata: {
          knowledge: {
            retrievalMode: result.retrievalMode,
            totalExamined: result.totalExamined,
            hitIds: result.hits.map(h => h.record.id),
            derivedCount: derived.length,
          },
        },
      }
    },
  }

  const knowledgeSave: ToolDefinition = {
    name: 'knowledge_save',
    risk: 'write',
    parallelSafe: false,
    description: 'Save or update a durable, provenance-bearing project knowledge record in the workspace store. Never stores secrets or repository-derived facts.',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Optional existing knowledge record ID to update.' },
        kind: { type: 'string', enum: ['user-note', 'project-decision', 'convention', 'constraint', 'workflow'] },
        title: { type: 'string' },
        content: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        fileRefs: { type: 'array', items: { type: 'string' }, description: 'Optional workspace-relative file paths hashed for drift invalidation.' },
        expiresAt: { type: 'integer', description: 'Optional future Unix timestamp (ms) when this record becomes stale.' },
      },
      required: ['kind', 'title', 'content'],
    },
    async execute(args, ctx) {
      const store = new ProjectKnowledgeStore(ctx.cwd)
      const saved = await store.save({
        id: typeof args.id === 'string' ? args.id : undefined,
        kind: args.kind as KnowledgeKind,
        title: String(args.title || ''),
        content: String(args.content || ''),
        tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
        fileRefs: Array.isArray(args.fileRefs) ? args.fileRefs.map(String) : undefined,
        expiresAt: typeof args.expiresAt === 'number' ? args.expiresAt : undefined,
        source: 'agent',
        author: ctx.agent || 'agent',
        sessionId: ctx.sessionID,
        turnId: ctx.turnId,
      })
      return {
        title: `Saved knowledge ${saved.id}`,
        output: formatRecordSummary(saved),
        metadata: { knowledge: { id: saved.id, version: saved.version, status: saved.status, contentHash: saved.contentHash } },
      }
    },
  }

  const knowledgeInvalidate: ToolDefinition = {
    name: 'knowledge_invalidate',
    risk: 'write',
    parallelSafe: false,
    description: 'Explicitly invalidate or re-verify a durable project knowledge record with audit provenance.',
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        action: { type: 'string', enum: ['invalidate', 'verify'] },
        reason: { type: 'string', description: 'Required when action is invalidate.' },
        supersededBy: { type: 'string', description: 'Optional replacement knowledge record ID.' },
        refreshFileRefs: { type: 'boolean', description: 'When verifying a stale record, re-hash referenced workspace files.' },
      },
      required: ['id', 'action'],
    },
    async execute(args, ctx) {
      const store = new ProjectKnowledgeStore(ctx.cwd)
      const id = String(args.id || '')
      if (args.action === 'verify') {
        const verified = await store.verify(id, {
          by: ctx.agent || 'agent',
          refreshFileRefs: args.refreshFileRefs === true,
        })
        return {
          title: `Verified knowledge ${verified.id}`,
          output: formatRecordSummary(verified),
          metadata: { knowledge: { id: verified.id, version: verified.version, status: verified.status } },
        }
      }
      const invalidated = await store.invalidate(id, {
        reason: String(args.reason || 'Invalidated by agent'),
        by: ctx.agent || 'agent',
        supersededBy: typeof args.supersededBy === 'string' ? args.supersededBy : undefined,
      })
      return {
        title: `Invalidated knowledge ${invalidated.id}`,
        output: formatRecordSummary(invalidated),
        metadata: { knowledge: { id: invalidated.id, version: invalidated.version, status: invalidated.status } },
      }
    },
  }

  return [knowledgeSearch, knowledgeSave, knowledgeInvalidate]
}
