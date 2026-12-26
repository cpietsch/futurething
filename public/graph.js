// Dual-mode Three.js map view: readable 3D Helix ('helix') and 2D layered DAG Graph ('graph').
// Uses one PerspectiveCamera smoothly morphing between flat 2D (fov 2°, elev 0°, 1 world unit = 1 CSS px)
// and airy 3D Helix (fov 26°, elev 14°), instanced SDF node glyphs, screen-space Bézier curves with
// 3D-projected directional arrowheads, depth cueing, and crisp HTML label plates.

import * as THREE from 'three';
import { DEFAULT_SETTINGS } from '../shared/protocol.js';
import { methodOf } from '../shared/methods/index.js';
import { createGraphLayout, edgeCurve2D, rectPolyline, yOf, GRAPH } from './graph/layout.js';
import { createHelixLayout, helixEdgeCurve, helixStrandPts, helixRingPts, rotateY, HELIX } from './graph/helix-layout.js';
import { createGuides } from './graph/guides.js';
import { createEdges } from './graph/edges.js';
import { createNodes } from './graph/nodes.js';
import { createLabels } from './graph/labels.js';
import {
  TOKENS, C, nodeShape, nodeColor, nodeSize, nodeTag, labelPriority, edgeLook, SKELETON,
  isGhost, isContested, isPreferred, isFaded, isAnchorType, isAnswerType,
} from './graph/look.js';
import { attachControls } from './graph/controls.js';
import { annotate, pickAt } from './graph/annotate.js';
import { helixColumns, stageWidth } from './graph/columns.js';
import { gather } from './graph/group.js';
import { LEVELS, LEVEL_ZOOM, levelFor, fold, labelBudget } from './view/zoom.js';

const ELEV_3D = 14 * Math.PI / 180;
const TAN2 = Math.tan(1 * Math.PI / 180);     // 2° FOV for flat 2D
const TAN3 = Math.tan(13 * Math.PI / 180);    // 26° FOV for airy 3D helix
const FRONT_VIEW = 1.15;
const MORPH_MS = 650;
const IDLE_DELAY_MS = 2500;
const IDLE_ROT_SPEED = 0.055; // rad/s (~3.1 deg/s)
const ARRIVE_MS = 380;
const BATCH = 4, BATCH_MS = 250;
const HOLD_MS = 400;
const FLY_MS = 380;
const RECENT_MS = 4000;
const ZMIN = 0.35, ZMAX = 5;
const HOME_Z = 0.76;          // the smallest zoom that still shows Structure from wherever one comes
const SLIM_W = 560;           // a free width below this (a phone, or the map beside an open card) carries one column
const RING_1 = HELIX.BASE_R + 68; // the first ring around the strands
const LEVEL_IDS = LEVELS.map((l) => l.id);
const easeInOut = (u) => (u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const shortAngle = (d) => ((d + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;

export function createGraph(container, {
  onSelect = () => {}, onHover = () => {}, onZoom = () => {}, onMode = () => {}, onAction = () => {},
  reducedMotion = false, mode: initialMode = 'helix',
} = {}) {
  // ---- DOM ----------------------------------------------------------------------------------
  const root = document.createElement('div');
  root.className = 'gx-root';
  container.appendChild(root);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setClearColor(TOKENS.ground, 1);
  const canvas = renderer.domElement;
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'application');
  root.appendChild(canvas);

  const labels = createLabels(root);
  const live = document.createElement('div');
  live.className = 'gx-sr';
  live.setAttribute('aria-live', 'polite');
  root.appendChild(live);

  // ---- Three.js scene -----------------------------------------------------------------------
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(26, 1, 10, 60000);
  const guides = createGuides({ renderOrder: 0 });
  const edgesMesh = createEdges({ renderOrder: 1 });
  const nodesMesh = createNodes({ renderOrder: 3 });
  scene.add(guides.mesh, edgesMesh.group, nodesMesh.mesh);

  // ---- state --------------------------------------------------------------------------------
  const layout = createGraphLayout();
  const helixLayout = createHelixLayout();
  let settings = { ...DEFAULT_SETTINGS };
  let nodes = new Map(), edges = new Map();
  let layoutRes = null;
  let places = new Map();
  let hPlaces = new Map();
  const relNodes = new Map();
  const relEdges = new Map();
  const arrived = new Map();
  let queue = [];
  let lastRelease = -1e9, releaseTimer = 0;
  let initialized = false;
  let selection = new Set();
  let hover = null, focusId = null, framedId = null;
  let opened = null;            // root of the group the visitor unfolded in place
  let reduced = !!reducedMotion;
  const curves2D = new Map();
  const curves3D = new Map();
  const nodeKeys = new Map();
  const t0 = performance.now();
  const clock = () => performance.now() - t0;

  const startMode = initialMode === 'graph' ? 'graph' : 'helix';
  const view = {
    mode: startMode, m: startMode === 'helix' ? 1 : 0, mTarget: startMode === 'helix' ? 1 : 0, morphAnim: null,
    rot: 0, rotVel: 0,
    camX: 0, camY: 0, camXTarget: 0, camYTarget: 0, velX: 0, velY: 0,
    shift: 0, // px the helix axis stands off the middle of the canvas, to sit in the free part
    squeeze: 1, tuck: 1, // how wide the helix and its outer rings are drawn: below 1 they leave room for names on a narrow map
    home: true, // nothing has moved the view since it opened or was fitted
    zoom: 1, tween: null, ztween: null,
    w: 1, h: 1, dpr: 1, visH: 940, centerZ: -1000, placedTop: false, level: 'structure',
  };
  let insets = { top: 0, right: 0, bottom: 0, left: 0 };
  const dirty = { nodes: true, edges: true, guides: true, hl: true, fold: true };
  let viewVersion = 0;
  let raf = 0, lastFrame = 0, animating = false, contextLost = false;
  const M = new THREE.Matrix4();
  const projCache = new Map();
  let projVersion = -1;

  // folding (semantic zoom)
  let vis = new Set();
  let clusters = [];
  let clusterOf = new Map();
  let openGroup = null;         // the unfolded group, as long as the level folds groups at all
  let gathered = null;          // where its items stand in the Graph: { key, at: Map(id -> [x, y]), w, h }
  const flying = new Map();
  const revealAt = new Map();
  const pulses = new Set();
  let recentTimer = 0;
  let idleTimer = 0;
  let lastInteract = -1e9;
  let idleBlend = 0;
  let foldedOnce = false;
  let lastZoomSent = '';

  function markInteract() {
    lastInteract = clock();
    idleBlend = 0;
    clearTimeout(idleTimer);
    idleTimer = 0;
  }
  // The bare strands turn slowly while they wait for a question. Once there is something to read the
  // map holds still: names must not move away from the reader.
  function canIdleRotate() {
    return relNodes.size === 0 && isHelixTarget() && !view.morphAnim && !reduced && !contextLost && !document.hidden
      && !controls.dragging && !view.tween && !view.ztween && Math.abs(view.rotVel) <= 0.002
      && !hover && selection.size === 0 && !focusId;
  }
  function scheduleIdleCheck(now) {
    if (idleTimer) return;
    const wait = Math.max(40, IDLE_DELAY_MS - (now - lastInteract));
    idleTimer = setTimeout(() => { idleTimer = 0; invalidate(); }, wait);
  }
  function onVisibility() {
    if (!document.hidden) invalidate();
  }
  document.addEventListener('visibilitychange', onVisibility);

  // Static helix rail polylines (cached in local space, rotated on buildGuides)
  const groundRailLocal = helixStrandPts('ground', 96);
  const futureRailLocal = helixStrandPts('future', 96);

  // ---- WebGL context lifecycle --------------------------------------------------------------
  function onContextLost(ev) {
    ev.preventDefault();
    contextLost = true;
    cancelAnimationFrame(raf);
    raf = 0;
  }
  function onContextRestored() {
    contextLost = false;
    renderer.setClearColor(TOKENS.ground, 1); // three.js starts again with black
    Object.assign(dirty, { nodes: true, edges: true, guides: true, hl: true });
    invalidate(true);
  }
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);

  // ---- sizing and camera --------------------------------------------------------------------
  const free = () => ({ x0: insets.left, x1: view.w - insets.right, y0: insets.top, y1: view.h - insets.bottom });
  const isHelixTarget = () => view.mode === 'helix';
  const elevNow = () => ELEV_3D * view.m;
  const visHNow = () => view.h + (Math.max(940, view.h) - view.h) * view.m;
  const worldPerPx = (z = view.zoom) => visHNow() / z / view.h;
  const isSlim = () => insetWidth() < SLIM_W;
  const insetWidth = () => view.w - insets.left - insets.right;
  /** Room for the axis at the right edge. On a slim map its words stand on the line instead of beside it. */
  const rulerPad = () => {
    const stages = methodOf(settings).axis.kind === 'stages';
    if (isSlim()) return stages ? 30 : 42;
    return stages ? stageWidth(methodOf(settings).axis.stops) : 64;
  };
  /** Where the helix stands, how wide it is drawn, and which columns of names it has beside it. */
  function stance(z = view.zoom, level = view.level) {
    const f = free();
    const s = helixColumns({ x0: f.x0, x1: f.x1, ruler: rulerPad(), pxPerUnit: 1 / worldPerPx(z) });
    // Close up on a wide map one stands inside the helix: names go beside their marks.
    if ((level === 'claims' || level === 'detail') && s.squeeze < 1 && !isSlim()) return { axis: (f.x0 + f.x1 - rulerPad()) / 2, reach: 0, left: 0, right: 0, squeeze: 1, tuck: 1 };
    return s;
  }
  function settleStance() {
    const s = stance();
    view.shift = s.axis - view.w / 2;
    view.squeeze = s.squeeze; view.tuck = s.tuck;
    dirty.edges = dirty.guides = true;
  }

  /**
   * The view the map opens on, and comes back to with Fit: the question and all that follows from
   * it, at a zoom that keeps the names readable. In the Graph what the question rests on may run off
   * the sides; the question itself never does.
   */
  function homeView(mode = view.mode) {
    const f = free(), top = Math.max(52, f.y0);
    if (mode === 'helix') {
      // Down to the front of the last ring, which is drawn lower than the end of the axis, clear of the legend.
      const whole = (f.y1 - 56 - top - questionTop(0.8)) * Math.max(940, view.h) / (view.h * (HELIX.H + 70));
      // On a map as low as a phone on its side the whole helix only fits from further away: better that
      // than a view without the scenarios or the answer.
      const z = whole < 0.66 ? 0.6 : clamp(whole, HOME_Z, 1);
      return { z, x: 0, y: camYRange(z, true)[1] };
    }
    const b = { minX: -120, maxX: 220, minY: yOf(1) - 60 };
    for (const [id, p] of places) {
      if (!relNodes.has(id) || p.tray || p.id === 'idea') continue;
      const type = nodes.get(id)?.type;
      if (!p.scenario && !isAnchorType(type) && !isAnswerType(type) && !(p.on && p.strand === 'future')) continue;
      const half = p.w ? p.w / 2 + 20 : 0;
      b.minX = Math.min(b.minX, p.x - (half || 40));
      b.maxX = Math.max(b.maxX, p.x + (half || GRAPH.NODE_W));
      b.minY = Math.min(b.minY, p.y - (p.h ? p.h / 2 : 60));
    }
    // On a wide map the items without a date stand beside the question: leave them their place above it.
    const tb = !isSlim() && layoutRes?.trayBox, above = tb ? (tb.y + tb.h / 2) * 0.6 + 21 : 44;
    const right = f.x1 - rulerPad(), y0 = top + above, room = { w: right - f.x0 - 24, h: f.y1 - 62 - y0 };
    let z = clamp(Math.min(room.w / (b.maxX - b.minX), room.h / -b.minY), 0.42, 1);
    if (z < HOME_Z) z = z > 0.7 ? HOME_Z : Math.min(z, 0.66); // never on the border between two levels
    const half = room.w / 2 / z, cx = clamp((b.minX + b.maxX) / 2, 150 / z - half, half - 60 / z);
    return { z, x: cx - ((f.x0 + right) / 2 - view.w / 2) / z, y: (y0 - view.h / 2) / z };
  }

  function resize() {
    const r = container.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (w === view.w && h === view.h && dpr === view.dpr && view.placedTop) return;
    view.w = w; view.h = h; view.dpr = dpr;
    view.visH = Math.max(940, h);
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    nodesMesh.setDpr(dpr);
    edgesMesh.setView(w * dpr, h * dpr, dpr);
    guides.setView(w * dpr, h * dpr, dpr);
    view.placedTop = true;
    if (view.home) goHome(); // also when a phone is turned, or the window changes, before anyone moved the map
    else {
      clampCam();
      view.camX = view.camXTarget;
      view.camY = view.camYTarget;
    }
    settleStance();
    invalidate(true);
  }
  function goHome() {
    const v = homeView();
    view.zoom = v.z;
    view.camX = view.camXTarget = v.x;
    view.camY = view.camYTarget = v.y;
    view.home = true;
    checkLevel();
  }

  /** How far below the toolbar the question of the helix stands: with room above it for items without a date. */
  function questionTop(z) {
    const tb = layoutRes?.trayBox, wpp = Math.max(940, view.h) / z / view.h; // also asked for while the Graph still shows
    return Math.max(isSlim() ? 42 : 56, tb ? (tb.y + tb.h / 2 - 44) / wpp + 32 : 0);
  }
  function camYRange(z = view.zoom, helix = isHelixTarget()) {
    const wpp = (helix ? Math.max(940, view.h) : view.h) / z / view.h;
    const half = (view.h * wpp) / 2;
    const topPad = Math.max(96, insets.top + 52) * wpp;
    if (helix) {
      const top = Math.max((Math.max(52, insets.top) + questionTop(z)) * wpp - half, 40 - HELIX.H * 0.6);
      // Close up, the last ring is drawn lower than the end of the axis: let the camera follow it.
      // And a sheet along the bottom covers part of the window: the end of the axis has to come up above it.
      return [Math.min(top, -HELIX.H + 80 - clamp((z - 1) * 110, 0, 240) - insets.bottom * wpp), top];
    }
    const b = layoutRes?.bounds || { minY: -GRAPH.H - 120, maxY: 120 };
    const padY = Math.max(140, view.h * 0.3 / z);
    const minY = b.minY - padY + half - insets.bottom * wpp;
    const maxY = Math.max(b.maxY + padY - half, topPad - half);
    return [Math.min(minY, maxY), Math.max(minY, maxY)];
  }

  function camXRange(z = view.zoom) {
    const b = layoutRes?.bounds || { minX: -500, maxX: 500 };
    const half = view.w / (2 * z);
    const padX = Math.max(160, view.w * 0.35 / z);
    const minX = b.minX - padX + half;
    const maxX = b.maxX + padX - half;
    return [Math.min(minX, maxX), Math.max(minX, maxX)];
  }

  function clampCam() {
    const [lo, hi] = camYRange();
    view.camYTarget = clamp(view.camYTarget, lo, hi);
    if (!isHelixTarget()) {
      const [a, b] = camXRange();
      view.camXTarget = clamp(view.camXTarget, a, b);
    }
  }

  function updateCamera() {
    const m = view.m;
    const tanHalf = TAN2 + (TAN3 - TAN2) * m;
    const elev = elevNow();
    const vh = visHNow();
    const dist = vh / (2 * tanHalf);
    const cx = view.camX * (1 - m);
    camera.fov = (2 * Math.atan(tanHalf) * 180) / Math.PI;
    camera.aspect = view.w / view.h;
    camera.zoom = view.zoom;
    camera.near = Math.max(5, dist - 2800);
    camera.far = dist + 2800;
    camera.position.set(cx, view.camY + dist * Math.sin(elev), dist * Math.cos(elev));
    camera.lookAt(cx, view.camY, 0);
    const shift = view.shift * m;
    if (Math.abs(shift) > 0.25) camera.setViewOffset(view.w, view.h, -shift, 0, view.w, view.h);
    else if (camera.view?.enabled) camera.clearViewOffset();
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    M.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    view.centerZ = -dist;
    for (const part of [guides, edgesMesh, nodesMesh]) part.setDepth(m, view.centerZ, 1 + (view.squeeze - 1) * m);
  }

  function toScreen(x, y, z, out = {}) {
    const el = M.elements;
    const w = el[3] * x + el[7] * y + el[11] * z + el[15];
    out.x = ((el[0] * x + el[4] * y + el[8] * z + el[12]) / w + 1) * 0.5 * view.w;
    out.y = (1 - (el[1] * x + el[5] * y + el[9] * z + el[13]) / w) * 0.5 * view.h;
    return out;
  }

  function camFor(wx, wy, z = view.zoom) {
    const f = free(), wpp = worldPerPx(z), cosE = Math.cos(elevNow());
    return {
      x: wx - ((f.x0 + f.x1) / 2 - view.w / 2) * wpp,
      y: wy + ((f.y0 + f.y1) / 2 - view.h / 2) * wpp / Math.max(0.2, cosE),
    };
  }

  // ---- updates from the shell ---------------------------------------------------------------
  function lookSig(n) {
    return [
      settings.method, n.version, n.status, n.text, n.year, n.stage, n.band,
      n.prefs?.length || 0, n.objections?.length || 0, n.source?.state, n.source?.passage ? 1 : 0,
      n.inferred ? 1 : 0, n.branch,
    ].join('|');
  }

  function update({ nodes: ns = [], edges: es = [], settings: s, selection: sel } = {}) {
    if (s) settings = { ...DEFAULT_SETTINGS, ...s };
    const nextNodes = new Map(ns.map((n) => [n.id, n]));
    const nextEdges = new Map(es.map((e) => [e.id, e]));
    const snapshot = !initialized && ns.length > 0;
    for (const n of ns) {
      const sig = lookSig(n);
      if (!nodes.has(n.id) && !relNodes.has(n.id)) {
        if (snapshot) relNodes.set(n.id, -1e9);
        else queue.push({ kind: 'node', id: n.id, at: clock() });
      }
      if (nodeKeys.get(n.id) !== sig) { nodeKeys.set(n.id, sig); dirty.nodes = true; }
    }
    for (const e of es) {
      if (!edges.has(e.id) && !relEdges.has(e.id)) {
        if (snapshot) relEdges.set(e.id, -1e9);
        else queue.push({ kind: 'edge', id: e.id });
      } else if (edges.get(e.id) !== e) dirty.edges = true;
    }
    const gone = [...nodes.keys()].filter((id) => !nextNodes.has(id));
    for (const id of gone) {
      relNodes.delete(id); arrived.delete(id); nodeKeys.delete(id); flying.delete(id);
      if (focusId === id) focusId = null;
      if (opened === id) opened = null;
    }
    labels.drop(gone);
    labels.drop(gone.map((id) => 'card:' + id));
    for (const id of edges.keys()) {
      if (!nextEdges.has(id)) { relEdges.delete(id); curves2D.delete(id); curves3D.delete(id); revealAt.delete(id); }
    }
    queue = queue.filter((q) => (q.kind === 'node' ? nextNodes.has(q.id) : nextEdges.has(q.id)));
    nodes = nextNodes;
    edges = nextEdges;
    if (ns.length) initialized = true;
    if (canvasCount !== ns.length) nameMap();
    layoutRes = layout.compute(ns, es, settings);
    places = layoutRes.places;
    hPlaces = helixLayout.compute(ns, es, settings, places);
    if (sel) setSelection(sel);
    if (snapshot && view.home) goHome();
    Object.assign(dirty, { nodes: true, edges: true, guides: true, hl: true, fold: true });
    pump();
    invalidate();
  }

  // ---- paced arrivals -----------------------------------------------------------------------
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
        if (q.id !== 'idea' && !hasEdge(q.id) && now - q.at < HOLD_MS) { rest.push(q); continue; }
        relNodes.set(q.id, birth); arrived.set(q.id, now); used += 1;
      } else {
        const e = edges.get(q.id);
        if (e && relNodes.has(e.from) && relNodes.has(e.to)) { relEdges.set(q.id, birth); used += 0.5; }
        else rest.push(q);
      }
    }
    queue = rest.filter((q) => {
      if (q.kind !== 'edge') return true;
      const e = edges.get(q.id);
      if (e && relNodes.has(e.from) && relNodes.has(e.to)) { relEdges.set(q.id, birth); return false; }
      return true;
    });
    if (used > 0) lastRelease = now;
    Object.assign(dirty, { nodes: true, edges: true, guides: true, hl: true, fold: true });
    invalidate();
  }
  /** What a screen reader says about the map, and how the keys work on it. */
  let canvasCount = 0;
  function nameMap() {
    canvasCount = nodes.size;
    canvas.tabIndex = canvasCount ? 0 : -1;
    canvas.setAttribute('aria-label', `Map of ${canvasCount} ${canvasCount === 1 ? 'item' : 'items'}. Arrow keys move between items, Enter opens one, Tab leaves the map. The Outline button shows the same map as text.`);
  }
  function hasEdge(id) {
    for (const e of edges.values()) if (e.from === id || e.to === id) return true;
    return false;
  }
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

  // ---- semantic zoom folding ----------------------------------------------------------------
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
  function node2DPt(id) {
    return gathered?.at.get(id) || ownPt(id);
  }
  function ownPt(id) {
    const p = places.get(id);
    if (!p) return null;
    if (p.kind === 'scenario' && p.w) return [p.x - p.w / 2 + 18, p.y + p.h / 2 - 22];
    return [p.x, p.y];
  }
  const rootOf = (clId) => { const id = clId && clId.slice(3); return id && places.has(id) ? id : null; };
  /** What the legend has to explain: only the marks and lines that are on this map. */
  function legendKeys() {
    const keys = new Set();
    for (const id of relNodes.keys()) {
      const n = nodes.get(id);
      if (!n || n.type === 'idea') continue; // the question carries its own words
      const shape = nodeShape(n);
      keys.add(shape === 2 ? 'premise' : shape === 3 ? (isUnverified(n) ? 'open' : 'context') : 'claim');
      if (isContested(n)) keys.add('hot');
      if (isPreferred(n)) keys.add('gold');
    }
    for (const id of relEdges.keys()) {
      const e = edges.get(id);
      if (!e) continue;
      keys.add(e.verb === 'rests_on' ? 'rests' : e.verb === 'evidence_for' ? 'evidence' : e.verb === 'contradicts' ? 'against' : 'leads');
      if (isContested(e)) keys.add('hot');
    }
    return keys;
  }
  /** In the Graph the items of the unfolded group stand together, at the scale of the moment it opened. */
  function gatherGroup(animate, now) {
    const key = openGroup && !isHelixTarget() ? `${openGroup.root}|${openGroup.members}` : '';
    if (key === (gathered?.key || '')) return;
    const was = gathered;
    gathered = null;
    if (key) {
      const [x, y] = ownPt(openGroup.root), f = free(), z = view.zoom, room = f.x1 - f.x0 - rulerPad();
      const n = openGroup.members.length, cols = clamp(Math.ceil(Math.sqrt(n * 1.5)), 1, Math.max(2, Math.floor(room / 204)));
      const items = openGroup.members.map((id) => { const p = ownPt(id); return { id, x: p[0], y: p[1] }; });
      const w = Math.min(204, room / cols) / z, h = 124 / z;
      gathered = { key, w, h, at: gather({ x, y }, items, { w, h, cols, keepY: methodOf(settings).axis.kind !== 'stages' }) };
    }
    if (animate) for (const id of was?.at.keys() || []) if (vis.has(id)) flying.set(id, { start: now, dir: 1, root: was.key.split('|')[0] });
  }
  function refold() {
    const now = clock();
    const rel = new Map();
    for (const id of relNodes.keys()) { const p = places.get(id); if (p && !p.tray) rel.set(id, p); }
    const relE = [];
    for (const e of edges.values()) if (relEdges.has(e.id)) relE.push(e);
    const recent = recentSet(now);
    const res = fold(rel, relE, { level: view.level, pinned: pinnedSet(), recent, opened: new Set([opened]) });
    for (const id of relNodes.keys()) if (places.get(id)?.tray) res.visible.add(id);

    // An item folds into the item its group hangs from, and comes out of it again.
    const oldVis = vis, oldOf = clusterOf;
    const oldCounts = new Map(clusters.map((c) => [c.id, c.count]));
    const animate = foldedOnce && !reduced;
    for (const id of oldVis) {
      if (res.visible.has(id) || !relNodes.has(id)) continue;
      const root = rootOf(res.clusterOf.get(id));
      if (animate && root) flying.set(id, { start: now, dir: -1, root });
      else flying.delete(id);
    }
    for (const id of res.visible) {
      if (oldVis.has(id)) { if (flying.get(id)?.dir < 0) flying.delete(id); continue; }
      const root = rootOf(oldOf.get(id));
      if (animate && root) {
        flying.set(id, { start: now, dir: 1, root });
        for (const e of edges.values()) if (e.from === id || e.to === id) revealAt.set(e.id, now + FLY_MS * 0.55);
      }
    }
    for (const cl of res.clusters) if (foldedOnce && cl.count > (oldCounts.get(cl.id) ?? Infinity)) pulses.add(cl.id);
    vis = res.visible; clusters = res.clusters; clusterOf = res.clusterOf; openGroup = res.open[0] || null;
    gatherGroup(animate, now);
    labels.setLegend(legendKeys());
    foldedOnce = true;

    clearTimeout(recentTimer); recentTimer = 0;
    let next = Infinity;
    for (const id of recent) next = Math.min(next, arrived.get(id) + RECENT_MS);
    if (next < Infinity) {
      recentTimer = setTimeout(() => { recentTimer = 0; dirty.fold = true; invalidate(); }, Math.max(30, next - now + 20));
    }
    Object.assign(dirty, { nodes: true, edges: true, hl: true });
  }

  // ---- morphing node & edge world positions -------------------------------------------------
  const rTmp = [0, 0, 0], bTmp = [0, 0, 0];
  /** How far from the axis a point is drawn. */
  const drawnR = (r, { squeeze, tuck } = view) => (Math.min(r, RING_1) + Math.max(0, r - RING_1) * tuck) * squeeze;
  /** A point of the helix as it stands now: turned, and drawn as wide as the map allows. */
  function helixPt(x, y, z) {
    rotateY(x, y, z, view.rot, rTmp);
    if (view.squeeze < 1 || view.tuck < 1) {
      const r = Math.hypot(x, z), k = r > 0 ? drawnR(r) / r : 1;
      rTmp[0] *= k; rTmp[2] *= k;
    }
    return rTmp;
  }
  function morphPt(x2, y2, x3, y3, z3, out) {
    helixPt(x3, y3, z3);
    const m = view.m;
    out[0] = x2 + (rTmp[0] - x2) * m;
    out[1] = y2 + (rTmp[1] - y2) * m;
    out[2] = rTmp[2] * m;
    return rTmp[2] / Math.max(1, Math.hypot(rTmp[0], rTmp[2]));
  }
  /** Where an item stands. Returns how far in front it is (-1 behind the axis, 1 before it), or null. */
  function placeWorld(id, out) {
    const pt2 = node2DPt(id);
    const hp = hPlaces.get(id);
    if (!pt2 && !hp) return null;
    const x2 = pt2 ? pt2[0] : hp.x, y2 = pt2 ? pt2[1] : hp.y;
    const front = morphPt(x2, y2, hp ? hp.x : x2, hp ? hp.y : y2, hp ? hp.z : 0, out);
    return hp && hp.r > 1 ? front : 1;
  }
  function nodeWorld(id, out) {
    const front = placeWorld(id, out);
    if (front == null) return null;
    let alpha = 1, scale = 1;
    const fl = flying.get(id);
    if (fl) {
      const k = clamp((clock() - fl.start) / FLY_MS, 0, 1), e = easeInOut(k);
      if (placeWorld(fl.root, bTmp) == null) { flying.delete(id); return { alpha, scale, front }; }
      const u = fl.dir > 0 ? e : 1 - e;
      out[0] = bTmp[0] + (out[0] - bTmp[0]) * u;
      out[1] = bTmp[1] + (out[1] - bTmp[1]) * u;
      out[2] = bTmp[2] + (out[2] - bTmp[2]) * u;
      alpha = fl.dir > 0 ? Math.min(1, 0.25 + u) : u;
      scale = 0.35 + 0.65 * u;
    }
    return { alpha, scale, front };
  }

  // ---- building GPU buffers -----------------------------------------------------------------
  const isUnverified = (n) => n.type === 'signal' && (n.source?.state || 'unverified') === 'unverified';
  const absorbing = (id) => flying.get(id)?.dir < 0;
  const shown = (id) => relNodes.has(id) && places.has(id) && (vis.has(id) || flying.has(id));
  const edgeShown = (e) => relEdges.has(e.id) && vis.has(e.from) && vis.has(e.to) && places.has(e.from) && places.has(e.to) && !absorbing(e.from) && !absorbing(e.to);
  /** Marks grow more slowly than the map; beside a slim helix, where they stand close together, slower still. */
  const markK = () => Math.pow(Math.max(1, view.zoom), isHelixTarget() && isSlim() ? -0.75 : -0.35);

  const allGroups = () => (openGroup ? [...clusters, openGroup] : clusters);
  /** What the map is about right now, unless an item is picked: the unfolded group. */
  const spot = () => (selection.size ? null : openGroup);

  function buildNodes() {
    nodesMesh.begin();
    const badges = new Set(allGroups().map((cl) => cl.root)); // a dashed ring: more hangs from this item
    for (const [id, birth] of relNodes) {
      if (!shown(id)) continue;
      const p = places.get(id), n = nodes.get(id);
      if (!n || !p) continue;
      const gold = isPreferred(n), faded = isFaded(n), sel = selection.has(id);
      const shape = nodeShape(n);
      const col = nodeColor(n);
      const size = nodeSize(n, p);
      const dashed = isGhost(n) || faded || isUnverified(n);
      const badge = badges.has(id);
      const alpha = faded ? 0.35 : isGhost(n) ? 0.78 : 1;
      nodesMesh.add({
        src: id, key: id, shape, size, dashed, z: sel ? 0.5 : 0,
        color: [...col, alpha],
        ring: sel ? [...C.ink, 0.95] : gold ? [...C.gold, 0.95] : badge ? [...C.dim, 0.65] : null,
        ringR: size + (sel ? 6.5 : gold ? 6 : 5.5),
        ringW: sel ? 1.5 : gold ? 1.3 : 1,
        ringDash: badge && !sel && !gold,
        birth,
      });
    }
    nodesMesh.end();
  }

  const AK = [1, 1];
  function placeNode(id, out) {
    const k = nodeWorld(id, out);
    if (!k) { out[0] = out[1] = out[2] = 0; AK[0] = 0; AK[1] = 1; return AK; }
    AK[0] = k.alpha; AK[1] = k.scale * markK(); return AK;
  }

  function curve2DFor(e) {
    const a = node2DPt(e.from), b = node2DPt(e.to);
    if (!a || !b) return new Float32Array(0);
    const sig = `${a[0]},${a[1]}|${b[0]},${b[1]}`;
    let c = curves2D.get(e.id);
    if (!c || c.sig !== sig) {
      c = { sig, pts: edgeCurve2D({ x: a[0], y: a[1] }, { x: b[0], y: b[1] }, b[1] < a[1] - 14, 20) };
      curves2D.set(e.id, c);
    }
    return c.pts;
  }
  function curve3DFor(e) {
    const A = hPlaces.get(e.from), B = hPlaces.get(e.to);
    if (!A || !B) return null;
    const sig = `${A.t},${A.a},${A.r}|${B.t},${B.a},${B.r}`;
    let c = curves3D.get(e.id);
    if (!c || c.sig !== sig) {
      c = { sig, pts: helixEdgeCurve(A, B, 20) };
      curves3D.set(e.id, c);
    }
    return c.pts;
  }
  function edgeWorldCurve(e) {
    const c2 = curve2DFor(e);
    const n = c2.length / 2;
    if (n < 2) return new Float32Array(0);
    const c3 = curve3DFor(e);
    const m = view.m;
    const out = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const x2 = c2[i * 2], y2 = c2[i * 2 + 1];
      if (c3 && m > 0.001) {
        helixPt(c3[i * 3], c3[i * 3 + 1], c3[i * 3 + 2]);
        out[i * 3] = x2 + (rTmp[0] - x2) * m;
        out[i * 3 + 1] = y2 + (rTmp[1] - y2) * m;
        out[i * 3 + 2] = rTmp[2] * m;
      } else {
        out[i * 3] = x2; out[i * 3 + 1] = y2; out[i * 3 + 2] = 0;
      }
    }
    return out;
  }

  function buildEdges() {
    edgesMesh.begin();
    const board = !!layoutRes?.board && view.m < 0.5;
    for (const e of edges.values()) {
      if (!edgeShown(e)) continue;
      const toNode = nodes.get(e.to), toPlace = places.get(e.to);
      const skeleton = Math.max(labelPriority(nodes.get(e.from), places.get(e.from)), labelPriority(toNode, toPlace)) >= SKELETON;
      const look = edgeLook(e, skeleton);
      const pts = edgeWorldCurve(e);
      if (pts.length < 6) continue;
      const birth = Math.max(relEdges.get(e.id), revealAt.get(e.id) ?? -1e9);
      const group = board && e.verb === 'varies' ? 1 : 0;
      const trimWorld = (nodeSize(toNode, toPlace) + 6) * markK() / Math.max(0.5, view.zoom);
      const trimClamped = Math.min(34, Math.max(9, trimWorld * view.zoom));
      edgesMesh.add(pts, { ...look, birth, group, key: 'e:' + e.id }, { trimWorld: trimClamped, sizePx: 7.5 });
    }
    edgesMesh.end();
  }

  /** A polyline of the helix as it stands now. */
  function turned(local) {
    const out = new Float32Array(local.length);
    for (let i = 0; i < local.length; i += 3) out.set(helixPt(local[i], local[i + 1], local[i + 2]), i);
    return out;
  }
  function buildGuides() {
    guides.begin();
    const m = view.m;
    const flatA = 1 - m;
    const helixA = m;

    if (!relNodes.size) {
      if (helixA > 0.02) {
        guides.add(turned(groundRailLocal), { color: C.context, alpha: 0.24 * helixA, width: 1.2 });
        guides.add(turned(futureRailLocal), { color: C.ink, alpha: 0.22 * helixA, width: 1.2 });
      }
      if (flatA > 0.02) {
        guides.add(new Float32Array([0, 0, 0, 0, -GRAPH.H, 0]), { color: C.dim, alpha: 0.25 * flatA, width: 1, dash: [3, 7] });
      }
      guides.end();
      return;
    }

    // 2D flat guides (fade out as m -> 1)
    if (flatA > 0.02 && layoutRes) {
      const x0 = layoutRes.bounds.minX - 160;
      const x1 = layoutRes.bounds.maxX + 160;
      for (const row of layoutRes.rows) {
        guides.add(
          new Float32Array([x0, row.y, 0, x1, row.y, 0]),
          { color: row.major ? C.dim : C.line, alpha: (row.major ? 0.22 : 0.4) * flatA, width: row.major ? 1 : 0.75, dash: row.major ? null : [4, 6] },
        );
      }
      const frame = (x, y, w, h, dash, alpha) => {
        guides.add2D(rectPolyline(x - w / 2, y + h / 2, w, h, 6), { color: C.ink, alpha: alpha * flatA, width: 1, dash });
      };
      if (layoutRes.board) {
        for (const sl of layoutRes.board.slots || layoutRes.board.cells) {
          frame(sl.x, sl.y, sl.w, sl.h, sl.id ? null : [4, 5], sl.id ? 0.3 : 0.14);
        }
      }
      const boardIds = new Set((layoutRes.board?.cells || []).map((c) => c.id));
      for (const [id, p] of places) {
        if (p.kind === 'scenario' && p.w && !boardIds.has(id) && relNodes.has(id)) {
          frame(p.x, p.y, p.w, p.h, null, 0.3);
        }
      }
      if (layoutRes.trayBox && [...relNodes.keys()].some((id) => places.get(id)?.tray)) {
        const tb = layoutRes.trayBox;
        frame(tb.x, tb.y, tb.w, tb.h, [3, 5], 0.22);
      }
    }

    // 3D airy helix rails and subtle major horizontal time/stage rings (fade in as m -> 1)
    if (helixA > 0.02) {
      guides.add(turned(groundRailLocal), { color: C.context, alpha: 0.42 * helixA, width: 1.5 });
      guides.add(turned(futureRailLocal), { color: C.ink, alpha: 0.38 * helixA, width: 1.5 });

      if (layoutRes) {
        for (const row of layoutRes.rows) {
          if (!row.major) continue;
          const t = clamp(-row.y / HELIX.H, 0, 1);
          if (t < 0.04) continue;
          const ring = helixRingPts(t, drawnR(RING_1), 72);
          guides.add(ring, { color: C.dim, alpha: 0.16 * helixA, width: 0.9, dash: [4, 7] });
        }
      }
    }

    guides.end();
  }

  // ---- highlight & neighbourhood dimming ----------------------------------------------------
  function applyHighlight() {
    const m = new Map();
    const set = (k, v) => m.set(k, Math.max(m.get(k) || 0, v));
    const focusItems = [...selection].map((id) => (edges.has(id) ? { kind: 'edge', id } : { kind: 'node', id }));
    if (hover && hover.kind !== 'cluster') focusItems.push(hover);
    if (hover?.kind === 'cluster') set(rootOf(hover.id), 1);
    const sp = spot();
    if (sp) {
      for (const id of [sp.root, ...sp.members]) set(id, 1);
      for (const e of edges.values()) if (m.has(e.from) && m.has(e.to)) set('e:' + e.id, 0.8);
    }
    if (focusId) focusItems.push({ kind: 'node', id: focusId });

    for (const f of focusItems) {
      if (f.kind === 'edge') {
        const e = edges.get(f.id);
        if (!e) continue;
        set('e:' + e.id, 1); set(e.from, 0.9); set(e.to, 0.9);
      } else {
        set(f.id, 1);
        for (const e of edges.values()) {
          if (e.from === f.id || e.to === f.id) {
            set('e:' + e.id, 0.95);
            set(e.from === f.id ? e.to : e.from, 0.72);
          }
        }
      }
    }
    const dim = focusItems.length > 0 || sp ? 1 : 0;
    nodesMesh.setDim(dim);
    edgesMesh.setDim(dim);
    nodesMesh.setHighlight((k) => m.get(k));
    edgesMesh.setHighlight((k) => m.get(k));
  }

  // ---- mode switch (Graph <-> Helix) --------------------------------------------------------
  function setMode(mode, { animate = true } = {}) {
    mode = mode === 'graph' ? 'graph' : 'helix';
    if (mode === view.mode) return;
    markInteract();
    view.mode = mode;
    view.mTarget = mode === 'helix' ? 1 : 0;
    view.tween = null; view.ztween = null; view.rotVel = 0; view.velX = view.velY = 0;
    // The other view opens on the question and what follows from it, unless someone is reading close up
    // or has an item picked: then it stays with that.
    let to;
    view.home = !selection.size && (view.level === 'overview' || view.level === 'structure');
    if (view.home) to = homeView(mode);
    else {
      const [lo, hi] = camYRange(view.zoom, mode === 'helix'), [a, b] = camXRange();
      to = { z: view.zoom, x: mode === 'graph' ? clamp(camFor(0, view.camY).x, a, b) : view.camX, y: clamp(view.camY, lo, hi) };
    }
    dirty.guides = true; dirty.edges = true; dirty.nodes = true;
    if (!animate || reduced) {
      view.m = view.mTarget;
      view.morphAnim = null;
      view.zoom = to.z;
      view.camX = view.camXTarget = to.x;
      view.camY = view.camYTarget = to.y;
      checkLevel();
      requestAnimationFrame(keepSelectionInView);
    } else {
      // The flat view has no sideways place to come from: it starts where it will end.
      if (mode === 'graph') view.camX = view.camXTarget = to.x;
      view.morphAnim = { start: clock(), dur: MORPH_MS * Math.abs(view.mTarget - view.m) || 1, from: view.m, to: view.mTarget, z0: view.zoom, y0: view.camY, cam: to };
    }
    root.dataset.mode = mode;
    onMode(mode);
    invalidate(true);
  }
  function stepMorph() {
    const a = view.morphAnim;
    if (!a) return false;
    const u = clamp((clock() - a.start) / a.dur, 0, 1);
    view.m = a.from + (a.to - a.from) * easeInOut(u);
    view.zoom = a.z0 + (a.cam.z - a.z0) * easeInOut(u);
    view.camY = view.camYTarget = a.y0 + (a.cam.y - a.y0) * easeInOut(u);
    checkLevel();
    dirty.edges = true;
    dirty.guides = true;
    if (u >= 1) { view.morphAnim = null; view.m = a.to; queueMicrotask(keepSelectionInView); }
    viewVersion++;
    return u < 1;
  }
  function keepSelectionInView() {
    const id = [...selection].pop();
    if (!id || view.morphAnim) return;
    updateCamera();
    const q = project(id);
    const f = free();
    if (!q || !q.visible || q.x < f.x0 + 20 || q.x > f.x1 - 20 || q.y < f.y0 + 40 || q.y > f.y1 - 20) frame(id);
  }

  // ---- zoom & level -------------------------------------------------------------------------
  function checkLevel() {
    const lvl = levelFor(view.zoom, view.level);
    if (lvl !== view.level) { view.level = lvl; dirty.fold = true; dirty.guides = true; }
  }
  function zoomNow(z, anchor) {
    markInteract();
    view.home = false;
    z = clamp(z, ZMIN, ZMAX);
    if (anchor) {
      const wpp0 = worldPerPx(), cosE = Math.cos(elevNow());
      const cx = view.camX * (1 - view.m);
      const wx = cx + (anchor.x - view.w / 2) * wpp0;
      const wy = view.camY - (anchor.y - view.h / 2) * wpp0 / Math.max(0.2, cosE);
      view.zoom = z;
      const wpp1 = worldPerPx();
      if (!isHelixTarget()) view.camX = view.camXTarget = wx - (anchor.x - view.w / 2) * wpp1;
      view.camY = view.camYTarget = wy + (anchor.y - view.h / 2) * wpp1 / Math.max(0.2, cosE);
    } else view.zoom = z;
    clampCam();
    view.camX = view.camXTarget;
    view.camY = view.camYTarget;
    checkLevel();
    invalidate(true);
  }
  function zoomTo(z, { anchor = null, to = null, cam = null, rot = null, dur = 380 } = {}) {
    markInteract();
    view.home = false;
    z = clamp(z, ZMIN, ZMAX);
    view.tween = null; view.velX = view.velY = 0; view.rotVel = 0;
    let target = cam;
    if (to) {
      const c = camFor(to.x, to.y, z);
      const [lo, hi] = camYRange(z);
      target = { x: c.x, y: clamp(c.y, lo, hi) };
      if (!isHelixTarget()) { const [a, b] = camXRange(z); target.x = clamp(target.x, a, b); }
    }
    if (reduced) {
      if (rot != null) { view.rot = rot; dirty.edges = dirty.guides = true; }
      if (target) {
        view.zoom = z;
        view.camY = view.camYTarget = target.y;
        if (!isHelixTarget()) view.camX = view.camXTarget = target.x;
        clampCam(); checkLevel(); invalidate(true);
      } else zoomNow(z, anchor);
      return;
    }
    let aw = null;
    if (anchor && !target) {
      const wpp0 = worldPerPx(), cosE = Math.cos(elevNow());
      const cx = view.camX * (1 - view.m);
      aw = { x: cx + (anchor.x - view.w / 2) * wpp0, y: view.camY - (anchor.y - view.h / 2) * wpp0 / Math.max(0.2, cosE) };
    }
    view.ztween = { start: clock(), dur, z0: view.zoom, z1: z, anchor, aw, x0: view.camX, y0: view.camY, target, rot0: view.rot, rot1: rot };
    invalidate(true);
  }
  function stepZoomTween() {
    const tw = view.ztween;
    if (!tw) return false;
    const u = clamp((clock() - tw.start) / tw.dur, 0, 1), k = easeInOut(u);
    view.zoom = Math.exp(Math.log(tw.z0) + (Math.log(tw.z1) - Math.log(tw.z0)) * k);
    if (tw.rot1 != null) { view.rot = tw.rot0 + (tw.rot1 - tw.rot0) * k; dirty.edges = dirty.guides = true; }
    if (tw.target) {
      view.camY = view.camYTarget = tw.y0 + (tw.target.y - tw.y0) * k;
      if (!isHelixTarget()) view.camX = view.camXTarget = tw.x0 + (tw.target.x - tw.x0) * k;
    } else if (tw.aw) {
      const wpp1 = worldPerPx(), cosE = Math.cos(elevNow());
      if (!isHelixTarget()) view.camX = view.camXTarget = tw.aw.x - (tw.anchor.x - view.w / 2) * wpp1;
      view.camY = view.camYTarget = tw.aw.y + (tw.anchor.y - view.h / 2) * wpp1 / Math.max(0.2, cosE);
    }
    if (u >= 1) { view.ztween = null; clampCam(); view.camY = view.camYTarget; if (!isHelixTarget()) view.camX = view.camXTarget; }
    checkLevel();
    viewVersion++;
    return u < 1;
  }

  const freeCentre = () => { const f = free(); return { x: (f.x0 + f.x1) / 2, y: (f.y0 + f.y1) / 2 }; };
  function selectionAnchor() {
    const f = free();
    for (const id of selection) {
      const e = edges.get(id);
      const q = e ? (edgeShown(e) ? edgeMidPx(e) : null) : (vis.has(id) ? screenOf(id) : null);
      if (q && q.x > f.x0 && q.x < f.x1 && q.y > f.y0 && q.y < f.y1) return { x: q.x, y: q.y };
    }
    return null;
  }
  const zoomAnchor = () => selectionAnchor() || freeCentre();

  function itemNearCentre() {
    const f = free(), c = freeCentre();
    let best = null;
    for (const id of vis) {
      if (!nodes.has(id)) continue;
      const q = screenOf(id);
      if (!q || q.alpha < 0.5 || q.x < f.x0 || q.x > f.x1 || q.y < f.y0 || q.y > f.y1) continue;
      const d = Math.hypot(q.x - c.x, (q.y - c.y) * 1.3);
      if (!best || d < best.d) best = { id, d, x: q.x, y: q.y };
    }
    return best;
  }

  const CARD_ROOM = { w: 306, h: 270 }; // a selected card with its buttons, and its gap to the marker

  /**
   * Where the helix has to stand so that a picked item is in front, in view and has room for its
   * name or card at zoom z. A marker on the near side of a ring is drawn lower than the axis at its
   * height, so the camera height allows for that.
   */
  function helixView(id, z, card) {
    const hp = hPlaces.get(id);
    if (!hp) return null;
    const f = free(), right = f.x1 - rulerPad(), wpp = worldPerPx(z), at = hp.a - view.rot;
    const st = stance(z, card ? 'detail' : 'claims'), r = drawnR(hp.r, st);
    let rot = view.rot;
    if (hp.r > 1) {
      const x = st.axis + (r * Math.cos(at)) / wpp, room = card ? CARD_ROOM.w : 180;
      const fits = Math.sin(at) > 0.25 && x > f.x0 + 30 && x < right - 30 && (x + room < right || x - room > f.x0);
      // Otherwise a little left of the middle, so that marker and card together stand in it.
      const left = Math.min(140, (right - f.x0) * 0.22);
      if (!fits) rot += shortAngle(hp.a - Math.acos(clamp((-left * wpp) / r, -0.8, 0.8)) - view.rot);
    }
    const near = hp.r > 1 ? r * Math.sin(hp.a - rot) : 0;
    return { to: { x: 0, y: hp.y - near * Math.tan(elevNow()) - (card ? 90 * wpp : 0) }, rot };
  }

  function zoomToLevel(levelId) {
    let z = LEVEL_ZOOM[levelId];
    if (!z) return;
    // Structure is the whole argument at a glance: the view the map opened on.
    if (levelId === 'structure') {
      const home = homeView();
      if (home.z >= HOME_Z && (isHelixTarget() || !selection.size)) { fit(); return; }
      z = Math.max(home.z, HOME_Z);
    }
    if (levelId === 'claims' && !isHelixTarget()) z = 1.6; // names are whole here already, and more of them fit
    const last = [...selection].pop(), e = last && edges.get(last), card = levelId === 'detail';
    if (last && !e && isHelixTarget() && (card || levelId === 'claims')) {
      const v = helixView(last, z, card);
      if (v) { zoomTo(z, v); return; }
    }
    let sel = gathered?.at.has(last) ? null : selectionAnchor(); // a gathered item goes back to its own place
    // The card needs room beside its marker: an item too near an edge moves to the middle.
    if (sel && card) {
      const f = free(), right = f.x1 - rulerPad();
      const beside = isHelixTarget() || sel.x + CARD_ROOM.w < right || sel.x - CARD_ROOM.w > f.x0;
      if (!beside || sel.y + CARD_ROOM.h > f.y1 || sel.y < Math.max(52, f.y0) + 40) sel = null;
    }
    if (sel || z <= view.zoom * 1.05) { zoomTo(z, { anchor: sel || freeCentre() }); return; }
    const ids = e ? [e.from, e.to] : last && places.has(last) ? [last] : [];
    if (!ids.length) { const it = itemNearCentre(); if (it) ids.push(it.id); }
    if (!ids.length) { zoomTo(z, { anchor: freeCentre() }); return; }
    if (isHelixTarget()) {
      const ys = ids.map((id) => hPlaces.get(id)?.y).filter(Number.isFinite);
      zoomTo(z, ys.length ? { to: { x: 0, y: ys.reduce((a, b) => a + b, 0) / ys.length } } : { anchor: freeCentre() });
    } else {
      let x = 0, y = 0;
      for (const id of ids) { const pt = ownPt(id); if (pt) { x += pt[0]; y += pt[1]; } }
      zoomTo(z, { to: { x: x / ids.length, y: y / ids.length } });
    }
  }

  /** Back to the view the map opened on. */
  function fit() {
    const { z, x, y } = homeView();
    view.rotVel = 0;
    if (opened) { opened = null; dirty.fold = true; }
    zoomTo(z, { cam: { x, y } });
    view.home = true;
  }

  // ---- frame loop ---------------------------------------------------------------------------
  let needsRender = true;
  let frameNo = 0;
  function invalidate(kind) {
    if (kind === true) viewVersion++;
    if (kind !== 'input') { needsRender = true; projCache.clear(); }
    if (!raf && !contextLost) raf = requestAnimationFrame(tick);
  }

  function tick(ts) {
    raf = 0;
    if (contextLost) return;
    const dt = Math.min(0.05, lastFrame ? (ts - lastFrame) / 1000 : 0.016);
    lastFrame = ts;
    const now = clock();
    let busy = false;
    if (controls.pendingHover) controls.flushHover();
    if (!needsRender && !animating) return;
    needsRender = false;
    frameNo++;

    if (stepMorph()) busy = true;
    if (stepZoomTween()) busy = true;
    if (view.tween) {
      const tw = view.tween, u = clamp((now - tw.start) / tw.dur, 0, 1), k = easeInOut(u);
      view.rot = tw.rot0 + (tw.rot1 - tw.rot0) * k;
      view.camY = view.camYTarget = tw.y0 + (tw.y1 - tw.y0) * k;
      if (tw.x1 != null) view.camX = view.camXTarget = tw.x0 + (tw.x1 - tw.x0) * k;
      if (view.m > 0.01) { dirty.edges = true; dirty.guides = true; }
      if (u >= 1) view.tween = null; else busy = true;
      viewVersion++;
    }
    if (isHelixTarget() && !controls.dragging && Math.abs(view.rotVel) > 0.002 && !reduced) {
      view.rot += view.rotVel * dt;
      view.rotVel *= Math.exp(-dt * 3.4);
      dirty.edges = true;
      dirty.guides = true;
      busy = true;
      viewVersion++;
    } else if (!controls.dragging) view.rotVel = 0;
    if (canIdleRotate()) {
      if (now - lastInteract >= IDLE_DELAY_MS) {
        idleBlend = Math.min(1, idleBlend + dt * 0.8);
        view.rot += IDLE_ROT_SPEED * idleBlend * dt;
        dirty.edges = true;
        dirty.guides = true;
        busy = true;
        viewVersion++;
      } else {
        idleBlend = 0;
        scheduleIdleCheck(now);
      }
    } else {
      idleBlend = 0;
    }
    if (!isHelixTarget() && !controls.dragging && !reduced && (Math.abs(view.velX) > 4 || Math.abs(view.velY) > 4)) {
      pan(view.velX * dt, view.velY * dt);
      const d = Math.exp(-dt * 4.5);
      view.velX *= d; view.velY *= d;
      busy = true;
    } else if (!controls.dragging) { view.velX = 0; view.velY = 0; }
    if (Math.abs(view.camXTarget - view.camX) > 0.05) {
      view.camX = reduced ? view.camXTarget : view.camX + (view.camXTarget - view.camX) * (1 - Math.exp(-dt * 14));
      busy = true; viewVersion++;
    } else view.camX = view.camXTarget;
    if (Math.abs(view.camYTarget - view.camY) > 0.05) {
      view.camY = reduced ? view.camYTarget : view.camY + (view.camYTarget - view.camY) * (1 - Math.exp(-dt * 14));
      busy = true; viewVersion++;
    } else view.camY = view.camYTarget;

    const st = stance(), shiftTo = st.axis - view.w / 2;
    if (Math.abs(shiftTo - view.shift) > 0.4 || Math.abs(st.squeeze - view.squeeze) > 0.004 || Math.abs(st.tuck - view.tuck) > 0.01) {
      const k = reduced ? 1 : 1 - Math.exp(-dt * 12);
      view.shift += (shiftTo - view.shift) * k;
      view.squeeze += (st.squeeze - view.squeeze) * k;
      view.tuck += (st.tuck - view.tuck) * k;
      dirty.edges = dirty.guides = true;
      busy = true; viewVersion++;
    } else { view.shift = shiftTo; view.squeeze = st.squeeze; view.tuck = st.tuck; }

    updateCamera();

    if (dirty.fold) { refold(); dirty.fold = false; }
    for (const [id, fl] of flying) {
      if (now - fl.start >= FLY_MS) { flying.delete(id); if (fl.dir < 0) { dirty.nodes = true; dirty.edges = true; } }
      else busy = true;
    }
    if (dirty.nodes) { buildNodes(); dirty.nodes = false; dirty.hl = true; }
    if (dirty.edges) { buildEdges(); dirty.edges = false; dirty.hl = true; }
    if (dirty.guides) { buildGuides(); dirty.guides = false; }
    if (dirty.hl) { applyHighlight(); dirty.hl = false; }

    nodesMesh.place(placeNode);
    nodesMesh.setTime(now);
    edgesMesh.setTime(now);
    if (!reduced) {
      for (const b of relNodes.values()) if (now - b < ARRIVE_MS + 40) { busy = true; break; }
      if (!busy) for (const b of relEdges.values()) if (now - b < ARRIVE_MS + 40) { busy = true; break; }
      if (!busy) for (const b of revealAt.values()) if (now - b < ARRIVE_MS + 40 && now > b - FLY_MS) { busy = true; break; }
    }

    renderer.render(scene, camera);
    renderLabels();
    if (labels.moving) busy = true;
    const zk = `${view.zoom.toFixed(3)}|${view.level}`;
    if (zk !== lastZoomSent) { lastZoomSent = zk; onZoom({ z: view.zoom, level: view.level }); }
    if (busy) invalidate();
    animating = busy;
  }

  // ---- screen-space projection helpers (cached per frame) -----------------------------------
  const scrCache = new Map();
  let scrFrame = -1;
  function cacheFresh() { if (scrFrame !== frameNo || projVersion !== viewVersion) { scrCache.clear(); scrFrame = frameNo; } }
  const W3 = [0, 0, 0];
  function screenOf(id) {
    cacheFresh();
    if (scrCache.has(id)) return scrCache.get(id);
    const k = nodeWorld(id, W3);
    let r = null;
    if (k) { const q = toScreen(W3[0], W3[1], W3[2], {}); r = { x: q.x, y: q.y, alpha: k.alpha, front: k.front }; }
    scrCache.set(id, r);
    return r;
  }
  const axisPx = (t) => toScreen(0, yOf(t), 0, {});
  function edgeScreen(e) {
    cacheFresh();
    const key = '\u0003' + e.id;
    if (scrCache.has(key)) return scrCache.get(key);
    const pts = edgeWorldCurve(e);
    const count = pts.length / 3;
    const out = new Float32Array(count * 2), q = {};
    for (let i = 0; i < count; i++) {
      toScreen(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2], q);
      out[i * 2] = q.x; out[i * 2 + 1] = q.y;
    }
    scrCache.set(key, out);
    return out;
  }
  function edgeMidPx(e) { const s = edgeScreen(e), i = Math.floor(s.length / 4) * 2; return { x: s[i], y: s[i + 1] }; }

  /** What to call an item without a place on the axis. */
  const undatedWord = () => (methodOf(settings).axis.kind === 'stages' ? 'unplaced' : 'undated');
  function notes() {
    const out = [];
    if (!layoutRes) return out;
    const bd = layoutRes.board;
    if (bd && bd.cells?.some((c) => relNodes.has(c.id))) {
      const u1 = bd.axes?.u1, u2 = bd.axes?.u2;
      if (u1?.text) {
        const q = toScreen(u1.x ?? bd.x, u1.y ?? bd.y + bd.h / 2 + 28, 0, {});
        out.push({ key: 'ax:u1', text: u1.text, cls: 'axis', x: q.x - 120, y: q.y - 18, side: 1, maxW: 240, priority: 72 });
      }
      if (u2?.text) {
        const q = toScreen(u2.x ?? bd.x - bd.w / 2 - 18, u2.y ?? bd.y, 0, {});
        out.push({ key: 'ax:u2', text: u2.text, cls: 'axis', x: q.x, y: q.y - 10, side: -1, maxW: 150, priority: 72 });
      }
    }
    if (layoutRes.trayBox && [...relNodes.keys()].some((id) => places.get(id)?.tray)) {
      const tb = layoutRes.trayBox, q = toScreen(tb.x - tb.w / 2, tb.y + tb.h / 2, 0, {});
      const word = undatedWord();
      out.push({ key: 'tray', text: word[0].toUpperCase() + word.slice(1), x: q.x + 6, y: q.y - 22, side: 1, priority: 71 });
    }
    return out;
  }
  /** The marks no name may cover. While a group is open only its own count: the others have stepped back. */
  function obstacles() {
    const out = [], sm = view.zoom * markK(), sp = spot();
    for (const id of sp ? [sp.root, ...sp.members] : vis) {
      const q = screenOf(id);
      if (!q || q.x < -30 || q.x > view.w + 30 || q.y < -30 || q.y > view.h + 30) continue;
      const n = nodes.get(id), p = places.get(id);
      const r = Math.max(6, (id === 'idea' ? 14 : nodeSize(n, p)) * sm) + 3;
      out.push({ x: q.x - r, y: q.y - r, w: 2 * r, h: 2 * r });
    }
    return out;
  }

  const ctx = {
    get nodes() { return nodes; }, get edges() { return edges; }, get places() { return places; },
    get relNodes() { return relNodes; }, get selection() { return selection; }, get hover() { return hover; },
    get focusId() { return focusId; }, get reduced() { return reduced; }, get settings() { return settings; },
    get level() { return view.level; }, get budget() { return labelBudget(view.level); }, get vis() { return vis; },
    get clusters() { return clusters; }, get openGroup() { return openGroup; }, get spot() { return spot(); }, get insets() { return insets; },
    get morph() { return view.m; },
    get recent() { return recentSet(clock()); },
    view, clock, markK, rulerPad, isSlim, stance, cellOf: (id) => (gathered?.at.has(id) ? gathered.w * view.zoom : 0), edgeShown, screenOf, axisPx, edgeScreen, notes, undatedWord, obstacles,
    birth: (id) => relNodes.get(id) ?? null,
    pulsed: (id) => { if (pulses.has(id)) { pulses.delete(id); return true; } return false; },
  };
  function renderLabels() {
    const a = annotate(ctx);
    labels.render({
      cands: a.cands, verbs: a.verbs, ruler: { x: view.w - insets.right - rulerPad(), ticks: a.ticks, inline: isSlim() ? rulerPad() : 0, wrap: !isSlim() && methodOf(settings).axis.kind === 'stages' ? rulerPad() - 20 : 0 },
      size: { w: view.w, h: view.h }, obstacles: a.obstacles, pulse: a.pulse,
      top: insets.top, bottom: insets.bottom, ease: !reduced,
    });
  }
  const pick = (x, y, touch) => pickAt(ctx, x, y, touch);

  /** What the arrow keys walk through, from the question down the axis. */
  function labelledIds() {
    const out = [];
    for (const id of vis) {
      const n = nodes.get(id), p = places.get(id);
      if (!n || !p) continue;
      if (!(labelPriority(n, p) > 0 || selection.has(id) || view.level !== 'overview')) continue;
      const q = screenOf(id);
      if (q) out.push({ id, x: q.x, y: q.y, at: p.y });
    }
    return out.sort((a, b) => b.at - a.at || a.x - b.x);
  }

  // ---- public API ---------------------------------------------------------------------------
  function setSelection(ids) {
    const next = new Set(ids || []);
    if (next.size === selection.size && [...next].every((i) => selection.has(i))) return;
    markInteract();
    selection = next;
    dirty.hl = true;
    dirty.nodes = true;
    dirty.fold = true;
    invalidate();
  }

  function frame(id) {
    const e = edges.get(id);
    const nid = places.has(id) ? id : e && e.from;
    if (!nid || !places.has(nid)) return;
    if (!vis.has(nid) && nodes.has(nid)) { framedId = nid; dirty.fold = true; }
    updateCamera();
    const f = free();
    if (isHelixTarget()) {
      const hp = hPlaces.get(nid);
      if (!hp) return;
      const q = screenOf(nid);
      const atBack = hp.r > 1 && Math.sin(hp.a - view.rot) < 0.05;
      const x = q && q.x + (stance().axis - view.w / 2 - view.shift) * view.m; // where it stands once the axis has settled
      const covered = q && (x > f.x1 - 24 || x < f.x0 + 24);
      const rot1 = atBack || covered ? view.rot + shortAngle(hp.a - FRONT_VIEW - view.rot) : view.rot;
      const pb = e && !places.has(id) ? hPlaces.get(e.to) : null;
      const yc = pb ? (hp.y + pb.y) / 2 : hp.y;
      const [lo, hi] = camYRange();
      const y1 = clamp(camFor(0, yc).y, lo, hi);
      if (rot1 === view.rot && Math.abs(y1 - view.camY) < 1) { invalidate(); return; }
      view.home = false;
      if (reduced) { view.rot = rot1; view.camY = view.camYTarget = y1; view.tween = null; dirty.edges = true; dirty.guides = true; }
      else view.tween = { start: clock(), dur: 560, rot0: view.rot, rot1, y0: view.camY, y1 };
      view.rotVel = 0;
      invalidate(true);
      return;
    }
    const text = view.level === 'detail' ? 280 : view.level === 'claims' ? 230 : 190;
    let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity, by1 = -Infinity;
    for (const k of e && !places.has(id) ? [e.from, e.to] : [nid]) {
      const pt = node2DPt(k), p = places.get(k);
      if (!pt) continue;
      const q = toScreen(pt[0], pt[1], 0, {});
      const side = p?.kind === 'scenario' ? 1 : (p?.side < 0 ? -1 : 1);
      bx0 = Math.min(bx0, q.x - 28 + Math.min(0, side) * text);
      bx1 = Math.max(bx1, q.x + 28 + Math.max(0, side) * text);
      by0 = Math.min(by0, q.y - 46);
      by1 = Math.max(by1, q.y + (view.level === 'detail' ? 150 : 46));
    }
    if (bx0 > bx1) return;
    const fitAxis = (a0, a1, b0, b1) => (a1 - a0 > b1 - b0 ? (a0 + a1) / 2 - (b0 + b1) / 2 : a0 < b0 ? a0 - b0 : a1 > b1 ? a1 - b1 : 0);
    const dx = fitAxis(bx0, bx1, f.x0 + 20, f.x1 - 80);
    const dy = fitAxis(by0, by1, f.y0 + 56, f.y1 - 56);
    if (!dx && !dy) { invalidate(); return; }
    view.home = false;
    const wpp = worldPerPx();
    const x1 = view.camX + dx * wpp, y1 = view.camY - dy * wpp;
    const [loY, hiY] = camYRange();
    const [loX, hiX] = camXRange();
    const cx1 = clamp(x1, loX, hiX), cy1 = clamp(y1, loY, hiY);
    if (reduced) { view.camX = view.camXTarget = cx1; view.camY = view.camYTarget = cy1; view.tween = null; }
    else view.tween = { start: clock(), dur: 480, rot0: view.rot, rot1: view.rot, x0: view.camX, x1: cx1, y0: view.camY, y1: cy1 };
    view.velX = view.velY = 0;
    invalidate(true);
  }

  function frameDetail(id) {
    framedId = id;
    dirty.fold = true;
    const z = Math.max(view.zoom, LEVEL_ZOOM.detail);
    if (isHelixTarget()) {
      const hp = hPlaces.get(id);
      if (!hp) return;
      if (hp.r > 1) {
        const rot1 = view.rot + shortAngle(hp.a - FRONT_VIEW - view.rot);
        if (reduced) { view.rot = rot1; dirty.edges = true; dirty.guides = true; }
        else view.tween = { start: clock(), dur: 420, rot0: view.rot, rot1, y0: view.camY, y1: view.camY };
      }
      zoomTo(z, { to: { x: 0, y: hp.y } });
      return;
    }
    const pt = ownPt(id);
    if (!pt) return;
    zoomTo(z, { to: { x: pt[0] + 90, y: pt[1] - 20 } });
  }

  /** Unfold one group where it stands, or fold it again. The zoom stays as it is; one group is open at a time. */
  function toggleCluster(clId) {
    const root = rootOf(clId);
    if (!root) return;
    opened = opened === root ? null : root;
    refold();
    if (openGroup) frameGroup([root, ...openGroup.members]);
    invalidate();
  }
  /** Bring the unfolded group into view at the zoom of the moment, the item it hangs from first. */
  function frameGroup(ids) {
    const f = free(), z = view.zoom;
    if (isHelixTarget()) {
      const hp = ids.map((id) => hPlaces.get(id)).filter((p) => p && p.r > 1);
      if (!hp.length) return;
      const a = Math.atan2(hp.reduce((s, p) => s + Math.sin(p.a), 0), hp.reduce((s, p) => s + Math.cos(p.a), 0));
      const h = (f.y1 - f.y0 - 160) * worldPerPx(), y0 = hp[0].y;
      const ys = hp.map((p) => p.y).filter((y) => Math.abs(y - y0) < h);
      zoomTo(z, { to: { x: 0, y: (Math.min(...ys) + Math.max(...ys)) / 2 }, rot: view.rot + shortAngle(a - FRONT_VIEW - view.rot), dur: 520 });
      return;
    }
    const at = [...gathered.at.values()], [x, y] = ownPt(ids[0]);
    const x0 = Math.min(x, ...at.map((p) => p[0])) - 14 / z, x1 = Math.max(x, ...at.map((p) => p[0])) + gathered.w - 14 / z;
    const top = y + 120 / z, low = Math.min(...at.map((p) => p[1])) - gathered.h / 2, room = (f.y1 - Math.max(52, f.y0) - 44) / z;
    zoomTo(z, { to: { x: (x0 + x1 + rulerPad() / z) / 2, y: Math.max((top + low) / 2, top - room / 2) }, dur: 520 });
  }

  function project(id) {
    if (projVersion !== viewVersion) { projCache.clear(); projVersion = viewVersion; }
    if (projCache.has(id)) return projCache.get(id);
    updateCamera();
    let res = null;
    const inView = (q) => q.x >= 0 && q.x <= view.w && q.y >= 0 && q.y <= view.h;
    if (nodes.has(id) && relNodes.has(id) && places.has(id)) {
      if (vis.has(id)) {
        const q = screenOf(id);
        if (q) res = { x: q.x, y: q.y, visible: inView(q) && q.alpha > 0.3, front: view.m < 0.5 || q.front > -0.15 };
      } else if (clusterOf.has(id)) {
        const cl = clusterOf.get(id), root = rootOf(cl), b = root && screenOf(root);
        if (b) res = { x: b.x, y: b.y, visible: inView(b), front: view.m < 0.5 || b.front > -0.15, cluster: cl };
      }
    } else if (edges.has(id) && edgeShown(edges.get(id))) {
      const q = edgeMidPx(edges.get(id));
      res = { x: q.x, y: q.y, visible: inView(q), front: true };
    }
    if (res) projCache.set(id, res); // an item that has not appeared yet is asked for again
    return res;
  }

  function setReducedMotion(on) {
    reduced = !!on;
    root.classList.toggle('gx-reduced', reduced);
    nodesMesh.setMotion(!reduced);
    if (reduced) {
      view.rotVel = 0; view.velX = view.velY = 0;
      if (view.tween) {
        view.rot = view.tween.rot1;
        view.camY = view.camYTarget = view.tween.y1;
        if (view.tween.x1 != null) view.camX = view.camXTarget = view.tween.x1;
        view.tween = null;
      }
      if (view.morphAnim) {
        const { to, cam } = view.morphAnim;
        view.morphAnim = null;
        view.m = to; view.zoom = cam.z; view.camY = view.camYTarget = cam.y;
        checkLevel();
      }
      if (view.ztween) {
        const tw = view.ztween; view.ztween = null;
        if (tw.rot1 != null) view.rot = tw.rot1;
        if (tw.target) { view.zoom = tw.z1; view.camY = view.camYTarget = tw.target.y; if (!isHelixTarget()) view.camX = view.camXTarget = tw.target.x; }
        else zoomNow(tw.z1, tw.anchor);
        checkLevel();
      }
      flying.clear(); revealAt.clear();
      dirty.nodes = dirty.edges = dirty.guides = true;
    }
    invalidate(true);
  }

  function pan(dxPx, dyPx) {
    markInteract();
    view.home = false;
    const wpp = worldPerPx();
    view.camXTarget -= dxPx * wpp;
    view.camYTarget += dyPx * wpp;
    clampCam();
    view.camX = view.camXTarget;
    view.camY = view.camYTarget;
    invalidate(true);
  }
  function travel(dyPx) {
    markInteract();
    view.home = false;
    const [lo, hi] = camYRange();
    view.camYTarget = clamp(view.camYTarget - dyPx * worldPerPx(), lo, hi);
    if (reduced) view.camY = view.camYTarget;
    invalidate(true);
  }

  const controls = attachControls(root, canvas, {
    view, invalidate, isReduced: () => reduced,
    mode: () => view.mode,
    onRotate: () => { markInteract(); dirty.edges = true; dirty.guides = true; invalidate(true); },
    pick,
    pan, travel,
    zoomAt: (factor, anchor) => { view.ztween = null; zoomNow(view.zoom * factor, anchor); },
    stopTweens: () => { view.tween = null; view.ztween = null; },
    hover: (h) => {
      const same = (h && hover && h.kind === hover.kind && h.id === hover.id) || (!h && !hover);
      if (same) return;
      hover = h; dirty.hl = true;
      root.classList.toggle('gx-point', !!h);
      if (h?.kind === 'node' && !vis.has(h.id)) dirty.fold = true;
      onHover(h && h.kind !== 'cluster' ? h : null);
      if (!h && canIdleRotate()) scheduleIdleCheck(clock());
      invalidate();
    },
    // A click on the empty map lets go of what is picked, then of the group that was unfolded.
    select: (h) => {
      markInteract();
      if (!h && !selection.size && opened) { opened = null; dirty.fold = true; invalidate(); }
      onSelect(h);
    },
    toggleCluster,
    dblclick: (hit, p) => {
      markInteract();
      if (hit?.kind === 'node') frameDetail(hit.id);
      else if (!hit) {
        const i = LEVEL_IDS.indexOf(view.level);
        const next = LEVEL_IDS[Math.min(LEVEL_IDS.length - 1, i + 1)];
        zoomTo(Math.max(view.zoom * 1.2, LEVEL_ZOOM[next]), { anchor: p });
      }
    },
    action: (a) => onAction(a),
    focusList: labelledIds,
    getFocus: () => focusId,
    setFocus: (id) => {
      markInteract();
      focusId = id; dirty.hl = true;
      if (id) {
        if (!vis.has(id)) dirty.fold = true;
        const n = nodes.get(id);
        live.textContent = n ? `${n.text}${nodeTag(n, settings).tag ? ', ' + nodeTag(n, settings).tag : ''}` : '';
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
  nameMap();

  return {
    update,
    select: setSelection,
    focusItem: (id) => controls.focusItem(nodes.has(id) ? id : null),
    frame,
    project,
    setReducedMotion,
    resize,
    flushArrivals,
    get mode() { return view.mode; },
    setMode,
    setZoom(z, { anchor } = {}) { zoomTo(z, { anchor: anchor || zoomAnchor() }); },
    zoomBy(factor, { anchor } = {}) { const base = view.ztween ? view.ztween.z1 : view.zoom; zoomTo(base * factor, { anchor: anchor || zoomAnchor(), dur: 260 }); },
    zoomToLevel,
    fit,
    getZoom() { return { z: view.zoom, level: view.level }; },
    setInsets({ top = 0, right = 0, bottom = 0, left = 0 } = {}) {
      const next = { top: Math.max(0, top), right: Math.max(0, right), bottom: Math.max(0, bottom), left: Math.max(0, left) };
      if (Object.keys(next).every((k) => next[k] === insets[k])) return;
      insets = next;
      if (view.home && !selection.size) goHome();
      invalidate(true);
    },
    dispose() {
      cancelAnimationFrame(raf); raf = 0;
      clearTimeout(releaseTimer); clearTimeout(recentTimer); clearTimeout(idleTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      ro?.disconnect(); controls.dispose();
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      guides.dispose(); edgesMesh.dispose(); nodesMesh.dispose();
      renderer.dispose(); renderer.forceContextLoss?.();
      labels.dispose(); root.remove();
    },
    _debug: {
      get frames() { return frameNo; },
      view,
      places: () => places,
      hPlaces: () => hPlaces,
      layout: () => layoutRes,
      vis: () => vis,
      clusters: () => clusters,
      morph: () => view.m,
      labels: (kind) => labels.count(kind),
    },
  };
}
