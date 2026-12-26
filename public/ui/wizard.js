// The tour: a few steps that point at one part of the page each. Without a map it shows how to begin;
// with one it starts at what matters there, an assumption that can be changed.
import { h, clear } from './dom.js';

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

const ICONS = {
  method: [['circle', { cx: '8', cy: '8', r: '6' }], ['path', { d: 'M10.4 5.6L9 9l-3.4 1.4L7 7z' }]],
  chat: [['path', { d: 'M2.5 3.5h11a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H6.6L3.2 14v-2.3H2.5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z' }]],
  views: [['path', { d: 'M2.5 3h11v4h-11zM2.5 9h5v4h-5zM9.5 9h4v4h-4z' }]],
  zoom: [['circle', { cx: '7', cy: '7', r: '4.5' }], ['path', { d: 'M10.3 10.3L14 14M7 5v4M5 7h4' }]],
  premise: [['path', { d: 'M8 2l6 6-6 6-6-6z' }]],
};

const $ = (sel) => document.querySelector(sel);
const offers = () => [...document.querySelectorAll('.messages .actions')].at(-1);

/**
 * pane: on a narrow screen, the half of the app the step points at.
 * @param {{ hasMap?: () => boolean, touch?: () => boolean, premise?: () => DOMRect | null }} o
 */
function stepsFor(o) {
  const touch = o.touch?.();
  const views = {
    icon: ICONS.views, pane: 'map', target: () => $('.phase-nav'),
    title: 'Look at it, or read it',
    body: 'Helix shows the map in depth, Graph lays it flat, and Outline lists everything as text you can search. Pause stops the agents while you read.',
    tip: touch ? '' : 'V switches between Helix and Graph.',
  };
  const zoom = {
    icon: ICONS.zoom, pane: 'map', target: () => $('[data-testid=zoom-control]'),
    title: 'Come closer to see more',
    body: `From far away you see the shape of the answer, from close up whole cards. ${touch ? 'Drag to turn the map, pinch to zoom.' : 'Drag to turn the map, scroll to move along it, hold Ctrl and scroll to zoom.'}`,
    tip: touch ? '' : '1 to 4 jump between the levels, 0 goes back to the opening view.',
  };
  if (o.hasMap?.()) return [
    {
      icon: ICONS.premise, pane: 'map', target: () => o.premise?.() || $('[data-testid=map]'),
      title: 'Gold diamonds are assumptions',
      body: `The answer holds only while they are true. ${touch ? 'Tap' : 'Click'} one, change it, and see which claims no longer follow. Every item and every link opens such a card.`,
      tip: 'Nothing is deleted: what you remove stays in the Outline.',
    },
    offers() ? {
      icon: ICONS.chat, pane: 'chat', target: () => { const el = offers(); el?.scrollIntoView({ block: 'nearest' }); return el; },
      title: 'What to question next',
      body: 'These buttons change one assumption, or ask an agent to go on. You can also write your own question below.',
    } : null,
    views, zoom,
  ].filter(Boolean);
  return [
    {
      icon: ICONS.method, pane: 'chat', target: () => { const el = $('.method-picker'); el?.scrollIntoView({ block: 'center' }); return el; },
      title: 'Choose how to think',
      body: 'Futures follows what could happen over time. Decision weighs options and their risks. Research tests explanations against evidence.',
      tip: 'You can try another one later, in the menu beside the name FutureThing.',
    },
    {
      icon: ICONS.chat, pane: 'chat', target: () => $('[data-testid=composer]'),
      title: 'Start with one open question',
      body: 'Write your own, or pick an example. Several AI agents then draft a map: what could follow, what it rests on, and what speaks against it.',
    },
    views, zoom,
    {
      icon: ICONS.premise, pane: 'map', target: () => $('[data-testid=map]'),
      title: 'Then question it',
      body: `${touch ? 'Tap' : 'Click'} any item or link to open its card. Object to it, ask an agent to go on from it, or change an assumption and see what no longer follows.`,
      tip: 'Nothing is deleted: what you remove stays in the Outline.',
    },
  ];
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** @param {{ hasMap?: () => boolean, touch?: () => boolean, premise?: () => DOMRect | null, onStep?: (step: object) => void, onClose?: () => void }} [o] */
export function createWizard(o = {}) {
  let layer = null;
  let spot = null;
  let card = null;
  let steps = [];
  let idx = 0;
  let opener = null;

  /** Light up the target; put the card on the side with the most room, never outside the window. */
  function position() {
    if (!layer) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    const target = steps[idx].target();
    const r = target && (target.getBoundingClientRect?.() || target);
    const cw = Math.min(352, vw - 24);
    card.style.width = `${cw}px`;
    const ch = card.offsetHeight;
    let left = (vw - cw) / 2, top = (vh - ch) / 2;
    const seen = !!r && r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw;
    spot.hidden = !seen;
    layer.classList.toggle('is-centered', !seen);
    if (seen) {
      const pad = 8, gap = 16;
      const x0 = clamp(r.left - pad, 4, vw - 28), y0 = clamp(r.top - pad, 4, vh - 28);
      const x1 = clamp(r.right + pad, x0 + 24, vw - 4), y1 = clamp(r.bottom + pad, y0 + 24, vh - 4);
      Object.assign(spot.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
      const side = [['right', (vw - x1 - gap) / cw], ['left', (x0 - gap) / cw], ['bottom', (vh - y1 - gap) / ch], ['top', (y0 - gap) / ch]].sort((a, b) => b[1] - a[1])[0][0];
      left = side === 'right' ? x1 + gap : side === 'left' ? x0 - gap - cw : (x0 + x1 - cw) / 2;
      top = side === 'bottom' ? y1 + gap : side === 'top' ? y0 - gap - ch : (y0 + y1 - ch) / 2;
    }
    card.style.left = `${Math.round(clamp(left, 12, vw - cw - 12))}px`;
    card.style.top = `${Math.round(clamp(top, 12, Math.max(12, vh - ch - 12)))}px`;
  }

  function go(i) {
    idx = i;
    const step = steps[idx];
    const isFirst = idx === 0, isLast = idx === steps.length - 1;
    o.onStep?.(step);
    clear(card);
    card.append(
      h('div', { class: 'wz-head' },
        h('span', { class: 'wz-step mono dim' }, svgIcon(step.icon, 13), h('span', {}, `Step ${idx + 1} of ${steps.length}`)),
        h('button', { type: 'button', class: 'wz-close', 'aria-label': 'Close the tour', onclick: () => close() }, '×')),
      h('div', { class: 'wz-text' },
        h('h2', { class: 'wz-title', id: 'wz-title', 'data-testid': 'wizard-title' }, step.title),
        h('p', { class: 'wz-body', id: 'wz-body' }, step.body),
        step.tip ? h('p', { class: 'wz-tip mono dim' }, step.tip) : null),
      h('div', { class: 'wz-foot' },
        h('div', { class: 'wz-dots', 'aria-hidden': 'true' },
          steps.map((_, k) => h('span', { class: `wz-dot${k === idx ? ' is-active' : k < idx ? ' is-done' : ''}` }))),
        h('div', { class: 'wz-actions' },
          isFirst ? h('button', { type: 'button', class: 'btn-small', 'data-testid': 'wizard-skip', onclick: () => close() }, 'Skip')
            : h('button', { type: 'button', class: 'btn-small', 'data-testid': 'wizard-prev', onclick: () => go(idx - 1) }, 'Back'),
          h('button', { type: 'button', class: 'btn-primary wz-next', 'aria-describedby': isFirst ? null : 'wz-title wz-body', 'data-testid': isLast ? 'wizard-done' : 'wizard-next',
            onclick: () => (isLast ? close() : go(idx + 1)) }, isLast ? 'Got it' : 'Next'))));
    position();
    card.querySelector('.wz-next').focus({ preventScroll: true });
  }

  function onKey(ev) {
    const to = { ArrowRight: idx + 1, ArrowLeft: idx - 1 }[ev.key];
    if (ev.key !== 'Escape' && to === undefined) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.key === 'Escape') close(); else if (steps[to]) go(to);
  }

  function open() {
    if (layer) return;
    opener = document.activeElement;
    steps = stepsFor(o);
    spot = h('div', { class: 'wizard-spot', 'aria-hidden': 'true' });
    card = h('div', { class: 'wizard-card' });
    layer = h('div', { class: 'wizard-layer', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'wz-title', 'aria-describedby': 'wz-body', 'data-testid': 'wizard' },
      h('div', { class: 'wizard-scrim', onclick: () => close() }), spot, card);
    document.body.append(layer);
    $('.app').inert = true;
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', position);
    go(0);
  }

  function close() {
    if (!layer) return;
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', position);
    layer.remove();
    layer = null;
    $('.app').inert = false;
    o.onClose?.();
    opener?.focus?.({ preventScroll: true });
  }

  return { open, close, get isOpen() { return !!layer; } };
}
