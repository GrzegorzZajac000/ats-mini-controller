import { CANVAS_COLOR } from '@/styles/tokens.meta';

// The site's light/dark choice ("appearance", so it is never confused with
// the radio's own colour theme editor). 'system' follows
// prefers-color-scheme; 'light'/'dark' force a theme through
// <html data-theme>. Stored in localStorage only (functional preference, no
// cookie), read before first paint by appearanceScript.js.

export const APPEARANCE_KEY = 'ats-mini-appearance';
export const APPEARANCES = Object.freeze(['system', 'light', 'dark']);
const LIGHT_QUERY = '(prefers-color-scheme: light)';

const listeners = new Set();

export function readAppearance() {
  try {
    const value = window.localStorage.getItem(APPEARANCE_KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
}

/**
 * Put a preference on the document: the data-theme attribute, and the
 * browser-chrome colour (Android address bar), which Next renders as one
 * meta tag per colour scheme and which would otherwise keep following the
 * OS instead of the forced theme.
 */
export function applyAppearance(preference, doc = document) {
  const root = doc.documentElement;
  if (preference === 'light' || preference === 'dark') root.setAttribute('data-theme', preference);
  else root.removeAttribute('data-theme');
  for (const meta of doc.querySelectorAll('meta[name="theme-color"]')) {
    const own = /light/.test(meta.getAttribute('media') || '') ? CANVAS_COLOR.light : CANVAS_COLOR.dark;
    meta.setAttribute('content', preference === 'system' ? own : CANVAS_COLOR[preference]);
  }
}

export function setAppearance(preference) {
  if (!APPEARANCES.includes(preference)) throw new Error(`Unknown appearance "${preference}"`);
  try {
    if (preference === 'system') window.localStorage.removeItem(APPEARANCE_KEY);
    else window.localStorage.setItem(APPEARANCE_KEY, preference);
  } catch {
    // Storage disabled: the choice still applies for this page view.
  }
  applyAppearance(preference);
  for (const listener of listeners) listener();
}

export function subscribeAppearance(listener) {
  listeners.add(listener);
  // Another tab changed it: follow, so two open tabs never disagree.
  const onStorage = event => {
    if (event.key !== APPEARANCE_KEY && event.key !== null) return;
    applyAppearance(readAppearance());
    listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function subscribeSystemTheme(listener) {
  const media = window.matchMedia(LIGHT_QUERY);
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
}

export function readSystemTheme() {
  return window.matchMedia(LIGHT_QUERY).matches ? 'light' : 'dark';
}
