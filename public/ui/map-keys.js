// Map shortcuts: V toggles Graph / Helix, + and − zoom, 0 fits, 1–4 jump to a level.
// Ignored while typing (inputs, text areas, selects, editable text), with ctrl/cmd/alt held
// (those belong to the browser) and when something else already handled the key.

const TYPING = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

export function isTyping(target) {
  return !!(target && target.closest && target.closest(TYPING));
}

/**
 * @param {{ toggleView?: () => void, zoomBy(f: number), fit(), level(i: number), enabled?: () => boolean, step?: number }} o
 * @returns {() => void} detach
 */
export function attachMapKeys(o, target = window) {
  const step = o.step || 1.4;
  function onKey(ev) {
    if (ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey || ev.isComposing) return;
    if (isTyping(ev.target)) return;
    if (o.enabled && !o.enabled()) return;
    const k = ev.key;
    let handled = true;
    if ((k === 'v' || k === 'V') && o.toggleView) o.toggleView();
    else if (k === '+' || k === '=' || ev.code === 'NumpadAdd') o.zoomBy(step);
    else if (k === '-' || k === '_' || k === '−' || ev.code === 'NumpadSubtract') o.zoomBy(1 / step);
    else if (k === '0' || ev.code === 'Numpad0') o.fit();
    else if (/^[1-4]$/.test(k)) o.level(Number(k) - 1);
    else handled = false;
    if (handled) ev.preventDefault();
  }
  target.addEventListener('keydown', onKey);
  return () => target.removeEventListener('keydown', onKey);
}
