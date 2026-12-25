import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { WebSocket } from 'ws';
import { startServer } from '../server/index.js';
import { accessConfig, createLimits } from '../server/guard.js';
import { shortId, nowIso } from '../shared/protocol.js';

const quiet = { log() {}, info() {}, warn() {}, error() {} };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-server-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Tiny stand-in for the AGENTS orchestrator, using only the public Orchestrator API shape. */
class StubOrchestrator {
  constructor({ store, emit }) {
    this.store = store; this.emit = emit; this.messages = []; this.calls = [];
    this.metrics = { sentAt: null, firstContributionMs: null, firstDraftMs: null };
  }
  async send({ text, selection = [], actor, clientId }) {
    const message = { id: shortId('m'), role: 'person', author: actor, text, selection, contributions: [], at: nowIso() };
    this.messages.push(message);
    this.emit('message', { message, clientId });
    if (!this.store.nodes.has('idea')) {
      this.store.apply({ opId: `idea_${message.id}`, actor, prompt: message.id, op: { type: 'add_node', node: { id: 'idea', type: 'idea', text } } });
    }
  }
  async action({ kind, actor }) {
    this.calls.push(['action', kind, actor.id]);
    if (kind === 'expand') {
      const agent = { kind: 'agent', id: 'systems', name: 'Systems' };
      for (let i = 0; i < 3; i++) this.store.apply({ actor: agent, op: { type: 'add_node', node: { type: 'consequence', text: `Effect ${i}` } } });
    }
  }
  pause(actor) { this.calls.push(['pause', actor.id]); this.store.apply({ actor, op: { type: 'set_settings', patch: { paused: true } } }); }
  resume(actor) { this.calls.push(['resume', actor.id]); this.store.apply({ actor, op: { type: 'set_settings', patch: { paused: false } } }); }
  settings(patch, actor) { this.calls.push(['settings', patch]); return this.store.apply({ actor, op: { type: 'set_settings', patch } }); }
}

let lastOrchestrator;
const createOrchestrator = (ctx) => (lastOrchestrator = new StubOrchestrator(ctx));

/** WebSocket client with an inbox and a wait-for helper. */
async function client(url) {
  const ws = new WebSocket(url.replace('http', 'ws') + '/ws');
  const inbox = [];
  const waiters = [];
  ws.on('message', (d) => {
    const msg = JSON.parse(String(d));
    inbox.push(msg);
    for (const w of [...waiters]) if (w.pred(msg)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(msg); }
  });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  return {
    ws, inbox,
    send: (m) => ws.send(JSON.stringify(m)),
    next(pred, ms = 2000) {
      const hit = inbox.find(pred);
      if (hit) { inbox.splice(inbox.indexOf(hit), 1); return Promise.resolve(hit); }
      return new Promise((resolve, reject) => {
        const w = { pred, resolve: (m) => { clearTimeout(t); inbox.splice(inbox.indexOf(m), 1); resolve(m); } };
        const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); reject(new Error('timed out waiting for a message')); }, ms);
        waiters.push(w);
      });
    },
    close: () => new Promise((r) => { ws.once('close', r); ws.close(); }),
  };
}

function rawGet(port, p) {
  return new Promise((resolve, reject) => {
    http.get({ host: 'localhost', port, path: p }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

test('static files: content types, no caching, no path traversal', async () => {
  const srv = await startServer({ port: 0, dataDir: tmp, createOrchestrator, log: quiet });
  try {
    const health = await rawGet(srv.port, '/healthz');
    assert.equal(health.status, 200);
    assert.equal(JSON.parse(health.body).ok, true);
    const cases = [
      ['/', 'text/html'],
      ['/shared/protocol.js', 'text/javascript'],
      ['/vendor/three/three.module.js', 'text/javascript'],
      ['/vendor/three/addons/controls/OrbitControls.js', 'text/javascript'],
    ];
    for (const [p, type] of cases) {
      const r = await rawGet(srv.port, p);
      assert.equal(r.status, 200, p);
      assert.ok(r.headers['content-type'].startsWith(type), `${p}: ${r.headers['content-type']}`);
      assert.equal(r.headers['cache-control'], 'no-store');
    }
    for (const p of ['/../package.json', '/%2e%2e/package.json', '/shared/..%2f..%2fpackage.json', '/vendor/three/..%2f..%2f..%2fpackage.json',
      '/shared/%2e%2e/server/index.js', '/..%5cpackage.json', '/%00', '/nope.js']) {
      const r = await rawGet(srv.port, p);
      assert.equal(r.status, 404, p);
      assert.doesNotMatch(r.body, /futurething/);
    }
  } finally { await srv.close(); }
});

test('a malformed request target gets an error reply and the server lives on', async () => {
  const srv = await startServer({ port: 0, dataDir: tmp, createOrchestrator, log: quiet });
  const raw = (target) => new Promise((resolve, reject) => {
    const s = net.connect(srv.port, 'localhost', () => s.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`));
    let out = '';
    s.on('data', (d) => { out += d; });
    s.on('close', () => resolve(Number(out.split(' ')[1])));
    s.on('error', reject);
  });
  try {
    assert.equal(await raw('//'), 400);
    assert.equal(await raw('/api/session/%/graph'), 404);
    assert.equal(await raw('/%'), 404);
    assert.equal(await raw('/healthz'), 200);
  } finally { await srv.close(); }
});

/** Say hello on a socket with these headers; resolves with the type of the first answer, or the close code. */
const knock = (srv, headers = {}) => new Promise((resolve) => {
  const ws = new WebSocket(srv.url.replace('http', 'ws') + '/ws', { headers });
  ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', name: 'Ana' })));
  ws.on('message', (d) => { resolve(JSON.parse(String(d)).t); ws.close(); });
  ws.on('close', (code) => resolve(code));
  ws.on('error', () => {});
});

test('the lock without a passcode: this computer gets in, everybody else does not', async () => {
  const srv = await startServer({ port: 0, dataDir: tmp, createOrchestrator, access: accessConfig({}), log: quiet });
  const proxied = { 'x-forwarded-for': '203.0.113.5' };
  try {
    assert.equal(await knock(srv), 'welcome');
    const [session] = srv.sessions.keys();
    assert.equal(await knock(srv, proxied), 4403);
    assert.equal(await knock(srv, { host: 'ft.example' }), 4403);
    const graph = `${srv.url}/api/session/${session}/graph`;
    assert.deepEqual([(await fetch(graph)).status, (await fetch(graph, { headers: proxied })).status], [200, 403]);
  } finally { await srv.close(); }
});

test('the lock: passcode for the socket and the export, foreign websites refused', async () => {
  const access = accessConfig({ FS_PASSCODE: 'open sesame 42' });
  const warned = [];
  const srv = await startServer({ port: 0, dataDir: tmp, createOrchestrator, access, log: { ...quiet, warn: (m) => warned.push(m) } });
  const socket = (headers) => knock(srv, headers);
  const login = (passcode, headers = {}) => fetch(`${srv.url}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ passcode }) });
  try {
    assert.equal(await socket({}), 4401);
    assert.equal(await socket({ cookie: 'ft_access=9999999999999.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }), 4401);
    assert.equal(JSON.parse((await rawGet(srv.port, '/api/health')).body).access, 'passcode');
    assert.equal((await rawGet(srv.port, '/')).status, 200, 'the page itself loads, so it can ask');

    const wrong = await login('open sesame');
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers.get('set-cookie'), null);
    const right = await login('  open sesame 42 ');
    assert.equal(right.status, 200);
    const cookie = right.headers.get('set-cookie').split(';')[0];
    assert.doesNotMatch(right.headers.get('set-cookie'), /Secure/, 'plain http on this computer');
    assert.equal(await socket({ cookie }), 'welcome');
    assert.equal(await socket({ cookie, origin: 'https://evil.example' }), 4400);
    assert.equal(await socket({ cookie, origin: 'https://evil.example' }), 4400);
    assert.equal(warned.length, 1, 'the owner is told once');
    assert.match(warned[0], /evil\.example.*Host header/);
    assert.equal(await socket({ cookie, origin: srv.url }), 'welcome');

    const [session] = srv.sessions.keys();
    const graph = (headers) => fetch(`${srv.url}/api/session/${session}/graph`, { headers }).then((r) => r.status);
    assert.equal(await graph({}), 401);
    assert.equal(await graph({ cookie }), 200);
    assert.equal((await login('x'.repeat(5000))).status, 413);
    assert.equal((await login('open sesame 42', { 'content-type': 'text/plain' })).status, 415);
  } finally { await srv.close(); }
});

test('a visitor who floods the socket without reading is dropped', async () => {
  const srv = await startServer({ port: 0, dataDir: tmp, createOrchestrator, log: quiet });
  try {
    for (const frame of ['x', '{"t":"x"}', '[]']) {
      const c = await client(srv.url);
      const gone = new Promise((r) => c.ws.once('close', r));
      c.ws.on('error', () => {});
      for (let i = 0; i < 1000; i++) c.ws.send(frame);
      await gone;
      assert.ok(c.inbox.length <= 420, `${c.inbox.length} answers`);
    }
  } finally { await srv.close(); }
});

test('maps that together outgrow the memory: empty ones go first, then edits are refused', async () => {
  const srv = await startServer({ port: 0, dataDir: tmp, createOrchestrator, maxHeld: 30_000, log: quiet });
  const add = (c) => c.send({ t: 'op', opId: shortId('op'), op: { type: 'add_node', node: { type: 'driver', text: 'x', detail: 'x'.repeat(7000) } } });
  const join = async () => { const c = await client(srv.url); c.send({ t: 'hello', name: 'Ana' }); c.id = (await c.next((m) => m.t === 'welcome')).session; return c; };
  try {
    const a = await join();
    for (let i = 0; i < 3; i++) { add(a); await a.next((m) => m.t === 'ops'); }
    await a.close();
    const b = await join();
    for (let i = 0; i < 5; i++) { add(b); await b.next((m) => m.t === 'ops'); }
    assert.equal(srv.sessions.has(a.id), false, 'nobody was in this one');
    add(b);
    assert.equal((await b.next((m) => m.t === 'error')).code, 'full');
    await b.close();
    const c = await join(); // the large map goes to disk
    add(c);
    await c.next((m) => m.t === 'ops');
    await c.close();
  } finally { await srv.close(); }
});

test('downloads that are cut off do not keep files open', { skip: process.platform !== 'linux' }, async () => {
  const srv = await startServer({ port: 0, dataDir: tmp, createOrchestrator, log: quiet });
  const open = () => fs.readdirSync('/proc/self/fd').filter((fd) => { try { return fs.readlinkSync(`/proc/self/fd/${fd}`).endsWith('three.core.js'); } catch { return false; } }).length;
  try {
    await Promise.all(Array.from({ length: 40 }, () => new Promise((resolve) => {
      const s = net.connect(srv.port, 'localhost', () => s.write('GET /vendor/three/three.core.js HTTP/1.1\r\nHost: localhost\r\n\r\n'));
      s.once('data', () => { s.destroy(); resolve(); });
    })));
    for (let i = 0; i < 40 && open(); i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(open(), 0);
    assert.equal((await rawGet(srv.port, '/vendor/three/three.core.js')).status, 200);
  } finally { await srv.close(); }
});

test('large items: edits go out in several frames, and the log keeps no copies', async () => {
  const srv = await startServer({ port: 0, dataDir: tmp, createOrchestrator, rateLimit: false, log: quiet });
  try {
    const c = await client(srv.url);
    c.send({ t: 'hello', name: 'Ana' });
    const { session } = await c.next((m) => m.t === 'welcome');
    const store = srv.sessions.get(session).store;
    const ana = { kind: 'person', id: 'p_ana1', name: 'Ana' };
    const ok = (op) => { const r = store.apply({ actor: ana, op }); assert.equal(r.ok, true, r.error); };
    ok({ type: 'add_node', node: { id: 'n_1', type: 'scenario', text: 'Shops lend', band: 'possible' } });
    const long = 'x'.repeat(2000);
    for (let i = 0; i < 50; i++) ok({ type: 'object', target: { kind: 'node', id: 'n_1' }, objection: { text: long, premise: long } });
    assert.equal(store.apply({ actor: ana, op: { type: 'object', target: { kind: 'node', id: 'n_1' }, objection: { text: 'one more' } } }).code, 'full');
    for (let i = 0; i < 100; i++) { ok({ type: 'prefer', id: 'n_1', on: i % 2 === 0 }); await new Promise((r) => setImmediate(r)); }
    let seq = 0;
    let frames = 0;
    while (seq < 151) { const m = await c.next((x) => x.t === 'ops'); for (const e of m.batch) assert.equal(e.seq, ++seq); frames++; }
    assert.ok(frames > 10, `${frames} frames`);
    assert.ok(JSON.stringify(store.log).length < 300_000, 'the log holds each objection once');
    // What a client adds to an op is not kept, sent on or saved.
    c.send({ t: 'op', opId: 'op_x', op: { type: 'prefer', id: 'n_1', on: true, junk: 'JUNK', target: { junk: 'JUNK' } } });
    const { batch } = await c.next((x) => x.t === 'ops');
    assert.deepEqual(batch[0].op, { type: 'prefer', id: 'n_1', on: true });
    ok({ type: 'add_node', node: { id: 'n_2', type: 'driver', text: 'Rent' } });
    const r = store.apply({ actor: ana, op: { type: 'object', target: { kind: 'node', id: 'n_2', junk: 'JUNK' }, objection: { text: 'no', junk: 'JUNK' } } });
    assert.doesNotMatch(JSON.stringify(r.envelope), /JUNK/);
    await c.close();
  } finally { await srv.close(); }
});

test('a full server drops the session nobody is in, and only then turns people away', async () => {
  const srv = await startServer({ port: 0, dataDir: tmp, createOrchestrator, maxSessions: 2, log: quiet });
  const join = async (session) => { const c = await client(srv.url); c.send({ t: 'hello', name: 'Ana', session }); return c; };
  const id = async (c) => (await c.next((m) => m.t === 'welcome')).session;
  try {
    const a = await join();
    const first = await id(a);
    a.send({ t: 'send', text: 'What if?' });
    await a.next((m) => m.t === 'ops');
    await a.close();
    const b = await join();
    const c = await join();
    await Promise.all([id(b), id(c)]);
    assert.equal(srv.sessions.has(first), false, 'the empty one made room');
    const d = await join(first);
    assert.equal(await new Promise((r) => d.ws.once('close', (code) => r(code))), 1013);
    await b.close();
    const back = await join(first);
    const w = await back.next((m) => m.t === 'welcome');
    assert.equal(w.snapshot.nodes[0].text, 'What if?', 'and its map was saved');
    await Promise.all([c.close(), back.close()]);
  } finally { await srv.close(); }
});

test('a connection that shows no sign of life is closed', async () => {
  const srv = await startServer({ port: 0, dataDir: tmp, createOrchestrator, heartbeatMs: 60, log: quiet });
  try {
    const dead = new WebSocket(srv.url.replace('http', 'ws') + '/ws', { autoPong: false });
    const c = await client(srv.url);
    await new Promise((r) => dead.once('close', r));
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(c.ws.readyState, WebSocket.OPEN, 'one that answers stays');
    await c.close();
  } finally { await srv.close(); }
});

test('a run limit holds across the connections of one address', async () => {
  const srv = await startServer({ port: 0, dataDir: tmp, createOrchestrator, limits: createLimits({ FS_RUNS_PER_MIN: '2' }), log: quiet });
  try {
    for (const expected of ['message', 'message', 'error']) {
      const c = await client(srv.url);
      c.send({ t: 'hello', name: 'Ana' });
      await c.next((m) => m.t === 'welcome');
      c.send({ t: 'send', text: 'What if?', clientId: 'c1' });
      const m = await c.next((x) => x.t === 'message' || x.t === 'error');
      assert.equal(m.t, expected);
      if (expected === 'error') assert.deepEqual([m.code, m.clientId], ['rate_limited', 'c1']);
      await c.close();
    }
  } finally { await srv.close(); }
});

test('hello, send, ops broadcast, errors, presence, persistence round trip', async () => {
  let srv = await startServer({ port: 0, dataDir: tmp, createOrchestrator, log: quiet });
  const a = await client(srv.url);
  a.send({ t: 'send', text: 'too early' });
  assert.match((await a.next((m) => m.t === 'error')).message, /hello/);

  a.send({ t: 'hello', name: 'Ana', role: 'facilitator' });
  const w = await a.next((m) => m.t === 'welcome');
  assert.match(w.session, /^s_[a-z0-9]+$/);
  assert.equal(w.you.kind, 'person');
  assert.equal(w.you.name, 'Ana');
  assert.equal(w.snapshot.seq, 0);
  assert.deepEqual(w.snapshot.nodes, []);
  assert.deepEqual(w.messages, []);
  assert.equal(w.settings.paused, false);
  const session = w.session;

  const b = await client(srv.url);
  b.send({ t: 'hello', session, name: 'Ben' });
  const wb = await b.next((m) => m.t === 'welcome');
  assert.equal(wb.session, session);
  const pres = await a.next((m) => m.t === 'presence' && m.people.length === 2);
  assert.deepEqual(pres.people.map((p) => p.name).sort(), ['Ana', 'Ben']);

  // A chat message: the person's line, then the idea, reach everyone.
  a.send({ t: 'send', text: 'What if every neighbourhood had a library of things by 2040?', clientId: 'c1' });
  const msg = await b.next((m) => m.t === 'message');
  assert.equal(msg.message.role, 'person');
  const ops = await b.next((m) => m.t === 'ops');
  assert.equal(ops.batch[0].op.type, 'add_node');
  assert.equal(ops.batch[0].op.node.id, 'idea');
  assert.equal(ops.batch[0].seq, 1);
  await a.next((m) => m.t === 'ops');

  // A direct human edit goes to the store and is broadcast; a bad one errors to the sender only.
  a.send({ t: 'op', opId: 'edit-1', op: { type: 'update_node', id: 'idea', baseVersion: 1, patch: { text: 'A library of things nearby' } } });
  const edit = await b.next((m) => m.t === 'ops');
  assert.equal(edit.batch[0].opId, 'edit-1');
  assert.equal(edit.batch[0].actor.id, w.you.id);
  assert.equal(edit.batch[0].effects.nodes[0].protected, true);
  await a.next((m) => m.t === 'ops');
  a.send({ t: 'op', opId: 'edit-1', op: { type: 'update_node', id: 'idea', patch: { text: 'again' } } });
  const dup = await a.next((m) => m.t === 'error');
  assert.equal(dup.opId, 'edit-1');
  assert.equal(dup.code, 'duplicate');
  a.send({ t: 'op', opId: 'edge-1', op: { type: 'add_edge', edge: { from: 'idea', to: 'idea', verb: 'may_lead_to' } } });
  assert.equal((await a.next((m) => m.t === 'error')).opId, 'edge-1');

  // Ops applied within one tick go out as one batch.
  b.send({ t: 'action', kind: 'expand', target: 'idea', clientId: 'c2' });
  const burst = await a.next((m) => m.t === 'ops');
  assert.equal(burst.batch.length, 3);
  assert.deepEqual(burst.batch.map((e) => e.seq), [3, 4, 5]);
  b.send({ t: 'action', kind: 'teleport' });
  assert.match((await b.next((m) => m.t === 'error')).message, /unknown action/);

  // Pause and settings route through the orchestrator, including set_settings sent as an op.
  a.send({ t: 'pause' });
  await b.next((m) => m.t === 'ops' && m.batch.some((e) => e.op.type === 'set_settings' && e.op.patch.paused === true));
  a.send({ t: 'op', opId: 'resume-op', op: { type: 'set_settings', patch: { paused: false, phase: 'imagine' } } });
  await b.next((m) => m.t === 'ops' && m.batch.some((e) => e.op.patch?.phase === 'imagine'));
  assert.deepEqual(lastOrchestrator.calls.filter((c) => c[0] !== 'action').map((c) => c[0]), ['pause', 'resume', 'settings']);

  // Presence is broadcast but never stored.
  b.send({ t: 'presence', selection: ['idea'] });
  const p2 = await a.next((m) => m.t === 'presence' && m.people.some((p) => p.selection?.includes('idea')));
  assert.ok(p2);
  const seqBefore = srv.sessions.get(session).store.seq;
  assert.equal(srv.sessions.get(session).store.log.some((e) => JSON.stringify(e).includes('presence')), false);

  // Bad session ids are refused (they name files on disk).
  const c = await client(srv.url);
  c.send({ t: 'hello', session: '../../etc/passwd', name: 'Eve' });
  assert.match((await c.next((m) => m.t === 'error')).message, /invalid session/);
  await c.close();

  const before = srv.sessions.get(session).store.snapshot();
  await a.close(); await b.close();
  await srv.close();

  // Restart on the same data dir: the session comes back from data/<id>.jsonl.
  assert.ok(fs.existsSync(path.join(tmp, `${session}.jsonl`)));
  srv = await startServer({ port: 0, dataDir: tmp, createOrchestrator, log: quiet });
  try {
    const exp = await rawGet(srv.port, `/api/session/${session}/graph`);
    assert.equal(exp.status, 200);
    assert.equal(JSON.parse(exp.body).nodes.length, 4);
    assert.equal((await rawGet(srv.port, '/api/session/s_unknown1/graph')).status, 404);
    const d = await client(srv.url);
    d.send({ t: 'hello', session, name: 'Ana' });
    const w2 = await d.next((m) => m.t === 'welcome');
    assert.equal(w2.snapshot.seq, seqBefore);
    assert.deepEqual(w2.snapshot.nodes, before.nodes);
    assert.deepEqual(w2.settings, before.settings);
    assert.equal(w2.messages.length, 1);
    assert.equal(w2.messages[0].text, 'What if every neighbourhood had a library of things by 2040?');
    // The restored store keeps counting and keeps idempotency.
    d.send({ t: 'op', opId: 'edit-1', op: { type: 'update_node', id: 'idea', patch: { text: 'again' } } });
    assert.equal((await d.next((m) => m.t === 'error')).code, 'duplicate');
    d.send({ t: 'op', opId: 'after-restart', op: { type: 'add_node', node: { type: 'driver', text: 'Budget pressure' } } });
    assert.equal((await d.next((m) => m.t === 'ops')).batch[0].seq, seqBefore + 1);
    await d.close();
  } finally { await srv.close(); }
});

test('with the real orchestrator in mock mode, a message seeds the idea and agents contribute', async (t) => {
  try { await import('../server/orchestrator.js'); } catch (err) { return t.skip(`orchestrator not loadable yet: ${err.message}`); }
  process.env.FS_MOCK = '1';
  const srv = await startServer({ port: 0, dataDir: tmp, log: quiet });
  try {
    const a = await client(srv.url);
    a.send({ t: 'hello', name: 'Ana' });
    await a.next((m) => m.t === 'welcome');
    a.send({ t: 'send', text: 'What if every neighbourhood had a library of things by 2040?', clientId: 'c1' });
    const idea = await a.next((m) => m.t === 'ops' && m.batch.some((e) => e.op.node?.id === 'idea'), 3000);
    assert.ok(idea);
    const agentOp = await a.next((m) => m.t === 'ops' && m.batch.some((e) => e.actor.kind === 'agent' && e.op.type === 'add_node'), 5000);
    assert.ok(agentOp);
    a.send({ t: 'pause' });
    await a.next((m) => m.t === 'ops' && m.batch.some((e) => e.op.type === 'set_settings' && e.op.patch.paused === true), 3000);
    await a.close();
  } finally { await srv.close(); }
});

test('server hardening: idle session eviction restores from disk, rate limits bursts, rejects malformed frames', async () => {
  const srv = await startServer({ port: 0, dataDir: tmp, createOrchestrator, idleSessionMs: 60, rateLimit: { burst: 3, perSec: 1 }, log: quiet });
  try {
    const a = await client(srv.url);
    a.send({ t: 'hello', name: 'Ana' });
    const w = await a.next((m) => m.t === 'welcome');
    const session = w.session;

    // Malformed payloads are rejected cleanly without crashing (and still count toward the rate limit).
    a.ws.send('[]');
    assert.match((await a.next((m) => m.t === 'error')).message, /JSON objects/);
    a.send({ t: 'send', text: 'x'.repeat(2500), clientId: 'long' });
    assert.match((await a.next((m) => m.t === 'error')).message, /exceeds/);
    a.send({ t: 'settings', patch: ['bad'] });
    assert.match((await a.next((m) => m.t === 'error')).message, /object/);

    // Burst past the rate limit (burst: 3; 2 consumed above -> 3rd succeeds, 4th is rate_limited).
    a.send({ t: 'settings', patch: { intent: 'critique' } });
    a.send({ t: 'settings', patch: { intent: 'innovation' } });
    const limited = await a.next((m) => m.t === 'error' && m.code === 'rate_limited');
    assert.equal(limited.code, 'rate_limited');

    // Seed an item through a fresh client, disconnect, let the session go idle and get evicted,
    // then reconnect and confirm it restores transparently from disk.
    const b = await client(srv.url);
    b.send({ t: 'hello', session, name: 'Ben' });
    await b.next((m) => m.t === 'welcome');
    b.send({ t: 'send', text: 'Should we merge the clinics?', clientId: 'm1' });
    await b.next((m) => m.t === 'ops' && m.batch.some((e) => e.op.node?.id === 'idea'));
    await a.close();
    await b.close();

    // Wait for the idle sweeper to evict the session from memory.
    for (let i = 0; i < 30 && srv.sessions.has(session); i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(srv.sessions.has(session), false, 'idle session was evicted from memory');

    const c = await client(srv.url);
    c.send({ t: 'hello', session, name: 'Ana' });
    const w2 = await c.next((m) => m.t === 'welcome');
    assert.equal(w2.snapshot.nodes.find((n) => n.id === 'idea')?.text, 'Should we merge the clinics?');
    await c.close();
  } finally { await srv.close(); }
});
