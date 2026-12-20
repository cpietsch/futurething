// Method pack: research. An open question: competing hypotheses, evidence for and against, what
// each hypothesis implies, tests that would tell them apart, and provisional findings that name their
// conditions. The axis is a sequence of stages. Plain data (see shared/methods/index.js).

export default {
  id: 'research',
  name: 'Research',
  tagline: 'Investigate an open question',
  description: 'Start from a question ("Why…?", "Does…?") and map competing hypotheses, the evidence for and against each, what else each would imply, tests that could tell them apart and the findings so far. Nothing is settled: every finding names the conditions it rests on.',
  seedPrompt: 'Why…?',
  axis: { kind: 'stages', label: 'Stage', stops: ['Question', 'Hypotheses', 'Evidence', 'Tests', 'Findings'] },
  strands: { ground: 'Evidence and premises', future: 'Hypotheses and tests' },
  families: { premises: 'Premises', context: 'Evidence', futures: 'Hypotheses and implications', judgement: 'Tests and findings' },
  types: {
    idea: { family: 'premises', label: 'Question', plural: 'Questions', stage: 0 },
    assumption: { family: 'premises', label: 'Assumption', plural: 'Assumptions' },
    signal: { family: 'context', label: 'Evidence', plural: 'Evidence', stage: 2 },
    stakeholder: { family: 'context', label: 'Stakeholder', plural: 'Stakeholders', stage: 0 },
    hypothesis: { family: 'futures', label: 'Hypothesis', plural: 'Hypotheses', stage: 1, prefer: true },
    consequence: { family: 'futures', label: 'Implication', plural: 'Implications', stage: 2 },
    test: { family: 'judgement', label: 'Test', plural: 'Tests', stage: 3 },
    finding: { family: 'judgement', label: 'Finding', plural: 'Findings', stage: 4 },
    tension: { family: 'judgement', label: 'Conflict', plural: 'Conflicts', stage: 4 },
    action: { family: 'judgement', label: 'Next step', plural: 'Next steps', stage: 4 },
  },
  phases: [
    { id: 'question', name: 'Question', hint: 'Sharpen the question: what would count as an answer, and for whom?' },
    { id: 'investigate', name: 'Investigate', hint: 'Competing hypotheses, the evidence for and against, and tests that tell them apart.' },
    { id: 'conclude', name: 'Conclude', hint: 'Provisional findings, how sure we are, and what would change our mind.' },
  ],
  agents: [
    { id: 'scout', name: 'Scout', role: 'Finds prior studies, data and documented cases for and against each hypothesis.', tier: 'fast', limit: 4 },
    { id: 'systems', name: 'Systems', role: 'Works out what else each hypothesis implies that someone could observe.', tier: 'fast', limit: 5 },
    { id: 'critic', name: 'Critic', role: 'Looks for hidden premises, confounders, selection effects and missing voices.', tier: 'smart', limit: 3 },
    { id: 'hypothesiser', name: 'Hypotheses', role: 'Proposes competing explanations, including a mundane one.', tier: 'fast', limit: 4 },
    { id: 'methodologist', name: 'Methodologist', role: 'Designs quick tests that would tell the hypotheses apart.', tier: 'fast', limit: 2 },
    { id: 'analyst', name: 'Analyst', role: 'Weighs the evidence and states provisional findings with their conditions.', tier: 'smart', limit: 3 },
  ],
  actions: ['expand', 'critique', 'object', 'compare', 'keep', 'connect', 'comment', 'prefer', 'hypotheses', 'design-test', 'synthesise'],
  draft: {
    label: 'First draft',
    requires: [
      { what: 'two competing hypotheses', test: { type: 'hypothesis', min: 2 } },
      { what: 'evidence for or against a hypothesis', test: { type: 'signal', min: 1, linked: 'hypothesis' } },
      { what: 'an observable implication of a hypothesis', test: { type: 'consequence', min: 1, linked: 'hypothesis' } },
      { what: 'a test that could tell hypotheses apart', test: { type: 'test', min: 1, linked: 'hypothesis' } },
      { what: 'a provisional finding that names its conditions', test: { type: 'finding', min: 1, conditions: true } },
      { what: 'a challenge to an explicit assumption', test: { challenge: true } },
    ],
  },
  examples: [
    { field: 'Cities', text: 'Why do some city bike-share schemes thrive while others fold?' },
    { field: 'Health', text: 'Why do patients skip follow-up appointments after a hospital stay?' },
    { field: 'Education', text: 'Why do first-year students drop out of online courses?' },
    { field: 'Climate', text: 'What explains how fast households adopt heat pumps?' },
    { field: 'Work', text: 'Does remote work change how often people switch jobs?' },
    { field: 'Technology', text: 'Why do people abandon fitness apps within a month?' },
  ],
  defaults: {},
};
