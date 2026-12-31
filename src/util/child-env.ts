/**
 * Scrubs daemon-only secrets (such as Telegram Bot API tokens and webhook secrets)
 * before spawning shell, task, tool, or plugin child processes.
 */

export const DAEMON_ONLY_ENV_KEYS: ReadonlySet<string> = new Set([
  'TERMAGENT_TELEGRAM_BOT_TOKEN',
  'TELEGRAM_BOT_TOKEN',
  'TERMAGENT_TELEGRAM_WEBHOOK_SECRET',
  'TELEGRAM_WEBHOOK_SECRET',
])

const DAEMON_ONLY_ENV_RE = /^(?:TERMAGENT_)?TELEGRAM_.*(?:TOKEN|SECRET)$/i

export function isDaemonOnlyEnvKey(key: string): boolean {
  return DAEMON_ONLY_ENV_KEYS.has(key) || DAEMON_ONLY_ENV_RE.test(key)
}

export function sanitizeDaemonChildEnv(
  source: Record<string, string | undefined> = process.env,
  overrides?: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const clean: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(source)) {
    if (isDaemonOnlyEnvKey(key)) continue
    clean[key] = value
  }
  if (overrides) {
    for (const [key, value] of Object.entries(overrides)) {
      if (isDaemonOnlyEnvKey(key)) continue
      clean[key] = value
    }
  }
  return clean
}
