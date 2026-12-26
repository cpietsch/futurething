// Instanced 3D graph edges and directional SDF arrowheads (two draw calls total).
// Edges are extruded in screen space for crisp consistent widths at any DPR.
// Arrowheads project their 3D tangent direction into screen space so they always point accurately.

import * as THREE from 'three';

const edgeVert = /* glsl */`
attribute vec3 aA;
attribute vec3 aB;
attribute vec4 aColor;
attribute vec3 aStyle; // width css px, dash on, dash off
attribute vec4 aRange; // uA, uB, distA, distB
attribute vec2 aMeta;  // birth ms, group (0 normal, 1 dimmed-by-default e.g. board varies)
attribute float aHl;
uniform vec2 uRes;
uniform float uDpr;
uniform float uDim;
uniform float uHelix;
uniform float uCenterZ;
uniform float uSqueeze;
varying float vAcross;
varying float vHalf;
varying float vDist;
varying float vU;
varying float vAlpha;
varying vec3 vColor;
varying vec2 vDash;
varying float vBirth;
void main() {
  vec4 mva = modelViewMatrix * vec4(aA, 1.0);
  vec4 mvb = modelViewMatrix * vec4(aB, 1.0);
  vec4 ca = projectionMatrix * mva;
  vec4 cb = projectionMatrix * mvb;
  vec2 sa = ca.xy / ca.w * uRes * 0.5;
  vec2 sb = cb.xy / cb.w * uRes * 0.5;
  vec2 dir = sb - sa;
  float L = length(dir);
  dir = L > 1e-4 ? dir / L : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float w = aStyle.x * (1.0 + 0.55 * aHl) * uDpr;
  float halfW = w * 0.5 + 1.0;
  vec4 c = mix(ca, cb, position.x);
  c.xy += (nrm * position.y * halfW + dir * (position.x * 2.0 - 1.0) * 0.5) * c.w / (uRes * 0.5);
  gl_Position = c;
  vAcross = position.y * halfW;
  vHalf = w * 0.5;
  vDist = mix(aRange.z, aRange.w, position.x);
  vU = mix(aRange.x, aRange.y, position.x);
  float mz = mix(mva.z, mvb.z, position.x) - uCenterZ;
  float front = smoothstep(-140.0, 90.0, mz / uSqueeze);
  float depthK = mix(1.0, mix(0.28, 1.0, front), uHelix * (1.0 - aHl));
  float dimK = mix(1.0, 0.22, uDim * (1.0 - aHl));
  float groupK = aMeta.y > 0.5 ? mix(0.28, 1.0, aHl) : 1.0;
  vAlpha = mix(aColor.a * dimK * groupK * depthK, 1.0, aHl);
  vColor = aColor.rgb;
  vDash = aStyle.yz;
  vBirth = aMeta.x;
}`;

const edgeFrag = /* glsl */`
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

const arrowVert = /* glsl */`
attribute vec3 aTip;
attribute vec3 aDir;
attribute vec4 aColor;
attribute vec4 aMeta; // sizePx, birthMs, hl, group
uniform vec2 uRes;
uniform float uDpr;
uniform float uDim;
uniform float uTime;
uniform float uHelix;
uniform float uCenterZ;
uniform float uSqueeze;
varying vec2 vLocal;
varying float vAlpha;
varying vec3 vColor;
void main() {
  vec4 mvTip = modelViewMatrix * vec4(aTip, 1.0);
  vec4 ct = projectionMatrix * mvTip;
  vec4 ct2 = projectionMatrix * modelViewMatrix * vec4(aTip + normalize(length(aDir) > 1e-5 ? aDir : vec3(0.0, -1.0, 0.0)) * 2.0, 1.0);
  vec2 s0 = ct.xy / ct.w * uRes * 0.5;
  vec2 s1 = ct2.xy / ct2.w * uRes * 0.5;
  vec2 dir = s1 - s0;
  float L = length(dir);
  dir = L > 1e-4 ? dir / L : vec2(0.0, -1.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float prog = clamp((uTime - aMeta.y) / 420.0, 0.0, 1.0);
  float show = smoothstep(0.75, 1.0, prog);
  float hl = aMeta.z;
  float sizePx = aMeta.x * (1.0 + 0.28 * hl) * uDpr;
  float lx = position.x;
  float ly = position.y;
  vec2 offset = (dir * (lx * sizePx) + nrm * (ly * sizePx));
  ct.xy += offset * ct.w / (uRes * 0.5);
  gl_Position = ct;
  vLocal = vec2(lx, ly);
  float front = smoothstep(-140.0, 90.0, (mvTip.z - uCenterZ) / uSqueeze);
  float depthK = mix(1.0, mix(0.28, 1.0, front), uHelix * (1.0 - hl));
  float dimK = mix(1.0, 0.22, uDim * (1.0 - hl));
  float groupK = aMeta.w > 0.5 ? mix(0.28, 1.0, hl) : 1.0;
  vAlpha = mix(aColor.a * dimK * groupK * depthK, 1.0, hl) * show;
  vColor = aColor.rgb;
}`;

const arrowFrag = /* glsl */`
varying vec2 vLocal;
varying float vAlpha;
varying vec3 vColor;
void main() {
  float t = -vLocal.x;
  if (t < -0.15 || t > 1.15) discard;
  float halfH = max(0.0, t) * 0.52;
  float dSide = abs(vLocal.y) - halfH;
  float dBase = t - 1.0;
  float dTip = -t;
  float d = max(dSide, max(dBase, dTip));
  float fw = max(fwidth(d), 1e-4);
  float cov = clamp(0.5 - d / fw, 0.0, 1.0);
  float a = vAlpha * cov;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vColor, a);
}`;

const EDGE_ATTRS = { aA: 3, aB: 3, aColor: 4, aStyle: 3, aRange: 4, aMeta: 2, aHl: 1 };
const ARROW_ATTRS = { aTip: 3, aDir: 3, aColor: 4, aMeta: 4 };

/**
 * Trim a 3D polyline's end back by `trimDist` world units so the arrowhead stops cleanly
 * outside the target node glyph. Returns { pts, tip: [x, y, z], dir: [dx, dy, dz] }.
 */
export function trimPolylineEnd(pts, trimDist) {
  const n = pts.length / 3;
  if (n < 2 || trimDist <= 0) {
    const i = Math.max(0, (n - 1) * 3);
    const j = Math.max(0, i - 3);
    const dx = pts[i] - pts[j], dy = pts[i + 1] - pts[j + 1], dz = pts[i + 2] - pts[j + 2];
    const len = Math.hypot(dx, dy, dz) || 1;
    return { pts, tip: [pts[i] || 0, pts[i + 1] || 0, pts[i + 2] || 0], dir: [dx / len, dy / len, dz / len] };
  }
  let rem = trimDist;
  for (let i = n - 1; i >= 1; i--) {
    const x1 = pts[i * 3], y1 = pts[i * 3 + 1], z1 = pts[i * 3 + 2];
    const x0 = pts[(i - 1) * 3], y0 = pts[(i - 1) * 3 + 1], z0 = pts[(i - 1) * 3 + 2];
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    const segLen = Math.hypot(dx, dy, dz);
    if (segLen >= rem && segLen > 1e-4) {
      const u = (segLen - rem) / segLen;
      const tx = x0 + dx * u, ty = y0 + dy * u, tz = z0 + dz * u;
      const out = new Float32Array((i + 1) * 3);
      out.set(pts.subarray(0, i * 3), 0);
      out[i * 3] = tx; out[i * 3 + 1] = ty; out[i * 3 + 2] = tz;
      return { pts: out, tip: [tx, ty, tz], dir: [dx / segLen, dy / segLen, dz / segLen] };
    }
    rem -= segLen;
  }
  const dx = pts[(n - 1) * 3] - pts[0], dy = pts[(n - 1) * 3 + 1] - pts[1], dz = pts[(n - 1) * 3 + 2] - pts[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  return { pts: new Float32Array(0), tip: [pts[0], pts[1], pts[2]], dir: [dx / len, dy / len, dz / len] };
}

export function createEdges({ renderOrder = 1 } = {}) {
  const group = new THREE.Group();

  const eGeo = new THREE.InstancedBufferGeometry();
  eGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
  eGeo.setIndex([0, 1, 2, 0, 2, 3]);
  let eCap = 0, eN = 0;
  const eArr = {}, eAttrs = {};
  function ensureE(need) {
    if (need <= eCap) return;
    const nc = Math.max(256, 1 << Math.ceil(Math.log2(need)));
    if (eCap) eGeo.dispose();
    for (const [name, size] of Object.entries(EDGE_ATTRS)) {
      const a = new Float32Array(nc * size);
      if (eArr[name]) a.set(eArr[name].subarray(0, eN * size));
      eArr[name] = a;
      eAttrs[name] = new THREE.InstancedBufferAttribute(a, size);
      eAttrs[name].setUsage(THREE.DynamicDrawUsage);
      eGeo.setAttribute(name, eAttrs[name]);
    }
    eCap = nc;
  }
  ensureE(256);

  const eMat = new THREE.ShaderMaterial({
    vertexShader: edgeVert,
    fragmentShader: edgeFrag,
    uniforms: {
      uRes: { value: new THREE.Vector2(1, 1) },
      uDpr: { value: 1 },
      uTime: { value: 0 },
      uDim: { value: 0 },
      uHelix: { value: 0 },
      uCenterZ: { value: 0 },
      uSqueeze: { value: 1 },
    },
    transparent: true,
    depthWrite: false,
    depthTest: false,
  });
  const eMesh = new THREE.Mesh(eGeo, eMat);
  eMesh.frustumCulled = false;
  eMesh.renderOrder = renderOrder;

  const aGeo = new THREE.InstancedBufferGeometry();
  aGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    -1.15, -0.65, 0,
    0.15, -0.65, 0,
    0.15, 0.65, 0,
    -1.15, 0.65, 0,
  ]), 3));
  aGeo.setIndex([0, 1, 2, 0, 2, 3]);
  let aCap = 0, aN = 0;
  const aArr = {}, aAttrs = {};
  function ensureA(need) {
    if (need <= aCap) return;
    const nc = Math.max(128, 1 << Math.ceil(Math.log2(need)));
    if (aCap) aGeo.dispose();
    for (const [name, size] of Object.entries(ARROW_ATTRS)) {
      const a = new Float32Array(nc * size);
      if (aArr[name]) a.set(aArr[name].subarray(0, aN * size));
      aArr[name] = a;
      aAttrs[name] = new THREE.InstancedBufferAttribute(a, size);
      aAttrs[name].setUsage(THREE.DynamicDrawUsage);
      aGeo.setAttribute(name, aAttrs[name]);
    }
    aCap = nc;
  }
  ensureA(128);

  const aMat = new THREE.ShaderMaterial({
    vertexShader: arrowVert,
    fragmentShader: arrowFrag,
    uniforms: {
      uRes: { value: new THREE.Vector2(1, 1) },
      uDpr: { value: 1 },
      uTime: { value: 0 },
      uDim: { value: 0 },
      uHelix: { value: 0 },
      uCenterZ: { value: 0 },
      uSqueeze: { value: 1 },
    },
    transparent: true,
    depthWrite: false,
    depthTest: false,
  });
  const aMesh = new THREE.Mesh(aGeo, aMat);
  aMesh.frustumCulled = false;
  aMesh.renderOrder = renderOrder + 1;

  group.add(eMesh, aMesh);

  const edgeRanges = new Map();
  const arrowIndex = new Map();

  function begin() {
    eN = 0;
    aN = 0;
    edgeRanges.clear();
    arrowIndex.clear();
  }

  /** Add a 3D edge curve (Float32Array of xyz triples) with optional arrowhead. */
  function add(rawPts, style, arrow = null) {
    let pts = rawPts;
    if (arrow) {
      const trimmed = trimPolylineEnd(rawPts, arrow.trimWorld || 0);
      pts = trimmed.pts;
      if (rawPts.length >= 6) {
        ensureA(aN + 1);
        aArr.aTip[aN * 3] = trimmed.tip[0];
        aArr.aTip[aN * 3 + 1] = trimmed.tip[1];
        aArr.aTip[aN * 3 + 2] = trimmed.tip[2];
        aArr.aDir[aN * 3] = trimmed.dir[0];
        aArr.aDir[aN * 3 + 1] = trimmed.dir[1];
        aArr.aDir[aN * 3 + 2] = trimmed.dir[2];
        aArr.aColor.set([style.color[0], style.color[1], style.color[2], style.alpha], aN * 4);
        aArr.aMeta.set([arrow.sizePx || 7.5, style.birth ?? -1e9, style.hl || 0, style.group || 0], aN * 4);
        if (style.key != null) {
          const list = arrowIndex.get(style.key);
          if (list) list.push(aN); else arrowIndex.set(style.key, [aN]);
        }
        aN++;
      }
    }
    const m = pts.length / 3 - 1;
    if (m < 1) return;
    ensureE(eN + m);
    let total = 0;
    const seg = new Float32Array(m);
    for (let i = 0; i < m; i++) {
      seg[i] = Math.hypot(
        pts[i * 3 + 3] - pts[i * 3],
        pts[i * 3 + 4] - pts[i * 3 + 1],
        pts[i * 3 + 5] - pts[i * 3 + 2],
      );
      total += seg[i];
    }
    const start = eN;
    const [r, g, b] = style.color;
    const dash = style.dash;
    let acc = 0;
    for (let i = 0; i < m; i++, eN++) {
      eArr.aA.set(pts.subarray(i * 3, i * 3 + 3), eN * 3);
      eArr.aB.set(pts.subarray(i * 3 + 3, i * 3 + 6), eN * 3);
      eArr.aColor.set([r, g, b, style.alpha], eN * 4);
      eArr.aStyle.set([style.width || 1.2, dash ? dash[0] : 0, dash ? dash[1] : 0], eN * 3);
      eArr.aRange[eN * 4] = total ? acc / total : 0;
      eArr.aRange[eN * 4 + 2] = acc;
      acc += seg[i];
      eArr.aRange[eN * 4 + 1] = total ? acc / total : 1;
      eArr.aRange[eN * 4 + 3] = acc;
      eArr.aMeta[eN * 2] = style.birth ?? -1e9;
      eArr.aMeta[eN * 2 + 1] = style.group || 0;
      eArr.aHl[eN] = style.hl || 0;
    }
    if (style.key != null) edgeRanges.set(style.key, [start, m]);
  }

  function end() {
    eGeo.instanceCount = eN;
    for (const name of Object.keys(EDGE_ATTRS)) {
      eAttrs[name].needsUpdate = true;
      eAttrs[name].addUpdateRange(0, Math.max(1, eN) * EDGE_ATTRS[name]);
    }
    aGeo.instanceCount = aN;
    for (const name of Object.keys(ARROW_ATTRS)) {
      aAttrs[name].needsUpdate = true;
      aAttrs[name].addUpdateRange(0, Math.max(1, aN) * ARROW_ATTRS[name]);
    }
  }

  function setHighlight(hl) {
    for (const [key, [s, c]] of edgeRanges) {
      const v = hl(key) || 0;
      for (let i = s; i < s + c; i++) eArr.aHl[i] = v;
    }
    eAttrs.aHl.needsUpdate = true;
    eAttrs.aHl.addUpdateRange(0, Math.max(1, eN));
    for (const [key, list] of arrowIndex) {
      const v = hl(key) || 0;
      for (const i of list) aArr.aMeta[i * 4 + 2] = v;
    }
    aAttrs.aMeta.needsUpdate = true;
    aAttrs.aMeta.addUpdateRange(0, Math.max(1, aN) * 4);
  }

  return {
    group, begin, add, end, setHighlight,
    get count() { return eN; },
    get arrowCount() { return aN; },
    setDepth(helix, centerZ, squeeze) {
      for (const { uniforms } of [eMat, aMat]) {
        uniforms.uHelix.value = helix;
        uniforms.uCenterZ.value = centerZ;
        uniforms.uSqueeze.value = squeeze;
      }
    },
    setDim(v) {
      eMat.uniforms.uDim.value = v;
      aMat.uniforms.uDim.value = v;
    },
    setView(w, h, dpr) {
      eMat.uniforms.uRes.value.set(w, h);
      eMat.uniforms.uDpr.value = dpr;
      aMat.uniforms.uRes.value.set(w, h);
      aMat.uniforms.uDpr.value = dpr;
    },
    setTime(ms) {
      eMat.uniforms.uTime.value = ms;
      aMat.uniforms.uTime.value = ms;
    },
    dispose() {
      eGeo.dispose(); eMat.dispose();
      aGeo.dispose(); aMat.dispose();
    },
  };
}
