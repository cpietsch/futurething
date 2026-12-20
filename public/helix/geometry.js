// Helix geometry, ported from docs/design/direction-b-geometry.js into 3D.
// World units are roughly CSS pixels at the default framing. Time runs down the y axis:
// t = 0 is settings.now (y = 0), t = 1 is settings.horizon (y = -H).
// Positions are expressed in cylindrical coordinates around a slightly wobbling vertical
// axis: (t, a, r). x = AX(t) + r cos a, z = AZ(t) + r sin a. +z faces the camera, so a point
// with sin(a - rotation) > 0 is in front.

export const TAU = Math.PI * 2;
const { sin, cos, exp, min, max, PI } = Math;

export const H = 724;            // height of now -> horizon
export const TAIL = 0.075;       // fading tail past the grown length, in t
export const T_MAX = 1.0;        // strands never grow past the horizon (+ tail)
export const TURNS = 2.3;
export const PHI = 0.62;         // the front-right slot the design composes around
export const TH0 = PHI - 0.14 * TURNS * TAU;

export const ease = (u) => u * u * (3 - 2 * u);
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export const yOf = (t) => -H * t;
// Radius of the helix: organic, starts at a point (the idea), widens a little with time.
export const RAD = (t) => 112 * (1 + 0.1 * sin(5.1 * t + 1) + 0.05 * sin(13 * t + 2))
  * ease(min(1, max(0, t) / 0.09)) * (0.92 + 0.16 * clamp(t, 0, 1.1));
export const AX = (t) => 13 * sin(3.3 * t + 0.4) + 5 * sin(8.2 * t);
export const AZ = (t) => 9 * sin(2.6 * t + 1.7) + 4 * sin(7.3 * t + 0.5);
export const TH = (t) => TH0 + TURNS * TAU * (t + 0.02 * sin(TAU * 1.4 * t));
export const STRAND_OFF = { ground: 0, future: PI };

/** cylindrical -> local xyz, written into `out` (array-like, offset o) */
export function cyl(t, a, r, out = [0, 0, 0], o = 0) {
  out[o] = AX(t) + r * cos(a);
  out[o + 1] = yOf(t);
  out[o + 2] = AZ(t) + r * sin(a);
  return out;
}

/** point on a strand: off = 0 (ground) or PI (future) */
export const strandAngle = (t, off) => TH(t) + off;
export const strandPoint = (t, off, out, o) => cyl(t, strandAngle(t, off), RAD(t), out, o);

// Tube radius of a strand: a slow organic wobble, tapered at the seed.
export function tubeRadius(t, off) {
  const w = 12 + 5.5 * sin(t * 19 + off * 2.1) + 3 * sin(t * 47 + off * 5.3) + 1.5 * sin(t * 113 + off);
  return w * ease(min(1, t / 0.05 + 0.25));
}

/** strand swell near on-strand nodes. swells: [{t, off, k}] where k in 0..1 is the arrival progress */
export function swellAt(t, off, swells) {
  let s = 0;
  for (const g of swells) if (g.off === off) { const d = (t - g.t) / 0.02; if (d > -4 && d < 4) s += 16 * g.k * exp(-d * d); }
  return s;
}

export const shortAngle = (d) => ((d + PI) % TAU + TAU) % TAU - PI;

/**
 * Sample an edge as a curve that arcs around the axis (interpolates cylindrical coordinates).
 * A, B: {t, a, r}. Returns a Float32Array of xyz points and the cumulative world length.
 */
export function edgeCurve(A, B, bulge = 0) {
  let a0 = A.a, span = shortAngle(B.a - A.a);
  // from (or to) the idea on the axis: unwind a short spiral instead of a straight spoke
  if (A.r < 1) { a0 = B.a - 2.4; span = 2.4; } else if (B.r < 1) { span = 0; a0 = A.a; }
  const n = Math.round(clamp(Math.abs(span) * 7 + Math.abs(B.t - A.t) * 40 + 6, 6, 28));
  const pts = new Float32Array((n + 1) * 3);
  const p = [0, 0, 0];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const t = A.t + (B.t - A.t) * u;
    const r = A.r + (B.r - A.r) * u + bulge * sin(PI * u);
    cyl(t, a0 + span * u, r, p);
    if (B.r < 1) { // spiral into the axis
      const k = ease(u); p[0] = p[0] * (1 - k) + AX(t) * k; p[2] = p[2] * (1 - k) + AZ(t) * k;
    }
    pts[i * 3] = p[0]; pts[i * 3 + 1] = p[1]; pts[i * 3 + 2] = p[2];
  }
  return pts;
}

// Stable hash of a string to [0, 1). FNV-1a.
export function hash01(s, salt = 0) {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

// Design tokens (exact values from the brief).
export const TOKENS = {
  ground: '#0F0D0B', ink: '#F1EADD', soft: '#D2CABB', dim: '#A39A8C', line: '#28231D',
  hot: '#FF6B5E', hotText: '#FF8E84', gold: '#F2C94C',
};
export function rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
