// The tree view of the items: the helix untwisted into a flat map (the 2D form of the one map).
// Pure (no DOM, no three). World units are the helix's, so the renderer can morph every node,
// ring, rung and edge from its 3D place to its 2D place:
//   - y is exactly the helix place's y (time runs down, now = 0, horizon = -H), so switching
//     form is mostly a horizontal motion. Exceptions: scenarios move onto the scenario board
//     (or row) just below the horizon, undated items into the tray above Now.
//   - The two strands become two rails at x = -70 (ground) and +70 (future); the idea sits on
//     the axis at the top. Rails leave the idea the way the helix radius does (railX).
//   - Each strand claim's branch grows outward as a tidy tree: one column further out per
//     causal step (the helix layout's parent), lanes inside a column so nothing overlaps.
//     Ground-strand branches grow to the left, future-strand branches to the right (a branch
//     follows its root, as it follows its parent's angle on the helix).
//   - Comparison items take the free lane right next to the item they would replace.
// Incremental like helix/layout.js: a node keeps its col/lane while its inputs are unchanged
// and arrivals only take free lanes, so nothing people are reading shuffles. Deterministic.

import { familyOf, STRAND_OF_FAMILY, BANDS, DEFAULT_SETTINGS } from '../../shared/protocol.js';
import { methodOf, axisTicks } from '../../shared/methods/index.js';
import { yOf, ease, clamp } from '../helix/geometry.js';
import { createLayout } from '../helix/layout.js';

export const TREE = {
  RAIL_X: 70,       // the strands become rails this far either side of the centre
  RAIL_TAPER: 0.09, // rails split from the idea over the first 9% of time, as RAD(t) eases in
  COL_W: 190,       // one column further out per causal step; rail labels fit in the first gap
  LANE_W: 150,      // a lane holds a mark and its one-line label (~42 characters at Claims)
  GAP: 30,          // minimum vertical distance between two items closer than a lane apart
  CELL_W: 210, CELL_H: 92, CELL_GAP: 14, // scenario cards (board cells and the band row)
  BOARD_DY: 84,     // board top below the horizon: room for the first axis label
  SCEN_W: 240,      // band zones of the scenario row: probable on the centre line, then outwards
  TRAY_X: -260, TRAY_Y0: 56, TRAY_GAP: 30, // undated tray: a column above Now, top left
};
const { RAIL_X, RAIL_TAPER, COL_W, LANE_W, GAP, CELL_W, CELL_H, CELL_GAP, BOARD_DY, SCEN_W, TRAY_X, TRAY_Y0, TRAY_GAP } = TREE;

/** Unsigned x of a rail at time t (0 at the idea, RAIL_X from t = RAIL_TAPER on). */
export const railX = (t) => RAIL_X * ease(clamp(t / RAIL_TAPER, 0, 1));
/** y of a year row: Now at 0, the horizon at yOf(1); same mapping as the helix year rings. */
export const yOfYear = (year, settings) => yOf((year - settings.now) / Math.max(1, settings.horizon - settings.now));
/** x of a column slot. Columns start at 1 (the first ring off the strand). */
export const slotX = (side, col, lane) => side * (RAIL_X + COL_W * col + LANE_W * lane);

const nz = (v) => v + 0;  // no -0 (yOf(0) is -0): places compare equal to plain numbers
const isGhost = (n) => (n?.branch || 'main') !== 'main';
const strandSide = (n) => (STRAND_OF_FAMILY[familyOf(n?.type)] === 'ground' ? -1 : 1);
const helixParent = (h) => (h ? (h.parentId !== undefined ? h.parentId : h.parent) ?? null : null);
const bandIndex = (band) => { const i = BANDS.indexOf(band); return i < 0 ? 1 : i; };

export function createTreeLayout() {
  const helix = createLayout();   // only used when compute() is called without helix places
  const cache = new Map();        // id -> column place (with .sig), the source of stability
  const cellOf = new Map();       // scenario id -> board cell 0..3 (TL, TR, BL, BR)
  const rowSlot = new Map();      // scenario id -> { band, k } in the band row
  let boardKey = '';
  let lastKey = '';

  /**
   * @param {object[]} nodes  GraphNode[]
   * @param {object[]} edges  GraphEdge[]
   * @param {object} settings { now, horizon }
   * @param {Map<string, object>} [helixPlaces] places from helix/layout.js compute() (computed here when omitted)
   * @returns {TreeLayout}
   */
  function compute(nodes, edges, settings, helixPlaces) {
    const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
    const m = methodOf(s);
    const key = `${m.id}|${s.now}|${s.horizon}`;
    if (key !== lastKey) { cache.clear(); cellOf.clear(); rowSlot.clear(); boardKey = ''; lastKey = key; }
    const hp = helixPlaces || helix.compute(nodes, edges, s).places;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const live = edges.filter((e) => byId.has(e.from) && byId.has(e.to) && e.from !== e.to);
    const places = new Map();
    const horizonY = yOf(1);

    // ---- the idea and the rails -------------------------------------------------------------
    for (const [id, h] of hp) {
      const n = byId.get(id);
      if (!n) continue;
      if (id === 'idea' || n.type === 'idea') places.set(id, { kind: 'idea', x: 0, y: nz(h.y), side: 0, col: 0, lane: 0, parent: null });
      else if (h.on) {
        const side = h.strand === 'ground' ? -1 : 1, x = nz(side * railX(h.t));
        // port: the far end of the rung, on the other rail (where chat threads land, as in 3D)
        places.set(id, { kind: 'rail', x, y: h.y, side, col: 0, lane: 0, parent: helixParent(h), port: { x: nz(-x), y: h.y } });
      }
    }

    // ---- scenarios: a 2x2 board when two uncertainties vary the same scenarios, else a band row
    const board = placeScenarios(nodes, byId, live, hp, places, horizonY);

    // ---- undated tray: a column above Now, oldest nearest Now, so arrivals never move the others
    const trayIds = nodes.filter((n) => !hp.has(n.id) && n.id !== 'idea' && n.type !== 'idea').map((n) => n.id);
    trayIds.forEach((id, i) => places.set(id, { kind: 'tray', x: TRAY_X, y: TRAY_Y0 + i * TRAY_GAP, side: -1, col: 0, lane: i, parent: null, tray: true }));

    // ---- branches: columns and lanes ----------------------------------------------------------
    // Main items first so they hold their lanes; comparison items (and anything hanging off one)
    // after, so each can find the item it would replace. Within each pass, column by column
    // (inner columns take the inner lanes, which keeps columns clean), then in helix order.
    const rest = [...hp.keys()].filter((id) => byId.has(id) && !places.has(id));
    const deferred = new Set(), colOf = new Map();
    for (const id of rest) { // helix order: a parent always comes before its children
      const pid = helixParent(hp.get(id));
      if (isGhost(byId.get(id)) || (pid && deferred.has(pid))) deferred.add(id);
      colOf.set(id, pid && colOf.has(pid) ? colOf.get(pid) + 1 : 1);
    }
    const byCol = (a, b) => colOf.get(a) - colOf.get(b);
    const seq = [...rest.filter((id) => !deferred.has(id)).sort(byCol), ...rest.filter((id) => deferred.has(id)).sort(byCol)];

    // occupied lanes, per side, bucketed by y (cached places of everything still present first,
    // so a fresh item never takes the lane of an item that is only processed later)
    const occ = { '-1': new Map(), '1': new Map() };
    const bucket = (y) => Math.floor(y / GAP);
    const addOcc = (pl) => { const m = occ[pl.side], k = bucket(pl.y); if (!m.has(k)) m.set(k, []); m.get(k).push(pl); };
    const dropOcc = (pl) => { const a = occ[pl.side].get(bucket(pl.y)); if (a) { const i = a.indexOf(pl); if (i >= 0) a.splice(i, 1); } };
    const collides = (side, x, y, self) => {
      const m = occ[side], k = bucket(y);
      for (let kk = k - 1; kk <= k + 1; kk++) {
        const a = m.get(kk);
        if (a) for (const o of a) if (o !== self && Math.abs(o.x - x) < LANE_W - 0.5 && Math.abs(o.y - y) < GAP - 0.5) return true;
      }
      return false;
    };
    for (const id of seq) { const c = cache.get(id); if (c) addOcc(c); }

    for (const id of seq) {
      const n = byId.get(id), h = hp.get(id);
      let pid = helixParent(h);
      if (pid && !places.has(pid)) pid = null;
      const P = pid ? places.get(pid) : null;
      const ghost = isGhost(n);
      const twin = ghost && P && !isGhost(byId.get(pid)) ? counterpart(id, pid, byId, live, hp, places) : null;
      let side, col, minLane;
      if (twin) {
        const Q = places.get(twin);
        side = Q.side || strandSide(n);
        if (Q.kind === 'column') { col = Q.col; minLane = Q.lane + 1; } else { col = 1; minLane = 0; }
      } else if (!P || P.kind === 'idea' || P.kind === 'tray') { side = strandSide(n); col = 1; minLane = 0; }
      else if (P.kind === 'rail' || P.kind === 'scenario') { side = P.side || strandSide(n); col = 1; minLane = 0; }
      else { side = P.side; col = P.col + 1; minLane = P.lane; } // outward of the parent: edges read left to right
      const y = h.y;
      const sig = [y.toFixed(3), side, col, minLane, pid || '', ghost ? 1 : 0, twin || ''].join('|');
      let c = cache.get(id);
      if (!c || c.sig !== sig) {
        if (c) dropOcc(c);
        let lane = minLane;
        while (collides(side, slotX(side, col, lane), y, c)) lane++;
        c = { kind: 'column', x: slotX(side, col, lane), y, side, col, lane, parent: pid, sig };
        if (ghost) c.ghost = true;
        if (twin) c.replaces = twin;
        cache.set(id, c);
        addOcc(c);
      }
      const { sig: _sig, ...out } = c;
      places.set(id, out);
    }
    const inColumns = new Set(seq);
    for (const id of cache.keys()) if (!inColumns.has(id)) cache.delete(id); // gone, or now on a rail / board

    // ---- axis rows (years on a time axis, named stops on a stages axis) and bounds -----------
    const rows = [];
    if (m.axis.kind === 'stages') {
      for (const tick of axisTicks(s, m)) {
        rows.push({ stage: tick.key, label: tick.label, t: tick.pos, y: nz(yOf(tick.pos)), major: true });
      }
    } else {
      for (let year = s.now; year <= s.horizon; year++) {
        rows.push({ year, y: nz(yOfYear(year, s)), major: year === s.now || year === s.horizon || year % 5 === 0 });
      }
    }
    const bounds = boundsOf(places, board, trayIds.length, horizonY);
    // the tray's frame (centre, size): marks at TRAY_X with labels running left, a heading line on top
    const trayTop = TRAY_Y0 + (trayIds.length - 1) * TRAY_GAP + 40, trayBottom = TRAY_Y0 - 18;
    const trayBox = trayIds.length ? { x: TRAY_X - LANE_W / 2 + 4, y: (trayTop + trayBottom) / 2, w: LANE_W + 24, h: trayTop - trayBottom } : null;
    return { places, rails: { ground: -RAIL_X, future: RAIL_X }, rows, board, bounds, tray: trayIds, trayBox };
  }

  // Scenario cards below the horizon. Board: the pair of uncertainties that varies the most
  // scenarios (at least two) becomes the axes; cells fill in arrival order and keep their cell.
  // A board with two or three scenarios shows its empty quadrants (board.slots), which is the
  // method: "try to describe all four combinations". Everything else: one row by band.
  function placeScenarios(nodes, byId, live, hp, places, horizonY) {
    const scen = nodes.filter((n) => n.type === 'scenario' && hp.has(n.id) && !places.has(n.id)).map((n) => n.id);
    const scenSet = new Set(scen);
    const variedBy = new Map(), firstEdge = new Map();
    live.forEach((e, i) => {
      if (e.verb !== 'varies' || byId.get(e.to)?.type !== 'scenario' || !hp.has(e.to)) return;
      if (!firstEdge.has(e.from)) firstEdge.set(e.from, i);
      if (!variedBy.has(e.to)) variedBy.set(e.to, []);
      if (!variedBy.get(e.to).includes(e.from)) variedBy.get(e.to).push(e.from);
    });
    const pairs = new Map(); // "u1|u2" -> count
    for (const id of scen) {
      const us = (variedBy.get(id) || []).slice().sort((a, b) => firstEdge.get(a) - firstEdge.get(b));
      for (let i = 0; i < us.length; i++) for (let j = i + 1; j < us.length; j++) {
        const k = us[i] + '|' + us[j]; pairs.set(k, (pairs.get(k) || 0) + 1);
      }
    }
    // the pair varying the most scenarios (two or more); on a tie keep the current board, then
    // the pair that appeared first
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
      y: top - CELL_H / 2 - Math.floor(i / 2) * (CELL_H + CELL_GAP), w: CELL_W, h: CELL_H,
    });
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
        if (i > 3) continue;            // a fifth scenario on the same axes goes to the row
        cellOf.set(id, i); used.add(i);
      }
      const cells = [];
      for (const id of members) {
        if (!cellOf.has(id)) continue;
        const i = cellOf.get(id), r = cellRect(i);
        cells.push({ id, cell: i, ...r });
        onBoard.add(id);
        places.set(id, { kind: 'scenario', x: r.x, y: r.y, side: r.x < 0 ? -1 : 1, col: 0, lane: i, cell: i, parent: helixParent(hp.get(id)), scenario: true, w: CELL_W, h: CELL_H });
      }
      cells.sort((a, b) => a.cell - b.cell);
      const text = (u) => byId.get(u)?.text || '';
      board = {
        x: 0, y: top - bh / 2, w: bw, h: bh, cells,
        slots: [0, 1, 2, 3].map((i) => ({ cell: i, ...cellRect(i), id: cells.find((c) => c.cell === i)?.id || null })),
        // u1 varies across the columns (label centred above), u2 down the rows (label at the left)
        axes: {
          u1: { id: u1, text: text(u1), x: 0, y: top + 26, anchor: 'top' },
          u2: { id: u2, text: text(u2), x: -bw / 2 - 18, y: top - bh / 2, anchor: 'left' },
        },
      };
    } else cellOf.clear();

    // the band row, read like the futures cone: probable on the centre line (more of them stack
    // below), each further band one zone out, its scenarios right then left, then below.
    // Slots are kept while the band holds, so a new scenario never moves the others.
    const rowTop = board ? board.y - board.h / 2 - 56 : top;
    const taken = new Set();
    for (const [id, sl] of rowSlot) {
      const n = byId.get(id);
      if (!n || onBoard.has(id) || !scenSet.has(id) || bandIndex(n.band) !== sl.band) rowSlot.delete(id);
      else taken.add(sl.band + ':' + sl.k);
    }
    for (const id of scen) {
      if (onBoard.has(id)) continue;
      const band = bandIndex(byId.get(id).band);
      if (!rowSlot.has(id)) {
        let k = 0; while (taken.has(band + ':' + k)) k++;
        rowSlot.set(id, { band, k }); taken.add(band + ':' + k);
      }
      const { k } = rowSlot.get(id);
      const side = band === 0 ? 0 : k % 2 ? -1 : 1, row = band === 0 ? k : Math.floor(k / 2);
      const x = side * band * SCEN_W, y = rowTop - CELL_H / 2 - row * (CELL_H + CELL_GAP);
      places.set(id, { kind: 'scenario', x, y, side, col: 0, lane: k, band: BANDS[band], parent: helixParent(hp.get(id)), scenario: true, w: CELL_W, h: CELL_H });
    }
    return board;
  }

  return { compute, reset() { cache.clear(); cellOf.clear(); rowSlot.clear(); boardKey = ''; } };
}

// The main item a comparison item would replace: a main neighbour of the same parent, of the
// same type and linked the same way, nearest in time (the variant of "a tool nearby" sits next
// to the claim it varies). Returns an id that is already placed, or null.
function counterpart(id, pid, byId, edges, hp, places) {
  const g = byId.get(id), gy = hp.get(id).y;
  let how = null;
  for (const e of edges) {
    if ((e.from === pid && e.to === id) || (e.to === pid && e.from === id)) { how = (e.from === pid ? '>' : '<') + e.verb; break; }
  }
  const grand = places.get(pid)?.parent;
  let best = null, bestScore = Infinity;
  edges.forEach((e, i) => {
    if (isGhost(e) || (e.from !== pid && e.to !== pid)) return;
    const other = e.from === pid ? e.to : e.from;
    const o = byId.get(other), q = places.get(other);
    if (!o || other === id || other === 'idea' || other === grand || isGhost(o) || !q || (q.kind !== 'column' && q.kind !== 'rail')) return;
    const score = (o.type === g.type ? 0 : 1e5) + ((e.from === pid ? '>' : '<') + e.verb === how ? 0 : 1e4) + Math.abs(hp.get(other).y - gy) + i * 1e-3;
    if (score < bestScore) { bestScore = score; best = other; }
  });
  return best;
}

/**
 * Bounds of a subset of a TreeLayout (say, what a folded level shows), plus the rails and the
 * board, so fit() in 2D frames what is on screen rather than every folded lane.
 * @param {TreeLayout} layout
 * @param {Iterable<string>} ids
 */
export function boundsFor(layout, ids) {
  const sub = new Map();
  let tray = 0;
  for (const id of ids) { const p = layout.places.get(id); if (p) { sub.set(id, p); if (p.tray) tray = Math.max(tray, p.lane + 1); } }
  return boundsOf(sub, layout.board, tray, yOf(1));
}

// Extent of everything drawn, labels included (they run outward from their mark), for fit().
function boundsOf(places, board, trayCount, horizonY) {
  let minX = -RAIL_X - COL_W + 20, maxX = RAIL_X + COL_W - 20, minY = horizonY - 20, maxY = 24;
  const add = (x, y) => { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; };
  for (const p of places.values()) {
    if (p.kind === 'scenario') { add(p.x - p.w / 2, p.y + p.h / 2); add(p.x + p.w / 2, p.y - p.h / 2); continue; }
    const out = p.kind === 'column' || p.kind === 'tray' ? LANE_W : p.kind === 'rail' ? COL_W - 20 : 0;
    add(p.x + Math.min(0, p.side) * out, p.y + 14);
    add(p.x + Math.max(0, p.side) * out, p.y - 14);
  }
  if (board) {
    add(board.x - board.w / 2 - 40, board.y + board.h / 2 + 40);
    add(board.x + board.w / 2, board.y - board.h / 2);
  }
  if (trayCount) add(TRAY_X - LANE_W - 20, TRAY_Y0 + (trayCount - 1) * TRAY_GAP + 40);
  return { minX, maxX, minY, maxY };
}
