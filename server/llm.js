// LLM client: Fireworks (OpenAI-compatible) streaming chat completions, read as NDJSON.
// Agents ask for one JSON object per line; models sometimes add fences, prose, trailing
// commas or pretty-print. The scanner below extracts top-level objects from the raw stream
// as soon as each one closes, so a line reaches the graph the moment it is complete.

import { createMockLLM } from './mock-llm.js';

const FIRST_TOKEN_MS = Number(process.env.FS_FIRST_TOKEN_MS) || 6000;
// A model that has written this much before its first JSON object is thinking aloud, not answering.
const PROSE_LIMIT = 160;
// Backstop on what one call can cost, in characters. A first draft's prompts stay near 7000. The map
// comes last in a prompt, so cutting the end drops the items furthest from the focus.
export const MAX_PROMPT = 24000;
const ENDPOINT = 'https://api.fireworks.ai/inference/v1/chat/completions';
// Ultra-fast routers first: measured on an 8-item NDJSON reply, DeepSeek ultra-fast streams
// ~1000 tok/s (0.9 s total) against ~170 tok/s for the standard deployment, and Kimi K3.1 Pro
// ultra-fast ~420 tok/s. The Kimi router is a preview, so each tier falls back down a chain.
const DEEPSEEK_ULTRA = 'accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast';
export const DEFAULT_MODELS = {
  fast: process.env.FS_MODEL_FAST || DEEPSEEK_ULTRA,
  smart: process.env.FS_MODEL_SMART || 'accounts/fireworks/routers/kimi-k3p1-pro-ultrafast',
};
// Tried in order when a model is refused (404, 429, 5xx), unreachable, silent past firstTokenMs, or
// answers without one usable line (Kimi sometimes writes its reasoning out instead of the NDJSON).
export const DEFAULT_FALLBACKS = {
  fast: ['accounts/fireworks/models/deepseek-v4p1-flash'],
  smart: [DEEPSEEK_ULTRA, 'accounts/fireworks/models/glm-5p3'],
};

/**
 * Streaming extractor of top-level JSON objects from model text.
 * push(text) any number of times, then end(). Calls onObject(obj) for each object parsed.
 * stats: { objects, bad, skippedChars }.
 */
export function createLineSplitter(onObject) {
  const stats = { objects: 0, bad: 0, skippedChars: 0 };
  let buf = '';           // captured text of the current object
  let depth = 0;
  let inStr = false;
  let esc = false;
  let pendingCheck = false; // newline inside an object: decide on the next non-space char
  let lastSig = '';         // last non-whitespace char inside the object

  function abandon() {
    if (buf.trim()) stats.bad++;
    buf = ''; depth = 0; inStr = false; esc = false; pendingCheck = false; lastSig = '';
  }

  function finish() {
    const text = buf;
    buf = ''; depth = 0; inStr = false; esc = false; pendingCheck = false; lastSig = '';
    const obj = parseLoose(text);
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) { stats.objects++; onObject(obj); }
    else stats.bad++;
  }

  function feedChar(ch) {
    if (depth === 0) {
      if (ch === '{') { buf = '{'; depth = 1; lastSig = '{'; }
      else stats.skippedChars++;
      return;
    }
    if (pendingCheck && !/\s/.test(ch)) {
      pendingCheck = false;
      // A pretty-printed object continues with a closing bracket, a comma or a key.
      // Anything else means the previous line was cut off: drop it and start fresh here.
      if (!'}],"'.includes(ch)) { abandon(); feedChar(ch); return; }
    }
    buf += ch;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      else if (ch === '\n') { buf = buf.slice(0, -1); abandon(); } // raw newline in a string: truncated line
      return;
    }
    if (ch === '\n') {
      if (!',{[:'.includes(lastSig)) pendingCheck = true;
      return;
    }
    if (/\s/.test(ch)) return;
    lastSig = ch;
    if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) finish();
    }
    if (buf.length > 20000) abandon();
  }

  return {
    stats,
    push(text) { for (const ch of text) feedChar(ch); },
    end() { if (depth > 0) abandon(); },
  };
}

// JSON.parse with repairs for the usual model slips (trailing commas, smart quotes as delimiters).
export function parseLoose(text) {
  try { return JSON.parse(text); } catch {}
  const fixed = text.replace(/,\s*([}\]])/g, '$1');
  try { return JSON.parse(fixed); } catch {}
  return null;
}

/** Parse an SSE byte stream; yields `data:` payload strings. */
async function* sseEvents(body, signal) {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const chunk of body) {
    if (signal?.aborted) return;
    rest += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = rest.indexOf('\n')) >= 0) {
      const line = rest.slice(0, i).replace(/\r$/, '');
      rest = rest.slice(i + 1);
      if (line.startsWith('data:')) yield line.slice(5).trim();
    }
  }
  if (rest.startsWith('data:')) yield rest.slice(5).trim();
}

const sleep = (ms, signal) => new Promise((res) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); res(); }, { once: true });
});

class RetryableError extends Error {}

export function createLLM({ mock = process.env.FS_MOCK === '1', models = {}, fallbacks = {}, mockOptions } = {}) {
  if (mock) return createMockLLM(mockOptions);
  const resolved = { ...DEFAULT_MODELS, ...models };
  const chains = { ...DEFAULT_FALLBACKS, ...fallbacks };
  /** The models to try for a tier, in order. A lone model is tried twice (one plain retry). */
  function chainFor(tier) {
    const first = resolved[tier] || tier;
    const chain = [first, ...(chains[tier] || [])].filter((m, i, all) => all.indexOf(m) === i);
    return chain.length > 1 ? chain : [first, first];
  }

  /**
   * Stream one completion. Resolves (never rejects on abort) with
   * { lines, ttftMs, ms, usage, aborted, bad, text, unusable, error?, empty? }.
   * unusable: models whose reply held no JSON line, so the next in the chain was asked;
   * empty: true when none of them wrote one (error says so too).
   * rescue(text): last chance to read a reply without a parsable line; return true to accept it.
   * freeText: the caller wants prose, so a reply without lines is fine (complete()).
   */
  async function streamLines({ model = 'fast', system, user, maxTokens = 700, temperature = 0.7, signal, onLine, agent, onText, firstTokenMs = FIRST_TOKEN_MS, rescue, freeText = false } = {}) {
    const t0 = performance.now();
    const lines = [];
    let ttftMs = null;
    let usage = null;
    let text = '';
    let bad = 0;
    const unusable = [];
    const newSplitter = () => createLineSplitter((obj) => {
      if (signal?.aborted) return;
      lines.push(obj);
      try { onLine?.(obj); } catch (e) { /* a consumer bug must not kill the stream */ console.error('[llm] onLine', e); }
    });
    const bodyFor = (m) => JSON.stringify({
      model: m,
      messages: [{ role: 'system', content: String(system ?? '').slice(0, MAX_PROMPT) }, { role: 'user', content: String(user ?? '').slice(0, MAX_PROMPT) }],
      max_tokens: maxTokens,
      temperature,
      stream: true,
      stream_options: { include_usage: true },
      reasoning_effort: 'none',
    });

    let splitter = newSplitter();
    let reasoning = 0;
    const chain = chainFor(model);
    let served = chain[0];
    for (let attempt = 0; attempt < chain.length; attempt++) {
      served = chain[attempt];
      const last = attempt === chain.length - 1;
      const body = bodyFor(served);
      if (signal?.aborted) break;
      // A stream that sends no content within firstTokenMs is stalled: abort it and retry once.
      const attemptCtl = new AbortController();
      let stalled = false;
      let prose = false;
      const stallTimer = setTimeout(() => { if (ttftMs === null) { stalled = true; attemptCtl.abort(); } }, firstTokenMs);
      const sig = signal ? AbortSignal.any([signal, attemptCtl.signal]) : attemptCtl.signal;
      try {
        const res = await fetch(ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            Authorization: 'Bearer ' + (process.env.FIREWORKS_API_KEY || 'proxy-injected'),
          },
          body,
          signal: sig,
        });
        if (!res.ok) {
          const detail = (await res.text().catch(() => '')).slice(0, 200);
          // 404: a preview router can be withdrawn; the next model in the chain still answers.
          const err = new (res.status === 404 || res.status === 429 || res.status >= 500 ? RetryableError : Error)(`HTTP ${res.status} ${detail}`);
          throw err;
        }
        for await (const data of sseEvents(res.body, sig)) {
          if (data === '[DONE]') break;
          let evt;
          try { evt = JSON.parse(data); } catch { continue; }
          if (evt.usage) usage = evt.usage;
          if (evt.choices?.[0]?.delta?.reasoning_content) reasoning++;
          const delta = evt.choices?.[0]?.delta?.content;
          if (delta) {
            if (ttftMs === null) ttftMs = Math.round(performance.now() - t0);
            text += delta;
            onText?.(delta);
            splitter.push(delta);
            // Do not wait for a model that thinks aloud while another can still answer.
            if (!freeText && !last && !lines.length && splitter.stats.skippedChars > PROSE_LIMIT) { prose = true; break; }
          }
        }
        clearTimeout(stallTimer);
        if (stalled && !signal?.aborted) {
          if (!last) continue;
          return { lines, ttftMs, ms: Math.round(performance.now() - t0), usage, aborted: false, bad: bad + splitter.stats.bad, text, unusable, error: `no content within ${firstTokenMs}ms`, agent, model: served };
        }
        splitter.end();
        if (!freeText && !lines.length && !signal?.aborted && (prose || !rescue?.(text))) {
          unusable.push(served);
          bad += splitter.stats.bad;
          if (!last) {
            // Nothing was handed to the caller yet, so the next model can start from scratch.
            attemptCtl.abort();
            splitter = newSplitter(); ttftMs = null; text = '';
            continue;
          }
          return { lines, ttftMs, ms: Math.round(performance.now() - t0), usage, aborted: false, bad, text, unusable, error: 'the reply had no usable lines', empty: true, agent, model: served };
        }
        break;
      } catch (e) {
        clearTimeout(stallTimer);
        if (signal?.aborted) break;
        if (stalled) {
          // A model that sits silent past firstTokenMs: move on to the next one in the chain.
          if (!last) continue;
          return { lines, ttftMs, ms: Math.round(performance.now() - t0), usage, aborted: false, bad: bad + splitter.stats.bad, text, unusable, error: `no content within ${firstTokenMs}ms${reasoning ? ' (model streamed reasoning)' : ''}`, agent, model: served };
        }
        if (e.name === 'AbortError') break;
        const retryable = e instanceof RetryableError || e.name === 'TypeError' || /fetch failed|ECONN|socket/i.test(e.message);
        // Fall back only before the first token: after that, lines may already be applied.
        if (!last && retryable && ttftMs === null) {
          if (chain[attempt + 1] === served) await sleep(250, signal);
          continue;
        }
        return { lines, ttftMs, ms: Math.round(performance.now() - t0), usage, aborted: false, bad: bad + splitter.stats.bad, text, unusable, error: e.message, agent, model: served };
      }
    }
    return { lines, ttftMs, ms: Math.round(performance.now() - t0), usage, aborted: !!signal?.aborted, bad: bad + splitter.stats.bad, text, unusable, agent, model: served };
  }

  async function complete({ model = 'smart', system, user, maxTokens = 400, signal, temperature = 0.5 } = {}) {
    let out = '';
    const r = await streamLines({ model, system, user, maxTokens, signal, temperature, freeText: true, onText: (d) => { out += d; } });
    if (r.error) throw new Error(r.error);
    return out;
  }

  return { streamLines, complete, models: resolved, chainFor, mock: false };
}
