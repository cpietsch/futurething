// Stand-in for helix.js with the same API, drawn on a 2D canvas. Used when helix.js is missing or
// fails to start (and with ?helix=stub), so the shell and its tests run on their own.
import { STRAND_OF_FAMILY, familyOf, BANDS } from '/shared/protocol.js';
import { methodOf, axisPos, axisTicks, typeInfo } from '/shared/methods/index.js';

const C = { ink: '#F1EADD', soft: '#D2CABB', dim: '#A39A8C', line: '#28231D', hot: '#FF6B5E', hotText: '#FF8E84', gold: '#F2C94C', ground: '#0F0D0B' };
const TURNS = 2.4;

export function createHelix(container, { onSelect, onHover, reducedMotion = false } = {}) {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;cursor:grab;touch-action:none';
  const labels = document.createElement('div');
  labels.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden';
  container.append(canvas, labels);
  const ctx = canvas.getContext('2d');

  let W = 0, H = 0, dpr = 1;
  let nodes = [], edges = [], settings = { now: 2026, horizon: 2040 };
  let selected = new Set();
  const born = new Map();       // id -> time first seen (arrival fade)
  const labelEls = new Map();
  let pos = new Map();          // id -> {x, y, z}
  let rot = 0, scroll = 0, scrollTarget = 0;
  let rm = reducedMotion;
  let raf = 0, disposed = false;

  function resize() {
    const r = container.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = r.width; H = r.height;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  }

  // ---- layout ---------------------------------------------------------------------------------
  const top = () => 96, bottom = () => H - 80;
  const cx = () => W * 0.47;
  const R = () => Math.min(W * 0.14, 130);
  function yOfPos(t) {
    return top() + Math.max(-0.08, Math.min(1.05, t)) * (bottom() - top()) + scroll;
  }
  function yOfYear(year) {
    const span = Math.max(1, settings.horizon - settings.now);
    return yOfPos(((year ?? settings.now) - settings.now) / span);
  }
  function strandAt(y, strand) {
    const t = (y - scroll - top()) / Math.max(1, bottom() - top());
    const ph = t * TURNS * Math.PI * 2 + rot + (strand === 'future' ? Math.PI : 0);
    return { x: cx() + R() * Math.sin(ph), z: Math.cos(ph) };
  }

  function layout() {
    pos = new Map();
    const isStages = methodOf(settings).axis.kind === 'stages';
    const parentPos = new Map();
    for (const e of edges) {
      const f = nodes.find((n) => n.id === e.from);
      const fp = f ? axisPos(f, settings) : null;
      if (fp != null && !parentPos.has(e.to)) parentPos.set(e.to, fp);
    }
    const direct = new Set(edges.filter((e) => e.from === 'idea' || e.to === 'idea').flatMap((e) => [e.from, e.to]));
    const slots = new Map();
    let sc = 0;
    for (const n of nodes) {
      if (n.id === 'idea') { pos.set(n.id, { x: cx(), y: top() - 34 + scroll, z: 1 }); continue; }
      const ap = axisPos(n, settings);
      let y = ap != null ? yOfPos(ap) : parentPos.has(n.id) ? yOfPos(parentPos.get(n.id) + 0.04) : (isStages ? yOfPos(0.1) : yOfYear(settings.now + 1));
      const key = Math.round(y / 22);
      const k = slots.get(key) || 0; slots.set(key, k + 1);
      y += k * 20;
      if (n.type === 'scenario') {
        const band = Math.max(0, BANDS.indexOf(n.band));
        const side = sc++ % 2 ? -1 : 1;
        pos.set(n.id, { x: cx() + side * R() * (1.15 + band * 0.45), y: yOfPos(1) - 30 + (sc % 3) * 26, z: 1 });
        continue;
      }
      const strand = STRAND_OF_FAMILY[familyOf(n.type)] || 'future';
      const p = strandAt(y, strand);
      const off = direct.has(n.id) ? 0 : (hash(n.id) % 2 ? 1 : -1) * (40 + (hash(n.id) % 50));
      pos.set(n.id, { x: p.x + off, y, z: p.z });
    }
  }

  // ---- drawing --------------------------------------------------------------------------------
  function draw(now) {
    raf = 0;
    if (disposed) return;
    if (!rm) scroll += (scrollTarget - scroll) * 0.18; else scroll = scrollTarget;
    layout();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    drawRuler();
    if (nodes.length) drawStrands();
    let animating = Math.abs(scrollTarget - scroll) > 0.5;
    for (const e of edges) {
      const a = pos.get(e.from), b = pos.get(e.to);
      if (!a || !b) continue;
      const sel = selected.has(e.id) || selected.has(e.from) && selected.has(e.to);
      ctx.save();
      ctx.globalAlpha = fade(e.id, now) * (sel ? 0.9 : 0.4);
      ctx.strokeStyle = e.status === 'contested' ? C.hot : C.ink;
      ctx.lineWidth = sel || e.status === 'contested' ? 1.4 : 0.8;
      if (e.status === 'contested' || e.branch !== 'main') ctx.setLineDash([5, 4]);
      ctx.beginPath(); ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo((a.x + b.x) / 2 + (b.y - a.y) * 0.15, (a.y + b.y) / 2, b.x, b.y); ctx.stroke();
      ctx.restore();
    }
    for (const n of nodes) {
      const p = pos.get(n.id);
      const a = fade(n.id, now);
      if (a < 1) animating = true;
      ctx.save();
      ctx.globalAlpha = a * (p.z < -0.2 && n.type !== 'scenario' ? 0.55 : 1);
      const r = n.id === 'idea' ? 6 : n.type === 'scenario' ? 6 : 4;
      const hot = n.status === 'contested';
      const gold = (n.prefs || []).length > 0;
      ctx.fillStyle = hot ? C.hot : C.ink;
      ctx.strokeStyle = C.ground; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.stroke(); ctx.fill();
      if (n.id === 'idea' || selected.has(n.id) || gold) {
        ctx.strokeStyle = gold ? C.gold : C.ink; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(p.x, p.y, r + 6, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.restore();
      placeLabel(n, p, a);
    }
    for (const [id, el] of labelEls) if (!pos.has(id)) { el.remove(); labelEls.delete(id); }
    if (animating) schedule();
  }

  function drawStrands() {
    const t0 = top() + scroll, t1 = Math.max(t0, maxY());
    for (const strand of ['ground', 'future']) {
      for (let y = t0; y <= t1; y += 4) {
        const p = strandAt(y, strand);
        const w = 6 + 10 * Math.abs(Math.cos((y - t0) / 26)) * (0.6 + 0.4 * (p.z + 1) / 2);
        ctx.globalAlpha = 0.12 + 0.22 * (p.z + 1) / 2;
        ctx.strokeStyle = C.ink; ctx.lineWidth = 0.8;
        ctx.beginPath(); ctx.ellipse(p.x, y, w, w * 0.34, 0, 0, Math.PI * 2); ctx.stroke();
      }
    }
    ctx.globalAlpha = 0.1; ctx.strokeStyle = C.ink; ctx.lineWidth = 0.7;
    for (let y = t0; y <= t1; y += 10) {
      const a = strandAt(y, 'ground'), b = strandAt(y, 'future');
      ctx.beginPath(); ctx.moveTo(a.x, y); ctx.lineTo(b.x, y); ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
  function maxY() { let m = top() + scroll + 80; for (const p of pos.values()) m = Math.max(m, p.y); return Math.min(m + 40, yOfYear(settings.horizon) + 20); }

  function drawRuler() {
    const m = methodOf(settings);
    const x = W - (m.axis.kind === 'stages' ? 140 : 110);
    ctx.save();
    ctx.strokeStyle = C.dim; ctx.globalAlpha = 0.35; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, yOfPos(0)); ctx.lineTo(x, yOfPos(1)); ctx.stroke();
    ctx.globalAlpha = 1; ctx.fillStyle = C.dim; ctx.font = '500 12px "DM Mono", ui-monospace, monospace';
    for (const tk of axisTicks(settings, m)) {
      if (!tk.label) continue;
      const y = yOfPos(tk.pos);
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 10, y); ctx.stroke();
      ctx.fillText(tk.label, x + 20, y + 4);
    }
    ctx.restore();
  }

  function placeLabel(n, p, alpha) {
    let el = labelEls.get(n.id);
    if (!el) {
      el = document.createElement('div');
      el.style.cssText = 'position:absolute;max-width:220px;font:17px/1.3 Newsreader,Georgia,serif;color:#F1EADD;text-shadow:0 0 4px #0F0D0B,0 0 8px #0F0D0B,0 0 2px #0F0D0B;pointer-events:auto;cursor:pointer';
      el.dataset.node = n.id;
      el.addEventListener('click', () => onSelect?.({ kind: 'node', id: n.id }));
      labels.append(el);
      labelEls.set(n.id, el);
    }
    const label = typeInfo(n.type, settings).label.toLowerCase();
    const tag = n.status === 'contested' ? 'contested' : (n.prefs || []).length ? 'preferred' : n.type === 'idea' ? '' : label + (n.inferred ? ' · inferred' : '') + (n.source ? ' · ' + (n.source.state === 'attached' ? 'source attached' : n.source.state) : '');
    const sig = n.text + '|' + tag + '|' + selected.has(n.id);
    if (el.dataset.sig !== sig) {
      el.dataset.sig = sig;
      el.textContent = '';
      const t = document.createElement('div'); t.textContent = n.text.length > 60 ? n.text.slice(0, 58) + '…' : n.text;
      el.append(t);
      if (tag) {
        const s = document.createElement('div');
        s.textContent = tag;
        s.style.cssText = `font:500 12px "DM Mono",ui-monospace,monospace;letter-spacing:.02em;color:${n.status === 'contested' ? C.hotText : (n.prefs || []).length ? C.gold : C.dim}`;
        el.append(s);
      }
      el.style.fontSize = n.id === 'idea' ? '0px' : '';
    }
    const left = p.x > cx() + 10 || n.type === 'scenario' && p.x > cx();
    el.style.transform = `translate(${Math.round(left ? p.x + 14 : p.x - 14)}px, ${Math.round(p.y - 11)}px) translateX(${left ? '0' : '-100%'})`;
    el.style.textAlign = left ? 'left' : 'right';
    el.style.opacity = String(alpha * (selected.size && !selected.has(n.id) ? 0.75 : 1));
  }

  function fade(id, now) {
    if (rm) return 1;
    const b = born.get(id) ?? now;
    return Math.min(1, (now - b) / 420);
  }
  function schedule() { if (!raf && !disposed) raf = requestAnimationFrame(draw); }

  // ---- input ----------------------------------------------------------------------------------
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, rot, moved: false }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => {
    if (drag) {
      const dx = e.clientX - drag.x;
      if (Math.abs(dx) > 3) drag.moved = true;
      rot = drag.rot + dx * 0.008; schedule();
      return;
    }
    const hit = hitTest(e);
    canvas.style.cursor = hit ? 'pointer' : 'grab';
    onHover?.(hit);
  });
  canvas.addEventListener('pointerup', (e) => {
    const d = drag; drag = null;
    if (d && !d.moved) onSelect?.(hitTest(e));
  });
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); scrollTarget -= e.deltaY * 0.6; clampScroll(); schedule(); }, { passive: false });

  function clampScroll() { const span = bottom() - top(); scrollTarget = Math.max(-span, Math.min(80, scrollTarget)); }

  function hitTest(e) {
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    let best = null, bd = 12;
    for (const [id, p] of pos) { const d = Math.hypot(p.x - x, p.y - y); if (d < bd) { bd = d; best = { kind: 'node', id }; } }
    if (best) return best;
    for (const ed of edges) {
      const a = pos.get(ed.from), b = pos.get(ed.to);
      if (a && b && segDist(x, y, a, b) < 5) return { kind: 'edge', id: ed.id };
    }
    return null;
  }

  // ---- API ------------------------------------------------------------------------------------
  const api = {
    update(state) {
      const now = performance.now();
      nodes = state.nodes || []; edges = state.edges || [];
      settings = { ...settings, ...(state.settings || {}) };
      if (state.selection) selected = new Set(state.selection);
      for (const n of nodes) if (!born.has(n.id)) born.set(n.id, now);
      for (const e of edges) if (!born.has(e.id)) born.set(e.id, now);
      schedule();
    },
    select(ids) { selected = new Set(ids || []); schedule(); },
    frame(id) {
      const p = pos.get(id);
      if (!p) return;
      scrollTarget += H * 0.45 - p.y; clampScroll(); schedule();
    },
    project(id) {
      const p = pos.get(id);
      if (!p) return null;
      return { x: p.x, y: p.y, visible: p.y > 0 && p.y < H && p.x > 0 && p.x < W, front: p.z >= 0 };
    },
    setReducedMotion(v) { rm = !!v; schedule(); },
    resize() { resize(); schedule(); },
    dispose() { disposed = true; cancelAnimationFrame(raf); canvas.remove(); labels.remove(); },
  };
  resize();
  schedule();
  return api;
}

function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); }
function segDist(x, y, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l));
  return Math.hypot(a.x + t * dx - x, a.y + t * dy - y);
}
