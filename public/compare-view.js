// Compare: one assumption changed, and the answer to "what then?" first: what no longer follows,
// what is written instead, what needs review. What still holds is one line until it is opened.
// The whole view scrolls as one page; the choice of what to keep stays in view below it.
import { VERB_LABEL } from '/shared/protocol.js';
import { h, clear, typeLabel, truncate, keepFocus } from './ui/dom.js';
import { renew, steady } from './ui/steady.js';
import { count } from './item.js';

const GROUPS = {
  fails: { title: 'No longer follows', rule: 'Depends only on what you changed.' },
  review: { title: 'Needs review', rule: 'Depends on what you changed, but has other support too.' },
  holds: { title: 'Still holds', rule: 'Nothing on the map links these to the change. If one of them should be affected, object to it.' },
};
const KEEP = {
  both: { label: 'Keep both', short: 'Both', title: 'Both versions stay on the map', kept: 'kept both versions' },
  original: { label: 'Keep the original', short: 'The original', title: 'Take the change off the map again', kept: 'kept the original' },
  variant: { label: 'Keep the change', short: 'The change', title: 'What no longer follows leaves the map, the new claims take its place', kept: 'kept the change' },
};

/**
 * @param {HTMLElement} mapEl
 * @param {{ store, onKeep(branch, keep), onClose(), onSelect(id), action(kind, target, params) }} o
 */
export function createCompareView(mapEl, o) {
  const { store } = o;
  let branchId = null;
  let el = null;
  let body = null;
  let foot = null;
  let state = null;
  let list = null; // keeps what is being read in its place while claims arrive
  let lastSig = '';
  let holdsOpen = false;
  const openForms = new Map(); // item id -> textarea value, survives re-render

  function open(id) {
    if (el && branchId === id) return render(); // every message about it opens it
    if (!el) {
      body = h('div', { class: 'panel-body' });
      foot = h('div', { class: 'cmp-foot' });
      state = h('p', { class: 'cmp-state mono dim', role: 'status', 'data-testid': 'compare-state' });
      el = h('section', { class: 'panel compare', role: 'dialog', 'aria-modal': 'false', 'aria-label': 'Compare', 'data-testid': 'compare-view', tabindex: '-1' },
        h('div', { class: 'panel-bar' }, h('button', { type: 'button', class: 'btn-text panel-back', 'data-testid': 'compare-close', onclick: () => o.onClose() }, '← Back to the map')),
        body, foot);
      mapEl.append(el);
      el.focus({ preventScroll: true });
    } else list.end();
    branchId = id;
    lastSig = '';
    holdsOpen = false;
    draw();
    body.scrollTop = 0;
    list = steady(body, { above: () => [...body.children].filter((x) => !x.dataset.part) });
  }

  function close() { list?.end(); el?.remove(); el = body = foot = state = list = null; branchId = null; openForms.clear(); }

  /** The comparison as it stands: the last message about it, or after a reload what the map still knows. */
  function current() {
    const s = store.state;
    const b = s.branches.get(branchId) || {};
    const c = s.compares.get(branchId) || { state: b.groups ? 'ready' : 'walking' };
    const rewritten = c.regenerated || [...s.nodes.values()].filter((n) => (n.branch === branchId || n.fromBranch === branchId) && n.id !== b.variantAssumption).map((n) => n.id);
    return { b, state: c.state, stopped: !!c.stopped, pairs: c.pairs || b.pairs || {}, changed: c.changed || b.changed, replacement: c.replacement || b.replacement || '…',
      groups: c.groups || b.groups || {}, rewritten };
  }

  /** "2 of 31 claims no longer follow and 1 needs review." */
  function answer({ fails, review }, all, settled) {
    if (!settled) return 'Finding what depends on it…';
    const of = (k) => (k === all ? count(k, 'claim') : `${k} of ${count(all, 'claim')}`);
    const parts = [fails && `${of(fails)} no longer ${fails === 1 ? 'follows' : 'follow'}`,
      review && `${fails ? review : of(review)} ${review === 1 ? 'needs' : 'need'} review`].filter(Boolean);
    return parts.length ? `If this changes, ${parts.join(' and ')}.` : 'If this changes, everything else still holds.';
  }

  /** After any change of the map: agents may be writing. */
  function render() { if (el) list.soon(draw); }
  /** Something the reader did here. */
  function redraw() { lastSig = ''; list.change(draw); }

  function draw() {
    const c = current();
    const { b } = c;
    const items = (ids) => (ids || []).map((id) => store.item(id)).filter(Boolean);
    const groups = { fails: items(c.groups.fails), review: items(c.groups.review), holds: items(c.groups.holds) };
    const rewritten = items(c.rewritten);
    const original = store.item(c.changed)?.text || 'the original assumption';
    const sig = JSON.stringify([c, original, ...[...Object.values(groups), rewritten].map((list) => list.map((i) => `${i.id}${i.version}${i.status}`))]);
    if (sig === lastSig) return;
    lastSig = sig;
    // remember in-progress text before rebuilding
    for (const t of el.querySelectorAll('textarea[data-for]')) if (openForms.has(t.dataset.for)) openForms.set(t.dataset.for, t.value);
    const at = document.activeElement?.closest?.('textarea[data-for]');
    const cursor = at && el.contains(at) ? [at.selectionStart, at.selectionEnd] : null;
    const settled = c.state !== 'walking';
    const n = { fails: groups.fails.length, review: groups.review.length };
    const working = !b.resolved && !c.stopped && c.state === 'regenerating' ? 'Rewriting the claims under the change…' : c.stopped && !b.resolved ? 'Stopped before every claim was rewritten.' : '';

    el.dataset.state = c.state || 'walking';
    if (state.textContent !== working) state.textContent = working;
    keepFocus(el, () => {
      const affected = n.fails + n.review > 0;
      renew(body, [
        h('div', { class: 'panel-title' },
          h('h2', { 'data-testid': 'compare-answer' }, answer(n, n.fails + n.review + groups.holds.length, settled)),
          h('div', { class: 'cmp-change', 'data-testid': 'compare-change' },
            h('div', { class: 'cmp-diff-row is-from' }, h('span', { class: 'cmp-lbl mono' }, 'was'), h('span', {}, original)),
            h('div', { class: 'cmp-diff-row is-to' }, h('span', { class: 'cmp-lbl mono' }, 'now'), h('span', {}, c.replacement)))),
        state,
        h('div', { class: `cmp-cols${affected ? '' : ' is-calm'}`, 'data-part': 'groups' },
          group('fails', groups.fails, settled),
          affected || rewritten.length ? h('div', { class: 'cmp-col regen', 'data-testid': 'compare-regenerated', 'data-part': 'regen' },
            heading('What follows instead', rewritten.length, 'regen'),
            h('p', { class: 'rule', 'data-row': 'regen:rule' }, b.resolved ? 'Written for the change.' : 'Written for the change. Nothing is replaced until you choose.'),
            h('ol', {}, rewritten.length ? rewritten.map((it) => card('regen', it, c.pairs)) : h('li', { class: 'mono dim' }, c.state === 'ready' ? 'No new claims.' : 'Waiting for the first new claim…'))) : null,
          group('review', groups.review, settled),
          held(groups.holds, settled)),
      ]);
      renderFoot(b, c.state === 'ready'); // on Vercel a claim written later would not know of the choice
    });
    if (cursor && document.activeElement?.dataset.for) document.activeElement.setSelectionRange(...cursor);
  }

  const heading = (title, k, row) => h('h3', { 'data-row': row }, h('span', {}, title), h('span', { class: 'dim' }, String(k)));

  function group(key, list, settled) {
    return h('div', { class: `cmp-col ${key}${settled && !list.length ? ' is-empty' : ''}`, 'data-testid': `compare-${key}`, 'data-part': key },
      heading(GROUPS[key].title, list.length, key),
      list.length ? h('p', { class: 'rule', 'data-row': `${key}:rule` }, GROUPS[key].rule) : null,
      list.length ? h('ol', {}, list.map((it) => card(key, it))) : settled ? null : h('p', { class: 'mono dim' }, '…'));
  }

  /** What did not change is the longest list and the least news. */
  function held(list, settled) {
    const fold = h('details', { class: 'cmp-col holds', 'data-testid': 'compare-holds', 'data-part': 'holds', open: holdsOpen },
      h('summary', { 'data-key': 'holds', 'data-row': 'holds' }, heading(GROUPS.holds.title, list.length)),
      h('p', { class: 'rule', 'data-row': 'holds:rule' }, GROUPS.holds.rule),
      h('ol', {}, list.map((it) => card('holds', it))));
    fold.hidden = !settled;
    fold.addEventListener('toggle', () => { holdsOpen = fold.open; });
    return fold;
  }

  function renderFoot(b, settled) {
    clear(foot);
    if (b.resolved) {
      const by = b.resolvedBy && b.resolvedBy.id !== store.state.you?.id ? b.resolvedBy.name : 'You';
      const rest = b.resolved === 'both' ? 'Both are on the map.' : `Nothing is deleted: the ${b.resolved === 'original' ? 'change' : 'original'} is in Outline, under Removed.`;
      foot.append(h('p', { class: 'cmp-kept', 'data-testid': 'compare-kept', 'data-key': 'kept', tabindex: '-1' }, `${by} ${KEEP[b.resolved]?.kept || 'chose'}. `, h('span', { class: 'dim' }, rest)));
      return;
    }
    foot.append(h('span', { class: 'cmp-keep-lbl mono dim', 'aria-hidden': 'true' }, 'Keep'),
      ...Object.entries(KEEP).map(([keep, k]) => h('button', { type: 'button', class: keep === 'both' ? 'btn-primary' : 'btn-text', disabled: !settled, title: k.title, 'aria-label': k.label,
        'data-testid': `keep-${keep}`, 'data-key': 'kept', onclick: () => o.onKeep(branchId, keep) }, h('span', { class: 'long' }, k.label), h('span', { class: 'short' }, k.short))),
      h('p', { class: 'note mono dim' }, 'Nothing is deleted, whatever you choose.'));
  }

  /** pairs: original id -> the claim written in its place. */
  function card(group, it, pairs = {}) {
    const isEdge = !!it.from;
    const tag = [isEdge ? (VERB_LABEL[it.verb] || it.verb) : typeLabel(it.type, store.state.settings), it.status === 'contested' ? 'contested' : null].filter(Boolean).join(' · ');
    const text = isEdge ? `${truncate(store.item(it.from)?.text, 50)} → ${truncate(store.item(it.to)?.text, 50)}` : it.text;
    const instead = store.item(Object.keys(pairs).find((k) => pairs[k] === it.id));
    const formOpen = openForms.has(it.id);
    const toggle = () => {
      if (formOpen) openForms.delete(it.id); else openForms.set(it.id, '');
      redraw();
      if (!formOpen) el.querySelector(`textarea[data-for="${it.id}"]`)?.focus();
    };
    const li = h('li', { class: `card${group === 'regen' ? ' is-new' : ''} ${it.status}`, 'data-testid': 'compare-card', 'data-id': it.id, 'data-row': `${group}:${it.id}` },
      h('span', { class: `tag ${it.status}` }, tag),
      h('p', {}, text),
      isEdge && it.because ? h('p', { class: 'because' }, it.because) : null,
      instead ? h('p', { class: 'because' }, h('span', { class: 'mono dim' }, 'instead of '), h('bdi', {}, instead.text)) : null,
      h('div', { class: 'meta' },
        h('button', { type: 'button', 'data-key': `show:${it.id}`, onclick: () => o.onSelect(it.id) }, 'Show on map'),
        h('button', { type: 'button', 'data-key': `object:${it.id}`, 'aria-expanded': String(formOpen), onclick: toggle }, 'Object')));
    if (formOpen) {
      const t = h('textarea', { 'data-for': it.id, 'data-key': `text:${it.id}`, rows: 2, maxlength: 2000, placeholder: 'I don’t think that follows, because…', 'aria-label': 'Say why you disagree' });
      t.value = openForms.get(it.id) || '';
      li.append(t, h('div', {}, h('button', { type: 'button', class: 'btn-small', onclick: () => {
        if (!t.value.trim()) return t.focus();
        o.action('object', it.id, { text: t.value.trim() });
        toggle();
        el.querySelector(`[data-key="object:${it.id}"]`)?.focus({ preventScroll: true });
      } }, 'Send')));
    }
    return li;
  }

  /** Put a refused objection back into its card. */
  function restore(id, text) {
    const open = [...(el?.querySelectorAll('textarea[data-for]') || [])].find((t) => t.dataset.for === id);
    if (open) open.value = [text, open.value.trim()].filter(Boolean).join(' '); // render() reads it from there
    openForms.set(id, open ? open.value : text);
    if (el) redraw();
  }

  return { open, close, render, restore, get isOpen() { return !!el; }, get branch() { return branchId; } };
}
