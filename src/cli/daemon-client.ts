import process from 'node:process'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import readline from 'node:readline/promises'
import { loadConfig } from '../config/config.js'
import { TermAgentClient, TermAgentError } from '../client/client.js'
import type { ChatMessage, QueuedPrompt, ServerInfo, SessionMeta, SessionSnapshot, TaskRecord, TaskEvent, SubagentNode } from '../protocol/api.js'
import type { EventEnvelope, InteractionRequestState, PermissionRequestState, QuestionRequestState } from '../protocol/types.js'
import { loadThemeCatalog } from '../design-system/theme.js'
import { loadTerminalDeviceCredential, removeTerminalDeviceCredential, saveTerminalDeviceCredential } from './daemon-credentials.js'
import { banner } from './renderer.js'
import { PromptEditor, defaultCompletionItems, type CompletionItem } from './input.js'
import { connectProviderProfile, listProviderConnectProfiles, providerConnectMethodLabel, resolveProviderConnectMethod, type ProviderConnectMethod } from './provider-connect.js'
import { parseProviderAddCommand } from './provider-add-parser.js'
import { mergeModelCatalogue, resolveCatalogProviderId } from './provider-model-picker.js'
import { TerminalUI } from './ui.js'
import type { PluginManagerMode } from './tui/plugin-manager.js'
import { createExtensionsHubCallbacks } from './tui/extensions-hub.js'
import { parseSkillArguments } from '../skills/arguments.js'
import type { DiffResult } from '../diff/render.js'
import { readDaemonOwner, type DaemonOwnerPublicInfo } from '../server/daemon-owner.js'
import { describeGoal, parseGoalCommand } from '../agent/goal.js'
import { buildOrchestrationCommand } from '../agent/orchestration.js'
import type { QuestionPrompt } from '../tools/types.js'

function isLoopbackUrl(value: string): boolean {
  let url: URL
  try { url = new URL(value) } catch { return false }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  return host === 'localhost' || host === '::1' || host === '127.0.0.1' || host.startsWith('127.')
}

function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

function durableEnvelope(value: unknown): EventEnvelope | undefined {
  if (!value || typeof value !== 'object') return undefined
  const event = value as Partial<EventEnvelope>
  return typeof event.kind === 'string' && event.payload !== undefined ? event as EventEnvelope : undefined
}

function sessionBasename(cwd: string): string {
  return path.basename(cwd) || cwd
}

function writePairingNotice(): void {
  process.stderr.write('Terminal paired successfully. Its scoped device credential is stored locally with owner-only permissions.\n')
}

export async function startDaemonClient(cwd: string, resume: string | undefined, owner: DaemonOwnerPublicInfo): Promise<void> {
  if (owner.mode !== 'server' || owner.state !== 'ready' || !owner.endpoint) {
    throw new Error('A TermAgent server owns this workspace but is not ready. Wait for its Web View endpoint, then reconnect.')
  }
  if (!isLoopbackUrl(owner.endpoint)) {
    throw new Error('The workspace server is exposed through a non-loopback URL. Terminal auto-attachment is disabled for remote endpoints; connect explicitly with the configured secure device credentials.')
  }

  const staticToken = process.env.TERMAGENT_SERVER_TOKEN
  const savedCredential = staticToken ? undefined : await loadTerminalDeviceCredential(owner.workspaceId)
  let client = new TermAgentClient({
    baseUrl: owner.endpoint,
    token: staticToken || savedCredential?.token,
    clientId: savedCredential?.deviceId,
  })
  let info: ServerInfo
  const verifyDaemon = async (candidate: TermAgentClient) => {
    const serverInfo = await candidate.info()
    const health = await candidate.health()
    const daemon = health && typeof health === 'object' ? (health as Record<string, any>).daemon : undefined
    if (!daemon || daemon.mode !== 'server' || daemon.state !== 'ready' || daemon.id !== owner.id || daemon.pid !== owner.pid) {
      throw new Error('The server endpoint did not confirm the registered daemon identity.')
    }
    return serverInfo
  }
  try {
    info = await verifyDaemon(client)
  } catch (error) {
    if (!(error instanceof TermAgentError && error.status === 401)) {
      throw new Error(`Could not attach to the existing TermAgent daemon at ${owner.endpoint}: ${messageOf(error)}`)
    }
    if (staticToken) throw new Error('The running TermAgent server rejected TERMAGENT_SERVER_TOKEN.')
    if (savedCredential) await removeTerminalDeviceCredential(owner.workspaceId)
    const unauthenticated = new TermAgentClient({ baseUrl: owner.endpoint })
    let paired!: Awaited<ReturnType<TermAgentClient['pair']>>
    const envPairingCode = process.env.TERMAGENT_PAIRING_CODE?.trim()
    if (envPairingCode) {
      if (!/^[A-Fa-f0-9]{10}$/.test(envPairingCode)) {
        process.stderr.write('Pairing failed: TERMAGENT_PAIRING_CODE must contain exactly 10 hexadecimal characters.\n')
        process.exitCode = 1
        return
      }
      paired = await unauthenticated.pair(envPairingCode, `TermAgent Terminal · ${process.platform}`)
    } else {
      if (!process.stdin.isTTY) {
        throw new Error('This daemon requires device pairing. Start an interactive terminal or set TERMAGENT_PAIRING_CODE for a one-time pairing attempt.')
      }
      const maxAttempts = 3
      let succeeded = false
      const prompt = readline.createInterface({ input: process.stdin, output: process.stderr })
      try {
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          const rawCode = (await prompt.question('Enter the one-time pairing code printed by the TermAgent server: ')).trim()
          if (!/^[A-Fa-f0-9]{10}$/.test(rawCode)) {
            process.stderr.write(`Pairing code must contain exactly 10 hexadecimal characters.${attempt < maxAttempts ? ` (${maxAttempts - attempt} attempt${maxAttempts - attempt === 1 ? '' : 's'} remaining)` : ''}\n`)
            continue
          }
          try {
            paired = await unauthenticated.pair(rawCode, `TermAgent Terminal · ${process.platform}`)
            succeeded = true
            break
          } catch (pairAttemptError) {
            process.stderr.write(`Pairing failed: ${messageOf(pairAttemptError)}${attempt < maxAttempts ? ` (${maxAttempts - attempt} attempt${maxAttempts - attempt === 1 ? '' : 's'} remaining)` : ''}\n`)
          }
        }
      } finally {
        prompt.close()
      }
      if (!succeeded) {
        process.exitCode = 1
        return
      }
    }
    const device = paired.device as Record<string, unknown>
    if (typeof device.id !== 'string' || typeof device.expiresAt !== 'number') throw new Error('The pairing server returned an invalid device record.')
    await saveTerminalDeviceCredential({
      version: 1,
      workspaceId: owner.workspaceId,
      deviceId: device.id,
      token: paired.token,
      expiresAt: device.expiresAt,
    })
    client = new TermAgentClient({ baseUrl: owner.endpoint, token: paired.token, clientId: device.id })
    try { info = await verifyDaemon(client) }
    catch (pairError) {
      await removeTerminalDeviceCredential(owner.workspaceId).catch(() => undefined)
      throw pairError
    }
    writePairingNotice()
  }

  const expectedCwd = await canonicalPath(cwd)
  const actualCwd = await canonicalPath(info.cwd)
  if (expectedCwd !== actualCwd) {
    throw new Error(`The registered daemon workspace does not match this terminal directory. Expected ${expectedCwd}; server reports ${info.cwd}.`)
  }

  const cfg = await loadConfig(cwd)
  const themes = await loadThemeCatalog(cwd)
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY)
  const [{ skills: availableSkills }, initialMcpPrompts] = await Promise.all([
    client.listSkills(),
    client.listMCPPromptCommands().catch(() => ({ commands: [] as import('../protocol/api.js').MCPPromptCommandSummary[] })),
  ])
  const userSkillCommands = availableSkills.filter(skill => skill.userInvocable && skill.commandName)
  const skillCommandByName = new Map(userSkillCommands.map(skill => [skill.commandName!, skill]))
  const mcpPromptByName = new Map(initialMcpPrompts.commands.map(command => [command.name.toLowerCase(), command]))
  const baseCommands = ['help', 'status', 'models', 'sessions', 'resume', 'new', 'plan', 'build', 'explore', 'auto', 'goal', 'swarm', 'teamwork', 'review', 'init', 'worktree', 'home-memory', 'btw', 'mode', 'agent', 'queue', 'interrupt', 'cancel', 'abort', 'compact', 'undo', 'redo', 'fork', 'diff', 'tasks', 'subagents', 'subagent-send', 'subagent-resume', 'task-log', 'task-output', 'checkpoint', 'checkpoints', 'restore', 'branch', 'permissions', 'questions', 'device', 'provider', 'connect', 'plugins', 'marketplace', 'skills', 'mcp', 'skill', 'memory', 'health', 'notify', 'telegram', 'schedule', 'quit', 'exit', ...userSkillCommands.map(skill => skill.commandName!)]
  const commands = [...baseCommands, ...initialMcpPrompts.commands.map(command => command.name)]
  let commandCompletionProvider = defaultCompletionItems([
    ...baseCommands.filter(name => !userSkillCommands.some(skill => skill.commandName === name)),
    ...userSkillCommands.map(skill => ({ name: skill.commandName!, description: skill.description, argumentHint: skill.argumentHint })),
    ...initialMcpPrompts.commands.map(command => ({ name: command.name, description: command.description, argumentHint: command.argumentHint })),
  ], [], cwd)
  const refreshMcpPromptCommands = async () => {
    const result = await client.listMCPPromptCommands()
    mcpPromptByName.clear()
    for (const command of result.commands) mcpPromptByName.set(command.name.toLowerCase(), command)
    commands.splice(0, commands.length, ...baseCommands, ...result.commands.map(command => command.name))
    commandCompletionProvider = defaultCompletionItems([
      ...baseCommands.filter(name => !userSkillCommands.some(skill => skill.commandName === name)),
      ...userSkillCommands.map(skill => ({ name: skill.commandName!, description: skill.description, argumentHint: skill.argumentHint })),
      ...result.commands.map(command => ({ name: command.name, description: command.description, argumentHint: command.argumentHint })),
    ], [], cwd)
  }
  let editor!: PromptEditor
  let ui: TerminalUI | null = null
  const extensionsHubCallbacks = createExtensionsHubCallbacks({
    cwd,
    setStatus: message => ui?.setStatus(message),
    mcp: {
      list: async () => (await client.listMCPServers()).servers,
      connect: async name => {
        const res = await client.connectMCPServer(name)
        await refreshMcpPromptCommands().catch(() => undefined)
        return `${res.server.name}: ${res.server.state} · ${res.server.toolCount} tool(s)`
      },
      disconnect: async name => {
        const res = await client.disconnectMCPServer(name)
        await refreshMcpPromptCommands().catch(() => undefined)
        return `${res.server.name}: ${res.server.state}`
      },
      reconnect: async name => {
        const res = await client.reconnectMCPServer(name)
        await refreshMcpPromptCommands().catch(() => undefined)
        return `${res.server.name}: ${res.server.state} · ${res.server.toolCount} tool(s)`
      },
      remove: async name => {
        await client.removeMCPServer(name)
        await refreshMcpPromptCommands().catch(() => undefined)
        return `Removed MCP server ${name}.`
      },
    },
  })
  let session: SessionMeta
  let snapshot: SessionSnapshot
  let mode = 'build'
  let selectedAgent: string | undefined
  let editingQueuedId: string | undefined
  let streamAbort: AbortController | undefined
  let turnController: AbortController | undefined
  let turnId: string | undefined
  let streamedAssistant = ''
  let streamedReasoning = ''
  let closed = false
  let interactionTail: Promise<void> = Promise.resolve()
  const interactionControllers = new Map<string, AbortController>()
  const interactionQueued = new Set<string>()
  const interactionFinished = new Set<string>()
  const write = (text: string) => {
    if (ui) ui.system(text)
    else console.log(text)
  }
  const warn = (text: string) => {
    if (ui) ui.system(text, 'warn')
    else console.warn(text)
  }
  const showError = (error: unknown) => {
    if (ui) ui.system(messageOf(error), 'error')
    else console.error(messageOf(error))
  }

  const sessions = await client.listSessions()
  const available = sessions.sessions.filter(item => path.resolve(item.cwd) === expectedCwd)
  if (resume) {
    const found = available.find(item => item.id === resume)
    if (!found) throw new Error(`Session ${resume} was not found in the attached workspace.`)
    session = found
  } else {
    const latest = [...available].sort((a, b) => b.updated - a.updated)[0]
    session = latest || await client.createSession(cwd, info.model)
  }
  snapshot = await client.getSnapshot(session.id)

  if (interactive) {
    ui = new TerminalUI({
      title: sessionBasename(cwd),
      model: session.model || info.model,
      provider: info.provider,
      mode,
      cwd,
      theme: cfg.ui?.theme,
      themes,
      bannerStyle: cfg.ui?.bannerStyle,
      effect: cfg.ui?.effect,
      animations: cfg.ui?.animations !== false,
      motion: cfg.ui?.motion ?? (cfg.ui?.animations === false ? 'off' : 'full'),
      onMouseTarget: async target => {
        if (!target.startsWith('picker:')) return
        const index = Number(target.slice('picker:'.length))
        if (!Number.isInteger(index) || index < 0) return
        const result = await editor.clickCompletion(index)
        if (result?.type === 'submit') await dispatchInput(result.value)
      },
      onQueueAction: async (action, id) => {
        try {
          if (action === 'edit') {
            const item = (await client.getQueue(session.id, false)).find(value => value.id === id)
            if (!item) return warn(`Queue item ${id} is no longer available.`)
            editingQueuedId = id
            editor.setValue(item.content)
            write(`Editing queued prompt ${id}. Submit the edited text to save it.`)
            return
          }
          if (action === 'cancel') await client.cancelQueue(session.id, id)
          else if (action === 'up') await client.moveQueue(session.id, id, -1)
          else if (action === 'down') await client.moveQueue(session.id, id, 1)
          await syncQueue()
        } catch (error) { showError(error) }
      },
    })
    ui.hydrate(snapshot.state.messages)
    ui.enter()
  } else {
    banner(`${info.provider}:${info.model}`, cwd)
    write(`Attached to the existing TermAgent daemon · ${owner.endpoint}`)
  }

  const syncSnapshot = async (rehydrate = false) => {
    snapshot = await client.getSnapshot(session.id)
    if (rehydrate) ui?.hydrate(snapshot.state.messages)
    const context = snapshot.state.context && typeof snapshot.state.context === 'object'
      ? snapshot.state.context as Record<string, unknown>
      : {}
    ui?.setContextUsage(Number(context.tokens || 0), Number(context.limit || cfg.maxContextTokens || 128000))
    const todo = await client.getTodo(session.id).catch(() => [])
    ui?.setTodos(todo as any[])
    await syncQueue()
    return snapshot
  }

  const syncQueue = async () => {
    const items = await client.getQueue(session.id, true)
    ui?.setQueue(items)
    return items
  }

  const endTurn = () => {
    turnController = undefined
    turnId = undefined
    ui?.endAgentTurn()
  }

  const startTurn = (id?: string) => {
    if (turnController) {
      if (!turnId && id) turnId = id
      return
    }
    turnId = id
    streamedAssistant = ''
    streamedReasoning = ''
    turnController = new AbortController()
    const controller = turnController
    controller.signal.addEventListener('abort', () => {
      void client.interrupt(session.id).catch(error => showError(error))
    }, { once: true })
    ui?.startAssistant()
    ui?.beginAgentTurn(controller)
  }

  const pendingInteraction = async (requestId: string): Promise<InteractionRequestState | undefined> => {
    const [permissions, questions] = await Promise.all([
      client.listPermissions(session.id),
      client.listQuestions(session.id),
    ])
    return [...permissions, ...questions].find(item => item.requestId === requestId && item.status === 'pending')
  }

  const finishInteraction = (requestId: string) => {
    interactionFinished.add(requestId)
    interactionControllers.get(requestId)?.abort(new Error('Interaction resolved by another client'))
    interactionControllers.delete(requestId)
  }

  const handleInteraction = async (state: InteractionRequestState) => {
    // A non-TTY terminal is a passive event client. It must never deny or cancel
    // a browser-owned interaction merely because it cannot render the modal.
    if (!ui || closed || state.sessionId !== session.id || state.status !== 'pending' || interactionFinished.has(state.requestId)) return
    const current = await pendingInteraction(state.requestId)
    if (!current) { finishInteraction(state.requestId); return }
    if (interactionControllers.has(state.requestId)) return
    const controller = new AbortController()
    interactionControllers.set(state.requestId, controller)
    let settled = false
    try {
      if (current.kind === 'permission') {
        const permission = current as PermissionRequestState
        const choice = await ui.requestRemotePermission({
          requestId: permission.requestId,
          sessionId: permission.sessionId,
          tool: permission.tool,
          action: permission.action,
          resources: permission.resources,
          signal: controller.signal,
        })
        if (controller.signal.aborted || closed) return
        const stillPending = await pendingInteraction(permission.requestId)
        if (!stillPending) { settled = true; finishInteraction(permission.requestId); return }
        const result = await client.resolvePermission(session.id, permission.requestId, choice)
        settled = result.receipt.status === 'accepted' || result.receipt.status === 'duplicate'
      } else {
        const question = current as QuestionRequestState
        const response = await ui.requestQuestion(question.questions as QuestionPrompt[], controller.signal)
        if (controller.signal.aborted || closed) return
        const stillPending = await pendingInteraction(question.requestId)
        if (!stillPending) { settled = true; finishInteraction(question.requestId); return }
        const result = response.status === 'replied'
          ? await client.answerQuestion(session.id, question.requestId, response.answers)
          : response.status === 'rejected'
            ? await client.rejectQuestion(session.id, question.requestId)
            : await client.cancelQuestion(session.id, question.requestId)
        settled = result.receipt.status === 'accepted' || result.receipt.status === 'duplicate'
      }
    } catch (error) {
      if (!controller.signal.aborted && !closed) {
        showError(error)
        // A request may have reached the daemon even when its response was lost.
        // Only retire it after checking the durable pending-interaction state.
        try { settled = !(await pendingInteraction(state.requestId)) }
        catch { settled = false }
      }
    } finally {
      if (interactionControllers.get(state.requestId) === controller) interactionControllers.delete(state.requestId)
      if (settled || controller.signal.aborted || closed) interactionFinished.add(state.requestId)
      else {
        interactionFinished.delete(state.requestId)
        if (ui && !closed) setTimeout(() => { void syncInteractions().catch(showError) }, 900)
      }
    }
  }

  const enqueueInteraction = (state: InteractionRequestState) => {
    if (!ui || interactionQueued.has(state.requestId) || interactionFinished.has(state.requestId)) return
    interactionQueued.add(state.requestId)
    interactionTail = interactionTail.then(() => handleInteraction(state)).catch(showError).finally(() => interactionQueued.delete(state.requestId))
  }

  const syncInteractions = async () => {
    const [permissions, questions] = await Promise.all([
      client.listPermissions(session.id),
      client.listQuestions(session.id),
    ])
    for (const item of [...permissions, ...questions]) {
      if (item.status === 'pending') enqueueInteraction(item)
      else finishInteraction(item.requestId)
    }
  }

  const syncFromSnapshot = async () => {
    const next = await syncSnapshot(true)
    write('Event stream gap detected. The durable session snapshot has been reconciled.')
    await syncInteractions()
    return next
  }

  const handleEnvelope = async (event: EventEnvelope) => {
    const payload = event.payload && typeof event.payload === 'object' ? event.payload as Record<string, any> : {}
    switch (event.kind) {
      case 'session.message.user': {
        const message = payload.message && typeof payload.message === 'object' ? payload.message as ChatMessage : payload as unknown as ChatMessage
        if (typeof message.content === 'string') {
          ui?.addUser(message.content)
          if (!ui) process.stdout.write(`\nYou: ${message.content}\n`)
        }
        break
      }
      case 'session.message.assistant': {
        const message = payload.message && typeof payload.message === 'object' ? payload.message as ChatMessage : payload as unknown as ChatMessage
        if (typeof message.content === 'string' && (message.content !== streamedAssistant || (typeof message.reasoning === 'string' && message.reasoning !== streamedReasoning))) {
          // Live deltas are intentionally transient. The durable assistant
          // message repairs any text lost during a terminal disconnect.
          ui?.reconcileAssistantMessage(message.content, typeof message.reasoning === 'string' ? message.reasoning : undefined)
          if (!ui) {
            if (message.content.startsWith(streamedAssistant)) process.stdout.write(`${message.content.slice(streamedAssistant.length)}\n`)
            else process.stdout.write(`\n[Recovered final response from durable session history]\n${message.content}\n`)
          }
        }
        break
      }
      case 'session.message.tool': {
        const message = payload.message && typeof payload.message === 'object' ? payload.message as ChatMessage : payload as unknown as ChatMessage
        if (message.role === 'tool') {
          const name = typeof message.name === 'string' ? message.name : 'tool'
          const output = typeof message.content === 'string' ? message.content : ''
          ui?.endTool(name, output, undefined, message.tool_call_id)
        }
        break
      }
      case 'session.tool.called':
      case 'session.tool.started':
      case 'session.tool.progress':
      case 'session.tool.completed':
      case 'session.tool.failed':
        ui?.updateToolLifecycle(payload)
        break
      case 'session.turn.started':
        startTurn(typeof payload.id === 'string' ? payload.id : undefined)
        break
      case 'session.turn.completed':
      case 'session.turn.failed':
      case 'session.turn.interrupted':
        endTurn()
        void syncSnapshot(false).catch(() => undefined)
        void refreshMcpPromptCommands().catch(() => undefined)
        break
      case 'session.permission.asked':
      case 'session.question.asked':
        await syncInteractions()
        break
      case 'session.permission.resolved':
      case 'session.question.resolved':
        if (typeof payload.requestId === 'string') finishInteraction(payload.requestId)
        break
      case 'session.todo.updated':
        if (Array.isArray(payload.items)) ui?.setTodos(payload.items)
        else void client.getTodo(session.id).then(items => ui?.setTodos(items as any[])).catch(() => undefined)
        break
      case 'session.task.created':
      case 'session.task.updated':
        if (typeof payload.taskId === 'string' || typeof payload.id === 'string') {
          const id = String(payload.taskId || payload.id)
          void client.getTask(id).then(task => ui?.system(`Task ${task.id.slice(0, 10)} · ${task.status} · ${task.command || task.prompt || task.kind}`)).catch(() => undefined)
        }
        break
      case 'session.task.notification':
        if (typeof payload.summary === 'string' || typeof payload.status === 'string') {
          const state = String(payload.status || 'updated')
          write(`Task ${String(payload.taskId || '').slice(0, 10)} ${state}: ${String(payload.summary || payload.error || '').slice(0, 220)}`)
        }
        break
      case 'session.workflow.updated': {
        const summary = typeof payload.summary === 'string' ? payload.summary : typeof payload.phase === 'string' ? payload.phase : typeof payload.status === 'string' ? payload.status : 'Workflow updated'
        ui?.setStatus(`workflow · ${summary}`)
        break
      }
      case 'session.goal.updated': {
        const goal = payload.goal && typeof payload.goal === 'object' ? payload.goal as Record<string, unknown> : null
        if (!goal) ui?.setStatus('goal · cleared')
        else ui?.setStatus(`goal · ${String(goal.status || 'updated')} (${String(goal.rounds ?? 0)}/${String(goal.maxRounds ?? 50)})`)
        break
      }
      case 'session.verification.completed':
        write(`Verification ${payload.ok === false || payload.status === 'failed' ? 'failed' : 'completed'}${typeof payload.exitCode === 'number' ? ` · exit ${payload.exitCode}` : ''}${typeof payload.error === 'string' ? ` · ${payload.error}` : ''}`)
        break
      case 'session.mutation.applied': {
        const files = Array.isArray(payload.files) ? payload.files.filter((value: unknown) => typeof value === 'string') : typeof payload.path === 'string' ? [payload.path] : []
        if (files.length) write(`Workspace changes applied · ${files.slice(0, 5).join(', ')}${files.length > 5 ? ` +${files.length - 5} more` : ''}`)
        break
      }
      case 'session.diff.updated':
        ui?.setStatus('working tree diff updated')
        break
      case 'session.provider.updated':
        if (typeof payload.state === 'string') ui?.setStatus(`provider · ${payload.state}${typeof payload.round === 'number' ? ` · round ${payload.round}` : ''}`)
        break
      case 'session.context.checkpoint':
        void syncSnapshot(false).catch(() => undefined)
        break
      case 'session.checkpoint.created':
        write(`Checkpoint created · ${String(payload.id || '').slice(0, 10)}${payload.label ? ` · ${String(payload.label)}` : ''}`)
        break
      case 'session.checkpoint.restored':
        write(`Checkpoint restored · ${String(payload.checkpointId || '').slice(0, 10)}`)
        void syncSnapshot(true).catch(() => undefined)
        break
      case 'session.compaction.started':
        ui?.setStatus('compacting context…')
        break
      case 'session.compaction.completed':
        write('Context compaction completed.')
        void syncSnapshot(true).catch(() => undefined)
        break
      case 'session.queue.updated':
        void syncQueue().catch(() => undefined)
        break
      case 'session.history.undo':
      case 'session.history.redo':
        void syncSnapshot(true).catch(() => undefined)
        break
    }
  }

  const handleLive = (event: EventEnvelope) => {
    const payload = event.payload && typeof event.payload === 'object' ? event.payload as Record<string, any> : {}
    switch (event.kind) {
      case 'session.text.delta':
        if (typeof payload.delta === 'string') {
          streamedAssistant += payload.delta
          ui?.appendAssistant(payload.delta)
          if (!ui) process.stdout.write(payload.delta)
        }
        break
      case 'session.reasoning.delta':
        if (typeof payload.delta === 'string') { streamedReasoning += payload.delta; ui?.appendReasoning(payload.delta) }
        break
      case 'runtime.activity.changed':
        if (payload.state === 'tool' && payload.phase === 'started' && typeof payload.name === 'string') ui?.startTool(payload.name, payload.args, typeof payload.callId === 'string' ? payload.callId : undefined)
        else if (payload.state === 'working') ui?.setStatus(String(payload.message || 'working'))
        break
      case 'session.tool.output.delta':
        if (typeof payload.name === 'string') ui?.endTool(payload.name, String(payload.output || ''), payload.metadata, typeof payload.callId === 'string' ? payload.callId : undefined)
        break
      case 'runtime.status.changed':
        if (payload.state === 'working' && payload.phase === 'started') startTurn()
        else if (payload.state === 'idle' && payload.phase && payload.phase !== 'completed') {
          // The durable turn event below remains authoritative for lifecycle closure.
          ui?.setStatus(String(payload.phase))
        }
        break
    }
  }

  const startEventPump = (sessionId: string, initialCursor: number) => {
    streamAbort?.abort()
    const controller = new AbortController()
    streamAbort = controller
    void (async () => {
      let cursor = initialCursor
      while (!closed && !controller.signal.aborted && session.id === sessionId) {
        let resnapshot = false
        try {
          for await (const frame of client.streamEvents(sessionId, cursor, { signal: controller.signal, reconnect: true })) {
            if (controller.signal.aborted || closed || session.id !== sessionId) break
            if (frame.event === 'event') {
              const event = durableEnvelope(frame.data)
              if (!event) continue
              if (event.durable && typeof event.sequence === 'number') cursor = event.sequence
              await handleEnvelope(event)
            } else if (frame.event === 'live') {
              const event = durableEnvelope(frame.data)
              if (event) handleLive(event)
            } else if (frame.event === 'gap') {
              const data = frame.data && typeof frame.data === 'object' ? frame.data as Record<string, unknown> : {}
              if (data.snapshotRequired === true) {
                const next = await syncFromSnapshot()
                cursor = next.sequence
                resnapshot = true
                break
              }
            } else if (frame.event === 'error') {
              const data = frame.data && typeof frame.data === 'object' ? frame.data as Record<string, unknown> : {}
              throw new Error(String(data.message || data.code || 'Event stream failed'))
            }
          }
        } catch (error) {
          if (controller.signal.aborted || closed) break
          if (error instanceof TermAgentError && error.status < 500) {
            showError(error)
            break
          }
          warn(`Event stream reconnecting: ${messageOf(error)}`)
          await new Promise(resolve => setTimeout(resolve, 750))
        }
        if (resnapshot) continue
        if (!controller.signal.aborted && !closed && session.id === sessionId) await new Promise(resolve => setTimeout(resolve, 250))
      }
    })().catch(showError)
  }

  const activateSession = async (nextSession: SessionMeta) => {
    streamAbort?.abort()
    endTurn()
    session = nextSession
    interactionControllers.forEach(controller => controller.abort(new Error('Session changed')))
    interactionControllers.clear()
    interactionQueued.clear()
    interactionFinished.clear()
    snapshot = await client.getSnapshot(session.id)
    ui?.clearConversation()
    ui?.hydrate(snapshot.state.messages)
    ui?.setTitle(sessionBasename(cwd))
    await syncSnapshot(false)
    const status = await client.getSessionStatus(session.id)
    if (status.running) startTurn()
    await syncInteractions()
    startEventPump(session.id, snapshot.sequence)
    write(`Switched to session ${session.id}`)
  }

  const setMode = (next: string) => {
    if (!['build', 'plan', 'explore'].includes(next)) throw new Error(`Unknown mode: ${next}`)
    mode = next
    ui?.setMode(mode)
    write(`Agent mode: ${mode}`)
  }

  const queueList = async () => {
    const items = await client.getQueue(session.id, false)
    if (!items.length) { write('Queue is empty.'); return }
    for (const item of items) write(`${item.position}. ${item.status} · ${item.id.slice(0, 10)} · ${item.content.replace(/\s+/g, ' ').slice(0, 140)}`)
  }

  const resolveTask = async (reference: string): Promise<TaskRecord> => {
    const { tasks } = await client.listTasks()
    const exact = tasks.find(task => task.id === reference)
    if (exact) return exact
    const matches = tasks.filter(task => task.id.startsWith(reference))
    if (matches.length === 1) return matches[0]!
    if (matches.length > 1) throw new Error(`Task reference ${reference} is ambiguous (${matches.length} matches).`)
    throw new Error(`Task ${reference} was not found in this workspace.`)
  }

  const taskList = async () => {
    const { tasks } = await client.listTasks()
    if (!tasks.length) { write('No workspace tasks.'); return }
    for (const task of tasks.sort((a, b) => b.updated - a.updated)) {
      const description = (task.command || task.prompt || task.result || task.error || task.kind || '').replace(/\s+/g, ' ').slice(0, 110)
      write(`${task.status.padEnd(9)} · ${task.id.slice(0, 12)} · ${task.kind} · ${description}`)
    }
  }

  const resolveSubagent = async (reference: string): Promise<TaskRecord> => {
    const workspace = await client.listSubagents(session.id)
    const rows: TaskRecord[] = []
    const visit = (node: SubagentNode) => { rows.push(node.task); node.children.forEach(visit) }
    workspace.agents.forEach(visit)
    const exact = rows.find(task => task.id === reference)
    if (exact) return exact
    const matches = rows.filter(task => task.id.startsWith(reference))
    if (matches.length === 1) return matches[0]!
    if (matches.length > 1) throw new Error(`Subagent reference ${reference} is ambiguous (${matches.length} matches).`)
    throw new Error(`Subagent ${reference} is not attached to the active session.`)
  }

  const subagentList = async () => {
    const workspace = await client.listSubagents(session.id)
    const { counts } = workspace
    write(`Subagents · ${counts.total} total · ${counts.running} running · ${counts.queued} queued · ${counts.completed} completed · ${counts.failed + counts.cancelled} stopped`)
    if (!workspace.agents.length) { write('No subagents are attached to this session.'); return }
    const render = (node: SubagentNode) => {
      const task = node.task
      const role = task.specialistRole || 'general'
      const elapsed = Math.max(0, Math.floor(((task.ended || Date.now()) - task.started) / 1000))
      const scope = task.scopePaths.length ? task.scopePaths.join(', ') : '(workspace)'
      const activity = task.activity?.label ? ` · ${task.activity.label}` : ''
      write(`${'  '.repeat(node.depth)}${task.status.padEnd(9)} · ${role} · ${task.id.slice(0, 12)} · ${elapsed}s${activity}`)
      write(`${'  '.repeat(node.depth + 1)}${(task.prompt || '').replace(/\s+/g, ' ').slice(0, 150)}`)
      write(`${'  '.repeat(node.depth + 1)}scope: ${scope}`)
      if (task.usage) write(`${'  '.repeat(node.depth + 1)}usage: ${task.usage.totalTokens} tokens${task.usage.estimated ? ' (estimated)' : ''} · ${task.runCount} run(s)`)
      for (const child of node.children) render(child)
    }
    for (const node of workspace.agents) render(node)
  }

  const subagentDetail = async (reference: string) => {
    const task = await resolveSubagent(reference)
    if (task.kind !== 'agent') throw new Error(`Task ${task.id} is not a subagent`)
    const childSessionId = task.childSessionId || (task.sessionId && task.sessionId !== task.parentSessionId ? task.sessionId : undefined)
    const [events, output, childPage] = await Promise.all([
      client.getTaskEvents(task.id, 120),
      client.getTaskOutput(task.id, 12_000, true),
      childSessionId ? client.getMessages(childSessionId, 0, 12, true) : Promise.resolve(undefined),
    ])
    write(`Subagent ${task.id} · ${task.specialistRole || 'general'} · ${task.status}`)
    write(`Parent: ${task.parentTaskId || task.parentSessionId || 'unknown'} · Child session: ${childSessionId || 'not created'}`)
    write(`Scope: ${task.scopePaths.join(', ') || '(workspace)'} · Depth: ${task.delegationDepth ?? 0} · Runs: ${task.runCount}`)
    if (task.usage) write(`Usage: ${task.usage.totalTokens} tokens (${task.usage.inputTokens} in / ${task.usage.outputTokens} out${task.usage.estimated ? ', estimated' : ''})`)
    if (task.activity?.label) write(`Current activity: ${task.activity.label}`)
    const messages = childPage?.messages || []
    if (messages.length) {
      write('Recent child conversation:')
      for (const message of messages.slice(-8)) {
        const content = String(message.content || '').replace(/\s+/g, ' ').trim()
        const tools = message.tool_calls?.map(call => call.function.name).join(', ')
        if (content) write(`  ${message.role}: ${content.slice(0, 220)}`)
        if (tools) write(`  tools: ${tools}`)
      }
    }
    if (events.length) {
      write('Recent lifecycle:')
      for (const item of events.slice(-16)) {
        const data = item.data && typeof item.data === 'object' ? item.data as Record<string, unknown> : {}
        const name = typeof data.name === 'string' ? ` · ${data.name}` : ''
        const message = typeof data.message === 'string' ? ` · ${data.message.slice(0, 100)}` : ''
        write(`  ${new Date(item.ts).toLocaleTimeString()} · ${item.type}${name}${message}`)
      }
    }
    if (output) write(`Latest output:\n${output.slice(-4000)}`)
  }

  const checkpointList = async () => {
    const { checkpoints } = await client.listCheckpoints(session.id)
    const rows = checkpoints as Array<{ id?: string; label?: string; ts?: number; messageCount?: number }>
    if (!rows.length) { write('No checkpoints for this session.'); return }
    rows.forEach((item, index) => write(`${index + 1}. ${String(item.id || '').slice(0, 10)} · ${item.label || 'checkpoint'} · ${item.messageCount ?? 0} messages · ${item.ts ? new Date(item.ts).toLocaleString() : 'unknown time'}`))
  }

  const submitPrompt = async (text: string, autonomous = false, skill?: string, orchestration?: 'swarm' | 'teamwork' | 'review' | 'init', modeOverride?: string) => {
    const prompt = text.trim()
    if (!prompt) return
    if (editingQueuedId) {
      const id = editingQueuedId
      editingQueuedId = undefined
      await client.editQueue(session.id, id, prompt)
      editor.setValue('')
      await syncQueue()
      write(`Updated queued prompt ${id}.`)
      return
    }
    const effectiveMode = modeOverride || (autonomous ? 'build' : mode)
    const result = await client.enqueue(session.id, prompt, {
      mode: effectiveMode,
      autonomous,
      ...(orchestration ? { orchestration } : {}),
      ...(selectedAgent && !autonomous && !orchestration ? { agent: selectedAgent } : {}),
      ...(skill ? { skill } : {}),
    })
    editor.setValue('')
    await syncQueue()
    const queued = result.result as QueuedPrompt | undefined
    write(queued ? `Queued ${orchestration ? `/${orchestration} ` : ''}prompt ${queued.position}.` : 'Prompt submitted to the daemon queue.')
  }

  const dispatchInput = async (raw: string): Promise<boolean> => {
    const input = raw.trim()
    if (!input) return false
    try {
      if (!input.startsWith('/')) { await submitPrompt(input); return false }
      const [command, ...parts] = input.slice(1).split(/\s+/)
      const commandName = (command || '').toLowerCase()
      const arg = parts.join(' ')
      switch (commandName) {
        case 'quit': case 'exit': return true
        case 'help':
          write('Shared daemon commands: /status, /sessions, /resume <id>, /new, /plan, /build, /explore, /auto <task>, /goal <objective [--max-rounds N]|pause|resume|clear>, /swarm [--agents 2-4] <task>, /teamwork [--plan-only] <task>, /review [target], /init [focus], /worktree [list|create|remove|prune], /home-memory [status|list|read|write|rm|search|maintain], /btw <question|clear>, /agent <name>, /queue, /interrupt, /cancel [task-id], /abort, /compact, /undo, /redo, /fork, /diff [staged], /tasks, /subagents [task-id], /subagent-send <task-id> <message>, /subagent-resume <task-id> <message>, /task-log <id>, /task-output <id>, /checkpoint [label], /checkpoints, /restore <checkpoint-id>, /branch <checkpoint-id>, /permissions, /questions, /device revoke, /plugins [discover|skills|marketplaces|mcp], /marketplace, /skills, /mcp [list|add <name> <json-config>|connect|disconnect|reconnect|remove], /provider accounts [provider-id], /provider audit, /provider connect [profile] [oauth|device-code|command|cloud-identity], /connect [profile] [oauth|device-code|command|cloud-identity], /models discover [profile] [--refresh], /models catalog [--refresh] [search <text>|<provider-id> [model-search]]. Terminal and Web View share the daemon-owned execution.')
          return false
        case 'plugins': {
          if (!ui) { write('Extensions hub is only available in interactive mode'); return false }
          const first = (parts[0] || '').toLowerCase()
          const modeMap: Record<string, PluginManagerMode> = { plugins: 'plugins', marketplaces: 'marketplaces', marketplace: 'marketplaces', skills: 'skills', discover: 'discover', popular: 'discover', mcp: 'mcp' }
          const mode: PluginManagerMode = modeMap[first] || 'plugins'
          const query = modeMap[first] ? parts.slice(1).join(' ') : parts.join(' ')
          await ui.openPluginManager(extensionsHubCallbacks, mode, query)
          return false
        }
        case 'marketplace': {
          if (!ui) { write('Marketplace browser is only available in interactive mode'); return false }
          const first = (parts[0] || '').toLowerCase()
          const mode: PluginManagerMode = first === 'discover' || first === 'popular' ? 'discover' : 'marketplaces'
          const query = mode === 'discover' ? parts.slice(1).join(' ') : parts.join(' ')
          await ui.openPluginManager(extensionsHubCallbacks, mode, query)
          return false
        }
        case 'skills': {
          if (!ui) {
            write(availableSkills.length ? availableSkills.map(s => `${s.id}  ${s.description}`).join('\n') : 'No skills discovered')
            return false
          }
          await ui.openPluginManager(extensionsHubCallbacks, 'skills', parts.join(' '))
          return false
        }
        case 'mcp': {
          if (parts.length === 0 && ui) {
            await ui.openPluginManager(extensionsHubCallbacks, 'mcp')
            return false
          }
          const action = (parts.shift() || 'list').toLowerCase()
          const name = parts.shift()
          if (action === 'list') {
            await refreshMcpPromptCommands().catch(() => undefined)
            const result = await client.listMCPServers()
            write(result.servers.length ? result.servers.map(server => `${server.name} · ${server.transport} · ${server.state} · ${server.toolCount} tool(s) · ${server.resourceCount || 0} resource(s) · ${server.promptCount || 0} prompt(s)${server.plugin ? ' · plugin' : ''}${server.error ? ` · ${server.error}` : ''}`).join('\n') : 'No MCP servers configured')
            return false
          }
          if (action === 'add') {
            if (!name || !parts.length) throw new Error('Usage: /mcp add <name> <json-config>')
            const result = await client.addMCPServer(name, JSON.parse(parts.join(' ')))
            await refreshMcpPromptCommands().catch(() => undefined)
            write(`${result.server.name}: ${result.server.state} · ${result.server.toolCount} tool(s) · ${result.server.resourceCount || 0} resource(s) · ${result.server.promptCount || 0} prompt(s)${result.server.error ? ` · ${result.server.error}` : ''}`)
            return false
          }
          if (!name) throw new Error(`Usage: /mcp ${action} <name>`)
          if (action === 'remove') {
            await client.removeMCPServer(name)
            await refreshMcpPromptCommands().catch(() => undefined)
            write(`Removed MCP server ${name}.`)
            return false
          }
          let result
          if (action === 'connect') result = await client.connectMCPServer(name)
          else if (action === 'disconnect') result = await client.disconnectMCPServer(name)
          else if (action === 'reconnect') result = await client.reconnectMCPServer(name)
          else throw new Error('Usage: /mcp [list|add <name> <json-config>|connect|disconnect|reconnect|remove]')
          await refreshMcpPromptCommands().catch(() => undefined)
          write(`${result.server.name}: ${result.server.state} · ${result.server.toolCount} tool(s) · ${result.server.resourceCount || 0} resource(s) · ${result.server.promptCount || 0} prompt(s)${result.server.error ? ` · ${result.server.error}` : ''}`)
          return false
        }
        case 'skill': {
          const skillId = parts.shift() || ''
          if (!skillId) {
            write(`Available skills: ${availableSkills.filter(skill => skill.userInvocable).map(skill => skill.id).join(', ') || '(none)'}`)
            write('Usage: /skill <skill-id> [task arguments]')
            return false
          }
          const skill = availableSkills.find(item => item.id === skillId || item.name === skillId)
          if (!skill || !skill.userInvocable) throw new Error(`Skill is not available for direct user invocation: ${skillId}`)
          const task = parts.join(' ').trim() || `Apply skill ${skill.id} to the current task and project.`
          await submitPrompt(task, false, skill.id)
          return false
        }
        case 'status': {
          const [runtime, current] = await Promise.all([client.status(), client.getSessionStatus(session.id)])
          const lines = [
            `Daemon ${owner.pid} · ${runtime.provider}:${runtime.model} · session ${session.id} · ${current.running ? 'running' : 'idle'} · seq ${current.sequence}`,
          ]
          const diag = runtime.providerDiagnostics
          if (diag) {
            const caps = Object.entries(diag.active.capabilities || {}).filter(([, enabled]) => enabled === true).map(([k]) => k)
            lines.push(
              `Provider: ${diag.active.providerId} · adapter=${diag.active.adapterId}${diag.active.protocol ? ` (${diag.active.protocol})` : ''} · auth=${diag.active.credentialSource}${diag.active.accountId ? ` · account=${diag.active.accountId}` : ''}`,
              `Limits: context ${diag.active.contextWindow.toLocaleString()} (${diag.active.contextSource}) · output ${diag.active.maxOutputTokens.toLocaleString()} (${diag.active.outputSource})`,
              `Capabilities (${diag.active.capabilityProvenance.source}): ${caps.length ? caps.join(', ') : 'none'}`,
              `Routing: fallbacks=${diag.fallbacks} · errors=${diag.errors}${diag.lastError ? ` · lastError=${diag.lastError.category}` : ''}`,
            )
          }
          if (runtime.lockDiagnostics) {
            const lock = runtime.lockDiagnostics
            lines.push(`Locks: acquisitions=${lock.acquisitions} · contentions=${lock.contentions} · timeouts=${lock.timeouts} · reclaims=${lock.reclaims}`)
          }
          write(lines.join('\n'))
          return false
        }
        case 'models': {
          const mode = (parts[0] || '').toLowerCase()
          if (mode === 'catalog') {
            const args = parts.slice(1)
            const refresh = args.includes('--refresh')
            const filtered = args.filter(value => value !== '--refresh')
            const searchAll = (filtered[0] || '').toLowerCase() === 'search'
            const providerId = searchAll ? undefined : filtered[0]
            const query = searchAll ? filtered.slice(1).join(' ') : filtered.slice(providerId ? 1 : 0).join(' ')
            const result = providerId
              ? await client.getPublicProviderCatalogModels(providerId, { ...(query ? { query } : {}), limit: 50, refresh })
              : await client.getPublicProviderCatalog({ ...(query ? { query } : {}), limit: 50, refresh })
            write(`models.dev · ${result.total} ${providerId ? 'models' : 'providers'} · ${result.cacheStatus}${result.stale ? ' [stale]' : ''}${result.warning ? ` · ${result.warning}` : ''}`)
            if (providerId) {
              for (const model of result.models || []) {
                const limits = [model.contextWindow ? `context ${model.contextWindow.toLocaleString()}` : '', model.outputTokens ? `output ${model.outputTokens.toLocaleString()}` : ''].filter(Boolean)
                const capabilities = Object.entries(model.capabilities || {}).filter(([, enabled]) => enabled === true).map(([name]) => name)
                write(`  ${model.id} · ${model.name}${model.family ? ` · ${model.family}` : ''}${limits.length ? ` · ${limits.join(' / ')}` : ''}${capabilities.length ? ` · ${capabilities.join(', ')}` : ''}${model.matchingAdapterId ? ` · candidate ${model.matchingAdapterId}` : ' · no mapped adapter'}`)
              }
            } else {
              for (const provider of result.providers || []) write(`  ${provider.id} · ${provider.name} · ${provider.modelCount} models · ${provider.matchingModelCount} candidate adapter matches${provider.matchingAdapterId ? ` · ${provider.matchingAdapterId}` : ''}`)
            }
            write('Catalog metadata only. It does not register providers, connect accounts or change the configured model.')
            return false
          }
          if (mode !== 'discover') {
            const refresh = parts.includes('--refresh')
            const [current, profileCatalog] = await Promise.all([
              client.listModels(),
              client.listProviderProfiles(),
            ])
            const activeProfileName = profileCatalog.activeName
            const activeProfile = activeProfileName
              ? profileCatalog.profiles.find(p => p.name === activeProfileName)
              : undefined
            const providerLabel = activeProfileName || current.active.provider || 'provider'
            const catalogProviderId = resolveCatalogProviderId(activeProfile?.descriptorId || activeProfile?.provider || current.active.provider || '')
            const loadCatalogue = async (forceRefresh = false) => {
              let discovered: Array<{ id: string; label?: string; contextWindow?: number; maxOutputTokens?: number; family?: string; capabilities?: Record<string, unknown> }> = []
              let liveNote = ''
              if (activeProfileName) {
                try {
                  const res = await client.discoverProviderModels(activeProfileName, forceRefresh)
                  discovered = res.models
                  liveNote = `${res.models.length} live (${res.cacheStatus})`
                } catch (err) {
                  liveNote = `live discovery unavailable (${messageOf(err).slice(0, 80)})`
                }
              }
              let catalogModels: Array<{ id: string; name?: string; contextWindow?: number; outputTokens?: number; family?: string; capabilities?: object }> = []
              if (catalogProviderId) {
                try {
                  const cat = await client.getPublicProviderCatalogModels(catalogProviderId, { limit: 150, refresh: forceRefresh })
                  catalogModels = cat.models || []
                } catch {}
              }
              const models = mergeModelCatalogue({
                activeModel: current.active.model,
                discovered,
                catalog: catalogModels,
              })
              const note = [liveNote, catalogModels.length ? `${catalogModels.length} catalog` : ''].filter(Boolean).join(' · ')
              return { models, note }
            }
            if (interactive && ui) {
              await ui.openModelPicker({
                providerLabel,
                activeModel: current.active.model,
                load: (forceRefresh) => loadCatalogue(Boolean(forceRefresh || refresh)),
                select: async (modelId: string) => {
                  if (!activeProfile) {
                    throw new Error('Save and activate a provider profile via /provider before switching models.')
                  }
                  await client.saveProviderProfile({
                    name: activeProfile.name,
                    provider: activeProfile.descriptorId || activeProfile.provider,
                    descriptorId: activeProfile.descriptorId,
                    adapterId: activeProfile.adapterId,
                    model: modelId,
                    baseUrl: activeProfile.baseUrl,
                    ...(activeProfile.apiKeyEnv ? { apiKeyEnv: activeProfile.apiKeyEnv } : {}),
                    ...(activeProfile.authMethod ? { authMethod: activeProfile.authMethod } : {}),
                  }, activeProfile.name)
                  ui?.setModel(modelId, activeProfile.name)
                  return `Switched ${activeProfile.name} model to ${modelId}.`
                },
              })
              return false
            }
            const { models, note } = await loadCatalogue(refresh)
            write(`Model catalogue · ${providerLabel} · ${models.length} models${note ? ` (${note})` : ''}`)
            for (const m of models.slice(0, 60)) {
              const marker = m.active ? ' ← active' : ''
              const ctx = m.contextWindow ? ` · ${Math.round(m.contextWindow / 1000)}k` : ''
              write(`  ${m.id}${marker}${ctx} · ${m.source}`)
            }
            if (models.length > 60) write(`  … ${models.length - 60} more models`)
            return false
          }
          const args = parts.slice(1)
          const refresh = args.includes('--refresh')
          const supplied = args.find(value => value !== '--refresh')
          const catalog = await client.listProviderProfiles()
          let profileName = supplied || catalog.activeName
          if (profileName && !catalog.profiles.some(profile => profile.name === profileName)) {
            throw new Error(`Unknown provider profile: ${profileName}`)
          }
          if (!profileName) {
            if (!interactive || !catalog.profiles.length) {
              throw new Error('No saved provider profile is available. Save a provider profile first, then run /models discover.')
            }
            write('Choose a provider profile to discover models:')
            editor.openRowPalette(catalog.profiles.map(profile => ({
              id: `models:${profile.name}`,
              label: profile.name,
              value: profile.name,
              detail: `${profile.provider} · ${profile.model}`,
            })), 'palette')
            const selected = await editor.read()
            if (selected.type !== 'submit') { editor.closeCommandPalette(); return false }
            profileName = selected.value
          }
          const controller = new AbortController()
          const onSigint = () => controller.abort(new Error('Model discovery interrupted'))
          process.once('SIGINT', onSigint)
          try {
            write(`Discovering models for ${profileName}…`)
            const result = await client.discoverProviderModels(profileName, refresh, controller.signal)
            write(`${result.models.length} models · ${result.adapterId} · ${result.cacheStatus}${result.warning ? ` · ${result.warning}` : ''}`)
            for (const model of result.models.slice(0, 100)) {
              const limits = [model.contextWindow ? `context ${model.contextWindow.toLocaleString()}` : '', model.maxOutputTokens ? `output ${model.maxOutputTokens.toLocaleString()}` : ''].filter(Boolean)
              write(`  ${model.id}${model.label !== model.id ? ` · ${model.label}` : ''}${limits.length ? ` · ${limits.join(' / ')}` : ''}`)
            }
            if (result.models.length > 100) write(`  … ${result.models.length - 100} more models omitted from this terminal view`)
          } finally {
            process.off('SIGINT', onSigint)
          }
          return false
        }
        case 'provider': case 'connect': {
          if (commandName === 'provider' && !parts.length && interactive && ui) {
            await ui.openProviderManager({
              refresh: async () => {
                const cat = await client.listProviderProfiles()
                return { profiles: cat.profiles, activeName: cat.activeName }
              },
              setActive: async (name: string) => {
                if (name === '__environment__') return 'Select a saved profile to activate in daemon mode.'
                const updated = await client.activateProviderProfile(name)
                const active = updated.profiles.find(p => p.name === (updated.activeName || name))
                if (active) ui?.setModel(active.model, active.name)
                return `Active provider switched to ${updated.activeName || name}.`
              },
              save: async (draft, existingName) => {
                const { apiKey, ...metadataDraft } = draft
                await client.saveProviderProfile(metadataDraft, existingName)
                if (apiKey?.trim()) {
                  const providerId = metadataDraft.descriptorId || metadataDraft.provider
                  const created = await client.createProviderCredential({ providerId, value: apiKey.trim(), label: metadataDraft.name })
                  await client.attachProviderCredential(metadataDraft.name, created.account.id)
                }
                return `Saved provider ${metadataDraft.name} (${metadataDraft.model}).`
              },
              remove: async (name: string) => {
                await client.removeProviderProfile(name)
                return `Removed provider ${name}.`
              },
            })
            return false
          }
          const subcommand = commandName === 'connect' ? 'connect' : (parts[0] || 'list').toLowerCase()
          if (subcommand === 'connect') {
            if (!interactive) { warn('Provider sign-in requires an interactive terminal. Run /connect in the TermAgent TUI.'); return false }
            const args = commandName === 'connect' ? parts : parts.slice(1)
            const catalog = await client.listProviderProfiles()
            const choices = listProviderConnectProfiles(catalog)
            if (!choices.length) {
              write('No saved provider profile has a supported interactive authentication method (OAuth, device code, trusted command, or supported cloud identity). Configure one in the Web View Provider panel first.')
              return false
            }
            const choose = async (message: string, rows: CompletionItem[]): Promise<string | undefined> => {
              write(message)
              editor.openRowPalette(rows, 'palette')
              const selected = await editor.read()
              if (selected.type !== 'submit') {
                editor.closeCommandPalette()
                return undefined
              }
              return selected.value
            }
            let selectedProfile = args[0]
              ? choices.find(choice => choice.profile.name === args[0])
              : undefined
            if (args[0] && !selectedProfile) throw new Error(`No connectable provider profile named "${args[0]}" was found.`)
            if (!selectedProfile) {
              const profileName = await choose('Choose a provider profile to connect:', choices.map(choice => ({
                id: `provider:${choice.profile.name}`,
                label: choice.profile.name,
                value: choice.profile.name,
                detail: `${choice.descriptorLabel} · ${choice.methods.join(', ')}`,
                badge: choice.profile.authMethod && choice.methods.includes(choice.profile.authMethod as ProviderConnectMethod) ? 'configured' : 'auth setup',
              })))
              if (!profileName) return false
              selectedProfile = choices.find(choice => choice.profile.name === profileName)
            }
            if (!selectedProfile) return false
            const explicitMethod = args[1]
            let selectedMethod = explicitMethod && selectedProfile.methods.includes(explicitMethod as ProviderConnectMethod)
              ? explicitMethod as ProviderConnectMethod
              : undefined
            if (explicitMethod && !selectedMethod) throw new Error(`Authentication method "${explicitMethod}" is not available for ${selectedProfile.profile.name}. Available: ${selectedProfile.methods.join(', ')}.`)
            if (!selectedMethod && selectedProfile.methods.length === 1) selectedMethod = selectedProfile.methods[0]
            if (!selectedMethod) {
              const methodValue = await choose(`Choose an authentication method for ${selectedProfile.profile.name}:`, selectedProfile.methods.map(method => ({
                id: `auth:${method}`,
                label: providerConnectMethodLabel(method),
                value: method,
                badge: selectedProfile!.profile.authMethod === method ? 'configured' : undefined,
              })))
              const validMethod = resolveProviderConnectMethod(methodValue, selectedProfile.methods)
              if (!validMethod) {
                editor.closeCommandPalette()
                warn('No valid authentication method was selected. Choose one of the listed methods.')
                return false
              }
              selectedMethod = validMethod
            }
            const controller = new AbortController()
            const onSigint = () => controller.abort(new Error('Interrupted by user'))
            process.on('SIGINT', onSigint)
            try {
              await connectProviderProfile({
                client,
                profile: selectedProfile.profile,
                method: selectedMethod,
                io: {
                  ask: async message => {
                    write(message)
                    const answer = await editor.read()
                    return answer.type === 'submit' ? answer.value : undefined
                  },
                  write,
                  setStatus: message => ui?.setStatus(message),
                  clearStatus: () => ui?.clearStatus(),
                  choose: (message, items) => choose(message, items.map(item => ({ id: item.id, label: item.label, value: item.value, detail: item.detail }))),
                  signal: controller.signal,
                },
              })
            } finally {
              process.off('SIGINT', onSigint)
            }
            return false
          }
          if (subcommand === 'audit') {
            const { events } = await client.listProviderCredentialAudit(undefined, 50)
            if (!events.length) write('No provider credential audit events.')
            else for (const item of [...events].reverse()) write(`${new Date(item.at).toLocaleString()} · ${item.action} · ${item.providerId} · account ${item.accountId} · ${item.actor.type}${item.actor.type === 'device' ? ` (${item.actor.id})` : ''}`)
            return false
          }
          if (subcommand === 'list') {
            const catalog = await client.listProviderProfiles()
            if (!catalog.profiles.length) write('No saved provider profiles.')
            else {
              for (const profile of catalog.profiles) {
                const active = profile.name === catalog.activeName ? ' ← active' : ''
                write(`${profile.name}${active} · ${profile.providerId || profile.provider}/${profile.adapterId || profile.provider} · ${profile.model || '(unset)'} · auth=${profile.authMethod || 'default'}`)
              }
            }
            return false
          }
          if (subcommand === 'add') {
            const parsed = parseProviderAddCommand(arg.replace(/^add\s*/i, ''))
            const saved = await client.saveProviderProfile(parsed.draft)
            let credentialNote = ''
            if (parsed.apiKey) {
              const providerId = parsed.draft.descriptorId || parsed.draft.provider
              const created = await client.createProviderCredential({ providerId, value: parsed.apiKey, label: parsed.draft.name })
              await client.attachProviderCredential(parsed.draft.name, created.account.id)
              credentialNote = ` · credential stored (${created.account.id})`
            }
            if (parsed.activate) {
              await client.activateProviderProfile(parsed.draft.name)
            }
            const activeNote = parsed.activate || saved.activeName === parsed.draft.name ? ' · active' : ''
            write(`Saved provider profile ${parsed.draft.name} (${parsed.draft.provider} · ${parsed.draft.model})${credentialNote}${activeNote}.`)
            return false
          }
          if (subcommand === 'use') {
            const target = parts.slice(1).join(' ').trim()
            if (!target) { warn('Usage: /provider use <profile>'); return false }
            const updated = await client.activateProviderProfile(target)
            write(`Active provider switched to ${updated.activeName || target}.`)
            return false
          }
          if (subcommand === 'remove' || subcommand === 'rm') {
            const target = parts.slice(1).join(' ').trim()
            if (!target) { warn('Usage: /provider remove <profile>'); return false }
            await client.removeProviderProfile(target)
            write(`Removed provider profile ${target}.`)
            return false
          }
          if (subcommand === 'status') {
            const runtime = await client.status()
            const diag = runtime.providerDiagnostics
            if (!diag) { write(`${runtime.provider}:${runtime.model}`); return false }
            const caps = Object.entries(diag.active.capabilities || {}).filter(([, enabled]) => enabled === true).map(([k]) => k)
            write([
              `Active: ${diag.active.providerId} · model=${diag.active.model} · adapter=${diag.active.adapterId}${diag.active.protocol ? ` (${diag.active.protocol})` : ''}`,
              `Auth: ${diag.active.credentialSource}${diag.active.accountId ? ` · account=${diag.active.accountId}` : ''}`,
              `Limits: context ${diag.active.contextWindow.toLocaleString()} (${diag.active.contextSource}) · output ${diag.active.maxOutputTokens.toLocaleString()} (${diag.active.outputSource})`,
              `Capabilities (${diag.active.capabilityProvenance.source}): ${caps.length ? caps.join(', ') : 'none'}`,
              `Routing: fallbacks=${diag.fallbacks} · errors=${diag.errors}${diag.lastError ? ` · lastError=${diag.lastError.category} (${diag.lastError.reason})` : ''}`,
            ].join('\n'))
            return false
          }
          if (subcommand === 'test') {
            const catalog = await client.listProviderProfiles()
            const target = parts.slice(1).join(' ').trim() || catalog.activeName || catalog.profiles[0]?.name
            if (!target) { warn('No saved provider profile is available to test.'); return false }
            const discovered = await client.discoverProviderModels(target, true)
            write(`Provider ${target} OK · method=${discovered.discoveryMethod} · ${discovered.models.length} models discovered · cache=${discovered.cacheStatus}`)
            return false
          }
          if (subcommand === 'accounts') {
            const providerId = commandName === 'provider' ? parts.slice(1).join(' ').trim() : ''
            const { accounts } = await client.listProviderCredentials(providerId || undefined)
            if (!accounts.length) write('No provider credential accounts are stored.')
            else for (const item of accounts) write(`${item.label} · ${item.providerId} · ${item.status} · ${item.type} · ${item.id}`)
            write('Credentials are metadata-only here. Use the Web View Provider accounts panel for owner-approved changes.')
            return false
          }
          warn('Usage: /provider [list|add <name> --provider <id> --model <m> [--url <u>|--account-id <id>] [--api-key <k>|--api-key-env <E>] [--header K:V] [--use]|use <name>|remove <name>|status|test [name]|accounts [provider-id]|audit|connect [profile] [method]] | /connect [profile] [method]')
          return false
        }
        case 'memory': {
          const parts = arg.split(/\s+/).filter(Boolean)
          const subcommand = (parts[0] || 'list').toLowerCase()
          if (subcommand === 'list') {
            const { records } = await client.listKnowledge({ includeStale: true, includeInvalidated: parts.includes('--all') })
            if (!records.length) write('No durable project knowledge records stored in this workspace.')
            else for (const rec of records) write(`${rec.id} · ${rec.kind} · ${rec.status} · ${rec.title}${rec.tags.length ? ` [${rec.tags.join(', ')}]` : ''}`)
            return false
          }
          if (subcommand === 'search') {
            const query = parts.slice(1).join(' ').trim()
            const res = await client.searchKnowledge(query, { includeStale: true })
            if (!res.records.length) write('No matching durable project knowledge records found.')
            else for (const rec of res.records) write(`${rec.id} · ${rec.kind} · ${rec.status} · ${rec.title}`)
            return false
          }
          if (subcommand === 'check') {
            const report = await client.checkKnowledgeInvalidations()
            if (!report.markedStale.length) write(`Checked ${report.checked} knowledge records: all active records are fresh.`)
            else write(`Checked ${report.checked} records; marked ${report.markedStale.length} stale:\n` + report.markedStale.map(item => `- ${item.id} (${item.trigger}): ${item.reason}`).join('\n'))
            return false
          }
          if (subcommand === 'derived') {
            const { facts } = await client.derivedRepoFacts()
            if (!facts.length) write('No repository-derived instruction facts found.')
            else for (const fact of facts) write(`[repo-derived · ${fact.scope}] ${fact.sourcePath} (${fact.sha256.slice(0, 12)})`)
            return false
          }
          if (subcommand === 'export') {
            const target = parts.find((p, i) => i > 0 && !p.startsWith('--'))
            if (!target) { warn('Usage: /memory export <file.json> [--all]'); return false }
            const resolved = path.resolve(process.cwd(), target)
            const bundle = await client.exportKnowledge(parts.includes('--all'))
            await fs.mkdir(path.dirname(resolved), { recursive: true })
            await fs.writeFile(resolved, `${JSON.stringify(bundle, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
            write(`Exported ${bundle.recordCount} durable knowledge records to ${target} (checksum ${bundle.checksum.slice(0, 12)}).`)
            return false
          }
          if (subcommand === 'import') {
            const target = parts.find((p, i) => i > 0 && !p.startsWith('--'))
            if (!target) { warn('Usage: /memory import <file.json> [--dry-run] [--replace]'); return false }
            const resolved = path.resolve(process.cwd(), target)
            const bundle = JSON.parse(await fs.readFile(resolved, 'utf8'))
            const res = await client.importKnowledge(bundle, { dryRun: parts.includes('--dry-run'), mode: parts.includes('--replace') ? 'replace' : 'merge' })
            write(`${res.dryRun ? '[DRY RUN] ' : ''}Import (${res.mode}): +${res.added.length} added, ~${res.updated.length} updated, =${res.unchanged.length} unchanged, -${res.removed.length} removed (total=${res.totalAfter})${res.backupId ? ` · backup=${res.backupId}` : ''}`)
            return false
          }
          if (subcommand === 'backups') {
            const { backups } = await client.listKnowledgeBackups()
            if (!backups.length) write('No knowledge import backups available.')
            else for (const b of backups) write(`${b.backupId} · ${b.recordCount} records · ${b.reason}`)
            return false
          }
          if (subcommand === 'rollback') {
            const backupId = parts[1]
            if (!backupId) { warn('Usage: /memory rollback <backupId>'); return false }
            const res = await client.rollbackKnowledgeImport(backupId)
            write(`Rolled back project knowledge to ${res.restoredBackupId} (${res.recordCount} records restored).`)
            return false
          }
          warn('Usage: /memory [list [--all]|search <query>|check|derived|export <file>|import <file> [--dry-run] [--replace]|backups|rollback <backupId>]')
          return false
        }
        case 'health': {
          const { health, watchdog } = await client.operationalHealth()
          write(`Daemon health: ${health.status} · owner=${health.owner?.id || 'none'} (pid=${health.owner?.pid || '-'}) · heartbeatAge=${health.heartbeat.ageMs}ms · watchdogProcessFailure=${String(watchdog.processFailure)}`)
          write(`Outbox: pending=${health.outbox.pending}, claimed=${health.outbox.claimed}, delivered=${health.outbox.delivered}, failed=${health.outbox.failed}, unknown=${health.outbox.unknown}`)
          write(`Scheduler: active=${health.scheduler.activeSchedules}, paused=${health.scheduler.pausedSchedules}, running=${health.scheduler.runningJobs}, recentFailures=${health.scheduler.failedRecentJobs}`)
          write(`Telegram: configured=${health.telegram.configured}, paired=${health.telegram.paired}, connected=${health.telegram.connected}`)
          if (health.degradedReasons.length) {
            write('Degraded reasons:\n' + health.degradedReasons.map(r => `- [${r.component}] ${r.message}`).join('\n'))
          }
          return false
        }
        case 'notify': {
          const parts = arg.split(/\s+/).filter(Boolean)
          const sub = (parts[0] || 'list').toLowerCase()
          if (sub === 'list') {
            const { records } = await client.listNotifications()
            if (!records.length) write('Notification outbox is empty.')
            else for (const rec of records.slice(-20)) write(`${rec.id} · ${rec.status} · ${rec.category} (${rec.importance}) · ${rec.title}`)
            return false
          }
          if (sub === 'prefs') {
            const { preferences } = await client.getNotificationPreferences()
            write(`Notifications enabled=${preferences.enabled} · minImportance=${preferences.minImportance} · coalesce=${preferences.coalesceWindowMs}ms · rateLimit=${preferences.rateLimit.maxPerWindow}/${preferences.rateLimit.windowMs}ms`)
            return false
          }
          if (sub === 'audit') {
            const { entries } = await client.notificationAudit(20)
            if (!entries.length) write('No notification audit entries yet.')
            else for (const e of entries) write(`${new Date(e.ts).toISOString()} · ${e.id} · ${e.status} · ${e.category}${e.reason ? ` (${e.reason})` : ''}`)
            return false
          }
          if (sub === 'recover') {
            const r = await client.recoverOutboxClaims()
            write(`Recovered ${r.recoveredPending} stale pending claim(s); marked ${r.markedUnknown} post-dispatch claim(s) unknown.`)
            return false
          }
          warn('Usage: /notify [list|prefs|audit|recover]')
          return false
        }
        case 'telegram': {
          const parts = arg.split(/\s+/).filter(Boolean)
          const sub = (parts[0] || '').toLowerCase()
          const telegramCallbacks = {
            refresh: async () => {
              const [status, prefsRes, notifs] = await Promise.all([
                client.telegramStatus(),
                client.getNotificationPreferences().catch(() => undefined),
                client.listNotifications({ status: 'pending' }).catch(() => ({ records: [] })),
              ])
              return { status, preferences: prefsRes?.preferences, pendingCount: notifs.records.length }
            },
            configureToken: (botToken: string, options?: { clearWebhook?: boolean }) => client.telegramConfigureToken(botToken, { verify: true, clearWebhook: options?.clearWebhook }),
            clearToken: () => client.telegramClearToken(),
            verify: () => client.telegramVerify(),
            clearWebhook: () => client.telegramClearWebhook(),
            createPairing: () => client.telegramCreatePairing(),
            poll: () => client.telegramPoll(),
            dispatch: () => client.telegramDispatchPending(),
            sendTest: () => client.telegramTest(),
            revoke: () => client.telegramRevoke(),
            updatePreferences: (patch: Record<string, unknown>) => client.updateNotificationPreferences(patch),
          }
          if ((!sub || sub === 'setup' || sub === 'wizard' || sub === 'ui') && interactive && ui) {
            await ui.openTelegramManager(telegramCallbacks, sub === 'setup' ? 'token' : 'overview')
            return false
          }
          if (!sub || sub === 'status') {
            const st = await client.telegramStatus()
            const botPart = st.bot?.username ? ` · bot=@${st.bot.username}` : ''
            const ownerPart = st.paired ? ` · paired=${st.owner?.username ? `@${st.owner.username} ` : ''}(${st.owner?.chatIdMasked || 'owner'})` : ' · paired=no'
            const errPart = st.lastError ? ` · lastError=${st.lastError}` : ''
            write(`Telegram companion: ingress=${st.ingressMode} · token=${st.tokenConfigured ? st.tokenSource : 'missing'}${botPart}${ownerPart} · lastUpdateId=${st.lastUpdateId}${errPart}`)
            if (!st.tokenConfigured) write('Setup: run /telegram in interactive mode (or open Telegram in Web View) to paste your @BotFather token.')
            return false
          }
          if (sub === 'pair') {
            const ch = await client.telegramCreatePairing()
            write(`One-time Telegram pairing code (expires ${new Date(ch.expiresAt).toISOString()}): /start ${ch.code}`)
            if (ch.deepLink) write(`Open in Telegram: ${ch.deepLink}`)
            if (ch.pollingActive) write('Auto-polling is active; your bot will reply as soon as you send /start.')
            return false
          }
          if (sub === 'verify') {
            const res = await client.telegramVerify()
            write(`Verified @${res.bot.username || res.bot.id}${res.webhookWarning ? ` · warning: ${res.webhookWarning}` : ' · polling ready'}`)
            return false
          }
          if (sub === 'test') {
            const custom = parts.slice(1).join(' ').trim()
            const res = await client.telegramTest(custom ? { summary: custom } : {})
            write(`Telegram test message: status=${res.record.status}${res.record.externalId ? ` (${res.record.externalId})` : ''}${res.record.lastError ? ` · ${res.record.lastError}` : ''}`)
            return false
          }
          if (sub === 'token') {
            if ((parts[1] || '').toLowerCase() === 'clear') {
              const res = await client.telegramClearToken()
              write(res.envTokenActive ? 'Stored token removed; TERMAGENT_TELEGRAM_BOT_TOKEN env var is still active.' : 'Stored Telegram bot token removed.')
              return false
            }
            warn('Do not pass raw bot tokens in slash commands (they are saved in history). Run /telegram setup to enter your token safely with masked input.')
            return false
          }
          if (sub === 'webhook' && (parts[1] || '').toLowerCase() === 'clear') {
            await client.telegramClearWebhook()
            write('Telegram webhook cleared. Polling mode is ready.')
            return false
          }
          if (sub === 'revoke') {
            await client.telegramRevoke()
            write('Telegram owner pairing revoked.')
            return false
          }
          if (sub === 'dispatch') {
            const res = await client.telegramDispatchPending()
            write(`Telegram dispatch: attempted=${res.attempted}, delivered=${res.delivered}, retried=${res.retried}, failed=${res.failed}, unknown=${res.unknown}`)
            return false
          }
          if (sub === 'poll') {
            const res = await client.telegramPoll()
            const count = res.processed ?? res.updates?.length ?? 0
            write(`Telegram poll: processed=${count}${res.paired ? ' · owner paired' : ''}`)
            return false
          }
          warn('Usage: /telegram [status|setup|pair|poll|verify|test [msg]|dispatch|revoke|token clear|webhook clear]')
          return false
        }
        case 'schedule': {
          const parts = arg.split(/\s+/).filter(Boolean)
          const sub = (parts[0] || 'list').toLowerCase()
          if (sub === 'list') {
            const { schedules } = await client.listSchedules(parts.includes('--all'))
            if (!schedules.length) write('No scheduled automations configured.')
            else for (const s of schedules) write(`${s.id} · ${s.status} · ${s.name} · tz=${s.timezone} · next=${s.nextRunAt ? new Date(s.nextRunAt).toISOString() : '-'}`)
            return false
          }
          if (sub === 'pause' && parts[1]) {
            const { schedule } = await client.pauseSchedule(parts[1])
            write(`Paused schedule ${schedule.id} (${schedule.name}).`)
            return false
          }
          if (sub === 'resume' && parts[1]) {
            const { schedule } = await client.resumeSchedule(parts[1])
            write(`Resumed schedule ${schedule.id} (next=${schedule.nextRunAt ? new Date(schedule.nextRunAt).toISOString() : '-'}).`)
            return false
          }
          if (sub === 'trigger' && parts[1]) {
            const { entry } = await client.triggerSchedule(parts[1])
            write(`Triggered schedule ${parts[1]} -> ledger=${entry.id}, session=${entry.sessionId}.`)
            return false
          }
          if (sub === 'remove' && parts[1]) {
            const { schedule } = await client.removeSchedule(parts[1])
            write(`Removed schedule ${schedule.id}.`)
            return false
          }
          if (sub === 'ledger') {
            const { entries } = await client.listAutomationLedger(20)
            if (!entries.length) write('Automation execution ledger is empty.')
            else for (const e of entries) write(`${e.id} · ${e.source} · ${e.status} · session=${e.sessionId}${e.deliveryStatus ? ` · delivery=${e.deliveryStatus}` : ''}`)
            return false
          }
          warn('Usage: /schedule [list [--all]|pause <id>|resume <id>|trigger <id>|remove <id>|ledger]')
          return false
        }
        case 'sessions': {
          const result = await client.listSessions()
          for (const item of result.sessions) write(`${item.id}${item.id === session.id ? '  ← current' : ''} · ${new Date(item.updated).toLocaleString()} · ${item.model}`)
          return false
        }
        case 'resume': {
          if (!arg) { warn('Usage: /resume <session-id>'); return false }
          const result = await client.listSessions()
          const target = result.sessions.find(item => item.id === arg && path.resolve(item.cwd) === expectedCwd)
          if (!target) throw new Error(`Session ${arg} not found in this workspace.`)
          await activateSession(target)
          return false
        }
        case 'new': {
          const created = await client.createSession(cwd, info.model)
          await activateSession(created)
          return false
        }
        case 'plan': case 'build': case 'explore': setMode(command!.toLowerCase()); return false
        case 'mode': setMode(arg); return false
        case 'agent': {
          if (!arg) {
            const agents = await client.listAgents()
            write(`Available agents: ${[...agents.builtin, ...agents.custom.map(agent => agent.name)].join(', ')}`)
            return false
          }
          const agents = await client.listAgents()
          const name = agents.custom.find(agent => agent.name === arg)?.name
          if (!name) throw new Error(`Unknown custom agent: ${arg}`)
          selectedAgent = name
          write(`Custom agent selected: ${name}`)
          return false
        }
        case 'auto':
          if (!arg.trim()) { warn('Usage: /auto <task>'); return false }
          await submitPrompt(arg, true)
          return false
        case 'goal': {
          const parsed = parseGoalCommand(arg)
          if (parsed.action === 'status') {
            const { goal } = await client.getGoal(session.id)
            write(describeGoal(goal ?? undefined))
            return false
          }
          if (parsed.action === 'pause') {
            const { goal } = await client.pauseGoal(session.id)
            write(describeGoal(goal))
            return false
          }
          if (parsed.action === 'clear') {
            await client.clearGoal(session.id)
            write('Goal cleared.')
            return false
          }
          editor.setValue('')
          const goalPrompt = parsed.action === 'start' ? parsed.objective : 'Resume goal'
          const goalOpts = parsed.action === 'start'
            ? { action: 'start' as const, ...(parsed.maxRounds !== undefined ? { maxRounds: parsed.maxRounds } : {}) }
            : { action: 'resume' as const }
          write(parsed.action === 'start' ? `Starting goal: ${parsed.objective}` : 'Resuming goal…')
          for await (const frame of client.streamPrompt(session.id, goalPrompt, { mode: 'build', autonomous: false, goal: goalOpts })) {
            if (frame.event === 'status' && frame.data && typeof frame.data === 'object') {
              const msg = String((frame.data as Record<string, unknown>).message || '')
              if (msg) ui?.setStatus(msg)
            } else if (frame.event === 'error' && frame.data && typeof frame.data === 'object') {
              warn(String((frame.data as Record<string, unknown>).message || 'Goal run failed'))
            }
          }
          await syncSnapshot(true)
          const latest = await client.getGoal(session.id).catch(() => ({ goal: null }))
          if (latest.goal) write(describeGoal(latest.goal))
          return false
        }
        case 'swarm':
        case 'teamwork':
        case 'review':
        case 'init': {
          const cmd = buildOrchestrationCommand(commandName as 'swarm' | 'teamwork' | 'review' | 'init', arg)
          const fallback = cmd.kind === 'review' ? 'working tree' : cmd.kind === 'init' ? 'repository defaults' : ''
          await submitPrompt(arg.trim() || fallback, cmd.autonomous, undefined, cmd.kind, cmd.mode)
          return false
        }
        case 'worktree': {
          const action = (parts[0] || 'list').toLowerCase()
          if (action === 'list') {
            const res = await client.listWorktrees()
            write(res.entries.length ? res.entries.map(e => `${e.type}${e.managed ? ' [managed]' : ''} · ${e.branch || '(detached)'} · ${e.directory}`).join('\n') : 'No git worktrees found.')
          } else if (action === 'create') {
            let name: string | undefined; let branch: string | undefined; let from: string | undefined
            for (let i = 1; i < parts.length; i++) {
              if (parts[i] === '--branch' && parts[i + 1]) { branch = parts[++i]; continue }
              if (parts[i] === '--from' && parts[i + 1]) { from = parts[++i]; continue }
              if (!parts[i]!.startsWith('--') && !name) name = parts[i]
            }
            const created = await client.createWorktree({ name, branch, from })
            write(`Created worktree: ${created.directory}${created.branch ? ` (branch ${created.branch})` : ''}`)
          } else if (action === 'remove' || action === 'rm') {
            const force = parts.includes('--force')
            const target = parts.slice(1).find(p => !p.startsWith('--'))
            if (!target) { warn('Usage: /worktree remove <name-or-path> [--force]'); return false }
            const removed = await client.removeWorktree({ target, force })
            write(`Removed worktree: ${removed.directory}`)
          } else if (action === 'prune') {
            const res = await client.pruneWorktrees()
            write(`Pruned ${res.pruned} stale managed worktree record(s). Active worktrees: ${res.entries.length}`)
          } else {
            warn('Usage: /worktree [list|create [name] [--branch <branch>] [--from <ref>]|remove <name-or-path> [--force]|prune]')
          }
          return false
        }
        case 'home-memory': {
          const action = (parts[0] || 'status').toLowerCase()
          if (action === 'status') {
            const st = await client.homeMemoryStatus()
            write(`Home memory (${st.enabled ? 'enabled' : 'disabled'}): ${st.rootDir}\nskills: ${st.skillsDir}\nfiles: total=${st.counts.total} (memory=${st.counts.memory}, projects=${st.counts.projects}, docs=${st.counts.docs}, scripts=${st.counts.scripts})${st.state ? `\nlast maintenance: ${new Date(st.state.lastRunAt).toISOString()}` : ''}`)
          } else if (action === 'list') {
            const { entries } = await client.homeMemoryList(parts[1])
            write(entries.length ? entries.map(e => `${e.relativePath} (${e.size}B)`).join('\n') : 'Home memory is empty.')
          } else if (action === 'read') {
            if (!parts[1]) { warn('Usage: /home-memory read <memory|docs|scripts>/<file>'); return false }
            const note = await client.homeMemoryRead(parts[1])
            write(`${note.relativePath}${note.truncated ? ' [truncated]' : ''}:\n${note.content}`)
          } else if (action === 'write') {
            const rel = parts[1]
            const content = arg.slice(action.length).trim().slice((rel || '').length).trim()
            if (!rel || !content) { warn('Usage: /home-memory write <memory|docs|scripts>/<file> <content>'); return false }
            const saved = await client.homeMemoryWrite(rel, content)
            write(`Saved ${saved.relativePath} (${saved.bytes}B).`)
          } else if (action === 'rm' || action === 'remove' || action === 'delete') {
            if (!parts[1]) { warn('Usage: /home-memory rm <memory|docs|scripts>/<file>'); return false }
            const res = await client.homeMemoryRemove(parts[1])
            write(`Removed ${res.relativePath}.`)
          } else if (action === 'search') {
            const q = arg.slice(action.length).trim()
            if (!q) { warn('Usage: /home-memory search <query>'); return false }
            const { hits } = await client.homeMemorySearch(q)
            write(hits.length ? hits.map(h => `${h.relativePath}:${h.line}: ${h.text}`).join('\n') : 'No matching home-memory notes.')
          } else if (action === 'maintain') {
            const res = await client.homeMemoryMaintain(parts.includes('--force'))
            if (!res.due) write(res.initializedWatermark ? 'Initialized home-memory maintenance watermark.' : 'Home-memory maintenance is not due yet (pass --force to run now).')
            else if (res.prompt) await submitPrompt(res.prompt, false, undefined, undefined, 'build')
          } else {
            warn('Usage: /home-memory [status|list [scope]|read <path>|write <path> <text>|rm <path>|search <query>|maintain [--force]]')
          }
          return false
        }
        case 'btw': {
          const question = arg.trim()
          if (!question) {
            const { entries } = await client.getSideThread(session.id)
            write(entries.length ? entries.map(e => `[btw] Q: ${e.question}\n      A: ${e.answer}`).join('\n') : 'No /btw side questions yet. Usage: /btw <question> | clear')
            return false
          }
          if (question.toLowerCase() === 'clear') {
            await client.clearSideThread(session.id)
            write('Side thread cleared.')
            return false
          }
          ui?.setStatus('/btw thinking…')
          const { entry } = await client.askSideThread(session.id, question)
          ui?.clearStatus()
          write(`[btw] ${entry.answer}`)
          return false
        }
        case 'queue': {
          const [sub, id] = parts
          if (!sub) { await queueList(); return false }
          if (sub === 'cancel' && id) await client.cancelQueue(session.id, id)
          else if (sub === 'up' && id) await client.moveQueue(session.id, id, -1)
          else if (sub === 'down' && id) await client.moveQueue(session.id, id, 1)
          else if (sub === 'edit' && id) {
            const item = (await client.getQueue(session.id, false)).find(value => value.id === id || value.id.startsWith(id))
            if (!item) throw new Error(`Queue item ${id} not found.`)
            editingQueuedId = item.id
            editor.setValue(item.content)
            write(`Editing queue item ${item.id}; submit text to save.`)
            return false
          } else { warn('Usage: /queue [cancel|up|down|edit] <id>'); return false }
          await syncQueue()
          return false
        }
        case 'interrupt': await client.interrupt(session.id); write('Interrupt requested.'); return false
        case 'cancel': {
          if (!arg) { await client.interrupt(session.id); write('Interrupt requested.'); return false }
          const task = await resolveTask(arg)
          await client.cancelTask(task.id)
          write(`Cancellation requested for task ${task.id}.`)
          return false
        }
        case 'abort': await client.abort(session.id); write('Abort requested.'); return false
        case 'compact': await client.compact(session.id); await syncSnapshot(true); write('Context compacted.'); return false
        case 'undo': await client.undo(session.id); await syncSnapshot(true); return false
        case 'redo': await client.redo(session.id); await syncSnapshot(true); return false
        case 'fork': {
          const result = await client.fork(session.id)
          const list = await client.listSessions()
          const next = [...list.sessions].filter(item => item.id !== session.id && path.resolve(item.cwd) === expectedCwd).sort((a, b) => b.created - a.created)[0]
          if (next) await activateSession(next)
          else write(JSON.stringify(result.result ?? result))
          return false
        }
        case 'diff': {
          const result = await client.getDiff(session.id, parts.some(part => part === 'staged')) as DiffResult
          if (ui) ui.openWorkingTreeDiff(result, parts.includes('staged') ? 'Staged changes' : 'Working tree')
          else write(result.text || 'No changes.')
          return false
        }
        case 'tasks': await taskList(); return false
        case 'subagents': {
          if (arg) await subagentDetail(arg)
          else await subagentList()
          return false
        }
        case 'subagent-send': {
          const split = arg.indexOf(' ')
          if (split < 1) { warn('Usage: /subagent-send <task-id> <message>'); return false }
          const task = await resolveSubagent(arg.slice(0, split))
          if (task.kind !== 'agent') throw new Error(`Task ${task.id} is not a subagent`)
          await client.sendTask(task.id, arg.slice(split + 1))
          write(`Instruction queued for subagent ${task.id}.`)
          return false
        }
        case 'subagent-resume': {
          const split = arg.indexOf(' ')
          if (split < 1) { warn('Usage: /subagent-resume <task-id> <message>'); return false }
          const task = await resolveSubagent(arg.slice(0, split))
          if (task.kind !== 'agent') throw new Error(`Task ${task.id} is not a subagent`)
          await client.resumeTask(task.id, arg.slice(split + 1))
          write(`Subagent ${task.id} queued to resume.`)
          return false
        }
        case 'task-log': {
          if (!arg) { warn('Usage: /task-log <task-id>'); return false }
          const task = await resolveTask(arg)
          const events: TaskEvent[] = await client.getTaskEvents(task.id)
          if (!events.length) { write(`No events for task ${task.id}.`); return false }
          for (const event of events.slice(-60)) write(`${new Date(event.ts).toLocaleTimeString()} · ${event.type} · ${JSON.stringify(event.data).slice(0, 240)}`)
          return false
        }
        case 'task-output': {
          if (!arg) { warn('Usage: /task-output <task-id>'); return false }
          const task = await resolveTask(arg)
          const output = await client.getTaskOutput(task.id, 20_000, true)
          write(output || '(no task output)')
          return false
        }
        case 'checkpoint': {
          const result = await client.createCheckpoint(session.id, arg || 'terminal')
          const checkpoint = (result as any).result ?? result
          write(`Checkpoint created · ${String(checkpoint.id || 'saved').slice(0, 10)} · ${checkpoint.label || arg || 'terminal'}`)
          return false
        }
        case 'checkpoints': await checkpointList(); return false
        case 'restore': {
          if (!arg) { warn('Usage: /restore <checkpoint-id>'); return false }
          const result = await client.restoreCheckpoint(session.id, arg)
          await syncSnapshot(true)
          write(`Restored checkpoint ${String((result as any).checkpoint?.id || arg).slice(0, 10)}.`)
          return false
        }
        case 'branch': {
          if (!arg) { warn('Usage: /branch <checkpoint-id> [--restore-workspace]'); return false }
          const restoreWorkspace = parts.includes('--restore-workspace')
          const result = await client.branchCheckpoint(session.id, parts[0]!, restoreWorkspace) as any
          const next = result?.meta ?? result?.session ?? result
          if (!next || typeof next.id !== 'string') throw new Error('The server returned an invalid checkpoint branch session.')
          await activateSession(next as SessionMeta)
          return false
        }
        case 'permissions': case 'questions': await syncInteractions(); {
          const [permissions, questions] = await Promise.all([client.listPermissions(session.id), client.listQuestions(session.id)])
          const items = command === 'permissions' ? permissions : questions
          write(items.filter(item => item.status === 'pending').map(item => `${item.requestId} · ${item.kind} · pending`).join('\n') || `No pending ${command}.`)
          return false
        }
        case 'device': {
          if (arg !== 'revoke') { write('Usage: /device revoke'); return false }
          const result = await client.revokeDevice()
          await removeTerminalDeviceCredential(owner.workspaceId)
          write(result.revoked ? 'This terminal device has been revoked. Reconnect and pair it again to use the daemon.' : 'This terminal device was already revoked.')
          return true
        }
        default: {
          const mcpPrompt = mcpPromptByName.get(commandName)
          if (mcpPrompt) {
            const values = parseSkillArguments(arg)
            if (values.length > mcpPrompt.arguments.length) throw new Error(`Usage: /${mcpPrompt.name}${mcpPrompt.argumentHint ? ` ${mcpPrompt.argumentHint}` : ''}`)
            const promptArguments: Record<string, string> = Object.create(null)
            for (let index = 0; index < mcpPrompt.arguments.length; index++) {
              const definition = mcpPrompt.arguments[index]!
              const value = values[index]
              if (value === undefined) {
                if (definition.required) throw new Error(`Missing required MCP prompt argument: ${definition.name}`)
                continue
              }
              promptArguments[definition.name] = value
            }
            const result = await client.getMCPPrompt(mcpPrompt.server, mcpPrompt.promptName, promptArguments)
            await submitPrompt(result.prompt)
            return false
          }
          const skill = skillCommandByName.get(commandName)
          if (skill) {
            const task = arg.trim() || `Apply skill ${skill.id} to the current task and project.`
            await submitPrompt(task, false, skill.id)
            return false
          }
          warn(`Unknown command: /${command}. Use /help.`); return false
        }
      }
    } catch (error) {
      showError(error)
      return false
    }
  }

  editor = new PromptEditor({
    history: snapshot.state.messages.filter(message => message.role === 'user' && typeof message.content === 'string').map(message => message.content as string),
    completions: (value, cursor) => commandCompletionProvider(value, cursor),
    onChange: (value, cursor) => ui?.setInput(value, cursor),
    onMouse: event => { void ui?.handleMouse(event) },
    onScroll: delta => { if (delta <= -100000) ui?.scrollToTop(); else if (delta >= 100000) ui?.scrollToBottom(); else ui?.scroll(delta) },
    onCompletion: state => ui?.setCompletion(state),
    onShortcut: async name => {
      if (name === 'thinking') ui?.openReasoningView()
      else if (name === 'details') ui?.openLatestToolDetails()
    },
    keybinds: cfg.keybinds as any,
    onEscape: () => ui?.interruptActiveTurn() ?? false,
    onOverlayKey: async key => { await ui?.handleInputOverlayKey(key) },
    isOverlayActive: () => Boolean(ui?.isInputOverlayActive()),
    isModalActive: () => Boolean(ui?.isProviderManagerActive() || ui?.isPluginManagerActive() || ui?.isTelegramManagerActive() || ui?.isPermissionActive() || ui?.isQuestionActive() || ui?.isInspectorActive()),
    onReadStateChange: active => ui?.setEditorReading(active),
  })

  await syncSnapshot(false)
  const running = await client.getSessionStatus(session.id)
  if (running.running) startTurn()
  await syncInteractions()
  startEventPump(session.id, snapshot.sequence)

  try {
    if (interactive) {
      while (!closed) {
        const result = await editor.read()
        if (result.type === 'exit') break
        if (result.type === 'cancel') continue
        if (await dispatchInput(result.value)) break
      }
    } else {
      const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
      try {
        for await (const line of lines) {
          if (closed) break
          if (await dispatchInput(line)) break
        }
      } finally { lines.close() }
    }
  } finally {
    closed = true
    streamAbort?.abort()
    interactionControllers.forEach(controller => controller.abort(new Error('Terminal client closed')))
    interactionControllers.clear()
    endTurn()
    ui?.leave(session.id)
  }
}

async function canonicalPath(value: string): Promise<string> {
  const absolute = path.resolve(value)
  try {
    const fs = await import('node:fs/promises') as unknown as { realpath: (value: string) => Promise<string> }
    return await fs.realpath(absolute)
  } catch {
    return absolute
  }
}
