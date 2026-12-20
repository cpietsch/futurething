// Segmented "Graph | Helix" toggle in the top map toolbar, plus URL/localStorage persistence
// and context-aware interaction hints.
import { h } from './dom.js';

export const VIEWS = [
  { id: 'graph', label: 'Graph', aria: 'Layered graph view, 2D' },
  { id: 'helix', label: 'Helix', aria: 'Helix view, 3D' },
];

const KEY = 'ft-view';
const norm = (v) => {
  const s = String(v || '').toLowerCase();
  return s === 'graph' ? 'graph' : s === 'helix' ? 'helix' : null;
};

/** Default view: ?view= in the URL wins, then localStorage, then 'helix'. */
export function initialView(search = location.search) {
  const fromUrl = norm(new URLSearchParams(search).get('view'));
  if (fromUrl) return fromUrl;
  try { return norm(localStorage.getItem(KEY)) || 'helix'; } catch { return 'helix'; }
}

/** Remember view choice and keep ?view= in the URL in step (without creating a history entry). */
export function rememberView(mode) {
  const m = norm(mode);
  if (!m) return;
  try { localStorage.setItem(KEY, m); } catch { /* private mode */ }
  const u = new URL(location.href);
  if (m === 'graph') u.searchParams.set('view', 'graph');
  else u.searchParams.delete('view');
  if (u.href !== location.href) history.replaceState(history.state, '', u);
}

/** Contextual interaction hint text for the current view and axis kind. */
export function hintFor(mode, axisKind) {
  const stages = axisKind === 'stages';
  if (mode === 'graph') {
    return stages
      ? 'Drag to pan · Scroll through stages · Pinch or Ctrl+scroll to zoom'
      : 'Drag to pan · Scroll to move · Pinch or Ctrl+scroll to zoom';
  }
  return stages
    ? 'Drag to rotate · Scroll through stages · Pinch or Ctrl+scroll to zoom'
    : 'Drag to rotate · Scroll to move in time · Pinch or Ctrl+scroll to zoom';
}

/**
 * Segmented radio switch matching .phase-steps styling.
 * @param {{ onChange(mode: 'graph'|'helix') }} o
 */
export function createViewSwitch(o) {
  let mode = 'helix';
  const buttons = VIEWS.map((v) => h('button', {
    type: 'button', role: 'radio', 'data-view': v.id, 'aria-label': v.aria, 'aria-checked': 'false', tabindex: '-1',
    title: `${v.aria} (V)`, 'data-testid': `view-${v.id}`,
    onclick: () => { if (mode !== v.id) o.onChange(v.id); },
  }, v.label));
  const el = h('div', { class: 'view-switch', role: 'radiogroup', 'aria-label': 'Map view', 'data-testid': 'view-switch' },
    buttons[0], buttons[1]);

  el.addEventListener('keydown', (ev) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(ev.key)) return;
    ev.preventDefault();
    const next = mode === 'graph' ? 'helix' : 'graph';
    o.onChange(next);
    buttons.find((b) => b.dataset.view === next)?.focus();
  });

  function set(m) {
    mode = norm(m) || mode;
    for (const b of buttons) {
      const on = b.dataset.view === mode;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    el.dataset.view = mode;
  }
  set(mode);
  return { el, set, get mode() { return mode; } };
}
