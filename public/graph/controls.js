// Input controls for both Graph (2D) and Helix (3D) views.
//   Graph (2D): drag pans in 2D with inertia; wheel scrolls vertically/horizontally (shift+wheel sideways).
//   Helix (3D): horizontal drag rotates (with inertia); touch vertical drag travels in time;
//               wheel travels along time/stages; horizontal trackpad swipe rotates.
//   Both: Ctrl/Cmd+wheel or 2-finger pinch zooms at pointer, click selects, double-click frames at Detail.

export function attachControls(root, canvas, api) {
  const { view, invalidate, isReduced } = api;
  const st = { dragging: false, pendingHover: null, down: null, lastX: 0, lastY: 0, lastT: 0, moved: 0, pinch: null };
  const pointers = new Map();

  const local = (ev) => { const r = root.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; };
  const labelTarget = (ev) => ev.target?.closest?.('.gx-more,.gx-label,.gx-card,.gx-count');
  const isHelix = () => api.mode() === 'helix';

  function onDown(ev) {
    if (ev.target?.closest?.('[data-act]')) return;
    if (ev.button !== 0 && ev.pointerType === 'mouse') return;
    pointers.set(ev.pointerId, { ...local(ev), type: ev.pointerType });
    if (pointers.size === 2) { startPinch(); return; }
    if (pointers.size > 2) return;
    const lt = labelTarget(ev);
    st.down = { ...local(ev), id: ev.pointerId, type: ev.pointerType, label: lt?.dataset.id, cluster: lt?.dataset.cluster };
    st.lastX = ev.clientX;
    st.lastY = ev.clientY;
    st.lastT = performance.now();
    st.moved = 0;
    view.rotVel = 0;
    view.velX = 0;
    view.velY = 0;
    api.stopTweens();
    try { root.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
  }

  function startPinch() {
    const [a, b] = [...pointers.values()];
    st.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    st.down = null;
    st.dragging = false;
    root.classList.remove('gx-drag');
  }

  function onMove(ev) {
    if (pointers.has(ev.pointerId)) pointers.set(ev.pointerId, { ...local(ev), type: ev.pointerType });
    if (st.pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      if (st.pinch.d > 10 && d > 10) api.zoomAt(d / st.pinch.d, { x: mx, y: my });
      if (isHelix()) api.travel(st.pinch.my - my);
      else api.pan(mx - st.pinch.mx, my - st.pinch.my);
      st.pinch = { d, mx, my };
      return;
    }
    if (st.down && ev.pointerId === st.down.id) {
      const dx = ev.clientX - st.lastX, dy = ev.clientY - st.lastY;
      const at = local(ev);
      st.moved = Math.max(st.moved, Math.hypot(at.x - st.down.x, at.y - st.down.y));
      if (st.moved > (st.down.type === 'mouse' ? 4 : 10)) { // a finger rolls while it taps
        if (!st.dragging) { st.dragging = true; root.classList.add('gx-drag'); api.hover(null); }
        const now = performance.now(), dtt = Math.max(1, now - st.lastT) / 1000;
        if (isHelix()) {
          const k = 0.006 / Math.max(0.6, view.zoom);
          view.rot += dx * k;
          view.rotVel = 0.7 * view.rotVel + 0.3 * (dx * k) / dtt;
          if (st.down.type === 'touch') api.travel(-dy);
          api.onRotate();
        } else {
          api.pan(dx, dy);
          view.velX = 0.7 * view.velX + 0.3 * (dx / dtt);
          view.velY = 0.7 * view.velY + 0.3 * (dy / dtt);
        }
        st.lastT = now;
      }
      st.lastX = ev.clientX;
      st.lastY = ev.clientY;
      return;
    }
    if (ev.pointerType === 'touch') return;
    const lt = labelTarget(ev);
    st.pendingHover = lt ? { label: lt.dataset.id, cluster: lt.dataset.cluster } : local(ev);
    invalidate('input');
  }

  function onUp(ev) {
    pointers.delete(ev.pointerId);
    if (st.pinch) { if (pointers.size < 2) st.pinch = null; return; }
    if (!st.down || ev.pointerId !== st.down.id) return;
    const wasDrag = st.dragging;
    st.dragging = false;
    root.classList.remove('gx-drag');
    if (!wasDrag && ev.type !== 'pointercancel') {
      const p = local(ev);
      const hit = st.down.cluster
        ? { kind: 'cluster', id: st.down.cluster }
        : st.down.label
          ? { kind: 'node', id: st.down.label }
          : api.pick(p.x, p.y, st.down.type === 'touch');
      if (hit?.kind === 'cluster') api.toggleCluster(hit.id);
      else api.select(hit);
      if (st.down.type !== 'mouse') tapEnd = performance.now();
      view.rotVel = 0;
      view.velX = 0;
      view.velY = 0;
    } else if (isReduced() || performance.now() - st.lastT > 80) {
      view.rotVel = 0;
      view.velX = 0;
      view.velY = 0;
    }
    st.down = null;
    invalidate();
  }

  // After a tap the browser sends mousedown and click to whatever is under the finger by then: not to a card that just opened there.
  let tapEnd = -1e9;
  const ghost = ['mousedown', 'click'];
  function onGhost(ev) { if (performance.now() - tapEnd < 400 && !root.contains(ev.target)) { ev.preventDefault(); ev.stopPropagation(); } }
  for (const t of ghost) window.addEventListener(t, onGhost, true);

  function onLeave() { if (!st.down) { st.pendingHover = null; api.hover(null); } }

  function onWheel(ev) {
    ev.preventDefault();
    const scale = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 400 : 1;
    if (ev.ctrlKey || ev.metaKey) {
      api.zoomAt(Math.exp(-ev.deltaY * scale * 0.01), local(ev));
      return;
    }
    if (isHelix()) {
      if (Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) {
        view.rot -= ev.deltaX * scale * 0.004;
        view.rotVel = 0;
        api.onRotate();
        return;
      }
      api.travel(ev.deltaY * scale);
      return;
    }
    if (ev.shiftKey && !ev.deltaX) {
      api.pan(-ev.deltaY * scale, 0);
      return;
    }
    api.pan(-ev.deltaX * scale, -ev.deltaY * scale);
  }

  function onDbl(ev) {
    if (ev.target?.closest?.('[data-act]')) return;
    ev.preventDefault();
    const p = local(ev);
    const lt = labelTarget(ev);
    const hit = lt?.dataset.id
      ? { kind: 'node', id: lt.dataset.id }
      : lt?.dataset.cluster
        ? { kind: 'cluster', id: lt.dataset.cluster }
        : api.pick(p.x, p.y);
    api.dblclick(hit, p);
  }

  function onClick(ev) {
    const b = ev.target?.closest?.('[data-act]');
    if (!b) return;
    ev.stopPropagation();
    api.action({ kind: b.dataset.act, id: b.dataset.id });
  }

  function onKey(ev) {
    const cur = api.getFocus();
    if (!isHelix() && ev.key.startsWith('Arrow')) {
      const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[ev.key];
      const next = nearestIn(dir, cur);
      if (next) api.setFocus(next);
      ev.preventDefault();
      return;
    }
    const list = api.focusList().map((f) => f.id);
    const i = cur ? list.indexOf(cur) : -1;
    switch (ev.key) {
      case 'ArrowDown': case 'ArrowRight':
        if (list.length) { api.setFocus(list[i < 0 ? 0 : Math.min(list.length - 1, i + 1)]); ev.preventDefault(); }
        break;
      case 'ArrowUp': case 'ArrowLeft':
        if (list.length) { api.setFocus(list[i < 0 ? 0 : Math.max(0, i - 1)]); ev.preventDefault(); }
        break;
      case 'Enter': case ' ':
        if (cur) { api.select({ kind: 'node', id: cur }); ev.preventDefault(); }
        break;
      case 'Escape':
        api.setFocus(null);
        api.select(null);
        ev.preventDefault();
        break;
      case 'PageDown':
        api.travel(320);
        ev.preventDefault();
        break;
      case 'PageUp':
        api.travel(-320);
        ev.preventDefault();
        break;
      default:
    }
  }

  function nearestIn([dx, dy], cur) {
    const items = api.focusList();
    const from = items.find((f) => f.id === cur) || { x: view.w / 2, y: view.h / 2, id: null };
    let best = null;
    for (const f of items) {
      if (f.id === from.id) continue;
      const vx = f.x - from.x, vy = f.y - from.y;
      const along = vx * dx + vy * dy;
      if (along <= 2) continue;
      const across = Math.abs(vx * dy - vy * dx);
      if (across > along * 2.2) continue;
      const score = along + across * 2.5;
      if (!best || score < best.score) best = { id: f.id, score };
    }
    return best?.id || (cur ? null : items[0]?.id) || null;
  }

  function onBlur() { if (api.getFocus()) api.setFocus(null); }

  root.addEventListener('pointerdown', onDown);
  root.addEventListener('pointermove', onMove);
  root.addEventListener('pointerup', onUp);
  root.addEventListener('pointercancel', onUp);
  root.addEventListener('pointerleave', onLeave);
  root.addEventListener('wheel', onWheel, { passive: false });
  root.addEventListener('dblclick', onDbl);
  root.addEventListener('click', onClick);
  canvas.addEventListener('keydown', onKey);
  canvas.addEventListener('blur', onBlur);

  return {
    /** The keyboard comes back to the map, to the item it left it at. */
    focusItem(id) { canvas.focus({ preventScroll: true }); if (id) api.setFocus(id); },
    get dragging() { return st.dragging || !!st.pinch; },
    get pendingHover() { return st.pendingHover; },
    flushHover() {
      const h = st.pendingHover;
      st.pendingHover = null;
      if (!h || st.dragging) return;
      api.hover(h.cluster ? { kind: 'cluster', id: h.cluster } : h.label ? { kind: 'node', id: h.label } : api.pick(h.x, h.y));
    },
    dispose() {
      for (const t of ghost) window.removeEventListener(t, onGhost, true);
      root.removeEventListener('pointerdown', onDown);
      root.removeEventListener('pointermove', onMove);
      root.removeEventListener('pointerup', onUp);
      root.removeEventListener('pointercancel', onUp);
      root.removeEventListener('pointerleave', onLeave);
      root.removeEventListener('wheel', onWheel);
      root.removeEventListener('dblclick', onDbl);
      root.removeEventListener('click', onClick);
      canvas.removeEventListener('keydown', onKey);
      canvas.removeEventListener('blur', onBlur);
    },
  };
}
