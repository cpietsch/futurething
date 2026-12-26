// Outline: the whole map as text, so the argument can be read and followed without the 3D view.
// The question first, then what the map answers, then what that rests on. Each item's links are
// folded; the outline keeps the reader's place when it is closed and opened again. Items removed
// from the map are listed at the end, because nothing is deleted.
import { FAMILIES, VERB_LABEL, AGENTS } from '/shared/protocol.js';
import { methodOf, axisPos, axisLabel, agentOf } from '/shared/methods/index.js';
import { h, typeLabel, itemGlyph, keepFocus } from './ui/dom.js';
import { renew, steady } from './ui/steady.js';
import { count } from './item.js';

const FAMILY_TITLE = { premises: 'Premises', context: 'Context', futures: 'Futures', judgement: 'Judgement' };
const ORDER = ['futures', 'judgement', 'premises', 'context']; // the answers before what they rest on
const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'contested', label: 'Contested' },
  { id: 'preferred', label: 'Preferred' },
  { id: 'removed', label: 'Removed' },
];

/**
 * @param {HTMLElement} mapEl
 * @param {{ store, onSelect(id), onClose(), canRestore(id), onRestore(id), note(): string }} o  note: why this stands in for the map, or ''
 */
export function createOutline(mapEl, o) {
  const { store } = o;
  let el = null;
  let lastSeq = -1;
  let lastSel = '';
  let lastMethod = '';
  let query = '';
  let filter = 'all';
  let bodyEl = null;
  let listEl = null;
  let filterRow = null;
  let countEl = null;
  let titleEl = null;
  let list = null; // keeps what is being read in its place while the list grows
  let place = null, picked = null; // where the reader left off, and the item they left with
  const opened = new Set();             // items whose links are unfolded

  function open({ focus = true } = {}) {
    if (el) return;
    el = h('section', { class: 'panel outline', 'aria-label': 'Outline', 'data-testid': 'outline', tabindex: '-1' });
    // Escape in the search field first clears it.
    el.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape' || !query || !ev.target.matches('.outline-search')) return;
      ev.stopPropagation();
      ev.target.value = query = '';
      narrow();
    });
    buildShell();
    mapEl.append(el);
    draw();
    list = steady(bodyEl, { above: () => [...bodyEl.children].filter((x) => x !== listEl), place });
    list.hold();
    // Another item was picked on the map since: open there.
    const sel = store.state.selection.at(-1);
    if (sel && sel !== picked) rowOf(sel)?.scrollIntoView({ block: 'center' });
    if (focus) el.focus({ preventScroll: true });
  }

  function close() {
    if (!el) return;
    list.end();
    ({ place } = list);
    picked = store.state.selection.at(-1) || null;
    el.remove();
    el = list = bodyEl = listEl = filterRow = countEl = titleEl = null;
  }

  /** The row of an item, or of the item a link starts at. */
  const rowOf = (id) => { const of = store.item(id)?.from || id; return [...listEl.querySelectorAll('[data-testid=outline-item]')].find((li) => li.dataset.id === of); };

  /** Put the keyboard back on the item it left with. */
  function focusItem(id) { (rowOf(id)?.querySelector('button') || el)?.focus({ preventScroll: true }); }

  function buildShell() {
    const search = h('input', {
      type: 'search',
      class: 'outline-search mono',
      placeholder: 'Search the text…',
      'aria-label': 'Search items, reasons and authors',
      'data-testid': 'outline-search',
      value: query,
    });
    search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); narrow(); });

    filterRow = h('div', { class: 'outline-filters', role: 'group', 'aria-label': 'Show' }, FILTERS.map((f) => h('button', {
      type: 'button', class: 'ol-filter', 'data-filter': f.id, onclick: () => { filter = f.id; narrow(); bodyEl.scrollTop = 0; },
    }, f.label)));

    titleEl = h('h2', {});
    countEl = h('div', { class: 'outline-count mono dim', role: 'group', 'aria-label': 'Sections' });
    listEl = h('div', { class: 'outline-list' });
    bodyEl = h('div', { class: 'panel-body' },
      h('div', { class: 'panel-title' }, titleEl, countEl),
      h('div', { class: 'outline-toolbar' }, search, filterRow),
      listEl);
    el.append(h('div', { class: 'panel-bar' }, o.note() ? h('p', { class: 'outline-note', 'data-testid': 'outline-note' }, o.note())
      : h('button', { type: 'button', class: 'btn-text panel-back', onclick: () => o.onClose() }, '← Back to the map')), bodyEl);
  }

  /** After any change of the map. What a person picks shows at once, what agents write a moment later. */
  function render() {
    if (!el) return;
    const s = store.state;
    if (s.selection.join() !== lastSel || methodOf(s.settings).id !== lastMethod) list.change(draw);
    else if (s.seq !== lastSeq) list.soon(draw);
  }
  function draw() {
    const s = store.state, m = methodOf(s.settings);
    lastSeq = s.seq; lastSel = s.selection.join(); lastMethod = m.id;
    titleEl.textContent = `Outline · ${m.name}`;
    renderList();
  }

  /** The reader asked for other rows. */
  function narrow() { renderList(); list.look(); }

  const authorOf = (n, m) => (n.author?.kind === 'agent' ? (agentOf(n.author.id, m)?.name || AGENTS[n.author.id]?.name || n.author.name) : n.author?.id === store.state.you?.id ? 'you' : n.author?.name);

  /** The item itself, or one of its links: a contested link is found with the claim it starts at. */
  function matches(n, links, m) {
    if (filter === 'removed' ? n.status !== 'superseded' : filter !== 'all' && n.status === 'superseded') return false;
    if (filter === 'contested' && n.status !== 'contested' && !links.some((e) => e.status === 'contested')) return false;
    if (filter === 'preferred' && !(n.prefs || []).length) return false;
    if (!query) return true;
    const own = [n.text, typeLabel(n.type, m), n.status, authorOf(n, m), n.band, n.source?.publisher, n.source?.passage].filter(Boolean).join(' ').toLowerCase();
    return own.includes(query) || links.some((e) => linkMatches(e));
  }
  const linkMatches = (e) => (query ? (e.because || '').toLowerCase().includes(query) : filter === 'contested' && e.status === 'contested');

  function renderList() {
    if (!el) return;
    const s = store.state;
    const m = methodOf(s.settings);
    for (const b of filterRow.children) b.setAttribute('aria-pressed', String(b.dataset.filter === filter));

    const linksOf = new Map();
    for (const e of s.edges.values()) if (e.status !== 'superseded') linksOf.set(e.from, [...(linksOf.get(e.from) || []), e]);
    const of = (n) => linksOf.get(n.id) || [];
    const found = [...s.nodes.values()].filter((n) => matches(n, of(n), m))
      .sort((a, b) => (axisPos(a, s.settings, m) ?? 2) - (axisPos(b, s.settings, m) ?? 2) || (a._seq ?? 0) - (b._seq ?? 0));
    const there = (n) => n.status !== 'superseded' && n.status !== 'held';
    const groups = [
      { id: 'question', items: found.filter((n) => n.type === 'idea' && there(n)) },
      ...ORDER.map((f) => ({ id: f, title: m.families?.[f] || FAMILY_TITLE[f], items: found.filter((n) => FAMILIES[f].includes(n.type) && n.type !== 'idea' && there(n)) })),
      { id: 'held', title: 'Held for review', note: 'These arrived after an assumption they rest on had changed.', items: found.filter((n) => n.status === 'held') },
      { id: 'removed', title: 'Removed from the map', items: [...found.filter((n) => n.status === 'superseded'), ...lostLinks()] },
    ].filter((g) => g.items.length);

    const contested = [...s.edges.values()].filter((e) => e.status === 'contested').length;
    const counts = query || filter !== 'all'
      ? [h('span', {}, count(groups.reduce((k, g) => k + g.items.length, 0), 'item')),
        ...(filter === 'contested' && contested ? [h('span', {}, count(contested, 'contested link'))] : [])]
      : groups.filter((g) => g.title).map((g) => h('button', { type: 'button', 'data-section': g.id, 'data-part': g.id, 'data-key': `section:${g.id}`,
        onclick: () => { // offsetTop: where the heading comes to rest, also while it glides
          const head = listEl.querySelector(`#ol-${g.id}`), bar = el.querySelector('.outline-toolbar');
          bodyEl.scrollTop += head.offsetTop - bar.offsetTop - bar.offsetHeight - 14;
          head.focus({ preventScroll: true });
        } },
      `${g.title} ${g.items.length}`));

    const sections = groups.map((g) => h('section', { class: `ol-group is-${g.id}`, 'data-part': g.id },
      g.title ? h('h3', { id: `ol-${g.id}`, tabindex: '-1', 'data-row': g.id }, `${g.title} · ${g.items.length}`) : null,
      g.note ? h('p', { class: 'ol-note', 'data-row': `${g.id}:note` }, g.note) : null,
      h('ul', {}, g.items.map((n) => { const li = n.from ? lostLink(n) : row(n, of(n), m); li.dataset.row = `${g.id}:${n.id}`; return li; }))));
    keepFocus(el, () => { renew(countEl, counts); renew(listEl, groups.length ? sections
      : [h('p', { class: 'outline-empty mono dim' }, !s.nodes.size ? 'Nothing here yet. Ask a question in the chat to start.'
        : query ? 'Nothing matches your search.' : { contested: 'Nobody has objected to anything yet.', preferred: 'Nothing has a star yet.', removed: 'Nothing has been removed.' }[filter])]); });
  }

  function row(n, links, m) {
    const s = store.state;
    const gone = n.status === 'superseded';
    const isPref = (n.prefs || []).length > 0;
    const isSel = s.selection.includes(n.id);
    const meta = [typeLabel(n.type, m), n.status === 'contested' ? 'contested' : null, axisLabel(n, s.settings, m), `by ${authorOf(n, m)}`, n.branch !== 'main' ? 'under the change' : null, n.band,
      n.source ? { attached: 'source attached', checked: 'source checked' }[n.source.state] || 'unverified' : null].filter(Boolean).join(' · ');
    return h('li', { class: `ol-item ${n.status}${isPref ? ' is-pref' : ''}${isSel ? ' is-sel' : ''}`, 'data-testid': 'outline-item', 'data-id': n.id, 'data-type': n.type },
      h('h4', {}, h('button', { type: 'button', 'data-testid': 'outline-open', 'data-key': n.id, onclick: () => o.onSelect(n.id), 'aria-current': isSel ? 'true' : null },
        h('span', { class: 'ol-text' }, n.text, isPref ? h('span', { class: 'gold' }, ' ★') : null))),
      h('p', { class: `ol-meta mono ${n.status === 'contested' ? 'hot' : 'dim'}` }, itemGlyph(n), h('span', {}, meta)),
      gone && o.canRestore(n.id) ? backButton(n.id) : null,
      n.source?.passage || /^https?:/i.test(n.source?.url) ? h('p', { class: 'ol-source' }, n.source.passage ? `“${n.source.passage}” ` : '', n.source.publisher || '',
        /^https?:/i.test(n.source.url) ? [' ', h('a', { href: n.source.url, target: '_blank', rel: 'noopener noreferrer' }, 'open source')] : '') : null,
      links.length && !gone ? linkFold(n, links) : null);
  }

  const backButton = (id) => h('button', { type: 'button', class: 'btn-small ol-back', 'data-testid': 'outline-restore', 'data-key': `restore:${id}`, onclick: () => o.onRestore(id) }, 'Put back on the map');

  /** Links removed on their own; those that left with an item come back with it. */
  const lostLinks = () => (['all', 'removed'].includes(filter) ? [...store.state.edges.values()].filter((e) => o.canRestore(e.id) && store.label(e.id).toLowerCase().includes(query)) : []);
  const lostLink = (e) => h('li', { class: 'ol-item superseded', 'data-testid': 'outline-item', 'data-id': e.id },
    h('h4', {}, h('button', { type: 'button', 'data-testid': 'outline-open', 'data-key': e.id, onclick: () => o.onSelect(e.id) }, h('span', { class: 'ol-text' }, store.label(e.id)))),
    h('p', { class: 'ol-meta mono dim' }, `link · ${VERB_LABEL[e.verb] || e.verb}`), backButton(e.id));

  /** "4 links": what an item leads to, why, and what each step takes for granted. */
  function linkFold(n, links) {
    const contested = links.filter((e) => e.status === 'contested').length;
    const hit = links.some(linkMatches);
    const text = (id) => store.item(id)?.text || id;
    const pick = (id, label, key, props = {}) => h('button', { type: 'button', 'data-key': key, onclick: () => o.onSelect(id), ...props }, label);
    const fold = h('details', { class: 'ol-links', open: opened.has(n.id) || hit },
      h('summary', { class: 'mono', 'data-testid': 'outline-links', 'data-key': `links:${n.id}` }, count(links.length, 'link'), contested ? h('span', { class: 'hot' }, ` · ${contested} contested`) : null),
      h('ul', { class: 'ol-rels' }, links.map((e) => {
        const verb = VERB_LABEL[e.verb] || e.verb;
        return h('li', { 'data-testid': 'outline-edge', 'data-id': e.id, class: store.state.selection.includes(e.id) ? 'is-sel' : '' },
          h('p', {}, pick(e.id, verb, e.id, { class: `verb mono${e.status === 'contested' ? ' hot' : ''}`, 'aria-label': `Open link: ${verb} ${text(e.to)}`, title: 'Open this link', 'aria-current': store.state.selection.includes(e.id) ? 'true' : null }),
            ' ', pick(e.to, text(e.to), `${e.id}:to`), e.status === 'contested' ? h('span', { class: 'mono hot' }, ' contested') : null),
          e.because ? h('p', { class: 'ol-why' }, h('span', { class: 'mono' }, 'because '), h('bdi', {}, e.because)) : null,
          (e.assumptions || []).map((a) => h('p', { class: 'ol-why' }, h('span', { class: 'mono' }, 'assumes '), pick(a, text(a), `${e.id}:${a}`))));
      })));
    // Only what the reader opens is remembered, not what a search opened: "toggle" fires for both.
    fold.firstChild.addEventListener('click', () => { if (fold.open) opened.delete(n.id); else opened.add(n.id); });
    return fold;
  }

  return { open, close, render, focusItem, get isOpen() { return !!el; } };
}
