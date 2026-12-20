// Input for the map, in both forms.
//   Helix (3D): drag turns (with inertia), scroll travels in time, horizontal swipe turns.
//   Tree (2D):  drag pans both ways (with inertia), scroll travels in time, shift+scroll pans sideways.
//   Both: ctrl/cmd+scroll or pinch zooms at the pointer, double-click zooms in one level at that
//   point (on an item: frames it at Detail), click selects, hover highlights, keyboard moves between
//   labelled items (2D: to the nearest one in the arrow's direction).
// Input only changes the view; selection goes back to the shell.


export function attachControls(root, canvas, api) {
  const { view, invalidate, isReduced } = api;
  const st = { dragging: false, pendingHover: null, down: null, lastX: 0, lastY: 0, lastT: 0, moved: 0, pinch: null };
  const pointers = new Map();   // pointerId -> {x, y, type}

  const local = (ev) => { const r = root.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; };
  const labelTarget = (ev) => ev.target?.closest?.('.hx-label,.hx-card,.hx-count');
  const flat = () => api.mode() === '2d';

  function onDown(ev) {
    if (ev.target?.closest?.('[data-act]')) return;   // card buttons are handled on click
    if (ev.button !== 0 && ev.pointerType === 'mouse') return;
    pointers.set(ev.pointerId, { ...local(ev), type: ev.pointerType });
    if (pointers.size === 2) { startPinch(); return; }
    if (pointers.size > 2) return;
    const lt = labelTarget(ev);
    st.down = { ...local(ev), id: ev.pointerId, type: ev.pointerType, label: lt?.dataset.id, cluster: lt?.dataset.cluster };
    st.lastX = ev.clientX; st.lastY = ev.clientY; st.lastT = performance.now(); st.moved = 0;
    view.rotVel = 0; view.velX = 0; view.velY = 0; api.stopTweens();
    try { root.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
  }
  function startPinch() {
    const [a, b] = [...pointers.values()];
    st.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    st.down = null; st.dragging = false; root.classList.remove('hx-drag');
  }
  function onMove(ev) {
    if (pointers.has(ev.pointerId)) pointers.set(ev.pointerId, { ...local(ev), type: ev.pointerType });
    if (st.pinch && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      if (st.pinch.d > 10 && d > 10) api.zoomAt(d / st.pinch.d, { x: mx, y: my });
      if (flat()) api.pan(mx - st.pinch.mx, my - st.pinch.my); else api.travel(st.pinch.my - my);
      st.pinch = { d, mx, my };
      return;
    }
    if (st.down && ev.pointerId === st.down.id) {
      const dx = ev.clientX - st.lastX, dy = ev.clientY - st.lastY;
      st.moved += Math.abs(dx) + Math.abs(dy);
      if (st.moved > 4) {
        if (!st.dragging) { st.dragging = true; root.classList.add('hx-drag'); api.hover(null); }
        const now = performance.now(), dtt = Math.max(1, now - st.lastT) / 1000;
        if (flat()) {
          api.pan(dx, dy);
          view.velX = 0.7 * view.velX + 0.3 * (dx / dtt);
          view.velY = 0.7 * view.velY + 0.3 * (dy / dtt);
        } else {
          const k = 0.0062 / Math.max(0.6, view.zoom);
          view.rot += dx * k;
          view.rotVel = 0.7 * view.rotVel + 0.3 * (dx * k) / dtt;
          if (st.down.type === 'touch') api.travel(-dy);  // no wheel on touch: dragging up travels forward
          invalidate(true);
        }
        st.lastT = now;
      }
      st.lastX = ev.clientX; st.lastY = ev.clientY;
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
    st.dragging = false; root.classList.remove('hx-drag');
    if (!wasDrag && ev.type !== 'pointercancel') {
      // pointer capture retargets pointerup to the root, so use what was pressed
      const p = local(ev);
      const hit = st.down.cluster ? { kind: 'cluster', id: st.down.cluster }
        : st.down.label ? { kind: 'node', id: st.down.label } : api.pick(p.x, p.y);
      if (hit?.kind === 'cluster') api.openCluster(hit.id); else api.select(hit);
      view.rotVel = 0; view.velX = 0; view.velY = 0;
    } else if (isReduced() || performance.now() - st.lastT > 80) { view.rotVel = 0; view.velX = 0; view.velY = 0; }
    st.down = null;
    invalidate();
  }
  function onLeave() { if (!st.down) { st.pendingHover = null; api.hover(null); } }

  function onWheel(ev) {
    ev.preventDefault();
    const scale = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 400 : 1;
    if (ev.ctrlKey || ev.metaKey) { // pinch or ctrl/cmd+scroll: zoom at the pointer
      api.zoomAt(Math.exp(-ev.deltaY * scale * 0.01), local(ev));
      return;
    }
    if (flat()) {
      if (ev.shiftKey && !ev.deltaX) { api.pan(-ev.deltaY * scale, 0); return; }
      api.pan(-ev.deltaX * scale, 0);
      api.travel(ev.deltaY * scale);
      return;
    }
    if (Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) { // horizontal trackpad swipe turns
      view.rot -= ev.deltaX * scale * 0.004; view.rotVel = 0; invalidate(true); return;
    }
    api.travel(ev.deltaY * scale);   // scrolling down travels forward in time
  }

  function onDbl(ev) {
    if (ev.target?.closest?.('[data-act]')) return;
    ev.preventDefault();
    const p = local(ev);
    const lt = labelTarget(ev);
    const hit = lt?.dataset.id ? { kind: 'node', id: lt.dataset.id } : lt?.dataset.cluster ? { kind: 'cluster', id: lt.dataset.cluster } : api.pick(p.x, p.y);
    api.dblclick(hit, p);
  }

  function onClick(ev) {
    const b = ev.target?.closest?.('[data-act]');
    if (!b) return;
    ev.stopPropagation();
    api.action({ kind: b.dataset.act, id: b.dataset.id });
  }

  // keyboard: arrows / Tab move between labelled items, Enter selects, Escape clears
  function onKey(ev) {
    const cur = api.getFocus();
    if (flat() && ev.key.startsWith('Arrow')) {
      const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[ev.key];
      const next = nearestIn(dir, cur);
      if (next) api.setFocus(next);
      ev.preventDefault();
      return;
    }
    const list = api.focusList().map((f) => f.id);
    const i = cur ? list.indexOf(cur) : -1;
    const go = (j) => { api.setFocus(list[j]); ev.preventDefault(); };
    switch (ev.key) {
      case 'ArrowDown': case 'ArrowRight':
        if (list.length) go(i < 0 ? 0 : Math.min(list.length - 1, i + 1)); break;
      case 'ArrowUp': case 'ArrowLeft':
        if (list.length) go(i < 0 ? 0 : Math.max(0, i - 1)); break;
      case 'Tab': // cycle inside, let focus leave at either end
        if (ev.shiftKey ? i > 0 : i < list.length - 1) go(ev.shiftKey ? i - 1 : i + 1);
        else api.setFocus(null);
        break;
      case 'Enter': case ' ':
        if (cur) { api.select({ kind: 'node', id: cur }); ev.preventDefault(); } break;
      case 'Escape':
        api.setFocus(null); api.select(null); ev.preventDefault(); break;
      case 'PageDown': api.travel(300); ev.preventDefault(); break;
      case 'PageUp': api.travel(-300); ev.preventDefault(); break;
      default:
    }
  }
  // the spatially nearest labelled item in a direction (screen space), from the focus or the centre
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
      if (across > along * 2.2) continue;       // within ~65 degrees of the arrow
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
    get dragging() { return st.dragging || !!st.pinch; },
    get pendingHover() { return st.pendingHover; },
    /** resolve the latest pointer position into a hover target, once per frame */
    flushHover() {
      const h = st.pendingHover; st.pendingHover = null;
      if (!h || st.dragging) return;
      api.hover(h.cluster ? { kind: 'cluster', id: h.cluster } : h.label ? { kind: 'node', id: h.label } : api.pick(h.x, h.y));
    },
    dispose() {
      root.removeEventListener('pointerdown', onDown); root.removeEventListener('pointermove', onMove);
      root.removeEventListener('pointerup', onUp); root.removeEventListener('pointercancel', onUp);
      root.removeEventListener('pointerleave', onLeave); root.removeEventListener('wheel', onWheel);
      root.removeEventListener('dblclick', onDbl); root.removeEventListener('click', onClick);
      canvas.removeEventListener('keydown', onKey); canvas.removeEventListener('blur', onBlur);
    },
  };
}

