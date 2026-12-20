// Futurescape browser shell: wires the store, the socket, the chat, the threads, the panels and
// the helix (through its public API only).
import { C2S, S2C, PHASES, AGENTS } from '/shared/protocol.js';
import { METHODS, methodOf, axisTicks, phaseIds } from '/shared/methods/index.js';
import { createStore } from './store.js';
import { connect, sessionFromUrl, writeSessionToUrl } from './ws.js';
import { createChat } from './chat.js';
import { createThreads } from './threads.js';
import { createInspector } from './inspector.js';
import { createCompareView } from './compare-view.js';
import { createOutline } from './outline.js';
import { h, clear, clientId } from './ui/dom.js';
import { createFormSwitch, initialForm, rememberForm, hintFor } from './ui/form-switch.js';
import { createZoomControl, ZOOM_STEP } from './ui/zoom-control.js';
import { attachMapKeys } from './ui/map-keys.js';

const $ = (sel) => document.querySelector(sel);
const appEl = $('.app');
const mapEl = $('.map');
const pauseBtn = $('.pause');
const phaseStepsEl = $('.phase-steps');
const mapEmptyLabel = $('.map-empty span');
const outlineBtn = $('.outline-toggle');
const modeHint = $('.mode-hint');
const hintEl = $('.hint');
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
let form = initialForm();         // '3d' | '2d': the map's form, from ?view= or this person's last choice
let zoomState = { z: 1, level: 'structure' };
let renderedMethod = '';
let appliedUrlMethod = false;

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
      if (!appliedUrlMethod) {
        appliedUrlMethod = true;
        const urlMethod = params.get('method');
        if (urlMethod && METHODS[urlMethod] && !store.state.nodes.size && store.state.settings.method !== urlMethod) {
          settings({ method: urlMethod });
        }
      }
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
  onShowInChat: (id) => inspectorShowInChat(id),
  onFrame: (id) => helix?.frame(id),
});

function inspectorShowInChat(id) {
  const m = store.messageFor(id);
  if (!m) return flashHint('No chat message produced this item.');
  store.setFocusMessage(m.id);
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
  syncInsets();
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

// ---- one map, two forms: 3D | 2D, and the semantic zoom ----------------------------------------------
const formSwitch = createFormSwitch({ onChange: (m) => setForm(m) });
formSwitch.el.hidden = true; // shown once the helix can change form
$('.phase-nav .nav-sep').after(formSwitch.el);
const zoomCtl = createZoomControl(mapEl, {
  onZoomBy: (f) => zoomBy(f),
  onLevel: (id) => zoomToLevel(id),
  onFit: () => helix?.fit?.(),
});
zoomCtl.el.hidden = true; // shown once the helix reports a zoom
reflectForm(form);

/** The reader picks a form (switch, V). The helix animates; onMode confirms. */
function setForm(mode) {
  if (!helix?.setMode) return;
  if (mode !== '2d' && mode !== '3d') return;
  helix.setMode(mode, { animate: !reducedMotionQuery.matches });
  reflectForm(mode); // the reader's choice shows at once; onMode confirms
  rememberForm(form);
}
function reflectForm(mode) {
  form = mode === '2d' ? '2d' : '3d';
  formSwitch.set(form);
  const axisKind = methodOf(store.state.settings).axis.kind;
  hintEl.textContent = helix && typeof helix.getZoom !== 'function'
    ? (axisKind === 'stages' ? 'Drag to turn · Scroll through stages' : 'Drag to turn · Scroll to travel in time')
    : hintFor(form, axisKind);
  mapEl.dataset.form = form;
  appEl.dataset.form = form;
}
/** The hint wraps into the room left of the nav, and steps aside when there is too little. */
function fitHint() {
  const nav = $('.phase-nav').getBoundingClientRect(), m = mapEl.getBoundingClientRect();
  if (!m.width) return;
  const room = Math.floor(nav.left - m.left - 24 - 32);
  hintEl.style.maxWidth = `${Math.max(0, room)}px`;
  hintEl.classList.toggle('is-tight', room < 200);
}
function onHelixMode(mode) {
  const was = form;
  reflectForm(mode);
  rememberForm(form);
  if (form !== was) chat.announce(form === '2d' ? 'Map as a tree, 2D' : 'Map as a helix, 3D');
}
function onHelixZoom(z, { quiet = false } = {}) {
  if (!z) return;
  if (!quiet && z.level && z.level !== zoomState.level) chat.announce(`Zoom: ${zoomCtl.levels.find((l) => l.id === z.level)?.name || z.level}`);
  zoomState = { z: z.z, level: z.level || zoomState.level };
  zoomCtl.update(zoomState);
  mapEl.dataset.level = zoomState.level;
}

// Zooming from the control or the keys keeps the item being read in place (the selection, when it
// is on screen and clear of the inspector); otherwise the map zooms about the centre of its free area.
// The helix can only hold the anchor's height (it turns rather than pans), so if the selection
// still slides out of the free area, frame() brings it back once the zoom has settled.
const lastSelected = () => { const s = store.state.selection; return s[s.length - 1]; };
function inFreeArea(id) {
  const q = id && helix ? projectAny(id) : null;
  if (!q || !q.visible || q.cluster) return null;
  const ins = lastInsets ? JSON.parse(lastInsets) : { top: 0, right: 0, bottom: 0, left: 0 };
  if (q.x < ins.left + 20 || q.x > mapEl.clientWidth - ins.right - 20 || q.y < ins.top + 20 || q.y > mapEl.clientHeight - ins.bottom - 20) return null;
  return { x: q.x, y: q.y };
}
let followTimer = 0;
function followSelection(id, ms) {
  clearTimeout(followTimer);
  followTimer = setTimeout(() => { if (lastSelected() === id && !inFreeArea(id)) helix?.frame(id); }, (reducedMotionQuery.matches ? 0 : ms) + 80);
}
function zoomBy(f) {
  const id = lastSelected(), anchor = inFreeArea(id) || undefined;
  helix?.zoomBy?.(f, { anchor });
  if (anchor) followSelection(id, 260);
}
function zoomToLevel(level) {
  const id = lastSelected(), anchor = inFreeArea(id), z = zoomCtl.levelZoom[level];
  if (anchor && z && helix?.setZoom) { helix.setZoom(z, { anchor }); followSelection(id, 420); } else helix?.zoomToLevel?.(level);
}

const mapPanelOpen = () => compare.isOpen || outline.isOpen;
attachMapKeys({
  step: ZOOM_STEP,
  enabled: () => !!helix?.zoomBy && !mapPanelOpen(),
  toggleForm: () => setForm(form === '2d' ? '3d' : '2d'),
  zoomBy: (f) => zoomBy(f),
  fit: () => helix.fit?.(),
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
    case 'frame': return helix?.frame(id);
    case 'chat': return inspectorShowInChat(id);
    default: console.warn('[app] unknown map action', kind);
  }
}

// The inspector and any side panel tell the map which part of it they cover, so fitting and
// centring use the free part and the selected item is never left underneath.
let lastInsets = '';
let clearedFor = '';
function syncInsets() {
  if (!helix?.setInsets) return;
  const m = mapEl.getBoundingClientRect();
  if (!m.width) return;
  const ins = { top: 0, right: 0, bottom: 0, left: 0 };
  // the header row (hint, phase nav, 3D|2D switch) sits over the top of the map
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
    // a panel over the whole map hides it: nothing to keep clear
  }
  const key = JSON.stringify(ins);
  if (key !== lastInsets) {
    lastInsets = key;
    helix.setInsets(ins);
    // the zoom control belongs to the free part of the map: it moves out from under the inspector
    zoomCtl.el.style.right = ins.right ? `${ins.right + 4}px` : '';
  }
  keepSelectionClear();
}
/** If the inspector opened over the item it describes, bring the item out from under it (once per selection). */
function keepSelectionClear() {
  const id = inspector.id;
  if (!id || inspector.el.hidden || clearedFor === id || !helix) return;
  clearedFor = id;
  requestAnimationFrame(() => {
    const q = projectAny(id);
    const r = inspector.el.getBoundingClientRect(), m = mapEl.getBoundingClientRect();
    if (!q || !q.visible) return;
    const x = m.left + q.x, y = m.top + q.y;
    if (x > r.left - 16 && x < r.right + 16 && y > r.top - 16 && y < r.bottom + 16) helix.frame(id);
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
  if (helix && (changes.has('graph') || changes.has('settings') || changes.has('selection') || changes.has('focus') || changes.has('branches') || changes.has('rounds'))) pushToHelix(changes);
  if (changes.has('selection') && s.session) ws.send({ t: C2S.presence, selection: s.selection }); // never in the history
  if (changes.has('selection') || changes.has('graph') || changes.has('settings')) {
    const last = s.selection[s.selection.length - 1];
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
  if (phaseStepsEl && renderedMethod !== m.id) {
    renderedMethod = m.id;
    clear(phaseStepsEl);
    for (const p of m.phases) {
      phaseStepsEl.append(h('button', { type: 'button', 'data-phase': p.id, title: p.hint }, p.name));
    }
    if (mapEmptyLabel) mapEmptyLabel.textContent = axisTicks(st, m)[0]?.label || 'Now';
    reflectForm(form);
    fitHint();
  }
  appEl.dataset.method = m.id;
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

/** Round summaries for the central axis: the helix pins each at the horizon its items discuss. */
function roundsForHelix() {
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

function pushToHelix(changes) {
  const s = store.state;
  const sel = highlightIds();
  if (changes.has('graph') || changes.has('settings') || changes.has('branches') || changes.has('rounds')) {
    const { nodes, edges } = store.liveGraph();
    helix.update({ nodes, edges, settings: s.settings, selection: sel, rounds: roundsForHelix() });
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
  const opts = {
    onSelect: onHelixSelect, onHover: () => {}, reducedMotion: reducedMotionQuery.matches,
    mode: form, onZoom: onHelixZoom, onMode: onHelixMode, onAction: onMapAction,
  };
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
  occluders: () => [inspector.el, zoomCtl.el].filter((el) => !el.hidden).map((el) => el.getBoundingClientRect()),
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
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, visible: a.visible && b.visible, front: a.front || b.front,
    ...(a.cluster && a.cluster === b.cluster ? { cluster: a.cluster } : {}) };
}

(async () => {
  helix = await loadHelix();
  if (helix) {
    mapEl.classList.add('helix-ready'); // the helix draws its own waiting axis
    new ResizeObserver(() => { helix.resize(); syncInsets(); fitHint(); }).observe(mapEl);
    reducedMotionQuery.addEventListener('change', (e) => helix.setReducedMotion(e.matches));
    // The form and zoom appear only when this helix can change them (the stub cannot).
    if (typeof helix.setMode === 'function') {
      formSwitch.el.hidden = false;
      fitHint();
      if ((helix.mode || '3d') !== form) helix.setMode(form, { animate: false });
      reflectForm(helix.mode || form);
    } else reflectForm('3d');
    if (typeof helix.getZoom === 'function') {
      zoomCtl.el.hidden = false;
      onHelixZoom(helix.getZoom(), { quiet: true });
    } else reflectForm('3d'); // the stub cannot zoom
    syncInsets();
    pushToHelix(new Set(['graph']));
  }
  threads.start();
  pollFirstOnMap();
})();

renderSettings();
chat.render();

// Debug/test handle. Not an API: the e2e reads marks and store state through it.
window.__fs = { store, marks, get helix() { return helix; }, chat, threads, ws, agents: AGENTS, phases: PHASES,
  view: { get form() { return form; }, get zoom() { return { ...zoomState }; }, get insets() { return lastInsets ? JSON.parse(lastInsets) : null; }, setForm } };
