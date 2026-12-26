// What the card and the outline say about one item, worked out from the store's records: why it is
// there, what speaks for and against it, what it leads to, who commented on it, and how far an
// agent asked from its card has got. Pure functions, no DOM.
import { isCausal } from '../shared/protocol.js'; // relative: the tests load this file as it is

// verb -> [list, words] on the card of the item the link starts at, then of the one it points to.
const PLACE = {
  may_lead_to: [['leads', ''], ['from', '']],
  affects: [['leads', 'affects'], ['from', 'affected by']],
  requires: [['leads', 'requires'], ['from', 'required by']],
  amplifies: [['leads', 'amplifies'], ['from', 'amplified by']],
  dampens: [['leads', 'dampens'], ['against', 'dampened by']],
  evidence_for: [['leads', 'evidence for'], ['for', '']],
  contradicts: [['leads', 'contradicts'], ['against', '']],
  rests_on: [['rests', ''], ['users', '']],
  varies: [['leads', ''], ['from', 'one answer to']],
  part_of: [['from', 'part of'], ['leads', 'includes']],
  responds_to: [['from', 'responds to'], ['leads', 'answered by']],
  backcasts_to: [['from', 'works back from'], ['leads', 'a step towards it']],
  favours: [['leads', 'favours'], ['for', 'favoured by']],
  tests: [['from', 'tests'], ['leads', 'tested by']],
};

/**
 * The links of one item, sorted by what they mean for it. Each entry: { id, words, edge, because }
 * with id the item at the other end. `edges` are the links drawn on the map.
 * @returns {{ from: object[], rests: object[], for: object[], against: object[], leads: object[], users: object[] }}
 */
export function relations(id, edges) {
  const out = { from: [], rests: [], for: [], against: [], leads: [], users: [] };
  const add = (list, other, words = '', e = null) => {
    if (other === id || out[list].some((r) => r.id === other)) return;
    out[list].push({ id: other, words, edge: e?.id, because: e?.because || '' });
  };
  for (const e of edges) {
    const [here, there] = PLACE[e.verb] || [['leads', ''], ['from', '']];
    if (e.from === id) {
      // Every option answers the question and every criterion belongs to it: no news on their cards.
      if (here[0] !== 'from' || e.to !== 'idea') add(here[0], e.to, here[1], e);
    } else if (e.to === id) {
      add(there[0], e.from, there[1], e);
      if (isCausal(e.verb)) for (const a of e.assumptions || []) add('rests', a);
      for (const s of e.evidence || []) add(e.verb === 'contradicts' ? 'against' : 'for', s);
    }
    if ((e.assumptions || []).includes(id)) add('users', e.to);
  }
  return out;
}

const plain = (s) => String(s || '').toLowerCase().trim();

/**
 * What people wrote about an item. Requests made with its buttons also arrive as their messages
 * ("Expand: the item", "Compare: what if the change"): those repeat the item or the change and are
 * left out, like objections, which the card lists where they belong.
 */
export function commentsOn(it, messages, branches = []) {
  const objections = new Set((it.objections || []).map((ob) => ob.text));
  const own = it.from ? 'this link' : plain(it.text).slice(0, 40);
  const changes = [...branches].map((b) => plain(b.replacement).replace(/^what if\s+/, '').replace(/[.?!\s]+$/, '')).filter(Boolean);
  return messages.filter((m) => {
    if (m.role !== 'person' || !(m.selection || []).includes(it.id) || objections.has(m.text)) return false;
    const text = plain(m.text);
    const button = /^([^:]{3,20}: |show a day in “|how could (we check )?“)/.test(text);
    return !((button && text.includes(own)) || ((button || text.startsWith('what if ')) && changes.some((c) => text.includes(c))));
  });
}

/**
 * How far a request has got: its message comes back with a round, and the agents that answer write
 * their lines in that round.
 * @param {string} clientId
 * @param {object[]} messages
 * @param {(id: string) => object | null} item
 * @returns {{ state: 'sent'|'busy'|'done'|'failed', who?: string, message?: string, items?: number, links?: number }}
 */
export function progressOf(clientId, messages, item) {
  const asked = messages.find((m) => m.role === 'person' && m.clientId === clientId);
  const lines = asked ? messages.filter((m) => m.role === 'agent' && m.round === asked.round) : [];
  if (!lines.length) return { state: 'sent' };
  const last = lines[lines.length - 1];
  const made = new Set(lines.flatMap((m) => m.contributions || []));
  let items = 0, links = 0;
  for (const id of made) { const it = item(id); if (it) { if (it.from) links++; else items++; } }
  const state = lines.some((m) => m.state === 'streaming') ? 'busy' : lines.every((m) => m.state === 'error') ? 'failed' : 'done';
  return { state, who: last.author?.name || 'An agent', message: last.id, items, links };
}

/** The links that left the map together with an item, and can come back with it: their other end is still there. */
export function linksToRestore(id, edges, item) {
  const there = (x) => { const it = item(x); return !!it && it.status !== 'superseded' && it.status !== 'held'; };
  return edges.filter((e) => e.status === 'superseded' && ((e.from === id && there(e.to)) || (e.to === id && there(e.from)))).map((e) => e.id);
}

export const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
