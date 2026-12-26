// Layered top-to-bottom DAG layout along the time or stage axis.
// Pure (no DOM, no three), deterministic and incremental: arrivals only take free slots,
// so items people are already reading never shuffle.
//
// World units are CSS px at zoom = 1. y runs downward from Now/start (y = 0) to horizon/end (y = -H).
//   - The idea sits at (0, 0).
//   - Primary pillars (direct neighbours of the idea and cross-family bridges) have depth = 0.
//   - Deeper nodes sit at depth = parent.depth + 1 and align horizontally near their parents'
//     barycenter with deterministic sibling spread and symmetric collision avoidance.
//   - Scenarios form a 2x2 matrix board below -H when two uncertainties vary >= 2 scenarios;
//     otherwise they sit in a non-overlapping row ordered by plausibility band.
//   - Undated / unplaced orphans sit in a tray above Now on the top left.

import { familyOf, STRAND_OF_FAMILY, BANDS, DEFAULT_SETTINGS } from '../../shared/protocol.js';
import { methodOf, axisPos, axisTicks } from '../../shared/methods/index.js';

export const GRAPH = {
  H: 880,
  NODE_W: 210,
  NODE_H: 62,
  CELL_W: 220,
  CELL_H: 92,
  CELL_GAP: 16,
  BOARD_DY: 96,
  SCEN_W: 250,
  TRAY_X: -320,
  TRAY_Y0: 72,
  TRAY_GAP: 44,
};

const { H, NODE_W, NODE_H, CELL_W, CELL_H, CELL_GAP, BOARD_DY, SCEN_W, TRAY_X, TRAY_Y0, TRAY_GAP } = GRAPH;

const nz = (v) => v + 0; // avoid -0
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const isGhost = (n) => (n?.branch || 'main') !== 'main';
const strandOf = (n) => (n.id === 'idea' || n.type === 'idea' ? null : STRAND_OF_FAMILY[familyOf(n.type)] || 'future');
const bandIndex = (band) => { const i = BANDS.indexOf(band); return i < 0 ? 1 : i; };

// Stable FNV-1a hash in [0, 1)
function hash01(s, salt = 0) {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** Axis position t (0..1) -> world y (0 at top, -H at bottom). */
export const yOf = (t) => nz(-H * t);

/** Year -> axis position t. Non-idea present/past items sit in [0.09, 0.14] cleanly below idea. */
export function tOfYear(year, settings, id = '') {
  const { now, horizon } = settings;
  if (year <= now) return 0.09 + 0.05 * hash01(id, 7);
  return clamp((year - now) / Math.max(1, horizon - now), 0.09, 1);
}

/** Year -> world y on the time axis. */
export const yOfYear = (year, settings) => yOf((year - settings.now) / Math.max(1, settings.horizon - settings.now));

/** Node -> axis position t in [0, 1], or null if unplaced. */
export function tOfNode(node, settings) {
  if (!node) return null;
  if (node.id === 'idea' || node.type === 'idea') return 0;
  const m = methodOf(settings);
  if (m.axis.kind === 'stages') {
    const pos = axisPos(node, settings, m);
    if (pos == null) return null;
    if (pos <= 0) return 0.09 + 0.05 * hash01(node.id || '', 7);
    const stops = Math.max(2, (m.axis.stops || []).length);
    const jitter = (hash01(node.id || '', 13) - 0.5) * Math.min(0.05, 0.22 / (stops - 1));
    return clamp(pos + jitter, 0.09, 1);
  }
  return Number.isFinite(node.year) ? tOfYear(node.year, settings, node.id) : null;
}

/**
 * 2D edge curve as a Float32Array of xy pairs.
 *   isDag (top-down): smooth vertical cubic Bézier leaving downward and arriving downward.
 *   else (horizontal / feedback / upward): quadratic arc bowing outward away from x = 0.
 */
export function edgeCurve2D(A, B, isDag = B.y < A.y - 14, n = 20, out = new Float32Array(n * 2)) {
  const dx = B.x - A.x, dy = B.y - A.y;
  if (isDag && dy < -14) {
    const c1y = A.y + dy * 0.52;
    const c2y = A.y + dy * 0.48;
    for (let i = 0; i < n; i++) {
      const u = n > 1 ? i / (n - 1) : 0, v = 1 - u;
      const b0 = v * v * v, b1 = 3 * v * v * u, b2 = 3 * v * u * u, b3 = u * u * u;
      out[i * 2] = b0 * A.x + b1 * A.x + b2 * B.x + b3 * B.x;
      out[i * 2 + 1] = b0 * A.y + b1 * c1y + b2 * c2y + b3 * B.y;
    }
    return out;
  }
  const len = Math.max(1, Math.hypot(dx, dy));
  let nx = -dy / len, ny = dx / len;
  const midX = (A.x + B.x) / 2, midY = (A.y + B.y) / 2;
  const ox = Math.abs(midX) > 40 ? Math.sign(midX) : 0, oy = ox ? 0 : 1;
  if (nx * ox + ny * oy < 0) { nx = -nx; ny = -ny; }
  const bow = Math.min(180, 0.22 * len + 28);
  const cx = midX + nx * bow, cy = midY + ny * bow;
  for (let i = 0; i < n; i++) {
    const u = n > 1 ? i / (n - 1) : 0, v = 1 - u;
    out[i * 2] = v * v * A.x + 2 * v * u * cx + u * u * B.x;
    out[i * 2 + 1] = v * v * A.y + 2 * v * u * cy + u * u * B.y;
  }
  return out;
}

/** Rounded rectangle closed polyline of xy pairs (y grows upward in world space). */
export function rectPolyline(x, y, w, h, r = 6) {
  const pts = [];
  const arc = (cx, cy, a0) => {
    for (let k = 0; k <= 3; k++) {
      const a = a0 + (k / 3) * (Math.PI / 2);
      pts.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
    }
  };
  arc(x + w - r, y - r, 0);
  arc(x + r, y - r, Math.PI / 2);
  arc(x + r, y - h + r, Math.PI);
  arc(x + w - r, y - h + r, Math.PI * 1.5);
  pts.push(pts[0], pts[1]);
  return new Float32Array(pts);
}

export function createGraphLayout() {
  const cache = new Map();     // id -> cached Place (with .sig)
  const cellOf = new Map();    // scenario id -> board cell 0..3
  const rowSlot = new Map();   // scenario id -> { band, k }
  let boardKey = '';
  let lastKey = '';

  function compute(nodes, edges, settings) {
    const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
    const m = methodOf(s);
    const isStages = m.axis.kind === 'stages';
    const key = `${m.id}|${m.axis.stops?.length}|${s.now}|${s.horizon}`;
    if (key !== lastKey) {
      cache.clear();
      cellOf.clear();
      rowSlot.clear();
      boardKey = '';
      lastKey = key;
    }

    const byId = new Map(nodes.map((n) => [n.id, n]));
    const live = edges.filter((e) => byId.has(e.from) && byId.has(e.to) && e.from !== e.to);
    const nbr = new Map(nodes.map((n) => [n.id, []]));
    const outgoing = new Map(nodes.map((n) => [n.id, []]));
    const incoming = new Map(nodes.map((n) => [n.id, []]));
    for (const e of live) {
      nbr.get(e.from).push(e.to);
      nbr.get(e.to).push(e.from);
      outgoing.get(e.from).push(e.to);
      incoming.get(e.to).push(e.from);
    }
    const strand = new Map(nodes.map((n) => [n.id, strandOf(n)]));

    // 1. Primary pillars ("on"): neighbours of idea, or linking out to a pillar of the other family.
    //    Scenarios and comparison items are never pillars (preserves zoom.js fold() invariants).
    const on = new Set(byId.has('idea') ? ['idea'] : []);
    const eligible = (n) => n.id !== 'idea' && n.type !== 'scenario' && !isGhost(n);
    for (let changed = true; changed;) {
      changed = false;
      for (const n of nodes) {
        if (on.has(n.id) || !eligible(n)) continue;
        const st = strand.get(n.id);
        const ok = (byId.has('idea') && nbr.get(n.id).includes('idea'))
          || outgoing.get(n.id).some((other) => other !== 'idea' && on.has(other) && strand.get(other) !== st);
        if (ok) { on.add(n.id); changed = true; }
      }
    }

    // 2. BFS order from idea so parents come before children.
    const order = [], seen = new Set();
    const visit = (start) => {
      const q = [start];
      seen.add(start);
      while (q.length) {
        const u = q.shift();
        order.push(u);
        for (const v of nbr.get(u)) if (!seen.has(v)) { seen.add(v); q.push(v); }
      }
    };
    if (byId.has('idea')) visit('idea');
    for (const n of nodes) if (!seen.has(n.id)) visit(n.id);

    // Main items first, comparison items (and children hanging off them) deferred so they sit next to counterparts.
    const orderSet = new Set();
    const deferred = new Set();
    for (const id of order) {
      const n = byId.get(id);
      if (id === 'idea') continue;
      if (isGhost(n)) deferred.add(id);
      else {
        const p = incoming.get(id).find((x) => orderSet.has(x)) || nbr.get(id).find((x) => orderSet.has(x));
        if (p && deferred.has(p)) deferred.add(id);
      }
      orderSet.add(id);
    }
    const seq = [
      ...order.filter((id) => !deferred.has(id)),
      ...order.filter((id) => deferred.has(id)),
    ];

    const places = new Map();
    const horizonY = yOf(1);

    // Idea at (0, 0).
    if (byId.has('idea')) {
      places.set('idea', {
        id: 'idea', kind: 'idea', x: 0, y: 0, t: 0, side: 0, depth: 0,
        parentId: null, on: true, strand: null, scenario: false,
        year: isStages ? null : s.now, stage: isStages ? 0 : null, node: byId.get('idea'),
      });
    }

    // 3. Scenarios on the 2x2 board (or band row) below horizon.
    const board = placeScenarios(nodes, byId, live, places, horizonY, s, isStages);

    // 4. Identify undated/unplaced orphans (tray) vs graph-placed items.
    //    First compute parentId in BFS order so nodes attached to a placed parent inherit its time.
    const parentIdOf = new Map();
    const hasLink = (id) => nbr.get(id).length > 0;
    const isPlacedOwn = (n) => {
      if (isStages) return Number.isInteger(n.stage);
      return Number.isFinite(n.year);
    };
    const placedSoFar = new Set(places.keys());
    const tray = [];
    const mainSeq = [];
    for (const id of seq) {
      if (places.has(id)) continue;
      const n = byId.get(id);
      const pid = incoming.get(id).find((x) => placedSoFar.has(x))
        || nbr.get(id).find((x) => placedSoFar.has(x))
        || null;
      if (!isPlacedOwn(n) && !pid) {
        if (!hasLink(id) || !placedSoFar.size) { tray.push(id); continue; }
        tray.push(id);
        continue;
      }
      parentIdOf.set(id, pid);
      placedSoFar.add(id);
      mainSeq.push(id);
    }

    // Tray items: fixed column above Now at top left.
    tray.forEach((id, i) => {
      const n = byId.get(id);
      places.set(id, {
        id, kind: 'tray', x: TRAY_X, y: TRAY_Y0 + i * TRAY_GAP, t: -1,
        side: -1, depth: 1, parentId: null, on: false, strand: strand.get(id),
        scenario: false, tray: true, lane: i, node: n,
      });
    });

    // 5. Spatial occupancy grid (bucketed by y) pre-seeded with cached still-present places.
    const occ = new Map();
    const bucket = (y) => Math.floor(y / NODE_H);
    const addOcc = (p) => {
      const k = bucket(p.y);
      let a = occ.get(k);
      if (!a) occ.set(k, (a = []));
      a.push(p);
    };
    const dropOcc = (p) => {
      const a = occ.get(bucket(p.y));
      if (a) { const i = a.indexOf(p); if (i >= 0) a.splice(i, 1); }
    };
    const collides = (x, y, self) => {
      const k = bucket(y);
      for (let kk = k - 1; kk <= k + 1; kk++) {
        const a = occ.get(kk);
        if (!a) continue;
        for (const o of a) {
          if (o === self) continue;
          if (Math.abs(o.x - x) < NODE_W - 0.5 && Math.abs(o.y - y) < NODE_H - 0.5) return true;
        }
      }
      return false;
    };

    // Reserve idea and cached main-seq items so arrivals never steal an existing item's slot.
    if (places.has('idea')) addOcc(places.get('idea'));
    const liveMain = new Set(mainSeq);
    for (const id of mainSeq) {
      const c = cache.get(id);
      if (c) addOcc(c);
    }

    // Track horizontal sibling slot counts per parent and pillar counts per side.
    let groundIdx = 0, futureIdx = 0;
    const siblingCount = new Map();
    for (const id of mainSeq) {
      const c = cache.get(id);
      if (!c) continue;
      if (c.on) {
        if (c.strand === 'ground') groundIdx++;
        else futureIdx++;
      }
      if (c.parentId) siblingCount.set(c.parentId, (siblingCount.get(c.parentId) || 0) + 1);
    }

    for (const id of mainSeq) {
      const n = byId.get(id);
      const pid = parentIdOf.get(id) || null;
      const P = pid ? places.get(pid) : null;
      const isOn = on.has(id);
      const st = strand.get(id);
      const ghost = isGhost(n);
      const year = !isStages && Number.isFinite(n.year) ? n.year : null;
      const stage = isStages && Number.isInteger(n.stage) ? n.stage : null;
      const twin = ghost && P && !isGhost(byId.get(pid)) ? counterpart(id, pid, byId, live, places) : null;
      const sig = [m.id, isOn ? 1 : 0, st, isStages ? stage : year, n.type, n.branch || 'main', pid || '', twin || ''].join('|');

      let c = cache.get(id);
      if (!c || c.sig !== sig) {
        if (c) dropOcc(c);
        const ownT = tOfNode(n, s);
        const t = twin && places.has(twin)
          ? places.get(twin).t
          : ownT != null
            ? ownT
            : clamp((P?.t ?? 0.09) + 0.045, 0.09, 1);
        const y = nz(yOf(t));
        const depth = isOn ? 0 : P ? (P.on || P.id === 'idea' ? 1 : P.depth + 1) : 1;

        // Compute ideal target x.
        let targetX = 0;
        let forceRight = false;
        if (twin && places.has(twin)) {
          targetX = places.get(twin).x + NODE_W;
          forceRight = true;
        } else if (isOn) {
          if (st === 'ground') {
            targetX = -140 - groundIdx * 220;
            groundIdx++;
          } else {
            targetX = futureIdx === 0 ? 0 : (futureIdx % 2 ? 1 : -1) * Math.ceil(futureIdx / 2) * 220;
            if (targetX < 0) targetX = 220 * futureIdx;
            futureIdx++;
          }
        } else {
          // Barycenter of already-placed incoming parents (Sugiyama-style).
          const pXs = incoming.get(id).map((x) => places.get(x)?.x).filter(Number.isFinite);
          const base = pXs.length
            ? pXs.reduce((a, b) => a + b, 0) / pXs.length
            : (P ? P.x : (st === 'ground' ? -220 : 220));
          const k = pid ? (siblingCount.get(pid) || 0) : 0;
          if (pid) siblingCount.set(pid, k + 1);
          const spread = k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 110;
          targetX = base + spread;
        }

        // Resolve collisions deterministically by finding the closest gap to targetX.
        const intervals = [];
        const bk = bucket(y);
        for (let kk = bk - 1; kk <= bk + 1; kk++) {
          const a = occ.get(kk);
          if (!a) continue;
          for (const o of a) {
            if (o === c) continue;
            if (Math.abs(o.y - y) < NODE_H - 0.5) {
              intervals.push([o.x - (NODE_W - 0.5), o.x + (NODE_W - 0.5)]);
            }
          }
        }
        let x = targetX;
        if (intervals.length) {
          intervals.sort((a, b) => a[0] - b[0]);
          const merged = [intervals[0].slice()];
          for (let i = 1; i < intervals.length; i++) {
            const last = merged[merged.length - 1];
            if (intervals[i][0] <= last[1]) last[1] = Math.max(last[1], intervals[i][1]);
            else merged.push(intervals[i].slice());
          }
          const hit = merged.find(([lo, hi]) => x > lo && x < hi);
          if (hit) {
            if (forceRight) {
              x = hit[1] + 0.5;
            } else {
              const dl = Math.abs(x - (hit[0] - 0.5));
              const dr = Math.abs(hit[1] + 0.5 - x);
              x = dl <= dr ? hit[0] - 0.5 : hit[1] + 0.5;
            }
          }
        }

        c = {
          id, kind: isOn ? 'pillar' : 'node', x: nz(x), y, t,
          side: x < -20 ? -1 : x > 20 ? 1 : 0,
          depth, parentId: pid, on: isOn, strand: st, scenario: false,
          year, stage, sig,
          ...(ghost ? { ghost: true } : {}),
          ...(twin ? { replaces: twin } : {}),
        };
        cache.set(id, c);
        addOcc(c);
      }

      const { sig: _sig, ...out } = c;
      out.node = n;
      places.set(id, out);
    }

    for (const id of cache.keys()) if (!liveMain.has(id)) cache.delete(id);

    // 6. Axis rows (years or stage stops).
    const rows = [];
    if (isStages) {
      for (const tick of axisTicks(s, m)) {
        rows.push({ stage: tick.key, label: tick.label, t: tick.pos, y: nz(yOf(tick.pos)), major: true });
      }
    } else {
      for (let year = s.now; year <= s.horizon; year++) {
        rows.push({ year, y: nz(yOfYear(year, s)), major: year === s.now || year === s.horizon || year % 5 === 0 });
      }
    }

    const bounds = boundsOf(places, board, tray.length, horizonY);
    const trayTop = TRAY_Y0 + (tray.length - 1) * TRAY_GAP + 44;
    const trayBottom = TRAY_Y0 - 24;
    const trayBox = tray.length
      ? { x: TRAY_X + 70, y: (trayTop + trayBottom) / 2, w: NODE_W + 20, h: trayTop - trayBottom }
      : null;

    return { places, rows, board, bounds, tray, trayBox };
  }

  function placeScenarios(nodes, byId, live, places, horizonY, settings, isStages) {
    const scen = nodes.filter((n) => n.type === 'scenario' && !places.has(n.id)).map((n) => n.id);
    const scenSet = new Set(scen);
    const variedBy = new Map(), firstEdge = new Map();
    live.forEach((e, i) => {
      if (e.verb !== 'varies' || byId.get(e.to)?.type !== 'scenario') return;
      if (!firstEdge.has(e.from)) firstEdge.set(e.from, i);
      if (!variedBy.has(e.to)) variedBy.set(e.to, []);
      if (!variedBy.get(e.to).includes(e.from)) variedBy.get(e.to).push(e.from);
    });
    const pairs = new Map();
    for (const id of scen) {
      const us = (variedBy.get(id) || []).slice().sort((a, b) => firstEdge.get(a) - firstEdge.get(b));
      for (let i = 0; i < us.length; i++) for (let j = i + 1; j < us.length; j++) {
        const k = us[i] + '|' + us[j];
        pairs.set(k, (pairs.get(k) || 0) + 1);
      }
    }
    const rank = (k) => { const [a, b] = k.split('|'); return firstEdge.get(a) * 1e6 + firstEdge.get(b); };
    let best = null, bestN = 0;
    for (const [k, c] of pairs) {
      if (c < 2) continue;
      const better = !best || c > bestN || (c === bestN && best !== boardKey && (k === boardKey || rank(k) < rank(best)));
      if (better) { best = k; bestN = c; }
    }
    if (best !== boardKey) { cellOf.clear(); boardKey = best || ''; }

    const top = horizonY - BOARD_DY;
    const bw = 2 * CELL_W + CELL_GAP, bh = 2 * CELL_H + CELL_GAP;
    const cellRect = (i) => ({
      x: (i % 2 ? 1 : -1) * (CELL_W + CELL_GAP) / 2,
      y: top - CELL_H / 2 - Math.floor(i / 2) * (CELL_H + CELL_GAP),
      w: CELL_W, h: CELL_H,
    });

    const parentOfScen = (id) => {
      const inc = live.find((e) => e.to === id && byId.has(e.from));
      return inc ? inc.from : null;
    };

    let board = null;
    const onBoard = new Set();
    if (best) {
      const [u1, u2] = best.split('|');
      const members = scen.filter((id) => { const us = variedBy.get(id) || []; return us.includes(u1) && us.includes(u2); });
      const memberSet = new Set(members);
      for (const id of [...cellOf.keys()]) if (!memberSet.has(id)) cellOf.delete(id);
      const used = new Set(cellOf.values());
      for (const id of members) {
        if (cellOf.has(id)) continue;
        let i = 0; while (used.has(i)) i++;
        if (i > 3) continue;
        cellOf.set(id, i); used.add(i);
      }
      const cells = [];
      for (const id of members) {
        if (!cellOf.has(id)) continue;
        const i = cellOf.get(id), r = cellRect(i), n = byId.get(id);
        cells.push({ id, cell: i, ...r });
        onBoard.add(id);
        places.set(id, {
          id, kind: 'scenario', x: r.x, y: r.y, t: clamp(-r.y / H, 0.95, 1.5),
          side: r.x < 0 ? -1 : 1, depth: 1, lane: i, cell: i,
          parentId: parentOfScen(id), on: false, strand: 'future', scenario: true,
          year: !isStages && Number.isFinite(n.year) ? n.year : settings.horizon,
          stage: isStages && Number.isInteger(n.stage) ? n.stage : null,
          w: CELL_W, h: CELL_H, node: n,
        });
      }
      cells.sort((a, b) => a.cell - b.cell);
      const text = (u) => byId.get(u)?.text || '';
      board = {
        x: 0, y: top - bh / 2, w: bw, h: bh, cells,
        slots: [0, 1, 2, 3].map((i) => ({ cell: i, ...cellRect(i), id: cells.find((c) => c.cell === i)?.id || null })),
        axes: {
          u1: { id: u1, text: text(u1), x: 0, y: top + 28, anchor: 'top' },
          u2: { id: u2, text: text(u2), x: -bw / 2 - 18, y: top - bh / 2, anchor: 'left' },
        },
      };
    } else cellOf.clear();

    const rowTop = board ? board.y - board.h / 2 - 58 : top;
    const taken = new Set();
    for (const [id, sl] of rowSlot) {
      const n = byId.get(id);
      if (!n || onBoard.has(id) || !scenSet.has(id) || bandIndex(n.band) !== sl.band) rowSlot.delete(id);
      else taken.add(sl.band + ':' + sl.k);
    }
    for (const id of scen) {
      if (onBoard.has(id)) continue;
      const n = byId.get(id);
      const band = bandIndex(n.band);
      if (!rowSlot.has(id)) {
        let k = 0; while (taken.has(band + ':' + k)) k++;
        rowSlot.set(id, { band, k }); taken.add(band + ':' + k);
      }
      const { k } = rowSlot.get(id);
      const side = band === 0 ? 0 : k % 2 ? -1 : 1;
      const row = band === 0 ? k : Math.floor(k / 2);
      const x = side * band * SCEN_W;
      const y = rowTop - CELL_H / 2 - row * (CELL_H + CELL_GAP);
      places.set(id, {
        id, kind: 'scenario', x, y, t: clamp(-y / H, 0.95, 2),
        side, depth: 1, lane: k, band: BANDS[band],
        parentId: parentOfScen(id), on: false, strand: 'future', scenario: true,
        year: !isStages && Number.isFinite(n.year) ? n.year : settings.horizon,
        stage: isStages && Number.isInteger(n.stage) ? n.stage : null,
        w: CELL_W, h: CELL_H, node: n,
      });
    }
    return board;
  }

  return {
    compute,
    reset() { cache.clear(); cellOf.clear(); rowSlot.clear(); boardKey = ''; },
  };
}

function counterpart(id, pid, byId, edges, places) {
  const g = byId.get(id);
  const gy = places.get(pid)?.y ?? 0;
  let how = null;
  for (const e of edges) {
    if ((e.from === pid && e.to === id) || (e.to === pid && e.from === id)) {
      how = (e.from === pid ? '>' : '<') + e.verb;
      break;
    }
  }
  const grand = places.get(pid)?.parentId;
  let best = null, bestScore = Infinity;
  edges.forEach((e, i) => {
    if (isGhost(e) || (e.from !== pid && e.to !== pid)) return;
    const other = e.from === pid ? e.to : e.from;
    const o = byId.get(other), q = places.get(other);
    if (!o || other === id || other === 'idea' || other === grand || isGhost(o) || !q || q.kind === 'scenario') return;
    const score = (o.type === g.type ? 0 : 1e5)
      + ((e.from === pid ? '>' : '<') + e.verb === how ? 0 : 1e4)
      + Math.abs(q.y - gy) + i * 1e-3;
    if (score < bestScore) { bestScore = score; best = other; }
  });
  return best;
}

/** Bounds of a subset of a GraphLayout (for fitting what a folded zoom level shows). */
export function boundsFor(layout, ids) {
  const sub = new Map();
  let tray = 0;
  for (const id of ids) {
    const p = layout.places.get(id);
    if (p) { sub.set(id, p); if (p.tray) tray = Math.max(tray, (p.lane || 0) + 1); }
  }
  return boundsOf(sub, layout.board, tray, yOf(1));
}

function boundsOf(places, board, trayCount, horizonY) {
  let minX = -320, maxX = 320, minY = horizonY - 40, maxY = 56;
  const add = (x, y) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (const p of places.values()) {
    if (p.kind === 'scenario' && p.w) {
      add(p.x - p.w / 2, p.y + p.h / 2);
      add(p.x + p.w / 2, p.y - p.h / 2);
      continue;
    }
    add(p.x - NODE_W / 2 - 20, p.y + 32);
    add(p.x + NODE_W / 2 + 20, p.y - 32);
  }
  if (board) {
    add(board.x - board.w / 2 - 140, board.y + board.h / 2 + 44);
    add(board.x + board.w / 2 + 20, board.y - board.h / 2 - 20);
  }
  if (trayCount) {
    add(TRAY_X - 40, TRAY_Y0 + (trayCount - 1) * TRAY_GAP + 48);
  }
  return { minX, maxX, minY, maxY };
}
