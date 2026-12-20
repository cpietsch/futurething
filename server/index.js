// HTTP static server + WebSocket hub. One GraphStore + Orchestrator per session, persisted to
// data/<id>.jsonl and restored on demand. Run directly (npm start) or import startServer() in tests.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { C2S, S2C, ACTIONS, DEFAULT_SETTINGS, shortId, nowIso } from '../shared/protocol.js';
import { GraphStore } from './graph.js';
import { SessionLog, loadSession, isValidSessionId } from './persist.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function serveStatic(req, res) {
  const url = new URL(req.url, 'http://x');
  let file = resolveStatic(url.pathname);
  if (!file) { res.writeHead(404, { 'content-type': TYPES['.txt'] }); res.end('not found'); return; }
  fs.stat(file, (err, st) => {
    if (!err && st.isDirectory()) {
      file = path.join(file, 'index.html');
      try { st = fs.statSync(file); err = null; } catch (e) { err = e; }
    }
    if (err || !st.isFile()) { res.writeHead(404, { 'content-type': TYPES['.txt'] }); res.end('not found'); return; }
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'content-length': st.size,
      'cache-control': 'no-store', // dev: always fresh
      'x-content-type-options': 'nosniff',
    });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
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
      this.store.apply({ opId: `idea_${msg.id}`, actor, prompt: msg.id, op: { type: 'add_node', node: { id: 'idea', type: 'idea', text, year: this.store.settings.now } } });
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
 * @param {{ port?: number, dataDir?: string, createOrchestrator?: ({store, emit, session}) => object, log?: Console }} opts
 * @returns {Promise<{ port: number, url: string, sessions: Map, server: http.Server, close: () => Promise<void> }>}
 */
export async function startServer({
  port = Number(process.env.PORT || 8787),
  dataDir = process.env.FS_DATA_DIR || path.join(ROOT, 'data'),
  createOrchestrator,
  log = console,
} = {}) {
  const makeOrchestrator = createOrchestrator || await defaultOrchestratorFactory(log);
  /** @type {Map<string, {id, store, orchestrator, clients: Map, persist: SessionLog, pending: object[], timer}>} */
  const sessions = new Map();

  function broadcast(session, msg) {
    const data = JSON.stringify(msg);
    for (const ws of session.clients.keys()) if (ws.readyState === 1) ws.send(data);
  }

  // Envelopes applied within the same 16ms tick go out as one S2C.ops batch.
  function flushOps(session) {
    clearTimeout(session.timer);
    session.timer = null;
    if (!session.pending.length) return;
    const batch = session.pending;
    session.pending = [];
    broadcast(session, { t: S2C.ops, batch });
  }

  function presence(session) {
    const people = [...session.clients.values()].filter((c) => c.you).map((c) => ({
      id: c.you.id, name: c.you.name, role: c.role, selection: c.selection || [], camera: c.camera,
    }));
    broadcast(session, { t: S2C.presence, people });
  }

  function openSession(id, { create = true } = {}) {
    if (sessions.has(id)) return sessions.get(id);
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
    const session = { id, store, clients: new Map(), persist, pending: [], timer: null };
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
      persist.appendOp(env);
      session.pending.push(env);
      if (!session.timer) session.timer = setTimeout(() => flushOps(session), 16);
    });
    sessions.set(id, session);
    return session;
  }

  // ------------------------------------------------------------------------------------------
  // HTTP
  // ------------------------------------------------------------------------------------------

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
    if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true, sessions: sessions.size });
    const m = url.pathname.match(/^\/api\/session\/([^/]+)\/graph$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const session = isValidSessionId(id) ? openSession(id, { create: false }) : null;
      if (!session) return sendJson(res, 404, { error: 'no such session' });
      const body = { session: id, exportedAt: nowIso(), ...session.store.snapshot(), messages: session.orchestrator.messages || [] };
      if (url.searchParams.get('log') === '1') body.log = session.store.log.map(({ effects, ...e }) => e);
      return sendJson(res, 200, body);
    }
    serveStatic(req, res);
  });

  // ------------------------------------------------------------------------------------------
  // WebSocket
  // ------------------------------------------------------------------------------------------

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1 << 20 });

  wss.on('connection', (ws) => {
    const client = { you: null, role: 'participant', selection: [], camera: undefined, session: null };
    const reply = (msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
    const error = (message, extra = {}) => reply({ t: S2C.error, message, ...extra });

    function leave() {
      const s = client.session;
      if (!s) return;
      s.clients.delete(ws);
      client.session = null;
      presence(s);
    }

    function hello(msg) {
      leave();
      let id = msg.session;
      if (id !== undefined && id !== null && id !== '' && !isValidSessionId(id)) return error('invalid session id');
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

    async function route(msg) {
      if (msg.t === C2S.hello) return hello(msg);
      const s = client.session;
      if (!s) return error('say hello first');
      const o = s.orchestrator;
      const you = client.you;
      switch (msg.t) {
        case C2S.send:
          if (typeof msg.text !== 'string' || !msg.text.trim()) return error('empty message', { clientId: msg.clientId });
          return o.send({ text: msg.text.trim(), selection: Array.isArray(msg.selection) ? msg.selection : [], actor: you, clientId: msg.clientId });
        case C2S.action:
          if (!ACTIONS.includes(msg.kind)) return error(`unknown action ${msg.kind}`, { clientId: msg.clientId });
          return o.action({ kind: msg.kind, target: msg.target, params: msg.params || {}, actor: you, clientId: msg.clientId });
        case C2S.op: {
          const op = msg.op;
          // Pausing must also abort streams in flight, which only the orchestrator can do.
          if (op && op.type === 'set_settings' && op.patch && typeof op.patch === 'object') {
            const { paused, ...rest } = op.patch;
            if (paused === true) o.pause(you);
            if (paused === false) o.resume(you);
            if (Object.keys(rest).length) {
              const r = o.settings(rest, you);
              if (r && r.ok === false) error(r.error, { opId: msg.opId, code: r.code });
            }
            return;
          }
          const r = s.store.apply({ opId: msg.opId, actor: you, branch: msg.branch || 'main', op });
          if (!r.ok) error(r.error, { opId: msg.opId, code: r.code });
          return;
        }
        case C2S.pause: return o.pause(you);
        case C2S.resume: return o.resume(you);
        case C2S.settings: {
          const r = await o.settings(msg.patch || {}, you);
          if (r && r.ok === false) error(r.error, { code: r.code });
          return;
        }
        case C2S.presence:
          if (Array.isArray(msg.selection)) client.selection = msg.selection.filter((x) => typeof x === 'string').slice(0, 50);
          if (msg.camera && typeof msg.camera === 'object') client.camera = msg.camera;
          return presence(s); // never stored
        default:
          return error(`unknown message type ${msg.t}`);
      }
    }

    ws.on('message', async (data) => {
      let msg;
      try { msg = JSON.parse(String(data)); } catch { return error('frames must be JSON'); }
      if (!msg || typeof msg !== 'object') return error('frames must be JSON objects');
      try {
        await route(msg);
      } catch (err) {
        log.error('[server]', msg.t, err);
        error(err.message || String(err), { clientId: msg.clientId });
      }
    });
    ws.on('close', leave);
    ws.on('error', () => {});
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, resolve);
  });
  const actualPort = server.address().port;

  async function close() {
    for (const s of sessions.values()) {
      flushOps(s);
      s.persist.flush();
      // Not pause(): that would be logged and restore the session paused. close() is optional.
      try { s.orchestrator.close?.(); } catch { /* stopping anyway */ }
    }
    for (const ws of wss.clients) ws.terminate();
    await new Promise((r) => wss.close(() => r()));
    await new Promise((r) => server.close(() => r()));
  }

  return { port: actualPort, url: `http://localhost:${actualPort}`, sessions, server, close };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const srv = await startServer();
  console.log(`Futurescape on ${srv.url}${process.env.FS_MOCK === '1' ? ' (mock LLM)' : ''}`);
  const stop = async () => { await srv.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
