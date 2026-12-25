// Interactive spotlight wizard: walks new users through the FutureThing interface step by step.
import { h, clear } from './dom.js';

const TOUR_KEY = 'ft-tour-done';
const SVG_NS = 'http://www.w3.org/2000/svg';

function svgIcon(paths, size = 15) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.4');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of paths) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}

const STEPS = [
  {
    id: 'method',
    pane: 'chat', // on a narrow screen, the half of the app this step points at
    title: 'Choose how to think',
    body: 'Start by picking a method: Futures maps consequences and scenarios over time; Decision compares options and risks; Research weighs hypotheses against evidence.',
    tip: 'Once a session has started, switch methods from the menu beside the FutureThing name.',
    selector: () => {
      const setup = document.querySelector('[data-testid=setup]');
      if (setup && getComputedStyle(setup).display !== 'none' && setup.getBoundingClientRect().height > 0) {
        return setup.querySelector('.method-picker') || setup;
      }
      return document.querySelector('.chat-head');
    },
    icon: [['circle', { cx: '8', cy: '8', r: '6' }], ['path', { d: 'M10.4 5.6L9 9l-3.4 1.4L7 7z' }]],
  },
  {
    id: 'chat',
    pane: 'chat',
    title: 'Start with one question',
    body: 'Type a “What if…” question, a decision, or a research prompt—or click a starter prompt. Multiple agents draft ideas, assumptions, and challenges in parallel.',
    tip: 'Select any node or link on the map to ask about it directly in chat.',
    selector: () => document.querySelector('[data-testid=composer]') || document.querySelector('.composer-wrap'),
    icon: [['path', { d: 'M2.5 3.5h11a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H6.6L3.2 14v-2.3H2.5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z' }]],
  },
  {
    id: 'views',
    pane: 'map',
    title: 'Switch views & read in Outline',
    body: 'Toggle between the airy 3D Helix and the flat 2D Graph anytime. Open Outline for a searchable text view of every claim, or pause agents while you read.',
    tip: 'Shortcut: press V to toggle Helix / Graph.',
    selector: () => document.querySelector('.phase-nav'),
    icon: [['path', { d: 'M2.5 3h11v4h-11zM2.5 9h5v4h-5zM9.5 9h4v4h-4z' }]],
  },
  {
    id: 'zoom',
    pane: 'map',
    title: 'Zoom by meaning, not just scale',
    body: 'Zooming changes how much detail appears across four levels: Overview, Structure, Claims, and Detail cards. Drag to turn or pan, scroll to move along the axis, and pinch or Ctrl+scroll to zoom.',
    tip: 'Shortcuts: 1–4 jump levels · + / − zoom · 0 fits the map.',
    selector: () => document.querySelector('[data-testid=zoom-control]'),
    icon: [['circle', { cx: '7', cy: '7', r: '4.5' }], ['path', { d: 'M10.3 10.3L14 14M7 5v4M5 7h4' }]],
  },
  {
    id: 'inspect',
    pane: 'map',
    title: 'Challenge assumptions & Compare',
    body: 'Click any claim or link on the map to open its card. Expand it, critique it, raise an objection, star what matters, or run Compare to test changing one assumption side by side.',
    tip: 'Nothing is ever deleted—alternatives stay visible so you can keep original, variant, or both.',
    selector: () => {
      const ins = document.querySelector('[data-testid=inspector]');
      if (ins && !ins.hidden && ins.getBoundingClientRect().width > 0) return ins;
      return document.querySelector('[data-testid=map]');
    },
    icon: [['path', { d: 'M8 2.5v11M4.5 5.5L2 8l2.5 2.5M11.5 5.5L14 8l-2.5 2.5' }]],
  },
];

export function hasDoneTour() {
  try { return localStorage.getItem(TOUR_KEY) === '1'; } catch { return false; }
}

function markTourDone() {
  try { localStorage.setItem(TOUR_KEY, '1'); } catch { /* private mode */ }
}

/** @param {{ onClose?: () => void, onStep?: (step: object) => void }} [o] */
export function createWizard(o = {}) {
  let layer = null;
  let spot = null;
  let card = null;
  let idx = 0;

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function position() {
    if (!layer || !spot || !card) return;
    const step = STEPS[idx];
    const target = step.selector?.();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 8;

    const r = target?.getBoundingClientRect();
    const hasRect = r && r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw;

    if (hasRect) {
      const pLeft = step.padLeft ?? pad;
      const x = clamp(r.left - pLeft, 4, vw - 8);
      const y = clamp(r.top - pad, 4, vh - 8);
      const w = clamp(r.width + pLeft + pad, 24, vw - x - 4);
      const hh = clamp(r.height + pad * 2, 24, vh - y - 4);
      spot.hidden = false;
      spot.style.left = `${x}px`;
      spot.style.top = `${y}px`;
      spot.style.width = `${w}px`;
      spot.style.height = `${hh}px`;
      layer.classList.remove('is-centered');

      const cw = Math.min(352, vw - 32);
      card.style.width = `${cw}px`;
      const ch = card.offsetHeight || 220;
      const gap = 16;

      // Pick the side with the best free space.
      const spaces = [
        { side: 'right', room: vw - (x + w) - gap - 16 },
        { side: 'left', room: x - gap - 16 },
        { side: 'bottom', room: vh - (y + hh) - gap - 16 },
        { side: 'top', room: y - gap - 16 },
      ].sort((a, b) => b.room - a.room);

      let left, top;
      const chosen = spaces[0];
      if (chosen.side === 'right' && chosen.room >= cw) {
        left = x + w + gap;
        top = clamp(y + hh / 2 - ch / 2, 16, vh - ch - 16);
      } else if (chosen.side === 'left' && chosen.room >= cw) {
        left = x - cw - gap;
        top = clamp(y + hh / 2 - ch / 2, 16, vh - ch - 16);
      } else if (chosen.side === 'bottom' && chosen.room >= ch) {
        left = clamp(x + w / 2 - cw / 2, 16, vw - cw - 16);
        top = y + hh + gap;
      } else if (chosen.side === 'top' && chosen.room >= ch) {
        left = clamp(x + w / 2 - cw / 2, 16, vw - cw - 16);
        top = y - ch - gap;
      } else {
        left = Math.round((vw - cw) / 2);
        top = Math.round((vh - ch) / 2);
      }
      card.style.left = `${Math.round(left)}px`;
      card.style.top = `${Math.round(top)}px`;
    } else {
      spot.hidden = true;
      layer.classList.add('is-centered');
      const cw = Math.min(380, vw - 32);
      const ch = card.offsetHeight || 220;
      card.style.width = `${cw}px`;
      card.style.left = `${Math.round((vw - cw) / 2)}px`;
      card.style.top = `${Math.round((vh - ch) / 2)}px`;
    }
  }

  function renderStep() {
    if (!card) return;
    const step = STEPS[idx];
    o.onStep?.(step);
    const isFirst = idx === 0;
    const isLast = idx === STEPS.length - 1;
    clear(card);

    const dots = h('div', { class: 'wz-dots', 'aria-hidden': 'true' },
      STEPS.map((_, i) => h('span', { class: `wz-dot${i === idx ? ' is-active' : i < idx ? ' is-done' : ''}` })));

    card.append(
      h('div', { class: 'wz-head' },
        h('span', { class: 'wz-step mono dim' },
          svgIcon(step.icon, 13),
          h('span', {}, `Step ${idx + 1} of ${STEPS.length}`)),
        h('button', { type: 'button', class: 'wz-close', 'aria-label': 'Close guide', onclick: () => close() }, '×')),
      h('h2', { class: 'wz-title', 'data-testid': 'wizard-title' }, step.title),
      h('p', { class: 'wz-body' }, step.body),
      step.tip ? h('p', { class: 'wz-tip mono dim' }, step.tip) : null,
      h('div', { class: 'wz-foot' },
        dots,
        h('div', { class: 'wz-actions' },
          !isFirst ? h('button', { type: 'button', class: 'btn-small', 'data-testid': 'wizard-prev', onclick: () => prev() }, 'Back') : null,
          isFirst ? h('button', { type: 'button', class: 'btn-small', 'data-testid': 'wizard-skip', onclick: () => close() }, 'Skip') : null,
          h('button', {
            type: 'button',
            class: 'btn-primary wz-next',
            'data-testid': isLast ? 'wizard-done' : 'wizard-next',
            onclick: () => (isLast ? close(true) : next()),
          }, isLast ? 'Got it' : 'Next'))));

    requestAnimationFrame(() => position());
  }

  function onKey(ev) {
    if (!layer) return;
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close(); }
    else if (ev.key === 'ArrowRight') { ev.preventDefault(); ev.stopPropagation(); if (idx < STEPS.length - 1) next(); else close(true); }
    else if (ev.key === 'ArrowLeft') { ev.preventDefault(); ev.stopPropagation(); prev(); }
  }

  function onResize() { position(); }

  function open(startIndex = 0) {
    idx = clamp(startIndex, 0, STEPS.length - 1);
    if (!layer) {
      spot = h('div', { class: 'wizard-spot', 'aria-hidden': 'true' });
      card = h('div', { class: 'wizard-card', role: 'document' });
      const scrim = h('div', { class: 'wizard-scrim', onclick: () => close() });
      layer = h('div', {
        class: 'wizard-layer',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': 'FutureThing interface guide',
        'data-testid': 'wizard',
      }, scrim, spot, card);
      document.body.append(layer);
      window.addEventListener('keydown', onKey, true);
      window.addEventListener('resize', onResize);
    }
    renderStep();
    card.querySelector('.wz-next, .wz-close')?.focus({ preventScroll: true });
  }

  function next() {
    if (!layer) return;
    if (idx >= STEPS.length - 1) return close(true);
    idx++;
    renderStep();
  }

  function prev() {
    if (!layer || idx <= 0) return;
    idx--;
    renderStep();
  }

  function close(completed = false) {
    if (!layer) return;
    if (completed) markTourDone();
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    layer.remove();
    layer = null; spot = null; card = null;
    o.onClose?.();
  }

  return { open, close, next, prev, get isOpen() { return !!layer; }, get step() { return idx; } };
}
