// Outline: every claim as text, with search, status filters, relationships and sources, so the
// argument can be followed without the 3D view. Includes superseded and held items (marked)
// because nothing is deleted.
import { FAMILIES, VERB_LABEL, AGENTS } from '/shared/protocol.js';
import { methodOf, axisPos, axisLabel, agentOf } from '/shared/methods/index.js';
import { h, clear, typeLabel } from './ui/dom.js';

const FAMILY_TITLE = { premises: 'Premises', context: 'Context', futures: 'Futures', judgement: 'Judgement' };
const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'contested', label: 'Contested' },
  { id: 'preferred', label: 'Preferred' },
  { id: 'superseded', label: 'Superseded' },
];

/** @param {HTMLElement} mapEl  @param {{ store, onSelect(id), onClose(), note(): string }} o  note: why this stands in for the map, or '' */
export function createOutline(mapEl, o) {
  const { store } = o;
  let el = null;
  let lastSeq = -1;
  let lastSel = '';
  let lastMethod = '';
  let query = '';
  let filter = 'all';
  let searchEl = null;
  let bodyEl = null;
  let filterRow = null;
  let countEl = null;

  function open({ focus = true } = {}) {
    if (el) return;
    el = h('section', { class: 'panel outline', 'aria-label': 'Outline', 'data-testid': 'outline', tabindex: '-1' });
    el.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      ev.stopPropagation();
      if (query && searchEl && document.activeElement === searchEl) {
        query = ''; searchEl.value = ''; renderList(); return;
      }
      o.onClose();
    });
    mapEl.append(el);
    lastSeq = -1;
    render();
    if (focus) el.focus({ preventScroll: true });
  }

  function close() { el?.remove(); el = null; searchEl = null; bodyEl = null; filterRow = null; countEl = null; }

  function buildShell(m) {
    clear(el);
    searchEl = h('input', {
      type: 'search',
      class: 'outline-search mono',
      placeholder: 'Filter claims, links or authors…',
      'aria-label': 'Filter outline',
      'data-testid': 'outline-search',
      value: query,
    });
    searchEl.addEventListener('input', () => { query = searchEl.value.trim().toLowerCase(); renderList(); });

    filterRow = h('div', { class: 'outline-filters', role: 'group', 'aria-label': 'Filter by status' });
    for (const f of FILTERS) {
      filterRow.append(h('button', {
        type: 'button',
        class: `ol-filter${filter === f.id ? ' is-active' : ''}`,
        'data-filter': f.id,
        'aria-pressed': String(filter === f.id),
        onclick: () => {
          filter = f.id;
          for (const b of filterRow.querySelectorAll('[data-filter]')) {
            const on = b.dataset.filter === filter;
            b.classList.toggle('is-active', on);
            b.setAttribute('aria-pressed', String(on));
          }
          renderList();
        },
      }, f.label));
    }

    countEl = h('p', { class: 'outline-count' });
    el.append(
      h('div', { class: 'panel-head outline-head' },
        o.note() ? h('p', { class: 'outline-note', 'data-testid': 'outline-note' }, o.note())
          : h('button', { type: 'button', class: 'btn-text panel-back', onclick: () => o.onClose() }, '← Back to the map'),
        h('div', { class: 'panel-title' },
          h('h2', {}, `Outline · ${m.name}`),
          countEl)),
      h('div', { class: 'outline-toolbar' }, searchEl, filterRow));

    bodyEl = h('div', { class: 'panel-body' });
    el.append(bodyEl);
  }

  function render() {
    if (!el) return;
    const s = store.state;
    const sel = s.selection.join();
    const m = methodOf(s.settings);
    if (s.seq === lastSeq && sel === lastSel && m.id === lastMethod && bodyEl) return;
    lastSeq = s.seq; lastSel = sel; lastMethod = m.id;
    if (!bodyEl || !searchEl) buildShell(m);
    else {
      const title = el.querySelector('.panel-title h2');
      if (title) title.textContent = `Outline · ${m.name}`;
    }
    renderList();
  }

  function matches(n, m) {
    if (filter === 'contested' && n.status !== 'contested') return false;
    if (filter === 'preferred' && !(n.prefs || []).length) return false;
    if (filter === 'superseded' && n.status !== 'superseded') return false;
    if (!query) return true;
    const author = n.author?.kind === 'agent' ? (agentOf(n.author.id, m)?.name || AGENTS[n.author.id]?.name || n.author.name) : n.author?.name;
    const hay = [n.text, typeLabel(n.type, m), n.status, author, n.band, n.source?.publisher, n.source?.passage].filter(Boolean).join(' ').toLowerCase();
    return hay.includes(query);
  }

  function renderList() {
    if (!bodyEl) return;
    const s = store.state;
    const m = methodOf(s.settings);
    const scrollTop = bodyEl.scrollTop;
    const nodes = [...s.nodes.values()];
    const visibleCount = nodes.filter((n) => matches(n, m)).length;
    if (countEl) {
      countEl.textContent = query || filter !== 'all'
        ? `${visibleCount} of ${nodes.length} claims · ${s.edges.size} links`
        : `${nodes.length} claims · ${s.edges.size} links`;
    }

    clear(bodyEl);
    const listEl = h('div', { class: 'outline-list' });
    let drawn = 0;
    for (const [family, types] of Object.entries(FAMILIES)) {
      const items = nodes.filter((n) => types.includes(n.type) && n.status !== 'held' && matches(n, m))
        .sort((a, b) => (axisPos(a, s.settings, m) ?? 2) - (axisPos(b, s.settings, m) ?? 2) || (a._seq ?? 0) - (b._seq ?? 0));
      if (!items.length) continue;
      drawn += items.length;
      const heading = m.families?.[family] || FAMILY_TITLE[family];
      listEl.append(h('div', {}, h('h3', {}, `${heading} · ${items.length}`), h('ul', {}, items.map((n) => row(n, m)))));
    }
    const held = nodes.filter((n) => n.status === 'held' && matches(n, m));
    if (held.length) {
      drawn += held.length;
      listEl.append(h('div', {}, h('h3', {}, `Held for review · ${held.length}`), h('ul', {}, held.map((n) => row(n, m)))));
    }
    if (!drawn) {
      listEl.append(h('div', { class: 'outline-empty mono dim' },
        nodes.length ? 'No claims match this filter.' : 'No claims yet. Ask a question in the chat to start.'));
    }
    bodyEl.append(listEl);
    bodyEl.scrollTop = scrollTop;
  }

  function row(n, m) {
    const s = store.state;
    const author = n.author?.kind === 'agent' ? (agentOf(n.author.id, m)?.name || AGENTS[n.author.id]?.name || n.author.name) : n.author?.name;
    const where = axisLabel(n, s.settings, m);
    const meta = [typeLabel(n.type, m), n.status, where, author, n.branch !== 'main' ? 'variant' : null, n.band, n.source ? (n.source.state === 'attached' ? 'source attached' : n.source.state) : null]
      .filter(Boolean).join(' · ');
    const out = [...s.edges.values()].filter((e) => e.from === n.id);
    const isPref = (n.prefs || []).length > 0;
    return h('li', { class: `ol-item ${n.status}${isPref ? ' is-pref' : ''}${s.selection.includes(n.id) ? ' is-sel' : ''}`, 'data-testid': 'outline-item', 'data-id': n.id, 'data-type': n.type },
      h('button', { type: 'button', onclick: () => o.onSelect(n.id), 'aria-pressed': String(s.selection.includes(n.id)) },
        h('span', { class: 'ol-text' }, n.text, isPref ? h('span', { class: 'gold' }, ' ★') : null),
        h('span', { class: `ol-meta mono ${n.status === 'contested' ? 'hot' : 'dim'}` }, meta)),
      out.length || n.source ? h('ul', { class: 'ol-rels' },
        n.source ? h('li', {}, h('span', { class: 'verb' }, 'source '), n.source.publisher || '',
          n.source.passage ? ` — “${n.source.passage}”` : '',
          /^https?:/i.test(n.source.url) ? [' ', h('a', { href: n.source.url, target: '_blank', rel: 'noopener noreferrer', class: 'dim' }, 'link')] : '') : null,
        out.map((e) => h('li', { 'data-testid': 'outline-edge', 'data-id': e.id, class: e.status === 'superseded' ? 'superseded' : '' },
          h('button', { type: 'button', class: 'verb', onclick: () => o.onSelect(e.id), style: 'text-decoration:none' }, VERB_LABEL[e.verb] || e.verb), ' ',
          h('button', { type: 'button', onclick: () => o.onSelect(e.to) }, store.item(e.to)?.text || e.to),
          e.status === 'contested' ? h('span', { class: 'hot mono' }, ' contested') : null,
          e.because ? ` — because ${e.because}` : '',
          (e.assumptions || []).length ? [' · assumes ', ...(e.assumptions).map((a, i) => [i ? '; ' : '', h('button', { type: 'button', onclick: () => o.onSelect(a) }, store.item(a)?.text || a)])] : ''))) : null);
  }

  return { open, close, render, toggle() { el ? close() : open(); }, get isOpen() { return !!el; } };
}
