// Instanced SDF node glyphs rendered as crisp camera-facing billboards in both Graph (2D)
// and Helix (3D) views (one draw call).
// Semantic shapes:
//   0: circle (claims, consequences, options, hypotheses, scenarios, actions, wildcards...)
//   1: double-ringed bright disc (root idea)
//   2: diamond (assumptions / premises)
//   3: rounded square (signals, drivers, stakeholders, criteria)
//   4: cluster bubble (hollow circle + dashed outer ring)

import * as THREE from 'three';
import { rgb, TOKENS } from './look.js';

const vert = /* glsl */`
attribute vec3 aPos;
attribute vec4 aShape;  // radius (world), shapeKind (0..4), dashed (0/1), zOffset
attribute vec4 aColor;  // rgb, alpha
attribute vec4 aRing;   // rgb, alpha
attribute vec3 aRingR;  // ring radius (world), ring width css px, ring dashed
attribute vec4 aMeta;   // birth ms, highlight (0..1), alpha, scale
uniform float uTime;
uniform float uMotion;
uniform float uHelix;
uniform float uCenterZ;
varying vec2 vP;
varying float vSize;
varying float vKind;
varying float vDash;
varying vec4 vColor;
varying vec4 vRing;
varying vec3 vRingR;
varying float vGrow;
varying float vHl;
varying float vDepth;
void main() {
  float g = uMotion > 0.5 ? clamp((uTime - aMeta.x) / 360.0, 0.0, 1.0) : 1.0;
  g = 1.0 - pow(1.0 - g, 3.0);
  vGrow = g * aMeta.z;
  float ext = max(aShape.x * 1.45, aRingR.x) + 4.0;
  vP = position.xy * ext;
  vec4 mv = modelViewMatrix * vec4(aPos, 1.0);
  float front = smoothstep(-140.0, 90.0, mv.z - uCenterZ);
  vDepth = mix(1.0, mix(0.32, 1.0, front), uHelix * (1.0 - aMeta.y));
  mv.xy += vP * max(g * aMeta.w, 0.001);
  mv.z += aShape.w;
  gl_Position = projectionMatrix * mv;
  vSize = aShape.x;
  vKind = aShape.y;
  vDash = aShape.z;
  vColor = aColor;
  vRing = aRing;
  vRingR = aRingR;
  vHl = aMeta.y;
}`;

const frag = /* glsl */`
uniform vec3 uGround;
uniform vec3 uSurface;
uniform float uDpr;
uniform float uDim;
varying vec2 vP;
varying float vSize;
varying float vKind;
varying float vDash;
varying vec4 vColor;
varying vec4 vRing;
varying vec3 vRingR;
varying float vGrow;
varying float vHl;
varying float vDepth;

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float sdDiamond(vec2 p, float s) {
  float c = 0.70710678;
  vec2 rp = vec2(c * p.x - c * p.y, c * p.x + c * p.y);
  return sdRoundBox(rp, vec2(s * 0.82), s * 0.08);
}

void main() {
  float fw = max(length(fwidth(vP)) * 0.7071, 1e-4);
  float dimK = mix(1.0, 0.34, uDim * (1.0 - vHl)) * vDepth;
  float strokeW = (1.55 + 0.45 * vHl) * uDpr;
  vec3 col = uGround;
  float alpha = 0.0;

  if (vKind < 0.5) {
    float d = length(vP) - vSize;
    float dpx = d / fw;
    float inside = clamp(0.5 - dpx, 0.0, 1.0);
    float ring = clamp(strokeW * 0.5 + 0.5 - abs(dpx + strokeW * 0.25), 0.0, 1.0);
    if (vDash > 0.5) ring *= step(0.45, fract(atan(vP.y, vP.x) * 8.0 / 6.2831853));
    col = mix(col, uSurface, inside);
    alpha = max(alpha, inside * 0.96);
    if (vHl > 0.65) {
      float core = clamp(0.5 - (length(vP) - vSize * 0.36) / fw, 0.0, 1.0);
      col = mix(col, vColor.rgb, core * 0.85);
    }
    col = mix(col, vColor.rgb, ring * vColor.a);
    alpha = max(alpha, ring * vColor.a);
  } else if (vKind < 1.5) {
    float d = length(vP);
    float core = clamp(0.5 - (d - vSize * 0.62) / fw, 0.0, 1.0);
    float keyline = clamp(0.5 - (d - vSize * 0.9) / fw, 0.0, 1.0);
    float outer = clamp(0.65 * uDpr + 0.5 - abs((d - vSize * 1.15) / fw), 0.0, 1.0);
    col = mix(col, uGround, keyline);
    alpha = max(alpha, keyline);
    col = mix(col, vColor.rgb, core);
    alpha = max(alpha, core);
    col = mix(col, vColor.rgb, outer * 0.95);
    alpha = max(alpha, outer * 0.95);
  } else if (vKind < 2.5) {
    float d = sdDiamond(vP, vSize * 1.08);
    float dpx = d / fw;
    float inside = clamp(0.5 - dpx, 0.0, 1.0);
    float ring = clamp(strokeW * 0.5 + 0.5 - abs(dpx + strokeW * 0.25), 0.0, 1.0);
    if (vDash > 0.5) ring *= step(0.45, fract(atan(vP.y, vP.x) * 8.0 / 6.2831853));
    col = mix(col, uSurface, inside);
    alpha = max(alpha, inside * 0.96);
    col = mix(col, vColor.rgb, ring * vColor.a);
    alpha = max(alpha, ring * vColor.a);
  } else if (vKind < 3.5) {
    float d = sdRoundBox(vP, vec2(vSize * 0.92), vSize * 0.28);
    float dpx = d / fw;
    float inside = clamp(0.5 - dpx, 0.0, 1.0);
    float ring = clamp(strokeW * 0.5 + 0.5 - abs(dpx + strokeW * 0.25), 0.0, 1.0);
    if (vDash > 0.5) ring *= step(0.45, fract(atan(vP.y, vP.x) * 8.0 / 6.2831853));
    col = mix(col, uSurface, inside);
    alpha = max(alpha, inside * 0.96);
    col = mix(col, vColor.rgb, ring * vColor.a);
    alpha = max(alpha, ring * vColor.a);
  } else {
    float d = length(vP) - vSize;
    float dpx = d / fw;
    float inside = clamp(0.5 - dpx, 0.0, 1.0);
    float ring = clamp(0.75 * uDpr + 0.5 - abs(dpx), 0.0, 1.0);
    float outer = clamp(0.55 * uDpr + 0.5 - abs((length(vP) - (vSize + 4.5)) / fw), 0.0, 1.0);
    outer *= step(0.45, fract(atan(vP.y, vP.x) * 10.0 / 6.2831853));
    col = mix(col, uGround, inside * 0.92);
    alpha = max(alpha, inside * 0.92);
    col = mix(col, vColor.rgb, ring * vColor.a);
    alpha = max(alpha, ring * vColor.a);
    col = mix(col, vColor.rgb, outer * 0.45);
    alpha = max(alpha, outer * 0.45);
  }

  if (vRing.a > 0.0) {
    float d = length(vP);
    float hw = 0.5 * vRingR.y * uDpr;
    float s = clamp(hw + 0.5 - abs((d - vRingR.x) / fw), 0.0, 1.0);
    if (vRingR.z > 0.5) s *= step(0.45, fract(atan(vP.y, vP.x) * 10.0 / 6.2831853));
    col = mix(col, vRing.rgb, s * vRing.a);
    alpha = max(alpha, s * vRing.a);
  }

  alpha *= dimK * smoothstep(0.0, 0.6, vGrow) * min(1.0, vGrow * 1.6);
  if (alpha < 0.01) discard;
  gl_FragColor = vec4(col, alpha);
}`;

const ATTRS = { aPos: 3, aShape: 4, aColor: 4, aRing: 4, aRingR: 3, aMeta: 4 };

export function createNodes({ renderOrder = 3 } = {}) {
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  let cap = 0, n = 0;
  const arr = {}, attrs = {};

  function ensure(need) {
    if (need <= cap) return;
    const nc = Math.max(128, 1 << Math.ceil(Math.log2(need)));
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
  ensure(128);

  const mat = new THREE.ShaderMaterial({
    vertexShader: vert,
    fragmentShader: frag,
    uniforms: {
      uTime: { value: 0 },
      uMotion: { value: 1 },
      uDpr: { value: 1 },
      uDim: { value: 0 },
      uHelix: { value: 0 },
      uCenterZ: { value: 0 },
      uGround: { value: new THREE.Color().fromArray(rgb(TOKENS.ground)) },
      uSurface: { value: new THREE.Color().fromArray(rgb(TOKENS.surface)) },
    },
    transparent: true,
    depthWrite: false,
    depthTest: false,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;

  const index = new Map();
  const srcs = [];

  function begin() { n = 0; index.clear(); srcs.length = 0; }

  function add(m) {
    ensure(n + 1);
    srcs[n] = m.src;
    arr.aShape.set([m.size, m.shape || 0, m.dashed ? 1 : 0, m.z || 0], n * 4);
    arr.aColor.set(m.color || [1, 1, 1, 1], n * 4);
    arr.aRing.set(m.ring || [0, 0, 0, 0], n * 4);
    arr.aRingR.set([m.ringR || 0, m.ringW || 1.2, m.ringDash ? 1 : 0], n * 3);
    arr.aMeta.set([m.birth ?? -1e9, m.hl || 0, 1, 1], n * 4);
    if (m.key != null) {
      const list = index.get(m.key);
      if (list) list.push(n); else index.set(m.key, [n]);
    }
    n++;
  }

  function end() {
    geo.instanceCount = n;
    for (const name of Object.keys(ATTRS)) {
      attrs[name].needsUpdate = true;
      attrs[name].addUpdateRange(0, Math.max(1, n) * ATTRS[name]);
    }
  }

  function setHighlight(hl) {
    for (const [key, list] of index) {
      const v = hl(key) || 0;
      for (const i of list) arr.aMeta[i * 4 + 1] = v;
    }
    attrs.aMeta.needsUpdate = true;
    attrs.aMeta.addUpdateRange(0, Math.max(1, n) * 4);
  }

  const tmp = [0, 0, 0];
  function place(fn) {
    for (let i = 0; i < n; i++) {
      const k = fn(srcs[i], tmp);
      arr.aPos[i * 3] = tmp[0];
      arr.aPos[i * 3 + 1] = tmp[1];
      arr.aPos[i * 3 + 2] = tmp[2];
      arr.aMeta[i * 4 + 2] = k ? k[0] : 1;
      arr.aMeta[i * 4 + 3] = k ? k[1] : 1;
    }
    attrs.aPos.needsUpdate = true;
    attrs.aPos.addUpdateRange(0, Math.max(1, n) * 3);
    attrs.aMeta.needsUpdate = true;
    attrs.aMeta.addUpdateRange(0, Math.max(1, n) * 4);
  }

  return {
    mesh, begin, add, end, setHighlight, place,
    get count() { return n; },
    setDepth(helix, centerZ) {
      mat.uniforms.uHelix.value = helix;
      mat.uniforms.uCenterZ.value = centerZ;
    },
    setDim(v) { mat.uniforms.uDim.value = v; },
    setTime(ms) { mat.uniforms.uTime.value = ms; },
    setMotion(on) { mat.uniforms.uMotion.value = on ? 1 : 0; },
    setDpr(d) { mat.uniforms.uDpr.value = d; },
    dispose() { geo.dispose(); mat.dispose(); },
  };
}
