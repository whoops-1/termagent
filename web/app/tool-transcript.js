const MAX_LIVE_TOOL_CALLS = 128;
const MAX_LIVE_TRANSCRIPT_BLOCKS = 256;
const MAX_TOOL_OUTPUT_CHARS = 24_000;
const MAX_TOOL_ARGUMENT_CHARS = 12_000;
const TERMINAL_TOOL_STATES = new Set(['completed', 'error', 'interrupted']);

function safeJson(value, fallback = '{}') {
  try {
    const result = JSON.stringify(value);
    return typeof result === 'string' ? result : fallback;
  } catch {
    return fallback;
  }
}

function normalizeArguments(payload) {
  if (typeof payload.argumentsRaw === 'string' && payload.argumentsRaw.length) {
    return { raw: payload.argumentsRaw, parsed: payload.parsedArguments ?? payload.arguments ?? payload.argumentsRaw, provided: true };
  }
  const value = payload.parsedArguments ?? payload.arguments ?? payload.args ?? {};
  const provided = payload.parsedArguments !== undefined || payload.arguments !== undefined || payload.args !== undefined;
  return { raw: typeof value === 'string' ? value : safeJson(value), parsed: value, provided };
}

function normalizeState(value, fallback = 'running') {
  return ['pending', 'running', 'completed', 'error', 'interrupted'].includes(String(value))
    ? String(value)
    : fallback;
}

/**
 * Merge a foreground prompt frame, live runtime event, or durable tool.call
 * record into the browser's bounded presentation projection. SessionStore
 * remains authoritative; this map exists only to keep the transcript live
 * while snapshots and durable message projections catch up.
 */
export function upsertLiveToolCall(current, payload, options = {}) {
  if (!payload || typeof payload !== 'object') return current instanceof Map ? current : new Map();
  const id = String(payload.callId ?? payload.id ?? '').trim();
  if (!id) return current instanceof Map ? current : new Map();

  const previous = current instanceof Map ? current : new Map();
  const existing = previous.get(id);
  const args = normalizeArguments(payload);
  const metadata = payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : {};
  const lifecycle = metadata.toolLifecycle && typeof metadata.toolLifecycle === 'object' ? metadata.toolLifecycle : {};
  const incomingState = normalizeState(options.state ?? payload.state ?? lifecycle.state, 'running');
  const state = existing && TERMINAL_TOOL_STATES.has(existing.state) && !TERMINAL_TOOL_STATES.has(incomingState)
    ? existing.state
    : incomingState;
  const outputValue = options.output ?? payload.output ?? lifecycle.output;
  const output = outputValue === undefined || outputValue === null
    ? existing?.output
    : String(outputValue).slice(0, MAX_TOOL_OUTPUT_CHARS);
  const errorValue = options.error ?? payload.error ?? lifecycle.error;
  const error = errorValue === undefined || errorValue === null ? existing?.error : String(errorValue).slice(0, 2_000);
  const name = String(payload.name ?? payload.tool ?? existing?.name ?? 'Tool');
  const nextRecord = {
    id,
    name,
    argumentsRaw: args.provided ? String(args.raw).slice(0, MAX_TOOL_ARGUMENT_CHARS) : (existing?.argumentsRaw || '{}'),
    state,
    outcome: options.outcome ?? payload.outcome ?? lifecycle.outcome ?? existing?.outcome,
    output,
    error,
    description: String(payload.description ?? existing?.description ?? ''),
    metadata: payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : existing?.metadata,
    startedAt: Number(payload.startedAt ?? payload.started_at ?? existing?.startedAt ?? options.now ?? Date.now()),
    endedAt: Number(payload.endedAt ?? payload.ended_at ?? existing?.endedAt ?? 0) || undefined,
    durationMs: Number(payload.durationMs ?? lifecycle.durationMs ?? existing?.durationMs ?? 0) || undefined,
    updatedAt: Number(options.now ?? Date.now()),
  };

  const next = new Map(previous);
  next.delete(id);
  next.set(id, nextRecord);
  while (next.size > MAX_LIVE_TOOL_CALLS) {
    // Never evict the record being merged. A terminal update for a newly
    // observed call must remain visible even when the map is at capacity.
    const oldestTerminal = [...next.entries()].find(([key, item]) => key !== id && TERMINAL_TOOL_STATES.has(item.state));
    const oldestOther = [...next.keys()].find(key => key !== id);
    const evict = oldestTerminal?.[0] ?? oldestOther;
    if (evict === undefined) break;
    next.delete(evict);
  }
  return next;
}

export function projectTransientToolCalls(messages, liveCalls) {
  const persisted = new Set();
  for (const message of Array.isArray(messages) ? messages : []) {
    if (message?.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
    for (const call of message.tool_calls) {
      const id = String(call?.id ?? call?.callId ?? '').trim();
      if (id) persisted.add(id);
    }
  }
  const result = [];
  if (!(liveCalls instanceof Map)) return result;
  for (const record of liveCalls.values()) {
    if (!record?.id || persisted.has(String(record.id))) continue;
    result.push(record);
  }
  return result;
}

/**
 * Append streamed assistant content to the live transcript in arrival order.
 * Consecutive deltas of the same kind share one block; tool blocks form hard
 * boundaries, so text before and after a tool can never be reordered around it.
 */
export function appendLiveTranscriptDelta(blocks, type, delta, streamId = '') {
  if (type !== 'text' && type !== 'reasoning') return Array.isArray(blocks) ? blocks : [];
  const content = String(delta ?? '');
  if (!content) return Array.isArray(blocks) ? blocks : [];
  const previous = Array.isArray(blocks) ? blocks : [];
  const normalizedStreamId = String(streamId || '');
  const last = previous.at(-1);
  const next = [...previous];
  if (last?.type === type && String(last.streamId || '') === normalizedStreamId) {
    next[next.length - 1] = {
      ...last,
      content: `${String(last.content || '')}${content}`.slice(-32_000),
    };
  } else {
    next.push({ type, content: content.slice(-32_000), streamId: normalizedStreamId });
  }
  return next.length > MAX_LIVE_TRANSCRIPT_BLOCKS
    ? next.slice(-MAX_LIVE_TRANSCRIPT_BLOCKS)
    : next;
}

/**
 * Insert a tool at its original point in the live transcript. Lifecycle
 * updates only change the record in liveToolCalls; they never move this block.
 */
export function upsertLiveTranscriptToolBlock(blocks, callId, timestamp = Date.now()) {
  const id = String(callId ?? '').trim();
  const previous = Array.isArray(blocks) ? blocks : [];
  if (!id || previous.some(block => block?.type === 'tool' && String(block.callId) === id)) return previous;
  const next = [...previous, { type: 'tool', callId: id, timestamp: Number(timestamp) || Date.now() }];
  return next.length > MAX_LIVE_TRANSCRIPT_BLOCKS
    ? next.slice(-MAX_LIVE_TRANSCRIPT_BLOCKS)
    : next;
}

/**
 * Remove live blocks already represented by the canonical snapshot. Assistant
 * messages are appended before their tools execute, so this also makes the
 * snapshot take over without duplicating the streamed text/tool group.
 */
/**
 * Split the canonical transcript at the latest user message. While a prompt is
 * actively streaming, live text/tool blocks belong immediately after that user
 * turn, not after every partially projected assistant snapshot in the history.
 */
export function planLiveTranscriptPlacement(messages, pendingPrompt = '', liveTurn = false) {
  const list = Array.isArray(messages) ? messages : [];
  const pending = String(pendingPrompt || '').trim();
  const pendingIsPersisted = Boolean(pending && list.some(message => message?.role === 'user' && String(message.content || '').trim() === pending));
  if (pending && !pendingIsPersisted) {
    // A prompt that has not reached the durable snapshot belongs after the
    // complete existing transcript, never before the previous user turn.
    return { before: list, after: [], pendingPrompt: pending, pendingAfterCanonical: true, liveAfterCanonical: Boolean(liveTurn), latestUserIndex: -1 };
  }
  const split = splitTranscriptAtLatestUser(list);
  return { ...split, pendingPrompt: '', pendingAfterCanonical: false, liveAfterCanonical: false };
}

export function splitTranscriptAtLatestUser(messages) {
  const list = Array.isArray(messages) ? messages : [];
  let latestUserIndex = -1;
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (list[index]?.role === 'user') {
      latestUserIndex = index;
      break;
    }
  }
  if (latestUserIndex < 0) {
    return { before: list, after: [], latestUserIndex: -1 };
  }
  return {
    before: list.slice(0, latestUserIndex + 1),
    after: list.slice(latestUserIndex + 1),
    latestUserIndex,
  };
}

export function projectTransientTranscriptBlocks(messages, blocks, { preservePersistedTools = false } = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const recentUser = list.reduce((index, message, current) => message?.role === 'user' ? current : index, -1);
  const currentTurn = list.slice(Math.max(0, recentUser));
  const assistantText = currentTurn
    .filter(message => message?.role === 'assistant')
    .map(message => String(message.content ?? ''))
    .filter(Boolean);
  const assistantReasoning = currentTurn
    .filter(message => message?.role === 'assistant')
    .map(message => String(message.reasoning ?? ''))
    .filter(Boolean);
  const persistedCalls = new Set();
  for (const message of list) {
    if (message?.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue;
    for (const call of message.tool_calls) {
      const id = String(call?.id ?? call?.callId ?? '').trim();
      if (id) persistedCalls.add(id);
    }
  }
  const result = [];
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (block?.type === 'tool') {
      if (preservePersistedTools || !persistedCalls.has(String(block.callId ?? ''))) result.push(block);
      continue;
    }
    const content = String(block?.content ?? '');
    if (!content) continue;
    const canonical = block.type === 'text' ? assistantText : block.type === 'reasoning' ? assistantReasoning : [];
    const coveringSnapshot = canonical.find(text => text.includes(content));
    if (coveringSnapshot) {
      if (preservePersistedTools) {
        // Keep canonical completion content at the live block's original
        // timeline slot. This prevents a snapshot refresh from moving text
        // ahead of a tool card that occurred earlier in the same stream.
        result.push({ ...block, content: coveringSnapshot });
      }
      continue;
    }
    // During an active run, retain the full ordered stream block if the
    // snapshot only contains a prefix. The renderer suppresses that partial
    // canonical text in favor of the complete live block at its true position.
    if (preservePersistedTools) {
      result.push(block);
      continue;
    }
    // A partial snapshot may contain only the leading portion of a live block.
    // Keep just the unpersisted suffix, preserving its original timeline slot.
    const prefix = canonical.find(text => content.startsWith(text) && text.length > 0);
    if (prefix) {
      const remaining = content.slice(prefix.length);
      if (remaining) result.push({ ...block, content: remaining });
      continue;
    }
    result.push(block);
  }
  return result;
}

export function toolCallVisualStatus(record, hasOutput = false, fallbackRunning = false) {
  const state = String(record?.state ?? '');
  if (state === 'error' || state === 'interrupted' || /failed|error/.test(String(record?.kind ?? ''))) return 'error';
  if (state === 'pending' || state === 'running') return 'running';
  if (state === 'completed' || hasOutput) return 'done';
  return fallbackRunning ? 'running' : 'done';
}

/** Toggle a tool disclosure by stable call ID without mutating the prior set. */
export function toggleExpandedTool(expandedTools, callId) {
  const id = String(callId ?? '').trim();
  const next = new Set(expandedTools instanceof Set ? expandedTools : []);
  if (!id) return { expandedTools: next, open: false };
  const open = !next.has(id);
  if (open) next.add(id);
  else next.delete(id);
  return { expandedTools: next, open };
}

export const LIVE_TOOL_CALL_LIMIT = MAX_LIVE_TOOL_CALLS;
export const LIVE_TRANSCRIPT_BLOCK_LIMIT = MAX_LIVE_TRANSCRIPT_BLOCKS;
export const LIVE_TOOL_OUTPUT_LIMIT = MAX_TOOL_OUTPUT_CHARS;
export const LIVE_TOOL_ARGUMENT_LIMIT = MAX_TOOL_ARGUMENT_CHARS;
