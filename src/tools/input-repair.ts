type JSONSchema = Record<string, any>

const MAX_REPAIR_DEPTH = 6
const REMOVED = Symbol('removed')

// Matches safe aliases models frequently emit across harnesses. Only used when
// no tool with the called name is already registered.
const TOOL_ALIASES = new Map<string, string>([
  ['Bash', 'bash'],
  ['shell', 'bash'],
  ['Shell', 'bash'],
])

export interface ToolInputRepairOptions {
  /** Drop unknown properties when `additionalProperties: false` and all required fields exist. Defaults to false in ToolRegistry so security-strict tools (e.g. notify_owner rejecting recipient args) keep rejecting unknown keys. */
  stripUnknown?: boolean
}

export interface ToolInputRepairResult {
  value: unknown
  changed: boolean
}

type Node =
  | { readonly kind: 'none' }
  | { readonly kind: 'ref'; readonly defs: '$defs' | 'definitions'; readonly name: string }
  | { readonly kind: 'types'; readonly types: ReadonlySet<unknown>; readonly narrowed: JSONSchema }
  | { readonly kind: 'union'; readonly types: ReadonlySet<unknown>; readonly candidate: JSONSchema }
  | { readonly kind: 'number'; readonly integer: boolean }
  | { readonly kind: 'boolean' }
  | {
      readonly kind: 'object'
      readonly fields: ReadonlyMap<string, Field>
      readonly required: ReadonlyArray<string>
      readonly closed: boolean
      readonly extra: JSONSchema | undefined
    }
  | {
      readonly kind: 'array'
      readonly tuple: ReadonlyArray<JSONSchema | undefined> | undefined
      readonly rest: JSONSchema | undefined
      readonly wrap: JSONSchema | undefined
    }

type Field = {
  readonly schema: JSONSchema | undefined
  readonly dropsNull: boolean
  readonly dropsEmpty: boolean
}

const NODE_CACHE = new WeakMap<JSONSchema, Node>()

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function tryParseJson(value: string): unknown {
  const trimmed = value.trim()
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return undefined
  }
}

export function resolveToolAlias(name: string, hasTool: (candidate: string) => boolean): { name: string; aliased: boolean } {
  if (hasTool(name)) return { name, aliased: false }
  const alias = TOOL_ALIASES.get(name)
  if (alias && hasTool(alias)) return { name: alias, aliased: true }
  return { name, aliased: false }
}

function compile(schema: JSONSchema): Node {
  const raw = schema as Record<string, unknown>
  if (typeof raw.$ref === 'string') {
    const defs = /^#\/\$defs\/[^/]+$/.test(raw.$ref)
      ? '$defs'
      : /^#\/definitions\/[^/]+$/.test(raw.$ref)
        ? 'definitions'
        : undefined
    if (!defs) return { kind: 'none' }
    const name = raw.$ref
      .slice(raw.$ref.lastIndexOf('/') + 1)
      .replaceAll('~1', '/')
      .replaceAll('~0', '~')
    return { kind: 'ref', defs, name }
  }

  if (Array.isArray(raw.type)) {
    const types = raw.type.filter(type => type !== 'null')
    return types.length === 1
      ? { kind: 'types', types: new Set(raw.type), narrowed: { ...schema, type: types[0] } as JSONSchema }
      : { kind: 'none' }
  }

  if (raw.type === undefined) {
    if (Array.isArray(raw.anyOf) && Array.isArray(raw.oneOf)) return { kind: 'none' }
    const branches: unknown = Array.isArray(raw.anyOf) ? raw.anyOf : raw.oneOf
    if (!Array.isArray(branches) || !branches.every(isRecord)) return { kind: 'none' }
    const candidates = branches.filter(branch => branch.type !== 'null')
    return candidates.length === 1
      ? { kind: 'union', types: new Set(branches.map(branch => branch.type)), candidate: candidates[0] as JSONSchema }
      : { kind: 'none' }
  }

  if (raw.type === 'number' || raw.type === 'integer') {
    return { kind: 'number', integer: raw.type === 'integer' }
  }
  if (raw.type === 'boolean') return { kind: 'boolean' }
  if (raw.type === 'object') return compileObject(schema)
  if (raw.type === 'array') return compileArray(schema)
  return { kind: 'none' }
}

function compileObject(schema: JSONSchema): Node {
  const raw = schema as Record<string, unknown>
  const required = Array.isArray(raw.required) ? raw.required.filter((item): item is string => typeof item === 'string') : []
  const patterned = isRecord(raw.patternProperties)
  const composed = Array.isArray(raw.allOf) || Array.isArray(raw.anyOf) || Array.isArray(raw.oneOf)
  const properties = isRecord(raw.properties) ? raw.properties : {}
  const fields = Object.entries(properties).map(([key, property]) => {
    if (!isRecord(property)) return [key, { schema: undefined, dropsNull: false, dropsEmpty: false }] as const
    // Drop optional null / {} placeholders only on bare single-type properties.
    // Compositions, enums, consts, refs, and nullable flags may accept them.
    const dropsNull =
      !required.includes(key) &&
      typeof property.type === 'string' &&
      property.type !== 'null' &&
      !composed &&
      ['anyOf', 'oneOf', 'allOf', 'enum', 'const', '$ref', 'nullable'].every(keyword => !(keyword in property))
    return [key, { schema: property as JSONSchema, dropsNull, dropsEmpty: dropsNull && property.type !== 'object' }] as const
  })
  return {
    kind: 'object',
    fields: new Map<string, Field>(fields),
    required,
    closed: raw.additionalProperties === false && !patterned && !composed,
    extra: !patterned && isRecord(raw.additionalProperties) ? raw.additionalProperties as JSONSchema : undefined,
  }
}

function compileArray(schema: JSONSchema): Node {
  const raw = schema as Record<string, unknown>
  const tuple = Array.isArray(raw.prefixItems)
    ? raw.prefixItems
    : Array.isArray(raw.items)
      ? raw.items
      : undefined
  const rest: unknown = tuple
    ? Array.isArray(raw.prefixItems)
      ? raw.items
      : raw.additionalItems
    : raw.items
  return {
    kind: 'array',
    tuple: tuple
      ? Array.from(tuple, (member: unknown) => member ?? rest).map(member => (isRecord(member) ? member as JSONSchema : undefined))
      : undefined,
    rest: isRecord(rest) ? rest as JSONSchema : undefined,
    wrap: !tuple && isRecord(raw.items) ? raw.items as JSONSchema : undefined,
  }
}

function nodeFor(schema: JSONSchema): Node {
  const cached = NODE_CACHE.get(schema)
  if (cached) return cached
  const compiled = compile(schema)
  NODE_CACHE.set(schema, compiled)
  return compiled
}

function renameCwdIfNeeded(value: Record<string, unknown>, fields: ReadonlyMap<string, Field>): Record<string, unknown> {
  if (!fields.has('workdir') || fields.has('cwd') && Object.hasOwn(value, 'workdir')) return value
  if (!Object.hasOwn(value, 'cwd') || Object.hasOwn(value, 'workdir')) return value
  const { cwd, ...rest } = value
  return { ...rest, workdir: cwd }
}

function repairNode(
  value: unknown,
  schema: JSONSchema,
  root: JSONSchema,
  depth: number,
  options: ToolInputRepairOptions,
): unknown {
  if (depth > MAX_REPAIR_DEPTH) return value
  const node = nodeFor(schema)

  if (node.kind === 'ref') {
    const definitions = (root as Record<string, unknown>)[node.defs]
    const target = isRecord(definitions) && Object.hasOwn(definitions, node.name) ? definitions[node.name] : undefined
    return isRecord(target) ? repairNode(value, target as JSONSchema, root, depth + 1, options) : value
  }
  if (node.kind === 'types') {
    if ((value === null && node.types.has('null')) || node.types.has(typeof value)) return value
    return repairNode(value, node.narrowed, root, depth + 1, options)
  }
  if (node.kind === 'union') {
    if (value === null || node.types.has(typeof value)) return value
    return repairNode(value, node.candidate, root, depth + 1, options)
  }
  if (node.kind === 'number') {
    if (typeof value !== 'string' || value.trim() === '') return value
    const parsed = Number(value)
    return Number.isFinite(parsed) && (!node.integer || Number.isSafeInteger(parsed)) ? parsed : value
  }
  if (node.kind === 'boolean') {
    return value === 'true' ? true : value === 'false' ? false : value
  }
  if (node.kind === 'object') {
    return repairObject(value, node, root, depth, options)
  }
  if (node.kind === 'array') {
    return repairArray(value, node, root, depth, options)
  }
  return value
}

function repairObject(
  value: unknown,
  node: Extract<Node, { kind: 'object' }>,
  root: JSONSchema,
  depth: number,
  options: ToolInputRepairOptions,
): unknown {
  const rawParsed = typeof value === 'string' ? tryParseJson(value) : value
  if (!isRecord(rawParsed)) return value
  const parsed = renameCwdIfNeeded(rawParsed, node.fields)
  const shouldDropClosed = Boolean(options.stripUnknown) && node.closed && node.required.every(key => Object.hasOwn(parsed, key))

  return Object.keys(parsed).reduce<Record<string, unknown>>((result, key) => {
    const current = parsed[key]
    const field = node.fields.get(key)
    const fieldSchema = field ? field.schema : shouldDropClosed ? undefined : node.extra
    const drop = field
      ? current === null
        ? field.dropsNull
        : field.dropsEmpty && isRecord(current) && Object.keys(current).length === 0
      : shouldDropClosed
    const next = drop ? REMOVED : fieldSchema ? repairNode(current, fieldSchema, root, depth + 1, options) : current
    if (next === current) return result
    const copy = result === parsed ? { ...parsed } : result
    if (next === REMOVED) {
      delete copy[key]
      return copy
    }
    copy[key] = next
    return copy
  }, parsed)
}

function repairArray(
  value: unknown,
  node: Extract<Node, { kind: 'array' }>,
  root: JSONSchema,
  depth: number,
  options: ToolInputRepairOptions,
): unknown {
  const parsed = typeof value === 'string' ? tryParseJson(value) : value
  if (Array.isArray(parsed)) {
    return parsed.reduce<unknown[]>((result, item, index) => {
      const member = node.tuple && index < node.tuple.length ? node.tuple[index] : node.rest
      const next = member ? repairNode(item, member, root, depth + 1, options) : item
      if (next === item) return result
      const copy = result === parsed ? parsed.slice() : result
      copy[index] = next
      return copy
    }, parsed)
  }

  if (!node.wrap) return value
  const repaired = repairNode(value, node.wrap, root, depth + 1, options)
  const type = (node.wrap as Record<string, unknown>).type
  const compatible =
    type === 'object'
      ? isRecord(repaired)
      : type === 'array'
        ? Array.isArray(repaired)
        : type === 'integer'
          ? typeof repaired === 'number' && Number.isSafeInteger(repaired)
          : type === 'number'
            ? typeof repaired === 'number' && Number.isFinite(repaired)
            : (type === 'string' || type === 'boolean') && typeof repaired === type
  return compatible ? [repaired] : value
}

export function repairToolInput(
  value: unknown,
  schema: JSONSchema | undefined,
  options: ToolInputRepairOptions = {},
): ToolInputRepairResult {
  if (!schema || typeof schema !== 'object') return { value, changed: false }
  const repaired = repairNode(value, schema, schema, 0, options)
  return { value: repaired, changed: repaired !== value }
}
