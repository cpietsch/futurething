// The Share panel under its button in the chat header: copy a link, copy the map as text, and on a
// touch device the system's own share sheet. What the link does depends on where the map is kept.
import { h } from './dom.js';
import { canPack, mapAsText, packMap } from '../share.js';

const COPIED_MS = 2200;

/** Without https (a server in the local network) there is no clipboard API: then the old way. */
async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* not there, or not allowed */ }
  const back = document.activeElement;
  const field = h('textarea', { readonly: true, class: 'sr-only' });
  field.value = text;
  document.body.append(field);
  field.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* then by hand */ }
  field.remove();
  back?.focus?.({ preventScroll: true });
  return ok;
}

/**
 * @param {HTMLElement} button
 * @param {{ store: object, onServer: () => boolean, announce: (text: string) => void }} o
 *   onServer: the server keeps the map, so its plain address opens it for others
 */
export function createSharePanel(button, { store, onServer, announce }) {
  let panel = null; // { el, close(), update() } while it is open

  function open() {
    const own = !onServer(); // the link has to carry the map
    let link = null;         // made before it is asked for: some browsers copy only within the click itself
    let turn = 0;
    let timer = 0;

    const about = h('p', {}, own
      ? 'The link contains the whole map and the chat. Whoever opens it gets their own copy.'
      : 'Everyone who can reach this server can open the link. They see and change this same map.');
    const hint = h('p', { class: 'share-hint', hidden: !own }, 'It is a long link. If an app cuts it off, copy the map as text.');
    const copyButton = (label, cls, testid, text) => h('button', { type: 'button', class: cls, 'data-testid': testid,
      async onclick(ev) {
        const b = ev.currentTarget, t = text();
        if (!await copy(t)) return byHand(t);
        b.textContent = 'Copied';
        announce('Copied');
        setTimeout(() => { b.textContent = label; }, COPIED_MS);
      } }, label);
    const linkButton = copyButton('Copy link', 'btn-primary', 'share-link', () => link);
    const sheetButton = matchMedia('(pointer: coarse)').matches && navigator.share
      ? h('button', { type: 'button', class: 'btn-text', 'data-testid': 'share-sheet',
        onclick: () => navigator.share({ title: store.item('idea')?.text, url: link }).catch(() => { /* closed again */ }) }, 'Send with an app')
      : null;
    const el = h('div', { class: 'share-panel', role: 'dialog', 'aria-labelledby': 'share-title', 'data-testid': 'share-panel', tabindex: '-1' },
      h('h2', { id: 'share-title' }, 'Share this map'), about,
      h('div', { class: 'share-row' }, linkButton,
        copyButton('Copy as text', 'btn-text', 'share-text', () => mapAsText({ settings: store.state.settings, ...store.liveGraph() })), sheetButton),
      hint);

    function byHand(text) {
      hint.textContent = 'This browser does not let the page copy. Copy the marked text yourself.';
      hint.hidden = false;
      el.querySelector('.share-hand')?.remove();
      const field = h('textarea', { class: 'share-hand', readonly: true, rows: 3, 'aria-label': 'Copy this text' });
      field.value = text;
      el.append(field);
      field.focus();
      field.select();
      field.scrollTop = 0;
    }

    function setLink(url) {
      link = url;
      for (const b of [linkButton, sheetButton]) if (b) b.disabled = !url;
    }
    async function makeLink() {
      if (!own) return setLink(`${location.origin}/?s=${store.state.session}`);
      const mine = ++turn;
      const { messages, ...snapshot } = store.exportSnapshot();
      const packed = canPack() ? await packMap({ snapshot, messages }) : null;
      if (mine !== turn) return;
      setLink(packed && `${location.origin}/#${packed}`);
      if (!packed) hint.hidden = true;
      if (!packed) about.textContent = canPack() ? 'This map is too large for a link. Copy it as text instead.' : 'This browser is too old to make a link. Copy the map as text instead.';
    }

    const outside = (ev) => { if (!el.contains(ev.target) && !button.contains(ev.target)) close(); };
    const unsubscribe = store.subscribe((changes) => { // agents may still be adding: the link keeps up
      if (!changes.has('graph') && !changes.has('messages')) return;
      clearTimeout(timer);
      timer = setTimeout(makeLink, 400);
    });
    document.addEventListener('pointerdown', outside, true);

    setLink(null);
    makeLink();
    button.after(el);
    button.setAttribute('aria-expanded', 'true');
    el.focus({ preventScroll: true });
    panel = { el, end() { turn = 0; clearTimeout(timer); unsubscribe(); document.removeEventListener('pointerdown', outside, true); } };
  }

  function close() {
    if (!panel) return;
    panel.end();
    if (panel.el.contains(document.activeElement)) button.focus();
    panel.el.remove();
    panel = null;
    button.setAttribute('aria-expanded', 'false');
  }

  button.addEventListener('click', () => { if (panel) close(); else open(); });
  button.parentElement.addEventListener('keydown', (ev) => {
    if (!panel || ev.key !== 'Escape') return;
    ev.stopPropagation(); // it closes this, not the card on the map
    close();
  });

  return { close };
}
