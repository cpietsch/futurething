// What is waiting to be read by each browser, with a limit for one and for all together.
//
// Nobody who still reads is cut off. A browser that falls behind gets no more single messages; once it
// has read what was sent, it gets the whole map as it is by then ("welcome"). When many open a large
// map at once, the maps go out in turns. Browsers that read nothing at all are dropped by the caller,
// which asks progress() at every heartbeat.

const ONE = 8 << 20;     // bytes that may wait for one browser, on top of its last welcome
const PER_MESSAGE = 500; // each message costs memory, however short

/**
 * @param {{ max: number, welcome: (ws) => string | null, size: (ws) => number }} opts
 *   max: bytes that may wait for all together; welcome: the whole map for this browser, null when it has
 *   none; size: about how large that will be
 */
export function createOutbox({ max, welcome, size }) {
  const queues = new Map(); // connection -> { cost, room, moved, latest }
  const turn = new Set();   // connections waiting for a welcome, first come first served
  let total = 0;

  function queue(ws) {
    let q = queues.get(ws);
    if (!q) {
      queues.set(ws, q = { cost: 0, room: ONE, moved: false, latest: null });
      ws.once('close', () => { queues.delete(ws); turn.delete(ws); total -= q.cost; q.cost = 0; next(); });
    }
    return q;
  }

  function write(ws, q, data) {
    const cost = data.length + PER_MESSAGE;
    q.cost += cost;
    total += cost;
    ws.send(data, { binary: false }, () => {
      if (queues.get(ws) !== q) return; // closed: already taken off
      q.cost -= cost;
      total -= cost;
      q.moved = true;
      if (q.cost === 0 && q.latest && !turn.has(ws)) { const d = q.latest; q.latest = null; push(ws, d); }
      next();
    });
    return cost;
  }

  /** Give the next browsers their map, as far as there is room. */
  function next() {
    for (const ws of turn) {
      const q = queues.get(ws);
      if (q.cost > 0 || (total > 0 && total + Math.min(size(ws), max / 2) > max)) continue;
      const map = welcome(ws); // may push to others, and may put them on this list
      turn.delete(ws);
      q.latest = null;
      if (map && ws.readyState === 1) q.room = ONE + write(ws, q, Buffer.from(map));
    }
  }

  /**
   * Send one message. With { latest: true } only the newest one of its kind matters (who is here):
   * a browser that is still reading gets just that one, at the end.
   */
  function push(ws, data, { latest = false } = {}) {
    if (ws.readyState !== 1 || turn.has(ws)) return; // the welcome to come covers it
    const q = queue(ws);
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (latest && q.cost > 1 << 16) { q.latest = buf; return; }
    const cost = buf.length + PER_MESSAGE;
    if (q.cost > 0 && (q.cost + cost > q.room || total + cost > max)) { turn.add(ws); return; }
    write(ws, q, buf);
  }

  return {
    push,
    /** This browser needs the whole map: now, or when it is its turn. */
    join(ws) { queue(ws); turn.delete(ws); turn.add(ws); next(); },
    /** Since the last time this was asked: 'moving', 'stuck' (it read nothing of what waits) or 'idle' (nothing waits). */
    progress(ws) {
      const q = queues.get(ws);
      if (!q || q.cost === 0) return 'idle';
      const { moved } = q;
      q.moved = false;
      return moved ? 'moving' : 'stuck';
    },
    get total() { return total; },
  };
}
