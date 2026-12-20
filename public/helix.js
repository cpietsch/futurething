// The map view: one map in two forms. 3D: a double helix of contour rings carrying the graph of
// claims. 2D: the same helix untwisted into a flat tree (two rails, branches growing outward in
// columns, scenarios on a board below the horizon). Switching animates every ring, rung, edge and
// mark from one form to the other (helix/morph.js). Four semantic zoom levels (view/zoom.js) decide
// what folds into clusters and how much text is shown, in both forms.
// The shell talks to it only through createHelix(...) and the methods returned below.
// Principles that show here: new items never move the camera, the zoom or the selection; arrivals
// are paced so they can be read; contested and preferred items are visible at every level;
// reduced motion removes inertia, growth and transitions; rendering happens only when something changes.

import * as THREE from 'three';
import { DEFAULT_SETTINGS } from '../shared/protocol.js';
import { methodOf } from '../shared/methods/index.js';
import { AX, AZ, H, RAD, TH, yOf, cyl, strandPoint, STRAND_OFF, tubeRadius, shortAngle, clamp, TAU, TOKENS } from './helix/geometry.js';
import { createLayout, edgePath, BAND_RADII, SCENARIO_T } from './helix/layout.js';
import { createStrands } from './helix/strands.js';
import { createRibbons } from './helix/ribbons.js';
import { createMarks } from './helix/marks.js';
import { createLabels } from './helix/labels.js';
import { C, nodeSize, nodeTag, labelPriority, edgeLook, isGhost, isContested, isPreferred, isFaded, isAnchorType } from './helix/look.js';
import { attachControls } from './helix/controls.js';
import { annotate, pickAt } from './helix/annotate.js';
import { morph, createMorphState, untwistTarget, easeInOut } from './helix/morph.js';
import { flatEdge, flatRect } from './helix/flat.js';
import { LEVELS, LEVEL_ZOOM, levelFor, fold, labelBudget } from './view/zoom.js';
import { createTreeLayout, railX } from './view/tree-layout.js';

const ELEV = 17 * Math.PI / 180;    // the camera looks slightly down on the helix
const TAN3 = Math.tan(12 * Math.PI / 180);    // 24 deg field of view
const TAN2 = Math.tan(0.9 * Math.PI / 180);   // flat: nearly orthographic, same frame size
const ARRIVE_MS = 400;
const BATCH = 4, BATCH_MS = 250;    // arrivals: at most 4 items per 250ms
const HOLD_MS = 400;                // a node without edges waits this long for the edge that places it
const FRONT_VIEW = 1.15;            // where frame() turns a node to (just right of front)
const MORPH_MS = 820;               // 3D <-> 2D
const FLY_MS = 440;                 // members flying out of / into a cluster bubble
const RECENT_MS = 4000;             // new arrivals stay unfolded this long
const FADE_MS = 200;                // crossfade between levels
const ZMIN = 0.42, ZMAX = 6;
const LEVEL_IDS = LEVELS.map((l) => l.id);

export function createHelix(container, {
  onSelect = () => {}, onHover = () => {}, onZoom = () => {}, onMode = () => {}, onAction = () => {},
  reducedMotion = false, mode: initialMode = '3d',
} = {}) {
  // ---- DOM ------------------------------------------------------------------------------
  const root = document.createElement('div');
  root.className = 'hx-root';
  container.appendChild(root);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setClearColor(TOKENS.ground, 1);
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'application');
  root.appendChild(canvas);
  const labels = createLabels(root);
  const live = document.createElement('div'); live.className = 'hx-sr'; live.setAttribute('aria-live', 'polite'); root.appendChild(live);

  // ---- scene ----------------------------------------------------------------------------
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(24, 1, 10, 20000);
  const strands = createStrands();
  const marks = createMarks();
  const edgeRibbons = createRibbons({ back: 0.42, renderOrder: 3 });
  const staticRibbons = createRibbons({ back: 0.5, renderOrder: 1 });
  scene.add(strands.mesh, staticRibbons.mesh, marks.mesh, edgeRibbons.mesh);
  marks.setElevation(ELEV);    // marks keep their sliced look in both forms

  // ---- state ----------------------------------------------------------------------------
  const layout = createLayout();
  const treeLayout = createTreeLayout();
  let settings = { ...DEFAULT_SETTINGS };
  let nodes = new Map(), edges = new Map();
  let places = new Map();       // 3D (helix layout)
  let tree = null;              // 2D (tree layout)
  let flat = new Map();         // tree.places
  const relNodes = new Map();   // id -> birth ms (released, visible)
  const relEdges = new Map();
  const arrived = new Map();    // id -> ms it arrived live (not in the first snapshot): recent arrivals stay unfolded
  let queue = [];               // [{ kind: 'node'|'edge', id }]
  let lastRelease = -1e9, releaseTimer = 0;
  let initialized = false;
  let selection = new Set();
  let hover = null, focusId = null, framedId = null;
  let reduced = !!reducedMotion;
  let rounds = [];              // [{ round, text, t, t0, t1 }]
  const curves = new Map();     // edge id -> { sig, pts }
  const flatCurves = new Map(); // edge id -> { sig, pts }
  const nodeKeys = new Map();   // id -> signature of what the marks depend on
  const t0 = performance.now();
  const clock = () => performance.now() - t0;

  const view = {
    rot: 0, rotVel: 0, camY: 0, camYTarget: 0, camX: 0, camXTarget: 0, velX: 0, velY: 0, zoom: 1,
    tween: null, ztween: null, w: 1, h: 1, dpr: 1, visH: 900, placedTop: false,
    mode: initialMode === '2d' ? '2d' : '3d', u: initialMode === '2d' ? 1 : 0, morphAnim: null,
    level: 'structure', ringA: 0, rot3: 0,
  };
  const ms = createMorphState();
  ms.m = view.u;
  let insets = { top: 0, right: 0, bottom: 0, left: 0 };
  const len = { ground: 0, future: 0 };   // grown length of each strand, in t
  const dirty = { marks: true, edges: true, statics: true, hl: true, swells: true, fold: true };
  let viewVersion = 0;
  let raf = 0, lastFrame = 0, animating = false;
  const M = new THREE.Matrix4();       // world -> clip, updated once per frame
  const projCache = new Map();
  let projVersion = -1;

  // folding (semantic zoom)
  let vis = new Set();                 // node ids drawn as themselves
  let clusters = [];                   // from fold()
  let clusterOf = new Map();
  const bubbles = new Map();           // cluster id -> { p3, p2, size, side, badge, root }
  const flying = new Map();            // node id -> { start, dir: +1 out of a bubble | -1 into one, b3, b2 }
  const revealAt = new Map();          // edge id -> ms when it may start drawing in again
  const pulses = new Set();            // cluster ids whose count just grew (consumed by labels)
  let recentTimer = 0;
  let foldedOnce = false;
  let lastZoomSent = '';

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
    else { view.camY = view.camYTarget = clamp(view.camYTarget, ...camYRange()); }
    invalidate(true);
  }
  const worldPerPx = (z = view.zoom) => view.visH / z / view.h;
  const pxPerWorld = () => 1 / worldPerPx();
  const flatTarget = () => view.mode === '2d';
  const elevNow = () => ELEV * (1 - ms.m);
  const free = () => ({ x0: insets.left, x1: view.w - insets.right, y0: insets.top, y1: view.h - insets.bottom });

  function camYRange(z = view.zoom, flatForm = flatTarget()) {
    const wpp = worldPerPx(z), half = view.h * wpp / 2, pad = Math.max(80, insets.top + 40) * wpp;
    if (flatForm && tree) {
      const b = tree.bounds;
      const top = b.maxY - half + pad;
      return [Math.min(top, b.minY + 40), top];
    }
    // top: the idea ~80px below the top edge (clear of the header); when everything fits, centre the helix
    const top = Math.max(pad - half, -400);
    return [Math.min(top, yOf(1.0) + 40), top];
  }
  function camXRange() {
    if (!tree) return [-200, 200];
    const b = tree.bounds;
    return [Math.min(b.minX + 60, 0), Math.max(b.maxX - 60, 0)];
  }
  function clampCam() {
    const [lo, hi] = camYRange();
    view.camYTarget = clamp(view.camYTarget, lo, hi);
    if (flatTarget()) { const [a, b] = camXRange(); view.camXTarget = clamp(view.camXTarget, a, b); }
  }

  function updateCamera() {
    const e = ms.m;
    const tanHalf = TAN3 + (TAN2 - TAN3) * e;
    const elev = ELEV * (1 - e);
    const dist = view.visH / 2 / tanHalf;
    const cx = 0.07 * view.w * worldPerPx() * (1 - e) + view.camX * e;  // 3D: the axis at ~43% of the width
    camera.fov = 2 * Math.atan(tanHalf) * 180 / Math.PI;
    camera.aspect = view.w / view.h; camera.zoom = view.zoom;
    camera.near = Math.max(5, dist - 2600); camera.far = dist + 2600;
    camera.position.set(cx, view.camY + dist * Math.sin(elev), dist * Math.cos(elev));
    camera.lookAt(cx, view.camY, 0);
    camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    ms.rot = view.rot;
    M.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    // flat rails: rings seen nearly edge-on read as a fine hatch, and they do not swell as you zoom in
    strands.setMorph(ms, (ELEV - elev) * 0.45, 0.62 * Math.pow(Math.max(1, view.zoom), -0.75));
    edgeRibbons.setMorph(ms); staticRibbons.setMorph(ms); marks.setMorph(e);
  }

  // world xyz -> screen px. Writes into out = {x, y}
  function toScreen(x, y, z, out = {}) {
    const el = M.elements;
    const w = el[3] * x + el[7] * y + el[11] * z + el[15];
    out.x = ((el[0] * x + el[4] * y + el[8] * z + el[12]) / w + 1) * 0.5 * view.w;
    out.y = (1 - (el[1] * x + el[5] * y + el[9] * z + el[13]) / w) * 0.5 * view.h;
    return out;
  }
  /** screen px of the free-area centre -> camera centre that puts world (x, y) there */
  function camFor(x, y, z = view.zoom) {
    const f = free(), wpp = worldPerPx(z);
    const cosE = Math.cos(flatTarget() ? 0 : ELEV);
    return { x: x - ((f.x0 + f.x1) / 2 - view.w / 2) * wpp, y: y + ((f.y0 + f.y1) / 2 - view.h / 2) * wpp / cosE };
  }

  // ---- 2D places ---------------------------------------------------------------------------
  const P2 = [0, 0], P3 = [0, 0, 0];
  /** 2D point of a node (a scenario sits in the top-left of its card), or null */
  function flatPt(id, port = false, out = P2) {
    const f = flat.get(id);
    if (!f) { const p = places.get(id); if (!p) return null; out[0] = p.x; out[1] = p.y; return out; }
    if (port && f.port) { out[0] = f.port.x; out[1] = f.port.y; return out; }
    if (f.kind === 'scenario' && f.w) { out[0] = f.x - f.w / 2 + 18; out[1] = f.y + f.h / 2 - 22; return out; }
    out[0] = f.x; out[1] = f.y; return out;
  }
  /** world position of a node now (morph + fly); returns { alpha, scale, front } or null */
  const tmpA = [0, 0, 0], tmpB = [0, 0, 0];
  function nodeWorld(id, out, port = false) {
    const p = places.get(id);
    const f = flatPt(id, port, [0, 0]);
    let front = 1, alpha = 1;
    if (p) {
      const a = port && p.port ? p.port : p;
      front = morph(a.x, a.y, a.z, f[0], f[1], ms, out);
    } else if (f) { out[0] = f[0]; out[1] = f[1]; out[2] = 0; alpha = ms.m; }
    else return null;
    let scale = 1;
    const fl = flying.get(id);
    if (fl) {
      const k = clamp((clock() - fl.start) / FLY_MS, 0, 1), e = easeInOut(k);
      morph(fl.b3[0], fl.b3[1], fl.b3[2], fl.b2[0], fl.b2[1], ms, tmpA);
      const u = fl.dir > 0 ? e : 1 - e;   // 0 at the bubble, 1 at the node's place
      for (let i = 0; i < 3; i++) out[i] = tmpA[i] + (out[i] - tmpA[i]) * u;
      alpha *= fl.dir > 0 ? Math.min(1, 0.25 + u) : u;
      scale = 0.35 + 0.65 * u;
    }
    return { alpha, scale, front };
  }
  function bubbleWorld(clId, out) {
    const b = bubbles.get(clId);
    if (!b) return null;
    const front = morph(b.p3[0], b.p3[1], b.p3[2], b.p2[0], b.p2[1], ms, out);
    return { front, b };
  }

  // ---- updates from the shell ------------------------------------------------------------
  function lookSig(n) {
    return [settings.method, n.version, n.status, n.text, n.year, n.stage, n.band, n.prefs?.length || 0, n.objections?.length || 0, n.source?.state, n.source?.passage ? 1 : 0, n.inferred ? 1 : 0, n.branch].join('|');
  }

  function update({ nodes: ns = [], edges: es = [], settings: s, selection: sel, rounds: rs } = {}) {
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
    for (const id of gone) { relNodes.delete(id); arrived.delete(id); nodeKeys.delete(id); flying.delete(id); if (focusId === id) focusId = null; }
    labels.drop(gone); labels.drop(gone.map((id) => 'card:' + id));
    for (const id of edges.keys()) if (!nextEdges.has(id)) { relEdges.delete(id); curves.delete(id); flatCurves.delete(id); revealAt.delete(id); }
    queue = queue.filter((q) => (q.kind === 'node' ? nextNodes.has(q.id) : nextEdges.has(q.id)));
    nodes = nextNodes; edges = nextEdges;
    if (ns.length) initialized = true;
    places = layout.compute(ns, es, settings).places;
    tree = treeLayout.compute(ns, es, settings, places);
    flat = tree.places;
    if (rs) rounds = roundsFrom(rs);
    if (sel) setSelection(sel);
    Object.assign(dirty, { marks: true, edges: true, statics: true, hl: true, swells: true, fold: true });
    pump();
    invalidate();
  }

  /** Round summaries pinned on the axis at the horizon their items discuss.
   *  rs: [{ round, summary | question, contributions: id[] }] */
  function roundsFrom(rs) {
    const out = [];
    for (const r of rs) {
      const text = (r.summary || r.question || '').trim();
      if (!text) continue;
      const ts = (r.contributions || []).map((id) => places.get(id)).filter((p) => p && p.id !== 'idea').map((p) => p.t).sort((a, b) => a - b);
      if (!ts.length) continue;
      // the horizon under discussion: the middle half of what the round added
      const q = (f) => ts[Math.min(ts.length - 1, Math.floor(f * (ts.length - 1) + 0.5))];
      const t0 = q(0.25), t1 = q(0.75);
      out.push({ round: r.round, text: text.split(/(?<=[.!?])\s/)[0], t: (t0 + t1) / 2, t0, t1 });
    }
    // two summaries never sit on top of each other: nudge later rounds down a little
    out.sort((a, b) => a.t - b.t || a.round - b.round);
    for (let i = 1; i < out.length; i++) if (out[i].t - out[i - 1].t < 0.06) out[i].t = Math.min(1, out[i - 1].t + 0.06);
    return out;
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
        if (!places.has(q.id) && q.id !== 'idea') { relNodes.set(q.id, birth); arrived.set(q.id, now); continue; } // undated: the tray (2D)
        // a node usually arrives just before the edge that places it: hold it briefly so it
        // appears where it will stay instead of jumping once its parent is known (briefly: the
        // first contribution should reach the map within about a second)
        if (q.id !== 'idea' && !hasEdge(q.id) && now - q.at < HOLD_MS) { rest.push(q); continue; }
        relNodes.set(q.id, birth); arrived.set(q.id, now); used += 1;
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
    Object.assign(dirty, { marks: true, edges: true, statics: true, hl: true, swells: true, fold: true });
    invalidate();
  }
  function hasEdge(id) { for (const e of edges.values()) if (e.from === id || e.to === id) return true; return false; }
  function flushArrivals() {
    clearTimeout(releaseTimer); releaseTimer = 0;
    releaseSome(Infinity);
    const b = reduced ? -1e9 : clock();
    for (const id of nodes.keys()) if (!relNodes.has(id)) { relNodes.set(id, b); arrived.set(id, clock()); }
    for (const [id, e] of edges) if (!relEdges.has(id) && relNodes.has(e.from) && relNodes.has(e.to)) relEdges.set(id, b);
    queue = queue.filter((q) => q.kind === 'edge' && !relEdges.has(q.id));
    dirty.fold = true;
    invalidate();
  }

  // ---- folding -----------------------------------------------------------------------------
  function recentSet(now) {
    const out = new Set();
    for (const [id, t] of arrived) { if (now - t < RECENT_MS) out.add(id); else arrived.delete(id); }
    return out;
  }
  function pinnedSet() {
    const out = new Set(selection);
    for (const e of edges.values()) {
      if (selection.has(e.from)) out.add(e.to);
      if (selection.has(e.to)) out.add(e.from);
      if (selection.has(e.id)) { out.add(e.from); out.add(e.to); }
    }
    if (hover?.kind === 'node') out.add(hover.id);
    if (focusId) out.add(focusId);
    if (framedId) out.add(framedId);
    return out;
  }
  function refold() {
    const now = clock();
    const rel = new Map();
    for (const id of relNodes.keys()) { const p = places.get(id); if (p) rel.set(id, p); }
    const relE = [];
    for (const e of edges.values()) if (relEdges.has(e.id)) relE.push(e);
    const recent = recentSet(now);
    const res = fold(rel, relE, { level: view.level, pinned: pinnedSet(), recent });
    for (const id of relNodes.keys()) if (!places.has(id) && flat.has(id)) res.visible.add(id); // the tray
    const oldVis = vis, oldBubbles = new Map(bubbles), oldOf = clusterOf, oldCounts = new Map(clusters.map((c) => [c.id, c.count]));
    // bubbles of the new clusters
    bubbles.clear();
    for (const cl of res.clusters) bubbles.set(cl.id, bubbleGeom(cl));
    const animate = foldedOnce && !reduced;
    for (const id of oldVis) {
      if (res.visible.has(id) || !relNodes.has(id)) continue;
      const cl = res.clusterOf.get(id), b = cl && bubbles.get(cl);
      if (animate && b) flying.set(id, { start: now, dir: -1, b3: b.p3, b2: b.p2 });
      else flying.delete(id);
    }
    for (const id of res.visible) {
      if (oldVis.has(id)) { if (flying.get(id)?.dir < 0) flying.delete(id); continue; }
      const cl = oldOf.get(id), b = cl && oldBubbles.get(cl);
      if (animate && b) {
        flying.set(id, { start: now, dir: 1, b3: b.p3, b2: b.p2 });
        for (const e of edges.values()) if (e.from === id || e.to === id) revealAt.set(e.id, now + FLY_MS * 0.55);
      }
    }
    for (const cl of res.clusters) if (foldedOnce && cl.count > (oldCounts.get(cl.id) ?? Infinity)) pulses.add(cl.id);
    vis = res.visible; clusters = res.clusters; clusterOf = res.clusterOf;
    foldedOnce = true;
    // when the oldest recent arrival expires, fold again (it joins its cluster and the count ticks up)
    clearTimeout(recentTimer); recentTimer = 0;
    let next = Infinity;
    for (const id of recent) next = Math.min(next, arrived.get(id) + RECENT_MS);
    if (next < Infinity) recentTimer = setTimeout(() => { recentTimer = 0; dirty.fold = true; invalidate(); }, Math.max(30, next - now + 20));
    Object.assign(dirty, { marks: true, edges: true, hl: true });
  }
  /** Where a cluster shows: a bubble beside a strand claim / the idea / a scenario card, or a badge on a branch node. */
  function bubbleGeom(cl) {
    const p = places.get(cl.root), f = flat.get(cl.root), n = nodes.get(cl.root);
    // (a scenario's bubble sits inside its card on the flat map, so it stays smaller)
    const size = Math.min(n?.type === 'scenario' ? 13 : 22, 4.5 + 3.1 * Math.sqrt(cl.count));
    if (!p) return { p3: [0, 0, 0], p2: [0, 0], size, side: 1, badge: true, root: cl.root };
    const f2 = flatPt(cl.root, false, [0, 0]);
    const anchor = cl.root === 'idea' || p.on || isAnchorType(n?.type);
    if (!anchor) return { p3: [p.x, p.y, p.z], p2: f2, size: nodeSize(n, p), side: f?.side || 1, badge: true, root: cl.root };
    let p3, p2, side = f?.side || 1;
    if (cl.root === 'idea') {
      const t = 0.05; p3 = cyl(t, 2.2, 46); p2 = [0, -38]; side = 1;
    } else if (p.on) {
      const r = RAD(p.t) + tubeRadius(p.t, STRAND_OFF[p.strand]) + 12 + size;
      p3 = cyl(p.t, p.a, r);
      p2 = [f2[0] + side * (size + 22), f2[1]];
    } else if (n?.type === 'scenario') { // a scenario: outward on the helix, in its card's top-right corner on the flat map
      p3 = cyl(p.t, p.a, p.r + size + 14);
      p2 = f && f.w ? [f.x + f.w / 2 - size - 10, f.y - f.h / 2 + size + 8] : [f2[0] + 30, f2[1]];
      side = -1;
    } else { // an option or hypothesis off the strand: outward in both forms
      p3 = cyl(p.t, p.a, p.r + size + 14);
      p2 = [f2[0] + side * (size + 22), f2[1]];
    }
    return { p3, p2, size, side, badge: false, root: cl.root };
  }

  // ---- building GPU data -----------------------------------------------------------------
  const absorbing = (id) => flying.get(id)?.dir < 0;
  const shown = (id) => relNodes.has(id) && (places.has(id) || flat.has(id)) && (vis.has(id) || flying.has(id));
  const edgeShown = (e) => relEdges.has(e.id) && vis.has(e.from) && vis.has(e.to) && places.has(e.from) && places.has(e.to) && !absorbing(e.from) && !absorbing(e.to);
  const badgeRoots = () => { const s = new Set(); for (const b of bubbles.values()) if (b.badge) s.add(b.root); return s; };

  function buildMarks() {
    marks.begin();
    const badges = badgeRoots();
    for (const [id, birth] of relNodes) {
      if (!shown(id)) continue;
      const p = places.get(id), n = nodes.get(id);
      if (!n) continue;
      const hot = isContested(n), gold = isPreferred(n), faded = isFaded(n), sel = selection.has(id);
      const ink = hot ? C.hot : gold ? C.gold : C.ink;
      if (id === 'idea') {
        marks.add({ src: { id }, key: id, kind: 1, size: 6.5, fill: C.ink, keyline: 3, lift: 24, ring: [...C.ink, 1], ringR: 13, ringW: 1, birth });
        continue;
      }
      if (p?.on) {
        const off = STRAND_OFF[p.strand];
        const lift = tubeRadius(p.t, off) + 16 + 2;
        marks.add({ src: { id }, key: id, kind: 1, size: 5.5, fill: ink, keyline: 2.5, lift, birth,
          ring: gold ? [...C.gold, 1] : sel ? [...C.ink, 0.9] : null, ringR: sel ? 10.5 : 12, ringW: 1 });
        marks.add({ src: { id, port: true }, key: id, kind: 1, size: 3, fill: ink, keyline: 1.5, lift: tubeRadius(p.t, off + Math.PI) + 2, birth });
        continue;
      }
      const size = nodeSize(n, p);
      const strong = labelPriority(n, p) > 0;
      const dashed = isGhost(n) || faded || (n.type === 'signal' && (n.source?.state || 'unverified') === 'unverified');
      const badge = badges.has(id);
      marks.add({ src: { id }, key: id, kind: 0, size, dashed, lift: size + 1, birth,
        stroke: [...ink, faded ? 0.35 : strong || hot || gold ? 1 : 0.8],
        ring: gold ? [...C.gold, 1] : sel ? [...C.ink, 0.9] : badge ? [...C.ink, 0.55] : null,
        ringR: size + (gold ? 7 : badge && !sel ? 6 : 5), ringW: gold ? 1.2 : 1, ringDash: badge && !sel && !gold });
    }
    // cluster bubbles: a sliced sphere sized by the square root of what it holds
    for (const cl of clusters) {
      const b = bubbles.get(cl.id);
      if (!b || b.badge) continue;
      const hot = cl.contested > 0;
      marks.add({ src: { cluster: cl.id }, key: cl.id, kind: 0, size: b.size, lift: b.size + 2, birth: -1e9,
        stroke: [...(hot ? C.hot : C.ink), 0.9], ring: [...C.ink, 0.35], ringR: b.size + 5, ringW: 1, ringDash: true });
    }
    marks.end();
  }
  const wtmp = [0, 0, 0], AK = [1, 1];
  /** marks grow more slowly than the map as you zoom in (close up they would crowd the text) */
  const markK = () => Math.pow(Math.max(1, view.zoom), -0.45);
  function placeMark(src, out) {
    if (src.cluster) {
      const r = bubbleWorld(src.cluster, out);
      if (!r) { out[0] = out[1] = out[2] = 0; AK[0] = 0; AK[1] = 1; return AK; }
      AK[0] = 1; AK[1] = markK(); return AK;
    }
    const k = nodeWorld(src.id, out, !!src.port);
    if (!k) { out[0] = out[1] = out[2] = 0; AK[0] = 0; AK[1] = 1; return AK; }
    AK[0] = k.alpha; AK[1] = k.scale * markK(); return AK;
  }

  function curveFor(e) {
    const A = places.get(e.from), B = places.get(e.to);
    const sig = `${A.t},${A.a},${A.r}|${B.t},${B.a},${B.r}`;
    let c = curves.get(e.id);
    if (!c || c.sig !== sig) { c = { sig, pts: edgePath(A, B) }; curves.set(e.id, c); }
    return c.pts;
  }
  /** Is e a link of the flat tree (child -> its parent)? Then it is drawn as a level S-curve. */
  function treeLink(e) {
    const ft = flat.get(e.to), ff = flat.get(e.from);
    if (ft?.parent === e.from && ft.kind !== 'scenario') return 1;
    if (ff?.parent === e.to && ff.kind !== 'scenario') return -1;
    return 0;
  }
  function flatCurveFor(e, n) {
    const a = flatPt(e.from, false, [0, 0]), b = flatPt(e.to, false, [0, 0]);
    const dir = treeLink(e);
    const sig = `${a[0]},${a[1]}|${b[0]},${b[1]}|${n}|${dir}`;
    let c = flatCurves.get(e.id);
    if (!c || c.sig !== sig) {
      let pts;
      if (dir < 0) { // drawn from the parent: reverse so it still runs from e.from to e.to
        const r = flatEdge({ x: b[0], y: b[1] }, { x: a[0], y: a[1] }, n, true);
        pts = new Float32Array(n * 2);
        for (let i = 0; i < n; i++) { pts[i * 2] = r[(n - 1 - i) * 2]; pts[i * 2 + 1] = r[(n - 1 - i) * 2 + 1]; }
      } else pts = flatEdge({ x: a[0], y: a[1] }, { x: b[0], y: b[1] }, n, dir > 0);
      c = { sig, pts }; flatCurves.set(e.id, c);
    }
    return c.pts;
  }

  function buildEdges() {
    edgeRibbons.begin();
    const board = !!tree?.board;
    for (const e of edges.values()) {
      if (!edgeShown(e)) continue;
      const labelled = labelPriority(nodes.get(e.from), places.get(e.from)) > 0 || labelPriority(nodes.get(e.to), places.get(e.to)) > 0;
      const look = edgeLook(e, labelled);
      const pts = curveFor(e);
      const birth = Math.max(relEdges.get(e.id), revealAt.get(e.id) ?? -1e9);
      // the board's axes say what 'varies' says: on the flat map those links step back
      const group = board && e.verb === 'varies' ? 1 : 0;
      edgeRibbons.add(pts, { ...look, birth, key: 'e:' + e.id, group }, flatCurveFor(e, pts.length / 3));
    }
    // rungs: on-strand claims reach across to the other strand, where chat threads land
    for (const [id, birth] of relNodes) {
      const p = places.get(id);
      if (!p || !p.on || !p.port || !shown(id)) continue;
      const f = flat.get(id);
      const pts = new Float32Array([p.x, p.y, p.z, p.port.x, p.port.y, p.port.z]);
      const fp = f?.port ? new Float32Array([f.x, f.y, f.port.x, f.port.y]) : null;
      edgeRibbons.add(pts, { color: C.ink, alpha: 0.75, width: 1, fade: true, birth, key: 'n:' + id }, fp);
    }
    // stalks: a cluster bubble hangs off its root on a short dotted line
    for (const cl of clusters) {
      const b = bubbles.get(cl.id), p = places.get(cl.root);
      if (!b || b.badge || !p || !shown(cl.root)) continue;
      const f2 = flatPt(cl.root, false, [0, 0]);
      // (inside a scenario card on the flat map the bubble needs no stalk)
      const group = nodes.get(cl.root)?.type === 'scenario' ? 1 : 0;
      edgeRibbons.add(new Float32Array([p.x, p.y, p.z, ...b.p3]), { color: C.ink, alpha: 0.55, width: 0.9, dash: [1.5, 3.5], fade: true, birth: -1e9, key: 'c:' + cl.id, group },
        new Float32Array([f2[0], f2[1], b.p2[0], b.p2[1]]));
    }
    edgeRibbons.end();
  }

  function buildStatics() {
    staticRibbons.begin();
    // fine filaments between the strands, denser in places (from the design); rungs on the flat map
    const a = [0, 0, 0], b = [0, 0, 0];
    for (let t = 0.1; t < 1.0; t += 0.0075) {
      if (Math.sin(t * 23) + Math.sin(t * 61 + 1) < -0.35) continue;
      strandPoint(t, 0, a); strandPoint(t, Math.PI, b);
      const rx = railX(t);
      staticRibbons.add(new Float32Array([...a, ...b]), { color: C.ink, alpha: 0.16, width: 0.7, fade: true, clipT: t },
        new Float32Array([-rx, yOf(t), rx, yOf(t)]));
    }
    // before the idea arrives: a faint dotted axis shows where the map will grow
    if (!relNodes.size) {
      const m = 60, pts = new Float32Array((m + 1) * 3), fp = new Float32Array((m + 1) * 2);
      for (let i = 0; i <= m; i++) { const t = i / m; pts[i * 3] = AX(t); pts[i * 3 + 1] = yOf(t); pts[i * 3 + 2] = AZ(t); fp[i * 2] = 0; fp[i * 2 + 1] = yOf(t); }
      staticRibbons.add(pts, { color: C.dim, alpha: 0.35, width: 0.8, dash: [2, 7], fade: false }, fp);
    }
    // scenario bands at the horizon: faint rings, probable nearest the axis (helix only)
    const anyScenario = [...relNodes.keys()].some((id) => nodes.get(id)?.type === 'scenario');
    if (anyScenario) {
      for (const r of BAND_RADII) {
        const m = 96, pts = new Float32Array((m + 1) * 3);
        for (let i = 0; i <= m; i++) cyl(SCENARIO_T, (i / m) * TAU, r, pts, i * 3);
        staticRibbons.add(pts, { color: C.dim, alpha: 0.22, width: 0.8, dash: [2, 6], fade: true, group: 1 });
      }
    }
    // axis rings (helix, at a distance) that flatten into the axis rows of the flat map:
    // a ring seen edge-on is a line, stretched across the whole width
    if (tree && relNodes.size) {
      const bx0 = tree.bounds.minX - 80, bx1 = tree.bounds.maxX + 80, cxm = (bx0 + bx1) / 2, hw = (bx1 - bx0) / 2;
      for (const row of tree.rows) {
        const t = row.t !== undefined ? row.t : clamp((row.year - settings.now) / Math.max(1, settings.horizon - settings.now), 0, 1);
        const m = 72, pts = new Float32Array((m + 1) * 3), fp = new Float32Array((m + 1) * 2);
        const R = RAD(t) + 64, U = ms.k - TH(t) + view.rot;
        for (let i = 0; i <= m; i++) {
          const th = (i / m) * TAU;
          cyl(t, th, R, pts, i * 3);
          const wa = th - view.rot + U;   // its world angle once the helix is untwisted (see morph.js)
          fp[i * 2] = cxm + hw * Math.cos(wa); fp[i * 2 + 1] = row.y;
        }
        staticRibbons.add(pts, { color: C.dim, alpha: row.major ? 0.3 : 0.13, width: 0.8, dash: row.major ? null : [3, 5], fade: true, group: row.major ? 3 : 2 }, fp);
      }
      // the scenario board (or row) and the undated tray: frames on the flat map only
      const frame = (x, y, w, h, dash, alpha) => {
        const fp = flatRect(x - w / 2, y + h / 2, w, h, 4);
        const n = fp.length / 2, pts = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) { pts[i * 3] = fp[i * 2]; pts[i * 3 + 1] = fp[i * 2 + 1]; pts[i * 3 + 2] = 0; }
        staticRibbons.add(pts, { color: C.ink, alpha, width: 0.9, dash, fade: false, group: 2 }, fp);
      };
      if (tree.board) for (const sl of tree.board.slots || tree.board.cells) frame(sl.x, sl.y, sl.w, sl.h, sl.id ? null : [3, 4], sl.id ? 0.32 : 0.16);
      for (const [id, f] of flat) if (f.kind === 'scenario' && f.w && !(tree.board?.cells || []).some((c) => c.id === id) && relNodes.has(id)) frame(f.x, f.y, f.w, f.h, null, 0.32);
      if (tree.trayBox && [...relNodes.keys()].some((id) => flat.get(id)?.tray)) {
        const tb = tree.trayBox; frame(tb.x, tb.y, tb.w, tb.h, [2, 4], 0.22);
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
    if (hover && hover.kind !== 'cluster') focusItems.push(hover);
    if (hover?.kind === 'cluster') set(hover.id, 1);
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

  // ---- zoom and level ----------------------------------------------------------------------
  function checkLevel() {
    const lvl = levelFor(view.zoom, view.level);
    if (lvl !== view.level) { view.level = lvl; dirty.fold = true; dirty.statics = true; }
  }
  /** Zoom now, keeping the world point under `anchor` (screen px) where it is. */
  function zoomNow(z, anchor) {
    z = clamp(z, ZMIN, ZMAX);
    if (anchor) {
      const wpp0 = worldPerPx(), cosE = Math.cos(elevNow());
      const cx = 0.07 * view.w * wpp0 * (1 - ms.m) + view.camX * ms.m;
      const wx = cx + (anchor.x - view.w / 2) * wpp0, wy = view.camY - (anchor.y - view.h / 2) * wpp0 / cosE;
      view.zoom = z;
      const wpp1 = worldPerPx();
      if (flatTarget()) view.camX = view.camXTarget = wx - (anchor.x - view.w / 2) * wpp1;
      view.camY = view.camYTarget = wy + (anchor.y - view.h / 2) * wpp1 / cosE;
    } else view.zoom = z;
    const [lo, hi] = camYRange();
    view.camY = view.camYTarget = clamp(view.camYTarget, lo, hi);
    if (flatTarget()) { const [a, b] = camXRange(); view.camX = view.camXTarget = clamp(view.camXTarget, a, b); }
    checkLevel();
    invalidate(true);
  }
  /** Animate zoom (and optionally the centre) to z. to: world {x, y} to bring to the free-area centre. */
  function zoomTo(z, { anchor = null, to = null, dur = 420 } = {}) {
    z = clamp(z, ZMIN, ZMAX);
    view.tween = null; view.velX = view.velY = 0; view.rotVel = 0;
    let target = null;
    if (to) {
      const c = camFor(to.x, to.y, z);
      const [lo, hi] = camYRange(z);
      target = { x: c.x, y: clamp(c.y, lo, hi) };
      if (flatTarget()) { const [a, b] = camXRange(); target.x = clamp(target.x, a, b); }
    }
    if (reduced) {
      if (target) { view.zoom = z; view.camY = view.camYTarget = target.y; if (flatTarget()) view.camX = view.camXTarget = target.x; clampCam(); checkLevel(); invalidate(true); }
      else zoomNow(z, anchor);
      return;
    }
    let aw = null;
    if (anchor && !target) {
      const wpp0 = worldPerPx(), cosE = Math.cos(elevNow());
      const cx = 0.07 * view.w * wpp0 * (1 - ms.m) + view.camX * ms.m;
      aw = { x: cx + (anchor.x - view.w / 2) * wpp0, y: view.camY - (anchor.y - view.h / 2) * wpp0 / cosE };
    }
    view.ztween = { start: clock(), dur, z0: view.zoom, z1: z, anchor, aw, x0: view.camX, y0: view.camY, target };
    invalidate(true);
  }
  function stepZoomTween() {
    const tw = view.ztween;
    if (!tw) return false;
    const u = clamp((clock() - tw.start) / tw.dur, 0, 1), k = easeInOut(u);
    view.zoom = Math.exp(Math.log(tw.z0) + (Math.log(tw.z1) - Math.log(tw.z0)) * k);
    if (tw.target) {
      view.camY = view.camYTarget = tw.y0 + (tw.target.y - tw.y0) * k;
      if (flatTarget()) view.camX = view.camXTarget = tw.x0 + (tw.target.x - tw.x0) * k;
    } else if (tw.aw) {
      const wpp1 = worldPerPx(), cosE = Math.cos(elevNow());
      if (flatTarget()) view.camX = view.camXTarget = tw.aw.x - (tw.anchor.x - view.w / 2) * wpp1;
      view.camY = view.camYTarget = tw.aw.y + (tw.anchor.y - view.h / 2) * wpp1 / cosE;
    }
    if (u >= 1) { view.ztween = null; clampCam(); view.camY = view.camYTarget; if (flatTarget()) view.camX = view.camXTarget; }
    checkLevel();
    viewVersion++;
    return u < 1;
  }
  const freeCentre = () => { const f = free(); return { x: (f.x0 + f.x1) / 2, y: (f.y0 + f.y1) / 2 }; };
  /** The selected item's screen point when it is in the free area (button and key zooms close in on it), else null. */
  function selectionAnchor() {
    const f = free();
    for (const id of selection) {
      const e = edges.get(id);
      let q = null;
      if (e) { if (edgeShown(e)) q = { ...edgeMidPx(e), front: 1 }; } else if (vis.has(id)) q = screenOf(id);
      if (q && q.x > f.x0 && q.x < f.x1 && q.y > f.y0 && q.y < f.y1 && (ms.m >= 0.5 || q.front > -0.3)) return { x: q.x, y: q.y };
    }
    return null;
  }
  const zoomAnchor = () => selectionAnchor() || freeCentre();
  /** The visible item nearest the centre of the free area (front-facing on the helix), or null. */
  function itemNearCentre() {
    const f = free(), c = freeCentre();
    let best = null;
    for (const id of vis) {
      if (!nodes.has(id)) continue;
      const q = screenOf(id);
      if (!q || q.alpha < 0.5 || q.x < f.x0 || q.x > f.x1 || q.y < f.y0 || q.y > f.y1) continue;
      if (ms.m < 0.5 && q.front < -0.3) continue;
      const d = Math.hypot(q.x - c.x, (q.y - c.y) * 1.4);
      if (!best || d < best.d) best = { id, d, x: q.x, y: q.y };
    }
    return best;
  }
  /** Jump to a level. Closing in with nothing selected, it closes in on the item nearest the centre
   *  (on the flat map, brought to the centre with room for its text): the gap between the rails or
   *  the inside of the helix is no place to open a closer level on. */
  function zoomToLevel(levelId) {
    const z = LEVEL_ZOOM[levelId];
    if (!z) return;
    const sel = selectionAnchor();
    if (sel || z <= view.zoom * 1.05) { zoomTo(z, { anchor: sel || freeCentre() }); return; }
    // the selection out of view (or under a panel) is brought to the centre; else the nearest item
    const last = [...selection].pop(), e = last && edges.get(last);
    const ids = e ? [e.from, e.to] : last && (places.has(last) || flat.has(last)) ? [last] : [];
    if (!ids.length) { const it = itemNearCentre(); if (it) ids.push(it.id); }
    if (!ids.length) { zoomTo(z, { anchor: freeCentre() }); return; }
    if (flatTarget()) {
      let x = 0, y = 0;
      for (const id of ids) {
        const fp = flatPt(id, false, [0, 0]), fl = flat.get(id), side = fl?.kind === 'scenario' ? 0 : fl?.side || 1;
        x += fp[0] + side * 60; y += fp[1];
      }
      zoomTo(z, { to: { x: x / ids.length, y: y / ids.length } });
    } else {
      const ys = ids.map((id) => places.get(id)?.y).filter(Number.isFinite);
      zoomTo(z, ys.length ? { to: { x: 0, y: ys.reduce((a, b) => a + b, 0) / ys.length } } : { anchor: freeCentre() });
    }
  }

  function fit() {
    const f = free();
    const fw = Math.max(200, f.x1 - f.x0 - 40), fh = Math.max(200, f.y1 - f.y0 - 70);
    if (!flatTarget()) {
      const z = clamp(fh * view.visH / (view.h * (H + 150)), ZMIN, 1.1);
      view.rotVel = 0;
      zoomTo(z, { to: { x: 0, y: -H / 2 + 20 } });
      return;
    }
    // the flat map: fit what a level would show, from the most detailed level that fits
    let best = null;
    for (const lv of ['claims', 'structure', 'overview']) {
      const b = boundsAt(lv);
      const z = clamp(Math.min(fw / (b.maxX - b.minX), fh / (b.maxY - b.minY)) * view.visH / view.h, ZMIN, 1.25);
      best = { z, b };
      if (LEVEL_IDS.indexOf(levelFor(z)) >= LEVEL_IDS.indexOf(lv)) break;
    }
    zoomTo(best.z, { to: { x: (best.b.minX + best.b.maxX) / 2, y: (best.b.minY + best.b.maxY) / 2 } });
  }
  /** Extent of what the flat map shows at a level (labels included). */
  function boundsAt(levelId) {
    const rel = new Map();
    for (const id of relNodes.keys()) { const p = places.get(id); if (p) rel.set(id, p); }
    const res = fold(rel, [...edges.values()].filter((e) => relEdges.has(e.id)), { level: levelId, pinned: pinnedSet(), recent: recentSet(clock()) });
    const b = { minX: -260, maxX: 260, minY: yOf(1) - 30, maxY: 30 };
    const add = (x, y) => { b.minX = Math.min(b.minX, x); b.maxX = Math.max(b.maxX, x); b.minY = Math.min(b.minY, y); b.maxY = Math.max(b.maxY, y); };
    for (const id of res.visible) {
      const fp = flat.get(id); if (!fp) continue;
      if (fp.kind === 'scenario' && fp.w) { add(fp.x - fp.w / 2, fp.y + fp.h / 2); add(fp.x + fp.w / 2, fp.y - fp.h / 2); continue; }
      const out = fp.kind === 'column' ? 150 : fp.kind === 'rail' ? 170 : 40;
      add(fp.x + Math.min(0, fp.side || 0) * out, fp.y + 14); add(fp.x + Math.max(0, fp.side || 0) * out, fp.y - 14);
    }
    for (const cl of res.clusters) { const r = flat.get(cl.root); if (r) add(r.x + (r.side || 1) * 80, r.y); }
    if (tree?.board) { const bd = tree.board; add(bd.x - bd.w / 2 - 60, bd.y + bd.h / 2 + 40); add(bd.x + bd.w / 2, bd.y - bd.h / 2); }
    if (tree?.trayBox && [...relNodes.keys()].some((id) => flat.get(id)?.tray)) { const tb = tree.trayBox; add(tb.x - tb.w / 2 - 120, tb.y + tb.h / 2); }
    return b;
  }

  // ---- 3D <-> 2D ----------------------------------------------------------------------------
  function setMode(mode, { animate = true } = {}) {
    mode = mode === '2d' ? '2d' : '3d';
    if (mode === view.mode) return;
    view.mode = mode;
    view.tween = null; view.ztween = null; view.rotVel = 0; view.velX = view.velY = 0;
    if (mode === '2d') {
      view.rot3 = view.rot;
      ms.k = untwistTarget(clamp(-view.camY / H, 0, 1), view.rot);
      // the flat map opens with the axis in the middle of the free area, the year in view unchanged
      const c = camFor(0, view.camY);
      view.camX = view.camXTarget = c.x;
      const sel = [...selection].find((id) => flat.has(id) || places.has(id));
      if (sel) { // keep the selection on screen
        const f = flatPt(sel, false, [0, 0]); const fr = free(), wpp = worldPerPx();
        const sx = (f[0] - view.camX) / wpp + view.w / 2;
        if (sx < fr.x0 + 60 || sx > fr.x1 - 60) view.camX = view.camXTarget = f[0] - ((fr.x0 + fr.x1) / 2 - view.w / 2) * wpp;
      }
      const [a, b] = camXRange(); view.camX = view.camXTarget = clamp(view.camX, a, b);
    } else {
      view.rot = view.rot3;   // twist back up to where the helix was
      ms.k = untwistTarget(clamp(-view.camY / H, 0, 1), view.rot);
    }
    const [lo, hi] = camYRange(view.zoom, mode === '2d');
    const y1 = clamp(view.camY, lo, hi);
    const from = view.u, to = mode === '2d' ? 1 : 0;
    dirty.statics = true; dirty.edges = true; dirty.marks = true;
    if (!animate || reduced) {
      view.u = to; ms.m = to; view.morphAnim = null; view.camY = view.camYTarget = y1;
      requestAnimationFrame(keepSelectionInView);
    } else view.morphAnim = { start: clock(), dur: MORPH_MS * Math.abs(to - from) || 1, from, to, y0: view.camY, y1 };
    canvas.setAttribute('aria-label', mode === '2d'
      ? 'Map of futures as a flat tree. Drag to pan, scroll to travel in time, pinch to zoom. Arrow keys move to the nearest labelled item, Enter selects, Escape clears.'
      : 'Map of futures as a helix. Drag to turn, scroll to travel in time, pinch to zoom. Arrow keys move between labelled items, Enter selects, Escape clears.');
    root.dataset.mode = mode;
    onMode(mode);
    invalidate(true);
  }
  function stepMorph() {
    const a = view.morphAnim;
    if (!a) return false;
    const u = clamp((clock() - a.start) / a.dur, 0, 1);
    view.u = a.from + (a.to - a.from) * u;
    ms.m = easeInOut(view.u);
    view.camY = view.camYTarget = a.y0 + (a.y1 - a.y0) * easeInOut(u);
    if (u >= 1) { view.morphAnim = null; ms.m = view.u = a.to; dirty.statics = true; queueMicrotask(keepSelectionInView); }
    viewVersion++;
    return u < 1;
  }
  /** After a change of form the two layouts differ: bring the selection back into the free area if it left it. */
  function keepSelectionInView() {
    const id = [...selection].pop();
    if (!id || view.morphAnim) return;
    updateCamera();
    const e = edges.get(id);
    const ends = e ? [e.from, e.to] : [id];
    const f = free();
    const inside = ends.every((k) => {
      const q = vis.has(k) ? screenOf(k) : null;
      return q && q.x > f.x0 + 20 && q.x < f.x1 - 20 && q.y > f.y0 + 40 && q.y < f.y1 - 20 && (ms.m >= 0.5 || q.front > -0.3);
    });
    if (!inside) frame(id);
  }

  // ---- frame loop --------------------------------------------------------------------------
  // kind: true -> the view changed; 'input' -> only a pointer moved (render only if hover changes)
  let needsRender = true;
  function invalidate(kind) {
    if (kind === true) viewVersion++;
    if (kind !== 'input') { needsRender = true; projCache.clear(); }
    if (!raf) raf = requestAnimationFrame(tick);
  }

  let frameNo = 0;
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
    frameNo++;

    if (stepMorph()) busy = true;
    if (stepZoomTween()) busy = true;
    // camera: tween (frame()), inertia, smooth travel
    if (view.tween) {
      const tw = view.tween, u = clamp((now - tw.start) / tw.dur, 0, 1), k = easeInOut(u);
      view.rot = tw.rot0 + (tw.rot1 - tw.rot0) * k; view.camY = view.camYTarget = tw.y0 + (tw.y1 - tw.y0) * k;
      if (tw.x1 != null) view.camX = view.camXTarget = tw.x0 + (tw.x1 - tw.x0) * k;
      if (u >= 1) view.tween = null; else busy = true;
      viewVersion++;
    }
    if (!flatTarget() && !controls.dragging && Math.abs(view.rotVel) > 0.002 && !reduced) {
      view.rot += view.rotVel * dt; view.rotVel *= Math.exp(-dt * 3.2); busy = true; viewVersion++;
    } else if (!controls.dragging) view.rotVel = 0;
    if (flatTarget() && !controls.dragging && !reduced && (Math.abs(view.velX) > 4 || Math.abs(view.velY) > 4)) {
      pan(view.velX * dt, view.velY * dt, true);
      const d = Math.exp(-dt * 4.2); view.velX *= d; view.velY *= d; busy = true;
    } else if (!controls.dragging) { view.velX = 0; view.velY = 0; }
    if (Math.abs(view.camYTarget - view.camY) > 0.05) {
      view.camY = reduced ? view.camYTarget : view.camY + (view.camYTarget - view.camY) * (1 - Math.exp(-dt * 14));
      busy = true; viewVersion++;
    } else view.camY = view.camYTarget;
    if (Math.abs(view.camXTarget - view.camX) > 0.05) {
      view.camX = reduced ? view.camXTarget : view.camX + (view.camXTarget - view.camX) * (1 - Math.exp(-dt * 14));
      busy = true; viewVersion++;
    } else view.camX = view.camXTarget;
    // year rings on the helix show at a distance (crossfade)
    const ringTarget = view.level === 'overview' ? 1 : 0;
    if (view.ringA !== ringTarget) {
      view.ringA = reduced ? ringTarget : clamp(view.ringA + Math.sign(ringTarget - view.ringA) * dt * 1000 / FADE_MS, 0, 1);
      busy = true;
    }
    updateCamera();
    const m = ms.m;
    staticRibbons.setGroups(1, 1 - m, smooth(0.55, 1, m), view.ringA + (1 - view.ringA) * smooth(0.4, 1, m));
    edgeRibbons.setGroups(1, 1 - smooth(0, 0.6, m), smooth(0.55, 1, m), 1);

    if (dirty.fold) { refold(); dirty.fold = false; }
    // finished fly animations
    for (const [id, fl] of flying) {
      if (now - fl.start >= FLY_MS) { flying.delete(id); if (fl.dir < 0) { dirty.marks = true; dirty.edges = true; } }
      else busy = true;
    }
    if (stepGrowth(dt)) busy = true;
    if (dirty.swells || swellsMoving) { swellsMoving = buildSwells(now); dirty.swells = false; if (swellsMoving) busy = true; }
    if (dirty.marks) { buildMarks(); dirty.marks = false; dirty.hl = true; }
    if (dirty.edges) { buildEdges(); dirty.edges = false; dirty.hl = true; }
    if (dirty.statics) { buildStatics(); dirty.statics = false; }
    if (dirty.hl) { applyHighlight(); dirty.hl = false; }
    marks.place(placeMark);
    marks.setTime(now); edgeRibbons.setTime(now); staticRibbons.setTime(now);
    if (!reduced) for (const b of relNodes.values()) if (now - b < ARRIVE_MS + 40) { busy = true; break; }
    if (!reduced) for (const b of relEdges.values()) if (now - b < ARRIVE_MS + 40) { busy = true; break; }
    if (!reduced) for (const b of revealAt.values()) if (now - b < ARRIVE_MS + 40 && now > b - FLY_MS) { busy = true; break; }

    const c0 = performance.now();
    renderer.render(scene, camera);
    const c1 = performance.now();
    renderLabels();
    const c2 = performance.now();
    cpu.gl += c1 - c0; cpu.labels += c2 - c1; cpu.tick += c2 - (ts0); cpu.n++;
    frames++;
    const zk = `${view.zoom.toFixed(3)}|${view.level}`;
    if (zk !== lastZoomSent) { lastZoomSent = zk; onZoom({ z: view.zoom, level: view.level }); }
    if (busy || bench) invalidate();
    animating = busy;
  }
  let swellsMoving = false, frames = 0, bench = null;
  const cpu = { gl: 0, labels: 0, tick: 0, n: 0 };
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  // ---- screen positions (cached per frame) --------------------------------------------------
  const scrCache = new Map();
  let scrFrame = -1;
  function cacheFresh() { if (scrFrame !== frameNo || projVersion !== viewVersion) { scrCache.clear(); scrFrame = frameNo; } }
  const W3 = [0, 0, 0];
  function screenOf(id, port = false) {
    cacheFresh();
    const key = port ? id + '\u0001' : id;
    if (scrCache.has(key)) return scrCache.get(key);
    const k = nodeWorld(id, W3, port);
    let r = null;
    if (k) { const q = toScreen(W3[0], W3[1], W3[2], {}); r = { x: q.x, y: q.y, front: k.front, alpha: k.alpha }; }
    scrCache.set(key, r);
    return r;
  }
  function bubbleScreen(clId) {
    cacheFresh();
    const key = '\u0002' + clId;
    if (scrCache.has(key)) return scrCache.get(key);
    const w = bubbleWorld(clId, W3);
    let r = null;
    if (w) {
      const q = toScreen(W3[0], W3[1], W3[2], {});
      // a badge rides on its root: while the root flies out of a bubble, its count waits
      const alpha = !shown(w.b.root) ? 0 : w.b.badge ? (screenOf(w.b.root)?.alpha ?? 0) : 1;
      r = { x: q.x, y: q.y, front: w.front, r: w.b.size * pxPerWorld() * markK() + (w.b.badge ? 4 : 0), side: w.b.side || 1, alpha, badge: w.b.badge };
    }
    scrCache.set(key, r);
    return r;
  }
  function axisPx(t) {
    const out = [0, 0, 0];
    morph(AX(t), yOf(t), AZ(t), 0, yOf(t), ms, out);
    return toScreen(out[0], out[1], out[2], {});
  }
  function edgeScreen(e) {
    cacheFresh();
    const key = '\u0003' + e.id;
    if (scrCache.has(key)) return scrCache.get(key);
    const pts = curveFor(e), fp = flatCurveFor(e, pts.length / 3);
    const out = new Float32Array((pts.length / 3) * 2), q = {};
    for (let i = 0; i < pts.length / 3; i++) {
      morph(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2], fp[i * 2], fp[i * 2 + 1], ms, W3);
      toScreen(W3[0], W3[1], W3[2], q); out[i * 2] = q.x; out[i * 2 + 1] = q.y;
    }
    scrCache.set(key, out);
    return out;
  }
  function edgeMidPx(e) { const s = edgeScreen(e), i = Math.floor(s.length / 4) * 2; return { x: s[i], y: s[i + 1] }; }
  function railsPx() {
    const ty = clamp(-view.camY / H, 0.1, 1);
    const l = [0, 0, 0], r = [0, 0, 0];
    morph(AX(ty), yOf(ty), AZ(ty), -railX(ty) - 16, yOf(ty), ms, l);
    morph(AX(ty), yOf(ty), AZ(ty), railX(ty) + 16, yOf(ty), ms, r);
    return [toScreen(...l, {}).x, toScreen(...r, {}).x];
  }
  function notes() {
    const out = [];
    if (!tree) return out;
    const at = (x, y) => toScreen(x, y, 0, {});
    const bd = tree.board;
    if (bd && bd.cells?.some((c) => relNodes.has(c.id))) {
      const u1 = bd.axes?.u1, u2 = bd.axes?.u2;
      if (u1?.text) { const q = at(u1.x ?? bd.x, u1.y ?? bd.y + bd.h / 2 + 26); out.push({ key: 'ax:u1', text: u1.text, cls: 'axis', x: q.x - 120, y: q.y - 18, side: 1, maxW: 240, priority: 72 }); }
      if (u2?.text) { const q = at(u2.x ?? bd.x - bd.w / 2 - 18, u2.y ?? bd.y); out.push({ key: 'ax:u2', text: u2.text, cls: 'axis', x: q.x, y: q.y - 10, side: -1, maxW: 150, priority: 72 }); }
    }
    if (tree.trayBox && [...relNodes.keys()].some((id) => flat.get(id)?.tray)) {
      const tb = tree.trayBox, q = at(tb.x - tb.w / 2, tb.y + tb.h / 2);
      out.push({ key: 'tray', text: methodOf(settings).axis.kind === 'stages' ? 'Unplaced' : 'Undated', x: q.x + 4, y: q.y - 20, side: 1, priority: 71 });
    }
    return out;
  }
  function obstacles() {
    const out = [], s = pxPerWorld() * markK();
    for (const id of vis) {
      const q = screenOf(id);
      if (!q || q.x < -30 || q.x > view.w + 30 || q.y < -30 || q.y > view.h + 30) continue;
      const n = nodes.get(id), p = places.get(id);
      const r = Math.max(4, (id === 'idea' ? 13 : p?.on ? 6 : nodeSize(n, p)) * s) + 2;
      out.push({ x: q.x - r, y: q.y - r, w: 2 * r, h: 2 * r });
    }
    return out;
  }

  // ---- labels and picking (see helix/annotate.js) ------------------------------------------
  const ctx = {
    get nodes() { return nodes; }, get edges() { return edges; }, get places() { return places; }, get flat() { return flat; },
    get relNodes() { return relNodes; }, get selection() { return selection; }, get hover() { return hover; },
    get focusId() { return focusId; }, get reduced() { return reduced; }, get settings() { return settings; },
    get level() { return view.level; }, get budget() { return labelBudget(view.level); }, get vis() { return vis; },
    get clusters() { return clusters; }, get rounds() { return rounds; }, get morph() { return ms.m; }, get insets() { return insets; },
    get recent() { return recentSet(clock()); },
    view, clock, pxPerWorld, markK, edgeShown, curveFor, screenOf, screenOfPort: (id) => screenOf(id, true), bubbleScreen, axisPx, railsPx,
    edgeScreen, edgeMidPx, notes, obstacles,
    birth: (id) => relNodes.get(id) ?? null,
    pulsed: (id) => { if (pulses.has(id)) { pulses.delete(id); return true; } return false; },
  };
  function renderLabels() {
    const a = annotate(ctx);
    const rulerPad = methodOf(settings).axis.kind === 'stages' ? 124 : 64;
    labels.render({
      cands: a.cands, verbs: a.verbs, ruler: { x: view.w - insets.right - rulerPad, ticks: a.ticks },
      size: { w: view.w, h: view.h }, obstacles: a.obstacles, brackets: a.brackets, pulse: a.pulse,
      top: insets.top, plate: ms.m >= 0.5,
    });
  }
  const pick = (x, y) => pickAt(ctx, x, y);

  function labelledIds() {
    const out = [];
    const flatForm = ms.m >= 0.5;
    for (const id of vis) {
      const n = nodes.get(id), p = places.get(id);
      if (!n || (!p && !flat.has(id))) continue;
      if (!(labelPriority(n, p) > 0 || selection.has(id) || (flatForm && view.level !== 'overview') || view.level === 'claims' || view.level === 'detail')) continue;
      const q = screenOf(id);
      if (!q) continue;
      if (flatForm && (q.x < 0 || q.x > view.w || q.y < 0 || q.y > view.h)) continue;
      out.push({ id, x: q.x, y: q.y, t: p ? p.t : -1, a: p ? p.a : 0 });
    }
    return out.sort((a, b) => a.t - b.t || a.a - b.a);
  }

  // ---- public API ---------------------------------------------------------------------------
  function setSelection(ids) {
    const next = new Set(ids || []);
    if (next.size === selection.size && [...next].every((i) => selection.has(i))) return;
    selection = next; dirty.hl = true; dirty.marks = true; dirty.fold = true; invalidate();
  }

  // Bring a node into view, moving as little as possible. 3D: turn it to the front only if it is
  // at the back, travel only if it is near or past the top or bottom of the free area.
  // 2D: pan just enough to bring it inside the free area. A folded node is revealed (pinned).
  function frame(id) {
    const e = edges.get(id);
    let nid = places.has(id) || flat.has(id) ? id : e && e.from;
    if (!nid || (!places.has(nid) && !flat.has(nid))) return;
    if (!vis.has(nid) && nodes.has(nid)) { framedId = nid; dirty.fold = true; }
    updateCamera();
    const f = free();
    if (flatTarget()) {
      // the item with room for its text on its outward side; a link: both of its ends
      const wpp = worldPerPx(), text = view.level === 'detail' ? 280 : view.level === 'claims' ? 230 : 170;
      let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity, by1 = -Infinity;
      for (const k of e && !places.has(id) ? [e.from, e.to] : [nid]) {
        const fp = flatPt(k, false, [0, 0]), fl = flat.get(k);
        if (!fp) continue;
        const sx = (fp[0] - view.camX) / wpp + view.w / 2, sy = view.h / 2 - (fp[1] - view.camY) / wpp;
        const side = fl?.kind === 'scenario' ? 0 : fl?.side || 1;
        bx0 = Math.min(bx0, sx - 24 + Math.min(0, side) * text); bx1 = Math.max(bx1, sx + 24 + Math.max(0, side) * text);
        by0 = Math.min(by0, sy - 50); by1 = Math.max(by1, sy + (view.level === 'detail' ? 150 : 50));
      }
      if (bx0 > bx1) return;
      // pan just enough to bring the box inside the free area (centred when it cannot fit)
      const fit = (a0, a1, b0, b1) => (a1 - a0 > b1 - b0 ? (a0 + a1) / 2 - (b0 + b1) / 2 : a0 < b0 ? a0 - b0 : a1 > b1 ? a1 - b1 : 0);
      const dx = fit(bx0, bx1, f.x0 + 16, f.x1 - 80), dy = fit(by0, by1, f.y0 + 56, f.y1 - 16);
      if (!dx && !dy) { invalidate(); return; }
      const x1 = view.camX + dx * wpp, y1 = clamp(view.camY - dy * wpp, ...camYRange());
      if (reduced) { view.camX = view.camXTarget = x1; view.camY = view.camYTarget = y1; view.tween = null; }
      else view.tween = { start: clock(), dur: 600, rot0: view.rot, rot1: view.rot, y0: view.camY, y1, x0: view.camX, x1 };
      view.velX = view.velY = 0;
      invalidate(true);
      return;
    }
    const p = places.get(nid);
    if (!p) return;
    const q = toScreen(...worldOf(p), {});
    const atBack = p.r > 1 && Math.sin(p.a - view.rot) < -0.1;
    const covered = q.x > f.x1 - 20 || q.x < f.x0 + 20;
    const rot1 = atBack || covered ? view.rot + shortAngle(p.a - FRONT_VIEW - view.rot) : view.rot;
    // a link: travel to the middle of its two ends
    const pb = e && !places.has(id) ? places.get(e.to) : null;
    const yc = pb ? (p.y + pb.y) / 2 : p.y;
    const qc = pb ? toScreen(...worldOf({ ...p, y: yc }), {}) : q;
    const inY = qc.y > f.y0 + (f.y1 - f.y0) * 0.12 && qc.y < f.y1 - (f.y1 - f.y0) * 0.12;
    const y1 = inY ? view.camY : clamp(camFor(0, yc).y, ...camYRange());
    if (rot1 === view.rot && y1 === view.camY) { invalidate(); return; }
    if (reduced) { view.rot = rot1; view.camY = view.camYTarget = y1; view.tween = null; }
    else view.tween = { start: clock(), dur: 700, rot0: view.rot, rot1, y0: view.camY, y1 };
    view.rotVel = 0;
    invalidate(true);
  }
  function worldOf(p) { const o = [0, 0, 0]; morph(p.x, p.y, p.z, p.x, p.y, { m: 0, rot: view.rot, k: ms.k }, o); return o; }

  /** Frame a node at Detail: zoom in and centre it (3D: turned to the front). */
  function frameDetail(id) {
    const p = places.get(id), f = flatPt(id, false, [0, 0]);
    if (!p && !f) return;
    framedId = id; dirty.fold = true;
    const z = Math.max(view.zoom, LEVEL_ZOOM.detail);
    if (flatTarget()) { zoomTo(z, { to: { x: f[0] + 90, y: f[1] - 30 } }); return; }
    if (p && p.r > 1) {
      const rot1 = view.rot + shortAngle(p.a - Math.PI / 2 - view.rot);
      if (reduced) view.rot = rot1; else view.tween = { start: clock(), dur: 420, rot0: view.rot, rot1, y0: view.camY, y1: view.camY };
    }
    zoomTo(z, { to: { x: 0, y: p ? p.y : 0 } });
  }

  /** Open a cluster: zoom one level closer, centred on its bubble; its members fly out. */
  function openCluster(clId) {
    const b = bubbles.get(clId);
    if (!b) return;
    const i = LEVEL_IDS.indexOf(view.level);
    const next = LEVEL_IDS[Math.min(LEVEL_IDS.length - 1, Math.max(i + 1, LEVEL_IDS.indexOf('structure')))];
    const z = Math.max(view.zoom, LEVEL_ZOOM[next]);
    if (flatTarget()) { zoomTo(z, { to: { x: b.p2[0] + (b.side || 1) * 120, y: b.p2[1] } }); return; }
    const p = places.get(b.root);
    if (p && p.r > 1 && Math.sin(p.a - view.rot) < 0.3) {
      const rot1 = view.rot + shortAngle(p.a - FRONT_VIEW - view.rot);
      if (reduced) view.rot = rot1; else view.tween = { start: clock(), dur: 460, rot0: view.rot, rot1, y0: view.camY, y1: view.camY };
    }
    zoomTo(z, { to: { x: 0, y: b.p3[1] } });
  }

  function project(id) {
    if (projVersion !== viewVersion) { projCache.clear(); projVersion = viewVersion; }
    if (projCache.has(id)) return projCache.get(id);
    updateCamera();
    let res = null;
    const inView = (q) => q.x >= 0 && q.x <= view.w && q.y >= 0 && q.y <= view.h;
    if (nodes.has(id) && relNodes.has(id) && (places.has(id) || flat.has(id))) {
      if (vis.has(id)) {
        const p = places.get(id);
        const q = screenOf(id, !!(p?.on && p.port));
        if (q) res = { x: q.x, y: q.y, visible: inView(q) && q.alpha > 0.3, front: ms.m >= 0.5 || q.front > -0.15 };
      } else if (clusterOf.has(id)) {
        const cl = clusterOf.get(id), b = bubbleScreen(cl);
        if (b) res = { x: b.x, y: b.y, visible: inView(b), front: ms.m >= 0.5 || b.front > -0.15, cluster: cl };
      }
    } else if (edges.has(id) && edgeShown(edges.get(id))) {
      const q = edgeMidPx(edges.get(id));
      res = { x: q.x, y: q.y, visible: inView(q), front: true };
    }
    projCache.set(id, res);
    return res;
  }

  function setReducedMotion(on) {
    reduced = !!on;
    root.classList.toggle('hx-reduced', reduced);
    marks.setMotion(!reduced);
    if (reduced) {
      view.rotVel = 0; view.velX = view.velY = 0;
      if (view.tween) { view.rot = view.tween.rot1; view.camY = view.camYTarget = view.tween.y1; if (view.tween.x1 != null) view.camX = view.camXTarget = view.tween.x1; view.tween = null; }
      if (view.morphAnim) { view.u = ms.m = view.morphAnim.to; view.camY = view.camYTarget = view.morphAnim.y1; view.morphAnim = null; }
      if (view.ztween) { const tw = view.ztween; view.ztween = null; if (tw.target) { view.zoom = tw.z1; view.camY = view.camYTarget = tw.target.y; if (flatTarget()) view.camX = view.camXTarget = tw.target.x; } else zoomNow(tw.z1, tw.anchor); checkLevel(); }
      flying.clear(); revealAt.clear();
      dirty.marks = dirty.edges = true;
    }
    invalidate(true);
  }

  // ---- input --------------------------------------------------------------------------------
  // 2D: pan by screen px (drag direction)
  function pan(dxPx, dyPx, fromInertia = false) {
    const wpp = worldPerPx();
    view.camXTarget -= dxPx * wpp; view.camYTarget += dyPx * wpp;
    clampCam();
    if (!fromInertia || reduced) { view.camX = view.camXTarget; view.camY = view.camYTarget; }
    else { view.camX = view.camXTarget; view.camY = view.camYTarget; }
    invalidate(true);
  }
  // dyPx > 0 moves the view down the time axis (later years)
  function travel(dyPx) {
    const [lo, hi] = camYRange();
    view.camYTarget = clamp(view.camYTarget - dyPx * worldPerPx(), lo, hi);
    if (reduced) view.camY = view.camYTarget;
    invalidate(true);
  }
  const controls = attachControls(root, canvas, {
    view, invalidate, isReduced: () => reduced,
    mode: () => view.mode,
    pick: (x, y) => pick(x, y),
    pan, travel,
    zoomAt: (factor, anchor) => { view.ztween = null; zoomNow(view.zoom * factor, anchor); },
    stopTweens: () => { view.tween = null; view.ztween = null; },
    hover: (h) => {
      const same = (h && hover && h.kind === hover.kind && h.id === hover.id) || (!h && !hover);
      if (same) return;
      hover = h; dirty.hl = true; root.classList.toggle('hx-point', !!h);
      if (h?.kind === 'node' && !vis.has(h.id)) dirty.fold = true;
      onHover(h && h.kind !== 'cluster' ? h : null); invalidate();
    },
    select: (h) => onSelect(h && h.kind !== 'cluster' ? h : null),
    openCluster,
    dblclick: (hit, p) => {
      if (hit?.kind === 'node') frameDetail(hit.id);
      else if (hit?.kind === 'cluster') openCluster(hit.id);
      else {
        const i = LEVEL_IDS.indexOf(view.level);
        const next = LEVEL_IDS[Math.min(LEVEL_IDS.length - 1, i + 1)];
        zoomTo(Math.max(view.zoom * 1.2, LEVEL_ZOOM[next]), { anchor: p });
      }
    },
    action: (a) => onAction(a),
    focusList: labelledIds,
    getFocus: () => focusId,
    setFocus: (id) => {
      focusId = id; dirty.hl = true;
      if (id) {
        if (!vis.has(id)) dirty.fold = true;
        const n = nodes.get(id); live.textContent = n ? `${n.text}${nodeTag(n, settings).tag ? ', ' + nodeTag(n, settings).tag : ''}` : '';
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
  root.dataset.mode = view.mode;
  canvas.setAttribute('aria-label', view.mode === '2d'
    ? 'Map of futures as a flat tree. Drag to pan, scroll to travel in time, pinch to zoom. Arrow keys move to the nearest labelled item, Enter selects, Escape clears.'
    : 'Map of futures as a helix. Drag to turn, scroll to travel in time, pinch to zoom. Arrow keys move between labelled items, Enter selects, Escape clears.');

  return {
    update,
    select: setSelection,
    frame,
    project,
    setReducedMotion,
    resize,
    flushArrivals,
    /** '3d' | '2d': the form the map shows (or is turning into) */
    get mode() { return view.mode; },
    setMode,
    setZoom(z, { anchor } = {}) { zoomTo(z, { anchor: anchor || zoomAnchor() }); },
    zoomBy(factor, { anchor } = {}) { const base = view.ztween ? view.ztween.z1 : view.zoom; zoomTo(base * factor, { anchor: anchor || zoomAnchor(), dur: 260 }); },
    zoomToLevel,
    fit,
    getZoom() { return { z: view.zoom, level: view.level }; },
    /** px of the map covered by the inspector or panels: fit, frame and centring use the rest */
    setInsets({ top = 0, right = 0, bottom = 0, left = 0 } = {}) {
      const next = { top: Math.max(0, top), right: Math.max(0, right), bottom: Math.max(0, bottom), left: Math.max(0, left) };
      if (Object.keys(next).every((k) => next[k] === insets[k])) return;
      insets = next; invalidate(true);
    },
    dispose() {
      cancelAnimationFrame(raf); raf = 0; clearTimeout(releaseTimer); clearTimeout(recentTimer);
      ro?.disconnect(); controls.dispose();
      strands.dispose(); marks.dispose(); edgeRibbons.dispose(); staticRibbons.dispose();
      renderer.dispose(); renderer.forceContextLoss?.();
      labels.dispose(); root.remove();
    },
    /** dev helpers (demo and tests): state, and frame times while turning / panning / morphing */
    _debug: {
      get frames() { return frames; },
      view, places: () => places, flat: () => flat, tree: () => tree, annotate: () => annotate(ctx), ctx, released: () => relNodes.size, queued: () => queue.length,
      vis: () => vis, clusters: () => clusters, morph: () => ms.m, labels: (kind) => labels.count(kind), rounds: () => rounds,
      measure(n = 120) {
        return measureFrames(n, (i) => {
          if (flatTarget()) { view.camX += Math.sin(i / 12) * 6; view.camXTarget = view.camX; } else view.rot += 0.01;
          viewVersion++;
        });
      },
      /** frame times during one 3D -> 2D -> 3D round trip */
      measureMorph() {
        const start = view.mode;
        return new Promise((resolve) => {
          const times = []; let last = 0, phase = 0;
          bench = true; Object.assign(cpu, { gl: 0, labels: 0, tick: 0, n: 0 });
          setMode(start === '2d' ? '3d' : '2d');
          const step = (ts) => {
            if (last) times.push(ts - last);
            last = ts;
            if (!view.morphAnim) {
              if (phase === 0) { phase = 1; setMode(start); } else {
                bench = null; const k = Math.max(1, cpu.n);
                const avg = times.reduce((a, b) => a + b, 0) / times.length;
                resolve({ avg, max: Math.max(...times), p95: [...times].sort((a, b) => a - b)[Math.floor(times.length * 0.95)], frames: times.length, cpuTick: cpu.tick / k, cpuRenderCall: cpu.gl / k, cpuLabels: cpu.labels / k });
                return;
              }
            }
            invalidate(); requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        });
      },
    },
  };

  function measureFrames(n, move) {
    return new Promise((resolve) => {
      const times = []; let last = 0;
      bench = true; Object.assign(cpu, { gl: 0, labels: 0, tick: 0, n: 0 });
      const step = (ts) => {
        if (last) times.push(ts - last);
        last = ts; move(times.length);
        if (times.length >= n) {
          bench = null; const avg = times.reduce((a, b) => a + b, 0) / times.length; const k = Math.max(1, cpu.n);
          resolve({ avg, max: Math.max(...times), p95: [...times].sort((a, b) => a - b)[Math.floor(times.length * 0.95)], frames: times.length, cpuTick: cpu.tick / k, cpuRenderCall: cpu.gl / k, cpuLabels: cpu.labels / k });
          return;
        }
        invalidate(); requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }
}
