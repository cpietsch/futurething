// Builds label, Detail card, group count, axis note, verb label, and ruler tick data for each
// frame of Graph (2D) and Helix (3D) views, plus screen-space picking.

import { BAND_LABEL, familyOf } from '../../shared/protocol.js';
import { methodOf, axisTicks, typeInfo } from '../../shared/methods/index.js';
import { nodeSize, nodeTag, labelPriority, verbText, VERBS_WITH_LABEL, isContested, isPreferred, isAnchorType, isAnswerType } from './look.js';
import { cardModel } from './cards.js';
import { GRAPH } from './layout.js';
import { truncate } from '../ui/dom.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const LINE_CHARS = 42;
const QUESTION_CHARS = 160;
const MAX_CARDS = 60;

function accentOf(n) {
  if (isContested(n)) return 'hot';
  if (isPreferred(n)) return 'gold';
  if (n.type === 'assumption') return 'premise';
  if (familyOf(n.type) === 'context') return 'context';
  return '';
}

/** Three sizes say what matters: the question, then the options or scenarios and the answer, then the rest. */
function nameSize(n, slim) {
  if (n.type === 'idea') return slim ? 19 : 20;
  return isAnchorType(n.type) || isAnswerType(n.type) ? (slim ? 16 : 17) : 15;
}

export function annotate(ctx) {
  const { nodes, edges, places, selection, hover, focusId, spot, reduced, view, settings, clock, level, budget, vis, recent, insets } = ctx;
  const m = ctx.morph || 0;
  const morphing = m > 0.04 && m < 0.96;
  const helixForm = m >= 0.5;
  const s = view.zoom;
  const sm = s * ctx.markK();
  const cands = [];
  const hoverId = hover?.kind === 'node' ? hover.id : null;

  const activeSet = new Set([...selection, hoverId, focusId].filter(Boolean));
  const near = new Set();
  const told = new Set(); // what the visitor asked about: the neighbours of a picked item, or an unfolded group
  for (const e of edges.values()) {
    if (activeSet.has(e.from)) near.add(e.to);
    if (activeSet.has(e.to)) near.add(e.from);
    if (selection.has(e.id)) { near.add(e.from); near.add(e.to); }
    if (selection.has(e.id) || selection.has(e.from) || selection.has(e.to)) { told.add(e.from); told.add(e.to); }
  }
  if (spot) for (const id of [spot.root, ...spot.members]) { near.add(id); told.add(id); }
  const hasFocus = activeSet.size > 0 || !!spot;

  const W = view.w, Hh = view.h;
  const free = { x0: insets.left, x1: W - insets.right, y0: insets.top, y1: Hh - insets.bottom };
  const cx = (free.x0 + free.x1) / 2, cy = (free.y0 + free.y1) / 2;
  const closeUp = level === 'claims' || level === 'detail';
  const slim = ctx.isSlim();
  // Names of the helix stand in columns beside the strands, not on top of them.
  const columns = { [-1]: null, 1: null };
  if (helixForm && !morphing) {
    const ax = ctx.axisPx(0.5).x, { reach, left, right } = ctx.stance();
    // One column carries every name: it may stand further from its markers than one of two.
    const maxShift = left ? 170 : 260;
    if (left) columns[-1] = { x: ax - reach, end: ax - reach - left, maxW: left - 18, maxShift, limit: free.x0 + 4 };
    if (right) columns[1] = { x: ax + reach, end: ax + reach + right, maxW: right - (slim ? 14 : 18), maxShift, limit: free.x1 - ctx.rulerPad() - 4 };
  }

  const oneColumn = !!columns[1] && !columns[-1];
  const mode = columns[1] ? 'short' : budget.textMode; // where names stand in columns there is no room for cards

  // ---- node labels and Detail cards ---------------------------------------------------------
  const pool = [];
  for (const id of vis) {
    const n = nodes.get(id), p = places.get(id);
    if (!n || !p) continue;
    const q = ctx.screenOf(id);
    if (!q || q.alpha < 0.6) continue;
    if (q.x < -40 || q.x > W + 40 || q.y < -40 || q.y > Hh + 40) continue;
    const base = p.tray && helixForm && !oneColumn ? 50 : labelPriority(n, p);
    let pri = base;
    const pinned = selection.has(id) || id === hoverId || id === focusId;
    const named = isContested(n) || isPreferred(n) || id === 'idea' || isAnchorType(n.type);
    if (selection.has(id)) pri = 100;
    else if (id === hoverId || id === focusId) pri = 95;
    else if (told.has(id)) pri = Math.max(pri, id === spot?.root ? 92 : 88);
    else if (near.has(id)) pri = Math.max(pri, 45);
    if (recent.has(id)) pri = Math.max(pri, 30);
    if (morphing && pri < 95 && !named) continue;
    if (!reduced && clock() - (ctx.birth(id) ?? -1e9) < 120) continue;

    let back = false;
    if (helixForm && id !== 'idea' && !p.tray) {
      if (q.front < -0.15) {
        if (!closeUp && !columns[1] && !pinned && !isContested(n) && !isPreferred(n)) continue;
        back = !pinned && !told.has(id) && base < 56; // what the map turns on is named in full strength from any side
        if (back) pri -= closeUp ? 24 : 12;
      }
    }
    pool.push({ id, n, p, q, pri, base, pinned, back });
  }

  const always = (c) => c.pinned || c.id === 'idea' || isAnchorType(c.n.type) || isContested(c.n) || isPreferred(c.n) || near.has(c.id);
  let chosen;
  const cap = budget.maxLabels;
  if (mode !== 'card') {
    const fixed = pool.filter(always);
    const rest = pool.filter((c) => !always(c) && (c.base > 0 || recent.has(c.id)))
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

  const more = new Map(ctx.clusters.map((cl) => [cl.root, groupPill(cl, false, settings)]));
  if (ctx.openGroup) more.set(ctx.openGroup.root, groupPill(ctx.openGroup, true, settings));
  const colW = Math.max(132, Math.min(240, GRAPH.NODE_W * s - 28));
  for (const c of chosen) {
    const { id, n, p, q, pri, back } = c;
    let { tag, tone } = nodeTag(n, settings);
    if (p.tray && helixForm) tag += ` · ${ctx.undatedWord()}`; // the graph has a labelled tray for these
    const accent = accentOf(n);
    const isDimmed = hasFocus && !activeSet.has(id) && !near.has(id) && id !== 'idea' && !isContested(n) && !isPreferred(n);
    const r = (id === 'idea' ? 14 : nodeSize(n, p) + (isPreferred(n) ? 6 : 0)) * sm;
    const strong = (id === 'idea' || isAnchorType(n.type) || isAnswerType(n.type) || !!p.on || pri >= 95) && !back;

    const cell = helixForm ? 0 : ctx.cellOf(id); // the width of its place in an unfolded group
    let side, column = null, central = false;
    if (helixForm && id !== 'idea') {
      const ax = ctx.axisPx(clamp(p.t >= 0 ? p.t : 0.1, 0, 1)).x;
      side = q.x >= ax ? 1 : -1;
      if (oneColumn) side = 1; // it names both halves
      else central = Math.abs(q.x - ax) < ctx.stance().reach * 0.6; // near the axis a name keeps the side it is on, or takes the free one
      column = p.tray && oneColumn ? null : columns[side]; // the question stands between it and the names
    } else if (cell) side = 1;
    else {
      side = p.kind === 'scenario' ? 1 : (p.side < 0 ? -1 : 1);
    }

    if (cardIds.has(id)) {
      const alt = {
        key: id, kind: 'label', id, text: pri >= 95 ? n.text : truncate(n.text, LINE_CHARS), size: 15,
        tag, tone, accent, strong, line: pri < 95, sel: selection.has(id), dimmed: isDimmed, back,
        maxW: colW, priority: pri, x: q.x, y: q.y, r, side, oneSide: false,
      };
      cands.push({
        key: 'card:' + id, kind: 'card', id, model: cardModel(id, ctx), sel: selection.has(id), back,
        priority: pri + 1, x: q.x, y: q.y, r, side, oneSide: false, focus: id === focusId, alt,
      });
      continue;
    }

    const line = mode === 'card' && pri < 95 && id !== 'idea';
    const text = id === 'idea' ? truncate(n.text, QUESTION_CHARS) : pri >= 95 ? n.text : truncate(n.text, line ? LINE_CHARS : budget.maxChars);
    // A mark that stands inside the column has its name further out, in what room is left there. Only three
    // widths, so that a turning helix does not have its names measured again on every frame.
    const left = column && side * (q.x - column.x) > -r ? Math.abs(column.limit - q.x) - r - 26 : Infinity;
    const colRoom = column && (left >= column.maxW ? column.maxW : left >= 160 ? Math.min(160, column.maxW) : 110);
    const inCard = !helixForm && p.kind === 'scenario' && p.w;
    const cardW = inCard ? p.w * s - 18 * s - r - 14 : 0;
    const small = !!inCard && cardW < 124;
    if (inCard && tag.length * 7 > cardW && n.band) tag = BAND_LABEL[n.band] || n.band;
    const low = !!inCard && p.h * s < 52; // such a box has room for the name only
    if (low) tag = '';
    const room = inCard ? 0 : cell ? cell - 52 : column ? Math.abs(column.end - column.x) - 8 : 0;
    while (room && tag.length * 7.3 + (more.has(id) ? 34 : 0) > room && tag.includes(' · ')) tag = tag.slice(0, tag.lastIndexOf(' · '));

    cands.push({
      key: id, kind: 'label', id, text, tag: id === 'idea' ? '' : tag, tone, accent, more: low ? null : more.get(id),
      strong, line, sel: selection.has(id), dimmed: isDimmed, back,
      size: small ? 12.5 : nameSize(n, slim),
      maxW: inCard ? Math.max(84, small ? cardW + 1 : cardW) : id === 'idea' ? clamp(free.x1 - ctx.rulerPad() - q.x - 52, 116, slim ? 250 : 280) : column ? colRoom : cell ? cell - 52 : helixForm ? Math.max(colW, 170) : colW,
      columns: column ? columns : null, small, must: isAnchorType(n.type) || isAnswerType(n.type), central,
      priority: inCard ? Math.max(pri, 92) : pri,
      x: q.x, y: q.y, r, side: inCard ? 1 : side,
      oneSide: !!inCard || cell > 0, above: !helixForm && id === spot?.root, topAlign: !!inCard, focus: id === focusId,
    });
  }

  // ---- groups: the count stands in the name of the item they hang from, or beside its marker ---
  const pulse = new Set();
  if (!morphing) {
    for (const [root, pill] of more) {
      const n = nodes.get(root), p = places.get(root), q = n && p && ctx.screenOf(root);
      if (!q || q.alpha < 0.5) continue;
      if (ctx.pulsed(pill.id)) pulse.add(root).add('cl:' + pill.id);
      if (q.x < -10 || q.x > W + 10 || q.y < -10 || q.y > Hh + 10) continue;
      cands.push({
        key: 'cl:' + pill.id, kind: 'count', cluster: pill.id, id: null, root, ...pill,
        priority: 20, x: q.x, y: q.y, r: nodeSize(n, p) * sm, side: q.x >= ctx.axisPx(0.5).x ? 1 : -1,
      });
    }
  }

  // ---- a mark above the first year or stage says why it stands there, unless its name does -------
  if (helixForm && !morphing) {
    for (const id of vis) {
      if (!places.get(id)?.tray) continue;
      const q = ctx.screenOf(id);
      if (q) cands.push({ key: 'tr:' + id, kind: 'note', root: id, text: ctx.undatedWord(), cls: 'word', priority: 20, x: q.x, y: q.y, r: 1, side: 1 });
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
      if (hoverEdge === e.id && e.because && (ev === 'always' || selection.has(e.id))) text += `: ${truncate(e.because, 70)}`;
      verbs.push({ key: e.id, text, x: q.x, y: q.y, dx, dy, hot: isContested(e), strong: own || onActive });
    }
  }

  // ---- right-edge axis ruler ----------------------------------------------------------------
  const ticks = [];
  const method = methodOf(settings);
  if (method.axis.kind === 'stages') {
    for (const tk of axisTicks(settings, method)) {
      ticks.push({ key: `st:${method.id}:${tk.key}`, y: ctx.axisPx(tk.pos).y, label: tk.label, upright: slim });
    }
  } else {
    const { now: y0, horizon: y1 } = settings;
    for (let y = y0; y <= y1; y++) {
      const t = (y - y0) / Math.max(1, y1 - y0);
      const label = y === y0 ? 'Now' : (y % 5 === 0 || y === y1) ? String(y) : null;
      ticks.push({ key: y, y: ctx.axisPx(t).y, label });
    }
  }

  return { cands, verbs, ticks, pulse, obstacles: ctx.obstacles() };
}

/** The count of a group: "+9" to show its items, "\u22129" to fold them again. The tooltip says what they are. */
function groupPill(cl, open, settings) {
  const kinds = Object.entries(cl.types).sort((a, b) => b[1] - a[1]).map(([type, n]) => {
    const info = typeInfo(type, settings);
    return `${n} ${(n === 1 ? info.label : info.plural).toLowerCase()}`;
  });
  return {
    id: cl.id, text: `${open ? '\u2212' : '+'}${cl.count}`, hot: cl.contested > 0 && !open,
    title: `${open ? 'Hide' : 'Show'} ${cl.count} more: ${kinds.join(', ')}`,
  };
}

/** What is under a point: the nearest symbol within reach, then a link. A finger reaches further than a mouse. */
export function pickAt(ctx, x, y, touch = false) {
  const { nodes, places, edges, vis } = ctx;
  const sm = ctx.view.zoom * ctx.markK();
  const helixForm = (ctx.morph || 0) >= 0.5;
  const reach = touch ? 22 : 8;
  let best = null;
  for (const id of vis) {
    const n = nodes.get(id), p = places.get(id);
    if (!n || !p) continue;
    const r = Math.max(6, (id === 'idea' ? 14 : nodeSize(n, p)) * sm);
    const q = ctx.screenOf(id);
    if (!q || q.alpha < 0.5) continue;
    const d = Math.hypot(q.x - x, q.y - y) - r;
    const score = d + (helixForm && q.front < -0.15 ? 8 : 0);
    if (d < reach && (!best || score < best.score)) best = { id, score };
  }
  if (best) return { kind: 'node', id: best.id };
  let bestE = null;
  for (const e of edges.values()) {
    if (!ctx.edgeShown(e)) continue;
    const pts = ctx.edgeScreen(e);
    for (let i = 2; i < pts.length; i += 2) {
      const d = segDist(x, y, pts[i - 2], pts[i - 1], pts[i], pts[i + 1]);
      if (d < (touch ? 12 : 7) && (!bestE || d < bestE.d)) bestE = { id: e.id, d };
    }
  }
  return bestE ? { kind: 'edge', id: bestE.id } : null;
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const u = l2 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
  return Math.hypot(px - (ax + u * dx), py - (ay + u * dy));
}
