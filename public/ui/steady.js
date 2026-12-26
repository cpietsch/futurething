// A list that grows while somebody reads it. What is being read stays where it is on the screen, whatever
// arrives above it. Where a new row opens a gap in sight, the rows below glide instead of jumping.
// Rows carry data-row, a name that is unique in the list and changes when a row goes to another section;
// what holds rows can carry data-part.

const TOGETHER_MS = 400; // an item and its links arrive one after the other: one movement for all of them
const REST_MS = 160;     // after the last scroll event: until then the list may still be moving under a finger
const GLIDE = { duration: 420, easing: 'cubic-bezier(.4, 0, .2, 1)' }; // a soft start: a fast one looks like a jump
const RELEASED = ['pointerup', 'pointercancel', 'contextmenu', 'blur']; // the browser's own menu keeps the release to itself
const calm = matchMedia('(prefers-reduced-motion: reduce)');

/**
 * Put `fresh` into `parent`, leaving every element alone that is there already and looks the same: a press, a
 * selected text or an open fold survives. Rows and parts are told apart by name, everything else by kind and turn.
 * @param {Element[]} fresh  the children as they should be, newly built
 */
export function renew(parent, fresh) {
  const named = (list) => { const turn = {}; return new Map([...list].map((el) => [el.dataset.row || el.dataset.part || `${el.tagName} ${turn[el.tagName] = (turn[el.tagName] || 0) + 1}`, el])); };
  const old = named(parent.children);
  const next = [...named(fresh)].map(([name, el]) => {
    const had = old.get(name);
    if (!had || had.tagName !== el.tagName) return el;
    if (had.isEqualNode(el)) return had;
    if (!el.querySelector('[data-row]')) return el;
    for (const { name: k } of [...had.attributes]) if (!el.hasAttribute(k)) had.removeAttribute(k);
    for (const { name: k, value } of el.attributes) if (had.getAttribute(k) !== value) had.setAttribute(k, value);
    renew(had, [...el.children]);
    return had;
  });
  const stays = new Set(next);
  for (const el of [...parent.children]) if (!stays.has(el)) el.remove();
  let at = parent.firstElementChild;
  for (const el of next) if (el === at) at = at.nextElementSibling; else parent.insertBefore(el, at);
}

/**
 * @param {HTMLElement} scroller
 * @param {{ above?: () => HTMLElement[], place?: object[] }} [o]  above: what stands above the rows, a title or a
 *   search bar: it makes room like a row, but is never what is being read. The last one may stick to the top.
 *   place: where the reader was in this list before (see `place`)
 */
export function steady(scroller, { above = () => [], place = null } = {}) {
  const gliding = new Map(); // element -> its animation
  let last = -Infinity, scrolled = -Infinity, timer = null, redrawLater = null;
  let pressed = false, touched = ''; // a button or a finger is down; the row it was last
  let width = 0; // when `place` was noted

  const rows = () => [...scroller.querySelectorAll('[data-row]')];
  const topOf = (el, box) => el.getBoundingClientRect().top - box.top;
  /** How far an element still is from where it will come to rest. */
  const onItsWay = (el) => (gliding.has(el) ? new DOMMatrixReadOnly(getComputedStyle(el).transform).m42 : 0);

  /** Note what is in sight, and where: the row somebody works on first, then from the top. */
  function look() {
    const box = scroller.getBoundingClientRect();
    if (!box.height) return; // on a phone the other half of the page is showing: the place is still the last one seen
    const bar = above().at(-1), from = bar && getComputedStyle(bar).position === 'sticky' ? Math.max(0, bar.getBoundingClientRect().bottom - box.top) : 0;
    const seen = rows().map((el) => ({ el, row: el.dataset.row, top: topOf(el, box) - onItsWay(el), height: el.offsetHeight }))
      .filter((r) => r.height && r.top + r.height > from && r.top < box.height);
    const mine = [...seen.filter((r) => r.row === touched), ...seen.filter(({ el }) => el.matches('.is-sel') || el.contains(document.activeElement))];
    // At the very top nothing has been read past: the list grows downwards.
    // Scrolling goes by whole pixels: what is left over is no new place, or it would add up.
    const noted = new Map((place || []).map((p) => [p.row, p.top]));
    place = [...mine, ...(scroller.scrollTop > 0 ? seen : [])].map(({ row, top }) => ({ row, top: Math.abs(noted.get(row) - top) < 1 ? noted.get(row) : top }));
    width = scroller.clientWidth;
  }
  /** Scroll so that the first of these rows that is still there is where it was. */
  function hold() {
    const box = scroller.getBoundingClientRect();
    if (!box.height || !place?.length) return;
    const now = new Map(rows().map((el) => [el.dataset.row, el]));
    const kept = place.find((p) => now.has(p.row));
    if (!kept) return;
    const el = now.get(kept.row), off = topOf(el, box) - onItsWay(el) - kept.top;
    if (Math.abs(off) > 0.5) scroller.scrollTop += off;
  }

  /** @param {() => void} redraw  changes the list, at once */
  function change(redraw) {
    clearTimeout(timer);
    timer = redrawLater = null;
    last = performance.now();
    const box = scroller.getBoundingClientRect();
    if (!box.height) return redraw();
    if (scroller.clientWidth !== width) hold(); // a card has just opened beside it
    look();
    /** Everything that can move, by name: where it is on the screen, and how tall. What is hidden has no place. */
    const all = () => new Map([...above().map((el, i) => [`above ${i}`, el]), ...rows().map((el) => [el.dataset.row, el])]
      .map(([name, el]) => [name, { el, top: topOf(el, box), height: el.offsetHeight }]).filter(([, now]) => now.height));
    const was = all();
    for (const a of gliding.values()) a.cancel(); // each goes on from where it is on the screen now
    gliding.clear();
    const read = place;
    redraw();
    place = read; // a new row that got the focus back has just been noted, where it is before the list is scrolled
    hold();
    if (calm.matches || was.size < 2) return;
    const inSight = ({ top, height }) => top + height > 0 && top < box.height;
    for (const [name, now] of all()) {
      const { el } = now, before = was.get(name);
      if (!before) {
        if (inSight(now)) el.animate([{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }], { duration: GLIDE.duration * 1.5 }); // once there is room
        continue;
      }
      const grown = now.height - before.height; // its new lines show as the rows below make room
      if (grown > 1 && inSight(now)) el.animate([{ clipPath: `inset(-6px -20px ${grown}px)` }, { clipPath: 'inset(-6px -20px)' }], GLIDE);
      const from = before.top - now.top;
      if (Math.abs(from) < 1 || Math.abs(from) > box.height || !(inSight(now) || inSight(before))) continue;
      const a = el.animate([{ transform: `translateY(${from}px)` }, { transform: 'none' }], GLIDE);
      gliding.set(el, a);
      a.onfinish = () => { if (gliding.get(el) === a) gliding.delete(el); };
    }
  }

  /** The same for what arrives by itself: with what follows right after it, and never under a finger. */
  function soon(redraw) {
    redrawLater = redraw;
    if (timer) return;
    const now = performance.now(), wait = pressed ? REST_MS : Math.max(last + TOGETHER_MS, scrolled + REST_MS) - now;
    if (wait <= 0) return change(redraw);
    timer = setTimeout(() => { timer = null; soon(redrawLater); }, wait);
  }

  let looking = 0;
  scroller.addEventListener('scroll', () => { scrolled = performance.now(); looking ||= requestAnimationFrame(() => { looking = 0; look(); }); }, { passive: true });
  scroller.addEventListener('pointerdown', (ev) => { pressed = true; touched = ev.target.closest('[data-row]')?.dataset.row || ''; look(); });
  scroller.addEventListener('focusin', look);
  const released = () => { pressed = false; };
  for (const type of RELEASED) window.addEventListener(type, released);
  // Shown again, or as wide as before no longer (a card opened beside it): the lines break elsewhere.
  const size = new ResizeObserver(hold);
  size.observe(scroller);

  return {
    change, soon, look, hold,
    get place() { return place; },
    end() {
      look();
      clearTimeout(timer);
      cancelAnimationFrame(looking);
      size.disconnect();
      for (const type of RELEASED) window.removeEventListener(type, released);
    },
  };
}
