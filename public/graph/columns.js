// Label columns beside the helix: names stand in a tidy stack left and right of the strands, each
// joined to its marker by a leader. Pure (no DOM), so the stacking rules can be tested in node.

const LEFT = 48;          // kept free on the left for the round marks
const COLUMN_REACH = 250; // world units from the axis to a column: clear of the first ring
const COLUMN_W = 232;     // widest a column gets, in px (leader included)
const COLUMN_MIN = 112;   // with less room than this the names stand beside their markers instead

/**
 * Where the helix stands and which sides carry a column of names. With room on both sides it stands
 * in the middle; on a narrower map it moves left and one column on the right names both halves.
 * @param {{ x0: number, x1: number, ruler: number, pxPerUnit: number }} o free width, axis ruler, scale
 * @returns {{ axis: number, reach: number, left: number, right: number }} column widths, 0 for none
 */
export function helixColumns({ x0, x1, ruler, pxPerUnit }) {
  const reach = COLUMN_REACH * pxPerUnit + 14;
  const from = x0 + LEFT, to = x1 - ruler - 10, axis = (x0 + x1 - ruler) / 2;
  const width = (room) => (room >= COLUMN_MIN ? Math.min(COLUMN_W, room) : 0);
  const left = width(axis - reach - from), right = width(to - axis - reach);
  if (left && right) return { axis, reach, left, right };
  const beside = Math.min(axis, from + reach - 14);
  const one = width(to - beside - reach);
  return one ? { axis: beside, reach, left: 0, right: one } : { axis, reach, left: 0, right: 0 };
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
 * for all, and a label that would stand too far from its marker is left out.
 * @param {{ y: number, h: number, want: number, rank: number }[]} items  y is the marker's height
 * @returns {{ item: object, top: number }[]} from top to bottom
 */
export function fillColumn(items, lo, hi, { gap = 6, maxShift = 170 } = {}) {
  const kept = [];
  let used = -gap;
  for (const it of [...items].sort((a, b) => b.rank - a.rank)) {
    if (used + gap + it.h > hi - lo) continue;
    used += gap + it.h;
    kept.push(it);
  }
  kept.sort((a, b) => a.y - b.y || a.want - b.want);
  for (;;) {
    const tops = stackColumn(kept, lo, hi, gap);
    const far = kept.filter((it, i) => Math.abs(tops[i] - it.want) > maxShift);
    if (!far.length) return kept.map((item, i) => ({ item, top: tops[i] }));
    // Give up the least important of the crowded ones, then settle again.
    const drop = far.reduce((a, b) => (b.rank < a.rank ? b : a));
    kept.splice(kept.indexOf(drop), 1);
  }
}
