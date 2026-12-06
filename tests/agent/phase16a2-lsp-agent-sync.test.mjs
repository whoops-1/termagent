import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

async function harness() {
  const { Agent } = await import('../../dist/agent/agent.js')
  const { SessionStore } = await import('../../dist/session/store.js')
  const { ToolRegistry } = await import('../../dist/tools/registry.js')
  const { PermissionGate } = await import('../../dist/tools/permissions.js')
  const root = await mkdtemp(path.join(tmpdir(), 'termagent-16a2-agent-'))
  const sessions = new SessionStore(path.join(root, 'sessions'))
  const session = await sessions.create(root, 'mock')
  const registry = new ToolRegistry(new PermissionGate('auto'))
  return { Agent, sessions, session, registry, root }
}

test('16A.2: Agent synchronizes successful mutations and exposes LSP diagnostics to the model', async () => {
  const h = await harness()
  const target = path.join(h.root, 'src', 'example.ts')
  const calls = []
  const toolResults = []
  h.registry.add({
    name: 'write_file',
    description: 'write a source file',
    risk: 'write',
    schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    execute: async () => {
      await import('node:fs/promises').then(({ mkdir }) => mkdir(path.dirname(target), { recursive: true }))
      await writeFile(target, 'const answer: string = 42\n')
      return {
        output: 'wrote example.ts',
        metadata: { mutation: { path: target, operation: 'update', beforeHash: 'before', afterHash: 'after' } },
      }
    },
  })
  const provider = {
    async *stream(messages) {
      calls.push(messages.map(message => ({ role: message.role, content: message.content })))
      if (calls.length === 1) {
        yield { type: 'tool_call', call: { id: 'write-1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: target }) } } }
        yield { type: 'done', finishReason: 'tool_calls' }
      } else {
        yield { type: 'text', delta: 'finished' }
        yield { type: 'done', finishReason: 'stop' }
      }
    },
  }
  const lspDocuments = {
    async afterMutation(mutation, options) {
      assert.equal(mutation.path, target)
      assert.equal(options.cwd, h.root)
      return [{
        serverId: 'typescript',
        filePath: target,
        status: 'failed',
        diagnosticCount: 1,
        errorCount: 1,
        warningCount: 0,
        diagnostics: [{ message: 'Type string is not assignable to number', severity: 1 }],
      }]
    },
  }
  try {
    const agent = new h.Agent(provider, h.registry, h.sessions, 3)
    await agent.run({
      sessionId: h.session.id,
      messages: [],
      cwd: h.root,
      instructions: 'Make the requested change and inspect diagnostics.',
      prompt: 'write the file',
      mode: 'build',
      lspDocuments,
      onToolResult: (name, output, metadata) => toolResults.push({ name, output, metadata }),
    })

    assert.equal(toolResults.length, 1)
    assert.equal(toolResults[0].name, 'write_file')
    assert.equal(toolResults[0].metadata.lspDiagnostics[0].status, 'failed')
    assert.match(toolResults[0].output, /LSP diagnostics after mutation/)
    assert.match(toolResults[0].output, /Type string is not assignable to number/)
    const toolMessage = calls[1].find(message => message.role === 'tool')
    assert.match(toolMessage.content, /LSP diagnostics after mutation/)
  } finally {
    await rm(h.root, { recursive: true, force: true })
  }
})

test('16A.2: absent LSP integration leaves the normal write result unchanged', async () => {
  const h = await harness()
  const target = path.join(h.root, 'example.txt')
  let toolOutput
  h.registry.add({
    name: 'write_file',
    description: 'write a text file',
    risk: 'write',
    schema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({ output: 'wrote without LSP', metadata: { mutation: { path: target, operation: 'create' } } }),
  })
  const provider = {
    async *stream(messages) {
      if (!messages.some(message => message.role === 'tool')) {
        yield { type: 'tool_call', call: { id: 'write-1', type: 'function', function: { name: 'write_file', arguments: '{}' } } }
        yield { type: 'done', finishReason: 'tool_calls' }
      } else {
        yield { type: 'text', delta: 'done' }
        yield { type: 'done', finishReason: 'stop' }
      }
    },
  }
  try {
    await new h.Agent(provider, h.registry, h.sessions, 2).run({
      sessionId: h.session.id,
      messages: [],
      cwd: h.root,
      instructions: 'Test optional integration.',
      prompt: 'write',
      mode: 'build',
      onToolResult: (_name, output, metadata) => { toolOutput = { output, metadata } },
    })
    assert.equal(toolOutput.output, 'wrote without LSP')
    assert.equal(toolOutput.metadata.lspDiagnostics, undefined)
  } finally {
    await rm(h.root, { recursive: true, force: true })
  }
})

test('16A.2: asynchronous LSP diagnostics are attached to the next provider request after a write wait expires', async () => {
  const h = await harness()
  const target = path.join(h.root, 'src', 'delayed.cpp')
  const calls = []
  h.registry.add({
    name: 'write_file',
    description: 'write a C++ file',
    risk: 'write',
    schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    execute: async () => {
      await import('node:fs/promises').then(({ mkdir }) => mkdir(path.dirname(target), { recursive: true }))
      await writeFile(target, 'int main() {}\n')
      return { output: 'wrote delayed.cpp', metadata: { mutation: { path: target, operation: 'create' } } }
    },
  })
  let delivered = false
  const provider = {
    async *stream(messages) {
      calls.push(messages.map(message => ({ role: message.role, content: message.content })))
      if (calls.length === 1) {
        yield { type: 'tool_call', call: { id: 'write-delayed', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: target }) } } }
        yield { type: 'done', finishReason: 'tool_calls' }
      } else {
        yield { type: 'text', delta: 'noticed late clangd diagnostic' }
        yield { type: 'done', finishReason: 'stop' }
      }
    },
  }
  const lspDocuments = {
    async afterMutation() {
      return [{ serverId: 'clangd', filePath: target, status: 'provisional', diagnosticCount: 0, errorCount: 0, warningCount: 0, diagnostics: [], reason: 'diagnostic wait window expired; publication remains pending' }]
    },
    collectDiagnosticUpdates() {
      if (delivered) return []
      delivered = true
      return [{
        serverId: 'clangd', filePath: target, status: 'failed', diagnosticCount: 1, errorCount: 1, warningCount: 0,
        diagnostics: [{ message: 'late clangd diagnostic', severity: 1 }],
      }]
    },
  }
  try {
    await new h.Agent(provider, h.registry, h.sessions, 3).run({
      sessionId: h.session.id,
      messages: [],
      cwd: h.root,
      instructions: 'Apply the source change and inspect language-server feedback.',
      prompt: 'write the C++ file',
      mode: 'build',
      lspDocuments,
    })
    const nextRequest = calls[1]
    const notification = nextRequest.find(message => message.role === 'system' && /Asynchronous LSP diagnostic updates/.test(message.content))
    assert.ok(notification, 'late diagnostic update should be attached before the next provider request')
    assert.match(notification.content, /late clangd diagnostic/)
    assert.match(notification.content, /1 errors, 0 warnings/)
  } finally {
    await rm(h.root, { recursive: true, force: true })
  }
})
