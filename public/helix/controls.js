// Input for the helix: drag to turn (with inertia), scroll / trackpad to travel in time,
// ctrl+scroll or pinch to zoom, click to select, hover to highlight, keyboard to move
// between labelled items. Input only changes the view; selection goes back to the shell.

import { clamp } from './geometry.js';

export function attachControls(root, canvas, api) {
  const { view, camYRange, worldPerPx, invalidate, isReduced } = api;
  const st = { dragging: false, pendingHover: null, down: null, lastX: 0, lastT: 0, moved: 0 };

  const local = (ev) => { const r = root.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; };
  const labelTarget = (ev) => ev.target?.closest?.('.hx-label');

  function onDown(ev) {
    if (ev.button !== 0) return;
    st.down = { ...local(ev), id: ev.pointerId, type: ev.pointerType, label: labelTarget(ev)?.dataset.id };
    st.lastX = ev.clientX; st.lastY = ev.clientY; st.lastT = performance.now(); st.moved = 0;
    view.rotVel = 0; view.tween = null;
    try { root.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
  }
  function onMove(ev) {
    if (st.down && ev.pointerId === st.down.id) {
      const dx = ev.clientX - st.lastX, dy = ev.clientY - st.lastY;
      st.moved += Math.abs(dx) + Math.abs(dy);
      if (st.moved > 4) {
        if (!st.dragging) { st.dragging = true; root.classList.add('hx-drag'); api.hover(null); }
        const now = performance.now(), dtt = Math.max(1, now - st.lastT);
        const k = 0.0062 / Math.max(0.6, view.zoom);
        view.rot += dx * k;
        view.rotVel = 0.7 * view.rotVel + 0.3 * (dx * k) / (dtt / 1000);
        if (st.down.type === 'touch') travel(-dy);  // no wheel on touch: dragging up travels forward
        st.lastT = now;
        invalidate(true);
      }
      st.lastX = ev.clientX; st.lastY = ev.clientY;
      return;
    }
    const lt = labelTarget(ev);
    st.pendingHover = lt ? { label: lt.dataset.id } : local(ev);
    invalidate('input');
  }
  function onUp(ev) {
    if (!st.down || ev.pointerId !== st.down.id) return;
    const wasDrag = st.dragging;
    st.dragging = false; root.classList.remove('hx-drag');
    if (!wasDrag) {
      // pointer capture retargets pointerup to the root, so use what was pressed
      const p = local(ev);
      const hit = st.down.label ? { kind: 'node', id: st.down.label } : api.pick(p.x, p.y);
      api.select(hit);
      view.rotVel = 0;
    } else if (isReduced() || performance.now() - st.lastT > 80) view.rotVel = 0;
    st.down = null;
    invalidate();
  }
  function onLeave() { if (!st.down) { st.pendingHover = null; api.hover(null); } }

  // dyPx > 0 moves the view down the time axis (later years)
  function travel(dyPx) {
    const [lo, hi] = camYRange();
    view.camYTarget = clamp(view.camYTarget - dyPx * worldPerPx(), lo, hi);
    if (isReduced()) view.camY = view.camYTarget;
    invalidate(true);
  }
  function onWheel(ev) {
    ev.preventDefault();
    const scale = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 400 : 1;
    if (ev.ctrlKey) { // pinch or ctrl+scroll: zoom
      view.zoom = clamp(view.zoom * Math.exp(-ev.deltaY * scale * 0.01), 0.85, 3.5);
      const [lo, hi] = camYRange(); view.camYTarget = clamp(view.camYTarget, lo, hi); view.camY = clamp(view.camY, lo, hi);
      invalidate(true); return;
    }
    if (Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) { // horizontal trackpad swipe turns
      view.rot -= ev.deltaX * scale * 0.004; view.rotVel = 0; invalidate(true); return;
    }
    travel(ev.deltaY * scale);   // scrolling down travels forward in time
  }

  // keyboard: arrows / Tab move between labelled items, Enter selects, Escape clears
  function onKey(ev) {
    const list = api.focusList();
    const cur = api.getFocus();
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
      case 'PageDown': travel(300); ev.preventDefault(); break;
      case 'PageUp': travel(-300); ev.preventDefault(); break;
      default:
    }
  }
  function onBlur() { if (api.getFocus()) api.setFocus(null); }

  root.addEventListener('pointerdown', onDown);
  root.addEventListener('pointermove', onMove);
  root.addEventListener('pointerup', onUp);
  root.addEventListener('pointercancel', onUp);
  root.addEventListener('pointerleave', onLeave);
  root.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('keydown', onKey);
  canvas.addEventListener('blur', onBlur);

  return {
    get dragging() { return st.dragging; },
    get pendingHover() { return st.pendingHover; },
    /** resolve the latest pointer position into a hover target, once per frame */
    flushHover() {
      const h = st.pendingHover; st.pendingHover = null;
      if (!h || st.dragging) return;
      api.hover(h.label ? { kind: 'node', id: h.label } : api.pick(h.x, h.y));
    },
    dispose() {
      root.removeEventListener('pointerdown', onDown); root.removeEventListener('pointermove', onMove);
      root.removeEventListener('pointerup', onUp); root.removeEventListener('pointercancel', onUp);
      root.removeEventListener('pointerleave', onLeave); root.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('keydown', onKey); canvas.removeEventListener('blur', onBlur);
    },
  };
}
