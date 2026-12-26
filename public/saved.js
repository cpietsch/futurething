// The maps this browser keeps. On Vercel the server stores nothing, so this is the only copy of a
// map; the Node server keeps its own and never writes here. A small list beside the maps names them,
// so that the start page can show them without reading every map.
import { shortId } from '/shared/protocol.js';
import { cleanMap } from '/shared/clean.js';
import { local } from './ui/storage.js';

const PREFIX = 'ft-session:';
const LIST = 'ft-maps';

const parse = (raw) => { try { return JSON.parse(raw); } catch { return null; } };
const questionOf = (map) => {
  const idea = map?.snapshot?.nodes?.find?.((n) => n?.id === 'idea')?.text;
  return idea || map?.messages?.find?.((m) => m?.role === 'person')?.text || '';
};
const entry = (id, map, at) => ({ id, question: questionOf(map), method: map?.snapshot?.settings?.method || 'futures', items: map?.snapshot?.nodes?.length || 0, at });

/** The kept maps that have a question, newest first: { id, question, method, items, at (ms, 0 when unknown) }. */
export function listMaps() {
  let list = parse(local.get(LIST));
  if (!Array.isArray(list)) { // maps kept before there was a list
    list = local.keys().filter((k) => k.startsWith(PREFIX)).map((k) => entry(k.slice(PREFIX.length), parse(local.get(k)), 0));
    local.set(LIST, JSON.stringify(list));
  }
  return list.filter((m) => m?.id && m.question).sort((a, b) => (b.at || 0) - (a.at || 0));
}

/** @returns {{ snapshot: object, messages: object[] } | null} */
export function loadMap(id) {
  const map = parse(local.get(PREFIX + id));
  return map && typeof map === 'object' ? map : null;
}

/** Keep a map. False when the browser refuses (blocked, or full): then it is gone with the page. */
export function saveMap(id, map, at = Date.now()) {
  const known = listMaps();
  if (!local.set(PREFIX + id, JSON.stringify(map))) return false;
  local.set(LIST, JSON.stringify([entry(id, map, at), ...known.filter((m) => m.id !== id)]));
  return true;
}

/**
 * Puts a map from elsewhere (a shared link, an example) into this browser as one of the visitor's own.
 * @param {{ snapshot: object, messages: object[] }} map
 * @returns {string | null} its new id, for /?s=<id>; null when this is no map, or the browser refuses to keep it
 */
export function copyMap(map) {
  const copy = cleanMap(map);
  const id = shortId('s');
  return copy && saveMap(id, copy) ? id : null;
}

export function removeMap(id) {
  local.remove(PREFIX + id);
  local.set(LIST, JSON.stringify(listMaps().filter((m) => m.id !== id)));
}
