// HTML overlay layer over the Three.js graph canvas:
//   - Node labels on clean dark plates with subtle borders (readable over edges)
//   - Detail cards at the closest zoom level
//   - Cluster count pills, round summary brackets, board axis notes
//   - Edge verb labels aligned beside curves
//   - Right-edge time/stage axis ruler
//   - Compact bottom-left semantic marker legend

import { TOKENS as T } from './look.js';
import { fillCard } from './cards.js';

const MONO = `'DM Mono',ui-monospace,monospace`;
const CSS = `
.gx-root{position:absolute;inset:0;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none;background:${T.ground}}
.gx-root>canvas{position:absolute;inset:0;width:100%;height:100%;display:block;outline:none;cursor:grab}
.gx-root.gx-drag>canvas{cursor:grabbing}
.gx-root.gx-point>canvas{cursor:pointer}
.gx-root>canvas:focus-visible{box-shadow:inset 0 0 0 2px ${T.line}}
.gx-layer{position:absolute;inset:0;pointer-events:none;font-family:Newsreader,Georgia,serif}
.gx-layer svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.gx-label,.gx-card,.gx-count,.gx-round,.gx-note{position:absolute;left:0;top:0;opacity:0;visibility:hidden;transition:opacity .12s ease,visibility 0s linear .12s;pointer-events:none;will-change:transform}
.gx-label.on,.gx-card.on,.gx-count.on,.gx-round.on,.gx-note.on{opacity:1;visibility:visible;transition:opacity .2s ease}
.gx-label.on,.gx-card.on,.gx-count.on{pointer-events:auto;cursor:pointer}
.gx-label{width:max-content;padding:4px 8px;border-radius:4px;background:rgba(15,13,11,0.9);border:1px solid rgba(241,234,221,0.08)}
.gx-label.sel{border-color:#5a4f42;background:rgba(23,20,17,0.96)}
.gx-label.hot{border-color:rgba(255,107,94,0.45)}
.gx-label.gold{border-color:rgba(242,201,76,0.45)}
.gx-label.premise{border-color:rgba(212,168,106,0.22)}
.gx-label.context{border-color:rgba(126,182,212,0.22)}
.gx-label.dimmed{opacity:0.35}
.gx-label.back{opacity:0.55}
.gx-card.back{opacity:0.7}
.gx-label .gx-text{max-width:206px}
.gx-label.left{text-align:right}
.gx-label.left .gx-text{margin-left:auto}
.gx-label.small .gx-text{font-size:13px}
.gx-label.small .gx-tag{font-size:10.5px;margin-top:2px}
.gx-text{display:block;font-size:14.5px;line-height:1.24;color:${T.soft};text-wrap:balance}
.gx-label.line .gx-text{white-space:nowrap;max-width:none;overflow:hidden;text-overflow:ellipsis}
.gx-label.strong .gx-text{color:${T.ink}}
.gx-label.focus .gx-text{text-decoration:underline;text-decoration-color:${T.dim};text-underline-offset:3px}
.gx-tag{display:block;margin-top:2px;font:500 11px/1.2 ${MONO};letter-spacing:.02em;color:${T.dim};white-space:nowrap}
.gx-tag.hot{color:${T.hotText}}
.gx-tag.gold{color:${T.gold}}
.gx-tag.premise{color:${T.premise}}
.gx-tag.context{color:${T.context}}
.gx-card{box-sizing:border-box;width:max-content;max-width:264px;padding:9px 11px 10px;background:rgba(19,16,13,0.96);border:1px solid ${T.line};border-radius:5px;box-shadow:0 4px 18px rgba(0,0,0,0.45);display:flex;flex-direction:column;gap:5px;text-align:left}
.gx-card.sel{border-color:#5a4f42}
.gx-card.hot{border-color:#69322c}
.gx-card.gold{border-color:#6a5722}
.gx-card-tag{font:500 11px/1.25 ${MONO};letter-spacing:.02em;color:${T.dim}}
.gx-card-tag.hot{color:${T.hotText}}
.gx-card-tag.gold{color:${T.gold}}
.gx-card-text{font-size:15.5px;line-height:1.26;color:${T.ink};text-wrap:pretty}
.gx-card-via{font:500 10.5px/1.3 ${MONO};letter-spacing:.02em;color:${T.dim};margin-bottom:-3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gx-card-because{font-style:italic;font-size:13px;line-height:1.3;color:${T.soft}}
.gx-card-source{display:flex;flex-direction:column;gap:2px;padding-left:8px;border-left:1px solid ${T.line}}
.gx-card-quote{font-style:italic;font-size:13px;line-height:1.3;color:${T.soft}}
.gx-card-pub,.gx-card-band,.gx-card-counts{font:500 11px/1.3 ${MONO};letter-spacing:.02em;color:${T.dim}}
.gx-card-counts.hot{color:${T.hotText}}
.gx-card-chips{display:flex;flex-wrap:wrap;gap:4px}
.gx-chip{font:400 10.5px/1.3 ${MONO};color:${T.dim};border:1px solid ${T.line};border-radius:9px;padding:1px 7px;white-space:nowrap}
.gx-chip.hot{color:${T.hotText};border-color:#5a2a25}
.gx-card-actions{display:none;flex-wrap:wrap;gap:6px;margin-top:4px;padding-top:8px;border-top:1px solid ${T.line}}
.gx-card.sel .gx-card-actions{display:flex}
.gx-card-actions button{font:500 11px/1 ${MONO};letter-spacing:.02em;color:${T.soft};background:#201C18;border:1px solid #2E2822;border-radius:6px;padding:5px 9px;cursor:pointer;transition:background-color .15s,border-color .15s,color .15s}
.gx-card-actions button:hover{color:${T.ink};background:#2A251F;border-color:#413930}
.gx-count{font:500 11.5px/1 ${MONO};letter-spacing:.02em;color:${T.soft};background:rgba(15,13,11,0.92);border:1px solid rgba(241,234,221,0.14);border-radius:10px;padding:3px 6px;white-space:nowrap}
.gx-count .gx-count-tag{color:${T.dim};margin-left:6px}
.gx-count.hot{color:${T.hotText};border-color:rgba(255,107,94,0.45)}
.gx-count.pulse{animation:gx-pulse .7s ease-out}
@keyframes gx-pulse{0%{color:${T.ink};border-color:${T.ink}}100%{}}
.gx-round{display:flex;gap:7px;align-items:baseline;max-width:220px}
.gx-round.left{flex-direction:row-reverse;text-align:right}
.gx-round b{font:500 11px/1 ${MONO};color:${T.dim};font-weight:500;flex:none;background:rgba(15,13,11,0.9);padding:2px 4px;border-radius:2px}
.gx-round span{font-size:13px;line-height:1.25;color:${T.soft};font-style:italic;background:rgba(15,13,11,0.9);padding:2px 5px;border-radius:2px}
.gx-note{font:500 11px/1.3 ${MONO};letter-spacing:.02em;color:${T.dim};background:rgba(15,13,11,0.88);padding:2px 6px;border-radius:3px;white-space:nowrap}
.gx-note.axis{max-width:240px;white-space:normal;font:400 13px/1.25 Newsreader,Georgia,serif;font-style:italic;color:${T.soft}}
.gx-verb{position:absolute;left:0;top:0;font-style:italic;font-size:12px;line-height:1.1;padding:2px 5px;border-radius:3px;color:${T.dim};background:rgba(15,13,11,0.92);border:1px solid rgba(40,35,29,0.9);white-space:nowrap;opacity:0;transition:opacity .2s}
.gx-verb.on{opacity:1}
.gx-verb.hot{color:${T.hotText};border-color:rgba(255,107,94,0.4)}
.gx-tick{position:absolute;left:0;top:0;height:1px;width:10px;background:${T.dim};opacity:0.6}
.gx-tick.minor{width:4px;opacity:0.35}
.gx-year{position:absolute;left:0;top:0;font:400 11.5px/1 ${MONO};letter-spacing:.02em;color:${T.dim};background:${T.ground};padding:1px 4px;margin:-1px 0 0 -2px;border-radius:2px}
.gx-rule{position:absolute;left:0;top:0;width:1px;background:${T.dim};opacity:.28}
.gx-fade{position:absolute;left:0;right:0;top:0;height:76px;pointer-events:none;background:linear-gradient(${T.ground} 55%,${T.ground}00)}
.gx-legend{position:absolute;left:18px;bottom:18px;z-index:5;display:flex;flex-wrap:wrap;gap:6px 12px;padding:6px 10px;border-radius:4px;background:rgba(15,13,11,0.88);border:1px solid ${T.line};font:500 10.5px/1.2 ${MONO};letter-spacing:.02em;color:${T.dim};pointer-events:none}
.gx-legend-item{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
.gx-swatch{display:inline-block;width:8px;height:8px;flex:none;box-sizing:border-box}
.gx-swatch.is-idea{border-radius:50%;background:${T.ink};box-shadow:0 0 0 2px ${T.ground},0 0 0 3px ${T.ink}}
.gx-swatch.is-context{border-radius:2px;border:1.5px solid ${T.context};background:${T.surface}}
.gx-swatch.is-premise{border:1.5px solid ${T.premise};background:${T.surface};transform:rotate(45deg) scale(0.85)}
.gx-swatch.is-claim{border-radius:50%;border:1.5px solid ${T.claim};background:${T.surface}}
.gx-swatch.is-hot{border-radius:50%;border:1.5px solid ${T.hot};background:${T.surface}}
.gx-swatch.is-gold{border-radius:50%;border:1.5px solid ${T.gold};background:${T.surface}}
.gx-swatch.is-line{width:16px;height:0;border-top:1.5px solid ${T.soft};opacity:.8}
.gx-swatch.is-line.is-rests{border-top:1.5px dashed ${T.premise}}
.gx-swatch.is-line.is-disputed{border-top:1.5px dashed ${T.hot};opacity:1}
.gx-legend-sep{width:1px;align-self:stretch;background:${T.line}}
.gx-legend-links{display:contents}
.gx-legend.is-compact .gx-legend-sep,.gx-legend.is-compact .gx-legend-links{display:none}
.gx-reduced .gx-label,.gx-reduced .gx-label.on,.gx-reduced .gx-verb,.gx-reduced .gx-card,.gx-reduced .gx-card.on,.gx-reduced .gx-count,.gx-reduced .gx-round,.gx-reduced .gx-note{transition:none}
.gx-reduced .gx-count.pulse{animation:none}
.gx-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
`;

const TOP_SAFE = 52;

let styleInjected = false;
function injectStyle() {
  if (styleInjected || typeof document === 'undefined') return;
  const s = document.createElement('style');
  s.dataset.graph = '';
  s.textContent = CSS;
  document.head.appendChild(s);
  styleInjected = true;
}

const LEGEND = [
  ['is-idea', 'Idea'],
  ['is-context', 'Context / Signal'],
  ['is-premise', 'Assumption'],
  ['is-claim', 'Claim'],
  ['is-hot', 'Contested'],
  ['is-gold', 'Preferred'],
  null, // links from here on
  ['is-line', 'Leads to'],
  ['is-line is-rests', 'Rests on'],
  ['is-line is-disputed', 'Contested link'],
];

export function createLabels(root) {
  injectStyle();
  const layer = document.createElement('div');
  layer.className = 'gx-layer';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const leaders = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  leaders.setAttribute('fill', 'none');
  leaders.setAttribute('stroke', T.dim);
  leaders.setAttribute('stroke-opacity', '0.5');
  leaders.setAttribute('stroke-width', '1');
  const brackets = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  brackets.setAttribute('fill', 'none');
  brackets.setAttribute('stroke', T.soft);
  brackets.setAttribute('stroke-opacity', '0.65');
  brackets.setAttribute('stroke-width', '1');
  svg.appendChild(leaders);
  svg.appendChild(brackets);
  layer.appendChild(svg);

  const fade = document.createElement('div');
  fade.className = 'gx-fade';
  fade.setAttribute('aria-hidden', 'true');
  root.appendChild(fade);

  const ruler = document.createElement('div');
  ruler.setAttribute('aria-hidden', 'true');
  layer.appendChild(ruler);
  const rule = document.createElement('div');
  rule.className = 'gx-rule';
  ruler.appendChild(rule);

  const legend = document.createElement('div');
  legend.className = 'gx-legend';
  legend.setAttribute('aria-hidden', 'true');
  let legendTo = legend;
  for (const entry of LEGEND) {
    if (!entry) {
      const sep = document.createElement('span'); sep.className = 'gx-legend-sep'; legend.appendChild(sep);
      legendTo = document.createElement('span'); legendTo.className = 'gx-legend-links'; legend.appendChild(legendTo);
      continue;
    }
    const [cls, label] = entry;
    const item = document.createElement('span');
    item.className = 'gx-legend-item';
    const sw = document.createElement('span');
    sw.className = `gx-swatch ${cls}`;
    item.append(sw, document.createTextNode(label));
    legendTo.appendChild(item);
  }
  root.appendChild(legend);
  root.appendChild(layer);
  // On a narrow map the link entries drop out so the legend stays one row clear of the axis ruler.
  // Labels keep clear of its measured box (measured on resize, never per frame).
  let legendBox = { w: 560, h: 54 };
  const measureLegend = () => {
    legend.classList.toggle('is-compact', root.clientWidth > 0 && root.clientWidth < 1000);
    if (legend.offsetWidth) legendBox = { w: legend.offsetWidth + 26, h: legend.offsetHeight + 26 };
  };
  if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(measureLegend); ro.observe(root); ro.observe(legend); }

  const pool = new Map();
  const verbs = new Map();
  const ticks = new Map();
  let measureGen = 0;
  let lastShown = new Set();
  if (typeof document !== 'undefined' && document.fonts) {
    document.fonts.ready.then(() => { measureGen++; });
  }

  function make(c) {
    const el = document.createElement('div');
    el._kind = c.kind;
    if (c.kind === 'card') el.className = 'gx-card';
    else if (c.kind === 'count') { el.className = 'gx-count'; el.innerHTML = '<span></span><span class="gx-count-tag"></span>'; }
    else if (c.kind === 'round') { el.className = 'gx-round'; el.innerHTML = '<b></b><span></span>'; }
    else if (c.kind === 'note') el.className = 'gx-note';
    else { el.className = 'gx-label'; el.innerHTML = '<span class="gx-text"></span><span class="gx-tag"></span>'; }
    el.setAttribute('aria-hidden', 'true');
    if (c.id) el.dataset.id = c.id;
    if (c.cluster) el.dataset.cluster = c.cluster;
    layer.appendChild(el);
    pool.set(c.key, el);
    el._sig = '';
    return el;
  }

  function elFor(c) {
    c.kind = c.kind || 'label';
    let el = pool.get(c.key);
    if (el && el._kind !== c.kind) { el.remove(); pool.delete(c.key); el = null; }
    if (!el) el = make(c);
    let sig;
    if (c.kind === 'card') sig = `${c.model.sig}|${c.sel ? 1 : 0}`;
    else if (c.kind === 'count') sig = `${c.text}|${c.tag || ''}|${c.tone || ''}`;
    else if (c.kind === 'round') sig = `${c.round}|${c.text}|${c.maxW || ''}`;
    else if (c.kind === 'note') sig = `${c.text}|${c.cls || ''}|${c.maxW || ''}`;
    else sig = `${c.text}|${c.tag}|${c.tone}|${c.accent || ''}|${c.strong}|${c.line ? 1 : 0}|${c.maxW || ''}|${c.small ? 1 : 0}|${c.sel ? 1 : 0}|${c.dimmed ? 1 : 0}|${c.back ? 1 : 0}`;
    if (el._sig !== sig || el._gen !== measureGen) {
      if (c.kind === 'card') {
        fillCard(el, c.model);
        el.classList.toggle('sel', !!c.sel);
        el.classList.toggle('hot', !!c.model.hot);
        el.classList.toggle('gold', !!c.model.gold);
      } else if (c.kind === 'count') {
        el.firstChild.textContent = c.text;
        el.lastChild.textContent = c.tag || '';
        el.lastChild.style.display = c.tag ? '' : 'none';
        el.classList.toggle('hot', c.tone === 'hot');
      } else if (c.kind === 'round') {
        el.firstChild.textContent = c.round;
        el.lastChild.textContent = c.text;
        el.style.maxWidth = c.maxW ? `${c.maxW}px` : '';
      } else if (c.kind === 'note') {
        el.textContent = c.text;
        el.className = 'gx-note' + (c.cls ? ' ' + c.cls : '') + (el.classList.contains('on') ? ' on' : '');
        el.style.maxWidth = c.maxW ? `${c.maxW}px` : '';
      } else {
        el.firstChild.textContent = c.text;
        el.lastChild.textContent = c.tag || '';
        el.lastChild.className = 'gx-tag' + (c.tone && c.tone !== 'dim' ? ' ' + c.tone : '');
        el.lastChild.style.display = c.tag ? '' : 'none';
        el.classList.toggle('strong', !!c.strong);
        el.classList.toggle('line', !!c.line);
        el.classList.toggle('small', !!c.small);
        el.classList.toggle('sel', !!c.sel);
        el.classList.toggle('hot', c.accent === 'hot');
        el.classList.toggle('gold', c.accent === 'gold');
        el.classList.toggle('premise', c.accent === 'premise');
        el.classList.toggle('context', c.accent === 'context');
        el.classList.toggle('dimmed', !!c.dimmed);
        el.classList.toggle('back', !!c.back);
        el.firstChild.style.maxWidth = c.maxW ? `${c.maxW}px` : '';
      }
      el._sig = sig;
      el._gen = measureGen;
      el._w = el.offsetWidth;
      el._h = el.offsetHeight;
      el._th = c.kind === 'label' ? el.firstChild.offsetHeight : el._h;
    }
    return el;
  }

  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const CELL = 96;
  function makeGrid() {
    const cells = new Map();
    const keyOf = (i, j) => (i + 512) * 4096 + (j + 512);
    const each = (r, fn) => {
      const i0 = Math.floor(r.x / CELL), i1 = Math.floor((r.x + r.w) / CELL);
      const j0 = Math.floor(r.y / CELL), j1 = Math.floor((r.y + r.h) / CELL);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) if (fn(keyOf(i, j))) return true;
      return false;
    };
    return {
      add(r) { each(r, (k) => { const l = cells.get(k); if (l) l.push(r); else cells.set(k, [r]); return false; }); },
      hits(r) { return each(r, (k) => { const l = cells.get(k); if (l) for (const p of l) if (overlaps(r, p)) return true; return false; }); },
    };
  }

  function render(spec) {
    const { cands, verbs: verbList = [], ruler: rulerSpec = null, size, obstacles = [], brackets: bracketD = '', pulse = null } = spec;
    const TOP = Math.max(TOP_SAFE, spec.top || 0);
    const fh = spec.top ? `${Math.round(spec.top + 18)}px` : '0px';
    if (fade.style.height !== fh) fade.style.height = fh;
    const grid = makeGrid();
    if (rulerSpec) grid.add({ x: rulerSpec.x - 6, y: 0, w: size.w, h: size.h });
    // Keep clear of the compact bottom-left legend.
    grid.add({ x: 0, y: Math.max(0, size.h - legendBox.h), w: Math.min(size.w, legendBox.w), h: legendBox.h });
    for (const o of obstacles) grid.add(o);

    const shown = new Set();
    let d = '';
    const rank = (c) => c.priority + (c.priority < 95 && lastShown.has(c.key) ? 3 : 0);
    cands.sort((a, b) => rank(b) - rank(a));
    const vShown = new Set();

    function show(c, el, rect) {
      shown.add(c.key);
      el.style.transform = `translate3d(${rect.x.toFixed(1)}px,${rect.y.toFixed(1)}px,0)`;
      if (rect.side != null) el.classList.toggle('left', rect.side < 0);
      if (c.kind === 'label') el.classList.toggle('focus', !!c.focus);
      if (!el.classList.contains('on')) el.classList.add('on');
      if (pulse && pulse.has(c.key)) { el.classList.remove('pulse'); void el.offsetWidth; el.classList.add('pulse'); }
    }

    const placeLabel = (c) => {
      const el = elFor(c);
      const w = el._w, h = el._h, th = el._th;
      if (c.fixed) {
        const r = { x: c.side < 0 ? c.x - w : c.x, y: c.y, w, h };
        if (r.x + w < 0 || r.x > size.w || r.y + h < 0 || r.y > size.h) return;
        if (!c.force && grid.hits(r)) return;
        grid.add(r); show(c, el, r); return;
      }
      const top = c.kind === 'card' ? c.y - 16 : c.topAlign ? c.y - 10 : c.y - th / 2 - (c.tag ? 10 : 4);
      const tryRect = (side, dy, ldr) => {
        const gap = c.r + (c.kind === 'count' ? 6 : 9);
        const x0 = ldr != null ? (side > 0 ? ldr : ldr - w) : (side > 0 ? c.x + gap : c.x - gap - w);
        const lead = ldr ?? (dy ? (side > 0 ? x0 : x0 + w) : null);
        return { x: x0, y: top + dy, w, h, side, lead, dy };
      };
      const pad = c.kind === 'card' ? 6 : 4;
      const sides = c.leaderX != null || c.oneSide ? [c.side] : [c.side, -c.side];
      const below = c.kind === 'card' ? c.r + 26 : 0;
      const shifts = c.leaderX != null || c.kind === 'count'
        ? [0]
        : c.kind === 'card'
          ? [0, below, -44, 44, -96, 96, below + 60]
          : [0, -24, 24, -46, 46];
      let rect = null;
      for (const dy of shifts) {
        for (const side of sides) {
          const r = tryRect(side, dy, c.leaderX);
          if (r.x < 4 || r.x + r.w > size.w - 4 || r.y < TOP || r.y + r.h > size.h - 4) continue;
          if (grid.hits({ x: r.x - pad, y: r.y - 3, w: r.w + 2 * pad, h: r.h + 6 })) continue;
          rect = r;
          break;
        }
        if (rect) break;
      }
      if (!rect) { if (c.alt) placeLabel(c.alt); return; }
      grid.add(rect);
      show(c, el, rect);
      if (rect.lead != null) {
        const x1 = c.x + rect.side * (c.r + 5);
        const x2 = rect.lead - rect.side * (rect.dy ? 4 : 8);
        if ((x2 - x1) * rect.side > 4) {
          d += `M${x1.toFixed(1)} ${c.y.toFixed(1)}L${x2.toFixed(1)} ${(c.y + rect.dy).toFixed(1)}`;
        }
      }
    };

    const placeVerb = (v) => {
      let el = verbs.get(v.key);
      if (!el) {
        el = document.createElement('div');
        el.className = 'gx-verb';
        el.setAttribute('aria-hidden', 'true');
        layer.appendChild(el);
        verbs.set(v.key, el);
      }
      if (el.textContent !== v.text) {
        el.textContent = v.text;
        el._w = el.offsetWidth;
        el._h = el.offsetHeight;
      }
      el.classList.toggle('hot', !!v.hot);
      const len = Math.hypot(v.dx || 0, v.dy || 0) || 1;
      const tx = (v.dx || 1) / len, ty = (v.dy || 0) / len;
      const nx = -ty, ny = tx, off = 8;
      const at = (sgn) => {
        const px = v.x + sgn * nx * off, py = v.y + sgn * ny * off;
        const x = Math.abs(nx) < 0.35 ? px - el._w / 2 : sgn * nx > 0 ? px : px - el._w;
        const y = Math.abs(ny) < 0.35 ? py - el._h / 2 : sgn * ny > 0 ? py : py - el._h;
        return { x, y, w: el._w, h: el._h };
      };
      let r = at(1);
      if (r.y < TOP || r.y + r.h > size.h - 4) return;
      if (grid.hits(r)) { r = at(-1); if (r.y < TOP || grid.hits(r)) return; }
      grid.add(r);
      vShown.add(v.key);
      el.style.transform = `translate3d(${r.x.toFixed(1)}px,${r.y.toFixed(1)}px,0)`;
      el.classList.add('on');
    };

    for (const c of cands) if (c.priority >= 95) placeLabel(c);
    for (const v of verbList) if (v.strong) placeVerb(v);
    for (const c of cands) if (c.priority < 95) placeLabel(c);
    for (const v of verbList) if (!v.strong) placeVerb(v);

    for (const [key, el] of pool) {
      if (shown.has(key)) continue;
      if (el.classList.contains('on')) el.classList.remove('on');
      else if (pool.size > 480) { el.remove(); pool.delete(key); }
    }
    leaders.setAttribute('d', d);
    brackets.setAttribute('d', bracketD);
    lastShown = shown;

    for (const [key, el] of verbs) {
      if (vShown.has(key)) continue;
      if (el.classList.contains('on')) el.classList.remove('on');
      else if (verbs.size > 160) { el.remove(); verbs.delete(key); }
    }

    const tShown = new Set();
    if (rulerSpec && rulerSpec.ticks.length) {
      const ys = rulerSpec.ticks.map((t) => t.y);
      const y0 = Math.min(...ys), y1 = Math.max(...ys);
      rule.style.transform = `translate3d(${rulerSpec.x}px,${y0.toFixed(1)}px,0)`;
      rule.style.height = `${Math.max(0, y1 - y0)}px`;
      rule.style.display = '';
      for (const t of rulerSpec.ticks) {
        let e = ticks.get(t.key);
        if (!e) {
          e = { tick: document.createElement('div'), label: document.createElement('div') };
          e.label.className = 'gx-year';
          ruler.appendChild(e.tick);
          ruler.appendChild(e.label);
          ticks.set(t.key, e);
        }
        const cls = 'gx-tick' + (t.label ? '' : ' minor');
        if (e.tick.className !== cls) e.tick.className = cls;
        if (e.label.textContent !== (t.label || '')) e.label.textContent = t.label || '';
        e.tick.style.transform = `translate3d(${rulerSpec.x}px,${t.y.toFixed(1)}px,0)`;
        e.label.style.transform = `translate3d(${rulerSpec.x + 16}px,${(t.y - 6).toFixed(1)}px,0)`;
        const inView = t.y > -10 && t.y < size.h + 10;
        e.tick.style.display = inView ? '' : 'none';
        e.label.style.display = inView && t.y > TOP + 8 ? '' : 'none';
        tShown.add(t.key);
      }
    } else rule.style.display = 'none';
    for (const [key, e] of ticks) if (!tShown.has(key)) { e.tick.remove(); e.label.remove(); ticks.delete(key); }
    return shown;
  }

  function drop(keys) {
    for (const k of keys) {
      const el = pool.get(k);
      if (el) { el.remove(); pool.delete(k); }
    }
  }

  return {
    layer, render, drop,
    keys: () => pool.keys(),
    count: (kind) => {
      let k = 0;
      for (const el of pool.values()) if (el.classList.contains('on') && (!kind || el._kind === kind)) k++;
      return k;
    },
    dispose() { layer.remove(); fade.remove(); legend.remove(); pool.clear(); verbs.clear(); ticks.clear(); },
  };
}
