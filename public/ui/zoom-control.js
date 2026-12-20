// The zoom control centered at the top of the map: "−", a horizontal track with the four
// semantic levels as stops (plus the active level name), "+", and "Fit".
// It only reports intents (zoom by, go to a level, fit); the map reports back through update().
// The stops are one slider for assistive tech: aria-valuetext is the level name.
import { h } from './dom.js';
import { LEVELS, LEVEL_ZOOM } from '../view/zoom.js';

export const ZOOM_STEP = 1.4; // one press of + or −

/**
 * @param {HTMLElement} parent
 * @param {{ onZoomBy(factor: number), onLevel(levelId: string), onFit() }} o
 */
export function createZoomControl(parent, o) {
  const levels = LEVELS, levelZoom = LEVEL_ZOOM;
  let cur = { z: 1, level: 'structure' };
  const PAD = 10; // px between the track ends and the outer stops

  const minus = h('button', { type: 'button', class: 'zc-btn', 'aria-label': 'Zoom out', title: 'Zoom out (−)', 'data-testid': 'zoom-out', onclick: () => o.onZoomBy(1 / ZOOM_STEP) }, '−');
  const plus = h('button', { type: 'button', class: 'zc-btn', 'aria-label': 'Zoom in', title: 'Zoom in (+)', 'data-testid': 'zoom-in', onclick: () => o.onZoomBy(ZOOM_STEP) }, '+');
  const fit = h('button', { type: 'button', class: 'zc-btn zc-fit', 'aria-label': 'Fit the map', title: 'Fit (0)', 'data-testid': 'zoom-fit', onclick: () => o.onFit() }, 'Fit');
  const levelLabel = h('span', { class: 'zc-level-label', 'aria-hidden': 'true' }, 'Structure');
  const thumb = h('span', { class: 'zc-thumb', 'aria-hidden': 'true' });
  const track = h('div', {
    class: 'zc-track', role: 'slider', tabindex: '0', 'aria-label': 'Detail level', 'aria-orientation': 'horizontal',
    'aria-valuemin': '1', 'aria-valuemax': '4', 'aria-valuenow': '2', 'aria-valuetext': 'Structure', 'data-testid': 'zoom-level',
  });
  const el = h('div', { class: 'zoom-ctl', role: 'group', 'aria-label': 'Zoom', 'data-testid': 'zoom-control' },
    minus, track, plus, levelLabel, fit);
  parent.append(el);

  let stops = [];
  function build() {
    for (const s of stops) s.remove();
    stops = levels.map((lv, i) => {
      const s = h('div', { class: 'zc-stop', 'data-level': lv.id, title: `${lv.name} (${i + 1})`, 'aria-hidden': 'true' },
        h('span', { class: 'zc-name' }, lv.name));
      s.addEventListener('click', (ev) => { ev.stopPropagation(); o.onLevel(lv.id); });
      track.append(s);
      return s;
    });
    track.append(thumb);
    track.setAttribute('aria-valuemax', String(levels.length));
    layout();
    paint();
  }

  // Stops are evenly spaced left-to-right (Overview → Detail); the thumb follows z on a log scale.
  const stopX = (i) => { const W = track.clientWidth || 104; return PAD + (i * (W - 2 * PAD)) / Math.max(1, levels.length - 1); };
  function layout() { stops.forEach((s, i) => { s.style.left = `${stopX(i)}px`; }); }
  function thumbX(z) {
    const zs = levels.map((lv) => Math.log(levelZoom[lv.id] || 1));
    const lz = Math.log(Math.max(1e-3, z));
    let i = 0;
    while (i < zs.length - 2 && lz > zs[i + 1]) i++;
    const u = (lz - zs[i]) / ((zs[i + 1] - zs[i]) || 1);
    const x = stopX(i) + (stopX(i + 1) - stopX(i)) * u;
    const W = track.clientWidth || 104;
    return Math.max(3, Math.min(W - 3, x));
  }

  function paint() {
    const i = Math.max(0, levels.findIndex((lv) => lv.id === cur.level));
    stops.forEach((s, j) => s.classList.toggle('is-current', j === i));
    const lv = levels[i];
    const name = lv ? lv.name : '';
    levelLabel.textContent = name;
    track.setAttribute('aria-valuenow', String(i + 1));
    track.setAttribute('aria-valuetext', name);
    thumb.style.transform = `translateX(${thumbX(cur.z).toFixed(1)}px)`;
    el.dataset.level = cur.level;
  }

  const idx = () => Math.max(0, levels.findIndex((lv) => lv.id === cur.level));
  const go = (i) => { const lv = levels[Math.max(0, Math.min(levels.length - 1, i))]; if (lv) o.onLevel(lv.id); };
  track.addEventListener('keydown', (ev) => {
    const k = ev.key;
    if (k === 'ArrowUp' || k === 'ArrowRight' || k === 'PageUp') go(idx() + 1);
    else if (k === 'ArrowDown' || k === 'ArrowLeft' || k === 'PageDown') go(idx() - 1);
    else if (k === 'Home') go(0);
    else if (k === 'End') go(levels.length - 1);
    else return;
    ev.preventDefault(); ev.stopPropagation();
  });
  // clicking the track between stops goes to the nearest stop
  track.addEventListener('click', (ev) => {
    const x = ev.clientX - track.getBoundingClientRect().left;
    let best = 0;
    for (let i = 1; i < levels.length; i++) if (Math.abs(stopX(i) - x) < Math.abs(stopX(best) - x)) best = i;
    go(best);
  });

  build();
  return {
    el,
    /** Reflect the map's zoom: { z, level } as reported by onZoom / getZoom. */
    update(z) {
      if (!z) return;
      cur = { z: Number.isFinite(z.z) ? z.z : cur.z, level: z.level || cur.level };
      paint();
    },
    get level() { return cur.level; },
    get levels() { return levels; },
    get levelZoom() { return levelZoom; },
  };
}
