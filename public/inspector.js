// Inspector: a quiet floating card in the map for the selected node or edge. Shows what the item
// claims, what it rests on and who disputes or prefers it, plus the branch controls that fit its type.
import { VERB_LABEL, BANDS, isCausal, AGENTS } from '/shared/protocol.js';
import { methodOf, preferable, axisLabel, agentOf } from '/shared/methods/index.js';
import { h, clear, typeLabel, truncate } from './ui/dom.js';

const CAN_EXPAND = new Set([
  'idea', 'assumption', 'signal', 'driver', 'stakeholder', 'consequence', 'uncertainty', 'tension', 'action', 'wildcard',
  'criterion', 'option', 'risk', 'recommendation', 'hypothesis', 'test', 'finding',
]);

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
const ICON_COLLAPSE = 'M2.5 2.5l11 11M6.3 6.3a2 2 0 0 0 2.8 2.8M4.2 4.8C2.8 5.8 1.8 8 1.8 8s2.4 4 6.2 4c1.3 0 2.5-.4 3.5-1M11.8 11.2C13.2 10.2 14.2 8 14.2 8s-2.4-4-6.2-4c-.7 0-1.4.1-2 .3';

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

/**
 * @param {HTMLElement} mapEl
 * @param {{ store, action(kind, target, params), op(op), onClose(), onSelect(id), onConnect(id), onShowInChat(id), onFrame(id) }} o
 */
export function createInspector(mapEl, o) {
  const { store } = o;
  const card = h('aside', { class: 'inspector', 'aria-label': 'Selected item', 'data-testid': 'inspector', hidden: true, tabindex: '-1' });
  const head = h('header');
  const info = h('div', { class: 'info', style: 'display:flex;flex-direction:column;gap:12px' });
  const add = (...els) => info.append(...els.filter(Boolean)); // sections return null when empty
  const controls = h('div', { class: 'controls', role: 'toolbar', 'aria-label': 'Work with this item' });
  const formSlot = h('div', { class: 'form-slot' });
  card.append(head, info, controls, formSlot);
  mapEl.append(card);

  let id = null;
  let shown = null;   // the item object last rendered (reference compare)
  let shownMethod = null;
  let form = null;    // 'edit' | 'object' | 'compare' | 'comment' | 'wildcard' | 'band' | null
  let pendingBand = null;
  let moreOpen = false;
  let moreBtn = null;
  let moreTray = null;

  function syncMore() {
    if (moreBtn) moreBtn.setAttribute('aria-expanded', String(moreOpen));
    if (moreTray) moreTray.hidden = !moreOpen;
  }

  card.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    ev.stopPropagation();
    if (form) { setForm(null); controls.querySelector('button')?.focus(); }
    else if (moreOpen) { moreOpen = false; syncMore(); moreBtn?.focus(); }
    else o.onClose();
  });

  function show(nextId) {
    if (nextId !== id) { form = null; moreOpen = false; clear(formSlot); }
    id = nextId;
    shown = null;
    render();
  }

  function hide() { id = null; shown = null; form = null; moreOpen = false; card.hidden = true; clear(formSlot); }

  function render() {
    const it = id && store.item(id);
    if (!it) { card.hidden = true; return; }
    card.hidden = false;
    const methodId = store.state.settings.method;
    if (it === shown && methodId === shownMethod) return;
    shown = it;
    shownMethod = methodId;
    const isEdge = !!it.from;
    renderHead(it, isEdge);
    clear(info);
    if (isEdge) renderEdge(it); else renderNode(it);
    renderControls(it, isEdge);
  }

  // ---- header & info ----------------------------------------------------------------------------
  function renderHead(it, isEdge) {
    clear(head);
    const st = store.state.settings;
    const m = methodOf(st);
    const kind = isEdge ? `link · ${VERB_LABEL[it.verb] || it.verb}` : typeLabel(it.type, st);
    const preferred = (it.prefs || []).length > 0;
    const mine = (it.prefs || []).some((p) => p.by?.id === store.state.you?.id);
    const canPrefer = !isEdge && (preferable(m).includes(it.type) || preferable().includes(it.type));
    const status = statusText(it);
    const actions = h('span', { class: 'head-actions' });
    if (canPrefer) {
      actions.append(h('button', {
        type: 'button',
        class: `icon-btn pref-btn${mine ? ' is-active' : ''}`,
        'data-testid': 'ctl-prefer',
        'aria-pressed': String(mine),
        'aria-label': mine ? 'Remove preference' : 'Prefer',
        title: mine ? 'Remove preference' : 'Prefer',
        onclick: () => o.op({ type: 'prefer', id: it.id, on: !mine }),
      }, svgIcon(ICON_STAR, { fill: mine ? 'currentColor' : 'none', size: 14 })));
    }
    actions.append(h('button', { type: 'button', class: 'close', 'aria-label': 'Close', onclick: () => o.onClose() }, '×'));
    head.append(
      h('span', { class: 'mono head-meta' },
        h('span', { class: 'dim' }, kind), ' · ',
        h('span', { class: `tag ${it.status}`, 'data-testid': 'inspector-status' }, status),
        !canPrefer && preferred ? h('span', { class: 'tag preferred' }, ' · ★') : null),
      actions);
  }

  function statusText(it) {
    const bits = [it.status];
    if (it.inferred) bits.push('inferred');
    if (it.branch && it.branch !== 'main') bits.push('variant');
    if (it.protected) bits.push('edited');
    return bits.join(' · ');
  }

  function byline(it) {
    const st = store.state.settings;
    const a = it.author;
    const who = a ? (a.kind === 'agent' ? (agentOf(a.id, st)?.name || AGENTS[a.id]?.name || a.name) : a.name) : 'unknown';
    const where = it.from ? '' : axisLabel(it, st);
    return h('span', { class: 'mono dim' }, `by ${who} · v${it.version || 1}${where ? ' · ' + where : ''}`);
  }

  function itemLink(refId, extraClass = '') {
    const ref = store.item(refId);
    const text = ref ? (ref.from ? store.label(refId) : ref.text) : refId;
    return h('button', { type: 'button', class: `link ${extraClass}`, onclick: () => o.onSelect(refId) }, truncate(text, 90));
  }

  function section(title, ...children) {
    const kids = children.flat().filter(Boolean);
    if (!kids.length) return null;
    return h('div', { class: 'sec' }, h('span', { class: 'mono' }, title), kids);
  }

  function renderNode(n) {
    add(h('p', { class: 'text', 'data-testid': 'inspector-text' }, n.text));
    if (n.detail) add(h('p', { class: 'sub' }, n.detail));
    add(byline(n));

    if (n.type === 'scenario') {
      add(section('Plausibility band',
        h('span', { class: 'sub' }, `${n.band || 'unplaced'}${n.bandReason ? ' · ' + n.bandReason : ''}`),
        spread(n)));
    }
    if (n.source) add(renderSource(n.source));

    // What it rests on: assumptions named by links into it, plus explicit rests_on links.
    const edges = [...store.state.edges.values()].filter((e) => e.status !== 'superseded');
    const into = edges.filter((e) => e.to === n.id && isCausal(e.verb));
    const assumptionIds = new Set();
    for (const e of into) for (const a of e.assumptions || []) assumptionIds.add(a);
    for (const e of edges) if (e.from === n.id && e.verb === 'rests_on') assumptionIds.add(e.to);
    assumptionIds.delete(n.id);
    add(section('Rests on', [...assumptionIds].map((a) => itemLink(a))));

    if (n.type === 'assumption') {
      const users = edges.filter((e) => (e.assumptions || []).includes(n.id) || (e.verb === 'rests_on' && e.to === n.id));
      add(section(`Links that rest on it · ${users.length}`, users.slice(0, 6).map((e) => itemLink(e.id))));
    }
    const evidence = new Set();
    for (const e of into) for (const s of e.evidence || []) evidence.add(s);
    for (const e of edges) if (e.to === n.id && e.verb === 'evidence_for') evidence.add(e.from);
    add(section('Evidence', [...evidence].map((s) => itemLink(s))));

    add(renderObjections(n));
    add(renderPrefs(n));
  }

  function renderEdge(e) {
    const from = store.item(e.from), to = store.item(e.to);
    add(h('p', { class: 'text', 'data-testid': 'inspector-text' },
      truncate(from?.text || e.from, 80), h('span', { class: 'mono dim' }, `  ${VERB_LABEL[e.verb] || e.verb}  `), truncate(to?.text || e.to, 80)));
    if (e.because) add(section('Because', h('p', { class: 'sub' }, e.because)));
    add(byline(e));
    add(section('Assumes', (e.assumptions || []).map((a) => itemLink(a))));
    add(section('Evidence', (e.evidence || []).map((s) => itemLink(s))));
    add(renderObjections(e));
  }

  function renderSource(src) {
    return section('Source',
      h('span', { class: 'sub' }, src.publisher || 'unknown publisher', src.observed ? ` · observed ${src.observed}` : ''),
      src.passage ? h('blockquote', {}, src.passage) : h('span', { class: 'mono dim' }, 'no passage yet'),
      h('span', { class: 'mono', 'data-testid': 'source-state' },
        h('span', { class: src.state === 'checked' ? 'soft' : 'dim' }, src.state === 'attached' ? 'source attached' : src.state || 'unverified'),
        src.retrieved ? h('span', { class: 'dim' }, ` · retrieved ${String(src.retrieved).slice(0, 10)}`) : null),
      /^https?:/i.test(src.url) ? h('a', { class: 'link', href: src.url, target: '_blank', rel: 'noopener noreferrer' }, truncate(src.url.replace(/^https?:\/\//, ''), 48)) : null,
      !src.url && src.location ? h('span', { class: 'sub' }, src.location) : null);
  }

  function renderObjections(it) {
    const obs = it.objections || [];
    return section(obs.length ? `Objections · ${obs.length}` : '', obs.map((ob) => h('div', { class: 'objection' },
      h('span', { class: 'mono who' }, ob.by?.name || 'Someone'), ob.text,
      ob.premise ? h('span', { class: 'mono premise' }, `would have to be true: ${ob.premise}`) : null)));
  }

  function renderPrefs(n) {
    const prefs = n.prefs || [];
    return section(prefs.length ? 'Preferred by' : '', prefs.length ? h('span', { class: 'sub gold' }, prefs.map((p) => p.by?.name || 'someone').join(', ')) : null);
  }

  function spread(n) {
    const moves = n.bandMoves || [];
    if (!moves.length) return null;
    const last = moves[moves.length - 1];
    return h('span', { class: 'mono dim' }, `moved by ${last.by?.name || 'someone'}${moves.length > 1 ? ` · ${moves.length} moves` : ''}`);
  }

  // ---- controls -----------------------------------------------------------------------------------
  function renderControls(it, isEdge) {
    clear(controls);
    const st = store.state.settings;
    const m = methodOf(st);
    const has = (a) => m.actions.includes(a);
    const t = it.type;
    const b = (label, fn, { icon, testid, cls = '' } = {}) => h('button', {
      type: 'button',
      class: `btn-small${cls ? ' ' + cls : ''}`,
      'data-testid': testid || `ctl-${label.toLowerCase().replace(/\W+/g, '-')}`,
      onclick: fn,
    }, icon ? svgIcon(icon, { size: 13 }) : null, h('span', {}, label));
    const utilBtn = (label, icon, fn, testid, title) => h('button', {
      type: 'button',
      class: 'ctl-util-btn',
      'data-testid': testid,
      title: title || label,
      onclick: fn,
    }, svgIcon(icon, { size: 13 }), h('span', {}, label));
    const act = (kind, params) => () => o.action(kind, it.id, params);

    // Tier 1: core thinking actions for this item
    const primary = [];
    if (!isEdge && CAN_EXPAND.has(t)) primary.push(b('Expand', act('expand'), { icon: ICON_EXPAND }));
    primary.push(b('Critique', act('critique'), { icon: ICON_CRITIQUE }));
    if (t === 'assumption' || (isEdge && isCausal(it.verb))) primary.push(b('Compare', () => setForm('compare'), { icon: ICON_COMPARE, testid: 'ctl-compare', cls: 'is-accent' }));
    if (t === 'option' && has('premortem')) primary.push(b('Pre-mortem', act('premortem'), { icon: ICON_PREMORTEM, testid: 'ctl-premortem', cls: 'is-accent' }));
    if (t === 'scenario') {
      if (has('tangible')) primary.push(b('Make tangible', act('tangible'), { icon: ICON_TANGIBLE, testid: 'ctl-make-tangible', cls: 'is-accent' }));
      if (has('backcast')) primary.push(b('Backcast', act('backcast'), { icon: ICON_BACKCAST, testid: 'ctl-backcast', cls: 'is-accent' }));
    }
    if (t === 'hypothesis' && has('design-test')) primary.push(b('Design a test', act('design-test'), { icon: ICON_TEST, testid: 'ctl-design-test', cls: 'is-accent' }));
    if (t === 'idea' && has('scenarios')) primary.push(b('Scenarios', () => o.action('scenarios', undefined, { method: 'matrix' }), { icon: ICON_SCENARIOS, testid: 'ctl-scenarios', cls: 'is-accent' }));
    if (t === 'idea' && has('options')) primary.push(b('Options', () => o.action('options'), { icon: ICON_OPTIONS, testid: 'ctl-options', cls: 'is-accent' }));
    if (t === 'idea' && has('hypotheses')) primary.push(b('Hypotheses', () => o.action('hypotheses'), { icon: ICON_HYPOTHESES, testid: 'ctl-hypotheses', cls: 'is-accent' }));
    primary.push(b('Object', () => setForm('object'), { icon: ICON_OBJECT, testid: 'ctl-object', cls: 'is-hot' }));
    if (t === 'assumption' && it.inferred) {
      primary.push(b('Confirm', () => o.op({ type: 'update_node', id: it.id, patch: { inferred: false, status: 'accepted' }, baseVersion: it.version }), { icon: ICON_CONFIRM, testid: 'ctl-confirm' }));
      primary.push(b('Dismiss', () => o.op({ type: 'supersede', id: it.id, kind: 'node' }), { icon: ICON_DISMISS, testid: 'ctl-dismiss', cls: 'is-hot' }));
    }
    if (it.source && it.source.state === 'attached') {
      primary.push(b('Mark checked', () => o.op({ type: 'update_node', id: it.id, patch: { source: { ...it.source, state: 'checked' } }, baseVersion: it.version }), { icon: ICON_CHECKED, testid: 'ctl-mark-checked' }));
    }
    controls.append(h('div', { class: 'ctl-primary' }, primary));

    // Tier 2: scenario plausibility band (when applicable)
    if (t === 'scenario') {
      const sel = h('select', { 'aria-label': 'Plausibility band', 'data-testid': 'band-select' },
        BANDS.map((band) => h('option', { value: band, selected: band === it.band }, band)));
      sel.addEventListener('change', () => { pendingBand = sel.value; setForm('band'); });
      controls.append(h('label', { class: 'band-row mono dim' }, 'Band', sel));
    }

    // Tier 3: quiet utility strip + collapsible More tray
    const moreItems = [
      b('Comment', () => setForm('comment'), { icon: ICON_COMMENT, testid: 'ctl-comment' }),
      b('Connect', () => o.onConnect(it.id), { icon: ICON_CONNECT, testid: 'ctl-connect' }),
    ];
    if (t === 'scenario' && has('wildcard')) moreItems.push(b('Wildcard', () => setForm('wildcard'), { icon: ICON_WILDCARD, testid: 'ctl-wildcard' }));
    if ((t === 'idea' || t === 'option' || t === 'criterion') && has('weigh')) moreItems.push(b('Weigh', () => o.action('weigh'), { icon: ICON_WEIGH, testid: 'ctl-weigh' }));
    if ((t === 'idea' || t === 'option' || t === 'criterion') && has('recommend')) moreItems.push(b('Recommend', () => o.action('recommend'), { icon: ICON_RECOMMEND, testid: 'ctl-recommend' }));
    if ((t === 'idea' || t === 'hypothesis' || t === 'signal') && has('synthesise')) moreItems.push(b('Synthesise', () => o.action('synthesise'), { icon: ICON_SYNTHESISE, testid: 'ctl-synthesise' }));
    if (it.id !== 'idea') moreItems.push(b('Collapse', () => o.op({ type: 'supersede', id: it.id, kind: isEdge ? 'edge' : 'node' }), { icon: ICON_COLLAPSE, testid: 'ctl-collapse', cls: 'is-danger' }));

    moreTray = h('div', { class: 'ctl-more', 'data-testid': 'ctl-more-tray', hidden: !moreOpen }, moreItems);
    moreBtn = h('button', {
      type: 'button',
      class: 'ctl-util-btn ctl-more-btn',
      'data-testid': 'ctl-more',
      'aria-expanded': String(moreOpen),
      onclick: () => { moreOpen = !moreOpen; syncMore(); },
    }, h('span', {}, 'More'), svgIcon(ICON_CHEVRON, { size: 12 }));

    controls.append(
      h('div', { class: 'ctl-util' },
        h('div', { class: 'ctl-util-group' },
          utilBtn('Edit', ICON_EDIT, () => setForm('edit'), 'ctl-edit', 'Edit'),
          utilBtn('Map', ICON_MAP, () => o.onFrame(it.id), 'ctl-show-on-map', 'Show on map'),
          utilBtn('Chat', ICON_CHAT, () => o.onShowInChat(it.id), 'ctl-show-in-chat', 'Show in chat')),
        moreBtn),
      moreTray);
  }

  // ---- inline forms -------------------------------------------------------------------------------
  /** values: texts to put in the fields, by name (an action the server refused). */
  function setForm(kind, values = {}) {
    form = kind;
    if (kind) { moreOpen = false; syncMore(); }
    clear(formSlot);
    const it = id && store.item(id);
    if (!kind || !it) return;
    const isEdge = !!it.from;
    let f;
    if (kind === 'compare') {
      // A link can rest on several premises: let the person pick which one changes. The default is
      // the latest, which on a contested link is the premise the objection brought out.
      const options = it.type === 'assumption' ? [it.id]
        : (it.assumptions || []).filter((a) => { const n = store.item(a); return n && n.status !== 'superseded'; });
      let assumptionId = options.includes(values.assumption) ? values.assumption : options[options.length - 1];
      const original = () => (assumptionId ? store.item(assumptionId)?.text : null);
      const ta = textarea('replacement', 'What if instead…', original() || '');
      const picker = options.length > 1 ? h('div', { class: 'sec', role: 'radiogroup', 'aria-label': 'Which assumption changes' },
        h('span', { class: 'mono dim' }, 'change which assumption?'),
        options.map((a) => {
          const r = h('input', { type: 'radio', name: 'cmp-assumption', value: a, checked: a === assumptionId, 'data-testid': 'form-assumption' });
          r.addEventListener('change', () => { const prev = original(); assumptionId = a; if (!ta.value.trim() || ta.value === prev) ta.value = original() || ''; });
          return h('label', { class: 'pick sub' }, r, h('span', {}, truncate(store.item(a)?.text || a, 90)));
        })) : null;
      f = formEl('Compare with a changed assumption', [
        picker || (original() ? h('span', { class: 'sub' }, h('span', { class: 'mono dim' }, 'now: '), original()) : h('span', { class: 'mono dim' }, 'The link names no assumption yet. Object to it first, or open Compare from an assumption.')),
        ta,
      ], 'Compare', (v) => o.action('compare', it.id, { replacement: v.replacement, ...(it.from && assumptionId ? { assumption: assumptionId } : {}) }),
      (v) => v.replacement && v.replacement !== original());
    } else if (kind === 'object') {
      f = formEl('I don’t think that follows', [
        textarea('text', 'Why not?'),
        textarea('premise', 'What would have to be true for it to follow? (optional)'),
      ], 'Object', (v) => o.action('object', it.id, { text: v.text, ...(v.premise ? { premise: v.premise } : {}) }), (v) => v.text);
    } else if (kind === 'comment') {
      const ask = h('input', { type: 'checkbox', name: 'ask' });
      f = formEl('Comment', [textarea('text', 'Your comment'), h('label', { class: 'row mono dim' }, ask, 'Ask an agent to reply')],
        'Comment', (v) => o.action('comment', it.id, { text: v.text, ask: ask.checked }), (v) => v.text);
    } else if (kind === 'wildcard') {
      f = formEl('Wildcard', [textarea('text', 'A disruptive event (optional): a recall takes every drill out of circulation…')],
        'Introduce', (v) => o.action('wildcard', it.id, v.text ? { text: v.text } : {}), () => true);
    } else if (kind === 'band') {
      const band = values.band || pendingBand;
      f = formEl(`Move to ${band}`, [textarea('reason', 'Why? (one line, recorded with your name)')], 'Move',
        (v) => o.op({ type: 'move_band', id: it.id, band, reason: v.reason }), () => true);
    } else if (kind === 'edit') {
      const field = isEdge ? 'because' : 'text';
      f = formEl(isEdge ? 'Edit the reason' : 'Edit the claim', [textarea(field, '', it[field] || '')], 'Save',
        (v) => o.op({ type: isEdge ? 'update_edge' : 'update_node', id: it.id, patch: { [field]: v[field] }, baseVersion: it.version }),
        (v) => v[field] && v[field] !== it[field]);
    }
    for (const t of f.querySelectorAll('textarea')) if (typeof values[t.name] === 'string') t.value = values[t.name];
    if (values.ask && f.elements.ask) f.elements.ask.checked = true;
    formSlot.append(f);
    // A form that comes back by itself must not catch what is being typed elsewhere.
    const busy = document.activeElement?.closest?.('input, textarea') && !card.contains(document.activeElement);
    if (!busy) f.querySelector('textarea')?.focus();
  }

  function textarea(name, placeholder, value = '') {
    const t = h('textarea', { name, rows: 2, maxlength: 2000, placeholder, 'aria-label': placeholder || name, 'data-testid': `form-${name}` });
    t.value = value;
    t.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) t.form.requestSubmit(); });
    return t;
  }

  function formEl(title, fields, submitLabel, onSubmit, valid) {
    const f = h('form', { 'data-testid': 'inspector-form' }, h('span', { class: 'mono dim' }, title), fields,
      h('div', { class: 'row' },
        h('button', { type: 'submit', class: 'btn-primary', 'data-testid': 'form-submit' }, submitLabel),
        h('button', { type: 'button', class: 'btn-small', onclick: () => setForm(null) }, 'Cancel')));
    f.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const v = {};
      for (const el of f.querySelectorAll('textarea')) v[el.name] = el.value.trim();
      if (!valid(v)) { f.querySelector('textarea')?.focus(); return; }
      onSubmit(v);
      setForm(null);
    });
    return f;
  }

  return { show, hide, render, get id() { return id; }, el: card, openForm: setForm,
    get typing() { return [...formSlot.querySelectorAll('textarea')].some((t) => t.value.trim()); } };
}
