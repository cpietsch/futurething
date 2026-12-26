// What a request changed, to be put on a map that went on meanwhile. The server answers from the map as it
// was at Send, with a whole copy of everything it touched ("effects"). Put down as it is, such a copy undoes
// what happened since, in this tab or in another one with the same map. So only the difference is taken.
import { cleanSnapshot, isObj } from '/shared/clean.js';

const LISTS = new Set(['objections', 'prefs', 'bandMoves', 'assumptions', 'evidence']); // these grow: two additions are both right
const WITH_STATUS = new Set(['prevStatus', 'supersededBy', 'replacedBy']); // say why the status is what it is

/** Equal in content; a field that is undefined counts as absent. */
export function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) !== Array.isArray(b) || !a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => same(a[k], b[k]));
}
const without = (list = [], other = []) => list.filter((x) => !other.some((y) => same(x, y)));

function difference(was, now) {
  const change = { id: now.id, steps: (now.version || 0) - (was.version || 0), fields: {}, lists: {} };
  for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) {
    if (k === 'version' || same(was[k], now[k])) continue;
    if (LISTS.has(k)) change.lists[k] = { add: without(now[k], was[k]), drop: without(was[k], now[k]) };
    else change.fields[k] = [was[k], now[k]];
  }
  return change;
}

/**
 * Follows what the server knows while it answers one request.
 * @param {object} snapshot  the map as it was sent
 * @returns {(env: object) => object} the same envelope with `changes` in place of `effects`:
 *   { nodes, edges, branches: ({ id, item } for a new one | { id, steps, fields, lists })[], settings? }
 */
export function serverView(snapshot) {
  const start = cleanSnapshot(snapshot); // the server begins with exactly this
  const known = Object.fromEntries(['nodes', 'edges', 'branches'].map((kind) => [kind, new Map(start[kind].map((x) => [x.id, x]))]));
  let { settings } = start;
  return ({ effects, ...env }) => {
    if (!isObj(effects)) return env;
    const changes = {};
    for (const kind of Object.keys(known)) {
      changes[kind] = (effects[kind] || []).filter(Boolean).map((now) => {
        const was = known[kind].get(now.id);
        known[kind].set(now.id, now);
        return was ? difference(was, now) : { id: now.id, item: now };
      });
    }
    if (effects.settings) { changes.settings = difference(settings, effects.settings); settings = effects.settings; }
    return { ...env, changes };
  };
}

/** `item` with a change on it. Where both sides changed the same field, a person's change counts, not an agent's. */
export function changed(item, { steps, fields, lists }, byPerson) {
  const out = { ...item };
  if (steps) out.version = (item.version || 1) + steps;
  for (const [k, { add, drop }] of Object.entries(lists)) {
    const mine = k === 'prefs' ? (item[k] || []).filter((p) => !add.some((q) => q.by?.id === p.by?.id)) : item[k]; // one star each
    out[k] = [...without(mine, drop), ...without(add, mine)];
  }
  const stays = (k) => fields[k] && !same(item[k], fields[k][0])
    && (!byPerson || (k === 'status' && item.status === 'superseded' && fields.status[1] === 'contested')); // an objection does not bring back what was removed
  for (const [k, [, now]] of Object.entries(fields)) {
    if (stays(WITH_STATUS.has(k) ? 'status' : k)) continue;
    if (now === undefined) delete out[k]; else out[k] = now;
  }
  return out;
}
