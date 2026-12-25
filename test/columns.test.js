import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stackColumn, fillColumn, helixColumns } from '../public/graph/columns.js';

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

test('the helix keeps the middle with room on both sides, and moves left for one column without', () => {
  const wide = helixColumns({ x0: 0, x1: 1022, ruler: 64, pxPerUnit: 0.8 });
  assert.equal(wide.axis, 479);
  assert.ok(wide.left && wide.right);
  const medium = helixColumns({ x0: 0, x1: 682, ruler: 64, pxPerUnit: 0.8 });
  assert.ok(medium.axis < (682 - 64) / 2 && !medium.left && medium.right >= 112);
  const phone = helixColumns({ x0: 0, x1: 390, ruler: 64, pxPerUnit: 0.65 });
  assert.deepEqual([phone.axis, phone.left, phone.right], [163, 0, 0]);
});
