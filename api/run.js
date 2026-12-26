// Vercel streaming SSE endpoint: hydrates a GraphStore from the client snapshot, runs the
// requested action/op through the Orchestrator, and streams S2C events back as SSE frames.

import { C2S, S2C, shortId } from '../shared/protocol.js';
import { GraphStore } from '../server/graph.js';
import { Orchestrator } from '../server/orchestrator.js';
import { createLLM } from '../server/llm.js';
import { accessConfig, clientAddress, createLimits, inWords, readJson, refusal, sendJson } from '../server/guard.js';
import { LIMITS, cleanAction, cleanRound, cleanSend, echo, isObj } from '../server/validate.js';

// Counted in this instance's memory. Vercel reuses an instance for many requests but may run several,
// so these are a brake, not a guarantee; README.md "Deploy to Vercel" has the firewall rule for that.
const limits = createLimits(process.env, { vercel: true });
const STARTS_AGENTS = new Set([C2S.send, C2S.action]);

export default async function handler(req, res) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' }, { allow: 'POST' });
  const config = accessConfig(process.env, { vercel: true });
  const no = refusal(req, config);
  if (no) return sendJson(res, no.status, no.body);

  const address = clientAddress(req, config);
  const busy = (retryAfter, error) => sendJson(res, 429, { error, code: 'rate_limited' }, { 'retry-after': String(retryAfter) });
  const calls = limits.requests.take(address);
  if (!calls.ok) return busy(calls.retryAfter, `Too many requests. Try again in ${inWords(calls.retryAfter)}.`);

  let body;
  try {
    body = await readJson(req, LIMITS.body);
  } catch (err) {
    return sendJson(res, err.status || 400, { error: err.status ? err.message : 'the request could not be read' });
  }

  const request = body.request;
  if (!isObj(request) || typeof request.t !== 'string') {
    return sendJson(res, 400, { error: 'request must be an object with string field t' });
  }
  if (STARTS_AGENTS.has(request.t)) {
    const run = limits.run(address);
    if (!run.ok) return busy(run.retryAfter, run.error);
  }
  await stream(res, body, request);
}

async function stream(res, body, request) {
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
  const back = echo(request);
  const sendError = (message, extra = {}) => sendEvent({ t: S2C.error, message, ...back, ...extra });

  const session = typeof body.session === 'string' && /^s_[a-z0-9]{4,24}$/.test(body.session)
    ? body.session
    : shortId('s');
  const store = GraphStore.fromSnapshot({ ...(isObj(body.snapshot) ? body.snapshot : {}), session });

  const youIn = isObj(body.you) ? body.you : {};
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

  orchestrator.roundNo = cleanRound(body); // all a request needs from the chat so far

  store.on('op', (env) => sendEvent({ t: S2C.ops, batch: [env] }));

  const timeoutMs = Number(process.env.FS_VERCEL_TIMEOUT_MS || 54000);
  const safetyTimer = setTimeout(() => {
    if (finished) return;
    sendError('This took too long and was stopped. What is on the map stays.', { code: 'time_limit' });
    orchestrator.close();
    if (!res.writableEnded && !res.destroyed) res.end();
  }, timeoutMs);
  safetyTimer.unref?.();
  // A sign of life while the agents think: the browser takes a long silence for a lost connection.
  const beat = setInterval(() => { if (!res.writableEnded && !res.destroyed) res.write(': still here\n\n'); }, 10000);
  beat.unref?.();

  // Nobody waits for the answer any more: stop the model calls.
  res.on('close', () => {
    clearInterval(beat);
    if (!finished) orchestrator.close();
  });
  if (res.destroyed) { finished = true; clearTimeout(safetyTimer); clearInterval(beat); orchestrator.close(); return; }

  try {
    switch (request.t) {
      case C2S.send: {
        const r = cleanSend(request);
        if (r.error) { sendError(r.error); break; }
        await orchestrator.send({ ...r, actor, clientId: back.clientId });
        await orchestrator.idle();
        break;
      }
      case C2S.action: {
        const r = cleanAction(request);
        if (r.error) { sendError(r.error); break; }
        await orchestrator.action({ ...r, actor, clientId: back.clientId });
        await orchestrator.idle();
        break;
      }
      case C2S.op: {
        const op = request.op;
        if (!isObj(op)) {
          sendError('op must be an object');
          break;
        }
        if (op.type === 'set_settings' && isObj(op.patch)) {
          const { paused, ...rest } = op.patch;
          if (paused === true) orchestrator.pause(actor);
          if (paused === false) orchestrator.resume(actor);
          if (Object.keys(rest).length) {
            const r = await orchestrator.settings(rest, actor);
            if (r && r.ok === false) sendError(r.error, { code: r.code });
          }
          break;
        }
        const r = store.apply({ opId: request.opId, actor, branch: typeof request.branch === 'string' ? request.branch : 'main', op });
        if (!r.ok) sendError(r.error, { code: r.code });
        break;
      }
      case C2S.settings: {
        if (request.patch !== undefined && !isObj(request.patch)) {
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
        sendError('unknown message type');
    }
  } catch (err) {
    console.error('[api/run]', request.t, err);
    sendError('Something went wrong with that request.');
  } finally {
    finished = true;
    clearTimeout(safetyTimer);
    clearInterval(beat);
    orchestrator.close();
    if (!res.writableEnded && !res.destroyed) res.end();
  }
}
