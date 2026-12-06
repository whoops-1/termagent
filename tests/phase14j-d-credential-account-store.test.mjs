import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, symlink, stat, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

import { loadConfig, resolveProviderConfig } from '../dist/config/config.js'
import {
  activateProviderCredentialAccount,
  createProviderCredentialAccount,
  getProviderCredentialAccount,
  getProviderCredentialStorageInfo,
  listProviderCredentialAccounts,
  listProviderProfiles,
  removeProviderCredentialAccount,
  renameProviderCredentialAccount,
  revokeProviderCredentialAccount,
  saveProviderProfile,
  setProviderCredentialExpiry,
} from '../dist/providers/manager.js'
import { getProviderCredentialSecret, getProviderCredentialStorePath, listProviderCredentialAudit } from '../dist/providers/credentials.js'

async function withHome(run) {
  const home = await mkdtemp(path.join(tmpdir(), 'termagent-14jd-home-'))
  const cwd = await mkdtemp(path.join(tmpdir(), 'termagent-14jd-cwd-'))
  const previous = process.env.HOME
  process.env.HOME = home
  try { await run({ home, cwd }) }
  finally {
    if (previous === undefined) delete process.env.HOME
    else process.env.HOME = previous
    await rm(home, { recursive: true, force: true })
    await rm(cwd, { recursive: true, force: true })
  }
}

test('new provider keys are stored outside project config and hydrated only for runtime config', async () => {
  await withHome(async ({ home, cwd }) => {
    const secret = 'sk-test-credential-vault-secret-123456'
    const saved = await saveProviderProfile(cwd, {
      name: 'main', provider: 'openai-compatible', model: 'gpt-test',
      baseUrl: 'https://api.example.test/v1', apiKey: secret,
    })
    const configPath = path.join(home, '.termagent', 'config.json')
    const configText = await readFile(configPath, 'utf8')
    const config = JSON.parse(configText)
    assert.equal(configText.includes(secret), false)
    assert.equal(config.providers.main.apiKey, undefined)
    assert.match(config.providers.main.credentialRef, /^cred_[a-f0-9]{32}$/)
    assert.equal(saved.profile.apiKey, secret)

    const credentialPath = getProviderCredentialStorePath()
    const directoryStat = await stat(path.dirname(credentialPath))
    const fileStat = await stat(credentialPath)
    assert.equal(directoryStat.mode & 0o777, 0o700)
    assert.equal(fileStat.mode & 0o777, 0o600)
    assert.equal((await readFile(credentialPath, 'utf8')).includes(secret), true)

    const loaded = await loadConfig(cwd)
    assert.equal(loaded.providers.main.apiKey, secret)
    const snapshot = await listProviderProfiles(cwd, loaded)
    assert.equal('apiKey' in snapshot.profiles[0], false)
    assert.equal(snapshot.profiles[0].apiKeyConfigured, true)
    assert.deepEqual(getProviderCredentialStorageInfo(), {
      path: credentialPath, assurance: 'owner-only-plaintext', encryptedAtRest: false,
    })
  })
})

test('legacy raw profile keys migrate write-before-delete and remain usable after reload', async () => {
  await withHome(async ({ home, cwd }) => {
    const secret = 'legacy-provider-key-value'
    const configPath = path.join(home, '.termagent', 'config.json')
    await import('node:fs/promises').then(({ mkdir }) => mkdir(path.dirname(configPath), { recursive: true, mode: 0o700 }))
    await writeFile(configPath, JSON.stringify({
      provider: 'legacy', model: 'old-model', baseUrl: 'https://legacy.example/v1',
      providers: { legacy: { provider: 'openai-compatible', model: 'old-model', baseUrl: 'https://legacy.example/v1', apiKey: secret } },
    }, null, 2))
    const migrated = await saveProviderProfile(cwd, {
      name: 'legacy', provider: 'openai-compatible', model: 'new-model',
      baseUrl: 'https://legacy.example/v1', apiKey: '',
    }, 'legacy')
    const configText = await readFile(configPath, 'utf8')
    const config = JSON.parse(configText)
    assert.equal(configText.includes(secret), false)
    assert.equal(config.providers.legacy.apiKey, undefined)
    assert.ok(config.providers.legacy.credentialRef)
    assert.equal(migrated.profile.apiKey, secret)
    assert.equal((await loadConfig(cwd)).providers.legacy.apiKey, secret)
  })
})

test('provider identity changes clear the previous provider account reference', async () => {
  await withHome(async ({ cwd }) => {
    const first = await saveProviderProfile(cwd, {
      name: 'switchable', provider: 'openai-compatible', model: 'model-a',
      baseUrl: 'https://openai.example/v1', apiKey: 'first-provider-key',
    })
    const changed = await saveProviderProfile(cwd, {
      name: 'switchable', provider: 'anthropic', model: 'claude-test',
      baseUrl: 'https://anthropic.example/v1', apiKeyEnv: 'ANTHROPIC_API_KEY', authMethod: 'environment', apiKey: '',
    }, 'switchable')
    assert.equal(changed.profile.credentialRef, undefined)
    assert.equal(changed.profile.accountId, undefined)
    assert.equal(changed.profile.apiKey, undefined)
    const cfg = await loadConfig(cwd)
    assert.equal(cfg.providers.switchable.credentialRef, undefined)
    assert.notEqual(first.profile.credentialRef, changed.profile.credentialRef)
  })
})

test('environment credentials persist only the variable name and resolve at runtime', async () => {
  await withHome(async ({ home, cwd }) => {
    const envName = 'TERMAGENT_14JD_TEST_KEY'
    const secret = 'environment-only-secret'
    process.env[envName] = secret
    try {
      await saveProviderProfile(cwd, {
        name: 'env-provider', provider: 'openai-compatible', model: 'env-model',
        baseUrl: 'https://env.example/v1', apiKeyEnv: envName,
      })
      const configPath = path.join(home, '.termagent', 'config.json')
      const text = await readFile(configPath, 'utf8')
      assert.equal(text.includes(secret), false)
      const profile = JSON.parse(text).providers['env-provider']
      assert.equal(profile.apiKeyEnv, envName)
      assert.equal(profile.authMethod, 'environment')
      assert.equal(profile.credentialRef, undefined)
      assert.equal(resolveProviderConfig(await loadConfig(cwd), 'env-provider').apiKey, secret)
    } finally { delete process.env[envName] }
  })
})

test('multiple credential accounts can be listed, renamed, activated and removed without exposing values', async () => {
  await withHome(async ({ cwd }) => {
    const first = await saveProviderProfile(cwd, {
      name: 'gateway', provider: 'openai-compatible', model: 'model',
      baseUrl: 'https://gateway.example/v1', apiKey: 'account-one-secret',
    })
    const providerId = first.profile.providerId
    const second = await createProviderCredentialAccount({ providerId, value: 'account-two-secret', label: 'Team account' })
    const accounts = await listProviderCredentialAccounts(providerId)
    assert.equal(accounts.length, 2)
    assert.equal(JSON.stringify(accounts).includes('account-one-secret'), false)
    assert.equal(JSON.stringify(accounts).includes('account-two-secret'), false)
    const renamed = await renameProviderCredentialAccount(second.id, 'Production')
    assert.equal(renamed.label, 'Production')
    const activated = await activateProviderCredentialAccount(cwd, 'gateway', second.id)
    assert.equal(activated.profile.apiKey, 'account-two-secret')
    assert.equal(activated.profile.accountId, second.accountId)
    assert.equal(await getProviderCredentialSecret(first.profile.credentialRef), 'account-one-secret')
    assert.equal(await getProviderCredentialSecret(second.id), 'account-two-secret')
    await activateProviderCredentialAccount(cwd, 'gateway', first.profile.credentialRef)
    assert.equal(await removeProviderCredentialAccount(second.id), true)
    assert.equal(await getProviderCredentialAccount(second.id), undefined)
    const actions = (await listProviderCredentialAudit()).map(event => event.action)
    assert.deepEqual(actions, ['created', 'created', 'updated', 'activated', 'activated', 'removed'])
  })
})

test('credential expiry, revocation and invalid references fail closed', async () => {
  await withHome(async () => {
    const expired = await createProviderCredentialAccount({
      providerId: 'test-provider', value: 'expired-key', label: 'expired', expiresAt: Date.now() - 1,
    })
    assert.equal(expired.status, 'expired')
    assert.equal(await getProviderCredentialSecret(expired.id), undefined)
    await setProviderCredentialExpiry(expired.id, null)
    assert.equal(await getProviderCredentialSecret(expired.id), 'expired-key')
    const revoked = await revokeProviderCredentialAccount(expired.id)
    assert.equal(revoked.status, 'revoked')
    assert.equal(await getProviderCredentialSecret(expired.id), undefined)
  })
})

test('concurrent credential writes preserve every account record', async () => {
  await withHome(async () => {
    const records = await Promise.all(Array.from({ length: 12 }, (_, index) => createProviderCredentialAccount({
      providerId: 'concurrent-provider', label: `account-${index}`, value: `secret-${index}`,
    })))
    const stored = await listProviderCredentialAccounts('concurrent-provider')
    assert.equal(stored.length, 12)
    assert.equal(new Set(stored.map(item => item.id)).size, 12)
    for (let index = 0; index < records.length; index++) assert.equal(await getProviderCredentialSecret(records[index].id), `secret-${index}`)
  })
})

test('credential store refuses symlinks rather than following them', async () => {
  await withHome(async ({ home }) => {
    const store = getProviderCredentialStorePath()
    const target = path.join(home, 'outside.json')
    await mkdir(path.dirname(store), { recursive: true })
    await writeFile(target, JSON.stringify({ version: 1, credentials: [] }))
    await symlink(target, store)
    await assert.rejects(() => listProviderCredentialAccounts(), /regular file, not a symlink/)
  })
})

test('detached child workers can recover a pinned persistent credential after manager restart', async () => {
  await withHome(async ({ home, cwd }) => {
    const { TaskManager } = await import('../dist/tasks/manager.js')
    const { createProvider } = await import('../dist/providers/registry.js')
    const { createProviderRouteSnapshot } = await import('../dist/providers/route.js')
    const crypto = await import('node:crypto')
    const secret = 'persistent-worker-recovery-secret'
    const account = await createProviderCredentialAccount({ providerId: 'worker-provider', value: secret, label: 'worker' })
    const config = {
      provider: 'openai-compatible', providerId: 'worker-provider', adapterId: 'openai-compatible',
      protocol: 'openai-chat-completions', model: 'worker-model', baseUrl: 'https://worker.example/v1',
      accountId: account.accountId, credentialRef: account.id, authMethod: 'api-key',
    }
    const provider = createProvider(config)
    const route = createProviderRouteSnapshot(provider, config)
    const taskRoot = path.join(home, '.termagent', 'tasks')
    const sessionRoot = path.join(home, '.termagent', 'sessions')
    const marker = path.join(home, 'worker-credential.sha256')
    const worker = path.join(home, 'credential-worker.mjs')
    await writeFile(worker, [
      "import { readFileSync, writeFileSync } from 'node:fs'",
      "import crypto from 'node:crypto'",
      "const value = readFileSync(3, 'utf8')",
      `writeFileSync(${JSON.stringify(marker)}, crypto.createHash('sha256').update(value).digest('hex'))`,
    ].join('\n'))

    const firstManager = new TaskManager(taskRoot, false, sessionRoot, worker)
    const task = await firstManager.createAgent('resume after restart', cwd, config, ['.'], 'parent-session', { providerRoute: route })
    assert.equal(task.providerCredentialRef, undefined, 'the durable task references the provider account, not the manager memory map')
    const taskText = await readFile(path.join(taskRoot, `${task.id}.json`), 'utf8')
    assert.equal(taskText.includes(secret), false)

    const restartedManager = new TaskManager(taskRoot, false, sessionRoot, worker)
    await restartedManager.spawnWorker(task.id, false)
    let digest
    for (let attempt = 0; attempt < 100; attempt++) {
      try { digest = (await readFile(marker, 'utf8')).trim(); break }
      catch { await new Promise(resolve => setTimeout(resolve, 20)) }
    }
    assert.equal(digest, crypto.createHash('sha256').update(secret).digest('hex'))
    const events = JSON.stringify(await restartedManager.history(task.id))
    assert.equal(events.includes(secret), false)
  })
})

test('startup migrates legacy raw keys automatically before runtime provider resolution', async () => {
  await withHome(async ({ home, cwd }) => {
    const secret = 'startup-migration-legacy-secret'
    const configPath = path.join(home, '.termagent', 'config.json')
    await mkdir(path.dirname(configPath), { recursive: true, mode: 0o700 })
    await writeFile(configPath, JSON.stringify({
      provider: 'legacy-startup', model: 'legacy-model', baseUrl: 'https://legacy.example/v1',
      providers: { 'legacy-startup': { provider: 'openai-compatible', model: 'legacy-model', baseUrl: 'https://legacy.example/v1', apiKey: secret } },
    }, null, 2))
    const loaded = await loadConfig(cwd)
    assert.equal(resolveProviderConfig(loaded, 'legacy-startup').apiKey, secret)
    const persisted = await readFile(configPath, 'utf8')
    assert.equal(persisted.includes(secret), false)
    const profile = JSON.parse(persisted).providers['legacy-startup']
    assert.equal(profile.apiKey, undefined)
    assert.match(profile.credentialRef, /^cred_[a-f0-9]{32}$/)
  })
})

test('legacy migration failure preserves the original working config and key', async () => {
  await withHome(async ({ home, cwd }) => {
    const secret = 'migration-must-not-destroy-this-key'
    const projectConfigDir = path.join(cwd, '.termagent')
    const projectConfig = path.join(projectConfigDir, 'config.json')
    await mkdir(projectConfigDir, { recursive: true })
    await writeFile(projectConfig, JSON.stringify({
      provider: 'legacy', model: 'model', baseUrl: 'https://legacy.example/v1',
      providers: { legacy: { provider: 'openai-compatible', model: 'model', baseUrl: 'https://legacy.example/v1', apiKey: secret } },
    }, null, 2))
    await writeFile(path.join(home, '.termagent'), 'not-a-directory')
    await assert.rejects(() => loadConfig(cwd), /Provider credential migration failed; the original config was preserved/)
    const unchanged = await readFile(projectConfig, 'utf8')
    assert.equal(unchanged.includes(secret), true)
    assert.equal(JSON.parse(unchanged).providers.legacy.apiKey, secret)
  })
})


test('provider profiles can explicitly switch between API-key, environment and no-auth modes', async () => {
  await withHome(async ({ home, cwd }) => {
    const first = await saveProviderProfile(cwd, {
      name: 'auth-switch', provider: 'openai-compatible', model: 'model',
      baseUrl: 'https://auth.example/v1', apiKey: 'initial-api-key',
    })
    const envName = 'TERMAGENT_14JD_SWITCH_KEY'
    const envSecret = 'switch-to-environment-secret'
    process.env[envName] = envSecret
    try {
      const environment = await saveProviderProfile(cwd, {
        name: 'auth-switch', provider: 'openai-compatible', model: 'model',
        baseUrl: 'https://auth.example/v1', apiKeyEnv: envName, authMethod: 'environment',
      }, 'auth-switch')
      assert.equal(environment.profile.authMethod, 'environment')
      assert.equal(environment.profile.credentialRef, undefined)
      assert.equal(environment.profile.apiKey, envSecret, 'the returned runtime profile may hydrate the environment secret in memory')
      const configText = await readFile(path.join(home, '.termagent', 'config.json'), 'utf8')
      assert.equal(configText.includes(envSecret), false)
      const noAuth = await saveProviderProfile(cwd, {
        name: 'auth-switch', provider: 'openai-compatible', model: 'model',
        baseUrl: 'https://auth.example/v1', authMethod: 'none',
      }, 'auth-switch')
      assert.equal(noAuth.profile.authMethod, 'none')
      assert.equal(noAuth.profile.apiKeyEnv, undefined)
      assert.equal(noAuth.profile.credentialRef, undefined)
      assert.equal(await getProviderCredentialSecret(first.profile.credentialRef), 'initial-api-key')
    } finally { delete process.env[envName] }
  })
})


test('credential store serializes concurrent writes from separate TermAgent processes', async () => {
  await withHome(async ({ home }) => {
    const moduleUrl = new URL('../dist/providers/credentials.js', import.meta.url).href
    const source = `import { createProviderCredential } from ${JSON.stringify(moduleUrl)}; await Promise.all(Array.from({length:4},(_,i)=>createProviderCredential({providerId:'cross-process-provider',label:'worker-'+i,value:'cross-process-secret-'+i})))`
    const launch = () => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
        env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stderr = ''
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', chunk => { stderr += chunk })
      child.once('error', reject)
      child.once('exit', code => code === 0 ? resolve() : reject(new Error(`credential child exited ${code}: ${stderr}`)))
    })
    await Promise.all([launch(), launch(), launch()])
    const records = await listProviderCredentialAccounts('cross-process-provider')
    assert.equal(records.length, 12)
    for (let worker = 0; worker < 3; worker++) {
      for (let index = 0; index < 4; index++) {
        assert.ok(records.some(record => record.label === `worker-${index}` && record.status === 'active'))
      }
    }
  })
})

test('API-key rotation changes credential reference but preserves account identity and prior pinned credentials', async () => {
  await withHome(async ({ cwd }) => {
    const first = await saveProviderProfile(cwd, {
      name: 'rotating', provider: 'openai-compatible', model: 'model',
      baseUrl: 'https://rotate.example/v1', apiKey: 'rotation-key-one',
    })
    const second = await saveProviderProfile(cwd, {
      name: 'rotating', provider: 'openai-compatible', model: 'model',
      baseUrl: 'https://rotate.example/v1', apiKey: 'rotation-key-two',
    }, 'rotating')
    assert.notEqual(second.profile.credentialRef, first.profile.credentialRef)
    assert.equal(second.profile.accountId, first.profile.accountId)
    assert.equal(second.profile.apiKey, 'rotation-key-two')
    assert.equal(await getProviderCredentialSecret(first.profile.credentialRef), 'rotation-key-one')
    assert.equal(await getProviderCredentialSecret(second.profile.credentialRef), 'rotation-key-two')
  })
})


test('project profiles keep API keys in the home credential store, never the workspace config', async () => {
  await withHome(async ({ home, cwd }) => {
    const projectConfigDir = path.join(cwd, '.termagent')
    await mkdir(projectConfigDir, { recursive: true })
    await writeFile(path.join(projectConfigDir, 'config.json'), JSON.stringify({ approvals: 'ask' }))
    const secret = 'project-config-must-not-contain-this-key'
    const saved = await saveProviderProfile(cwd, {
      name: 'project-provider', provider: 'openai-compatible', model: 'project-model',
      baseUrl: 'https://project.example/v1', apiKey: secret,
    })
    assert.equal(saved.path, path.join(projectConfigDir, 'config.json'))
    const projectText = await readFile(saved.path, 'utf8')
    assert.equal(projectText.includes(secret), false)
    assert.equal(JSON.parse(projectText).providers['project-provider'].apiKey, undefined)
    const credentialText = await readFile(getProviderCredentialStorePath(), 'utf8')
    assert.equal(credentialText.includes(secret), true)
    assert.equal(getProviderCredentialStorePath(), path.join(home, '.termagent', 'credentials.json'))
  })
})

test('provider manager projections redact headers, arbitrary extra payloads and endpoint URL credentials', async () => {
  await withHome(async ({ cwd }) => {
    await saveProviderProfile(cwd, {
      name: 'redacted-profile', provider: 'openai-compatible', model: 'model',
      baseUrl: 'https://user:pass@provider.example/v1?api_key=query-secret', apiKey: 'profile-secret',
    })
    const cfg = await loadConfig(cwd)
    cfg.providers['redacted-profile'].headers = { Authorization: 'header-secret', 'x-tenant': 'safe' }
    cfg.providers['redacted-profile'].extra = { apiKey: 'extra-secret', option: true }
    const snapshot = await listProviderProfiles(cwd, cfg)
    const serialized = JSON.stringify(snapshot)
    for (const secret of ['profile-secret', 'query-secret', 'header-secret', 'extra-secret', 'user:pass']) {
      assert.equal(serialized.includes(secret), false)
    }
    assert.equal(snapshot.profiles[0].baseUrl, 'https://provider.example/v1')
    assert.equal('headers' in snapshot.profiles[0], false)
    assert.equal('extra' in snapshot.profiles[0], false)
  })
})
