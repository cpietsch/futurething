// The helix view: a double helix of contour rings carrying the graph of claims.
// The shell talks to it only through createHelix(...) and the methods returned below.
// Principles that show here: new items never move the camera or the selection; arrivals are
// paced so they can be read; reduced motion removes inertia and growth; rendering happens
// only when something changes.

import * as THREE from 'three';
import { DEFAULT_SETTINGS } from '../shared/protocol.js';
import { AX, AZ, yOf, cyl, strandPoint, STRAND_OFF, tubeRadius, shortAngle, clamp, TAU, TOKENS } from './helix/geometry.js';
import { createLayout, edgePath, BAND_RADII, SCENARIO_T } from './helix/layout.js';
import { createStrands } from './helix/strands.js';
import { createRibbons } from './helix/ribbons.js';
import { createMarks } from './helix/marks.js';
import { createLabels } from './helix/labels.js';
import { C, nodeSize, nodeTag, labelPriority, edgeLook, isGhost, isContested, isPreferred, isFaded } from './helix/look.js';
import { attachControls } from './helix/controls.js';
import { annotate, pickAt } from './helix/annotate.js';

const ELEV = 17 * Math.PI / 180;    // camera looks slightly down on the helix
const FOV = 24;
const ARRIVE_MS = 400;
const BATCH = 4, BATCH_MS = 250;    // arrivals: at most 4 items per 250ms
const HOLD_MS = 400;                // a node without edges waits this long for the edge that places it
const FRONT_VIEW = 1.15;            // where frame() turns a node to (just right of front)

export function createHelix(container, { onSelect = () => {}, onHover = () => {}, reducedMotion = false } = {}) {
  // ---- DOM ------------------------------------------------------------------------------
  const root = document.createElement('div');
  root.className = 'hx-root';
  container.appendChild(root);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setClearColor(TOKENS.ground, 1);
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'application');
  canvas.setAttribute('aria-label', 'Map of futures. Drag to turn, scroll to travel in time. Arrow keys move between labelled items, Enter selects, Escape clears.');
  root.appendChild(canvas);
  const labels = createLabels(root);
  const live = document.createElement('div'); live.className = 'hx-sr'; live.setAttribute('aria-live', 'polite'); root.appendChild(live);

  // ---- scene ----------------------------------------------------------------------------
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 10, 20000);
  const group = new THREE.Group();
  scene.add(group);
  const strands = createStrands();
  const marks = createMarks();
  const edgeRibbons = createRibbons({ back: 0.42, renderOrder: 3 });
  const staticRibbons = createRibbons({ back: 0.5, renderOrder: 1 });
  group.add(strands.mesh, staticRibbons.mesh, marks.mesh, edgeRibbons.mesh);
  marks.setElevation(ELEV);

  // ---- state ----------------------------------------------------------------------------
  const layout = createLayout();
  let settings = { ...DEFAULT_SETTINGS };
  let nodes = new Map(), edges = new Map();
  let places = new Map();
  const relNodes = new Map();   // id -> birth ms (released, visible)
  const relEdges = new Map();
  let queue = [];               // [{ kind: 'node'|'edge', id }]
  let lastRelease = -1e9, releaseTimer = 0;
  let initialized = false;
  let selection = new Set();
  let hover = null, focusId = null;
  let reduced = !!reducedMotion;
  const curves = new Map();     // edge id -> { sig, pts }
  const nodeKeys = new Map();   // id -> signature of what the marks depend on
  const t0 = performance.now();
  const clock = () => performance.now() - t0;

  const view = { rot: 0, rotVel: 0, camY: 0, camYTarget: 0, zoom: 1, tween: null, w: 1, h: 1, dpr: 1, visH: 900, placedTop: false };
  const len = { ground: 0, future: 0 };   // grown length of each strand, in t
  const dirty = { marks: true, edges: true, statics: true, hl: true, swells: true };
  let viewVersion = 0;
  let raf = 0, lastFrame = 0, animating = false;
  const M = new THREE.Matrix4();       // local -> clip, updated once per frame
  const projCache = new Map();
  let projVersion = -1;

  // ---- sizing and camera ----------------------------------------------------------------
  function resize() {
    const r = container.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (w === view.w && h === view.h && dpr === view.dpr && view.placedTop) return;
    const firstFit = !view.placedTop;
    view.w = w; view.h = h; view.dpr = dpr;
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    // fit: ~900 world units tall, at least ~1000 wide (helix plus labels)
    view.visH = Math.max(900, 760 * h / w);
    strands.setDpr(dpr); marks.setDpr(dpr);
    edgeRibbons.setView(w * dpr, h * dpr, dpr); staticRibbons.setView(w * dpr, h * dpr, dpr);
    if (firstFit) { view.camY = view.camYTarget = camYRange()[1]; view.placedTop = true; }
    else view.camY = view.camYTarget = clamp(view.camYTarget, ...camYRange());
    invalidate(true);
  }
  const worldPerPx = () => view.visH / view.zoom / view.h;
  function camYRange() {
    const half = view.visH / view.zoom / 2;
    // top: the idea ~80px below the top edge (clear of a header); when everything fits, centre the helix
    const top = Math.max(80 * worldPerPx() - half, -400);
    return [Math.min(top, yOf(1.0) + 40), top];
  }
  function updateCamera() {
    const visH = view.visH, aspect = view.w / view.h;
    const dist = visH / 2 / Math.tan((FOV * Math.PI / 180) / 2);
    const shiftX = 0.07 * visH * aspect / view.zoom;  // axis at ~43% of the width, room for labels
    camera.aspect = aspect; camera.zoom = view.zoom;
    camera.position.set(shiftX, view.camY + dist * Math.sin(ELEV), dist * Math.cos(ELEV));
    camera.lookAt(shiftX, view.camY, 0);
    camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    group.rotation.y = view.rot; group.updateMatrixWorld(true);
    strands.setRotation(view.rot);
    M.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(group.matrixWorld);
  }

  // local xyz -> screen px. Writes into out = {x, y, z (world, + toward camera), front}
  function toScreen(x, y, z, out = {}) {
    const e = M.elements;
    const w = e[3] * x + e[7] * y + e[11] * z + e[15];
    out.x = ((e[0] * x + e[4] * y + e[8] * z + e[12]) / w + 1) * 0.5 * view.w;
    out.y = (1 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / w) * 0.5 * view.h;
    out.z = -x * Math.sin(view.rot) + z * Math.cos(view.rot);
    return out;
  }
  const pxPerWorld = () => 1 / worldPerPx();

  // ---- updates from the shell ------------------------------------------------------------
  function lookSig(n) {
    return [n.version, n.status, n.text, n.year, n.band, n.prefs?.length || 0, n.objections?.length || 0, n.source?.state, n.source?.passage ? 1 : 0, n.inferred ? 1 : 0, n.branch].join('|');
  }

  function update({ nodes: ns = [], edges: es = [], settings: s, selection: sel } = {}) {
    if (s) settings = { ...DEFAULT_SETTINGS, ...s };
    const nextNodes = new Map(ns.map((n) => [n.id, n]));
    const nextEdges = new Map(es.map((e) => [e.id, e]));
    const snapshot = !initialized && ns.length > 0;
    for (const n of ns) {
      const sig = lookSig(n);
      if (!nodes.has(n.id) && !relNodes.has(n.id)) {
        if (snapshot) relNodes.set(n.id, -1e9); else queue.push({ kind: 'node', id: n.id, at: clock() });
      }
      if (nodeKeys.get(n.id) !== sig) { nodeKeys.set(n.id, sig); dirty.marks = true; }
    }
    for (const e of es) {
      if (!edges.has(e.id) && !relEdges.has(e.id)) { if (snapshot) relEdges.set(e.id, -1e9); else queue.push({ kind: 'edge', id: e.id }); }
      else if (edges.get(e.id) !== e) dirty.edges = true;
    }
    const gone = [...nodes.keys()].filter((id) => !nextNodes.has(id));
    for (const id of gone) { relNodes.delete(id); nodeKeys.delete(id); if (focusId === id) focusId = null; }
    labels.drop(gone);
    for (const id of edges.keys()) if (!nextEdges.has(id)) { relEdges.delete(id); curves.delete(id); }
    queue = queue.filter((q) => (q.kind === 'node' ? nextNodes.has(q.id) : nextEdges.has(q.id)));
    nodes = nextNodes; edges = nextEdges;
    if (ns.length) initialized = true;
    places = layout.compute(ns, es, settings).places;
    if (sel) setSelection(sel);
    Object.assign(dirty, { marks: true, edges: true, statics: true, hl: true, swells: true });
    pump();
    invalidate();
  }

  // ---- arrivals --------------------------------------------------------------------------
  // Items are released in small groups so a burst can be read. A node brings along its edges
  // to nodes already shown; an edge waits for both of its ends.
  function pump() {
    if (!queue.length || releaseTimer) return;
    const wait = lastRelease + BATCH_MS - clock();
    if (wait > 0) { releaseTimer = setTimeout(() => { releaseTimer = 0; pump(); }, wait); return; }
    releaseSome(BATCH);
    if (queue.length) releaseTimer = setTimeout(() => { releaseTimer = 0; pump(); }, lastRelease > clock() - 1 ? BATCH_MS : 120);
  }
  function releaseSome(budget) {
    const now = clock();
    const birth = reduced ? -1e9 : now;
    const rest = [];
    let used = 0;
    for (const q of queue) {
      if (used >= budget) { rest.push(q); continue; }
      if (q.kind === 'node') {
        if (!places.has(q.id) && q.id !== 'idea') { relNodes.set(q.id, birth); continue; } // tray: shell shows it
        // a node usually arrives just before the edge that places it: hold it briefly so it
        // appears where it will stay instead of jumping once its parent is known (briefly: the
        // first contribution should reach the map within about a second)
        if (q.id !== 'idea' && !hasEdge(q.id) && now - q.at < HOLD_MS) { rest.push(q); continue; }
        relNodes.set(q.id, birth); used += 1;
      } else {
        const e = edges.get(q.id);
        if (e && relNodes.has(e.from) && relNodes.has(e.to)) { relEdges.set(q.id, birth); used += 0.5; } else rest.push(q);
      }
    }
    // edges whose ends just arrived ride along with them
    queue = rest.filter((q) => {
      if (q.kind !== 'edge') return true;
      const e = edges.get(q.id);
      if (e && relNodes.has(e.from) && relNodes.has(e.to)) { relEdges.set(q.id, birth); return false; }
      return true;
    });
    if (used > 0) lastRelease = now;
    Object.assign(dirty, { marks: true, edges: true, statics: true, hl: true, swells: true });
    invalidate();
  }
  function hasEdge(id) { for (const e of edges.values()) if (e.from === id || e.to === id) return true; return false; }
  function flushArrivals() {
    clearTimeout(releaseTimer); releaseTimer = 0;
    releaseSome(Infinity);
    for (const id of nodes.keys()) if (!relNodes.has(id)) relNodes.set(id, reduced ? -1e9 : clock());
    for (const [id, e] of edges) if (!relEdges.has(id) && relNodes.has(e.from) && relNodes.has(e.to)) relEdges.set(id, reduced ? -1e9 : clock());
    queue = queue.filter((q) => q.kind === 'edge' && !relEdges.has(q.id));
    invalidate();
  }

  // ---- building GPU data -----------------------------------------------------------------
  const shown = (id) => relNodes.has(id) && places.has(id);
  const edgeShown = (e) => relEdges.has(e.id) && shown(e.from) && shown(e.to);

  function buildMarks() {
    marks.begin();
    for (const [id, birth] of relNodes) {
      const p = places.get(id), n = nodes.get(id);
      if (!p || !n) continue;
      const hot = isContested(n), gold = isPreferred(n), faded = isFaded(n), sel = selection.has(id);
      const ink = hot ? C.hot : gold ? C.gold : C.ink;
      if (id === 'idea') {
        marks.add({ key: id, pos: [p.x, p.y, p.z], kind: 1, size: 6.5, fill: C.ink, keyline: 3, lift: 24, ring: [...C.ink, 1], ringR: 13, ringW: 1, birth });
        continue;
      }
      if (p.on) {
        const off = STRAND_OFF[p.strand];
        const lift = tubeRadius(p.t, off) + 16 + 2;
        marks.add({ key: id, pos: [p.x, p.y, p.z], kind: 1, size: 5.5, fill: ink, keyline: 2.5, lift, birth,
          ring: gold ? [...C.gold, 1] : sel ? [...C.ink, 0.9] : null, ringR: sel ? 10.5 : 12, ringW: 1 });
        const q = p.port;
        marks.add({ key: id, pos: [q.x, q.y, q.z], kind: 1, size: 3, fill: ink, keyline: 1.5, lift: tubeRadius(p.t, off + Math.PI) + 2, birth });
        continue;
      }
      const size = nodeSize(n, p);
      const strong = labelPriority(n, p) > 0;
      const dashed = isGhost(n) || faded || (n.type === 'signal' && (n.source?.state || 'unverified') === 'unverified');
      marks.add({ key: id, pos: [p.x, p.y, p.z], kind: 0, size, dashed, lift: size + 1, birth,
        stroke: [...ink, faded ? 0.35 : strong || hot || gold ? 1 : 0.8],
        ring: gold ? [...C.gold, 1] : sel ? [...C.ink, 0.9] : null, ringR: size + (gold ? 7 : 5), ringW: gold ? 1.2 : 1 });
    }
    marks.end();
  }

  function curveFor(e) {
    const A = places.get(e.from), B = places.get(e.to);
    const sig = `${A.t},${A.a},${A.r}|${B.t},${B.a},${B.r}`;
    let c = curves.get(e.id);
    if (!c || c.sig !== sig) { c = { sig, pts: edgePath(A, B) }; curves.set(e.id, c); }
    return c.pts;
  }

  function buildEdges() {
    edgeRibbons.begin();
    for (const e of edges.values()) {
      if (!edgeShown(e)) continue;
      const labelled = labelPriority(nodes.get(e.from), places.get(e.from)) > 0 || labelPriority(nodes.get(e.to), places.get(e.to)) > 0;
      const look = edgeLook(e, labelled);
      edgeRibbons.add(curveFor(e), { ...look, birth: relEdges.get(e.id), key: 'e:' + e.id });
    }
    // rungs: on-strand claims reach across to the other strand, where chat threads land
    for (const [id, birth] of relNodes) {
      const p = places.get(id);
      if (!p || !p.on || !p.port) continue;
      const n = nodes.get(id);
      const pts = new Float32Array([p.x, p.y, p.z, p.port.x, p.port.y, p.port.z]);
      edgeRibbons.add(pts, { color: C.ink, alpha: 0.75, width: 1, fade: true, birth, key: 'n:' + id });
    }
    edgeRibbons.end();
  }

  function buildStatics() {
    staticRibbons.begin();
    // fine filaments between the strands, denser in places (from the design)
    const a = [0, 0, 0], b = [0, 0, 0];
    for (let t = 0.1; t < 1.0; t += 0.0075) {
      if (Math.sin(t * 23) + Math.sin(t * 61 + 1) < -0.35) continue;
      strandPoint(t, 0, a); strandPoint(t, Math.PI, b);
      staticRibbons.add(new Float32Array([...a, ...b]), { color: C.ink, alpha: 0.16, width: 0.7, fade: true, clipT: t });
    }
    // before the idea arrives: a faint dotted axis shows where the map will grow
    if (!relNodes.size) {
      const m = 60, pts = new Float32Array((m + 1) * 3);
      for (let i = 0; i <= m; i++) { const t = i / m; pts[i * 3] = AX(t); pts[i * 3 + 1] = yOf(t); pts[i * 3 + 2] = AZ(t); }
      staticRibbons.add(pts, { color: C.dim, alpha: 0.35, width: 0.8, dash: [2, 7], fade: false });
    }
    // scenario bands at the horizon: faint rings, probable nearest the axis
    const anyScenario = [...relNodes.keys()].some((id) => nodes.get(id)?.type === 'scenario');
    if (anyScenario) {
      for (const r of BAND_RADII) {
        const m = 96, pts = new Float32Array((m + 1) * 3);
        for (let i = 0; i <= m; i++) cyl(SCENARIO_T, (i / m) * TAU, r, pts, i * 3);
        staticRibbons.add(pts, { color: C.dim, alpha: 0.22, width: 0.8, dash: [2, 6], fade: true });
      }
    }
    staticRibbons.end();
  }

  function buildSwells(now) {
    const swells = [];
    let moving = false;
    for (const [id, birth] of relNodes) {
      const p = places.get(id);
      if (!p || !p.on || id === 'idea') continue;
      const k = reduced ? 1 : clamp((now - birth) / ARRIVE_MS, 0, 1);
      if (k < 1) moving = true;
      swells.push({ t: p.t, off: STRAND_OFF[p.strand], k: k * k * (3 - 2 * k) });
    }
    strands.setSwells(swells);
    return moving;
  }

  // ---- highlight ---------------------------------------------------------------------------
  function highlightMap() {
    const m = new Map();
    const set = (k, v) => m.set(k, Math.max(m.get(k) || 0, v));
    const focusItems = [...selection].map((id) => (edges.has(id) ? { kind: 'edge', id } : { kind: 'node', id }));
    if (hover) focusItems.push(hover);
    if (focusId) focusItems.push({ kind: 'node', id: focusId });
    for (const f of focusItems) {
      if (f.kind === 'edge') {
        const e = edges.get(f.id); if (!e) continue;
        set('e:' + e.id, 1); set(e.from, 0.8); set(e.to, 0.8);
      } else {
        set(f.id, 1); set('n:' + f.id, 1);
        for (const e of edges.values()) if (e.from === f.id || e.to === f.id) { set('e:' + e.id, 0.9); set(e.from === f.id ? e.to : e.from, 0.55); }
      }
    }
    return m;
  }
  function applyHighlight() {
    const m = highlightMap();
    marks.setHighlight((k) => m.get(k));
    edgeRibbons.setHighlight((k) => m.get(k));
  }

  // ---- strand growth ---------------------------------------------------------------------
  function growthTargets() {
    let g = 0, f = 0, any = false;
    for (const id of relNodes.keys()) {
      const p = places.get(id); if (!p) continue;
      any = true;
      if (id === 'idea') continue;
      if (p.strand === 'ground') g = Math.max(g, p.t); else f = Math.max(f, p.t);
    }
    if (!any) return [0, 0];
    // with only the idea, the first strand starts to wind down at once
    const tg = Math.min(1, Math.max(0.12, g + 0.03, 0.6 * f));
    const tf = Math.min(1, Math.max(0.06, f + 0.03, 0.6 * g));
    return [tg, tf];
  }
  function stepGrowth(dt) {
    const [tg, tf] = growthTargets();
    let moving = false;
    for (const [k, target] of [['ground', tg], ['future', tf]]) {
      const d = target - len[k];
      if (reduced || d < 1e-4) { len[k] = target; continue; }   // grows smoothly, never winds back
      len[k] += Math.sign(d) * Math.min(Math.abs(d), Math.max(0.13, Math.abs(d) * 2.2) * dt);
      moving = true;
    }
    strands.setLength(len.ground, len.future);
    staticRibbons.setClip(Math.min(len.ground, len.future));
    return moving;
  }

  // ---- frame loop --------------------------------------------------------------------------
  // kind: true -> the view changed; 'input' -> only a pointer moved (render only if hover changes)
  let needsRender = true;
  function invalidate(kind) {
    if (kind === true) viewVersion++;
    if (kind !== 'input') { needsRender = true; projCache.clear(); }
    if (!raf) raf = requestAnimationFrame(tick);
  }

  function tick(ts) {
    const ts0 = performance.now();
    raf = 0;
    const dt = Math.min(0.05, lastFrame ? (ts - lastFrame) / 1000 : 0.016);
    lastFrame = ts;
    const now = clock();
    let busy = false;
    if (controls.pendingHover) controls.flushHover();   // may mark highlight dirty
    if (!needsRender && !animating && !bench) return;
    needsRender = false;

    // camera: tween (frame()), inertia, smooth travel
    if (view.tween) {
      const tw = view.tween, u = clamp((now - tw.start) / tw.dur, 0, 1), k = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
      view.rot = tw.rot0 + (tw.rot1 - tw.rot0) * k; view.camY = view.camYTarget = tw.y0 + (tw.y1 - tw.y0) * k;
      if (u >= 1) view.tween = null; else busy = true;
      viewVersion++;
    }
    if (!controls.dragging && Math.abs(view.rotVel) > 0.002 && !reduced) {
      view.rot += view.rotVel * dt; view.rotVel *= Math.exp(-dt * 3.2); busy = true; viewVersion++;
    } else if (!controls.dragging) view.rotVel = 0;
    if (Math.abs(view.camYTarget - view.camY) > 0.05) {
      view.camY = reduced ? view.camYTarget : view.camY + (view.camYTarget - view.camY) * (1 - Math.exp(-dt * 14));
      busy = true; viewVersion++;
    } else view.camY = view.camYTarget;
    updateCamera();

    if (stepGrowth(dt)) busy = true;
    if (dirty.swells || swellsMoving) { swellsMoving = buildSwells(now); dirty.swells = false; if (swellsMoving) busy = true; }
    if (dirty.marks) { buildMarks(); dirty.marks = false; dirty.hl = true; }
    if (dirty.edges) { buildEdges(); dirty.edges = false; dirty.hl = true; }
    if (dirty.statics) { buildStatics(); dirty.statics = false; }
    if (dirty.hl) { applyHighlight(); dirty.hl = false; }
    marks.setTime(now); edgeRibbons.setTime(now); staticRibbons.setTime(now);
    if (!reduced) for (const b of relNodes.values()) if (now - b < ARRIVE_MS + 40) { busy = true; break; }
    if (!reduced) for (const b of relEdges.values()) if (now - b < ARRIVE_MS + 40) { busy = true; break; }

    const c0 = performance.now();
    renderer.render(scene, camera);
    const c1 = performance.now();
    renderLabels();
    const c2 = performance.now();
    cpu.gl += c1 - c0; cpu.labels += c2 - c1; cpu.tick += c2 - (ts0); cpu.n++;
    frames++;
    if (busy || bench) invalidate();
    animating = busy;
  }
  let swellsMoving = false, frames = 0, bench = null;
  const cpu = { gl: 0, labels: 0, tick: 0, n: 0 };

  // ---- labels and picking (see helix/annotate.js) ------------------------------------------
  const ctx = {
    get nodes() { return nodes; }, get edges() { return edges; }, get places() { return places; },
    get relNodes() { return relNodes; }, get selection() { return selection; }, get hover() { return hover; },
    get focusId() { return focusId; }, get reduced() { return reduced; }, get settings() { return settings; },
    view, clock, toScreen, pxPerWorld, edgeShown, curveFor,
  };
  function renderLabels() {
    const { cands, verbs, ticks } = annotate(ctx);
    labels.render(cands, verbs, { x: view.w - 64, ticks }, { w: view.w, h: view.h });
  }
  const pick = (x, y) => pickAt(ctx, x, y);

  function labelledIds() {
    const out = [];
    for (const id of relNodes.keys()) {
      const n = nodes.get(id), p = places.get(id);
      if (!n || !p) continue;
      if (labelPriority(n, p) > 0 || selection.has(id)) out.push(id);
    }
    return out.sort((a, b) => places.get(a).t - places.get(b).t || places.get(a).a - places.get(b).a);
  }

  // ---- public API ---------------------------------------------------------------------------
  function setSelection(ids) {
    const next = new Set(ids || []);
    if (next.size === selection.size && [...next].every((i) => selection.has(i))) return;
    selection = next; dirty.hl = true; dirty.marks = true; invalidate();
  }

  // Bring a node into view, moving as little as possible: turn it to the front only if it is
  // at the back, travel only if it is near or past the top or bottom edge.
  function frame(id) {
    const p = places.get(id) || (edges.get(id) && places.get(edges.get(id).from));
    if (!p) return;
    updateCamera();
    const q = toScreen(p.x, p.y, p.z, {});
    const atBack = p.r > 1 && Math.sin(p.a - view.rot) < -0.1;
    const rot1 = atBack ? view.rot + shortAngle(p.a - FRONT_VIEW - view.rot) : view.rot;
    const inY = q.y > view.h * 0.12 && q.y < view.h * 0.88;
    const y1 = inY ? view.camY : clamp(p.y, ...camYRange());
    if (rot1 === view.rot && y1 === view.camY) return;
    if (reduced) { view.rot = rot1; view.camY = view.camYTarget = y1; view.tween = null; }
    else view.tween = { start: clock(), dur: 700, rot0: view.rot, rot1, y0: view.camY, y1 };
    view.rotVel = 0;
    invalidate(true);
  }

  function project(id) {
    if (projVersion !== viewVersion) { projCache.clear(); projVersion = viewVersion; updateCamera(); }
    if (projCache.has(id)) return projCache.get(id);
    let res = null;
    const p = places.get(id);
    if (p && relNodes.has(id)) {
      const at = p.port || p;
      const q = toScreen(at.x, at.y, at.z, {});
      const zRel = q.z - (-AX(at.t) * Math.sin(view.rot) + AZ(at.t) * Math.cos(view.rot));
      res = { x: q.x, y: q.y, visible: q.x >= 0 && q.x <= view.w && q.y >= 0 && q.y <= view.h, front: zRel > -0.15 * Math.max(at.r, 1) };
    } else if (edges.has(id) && edgeShown(edges.get(id))) {
      const pts = curveFor(edges.get(id)), mid = Math.floor(pts.length / 6) * 3;
      const q = toScreen(pts[mid], pts[mid + 1], pts[mid + 2], {});
      res = { x: q.x, y: q.y, visible: q.x >= 0 && q.x <= view.w && q.y >= 0 && q.y <= view.h, front: q.z > -40 };
    }
    projCache.set(id, res);
    return res;
  }

  function setReducedMotion(on) {
    reduced = !!on;
    root.classList.toggle('hx-reduced', reduced);
    marks.setMotion(!reduced);
    if (reduced) { view.rotVel = 0; if (view.tween) { view.rot = view.tween.rot1; view.camY = view.camYTarget = view.tween.y1; view.tween = null; } }
    invalidate(true);
  }

  // ---- input --------------------------------------------------------------------------------
  const controls = attachControls(root, canvas, {
    view, camYRange, worldPerPx, invalidate, isReduced: () => reduced,
    pick: (x, y) => pick(x, y),
    hover: (h) => {
      const same = (h && hover && h.kind === hover.kind && h.id === hover.id) || (!h && !hover);
      if (same) return;
      hover = h; dirty.hl = true; root.classList.toggle('hx-point', !!h); onHover(h); invalidate();
    },
    select: (h) => onSelect(h),
    focusList: labelledIds,
    getFocus: () => focusId,
    setFocus: (id) => {
      focusId = id; dirty.hl = true;
      if (id) {
        const n = nodes.get(id); live.textContent = n ? `${n.text}${nodeTag(n).tag ? ', ' + nodeTag(n).tag : ''}` : '';
        const q = project(id);
        if (q && !q.visible) frame(id);
      }
      invalidate();
    },
  });

  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => resize()) : null;
  ro?.observe(container);
  resize();
  setReducedMotion(reduced);

  return {
    update,
    select: setSelection,
    frame,
    project,
    setReducedMotion,
    resize,
    flushArrivals,
    dispose() {
      cancelAnimationFrame(raf); raf = 0; clearTimeout(releaseTimer);
      ro?.disconnect(); controls.dispose();
      strands.dispose(); marks.dispose(); edgeRibbons.dispose(); staticRibbons.dispose();
      renderer.dispose(); renderer.forceContextLoss?.();
      labels.dispose(); root.remove();
    },
    /** dev helpers (demo and tests): measure frame time while turning */
    _debug: {
      get frames() { return frames; },
      view, places: () => places, annotate: () => annotate(ctx), released: () => relNodes.size, queued: () => queue.length,
      measure(n = 120) {
        return new Promise((resolve) => {
          const times = []; let last = 0;
          bench = true; Object.assign(cpu, { gl: 0, labels: 0, tick: 0, n: 0 });
          const step = (ts) => {
            if (last) times.push(ts - last);
            last = ts; view.rot += 0.01; viewVersion++;
            if (times.length >= n) { bench = null; const avg = times.reduce((a, b) => a + b, 0) / times.length; const k = Math.max(1, cpu.n);
              resolve({ avg, max: Math.max(...times), frames: times.length, cpuTick: cpu.tick / k, cpuRenderCall: cpu.gl / k, cpuLabels: cpu.labels / k }); return; }
            invalidate(); requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        });
      },
    },
  };
}
