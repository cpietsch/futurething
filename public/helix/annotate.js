// What goes into the label layer each frame (node labels, cards, cluster counts, round summaries,
// verb labels, year ruler) for the current semantic level and form, and picking: which node,
// cluster or edge is under the pointer. Read-only over the helix state (ctx).

import { RAD, clamp } from './geometry.js';
import { nodeSize, nodeTag, labelPriority, verbText, VERBS_WITH_LABEL, isContested, isPreferred, isAnchorType } from './look.js';
import { methodOf, axisTicks, typeInfo } from '../../shared/methods/index.js';
import { cardModel } from './cards.js';
import { railX, TREE } from '../view/tree-layout.js';

const trunc = (s, n) => (s && s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s || '');
const LINE_CHARS = 42;
const MAX_CARDS = 60;

export function annotate(ctx) {
  const { nodes, edges, places, flat, selection, hover, focusId, reduced, view, settings, clock, level, budget, vis, recent, insets } = ctx;
  const m = ctx.morph;
  const morphing = m > 0.02 && m < 0.98;
  const flatForm = m >= 0.5;
  const s = ctx.pxPerWorld(), sm = s * ctx.markK();
  const cands = [];
  const hoverId = hover?.kind === 'node' ? hover.id : null;
  const hoverCl = hover?.kind === 'cluster' ? hover.id : null;
  const near = new Set();
  for (const e of edges.values()) {
    if (selection.has(e.from)) near.add(e.to);
    if (selection.has(e.to)) near.add(e.from);
    if (selection.has(e.id)) { near.add(e.from); near.add(e.to); }
  }
  const W = view.w, Hh = view.h;
  const free = { x0: insets.left, x1: W - insets.right, y0: insets.top, y1: Hh - insets.bottom };
  const cx = (free.x0 + free.x1) / 2, cy = (free.y0 + free.y1) / 2;
  const mode = budget.textMode;
  const closeUp = level === 'claims' || level === 'detail';

  // ---- node labels and cards ------------------------------------------------------------------
  const pool = [];
  for (const id of vis) {
    const n = nodes.get(id), p = places.get(id) || flat.get(id);
    if (!n || !p) continue;
    const q = ctx.screenOf(id);
    if (!q || q.alpha < 0.6) continue;
    if (q.x < -20 || q.x > W + 20 || q.y < -20 || q.y > Hh + 20) continue;
    const base = labelPriority(n, places.get(id) || null);
    let pri = base;
    const pinned = selection.has(id) || id === hoverId || id === focusId;
    // always named, at every level and from every side: disagreement and preference are never hidden
    const named = isContested(n) || isPreferred(n);
    if (selection.has(id)) pri = 100; else if (id === hoverId || id === focusId) pri = 95; else if (near.has(id)) pri = Math.max(pri, 45);
    if (recent.has(id)) pri = Math.max(pri, 30);
    // during the morph the always-named labels ride along on their moving marks, so the eye can
    // follow which helix item became which tree item; the rest come back when the form settles
    if (morphing && pri < 95 && !named && id !== 'idea' && !isAnchorType(n.type)) continue;
    if (!reduced && clock() - (ctx.birth(id) ?? -1e9) < 120) continue; // let the mark start to appear first
    // behind the helix: unnamed at a distance; up close (Claims, Detail) the camera sits inside the
    // lattice, so items at the back keep a dimmer label that yields to the front
    let back = false;
    if (!flatForm && places.has(id)) {
      const pl = places.get(id);
      if (pl.on ? q.front < -0.5 : q.front < -0.3 && Math.abs(q.x - ctx.axisPx(pl.t).x) < RAD(pl.t) * s) {
        if (!closeUp && !pinned && !named) continue;
        back = !pinned;
        if (back) pri -= 20;
      }
    }
    pool.push({ id, n, p, q, pri, base, pinned, back });
  }

  // which nodes get text at this level
  const always = (c) => c.pinned || c.id === 'idea' || isAnchorType(c.n.type) || isContested(c.n) || isPreferred(c.n) || near.has(c.id);
  // 'none': marks only (except what is always named); 'short': today's labels, the strongest
  // maxLabels of them; 'line' and 'card': every visible item can carry text
  let chosen;
  const cap = budget.maxLabels;
  if (mode === 'none' || mode === 'short') {
    const fixed = pool.filter(always);
    const rest = mode === 'none' ? [] : pool.filter((c) => !always(c) && (c.base > 0 || recent.has(c.id)))
      .sort((a, b) => b.pri - a.pri || a.q.y - b.q.y);
    chosen = [...fixed, ...rest.slice(0, Math.max(0, cap - fixed.length))];
  } else chosen = pool;
  // Detail: cards for the items nearest the centre of the free area, front-facing only on the helix
  const cardIds = new Set();
  if (mode === 'card' && !morphing) {
    const maxCards = Math.min(MAX_CARDS, budget.maxLabels);
    const ranked = chosen.filter((c) => !c.back && c.q.x > free.x0 - 40 && c.q.x < free.x1 + 40 && c.q.y > free.y0 - 40 && c.q.y < free.y1 + 40)
      .map((c) => ({ c, score: (c.pri >= 95 ? -1e6 : 0) - c.base * 4 + Math.hypot(c.q.x - cx, c.q.y - cy) + (c.back ? 400 : 0) }))
      .sort((a, b) => a.score - b.score);
    for (const { c } of ranked.slice(0, maxCards)) cardIds.add(c.id);
  }

  // the flat map: a label has the gap to the next column (clipped with an ellipsis, full text on hover)
  const colW = flatForm ? Math.max(110, Math.min(300, TREE.COL_W * s - 30)) : null;
  for (const c of chosen) {
    const { id, n, p, q, pri, back } = c;
    const { tag, tone } = nodeTag(n, settings);
    let side, avoid = null, leaderX = null, outward = false;
    if (flatForm) {
      // every label reads outward, the way its branch grows: the ground family to the left
      // (right-aligned against its mark), the future family to the right. A label never crosses
      // to the inner side, where it would sit between columns on the links. The undated tray
      // (top left, above Now) reads toward the centre.
      const fp = flat.get(id);
      outward = fp?.kind === 'rail' || fp?.kind === 'column' || !!fp?.tray;
      side = fp?.tray ? 1 : outward ? (fp.side || 1) : 1;
    } else {
      const pl = places.get(id);
      const ax = pl ? ctx.axisPx(pl.t).x : cx;
      side = q.x >= ax - 4 ? 1 : -1;
      if (pl) {
        const span = helixSpan(pl.t, ax, s);
        // close up the helix fills the view: labels sit beside their marks instead of outside it
        const wide = span[1] - span[0] > 0.55 * (free.x1 - free.x0);
        avoid = id === 'idea' || wide ? null : span;
        if (pl.on && id !== 'idea' && !wide) leaderX = (side > 0 ? span[1] : span[0]) + side * 22;
      }
    }
    const pl3 = places.get(id);
    const r = (id === 'idea' ? 13 : pl3?.on ? 6 : nodeSize(n, pl3) + (isPreferred(n) ? 7 : 0)) * sm;
    const strong = id === 'idea' || isAnchorType(n.type) || n.type === 'recommendation' || n.type === 'finding' || !!pl3?.on || pri >= 95;
    if (cardIds.has(id)) {
      // a card with no room (it would cover a better card) steps down to its one-line label
      const alt = { key: id, kind: 'label', id, text: pri >= 95 ? n.text : trunc(n.text, LINE_CHARS), tag, tone, strong: strong && !back, line: pri < 95, back,
        maxW: flatForm ? colW - r : null, priority: pri, x: q.x, y: q.y, r, side, oneSide: outward, avoid, leaderX: null, fallback: !flatForm };
      cands.push({ key: 'card:' + id, kind: 'card', id, model: cardModel(id, ctx), sel: selection.has(id), back, priority: pri + 1, x: q.x, y: q.y, r, side, avoid, oneSide: outward, focus: id === focusId, alt });
      continue;
    }
    // at Detail an item without a card (behind the helix, past the card budget) keeps a one-line label
    const line = (mode === 'line' || mode === 'card') && pri < 95 && id !== 'idea';
    const maxChars = mode === 'card' ? LINE_CHARS : budget.maxChars;
    const text = pri >= 95 || id === 'idea' ? n.text : trunc(n.text, maxChars);
    let lineTag = line && mode !== 'card' && !(isContested(n) || isPreferred(n) || isAnchorType(n.type)) ? '' : tag;
    // a small scenario card keeps just the band (the gold ring already says preferred)
    const inCard = flatForm && flat.get(id)?.kind === 'scenario' && flat.get(id).w;
    const cardW = inCard ? flat.get(id).w * s - 18 * s - r - 17 : 0;
    if (inCard && lineTag && lineTag.length * 7.4 > cardW && n.band) lineTag = n.band;
    // a scenario on the flat map is named inside its card, beside its mark
    cands.push({
      key: id, kind: 'label', id, text, tag: id === 'idea' ? '' : lineTag, tone, strong: strong && !back, line, back,
      maxW: inCard ? Math.max(cardW < 118 ? 104 : 118, cardW) : flatForm && id !== 'idea' ? colW - r : null,
      small: !!inCard && cardW < 118,   // the board seen from afar: smaller type so a name fits its card
      priority: inCard ? Math.max(pri, 92) : pri, x: q.x, y: q.y, r, side: inCard ? 1 : side, oneSide: !!inCard || outward, topAlign: !!inCard, focus: id === focusId,
      leaderX: flatForm ? null : leaderX, avoid, fallback: closeUp && !flatForm,
    });
  }

  // ---- clusters: counts beside the bubbles ---------------------------------------------------
  const pulse = new Set();
  if (!morphing) {
    for (const cl of ctx.clusters) {
      const b = ctx.bubbleScreen(cl.id);
      if (!b || b.alpha < 0.5) continue;
      if (b.x < -10 || b.x > W + 10 || b.y < -10 || b.y > Hh + 10) continue;
      if (!flatForm && b.front < -0.35) continue;
      const yrs = cl.years && cl.years.length === 2 && Number.isFinite(cl.years[0]) ? (cl.years[0] === cl.years[1] ? ` · ${cl.years[0]}` : ` · ${cl.years[0]}–${cl.years[1]}`) : '';
      const hot = cl.id === hoverCl;
      cands.push({
        key: 'cl:' + cl.id, kind: 'count', cluster: cl.id, id: null, text: `+${cl.count}`,
        tag: hot ? `${clusterNoun(cl, settings)}${yrs}` : '', tone: cl.contested ? 'hot' : '',
        priority: hot ? 96 : 88, x: b.x, y: b.y, r: b.r, side: b.side,
        oneSide: flatForm && nodes.get(cl.root)?.type === 'scenario',   // stays inside the card
      });
      if (ctx.pulsed(cl.id)) pulse.add('cl:' + cl.id);
    }
  }

  // ---- round summaries on the axis -------------------------------------------------------------
  let brackets = '';
  if (!morphing && (level === 'overview' || level === 'structure')) {
    // each round: a bracket just outside the helix (the rails on the flat map) over the years its
    // contributions cover, and its one-line summary beside it
    for (const rd of ctx.rounds) {
      const a = ctx.axisPx(rd.t), a0 = ctx.axisPx(rd.t0), a1 = ctx.axisPx(rd.t1);
      if (a.y < 40 || a.y > Hh - 10) continue;
      const half = flatForm ? (railX(rd.t) + 22) * s : null;
      const span = flatForm ? [a.x - half, a.x + half] : helixSpan(rd.t, a.x, s);
      const bx = span[0] - 8, tick = 5;
      cands.push({ key: 'rd:' + rd.round, kind: 'round', round: `R${rd.round}`, text: trunc(rd.text, 64), maxW: 230,
        priority: 84, x: bx, y: a.y, r: 0, side: -1, leaderX: bx - 8, oneSide: true });
      if (Math.abs(a1.y - a0.y) > 6) brackets += `M${(bx + tick).toFixed(1)} ${a0.y.toFixed(1)}h${-tick}V${a1.y.toFixed(1)}h${tick}`;
      else brackets += `M${(bx - tick).toFixed(1)} ${a.y.toFixed(1)}h${tick * 2}`;
    }
  }

  // ---- notes on the flat map: scenario board axes, the undated tray ------------------------------
  if (flatForm && !morphing) for (const nt of ctx.notes()) cands.push({ priority: 70, ...nt, kind: 'note', fixed: true, r: 0 });

  // ---- verb labels ------------------------------------------------------------------------------
  const verbs = [];
  if (!morphing) {
    const active = new Set([...selection, hoverId, focusId].filter(Boolean));
    const hoverEdge = hover?.kind === 'edge' ? hover.id : null;
    const ev = budget.edgeVerbs;
    let count = 0;
    for (const e of edges.values()) {
      if (!ctx.edgeShown(e)) continue;
      const own = selection.has(e.id) || hoverEdge === e.id;
      const onActive = active.has(e.from) || active.has(e.to);
      const show = own || (ev !== 'none' && VERBS_WITH_LABEL.has(e.verb) && onActive) || (ev === 'always' && (onActive || count < 40));
      if (!show) continue;
      const pts = ctx.edgeScreen(e), i = Math.floor(pts.length / 4) * 2;
      const q = { x: pts[i], y: pts[i + 1] };
      if (!(q.x >= 0 && q.x <= W && q.y >= 0 && q.y <= Hh)) continue;
      const i0 = Math.max(0, i - 2), i1 = Math.min(pts.length - 2, i + 2);
      const dx = pts[i1] - pts[i0], dy = pts[i1 + 1] - pts[i0 + 1];
      if (!own && !onActive) count++;
      let text = verbText(e.verb) + (isContested(e) ? ' · contested' : '');
      if (hoverEdge === e.id && e.because && (ev === 'always' || selection.has(e.id))) text += `: ${trunc(e.because, 70)}`;
      verbs.push({ key: e.id, text, x: q.x, y: q.y, dx, dy, hot: isContested(e), strong: own || onActive });
    }
  }

  // ---- axis ruler (years on a time axis, named stops on a stages axis) ------------------------
  const ticks = [];
  const method = methodOf(settings);
  if (method.axis.kind === 'stages') {
    for (const tk of axisTicks(settings, method)) {
      ticks.push({ key: `st:${method.id}:${tk.key}`, y: ctx.axisPx(tk.pos).y, label: tk.label });
    }
  } else {
    const { now: y0, horizon: y1 } = settings;
    for (let y = y0; y <= y1; y++) {
      const t = (y - y0) / Math.max(1, y1 - y0);
      const label = y === y0 ? 'Now' : (y % 5 === 0 || y === y1) ? String(y) : null;
      ticks.push({ key: y, y: ctx.axisPx(t).y, label });
    }
  }
  return { cands, verbs, ticks, brackets, pulse, obstacles: flatForm && !morphing ? ctx.obstacles() : [] };
}

function clusterNoun(cl, settings) {
  const types = Object.keys(cl.types || {});
  if (types.length === 1) {
    const info = typeInfo(types[0], settings);
    return (cl.count === 1 ? info.label : info.plural).toLowerCase();
  }
  return cl.count === 1 ? 'claim' : 'claims';
}

// screen x-interval the helix covers around time t (radius nearby plus the tube)
function helixSpan(t, ax, s) {
  const R = Math.max(RAD(t), RAD(Math.max(0, t - 0.05)), RAD(Math.min(1, t + 0.05))) + 30;
  return [ax - R * s, ax + R * s];
}

export function pickAt(ctx, x, y) {
  const { nodes, places, edges, vis } = ctx;
  const s = ctx.pxPerWorld() * ctx.markK();
  const flatForm = ctx.morph >= 0.5;
  let best = null;
  for (const id of vis) {
    const n = nodes.get(id), p = places.get(id);
    if (!n || (!p && !ctx.flat.get(id))) continue;
    const r = Math.max(5, (id === 'idea' ? 13 : p?.on ? 6 : nodeSize(n, p)) * s);
    const qs = [ctx.screenOf(id)];
    if (p?.on && id !== 'idea') qs.push(ctx.screenOfPort(id));
    for (const q of qs) {
      if (!q || q.alpha < 0.5) continue;
      const d = Math.hypot(q.x - x, q.y - y) - r;
      const back = !flatForm && q.front < -0.3 ? 6 : 0;
      if (d < 8 && (!best || d + back < best.score)) best = { kind: 'node', id, score: d + back };
    }
  }
  for (const cl of ctx.clusters) {
    const b = ctx.bubbleScreen(cl.id);
    if (!b || b.alpha < 0.5 || b.badge) continue;
    const d = Math.hypot(b.x - x, b.y - y) - b.r;
    if (d < 8 && (!best || d - 2 < best.score)) best = { kind: 'cluster', id: cl.id, score: d - 2 };
  }
  if (best) return { kind: best.kind, id: best.id };
  let bestE = null;
  for (const e of edges.values()) {
    if (!ctx.edgeShown(e)) continue;
    const pts = ctx.edgeScreen(e);
    for (let i = 2; i < pts.length; i += 2) {
      const d = segDist(x, y, pts[i - 2], pts[i - 1], pts[i], pts[i + 1]);
      if (d < 6 && (!bestE || d < bestE.d)) bestE = { id: e.id, d };
    }
  }
  return bestE ? { kind: 'edge', id: bestE.id } : null;
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const u = l2 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
  return Math.hypot(px - (ax + u * dx), py - (ay + u * dy));
}
