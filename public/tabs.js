// One map open in several tabs. On Vercel the browser holds the only copy, and whichever tab writes last
// must have all of it. So each tab passes on what its own requests bring, and one that comes later or was
// asleep asks the others for the whole. No tab is in charge: closing one stops only what it did itself.
import { shortId } from '/shared/protocol.js';
import { openWork } from './settle.js';

const SILENCE_MS = 40000; // longer than a tab waits for the server (ws.js), so that it can say itself that it was cut off
const ANSWER_MS = 500;
const LATE_MS = 10000;

/** Two tabs with equal digests show the same map. */
export const digest = ({ snapshot: s, messages }) => [
  ...Object.entries(s.settings).map((x) => JSON.stringify(x)),
  ...[...s.nodes, ...s.edges].map((x) => [x.id, x.version, x.status, x.branch, x.band, x.objections?.length || 0, x.prefs?.length || 0].join()),
  ...s.branches.map((b) => [b.id, b.resolved].join()),
  ...messages.map((m) => [m.id, m.state, m.text.length, m.contributions?.length || 0].join()),
].sort().join('|');

/**
 * @param {string} session
 * @param {{ show: (msg: object) => void, stop: (what: 'asks'|'agents', since?: [number, string]) => void,
 *           give: () => { snapshot: object, messages: object[] }, running: () => { run: string, msgs: object[] }[],
 *           take: (map: object, runs: object[]) => boolean, alone: () => void, busy: (agent: string) => boolean }} o
 *   show: a message another tab got; stop: another tab wants what runs here stopped, as far as it is older;
 *   give, running: this tab's map, and what it has at work; take: the map as another tab has it, false when
 *   it cannot be shown now; alone: nobody answered
 * @returns null where tabs cannot talk to each other (Safari before 15.4)
 */
export function joinTabs(session, o) {
  if (typeof BroadcastChannel === 'undefined') return null;
  const id = shortId('t');
  const channel = new BroadcastChannel(`ft-map:${session}`);
  const runs = new Map(); // what other tabs have at work: run -> { from, work, timer }
  let asking = null;      // since this tab asked for the map: { ask, timer, met, late, heard: what was said meanwhile, here too, later: who asked meanwhile }
  let asks = 0;           // a tab that slept answers every question it missed: only the answer to the last one is the map as it is now
  const say = (kind, more) => channel.postMessage({ kind, from: id, ...more });

  function forget(run) { clearTimeout(runs.get(run)?.timer); runs.delete(run); }
  /** What it left open ends here: all of it after a crash, else only an agent that was at work in two tabs. */
  function over(run) { const r = runs.get(run); forget(run); r?.work.close(o.busy).forEach(o.show); }
  /** A tab that crashed or sleeps says nothing more: then what it had at work is over here. */
  function follow(run, from) {
    const r = runs.get(run) || { from, work: openWork() };
    clearTimeout(r.timer);
    r.timer = setTimeout(over, SILENCE_MS, run);
    runs.set(run, r);
    return r;
  }
  function hear({ run, from, msg }) {
    if (run) follow(run, from).work.note(msg);
    o.show(msg);
  }

  const on = {
    news(d) { asking?.heard.push(d); hear(d); },
    alive(d) { follow(d.run, d.from); },
    end(d) { asking?.heard.push(d); over(d.run); },
    stop(d) { o.stop(d.what, d.since); },
    hello(d) {
      if (asking && !asking.late) { asking.later.push(d); return; } // this tab does not know yet itself
      const map = o.give(), at = [...o.running().map((r) => ({ ...r, from: id })), ...[...runs].map(([run, r]) => ({ run, from: r.from, msgs: r.work.open }))];
      const same = at.every((r) => r.from === d.from || d.runs.includes(r.run)) && digest(map) === d.digest;
      if (same) say('same', { to: d.from, ask: d.ask }); else say('map', { to: d.from, ask: d.ask, map, at });
    },
    same(d) { if (d.to === id && d.ask === asking?.ask) answered()?.met(); },
    map(d) {
      if (d.to !== id || !asking || d.ask !== asking.ask) return; // the first answer counts
      const { heard, met } = answered(), at = d.at.filter((r) => r.from !== id);
      met();
      if (!o.take(d.map, at.flatMap((r) => r.msgs))) return;
      for (const { run, from, msgs } of at) { follow(run, from); for (const msg of msgs) hear({ run, from, msg }); }
      for (const n of heard) if (n.from !== d.from) { if (n.kind === 'news') hear(n); else over(n.run); } // it may not have reached the tab that answered
    },
  };
  /** Then this tab goes on by itself. But one that is only slow may still answer, and it can know more. */
  function alone() {
    Object.assign(asking, { late: true, timer: setTimeout(answered, LATE_MS) });
    asking.met();
    o.alone();
    asking.later.forEach(on.hello);
  }
  function answered() { const was = asking; clearTimeout(was?.timer); asking = null; return was; }
  channel.onmessage = ({ data }) => on[data.kind]?.(data);

  return {
    id,
    /** Is the map here still the one the others have? Resolves when it is, or nobody has answered. */
    ask() {
      answered();
      const met = new Promise((ok) => { asking = { ask: ++asks, heard: [], later: [], met: ok, timer: setTimeout(alone, ANSWER_MS) }; });
      say('hello', { ask: asks, digest: digest(o.give()), runs: [...runs.keys()] });
      return met;
    },
    /** @param {string} [run]  the request it belongs to */
    tell(msg, run) { say('news', { msg, run }); asking?.heard.push({ kind: 'news', from: id, msg }); },
    alive(run) { say('alive', { run }); },
    end(run) { say('end', { run }); },
    stop(what, since) { say('stop', { what, since }); },
    isBusy: (agent) => [...runs.values()].some((r) => r.work.isBusy(agent)),
    close() { answered(); for (const run of [...runs.keys()]) forget(run); channel.close(); },
  };
}
