// The passcode screen. The server decides who may come in (server/guard.js); this only asks.
// The passcode goes to /api/login once and comes back as a cookie that page scripts cannot read.
import { h } from './dom.js';

/**
 * Returns locked(info): a promise that resolves once this browser may talk to the server.
 * info: { access: 'passcode' } or { access: 'closed', reason } (nothing to type: only its owner can
 * open it, so that one never resolves). Calls while the screen is up share it.
 */
export function createGate() {
  let showing = null;

  function open(info) {
    const closed = info?.access === 'closed';
    return new Promise((resolve) => {
      const back = document.activeElement;
      const input = h('input', { type: 'password', name: 'passcode', id: 'gate-passcode', autocomplete: 'current-password', required: true, maxlength: 500, 'aria-describedby': 'gate-error', 'data-testid': 'gate-input' });
      const enter = h('button', { type: 'submit', class: 'btn-primary', 'data-testid': 'gate-submit' }, 'Enter');
      const error = h('p', { class: 'gate-error', id: 'gate-error', role: 'alert', 'data-testid': 'gate-error' });

      let done = false;
      const show = () => { dialog.showModal(); if (!closed) input.focus(); };

      const form = h('form', {
        class: 'gate-form',
        async onsubmit(e) {
          e.preventDefault();
          if (enter.disabled) return;
          enter.disabled = true;
          error.textContent = '';
          try {
            const res = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passcode: input.value }) });
            const now = res.ok && await fetch('/api/health', { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
            if (res.ok && now?.access === 'passcode') {
              error.textContent = 'The passcode is right, but this browser did not keep the cookie. Allow cookies for this page.';
            } else if (res.ok) {
              done = true;
              dialog.close();
              dialog.remove();
              showing = null;
              back?.focus?.();
              resolve();
              return;
            } else {
              const body = await res.json().catch(() => null);
              error.textContent = body?.error || 'That did not work. Try again.';
            }
          } catch {
            error.textContent = 'No connection. Try again.';
          }
          enter.disabled = false;
          input.focus();
          input.select();
        },
      },
      h('label', { class: 'mono dim', for: 'gate-passcode' }, 'Passcode'),
      h('div', { class: 'gate-row' }, input, enter),
      error);

      const dialog = h('dialog', { class: 'gate', 'aria-labelledby': 'gate-title', 'data-testid': 'gate' },
        h('span', { class: 'mono brand' }, 'FutureThing'),
        h('h1', { id: 'gate-title' }, closed ? 'Not open yet' : 'Enter the passcode'),
        h('p', { class: 'soft', 'data-testid': 'gate-text' }, closed ? info.reason || 'The owner has not opened this copy.' : 'You get it from the person who shared this page.'),
        closed ? null : form);
      // Escape leads nowhere. A browser may close the dialog on a second Escape all the same: open it
      // again, or the page behind it would take questions that never reach the server.
      dialog.addEventListener('cancel', (e) => e.preventDefault());
      dialog.addEventListener('close', () => { if (!done) show(); });
      dialog.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.preventDefault(); e.stopPropagation(); }); // no map shortcuts from in here
      document.body.append(dialog);
      show();
    });
  }

  return (info) => (showing ||= open(info));
}
