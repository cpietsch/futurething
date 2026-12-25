// LLM layer: the NDJSON line splitter, the SSE client (with a stubbed fetch) and the mock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLineSplitter, parseLoose, createLLM } from '../server/llm.js';
import { createMockLLM, parsePrompt } from '../server/mock-llm.js';

function split(text, chunk = 1) {
  const out = [];
  const s = createLineSplitter((o) => out.push(o));
  for (let i = 0; i < text.length; i += chunk) s.push(text.slice(i, i + chunk));
  s.end();
  return { out, stats: s.stats };
}

test('splits NDJSON with chunk boundaries anywhere', () => {
  const lines = [{ t: 'node', ref: 'c1', text: 'a {brace} and "quote"' }, { t: 'edge', from: 'idea', to: 'c1' }, { t: 'say', text: 'é ✓' }];
  const text = lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
  for (const chunk of [1, 2, 3, 7, 13, 1000]) {
    const { out, stats } = split(text, chunk);
    assert.deepEqual(out, lines, `chunk ${chunk}`);
    assert.equal(stats.bad, 0);
  }
});

test('tolerates fences, leading prose and trailing commas', () => {
  const text = 'Sure! Here are the lines:\n```json\n{"t":"say","text":"one"},\n{"t":"edge","assumes":["a1",],}\n```\nHope that helps.';
  const { out, stats } = split(text, 4);
  assert.deepEqual(out, [{ t: 'say', text: 'one' }, { t: 'edge', assumes: ['a1'] }]);
  assert.equal(stats.bad, 0);
});

test('skips and counts bad or truncated lines without losing the next one', () => {
  const text = [
    '{"t":"node","text":"cut off', // raw newline inside a string: truncated
    '{"t":"say","text":"kept 1"}',
    '{"t":"node","ref":"x"',        // unterminated object followed by a new line object
    '{"t":"say","text":"kept 2"}',
    '{"t":"say" "missing colon"}',  // balanced but invalid JSON
    '{"t":"say","text":"kept 3"}',
  ].join('\n');
  const { out, stats } = split(text, 5);
  assert.deepEqual(out.map((o) => o.text), ['kept 1', 'kept 2', 'kept 3']);
  assert.equal(stats.bad, 3);
});

test('handles pretty-printed objects and arrays of objects', () => {
  const text = '[\n  {\n    "t": "say",\n    "text": "pretty"\n  },\n  {"t":"node","ref":"c1","detail":"x"}\n]';
  const { out } = split(text, 3);
  assert.deepEqual(out, [{ t: 'say', text: 'pretty' }, { t: 'node', ref: 'c1', detail: 'x' }]);
});

test('parseLoose repairs trailing commas only', () => {
  assert.deepEqual(parseLoose('{"a":[1,2,],}'), { a: [1, 2] });
  assert.equal(parseLoose('{"a":}'), null);
});

// --- SSE client with a stubbed fetch -----------------------------------------------------------

function sseResponse(deltas, { status = 200, delayMs = 0 } = {}) {
  const enc = new TextEncoder();
  const body = new ReadableStream({
    async start(controller) {
      for (const d of deltas) {
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: d } }] })}\n\n`));
      }
      controller.enqueue(enc.encode('data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":7}}\n\ndata: [DONE]\n\n'));
      controller.close();
    },
  });
  return new Response(status === 200 ? body : 'busy', { status });
}

test('streamLines parses SSE deltas into lines and retries once on 5xx', async (t) => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push(JSON.parse(init.body));
    if (calls.length === 1) return sseResponse([], { status: 503 });
    return sseResponse(['{"t":"say",', '"text":"hi"}\n{"t":"no', 'de","ref":"c1"}\n']);
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const llm = createLLM({ mock: false });
  const seen = [];
  const r = await llm.streamLines({ model: 'fast', system: 's', user: 'u', onLine: (l) => seen.push(l) });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].stream, true);
  assert.equal(calls[1].reasoning_effort, 'none');
  assert.match(calls[1].model, /fireworks/);
  assert.deepEqual(seen, [{ t: 'say', text: 'hi' }, { t: 'node', ref: 'c1' }]);
  assert.equal(r.lines.length, 2);
  assert.equal(r.usage.completion_tokens, 7);
  assert.equal(r.aborted, false);
  assert.ok(r.ttftMs >= 0);
});

test('streamLines honours abort immediately and drops later lines', async (t) => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const res = sseResponse(Array.from({ length: 20 }, (_, i) => `{"t":"say","text":"${i}"}\n`), { delayMs: 30 });
    return res;
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const llm = createLLM({ mock: false });
  const ctl = new AbortController();
  const seen = [];
  const started = Date.now();
  const p = llm.streamLines({ system: 's', user: 'u', signal: ctl.signal, onLine: (l) => { seen.push(l); if (seen.length === 2) ctl.abort(); } });
  const r = await p;
  assert.equal(r.aborted, true);
  assert.equal(seen.length, 2);
  assert.ok(Date.now() - started < 500);
});

test('streamLines reports an error after a failed retry instead of throwing', async (t) => {
  const realFetch = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async () => { n++; return new Response('nope', { status: 401 }); };
  t.after(() => { globalThis.fetch = realFetch; });
  const r = await createLLM({ mock: false }).streamLines({ system: 's', user: 'u' });
  assert.equal(n, 1, '4xx other than 429 is not retried');
  assert.match(r.error, /401/);
});

test('a stream with no content before firstTokenMs is abandoned and retried once', async (t) => {
  const realFetch = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async (url, init) => {
    n++;
    if (n === 1) {
      // Headers arrive, then nothing: the body only ends when the request is aborted.
      const body = new ReadableStream({ start(c) { init.signal.addEventListener('abort', () => c.error(Object.assign(new Error('aborted'), { name: 'AbortError' }))); } });
      return new Response(body, { status: 200 });
    }
    return sseResponse(['{"t":"say","text":"second try"}\n']);
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const started = Date.now();
  const r = await createLLM({ mock: false }).streamLines({ system: 's', user: 'u', firstTokenMs: 150 });
  assert.equal(n, 2);
  assert.deepEqual(r.lines, [{ t: 'say', text: 'second try' }]);
  assert.ok(Date.now() - started < 1000);
});

test('the smart tier falls down its chain on 404 and on a stall, without waiting', async (t) => {
  const realFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, init) => {
    const { model } = JSON.parse(init.body);
    asked.push(model);
    if (asked.length === 1) return new Response('model not found', { status: 404 });
    if (asked.length === 2) {
      const body = new ReadableStream({ start(c) { init.signal.addEventListener('abort', () => c.error(Object.assign(new Error('aborted'), { name: 'AbortError' }))); } });
      return new Response(body, { status: 200 });
    }
    return sseResponse(['{"t":"say","text":"third model"}\n']);
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const llm = createLLM({ mock: false, models: { smart: 'a/smart' }, fallbacks: { smart: ['b/ultra', 'c/standard'] } });
  const r = await llm.streamLines({ model: 'smart', system: 's', user: 'u', firstTokenMs: 150 });
  assert.deepEqual(asked, ['a/smart', 'b/ultra', 'c/standard']);
  assert.deepEqual(r.lines, [{ t: 'say', text: 'third model' }]);
  assert.equal(r.model, 'c/standard');
  assert.equal(r.error, undefined);
});

test('a model that thinks aloud instead of writing lines is cut off and the next one answers', async (t) => {
  const realFetch = globalThis.fetch;
  const asked = [];
  let sent = 0;
  globalThis.fetch = async (url, init) => {
    asked.push(JSON.parse(init.body).model);
    if (asked.length > 1) return sseResponse(['{"t":"say","text":"from the next model"}\n']);
    const chunks = Array.from({ length: 60 }, () => 'I need to respond in strict NDJSON and parse the links. ');
    const res = sseResponse(chunks, { delayMs: 10 });
    const count = new TransformStream({ transform(c, ctl) { sent++; ctl.enqueue(c); } });
    return new Response(res.body.pipeThrough(count), { status: 200 });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const llm = createLLM({ mock: false, models: { smart: 'a/smart' }, fallbacks: { smart: ['b/next'] } });
  const r = await llm.streamLines({ model: 'smart', system: 's', user: 'u' });
  assert.deepEqual(asked, ['a/smart', 'b/next']);
  assert.deepEqual(r.lines, [{ t: 'say', text: 'from the next model' }]);
  assert.deepEqual(r.unusable, ['a/smart']);
  assert.equal(r.model, 'b/next');
  assert.equal(r.error, undefined);
  assert.ok(sent < 30, `the rambling stream was dropped early (${sent} chunks read)`);
});

test('a short reply without lines also moves on; when no model writes one, the result says so', async (t) => {
  const realFetch = globalThis.fetch;
  let n = 0;
  globalThis.fetch = async () => { n++; return sseResponse(['I will inspect the links and return only NDJSON.']); };
  t.after(() => { globalThis.fetch = realFetch; });
  const llm = createLLM({ mock: false, models: { smart: 'a/smart' }, fallbacks: { smart: ['b/next'] } });
  const r = await llm.streamLines({ model: 'smart', system: 's', user: 'u' });
  assert.equal(n, 2);
  assert.equal(r.empty, true);
  assert.match(r.error, /no usable lines/);
  // A caller that can read the text keeps it, and one that asked for prose gets it: no second call.
  n = 0;
  const kept = await llm.streamLines({ model: 'smart', system: 's', user: 'u', rescue: (text) => /inspect/.test(text) });
  assert.equal(n, 1);
  assert.equal(kept.error, undefined);
  n = 0;
  assert.match(await llm.complete({ system: 's', user: 'u' }), /inspect the links/);
  assert.equal(n, 1);
});

test('default tiers start on the ultra-fast routers and end on standard deployments', () => {
  const llm = createLLM({ mock: false });
  const fast = llm.chainFor('fast');
  const smart = llm.chainFor('smart');
  if (!process.env.FS_MODEL_FAST) assert.match(fast[0], /routers\/.*ultrafast$/);
  if (!process.env.FS_MODEL_SMART) assert.match(smart[0], /routers\/.*ultrafast$/);
  assert.match(fast.at(-1), /models\//);
  assert.match(smart.at(-1), /models\//);
  assert.deepEqual(llm.chainFor('some/custom-model'), ['some/custom-model', 'some/custom-model'], 'an unknown model gets one plain retry');
});

// --- mock ----------------------------------------------------------------------------------------

test('mock streams idea-aware lines with the right pacing and honours abort', async () => {
  const llm = createMockLLM();
  const user = 'IDEA: What if every neighbourhood had a library of things by 2040?\nNOW: 2026  HORIZON: 2040  INTENT: speculation  PHASE: explore\nMAP:\nidea [idea] What if (2026)';
  const t0 = Date.now();
  const times = [];
  const r = await llm.streamLines({ agent: 'scout:signals', user, onLine: () => times.push(Date.now() - t0) });
  assert.ok(times[0] >= 250 && times[0] < 600, `first line at ${times[0]}ms`);
  assert.ok(r.lines.some((l) => l.t === 'node' && l.type === 'signal' && l.source?.passage));
  assert.ok(r.lines.some((l) => l.t === 'node' && l.type === 'signal' && l.lead === true && !l.source?.passage));

  const ctl = new AbortController();
  const seen = [];
  const p = llm.streamLines({ agent: 'systems:consequences', user, signal: ctl.signal, onLine: (l) => { seen.push(l); if (seen.length === 3) ctl.abort(); } });
  const r2 = await p;
  assert.equal(r2.aborted, true);
  assert.equal(seen.length, 3);
});

test('mock scenarios produce a 2x2: two uncertainties, four banded scenarios at the horizon', async () => {
  const llm = createMockLLM({ speed: 0.05 });
  const r = await llm.streamLines({ agent: 'scenarios:matrix', user: 'IDEA: What if every street had a repair café?\nNOW: 2026  HORIZON: 2045  INTENT: speculation  PHASE: explore\nMAP:\n' });
  const sc = r.lines.filter((l) => l.type === 'scenario');
  assert.equal(r.lines.filter((l) => l.type === 'uncertainty').length, 2);
  assert.equal(sc.length, 4);
  assert.ok(sc.every((s) => s.year === 2045 && s.band && s.bandReason));
  assert.match(sc[0].detail, /repair café/);
});

test('parsePrompt reads the labelled sections, including store.summary marks', () => {
  const p = parsePrompt('IDEA: x\nNOW: 2026  HORIZON: 2040  INTENT: a  PHASE: b\nTARGET: n_1 [scenario] The van (2040)\nLINKS:\ne_1: idea "x" -may_lead_to-> n_2 "y" | because: z\nMAP:\nn_2 [consequence] Waits grow (2031) {contested} | links: may_lead_to->n_3\nn_3 [assumption] Every branch stocks it {inferred}');
  assert.equal(p.target, 'n_1');
  assert.deepEqual(p.links[0], { id: 'e_1', from: 'idea', to: 'n_2' });
  assert.equal(p.map[0].year, 2031);
  assert.equal(p.map[0].text, 'Waits grow');
  assert.equal(p.map[1].type, 'assumption');
});
