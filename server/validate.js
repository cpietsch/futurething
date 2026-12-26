// What clients may send. Everything a browser hands over (a chat message, an action, an edit, and on
// Vercel the whole map) ends up in the store and in model prompts, so records are rebuilt field by
// field. The rules for a map are in shared/clean.js, because the browser checks a shared link with them.

import { ACTIONS } from '../shared/protocol.js';
import { LIMITS, id, ids, int, isId, isObj, pack, str } from '../shared/clean.js';

export * from '../shared/clean.js';

/** The number of the last round: sent on its own, or read off the messages of an older client. */
export function cleanRound(body) {
  const rounds = Array.isArray(body.messages) ? body.messages.slice(-5000).map((m) => int(m?.round, 0, 1e6) || 0) : [];
  return rounds.reduce((a, b) => Math.max(a, b), int(body.round, 0, 1e6) || 0);
}

// ---------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------

const bad = (error) => ({ error });
const PARAM_TEXTS = { text: 'the text', premise: 'the premise', replacement: 'the replacement' };
const PARAM_IDS = ['assumption', 'branch', 'message', 'target'];

/** The echo fields a reply carries back to the sender. */
export const echo = (m) => pack({ clientId: str(m?.clientId, 100), opId: str(m?.opId, 200) });

/** C2S.send -> { text, selection } or { error }. */
export function cleanSend(m) {
  if (typeof m.text !== 'string' || !m.text.trim()) return bad('empty message');
  if (m.text.length > LIMITS.text) return bad(`message exceeds ${LIMITS.text} characters`);
  return { text: m.text.trim(), selection: ids(m.selection) };
}

/** C2S.action -> { kind, target, params } or { error }. Unknown params are left out. */
export function cleanAction(m) {
  if (typeof m.kind !== 'string' || !ACTIONS.includes(m.kind)) return bad(`unknown action ${str(String(m.kind), 40)}`);
  if (m.params !== undefined && !isObj(m.params)) return bad('action params must be an object');
  const p = m.params || {};
  const params = {};
  for (const [k, what] of Object.entries(PARAM_TEXTS)) {
    if (typeof p[k] !== 'string') continue;
    if (p[k].length > LIMITS.text) return bad(`${what} exceeds ${LIMITS.text} characters`);
    params[k] = p[k];
  }
  for (const k of PARAM_IDS) if (isId(p[k])) params[k] = p[k];
  for (const k of ['on', 'ask']) if (typeof p[k] === 'boolean') params[k] = p[k];
  if (['matrix', 'arcs'].includes(p.method)) params.method = p.method;
  if (['original', 'variant', 'both'].includes(p.keep)) params.keep = p.keep;
  const target = Array.isArray(m.target) ? ids(m.target, 10) : id(m.target);
  return pack({ kind: m.kind, target, params });
}
