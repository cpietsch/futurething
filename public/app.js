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
import { h, clear, clientId } from './ui/dom.js';
import { createViewSwitch, initialView, rememberView, renderHint, dismissHint } from './ui/view-switch.js';
import { createZoomControl, ZOOM_STEP } from './ui/zoom-control.js';
import { attachMapKeys } from './ui/map-keys.js';
import { createWizard } from './ui/wizard.js';
import { createGate } from './ui/gate.js';
import { createNotice } from './ui/notice.js';
import { linksToRestore } from './item.js';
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
const reducedMotionQuery = matchMedia('(prefers-reduced-motion: reduce)');
const narrowQuery = matchMedia('(max-width: 860px)');   // one pane at a time: Chat | Map
const touchQuery = matchMedia('(pointer: coarse)');
const besideQuery = matchMedia('(min-width: 1240px)');  // room for the card beside the outline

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
    personId: store.state.you?.id || tab.get('fs-person') || undefined }),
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
      if (msg.you?.id) tab.set('fs-person', msg.you.id);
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
      giveBack(msg.clientId, msg.message);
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
  if (!inspector.typing) store.setSelection([]); // the card would close over a half-written objection
}

const asked = new Map(); // clientId -> an action on its way: its text and its button come back if the server refuses it

function action(kind, target, params = {}) {
  if (kind === 'compare') askedCompare = true;
  const id = clientId('a');
  asked.set(id, { kind, target, params });
  if (asked.size > 20) asked.delete(asked.keys().next().value);
  ws.send({ t: C2S.action, kind, ...(target !== undefined ? { target } : {}), params, clientId: id });
  return id;
}

/** The server refused this request (too many at once, a full map): put what was typed back. */
function giveBack(id, why) {
  if (!id) return;
  inspector.refuse(id, why);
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
  queueMicrotask(() => inspector.openForm(a.kind, { ...a.params, why })); // after the card shows the item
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
      if (id) { select([id]); showPane('map'); queueMicrotask(() => inspector.openForm('compare')); }
      return;
    }
    action(a.kind, target ?? (m.selection?.length ? (m.selection.length === 1 ? m.selection[0] : m.selection) : undefined), { ...p, message: m.id });
  },
  onFocusMessage: (id) => store.setFocusMessage(id),
  onShowOnMap: (id) => { showPane('map'); graph?.frame(id); },
  onSelectItem: (id) => { showPane('map'); select([id]); },
  onSettings: settings,
  onStartTour: () => wizard.open(),
  onOpenCompare: (branch) => reopenCompare(branch),
});

// ---- one pane at a time on a narrow screen ----------------------------------------------------------
const notice = createNotice($('.mode-hint'), { announce: (text) => chat.announce(text) });
const paneSwitch = $('.pane-switch');
const paneCount = $('.pane-count');
function showPane(pane) {
  if (pane === 'chat' && connectFrom) cancelConnect();
  appEl.dataset.pane = pane;
  for (const b of paneSwitch.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.pane === pane));
}
paneSwitch.addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (b) showPane(b.dataset.pane); });

const wizard = createWizard({
  hasMap: () => store.state.nodes.size > 0,
  touch: () => touchQuery.matches,
  premise: premiseSpot,
  onStep: (step) => { if (step.pane) showPane(step.pane); },
  onClose: () => { if (!store.state.messages.length) showPane('chat'); },
});
$('.guide-btn')?.addEventListener('click', () => wizard.open());

/** The gold diamond nearest to the middle of the map, for the tour to point at. */
function premiseSpot() {
  const m = mapEl.getBoundingClientRect();
  const off = (q) => Math.hypot(q.x - m.width / 2, q.y - m.height / 2);
  const q = store.liveGraph().nodes.filter((n) => n.type === 'assumption').map((n) => inFreeArea(n.id)).filter(Boolean)
    .sort((a, b) => off(a) - off(b))[0];
  return q ? new DOMRect(m.left + q.x - 12, m.top + q.y - 12, 24, 24) : null;
}

// ---- map panels -------------------------------------------------------------------------------------
let byKeyboard = false;    // the last thing used was a key: then the focus goes along, and comes back
window.addEventListener('keydown', () => { byKeyboard = true; }, true);
window.addEventListener('pointerdown', () => { byKeyboard = false; }, true);
let cardOpener = null;
let panelOpener = null;

const inspector = createInspector(mapEl, {
  store, action, op, canRestore,
  onClose: () => { endConnect(); closeCard(); },
  onSelect: (id) => select([id]),
  onConnect: (id) => startConnect(id),
  onRemove: removeItem,
  onRestore: restoreItem,
  onMoved: (id) => followSelection(id, 600),
  onShowInChat: (id) => inspectorShowInChat(id),
  onReadMessage: showMessage,
  onFrame: (id) => { if (outline.isOpen) closeOutline(); graph?.frame(id); },
});

/** Close the card of the selected item. It stays picked for the next message, but nothing on the map steps back for it. */
function closeCard() {
  const id = inspector.id;
  inspectorDismissed = store.state.selection.join();
  inspector.hide();
  graph?.select(highlightIds());
  if (!byKeyboard) return;
  if (outline.isOpen) return outline.focusItem(id);
  cardOpener?.focus({ preventScroll: true });
  if (document.activeElement !== cardOpener || cardOpener.matches('canvas')) graph?.focusItem(store.item(id)?.from || id);
}

function inspectorShowInChat(id) {
  const m = store.messageFor(id);
  if (m) showMessage(m.id); else notice.show('No chat message produced this item.');
}
function showMessage(id) {
  store.setFocusMessage(id);
  showPane('chat');
  chat.scrollToMessage(id);
}

// ---- taking something off the map, and putting it back ------------------------------------------------
function removeItem(id) {
  const kind = store.kindOf(id);
  op({ type: 'supersede', id, kind });
  closeCard();
  store.setSelection([]);
  notice.show(kind === 'edge' ? 'Link removed from the map.' : 'Removed from the map.', { action: { label: 'Undo', run: () => { op({ type: 'restore', id, kind }); select([id]); } } });
}

/** Not what belongs to a change that was not kept, nor a link that has lost one of its ends. */
function canRestore(id) {
  const it = store.item(id);
  if (it?.status !== 'superseded' || store.state.branches.get(it.branch)?.resolved === 'original') return false;
  return !it.from || [it.from, it.to].every((end) => !['superseded', 'held'].includes(store.item(end)?.status));
}
function restoreItem(id) {
  const kind = store.kindOf(id);
  const links = kind === 'node' ? linksToRestore(id, [...store.state.edges.values()], store.item) : [];
  op({ type: 'restore', id, kind });
  for (const e of links) op({ type: 'restore', id: e, kind: 'edge' });
  notice.show('Back on the map.', outline.isOpen ? { action: { label: 'Show', run: () => { closeOutline(); select([id]); graph?.frame(id); } } } : {});
}

const compare = createCompareView(mapEl, {
  store, action,
  onKeep: (branch, keep) => action('keep', undefined, { branch, keep }),
  onClose: () => closeCompare(),
  onSelect: (id) => {
    const { branch } = compare;
    closeCompare(); select([id]); graph?.frame(id);
    notice.show('Selected on the map.', { ms: 12000, action: { label: 'Back to Compare', run: () => reopenCompare(branch) } });
  },
});

function openCompare(branch) {
  outline.close();
  if (!compare.isOpen) panelOpener = document.activeElement;
  compare.open(branch);
  if (askedCompare) { askedCompare = false; showPane('map'); }
  syncPanels();
}
/** The reader asks for a comparison closed earlier, or from before a reload. */
function reopenCompare(branch) {
  closedCompares.delete(branch);
  openCompare(branch);
  showPane('map');
}
function closeCompare() { closedCompares.add(compare.branch); compare.close(); leavePanel(); }

const outline = createOutline(mapEl, {
  store, canRestore,
  onRestore: restoreItem,
  onSelect: (id) => {
    if (id === connectFrom) return;
    if (!besideQuery.matches) { outline.close(); syncPanels(); }
    if (connectFrom) return finishConnect(id);
    select([id]); graph?.frame(id);
  },
  onClose: () => closeOutline(),
});
function openOutline() { panelOpener = document.activeElement; outline.open(); syncPanels(); }
function closeOutline() { outline.close(); leavePanel(); }

function leavePanel() {
  syncPanels();
  if (byKeyboard) for (const el of [panelOpener, inspector.el, outlineBtn]) {
    el?.focus?.({ preventScroll: true });
    if (el && el !== document.body && document.activeElement === el) break;
  }
  panelOpener = null;
}

function syncPanels() {
  const open = compare.isOpen || outline.isOpen;
  appEl.classList.toggle('panel-open', open);
  appEl.dataset.panel = compare.isOpen ? 'compare' : outline.isOpen ? 'outline' : '';
  outlineBtn.setAttribute('aria-pressed', String(outline.isOpen));
  syncInsets();
  syncHistory();
}

// On a narrow screen Outline and Compare look like pages: they take one entry in the history, so that
// the phone's Back closes them instead of leaving the site.
function syncHistory() {
  const open = compare.isOpen || outline.isOpen;
  if (open && narrowQuery.matches && !history.state?.panel) history.pushState({ panel: true }, '');
  else if (!open && history.state?.panel) history.back();
}
window.addEventListener('popstate', () => { if (!history.state?.panel) closePanel(); });
function closePanel() { if (compare.isOpen) closeCompare(); else if (outline.isOpen) closeOutline(); }

// ---- selection & connect ----------------------------------------------------------------------------
function select(ids) {
  inspectorDismissed = null;
  // Picking the item already selected (after Escape closed its card) brings the card back.
  if (ids.join() !== store.state.selection.join()) store.setSelection(ids);
  else if (ids.length) { inspector.show(ids.at(-1)); graph?.select(highlightIds()); }
  if (byKeyboard) queueMicrotask(enterCard); // after the card shows the item
}

/** Opened from the keyboard: the card is the next thing to read, and to tab through. */
function enterCard() {
  if (inspector.el.hidden || inspector.el.contains(document.activeElement)) return;
  cardOpener = document.activeElement;
  inspector.el.focus({ preventScroll: true });
}

function startConnect(id) {
  connectFrom = id;
  if (narrowQuery.matches) closeCard(); // the map is free for the second tap
  notice.show(touchQuery.matches ? 'Tap the item to connect it with.' : 'Pick a second item, on the map or in the outline, to connect the two.',
    { hold: true, action: { label: 'Cancel', run: cancelConnect } });
}
function endConnect() { connectFrom = null; if (notice.held) notice.hide(); }
function cancelConnect() {
  const id = connectFrom;
  endConnect();
  select([id]);
}

function finishConnect(id) {
  const from = connectFrom;
  connectFrom = null;
  inspector.track(from, 'connect', action('connect', [from, id]));
  notice.show('Asked how the two are connected. The answer arrives as a link you can question.');
  select([from]); // its card says how it goes
}

function onGraphSelect(sel) {
  if (connectFrom) { if (!sel) cancelConnect(); else if (sel.id !== connectFrom) finishConnect(sel.id); return; }
  if (!sel) { store.setSelection([]); return; }
  if (shiftDown) { inspectorDismissed = null; store.toggleSelection(sel.id); } else select([sel.id]);
}

// ---- nav -------------------------------------------------------------------------------------------
outlineBtn.addEventListener('click', () => {
  if (outline.isOpen) return closeOutline();
  if (compare.isOpen) { closedCompares.add(compare.branch); compare.close(); }
  openOutline();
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
      inspector.track(id, kind, action(kind, id)); break;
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
  // On a phone, and on a tablet held upright, the card is a sheet along the bottom: it covers height, not width.
  const ir = inspector.el.hidden ? null : inspector.el.getBoundingClientRect();
  if (ir && ir.width > m.width * 0.6 && ir.top - m.top > m.height * 0.2) ins.bottom = Math.ceil(m.bottom - ir.top) + 8;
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
  requestAnimationFrame(() => { if (inspector.id === id && !inFreeArea(id)) graph.frame(id); });
  followSelection(id, 420); // and once more when the map has moved over for the card
}
new ResizeObserver(() => syncInsets()).observe(inspector.el);

// Capture phase: Escape leaves Connect mode before any panel sees it.
window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && connectFrom) { ev.stopPropagation(); ev.preventDefault(); cancelConnect(); }
}, true);
window.addEventListener('keydown', (ev) => {
  if (ev.key === 'Shift') shiftDown = true;
  if (ev.key !== 'Escape' || ev.defaultPrevented) return;
  if (wizard.isOpen) return wizard.close();
  const beside = outline.isOpen && besideQuery.matches && inspector.id;
  if (mapPanelOpen() && !beside) return closePanel();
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
  if (graph && (changes.has('graph') || changes.has('settings') || changes.has('selection') || changes.has('focus') || changes.has('branches') || changes.has('rounds'))) pushToGraph(changes);
  if (changes.has('selection') && s.session) ws.send({ t: C2S.presence, selection: s.selection }); // never in the history
  if (changes.has('selection') || changes.has('graph') || changes.has('settings')) {
    const last = s.selection[s.selection.length - 1];
    if (last && s.selection.join() !== inspectorDismissed) { if (inspector.id !== last) inspector.show(last); else inspector.render(); }
    else if (!last) inspector.hide();
    if (!last) clearedFor = '';
    syncInsets();
  } else if (changes.has('messages')) inspector.render(); // comments, and how an agent is getting on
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
  const ids = new Set(s.selection.join() === inspectorDismissed && !connectFrom ? [] : s.selection);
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
  const moved = (ev) => { if (ev.type === 'wheel' || ev.buttons || ev.type === 'click') dismissHint(hintEl); };
  mapEl.querySelector('.gx-root')?.addEventListener('wheel', moved, { passive: true });
  mapEl.querySelector('.gx-root')?.addEventListener('pointermove', moved);
  mapEl.querySelector('.gx-root')?.addEventListener('click', moved);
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
syncHistory(); // after a reload no panel is open, whatever the history says

// Debug/test handle. Not an API: the e2e reads marks and store state through it.
window.__fs = { store, marks, openCompare: reopenCompare, get graph() { return graph; }, chat, threads, ws, agents: AGENTS, phases: PHASES,
  view: { get mode() { return viewMode; }, setMode: setViewMode, get zoom() { return { ...zoomState }; }, get insets() { return lastInsets ? JSON.parse(lastInsets) : null; } } };
