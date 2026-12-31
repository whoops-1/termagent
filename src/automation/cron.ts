import type { ScheduleTrigger } from './types.js'

export const MIN_RECURRING_INTERVAL_MS = 60_000

export interface ParsedCron {
  readonly expression: string
  readonly minutes: ReadonlySet<number>
  readonly hours: ReadonlySet<number>
  readonly daysOfMonth: ReadonlySet<number>
  readonly months: ReadonlySet<number>
  readonly daysOfWeek: ReadonlySet<number>
  readonly domWildcard: boolean
  readonly dowWildcard: boolean
}

function parseCronField(field: string, min: number, max: number, label: string): Set<number> {
  const result = new Set<number>()
  const parts = field.split(',')
  for (const rawPart of parts) {
    const part = rawPart.trim()
    if (!part) throw new Error(`Invalid cron ${label} field: "${field}"`)

    const [rangeSpec, stepSpec] = part.split('/')
    const step = stepSpec !== undefined ? Number(stepSpec) : 1
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step in ${label} field: "${part}"`)
    }

    let start = min
    let end = max
    if (rangeSpec === '*') {
      start = min
      end = max
    } else if (rangeSpec.includes('-')) {
      const [aStr, bStr] = rangeSpec.split('-')
      start = Number(aStr)
      end = Number(bStr)
      if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) {
        throw new Error(`Invalid cron range in ${label} field: "${part}"`)
      }
    } else {
      const single = Number(rangeSpec)
      if (!Number.isInteger(single)) {
        throw new Error(`Invalid cron value in ${label} field: "${part}"`)
      }
      start = single
      end = stepSpec !== undefined ? max : single
    }

    if (start < min || end > max) {
      throw new Error(`Cron ${label} value out of bounds (${min}-${max}): "${part}"`)
    }
    for (let v = start; v <= end; v += step) {
      result.add(v === 7 && label === 'dayOfWeek' ? 0 : v)
    }
  }
  if (result.size === 0) {
    throw new Error(`Empty cron ${label} field: "${field}"`)
  }
  return result
}

/**
 * Parse a standard 5-field cron expression (`minute hour dayOfMonth month dayOfWeek`).
 */
export function parseCronExpression(expression: string): ParsedCron {
  const trimmed = String(expression ?? '').trim()
  const fields = trimmed.split(/\s+/)
  if (fields.length !== 5) {
    throw new Error(`Cron expression must have 5 fields (minute hour dayOfMonth month dayOfWeek): "${expression}"`)
  }
  const [minF, hourF, domF, monF, dowF] = fields
  return {
    expression: trimmed,
    minutes: parseCronField(minF, 0, 59, 'minute'),
    hours: parseCronField(hourF, 0, 23, 'hour'),
    daysOfMonth: parseCronField(domF, 1, 31, 'dayOfMonth'),
    months: parseCronField(monF, 1, 12, 'month'),
    daysOfWeek: parseCronField(dowF, 0, 7, 'dayOfWeek'),
    domWildcard: domF === '*',
    dowWildcard: dowF === '*',
  }
}

export function assertValidTimezone(timezone: string): string {
  const tz = String(timezone ?? '').trim() || 'UTC'
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date(0))
    return tz
  } catch {
    throw new Error(`Invalid IANA timezone: "${timezone}"`)
  }
}

const WEEKDAY_MAP: Readonly<Record<string, number>> = Object.freeze({
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
})

interface ZonedParts {
  readonly year: number
  readonly month: number
  readonly day: number
  readonly hour: number
  readonly minute: number
  readonly weekday: number
}

function getZonedParts(utcMs: number, formatter: Intl.DateTimeFormat): ZonedParts {
  const parts = formatter.formatToParts(new Date(utcMs))
  let year = 0
  let month = 0
  let day = 0
  let hour = 0
  let minute = 0
  let weekday = 0
  for (const p of parts) {
    if (p.type === 'year') year = Number(p.value)
    else if (p.type === 'month') month = Number(p.value)
    else if (p.type === 'day') day = Number(p.value)
    else if (p.type === 'hour') hour = Number(p.value) % 24
    else if (p.type === 'minute') minute = Number(p.value)
    else if (p.type === 'weekday') weekday = WEEKDAY_MAP[p.value] ?? 0
  }
  return { year, month, day, hour, minute, weekday }
}

function cronMatchesParts(cron: ParsedCron, parts: ZonedParts): boolean {
  if (!cron.months.has(parts.month)) return false
  if (!cron.hours.has(parts.hour)) return false
  if (!cron.minutes.has(parts.minute)) return false

  const domMatch = cron.daysOfMonth.has(parts.day)
  const dowMatch = cron.daysOfWeek.has(parts.weekday)
  if (!cron.domWildcard && !cron.dowWildcard) {
    return domMatch || dowMatch
  }
  return domMatch && dowMatch
}

/**
 * Compute the next UTC epoch timestamp strictly after `afterMs` for a schedule trigger,
 * respecting IANA timezones and skipping missed downtime slots without duplicate firing.
 */
export function computeNextRunAt(
  trigger: ScheduleTrigger,
  timezone: string,
  afterMs: number,
): number | undefined {
  const tz = assertValidTimezone(timezone)

  if (trigger.kind === 'at') {
    return trigger.atMs > afterMs ? trigger.atMs : undefined
  }

  if (trigger.kind === 'every') {
    if (!Number.isFinite(trigger.intervalMs) || trigger.intervalMs < MIN_RECURRING_INTERVAL_MS) {
      throw new Error(`Recurring interval must be at least ${MIN_RECURRING_INTERVAL_MS}ms`)
    }
    return afterMs + Math.floor(trigger.intervalMs)
  }

  const cron = parseCronExpression(trigger.expression)
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
    hourCycle: 'h23',
  })

  // Start at the next whole minute strictly after afterMs
  let cursor = Math.floor(afterMs / 60_000) * 60_000 + 60_000
  const maxLimit = cursor + 366 * 24 * 60 * 60_000

  while (cursor <= maxLimit) {
    const parts = getZonedParts(cursor, formatter)
    if (!cron.months.has(parts.month)) {
      cursor += 24 * 60 * 60_000
      cursor = Math.floor(cursor / 60_000) * 60_000
      continue
    }
    const domMatch = cron.daysOfMonth.has(parts.day)
    const dowMatch = cron.daysOfWeek.has(parts.weekday)
    const dayMatches = (!cron.domWildcard && !cron.dowWildcard)
      ? (domMatch || dowMatch)
      : (domMatch && dowMatch)
    if (!dayMatches) {
      // Advance by 1 hour when day doesn't match so we catch midnight cleanly in any timezone
      cursor += 60 * 60_000
      continue
    }
    if (!cron.hours.has(parts.hour)) {
      cursor += (60 - parts.minute) * 60_000
      continue
    }
    if (cronMatchesParts(cron, parts)) {
      return cursor
    }
    cursor += 60_000
  }

  return undefined
}
