// Server side of the research method: competing hypotheses, evidence for and against, observable
// implications, tests that tell hypotheses apart, provisional findings with their conditions.
// Axis: stages Question (0) -> Hypotheses (1) -> Evidence (2) -> Tests (3) -> Findings (4).

export default {
  id: 'research',
  context: () => 'This session uses the research method: people investigate an open question. The system proposes competing hypotheses, evidence for and against, and tests that could tell them apart; findings stay provisional and name their conditions.',

  tasks: {
    'hypothesiser:generate': { agent: 'hypothesiser', prompt: 'hypotheses', tier: 'fast', limit: 4, budgetMs: 30000, maxTokens: 1100 },
    'methodologist:design':  { agent: 'methodologist', prompt: 'design_test', tier: 'fast', limit: 2, budgetMs: 30000, maxTokens: 1100 },
    'analyst:synthesise':    { agent: 'analyst', prompt: 'synthesise', tier: 'smart', limit: 3, budgetMs: 35000, maxTokens: 1200 },
  },

  plan: [
    { task: 'orchestrator:frame', ask: 'Frame this question.', limit: 2, followup: true },
    { task: 'hypothesiser:generate', limit: 4, once: 'hypothesis', ask: 'Propose 3-4 competing hypotheses, including a mundane one.' },
    { task: 'scout:evidence', limit: 4, followup: true, focus: { types: ['hypothesis'] },
      wait: { types: { hypothesis: 3 }, tasks: ['hypothesiser:generate'], ms: 3500 },
      ask: 'Find 2-4 pieces of evidence (studies, data, documented cases) for or against the hypotheses; at least one should count against a hypothesis.' },
    { task: 'systems:consequences', limit: 4, followup: true, showFocus: true, focus: { types: ['hypothesis'] },
      wait: { tasks: ['hypothesiser:generate'], ms: 6000 },
      ask: (c) => (c.focus.length ? 'For EACH hypothesis in FOCUS, one observable implication: what else we would see if it were true.' : 'Trace what else would be observable if the question had different answers.') },
    { task: 'methodologist:design', limit: 2, once: 'test', focus: { types: ['hypothesis'] },
      wait: { tasks: ['hypothesiser:generate'], ms: 6000 },
      ask: 'Design 1-2 quick tests that would tell the hypotheses apart.' },
    { task: 'analyst:synthesise', limit: 2, once: 'finding', useFrame: true, focus: { types: ['hypothesis', 'signal'] },
      wait: { tasks: ['scout:evidence', 'methodologist:design'], ms: 20000 },
      ask: 'Weigh the evidence so far and state 1-2 provisional findings with their conditions.' },
  ],

  handback: { kind: 'design-test', type: 'hypothesis', pick: 'a hypothesis id from the MAP', name: '<hypothesis in 2-5 words>', label: (name) => `How could we check “${name}”?` },

  replier: { signal: 'scout', stakeholder: 'systems', consequence: 'systems', hypothesis: 'hypothesiser', test: 'methodologist', finding: 'analyst', tension: 'analyst', action: 'analyst', assumption: 'critic' },

  actions: {
    hypotheses: {
      task: 'hypothesiser:generate', say: () => 'Hypotheses: what else could explain it?', limit: 3,
      ask: 'Add 2-3 hypotheses that compete with those already on the MAP.',
    },
    'design-test': {
      task: 'methodologist:design', target: 'hypothesis', targetOptional: true, error: 'Design a test works on a hypothesis',
      say: (label) => (label ? `How could we check “${label}”?` : 'How could we check this?'), limit: 2,
      ask: (p, c) => (c.target ? 'Design 1-2 tests that would tell the TARGET hypothesis apart from its rivals on the MAP.' : 'Design 1-2 quick tests that would tell the hypotheses apart.'),
    },
    synthesise: {
      task: 'analyst:synthesise', say: () => 'Synthesise: what do we know so far?', limit: 3,
      ask: 'Weigh the evidence on the MAP and state 1-2 provisional findings with their conditions.',
    },
  },

  prompts: {
    frame: () => ({
      stake: 'what exactly is unknown and what would count as an answer',
      items: `2. One stakeholder node: who needs the answer or is most affected by it (specific: "students who work more than 20 hours a week", not "learners"), attached with an "affects" edge FROM "idea", with because and an assumption.
3. One assumption the question itself takes for granted (a definition, a scope or a measure), linked {"t":"edge","from":"idea","to":"<assumption ref>","verb":"rests_on","because":"<why the question changes without it>"}.`,
      maxLines: 7,
    }),

    scout: () => ({
      what: 'You look for prior studies, datasets, statistics and documented cases that bear on the HYPOTHESES on the MAP.',
      pattern: `For each piece of evidence write the signal, then the hypothesis it bears on:
{"t":"node","ref":"s1","type":"signal","text":"...","stage":2,"source":{"publisher":"...","url":"...","observed":"2023","location":"Search: ..."},"lead":true}
{"t":"edge","from":"s1","to":"<a hypothesis id from the MAP>","verb":"evidence_for","because":"<why it supports it>"}
or, when it counts against the hypothesis:
{"t":"edge","from":"s1","to":"<a hypothesis id from the MAP>","verb":"contradicts","because":"<why it counts against it>"}
Spread the evidence over different hypotheses; at least one piece should count AGAINST a hypothesis. If no hypothesis is on the MAP yet, link to "idea" with evidence_for.`,
    }),

    systems: () => ({
      what: 'Here you trace IMPLICATIONS of each hypothesis on the MAP: what else someone could observe if it were true.',
      from: '<hypothesis id>',
      how: 'Give EVERY hypothesis in FOCUS one implication ("from" the hypothesis id) before any gets a second. The consequence text is an observable pattern someone could check ("Drop-outs cluster in the weeks with the heaviest workload"). Prefer implications that DIFFER between hypotheses, so the map shows how to tell them apart. Use stage 2.',
    }),

    critic: () => ({
      example: 'In research, also check for confounders, selection effects, reverse causation and measures that do not mean what they seem to.',
      also: 'and explanations nobody has proposed',
    }),

    hypotheses: (s, h) => `You are the Hypotheses agent. ${h.intro}
Propose COMPETING HYPOTHESES: different answers to the question that cannot all be true at once, or that would call for different action. Include one mundane explanation (how it is measured, who is selected, chance, or a plain practical cause) next to the more interesting ones.
For each hypothesis:
{"t":"node","ref":"h1","type":"hypothesis","text":"<the hypothesis as a claim, at most 14 words>","stage":1,"detail":"<the mechanism in one or two sentences>"}
{"t":"edge","from":"h1","to":"idea","verb":"responds_to"}
For at least two hypotheses, the premise they take for granted, right after the hypothesis:
{"t":"node","ref":"a1","type":"assumption","text":"<at most 14 words>"}
{"t":"edge","from":"h1","to":"a1","verb":"rests_on","because":"<why the hypothesis needs it>"}
Write 3-4 hypotheses (fewer only if the LIMIT says so).
End with {"t":"say","text":"<the contrast that matters most, at most 12 words>"}.`,

    design_test: (s, h) => `You are the Methodologist. ${h.intro}
Design TESTS that would tell the hypotheses on the MAP apart: something a small team could actually do soon (compare two groups, look at timing, ask one specific question, check an existing record), where the possible results point in different directions. Prefer cheap, quick tests over ideal ones.
For each test:
{"t":"node","ref":"x1","type":"test","text":"<what to compare or measure, and where, at most 14 words>","stage":3,"detail":"<the method in two sentences, and which result would count against which hypothesis>"}
{"t":"edge","from":"x1","to":"<hypothesis id>","verb":"tests","because":"<if this hypothesis holds we expect ...; if not, ...>"}
(one "tests" edge for each hypothesis the test can tell apart: at least two)
Then the assumption the test relies on (that the measure means what we think, that the groups are comparable):
{"t":"node","ref":"a1","type":"assumption","text":"..."}
{"t":"edge","from":"x1","to":"a1","verb":"rests_on","because":"..."}
Write 1-2 tests.
End with {"t":"say","text":"<the quickest test, at most 12 words>"}.`,

    synthesise: (s, h) => `You are the Analyst. ${h.intro}
Weigh what the MAP holds so far: evidence for and against each hypothesis, implications, tests. State 1-2 PROVISIONAL FINDINGS: what the evidence so far suggests, with its strength in plain words ("Early evidence leans towards …", "Nothing yet separates … from …"). Never claim certainty: a finding is a claim with conditions.
{"t":"node","ref":"a1","type":"assumption","text":"<the condition the finding depends on, at most 14 words>"}
{"t":"node","ref":"f1","type":"finding","text":"<the finding, at most 16 words>","stage":4,"detail":"<what would change it>"}
{"t":"edge","from":"f1","to":"<hypothesis id>","verb":"favours","because":"...","assumes":["a1"],"evidence":["<signal ids from the MAP that support it>"]}
{"t":"edge","from":"f1","to":"a1","verb":"rests_on","because":"<why the finding fails without it>"}
Where evidence conflicts, one conflict:
{"t":"node","ref":"t1","type":"tension","text":"...","stage":4}
{"t":"edge","from":"t1","to":"<hypothesis or finding id>","verb":"contradicts","because":"..."}
End with {"t":"say","text":"<the finding, at most 14 words>"}.`,
  },
};
