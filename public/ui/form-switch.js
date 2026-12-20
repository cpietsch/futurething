// The "3D | 2D" switch in the map nav, the hint text that goes with each form, and where the
// chosen form is remembered: ?view= in the URL first (a shared link opens in its form), then
// this person's last choice (localStorage), then the helix.
import { h } from './dom.js';

export const FORMS = [
  { id: '3d', label: '3D', aria: 'Helix, 3D' },
  { id: '2d', label: '2D', aria: 'Tree, 2D' },
];
export const HINT = {
  '3d': 'Drag to turn · Scroll to travel in time · Pinch to zoom',
  '2d': 'Drag to pan · Scroll to travel in time · Pinch to zoom',
};
export const HINT_STAGES = {
  '3d': 'Drag to turn · Scroll through stages · Pinch to zoom',
  '2d': 'Drag to pan · Scroll through stages · Pinch to zoom',
};
export const hintFor = (mode, axisKind) => (axisKind === 'stages' ? HINT_STAGES : HINT)[mode === '2d' ? '2d' : '3d'];
const KEY = 'fs-view';
const norm = (v) => (String(v || '').toLowerCase() === '2d' ? '2d' : String(v || '').toLowerCase() === '3d' ? '3d' : null);

/** The form to open in: ?view= wins, then the remembered choice, then 3D. */
export function initialForm(search = location.search) {
  const fromUrl = norm(new URLSearchParams(search).get('view'));
  if (fromUrl) return fromUrl;
  try { return norm(localStorage.getItem(KEY)) || '3d'; } catch { return '3d'; }
}

/** Remember the form for this person and keep the URL in step (without a history entry). */
export function rememberForm(mode) {
  const m = norm(mode); if (!m) return;
  try { localStorage.setItem(KEY, m); } catch { /* private mode */ }
  const u = new URL(location.href);
  if (m === '2d') u.searchParams.set('view', '2d'); else u.searchParams.delete('view');
  if (u.href !== location.href) history.replaceState(history.state, '', u);
}

/**
 * A two-option radio group styled like the phase nav (current option underlined).
 * @param {{ onChange(mode: '3d'|'2d') }} o
 */
export function createFormSwitch(o) {
  let mode = '3d';
  const buttons = FORMS.map((f) => h('button', {
    type: 'button', role: 'radio', 'data-form': f.id, 'aria-label': f.aria, 'aria-checked': 'false', tabindex: '-1',
    title: `${f.aria} (V)`, 'data-testid': `form-${f.id}`,
    onclick: () => { if (mode !== f.id) o.onChange(f.id); },
  }, f.label));
  const el = h('div', { class: 'form-switch', role: 'radiogroup', 'aria-label': 'Map form', 'data-testid': 'form-switch' },
    buttons[0], h('span', { class: 'fs-sep', 'aria-hidden': 'true' }), buttons[1]);
  // roving focus: arrows move between the two options and choose
  el.addEventListener('keydown', (ev) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(ev.key)) return;
    ev.preventDefault();
    const next = mode === '3d' ? '2d' : '3d';
    o.onChange(next);
    buttons.find((b) => b.dataset.form === next)?.focus();
  });
  function set(m) {
    mode = norm(m) || mode;
    for (const b of buttons) {
      const on = b.dataset.form === mode;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    el.dataset.form = mode;
  }
  set(mode);
  return { el, set, get mode() { return mode; } };
}
