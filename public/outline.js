// Outline: every claim as text, with its relationships and sources, so the argument can be followed
// without the 3D view. Includes superseded and held items (marked) because nothing is deleted.
import { FAMILIES, VERB_LABEL, AGENTS } from '/shared/protocol.js';
import { methodOf, axisPos, axisLabel, agentOf } from '/shared/methods/index.js';
import { h, clear, typeLabel } from './ui/dom.js';

const FAMILY_TITLE = { premises: 'Premises', context: 'Context', futures: 'Futures', judgement: 'Judgement' };

/** @param {HTMLElement} mapEl  @param {{ store, onSelect(id), onClose() }} o */
export function createOutline(mapEl, o) {
  const { store } = o;
  let el = null;
  let lastSeq = -1;
  let lastSel = '';
  let lastMethod = '';

  function open() {
    if (el) return;
    el = h('section', { class: 'panel outline', 'aria-label': 'Outline', 'data-testid': 'outline', tabindex: '-1' });
    el.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); o.onClose(); } });
    mapEl.append(el);
    lastSeq = -1;
    render();
    el.focus({ preventScroll: true });
  }
  function close() { el?.remove(); el = null; }

  function render() {
    if (!el) return;
    const s = store.state;
    const sel = s.selection.join();
    const m = methodOf(s.settings);
    if (s.seq === lastSeq && sel === lastSel && m.id === lastMethod && el.childElementCount) return;
    lastSeq = s.seq; lastSel = sel; lastMethod = m.id;
    const scrollTop = el.querySelector('.panel-body')?.scrollTop || 0;
    clear(el);
    const nodes = [...s.nodes.values()];
    el.append(h('div', { class: 'panel-head' },
      h('div', {}, h('span', { class: 'mono dim' }, `Outline · ${m.name}`),
        h('p', { style: 'margin:4px 0 0;color:var(--soft)' }, `${nodes.length} claims · ${s.edges.size} links`)),
      h('button', { type: 'button', class: 'btn-text', onclick: () => o.onClose() }, 'Back to the map')));

    const body = h('div', { class: 'panel-body' });
    const listEl = h('div', { class: 'outline-list' });
    for (const [family, types] of Object.entries(FAMILIES)) {
      const items = nodes.filter((n) => types.includes(n.type) && n.status !== 'held')
        .sort((a, b) => (axisPos(a, s.settings, m) ?? 2) - (axisPos(b, s.settings, m) ?? 2) || (a._seq ?? 0) - (b._seq ?? 0));
      if (!items.length) continue;
      const heading = m.families?.[family] || FAMILY_TITLE[family];
      listEl.append(h('div', {}, h('h3', {}, `${heading} · ${items.length}`), h('ul', {}, items.map((n) => row(n, m)))));
    }
    const held = nodes.filter((n) => n.status === 'held');
    if (held.length) listEl.append(h('div', {}, h('h3', {}, `Held for review · ${held.length}`), h('ul', {}, held.map((n) => row(n, m)))));
    body.append(listEl);
    el.append(body);
    body.scrollTop = scrollTop;
  }

  function row(n, m) {
    const s = store.state;
    const author = n.author?.kind === 'agent' ? (agentOf(n.author.id, m)?.name || AGENTS[n.author.id]?.name || n.author.name) : n.author?.name;
    const where = axisLabel(n, s.settings, m);
    const meta = [typeLabel(n.type, m), n.status, where, author, n.branch !== 'main' ? 'variant' : null, n.band, n.source ? (n.source.state === 'attached' ? 'source attached' : n.source.state) : null]
      .filter(Boolean).join(' · ');
    const out = [...s.edges.values()].filter((e) => e.from === n.id);
    return h('li', { class: `ol-item ${n.status}${s.selection.includes(n.id) ? ' is-sel' : ''}`, 'data-testid': 'outline-item', 'data-id': n.id, 'data-type': n.type },
      h('button', { type: 'button', onclick: () => o.onSelect(n.id), 'aria-pressed': String(s.selection.includes(n.id)) },
        h('span', { class: 'ol-text' }, n.text, (n.prefs || []).length ? h('span', { class: 'gold' }, ' ★') : null),
        h('span', { class: `ol-meta mono ${n.status === 'contested' ? 'hot' : 'dim'}` }, meta)),
      out.length || n.source ? h('ul', { class: 'ol-rels' },
        n.source ? h('li', {}, h('span', { class: 'verb' }, 'source '), n.source.publisher || '',
          n.source.passage ? ` — “${n.source.passage}”` : '',
          n.source.url ? [' ', h('a', { href: n.source.url, target: '_blank', rel: 'noopener noreferrer', class: 'dim' }, 'link')] : '') : null,
        out.map((e) => h('li', { 'data-testid': 'outline-edge', 'data-id': e.id, class: e.status === 'superseded' ? 'superseded' : '' },
          h('button', { type: 'button', class: 'verb', onclick: () => o.onSelect(e.id), style: 'text-decoration:none' }, VERB_LABEL[e.verb] || e.verb), ' ',
          h('button', { type: 'button', onclick: () => o.onSelect(e.to) }, store.item(e.to)?.text || e.to),
          e.status === 'contested' ? h('span', { class: 'hot mono' }, ' contested') : null,
          e.because ? ` — because ${e.because}` : '',
          (e.assumptions || []).length ? [' · assumes ', ...(e.assumptions).map((a, i) => [i ? '; ' : '', h('button', { type: 'button', onclick: () => o.onSelect(a) }, store.item(a)?.text || a)])] : ''))) : null);
  }

  return { open, close, render, toggle() { el ? close() : open(); }, get isOpen() { return !!el; } };
}
