// Compare: the flat view for working. One changed assumption, three groups side by side, the
// regenerated items streaming in, and an explicit choice of which version to keep.
import { VERB_LABEL } from '/shared/protocol.js';
import { h, clear, typeLabel, truncate } from './ui/dom.js';

const GROUPS = [
  { key: 'holds', title: 'Still holds', rule: 'No path to the changed assumption. A missed dependency would show up here, so challenge freely.' },
  { key: 'review', title: 'Needs review', rule: 'Depends on it, but also has another cause.' },
  { key: 'fails', title: 'No longer follows', rule: 'Depends only on the changed assumption.' },
];
const STATE_TEXT = { walking: 'Finding what depends on it…', regenerating: 'Rewriting the affected claims under the change…', ready: 'Ready. Choose what to keep.' };
const KEPT_TEXT = { original: 'You kept the original', variant: 'You kept the change', both: 'You kept both' };

/**
 * @param {HTMLElement} mapEl
 * @param {{ store, onKeep(branch, keep), onClose(), onSelect(id), action(kind, target, params) }} o
 */
export function createCompareView(mapEl, o) {
  const { store } = o;
  let branchId = null;
  let el = null;
  let lastSig = '';
  const openForms = new Map(); // item id -> textarea value, survives re-render
  const seenCards = new Set(); // cards animate only on their first appearance

  function open(id) {
    branchId = id;
    if (!el) {
      el = h('section', { class: 'panel compare', role: 'dialog', 'aria-modal': 'false', 'aria-label': 'Compare', 'data-testid': 'compare-view', tabindex: '-1' });
      el.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); o.onClose(); } });
      mapEl.append(el);
      lastSig = '';
      render();
      el.focus({ preventScroll: true });
    } else render();
  }

  function close() { el?.remove(); el = null; branchId = null; openForms.clear(); seenCards.clear(); }

  function render() {
    if (!el) return;
    const s = store.state;
    const b = s.branches.get(branchId) || {};
    const c0 = s.compares.get(branchId) || { regenerated: [], state: b.groups ? 'ready' : 'walking' };
    const c = { ...c0, groups: c0.groups || b.groups || {} };
    const items = (ids) => (ids || []).map((id) => store.item(id)).filter(Boolean);
    const sig = JSON.stringify([c, b, ...['holds', 'review', 'fails'].flatMap((k) => items(c.groups?.[k]).map((i) => i.version + i.status)),
      items(c.regenerated).map((i) => i.id + i.version)]);
    if (sig === lastSig) return;
    lastSig = sig;
    // remember in-progress text before rebuilding
    for (const t of el.querySelectorAll('textarea[data-for]')) if (openForms.has(t.dataset.for)) openForms.set(t.dataset.for, t.value);
    const scrollTop = el.querySelector('.panel-body')?.scrollTop || 0;
    const at = document.activeElement?.closest?.('textarea[data-for]');
    const cursor = at && el.contains(at) ? { id: at.dataset.for, from: at.selectionStart, to: at.selectionEnd } : null;

    const changedId = c.changed || b.changed;
    const original = store.item(changedId)?.text || 'the original assumption';
    const replacement = c.replacement || b.replacement || '…';
    clear(el);
    el.dataset.state = c.state || 'walking';
    el.append(h('div', { class: 'panel-head compare-head' },
      h('button', { type: 'button', class: 'btn-text panel-back', 'data-testid': 'compare-close', onclick: () => o.onClose() }, '← Back to the map'),
      h('div', { class: 'panel-title' },
        h('h2', {}, 'What changes with this assumption?'),
        h('div', { class: 'cmp-change', 'data-testid': 'compare-change' },
          h('div', { class: 'cmp-diff-row is-from' }, h('span', { class: 'cmp-lbl mono' }, 'was'), h('s', {}, original)),
          h('div', { class: 'cmp-diff-row is-to' }, h('span', { class: 'cmp-lbl mono' }, 'now'), h('span', {}, replacement))),
        h('div', { class: 'cmp-state mono dim', 'data-testid': 'compare-state', 'aria-live': 'polite' },
          b.resolved ? KEPT_TEXT[b.resolved] || `Kept ${b.resolved}` : c.stopped ? 'Stopped before every claim was rewritten' : STATE_TEXT[c.state] || c.state || ''))));

    const body = h('div', { class: 'panel-body' });
    // A group with nothing in it steps back, so the claims get the width.
    const settled = c.state !== 'walking';
    const cols = h('div', { class: 'cmp-cols', style: `--cols:${GROUPS.map((g) => (settled && !items(c.groups?.[g.key]).length ? 'minmax(150px, .4fr)' : 'minmax(0, 1fr)')).join(' ')}` });
    for (const g of GROUPS) {
      const list = items(c.groups?.[g.key]);
      cols.append(h('div', { class: `cmp-col ${g.key}`, 'data-testid': `compare-${g.key}` },
        h('h3', {}, h('span', {}, g.title), h('span', { class: 'dim' }, String(list.length))),
        h('p', { class: 'rule' }, g.rule),
        h('ol', {}, list.length ? list.map((it) => card(it, false, c.pairs)) : h('li', { class: 'mono dim' }, c.state === 'walking' ? '…' : 'Nothing here'))));
    }
    body.append(cols);
    const regen = items(c.regenerated);
    body.append(h('div', { class: 'cmp-col regen', 'data-testid': 'compare-regenerated' },
      h('h3', {}, h('span', {}, `Under “${truncate(replacement, 60)}”`), h('span', { class: 'dim' }, String(regen.length))),
      h('p', { class: 'rule' }, 'Rewritten only for the last two groups. Nothing is replaced until you choose.'),
      h('ol', {},
        regen.length ? regen.map((it) => card(it, true, c.pairs)) : h('li', { class: 'mono dim' }, c.state === 'ready' ? 'No new items' : 'Waiting for the first rewritten claim…'))));
    el.append(body);
    body.scrollTop = scrollTop;

    const done = !!b.resolved;
    const keep = (k) => () => o.onKeep(branchId, k);
    el.append(h('div', { class: 'cmp-foot' },
      h('button', { type: 'button', class: 'btn-primary', disabled: done, 'data-testid': 'keep-both', onclick: keep('both') }, 'Keep both'),
      h('button', { type: 'button', class: 'btn-text', disabled: done, 'data-testid': 'keep-original', onclick: keep('original') }, 'Keep the original'),
      h('button', { type: 'button', class: 'btn-text', disabled: done, 'data-testid': 'keep-variant', onclick: keep('variant') }, 'Keep the change'),
      h('span', { class: 'note mono dim' }, done ? 'Both versions stay in the history.' : 'Nothing is deleted. The other version stays in replay.')));
    const again = cursor && [...body.querySelectorAll('textarea[data-for]')].find((t) => t.dataset.for === cursor.id);
    if (again) { again.focus({ preventScroll: true }); again.setSelectionRange(cursor.from, cursor.to); }
  }

  /** pairs (server extension): original id -> regenerated id, shown as "under the change" / "instead of". */
  function card(it, isNew, pairs = {}) {
    const isEdge = !!it.from;
    const tag = isEdge ? (VERB_LABEL[it.verb] || it.verb) : typeLabel(it.type, store.state.settings);
    const text = isEdge ? `${truncate(store.item(it.from)?.text, 50)} → ${truncate(store.item(it.to)?.text, 50)}` : it.text;
    const formOpen = openForms.has(it.id);
    const enter = !seenCards.has(it.id);
    seenCards.add(it.id);
    const li = h('li', { class: `card${isNew ? ' is-new' : ''}${enter ? ' enter' : ''} ${it.status}`, 'data-testid': 'compare-card', 'data-id': it.id },
      h('span', { class: `tag ${it.status}` }, `${tag} · ${it.status}`),
      h('p', {}, text),
      isEdge && it.because ? h('p', { class: 'because' }, it.because) : null,
      pairText(it.id, isNew, pairs),
      h('div', { class: 'meta' },
        h('button', { type: 'button', onclick: () => o.onSelect(it.id) }, 'Select'),
        h('button', { type: 'button', 'aria-expanded': String(formOpen), onclick: () => { if (formOpen) openForms.delete(it.id); else openForms.set(it.id, ''); lastSig = ''; render(); } }, 'Challenge')));
    if (formOpen) {
      const t = h('textarea', { 'data-for': it.id, rows: 2, maxlength: 2000, placeholder: 'I don’t think that follows, because…', 'aria-label': 'Objection' });
      t.value = openForms.get(it.id) || '';
      li.append(t, h('div', {}, h('button', { type: 'button', class: 'btn-small', onclick: () => {
        if (!t.value.trim()) return t.focus();
        o.action('object', it.id, { text: t.value.trim() });
        openForms.delete(it.id); lastSig = ''; render();
      } }, 'Object')));
    }
    return li;
  }

  function pairText(id, isNew, pairs) {
    const other = isNew ? Object.keys(pairs || {}).find((k) => pairs[k] === id) : pairs?.[id];
    const o2 = other && store.item(other);
    if (!o2) return null;
    return h('p', { class: 'because' }, h('span', { class: 'mono dim' }, isNew ? 'instead of  ' : 'under the change  '), o2.text);
  }

  /** Put a refused objection back into its card. */
  function restore(id, text) {
    const open = [...(el?.querySelectorAll('textarea[data-for]') || [])].find((t) => t.dataset.for === id);
    if (open) open.value = [text, open.value.trim()].filter(Boolean).join(' '); // render() reads it from there
    openForms.set(id, open ? open.value : text);
    lastSig = '';
    render();
  }

  return { open, close, render, restore, get isOpen() { return !!el; }, get branch() { return branchId; } };
}
