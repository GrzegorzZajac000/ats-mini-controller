// @vitest-environment node
// The source classes of an automatic error report (src/reporting/errorSource.js):
// browser wording in, fixed words out. Messages below are the browsers' own.
import { describe, expect, it } from 'vitest';
import {
  CAUSES, FAMILIES, FRAMES, TRANSLATIONS, errorCause, errorFrame, isSourceWord, sourceWord, translationState,
} from '@/reporting/errorSource';

const PAGE = 'https://atsminiradio.com/en/firmware?x=1#room';
const SITE = 'https://atsminiradio.com';

describe('errorCause', () => {
  it.each([
    ['resize_observer', { message: 'ResizeObserver loop completed with undelivered notifications.', hasError: false }],
    ['resize_observer', { message: 'ResizeObserver loop limit exceeded', hasError: false }],
    ['cross_origin_script', { message: 'Script error.', hasError: false }],
    ['worker_uncaught', { message: 'Uncaught Error: x', hasError: false, filename: `${SITE}/_next/static/chunks/turbopack-worker-1.js#params=%5B%5D` }],
    ['worker_uncaught', { message: 'Uncaught TypeError: y', hasError: false, filename: `${SITE}/_next/static/chunks/abc.js` }],
    ['chunk_load', { name: 'ChunkLoadError', message: 'Loading chunk 123 failed.' }],
    ['chunk_load', { name: 'TypeError', message: 'Failed to fetch dynamically imported module: https://a/b.js' }],
    ['chunk_load', { name: 'TypeError', message: 'Importing a module script failed.' }],
    ['dom_mutation', { name: 'NotFoundError', message: "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node." }],
    ['dom_mutation', { name: 'NotFoundError', message: "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node." }],
    ['media_play', { name: 'NotAllowedError', message: "play() failed because the user didn't interact with the document first." }],
    ['media_play', { name: 'AbortError', message: 'The play() request was interrupted by a call to pause().' }],
    ['media_play', { name: 'NotAllowedError', message: 'The play method is not allowed by the user agent or the platform in the current context, possibly because the user denied permission.' }],
    ['wake_lock', { name: 'NotAllowedError', message: "Failed to execute 'request' on 'WakeLock': The requesting page is not visible" }],
    ['media_devices', { name: 'NotAllowedError', message: "Failed to execute 'getUserMedia' on 'MediaDevices': Permission denied" }],
    ['media_devices', { name: 'NotReadableError', message: 'Could not start audio source' }],
    ['clipboard', { name: 'NotAllowedError', message: "Failed to execute 'writeText' on 'Clipboard': Document is not focused." }],
    ['picture_in_picture', { name: 'NotAllowedError', message: "Failed to execute 'requestWindow' on 'DocumentPictureInPicture': Document PiP requires user activation" }],
    ['fullscreen', { name: 'TypeError', message: "Failed to execute 'requestFullscreen' on 'Element': Permissions check failed" }],
    ['device_picker', { name: 'NotFoundError', message: "Failed to execute 'requestPort' on 'Serial': No port selected by the user." }],
    ['device_io', { name: 'NetworkError', message: "Failed to execute 'open' on 'SerialPort': Failed to open serial port." }],
    ['device_io', { name: 'SecurityError', message: "Failed to execute 'getDevices' on 'USB': Access to the feature \"usb\" is disallowed by permissions policy." }],
    ['file_picker', { name: 'AbortError', message: "Failed to execute 'showDirectoryPicker' on 'Window': The user aborted a request." }],
    ['audio_context', { name: 'InvalidStateError', message: "Failed to execute 'resume' on 'AudioContext': Cannot resume a closed AudioContext." }],
    ['storage', { name: 'QuotaExceededError', message: "Failed to execute 'setItem' on 'Storage'" }],
    ['storage', { name: 'InvalidStateError', message: "Failed to execute 'transaction' on 'IDBDatabase': The database connection is closing." }],
    ['fetch', { name: 'TypeError', message: 'Failed to fetch' }],
    ['fetch', { name: 'TypeError', message: 'Load failed' }],
    ['none', { message: '', hasError: false }],
    ['none', { name: 'Error', message: '' }],
    ['other', { name: 'TypeError', message: "Cannot read properties of undefined (reading 'x')" }],
  ])('%s from %j', (cause, facts) => {
    expect(errorCause({ pageHref: PAGE, ...facts })).toBe(cause);
  });

  it('Safari words every NotAllowedError the same: those stay "other" (a documented blind spot)', () => {
    const safari = 'The request is not allowed by the user agent or the platform in the current context, possibly because the user denied permission.';
    expect(errorCause({ name: 'NotAllowedError', message: safari, pageHref: PAGE })).toBe('other');
  });

  it('"Uncaught" from the page itself, another site, a script outside the build, or with an error object, is not a Worker', () => {
    expect(errorCause({ message: 'Uncaught Error: x', hasError: false, filename: PAGE, pageHref: PAGE })).not.toBe('worker_uncaught');
    expect(errorCause({ message: 'Uncaught Error: x', hasError: true, filename: `${SITE}/_next/static/chunks/a.js`, pageHref: PAGE })).not.toBe('worker_uncaught');
    expect(errorCause({ message: 'Uncaught Error: x', hasError: false, filename: 'https://other.example/_next/static/chunks/w.js', pageHref: PAGE })).not.toBe('worker_uncaught');
    expect(errorCause({ message: 'Uncaught Error: x', hasError: false, filename: `${SITE}/sw.js`, pageHref: PAGE })).not.toBe('worker_uncaught');
    expect(errorCause({ message: 'Uncaught Error: x', hasError: false, filename: `${SITE}/en/guides`, pageHref: PAGE })).not.toBe('worker_uncaught');
  });

  it('a same-site blob is a Worker\'s; the documented blind spot: a main-thread `throw null` reads as one too', () => {
    expect(errorCause({ message: 'Uncaught Error: x', hasError: false, filename: `blob:${SITE}/0f1e2d3c`, pageHref: PAGE })).toBe('worker_uncaught');
    expect(errorCause({ message: 'Uncaught null', hasError: false, filename: `${SITE}/_next/static/chunks/a.js`, pageHref: PAGE })).toBe('worker_uncaught');
  });

  it('"Script error." with an error object is not the muted cross-origin kind', () => {
    expect(errorCause({ message: 'Script error.', hasError: true, pageHref: PAGE })).toBe('other');
  });
});

describe('errorFrame', () => {
  const frame = (stack, extra = {}) => errorFrame({ stack, pageHref: PAGE, ...extra });

  it('reads the first frame that has a URL, in V8, Firefox and Safari shapes', () => {
    expect(frame(`TypeError: a\n    at Array.map (<anonymous>)\n    at f (${SITE}/_next/static/chunks/a.js:1:2)`)).toBe('app');
    expect(frame(`f@${SITE}/_next/static/chunks/a.js:1:2\n@${SITE}/b.js:3:4`)).toBe('app');
    expect(frame(`global code@${SITE}/en/firmware?x=1:5:6`)).toBe('page');
    expect(frame(`    at ${SITE}/en/firmware:1:1`)).toBe('page');
  });

  it('a message line holding a URL is not a frame', () => {
    expect(frame('Error: failed https://translate.googleapis.com/x.js:1:2\n    at f (https://atsminiradio.com/_next/a.js:1:1)')).toBe('app');
  });

  it.each([
    ['extension', 'h@moz-extension://0b1c2d3e/content.js:1:1'],
    ['extension', '    at h (chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/executors/200.js:1:761)'],
    ['extension', 'h@safari-web-extension://ABCDEF/content.js:1:1'],
    ['extension', 'h@webkit-masked-url://hidden/:1:1'],
    ['google_tag', '    at x (https://www.googletagmanager.com/gtag/js?id=G-1:1:1)'],
    ['google_tag', '    at x (https://www.google-analytics.com/g/collect:1:1)'],
    ['translate', '    at x (https://translate.googleapis.com/_/translate_http/_/js/main.js:1:2)'],
    ['translate', '    at x (https://www.gstatic.com/_/translate_http/_/js/k=translate_http.tr.en_GB:1:2)'],
    ['translate', '    at x (https://atsminiradio-com.translate.goog/_next/static/chunks/a.js:1:2)'],
    ['other_origin', '    at x (https://cdn.example.com/lib.js:1:2)'],
    ['worker', `    at x (blob:${SITE}/0f1e2d3c:1:2)`],
    ['none', 'TypeError: no frames here'],
    ['none', ''],
  ])('%s: %s', (expected, stack) => {
    expect(frame(stack)).toBe(expected);
  });

  it('on the translate.goog proxy the app\'s own chunks are the app', () => {
    const proxyPage = 'https://atsminiradio-com.translate.goog/en?_x_tr_sl=en';
    expect(errorFrame({ stack: '    at f (https://atsminiradio-com.translate.goog/_next/static/chunks/a.js:1:2)', pageHref: proxyPage })).toBe('app');
  });

  it('without frames, a null-error event\'s filename decides: Worker, page, extension or none', () => {
    const bare = filename => errorFrame({ stack: '', filename, hasError: false, pageHref: PAGE });
    expect(bare(`${SITE}/_next/static/chunks/turbopack-worker-1.js#params=%5B%5D`)).toBe('worker');
    expect(bare(`${SITE}/_next/static/chunks/abc.js`)).toBe('worker');
    expect(bare(`${SITE}/en/firmware?x=1`)).toBe('page');
    expect(bare(`${SITE}/sw.js`)).toBe('app');
    expect(bare('chrome-extension://abc/content.js')).toBe('extension');
    expect(bare('')).toBe('none');
    // With an error object, the same chunk is the app's main thread.
    expect(errorFrame({ filename: `${SITE}/_next/static/chunks/abc.js`, hasError: true, pageHref: PAGE })).toBe('app');
  });
});

describe('translationState', () => {
  const doc = ({ classes = [], edge = false } = {}) => ({
    documentElement: { classList: { contains: name => classes.includes(name) } },
    querySelector: selector => (edge && selector === '[_msttexthash]' ? {} : null),
  });
  it.each([
    ['chrome', doc({ classes: ['translated-ltr'] }), { hostname: 'atsminiradio.com' }],
    ['chrome', doc({ classes: ['translated-rtl'] }), { hostname: 'atsminiradio.com' }],
    ['edge', doc({ edge: true }), { hostname: 'atsminiradio.com' }],
    ['proxy', doc({ classes: ['translated-ltr'] }), { hostname: 'atsminiradio-com.translate.goog' }],
    ['none', doc(), { hostname: 'atsminiradio.com' }],
    ['none', undefined, undefined],
  ])('%s', (expected, d, loc) => {
    expect(translationState(d, loc)).toBe(expected);
  });
});

describe('sourceWord and isSourceWord', () => {
  it('joins the four classes and falls back for anything off the lists', () => {
    expect(sourceWord({ cause: 'media_play', frame: 'none', family: 'rtlsdr', translated: 'chrome' })).toBe('media_play.none.rtlsdr.chrome');
    expect(sourceWord({ cause: 'SP9XYZ 7100 kHz', frame: '/Users/alex', family: 'x', translated: 'y' })).toBe('other.none.ats.none');
    expect(sourceWord()).toBe('other.none.ats.none');
  });

  it('accepts only words sourceWord can make', () => {
    expect(isSourceWord('resize_observer.page.ats.none')).toBe(true);
    for (const bad of ['resize_observer.page.ats', 'x.page.ats.none', 'other.page.ats.none.extra', 'other.page.ATS.none', '', null, 42]) {
      expect(isSourceWord(bad)).toBe(false);
    }
  });

  it('property: any text yields listed classes and a valid word that contains none of it', () => {
    const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .:/@()#?_-\'"\n';
    const random = length => Array.from({ length }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
    const vocabulary = new Set([...CAUSES, ...FRAMES, ...FAMILIES, ...TRANSLATIONS]);
    for (let i = 0; i < 1000; i++) {
      const facts = { name: random(8), message: random(1 + (i % 80)), stack: random(i % 200), filename: random(i % 40), hasError: i % 2 === 0, pageHref: PAGE };
      const cause = errorCause(facts);
      const frame = errorFrame(facts);
      expect(CAUSES).toContain(cause);
      expect(FRAMES).toContain(frame);
      const word = sourceWord({ cause, frame, family: 'ats', translated: 'none' });
      expect(isSourceWord(word)).toBe(true);
      for (const part of word.split('.')) expect(vocabulary.has(part)).toBe(true);
    }
  });
});
