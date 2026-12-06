/** Shared project/location and REST endpoint rules for Vertex-native protocols. */

export const GOOGLE_VERTEX_PROJECT_ENV = ['GOOGLE_VERTEX_PROJECT', 'GOOGLE_CLOUD_PROJECT', 'GCP_PROJECT', 'GCLOUD_PROJECT'] as const
export const GOOGLE_VERTEX_LOCATION_ENV = ['GOOGLE_VERTEX_LOCATION', 'GOOGLE_CLOUD_LOCATION', 'VERTEX_LOCATION'] as const

export function resolveGoogleVertexProject(value?: string): string | undefined {
  const explicit = value?.trim()
  if (explicit) return validateGoogleVertexProject(explicit)
  for (const name of GOOGLE_VERTEX_PROJECT_ENV) {
    const candidate = process.env[name]?.trim()
    if (candidate) return validateGoogleVertexProject(candidate)
  }
  return undefined
}

export function resolveGoogleVertexLocation(value?: string): string {
  const explicit = value?.trim()
  if (explicit) return validateGoogleVertexLocation(explicit)
  for (const name of GOOGLE_VERTEX_LOCATION_ENV) {
    const candidate = process.env[name]?.trim()
    if (candidate) return validateGoogleVertexLocation(candidate)
  }
  return 'global'
}

export function validateGoogleVertexProject(value: string): string {
  const project = value.trim()
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)) {
    throw new Error('Google Cloud project ID must be 6–30 characters, start with a lowercase letter, and contain only lowercase letters, digits, or hyphens.')
  }
  return project
}

export function validateGoogleVertexLocation(value: string): string {
  const location = value.trim().toLowerCase()
  if (!/^(?:global|us|eu|[a-z]+(?:-[a-z]+)+\d+)$/.test(location)) {
    throw new Error('Google Vertex location must be global, us, eu, or a valid region such as us-central1 or europe-west4.')
  }
  return location
}

export function googleVertexHost(location: string): string {
  if (location === 'global') return 'aiplatform.googleapis.com'
  if (location === 'eu' || location === 'us') return `aiplatform.${location}.rep.googleapis.com`
  return `${location}-aiplatform.googleapis.com`
}

export function googleVertexRoot(baseUrl: string, location: string): string {
  const url = new URL(baseUrl)
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Google Vertex endpoint must use HTTP or HTTPS.')
  // Provider profile base URLs are host roots. Strip a legacy /v1 or /v1beta1 suffix only.
  url.pathname = url.pathname.replace(/\/(?:v1|v1beta1)\/?$/, '').replace(/\/$/, '')
  if (url.hostname === 'aiplatform.googleapis.com' && location !== 'global') url.hostname = googleVertexHost(location)
  url.search = ''
  url.hash = ''
  return url.toString().replace(/\/$/, '') || `https://${googleVertexHost(location)}`
}

export function googleVertexProjectLocation(config: { vertexProject?: string; vertexLocation?: string; baseUrl: string }) {
  const project = resolveGoogleVertexProject(config.vertexProject)
  const location = resolveGoogleVertexLocation(config.vertexLocation)
  if (!project) throw new Error('Google Vertex requires a project ID. Set it in the provider profile or GOOGLE_CLOUD_PROJECT.')
  const root = googleVertexRoot(config.baseUrl || `https://${googleVertexHost(location)}`, location)
  return { project, location, root }
}

export function googleVertexGeminiModelPath(model: string, action: 'streamGenerateContent' | 'countTokens' = 'streamGenerateContent'): string {
  if (model.startsWith('endpoints/')) return `/${model}:${action}`
  const normalized = model.startsWith('models/') ? model.slice('models/'.length) : model
  return `/publishers/google/models/${encodeURIComponent(normalized)}:${action}`
}

export function googleVertexAnthropicModelPath(model: string, action: 'streamRawPredict' | 'rawPredict' = 'streamRawPredict'): string {
  return `/publishers/anthropic/models/${encodeURIComponent(model)}:${action}`
}
