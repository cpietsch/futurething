// What a stream leaves open when it ends before its time (Pause, a newer question, a lost connection,
// the time limit, a reload): chat lines still being written, agents at work, a round, a Compare. The
// server closes them itself where it can. On Vercel nobody is left to do it, so the browser does, in
// the server's own words: nothing may look busy when nothing is running.
import { S2C, nowIso } from '/shared/protocol.js';

const BUSY = new Set(['thinking', 'writing']);
const RUNNING = new Set(['started', 'closing']);
const ended = (m) => ({ ...m, state: 'cancelled', text: m.text || 'Stopped.' });

/** The id of the line with this choice: the same in every tab, and gone when the Compare goes on after all. */
export const stoppedOffer = (branch) => `m_stopped_${branch}`;

/** The choice a cut-off Compare still owes: it stands with what was rewritten so far. */
function keepOffer(branch, round, anchor) {
  const keep = (label, which) => ({ kind: 'keep', label, params: { branch, keep: which } });
  return {
    id: stoppedOffer(branch), role: 'orchestrator', author: { kind: 'agent', id: 'orchestrator', name: 'FutureThing' }, state: 'done',
    text: 'Stopped before every claim was rewritten. Both versions stay on the map until you choose.',
    actions: [keep('Keep both', 'both'), keep('Keep the original', 'original'), keep('Keep the change', 'variant')],
    contributions: [], at: nowIso(), ...(round === undefined ? {} : { round }), ...(anchor ? { anchor } : {}),
  };
}

/** Follows one stream. close() gives the messages that end what the stream itself did not. */
export function openWork() {
  const lines = new Map(), agents = new Map(), rounds = new Map(), compares = new Map();
  let round; // of the latest line
  const keep = (map, key, value, open) => { if (open) map.set(key, value); else map.delete(key); };
  return {
    note(msg) {
      if (msg.t === S2C.message) { round = msg.message.round ?? round; keep(lines, msg.message.id, msg.message, msg.message.state === 'streaming'); }
      if (msg.t === S2C.agent) keep(agents, msg.agent, msg, BUSY.has(msg.state));
      if (msg.t === S2C.round) keep(rounds, msg.round, msg, RUNNING.has(msg.state));
      if (msg.t === S2C.compare) keep(compares, msg.branch, msg, msg.state !== 'ready');
    },
    /** The latest word on everything that is still at work. */
    get open() { return [...rounds.values(), ...agents.values(), ...compares.values(), ...[...lines.values()].map((message) => ({ t: S2C.message, message }))]; },
    get isOpen() { return this.open.length > 0; },
    isBusy: (agent) => agents.has(agent),
    /** @param {(agent: string) => boolean} busyElsewhere  another stream has this agent at work */
    close(busyElsewhere = () => false) {
      return [
        ...[...lines.values()].map((m) => ({ t: S2C.message, message: ended(m) })),
        ...[...agents.values()].filter((a) => !busyElsewhere(a.agent)).map((a) => ({ ...a, state: 'idle' })),
        ...[...rounds.values()].map((r) => ({ t: S2C.round, round: r.round, question: r.question, state: 'cancelled' })),
        ...[...compares.values()].flatMap((c) => [{ ...c, state: 'ready', stopped: true }, { t: S2C.message, message: keepOffer(c.branch, round, c.changed) }]),
      ];
    },
  };
}

/** The chat of a kept map, as it stands when nobody is working on it any more. */
export function settledMessages({ snapshot, messages }) {
  const offered = new Set((messages || []).flatMap((m) => (m.actions || []).filter((a) => a.kind === 'keep').map((a) => a.params?.branch)));
  const owed = (snapshot?.branches || []).filter((b) => !(b.keep || b.resolved) && !offered.has(b.id));
  return [...(messages || []).map((m) => (m.state === 'streaming' ? ended(m) : m)), ...owed.map((b) => keepOffer(b.id, undefined, b.changed))];
}

/** The orchestrator hands a round back with a line of its own; the one with a task only frames the question. */
const handsBack = (m) => m.role === 'orchestrator' && (!m.task || m.task === 'orchestrator:summary') && !m._synthetic;

/** The latest question of a kept map whose round was never handed back, or null. A question is the first
 *  message, or one the orchestrator framed: a comment, or a button on a card, has no hand-back to miss. */
export function unfinishedDraft(messages) {
  const first = messages.find((m) => m.role === 'person');
  const framed = new Set(messages.filter((m) => m.task === 'orchestrator:frame').map((m) => m.round));
  const asked = messages.filter((m) => m.role === 'person' && m.round && (m === first || framed.has(m.round))).at(-1);
  return asked && !messages.some((m) => handsBack(m) && m.round === asked.round) ? asked : null;
}

/** The latest question whose round was stopped and that nothing has answered since; null while anything runs. */
export function stoppedQuestion({ messages, rounds }) {
  if (messages.some((m) => m._local || m.state === 'streaming') || [...rounds.values()].some((r) => RUNNING.has(r.state))) return null;
  const stopped = (m) => { const r = rounds.get(m.round); return r?.state === 'cancelled' && r.question === m.text; };
  const asked = messages.filter((m) => m.role === 'person' && stopped(m)).at(-1);
  if (!asked) return null;
  // Later rounds count when they brought something; a Compare or a remark on one link is no answer to it.
  const answers = (m) => handsBack(m) && (m.round === asked.round
    || (m.round > asked.round && m.contributions?.length && !m.actions?.some((a) => a.kind === 'keep')));
  return messages.some(answers) ? null : asked;
}
