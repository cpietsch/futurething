// Inspector: a quiet floating card in the map for the selected node or edge. Shows what the item
// claims, what it rests on and who disputes or prefers it, plus the branch controls that fit its type.
import { VERB_LABEL, BANDS, isCausal, AGENTS } from '/shared/protocol.js';
import { methodOf, preferable, axisLabel, agentOf } from '/shared/methods/index.js';
import { h, clear, typeLabel, truncate } from './ui/dom.js';

const CAN_EXPAND = new Set([
  'idea', 'assumption', 'signal', 'driver', 'stakeholder', 'consequence', 'uncertainty', 'tension', 'action', 'wildcard',
  'criterion', 'option', 'risk', 'recommendation', 'hypothesis', 'test', 'finding',
]);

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

  card.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    ev.stopPropagation();
    if (form) { setForm(null); controls.querySelector('button')?.focus(); } else o.onClose();
  });

  function show(nextId) {
    if (nextId !== id) { form = null; clear(formSlot); }
    id = nextId;
    shown = null;
    render();
  }

  function hide() { id = null; shown = null; form = null; card.hidden = true; clear(formSlot); }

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
    const kind = isEdge ? `link · ${VERB_LABEL[it.verb] || it.verb}` : typeLabel(it.type, store.state.settings);
    const preferred = (it.prefs || []).length > 0;
    const status = statusText(it);
    head.append(
      h('span', { class: 'mono' },
        h('span', { class: 'dim' }, kind), ' · ',
        h('span', { class: `tag ${it.status}`, 'data-testid': 'inspector-status' }, status),
        preferred ? h('span', { class: 'tag preferred' }, ' · preferred ★') : null),
      h('button', { type: 'button', class: 'close', 'aria-label': 'Close', onclick: () => o.onClose() }, '×'));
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
      src.url ? h('a', { class: 'link', href: src.url, target: '_blank', rel: 'noopener noreferrer' }, truncate(src.url.replace(/^https?:\/\//, ''), 48)) : null,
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
    const b = (label, fn, testid) => h('button', { type: 'button', class: 'btn-small', 'data-testid': testid || `ctl-${label.toLowerCase().replace(/\W+/g, '-')}`, onclick: fn }, label);
    const act = (kind, params) => () => o.action(kind, it.id, params);
    const mine = (it.prefs || []).some((p) => p.by?.id === store.state.you?.id);
    const list = [];
    if (!isEdge && CAN_EXPAND.has(t)) list.push(b('Expand', act('expand')));
    list.push(b('Critique', act('critique')));
    if (t === 'assumption' || (isEdge && isCausal(it.verb))) list.push(b('Compare', () => setForm('compare')));
    list.push(b('Object', () => setForm('object')));
    list.push(b('Connect', () => o.onConnect(it.id)));
    if (!isEdge && (preferable(m).includes(t) || preferable().includes(t))) {
      list.push(b(mine ? 'Unprefer ★' : 'Prefer ★', () => o.op({ type: 'prefer', id: it.id, on: !mine }), 'ctl-prefer'));
    }
    if (t === 'scenario') {
      if (has('tangible')) list.push(b('Make tangible', act('tangible')));
      if (has('backcast')) list.push(b('Backcast', act('backcast')));
      if (has('wildcard')) list.push(b('Wildcard', () => setForm('wildcard')));
    }
    if (t === 'idea' && has('scenarios')) list.push(b('Scenarios', () => o.action('scenarios', undefined, { method: 'matrix' }), 'ctl-scenarios'));
    if (t === 'option' && has('premortem')) list.push(b('Pre-mortem', act('premortem'), 'ctl-premortem'));
    if (t === 'idea' && has('options')) list.push(b('Options', () => o.action('options'), 'ctl-options'));
    if ((t === 'idea' || t === 'option' || t === 'criterion') && has('weigh')) list.push(b('Weigh', () => o.action('weigh'), 'ctl-weigh'));
    if ((t === 'idea' || t === 'option' || t === 'criterion') && has('recommend')) list.push(b('Recommend', () => o.action('recommend'), 'ctl-recommend'));
    if (t === 'hypothesis' && has('design-test')) list.push(b('Design a test', act('design-test'), 'ctl-design-test'));
    if (t === 'idea' && has('hypotheses')) list.push(b('Hypotheses', () => o.action('hypotheses'), 'ctl-hypotheses'));
    if ((t === 'idea' || t === 'hypothesis' || t === 'signal') && has('synthesise')) list.push(b('Synthesise', () => o.action('synthesise'), 'ctl-synthesise'));
    if (t === 'assumption' && it.inferred) {
      list.push(b('Confirm', () => o.op({ type: 'update_node', id: it.id, patch: { inferred: false, status: 'accepted' }, baseVersion: it.version })));
      list.push(b('Dismiss', () => o.op({ type: 'supersede', id: it.id, kind: 'node' })));
    }
    if (it.source && it.source.state === 'attached') {
      list.push(b('Mark checked', () => o.op({ type: 'update_node', id: it.id, patch: { source: { ...it.source, state: 'checked' } }, baseVersion: it.version })));
    }
    list.push(b('Comment', () => setForm('comment')));
    list.push(b('Edit', () => setForm('edit')));
    if (it.id !== 'idea') list.push(b('Collapse', () => o.op({ type: 'supersede', id: it.id, kind: isEdge ? 'edge' : 'node' })));
    list.push(b('Show on map', () => o.onFrame(it.id)));
    list.push(b('Show in chat', () => o.onShowInChat(it.id)));
    controls.append(...list);
    if (t === 'scenario') {
      const sel = h('select', { 'aria-label': 'Plausibility band', 'data-testid': 'band-select' },
        BANDS.map((band) => h('option', { value: band, selected: band === it.band }, band)));
      sel.addEventListener('change', () => { pendingBand = sel.value; setForm('band'); });
      controls.append(h('label', { class: 'row mono dim', style: 'width:100%;padding:6px 0' }, 'Band ', sel));
    }
  }

  // ---- inline forms -------------------------------------------------------------------------------
  function setForm(kind) {
    form = kind;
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
      let assumptionId = options[options.length - 1];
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
      const band = pendingBand;
      f = formEl(`Move to ${band}`, [textarea('reason', 'Why? (one line, recorded with your name)')], 'Move',
        (v) => o.op({ type: 'move_band', id: it.id, band, reason: v.reason }), () => true);
    } else if (kind === 'edit') {
      const field = isEdge ? 'because' : 'text';
      f = formEl(isEdge ? 'Edit the reason' : 'Edit the claim', [textarea(field, '', it[field] || '')], 'Save',
        (v) => o.op({ type: isEdge ? 'update_edge' : 'update_node', id: it.id, patch: { [field]: v[field] }, baseVersion: it.version }),
        (v) => v[field] && v[field] !== it[field]);
    }
    formSlot.append(f);
    f.querySelector('textarea')?.focus();
  }

  function textarea(name, placeholder, value = '') {
    const t = h('textarea', { name, rows: 2, placeholder, 'aria-label': placeholder || name, 'data-testid': `form-${name}` });
    t.value = value;
    t.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) t.form.requestSubmit(); });
    return t;
  }

  function formEl(title, fields, submitLabel, onSubmit, valid) {
    const f = h('form', { 'data-testid': 'inspector-form' }, h('span', { class: 'mono dim' }, title), fields,
      h('div', { class: 'row' },
        h('button', { type: 'submit', class: 'btn-primary', style: 'min-height:36px;padding:0 18px', 'data-testid': 'form-submit' }, submitLabel),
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

  return { show, hide, render, get id() { return id; }, el: card, openForm: setForm };
}
