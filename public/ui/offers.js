// What the chat reads out of a message: what its buttons say and do, and which claim a Critic's line
// is about. Kept maps carry the labels of the day they were made ("Compare: borrowing costs more"),
// so those are put as questions here.
import { whatIf } from '/shared/questions.js';

const EARLIER = {
  'Make tangible': (name) => `Show a day in “${name}”`,
  'Pre-mortem': (name) => `How could “${name}” fail?`,
  'Design a test': (name) => `How could we check “${name}”?`,
};

/** One line on what happens after the press, for the kinds that work on the map. */
export const EFFECT = {
  compare: 'Changes one assumption and shows what still holds',
  tangible: 'Adds a person, a scene and an object to the map',
  premortem: 'Adds risks to the map',
  'design-test': 'Adds a quick test to the map',
};

export const KEPT = { original: 'You kept the original', variant: 'You kept the change', both: 'You kept both' };

/**
 * @param {{ kind: string, label: string, params?: object }} a
 * @param {string} premise   the assumption a Compare would change, short enough for a button
 * @param {string[]} [texts] the claims on the map: they tell names from ordinary words
 */
export function offerLabel(a, premise, texts) {
  const label = a.label || '';
  if (a.kind === 'compare' && /^Compare\b/.test(label)) return a.params?.replacement ? whatIf(a.params.replacement, texts) : `Change “${premise}”`;
  const [, verb, name] = label.match(/^(Make tangible|Pre-mortem|Design a test): (.+)$/) || [];
  return verb ? EARLIER[verb](name) : label;
}

const longWords = (text) => new Set(String(text || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 3));

/**
 * "That link assumes …" does not say which link. The Critic's own links do: each runs from a claim to a
 * premise under it. The line repeats one of these premises; the claim above that one is meant.
 * @param {(id: string) => object|null} item  looks up a node or link
 */
export function claimInQuestion(m, item) {
  const said = longWords(m.text);
  let claim = null, most = -1;
  for (const id of m.contributions || []) {
    const link = item(id);
    if (link?.verb !== 'rests_on') continue;
    const shared = [...longWords(item(link.to)?.text)].filter((w) => said.has(w)).length;
    if (shared > most) { most = shared; claim = link.from; }
  }
  return claim;
}
