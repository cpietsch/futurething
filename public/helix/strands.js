// The two strands, drawn as tubes of contour rings: horizontal slices through an organic tube,
// like a topographic model. One instanced draw call for both strands. Each ring is a flat disc
// in the ground colour with a 0.9px ink rim, so nearer slices hide the ones behind them (the
// sliced look of the design). Rims fade with depth: back of the helix dim, front bright.
// Growth is a uniform per strand; past the grown length a short dashed tail thins out.

import * as THREE from 'three';
import { H, TAIL, T_MAX, STRAND_OFF, strandPoint, strandAngle, tubeRadius, swellAt, rgb, TOKENS } from './geometry.js';

const PER_T = 230;                       // rings per unit t (~3.1 world units apart)
const N = Math.ceil((T_MAX + TAIL + 0.01) * PER_T);

const vert = /* glsl */`
attribute vec3 aCenter;
attribute float aRadius;
attribute vec3 aInfo; // strand (0 ground, 1 future), parity, strand angle
uniform vec2 uLen;
uniform float uRot;
uniform float uTail;
varying vec2 vLocal;
varying float vR;
varying float vFront;
varying float vTail;
void main() {
  float t = aCenter.y / -${H.toFixed(1)};
  float len = aInfo.x < 0.5 ? uLen.x : uLen.y;
  float tail = (t - len) / uTail;
  if (len <= 0.0005 || tail > 1.0 || (tail > 0.0 && aInfo.y > 0.5)) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float r = aRadius * (tail > 0.0 ? max(0.25, 1.0 - tail) : 1.0);
  vR = r;
  vTail = tail > 0.0 ? tail : -1.0;
  vLocal = position.xy * (r + 2.5);
  vFront = sin(aInfo.z - uRot);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(aCenter + vec3(vLocal.x, 0.0, vLocal.y), 1.0);
}`;

const frag = /* glsl */`
uniform vec3 uGround;
uniform vec3 uInk;
uniform float uDpr;
varying vec2 vLocal;
varying float vR;
varying float vFront;
varying float vTail;
void main() {
  float d = length(vLocal);
  float fw = max(fwidth(d), 1e-4);
  float px = (d - vR) / fw;                 // signed device px from the rim, negative inside
  float hw = 0.45 * uDpr;                    // half of a 0.9 css px stroke
  float cov = clamp(hw + 0.5 - abs(px + hw), 0.0, 1.0);
  if (vTail >= 0.0) {                        // tail: dashed, unfilled, fading out
    float dash = step(0.45, fract(atan(vLocal.y, vLocal.x) * vR / 5.0));
    float a = cov * dash * 0.42 * (1.0 - vTail);
    if (a < 0.02) discard;
    gl_FragColor = vec4(uInk, a);
    return;
  }
  float inside = clamp(0.5 - px, 0.0, 1.0);
  float alpha = max(inside, cov);
  if (alpha < 0.02) discard;
  float front = smoothstep(-0.5, 0.5, vFront);
  float ink = mix(0.3, 0.92, front) * cov;
  gl_FragColor = vec4(mix(uGround, uInk, ink), alpha);
}`;

export function createStrands() {
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  const center = new Float32Array(N * 2 * 3), radius = new Float32Array(N * 2), info = new Float32Array(N * 2 * 3);
  const ts = new Float32Array(N * 2), offs = new Float32Array(N * 2);
  const p = [0, 0, 0];
  let i = 0;
  for (const [s, off] of [[0, STRAND_OFF.ground], [1, STRAND_OFF.future]]) {
    for (let k = 0; k < N; k++, i++) {
      const t = k / PER_T;
      strandPoint(t, off, p);
      center.set(p, i * 3);
      info[i * 3] = s; info[i * 3 + 1] = k % 2; info[i * 3 + 2] = strandAngle(t, off);
      ts[i] = t; offs[i] = off;
    }
  }
  geo.setAttribute('aCenter', new THREE.InstancedBufferAttribute(center, 3));
  const radAttr = new THREE.InstancedBufferAttribute(radius, 1); radAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aRadius', radAttr);
  geo.setAttribute('aInfo', new THREE.InstancedBufferAttribute(info, 3));
  geo.instanceCount = N * 2;

  const mat = new THREE.ShaderMaterial({
    vertexShader: vert, fragmentShader: frag,
    uniforms: {
      uLen: { value: new THREE.Vector2(0, 0) }, uRot: { value: 0 }, uTail: { value: TAIL },
      uGround: { value: new THREE.Color().fromArray(rgb(TOKENS.ground)) }, uInk: { value: new THREE.Color().fromArray(rgb(TOKENS.ink)) },
      uDpr: { value: 1 },
    },
    side: THREE.DoubleSide,
  });
  // Opaque discs with antialiased rims: alpha-to-coverage keeps depth right without sorting.
  mat.alphaToCoverage = true;
  mat.extensions = { derivatives: true };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 0;

  /** swells: [{t, off, k}] around on-strand nodes; recomputed when they change or animate */
  function setSwells(swells) {
    for (let j = 0; j < N * 2; j++) radius[j] = tubeRadius(ts[j], offs[j]) + swellAt(ts[j], offs[j], swells);
    radAttr.needsUpdate = true;
  }
  setSwells([]);

  return {
    mesh,
    setSwells,
    setLength(ground, future) { mat.uniforms.uLen.value.set(ground, future); },
    setRotation(rot) { mat.uniforms.uRot.value = rot; },
    setDpr(d) { mat.uniforms.uDpr.value = d; },
    dispose() { geo.dispose(); mat.dispose(); },
  };
}
