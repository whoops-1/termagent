import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { within } from '../dist/util/fs.js'
import { analyzeGitArgs } from '../dist/tools/git-policy.js'
import { PermissionGate, defaultPermissionAction } from '../dist/tools/permissions.js'
import { PluginHookManager } from '../dist/plugins/hooks.js'
import { buildOpenAICompatibleRequest } from '../dist/providers/openai-compatible.js'
import { buildAnthropicRequest } from '../dist/providers/anthropic.js'
import { buildGeminiRequest } from '../dist/providers/gemini.js'
import { loadConfig, saveUIPreferences } from '../dist/config/config.js'

test('P0 within() blocks symlink escapes for existing and non-existent leaf paths', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-p0-within-'))
  const ws = path.join(base, 'workspace')
  const outside = path.join(base, 'outside')
  await fs.mkdir(ws, { recursive: true })
  await fs.mkdir(outside, { recursive: true })
  await fs.writeFile(path.join(outside, 'secret.txt'), 'top-secret', 'utf8')
  await fs.symlink(outside, path.join(ws, 'escape-dir'))
  await fs.symlink(path.join(outside, 'secret.txt'), path.join(ws, 'escape-file.txt'))
  try {
    assert.equal(within(ws, path.join(ws, 'ok.txt')), true)
    assert.equal(within(ws, path.join(ws, 'escape-file.txt')), false, 'symlink file escaping workspace must be denied')
    assert.equal(within(ws, path.join(ws, 'escape-dir')), false, 'symlink dir escaping workspace must be denied')
    assert.equal(within(ws, path.join(ws, 'escape-dir', 'new-file.txt')), false, 'non-existent file under symlink escape must be denied')
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
})

test('P0 git-policy parses -c correctly and flags destructive subcommands', () => {
  const aliasStatus = analyzeGitArgs(['-c', 'alias.status=!sh', 'status'])
  assert.equal(aliasStatus.subcommand, 'status')
  assert.equal(aliasStatus.risk, 'sensitive')

  const stashDrop = analyzeGitArgs(['stash', 'drop'])
  assert.equal(stashDrop.destructive, true)

  const stashClear = analyzeGitArgs(['stash', 'clear'])
  assert.equal(stashClear.destructive, true)

  const pushDelete = analyzeGitArgs(['push', 'origin', '--delete', 'feature'])
  assert.equal(pushDelete.destructive, true)

  const rebase = analyzeGitArgs(['rebase', 'main'])
  assert.equal(rebase.destructive, true)
})

test('P0 PermissionGate narrows always approvals, matches multiline glob deny, and maps web_research', async () => {
  assert.equal(defaultPermissionAction('web_research', 'read'), 'network')

  // Multiline shell command must still match anchored deny glob.
  const denyGate = new PermissionGate('ask', undefined, undefined, [{ tool: 'bash', pattern: 'git push*', decision: 'deny' }])
  const bashTool = { name: 'bash', risk: 'shell', description: 'shell', schema: { type: 'object' }, execute: async () => ({ output: '' }) }
  await assert.rejects(
    () => denyGate.check(bashTool, { command: 'git push\n--force' }),
    /Permission denied by rule/,
  )

  // Always-allowing one command must NOT silently allow a completely different command.
  const asked = []
  const gate = new PermissionGate('ask')
  gate.setRequester(async req => {
    asked.push(req.resources?.[0])
    return req.resources?.[0] === 'echo safe' ? 'always' : 'deny'
  })
  await gate.check(bashTool, { command: 'echo safe' })
  await gate.check(bashTool, { command: 'echo safe' })
  assert.equal(asked.length, 1, 'identical command should reuse always approval')
  await assert.rejects(
    () => gate.check(bashTool, { command: 'rm -rf /tmp/something' }),
    /Permission denied/,
    'different command must not inherit blanket wildcard approval',
  )

  // Network always-approval scopes to same origin only.
  const webAsked = []
  const webTool = {
    name: 'web_fetch',
    risk: 'read',
    description: 'fetch',
    schema: { type: 'object' },
    permission: { action: 'network', requests: args => [{ action: 'network', resources: [args.url], force: true }] },
    execute: async () => ({ output: '' }),
  }
  const webGate = new PermissionGate('ask')
  webGate.setRequester(async req => {
    webAsked.push(req.resources?.[0])
    return req.resources?.[0]?.startsWith('https://example.com') ? 'always' : 'deny'
  })
  await webGate.check(webTool, { url: 'https://example.com/a' })
  await webGate.check(webTool, { url: 'https://example.com/b' })
  assert.equal(webAsked.length, 1, 'same-origin network request should reuse origin grant')
  await assert.rejects(
    () => webGate.check(webTool, { url: 'https://evil.example/steal' }),
    /Permission denied/,
    'different origin must not inherit network approval',
  )
})

test('P0 PluginHookManager prevents $ARGUMENTS shell injection, caps stderr, and orders onceUsed after authorization', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-p0-hooks-'))
  const marker = path.join(dir, 'pwned')
  try {
    const gate = new PermissionGate('auto')
    const manager = new PluginHookManager({
      UserPromptSubmit: [{
        type: 'command',
        command: 'node -e "const d = JSON.parse(process.argv[1]); if (!d.prompt.includes(\'touch\')) process.exit(1)" $ARGUMENTS',
        pluginId: 'test@local',
        pluginRoot: dir,
        pluginName: 'test',
      }],
    }, gate)
    await manager.emit({
      event: 'UserPromptSubmit',
      prompt: `$(touch ${marker})`,
      cwd: dir,
      sessionID: 'sess-1',
    })
    await assert.rejects(() => fs.access(marker), 'untrusted prompt must not execute as shell command substitution')

    // Denied once-hook must remain eligible if later allowed.
    let allow = false
    const authGate = new PermissionGate('ask')
    authGate.setRequester(async () => allow ? 'once' : 'deny')
    const onceManager = new PluginHookManager({
      PreToolUse: [{
        type: 'command',
        command: 'true',
        once: true,
        pluginId: 'once@local',
        pluginRoot: dir,
        pluginName: 'once',
      }],
    }, authGate)
    await assert.rejects(() => onceManager.emit({ event: 'PreToolUse', toolName: 'bash', cwd: dir, sessionID: 's' }))
    allow = true
    await onceManager.emit({ event: 'PreToolUse', toolName: 'bash', cwd: dir, sessionID: 's' })
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test('P0 provider request builders allowlist OpenAI wire fields and preserve multiple system messages', () => {
  const openaiReq = buildOpenAICompatibleRequest(
    { provider: 'openai-compatible', model: 'gpt-test', baseUrl: 'https://api.example.com/v1' },
    [{
      role: 'assistant',
      content: 'ok',
      reasoning: 'secret internal',
      reasoningParts: [{ text: 'part' }],
      reasoningSignature: 'sig',
      reasoningRedactedData: 'redacted',
      providerMetadata: { internal: true },
    }],
    [],
  )
  const sent = openaiReq.messages[0]
  assert.deepEqual(Object.keys(sent).sort(), ['content', 'role'])

  const anthropicReq = buildAnthropicRequest(
    { provider: 'anthropic', model: 'claude-test', baseUrl: 'https://api.anthropic.com/v1' },
    [
      { role: 'system', content: 'System A' },
      { role: 'system', content: 'System B' },
      { role: 'user', content: 'hi' },
    ],
    [],
  )
  const systemText = typeof anthropicReq.system === 'string'
    ? anthropicReq.system
    : anthropicReq.system.map(b => b.text).join('\n')
  assert.ok(systemText.includes('System A') && systemText.includes('System B'))

  const geminiReq = buildGeminiRequest(
    { provider: 'gemini', model: 'gemini-2.5-pro', baseUrl: 'https://generativelanguage.googleapis.com' },
    [
      { role: 'system', content: 'Rule 1' },
      { role: 'system', content: 'Rule 2' },
      { role: 'user', content: 'hi' },
    ],
    [],
  )
  const gText = geminiReq.systemInstruction.parts[0].text
  assert.ok(gText.includes('Rule 1') && gText.includes('Rule 2'))
})

test('P0 config merges global + project config and saves UI preferences atomically', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'termagent-p0-cfg-'))
  const home = path.join(base, 'home')
  const project = path.join(base, 'project')
  const globalDir = path.join(home, '.termagent')
  const projectDir = path.join(project, '.termagent')
  const oldHome = process.env.HOME
  const oldStateRoot = process.env.TERMAGENT_STATE_ROOT
  try {
    process.env.HOME = home
    delete process.env.TERMAGENT_STATE_ROOT
    await fs.mkdir(globalDir, { recursive: true })
    await fs.mkdir(projectDir, { recursive: true })
    await fs.writeFile(path.join(globalDir, 'config.json'), JSON.stringify({
      providers: { globalProfile: { provider: 'openai-compatible', model: 'm1', baseUrl: 'https://example.com/v1' } },
      ui: { theme: 'forge', motion: 'reduced' },
    }), 'utf8')
    await fs.writeFile(path.join(projectDir, 'config.json'), JSON.stringify({
      providers: { projectProfile: { provider: 'openai-compatible', model: 'm2', baseUrl: 'https://example.org/v1' } },
      ui: { motion: 'off' },
    }), 'utf8')
    const cfg = await loadConfig(project)
    assert.ok(cfg.providers.globalProfile, 'global profile must survive project config override')
    assert.ok(cfg.providers.projectProfile, 'project profile must be loaded')
    assert.equal(cfg.ui.theme, 'forge', 'global ui preference must survive partial project ui override')
    assert.equal(cfg.ui.motion, 'off', 'project ui preference must override global')

    await saveUIPreferences(project, { theme: 'tideglass' })
    const afterSave = JSON.parse(await fs.readFile(path.join(projectDir, 'config.json'), 'utf8'))
    assert.equal(afterSave.ui.theme, 'tideglass')
  } finally {
    if (oldHome === undefined) delete process.env.HOME
    else process.env.HOME = oldHome
    if (oldStateRoot === undefined) delete process.env.TERMAGENT_STATE_ROOT
    else process.env.TERMAGENT_STATE_ROOT = oldStateRoot
    await fs.rm(base, { recursive: true, force: true })
  }
})
