// Thin lines with real widths at any devicePixelRatio: each segment is an instanced quad
// expanded in screen space (WebGL lines are always 1 device px). One draw call per ribbon set.
// Per segment: colour + alpha, width (css px), dash (world units), depth fade, a draw-in
// progress (u along the whole polyline, revealed from `birth`), a time clip (strand growth)
// and a highlight value that can be updated without rebuilding.

import * as THREE from 'three';

const vert = /* glsl */`
attribute vec3 aA;
attribute vec3 aB;
attribute vec4 aColor;
attribute vec4 aStyle;  // width css px, dash on, dash off, depth fade (0/1)
attribute vec4 aRange;  // uA, uB, distA, distB
attribute vec2 aMeta;   // birth ms, clip t (-1: never clipped)
attribute float aHl;
uniform vec2 uRes;
uniform float uDpr;
uniform float uClip;
uniform float uBack;
varying float vAcross;
varying float vHalf;
varying float vDist;
varying float vU;
varying float vAlpha;
varying vec3 vColor;
varying vec2 vDash;
varying float vBirth;
void main() {
  if (aMeta.y > uClip) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec4 ca = projectionMatrix * modelViewMatrix * vec4(aA, 1.0);
  vec4 cb = projectionMatrix * modelViewMatrix * vec4(aB, 1.0);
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
  vec4 wp = modelMatrix * vec4(mix(aA, aB, position.x), 1.0);
  float front = smoothstep(-0.35, 0.25, wp.z / 130.0);
  float fade = aStyle.w > 0.5 ? mix(uBack, 1.0, front) : 1.0;
  vAlpha = mix(aColor.a * fade, 1.0, aHl);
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

const ATTRS = { aA: 3, aB: 3, aColor: 4, aStyle: 4, aRange: 4, aMeta: 2, aHl: 1 };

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
    uniforms: { uRes: { value: new THREE.Vector2(1, 1) }, uDpr: { value: 1 }, uClip: { value: 99 }, uBack: { value: back }, uTime: { value: 0 } },
    transparent: true, depthWrite: false, depthTest: true,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;

  const ranges = new Map(); // key -> [start, count]

  /** Start a rebuild. */
  function begin() { n = 0; ranges.clear(); }

  /**
   * Add a polyline. pts: Float32Array xyz. style: { color: [r,g,b], alpha, width, dash: [on, off] | null,
   * fade: bool, birth: ms, clipT: number (-1 none), hl: 0..1, key }
   */
  function add(pts, style) {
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
      arr.aColor[n * 4] = r; arr.aColor[n * 4 + 1] = g; arr.aColor[n * 4 + 2] = b; arr.aColor[n * 4 + 3] = style.alpha;
      arr.aStyle[n * 4] = style.width; arr.aStyle[n * 4 + 1] = dash ? dash[0] : 0; arr.aStyle[n * 4 + 2] = dash ? dash[1] : 0; arr.aStyle[n * 4 + 3] = style.fade === false ? 0 : 1;
      arr.aRange[n * 4] = total ? acc / total : 0; arr.aRange[n * 4 + 2] = acc;
      acc += seg[i];
      arr.aRange[n * 4 + 1] = total ? acc / total : 1; arr.aRange[n * 4 + 3] = acc;
      arr.aMeta[n * 2] = style.birth ?? -1e9; arr.aMeta[n * 2 + 1] = style.clipT ?? -1;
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
    dispose() { geo.dispose(); mat.dispose(); },
  };
}
