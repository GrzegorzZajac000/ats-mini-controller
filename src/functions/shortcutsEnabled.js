// Persisted on/off switch for the app's single-key shortcuts (WCAG 2.1.4:
// character-key shortcuts must be turn-off-able). Read live on every keydown
// by useKeyboardShortcuts; toggled from the HelpFab shortcuts panel. The
// module-level cache keeps the toggle working even when localStorage is
// unavailable (private mode) — persistence is then best-effort.
const STORAGE_KEY = 'ats-mini-shortcuts-enabled';

let cached = null;
const listeners = new Set();

export function getShortcutsEnabled() {
  if (cached === null) {
    if (typeof window === 'undefined') return true;
    try {
      cached = window.localStorage.getItem(STORAGE_KEY) !== 'false';
    } catch {
      cached = true;
    }
  }
  return cached;
}

export function setShortcutsEnabled(enabled) {
  cached = enabled;
  try {
    window.localStorage.setItem(STORAGE_KEY, String(enabled));
  } catch {
    // localStorage unavailable — in-session toggle still works via the cache.
  }
  listeners.forEach(cb => cb());
}

// useSyncExternalStore plumbing so the HelpFab toggle stays in sync without a
// setState-in-effect (SSR-safe: the server snapshot is always `true`).
export function subscribeShortcutsEnabled(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
