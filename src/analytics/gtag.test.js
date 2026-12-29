import { beforeEach, expect, it, vi } from 'vitest';
import { startGtag } from './gtag';

// gtag.js is loaded as a CORS script: Google answers with
// Access-Control-Allow-Origin (checked with curl on 2026-12-07), so an error
// inside the tag keeps its frames and the error reporter's own-code filter
// drops it, instead of an anonymous "Script error." Startup only runs after
// consent (track.js checks it before calling startGtag).
beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
  document.head.innerHTML = ''; window.dataLayer = undefined; window.gtag = undefined;
  delete window['ga-disable-G-TEST000000'];
});

it('injects the tag once, as an anonymous CORS script with the usual address', () => {
  startGtag();
  startGtag();
  const scripts = [...document.querySelectorAll('script[src*="googletagmanager"]')];
  expect(scripts).toHaveLength(1);
  const [script] = scripts;
  expect(script.crossOrigin).toBe('anonymous');
  expect(script.getAttribute('crossorigin')).toBe('anonymous');
  expect(script.src).toBe('https://www.googletagmanager.com/gtag/js?id=G-TEST000000');
  expect(script.async).toBe(true);
});

it('without a measurement ID injects nothing', () => {
  vi.stubEnv('NEXT_PUBLIC_GA_ID', '');
  startGtag();
  expect(document.querySelectorAll('script')).toHaveLength(0);
});
