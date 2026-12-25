// Client transport: uses WebSocket (/ws) when running the Node server, or streaming SSE
// (/api/run) automatically when deployed on Vercel (detected via /api/health).
import { C2S, S2C, shortId } from '/shared/protocol.js';

const SESSION_KEY_PREFIX = 'ft-session:';
// Close codes from server/index.js: the page's address is not the server's, the passcode is missing
// or old, this copy is not open, or it has no room right now (the reason says why).
const CLOSE_ORIGIN = 4400;
const CLOSE_PASSCODE = 4401;
const CLOSE_REFUSED = 4403;
const CLOSE_BUSY = 1013;
const WRONG_ORIGIN = 'The address of this page is not the one the server knows. If you run it behind a proxy, pass on the Host header.';
const isValidSession = (id) => typeof id === 'string' && /^s_[a-z0-9]{4,24}$/.test(id);
const isValidPerson = (id) => typeof id === 'string' && /^p_[a-z0-9]{4,24}$/.test(id);

/**
 * @param {{ onMessage: (msg: object) => void, onState: (s: 'connecting'|'open'|'closed') => void,
 *           hello: () => object, snapshot?: () => object,
 *           onLocked?: (info: { access: 'passcode'|'closed', reason?: string }) => Promise<void> }} opts
 *   onLocked: the server wants a passcode; resolves when this browser has signed in
 */
export function connect({ onMessage, onState, hello, snapshot, onLocked = () => new Promise(() => {}) }) {
  const queue = [];
  let mode = 'probing'; // 'probing' | 'ws' | 'sse'
  let closed = false;

  // WebSocket state
  let sock = null;
  let welcomed = false; // until then the server may still refuse this connection, and drop what it was sent
  let delay = 250;
  let timer = null;

  // SSE state
  let sseSession = null;
  let sseYou = null;
  let sseSeq = 0;
  let activeRoundCtl = null;
  const activeCtls = new Set();
  let saveTimer = null;

  /** What the server says about this visitor: its transport, and whether a passcode is needed. */
  const health = () => fetch('/api/health', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);

  /** Ask for the passcode if the server still wants one (another tab may have signed in). True when it was asked. */
  async function unlock(info) {
    const now = info || await health();
    if (!now || now.access === 'ok') return false;
    await onLocked(now);
    return true;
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
      welcomed = true;
      delay = 250;
      onState('open');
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
      timer = setTimeout(openWs, delay * (0.5 + Math.random())); // a whole class must not come back in step
      delay = Math.min(delay * 2, 5000);
    });
    sock.addEventListener('error', () => { /* close follows */ });
  }

  function loadSaved(sessionId) {
    try {
      const raw = localStorage.getItem(SESSION_KEY_PREFIX + sessionId);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  function scheduleSave() {
    if (mode !== 'sse' || !sseSession || !snapshot) return;
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      try {
        const cur = snapshot();
        localStorage.setItem(SESSION_KEY_PREFIX + sseSession, JSON.stringify({
          snapshot: { seq: sseSeq, settings: cur.settings, nodes: cur.nodes, edges: cur.edges, branches: cur.branches },
          messages: cur.messages || [],
        }));
      } catch { /* ignore storage quota or private mode errors */ }
    }, 150);
  }

  function startSse() {
    mode = 'sse';
    const h = hello() || {};
    sseSession = isValidSession(h.session) ? h.session : shortId('s');
    const pid = isValidPerson(h.personId) ? h.personId : shortId('p');
    const name = typeof h.name === 'string' && h.name.trim() ? h.name.trim().slice(0, 60) : 'Guest';
    sseYou = { kind: 'person', id: pid, name };

    const saved = loadSaved(sseSession);
    const savedSnap = saved?.snapshot || {};
    sseSeq = Number.isInteger(savedSnap.seq) && savedSnap.seq >= 0 ? savedSnap.seq : 0;

    onState('open');
    onMessage({
      t: S2C.welcome,
      session: sseSession,
      you: sseYou,
      settings: savedSnap.settings || {},
      snapshot: {
        seq: sseSeq,
        nodes: Array.isArray(savedSnap.nodes) ? savedSnap.nodes : [],
        edges: Array.isArray(savedSnap.edges) ? savedSnap.edges : [],
        branches: Array.isArray(savedSnap.branches) ? savedSnap.branches : [],
      },
      messages: Array.isArray(saved?.messages) ? saved.messages : [],
      presence: { people: [{ id: sseYou.id, name: sseYou.name, role: h.role || 'facilitator', selection: [] }] },
      metrics: null,
    });

    while (queue.length) sendSse(queue.shift());
  }

  /** One request with the map as it is now: the server keeps nothing between requests. */
  function post(frame, signal) {
    const cur = snapshot ? snapshot() : {};
    return fetch('/api/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        session: sseSession,
        you: sseYou,
        snapshot: {
          seq: sseSeq,
          settings: cur.settings || {},
          nodes: cur.nodes || [],
          edges: cur.edges || [],
          branches: cur.branches || [],
        },
        round: Math.max(0, ...(cur.messages || []).map((m) => m.round || 0)),
        request: frame,
      }),
      signal,
    });
  }

  async function sendSse(frame) {
    if (!frame || frame.t === C2S.presence) return;
    if (frame.t === C2S.send || frame.t === C2S.pause || (frame.t === C2S.op && frame.op?.type === 'set_settings' && frame.op.patch?.paused === true)) {
      activeRoundCtl?.abort();
      activeRoundCtl = null;
    }

    const ctl = new AbortController();
    activeCtls.add(ctl);
    if (frame.t === C2S.send) activeRoundCtl = ctl;

    try {
      let res = await post(frame, ctl.signal);
      if (res.status === 401) { // the cookie ran out, or the passcode changed: ask, then send it again
        await unlock();
        res = await post(frame, ctl.signal);
      }

      if (!res.ok || !res.body) {
        const why = await res.json().catch(() => null);
        onMessage({ t: S2C.error, message: why?.error || `request failed (${res.status})`, clientId: frame.clientId, opId: frame.opId });
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).replace(/\r$/, '');
          buf = buf.slice(idx + 1);
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          let msg;
          try { msg = JSON.parse(payload); } catch { continue; }
          if (msg.t === S2C.ops && Array.isArray(msg.batch)) {
            for (const env of msg.batch) env.seq = ++sseSeq;
          }
          onMessage(msg);
          scheduleSave();
        }
      }
      if (buf.startsWith('data:')) {
        const payload = buf.slice(5).trim();
        if (payload) {
          try {
            const msg = JSON.parse(payload);
            if (msg.t === S2C.ops && Array.isArray(msg.batch)) {
              for (const env of msg.batch) env.seq = ++sseSeq;
            }
            onMessage(msg);
            scheduleSave();
          } catch { /* ignore trailing partial frame */ }
        }
      }
    } catch (err) {
      if (err?.name !== 'AbortError' && !closed) {
        console.warn('[sse] stream error', err);
        onMessage({ t: S2C.error, message: err?.message || 'connection error', clientId: frame.clientId, opId: frame.opId });
      }
    } finally {
      activeCtls.delete(ctl);
      if (activeRoundCtl === ctl) activeRoundCtl = null;
      scheduleSave();
    }
  }

  function send(obj) {
    if (mode === 'ws') {
      if (welcomed && sock.readyState === WebSocket.OPEN) rawWs(obj); else queue.push(obj);
    } else if (mode === 'sse') {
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
    clearTimeout(saveTimer);
    activeRoundCtl?.abort();
    for (const ctl of activeCtls) ctl.abort();
    activeCtls.clear();
    sock?.close();
  }

  onState('connecting');
  health().then(async (info) => {
    if (info?.access && info.access !== 'ok') await unlock(info);
    if (closed) return;
    if (info && info.transport === 'sse') startSse();
    else openWs();
  });

  return { send, rehello, close };
}

/** The session id lives in ?s= so a reload or a shared link reopens the same map. */
export function sessionFromUrl() { return new URLSearchParams(location.search).get('s') || undefined; }

export function writeSessionToUrl(id) {
  if (!id) return;
  const u = new URL(location.href);
  if (u.searchParams.get('s') === id) return;
  u.searchParams.set('s', id);
  history.replaceState(null, '', u);
}
