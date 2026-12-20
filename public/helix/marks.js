// Node marks as camera-facing billboards drawn with signed distances in the fragment shader:
//   kind 0: a small sphere cut into horizontal slices (like the strands), painter's order
//   kind 1: a solid dot with a ground-coloured keyline (the idea, beads on the strands, ports)
// plus an optional ring (idea ring, gold "preferred" ring, selection ring). One draw call.
// Arrivals grow in over ~400ms from `birth`; highlight can be updated without a rebuild.

import * as THREE from 'three';
import { rgb, TOKENS } from './geometry.js';

const vert = /* glsl */`
attribute vec3 aPos;
attribute vec4 aShape;   // size (world radius), kind, dashed, lift (world units toward camera)
attribute vec4 aStroke;  // rgb, alpha
attribute vec4 aFill;    // rgb (dot fill), keyline width
attribute vec4 aRing;    // rgb, alpha
attribute vec3 aRingR;   // ring radius (world), ring width css px, ring dashed
attribute vec4 aMeta;    // birth ms, highlight, alpha, scale (folding in and out of a cluster)
uniform float uTime;
uniform float uMotion;
uniform float uMorph;
varying vec2 vP;
varying float vSize;
varying float vKind;
varying float vDash;
varying vec4 vStroke;
varying vec4 vFill;
varying vec4 vRing;
varying vec3 vRingR;
varying float vFront;
varying float vGrow;
varying float vHl;
void main() {
  float g = uMotion > 0.5 ? clamp((uTime - aMeta.x) / 400.0, 0.0, 1.0) : 1.0;
  g = 1.0 - pow(1.0 - g, 3.0);
  vGrow = g * aMeta.z;
  vec4 mv = modelViewMatrix * vec4(aPos, 1.0);
  mv.z += aShape.w;
  float ext = max(aShape.x + aFill.w, aRingR.x) + 3.0;
  vP = position.xy * ext;
  mv.xy += vP * max(g * aMeta.w, 0.001);
  gl_Position = projectionMatrix * mv;
  vSize = aShape.x; vKind = aShape.y; vDash = aShape.z;
  vStroke = aStroke; vFill = aFill; vRing = aRing; vRingR = aRingR; vHl = aMeta.y;
  vec4 wp = modelMatrix * vec4(aPos, 1.0);
  vFront = mix(smoothstep(-0.4, 0.2, wp.z / 150.0), 1.0, uMorph);
}`;

const frag = /* glsl */`
uniform vec3 uGround;
uniform float uDpr;
uniform float uSinE;
uniform float uCosE;
varying vec2 vP;
varying float vSize;
varying float vKind;
varying float vDash;
varying vec4 vStroke;
varying vec4 vFill;
varying vec4 vRing;
varying vec3 vRingR;
varying float vFront;
varying float vGrow;
varying float vHl;
float band(float dpx, float hw) { return clamp(hw + 0.5 - abs(dpx), 0.0, 1.0); }
void main() {
  vec3 col = uGround;
  float alpha = 0.0;
  float fw = max(length(fwidth(vP)) * 0.7071, 1e-4);   // world units per device px
  float sa = vStroke.a * mix(0.45, 1.0, max(vFront, vHl));
  sa = mix(sa, 1.0, vHl);
  if (vKind < 0.5) {
    // sliced sphere: k horizontal slices, top to bottom; later slices paint over earlier ones
    float r = vSize;
    int k = r >= 9.0 ? 7 : (r >= 5.5 ? 5 : 3);
    for (int i = 0; i < 7; i++) {
      if (i >= k) break;
      float h = r * (1.0 - 2.0 * (float(i) + 0.5) / float(k));
      float a = sqrt(max(r * r - h * h, 0.01));
      float b = max(a * uSinE, 0.6);
      vec2 q = vec2(vP.x / a, (vP.y - h * uCosE) / b);
      float f = length(q) - 1.0;
      float fwf = max(fwidth(f), 1e-4);
      float dpx = f / fwf;
      float inside = clamp(0.5 - dpx, 0.0, 1.0);
      float s = band(dpx + 0.45 * uDpr, 0.45 * uDpr + 0.05 * vHl * uDpr);
      if (vDash > 0.5) s *= step(0.5, fract(atan(q.y, q.x) * max(2.0, floor(a * 0.55)) / 6.2831853));
      col = mix(col, uGround, inside);
      alpha = max(alpha, inside);
      col = mix(col, vStroke.rgb, s * sa);
      alpha = max(alpha, s * sa);
    }
  } else {
    // solid dot with a ground keyline around it
    float d = length(vP);
    float dpx = (d - vSize) / fw;
    float fill = clamp(0.5 - dpx, 0.0, 1.0);
    float outer = clamp(0.5 - (d - vSize - vFill.w) / fw, 0.0, 1.0);
    col = mix(uGround, vFill.rgb, fill);
    alpha = outer;
  }
  if (vRing.a > 0.0) {
    float d = length(vP);
    float hw = 0.5 * vRingR.y * uDpr;
    float s = band((d - vRingR.x) / fw, hw);
    if (vRingR.z > 0.5) s *= step(0.5, fract(atan(vP.y, vP.x) * 9.0 / 6.2831853));
    col = mix(col, vRing.rgb, s * vRing.a);
    alpha = max(alpha, s * vRing.a);
  }
  alpha *= smoothstep(0.0, 0.6, vGrow) * min(1.0, vGrow * 1.6);
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(col, alpha);
}`;

const ATTRS = { aPos: 3, aShape: 4, aStroke: 4, aFill: 4, aRing: 4, aRingR: 3, aMeta: 4 };

export function createMarks() {
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  let cap = 0, n = 0;
  const arr = {}, attrs = {};
  function ensure(need) {
    if (need <= cap) return;
    const nc = Math.max(128, 1 << Math.ceil(Math.log2(need)));
    if (cap) geo.dispose(); // three caches the first instance count: set the larger buffers up afresh
    for (const [name, size] of Object.entries(ATTRS)) {
      const a = new Float32Array(nc * size);
      if (arr[name]) a.set(arr[name].subarray(0, n * size));
      arr[name] = a; attrs[name] = new THREE.InstancedBufferAttribute(a, size); attrs[name].setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(name, attrs[name]);
    }
    cap = nc;
  }
  ensure(128);
  const mat = new THREE.ShaderMaterial({
    vertexShader: vert, fragmentShader: frag,
    uniforms: {
      uTime: { value: 0 }, uMotion: { value: 1 }, uMorph: { value: 0 }, uDpr: { value: 1 }, uSinE: { value: 0.3 }, uCosE: { value: 0.95 },
      uGround: { value: new THREE.Color().fromArray(rgb(TOKENS.ground)) },
    },
    transparent: true, depthWrite: true, depthTest: true,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  const index = new Map(); // key -> [instance indices]
  const srcs = [];          // per instance: what place() needs to position it

  function begin() { n = 0; index.clear(); srcs.length = 0; }
  /**
   * m: { src, size, kind: 0|1, dashed, lift, stroke: [r,g,b,a], fill: [r,g,b], keyline,
   *      ring: [r,g,b,a] | null, ringR, ringW, ringDash, birth, hl, key }
   * src: anything; place(fn) asks fn(src, out) for its world position each time the view moves.
   */
  function add(m) {
    ensure(n + 1);
    srcs[n] = m.src;
    arr.aShape.set([m.size, m.kind || 0, m.dashed ? 1 : 0, m.lift || 0], n * 4);
    arr.aStroke.set(m.stroke || [1, 1, 1, 1], n * 4);
    const f = m.fill || [1, 1, 1];
    arr.aFill.set([f[0], f[1], f[2], m.keyline || 0], n * 4);
    arr.aRing.set(m.ring || [0, 0, 0, 0], n * 4);
    arr.aRingR.set([m.ringR || 0, m.ringW || 1, m.ringDash ? 1 : 0], n * 3);
    arr.aMeta.set([m.birth ?? -1e9, m.hl || 0, 1, 1], n * 4);
    if (m.key != null) { const l = index.get(m.key); if (l) l.push(n); else index.set(m.key, [n]); }
    n++;
  }
  function end() {
    geo.instanceCount = n;
    for (const name of Object.keys(ATTRS)) { attrs[name].needsUpdate = true; attrs[name].addUpdateRange(0, Math.max(1, n) * ATTRS[name]); }
  }
  function setHighlight(hl) {
    for (const [key, list] of index) { const v = hl(key) || 0; for (const i of list) arr.aMeta[i * 4 + 1] = v; }
    attrs.aMeta.needsUpdate = true; attrs.aMeta.addUpdateRange(0, Math.max(1, n) * 4);
  }
  /** Position every instance: fn(src, out[3]) writes world xyz and returns [alpha, scale] or undefined. */
  const tmp = [0, 0, 0];
  function place(fn) {
    for (let i = 0; i < n; i++) {
      const k = fn(srcs[i], tmp);
      arr.aPos[i * 3] = tmp[0]; arr.aPos[i * 3 + 1] = tmp[1]; arr.aPos[i * 3 + 2] = tmp[2];
      arr.aMeta[i * 4 + 2] = k ? k[0] : 1; arr.aMeta[i * 4 + 3] = k ? k[1] : 1;
    }
    attrs.aPos.needsUpdate = true; attrs.aPos.addUpdateRange(0, Math.max(1, n) * 3);
    attrs.aMeta.needsUpdate = true; attrs.aMeta.addUpdateRange(0, Math.max(1, n) * 4);
  }
  return {
    mesh, begin, add, end, setHighlight, place,
    setMorph(m) { mat.uniforms.uMorph.value = m; },
    get count() { return n; },
    setTime(ms) { mat.uniforms.uTime.value = ms; },
    setMotion(on) { mat.uniforms.uMotion.value = on ? 1 : 0; },
    setDpr(d) { mat.uniforms.uDpr.value = d; },
    setElevation(e) { mat.uniforms.uSinE.value = Math.sin(e); mat.uniforms.uCosE.value = Math.cos(e); },
    dispose() { geo.dispose(); mat.dispose(); },
  };
}
