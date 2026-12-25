// Who may use the server, and how often. Shared by the Node server (index.js) and the Vercel
// functions (api/*.js), so both doors have the same lock.
//
//   accessConfig()   reads the environment once: passcode, open, or this computer only
//   checkAccess()    'ok' | 'passcode' (sign in first) | 'closed' (the owner has not set it up)
//   sameOrigin()     refuses requests that another website makes through a visitor's browser
//   login()          passcode -> signed cookie (HttpOnly, so page scripts never see it)
//   RateLimiter      token buckets per address
//
// The default is closed: with a real model key and no FS_PASSCODE, only this computer may use the
// server. Everyone else can spend the owner's money, so that has to be a decision (FS_OPEN=1).

import crypto from 'node:crypto';

export const COOKIE = 'ft_access';
export const MIN_PASSCODE = 8;
const COOKIE_DAYS = 30;

const NO_PASSCODE = 'This copy of FutureThing has no passcode yet. Its owner needs to set FS_PASSCODE before others can use it.';
const SHORT_PASSCODE = `The passcode of this copy of FutureThing is too short. Its owner needs to set FS_PASSCODE to at least ${MIN_PASSCODE} characters.`;

/** @returns {{ mode: 'passcode'|'open'|'local'|'closed', passcode?: string, reason?: string, vercel: boolean, trustProxy: boolean }} */
export function accessConfig(env = process.env) {
  const passcode = (env.FS_PASSCODE || '').trim();
  const base = { vercel: !!env.VERCEL, trustProxy: env.FS_TRUST_PROXY === '1' };
  if (passcode.length >= MIN_PASSCODE) return { ...base, mode: 'passcode', passcode };
  if (passcode) return { ...base, mode: 'closed', reason: SHORT_PASSCODE };
  if (env.FS_OPEN === '1' || env.FS_MOCK === '1') return { ...base, mode: 'open' }; // the mock costs nothing
  return { ...base, mode: base.vercel ? 'closed' : 'local', reason: NO_PASSCODE };
}

const header = (req, name) => { const v = req.headers?.[name]; return Array.isArray(v) ? v[0] : v; };

// ---------------------------------------------------------------------------------------------
// Where a request comes from
// ---------------------------------------------------------------------------------------------

const isLoopback = (ip) => /^(?:::ffff:)?127\./.test(ip || '') || ip === '::1';
const LOCAL_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i;

/** This very computer: a loopback connection to a loopback name, with no proxy in between. The name
 *  matters: a website can point its own domain at 127.0.0.1 (DNS rebinding). */
function isLocal(req) {
  if (header(req, 'x-forwarded-for') || header(req, 'forwarded') || header(req, 'x-real-ip')) return false;
  return isLoopback(req.socket?.remoteAddress) && LOCAL_HOST.test(header(req, 'host') || '');
}

/** The first four groups of an IPv6 address: one household or machine owns all the rest. */
function networkOf(ip) {
  const v4 = ip.match(/^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (v4) return v4[1];
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.toLowerCase().split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** The address limits are counted against. Forwarding headers are believed only where a proxy we
 *  know of writes them: Vercel, or FS_TRUST_PROXY=1 (then the entry our own proxy appended). */
export function clientAddress(req, config) {
  let ip;
  if (config.vercel) ip = (header(req, 'x-vercel-forwarded-for') || header(req, 'x-forwarded-for') || '').split(',')[0].trim();
  else if (config.trustProxy) ip = (header(req, 'x-forwarded-for') || '').split(',').pop().trim();
  return networkOf(String(ip || req.socket?.remoteAddress || 'unknown').slice(0, 64));
}

/** False when a browser says another site made this request. Programs send no such headers; for
 *  them the passcode is the check. */
export function sameOrigin(req) {
  const site = header(req, 'sec-fetch-site');
  if (site) return site === 'same-origin' || (site === 'none' && ['GET', 'HEAD'].includes(req.method));
  const origin = header(req, 'origin');
  if (origin === undefined) return true;
  let host;
  try { host = new URL(origin).host; } catch { return false; } // includes "null"
  return [header(req, 'host'), header(req, 'x-forwarded-host')].some((h) => h && h.toLowerCase() === host);
}

// ---------------------------------------------------------------------------------------------
// Passcode and cookie
// ---------------------------------------------------------------------------------------------

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b)); // equal length, constant time
const sign = (passcode, expires) => crypto.createHmac('sha256', sha(`futurething access\n${passcode}`)).update(String(expires)).digest('base64url');

/** "<expiry>.<signature>": nothing to store, and a new passcode signs everyone out. */
export const issueToken = (config, now = Date.now()) => {
  const expires = now + COOKIE_DAYS * 86400_000;
  return `${expires}.${sign(config.passcode, expires)}`;
};

function validToken(config, token, now = Date.now()) {
  const m = /^(\d{10,16})\.([\w-]{20,64})$/.exec(token || '');
  return !!m && Number(m[1]) > now && same(m[2], sign(config.passcode, m[1]));
}

function cookieOf(req) {
  for (const part of String(header(req, 'cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return null;
}

/** @returns {'ok'|'passcode'|'closed'} */
export function checkAccess(req, config) {
  if (config.mode === 'open') return 'ok';
  if (config.mode === 'passcode') return validToken(config, cookieOf(req)) ? 'ok' : 'passcode';
  return config.mode === 'local' && isLocal(req) ? 'ok' : 'closed';
}

/** What /api/health tells the browser, so it can ask for the passcode before anything else. */
export function accessInfo(req, config) {
  const access = checkAccess(req, config);
  return access === 'closed' ? { access, reason: config.reason } : { access };
}

/** Why a request may not go on, as an HTTP status and body; null when it may. */
export function refusal(req, config) {
  if (!sameOrigin(req)) return { status: 403, body: { error: 'requests from other websites are not accepted', code: 'origin' } };
  const access = checkAccess(req, config);
  if (access === 'passcode') return { status: 401, body: { error: 'Enter the passcode to continue.', code: 'passcode' } };
  if (access === 'closed') return { status: 403, body: { error: config.reason, code: 'closed' } };
  return null;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** POST /api/login { passcode }. Only wrong tries count against the address. */
export async function login(req, body, config, limiter, { failDelayMs = 400 } = {}) {
  if (!sameOrigin(req)) return { status: 403, body: { error: 'requests from other websites are not accepted', code: 'origin' } };
  if (config.mode !== 'passcode') {
    const access = checkAccess(req, config);
    return access === 'ok' ? { status: 200, body: { ok: true } } : { status: 403, body: { error: config.reason, code: 'closed' } };
  }
  const key = clientAddress(req, config);
  const left = limiter.peek(key);
  if (!left.ok) return { status: 429, headers: { 'retry-after': String(left.retryAfter) }, body: { error: `Too many wrong tries. Wait ${inWords(left.retryAfter)}.`, code: 'rate_limited' } };
  const given = typeof body?.passcode === 'string' ? body.passcode.trim() : '';
  if (!given || given.length > 500 || !same(given, config.passcode)) {
    limiter.take(key); // before the pause, so parallel guesses count too
    await wait(failDelayMs);
    return { status: 401, body: { error: 'That passcode is not right.', code: 'passcode' } };
  }
  const https = config.vercel || req.socket?.encrypted || header(req, 'x-forwarded-proto') === 'https';
  const cookie = `${COOKIE}=${issueToken(config)}; Path=/; Max-Age=${COOKIE_DAYS * 86400}; HttpOnly; SameSite=Strict${https ? '; Secure' : ''}`;
  return { status: 200, headers: { 'set-cookie': cookie }, body: { ok: true } };
}

// ---------------------------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------------------------

export const inWords = (seconds) => (seconds < 90 ? `${seconds} seconds` : `${Math.ceil(seconds / 60)} minutes`);

/** Token buckets by key, in this process's memory. perMin 0 (or less) means no limit. */
export class RateLimiter {
  constructor({ perMin, burst = perMin, maxKeys = 10000 }) { Object.assign(this, { perMin, burst, maxKeys, buckets: new Map() }); }

  #bucket(key, now) {
    const b = this.buckets.get(key) || { tokens: this.burst, at: now };
    b.tokens = Math.min(this.burst, b.tokens + ((now - b.at) / 60000) * this.perMin);
    b.at = now;
    return b;
  }

  #result(b) {
    return b.tokens >= 1 ? { ok: true, retryAfter: 0 } : { ok: false, retryAfter: Math.max(1, Math.ceil(((1 - b.tokens) / this.perMin) * 60)) };
  }

  /** Would the next request pass? */
  peek(key, now = Date.now()) { return this.perMin > 0 ? this.#result(this.#bucket(key, now)) : { ok: true, retryAfter: 0 }; }

  /** Count one request. */
  take(key, now = Date.now()) {
    if (!(this.perMin > 0)) return { ok: true, retryAfter: 0 };
    const b = this.#bucket(key, now);
    const r = this.#result(b);
    if (r.ok) b.tokens -= 1;
    this.buckets.delete(key); // re-insert at the end: the map stays in order of last use
    this.buckets.set(key, b);
    if (this.buckets.size > this.maxKeys) this.buckets.delete(this.buckets.keys().next().value);
    return r;
  }
}

const num = (v, fallback) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : fallback);

/** The limits both transports share. runs: requests that start model calls. */
export function createLimits(env = process.env) {
  const perMin = num(env.FS_RUNS_PER_MIN, 30);
  const perHour = num(env.FS_RUNS_PER_HOUR, 0);
  const runs = new RateLimiter({ perMin });
  const total = new RateLimiter({ perMin: perHour / 60, burst: Math.max(1, perHour) });
  return {
    logins: new RateLimiter({ perMin: 1, burst: 10 }),
    requests: new RateLimiter({ perMin: 300 }),
    /** One run for this address, or the message that says when to try again. */
    run(key) {
      const mine = runs.take(key);
      if (!mine.ok) return { ok: false, retryAfter: mine.retryAfter, error: `That is a lot at once. Try again in ${inWords(mine.retryAfter)}.` };
      const all = total.take('all');
      if (!all.ok) return { ok: false, retryAfter: all.retryAfter, error: `This copy of FutureThing has reached its hourly limit. Try again in ${inWords(all.retryAfter)}.` };
      return { ok: true };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Reading a JSON body
// ---------------------------------------------------------------------------------------------

const httpError = (status, message) => Object.assign(new Error(message), { status });

/** The JSON body as an object. Vercel has usually parsed it already; its size still counts. */
export async function readJson(req, maxBytes) {
  if (!/^application\/json\b/i.test(header(req, 'content-type') || '')) throw httpError(415, 'send JSON (content-type: application/json)');
  const tooLarge = () => httpError(413, 'this map is too large to send');
  if (Number(header(req, 'content-length')) > maxBytes) throw tooLarge();
  let body;
  try { body = req.body; } catch { throw httpError(400, 'the body is not valid JSON'); } // Vercel parses on access
  if (body === undefined || body === null) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) throw tooLarge();
      chunks.push(buf);
    }
    body = Buffer.concat(chunks).toString('utf8');
  } else if (Buffer.byteLength(typeof body === 'string' ? body : JSON.stringify(body)) > maxBytes) throw tooLarge();
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    try { body = JSON.parse(body || '{}'); } catch { throw httpError(400, 'the body is not valid JSON'); }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'the body must be a JSON object');
  return body;
}

export function sendJson(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
}
