// Futurescape browser shell: wires the store, the socket, the chat, the threads, the panels and
// the helix (through its public API only).
import { C2S, S2C, PHASES, AGENTS } from '/shared/protocol.js';
import { createStore } from './store.js';
import { connect, sessionFromUrl, writeSessionToUrl } from './ws.js';
import { createChat } from './chat.js';
import { createThreads } from './threads.js';
import { createInspector } from './inspector.js';
import { createCompareView } from './compare-view.js';
import { createOutline } from './outline.js';
import { clientId } from './ui/dom.js';

const $ = (sel) => document.querySelector(sel);
const appEl = $('.app');
const mapEl = $('.map');
const pauseBtn = $('.pause');
const outlineBtn = $('.outline-toggle');
const modeHint = $('.mode-hint');
const pausedNote = $('.paused-note');
const connEl = $('.conn');
const params = new URLSearchParams(location.search);
const reducedMotionQuery = matchMedia('(prefers-reduced-motion: reduce)');

const store = createStore();
const marks = {};                 // first-minute marks in performance.now() ms, read by the e2e
let helix = null;
let connectFrom = null;           // id waiting for a second item ("Connect")
let shiftDown = false;
let inspectorDismissed = null;    // selection signature the reader closed with Escape
const closedCompares = new Set(); // branches the reader closed: later updates do not reopen them

// ---- socket ----------------------------------------------------------------------------------------
const myName = params.get('name') || localStorage.getItem('fs-name') || (params.get('role') === 'participant' ? 'Participant' : 'Facilitator');
const ws = connect({
  // personId is a server extension: the same person keeps their id (and stars) across reconnects.
  hello: () => ({ session: store.state.session || sessionFromUrl(), name: myName, role: params.get('role') || 'facilitator',
    personId: store.state.you?.id || sessionStorage.getItem('fs-person') || undefined }),
  onState: (st) => store.setConnection(st),
  onMessage: handle,
});

function handle(msg) {
  switch (msg.t) {
    case S2C.welcome:
      store.applyWelcome(msg);
      writeSessionToUrl(msg.session);
      if (msg.you?.id) sessionStorage.setItem('fs-person', msg.you.id);
      break;
    case S2C.ops:
      if (store.applyOps(msg.batch).gap) ws.rehello();
      break;
    case S2C.message:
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
      store.upsertMessage({ id: `err-${msg.opId || msg.clientId || Date.now()}`, role: 'system', state: 'error', text: msg.message, contributions: [], _synthetic: true });
      break;
    default:
      break;
  }
}

function metricsLine(m) {
  const bits = [];
  if (m.firstDraftMs != null) bits.push(`First draft in ${Math.round(m.firstDraftMs / 1000)} s`);
  if (m.missing?.length) bits.push(`still missing at one minute: ${m.missing.join(', ')}`);
  if (!bits.length) return;
  store.upsertMessage({ id: `metrics-${m.sentAt}`, role: 'system', text: bits.join(' · '), contributions: [], _synthetic: true });
}

// ---- outgoing ---------------------------------------------------------------------------------------
function sendText(text) {
  const s = store.state;
  const selection = s.selection.slice();
  const id = clientId('m');
  const first = !s.messages.some((m) => m.role === 'person') && !s.nodes.has('idea');
  if (first) { marks.sent = performance.now(); store.setPendingIdea(text); }
  store.addLocalMessage({ id, role: 'person', author: s.you || { kind: 'person', id: 'me', name: myName }, text, selection, contributions: [], at: new Date().toISOString() });
  ws.send({ t: C2S.send, text, selection, clientId: id });
  store.setSelection([]);
}

function action(kind, target, params = {}) {
  ws.send({ t: C2S.action, kind, ...(target !== undefined ? { target } : {}), params, clientId: clientId('a') });
}

function op(o) {
  ws.send({ t: C2S.op, op: o, opId: clientId('op'), baseSeq: store.state.seq });
}

function settings(patch) {
  store.setSettingsLocal(patch); // optimistic; the server's set_settings op confirms
  ws.send({ t: C2S.settings, patch });
}

// ---- chat -------------------------------------------------------------------------------------------
const chat = createChat($('.chat'), {
  store,
  onSend: sendText,
  onAction: (m, a) => {
    const p = { ...(a.params || {}) };
    const target = p.target;
    delete p.target;
    if (a.kind === 'compare' && !p.replacement) {
      // The orchestrator offered Compare without a replacement: ask for one in the inspector.
      const id = target || (m.selection || [])[0];
      if (id) { select([id]); queueMicrotask(() => inspector.openForm('compare')); }
      return;
    }
    action(a.kind, target ?? (m.selection?.length ? (m.selection.length === 1 ? m.selection[0] : m.selection) : undefined), { ...p, message: m.id });
  },
  onFocusMessage: (id) => store.setFocusMessage(id),
  onShowOnMap: (id) => helix?.frame(id),
  onSelectItem: (id) => select([id]),
  onSettings: settings,
});

// ---- map panels -------------------------------------------------------------------------------------
const inspector = createInspector(mapEl, {
  store, action, op,
  onClose: () => { inspectorDismissed = store.state.selection.join(); inspector.hide(); },
  onSelect: (id) => select([id]),
  onConnect: (id) => startConnect(id),
  onShowInChat: (id) => {
    const m = store.messageFor(id);
    if (!m) return flashHint('No chat message produced this item.');
    store.setFocusMessage(m.id);
    chat.scrollToMessage(m.id);
  },
  onFrame: (id) => helix?.frame(id),
});

const compare = createCompareView(mapEl, {
  store, action,
  onKeep: (branch, keep) => action('keep', undefined, { branch, keep }),
  onClose: () => { closedCompares.add(compare.branch); compare.close(); syncPanels(); },
  onSelect: (id) => store.setSelection([id]),
});

function openCompare(branch) {
  outline.close();
  compare.open(branch);
  syncPanels();
}

const outline = createOutline(mapEl, {
  store,
  onSelect: (id) => {
    if (connectFrom) { if (id !== connectFrom) finishConnect(id); return; }
    outline.close(); syncPanels(); select([id]); helix?.frame(id);
  },
  onClose: () => { outline.close(); syncPanels(); },
});

function syncPanels() {
  appEl.classList.toggle('panel-open', compare.isOpen || outline.isOpen);
  outlineBtn.setAttribute('aria-pressed', String(outline.isOpen));
}

// ---- selection & connect ----------------------------------------------------------------------------
function select(ids) {
  inspectorDismissed = null;
  // Picking the item already selected (after Escape closed its card) brings the card back.
  if (ids.join() === store.state.selection.join()) { const last = ids[ids.length - 1]; if (last) inspector.show(last); return; }
  store.setSelection(ids);
}

function startConnect(id) {
  connectFrom = id;
  modeHint.hidden = false;
  modeHint.textContent = 'Connect: pick a second item on the map or in the outline · Esc to cancel';
}
function endConnect() { connectFrom = null; modeHint.hidden = true; }

let hintTimer = null;
function flashHint(text) {
  modeHint.hidden = false; modeHint.textContent = text;
  clearTimeout(hintTimer); hintTimer = setTimeout(() => { if (!connectFrom) modeHint.hidden = true; }, 2600);
}

function finishConnect(id) {
  action('connect', [connectFrom, id]);
  connectFrom = null;
  flashHint('Asked for a relationship. It arrives as a proposal for you to review.');
}

function onHelixSelect(sel) {
  if (connectFrom) { if (sel && sel.id !== connectFrom) finishConnect(sel.id); return; }
  if (!sel) { store.setSelection([]); return; }
  if (shiftDown) { inspectorDismissed = null; store.toggleSelection(sel.id); } else select([sel.id]);
}

// ---- nav -------------------------------------------------------------------------------------------
$('.phase-nav').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-phase]');
  if (b) settings({ phase: b.dataset.phase });
});
outlineBtn.addEventListener('click', () => { compare.isOpen || outline.toggle(); syncPanels(); });
pauseBtn.addEventListener('click', () => {
  const paused = !store.state.settings.paused;
  store.setSettingsLocal({ paused });
  ws.send({ t: paused ? C2S.pause : C2S.resume });
});

// Capture phase: Escape leaves Connect mode before any panel sees it.
window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && connectFrom) { ev.stopPropagation(); ev.preventDefault(); endConnect(); }
}, true);
window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Shift') shiftDown = true;
  if (ev.key !== 'Escape' || ev.defaultPrevented) return;
  if (connectFrom) return endConnect();
  if (compare.isOpen) { closedCompares.add(compare.branch); compare.close(); return syncPanels(); }
  if (outline.isOpen) { outline.close(); return syncPanels(); }
  if (inspector.id) { inspectorDismissed = store.state.selection.join(); inspector.hide(); }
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
    $('.presence').textContent = others.length ? `with ${others.map((p) => p.name).join(', ')}` : '';
  }
  appEl.dataset.started = String(s.messages.length > 0 || s.nodes.size > 0 || !!s.pendingIdea);
  if (helix && (changes.has('graph') || changes.has('settings') || changes.has('selection') || changes.has('focus') || changes.has('branches'))) pushToHelix(changes);
  if (changes.has('selection') && s.session) ws.send({ t: C2S.presence, selection: s.selection }); // never in the history
  if (changes.has('selection') || changes.has('graph')) {
    const last = s.selection[s.selection.length - 1];
    if (last && s.selection.join() !== inspectorDismissed) { if (inspector.id !== last) inspector.show(last); else inspector.render(); }
    else if (!last) inspector.hide();
  }
  if (compare.isOpen) compare.render();
  if (outline.isOpen) outline.render();
  markFirstMinute();
});

function renderSettings() {
  const st = store.state.settings;
  for (const b of document.querySelectorAll('[data-phase]')) {
    if (b.dataset.phase === st.phase) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
  }
  pauseBtn.setAttribute('aria-pressed', String(!!st.paused));
  pauseBtn.setAttribute('aria-label', st.paused ? 'Resume agents' : 'Pause agents');
  pausedNote.hidden = !st.paused;
}

function highlightIds() {
  const s = store.state;
  const ids = new Set(s.selection);
  const fm = s.focusMessage && s.messages.find((m) => m.id === s.focusMessage);
  if (fm) for (const id of [...(fm.contributions || []), ...(fm.selection || [])]) ids.add(id);
  return [...ids];
}

function pushToHelix(changes) {
  const s = store.state;
  const sel = highlightIds();
  if (changes.has('graph') || changes.has('settings') || changes.has('branches')) {
    const { nodes, edges } = store.liveGraph();
    helix.update({ nodes, edges, settings: s.settings, selection: sel });
    mapEl.classList.toggle('has-helix', nodes.length > 0);
  } else helix.select(sel);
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
  if (marks.firstMap == null && helix && marks.sent != null) {
    for (const n of store.state.nodes.values()) {
      if (n.id === 'idea') continue;
      if (helix.project(n.id)?.visible) { marks.firstMap = performance.now(); break; }
    }
  }
  if (marks.firstMap == null) requestAnimationFrame(pollFirstOnMap);
}

// ---- helix --------------------------------------------------------------------------------------------
async function loadHelix() {
  const opts = { onSelect: onHelixSelect, onHover: () => {}, reducedMotion: reducedMotionQuery.matches };
  const candidates = params.get('helix') === 'stub' ? ['./helix-stub.js'] : ['./helix.js', './helix-stub.js'];
  for (const path of candidates) {
    try {
      const mod = await import(path);
      const h = mod.createHelix(mapEl, opts);
      h.kind = path.includes('stub') ? 'stub' : 'helix';
      return h;
    } catch (err) {
      console.warn(`[app] ${path} failed, trying the next helix`, err);
    }
  }
  return null;
}

const threads = createThreads($('.threads'), {
  getPorts: () => chat.ports(),
  project: projectAny,
  mapEl,
  offscreenEl: $('.offscreen'),
  isHot: (id) => store.item(id)?.status === 'contested',
  enabled: () => !!helix && !compare.isOpen && !outline.isOpen,
});

/** Nodes project directly; edges fall back to the midpoint of their ends. */
function projectAny(id) {
  if (!helix) return null;
  const p = helix.project(id);
  if (p) return p;
  const e = store.state.edges.get(id);
  if (!e) return null;
  const a = helix.project(e.from), b = helix.project(e.to);
  if (!a || !b) return a || b;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, visible: a.visible && b.visible, front: a.front || b.front };
}

(async () => {
  helix = await loadHelix();
  if (helix) {
    mapEl.classList.add('helix-ready'); // the helix draws its own waiting axis
    new ResizeObserver(() => helix.resize()).observe(mapEl);
    reducedMotionQuery.addEventListener('change', (e) => helix.setReducedMotion(e.matches));
    pushToHelix(new Set(['graph']));
  }
  threads.start();
  pollFirstOnMap();
})();

renderSettings();
chat.render();

// Debug/test handle. Not an API: the e2e reads marks and store state through it.
window.__fs = { store, marks, get helix() { return helix; }, chat, threads, ws, agents: AGENTS, phases: PHASES };
