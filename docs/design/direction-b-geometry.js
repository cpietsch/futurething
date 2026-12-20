// Direction B, richer: an organic double helix (sliced tubes) that carries a graph.
// Claims sit on the strands; consequences, assumptions and scenarios branch off into space and link back, loop and fork.
const TAU = Math.PI * 2, { sin, cos, PI, min, max, abs, exp, sqrt } = Math;
const cx0 = 500, yTop = 96, yBot = 820, tilt = 0.2, turns = 2.3, PHI = 0.62, th0 = PHI - 0.14 * turns * TAU;
const ease = u => u * u * (3 - 2 * u);
const RAD = t => 112 * (1 + 0.1 * sin(5.1 * t + 1) + 0.05 * sin(13 * t + 2)) * ease(min(1, max(0, t) / 0.09));
const AX = t => cx0 + 13 * sin(3.3 * t + 0.4) + 5 * sin(8.2 * t);
const TH = t => th0 + turns * TAU * (t + 0.02 * sin(TAU * 1.4 * t));
const C = (t, a, r) => ({ x: AX(t) + r * cos(a), y: yTop + (yBot - yTop) * t + r * sin(a) * tilt, z: sin(a) });
const S = (t, off) => C(t, TH(t) + off, RAD(t));
const f = n => (Math.round(n * 10) / 10).toString();
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
// the t nearest to `want` where one strand passes the front-right of the helix
function slot(want) { let best = null; for (let t = want - 0.11; t <= want + 0.11; t += 0.001) for (const off of [0, PI]) { const a = ((TH(t) + off - PHI) % TAU + TAU) % TAU, d = min(a, TAU - a) + abs(t - want) * 1.5; if (!best || d < best.d) best = { d, t, off }; } return best; }

// ---- the graph -----------------------------------------------------------------
const nodes = {}, edges = [];
const node = (id, o) => (nodes[id] = Object.assign({ id, size: 6 }, o));
const onStrand = (id, want, o) => { const s = slot(want); return node(id, Object.assign({ t: s.t, a: TH(s.t) + s.off, r: RAD(s.t), off: s.off, key: true, size: 0 }, o)); };
const edge = (a, b, o) => edges.push(Object.assign({ a, b }, o));
node('idea', { t: 0, a: 0, r: 0, size: 0 });
onStrand('signal', 0.14, { label: ['Mitte lends drills. Collect at', 'the branch that lists them'], tag: 'signal · source attached' });
onStrand('c1', 0.36, { label: ['A tool nearby', 'for everyone'], tag: 'contested', hot: true });
onStrand('c2', 0.575, { label: ['A free loan costs', 'two bus fares'] });
onStrand('u1', 0.79, { label: ['Who pays?'], tag: 'uncertainty' });
node('d1', { t: 0.075, a: 2.62, r: 215, size: 7, label: ['Pressure on', 'branch budgets'], tag: 'driver', left: true });
node('a1', { t: 0.262, a: 0.2, r: 222, size: 7, label: ['Every branch stocks what', 'its neighbours need'], tag: 'assumption · inferred' });
node('v1', { t: 0.468, a: 0.12, r: 236, size: 7, label: ['What if the drill travels?'], tag: 'proposed', ghost: true });
node('c3', { t: 0.69, a: 0.22, r: 226, size: 7, label: ['Slow service makes', 'a tool look unwanted'] });
node('s2', { t: 0.985, a: 0.95, r: 225, size: 10, label: ['The night van'], tag: 'preferred', star: true });
node('s4', { t: 0.935, a: -0.05, r: 240, size: 10, label: ['The delivery slot'] });
node('s1', { t: 0.935, a: 2.95, r: 228, size: 10, label: ['The tool trail'], left: true });
node('s3', { t: 0.985, a: 2.1, r: 220, size: 10, label: ['The hire counter'], left: true });
node('u2', { t: 0.86, a: 2.75, r: 176, size: 7 });
node('st', { t: 0.42, a: 2.9, r: 205, size: 6 });
node('v2', { t: 0.53, a: -0.55, r: 250, size: 5, ghost: true });
edge('signal', 'd1', { verb: 'evidence for' }); edge('idea', 'c1', { hot: true }); edge('c1', 'a1', { verb: 'rests on' });
edge('c1', 'v1', { ghost: true }); edge('v1', 'v2', { ghost: true }); edge('c1', 'c2'); edge('c2', 'c3');
edge('c3', 'd1', { bulge: 40, verb: 'amplifies', loop: true, vt: 0.62 }); edge('c1', 'st'); edge('c2', 'st');
for (const s of ['s1', 's2', 's3', 's4']) { edge('u1', s); edge('u2', s); }
// smaller, unnamed claims: second-ring consequences, leads, side notes. They keep to the left and the back.
const anchors = [];
for (let i = 0; i < 17; i++) { const t = 0.1 + 0.86 * (i + rnd() * 0.7) / 17, off = rnd() > 0.5 ? 0 : PI, a = TH(t) + off; const id = 'p' + i; nodes[id] = { id, t, a, r: RAD(t), size: 0, anchor: true }; anchors.push(id);
  let da = (rnd() - 0.5) * 1.1, ca = a + da; if (cos(ca) > 0.15) ca = PI - ca * 0.35; const m = 'm' + i; node(m, { t: t + 0.02 + rnd() * 0.05, a: ca, r: RAD(t) + 38 + rnd() * 105, size: 3.2 + rnd() * 2.6, lead: rnd() > 0.75 }); edge(id, m);
  if (rnd() > 0.45) { const g = 'g' + i; node(g, { t: nodes[m].t + 0.025 + rnd() * 0.04, a: nodes[m].a + (rnd() - 0.5) * 0.5, r: nodes[m].r + 25 + rnd() * 45, size: 2.6 + rnd() * 1.6 }); edge(m, g); } }
edge('m2', 'm4'); edge('m5', 'st'); edge('m7', 'm9'); edge('m11', 'u2'); edge('g12', 'm13'); edge('m14', 's1'); edge('m8', 'm10'); edge('st', 'u2', { bulge: 30 });
for (const n of Object.values(nodes)) n.p = C(n.t, n.a, n.r);

function edgePath(e) { const A = nodes[e.a], B = nodes[e.b]; let da = B.a - A.a; da = ((da + PI) % TAU + TAU) % TAU - PI; if (A.r === 0) da = 0;
  const a0 = A.r === 0 ? B.a - 2.4 : A.a; const span = A.r === 0 ? 2.4 : da; let d = '', z = 0; const n = 22;
  for (let i = 0; i <= n; i++) { const u = i / n, t = A.t + (B.t - A.t) * u, a = a0 + span * u, r = A.r + (B.r - A.r) * u + (e.bulge || 0) * sin(PI * u), p = C(t, a, r); z += p.z; d += (i ? 'L' : 'M') + f(p.x) + ' ' + f(p.y); if (i === Math.round(n * (e.vt || 0.5))) e.mid = p; }
  e.z = z / (n + 1); return d; }
// a little sphere, cut into slices like the strands
function sphere(x, y, r, stroke, op, ground, dash) { const k = r >= 9 ? 7 : r >= 5.5 ? 5 : 3; let s = '';
  for (let i = 0; i < k; i++) { const dy = -r + (2 * r) * (i + 0.5) / k, rx = sqrt(r * r - dy * dy); s += `<ellipse cx="${f(x)}" cy="${f(y + dy * 0.92)}" rx="${f(rx)}" ry="${f(max(1, rx * 0.36))}"/>`; }
  return `<g fill="${ground}" stroke="${stroke}" stroke-opacity="${op}" stroke-width="0.9"${dash ? ' stroke-dasharray="2 2"' : ''}>${s}</g>`; }

module.exports = function helix(T) {
  const o = [], mono = `font-family="${T.mono}"${T.monoSpacing ? ` letter-spacing="${T.monoSpacing}"` : ''}`;
  o.push(`<svg viewBox="${T.vb.join(' ')}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="A double helix running from the idea at the top down to 2040, carrying a graph of claims. Signals, assumptions, consequences and four scenarios branch off the strands and link to each other. One link is contested and one branch is a proposed comparison." style="position: absolute; inset: 0; width: 100%; height: 100%; font-family: ${T.font}">`);
  // time ruler
  o.push(`<line x1="${T.yearX}" y1="${yTop}" x2="${T.yearX}" y2="${yBot}" stroke="${T.dim}" stroke-opacity="0.35"/>`);
  for (const [label, t] of [['Now', 0], ['2030', 1 / 3], ['2035', 2 / 3], ['2040', 1]]) { const y = yTop + (yBot - yTop) * t; o.push(`<line x1="${T.yearX}" y1="${f(y)}" x2="${T.yearX + 10}" y2="${f(y)}" stroke="${T.dim}"/><text x="${T.yearX + 20}" y="${f(y + 4)}" font-size="${T.yearSize}" fill="${T.dim}" ${mono}>${label}</text>`); }
  // strands as sliced tubes, swelling at the named claims, thinning out past 2040
  const keys = Object.values(nodes).filter(n => n.key);
  const wob = (t, off) => 12 + 5.5 * sin(t * 19 + off * 2.1) + 3 * sin(t * 47 + off * 5.3) + 1.5 * sin(t * 113 + off);
  const swell = (t, off) => keys.reduce((a, g) => a + (g.off === off ? 16 * exp(-Math.pow((t - g.t) / 0.02, 2)) : 0), 0);
  const back = [], front = [], inner = [], tail = []; const n = 190;
  for (let i = 0; i <= n * 1.075; i++) { const t = i / n; for (const off of [0, PI]) { const p = S(t, off), fade = t > 1 ? max(0.25, 1 - (t - 1) / 0.075) : 1, r = (wob(t, off) + swell(t, off)) * ease(min(1, t / 0.05 + 0.25)) * fade;
    const el = `<ellipse cx="${f(p.x)}" cy="${f(p.y)}" rx="${f(r)}" ry="${f(r * 0.34)}"/>`;
    if (t > 1) { if (i % 2 === 0) tail.push(el); } else if (p.z < 0) back.push(el); else { front.push(el); if (i % 2 === 0) inner.push(`<ellipse cx="${f(p.x)}" cy="${f(p.y)}" rx="${f(r * 0.5)}" ry="${f(r * 0.17)}"/>`); } } }
  // fine filaments between the strands, denser in places
  let fil = ''; for (let t = 0.1; t < 1.0; t += 0.0075) { if (sin(t * 23) + sin(t * 61 + 1) < -0.35) continue; const a = S(t, 0), b = S(t, PI); fil += `M${f(a.x)} ${f(a.y)}L${f(b.x)} ${f(b.y)}`; }
  o.push(`<path d="${fil}" stroke="${T.ink}" stroke-opacity="0.13" stroke-width="0.7" fill="none"/>`);
  o.push(`<g fill="${T.ground}" stroke="${T.ink}" stroke-opacity="0.3" stroke-width="0.9">${back.join('')}</g>`);
  // rungs that carry a named claim: the thread from the chat arrives at their far end
  for (const g of keys) { const a = S(g.t, g.off), b = S(g.t, g.off + PI); o.push(`<line x1="${f(a.x)}" y1="${f(a.y)}" x2="${f(b.x)}" y2="${f(b.y)}" stroke="${T.ink}" stroke-opacity="0.75" stroke-width="1"/>`); g.port = b; }
  // edges behind, then the front strands, then edges and nodes in front
  const drawn = edges.map(e => ({ e, d: edgePath(e) }));
  const edgeEl = ({ e, d }) => `<path d="${d}" fill="none" stroke="${e.hot ? T.hot : T.ink}" stroke-opacity="${e.hot ? 1 : (e.ghost ? 0.8 : (e.z < -0.1 ? 0.28 : (nodes[e.a].label || nodes[e.b].label ? 0.7 : 0.45)))}" stroke-width="${e.hot ? 1.5 : 0.9}"${e.hot ? ' stroke-dasharray="6 4"' : (e.ghost ? ' stroke-dasharray="2 4"' : '')}/>`;
  for (const x of drawn) if (x.e.z < -0.1 && !x.e.hot) o.push(edgeEl(x));
  for (const m of Object.values(nodes)) if (m.size && m.p.z < -0.1) o.push(sphere(m.p.x, m.p.y, m.size * 0.9, T.ink, 0.4, T.ground, m.lead));
  o.push(`<g fill="${T.ground}" stroke="${T.ink}" stroke-opacity="0.92" stroke-width="0.9">${front.join('')}</g>`);
  o.push(`<g fill="none" stroke="${T.ink}" stroke-opacity="0.32" stroke-width="0.7">${inner.join('')}</g>`);
  o.push(`<g fill="none" stroke="${T.ink}" stroke-opacity="0.4" stroke-width="0.8" stroke-dasharray="1.5 2.5">${tail.join('')}</g>`);
  for (const x of drawn) if (!(x.e.z < -0.1) || x.e.hot) o.push(edgeEl(x));
  for (const x of drawn) if (x.e.verb && x.e.mid) o.push(`<text x="${f(x.e.mid.x + (x.e.loop ? -8 : 6))}" y="${f(x.e.mid.y - 7)}" font-size="13" font-style="italic" fill="${T.dim}" text-anchor="${x.e.loop ? 'end' : 'start'}" paint-order="stroke" stroke="${T.ground}" stroke-width="4" stroke-linejoin="round">${x.e.verb}</text>`);
  for (const m of Object.values(nodes)) { if (!m.size || m.p.z < -0.1) continue; const { x, y } = m.p;
    o.push(sphere(x, y, m.size, m.star ? T.gold : T.ink, m.label ? 1 : 0.8, T.ground, m.ghost || m.lead));
    if (m.star) o.push(`<circle cx="${f(x)}" cy="${f(y)}" r="${m.size + 7}" fill="none" stroke="${T.gold}" stroke-width="1.2"/>`);
    if (m.label) { const dir = m.left ? -1 : 1, tx = x + dir * (m.size + (m.star ? 15 : 10)), lh = 14.5 * 1.28, k = m.label.length, y0 = y - (k - 1) * lh / 2 + 5 - (m.tag ? 7 : 0), anchor = m.left ? 'end' : 'start';
      m.label.forEach((s, i) => o.push(`<text x="${f(tx)}" y="${f(y0 + i * lh)}" font-size="14.5" fill="${m.size >= 10 ? T.ink : T.soft}" text-anchor="${anchor}" paint-order="stroke" stroke="${T.ground}" stroke-width="5" stroke-linejoin="round">${s}</text>`));
      if (m.tag) o.push(`<text x="${f(tx)}" y="${f(y0 + k * lh)}" font-size="11.5" font-weight="500" fill="${m.star ? T.gold : T.dim}" text-anchor="${anchor}" paint-order="stroke" stroke="${T.ground}" stroke-width="4" stroke-linejoin="round" ${mono}>${m.tag}</text>`); } }
  // the idea: the seed both strands unwind from
  o.push(`<g data-node="idea"><circle cx="${f(AX(0))}" cy="${yTop}" r="6.5" fill="${T.ink}" stroke="${T.ground}" stroke-width="3"/><circle cx="${f(AX(0))}" cy="${yTop}" r="13" fill="none" stroke="${T.ink}" stroke-width="1"/></g>`);
  // named claims on the strands: bead, leader, label; a port on the far side for the chat threads
  for (const g of keys) { const { x, y } = g.p, ax = AX(g.t) + 112 + 48;
    o.push(`<g data-node="${g.id === 'u1' ? 'van' : g.id}"><circle cx="${f(g.port.x)}" cy="${f(g.port.y)}" r="3" fill="${g.hot ? T.hot : T.ink}" stroke="${T.ground}" stroke-width="1.5"/></g>`);
    o.push(`<circle cx="${f(x)}" cy="${f(y)}" r="5.5" fill="${g.hot ? T.hot : T.ink}" stroke="${T.ground}" stroke-width="2.5"/>`);
    o.push(`<line x1="${f(x + 12)}" y1="${f(y)}" x2="${f(ax - 9)}" y2="${f(y)}" stroke="${T.dim}" stroke-opacity="0.6" stroke-width="1"/>`);
    const lh = T.labelSize * 1.28, k = g.label.length, y0 = y - (k - 1) * lh / 2 + T.labelSize * 0.35 - (g.tag ? 7 : 0);
    g.label.forEach((s, i) => o.push(`<text x="${f(ax)}" y="${f(y0 + i * lh)}" font-size="${T.labelSize}" fill="${T.ink}" paint-order="stroke" stroke="${T.ground}" stroke-width="5" stroke-linejoin="round">${s}</text>`));
    if (g.tag) o.push(`<text x="${f(ax)}" y="${f(y0 + k * lh + 1)}" font-size="${T.tagSize}" font-weight="500" fill="${g.hot ? T.hotText : T.dim}" ${mono}>${g.tag}</text>`); }
  o.push(`</svg>`);
  return o.join('\n');
};
