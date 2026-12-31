/* Pure render projections for the Web View's inspector and composer panels.
 * The DOM adapter lives in app.js; these functions keep panel state mapping
 * deterministic and independently testable. No dependencies or browser APIs.
 */
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

const checkIcon = '<svg class="i" aria-hidden="true"><use href="#i-check"/></svg>';
const fileIcon = '<svg class="i" aria-hidden="true"><use href="#i-file"/></svg>';
const spinnerIcon = '<svg class="i spin" aria-hidden="true"><use href="#i-spinner"/></svg>';
const cancelIcon = '<svg class="i" aria-hidden="true"><use href="#i-x"/></svg>';

function ago(timestamp, now) {
  const elapsed = Math.max(0, now - Number(timestamp || 0));
  if (elapsed < 45_000) return 'now';
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m ago`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h ago`;
  return `${Math.floor(elapsed / 86_400_000)}d ago`;
}

function compactPath(value) {
  const text = String(value || '').replace(/\\/g, '/');
  const parts = text.split('/').filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : text || '—';
}

function compactNumber(value) {
  const number = Number(value || 0);
  if (!Number.isFinite(number) || number <= 0) return '0';
  if (number >= 1_000_000) return `${(number / 1_000_000).toFixed(1).replace(/\.0$/, '')}m`;
  if (number >= 1_000) return `${(number / 1_000).toFixed(number >= 10_000 ? 0 : 1).replace(/\.0$/, '')}k`;
  return Math.round(number).toLocaleString();
}

export function renderPlanMarkup(todos, runState = 'idle') {
  const items = Array.isArray(todos) ? todos : [];
  return {
    paused: runState === 'stopped',
    html: items.map(item => {
      const status = ['pending', 'in_progress', 'done'].includes(item?.status) ? item.status : 'pending';
      const visual = status === 'done' ? 'done' : status === 'in_progress' ? 'current' : 'todo';
      return `<li data-s="${visual}"><span class="pi">${visual === 'done' ? checkIcon : ''}</span><span>${escapeHTML(item?.task || 'Untitled step')}</span></li>`;
    }).join(''),
  };
}

export function renderActivityMarkup(activity, now = Date.now()) {
  const entries = Array.isArray(activity) ? activity.slice(0, 40).reverse() : [];
  return entries.map(item => {
    const state = item?.s === 'running' ? 'running' : item?.s === 'error' ? 'error' : item?.s === 'warn' || item?.s === 'stopped' ? 'warn' : 'done';
    return `<li><span class="dot" data-s="${state}"></span><div><strong>${escapeHTML(item?.title || 'Activity')}</strong><small>${escapeHTML(item?.sub || '')}</small></div><time>${ago(item?.at, now)}</time></li>`;
  }).join('');
}

function toolCallIds(messages, toolLifecycle, liveToolCalls) {
  const ids = new Set();
  for (const message of Array.isArray(messages) ? messages : []) {
    for (const call of Array.isArray(message?.tool_calls) ? message.tool_calls : []) {
      const id = call?.id ?? call?.callId;
      if (id !== undefined && id !== null && String(id)) ids.add(String(id));
    }
    if (message?.role === 'tool' && message.tool_call_id) ids.add(String(message.tool_call_id));
  }
  for (const collection of [toolLifecycle, liveToolCalls]) {
    if (collection instanceof Map) for (const id of collection.keys()) if (id !== undefined && id !== null && String(id)) ids.add(String(id));
  }
  return ids;
}

export function deriveEvidence({ messages, toolLifecycle, liveToolCalls, tasks, cwd, cursor, context } = {}) {
  const activeTasks = (Array.isArray(tasks) ? tasks : []).filter(task => ['queued', 'running', 'executing'].includes(task?.status)).length;
  const tokens = Number(context?.tokens || 0);
  const limit = Number(context?.limit || 0);
  const percent = limit > 0 ? Math.min(100, Math.round(tokens / limit * 100)) : null;
  return {
    toolCalls: toolCallIds(messages, toolLifecycle, liveToolCalls).size,
    workspace: compactPath(cwd),
    tasks: activeTasks ? `${activeTasks} active` : 'None active',
    sequence: `seq ${Math.max(0, Number(cursor || 0))}`,
    context: limit > 0 ? `${compactNumber(tokens)} / ${compactNumber(limit)}${percent === null ? '' : ` · ${percent}%`}` : '—',
  };
}

export function renderQueueMarkup(queue) {
  const active = (Array.isArray(queue) ? queue : [])
    .filter(item => item && (item.status === 'queued' || item.status === 'executing'))
    .slice()
    .sort((a, b) => Number(a.position || 0) - Number(b.position || 0) || Number(a.createdAt || 0) - Number(b.createdAt || 0));
  if (!active.length) return '';
  const executing = active.find(item => item.status === 'executing');
  const queued = active.filter(item => item.status === 'queued');
  const primary = queued[0] || executing;
  const queuedCount = queued.length;
  const more = Math.max(0, active.length - 1);
  const statusLabel = primary.status === 'executing' ? 'Running' : 'Queued';
  const action = primary.status === 'queued'
    ? `<button class="icon-btn" type="button" data-action="cancel-queue" data-queue-id="${escapeHTML(primary.id)}" aria-label="Remove queued prompt">${cancelIcon}</button>`
    : `<span class="q-running" aria-label="Prompt is executing">${spinnerIcon}</span>`;
  return `<span class="q-label">${statusLabel}</span><span class="q-text" title="${escapeHTML(primary.content || '')}">${escapeHTML(primary.content || '')}</span>${more ? `<span class="q-more">+${more}</span>` : ''}${queuedCount > 1 ? `<span class="q-more">${queuedCount} queued</span>` : ''}${action}`;
}

export function renderFilesView(diff, readFiles) {
  const files = Array.isArray(diff?.files) ? diff.files : [];
  const readEntries = readFiles instanceof Map ? [...readFiles.values()] : [];
  readEntries.sort((a, b) => Number(b?.time || 0) - Number(a?.time || 0));

  let changedHtml = files.map(file => {
    const path = String(file?.path || 'Unknown file');
    const additions = Math.max(0, Number(file?.additions || 0));
    const deletions = Math.max(0, Number(file?.deletions || 0));
    const detail = file?.binary ? 'Binary' : `+${additions} / −${deletions}`;
    return `<li title="${escapeHTML(path)}">${fileIcon}<span class="fpath">${escapeHTML(path)}</span><span class="tag">${detail}</span></li>`;
  }).join('');

  const changedFallback = !files.length ? readEntries.filter(f => f?.status === 'Changed') : [];
  if (!changedHtml && changedFallback.length) {
    changedHtml = changedFallback.map(file => {
      const path = String(file?.path || 'Unknown file');
      return `<li title="${escapeHTML(path)}">${fileIcon}<span class="fpath">${escapeHTML(path)}</span><span class="tag" data-k="live">Modified</span></li>`;
    }).join('');
  }

  const readHtml = readEntries.slice(0, 80).map(file => {
    const path = String(file?.path || 'Unknown file');
    const status = file?.status === 'Changed' ? 'Changed' : 'Read';
    return `<li title="${escapeHTML(path)}">${fileIcon}<span class="fpath">${escapeHTML(path)}</span><span class="tag" data-k="${status === 'Changed' ? 'live' : 'read'}">${status}</span></li>`;
  }).join('');
  const rawDiff = String(diff?.text || '');
  const hasDiff = files.length > 0 || changedFallback.length > 0 || (rawDiff && rawDiff !== 'No changes.');
  return {
    changedHtml,
    readHtml: readHtml || '<li><span class="empty">No file activity recorded yet.</span></li>',
    hasChanges: Boolean(hasDiff),
    diffText: (files.length > 0 || (rawDiff && rawDiff !== 'No changes.')) ? rawDiff : '',
  };
}
