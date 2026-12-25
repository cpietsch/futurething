// Threads: faint curves from chat ports to the graph, redrawn every animation frame.
// The newest lines whose items are in view keep a thread that fades with age; pointing at a line (or
// opening it) shows its own threads and hides the others, so the map stays readable. Threads
// converge on a shared route just right of the divider and fan out toward their targets; what the
// newest lines added outside the view becomes a count at the map edge.
// A target folded into a cluster (semantic zoom) lands on the cluster's bubble.

const SVG_NS = 'http://www.w3.org/2000/svg';
const AT_REST = 3; // how many of the newest lines keep a thread while nothing is pointed at

/**
 * @param {SVGSVGElement} svg  overlay covering the whole app (pointer-events none)
 * @param {{ getPorts: () => {key, el, targets: string[], focus: boolean, hot: boolean}[],
 *           project: (id: string) => ({x, y, visible, cluster?} | null),   // map-relative px
 *           mapEl: HTMLElement, offscreenEl: HTMLElement, isHot: (id) => boolean, enabled: () => boolean,
 *           occluders?: () => DOMRect[] }} o   occluders: client rects over the map that hide what is under them
 */
export function createThreads(svg, o) {
  const paths = new Map(); // key -> { el, d, cls }
  let raf = 0;
  let lastCounts = '';

  function frame() {
    raf = requestAnimationFrame(frame);
    if (document.hidden) return;
    draw();
  }

  function draw() {
    const used = new Set();
    let above = 0, below = 0;
    if (o.enabled()) {
      const base = svg.getBoundingClientRect();
      const map = o.mapEl.getBoundingClientRect();
      const all = o.getPorts();
      const focused = all.filter((p) => p.focus);
      const ports = focused.length ? focused : all.reverse(); // newest first
      // cards over the map (the inspector, the zoom control): a target under one draws no thread
      const occ = (o.occluders?.() || []).filter((r) => r && r.width && r.height)
        .map((r) => ({ l: r.left - base.left, t: r.top - base.top, r: r.right - base.left, b: r.bottom - base.top }));
      const links = [];
      let drawn = 0; // lines with a thread so far
      for (const [i, p] of ports.entries()) {
        if (!focused.length && drawn >= AT_REST) break;
        const counted = focused.length > 0 || i < AT_REST, before = links.length;
        p.age = drawn;
        const r = p.el.getBoundingClientRect();
        const s = { x: r.left + r.width / 2 - base.left, y: r.top + r.height / 2 - base.top };
        // A folded item projects onto its cluster bubble: several targets in one cluster share one
        // thread (hot if any of them is), and count once when off screen.
        const landed = new Map(); // landing key -> link | null (off screen)
        for (const id of p.targets) {
          const q = o.project(id);
          if (!q) continue;
          const land = q.cluster ? `cl:${q.cluster}` : id;
          if (landed.has(land)) { const l = landed.get(land); if (l && o.isHot(id)) l.hotAny = true; continue; }
          if (!q.visible) { landed.set(land, null); if (counted) { if (q.y < map.height / 2) above++; else below++; } continue; }
          const t = { x: map.left - base.left + q.x, y: map.top - base.top + q.y };
          if (t.x - s.x < 60) { landed.set(land, null); continue; } // stacked layout: target not to the right of the port
          if (occ.some((r) => t.x > r.l - 4 && t.x < r.r + 4 && t.y > r.t - 4 && t.y < r.b + 4)) { landed.set(land, null); continue; }
          const l = { key: `${p.key}>${land}`, s, t, p, id, land, hotAny: o.isHot(id) };
          landed.set(land, l);
          links.push(l);
        }
        if (links.length > before) drawn++;
      }
      // Shared route: every curve leaves its port toward a common height, so the bundle crosses the
      // divider together, then fans out to its own target.
      const bundleY = links.length ? links.reduce((a, l) => a + (l.s.y + l.t.y) / 2, 0) / links.length : 0;
      for (const l of links) {
        const { s, t } = l;
        const dx = t.x - s.x;
        const d = `M${f(s.x)} ${f(s.y)}C${f(s.x + dx * 0.5)} ${f(s.y + (bundleY - s.y) * 0.3)} ${f(t.x - dx * 0.5)} ${f(t.y)} ${f(t.x)} ${f(t.y)}`;
        const hot = l.p.key !== 'idea' && (l.hotAny || (l.p.hot && l.p.targets.length === 1));
        const cls = [l.p.focus ? 'is-focus' : l.p.age ? `is-age-${l.p.age}` : '', hot ? 'is-hot' : ''].join(' ').trim();
        let rec = paths.get(l.key);
        if (!rec) {
          const el = document.createElementNS(SVG_NS, 'path');
          el.dataset.thread = l.key;
          el.dataset.land = l.land;
          svg.append(el);
          rec = { el, d: '', cls: null };
          paths.set(l.key, rec);
        }
        if (rec.d !== d) { rec.el.setAttribute('d', d); rec.d = d; }
        if (rec.cls !== cls) { rec.el.setAttribute('class', cls); rec.cls = cls; }
        used.add(l.key);
      }
    }
    for (const [k, rec] of paths) if (!used.has(k)) { rec.el.remove(); paths.delete(k); }
    const counts = `${above}|${below}`;
    if (counts !== lastCounts) {
      lastCounts = counts;
      const el = o.offscreenEl;
      el.textContent = '';
      if (above) el.append(tag(`↑ ${above} linked above`, 'top: 64px'));
      if (below) el.append(tag(`↓ ${below} linked below`, 'bottom: 56px; top: auto'));
      el.style.top = '0'; el.style.bottom = '0';
    }
  }

  function tag(text, style) { const s = document.createElement('span'); s.textContent = text; s.setAttribute('style', style); return s; }

  return {
    start() { if (!raf) raf = requestAnimationFrame(frame); },
    stop() { cancelAnimationFrame(raf); raf = 0; },
    draw,
    count: () => paths.size,
  };
}

const f = (v) => Math.round(v * 10) / 10;
