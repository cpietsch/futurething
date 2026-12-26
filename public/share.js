// A map to pass on. Where the server keeps nothing (Vercel) a link has to carry the whole map: it
// stands compressed behind the #, which browsers never send to a server. And any map can leave as
// readable text. What comes in through a link may come from anyone, so it is unpacked up to a limit
// and rebuilt field by field (shared/clean.js) before anything else sees it.
import { AGENTS, BANDS, FAMILIES, VERB_LABEL } from '/shared/protocol.js';
import { methodOf, axisPos, axisLabel } from '/shared/methods/index.js';
import { LIMITS, cleanMap } from '/shared/clean.js';
import { typeLabel } from './ui/dom.js';

const VERSION = 'm1'; // of the packed form: #m1=<base64url of deflated JSON>
const MAX_LINK = 500000; // characters

// ---- a link that carries the map --------------------------------------------------------------------

const ONE = new Set(['id', 'from', 'to', 'prompt', 'branch', 'fromBranch', 'replacedBy', 'anchor', 'changed', 'variantAssumption', 'target', 'assumption']);
const MANY = new Set(['assumptions', 'evidence', 'selection', 'contributions', 'holds', 'review', 'fails']);
const LEFT_OUT = new Set(['at', 'resolvedAt', 'checkedAt', 'seq', 'paused', 'muted']); // nothing on the page shows them
const DEFAULTS = { version: 1, branch: 'main', base: 'main', status: 'proposed' }; // cleanMap() puts them back

/** The map as short JSON: ids of one or two characters, no defaults, nothing the page does not show. */
function shorten({ snapshot, messages }) {
  const names = new Map(['idea', 'main', ...Object.keys(AGENTS), ...BANDS].map((x) => [x, x]));
  const name = (id, letter) => { if (id && !names.has(id)) names.set(id, letter + names.size.toString(36)); };
  for (const [letter, list] of [['n', snapshot.nodes], ['e', snapshot.edges], ['b', snapshot.branches], ['m', messages]]) for (const x of list) name(x.id, letter);
  const told = new Set(messages.flatMap((m) => m.contributions)); // the line an item came from is known already
  return JSON.stringify({ snapshot, messages }, function (key, v) {
    if (key === 'id' && this.kind === 'person') name(v, 'p');
    if (LEFT_OUT.has(key) || DEFAULTS[key] === v || (Array.isArray(v) && !v.length)) return undefined;
    if (key === 'prompt' && told.has(this.id)) return undefined;
    if (key === 'retrieved') return v.slice(0, 10);
    return ONE.has(key) ? names.get(v) : MANY.has(key) ? v.map((x) => names.get(x)).filter(Boolean) : v;
  });
}

const through = (bytes, stream) => new Blob([bytes]).stream().pipeThrough(stream);

export const canPack = () => typeof CompressionStream === 'function';

/** Text as `<version>=<base64url of deflated text>`, or null when it is over `most` bytes or too long for a link. */
export async function packText(version, text, most = LIMITS.body) {
  const bytes = new TextEncoder().encode(text);
  const packed = new Uint8Array(await new Response(through(bytes, new CompressionStream('deflate'))).arrayBuffer());
  let raw = '';
  for (let i = 0; i < packed.length; i += 8192) raw += String.fromCharCode(...packed.subarray(i, i + 8192));
  const link = `${version}=${btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
  return bytes.length > most || link.length > MAX_LINK ? null : link;
}

/** The text in such a link, or null when it is cut off, damaged, over `most` bytes or of another version. */
export async function unpackText(version, link, most = LIMITS.body) {
  const code = link.length <= MAX_LINK && link.match(new RegExp(`^${version}=([\\w-]+)`))?.[1]; // a chat app may have added a full stop
  if (!code) return null;
  try {
    const packed = Uint8Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    const reader = through(packed, new DecompressionStream('deflate')).getReader();
    const decoder = new TextDecoder();
    let text = '';
    for (let size = 0; ;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.length;
      if (size > most) { reader.cancel(); return null; } // a small link must not fill the memory
      text += decoder.decode(value, { stream: true });
    }
  } catch { return null; }
}

/** @param {{ snapshot: object, messages: object[] }} map  @returns {Promise<string | null>} what stands behind the #; null when the map is too large for a link */
export const packMap = (map) => packText(VERSION, shorten(cleanMap(map)));

/** The map in a link, or null when the link is cut off, damaged, too large or of another kind. */
export async function unpackMap(link) {
  try { return cleanMap(JSON.parse(await unpackText(VERSION, link))); } catch { return null; }
}

const isLink = (hash) => /^#m\d+=/.test(hash);

/** The packed map in the address, which is cleaned at once: a reload opens the visitor's own copy. */
export function takeLink() {
  // Pasted into a tab that is on this page already, a link only changes the part after the #.
  window.addEventListener('hashchange', () => { if (isLink(location.hash)) location.reload(); });
  const link = isLink(location.hash) ? location.hash.slice(1) : null;
  if (link) history.replaceState(null, '', location.pathname + location.search);
  return link;
}

// ---- the map as text --------------------------------------------------------------------------------

const FAMILY_TITLE = { premises: 'Premises', context: 'Context', futures: 'Futures', judgement: 'Judgement' };
const TOLD_AT_START = new Set(['rests_on', 'part_of', 'responds_to', 'backcasts_to', 'favours', 'tests']); // these say something about the item they start from
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const noStop = (s) => oneLine(s).replace(/[.\s]+$/, '');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Readable Markdown: the question, the items by group, and under each item its links as sentences,
 * with their reasons. Every link stands once.
 * @param {{ settings: object, nodes: object[], edges: object[] }} map  what the map shows (store.liveGraph())
 */
export function mapAsText({ settings, nodes, edges }) {
  const m = methodOf(settings);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const quote = (id) => `“${noStop(byId.get(id)?.text)}”`;
  const why = (e) => (e.because ? ` Why: ${cap(noStop(e.because))}.` : '');
  const assumes = (e) => { const ids = (e.assumptions || []).filter((id) => byId.has(id)); return ids.length ? ` This assumes ${ids.map(quote).join(' and ')}.` : ''; };
  const disputed = (x) => (x.objections || []).map((o) => `Objection${o.by?.name ? ` by ${oneLine(o.by.name)}` : ''}: ${noStop(o.text)}.`);

  const linkLines = (n) => edges.flatMap((e) => {
    const start = TOLD_AT_START.has(e.verb);
    if ((start ? e.from : e.to) !== n.id) return [];
    const says = start ? `${cap(VERB_LABEL[e.verb])} ${quote(e.to)}` : e.verb === 'evidence_for' ? `Evidence: ${quote(e.from)}` : `${quote(e.from)} ${VERB_LABEL[e.verb]} this`;
    return [[`${says}.${why(e)}${assumes(e)}`, ...disputed(e)].join(' ')];
  });
  const item = (n) => {
    const facts = [typeLabel(n.type, m), axisLabel(n, settings, m), n.band, n.status === 'contested' && 'contested', n.prefs?.length && 'preferred',
      n.branch !== 'main' && 'under the change'].filter(Boolean).join(', ');
    const s = n.source;
    return [`- **${oneLine(n.text)}** (${facts})`,
      ...[n.detail && oneLine(n.detail),
        s && `Source: ${[noStop(s.publisher), s.passage && `“${noStop(s.passage)}”`, s.url].filter(Boolean).join(', ')} (${s.state === 'attached' ? 'not checked' : s.state})`,
        ...disputed(n), ...linkLines(n)].filter(Boolean).map((t) => `  - ${t}`)].join('\n');
  };

  const groups = Object.entries(FAMILIES).map(([family, types]) => {
    const items = nodes.filter((n) => n.id !== 'idea' && types.includes(n.type))
      .map((n, i) => ({ n, i, at: axisPos(n, settings, m) ?? 2 })).sort((a, b) => a.at - b.at || a.i - b.i);
    return items.length && `## ${m.families?.[family] || FAMILY_TITLE[family]}\n\n${items.map(({ n }) => item(n)).join('\n')}`;
  });
  const idea = byId.get('idea');
  return [`# ${oneLine(idea?.text)}`, 'Drafted by AI agents with FutureThing. The claims can be wrong: check them before you rely on them.',
    idea && linkLines(idea).map((t) => `- ${t}`).join('\n'), ...groups].filter(Boolean).join('\n\n') + '\n';
}
