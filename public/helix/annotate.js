// What goes into the label layer each frame (node labels, verb labels, year ruler), and
// picking: which node or edge is under the pointer. Read-only over the helix state (ctx).

import { RAD, AX, AZ, yOf, clamp } from './geometry.js';
import { nodeSize, nodeTag, labelPriority, verbText, VERBS_WITH_LABEL, isContested, isPreferred } from './look.js';

const tmp = {}, tmpAxis = {};

export function annotate(ctx) {
  const { nodes, edges, places, relNodes, selection, hover, focusId, reduced, view, settings, clock, toScreen, pxPerWorld, edgeShown, curveFor } = ctx;
  const axisAt = (t) => toScreen(AX(t), yOf(t), AZ(t), tmpAxis);
  const s = pxPerWorld();
  const cands = [];
  const hoverId = hover?.kind === 'node' ? hover.id : null;
  const near = new Set();
  for (const e of edges.values()) {
    if (selection.has(e.from)) near.add(e.to);
    if (selection.has(e.to)) near.add(e.from);
    if (selection.has(e.id)) { near.add(e.from); near.add(e.to); }
  }
  for (const [id, birth] of relNodes) {
    const n = nodes.get(id), p = places.get(id);
    if (!n || !p) continue;
    let pri = labelPriority(n, p);
    if (selection.has(id)) pri = 100; else if (id === hoverId || id === focusId) pri = 95; else if (near.has(id)) pri = Math.max(pri, 45);
    if (pri <= 0) continue;
    if (!reduced && clock() - birth < 120) continue; // let the mark start to appear first
    const q = toScreen(p.x, p.y, p.z, tmp);
    if (q.x < -20 || q.x > view.w + 20 || q.y < -20 || q.y > view.h + 20) continue;
    const ax = axisAt(p.t).x, R = RAD(p.t) * s;
    const rel = (q.z - (-AX(p.t) * Math.sin(view.rot) + AZ(p.t) * Math.cos(view.rot))) / Math.max(1, p.r);
    // hidden behind the helix: anchor at the back and inside the helix silhouette
    if (p.on ? rel < -0.5 : rel < -0.3 && Math.abs(q.x - ax) < R) continue;
    const side = q.x >= ax - 4 ? 1 : -1;
    const { tag, tone } = nodeTag(n);
    const span = helixSpan(p.t, ax, s);
    const r = (id === 'idea' ? 13 : p.on ? 6 : nodeSize(n, p) + (isPreferred(n) ? 7 : 0)) * s;
    cands.push({
      key: id, id, text: n.text, tag: id === 'idea' ? '' : tag, tone, strong: id === 'idea' || n.type === 'scenario' || p.on || pri >= 95,
      priority: pri, x: q.x, y: q.y, r, side, focus: id === focusId,
      leaderX: p.on && id !== 'idea' ? (side > 0 ? span[1] : span[0]) + side * 22 : null,
      avoid: id === 'idea' ? null : span,   // keep text off the helix
    });
  }
  // verb labels: rests on / evidence for when an end is selected or hovered; any verb on the edge itself
  const verbs = [];
  const active = new Set([...selection, hoverId, focusId].filter(Boolean));
  const hoverEdge = hover?.kind === 'edge' ? hover.id : null;
  for (const e of edges.values()) {
    if (!edgeShown(e)) continue;
    const own = selection.has(e.id) || hoverEdge === e.id;
    if (!own && !(VERBS_WITH_LABEL.has(e.verb) && (active.has(e.from) || active.has(e.to)))) continue;
    const pts = curveFor(e), mid = Math.floor(pts.length / 6) * 3;
    const q = toScreen(pts[mid], pts[mid + 1], pts[mid + 2], tmp);
    verbs.push({ key: e.id, text: verbText(e.verb) + (isContested(e) ? ' · contested' : ''), x: q.x, y: q.y, hot: isContested(e) });
  }
  // year ruler
  const ticks = [];
  const { now: y0, horizon: y1 } = settings;
  for (let y = y0; y <= y1; y++) {
    const t = (y - y0) / Math.max(1, y1 - y0);
    const label = y === y0 ? 'Now' : (y % 5 === 0 || y === y1) ? String(y) : null;
    ticks.push({ key: y, y: axisAt(t).y, label });
  }
  return { cands, verbs, ticks };
}
// screen x-interval the helix covers around time t (radius nearby plus the tube)
function helixSpan(t, ax, s) {
  const R = Math.max(RAD(t), RAD(Math.max(0, t - 0.05)), RAD(Math.min(1, t + 0.05))) + 30;
  return [ax - R * s, ax + R * s];
}

export function pickAt(ctx, x, y) {
  const { nodes, edges, places, relNodes, toScreen, pxPerWorld, edgeShown, curveFor } = ctx;
  const s = pxPerWorld();
  let best = null;
  for (const id of relNodes.keys()) {
    const p = places.get(id), n = nodes.get(id);
    if (!p || !n) continue;
    const r = (id === 'idea' ? 13 : p.on ? 6 : nodeSize(n, p)) * s;
    for (const at of p.port ? [p, p.port] : [p]) {
      const q = toScreen(at.x, at.y, at.z, tmp);
      const d = Math.hypot(q.x - x, q.y - y) - r;
      const back = (q.z < -40 ? 6 : 0);
      if (d < 8 && (!best || d + back < best.score)) best = { kind: 'node', id, score: d + back };
    }
  }
  if (best) return { kind: best.kind, id: best.id };
  let bestE = null;
  for (const e of edges.values()) {
    if (!edgeShown(e)) continue;
    const pts = curveFor(e);
    let px = null, py = null;
    for (let i = 0; i < pts.length; i += 3) {
      const q = toScreen(pts[i], pts[i + 1], pts[i + 2], tmp);
      if (px !== null) {
        const d = segDist(x, y, px, py, q.x, q.y);
        if (d < 6 && (!bestE || d < bestE.d)) bestE = { id: e.id, d };
      }
      px = q.x; py = q.y;
    }
  }
  return bestE ? { kind: 'edge', id: bestE.id } : null;
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const u = l2 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
  return Math.hypot(px - (ax + u * dx), py - (ay + u * dy));
}
