// Where the items of an unfolded group stand in the Graph. Their own places may lie far to the side,
// between items of other branches; while the group is open they gather around the item they hang from,
// so that all of them and their names are seen together. Pure (no DOM), in world units.

/**
 * Each item gets a cell with its mark at the left and room for its name to the right.
 * @param {{ x: number, y: number }} root  the item the group hangs from
 * @param {{ id: string, x: number, y: number }[]} members  with their own places
 * @param {{ w: number, h: number, cols: number, keepY: boolean }} o  size of a cell, columns that fit the
 *   view, and whether a height means something exact (a year), so that only x may change
 * @returns {Map<string, [number, number]>}
 */
export function gather(root, members, { w, h, cols, keepY }) {
  const out = new Map();
  if (!keepY) {
    const n = Math.min(cols, members.length);
    members.forEach((m, i) => out.set(m.id, [root.x + ((i % n) - n / 2 + 0.08) * w, root.y - h * (Math.floor(i / n) + 0.8)]));
    return out;
  }
  const taken = [{ col: 0, y: root.y }];
  for (const m of [...members].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const side = m.x < root.x ? -1 : 1;
    let col = 0;
    // The nearest free column, first on the side the item comes from: 0, 1, -1, 2, -2 …
    for (let i = 1; taken.some((t) => t.col === col && Math.abs(t.y - m.y) < h); i++) col = side * Math.ceil(i / 2) * (i % 2 ? 1 : -1);
    taken.push({ col, y: m.y });
    out.set(m.id, [root.x + col * w, m.y]);
  }
  return out;
}
