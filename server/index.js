// HTTP static server + WebSocket hub. One GraphStore + Orchestrator per session, persisted to
// data/<id>.jsonl and restored on demand. Run directly (npm start) or import startServer() in tests.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { C2S, S2C, DEFAULT_SETTINGS, shortId, nowIso } from '../shared/protocol.js';
import { methodOf } from '../shared/methods/index.js';
import { GraphStore } from './graph.js';
import { SessionLog, loadSession, isValidSessionId } from './persist.js';
import { accessConfig, accessInfo, checkAccess, clientAddress, createLimits, login, readJson, refusal, sameOrigin, sendJson } from './guard.js';
import { cleanAction, cleanSend, echo, ids, isObj } from './validate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_SESSIONS = 1000;          // held in memory at once
const MAX_SOCKETS = 100;            // open connections from one address (a class behind one router)
const BATCH_CHARS = 1 << 20;        // send edits at once when this much has queued up
// Bytes waiting for browsers that do not read. Over either limit the connection is dropped.
const MAX_BUFFERED = 8 << 20;       // for one connection, on top of the map it was sent when it joined
const MAX_QUEUED = 1000;            // the same in messages: each costs memory, however short
const MISSED_PINGS = 4;             // in a row; a large map on a slow line holds up the answers for a while
const MAX_CONNECTIONS = 5000;       // of any kind, before anybody has signed in
// Close codes the browser understands (public/ws.js).
const CLOSE_ORIGIN = 4400;          // the page's address is not the server's
const CLOSE_PASSCODE = 4401;        // ask for the passcode
const CLOSE_REFUSED = 4403;         // this copy is closed
const CLOSE_BUSY = 1013;            // try again later

// Longest prefix first: /vendor/three/addons/ must win over /vendor/three/.
const MOUNTS = [
  ['/vendor/three/addons/', path.join(ROOT, 'node_modules/three/examples/jsm')],
  ['/vendor/three/', path.join(ROOT, 'node_modules/three/build')],
  ['/shared/', path.join(ROOT, 'shared')],
  ['/', path.join(ROOT, 'public')],
];

const TYPES = {
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
};

/** Map a URL path to a file inside one of the mounts, or null. Refuses anything that escapes. */
export function resolveStatic(urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath); } catch { return null; }
  if (p.includes('\0') || p.includes('\\')) return null;
  for (const [prefix, dir] of MOUNTS) {
    if (!p.startsWith(prefix)) continue;
    const rel = p.slice(prefix.length);
    const file = path.resolve(dir, '.' + path.posix.normalize('/' + rel));
    if (file !== dir && !file.startsWith(dir + path.sep)) return null;
    return file;
  }
  return null;
}

/** The request target as a URL, or null when it is malformed ("//"). */
function parseUrl(raw) {
  try { return new URL(raw, 'http://x'); } catch { return null; }
}

// The few files of the page, read once and again when they change. All downloads share the copy, so
// thousands of visitors who never finish theirs hold neither open files nor buffers of their own.
const files = new Map();
function readStatic(file, st) {
  const stamp = `${st.mtimeMs}:${st.size}`;
  let hit = files.get(file);
  if (hit?.stamp !== stamp) files.set(file, hit = { stamp, data: fs.readFileSync(file) });
  return hit.data;
}

function serveStatic(req, res, url) {
  let file = resolveStatic(url.pathname);
  if (!file) { res.writeHead(404, { 'content-type': TYPES['.txt'] }); res.end('not found'); return; }
  fs.stat(file, (err, st) => {
    if (!err && st.isDirectory()) {
      file = path.join(file, 'index.html');
      try { st = fs.statSync(file); err = null; } catch (e) { err = e; }
    }
    let data;
    if (!err && st.isFile()) try { data = readStatic(file, st); } catch { /* gone since */ }
    if (!data) { res.writeHead(404, { 'content-type': TYPES['.txt'] }); res.end('not found'); return; }
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'content-length': data.length,
      'cache-control': 'no-store', // dev: always fresh
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

/** Minimal stand-in used when server/orchestrator.js cannot be loaded: chat + idea seeding only. */
export class FallbackOrchestrator {
  constructor({ store, emit }) {
    this.store = store; this.emit = emit; this.messages = [];
    this.metrics = { sentAt: null, firstContributionMs: null, firstDraftMs: null };
  }
  async send({ text, selection = [], actor }) {
    const msg = { id: shortId('m'), role: 'person', author: actor, text, selection, contributions: [], at: nowIso() };
    this.messages.push(msg);
    this.emit(S2C.message, { message: msg });
    if (!this.store.nodes.has('idea')) {
      const axis = methodOf(this.store.settings).axis.kind === 'stages' ? { stage: 0 } : { year: this.store.settings.now };
      this.store.apply({ opId: `idea_${msg.id}`, actor, prompt: msg.id, op: { type: 'add_node', node: { id: 'idea', type: 'idea', text, ...axis } } });
    }
  }
  async action({ kind }) { this.emit(S2C.error, { message: `action ${kind} needs the agents (orchestrator not loaded)` }); }
  pause(actor) { this.store.apply({ actor, op: { type: 'set_settings', patch: { paused: true } } }); }
  resume(actor) { this.store.apply({ actor, op: { type: 'set_settings', patch: { paused: false } } }); }
  settings(patch, actor) { return this.store.apply({ actor, op: { type: 'set_settings', patch } }); }
}

async function defaultOrchestratorFactory(log) {
  try {
    const [{ Orchestrator }, { createLLM }] = await Promise.all([import('./orchestrator.js'), import('./llm.js')]);
    const llm = createLLM();
    return ({ store, emit }) => new Orchestrator({ store, llm, emit, log });
  } catch (err) {
    log.error('[server] orchestrator unavailable, using fallback:', err.message);
    return ({ store, emit }) => new FallbackOrchestrator({ store, emit });
  }
}

/**
 * Start the server.
 * @param {{ port?: number, dataDir?: string, createOrchestrator?: ({store, emit, session}) => object,
 *           idleSessionMs?: number, rateLimit?: { burst?: number, perSec?: number } | false,
 *           access?: object, limits?: object, maxSessions?: number, maxHeld?: number, heartbeatMs?: number, log?: Console }} opts
 *   maxHeld: size of all maps in memory together (GraphStore.size), about a third of the heap once parsed
 *   rateLimit: messages per connection; limits: runs and sign-ins per address (guard.js createLimits)
 * @returns {Promise<{ port: number, url: string, sessions: Map, server: http.Server, close: () => Promise<void> }>}
 */
export async function startServer({
  port = Number(process.env.PORT || 8787),
  // The mock lets everybody in, so it gets a folder of its own and not the real maps.
  dataDir = path.join(process.env.FS_DATA_DIR || path.join(ROOT, 'data'), process.env.FS_MOCK === '1' ? 'mock' : ''),
  createOrchestrator,
  idleSessionMs = Number(process.env.FS_IDLE_SESSION_MS ?? 30 * 60 * 1000),
  rateLimit = { burst: 60, perSec: 20 },
  access = accessConfig(),
  limits = createLimits(),
  maxSessions = MAX_SESSIONS,
  maxHeld = v8.getHeapStatistics().heap_size_limit / 8, // also for all that waits for slow browsers
  heartbeatMs = 30000,
  log = console,
} = {}) {
  const makeOrchestrator = createOrchestrator || await defaultOrchestratorFactory(log);
  /** @type {Map<string, {id, store, orchestrator, clients: Map, persist: SessionLog, pending: string[], pendingChars: number, timer, lastActive: number, counted: number}>} */
  const sessions = new Map();
  let held = 0; // size of all their maps together

  function evictSession(session) {
    if (sessions.get(session.id) !== session) return;
    flushOps(session);
    session.persist.flush();
    try { session.orchestrator.close?.(); } catch { /* stopping anyway */ }
    sessions.delete(session.id);
    held -= session.counted;
  }

  let sweepTimer = null;
  if (idleSessionMs > 0) {
    const interval = Math.max(25, Math.min(idleSessionMs, 60 * 1000));
    sweepTimer = setInterval(() => {
      const cutoff = Date.now() - idleSessionMs;
      for (const s of [...sessions.values()]) {
        if (s.clients.size === 0 && s.lastActive <= cutoff) evictSession(s);
      }
    }, interval);
    sweepTimer.unref?.();
  }

  /** Room for `more` sessions and for what is on the maps: drops those nobody is in, longest empty first. */
  function makeRoom(more = 0) {
    const fits = () => sessions.size + more <= maxSessions && held <= maxHeld;
    if (fits()) return true;
    const empty = [...sessions.values()].filter((s) => s.clients.size === 0).sort((a, b) => a.lastActive - b.lastActive);
    for (const s of empty) { evictSession(s); if (fits()) return true; }
    return false;
  }

  /** Note how large this map is now. */
  function recount(session) {
    if (sessions.get(session.id) !== session) return; // dropped already
    held += session.store.size - session.counted;
    session.counted = session.store.size;
  }

  const queues = new WeakMap(); // connection -> { n: messages not yet sent, room: bytes that may wait }
  /** Send, or drop a browser that is too far behind: it reconnects and gets the whole map. */
  function push(ws, data, room = 0) {
    if (ws.readyState !== 1) return;
    let q = queues.get(ws);
    if (!q) queues.set(ws, q = { n: 0, room: MAX_BUFFERED });
    let behind = q.n > MAX_QUEUED || ws.bufferedAmount > q.room;
    if (!behind && ws.bufferedAmount > 1 << 20) { // rare
      let all = 0;
      for (const c of wss.clients) all += c.bufferedAmount;
      behind = all > maxHeld;
    }
    if (behind) { ws.terminate(); return; }
    if (room) q.room = MAX_BUFFERED + room;
    q.n++;
    ws.send(data, () => { q.n--; });
  }
  function broadcastRaw(session, data) { for (const ws of session.clients.keys()) push(ws, data); }
  const broadcast = (session, msg) => broadcastRaw(session, JSON.stringify(msg));

  // Envelopes applied within the same 16ms tick go out as one S2C.ops batch. They are written out one
  // by one as they come: an item with many long objections is large, and hundreds of them in a single
  // JSON.stringify would pass the length a string can have.
  function flushOps(session) {
    clearTimeout(session.timer);
    session.timer = null;
    if (!session.pending.length) return;
    const batch = session.pending;
    session.pending = [];
    session.pendingChars = 0;
    broadcastRaw(session, `{"t":${JSON.stringify(S2C.ops)},"batch":[${batch.join(',')}]}`);
  }

  function presence(session) {
    const people = [...session.clients.values()].filter((c) => c.you).map((c) => ({
      id: c.you.id, name: c.you.name, role: c.role, selection: c.selection || [], camera: c.camera,
    }));
    broadcast(session, { t: S2C.presence, people });
  }

  function openSession(id, { create = true } = {}) {
    if (sessions.has(id)) { const s = sessions.get(id); s.lastActive = Date.now(); return s; }
    const saved = loadSession(dataDir, id);
    if (!saved && !create) return null;
    const persist = new SessionLog(dataDir, id);
    let store;
    if (saved) {
      store = GraphStore.replay({ session: id, settings: saved.meta.settings, envelopes: saved.envelopes });
    } else {
      store = new GraphStore({ session: id, settings: DEFAULT_SETTINGS });
      persist.writeMeta({ session: id, settings: store.initialSettings, at: nowIso() });
    }
    const session = { id, store, clients: new Map(), persist, pending: [], pendingChars: 0, timer: null, lastActive: Date.now(), counted: 0 };
    const emit = (type, payload = {}) => {
      flushOps(session); // a message may name items from ops still queued: send those first
      if (type === S2C.message && payload.message) persist.upsertMessage(payload.message);
      broadcast(session, { t: type, ...payload });
    };
    session.orchestrator = makeOrchestrator({ store, emit, session: id, log });
    if (saved) {
      const o = session.orchestrator;
      if (Array.isArray(o.messages)) o.messages.splice(0, o.messages.length, ...saved.messages);
      else o.messages = saved.messages;
    }
    store.on('op', (env) => {
      recount(session);
      persist.appendOp(env);
      const data = JSON.stringify(env);
      session.pending.push(data);
      session.pendingChars += data.length;
      if (session.pendingChars > BATCH_CHARS) flushOps(session);
      else if (!session.timer) session.timer = setTimeout(() => flushOps(session), 16);
    });
    sessions.set(id, session);
    recount(session);
    return session;
  }

  // ------------------------------------------------------------------------------------------
  // HTTP
  // ------------------------------------------------------------------------------------------

  function handle(req, res) {
    const url = parseUrl(req.url);
    if (!url) return sendJson(res, 400, { error: 'malformed URL' });
    if (url.pathname === '/api/login' && req.method === 'POST') return signIn(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
    if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true, sessions: sessions.size });
    if (url.pathname === '/api/health') return sendJson(res, 200, { ok: true, transport: 'ws', ...accessInfo(req, access) });
    const m = url.pathname.match(/^\/api\/session\/([^/]+)\/graph$/);
    if (m) {
      const no = refusal(req, access);
      if (no) return sendJson(res, no.status, no.body);
      const id = m[1]; // valid ids need no decoding
      if (!sessions.has(id)) makeRoom(1);
      const session = isValidSessionId(id) ? openSession(id, { create: false }) : null;
      if (!session) return sendJson(res, 404, { error: 'no such session' });
      const body = { session: id, exportedAt: nowIso(), ...session.store.snapshot(), messages: session.orchestrator.messages || [] };
      if (url.searchParams.get('log') === '1') body.log = session.store.log.map(({ effects, ...e }) => e);
      return sendJson(res, 200, body);
    }
    serveStatic(req, res, url);
  }

  async function signIn(req, res) {
    try {
      const r = await login(req, await readJson(req, 2048), access, limits.logins);
      sendJson(res, r.status, r.body, r.headers);
    } catch (err) {
      if (!err.status) log.error('[server] login', err);
      if (!res.headersSent) sendJson(res, err.status || 500, { error: err.status ? err.message : 'internal error' });
    }
  }

  // One request must never take down every session: an unexpected error costs only its own reply.
  // `server` also gives up on a visitor who stops reading (setTimeout below).
  const server = http.createServer((req, res) => {
    try { handle(req, res); } catch (err) {
      log.error('[server]', req.method, req.url, err);
      if (res.headersSent) res.destroy(); else sendJson(res, 500, { error: 'internal error' });
    }
  });

  server.maxConnections = MAX_CONNECTIONS;
  server.setTimeout(30000); // without any traffic; WebSockets leave this rule when they open

  // ------------------------------------------------------------------------------------------
  // WebSocket
  // ------------------------------------------------------------------------------------------

  // Whoever may not come in is told after the handshake, because a browser cannot read why a
  // handshake failed. Nothing is sent and no frame is read before these checks.
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1 << 17 });
  const sockets = new Map(); // address -> open connections
  let toldOrigin = false;

  // A laptop that goes to sleep never says goodbye: ask every connection for a sign of life.
  const missed = new WeakMap(); // connection -> pings without an answer
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      const n = missed.get(ws) || 0;
      if (n >= MISSED_PINGS) { ws.terminate(); continue; }
      missed.set(ws, n + 1);
      ws.ping();
    }
  }, heartbeatMs);
  heartbeat.unref?.();

  wss.on('connection', (ws, req) => {
    ws.on('error', () => {});
    ws.on('pong', () => missed.delete(ws));
    if (!sameOrigin(req)) {
      if (!toldOrigin) log.warn(`[server] refused a page from ${String(req.headers.origin).slice(0, 200)}: this server knows itself as ${String(req.headers.host).slice(0, 200)}. Behind a proxy, pass on the Host header.`);
      toldOrigin = true;
      ws.close(CLOSE_ORIGIN, 'origin');
      return;
    }
    const entry = checkAccess(req, access);
    if (entry !== 'ok') { ws.close(entry === 'passcode' ? CLOSE_PASSCODE : CLOSE_REFUSED, entry); return; }
    const address = clientAddress(req, access);
    if ((sockets.get(address) || 0) >= MAX_SOCKETS) { ws.close(CLOSE_BUSY, 'Too many people are connected from your network.'); return; }
    sockets.set(address, (sockets.get(address) || 0) + 1);
    ws.on('close', () => { const n = sockets.get(address) - 1; if (n > 0) sockets.set(address, n); else sockets.delete(address); });

    const client = { you: null, role: 'participant', selection: [], camera: undefined, session: null };
    const reply = (msg) => { const data = JSON.stringify(msg); push(ws, data, msg.t === S2C.welcome ? Buffer.byteLength(data) : 0); };
    const error = (message, extra = {}) => reply({ t: S2C.error, message, ...extra });

    /** A token bucket for this connection. */
    function bucket(burst, perSec) {
      let tokens = burst;
      let at = Date.now();
      return () => {
        const now = Date.now();
        tokens = Math.min(burst, tokens + ((now - at) / 1000) * perSec);
        at = now;
        if (tokens < 1) return false;
        tokens -= 1;
        return true;
      };
    }
    const allowFrame = bucket(400, 100);   // of any kind, readable or not: far more than the page ever sends
    const allow = rateLimit ? bucket(rateLimit.burst ?? 60, rateLimit.perSec ?? 20) : () => true;
    const allowHello = bucket(20, 1);      // each hello may read or create a file
    const allowPresence = bucket(60, 20);  // each one goes to everybody in the session

    function leave() {
      const s = client.session;
      if (!s) return;
      s.clients.delete(ws);
      s.lastActive = Date.now();
      client.session = null;
      presence(s);
    }

    function hello(msg) {
      leave();
      let id = msg.session;
      if (id !== undefined && id !== null && id !== '' && !isValidSessionId(id)) return error('invalid session id');
      if (!sessions.has(id) && !makeRoom(1)) { ws.close(CLOSE_BUSY, 'The server is full.'); return; }
      if (!id) { do id = shortId('s'); while (sessions.has(id) || loadSession(dataDir, id)); }
      const session = openSession(id);
      flushOps(session); // the snapshot below must not miss or repeat queued envelopes
      const name = typeof msg.name === 'string' && msg.name.trim() ? msg.name.trim().slice(0, 60) : 'Guest';
      // Extension: a client may send back its earlier person id so prefs survive reconnects.
      const pid = typeof msg.personId === 'string' && /^p_[a-z0-9]{4,24}$/.test(msg.personId) ? msg.personId : shortId('p');
      client.you = { kind: 'person', id: pid, name };
      client.role = msg.role === 'facilitator' ? 'facilitator' : 'participant';
      client.session = session;
      session.clients.set(ws, client);
      const snap = session.store.snapshot();
      reply({
        t: S2C.welcome,
        session: id,
        you: client.you,
        settings: snap.settings,
        snapshot: { seq: snap.seq, nodes: snap.nodes, edges: snap.edges, branches: snap.branches },
        messages: session.orchestrator.messages || [],
        presence: { people: [...session.clients.values()].map((c) => ({ id: c.you.id, name: c.you.name, role: c.role, selection: c.selection })) },
        metrics: session.orchestrator.metrics,
      });
      presence(session);
    }

    function presenceOf(msg, s) { // never stored
      if (Array.isArray(msg.selection)) client.selection = ids(msg.selection);
      if (isObj(msg.camera) && JSON.stringify(msg.camera).length <= 500) client.camera = msg.camera;
      presence(s);
    }

    async function route(msg) {
      if (typeof msg.t !== 'string') return error('message type must be a string');
      const back = echo(msg);
      if (msg.t === C2S.hello) return allowHello() ? hello(msg) : error('rate limit exceeded', { code: 'rate_limited' });
      const s = client.session;
      if (!s) return error('say hello first');
      s.lastActive = Date.now();
      if (msg.t === C2S.presence) return allowPresence() ? presenceOf(msg, s) : undefined;
      if (!allow()) return error('rate limit exceeded', { ...back, code: 'rate_limited' });
      if ([C2S.send, C2S.action, C2S.op].includes(msg.t) && held > maxHeld && !makeRoom()) return error('The server is full. Try again later.', { ...back, code: 'full' });
      if (msg.t === C2S.send || msg.t === C2S.action) {
        const run = limits.run(address);
        if (!run.ok) return error(run.error, { ...back, code: 'rate_limited' });
      }
      const o = s.orchestrator;
      const you = client.you;
      switch (msg.t) {
        case C2S.send: {
          const r = cleanSend(msg);
          return r.error ? error(r.error, back) : o.send({ ...r, actor: you, clientId: back.clientId });
        }
        case C2S.action: {
          const r = cleanAction(msg);
          return r.error ? error(r.error, back) : o.action({ ...r, actor: you, clientId: back.clientId });
        }
        case C2S.op: {
          const op = msg.op;
          if (!isObj(op)) return error('op must be an object', back);
          // Pausing must also abort streams in flight, which only the orchestrator can do.
          if (op.type === 'set_settings' && isObj(op.patch)) {
            const { paused, ...rest } = op.patch;
            if (paused === true) o.pause(you);
            if (paused === false) o.resume(you);
            if (Object.keys(rest).length) {
              const r = o.settings(rest, you);
              if (r && r.ok === false) error(r.error, { ...back, code: r.code });
            }
            return;
          }
          const r = s.store.apply({ opId: msg.opId, actor: you, branch: typeof msg.branch === 'string' ? msg.branch : 'main', op });
          if (!r.ok) error(r.error, { ...back, code: r.code });
          return;
        }
        case C2S.pause: return o.pause(you);
        case C2S.resume: return o.resume(you);
        case C2S.settings: {
          if (msg.patch !== undefined && !isObj(msg.patch)) return error('settings patch must be an object');
          const r = await o.settings(msg.patch || {}, you);
          if (r && r.ok === false) error(r.error, { code: r.code });
          return;
        }
        default:
          return error('unknown message type', back);
      }
    }

    ws.on('message', async (data) => {
      if (!allowFrame()) { ws.terminate(); return; }
      let msg;
      try { msg = JSON.parse(String(data)); } catch { return error('frames must be JSON'); }
      if (!isObj(msg)) return error('frames must be JSON objects');
      try {
        await route(msg);
      } catch (err) {
        log.error('[server]', msg.t, err);
        error('Something went wrong with that request.', echo(msg));
      }
    });
    ws.on('close', leave);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, resolve);
  });
  const actualPort = server.address().port;

  async function close() {
    clearInterval(heartbeat);
    clearInterval(sweepTimer);
    sweepTimer = null;
    for (const s of [...sessions.values()]) evictSession(s);
    for (const ws of wss.clients) ws.terminate();
    await new Promise((r) => wss.close(() => r()));
    await new Promise((r) => server.close(() => r()));
  }

  return { port: actualPort, url: `http://localhost:${actualPort}`, sessions, server, close };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const srv = await startServer();
  console.log(`FutureThing on ${srv.url}${process.env.FS_MOCK === '1' ? ' (mock LLM)' : ''}`);
  const { mode, reason } = accessConfig();
  if (mode === 'passcode') console.log('Visitors need the passcode in FS_PASSCODE.');
  else if (mode === 'local') console.log('Only this computer can use it. Set FS_PASSCODE to let others in, and always behind a proxy or tunnel.');
  else if (mode === 'closed') console.warn(reason);
  else if (process.env.FS_MOCK !== '1') console.warn('FS_OPEN=1: anyone who can reach this server can spend your Fireworks credit.');
  const stop = async () => { await srv.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
