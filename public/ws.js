// WebSocket connection to /ws. Says hello on every (re)connect, queues outgoing frames while
// offline and reconnects with capped exponential backoff.
import { C2S } from '/shared/protocol.js';

/**
 * @param {{ onMessage: (msg: object) => void, onState: (s: 'connecting'|'open'|'closed') => void,
 *           hello: () => object }} opts   hello() returns the hello payload (session, name, role)
 */
export function connect({ onMessage, onState, hello }) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = `${proto}//${location.host}/ws`;
  const queue = [];
  let sock = null;
  let delay = 250;
  let closed = false;
  let timer = null;

  function open() {
    onState('connecting');
    sock = new WebSocket(url);
    sock.addEventListener('open', () => {
      delay = 250;
      onState('open');
      raw({ t: C2S.hello, ...hello() });
      while (queue.length && sock.readyState === WebSocket.OPEN) raw(queue.shift());
    });
    sock.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { console.warn('[ws] bad frame'); return; }
      onMessage(msg);
    });
    sock.addEventListener('close', () => {
      onState('closed');
      if (closed) return;
      timer = setTimeout(open, delay);
      delay = Math.min(delay * 2, 5000);
    });
    sock.addEventListener('error', () => { /* close follows */ });
  }

  function raw(obj) { sock.send(JSON.stringify(obj)); }

  /** Send now if connected, otherwise queue until the next open. */
  function send(obj) {
    if (sock && sock.readyState === WebSocket.OPEN) raw(obj); else queue.push(obj);
  }

  /** Re-hello on the open socket: the server answers with a fresh welcome (used after a seq gap). */
  function rehello() { if (sock && sock.readyState === WebSocket.OPEN) raw({ t: C2S.hello, ...hello() }); }

  function close() { closed = true; clearTimeout(timer); sock?.close(); }

  open();
  return { send, rehello, close };
}

/** The session id lives in ?s= so a reload or a shared link reopens the same map. */
export function sessionFromUrl() { return new URLSearchParams(location.search).get('s') || undefined; }

export function writeSessionToUrl(id) {
  if (!id) return;
  const u = new URL(location.href);
  if (u.searchParams.get('s') === id) return;
  u.searchParams.set('s', id);
  history.replaceState(null, '', u);
}
