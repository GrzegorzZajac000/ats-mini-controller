// The one door to Google Analytics. Every call checks consent and the
// allow-list, so a caller cannot send anything that is not listed here.
import { GA_VENDOR_ID, analyticsAvailable } from '@/consent/vendors';
import { isVendorAllowed } from '@/consent/consentStore';
import { isDemo } from '@/demo/demoState';
import { deleteGaCookies, sanitizeLocation, send, startGtag, stopGtag } from './gtag';

export { sanitizeLocation };

// Event name -> the parameters it may carry. Nothing else leaves the page: no
// frequencies, stations, callsigns, logbook entries, device text or URLs.
// Every value is a fixed word, an error class or an id from the code.
// Never name a parameter source, medium, campaign, term or content: GA4 reads
// those as the visit's traffic source (errors showed up as referrers,
// 2026-12-22). Pinned in track.test.js.
export const EVENTS = {
  feature_use: ['feature'],
  device_connect_start: ['transport', 'family', 'tuner', 'chip'],
  device_connect_result: ['transport', 'result', 'error_code', 'duration_bucket', 'firmware', 'vid_pid', 'family', 'tuner', 'chip'],
  // `exit`: 'close' (the page went away) or 'leave' (the flow's view unmounted inside the app).
  flow_abandon: ['flow', 'step', 'exit'],
  // A multi-step flow reached a step; 'done' when it finished.
  flow_step: ['flow', 'step'],
  // `state`: 'disabled' or 'busy' when the control refused the presses; `area`: the part of the page.
  rage_click: ['target', 'state', 'area'],
  app_error: ['kind', 'code', 'route', 'build', 'error_source'],
  affiliate_click: ['placement', 'product_id'],
  gear_nav_click: ['placement'],
  report_open: ['placement'],
  report_sent: ['placement'],
};

const MAX_VALUE = 100;

// Tools tried on the simulated radio are not tools in use: only that the demo
// ran, and that it led to a radio of one's own, is counted.
const DEMO_FEATURES = new Set(['demo', 'demo_connect']);

const active = () => analyticsAvailable() && isVendorAllowed(GA_VENDOR_ID);

/** Whether a call to track() would send now (consent given, tag configured). */
export const analyticsActive = active;

function warn(message) {
  if (process.env.NODE_ENV !== 'production') console.warn(`[analytics] ${message}`);
}

export function track(name, params = {}) {
  if (!active()) return;
  const allowed = EVENTS[name];
  if (!allowed) return warn(`event "${name}" is not on the list`);
  if (name === 'feature_use' && isDemo() && !DEMO_FEATURES.has(params?.feature)) return;
  const clean = {};
  for (const [key, value] of Object.entries(params ?? {})) {
    if (!allowed.includes(key)) { warn(`parameter "${key}" of "${name}" is not on the list`); continue; }
    if (typeof value === 'string') clean[key] = value.slice(0, MAX_VALUE);
    else if (typeof value === 'number' || typeof value === 'boolean') clean[key] = value;
  }
  send('event', name, clean);
}

/** One page_view for the current page, with a location that has no query or fragment. */
export function trackPageView() {
  if (!active()) return;
  const page_location = sanitizeLocation(window.location.href);
  // Later automatic events must not keep the location of the first load.
  send('set', { page_location });
  send('event', 'page_view', { page_location });
}

export function startAnalytics() {
  if (active()) startGtag();
}

export function stopAnalytics() {
  stopGtag();
}

/** Leftovers of a withdrawal that could not clean up (closed tab, blocked storage). */
export function removeLeftoverCookies() {
  deleteGaCookies();
}
