/**
 * Reconcile interaction cards from durable events and snapshots. Durable
 * events may arrive before an overlapping snapshot request completes; the
 * sequence-tagged overrides prevent that older snapshot from resurrecting a
 * permission card that has already been resolved.
 */
export function projectInteractionEvent(event) {
  if (!event || typeof event !== 'object') return undefined;
  const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
  const requestId = String(payload.requestId || '').trim();
  if (!requestId) return undefined;
  const sequence = Number.isSafeInteger(Number(event.sequence)) ? Number(event.sequence) : 0;
  if (event.kind === 'session.permission.asked') {
    return {
      requestId,
      sequence,
      request: {
        kind: 'permission', requestId, sessionId: String(event.sessionId || payload.sessionID || ''),
        revision: Math.max(1, Number(payload.revision || 1)), status: 'pending',
        tool: String(payload.tool || ''), ...(typeof payload.toolCallId === 'string' ? { toolCallId: payload.toolCallId } : {}),
        action: String(payload.action || ''), resources: Array.isArray(payload.resources) ? payload.resources.map(String) : [],
        ...(typeof payload.originSessionId === 'string' ? { originSessionId: payload.originSessionId } : {}),
        ...(typeof payload.taskId === 'string' ? { taskId: payload.taskId } : {}),
        ...(typeof payload.specialistRole === 'string' ? { specialistRole: payload.specialistRole } : {}),
        createdAt: Number(payload.createdAt || event.timestamp || Date.now()),
      },
    };
  }
  if (event.kind === 'session.question.asked') {
    const questions = Array.isArray(payload.questions) ? payload.questions.map((question, index) => ({
      id: String(question?.id || `q_${index + 1}`), question: String(question?.question || ''),
      ...(Array.isArray(question?.options) ? { options: question.options.map(option => ({ label: String(option?.label || ''), ...(option?.description === undefined ? {} : { description: String(option.description) }) })).filter(option => option.label) } : {}),
      ...(question?.multiple !== undefined || question?.multi !== undefined ? { multi: Boolean(question.multiple ?? question.multi) } : {}),
      ...(question?.custom !== undefined ? { custom: Boolean(question.custom) } : {}),
    })) : [];
    return { requestId, sequence, request: {
      kind: 'question', requestId, sessionId: String(event.sessionId || payload.sessionID || ''),
      revision: Math.max(1, Number(payload.revision || 1)), status: 'pending', questions,
      createdAt: Number(payload.createdAt || event.timestamp || Date.now()),
    } };
  }
  if (event.kind === 'session.permission.resolved' || event.kind === 'session.question.resolved') {
    return { requestId, sequence, request: null };
  }
  return undefined;
}

export function mergePendingInteractions(snapshotItems, snapshotSequence, overrides = new Map(), resolvingIds = new Set()) {
  const next = new Map();
  for (const item of Array.isArray(snapshotItems) ? snapshotItems : []) {
    if (item?.requestId && item.status === 'pending') next.set(String(item.requestId), item);
  }
  const sequence = Number(snapshotSequence || 0);
  for (const [id, override] of overrides instanceof Map ? overrides : []) {
    if (Number(override?.sequence || 0) > sequence) {
      if (override.request) next.set(id, override.request);
      else next.delete(id);
    } else {
      overrides.delete(id);
    }
  }
  for (const id of resolvingIds instanceof Set ? resolvingIds : []) next.delete(id);
  return [...next.values()];
}

