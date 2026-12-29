import { act, render } from '@testing-library/react';
import { usePathname } from 'next/navigation';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { saveChoice, resetConsentForTests } from '@/consent/consentStore';
import AnalyticsRoot from './AnalyticsRoot';
import { EVENTS, sanitizeLocation, startAnalytics, stopAnalytics, track } from './track';

const scripts = () => [...document.querySelectorAll('script[src*="googletagmanager"]')];

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
  window.localStorage.clear(); resetConsentForTests();
  document.head.innerHTML = ''; window.dataLayer = undefined; window.gtag = undefined;
  delete window['ga-disable-G-TEST000000'];
});

it('without consent loads nothing and queues nothing', () => {
  track('feature_use', { feature: 'scanner' });
  startAnalytics();
  expect(scripts()).toHaveLength(0);
  expect(window.dataLayer).toBeUndefined();
});
it('after consent loads the tag once', () => {
  saveChoice({ analytics: true });
  startAnalytics(); startAnalytics();
  expect(scripts()).toHaveLength(1);
});
it('drops unknown events and unknown params', () => {
  saveChoice({ analytics: true }); startAnalytics();
  track('frequency_tuned', { khz: 7100 });
  track('feature_use', { feature: 'scanner', callsign: 'SP9XYZ' });
  const sent = JSON.stringify(window.dataLayer.map(a => [...a]));
  expect(sent).not.toContain('frequency_tuned');
  expect(sent).not.toContain('SP9XYZ');
  expect(sent).toContain('scanner');
});
it('the allow-list: where a flow ended, steps reached, refused clicks and their area, the error source', () => {
  expect(EVENTS.flow_abandon).toEqual(['flow', 'step', 'exit']);
  expect(EVENTS.flow_step).toEqual(['flow', 'step']);
  expect(EVENTS.rage_click).toEqual(['target', 'state', 'area']);
  expect(EVENTS.app_error).toEqual(['kind', 'code', 'route', 'build', 'error_source']);
  // Unchanged: no new connect parameter (new values only).
  expect(EVENTS.device_connect_result).toEqual(['transport', 'result', 'error_code', 'duration_bucket', 'firmware', 'vid_pid', 'family', 'tuner', 'chip']);
  expect(EVENTS.feature_use).toEqual(['feature']);
  // GA4 takes these names for the visit's traffic source.
  for (const params of Object.values(EVENTS)) for (const p of params) expect(['source', 'medium', 'campaign', 'term', 'content']).not.toContain(p);
  // Every parameter name is a plain word: GA4 custom dimensions take nothing else.
  for (const params of Object.values(EVENTS)) for (const p of params) expect(p).toMatch(/^[a-z][a-z_]{0,39}$/);
});
it('the new parameters go out, a parameter not on the list still does not', () => {
  saveChoice({ analytics: true }); startAnalytics();
  track('flow_abandon', { flow: 'firmware_wizard', step: '2', exit: 'leave', build: 'abc' });
  track('flow_step', { flow: 'firmware_wizard', step: 'done', state: 'x' });
  track('rage_click', { target: 'button', state: 'disabled', area: 'cockpit', build: 'abc' });
  const sent = window.dataLayer.map(a => [...a]).filter(a => a[0] === 'event').map(a => [a[1], a[2]]);
  expect(sent).toEqual([
    ['flow_abandon', { flow: 'firmware_wizard', step: '2', exit: 'leave' }],
    ['flow_step', { flow: 'firmware_wizard', step: 'done' }],
    ['rage_click', { target: 'button', state: 'disabled', area: 'cockpit' }],
  ]);
});
it('strips query and fragment', () => {
  const out = sanitizeLocation('https://atsminiradio.com/en/remote?x=1#room-secret');
  expect(out).not.toContain('room-secret');
  expect(out).not.toContain('x=1');
  expect(out).toContain('/en/remote');
});
it('withdraw stops sending and removes _ga cookies', () => {
  saveChoice({ analytics: true }); startAnalytics();
  document.cookie = '_ga=GA1.1.1; path=/'; document.cookie = '_ga_TEST=x; path=/';
  saveChoice({ analytics: false }); stopAnalytics();
  expect(document.cookie).not.toMatch(/_ga/);
  const before = window.dataLayer.length;
  track('feature_use', { feature: 'scanner' });
  expect(window.dataLayer.length).toBe(before);
});
it('a withdraw from another tab stops this one without reload', () => {
  saveChoice({ analytics: true }); startAnalytics();
  const key = 'ats-mini-cookie-consent';
  const state = JSON.parse(window.localStorage.getItem(key));
  window.localStorage.setItem(key, JSON.stringify({ ...state, analytics: false, vendors: [] }));
  window.dispatchEvent(new StorageEvent('storage', { key }));
  const before = window.dataLayer.length;
  track('feature_use', { feature: 'scanner' });
  expect(window.dataLayer.length).toBe(before);
});

// --- AnalyticsRoot ---------------------------------------------------------
const sentEvents = name => (window.dataLayer ?? []).map(a => [...a]).filter(a => a[0] === 'event' && a[1] === name);

it('AnalyticsRoot: one page_view per route change, without query or fragment', () => {
  window.history.replaceState(null, '', '/en/remote?x=1#room123');
  vi.mocked(usePathname).mockReturnValue('/en/remote');
  saveChoice({ analytics: true });
  const { rerender } = render(<AnalyticsRoot />);
  expect(sentEvents('page_view')).toHaveLength(1);
  rerender(<AnalyticsRoot />); // same route: nothing more
  expect(sentEvents('page_view')).toHaveLength(1);
  window.history.replaceState(null, '', '/en/guides?y=2#frag');
  vi.mocked(usePathname).mockReturnValue('/en/guides');
  rerender(<AnalyticsRoot />);
  const views = sentEvents('page_view');
  expect(views).toHaveLength(2);
  const all = JSON.stringify(window.dataLayer.map(a => [...a]));
  for (const secret of ['room123', 'x=1', 'y=2', 'frag']) expect(all).not.toContain(secret);
  expect(views[1][2].page_location).toContain('/en/guides');
  window.history.replaceState(null, '', '/en');
});
it('AnalyticsRoot: without consent sends nothing, consent given in this tab starts it, withdrawal stops it', () => {
  vi.mocked(usePathname).mockReturnValue('/en/guides');
  render(<AnalyticsRoot />);
  expect(scripts()).toHaveLength(0);
  expect(window.dataLayer).toBeUndefined();
  act(() => { saveChoice({ analytics: true }); });
  expect(scripts()).toHaveLength(1);
  expect(sentEvents('page_view')).toHaveLength(1);
  act(() => { saveChoice({ analytics: false }); });
  expect(window['ga-disable-G-TEST000000']).toBe(true);
  const before = window.dataLayer.length;
  track('feature_use', { feature: 'scanner' });
  expect(window.dataLayer.length).toBe(before);
});

// --- Withdrawal and re-consent against a tag that is already running -------
// The dataLayer is emptied on withdrawal, so the commands are recorded at the
// gtag function instead.
function recordGtag() {
  const calls = [];
  const real = window.gtag;
  window.gtag = (...args) => { calls.push(args); real(...args); };
  return calls;
}
const consentCalls = calls => calls.filter(c => c[0] === 'consent');
const DENIED = { analytics_storage: 'denied', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' };

it('the first grant denies advertising storage before the tag is configured', () => {
  saveChoice({ analytics: true }); startAnalytics();
  const queue = window.dataLayer.map(a => [...a]);
  const firstConsent = queue.findIndex(c => c[0] === 'consent');
  const config = queue.findIndex(c => c[0] === 'config');
  expect(firstConsent).toBeGreaterThanOrEqual(0);
  expect(firstConsent).toBeLessThan(config);
  expect(queue[firstConsent]).toEqual(['consent', 'default', { ...DENIED, analytics_storage: 'granted' }]);
});
it('without consent there is no consent command either: the page has no dataLayer', () => {
  startAnalytics();
  expect(window.dataLayer).toBeUndefined();
});
it('a page restored from bfcache stops the tag when another tab withdrew meanwhile', () => {
  saveChoice({ analytics: true });
  render(<AnalyticsRoot />);
  expect(window['ga-disable-G-TEST000000']).toBe(false);
  // The other tab's write: while frozen, this page gets no storage event.
  const stored = JSON.parse(window.localStorage.getItem('ats-mini-cookie-consent'));
  window.localStorage.setItem('ats-mini-cookie-consent', JSON.stringify({ ...stored, analytics: false, vendors: [] }));
  const pageshow = new Event('pageshow');
  pageshow.persisted = true;
  act(() => { window.dispatchEvent(pageshow); });
  expect(window['ga-disable-G-TEST000000']).toBe(true);
});
it('withdrawal tells the running tag to deny everything', () => {
  saveChoice({ analytics: true }); startAnalytics();
  const calls = recordGtag();
  saveChoice({ analytics: false }); stopAnalytics();
  expect(consentCalls(calls)).toEqual([['consent', 'update', DENIED]]);
  expect(window['ga-disable-G-TEST000000']).toBe(true);
  expect(window.dataLayer).toHaveLength(0);
});
it('re-consent without a reload grants analytics only, runs config again and sends page_view', () => {
  vi.mocked(usePathname).mockReturnValue('/en/guides');
  render(<AnalyticsRoot />);
  act(() => { saveChoice({ analytics: true }); });
  const calls = recordGtag();
  act(() => { saveChoice({ analytics: false }); });
  act(() => { saveChoice({ analytics: true }); });
  expect(scripts()).toHaveLength(1);
  expect(window['ga-disable-G-TEST000000']).toBe(false);
  const names = calls.map(c => c.slice(0, 2).join(':'));
  expect(names.filter(n => n === 'consent:update')).toHaveLength(2);
  const grant = consentCalls(calls).filter(c => c[1] === 'update')[1][2];
  expect(grant).toEqual({ ...DENIED, analytics_storage: 'granted' });
  expect(calls.filter(c => c[0] === 'config')).toHaveLength(1);
  expect(calls.filter(c => c[0] === 'consent' || c[0] === 'config' || c[0] === 'event').map(c => c[1] === 'default' || c[1] === 'update' ? `consent:${c[1]}` : c[0])).toEqual(['consent:update', 'consent:default', 'consent:update', 'config', 'event']);
  expect(sentEvents('page_view')).toHaveLength(1);
  track('feature_use', { feature: 'scanner' });
  expect(sentEvents('feature_use')).toHaveLength(1);
});
it('page_view also refreshes page_location for later automatic events', () => {
  vi.mocked(usePathname).mockReturnValue('/en/guides');
  window.history.replaceState(null, '', '/en/guides?q=1#frag');
  saveChoice({ analytics: true });
  render(<AnalyticsRoot />);
  const sets = window.dataLayer.map(a => [...a]).filter(a => a[0] === 'set');
  expect(sets).toHaveLength(1);
  expect(sets[0][1].page_location).toMatch(/\/en\/guides$/);
  window.history.replaceState(null, '', '/en');
});
it('a refuser\'s page leaves dataLayer and the disable flag alone', () => {
  window.dataLayer = [['js', 'kept']];
  vi.mocked(usePathname).mockReturnValue('/en/guides');
  saveChoice({ analytics: false });
  render(<AnalyticsRoot />);
  expect(window.dataLayer).toEqual([['js', 'kept']]);
  expect(window['ga-disable-G-TEST000000']).toBeUndefined();
});
it('a refuser\'s page still removes _ga cookies left behind by a withdrawal that could not clean up', () => {
  document.cookie = '_ga=GA1.1.1; path=/'; document.cookie = '_ga_TEST=x; path=/';
  saveChoice({ analytics: false });
  render(<AnalyticsRoot />);
  expect(document.cookie).not.toMatch(/_ga/);
});

// --- Hydration: the first committed render has the server snapshot (false) ---
function hydrate() {
  const container = document.createElement('div');
  container.innerHTML = renderToString(<AnalyticsRoot />);
  document.body.appendChild(container);
  let root;
  act(() => { root = hydrateRoot(container, <AnalyticsRoot />); });
  return () => { act(() => root.unmount()); container.remove(); };
}
it('hydrating with consent on keeps the _ga cookie, starts the tag and never stops it', () => {
  vi.mocked(usePathname).mockReturnValue('/en/guides');
  saveChoice({ analytics: true });
  document.cookie = '_ga=GA1.1.1; path=/'; document.cookie = '_ga_TEST=x; path=/';
  const cleanup = hydrate();
  expect(document.cookie).toMatch(/_ga=GA1\.1\.1/);
  expect(document.cookie).toMatch(/_ga_TEST=x/);
  expect(scripts()).toHaveLength(1);
  expect(window['ga-disable-G-TEST000000']).toBe(false);
  expect(sentEvents('page_view')).toHaveLength(1);
  cleanup();
  document.cookie = '_ga=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT'; document.cookie = '_ga_TEST=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
});
it('hydrating with consent refused still removes leftover _ga cookies', () => {
  vi.mocked(usePathname).mockReturnValue('/en/guides');
  saveChoice({ analytics: false });
  document.cookie = '_ga=GA1.1.1; path=/';
  const cleanup = hydrate();
  expect(document.cookie).not.toMatch(/_ga/);
  cleanup();
});
it('withdraw and re-consent before gtag.js has loaded still queues js, then config', () => {
  saveChoice({ analytics: true }); startAnalytics();
  saveChoice({ analytics: false }); stopAnalytics();
  expect(window.dataLayer).toHaveLength(0);
  saveChoice({ analytics: true }); startAnalytics();
  const names = window.dataLayer.map(a => a[0]);
  expect(names).toContain('js');
  expect(names.indexOf('js')).toBeLessThan(names.indexOf('config'));
});
