// Session persistence: one append-only JSONL file per session, data/<id>.jsonl.
//   {"k":"meta","session":"s_…","settings":{…},"at":"…"}   first line: initial settings
//   {"k":"op","e":<OpEnvelope without effects>}             one per applied op
//   {"k":"msg","m":<ChatMessage>}                           upsert; the last line per id wins
// Writes are queued and flushed together (messages that stream are coalesced per id).

import fs from 'node:fs';
import path from 'node:path';

export const SESSION_ID_RE = /^s_[a-z0-9]{4,24}$/;
export const isValidSessionId = (id) => typeof id === 'string' && SESSION_ID_RE.test(id);

export class SessionLog {
  constructor(dir, id) {
    if (!isValidSessionId(id)) throw new Error(`bad session id ${id}`);
    this.file = path.join(dir, `${id}.jsonl`);
    fs.mkdirSync(dir, { recursive: true });
    this.lines = [];
    this.msgs = new Map();
    this.timer = null;
  }

  exists() { return fs.existsSync(this.file); }

  writeMeta(meta) {
    this.lines.push(JSON.stringify({ k: 'meta', ...meta }));
    this.flush();
  }

  appendOp(env) {
    const { effects, ...e } = env; // effects are derived; replay recomputes them
    this.#queue(JSON.stringify({ k: 'op', e }));
  }

  upsertMessage(message) {
    if (!message || !message.id) return;
    // Ops queued before this message keep their order; a later version of the message replaces the
    // queued one in place.
    this.msgs.set(message.id, message);
    this.#queue(null);
  }

  #queue(line) {
    if (line) {
      // Flush pending messages first so file order matches event order closely enough.
      this.#drainMessages();
      this.lines.push(line);
    }
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 50);
  }

  #drainMessages() {
    for (const m of this.msgs.values()) this.lines.push(JSON.stringify({ k: 'msg', m }));
    this.msgs.clear();
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    this.#drainMessages();
    if (!this.lines.length) return;
    const data = this.lines.join('\n') + '\n';
    this.lines = [];
    // This runs from a timer: a write error must never take the whole server down. If the data
    // directory vanished (a test cleaned it up), recreate it once; otherwise report and go on.
    try {
      fs.appendFileSync(this.file, data);
    } catch (err) {
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.appendFileSync(this.file, data);
      } catch (err2) {
        console.error(`[persist] could not write ${this.file}: ${err2.message}`);
      }
    }
  }
}

/** Read a session file. Returns null if absent. Skips torn lines (e.g. a crash mid-write). */
export function loadSession(dir, id) {
  if (!isValidSessionId(id)) return null;
  const file = path.join(dir, `${id}.jsonl`);
  if (!fs.existsSync(file)) return null;
  let meta = null;
  const envelopes = [];
  const messages = new Map();
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!raw.trim()) continue;
    let rec;
    try { rec = JSON.parse(raw); } catch { continue; }
    if (rec.k === 'meta' && !meta) meta = rec;
    else if (rec.k === 'op' && rec.e) envelopes.push(rec.e);
    else if (rec.k === 'msg' && rec.m && rec.m.id) messages.set(rec.m.id, rec.m);
  }
  // A message that was streaming when the server stopped will never finish.
  const msgs = [...messages.values()].map((m) => (m.state === 'streaming' ? { ...m, state: 'cancelled' } : m));
  return { meta: meta || { session: id, settings: {} }, envelopes, messages: msgs };
}
