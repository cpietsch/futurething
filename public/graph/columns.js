// Label columns beside the helix: names stand in a tidy stack left and right of the strands, each
// joined to its marker by a leader. Pure (no DOM), so the stacking rules can be tested in node.

const EDGE = 14;          // kept free between the names or the helix and the edge of the map
const HELIX_REACH = 250;  // world units from the axis to a column: clear of the first ring
const TUCK = 0.24;        // how far the outer rings keep their distance from it where they would run off the map
const COLUMN_W = 232;     // widest a column gets, in px (leader included)
const PAIR_MIN = 130;     // two columns need this much each, otherwise one wide column reads better
const COLUMN_MIN = 214;   // below this a name turns into a tower of single words: the helix gives up width instead
const SLIMMEST = 26;      // px from the axis to the rails' outer ring, however narrow the map

/** Room for the names of stages at the right edge, in px: the longest word fits on a line, longer names take several. */
export function stageWidth(stops = []) {
  const longest = Math.max(0, ...stops.join(' ').split(/\s+/).map((w) => w.length));
  return Math.min(190, Math.max(124, Math.ceil(longest * 7.5) + 30));
}

/**
 * Where the helix stands, which sides carry a column of names, and how wide the helix is drawn. With
 * room on both sides it stands in the middle; on a narrower map it moves left and one column on the
 * right names both halves; on a phone (or beside an open card) it is also drawn slimmer, so that the
 * names keep their room at every zoom.
 * @param {{ x0: number, x1: number, ruler: number, pxPerUnit: number }} o free width, axis ruler, scale
 * @returns {{ axis: number, reach: number, left: number, right: number, squeeze: number, tuck: number }}
 *   column widths, 0 for none; squeeze is the factor for everything that stands off the axis, tuck the
 *   one for the part of a radius that lies outside the first ring
 */
export function helixColumns({ x0, x1, ruler, pxPerUnit }) {
  const half = HELIX_REACH * pxPerUnit, reach = half + 14;
  const from = x0 + EDGE, to = x1 - ruler - 10, axis = (x0 + x1 - ruler) / 2;
  const left = Math.min(COLUMN_W, axis - reach - from), right = Math.min(COLUMN_W, to - axis - reach);
  if (left >= PAIR_MIN && right >= PAIR_MIN) return { axis, reach, left, right, squeeze: 1, tuck: 1 };
  const beside = Math.min(axis, from + half), room = to - beside - reach;
  if (room >= COLUMN_MIN) return { axis: beside, reach, left: 0, right: Math.min(COLUMN_W, room), squeeze: 1, tuck: TUCK };
  const names = Math.min(COLUMN_MIN, Math.max(120, (to - from) * 0.64));
  const slim = Math.min(half, Math.max(SLIMMEST, (to - from - names - 14) / 2));
  return { axis: from + slim, reach: slim + 14, left: 0, right: to - from - 2 * slim - 14, squeeze: slim / half, tuck: TUCK };
}

/**
 * Stack items in one column without overlap, each as close as possible to where it wants to be.
 * Order never changes, so leaders drawn from sorted markers do not cross.
 * @param {{ want: number, h: number }[]} items  sorted by want (the top each item would like)
 * @param {number} lo  top of the column
 * @param {number} hi  bottom of the column
 * @param {number} gap space between neighbours
 * @returns {number[]} the top of each item, in the same order
 */
export function stackColumn(items, lo, hi, gap = 6) {
  const blocks = []; // runs of touching items: { from, n, sum of (want - offset), size, top }
  const settle = (b) => { b.top = Math.max(lo, Math.min(hi - b.size, b.sum / b.n)); };
  items.forEach((it, i) => {
    let b = { from: i, n: 1, sum: it.want, size: it.h, top: 0 };
    settle(b);
    while (blocks.length && blocks.at(-1).top + blocks.at(-1).size + gap > b.top) {
      const a = blocks.pop(), shift = a.size + gap;
      b = { from: a.from, n: a.n + b.n, sum: a.sum + b.sum - b.n * shift, size: shift + b.size, top: 0 };
      settle(b);
    }
    blocks.push(b);
  });
  const tops = new Array(items.length);
  for (const b of blocks) {
    let y = b.top;
    for (let i = b.from; i < b.from + b.n; i++) { tops[i] = y; y += items[i].h + gap; }
  }
  return tops;
}

/**
 * Choose which labels a column shows and where. The most important ones win when there is not room
 * for all, and nobody stands further than maxShift from where its marker is.
 * @param {{ y: number, h: number, want: number, rank: number }[]} items  y is the marker's height
 * @returns {{ item: object, top: number }[]} from top to bottom
 */
export function fillColumn(items, lo, hi, { gap = 6, maxShift = 170 } = {}) {
  let kept = [], tops = [], used = -gap;
  for (const it of [...items].sort((a, b) => b.rank - a.rank)) {
    if (used + gap + it.h > hi - lo) continue;
    // One at a time, from the most important down: a name comes in only if everyone already there
    // still stands near its marker. So the least important give way, not whoever stands in a crowd.
    let i = kept.length;
    while (i > 0 && (kept[i - 1].y - it.y || kept[i - 1].want - it.want) > 0) i--;
    const next = [...kept.slice(0, i), it, ...kept.slice(i)];
    const at = stackColumn(next, lo, hi, gap);
    if (next.some((o, k) => Math.abs(at[k] - o.want) > maxShift)) continue;
    kept = next; tops = at; used += gap + it.h;
  }
  return kept.map((item, i) => ({ item, top: tops[i] }));
}
