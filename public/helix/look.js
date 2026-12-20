// Visual rules: how a node or edge looks, and which nodes earn a label. Kept apart from the
// renderer so the rules read like the design brief.

import { VERB_LABEL } from '../../shared/protocol.js';
import { typeInfo, preferable } from '../../shared/methods/index.js';
import { rgb, TOKENS } from './geometry.js';

export const C = {
  ink: rgb(TOKENS.ink), soft: rgb(TOKENS.soft), dim: rgb(TOKENS.dim), hot: rgb(TOKENS.hot), gold: rgb(TOKENS.gold), ground: rgb(TOKENS.ground),
};

const SIZE = {
  scenario: 10, option: 8.5, hypothesis: 8.5, recommendation: 8.5, finding: 8.5,
  wildcard: 8, uncertainty: 7, assumption: 7, criterion: 7, driver: 7, risk: 7, test: 7,
  signal: 6.5, consequence: 6.2, stakeholder: 6, tension: 6.5, action: 6.5, persona: 5.5, artefact: 5.5,
};
const ANCHOR_TYPES = new Set(preferable());

export const isAnchorType = (t) => ANCHOR_TYPES.has(t);
export const isGhost = (n) => (n.branch || 'main') !== 'main';
export const isContested = (x) => x.status === 'contested';
export const isPreferred = (n) => Array.isArray(n.prefs) && n.prefs.length > 0;
export const isFaded = (x) => x.status === 'superseded' || x.status === 'held';

/** Radius in world units of an off-strand node's sphere. Deeper rings get smaller. */
export function nodeSize(n, place) {
  const base = SIZE[n.type] || 6;
  if (ANCHOR_TYPES.has(n.type)) return base;
  return place && place.depth >= 2 ? Math.max(3.4, base * 0.72) : base;
}

/** Tag line under a label. Returns { tag, tone }. */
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
    if (st === 'attached') parts.push('source attached'); else if (st === 'checked') parts.push('source checked'); else parts.push('unverified');
  } else if (n.type === 'assumption') {
    parts.push(label); if (n.inferred) parts.push('inferred');
  } else if (n.type !== 'idea') {
    if (isPreferred(n)) { parts.push('preferred'); tone = 'gold'; }
    parts.push(label);
  }
  if (isGhost(n)) { parts.splice(0, parts.length, 'proposed'); }
  if (isContested(n)) { parts.splice(0, parts.length, 'contested'); tone = 'hot'; }
  return { tag: parts.join(' · '), tone };
}

/**
 * Label priority for a node (0: no label unless hovered/selected). Keeps the map calm:
 * the idea, method anchors (scenarios, options, hypotheses), conclusions (recommendations,
 * findings), signals with a passage, contested items, inferred assumptions, comparison items
 * and the claims carried on the strands.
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
  // Inferred premises come after the claims on the strands: live, the Critic adds many, and
  // they would otherwise take every free label slot from the consequences they qualify.
  if (n.type === 'assumption' && n.inferred) return 34;
  if (n.type === 'risk') return 32;
  return 0;
}

/** Edge look: { color, alpha, width, dash, fade } */
export function edgeLook(e, labelled) {
  if (isContested(e)) return { color: C.hot, alpha: 1, width: 1.5, dash: [6, 4], fade: false };
  if (isGhost(e)) return { color: C.ink, alpha: 0.8, width: 0.9, dash: [2, 4], fade: true };
  if (isFaded(e)) return { color: C.ink, alpha: 0.25, width: 0.8, dash: [1, 3], fade: true };
  return { color: C.ink, alpha: labelled ? 0.7 : 0.48, width: 0.9, dash: null, fade: true };
}

export const verbText = (verb) => VERB_LABEL[verb] || verb;
export const VERBS_WITH_LABEL = new Set(['rests_on', 'evidence_for']);
