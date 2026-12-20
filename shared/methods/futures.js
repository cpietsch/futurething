// Method pack: futures foresight, the default method. Adapts "Designing Futures" (Benedikt Groß and
// Eileen Mandir): Explore, Imagine, Strategise on a time axis from now to a horizon. Plain data, no
// imports: read by shared/protocol.js (type unions) and shared/methods/index.js (the registry).
// The contract every pack follows is documented in shared/methods/index.js.

export default {
  id: 'futures',
  name: 'Futures',
  tagline: 'Explore possible futures of an idea',
  description: 'Start from a "What if…?" and map signals of change, chains of consequences and contrasting scenarios on a time axis from today to a horizon, then work back to something you could try next week. The map makes no forecast: every claim names the conditions it rests on.',
  seedPrompt: 'What if…?',
  axis: { kind: 'time', label: 'Time' },
  strands: { ground: 'Signals and premises', future: 'Possible futures' },
  families: { premises: 'Premises', context: 'Context', futures: 'Futures', judgement: 'Judgement' },
  types: {
    idea: { family: 'premises', label: 'Idea', plural: 'Ideas' },
    assumption: { family: 'premises', label: 'Assumption', plural: 'Assumptions' },
    signal: { family: 'context', label: 'Signal', plural: 'Signals' },
    driver: { family: 'context', label: 'Driver', plural: 'Drivers' },
    stakeholder: { family: 'context', label: 'Stakeholder', plural: 'Stakeholders' },
    consequence: { family: 'futures', label: 'Consequence', plural: 'Consequences' },
    uncertainty: { family: 'futures', label: 'Uncertainty', plural: 'Uncertainties' },
    scenario: { family: 'futures', label: 'Scenario', plural: 'Scenarios', prefer: true },
    wildcard: { family: 'futures', label: 'Wildcard', plural: 'Wildcards' },
    persona: { family: 'futures', label: 'Persona', plural: 'Personas' },
    artefact: { family: 'futures', label: 'Artefact', plural: 'Artefacts' },
    tension: { family: 'judgement', label: 'Tension', plural: 'Tensions' },
    action: { family: 'judgement', label: 'Action', plural: 'Actions' },
  },
  phases: [
    { id: 'explore', name: 'Explore', hint: 'Discover and deepen: signals, drivers and the first rings of consequences.' },
    { id: 'imagine', name: 'Imagine', hint: 'Scenarios and narratives: contrasting worlds, one of them made tangible.' },
    { id: 'strategise', name: 'Strategise', hint: 'Negotiate and transform: who bears the cost, and a first action to work back from a preferred future.' },
  ],
  agents: [
    { id: 'scout', name: 'Scout', role: 'Looks for signals of change in public sources (STEEP).', tier: 'fast', limit: 6 },
    { id: 'systems', name: 'Systems', role: 'Traces consequences, dependencies and feedback loops.', tier: 'fast', limit: 5 },
    { id: 'critic', name: 'Critic', role: 'Looks for hidden premises, unsupported leaps and absent voices.', tier: 'smart', limit: 3 },
    { id: 'scenarios', name: 'Scenarios', role: 'Finds critical uncertainties, drafts contrasting worlds, wildcards.', tier: 'fast', limit: 6 },
    { id: 'narrator', name: 'Narrator', role: 'Makes a selected world tangible: a person, a day, an artefact.', tier: 'fast', limit: 3 },
    { id: 'strategist', name: 'Strategist', role: 'Works back from a chosen future to conditions and actions.', tier: 'smart', limit: 5 },
  ],
  actions: ['expand', 'critique', 'object', 'compare', 'keep', 'connect', 'comment', 'prefer', 'scenarios', 'wildcard', 'tangible', 'backcast'],
  draft: {
    label: 'First draft',
    requires: [
      { what: 'a signal with a supporting passage', test: { type: 'signal', min: 1, has: 'source.passage' } },
      { what: 'a chain of two consequences', test: { type: 'consequence', min: 2, chain: true } },
      { what: 'four scenario sketches at a common horizon', test: { type: 'scenario', min: 4, sameAxis: true } },
      { what: 'a challenge to an explicit assumption', test: { challenge: true } },
    ],
  },
  examples: [
    { field: 'Cities', text: 'What if cars were banned from city centres by 2035?' },
    { field: 'Health', text: 'What if most GP appointments happened by video by 2032?' },
    { field: 'Education', text: 'What if secondary schools replaced grades with portfolios by 2035?' },
    { field: 'Climate', text: 'What if coastal towns planned for a one-metre sea-level rise by 2050?' },
    { field: 'Work', text: 'What if a four-day week became the legal standard by 2035?' },
    { field: 'Technology', text: 'What if personal AI agents negotiated prices for us by 2032?' },
  ],
  defaults: { horizon: 2040 },
};
