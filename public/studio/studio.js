// The Studio: a page where anybody makes a method of their own, without code. It edits one small record
// (shared/methods/studio.js), keeps it in this browser and hands it to a new map to try.
import { KINDS, STUDIO, STUDIO_LIMITS as MAX, TEMPLATES, blankStudio, cleanStudio, studioGaps } from '/shared/methods/studio.js';
import { h, clear, keepFocus } from '/ui/dom.js';
import { session as tab } from '/ui/storage.js';
import { listMethods, saveMethod, removeMethod, newMethodId, findMethod, packMethod, unpackMethod } from '/own-methods.js';

const root = document.querySelector('.studio');
const live = document.querySelector('[data-testid=live]');
const OPEN = 'ft-studio-open'; // a method a map hands over: { spec }
const ASK = 'ft-ask';          // the same as in app.js: a question on its way to a new map

let id = null;        // the kept method being edited, null on the first screen
let draft = null;
let question = '';
let deleting = null;  // the method whose Delete waits for a second press
let note = '';        // one line above everything else, for example about a link
let told = null;      // 'try' or 'link' was pressed too early: say what is missing until it is there
let kept = null;      // did the browser take the last change; null before there was one

const copy = (x) => JSON.parse(JSON.stringify(x));
const say = (text) => { live.textContent = ''; live.textContent = text; };
const usual = (kind) => KINDS[kind].label;
const kindName = (kind) => draft.names[kind]?.trim() || usual(kind);

/** Whatever was kept or handed over, with every field the page writes to. */
function whole(d) {
  const b = blankStudio(), list = (v) => (Array.isArray(v) ? v : []);
  const text = (v) => (typeof v === 'string' ? v : '');
  const stages = list(d.stages).map(text).slice(0, MAX.stages);
  return { name: text(d.name), about: text(d.about), opening: text(d.opening), stages: stages.length ? stages : b.stages,
    names: Object.fromEntries(Object.keys(KINDS).filter((k) => text(d.names?.[k])).map((k) => [k, d.names[k]])), examples: list(d.examples).map(text).slice(0, MAX.examples),
    team: list(d.team).slice(0, MAX.team).map((a) => ({ name: text(a?.name), job: text(a?.job), makes: Object.hasOwn(KINDS, a?.makes) ? a.makes : 'option', stage: Math.min(Math.max(Number.isInteger(a?.stage) ? a.stage : 0, 0), Math.max(stages.length - 1, 0)) })) };
}

function edit(entry) {
  ({ id } = entry);
  draft = whole(entry.draft);
  question = '';
  told = kept = deleting = null;
  render();
  scrollTo(0, 0);
  root.querySelector('.studio-form h1').focus({ preventScroll: true }); // the button that opened it is gone
}
/** Start with a copy of something. It is kept from the first change on. */
const begin = (from) => edit({ id: newMethodId(), draft: copy(from) });

/** Something was typed: keep it, and show it in the picture. */
function changed() {
  kept = saveMethod(id, draft);
  linkBox.hidden = true; // it holds the method as it was
  renderKept();
  if (told) renderGaps();
  renderPicture();
}
/** The same, after rows came, went or moved. */
function rebuilt(focusKey) { changed(); keepFocus(root, render); if (focusKey) root.querySelector(`[data-key="${focusKey}"]`)?.focus(); }

function renderKept() {
  keptNote.textContent = kept === false ? 'This browser does not keep your method. Copy its link before you leave.'
    : listMethods().some((m) => m.id === id) ? 'Kept in this browser' : 'Your changes are kept in this browser';
}

// ---- fields -----------------------------------------------------------------------------------------
const keptNote = h('span', { class: 'mono dim', role: 'status', 'data-testid': 'studio-kept' });

function field(label, { value, max, set, hint, rows, key, placeholder, testid }) {
  const attrs = { maxlength: max, placeholder, dir: 'auto', 'data-key': key, 'data-testid': testid, oninput: (ev) => { set(ev.target.value); grow(ev.target); changed(); } };
  const input = rows ? h('textarea', { rows, ...attrs }) : h('input', { type: 'text', autocomplete: 'off', ...attrs });
  input.value = value;
  if (rows) requestAnimationFrame(() => grow(input));
  return h('label', { class: 'field' }, h('span', { class: 'field-name' }, label), hint ? h('span', { class: 'field-hint dim' }, hint) : null, input);
}
function grow(el) { if (el.tagName === 'TEXTAREA') { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; } }

const pick = (label, options, value, set, key, testid) => {
  const el = h('select', { 'data-key': key, 'data-testid': testid, onchange: (ev) => set(ev.target.value) }, options.map(([v, text]) => h('option', { value: v }, text)));
  el.value = String(value);
  return h('label', { class: 'field' }, h('span', { class: 'field-name' }, label), el);
};
const small = (text, onclick, more = {}) => h('button', { type: 'button', class: 'btn-small', onclick, ...more }, text);
const icon = (sign, label, onclick, more = {}) => h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, onclick, ...more }, sign);

// ---- stages -----------------------------------------------------------------------------------------
function moveStage(i, by) {
  const to = i + by, s = draft.stages;
  [s[i], s[to]] = [s[to], s[i]];
  for (const a of draft.team) a.stage = a.stage === i ? to : a.stage === to ? i : a.stage;
  rebuilt(`stage-${to}`);
}
function removeStage(i) {
  draft.stages.splice(i, 1);
  for (const a of draft.team) if (a.stage > i || a.stage === draft.stages.length) a.stage = Math.max(0, a.stage - 1);
  rebuilt(`stage-${Math.min(i, draft.stages.length - 1)}`);
}
function stagesPart() {
  const n = draft.stages.length;
  return h('section', { class: 'part', 'data-part': 'stages' },
    h('h2', {}, 'The stages'),
    h('p', { class: 'soft' }, 'The way from the question to an answer. They run down the map from top to bottom.'),
    h('ol', { class: 'stages' }, draft.stages.map((name, i) => {
      const input = h('input', { type: 'text', autocomplete: 'off', maxlength: MAX.stage, dir: 'auto', 'aria-label': `Stage ${i + 1}`, 'data-key': `stage-${i}`, 'data-testid': 'studio-stage',
        oninput: (ev) => { draft.stages[i] = ev.target.value; changed(); for (const o of root.querySelectorAll(`.at-stage option[value="${i}"]`)) o.textContent = stageName(i); } });
      input.value = name;
      return h('li', {}, h('span', { class: 'mono dim', 'aria-hidden': 'true' }, String(i + 1)), input,
        icon('↑', `Move stage ${i + 1} up`, () => moveStage(i, -1), { disabled: i === 0 }),
        icon('↓', `Move stage ${i + 1} down`, () => moveStage(i, 1), { disabled: i === n - 1 }),
        icon('×', `Remove stage ${i + 1}`, () => removeStage(i), { disabled: n <= MAX.minStages }));
    })),
    n < MAX.stages ? small('Add a stage', () => { draft.stages.push(''); rebuilt(`stage-${n}`); }, { 'data-testid': 'studio-add-stage' }) : h('p', { class: 'mono dim' }, `${MAX.stages} stages are the most a map shows well.`));
}
const stageName = (i) => draft.stages[i].trim() || `Stage ${i + 1}`;

// ---- the team ---------------------------------------------------------------------------------------
function agentCard(a, i) {
  const n = i + 1;
  const twin = draft.team.findIndex((b) => b.makes === a.makes);
  return h('li', { class: 'agent-card', 'data-testid': 'studio-agent' }, h('div', { role: 'group', 'aria-label': `Agent ${n}` },
    h('div', { class: 'agent-top' },
      h('span', { class: `c-glyph ${glyph(a.makes)}`, 'aria-hidden': 'true' }),
      h('h3', { class: 'mono' }, `Agent ${n}`),
      draft.team.length > 1 ? icon('×', `Remove agent ${n}`, () => { draft.team.splice(i, 1); rebuilt(`name-${Math.min(i, draft.team.length - 1)}`); }) : null),
    field('Name', { value: a.name, max: MAX.member, key: `name-${i}`, placeholder: KINDS[a.makes].plural, testid: 'studio-agent-name', set: (v) => { a.name = v; } }),
    field('Job', { value: a.job, max: MAX.job, rows: 2, key: `job-${i}`, testid: 'studio-agent-job', hint: 'Say in a sentence or two what this agent looks for.', placeholder: 'Look for people who carry the cost without being asked.', set: (v) => { a.job = v; } }),
    h('div', { class: 'agent-row' },
      pick('Adds', Object.entries(KINDS).map(([k, x]) => [k, x.label]), a.makes, (v) => { a.makes = v; rebuilt(`makes-${i}`); }, `makes-${i}`, 'studio-agent-makes'),
      field('Called', { value: draft.names[a.makes] || '', max: MAX.label, key: `label-${i}`, placeholder: usual(a.makes), testid: 'studio-agent-label', set: (v) => {
        draft.names[a.makes] = v;
        draft.team.forEach((b, k) => { const other = k !== i && b.makes === a.makes && root.querySelector(`[data-key="label-${k}"]`); if (other) other.value = v; });
      } }),
      h('div', { class: 'at-stage' }, pick('At stage', draft.stages.map((_, k) => [k, stageName(k)]), a.stage, (v) => { a.stage = Number(v); changed(); }, `at-${i}`, 'studio-agent-stage'))),
    h('p', { class: 'dim agent-hint' }, `${KINDS[a.makes].hint}.${twin !== i ? ` Agent ${twin + 1} adds the same kind, so they share its name.` : ''}`)));
}
function teamPart() {
  const n = draft.team.length;
  return h('section', { class: 'part', 'data-part': 'team' },
    h('h2', {}, 'The team'),
    h('p', { class: 'soft' }, 'Each agent adds one kind of item. Agents at the same stage work at the same time, and later ones build on what is there. The Critic always joins and looks for hidden assumptions.'),
    h('ol', { class: 'agents' }, draft.team.map(agentCard)),
    n < MAX.team ? small('Add an agent', () => { draft.team.push({ name: '', job: '', makes: 'consequence', stage: draft.stages.length - 1 }); rebuilt(`name-${n}`); }, { 'data-testid': 'studio-add-agent' }) : h('p', { class: 'mono dim' }, `${MAX.team} agents are the most in one round.`));
}

// ---- the picture ------------------------------------------------------------------------------------
const glyph = (kind) => ({ context: 'is-square tone-context', premises: 'is-diamond tone-premise' })[KINDS[kind].family] || 'is-circle tone-claim';
const picture = h('div', { class: 'picture', 'data-testid': 'studio-picture', role: 'img' });
const HELIX = (() => { // two strands, front and back
  const path = (phase) => Array.from({ length: 61 }, (_, i) => `${i ? 'L' : 'M'}${(50 + 34 * Math.sin(phase + (i / 60) * Math.PI * 4)).toFixed(1)} ${(i / 60 * 400).toFixed(1)}`).join('');
  return [path(0), path(Math.PI)];
})();
function helix() {
  const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 400');
  svg.setAttribute('preserveAspectRatio', 'none');
  HELIX.forEach((d, i) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); p.setAttribute('class', i ? 'strand is-ground' : 'strand'); svg.append(p); });
  return svg;
}
function renderPicture() {
  const spec = whole(draft);
  picture.setAttribute('aria-label', `The map of this method: ${spec.stages.map((_, i) => { const at = spec.team.filter((a) => a.stage === i); return `${stageName(i)}${at.length ? `, where ${at.map((a) => `${a.name || KINDS[a.makes].plural} adds ${kindName(a.makes)}`).join(' and ')}` : ''}`; }).join('; ')}.`);
  clear(picture).append(helix(), h('ol', {}, spec.stages.map((_, i) => h('li', {},
    h('span', { class: 'mono pic-stage' }, stageName(i)),
    h('span', { class: 'pic-ring' }, i === 0 ? h('span', { class: 'c-glyph is-diamond tone-premise' }) : null),
    h('span', { class: 'pic-items' }, spec.team.filter((a) => a.stage === i).map((a) => h('span', { class: 'pic-item' },
      h('span', { class: `c-glyph ${glyph(a.makes)}` }),
      h('span', { class: 'pic-text' }, h('span', {}, kindName(a.makes)), h('span', { class: 'mono dim' }, a.name || KINDS[a.makes].plural)))))))));
}

// ---- try and share ----------------------------------------------------------------------------------
const gapsBox = h('ul', { class: 'gaps', role: 'alert', 'data-testid': 'studio-gaps' });
function renderGaps() {
  const gaps = studioGaps(draft);
  if (told === 'try' && !question.trim()) gaps.push({ field: 'question', text: 'Type a question to try it on.' });
  const lines = told ? gaps.map((g) => g.text) : [];
  if (lines.join() !== [...gapsBox.children].map((li) => li.textContent).join()) clear(gapsBox).append(...lines.map((x) => h('li', {}, x))); // an alert is read out whenever it is written
  gapsBox.hidden = !told || !gaps.length;
  return gaps;
}
/** Something is missing: say so right above the first field it is about, and go there. */
function goToGap() {
  const [gap] = renderGaps();
  const el = gap && root.querySelector(`[data-key="${{ stages: 'stage-0', team: 'job-0' }[gap.field] || gap.field}"]`);
  (el ? el.closest('.stages, .field') : root.querySelector('.try-row')).before(gapsBox);
  el?.focus();
  return !!gap;
}
function tryIt() {
  told = 'try';
  if (goToGap()) return;
  if (tab.set(ASK, JSON.stringify({ method: STUDIO, studio: cleanStudio(draft), text: question.trim(), send: true }))) location.href = '/';
  else { // cookies and site data blocked: nothing reaches the next page
    gapsBox.hidden = false;
    clear(gapsBox).append(h('li', {}, 'This browser blocks storage for this site, so the method cannot reach the map. Allow site data and try again.'));
  }
}
async function copyLink(button) {
  told = 'link';
  if (goToGap()) return;
  told = null;
  const link = `${location.origin}/studio/#${await packMethod(draft)}`;
  const done = await navigator.clipboard.writeText(link).then(() => true, () => false);
  linkBox.hidden = done;
  linkBox.value = link;
  if (!done) { linkBox.focus(); linkBox.select(); }
  button.textContent = done ? 'Link copied' : 'Copy the link below';
  say(button.textContent);
  setTimeout(() => { button.textContent = 'Copy a link to this method'; }, 2500);
}
const linkBox = h('input', { type: 'text', readonly: true, hidden: true, 'aria-label': 'Link to this method', class: 'link-box' });

function tryPart() {
  const examples = draft.examples.map((x) => x.trim()).filter(Boolean);
  const input = h('textarea', { rows: 2, maxlength: 600, dir: 'auto', placeholder: draft.opening || 'Your question', 'data-key': 'question', 'data-testid': 'studio-question',
    oninput: (ev) => { question = ev.target.value; grow(ev.target); if (told) renderGaps(); },
    onkeydown: (ev) => { if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing && ev.keyCode !== 229) { ev.preventDefault(); tryIt(); } } });
  input.value = question;
  return h('section', { class: 'try', 'aria-label': 'Try it' },
    h('label', { class: 'field' }, h('span', { class: 'field-name' }, 'Try it on a question'), input),
    examples.length ? h('div', { class: 'try-examples' }, examples.map((x) => h('button', { type: 'button', class: 'link', onclick: () => { question = x; input.value = x; grow(input); if (told) renderGaps(); input.focus(); } }, x))) : null,
    gapsBox,
    h('div', { class: 'try-row' },
      h('button', { type: 'button', class: 'btn-primary', 'data-testid': 'studio-try', onclick: tryIt }, 'Try it'),
      h('button', { type: 'button', class: 'btn-text', 'data-testid': 'studio-link', onclick: (ev) => copyLink(ev.target) }, 'Copy a link to this method')),
    linkBox, keptNote);
}

// ---- the two screens --------------------------------------------------------------------------------
function ownMethods() {
  const list = listMethods();
  if (!list.length) return null;
  return h('section', { class: 'part', 'data-testid': 'studio-own' },
    h('h2', {}, 'Your methods'),
    h('ul', { class: 'own' }, list.map((m) => {
      const name = String(m.draft.name || '').trim() || 'Without a name';
      if (deleting === m.id) return h('li', {}, h('span', { class: 'kept-ask' }, `Delete “${name}” for good?`),
        small('Delete', () => { removeMethod(m.id); deleting = null; render(); root.querySelector('.own button, .start-card')?.focus(); }, { class: 'btn-small is-danger', 'data-key': 'delete-yes' }),
        small('Keep', () => { deleting = null; render(); root.querySelector(`[data-key="own-${m.id}"]`)?.focus(); }));
      return h('li', {}, h('button', { type: 'button', class: 'own-open', 'data-key': `own-${m.id}`, 'data-testid': 'studio-own-open', onclick: () => edit(m) }, h('span', { dir: 'auto' }, name), cleanStudio(m.draft) ? null : h('span', { class: 'mono dim' }, 'not finished')),
        icon('×', `Delete “${name}”`, () => { deleting = m.id; render(); root.querySelector('[data-key=delete-yes]')?.focus(); }));
    })));
}
function startScreen() {
  const card = (t, title, text, onclick) => h('button', { type: 'button', class: 'start-card', 'data-testid': 'studio-start', onclick },
    h('span', { class: 'start-name' }, title), h('span', { class: 'soft' }, text), t ? h('span', { class: 'mono dim' }, t.stages.join(' → ')) : null);
  return h('div', { class: 'studio-start' },
    h('h1', { tabindex: '-1' }, 'Make your own method'),
    h('p', { class: 'lead soft' }, 'A method is a way of thinking a question through: its stages, and a team of AI agents who each add one kind of item to the map. Describe both in plain words, then try it.'),
    ownMethods(),
    h('section', { class: 'part' }, h('h2', {}, 'Start from'),
      h('div', { class: 'start-cards' }, TEMPLATES.map((t) => card(t, t.name, t.about, () => begin(t))), card(null, 'An empty method', 'Name every stage and every agent yourself.', () => begin(blankStudio())))));
}
function editor() {
  renderKept();
  return h('div', { class: 'studio-edit' },
    h('div', { class: 'studio-form' },
      h('button', { type: 'button', class: 'link mono', 'data-key': 'all', 'data-testid': 'studio-all', onclick: () => { id = draft = null; note = ''; render(); scrollTo(0, 0); root.querySelector('h1').focus({ preventScroll: true }); } }, '← All methods'),
      h('h1', { class: 'sr-only', tabindex: '-1' }, 'Edit the method'),
      h('section', { class: 'part', 'data-part': 'name' },
        field('Name of the method', { value: draft.name, max: MAX.name, key: 'name', testid: 'studio-name', placeholder: 'Retrospective', set: (v) => { draft.name = v; } }),
        field('What it is for', { value: draft.about, max: MAX.about, rows: 1, key: 'about', placeholder: 'Look back on a project and agree what to change.', set: (v) => { draft.about = v; } }),
        field('How its questions begin', { value: draft.opening, max: MAX.opening, key: 'opening', placeholder: 'How did … go?', hint: 'Stands in the empty field where the question goes.', set: (v) => { draft.opening = v; const q = root.querySelector('[data-key=question]'); if (q) q.placeholder = v || 'Your question'; } })),
      stagesPart(), teamPart(),
      h('section', { class: 'part', 'data-part': 'examples' }, h('h2', {}, 'Example questions'),
        h('p', { class: 'soft' }, 'Up to three, for people who open the method for the first time.'),
        Array.from({ length: MAX.examples }, (_, i) => field(`Example ${i + 1}`, { value: draft.examples[i] || '', max: MAX.example, key: `example-${i}`, set: (v) => { while (draft.examples.length < i) draft.examples.push(''); draft.examples[i] = v; } })))),
    h('aside', { class: 'studio-side', 'aria-label': 'The map and a try' }, picture, tryPart()));
}
function render() {
  clear(root).append(...[note && h('p', { class: 'studio-note', role: 'status', 'data-testid': 'studio-note' }, note), draft ? editor() : startScreen()].filter(Boolean));
  linkBox.hidden = true;
  if (draft) { renderPicture(); renderGaps(); }
}

// ---- start ------------------------------------------------------------------------------------------
async function start() {
  const link = /^#s\d+=/.test(location.hash) ? location.hash.slice(1) : null;
  let from = null;
  try { from = JSON.parse(tab.get(OPEN)); } catch { /* not ours */ }
  tab.remove(OPEN);
  if (link) {
    history.replaceState(null, '', location.pathname);
    const spec = await unpackMethod(link);
    if (!spec) note = 'This link is incomplete. Ask for it again, or start with a method below.';
    else from = { spec, shared: true };
  }
  const spec = from && cleanStudio(from.spec);
  if (!spec) return render();
  const own = findMethod(spec);
  if (own) return edit(listMethods().find((m) => m.id === own));
  if (from.shared) note = 'Somebody shared this method with you. This is your own copy: change what you like.';
  else note = 'This is the method as this map has it. What you change is kept as a method of its own.';
  begin(spec);
  if (from.shared) { kept = saveMethod(id, draft, true); renderKept(); } // from a map it is kept from the first change on
}
/** Another tab changed the methods, or Back brought this page back as it was: what is kept counts. */
function catchUp() {
  if (!draft) { if (!deleting) keepFocus(root, render); return; }
  const now = kept === false ? null : listMethods().find((m) => m.id === id);
  if (!now || JSON.stringify(whole(now.draft)) === JSON.stringify(whole(draft))) return;
  draft = whole(now.draft);
  keepFocus(root, render);
}
window.addEventListener('storage', (ev) => { if (ev.key === 'ft-methods') catchUp(); });
window.addEventListener('pageshow', (ev) => { if (ev.persisted) catchUp(); });
window.addEventListener('hashchange', () => { if (/^#s\d+=/.test(location.hash)) location.reload(); });
start();
