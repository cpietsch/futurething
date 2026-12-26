// Inspector: the card of the selected item or link. It reads as one page: what it is, what it says,
// why it is there, what it rests on, what speaks for and against it, what it leads to and what
// people wrote about it. The actions stand below it, always in view, one of them the main one.
import { VERB_LABEL, BANDS, BAND_LABEL, isCausal, familyOf, AGENTS } from '/shared/protocol.js';
import { methodOf, typeInfo, preferable, axisLabel, agentOf } from '/shared/methods/index.js';
import { h, clear, typeLabel, truncate, itemGlyph, keepFocus } from './ui/dom.js';
import { relations, commentsOn, progressOf, count } from './item.js';

const CAN_EXPAND = new Set([
  'idea', 'assumption', 'signal', 'driver', 'stakeholder', 'consequence', 'uncertainty', 'tension', 'action', 'wildcard',
  'criterion', 'option', 'risk', 'recommendation', 'hypothesis', 'test', 'finding',
]);
const SHOWN = 3;            // longer lists end in "N more"
const LONG_DETAIL = 320;    // characters; beyond that the text is folded

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON_STAR = 'M8 1.6l1.95 4.05 4.45.62-3.23 3.12.78 4.43L8 11.7l-3.95 2.12.78-4.43L1.6 6.27l4.45-.62z';
const ICON_EDIT = 'M11.6 2.4a1.4 1.4 0 0 1 2 2L5.5 12.5 2.5 13.5l1-3z';
const ICON_MAP = 'M8 4.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2';
const ICON_CHAT = 'M2.5 3.5h11a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H6.6L3.2 14v-2.3H2.5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z';
const ICON_CHEVRON = 'M4 6l4 4 4-4';
const ICON_EXPAND = 'M9.5 2.5h4v4M13.5 2.5l-4 4M6.5 13.5h-4v-4M2.5 13.5l4-4';
const ICON_CRITIQUE = 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.5 10.5L14 14';
const ICON_COMPARE = 'M8 2.5v11M4.5 5.5L2 8l2.5 2.5M11.5 5.5L14 8l-2.5 2.5';
const ICON_OBJECT = 'M8 2.2L14 13H2L8 2.2zM8 6.5v3M8 11.2h.01';
const ICON_PREMORTEM = 'M8 2L3 4.2v3.6c0 3.2 2.1 5.6 5 6.4 2.9-.8 5-3.2 5-6.4V4.2L8 2zM8 5.8v2.7M8 10.4h.01';
const ICON_TANGIBLE = 'M1.8 8s2.4-4 6.2-4 6.2 4 6.2 4-2.4 4-6.2 4-6.2-4-6.2-4zM8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z';
const ICON_BACKCAST = 'M3.5 6.5A5 5 0 1 1 4.8 11.5M3.5 3v3.5H7';
const ICON_TEST = 'M6 2.5h4M7 2.5v3.8L3.2 12.6a1 1 0 0 0 .85 1.4h7.9a1 1 0 0 0 .85-1.4L9 6.3V2.5';
const ICON_SCENARIOS = 'M2.5 2.5h4.5v4.5H2.5zM9 2.5h4.5v4.5H9zM2.5 9h4.5v4.5H2.5zM9 9h4.5v4.5H9z';
const ICON_OPTIONS = 'M8 13.5V8.5M8 8.5L3.5 4M8 8.5L12.5 4M3.5 7V4h3M12.5 7V4h-3';
const ICON_HYPOTHESES = 'M6 11.5h4M6.5 13.5h3M5.5 9.2A4 4 0 1 1 10.5 9.2c-.5.5-.8 1.2-.8 2.3H6.3c0-1.1-.3-1.8-.8-2.3z';
const ICON_CONFIRM = 'M3 8.5l3.2 3.2L13 4.5';
const ICON_DISMISS = 'M4 4l8 8M12 4l-8 8';
const ICON_CHECKED = 'M8 14a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM5.5 8.2l1.8 1.8 3.4-3.6';
const ICON_COMMENT = 'M3 3h10a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H6.5L3 14v-2.5H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM5.5 6.2h5M5.5 8.6h3.5';
const ICON_CONNECT = 'M6.5 9.5l3-3M5 7.5L3.8 8.7a2.5 2.5 0 0 0 3.5 3.5L8.5 11M11 8.5l1.2-1.2a2.5 2.5 0 0 0-3.5-3.5L7.5 5';
const ICON_WILDCARD = 'M9 2L4 9h4l-1 5 5-7H8l1-5z';
const ICON_WEIGH = 'M8 2.5v11M4.5 13.5h7M3 5.5h10M3 5.5l-1.5 3.5h3L3 5.5zM13 5.5l-1.5 3.5h3L13 5.5z';
const ICON_RECOMMEND = 'M8 14a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM10.4 5.6l-1.4 3.4-3.4 1.4 1.4-3.4 3.4-1.4z';
const ICON_SYNTHESISE = 'M8 2.5L2 5.5 8 8.5 14 5.5 8 2.5zM2 8.5L8 11.5 14 8.5M2 11.2L8 14.2 14 11.2';
const ICON_REMOVE = 'M2.5 2.5l11 11M6.3 6.3a2 2 0 0 0 2.8 2.8M4.2 4.8C2.8 5.8 1.8 8 1.8 8s2.4 4 6.2 4c1.3 0 2.5-.4 3.5-1M11.8 11.2C13.2 10.2 14.2 8 14.2 8s-2.4-4-6.2-4c-.7 0-1.4.1-2 .3';

function svgIcon(d, { fill = 'none', size = 14 } = {}) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', fill);
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.4');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

/** What an agent can be asked from a card: its name, what the button says while the agent works, its icon, what it is for. */
const ASKS = {
  expand: ['Expand', 'Expanding…', ICON_EXPAND, 'Ask the agents what could follow from this'],
  critique: ['Critique', 'Critiquing…', ICON_CRITIQUE, 'Ask the Critic what speaks against this'],
  premortem: ['Pre-mortem', 'Pre-mortem…', ICON_PREMORTEM, 'Suppose this failed: what went wrong?'],
  tangible: ['Make tangible', 'Making it tangible…', ICON_TANGIBLE, 'A person, a day and an object from this future'],
  backcast: ['Backcast', 'Working back…', ICON_BACKCAST, 'Work back from this future to a first step'],
  'design-test': ['Design a test', 'Designing a test…', ICON_TEST, 'How could we find out whether this is true?'],
  scenarios: ['Scenarios', 'Writing scenarios…', ICON_SCENARIOS, 'Four different futures for this question'],
  options: ['Options', 'Finding options…', ICON_OPTIONS, 'What else could we do?'],
  hypotheses: ['Hypotheses', 'Finding hypotheses…', ICON_HYPOTHESES, 'What else could explain it?'],
  weigh: ['Weigh', 'Weighing…', ICON_WEIGH, 'Weigh the options against the criteria'],
  recommend: ['Recommend', 'Recommending…', ICON_RECOMMEND, 'Ask for a recommendation and what it depends on'],
  synthesise: ['Synthesise', 'Synthesising…', ICON_SYNTHESISE, 'What do we know so far?'],
};
const WHOLE_MAP = new Set(['scenarios', 'options', 'hypotheses', 'weigh', 'recommend', 'synthesise']); // asked about the map, not about this item
const MAIN_ASKS = { idea: ['scenarios', 'options', 'hypotheses'], option: ['premortem'], scenario: ['tangible', 'backcast'], hypothesis: ['design-test'] };
const MORE_ASKS = { idea: ['weigh', 'recommend', 'synthesise'], option: ['weigh', 'recommend'], criterion: ['weigh', 'recommend'], hypothesis: ['synthesise'], signal: ['synthesise'] };

/**
 * @param {HTMLElement} mapEl
 * @param {{ store, action(kind, target, params): string, op(op), onClose(), onSelect(id), onConnect(id), onRemove(id), onRestore(id),
 *           onMoved(id), onShowInChat(id), onReadMessage(messageId), onFrame(id) }} o
 */
export function createInspector(mapEl, o) {
  const { store } = o;
  const card = h('aside', { class: 'inspector', 'data-testid': 'inspector', hidden: true, tabindex: '-1' });
  const head = h('header');
  const info = h('div', { class: 'ins-body' });
  const add = (...els) => info.append(...els.filter(Boolean)); // sections return null when empty
  const status = h('div', { class: 'ins-status mono', role: 'status', 'data-testid': 'inspector-progress' });
  const controls = h('div', { class: 'controls', role: 'group', 'aria-label': 'Work with this item' });
  const formSlot = h('div', { class: 'form-slot' });
  card.append(head, info, h('div', { class: 'ins-foot' }, status, controls, formSlot));
  mapEl.append(card);

  let id = null;
  let shown = '';            // what is on the card: rebuilt only when this changes
  let shownFoot = '';
  let form = null;           // 'edit' | 'object' | 'compare' | 'comment' | 'wildcard' | 'band' | null
  let pendingBand = null;
  let moreOpen = false;
  let reveal = null;         // the section where something just sent will appear
  const unfolded = new Set(); // sections of this card opened in full
  const runs = new Map();    // item id -> what an agent was asked from its card, the newest last

  card.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    ev.stopPropagation();
    if (form) closeForm();
    else if (moreOpen) { moreOpen = false; renderFoot(); }
    else o.onClose();
  });

  function show(nextId) {
    if (nextId !== id) {
      leave();
      reveal = null;
      unfolded.clear();
    }
    id = nextId;
    render();
    info.scrollTop = 0;
  }

  function hide() { leave(); id = null; shown = ''; card.hidden = true; }

  function leave() {
    if (runs.has(id)) runs.set(id, runs.get(id).filter((r) => ['sent', 'busy'].includes(progress(r).state))); // an answer is news once
    setForm(null);
    moreOpen = false;
  }

  function render() {
    const it = id && store.item(id);
    if (!it) { card.hidden = true; return; }
    card.hidden = false;
    const live = store.liveGraph();
    const rel = relations(id, live.edges);
    const comments = commentsOn(it, store.state.messages, store.state.branches.values());
    const near = Object.values(rel).flat().map((r) => { const x = store.item(r.id); return [r.id, r.edge, r.because, x?.text, x?.status, x?.prefs?.length]; });
    const sig = JSON.stringify([it, near, comments.map((m) => m.id), store.state.settings]);
    if (sig !== shown) {
      shown = sig;
      const top = info.scrollTop;
      card.setAttribute('aria-label', it.from ? `Link: ${endText(it.from)} ${VERB_LABEL[it.verb] || it.verb} ${endText(it.to)}` : `${typeInfo(it.type, store.state.settings).label}: ${it.text}`);
      keepFocus(card, () => {
        renderHead(it);
        clear(info);
        if (it.from) renderEdge(it); else renderNode(it, rel);
        add(renderComments(comments));
      });
      info.scrollTop = top;
      shownFoot = '';
      showNew();
    }
    renderFoot();
  }

  /** Bring what was just written into view, once it has arrived. */
  function showNew() {
    const el = reveal && info.querySelector(`[data-sec="${reveal.sec}"]`);
    if (!el || Number(el.dataset.n) <= reveal.had) return;
    reveal = null;
    el.scrollIntoView({ block: 'nearest' });
    el.classList.add('enter');
  }
  const expect = (sec) => { reveal = { sec, had: Number(info.querySelector(`[data-sec="${sec}"]`)?.dataset.n || 0) }; };

  // ---- header -----------------------------------------------------------------------------------
  const nameOf = (by) => (by?.id && by.id === store.state.you?.id ? 'You' : by?.name || 'Someone');
  const endText = (refId) => (refId === 'idea' ? 'The question' : store.item(refId)?.text || refId);

  function renderHead(it) {
    clear(head);
    const st = store.state.settings;
    const mine = (it.prefs || []).some((p) => p.by?.id === store.state.you?.id);
    const canPrefer = it.status !== 'superseded' && !it.from && preferable().includes(it.type);
    const state = stateText(it);
    head.append(
      h('span', { class: 'mono head-meta' }, it.from ? null : itemGlyph(it),
        h('span', {}, it.from ? 'link' : typeLabel(it.type, st),
          h('span', { class: `tag ${it.status}`, 'data-testid': 'inspector-status' }, state ? ` · ${state}` : ''))),
      h('span', { class: 'head-actions' },
        canPrefer ? h('button', {
          type: 'button', class: `icon-btn pref-btn${mine ? ' is-active' : ''}`, 'data-testid': 'ctl-prefer', 'data-key': 'prefer',
          'aria-pressed': String(mine), 'aria-label': 'Prefer', title: mine ? 'Remove your star' : 'Prefer this one',
          onclick: () => o.op({ type: 'prefer', id: it.id, on: !mine }),
        }, svgIcon(ICON_STAR, { fill: mine ? 'currentColor' : 'none', size: 14 })) : null,
        h('button', { type: 'button', class: 'close', 'aria-label': 'Close', 'data-key': 'close', onclick: () => o.onClose() }, '×')));
  }

  /** Only what is worth saying: that an agent proposed something is the normal case. */
  function stateText(it) {
    return [{ contested: 'contested', superseded: 'removed from the map', held: 'held for review' }[it.status],
      it.branch && it.branch !== 'main' ? 'under the change' : null,
      it.protected ? 'edited' : null].filter(Boolean).join(' · ');
  }

  // ---- what the card says -------------------------------------------------------------------------
  /** One section: a heading and at most three rows; the rest behind "N more". */
  function section(key, title, rows, { counted = true, tone = '' } = {}) {
    if (!rows.length) return null;
    const all = unfolded.has(key);
    const rest = rows.length - SHOWN;
    return h('section', { class: `sec${tone ? ' ' + tone : ''}`, 'data-sec': key, 'data-n': rows.length },
      h('h3', { class: 'mono' }, title, counted && rows.length > 1 ? ` · ${rows.length}` : ''),
      all ? rows : rows.slice(0, SHOWN),
      rest > 0 && !all ? h('button', { type: 'button', class: 'more-rows mono', 'data-key': `more:${key}`,
        onclick: () => {
          unfolded.add(key); redraw();
          const next = info.querySelector(`[data-sec="${key}"]`).children[SHOWN + 1]; // after the heading
          (next.querySelector('button') || next).focus({ preventScroll: true });
        } }, `${rest} more`) : null);
  }

  /** A section that is a count until it is opened. */
  function folded(key, title, rows) {
    if (!rows.length) return null;
    const el = h('details', { class: 'sec', 'data-sec': key, open: unfolded.has(key) },
      h('summary', { class: 'mono', 'data-key': `fold:${key}` }, `${title} · ${rows.length}`, svgIcon(ICON_CHEVRON, { size: 12 })), rows);
    el.addEventListener('toggle', () => { if (el.open) unfolded.add(key); else unfolded.delete(key); });
    return el;
  }

  function redraw() { shown = ''; render(); }

  /** An item the reader can walk to; under it the reason of the link, which opens the link. */
  function row(r) {
    const it = store.item(r.id);
    if (!it) return null;
    const text = endText(r.id);
    return h('div', { class: 'rel' },
      h('button', { type: 'button', 'data-key': `item:${r.id}`, title: it.text, onclick: () => o.onSelect(r.id) },
        itemGlyph(it), h('span', { class: 'rel-text' }, r.words ? h('span', { class: 'mono dim' }, r.words, ' ') : null, h('bdi', {}, text))),
      r.because ? h('button', { type: 'button', class: 'rel-why', 'data-key': `link:${r.edge}`, title: 'Open this link', onclick: () => o.onSelect(r.edge) },
        h('span', { class: 'mono' }, 'because '), h('bdi', {}, r.because)) : null);
  }
  const rows = (list, why = true) => list.map((r) => row(why ? r : { ...r, because: '' })).filter(Boolean);

  function renderNode(n, rel) {
    add(h('p', { class: 'text', 'data-testid': 'inspector-text' }, n.text), renderDetail(n), byline(n), renderInferred(n));
    if (n.type === 'scenario') add(renderBand(n));
    if (n.source) add(renderSource(n));
    const leads = rows(rel.leads, false);
    if (n.type === 'idea') return add(section('leads', 'Leads to', leads), folded('from', 'What bears on it', rows([...rel.from, ...rel.for, ...rel.against, ...rel.rests])),
      section('against', 'Speaks against it', objections(n), { tone: 'hot' }));
    add(section('from', 'Follows from', rows(rel.from)),
      section('rests', 'Rests on', rows(rel.rests)),
      section('for', 'Speaks for it', rows(rel.for, false)),
      section('against', 'Speaks against it', [...objections(n), ...rows(rel.against)], { tone: 'hot' }),
      section('users', 'What rests on it', rows(rel.users, false)));
    // On an item that only leads on, that list is the card.
    add(rel.from.length || rel.rests.length || rel.users.length || rel.for.length ? folded('leads', 'Leads to', leads) : section('leads', 'Leads to', leads));
  }

  function renderEdge(e) {
    const end = (refId) => { const it = store.item(refId); return it ? h('button', { type: 'button', 'data-key': `end:${refId}`, onclick: () => o.onSelect(refId) }, itemGlyph(it), h('span', {}, it.text)) : h('span', {}, refId); };
    const there = (ids) => (ids || []).filter((x) => { const it = store.item(x); return it && it.status !== 'superseded'; }).map((x) => ({ id: x }));
    add(h('div', { class: 'ends', 'data-testid': 'inspector-text' }, end(e.from), h('span', { class: 'mono dim' }, `↓ ${VERB_LABEL[e.verb] || e.verb}`), end(e.to)),
      e.because ? h('p', { class: 'sub' }, h('span', { class: 'mono dim' }, 'because '), h('bdi', {}, e.because)) : null,
      byline(e),
      section('rests', 'Rests on', rows(there(e.assumptions))),
      section('for', 'Speaks for it', rows(there(e.evidence))),
      section('against', 'Speaks against it', objections(e), { tone: 'hot' }));
  }

  function renderDetail(n) {
    if (!n.detail) return null;
    const fold = n.detail.length > LONG_DETAIL && !unfolded.has('detail');
    return h('div', {}, h('p', { class: `sub${fold ? ' is-cut' : ''}` }, n.detail),
      fold ? h('button', { type: 'button', class: 'more-rows mono', 'data-key': 'more:detail', onclick: () => { unfolded.add('detail'); redraw(); card.focus({ preventScroll: true }); } }, 'Read all') : null);
  }

  /** Who added it and where it sits on the axis. A claim can be moved: "2031 is far too early". */
  function byline(it) {
    const st = store.state.settings;
    const a = it.author;
    const who = a?.kind === 'agent' ? agentOf(a.id, st)?.name || AGENTS[a.id]?.name || a.name : nameOf(a);
    const prefs = it.prefs || [];
    const movable = !it.from && it.status !== 'superseded' && ['futures', 'judgement'].includes(familyOf(it.type));
    const where = it.from || movable || it.type === 'idea' ? '' : axisLabel(it, st);
    return h('div', { class: 'by' },
      h('span', { class: 'mono dim' }, `added by ${who === 'You' ? 'you' : who}${where ? ` · ${where}` : ''}`,
        prefs.length ? h('span', { class: 'gold' }, `★ ${prefs.map((p) => nameOf(p.by)).join(', ')}`) : null),
      movable ? axisSelect(it, st) : null);
  }

  function axisSelect(it, st) {
    const { axis } = methodOf(st);
    const stages = axis.kind === 'stages';
    const field = stages ? 'stage' : 'year';
    const set = it[field] !== undefined;
    let options;
    if (stages) options = axis.stops.map((label, i) => [i, label]);
    else {
      const years = new Set(set ? [it.year] : []);
      for (let y = st.now; y <= st.horizon; y++) years.add(y);
      options = [...years].sort((a, b) => a - b).map((y) => [y, String(y)]);
    }
    const sel = h('select', { 'aria-label': stages ? 'Stage' : 'Year', title: stages ? 'Move it to another stage' : 'Move it to another year', 'data-testid': 'axis-select', 'data-key': 'axis' },
      set ? null : h('option', { value: '', selected: true }, stages ? 'No stage' : 'No year'),
      options.map(([v, label]) => h('option', { value: v, selected: v === it[field] }, label)));
    sel.addEventListener('change', () => {
      if (sel.value === '') return;
      o.op({ type: 'update_node', id: it.id, patch: { [field]: Number(sel.value) }, baseVersion: it.version });
      o.onMoved(it.id);
    });
    return sel;
  }

  /** An assumption nobody wrote down: an agent read it between the lines. */
  function renderInferred(n) {
    if (n.type !== 'assumption' || !n.inferred || n.status === 'superseded') return null;
    return h('div', { class: 'ask-row' }, h('span', { class: 'sub' }, 'Nobody said this. An agent thinks the argument needs it.'),
      h('span', { class: 'row' },
        h('button', { type: 'button', class: 'btn-small', 'data-testid': 'ctl-confirm', 'data-key': 'confirm',
          onclick: () => o.op({ type: 'update_node', id: n.id, patch: { inferred: false, status: 'accepted' }, baseVersion: n.version }) }, svgIcon(ICON_CONFIRM, { size: 13 }), 'Confirm'),
        h('button', { type: 'button', class: 'btn-small', 'data-testid': 'ctl-dismiss', 'data-key': 'dismiss', onclick: () => o.onRemove(n.id) }, svgIcon(ICON_DISMISS, { size: 13 }), 'Dismiss')));
  }

  function renderBand(n) {
    const sel = h('select', { 'aria-label': 'How plausible', 'data-testid': 'band-select', 'data-key': 'band' },
      n.band ? null : h('option', { value: '', selected: true }, 'not placed'),
      BANDS.map((band) => h('option', { value: band, selected: band === n.band }, BAND_LABEL[band])));
    sel.addEventListener('change', () => { if (sel.value) { pendingBand = sel.value; setForm('band'); } });
    const last = (n.bandMoves || []).at(-1);
    return h('section', { class: 'sec' }, h('div', { class: 'by' }, h('h3', { class: 'mono' }, 'How plausible'), n.status === 'superseded' ? null : sel),
      n.bandReason ? h('p', { class: 'sub' }, n.bandReason) : null,
      last ? h('span', { class: 'mono dim' }, `moved by ${nameOf(last.by)}`) : null);
  }

  function renderSource(n) {
    const src = n.source;
    const state = { attached: 'source attached', checked: 'source checked' }[src.state] || 'unverified: nobody has checked this yet';
    return h('section', { class: 'sec' }, h('h3', { class: 'mono' }, 'Source'),
      src.passage ? h('blockquote', {}, src.passage) : null,
      h('span', { class: 'sub' }, src.publisher || 'Unknown publisher', src.observed ? ` · ${src.observed}` : '', !src.url && src.location ? ` · ${src.location}` : ''),
      /^https?:/i.test(src.url) ? h('a', { class: 'link', href: src.url, target: '_blank', rel: 'noopener noreferrer', 'data-key': 'source' }, truncate(src.url.replace(/^https?:\/\//, ''), 48)) : null,
      h('div', { class: 'by' }, h('span', { class: `mono ${src.state === 'checked' ? 'soft' : 'dim'}`, 'data-testid': 'source-state' }, state, src.retrieved && src.state !== 'unverified' ? ` · ${String(src.retrieved).slice(0, 10)}` : ''),
        src.state === 'attached' ? h('button', { type: 'button', class: 'btn-small', 'data-testid': 'ctl-mark-checked', 'data-key': 'checked',
          onclick: () => o.op({ type: 'update_node', id: n.id, patch: { source: { ...src, state: 'checked' } }, baseVersion: n.version }) }, svgIcon(ICON_CHECKED, { size: 13 }), 'Mark checked') : null));
  }

  const said = (by, text, extra = null) => h('div', { class: 'said', tabindex: '-1' }, h('span', { class: 'mono who' }, nameOf(by)), h('p', {}, text), extra);
  const objections = (it) => (it.objections || []).map((ob) => said(ob.by, ob.text,
    ob.premise ? h('p', { class: 'dim' }, h('span', { class: 'mono' }, 'needs '), h('bdi', {}, ob.premise)) : null));
  /** The newest first: what was just written is what the reader looks for. */
  const renderComments = (list) => section('comments', 'Comments', list.map((m) => said(m.author, m.text)).reverse());

  // ---- actions ------------------------------------------------------------------------------------
  const progress = (r) => (r.refused ? { state: 'failed', text: r.refused } : progressOf(r.clientId, store.state.messages, store.item));

  /** Remember what was asked about an item, so that its card says how it goes. */
  function track(itemId, kind, clientId, params) {
    runs.set(itemId, [...(runs.get(itemId) || []).filter((r) => r.kind !== kind), { kind, clientId, params }]);
    if (itemId === id) renderFoot();
  }
  function refuse(clientId, why) {
    for (const list of runs.values()) for (const r of list) if (r.clientId === clientId) r.refused = why;
    renderFoot();
  }

  function ask(kind, params) {
    const itemId = id;
    track(itemId, kind, o.action(kind, WHOLE_MAP.has(kind) ? undefined : itemId, params), params);
  }

  function renderFoot() {
    const it = id && store.item(id);
    if (!it || card.hidden) return;
    const mine = (runs.get(id) || []).map((r) => ({ ...r, ...progress(r) }));
    const sig = JSON.stringify([id, it.status, it.version, it.assumptions, store.state.settings.method, mine, moreOpen]);
    if (sig === shownFoot) return;
    shownFoot = sig;
    keepFocus(card, () => { renderStatus(mine.at(-1)); renderControls(it, mine); });
  }

  function renderStatus(r) {
    clear(status);
    if (!r) return;
    if (r.state === 'sent' && ['object', 'comment', 'compare'].includes(r.kind)) return; // an agent may take it up, or not
    if (r.state === 'sent' || r.state === 'busy') {
      status.append(h('span', {}, r.who ? `${r.who} is working on it` : 'Asking an agent', h('span', { class: 'ellipsis', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'))));
      return;
    }
    if (r.state === 'failed') {
      status.append(h('span', { class: 'hot' }, r.text || `${r.who} could not answer.`),
        ASKS[r.kind] ? h('button', { type: 'button', class: 'btn-small', 'data-key': 'again', onclick: () => ask(r.kind, r.params) }, 'Try again') : '');
      return;
    }
    status.append(h('span', {}, r.items || r.links ? `Added ${[r.items && count(r.items, 'item'), r.links && count(r.links, 'link')].filter(Boolean).join(', ')}` : `${r.who} answered`),
      h('button', { type: 'button', class: 'btn-small', 'data-key': 'read', 'data-testid': 'ctl-read-answer', onclick: () => o.onReadMessage(r.message) }, 'Read in chat'));
  }

  function renderControls(it, mine) {
    clear(controls);
    const m = methodOf(store.state.settings);
    const b = (label, fn, { icon, testid, cls = 'btn-small', title, busy = false } = {}) => h('button', {
      type: 'button', class: cls, 'data-testid': testid, 'data-key': testid, title, 'aria-disabled': busy ? 'true' : null,
      onclick: () => { if (!busy) fn(); },
    }, icon ? svgIcon(icon, { size: 13 }) : null, h('span', {}, label));
    const asks = (kind, opts = {}) => {
      const [label, working, icon, title] = ASKS[kind];
      const busy = mine.some((r) => r.kind === kind && (r.state === 'sent' || r.state === 'busy'));
      return b(busy ? working : label, () => ask(kind, kind === 'scenarios' ? { method: 'matrix' } : undefined),
        { testid: kind === 'tangible' ? 'ctl-make-tangible' : `ctl-${kind}`, title, busy, ...opts, icon: opts.icon === false ? null : icon });
    };

    if (it.status === 'superseded') {
      controls.append(o.canRestore(it.id)
        ? b('Put back on the map', () => o.onRestore(it.id), { icon: ICON_BACKCAST, testid: 'ctl-restore', cls: 'btn-primary' })
        : h('p', { class: 'sub' }, 'This belongs to a change you did not keep.'));
      return;
    }

    // Every item has one main move: change the assumption, or the question to an agent that fits its type.
    const agents = [...(MAIN_ASKS[it.type] || []), ...(CAN_EXPAND.has(it.type) ? ['expand'] : []), 'critique'].filter((k) => m.actions.includes(k));
    const change = it.type === 'assumption' ? 'What if this changed?' : isCausal(it.verb) && premisesOf(it).length ? 'Change its assumption' : null;
    const main = change ? b(change, () => setForm('compare'), { icon: ICON_COMPARE, testid: 'ctl-compare', cls: 'btn-primary', title: 'Compare: see what still holds' }) : asks(agents.shift(), { cls: 'btn-primary' });
    controls.append(h('div', { class: 'ctl-main' }, main,
      b('Object', () => setForm('object'), { icon: ICON_OBJECT, testid: 'ctl-object', cls: 'btn-text is-hot', title: 'Say why you disagree' })));

    const quiet = agents.splice(0, 2);
    controls.append(h('div', { class: 'ctl-util' },
      quiet.map((k) => asks(k, { cls: 'ctl-util-btn', icon: false })),
      b('Comment', () => setForm('comment'), { testid: 'ctl-comment', cls: 'ctl-util-btn' }),
      h('button', { type: 'button', class: 'ctl-util-btn ctl-more-btn', 'data-testid': 'ctl-more', 'data-key': 'ctl-more', 'aria-expanded': String(moreOpen),
        onclick: () => { moreOpen = !moreOpen; renderFoot(); controls.lastChild.scrollIntoView({ block: 'nearest' }); } }, h('span', {}, 'More'), svgIcon(ICON_CHEVRON, { size: 12 }))));

    // Like a menu: it closes when something in it was chosen.
    if (moreOpen) controls.append(h('div', { class: 'ctl-more', 'data-testid': 'ctl-more-tray', onclick: (ev) => { if (ev.target.closest('button')) { moreOpen = false; renderFoot(); } } },
      [...agents, ...(MORE_ASKS[it.type] || []).filter((k) => m.actions.includes(k))].map((k) => asks(k)),
      it.type === 'scenario' && m.actions.includes('wildcard') ? b('Wildcard', () => setForm('wildcard'), { icon: ICON_WILDCARD, testid: 'ctl-wildcard', title: 'Something unexpected happens' }) : null,
      it.from ? null : b('Connect', () => o.onConnect(it.id), { icon: ICON_CONNECT, testid: 'ctl-connect', title: 'Ask how this and a second item are connected' }),
      b('Edit', () => setForm('edit'), { icon: ICON_EDIT, testid: 'ctl-edit' }),
      b('Show on map', () => o.onFrame(it.id), { icon: ICON_MAP, testid: 'ctl-show-on-map' }),
      b('Show in chat', () => o.onShowInChat(it.id), { icon: ICON_CHAT, testid: 'ctl-show-in-chat' }),
      it.id === 'idea' ? null : b('Remove from map', () => o.onRemove(it.id), { icon: ICON_REMOVE, testid: 'ctl-remove', cls: 'btn-small is-danger' })));
  }

  // ---- inline forms -------------------------------------------------------------------------------
  /** The premises of a link that are still on the map. */
  const premisesOf = (it) => (it.assumptions || []).filter((a) => { const n = store.item(a); return n && n.status !== 'superseded'; });

  /** values: texts to put in the fields, by name (an action the server refused), and why it came back. */
  function setForm(kind, values = {}) {
    clear(formSlot);
    const it = id && store.item(id);
    form = kind && it ? kind : null;
    controls.hidden = status.hidden = !!form;
    card.classList.toggle('has-form', !!form);
    if (!form) return;
    moreOpen = false;
    renderFoot();
    let f;
    if (kind === 'compare') {
      // A link can rest on several premises: let the person pick which one changes. The default is
      // the latest, which on a contested link is the premise the objection brought out.
      const options = it.type === 'assumption' ? [it.id] : premisesOf(it);
      let assumptionId = options.includes(values.assumption) ? values.assumption : options[options.length - 1];
      const original = () => (assumptionId ? store.item(assumptionId)?.text : null);
      const ta = textarea('replacement', 'What should be true instead?', original() || '');
      const picker = options.length > 1 ? h('div', { class: 'sec', role: 'radiogroup', 'aria-label': 'Which assumption changes' },
        h('span', { class: 'mono dim' }, 'Which assumption changes?'),
        options.map((a) => {
          const r = h('input', { type: 'radio', name: 'cmp-assumption', value: a, checked: a === assumptionId, 'data-testid': 'form-assumption' });
          r.addEventListener('change', () => { const prev = original(); assumptionId = a; if (!ta.value.trim() || ta.value === prev) ta.value = original() || ''; });
          return h('label', { class: 'pick sub' }, r, h('span', {}, truncate(store.item(a)?.text || a, 90)));
        })) : null;
      f = formEl('What should be true instead?', [
        picker || (it.from && original() ? h('p', { class: 'sub' }, h('span', { class: 'mono dim' }, 'now '), original()) : null),
        original() ? null : h('p', { class: 'sub' }, 'This link names no assumption yet. Object to it first, or start from an assumption.'),
        ta,
      ], 'Compare', (v) => track(it.id, kind, o.action('compare', it.id, { replacement: v.replacement, ...(it.from && assumptionId ? { assumption: assumptionId } : {}) })),
      (v) => (v.replacement && v.replacement !== original() ? '' : 'Change the sentence first, for example to its opposite.'));
    } else if (kind === 'object') {
      f = formEl('Say why you disagree', [
        textarea('text', it.type === 'assumption' ? 'I doubt this, because…' : 'I don’t think that follows, because…'),
        h('label', {}, h('span', { class: 'mono dim' }, 'What would have to be true for it to follow? (optional)'), textarea('premise')),
      ], 'Object', (v) => { expect('against'); track(it.id, kind, o.action('object', it.id, { text: v.text, ...(v.premise ? { premise: v.premise } : {}) })); },
      (v) => (v.text ? '' : 'Write your reason first.'));
    } else if (kind === 'comment') {
      const wants = h('input', { type: 'checkbox', name: 'ask' });
      f = formEl('Comment', [textarea('text', 'Your comment'), h('label', { class: 'row mono dim' }, wants, 'Ask an agent to reply')],
        'Comment', (v) => { expect('comments'); track(it.id, kind, o.action('comment', it.id, { text: v.text, ask: wants.checked })); },
        (v) => (v.text ? '' : 'Write your comment first.'));
    } else if (kind === 'wildcard') {
      f = formEl('Something unexpected happens', [textarea('text', 'For example: a recall takes every drill out of use (optional)')],
        'Introduce', (v) => track(it.id, kind, o.action('wildcard', it.id, v.text ? { text: v.text } : {})));
    } else if (kind === 'band') {
      const band = values.band || pendingBand;
      f = formEl(`Move to “${BAND_LABEL[band]}”`, [textarea('reason', 'Why? (optional)')], 'Move', (v) => o.op({ type: 'move_band', id: it.id, band, reason: v.reason }));
    } else if (kind === 'edit') {
      const field = it.from ? 'because' : 'text';
      f = formEl(it.from ? 'Edit the reason' : 'Edit the text', [textarea(field, 'Text', it[field] || '')], 'Save',
        (v) => o.op({ type: it.from ? 'update_edge' : 'update_node', id: it.id, patch: { [field]: v[field] }, baseVersion: it.version }),
        (v) => (!v[field] ? 'It needs some text.' : v[field] === it[field] ? 'Nothing has changed yet.' : ''));
    }
    for (const t of f.querySelectorAll('textarea')) if (typeof values[t.name] === 'string') t.value = values[t.name];
    if (values.ask && f.elements.ask) f.elements.ask.checked = true;
    if (values.why) f.querySelector('.form-msg').textContent = values.why;
    formSlot.append(f);
    // A form that comes back by itself must not catch what is being typed elsewhere.
    const busy = document.activeElement?.closest?.('input, textarea') && !card.contains(document.activeElement);
    const first = f.querySelector('textarea');
    if (busy) return;
    first.focus({ preventScroll: true });
    // A new sentence replaces the assumption; an edit usually changes one word of it.
    if (kind === 'compare' && !values.replacement) first.select();
  }

  /** Close the form and stand where it was opened. */
  function closeForm() {
    const kind = form;
    setForm(null);
    if (kind === 'band') redraw(); // the menu goes back to where the scenario still is
    ([`ctl-${kind}`, 'ctl-more', 'band'].map((k) => card.querySelector(`[data-key="${k}"]`)).find(Boolean) || card).focus({ preventScroll: true });
  }

  function textarea(name, placeholder = null, value = '') {
    const t = h('textarea', { name, rows: 2, maxlength: 2000, placeholder, 'aria-label': placeholder, 'data-testid': `form-${name}` });
    t.value = value;
    t.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) t.form.requestSubmit(); });
    return t;
  }

  /** missing(values): what still has to be filled in, or ''. */
  function formEl(title, fields, submitLabel, onSubmit, missing = () => '') {
    const msg = h('p', { class: 'form-msg', role: 'alert' });
    const f = h('form', { 'data-testid': 'inspector-form' }, h('h3', { class: 'mono' }, title), fields, msg,
      h('div', { class: 'row' },
        h('button', { type: 'submit', class: 'btn-primary', 'data-testid': 'form-submit' }, submitLabel),
        h('button', { type: 'button', class: 'btn-text', onclick: closeForm }, 'Cancel')));
    f.addEventListener('input', () => { msg.textContent = ''; });
    f.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const v = {};
      for (const el of f.querySelectorAll('textarea')) v[el.name] = el.value.trim();
      msg.textContent = missing(v);
      if (msg.textContent) { f.querySelector('textarea').focus(); return; }
      onSubmit(v);
      closeForm();
    });
    return f;
  }

  return { show, hide, render, track, refuse, get id() { return id; }, el: card, openForm: setForm,
    get typing() { return [...formSlot.querySelectorAll('textarea')].some((t) => t.value.trim()); } };
}
