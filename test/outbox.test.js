import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createOutbox } from '../server/outbox.js';

const MB = 1 << 20;
/** A browser that reads only when told to. */
function browser(map = 'x'.repeat(100)) {
  const ws = Object.assign(new EventEmitter(), { readyState: 1, map, got: [], waiting: [] });
  ws.send = (data, _, cb) => ws.waiting.push({ data: String(data), cb });
  ws.read = (n = 1) => { for (const m of ws.waiting.splice(0, n)) { ws.got.push(m.data); m.cb(); } };
  ws.readAll = () => { while (ws.waiting.length) ws.read(ws.waiting.length); };
  ws.leave = () => { ws.readyState = 3; ws.emit('close'); };
  return ws;
}
const make = (max) => createOutbox({ max, welcome: (ws) => ws.map, size: (ws) => ws.map?.length || 0 });

test('a browser that falls behind gets the map as it is once it has caught up, and nobody is cut off', () => {
  const box = make(100 * MB);
  const slow = browser('map 1');
  box.join(slow);
  for (let i = 0; i < 30; i++) box.push(slow, 'x'.repeat(MB));
  assert.ok(slow.waiting.length < 10, `${slow.waiting.length} messages wait`);
  slow.map = 'map 2';
  slow.readAll();
  assert.equal(slow.got.at(-1), 'map 2');
  box.push(slow, 'after');
  slow.readAll();
  assert.equal(slow.got.at(-1), 'after');
  assert.equal(box.total, 0);
});

test('large maps go out in turns, and everybody gets theirs', () => {
  const box = make(50 * MB);
  const all = Array.from({ length: 30 }, () => browser('m'.repeat(15 * MB)));
  for (const ws of all) box.join(ws);
  let most = 0;
  for (let round = 0; round < 30 && all.some((ws) => !ws.got.length); round++) {
    most = Math.max(most, box.total);
    for (const ws of all) box.push(ws, 'news');
    for (const ws of all) ws.read(1);
  }
  assert.ok(all.every((ws) => ws.got[0]?.length === 15 * MB), 'the map comes first');
  assert.ok(most <= 50 * MB, `${most} bytes waited`);
});

test('a map larger than the limit still goes out, one at a time', () => {
  const box = make(MB);
  const [a, b] = [browser('a'.repeat(5 * MB)), browser('b'.repeat(5 * MB))];
  box.join(a);
  box.join(b);
  assert.deepEqual([a.waiting.length, b.waiting.length], [1, 0]);
  a.leave(); // never read it
  assert.equal(b.waiting.length, 1);
  b.readAll();
  assert.equal(box.total, 0);
});

test('of who is here only the newest waits, and small messages count too', () => {
  const box = make(100 * MB);
  const ws = browser('m'.repeat(MB));
  box.join(ws);
  for (let i = 0; i < 1000; i++) box.push(ws, `here ${i}`, { latest: true });
  assert.equal(ws.waiting.length, 1);
  ws.readAll();
  assert.deepEqual(ws.got.slice(1), ['here 999']);
  for (let i = 0; i < 50_000; i++) box.push(ws, 'x');
  assert.ok(ws.waiting.length < 20_000, `${ws.waiting.length} messages wait`);
});

test('progress: idle, moving or stuck', () => {
  const box = make(100 * MB);
  const ws = browser();
  assert.equal(box.progress(ws), 'idle');
  box.join(ws);
  box.push(ws, 'one');
  assert.equal(box.progress(ws), 'stuck');
  ws.read(1);
  assert.equal(box.progress(ws), 'moving');
  assert.equal(box.progress(ws), 'stuck');
  ws.readAll();
  assert.equal(box.progress(ws), 'idle');
});
