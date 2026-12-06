import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const { Agent } = await import('../../dist/agent/agent.js')
const { SessionStore } = await import('../../dist/session/store.js')
const { ToolRegistry } = await import('../../dist/tools/registry.js')
const { PermissionGate } = await import('../../dist/tools/permissions.js')
const { builtinTools } = await import('../../dist/tools/builtin.js')

async function run(withLsp) {
  const root = await mkdtemp(path.join(tmpdir(), 'termagent-16a3-agent-tools-'))
  try {
    const sessions = new SessionStore(path.join(root, 'sessions'))
    const session = await sessions.create(root, 'mock')
    const registry = new ToolRegistry(new PermissionGate('auto'))
    for (const tool of builtinTools({ timeout: 1_000, maxOutput: 4_096 })) registry.add(tool)
    let schemas = []
    const provider = {
      async *stream(_messages, requestTools) {
        schemas = requestTools.map(tool => tool.function.name)
        yield { type: 'text', delta: 'ready' }
        yield { type: 'done', finishReason: 'stop' }
      },
    }
    const lspDocuments = withLsp ? { afterMutation: async () => [] } : undefined
    await new Agent(provider, registry, sessions, 4).run({
      sessionId: session.id, messages: [], cwd: root, instructions: 'Test LSP tool availability.',
      prompt: 'Inspect the code.', mode: 'build', ...(lspDocuments ? { lspDocuments } : {}),
    })
    return schemas
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('16A.3: Agent exposes LSP navigation tools only when a trusted coordinator is injected', async () => {
  const without = await run(false)
  assert.equal(without.some(name => name.startsWith('lsp_')), false)
  const withLsp = await run(true)
  assert.deepEqual(withLsp.filter(name => name.startsWith('lsp_')).sort(), [
    'lsp_definition', 'lsp_document_symbols', 'lsp_references', 'lsp_workspace_symbols',
  ])
})
