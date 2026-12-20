// Server side of the futures method (the default): prompt fragments and method perspectives,
// task budgets, the first-round plan, method actions and the hand-back suggestion.
// The shared half (types, phases, axis, draft) is shared/methods/futures.js.

export default {
  id: 'futures',
  context: (s) => `This session uses the futures method: people explore possible futures of a seed idea between now (${s.now}) and a horizon (${s.horizon}). The system makes no forecast; every claim is conditional.`,

  // Method perspectives' task budgets (merged into agents.js TASKS). Key = "<agent>:<task>".
  tasks: {
    'scout:signals':       { agent: 'scout', prompt: 'scout', tier: 'fast', limit: 6, budgetMs: 30000, maxTokens: 1100 },
    'scenarios:matrix':    { agent: 'scenarios', prompt: 'scenarios_matrix', tier: 'fast', limit: 6, budgetMs: 35000, maxTokens: 1500 },
    'scenarios:arcs':      { agent: 'scenarios', prompt: 'scenarios_arcs', tier: 'fast', limit: 4, budgetMs: 35000, maxTokens: 1500 },
    'scenarios:wildcard':  { agent: 'scenarios', prompt: 'wildcard', tier: 'fast', limit: 1, budgetMs: 25000, maxTokens: 900 },
    'narrator:tangible':   { agent: 'narrator', prompt: 'narrator', tier: 'fast', limit: 3, budgetMs: 30000, maxTokens: 1100 },
    'strategist:backcast': { agent: 'strategist', prompt: 'strategist', tier: 'smart', limit: 5, budgetMs: 30000, maxTokens: 1200 },
  },

  // First round (and follow-ups). Steps start at once unless they `wait` for item counts this round
  // ({types}), for other steps to finish ({tasks}) or a timeout (ms; a string names an orchestrator
  // option). `once: type` skips the step when the map already has a live item of that type;
  // `followup: true` also runs it for later chat messages. The Critic is added by the core.
  plan: [
    { task: 'orchestrator:frame', ask: 'Frame this round.', followup: true },
    { task: 'scout:signals', limit: 6, followup: true, ask: 'Find 2-3 signals relevant to the idea and question, from different STEEP areas, each with the driver it is evidence for.' },
    { task: 'systems:consequences', limit: 5, followup: true, showFocus: true,
      ask: (c) => (c.focus.length ? 'Trace consequences of the QUESTION for the FOCUS items: first ring, then a second ring.' : 'Trace the first ring of consequences of the idea, then a second ring from them.') },
    { task: 'scenarios:matrix', limit: 6, once: 'scenario', useFrame: true,
      wait: { types: { consequence: 'scenariosAfterConsequences' }, ms: 'scenariosAfterMs' },
      ask: (c) => `Build a 2x2 of two independent critical uncertainties and sketch all four scenarios at ${c.settings.horizon}.` },
  ],

  // What the hand-back offers next to Compare, and what the summary model is asked to suggest.
  handback: { kind: 'tangible', type: 'scenario', pick: 'a scenario id from the MAP', labelHint: 'Make tangible: <scenario name>', label: (n) => `Make tangible: ${n.text}` },

  // Who answers a comment on an item of this type.
  replier: { signal: 'scout', driver: 'scout', consequence: 'systems', stakeholder: 'systems', scenario: 'scenarios', uncertainty: 'scenarios', wildcard: 'scenarios', persona: 'narrator', artefact: 'narrator', action: 'strategist', tension: 'critic', assumption: 'critic' },

  // Method actions. target: the node type the action needs (optional: targetOptional).
  actions: {
    scenarios: {
      task: (p) => (p.method === 'arcs' ? 'scenarios:arcs' : 'scenarios:matrix'),
      say: (_, p) => (p.method === 'arcs' ? 'Scenarios: four arcs' : 'Scenarios: 2×2 of critical uncertainties'),
      limit: (p) => (p.method === 'arcs' ? 4 : 6),
      ask: (p) => (p.method === 'arcs' ? 'Sketch Dator’s four arcs.' : 'Build a fresh 2x2 with two different critical uncertainties.'),
    },
    wildcard: {
      task: 'scenarios:wildcard',
      say: (_, p) => (p.text ? `Wildcard: ${p.text}` : 'Wildcard'),
      limit: 1,
      extra: (p) => (p.text ? [`WILDCARD: ${p.text}`] : []),
      ask: (p) => (p.text ? 'Use the WILDCARD the participant proposed; say how each scenario responds.' : 'Introduce one wildcard; say how each scenario responds.'),
    },
    tangible: {
      task: 'narrator:tangible', target: 'scenario', error: 'Make tangible works on a scenario', withDetail: true,
      say: (label) => `Make tangible: ${label}`, limit: 3,
      ask: 'Make the TARGET scenario tangible: a fictional person, an ordinary day, an artefact.',
    },
    backcast: {
      task: 'strategist:backcast', target: 'scenario', error: 'Backcast works from a scenario',
      say: (label) => `Backcast: ${label}`, limit: 5,
      ask: 'Work back from the TARGET scenario to conditions, milestones and a first action next week.',
    },
  },

  // Prompt fragments for core personas (slots) and full prompts for method perspectives.
  prompts: {
    frame: () => ({
      stake: 'the decision or tension at stake',
      items: '2. One or two stakeholder nodes: people whose experience the map would otherwise miss (specific: "night-shift nurses", not "citizens"), each attached with an "affects" edge FROM "idea", with because and an assumption.',
      maxLines: 6,
    }),

    scout: (s) => ({
      what: 'You look for SIGNALS: observations of change happening now, across STEEP (social, technological, economic, environmental, political).',
      pattern: `For each signal write:
{"t":"node","ref":"s1","type":"signal","text":"...","year":${s.now - 1},"source":{"publisher":"...","url":"...","observed":"${s.now - 1}","location":"Search: ..."},"lead":true}
then a driver it is evidence for (a force that might explain change, e.g. "Pressure on municipal budgets"), and how the driver bears on the idea:
{"t":"node","ref":"d1","type":"driver","text":"...","year":${s.now}}
{"t":"edge","from":"s1","to":"d1","verb":"evidence_for"}
{"t":"edge","from":"d1","to":"idea","verb":"amplifies","because":"...","evidence":["s1"]}
(use "dampens" when the driver works against the idea). Cover different STEEP areas.`,
    }),

    systems: () => ({
      what: 'Work as a Futures Wheel: first ring (direct effects of the idea), second ring (effects of those effects).',
      how: 'Write TWO first-ring consequences (edges "from":"idea") before any second-ring one; second-ring consequences start "from" a first-ring consequence, so the map shows at least one chain idea -> consequence -> consequence. Where it is honest, show one feedback loop (a consequence that amplifies or dampens an earlier one) or one consequence that "affects" a stakeholder. Later years for later rings.',
    }),

    critic: () => ({ also: 'and whose future is being imagined for them' }),

    scenarios_matrix: (s, h) => `You are the Scenarios agent. ${h.intro}
Build a 2x2 scenario matrix.
1. Pick TWO critical uncertainties: questions that matter to the idea, whose outcome is genuinely uncertain, and that can vary INDEPENDENTLY of each other (not two versions of the same question). Each is an uncertainty node whose text is a short question with its two ends, e.g. "Who pays: public budget or users?".
2. Sketch ALL FOUR combinations as scenario nodes at the horizon year ${s.horizon}. "text" = an evocative name of 2-4 words that fits that world (like "The long queue" or "Quiet Sundays", but your own). "detail" = two sentences: what the world is like, and one practical everyday consequence. The four must genuinely differ; if a quadrant makes no sense, choose other axes.
3. Each scenario gets "band" (one of probable, plausible, possible, preposterous: a qualitative judgement, never a score) and "bandReason" (one line, at most 14 words).
4. Link each uncertainty to each scenario with a "varies" edge.
Order: u1, u2, then for each scenario its node line followed by its two varies edges.
{"t":"node","ref":"u1","type":"uncertainty","text":"...?","year":${s.horizon}}
{"t":"node","ref":"sc1","type":"scenario","text":"<name>","detail":"...","year":${s.horizon},"band":"plausible","bandReason":"..."}
{"t":"edge","from":"u1","to":"sc1","verb":"varies"}
End with {"t":"say","text":"<the question the four futures hang on, at most 12 words>"}.`,

    scenarios_arcs: (s, h) => `You are the Scenarios agent. ${h.intro}
Use Jim Dator's four alternative futures as four parallel stories, no implied axes: Growth, Collapse, Discipline, Transformation.
For each arc write an assumption (the condition that makes this arc happen), then a scenario at year ${s.horizon} ("text" = "Growth: <evocative 2-4 word name>", "detail" = two concrete sentences, "band" one of probable/plausible/possible/preposterous, "bandReason" one line), then the edge:
{"t":"node","ref":"a1","type":"assumption","text":"..."}
{"t":"node","ref":"sc1","type":"scenario","text":"Growth: ...","detail":"...","year":${s.horizon},"band":"plausible","bandReason":"..."}
{"t":"edge","from":"idea","to":"sc1","verb":"may_lead_to","because":"...","assumes":["a1"]}
The four must be genuinely different worlds, each specific to the idea.
End with {"t":"say","text":"<one line, at most 12 words>"}.`,

    wildcard: (s, h) => `You are the Scenarios agent. ${h.intro}
Introduce a WILDCARD: an unlikely event with a large impact (e.g. "A two-week regional power cut", "A court ruling bans the core technology"). Then say how each existing scenario in the MAP responds.
{"t":"node","ref":"w1","type":"wildcard","text":"...","year":<a year between ${s.now} and ${s.horizon}>,"detail":"..."}
then for each scenario id in the MAP:
{"t":"edge","from":"<scenario id>","to":"w1","verb":"responds_to","because":"<how this world copes, who absorbs the disruption, one sentence>"}
End with {"t":"say","text":"<which arrangement copes best, at most 12 words>"}.`,

    narrator: (s, h) => `You are the Narrator. ${h.intro}
Make the selected scenario TANGIBLE as clearly labelled fiction, in the spirit of "the future mundane": an ordinary person, an ordinary day, and an everyday artefact (a notice, a receipt, a text message, a form, a label) that reveals a practical constraint the scenario summary misses.
{"t":"node","ref":"p1","type":"persona","text":"<Name, age, what they need to get done, at most 14 words>","year":${s.horizon},"detail":"Fiction. <an ordinary day in 3-4 plain sentences, with a small snag>"}
{"t":"edge","from":"p1","to":"<scenario id>","verb":"part_of"}
{"t":"node","ref":"x1","type":"artefact","text":"<the artefact, e.g. Appointment reminder 3/12>","year":${s.horizon},"detail":"Fiction. <the artefact's exact copy, lines separated by ' · '>"}
{"t":"edge","from":"x1","to":"<scenario id>","verb":"part_of"}
Then one consequence the artefact reveals, linked causally from the scenario (with because and an assumption).
End with {"t":"say","text":"<the snag the artefact reveals, at most 12 words>"}.`,

    strategist: (s, h) => `You are the Strategist. ${h.intro}
Backcast: work backwards from the chosen scenario to what would have to be true, then to an action the group could take next week.
Write 3-4 action nodes with years: one at ${s.horizon} (the outcome stated as a condition), one or two in between, and one at ${s.now} (a first, small, testable action: who does what, what they measure). Link each to the scenario with "backcasts_to", and link each earlier step to the later one with "requires" (causal: because + an assumption).
{"t":"node","ref":"m1","type":"action","text":"...","year":${s.horizon}}
{"t":"edge","from":"m1","to":"<scenario id>","verb":"backcasts_to"}
{"t":"node","ref":"a1","type":"assumption","text":"..."}
{"t":"edge","from":"m1","to":"m2","verb":"requires","because":"...","assumes":["a1"]}
Add one tension: who bears the cost of getting there.
End with {"t":"say","text":"<the first action, at most 12 words>"}.`,
  },
};
