// Tiny DOM helpers. Text always goes in through textContent, never innerHTML.
import { typeInfo } from '/shared/methods/index.js';

/**
 * h('button', { class: 'x', onclick, 'data-testid': 'y' }, 'text', childNode, [more])
 * Attributes: on* -> listeners, class/className, style (string), boolean true -> empty attribute,
 * false/null/undefined -> skipped.
 */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class' || k === 'className') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

/** Visible type names: follows the session method when given (e.g. 'signal' -> 'evidence' in decision). */
export const typeLabel = (t, method) => (method ? typeInfo(t, method).label.toLowerCase() : (t || '').replace(/_/g, ' '));

/** Cut to n characters, at the end of a word where there is one. */
export function truncate(s, n) {
  s = String(s || '');
  if (s.length <= n) return s;
  const cut = s.slice(0, n - 1), space = cut.lastIndexOf(' ');
  return (space > n * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.–—-]+$/, '') + '…';
}

let counter = 0;
export function clientId(prefix = 'c') { return `${prefix}_${Date.now().toString(36)}${(counter++).toString(36)}`; }
