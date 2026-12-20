// Topic extraction for the mock LLM: turns any seed ("What if…?", "Should we…?", "Why do…?") into a
// few phrases the mock's templates can use, plus a small lexicon for the field it seems to be about
// (people, providers, publishers, a metric). Deterministic and dependency-free. It only has to be
// good enough for plausible, clearly generic mock items; the real models read the seed themselves.

// Publishers are generic descriptions on purpose: mock evidence must never look like a real
// organisation's words. persona/artefact feed the futures Narrator; drivers the Scout.
const FIELDS = [
  { id: 'health', re: /\b(health|hospital|patient|clinic|gp|doctor|nurse|care|medic\w*|disease|mental|therap\w*|vaccin\w*|drug|surgery|appointment)s?\b/gi,
    people: ['patients with long-term conditions', 'night-shift nurses', 'carers of older relatives'], providers: 'clinics', unit: 'clinic',
    publishers: ['National health service', 'University hospital trust'], metric: 'missed appointments',
    drivers: ['Staff shortages in primary care', 'Low trust in remote care among older patients'],
    persona: ['Amira, 58, needs a repeat prescription before a weekend shift', 'Amira finishes a night shift at seven and has twenty minutes before she must sleep. The slot offered is at nine. She tries the evening instead and the queue is full.'],
    artefact: ['Appointment reminder 3/12', 'Your appointment · Tuesday 07:40 · Please be somewhere quiet and private · Reply 1 to confirm, 2 to cancel'] },
  { id: 'education', re: /\b(school|student|teacher|pupil|universit\w*|college|course|learn\w*|class|exam|grade|homework|education|curricul\w*|lecture)s?\b/gi,
    people: ['first-year students', 'teachers in their first five years', 'parents who work shifts'], providers: 'schools', unit: 'class',
    publishers: ['National education ministry', 'School inspectorate'], metric: 'attendance',
    drivers: ['Pressure on teacher workload', 'Exam results still decide university places'],
    persona: ['Leo, 15, needs to show his project work before the deadline', 'Leo finishes his project on Sunday night. The upload closes at six. His laptop is shared with two sisters and the family has one charger.'],
    artefact: ['Term report, page 2', 'Portfolio entry 4 of 6 · Status: awaiting evidence · Teacher comment due Friday · Late entries are reviewed next term'] },
  { id: 'cities', re: /\b(city|cities|street|neighbou?rhood|urban|car|bike|cycl\w*|transit|bus|tram|parking|housing|district|town|centre|center|pedestrian)s?\b/gi,
    people: ['residents without a car', 'small shop owners', 'older residents'], providers: 'city departments', unit: 'district',
    publishers: ['City transport authority', 'Metropolitan planning office'], metric: 'journey times',
    drivers: ['Rising cost of space in dense areas', 'Shops depend on customers who arrive by car'],
    persona: ['Joan, 71, needs to get her shopping home on Saturday', 'Joan does one big shop a week. The nearest stop is now a ten-minute walk from the market. Her trolley does not fit the new bus.'],
    artefact: ['Delivery permit, zone B', 'Zone B · Deliveries 06:00–10:00 only · Permit holder: market stall 12 · Fine for late unloading: 60'] },
  { id: 'climate', re: /\b(climate|carbon|emission|energy|heat pump|solar|flood\w*|sea.level|weather|net.zero|offset|electric\w*|retrofit|coast\w*|drought)s?\b/gi,
    people: ['households in older homes', 'renters who cannot retrofit', 'farmers on low margins'], providers: 'energy suppliers', unit: 'region',
    publishers: ['National energy agency', 'Regional environment agency'], metric: 'energy bills',
    drivers: ['Tightening emissions targets', 'Upfront costs most households cannot cover'],
    persona: ['Tomasz, 44, rents a flat and wants a warmer winter', 'Tomasz asks his landlord about the upgrade. The landlord says next year. The flat is cold by November and the bill arrives early.'],
    artefact: ['Energy bill, January', 'Account 2207 · Usage up 18% on last year · Upgrade grant: owner applications only · Pay by the 15th'] },
  { id: 'work', re: /\b(work\w*|job|employ\w*|staff|team|office|four.day|remote|salar\w*|wage|hiring|career|union|shift|manager|colleague)s?\b/gi,
    people: ['part-time staff', 'managers of small teams', 'new hires in their first year'], providers: 'employers', unit: 'team',
    publishers: ['National statistics office', 'Employers’ association'], metric: 'staff turnover',
    drivers: ['Competition for skilled staff', 'Customers still expect cover five days a week'],
    persona: ['Priya, 33, part-time, needs Friday cover for a client call', 'Priya works Monday to Wednesday. The client moves the call to Friday. Nobody on the rota knows the account well enough to take it.'],
    artefact: ['Team rota, week 14', 'Mon–Thu: full team · Fri: on call (one person) · Swaps must be agreed by Wednesday noon'] },
  { id: 'technology', re: /\b(ai|app|software|digital|data|platform|robot\w*|automat\w*|algorithm\w*|online|internet|phone|agent|web|device|tech\w*)s?\b/gi,
    people: ['people with little digital confidence', 'small developers', 'support staff'], providers: 'platform companies', unit: 'product team',
    publishers: ['Consumer technology survey', 'Digital regulator'], metric: 'monthly active users',
    drivers: ['Falling cost of automation', 'Low trust in automated decisions'],
    persona: ['Marta, 66, needs to change a booking without an app', 'Marta calls the number on the letter. The menu sends her to the website. The website sends her to the app.'],
    artefact: ['Automated notice', 'We could not verify your request · Try again in the app · Reference 88-41 · This message was generated automatically'] },
  { id: 'money', re: /\b(bank|money|pay\w*|price|tax|budget|cost|fund\w*|loan|invest\w*|insur\w*|pension|rent|subsid\w*)s?\b/gi,
    people: ['households on low incomes', 'small business owners', 'pensioners'], providers: 'banks', unit: 'branch',
    publishers: ['Central bank', 'Consumer finance survey'], metric: 'arrears',
    drivers: ['Squeezed household budgets', 'Distrust of new financial products'],
    persona: ['Ken, 52, runs a corner shop and pays suppliers weekly', 'Ken checks his balance on Monday. The new fee came out on Sunday. He moves a supplier payment to Thursday.'],
    artefact: ['Account statement, March', 'Opening balance 1,240 · New service fee 12.50 · Questions? Visit your branch · Branch hours have changed'] },
  { id: 'food', re: /\b(food|farm\w*|crop|meal|restaurant|grocer\w*|diet|agricultur\w*|fish\w*|kitchen|supermarket)s?\b/gi,
    people: ['small farmers', 'families on tight food budgets', 'kitchen staff'], providers: 'retailers', unit: 'store',
    publishers: ['National food agency', 'Retail industry body'], metric: 'food waste',
    drivers: ['Volatile food prices', 'Shoppers choose on price first'],
    persona: ['Sol, 29, feeds a family of four on a fixed weekly budget', 'Sol plans meals on Sunday. The cheaper range has moved to the top shelf and the offer ends today. He buys less fruit.'],
    artefact: ['Shelf label', 'Price per kg 3.20 · Origin: regional · Offer ends Sunday · Loyalty price for members only'] },
];
const GENERIC = {
  id: 'general', people: ['the people affected first', 'those who run it day to day', 'people who opt out'], providers: 'organisations', unit: 'site',
  publishers: ['National statistics office', 'Independent research institute'], metric: 'take-up',
  drivers: ['Tighter public and private budgets', 'Habits that are slow to change'],
  persona: ['Jonas, 41, works nights and needs it on a weekday morning', 'Jonas finishes at seven and finds it opens at nine. He waits, then gives up and finds another way.'],
  artefact: ['Opening-hours notice', 'Open Tue–Sat 9:00–17:00 · Requests through the website · Questions? Ask at the front desk'],
};

const IRREGULAR = {
  had: 'having', made: 'making', ran: 'running', built: 'building', became: 'becoming', gave: 'giving', taught: 'teaching',
  let: 'letting', put: 'putting', cut: 'cutting', set: 'setting', got: 'getting', took: 'taking', sold: 'selling', bought: 'buying',
  chose: 'choosing', paid: 'paying', went: 'going', kept: 'keeping', left: 'leaving', brought: 'bringing', grew: 'growing',
  shut: 'shutting', spent: 'spending', lost: 'losing', won: 'winning', began: 'beginning', drove: 'driving', wrote: 'writing',
  lent: 'lending', sent: 'sending', held: 'holding', met: 'meeting', found: 'finding', told: 'telling', fell: 'falling', rose: 'rising',
  stood: 'standing', taught: 'teaching', thought: 'thinking', sought: 'seeking', wore: 'wearing', rode: 'riding', ate: 'eating',
};
const NOMINAL = {
  banned: 'a ban on', taxed: 'a tax on', required: 'a requirement for', replaced: 'the replacement of', automated: 'the automation of',
  closed: 'the closure of', privatised: 'the privatisation of', nationalised: 'the nationalisation of', subsidised: 'subsidies for',
  allowed: 'permission for', abolished: 'the abolition of', rationed: 'rationing of', licensed: 'licensing of', regulated: 'regulation of',
};
const HAVE = /^(had|has|have|got|owned|offered|kept|shared|opened|hosted|gained|lost)$/i;
const BE = /^(were|was|is|are|became|become|got|get|been)$/i;
const MOVE = /^(happened|moved|shifted|switched|went|ran|operated|took place|worked)$/i;
const QUANT = /^(every|each|all|most|many|some|our|their|the|a|an|its|my|your)\s+/i;
// Common base-form verbs, to split "Does remote work change how often…" into subject and predicate.
const BASE_VERBS = new Set(('change affect increase reduce improve make help cause lead lower raise boost cut harm hurt predict matter '
  + 'work influence shape drive encourage discourage prevent delay speed slow protect save cost pay keep get stay leave use need '
  + 'learn perform earn spend buy move live travel switch quit adopt abandon trust depend vary differ grow fall rise last explain '
  + 'negotiate replace open share lend ban offer run charge own close join teach sell rent ask allow require stop start build host give take').split(' '));
const STOP_TAIL = /\s+(a|an|the|of|for|to|with|as|by|in|on|at|from|and|or|that|after|before|during|whether|how|often|when|if|why|than|into|about|not|do|does)$/i;

const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const lower = (s) => (s && !/^[A-Z]{2,}/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const words = (s) => s.split(/\s+/).filter(Boolean);
export const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
/** First n words, for names and labels. */
export const short = (s, n = 4) => {
  let out = words(s).slice(0, n).join(' ').replace(/[,;:]$/, '');
  // Cut at a preposition after two words ("ban on cars from city centres" -> "ban on cars").
  const m = out.match(/^(\S+\s+\S+(?:\s+\S+)?)\s+(from|as|with|for|in|at|by|to|within|after|while|instead)\b/i);
  if (m && words(m[1]).length >= 2) out = m[1];
  while (STOP_TAIL.test(out)) out = out.replace(STOP_TAIL, '');
  return out;
};

function gerund(verb) {
  const v = verb.toLowerCase();
  if (IRREGULAR[v]) return IRREGULAR[v];
  if (/ied$/.test(v)) return v.slice(0, -3) + 'ying';
  if (/ed$/.test(v)) return v.slice(0, -2) + 'ing';
  if (/e$/.test(v) && !/ee$/.test(v)) return v.slice(0, -1) + 'ing';
  // Double the last consonant of short one-syllable verbs: cut -> cutting, stop -> stopping (not open).
  if (/[^aeiou][aeiou][bdgmnprt]$/.test(v) && (v.length === 3 || (v.length === 4 && /^[^aeiou]{2}/.test(v)))) return v + v.slice(-1) + 'ing';
  return v + 'ing';
}
const looksPast = (w) => /ed$/i.test(w) || Object.prototype.hasOwnProperty.call(IRREGULAR, w.toLowerCase());

/** Pick the field whose words occur most often in the seed. */
function fieldOf(seed) {
  let best = GENERIC, score = 0;
  for (const f of FIELDS) {
    const k = (seed.match(f.re) || []).length;
    if (k > score) { best = f; score = k; }
  }
  return best;
}

/**
 * @returns {{ seed, kind: 'whatif'|'should'|'why'|'does'|'how'|'other', field, lex, actor, subject,
 *   action, options: string[], phenomenon, clause, label }}
 *   subject: a noun phrase for the change ("a ban on cars from city centres", "using AI to triage patients")
 *   action: a verb phrase for a decision ("move to a four-day week"), options: named alternatives
 *   phenomenon: a clause for a research question ("first-year students drop out of online courses")
 *   label: 2-4 words for names
 */
export function topicOf(seed = '') {
  const raw = String(seed).trim();
  const lex = fieldOf(raw);
  let text = raw.replace(/\s+/g, ' ').replace(/[?.!]+\s*$/, '').replace(/\s+(by|before|until|in)\s+(19|20|21)\d{2}\b.*$/i, '').trim();
  const t = { seed: raw, kind: 'other', field: lex.id, lex, actor: '', subject: '', action: '', options: [], phenomenon: '', clause: text };

  let m;
  if ((m = text.match(/^what\s+if\s+(.+)$/i))) {
    t.kind = 'whatif';
    t.clause = m[1];
    const w = words(m[1]);
    // "<actor> <verb> <rest>": the verb is the first word after the actor that looks like one.
    let vi = w.findIndex((x, i) => i > 0 && (HAVE.test(x) || BE.test(x) || MOVE.test(x) || looksPast(x)));
    if (vi < 0) vi = w.findIndex((x, i) => i > 0 && i < 4 && i < w.length - 1 && (BASE_VERBS.has(x.toLowerCase()) || BASE_VERBS.has(x.toLowerCase().replace(/s$/, '')) || BASE_VERBS.has(x.toLowerCase().replace(/es$/, ''))));
    if (vi < 0) vi = w.findIndex((x, i) => i > 0 && i < 4 && i < w.length - 1 && x.length > 3 && /s$/.test(x) && !/ss$/.test(x));
    if (vi > 0) {
      t.actor = w.slice(0, vi).join(' ');
      const verb = w[vi];
      const rest = w.slice(vi + 1).join(' ');
      if (HAVE.test(verb)) t.subject = rest;
      else if (BE.test(verb)) {
        const [part, ...tail] = words(rest);
        if (part && NOMINAL[part.toLowerCase()]) t.subject = `${NOMINAL[part.toLowerCase()]} ${t.actor.replace(QUANT, '')} ${tail.join(' ')}`.trim();
        else if (part && looksPast(part)) t.subject = `${t.actor.replace(QUANT, '')} being ${rest}`;
        else t.subject = `${t.actor} as ${rest}`;
      } else if (MOVE.test(verb) && !/^(a|an|the|its|their|our)\b/i.test(rest)) t.subject = `${t.actor.replace(QUANT, '')} ${rest}`.trim();
      else t.subject = `${t.actor} ${gerund(verb.replace(/(?<=[^s])s$/, ''))} ${rest}`.trim();
    } else t.subject = m[1];
  } else if ((m = text.replace(/^should\b/i, 'should').match(/^should\s+(we|i|you|they|(?:our|the|my|their|this|a|an|every)\s+[\w\s-]+?|[A-Z][\w-]*(?:\s+[A-Z][\w-]*)*)\s+([a-z][\w-]*)\s*(.*)$/))) {
    t.kind = 'should';
    t.actor = m[1].toLowerCase() === 'i' ? 'I' : /^(We|You|They|Our|The|My|Their|This|A|An|Every)\b/.test(m[1]) ? lower(m[1]) : m[1];
    t.action = `${m[2]} ${m[3]}`.trim();
    // "buy offsets or cut travel first" -> two named options.
    const parts = t.action.split(/\s*,?\s+or\s+/i);
    if (parts.length === 2 && words(parts[1]).length >= 2) {
      t.options = parts;
      // "move to X or Y": the second part may lack the verb.
      if (!/^[a-z]+\b/.test(parts[1]) || words(parts[1]).length < 2) t.options[1] = `${m[2]} ${parts[1]}`;
    }
    t.subject = `${gerund(m[2])} ${m[3]}`.trim();
    if (t.options.length === 2) {
      const ger = (o) => { const [v, ...r] = words(o); return `${gerund(v)} ${r.join(' ')}`.trim(); };
      t.subject = `choosing between ${ger(t.options[0])} and ${ger(t.options[1])}`;
    }
  } else if ((m = text.match(/^(why|how come)\s+(?:do|does|did|are|is|were|was|have|has)?\s*(.+)$/i))) {
    t.kind = 'why';
    t.phenomenon = m[2];
  } else if ((m = text.match(/^(does|do|did|is|are|can|could|will|would)\s+(.+)$/i))) {
    t.kind = 'does';
    t.phenomenon = m[2];
    // Split at the predicate: the first base verb not followed by another one.
    const w = words(m[2]);
    const vi = w.findIndex((x, i) => i > 0 && i < 5 && BASE_VERBS.has(x.toLowerCase()) && !BASE_VERBS.has((w[i + 1] || '').toLowerCase()));
    if (vi > 0) {
      const q = m[1].toLowerCase();
      const aux = q === 'do' || q === 'does' || q === 'did' ? q : q;
      t.cause = w.slice(0, vi).join(' ');
      t.effect = w.slice(vi).join(' ');
      t.yes = `${t.cause} ${aux} ${t.effect}`;
      t.no = `${t.cause} ${aux === 'can' || aux === 'could' || aux === 'will' || aux === 'would' ? aux + ' not' : aux + ' not'} ${t.effect}`;
    }
  } else if ((m = text.match(/^how\s+(?:could|can|might|would|should|do|does|did|will|are|is)\s+(.+)$/i))) {
    t.kind = 'how';
    t.phenomenon = m[1];
    t.clausal = true;
  } else if ((m = text.match(/^(how|what)\s+(?:explains?|drives?|makes?|causes?|determines?|shapes?)\s+(.+)$/i))) {
    t.kind = 'how';
    t.phenomenon = m[2];
  } else if ((m = text.match(/^(which|what)\s+(.+)$/i))) {
    t.kind = 'how';
    t.phenomenon = m[2];
  }

  if (!t.subject) t.subject = t.action ? `${gerund(words(t.action)[0])} ${words(t.action).slice(1).join(' ')}` : (t.phenomenon || text);
  t.subject = t.subject.replace(/^(a|an|the)\s+/i, (x) => x.toLowerCase());
  if (!t.phenomenon) t.phenomenon = t.clause;
  // What an explanation explains: "why X happens", "how fast X", or the clause itself.
  t.explain = t.kind === 'why' ? `why ${t.phenomenon}` : t.kind === 'how' && t.clausal ? `how ${t.phenomenon}` : t.kind === 'does' && t.yes ? `whether ${t.yes}` : t.phenomenon;
  delete t.clausal;
  if (!t.cause) { t.cause = short(t.phenomenon, 3); t.effect = t.phenomenon; t.yes = t.phenomenon; t.no = `not ${t.phenomenon}`; }
  if (!t.action) t.action = t.subject;
  // A bare noun phrase (no article) reads better without "the" in most templates; keep it as typed.
  t.bare = t.subject.replace(/^(a|an|the)\s+/i, '');
  t.label = short(t.kind === 'does' && t.cause && words(t.cause).length >= 2 ? t.cause : t.bare, 5);
  t.who = lex.people[0];
  return t;
}

export { cap, lower };
