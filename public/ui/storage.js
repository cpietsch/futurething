// The browser's storage, for browsers that refuse it as well: with cookies and site data blocked,
// even reading localStorage throws, and the page must still start.
const wrap = (area) => ({
  get(key) { try { return window[area].getItem(key); } catch { return null; } },
  /** False when it could not be kept: blocked, or full. */
  set(key, value) { try { window[area].setItem(key, value); return true; } catch { return false; } },
  remove(key) { try { window[area].removeItem(key); } catch { /* nothing there to remove */ } },
  keys() { try { return Object.keys(window[area]); } catch { return []; } },
});

export const local = wrap('localStorage');
export const session = wrap('sessionStorage');
