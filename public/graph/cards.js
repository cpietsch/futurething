// Detail cards: at the closest zoom a node becomes a small card in the label layer. What it says,
// why it follows (the "because" of its main incoming link), what it rests on, where a signal comes
// from, how plausible a scenario is, who disputes or prefers it. Quick actions are routed by the shell.

import { BAND_LABEL, VERB_LABEL, isCausal } from '../../shared/protocol.js';
import { methodOf, typeInfo, preferable } from '../../shared/methods/index.js';
import { isContested, isPreferred, isGhost } from './look.js';
import { truncate } from '../ui/dom.js';

const CAN_EXPAND = new Set([
  'idea', 'assumption', 'signal', 'driver', 'stakeholder', 'consequence', 'uncertainty', 'tension', 'action', 'wildcard',
  'criterion', 'option', 'risk', 'recommendation', 'hypothesis', 'test', 'finding',
]);

/** Which quick actions a card offers for a node. */
export function cardActions(n, settings) {
  const m = methodOf(settings);
  const has = (a) => m.actions.includes(a);
  const acts = [];
  if (CAN_EXPAND.has(n.type)) acts.push(['expand', 'Expand']);
  if (n.type !== 'idea') acts.push(['critique', 'Critique']);
  if (n.type === 'assumption') acts.push(['compare', 'Compare']);
  if (n.type === 'scenario' && has('tangible')) acts.push(['tangible', 'Make tangible']);
  if (n.type === 'option' && has('premortem')) acts.push(['premortem', 'Pre-mortem']);
  if (n.type === 'hypothesis' && has('design-test')) acts.push(['design-test', 'Design a test']);
  if (preferable(m).includes(n.type) || preferable().includes(n.type)) acts.push(['prefer', isPreferred(n) ? 'Preferred' : 'Prefer']);
  return acts;
}

/**
 * The model of one card: plain data, compared by signature so the DOM is rebuilt only on change.
 * ctx: { nodes: Map, edges: Map, places: Map, settings }
 */
export function cardModel(id, ctx) {
  const n = ctx.nodes.get(id);
  if (!n) return null;
  const p = ctx.places.get(id);
  const incoming = [], restsOn = new Set();
  for (const e of ctx.edges.values()) {
    if (e.to === id && e.from !== id) incoming.push(e);
    if (e.from === id && e.verb === 'rests_on') restsOn.add(e.to);
  }
  const main = incoming.find((e) => e.from === p?.parentId && e.because) || incoming.find((e) => isCausal(e.verb) && e.because) || null;
  for (const e of incoming) for (const a of e.assumptions || []) restsOn.add(a);
  const chips = [...restsOn].map((a) => ctx.nodes.get(a)).filter(Boolean).slice(0, 2).map((a) => ({ id: a.id, text: truncate(a.text, 34), hot: isContested(a) }));
  const status = isGhost(n) ? 'proposed' : n.status || 'proposed';
  const typeLabel = typeInfo(n.type, ctx.settings).label.toLowerCase();
  const tag = [typeLabel, n.inferred ? 'inferred' : null, status, n.author?.name].filter(Boolean).join(' · ');
  const m = {
    id, tag, hot: isContested(n), gold: isPreferred(n), text: n.text,
    via: main ? `← ${truncate(ctx.nodes.get(main.from)?.text, 38)} · ${VERB_LABEL[main.verb] || main.verb}` : '',
    because: main ? truncate(main.because, 120) : '',
    chips,
    source: n.type === 'signal' && n.source ? { passage: truncate(n.source.passage || '', 180), publisher: n.source.publisher || '', state: n.source.state || 'unverified' } : null,
    band: n.type === 'scenario' && n.band ? { band: n.band, reason: truncate(n.bandReason || '', 120) } : null,
    objections: n.objections?.length || 0,
    stars: n.prefs?.length || 0,
    actions: cardActions(n, ctx.settings),
  };
  m.sig = JSON.stringify(m);
  return m;
}

/** Fill a card element from its model. */
export function fillCard(el, m) {
  el.textContent = '';
  const add = (tag, cls, text) => { const x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; el.appendChild(x); return x; };
  add('span', 'gx-card-tag' + (m.hot ? ' hot' : m.gold ? ' gold' : ''), m.tag);
  add('span', 'gx-card-text', m.text);
  if (m.via) add('span', 'gx-card-via', m.via);
  if (m.because) add('span', 'gx-card-because', m.because);
  if (m.source) {
    const q = add('span', 'gx-card-source');
    if (m.source.passage) { const t = document.createElement('span'); t.className = 'gx-card-quote'; t.textContent = `“${m.source.passage}”`; q.appendChild(t); }
    const w = document.createElement('span'); w.className = 'gx-card-pub'; w.textContent = [m.source.publisher, m.source.state].filter(Boolean).join(' · '); q.appendChild(w);
  }
  if (m.band) add('span', 'gx-card-band', `${BAND_LABEL[m.band.band] || m.band.band}${m.band.reason ? ' · ' + m.band.reason : ''}`);
  if (m.chips.length) {
    const c = add('span', 'gx-card-chips');
    for (const ch of m.chips) { const s = document.createElement('span'); s.className = 'gx-chip' + (ch.hot ? ' hot' : ''); s.textContent = ch.text; c.appendChild(s); }
  }
  const counts = [m.objections ? `${m.objections} objection${m.objections > 1 ? 's' : ''}` : '', m.stars ? `${m.stars} ★` : ''].filter(Boolean).join(' · ');
  if (counts) add('span', 'gx-card-counts' + (m.objections ? ' hot' : ''), counts);
  if (m.actions.length) {
    const a = add('span', 'gx-card-actions');
    for (const [kind, label] of m.actions) {
      const b = document.createElement('button'); b.type = 'button'; b.dataset.act = kind; b.dataset.id = m.id; b.textContent = label; b.tabIndex = -1;
      a.appendChild(b);
    }
  }
}
