// Segmented "Graph | Helix" toggle in the top map toolbar, plus URL/localStorage persistence
// and the one-line hint: that items can be clicked, until one was; then how to move the map, until it was.
import { h, clear } from './dom.js';
import { local } from './storage.js';

export const VIEWS = [
  { id: 'graph', label: 'Graph', aria: 'Layered graph view, 2D' },
  { id: 'helix', label: 'Helix', aria: 'Helix view, 3D' },
];

const KEY = 'ft-view';
const HINT_KEYS = { ask: 'ft-hint-ask-done', move: 'ft-hint-done' };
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
  ask: [
    ['path', { d: 'M3.5 2.5l9.5 5-4 1.4-1.6 4z' }],
  ],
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
  return norm(local.get(KEY)) || 'helix';
}

/** Remember view choice and keep ?view= in the URL in step (without creating a history entry). */
export function rememberView(mode) {
  const m = norm(mode);
  if (!m) return;
  local.set(KEY, m);
  const u = new URL(location.href);
  if (m === 'graph') u.searchParams.set('view', 'graph');
  else u.searchParams.delete('view');
  if (u.href !== location.href) history.replaceState(history.state, '', u);
}

/** What there is to say first: that every item can be questioned; later what moves the map, for a mouse or for fingers. */
export function hintItemsFor(mode, axisKind, touch = false, asked = true) {
  if (!asked) return [{ icon: 'ask', label: touch ? 'Tap anything to question it' : 'Click anything to question it' }];
  const stages = axisKind === 'stages';
  if (touch) {
    return mode === 'graph'
      ? [{ icon: 'pan', label: 'Drag to pan' }, { icon: 'zoom', label: 'Pinch to zoom' }]
      : [{ icon: 'rotate', label: 'Drag to turn or move' }, { icon: 'zoom', label: 'Pinch to zoom' }];
  }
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

const done = new Set(Object.keys(HINT_KEYS).filter((k) => local.get(HINT_KEYS[k]) === '1'));

/** Render the hint that is still of use, or nothing for someone who has done both before. */
export function renderHint(el, mode, axisKind, { touch = false } = {}) {
  el.hidden = done.has('ask') && done.has('move');
  clear(el);
  for (const it of hintItemsFor(mode, axisKind, touch, done.has('ask'))) el.append(h('span', { class: 'hint-item' }, makeHintSvg(it.icon), it.label));
}

/**
 * An item was opened ('ask') or the map moved ('move'): that hint has done its work, now and on later
 * visits. True the first time.
 */
export function hintDone(what) {
  if (done.has(what)) return false;
  done.add(what);
  local.set(HINT_KEYS[what], '1');
  return true;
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
