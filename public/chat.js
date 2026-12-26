// The conversation column: idea, agent lines, participant and orchestrator messages, round
// summaries, chips for the selection and the composer. Rows are keyed by message id and only
// rebuilt when their content changes, so focus and scroll survive streaming updates.
import { AGENTS, VERB_LABEL, familyOf } from '/shared/protocol.js';
import { METHODS, methodOf, agentOf } from '/shared/methods/index.js';
import { STUDIO } from '/shared/methods/studio.js';
import { guessMethod } from '/shared/questions.js';
import { h, clear, keepFocus, typeLabel, truncate } from './ui/dom.js';
import { EFFECT, KEPT, claimInQuestion, offerLabel } from './ui/offers.js';
import { listMaps, removeMap } from './saved.js';
import { session as tab } from './ui/storage.js';

const NEAR_BOTTOM = 48;
const MAX_TEXT = 600;     // as the composer's maxlength
const COUNT_FROM = 500;   // from here on, say how much room is left
const KEPT_MAPS_SHOWN = 5;
const SVG_NS = 'http://www.w3.org/2000/svg';
const METHOD_ICONS = {
  futures: 'M8 14a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM10.4 5.6l-1.4 3.4-3.4 1.4 1.4-3.4 3.4-1.4z',
  decision: 'M8 2.5v11M4.5 13.5h7M3 5.5h10M3 5.5l-1.5 3.5h3L3 5.5zM13 5.5l-1.5 3.5h3L13 5.5z',
  research: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.5 10.5L14 14',
  studio: 'M8 3v10M3 8h10',
};

const TO_STUDIO = 'to-studio'; // the last entry of the method menu
/** The welcome of a method made in the Studio. */
const ownCopy = ({ name, about, stages, team, examples }) => ({
  headline: name,
  sub: `${about ? `${about.replace(/[.!?…]?$/, (end) => end || '.')} ` : ''}${team.map((a) => a.name).join(', ').replace(/, ([^,]+)$/, ' and $1')} ${team.length > 1 ? 'work' : 'works'} from “${stages[0]}” to “${stages.at(-1)}”.`,
  examples,
});

const WELCOME_COPY = {
  futures: {
    headline: 'Turn one question into a map of possible futures.',
    sub: 'Several AI agents sketch what could follow from it, and what each step takes for granted. Click whatever you doubt and change it.',
    examples: [
      'What if every neighbourhood had a library of things by 2040?',
      'What if remote work cut city office space in half by 2035?',
      'What if repair cafés became mandatory in every retail district?',
    ],
  },
  decision: {
    headline: 'Compare options, surface risks, and decide clearly.',
    sub: 'Several AI agents lay out options, what each would lead to and how it could fail. Click whatever you doubt and change it.',
    examples: [
      'Should we build our own billing system or adopt a managed platform?',
      'Keep a small co-located team or hire remotely across time zones?',
      'Launch the freemium tier now or stay paid-only for another year?',
    ],
  },
  research: {
    headline: 'Test competing hypotheses against evidence.',
    sub: 'Several AI agents propose explanations, what speaks for and against each, and quick ways to check. Click whatever you doubt and change it.',
    examples: [
      'Does a four-day workweek improve retention without lowering output?',
      'Why do urban bike-share programs stall after their first year?',
      'Are open-plan offices hurting deep work more than helping collaboration?',
    ],
  },
};

function svgIcon(d, size = 13) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.4');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

/**
 * @param {HTMLElement} root  the .chat section
 * @param {object} o  { store, keepsMaps() -> does this browser keep the maps, narrow: MediaQueryList (one pane
 *                      at a time), onSend(text), onAction(msg, action), onOpenCompare(branch),
 *                      onFocusMessage(id|null), onShowOnMap(id), onShowMap(), onSelectItem(id), onSettings(patch),
 *                      onNewMap({ method, studio? }): the same question on a new map, onStudio(spec?): to the Studio,
 *                      ownMethods() -> the visitor's own, { id, spec }[], onStartTour() }
 */
export function createChat(root, o) {
  const { store } = o;
  const scroller = root.querySelector('.chat-scroll');
  const list = root.querySelector('.messages');
  const ideaBox = root.querySelector('.idea');
  const ideaText = root.querySelector('.idea-text');
  const welcomeBox = root.querySelector('.welcome');
  const newBelow = root.querySelector('.new-below');
  const chips = root.querySelector('.chips');
  const form = root.querySelector('.composer');
  const input = form.querySelector('textarea');
  const agentsLine = root.querySelector('.agents-line');
  const countLeft = root.querySelector('.count-left');
  const live = document.querySelector('[data-testid=live]');
  const horizonSel = root.querySelector('select[name="horizon"]');
  const horizonWrap = root.querySelector('.horizon-wrap');
  const methodPicker = root.querySelector('.method-picker');
  const methodSelect = root.querySelector('.method-select');
  const methodOffer = root.querySelector('.method-offer');
  const methodNote = root.querySelector('.method-note');
  const whereNote = root.querySelector('.where-note');

  const rows = new Map();        // message id -> { el, sig }
  const expanded = new Set();    // agent message ids opened by the reader
  const openLinks = new Set();   // agent message ids whose Links section is expanded
  const usedActions = new Set(); // `${msgId}:${index}` buttons already pressed
  let ideaMsgId = null;
  let stick = true;              // reader is at the bottom: follow new lines
  let lastTop = 0;               // scroll position last seen: only moving up leaves the bottom
  let shortest = Infinity;       // furthest the list could scroll at its shortest since then
  let hoverMsg = null;           // message under the pointer or keyboard focus: its thread stands out
  let hoverTarget = null;        // the item a button under the pointer works on: only its thread then
  let scrollRaf = 0;

  function cancelAutoScroll() {
    if (scrollRaf) { cancelAnimationFrame(scrollRaf); scrollRaf = 0; }
  }

  function scheduleAutoScroll() {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      if (!stick) return;
      // Before the first question there is nothing to follow: show the welcome from its top.
      scroller.scrollTop = store.state.messages.length ? scroller.scrollHeight : 0;
    });
  }

  // ---- composer & setup ------------------------------------------------------------------------
  let guessed = null;            // method read from the first word, until the question is sent
  let methodChosen = false;      // by hand, or with a question brought along: then nothing is guessed
  let nudge = null;              // a word to someone who pressed Send too early, for a few seconds
  let nudgeTimer = 0;

  function setText(text) {
    input.value = text;
    onTyped();
  }

  function onTyped() {
    // One line at rest, up to about five while writing (max-height), then it scrolls.
    input.style.height = 'auto';
    input.style.height = `${input.scrollHeight}px`;
    if (stick && hasContent()) scheduleAutoScroll();
    const n = input.value.length;
    form.classList.toggle('has-text', !!input.value.trim());
    countLeft.textContent = n >= COUNT_FROM ? `${MAX_TEXT - n} left` : '';
    if (nudge && n) { nudge = null; renderAgents(); }
    const opening = document.documentElement.classList.contains('opening'); // a kept map has its method
    const guess = methodChosen || opening || hasContent() || store.state.settings.method !== methodList[0].id ? null : guessMethod(input.value);
    if (guess === guessed) return;
    guessed = guess;
    renderMethod();
    if (guessed) announce(methodNote.firstChild.textContent);
  }

  input.addEventListener('input', onTyped);
  input.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing || ev.keyCode === 229) return; // 229: Safari, for the Enter that ends a composition
    ev.preventDefault();
    form.requestSubmit();
  });
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const text = input.value.trim();
    if (!text) {
      nudge = hasContent() ? 'Type a question first.' : 'Type a question first, or pick an example.';
      clearTimeout(nudgeTimer);
      nudgeTimer = setTimeout(() => { nudge = null; renderAgents(); }, 5000);
      renderAgents();
      announce(nudge);
      input.focus();
      return;
    }
    onTyped(); // the map may have opened since this was typed
    if (guessed) o.onSettings({ method: guessed });
    setText('');
    stick = true;
    o.onSend(text);
    requestAnimationFrame(() => list.lastElementChild?.scrollIntoView({ block: 'nearest' })); // where the page scrolls and not the list
  });

  const hasContent = () => store.state.nodes.size > 0 || store.state.messages.length > 0 || !!store.state.pendingIdea;
  const methodList = Object.values(METHODS);
  const tabIds = () => [...methodPicker.querySelectorAll('[data-method]:not([hidden])')].map((b) => b.dataset.method);
  if (methodPicker) {
    for (const m of methodList) {
      methodPicker.append(h('button', {
        type: 'button', role: 'radio', 'data-method': m.id, 'data-testid': `method-${m.id}`,
        title: m.tagline, 'aria-checked': 'false', tabindex: '-1',
      }, METHOD_ICONS[m.id] ? svgIcon(METHOD_ICONS[m.id], 13) : null, h('span', {}, m.name)));
    }
    // Methods made in the Studio share one tab. Before there is any, a link to the Studio stands there.
    methodPicker.append(h('button', { type: 'button', role: 'radio', 'data-method': STUDIO, 'data-testid': 'method-studio', title: 'A method you made yourself', 'aria-checked': 'false', tabindex: '-1', hidden: !o.ownMethods().length }, svgIcon(METHOD_ICONS.studio, 13), h('span', {}, 'Your own')));
    methodPicker.after(h('a', { class: 'link make-own', href: '/studio/', 'data-testid': 'make-own' }, 'Make your own method'));
    methodPicker.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-method]');
      if (b) chooseMethod(b.dataset.method);
    });
    methodPicker.addEventListener('keydown', (ev) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(ev.key)) return;
      const ids = tabIds();
      const i = Math.max(0, ids.indexOf(guessed || store.state.settings.method));
      const next = ids[(i + (ev.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length];
      chooseMethod(next);
      queueMicrotask(() => methodPicker.querySelector(`[data-method="${next}"]`)?.focus());
    });
  }
  if (methodSelect) {
    methodSelect.addEventListener('change', () => {
      const wanted = methodSelect.value, spec = methodOf(store.state.settings).spec;
      if (wanted === TO_STUDIO) { fillMethodSelect(); offer(spec ? 'Open the Studio to change this method? This map keeps it as it is.' : `Open the Studio to make a method of your own? This map stays a ${methodOf(store.state.settings).name} map.`, 'Open the Studio', () => o.onStudio(spec)); return; }
      const own = o.ownMethods().find((x) => x.id === wanted);
      if (!hasContent()) { chooseMethod(own ? STUDIO : wanted, own); return; }
      fillMethodSelect();
      offerNewMap(own ? { method: STUDIO, studio: own.spec } : { method: wanted });
    });
  }

  /** The method of this map, the others, the visitor's own, and the way to the Studio. */
  function fillMethodSelect() {
    if (!methodSelect) return;
    const { spec } = methodOf(store.state.settings), same = JSON.stringify(spec);
    const own = o.ownMethods().filter((x) => JSON.stringify(x.spec) !== same);
    clear(methodSelect).append(
      ...(spec ? [h('option', { value: STUDIO }, spec.name)] : []),
      ...methodList.map((m) => h('option', { value: m.id }, m.name)),
      ...own.map((x) => h('option', { value: x.id }, x.spec.name)),
      h('option', { value: TO_STUDIO }, spec ? 'Change this method…' : 'Make your own…'));
    methodSelect.value = methodOf(store.state.settings).id;
    methodSelect.classList.toggle('is-own', !!spec);
    methodSelect.title = spec ? spec.name : ''; // it may be too long for the menu
  }

  const ownKey = () => `ft-own:${store.state.session}`; // which of the visitor's own methods this tab chose for this map
  /** @param {{ id: string, spec: object }} [own]  with 'studio': which of the visitor's own methods, else the last one worked on */
  function chooseMethod(id, own) {
    methodChosen = true;
    guessed = null;
    if (id === STUDIO) own ??= methodOf(store.state.settings).spec ? null : o.ownMethods()[0];
    if (own) { tab.set(ownKey(), own.id); o.onSettings({ method: id, studio: own.spec }); }
    else if (id !== store.state.settings.method) o.onSettings({ method: id });
    else renderMethod();
  }

  /** Back from the Studio, and nothing asked yet: the method as it is now, not as it was when it was chosen. */
  function followStudio() {
    if (hasContent()) return;
    const { spec } = methodOf(store.state.settings), now = o.ownMethods().find((x) => x.id === tab.get(ownKey()));
    if (spec && now && JSON.stringify(now.spec) !== JSON.stringify(spec)) chooseMethod(STUDIO, now);
    else renderMethod();
  }

  /** The items of a map belong to its method, so another method means another map. */
  function offerNewMap(pick) {
    offer(`This map stays a ${methodOf(store.state.settings).name} map. Start a new ${methodOf({ method: pick.method, studio: pick.studio }).name} map of the same question?`, 'Start a new map', () => o.onNewMap(pick));
  }
  /** Leaving the map takes a press of its own: with the arrow keys the menu changes at every step. */
  function offer(text, label, go) {
    const close = () => { methodOffer.hidden = true; clear(methodOffer); methodSelect.focus(); };
    const start = h('button', { type: 'button', class: 'btn-primary', 'data-testid': 'method-offer-start', onclick: go }, label);
    clear(methodOffer).append(
      h('p', {}, text),
      start,
      h('button', { type: 'button', class: 'btn-text', onclick: close }, 'Stay here'));
    methodOffer.onkeydown = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); close(); } };
    methodOffer.hidden = false;
    start.focus();
  }

  for (const y of [2030, 2035, 2040, 2045, 2050, 2060]) horizonSel.append(h('option', { value: y }, String(y)));
  horizonSel.addEventListener('change', () => o.onSettings({ horizon: Number(horizonSel.value) }));

  // ---- scroll: never yank a reader who scrolled up --------------------------------------------
  scroller.addEventListener('scroll', () => {
    const top = scroller.scrollTop, dist = scroller.scrollHeight - top - scroller.clientHeight;
    // Lines that arrive between our own scroll and this event also open a distance to the bottom, and
    // a line that shrinks makes the browser move up. Only a reader who moved up stops the following.
    if (dist < NEAR_BOTTOM) stick = true;
    else if (top < lastTop - 1 && top < shortest - 1) stick = false;
    lastTop = top;
    shortest = Infinity;
    if (!stick) cancelAutoScroll();
    else newBelow.hidden = true;
  }, { passive: true });
  new ResizeObserver(() => { if (stick && hasContent()) scheduleAutoScroll(); }).observe(scroller); // turned, or the keyboard came
  new ResizeObserver(() => root.style.setProperty('--field', `${form.offsetHeight}px`)).observe(form);
  newBelow.addEventListener('click', (ev) => {
    stick = true;
    newBelow.hidden = true;
    if (!ev.detail) input.focus(); // pressed with a key: the button is gone, the field comes next
    cancelAutoScroll();
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });

  // ---- pointing at a line shows its thread ------------------------------------------------------
  const lineOf = (ev) => ev.target.closest?.('[data-msg]')?.dataset.msg || null;
  const pointAt = (ev) => { hoverMsg = lineOf(ev); hoverTarget = ev.target.closest?.('[data-target]')?.dataset.target || null; };
  const pointAway = () => { hoverMsg = null; hoverTarget = null; };
  list.addEventListener('pointerover', (ev) => { if (ev.pointerType !== 'touch') pointAt(ev); });
  list.addEventListener('pointerleave', pointAway);
  list.addEventListener('focusin', (ev) => { if (ev.target.matches?.(':focus-visible')) pointAt(ev); });
  list.addEventListener('focusout', pointAway);

  // ---- live region: one announcement every few seconds, with all that came in meanwhile --------
  let liveQueue = [];
  let liveTimer = 0;
  function announce(text, { now = false } = {}) {
    liveQueue.push(text);
    if (now) { clearTimeout(liveTimer); liveTimer = 0; }
    if (!liveTimer) speakQueue();
  }
  function speakQueue() {
    const texts = liveQueue;
    liveQueue = [];
    if (!texts.length) return;
    live.textContent = texts.join(' ');
    liveTimer = setTimeout(() => { liveTimer = 0; speakQueue(); }, 4000);
  }

  /** Read each line out once, when it is complete. Lines that were there when the map opened are no news. */
  const spoken = new Set();
  function speakNew(opened) {
    for (const m of store.state.messages) {
      if (spoken.has(m.id) || m.state === 'streaming' || m._local) continue;
      spoken.add(m.id);
      const text = opened ? null : spokenText(m);
      if (text) announce(text, { now: m.state === 'error' });
    }
  }
  function spokenText(m) {
    const n = itemCount(m);
    if (m.role === 'round' || m.state === 'cancelled' || (m.role === 'person' && isMine(m))) return null;
    if (m.role === 'orchestrator') return `${orchestratorLabel(m)}: ${m.text}`;
    if (m.role === 'agent') return `${agentName(m)}: ${n ? `${n} ${n === 1 ? 'item' : 'items'} added.` : m.text}`;
    return m.role === 'person' ? `${m.author?.name || 'Participant'}: ${m.text}` : m.text;
  }

  // ---- rendering --------------------------------------------------------------------------------
  function render(changes, opts = {}) {
    const s = store.state;
    const any = (...kinds) => !changes || kinds.some((k) => changes.has(k));
    if (any('settings', 'session')) renderSettings(s.settings);
    if (any('selection', 'graph', 'settings')) { renderChips(); renderPlaceholder(); }
    if (any('agents', 'rounds', 'messages', 'graph', 'branches', 'settings')) renderAgents();
    if (any('messages', 'graph', 'focus', 'settings', 'rounds', 'branches')) renderMessages(opts);
    if (any('messages')) speakNew(!changes || changes.has('session'));
  }

  function renderWelcome(st) {
    if (!welcomeBox) return;
    const m = methodOf(st);
    const copy = m.spec ? ownCopy(m.spec) : WELCOME_COPY[m.id];
    clear(welcomeBox);
    welcomeBox.append(
      h('h1', { class: 'welcome-title' }, copy.headline),
      h('p', { class: 'welcome-sub' }, copy.sub),
      h('div', { class: 'welcome-meta' },
        m.spec ? h('button', { type: 'button', class: 'btn-small', 'data-testid': 'welcome-studio', onclick: () => o.onStudio(m.spec) }, 'Change this method')
          : o.hasExamples() ? h('button', { type: 'button', class: 'btn-small', 'data-testid': 'welcome-example', onclick: () => o.onExample(m.id) }, 'See an example map') : null,
        h('button', { type: 'button', class: 'btn-small', 'data-testid': 'welcome-tour', onclick: () => o.onStartTour() }, 'Take a quick tour')),
      keptMaps() || '',
      copy.examples.length ? h('div', { class: 'welcome-starters', role: 'group', 'aria-label': 'Example prompts' },
        copy.examples.map((ex) => h('button', {
          type: 'button',
          class: 'starter-btn',
          'data-testid': 'starter-prompt',
          onclick: () => { stick = true; o.onSend(ex); scroller.focus({ preventScroll: true }); },
        }, h('span', { class: 'starter-text' }, ex), h('span', { class: 'starter-arrow', 'aria-hidden': 'true' }, '→')))) : '');
  }

  /** The maps this browser keeps: without this list "New" would be a way out with no way back. */
  let deleting = null; // id of the map whose Delete waits for a second press
  let showAll = false;
  function keptMaps() {
    const all = o.keepsMaps() ? listMaps() : [], maps = showAll ? all : all.slice(0, KEPT_MAPS_SHOWN);
    if (!maps.length) return null;
    const again = (id, focus) => { deleting = id; const old = welcomeBox.querySelector('.kept'); old.replaceWith(keptMaps() || ''); welcomeBox.querySelector(focus)?.focus(); };
    const when = (at) => (at ? new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');
    return h('section', { class: 'kept', 'data-testid': 'kept-maps', 'aria-label': 'Your maps in this browser' },
      h('h2', { class: 'mono dim' }, 'Your maps in this browser'),
      h('ul', {}, maps.map((m) => (m.id === deleting
        ? h('li', { class: 'kept-map' }, h('span', { class: 'kept-ask' }, 'Delete this map for good?'),
          h('button', { type: 'button', class: 'btn-small is-danger', 'data-testid': 'kept-delete-yes', onclick: () => { removeMap(m.id); again(null, '.kept a, .starter-btn'); } }, 'Delete'),
          h('button', { type: 'button', class: 'btn-small', onclick: () => again(null, `.kept [data-id="${m.id}"]`) }, 'Keep'))
        : h('li', { class: 'kept-map' },
          h('a', { href: `/?s=${encodeURIComponent(m.id)}`, title: m.question, dir: 'auto', 'data-testid': 'kept-map' }, m.question),
          h('span', { class: 'mono dim' }, when(m.at)),
          h('button', { type: 'button', class: 'kept-x', 'data-id': m.id, title: 'Delete', 'aria-label': `Delete the map “${truncate(m.question, 60)}”`, onclick: () => again(m.id, '[data-testid=kept-delete-yes]') }, '×'))))),
      all.length > maps.length ? h('button', { type: 'button', class: 'btn-small', 'data-testid': 'kept-all', onclick: () => { showAll = true; again(null, `.kept li:nth-child(${KEPT_MAPS_SHOWN + 1}) a`); } }, `Show all ${all.length} maps`) : null);
  }

  function renderSettings(st) {
    horizonSel.value = String(st.horizon);
    fillMethodSelect();
    if (store.state.session) whereNote.textContent = `Your question goes to an AI service. The map stays ${o.keepsMaps() ? 'in this browser' : 'on this server'}. AI drafts can be wrong: question them.`;
    renderMethod();
    renderWelcome(st);
  }

  /** The tabs, and under them what the picked method is for. A guess shows here first: nothing is sent yet. */
  function renderMethod() {
    const m = guessed ? METHODS[guessed] : methodOf(store.state.settings);
    horizonWrap.hidden = m.axis.kind !== 'time';
    const none = !m.spec && !o.ownMethods().length;
    methodPicker.querySelector(`[data-method=${STUDIO}]`).hidden = none;
    methodPicker.nextElementSibling.hidden = !none; // the way to the first one
    for (const b of methodPicker.querySelectorAll('[data-method]')) {
      const on = b.dataset.method === m.id;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    if (m.spec) {
      const all = o.ownMethods(), same = JSON.stringify(m.spec), at = all.findIndex((x) => JSON.stringify(x.spec) === same);
      const which = h('select', { 'aria-label': 'Which of your methods', 'data-testid': 'own-select', 'data-key': 'own-select', onchange: (ev) => chooseMethod(STUDIO, all[Number(ev.target.value)]) }, all.map((x, i) => h('option', { value: i }, x.spec.name)));
      which.value = String(at);
      keepFocus(methodNote, () => clear(methodNote).append(all.length > 1 && at >= 0 ? which : `${m.name}. `, ' ', h('a', { class: 'link', href: '/studio/', 'data-key': 'to-studio', 'data-testid': 'to-studio' }, 'Open the Studio')));
      return;
    }
    if (!guessed) { methodNote.textContent = m.tagline; return; }
    const back = methodOf(store.state.settings);
    const word = input.value.match(/\p{L}+/u)[0];
    clear(methodNote).append(`Set to ${m.name} because of “${word}”. `, h('button', { type: 'button', class: 'link', 'data-testid': 'method-undo', onclick: () => { chooseMethod(back.id); input.focus(); } }, `Use ${back.name}`));
  }

  function renderPlaceholder() {
    const { selection } = store.state;
    const one = selection.length === 1 ? store.kindOf(selection[0]) : null;
    input.placeholder = one === 'edge' ? 'Say what you doubt about it'
      : one ? 'Say something about it'
        : selection.length ? 'Say something about them'
          : hasContent() ? 'Ask a follow-up question' : methodOf(store.state.settings).seedPrompt;
  }

  /** One line on what is going on; while nothing is, whose turn it is. */
  function renderAgents() {
    const { text, busy } = nudge ? { text: nudge } : status();
    agentsLine.classList.toggle('is-busy', !!busy);
    agentsLine.textContent = text;
  }

  function status() {
    const s = store.state;
    if (s.settings.paused) return { text: 'Paused' };
    const busy = Object.values(s.agents).filter((a) => a.state === 'thinking' || a.state === 'writing');
    if (busy.length) return { busy, text: busy.map((a) => `${agentOf(a.agent, s.settings)?.name || AGENTS[a.agent]?.name || a.agent} ${a.state}`).join(' · ') };
    const round = openRound();
    if (round) return { busy: true, text: round.state === 'closing' ? 'Summing up' : 'Working on it' };
    if (s.messages.some((m) => m._local)) return { busy: true, text: 'Sending your message' };
    if (!hasContent()) return { text: '' };
    const last = s.messages.findLast((m) => offers(m).length);
    if (!last) return { text: 'Your turn. Ask the next question.' };
    const { kind } = last.actions[0];
    if (kind === 'keep' && !keptOf(last)) return { text: 'Your turn. Choose which version to keep.' };
    return { text: kind === 'ask' ? 'No answer came. You can ask again.' : 'Your turn. Pick a question or ask one.' };
  }

  /** The newest round while the agents are still at it, else null. */
  function openRound() {
    const s = store.state;
    if (s.settings.paused) return null;
    let r = null;
    for (const x of s.rounds.values()) if (!r || x.round > r.round) r = x;
    if (!r || (r.state !== 'started' && r.state !== 'closing')) return null;
    return s.messages.some((m) => m.round === r.round && m.task === 'orchestrator:summary') ? null : r;
  }

  function renderChips() {
    clear(chips);
    const st = store.state.settings;
    for (const id of store.state.selection) {
      const it = store.item(id);
      if (!it) continue;
      const hot = it.status === 'contested';
      const name = it.from ? `link: ${VERB_LABEL[it.verb] || it.verb}` : typeLabel(it.type, st);
      chips.append(h('li', { class: `chip${hot ? ' hot' : ''}`, 'data-testid': 'chip', title: store.label(id) },
        h('span', { class: 't' }, `${name} · `, h('bdi', {}, truncate(it.from ? store.label(id) : it.text, 48))),
        h('button', { type: 'button', 'aria-label': `Remove ${truncate(store.label(id), 40)} from the next message`,
          onclick: () => store.setSelection(store.state.selection.filter((x) => x !== id)) }, '×')));
    }
    if (stick && hasContent()) scheduleAutoScroll();
  }

  function renderMessages({ preserveScroll = false } = {}) {
    const s = store.state;
    const heightBefore = scroller.scrollHeight;
    // The composer grew or shrank since the last scroll: that moves the list too, not only a reader.
    shortest = Math.min(shortest, heightBefore - scroller.clientHeight);
    const scrollerRect = scroller.getBoundingClientRect();
    const anchorTop = scrollerRect.top;
    const bottom = scrollerRect.bottom;
    const anchorAdjust = !stick && !preserveScroll && scroller.scrollTop > 0;
    let scrollDelta = 0;

    // The first person message is the idea, shown large at the top.
    const ideaMsg = s.messages.find((m) => m.role === 'person');
    ideaMsgId = ideaMsg?.id || null;
    const idea = ideaMsg?.text || s.nodes.get('idea')?.text || s.pendingIdea?.text;
    ideaBox.hidden = !idea;
    if (idea && ideaText.textContent !== idea) { ideaText.textContent = idea; ideaText.classList.toggle('is-long', idea.length > 160); }
    ideaBox.dataset.msg = ideaMsgId || '';

    const seen = new Set();
    let prev = null;
    let added = 0;
    let changedBelow = false;
    // The server also sends each round summary as an orchestrator line: skip our synthetic copy.
    const said = new Set(s.messages.filter((m) => m.role === 'orchestrator').map((m) => m.text));
    for (const m of s.messages) {
      if (m.id === ideaMsgId) continue;
      if (m.role === 'round' && said.has(m.text)) continue;
      seen.add(m.id);
      const sig = signature(m);
      let row = rows.get(m.id);
      if (!row) {
        row = { el: null, sig: null, fresh: true };
        rows.set(m.id, row);
        added++;
      }
      if (row.sig !== sig) {
        const el = build(m);
        // Only a row's first appearance animates; rebuilds while streaming must not flicker.
        if (row.fresh) { el.classList.add('enter'); row.fresh = false; }
        if (row.el) {
          let beforeH = 0;
          let wasAbove = false;
          if (!stick) {
            const rr = row.el.getBoundingClientRect();
            if (rr.top > bottom) changedBelow = true;
            if (anchorAdjust && rr.bottom <= anchorTop + 1) { beforeH = rr.height; wasAbove = true; }
          }
          const held = row.el.contains(document.activeElement) ? document.activeElement.dataset.key : null;
          row.el.replaceWith(el);
          // Someone who works with the keyboard stays on the same button of the new row.
          if (held) (el.querySelector(`[data-key="${CSS.escape(held)}"]`) || el.querySelector('button'))?.focus({ preventScroll: true });
          if (wasAbove) scrollDelta += el.getBoundingClientRect().height - beforeH;
        }
        row.el = el; row.sig = sig;
      }
      // keep DOM order = message order
      const want = prev ? prev.nextSibling : list.firstChild;
      if (want !== row.el) list.insertBefore(row.el, want);
      prev = row.el;
    }
    for (const [id, row] of rows) if (!seen.has(id)) {
      if (anchorAdjust) {
        const rr = row.el.getBoundingClientRect();
        if (rr.bottom <= anchorTop + 1) scrollDelta -= rr.height;
      }
      row.el.remove();
      rows.delete(id);
    }

    shortest = Math.min(shortest, scroller.scrollHeight - scroller.clientHeight);
    if (preserveScroll) return;
    if (scrollDelta) scroller.scrollTop = Math.max(0, scroller.scrollTop + scrollDelta);
    if (stick) scheduleAutoScroll();
    else if (added || changedBelow || scroller.scrollHeight > heightBefore + 4) newBelow.hidden = false; // something new below the reader
  }

  function signature(m) {
    const contribs = (m.contributions || []).map((id) => { const it = store.item(id); return it ? `${id}:${it.status}:${it.version}` : id; });
    const sel = (m.selection || []).map((id) => { const it = store.item(id); return it ? `${it.status}:${it.objections?.length}` : ''; });
    const acts = offers(m);
    return JSON.stringify([m.text, m.state, m.role, contribs, sel, acts, acts.length ? [m.id === latestOffer(), keptOf(m)] : null, m._local,
      store.state.you?.id, store.state.settings.method, expanded.has(m.id), openLinks.has(m.id), store.state.focusMessage === m.id,
      m.id === firstSummary() ? [o.narrow.matches, store.liveGraph().nodes.length] : null,
      [...usedActions].filter((k) => k.startsWith(m.id + ':'))]);
  }

  /** The newest message with buttons: only its first button is the loud one, older offers step back. */
  const latestOffer = () => store.state.messages.findLast((m) => offers(m).length)?.id;
  const firstSummary = () => store.state.messages.find(isSummary)?.id;

  /** How an open comparison was settled, from here or by someone else: 'original', 'variant', 'both' or undefined. */
  const keptOf = (m) => store.state.branches.get(m.actions?.[0]?.params?.branch)?.resolved || undefined;

  /**
   * The buttons a message offers now, as [action, its key]. None while a later round is still running: the
   * agents would be asking and answering themselves. And not the same side offer twice in a row: a
   * summary does not know that the one before it said the same (on Vercel the server cannot know).
   */
  function offers(m) {
    const acts = (m.actions || []).map((a, i) => [a, `${m.id}:${i}`]);
    if (!acts.length || acts[0][0].kind === 'keep') return acts;
    if (openRound()?.round > (m.round || 0)) return [];
    const ms = store.state.messages;
    const before = ms.slice(0, ms.indexOf(m)).findLast((x) => isSummary(x) && x.actions?.length);
    const unused = (a) => before?.actions.some((b, i) => b.kind === a.kind && b.params?.target === a.params?.target && !usedActions.has(`${before.id}:${i}`));
    const there = (a) => !a.params?.target || (store.item(a.params.target) && store.item(a.params.target).status !== 'superseded');
    return acts.filter(([a], i) => there(a) && (i === 0 || !unused(a)));
  }

  // ---- who speaks -------------------------------------------------------------------------------
  const isMine = (m) => !!m._local || m.author?.id === store.state.you?.id;
  const agentName = (m) => m.author?.name || agentOf(m.author?.id, store.state.settings)?.name || AGENTS[m.author?.id]?.name || 'Agent';
  const isComparison = (m) => m.actions?.[0]?.kind === 'keep';
  /** The hand-back of a round. Maps kept from before it was marked: the unmarked line that lists the round's items. */
  const isSummary = (m) => m.task === 'orchestrator:summary' || (m.role === 'orchestrator' && !m.task && !!m.contributions?.length && !isComparison(m));
  const orchestratorLabel = (m) => (m.task === 'orchestrator:frame' && m.state !== 'error' ? 'The question behind it' : isSummary(m) ? 'Summary' : isComparison(m) ? 'Comparison' : 'FutureThing');
  /** What a line put on the map, without the links between: the map counts the same way. */
  const itemCount = (m) => (m.contributions || []).filter((id) => store.kindOf(id) === 'node').length;
  /** Did this message object to what it is about? Only then it is red. */
  const objects = (m) => (m.selection || []).some((id) => store.item(id)?.objections?.some((x) => x.text === m.text && x.by?.id === m.author?.id));

  function build(m) {
    switch (m.role) {
      case 'agent': return buildAgent(m);
      case 'person': return buildPerson(m);
      case 'orchestrator': return buildOrchestrator(m);
      case 'round': return h('li', { class: 'm-round', 'data-msg': m.id, 'data-testid': 'round-summary' },
        h('span', { class: 'mono dim' }, `Round ${m.round}${m.question ? ' · ' + truncate(m.question, 60) : ''}`),
        h('p', { dir: 'auto' }, m.text));
      default: return h('li', { class: `m-system mono${m.state === 'error' ? ' is-error' : ''}`, 'data-msg': m.id, 'data-testid': 'system-line' }, m.text);
    }
  }

  const isUnverified = (it) => it?.type === 'signal' && (it.source?.state || 'unverified') === 'unverified';

  function badgeTone(it) {
    if (it.status === 'contested') return 'contested';
    if ((it.prefs || []).length) return 'preferred';
    if (it.type === 'assumption') return 'premise';
    if (it.type === 'risk' || it.type === 'tension') return 'risk';
    if (familyOf(it.type) === 'context') return 'context';
    return 'claim';
  }

  function glyphFor(it, tone) {
    if (tone === 'preferred') return h('span', { class: 'c-glyph is-pref', 'aria-hidden': 'true' });
    if (it.type === 'assumption') return h('span', { class: `c-glyph is-diamond tone-${tone}`, 'aria-hidden': 'true' });
    if (familyOf(it.type) === 'context') return h('span', { class: `c-glyph is-square tone-${tone}`, 'aria-hidden': 'true' });
    return h('span', { class: `c-glyph is-circle tone-${tone}`, 'aria-hidden': 'true' });
  }

  function buildAgent(m) {
    const st = store.state.settings;
    const name = agentName(m);
    const contribs = (m.contributions || []).filter((id) => store.item(id));
    const items = itemCount(m);
    const isOpen = expanded.has(m.id);
    const isFocus = store.state.focusMessage === m.id;
    const firstText = contribs.length ? store.item(contribs[0]).text : '';
    const text = m.text || firstText || '';
    const streaming = m.state === 'streaming';
    const showSummaryPort = !isOpen && (contribs.length || m.anchor);
    // A lead the model remembers is not evidence yet: say so where it is read, not only in its card.
    const first = contribs.length ? store.item(contribs[0]) : null;
    const isLead = !streaming && isUnverified(first);
    const row = h('button', { type: 'button', class: 'row', 'data-key': 'row', 'aria-expanded': String(isOpen),
      onclick: () => {
        if (expanded.has(m.id)) { expanded.delete(m.id); o.onFocusMessage(null); }
        else { expanded.add(m.id); o.onFocusMessage(m.id); }
        render(new Set(['messages']), { preserveScroll: true });
      } },
      h('span', { class: 'row-head mono' },
        h('span', { class: 'who' }, name),
        isLead ? h('span', { class: 'lead-tag', title: 'Nobody has attached or checked a source for this yet' }, 'unverified') : null,
        items > 1 && !streaming ? h('span', { class: 'count', title: `${items} items on the map came from this line` }, `${items} items`) : null),
      h('span', { class: 'what', dir: 'auto' }, text || (streaming ? '' : '—'),
        streaming ? h('span', { class: 'ellipsis', 'aria-label': 'writing' }, h('i'), h('i'), h('i')) : null),
      h('span', { class: `port${showSummaryPort ? '' : ' none'}`, 'data-port': m.id }));
    const li = h('li', { class: `m-agent${isFocus ? ' is-focus' : ''}${m.state === 'error' ? ' is-error' : ''}`,
      'data-msg': m.id, 'data-testid': 'agent-line', 'data-agent': m.author?.id || '', 'data-state': m.state || 'done', 'data-contribs': contribs.length }, row);
    const claim = m.author?.id === 'critic' && !streaming ? claimInQuestion(m, store.item) : null;
    if (claim && store.item(claim)) {
      li.append(h('button', { type: 'button', class: 'on-claim mono', 'data-key': 'claim', 'data-target': claim, 'data-testid': 'on-claim', title: store.item(claim).text, onclick: () => o.onSelectItem(claim) },
        'on: ', claim === 'idea' ? 'your question' : h('bdi', {}, truncate(store.item(claim).text, 64))));
    }
    const acts = actionButtons(m);
    if (acts) li.append(...acts);
    if (isOpen) {
      const nodeIds = contribs.filter((id) => !store.item(id).from);
      const edgeIds = contribs.filter((id) => !!store.item(id).from);
      const linksShown = openLinks.has(m.id);
      const renderNodeCard = (id) => {
        const it = store.item(id);
        const tone = badgeTone(it);
        const meta = [typeLabel(it.type, st), it.inferred ? 'inferred' : null, isUnverified(it) ? 'unverified' : null, it.status === 'contested' ? 'contested' : null].filter(Boolean).join(' · ');
        return h('button', { type: 'button', class: `contrib tone-${tone}`, 'data-key': id, onclick: () => o.onSelectItem(id) },
          h('span', { class: 'c-body' },
            h('span', { class: `c-meta mono tone-${tone}` }, glyphFor(it, tone), h('span', {}, meta)),
            h('span', { class: 'c-text', dir: 'auto' }, it.text)),
          h('span', { class: `port c-port tone-${tone}${it.status === 'contested' ? ' hot' : ''}`, 'data-item-port': id }));
      };
      const renderEdgeCard = (id) => {
        const it = store.item(id);
        const fromText = store.item(it.from)?.text || it.from;
        const toText = store.item(it.to)?.text || it.to;
        const verb = VERB_LABEL[it.verb] || it.verb;
        const tone = it.status === 'contested' ? 'contested' : it.verb === 'rests_on' ? 'premise' : it.verb === 'evidence_for' ? 'context' : 'claim';
        return h('button', { type: 'button', class: `contrib-link tone-${tone}`, 'data-key': id, onclick: () => o.onSelectItem(id) },
          h('span', { class: 'c-body' },
            h('span', { class: 'cl-end' }, truncate(fromText, 64)),
            h('span', { class: `cl-verb tone-${tone}` }, `↓ ${verb}`),
            h('span', { class: 'cl-end' }, truncate(toText, 64))),
          h('span', { class: `port c-port tone-${tone}${it.status === 'contested' ? ' hot' : ''}`, 'data-item-port': id }));
      };
      li.append(h('div', { class: 'detail' },
        nodeIds.length ? h('div', { class: 'contrib-list' }, nodeIds.map(renderNodeCard)) : null,
        edgeIds.length && linksShown ? h('div', { class: 'contrib-links' }, edgeIds.map(renderEdgeCard)) : null,
        h('div', { class: 'tools' },
          contribs.length ? h('button', { type: 'button', class: 'btn-small', 'data-key': 'map', onclick: () => o.onShowOnMap(m.anchor || contribs[0]) }, 'Show on map') : null,
          edgeIds.length ? h('button', { type: 'button', class: 'btn-small', 'data-key': 'links', 'aria-expanded': String(linksShown),
            onclick: () => { if (openLinks.has(m.id)) openLinks.delete(m.id); else openLinks.add(m.id); render(new Set(['messages']), { preserveScroll: true }); } },
            linksShown ? `Hide links (${edgeIds.length})` : `Show links (${edgeIds.length})`) : null)));
    }
    return li;
  }

  function buildPerson(m) {
    const sel = (m.selection || []).filter((id) => store.item(id));
    const who = isMine(m) ? 'You' : m.author?.name || 'Participant';
    const about = sel.length > 1 ? `${sel.length} items` : store.kindOf(sel[0]) === 'edge' ? 'a link' : 'an item';
    const hot = objects(m);
    return h('li', { class: `m-person${sel.length ? ' on-sel' : ''}${hot ? ' is-objection' : ''}${m._local ? ' is-local' : ''}`, 'data-msg': m.id, 'data-testid': 'person-message' },
      h('span', { class: 'lbl mono' }, sel.length ? `${who} · on ${about}` : who),
      h('div', { class: 'body' }, h('p', { dir: 'auto' }, m.text),
        h('span', { class: `port${hot ? ' hot' : sel.length ? '' : ' none'}`, 'data-port': m.id })));
  }

  function buildOrchestrator(m) {
    const contribs = (m.contributions || []).filter((id) => store.item(id));
    const hasPort = contribs.length || (m.anchor && store.item(m.anchor)) || (m.selection || []).length;
    return h('li', { class: 'm-orch', 'data-msg': m.id, 'data-testid': 'orchestrator-message' },
      h('span', { class: 'lbl mono' }, orchestratorLabel(m)),
      h('div', { class: 'body' }, h('p', { dir: 'auto' }, m.text, m.state === 'streaming' ? h('span', { class: 'ellipsis' }, h('i'), h('i'), h('i')) : null),
        hasPort ? h('span', { class: 'port', 'data-port': m.id }) : null),
      actionButtons(m));
  }

  /** What a message offers: suggestions, or the choice after a comparison. Orchestrator and agent lines both carry them. */
  function actionButtons(m) {
    const acts = offers(m);
    // On a phone the map is out of sight: the way to it comes first, once.
    const toMap = o.narrow.matches && m.id === firstSummary()
      ? h('button', { type: 'button', class: 'btn-primary', 'data-key': 'to-map', 'data-testid': 'to-map', onclick: () => o.onShowMap() }, `See the map · ${store.liveGraph().nodes.length} items`) : null;
    if (!acts.length && !toMap) return null;
    const kept = keptOf(m);
    if (kept) return [h('p', { class: 'offer-note mono dim' }, KEPT[kept])];
    const loud = m.id === latestOffer() && !toMap;
    const first = acts[0]?.[0];
    const choice = first?.kind === 'keep'; // look first, then choose
    return [
      h('div', { class: 'actions' },
        toMap,
        choice ? h('button', { type: 'button', class: loud ? 'btn-primary' : 'btn-text', 'data-key': 'open', 'data-testid': 'action-open-compare', onclick: () => o.onOpenCompare(first.params.branch) }, 'Open the comparison') : null,
        acts.map(([a, key], i) => {
          const main = i === 0 && loud && !choice;
          return [offerButton(m, a, key, main), main && EFFECT[a.kind] ? h('p', { class: 'offer-note mono dim' }, EFFECT[a.kind]) : null];
        }))];
  }

  function offerButton(m, a, key, loud) {
    const used = usedActions.has(key);
    const target = a.params?.target;
    const now = store.item(target)?.text;
    const opensForm = a.kind === 'compare' && !a.params?.replacement;
    const label = offerLabel(a, truncate(now, 40), [...store.state.nodes.values()].map((n) => n.text));
    return h('button', { type: 'button', class: loud ? 'btn-primary' : 'btn-text', 'aria-disabled': used ? 'true' : null,
      'data-key': key, 'data-target': target, 'data-testid': `action-${a.kind}`,
      title: now ? (a.kind === 'compare' ? `Now assumed: ${now}` : EFFECT[a.kind]) : null,
      onclick: () => {
        if (used) return;
        // A form that only opens asks for nothing yet. One choice between versions settles all three.
        if (!opensForm) for (const [, k] of a.kind === 'keep' ? offers(m) : [[a, key]]) usedActions.add(k);
        o.onAction(m, a);
        render(new Set(['messages']), { preserveScroll: true });
      } }, label);
  }

  // ---- for threads ------------------------------------------------------------------------------
  /** Ports of messages currently in view, with the ids their threads should reach. */
  function ports() {
    const s = store.state;
    const out = [];
    const box = scroller.getBoundingClientRect();
    // Ports inside the faded edges of the scroller draw no thread: the line they belong to is unreadable there.
    const inView = (el) => { const r = el.getBoundingClientRect(); const y = r.top + r.height / 2; return y > box.top + 26 && y < box.bottom - 14 && r.width > 0; };
    if (!ideaBox.hidden) {
      const el = ideaBox.querySelector('.port');
      if (inView(el)) out.push({ key: 'idea', el, targets: ['idea'], focus: s.focusMessage === ideaMsgId || hoverMsg === ideaMsgId, hot: false });
    }
    for (const m of s.messages) {
      if (m.id === ideaMsgId) continue;
      const row = rows.get(m.id);
      if (!row?.el) continue;
      if (m.role === 'agent' && expanded.has(m.id)) {
        const itemPorts = row.el.querySelectorAll('[data-item-port]');
        if (itemPorts.length) {
          for (const pel of itemPorts) {
            const id = pel.dataset.itemPort;
            if (!id || !store.item(id) || !inView(pel)) continue;
            out.push({ key: `${m.id}:${id}`, el: pel, targets: [id], focus: true, hot: store.item(id)?.status === 'contested' });
          }
          continue;
        }
      }
      const el = row.el.querySelector('.row .port:not(.none), .body .port:not(.none)') || row.el.querySelector('.port:not(.none)');
      if (!el || !inView(el)) continue;
      const focus = s.focusMessage === m.id || hoverMsg === m.id;
      let targets;
      if (m.role === 'person') targets = (m.selection || []).filter((id) => store.item(id));
      else {
        const contribs = (m.contributions || []).filter((id) => store.item(id));
        const anchor = m.anchor && store.item(m.anchor) ? m.anchor : contribs[0];
        targets = focus ? [...new Set([anchor, ...contribs])] : anchor ? [anchor] : [];
        if (!targets.length && m.selection?.length) targets = m.selection.filter((id) => store.item(id));
      }
      if (hoverMsg === m.id && hoverTarget && store.item(hoverTarget)) targets = [hoverTarget];
      if (!targets.length) continue;
      const hot = objects(m) || targets.some((id) => store.item(id)?.status === 'contested');
      out.push({ key: m.id, el, targets: targets.filter(Boolean), focus, hot });
    }
    return out;
  }

  /** Bring a message into view on request ("Show in chat"); the only time chat scrolls for the reader. */
  function scrollToMessage(id) {
    if (rows.get(id) && store.state.messages.find((m) => m.id === id)?.role === 'agent') expanded.add(id);
    stick = false; // or the next line pulls the list back to its end
    cancelAutoScroll();
    render(new Set(['messages']), { preserveScroll: true });
    const el = id === ideaMsgId ? ideaBox : rows.get(id)?.el; // only now: opening the line built it anew
    if (!el) return false;
    el.scrollIntoView({ block: el.offsetHeight > Math.min(scroller.clientHeight, innerHeight / 2) ? 'start' : 'center' }); // at once: a slow scroll passes the end, and following would start again
    const focusable = el.querySelector('button') || el;
    if (focusable === el) el.tabIndex = -1;
    focusable.focus({ preventScroll: true });
    return true;
  }

  function focusComposer() { input.focus(); }
  /** A question brought along from another map, with its method: ready to send, or to put another way. */
  function prefill(text) {
    methodChosen = true;
    setText(text);
    input.focus();
  }
  /** Put back a message the server refused: after others that came back, in front of anything typed since. */
  let returned = '';
  function restore(text) {
    const rest = returned && input.value.startsWith(returned) ? input.value.slice(returned.length) : input.value;
    returned = [returned && input.value.startsWith(returned) ? returned : '', text].filter(Boolean).join(' ');
    setText([returned, rest.trim()].filter(Boolean).join(' '));
  }
  /** The server refused what a message's button asked for: the buttons work again. */
  function reoffer(msgId) {
    for (const k of [...usedActions]) if (k.startsWith(`${msgId}:`)) usedActions.delete(k);
    render(new Set(['messages']), { preserveScroll: true });
  }

  /** A question asked before this script was there. */
  function submit(text) { setText(text); form.requestSubmit(); }
  if (input.value) onTyped(); // typed before this script was there

  o.narrow.addEventListener('change', () => render(new Set(['messages'])));

  return { render, ports, scrollToMessage, focusComposer, submit, prefill, followStudio, restore, reoffer, announce, get ideaMsgId() { return ideaMsgId; } };
}
