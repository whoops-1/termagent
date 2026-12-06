import path from 'node:path'
import { promises as fs } from 'node:fs'
import { createLspDocumentCoordinator, type LspDocumentCoordinator } from './documents.js'
import { loadLspWorkspaceConfiguration, type LspConfigOptions, type LspWorkspaceConfiguration, type LspWorkspaceTrustSnapshot } from './config.js'
import { createLspProcessRecovery } from './lifecycle.js'

export interface WorkspaceLspRuntime {
  documents?: LspDocumentCoordinator
  trust: LspWorkspaceTrustSnapshot
  shutdown(): Promise<void>
}

/**
 * Construct the trusted, workspace-scoped LSP runtime. Server registration is
 * deliberately inert; the manager starts a process only when a matching file
 * is synchronized or a navigation request needs it.
 */
export async function createWorkspaceLspRuntime(workspaceRoot: string, options: LspConfigOptions = {}): Promise<WorkspaceLspRuntime> {
  const canonicalRoot = await fs.realpath(path.resolve(workspaceRoot))
  const recovery = await createLspProcessRecovery(canonicalRoot, { homeDirectory: options.homeDirectory })
  let configuration: LspWorkspaceConfiguration
  try {
    configuration = await loadLspWorkspaceConfiguration(canonicalRoot, options)
  } catch (error) {
    await recovery.close().catch(() => undefined)
    throw error
  }
  // Do not retain executable configuration (commands/env/initialization data)
  // in the public runtime status snapshot or API info projection.
  const { definitions, ...trust } = configuration
  if (!definitions.length) {
    return { trust, shutdown: () => recovery.close() }
  }

  const documents = createLspDocumentCoordinator({
    workspaceRoot: canonicalRoot,
    onProcessStarted: recovery.onProcessStarted,
    onProcessStopped: recovery.onProcessStopped,
  })
  try {
    for (const definition of definitions) documents.registerServer(definition)
  } catch (error) {
    await documents.shutdown().catch(() => undefined)
    await recovery.close().catch(() => undefined)
    throw error
  }
  return {
    documents,
    trust,
    shutdown: async () => {
      let shutdownError: unknown
      try { await documents.shutdown() } catch (error) { shutdownError = error }
      try { await recovery.close() } catch (error) {
        if (shutdownError) throw new AggregateError([shutdownError, error], 'LSP runtime shutdown and recovery journal cleanup both failed')
        throw error
      }
      if (shutdownError) throw shutdownError
    },
  }
}
