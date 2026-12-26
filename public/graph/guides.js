// Instanced screen-space guide lines for Graph (2D) and Helix (3D) views:
// horizontal time/stage row lines, scenario frames, tray outline, helical rails, and time rings.
// One draw call with smooth front/back depth cueing in Helix mode.

import * as THREE from 'three';

const vert = /* glsl */`
attribute vec3 aA;
attribute vec3 aB;
attribute vec4 aColor;
attribute vec3 aStyle; // width css px, dash on, dash off
attribute vec2 aDist;  // distA, distB
uniform vec2 uRes;
uniform float uDpr;
uniform float uHelix;
uniform float uCenterZ;
uniform float uSqueeze;
varying float vAcross;
varying float vHalf;
varying float vDist;
varying vec4 vColor;
varying vec2 vDash;
varying float vDepth;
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
  float w = aStyle.x * uDpr;
  float halfW = w * 0.5 + 1.0;
  vec4 c = mix(ca, cb, position.x);
  c.xy += (nrm * position.y * halfW + dir * (position.x * 2.0 - 1.0) * 0.5) * c.w / (uRes * 0.5);
  gl_Position = c;
  vAcross = position.y * halfW;
  vHalf = w * 0.5;
  vDist = mix(aDist.x, aDist.y, position.x);
  vColor = aColor;
  vDash = aStyle.yz;
  float mz = mix(mva.z, mvb.z, position.x) - uCenterZ;
  float front = smoothstep(-140.0, 90.0, mz / uSqueeze);
  vDepth = mix(1.0, mix(0.28, 1.0, front), uHelix);
}`;

const frag = /* glsl */`
varying float vAcross;
varying float vHalf;
varying float vDist;
varying vec4 vColor;
varying vec2 vDash;
varying float vDepth;
void main() {
  float cov = clamp(vHalf + 0.5 - abs(vAcross), 0.0, 1.0);
  if (vDash.x > 0.0 && mod(vDist, vDash.x + vDash.y) > vDash.x) discard;
  float a = vColor.a * vDepth * cov;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vColor.rgb, a);
}`;

const ATTRS = { aA: 3, aB: 3, aColor: 4, aStyle: 3, aDist: 2 };

export function createGuides({ renderOrder = 0 } = {}) {
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  let cap = 0, n = 0;
  const arr = {}, attrs = {};

  function ensure(need) {
    if (need <= cap) return;
    const nc = Math.max(256, 1 << Math.ceil(Math.log2(need)));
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
    vertexShader: vert,
    fragmentShader: frag,
    uniforms: {
      uRes: { value: new THREE.Vector2(1, 1) },
      uDpr: { value: 1 },
      uHelix: { value: 0 },
      uCenterZ: { value: 0 },
      uSqueeze: { value: 1 },
    },
    transparent: true,
    depthWrite: false,
    depthTest: false,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;

  function begin() { n = 0; }

  /** Add a 3D polyline (Float32Array of xyz triples). */
  function add(pts, style) {
    const m = pts.length / 3 - 1;
    if (m < 1) return;
    ensure(n + m);
    const [r, g, b] = style.color;
    const dash = style.dash;
    let acc = 0;
    for (let i = 0; i < m; i++, n++) {
      const ax = pts[i * 3], ay = pts[i * 3 + 1], az = pts[i * 3 + 2];
      const bx = pts[i * 3 + 3], by = pts[i * 3 + 4], bz = pts[i * 3 + 5];
      arr.aA[n * 3] = ax; arr.aA[n * 3 + 1] = ay; arr.aA[n * 3 + 2] = az;
      arr.aB[n * 3] = bx; arr.aB[n * 3 + 1] = by; arr.aB[n * 3 + 2] = bz;
      arr.aColor[n * 4] = r; arr.aColor[n * 4 + 1] = g; arr.aColor[n * 4 + 2] = b; arr.aColor[n * 4 + 3] = style.alpha;
      arr.aStyle[n * 3] = style.width || 1;
      arr.aStyle[n * 3 + 1] = dash ? dash[0] : 0;
      arr.aStyle[n * 3 + 2] = dash ? dash[1] : 0;
      arr.aDist[n * 2] = acc;
      acc += Math.hypot(bx - ax, by - ay, bz - az);
      arr.aDist[n * 2 + 1] = acc;
    }
  }

  /** Convenience: add a 2D polyline (xy pairs) at z = 0. */
  function add2D(pts2, style) {
    const count = pts2.length / 2;
    if (count < 2) return;
    const pts3 = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      pts3[i * 3] = pts2[i * 2];
      pts3[i * 3 + 1] = pts2[i * 2 + 1];
      pts3[i * 3 + 2] = 0;
    }
    add(pts3, style);
  }

  function end() {
    geo.instanceCount = n;
    for (const name of Object.keys(ATTRS)) {
      attrs[name].needsUpdate = true;
      attrs[name].addUpdateRange(0, Math.max(1, n) * ATTRS[name]);
    }
  }

  return {
    mesh, begin, add, add2D, end,
    get count() { return n; },
    setDepth(helix, centerZ, squeeze) {
      mat.uniforms.uHelix.value = helix;
      mat.uniforms.uCenterZ.value = centerZ;
      mat.uniforms.uSqueeze.value = squeeze;
    },
    setView(w, h, dpr) {
      mat.uniforms.uRes.value.set(w, h);
      mat.uniforms.uDpr.value = dpr;
    },
    dispose() { geo.dispose(); mat.dispose(); },
  };
}
