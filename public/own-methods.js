// The methods somebody made in the Studio, kept in this browser like the maps. A draft is kept as it was
// typed, complete or not; cleanStudio() decides what a map may use.
import { shortId } from '/shared/protocol.js';
import { cleanStudio } from '/shared/methods/studio.js';
import { packText, unpackText } from './share.js';
import { local } from './ui/storage.js';

const KEY = 'ft-methods';
const VERSION = 's1'; // of a link that carries a method: /studio/#s1=<packed>
const MOST_SHARED = 20; // methods from links that nobody changed: the oldest make way for new ones

/** All of them, the last one worked on first: { id, at, draft }. */
export function listMethods() {
  let list = null;
  try { list = JSON.parse(local.get(KEY)); } catch { /* not ours */ }
  return (Array.isArray(list) ? list : []).filter((m) => typeof m?.id === 'string' && m.draft && typeof m.draft === 'object').sort((a, b) => (b.at || 0) - (a.at || 0));
}

/** Those a map can use: { id, spec }. */
export const readyMethods = () => listMethods().map(({ id, draft }) => ({ id, spec: cleanStudio(draft) })).filter((m) => m.spec);

/** Keep a draft. False when the browser refuses. `shared`: it only came in a link, so it never takes the place of one the visitor made. */
export function saveMethod(id, draft, shared = false) {
  const all = [{ id, at: Date.now(), draft, ...(shared && { shared }) }, ...listMethods().filter((m) => m.id !== id)];
  let n = 0;
  return local.set(KEY, JSON.stringify(all.filter((m) => !m.shared || ++n <= MOST_SHARED)));
}
export const removeMethod = (id) => local.set(KEY, JSON.stringify(listMethods().filter((m) => m.id !== id)));
export const newMethodId = () => shortId('k');

/** The id of a method of the visitor's own with exactly this content, or null. */
export function findMethod(spec) {
  const same = JSON.stringify(cleanStudio(spec));
  return readyMethods().find((m) => JSON.stringify(m.spec) === same)?.id || null;
}

/** @returns {Promise<string>} what stands behind the # of /studio/ */
export const packMethod = (spec) => packText(VERSION, JSON.stringify(cleanStudio(spec)));
/** The method in a link, or null when it is damaged or none. */
export async function unpackMethod(link) {
  const text = await unpackText(VERSION, link, 20000);
  try { return cleanStudio(JSON.parse(text)); } catch { return null; }
}
