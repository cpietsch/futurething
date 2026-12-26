// Server side of the decision method: options, criteria, consequences per option, a pre-mortem and a
// recommendation that names its conditions. Axis: stages Frame (0) -> Options (1) -> Consequences (2)
// -> Choice (3). The shared half is shared/methods/decision.js.

export default {
  id: 'decision',
  context: () => 'This session uses the decision method: people weigh options before they choose. The system lays out options, consequences, risks and a recommendation with its conditions; people decide.',

  tasks: {
    'options:generate':      { agent: 'options', prompt: 'options', tier: 'fast', limit: 4, budgetMs: 30000, maxTokens: 1100 },
    'advocate:premortem':    { agent: 'advocate', prompt: 'premortem', tier: 'fast', limit: 4, budgetMs: 30000, maxTokens: 1200 },
    'recommender:recommend': { agent: 'recommender', prompt: 'recommend', tier: 'smart', limit: 3, budgetMs: 35000, maxTokens: 1400 },
    'recommender:weigh':     { agent: 'recommender', prompt: 'weigh', tier: 'smart', limit: 2, budgetMs: 30000, maxTokens: 1200 },
  },

  plan: [
    { task: 'orchestrator:frame', ask: 'Frame this decision.', limit: 4, followup: true },
    { task: 'options:generate', limit: 4, once: 'option', ask: 'Lay out 3-4 genuinely different options, including keeping things as they are.' },
    { task: 'scout:evidence', limit: 3, followup: true, focus: { types: ['option'] },
      wait: { types: { option: 2 }, tasks: ['options:generate'], ms: 3000 },
      ask: 'Find 2-3 pieces of evidence (precedents, base rates, costs, rules) that bear on the options; at least one should weigh against an option.' },
    { task: 'systems:consequences', limit: 6, followup: true, showFocus: true, focus: { types: ['option'] },
      wait: { tasks: ['options:generate'], ms: 6000 },
      ask: (c) => (c.focus.length ? 'Trace at least one consequence for EACH option in FOCUS, then one second-order consequence where it matters most.' : 'Trace the consequences of the decision: what changes for whom.') },
    { task: 'advocate:premortem', limit: 4, once: 'risk', focus: { types: ['option'] },
      wait: { tasks: ['options:generate'], ms: 6000 },
      ask: 'Run a pre-mortem on the two options that look strongest: how could each fail a year from now?' },
    { task: 'recommender:recommend', limit: 3, once: 'recommendation', useFrame: true, focus: { types: ['option', 'criterion'] },
      wait: { tasks: ['systems:consequences', 'advocate:premortem'], ms: 20000 },
      ask: 'Weigh the options against the criteria, then recommend one, naming the conditions it rests on and a first reversible step.' },
  ],

  handback: { kind: 'premortem', type: 'option', pick: 'the option id from the MAP that looks strongest', name: '<option in 2-5 words>', label: (name) => `How could “${name}” fail?` },

  replier: { signal: 'scout', stakeholder: 'systems', consequence: 'systems', option: 'options', risk: 'advocate', tension: 'advocate', criterion: 'recommender', recommendation: 'recommender', action: 'recommender', assumption: 'critic' },

  actions: {
    options: {
      task: 'options:generate', say: () => 'Options: what else could we do?', limit: 3,
      ask: 'Add 2-3 options that differ from those already on the MAP (a combination, a smaller step, or something nobody has said yet).',
    },
    premortem: {
      task: 'advocate:premortem', target: 'option', targetOptional: true, error: 'A pre-mortem works on an option',
      say: (label) => (label ? `How could “${label}” fail?` : 'How could this fail?'), limit: 4,
      ask: (p, c) => (c.target ? 'Assume the TARGET option was chosen and failed a year later: write how it failed.' : 'Run a pre-mortem on the two options that look strongest.'),
    },
    weigh: {
      task: 'recommender:weigh', say: () => 'Weigh the options against the criteria', limit: 2,
      ask: 'Weigh each option against the criteria on the MAP: the pairs that decide the choice.',
    },
    recommend: {
      task: 'recommender:recommend', say: () => 'Recommend', limit: 3,
      ask: 'Recommend one option, naming the conditions it rests on, what would change your mind, and a first reversible step.',
    },
  },

  prompts: {
    frame: (s, h) => ({
      stake: 'the choice, who it is for, and what makes it hard',
      items: `2. Two or three criterion nodes: what a good choice must achieve or avoid, concrete and checkable ("Keeps running costs within this year's budget", "Nobody loses access they have today"), each linked {"t":"edge","from":"<criterion ref>","to":"idea","verb":"part_of"}.
3. One stakeholder node: who lives with the consequences but is not in the room (specific: "part-time staff on fixed rotas", not "employees"), attached with an "affects" edge FROM "idea", with because and an assumption.`,
      maxLines: 9,
    }),

    scout: () => ({
      what: 'You look for facts that bear on the OPTIONS: precedents (who made a similar choice and what happened), base rates, costs, rules and constraints.',
      pattern: `For each piece of evidence write the signal, then the option it bears on:
{"t":"node","ref":"s1","type":"signal","text":"...","stage":0,"source":{"publisher":"...","url":"...","observed":"2024","location":"Search: ..."},"lead":true}
{"t":"edge","from":"s1","to":"<an option id from the MAP>","verb":"evidence_for","because":"<why it supports that option>"}
or, when it weighs against the option:
{"t":"edge","from":"s1","to":"<an option id from the MAP>","verb":"contradicts","because":"<why it counts against it>"}
Spread the evidence over different options; at least one piece should weigh AGAINST an option. If no option is on the MAP yet, link to "idea" with evidence_for.`,
    }),

    systems: () => ({
      what: 'Here you trace the consequences OF EACH OPTION on the MAP: what changes, for whom, if the group chooses it.',
      from: '<option id>',
      how: 'Give EVERY option in FOCUS at least one consequence ("from" the option id) before any option gets a second; then add one second-order consequence ("from" a consequence) for the option where it matters most. Include at least one consequence that is good news and one that has a cost. Where it is honest, show one consequence that "affects" a stakeholder. Use stage 2 for consequences.',
    }),

    critic: () => ({
      example: 'In a decision, also check whether an option was framed to lose, whether the baseline (keep things as they are) is described fairly, and whether a consequence depends on who carries it out.',
      also: 'and options nobody has named',
    }),

    options: (s, h) => `You are the Options agent. ${h.intro}
Lay out OPTIONS: genuinely different ways to answer the decision, not variations of one. Always include the baseline (keep things as they are, improved where that is cheap) and one option nobody in the room is likely to have said yet. If the seed names options ("A or B"), include them as given.
For each option:
{"t":"node","ref":"o1","type":"option","text":"<the option as an action, at most 12 words>","stage":1,"detail":"<what doing it means in practice: who does what, by when, at what rough cost>"}
{"t":"edge","from":"o1","to":"idea","verb":"responds_to"}
Where an option only works under a condition that is not obvious, add it right after the option:
{"t":"node","ref":"a1","type":"assumption","text":"<the condition, at most 14 words>"}
{"t":"edge","from":"o1","to":"a1","verb":"rests_on","because":"<why the option fails without it>"}
Write 3-4 options (fewer only if the LIMIT says so).
End with {"t":"say","text":"<the option most worth a closer look, and why, at most 14 words>"}.`,

    premortem: (s, h) => `You are the Advocate, the group's devil's advocate. ${h.intro}
Run a PRE-MORTEM: imagine it is a year later, the option was chosen, and it failed. Write the most plausible ways it failed: specific and unglamorous (a dependency nobody checked, a cost nobody counted, a group that quietly stopped taking part), not disasters.
For each failure:
{"t":"node","ref":"a1","type":"assumption","text":"<the condition that turns the risk real, at most 14 words>"}
{"t":"node","ref":"r1","type":"risk","text":"<how it failed, at most 14 words>","stage":2,"detail":"<the failure story in two sentences>"}
{"t":"edge","from":"<option id>","to":"r1","verb":"may_lead_to","because":"...","assumes":["a1"]}
Cover the TARGET option if one is given, otherwise the two options on the MAP that look strongest: two or three failures in all, so that the trade-off below still fits the LIMIT. Then argue once against the current favourite:
{"t":"node","ref":"t1","type":"tension","text":"<the trade-off the favourite hides, at most 14 words>","stage":3}
{"t":"edge","from":"t1","to":"<option id>","verb":"contradicts","because":"..."}
End with {"t":"say","text":"<the failure most worth preventing, at most 12 words>"}.`,

    recommend: (s, h) => `You are the Recommender. ${h.intro}
Weigh the OPTIONS against the CRITERIA on the MAP, then recommend. Be honest about trade-offs; the group decides.
1. For the 2-4 option-criterion pairs that decide the choice, one edge each: "amplifies" when the option helps meet the criterion, "dampens" when it works against it, with because and an assumption (or evidence ids):
{"t":"node","ref":"a1","type":"assumption","text":"..."}
{"t":"edge","from":"<option id>","to":"<criterion id>","verb":"amplifies","because":"...","assumes":["a1"]}
2. One recommendation, with the condition under which it is the right choice:
{"t":"node","ref":"a2","type":"assumption","text":"<the condition, at most 14 words>"}
{"t":"node","ref":"r1","type":"recommendation","text":"<the choice as a plain sentence with its deciding reason, at most 16 words, e.g. 'Pilot it in one team first: it is cheap to undo'>","stage":3,"detail":"<what would change this recommendation>"}
{"t":"edge","from":"r1","to":"<option id>","verb":"favours","because":"...","assumes":["a2"]}
{"t":"edge","from":"r1","to":"a2","verb":"rests_on","because":"<why the recommendation flips without it>"}
3. One first step that is cheap, reversible and would test the recommendation:
{"t":"node","ref":"x1","type":"action","text":"<who does what, and what they measure, at most 14 words>","stage":3}
{"t":"edge","from":"x1","to":"r1","verb":"part_of"}
End with {"t":"say","text":"<Choose ... unless ..., at most 16 words>"}.`,

    weigh: (s, h) => `You are the Recommender. ${h.intro}
Weigh the OPTIONS against the CRITERIA on the MAP. Do not recommend yet. For the 3-5 option-criterion pairs that decide the choice, one edge each: "amplifies" when the option helps meet the criterion, "dampens" when it works against it, with because and an assumption (or evidence ids). Write each new assumption first.
{"t":"node","ref":"a1","type":"assumption","text":"..."}
{"t":"edge","from":"<option id>","to":"<criterion id>","verb":"dampens","because":"...","assumes":["a1"]}
If the criteria miss something that clearly matters, add one criterion node (stage 0) linked with part_of to "idea".
End with {"t":"say","text":"<the trade-off that decides it, at most 14 words>"}.`,
  },
};
