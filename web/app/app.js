import { TermAgentClient, TermAgentError } from './web-assets/client/client.js';
import { appendLiveTranscriptDelta, projectTransientToolCalls, projectTransientTranscriptBlocks, planLiveTranscriptPlacement, toggleExpandedTool, toolCallVisualStatus, upsertLiveToolCall, upsertLiveTranscriptToolBlock } from './tool-transcript.js';
import { activityLoaderMarkup } from './activity-loaders.js';
import { mergePendingInteractions, projectInteractionEvent } from './interaction-state.js';
import { deriveEvidence, renderActivityMarkup, renderFilesView, renderPlanMarkup, renderQueueMarkup } from './session-panels.js';
import { renderToolDiffMarkup } from './tool-diffs.js';
import { createFrameScheduler } from './live-render-scheduler.js';

/* TermAgent Web View, production browser client.
 * The v4 prototype's layout is preserved. This layer projects the canonical
 * HTTP/SSE protocol; it does not run the agent or create a parallel state store.
 */
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const icon = (name, extra = '') => `<svg class="i ${extra}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const localStore = {
  get(key, fallback) { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch {} },
};
const mobilePointer = matchMedia('(pointer: coarse)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const state = {
  client: null, token: '', info: null, runtimeStatus: null, loadingSession: false,
  sessions: [], sessionTitleById: new Map(), runningById: new Set(),
  activeId: localStore.get('termagent:webview:session', ''),
  meta: null, messages: [], pendingInteractions: [], todos: [], queue: [],
  tasks: [], checkpoints: [], context: null, diff: null,
  subagentPollTimer: null, subagentStreamAbort: null, subagentView: null, subagentRootId: '', subagentTaskId: '', subagentRequestKey: 0,
  deviceCodePollTimer: null, deviceCodeAttemptId: '',
  commandAuthPollTimer: null, commandAuthAttemptId: '',
  cursor: 0, historyEvents: [], activity: [], activityIds: new Set(),
  toolLifecycle: new Map(), liveToolCalls: new Map(), liveBlocks: [], readFiles: new Map(), expandedTools: new Set(),
  interactionOverrides: new Map(), resolvingInteractionIds: new Set(),
  streamAbort: null, wasConnected: false, connectionLost: false, lastHeartbeat: 0,
  streamState: 'connecting', streamProbeAt: 0, streamProbeBusy: false,
  promptStreamActive: false, promptStreamSuppressUntil: 0,
  status: null, pendingPrompt: '', liveStreamId: '',
  promptAttachments: [],
  localRunning: false, runHasState: false, runState: 'idle', runStartedAt: 0,
  runEndedAt: 0, runLabel: 'Working', runPhase: '', runError: '', sheetKind: '', mode: 'Build',
  focus: localStore.get('termagent:webview:focus', '0') === '1',
  theme: localStore.get('termagent:theme', 'dark'),
  refreshTimer: null, busyRefresh: false, refreshEpoch: 0, toastTimer: null, tickTimer: null,
  slashItems: [], slashIndex: 0, lastPrompt: '', workflow: null, queueUpdate: null, stopRequested: false,
};

const layout = $('#layout');
const feed = $('#feed');
const feedInner = $('#feedInner');
const sheet = $('#sheet');
sheet.setAttribute('aria-hidden', 'true');
sheet.tabIndex = -1;
const sheetScrim = $('#sheetScrim');
const toastEl = $('#toast');
const slashEl = $('#slash');
let returnFocus = null;
let lastRenderSession = '';

function toast(message) {
  toastEl.textContent = message;
  toastEl.classList.add('is-on');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), 2600);
}

function setBanner(message, kind = 'live') {
  const banner = $('#banner');
  if (!message) { banner.hidden = true; banner.textContent = ''; return; }
  banner.hidden = false;
  banner.dataset.s = kind;
  banner.textContent = message;
}

function applyTheme() {
  const systemLight = matchMedia('(prefers-color-scheme: light)').matches;
  const theme = state.theme === 'system' ? (systemLight ? 'light' : 'dark') : state.theme;
  document.documentElement.dataset.theme = theme;
  const meta = $('meta[name="theme-color"]');
  if (meta) meta.content = theme === 'light' ? '#ffffff' : '#000000';
  $$('[data-theme-choice]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.themeChoice === state.theme)));
}
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (state.theme === 'system') applyTheme(); });
applyTheme();

document.body.classList.toggle('is-focus', state.focus);

function stopSubagentPolling() {
  if (state.subagentPollTimer) clearInterval(state.subagentPollTimer);
  state.subagentPollTimer = null;
  state.subagentStreamAbort?.abort();
  state.subagentStreamAbort = null;
  state.subagentRequestKey += 1;
}
function stopDeviceCodePolling(cancel = true) {
  if (state.deviceCodePollTimer) clearTimeout(state.deviceCodePollTimer);
  state.deviceCodePollTimer = null;
  const attemptId = state.deviceCodeAttemptId;
  state.deviceCodeAttemptId = '';
  if (cancel && attemptId && state.client) void state.client.cancelProviderDeviceCode(attemptId).catch(() => undefined);
}
function stopCommandAuthPolling(cancel = true) {
  if (state.commandAuthPollTimer) clearTimeout(state.commandAuthPollTimer);
  state.commandAuthPollTimer = null;
  const attemptId = state.commandAuthAttemptId;
  state.commandAuthAttemptId = '';
  if (cancel && attemptId && state.client) void state.client.cancelProviderCommandAuth(attemptId).catch(() => undefined);
}
let telegramPollTimer = null;
function stopTelegramPolling() {
  if (telegramPollTimer) {
    clearTimeout(telegramPollTimer);
    telegramPollTimer = null;
  }
}
function openSheet(title, html, opts = {}) {
  stopSubagentPolling();
  stopDeviceCodePolling();
  stopCommandAuthPolling();
  stopTelegramPolling();
  returnFocus = document.activeElement;
  state.sheetKind = opts.kind || '';
  $('#sheetTitle').textContent = title;
  $('#sheetBody').innerHTML = html;
  sheet.classList.toggle('is-centered', Boolean(opts.centered));
  sheetScrim.classList.toggle('is-modal', Boolean(opts.centered));
  sheet.classList.add('is-open');
  sheet.setAttribute('aria-hidden', 'false');
  sheetScrim.classList.add('is-on');
  $('#moreBtn')?.setAttribute('aria-expanded', 'true');
  sheet.focus({ preventScroll: true });
}
function closeSheet() {
  stopSubagentPolling();
  stopDeviceCodePolling();
  stopCommandAuthPolling();
  stopTelegramPolling();
  state.sheetKind = '';
  if (!sheet.classList.contains('is-open')) return;
  sheet.classList.remove('is-open', 'is-centered');
  sheet.setAttribute('aria-hidden', 'true');
  sheet.tabIndex = -1;
  sheetScrim.classList.remove('is-on', 'is-modal');
  $('#moreBtn')?.setAttribute('aria-expanded', 'false');
  returnFocus?.focus?.({ preventScroll: true });
}
$('#sheetClose').addEventListener('click', closeSheet);
sheetScrim.addEventListener('click', closeSheet);

function setView(view) {
  layout.dataset.view = view;
  $$('.tabs [role="tab"]').forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.view === view)));
  if (view === 'activity') $('#inspector').scrollTop = 0;
  if (view === 'files') renderFiles();
}
$('.tabs').addEventListener('click', (event) => {
  const tab = event.target.closest('[role="tab"]');
  if (tab) setView(tab.dataset.view);
});
$('.tabs').addEventListener('keydown', (event) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const tabs = $$('.tabs [role="tab"]').filter((tab) => tab.getClientRects().length);
  const current = tabs.indexOf(document.activeElement);
  if (current < 0 || !tabs.length) return;
  event.preventDefault();
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
  tabs[next].focus();
  setView(tabs[next].dataset.view);
});

const side = $('#side');
const scrim = $('#scrim');
function setDrawer(open) {
  side.classList.toggle('is-open', open);
  scrim.classList.toggle('is-on', open);
  if (open) $('#sessionSearch').focus({ preventScroll: true });
}
$('#menuBtn').addEventListener('click', () => setDrawer(true));
$('#sideClose').addEventListener('click', () => setDrawer(false));
scrim.addEventListener('click', () => setDrawer(false));
$('#inspectorBtn').addEventListener('click', () => {
  const on = layout.dataset.inspector !== 'off';
  layout.dataset.inspector = on ? 'off' : 'on';
  $('#inspectorBtn').setAttribute('aria-pressed', String(!on));
});

function formatAgo(timestamp) {
  const ms = Math.max(0, Date.now() - Number(timestamp || 0));
  if (ms < 45_000) return 'now';
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ago`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h ago`;
  return `${Math.floor(ms / 86_400_000)}d ago`;
}
function formatClock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
function activeTitle(messages, meta) {
  const firstUser = (messages || []).find((message) => message.role === 'user' && String(message.content || '').trim());
  const content = String(firstUser?.content || '').replace(/\s+/g, ' ').trim();
  if (content) return content.length > 46 ? `${content.slice(0, 45)}…` : content;
  return meta?.id ? `Session ${String(meta.id).slice(0, 8)}` : 'New session';
}
function setClient(token = '') {
  state.token = token;
  state.client = new TermAgentClient({ baseUrl: location.origin, token: token || undefined });
}
function isUnauthorized(error) { return error instanceof TermAgentError && error.status === 401; }

function showConnectSheet(message = 'Enter the one-time pairing code printed by the TermAgent terminal.') {
  const modelLabel = $('#modelLabel');
  if (modelLabel) modelLabel.textContent = 'Authentication required';
  const inspTitle = $('#inspTitle');
  const inspSub = $('#inspSub');
  if (inspTitle) inspTitle.textContent = 'Session';
  if (inspSub) inspSub.textContent = 'Authentication required';
  openSheet('Connect to TermAgent', `
    <p class="sheet-note">Enter the one-time pairing code shown in the server terminal. It is exchanged for a workspace-scoped device token held only in this page's memory. Older local servers may still accept their configured runtime token.</p>
    <form class="sheet-form" id="connectForm">
      <label for="tokenField">Pairing code or legacy runtime token</label>
      <input class="sheet-input" id="tokenField" type="password" autocomplete="one-time-code" spellcheck="false" required placeholder="One-time pairing code" />
      <p class="sheet-note" id="connectError">${esc(message)}</p>
      <button class="btn btn-block" type="submit">Connect</button>
    </form>`, { centered: true, kind: 'auth' });
  setTimeout(() => $('#tokenField')?.focus({ preventScroll: true }), 40);
}

async function withAuth(operation) {
  try { return await operation(); }
  catch (error) {
    if (isUnauthorized(error)) showConnectSheet('Token rejected or expired. Check it and reconnect.');
    throw error;
  }
}

async function bootstrap() {
  setClient(state.token);
  $('#runtimeStatus').textContent = 'Connecting live updates…';
  $('#runtimeDot').dataset.s = 'idle';
  try {
    state.info = await state.client.info();
    state.runtimeStatus = await state.client.status().catch(() => null);
    state.sessions = (await state.client.listSessions()).sessions || [];
    state.runningById = new Set(state.runtimeStatus?.runningSessions || []);
    $('#runtimeStatus').textContent = 'Live updates connected';
    $('#runtimeDot').dataset.s = 'done';
    $('#runtimeVersion').textContent = state.info.version ? `v${state.info.version}` : '';
    $('#modelLabel').textContent = `${state.info.provider || 'Provider'} · ${state.info.model || 'Model'}`;
    $('#branchLabel').textContent = compactPath(state.info.cwd || 'Workspace');
    if (!state.sessions.length) {
      const created = await state.client.createSession();
      state.sessions = [created];
    }
    renderSidebar();
    const preferId = state.sessions.some((session) => session.id === state.activeId) ? state.activeId : state.sessions[0]?.id;
    if (preferId) await selectSession(preferId, { persist: true });
    else renderEmptySessionList();
    state.wasConnected = true;
    setBanner('');
  } catch (error) {
    $('#runtimeStatus').textContent = isUnauthorized(error) ? 'Authentication required' : 'Runtime unavailable';
    $('#runtimeDot').dataset.s = 'error';
    if (isUnauthorized(error)) showConnectSheet('This runtime requires a one-time device pairing code or a legacy local runtime token.');
    else {
      setBanner(`Could not connect: ${error.message || error}. Retry from Options → Reconnect.`, 'error');
      renderEmptySessionList();
    }
  }
}

function compactPath(value) {
  const text = String(value || '').replace(/\\/g, '/');
  const parts = text.split('/').filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : (text || 'Workspace');
}
function renderEmptySessionList() {
  $('#sessions').innerHTML = `<p class="group-label">Sessions</p><p class="empty-note" id="sessionsEmpty">No sessions available.</p>`;
}
function renderSidebar() {
  const nav = $('#sessions');
  if (!state.sessions.length) { renderEmptySessionList(); return; }
  const query = $('#sessionSearch').value.trim().toLowerCase();
  const entries = [...state.sessions].sort((a, b) => Number(b.updated || b.created || 0) - Number(a.updated || a.created || 0));
  const grouped = { Today: [], Earlier: [] };
  for (const meta of entries) {
    const title = state.sessionTitleById.get(meta.id) || `Session ${String(meta.id).slice(0, 8)}`;
    if (query && !title.toLowerCase().includes(query) && !String(meta.id).toLowerCase().includes(query)) continue;
    const recent = Date.now() - Number(meta.updated || meta.created || 0) < 86_400_000;
    grouped[recent ? 'Today' : 'Earlier'].push({ meta, title });
  }
  let html = '';
  for (const group of ['Today', 'Earlier']) {
    if (!grouped[group].length) continue;
    html += `<p class="group-label">${group}</p>`;
    for (const { meta, title } of grouped[group]) {
      const running = state.runningById.has(meta.id) || (meta.id === state.activeId && Boolean(state.status?.running));
      const active = meta.id === state.activeId;
      html += `<button class="session-btn${active ? ' is-active' : ''}" type="button" data-session-id="${esc(meta.id)}" data-title="${esc(title)}" aria-current="${active ? 'page' : 'false'}"><span class="dot" data-s="${running ? 'running' : active ? (state.runState === 'error' ? 'error' : 'done') : 'idle'}"></span><span class="s-copy"><span class="s-title">${esc(title)}</span><span class="s-sub">${running ? 'Working now' : esc(formatAgo(meta.updatedAt || meta.updated || (active && state.runEndedAt ? state.runEndedAt : 0) || meta.createdAt || meta.created))}</span></span></button>`;
    }
  }
  if (!html) html = `<p class="empty-note" id="sessionsEmpty">No sessions match.</p>`;
  nav.innerHTML = html;
  $('#taskCount').textContent = String(state.tasks.filter((task) => ['queued', 'running'].includes(task.status)).length);
  $('#checkpointCount').textContent = String(state.checkpoints.length);
  void refreshMemoryCount();
  void refreshP2Counts();
}
$('#sessions').addEventListener('click', (event) => {
  const button = event.target.closest('[data-session-id]');
  if (button) void selectSession(button.dataset.sessionId, { persist: true });
});
$('#sessionSearch').addEventListener('input', renderSidebar);
$('#newSession').addEventListener('click', () => void createSession());

async function createSession() {
  if (!state.client) return showConnectSheet();
  try {
    const meta = await state.client.createSession();
    state.sessions = [meta, ...state.sessions.filter((item) => item.id !== meta.id)];
    state.sessionTitleById.set(meta.id, 'New session');
    renderSidebar();
    await selectSession(meta.id, { persist: true });
    setDrawer(false);
    toast('New session created');
  } catch (error) { toast(error.message || 'Could not create session'); }
}

async function loadRecentEvents(id, sequence) {
  const start = Math.max(0, Number(sequence || 0) - 120);
  let after = start;
  const result = [];
  for (let pageNo = 0; pageNo < 5; pageNo++) {
    const page = await state.client.getEvents(id, after);
    result.push(...(page.events || []));
    if (!page.hasMore || !page.events?.length) break;
    after = Number(page.events.at(-1)?.sequence || after);
  }
  if (id !== state.activeId) return;
  state.historyEvents = result;
  state.activityIds = new Set(result.map((event) => event.eventId));
  for (const event of result) observeDurableEvent(event, true);
}

async function selectSession(id, { persist = false } = {}) {
  if (!id || !state.client) return;
  const same = id === state.activeId;
  if (!same) {
    state.streamAbort?.abort();
    state.streamAbort = null;
    liveTranscriptScheduler?.cancel();
    clearTimeout(state.refreshTimer);
    state.refreshEpoch += 1;
    state.activeId = id;
    state.loadingSession = true;
    state.messages = [];
    state.pendingInteractions = [];
    state.interactionOverrides.clear();
    state.expandedTools.clear();
    state.cursor = 0;
    state.lastHeartbeat = 0;
    state.wasConnected = false;
    state.connectionLost = false;
    state.streamState = 'connecting';
    state.streamProbeAt = 0;
    state.meta = null;
    state.todos = [];
    state.queue = [];
    state.tasks = [];
    state.checkpoints = [];
    state.context = null;
    state.diff = null;
    state.workflow = null;
    state.queueUpdate = null;
    state.status = null;
    state.pendingPrompt = '';
    state.liveBlocks = [];
    state.liveStreamId = '';
    state.localRunning = false;
    state.runHasState = false;
    state.runState = 'idle';
    state.runLabel = 'Loading session';
    state.runPhase = '';
    state.runStartedAt = 0;
    state.runEndedAt = 0;
    state.historyEvents = [];
    state.activity = [];
    state.stopRequested = false;
    state.activityIds = new Set();
    state.toolLifecycle = new Map();
    state.liveToolCalls = new Map();
    state.readFiles = new Map();
    state.resolvingInteractionIds.clear();
  }
  if (persist) localStore.set('termagent:webview:session', id);
  renderSidebar();
  if (!same) renderAll();
  setDrawer(false);
  if (lastRenderSession !== id) {
    feed.scrollTop = 0;
    lastRenderSession = id;
  }
  try {
    await refreshCurrent({ initial: true });
    if (id !== state.activeId) return;
    startEventStream(id);
  } catch (error) {
    if (id !== state.activeId) return;
    state.loadingSession = false;
    renderAll();
    if (isUnauthorized(error)) showConnectSheet('Token rejected or expired.');
    else setBanner(`Session could not be loaded: ${error.message || error}`, 'error');
  }
}

async function refreshCurrent({ initial = false, includeDiff = true } = {}) {
  if (!state.activeId || !state.client) return;
  const id = state.activeId;
  const epoch = ++state.refreshEpoch;
  state.busyRefresh = true;
  try {
    const [snapshot, initialStatus] = await Promise.all([
      state.client.getSnapshot(id),
      state.client.getSessionStatus(id).catch(() => null),
    ]);
    if (id !== state.activeId || epoch !== state.refreshEpoch) return;
    const snapshotSequence = Number(snapshot.sequence || 0);
    state.meta = snapshot.state?.meta || state.sessions.find((session) => session.id === id) || null;
    state.messages = Array.isArray(snapshot.state?.messages) ? snapshot.state.messages : [];
    state.pendingInteractions = mergePendingInteractions(snapshot.state?.pendingInteractions, snapshotSequence, state.interactionOverrides, state.resolvingInteractionIds);
    state.context = snapshot.state?.context || null;
    state.cursor = Math.max(state.cursor, snapshotSequence);
    state.status = initialStatus || { running: false, sequence: snapshotSequence };
    if (state.status.running) {
      state.localRunning = false;
      state.runHasState = true;
      state.runState = 'running';
      if (!state.runStartedAt) state.runStartedAt = Date.now();
      state.runEndedAt = 0;
    } else if (state.runState === 'running' && !state.localRunning) {
      state.runState = 'done';
      state.runEndedAt = Date.now();
    }
    state.sessionTitleById.set(id, activeTitle(state.messages, state.meta));
    const userMessages = state.messages.filter((message) => message.role === 'user');
    if (state.pendingPrompt && userMessages.some((message) => String(message.content || '').trim() === state.pendingPrompt.trim())) state.pendingPrompt = '';
    state.loadingSession = false;
    // Phase 1: Paint transcript, header, runbar, and sidebar immediately
    // without blocking on secondary inspector endpoints or git diff subprocesses.
    renderHeader();
    renderRunbar();
    renderFeed();
    renderInteractionsSummary();
    renderSidebar();

    // Phase 2: Hydrate secondary inspector metadata in the background.
    const secondary = await Promise.allSettled([
      state.client.getTodo(id),
      state.client.getQueue(id, false),
      state.client.getContext(id),
      includeDiff ? state.client.getDiff(id) : Promise.resolve(state.diff),
      state.client.listTasks(),
      state.client.listCheckpoints(id),
      state.client.listSubagents(id),
      ...(initial ? [loadRecentEvents(id, snapshotSequence)] : []),
    ]);
    if (id !== state.activeId || epoch !== state.refreshEpoch) return;
    state.todos = unwrap(secondary[0], []);
    state.queue = unwrap(secondary[1], []);
    state.context = unwrap(secondary[2], state.context);
    if (includeDiff) state.diff = unwrap(secondary[3], { text: 'No changes.', files: [] });
    state.tasks = unwrap(secondary[4], { tasks: [] })?.tasks || [];
    state.checkpoints = unwrap(secondary[5], { checkpoints: [] })?.checkpoints || [];
    const subagents = unwrap(secondary[6], { counts: { total: 0, running: 0, queued: 0 } });
    $('#subagentCount').textContent = String(subagents?.counts?.total || 0);
    renderHeader();
    renderPlan();
    renderActivity();
    renderEvidence();
    renderQueue();
    renderFiles();
    if (initial && recentProofs().length) renderFeed();
  } finally {
    if (epoch === state.refreshEpoch) state.busyRefresh = false;
  }
}
function unwrap(result, fallback) { return result?.status === 'fulfilled' ? result.value : fallback; }

function startEventStream(id) {
  state.streamAbort?.abort();
  const controller = new AbortController();
  state.streamAbort = controller;
  const from = state.cursor;
  state.streamState = state.wasConnected ? 'reconnecting' : 'connecting';
  void (async () => {
    try {
      for await (const frame of state.client.streamEvents(id, from, {
        signal: controller.signal,
        reconnect: true,
        onConnectionState: (connection, detail) => {
          if (controller.signal.aborted || id !== state.activeId) return;
          state.streamState = connection;
          if (connection === 'reconnecting') {
            state.connectionLost = true;
            $('#runtimeStatus').textContent = 'Live updates reconnecting…';
            $('#runtimeDot').dataset.s = 'warn';
            setBanner(`Live event stream disconnected. Reconnecting from seq ${state.cursor}${detail?.error ? ` · ${detail.error}` : ''}.`, 'warn');
          } else if (connection === 'connecting' && state.wasConnected) {
            $('#runtimeStatus').textContent = 'Live updates reconnecting…';
            $('#runtimeDot').dataset.s = 'warn';
          } else if (connection === 'connecting') {
            $('#runtimeStatus').textContent = 'Connecting live updates…';
            $('#runtimeDot').dataset.s = 'warn';
          }
        },
      })) {
        if (controller.signal.aborted || id !== state.activeId) break;
        state.lastHeartbeat = Date.now();
        if (frame.event === 'ready') {
          const data = frame.data || {};
          if (typeof data.replayAfter === 'number') state.cursor = Math.max(state.cursor, data.replayAfter);
          if (state.connectionLost) {
            // Durable replay repairs persisted events, but transient text/reasoning
            // deltas may have occurred while this client was disconnected. Re-read
            // the canonical session snapshot before declaring the peer fully synced.
            try {
              await refreshCurrent();
              if (id !== state.activeId || controller.signal.aborted) break;
              setBanner(`Connection restored · session reconciled at seq ${state.cursor}`, 'done');
              setTimeout(() => { if (state.wasConnected && !state.connectionLost) setBanner(''); }, 3000);
              state.connectionLost = false;
            } catch (error) {
              setBanner(`Live connection restored, but session reconciliation failed: ${error.message || error}`, 'warn');
            }
          }
          state.streamState = 'connected';
          state.wasConnected = true;
          $('#runtimeStatus').textContent = 'Live updates connected';
          $('#runtimeDot').dataset.s = 'done';
        } else if (frame.event === 'connection') {
          const payload = frame.data?.payload || frame.data || {};
          if (payload.state === 'connected') {
            $('#runtimeStatus').textContent = 'Live updates connected';
            $('#runtimeDot').dataset.s = 'done';
          }
        } else if (frame.event === 'heartbeat') {
          state.lastHeartbeat = Date.now();
        } else if (frame.event === 'gap') {
          // A gap never advances the durable cursor. Reconcile the full
          // canonical snapshot before continuing from the durable sequence.
          await refreshCurrent().catch(() => {});
          if (id !== state.activeId || controller.signal.aborted) break;
          setBanner('Live updates were coalesced under load. Session state has been reconciled.', 'warn');
        } else if (frame.event === 'live') {
          handleLiveEvent(frame.data);
        } else if (frame.event === 'event') {
          handleDurableEvent(frame.data);
        } else if (frame.event === 'error') {
          const data = frame.data || {};
          if (data.code === 'session-not-found') setBanner('This session is no longer available. Refresh the session list.', 'error');
          else if (data.message) setBanner(data.message, 'error');
        }
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      state.connectionLost = true;
      state.streamState = 'reconnecting';
      $('#runtimeStatus').textContent = 'Live updates reconnecting…';
      $('#runtimeDot').dataset.s = 'warn';
      setBanner(`Live connection failed. The transcript remains saved; reconnecting from seq ${state.cursor}.`, 'warn');
      if (isUnauthorized(error)) showConnectSheet('Authentication expired. Reconnect with a valid token.');
    }
  })();
}

function handleLiveEvent(event) {
  if (!event || event.sessionId !== state.activeId) return;
  // The client that submitted a foreground prompt receives one ordered stream
  // containing text, reasoning, tool_start and tool_end. Mixing the EventBus
  // copy into that stream can reorder independently buffered transports. Other
  // attached clients still project EventBus events in their arrival order.
  if (state.promptStreamActive || Date.now() < state.promptStreamSuppressUntil) return;
  const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
  const streamId = String(payload.streamId || '');
  const timestamp = Number(event.timestamp || Date.now());
  if (event.kind === 'runtime.status.changed') {
    if (payload.state === 'working') {
      if (streamId && state.liveStreamId && streamId !== state.liveStreamId) {
        state.liveBlocks = [];
        state.liveToolCalls = new Map();
      }
      state.localRunning = true;
      state.runHasState = true;
      state.runState = 'running';
      state.runError = '';
      state.runStartedAt = Number(payload.startedAt || Date.now());
      state.runEndedAt = 0;
      state.liveStreamId = streamId || state.liveStreamId;
      setRunLabel('Working');
      state.runPhase = String(payload.phase || 'started');
    } else {
      state.localRunning = false;
      state.runHasState = true;
      state.runState = payload.phase === 'failed' ? 'error' : payload.phase === 'interrupted' ? 'stopped' : 'done';
      if (payload.phase === 'failed') {
        state.runError = String(payload.error || payload.message || state.runError || 'The run failed before completing.');
      } else {
        state.runError = '';
      }
      state.runEndedAt = Number(payload.endedAt || Date.now());
      state.status = state.status ? { ...state.status, running: false } : state.status;
      void refreshCurrent();
    }
    renderRunbar();
    renderFeed();
    renderSidebar();
    return;
  }
  if (streamId && state.liveStreamId && streamId !== state.liveStreamId
      && (event.kind === 'session.text.delta' || event.kind === 'session.reasoning.delta')) {
    state.liveStreamId = streamId;
    state.liveBlocks = [];
    state.liveToolCalls = new Map();
  } else if (streamId && !state.liveStreamId) state.liveStreamId = streamId;

  if (event.kind === 'session.text.delta') {
    state.liveBlocks = appendLiveTranscriptDelta(state.liveBlocks, 'text', payload.delta, streamId);
    setRunLabel('Generating response');
    liveTranscriptScheduler.schedule();
  } else if (event.kind === 'session.reasoning.delta') {
    state.liveBlocks = appendLiveTranscriptDelta(state.liveBlocks, 'reasoning', payload.delta, streamId);
    liveTranscriptScheduler.schedule();
  } else if (event.kind === 'runtime.activity.changed') {
    if (payload.state === 'tool' && payload.callId) {
      state.liveToolCalls = upsertLiveToolCall(state.liveToolCalls, payload, { state: 'running', now: timestamp });
      state.liveBlocks = upsertLiveTranscriptToolBlock(state.liveBlocks, payload.callId, timestamp);
      liveTranscriptScheduler.schedule();
    }
    setRunLabel(String(payload.activityLabel || payload.message || payload.name || 'Working'));
    if (payload.name) {
      upsertActivity({
        key: payload.callId ? `tool:${payload.callId}` : `tool:${payload.name}:${truncate(toolSummary(payload.name, payload.args), 80)}`,
        title: String(payload.activityLabel || payload.name),
        sub: truncate(toolSummary(String(payload.name), payload.args), 140),
        at: timestamp,
        s: 'running',
        eventId: event.eventId,
      });
    }
    inspectorScheduler.schedule();
  } else if (event.kind === 'session.tool.output.delta') {
    const lifecycleState = payload.metadata?.toolLifecycle?.state || (payload.complete ? 'completed' : 'running');
    state.liveToolCalls = upsertLiveToolCall(state.liveToolCalls, payload, {
      state: lifecycleState,
      output: payload.output, now: timestamp,
    });
    liveTranscriptScheduler.schedule();
    const name = String(payload.name || 'Tool');
    upsertActivity({
      key: payload.callId ? `tool:${payload.callId}` : `tool:${name}:latest`,
      title: `${name} · ${lifecycleState === 'error' ? 'failed' : 'completed'}`,
      sub: truncate(String(payload.output || ''), 140),
      at: timestamp,
      s: lifecycleState === 'error' ? 'error' : 'done',
      eventId: event.eventId,
    });
    inspectorScheduler.schedule();
  }
}

function handleDurableEvent(event) {
  if (!event || event.sessionId !== state.activeId || event.durable !== true) return;
  if (Number.isSafeInteger(Number(event.sequence))) state.cursor = Math.max(state.cursor, Number(event.sequence));
  const interactionUpdate = projectInteractionEvent(event);
  if (interactionUpdate) {
    state.interactionOverrides.set(interactionUpdate.requestId, { sequence: interactionUpdate.sequence, request: interactionUpdate.request });
    state.resolvingInteractionIds.delete(interactionUpdate.requestId);
    if (interactionUpdate.request) {
      const existing = state.pendingInteractions.find(item => item.requestId === interactionUpdate.requestId);
      state.pendingInteractions = [
        ...state.pendingInteractions.filter(item => item.requestId !== interactionUpdate.requestId),
        { ...existing, ...interactionUpdate.request },
      ];
    } else {
      state.pendingInteractions = state.pendingInteractions.filter(item => item.requestId !== interactionUpdate.requestId);
    }
    renderFeed();
    renderInteractionsSummary();
  }
  if (!state.activityIds.has(event.eventId)) {
    state.activityIds.add(event.eventId);
    state.historyEvents.push(event);
    if (state.historyEvents.length > 300) state.historyEvents.shift();
    observeDurableEvent(event, true);
  }
  if (state.runState === 'running' || state.localRunning) {
    if (event.kind === 'session.permission.asked') setRunLabel('Waiting for permission');
    else if (event.kind === 'session.question.asked') setRunLabel('Waiting for your answer');
    else if (event.kind === 'session.permission.resolved' || event.kind === 'session.question.resolved') setRunLabel('Thinking');
  }
  const outOfBandDuringStream = new Set([
    'session.todo.updated', 'session.workflow.updated', 'session.queue.updated', 'session.verification.completed',
    'session.compaction.completed', 'session.history.undo', 'session.history.redo',
    'session.checkpoint.created', 'session.checkpoint.restored', 'session.context.checkpoint',
    'session.task.created', 'session.task.updated', 'session.task.notification',
  ]);
  const relevantWhenIdle = new Set([
    'session.message.user', 'session.message.assistant', 'session.message.tool', 'session.message.updated',
    'session.turn.started', 'session.turn.completed', 'session.turn.failed', 'session.turn.interrupted', 'session.tool.called',
    'session.diff.updated', 'session.mutation.applied',
  ]);
  if (state.promptStreamActive) {
    // During an active prompt stream, tokens/tools/status arrive directly over the
    // prompt SSE connection and sendPrompt() refreshes once on completion. Avoid
    // triggering full snapshot + git diff HTTP storms on every intermediate turn/tool event.
    if (outOfBandDuringStream.has(event.kind)) scheduleRefresh({ includeDiff: false });
  } else if (outOfBandDuringStream.has(event.kind) || relevantWhenIdle.has(event.kind)) {
    scheduleRefresh({ includeDiff: event.kind === 'session.diff.updated' || event.kind === 'session.mutation.applied' || event.kind === 'session.turn.completed' || event.kind === 'session.turn.failed' || event.kind === 'session.turn.interrupted' });
  }
  if (event.kind === 'session.tool.called' || event.kind === 'session.tool.started' || event.kind === 'session.tool.completed' || event.kind === 'session.tool.failed') {
    if (state.promptStreamActive && $('#liveTranscript')) liveTranscriptScheduler.schedule();
    else renderFeed();
  }
  $('#kvSeq').textContent = `seq ${state.cursor}`;
  inspectorScheduler.schedule();
}

function upsertActivity(entry) {
  const key = String(entry.key || entry.eventId || '');
  const idx = key ? state.activity.findIndex(item => item.key === key) : -1;
  if (idx >= 0) {
    const prev = state.activity[idx];
    state.activity[idx] = {
      ...prev,
      ...entry,
      sub: entry.sub || prev.sub || '',
    };
  } else {
    state.activity.unshift({ ...entry, key });
    if (state.activity.length > 40) state.activity = state.activity.slice(0, 40);
  }
}

function normalizeWorkspacePath(rawPath) {
  const file = String(rawPath || '').trim();
  if (!file) return '';
  const cwd = String(state.meta?.cwd || state.info?.cwd || '').replace(/\/+$/, '');
  if (cwd && (file === cwd || file === `${cwd}/`)) return '';
  if (cwd && file.startsWith(`${cwd}/`)) return file.slice(cwd.length + 1);
  return file;
}

function observeDurableEvent(event, shouldRender) {
  const payload = event?.payload && typeof event.payload === 'object' ? event.payload : {};
  if (event.kind === 'session.tool.called' || event.kind === 'session.tool.started' || event.kind === 'session.tool.completed' || event.kind === 'session.tool.failed') {
    const id = String(payload.callId || payload.id || event.eventId);
    state.toolLifecycle.set(id, { ...state.toolLifecycle.get(id), ...payload, kind: event.kind, timestamp: event.timestamp });
    state.liveToolCalls = upsertLiveToolCall(state.liveToolCalls, payload, { now: Number(event.timestamp || Date.now()) });
    const name = String(payload.name || payload.tool || 'Tool');
    const args = payload.parsedArguments || payload.arguments || payload.argumentsRaw || {};
    const pathValue = typeof args === 'object' && args ? (args.path || args.file_path || args.filePath) : null;
    if (pathValue) {
      const file = normalizeWorkspacePath(pathValue);
      if (file) {
        const nextStatus = /write|edit|patch|apply/i.test(name) ? 'Changed' : 'Read';
        const prev = state.readFiles.get(file);
        state.readFiles.set(file, { path: file, status: prev?.status === 'Changed' ? 'Changed' : nextStatus, time: event.timestamp });
      }
    }
    if (shouldRender) {
      const status = /failed|error/.test(event.kind) ? 'error' : /completed/.test(event.kind) ? 'done' : 'running';
      const title = status === 'done' ? `${name} · completed` : status === 'error' ? `${name} · failed` : promptToolActivity(name);
      upsertActivity({
        key: `tool:${id}`,
        title,
        sub: truncate(toolSummary(name, args), 140),
        at: Number(event.timestamp || Date.now()),
        s: status,
        eventId: event.eventId,
      });
    }
  } else if (event.kind === 'session.verification.completed') {
    const description = String(payload.command || payload.name || payload.message || 'Workspace verification');
    upsertActivity({ key: `verify:${event.eventId}`, title: 'Verification', sub: description, at: Number(event.timestamp || Date.now()), s: payload.ok === false || payload.status === 'failed' ? 'error' : 'done', eventId: event.eventId });
  } else if (event.kind === 'session.mutation.applied') {
    const files = Array.isArray(payload.files) ? payload.files : payload.path ? [payload.path] : [];
    for (const file of files) if (typeof file === 'string') state.readFiles.set(file, { path: file, status: 'Changed', time: event.timestamp });
  } else if (event.kind === 'session.workflow.updated') {
    state.workflow = payload;
  } else if (event.kind === 'session.queue.updated') {
    state.queueUpdate = payload;
  }
}

let pendingRefreshIncludeDiff = false;
function scheduleRefresh({ includeDiff = true } = {}) {
  pendingRefreshIncludeDiff = pendingRefreshIncludeDiff || includeDiff;
  clearTimeout(state.refreshTimer);
  const delay = state.promptStreamActive ? 400 : 160;
  state.refreshTimer = setTimeout(() => {
    const withDiff = pendingRefreshIncludeDiff;
    pendingRefreshIncludeDiff = false;
    void refreshCurrent({ includeDiff: withDiff }).catch((error) => { if (!isUnauthorized(error)) toast(error.message || 'Refresh failed'); });
  }, delay);
}

function renderAll() {
  renderHeader();
  renderRunbar();
  renderFeed();
  renderPlan();
  renderActivity();
  renderEvidence();
  renderQueue();
  renderFiles();
  renderInteractionsSummary();
}

// These adapters intentionally stay small: the pure projection helpers are
// independently tested, while this layer owns the live DOM nodes.
function renderPlan() {
  const plan = $('#plan');
  const projection = renderPlanMarkup(state.todos, state.runState);
  if (!plan) return;
  plan.classList.toggle('is-paused', projection.paused);
  plan.innerHTML = projection.html;
}

function renderActivity() {
  const timeline = $('#timeline');
  if (timeline) timeline.innerHTML = renderActivityMarkup(state.activity, Date.now());
}

function renderEvidence() {
  const evidence = deriveEvidence({
    messages: state.messages,
    toolLifecycle: state.toolLifecycle,
    liveToolCalls: state.liveToolCalls,
    tasks: state.tasks,
    cwd: state.meta?.cwd || state.info?.cwd,
    cursor: state.cursor,
    context: state.context,
  });
  const setText = (selector, value) => { const node = $(selector); if (node) node.textContent = String(value); };
  setText('#kvTools', evidence.toolCalls);
  setText('#kvWorkspace', evidence.workspace);
  const workspace = $('#kvWorkspace'); if (workspace) workspace.title = String(state.meta?.cwd || state.info?.cwd || '');
  setText('#kvTasks', evidence.tasks); setText('#kvSeq', evidence.sequence); setText('#kvContext', evidence.context);
  const ctxNode = $('#ctx');
  if (ctxNode) {
    const tokens = Number(state.context?.tokens || 0);
    const limit = Number(state.context?.limit || 0);
    if (limit > 0) {
      const pct = Math.min(100, Math.round((tokens / limit) * 100));
      ctxNode.innerHTML = `<i style="--p:${pct}%"></i>${pct}%`;
      ctxNode.title = `Context: ${evidence.context}`;
    } else {
      ctxNode.innerHTML = '<i style="--p:0%"></i>—';
      ctxNode.title = 'Context usage unavailable';
    }
  }
}

function renderQueue() {
  const queue = $('#queue');
  const html = renderQueueMarkup(state.queue);
  if (!queue) return;
  queue.hidden = !html;
  queue.innerHTML = html;
}

function renderFiles() {
  const view = renderFilesView(state.diff, state.readFiles);
  const changedFiles = $('#changedFiles'); if (changedFiles) changedFiles.innerHTML = view.changedHtml;
  const empty = $('#changesEmpty'); if (empty) empty.hidden = view.hasChanges;
  const preview = $('#diffPreview'); if (preview) { preview.hidden = !view.diffText; preview.textContent = view.diffText; }
  const readFiles = $('#readFiles'); if (readFiles) readFiles.innerHTML = view.readHtml;
}

function shortModelName(model) {
  const raw = String(model || '').trim();
  if (!raw || raw.toLowerCase() === 'unknown') return '';
  const parts = raw.split('/').filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : raw;
}

function renderHeader() {
  $('#sessionTitle').textContent = state.activeId ? (state.sessionTitleById.get(state.activeId) || activeTitle(state.messages, state.meta)) : 'TermAgent';
  const model = state.meta?.model || state.info?.model;
  const provider = state.info?.provider;
  const connected = Boolean(state.wasConnected || state.info);
  const fullModelName = model ? `${provider || 'Runtime'} · ${model}` : (connected ? 'Runtime connected' : 'Authentication required');
  const displayModel = shortModelName(model) || (connected ? 'No model set' : 'Authentication required');
  const directory = state.meta?.cwd || state.info?.cwd || 'Workspace';
  $('#modelLabel').textContent = displayModel;
  $('#modelLabel').title = fullModelName;
  $('#branchLabel').textContent = compactPath(directory);
  $('#branchLabel').title = String(directory);
  const chipLabel = $('#modelChipLabel');
  const chipBtn = $('#modelChip');
  if (chipLabel) chipLabel.textContent = shortModelName(model) || 'Select model';
  if (chipBtn) chipBtn.title = fullModelName;
}

function renderRunbar() {
  const running = Boolean(state.status?.running || state.localRunning || state.runState === 'running');
  const visible = state.runHasState || running;
  const bar = $('#runbar');
  bar.hidden = !visible;
  const kind = running ? 'running' : state.runState === 'error' ? 'error' : state.runState === 'stopped' ? 'warn' : 'done';
  bar.dataset.state = running ? 'running' : state.runState === 'error' ? 'error' : state.runState === 'stopped' ? 'stopped' : 'done';
  $('#runDot').dataset.s = kind;
  $('#runDot').innerHTML = running ? activityLoaderMarkup(state.runLabel) : icon(kind === 'error' ? 'x' : kind === 'warn' ? 'stop' : 'check', 'run-state-icon');
  $('#runLabel').textContent = running ? (state.runLabel || 'Working') : state.runState === 'error' ? 'Run failed' : state.runState === 'stopped' ? 'Run interrupted' : 'Run complete';
  const total = Math.max(1, state.todos.length);
  const done = state.todos.filter((item) => item.status === 'done').length;
  const active = state.todos.findIndex((item) => item.status === 'in_progress');
  const current = active >= 0 ? active + 1 : Math.min(total, done + 1);
  $('#runStep').textContent = state.runState === 'error' ? (state.runError || 'The run failed before completing.') : state.todos.length ? `${done} of ${total} steps complete` : running ? 'Live session activity' : 'Ready for the next prompt';
  const elapsed = state.runStartedAt ? (running ? Date.now() - state.runStartedAt : Math.max(0, state.runEndedAt - state.runStartedAt)) : 0;
  $('#runClock').textContent = formatClock(elapsed);
  $('#stopBtn').hidden = !running;
  $('#runProgress').innerHTML = (state.todos.length ? state.todos : [{}, {}, {}]).map((item, index) => {
    const status = item.status === 'done' || (state.todos.length && index < done) ? 'done' : item.status === 'in_progress' || (running && index === current - 1) ? 'active' : '';
    return `<i class="${status}"></i>`;
  }).join('');
  $('#inspTitle').textContent = running ? 'Live run' : state.runHasState ? 'Last run' : 'Session';
  $('#inspSub').textContent = running ? (state.runLabel || 'Working') : state.runState === 'error' ? truncate(state.runError || 'Failed', 64) : state.runState === 'stopped' ? 'Interrupted' : state.runHasState ? 'Complete' : 'No active run';
  syncLiveActivityCapsule();
}

function syncLiveActivityCapsule() {
  const stage = $('#liveStage');
  if (!stage) return;
  const loader = $('.live-stage-loader', stage);
  const label = $('.live-stage-label', stage);
  const next = state.runLabel || 'Working';
  if (label && label.textContent !== next) label.textContent = next;
  if (loader && stage.dataset.activityLabel !== next) {
    loader.innerHTML = activityLoaderMarkup(next);
    stage.dataset.activityLabel = next;
  }
}

function setRunLabel(label) {
  const next = String(label || 'Working');
  if (next === state.runLabel) return;
  state.runLabel = next;
  renderRunbar();
}

function renderMarkdown(value) {
  const source = String(value ?? '').replace(/\r\n/g, '\n');
  const lines = source.split('\n');
  const blocks = [];
  let paragraph = [];
  let code = [];
  let codeLanguage = '';
  let inCode = false;
  let list = [];
  let listType = 'ul';
  const flushParagraph = () => {
    if (!paragraph.length) return;
    blocks.push(`<p>${paragraph.map((line) => inlineMarkdown(line)).join('<br>')}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (!list.length) return;
    blocks.push(`<${listType}>${list.map((line) => `<li>${inlineMarkdown(line)}</li>`).join('')}</${listType}>`);
    list = [];
    listType = 'ul';
  };
  const flushCode = () => {
    blocks.push(`<pre><code${codeLanguage ? ` data-language="${esc(codeLanguage)}"` : ''}>${esc(code.join('\n'))}</code></pre>`);
    code = []; codeLanguage = '';
  };
  const tableCells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim().replace(/\\\|/g, '|'));
  const isTableSeparator = (line) => line.includes('|') && tableCells(line).length > 1 && tableCells(line).every((cell) => /^:?-{3,}:?$/.test(cell));
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*```\s*([\w.+-]*)\s*$/);
    if (fence) {
      if (inCode) { flushCode(); inCode = false; }
      else { flushParagraph(); flushList(); inCode = true; codeLanguage = fence[1]; }
      continue;
    }
    if (inCode) { code.push(line); continue; }
    if (i + 1 < lines.length && line.includes('|') && isTableSeparator(lines[i + 1])) {
      flushParagraph(); flushList();
      const headers = tableCells(line);
      i += 2; // consume the table separator as well as the header
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(tableCells(lines[i]));
        i++;
      }
      i--;
      const headerHtml = headers.map((cell) => `<th scope="col">${inlineMarkdown(cell)}</th>`).join('');
      const bodyHtml = rows.map((row) => `<tr>${headers.map((_, index) => `<td>${inlineMarkdown(row[index] || '')}</td>`).join('')}</tr>`).join('');
      blocks.push(`<div class="table-wrap" role="region" aria-label="Markdown table" tabindex="0"><table><thead><tr>${headerHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`);
      continue;
    }
    if (!line.trim()) { flushParagraph(); flushList(); continue; }
    const heading = line.match(/^\s{0,3}(#{1,3})\s+(.+)$/);
    if (heading) {
      flushParagraph(); flushList();
      const level = heading[1].length;
      blocks.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
    } else if (/^\s*[-*+]\s+/.test(line)) {
      flushParagraph(); if (list.length && listType !== 'ul') flushList(); listType = 'ul'; list.push(line.replace(/^\s*[-*+]\s+/, ''));
    } else if (/^\s*\d+\.\s+/.test(line)) {
      flushParagraph(); if (list.length && listType !== 'ol') flushList(); listType = 'ol'; list.push(line.replace(/^\s*\d+\.\s+/, ''));
    } else if (/^\s*>\s?/.test(line)) {
      flushParagraph(); flushList(); blocks.push(`<blockquote>${inlineMarkdown(line.replace(/^\s*>\s?/, ''))}</blockquote>`);
    } else {
      flushList(); paragraph.push(line);
    }
  }
  if (inCode) flushCode();
  flushParagraph(); flushList();
  return blocks.join('');
}
function inlineMarkdown(value) {
  let text = esc(value);
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^ )]+|mailto:[^ )]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  text = text.replace(/`([^`]+)`/g, '<code>$1</code>');
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');
  return text;
}
function parseArgs(raw) {
  try { return JSON.parse(typeof raw === 'string' ? raw : JSON.stringify(raw ?? {})); }
  catch { return raw || {}; }
}
function toolSummary(name, args) {
  const value = parseArgs(args);
  if (typeof value === 'string') return `${name} ${value}`;
  if (!value || typeof value !== 'object') return name;
  const command = value.command || value.cmd || value.path || value.file_path || value.url || value.query || value.prompt;
  return `${name}${command ? ` · ${String(command)}` : ''}`;
}
function latestLifecycle(callId, name) {
  const exact = state.toolLifecycle.get(String(callId));
  if (exact) return exact;
  const matches = [...state.toolLifecycle.values()].filter((record) => String(record.name || record.tool || '') === String(name));
  return matches.at(-1);
}
function renderToolCard(call, messageIndex, output, lifecycleOverride = null) {
  const toolName = String(call?.function?.name || call?.name || 'Tool');
  const argsRaw = call?.function?.arguments ?? call?.argumentsRaw ?? call?.arguments ?? '{}';
  const args = parseArgs(argsRaw);
  const callId = String(call?.id || call?.callId || `${messageIndex}:${toolName}`);
  const lifecycle = lifecycleOverride || latestLifecycle(callId, toolName);
  const status = toolCallVisualStatus(lifecycle, Boolean(output), state.localRunning);
  const expanded = state.expandedTools.has(callId);
  const bodyId = `tool-body-${callId}`;
  const outputText = output?.content ?? lifecycle?.output ?? lifecycle?.result ?? (status === 'running' ? 'Waiting for tool output…' : 'No output was stored for this tool call.');
  return `<article class="tool${expanded ? ' is-open' : ''}" data-state="${status}" data-tool-id="${esc(callId)}">
    <button class="tool-head" type="button" aria-expanded="${expanded}" aria-controls="${esc(bodyId)}" data-tool-toggle="${esc(callId)}">
      ${icon('tool-call', 'tool-ico')}<span class="tool-cmd">${esc(toolSummary(toolName, args))}</span>
      <span class="tool-state">${status === 'running' ? activityLoaderMarkup(promptToolActivity(toolName)) : status === 'error' ? icon('x') : icon('check')}</span>
      <time class="tool-time">${lifecycle?.durationMs ? esc(`${(Number(lifecycle.durationMs) / 1000).toFixed(1)}s`) : ''}</time>${icon('chevron-down', 'chev')}
    </button>
    <div class="tool-body" id="${esc(bodyId)}" role="region" aria-label="${esc(toolName)} details"><div>
      <p class="tool-desc">${esc(lifecycle?.description || `${toolName} · input and captured output`)}</p>
      <pre class="tool-args">${esc(typeof args === 'string' ? args : JSON.stringify(args, null, 2))}</pre>
      ${renderToolDiffMarkup(lifecycle?.metadata, args)}
      <pre class="term"><code>${esc(String(outputText ?? ''))}</code></pre>
      <div class="tool-foot"><button class="link-btn" type="button" data-copy="${esc(callId)}">Copy output</button></div>
    </div></div>
  </article>`;
}
function renderInteraction(request) {
  const id = String(request.requestId || '');
  if (request.kind === 'permission') {
    return `<section class="interaction" data-interaction="${esc(id)}" tabindex="-1" aria-labelledby="interaction-title-${esc(id)}"><h3 id="interaction-title-${esc(id)}">Permission required</h3><p>TermAgent needs permission to continue this action.</p><p class="interaction-meta">${esc(request.tool)} · ${esc(request.action)}</p>${request.taskId ? `<p class="interaction-meta">Subagent ${esc(request.specialistRole || '')} · ${esc(request.taskId)}</p>` : ''}${Array.isArray(request.resources) && request.resources.length ? `<p>${request.resources.map(esc).join('<br>')}</p>` : ''}<div class="decision-actions"><button class="btn" data-action="permission" data-request-id="${esc(id)}" data-decision="once" type="button">Allow once</button><button class="btn" data-action="permission" data-request-id="${esc(id)}" data-decision="always" type="button">Always allow</button><button class="btn btn-danger" data-action="permission" data-request-id="${esc(id)}" data-decision="deny" type="button">Deny</button></div></section>`;
  }
  const questions = Array.isArray(request.questions) ? request.questions : [];
  return `<form class="interaction question-form" data-interaction="${esc(id)}" data-question-form="${esc(id)}" tabindex="-1" aria-labelledby="interaction-title-${esc(id)}"><h3 id="interaction-title-${esc(id)}">TermAgent needs an answer</h3>${questions.map((question, index) => {
    const options = Array.isArray(question.options) ? question.options : [];
    const type = question.multi ? 'checkbox' : 'radio';
    const name = `answer-${id}-${index}`;
    return `<div class="question-item"><p>${esc(question.question || `Question ${index + 1}`)}</p>${options.map((option, optionIndex) => `<label class="answer-option"><input type="${type}" name="${esc(name)}" value="${esc(option.label)}"/><span>${esc(option.label)}${option.description ? `<small> · ${esc(option.description)}</small>` : ''}</span></label>`).join('')}${question.custom || !options.length ? `<input type="text" class="q-custom" data-question-index="${index}" placeholder="${options.length ? 'Other answer…' : 'Your answer…'}" aria-label="Answer ${index + 1}" />` : ''}</div>`;
  }).join('')}<div class="decision-actions"><button class="btn" type="submit">Submit answer</button><button class="btn" data-action="reject-question" data-request-id="${esc(id)}" type="button">Reject</button></div></form>`;
}
function renderLiveTranscriptBlocks(orderedLive, liveTurn, outputByCall) {
  const output = [];
  for (const block of orderedLive) {
    if (block?.type === 'text' && block.content) {
      output.push(`<div class="msg msg-agent" data-live-response="true">${renderMarkdown(block.content)}${liveTurn ? '<span class="caret" aria-hidden="true"></span>' : ''}</div>`);
    } else if (block?.type === 'reasoning' && block.content) {
      output.push(`<details class="reasoning" open><summary>Live reasoning / activity</summary><div class="reasoning-body">${esc(block.content)}${liveTurn ? '<span class="caret" aria-hidden="true"></span>' : ''}</div></details>`);
    } else if (block?.type === 'tool') {
      const id = String(block.callId || '');
      const liveCall = state.liveToolCalls.get(id);
      if (!liveCall) continue;
      const call = { id: liveCall.id, function: { name: liveCall.name, arguments: liveCall.argumentsRaw || '{}' } };
      const persistedOutput = outputByCall.get(id);
      const toolOutput = liveCall.output ? { content: liveCall.output } : persistedOutput;
      output.push(renderToolCard(call, `live-${liveCall.id}`, toolOutput, liveCall));
    }
  }
  return output.join('');
}

function renderLiveTranscript() {
  const host = $('#liveTranscript');
  if (!host) {
    renderFeed();
    return;
  }
  const liveTurn = Boolean(state.localRunning || state.status?.running || state.runState === 'running');
  const orderedLive = projectTransientTranscriptBlocks(state.messages, state.liveBlocks, { preservePersistedTools: liveTurn });
  const wasAtBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 90;
  const oldTop = feed.scrollTop;
  host.innerHTML = renderLiveTranscriptBlocks(orderedLive, liveTurn, new Map());
  if (wasAtBottom) feed.scrollTop = feed.scrollHeight;
  else feed.scrollTop = oldTop;
  $('#jump').classList.toggle('is-visible', feed.scrollHeight - feed.scrollTop - feed.clientHeight > 160);
}

const liveTranscriptScheduler = createFrameScheduler(renderLiveTranscript,
  callback => requestAnimationFrame(callback),
  handle => cancelAnimationFrame(handle),
  { minIntervalMs: 16, now: () => performance.now(), setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: id => clearTimeout(id) });

const inspectorScheduler = createFrameScheduler(() => {
  renderActivity();
  renderFiles();
},
  callback => requestAnimationFrame(callback),
  handle => cancelAnimationFrame(handle),
  { minIntervalMs: 80, now: () => performance.now(), setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: id => clearTimeout(id) });


function renderMessageAttachments(message) {
  const images = Array.isArray(message.images) ? message.images : [];
  const documents = Array.isArray(message.documents) ? message.documents : [];
  const items = [
    ...images.map((item) => ({ filename: item.filename || 'Image', label: String(item.mediaType || 'image').replace('image/', '').toUpperCase() })),
    ...documents.map((item) => ({ filename: item.filename || 'Document', label: String(item.mediaType || 'document').split('/').pop().toUpperCase() })),
  ];
  if (!items.length) return '';
  return `<div class="msg-attachments" aria-label="Attached files">${items.map((item) => `<span class="msg-attachment">${icon('file')}<span title="${esc(item.filename)}">${esc(item.filename)}</span><small>${esc(item.label)}</small></span>`).join('')}</div>`;
}

function renderFeed() {
  if (!feedInner) return;
  if (state.loadingSession) {
    const title = state.sessionTitleById.get(state.activeId) || `Session ${String(state.activeId || '').slice(0, 8)}`;
    feedInner.innerHTML = `<div class="session-loading" role="status" aria-live="polite">${activityLoaderMarkup('Loading session')}<strong>Loading ${esc(title)}</strong><span>Restoring conversation and live activity…</span></div>`;
    return;
  }
  const wasAtBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 90;
  const oldTop = feed.scrollTop;
  const outputByCall = new Map();
  for (const message of state.messages) if (message.role === 'tool' && message.tool_call_id) outputByCall.set(message.tool_call_id, message);
  const items = [];
  const liveTurn = Boolean(state.localRunning || state.status?.running || state.runState === 'running');
  const orderedLive = projectTransientTranscriptBlocks(state.messages, state.liveBlocks, { preservePersistedTools: liveTurn });
  const orderedToolIds = new Set(orderedLive.filter(block => block?.type === 'tool').map(block => String(block.callId)));
  const placement = planLiveTranscriptPlacement(state.messages, state.pendingPrompt, liveTurn);
  const messagesBeforeCurrentTurn = placement.before;
  const currentTurnMessages = placement.after;
  const hasOrderedLiveTurn = liveTurn && orderedLive.length > 0;
  const liveTimelineHtml = hasOrderedLiveTurn ? renderLiveTranscriptBlocks(orderedLive, liveTurn, outputByCall) : '';
  let toolIndex = 0;

  const renderCanonicalMessage = (message, index, { deferToolCalls = false } = {}) => {
    if (!message || message.role === 'system') return;
    if (message.role === 'user') {
      const media = renderMessageAttachments(message);
      items.push(`<div class="msg msg-user" data-message-index="${index}">${renderMarkdown(message.content || '')}${media}</div>`);
    } else if (message.role === 'assistant') {
      if (message.content) items.push(`<div class="msg msg-agent" data-message-index="${index}">${renderMarkdown(message.content)}</div>`);
      if (message.reasoning && String(message.reasoning).trim()) items.push(`<details class="reasoning"><summary>Reasoning / activity details</summary><div class="reasoning-body">${esc(String(message.reasoning).trim())}</div></details>`);
      if (Array.isArray(message.tool_calls)) {
        for (const call of message.tool_calls) {
          toolIndex++;
          if (hasOrderedLiveTurn && orderedToolIds.has(String(call.id))) continue;
          const card = renderToolCard(call, index, outputByCall.get(call.id));
          if (deferToolCalls) deferredCurrentTurnItems.push(card);
          else items.push(card);
        }
      }
    } else if (message.role === 'tool' && !message.tool_call_id) {
      const card = renderToolCard({ id: `tool-${index}`, function: { name: message.name || 'Tool', arguments: '{}' } }, index, message);
      if (deferToolCalls) deferredCurrentTurnItems.push(card);
      else items.push(card);
    }
  };

  const deferredCurrentTurnItems = [];
  for (let index = 0; index < messagesBeforeCurrentTurn.length; index++) {
    renderCanonicalMessage(messagesBeforeCurrentTurn[index], index);
  }

  if (placement.pendingAfterCanonical) {
    items.push(`<div class="msg msg-user" data-pending-prompt="true">${renderMarkdown(placement.pendingPrompt)}</div>`);
    if (liveTurn) items.push(`<div class="live-transcript" id="liveTranscript">${liveTimelineHtml}</div>`);
  } else {
    // When the prompt is already durable, anchor the live stream after that
    // user message and before partial assistant/tool snapshots for this turn.
    if (liveTurn) items.push(`<div class="live-transcript" id="liveTranscript">${liveTimelineHtml}</div>`);
  }

  for (let offset = 0; offset < currentTurnMessages.length; offset++) {
    const message = currentTurnMessages[offset];
    const index = messagesBeforeCurrentTurn.length + offset;
    if (hasOrderedLiveTurn) {
      // Foreground text/reasoning snapshots are already represented by the
      // ordered stream above. Only calls that never received a live start frame
      // are retained as a safe fallback after that stream.
      if (message?.role === 'assistant' && Array.isArray(message.tool_calls)) {
        for (const call of message.tool_calls) {
          if (!orderedToolIds.has(String(call.id))) deferredCurrentTurnItems.push(renderToolCard(call, index, outputByCall.get(call.id)));
        }
      } else if (message?.role === 'tool' && !message.tool_call_id) {
        deferredCurrentTurnItems.push(renderToolCard({ id: `tool-${index}`, function: { name: message.name || 'Tool', arguments: '{}' } }, index, message));
      }
      continue;
    }
    renderCanonicalMessage(message, index);
  }

  if (!hasOrderedLiveTurn && orderedLive.length) {
    // After the run settles, canonical messages lead. Keep any still-unprojected
    // stream suffix as a recovery fallback until the next snapshot catches up.
    items.push(`<div class="live-transcript" id="liveTranscript">${renderLiveTranscriptBlocks(orderedLive, false, outputByCall)}</div>`);
  }

  items.push(...deferredCurrentTurnItems);

  // Durable tool records can arrive without an ephemeral start frame (for
  // example after reconnect). Append only those not already placed in the
  // ordered transcript; their canonical position takes over at settle.
  for (const liveCall of projectTransientToolCalls(state.messages, state.liveToolCalls)) {
    if (orderedToolIds.has(String(liveCall.id))) continue;
    const call = { id: liveCall.id, function: { name: liveCall.name, arguments: liveCall.argumentsRaw || '{}' } };
    const output = liveCall.output ? { content: liveCall.output } : outputByCall.get(String(liveCall.id)) || null;
    items.push(renderToolCard(call, `live-${liveCall.id}`, output, liveCall));
  }

  if (liveTurn) {
    const stage = state.runLabel || 'Working';
    if ($('#runbar')?.hidden) items.push(`<div class="live-stage" id="liveStage" role="status" aria-live="polite"><span class="live-stage-loader">${activityLoaderMarkup(stage)}</span><span class="live-stage-label">${esc(stage)}</span><small>Live activity</small></div>`);
  }
  const pending = state.pendingInteractions.filter((item) => item.status === 'pending');
  items.push(...pending.map(renderInteraction));
  const proofs = recentProofs();
  if (proofs.length) items.push(`<div class="proofs">${proofs.map((proof) => `<span class="proof" data-s="${proof.ok ? 'success' : 'error'}">${icon(proof.ok ? 'check' : 'x')}${esc(proof.label)}</span>`).join('')}</div>`);
  if (!items.length) {
    feedInner.innerHTML = '<div class="empty empty-transcript" id="feedEmpty"><strong>Start with a prompt</strong><p>TermAgent will show messages, tool activity, permissions and verified changes here.</p></div>';
  } else {
    feedInner.innerHTML = items.join('');
  }
  if (wasAtBottom || lastRenderSession !== state.activeId) feed.scrollTop = feed.scrollHeight;
  else feed.scrollTop = oldTop;
  $('#jump').classList.toggle('is-visible', feed.scrollHeight - feed.scrollTop - feed.clientHeight > 160);
}

function recentProofs() {
  const events = state.historyEvents.filter((event) => event.kind === 'session.verification.completed').slice(-3);
  return events.map((event) => {
    const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
    const ok = payload.ok !== false && payload.status !== 'failed' && payload.status !== 'error';
    const label = payload.command ? truncate(String(payload.command), 48) : payload.message ? truncate(String(payload.message), 48) : ok ? 'Verification complete' : 'Verification failed';
    return { ok, label };
  });
}

function renderPendingSheetBody(pending) {
  return pending.map((item) => `<div class="sheet-item"><strong>${item.kind === 'permission' ? `Permission · ${esc(item.tool)} ${esc(item.action)}` : 'Question from TermAgent'}</strong><p>${item.kind === 'permission' ? esc((item.resources || []).join(', ')) : esc((item.questions || []).map((question) => question.question).join(' · '))}</p><small>Request ${esc(item.requestId)}</small><div class="item-actions"><button class="btn" data-action="jump-interaction" data-request-id="${esc(item.requestId)}" type="button">Review in session</button></div></div>`).join('');
}

function renderInteractionsSummary() {
  const pending = state.pendingInteractions.filter((item) => item.status === 'pending');
  const btn = $('#permBtn');
  const small = btn ? $('.row-copy small', btn) : null;
  if (small) small.textContent = pending.length ? `${pending.length} waiting for a response` : 'No pending requests';
  btn?.setAttribute('aria-label', pending.length ? `${pending.length} pending permissions or questions` : 'No pending permission or question requests');
  if (state.sheetKind === 'pending' && sheet.classList.contains('is-open')) {
    if (!pending.length) closeSheet();
    else $('#sheetBody').innerHTML = renderPendingSheetBody(pending);
  }
}
function formatCompact(value) {
  const n = Number(value || 0);
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1).replace(/\.0$/, '')}k` : String(n);
}
function truncate(value, max = 140) { const text = String(value ?? '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max - 1)}…` : text; }

$('#stopBtn').addEventListener('click', async () => {
  if (!state.activeId || !state.client) return;
  $('#stopBtn').disabled = true;
  state.stopRequested = true;
  try {
    const result = await state.client.abort(state.activeId);
    if (result?.result?.interrupted === false) { state.stopRequested = false; toast('No active run to stop'); }
    else toast('Stop requested');
    setTimeout(() => { $('#stopBtn').disabled = false; }, 800);
  } catch (error) { toast(error.message || 'Stop request failed'); $('#stopBtn').disabled = false; }
});

$('#composer').addEventListener('submit', (event) => { event.preventDefault(); void submitPrompt(); });
const input = $('#input');
const sendButton = $('#send');
function resizeInput() {
  input.style.height = 'auto';
  input.style.height = `${Math.min(168, Math.max(48, input.scrollHeight))}px`;
}
input.addEventListener('input', () => {
  sendButton.disabled = !input.value.trim() && !state.promptAttachments.length;
  resizeInput();
  updateSlash();
});
input.addEventListener('keydown', (event) => {
  if (!slashEl.hidden && state.slashItems.length) {
    if (event.key === 'ArrowDown') { event.preventDefault(); state.slashIndex = (state.slashIndex + 1) % state.slashItems.length; renderSlash(); return; }
    if (event.key === 'ArrowUp') { event.preventDefault(); state.slashIndex = (state.slashIndex - 1 + state.slashItems.length) % state.slashItems.length; renderSlash(); return; }
    if (event.key === 'Escape') { hideSlash(); return; }
    if (event.key === 'Enter' && !event.shiftKey && !mobilePointer.matches) {
      event.preventDefault(); const item = state.slashItems[state.slashIndex]; if (item) { input.value = item.command; hideSlash(); void executeSlash(item.command); } return;
    }
  }
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void submitPrompt(); }
  else if (event.key === 'Enter' && !event.shiftKey && !mobilePointer.matches) { event.preventDefault(); void submitPrompt(); }
});

const SLASH_COMMANDS = [
  { command: '/auto', label: 'Autonomous run', desc: 'Run a task through plan → build → verify → iterate' },
  { command: '/goal', label: 'Goal loop', desc: 'Keep working until an objective is judged met (pause|resume|clear)' },
  { command: '/swarm', label: 'Parallel swarm', desc: 'Coordinate 2–4 non-overlapping parallel worker agents' },
  { command: '/teamwork', label: 'Team pipeline', desc: 'Run researcher/planner → coder → reviewer → tester' },
  { command: '/review', label: 'Code review', desc: 'Read-only bug-focused review of diff, commit, branch, or PR' },
  { command: '/init', label: 'Init AGENTS.md', desc: 'Investigate the repo and create or update AGENTS.md' },
  { command: '/worktree', label: 'Git worktrees', desc: 'List, create, remove, or prune managed git worktrees' },
  { command: '/home-memory', label: 'Home memory', desc: 'Inspect, search, write, or maintain personal cross-project memory' },
  { command: '/btw', label: 'Side question', desc: 'Ask a read-only question without polluting the main session' },
  { command: '/compact', label: 'Compact context', desc: 'Summarize older conversation context' },
  { command: '/undo', label: 'Undo last turn', desc: 'Restore the previous workspace snapshot' },
  { command: '/redo', label: 'Redo last turn', desc: 'Reapply the reverted turn' },
  { command: '/new', label: 'New session', desc: 'Create a separate session' },
  { command: '/tasks', label: 'Inspect tasks', desc: 'View background and verification tasks' },
  { command: '/checkpoints', label: 'Checkpoints', desc: 'Inspect and restore saved checkpoints' },
  { command: '/memory', label: 'Project memory', desc: 'Inspect, search, verify, export and import project knowledge' },
  { command: '/context', label: 'Context usage', desc: 'Show token budget and workspace' },
  { command: '/usage', label: 'Provider usage', desc: 'Show durable provider token history for this session' },
  { command: '/theme', label: 'Theme', desc: 'Choose dark, light or system' },
  { command: '/focus', label: 'Focus mode', desc: 'Hide navigation and the inspector' },
  { command: '/help', label: 'Commands', desc: 'Show supported Web View actions' },
];
function updateSlash() {
  const value = input.value;
  if (!value.startsWith('/') || value.includes('\n')) return hideSlash();
  const query = value.toLowerCase();
  state.slashItems = SLASH_COMMANDS.filter((item) => item.command.startsWith(query) || item.label.toLowerCase().includes(query.slice(1)));
  state.slashIndex = 0;
  if (!state.slashItems.length) return hideSlash();
  slashEl.hidden = false;
  renderSlash();
}
function renderSlash() {
  slashEl.hidden = !state.slashItems.length;
  slashEl.innerHTML = state.slashItems.map((item, index) => `<button type="button" role="option" aria-selected="${index === state.slashIndex}" data-slash="${esc(item.command)}"><b>${esc(item.command)}</b><span>${esc(item.desc)}</span></button>`).join('');
}
function hideSlash() { slashEl.hidden = true; state.slashItems = []; }
slashEl.addEventListener('click', (event) => {
  const button = event.target.closest('[data-slash]');
  if (!button) return;
  input.value = button.dataset.slash;
  sendButton.disabled = false;
  hideSlash();
  void executeSlash(input.value);
});

function promptToolActivity(name) {
  const tool = String(name || '').toLowerCase();
  if (['task', 'background_agent', 'parallel_agents'].includes(tool)) return 'Delegating to subagents';
  if (['read_file', 'list_files', 'grep', 'glob', 'repo_map', 'search_files', 'find_files', 'web_search'].includes(tool)) return 'Exploring workspace';
  if (['write_file', 'edit_file', 'apply_patch', 'delete_file'].includes(tool)) return 'Editing files';
  if (tool === 'bash' || tool === 'shell') return 'Running terminal command';
  if (tool.includes('test') || tool === 'verify') return 'Running verification';
  return `Using ${name || 'tool'}`;
}

function handlePromptStreamFrame(frame, sessionId) {
  if (sessionId !== state.activeId || !frame) return;
  const payload = frame.data && typeof frame.data === 'object' ? frame.data : {};
  if (frame.event === 'heartbeat') {
    state.lastHeartbeat = Date.now();
    return;
  }
  if (frame.event === 'status') {
    setRunLabel(String(payload.message || 'Working'));
    return;
  }
  if (frame.event === 'text') {
    state.liveBlocks = appendLiveTranscriptDelta(state.liveBlocks, 'text', payload.delta, state.liveStreamId);
    setRunLabel('Generating response');
    liveTranscriptScheduler.schedule();
    return;
  }
  if (frame.event === 'reasoning') {
    state.liveBlocks = appendLiveTranscriptDelta(state.liveBlocks, 'reasoning', payload.delta, state.liveStreamId);
    liveTranscriptScheduler.schedule();
    return;
  }
  if (frame.event === 'tool_start') {
    const name = String(payload.name || 'Tool');
    state.liveToolCalls = upsertLiveToolCall(state.liveToolCalls, payload, { state: 'running' });
    state.liveBlocks = upsertLiveTranscriptToolBlock(state.liveBlocks, payload.callId, Date.now());
    const label = promptToolActivity(name);
    setRunLabel(label);
    upsertActivity({ key: payload.callId ? `tool:${payload.callId}` : `tool:${name}:${truncate(toolSummary(name, payload.args), 80)}`, title: label, sub: truncate(toolSummary(name, payload.args), 140), at: Date.now(), s: 'running', eventId: String(payload.callId || `live-${Date.now()}`) });
    renderActivity();
    liveTranscriptScheduler.schedule();
    return;
  }
  if (frame.event === 'tool_end') {
    const name = String(payload.name || 'Tool');
    const metadata = payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : {};
    const lifecycle = metadata.toolLifecycle && typeof metadata.toolLifecycle === 'object' ? metadata.toolLifecycle : {};
    const output = String(payload.output || '');
    const displayOutput = typeof metadata.toolOutput?.text === 'string' ? metadata.toolOutput.text : output;
    const denied = /permission denied|denied by permission/i.test(output);
    const failed = denied || lifecycle.state === 'error' || lifecycle.state === 'interrupted' || Boolean(lifecycle.error);
    state.liveToolCalls = upsertLiveToolCall(state.liveToolCalls, {
      ...payload, callId: payload.callId || lifecycle.callId, name, metadata,
    }, { state: lifecycle.state || (failed ? 'error' : 'completed'), output: displayOutput, error: lifecycle.error, outcome: lifecycle.outcome });
    upsertActivity({
      key: (payload.callId || lifecycle.callId) ? `tool:${payload.callId || lifecycle.callId}` : `tool:${name}:latest`,
      title: `${name} · ${denied ? 'permission denied' : failed ? 'failed' : 'completed'}`,
      sub: truncate(output, 140), at: Date.now(), s: failed ? 'error' : 'done',
      eventId: String(payload.callId || `result-${Date.now()}`),
    });
    if (denied) setRunLabel(`Permission denied for ${name}`);
    else setRunLabel('Thinking');
    renderActivity();
    liveTranscriptScheduler.schedule();
    return;
  }
  if (frame.event === 'question') {
    setRunLabel('Waiting for your answer');
    scheduleRefresh();
    return;
  }
  if (frame.event === 'error') {
    throw new Error(String(payload.message || 'Prompt stream failed'));
  }
}

async function submitPrompt() {
  const override = state.nextPromptOverride;
  state.nextPromptOverride = null;
  const attachments = override ? [] : state.promptAttachments;
  const hasAttachments = attachments.length > 0;
  const prompt = (override?.prompt ?? input.value).trim() || (hasAttachments ? 'Please review the attached images and documents.' : '');
  if (!prompt || !state.client || !state.activeId) return;
  hideSlash();
  if (!override && prompt.startsWith('/') && SLASH_COMMANDS.some((item) => item.command === prompt.split(/\s+/)[0])) {
    if (hasAttachments) { toast('Send attachments separately from slash commands'); return; }
    input.value = ''; sendButton.disabled = true; resizeInput();
    return executeSlash(prompt);
  }
  const effectiveMode = override?.mode || (state.mode === 'Ask' ? 'explore' : state.mode.toLowerCase());
  const isAutonomous = Boolean(override?.autonomous);
  const orchestration = override?.orchestration;
  const goal = override?.goal;
  const wasBusy = Boolean(state.status?.running || state.localRunning || state.runState === 'running');
  if (wasBusy && hasAttachments) {
    toast('Attachments cannot be queued yet. Wait for the active run to finish, then send them.');
    return;
  }
  if (wasBusy && goal) {
    toast('A run is already active. Wait or interrupt before starting or resuming a goal.');
    return;
  }
  input.value = ''; sendButton.disabled = true; resizeInput();
  if (wasBusy) {
    try {
      const queueOpts = (isAutonomous || orchestration)
        ? { mode: effectiveMode, autonomous: isAutonomous, ...(orchestration ? { orchestration } : {}) }
        : undefined;
      await state.client.enqueue(state.activeId, prompt, queueOpts);
      toast(orchestration ? `/${orchestration} task added to the session queue` : (isAutonomous ? 'Autonomous task added to the session queue' : 'Added to the session queue'));
      await refreshCurrent();
    } catch (error) { toast(error.message || 'Could not queue prompt'); input.value = prompt; sendButton.disabled = false; resizeInput(); }
    return;
  }
  const mediaPayload = {
    ...(attachments.some(item => item.kind === 'image') ? { images: attachments.filter(item => item.kind === 'image').map(({ kind, id, size, ...item }) => item) } : {}),
    ...(attachments.some(item => item.kind === 'document') ? { documents: attachments.filter(item => item.kind === 'document').map(({ kind, id, size, ...item }) => item) } : {}),
  };
  state.promptAttachments = [];
  renderPromptAttachments();
  state.pendingPrompt = override?.displayPrompt || prompt;
  state.lastPrompt = override?.displayPrompt || prompt;
  state.stopRequested = false;
  state.localRunning = true;
  state.runHasState = true;
  state.runState = 'running';
  state.runError = '';
  state.runStartedAt = Date.now();
  state.runEndedAt = 0;
  state.runLabel = goal
    ? (goal.action === 'resume' ? 'Goal loop · resuming' : 'Goal loop · round 1')
    : orchestration
      ? `/${orchestration} · coordinating`
      : (isAutonomous ? 'Autonomous run · planning' : 'Preparing workspace context');
  state.liveBlocks = [];
  state.liveToolCalls = new Map();
  state.liveStreamId = '';
  renderAll();
  const promptSessionId = state.activeId;
  let receivedDone = false;
  state.promptStreamActive = true;
  try {
    const streamOpts = {
      mode: effectiveMode,
      autonomous: isAutonomous,
      ...(orchestration ? { orchestration } : {}),
      ...(goal ? { goal } : {}),
      ...mediaPayload,
    };
    for await (const frame of state.client.streamPrompt(promptSessionId, prompt, streamOpts)) {
      handlePromptStreamFrame(frame, promptSessionId);
      if (frame.event === 'done') receivedDone = true;
    }
    if (!receivedDone && !state.stopRequested) throw new Error('The prompt stream ended before the run completed.');
    state.localRunning = false;
    state.runState = state.runState === 'running' ? 'done' : state.runState;
    state.runEndedAt = Date.now();
    state.pendingPrompt = '';
    await refreshCurrent();
  } catch (error) {
    if (error instanceof TermAgentError && error.status === 409 && !goal) {
      try {
        const queueOpts = (isAutonomous || orchestration)
          ? { mode: effectiveMode, autonomous: isAutonomous, ...(orchestration ? { orchestration } : {}) }
          : undefined;
        await state.client.enqueue(state.activeId, prompt, queueOpts);
        state.localRunning = false;
        state.runState = 'running';
        state.pendingPrompt = '';
        toast(orchestration ? `Session is busy. /${orchestration} task queued instead.` : (isAutonomous ? 'Session is busy. Autonomous task queued instead.' : 'Session is already working. Prompt queued instead.'));
        await refreshCurrent();
        return;
      } catch (queueError) { error = queueError; }
    }
    state.localRunning = false;
    state.runState = state.stopRequested ? 'stopped' : 'error';
    state.runError = state.stopRequested ? '' : String(error?.message || 'Prompt failed');
    state.runEndedAt = Date.now();
    state.pendingPrompt = '';
    if (hasAttachments && !state.promptAttachments.length) {
      state.promptAttachments = attachments;
      renderPromptAttachments();
      sendButton.disabled = !input.value.trim() && !state.promptAttachments.length;
    }
    await refreshCurrent().catch(() => {});
    toast(state.stopRequested ? 'Run interrupted' : (error.message || 'Prompt failed'));
    state.stopRequested = false;
    renderAll();
  } finally {
    state.promptStreamActive = false;
    state.promptStreamSuppressUntil = Date.now() + 2_000;
  }
}

async function executeSlash(value) {
  const trimmed = String(value).trim();
  const [command, ...args] = trimmed.split(/\s+/);
  try {
    switch (command) {
      case '/auto': {
        const task = trimmed.slice('/auto'.length).trim();
        if (!task) { input.value = '/auto '; sendButton.disabled = true; resizeInput(); input.focus(); toast('Usage: /auto <task>'); return; }
        state.nextPromptOverride = { prompt: task, mode: 'build', autonomous: true };
        await submitPrompt();
        break;
      }
      case '/goal': {
        const rawArg = trimmed.slice('/goal'.length).trim();
        const lower = rawArg.toLowerCase();
        if (!rawArg || lower === 'status') {
          const { goal } = await state.client.getGoal(state.activeId);
          toast(goal ? `Goal ${goal.status} (${goal.rounds}/${goal.maxRounds}): ${goal.objective}${goal.reason ? ` — ${goal.reason}` : ''}` : 'No goal set. Usage: /goal <objective> [--max-rounds N] | pause | resume | clear');
          break;
        }
        if (lower === 'pause') {
          const { goal } = await state.client.pauseGoal(state.activeId);
          toast(`Goal paused (${goal.rounds}/${goal.maxRounds})`);
          break;
        }
        if (lower === 'clear') {
          await state.client.clearGoal(state.activeId);
          toast('Goal cleared');
          break;
        }
        if (lower === 'resume') {
          state.nextPromptOverride = { prompt: 'Resume goal', displayPrompt: '/goal resume', mode: 'build', autonomous: false, goal: { action: 'resume' } };
          await submitPrompt();
          break;
        }
        let maxRounds;
        let objective = rawArg;
        const lead = /^--max-rounds(?:=|\s+)(\S+)(?:\s+([\s\S]*))?$/i.exec(objective);
        const trail = !lead ? /^([\s\S]+?)\s+--max-rounds(?:=|\s+)(\S+)$/i.exec(objective) : null;
        if (lead) { maxRounds = Number(lead[1]); objective = (lead[2] || '').trim(); }
        else if (trail) { maxRounds = Number(trail[2]); objective = (trail[1] || '').trim(); }
        if (!objective) { toast('Usage: /goal <objective> [--max-rounds N] | pause | resume | clear'); break; }
        if (maxRounds !== undefined && (!Number.isInteger(maxRounds) || maxRounds < 1 || maxRounds > 100)) {
          toast('Goal --max-rounds must be an integer between 1 and 100'); break;
        }
        state.nextPromptOverride = {
          prompt: objective,
          displayPrompt: `/goal ${rawArg}`,
          mode: 'build',
          autonomous: false,
          goal: { action: 'start', ...(maxRounds !== undefined ? { maxRounds } : {}) },
        };
        await submitPrompt();
        break;
      }
      case '/swarm': {
        const rawArg = trimmed.slice('/swarm'.length).trim();
        const taskOnly = rawArg.replace(/^--agents(?:=|\s+)\S+\s*/i, '').trim();
        if (!taskOnly) { input.value = '/swarm '; sendButton.disabled = true; resizeInput(); input.focus(); toast('Usage: /swarm [--agents 2-4] <task>'); return; }
        state.nextPromptOverride = { prompt: rawArg, displayPrompt: `/swarm ${rawArg}`, mode: 'build', autonomous: true, orchestration: 'swarm' };
        await submitPrompt();
        break;
      }
      case '/teamwork': {
        const rawArg = trimmed.slice('/teamwork'.length).trim();
        const planOnly = /^--plan-only(?:\s+|$)/i.test(rawArg);
        const taskOnly = rawArg.replace(/^--plan-only\s*/i, '').trim();
        if (!taskOnly) { input.value = '/teamwork '; sendButton.disabled = true; resizeInput(); input.focus(); toast('Usage: /teamwork [--plan-only] <task>'); return; }
        state.nextPromptOverride = { prompt: rawArg, displayPrompt: `/teamwork ${rawArg}`, mode: planOnly ? 'plan' : 'build', autonomous: !planOnly, orchestration: 'teamwork' };
        await submitPrompt();
        break;
      }
      case '/review': {
        const target = trimmed.slice('/review'.length).trim();
        state.nextPromptOverride = { prompt: target || 'working tree', displayPrompt: target ? `/review ${target}` : '/review', mode: 'explore', autonomous: false, orchestration: 'review' };
        await submitPrompt();
        break;
      }
      case '/init': {
        const focus = trimmed.slice('/init'.length).trim();
        state.nextPromptOverride = { prompt: focus || 'repository defaults', displayPrompt: focus ? `/init ${focus}` : '/init', mode: 'build', autonomous: false, orchestration: 'init' };
        await submitPrompt();
        break;
      }
      case '/worktree': {
        const action = (args[0] || 'list').toLowerCase();
        if (action === 'list') {
          const res = await state.client.listWorktrees();
          toast(res.entries.length ? res.entries.map(e => `${e.branch || '(detached)'} · ${e.directory}`).join(' | ') : 'No git worktrees found');
        } else if (action === 'create') {
          let name; let branch; let from;
          for (let i = 1; i < args.length; i++) {
            if (args[i] === '--branch' && args[i + 1]) { branch = args[++i]; continue; }
            if (args[i] === '--from' && args[i + 1]) { from = args[++i]; continue; }
            if (!args[i].startsWith('--') && !name) name = args[i];
          }
          const created = await state.client.createWorktree({ name, branch, from });
          toast(`Created worktree: ${created.directory}`);
        } else if (action === 'remove' || action === 'rm') {
          const force = args.includes('--force');
          const target = args.slice(1).find(p => !p.startsWith('--'));
          if (!target) { toast('Usage: /worktree remove <name-or-path> [--force]'); break; }
          const removed = await state.client.removeWorktree({ target, force });
          toast(`Removed worktree: ${removed.directory}`);
        } else if (action === 'prune') {
          const res = await state.client.pruneWorktrees();
          toast(`Pruned ${res.pruned} stale worktree record(s)`);
        } else {
          toast('Usage: /worktree [list|create [name] [--branch <branch>] [--from <ref>]|remove <name-or-path> [--force]|prune]');
        }
        break;
      }
      case '/home-memory': {
        const action = (args[0] || 'status').toLowerCase();
        if (action === 'status') {
          const st = await state.client.homeMemoryStatus();
          toast(`Home memory (${st.enabled ? 'on' : 'off'}): ${st.counts.total} files at ${st.rootDir}`);
        } else if (action === 'list') {
          const { entries } = await state.client.homeMemoryList(args[1]);
          toast(entries.length ? entries.map(e => e.relativePath).join(', ') : 'Home memory is empty');
        } else if (action === 'search') {
          const q = args.slice(1).join(' ').trim();
          if (!q) { toast('Usage: /home-memory search <query>'); break; }
          const { hits } = await state.client.homeMemorySearch(q);
          toast(hits.length ? `${hits.length} hit(s): ${hits.slice(0, 3).map(h => h.relativePath).join(', ')}` : 'No matching home-memory notes');
        } else if (action === 'maintain') {
          const res = await state.client.homeMemoryMaintain(args.includes('--force'));
          if (!res.due) toast(res.initializedWatermark ? 'Initialized maintenance watermark' : 'Maintenance not due yet');
          else if (res.prompt) {
            state.nextPromptOverride = { prompt: res.prompt, displayPrompt: '/home-memory maintain', mode: 'build', autonomous: false };
            await submitPrompt();
          }
        } else {
          toast('Usage: /home-memory [status|list [scope]|search <query>|maintain [--force]]');
        }
        break;
      }
      case '/btw': {
        const question = trimmed.slice('/btw'.length).trim();
        if (!question) {
          const { entries } = await state.client.getSideThread(state.activeId);
          toast(entries.length ? entries.slice(-2).map(e => `Q: ${e.question.slice(0, 60)} → ${e.answer.slice(0, 120)}`).join(' | ') : 'No /btw side questions yet. Usage: /btw <question> | clear');
          break;
        }
        if (question.toLowerCase() === 'clear') {
          await state.client.clearSideThread(state.activeId);
          toast('Side thread cleared');
          break;
        }
        toast('Asking /btw side question…');
        const { entry } = await state.client.askSideThread(state.activeId, question);
        toast(`/btw: ${entry.answer.slice(0, 220)}`);
        break;
      }
      case '/compact': await state.client.compact(state.activeId); toast('Context compacted'); await refreshCurrent(); break;
      case '/undo': if (!confirm('Undo the last turn and restore its workspace snapshot?')) return; await state.client.undo(state.activeId); toast('Last turn undone'); await refreshCurrent(); break;
      case '/redo': await state.client.redo(state.activeId); toast('Last turn restored'); await refreshCurrent(); break;
      case '/new': await createSession(); break;
      case '/tasks': await openTasks(); break;
      case '/subagents': await openSubagents(); break;
      case '/checkpoints': await openCheckpoints(); break;
      case '/memory': await openMemory(args.length ? { query: args.join(' ') } : {}); break;
      case '/context': openContext(); break;
      case '/usage': openContext({ showUsage: true }); break;
      case '/theme': openTheme(); break;
      case '/focus': toggleFocus(); break;
      case '/help': openHelp(); break;
      default: if (trimmed) { input.value = value; sendButton.disabled = false; toast('Unknown command. Use /help for supported actions.'); }
    }
  } catch (error) { toast(error.message || `Command ${command} failed`); }
}

$('#modeBtn').addEventListener('click', () => {
  const modes = ['Build', 'Plan', 'Ask'];
  state.mode = modes[(modes.indexOf(state.mode) + 1) % modes.length];
  $('#modeLabel').textContent = state.mode;
  $('#modeBtn').setAttribute('aria-label', `Mode: ${state.mode}. Tap to change.`);
  toast(`Mode: ${state.mode}${state.mode === 'Ask' ? ' · read-only exploration' : ''}`);
});
$('#attachBtn').addEventListener('click', () => $('#attachmentInput').click());
$('#attachmentInput').addEventListener('change', async (event) => {
  const files = [...(event.target.files || [])];
  event.target.value = '';
  if (!files.length) return;
  const supportedImages = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
  const supportedDocuments = new Set([
    'application/pdf', 'text/csv', 'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/html', 'text/plain', 'text/markdown',
  ]);
  const existingBytes = state.promptAttachments.reduce((total, item) => total + item.size, 0);
  let imageCount = state.promptAttachments.filter(item => item.kind === 'image').length;
  let documentCount = state.promptAttachments.filter(item => item.kind === 'document').length;
  let totalBytes = existingBytes;
  const additions = [];
  try {
    for (const file of files) {
      const mediaType = String(file.type || '').toLowerCase();
      const kind = supportedImages.has(mediaType) ? 'image' : supportedDocuments.has(mediaType) ? 'document' : '';
      if (!kind) throw new Error(`${file.name || 'File'} has an unsupported type`);
      if (kind === 'image' && ++imageCount > 20) throw new Error('A Bedrock prompt can contain at most 20 images');
      if (kind === 'document' && ++documentCount > 5) throw new Error('A Bedrock prompt can contain at most five documents');
      const fileLimit = kind === 'image' ? 3_750_000 : 4_500_000;
      if (!file.size || file.size > fileLimit) throw new Error(`${file.name || 'File'} exceeds the ${(fileLimit / 1_000_000).toFixed(2)} MB ${kind} limit`);
      totalBytes += file.size;
      if (totalBytes > 8 * 1024 * 1024) throw new Error('Combined attachments cannot exceed 8 MiB');
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
      }
      additions.push({
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
        kind, mediaType, data: btoa(binary), filename: file.name.slice(0, 200), size: file.size,
      });
    }
    state.promptAttachments = [...state.promptAttachments, ...additions];
    renderPromptAttachments();
    sendButton.disabled = !input.value.trim() && !state.promptAttachments.length;
  } catch (error) { toast(error.message || 'Could not read attachment'); }
});
$('#attachmentTray').addEventListener('click', (event) => {
  const button = event.target.closest('[data-remove-attachment]');
  if (!button) return;
  state.promptAttachments = state.promptAttachments.filter(item => item.id !== button.dataset.removeAttachment);
  renderPromptAttachments();
  sendButton.disabled = !input.value.trim() && !state.promptAttachments.length;
});
function renderPromptAttachments() {
  const tray = $('#attachmentTray');
  if (!tray) return;
  tray.hidden = !state.promptAttachments.length;
  tray.innerHTML = state.promptAttachments.map(item => `<div class="attachment-chip"><span>${icon(item.kind === 'image' ? 'image' : 'file-text')}</span><span title="${esc(item.filename)}">${esc(item.filename)}</span><small>${(item.size / 1024).toFixed(0)} KB</small><button type="button" data-remove-attachment="${esc(item.id)}" aria-label="Remove ${esc(item.filename)}">${icon('x')}</button></div>`).join('');
}

function toggleFocus() {
  state.focus = !state.focus;
  localStore.set('termagent:webview:focus', state.focus ? '1' : '0');
  document.body.classList.toggle('is-focus', state.focus);
  toast(state.focus ? 'Focus mode enabled' : 'Focus mode disabled');
}
function openTheme() {
  openSheet('Appearance', `<p class="sheet-note">Choose a theme. The preference is local to this browser.</p><div class="seg" style="grid-template-columns:repeat(3,1fr)"><button type="button" data-theme-choice="dark" aria-pressed="${state.theme === 'dark'}">Dark</button><button type="button" data-theme-choice="light" aria-pressed="${state.theme === 'light'}">Light</button><button type="button" data-theme-choice="system" aria-pressed="${state.theme === 'system'}">System</button></div>`);
}
function openOptions() {
  openSheet('Options', `
    <p class="sheet-group">Session</p>
    <button class="sheet-action" type="button" data-action="compact"><span>Compact context<small>Free context space while preserving recent work</small></span>${icon('chevron-right')}</button>
    <button class="sheet-action" type="button" data-action="undo"><span>Undo last turn<small>Restore the previous workspace snapshot</small></span>${icon('chevron-right')}</button>
    <button class="sheet-action" type="button" data-action="redo"><span>Redo last turn<small>Reapply the last reverted turn</small></span>${icon('chevron-right')}</button>
    <button class="sheet-action" type="button" data-action="checkpoint"><span>Create checkpoint<small>Save a named recovery point</small></span>${icon('chevron-right')}</button>
    <p class="sheet-group">Workspace</p>
    <button class="sheet-action" type="button" data-action="subagents">Subagents<small>Delegated agents, live activity and child conversations</small>${icon('chevron-right')}</button>
    <button class="sheet-action" type="button" data-action="tasks">Tasks and output${icon('chevron-right')}</button>
    <button class="sheet-action" type="button" data-action="checkpoints">Checkpoints${icon('chevron-right')}</button>
    <button class="sheet-action" type="button" data-action="mcp">MCP servers${icon('chevron-right')}</button>
    <button class="sheet-action" type="button" data-action="extensions">Extensions (Plugins &amp; Skills)${icon('chevron-right')}</button>
    <button class="sheet-action" type="button" data-action="automations">Automations &amp; Health${icon('chevron-right')}</button>
    <button class="sheet-action" type="button" data-action="telegram">Telegram companion${icon('chevron-right')}</button>
    <button class="sheet-action" type="button" data-action="context">Context and runtime${icon('chevron-right')}</button>
    <button class="sheet-action" type="button" data-action="theme">Appearance${icon('chevron-right')}</button>
    <button class="sheet-action" type="button" data-action="focus">${state.focus ? 'Exit focus mode' : 'Focus mode'}${icon('chevron-right')}</button>
    <button class="sheet-action" type="button" data-action="reconnect">Reconnect runtime${icon('replay')}</button>
    <p class="sheet-note">Browser controls issue the same session commands as the terminal. Tokens are not written to browser storage.</p>`);
}
$('#moreBtn').addEventListener('click', openOptions);
$('#modelChip')?.addEventListener('click', () => { void openProviderProfiles(); });
$('#permBtn').addEventListener('click', () => {
  const pending = state.pendingInteractions.filter((item) => item.status === 'pending');
  if (!pending.length) return openSheet('Permissions', '<p class="sheet-note">There are no pending permission or question requests for this session.</p>');
  openSheet('Pending requests', renderPendingSheetBody(pending), { kind: 'pending' });
});

function formatDuration(started, ended = Date.now()) {
  const seconds = Math.max(0, Math.floor((Number(ended || Date.now()) - Number(started || Date.now())) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
function subagentStatus(status) {
  return ({ queued: 'Queued', running: 'Running', exited: 'Completed', failed: 'Failed', cancelled: 'Cancelled' })[status] || String(status || 'Unknown');
}
function renderSubagentNode(node) {
  const task = node.task;
  const status = task.status;
  const duration = formatDuration(task.started, task.ended || (status === 'running' ? Date.now() : task.updated));
  const role = task.specialistRole || 'general';
  const scopes = task.scopePaths?.length ? task.scopePaths.join(', ') : 'Workspace scope';
  const activity = task.activity ? `<div class="agent-activity"><span class="agent-activity-mark" data-s="${esc(task.activity.outcome || 'running')}"></span><span><strong>${esc(task.activity.label)}</strong></span></div>` : '';
  const stats = [
    `${Number(task.runCount || 0)} ${Number(task.runCount || 0) === 1 ? 'run' : 'runs'}`,
    task.usage ? `${Number(task.usage.totalTokens || 0).toLocaleString()} tokens` : null,
    task.background ? 'background' : null,
    task.coordinated ? 'parallel group' : null,
  ].filter(Boolean).join(' · ');
  return `<article class="agent-card" data-depth="${Math.min(Number(node.depth || 0), 5)}">
    <div class="agent-card-head"><div class="agent-ident"><span class="agent-role">${esc(role)}</span><span class="agent-id">${esc(task.id.slice(0, 12))}</span></div><span class="agent-badge" data-s="${esc(status)}">${esc(subagentStatus(status))}</span></div>
    <p class="agent-prompt">${esc(task.prompt || task.result || 'No prompt recorded')}</p>
    ${activity}
    <div class="agent-meta"><span>${duration}</span><span>${esc(stats || 'No usage reported')}</span></div>
    <div class="agent-scope" title="${esc(scopes)}">${icon('folder')}<span>${esc(scopes)}</span></div>
    <div class="agent-actions"><button class="btn" type="button" data-action="subagent-details" data-task-id="${esc(task.id)}">Details</button>${['queued', 'running'].includes(status) ? `<button class="btn btn-danger" type="button" data-action="subagent-cancel" data-task-id="${esc(task.id)}">Cancel</button>` : ''}</div>
    ${node.children?.length ? `<div class="agent-children">${node.children.map(renderSubagentNode).join('')}</div>` : ''}
  </article>`;
}
function renderSubagentWorkspace(workspace) {
  const counts = workspace.counts || {};
  const summary = `<div class="agent-summary"><div><strong>${Number(counts.total || 0)}</strong><span>Agents</span></div><div><strong>${Number(counts.running || 0)}</strong><span>Running</span></div><div><strong>${Number(counts.queued || 0)}</strong><span>Queued</span></div><div><strong>${Number(counts.completed || 0)}</strong><span>Completed</span></div></div>`;
  const tree = workspace.agents?.length ? `<div class="agent-tree">${workspace.agents.map(renderSubagentNode).join('')}</div>` : '<div class="agent-empty"><strong>No subagents in this session</strong><p>When TermAgent delegates work through task, background_agent or parallel_agents, each child appears here with its role, scope and activity.</p></div>';
  return `${summary}${tree}<p class="sheet-note">This workspace observes the existing agent tasks. Terminal and browser operate on the same task records. Pause is not offered because the worker runtime does not implement a pause state.</p>`;
}
async function openSubagents() {
  const rootId = state.activeId;
  if (!rootId || !state.client) return;
  state.subagentView = 'list';
  state.subagentRootId = rootId;
  state.subagentTaskId = '';
  openSheet('Subagents', '<p class="sheet-note">Loading the delegated agent tree…</p>');
  const requestKey = state.subagentRequestKey;
  let inFlight = false;
  const current = () => requestKey === state.subagentRequestKey && sheet.classList.contains('is-open') && state.subagentView === 'list' && rootId === state.activeId;
  const refresh = async () => {
    if (!current() || inFlight) return;
    inFlight = true;
    try {
      const workspace = await state.client.listSubagents(rootId);
      if (!current()) return;
      $('#subagentCount').textContent = String(workspace.counts?.total || 0);
      $('#sheetBody').innerHTML = renderSubagentWorkspace(workspace);
    } catch (error) {
      if (current()) $('#sheetBody').innerHTML = `<p class="sheet-note">${esc(error.message || 'Could not load subagents')}</p>`;
    } finally {
      inFlight = false;
    }
  };
  await refresh();
  if (current()) state.subagentPollTimer = setInterval(() => void refresh(), 1800);
}
function renderSubagentControls(task) {
  const active = ['queued', 'running'].includes(task.status);
  if (active) return `<form class="sheet-form agent-followup" id="subagentSendForm" data-task-id="${esc(task.id)}"><label for="subagentInstruction">Send an additional instruction</label><textarea class="sheet-input" id="subagentInstruction" rows="3" required placeholder="Add context or redirect the child agent…"></textarea><button class="btn btn-block" type="submit">Send instruction</button><button class="btn btn-danger btn-block" type="button" data-action="subagent-cancel" data-task-id="${esc(task.id)}">Cancel agent</button></form>`;
  return `<form class="sheet-form agent-followup" id="subagentResumeForm" data-task-id="${esc(task.id)}"><label for="subagentResumePrompt">Continue this agent</label><textarea class="sheet-input" id="subagentResumePrompt" rows="3" required placeholder="Continue from the saved child session…"></textarea><button class="btn btn-block" type="submit">Resume agent</button></form>`;
}
function childSessionIdForTask(task) {
  if (task.childSessionId) return task.childSessionId;
  return task.sessionId && task.sessionId !== task.parentSessionId ? task.sessionId : '';
}
function renderSubagentDetailShell(task) {
  const status = task.status;
  const scopes = task.scopePaths?.length ? task.scopePaths.join(', ') : 'Workspace scope';
  const childSessionId = childSessionIdForTask(task);
  const usage = task.usage ? `${Number(task.usage.totalTokens || 0).toLocaleString()} tokens · ${Number(task.usage.inputTokens || 0).toLocaleString()} in / ${Number(task.usage.outputTokens || 0).toLocaleString()} out${task.usage.estimated ? ' · estimated' : ''}` : 'Usage not reported';
  return `<div class="agent-detail" data-task-id="${esc(task.id)}">
    <button class="link-btn" type="button" data-action="subagent-back">${icon('chevron-right')} All subagents</button>
    <div class="agent-detail-title"><div><span class="agent-role">${esc(task.specialistRole || 'general')}</span><h3>${esc((task.prompt || `Subagent ${task.id.slice(0, 10)}`).slice(0, 260))}</h3></div><span id="agentDetailStatus" class="agent-badge" data-s="${esc(status)}">${esc(subagentStatus(status))}</span></div>
    <div class="agent-detail-stats"><div><small>Duration</small><strong id="agentDetailDuration">${formatDuration(task.started, task.ended || Date.now())}</strong></div><div><small>Runs</small><strong id="agentDetailRuns">${Number(task.runCount || 0)}</strong></div><div><small>Output</small><strong id="agentDetailBytes">${Number(task.outputBytes || 0).toLocaleString()} bytes</strong></div></div>
    <section class="agent-detail-section"><h4>Execution</h4><p>Task <code>${esc(task.id)}</code></p><p>Parent <code>${esc(task.parentTaskId || task.parentSessionId || 'root session')}</code></p><p>Child session <code id="agentChildSession">${esc(childSessionId || 'not created')}</code></p><p>Depth ${Number(task.delegationDepth || 0)} · ${esc(scopes)}</p><p id="agentDetailUsage">${esc(usage)}</p><p id="agentDetailActivity" class="agent-activity-text">${task.activity ? esc(task.activity.label) : 'Waiting for activity…'}</p></section>
    <section class="agent-detail-section"><h4>Child conversation</h4><div id="agentTranscript" class="agent-transcript"><p class="sheet-note">Loading child transcript…</p></div></section>
    <section class="agent-detail-section"><h4>Activity timeline</h4><div id="agentTimeline" class="agent-timeline"><p class="sheet-note">Loading lifecycle events…</p></div></section>
    <section class="agent-detail-section"><h4>Task output</h4><pre id="agentOutput" class="agent-output">Loading output…</pre></section>
    <div id="agentDetailControls" data-active="${['queued', 'running'].includes(status) ? 'true' : 'false'}">${renderSubagentControls(task)}</div>
    <p class="sheet-note">The transcript is read from the existing child session. Instructions are delivered through TaskManager; no duplicate agent is created.</p>
  </div>`;
}
function renderChildTranscript(page) {
  const messages = page?.messages || [];
  if (!messages.length) return '<p class="sheet-note">No child messages have been recorded yet.</p>';
  return messages.slice(-14).map((message) => {
    const role = String(message.role || 'message');
    const content = String(message.content || '').trim();
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    return `<article class="agent-message" data-role="${esc(role)}"><div class="agent-message-meta">${esc(role)}</div>${content ? `<p>${esc(content)}</p>` : ''}${calls.length ? `<div class="agent-tool-list">${calls.map((call) => `<span>${esc(call.function?.name || 'tool')}</span>`).join('')}</div>` : ''}</article>`;
  }).join('');
}
function renderTaskTimeline(events) {
  if (!events?.length) return '<p class="sheet-note">No lifecycle events are available yet.</p>';
  return events.slice(-24).reverse().map((item) => {
    const data = item.data && typeof item.data === 'object' ? item.data : {};
    const detail = data.activity?.label || data.name || data.message || data.error || data.outputBytes && `${data.outputBytes} output bytes` || '';
    return `<div class="agent-event"><time>${esc(new Date(Number(item.ts || 0)).toLocaleTimeString())}</time><div><strong>${esc(item.type)}</strong>${detail ? `<small>${esc(String(detail).slice(0, 180))}</small>` : ''}</div></div>`;
  }).join('');
}
async function openSubagentDetail(taskId) {
  stopSubagentPolling();
  state.subagentView = 'detail';
  state.subagentTaskId = taskId;
  const rootId = state.subagentRootId || state.activeId;
  openSheet('Subagent', '<p class="sheet-note">Loading agent details, child session and lifecycle…</p>');
  const requestKey = state.subagentRequestKey;
  let initial = true;
  let inFlight = false;
  let lastEventSequence = 0;
  let queuedRefreshTimer = null;
  const current = () => requestKey === state.subagentRequestKey && sheet.classList.contains('is-open') && state.subagentView === 'detail' && state.subagentTaskId === taskId && rootId === state.activeId;
  const refresh = async () => {
    if (!current() || inFlight || !state.client) return;
    inFlight = true;
    try {
      const [task, events, output] = await Promise.all([
        state.client.getTask(taskId),
        state.client.getTaskEvents(taskId, 120),
        state.client.getTaskOutput(taskId, 24000, true),
      ]);
      const childSessionId = childSessionIdForTask(task);
      let childMessages;
      if (childSessionId) childMessages = await state.client.getMessages(childSessionId, 0, 14, true).catch(() => undefined);
      if (!current()) return;
      lastEventSequence = Math.max(lastEventSequence, Number(events.at(-1)?.seq || 0));
      if (initial) {
        $('#sheetBody').innerHTML = renderSubagentDetailShell(task);
        initial = false;
      }
      const statusNode = $('#agentDetailStatus');
      if (statusNode) { statusNode.dataset.s = task.status; statusNode.textContent = subagentStatus(task.status); }
      const childNode = $('#agentChildSession');
      if (childNode) childNode.textContent = childSessionId || 'not created';
      const durationNode = $('#agentDetailDuration');
      if (durationNode) durationNode.textContent = formatDuration(task.started, task.ended || Date.now());
      const runsNode = $('#agentDetailRuns'); if (runsNode) runsNode.textContent = String(task.runCount || 0);
      const bytesNode = $('#agentDetailBytes'); if (bytesNode) bytesNode.textContent = `${Number(task.outputBytes || 0).toLocaleString()} bytes`;
      const usageNode = $('#agentDetailUsage');
      if (usageNode) usageNode.textContent = task.usage ? `${Number(task.usage.totalTokens || 0).toLocaleString()} tokens · ${Number(task.usage.inputTokens || 0).toLocaleString()} in / ${Number(task.usage.outputTokens || 0).toLocaleString()} out${task.usage.estimated ? ' · estimated' : ''}` : 'Usage not reported';
      const activityNode = $('#agentDetailActivity');
      if (activityNode) activityNode.textContent = task.activity ? task.activity.label : 'Waiting for activity…';
      const controlsNode = $('#agentDetailControls');
      const activeControls = ['queued', 'running'].includes(task.status) ? 'true' : 'false';
      if (controlsNode && controlsNode.dataset.active !== activeControls) {
        controlsNode.dataset.active = activeControls;
        controlsNode.innerHTML = renderSubagentControls(task);
      }
      const transcript = $('#agentTranscript');
      if (transcript) { const scroll = transcript.scrollTop; transcript.innerHTML = renderChildTranscript(childMessages); transcript.scrollTop = scroll; }
      const timeline = $('#agentTimeline');
      if (timeline) { const scroll = timeline.scrollTop; timeline.innerHTML = renderTaskTimeline(events); timeline.scrollTop = scroll; }
      const outputNode = $('#agentOutput');
      if (outputNode) { const scroll = outputNode.scrollTop; outputNode.textContent = output || 'No task output yet.'; outputNode.scrollTop = scroll; }
    } catch (error) {
      if (current() && initial) $('#sheetBody').innerHTML = `<p class="sheet-note">${esc(error.message || 'Could not load subagent details')}</p>`;
    } finally {
      inFlight = false;
    }
  };
  const scheduleRefresh = () => {
    if (queuedRefreshTimer || !current()) return;
    queuedRefreshTimer = setTimeout(() => {
      queuedRefreshTimer = null;
      void refresh();
    }, 180);
  };
  await refresh();
  if (!current()) return;
  const streamAbort = new AbortController();
  state.subagentStreamAbort = streamAbort;
  void (async () => {
    try {
      for await (const frame of state.client.streamTaskEvents(taskId, lastEventSequence, { signal: streamAbort.signal })) {
        if (!current()) return;
        if (frame.event === 'event' && frame.data && typeof frame.data === 'object') {
          const event = frame.data;
          lastEventSequence = Math.max(lastEventSequence, Number(event.seq || 0));
          scheduleRefresh();
        }
      }
    } catch (error) {
      if (current() && error?.status !== 404) console.warn('Subagent event stream disconnected', error);
    }
  })();
  // SSE carries task changes promptly. This slower reconciliation refresh repairs
  // the detail if a proxy or mobile browser drops a stream frame during sleep.
  state.subagentPollTimer = setInterval(() => void refresh(), 7500);
}

async function openTasks() {
  openSheet('Tasks', '<p class="sheet-note">Loading runtime tasks…</p>');
  try {
    const result = await state.client.listTasks();
    state.tasks = result.tasks || [];
    $('#taskCount').textContent = String(state.tasks.filter((task) => ['queued', 'running'].includes(task.status)).length);
    const items = state.tasks.slice().sort((a, b) => Number(b.updated || b.started || 0) - Number(a.updated || a.started || 0));
    $('#sheetBody').innerHTML = items.length ? `<div class="sheet-list">${items.map((task) => `<div class="sheet-item"><strong>${esc(task.command || task.prompt || `${task.kind} task ${task.id}`)}</strong><small>${esc(task.status)} · ${esc(task.cwd || '')} · ${task.pid ? `pid ${task.pid}` : 'no process id'}</small>${task.error ? `<p>${esc(task.error)}</p>` : ''}<div class="item-actions"><button class="btn" data-action="task-output" data-task-id="${esc(task.id)}" type="button">Inspect output</button>${['queued', 'running'].includes(task.status) ? `<button class="btn btn-danger" data-action="task-cancel" data-task-id="${esc(task.id)}" type="button">Cancel</button>` : task.kind === 'agent' && task.sessionId ? `<button class="btn" data-action="task-resume-form" data-task-id="${esc(task.id)}" type="button">Resume</button>` : ''}</div></div>`).join('')}</div>` : '<p class="sheet-note">No tasks have been recorded by this runtime.</p>';
  } catch (error) { $('#sheetBody').innerHTML = `<p class="sheet-note">${esc(error.message || 'Could not load tasks')}</p>`; }
}
async function openCheckpoints() {
  openSheet('Checkpoints', '<p class="sheet-note">Loading checkpoints…</p>');
  try {
    const result = await state.client.listCheckpoints(state.activeId);
    state.checkpoints = result.checkpoints || [];
    $('#checkpointCount').textContent = String(state.checkpoints.length);
    $('#sheetBody').innerHTML = `<button class="btn btn-block" data-action="checkpoint" type="button">Create checkpoint</button>${state.checkpoints.length ? `<div class="sheet-list">${[...state.checkpoints].reverse().map((checkpoint) => `<div class="sheet-item"><strong>${esc(checkpoint.label || 'Checkpoint')}</strong><small>${esc(new Date(Number(checkpoint.ts || 0)).toLocaleString())} · ${Number(checkpoint.messageCount || 0)} messages</small><p>id ${esc(String(checkpoint.id || '').slice(0, 16))}</p><div class="item-actions"><button class="btn" data-action="checkpoint-restore" data-checkpoint-id="${esc(checkpoint.id)}" type="button">Restore</button><button class="btn" data-action="checkpoint-branch" data-checkpoint-id="${esc(checkpoint.id)}" type="button">Branch</button></div></div>`).join('')}</div>` : '<p class="sheet-note">No checkpoints yet. Create one before a risky change to make recovery explicit.</p>'}`;
  } catch (error) { $('#sheetBody').innerHTML = `<p class="sheet-note">${esc(error.message || 'Could not load checkpoints')}</p>`; }
}
async function refreshMemoryCount() {
  if (!state.client) return;
  try {
    const res = await state.client.listKnowledge({ includeStale: true });
    const count = Array.isArray(res.records) ? res.records.length : 0;
    const badge = $('#memoryCount');
    if (badge) badge.textContent = String(count);
  } catch {}
}
async function openMemory({ query = '', includeInvalidated = false } = {}) {
  openSheet('Project memory', '<p class="sheet-note">Loading workspace project knowledge…</p>');
  try {
    const res = query
      ? await state.client.searchKnowledge(query, { includeStale: true, includeInvalidated })
      : await state.client.listKnowledge({ includeStale: true, includeInvalidated });
    const records = Array.isArray(res.records) ? res.records : [];
    if (!query && !includeInvalidated) {
      const badge = $('#memoryCount');
      if (badge) badge.textContent = String(records.length);
    }
    const listMarkup = records.length
      ? `<div class="sheet-list">${records.map((rec) => {
          const tags = Array.isArray(rec.tags) && rec.tags.length ? ` · ${rec.tags.map((t) => `#${t}`).join(' ')}` : '';
          const refs = Array.isArray(rec.provenance?.fileRefs) && rec.provenance.fileRefs.length
            ? `<small>Files: ${esc(rec.provenance.fileRefs.map((f) => f.path).join(', '))}</small>`
            : '';
          const inv = rec.invalidation
            ? `<small>Invalidation (${esc(rec.invalidation.trigger)}): ${esc(rec.invalidation.reason)}</small>`
            : '';
          const actions = rec.status === 'invalidated'
            ? ''
            : `<div class="item-actions">${rec.status === 'stale' ? `<button class="btn" data-action="memory-verify" data-record-id="${esc(rec.id)}" type="button">Re-verify</button>` : ''}<button class="btn btn-danger" data-action="memory-invalidate" data-record-id="${esc(rec.id)}" type="button">Invalidate</button></div>`;
          return `<div class="sheet-item"><strong>${esc(rec.title)}</strong><small>${esc(rec.kind)} · ${esc(rec.status)}${esc(tags)} · v${Number(rec.version || 1)}</small><p>${esc(rec.content)}</p><small>Provenance: ${esc(rec.provenance?.source || 'user')} by ${esc(rec.provenance?.author || 'user')} · ${esc(new Date(Number(rec.provenance?.updatedAt || 0)).toLocaleString())}</small>${refs}${inv}${actions}</div>`;
        }).join('')}</div>`
      : `<p class="sheet-note">${query ? 'No matching durable project knowledge records found.' : 'No durable project knowledge records stored in this workspace yet.'}</p>`;
    $('#sheetBody').innerHTML = `
      <form class="sheet-form" id="memorySearchForm" style="margin-bottom:10px">
        <input class="sheet-input" id="memorySearchQuery" name="query" type="search" value="${esc(query)}" placeholder="Search durable project knowledge…" autocomplete="off" />
        <label style="display:flex;align-items:center;gap:8px;font-size:12px"><input id="memoryIncludeInvalidated" type="checkbox" ${includeInvalidated ? 'checked' : ''} /> Include invalidated history</label>
        <div class="item-actions">
          <button class="btn" type="submit">Search</button>
          <button class="btn" data-action="memory-new" type="button">Add record</button>
          <button class="btn" data-action="memory-check" type="button">Check drift</button>
        </div>
        <div class="item-actions">
          <button class="btn" data-action="memory-derived" type="button">Repo-derived</button>
          <button class="btn" data-action="memory-export" type="button">Export JSON</button>
          <button class="btn" data-action="memory-import-form" type="button">Import JSON</button>
          <button class="btn" data-action="memory-backups" type="button">Backups</button>
        </div>
      </form>
      ${listMarkup}
    `;
  } catch (error) {
    $('#sheetBody').innerHTML = `<p class="sheet-note">${esc(error.message || 'Could not load project memory')}</p>`;
  }
}
function openMemoryCreateForm() {
  openSheet('Add project knowledge', `
    <form class="sheet-form" id="memoryCreateForm">
      <label for="memoryKind">Kind</label>
      <select class="sheet-input" id="memoryKind" name="kind">
        <option value="project-decision">project-decision</option>
        <option value="convention">convention</option>
        <option value="constraint">constraint</option>
        <option value="workflow">workflow</option>
        <option value="user-note">user-note</option>
      </select>
      <label for="memoryTitle">Title</label>
      <input class="sheet-input" id="memoryTitle" name="title" required maxlength="160" placeholder="Short descriptive title" />
      <label for="memoryContent">Content</label>
      <textarea class="sheet-input" id="memoryContent" name="content" rows="4" required placeholder="Durable decision, convention, or constraint (never store raw secrets)"></textarea>
      <label for="memoryTags">Tags (comma-separated, optional)</label>
      <input class="sheet-input" id="memoryTags" name="tags" placeholder="architecture, auth, termux" />
      <label for="memoryFileRefs">Workspace file references (comma-separated, optional)</label>
      <input class="sheet-input" id="memoryFileRefs" name="fileRefs" placeholder="src/server/http.ts, package.json" />
      <div class="item-actions">
        <button class="btn" type="submit">Save record</button>
        <button class="btn" data-action="memory-open" type="button">Back</button>
      </div>
    </form>
  `);
}
async function openMemoryDerived() {
  openSheet('Repository-derived facts', '<p class="sheet-note">Scanning workspace instruction files…</p>');
  try {
    const { facts } = await state.client.derivedRepoFacts();
    const list = Array.isArray(facts) && facts.length
      ? `<div class="sheet-list">${facts.map((fact) => `<div class="sheet-item"><strong>${esc(fact.sourcePath)}</strong><small>repo-derived · ${esc(fact.scope)} · sha256 ${esc(String(fact.sha256 || '').slice(0, 12))}</small><p>${esc(fact.excerpt || '')}</p></div>`).join('')}</div>`
      : '<p class="sheet-note">No repository-derived instruction files found in this workspace.</p>';
    $('#sheetBody').innerHTML = `<p class="sheet-note">Repository-derived facts are read live from workspace files and are never persisted into durable project memory.</p>${list}<div class="item-actions"><button class="btn" data-action="memory-open" type="button">Back to memory</button></div>`;
  } catch (error) {
    $('#sheetBody').innerHTML = `<p class="sheet-note">${esc(error.message || 'Could not load repo-derived facts')}</p>`;
  }
}
async function openMemoryExport() {
  openSheet('Export project memory', '<p class="sheet-note">Preparing checksum-verified bundle…</p>');
  try {
    const bundle = await state.client.exportKnowledge(true);
    const jsonText = JSON.stringify(bundle, null, 2);
    state.lastMemoryExport = jsonText;
    $('#sheetBody').innerHTML = `
      <div class="sheet-item"><strong>${Number(bundle.recordCount || 0)} durable records</strong><small>Format ${esc(bundle.format)} · checksum ${esc(String(bundle.checksum || '').slice(0, 16))}</small></div>
      <div class="item-actions">
        <button class="btn" data-action="memory-copy-export" type="button">Copy JSON</button>
        <button class="btn" data-action="memory-open" type="button">Back</button>
      </div>
      <pre class="term" style="max-height:45vh;overflow:auto">${esc(jsonText)}</pre>
    `;
  } catch (error) {
    $('#sheetBody').innerHTML = `<p class="sheet-note">${esc(error.message || 'Could not export memory')}</p>`;
  }
}
function openMemoryImportForm(previewText = '') {
  openSheet('Import project memory', `
    <form class="sheet-form" id="memoryImportForm">
      <label for="memoryImportJson">Bundle JSON (termagent-knowledge-v1)</label>
      <textarea class="sheet-input" id="memoryImportJson" name="bundle" rows="6" required placeholder='{"format":"termagent-knowledge-v1",...}'></textarea>
      <label for="memoryImportMode">Import mode</label>
      <select class="sheet-input" id="memoryImportMode" name="mode">
        <option value="merge">merge (keep existing + apply incoming)</option>
        <option value="replace">replace (backup then replace store)</option>
      </select>
      ${previewText ? `<div class="sheet-item" id="memoryImportPreview"><strong>Preview</strong><p>${esc(previewText)}</p></div>` : '<div id="memoryImportPreview"></div>'}
      <div class="item-actions">
        <button class="btn" data-action="memory-import-dryrun" type="button">Preview dry-run</button>
        <button class="btn" type="submit">Apply import</button>
        <button class="btn" data-action="memory-open" type="button">Back</button>
      </div>
      <p class="sheet-note">Every applied import automatically saves a pre-import backup snapshot that can be rolled back.</p>
    </form>
  `);
}
async function openMemoryBackups() {
  openSheet('Memory import backups', '<p class="sheet-note">Loading pre-import backup snapshots…</p>');
  try {
    const { backups } = await state.client.listKnowledgeBackups();
    const list = Array.isArray(backups) && backups.length
      ? `<div class="sheet-list">${backups.map((b) => `<div class="sheet-item"><strong>${esc(b.backupId)}</strong><small>${Number(b.recordCount || 0)} records · ${esc(new Date(Number(b.createdAt || 0)).toLocaleString())}</small><p>${esc(b.reason || '')}</p><div class="item-actions"><button class="btn" data-action="memory-rollback" data-backup-id="${esc(b.backupId)}" type="button">Rollback</button></div></div>`).join('')}</div>`
      : '<p class="sheet-note">No pre-import backups recorded yet.</p>';
    $('#sheetBody').innerHTML = `${list}<div class="item-actions"><button class="btn" data-action="memory-open" type="button">Back to memory</button></div>`;
  } catch (error) {
    $('#sheetBody').innerHTML = `<p class="sheet-note">${esc(error.message || 'Could not load backups')}</p>`;
  }
}
function openContext({ showUsage = false } = {}) {
  const context = state.context || {};
  const tokens = Number(context.tokens || 0);
  const limit = Number(context.limit || 0);
  const usage = context.usage || {};
  const usageRoutes = Array.isArray(usage.routes) ? usage.routes : [];
  const count = (value) => Number(value || 0).toLocaleString();
  const usageMarkup = usage.requests
    ? `<div class="sheet-item"><strong>Provider usage history</strong><small>${count(usage.requests)} requests · ${count(usage.providerReportedRequests)} provider-reported · ${count(usage.estimatedRequests)} estimated</small><small>Input ${count(usage.inputTokens)} (${count(usage.nonCachedInputTokens)} uncached) · output ${count(usage.outputTokens)} · total ${count(usage.totalTokens)}</small><small>Cache read ${count(usage.cacheReadTokens)} · cache write ${count(usage.cacheWriteTokens)} · reasoning ${count(usage.reasoningTokens)} · tool-use input ${count(usage.toolUsePromptTokens)}</small>${usage.driftPercent === undefined ? '' : `<small>Estimator drift ${usage.driftPercent > 0 ? '+' : ''}${usage.driftPercent}% across ${count(usage.driftSamples)} measured requests</small>`}${usage.contextSamples ? `<small>Final request context average ${count(usage.averageContextTokens)} · peak ${count(usage.peakContextTokens)}</small>` : ''}${usageRoutes.length ? `<p>By provider / model</p>${usageRoutes.map((route) => `<small>${esc(route.provider)}/${esc(route.model)} · ${count(route.requests)} requests · ${count(route.totalTokens)} tokens</small>`).join('')}` : ''}</div>`
    : '<div class="sheet-item"><strong>Provider usage history</strong><small>No provider usage has been recorded for this session yet.</small></div>' ;
  openSheet(showUsage ? 'Provider usage' : 'Context and runtime', `
    <div class="sheet-item"><strong>Workspace</strong><small>${esc(state.meta?.cwd || state.info?.cwd || 'Not reported')}</small></div>
    <div class="sheet-item"><strong>Provider and model</strong><small>${esc(state.info?.provider || 'Unknown')} · ${esc(state.meta?.model || state.info?.model || 'Unknown')}</small></div>
    <div class="sheet-item"><strong>Context budget</strong><small>${limit ? `${tokens.toLocaleString()} estimated tokens used of ${limit.toLocaleString()} (${Math.round(tokens / limit * 100)}%)` : 'Not reported by this runtime'}</small></div>
    ${usageMarkup}
    <div class="sheet-item"><strong>Durable event cursor</strong><small>seq ${state.cursor} · reconnect replays events after this position</small></div>
    <form class="sheet-form" id="contextPathForm"><label for="contextPath">Focus the next prompt on a path</label><input class="sheet-input" id="contextPath" placeholder="src/server/http.ts"/><button class="btn btn-block" type="submit">Add path to composer</button></form>
    <p class="sheet-note">The runtime gathers workspace context automatically. This control inserts a path hint into the prompt; it does not upload a separate attachment.</p>`);
}
function canManageProviderCredentials(auth) {
  return auth?.authType === 'local' || auth?.authType === 'legacy-token' || Boolean(auth?.device?.scopes?.includes('provider:manage'));
}

async function openProviderAccounts() {
  openSheet('Provider accounts', '<p class="sheet-note">Loading credential accounts and audit history…</p>');
  try {
    const [listed, audit, auth] = await Promise.all([
      state.client.listProviderCredentials(),
      state.client.listProviderCredentialAudit(undefined, 100),
      state.client.getDevice(),
    ]);
    const accounts = listed.accounts || [];
    const canManage = canManageProviderCredentials(auth);
    const device = auth.device;
    const approval = device && !canManage
      ? `<div class="sheet-item"><strong>Management is read-only</strong><small>This paired device can inspect account metadata. To manage credentials, request owner approval. The one-time code is printed only in the TermAgent server terminal.</small><button class="btn" data-action="request-provider-manage" data-return-view="accounts" type="button">Request owner approval</button></div>`
      : '';
    const catalogForIds = await state.client.listProviderProfiles().catch(() => ({ descriptors: [] }));
    const seenIds = new Set();
    const idOptions = (catalogForIds.descriptors || []).map(d => {
      const id = profileDescriptorIdentity(d);
      if (!id || seenIds.has(id)) return '';
      seenIds.add(id);
      return `<option value="${esc(id)}">${esc(d.label)} (${esc(id)})</option>`;
    }).filter(Boolean).join('');
    const createForm = canManage ? `<form class="sheet-form" id="providerCredentialCreateForm"><label for="providerCredentialId">Provider identity</label><input class="sheet-input" id="providerCredentialId" name="providerId" list="providerIdentitySuggestions" required maxlength="128" placeholder="e.g. cloudflare, openai, anthropic" autocomplete="off"><datalist id="providerIdentitySuggestions">${idOptions}</datalist><label for="providerCredentialLabel">Account label</label><input class="sheet-input" id="providerCredentialLabel" name="label" maxlength="80" placeholder="Personal API key" autocomplete="off"><label for="providerCredentialValue">API key</label><input class="sheet-input" id="providerCredentialValue" name="value" type="password" required maxlength="16384" autocomplete="new-password" spellcheck="false"><button class="btn btn-block" type="submit">Save credential account</button><p class="sheet-note">Use the canonical provider identity (for example <code>cloudflare</code> for Cloudflare Workers AI). The key is sent directly to the daemon and never saved in browser storage.</p></form>` : '';
    const accountMarkup = accounts.length ? `<div class="sheet-list">${accounts.map(account => `<div class="sheet-item"><strong>${esc(account.label)} · ${esc(account.providerId)}</strong><small>${esc(account.status)} · ${esc(account.type)} · created ${esc(new Date(Number(account.createdAt || 0)).toLocaleString())}</small><small>Account ${esc(account.accountId)} · reference ${esc(account.id)}</small><small>Stored credential only; attaching it to an active provider profile remains a separate provider-profile action.</small>${account.expiresAt ? `<small>Expires ${esc(new Date(Number(account.expiresAt)).toLocaleString())}</small>` : ''}${canManage ? `<div class="item-actions"><button class="btn" data-action="provider-credential-rename" data-credential-id="${esc(account.id)}" data-label="${esc(account.label)}" type="button">Rename</button>${account.status === 'active' ? `<button class="btn" data-action="provider-credential-revoke" data-credential-id="${esc(account.id)}" type="button">Revoke</button>` : ''}<button class="btn btn-danger" data-action="provider-credential-remove" data-credential-id="${esc(account.id)}" type="button">Remove</button></div>` : ''}</div>`).join('')}</div>` : '<p class="sheet-note">No provider credential accounts are stored yet.</p>';
    const auditMarkup = (audit.events || []).length ? `<div class="sheet-list">${[...(audit.events || [])].reverse().map(item => `<div class="sheet-item"><strong>${esc(item.action)} · ${esc(item.providerId)}</strong><small>${esc(new Date(Number(item.at || 0)).toLocaleString())} · account ${esc(item.accountId)}</small><small>Actor: ${esc(item.actor?.type || 'unknown')}${item.actor?.id ? ` (${esc(item.actor.id)})` : ''}${item.changedFields?.length ? ` · changed ${esc(item.changedFields.join(', '))}` : ''}</small></div>`).join('')}</div>` : '<p class="sheet-note">No credential audit events have been recorded.</p>';
    $('#sheetBody').innerHTML = `<button class="sheet-action" data-action="runtime" type="button">← Back to Runtime</button>${approval}${createForm}<div class="sheet-item"><strong>Stored accounts (${accounts.length})</strong><small>Account metadata only. Secret values are never included in this view.</small></div>${accountMarkup}<button class="sheet-action" data-action="provider-profiles" type="button">Manage provider profiles and attach accounts${icon('chevron-right')}</button><div class="sheet-item"><strong>Recent credential audit</strong><small>Latest ${Math.min((audit.events || []).length, 100)} events</small></div>${auditMarkup}<button class="sheet-action" data-action="provider-accounts-refresh" type="button">Refresh accounts and audit</button>`;
  } catch (error) {
    $('#sheetBody').innerHTML = `<p class="sheet-note">${esc(error.message || 'Could not load provider accounts')}</p><button class="btn" data-action="provider-accounts-refresh" type="button">Retry</button>`;
  }
}

function isCloudflareDescriptor(descriptorId) {
  return descriptorId === 'cloudflare-workers-ai' || descriptorId === 'cloudflare-ai-gateway';
}
function extractCloudflareIds(baseUrl, descriptorId) {
  const raw = String(baseUrl || '').trim();
  const isPlaceholder = (v) => !v || /^YOUR_/i.test(v) || /^\{.+\}$/.test(v);
  if (!raw || !isCloudflareDescriptor(descriptorId)) return { accountId: '', gatewayId: '' };
  if (descriptorId === 'cloudflare-ai-gateway') {
    const m = raw.match(/gateway\.ai\.cloudflare\.com\/v1\/([^/?#]+)(?:\/([^/?#]+))?/i);
    const acc = m?.[1] ? decodeURIComponent(m[1]) : '';
    const gw = m?.[2] ? decodeURIComponent(m[2]) : '';
    return { accountId: isPlaceholder(acc) ? '' : acc, gatewayId: isPlaceholder(gw) ? '' : gw };
  }
  const m = raw.match(/api\.cloudflare\.com\/client\/v4\/accounts\/([^/?#]+)/i);
  const acc = m?.[1] ? decodeURIComponent(m[1]) : '';
  return { accountId: isPlaceholder(acc) ? '' : acc, gatewayId: '' };
}
function buildCloudflareBaseUrl(descriptorId, accountId, gatewayId, currentBaseUrl) {
  const acc = String(accountId || '').trim() || 'YOUR_ACCOUNT_ID';
  if (descriptorId === 'cloudflare-ai-gateway') {
    const gw = String(gatewayId || '').trim() || 'YOUR_GATEWAY_ID';
    const current = String(currentBaseUrl || '').trim();
    const suffixMatch = current.match(/gateway\.ai\.cloudflare\.com\/v1\/[^/?#]+\/[^/?#]+(\/.*)?$/i);
    const suffix = suffixMatch?.[1] && suffixMatch[1] !== '/' ? suffixMatch[1] : '/compat';
    return `https://gateway.ai.cloudflare.com/v1/${encodeURIComponent(acc)}/${encodeURIComponent(gw)}${suffix}`;
  }
  return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(acc)}/ai/v1`;
}
function syncCloudflareFormBaseUrl(form) {
  const descriptorId = $('#providerProfileDescriptor', form)?.value || '';
  if (!isCloudflareDescriptor(descriptorId)) return;
  const accountId = $('#providerProfileCloudflareAccountId', form)?.value.trim() || '';
  const gatewayId = $('#providerProfileCloudflareGatewayId', form)?.value.trim() || '';
  const baseUrl = $('#providerProfileBaseUrl', form);
  if (!baseUrl) return;
  baseUrl.value = buildCloudflareBaseUrl(descriptorId, accountId, gatewayId, baseUrl.value);
}

function providerProfileIdentity(profile) {
  return String(profile.providerId || profile.vendorId || profile.gatewayId || profile.descriptorId || profile.provider || '');
}

function profileDescriptorIdentity(descriptor) {
  return String(descriptor?.vendorId || descriptor?.gatewayId || descriptor?.id || '');
}

function profileAuthMethods(descriptor) {
  return (descriptor?.authMethods || []).filter(method => ['none', 'environment', 'api-key'].includes(method) || (method === 'oauth' && Boolean(descriptor?.oauth)) || (method === 'device-code' && Boolean(descriptor?.deviceCode)) || (method === 'command' && Boolean(descriptor?.commandAuth)) || (method === 'cloud-identity' && Boolean(descriptor?.cloudIdentity)));
}

function updateProviderProfileAuthOptions(form) {
  const descriptorSelect = $('#providerProfileDescriptor', form);
  const authSelect = $('#providerProfileAuth', form);
  const identityField = $('#providerProfileIdentity', form);
  const descriptor = descriptorSelect?.selectedOptions?.[0];
  if (!descriptor || !authSelect) return;
  let declared = [];
  try { declared = JSON.parse(descriptor.dataset.authMethods || '[]'); } catch {}
  const oauthReady = descriptor.dataset.oauthReady === 'true';
  const deviceCodeReady = descriptor.dataset.deviceCodeReady === 'true';
  const commandAuthReady = descriptor.dataset.commandAuthReady === 'true';
  const cloudIdentityReady = descriptor.dataset.cloudIdentityReady === 'true';
  const cloudIdentityLabel = descriptor.dataset.cloudIdentityLabel || 'Cloud identity';
  const cloudIdentityNote = $('#providerProfileCloudIdentityNote', form);
  if (cloudIdentityNote) {
    const strategy = descriptor.dataset.cloudIdentityStrategy;
    cloudIdentityNote.textContent = strategy === 'aws-cli'
      ? 'AWS cloud identity uses AWS CLI v2 and its configure export-credentials command. Configure AWS IAM Identity Center / SSO or another supported AWS CLI credential source before saving; set AWS_PROFILE before starting TermAgent to select a named profile. Temporary credentials are resolved in memory for each request and never stored.'
      : strategy === 'azure-cli'
        ? 'Azure cloud identity requires an existing Azure CLI sign-in (az login); access tokens are kept in memory and refreshed before expiry, never stored as API keys.'
        : strategy === 'google-adc'
          ? 'Google Vertex uses Application Default Credentials. Run gcloud auth application-default login or configure GOOGLE_APPLICATION_CREDENTIALS, then select a project and location. Tokens are refreshed in memory and never stored in the profile.'
          : 'Cloud identity is available only when the selected provider explicitly implements a trusted identity strategy.';
  }
  const vertexSettings = $('#providerProfileVertexSettings', form);
  const isGoogleAdc = descriptor.dataset.cloudIdentityStrategy === 'google-adc';
  if (vertexSettings) vertexSettings.hidden = !isGoogleAdc;
  const vertexProject = $('#providerProfileVertexProject', form);
  if (vertexProject) vertexProject.required = isGoogleAdc;
  const supported = declared.filter(method => ['none', 'environment', 'api-key'].includes(method) || (method === 'oauth' && oauthReady) || (method === 'device-code' && deviceCodeReady) || (method === 'command' && commandAuthReady) || (method === 'cloud-identity' && cloudIdentityReady));
  const identity = identityField?.value.trim() || descriptor.dataset.identity || '';
  const canReuseAccount = form.dataset.hasCredential === 'true'
    && descriptor.value === form.dataset.originalDescriptor
    && identity === form.dataset.credentialIdentity;
  const methods = [...supported];
  if (supported.includes('environment') && !methods.includes('api-key')) methods.unshift('api-key');
  const previous = authSelect.value;
  authSelect.innerHTML = methods.map(method => {
    const label = method === 'none' ? 'No authentication'
      : method === 'api-key' ? (canReuseAccount ? 'Attached credential account (or replace API key)' : 'API key (save & attach now)')
      : method === 'environment' ? 'Environment variable'
      : method === 'oauth' ? 'OAuth sign-in (PKCE)'
      : method === 'device-code' ? 'OAuth device-code sign-in'
      : method === 'command' ? 'Run trusted local command'
      : method === 'cloud-identity' ? cloudIdentityLabel : method;
    return `<option value="${method}">${label}</option>`;
  }).join('');
  if (!methods.length) {
    authSelect.innerHTML = '<option value="">No supported auth method in this build</option>';
    authSelect.disabled = true;
  } else {
    authSelect.disabled = false;
    authSelect.value = methods.includes(previous) ? previous : (methods.includes('api-key') ? 'api-key' : methods[0]);
  }
  const envWrap = $('#providerProfileEnvWrap', form);
  const envField = $('#providerProfileApiKeyEnv', form);
  const keyWrap = $('#providerProfileInlineKeyWrap', form);
  const keyField = $('#providerProfileInlineApiKey', form);
  const useEnv = authSelect.value === 'environment';
  const useInlineKey = authSelect.value === 'api-key';
  if (envWrap) envWrap.hidden = !useEnv;
  if (envField) {
    envField.disabled = !useEnv;
    envField.required = useEnv;
    const defaultEnv = descriptor.dataset.defaultApiKeyEnv || '';
    if (useEnv && !envField.value.trim() && defaultEnv) envField.value = defaultEnv;
  }
  if (keyWrap) keyWrap.hidden = !useInlineKey;
  if (keyField) {
    keyField.disabled = !useInlineKey;
    keyField.required = useInlineKey && !canReuseAccount;
  }
}

function renderProviderProfileForm(profile, catalog) {
  const editing = Boolean(profile);
  const descriptors = catalog.descriptors || [];
  const selectedDescriptor = profile?.descriptorId || descriptors.find(item => item.adapterId === profile?.adapterId)?.id || descriptors.find(item => item.adapterId === profile?.provider)?.id || descriptors[0]?.id || '';
  const descriptor = descriptors.find(item => item.id === selectedDescriptor);
  const declaredAuth = profileAuthMethods(descriptor);
  const cloudIdentityLabel = descriptor?.cloudIdentity?.label || 'Cloud identity';
  const cloudIdentityNote = descriptor?.cloudIdentity?.strategy === 'aws-cli'
    ? 'AWS cloud identity runs the fixed AWS CLI v2 configure export-credentials command for the configured AWS profile chain. Configure AWS IAM Identity Center / SSO or another supported AWS CLI credential source before saving; set AWS_PROFILE before starting TermAgent to select a named profile. Temporary credentials are resolved in memory for each request and never stored as API keys.'
    : descriptor?.cloudIdentity?.strategy === 'azure-cli'
      ? 'Azure cloud identity requires an existing Azure CLI sign-in (az login); access tokens are kept in memory and refreshed before expiry, never stored as API keys.'
      : descriptor?.cloudIdentity?.strategy === 'google-adc'
        ? 'Google Vertex uses Application Default Credentials. Run gcloud auth application-default login or configure GOOGLE_APPLICATION_CREDENTIALS, then select a project and location. Access tokens are refreshed in memory and never stored in the profile.'
        : 'Cloud identity is available only when the selected provider explicitly implements a trusted identity strategy.';
  const canReuseAccount = Boolean(profile?.credentialRef && profile?.descriptorId === selectedDescriptor);
  const availableMethods = [...declaredAuth];
  if (declaredAuth.includes('environment') && !availableMethods.includes('api-key')) availableMethods.unshift('api-key');
  const initialMode = profile?.authMethod || (profile?.credentialRef ? 'api-key' : profile?.apiKeyEnv ? 'environment' : undefined);
  const mode = initialMode && availableMethods.includes(initialMode)
    ? initialMode
    : availableMethods.includes('api-key') ? 'api-key' : availableMethods[0] || '';
  const defaultEnvName = (d) => d?.defaultApiKeyEnv || (Array.isArray(d?.envVars) && d.envVars[0]) || (profileDescriptorIdentity(d) ? `${profileDescriptorIdentity(d).toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY` : 'PROVIDER_API_KEY');
  const descriptorOptions = descriptors.map(item => `<option value="${esc(item.id)}" data-auth-methods="${esc(JSON.stringify(item.authMethods || []))}" data-oauth-ready="${item.oauth ? 'true' : 'false'}" data-device-code-ready="${item.deviceCode ? 'true' : 'false'}" data-command-auth-ready="${item.commandAuth ? 'true' : 'false'}" data-cloud-identity-ready="${item.cloudIdentity ? 'true' : 'false'}" data-cloud-identity-label="${esc(item.cloudIdentity?.label || 'Cloud identity')}" data-cloud-identity-strategy="${esc(item.cloudIdentity?.strategy || '')}" data-default-base-url="${esc(item.defaultBaseUrl || '')}" data-default-api-key-env="${esc(defaultEnvName(item))}" data-identity="${esc(profileDescriptorIdentity(item))}" ${item.id === selectedDescriptor ? 'selected' : ''}>${esc(item.label)} · identity: ${esc(profileDescriptorIdentity(item))}</option>`).join('');
  const modeOptions = availableMethods.map(method => {
    const label = method === 'none' ? 'No authentication'
      : method === 'api-key' ? (canReuseAccount ? 'Attached credential account (or replace API key)' : 'API key (save & attach now)')
      : method === 'environment' ? 'Environment variable'
      : method === 'oauth' ? 'OAuth sign-in (PKCE)'
      : method === 'device-code' ? 'OAuth device-code sign-in'
      : method === 'command' ? 'Run trusted local command'
      : method === 'cloud-identity' ? cloudIdentityLabel : method;
    return `<option value="${method}" ${mode === method ? 'selected' : ''}>${label}</option>`;
  }).join('');
  const existingHeaders = profile?.headers && typeof profile.headers === 'object'
    ? Object.entries(profile.headers).map(([k, v]) => `${k}: ${v}`).join('\n')
    : '';
  const isCf = isCloudflareDescriptor(selectedDescriptor);
  const isCfGateway = selectedDescriptor === 'cloudflare-ai-gateway';
  const cfIds = extractCloudflareIds(profile?.baseUrl || '', selectedDescriptor);
  return `<button class="sheet-action" data-action="provider-profiles" type="button">← Back to Provider profiles</button><form class="sheet-form" id="providerProfileForm" data-existing-name="${esc(profile?.name || '')}" data-has-credential="${profile?.credentialRef ? 'true' : 'false'}" data-original-descriptor="${esc(profile?.descriptorId || '')}" data-credential-identity="${esc(profile ? providerProfileIdentity(profile) : '')}">
    <label for="providerProfileName">Profile name</label><input class="sheet-input" id="providerProfileName" name="name" required maxlength="64" pattern="[A-Za-z0-9][A-Za-z0-9._-]{0,63}" value="${esc(profile?.name || '')}" placeholder="cloudflare-ai" autocomplete="off">
    <label for="providerProfileDescriptor">Provider</label><select class="sheet-input" id="providerProfileDescriptor" name="descriptorId" required>${descriptorOptions}</select>
    <label for="providerProfileIdentity">Provider identity override (optional)</label><input class="sheet-input" id="providerProfileIdentity" name="providerId" maxlength="96" value="${esc(profile?.providerId || '')}" placeholder="Defaults to ${esc(profileDescriptorIdentity(descriptor) || 'provider identity')}" autocomplete="off">
    <label for="providerProfileModel">Model</label><input class="sheet-input" id="providerProfileModel" name="model" required maxlength="256" value="${esc(profile?.model || '')}" placeholder="model-id" autocomplete="off">
    <div id="providerProfileCloudflareSettings" class="cf-callout" ${isCf ? '' : 'hidden'}>
      <label for="providerProfileCloudflareAccountId">Cloudflare Account ID</label>
      <input class="sheet-input" id="providerProfileCloudflareAccountId" name="cloudflareAccountId" maxlength="64" pattern="[A-Za-z0-9_-]{1,64}" value="${esc(cfIds.accountId)}" placeholder="32-character Cloudflare Account ID" autocomplete="off" spellcheck="false" ${isCf ? 'required' : 'disabled'}>
      <div id="providerProfileCloudflareGatewayWrap" ${isCfGateway ? '' : 'hidden'}>
        <label for="providerProfileCloudflareGatewayId">Cloudflare Gateway ID</label>
        <input class="sheet-input" id="providerProfileCloudflareGatewayId" name="cloudflareGatewayId" maxlength="64" pattern="[A-Za-z0-9_-]{1,64}" value="${esc(cfIds.gatewayId)}" placeholder="my-ai-gateway" autocomplete="off" spellcheck="false" ${isCfGateway ? 'required' : 'disabled'}>
      </div>
      <p class="sheet-note">Automatically fills the Base URL below — no need to edit YOUR_ACCOUNT_ID manually.</p>
    </div>
    <label for="providerProfileBaseUrl">Base URL</label><input class="sheet-input" id="providerProfileBaseUrl" name="baseUrl" data-descriptor-default-base-url="${esc(descriptor?.defaultBaseUrl || '')}" required maxlength="2048" value="${esc(profile?.baseUrl || descriptor?.defaultBaseUrl || '')}" placeholder="https://api.example.com/v1" autocomplete="url">
    <div id="providerProfileVertexSettings" ${descriptor?.cloudIdentity?.strategy === 'google-adc' ? '' : 'hidden'}>
      <label for="providerProfileVertexProject">Google Cloud project ID</label><input class="sheet-input" id="providerProfileVertexProject" name="vertexProject" maxlength="30" ${descriptor?.cloudIdentity?.strategy === 'google-adc' ? 'required pattern="[a-z][a-z0-9-]{4,28}[a-z0-9]"' : ''} value="${esc(profile?.vertexProject || '')}" placeholder="my-google-cloud-project" autocomplete="off">
      <label for="providerProfileVertexLocation">Vertex location</label><input class="sheet-input" id="providerProfileVertexLocation" name="vertexLocation" maxlength="64" pattern="(global|us|eu|[a-z]+(-[a-z]+)+[0-9]+)" value="${esc(profile?.vertexLocation || 'global')}" placeholder="global or us-central1" autocomplete="off">
    </div>
    <label for="providerProfileAuth">Authentication</label><select class="sheet-input" id="providerProfileAuth" name="authMethod" ${modeOptions ? '' : 'disabled'}>${modeOptions || '<option value="">No supported auth method in this build</option>'}</select>
    <div id="providerProfileInlineKeyWrap" ${mode === 'api-key' ? '' : 'hidden'}>
      <label for="providerProfileInlineApiKey">API key ${canReuseAccount ? '(leave blank to keep attached account)' : ''}</label>
      <input class="sheet-input" id="providerProfileInlineApiKey" name="inlineApiKey" type="password" maxlength="16384" autocomplete="new-password" spellcheck="false" placeholder="${canReuseAccount ? 'Keep existing credential' : 'Paste provider API key'}" ${mode === 'api-key' ? (canReuseAccount ? '' : 'required') : 'disabled'}>
    </div>
    <div id="providerProfileEnvWrap" ${mode === 'environment' ? '' : 'hidden'}>
      <label for="providerProfileApiKeyEnv">API-key environment variable</label>
      <input class="sheet-input" id="providerProfileApiKeyEnv" name="apiKeyEnv" maxlength="128" value="${esc(profile?.apiKeyEnv || defaultEnvName(descriptor))}" placeholder="PROVIDER_API_KEY" autocomplete="off" spellcheck="false" ${mode === 'environment' ? 'required' : 'disabled'}>
    </div>
    <label for="providerProfileHeaders">Custom HTTP headers (optional, one <code>Name: value</code> per line)</label>
    <textarea class="sheet-textarea" id="providerProfileHeaders" name="headers" rows="2" placeholder="cf-aig-gateway-id: default" spellcheck="false">${esc(existingHeaders)}</textarea>
    <button class="btn btn-block" type="submit" ${modeOptions ? '' : 'disabled'}>${editing ? 'Save profile changes' : 'Create provider profile'}</button>
    <p class="sheet-note">Only methods declared by the selected provider descriptor are offered. OAuth authorization-code uses PKCE S256 and requires a callback URL; device-code authorization opens the provider verification page and uses a short user code without a local callback listener. OAuth tokens remain in the daemon credential store. Command authentication runs a fixed executable from an explicitly trusted local provider plugin, without a shell.</p><p class="sheet-note" id="providerProfileCloudIdentityNote">${esc(cloudIdentityNote)}</p>
  </form>`;
}
async function openProviderProfileForm(profile) {
  const catalog = await state.client.listProviderProfiles();
  openSheet(profile ? `Edit profile · ${profile.name}` : 'New provider profile', renderProviderProfileForm(profile, catalog));
}

function startProviderDeviceCodePolling(attempt, profileName) {
  stopDeviceCodePolling(false);
  state.deviceCodeAttemptId = attempt.id;
  const schedule = () => {
    if (state.deviceCodeAttemptId !== attempt.id) return;
    state.deviceCodePollTimer = setTimeout(async () => {
      try {
        const current = await state.client.getProviderDeviceCodeAttempt(attempt.id);
        const status = $('#providerDeviceCodeStatus');
        if (status) {
          status.textContent = current.status === 'pending' ? 'Waiting for approval from the provider…'
            : current.status === 'complete' ? 'Authorization complete. Provider account connected.'
            : current.error || `Authorization ${current.status}.`;
        }
        if (current.status === 'complete') {
          state.deviceCodeAttemptId = '';
          state.deviceCodePollTimer = null;
          state.info = await state.client.info();
          toast(`Provider account connected to “${profileName}”`);
          await openProviderProfiles();
          return;
        }
        if (['failed', 'cancelled', 'expired'].includes(current.status)) {
          state.deviceCodeAttemptId = '';
          state.deviceCodePollTimer = null;
          const cancel = $('#providerDeviceCodeCancel');
          if (cancel) cancel.disabled = true;
          return;
        }
        schedule();
      } catch (error) {
        const status = $('#providerDeviceCodeStatus');
        if (status) status.textContent = `${error.message || 'Connection check failed'} · retrying…`;
        schedule();
      }
    }, 1600);
  };
  schedule();
}

function startProviderCommandAuthPolling(attempt, profileName) {
  stopCommandAuthPolling(false);
  state.commandAuthAttemptId = attempt.id;
  const schedule = () => {
    if (state.commandAuthAttemptId !== attempt.id) return;
    state.commandAuthPollTimer = setTimeout(async () => {
      try {
        const current = await state.client.getProviderCommandAuthAttempt(attempt.id);
        const status = $('#providerCommandAuthStatus');
        if (status) status.textContent = current.status === 'pending' || current.status === 'completing'
          ? 'Running the trusted provider authentication command…'
          : current.status === 'complete' ? 'Authentication complete. Provider account connected.'
          : current.error || `Authentication ${current.status}.`;
        if (current.status === 'complete') {
          state.commandAuthAttemptId = '';
          state.commandAuthPollTimer = null;
          state.info = await state.client.info();
          toast(`Provider account connected to “${profileName}”`);
          await openProviderProfiles();
          return;
        }
        if (['failed', 'cancelled', 'expired'].includes(current.status)) {
          state.commandAuthAttemptId = '';
          state.commandAuthPollTimer = null;
          const cancel = $('#providerCommandAuthCancel');
          if (cancel) cancel.disabled = true;
          return;
        }
        schedule();
      } catch (error) {
        const status = $('#providerCommandAuthStatus');
        if (status) status.textContent = `${error.message || 'Connection check failed'} · retrying…`;
        schedule();
      }
    }, 900);
  };
  schedule();
}

async function openProviderModels(profileName, refresh = false) {
  openSheet(`Models · ${profileName}`, '<p class="sheet-note">Contacting the provider model catalog…</p>');
  try {
    const result = await state.client.discoverProviderModels(profileName, refresh);
    const models = result.models || [];
    const modelMarkup = models.length
      ? `<div class="sheet-list">${models.map(model => {
          const limits = [model.contextWindow ? `Context ${Number(model.contextWindow).toLocaleString()}` : '', model.maxOutputTokens ? `Output ${Number(model.maxOutputTokens).toLocaleString()}` : ''].filter(Boolean);
          const details = [model.family, model.parameterSize, model.quantizationLevel, model.publisherVersionId ? `Version ${model.publisherVersionId}` : '', model.launchStage || '', model.versionState || '', model.sizeBytes ? `${(Number(model.sizeBytes) / (1024 ** 3)).toFixed(1)} GiB` : ''].filter(Boolean);
          const publisherActions = Array.isArray(model.supportedActions) && model.supportedActions.length ? `<small>Model Garden actions ${esc(model.supportedActions.join(', '))}</small>` : '';
          const capabilities = Object.entries(model.capabilities || {}).filter(([, enabled]) => enabled === true).map(([name]) => name);
          return `<div class="sheet-item"><strong>${esc(model.label || model.id)}</strong><small>${esc(model.id)}</small>${model.owner ? `<small>Owner ${esc(model.owner)}</small>` : ''}${details.length ? `<small>${esc(details.join(' · '))}</small>` : ''}${limits.length ? `<small>${esc(limits.join(' · '))}</small>` : ''}${publisherActions}${capabilities.length ? `<small>Capabilities ${esc(capabilities.join(', '))}</small>` : ''}</div>`;
        }).join('')}</div>`
      : '<p class="sheet-note">The provider returned no usable models. Your configured model remains unchanged.</p>';
    $('#sheetBody').innerHTML = `<div class="sheet-item"><strong>${models.length} models · ${esc(result.adapterId)}</strong><small>Discovery: ${esc(result.discoveryMethod || 'adapter')} · Source: provider-native · Cache: ${esc(result.cacheStatus)} · Retrieved ${esc(new Date(Number(result.fetchedAt)).toLocaleString())}</small>${result.warning ? `<p>${esc(result.warning)}</p>` : ''}<small>Discovery is read-only. It does not change the profile’s selected model.</small></div>${modelMarkup}<button class="btn btn-block" data-action="provider-profile-discover-models-refresh" data-profile-name="${esc(profileName)}" type="button">Refresh model list</button><button class="sheet-action" data-action="provider-profiles" type="button">Back to provider profiles</button>`;
  } catch (error) {
    $('#sheetBody').innerHTML = `<div class="sheet-item"><strong>Native model discovery unavailable</strong><p>${esc(error.message || 'Could not discover provider models')}</p><small>Some OpenAI-compatible gateways do not expose a <code>/models</code> endpoint. You can browse the public model catalogue or type any model ID directly in the profile.</small></div><div class="item-actions" style="padding:0 10px 8px"><button class="btn" data-action="provider-profile-discover-models-refresh" data-profile-name="${esc(profileName)}" type="button">Retry discovery</button><button class="btn" data-action="public-provider-catalog" type="button">Browse public catalogue</button></div><button class="sheet-action" data-action="provider-profiles" type="button">← Back to provider profiles</button>`;
  }
}

function readVertexMediaFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.onload = () => {
      const value = String(reader.result || '');
      const comma = value.indexOf(',');
      if (comma < 0) reject(new Error(`Could not encode ${file.name}`));
      else resolve({ mimeType: file.type, data: value.slice(comma + 1) });
    };
    reader.readAsDataURL(file);
  });
}

function renderVertexControlResult(value) {
  const output = $('#vertexControlOutput');
  if (!output) return;
  let text = '';
  try { text = JSON.stringify(value, null, 2); } catch { text = String(value); }
  output.textContent = text.length > 24_000 ? `${text.slice(0, 24_000)}\n… output truncated in the Web View` : text;
}

async function openVertexPlatformTools(profileName) {
  for (const url of state.vertexImageObjectUrls || []) URL.revokeObjectURL(url);
  state.vertexImageObjectUrls = [];
  openSheet(`Google Vertex tools · ${profileName}`, '<p class="sheet-note">Preparing Vertex AI tools…</p>');
  $('#sheetBody').innerHTML = `
    <div class="sheet-item"><strong>Google Vertex platform</strong><small>Profile: ${esc(profileName)} · Project and location are taken from this saved profile. Google ADC tokens remain in the daemon.</small></div>
    <form class="sheet-form" id="vertexEmbeddingsForm" data-profile-name="${esc(profileName)}">
      <strong>Embeddings</strong>
      <label for="vertexEmbeddingModel">Embedding model</label><input class="sheet-input" id="vertexEmbeddingModel" name="model" value="gemini-embedding-2" maxlength="256" required>
      <label for="vertexEmbeddingTexts">Text inputs (one per line)</label><textarea class="sheet-input" id="vertexEmbeddingTexts" name="texts" rows="3" required placeholder="A first sentence\nA second sentence"></textarea>
      <label for="vertexEmbeddingTask">Task type</label><select class="sheet-input" id="vertexEmbeddingTask" name="taskType"><option value="">Model default</option><option>RETRIEVAL_DOCUMENT</option><option>RETRIEVAL_QUERY</option><option>SEMANTIC_SIMILARITY</option><option>CLASSIFICATION</option><option>CLUSTERING</option><option>QUESTION_ANSWERING</option><option>FACT_VERIFICATION</option><option>CODE_RETRIEVAL_QUERY</option></select>
      <label for="vertexEmbeddingDimensions">Output dimensions (optional)</label><input class="sheet-input" id="vertexEmbeddingDimensions" name="dimensions" type="number" min="1" max="3072" placeholder="3072">
      <label for="vertexEmbeddingFiles">Gemini Embedding 2 media (optional)</label><input class="sheet-input" id="vertexEmbeddingFiles" name="media" type="file" multiple accept="image/png,image/jpeg,image/webp,image/bmp,image/heic,image/heif,image/avif,application/pdf,video/mp4,video/mpeg,audio/mp3,audio/wav">
      <small>Up to six images and one PDF, audio or video file per request. Inline files are limited to 8 MiB each and 12 MiB combined.</small>
      <button class="btn btn-block" type="submit">Create embeddings</button>
      <p class="sheet-note" id="vertexEmbeddingOutput" role="status" aria-live="polite"></p>
    </form>
    <form class="sheet-form" id="vertexImagenForm" data-profile-name="${esc(profileName)}">
      <strong>Imagen generation</strong>
      <label for="vertexImagenModel">Imagen model</label><input class="sheet-input" id="vertexImagenModel" name="model" value="imagen-4.0-generate-001" maxlength="256" required>
      <label for="vertexImagenPrompt">Prompt</label><textarea class="sheet-input" id="vertexImagenPrompt" name="prompt" rows="3" maxlength="8000" required placeholder="Describe the image to generate"></textarea>
      <label for="vertexImagenCount">Number of images</label><select class="sheet-input" id="vertexImagenCount" name="sampleCount"><option value="1">1</option><option value="2">2</option><option value="3">3</option><option value="4">4</option></select>
      <label for="vertexImagenRatio">Aspect ratio</label><select class="sheet-input" id="vertexImagenRatio" name="aspectRatio"><option value="1:1">1:1</option><option value="3:4">3:4</option><option value="4:3">4:3</option><option value="9:16">9:16</option><option value="16:9">16:9</option><option value="21:9">21:9</option></select>
      <button class="btn btn-block" type="submit">Generate images</button>
      <p class="sheet-note">Generated images are saved in .termagent/generated/vertex/ inside this workspace.</p>
      <div id="vertexImagenOutput" class="sheet-list" aria-live="polite"></div>
    </form>
    <div class="sheet-item">
      <strong>Vertex control plane</strong>
      <small>Manage endpoints, deployments, models, tuning jobs, long-running operations, Model Garden access and IAM inspection. Mutating operations require provider:manage.</small>
      <div class="item-actions">
        <button class="btn" data-action="vertex-control-quick" data-profile-name="${esc(profileName)}" data-operation="endpoints.list" type="button">List endpoints</button>
        <button class="btn" data-action="vertex-control-quick" data-profile-name="${esc(profileName)}" data-operation="models.list" type="button">List models</button>
        <button class="btn" data-action="vertex-control-quick" data-profile-name="${esc(profileName)}" data-operation="tuningJobs.list" type="button">List tuning jobs</button>
      </div>
    </div>
    <form class="sheet-form" id="vertexControlForm" data-profile-name="${esc(profileName)}">
      <label for="vertexControlOperation">Control-plane operation</label>
      <select class="sheet-input" id="vertexControlOperation" name="operation">
        <optgroup label="Endpoints"><option>endpoints.list</option><option>endpoints.get</option><option>endpoints.create</option><option>endpoints.patch</option><option>endpoints.delete</option><option>endpoints.deploy</option><option>endpoints.undeploy</option><option>endpoints.mutateDeployedModel</option></optgroup>
        <optgroup label="Models"><option>models.list</option><option>models.get</option><option>models.delete</option></optgroup>
        <optgroup label="Tuning jobs"><option>tuningJobs.list</option><option>tuningJobs.get</option><option>tuningJobs.create</option><option>tuningJobs.cancel</option><option>tuningJobs.rebase</option></optgroup>
        <optgroup label="Operations"><option>operations.get</option></optgroup>
        <optgroup label="Model Garden"><option>modelGarden.model.get</option><option>modelGarden.eula.check</option><option>modelGarden.eula.accept</option><option>modelGarden.enable</option></optgroup>
        <optgroup label="IAM"><option>iam.getPolicy</option><option>iam.testPermissions</option></optgroup>
      </select>
      <label for="vertexControlResourceId">Endpoint / model / tuning-job ID (optional)</label><input class="sheet-input" id="vertexControlResourceId" name="resourceId" maxlength="512" placeholder="Resource ID or full resource name">
      <label for="vertexControlPublisherModel">Publisher model ID (optional)</label><input class="sheet-input" id="vertexControlPublisherModel" name="publisherModel" maxlength="256" placeholder="gemini-2.5-flash or claude model ID">
      <label for="vertexControlResource">IAM resource (optional)</label><input class="sheet-input" id="vertexControlResource" name="resource" maxlength="1024" placeholder="projects/PROJECT/locations/REGION/endpoints/ID">
      <label for="vertexControlPermissions">IAM permissions (comma-separated)</label><input class="sheet-input" id="vertexControlPermissions" name="permissions" maxlength="4096" placeholder="aiplatform.endpoints.get,aiplatform.endpoints.deploy">
      <label for="vertexControlOperationName">Long-running operation name</label><input class="sheet-input" id="vertexControlOperationName" name="operationName" maxlength="1024" placeholder="projects/PROJECT/locations/REGION/operations/ID">
      <label for="vertexControlApiVersion">Operation API version</label><select class="sheet-input" id="vertexControlApiVersion" name="apiVersion"><option value="v1">v1</option><option value="v1beta1">v1beta1</option></select>
      <label for="vertexControlPageSize">Page size</label><input class="sheet-input" id="vertexControlPageSize" name="pageSize" type="number" min="1" max="1000" value="100">
      <label for="vertexControlPageToken">Page token (optional)</label><input class="sheet-input" id="vertexControlPageToken" name="pageToken" maxlength="2048">
      <label for="vertexControlPayload">Request payload (JSON object, when required)</label><textarea class="sheet-input" id="vertexControlPayload" name="payload" rows="5" spellcheck="false" placeholder='{"displayName":"My endpoint"}'></textarea>
      <button class="btn btn-block" type="submit">Execute operation</button>
      <pre class="sheet-code" id="vertexControlOutput" role="status" aria-live="polite">Control-plane results will appear here.</pre>
    </form>
    <button class="sheet-action" data-action="provider-profiles" type="button">Back to provider profiles</button>`;
}

async function openPublicProviderCatalog(query = '', providerId = undefined, refresh = false) {
  const title = providerId ? `Model catalogue · ${providerId}` : 'Public model catalogue';
  openSheet(title, '<p class="sheet-note">Loading public model metadata from models.dev…</p>');
  try {
    const result = providerId
      ? await state.client.getPublicProviderCatalogModels(providerId, { ...(query ? { query } : {}), limit: 50, refresh })
      : await state.client.getPublicProviderCatalog({ ...(query ? { query } : {}), limit: 50, refresh });
    const freshness = `${esc(result.cacheStatus)}${result.stale ? ' · stale snapshot' : ''} · ${esc(new Date(Number(result.fetchedAt)).toLocaleString())}`;
    const searchForm = `<form class="sheet-form" id="publicProviderCatalogSearchForm" data-provider-id="${esc(providerId || '')}"><label for="publicProviderCatalogQuery">${providerId ? 'Search models' : 'Search providers or models'}</label><input class="sheet-input" id="publicProviderCatalogQuery" name="query" value="${esc(query)}" maxlength="200" placeholder="${providerId ? 'Model name or ID' : 'Provider, model, or gateway'}"><button class="btn" type="submit">Search</button></form>`;
    if (providerId) {
      const models = result.models || [];
      const modelMarkup = models.length ? `<div class="sheet-list">${models.map(model => {
        const limits = [model.contextWindow ? `Context ${Number(model.contextWindow).toLocaleString()}` : '', model.inputTokens ? `Input ${Number(model.inputTokens).toLocaleString()}` : '', model.outputTokens ? `Output ${Number(model.outputTokens).toLocaleString()}` : ''].filter(Boolean);
        const modalities = [...(model.modalities?.input || []).map(value => `in:${value}`), ...(model.modalities?.output || []).map(value => `out:${value}`)];
        const capabilities = Object.entries(model.capabilities || {}).filter(([, enabled]) => enabled === true).map(([name]) => name);
        const pricing = model.pricing ? [`Input $${model.pricing.inputPerMillion ?? '—'}`, `Output $${model.pricing.outputPerMillion ?? '—'}`].join(' · ') + ' / million tokens' : '';
        const adapter = model.matchingAdapterId ? `Candidate adapter: ${model.matchingAdapterId} (not a compatibility guarantee)` : model.adapterSupport === 'unsupported' ? `No mapped TermAgent adapter (${model.sdkPackage || 'SDK unspecified'})` : 'Adapter compatibility unknown';
        return `<div class="sheet-item"><strong>${esc(model.name)}</strong><small>${esc(model.id)}${model.family ? ` · ${esc(model.family)}` : ''}${model.status ? ` · ${esc(model.status)}` : ''}</small>${limits.length ? `<small>${esc(limits.join(' · '))}</small>` : ''}${capabilities.length ? `<small>Capabilities ${esc(capabilities.join(', '))}</small>` : ''}${modalities.length ? `<small>${esc(modalities.join(', '))}</small>` : ''}${pricing ? `<small>${esc(pricing)}</small>` : ''}<small>${esc(adapter)}</small></div>`;
      }).join('')}</div>` : '<p class="sheet-note">No matching models were found in this provider catalogue entry.</p>';
      $('#sheetBody').innerHTML = `<div class="sheet-item"><strong>models.dev · ${Number(result.total).toLocaleString()} models</strong><small>${freshness}</small>${result.warning ? `<small>${esc(result.warning)}</small>` : ''}</div>${searchForm}${modelMarkup}<button class="sheet-action" data-action="public-provider-catalog" type="button">Back to providers</button>`;
      return;
    }
    const providers = result.providers || [];
    const providerMarkup = providers.length ? `<div class="sheet-list">${providers.map(provider => `<div class="sheet-item"><strong>${esc(provider.name)}</strong><small>${esc(provider.id)} · ${Number(provider.modelCount).toLocaleString()} models · ${Number(provider.matchingModelCount).toLocaleString()} candidate adapter matches</small><small>${provider.matchingAdapterId ? `Candidate adapter: ${esc(provider.matchingAdapterId)} (not a compatibility guarantee)` : provider.adapterSupport === 'unsupported' ? `No mapped TermAgent adapter (${esc(provider.sdkPackage || 'SDK unspecified')})` : 'Adapter compatibility unknown'}</small><div class="item-actions"><button class="btn" data-action="public-provider-catalog-provider" data-provider-id="${esc(provider.id)}" type="button">Browse models</button>${provider.doc ? `<a class="sheet-link" href="${esc(provider.doc)}" target="_blank" rel="noopener noreferrer">Docs ↗</a>` : ''}</div></div>`).join('')}</div>` : '<p class="sheet-note">No providers matched this search.</p>';
    $('#sheetBody').innerHTML = `<div class="sheet-item"><strong>models.dev · ${Number(result.total).toLocaleString()} providers</strong><small>${freshness}</small>${result.warning ? `<small>${esc(result.warning)}</small>` : ''}<small>Public catalogue data is descriptive only. It does not register providers, authenticate accounts, or guarantee protocol compatibility.</small></div>${searchForm}${providerMarkup}<button class="btn" data-action="public-provider-catalog-refresh" type="button">Refresh catalogue</button><button class="sheet-action" data-action="provider-profiles" type="button">Back to provider profiles</button>`;
  } catch (error) {
    $('#sheetBody').innerHTML = `<p class="sheet-note">${esc(error.message || 'Could not load public provider catalogue')}</p><button class="btn" data-action="public-provider-catalog-refresh" type="button">Retry</button><button class="sheet-action" data-action="provider-profiles" type="button">Back to provider profiles</button>`;
  }
}

async function openProviderProfiles() {
  openSheet('Provider profiles', '<p class="sheet-note">Loading provider profiles and stored account metadata…</p>');
  try {
    const [catalog, accountResult, auth] = await Promise.all([
      state.client.listProviderProfiles(),
      state.client.listProviderCredentials(),
      state.client.getDevice(),
    ]);
    const accounts = accountResult.accounts || [];
    const canManage = canManageProviderCredentials(auth);
    const device = auth?.device;
    const approval = device && !canManage
      ? `<div class="sheet-item"><strong>Read-only profile view</strong><small>Request owner approval to edit, activate or attach provider accounts. The approval code is printed only in the server terminal.</small><button class="btn" data-action="request-provider-manage" data-return-view="profiles" type="button">Request owner approval</button></div>`
      : '';
    const profiles = catalog.profiles || [];
    const profileMarkup = profiles.length ? `<div class="sheet-list">${profiles.map(profile => {
      const identity = providerProfileIdentity(profile);
      const attached = accounts.find(account => account.id === profile.credentialRef);
      const choices = accounts.filter(account => account.providerId === identity && account.status === 'active');
      const attachControl = canManage && choices.length
        ? `<div class="sheet-form"><label for="attach-${esc(profile.name)}">Attach stored account</label><select class="sheet-input" id="attach-${esc(profile.name)}" data-profile-account-select="${esc(profile.name)}">${choices.map(account => `<option value="${esc(account.id)}" ${account.id === profile.credentialRef ? 'selected' : ''}>${esc(account.label)} · ${esc(account.id.slice(-8))}</option>`).join('')}</select><button class="btn" data-action="provider-profile-attach" data-profile-name="${esc(profile.name)}" type="button">Attach account</button></div>`
        : canManage ? `<small>No active stored accounts match provider identity “${esc(identity)}”. Create one in Provider accounts first.</small>` : '';
      const active = catalog.activeName === profile.name;
      const descriptor = (catalog.descriptors || []).find(item => item.id === profile.descriptorId);
      const adapter = (catalog.adapters || []).find(item => item.id === (profile.adapterId || descriptor?.adapterId || profile.provider));
      const oauthControl = canManage && profile.authMethod === 'oauth' && descriptor?.oauth
        ? `<div class="item-actions"><button class="btn" data-action="provider-oauth-connect" data-profile-name="${esc(profile.name)}" type="button">${attached ? 'Reconnect OAuth' : 'Connect OAuth'}</button></div>`
        : '';
      const deviceCodeControl = canManage && profile.authMethod === 'device-code' && descriptor?.deviceCode
        ? `<div class="item-actions"><button class="btn" data-action="provider-device-code-connect" data-profile-name="${esc(profile.name)}" type="button">${attached ? 'Reconnect with device code' : 'Connect with device code'}</button></div>`
        : '';
      const commandAuthControl = canManage && profile.authMethod === 'command' && descriptor?.commandAuth
        ? `<div class="item-actions"><button class="btn" data-action="provider-command-auth-connect" data-profile-name="${esc(profile.name)}" type="button">${attached ? 'Reconnect command credential' : 'Run authentication command'}</button></div>`
        : '';
      const discoverModelsControl = adapter?.capabilities?.modelDiscovery === 'supported'
        ? `<div class="item-actions"><button class="btn" data-action="provider-profile-discover-models" data-profile-name="${esc(profile.name)}" type="button">Discover models</button></div>`
        : '';
      const vertexToolsControl = canManage && ['google-vertex-gemini', 'google-vertex-anthropic'].includes(profile.descriptorId)
        ? `<div class="item-actions"><button class="btn" data-action="provider-profile-vertex-tools" data-profile-name="${esc(profile.name)}" type="button">Vertex platform tools</button></div>`
        : '';
      return `<div class="sheet-item"><strong>${esc(profile.name)} ${active ? '<span class="tag">Active</span>' : ''}</strong><small>${esc(profile.descriptorId || profile.provider)} · ${esc(profile.model)}</small><small>${esc(profile.baseUrl)} · identity ${esc(identity)}</small><small>Authentication: ${esc(profile.authMethod || 'none')} · ${profile.authMethod === 'cloud-identity' ? 'cloud identity configured' : profile.apiKeyConfigured ? 'credential configured' : 'no usable credential'}</small><small>Attached account: ${attached ? `${esc(attached.label)} (${esc(attached.status)})` : 'none'}</small>${attachControl}${oauthControl}${deviceCodeControl}${commandAuthControl}${discoverModelsControl}${vertexToolsControl}${canManage ? `<div class="item-actions"><button class="btn" data-action="provider-profile-edit" data-profile-name="${esc(profile.name)}" type="button">Edit</button>${active ? '' : `<button class="btn" data-action="provider-profile-activate" data-profile-name="${esc(profile.name)}" type="button">Set active</button>`}<button class="btn btn-danger" data-action="provider-profile-remove" data-profile-name="${esc(profile.name)}" type="button">Remove</button></div>` : ''}</div>`;
    }).join('')}</div>` : '<p class="sheet-note">No provider profiles are configured. Create a profile to keep model and endpoint settings separate from credential accounts.</p>';
    const descriptors = (catalog.descriptors || []).length;
    const accountWord = accounts.length === 1 ? 'stored account' : 'stored accounts';
    $('#sheetBody').innerHTML = `<button class="sheet-action" data-action="runtime" type="button">← Back to Runtime</button>${approval}<button class="btn btn-block" data-action="public-provider-catalog" type="button">Browse public model catalogue</button><div class="sheet-item"><strong>Active provider profile</strong><small>${esc(catalog.activeName || 'Environment / default configuration')} · ${esc(state.info?.provider || 'provider unknown')} · ${esc(state.info?.model || 'model unknown')}</small><small>Profile edits are applied to the daemon router. Running turns keep their already-resolved route.</small></div>${canManage ? '<button class="btn btn-block" data-action="provider-profile-add" type="button">Add provider profile</button>' : ''}<div class="sheet-item"><strong>Configured profiles (${profiles.length})</strong><small>${descriptors} registered provider descriptors · ${accounts.length} ${accountWord}</small></div>${profileMarkup}<div class="sheet-item"><strong>Account attachment rules</strong><small>An account can only be attached when its provider identity exactly matches the profile identity. Credentials are never copied into profile config or browser storage.</small></div><button class="sheet-action" data-action="provider-profiles-refresh" type="button">Refresh profiles and accounts</button><button class="sheet-action" data-action="provider-accounts" type="button">Open credential accounts${icon('chevron-right')}</button>`;
  } catch (error) {
    $('#sheetBody').innerHTML = `<p class="sheet-note">${esc(error.message || 'Could not load provider profiles')}</p><button class="btn" data-action="provider-profiles-refresh" type="button">Retry</button>`;
  }
}

async function openRuntime() {
  const info = state.info || {};
  const auth = await state.client.getDevice().catch(() => null);
  const device = auth?.device;
  const deviceMarkup = device
    ? `<div class="sheet-item"><strong>Paired device</strong><small>${esc(device.name || 'TermAgent Web')} · expires ${esc(new Date(Number(device.expiresAt || 0)).toLocaleString())}</small><small>Device ID: ${esc(device.id || 'unknown')}</small><small>Scopes: ${esc((device.scopes || []).join(', '))}</small></div><button class="sheet-action danger" data-action="revoke-device" type="button">Revoke this device token ${icon('lock')}</button>`
    : `<div class="sheet-item"><strong>Authentication</strong><small>${esc(auth?.authType || 'Not reported')} · no paired-device record</small></div>`;
  const features = Array.isArray(info.features) ? info.features : [];
  openSheet('Runtime', `<div class="sheet-item"><strong>Connection</strong><small>${esc(location.origin)} · ${state.wasConnected ? 'connected' : 'not connected'}</small></div><div class="sheet-item"><strong>Version</strong><small>${esc(info.version || 'Unknown')}</small></div><div class="sheet-item"><strong>Workspace</strong><small>${esc(info.cwd || 'Unknown')}</small></div><div class="sheet-item"><strong>Provider / model</strong><small>${esc(info.provider || 'Unknown')} · ${esc(info.model || 'Unknown')}</small></div>${deviceMarkup}<button class="sheet-action" data-action="provider-profiles" type="button"><span>Provider profiles and activation</span>${icon('chevron-right')}</button><button class="sheet-action" data-action="provider-accounts" type="button"><span>Provider accounts and audit</span>${icon('chevron-right')}</button><details class="sheet-details"><summary>Available protocol features (${features.length})</summary><p>${esc(features.join(', ') || 'Feature list unavailable')}</p></details><button class="sheet-action" data-action="reconnect" type="button"><span>Reconnect runtime</span>${icon('replay')}</button><button class="sheet-action danger" data-action="disconnect" type="button">Clear in-memory token</button><p class="sheet-note">Device tokens are not written to browser storage. Revoking this device immediately blocks future requests and closes its live streams.</p>`);
}
function openHelp() {
  openSheet('Web View commands', `<div class="sheet-list">${SLASH_COMMANDS.map((item) => `<div class="sheet-item"><strong>${esc(item.command)}</strong><p>${esc(item.desc)}</p></div>`).join('')}</div><p class="sheet-note">Enter sends on desktop. On touch devices, Enter inserts a newline; use the send button or Ctrl/⌘ + Enter.</p>`);
}

$('#subagentsBtn').addEventListener('click', () => void openSubagents());
$('#tasksBtn').addEventListener('click', () => void openTasks());
$('#checkpointsBtn').addEventListener('click', () => void openCheckpoints());
$('#memoryBtn').addEventListener('click', () => void openMemory());

/* ── P2 Feature Parity Panels: MCP, Extensions (Plugins & Skills), Automations & Health, Telegram ── */
async function refreshP2Counts() {
  if (!state.client) return;
  try {
    const [mcpRes, skillsRes, schedRes, tgRes] = await Promise.allSettled([
      state.client.listMCPServers(),
      state.client.listSkills(),
      state.client.listSchedules(false),
      state.client.telegramStatus(),
    ]);
    if (mcpRes.status === 'fulfilled') {
      const badge = $('#mcpCount');
      if (badge) badge.textContent = String((mcpRes.value?.servers || []).length);
    }
    if (skillsRes.status === 'fulfilled') {
      const badge = $('#extensionsCount');
      if (badge) badge.textContent = String((skillsRes.value?.skills || []).length);
    }
    if (schedRes.status === 'fulfilled') {
      const badge = $('#automationsCount');
      if (badge) badge.textContent = String((schedRes.value?.schedules || []).length);
    }
    if (tgRes.status === 'fulfilled') {
      const badge = $('#telegramBadge');
      const tg = tgRes.value || {};
      if (badge) badge.textContent = tg.paired ? 'Paired' : (tg.tokenConfigured ?? tg.configured) ? 'Setup' : 'Off';
    }
  } catch {}
}

function p2StatusTone(status) {
  const s = String(status || '').toLowerCase();
  if (['connected', 'healthy', 'active', 'ok', 'delivered', 'paired', 'ready'].includes(s)) return 'ok';
  if (['connecting', 'paused', 'degraded', 'pending', 'queued', 'reconnecting'].includes(s)) return 'warn';
  if (['error', 'failed', 'dead_letter', 'unhealthy', 'disconnected', 'revoked'].includes(s)) return 'err';
  return '';
}

async function openMcp(showAddForm = false) {
  setDrawer(false);
  openSheet('MCP servers', '<p class="sheet-note">Loading MCP servers…</p>', { kind: 'mcp' });
  try {
    const data = await state.client.listMCPServers();
    const servers = data?.servers || [];
    const badge = $('#mcpCount');
    if (badge) badge.textContent = String(servers.length);
    const listHtml = servers.length
      ? `<div>${servers.map((srv) => {
          const connected = srv.status === 'connected';
          const toolsCount = Array.isArray(srv.tools) ? srv.tools.length : Number(srv.toolCount || 0);
          const promptsCount = Array.isArray(srv.prompts) ? srv.prompts.length : Number(srv.promptCount || 0);
          const resCount = Array.isArray(srv.resources) ? srv.resources.length : Number(srv.resourceCount || 0);
          const transport = srv.transport || srv.config?.transport || (srv.config?.url ? 'streamable-http' : 'stdio');
          return `<div class="p2-card">
            <div class="p2-head-row">
              <strong>${esc(srv.name)}</strong>
              <span class="p2-status" data-tone="${p2StatusTone(srv.status)}">${esc(srv.status || 'disconnected')}</span>
            </div>
            <small>${esc(transport)} · ${toolsCount} tools · ${promptsCount} prompts · ${resCount} resources</small>
            ${srv.lastError ? `<small style="color:var(--red)">${esc(srv.lastError)}</small>` : ''}
            <div class="p2-actions ${connected ? 'p2-actions-3' : 'p2-actions-2'}">
              ${connected
                ? `<button class="p2-btn" type="button" data-action="mcp-disconnect" data-mcp-name="${esc(srv.name)}">Disconnect</button>
                   <button class="p2-btn" type="button" data-action="mcp-reconnect" data-mcp-name="${esc(srv.name)}">Reconnect</button>`
                : `<button class="p2-btn is-primary" type="button" data-action="mcp-connect" data-mcp-name="${esc(srv.name)}">Connect</button>`}
              <button class="p2-btn is-danger" type="button" data-action="mcp-remove" data-mcp-name="${esc(srv.name)}">Remove</button>
            </div>
          </div>`;
        }).join('')}</div>`
      : '<div class="p2-card"><strong>No MCP servers configured</strong><p>Add a stdio or Streamable HTTP MCP server to expose external tools, prompts, and resources.</p></div>';
    const addFormHtml = showAddForm ? `
      <form class="sheet-form p2-card" id="mcpAddForm" style="margin-bottom:10px">
        <label for="mcpName">Server name</label>
        <input class="sheet-input" id="mcpName" name="name" required maxlength="64" pattern="[A-Za-z0-9._-]+" placeholder="filesystem" autocomplete="off">
        <label for="mcpTransport">Transport</label>
        <select class="sheet-input" id="mcpTransport" name="transport">
          <option value="stdio">stdio (local command)</option>
          <option value="streamable-http">streamable-http (remote URL)</option>
        </select>
        <div id="mcpStdioFields">
          <label for="mcpCommand">Command</label>
          <input class="sheet-input" id="mcpCommand" name="command" placeholder="npx" autocomplete="off">
          <label for="mcpArgs">Arguments (space-separated)</label>
          <input class="sheet-input" id="mcpArgs" name="args" placeholder="-y @modelcontextprotocol/server-filesystem ." autocomplete="off">
        </div>
        <div id="mcpHttpFields" hidden>
          <label for="mcpUrl">Server URL</label>
          <input class="sheet-input" id="mcpUrl" name="url" placeholder="https://mcp.example.com/mcp" autocomplete="url">
        </div>
        <div class="p2-actions p2-actions-2" style="margin-top:8px">
          <button class="p2-btn is-primary" type="submit">Add server</button>
          <button class="p2-btn" type="button" data-action="mcp">Cancel</button>
        </div>
      </form>` : '';
    openSheet('MCP servers', `
      <div class="p2-toolbar">
        <button class="p2-btn is-primary" type="button" data-action="mcp-add-form">+ Add server</button>
        <button class="p2-btn" type="button" data-action="mcp">Refresh</button>
      </div>
      ${addFormHtml}
      ${listHtml}
    `, { kind: 'mcp' });
  } catch (error) {
    openSheet('MCP servers', `<div class="sheet-item"><strong>Could not load MCP servers</strong><p>${esc(error.message || 'Request failed')}</p></div>`, { kind: 'mcp' });
  }
}

function formatInstallsCompact(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num) || num <= 0) return '';
  if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}K`;
  return String(num);
}

async function openExtensions({ tab = 'skills', query = '', refresh = false } = {}) {
  setDrawer(false);
  const tabsHtml = `<div class="seg p2-tabs">
    <button type="button" data-action="extensions-tab" data-tab="skills" aria-pressed="${tab === 'skills'}">Skills</button>
    <button type="button" data-action="extensions-tab" data-tab="discover" aria-pressed="${tab === 'discover'}">Discover</button>
    <button type="button" data-action="extensions-tab" data-tab="plugins" aria-pressed="${tab === 'plugins'}">Plugins</button>
  </div>`;
  openSheet('Extensions', `${tabsHtml}<p class="sheet-note">Loading ${esc(tab)}…</p>`, { kind: 'extensions' });
  try {
    let bodyHtml = '';
    if (tab === 'skills') {
      const data = await state.client.listSkills();
      const skills = data?.skills || [];
      const badge = $('#extensionsCount');
      if (badge) badge.textContent = String(skills.length);
      bodyHtml = skills.length
        ? `<div>${skills.map((s) => `<div class="p2-card">
            <div class="p2-head-row">
              <strong>${esc(s.name || s.id)}</strong>
              <span class="p2-meta-num">${s.commandName ? `/${esc(s.commandName)}` : 'installed'}</span>
            </div>
            <p>${esc(s.description || 'No description provided.')}</p>
            <small>${s.userInvocable === false ? 'Model-only' : 'User & model invocable'}${s.argumentHint ? ` · args: ${esc(s.argumentHint)}` : ''}</small>
          </div>`).join('')}</div>`
        : `<div class="p2-card"><strong>No skills installed yet</strong><p>Switch to Discover to browse and install community skills from skills.sh.</p>
           <div class="p2-actions"><button class="p2-btn is-primary" type="button" data-action="extensions-tab" data-tab="discover">Browse skills.sh</button></div></div>`;
    } else if (tab === 'discover') {
      const data = await state.client.discoverSkills(query, refresh);
      const items = data?.skills || [];
      const searchForm = `<form class="p2-search-row" id="skillsDiscoverForm">
        <input class="sheet-input" id="skillsDiscoverQuery" name="q" type="search" value="${esc(query)}" placeholder="Search skills.sh…" autocomplete="off">
        <button class="p2-btn is-primary" type="submit">Search</button>
        <button class="p2-btn" type="button" data-action="extensions-discover-refresh">Refresh</button>
      </form>`;
      const metaNote = `<p class="p2-note">${esc(data?.source || 'skills.sh')} · ${items.length} skills · clones full folder (SKILL.md, references, scripts).</p>`;
      const listHtml = items.length
        ? `<div>${items.slice(0, 40).map((item) => {
            const installs = formatInstallsCompact(item.installs);
            return `<div class="p2-card">
              <div class="p2-head-row">
                <strong>${esc(item.name || item.skillId)}</strong>
                ${installs ? `<span class="p2-meta-num">${esc(installs)} installs</span>` : ''}
              </div>
              <small>${esc(item.source)} / ${esc(item.skillId)}</small>
              ${item.description ? `<p>${esc(item.description)}</p>` : ''}
              <div class="p2-actions p2-actions-2">
                <button class="p2-btn is-primary" type="button" data-action="skill-install" data-source="${esc(item.source)}" data-skill-id="${esc(item.skillId)}" data-skill-name="${esc(item.name || item.skillId)}" data-scope="user">Install (User)</button>
                <button class="p2-btn" type="button" data-action="skill-install" data-source="${esc(item.source)}" data-skill-id="${esc(item.skillId)}" data-skill-name="${esc(item.name || item.skillId)}" data-scope="project">Install (Project)</button>
              </div>
            </div>`;
          }).join('')}</div>`
        : '<div class="p2-card"><strong>No matching skills found</strong><p>Try a different keyword or refresh the live skills.sh catalog.</p></div>';
      bodyHtml = searchForm + metaNote + listHtml;
    } else {
      const data = await state.client.listPlugins();
      const packages = data?.packages || [];
      const installedEntries = Object.entries(data?.installed || {});
      const marketplaces = Object.entries(data?.marketplaces || {});
      const pkgHtml = packages.length
        ? `<p class="sheet-group">Discovered plugin packages (${packages.length})</p><div>${packages.map((pkg) => `<div class="p2-card">
            <div class="p2-head-row"><strong>${esc(pkg.name)}</strong><span class="p2-status" data-tone="${pkg.enabled ? 'ok' : 'warn'}">${pkg.enabled ? 'enabled' : 'disabled'}</span></div>
            <small>${esc(pkg.version || 'local')} · ${esc(pkg.source || 'workspace')}</small>
            ${pkg.description ? `<p>${esc(pkg.description)}</p>` : ''}
          </div>`).join('')}</div>`
        : '<div class="p2-card"><strong>No local plugin packages discovered</strong><p>Place plugins in <code>.termagent/plugins/</code> or install from a marketplace via <code>/plugins</code>.</p></div>';
      const instHtml = installedEntries.length
        ? `<p class="sheet-group">Installed marketplace plugins (${installedEntries.length})</p><div>${installedEntries.map(([key, val]) => `<div class="p2-card"><strong>${esc(key)}</strong><small>${esc(Array.isArray(val) ? `${val.length} install(s)` : (val?.version || 'installed'))}</small></div>`).join('')}</div>`
        : '';
      const mktHtml = marketplaces.length
        ? `<p class="sheet-group">Configured marketplaces (${marketplaces.length})</p><div>${marketplaces.map(([name, m]) => `<div class="p2-card"><strong>${esc(name)}</strong><small>${esc(m?.source?.repo || m?.source?.url || m?.source?.path || 'registered')}</small></div>`).join('')}</div>`
        : '';
      bodyHtml = pkgHtml + instHtml + mktHtml;
    }
    openSheet('Extensions', tabsHtml + bodyHtml, { kind: 'extensions' });
  } catch (error) {
    openSheet('Extensions', `${tabsHtml}<div class="sheet-item"><strong>Could not load ${esc(tab)}</strong><p>${esc(error.message || 'Request failed')}</p></div>`, { kind: 'extensions' });
  }
}

let activeTelegramPairing = null;
const TELEGRAM_PREF_CATEGORIES = [
  ['owner.message', 'Agent messages (notify_owner)', true],
  ['run.failed', 'Run failed', true],
  ['run.completed', 'Run completed (opt-in)', false],
  ['permission.required', 'Permission required', true],
  ['task.completed', 'Background task completed', true],
  ['task.failed', 'Background task failed', true],
  ['schedule.report', 'Scheduled reports', true],
  ['daemon.degraded', 'Daemon degraded', true],
  ['daemon.recovered', 'Daemon recovered', true],
];

function startTelegramPairingPoll(expiresAt) {
  stopTelegramPolling();
  const tick = async () => {
    if (state.sheetKind !== 'telegram' || !state.client) return;
    if (expiresAt && Date.now() > expiresAt) {
      activeTelegramPairing = null;
      await openTelegram(null, { tone: 'warn', text: 'Pairing code expired. Create a fresh pairing code to try again.' });
      return;
    }
    try {
      const res = await state.client.telegramPoll();
      if (state.sheetKind !== 'telegram') return;
      if (res?.paired || res?.status?.paired) {
        activeTelegramPairing = null;
        const uname = res?.status?.owner?.username ? ` (@${res.status.owner.username})` : '';
        toast(`Telegram paired${uname}!`);
        await openTelegram(null, { tone: 'ok', text: `Paired${uname}. Your bot replied in Telegram — send a test message to verify notifications.` });
        return;
      }
      telegramPollTimer = setTimeout(tick, 2500);
    } catch {
      if (state.sheetKind === 'telegram') telegramPollTimer = setTimeout(tick, 6000);
    }
  };
  telegramPollTimer = setTimeout(tick, 2500);
}

async function openTelegram(pairingInfo = activeTelegramPairing, feedback = null) {
  setDrawer(false);
  if (pairingInfo) activeTelegramPairing = pairingInfo;
  openSheet('Telegram companion', '<p class="sheet-note">Loading Telegram companion status…</p>', { kind: 'telegram' });
  try {
    const [status, prefsRes, notifsRes] = await Promise.all([
      state.client.telegramStatus(),
      state.client.getNotificationPreferences().catch(() => null),
      state.client.listNotifications({}).catch(() => ({ records: [] })),
    ]);
    const isConfigured = Boolean(status?.tokenConfigured ?? status?.configured);
    const isVerified = Boolean(status?.bot?.username || status?.bot?.id);
    const isPaired = Boolean(status?.paired);
    if (isPaired) activeTelegramPairing = null;
    const currentPairing = !isPaired && activeTelegramPairing && Number(activeTelegramPairing.expiresAt || 0) > Date.now()
      ? activeTelegramPairing
      : null;

    const badge = $('#telegramBadge');
    if (badge) badge.textContent = isPaired ? 'Paired' : isConfigured ? 'Setup' : 'Off';
    const tone = isPaired ? 'ok' : isConfigured ? 'warn' : '';
    const stateLabel = isPaired ? 'Paired' : isConfigured ? 'Configured (unpaired)' : 'Not configured';
    const recentRecords = (notifsRes?.records || []).slice(-5).reverse();
    const hasDelivered = recentRecords.some((rec) => rec.status === 'delivered');
    const activeStep = !isConfigured ? 1 : !isVerified ? 2 : !isPaired ? 3 : 4;
    const stepClass = (n) => (n < activeStep || (n === 4 && isPaired && hasDelivered) ? 'is-done' : n === activeStep ? 'is-active' : '');
    const botHandle = status?.bot?.username ? `@${esc(status.bot.username)}` : (status?.bot?.id ? `bot #${esc(status.bot.id)}` : '');

    const feedbackHtml = feedback?.text
      ? `<div class="tg-feedback" data-tone="${esc(feedback.tone || 'ok')}" role="status">${esc(feedback.text)}</div>`
      : '';

    const pairingDeepLink = currentPairing?.deepLink || (currentPairing?.code && status?.bot?.username
      ? `https://t.me/${encodeURIComponent(status.bot.username)}?start=${encodeURIComponent(currentPairing.code)}`
      : '');
    const pairingBox = currentPairing?.code
      ? `<div class="p2-card" style="margin-top:8px">
          <div class="p2-head-row"><strong>Step 3 · One-time pairing code</strong><span class="p2-status" data-tone="warn">Waiting…</span></div>
          <div class="p2-code-box">/start ${esc(currentPairing.code)}</div>
          <small>Expires at ${esc(new Date(Number(currentPairing.expiresAt || Date.now())).toLocaleTimeString())}. Auto-polling every 2.5s — your bot replies automatically when paired.</small>
          <div class="p2-actions p2-actions-2" style="margin-top:8px">
            ${pairingDeepLink ? `<a class="p2-btn is-primary tg-link-btn" href="${esc(pairingDeepLink)}" target="_blank" rel="noopener noreferrer">Open in Telegram</a>` : ''}
            <button class="p2-btn" type="button" data-action="telegram-copy-pair" data-pair-cmd="/start ${esc(currentPairing.code)}">Copy command</button>
          </div>
        </div>`
      : '';

    const prefs = prefsRes?.preferences;
    const prefsHtml = prefs
      ? `<details class="p2-card" style="margin-top:8px">
          <summary style="cursor:pointer;font-weight:600;font-size:13px">Notification preferences</summary>
          <div style="margin-top:8px">
            <label class="tg-check-row"><input id="tgPrefEnabled" type="checkbox" ${prefs.enabled ? 'checked' : ''} /><span>Notifications enabled</span></label>
            <label class="sheet-label" for="tgPrefMinImportance" style="margin-top:6px">Minimum importance</label>
            <select id="tgPrefMinImportance" class="sheet-input">
              ${['low', 'normal', 'high', 'urgent'].map((lvl) => `<option value="${lvl}" ${prefs.minImportance === lvl ? 'selected' : ''}>${lvl}</option>`).join('')}
            </select>
            <div class="tg-prefs-grid">
              ${TELEGRAM_PREF_CATEGORIES.map(([key, label, def]) => {
                const val = prefs.categories?.[key];
                const checked = val === undefined ? def : Boolean(val);
                return `<label class="tg-check-row"><input type="checkbox" data-tg-cat="${esc(key)}" ${checked ? 'checked' : ''} /><span>${esc(label)}</span></label>`;
              }).join('')}
            </div>
            <label class="tg-check-row"><input id="tgPrefQuietEnabled" type="checkbox" ${prefs.quietHours?.enabled ? 'checked' : ''} /><span>Quiet hours</span></label>
            <div class="tg-quiet-row">
              <div><small>Start hour (0–23)</small><input id="tgPrefQuietStart" class="sheet-input" type="number" min="0" max="23" value="${esc(prefs.quietHours?.startHour ?? 22)}" /></div>
              <div><small>End hour (0–23)</small><input id="tgPrefQuietEnd" class="sheet-input" type="number" min="0" max="23" value="${esc(prefs.quietHours?.endHour ?? 7)}" /></div>
            </div>
            <div class="p2-actions" style="margin-top:8px">
              <button class="p2-btn is-primary" type="button" data-action="telegram-prefs-save">Save preferences</button>
            </div>
          </div>
        </details>`
      : '';

    const recentHtml = recentRecords.length
      ? `<div class="p2-card" style="margin-top:8px">
          <strong>Recent notifications</strong>
          ${recentRecords.map((rec) => `<div class="tg-outbox-row"><span class="tg-outbox-title">${esc(rec.title || rec.category || 'Notification')}</span><span class="p2-status" data-tone="${p2StatusTone(rec.status)}">${esc(rec.status)}</span></div>`).join('')}
        </div>`
      : '';

    openSheet('Telegram companion', `
      <div class="tg-stepper" aria-label="Setup steps">
        <div class="tg-step ${stepClass(1)}">${isConfigured ? '✓' : '1'} Bot</div>
        <div class="tg-step ${stepClass(2)}">${isVerified ? '✓' : '2'} Verify</div>
        <div class="tg-step ${stepClass(3)}">${isPaired ? '✓' : '3'} Pair</div>
        <div class="tg-step ${stepClass(4)}">${isPaired && hasDelivered ? '✓' : '4'} Test</div>
      </div>
      ${feedbackHtml}
      <div class="p2-grid-2">
        <div class="p2-stat"><small>Status</small><span class="p2-status" data-tone="${tone}">${esc(stateLabel)}</span></div>
        <div class="p2-stat"><small>Bot</small><strong class="tg-bot-handle" title="${botHandle}">${botHandle || (isConfigured ? 'Unverified' : 'Not set')}</strong></div>
      </div>
      <div class="p2-card">
        <strong>Step 1 · Connect your @BotFather bot</strong>
        ${!isConfigured ? `<ol class="tg-steps-list">
          <li>Open Telegram, message <code>@BotFather</code>, and send <code>/newbot</code>.</li>
          <li>Pick a name and username ending in <code>bot</code>.</li>
          <li>Paste the Bot API token below. It is verified live via <code>getMe</code> and stored only on the daemon host (<code>0600</code>).</li>
        </ol>` : `<small>Token source: <code>${esc(status?.tokenSource || 'configured')}</code> · ingress: <code>${esc(status?.ingressMode || 'polling')}</code></small>`}
        ${status?.webhookActive ? `<div class="tg-feedback" data-tone="warn" style="margin:6px 0">Active webhook detected (${esc(status.webhookUrl || 'configured')}). Clear it before polling updates.</div>` : ''}
        ${status?.lastError ? `<div class="tg-feedback" data-tone="err" style="margin:6px 0">${esc(status.lastError)}</div>` : ''}
        <label class="sheet-label" for="telegramTokenInput" style="margin-top:6px">${isConfigured ? 'Replace bot token (write-only)' : 'Bot API token (write-only)'}</label>
        <input id="telegramTokenInput" class="sheet-input" type="password" placeholder="123456789:AAH..." autocomplete="off" spellcheck="false" />
        <label class="tg-check-row" style="margin-top:4px"><input id="telegramClearWebhook" type="checkbox" checked /><span>Clear any conflicting webhook on save</span></label>
        <div class="p2-actions p2-actions-2" style="margin-top:8px">
          <button class="p2-btn is-primary" type="button" data-action="telegram-token-save">${isConfigured ? 'Update & verify' : 'Save & verify'}</button>
          ${isConfigured ? '<button class="p2-btn" type="button" data-action="telegram-verify">Verify bot</button>' : '<button class="p2-btn" type="button" data-action="telegram">Refresh</button>'}
        </div>
        ${status?.webhookActive ? '<div class="p2-actions" style="margin-top:6px"><button class="p2-btn is-danger" type="button" data-action="telegram-webhook-clear">Clear active webhook</button></div>' : ''}
        ${status?.tokenSource === 'store' ? '<div class="p2-actions" style="margin-top:6px"><button class="p2-btn is-danger" type="button" data-action="telegram-token-clear">Remove stored token</button></div>' : ''}
      </div>
      <div class="p2-card" style="margin-top:8px">
        <strong>Step 3 & 4 · Pair & test delivery</strong>
        ${isPaired ? `<small>Owner paired${status?.owner?.username ? ` (@${esc(status.owner.username)})` : ''}${status?.owner?.chatIdMasked ? ` · chat ${esc(status.owner.chatIdMasked)}` : ''}</small>` : '<small>No private owner chat paired yet.</small>'}
        ${Number(status?.lastUpdateId || 0) > 0 ? `<small>Last update ID: ${esc(status.lastUpdateId)}</small>` : ''}
        <div class="p2-actions p2-actions-2" style="margin-top:8px">
          <button class="p2-btn ${isConfigured && !isPaired ? 'is-primary' : ''}" type="button" data-action="telegram-pair" ${!isConfigured ? 'disabled' : ''}>${isPaired ? 'New pair code' : 'Pair chat'}</button>
          <button class="p2-btn ${isPaired ? 'is-primary' : ''}" type="button" data-action="telegram-test" ${!isPaired ? 'disabled' : ''}>Send test</button>
          <button class="p2-btn" type="button" data-action="telegram-poll" ${!isConfigured ? 'disabled' : ''}>Poll updates</button>
          <button class="p2-btn" type="button" data-action="telegram-dispatch" ${!isPaired ? 'disabled' : ''}>Dispatch</button>
        </div>
        ${isPaired ? '<div class="p2-actions" style="margin-top:8px"><button class="p2-btn is-danger" type="button" data-action="telegram-revoke">Revoke paired owner</button></div>' : ''}
      </div>
      ${pairingBox}
      ${prefsHtml}
      ${recentHtml}
      <p class="sheet-note">The agent uses <code>notify_owner</code> (no recipient argument) only for your paired private chat. Bot tokens stay strictly on the daemon host and are never returned to the browser, agent, or shell.</p>
    `, { kind: 'telegram' });

    if (currentPairing && status?.ingressMode === 'polling') {
      startTelegramPairingPoll(Number(currentPairing.expiresAt || 0));
    }
  } catch (error) {
    openSheet('Telegram companion', `<div class="sheet-item"><strong>Could not load Telegram status</strong><p>${esc(error.message || 'Request failed')}</p></div>`, { kind: 'telegram' });
  }
}

async function openAutomations({ tab = 'schedules', showCreateForm = false } = {}) {
  setDrawer(false);
  const tabsHtml = `<div class="seg p2-tabs">
    <button type="button" data-action="automations-tab" data-tab="schedules" aria-pressed="${tab === 'schedules'}">Schedules</button>
    <button type="button" data-action="automations-tab" data-tab="health" aria-pressed="${tab === 'health'}">Health</button>
    <button type="button" data-action="automations-tab" data-tab="notifications" aria-pressed="${tab === 'notifications'}">Outbox</button>
  </div>`;
  openSheet('Automations & Health', `${tabsHtml}<p class="sheet-note">Loading ${esc(tab)}…</p>`, { kind: 'automations' });
  try {
    let bodyHtml = '';
    if (tab === 'schedules') {
      const [schedData, ledgerData] = await Promise.all([
        state.client.listSchedules(false),
        state.client.listAutomationLedger(10).catch(() => ({ entries: [] })),
      ]);
      const schedules = schedData?.schedules || [];
      const ledger = ledgerData?.entries || [];
      const badge = $('#automationsCount');
      if (badge) badge.textContent = String(schedules.length);
      const formHtml = showCreateForm ? `
        <form class="sheet-form p2-card" id="scheduleCreateForm" style="margin-bottom:10px">
          <label for="schedName">Schedule name</label>
          <input class="sheet-input" id="schedName" name="name" required maxlength="80" placeholder="Daily repo health check" autocomplete="off">
          <label for="schedPrompt">Prompt</label>
          <textarea class="sheet-textarea" id="schedPrompt" name="prompt" required rows="2" placeholder="Run tests and summarize any regressions."></textarea>
          <label for="schedInterval">Interval (seconds, e.g. 3600)</label>
          <input class="sheet-input" id="schedInterval" name="intervalSeconds" type="number" min="60" value="3600" required>
          <div class="p2-actions p2-actions-2" style="margin-top:8px">
            <button class="p2-btn is-primary" type="submit">Create schedule</button>
            <button class="p2-btn" type="button" data-action="automations-tab" data-tab="schedules">Cancel</button>
          </div>
        </form>` : '';
      const schedList = schedules.length
        ? `<div>${schedules.map((sc) => {
            const paused = sc.status === 'paused';
            const trig = sc.trigger?.kind === 'every' ? `Every ${Math.round((sc.trigger.intervalMs || 0) / 1000)}s` : sc.trigger?.kind === 'cron' ? `Cron: ${sc.trigger.expression}` : (sc.trigger?.kind || 'scheduled');
            return `<div class="p2-card">
              <div class="p2-head-row">
                <strong>${esc(sc.name || sc.id)}</strong>
                <span class="p2-status" data-tone="${p2StatusTone(sc.status)}">${esc(sc.status || 'active')}</span>
              </div>
              <small>${esc(trig)}${sc.nextRunAt ? ` · next ${esc(new Date(Number(sc.nextRunAt)).toLocaleString())}` : ''}</small>
              <p>${esc(sc.prompt || '')}</p>
              <div class="p2-actions p2-actions-3">
                <button class="p2-btn is-primary" type="button" data-action="schedule-trigger" data-schedule-id="${esc(sc.id)}">Run now</button>
                ${paused
                  ? `<button class="p2-btn" type="button" data-action="schedule-resume" data-schedule-id="${esc(sc.id)}">Resume</button>`
                  : `<button class="p2-btn" type="button" data-action="schedule-pause" data-schedule-id="${esc(sc.id)}">Pause</button>`}
                <button class="p2-btn is-danger" type="button" data-action="schedule-remove" data-schedule-id="${esc(sc.id)}">Remove</button>
              </div>
            </div>`;
          }).join('')}</div>`
        : '<div class="p2-card"><strong>No scheduled automations</strong><p>Create a recurring schedule to run prompts automatically on a timer.</p></div>';
      const ledgerHtml = ledger.length
        ? `<p class="sheet-group">Recent runs (${ledger.length})</p><div>${ledger.slice(0, 6).map((e) => `<div class="p2-card">
            <div class="p2-head-row"><strong>${esc(e.scheduleId || e.id)}</strong><span class="p2-status" data-tone="${p2StatusTone(e.status)}">${esc(e.status)}</span></div>
            <small>${esc(e.triggerKind || 'run')} · ${esc(new Date(Number(e.admittedAt || e.createdAt || Date.now())).toLocaleString())}</small>
          </div>`).join('')}</div>`
        : '';
      bodyHtml = `<div class="p2-toolbar">
        <button class="p2-btn is-primary" type="button" data-action="schedule-new-form">+ New schedule</button>
        <button class="p2-btn" type="button" data-action="automations-tab" data-tab="schedules">Refresh</button>
      </div>${formHtml}${schedList}${ledgerHtml}`;
    } else if (tab === 'health') {
      const data = await state.client.operationalHealth();
      const health = data?.health || {};
      const watchdog = data?.watchdog || {};
      const overall = watchdog.status || health.status || 'healthy';
      bodyHtml = `
        <div class="p2-grid-2">
          <div class="p2-stat"><small>Daemon status</small><span class="p2-status" data-tone="${p2StatusTone(overall)}">${esc(overall)}</span></div>
          <div class="p2-stat"><small>Outbox pending</small><strong>${esc(health.outbox?.pending ?? 0)}</strong></div>
          <div class="p2-stat"><small>Dead letters</small><strong>${esc(health.outbox?.deadLetter ?? 0)}</strong></div>
          <div class="p2-stat"><small>Active schedules</small><strong>${esc(health.automations?.activeSchedules ?? 0)}</strong></div>
        </div>
        <div class="p2-card">
          <strong>Operational snapshot</strong>
          <small>Collected: ${esc(new Date(Number(health.collectedAt || Date.now())).toLocaleString())}</small>
          <small>Stale ticks: ${esc(watchdog.consecutiveStaleTicks ?? 0)} · Process failure: ${watchdog.processFailure ? 'yes' : 'no'}</small>
          <small>Telegram: ${esc(health.telegram?.paired ? 'paired' : (health.telegram?.tokenConfigured ?? health.telegram?.configured) ? 'configured' : 'not configured')}</small>
        </div>
        <div class="p2-actions p2-actions-2" style="margin-top:10px">
          <button class="p2-btn is-primary" type="button" data-action="health-recover">Run recovery</button>
          <button class="p2-btn" type="button" data-action="automations-tab" data-tab="health">Refresh</button>
        </div>`;
    } else {
      const data = await state.client.listNotifications({});
      const records = data?.records || [];
      bodyHtml = `<div class="p2-toolbar">
          <button class="p2-btn is-primary" type="button" data-action="telegram-dispatch">Dispatch pending</button>
          <button class="p2-btn" type="button" data-action="automations-tab" data-tab="notifications">Refresh</button>
        </div>` + (records.length
        ? `<div>${records.slice(0, 30).map((rec) => `<div class="p2-card">
            <div class="p2-head-row"><strong>${esc(rec.title || rec.category || 'Notification')}</strong><span class="p2-status" data-tone="${p2StatusTone(rec.status)}">${esc(rec.status)}</span></div>
            <p>${esc(rec.summary || '')}</p>
            <small>${esc(rec.category || 'general')} · ${esc(new Date(Number(rec.createdAt || Date.now())).toLocaleString())}</small>
          </div>`).join('')}</div>`
        : '<div class="p2-card"><strong>Notification outbox is empty</strong><p>Task completions, alerts, and approval notices queued for delivery will appear here.</p></div>');
    }
    openSheet('Automations & Health', tabsHtml + bodyHtml, { kind: 'automations' });
  } catch (error) {
    openSheet('Automations & Health', `${tabsHtml}<div class="sheet-item"><strong>Could not load ${esc(tab)}</strong><p>${esc(error.message || 'Request failed')}</p></div>`, { kind: 'automations' });
  }
}

$('#mcpBtn')?.addEventListener('click', () => { void openMcp(); });
$('#extensionsBtn')?.addEventListener('click', () => { void openExtensions(); });
$('#automationsBtn')?.addEventListener('click', () => { void openAutomations(); });
$('#telegramBtn')?.addEventListener('click', () => { void openTelegram(); });
$('#runtimeBtn').addEventListener('click', () => { void openRuntime(); });

document.addEventListener('change', (event) => {
  if (event.target.matches('#mcpTransport')) {
    const isHttp = event.target.value === 'streamable-http';
    const stdioEl = $('#mcpStdioFields');
    const httpEl = $('#mcpHttpFields');
    if (stdioEl) stdioEl.hidden = isHttp;
    if (httpEl) httpEl.hidden = !isHttp;
    return;
  }
  const form = event.target.closest('#providerProfileForm');
  if (!form) return;
  if (event.target.matches('#providerProfileDescriptor, #providerProfileIdentity')) {
    if (event.target.matches('#providerProfileDescriptor')) {
      const baseUrl = $('#providerProfileBaseUrl', form);
      const nextDefault = event.target.selectedOptions?.[0]?.dataset.defaultBaseUrl || '';
      if (baseUrl && (!baseUrl.value.trim() || baseUrl.value === baseUrl.dataset.descriptorDefaultBaseUrl)) {
        baseUrl.value = nextDefault;
      }
      if (baseUrl) baseUrl.dataset.descriptorDefaultBaseUrl = nextDefault;
      const idField = $('#providerProfileIdentity', form);
      const nextId = event.target.selectedOptions?.[0]?.dataset.identity || 'provider identity';
      if (idField) idField.placeholder = `Defaults to ${nextId}`;
      const vertexSettings = $('#providerProfileVertexSettings', form);
      const isGoogleAdc = event.target.selectedOptions?.[0]?.dataset.cloudIdentityStrategy === 'google-adc';
      if (vertexSettings) vertexSettings.hidden = !isGoogleAdc;
      const project = $('#providerProfileVertexProject', form);
      if (project) project.required = isGoogleAdc;
      const cfSettings = $('#providerProfileCloudflareSettings', form);
      const cfAcc = $('#providerProfileCloudflareAccountId', form);
      const cfGwWrap = $('#providerProfileCloudflareGatewayWrap', form);
      const cfGw = $('#providerProfileCloudflareGatewayId', form);
      const selectedId = event.target.value;
      const isCf = isCloudflareDescriptor(selectedId);
      const isCfGw = selectedId === 'cloudflare-ai-gateway';
      if (cfSettings) cfSettings.hidden = !isCf;
      if (cfAcc) { cfAcc.disabled = !isCf; cfAcc.required = isCf; }
      if (cfGwWrap) cfGwWrap.hidden = !isCfGw;
      if (cfGw) { cfGw.disabled = !isCfGw; cfGw.required = isCfGw; }
      if (isCf) syncCloudflareFormBaseUrl(form);
    }
    updateProviderProfileAuthOptions(form);
  }
  if (event.target.matches('#providerProfileCloudflareAccountId, #providerProfileCloudflareGatewayId')) {
    syncCloudflareFormBaseUrl(form);
  }
  if (event.target.matches('#providerProfileAuth')) {
    updateProviderProfileAuthOptions(form);
  }
});

document.addEventListener('input', (event) => {
  if (event.target.matches('#providerProfileCloudflareAccountId, #providerProfileCloudflareGatewayId')) {
    const form = event.target.closest('#providerProfileForm');
    if (form) syncCloudflareFormBaseUrl(form);
  }
});

document.addEventListener('click', async (event) => {
  const themeButton = event.target.closest('[data-theme-choice]');
  if (themeButton) {
    state.theme = themeButton.dataset.themeChoice;
    localStore.set('termagent:theme', state.theme);
    applyTheme();
    return;
  }
  const actionButton = event.target.closest('[data-action]');
  if (!actionButton) return;
  const action = actionButton.dataset.action;
  try {
    if (action === 'memory-open') await openMemory();
    else if (action === 'memory-new') openMemoryCreateForm();
    else if (action === 'memory-derived') await openMemoryDerived();
    else if (action === 'memory-export') await openMemoryExport();
    else if (action === 'memory-copy-export') {
      if (state.lastMemoryExport && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(state.lastMemoryExport);
        toast('Export JSON copied to clipboard');
      } else {
        toast('Select and copy the JSON text below');
      }
    }
    else if (action === 'memory-import-form') openMemoryImportForm();
    else if (action === 'memory-import-dryrun') {
      const raw = $('#memoryImportJson')?.value?.trim() || '';
      const mode = $('#memoryImportMode')?.value === 'replace' ? 'replace' : 'merge';
      if (!raw) { toast('Paste a knowledge export bundle JSON first'); return; }
      const parsed = JSON.parse(raw);
      const res = await state.client.importKnowledge(parsed, { mode, dryRun: true });
      const el = $('#memoryImportPreview');
      if (el) el.innerHTML = `<div class="sheet-item"><strong>Dry-run preview (${esc(res.mode)})</strong><p>+${res.added.length} added · ~${res.updated.length} updated · =${res.unchanged.length} unchanged · -${res.removed.length} removed · total after: ${res.totalAfter}</p></div>`;
    }
    else if (action === 'memory-backups') await openMemoryBackups();
    else if (action === 'memory-check') {
      const report = await state.client.checkKnowledgeInvalidations();
      toast(report.markedStale.length ? `Marked ${report.markedStale.length} record(s) stale` : `Checked ${report.checked} record(s): all fresh`);
      await openMemory();
    }
    else if (action === 'memory-verify') {
      const id = actionButton.dataset.recordId;
      await state.client.verifyKnowledge(id, { refreshFileRefs: true });
      toast('Record re-verified and file hashes refreshed');
      await openMemory();
    }
    else if (action === 'memory-invalidate') {
      const id = actionButton.dataset.recordId;
      const reason = prompt('Reason for invalidating this knowledge record:', 'Outdated or superseded');
      if (!reason) return;
      await state.client.invalidateKnowledge(id, { reason });
      toast('Record invalidated');
      await openMemory();
    }
    else if (action === 'memory-rollback') {
      const backupId = actionButton.dataset.backupId;
      if (!confirm(`Roll back project memory to ${backupId}?`)) return;
      const res = await state.client.rollbackKnowledgeImport(backupId);
      toast(`Restored ${res.recordCount} record(s) from ${res.restoredBackupId}`);
      await refreshMemoryCount();
      await openMemory();
    }
    else if (action === 'runtime') await openRuntime();
    else if (action === 'mcp') await openMcp(false);
    else if (action === 'mcp-add-form') await openMcp(true);
    else if (action === 'mcp-connect') {
      const name = actionButton.dataset.mcpName;
      actionButton.disabled = true;
      await state.client.connectMCPServer(name);
      toast(`Connected MCP server “${name}”`);
      await openMcp(false);
    }
    else if (action === 'mcp-disconnect') {
      const name = actionButton.dataset.mcpName;
      actionButton.disabled = true;
      await state.client.disconnectMCPServer(name);
      toast(`Disconnected MCP server “${name}”`);
      await openMcp(false);
    }
    else if (action === 'mcp-reconnect') {
      const name = actionButton.dataset.mcpName;
      actionButton.disabled = true;
      await state.client.reconnectMCPServer(name);
      toast(`Reconnected MCP server “${name}”`);
      await openMcp(false);
    }
    else if (action === 'mcp-remove') {
      const name = actionButton.dataset.mcpName;
      if (!confirm(`Remove MCP server “${name}”?`)) return;
      await state.client.removeMCPServer(name);
      toast(`Removed MCP server “${name}”`);
      await openMcp(false);
    }
    else if (action === 'extensions') await openExtensions({ tab: 'skills' });
    else if (action === 'extensions-tab') await openExtensions({ tab: actionButton.dataset.tab || 'skills' });
    else if (action === 'extensions-discover-refresh') {
      const q = $('#skillsDiscoverQuery')?.value.trim() || '';
      await openExtensions({ tab: 'discover', query: q, refresh: true });
    }
    else if (action === 'skill-install') {
      const source = actionButton.dataset.source;
      const skillId = actionButton.dataset.skillId;
      const name = actionButton.dataset.skillName || skillId;
      const scope = actionButton.dataset.scope === 'project' ? 'project' : 'user';
      actionButton.disabled = true;
      actionButton.textContent = 'Installing…';
      try {
        const res = await state.client.installSkill({ source, skillId, name, scope });
        const count = res?.installed?.fileCount || 1;
        toast(`Installed skill “${name}” (${count} file${count === 1 ? '' : 's'})`);
        await refreshP2Counts();
        await openExtensions({ tab: 'skills' });
      } catch (err) {
        toast(err.message || 'Skill installation failed');
        actionButton.disabled = false;
        actionButton.textContent = scope === 'project' ? 'Install (Project)' : 'Install (User)';
      }
    }
    else if (action === 'telegram') await openTelegram();
    else if (action === 'telegram-token-save') {
      const input = $('#telegramTokenInput');
      const rawToken = input ? input.value.trim() : '';
      const clearWebhook = Boolean($('#telegramClearWebhook')?.checked);
      if (!rawToken) {
        await openTelegram(activeTelegramPairing, { tone: 'warn', text: 'Paste your @BotFather token first.' });
        return;
      }
      actionButton.disabled = true;
      actionButton.textContent = 'Verifying…';
      try {
        const res = await state.client.telegramConfigureToken(rawToken, { verify: true, clearWebhook });
        if (input) input.value = '';
        const botName = res?.bot?.username ? `@${res.bot.username}` : (res?.bot?.firstName || 'bot');
        const warn = res?.envOverrideWarning || res?.webhookWarning;
        toast(`Connected ${botName}`);
        await openTelegram(activeTelegramPairing, {
          tone: warn ? 'warn' : 'ok',
          text: warn ? `Connected ${botName}. Note: ${warn}` : `Connected ${botName}! Next: create a pairing code.`,
        });
      } catch (err) {
        if (input) input.value = '';
        await openTelegram(activeTelegramPairing, { tone: 'err', text: err?.message || 'Failed to verify bot token' });
      }
    }
    else if (action === 'telegram-token-clear') {
      if (!confirm('Remove the stored Telegram bot token from this daemon host?')) return;
      const res = await state.client.telegramClearToken();
      activeTelegramPairing = null;
      await openTelegram(null, {
        tone: res?.envTokenActive ? 'warn' : 'ok',
        text: res?.envTokenActive ? 'Stored token removed, but TERMAGENT_TELEGRAM_BOT_TOKEN env var is still active.' : 'Stored Telegram bot token removed.',
      });
    }
    else if (action === 'telegram-verify') {
      try {
        const res = await state.client.telegramVerify();
        const botName = res?.bot?.username ? `@${res.bot.username}` : (res?.bot?.firstName || 'bot');
        await openTelegram(activeTelegramPairing, {
          tone: res?.webhookWarning ? 'warn' : 'ok',
          text: res?.webhookWarning ? `Verified ${botName}. ${res.webhookWarning}` : `Verified ${botName} — ready for polling.`,
        });
      } catch (err) {
        await openTelegram(activeTelegramPairing, { tone: 'err', text: err?.message || 'Verification failed' });
      }
    }
    else if (action === 'telegram-webhook-clear') {
      await state.client.telegramClearWebhook();
      await openTelegram(activeTelegramPairing, { tone: 'ok', text: 'Webhook cleared. Polling mode is ready.' });
    }
    else if (action === 'telegram-pair') {
      const challenge = await state.client.telegramCreatePairing();
      toast('Telegram pairing code created');
      await openTelegram(challenge, { tone: 'ok', text: 'Open the link below or send /start in Telegram. Auto-polling is active.' });
    }
    else if (action === 'telegram-copy-pair') {
      const cmd = actionButton.dataset.pairCmd || '';
      if (cmd && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(cmd).catch(() => undefined);
        toast('Copied pairing command');
      } else {
        toast('Select the code box to copy');
      }
    }
    else if (action === 'telegram-test') {
      actionButton.disabled = true;
      actionButton.textContent = 'Sending…';
      try {
        const res = await state.client.telegramTest();
        const st = res?.record?.status || 'unknown';
        await openTelegram(null, {
          tone: st === 'delivered' ? 'ok' : st === 'pending' ? 'warn' : 'err',
          text: st === 'delivered'
            ? `Test message delivered (${res.record.externalId || 'sent'}). Check Telegram!`
            : `Test message status: ${st}${res?.record?.lastError ? ` — ${res.record.lastError}` : ''}`,
        });
      } catch (err) {
        await openTelegram(activeTelegramPairing, { tone: 'err', text: err?.message || 'Test send failed' });
      }
    }
    else if (action === 'telegram-poll') {
      const res = await state.client.telegramPoll();
      const count = res?.processed ?? (res?.updates?.length || 0);
      toast(`Polled Telegram (${count} update(s))`);
      await openTelegram(res?.paired ? null : activeTelegramPairing, {
        tone: res?.paired ? 'ok' : 'warn',
        text: res?.paired ? 'Paired! Your bot replied in Telegram.' : `Polled ${count} update(s).`,
      });
    }
    else if (action === 'telegram-dispatch') {
      const res = await state.client.telegramDispatchPending();
      toast(`Dispatched ${res?.delivered ?? 0} notification(s)`);
      if (state.sheetKind === 'automations') await openAutomations({ tab: 'notifications' });
      else await openTelegram(activeTelegramPairing, {
        tone: (res?.failed || 0) > 0 || (res?.unknown || 0) > 0 ? 'warn' : 'ok',
        text: `Dispatched: delivered=${res?.delivered ?? 0}, retried=${res?.retried ?? 0}, failed=${res?.failed ?? 0}, unknown=${res?.unknown ?? 0}.`,
      });
    }
    else if (action === 'telegram-prefs-save') {
      const categories = {};
      document.querySelectorAll('[data-tg-cat]').forEach((el) => {
        categories[el.dataset.tgCat] = Boolean(el.checked);
      });
      const patch = {
        enabled: Boolean($('#tgPrefEnabled')?.checked),
        minImportance: $('#tgPrefMinImportance')?.value || 'normal',
        categories,
        quietHours: {
          enabled: Boolean($('#tgPrefQuietEnabled')?.checked),
          startHour: Math.max(0, Math.min(23, Number($('#tgPrefQuietStart')?.value ?? 22) || 0)),
          endHour: Math.max(0, Math.min(23, Number($('#tgPrefQuietEnd')?.value ?? 7) || 0)),
          timezoneOffsetMinutes: -new Date().getTimezoneOffset(),
          allowUrgent: true,
        },
      };
      await state.client.updateNotificationPreferences(patch);
      toast('Notification preferences saved');
      await openTelegram(activeTelegramPairing, { tone: 'ok', text: 'Notification preferences saved.' });
    }
    else if (action === 'telegram-revoke') {
      if (!confirm('Revoke the paired Telegram owner?')) return;
      await state.client.telegramRevoke();
      activeTelegramPairing = null;
      toast('Telegram owner revoked');
      await openTelegram(null, { tone: 'warn', text: 'Telegram owner pairing revoked.' });
    }
    else if (action === 'automations') await openAutomations({ tab: 'schedules' });
    else if (action === 'automations-tab') await openAutomations({ tab: actionButton.dataset.tab || 'schedules' });
    else if (action === 'schedule-new-form') await openAutomations({ tab: 'schedules', showCreateForm: true });
    else if (action === 'schedule-pause') {
      await state.client.pauseSchedule(actionButton.dataset.scheduleId);
      toast('Schedule paused');
      await openAutomations({ tab: 'schedules' });
    }
    else if (action === 'schedule-resume') {
      await state.client.resumeSchedule(actionButton.dataset.scheduleId);
      toast('Schedule resumed');
      await openAutomations({ tab: 'schedules' });
    }
    else if (action === 'schedule-trigger') {
      await state.client.triggerSchedule(actionButton.dataset.scheduleId);
      toast('Manual schedule run triggered');
      await openAutomations({ tab: 'schedules' });
    }
    else if (action === 'schedule-remove') {
      if (!confirm('Remove this schedule?')) return;
      await state.client.removeSchedule(actionButton.dataset.scheduleId);
      toast('Schedule removed');
      await openAutomations({ tab: 'schedules' });
    }
    else if (action === 'health-recover') {
      await state.client.recoverOperationalState();
      toast('Operational state recovery completed');
      await openAutomations({ tab: 'health' });
    }
    else if (action === 'provider-accounts') await openProviderAccounts();
    else if (action === 'provider-accounts-refresh') await openProviderAccounts();
    else if (action === 'provider-profiles' || action === 'provider-profiles-refresh') await openProviderProfiles();
    else if (action === 'request-provider-manage') {
      const result = await state.client.requestProviderManageApproval();
      const seconds = Math.max(1, Math.ceil((Number(result.expiresAt || 0) - Date.now()) / 1000));
      const returnView = actionButton.dataset.returnView === 'profiles' ? 'profiles' : 'accounts';
      $('#sheetBody').innerHTML = `<div class="sheet-item"><strong>Owner approval requested</strong><p>Check the TermAgent server terminal for the one-time approval code. It expires in about ${seconds} seconds and is not sent back to this browser.</p></div><form class="sheet-form" id="providerManageApprovalForm" data-return-view="${returnView}"><label for="providerManageApprovalCode">Code from the server terminal</label><input class="sheet-input" id="providerManageApprovalCode" name="code" required minlength="10" maxlength="10" pattern="[A-Fa-f0-9]{10}" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false"><button class="btn btn-block" type="submit">Approve provider management</button><button class="btn btn-block" data-action="provider-${returnView}" type="button">Cancel</button></form>`;
      $('#providerManageApprovalCode').focus();
    }
    else if (action === 'public-provider-catalog') await openPublicProviderCatalog();
    else if (action === 'public-provider-catalog-refresh') await openPublicProviderCatalog('', undefined, true);
    else if (action === 'public-provider-catalog-provider') await openPublicProviderCatalog('', actionButton.dataset.providerId);
    else if (action === 'provider-profile-add') await openProviderProfileForm();
    else if (action === 'provider-profile-discover-models' || action === 'provider-profile-discover-models-refresh') {
      await openProviderModels(actionButton.dataset.profileName, action === 'provider-profile-discover-models-refresh');
    }
    else if (action === 'provider-profile-vertex-tools') {
      await openVertexPlatformTools(actionButton.dataset.profileName);
    }
    else if (action === 'vertex-control-quick') {
      const profileName = actionButton.dataset.profileName;
      const operation = actionButton.dataset.operation;
      renderVertexControlResult(await state.client.googleVertexControl(profileName, { operation }));
    }
    else if (action === 'provider-profile-edit') {
      const catalog = await state.client.listProviderProfiles();
      const profile = (catalog.profiles || []).find(item => item.name === actionButton.dataset.profileName);
      if (!profile) throw new Error('Provider profile no longer exists. Refresh the list.');
      await openProviderProfileForm(profile);
    }
    else if (action === 'provider-profile-activate') {
      const name = actionButton.dataset.profileName;
      if (!confirm(`Activate provider profile “${name}” for new turns? Existing turns keep their pinned provider route.`)) return;
      await state.client.activateProviderProfile(name);
      state.info = await state.client.info();
      toast(`Provider profile “${name}” activated`);
      await openProviderProfiles();
    }
    else if (action === 'provider-profile-attach') {
      const name = actionButton.dataset.profileName;
      const select = $$('[data-profile-account-select]').find(item => item.dataset.profileAccountSelect === name);
      const credentialId = select?.value;
      if (!credentialId) throw new Error('Choose an active credential account first.');
      await state.client.attachProviderCredential(name, credentialId);
      state.info = await state.client.info();
      toast(`Credential account attached to “${name}”`);
      await openProviderProfiles();
    }
    else if (action === 'provider-oauth-connect') {
      const profileName = actionButton.dataset.profileName;
      const attempt = await state.client.startProviderOAuth(profileName);
      openSheet(`Connect OAuth · ${profileName}`, `<div class="sheet-item"><strong>1. Authorize with the provider</strong><p>Open this provider authorization link in your browser. TermAgent uses PKCE S256; no client secret is sent.</p><a class="btn btn-block" href="${esc(attempt.authorizationUrl)}" target="_blank" rel="noopener noreferrer">Open provider sign-in ↗</a><small>This authorization attempt expires ${esc(new Date(Number(attempt.expiresAt)).toLocaleTimeString())}.</small></div><form class="sheet-form" id="providerOAuthConnectForm" data-attempt-id="${esc(attempt.id)}" data-profile-name="${esc(profileName)}"><label for="providerOAuthRedirectUrl">2. Paste the complete callback URL</label><textarea class="sheet-input" id="providerOAuthRedirectUrl" name="redirectUrl" required maxlength="8192" rows="3" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="http://localhost:1455/callback?code=…&state=…"></textarea><button class="btn btn-block" type="submit">Complete sign-in</button><button class="btn btn-block" data-action="provider-oauth-cancel" data-attempt-id="${esc(attempt.id)}" type="button">Cancel authorization</button><p class="sheet-note">The callback URL contains a one-time authorization code. It is sent only to this authenticated daemon endpoint and cleared from the form after submission.</p></form>`);
    }
    else if (action === 'provider-oauth-cancel') {
      await state.client.cancelProviderOAuth(actionButton.dataset.attemptId);
      await openProviderProfiles();
      toast('OAuth authorization cancelled');
    }
    else if (action === 'provider-device-code-connect') {
      const profileName = actionButton.dataset.profileName;
      const attempt = await state.client.startProviderDeviceCode(profileName);
      const verificationUrl = attempt.verificationUriComplete || attempt.verificationUri;
      const expires = new Date(Number(attempt.expiresAt)).toLocaleTimeString();
      openSheet(`Connect device · ${profileName}`, `<div class="sheet-item"><strong>1. Open the provider verification page</strong><p>Open this link in your browser. You can use the same phone or another device; TermAgent does not need a localhost callback.</p><a class="btn btn-block" href="${esc(verificationUrl)}" target="_blank" rel="noopener noreferrer">Open verification page ↗</a></div><div class="sheet-item"><strong>2. Enter this user code</strong><div class="provider-device-code" style="font-size:1.7rem;font-weight:750;letter-spacing:.12em;text-align:center;padding:12px 4px;user-select:all">${esc(attempt.userCode)}</div><p class="sheet-note">This is the user code, not the private device code. Expires at ${esc(expires)}.</p></div><div class="sheet-item"><strong>Authorization status</strong><p id="providerDeviceCodeStatus" role="status" aria-live="polite">Waiting for approval from the provider…</p><small>Polling interval: ${Math.ceil(attempt.intervalMs / 1000)} seconds. The daemon polls the provider directly.</small></div><button class="btn btn-block" id="providerDeviceCodeCancel" data-action="provider-device-code-cancel" data-attempt-id="${esc(attempt.id)}" type="button">Cancel authorization</button><p class="sheet-note">The private device code and tokens never leave the daemon. Closing this sheet cancels the authorization attempt.</p>`);
      startProviderDeviceCodePolling(attempt, profileName);
    }
    else if (action === 'provider-device-code-cancel') {
      const attemptId = actionButton.dataset.attemptId;
      stopDeviceCodePolling(false);
      await state.client.cancelProviderDeviceCode(attemptId);
      toast('Device authorization cancelled');
      await openProviderProfiles();
    }
    else if (action === 'provider-command-auth-connect') {
      const profileName = actionButton.dataset.profileName;
      const attempt = await state.client.startProviderCommandAuth(profileName);
      openSheet(`Connect command auth · ${profileName}`, `<div class="sheet-item"><strong>Trusted local authentication command</strong><p>The configured executable runs on the TermAgent host without a shell. Its standard output is treated as the credential and is never displayed here.</p><p id="providerCommandAuthStatus" role="status" aria-live="polite">Starting authentication command…</p></div><button class="btn btn-block" id="providerCommandAuthCancel" data-action="provider-command-auth-cancel" data-attempt-id="${esc(attempt.id)}" type="button">Cancel authentication</button><p class="sheet-note">Only provider plugins you explicitly trust can configure this command. Closing this sheet cancels the attempt.</p>`);
      startProviderCommandAuthPolling(attempt, profileName);
    }
    else if (action === 'provider-command-auth-cancel') {
      const attemptId = actionButton.dataset.attemptId;
      stopCommandAuthPolling(false);
      await state.client.cancelProviderCommandAuth(attemptId);
      toast('Command authentication cancelled');
      await openProviderProfiles();
    }
    else if (action === 'provider-profile-remove') {
      const name = actionButton.dataset.profileName;
      if (!confirm(`Remove provider profile “${name}”? Its stored credential account will remain available and existing task routes remain pinned.`)) return;
      await state.client.removeProviderProfile(name);
      state.info = await state.client.info();
      toast(`Provider profile “${name}” removed`);
      await openProviderProfiles();
    }
    else if (action === 'provider-credential-rename') {
      const id = actionButton.dataset.credentialId;
      const label = prompt('New account label', actionButton.dataset.label || '');
      if (label === null) return;
      await state.client.updateProviderCredential(id, { label });
      toast('Credential account renamed'); await openProviderAccounts();
    }
    else if (action === 'provider-credential-revoke') {
      if (!confirm('Revoke this credential account? Provider profiles using it will no longer be able to authenticate.')) return;
      await state.client.revokeProviderCredential(actionButton.dataset.credentialId);
      toast('Credential account revoked'); await openProviderAccounts();
    }
    else if (action === 'provider-credential-remove') {
      if (!confirm('Permanently remove this credential account? This may break a provider profile that references it.')) return;
      await state.client.removeProviderCredential(actionButton.dataset.credentialId);
      toast('Credential account removed'); await openProviderAccounts();
    }
    else if (action === 'compact') { actionButton.disabled = true; await state.client.compact(state.activeId); closeSheet(); toast('Context compacted'); await refreshCurrent(); }
    else if (action === 'undo') { closeSheet(); if (!confirm('Undo the last turn and restore its workspace snapshot?')) return; await state.client.undo(state.activeId); toast('Last turn undone'); await refreshCurrent(); }
    else if (action === 'redo') { closeSheet(); await state.client.redo(state.activeId); toast('Last turn restored'); await refreshCurrent(); }
    else if (action === 'checkpoint') { await state.client.createCheckpoint(state.activeId, 'web-view'); toast('Checkpoint created'); await refreshCurrent(); await openCheckpoints(); }
    else if (action === 'tasks') await openTasks();
    else if (action === 'subagents') await openSubagents();
    else if (action === 'subagent-details') await openSubagentDetail(actionButton.dataset.taskId);
    else if (action === 'subagent-back') await openSubagents();
    else if (action === 'subagent-cancel') {
      if (!confirm('Cancel this subagent?')) return;
      const id = actionButton.dataset.taskId;
      await state.client.cancelTask(id);
      toast('Subagent cancellation requested');
      if (state.subagentView === 'detail') await openSubagentDetail(id); else await openSubagents();
      await refreshCurrent();
    }
    else if (action === 'checkpoints') await openCheckpoints();
    else if (action === 'context') openContext();
    else if (action === 'theme') openTheme();
    else if (action === 'focus') { closeSheet(); toggleFocus(); }
    else if (action === 'reconnect') { closeSheet(); await bootstrap(); }
    else if (action === 'revoke-device') {
      if (!confirm('Revoke this browser device token? This browser will immediately lose access.')) return;
      await state.client.revokeDevice();
      state.streamAbort?.abort(); state.token = ''; setClient(''); closeSheet();
      showConnectSheet('This browser device token was revoked. Pair again with a fresh one-time code.');
    }
    else if (action === 'disconnect') { state.streamAbort?.abort(); state.token = ''; setClient(''); closeSheet(); await bootstrap(); }
    else if (action === 'cancel-queue') {
      await state.client.cancelQueue(state.activeId, actionButton.dataset.queueId); toast('Queued prompt removed'); await refreshCurrent();
    } else if (action === 'task-output') {
      const id = actionButton.dataset.taskId; const task = await state.client.getTask(id); const output = await state.client.getTaskOutput(id, 50000, true);
      openSheet('Task output', `<div class="sheet-item"><strong>${esc(task.command || task.prompt || task.id)}</strong><small>${esc(task.status)} · ${esc(task.cwd || '')}</small></div><pre class="term">${esc(output)}</pre><div class="sheet-note">Task output is observational. Cancelling a task stops its managed process when supported by the runtime.</div>`);
    } else if (action === 'task-cancel') {
      if (!confirm('Cancel this task?')) return;
      await state.client.cancelTask(actionButton.dataset.taskId); toast('Task cancellation requested'); await openTasks(); await refreshCurrent();
    } else if (action === 'task-resume-form') {
      const id = actionButton.dataset.taskId;
      openSheet('Resume task', `<form class="sheet-form" id="resumeTaskForm" data-task-id="${esc(id)}"><label for="resumePrompt">Continuation prompt</label><textarea class="sheet-input" id="resumePrompt" rows="3" required placeholder="Inspect current state first, then continue from the last verified point."></textarea><button class="btn btn-block" type="submit">Resume task</button><p class="sheet-note">The continuation is sent to the existing task; it does not replay the original prompt automatically.</p></form>`);
    } else if (action === 'checkpoint-restore') {
      if (!confirm('Restore this checkpoint? This changes the workspace.')) return;
      await state.client.restoreCheckpoint(state.activeId, actionButton.dataset.checkpointId); closeSheet(); toast('Checkpoint restored'); await refreshCurrent();
    } else if (action === 'checkpoint-branch') {
      const result = await state.client.branchCheckpoint(state.activeId, actionButton.dataset.checkpointId, false);
      const meta = result?.meta || result?.result || result;
      if (meta?.id) { state.sessions = [meta, ...state.sessions]; await selectSession(meta.id, { persist: true }); }
      toast('Checkpoint branch created'); await refreshCurrent();
    } else if (action === 'jump-interaction') {
      const id = actionButton.dataset.requestId; closeSheet();
      const node = $(`[data-interaction="${CSS.escape(id)}"]`, feedInner);
      node?.scrollIntoView({ behavior: reducedMotion.matches ? 'auto' : 'smooth', block: 'center' });
      node?.focus?.({ preventScroll: true });
    }
  } catch (error) { toast(error.message || 'Action failed'); }
});

feed.addEventListener('click', async (event) => {
  const toggle = event.target.closest('[data-tool-toggle]');
  if (toggle) {
    const id = String(toggle.dataset.toolToggle || '');
    const article = toggle.closest('[data-tool-id]');
    const disclosure = toggleExpandedTool(state.expandedTools, id);
    state.expandedTools = disclosure.expandedTools;
    const open = disclosure.open;
    article?.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    return;
  }
  const copy = event.target.closest('[data-copy]');
  if (copy) {
    const id = String(copy.dataset.copy || '');
    const record = state.liveToolCalls.get(id);
    const text = String(record?.output || '');
    try { await navigator.clipboard.writeText(text); toast('Tool output copied'); }
    catch { toast('Clipboard access unavailable'); }
    return;
  }
  const action = event.target.closest('[data-action="permission"], [data-action="reject-question"]');
  if (!action) return;
  event.preventDefault();
  event.stopPropagation();
  const requestId = String(action.dataset.requestId || '');
  if (!requestId || state.resolvingInteractionIds.has(requestId)) return;
  const request = state.pendingInteractions.find(item => String(item.requestId) === requestId);
  if (!request) { toast('This request is no longer pending'); return; }
  const card = action.closest('[data-interaction]');
  card?.querySelectorAll('button').forEach(button => { button.disabled = true; });
  state.resolvingInteractionIds.add(requestId);
  state.pendingInteractions = state.pendingInteractions.filter(item => String(item.requestId) !== requestId);
  renderFeed(); renderInteractionsSummary();
  try {
    if (request.kind === 'permission') {
        const decision = action.dataset.decision === 'always' ? 'always' : action.dataset.decision === 'deny' ? 'deny' : 'once';
        await state.client.resolvePermission(state.activeId, requestId, decision);
    } else {
      await state.client.rejectQuestion(state.activeId, requestId);
    }
    await refreshCurrent();
    state.resolvingInteractionIds.delete(requestId);
    renderFeed(); renderInteractionsSummary();
    toast(request.kind === 'permission' ? 'Permission resolved' : 'Question rejected');
  } catch (error) {
    state.resolvingInteractionIds.delete(requestId);
    await refreshCurrent().catch(() => {});
    renderFeed(); renderInteractionsSummary();
    toast(error.message || 'Could not resolve request');
  }
});

feed.addEventListener('submit', async (event) => {
  const form = event.target.closest('[data-question-form]');
  if (!form) return;
  event.preventDefault();
  const requestId = String(form.dataset.questionForm || '');
  if (!requestId || state.resolvingInteractionIds.has(requestId)) return;
  const request = state.pendingInteractions.find(item => String(item.requestId) === requestId && item.kind === 'question');
  if (!request) { toast('This question is no longer pending'); return; }
  const answers = (request.questions || []).map((question, index) => {
    const selected = [...form.querySelectorAll(`[name="answer-${CSS.escape(requestId)}-${index}"]:checked`)].map(node => String(node.value));
    const custom = form.querySelector(`[data-question-index="${index}"]`)?.value?.trim();
    if (custom) selected.push(custom);
    return selected;
  });
  const submit = form.querySelector('button[type="submit"]');
  if (submit) submit.disabled = true;
  state.resolvingInteractionIds.add(requestId);
  state.pendingInteractions = state.pendingInteractions.filter(item => String(item.requestId) !== requestId);
  renderFeed(); renderInteractionsSummary();
  try {
    await state.client.answerQuestion(state.activeId, requestId, answers);
    await refreshCurrent();
    state.resolvingInteractionIds.delete(requestId);
    renderFeed(); renderInteractionsSummary();
    toast('Answer submitted');
  } catch (error) {
    state.resolvingInteractionIds.delete(requestId);
    await refreshCurrent().catch(() => {});
    renderFeed(); renderInteractionsSummary();
    toast(error.message || 'Could not submit answer');
  }
});

$('#sheetBody').addEventListener('submit', async (event) => {
  const form = event.target;
  if (form.id === 'connectForm') {
    event.preventDefault();
    const credential = $('#tokenField').value.trim();
    const submit = $('button[type="submit"]', form);
    submit.disabled = true;
    try {
      let token = credential;
      const pairingClient = new TermAgentClient({ baseUrl: location.origin });
      try {
        const paired = await pairingClient.pair(credential, `TermAgent Web (${navigator.platform || 'browser'})`);
        token = paired.token;
      } catch (pairError) {
        // Preserve compatibility with older local shared-token servers whose
        // API does not expose the one-time pairing endpoint.
        if (!(pairError instanceof TermAgentError) || !(pairError.status === 404 || (pairError.status === 401 && pairError.message === 'Unauthorized'))) throw pairError;
      }
      setClient(token);
      state.info = await state.client.info();
      closeSheet();
      await bootstrap();
    } catch (error) {
      $('#connectError').textContent = error.message || 'Connection failed';
      submit.disabled = false;
    }
  } else if (form.id === 'memorySearchForm') {
    event.preventDefault();
    const query = $('#memorySearchQuery', form)?.value.trim() || '';
    const includeInvalidated = Boolean($('#memoryIncludeInvalidated', form)?.checked);
    await openMemory({ query, includeInvalidated });
  } else if (form.id === 'memoryCreateForm') {
    event.preventDefault();
    const kind = $('#memoryKind', form)?.value || 'project-decision';
    const title = $('#memoryTitle', form)?.value.trim() || '';
    const content = $('#memoryContent', form)?.value.trim() || '';
    const tags = ($('#memoryTags', form)?.value || '').split(',').map((s) => s.trim()).filter(Boolean);
    const fileRefs = ($('#memoryFileRefs', form)?.value || '').split(',').map((s) => s.trim()).filter(Boolean);
    try {
      await state.client.saveKnowledge({ kind, title, content, tags, fileRefs });
      toast('Saved project knowledge record');
      await refreshMemoryCount();
      await openMemory();
    } catch (error) {
      toast(error.message || 'Could not save knowledge record');
    }
  } else if (form.id === 'memoryImportForm') {
    event.preventDefault();
    const raw = $('#memoryImportJson', form)?.value?.trim() || '';
    const mode = $('#memoryImportMode', form)?.value === 'replace' ? 'replace' : 'merge';
    try {
      const parsed = JSON.parse(raw);
      const res = await state.client.importKnowledge(parsed, { mode, dryRun: false });
      toast(`Imported (${res.mode}): +${res.added.length} ~${res.updated.length} -${res.removed.length}${res.backupId ? ` · backup ${res.backupId}` : ''}`);
      await refreshMemoryCount();
      await openMemory();
    } catch (error) {
      toast(error.message || 'Could not import knowledge bundle');
    }
  } else if (form.id === 'publicProviderCatalogSearchForm') {
    event.preventDefault();
    const query = $('#publicProviderCatalogQuery', form)?.value.trim() || '';
    await openPublicProviderCatalog(query, form.dataset.providerId || undefined);
  } else if (form.id === 'providerCredentialCreateForm') {
    event.preventDefault();
    const providerId = $('#providerCredentialId').value.trim();
    const label = $('#providerCredentialLabel').value.trim();
    const valueField = $('#providerCredentialValue');
    const value = valueField.value;
    const submit = $('button[type="submit"]', form);
    if (!providerId || !value) return;
    submit.disabled = true;
    valueField.value = '';
    try {
      await state.client.createProviderCredential({ providerId, value, ...(label ? { label } : {}) });
      toast('Credential account saved');
      await openProviderAccounts();
    } catch (error) {
      toast(error.message || 'Could not save credential');
      submit.disabled = false;
      valueField.focus();
    }
  } else if (form.id === 'providerManageApprovalForm') {
    event.preventDefault();
    const field = $('#providerManageApprovalCode');
    const code = field.value.trim();
    const submit = $('button[type="submit"]', form);
    if (!/^[A-Fa-f0-9]{10}$/.test(code)) { field.setCustomValidity('Enter the 10-character code printed in the server terminal.'); field.reportValidity(); return; }
    field.value = '';
    submit.disabled = true;
    try {
      await state.client.approveProviderManageApproval(code);
      toast('Owner approval accepted');
      if (form.dataset.returnView === 'profiles') await openProviderProfiles();
      else await openProviderAccounts();
    } catch (error) {
      toast(error.message || 'Provider management approval failed');
      submit.disabled = false;
      field.focus();
    }
  } else if (form.id === 'providerOAuthConnectForm') {
    event.preventDefault();
    const redirectField = $('#providerOAuthRedirectUrl', form);
    const redirectUrl = redirectField.value.trim();
    const attemptId = form.dataset.attemptId;
    const profileName = form.dataset.profileName;
    const submit = $('button[type="submit"]', form);
    if (!redirectUrl || !attemptId) return;
    submit.disabled = true;
    try {
      const completed = await state.client.completeProviderOAuth(attemptId, redirectUrl);
      redirectField.value = '';
      state.info = await state.client.info();
      toast(`OAuth account connected to “${profileName}”`);
      await openProviderProfiles();
    } catch (error) {
      redirectField.value = '';
      toast(error.message || 'Could not complete OAuth sign-in');
      submit.disabled = false;
      redirectField.focus();
    }
  } else if (form.id === 'vertexEmbeddingsForm') {
    event.preventDefault();
    const profileName = form.dataset.profileName;
    const submit = $('button[type="submit"]', form);
    const texts = $('#vertexEmbeddingTexts', form).value.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    const files = [...$('#vertexEmbeddingFiles', form).files];
    if (!texts.length) { toast('Enter at least one text input'); return; }
    if (files.length && (texts.length !== 1 || !$('#vertexEmbeddingModel', form).value.trim().startsWith('gemini-embedding-2'))) { toast('Multimodal embedding requires exactly one text input and a Gemini Embedding 2 model'); return; }
    if (files.length > 9 || files.some(file => file.size > 8 * 1024 * 1024) || files.reduce((sum, file) => sum + file.size, 0) > 12 * 1024 * 1024) {
      toast('Media must fit the Gemini Embedding 2 file limits'); return;
    }
    submit.disabled = true;
    $('#vertexEmbeddingOutput').textContent = 'Creating embeddings…';
    try {
      const media = await Promise.all(files.map(readVertexMediaFile));
      const dimensions = $('#vertexEmbeddingDimensions', form).value.trim();
      const result = await state.client.googleVertexEmbeddings(profileName, {
        texts,
        model: $('#vertexEmbeddingModel', form).value.trim(),
        ...(($('#vertexEmbeddingTask', form).value) ? { taskType: $('#vertexEmbeddingTask', form).value } : {}),
        ...(dimensions ? { outputDimensionality: Number(dimensions) } : {}),
        ...(media.length ? { media } : {}),
      });
      $('#vertexEmbeddingOutput').textContent = `${result.embeddings.length} vector(s) · ${Number(result.dimensions).toLocaleString()} dimensions each\n${(result.statistics || []).map(item => item.tokenCount === undefined ? '' : `${item.tokenCount} token(s)${item.truncated ? ' · truncated' : ''}`).filter(Boolean).join('\n')}`;
    } catch (error) {
      $('#vertexEmbeddingOutput').textContent = error.message || 'Embedding request failed';
    } finally { submit.disabled = false; }
  } else if (form.id === 'vertexImagenForm') {
    event.preventDefault();
    const profileName = form.dataset.profileName;
    const submit = $('button[type="submit"]', form);
    const output = $('#vertexImagenOutput');
    submit.disabled = true;
    output.textContent = 'Generating images…';
    try {
      const result = await state.client.googleVertexImages(profileName, {
        prompt: $('#vertexImagenPrompt', form).value.trim(),
        model: $('#vertexImagenModel', form).value.trim(),
        sampleCount: Number($('#vertexImagenCount', form).value),
        aspectRatio: $('#vertexImagenRatio', form).value,
      });
      output.innerHTML = '';
      for (const item of result.images || []) {
        const card = document.createElement('div');
        card.className = 'sheet-item';
        const label = document.createElement('strong');
        label.textContent = item.path;
        const meta = document.createElement('small');
        meta.textContent = `${item.mimeType} · ${Number(item.bytes).toLocaleString()} bytes`;
        const enhanced = item.enhancedPrompt ? document.createElement('small') : null;
        if (enhanced) enhanced.textContent = `Enhanced prompt: ${item.enhancedPrompt}`;
        const image = document.createElement('img');
        image.alt = `Generated image ${item.path}`;
        image.loading = 'lazy';
        image.style.maxWidth = '100%';
        image.style.maxHeight = '320px';
        image.style.objectFit = 'contain';
        const blob = await state.client.googleVertexImage(profileName, item.path.split('/').pop());
        const objectUrl = URL.createObjectURL(blob);
        state.vertexImageObjectUrls.push(objectUrl);
        image.src = objectUrl;
        card.append(label, meta);
        if (enhanced) card.append(enhanced);
        card.append(image);
        output.append(card);
      }
      if (!result.images?.length) output.textContent = 'The provider returned no images.';
    } catch (error) {
      output.textContent = error.message || 'Image generation failed';
    } finally { submit.disabled = false; }
  } else if (form.id === 'vertexControlForm') {
    event.preventDefault();
    const profileName = form.dataset.profileName;
    const submit = $('button[type="submit"]', form);
    const operation = $('#vertexControlOperation', form).value;
    const payloadText = $('#vertexControlPayload', form).value.trim();
    let payload;
    if (payloadText) {
      try { payload = JSON.parse(payloadText); } catch { toast('Request payload must be valid JSON'); return; }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) { toast('Request payload must be a JSON object'); return; }
    }
    const permissions = $('#vertexControlPermissions', form).value.split(',').map(value => value.trim()).filter(Boolean);
    const pageSize = Number($('#vertexControlPageSize', form).value || 100);
    const input = {
      operation,
      ...($('#vertexControlResourceId', form).value.trim() ? { resourceId: $('#vertexControlResourceId', form).value.trim() } : {}),
      ...($('#vertexControlPublisherModel', form).value.trim() ? { publisherModel: $('#vertexControlPublisherModel', form).value.trim() } : {}),
      ...($('#vertexControlResource', form).value.trim() ? { resource: $('#vertexControlResource', form).value.trim() } : {}),
      ...(permissions.length ? { permissions } : {}),
      ...($('#vertexControlOperationName', form).value.trim() ? { operationName: $('#vertexControlOperationName', form).value.trim() } : {}),
      apiVersion: $('#vertexControlApiVersion', form).value,
      ...(Number.isSafeInteger(pageSize) && pageSize >= 1 && pageSize <= 1000 ? { pageSize } : {}),
      ...($('#vertexControlPageToken', form).value.trim() ? { pageToken: $('#vertexControlPageToken', form).value.trim() } : {}),
      ...(operation === 'iam.getPolicy' ? { requestedPolicyVersion: 3 } : {}),
      ...(payload ? { payload } : {}),
    };
    if (['endpoints.create', 'endpoints.patch', 'endpoints.delete', 'endpoints.deploy', 'endpoints.undeploy', 'endpoints.mutateDeployedModel', 'models.delete', 'tuningJobs.create', 'tuningJobs.cancel', 'tuningJobs.rebase', 'modelGarden.eula.accept', 'modelGarden.enable'].includes(operation)
      && !confirm(`Execute ${operation} against the selected Google Cloud project?`)) return;
    submit.disabled = true;
    renderVertexControlResult({ status: 'running', operation });
    try {
      renderVertexControlResult(await state.client.googleVertexControl(profileName, input));
    } catch (error) {
      renderVertexControlResult({ error: error.message || 'Control-plane request failed' });
    } finally { submit.disabled = false; }
  } else if (form.id === 'providerProfileForm') {
    event.preventDefault();
    const submit = $('button[type="submit"]', form);
    const descriptorId = $('#providerProfileDescriptor').value;
    const catalog = await state.client.listProviderProfiles();
    const descriptor = (catalog.descriptors || []).find(item => item.id === descriptorId);
    if (!descriptor) { toast('Select a registered provider descriptor'); return; }
    const name = $('#providerProfileName').value.trim();
    const model = $('#providerProfileModel').value.trim();
    let baseUrl = $('#providerProfileBaseUrl').value.trim();
    if (isCloudflareDescriptor(descriptorId)) {
      const cfAcc = $('#providerProfileCloudflareAccountId')?.value.trim() || '';
      const cfGw = $('#providerProfileCloudflareGatewayId')?.value.trim() || '';
      if (!cfAcc) { toast('Enter your Cloudflare Account ID'); $('#providerProfileCloudflareAccountId')?.focus(); return; }
      if (descriptorId === 'cloudflare-ai-gateway' && !cfGw) { toast('Enter your Cloudflare Gateway ID'); $('#providerProfileCloudflareGatewayId')?.focus(); return; }
      if (baseUrl.includes('YOUR_ACCOUNT_ID') || baseUrl.includes('YOUR_GATEWAY_ID') || !baseUrl) {
        baseUrl = buildCloudflareBaseUrl(descriptorId, cfAcc, cfGw, baseUrl);
      }
    }
    const providerId = $('#providerProfileIdentity').value.trim();
    const authMethod = $('#providerProfileAuth').value;
    const apiKeyEnv = $('#providerProfileApiKeyEnv')?.value.trim() || '';
    const inlineApiKeyField = $('#providerProfileInlineApiKey');
    const inlineApiKey = inlineApiKeyField ? inlineApiKeyField.value.trim() : '';
    const headersRaw = $('#providerProfileHeaders')?.value || '';
    const parsedHeaders = {};
    for (const rawLine of headersRaw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const idx = line.indexOf(':');
      if (idx <= 0) { toast(`Invalid header line: "${line}". Use "Header-Name: value".`); $('#providerProfileHeaders')?.focus(); return; }
      const hKey = line.slice(0, idx).trim();
      const hVal = line.slice(idx + 1).trim();
      if (!hKey) { toast(`Invalid header name in "${line}".`); return; }
      parsedHeaders[hKey] = hVal;
    }
    const existingName = form.dataset.existingName || undefined;
    const canReuseAccount = form.dataset.hasCredential === 'true' && descriptor.id === form.dataset.originalDescriptor;
    if (!name || !model || !baseUrl) return;
    if (authMethod === 'environment' && !apiKeyEnv) { toast('Enter the environment-variable name for this profile'); $('#providerProfileApiKeyEnv')?.focus(); return; }
    if (authMethod === 'api-key' && !inlineApiKey && !canReuseAccount) { toast('Enter an API key to save and attach'); inlineApiKeyField?.focus(); return; }
    submit.disabled = true;
    if (inlineApiKeyField) inlineApiKeyField.value = '';
    try {
      const resolvedIdentity = providerId || profileDescriptorIdentity(descriptor);
      const needsInlineAttach = authMethod === 'api-key' && Boolean(inlineApiKey);
      const initialAuthMethod = (needsInlineAttach && !canReuseAccount) ? 'environment' : authMethod;
      const fallbackEnv = apiKeyEnv || `${resolvedIdentity.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;
      await state.client.saveProviderProfile({
        name,
        provider: descriptor.adapterId,
        descriptorId: descriptor.id,
        adapterId: descriptor.adapterId,
        model,
        baseUrl,
        ...(providerId ? { providerId } : {}),
        authMethod: initialAuthMethod,
        ...(initialAuthMethod === 'environment' ? { apiKeyEnv: fallbackEnv } : {}),
        ...(Object.keys(parsedHeaders).length ? { headers: parsedHeaders } : {}),
        ...(descriptor.cloudIdentity?.strategy === 'google-adc' ? {
          vertexProject: $('#providerProfileVertexProject').value.trim(),
          vertexLocation: $('#providerProfileVertexLocation').value.trim() || 'global',
        } : {}),
      }, existingName);
      if (needsInlineAttach) {
        const created = await state.client.createProviderCredential({
          providerId: resolvedIdentity,
          label: `${name} API key`,
          value: inlineApiKey,
        });
        const credId = created?.account?.id || created?.id;
        if (credId) {
          await state.client.attachProviderCredential(name, credId);
        }
      }
      state.info = await state.client.info();
      renderHeader();
      toast(needsInlineAttach ? `Provider profile “${name}” saved & API key attached` : `Provider profile “${name}” saved`);
      await openProviderProfiles();
    } catch (error) {
      toast(error.message || 'Could not save provider profile');
      submit.disabled = false;
    }
  } else if (form.id === 'contextPathForm') {
    event.preventDefault();
    const path = $('#contextPath').value.trim();
    if (!path) return;
    const prior = input.value.trim();
    input.value = `${prior ? prior + '\n\n' : ''}Please focus on the path "${path}".`;
    sendButton.disabled = !input.value.trim();
    resizeInput(); closeSheet(); input.focus({ preventScroll: true }); toast('Path hint added to the composer');
  } else if (form.id === 'subagentSendForm' || form.id === 'subagentResumeForm') {
    event.preventDefault();
    const id = form.dataset.taskId;
    const field = form.id === 'subagentSendForm' ? $('#subagentInstruction') : $('#subagentResumePrompt');
    const prompt = field.value.trim();
    if (!prompt) return;
    const submit = $('button[type="submit"]', form); submit.disabled = true;
    try {
      if (form.id === 'subagentSendForm') await state.client.sendTask(id, prompt);
      else await state.client.resumeTask(id, prompt);
      toast(form.id === 'subagentSendForm' ? 'Instruction sent to the child agent' : 'Subagent continuation queued');
      await openSubagentDetail(id);
    } catch (error) { toast(error.message || 'Could not send instruction'); submit.disabled = false; }
  } else if (form.id === 'resumeTaskForm') {
    event.preventDefault();
    const id = form.dataset.taskId;
    const prompt = $('#resumePrompt').value.trim();
    if (!prompt) return;
    const submit = $('button[type="submit"]', form); submit.disabled = true;
    try { await state.client.resumeTask(id, prompt); closeSheet(); toast('Task continuation queued'); await openTasks(); }
    catch (error) { toast(error.message || 'Could not resume task'); submit.disabled = false; }
  } else if (form.id === 'mcpAddForm') {
    event.preventDefault();
    const name = $('#mcpName')?.value.trim() || '';
    const transport = $('#mcpTransport')?.value || 'stdio';
    if (!name) return;
    const submit = $('button[type="submit"]', form); submit.disabled = true;
    try {
      const config = transport === 'streamable-http'
        ? { transport: 'streamable-http', url: ($('#mcpUrl')?.value.trim() || '') }
        : {
            transport: 'stdio',
            command: ($('#mcpCommand')?.value.trim() || ''),
            args: ($('#mcpArgs')?.value.trim() || '').split(/\s+/).filter(Boolean),
          };
      if (transport === 'streamable-http' && !config.url) throw new Error('Enter the MCP server URL');
      if (transport === 'stdio' && !config.command) throw new Error('Enter the MCP command');
      await state.client.addMCPServer(name, config);
      toast(`Added MCP server “${name}”`);
      await openMcp(false);
    } catch (error) {
      toast(error.message || 'Could not add MCP server');
      submit.disabled = false;
    }
  } else if (form.id === 'skillsDiscoverForm') {
    event.preventDefault();
    const q = $('#skillsDiscoverQuery')?.value.trim() || '';
    await openExtensions({ tab: 'discover', query: q });
  } else if (form.id === 'scheduleCreateForm') {
    event.preventDefault();
    const name = $('#schedName')?.value.trim() || '';
    const promptText = $('#schedPrompt')?.value.trim() || '';
    const intervalSeconds = Math.max(60, Number($('#schedInterval')?.value || 3600));
    if (!name || !promptText) return;
    const submit = $('button[type="submit"]', form); submit.disabled = true;
    try {
      await state.client.createSchedule({
        name,
        prompt: promptText,
        trigger: { kind: 'every', intervalMs: intervalSeconds * 1000 },
      });
      toast(`Created schedule “${name}”`);
      await openAutomations({ tab: 'schedules' });
    } catch (error) {
      toast(error.message || 'Could not create schedule');
      submit.disabled = false;
    }
  }
});

$('#sheetBody').addEventListener('click', (event) => {
  // The context/task forms live in an ephemeral sheet; action handling above is
  // delegated once on document so repeated openings do not accumulate listeners.
});

function openContextFromQueue() { return openContext(); }

// Clipboard, keyboard and connection affordances.
document.addEventListener('keydown', (event) => {
  if (sheet.classList.contains('is-open') && event.key === 'Tab') {
    const focusable = [...sheet.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')].filter((node) => node.getClientRects().length && node.getAttribute('aria-hidden') !== 'true');
    if (!focusable.length) { event.preventDefault(); sheet.focus(); return; }
    const first = focusable[0]; const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    return;
  }
  if (event.key === 'Escape') {
    closeSheet(); setDrawer(false); hideSlash();
    return;
  }
  if ((event.altKey && event.shiftKey && event.key.toLowerCase() === 's')) {
    event.preventDefault(); setDrawer(!side.classList.contains('is-open'));
  }
});

const heartbeatTicker = () => {
  if (!state.activeId) return;
  renderRunbar();
  const staleFor = Date.now() - state.lastHeartbeat;
  if (!state.wasConnected || !state.lastHeartbeat || staleFor < 40_000 || state.streamProbeBusy || Date.now() - state.streamProbeAt < 30_000) return;
  const sessionId = state.activeId;
  state.streamProbeBusy = true;
  state.streamProbeAt = Date.now();
  $('#runtimeStatus').textContent = 'Checking server health…';
  void (async () => {
    try {
      // A quiet stream is not proof of a dead server. Confirm server health,
      // then deliberately replace the stale SSE reader from the last durable
      // cursor so a half-open mobile connection cannot remain stuck forever.
      await Promise.race([
        state.client.health(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Runtime health probe timed out')), 5_000)),
      ]);
      if (sessionId !== state.activeId) return;
      state.lastHeartbeat = Date.now();
      state.streamAbort?.abort();
      startEventStream(sessionId);
    } catch {
      if (sessionId !== state.activeId) return;
      state.connectionLost = true;
      state.streamState = 'reconnecting';
      $('#runtimeStatus').textContent = 'Live updates reconnecting…';
      $('#runtimeDot').dataset.s = 'warn';
      setBanner(`Server health check failed. Reconnecting live updates from seq ${state.cursor}; durable history remains available.`, 'warn');
      state.streamAbort?.abort();
      startEventStream(sessionId);
    } finally {
      state.streamProbeBusy = false;
    }
  })();
};
state.tickTimer = setInterval(heartbeatTicker, 1000);
$('#kvSeq').textContent = 'seq 0';

// Do not persist the bearer token. Theme, selected session and local layout are
// presentation preferences only; runtime state is always reconstructed by API.
void bootstrap();
