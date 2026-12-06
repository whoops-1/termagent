import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import {
  getProviderDescriptor,
  listProviderDescriptorCatalog,
  registerProviderDescriptor,
} from '../dist/providers/registry.js'
import { createProviderCredentialService } from '../dist/providers/credentials.js'
import { createProviderCommandAuthManager } from '../dist/providers/command-auth.js'
import { saveProviderProfile, setActiveProviderProfile, activateProviderCredentialAccount } from '../dist/providers/manager.js'

const descriptorId = 'phase14jd8-command-auth-fixture'
const commandAuth = {
  command: [process.execPath, '-e', 'process.stdout.write("d8-command-secret-token")'],
  timeoutMs: 5_000,
  label: 'Fixture login command',
}
if (!getProviderDescriptor(descriptorId)) registerProviderDescriptor({
  id: descriptorId,
  label: 'D8 Command Auth Fixture',
  kind: 'custom',
  adapterId: 'openai-compatible',
  protocol: 'openai-chat-completions',
  authMethods: ['command'],
  commandAuth,
})

async function withHome(run) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'termagent-14jd8-'))
  const cwd = path.join(home, 'workspace')
  await mkdir(cwd, { recursive: true })
  const previousHome = process.env.HOME
  process.env.HOME = home
  try {
    const credentials = createProviderCredentialService({ home })
    await run({ home, cwd, credentials })
  } finally {
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    await rm(home, { recursive: true, force: true })
  }
}

async function saveDisconnectedProfile(cwd, name = 'command-fixture') {
  return saveProviderProfile(cwd, {
    name,
    provider: 'openai-compatible',
    descriptorId,
    adapterId: 'openai-compatible',
    providerId: 'd8-fixture-provider',
    model: 'd8-fixture-model',
    baseUrl: 'https://api.example.test/v1',
    authMethod: 'command',
  })
}

async function waitForStatus(manager, id, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    last = await manager.status(id)
    if (['complete', 'failed', 'cancelled', 'expired'].includes(last.status)) return last
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error(`Command auth did not settle; last status was ${last?.status}`)
}

test('14J-D8 registry validates trusted command configuration and hides argv from descriptor catalog', () => {
  const base = {
    label: 'Invalid command descriptor', kind: 'custom', adapterId: 'openai-compatible',
    protocol: 'openai-chat-completions', authMethods: ['command'],
  }
  assert.throws(() => registerProviderDescriptor({ id: 'phase14jd8-missing-command-config', ...base }), /declares command authentication without commandAuth configuration/)
  assert.throws(() => registerProviderDescriptor({
    id: 'phase14jd8-command-without-method', ...base, authMethods: ['api-key'], commandAuth,
  }), /configures commandAuth but does not declare the command auth method/)
  assert.throws(() => registerProviderDescriptor({
    id: 'phase14jd8-invalid-command-timeout', ...base, commandAuth: { ...commandAuth, timeoutMs: 500 },
  }), /timeoutMs must be between/)
  const catalog = listProviderDescriptorCatalog().find(item => item.id === descriptorId)
  assert.equal(catalog.commandAuth.label, 'Fixture login command')
  assert.equal(catalog.commandAuth.timeoutMs, 5_000)
  assert.equal('command' in catalog, false)
  assert.equal(JSON.stringify(catalog).includes('d8-command-secret-token'), false)
})

test('14J-D8 command-auth profile can be saved disconnected but cannot activate before a credential exists', async () => {
  await withHome(async ({ home, cwd }) => {
    const saved = await saveDisconnectedProfile(cwd)
    assert.equal(saved.profile.authMethod, 'command')
    assert.equal(saved.profile.credentialRef, undefined)
    const config = JSON.parse(await readFile(path.join(home, '.termagent', 'config.json'), 'utf8'))
    assert.equal(config.providers['command-fixture'].authMethod, 'command')
    assert.equal(JSON.stringify(config).includes('d8-command-secret-token'), false)
    await assert.rejects(() => setActiveProviderProfile(cwd, 'command-fixture'), /Command-auth provider profile has no connected account/)
  })
})

test('14J-D8 successful command prints a credential into the shared store and attaches it to its original profile', async () => {
  await withHome(async ({ home, cwd, credentials }) => {
    const saved = await saveDisconnectedProfile(cwd)
    const manager = createProviderCommandAuthManager({
      credentials,
      cwd,
      getProfile: name => name === 'command-fixture' ? saved.profile : undefined,
      onComplete: async (profileName, account, actor) => {
        await activateProviderCredentialAccount(cwd, profileName, account.id, { actor, recordAudit: false, authMethod: 'command' })
        await credentials.recordActivation(account.id, actor)
      },
    })
    try {
      const started = await manager.start('command-fixture')
      assert.equal(started.status, 'pending')
      const settled = await waitForStatus(manager, started.id)
      assert.equal(settled.status, 'complete', JSON.stringify(settled))
      assert.ok(settled.credentialId)
      assert.equal(JSON.stringify(settled).includes('d8-command-secret-token'), false)

      const config = JSON.parse(await readFile(path.join(home, '.termagent', 'config.json'), 'utf8'))
      assert.equal(config.providers['command-fixture'].authMethod, 'command')
      assert.equal(config.providers['command-fixture'].credentialRef, settled.credentialId)
      assert.equal(JSON.stringify(config).includes('d8-command-secret-token'), false)
      const credentialStore = await readFile(path.join(home, '.termagent', 'credentials.json'), 'utf8')
      assert.equal(credentialStore.includes('d8-command-secret-token'), true)
      const audit = await credentials.audit()
      assert.equal(audit.some(item => item.credentialId === settled.credentialId && item.action === 'activated'), true)
    } finally {
      await manager.close()
    }
  })
})

test('14J-D8 failed command exposes a generic failure without stderr or partial stdout', async () => {
  await withHome(async ({ cwd, credentials }) => {
    const saved = await saveDisconnectedProfile(cwd)
    const descriptor = getProviderDescriptor(descriptorId)
    const original = descriptor.commandAuth
    // Replace only the test descriptor registration in a separate descriptor/profile pair.
    const failureId = 'phase14jd8-command-failure'
    registerProviderDescriptor({
      id: failureId, label: 'D8 failure command', kind: 'custom', adapterId: 'openai-compatible',
      protocol: 'openai-chat-completions', authMethods: ['command'],
      commandAuth: { command: [process.execPath, '-e', 'process.stdout.write("partial-secret"); console.error("stderr-secret"); process.exit(7)'] },
    })
    const profile = await saveProviderProfile(cwd, {
      name: 'command-failure', provider: 'openai-compatible', descriptorId: failureId,
      adapterId: 'openai-compatible', providerId: 'd8-failure-provider', model: 'failure-model',
      baseUrl: 'https://api.example.test/v1', authMethod: 'command',
    })
    const manager = createProviderCommandAuthManager({
      credentials, cwd,
      getProfile: name => name === 'command-failure' ? profile.profile : name === 'command-fixture' ? saved.profile : undefined,
      onComplete: async () => { throw new Error('should not complete') },
    })
    try {
      const started = await manager.start('command-failure')
      const settled = await waitForStatus(manager, started.id)
      assert.equal(settled.status, 'failed')
      assert.match(settled.error, /exited unsuccessfully/)
      assert.equal(JSON.stringify(settled).includes('stderr-secret'), false)
      assert.equal(JSON.stringify(settled).includes('partial-secret'), false)
      assert.equal((await credentials.list('d8-failure-provider')).length, 0)
    } finally {
      await manager.close()
    }
    assert.equal(original.label, 'Fixture login command')
  })
})

test('14J-D8 cancellation terminates the command and prevents credential persistence', async () => {
  await withHome(async ({ cwd, credentials }) => {
    const slowId = 'phase14jd8-command-slow'
    registerProviderDescriptor({
      id: slowId, label: 'D8 slow command', kind: 'custom', adapterId: 'openai-compatible',
      protocol: 'openai-chat-completions', authMethods: ['command'],
      commandAuth: { command: [process.execPath, '-e', 'setTimeout(() => process.stdout.write("late-secret"), 8000)'], timeoutMs: 10_000 },
    })
    const saved = await saveProviderProfile(cwd, {
      name: 'command-slow', provider: 'openai-compatible', descriptorId: slowId,
      adapterId: 'openai-compatible', providerId: 'd8-slow-provider', model: 'slow-model',
      baseUrl: 'https://api.example.test/v1', authMethod: 'command',
    })
    const manager = createProviderCommandAuthManager({
      credentials, cwd, getProfile: () => saved.profile,
      onComplete: async () => { throw new Error('cancelled attempt must not complete') },
    })
    try {
      const started = await manager.start('command-slow')
      assert.equal((await manager.cancel(started.id)).cancelled, true)
      assert.equal((await manager.status(started.id)).status, 'cancelled')
      await new Promise(resolve => setTimeout(resolve, 120))
      assert.equal((await credentials.list('d8-slow-provider')).length, 0)
    } finally {
      await manager.close()
    }
  })
})

test('14J-D8 profile mutation while the command runs rejects late credential attachment', async () => {
  await withHome(async ({ cwd, credentials }) => {
    const mutationId = 'phase14jd8-command-mutation'
    registerProviderDescriptor({
      id: mutationId, label: 'D8 mutation command', kind: 'custom', adapterId: 'openai-compatible',
      protocol: 'openai-chat-completions', authMethods: ['command'],
      commandAuth: { command: [process.execPath, '-e', 'setTimeout(() => process.stdout.write("stale-secret"), 150)'] },
    })
    const saved = await saveProviderProfile(cwd, {
      name: 'command-mutation', provider: 'openai-compatible', descriptorId: mutationId,
      adapterId: 'openai-compatible', providerId: 'd8-mutation-provider', model: 'mutation-model',
      baseUrl: 'https://api.example.test/v1', authMethod: 'command',
    })
    let currentProfile = saved.profile
    const manager = createProviderCommandAuthManager({
      credentials, cwd, getProfile: () => currentProfile,
      onComplete: async () => { throw new Error('mutated profile must not complete') },
    })
    try {
      const started = await manager.start('command-mutation')
      currentProfile = { ...currentProfile, providerId: 'changed-provider-identity' }
      const settled = await waitForStatus(manager, started.id)
      assert.equal(settled.status, 'failed')
      assert.equal((await credentials.list('d8-mutation-provider')).length, 0)
    } finally {
      await manager.close()
    }
  })
})

test('14J-D8 oversized command output is rejected without retaining the credential bytes', async () => {
  await withHome(async ({ cwd, credentials }) => {
    const largeId = 'phase14jd8-command-large'
    registerProviderDescriptor({
      id: largeId, label: 'D8 large output command', kind: 'custom', adapterId: 'openai-compatible',
      protocol: 'openai-chat-completions', authMethods: ['command'],
      commandAuth: { command: [process.execPath, '-e', 'process.stdout.write("x".repeat(18000))'] },
    })
    const saved = await saveProviderProfile(cwd, {
      name: 'command-large', provider: 'openai-compatible', descriptorId: largeId,
      adapterId: 'openai-compatible', providerId: 'd8-large-provider', model: 'large-model',
      baseUrl: 'https://api.example.test/v1', authMethod: 'command',
    })
    const manager = createProviderCommandAuthManager({
      credentials, cwd, getProfile: () => saved.profile,
      onComplete: async () => { throw new Error('oversized output must not complete') },
    })
    try {
      const started = await manager.start('command-large')
      const settled = await waitForStatus(manager, started.id)
      assert.equal(settled.status, 'failed')
      assert.match(settled.error, /too much output/)
      assert.equal((await credentials.list('d8-large-provider')).length, 0)
    } finally {
      await manager.close()
    }
  })
})


test('14J-D8 invalid UTF-8 command output is rejected and never stored', async () => {
  await withHome(async ({ cwd, credentials }) => {
    const invalidId = 'phase14jd8-command-invalid-utf8'
    registerProviderDescriptor({
      id: invalidId, label: 'D8 invalid UTF-8 command', kind: 'custom', adapterId: 'openai-compatible',
      protocol: 'openai-chat-completions', authMethods: ['command'],
      commandAuth: { command: [process.execPath, '-e', 'process.stdout.write(Buffer.from([0xff, 0xfe, 0xfd]))'] },
    })
    const saved = await saveProviderProfile(cwd, {
      name: 'command-invalid-utf8', provider: 'openai-compatible', descriptorId: invalidId,
      adapterId: 'openai-compatible', providerId: 'd8-invalid-utf8-provider', model: 'invalid-utf8-model',
      baseUrl: 'https://api.example.test/v1', authMethod: 'command',
    })
    const manager = createProviderCommandAuthManager({
      credentials, cwd, getProfile: () => saved.profile,
      onComplete: async () => { throw new Error('invalid UTF-8 must not complete') },
    })
    try {
      const started = await manager.start('command-invalid-utf8')
      const settled = await waitForStatus(manager, started.id)
      assert.equal(settled.status, 'failed')
      assert.match(settled.error, /invalid credential output/)
      assert.equal((await credentials.list('d8-invalid-utf8-provider')).length, 0)
    } finally {
      await manager.close()
    }
  })
})

test('14J-D8 credential attachment rechecks descriptor and auth method after command completion', async () => {
  await withHome(async ({ cwd, credentials }) => {
    const saved = await saveDisconnectedProfile(cwd, 'command-attachment-race')
    const replacementDescriptorId = 'phase14jd8-command-attachment-replacement'
    registerProviderDescriptor({
      id: replacementDescriptorId, label: 'D8 replacement command descriptor', kind: 'custom', adapterId: 'openai-compatible',
      protocol: 'openai-chat-completions', authMethods: ['command'],
      commandAuth: { command: [process.execPath, '-e', 'process.stdout.write("replacement-secret")'] },
    })
    const originalCreate = credentials.create.bind(credentials)
    credentials.create = async input => {
      const account = await originalCreate(input)
      // Simulate an owner editing the profile after command output is returned but
      // before the manager can atomically attach the new credential.
      await saveProviderProfile(cwd, {
        name: 'command-attachment-race', provider: 'openai-compatible', descriptorId: replacementDescriptorId,
        adapterId: 'openai-compatible', providerId: 'd8-fixture-provider', model: 'd8-fixture-model',
        baseUrl: 'https://api.example.test/v1', authMethod: 'command',
      }, 'command-attachment-race')
      return account
    }
    const manager = createProviderCommandAuthManager({
      credentials, cwd, getProfile: () => saved.profile,
      onComplete: async (profileName, account, actor, expectedDescriptorId) => {
        await activateProviderCredentialAccount(cwd, profileName, account.id, {
          actor, recordAudit: false, authMethod: 'command', expectedDescriptorId,
        })
      },
    })
    try {
      const started = await manager.start('command-attachment-race')
      const settled = await waitForStatus(manager, started.id)
      assert.equal(settled.status, 'failed')
      assert.equal(settled.credentialId, undefined)
      assert.equal((await credentials.list('d8-fixture-provider')).length, 0)
      const config = JSON.parse(await readFile(path.join(path.dirname(cwd), '.termagent', 'config.json'), 'utf8'))
      assert.equal(config.providers['command-attachment-race'].descriptorId, replacementDescriptorId)
      assert.equal(config.providers['command-attachment-race'].authMethod, 'command')
      assert.equal(config.providers['command-attachment-race'].credentialRef, undefined)
    } finally {
      await manager.close()
    }
  })
})

test('14J-D8 unavailable executable returns a generic error and stores no credential', async () => {
  await withHome(async ({ cwd, credentials }) => {
    const unavailableId = 'phase14jd8-command-unavailable'
    registerProviderDescriptor({
      id: unavailableId, label: 'D8 unavailable command', kind: 'custom', adapterId: 'openai-compatible',
      protocol: 'openai-chat-completions', authMethods: ['command'],
      commandAuth: { command: ['/termagent-test-missing/provider-login-command'] },
    })
    const saved = await saveProviderProfile(cwd, {
      name: 'command-unavailable', provider: 'openai-compatible', descriptorId: unavailableId,
      adapterId: 'openai-compatible', providerId: 'd8-unavailable-provider', model: 'unavailable-model',
      baseUrl: 'https://api.example.test/v1', authMethod: 'command',
    })
    const manager = createProviderCommandAuthManager({
      credentials, cwd, getProfile: () => saved.profile,
      onComplete: async () => { throw new Error('unavailable command must not complete') },
    })
    try {
      const started = await manager.start('command-unavailable')
      const settled = await waitForStatus(manager, started.id)
      assert.equal(settled.status, 'failed')
      assert.match(settled.error, /unavailable on this device/)
      assert.equal((await credentials.list('d8-unavailable-provider')).length, 0)
    } finally {
      await manager.close()
    }
  })
})

test('14J-D8 daemon shutdown aborts and reaps an in-flight command process', async () => {
  await withHome(async ({ home, cwd, credentials }) => {
    const pidFile = path.join(home, 'command.pid')
    const shutdownId = 'phase14jd8-command-shutdown'
    registerProviderDescriptor({
      id: shutdownId, label: 'D8 shutdown command', kind: 'custom', adapterId: 'openai-compatible',
      protocol: 'openai-chat-completions', authMethods: ['command'],
      commandAuth: {
        command: [process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`],
        timeoutMs: 10_000,
      },
    })
    const saved = await saveProviderProfile(cwd, {
      name: 'command-shutdown', provider: 'openai-compatible', descriptorId: shutdownId,
      adapterId: 'openai-compatible', providerId: 'd8-shutdown-provider', model: 'shutdown-model',
      baseUrl: 'https://api.example.test/v1', authMethod: 'command',
    })
    const manager = createProviderCommandAuthManager({
      credentials, cwd, getProfile: () => saved.profile,
      onComplete: async () => { throw new Error('shutdown command must not complete') },
    })
    let pid
    try {
      const started = await manager.start('command-shutdown')
      const deadline = Date.now() + 2_000
      while (Date.now() < deadline) {
        try { pid = Number((await readFile(pidFile, 'utf8')).trim()); break }
        catch { await new Promise(resolve => setTimeout(resolve, 20)) }
      }
      assert.ok(Number.isSafeInteger(pid) && pid > 0, 'command process should have started')
      await manager.close()
      assert.equal((await manager.status(started.id)).status, 'cancelled')
      assert.throws(() => process.kill(pid, 0), error => error && error.code === 'ESRCH')
      assert.equal((await credentials.list('d8-shutdown-provider')).length, 0)
    } finally {
      await manager.close()
    }
  })
})

test('14J-D8 command execution is terminated at the descriptor deadline', async () => {
  await withHome(async ({ cwd, credentials }) => {
    const timeoutId = 'phase14jd8-command-timeout'
    registerProviderDescriptor({
      id: timeoutId, label: 'D8 timeout command', kind: 'custom', adapterId: 'openai-compatible',
      protocol: 'openai-chat-completions', authMethods: ['command'],
      commandAuth: { command: [process.execPath, '-e', 'setInterval(() => {}, 1000)'], timeoutMs: 1_000 },
    })
    const saved = await saveProviderProfile(cwd, {
      name: 'command-timeout', provider: 'openai-compatible', descriptorId: timeoutId,
      adapterId: 'openai-compatible', providerId: 'd8-timeout-provider', model: 'timeout-model',
      baseUrl: 'https://api.example.test/v1', authMethod: 'command',
    })
    const manager = createProviderCommandAuthManager({
      credentials, cwd, getProfile: () => saved.profile,
      onComplete: async () => { throw new Error('timed out command must not complete') },
    })
    try {
      const started = await manager.start('command-timeout')
      const settled = await waitForStatus(manager, started.id, 4_000)
      assert.equal(settled.status, 'failed')
      assert.match(settled.error, /timed out/)
      assert.equal((await credentials.list('d8-timeout-provider')).length, 0)
    } finally {
      await manager.close()
    }
  })
})
