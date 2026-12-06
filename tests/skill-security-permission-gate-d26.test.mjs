import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { interpolateCommandTemplate } from '../dist/agent/interpolation.js'
import { PermissionGate } from '../dist/tools/permissions.js'
import { ToolRegistry } from '../dist/tools/registry.js'

function makeRegistry(choice) {
  const gate = new PermissionGate('ask')
  const requests = []
  gate.setRequester(async request => {
    requests.push(request)
    return choice
  })
  let executions = 0
  const registry = new ToolRegistry(gate)
  registry.add({
    name: 'bash',
    risk: 'shell',
    description: 'Run a permission-checked shell command',
    schema: {
      type: 'object',
      properties: { command: { type: 'string' } },
      required: ['command'],
    },
    async execute(args) {
      executions++
      return { output: `ran:${args.command}` }
    },
  })
  return { registry, requests, executions: () => executions }
}

function shellRunner(registry) {
  return command => registry.execute('bash', { command }, {
    sessionID: 'd26-test-session',
    agent: 'build',
    cwd: os.tmpdir(),
    abort: new AbortController().signal,
    toolCallId: 'd26-test-call',
  }).then(result => result.output)
}

test('embedded shell interpolation fails closed without an authorized runner', async () => {
  await assert.rejects(
    interpolateCommandTemplate('Run this: !`whoami`', [], os.tmpdir()),
    /requires an authorized shell runner/,
  )
})

test('embedded shell interpolation asks the normal permission gate before execution', async () => {
  const { registry, requests, executions } = makeRegistry('deny')
  await assert.rejects(
    interpolateCommandTemplate('Result: !`whoami`', [], os.tmpdir(), 12000, undefined, shellRunner(registry)),
    /Permission denied for bash/,
  )
  assert.equal(requests.length, 1)
  assert.equal(requests[0].action, 'shell')
  assert.deepEqual(requests[0].resources, ['whoami'])
  assert.equal(executions(), 0)
})

test('approved embedded shell interpolation uses the registered managed bash tool', async () => {
  const { registry, requests, executions } = makeRegistry('once')
  const rendered = await interpolateCommandTemplate(
    'Result: !`printf hello`',
    [],
    os.tmpdir(),
    12000,
    undefined,
    shellRunner(registry),
  )
  assert.equal(rendered, 'Result: ran:printf hello')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].action, 'shell')
  assert.equal(executions(), 1)
})

test('templates without embedded shell do not require a shell runner', async () => {
  const rendered = await interpolateCommandTemplate('No shell here: $ARGUMENTS', ['hello'], os.tmpdir())
  assert.equal(rendered, 'No shell here: hello')
})



test('user arguments cannot introduce new shell interpolation blocks', async () => {
  let calls = 0
  const rendered = await interpolateCommandTemplate(
    'Argument: $ARGUMENTS',
    ['!`touch /tmp/termagent-user-argument-macro`'],
    os.tmpdir(),
    12000,
    undefined,
    async () => { calls++; return 'unexpected' },
  )
  assert.equal(calls, 0)
  assert.match(rendered, /!`touch \/tmp\/termagent-user-argument-macro`/)
})

test('user arguments cannot introduce new @file reads', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d26-argument-file-'))
  try {
    await writeFile(path.join(root, 'private.txt'), 'private-file-content')
    const rendered = await interpolateCommandTemplate('Argument: $ARGUMENTS', ['@private.txt'], root)
    assert.match(rendered, /@private\.txt/)
    assert.doesNotMatch(rendered, /private-file-content/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})


test('custom command argument arrays preserve quoted token boundaries', async () => {
  const rendered = await interpolateCommandTemplate(
    'all=$ARGUMENTS first=$1 second=$2',
    ['hello world', 'second value'],
    os.tmpdir(),
  )
  assert.equal(rendered, 'all=hello world second value first=hello world second=second value')
})

test('template @file references cannot read environment or credential files', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d26-sensitive-file-'))
  try {
    await writeFile(path.join(root, '.env'), 'API_KEY=private-env-content')
    await writeFile(path.join(root, 'credentials.json'), '{"token":"private-credential-content"}')
    const rendered = await interpolateCommandTemplate('Values: @.env @credentials.json', [], root)
    assert.match(rendered, /@\.env/)
    assert.match(rendered, /@credentials\.json/)
    assert.doesNotMatch(rendered, /private-(?:env|credential)-content/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('shell placeholders quote user arguments for the surrounding shell context', async () => {
  let executed = ''
  await interpolateCommandTemplate(
    'Output: !`printf "%s" $ARGUMENTS`',
    ['one; touch /tmp/termagent-shell-argument-injection'],
    os.tmpdir(),
    12000,
    undefined,
    async command => { executed = command; return 'safe' },
  )
  assert.equal(executed, `printf "%s" 'one; touch /tmp/termagent-shell-argument-injection'`)
})


test('template @file references are bounded by the configured UTF-8 byte limit', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d26-bounded-file-'))
  try {
    await writeFile(path.join(root, 'large.txt'), 'abcdefghijk')
    const rendered = await interpolateCommandTemplate('Reference: @large.txt', [], root, 4)
    assert.match(rendered, /abcd\n\[truncated at 4 bytes\]/)
    assert.doesNotMatch(rendered, /efgh|ijk/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('shell output and @file contents are not reinterpreted as additional template macros', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d26-opaque-output-'))
  try {
    await writeFile(path.join(root, 'notes.txt'), 'literal !`must-not-run` @private.txt')
    await writeFile(path.join(root, 'private.txt'), 'private-file-content')
    let shellCalls = 0
    const rendered = await interpolateCommandTemplate(
      'Shell: !`printf ready`\nFile: @notes.txt',
      [],
      root,
      12000,
      undefined,
      async () => { shellCalls++; return 'literal !`must-not-run` @private.txt' },
    )
    assert.equal(shellCalls, 1)
    assert.match(rendered, /literal !`must-not-run` @private\.txt/)
    assert.doesNotMatch(rendered, /private-file-content/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('custom-command @ references cannot follow an in-workspace symlink outside the workspace', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'termagent-d26-workspace-'))
  const outside = await mkdtemp(path.join(os.tmpdir(), 'termagent-d26-outside-'))
  try {
    await writeFile(path.join(outside, 'private.txt'), 'outside-secret-content')
    await symlink(path.join(outside, 'private.txt'), path.join(root, 'linked.txt'))
    const rendered = await interpolateCommandTemplate('Reference: @linked.txt', [], root)
    assert.match(rendered, /@linked\.txt/)
    assert.doesNotMatch(rendered, /outside-secret-content/)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})
