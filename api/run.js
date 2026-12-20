// Vercel streaming SSE endpoint: hydrates a GraphStore from the client snapshot, runs the
// requested action/op through the Orchestrator, and streams S2C events back as SSE frames.

import { C2S, S2C, ACTIONS, shortId } from '../shared/protocol.js';
import { GraphStore } from '../server/graph.js';
import { Orchestrator } from '../server/orchestrator.js';
import { createLLM } from '../server/llm.js';

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_LEN = 2000;
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  if (isPlainObject(req.body)) return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) throw new Error('request body too large');
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });

  let body;
  try {
    body = await readBody(req);
  } catch (err) {
    return sendJson(res, 400, { error: `invalid JSON body: ${err.message}` });
  }

  const request = body?.request;
  if (!isPlainObject(request) || typeof request.t !== 'string') {
    return sendJson(res, 400, { error: 'request must be an object with string field t' });
  }

  res.statusCode = 200;
  res.setHeader('content-type', 'text/event-stream; charset=utf-8');
  res.setHeader('cache-control', 'no-cache, no-transform');
  res.setHeader('connection', 'keep-alive');
  res.setHeader('x-accel-buffering', 'no');
  res.setHeader('x-content-type-options', 'nosniff');
  res.flushHeaders?.();

  let finished = false;
  const sendEvent = (msg) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`data: ${JSON.stringify(msg)}\n\n`);
  };
  const sendError = (message, extra = {}) => sendEvent({ t: S2C.error, message, ...extra });

  const session = typeof body.session === 'string' && /^s_[a-z0-9]{4,24}$/.test(body.session)
    ? body.session
    : shortId('s');
  const snap = isPlainObject(body.snapshot) ? body.snapshot : {};
  const store = GraphStore.fromSnapshot({
    session,
    settings: isPlainObject(snap.settings) ? snap.settings : {},
    seq: snap.seq,
    nodes: Array.isArray(snap.nodes) ? snap.nodes : [],
    edges: Array.isArray(snap.edges) ? snap.edges : [],
    branches: Array.isArray(snap.branches) ? snap.branches : [],
  });

  const youIn = isPlainObject(body.you) ? body.you : {};
  const pid = typeof youIn.id === 'string' && /^p_[a-z0-9]{4,24}$/.test(youIn.id) ? youIn.id : shortId('p');
  const name = typeof youIn.name === 'string' && youIn.name.trim() ? youIn.name.trim().slice(0, 60) : 'Guest';
  const actor = { kind: 'person', id: pid, name };

  const llm = createLLM();
  const orchestrator = new Orchestrator({
    store,
    llm,
    emit: (type, payload = {}) => sendEvent({ t: type, ...payload }),
    log: console,
  });

  const rawMessages = Array.isArray(body.messages) ? body.messages : Array.isArray(snap.messages) ? snap.messages : [];
  orchestrator.messages = rawMessages
    .filter((m) => isPlainObject(m) && !m._local && !m._synthetic)
    .map((m) => structuredClone(m));

  store.on('op', (env) => sendEvent({ t: S2C.ops, batch: [env] }));

  const timeoutMs = Number(process.env.FS_VERCEL_TIMEOUT_MS || 54000);
  const safetyTimer = setTimeout(() => {
    if (finished) return;
    sendError('time limit reached; stopping current run');
    orchestrator.close();
    if (!res.writableEnded && !res.destroyed) res.end();
  }, timeoutMs);
  safetyTimer.unref?.();

  res.on('close', () => {
    if (!finished) orchestrator.close();
  });

  try {
    switch (request.t) {
      case C2S.send: {
        if (typeof request.text !== 'string' || !request.text.trim()) {
          sendError('empty message', { clientId: request.clientId });
          break;
        }
        if (request.text.length > MAX_TEXT_LEN) {
          sendError(`message exceeds ${MAX_TEXT_LEN} characters`, { clientId: request.clientId });
          break;
        }
        const sel = Array.isArray(request.selection) ? request.selection.filter((x) => typeof x === 'string').slice(0, 50) : [];
        await orchestrator.send({ text: request.text.trim(), selection: sel, actor, clientId: request.clientId });
        await orchestrator.idle();
        break;
      }
      case C2S.action: {
        if (typeof request.kind !== 'string' || !ACTIONS.includes(request.kind)) {
          sendError(`unknown action ${request.kind}`, { clientId: request.clientId });
          break;
        }
        if (request.params !== undefined && !isPlainObject(request.params)) {
          sendError('action params must be an object', { clientId: request.clientId });
          break;
        }
        await orchestrator.action({ kind: request.kind, target: request.target, params: request.params || {}, actor, clientId: request.clientId });
        await orchestrator.idle();
        break;
      }
      case C2S.op: {
        const op = request.op;
        if (!isPlainObject(op)) {
          sendError('op must be an object', { opId: request.opId });
          break;
        }
        if (op.type === 'set_settings' && isPlainObject(op.patch)) {
          const { paused, ...rest } = op.patch;
          if (paused === true) orchestrator.pause(actor);
          if (paused === false) orchestrator.resume(actor);
          if (Object.keys(rest).length) {
            const r = await orchestrator.settings(rest, actor);
            if (r && r.ok === false) sendError(r.error, { opId: request.opId, code: r.code });
          }
          break;
        }
        const r = store.apply({ opId: request.opId, actor, branch: typeof request.branch === 'string' ? request.branch : 'main', op });
        if (!r.ok) sendError(r.error, { opId: request.opId, code: r.code });
        break;
      }
      case C2S.settings: {
        if (request.patch !== undefined && !isPlainObject(request.patch)) {
          sendError('settings patch must be an object');
          break;
        }
        const r = await orchestrator.settings(request.patch || {}, actor);
        if (r && r.ok === false) sendError(r.error, { code: r.code });
        await orchestrator.idle();
        break;
      }
      case C2S.pause:
        orchestrator.pause(actor);
        break;
      case C2S.resume:
        orchestrator.resume(actor);
        break;
      default:
        sendError(`unknown message type ${request.t}`);
    }
  } catch (err) {
    console.error('[api/run]', request.t, err);
    sendError(err.message || String(err), { clientId: request.clientId });
  } finally {
    finished = true;
    clearTimeout(safetyTimer);
    orchestrator.close();
    if (!res.writableEnded && !res.destroyed) res.end();
  }
}
