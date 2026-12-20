// Geometry of the flat map (the helix untwisted): edge paths and the frames drawn around it.
// Every path is sampled with exactly as many points as its helix counterpart, so the morph can
// carry each point from one form to the other.

const { abs, hypot, sign } = Math;

/**
 * Edge path on the flat map, n points, written as x,y pairs.
 *   tree: a smooth horizontal S-curve from parent to child (leaves and arrives level)
 *   arc:  a link outside the tree (feedback loop, contradicts, cross-strand evidence) bows outward,
 *         away from the centre line, so it never runs straight through the nodes between its ends.
 */
export function flatEdge(A, B, n, tree, out = new Float32Array(n * 2)) {
  const dx = B.x - A.x, dy = B.y - A.y;
  if (tree && abs(dx) > 24) {
    const mx = A.x + dx * 0.5;
    for (let i = 0; i < n; i++) {
      const u = n > 1 ? i / (n - 1) : 0, v = 1 - u;
      const b0 = v * v * v, b1 = 3 * v * v * u, b2 = 3 * v * u * u, b3 = u * u * u;
      out[i * 2] = b0 * A.x + b1 * mx + b2 * mx + b3 * B.x;
      out[i * 2 + 1] = b0 * A.y + b1 * A.y + b2 * B.y + b3 * B.y;
    }
    return out;
  }
  const len = Math.max(1, hypot(dx, dy));
  let nx = -dy / len, ny = dx / len;
  const midX = (A.x + B.x) / 2, midY = (A.y + B.y) / 2;
  // outward: away from the centre line; a link that crosses the centre bows up (toward Now)
  const ox = abs(midX) > 40 ? sign(midX) : 0, oy = ox ? 0 : 1;
  if (nx * ox + ny * oy < 0) { nx = -nx; ny = -ny; }
  const bow = 0.22 * len + 26;
  const cx = midX + nx * bow, cy = midY + ny * bow;
  for (let i = 0; i < n; i++) {
    const u = n > 1 ? i / (n - 1) : 0, v = 1 - u;
    out[i * 2] = v * v * A.x + 2 * v * u * cx + u * u * B.x;
    out[i * 2 + 1] = v * v * A.y + 2 * v * u * cy + u * u * B.y;
  }
  return out;
}

/** Rounded rectangle outline as a closed polyline of xy pairs (board cells). */
export function flatRect(x, y, w, h, r = 4) {
  const pts = [];
  const arc = (cx, cy, a0) => { for (let k = 0; k <= 3; k++) { const a = a0 + (k / 3) * Math.PI / 2; pts.push(cx + r * Math.cos(a), cy + r * Math.sin(a)); } };
  // y grows upward in world units: (x, y) is the top-left corner, the cell extends down to y - h
  arc(x + w - r, y - r, 0);
  arc(x + r, y - r, Math.PI / 2);
  arc(x + r, y - h + r, Math.PI);
  arc(x + w - r, y - h + r, Math.PI * 1.5);
  pts.push(pts[0], pts[1]);
  return new Float32Array(pts);
}
