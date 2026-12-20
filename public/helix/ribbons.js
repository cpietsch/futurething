// Thin lines with real widths at any devicePixelRatio: each segment is an instanced quad
// expanded in screen space (WebGL lines are always 1 device px). One draw call per ribbon set.
// Per segment: colour + alpha, width (css px), dash (world units), depth fade, a draw-in
// progress (u along the whole polyline, revealed from `birth`), a time clip (strand growth)
// and a highlight value that can be updated without rebuilding.

import * as THREE from 'three';
import { MORPH_GLSL } from './morph.js';

const vert = /* glsl */`
${MORPH_GLSL}
attribute vec3 aA;
attribute vec3 aB;
attribute vec4 aF;      // the same segment on the flat map: A.xy, B.xy
attribute vec4 aColor;
attribute vec4 aStyle;  // width css px, dash on, dash off, depth fade (0/1)
attribute vec4 aRange;  // uA, uB, distA, distB
attribute vec3 aMeta;   // birth ms, clip t (-1: never clipped), group (alpha set, see uGroupA)
attribute float aHl;
uniform vec2 uRes;
uniform float uDpr;
uniform float uClip;
uniform float uBack;
uniform vec4 uGroupA;   // alpha per group: 0 always, 1 helix only, 2 flat only, 3 year rings / rows
varying float vAcross;
varying float vHalf;
varying float vDist;
varying float vU;
varying float vAlpha;
varying vec3 vColor;
varying vec2 vDash;
varying float vBirth;
void main() {
  float g = aMeta.z < 0.5 ? uGroupA.x : aMeta.z < 1.5 ? uGroupA.y : aMeta.z < 2.5 ? uGroupA.z : uGroupA.w;
  if (aMeta.y > uClip || g < 0.004) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float fa, fb;
  vec3 wa = hxMorph(aA, aF.xy, fa);
  vec3 wb = hxMorph(aB, aF.zw, fb);
  vec4 ca = projectionMatrix * viewMatrix * vec4(wa, 1.0);
  vec4 cb = projectionMatrix * viewMatrix * vec4(wb, 1.0);
  vec2 sa = ca.xy / ca.w * uRes * 0.5;
  vec2 sb = cb.xy / cb.w * uRes * 0.5;
  vec2 dir = sb - sa;
  float L = length(dir);
  dir = L > 1e-4 ? dir / L : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float w = aStyle.x * (1.0 + 0.45 * aHl) * uDpr;
  float halfW = w * 0.5 + 1.0;
  vec4 c = mix(ca, cb, position.x);
  c.xy += (nrm * position.y * halfW + dir * (position.x * 2.0 - 1.0) * 0.5) * c.w / (uRes * 0.5);
  gl_Position = c;
  vAcross = position.y * halfW;
  vHalf = w * 0.5;
  vDist = mix(aRange.z, aRange.w, position.x);
  vU = mix(aRange.x, aRange.y, position.x);
  float wz = mix(wa.z, wb.z, position.x);
  float front = mix(smoothstep(-0.35, 0.25, wz / 130.0), 1.0, uMorph);
  float fade = aStyle.w > 0.5 ? mix(uBack, 1.0, front) : 1.0;
  vAlpha = mix(aColor.a * fade, 1.0, aHl) * g;
  vColor = aColor.rgb;
  vDash = aStyle.yz;
  vBirth = aMeta.x;
}`;

const frag = /* glsl */`
uniform float uTime;
varying float vAcross;
varying float vHalf;
varying float vDist;
varying float vU;
varying float vAlpha;
varying vec3 vColor;
varying vec2 vDash;
varying float vBirth;
void main() {
  float cov = clamp(vHalf + 0.5 - abs(vAcross), 0.0, 1.0);
  if (vDash.x > 0.0 && mod(vDist, vDash.x + vDash.y) > vDash.x) discard;
  float prog = clamp((uTime - vBirth) / 420.0, 0.0, 1.0);
  prog = 1.0 - (1.0 - prog) * (1.0 - prog);
  if (vU > prog + 1e-4) discard;
  float a = vAlpha * min(cov, 1.0);
  if (a < 0.004) discard;
  gl_FragColor = vec4(vColor, a);
}`;

const ATTRS = { aA: 3, aB: 3, aF: 4, aColor: 4, aStyle: 4, aRange: 4, aMeta: 3, aHl: 1 };

export function createRibbons({ back = 0.4, renderOrder = 3 } = {}) {
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  let cap = 0, n = 0;
  const arr = {};
  const attrs = {};
  function ensure(need) {
    if (need <= cap) return;
    const nc = Math.max(256, 1 << Math.ceil(Math.log2(need)));
    // three caches the instance count of the first upload: release the old buffers so the
    // larger ones are set up afresh (otherwise only the first `cap` segments would ever draw)
    if (cap) geo.dispose();
    for (const [name, size] of Object.entries(ATTRS)) {
      const a = new Float32Array(nc * size);
      if (arr[name]) a.set(arr[name].subarray(0, n * size));
      arr[name] = a;
      attrs[name] = new THREE.InstancedBufferAttribute(a, size);
      attrs[name].setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(name, attrs[name]);
    }
    cap = nc;
  }
  ensure(256);

  const mat = new THREE.ShaderMaterial({
    vertexShader: vert, fragmentShader: frag,
    uniforms: {
      uRes: { value: new THREE.Vector2(1, 1) }, uDpr: { value: 1 }, uClip: { value: 99 }, uBack: { value: back }, uTime: { value: 0 },
      uMorph: { value: 0 }, uRot: { value: 0 }, uK: { value: Math.PI }, uGroupA: { value: new THREE.Vector4(1, 1, 0, 0) },
    },
    transparent: true, depthWrite: false, depthTest: true,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;

  const ranges = new Map(); // key -> [start, count]

  /** Start a rebuild. */
  function begin() { n = 0; ranges.clear(); }

  /**
   * Add a polyline. pts: Float32Array xyz (helix, local). flat: Float32Array xy on the flat map with
   * the same number of points (or null: the helix points' x, y). style: { color: [r,g,b], alpha, width,
   * dash: [on, off] | null, fade: bool, birth: ms, clipT: number (-1 none), hl: 0..1, group: 0..3, key }
   */
  function add(pts, style, flat = null) {
    const m = pts.length / 3 - 1;
    if (m < 1) return;
    ensure(n + m);
    let total = 0;
    const seg = new Float32Array(m);
    for (let i = 0; i < m; i++) {
      const dx = pts[i * 3 + 3] - pts[i * 3], dy = pts[i * 3 + 4] - pts[i * 3 + 1], dz = pts[i * 3 + 5] - pts[i * 3 + 2];
      seg[i] = Math.sqrt(dx * dx + dy * dy + dz * dz); total += seg[i];
    }
    const start = n;
    const [r, g, b] = style.color, dash = style.dash;
    let acc = 0;
    for (let i = 0; i < m; i++, n++) {
      arr.aA.set(pts.subarray(i * 3, i * 3 + 3), n * 3);
      arr.aB.set(pts.subarray(i * 3 + 3, i * 3 + 6), n * 3);
      if (flat) { arr.aF[n * 4] = flat[i * 2]; arr.aF[n * 4 + 1] = flat[i * 2 + 1]; arr.aF[n * 4 + 2] = flat[i * 2 + 2]; arr.aF[n * 4 + 3] = flat[i * 2 + 3]; }
      else { arr.aF[n * 4] = pts[i * 3]; arr.aF[n * 4 + 1] = pts[i * 3 + 1]; arr.aF[n * 4 + 2] = pts[i * 3 + 3]; arr.aF[n * 4 + 3] = pts[i * 3 + 4]; }
      arr.aColor[n * 4] = r; arr.aColor[n * 4 + 1] = g; arr.aColor[n * 4 + 2] = b; arr.aColor[n * 4 + 3] = style.alpha;
      arr.aStyle[n * 4] = style.width; arr.aStyle[n * 4 + 1] = dash ? dash[0] : 0; arr.aStyle[n * 4 + 2] = dash ? dash[1] : 0; arr.aStyle[n * 4 + 3] = style.fade === false ? 0 : 1;
      arr.aRange[n * 4] = total ? acc / total : 0; arr.aRange[n * 4 + 2] = acc;
      acc += seg[i];
      arr.aRange[n * 4 + 1] = total ? acc / total : 1; arr.aRange[n * 4 + 3] = acc;
      arr.aMeta[n * 3] = style.birth ?? -1e9; arr.aMeta[n * 3 + 1] = style.clipT ?? -1; arr.aMeta[n * 3 + 2] = style.group || 0;
      arr.aHl[n] = style.hl || 0;
    }
    if (style.key != null) ranges.set(style.key, [start, m]);
  }

  function end() {
    geo.instanceCount = n;
    for (const name of Object.keys(ATTRS)) { attrs[name].needsUpdate = true; attrs[name].addUpdateRange(0, Math.max(1, n) * ATTRS[name]); }
  }

  /** Update highlight values without rebuilding. hl(key) -> 0..1 */
  function setHighlight(hl) {
    for (const [key, [s, c]] of ranges) { const v = hl(key) || 0; for (let i = s; i < s + c; i++) arr.aHl[i] = v; }
    attrs.aHl.needsUpdate = true; attrs.aHl.addUpdateRange(0, Math.max(1, n));
  }

  return {
    mesh, begin, add, end, setHighlight,
    get count() { return n; },
    setView(w, h, dpr) { mat.uniforms.uRes.value.set(w, h); mat.uniforms.uDpr.value = dpr; },
    setTime(ms) { mat.uniforms.uTime.value = ms; },
    setClip(t) { mat.uniforms.uClip.value = t; },
    setMorph(st) { const u = mat.uniforms; u.uMorph.value = st.m; u.uRot.value = st.rot; u.uK.value = st.k; },
    /** alpha per group: always, helix only, flat only, year rings */
    setGroups(a, b, c, d) { mat.uniforms.uGroupA.value.set(a, b, c, d); },
    dispose() { geo.dispose(); mat.dispose(); },
  };
}
