import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Agent } from '../../dist/agent/agent.js'
import { SessionStore } from '../../dist/session/store.js'
import { PermissionGate } from '../../dist/tools/permissions.js'
import { ToolRegistry } from '../../dist/tools/registry.js'

const call = (id, name, args) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
})

async function fixture(prefix) {
  const root = await mkdtemp(path.join(tmpdir(), prefix))
  const sessions = new SessionStore(path.join(root, 'sessions'))
  const session = await sessions.create(root, 'phase16d4-test')
  return { root, sessions, session, registry: new ToolRegistry(new PermissionGate('auto')) }
}

test('16D.4: Agent blocks a repeated completed grep page before executing it again', async () => {
  const f = await fixture('termagent-16d4-agent-search-')
  try {
    let executeCount = 0
    f.registry.add({
      name: 'grep',
      description: 'Search test workspace',
      risk: 'read',
      parallelSafe: true,
      schema: {
        type: 'object',
        properties: {
          pattern: { type: 'string' },
          path: { type: 'string' },
          maxResults: { type: 'integer' },
          offset: { type: 'integer' },
        },
        required: ['pattern'],
      },
      execute: async args => {
        executeCount += 1
        return {
          output: 'src/auth.ts:12: refreshCredential() call',
          metadata: {
            search: {
              pattern: args.pattern,
              path: path.join(f.root, args.path || '.'),
              offset: args.offset || 0,
              limit: args.maxResults || 10,
              matches: 1,
              totalMatches: 1,
              discoveredFiles: [path.join(f.root, 'src', 'auth.ts')],
              truncated: false,
            },
          },
        }
      },
    })

    class Provider {
      calls = 0
      seen = []
      async *stream(messages) {
        this.calls += 1
        this.seen.push(messages.map(message => ({ ...message })))
        if (this.calls <= 2) {
          yield { type: 'tool_call', call: call(`grep-${this.calls}`, 'grep', { pattern: 'refreshCredential', path: 'src', maxResults: 10, offset: 0 }) }
          yield { type: 'done', finishReason: 'tool_calls' }
          return
        }
        yield { type: 'text', delta: 'I reused the existing search result.' }
        yield { type: 'done', finishReason: 'stop' }
      }
    }

    const provider = new Provider()
    const toolResults = []
    const agent = new Agent(provider, f.registry, f.sessions, 0, 12000, 1)
    let finalText = ''
    await agent.run({
      sessionId: f.session.id,
      messages: [],
      cwd: f.root,
      instructions: '',
      prompt: 'Find refreshCredential',
      mode: 'explore',
      onText: value => { finalText += value },
      onToolResult: (name, output, metadata) => toolResults.push({ name, output, metadata }),
    })

    assert.equal(provider.calls, 3)
    assert.equal(executeCount, 1)
    const blocked = toolResults.find(item => item.metadata?.explorationIntervention === 'duplicate-search')
    assert.ok(blocked)
    assert.match(blocked.output, /already completed/i)
    assert.match(finalText, /reused the existing search result/i)
  } finally {
    await rm(f.root, { recursive: true, force: true })
  }
})

test('16D.4: a successful write invalidates the search page so a fresh grep is allowed', async () => {
  const f = await fixture('termagent-16d4-agent-invalidation-')
  try {
    let grepCount = 0
    let writeCount = 0
    const searchArgs = { pattern: 'refreshCredential', path: 'src', maxResults: 10, offset: 0 }
    f.registry.add({
      name: 'grep',
      description: 'Search test workspace',
      risk: 'read',
      parallelSafe: true,
      schema: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' }, maxResults: { type: 'integer' }, offset: { type: 'integer' } }, required: ['pattern'] },
      execute: async args => {
        grepCount += 1
        return {
          output: `search result ${grepCount}`,
          metadata: { search: { pattern: args.pattern, path: path.join(f.root, args.path || '.'), offset: args.offset || 0, limit: args.maxResults || 10, discoveredFiles: [], truncated: false } },
        }
      },
    })
    f.registry.add({
      name: 'write_file',
      description: 'Write test workspace',
      risk: 'write',
      schema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
      execute: async args => {
        writeCount += 1
        return {
          output: 'wrote file',
          metadata: { mutation: { path: path.join(f.root, args.path), operation: 'write', beforeHash: null, afterHash: `test-hash-${writeCount}` } },
        }
      },
    })

    class Provider {
      calls = 0
      async *stream() {
        this.calls += 1
        if (this.calls === 1) {
          yield { type: 'tool_call', call: call('search-before-write', 'grep', searchArgs) }
        } else if (this.calls === 2) {
          yield { type: 'tool_call', call: call('write-between-searches', 'write_file', { path: 'src/auth.ts', content: 'export const changed = true' }) }
        } else if (this.calls === 3) {
          yield { type: 'tool_call', call: call('search-after-write', 'grep', searchArgs) }
        } else {
          yield { type: 'text', delta: 'The search was refreshed after the write.' }
          yield { type: 'done', finishReason: 'stop' }
          return
        }
        yield { type: 'done', finishReason: 'tool_calls' }
      }
    }

    const provider = new Provider()
    const agent = new Agent(provider, f.registry, f.sessions, 0, 12000, 1)
    let finalText = ''
    await agent.run({
      sessionId: f.session.id,
      messages: [],
      cwd: f.root,
      instructions: '',
      prompt: 'Search, update the file, then search again',
      mode: 'code',
      onText: value => { finalText += value },
    })

    assert.equal(provider.calls, 4)
    assert.equal(grepCount, 2)
    assert.equal(writeCount, 1)
    assert.match(finalText, /refreshed after the write/i)
  } finally {
    await rm(f.root, { recursive: true, force: true })
  }
})

test('16D.4: duplicate parallel grep calls reserve one filesystem search', async () => {
  const f = await fixture('termagent-16d4-agent-parallel-')
  try {
    let executeCount = 0
    f.registry.add({
      name: 'grep',
      description: 'Search test workspace',
      risk: 'read',
      parallelSafe: true,
      schema: { type: 'object', properties: { pattern: { type: 'string' }, path: { type: 'string' }, maxResults: { type: 'integer' } }, required: ['pattern'] },
      execute: async args => {
        executeCount += 1
        await new Promise(resolve => setTimeout(resolve, 20))
        return { output: 'one search result', metadata: { search: { pattern: args.pattern, path: path.join(f.root, args.path || '.'), limit: args.maxResults || 10, truncated: false, discoveredFiles: [] } } }
      },
    })

    class Provider {
      calls = 0
      async *stream() {
        this.calls += 1
        if (this.calls === 1) {
          yield { type: 'tool_call', call: call('parallel-grep-1', 'grep', { pattern: 'sameQuery', path: '.', maxResults: 10 }) }
          yield { type: 'tool_call', call: call('parallel-grep-2', 'grep', { pattern: 'sameQuery', path: '.', maxResults: 10 }) }
          yield { type: 'done', finishReason: 'tool_calls' }
          return
        }
        yield { type: 'text', delta: 'One duplicate search was suppressed.' }
        yield { type: 'done', finishReason: 'stop' }
      }
    }

    const provider = new Provider()
    const results = []
    await new Agent(provider, f.registry, f.sessions, 0, 12000, 1).run({
      sessionId: f.session.id,
      messages: [],
      cwd: f.root,
      instructions: '',
      prompt: 'Search sameQuery',
      mode: 'explore',
      onToolResult: (name, output, metadata) => results.push({ name, output, metadata }),
    })

    assert.equal(executeCount, 1)
    assert.equal(provider.calls, 2)
    assert.equal(results.filter(item => item.metadata?.explorationIntervention === 'duplicate-search').length, 1)
  } finally {
    await rm(f.root, { recursive: true, force: true })
  }
})
