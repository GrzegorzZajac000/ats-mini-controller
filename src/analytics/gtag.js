// The only code that talks to Google: injects gtag.js and queues commands.
// Nothing here checks consent; track.js does, before every call.
//
// Basic consent mode: the tag is not loaded until the person agrees, so there
// is no ping before that. `startGtag` runs only after consent, and it is what
// sends `consent default`: nothing here can reach Google without a choice.

const COOKIE_EXPIRES = 13 * 30 * 24 * 60 * 60; // 13 months, in seconds

const gaId = () => process.env.NEXT_PUBLIC_GA_ID;
const disableKey = id => `ga-disable-${id}`;

/** Origin and path only. A fragment can be a room secret, a query can hold anything. */
export function sanitizeLocation(href) {
  try {
    const url = new URL(href, window.location.href);
    return url.origin + url.pathname;
  } catch {
    return '';
  }
}

// gtag.js needs the real `arguments` object in dataLayer, not an array.
function ensureGtag() {
  window.dataLayer = window.dataLayer || [];
  if (typeof window.gtag !== 'function') {
    window.gtag = function gtag() { window.dataLayer.push(arguments); };
  }
}

export function send(...args) {
  ensureGtag();
  window.gtag(...args);
}

const scriptPresent = id => Boolean(document.querySelector(`script[src*="googletagmanager.com/gtag/js?id=${id}"]`));

const DENIED = { analytics_storage: 'denied', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' };
// Advertising stays denied even when analytics is allowed.
const ANALYTICS_ONLY = { ...DENIED, analytics_storage: 'granted' };

const tagRunning = id => scriptPresent(id) && typeof window.gtag === 'function';

export function startGtag() {
  const id = gaId();
  if (!id) return;
  const running = tagRunning(id);
  // Running already and not switched off.
  if (running && !window[disableKey(id)]) return;
  window[disableKey(id)] = false;
  ensureGtag();
  // Before `config`, or the first hits carry no advertising denial. This code
  // runs only after consent, so it cannot make the tag ping before anyone agreed.
  window.gtag('consent', 'default', ANALYTICS_ONLY);
  // Always: withdrawal emptied the queue, which may still have held `js` of a tag not loaded yet.
  window.gtag('js', new Date());
  if (running) window.gtag('consent', 'update', ANALYTICS_ONLY);
  window.gtag('config', id, {
    send_page_view: false,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    cookie_expires: COOKIE_EXPIRES,
    // Google adds these on its own; never with a fragment or query.
    page_location: sanitizeLocation(window.location.href),
    page_referrer: document.referrer ? sanitizeLocation(document.referrer) : '',
  });
  if (!scriptPresent(id)) {
    const script = document.createElement('script');
    script.async = true;
    // A CORS load (Google answers with Access-Control-Allow-Origin, checked
    // 2026-12-07), so an error inside the tag keeps its frames instead of
    // arriving as an anonymous "Script error.", and the error reporter's
    // own-code filter can drop it. No credentials: the tag needs none. Were the
    // header ever gone, the tag would fail to load: analytics stops, nothing leaks.
    script.crossOrigin = 'anonymous';
    script.src = `https://www.googletagmanager.com/gtag/js?id=${id}`;
    document.head.appendChild(script);
  }
}

export function deleteGaCookies() {
  const names = document.cookie.split(';').map(c => c.split('=')[0].trim()).filter(n => n === '_ga' || n.startsWith('_ga_'));
  const parts = window.location.hostname.split('.');
  const domains = [''];
  for (let i = 0; i < parts.length - 1 || i === 0; i += 1) {
    const host = parts.slice(i).join('.');
    domains.push(`; domain=${host}`, `; domain=.${host}`);
  }
  for (const name of names) {
    for (const domain of domains) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${domain}`;
  }
}

export function stopGtag() {
  const id = gaId();
  if (!id) return;
  window[disableKey(id)] = true;
  // A loaded tag keeps running, so tell it directly, before the queue is emptied.
  if (tagRunning(id)) window.gtag('consent', 'update', DENIED);
  // Queued commands that were not sent yet must not go out later.
  if (Array.isArray(window.dataLayer)) window.dataLayer.length = 0;
  deleteGaCookies();
}
