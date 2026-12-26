// Builds label, Detail card, cluster count, round bracket, axis note, verb label, and
// ruler tick data for each frame of Graph (2D) and Helix (3D) views, plus screen-space picking.

import { familyOf } from '../../shared/protocol.js';
import { methodOf, axisTicks, typeInfo } from '../../shared/methods/index.js';
import { nodeSize, nodeTag, labelPriority, verbText, VERBS_WITH_LABEL, isContested, isPreferred, isAnchorType } from './look.js';
import { cardModel } from './cards.js';
import { GRAPH } from './layout.js';
import { helixColumns } from './columns.js';

const trunc = (s, n) => (s && s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s || '');
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const LINE_CHARS = 42;
const MAX_CARDS = 60;

function accentOf(n) {
  if (isContested(n)) return 'hot';
  if (isPreferred(n)) return 'gold';
  if (n.type === 'assumption') return 'premise';
  if (familyOf(n.type) === 'context') return 'context';
  return '';
}

export function annotate(ctx) {
  const { nodes, edges, places, selection, hover, focusId, reduced, view, settings, clock, level, budget, vis, recent, insets } = ctx;
  const m = ctx.morph || 0;
  const morphing = m > 0.04 && m < 0.96;
  const helixForm = m >= 0.5;
  const s = view.zoom;
  const sm = s * ctx.markK();
  const cands = [];
  const hoverId = hover?.kind === 'node' ? hover.id : null;
  const hoverCl = hover?.kind === 'cluster' ? hover.id : null;

  const activeSet = new Set([...selection, hoverId, focusId].filter(Boolean));
  const near = new Set();
  for (const e of edges.values()) {
    if (activeSet.has(e.from)) near.add(e.to);
    if (activeSet.has(e.to)) near.add(e.from);
    if (selection.has(e.id)) { near.add(e.from); near.add(e.to); }
  }
  const hasFocus = activeSet.size > 0;

  const W = view.w, Hh = view.h;
  const free = { x0: insets.left, x1: W - insets.right, y0: insets.top, y1: Hh - insets.bottom };
  const cx = (free.x0 + free.x1) / 2, cy = (free.y0 + free.y1) / 2;
  const mode = budget.textMode;
  const closeUp = level === 'claims' || level === 'detail';

  // Helix at a distance: names stand in columns beside the strands, not on top of them.
  const columns = { [-1]: null, 1: null };
  if (helixForm && !morphing && !closeUp) {
    const ax = ctx.axisPx(0.5).x;
    const plan = helixColumns({ x0: free.x0, x1: free.x1, ruler: ctx.rulerPad(), pxPerUnit: ctx.pxPerUnit() });
    if (plan.left) columns[-1] = { x: ax - plan.reach, end: ax - plan.reach - plan.left, maxW: plan.left - 18 };
    if (plan.right) columns[1] = { x: ax + plan.reach, end: ax + plan.reach + plan.right, maxW: plan.right - 18 };
  }

  // ---- node labels and Detail cards ---------------------------------------------------------
  const pool = [];
  for (const id of vis) {
    const n = nodes.get(id), p = places.get(id);
    if (!n || !p) continue;
    const q = ctx.screenOf(id);
    if (!q || q.alpha < 0.6) continue;
    if (q.x < -40 || q.x > W + 40 || q.y < -40 || q.y > Hh + 40) continue;
    const base = labelPriority(n, p);
    let pri = base;
    const pinned = selection.has(id) || id === hoverId || id === focusId;
    const named = isContested(n) || isPreferred(n) || id === 'idea' || isAnchorType(n.type);
    if (selection.has(id)) pri = 100;
    else if (id === hoverId || id === focusId) pri = 95;
    else if (near.has(id)) pri = Math.max(pri, 45);
    if (recent.has(id)) pri = Math.max(pri, 30);
    if (morphing && pri < 95 && !named) continue;
    if (!reduced && clock() - (ctx.birth(id) ?? -1e9) < 120) continue;

    let back = false;
    if (helixForm && id !== 'idea' && !p.tray) {
      if (q.front < -0.15) {
        if (!closeUp && !columns[1] && !pinned && !isContested(n) && !isPreferred(n)) continue;
        back = !pinned;
        if (back) pri -= closeUp ? 24 : 12;
      }
    }
    pool.push({ id, n, p, q, pri, base, pinned, back });
  }

  const always = (c) => c.pinned || c.id === 'idea' || isAnchorType(c.n.type) || isContested(c.n) || isPreferred(c.n) || near.has(c.id);
  let chosen;
  const cap = budget.maxLabels;
  if (mode === 'none' || mode === 'short') {
    const fixed = pool.filter(always);
    const rest = mode === 'none' ? [] : pool.filter((c) => !always(c) && (c.base > 0 || recent.has(c.id)))
      .sort((a, b) => b.pri - a.pri || a.q.y - b.q.y);
    chosen = [...fixed, ...rest.slice(0, Math.max(0, cap - fixed.length))];
  } else chosen = pool;

  const cardIds = new Set();
  if (mode === 'card' && !morphing) {
    const maxCards = Math.min(MAX_CARDS, budget.maxLabels);
    const ranked = chosen
      .filter((c) => !c.back && c.q.x > free.x0 - 40 && c.q.x < free.x1 + 40 && c.q.y > free.y0 - 40 && c.q.y < free.y1 + 40)
      .map((c) => ({ c, score: (c.pri >= 95 ? -1e6 : 0) - c.base * 4 + Math.hypot(c.q.x - cx, c.q.y - cy) }))
      .sort((a, b) => a.score - b.score);
    for (const { c } of ranked.slice(0, maxCards)) cardIds.add(c.id);
  }

  const colW = Math.max(115, Math.min(240, GRAPH.NODE_W * s - 28));
  const narrow = free.x1 - free.x0 < 560;
  const ideaRoom = helixForm ? free.x1 - ctx.rulerPad() - ctx.axisPx(0).x - 40 : 240;
  for (const c of chosen) {
    const { id, n, p, q, pri, back } = c;
    const { tag, tone } = nodeTag(n, settings);
    const accent = accentOf(n);
    const isDimmed = hasFocus && !activeSet.has(id) && !near.has(id) && id !== 'idea' && !isContested(n) && !isPreferred(n);
    const r = (id === 'idea' ? 14 : nodeSize(n, p) + (isPreferred(n) ? 6 : 0)) * sm;
    const strong = (id === 'idea' || isAnchorType(n.type) || n.type === 'recommendation' || n.type === 'finding' || !!p.on || pri >= 95) && !back;

    let side, column = null, loose = false;
    if (helixForm && id !== 'idea' && !p.tray) {
      const ax = ctx.axisPx(clamp(p.t >= 0 ? p.t : 0.1, 0, 1)).x;
      side = q.x >= ax ? 1 : -1;
      if (columns[1] && !columns[-1]) side = 1; // one column names both halves
      else loose = Math.abs(q.x - ax) < 22;     // near the axis a name keeps the side it is on
      column = columns[side];
    } else {
      side = p.kind === 'scenario' ? 1 : (p.side < 0 ? -1 : 1);
    }

    if (cardIds.has(id)) {
      const alt = {
        key: id, kind: 'label', id, text: pri >= 95 ? n.text : trunc(n.text, LINE_CHARS),
        tag, tone, accent, strong, line: pri < 95, sel: selection.has(id), dimmed: isDimmed, back,
        maxW: colW, priority: pri, x: q.x, y: q.y, r, side, oneSide: false,
      };
      cands.push({
        key: 'card:' + id, kind: 'card', id, model: cardModel(id, ctx), sel: selection.has(id), back,
        priority: pri + 1, x: q.x, y: q.y, r, side, oneSide: false, focus: id === focusId, alt,
      });
      continue;
    }

    const line = (mode === 'line' || mode === 'card') && pri < 95 && id !== 'idea';
    // In a slim column a long name would take the place of two others.
    const maxChars = mode === 'card' ? LINE_CHARS : column && column.maxW < 150 && !near.has(id) ? 50 : budget.maxChars;
    const text = id === 'idea' ? trunc(n.text, 120) : pri >= 95 ? n.text : trunc(n.text, maxChars);
    let lineTag = line && mode !== 'card' && !(isContested(n) || isPreferred(n) || isAnchorType(n.type)) ? '' : tag;
    const inCard = !helixForm && p.kind === 'scenario' && p.w;
    const cardW = inCard ? p.w * s - 18 * s - r - 20 : 0;
    if (inCard && lineTag && lineTag.length * 7 > cardW && n.band) lineTag = n.band;

    cands.push({
      key: id, kind: 'label', id, text, tag: id === 'idea' ? '' : lineTag, tone, accent,
      strong, line, sel: selection.has(id), dimmed: isDimmed, back,
      maxW: inCard ? Math.max(104, cardW) : id === 'idea' ? clamp(ideaRoom, 116, 240) : column ? column.maxW : helixForm ? (narrow ? 128 : Math.max(colW, 170)) : colW,
      columns: column && !morphing ? columns : null, loose,
      small: !!inCard && cardW < 118,
      priority: inCard ? Math.max(pri, 92) : pri,
      x: q.x, y: q.y, r, side: inCard ? 1 : side,
      oneSide: !!inCard, topAlign: !!inCard, focus: id === focusId,
    });
  }

  // ---- clusters: count pills beside bubbles -------------------------------------------------
  const pulse = new Set();
  if (!morphing) {
    for (const cl of ctx.clusters) {
      const b = ctx.bubbleScreen(cl.id);
      if (!b || b.alpha < 0.5) continue;
      if (b.x < -10 || b.x > W + 10 || b.y < -10 || b.y > Hh + 10) continue;
      if (helixForm && b.front < -0.25) continue;
      const yrs = cl.years && cl.years.length === 2 && Number.isFinite(cl.years[0])
        ? (cl.years[0] === cl.years[1] ? ` · ${cl.years[0]}` : ` · ${cl.years[0]}–${cl.years[1]}`)
        : '';
      const hot = cl.id === hoverCl;
      cands.push({
        key: 'cl:' + cl.id, kind: 'count', cluster: cl.id, id: null,
        text: `+${cl.count}`, tag: hot ? `${clusterNoun(cl, settings)}${yrs}` : '',
        tone: cl.contested ? 'hot' : '',
        priority: hot ? 96 : 88, x: b.x, y: b.y, r: b.r, side: b.side,
        oneSide: !helixForm && nodes.get(cl.root)?.type === 'scenario',
      });
      if (ctx.pulsed(cl.id)) pulse.add('cl:' + cl.id);
    }
  }

  // ---- round marks along the left margin: where on the axis each round worked -----------------
  // The summary itself is in the chat; the mark carries it as a tooltip.
  let brackets = '';
  if (!morphing && !closeUp) {
    const lanes = [];
    for (const rd of ctx.rounds) {
      const a = ctx.axisPx(rd.t), a0 = ctx.axisPx(rd.t0), a1 = ctx.axisPx(rd.t1);
      if (a.y < 52 || a.y > Hh - 54) continue;
      // Rounds that worked on the same stretch get brackets side by side, not on top of each other.
      const from = Math.min(a0.y, a1.y) - 14, to = Math.max(a0.y, a1.y) + 14;
      let lane = lanes.findIndex((l) => l.every((o) => to < o.from || from > o.to));
      if (lane < 0) { lane = lanes.length; lanes.push([]); }
      lanes[lane].push({ from, to });
      if (lane > 2) continue;
      const bx = Math.max(12, free.x0 + 12) + lane * 11;
      cands.push({
        key: 'rd:' + rd.round, kind: 'round', round: `R${rd.round}`, text: rd.text,
        priority: 84, x: bx + 4, y: a.y - lane * 18, r: 0, side: 1, oneSide: true,
      });
      if (Math.abs(a1.y - a0.y) > 6) {
        brackets += `M${(bx + 5).toFixed(1)} ${a0.y.toFixed(1)}h-5V${a1.y.toFixed(1)}h5`;
      } else {
        brackets += `M${bx.toFixed(1)} ${a.y.toFixed(1)}h8`;
      }
    }
  }

  // ---- board axis notes and tray heading (2D board notes hidden in Helix) -------------------
  if (!helixForm && !morphing) {
    for (const nt of ctx.notes()) cands.push({ priority: 70, ...nt, kind: 'note', fixed: true, r: 0 });
  }

  // ---- verb labels along edges --------------------------------------------------------------
  const verbs = [];
  if (!morphing) {
    const hoverEdge = hover?.kind === 'edge' ? hover.id : null;
    const ev = budget.edgeVerbs;
    let count = 0;
    for (const e of edges.values()) {
      if (!ctx.edgeShown(e)) continue;
      const own = selection.has(e.id) || hoverEdge === e.id;
      const onActive = activeSet.has(e.from) || activeSet.has(e.to);
      const show = own || (ev !== 'none' && VERBS_WITH_LABEL.has(e.verb) && onActive) || (ev === 'always' && (onActive || count < 40));
      if (!show) continue;
      const pts = ctx.edgeScreen(e);
      if (pts.length < 4) continue;
      const i = Math.floor(pts.length / 4) * 2;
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

  // ---- right-edge axis ruler ----------------------------------------------------------------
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

  return { cands, verbs, ticks, brackets, pulse, obstacles: ctx.obstacles() };
}

function clusterNoun(cl, settings) {
  const types = Object.keys(cl.types || {});
  if (types.length === 1) {
    const info = typeInfo(types[0], settings);
    return (cl.count === 1 ? info.label : info.plural).toLowerCase();
  }
  return cl.count === 1 ? 'claim' : 'claims';
}

export function pickAt(ctx, x, y) {
  const { nodes, places, edges, vis } = ctx;
  const sm = ctx.view.zoom * ctx.markK();
  const helixForm = (ctx.morph || 0) >= 0.5;
  let best = null;
  for (const id of vis) {
    const n = nodes.get(id), p = places.get(id);
    if (!n || !p) continue;
    const r = Math.max(6, (id === 'idea' ? 14 : nodeSize(n, p)) * sm);
    const q = ctx.screenOf(id);
    if (!q || q.alpha < 0.5) continue;
    const d = Math.hypot(q.x - x, q.y - y) - r;
    const backPen = helixForm && q.front < -0.15 ? 8 : 0;
    if (d < 8 && (!best || d + backPen < best.score)) best = { kind: 'node', id, score: d + backPen };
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
      if (d < 7 && (!bestE || d < bestE.d)) bestE = { id: e.id, d };
    }
  }
  return bestE ? { kind: 'edge', id: bestE.id } : null;
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const u = l2 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
  return Math.hypot(px - (ax + u * dx), py - (ay + u * dy));
}
