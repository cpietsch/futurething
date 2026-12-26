// Clean, airy 3D Helix layout built on top of the layered DAG graph places.
// Pure (no DOM, no three), deterministic, and incremental: arrivals never shuffle existing nodes.
// Reuses graphPlaces (`t`, `y`, `depth`, `parentId`, `on`, `strand`, `scenario`, `tray`) so
// semantic zoom folding (view/zoom.js) behaves identically in Graph and Helix views.

import { GRAPH } from './layout.js';

export const HELIX = {
  H: GRAPH.H,
  TURNS: 1.45,
  BASE_R: 146,
  MIN_DIST: 54,
  SCEN_T: 0.96,
};

export const STRAND_OFF = { ground: Math.PI, future: 0 };
const BAND_R = { probable: 195, plausible: 235, possible: 275, preposterous: 315 };
const SCEN_ANGLES = [0.85, 2.30, 1.55, 0.35, 2.75, 5.8, 3.6, 4.7];
const TAU = Math.PI * 2;
const { sin, cos, PI } = Math;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const ease = (u) => u * u * (3 - 2 * u);
const shortAngle = (d) => ((d + PI) % TAU + TAU) % TAU - PI;

function hash01(s, salt = 0) {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/** Smoothly tapered helix radius: starts at 0 at the idea, widens gently with time. */
export const RAD = (t) => HELIX.BASE_R
  * ease(clamp(t / 0.09, 0, 1))
  * (0.94 + 0.16 * clamp(t, 0, 1.05));

/** Base helical angle along axis parameter t in [0, 1]. */
export const TH = (t) => 0.35 + HELIX.TURNS * TAU * t;

/** Cylindrical (t, a, r) -> 3D local xyz (y runs downward: 0 at top, -H at horizon). */
export function cyl(t, a, r, out = [0, 0, 0]) {
  out[0] = r * cos(a);
  out[1] = -HELIX.H * t;
  out[2] = r * sin(a);
  return out;
}

/** Rotate local xyz around the vertical Y axis by `rot` radians. */
export function rotateY(x, y, z, rot, out = [0, 0, 0]) {
  const c = cos(rot), s = sin(rot);
  out[0] = x * c + z * s;
  out[1] = y;
  out[2] = -x * s + z * c;
  return out;
}

/** Sample one smooth helical rail polyline (Float32Array of xyz triples). */
export function helixStrandPts(strand, n = 96) {
  const off = STRAND_OFF[strand] ?? 0;
  const pts = new Float32Array(n * 3);
  const p = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    cyl(t, TH(t) + off, RAD(t), p);
    pts[i * 3] = p[0]; pts[i * 3 + 1] = p[1]; pts[i * 3 + 2] = p[2];
  }
  return pts;
}

/** Sample a horizontal circle ring at axis parameter t and radius r (Float32Array of xyz triples). */
export function helixRingPts(t, r, n = 72) {
  const pts = new Float32Array((n + 1) * 3);
  const p = [0, 0, 0];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * TAU;
    cyl(t, a, r, p);
    pts[i * 3] = p[0]; pts[i * 3 + 1] = p[1]; pts[i * 3 + 2] = p[2];
  }
  return pts;
}

/**
 * Sample a smooth 3D edge curve between two HelixPlace objects by interpolating in cylindrical
 * coordinates. Feedback loops (going back up in time) bulge gently outward.
 */
export function helixEdgeCurve(A, B, n = 20, out = new Float32Array(n * 3)) {
  const a0 = A.r < 1 ? B.a - 1.2 : A.a;
  const span = A.r < 1 ? 1.2 : B.r < 1 ? 0 : shortAngle(B.a - A.a);
  const loop = B.t < A.t - 0.04 && A.r > 1 && B.r > 1;
  const bulge = loop ? 46 : 12;
  const p = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const u = n > 1 ? i / (n - 1) : 0;
    const t = A.t + (B.t - A.t) * u;
    const r = A.r + (B.r - A.r) * u + (A.r >= 1 && B.r >= 1 ? bulge * sin(PI * u) : 0);
    cyl(t, a0 + span * u, r, p);
    if (B.r < 1) {
      const k = ease(u);
      p[0] *= (1 - k);
      p[2] *= (1 - k);
    }
    out[i * 3] = p[0];
    out[i * 3 + 1] = p[1];
    out[i * 3 + 2] = p[2];
  }
  return out;
}

export function createHelixLayout() {
  const cache = new Map();
  let lastKey = '';

  function compute(nodes, edges, settings, graphPlaces) {
    const s = settings || {};
    const key = `${s.method || 'futures'}|${s.studio?.stages?.length}|${s.now}|${s.horizon}`;
    if (key !== lastKey) { cache.clear(); lastKey = key; }

    const byId = new Map(nodes.map((n) => [n.id, n]));
    const places = new Map();

    // Order: idea first, then pillars (on), then scenarios, then branch nodes by depth, then tray.
    const ordered = [...graphPlaces.values()].sort((a, b) => {
      const rank = (p) => (p.id === 'idea' ? 0 : p.tray ? 4 : p.scenario ? 2 : p.on ? 1 : 3);
      return rank(a) - rank(b) || (a.depth || 0) - (b.depth || 0) || (a.t || 0) - (b.t || 0);
    });

    const occupied = [];
    for (const gp of ordered) {
      const c = cache.get(gp.id);
      if (c && byId.has(gp.id)) occupied.push(c);
    }
    const seen = new Set();
    let scenIdx = 0;
    for (const gp of ordered) {
      if (gp.scenario && cache.has(gp.id) && byId.has(gp.id)) scenIdx++;
    }

    for (const gp of ordered) {
      const n = byId.get(gp.id);
      if (!n) continue;
      seen.add(gp.id);

      if (gp.id === 'idea') {
        places.set(gp.id, { id: 'idea', x: 0, y: 0, z: 0, t: 0, a: 0, r: 0, on: true, depth: 0, scenario: false, tray: false });
        continue;
      }
      if (gp.tray) {
        places.set(gp.id, { id: gp.id, x: -260, y: gp.y, z: 0, t: -1, a: PI, r: 260, on: false, depth: gp.depth || 1, scenario: false, tray: true });
        continue;
      }

      const parent = gp.parentId ? places.get(gp.parentId) : null;
      const t = clamp(gp.t >= 0 ? gp.t : 0.1, 0.04, 1.0);
      const sig = [
        gp.on ? 1 : 0, gp.scenario ? 1 : 0, gp.strand || '', t.toFixed(3),
        gp.depth || 0, n.band || '', gp.parentId || '',
        parent ? `${parent.a.toFixed(2)},${parent.r.toFixed(0)}` : '',
      ].join('|');

      let c = cache.get(gp.id);
      if (!c || c.sig !== sig) {
        // Remove previous entry for this id before searching
        const oldIdx = occupied.findIndex((o) => o.id === gp.id);
        if (oldIdx >= 0) occupied.splice(oldIdx, 1);

        let a, r, ht = t;
        if (gp.on) {
          const off = STRAND_OFF[gp.strand] ?? 0;
          a = TH(t) + off;
          r = RAD(t);
          // Ensure on-strand nodes on the same strand don't sit right on top of each other.
          for (let guard = 0; guard < 18; guard++) {
            const p = cyl(ht, a, r);
            if (!occupied.some((o) => o.on && Math.hypot(o.x - p[0], o.y - p[1], o.z - p[2]) < 36)) break;
            ht = Math.min(1, ht + 0.025);
            a = TH(ht) + off;
            r = RAD(ht);
          }
        } else if (gp.scenario) {
          ht = HELIX.SCEN_T;
          const slot = SCEN_ANGLES[scenIdx % SCEN_ANGLES.length];
          scenIdx++;
          a = slot + (hash01(gp.id, 3) - 0.5) * 0.16;
          r = BAND_R[n.band] || BAND_R.plausible;
        } else {
          const h = hash01(gp.id, 11);
          const depth = Math.max(1, gp.depth || 1);
          const baseA = parent && parent.r > 1
            ? parent.a + (h - 0.5) * (depth === 1 ? 1.55 : 1.1)
            : (gp.strand === 'ground' ? PI : 0) + (h - 0.5) * 2.0;
          const baseR = Math.max(RAD(t) + 74, 210) + 44 * Math.min(depth - 1, 3);
          const minD = HELIX.MIN_DIST;
          let best = { a: baseA, dmin: -1 };
          for (let k = 0; k < 28; k++) {
            const da = k === 0 ? 0 : Math.ceil(k / 2) * 0.24 * (k % 2 ? 1 : -1);
            const candA = baseA + da;
            const xyz = cyl(ht, candA, baseR);
            let dmin = Infinity;
            for (const o of occupied) {
              const d = Math.hypot(o.x - xyz[0], o.y - xyz[1], o.z - xyz[2]);
              if (d < dmin) dmin = d;
            }
            if (dmin > best.dmin + 0.01) best = { a: candA, dmin };
            if (dmin >= minD) { best = { a: candA, dmin }; break; }
          }
          a = best.a;
          r = baseR;
        }

        const xyz = cyl(ht, a, r);
        c = {
          id: gp.id, x: xyz[0], y: xyz[1], z: xyz[2],
          t: ht, a, r, on: !!gp.on, depth: gp.depth || 0,
          scenario: !!gp.scenario, tray: false, sig,
        };
        cache.set(gp.id, c);
        occupied.push(c);
      }

      const { sig: _sig, ...out } = c;
      places.set(gp.id, out);
    }

    for (const id of cache.keys()) if (!seen.has(id)) cache.delete(id);
    return places;
  }

  return {
    compute,
    reset() { cache.clear(); },
  };
}
