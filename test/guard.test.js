import test from 'node:test';
import assert from 'node:assert/strict';
import { COOKIE, RateLimiter, accessConfig, checkAccess, clientAddress, createLimits, issueToken, login, sameOrigin } from '../server/guard.js';

const PASSCODE = 'open sesame 42';
const req = ({ ip = '127.0.0.1', method = 'POST', ...headers } = {}) => ({ method, headers: { host: 'localhost:8787', ...headers }, socket: { remoteAddress: ip } });

test('without a passcode only this computer gets in, unless the owner opens it', () => {
  const local = accessConfig({});
  assert.equal(checkAccess(req(), local), 'ok');
  assert.equal(checkAccess(req({ ip: '::ffff:127.0.0.1' }), local), 'ok');
  assert.equal(checkAccess(req({ ip: '::1', host: '[::1]:8787' }), local), 'ok');
  assert.equal(checkAccess(req({ ip: '192.168.1.20' }), local), 'closed');
  assert.equal(checkAccess(req({ 'x-forwarded-for': '203.0.113.7' }), local), 'closed', 'through a proxy on this computer');
  assert.equal(checkAccess(req({ host: 'rebound.example' }), local), 'closed', 'a foreign name that resolves to 127.0.0.1');
  assert.equal(checkAccess(req({ host: 'localhost.evil.example' }), local), 'closed');
  assert.equal(checkAccess(req(), accessConfig({ VERCEL: '1' })), 'closed', 'on Vercel nothing is local');
  assert.equal(checkAccess(req({ ip: '192.168.1.20' }), accessConfig({ FS_OPEN: '1' })), 'ok');
  assert.equal(checkAccess(req({ ip: '192.168.1.20' }), accessConfig({ FS_MOCK: '1' })), 'ok', 'the mock costs nothing');
  assert.equal(checkAccess(req(), accessConfig({ FS_PASSCODE: 'short', FS_OPEN: '1' })), 'closed', 'a passcode that is too short is a mistake, not an open door');
});

test('the cookie: signed, dated, bound to the passcode', () => {
  const config = accessConfig({ FS_PASSCODE: PASSCODE });
  const access = (token, c = config) => checkAccess(req({ cookie: `other=1; ${COOKIE}=${token}` }), c);
  const token = issueToken(config);
  assert.equal(access(token), 'ok');
  assert.equal(access(token, accessConfig({ FS_PASSCODE: 'another one 1' })), 'passcode');
  assert.equal(access(issueToken(config, Date.now() - 31 * 86400_000)), 'passcode', 'expired');
  const [expires, sig] = token.split('.');
  assert.equal(access(`${Number(expires) + 1}.${sig}`), 'passcode', 'a later date needs a new signature');
  for (const bad of ['', '.', expires, `${expires}.`, `${expires}.${sig.slice(0, -1)}`, 'NaN.x', PASSCODE]) assert.equal(access(bad), 'passcode', bad);
});

test('wrong passcodes are counted per address, right ones are not', async () => {
  const config = accessConfig({ FS_PASSCODE: PASSCODE });
  const { logins } = createLimits({});
  const attempt = (passcode, ip = '198.51.100.7') => login(req({ ip }), { passcode }, config, logins, { failDelayMs: 0 });
  for (let i = 0; i < 20; i++) assert.equal((await attempt(PASSCODE)).status, 200);
  // Sent at the same time: each guess must count before the next is judged.
  const tries = await Promise.all(Array.from({ length: 14 }, (_, i) => attempt(`guess number ${i}`)));
  assert.deepEqual(tries.map((r) => r.status), [...Array(10).fill(401), ...Array(4).fill(429)]);
  assert.equal((await attempt(PASSCODE)).status, 429, 'no more tries, right or wrong');
  assert.equal((await attempt(PASSCODE, '198.51.100.8')).status, 200);
  for (const odd of [undefined, null, 5, {}, [PASSCODE], 'x'.repeat(600)]) assert.equal((await attempt(odd, '198.51.100.9')).status, 401);
});

test('requests made by another website are told apart from programs and the page itself', () => {
  assert.equal(sameOrigin(req()), true, 'a program sends neither header');
  assert.equal(sameOrigin(req({ origin: 'http://localhost:8787' })), true);
  assert.equal(sameOrigin(req({ origin: 'http://localhost:9999' })), false);
  assert.equal(sameOrigin(req({ origin: 'null' })), false);
  assert.equal(sameOrigin(req({ origin: 'https://ft.example', 'x-forwarded-host': 'ft.example' })), true);
  assert.equal(sameOrigin(req({ 'sec-fetch-site': 'same-origin' })), true);
  for (const site of ['cross-site', 'same-site', 'none']) assert.equal(sameOrigin(req({ 'sec-fetch-site': site })), false, site);
  assert.equal(sameOrigin(req({ method: 'GET', 'sec-fetch-site': 'none' })), true, 'an address typed by hand');
});

test('the address that is counted cannot be chosen by the visitor', () => {
  const direct = accessConfig({});
  assert.equal(clientAddress(req({ ip: '198.51.100.7', 'x-forwarded-for': '1.2.3.4' }), direct), '198.51.100.7');
  const proxied = accessConfig({ FS_TRUST_PROXY: '1' });
  assert.equal(clientAddress(req({ 'x-forwarded-for': '1.2.3.4, 198.51.100.7' }), proxied), '198.51.100.7', 'our proxy appends the real one');
  const vercel = accessConfig({ VERCEL: '1' });
  assert.equal(clientAddress(req({ 'x-vercel-forwarded-for': '198.51.100.7', 'x-forwarded-for': '1.2.3.4' }), vercel), '198.51.100.7');
  // One IPv6 network counts as one address, however it is written.
  const v6 = (ip) => clientAddress(req({ ip }), direct);
  assert.equal(v6('2001:db8:1:2:aaaa::1'), v6('2001:0db8:0001:0002::ffff'));
  assert.notEqual(v6('2001:db8:1:2::1'), v6('2001:db8:1:3::1'));
  assert.equal(v6('::ffff:198.51.100.7'), '198.51.100.7');
});

test('rate limiter: burst, refill, own bucket per key, bounded memory', () => {
  const l = new RateLimiter({ perMin: 60, burst: 2, maxKeys: 3 });
  assert.deepEqual([l.take('a', 0).ok, l.take('a', 0).ok, l.take('a', 0)], [true, true, { ok: false, retryAfter: 1 }]);
  assert.equal(l.take('b', 0).ok, true);
  assert.equal(l.take('a', 1000).ok, true, 'one token a second');
  assert.equal(l.take('a', 1000).ok, false);
  for (const k of 'cdefgh') l.take(k, 1000);
  assert.equal(l.buckets.size, 3);
  assert.equal(new RateLimiter({ perMin: 0 }).take('a').ok, true, '0 switches a limit off');
});

test('an hourly limit for everybody together', () => {
  const l = createLimits({ FS_RUNS_PER_HOUR: '3', FS_RUNS_PER_MIN: '10' });
  assert.deepEqual(['a', 'b', 'c', 'd'].map((k) => l.run(k).ok), [true, true, true, false]);
  assert.match(l.run('e').error, /hourly limit/);
  const off = createLimits({ FS_RUNS_PER_MIN: '0' });
  for (let i = 0; i < 100; i++) assert.equal(off.run('a').ok, true);
});
