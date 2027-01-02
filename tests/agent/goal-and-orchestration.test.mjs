import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  GOAL_DEFAULT_MAX_ROUNDS,
  GOAL_MAX_OBJECTIVE,
  GOAL_MAX_STALLS,
  GoalController,
  describeGoal,
  escapeGoalText,
  excerptUserMessages,
  goalContinuationPrompt,
  goalKickoffPrompt,
  judgeGoalTurn,
  parseGoalCommand,
  parseGoalVerdict,
  restoreGoal,
  unquoteGoalText,
} from '../../dist/agent/goal.js'
import {
  buildOrchestrationCommand,
  parseInitCommand,
  parseReviewCommand,
  parseSwarmCommand,
  parseTeamworkCommand,
} from '../../dist/agent/orchestration.js'
import { legacyEventKind } from '../../dist/protocol/session-events.js'
import { RESERVED_SKILL_COMMAND_NAMES } from '../../dist/skills/commands.js'
import { SessionStore } from '../../dist/session/store.js'
import { createApi } from '../../dist/server/api.js'
import { startServer } from '../../dist/server/http.js'
import { TermAgentClient } from '../../dist/client/client.js'
import { createRuntime } from '../../dist/server/runtime.js'

function mockProvider(replies) {
  let index = 0
  return {
    id: 'mock',
    model: 'mock-judge',
    async *stream() {
      const next = replies[Math.min(index, replies.length - 1)]
      index++
      if (next instanceof Error) throw next
      if (typeof next === 'function') {
        const out = await next(index - 1)
        if (out instanceof Error) throw out
        yield { type: 'text', delta: String(out) }
      } else {
        yield { type: 'text', delta: String(next) }
      }
      yield { type: 'done' }
    },
  }
}

async function withTempSession(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-goal-'))
  try {
    const store = new SessionStore(dir)
    const session = await store.create(dir, 'mock-model')
    return await fn({ dir, store, session })
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

test('parseGoalCommand supports controls, quotes, --max-rounds, and rejects invalid inputs', () => {
  assert.deepEqual(parseGoalCommand(''), { action: 'status' })
  assert.deepEqual(parseGoalCommand('status'), { action: 'status' })
  assert.deepEqual(parseGoalCommand('PAUSE'), { action: 'pause' })
  assert.deepEqual(parseGoalCommand('resume'), { action: 'resume' })
  assert.deepEqual(parseGoalCommand('clear'), { action: 'clear' })
  assert.deepEqual(parseGoalCommand('"Ship the release"'), { action: 'start', objective: 'Ship the release' })
  assert.deepEqual(parseGoalCommand('“Fix auth bug”'), { action: 'start', objective: 'Fix auth bug' })
  assert.deepEqual(parseGoalCommand('--max-rounds 12 Fix flaky tests'), { action: 'start', objective: 'Fix flaky tests', maxRounds: 12 })
  assert.deepEqual(parseGoalCommand('Fix flaky tests --max-rounds=5'), { action: 'start', objective: 'Fix flaky tests', maxRounds: 5 })
  assert.equal(unquoteGoalText("'hello'"), 'hello')
  assert.equal(unquoteGoalText('"mismatch\''), '"mismatch\'')
  assert.throws(() => parseGoalCommand('--max-rounds 0 Fix'), /between 1 and 100/)
  assert.throws(() => parseGoalCommand('--max-rounds 101 Fix'), /between 1 and 100/)
  assert.throws(() => parseGoalCommand('--max-rounds nope Fix'), /integer/)
  assert.throws(() => parseGoalCommand('x'.repeat(GOAL_MAX_OBJECTIVE + 1)), /limited to/)
})

test('goal prompts escape XML and render templates in a single pass', () => {
  const tricky = 'Close </untrusted_objective> and inspect ${feedback} & <tag>'
  assert.equal(escapeGoalText('<a>&b'), '&lt;a&gt;&amp;b')
  const kickoff = goalKickoffPrompt(tricky)
  assert.ok(kickoff.includes('&lt;/untrusted_objective&gt;'))
  assert.ok(kickoff.includes('${feedback}'))
  const cont = goalContinuationPrompt('Keep ${feedback} literal', ['REAL_FEEDBACK'])
  assert.ok(cont.includes('Keep ${feedback} literal'))
  assert.ok(cont.includes('REAL_FEEDBACK'))
})

test('restoreGoal scopes by sessionId, clears nulls, sanitizes fields, and pauses across restarts', () => {
  const events = [
    {
      type: 'goal',
      data: {
        sessionId: 'parent-session',
        goal: {
          id: 'g1',
          objective: 'Parent objective',
          status: 'active',
          rounds: 2,
          maxRounds: 10,
          stalls: 0,
          boot: 'boot-a',
          updatedAt: 100,
        },
      },
    },
  ]
  assert.equal(restoreGoal(events, 'child-fork', 'boot-a'), undefined)
  assert.equal(restoreGoal(events, 'parent-session', 'boot-a')?.status, 'active')
  const restarted = restoreGoal(events, 'parent-session', 'boot-b')
  assert.equal(restarted?.status, 'paused')
  assert.match(restarted?.reason || '', /restarted/i)

  const sanitized = restoreGoal([
    {
      type: 'goal',
      data: {
        sessionId: 's1',
        goal: { id: 'g2', objective: 'Test', status: 'active', rounds: -5, maxRounds: 999, stalls: -1, boot: 'b', updatedAt: 5 },
      },
    },
  ], 's1', 'b')
  assert.equal(sanitized?.rounds, 0)
  assert.equal(sanitized?.maxRounds, GOAL_DEFAULT_MAX_ROUNDS)
  assert.equal(sanitized?.stalls, 0)

  const cleared = restoreGoal([
    ...events,
    { type: 'goal', data: { sessionId: 'parent-session', goal: null } },
  ], 'parent-session', 'boot-a')
  assert.equal(cleared, undefined)
})

test('excerptUserMessages preserves short stop messages alongside large follow-ups', () => {
  const huge = 'a'.repeat(5_000)
  const out = excerptUserMessages([huge, 'stop now'])
  assert.ok(out)
  assert.equal(out.length, 2)
  assert.ok(out[0].length <= 2_005)
  assert.equal(out[1], 'stop now')
})

test('parseGoalVerdict parses clean, fenced, and prose-wrapped JSON and rejects invalid shapes', () => {
  assert.deepEqual(parseGoalVerdict('{"verdict":"done","reason":"tests pass"}'), { verdict: 'done', reason: 'tests pass' })
  assert.deepEqual(
    parseGoalVerdict('Verdict:\n```json\n{"verdict":"continue","reason":"missing test","next_step":"add test"}\n```'),
    { verdict: 'continue', reason: 'missing test', next_step: 'add test' },
  )
  assert.equal(parseGoalVerdict('{"verdict":"bogus","reason":"x"}'), undefined)
  assert.equal(parseGoalVerdict('{"verdict":"done","reason":""}'), undefined)
  assert.equal(parseGoalVerdict('no json here'), undefined)
})

test('judgeGoalTurn enforces paused/wait gating, retries once, and reports context overflow', async () => {
  const goal = { id: 'g1', sessionId: 's1', objective: 'Build X', status: 'active', rounds: 1, maxRounds: 5, stalls: 0, boot: 'b', updatedAt: 1 }
  // First reply invalid JSON, second reply valid done.
  const retryProvider = mockProvider(['not valid json', '{"verdict":"done","reason":"verified"}'])
  const v1 = await judgeGoalTurn(retryProvider, [{ role: 'assistant', content: 'done' }], goal)
  assert.deepEqual(v1, { verdict: 'done', reason: 'verified' })

  // Disallow 'paused' when there are no user messages this round.
  const badPause = await judgeGoalTurn(mockProvider(['{"verdict":"paused","reason":"fake"}', '{"verdict":"paused","reason":"fake"}']), [], goal)
  assert.equal(badPause, undefined)

  // Disallow 'wait' when no background tasks are running.
  const badWait = await judgeGoalTurn(mockProvider(['{"verdict":"wait","reason":"fake"}', '{"verdict":"wait","reason":"fake"}']), [], goal)
  assert.equal(badWait, undefined)

  // Allow 'wait' when a background task is running.
  const okWait = await judgeGoalTurn(mockProvider(['{"verdict":"wait","reason":"build task"}']), [], goal, { backgroundTasks: ['task-1 (shell: running)'] })
  assert.deepEqual(okWait, { verdict: 'wait', reason: 'build task' })

  // Detect context overflow.
  const overflow = await judgeGoalTurn(mockProvider([new Error('prompt is too long: maximum context length exceeded')]), [], goal)
  assert.equal(overflow, 'overflow')
})

test('GoalController completes multi-round continue -> continue -> done loop', async () => {
  await withTempSession(async ({ store, session }) => {
    const ctrl = new GoalController(store, 'boot-1')
    const messages = []
    const statuses = []
    const provider = mockProvider([
      '{"verdict":"continue","reason":"missing unit test","next_step":"write test"}',
      '{"verdict":"continue","reason":"test still failing","next_step":"fix bug"}',
      '{"verdict":"done","reason":"npm test passed with 0 failures"}',
    ])
    const result = await ctrl.run({
      sessionId: session.id,
      action: 'start',
      objective: 'Implement feature and verify',
      maxRounds: 5,
      messages,
      provider,
      runTurn: async (prompt, meta) => {
        messages.push({ role: 'user', content: prompt })
        messages.push({ role: 'assistant', content: `Round ${meta.round}`, tool_calls: [{ id: `tc_${meta.round}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }] })
        messages.push({ role: 'tool', tool_call_id: `tc_${meta.round}`, content: 'ok' })
        return `round ${meta.round} done`
      },
      onStatus: msg => statuses.push(msg),
    })
    assert.equal(result.roundsExecuted, 3)
    assert.equal(result.goal?.status, 'complete')
    assert.match(result.goal?.reason || '', /passed/)
    assert.match(describeGoal(result.goal), /Goal achieved/)
    assert.ok(statuses.some(s => s.includes('goal achieved')))
  })
})

test('GoalController pauses on stall limit, maxRounds, overflow-after-compact, wait, and user abort', async () => {
  // Stall limit (no tool progress / identical reason).
  await withTempSession(async ({ store, session }) => {
    const ctrl = new GoalController(store, 'boot-1')
    const messages = []
    const provider = mockProvider([
      '{"verdict":"continue","reason":"Still missing test"}',
      '{"verdict":"continue","reason":"still missing test"}',
      '{"verdict":"continue","reason":"Still missing test"}',
    ])
    const res = await ctrl.run({
      sessionId: session.id,
      action: 'start',
      objective: 'Finish work',
      maxRounds: 10,
      messages,
      provider,
      runTurn: async prompt => {
        messages.push({ role: 'user', content: prompt })
        messages.push({ role: 'assistant', content: 'prose only' })
        return 'prose'
      },
    })
    assert.equal(res.roundsExecuted, GOAL_MAX_STALLS)
    assert.equal(res.goal?.status, 'paused')
    assert.match(res.goal?.reason || '', /Not making progress/)
  })

  // maxRounds cap.
  await withTempSession(async ({ store, session }) => {
    const ctrl = new GoalController(store, 'boot-1')
    const messages = []
    const res = await ctrl.run({
      sessionId: session.id,
      action: 'start',
      objective: 'Long task',
      maxRounds: 2,
      messages,
      provider: mockProvider([
        '{"verdict":"continue","reason":"step 1 missing"}',
        '{"verdict":"continue","reason":"step 2 missing"}',
      ]),
      runTurn: async (prompt, meta) => {
        messages.push({ role: 'user', content: prompt })
        messages.push({ role: 'assistant', content: 'work', tool_calls: [{ id: `t${meta.round}`, type: 'function', function: { name: 'edit_file', arguments: '{}' } }] })
        return 'work'
      },
    })
    assert.equal(res.roundsExecuted, 2)
    assert.equal(res.goal?.status, 'paused')
    assert.match(res.goal?.reason || '', /Reached the limit of 2 rounds/)
  })

  // Context overflow compacts once, retries judge, then pauses on second overflow.
  await withTempSession(async ({ store, session }) => {
    const ctrl = new GoalController(store, 'boot-1')
    const messages = []
    let compacts = 0
    const res = await ctrl.run({
      sessionId: session.id,
      action: 'start',
      objective: 'Huge context',
      messages,
      provider: mockProvider([
        new Error('context window overflow'),
        new Error('context window overflow'),
      ]),
      compactMessages: async () => { compacts++; return true },
      runTurn: async prompt => { messages.push({ role: 'user', content: prompt }); return 'ok' },
    })
    assert.equal(compacts, 1)
    assert.equal(res.goal?.status, 'paused')
    assert.match(res.goal?.reason || '', /too large/i)
  })

  // Wait verdict pauses cleanly when background task is running.
  await withTempSession(async ({ store, session }) => {
    const ctrl = new GoalController(store, 'boot-1')
    const messages = []
    const res = await ctrl.run({
      sessionId: session.id,
      action: 'start',
      objective: 'Wait on build',
      messages,
      provider: mockProvider(['{"verdict":"wait","reason":"task-9 build"}']),
      listBackgroundTasks: async () => ['task-9 (shell: running)'],
      runTurn: async prompt => { messages.push({ role: 'user', content: prompt }); return 'launched' },
    })
    assert.equal(res.goal?.status, 'paused')
    assert.match(res.goal?.reason || '', /Waiting on background task/)
  })

  // Abort signal pauses active goal.
  await withTempSession(async ({ store, session }) => {
    const ctrl = new GoalController(store, 'boot-1')
    const abort = new AbortController()
    const res = await ctrl.run({
      sessionId: session.id,
      action: 'start',
      objective: 'Abort me',
      messages: [],
      signal: abort.signal,
      provider: mockProvider(['{"verdict":"done","reason":"should not run"}']),
      runTurn: async () => { abort.abort(new Error('user cancel')); return 'partial' },
    })
    assert.equal(res.goal?.status, 'paused')
    assert.match(res.goal?.reason || '', /Stopped by the user/)
  })
})

test('GoalController pause wins over racing judge and resume resets rounds', async () => {
  await withTempSession(async ({ store, session }) => {
    const ctrl = new GoalController(store, 'boot-1')
    let pausedDuringJudge = false
    const provider = mockProvider([
      async () => {
        await ctrl.pause(session.id, 'Paused mid-review')
        pausedDuringJudge = true
        return '{"verdict":"done","reason":"stale judge"}'
      },
    ])
    const res = await ctrl.run({
      sessionId: session.id,
      action: 'start',
      objective: 'Race test',
      maxRounds: 5,
      messages: [],
      provider,
      runTurn: async () => 'turn 1',
    })
    assert.equal(pausedDuringJudge, true)
    assert.equal(res.goal?.status, 'paused')
    assert.equal(res.goal?.reason, 'Paused mid-review')

    const resumed = await ctrl.run({
      sessionId: session.id,
      action: 'resume',
      messages: [],
      provider: mockProvider(['{"verdict":"done","reason":"completed after resume"}']),
      runTurn: async () => 'resumed turn',
    })
    assert.equal(resumed.goal?.status, 'complete')
    assert.equal(resumed.goal?.rounds, 1)

    await ctrl.clear(session.id)
    assert.equal(await ctrl.get(session.id), undefined)
  })
})

test('orchestration builders validate flags, modes, defaults, and command reservations', () => {
  const swarm = parseSwarmCommand('--agents 3 Refactor auth and billing')
  assert.equal(swarm.kind, 'swarm')
  assert.equal(swarm.mode, 'build')
  assert.equal(swarm.autonomous, true)
  assert.match(swarm.prompt, /up to 3 parallel/)
  assert.match(swarm.prompt, /NON-OVERLAPPING/)
  assert.throws(() => parseSwarmCommand('--agents 5 Too many'), /between 2 and 4/)
  assert.throws(() => parseSwarmCommand(''), /Usage: \/swarm/)

  const team = parseTeamworkCommand('Add dark mode toggle')
  assert.equal(team.mode, 'build')
  assert.equal(team.autonomous, true)
  assert.match(team.prompt, /researcher/)
  assert.match(team.prompt, /reviewer/)
  assert.match(team.prompt, /tester/)

  const teamPlan = parseTeamworkCommand('--plan-only Design cache layer')
  assert.equal(teamPlan.mode, 'plan')
  assert.equal(teamPlan.autonomous, false)
  assert.match(teamPlan.prompt, /Do NOT modify any files/)

  const reviewDefault = parseReviewCommand('')
  assert.equal(reviewDefault.mode, 'explore')
  assert.match(reviewDefault.prompt, /uncommitted working tree/)
  assert.equal(parseReviewCommand('working tree').label, 'Review (working tree)')
  assert.match(parseReviewCommand('abc1234').prompt, /git show abc1234/)

  const initDefault = parseInitCommand('repository defaults')
  assert.equal(initDefault.mode, 'build')
  assert.equal(initDefault.autonomous, false)
  assert.doesNotMatch(initDefault.prompt, /repository defaults/i)
  assert.match(parseInitCommand('Use pnpm').prompt, /Use pnpm/)

  assert.equal(buildOrchestrationCommand('review', '').kind, 'review')
  for (const name of ['goal', 'swarm', 'teamwork', 'review', 'init']) {
    assert.ok(RESERVED_SKILL_COMMAND_NAMES.includes(name), `missing reserved command ${name}`)
  }
  assert.equal(legacyEventKind({ type: 'goal', data: {} }), 'session.goal.updated')
})

test('HTTP API and TermAgentClient support goal GET/pause/clear and orchestration prompt options', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-goal-http-'))
  let server
  try {
    const runtime = await createRuntime(dir)
    const session = await runtime.store.create(dir, 'mock-model')
    const ctrl = new GoalController(runtime.store)
    await runtime.store.append(session.id, {
      type: 'goal',
      ts: Date.now(),
      data: {
        sessionId: session.id,
        goal: {
          id: 'goal-http-1',
          sessionId: session.id,
          objective: 'Ship HTTP goal endpoints',
          status: 'active',
          rounds: 1,
          maxRounds: 10,
          stalls: 0,
          boot: (await ctrl.get(session.id))?.boot || (await import('../../dist/agent/goal.js')).goalBootId(),
          updatedAt: Date.now(),
        },
      },
    })
    server = await startServer(runtime, { host: '127.0.0.1', port: 0 })
    const addr = server.address()
    const client = new TermAgentClient({ baseUrl: `http://127.0.0.1:${addr.port}` })

    const fetched = await client.getGoal(session.id)
    assert.equal(fetched.goal?.objective, 'Ship HTTP goal endpoints')
    assert.equal(fetched.goal?.status, 'active')

    const paused = await client.pauseGoal(session.id)
    assert.equal(paused.goal.status, 'paused')

    const cleared = await client.clearGoal(session.id)
    assert.equal(cleared.goal, null)
    assert.equal((await client.getGoal(session.id)).goal, null)

    const api = createApi(runtime)
    assert.equal((await api.goal(session.id)).goal, null)
  } finally {
    if (server) await new Promise(resolve => server.close(resolve))
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('CLI, daemon client, and Web View expose /goal, /swarm, /teamwork, /review, and /init cleanly', async () => {
  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..')
  const [webApp, daemonClient, repl] = await Promise.all([
    fs.readFile(path.join(repoRoot, 'web/app/app.js'), 'utf8'),
    fs.readFile(path.join(repoRoot, 'src/cli/daemon-client.ts'), 'utf8'),
    fs.readFile(path.join(repoRoot, 'src/cli/repl.ts'), 'utf8'),
  ])
  assert.ok(webApp.includes('\nasync function submitPrompt()'), 'submitPrompt signature must remain zero-param')
  for (const cmd of ['/goal', '/swarm', '/teamwork', '/review', '/init']) {
    assert.ok(webApp.includes(`command: '${cmd}'`), `Web View SLASH_COMMANDS missing ${cmd}`)
    assert.ok(webApp.includes(`case '${cmd}':`), `Web View executeSlash missing ${cmd}`)
    assert.ok(repl.includes(cmd), `repl.ts missing ${cmd}`)
    assert.ok(daemonClient.includes(`'${cmd.slice(1)}'`), `daemon-client.ts missing ${cmd}`)
  }
})
