import { promises as fs, realpathSync } from 'node:fs'
import path from 'node:path'

function resolveCanonical(targetPath: string): string {
  const absolute = path.resolve(targetPath)
  try {
    return realpathSync(absolute)
  } catch {
    // Walk up to the closest existing ancestor so non-existent files under a
    // symlinked directory still resolve to their true physical location.
    const suffix: string[] = []
    let current = absolute
    while (true) {
      const parent = path.dirname(current)
      if (parent === current) return absolute
      suffix.unshift(path.basename(current))
      current = parent
      try {
        return path.join(realpathSync(current), ...suffix)
      } catch {}
    }
  }
}

export async function exists(p: string) {
  try { await fs.access(p); return true } catch { return false }
}
export async function ensureDir(p: string) { await fs.mkdir(p, { recursive: true }) }
export function expandHome(p: string) { return p.startsWith('~/') ? path.join(process.env.HOME || process.cwd(), p.slice(2)) : p }
export function within(root: string, target: string) {
  const resolvedRoot = resolveCanonical(root)
  const resolvedTarget = resolveCanonical(target)
  const prefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep
  return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(prefix)
}
export async function readText(p: string) { return fs.readFile(p, 'utf8') }
export async function writeText(p: string, content: string) { await ensureDir(path.dirname(p)); await fs.writeFile(p, content, 'utf8') }
