// The conversation column: idea, agent lines, participant and orchestrator messages, round
// summaries, chips for the selection and the composer. Rows are keyed by message id and only
// rebuilt when their content changes, so focus and scroll survive streaming updates.
import { AGENTS, VERB_LABEL, familyOf } from '/shared/protocol.js';
import { METHODS, methodOf, agentOf } from '/shared/methods/index.js';
import { h, clear, typeLabel, truncate } from './ui/dom.js';

const NEAR_BOTTOM = 48;
const SVG_NS = 'http://www.w3.org/2000/svg';
const METHOD_ICONS = {
  futures: 'M8 14a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM10.4 5.6l-1.4 3.4-3.4 1.4 1.4-3.4 3.4-1.4z',
  decision: 'M8 2.5v11M4.5 13.5h7M3 5.5h10M3 5.5l-1.5 3.5h3L3 5.5zM13 5.5l-1.5 3.5h3L13 5.5z',
  research: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.5 10.5L14 14',
};

const WELCOME_COPY = {
  futures: {
    headline: 'Turn one question into a map of possible futures.',
    sub: 'Agents draft consequences, assumptions, and scenarios while you challenge links and compare alternatives.',
    examples: [
      'What if every neighbourhood had a library of things by 2040?',
      'What if remote work cut city office space in half by 2035?',
      'What if repair cafés became mandatory in every retail district?',
    ],
  },
  decision: {
    headline: 'Compare options, surface risks, and decide clearly.',
    sub: 'Explore trade-offs across stages, run pre-mortems on each option, and stress-test the assumptions behind your choice.',
    examples: [
      'Should we build our own billing system or adopt a managed platform?',
      'Keep a small co-located team or hire remotely across time zones?',
      'Launch the freemium tier now or stay paid-only for another year?',
    ],
  },
  research: {
    headline: 'Test competing hypotheses against evidence.',
    sub: 'Lay out alternative explanations, attach sources, and design quick tests to separate what holds from what breaks.',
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
 * @param {object} o  { store, onSend(text), onAction(msg, action), onFocusMessage(id|null), onShowOnMap(id),
 *                      onSelectItem(id), onSettings(patch) }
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
  const input = form.querySelector('input');
  const agentsLine = root.querySelector('.agents-line');
  const live = document.querySelector('[data-testid=live]');
  const horizonSel = root.querySelector('select[name="horizon"]');
  const horizonWrap = root.querySelector('.horizon-wrap');
  const methodPicker = root.querySelector('.method-picker');
  const methodSelect = root.querySelector('.method-select');

  const rows = new Map();        // message id -> { el, sig }
  const expanded = new Set();    // agent message ids opened by the reader
  const openLinks = new Set();   // agent message ids whose Links section is expanded
  const usedActions = new Set(); // `${msgId}:${index}` buttons already pressed
  let ideaMsgId = null;
  let stick = true;              // reader is at the bottom: follow new lines
  let lastTop = 0;               // scroll position last seen: only moving up leaves the bottom
  let shortest = Infinity;       // furthest the list could scroll at its shortest since then
  let hoverMsg = null;           // message under the pointer or keyboard focus: its thread stands out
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
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    stick = true;
    o.onSend(text);
  });

  const methodList = Object.values(METHODS);
  if (methodPicker) {
    for (const m of methodList) {
      methodPicker.append(h('button', {
        type: 'button', role: 'radio', 'data-method': m.id, 'data-testid': `method-${m.id}`,
        title: m.tagline, 'aria-checked': 'false', tabindex: '-1',
      }, METHOD_ICONS[m.id] ? svgIcon(METHOD_ICONS[m.id], 13) : null, h('span', {}, m.name)));
    }
    methodPicker.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-method]');
      if (b && b.dataset.method !== store.state.settings.method) o.onSettings({ method: b.dataset.method });
    });
    methodPicker.addEventListener('keydown', (ev) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(ev.key)) return;
      const ids = methodList.map((m) => m.id);
      const i = Math.max(0, ids.indexOf(store.state.settings.method));
      const next = ids[(i + (ev.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length];
      o.onSettings({ method: next });
      queueMicrotask(() => methodPicker.querySelector(`[data-method="${next}"]`)?.focus());
    });
  }
  if (methodSelect) {
    for (const m of methodList) methodSelect.append(h('option', { value: m.id }, m.name));
    methodSelect.addEventListener('change', () => {
      if (methodSelect.value !== store.state.settings.method) o.onSettings({ method: methodSelect.value });
    });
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
  newBelow.addEventListener('click', () => {
    stick = true;
    newBelow.hidden = true;
    cancelAutoScroll();
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });

  // ---- pointing at a line shows its thread ------------------------------------------------------
  const lineOf = (ev) => ev.target.closest?.('[data-msg]')?.dataset.msg || null;
  list.addEventListener('pointerover', (ev) => { if (ev.pointerType !== 'touch') hoverMsg = lineOf(ev); });
  list.addEventListener('pointerleave', () => { hoverMsg = null; });
  list.addEventListener('focusin', (ev) => { if (ev.target.matches?.(':focus-visible')) hoverMsg = lineOf(ev); });
  list.addEventListener('focusout', () => { hoverMsg = null; });

  // ---- live region: at most one announcement every few seconds --------------------------------
  let liveQueued = null;
  let liveTimer = null;
  function announce(text) {
    liveQueued = text;
    if (liveTimer) return;
    live.textContent = liveQueued; liveQueued = null;
    liveTimer = setTimeout(function tick() {
      liveTimer = null;
      if (liveQueued) announce(liveQueued);
    }, 4000);
  }

  // ---- rendering --------------------------------------------------------------------------------
  function render(changes, opts = {}) {
    const s = store.state;
    if (!changes || changes.has('settings')) renderSettings(s.settings);
    if (!changes || changes.has('selection') || changes.has('graph') || changes.has('settings')) renderChips();
    if (!changes || changes.has('agents') || changes.has('settings')) renderAgents();
    if (!changes || changes.has('messages') || changes.has('graph') || changes.has('focus') || changes.has('settings')) renderMessages(opts);
  }

  function renderWelcome(st) {
    if (!welcomeBox) return;
    const m = methodOf(st);
    const copy = WELCOME_COPY[m.id] || WELCOME_COPY.futures;
    clear(welcomeBox);
    welcomeBox.append(
      h('h1', { class: 'welcome-title' }, copy.headline),
      h('p', { class: 'welcome-sub' }, copy.sub),
      h('div', { class: 'welcome-starters', role: 'group', 'aria-label': 'Example prompts' },
        copy.examples.map((ex) => h('button', {
          type: 'button',
          class: 'starter-btn',
          'data-testid': 'starter-prompt',
          onclick: () => { stick = true; o.onSend(ex); },
        }, h('span', { class: 'starter-text' }, ex), h('span', { class: 'starter-arrow', 'aria-hidden': 'true' }, '→')))),
      h('div', { class: 'welcome-meta' },
        o.onStartTour ? h('button', {
          type: 'button',
          class: 'btn-small welcome-tour',
          'data-testid': 'welcome-tour',
          onclick: () => o.onStartTour(),
        }, 'Take a quick tour') : null));
  }

  function renderSettings(st) {
    const m = methodOf(st);
    horizonSel.value = String(st.horizon);
    if (horizonWrap) horizonWrap.hidden = m.axis.kind !== 'time';
    input.placeholder = m.seedPrompt || 'What if…';
    if (methodSelect) methodSelect.value = m.id;
    if (methodPicker) {
      for (const b of methodPicker.querySelectorAll('[data-method]')) {
        const on = b.dataset.method === m.id;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
      }
    }
    renderWelcome(st);
  }

  function renderAgents() {
    const s = store.state;
    if (s.settings.paused) { agentsLine.classList.remove('is-busy'); agentsLine.textContent = 'Paused'; return; }
    const busy = Object.values(s.agents).filter((a) => a.state === 'thinking' || a.state === 'writing');
    agentsLine.classList.toggle('is-busy', busy.length > 0);
    agentsLine.textContent = busy.map((a) => `${agentOf(a.agent, s.settings)?.name || AGENTS[a.agent]?.name || a.agent} ${a.state}`).join(' · ');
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
        h('span', { class: 't' }, `${name} · ${truncate(it.from ? store.label(id) : it.text, 48)}`),
        h('button', { type: 'button', 'aria-label': `Remove ${truncate(store.label(id), 40)} from the next message`,
          onclick: () => store.setSelection(store.state.selection.filter((x) => x !== id)) }, '×')));
    }
  }

  function renderMessages({ preserveScroll = false } = {}) {
    const s = store.state;
    const heightBefore = scroller.scrollHeight;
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
    if (idea && ideaText.textContent !== idea) ideaText.textContent = idea;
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
        if (m.role === 'agent' && m.text) announce(`${m.author?.name || 'Agent'}: ${m.text}`);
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
          row.el.replaceWith(el);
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
    const sel = (m.selection || []).map((id) => store.item(id)?.status || '').join();
    const latest = (m.actions || []).length ? m.id === latestOffer() : false;
    const branches = (m.actions || []).map((a) => store.state.branches.get(a.params?.branch)?.resolved || '');
    return JSON.stringify([m.text, m.state, m.role, contribs, sel, m.actions, branches, latest, m._local,
      store.state.settings.method, expanded.has(m.id), openLinks.has(m.id), store.state.focusMessage === m.id,
      [...usedActions].filter((k) => k.startsWith(m.id + ':'))]);
  }

  /** The newest message with buttons: only its first button is the loud one, older offers step back. */
  function latestOffer() {
    const ms = store.state.messages;
    for (let i = ms.length - 1; i >= 0; i--) if ((ms[i].actions || []).length) return ms[i].id;
    return null;
  }

  function build(m) {
    switch (m.role) {
      case 'agent': return buildAgent(m);
      case 'person': return buildPerson(m);
      case 'orchestrator': return buildOrchestrator(m);
      case 'round': return h('li', { class: 'm-round', 'data-msg': m.id, 'data-testid': 'round-summary' },
        h('span', { class: 'mono dim' }, `Round ${m.round}${m.question ? ' · ' + truncate(m.question, 60) : ''}`),
        h('p', {}, m.text));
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
    const name = m.author?.name || agentOf(m.author?.id, st)?.name || AGENTS[m.author?.id]?.name || 'Agent';
    const contribs = (m.contributions || []).filter((id) => store.item(id));
    const isOpen = expanded.has(m.id);
    const isFocus = store.state.focusMessage === m.id;
    const firstText = contribs.length ? store.item(contribs[0]).text : '';
    const text = m.text || firstText || '';
    const streaming = m.state === 'streaming';
    const showSummaryPort = !isOpen && (contribs.length || m.anchor);
    // A lead the model remembers is not evidence yet: say so where it is read, not only in its card.
    const first = contribs.length ? store.item(contribs[0]) : null;
    const isLead = !streaming && isUnverified(first);
    const row = h('button', { type: 'button', class: 'row', 'aria-expanded': String(isOpen),
      onclick: () => {
        if (expanded.has(m.id)) { expanded.delete(m.id); o.onFocusMessage(null); }
        else { expanded.add(m.id); o.onFocusMessage(m.id); }
        render(new Set(['messages']), { preserveScroll: true });
      } },
      h('span', { class: 'row-head mono' },
        h('span', { class: 'who' }, name),
        isLead ? h('span', { class: 'lead-tag', title: 'Nobody has attached or checked a source for this yet' }, 'unverified') : null,
        contribs.length > 1 && !streaming ? h('span', { class: 'count', title: `${contribs.length} items on the map came from this line` }, `${contribs.length} items`) : null),
      h('span', { class: 'what' }, text || (streaming ? '' : '—'),
        streaming ? h('span', { class: 'ellipsis', 'aria-label': 'writing' }, h('i'), h('i'), h('i')) : null),
      h('span', { class: `port${showSummaryPort ? '' : ' none'}`, 'data-port': m.id }));
    const li = h('li', { class: `m-agent${isFocus ? ' is-focus' : ''}${m.state === 'error' ? ' is-error' : ''}`,
      'data-msg': m.id, 'data-testid': 'agent-line', 'data-agent': m.author?.id || '', 'data-state': m.state || 'done', 'data-contribs': contribs.length }, row);
    const acts = actionButtons(m);
    if (acts) li.append(acts);
    if (isOpen) {
      const nodeIds = contribs.filter((id) => !store.item(id).from);
      const edgeIds = contribs.filter((id) => !!store.item(id).from);
      const linksShown = openLinks.has(m.id);
      const renderNodeCard = (id) => {
        const it = store.item(id);
        const tone = badgeTone(it);
        const meta = [typeLabel(it.type, st), it.inferred ? 'inferred' : null, isUnverified(it) ? 'unverified' : null, it.status === 'contested' ? 'contested' : null].filter(Boolean).join(' · ');
        return h('button', { type: 'button', class: `contrib tone-${tone}`, onclick: () => o.onSelectItem(id) },
          h('span', { class: 'c-body' },
            h('span', { class: `c-meta mono tone-${tone}` }, glyphFor(it, tone), h('span', {}, meta)),
            h('span', { class: 'c-text' }, it.text)),
          h('span', { class: `port c-port tone-${tone}${it.status === 'contested' ? ' hot' : ''}`, 'data-item-port': id }));
      };
      const renderEdgeCard = (id) => {
        const it = store.item(id);
        const fromText = store.item(it.from)?.text || it.from;
        const toText = store.item(it.to)?.text || it.to;
        const verb = VERB_LABEL[it.verb] || it.verb;
        const tone = it.status === 'contested' ? 'contested' : it.verb === 'rests_on' ? 'premise' : it.verb === 'evidence_for' ? 'context' : 'claim';
        return h('button', { type: 'button', class: `contrib-link tone-${tone}`, onclick: () => o.onSelectItem(id) },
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
          contribs.length ? h('button', { type: 'button', class: 'btn-small', onclick: () => o.onShowOnMap(m.anchor || contribs[0]) }, 'Show on map') : null,
          edgeIds.length ? h('button', { type: 'button', class: 'btn-small', 'aria-expanded': String(linksShown),
            onclick: () => { if (openLinks.has(m.id)) openLinks.delete(m.id); else openLinks.add(m.id); render(new Set(['messages']), { preserveScroll: true }); } },
            linksShown ? `Hide links (${edgeIds.length})` : `Show links (${edgeIds.length})`) : null)));
    }
    return li;
  }

  function buildPerson(m) {
    const sel = (m.selection || []).filter((id) => store.item(id));
    const onEdge = sel.some((id) => store.kindOf(id) === 'edge');
    const who = m.author?.name || 'Participant';
    const label = sel.length ? `${who} · on ${onEdge ? 'a link' : sel.length > 1 ? `${sel.length} items` : 'a node'}` : who;
    return h('li', { class: `m-person${sel.length ? ' on-sel' : ''}${m._local ? ' is-local' : ''}`, 'data-msg': m.id, 'data-testid': 'person-message' },
      h('span', { class: 'lbl mono' }, label),
      h('div', { class: 'body' }, h('p', {}, m.text),
        h('span', { class: `port${sel.length ? ' hot' : ' none'}`, 'data-port': m.id })));
  }

  function buildOrchestrator(m) {
    const contribs = (m.contributions || []).filter((id) => store.item(id));
    const hasPort = contribs.length || (m.anchor && store.item(m.anchor)) || (m.selection || []).length;
    return h('li', { class: 'm-orch', 'data-msg': m.id, 'data-testid': 'orchestrator-message' },
      h('div', { class: 'body' }, h('p', {}, m.text, m.state === 'streaming' ? h('span', { class: 'ellipsis' }, h('i'), h('i'), h('i')) : null),
        hasPort ? h('span', { class: 'port', 'data-port': m.id }) : null),
      actionButtons(m));
  }

  /** Buttons a message offers (Compare, Keep…). Orchestrator and agent lines both carry them. */
  function actionButtons(m) {
    const acts = m.actions || [];
    if (!acts.length) return null;
    const loud = m.id === latestOffer();
    return h('div', { class: 'actions' }, acts.map((a, i) => {
      const key = `${m.id}:${i}`;
      // A keep offer is spent once the branch is resolved, from anywhere.
      const used = usedActions.has(key) || (a.kind === 'keep' && !!store.state.branches.get(a.params?.branch)?.resolved);
      // An offer without a ready-made change names the assumption it would open.
      const premise = a.kind === 'compare' && !a.params?.replacement && store.item(a.params?.target)?.text;
      return h('button', { type: 'button', class: i === 0 && loud ? 'btn-primary' : 'btn-text', disabled: used,
        'data-testid': `action-${a.kind}`, title: a.params?.target ? store.item(a.params.target)?.text : null,
        onclick: () => { for (let j = 0; j < acts.length; j++) usedActions.add(`${m.id}:${j}`); o.onAction(m, a); render(new Set(['messages']), { preserveScroll: true }); } },
      premise && a.label === 'Compare' ? `Change “${truncate(premise, 36)}”` : a.label);
    }));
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
      if (!targets.length) continue;
      const hot = m.role === 'person' || targets.some((id) => store.item(id)?.status === 'contested');
      out.push({ key: m.id, el, targets: targets.filter(Boolean), focus, hot });
    }
    return out;
  }

  /** Bring a message into view on request ("Show in chat"); the only time chat scrolls for the reader. */
  function scrollToMessage(id) {
    const el = id === ideaMsgId ? ideaBox : rows.get(id)?.el;
    if (!el) return false;
    if (rows.get(id) && store.state.messages.find((m) => m.id === id)?.role === 'agent') expanded.add(id);
    render(new Set(['messages']), { preserveScroll: true });
    el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    const focusable = el.querySelector('button') || el;
    focusable.focus?.({ preventScroll: true });
    return true;
  }

  function focusComposer() { input.focus(); }
  /** Put back a message the server refused: after others that came back, in front of anything typed since. */
  let returned = '';
  function restore(text) {
    const rest = returned && input.value.startsWith(returned) ? input.value.slice(returned.length) : input.value;
    returned = [returned && input.value.startsWith(returned) ? returned : '', text].filter(Boolean).join(' ');
    input.value = [returned, rest.trim()].filter(Boolean).join(' ');
  }
  /** The server refused what a message's button asked for: the buttons work again. */
  function reoffer(msgId) {
    for (const k of [...usedActions]) if (k.startsWith(`${msgId}:`)) usedActions.delete(k);
    render(new Set(['messages']), { preserveScroll: true });
  }

  return { render, ports, scrollToMessage, focusComposer, restore, reoffer, announce, get ideaMsgId() { return ideaMsgId; } };
}
