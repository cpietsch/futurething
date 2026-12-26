// One short line at the bottom of the map: what just happened, what the next click will do, and at
// most one button (Undo, Cancel). Screen readers hear it through the page's live region.
import { h, clear } from './dom.js';

/**
 * @param {HTMLElement} el
 * @param {{ announce?: (text: string) => void }} [o]
 */
export function createNotice(el, { announce = () => {} } = {}) {
  let timer = 0;
  let held = false; // stays until hide(): a state, not a message

  function hide() { clearTimeout(timer); held = false; el.hidden = true; clear(el); }

  /** @param {string} text  @param {{ action?: { label: string, run: () => void }, hold?: boolean, ms?: number }} [opts] */
  function show(text, { action = null, hold = false, ms = action ? 8000 : 3200 } = {}) {
    clearTimeout(timer);
    held = hold;
    clear(el);
    el.append(h('span', {}, text), action ? h('button', { type: 'button', class: 'btn-small', 'data-testid': 'notice-action',
      onclick: () => { hide(); action.run(); } }, action.label) : '');
    el.hidden = false;
    announce(text);
    const expire = () => { if (el.contains(document.activeElement)) timer = setTimeout(expire, 2000); else hide(); }; // not from under someone's finger
    if (!hold) timer = setTimeout(expire, ms);
  }

  return { show, hide, get held() { return held; } };
}
