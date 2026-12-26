// The zoom control at the top left of the map: "−", the four reading levels, "+", and "Fit".
// Where there is room the levels stand there by name, like the Graph / Helix switch; on a smaller
// map they are marks on a line, with a dot on the current one and its name beside them.
// It only reports intents (zoom by, go to a level, fit); the map reports back through update().
// The levels are one slider for assistive tech: aria-valuetext is the level name.
import { h } from './dom.js';
import { LEVELS } from '../view/zoom.js';

export const ZOOM_STEP = 1.4; // one press of + or −

/**
 * @param {HTMLElement} parent
 * @param {{ onZoomBy(factor: number), onLevel(levelId: string), onFit() }} o
 */
export function createZoomControl(parent, o) {
  const levels = LEVELS;
  let level = 'structure';

  const minus = h('button', { type: 'button', class: 'zc-btn', 'aria-label': 'Zoom out', title: 'Zoom out (−)', 'data-testid': 'zoom-out', onclick: () => o.onZoomBy(1 / ZOOM_STEP) }, '−');
  const plus = h('button', { type: 'button', class: 'zc-btn', 'aria-label': 'Zoom in', title: 'Zoom in (+)', 'data-testid': 'zoom-in', onclick: () => o.onZoomBy(ZOOM_STEP) }, '+');
  const fit = h('button', { type: 'button', class: 'zc-btn zc-fit', 'aria-label': 'Fit the map', title: 'Back to the opening view (0)', 'data-testid': 'zoom-fit', onclick: () => o.onFit() }, 'Fit');
  const levelLabel = h('span', { class: 'zc-level-label', 'aria-hidden': 'true' });
  const track = h('div', {
    class: 'zc-track', role: 'slider', tabindex: '0', 'aria-label': 'How much the map shows', 'aria-orientation': 'horizontal',
    'aria-valuemin': '1', 'aria-valuemax': String(levels.length), 'data-testid': 'zoom-level',
  });
  const stops = levels.map((lv, i) => h('div', {
    class: 'zc-stop', 'data-level': lv.id, title: `${lv.shows} (${i + 1})`, 'aria-hidden': 'true', onclick: () => o.onLevel(lv.id),
  }, h('span', { class: 'zc-name' }, lv.name)));
  track.append(...stops);
  const el = h('div', { class: 'zoom-ctl', role: 'group', 'aria-label': 'Zoom', 'data-testid': 'zoom-control' },
    minus, track, plus, levelLabel, fit);
  parent.append(el);

  const idx = () => Math.max(0, levels.findIndex((lv) => lv.id === level));
  function paint() {
    const i = idx(), name = levels[i].name;
    stops.forEach((s, j) => s.classList.toggle('is-current', j === i));
    levelLabel.textContent = name;
    track.setAttribute('aria-valuenow', String(i + 1));
    track.setAttribute('aria-valuetext', name);
    el.dataset.level = level;
  }

  const go = (i) => o.onLevel(levels[Math.max(0, Math.min(levels.length - 1, i))].id);
  track.addEventListener('keydown', (ev) => {
    const k = ev.key;
    if (k === 'ArrowUp' || k === 'ArrowRight' || k === 'PageUp') go(idx() + 1);
    else if (k === 'ArrowDown' || k === 'ArrowLeft' || k === 'PageDown') go(idx() - 1);
    else if (k === 'Home') go(0);
    else if (k === 'End') go(levels.length - 1);
    else return;
    ev.preventDefault(); ev.stopPropagation();
  });

  paint();
  return {
    el,
    /** Reflect the map's zoom: { z, level } as reported by onZoom / getZoom. */
    update(z) {
      if (!z?.level || z.level === level) return;
      level = z.level;
      paint();
    },
    get levels() { return levels; },
  };
}
