// Method pack: decision. Weighing options before choosing: options, criteria, consequences per
// option, risks from a pre-mortem, and a recommendation that names what it rests on. The axis is a
// sequence of stages instead of time. Plain data (see shared/methods/index.js for the contract).

export default {
  id: 'decision',
  name: 'Decision',
  tagline: 'Weigh options before you choose',
  description: 'Start from a choice ("Should we…?") and map the options, what a good choice must achieve, the consequences of each option and how each could fail, before a recommendation that names the conditions it rests on. People decide; the map shows why.',
  seedPrompt: 'Should we…?',
  axis: { kind: 'stages', label: 'Stage', stops: ['Frame', 'Options', 'Consequences', 'Choice'] },
  strands: { ground: 'Facts and criteria', future: 'Options and outcomes' },
  families: { premises: 'Premises and criteria', context: 'Facts', futures: 'Options and outcomes', judgement: 'Judgement' },
  types: {
    idea: { family: 'premises', label: 'Decision', plural: 'Decisions', stage: 0 },
    assumption: { family: 'premises', label: 'Assumption', plural: 'Assumptions' },
    criterion: { family: 'premises', label: 'Criterion', plural: 'Criteria', stage: 0 },
    signal: { family: 'context', label: 'Evidence', plural: 'Evidence', stage: 0 },
    stakeholder: { family: 'context', label: 'Stakeholder', plural: 'Stakeholders', stage: 0 },
    option: { family: 'futures', label: 'Option', plural: 'Options', stage: 1, prefer: true },
    consequence: { family: 'futures', label: 'Consequence', plural: 'Consequences', stage: 2 },
    risk: { family: 'futures', label: 'Risk', plural: 'Risks', stage: 2 },
    tension: { family: 'judgement', label: 'Trade-off', plural: 'Trade-offs', stage: 3 },
    recommendation: { family: 'judgement', label: 'Recommendation', plural: 'Recommendations', stage: 3 },
    action: { family: 'judgement', label: 'Next step', plural: 'Next steps', stage: 3 },
  },
  phases: [
    { id: 'frame', name: 'Frame', hint: 'What exactly are we deciding, for whom, and what must a good choice achieve?' },
    { id: 'weigh', name: 'Weigh', hint: 'Options side by side: their consequences, the evidence and how each could fail.' },
    { id: 'choose', name: 'Choose', hint: 'A recommendation with the conditions it rests on, and a first step that can be undone.' },
  ],
  agents: [
    { id: 'scout', name: 'Scout', role: 'Finds facts, precedents and base rates that bear on the options.', tier: 'fast', limit: 4 },
    { id: 'systems', name: 'Systems', role: 'Traces the consequences of each option, first and second order.', tier: 'fast', limit: 6 },
    { id: 'critic', name: 'Critic', role: 'Looks for hidden premises, options framed to lose and missing voices.', tier: 'smart', limit: 3 },
    { id: 'options', name: 'Options', role: 'Lays out genuinely different options, including keeping things as they are.', tier: 'fast', limit: 4 },
    { id: 'advocate', name: 'Advocate', role: 'Devil’s advocate: runs a pre-mortem on the leading options and argues against the favourite.', tier: 'fast', limit: 4 },
    { id: 'recommender', name: 'Recommender', role: 'Weighs options against the criteria and recommends, naming what would change its mind.', tier: 'smart', limit: 3 },
  ],
  actions: ['expand', 'critique', 'object', 'compare', 'keep', 'connect', 'comment', 'prefer', 'options', 'premortem', 'weigh', 'recommend'],
  draft: {
    label: 'First draft',
    requires: [
      { what: 'three distinct options', test: { type: 'option', min: 3 } },
      { what: 'two criteria for a good choice', test: { type: 'criterion', min: 2 } },
      { what: 'a consequence for every option', test: { type: ['consequence', 'risk'], min: 1, per: 'option' } },
      { what: 'a pre-mortem: two ways the choice could fail', test: { type: 'risk', min: 2, linked: 'option' } },
      { what: 'a recommendation that names its conditions', test: { type: 'recommendation', min: 1, conditions: true } },
      { what: 'a challenge to an explicit assumption', test: { challenge: true } },
    ],
  },
  examples: [
    { field: 'Cities', text: 'Should our city make its main shopping street car-free?' },
    { field: 'Health', text: 'Should our clinic offer evening appointments instead of Saturday hours?' },
    { field: 'Education', text: 'Should our school replace homework with supervised practice in class?' },
    { field: 'Climate', text: 'Should our company buy carbon offsets or cut business travel first?' },
    { field: 'Work', text: 'Should our team move to a four-day week?' },
    { field: 'Technology', text: 'Should we rebuild our mobile app as a web app?' },
  ],
  defaults: {},
};
