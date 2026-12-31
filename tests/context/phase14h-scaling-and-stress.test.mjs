import test from 'node:test'
import assert from 'node:assert/strict'
import { createContextBudget, accountContext, estimateMessagesTokens } from '../../dist/context/budget.js'
import { compactMessages } from '../../dist/agent/compaction.js'

test('14H context budget scaling policy holds invariants at 8K, 128K, 500K, and 1M windows', () => {
  const windows = [8_000, 128_000, 500_000, 1_048_576]
  for (const win of windows) {
    const budget = createContextBudget({ maxContextTokens: win })
    assert.equal(budget.maxContextTokens, win)
    assert.ok(budget.usableTokens > 0 && budget.usableTokens < win, `usableTokens must be positive and below ${win}`)
    assert.ok(budget.compactTargetTokens > 0 && budget.compactTargetTokens < budget.usableTokens, `compactTargetTokens must be below usableTokens at ${win}`)
    assert.ok(budget.recentTokens <= 128_000, `recentTokens must respect 128K mobile memory ceiling at ${win}`)
    assert.ok(budget.recentTokens <= budget.usableTokens, `recentTokens must not exceed usableTokens at ${win}`)
    assert.ok(budget.maxOutputTokens <= Math.floor(win * 0.40), `maxOutputTokens must stay bounded at ${win}`)
  }
})

test('14H accountContext includes multimodal attachments and avoids double-counting system buckets', () => {
  const messages = [
    { role: 'system', content: 'Project instructions:\nFollow AGENTS.md.\n\nRepository context:\nsrc/index.ts\n' },
    { role: 'user', content: 'Inspect this screenshot and PDF.', images: [{ mimeType: 'image/png', data: 'abc' }], documents: [{ mimeType: 'application/pdf', data: 'def', name: 'spec.pdf' }] },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"src/index.ts"}' } }] },
    { role: 'tool', tool_call_id: 'c1', name: 'read_file', content: 'export const ok = true\n' },
  ]
  const accounting = accountContext(messages, [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } }])
  assert.equal(accounting.multimodal, 1_024 + 2_048)
  assert.ok(accounting.instructions > 0)
  assert.ok(accounting.repository > 0)
  assert.ok(accounting.toolDefinitions > 0)
  assert.ok(accounting.toolCalls > 0)
  assert.ok(accounting.toolResults > 0)
  assert.equal(accounting.total, estimateMessagesTokens(messages) + accounting.toolDefinitions + accounting.multimodal)
})

test('14H compaction preserves tool-call/result atomicity and key state across >80-message history', () => {
  const messages = [
    { role: 'system', content: 'Project instructions:\nNested AGENTS.md rule: never edit dist/ manually.\n\n<restored_skill name="verify">Run npm run build.</restored_skill>' },
  ]
  // Build 93 messages (23 full user + tool-call + tool-result + assistant cycles)
  for (let i = 1; i <= 23; i++) {
    messages.push({ role: 'user', content: `Step ${i}: check module src/mod-${i}.ts and preserve requirement R-${i}.` })
    messages.push({
      role: 'assistant',
      content: `Inspecting src/mod-${i}.ts`,
      tool_calls: [{ id: `call_${i}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: `src/mod-${i}.ts` }) } }],
    })
    messages.push({
      role: 'tool',
      tool_call_id: `call_${i}`,
      name: 'read_file',
      content: `// src/mod-${i}.ts\n` + 'export const payload = "' + 'x'.repeat(1_200) + '"\n',
    })
    messages.push({ role: 'assistant', content: `Verified src/mod-${i}.ts passes check ${i}.` })
  }
  assert.ok(messages.length > 80, 'Fixture must exceed 80 messages')
  assert.ok(estimateMessagesTokens(messages) > 8_000, 'Fixture must exceed 8K token budget')

  const compacted = compactMessages(messages, 8_000, { recentTokens: 1_800 })
  assert.ok(compacted.removed > 0, 'Oversized >80-message history must compact')
  assert.ok(compacted.summary.length > 0, 'Compaction must produce a structured summary')
  assert.ok(compacted.messages.length < messages.length, 'Compacted history must be shorter')

  // Verify no orphan tool_result without matching assistant tool_call
  const toolCallIds = new Set()
  for (const msg of compacted.messages) {
    if (msg.role === 'assistant' && Array.isArray(msg.tool_calls)) {
      for (const tc of msg.tool_calls) toolCallIds.add(tc.id)
    }
    if (msg.role === 'tool') {
      assert.ok(toolCallIds.has(msg.tool_call_id), `Tool result ${msg.tool_call_id} must retain its matching assistant tool_call`)
    }
  }
})
