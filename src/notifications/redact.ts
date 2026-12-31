/**
 * Secret and sensitive-output redaction for outbound notifications.
 * Runs at the outbox boundary BEFORE persistence or external delivery.
 */

const SECRET_REDACTION_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi, '[REDACTED_PRIVATE_KEY]'],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}\b/gi, '$1[REDACTED]'],
  [/\b(Basic\s+)[A-Za-z0-9+/=]{8,}\b/gi, '$1[REDACTED]'],
  [/\bsk-(?:proj-|live-|ant-)?[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]'],
  [/\b(?:pk|rk|ak|gsk|xai|nvapi|hf|ghp|gho|ghu|ghs|ghr|github_pat|cfut)_[A-Za-z0-9_-]{8,}\b/gi, '[REDACTED]'],
  [/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[REDACTED]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED]'],
  [/\bxox[baprs]-[0-9A-Za-z-]{12,}\b/g, '[REDACTED]'],
  [/\b\d{8,11}:[A-Za-z0-9_-]{30,}\b/g, '[REDACTED_BOT_TOKEN]'],
  [/([?&](?:key|api_key|apikey|token|access_token|secret|sig|signature)=)[^&\s]+/gi, '$1[REDACTED]'],
  [/\b([A-Z0-9_]*(?:API_KEY|TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_KEY)\s*[=:]\s*)[^\s'"]+/gi, '$1[REDACTED]'],
]

export function redactNotificationText(raw: string, maxLength = 500): string {
  let text = String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ')
  for (const [pattern, replacement] of SECRET_REDACTION_RULES) {
    text = text.replace(pattern, replacement)
  }
  text = text.replace(/[ \t]+/g, ' ').trim()
  if (text.length > maxLength) {
    return `${text.slice(0, Math.max(16, maxLength - 1))}…`
  }
  return text
}
