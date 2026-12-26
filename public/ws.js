// Client transport: uses WebSocket (/ws) when running the Node server, or streaming SSE
// (/api/run) automatically when deployed on Vercel (detected via /api/health).
import { C2S, S2C, nowIso, shortId } from '/shared/protocol.js';
import { serverView } from './changes.js';
import { copyMap, loadMap, saveMap } from './saved.js';
import { unpackMap } from './share.js';
import { openWork, settledMessages, unfinishedDraft } from './settle.js';
import { joinTabs } from './tabs.js';

// Close codes from server/index.js: the page's address is not the server's, the passcode is missing
// or old, this copy is not open, or it has no room right now (the reason says why).
const CLOSE_ORIGIN = 4400;
const CLOSE_PASSCODE = 4401;
const CLOSE_REFUSED = 4403;
const CLOSE_BUSY = 1013;
const WRONG_ORIGIN = 'The address of this page is not the one the server knows. If you run it behind a proxy, pass on the Host header.';
const SILENCE_MS = 30000; // api/run.js says something every 10 seconds, however long the agents think
const CUT_OFF = 'The connection was lost before this was finished. What is on the map stays.';
const isValidSession = (id) => typeof id === 'string' && /^s_[a-z0-9]{4,24}$/.test(id);
const isValidPerson = (id) => typeof id === 'string' && /^p_[a-z0-9]{4,24}$/.test(id);

/**
 * @param {{ onMessage: (msg: object) => void, onState: (s: 'connecting'|'open'|'closed'|'offline') => void,
 *           hello: () => object, snapshot: () => object, link?: string | null,
 *           onArrival?: (how: 'copy'|'broken'|'elsewhere') => void, onUnkept?: () => void,
 *           onLocked?: (info: { access: 'passcode'|'closed', reason?: string }) => Promise<void> }} opts
 *   link: the map a shared link carries (share.js); onArrival: it was opened as a copy, could not be
 *   read, or the address names a map this browser does not have; onUnkept: this browser refuses to
 *   keep maps; onLocked: the server wants a passcode, resolves when this browser has signed in
 */
export function connect({ onMessage, onState, hello, snapshot, link = null, onArrival = () => {}, onUnkept = () => {}, onLocked = () => new Promise(() => {}) }) {
  const queue = [];
  let mode = 'probing'; // 'probing' | 'ws' | 'sse'
  let closed = false;

  // WebSocket state
  let sock = null;
  let welcomed = false; // until then the server may still refuse this connection, and drop what it was sent
  let everWelcomed = false;
  let delay = 250;
  let timer = null;

  // SSE state
  let sseSession = null;
  let sseYou = null;
  let sseSeq = 0;
  const streams = new Set(); // requests being answered: { run, frame, asks, since, ctl, work, news }
  let tabs = null;      // the other tabs with this map, or null where they cannot be reached
  let meeting = false;  // they were asked for the map as it is now, and nothing goes out before they answer
  let behind = false;   // they have a map this tab could not show yet
  let version = null;   // of the kept map, as this tab last read or wrote it
  let full = false;     // the last change could not be kept: the kept map is older than the one here
  let offline = false;
  let offlineTimer = null;
  let saveTimer = null;
  let refused = false; // this browser does not keep maps, and was reported

  /** What the server says about this visitor: its transport, and whether a passcode is needed. */
  const health = () => fetch('/api/health', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);

  /** Ask for the passcode if the server still wants one (another tab may have signed in). True when it was asked. */
  async function unlock(info) {
    const now = info || await health();
    if (!now || now.access === 'ok') return false;
    await onLocked(now);
    return true;
  }

  /** A first draft that nobody will finish: its round is over. */
  function tellCut(messages) {
    const cut = unfinishedDraft(messages);
    if (cut) onMessage({ t: S2C.round, round: cut.round, state: 'cancelled', question: cut.text });
  }

  function rawWs(obj) { sock.send(JSON.stringify(obj)); }

  function openWs() {
    mode = 'ws';
    onState('connecting');
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    welcomed = false;
    sock = new WebSocket(`${proto}//${location.host}/ws`);
    sock.addEventListener('open', () => rawWs({ t: C2S.hello, ...hello() }));
    sock.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { console.warn('[ws] bad frame'); return; }
      onMessage(msg);
      if (msg.t !== S2C.welcome || welcomed) return;
      welcomed = everWelcomed = true;
      delay = 250;
      writeSessionToUrl(msg.session);
      onState('open');
      if (link) { link = null; onArrival('broken'); } // links that carry a map belong to the other kind of server
      // This server goes on without the page, so an unfinished draft was only stopped if it says so.
      const all = msg.messages || [];
      if (!all.some((m) => m.state === 'streaming') && (msg.settings?.paused || all.some((m) => m.state === 'cancelled'))) tellCut(all);
      while (queue.length && sock.readyState === WebSocket.OPEN) rawWs(queue.shift());
    });
    sock.addEventListener('close', async (ev) => {
      welcomed = false;
      onState('closed');
      if (closed) return;
      if (ev.code === CLOSE_ORIGIN) await onLocked({ access: 'closed', reason: WRONG_ORIGIN });
      if (ev.code === CLOSE_BUSY) onMessage({ t: S2C.error, message: `${ev.reason || 'The server is busy.'} Trying again.`, opId: 'busy' });
      if (ev.code === CLOSE_PASSCODE || ev.code === CLOSE_REFUSED) {
        if (await unlock()) delay = 250; // signed in just now: go on at once
        if (closed) return;
      }
      // Never let in so far: perhaps this is no WebSocket server and only the first question about it got lost.
      timer = setTimeout(everWelcomed ? openWs : start, delay * (0.5 + Math.random())); // a whole class must not come back in step
      delay = Math.min(delay * 2, 5000);
    });
    sock.addEventListener('error', () => { /* close follows */ });
  }

  function scheduleSave() {
    if (mode !== 'sse' || saveTimer) return;
    // A new map at once: until the address names it, a reload would lead to an empty page.
    if (!refused && sessionInUrl() !== sseSession) return save();
    saveTimer = setTimeout(save, 150);
  }

  function save() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const next = tabs ? shortId('v') : undefined;
    const ok = saveMap(sseSession, { ...currentMap(), ...(next && { version: next }) });
    full = !ok;
    version = ok ? next : loadMap(sseSession)?.version;
    // The address names a map only once this browser has it: else a reload would ask for one that never was.
    if (ok) writeSessionToUrl(sseSession); else unkept();
  }
  function currentMap() {
    const { messages, ...cur } = snapshot();
    return { snapshot: { ...cur, seq: sseSeq }, messages: messages || [] };
  }
  function unkept() { if (!refused) { refused = true; onUnkept(); } }

  /** The map to begin with: the one a shared link carries, the one the address names, or an empty one. */
  async function arrive(session) {
    if (link) {
      const map = await unpackMap(link);
      return { map, how: map ? 'copy' : 'broken', id: map && copyMap(map) };
    }
    const map = isValidSession(session) ? loadMap(session) : null;
    return { map, how: session && !map ? 'elsewhere' : null, id: map && session };
  }

  async function startSse() {
    const h = hello() || {};
    const { map: saved, how, id } = await arrive(h.session);
    if (closed) return;
    mode = 'sse';
    sseSession = id || shortId('s');
    writeSessionToUrl(id);
    const pid = isValidPerson(h.personId) ? h.personId : shortId('p');
    const name = typeof h.name === 'string' && h.name.trim() ? h.name.trim().slice(0, 60) : 'Guest';
    sseYou = { kind: 'person', id: pid, name };

    tellCut(open(saved)); // the page was left or reloaded in the middle of it
    meetTabs(!!saved && !how);
    onState('open');
    if (how) onArrival(how);
    if (saved && !id) unkept();

    if (!meeting) met();
  }

  /** Show a kept map, or an empty one; or, while others are at work on it, the map as it is in another tab. */
  function open(saved, inProgress = false) {
    if (!inProgress) version = saved?.version;
    const savedSnap = saved?.snapshot || {};
    sseSeq = Number.isInteger(savedSnap.seq) && savedSnap.seq >= 0 ? savedSnap.seq : 0;
    const messages = !saved ? [] : inProgress ? saved.messages : settledMessages(saved);

    onMessage({
      t: S2C.welcome,
      session: sseSession,
      you: sseYou,
      // With what was picked while the page was still connecting: the first question goes out with it.
      settings: Object.assign({}, savedSnap.settings, ...queue.filter((f) => f.t === C2S.settings).map((f) => f.patch)),
      snapshot: {
        seq: sseSeq,
        nodes: Array.isArray(savedSnap.nodes) ? savedSnap.nodes : [],
        edges: Array.isArray(savedSnap.edges) ? savedSnap.edges : [],
        branches: Array.isArray(savedSnap.branches) ? savedSnap.branches : [],
      },
      messages,
      presence: { people: [{ id: sseYou.id, name: sseYou.name, role: hello().role || 'facilitator', selection: [] }] },
      metrics: null,
    });
    return messages;
  }

  /** The kept map went on without this page (a tab that cannot talk, or one that is closed by now): show it as it is now. */
  function follow() {
    const map = mode === 'sse' && !closed && !streams.size && loadMap(sseSession);
    return map ? open(map) : [];
  }

  const busy = (agent) => [...streams].some((s) => s.work.isBusy(agent)) || !!tabs?.isBusy(agent);
  /** @param {boolean} known  other tabs may have this map: it is not new */
  function meetTabs(known) {
    tabs = joinTabs(sseSession, {
      show, busy, stop, give: currentMap,
      alone() { if (!saveTimer && loadMap(sseSession)?.version !== version) tellCut(follow()); }, // waiting to be kept: this one is newer
      running: () => [...streams].map(({ run, work }) => ({ run, msgs: work.open })),
      take(map, running) {
        if (streams.size) { add(map); behind = true; return false; } // it would take away what is just arriving here
        const cut = unfinishedDraft(open(map, true));
        if (cut && !running.some((m) => m.t === S2C.round && m.round === cut.round)) tellCut(map.messages);
        scheduleSave();
        return true;
      },
    });
    meeting = known && !!tabs;
    if (meeting) tabs.ask().then(met);
  }
  /** Of a map from another tab only what is not here at all: nothing is ever deleted, so this tab has missed it. */
  function add(map) {
    const here = currentMap(), missed = (list, known) => list.filter((x) => x.state !== 'streaming' && !known.some((y) => y.id === x.id)); // a line still being written comes whole later
    const changes = Object.fromEntries(['nodes', 'edges', 'branches'].map((k) => [k, missed(map.snapshot[k], here.snapshot[k]).map((item) => ({ id: item.id, item }))]));
    show({ t: S2C.ops, batch: [{ opId: shortId('op'), actor: sseYou, branch: 'main', at: nowIso(), changes }] });
    for (const message of missed(map.messages, here.messages)) show({ t: S2C.message, message });
  }
  /** This tab has the map as it is now: what was sent meanwhile goes out with it. */
  function met() { meeting = false; while (queue.length) sendSse(queue.shift()); }

  /** Something that happened on the map, from a request of this tab or of another one. */
  function show(msg) {
    if (msg.t === S2C.ops) for (const env of msg.batch) env.seq = ++sseSeq;
    onMessage(msg);
    scheduleSave();
  }
  /** The same, from this tab: the others show it too. */
  function pass(msg, run) { tabs?.tell(msg, run); show(msg); }

  /** Stop what agents do for this tab: everything, or the questions asked before `since`. */
  function stop(what, since) {
    const older = ([at, tab]) => at < since[0] || (at === since[0] && tab < since[1]);
    for (const s of streams) if (what === 'asks' ? s.asks && older(s.since) : usesAgents(s.frame)) s.ctl.abort();
  }

  // Nothing holds a connection open here, so the first request that fails tells. Then look again now and then.
  function setOffline() {
    if (offline || closed) return;
    offline = true;
    onState('offline');
    offlineTimer = setTimeout(lookAgain, 1000);
  }
  function setOnline() {
    if (!offline) return;
    offline = false;
    clearTimeout(offlineTimer);
    onState('open');
  }
  async function lookAgain() {
    clearTimeout(offlineTimer);
    if (!offline || closed) return;
    if (await health()) setOnline();
    else if (offline) offlineTimer = setTimeout(lookAgain, 5000);
  }

  /** One request with the map as it is now: the server keeps nothing between requests. */
  async function post(stream) {
    const { snapshot: cur, messages } = currentMap();
    stream.news = serverView(cur);
    const res = await fetch('/api/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        session: sseSession,
        you: sseYou,
        snapshot: cur,
        round: Math.max(0, ...messages.map((m) => m.round || 0)),
        request: stream.frame,
      }),
      signal: stream.ctl.signal,
    });
    setOnline();
    return res;
  }

  /** The messages of one answer, as they arrive; null for a sign of life in between. */
  async function* read(body) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      // A phone that loses its network in the middle hears neither data nor an end.
      let silence;
      const { done, value } = await Promise.race([reader.read(),
        new Promise((_, fail) => { silence = setTimeout(fail, SILENCE_MS, new Error('no sign of life')); })])
        .finally(() => clearTimeout(silence));
      buf += done ? '\n' : decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line.startsWith(':')) yield null;
        if (!line.startsWith('data:')) continue;
        let msg = null;
        try { msg = JSON.parse(line.slice(5)); } catch { /* cut off in the middle of a line */ }
        if (msg) yield msg;
      }
      if (done) return;
    }
  }

  const usesAgents = (frame) => frame.t === C2S.send || frame.t === C2S.action;
  /** A remark about exactly one link is a challenge to that link: the round in progress goes on beside it. */
  const onOneLink = (frame) => frame.selection?.length === 1 && (snapshot().edges || []).some((e) => e.id === frame.selection[0]);

  async function sendSse(frame) {
    if (frame.t === C2S.presence) return;
    // Settings and Pause are marks on the map, which this browser keeps: nothing to ask the server, only what is on its way must stop.
    if ([C2S.settings, C2S.pause, C2S.resume].includes(frame.t)) {
      const patch = frame.patch || { paused: frame.t === C2S.pause };
      if (patch.paused) { stop('agents'); tabs?.stop('agents'); }
      const fields = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, [undefined, v]])); // a person's change counts, whatever was there
      pass({ t: S2C.ops, batch: [{ opId: shortId('op'), actor: sseYou, branch: 'main', at: nowIso(), changes: { settings: { fields, lists: {} } } }] });
      return;
    }
    const asks = frame.t === C2S.send && !onOneLink(frame);
    const since = [Date.now(), tabs?.id];
    if (asks) { for (const s of streams) if (s.asks) s.ctl.abort(); tabs?.stop('asks', since); } // a new question replaces the one before

    const stream = { run: shortId('r'), frame, asks, since, ctl: new AbortController(), work: openWork() };
    const { run, ctl, work } = stream;
    streams.add(stream);
    let fault = null; // why this ended without doing all it was asked
    let heard = false;
    try {
      let res = await post(stream);
      if (res.status === 401) { // the cookie ran out, or the passcode changed: ask, then send it again
        await unlock();
        res = await post(stream);
      }
      if (!res.ok || !res.body) {
        const why = await res.json().catch(() => null);
        fault = { message: why?.error || 'The server could not do this. Try again in a moment.' };
        return;
      }
      for await (const msg of read(res.body)) {
        if (!streams.has(stream)) return; // the page was left
        if (!msg) { tabs?.alive(run); continue; }
        heard = true;
        if (msg.t === S2C.error) { if (msg.code === 'time_limit') fault = msg; else onMessage(msg); continue; } // the first is said once everything is closed
        if (msg.t === S2C.ops) msg.batch = msg.batch.map(stream.news);
        work.note(msg);
        pass(msg, run);
      }
      if (work.isOpen || (!heard && usesAgents(frame))) fault ||= { code: 'cut', message: CUT_OFF };
    } catch (err) {
      if (closed) return;
      if (err?.name === 'AbortError') fault = {}; // stopped from here: nothing to explain
      else {
        console.warn('[sse] stream error', err);
        fault = heard ? { code: 'cut', message: CUT_OFF } : { code: 'offline', message: 'No connection.' };
        ctl.abort();
        setOffline();
      }
    } finally {
      finish(stream, fault);
    }
  }

  /** End what a request leaves open, here and in the other tabs. */
  function finish(stream, fault) {
    if (!streams.delete(stream) || closed) return;
    const { run, frame, work } = stream;
    for (const msg of work.close(busy)) pass(msg, run);
    tabs?.end(run);
    // The names let the page give back what was typed, if none of it arrived.
    if (fault) onMessage({ ...fault, t: S2C.error, clientId: frame.clientId, opId: frame.opId });
    scheduleSave();
    if (behind && !streams.size) { behind = false; tabs.ask(); }
  }

  function send(obj) {
    if (mode === 'ws') {
      if (welcomed && sock.readyState === WebSocket.OPEN) rawWs(obj); else queue.push(obj);
    } else if (mode === 'sse' && !meeting) {
      sendSse(obj);
    } else {
      queue.push(obj);
    }
  }

  function rehello() {
    if (mode === 'ws' && welcomed && sock.readyState === WebSocket.OPEN) rawWs({ t: C2S.hello, ...hello() });
  }

  function close() {
    closed = true;
    clearTimeout(timer);
    clearTimeout(offlineTimer);
    if (saveTimer) save();
    for (const s of streams) s.ctl.abort();
    tabs?.close();
    sock?.close();
  }

  async function start() {
    onState('connecting');
    const info = await health();
    if (info?.access && info.access !== 'ok') await unlock(info);
    if (closed) return;
    if (info?.transport === 'sse') startSse();
    else openWs();
  }
  start();

  window.addEventListener('online', lookAgain);
  // A map without a version comes from a tab that cannot talk to this one.
  window.addEventListener('storage', (ev) => { if (ev.key === `ft-session:${sseSession}` && !loadMap(sseSession)?.version) follow(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !streams.size && !meeting) tabs?.ask(); }); // a phone puts hidden tabs to sleep
  // Leaving the page must not lose the last lines that arrived, nor leave the other tabs waiting for more.
  window.addEventListener('pagehide', () => {
    for (const s of [...streams]) { s.ctl.abort(); finish(s, {}); }
    if (saveTimer) save();
    tabs?.close();
    tabs = null;
  });
  window.addEventListener('pageshow', (ev) => { if (ev.persisted && mode === 'sse') { const v = loadMap(sseSession)?.version; if (v !== version || (!v && !full)) tellCut(follow()); meetTabs(true); } });

  return { send, rehello, close, get transport() { return mode; } };
}

/** The session id lives in ?s= so a reload or a shared link reopens the same map. */
export function sessionFromUrl() { return new URLSearchParams(location.search).get('s') || undefined; }

const sessionInUrl = () => new URL(location.href).searchParams.get('s') || null;
function writeSessionToUrl(id) {
  const u = new URL(location.href);
  if (sessionInUrl() === id) return;
  if (id) u.searchParams.set('s', id); else u.searchParams.delete('s');
  history.replaceState(history.state, '', u); // an open Outline or Compare has its entry there
}
