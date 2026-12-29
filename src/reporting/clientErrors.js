// Automatic technical error reports, after analytics consent and never before.
//
// Two destinations, both gated on the same consent as every other analytics
// call: a short code to GA4 (`app_error`, never the message) and the fuller
// report to POST /api/client-error, whose one console.log is the only trace
// (Workers Logs). Without consent this module does nothing at all: no fetch,
// no dataLayer write, no counting.
//
// app_error parameters (every value a fixed word, a class or an id):
//   kind    which catcher saw it:
//             error          window 'error' (ClientErrorListener)
//             rejection      window 'unhandledrejection' (ClientErrorListener)
//             render         the page boundary, [locale]/error.js (ErrorView)
//             render_header  the header's own boundary (src/shell/IslandBoundary,
//                            over EventBus 'island:error' and ClientErrorListener)
//             render_footer  the footer's own boundary (the same way)
//             global         app/global-error.js: the layout tree itself failed
//             connection     a failed device connection (connection/SDR trackers)
//             dom_guard      translateGuard absorbed a moved node (GA only, see
//                            reportDomGuard; code removeChild | insertBefore)
//             flasher        the firmware installer's failure code (sent by the
//                            installer with track(), never through this module)
//   code    the error's name (classifyError) or 'Error'
//   route   origin + path, no query, no fragment
//   build   NEXT_PUBLIC_BUILD_ID
//   error_source  '<cause>.<frame>.<family>.<translated>' (errorSource.js has the
//           four word lists); e.g. 'resize_observer.page.ats.none',
//           'worker_uncaught.worker.rtlsdr.none', 'dom_mutation.app.ats.chrome'.
// The POST body carries the same kind, code, route, build and that word as
// `source`, plus the
// browser family, the scrubbed message (none in RTL-SDR mode) and the stack.
//
// GA-only reports: ResizeObserver loops, muted cross-origin "Script error.",
// and errors whose TOP frame is an extension's, Google's tag or a page
// translator's carry nothing worth a log line, so they go to GA4 only (no
// POST), under their own cap (MAX_GA_ONLY_PER_SESSION), and never use up the
// POST cap that real errors need.
import { classifyError } from '@/analytics/errorClass';
import { sanitizeLocation, track } from '@/analytics/track';
import { isVendorAllowed } from '@/consent/consentStore';
import { GA_VENDOR_ID, analyticsAvailable } from '@/consent/vendors';
import { readDeviceFamily } from '@/shell/deviceFamilyStore';
import { GUARD_CODES } from '@/shell/translateGuard';
import { FRAME_LINE, errorCause, errorFrame, sourceWord, translationState } from './errorSource';
import { scrubReport } from './scrubReport';
import { currentSecrets } from './secretSources';

// The bundler copies this module, and all it imports, into every chunk group
// that imports it statically. app/global-error.js therefore loads it with
// import(): its static import was a second copy on every page (measured,
// about 4.5 KB gzip).

export const MAX_REPORTS_PER_SESSION = 10;
export const MAX_GA_ONLY_PER_SESSION = 10;
export const MAX_MESSAGE = 300;
export const MAX_STACK = 4000;

const ENDPOINT = '/api/client-error';
const BUILD = process.env.NEXT_PUBLIC_BUILD_ID || 'dev';

// Counted per page lifetime, in memory: a reload starts again, consent
// changes do not.
let sent = 0;
let gaOnlySent = 0;
let seen = new Set();
let guardsReported = new Set();
let reporting = false;

const GA_ONLY_CAUSES = new Set(['resize_observer', 'cross_origin_script']);
const GA_ONLY_FRAMES = new Set(['extension', 'google_tag', 'translate']);

const active = () => analyticsAvailable() && isVendorAllowed(GA_VENDOR_ID);

/**
 * Drops what can identify a person or a room from error text: URL fragments
 * (`/remote#<room>` is the room secret), query strings and bridge passwords.
 * The same scrubber as the manual report (scrubReport.js), in its blunt mode:
 * an error message has no device text worth keeping. The room in this page's
 * address and the secrets the bridge registered go too, in whatever shape the
 * text holds them.
 */
export function scrubClientErrorText(text) {
  return scrubReport(text, [...currentSecrets(), window.location.hash.slice(1)], { bluntly: true });
}

// Errors thrown by Google's tag, by a browser extension or by this folder's own
// code are not reported. Only the TOP frame is tested, so an app callback that
// Google's code merely called still is. What works in production: the Google
// hosts and the extension schemes (frames carry the script URL). The
// `/src/analytics|reporting/` alternative matches only unbundled dev stacks,
// because production chunks are hashed. The loop
// guards that actually work in production are the `reporting` flag, the
// try/catch around fetch, and the signature and per-session limits.
const OWN_CODE = /\/src\/(analytics|reporting)\/|googletagmanager\.com|google-analytics\.com|(chrome|moz|safari-web)-extension:\/\//;

function firstFrame(stack) {
  return stack.split('\n').find(line => /^\s*at\s|@/.test(line))?.trim() ?? '';
}

// A V8 stack opens with 'Name: message' and may spread the message over more
// lines; only the frames are the app's own. Chrome/Edge frames start with
// 'at ', Firefox/Safari frames are 'name@url:line:col' (Safari also 'global
// code@…'): errorSource.js's FRAME_LINE.
const framesOnly = stack => stack.split('\n').filter(line => FRAME_LINE.test(line)).join('\n');

function browserFamily() {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  if (/Edg\//.test(ua)) return 'edge';
  if (/Firefox\//.test(ua)) return 'firefox';
  if (/Chrome\/|Chromium\//.test(ua)) return 'chrome';
  if (/Safari\//.test(ua)) return 'safari';
  return 'other';
}

/**
 * Reports one error. `kind` is one of the words listed at the top of this
 * file; only a 'connection' report carries the `device` fields (transport,
 * vid_pid, firmware, family, tuner, chip: what the connection trackers already
 * send to GA4). `filename` and `hasError` come from a window ErrorEvent: its
 * script URL, and whether it carried an error object at all. Both are read
 * here to pick the source class and never sent.
 */
export function reportClientError(error, { kind = 'error', route, device, filename = '', hasError } = {}) {
  if (reporting || !active()) return;
  reporting = true;
  try {
    const object = error && typeof error === 'object' ? error : null;
    // RTL-SDR mode: an error's free text can hold a file name or a frequency,
    // which never leaves (policy 3.11): no message, and no message in the
    // stack's first line. The frames stay, scrubbed as always.
    const family = readDeviceFamily();
    const sdrMode = family === 'rtlsdr';
    const rawStack = typeof object?.stack === 'string' ? object.stack : '';
    const stack = scrubClientErrorText(sdrMode ? framesOnly(rawStack) : rawStack).slice(0, MAX_STACK);
    if (OWN_CODE.test(firstFrame(stack))) return;
    const code = classifyError(object);
    const rawMessage = typeof object?.message === 'string' ? object.message : typeof error === 'string' ? error : '';
    // Classified from the raw text in the page; only the class words leave it.
    const pageHref = window.location.href;
    const facts = { name: code, message: rawMessage, stack: rawStack, filename, hasError: hasError ?? object !== null, pageHref };
    const cause = errorCause(facts);
    const frame = errorFrame(facts);
    const gaOnly = GA_ONLY_CAUSES.has(cause) || GA_ONLY_FRAMES.has(frame);
    // A connection failure has no stack: the device tells two apart. The
    // classes keep a frameless ResizeObserver loop from hiding a Worker crash.
    const signature = `${code}|${cause}|${frame}|${firstFrame(stack)}|${kind === 'connection' ? device?.vid_pid ?? '' : ''}`;
    if (seen.has(signature)) return;
    if (gaOnly ? gaOnlySent >= MAX_GA_ONLY_PER_SESSION : sent >= MAX_REPORTS_PER_SESSION) return;
    seen.add(signature);
    if (gaOnly) gaOnlySent += 1;
    else sent += 1;

    const where = sanitizeLocation(route ?? pageHref);
    const source = sourceWord({ cause, frame, family, translated: translationState() });
    track('app_error', { kind, code, route: where, build: BUILD, error_source: source });
    if (gaOnly) return;

    const body = {
      kind, code, route: where.slice(0, 200), build: BUILD, browser: browserFamily(), source,
      message: sdrMode ? '' : scrubClientErrorText(rawMessage).slice(0, MAX_MESSAGE),
      stack,
    };
    if (kind === 'connection') {
      for (const key of ['transport', 'vid_pid', 'firmware', 'family', 'tuner', 'chip']) if (device?.[key]) body[key] = device[key];
    }
    fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => { /* a failed report is not an error to report */ });
  } catch {
    /* reporting must never throw into the page */
  } finally {
    reporting = false;
  }
}

/**
 * One app_error (kind 'dom_guard', GA4 only, no POST) the first time per page
 * that src/shell/translateGuard.js absorbed a call of that kind. Its `error_source`
 * says whether a translator had marked the page. A hit is not proof of a
 * translator: extensions (Grammarly, Dark Reader, password managers) move
 * nodes the same way. Consent is checked here, as for every report.
 */
export function reportDomGuard(code) {
  if (!GUARD_CODES.includes(code) || guardsReported.has(code) || !active()) return;
  guardsReported.add(code);
  try {
    const source = sourceWord({ cause: 'dom_mutation', frame: 'none', family: readDeviceFamily(), translated: translationState() });
    track('app_error', { kind: 'dom_guard', code, route: sanitizeLocation(window.location.href), build: BUILD, error_source: source });
  } catch {
    /* reporting must never throw into the page */
  }
}

/** Unit tests only. */
export function resetClientErrorsForTests() {
  sent = 0;
  gaOnlySent = 0;
  seen = new Set();
  guardsReported = new Set();
  reporting = false;
}
