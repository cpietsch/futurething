// Deterministic stand-in for the LLM (FS_MOCK=1). Same interface as createLLM(): streamLines
// and complete. It reads the calling task from `agent` ("systems:expand") and the labelled user
// prompt (IDEA:, METHOD:, NOW:, TARGET:, MAP:, LINKS:, REGENERATE: ...) and streams plausible,
// topic- and method-aware NDJSON: ~300ms to the first line, 60-250ms between lines, chunked at
// random points so the line splitter is exercised exactly as with a real stream.
//
// Scripts live per method in server/methods/*-mock.js (futures, decision, research) plus the core
// tasks every method shares (mock-core.js). Wording comes from the seed (methods/topic.js), so any
// seed gets specific-sounding but clearly generic items. The library-of-things worked example has
// its own fixture (futures-mock.js LIBRARY), used only for that seed.

import { createLineSplitter } from './llm.js';
import { methodOf } from '../shared/methods/index.js';
import { topicOf } from './methods/topic.js';
import { CORE, replyScript } from './methods/mock-core.js';
import { FUTURES, LIBRARY, isLibrary } from './methods/futures-mock.js';
import { DECISION } from './methods/decision-mock.js';
import { RESEARCH } from './methods/research-mock.js';
import { STUDIO_SCRIPTS } from './methods/studio-mock.js';

function hash(s) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function rng(seed) { let s = seed || 1; return () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) ^ Math.imul(s ^ (s >>> 13), 3266489909)) >>> 0) / 4294967296; }

/** Read the labelled sections of a user prompt. */
export function parsePrompt(user = '') {
  const get = (label) => (user.match(new RegExp(`^${label}: (.*)$`, 'm')) || [])[1]?.trim() || '';
  const nums = user.match(/^NOW: (\d{4})\s+HORIZON: (\d{4})/m) || [];
  const section = (label) => {
    const m = user.match(new RegExp(`^${label}:\\n([\\s\\S]*?)(?=^[A-Z]{3,}:|(?![\\s\\S]))`, 'm'));
    return m ? m[1].split('\n').map((l) => l.trim()).filter(Boolean) : [];
  };
  const map = section('MAP').map((l) => {
    const m = l.match(/^[-*\s]*(\S+)\s+\[(\w+)\]\s+(.*?)(?:\s+\((?:(\d{4})|stage (\d+)[^)]*)\))?(?:\s+\{[^}]*\})?(?:\s+\|.*)?$/);
    return m ? { id: m[1], type: m[2], text: m[3], year: m[4] ? +m[4] : undefined, stage: m[5] !== undefined ? +m[5] : undefined, raw: l } : null;
  }).filter(Boolean);
  const links = section('LINKS').map((l) => {
    const m = l.match(/^(\S+?):\s+(\S+)\s.*?->\s+(\S+)/);
    return m ? { id: m[1], from: m[2], to: m[3] } : null;
  }).filter(Boolean);
  const regenerate = section('REGENERATE').map((l) => {
    const m = l.match(/^-\s*(\S+)\s+\[(\w+)\]\s+(.*?)\s*\|\s*parent\s+(\S+)/);
    return m ? { id: m[1], group: m[2], text: m[3], parent: m[4] } : null;
  }).filter(Boolean);
  const firstId = (s) => s.split(/\s+/)[0] || '';
  return {
    idea: get('IDEA'), method: methodOf(get('METHOD') || undefined).id, question: get('QUESTION'),
    now: +nums[1] || 2026, horizon: +nums[2] || 2040, limit: +(get('LIMIT').match(/\d+/) || [])[0] || 0,
    target: firstId(get('TARGET')), targetText: get('TARGET').replace(/^\S+\s+(\[\w+\]\s+)?/, ''),
    other: firstId(get('OTHER')), claim: firstId(get('CLAIM')), objection: get('OBJECTION'),
    replacementId: firstId(get('REPLACEMENT')), replacement: get('REPLACEMENT').replace(/^\S+\s+/, ''),
    original: get('ORIGINAL').replace(/^\S+\s+/, ''), focus: get('FOCUS').split(/[\s,]+/).filter(Boolean), task: get('TASK'), kind: get('KIND'),
    map, links, regenerate,
  };
}

const BY_METHOD = { futures: FUTURES, decision: DECISION, research: RESEARCH, studio: STUDIO_SCRIPTS };

/**
 * The script for a task: test overrides, then the library fixture (futures, that seed only), the
 * method's scripts, the core scripts, generated replies, any script of the same agent, and finally
 * a first ring of consequences.
 */
export function scriptFor(agent, p, overrides = {}) {
  const tables = [overrides];
  if (p.method === 'futures' && isLibrary(p.idea)) tables.push(LIBRARY);
  tables.push(BY_METHOD[p.method] || FUTURES, CORE);
  for (const t of tables) if (t[agent]) return t[agent];
  if (/:reply$/.test(agent)) return replyScript(agent.split(':')[0]);
  const prefix = agent ? agent.split(':')[0] + ':' : '\0';
  for (const t of tables) { const k = Object.keys(t).find((x) => x.startsWith(prefix)); if (k) return t[k]; }
  return CORE['systems:consequences'];
}

export function createMockLLM({ speed = Number(process.env.FS_MOCK_SPEED) || 1, scripts = {} } = {}) {
  const wait = (ms, signal) => new Promise((res) => {
    if (signal?.aborted) return res(false);
    const t = setTimeout(() => res(true), ms * speed);
    signal?.addEventListener('abort', () => { clearTimeout(t); res(false); }, { once: true });
  });

  async function streamLines({ system = '', user = '', signal, onLine, agent = '', onText } = {}) {
    const t0 = performance.now();
    const p = parsePrompt(user);
    p.t = topicOf(p.idea);
    const objs = scriptFor(agent, p, scripts)(p);
    const rand = rng(hash(agent + user.slice(0, 200)));
    const lines = [];
    const splitter = createLineSplitter((obj) => { if (!signal?.aborted) { lines.push(obj); try { onLine?.(obj); } catch (e) { console.error('[mock] onLine', e); } } });
    let ttftMs = null;
    if (!(await wait(260 + rand() * 80, signal))) return done();
    for (const obj of objs) {
      const text = JSON.stringify(obj) + '\n';
      // Split each line into two chunks at a random point, like real SSE deltas.
      const cut = 1 + Math.floor(rand() * (text.length - 2));
      for (const part of [text.slice(0, cut), text.slice(cut)]) {
        if (signal?.aborted) return done();
        if (ttftMs === null) ttftMs = Math.round(performance.now() - t0);
        onText?.(part);
        splitter.push(part);
        if (!(await wait(10 + rand() * 20, signal))) return done();
      }
      if (!(await wait(50 + rand() * 200, signal))) return done();
    }
    splitter.end();
    return done();
    function done() {
      return { lines, ttftMs, ms: Math.round(performance.now() - t0), usage: { prompt_tokens: Math.round((system.length + user.length) / 4), completion_tokens: lines.length * 30 }, aborted: !!signal?.aborted, bad: splitter.stats.bad, agent };
    }
  }

  async function complete({ user = '', signal, agent = 'orchestrator:summary' } = {}) {
    let out = '';
    await streamLines({ user, signal, agent, onText: (d) => { out += d; } });
    return out;
  }

  return { streamLines, complete, models: { fast: 'mock-fast', smart: 'mock-smart' }, mock: true };
}
