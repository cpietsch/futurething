// FutureThing browser shell: wires the store, the socket, the chat, the threads, the panels and
// the layered graph view (through its public API only).
import { C2S, S2C, PHASES, AGENTS } from '/shared/protocol.js';
import { METHODS, methodOf, axisTicks, phaseIds } from '/shared/methods/index.js';
import { createStore } from './store.js';
import { connect, sessionFromUrl, writeSessionToUrl } from './ws.js';
import { createChat } from './chat.js';
import { createThreads } from './threads.js';
import { createInspector } from './inspector.js';
import { createCompareView } from './compare-view.js';
import { createOutline } from './outline.js';
import { createGraph } from './graph.js';
import { h, clear, clientId, truncate } from './ui/dom.js';
import { createViewSwitch, initialView, rememberView, renderHint, hintDone } from './ui/view-switch.js';
import { createZoomControl, ZOOM_STEP } from './ui/zoom-control.js';
import { attachMapKeys } from './ui/map-keys.js';
import { createWizard } from './ui/wizard.js';
import { createGate } from './ui/gate.js';
import { createNotice } from './ui/notice.js';
import { local as kept, session as tab } from './ui/storage.js';

const $ = (sel) => document.querySelector(sel);
const appEl = $('.app');
const mapEl = $('.map');
const pauseBtn = $('.pause');
const mapEmptyLabel = $('.map-empty span');
const outlineBtn = $('.outline-toggle');
const hintEl = $('.hint');
const pausedNote = $('.paused-note');
const connEl = $('.conn');
const params = new URLSearchParams(location.search);
const pageTitle = document.title;
const ASK = 'ft-ask';             // a question on its way to a new map: { method, text }
const reducedMotionQuery = matchMedia('(prefers-reduced-motion: reduce)');
const narrowQuery = matchMedia('(max-width: 860px)');   // one pane at a time: Chat | Map
const touchQuery = matchMedia('(pointer: coarse)');

const store = createStore();
const marks = {};                 // first-minute marks in performance.now() ms, read by the e2e
let graph = null;
let connectFrom = null;           // id waiting for a second item ("Connect")
let shiftDown = false;
let inspectorDismissed = null;    // selection signature the reader closed with Escape
const closedCompares = new Set(); // branches the reader closed: later updates do not reopen them
let viewMode = initialView();     // 'helix' | 'graph'
let zoomState = { z: 1, level: 'structure' };
let renderedMethod = '';
let appliedUrlMethod = false;
let askedCompare = false;         // this browser asked for a Compare: on a phone, show it when it opens

// ---- socket ----------------------------------------------------------------------------------------
const myName = params.get('name') || kept.get('fs-name') || (params.get('role') === 'participant' ? 'Participant' : 'Guest');
const ws = connect({
  // personId is a server extension: the same person keeps their id (and stars) across reconnects.
  hello: () => ({ session: store.state.session || sessionFromUrl(), name: myName, role: params.get('role') || 'facilitator',
    personId: store.state.you?.id || tab.get('fs-person') || kept.get('fs-person') || undefined }),
  snapshot: () => store.exportSnapshot(),
  onState: (st) => store.setConnection(st),
  onMessage: handle,
  onLocked: createGate(),
});

function handle(msg) {
  switch (msg.t) {
    case S2C.welcome:
      store.applyWelcome(msg);
      writeSessionToUrl(msg.session);
      if (msg.you?.id) {
        tab.set('fs-person', msg.you.id);
        if (keepsMaps()) kept.set('fs-person', msg.you.id); // whoever opens a kept map again wrote it: "You"
      }
      if (!appliedUrlMethod) {
        appliedUrlMethod = true;
        if (!store.state.nodes.size) beginEmpty();
      }
      break;
    case S2C.ops:
      if (store.applyOps(msg.batch).gap) ws.rehello();
      break;
    case S2C.message:
      asked.delete(msg.message.clientId); // it arrived: nothing to give back
      store.upsertMessage(msg.message);
      break;
    case S2C.agent:
      store.setAgent(msg);
      break;
    case S2C.round:
      store.setRound(msg);
      if (msg.summary && (msg.state === 'done' || msg.state === 'closing')) {
        store.upsertMessage({ id: `round-${msg.round}`, role: 'round', round: msg.round, question: msg.question, text: msg.summary, contributions: [], _synthetic: true });
      }
      break;
    case S2C.compare:
      store.setCompare(msg);
      if (!closedCompares.has(msg.branch)) openCompare(msg.branch);
      break;
    case S2C.metrics:
      store.setMetrics(msg);
      metricsLine(msg);
      break;
    case S2C.presence:
      store.setPresence(msg.people);
      break;
    case S2C.error:
      console.warn('[server]', msg.message);
      giveBack(msg.clientId);
      store.upsertMessage({ id: `err-${msg.opId || msg.clientId || Date.now()}`, role: 'system', state: 'error', text: msg.message, contributions: [], _synthetic: true });
      break;
    default:
      break;
  }
}

/** Does this browser keep the maps itself (Vercel), or a server of its own? */
const keepsMaps = () => ws.transport === 'sse';

/** An empty map starts with the method of the address, or with a question brought from another map. */
function beginEmpty() {
  let ask = null;
  try { ask = JSON.parse(tab.get(ASK)); } catch { /* not ours */ }
  tab.remove(ASK);
  const method = ask?.method || params.get('method');
  if (Object.hasOwn(METHODS, method) && store.state.settings.method !== method) settings({ method });
  if (ask?.text) chat.prefill(ask.text);
  else if (!touchQuery.matches) chat.focusComposer();
}

/** What the first draft lacks after a minute, and what to do about it. */
function metricsLine(m) {
  if (!m.missing?.length) return;
  store.upsertMessage({ id: `metrics-${m.sentAt}`, role: 'system', contributions: [], _synthetic: true,
    text: `Not on the map yet: ${m.missing.join(', ')}. Ask for it in a message, or open an item and add it there.` });
}

// ---- outgoing ---------------------------------------------------------------------------------------
const question = () => store.state.nodes.get('idea')?.text || store.state.pendingIdea?.text || '';

function sendText(text) {
  const s = store.state;
  const selection = s.selection.slice();
  const id = clientId('m');
  const first = !s.messages.some((m) => m.role === 'person') && !s.nodes.has('idea');
  if (first) { marks.sent = performance.now(); store.setPendingIdea(text); }
  store.addLocalMessage({ id, role: 'person', author: s.you || { kind: 'person', id: 'me', name: myName }, text, selection, contributions: [], at: new Date().toISOString() });
  ws.send({ t: C2S.send, text, selection, clientId: id });
  if (!inspector.typing) store.setSelection([]); // the card would close over a half-written objection
}

const asked = new Map(); // clientId -> an action on its way: its text and its button come back if the server refuses it

function action(kind, target, params = {}) {
  if (kind === 'compare') askedCompare = true;
  const id = clientId('a');
  asked.set(id, { kind, target, params });
  if (asked.size > 20) asked.delete(asked.keys().next().value);
  ws.send({ t: C2S.action, kind, ...(target !== undefined ? { target } : {}), params, clientId: id });
}

/** The server refused this request (too many at once, a full map): put what was typed back. */
function giveBack(id) {
  if (!id) return;
  const m = store.dropLocalMessage(id);
  if (m) { chat.restore(m.text); if (m.selection?.length && !store.state.selection.length) store.setSelection(m.selection); }
  const a = asked.get(id);
  asked.delete(id);
  if (a?.kind === 'compare') askedCompare = false;
  if (a?.params.message) { chat.reoffer(a.params.message); return; } // it came from a button in the chat
  if (!a || typeof a.target !== 'string' || !(a.params.text || a.params.replacement)) return;
  if (compare.isOpen && a.kind === 'object') { compare.restore(a.target, a.params.text); return; }
  // Never over something being typed there now: then it waits in the composer.
  if (compare.isOpen || inspector.typing) { chat.restore(a.params.text || a.params.replacement); return; }
  select([a.target]);
  queueMicrotask(() => inspector.openForm(a.kind, a.params)); // after the card shows the item
}

function op(o) {
  ws.send({ t: C2S.op, op: o, opId: clientId('op'), baseSeq: store.state.seq });
}

function settings(patch) {
  const local = { ...patch };
  if (local.method && !local.phase) {
    const phases = phaseIds(local.method);
    if (!phases.includes(store.state.settings.phase)) local.phase = phases[0];
  }
  store.setSettingsLocal(local); // optimistic; the server's set_settings op confirms
  ws.send({ t: C2S.settings, patch });
}

// ---- chat -------------------------------------------------------------------------------------------
const chat = createChat($('.chat'), {
  store, keepsMaps, narrow: narrowQuery,
  onSend: sendText,
  onAction: (m, a) => {
    if (a.kind === 'ask') { store.setSelection((a.params.selection || []).filter((id) => store.item(id))); return sendText(a.params.text); }
    const p = { ...(a.params || {}) };
    const target = p.target;
    delete p.target;
    if (a.kind === 'compare' && !p.replacement) {
      // The orchestrator offered Compare without a replacement: ask for one in the inspector.
      const id = target || (m.selection || [])[0];
      if (id) { select([id]); showPane('map'); queueMicrotask(() => inspector.openForm('compare')); }
      return;
    }
    action(a.kind, target ?? (m.selection?.length ? (m.selection.length === 1 ? m.selection[0] : m.selection) : undefined), { ...p, message: m.id });
  },
  onOpenCompare: (branch) => { closedCompares.delete(branch); askedCompare = true; openCompare(branch); },
  onNewMap: (method) => { tab.set(ASK, JSON.stringify({ method, text: question() })); location.href = '/'; },
  onFocusMessage: (id) => store.setFocusMessage(id),
  onShowMap: () => showPane('map'),
  onShowOnMap: (id) => { showPane('map'); graph?.frame(id); },
  onSelectItem: (id) => { showPane('map'); select([id]); },
  onSettings: settings,
  onStartTour: () => wizard.open(0),
});

// ---- one pane at a time on a narrow screen ----------------------------------------------------------
const notice = createNotice($('.mode-hint'), { announce: (text) => chat.announce(text) });
const paneSwitch = $('.pane-switch');
const paneCount = $('.pane-count');
function showPane(pane) {
  appEl.dataset.pane = pane;
  for (const b of paneSwitch.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.pane === pane));
}
paneSwitch.addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (b) showPane(b.dataset.pane); });

// The controls of the map hide while there is no map; the tour points at them all the same.
const wizard = createWizard({
  onStep: (step) => { appEl.dataset.tour = ''; if (step.pane) showPane(step.pane); },
  onClose: () => { delete appEl.dataset.tour; if (!store.state.messages.length) showPane('chat'); },
});
$('.guide-btn')?.addEventListener('click', () => wizard.open(0));

// ---- map panels -------------------------------------------------------------------------------------
const inspector = createInspector(mapEl, {
  store, action, op,
  onClose: () => closeCard(),
  onSelect: (id) => select([id]),
  onConnect: (id) => startConnect(id),
  onShowInChat: (id) => inspectorShowInChat(id),
  onFrame: (id) => graph?.frame(id),
});

/** Close the card of the selected item. It stays picked for the next message, but nothing on the map steps back for it. */
function closeCard() {
  inspectorDismissed = store.state.selection.join();
  inspector.hide();
  graph?.select(highlightIds());
}

function inspectorShowInChat(id) {
  const m = store.messageFor(id);
  if (!m) return notice.show('No chat message produced this item.');
  store.setFocusMessage(m.id);
  showPane('chat');
  chat.scrollToMessage(m.id);
}

const compare = createCompareView(mapEl, {
  store, action,
  onKeep: (branch, keep) => action('keep', undefined, { branch, keep }),
  onClose: () => { closedCompares.add(compare.branch); compare.close(); syncPanels(); },
  onSelect: (id) => store.setSelection([id]),
});

function openCompare(branch) {
  outline.close();
  compare.open(branch);
  if (askedCompare) { askedCompare = false; showPane('map'); }
  syncPanels();
}

const outline = createOutline(mapEl, {
  store,
  onSelect: (id) => {
    if (connectFrom) { if (id !== connectFrom) finishConnect(id); return; }
    outline.close(); syncPanels(); select([id]); graph?.frame(id);
  },
  onClose: () => { outline.close(); syncPanels(); },
});

function syncPanels() {
  appEl.classList.toggle('panel-open', compare.isOpen || outline.isOpen);
  outlineBtn.setAttribute('aria-pressed', String(outline.isOpen));
  syncInsets();
}

// ---- selection & connect ----------------------------------------------------------------------------
function select(ids) {
  inspectorDismissed = null;
  // Picking the item already selected (after Escape closed its card) brings the card back.
  if (ids.join() === store.state.selection.join()) { const last = ids[ids.length - 1]; if (last) { inspector.show(last); graph?.select(highlightIds()); } return; }
  store.setSelection(ids);
}

function startConnect(id) {
  connectFrom = id;
  notice.show('Pick a second item, on the map or in the outline, to connect the two.', { hold: true, action: { label: 'Cancel', run: endConnect } });
}
function endConnect() { connectFrom = null; if (notice.held) notice.hide(); }

function finishConnect(id) {
  action('connect', [connectFrom, id]);
  connectFrom = null;
  notice.show('Asked how the two are connected. The answer arrives as a link you can question.');
}

function onGraphSelect(sel) {
  if (connectFrom) { if (sel && sel.id !== connectFrom) finishConnect(sel.id); return; }
  if (!sel) { store.setSelection([]); return; }
  if (shiftDown) { inspectorDismissed = null; store.toggleSelection(sel.id); } else select([sel.id]);
}

// ---- nav -------------------------------------------------------------------------------------------
outlineBtn.addEventListener('click', () => {
  if (compare.isOpen) { closedCompares.add(compare.branch); compare.close(); outline.open(); }
  else outline.toggle();
  syncPanels();
});
pauseBtn.addEventListener('click', () => {
  const paused = !store.state.settings.paused;
  store.setSettingsLocal({ paused });
  ws.send({ t: paused ? C2S.pause : C2S.resume });
});

// ---- view switch (Graph | Helix) & semantic zoom ---------------------------------------------------
const viewSwitch = createViewSwitch({ onChange: (m) => setViewMode(m) });
$('.phase-nav').prepend(viewSwitch.el);
const zoomCtl = createZoomControl(mapEl, {
  onZoomBy: (f) => zoomBy(f),
  onLevel: (id) => zoomToLevel(id),
  onFit: () => graph?.fit?.(),
});
zoomCtl.el.hidden = true;
reflectView(viewMode);

function setViewMode(mode) {
  if (mode !== 'graph' && mode !== 'helix') return;
  if (graph?.setMode) graph.setMode(mode, { animate: !reducedMotionQuery.matches });
  reflectView(mode);
  rememberView(viewMode);
}
function reflectView(mode) {
  viewMode = mode === 'graph' ? 'graph' : 'helix';
  viewSwitch.set(viewMode);
  mapEl.dataset.view = viewMode;
  appEl.dataset.view = viewMode;
  updateHint();
}
function onGraphMode(mode) {
  const was = viewMode;
  reflectView(mode);
  rememberView(viewMode);
  if (viewMode !== was) chat.announce(viewMode === 'helix' ? 'Map as a 3D helix' : 'Map as a 2D graph');
}

function updateHint() {
  const axisKind = methodOf(store.state.settings).axis.kind;
  renderHint(hintEl, viewMode, axisKind, { touch: touchQuery.matches });
}
function onGraphZoom(z, { quiet = false } = {}) {
  if (!z) return;
  if (!quiet && z.level && z.level !== zoomState.level) chat.announce(`Zoom: ${zoomCtl.levels.find((l) => l.id === z.level)?.name || z.level}`);
  zoomState = { z: z.z, level: z.level || zoomState.level };
  zoomCtl.update(zoomState);
  mapEl.dataset.level = zoomState.level;
}

const lastSelected = () => { const s = store.state.selection; return s[s.length - 1]; };
function inFreeArea(id) {
  const q = id && graph ? projectAny(id) : null;
  if (!q || !q.visible || q.cluster) return null;
  const ins = lastInsets ? JSON.parse(lastInsets) : { top: 0, right: 0, bottom: 0, left: 0 };
  if (q.x < ins.left + 20 || q.x > mapEl.clientWidth - ins.right - 20 || q.y < ins.top + 20 || q.y > mapEl.clientHeight - ins.bottom - 20) return null;
  return { x: q.x, y: q.y };
}
let followTimer = 0;
function followSelection(id, ms) {
  clearTimeout(followTimer);
  followTimer = setTimeout(() => { if (lastSelected() === id && !inFreeArea(id)) graph?.frame(id); }, (reducedMotionQuery.matches ? 0 : ms) + 80);
}
function zoomBy(f) {
  const id = lastSelected(), anchor = inFreeArea(id) || undefined;
  graph?.zoomBy?.(f, { anchor });
  if (anchor) followSelection(id, 260);
}
function zoomToLevel(level) {
  const id = lastSelected();
  graph?.zoomToLevel?.(level);
  if (id) followSelection(id, 420);
}

const mapPanelOpen = () => compare.isOpen || outline.isOpen || wizard.isOpen;
attachMapKeys({
  step: ZOOM_STEP,
  enabled: () => !!graph?.zoomBy && !mapPanelOpen(),
  toggleView: () => setViewMode(viewMode === 'graph' ? 'helix' : 'graph'),
  zoomBy: (f) => zoomBy(f),
  fit: () => graph.fit?.(),
  level: (i) => { const lv = zoomCtl.levels[i]; if (lv) zoomToLevel(lv.id); },
});

// Quick actions on Detail cards go where the same buttons in the inspector go.
function onMapAction({ kind, id } = {}) {
  const it = id && store.item(id);
  if (!it) return;
  const openForm = (target, formKind) => { select([target]); queueMicrotask(() => inspector.openForm(formKind)); };
  switch (kind) {
    case 'expand': case 'critique': case 'tangible': case 'backcast':
    case 'premortem': case 'options': case 'weigh': case 'recommend':
    case 'hypotheses': case 'design-test': case 'synthesise': case 'scenarios':
      action(kind, id); break;
    case 'prefer': {
      const mine = (it.prefs || []).some((p) => p.by?.id === store.state.you?.id);
      op({ type: 'prefer', id, on: !mine }); break;
    }
    case 'compare': {
      // Compare changes a premise: on a claim, that is the premise of the link that placed it.
      if (it.from || it.type === 'assumption') return openForm(id, 'compare');
      const into = [...store.state.edges.values()].filter((e) => e.to === id && e.status !== 'superseded' && (e.assumptions || []).length);
      return openForm(into[0]?.id || id, 'compare');
    }
    case 'object': case 'comment': case 'wildcard': case 'edit':
      return openForm(id, kind);
    case 'connect': return startConnect(id);
    case 'select': return select([id]);
    case 'frame': return graph?.frame(id);
    case 'chat': return inspectorShowInChat(id);
    default: console.warn('[app] unknown map action', kind);
  }
}

// The inspector and any side panel tell the map which part of it they cover, so fitting and
// centring use the free part and the selected item is never left underneath.
let lastInsets = '';
let clearedFor = '';
function syncInsets() {
  if (!graph?.setInsets) return;
  const m = mapEl.getBoundingClientRect();
  if (!m.width) return;
  const ins = { top: 0, right: 0, bottom: 0, left: 0 };
  // On a phone the card is a sheet along the bottom: it covers height, not width.
  const ir = inspector.el.hidden ? null : inspector.el.getBoundingClientRect();
  if (ir && ir.width > m.width * 0.8 && ir.top - m.top > m.height * 0.2) ins.bottom = Math.ceil(m.bottom - ir.top) + 8;
  const nav = mapEl.querySelector(':scope > .phase-nav');
  if (nav && !nav.hidden) {
    const r = nav.getBoundingClientRect();
    if (r.height && r.top - m.top < 48) ins.top = Math.max(0, Math.ceil(r.bottom - m.top));
  }
  for (const el of [inspector.el, ...mapEl.querySelectorAll(':scope > .panel')]) {
    if (!el || el.hidden || !el.isConnected) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    if (r.left - m.left > m.width * 0.35) ins.right = Math.max(ins.right, Math.ceil(m.right - r.left) + 12);
    else if (m.right - r.right > m.width * 0.35) ins.left = Math.max(ins.left, Math.ceil(r.right - m.left) + 12);
  }
  const key = JSON.stringify(ins);
  if (key !== lastInsets) {
    lastInsets = key;
    graph.setInsets(ins);
  }
  keepSelectionClear();
}
function keepSelectionClear() {
  const id = inspector.id;
  if (!id || inspector.el.hidden || clearedFor === id || !graph) return;
  clearedFor = id;
  requestAnimationFrame(() => {
    const q = projectAny(id);
    const r = inspector.el.getBoundingClientRect(), m = mapEl.getBoundingClientRect();
    if (!q || !q.visible) return;
    const x = m.left + q.x, y = m.top + q.y;
    if (x > r.left - 16 && x < r.right + 16 && y > r.top - 16 && y < r.bottom + 16) graph.frame(id);
  });
}
new ResizeObserver(() => syncInsets()).observe(inspector.el);

// Capture phase: Escape leaves Connect mode before any panel sees it.
window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && connectFrom) { ev.stopPropagation(); ev.preventDefault(); endConnect(); }
}, true);
window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Shift') shiftDown = true;
  if (ev.key !== 'Escape' || ev.defaultPrevented) return;
  if (wizard.isOpen) return wizard.close();
  if (connectFrom) return endConnect();
  if (compare.isOpen) { closedCompares.add(compare.branch); compare.close(); return syncPanels(); }
  if (outline.isOpen) { outline.close(); return syncPanels(); }
  if (inspector.id) closeCard();
});
window.addEventListener('keyup', (ev) => { if (ev.key === 'Shift') shiftDown = false; });
window.addEventListener('blur', () => { shiftDown = false; });

// ---- render -----------------------------------------------------------------------------------------
store.subscribe((changes) => {
  const s = store.state;
  chat.render(changes);
  if (changes.has('connection')) connEl.textContent = s.connection === 'open' ? '' : s.connection === 'closed' ? 'Reconnecting…' : 'Connecting…';
  if (changes.has('settings')) renderSettings();
  if (changes.has('presence') || changes.has('session')) {
    const others = (s.presence || []).filter((p) => p.id !== s.you?.id);
    $('.presence').textContent = others.length ? `+${others.length}` : '';
    $('.presence').title = others.length ? `${others.length === 1 ? 'One other person is' : `${others.length} others are`} here: ${others.map((p) => p.name).join(', ')}` : '';
  }
  appEl.dataset.started = String(s.messages.length > 0 || s.nodes.size > 0 || !!s.pendingIdea);
  document.title = question() ? `${truncate(question(), 60)} · FutureThing` : pageTitle;
  if (graph && (changes.has('graph') || changes.has('settings') || changes.has('selection') || changes.has('focus') || changes.has('branches') || changes.has('rounds'))) pushToGraph(changes);
  if (changes.has('selection') && s.session) ws.send({ t: C2S.presence, selection: s.selection }); // never in the history
  if (changes.has('selection') || changes.has('graph') || changes.has('settings')) {
    const last = s.selection[s.selection.length - 1];
    if (last && hintDone('ask')) updateHint();
    if (last && s.selection.join() !== inspectorDismissed) { if (inspector.id !== last) inspector.show(last); else inspector.render(); }
    else if (!last) inspector.hide();
    if (!last) clearedFor = '';
    syncInsets();
  }
  if (compare.isOpen) compare.render();
  if (outline.isOpen) outline.render();
  markFirstMinute();
});

function renderSettings() {
  const st = store.state.settings;
  const m = methodOf(st);
  if (renderedMethod !== m.id) {
    renderedMethod = m.id;
    if (mapEmptyLabel) mapEmptyLabel.textContent = axisTicks(st, m)[0]?.label || 'Now';
    updateHint();
  }
  appEl.dataset.method = m.id;
  pauseBtn.setAttribute('aria-pressed', String(!!st.paused));
  pauseBtn.setAttribute('aria-label', st.paused ? 'Resume agents' : 'Pause agents');
  pauseBtn.title = st.paused ? 'Let the agents go on' : 'Agents stop adding to the map until you resume';
  pauseBtn.querySelector('.pause-label').textContent = st.paused ? 'Resume' : 'Pause';
  pausedNote.hidden = !st.paused;
}

function highlightIds() {
  const s = store.state;
  const ids = new Set(s.selection.join() === inspectorDismissed ? [] : s.selection);
  const fm = s.focusMessage && s.messages.find((m) => m.id === s.focusMessage);
  if (fm) for (const id of [...(fm.contributions || []), ...(fm.selection || [])]) ids.add(id);
  return [...ids];
}

/** Round summaries for the left margin: the graph pins each at the horizon its items discuss. */
function roundsForGraph() {
  const s = store.state;
  const out = [];
  for (const r of s.rounds.values()) {
    if (!r.summary && !r.question) continue;
    const contributions = [];
    for (const m of s.messages) if (m.round === r.round) for (const id of m.contributions || []) if (store.item(id)) contributions.push(id);
    out.push({ round: r.round, state: r.state, question: r.question || '', summary: r.summary || '', focus: r.focus ?? null, contributions });
  }
  return out.sort((a, b) => a.round - b.round);
}

function pushToGraph(changes) {
  const s = store.state;
  const sel = highlightIds();
  if (changes.has('graph') || changes.has('settings') || changes.has('branches') || changes.has('rounds')) {
    const { nodes, edges } = store.liveGraph();
    graph.update({ nodes, edges, settings: s.settings, selection: sel, rounds: roundsForGraph() });
    mapEl.classList.toggle('has-graph', nodes.length > 0);
    paneCount.textContent = nodes.length ? String(nodes.length) : '';
  } else graph.select(sel);
}

// First-minute marks (performance.now() relative to marks.sent), measured where they appear on screen.
function markFirstMinute() {
  if (marks.sent == null) return;
  const s = store.state;
  if (marks.ideaVisible == null && !$('.idea').hidden) requestAnimationFrame(() => { marks.ideaVisible ??= performance.now(); });
  if (marks.firstChat == null && s.messages.some((m) => m.role === 'agent' && (m.contributions || []).some((id) => id !== 'idea' && store.item(id)))) {
    requestAnimationFrame(() => { marks.firstChat ??= performance.now(); });
  }
}
function pollFirstOnMap() {
  if (marks.firstMap == null && graph && marks.sent != null) {
    for (const n of store.state.nodes.values()) {
      if (n.id === 'idea') continue;
      if (graph.project(n.id)?.visible) { marks.firstMap = performance.now(); break; }
    }
  }
  if (marks.firstMap == null) requestAnimationFrame(pollFirstOnMap);
}

// ---- graph -------------------------------------------------------------------------------------------
const threads = createThreads($('.threads'), {
  getPorts: () => chat.ports(),
  project: projectAny,
  mapEl,
  offscreenEl: $('.offscreen'),
  isHot: (id) => store.item(id)?.status === 'contested',
  enabled: () => !!graph && !compare.isOpen && !outline.isOpen && !narrowQuery.matches,
  occluders: () => [inspector.el, zoomCtl.el].filter((el) => !el.hidden).map((el) => el.getBoundingClientRect()),
});

/** Nodes project directly; edges fall back to the midpoint of their ends. */
function projectAny(id) {
  if (!graph) return null;
  const p = graph.project(id);
  if (p) return p;
  const e = store.state.edges.get(id);
  if (!e) return null;
  const a = graph.project(e.from), b = graph.project(e.to);
  if (!a || !b) return a || b;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, visible: a.visible && b.visible, front: true,
    ...(a.cluster && a.cluster === b.cluster ? { cluster: a.cluster } : {}) };
}

try {
  graph = createGraph(mapEl, {
    onSelect: onGraphSelect, onHover: () => {}, reducedMotion: reducedMotionQuery.matches,
    mode: viewMode, onZoom: onGraphZoom, onMode: onGraphMode, onAction: onMapAction,
  });
  mapEl.classList.add('graph-ready');
  new ResizeObserver(() => { graph.resize(); syncInsets(); }).observe(mapEl);
  const moved = (ev) => { if ((ev.type === 'wheel' || ev.buttons) && hintDone('move')) updateHint(); };
  mapEl.querySelector('.gx-root')?.addEventListener('wheel', moved, { passive: true });
  mapEl.querySelector('.gx-root')?.addEventListener('pointermove', moved);
  reducedMotionQuery.addEventListener('change', (e) => graph.setReducedMotion(e.matches));
  zoomCtl.el.hidden = false;
  onGraphZoom(graph.getZoom(), { quiet: true });
  syncInsets();
  updateHint();
  pushToGraph(new Set(['graph']));
} catch (err) {
  console.error('[app] failed to initialise graph view', err);
}
threads.start();
pollFirstOnMap();

renderSettings();
chat.render();

// Debug/test handle. Not an API: the e2e reads marks and store state through it.
window.__fs = { store, marks, get graph() { return graph; }, chat, threads, ws, agents: AGENTS, phases: PHASES,
  view: { get mode() { return viewMode; }, setMode: setViewMode, get zoom() { return { ...zoomState }; }, get insets() { return lastInsets ? JSON.parse(lastInsets) : null; } } };
