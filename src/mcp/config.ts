import path from 'node:path'
import crypto from 'node:crypto'
import { promises as fs } from 'node:fs'
import { exists } from '../util/fs.js'
import type { MCPServer } from '../config/config.js'

function validServerName(name: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(name)
}

function validateOAuthUrl(value: unknown, field: string, options: { localHttp?: boolean; requirePath?: boolean } = {}): void {
  if (value === undefined) return
  if (typeof value !== 'string' || !value.trim() || value.length > 4_096) throw new Error(`MCP OAuth ${field} must be a valid URL`)
  let url: URL
  try { url = new URL(value) } catch { throw new Error(`MCP OAuth ${field} must be a valid URL`) }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase())
  if ((url.protocol !== 'https:' && !(options.localHttp && local && url.protocol === 'http:')) || url.username || url.password || url.hash) {
    throw new Error(`MCP OAuth ${field} must use HTTPS or an allowed localhost HTTP URL without credentials or a fragment`)
  }
  if (options.requirePath && (url.pathname === '/' || !url.pathname)) throw new Error(`MCP OAuth ${field} must include a path`)
}

function validateOAuthConfig(name: string, value: unknown): MCPServer['oauth'] {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`MCP server "${name}" oauth must be an object`)
  const oauth = value as Record<string, unknown>
  for (const secretField of ['clientSecret', 'accessToken', 'refreshToken', 'token', 'authorization']) {
    if (secretField in oauth) throw new Error(`MCP server "${name}" oauth cannot store ${secretField}; credentials belong in TermAgent's credential store`)
  }
  for (const field of ['clientId', 'credentialRef']) {
    const item = oauth[field]
    if (item !== undefined && (typeof item !== 'string' || !item.trim() || item.length > 2_048 || /[\u0000-\u001f\u007f]/.test(item))) {
      throw new Error(`MCP server "${name}" oauth.${field} is invalid`)
    }
  }
  if (oauth.credentialRef !== undefined && !/^cred_[a-f0-9]{32}$/i.test(String(oauth.credentialRef))) throw new Error(`MCP server "${name}" oauth.credentialRef is invalid`)
  validateOAuthUrl(oauth.clientMetadataUrl, 'clientMetadataUrl', { requirePath: true })
  validateOAuthUrl(oauth.authorizationServer, 'authorizationServer')
  validateOAuthUrl(oauth.authorizationUrl, 'authorizationUrl')
  validateOAuthUrl(oauth.tokenUrl, 'tokenUrl')
  validateOAuthUrl(oauth.resourceMetadataUrl, 'resourceMetadataUrl', { localHttp: true })
  validateOAuthUrl(oauth.resource, 'resource', { localHttp: true })
  validateOAuthUrl(oauth.redirectUri, 'redirectUri', { localHttp: true })
  if (oauth.scopes !== undefined && (!Array.isArray(oauth.scopes) || oauth.scopes.length > 128 || oauth.scopes.some(item => typeof item !== 'string' || !item.trim() || item.length > 256 || /[\u0000-\u001f\u007f]/.test(item)))) {
    throw new Error(`MCP server "${name}" oauth.scopes must contain at most 128 non-empty strings`)
  }
  return {
    ...(typeof oauth.clientId === 'string' ? { clientId: oauth.clientId } : {}),
    ...(typeof oauth.clientMetadataUrl === 'string' ? { clientMetadataUrl: oauth.clientMetadataUrl } : {}),
    ...(typeof oauth.authorizationServer === 'string' ? { authorizationServer: oauth.authorizationServer } : {}),
    ...(typeof oauth.authorizationUrl === 'string' ? { authorizationUrl: oauth.authorizationUrl } : {}),
    ...(typeof oauth.tokenUrl === 'string' ? { tokenUrl: oauth.tokenUrl } : {}),
    ...(typeof oauth.resourceMetadataUrl === 'string' ? { resourceMetadataUrl: oauth.resourceMetadataUrl } : {}),
    ...(typeof oauth.resource === 'string' ? { resource: oauth.resource } : {}),
    ...(typeof oauth.redirectUri === 'string' ? { redirectUri: oauth.redirectUri } : {}),
    ...(Array.isArray(oauth.scopes) ? { scopes: [...new Set(oauth.scopes as string[])] } : {}),
    ...(typeof oauth.credentialRef === 'string' ? { credentialRef: oauth.credentialRef } : {}),
  }
}

export function validateMCPServerConfig(name: string, config: MCPServer): MCPServer {
  if (!validServerName(name)) throw new Error('MCP server name must start with a letter and contain only letters, numbers, _ or - (max 48 characters)')
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error(`Invalid MCP server configuration: ${name}`)
  const type = config.type || 'stdio'
  if (!['stdio', 'http', 'remote', 'streamable-http'].includes(type)) throw new Error(`Unsupported MCP transport for ${name}: ${type}`)
  const normalized: MCPServer = { ...config, type }
  if (config.roots !== undefined && typeof config.roots !== 'boolean') throw new Error(`MCP server "${name}" roots must be a boolean`)
  if (type === 'stdio') {
    if (typeof config.command !== 'string' || !config.command.trim()) throw new Error(`MCP server "${name}" requires a command`)
    if (config.args !== undefined && (!Array.isArray(config.args) || config.args.some(item => typeof item !== 'string'))) throw new Error(`MCP server "${name}" args must be strings`)
    if (config.env !== undefined && (!config.env || typeof config.env !== 'object' || Array.isArray(config.env) || Object.values(config.env).some(item => typeof item !== 'string'))) throw new Error(`MCP server "${name}" env must contain string values`)
    if (config.cwd !== undefined && (typeof config.cwd !== 'string' || !config.cwd.trim())) throw new Error(`MCP server "${name}" cwd must be a non-empty path`)
  } else {
    if (typeof config.url !== 'string' || !config.url.trim()) throw new Error(`MCP server "${name}" requires a URL`)
    let url: URL
    try { url = new URL(config.url) } catch { throw new Error(`MCP server "${name}" has an invalid URL`) }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error(`MCP server "${name}" URL must use HTTP(S) without embedded credentials`)
    if (config.headers !== undefined) {
      if (!config.headers || typeof config.headers !== 'object' || Array.isArray(config.headers) || Object.values(config.headers).some(item => typeof item !== 'string')) throw new Error(`MCP server "${name}" headers must contain string values`)
      for (const [headerName, headerValue] of Object.entries(config.headers)) {
        if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(headerName) || /[\r\n]/.test(headerValue)) throw new Error(`MCP server "${name}" contains an invalid HTTP header`)
        if (headerName.toLowerCase() === 'authorization' && config.oauth) throw new Error(`MCP server "${name}" cannot combine a static Authorization header with MCP OAuth credentials`)
        if ([
          'proxy-authorization',
          'content-length', 'host', 'connection', 'transfer-encoding',
          'content-type', 'accept', 'mcp-protocol-version', 'mcp-method',
          'mcp-name', 'mcp-session-id',
        ].includes(headerName.toLowerCase())) throw new Error(`MCP server "${name}" cannot override the ${headerName} HTTP header`)
      }
    }
  }
  normalized.oauth = validateOAuthConfig(name, config.oauth)
  if (normalized.oauth && type === 'stdio') throw new Error(`MCP server \"${name}\" cannot configure OAuth on a stdio transport`)
  for (const [field, value] of Object.entries({ startupTimeoutMs: config.startupTimeoutMs, requestTimeoutMs: config.requestTimeoutMs, toolTimeoutMs: config.toolTimeoutMs })) {
    if (value !== undefined && (!Number.isSafeInteger(value) || Number(value) < 1 || Number(value) > 12 * 60 * 60 * 1000)) throw new Error(`MCP server "${name}" ${field} must be between 1ms and 12 hours`)
  }
  return normalized
}

async function configPath(cwd: string): Promise<string> {
  const candidates = [path.join(cwd, '.termagent', 'config.json'), path.join(process.env.HOME || cwd, '.termagent', 'config.json')]
  for (const candidate of candidates) if (await exists(candidate)) return candidate
  return candidates[0]!
}

async function readConfig(filePath: string): Promise<Record<string, unknown>> {
  if (!await exists(filePath)) return {}
  const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'))
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`Invalid TermAgent config: ${filePath}`)
  return parsed as Record<string, unknown>
}

async function writeConfig(filePath: string, value: Record<string, unknown>): Promise<void> {
  const directory = path.dirname(filePath)
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') await fs.chmod(directory, 0o700)
  const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`
  const handle = await fs.open(temporary, 'wx', 0o600)
  try { await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8'); await handle.sync() }
  finally { await handle.close() }
  try {
    await fs.rename(temporary, filePath)
    if (process.platform !== 'win32') await fs.chmod(filePath, 0o600).catch(() => undefined)
  } catch (error) { await fs.rm(temporary, { force: true }).catch(() => undefined); throw error }
}

export async function saveMCPServer(cwd: string, name: string, config: MCPServer): Promise<void> {
  const normalized = validateMCPServerConfig(name, config)
  if (normalized.pluginId) throw new Error('Plugin-managed MCP servers cannot be saved as user servers')
  const target = await configPath(cwd)
  const raw = await readConfig(target)
  const current = raw.mcp && typeof raw.mcp === 'object' && !Array.isArray(raw.mcp) ? raw.mcp as Record<string, unknown> : {}
  raw.mcp = { ...current, [name]: normalized }
  await writeConfig(target, raw)
}

export async function removeMCPServer(cwd: string, name: string): Promise<boolean> {
  const target = await configPath(cwd)
  const raw = await readConfig(target)
  const current = raw.mcp && typeof raw.mcp === 'object' && !Array.isArray(raw.mcp) ? raw.mcp as Record<string, unknown> : {}
  if (!(name in current)) return false
  const next = { ...current }; delete next[name]
  raw.mcp = next
  await writeConfig(target, raw)
  return true
}

export function isValidMCPServerName(name: string): boolean { return validServerName(name) }
