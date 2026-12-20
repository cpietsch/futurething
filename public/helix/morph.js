// One map, two forms. Every point of the map has a 3D place on the helix (local coordinates,
// before the view's rotation) and a 2D place in the flat tree (x, y in the same world units, z = 0).
// morph() takes a point from one to the other by UNTWISTING the helix: each point is read in
// cylindrical coordinates around the helix axis, the strand frame at its height turns until the
// twist is gone (the centred year barely moves, the ends turn the most) while the point slides
// in a straight line to its flat place and the wobbling axis straightens. At m = 0 the result is exactly the rotated 3D place; at m = 1 exactly the 2D one.
//
// The same function exists twice, in JS (marks, labels, picking) and in GLSL (strands, ribbons),
// and both read the same uniforms: { m, rot, k }. Keep them in step.

import { H, TH0, TURNS, TAU, AX, AZ, TH } from './geometry.js';

const { cos, sin, atan2, sqrt, PI, round } = Math;

/** Morph state shared by every layer: m (eased 0..1), rot (view rotation), k (target frame angle). */
export function createMorphState() { return { m: 0, rot: 0, k: PI }; }

/**
 * k: the world angle the ground strand's frame turns to, PI + 2*PI*n, with n chosen so the
 * strand at the centred height turns the least (the year being read stays calm).
 */
export function untwistTarget(tCentre, rot) {
  const cur = TH(tCentre) - rot;                 // current world angle of the ground strand there
  const n = round((cur - PI) / TAU);
  return PI + n * TAU;
}

/**
 * Local 3D point (x3, y3, z3) + 2D point (x2, y2) -> world xyz at state s. Writes into out[o..o+2].
 * Returns sin(world angle) (front-ness on the cylinder: 1 front, -1 back).
 */
export function morph(x3, y3, z3, x2, y2, s, out, o = 0) {
  const m = s.m;
  const t = -y3 / H;
  const ax = AX(t), az = AZ(t);
  const dx = x3 - ax, dz = z3 - az;
  const r3 = sqrt(dx * dx + dz * dz);
  const a3 = r3 > 1e-3 ? atan2(dz, dx) : 0;
  const c = cos(s.rot), sn = sin(s.rot);
  const axw = ax * c + az * sn, azw = -ax * sn + az * c;
  let a = a3 - s.rot;
  if (m <= 0) {
    out[o] = axw + r3 * cos(a); out[o + 1] = y3; out[o + 2] = azw + r3 * sin(a);
    return sin(a);
  }
  // turn with the strand frame at this height until the twist is gone, while sliding in a
  // straight line to the flat place (continuous along any curve: no point picks a side)
  a += m * (s.k - TH(t) + s.rot);
  const k = 1 - m;
  const px = axw * k + r3 * cos(a), pz = azw * k + r3 * sin(a);
  out[o] = px + (x2 - px) * m;
  out[o + 1] = y3 + (y2 - y3) * m;
  out[o + 2] = pz * k;
  return sin(a);
}

/** GLSL version of morph(): uniforms uMorph, uRot, uK; returns world xyz, writes sin(angle) to front. */
export const MORPH_GLSL = /* glsl */`
uniform float uMorph;
uniform float uRot;
uniform float uK;
const float HX_PI = 3.141592653589793;
const float HX_TAU = 6.283185307179586;
float hxAX(float t) { return 13.0 * sin(3.3 * t + 0.4) + 5.0 * sin(8.2 * t); }
float hxAZ(float t) { return 9.0 * sin(2.6 * t + 1.7) + 4.0 * sin(7.3 * t + 0.5); }
float hxTH(float t) { return ${TH0.toFixed(9)} + ${(TURNS * TAU).toFixed(9)} * (t + 0.02 * sin(HX_TAU * 1.4 * t)); }
vec3 hxMorph(vec3 p3, vec2 p2, out float front) {
  float m = uMorph;
  float t = -p3.y / ${H.toFixed(1)};
  float ax = hxAX(t), az = hxAZ(t);
  vec2 d = vec2(p3.x - ax, p3.z - az);
  float r3 = length(d);
  float a = (r3 > 1e-3 ? atan(d.y, d.x) : 0.0) - uRot;
  float c = cos(uRot), s = sin(uRot);
  vec2 axw = vec2(ax * c + az * s, -ax * s + az * c);
  if (m <= 0.0) { front = sin(a); return vec3(axw.x + r3 * cos(a), p3.y, axw.y + r3 * sin(a)); }
  a += m * (uK - hxTH(t) + uRot);
  float k = 1.0 - m;
  vec2 p = axw * k + r3 * vec2(cos(a), sin(a));
  front = sin(a);
  return vec3(mix(p.x, p2.x, m), mix(p3.y, p2.y, m), p.y * k);
}
`;

export const easeInOut = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
