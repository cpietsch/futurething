// Words that both halves derive from questions and claims: a changed premise put as a question, and the
// method a typed question asks for.

const words = (text) => String(text || '').match(/[\p{L}\p{N}]+/gu) || [];

// Words that stand in most English sentences and in no German, French, Spanish, Italian or Dutch one.
const ENGLISH = /\b(the|and|what|if|should|how|why|which|who|would|could|does|our|every|they|their|with|without|that|from)\b/i;
export const isEnglish = (text) => ENGLISH.test(String(text || ''));

/**
 * "Deposits make borrowing cost more." -> "What if deposits make borrowing cost more?"
 * The first word loses its capital unless it is a name: "NHS", "Main Street", or a word that one of
 * `texts` (the claims on the map) writes with a capital in the middle of a sentence.
 */
export function whatIf(premise, texts = []) {
  // In another language "What if" would stand in front of a sentence it does not fit.
  if (texts.length && texts.filter(isEnglish).length * 5 < texts.length && !isEnglish(premise)) return String(premise || '').trim();
  const clause = String(premise || '').trim().replace(/^what if\s+/i, '').replace(/[.?!\s]+$/, '');
  const [first = '', second = ''] = words(clause);
  const name = first === 'I' || /.\p{Lu}/u.test(first) || /^\p{Lu}/u.test(second) || [...texts].some((t) => words(t).indexOf(first, 1) > 0);
  return `What if ${name ? clause : clause.charAt(0).toLowerCase() + clause.slice(1)}?`;
}

const FIRST = {
  decision: ['should', 'which', 'soll', 'sollen', 'sollte', 'sollten', 'devrait', 'devrions', 'faut', 'debería', 'deberíamos', 'dovremmo', 'moeten'],
  research: ['why', 'warum', 'weshalb', 'wieso', 'pourquoi', 'perché', 'waarom'],
};

/**
 * The method a question asks for by its first word, or null. Only words that leave no doubt: "or" stands
 * in many questions about the future too.
 */
export function guessMethod(text) {
  const first = words(text)[0]?.toLowerCase();
  return Object.keys(FIRST).find((method) => FIRST[method].includes(first)) || null;
}
