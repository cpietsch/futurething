// Visual rules for the layered DAG graph view: tokens, semantic node shapes & colours,
// label priority and edge styling. Kept separate from the Three.js renderers.

import { VERB_LABEL, familyOf } from '../../shared/protocol.js';
import { typeInfo, preferable } from '../../shared/methods/index.js';

export const TOKENS = {
  ground: '#0F0D0B',
  surface: '#171411',
  ink: '#F1EADD',
  soft: '#D2CABB',
  dim: '#A39A8C',
  line: '#28231D',
  hot: '#FF6B5E',
  hotText: '#FF8E84',
  gold: '#F2C94C',
  premise: '#D4A86A',
  context: '#7EB6D4',
  claim: '#F1EADD',
};

export function rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export const C = {
  ink: rgb(TOKENS.ink),
  soft: rgb(TOKENS.soft),
  dim: rgb(TOKENS.dim),
  line: rgb(TOKENS.line),
  hot: rgb(TOKENS.hot),
  gold: rgb(TOKENS.gold),
  premise: rgb(TOKENS.premise),
  context: rgb(TOKENS.context),
  claim: rgb(TOKENS.claim),
  ground: rgb(TOKENS.ground),
  surface: rgb(TOKENS.surface),
};

// SDF shape kinds used by public/graph/nodes.js:
//   0: circle (claims, consequences, options, hypotheses, scenarios, actions, wildcards...)
//   1: double-ringed bright disc (root idea)
//   2: diamond (assumptions / premises)
//   3: rounded square (signals, drivers, stakeholders, criteria)
//   4: cluster bubble (hollow circle + dashed outer ring)
const CONTEXT_SQUARES = new Set(['signal', 'driver', 'stakeholder', 'criterion']);
const SIZE = {
  idea: 11,
  scenario: 10, option: 9, hypothesis: 9, recommendation: 9, finding: 9,
  wildcard: 8.5, uncertainty: 8, assumption: 7.5, criterion: 7.5, driver: 7.5,
  risk: 7.5, test: 7.5, signal: 7, consequence: 7, stakeholder: 7,
  tension: 7, action: 7, persona: 6.5, artefact: 6.5,
};
const ANCHOR_TYPES = new Set(preferable());

export const isAnchorType = (t) => ANCHOR_TYPES.has(t);
export const isGhost = (n) => (n?.branch || 'main') !== 'main';
export const isContested = (x) => x?.status === 'contested';
export const isPreferred = (n) => Array.isArray(n?.prefs) && n.prefs.length > 0;
export const isFaded = (x) => x?.status === 'superseded' || x?.status === 'held';

/** SDF shape index for a node. */
export function nodeShape(n) {
  if (!n) return 0;
  if (n.id === 'idea' || n.type === 'idea') return 1;
  if (n.type === 'assumption') return 2;
  if (CONTEXT_SQUARES.has(n.type)) return 3;
  return 0;
}

/** Semantic RGB accent colour for a node. */
export function nodeColor(n) {
  if (!n) return C.claim;
  if (isContested(n)) return C.hot;
  if (isPreferred(n)) return C.gold;
  if (n.id === 'idea' || n.type === 'idea') return C.ink;
  if (n.type === 'assumption') return C.premise;
  if (CONTEXT_SQUARES.has(n.type) || familyOf(n.type) === 'context') return C.context;
  return C.claim;
}

/** World-unit (≈ CSS px at zoom 1) radius of a node glyph. */
export function nodeSize(n, place) {
  const base = SIZE[n?.type] || 7;
  if (n?.id === 'idea' || n?.type === 'idea') return SIZE.idea;
  if (ANCHOR_TYPES.has(n?.type)) return base;
  return place && place.depth >= 2 ? Math.max(5.5, base * 0.85) : base;
}

/** Tag line under a node label. Returns { tag, tone }. */
export function nodeTag(n, method) {
  const parts = [];
  let tone = 'dim';
  const label = typeInfo(n.type, method).label.toLowerCase();
  if (n.type === 'scenario') {
    if (isPreferred(n)) { parts.push('preferred'); tone = 'gold'; }
    if (n.band) parts.push(n.band);
  } else if (n.type === 'signal') {
    parts.push(label);
    const st = n.source?.state;
    if (st === 'attached') parts.push('source attached');
    else if (st === 'checked') parts.push('source checked');
    else parts.push('unverified');
  } else if (n.type === 'assumption') {
    parts.push(label);
    if (n.inferred) parts.push('inferred');
  } else if (n.type !== 'idea') {
    if (isPreferred(n)) { parts.push('preferred'); tone = 'gold'; }
    parts.push(label);
  }
  if (isGhost(n)) { parts.splice(0, parts.length, 'proposed'); }
  if (isContested(n)) { parts.splice(0, parts.length, 'contested'); tone = 'hot'; }
  return { tag: parts.join(' · '), tone };
}

/**
 * Label priority for a node (0: label shown only when hovered/selected or at close zoom).
 */
export function labelPriority(n, place) {
  if (n.id === 'idea' || n.type === 'idea') return 80;
  if (isContested(n)) return 72;
  if (ANCHOR_TYPES.has(n.type)) return isPreferred(n) ? 66 : 62;
  if (n.type === 'recommendation' || n.type === 'finding') return 58;
  if (n.type === 'signal' && n.source?.passage) return 52;
  if (isGhost(n) && n.type === 'assumption') return 48;
  if (n.type === 'uncertainty' || n.type === 'wildcard' || n.type === 'criterion' || n.type === 'test') return 40;
  if (place?.on) return 36;
  if (n.type === 'assumption' && n.inferred) return 34;
  if (n.type === 'risk') return 32;
  return 0;
}

/** Edge look: { color, alpha, width, dash }. */
export function edgeLook(e, highlighted) {
  if (isContested(e)) return { color: C.hot, alpha: 0.95, width: 1.8, dash: [7, 4] };
  if (isGhost(e)) return { color: C.ink, alpha: 0.65, width: 1.1, dash: [3, 4] };
  if (isFaded(e)) return { color: C.dim, alpha: 0.22, width: 1, dash: [2, 4] };
  if (e.verb === 'rests_on') return { color: C.premise, alpha: highlighted ? 0.85 : 0.45, width: 1.1, dash: [4, 4] };
  if (e.verb === 'evidence_for') return { color: C.context, alpha: highlighted ? 0.85 : 0.48, width: 1.1, dash: null };
  if (e.verb === 'contradicts') return { color: C.hot, alpha: highlighted ? 0.9 : 0.55, width: 1.2, dash: [5, 3] };
  return { color: C.soft, alpha: highlighted ? 0.8 : 0.42, width: 1.2, dash: null };
}

export const verbText = (verb) => VERB_LABEL[verb] || verb;
export const VERBS_WITH_LABEL = new Set(['rests_on', 'evidence_for', 'contradicts']);
