import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { GraphStore } from '../server/graph.js';
import healthHandler from '../api/health.js';
import runHandler from '../api/run.js';

function makeReq({ method = 'POST', body = {} } = {}) {
  const req = Readable.from([JSON.stringify(body)]);
  req.method = method;
  req.headers = { 'content-type': 'application/json' };
  return req;
}

function makeRes() {
  const headers = new Map();
  let body = '';
  const listeners = new Map();
  return {
    statusCode: 200,
    writableEnded: false,
    destroyed: false,
    setHeader(k, v) { headers.set(k.toLowerCase(), v); },
    getHeader(k) { return headers.get(k.toLowerCase()); },
    flushHeaders() {},
    write(chunk) { body += String(chunk); },
    end(chunk = '') {
      if (chunk) body += String(chunk);
      this.writableEnded = true;
      for (const fn of listeners.get('finish') || []) fn();
      for (const fn of listeners.get('close') || []) fn();
    },
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    getBody() { return body; },
  };
}

function parseSse(raw) {
  return raw
    .split('\n')
    .filter((l) => l.startsWith('data:'))
    .map((l) => JSON.parse(l.slice(5).trim()));
}

test('GraphStore.fromSnapshot restores nodes, edges, branches, settings and seq', () => {
  const store = GraphStore.fromSnapshot({
    session: 's_snap01',
    seq: 7,
    settings: { method: 'futures', horizon: 2045 },
    nodes: [
      { id: 'idea', type: 'idea', text: 'What if every street had solar shade?', year: 2026, _seq: 1, _pending: true },
      { id: 'n_1', type: 'consequence', text: 'Summer streets cool by 3°C', year: 2032, _seq: 2 },
    ],
    edges: [
      { id: 'e_1', from: 'idea', to: 'n_1', verb: 'may_lead_to', because: 'shade cuts heat', _seq: 3 },
    ],
    branches: [
      { id: 'b_1', base: 'main', changed: 'a1', replacement: 'a2', resolved: 'both' },
    ],
  });

  assert.equal(store.seq, 7);
  assert.equal(store.settings.horizon, 2045);
  assert.equal(store.node('idea')._seq, undefined);
  assert.equal(store.node('idea')._pending, undefined);
  assert.equal(store.edge('e_1')._seq, undefined);
  assert.deepEqual(store.edge('e_1').assumptions, []);
  assert.deepEqual(store.edge('e_1').evidence, []);
  assert.equal(store.branches.get('b_1').state, 'resolved');
  assert.equal(store.branches.get('b_1').keep, 'both');
});

test('api/health advertises SSE transport', () => {
  const res = makeRes();
  healthHandler({ method: 'GET' }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.getBody()), { ok: true, transport: 'sse' });
});

test('api/run streams mock SSE events for send and applies follow-up op', async () => {
  const prevMock = process.env.FS_MOCK;
  process.env.FS_MOCK = '1';
  try {
    // 1. Send initial idea
    const res1 = makeRes();
    await runHandler(makeReq({
      body: {
        session: 's_vercel1',
        you: { id: 'p_tester1', name: 'Tester' },
        snapshot: { seq: 0, settings: { method: 'futures', horizon: 2040 }, nodes: [], edges: [], branches: [] },
        messages: [],
        request: { t: 'send', text: 'What if every neighbourhood had a library of things by 2040?', selection: [], clientId: 'm_1' },
      },
    }), res1);

    assert.equal(res1.statusCode, 200);
    assert.equal(res1.writableEnded, true);
    const events1 = parseSse(res1.getBody());
    const opBatches = events1.filter((e) => e.t === 'ops');
    const msgs = events1.filter((e) => e.t === 'message');
    assert.ok(opBatches.length > 0, 'expected ops events from send');
    assert.ok(msgs.length > 0, 'expected message events from send');

    // Collect hydrated snapshot from streamed ops
    const nodes = new Map();
    const edges = new Map();
    let lastSeq = 0;
    for (const ev of opBatches) {
      for (const env of ev.batch) {
        lastSeq = Math.max(lastSeq, env.seq);
        for (const n of env.effects?.nodes || []) nodes.set(n.id, n);
        for (const e of env.effects?.edges || []) edges.set(e.id, e);
      }
    }
    const target = [...nodes.values()].find((n) => n.type === 'scenario') || nodes.get('idea');
    assert.ok(target, 'expected at least one node in streamed snapshot');

    // 2. Follow-up op (prefer)
    const res2 = makeRes();
    await runHandler(makeReq({
      body: {
        session: 's_vercel1',
        you: { id: 'p_tester1', name: 'Tester' },
        snapshot: {
          seq: lastSeq,
          settings: { method: 'futures', horizon: 2040 },
          nodes: [...nodes.values()],
          edges: [...edges.values()],
          branches: [],
        },
        messages: [],
        request: { t: 'op', opId: 'op_pref_1', op: { type: 'prefer', id: target.id, on: true } },
      },
    }), res2);

    assert.equal(res2.statusCode, 200);
    assert.equal(res2.writableEnded, true);
    const events2 = parseSse(res2.getBody());
    const prefOps = events2.filter((e) => e.t === 'ops');
    assert.equal(prefOps.length, 1);
    const updatedNode = prefOps[0].batch[0].effects.nodes[0];
    assert.equal(updatedNode.id, target.id);
    assert.ok(updatedNode.prefs.some((p) => p.by?.id === 'p_tester1'));
  } finally {
    if (prevMock === undefined) delete process.env.FS_MOCK;
    else process.env.FS_MOCK = prevMock;
  }
});
