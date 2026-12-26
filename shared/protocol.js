// FutureThing shared protocol. The one contract between server, agents and client.
// Plain ES module, no dependencies: imported by Node (server/*) and served to the browser as /shared/protocol.js.
//
// Vocabulary (from the concept):
//   A signal is an observation in the present. A driver is a force that might explain change.
//   An assumption is a condition the group chooses to explore. Every causal link names the
//   assumptions and signals it rests on, in `because` + `assumptions` + `evidence`.
//
// Layers: this file is the general CORE (a seed, perspectives writing to one shared map, claims that
// name their conditions, disagreement kept, Compare, people steer). METHOD PACKS (shared/methods/*)
// sit on top: futures (the default), decision and research. Each pack names its own types, axis,
// phases, perspectives, actions and first-draft definition; the unions below include every pack's
// types, agents and actions, so existing imports keep working for any method.

import { PACKS } from './methods/packs.js';
import { STUDIO_AGENTS } from './methods/studio.js';

// ---------------------------------------------------------------------------------------------
// Node types and families
// ---------------------------------------------------------------------------------------------

// Family ids are fixed; method packs may show them under other names (method.families).
// Each family lists the core types first, then any type a method pack adds (e.g. criterion, option,
// risk, recommendation, hypothesis, test, finding), so familyOf() knows every method's types.
export const FAMILIES = {
  premises: ['idea', 'assumption'],
  context: ['signal', 'driver', 'stakeholder'],
  futures: ['consequence', 'uncertainty', 'scenario', 'wildcard', 'persona', 'artefact'],
  judgement: ['tension', 'action'],
};
for (const pack of PACKS) {
  for (const [type, info] of Object.entries(pack.types || {})) {
    if (!FAMILIES[info.family]) continue;
    if (!Object.values(FAMILIES).some((list) => list.includes(type))) FAMILIES[info.family].push(type);
  }
}

export const NODE_TYPES = Object.values(FAMILIES).flat();

/** @param {string} type */
export function familyOf(type) {
  for (const [family, types] of Object.entries(FAMILIES)) if (types.includes(type)) return family;
  return null;
}

// Semantic families: present-tense material (evidence, premises) sits on the ground side,
// imagined material (futures, judgements) on the future side. See client layout notes below.
export const STRAND_OF_FAMILY = { premises: 'ground', context: 'ground', futures: 'future', judgement: 'future' };

// Scenario plausibility bands, adapting Voros's futures cone. Qualitative, never a score.
export const BANDS = ['probable', 'plausible', 'possible', 'preposterous'];
/** The bands in everyday words, for the screen; the ids stay as they are in data and prompts. */
export const BAND_LABEL = { probable: 'likely', plausible: 'could happen', possible: 'might happen', preposterous: 'far-fetched' };

// Evidence states for a signal's source.
export const SOURCE_STATES = ['unverified', 'attached', 'checked'];

// Node and edge lifecycle.
//   proposed: an agent made it, nobody has acted on it (the default for agent output)
//   accepted: a person kept it or made it
//   contested: someone disputes it (see `objections`)
//   superseded: replaced by a newer version or a kept comparison; stays in replay
//   held: arrived late against a revised premise; shown separately, not in the main map
export const STATUSES = ['proposed', 'accepted', 'contested', 'superseded', 'held'];

// ---------------------------------------------------------------------------------------------
// Relationship verbs
// ---------------------------------------------------------------------------------------------

// Causal verbs MUST carry a non-empty `because` and list what they rest on. The server rejects them otherwise.
export const CAUSAL_VERBS = ['may_lead_to', 'affects', 'requires', 'amplifies', 'dampens'];
export const OTHER_VERBS = [
  'evidence_for',   // signal -> driver | consequence | assumption | option | hypothesis
  'contradicts',    // any -> any; a challenge, never a removal
  'rests_on',       // claim -> assumption (explicit premise link, drawn in the map)
  'varies',         // uncertainty -> scenario (the scenario picks one end of the uncertainty)
  'part_of',        // persona | artefact | consequence -> scenario
  'responds_to',    // scenario | action -> wildcard | tension
  'backcasts_to',   // action/milestone -> scenario it works back from
  'favours',        // recommendation | finding -> option | hypothesis (with because; conditions via rests_on)
  'tests',          // test -> hypothesis it can tell apart from others
];
export const VERBS = [...CAUSAL_VERBS, ...OTHER_VERBS];
export const VERB_LABEL = {
  may_lead_to: 'may lead to', affects: 'affects', requires: 'requires', amplifies: 'amplifies', dampens: 'dampens',
  evidence_for: 'evidence for', contradicts: 'speaks against', rests_on: 'rests on', varies: 'varies', part_of: 'part of',
  responds_to: 'responds to', backcasts_to: 'works back from', favours: 'favours', tests: 'tests',
};
export const isCausal = (verb) => CAUSAL_VERBS.includes(verb);

// ---------------------------------------------------------------------------------------------
// Authors
// ---------------------------------------------------------------------------------------------

// Core agents plus specialists. `id` is stable and used as author.id for agent-made items.
export const AGENTS = {
  orchestrator: { id: 'orchestrator', name: 'FutureThing', role: 'Frames the question, hands out tasks, summarises.' },
  scout: { id: 'scout', name: 'Scout', role: 'Looks for signals of change in public sources (STEEP).' },
  systems: { id: 'systems', name: 'Systems', role: 'Traces consequences, dependencies and feedback loops.' },
  scenarios: { id: 'scenarios', name: 'Scenarios', role: 'Finds critical uncertainties, drafts contrasting worlds, wildcards.' },
  narrator: { id: 'narrator', name: 'Narrator', role: 'Makes a selected world tangible: a person, a day, an artefact.' },
  critic: { id: 'critic', name: 'Critic', role: 'Looks for hidden premises, unsupported leaps and absent voices.' },
  strategist: { id: 'strategist', name: 'Strategist', role: 'Works back from a chosen future to conditions and actions.' },
};
// Perspectives that method packs add (decision: options, advocate, recommender; research:
// hypothesiser, methodologist, analyst). Names here are the default; a pack may describe the
// same id with a method-specific role (see methods/index.js agentOf()).
for (const pack of PACKS) {
  for (const a of pack.agents || []) if (!AGENTS[a.id]) AGENTS[a.id] = { id: a.id, name: a.name, role: a.role };
}
for (const a of STUDIO_AGENTS) AGENTS[a.id] = a; // methods made in the Studio: their settings name them
export const CORE_AGENTS = ['scout', 'systems', 'scenarios', 'narrator', 'critic'];

/** @typedef {{ kind: 'agent'|'person', id: string, name: string }} Author */

// ---------------------------------------------------------------------------------------------
// Session settings
// ---------------------------------------------------------------------------------------------

export const PHASES = ['explore', 'imagine', 'strategise']; // the futures method's phases; others: METHODS[id].phases
export const METHOD_IDS = PACKS.map((m) => m.id);
export const INTENTS = ['speculation', 'critique', 'innovation'];
export const MODES = ['draft', 'workshop']; // draft: runs rounds within a limit. workshop: waits for the facilitator.

/**
 * @typedef {Object} Settings
 * @property {number} now        current year, e.g. 2026
 * @property {number} horizon    e.g. 2040
 * @property {string} method     a method pack id (METHOD_IDS), default 'futures', or 'studio'
 * @property {object} [studio]    with 'studio': the method itself (methods/studio.js)
 * @property {string} phase      one of the method's phase ids (futures: PHASES)
 * @property {string} intent     one of INTENTS
 * @property {string} mode       one of MODES
 * @property {boolean} paused    true stops new agent contributions immediately
 * @property {string[]} muted    agent ids the facilitator muted
 */
export const DEFAULT_SETTINGS = { now: 2026, horizon: 2040, phase: 'explore', intent: 'speculation', mode: 'draft', paused: false, muted: [], method: 'futures' };

// ---------------------------------------------------------------------------------------------
// Graph records
// ---------------------------------------------------------------------------------------------

/**
 * @typedef {Object} Source
 * @property {string} publisher
 * @property {string} [url]
 * @property {string} [location]   document location when there is no URL
 * @property {string} [passage]    the relevant passage, verbatim
 * @property {string} [observed]   observation date if known (ISO date or year)
 * @property {string} retrieved    ISO date
 * @property {'unverified'|'attached'|'checked'} state
 *
 * @typedef {Object} GraphNode
 * @property {string} id           stable, e.g. "n_8f3k2a"; the idea is always "idea"
 * @property {string} type         one of NODE_TYPES
 * @property {string} text         the claim, short (agents: max ~14 words)
 * @property {string} [detail]     longer text (narratives, artefact copy, reasons)
 * @property {number} [year]       time axis: the time the claim is about; signals: observation year; undated -> tray
 * @property {number} [stage]      stages axis (decision, research): index into method.axis.stops; unplaced -> tray
 * @property {Author} author
 * @property {string} status       one of STATUSES
 * @property {boolean} [inferred]  assumption found by the Critic, awaiting confirm/dismiss
 * @property {Source} [source]     signals only
 * @property {string} [band]       scenarios only: one of BANDS
 * @property {string} [bandReason] scenarios only: one line
 * @property {{by: Author, at: string}[]} [bandMoves]   who moved the band and why (latest last)
 * @property {{by: Author, at: string}[]} [prefs]       gold star: who prefers this future
 * @property {Objection[]} [objections]
 * @property {string} branch       'main' or a compare branch id
 * @property {number} version      1-based; bumps on every update
 * @property {boolean} [protected] true after a human edit; agents may propose but not overwrite
 * @property {string} [prompt]     id of the chat message or action that caused it
 *
 * @typedef {Object} GraphEdge
 * @property {string} id
 * @property {string} from
 * @property {string} to
 * @property {string} verb         one of VERBS
 * @property {string} [because]    required (non-empty) for causal verbs
 * @property {string[]} assumptions  ids of assumption nodes it rests on (causal: may be empty only if evidence is not)
 * @property {string[]} evidence     ids of signal nodes it rests on
 * @property {Author} author
 * @property {string} status
 * @property {Objection[]} [objections]
 * @property {string} branch
 * @property {number} version
 * @property {string} [prompt]
 *
 * @typedef {Object} Objection
 * @property {string} id
 * @property {Author} by
 * @property {string} text         "Our local branch has a sewing machine…"
 * @property {string} [premise]    answer to "what would have to be true for it to follow?" -> becomes an assumption
 * @property {string} at
 */

// ---------------------------------------------------------------------------------------------
// Operations: the only way the graph changes. Append-only log, one envelope per accepted op.
// ---------------------------------------------------------------------------------------------

export const OPS = [
  'add_node',       // { node }                     node without version/status: server fills defaults
  'add_edge',       // { edge }
  'update_node',    // { id, patch, baseVersion }   patch: subset of text, detail, year, stage, band, bandReason, status, inferred, source
  'update_edge',    // { id, patch, baseVersion }   patch: subset of because, verb, assumptions, evidence, status
  'object',         // { target: {kind:'node'|'edge', id}, objection }        marks target contested
  'prefer',         // { id, on: boolean }          star / unstar a scenario for the acting person
  'move_band',      // { id, band, reason }
  'supersede',      // { id, kind:'node'|'edge', by?: string }   hide from the current view; stays in replay
  'restore',        // { id, kind }                 undo of supersede
  'set_settings',   // { patch }                    method, phase, horizon, intent, mode, paused, muted
  'branch',         // { branch: {id, base:'main', changed: assumptionId, replacement: string, label} }
  'resolve_branch', // { branch, keep: 'original'|'variant'|'both' }
];

/**
 * @typedef {Object} OpEnvelope
 * @property {number} seq          server-assigned, strictly increasing per session
 * @property {string} opId         client- or agent-chosen idempotency key; a retried op with a seen opId is ignored
 * @property {Author} actor
 * @property {string} branch       'main' unless inside a comparison
 * @property {string} at           ISO time
 * @property {string} [prompt]     message id or action id that led to it
 * @property {number} [round]
 * @property {Object} op           { type: one of OPS, ...fields }
 */

// ---------------------------------------------------------------------------------------------
// Chat messages (left pane). Separate from the graph, linked by ids.
// ---------------------------------------------------------------------------------------------

/**
 * @typedef {Object} ChatMessage
 * @property {string} id
 * @property {'person'|'orchestrator'|'agent'|'system'} role
 * @property {Author} author
 * @property {string} text
 * @property {string[]} [selection]     node/edge ids the person brought into the message ("on a link")
 * @property {string[]} contributions   node/edge ids this message produced (agent lines grow as items arrive)
 * @property {string} [anchor]          the one node the thread line points at (defaults to first contribution)
 * @property {number} [round]
 * @property {'streaming'|'done'|'error'|'cancelled'} [state]  agent lines stream
 * @property {{kind: string, label: string, params?: Object}[]} [actions]   buttons, e.g. Compare / Keep as it is
 * @property {string} at
 */

// ---------------------------------------------------------------------------------------------
// WebSocket messages. JSON text frames: { t: <type>, ...payload }.
// ---------------------------------------------------------------------------------------------

export const C2S = {
  hello: 'hello',       // { session?: string, name: string, role?: 'facilitator'|'participant' }
  send: 'send',         // { text, selection?: string[], clientId }        a chat message ("What if…")
  action: 'action',     // { kind: one of ACTIONS, target?: string|string[], params?: Object, clientId }
  op: 'op',             // { op, opId, baseSeq? }                          direct human edit (edit, prefer, move_band, supersede…)
  pause: 'pause',       // {}
  resume: 'resume',     // {}
  settings: 'settings', // { patch }
  presence: 'presence', // { selection?: string[], camera?: Object }      never enters the decision history
};

export const S2C = {
  welcome: 'welcome',   // { session, you: Author, settings, snapshot: { seq, nodes, edges }, messages, presence }
  ops: 'ops',           // { batch: OpEnvelope[] }                         clients apply in seq order
  message: 'message',   // { message: ChatMessage }                        new or replaced (same id) message
  agent: 'agent',       // { agent, state: 'idle'|'thinking'|'writing'|'done'|'error'|'muted', round, count, note? }
  round: 'round',       // { round, state: 'started'|'closing'|'done'|'cancelled', question, focus?, summary? }
  compare: 'compare',   // { branch, changed, replacement, groups: { holds: id[], review: id[], fails: id[] }, regenerated: id[], state: 'walking'|'regenerating'|'ready', stopped?: true when paused before every claim was rewritten }
  metrics: 'metrics',   // { sentAt, firstContributionMs?, firstDraftMs?, missing?: string[] }
  presence: 'presence', // { people: {id, name, selection?}[] }
  error: 'error',       // { message, opId?, clientId? }
};

// Branch controls from the concept, sent as C2S.action { kind }.
export const ACTIONS = [
  'expand',     // target node: add 3–5 possible effects
  'critique',   // target node|edge: counterexample, missing stakeholder, failing condition
  'object',     // target edge|node, params { text, premise? }: "I don't think that follows"
  'compare',    // target assumption id (or edge id -> its assumption), params { replacement }
  'keep',       // params { branch, keep: 'original'|'variant'|'both' }
  'connect',    // target [a, b]: propose a relationship with explanation, for review
  'wildcard',   // params { text? }: a disruptive event; scenarios respond
  'tangible',   // target scenario: persona + everyday situation + artefact
  'prefer',     // target scenario
  'backcast',   // target scenario: conditions, milestones, a first action
  'scenarios',  // params { method: 'matrix'|'arcs' }: generate a scenario set
  'comment',    // target, params { text, ask?: boolean }   ask=true requests an agent reply
];
// Method actions (decision: options, premortem, weigh, recommend; research: hypotheses, design-test,
// synthesise). Which actions a session offers: METHODS[settings.method].actions.
for (const pack of PACKS) for (const a of pack.actions || []) if (!ACTIONS.includes(a)) ACTIONS.push(a);

// ---------------------------------------------------------------------------------------------
// Agent output: what the LLM streams. One JSON object per line (NDJSON), parsed line by line,
// validated, then turned into ops by the server. Local refs let a line point at an item made
// earlier in the same stream. `ref`, `from`, `to`, `assumes`, `evidence` accept a local ref,
// an existing node id, or "idea".
//
//   {"t":"node","ref":"c1","type":"consequence","text":"…","year":2031,"detail":"…"}
//   {"t":"node","ref":"s1","type":"signal","text":"…","year":2025,"source":{"publisher":"…","url":"…","passage":"…","observed":"2025"}}
//   {"t":"node","ref":"sc1","type":"scenario","text":"The night van","detail":"…","year":2040,"band":"plausible","bandReason":"…"}
//   {"t":"node","ref":"a1","type":"assumption","text":"Every branch stocks what its neighbours need","inferred":true}
//   {"t":"node","ref":"o1","type":"option","text":"…","stage":1}          stages axis: "stage" instead of "year"
//   {"t":"edge","from":"idea","to":"c1","verb":"may_lead_to","because":"…","assumes":["a1"],"evidence":["s1"]}
//   {"t":"say","text":"one short line for the chat"}
//
// A causal edge whose condition is not on the map yet must be preceded by the assumption line.
// ---------------------------------------------------------------------------------------------

export const AGENT_LINE_TYPES = ['node', 'edge', 'say'];

// ---------------------------------------------------------------------------------------------
// Client layout notes (layered top-to-bottom DAG graph). Positions are derived, never stored.
//   - Height: the method's axis runs downwards. methods/index.js axisPos(node, settings) gives 0..1
//     (time: settings.now -> top, settings.horizon -> bottom; stages: first stop -> top) and
//     axisTicks(settings) the labelled rows. Unplaced items (axisPos null and nothing inferable from
//     their first parent) go to the tray above Now.
//   - Horizontal layout: ground-family pillars sit left, future-family pillars center-right; deeper
//     descendants align near their parents' barycenter with deterministic sibling spread and
//     collision avoidance.
//   - Scenarios form a 2x2 board below the horizon when two uncertainties vary >= 2 scenarios,
//     otherwise a row ordered by plausibility band.
// ---------------------------------------------------------------------------------------------

// Small helpers shared by both sides.
export const nowIso = () => new Date().toISOString();
export function shortId(prefix = 'n') {
  const a = 'abcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < 7; i++) s += a[Math.floor(Math.random() * a.length)];
  return `${prefix}_${s}`;
}
