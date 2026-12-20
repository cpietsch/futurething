// The conversation column: idea, agent lines, participant and orchestrator messages, round
// summaries, chips for the selection and the composer. Rows are keyed by message id and only
// rebuilt when their content changes, so focus and scroll survive streaming updates.
import { AGENTS, VERB_LABEL, INTENTS } from '/shared/protocol.js';
import { METHODS, methodOf, agentOf } from '/shared/methods/index.js';
import { h, clear, typeLabel, truncate } from './ui/dom.js';

const NEAR_BOTTOM = 48;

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
  const newBelow = root.querySelector('.new-below');
  const chips = root.querySelector('.chips');
  const form = root.querySelector('.composer');
  const input = form.querySelector('input');
  const agentsLine = root.querySelector('.agents-line');
  const live = root.querySelector('[aria-live]');
  const horizonSel = root.querySelector('select[name="horizon"]');
  const horizonWrap = root.querySelector('.horizon-wrap');
  const intentBox = root.querySelector('.intent');
  const methodPicker = root.querySelector('.method-picker');
  const methodSelect = root.querySelector('.method-select');

  const rows = new Map();        // message id -> { el, sig }
  const expanded = new Set();    // agent message ids opened by the reader
  const usedActions = new Set(); // `${msgId}:${index}` buttons already pressed
  let ideaMsgId = null;
  let stick = true;              // reader is at the bottom: follow new lines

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
      }, m.name));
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
  intentBox.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-intent]');
    if (b) o.onSettings({ intent: b.dataset.intent });
  });
  intentBox.addEventListener('keydown', (ev) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(ev.key)) return;
    const i = INTENTS.indexOf(store.state.settings.intent);
    const next = INTENTS[(i + (ev.key === 'ArrowRight' ? 1 : INTENTS.length - 1)) % INTENTS.length];
    o.onSettings({ intent: next });
    queueMicrotask(() => intentBox.querySelector(`[data-intent="${next}"]`)?.focus());
  });

  // ---- scroll: never yank a reader who scrolled up --------------------------------------------
  scroller.addEventListener('scroll', () => {
    stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < NEAR_BOTTOM;
    if (stick) newBelow.hidden = true;
  }, { passive: true });
  newBelow.addEventListener('click', () => { stick = true; scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' }); newBelow.hidden = true; });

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
  function render(changes) {
    const s = store.state;
    if (!changes || changes.has('settings')) renderSettings(s.settings);
    if (!changes || changes.has('selection') || changes.has('graph') || changes.has('settings')) renderChips();
    if (!changes || changes.has('agents') || changes.has('settings')) renderAgents();
    if (!changes || changes.has('messages') || changes.has('graph') || changes.has('focus') || changes.has('settings')) renderMessages();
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
    for (const b of intentBox.querySelectorAll('[data-intent]')) {
      const on = b.dataset.intent === st.intent;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
  }

  function renderAgents() {
    const s = store.state;
    if (s.settings.paused) { agentsLine.textContent = 'Paused'; return; }
    const busy = Object.values(s.agents).filter((a) => a.state === 'thinking' || a.state === 'writing');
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

  function renderMessages() {
    const s = store.state;
    const heightBefore = scroller.scrollHeight;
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
    const bottom = scroller.getBoundingClientRect().bottom;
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
          if (!stick && row.el.getBoundingClientRect().top > bottom) changedBelow = true;
          row.el.replaceWith(el);
        }
        row.el = el; row.sig = sig;
      }
      // keep DOM order = message order
      const want = prev ? prev.nextSibling : list.firstChild;
      if (want !== row.el) list.insertBefore(row.el, want);
      prev = row.el;
    }
    for (const [id, row] of rows) if (!seen.has(id)) { row.el.remove(); rows.delete(id); }

    if (stick) scroller.scrollTop = scroller.scrollHeight;
    else if (added || changedBelow || scroller.scrollHeight > heightBefore + 4) newBelow.hidden = false; // something new below the reader
  }

  function signature(m) {
    const contribs = (m.contributions || []).map((id) => { const it = store.item(id); return it ? `${id}:${it.status}:${it.version}` : id; });
    const sel = (m.selection || []).map((id) => store.item(id)?.status || '').join();
    const branches = (m.actions || []).map((a) => store.state.branches.get(a.params?.branch)?.resolved || '');
    return JSON.stringify([m.text, m.state, m.role, contribs, sel, m.actions, branches, m._local,
      store.state.settings.method, expanded.has(m.id), store.state.focusMessage === m.id,
      [...usedActions].filter((k) => k.startsWith(m.id + ':'))]);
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

  function buildAgent(m) {
    const st = store.state.settings;
    const name = m.author?.name || agentOf(m.author?.id, st)?.name || AGENTS[m.author?.id]?.name || 'Agent';
    const contribs = (m.contributions || []).filter((id) => store.item(id));
    const isOpen = expanded.has(m.id);
    const isFocus = store.state.focusMessage === m.id;
    const firstText = contribs.length ? store.item(contribs[0]).text : '';
    const text = m.text || firstText || '';
    const streaming = m.state === 'streaming';
    const row = h('button', { type: 'button', class: 'row', 'aria-expanded': String(isOpen),
      onclick: () => {
        if (expanded.has(m.id)) { expanded.delete(m.id); o.onFocusMessage(null); }
        else { expanded.add(m.id); o.onFocusMessage(m.id); }
        render(new Set(['messages']));
      } },
      h('span', { class: 'who mono' }, name),
      h('span', { class: 'what' }, text || (streaming ? '' : '—'),
        streaming ? h('span', { class: 'ellipsis', 'aria-label': 'writing' }, h('i'), h('i'), h('i')) : null,
        contribs.length > 1 && !streaming ? h('span', { class: 'count mono' }, `+${contribs.length - 1}`) : null),
      h('span', { class: `port${contribs.length || m.anchor ? '' : ' none'}`, 'data-port': m.id }));
    const li = h('li', { class: `m-agent${isFocus ? ' is-focus' : ''}${m.state === 'error' ? ' is-error' : ''}`,
      'data-msg': m.id, 'data-testid': 'agent-line', 'data-agent': m.author?.id || '', 'data-state': m.state || 'done', 'data-contribs': contribs.length }, row);
    const acts = actionButtons(m);
    if (acts) li.append(acts);
    if (isOpen) {
      li.append(h('div', { class: 'detail' },
        contribs.map((id) => {
          const it = store.item(id);
          const tag = it.from ? (VERB_LABEL[it.verb] || it.verb) : typeLabel(it.type, st);
          const label = it.from ? `${truncate(store.item(it.from)?.text, 30)} → ${truncate(store.item(it.to)?.text, 30)}` : it.text;
          return h('button', { type: 'button', class: 'contrib', onclick: () => o.onSelectItem(id) },
            h('span', { class: `tag${it.status === 'contested' ? ' contested' : ''}` }, tag), h('span', {}, label));
        }),
        h('div', { class: 'tools' },
          contribs.length ? h('button', { type: 'button', class: 'btn-small', onclick: () => o.onShowOnMap(m.anchor || contribs[0]) }, 'Show on map') : null)));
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
    return h('div', { class: 'actions' }, acts.map((a, i) => {
      const key = `${m.id}:${i}`;
      // A keep offer is spent once the branch is resolved, from anywhere.
      const used = usedActions.has(key) || (a.kind === 'keep' && !!store.state.branches.get(a.params?.branch)?.resolved);
      return h('button', { type: 'button', class: i === 0 ? 'btn-primary' : 'btn-text', disabled: used,
        'data-testid': `action-${a.kind}`,
        onclick: () => { for (let j = 0; j < acts.length; j++) usedActions.add(`${m.id}:${j}`); o.onAction(m, a); render(new Set(['messages'])); } },
      a.label);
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
      if (inView(el)) out.push({ key: 'idea', el, targets: ['idea'], focus: s.focusMessage === ideaMsgId, hot: false });
    }
    for (const m of s.messages) {
      if (m.id === ideaMsgId) continue;
      const row = rows.get(m.id);
      const el = row?.el?.querySelector('.port:not(.none)');
      if (!el || !inView(el)) continue;
      const focus = s.focusMessage === m.id;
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
    render(new Set(['messages']));
    el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    const focusable = el.querySelector('button') || el;
    focusable.focus?.({ preventScroll: true });
    return true;
  }

  function focusComposer() { input.focus(); }

  return { render, ports, scrollToMessage, focusComposer, announce, get ideaMsgId() { return ideaMsgId; } };
}
