// App code (not a port).
//
// Where an automatic error report came from, as fixed words only. The error's
// text, stack and script URL are read HERE, in the page, and only the class
// words below leave it: the `error_source` parameter of GA4's app_error and the
// `source` field of the POST to /api/client-error. A leaf on purpose: it imports
// nothing, so the layout-level reporter (ClientErrorListener) pulls in no
// tracker and no SDR code (tests/unit/reporting/importBoundary.test.js).
//
// source = '<cause>.<frame>.<family>.<translated>', four fixed positions:
//
//   cause       what the browser said, matched against a closed table (CAUSES).
//               Unknown text is 'other', no text at all 'none'. Blind spot:
//               Safari words NotAllowedError the same for every API ("The
//               request is not allowed by the user agent…"), so play, clipboard
//               and the rest all fall to 'other' there.
//   frame       whose script threw (FRAMES): the first stack frame that has a
//               URL, else the ErrorEvent's filename. 'worker' = an ErrorEvent
//               without an error object whose filename is one of this site's
//               built scripts (/_next/static/…, or a blob it made): a Worker's
//               uncaught error, re-reported on window; 'none' = no frame at all
//               (stackless DOMException, a muted cross-origin "Script error.").
//   family      'ats' | 'rtlsdr': the device family the page was in.
//   translated  'chrome' (<html class="translated-ltr|rtl">), 'edge' (nodes
//               marked _msttexthash), 'proxy' (served through *.translate.goog)
//               or 'none'. Other translators leave no mark and read 'none'.
//
// The URL fragment (a Turbopack worker's `#params=…`, a room secret) is never
// read: only the origin and path of a URL decide its class.

// Tested in this order against "<name>: <message>"; the first match wins.
// Short on purpose (this ships in every page): each pattern holds only words
// the browsers' own messages use for that API.
const TABLE = [
  ['chunk_load', /chunk|dynamically imported|Importing a module/i],
  ['dom_mutation', /removeChild|insertBefore|appendChild|replaceChild|not a child/i],
  ['media_play', /\bplay\(|play method|didn.t interact/i],
  ['wake_lock', /wake ?lock/i],
  ['media_devices', /getUserMedia|enumerateDevices|setSinkId|selectAudioOutput|(audio|video) source|output device|device not found/i],
  ['clipboard', /clipboard|not focused/i],
  ['picture_in_picture', /picture.?in.?picture/i],
  ['fullscreen', /fullscreen/i],
  ['device_picker', /request(Port|Device)|No (port|device) selected/i],
  ['device_io', /SerialPort|'Serial'|USB|Bluetooth|GATT/],
  ['file_picker', /Picker|FileSystem|createWritable/],
  ['audio_context', /Audio(Context|Worklet|Node|Param|Buffer)|decodeAudio/],
  ['storage', /quota|storage|indexedDB|\bIDB[A-Z]/i],
  ['fetch', /fetch|^\w*:\s*Load failed$/i],
];

export const CAUSES = Object.freeze([
  'resize_observer', 'cross_origin_script', 'worker_uncaught', ...TABLE.map(row => row[0]), 'none', 'other',
]);
export const FRAMES = Object.freeze(['app', 'page', 'worker', 'extension', 'google_tag', 'translate', 'other_origin', 'none']);
export const FAMILIES = Object.freeze(['ats', 'rtlsdr']);
export const TRANSLATIONS = Object.freeze(['none', 'chrome', 'edge', 'proxy']);

const EXTENSION = /^[a-z-]*-extension:|^webkit-masked-url:/i;
const GOOGLE_TAG = /(^|\.)(googletagmanager\.com|google-analytics\.com|analytics\.google\.com)$/i;
const TRANSLATOR = /(^|\.)translate\.goog$|^translate(-pa)?\.googleapis\.com$|^translate\.google(\.[a-z]{2,3}){1,2}$/i;

// A stack line that is a frame, not the message: V8 'at …', Firefox/Safari
// 'fn@url:line:col' (Safari also 'global code@…', 'module code@…').
export const FRAME_LINE = /^\s*at\s|^[^@\s]*( code)?@\S+:\d+(:\d+)?\s*$/;
const URL_IN_FRAME = /(blob:[^\s()]+|[a-z][a-z0-9+.-]*:\/\/[^\s()]*)/i;
const POSITION = /(:\d+){1,2}$/;

function parse(href, base) {
  try {
    return new URL(href, base);
  } catch {
    return null;
  }
}

// Origin and path: a browser may or may not keep the page's query in an
// inline script's URL, and no script of this site lives at a page's path.
function samePage(url, page) {
  return Boolean(url && page) && url.origin === page.origin && url.pathname === page.pathname;
}

function sameSite(url, page) {
  return Boolean(url && page) && url.origin === page.origin;
}

function urlClass(href, pageHref) {
  if (EXTENSION.test(href)) return 'extension';
  const page = parse(pageHref);
  const url = parse(href);
  if (!url) return 'none';
  if (href.startsWith('blob:')) return sameSite(url, page) ? 'worker' : 'other_origin';
  if (sameSite(url, page)) return samePage(url, page) ? 'page' : 'app';
  if (GOOGLE_TAG.test(url.hostname)) return 'google_tag';
  if (TRANSLATOR.test(url.hostname) || (url.hostname === 'www.gstatic.com' && url.pathname.includes('/translate'))) return 'translate';
  return 'other_origin';
}

function firstFrameUrl(stack) {
  if (typeof stack !== 'string') return '';
  for (const line of stack.split('\n')) {
    if (!FRAME_LINE.test(line)) continue;
    const found = line.match(URL_IN_FRAME)?.[1];
    if (found) return found.replace(POSITION, '');
  }
  return '';
}

// One of this site's built scripts, or a blob it made: with no error object,
// a Worker's uncaught error re-reported on window. Blind spot: a main-thread
// `throw null` (or undefined) in an app chunk arrives the same way ("Uncaught
// null", no error object) and is filed as a Worker's. Rare; documented.
function isWorkerFile(filename, pageHref) {
  const url = parse(filename);
  return sameSite(url, parse(pageHref)) && (url.protocol === 'blob:' || url.pathname.startsWith('/_next/static/'));
}

/**
 * The cause class of an error. `hasError` is false only for an ErrorEvent that
 * carried no error object (muted script errors, ResizeObserver loops, Worker
 * errors); `filename` is that event's script URL.
 */
export function errorCause({ name = '', message = '', hasError = true, filename = '', pageHref = '' } = {}) {
  const text = typeof message === 'string' ? message : '';
  const label = `${typeof name === 'string' ? name : ''}: ${text}`;
  if (/ResizeObserver loop/i.test(text)) return 'resize_observer';
  if (!hasError && /^\s*Script error\.?\s*$/i.test(text)) return 'cross_origin_script';
  if (!hasError && /^Uncaught\b/.test(text) && isWorkerFile(filename, pageHref)) return 'worker_uncaught';
  for (const [cause, pattern] of TABLE) if (pattern.test(label)) return cause;
  return text.trim() ? 'other' : 'none';
}

/** The frame class: whose script the error came from. */
export function errorFrame({ stack = '', filename = '', hasError = true, pageHref = '' } = {}) {
  const top = firstFrameUrl(stack);
  if (top) return urlClass(top, pageHref);
  if (!filename) return 'none';
  const frame = urlClass(filename, pageHref);
  if (frame === 'app' && !hasError && isWorkerFile(filename, pageHref)) return 'worker';
  return frame;
}

/** Whether a page translator has visibly run on this document. */
export function translationState(doc = globalThis.document, loc = globalThis.location) {
  if (/\.translate\.goog$/i.test(loc?.hostname ?? '')) return 'proxy';
  const html = doc?.documentElement;
  if (html?.classList?.contains('translated-ltr') || html?.classList?.contains('translated-rtl')) return 'chrome';
  try {
    if (doc?.querySelector?.('[_msttexthash]')) return 'edge';
  } catch {
    /* a document without selectors support: no mark to read */
  }
  return 'none';
}

const pick = (value, list, fallback) => (list.includes(value) ? value : fallback);

/** The one `source` word, from the four classes; anything off the lists falls back. */
export function sourceWord({ cause, frame, family, translated } = {}) {
  return [
    pick(cause, CAUSES, 'other'),
    pick(frame, FRAMES, 'none'),
    pick(family, FAMILIES, 'ats'),
    pick(translated, TRANSLATIONS, 'none'),
  ].join('.');
}

/** For the server side: whether a received value is one of the words sourceWord makes. */
export function isSourceWord(value) {
  if (typeof value !== 'string') return false;
  const parts = value.split('.');
  return parts.length === 4
    && CAUSES.includes(parts[0])
    && FRAMES.includes(parts[1])
    && FAMILIES.includes(parts[2])
    && TRANSLATIONS.includes(parts[3]);
}
