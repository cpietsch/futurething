// HTML label layer over the canvas: node labels (serif with a dark halo, DM Mono tag under),
// leader lines, italic verb labels on edges and the year ruler at the right edge.
// Placement is greedy by priority: a label that would overlap a better one tries the other
// side, then hides. Elements are pooled; text is measured once per change.

import { TOKENS as T } from './geometry.js';

const HALO = `0 0 2px ${T.ground}, 0 0 3px ${T.ground}, 0 0 5px ${T.ground}, 1px 1px 3px ${T.ground}, -1px -1px 3px ${T.ground}, 1px -1px 3px ${T.ground}, -1px 1px 3px ${T.ground}`;
const CSS = `
.hx-root{position:absolute;inset:0;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none}
.hx-root>canvas{position:absolute;inset:0;width:100%;height:100%;display:block;outline:none;cursor:grab}
.hx-root.hx-drag>canvas{cursor:grabbing}
.hx-root.hx-point>canvas{cursor:pointer}
.hx-root>canvas:focus-visible{box-shadow:inset 0 0 0 2px ${T.line}}
.hx-layer{position:absolute;inset:0;pointer-events:none;font-family:Newsreader,Georgia,serif}
.hx-layer svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.hx-label{position:absolute;left:0;top:0;max-width:210px;opacity:0;visibility:hidden;transition:opacity .12s ease,visibility 0s linear .12s;pointer-events:none;will-change:transform}
.hx-label.on{opacity:1;visibility:visible;transition:opacity .25s ease;pointer-events:auto;cursor:pointer}
.hx-label.left{text-align:right}
.hx-text{display:block;font-size:15px;line-height:1.24;color:${T.soft};text-shadow:${HALO};text-wrap:balance}
.hx-label.strong .hx-text{color:${T.ink}}
.hx-label.focus .hx-text{text-decoration:underline;text-decoration-color:${T.dim};text-underline-offset:3px}
.hx-tag{display:block;margin-top:3px;font:500 12px/1.2 'DM Mono',ui-monospace,monospace;letter-spacing:.02em;color:${T.dim};text-shadow:${HALO};white-space:nowrap}
.hx-tag.hot{color:${T.hotText}}
.hx-tag.gold{color:${T.gold}}
.hx-verb{position:absolute;left:0;top:0;font-style:italic;font-size:13px;line-height:1;color:${T.dim};text-shadow:${HALO};white-space:nowrap;opacity:0;transition:opacity .2s}
.hx-verb.on{opacity:1}
.hx-verb.hot{color:${T.hotText}}
.hx-tick{position:absolute;left:0;top:0;height:1px;width:10px;background:${T.dim}}
.hx-tick.minor{width:4px;opacity:.5}
.hx-year{position:absolute;left:0;top:0;font:400 12px/1 'DM Mono',ui-monospace,monospace;letter-spacing:.02em;color:${T.dim}}
.hx-rule{position:absolute;left:0;top:0;width:1px;background:${T.dim};opacity:.35}
.hx-reduced .hx-label,.hx-reduced .hx-label.on,.hx-reduced .hx-verb{transition:none}
.hx-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
`;

const TOP_SAFE = 48; // keep labels clear of a header row over the map

let styleInjected = false;
function injectStyle() {
  if (styleInjected || typeof document === 'undefined') return;
  const s = document.createElement('style'); s.dataset.helix = ''; s.textContent = CSS; document.head.appendChild(s); styleInjected = true;
}

export function createLabels(root) {
  injectStyle();
  const layer = document.createElement('div'); layer.className = 'hx-layer'; layer.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const leaders = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  leaders.setAttribute('fill', 'none'); leaders.setAttribute('stroke', T.dim); leaders.setAttribute('stroke-opacity', '0.6'); leaders.setAttribute('stroke-width', '1');
  svg.appendChild(leaders); layer.appendChild(svg);
  const ruler = document.createElement('div'); layer.appendChild(ruler);
  const rule = document.createElement('div'); rule.className = 'hx-rule'; ruler.appendChild(rule);
  root.appendChild(layer);

  const pool = new Map();  // key -> element
  const verbs = new Map();
  const ticks = new Map();
  let measureGen = 0;
  let lastShown = new Set();
  if (typeof document !== 'undefined' && document.fonts) document.fonts.ready.then(() => { measureGen++; });

  function labelEl(c) {
    let el = pool.get(c.key);
    if (!el) {
      el = document.createElement('div'); el.className = 'hx-label'; el.dataset.id = c.id;
      el.innerHTML = '<span class="hx-text"></span><span class="hx-tag"></span>';
      layer.appendChild(el); pool.set(c.key, el); el._sig = '';
    }
    const sig = `${c.text}|${c.tag}|${c.tone}|${c.strong}`;
    if (el._sig !== sig || el._gen !== measureGen) {
      el.firstChild.textContent = c.text;
      el.lastChild.textContent = c.tag || '';
      el.lastChild.className = 'hx-tag' + (c.tone && c.tone !== 'dim' ? ' ' + c.tone : '');
      el.lastChild.style.display = c.tag ? '' : 'none';
      el.classList.toggle('strong', !!c.strong);
      el._sig = sig; el._gen = measureGen;
      el._w = el.offsetWidth; el._h = el.offsetHeight; el._th = el.firstChild.offsetHeight;
    }
    return el;
  }

  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  /**
   * cands: [{ key, id, text, tag, tone, strong, priority, x, y, r, side, leaderX?, focus? }]
   * verbList: [{ key, text, x, y, hot }]
   * rulerSpec: { x, ticks: [{ key, y, label }] } | null
   * size: { w, h }
   */
  function render(cands, verbList, rulerSpec, size) {
    const placed = [];
    // keep clear of the ruler column
    if (rulerSpec) placed.push({ x: rulerSpec.x - 6, y: 0, w: size.w, h: size.h });
    const shown = new Set();
    let d = '';
    // Hysteresis: a label already on screen keeps its place against a newcomer of similar
    // priority, so arrivals do not make the labels around them swap back and forth.
    const rank = (c) => c.priority + (c.priority < 95 && lastShown.has(c.key) ? 3 : 0);
    cands.sort((a, b) => rank(b) - rank(a));
    const vShown = new Set();
    const placeLabel = (c) => {
      const el = labelEl(c);
      const w = el._w, h = el._h, th = el._th;
      const top = c.y - th / 2 - (c.tag ? 6 : 0);
      // dy != 0: the label moves up or down off its node and hangs on a short diagonal leader.
      // That lets dense stretches of the strand keep more labels than a strictly level layout.
      const tryRect = (side, dy) => {
        const gap = c.r + 9 + (dy ? 16 : 0);
        let x0 = c.leaderX != null ? (side > 0 ? c.leaderX : c.leaderX - w) : (side > 0 ? c.x + gap : c.x - gap - w);
        let lead = c.leaderX;
        if (c.avoid && c.leaderX == null && x0 < c.avoid[1] && x0 + w > c.avoid[0]) {
          // the text would sit on the helix: slide it out on a short leader, or give up this side
          const nx = side > 0 ? Math.max(x0, c.avoid[1]) : Math.min(x0, c.avoid[0] - w);
          if (Math.abs(nx - x0) > 130) return null;
          x0 = nx; lead = side > 0 ? nx : nx + w;
        }
        if (dy && lead == null) lead = side > 0 ? x0 : x0 + w;
        return { x: x0, y: top + dy, w, h, side, lead, dy };
      };
      let rect = null;
      const sides = c.leaderX != null ? [c.side] : [c.side, -c.side];
      const shifts = c.leaderX != null ? [0] : [0, -24, 24, -46, 46];
      search: for (const dy of shifts) {
        for (const side of sides) {
          const r = tryRect(side, dy);
          if (!r) continue;
          if (r.x < 4 || r.x + r.w > size.w - 4 || r.y < TOP_SAFE || r.y + r.h > size.h - 2) continue;
          const pad = { x: r.x - 5, y: r.y - 3, w: r.w + 10, h: r.h + 6 };
          if (placed.some((p) => overlaps(pad, p))) continue;
          rect = r; break search;
        }
      }
      if (!rect) return;
      placed.push(rect);
      shown.add(c.key);
      el.style.transform = `translate3d(${rect.x.toFixed(1)}px,${rect.y.toFixed(1)}px,0)`;
      el.classList.toggle('left', rect.side < 0);
      el.classList.toggle('focus', !!c.focus);
      if (!el.classList.contains('on')) el.classList.add('on');
      if (rect.lead != null) {
        const x1 = c.x + rect.side * (c.r + 5), x2 = rect.lead - rect.side * (rect.dy ? 4 : 9);
        if ((x2 - x1) * rect.side > 4) d += `M${x1.toFixed(1)} ${c.y.toFixed(1)}L${x2.toFixed(1)} ${(c.y + rect.dy).toFixed(1)}`;
      }
    };
    // verb labels: small, placed only where free
    const placeVerb = (v) => {
      let el = verbs.get(v.key);
      if (!el) { el = document.createElement('div'); el.className = 'hx-verb'; layer.appendChild(el); verbs.set(v.key, el); }
      if (el.textContent !== v.text) { el.textContent = v.text; el._w = el.offsetWidth; el._h = el.offsetHeight; }
      el.classList.toggle('hot', !!v.hot);
      const r = { x: v.x + 6, y: v.y - 16, w: el._w, h: el._h };
      if (placed.some((p) => overlaps(r, p))) { r.x = v.x - 6 - r.w; if (placed.some((p) => overlaps(r, p))) return; }
      placed.push(r); vShown.add(v.key);
      el.style.transform = `translate3d(${r.x.toFixed(1)}px,${r.y.toFixed(1)}px,0)`;
      el.classList.add('on');
    };
    // what the person is pointing at first, then its verb labels, then the calm background labels
    for (const c of cands) if (c.priority >= 95) placeLabel(c);
    for (const v of verbList) placeVerb(v);
    for (const c of cands) if (c.priority < 95) placeLabel(c);
    for (const [key, el] of pool) if (!shown.has(key) && el.classList.contains('on')) el.classList.remove('on');
    leaders.setAttribute('d', d);
    lastShown = shown;

    for (const [key, el] of verbs) if (!vShown.has(key)) { el.classList.remove('on'); }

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
          e.tick.className = 'hx-tick' + (t.label ? '' : ' minor'); e.label.className = 'hx-year';
          ruler.appendChild(e.tick); ruler.appendChild(e.label); ticks.set(t.key, e);
        }
        e.tick.className = 'hx-tick' + (t.label ? '' : ' minor');
        e.label.textContent = t.label || '';
        e.tick.style.transform = `translate3d(${rulerSpec.x}px,${t.y.toFixed(1)}px,0)`;
        e.label.style.transform = `translate3d(${rulerSpec.x + 18}px,${(t.y - 6).toFixed(1)}px,0)`;
        const inView = t.y > -10 && t.y < size.h + 10;
        e.tick.style.display = e.label.style.display = inView ? '' : 'none';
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
    dispose() { layer.remove(); pool.clear(); verbs.clear(); ticks.clear(); },
  };
}
