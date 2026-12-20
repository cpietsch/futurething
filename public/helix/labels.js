// HTML label layer over the canvas: node labels (serif with a dark halo, DM Mono tag under),
// one-line labels, Detail cards, cluster counts, round summaries on the axis, leader lines,
// italic verb labels on edges and the year ruler at the right edge.
// Placement is greedy by priority: a label that would overlap a better one tries the other
// side, then hides. Elements are pooled; text is measured once per change.

import { TOKENS as T } from './geometry.js';
import { fillCard } from './cards.js';

const HALO = `0 0 2px ${T.ground}, 0 0 3px ${T.ground}, 0 0 5px ${T.ground}, 1px 1px 3px ${T.ground}, -1px -1px 3px ${T.ground}, 1px -1px 3px ${T.ground}, -1px 1px 3px ${T.ground}`;
const MONO = `'DM Mono',ui-monospace,monospace`;
const CSS = `
.hx-root{position:absolute;inset:0;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none}
.hx-root>canvas{position:absolute;inset:0;width:100%;height:100%;display:block;outline:none;cursor:grab}
.hx-root.hx-drag>canvas{cursor:grabbing}
.hx-root.hx-point>canvas{cursor:pointer}
.hx-root>canvas:focus-visible{box-shadow:inset 0 0 0 2px ${T.line}}
.hx-layer{position:absolute;inset:0;pointer-events:none;font-family:Newsreader,Georgia,serif}
.hx-layer svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.hx-label,.hx-card,.hx-count,.hx-round,.hx-note{position:absolute;left:0;top:0;opacity:0;visibility:hidden;transition:opacity .12s ease,visibility 0s linear .12s;pointer-events:none;will-change:transform}
.hx-label.on,.hx-card.on,.hx-count.on,.hx-round.on,.hx-note.on{opacity:1;visibility:visible;transition:opacity .22s ease}
.hx-label.on,.hx-card.on,.hx-count.on{pointer-events:auto;cursor:pointer}
.hx-label{width:max-content}
.hx-label .hx-text{max-width:210px}
.hx-label.left{text-align:right}
.hx-label.left .hx-text{margin-left:auto}
.hx-label.small .hx-text{font-size:13px}
.hx-label.small .hx-tag{font-size:10.5px;margin-top:2px}
.hx-text{display:block;font-size:15px;line-height:1.24;color:${T.soft};text-shadow:${HALO};text-wrap:balance}
.hx-label.line .hx-text{white-space:nowrap;max-width:none;overflow:hidden;text-overflow:ellipsis}
.hx-label.strong .hx-text{color:${T.ink}}
.hx-label.back .hx-text{color:${T.dim}}
.hx-card.back .hx-card-text{color:${T.soft}}
.hx-label.focus .hx-text{text-decoration:underline;text-decoration-color:${T.dim};text-underline-offset:3px}
.hx-tag{display:block;margin-top:3px;font:500 12px/1.2 ${MONO};letter-spacing:.02em;color:${T.dim};text-shadow:${HALO};white-space:nowrap}
.hx-tag.hot{color:${T.hotText}}
.hx-tag.gold{color:${T.gold}}
.hx-card{box-sizing:border-box;width:max-content;max-width:260px;padding:9px 11px 10px;background:${T.ground};border:1px solid ${T.line};border-radius:4px;box-shadow:0 0 0 6px rgba(15,13,11,.85);display:flex;flex-direction:column;gap:5px;text-align:left}
.hx-card.sel{border-color:#4a4136}
.hx-card.hot{border-color:#5a2a25}
.hx-card.gold{border-color:#5c4b1d}
.hx-card-tag{font:500 11px/1.25 ${MONO};letter-spacing:.02em;color:${T.dim}}
.hx-card-tag.hot{color:${T.hotText}}
.hx-card-tag.gold{color:${T.gold}}
.hx-card-text{font-size:15.5px;line-height:1.26;color:${T.ink};text-wrap:pretty}
.hx-card-via{font:500 10.5px/1.3 ${MONO};letter-spacing:.02em;color:${T.dim};margin-bottom:-3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hx-card-because{font-style:italic;font-size:13px;line-height:1.3;color:${T.soft}}
.hx-card-source{display:flex;flex-direction:column;gap:2px;padding-left:8px;border-left:1px solid ${T.line}}
.hx-card-quote{font-style:italic;font-size:13px;line-height:1.3;color:${T.soft}}
.hx-card-pub,.hx-card-band,.hx-card-counts{font:500 11px/1.3 ${MONO};letter-spacing:.02em;color:${T.dim}}
.hx-card-counts.hot{color:${T.hotText}}
.hx-card-chips{display:flex;flex-wrap:wrap;gap:4px}
.hx-chip{font:400 10.5px/1.3 ${MONO};color:${T.dim};border:1px solid ${T.line};border-radius:9px;padding:1px 7px;white-space:nowrap}
.hx-chip.hot{color:${T.hotText};border-color:#5a2a25}
.hx-card-actions{display:none;flex-wrap:wrap;gap:2px 12px;margin-top:2px;padding-top:5px;border-top:1px solid ${T.line}}
.hx-card.sel .hx-card-actions{display:flex}
.hx-card-actions button{font:500 11px/1.6 ${MONO};letter-spacing:.02em;color:${T.soft};background:none;border:0;padding:0;cursor:pointer}
.hx-card-actions button:hover{color:${T.ink}}
.hx-count{font:500 12px/1 ${MONO};letter-spacing:.02em;color:${T.soft};text-shadow:${HALO};white-space:nowrap}
.hx-count .hx-count-tag{color:${T.dim};margin-left:6px}
.hx-count.hot{color:${T.hotText}}
.hx-count.pulse{animation:hx-pulse .7s ease-out}
@keyframes hx-pulse{0%{color:${T.ink}}35%{color:${T.ink};text-shadow:0 0 6px ${T.ink}88,${HALO}}100%{}}
.hx-round{display:flex;gap:7px;align-items:baseline;max-width:230px;text-shadow:${HALO}}
.hx-round.left{flex-direction:row-reverse;text-align:right}
.hx-round b{font:500 11px/1 ${MONO};color:${T.dim};font-weight:500;flex:none}
.hx-round span{font-size:13.5px;line-height:1.25;color:${T.soft};font-style:italic;background:${T.ground}d9;box-shadow:0 0 0 2px ${T.ground}d9;border-radius:2px}
.hx-round b{background:${T.ground}d9;box-shadow:0 0 0 2px ${T.ground}d9}
.hx-note{font:500 11px/1.3 ${MONO};letter-spacing:.02em;color:${T.dim};text-shadow:${HALO};white-space:nowrap}
.hx-note.axis{max-width:240px;white-space:normal;font:400 13px/1.25 Newsreader,Georgia,serif;font-style:italic;color:${T.soft}}
.hx-verb{position:absolute;left:0;top:0;font-style:italic;font-size:13px;line-height:1.1;padding:1px 3px;border-radius:2px;color:${T.dim};background:${T.ground}e0;white-space:nowrap;opacity:0;transition:opacity .2s}
.hx-verb.on{opacity:1}
.hx-verb.hot{color:${T.hotText}}
.hx-tick{position:absolute;left:0;top:0;height:1px;width:10px;background:${T.dim}}
.hx-tick.minor{width:4px;opacity:.5}
.hx-year{position:absolute;left:0;top:0;font:400 12px/1 ${MONO};letter-spacing:.02em;color:${T.dim};background:${T.ground};padding:1px 3px;margin:-1px 0 0 -3px}
.hx-rule{position:absolute;left:0;top:0;width:1px;background:${T.dim};opacity:.35}
/* the flat map's year rows, rungs and tree links run level with the text: a ground plate keeps it
   readable. It follows the drawn form (switched halfway through the morph), and it is part of
   each label, so it fades with its text. */
.hx-layer.plate .hx-label .hx-text,.hx-layer.plate .hx-label .hx-tag,.hx-layer.plate .hx-note,.hx-layer.plate .hx-count{background:${T.ground}cc;box-shadow:0 0 0 2px ${T.ground}cc}
.hx-layer.plate .hx-label.line .hx-text{box-shadow:none;padding:0 2px}
/* the header row over the map: the canvas fades to ground behind it */
.hx-fade{position:absolute;left:0;right:0;top:0;height:76px;pointer-events:none;background:linear-gradient(${T.ground} 55%,${T.ground}00)}
.hx-reduced .hx-label,.hx-reduced .hx-label.on,.hx-reduced .hx-verb,.hx-reduced .hx-card,.hx-reduced .hx-card.on,.hx-reduced .hx-count,.hx-reduced .hx-round,.hx-reduced .hx-note{transition:none}
.hx-reduced .hx-count.pulse{animation:none}
.hx-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
`;

const TOP_SAFE = 48; // keep labels clear of a header row over the map (at least; spec.top when given)

let styleInjected = false;
function injectStyle() {
  if (styleInjected || typeof document === 'undefined') return;
  const s = document.createElement('style'); s.dataset.helix = ''; s.textContent = CSS; document.head.appendChild(s); styleInjected = true;
}

export function createLabels(root) {
  injectStyle();
  const layer = document.createElement('div'); layer.className = 'hx-layer';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const leaders = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  leaders.setAttribute('fill', 'none'); leaders.setAttribute('stroke', T.dim); leaders.setAttribute('stroke-opacity', '0.6'); leaders.setAttribute('stroke-width', '1');
  const brackets = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  brackets.setAttribute('fill', 'none'); brackets.setAttribute('stroke', T.soft); brackets.setAttribute('stroke-opacity', '0.75'); brackets.setAttribute('stroke-width', '1');
  svg.appendChild(leaders); svg.appendChild(brackets); layer.appendChild(svg);
  const fade = document.createElement('div'); fade.className = 'hx-fade'; fade.setAttribute('aria-hidden', 'true'); root.appendChild(fade);
  const ruler = document.createElement('div'); ruler.setAttribute('aria-hidden', 'true'); layer.appendChild(ruler);
  const rule = document.createElement('div'); rule.className = 'hx-rule'; ruler.appendChild(rule);
  root.appendChild(layer);

  const pool = new Map();  // key -> element (labels, cards, counts, rounds, notes)
  const verbs = new Map();
  const ticks = new Map();
  let measureGen = 0;
  let lastShown = new Set();
  if (typeof document !== 'undefined' && document.fonts) document.fonts.ready.then(() => { measureGen++; });

  function make(c) {
    const el = document.createElement('div');
    el._kind = c.kind;
    if (c.kind === 'card') el.className = 'hx-card';
    else if (c.kind === 'count') { el.className = 'hx-count'; el.innerHTML = '<span></span><span class="hx-count-tag"></span>'; }
    else if (c.kind === 'round') { el.className = 'hx-round'; el.innerHTML = '<b></b><span></span>'; }
    else if (c.kind === 'note') el.className = 'hx-note';
    else { el.className = 'hx-label'; el.innerHTML = '<span class="hx-text"></span><span class="hx-tag"></span>'; }
    el.setAttribute('aria-hidden', 'true');
    if (c.id) el.dataset.id = c.id;
    if (c.cluster) el.dataset.cluster = c.cluster;
    layer.appendChild(el); pool.set(c.key, el); el._sig = '';
    return el;
  }

  function elFor(c) {
    c.kind = c.kind || 'label';
    let el = pool.get(c.key);
    if (el && el._kind !== c.kind) { el.remove(); pool.delete(c.key); el = null; }
    if (!el) el = make(c);
    let sig;
    if (c.kind === 'card') sig = `${c.model.sig}|${c.sel ? 1 : 0}|${c.back ? 1 : 0}`;
    else if (c.kind === 'count') sig = `${c.text}|${c.tag || ''}|${c.tone || ''}`;
    else if (c.kind === 'round') sig = `${c.round}|${c.text}|${c.maxW || ''}`;
    else if (c.kind === 'note') sig = `${c.text}|${c.cls || ''}|${c.maxW || ''}`;
    else sig = `${c.text}|${c.tag}|${c.tone}|${c.strong}|${c.line ? 1 : 0}|${c.maxW || ''}|${c.back ? 1 : 0}|${c.small ? 1 : 0}`;
    if (el._sig !== sig || el._gen !== measureGen) {
      if (c.kind === 'card') {
        fillCard(el, c.model);
        el.classList.toggle('sel', !!c.sel); el.classList.toggle('hot', !!c.model.hot); el.classList.toggle('gold', !!c.model.gold);
        el.classList.toggle('back', !!c.back);
      } else if (c.kind === 'count') {
        el.firstChild.textContent = c.text; el.lastChild.textContent = c.tag || ''; el.lastChild.style.display = c.tag ? '' : 'none';
        el.classList.toggle('hot', c.tone === 'hot');
      } else if (c.kind === 'round') {
        el.firstChild.textContent = c.round; el.lastChild.textContent = c.text;
        el.style.maxWidth = c.maxW ? `${c.maxW}px` : '';
      } else if (c.kind === 'note') {
        el.textContent = c.text;
        el.className = 'hx-note' + (c.cls ? ' ' + c.cls : '') + (el.classList.contains('on') ? ' on' : '');
        el.style.maxWidth = c.maxW ? `${c.maxW}px` : '';
      } else {
        el.firstChild.textContent = c.text;
        el.lastChild.textContent = c.tag || '';
        el.lastChild.className = 'hx-tag' + (c.tone && c.tone !== 'dim' ? ' ' + c.tone : '');
        el.lastChild.style.display = c.tag ? '' : 'none';
        el.classList.toggle('strong', !!c.strong);
        el.classList.toggle('line', !!c.line);
        el.classList.toggle('back', !!c.back);
        el.classList.toggle('small', !!c.small);
        el.firstChild.style.maxWidth = c.maxW ? `${c.maxW}px` : '';
      }
      el._sig = sig; el._gen = measureGen;
      el._w = el.offsetWidth; el._h = el.offsetHeight;
      el._th = c.kind === 'label' ? el.firstChild.offsetHeight : el._h;
    }
    return el;
  }

  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  // a coarse grid over placed rects: overlap tests stay cheap with hundreds of labels
  const CELL = 96;
  function makeGrid() {
    const cells = new Map();
    const keyOf = (i, j) => (i + 512) * 4096 + (j + 512);
    const each = (r, fn) => {
      const i0 = Math.floor(r.x / CELL), i1 = Math.floor((r.x + r.w) / CELL), j0 = Math.floor(r.y / CELL), j1 = Math.floor((r.y + r.h) / CELL);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) if (fn(keyOf(i, j))) return true;
      return false;
    };
    return {
      add(r) { each(r, (k) => { const l = cells.get(k); if (l) l.push(r); else cells.set(k, [r]); return false; }); },
      hits(r) { return each(r, (k) => { const l = cells.get(k); if (l) for (const p of l) if (overlaps(r, p)) return true; return false; }); },
    };
  }

  /**
   * spec: {
   *   cands: [{ key, id, kind: 'label'|'card'|'count'|'round'|'note', text, tag, tone, strong, priority,
   *             x, y, r, side, leaderX?, avoid?, focus?, line?, maxW?, model?, sel?, cluster?, round?, fixed? }]
   *   verbs: [{ key, text, x, y, hot, strong }]
   *   ruler: { x, ticks: [{ key, y, label }] } | null
   *   size: { w, h }
   *   obstacles: [{x, y, w, h}]   areas labels must not cover (marks on the flat map)
   *   brackets: svg path data (round summaries spanning several years)
   *   pulse: Set of keys whose count just grew
   * }
   */
  function render(spec) {
    const { cands, verbs: verbList = [], ruler: rulerSpec = null, size, obstacles = [], brackets: bracketD = '', pulse = null } = spec;
    const TOP = Math.max(TOP_SAFE, spec.top || 0);   // nothing is placed under the header row
    const fh = spec.top ? `${Math.round(spec.top + 16)}px` : '0px';
    if (fade.style.height !== fh) fade.style.height = fh;
    if (layer.classList.contains('plate') !== !!spec.plate) layer.classList.toggle('plate', !!spec.plate);
    const grid = makeGrid();
    // keep clear of the ruler column
    if (rulerSpec) grid.add({ x: rulerSpec.x - 6, y: 0, w: size.w, h: size.h });
    for (const o of obstacles) grid.add(o);
    const shown = new Set();
    let d = '';
    // Hysteresis: a label already on screen keeps its place against a newcomer of similar
    // priority, so arrivals do not make the labels around them swap back and forth.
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
      if (c.fixed) { // notes at a given screen place (axis names, tray heading)
        const r = { x: c.side < 0 ? c.x - w : c.x, y: c.y, w, h };
        if (r.x + w < 0 || r.x > size.w || r.y + h < 0 || r.y > size.h) return;
        if (!c.force && grid.hits(r)) return;
        grid.add(r); show(c, el, r); return;
      }
      const top = c.kind === 'card' ? c.y - 16 : c.topAlign ? c.y - 10 : c.y - th / 2 - (c.tag ? 6 : 0);
      // dy != 0: the label moves up or down off its node and hangs on a short diagonal leader.
      // That lets dense stretches of the strand keep more labels than a strictly level layout.
      const tryRect = (side, dy, ldr, avoid) => {
        const gap = c.r + (c.kind === 'count' ? 5 : 9) + (dy ? 16 : 0);
        let x0 = ldr != null ? (side > 0 ? ldr : ldr - w) : (side > 0 ? c.x + gap : c.x - gap - w);
        let lead = ldr;
        if (avoid && ldr == null && x0 < avoid[1] && x0 + w > avoid[0]) {
          // the text would sit on the helix: slide it out on a short leader, or give up this side
          const nx = side > 0 ? Math.max(x0, avoid[1]) : Math.min(x0, avoid[0] - w);
          if (Math.abs(nx - x0) > 130) return null;
          x0 = nx; lead = side > 0 ? nx : nx + w;
        }
        if (dy && lead == null) lead = side > 0 ? x0 : x0 + w;
        return { x: x0, y: top + dy, w, h, side, lead, dy };
      };
      const pad = c.kind === 'card' ? 6 : 5;
      const find = (ldr, avoid, sides, shifts) => {
        for (const dy of shifts) {
          for (const side of sides) {
            const r = tryRect(side, dy, ldr, avoid);
            if (!r) continue;
            if (r.x < 4 || r.x + r.w > size.w - 4 || r.y < TOP || r.y + r.h > size.h - 2) continue;
            if (grid.hits({ x: r.x - pad, y: r.y - 3, w: r.w + 2 * pad, h: r.h + 6 })) continue;
            return r;
          }
        }
        return null;
      };
      const sides = c.leaderX != null || c.oneSide ? [c.side] : [c.side, -c.side];
      // a card that would cross the header (or a better card) can hang below its mark
      const below = c.kind === 'card' ? c.r + 26 : 0;
      const shifts = c.leaderX != null || c.kind === 'count' ? [0] : c.kind === 'card' ? [0, below, -44, 44, -96, 96, below + 60] : [0, -24, 24, -46, 46];
      let rect = find(c.leaderX, c.avoid, sides, shifts);
      // close up, no room clear of the helix (or at the leader's end): sit beside the mark instead
      if (!rect && c.fallback && (c.leaderX != null || c.avoid)) rect = find(null, null, [c.side, -c.side], [0, -24, 24]);
      if (!rect) { if (c.alt) placeLabel(c.alt); return; }
      grid.add(rect);
      show(c, el, rect);
      if (rect.lead != null) {
        const x1 = c.x + rect.side * (c.r + 5), x2 = rect.lead - rect.side * (rect.dy ? 4 : 9);
        if ((x2 - x1) * rect.side > 4) d += `M${x1.toFixed(1)} ${c.y.toFixed(1)}L${x2.toFixed(1)} ${(c.y + rect.dy).toFixed(1)}`;
      }
    };
    // verb labels: small, placed only where free
    const placeVerb = (v) => {
      let el = verbs.get(v.key);
      if (!el) { el = document.createElement('div'); el.className = 'hx-verb'; el.setAttribute('aria-hidden', 'true'); layer.appendChild(el); verbs.set(v.key, el); }
      if (el.textContent !== v.text) { el.textContent = v.text; el._w = el.offsetWidth; el._h = el.offsetHeight; }
      el.classList.toggle('hot', !!v.hot);
      // beside its curve, never on it: offset across the curve's direction (dx, dy: its tangent)
      const len = Math.hypot(v.dx || 0, v.dy || 0) || 1, tx = (v.dx || 1) / len, ty = (v.dy || 0) / len;
      const nx = -ty, ny = tx, off = 9;
      const at = (sgn) => {
        const px = v.x + sgn * nx * off, py = v.y + sgn * ny * off;
        // anchor the box on the side facing away from the curve
        const x = Math.abs(nx) < 0.35 ? px - el._w / 2 : sgn * nx > 0 ? px : px - el._w;
        const y = Math.abs(ny) < 0.35 ? py - el._h / 2 : sgn * ny > 0 ? py : py - el._h;
        return { x, y, w: el._w, h: el._h };
      };
      let r = at(1);
      if (r.y < TOP || r.y + r.h > size.h - 4) return;
      if (grid.hits(r)) { r = at(-1); if (r.y < TOP || grid.hits(r)) return; }
      grid.add(r); vShown.add(v.key);
      el.style.transform = `translate3d(${r.x.toFixed(1)}px,${r.y.toFixed(1)}px,0)`;
      el.classList.add('on');
    };
    // what the person is pointing at first, then its verb labels, then the calm background labels
    for (const c of cands) if (c.priority >= 95) placeLabel(c);
    for (const v of verbList) if (v.strong) placeVerb(v);
    for (const c of cands) if (c.priority < 95) placeLabel(c);
    for (const v of verbList) if (!v.strong) placeVerb(v);
    for (const [key, el] of pool) {
      if (shown.has(key)) continue;
      if (el.classList.contains('on')) el.classList.remove('on');
      // keep the pool bounded: elements long off screen are dropped and re-made on demand
      else if (pool.size > 480) { el.remove(); pool.delete(key); }
    }
    leaders.setAttribute('d', d);
    brackets.setAttribute('d', bracketD);
    lastShown = shown;

    for (const [key, el] of verbs) {
      if (vShown.has(key)) continue;
      if (el.classList.contains('on')) el.classList.remove('on'); else if (verbs.size > 160) { el.remove(); verbs.delete(key); }
    }

    // the year ruler
    const tShown = new Set();
    if (rulerSpec && rulerSpec.ticks.length) {
      const ys = rulerSpec.ticks.map((t) => t.y);
      const y0 = Math.min(...ys), y1 = Math.max(...ys);
      rule.style.transform = `translate3d(${rulerSpec.x}px,${y0.toFixed(1)}px,0)`; rule.style.height = `${Math.max(0, y1 - y0)}px`;
      rule.style.display = '';
      for (const t of rulerSpec.ticks) {
        let e = ticks.get(t.key);
        if (!e) {
          e = { tick: document.createElement('div'), label: document.createElement('div') };
          e.label.className = 'hx-year';
          ruler.appendChild(e.tick); ruler.appendChild(e.label); ticks.set(t.key, e);
        }
        const cls = 'hx-tick' + (t.label ? '' : ' minor');
        if (e.tick.className !== cls) e.tick.className = cls;
        if (e.label.textContent !== (t.label || '')) e.label.textContent = t.label || '';
        e.tick.style.transform = `translate3d(${rulerSpec.x}px,${t.y.toFixed(1)}px,0)`;
        e.label.style.transform = `translate3d(${rulerSpec.x + 18}px,${(t.y - 6).toFixed(1)}px,0)`;
        const inView = t.y > -10 && t.y < size.h + 10;
        e.tick.style.display = inView ? '' : 'none';
        e.label.style.display = inView && t.y > TOP + 8 ? '' : 'none';   // clear of the header row
        tShown.add(t.key);
      }
    } else rule.style.display = 'none';
    for (const [key, e] of ticks) if (!tShown.has(key)) { e.tick.remove(); e.label.remove(); ticks.delete(key); }
    return shown;
  }

  function drop(keys) { for (const k of keys) { const el = pool.get(k); if (el) { el.remove(); pool.delete(k); } } }

  return {
    layer, render, drop,
    keys: () => pool.keys(),
    /** how many elements of a kind are on screen (tests) */
    count: (kind) => { let k = 0; for (const el of pool.values()) if (el.classList.contains('on') && (!kind || el._kind === kind)) k++; return k; },
    dispose() { layer.remove(); pool.clear(); verbs.clear(); ticks.clear(); },
  };
}
