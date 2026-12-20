// Segmented "Graph | Helix" toggle in the top map toolbar, plus URL/localStorage persistence
// and context-aware interaction hints (rendered as compact icon badges with tooltips).
import { h, clear } from './dom.js';

export const VIEWS = [
  { id: 'graph', label: 'Graph', aria: 'Layered graph view, 2D' },
  { id: 'helix', label: 'Helix', aria: 'Helix view, 3D' },
];

const KEY = 'ft-view';
const SVG_NS = 'http://www.w3.org/2000/svg';

const VIEW_ICONS = {
  graph: [
    ['circle', { cx: '8', cy: '3.2', r: '1.6' }],
    ['circle', { cx: '3.5', cy: '12.5', r: '1.6' }],
    ['circle', { cx: '12.5', cy: '12.5', r: '1.6' }],
    ['path', { d: 'M7.2 4.6L4.3 11M8.8 4.6l2.9 6.4' }],
  ],
  helix: [
    ['path', { d: 'M4 2.2c0 3 8 3 8 5.8s-8 2.8-8 5.8M12 2.2c0 3-8 3-8 5.8s8 2.8 8 5.8' }],
  ],
};

function makeViewSvg(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '13');
  svg.setAttribute('height', '13');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.4');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of VIEW_ICONS[name] || []) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}

const HINT_ICONS = {
  rotate: [
    ['path', { d: 'M13 6.3A5.2 5.2 0 0 0 3.6 5M3 9.7a5.2 5.2 0 0 0 9.4 1.3' }],
    ['path', { d: 'M3.2 2.5V5.2h2.7M12.8 13.5v-2.7h-2.7' }],
  ],
  pan: [
    ['path', { d: 'M8 2v12M2 8h12M6 4l2-2 2 2M6 12l2 2 2-2M4 6l-2 2 2 2M12 6l2 2-2 2' }],
  ],
  scroll: [
    ['rect', { x: '4.25', y: '1.75', width: '7.5', height: '12.5', rx: '3.75' }],
    ['path', { d: 'M8 4.75v2.75' }],
  ],
  zoom: [
    ['circle', { cx: '7', cy: '7', r: '4.5' }],
    ['path', { d: 'M10.3 10.3L14 14M7 5v4M5 7h4' }],
  ],
};

function makeHintSvg(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.4');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of HINT_ICONS[name] || []) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}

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

/** Structured interaction hint items for the current view and axis kind. */
export function hintItemsFor(mode, axisKind) {
  const stages = axisKind === 'stages';
  return [
    mode === 'graph'
      ? { icon: 'pan', label: 'Drag to pan' }
      : { icon: 'rotate', label: 'Drag to rotate' },
    stages
      ? { icon: 'scroll', label: 'Scroll through stages' }
      : { icon: 'scroll', label: mode === 'graph' ? 'Scroll to move' : 'Scroll to move in time' },
    { icon: 'zoom', label: 'Pinch or Ctrl+scroll to zoom' },
  ];
}

/** Contextual interaction hint text for the current view and axis kind. */
export function hintFor(mode, axisKind) {
  return hintItemsFor(mode, axisKind).map((it) => it.label).join(' · ');
}

/** Render the icon-only hint bar with accessible labels and instant hover tooltips. */
export function renderHint(el, mode, axisKind) {
  if (!el) return;
  clear(el);
  for (const it of hintItemsFor(mode, axisKind)) {
    el.append(h('span', {
      class: 'hint-item',
      role: 'img',
      tabindex: '0',
      'aria-label': it.label,
      'data-tooltip': it.label,
    }, makeHintSvg(it.icon)));
  }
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
  }, makeViewSvg(v.id), h('span', {}, v.label)));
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
