// Methods people make themselves, in the Studio (public/studio/). Such a method is a small record, the
// spec, which travels in the settings of the map: a reload, a shared link and the server that keeps
// nothing all have it at hand. studioPack() turns it into a method pack like the others.
//
//   { name, about, opening, stages: [name], names: { [kind]: own name }, examples: [question],
//     team: [{ name, job, makes: kind, stage: index }] }
//
// A spec may come from anyone, so it is rebuilt field by field. Its words never enter a system prompt:
// see server/methods/studio.js. No protocol import here (shared/protocol.js reads STUDIO_AGENTS).

export const STUDIO = 'studio'; // the method id of all of them
export const STUDIO_LIMITS = { name: 40, about: 160, opening: 60, stage: 28, label: 28, member: 28, job: 300, example: 200, stages: 6, minStages: 2, team: 5, examples: 3 };

/** What a member of the team can add: types the map knows already, with their usual names. */
export const KINDS = {
  option: { family: 'futures', label: 'Option', plural: 'Options', prefer: true, hint: 'Something the group could do or choose' },
  hypothesis: { family: 'futures', label: 'Explanation', plural: 'Explanations', prefer: true, hint: 'A possible reason why something is so' },
  consequence: { family: 'futures', label: 'Consequence', plural: 'Consequences', hint: 'What could follow, and under which condition' },
  risk: { family: 'futures', label: 'Risk', plural: 'Risks', hint: 'How something could go wrong' },
  signal: { family: 'context', label: 'Evidence', plural: 'Evidence', hint: 'Something observed today, with a source to check' },
  stakeholder: { family: 'context', label: 'Person or group', plural: 'People and groups', hint: 'Somebody it matters to' },
  criterion: { family: 'premises', label: 'Criterion', plural: 'Criteria', hint: 'What a good answer has to achieve' },
  tension: { family: 'judgement', label: 'Conflict', plural: 'Conflicts', hint: 'Two things that do not go together' },
  test: { family: 'judgement', label: 'Test', plural: 'Tests', hint: 'A quick way to find out' },
  finding: { family: 'judgement', label: 'Finding', plural: 'Findings', hint: 'What can be said so far' },
  recommendation: { family: 'judgement', label: 'Recommendation', plural: 'Recommendations', hint: 'What to do, and when that stops being right' },
  action: { family: 'judgement', label: 'Next step', plural: 'Next steps', hint: 'Who does what next' },
};
const KIND_IDS = Object.keys(KINDS);

/** The seats of the team. Ids are fixed, names come from the spec. */
export const STUDIO_AGENTS = Array.from({ length: STUDIO_LIMITS.team }, (_, i) => ({ id: `member${i + 1}`, name: `Agent ${i + 1}`, role: 'Joins with a job written in the Studio.' }));

const CORE_AGENTS = [
  { id: 'scout', name: 'Scout', role: 'Finds observations from today that bear on the question.', tier: 'fast', limit: 4 },
  { id: 'systems', name: 'Systems', role: 'Traces what follows from an item, each step with its condition.', tier: 'fast', limit: 5 },
  { id: 'critic', name: 'Critic', role: 'Looks for hidden premises, unsupported leaps and missing voices.', tier: 'smart', limit: 3 },
];
const CORE_ACTIONS = ['expand', 'critique', 'object', 'compare', 'keep', 'connect', 'comment', 'prefer'];

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** One line of plain text. `|` separates names in the prompts, so no name has one. */
const line = (v, max) => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s|]+/gu, ' ').trim().slice(0, max).trim() : '');
const lines = (v, max, most) => (Array.isArray(v) ? v.slice(0, most).map((x) => line(x, max)).filter(Boolean) : []);

/** The spec, checked and complete, or null when no method can be made of it. Cleaning twice changes nothing. */
export function cleanStudio(raw) {
  if (!isObj(raw)) return null;
  const L = STUDIO_LIMITS;
  const name = line(raw.name, L.name);
  const stages = [], at = []; // a stage without a name is left out: its agents move to the one before
  for (const s of Array.isArray(raw.stages) ? raw.stages.slice(0, L.stages) : []) { const own = line(s, L.stage); if (own) stages.push(own); at.push(Math.max(0, stages.length - 1)); }
  const team = (Array.isArray(raw.team) ? raw.team.slice(0, L.team) : []).map((a) => {
    const job = line(a?.job, L.job);
    if (!job || !KIND_IDS.includes(a.makes)) return null;
    const stage = Number.isInteger(a.stage) && a.stage > 0 ? at[a.stage] ?? stages.length - 1 : 0;
    return { name: line(a.name, L.member) || KINDS[a.makes].plural, job, makes: a.makes, stage };
  }).filter(Boolean);
  if (!name || stages.length < L.minStages || !team.length) return null;
  const names = {};
  if (isObj(raw.names)) for (const k of KIND_IDS) { const own = team.some((a) => a.makes === k) && line(raw.names[k], L.label); if (own) names[k] = own; }
  return { name, about: line(raw.about, L.about), opening: line(raw.opening, L.opening), stages, names, team, examples: lines(raw.examples, L.example, L.examples) };
}

/** What is missing before a method can be used, in the words of the page: [{ field, text }]. */
export function studioGaps(raw) {
  const gaps = [];
  if (!line(raw?.name, STUDIO_LIMITS.name)) gaps.push({ field: 'name', text: 'Give the method a name.' });
  const stages = raw?.stages || [], team = raw?.team || []; // cleanStudio() leaves out what has no name or no job: say so first
  if (lines(stages, STUDIO_LIMITS.stage, STUDIO_LIMITS.stages).length < STUDIO_LIMITS.minStages) gaps.push({ field: 'stages', text: 'Name at least two stages.' });
  else stages.forEach((s, i) => { if (!line(s, STUDIO_LIMITS.stage)) gaps.push({ field: `stage-${i}`, text: `Name stage ${i + 1}, or remove it.` }); });
  if (!team.some((a) => line(a?.job, STUDIO_LIMITS.job))) gaps.push({ field: 'team', text: 'Tell at least one agent what to do.' });
  else team.forEach((a, i) => { if (!line(a?.job, STUDIO_LIMITS.job)) gaps.push({ field: `job-${i}`, text: `Tell agent ${i + 1} what to do, or remove it.` }); });
  return gaps;
}

const NOTHING = { name: 'Own method', about: '', opening: '', stages: ['Start', 'End'], names: {}, examples: [], team: [{ name: 'Ideas', job: 'Propose different answers to the question.', makes: 'option', stage: 1 }] };
const packs = new WeakMap(); // a spec is asked for many times a second while a map is drawn

/** The method pack of a spec, with the same fields as shared/methods/research.js and `spec`. */
export function studioPack(raw) {
  const known = isObj(raw) && packs.get(raw);
  if (known) return known;
  const spec = cleanStudio(raw) || NOTHING;
  const last = spec.stages.length - 1;
  const types = {
    idea: { family: 'premises', label: 'Question', plural: 'Questions', stage: 0 },
    assumption: { family: 'premises', label: 'Assumption', plural: 'Assumptions' },
    signal: { ...KINDS.signal, stage: 0 }, stakeholder: { ...KINDS.stakeholder, stage: 0 },
    consequence: { ...KINDS.consequence, stage: Math.min(1, last) },
    tension: { ...KINDS.tension, stage: last }, action: { ...KINDS.action, stage: last },
  };
  for (const { makes, stage } of [...spec.team].reverse()) types[makes] = { ...KINDS[makes], stage }; // the first who adds a kind says where it belongs
  for (const [k, label] of Object.entries(spec.names)) Object.assign(types[k], { label, plural: label }); // a plural cannot be guessed in every language
  for (const t of Object.values(types)) delete t.hint;
  const pack = {
    id: STUDIO, spec, name: spec.name, tagline: spec.about || 'A method made in the Studio', description: spec.about, seedPrompt: spec.opening || 'Your question',
    axis: { kind: 'stages', label: 'Stage', stops: spec.stages },
    strands: { ground: 'Evidence and premises', future: 'Ideas and answers' },
    families: { premises: 'Premises', context: 'Evidence', futures: 'Ideas', judgement: 'Answers' },
    types, phases: [{ id: 'work', name: spec.name, hint: spec.about }],
    agents: [...CORE_AGENTS, ...spec.team.map((a, i) => ({ id: STUDIO_AGENTS[i].id, name: a.name, role: a.job, tier: 'fast', limit: 3 }))],
    actions: CORE_ACTIONS,
    draft: { label: 'First draft', requires: [
      ...[...new Set(spec.team.map((a) => a.makes))].map((k) => ({ what: spec.names[k] ? `“${spec.names[k]}”` : KINDS[k].plural.toLowerCase(), test: { type: k, min: 1 } })),
      { what: 'a challenge to an explicit assumption', test: { challenge: true } },
    ] },
    examples: spec.examples.map((text) => ({ field: '', text })), defaults: {},
  };
  if (isObj(raw)) packs.set(raw, pack);
  return pack;
}

/** Methods to start from. */
export const TEMPLATES = [
  {
    name: 'Retrospective', about: 'Look back on a project and agree what to change.', opening: 'How did … go?',
    stages: ['Looking back', 'What happened', 'Why', 'Next time'], names: { signal: 'Went well', risk: 'Got in the way', action: 'Try next' },
    team: [
      { name: 'Bright side', job: 'Ask what may have gone well and would be worth keeping.', makes: 'signal', stage: 1 },
      { name: 'Friction', job: 'Ask what may have slowed people down. Look at handovers, waiting and unclear decisions. Never blame a person.', makes: 'risk', stage: 1 },
      { name: 'Causes', job: 'Look for reasons behind what went well and what got in the way, in how the work was set up.', makes: 'hypothesis', stage: 2 },
      { name: 'Changes', job: 'Turn the strongest reasons into small changes that the team can try within two weeks.', makes: 'action', stage: 3 },
    ],
    examples: ['How did our last product launch go?', 'How did the move to four-day weeks go?'],
  },
  {
    name: 'Policy check', about: 'Test a rule or a policy before it comes into force.', opening: 'What if we required…?',
    stages: ['Rule', 'Who is affected', 'What people do', 'Verdict'], names: { consequence: 'Reaction', risk: 'Loophole' },
    team: [
      { name: 'Everyone affected', job: 'Name the groups the rule touches. Include those who carry the cost without being asked.', makes: 'stakeholder', stage: 1 },
      { name: 'Behaviour', job: 'Say how each group would really react on an ordinary day, not how the rule hopes they do.', makes: 'consequence', stage: 2 },
      { name: 'Loopholes', job: 'Find the ways around the rule that are cheap, legal and tempting.', makes: 'risk', stage: 2 },
      { name: 'Verdict', job: 'Say whether to go ahead, change the rule or drop it, and what would have to be true.', makes: 'recommendation', stage: 3 },
    ],
    examples: ['What if our city banned cars around schools?', 'What if every meeting needed a written agenda?'],
  },
  {
    name: 'How might we', about: 'Go from a problem to ideas that can be tried.', opening: 'How might we…?',
    stages: ['Problem', 'People', 'Ideas', 'Try it'], names: {},
    team: [
      { name: 'People', job: 'Name the people who live with the problem and what they do about it today.', makes: 'stakeholder', stage: 1 },
      { name: 'Ideas', job: 'Propose ideas that differ from each other. One is almost free, one is bold, one removes something instead of adding it.', makes: 'option', stage: 2 },
      { name: 'Doubter', job: 'Say how each idea could fail for the people named.', makes: 'risk', stage: 2 },
      { name: 'Prototype', job: 'Design a first try for the most promising ideas that takes one afternoon and no budget.', makes: 'test', stage: 3 },
    ],
    examples: ['How might we make waiting rooms less stressful?', 'How might we get neighbours to share tools?'],
  },
];

/** An empty method, as the Studio starts it. */
export const blankStudio = () => ({ name: '', about: '', opening: '', stages: ['Question', 'Ideas', 'Answer'], names: {}, examples: [], team: [{ name: '', job: '', makes: 'option', stage: 1 }] });
