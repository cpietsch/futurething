import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stackColumn, fillColumn, helixColumns } from '../public/graph/columns.js';
import { gather } from '../public/graph/group.js';

const GAP = 6;
const noOverlap = (tops, items) => tops.every((t, i) => i === 0 || t >= tops[i - 1] + items[i - 1].h + GAP - 1e-6);

/** Small deterministic generator, so a failure can be repeated. */
function rng(seed) { let s = seed; return () => (s = (s * 16807) % 2147483647) / 2147483647; }

test('a name with room stands exactly where its marker is', () => {
  assert.deepEqual(stackColumn([{ want: 100, h: 40 }, { want: 300, h: 40 }], 0, 600, GAP), [100, 300]);
});

test('crowded names share the shift, stay in order and keep their gap', () => {
  const items = [{ want: 200, h: 40 }, { want: 200, h: 40 }, { want: 200, h: 40 }];
  assert.deepEqual(stackColumn(items, 0, 600, GAP), [154, 200, 246]);
});

test('any set of names that fits stays inside the column without overlap', () => {
  const r = rng(7);
  for (let run = 0; run < 300; run++) {
    const items = Array.from({ length: 1 + Math.floor(r() * 9) }, () => ({ want: r() * 900 - 100, h: 20 + r() * 50 }))
      .sort((a, b) => a.want - b.want);
    const tops = stackColumn(items, 40, 760, GAP);
    assert.ok(noOverlap(tops, items), `run ${run}: overlap`);
    assert.ok(tops[0] >= 40 - 1e-6 && tops.at(-1) + items.at(-1).h <= 760 + 1e-6, `run ${run}: outside the column`);
  }
});

test('when a column is too full the least important names give way', () => {
  const items = [1, 5, 3, 9, 7].map((rank, i) => ({ id: rank, rank, y: 50 + i * 10, want: 40 + i * 10, h: 50 }));
  const placed = fillColumn(items, 0, 170, { gap: GAP });
  assert.deepEqual(placed.map((p) => p.item.id), [5, 9, 7], 'the three highest ranks, in marker order');
  assert.ok(noOverlap(placed.map((p) => p.top), placed.map((p) => p.item)));
});

test('a name that would stand too far from its marker is left out', () => {
  const items = Array.from({ length: 12 }, (_, i) => ({ id: i, rank: i, y: 100, want: 90, h: 40 }));
  for (const { item, top } of fillColumn(items, 0, 900, { gap: GAP, maxShift: 100 })) {
    assert.ok(Math.abs(top - item.want) <= 100, `name ${item.id} is ${Math.abs(top - item.want)}px away`);
  }
});

test('names of the same height do not push out the important ones below them', () => {
  const crowd = Array.from({ length: 4 }, (_, i) => ({ id: `option ${i}`, rank: 62, y: 300, want: 290, h: 60 }));
  const rest = Array.from({ length: 6 }, (_, i) => ({ id: `claim ${i}`, rank: 30, y: 320 + i * 12, want: 310 + i * 12, h: 60 }));
  const placed = fillColumn([...rest, ...crowd], 0, 800, { gap: GAP }).map((p) => p.item.id);
  for (const { id } of crowd) assert.ok(placed.includes(id), `${id} is named`);
  assert.ok(placed.length > 4, 'and what room is left goes to the others');
});

test('the helix keeps the middle with room on both sides, and moves left for one column without', () => {
  const wide = helixColumns({ x0: 0, x1: 1022, ruler: 64, pxPerUnit: 0.8 });
  assert.equal(wide.axis, 479);
  assert.ok(wide.left && wide.right);
  const medium = helixColumns({ x0: 0, x1: 760, ruler: 64, pxPerUnit: 0.8 });
  assert.ok(medium.axis < (760 - 64) / 2 && !medium.left && medium.right >= 214);
  assert.equal(medium.squeeze, 1, 'as wide as ever');
});

test('on a phone the helix is slimmer, stands left, and one column keeps room for whole names at every zoom', () => {
  for (const [w, ruler] of [[390, 42], [390, 30], [360, 42], [360, 30]]) {
    for (const pxPerUnit of [0.4, 0.49, 0.65, 1.2, 2.2]) {
      const c = helixColumns({ x0: 0, x1: w, ruler, pxPerUnit });
      const at = `${w}px, ruler ${ruler}, scale ${pxPerUnit}`;
      assert.equal(c.left, 0, at);
      assert.ok(c.right >= 185, `${at}: column of ${c.right}px`);
      assert.ok(c.axis - 250 * pxPerUnit * c.squeeze >= 13.9, `${at}: nothing beyond the left edge`);
      assert.ok(c.axis + c.reach + c.right <= w - ruler - 9.9, `${at}: names end before the axis`);
      assert.ok(c.squeeze <= 1 && c.tuck < 1, at);
    }
  }
});

const cell = { w: 200, h: 120, cols: 3 };
const apart = (at) => { const p = [...at.values()]; return p.every(([x, y], i) => p.every(([u, v], j) => i === j || Math.abs(x - u) >= cell.w - 1 || Math.abs(y - v) >= cell.h - 1)); };

test('an unfolded group stands in rows below the item it hangs from', () => {
  const members = Array.from({ length: 11 }, (_, i) => ({ id: `m${i}`, x: i * 900 - 4000, y: -30 }));
  const at = gather({ x: 630, y: -572 }, members, { ...cell, keepY: false });
  assert.equal(at.size, 11);
  assert.ok(apart(at), 'every name has its cell');
  for (const [x, y] of at.values()) assert.ok(Math.abs(x - 630) <= cell.w * 2 && y < -572, `${x}, ${y}`);
});

test('on a time axis the items of a group keep their year and only move closer', () => {
  const members = [{ id: 'a', x: 2000, y: -700 }, { id: 'b', x: 2400, y: -710 }, { id: 'c', x: -900, y: -705 }, { id: 'd', x: 800, y: -1000 }];
  const at = gather({ x: 0, y: -500 }, members, { ...cell, keepY: true });
  for (const m of members) assert.equal(at.get(m.id)[1], m.y, m.id);
  assert.ok(apart(at));
  assert.ok(at.get('c')[0] <= 0, 'an item from the left does not cross over');
  assert.equal(at.get('d')[0], 0, 'alone at its height it stands right below the root');
});
