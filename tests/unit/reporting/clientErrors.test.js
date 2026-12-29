import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveChoice, resetConsentForTests } from '@/consent/consentStore';
import { startAnalytics } from '@/analytics/track';
import { MAX_GA_ONLY_PER_SESSION, MAX_REPORTS_PER_SESSION, reportClientError, reportDomGuard, resetClientErrorsForTests, scrubClientErrorText } from '@/reporting/clientErrors';
import { isSourceWord } from '@/reporting/errorSource';
import { installTranslateGuard } from '@/shell/translateGuard';
import ClientErrorListener from '@/reporting/ClientErrorListener';
import { registerSecretSource } from '@/reporting/secretSources';
import { act, render } from '@testing-library/react';
import eventBus from '@/class/EventBus';
import { resetDeviceFamilyStore, setDeviceFamily } from '@/shell/deviceFamilyStore';

const dataLayer = () => (window.dataLayer ?? []).map(a => [...a]);
const appErrors = () => dataLayer().filter(a => a[0] === 'event' && a[1] === 'app_error');
const bodies = fetchMock => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
let fetchMock;

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
  window.localStorage.clear(); resetConsentForTests(); resetClientErrorsForTests();
  document.head.innerHTML = ''; document.body.innerHTML = '';
  window.dataLayer = undefined; window.gtag = undefined;
  fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
  vi.stubGlobal('fetch', fetchMock);
  window.history.replaceState(null, '', '/en');
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const consent = () => { saveChoice({ analytics: true }); startAnalytics(); };
// Dispatched errors are synthetic: preventDefault keeps the test runner from
// counting them as real uncaught exceptions.
const fireError = (error = new TypeError('boom')) => {
  const event = new ErrorEvent('error', { error, message: error.message, cancelable: true });
  window.dispatchEvent(event);
};
const swallow = event => event.preventDefault();
beforeEach(() => window.addEventListener('error', swallow));
afterEach(() => window.removeEventListener('error', swallow));
const fireRejection = reason => {
  const event = new Event('unhandledrejection');
  event.reason = reason;
  window.dispatchEvent(event);
};

describe('without analytics consent nothing leaves the page', () => {
  it('an uncaught error and an unhandled rejection call no fetch and write no dataLayer entry', () => {
    render(<ClientErrorListener />);
    fireError(); fireRejection(new Error('later'));
    reportClientError(new Error('direct'), { kind: 'render' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.dataLayer).toBeUndefined();
  });

  it('a refusal changes nothing', () => {
    saveChoice({ analytics: false });
    render(<ClientErrorListener />);
    fireError();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.dataLayer).toBeUndefined();
  });

  it('reportClientError before any mount is a no-op as well', () => {
    reportClientError(new Error('early'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('errors before consent do not use up the session limit or the signature', () => {
    render(<ClientErrorListener />);
    for (let i = 0; i < 20; i++) fireError(new Error(`n${i}`));
    act(() => consent());
    fireError(new TypeError('boom'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('with consent', () => {
  it('an uncaught error sends one request and one app_error with only kind, code, route, build, error_source', () => {
    consent();
    render(<ClientErrorListener />);
    fireError(new RangeError('SP9XYZ 7100 kHz'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/client-error');
    expect(init.method).toBe('POST');
    expect(init.headers['content-type']).toBe('application/json');
    expect(bodies(fetchMock)[0]).toMatchObject({ kind: 'error', code: 'RangeError', route: expect.stringMatching(/\/en$/) });
    const events = appErrors();
    expect(events).toHaveLength(1);
    const params = events[0][2];
    expect(Object.keys(params).sort()).toEqual(['build', 'code', 'error_source', 'kind', 'route']);
    // A class word, the same in GA4 and in the body; the message is in neither's source.
    expect(isSourceWord(params.error_source)).toBe(true);
    expect(params.error_source).toMatch(/^other\./);
    expect(bodies(fetchMock)[0].source).toBe(params.error_source);
    expect(JSON.stringify(dataLayer())).not.toMatch(/SP9XYZ|7100/);
  });

  it('an unhandled rejection is reported with kind rejection; a non-Error reason still has a safe code', () => {
    consent();
    render(<ClientErrorListener />);
    fireRejection(new URIError('x'));
    fireRejection('plain string');
    const sent = bodies(fetchMock);
    expect(sent[0]).toMatchObject({ kind: 'rejection', code: 'URIError' });
    expect(sent[1]).toMatchObject({ kind: 'rejection', code: expect.stringMatching(/^[A-Za-z][A-Za-z0-9]*$/) });
  });

  it('the route carries no fragment and no query', () => {
    consent();
    window.history.replaceState(null, '', '/en/remote?x=1#room123');
    render(<ClientErrorListener />);
    fireError();
    const raw = fetchMock.mock.calls[0][1].body + JSON.stringify(dataLayer());
    expect(raw).not.toContain('room123');
    expect(raw).not.toContain('x=1');
    expect(bodies(fetchMock)[0].route).toMatch(/\/en\/remote$/);
  });

  it('message and stack are scrubbed of fragments and query strings before they are sent, and are capped', () => {
    consent();
    const err = new Error(`failed https://site.test/remote#room123 and /a?token=abc ${'x'.repeat(500)}`);
    err.stack = `Error: ${err.message}\n    at f (https://site.test/_next/a.js?v=secret#frag:1:2)\n${'    at g (a.js:1:1)\n'.repeat(400)}`;
    reportClientError(err);
    const [body] = bodies(fetchMock);
    const text = body.message + body.stack;
    for (const leaked of ['room123', 'token=abc', 'v=secret', '#frag']) expect(text).not.toContain(leaked);
    expect(body.message.length).toBeLessThanOrEqual(300);
    expect(body.stack.length).toBeLessThanOrEqual(4000);
  });

  it('the message never reaches the dataLayer', () => {
    consent();
    reportClientError(new Error('callsign SP9XYZ'));
    expect(JSON.stringify(dataLayer())).not.toContain('SP9XYZ');
    expect(fetchMock.mock.calls[0][1].body).toContain('SP9XYZ');
  });

  it('50 identical errors give one request', () => {
    consent();
    render(<ClientErrorListener />);
    const mk = () => { const e = new TypeError('same'); e.stack = 'TypeError: same\n    at here (a.js:1:1)'; return e; };
    for (let i = 0; i < 50; i++) fireError(mk());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(appErrors()).toHaveLength(1);
  });

  it('50 different errors give at most 10 requests', () => {
    consent();
    render(<ClientErrorListener />);
    for (let i = 0; i < 50; i++) {
      const e = new Error('m'); e.stack = `Error: m\n    at fn${i} (a.js:${i}:1)`;
      fireError(e);
    }
    expect(fetchMock.mock.calls.length).toBeGreaterThan(0);
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(10);
    expect(appErrors().length).toBeLessThanOrEqual(10);
  });

  it('consent withdrawn mid-session stops sending at once', () => {
    consent();
    render(<ClientErrorListener />);
    const a = new Error('a'); a.stack = 'Error: a\n    at a (a.js:1:1)';
    fireError(a);
    saveChoice({ analytics: false });
    const b = new Error('b'); b.stack = 'Error: b\n    at b (b.js:1:1)';
    fireError(b);
    reportClientError(b);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a failing fetch is swallowed and does not report itself', async () => {
    consent();
    fetchMock.mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')));
    const seen = vi.fn();
    window.addEventListener('unhandledrejection', seen);
    render(<ClientErrorListener />);
    fireError();
    await new Promise(r => setTimeout(r, 0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(seen).not.toHaveBeenCalled();
    window.removeEventListener('unhandledrejection', seen);
  });

  it('errors thrown from the analytics or reporting code itself are not reported', () => {
    consent();
    render(<ClientErrorListener />);
    for (const file of ['/src/analytics/track.js', '/src/reporting/clientErrors.js', 'https://www.googletagmanager.com/gtag/js?id=G-1']) {
      const e = new Error('inside'); e.stack = `Error: inside\n    at x (${file}:1:1)`;
      fireError(e);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('removes its listeners on unmount', () => {
    consent();
    const { unmount } = render(<ClientErrorListener />);
    unmount();
    fireError();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('device fields', () => {
  it('only a connection report carries the device fields it is given', () => {
    consent();
    const device = { transport: 'usb', vid_pid: 'usb:6790:29987', firmware: 'official', junk: 'x' };
    reportClientError(new Error('lost'), { kind: 'connection', device });
    reportClientError(new Error('other'), { kind: 'error', device });
    const [conn, other] = bodies(fetchMock);
    expect(conn).toMatchObject({ transport: 'usb', vid_pid: 'usb:6790:29987', firmware: 'official' });
    expect(conn).not.toHaveProperty('junk');
    for (const key of ['transport', 'vid_pid', 'firmware']) expect(other).not.toHaveProperty(key);
    // GA4 gets the same five fields as for every error, whatever the kind.
    for (const [, , params] of appErrors()) expect(Object.keys(params).sort()).toEqual(['build', 'code', 'error_source', 'kind', 'route']);
  });
});

describe('the own-code filter looks at the top frame only', () => {
  it('drops an error thrown in Google code, keeps an app error that Google code called', () => {
    consent();
    const inGoogle = new Error('g'); inGoogle.stack = 'Error: g\n    at x (https://www.googletagmanager.com/gtag/js?id=G-1:1:1)\n    at app (https://site.test/_next/a.js:1:1)';
    const fromGoogle = new Error('a'); fromGoogle.stack = 'Error: a\n    at app (https://site.test/_next/a.js:1:1)\n    at x (https://www.googletagmanager.com/gtag/js?id=G-1:1:1)';
    reportClientError(inGoogle);
    reportClientError(fromGoogle);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(bodies(fetchMock)[0].message).toBe('a');
  });

  it('drops an error thrown in a browser extension, keeps an app error an extension called', () => {
    consent();
    const frames = [
      '    at h (chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/executors/200.js:1:761)',
      'h@moz-extension://0b1c2d3e-0000-4000-8000-000000000000/content.js:1:1',
      'h@safari-web-extension://ABCDEF/content.js:1:1',
    ];
    for (const [i, frame] of frames.entries()) {
      const inExtension = new TypeError(`ext${i}`);
      inExtension.stack = `TypeError: ext${i}\n${frame}\n    at app (https://site.test/_next/a.js:1:1)`;
      reportClientError(inExtension);
    }
    const fromExtension = new TypeError('app');
    fromExtension.stack = `TypeError: app\n    at app (https://site.test/_next/a.js:1:1)\n${frames[0]}`;
    reportClientError(fromExtension);
    expect(bodies(fetchMock).map(b => b.message)).toEqual(['app']);
    expect(appErrors()).toHaveLength(1);
  });
});

describe('scrubClientErrorText', () => {
  it('removes fragments and query strings and keeps the rest', () => {
    expect(scrubClientErrorText('at https://s.test/remote#room123 ok')).toBe('at https://s.test/remote ok');
    expect(scrubClientErrorText('GET /api/x?key=1&b=2 failed')).toBe('GET /api/x failed');
    expect(scrubClientErrorText('/p?a=1#frag')).toBe('/p');
    expect(scrubClientErrorText('what? really')).toBe('what? really');
    expect(scrubClientErrorText(undefined)).toBe('');
  });
});

describe('scrubClientErrorText and the bridge secrets', () => {
  const ROOM = 'Zu_9x-Lq2W7sTtB-3nKvYa';
  afterEach(() => window.history.replaceState(null, '', '/en'));

  it.each([
    ['a "Bad fragment" message', `Bad fragment #${ROOM}`],
    ['a bare fragment', `#${ROOM}`],
    ['the room in a sentence', `room ${ROOM}`],
  ])('with the room in the address bar, removes %s', (_name, text) => {
    window.history.replaceState(null, '', `/en/remote#${ROOM}`);
    expect(scrubClientErrorText(text)).not.toContain(ROOM);
  });

  it('removes a room from an encoded link, with no help from the address bar', () => {
    expect(scrubClientErrorText(`open https%3A%2F%2Fa.com%2Fen%2Fremote%23${ROOM} failed`)).not.toContain(ROOM);
  });

  it('removes a host password the pattern cannot recognise', () => {
    const password = 'my own host password 42';
    const off = registerSecretSource(() => [password]);
    try {
      expect(scrubClientErrorText(`auth failed for ${password}`)).not.toContain(password);
    } finally {
      off();
    }
  });

  it('a report sent from a room page carries the room nowhere', () => {
    consent();
    window.history.replaceState(null, '', `/en/remote#${ROOM}`);
    const err = new Error(`Bad fragment #${ROOM}`);
    err.stack = `Error: Bad fragment #${ROOM}\n    at f (a.js:1:1) room ${ROOM}`;
    reportClientError(err);
    expect(fetchMock.mock.calls[0][1].body).not.toContain(ROOM);
  });

  it('leaves ordinary text alone', () => {
    window.history.replaceState(null, '', `/en/remote#${ROOM}`);
    expect(scrubClientErrorText('Failed to open serial port')).toBe('Failed to open serial port');
  });
});

// RTL-SDR mode: an uncaught error's free text can hold a file name or a
// frequency ("Cannot read capture-7.100MHz.wav"), which the policy says never
// leaves. V8 repeats the message on the first line of `stack`, so that line
// goes too; the frames stay, scrubbed as before.
describe('RTL-SDR mode sends no free text', () => {
  const LEAKY = 'Cannot decode /Users/alex/SDR/capture-7100000Hz.wav at 145.500 MHz';
  const leaky = () => {
    const error = new Error(LEAKY);
    error.stack = `Error: ${LEAKY}\n    at decode (https://atsminiradio.com/_next/static/chunks/a.js:1:2)\n    at run (https://atsminiradio.com/_next/static/chunks/a.js:3:4)`;
    return error;
  };
  afterEach(() => resetDeviceFamilyStore());

  it('sends an empty message and no message text in the stack, keeping the frames', () => {
    setDeviceFamily('rtlsdr');
    consent();
    reportClientError(leaky(), { kind: 'error' });
    const [body] = bodies(fetchMock);
    expect(body.message).toBe('');
    const everything = JSON.stringify(body);
    for (const secret of ['capture-7100000Hz', '145.500', '/Users/alex']) expect(everything).not.toContain(secret);
    expect(body.stack).toMatch(/at decode \(/);
    expect(body.stack).toMatch(/at run \(/);
    expect(body.code).toBe('Error');
  });

  it('the ATS Mini keeps its (scrubbed) message', () => {
    consent();
    reportClientError(new TypeError('x is not a function'), { kind: 'error' });
    expect(bodies(fetchMock)[0].message).toBe('x is not a function');
  });

  it('a string reason in RTL-SDR mode sends no text either', () => {
    setDeviceFamily('rtlsdr');
    consent();
    reportClientError(LEAKY, { kind: 'rejection' });
    expect(JSON.stringify(bodies(fetchMock))).not.toContain('capture-7100000Hz');
  });

  it('Safari frames survive too, "global code@…" ones included', () => {
    setDeviceFamily('rtlsdr');
    consent();
    const error = new Error(LEAKY);
    error.stack = 'decode@https://atsminiradio.com/_next/static/chunks/a.js:1:2\nglobal code@https://atsminiradio.com/_next/static/chunks/b.js:3:4';
    reportClientError(error, { kind: 'error' });
    const [body] = bodies(fetchMock);
    expect(body.stack).toContain('decode@');
    expect(body.stack).toContain('global code@');
    expect(JSON.stringify(body)).not.toContain('capture-7100000Hz');
  });
});

// The source classes (errorSource.js): read from the error in the page, sent
// as fixed words only. A null-error ErrorEvent is what the browser fires for a
// ResizeObserver loop, a muted cross-origin script and a Worker's uncaught error.
const fireBare = ({ message = '', filename = '' } = {}) => {
  window.dispatchEvent(new ErrorEvent('error', { error: null, message, filename, cancelable: true }));
};
const sources = () => appErrors().map(([, , params]) => params.error_source);
const RESIZE = 'ResizeObserver loop completed with undelivered notifications.';
const WORKER_FILES = [
  `${window.location.origin}/_next/static/chunks/abc123.js`,
  `${window.location.origin}/_next/static/chunks/turbopack-worker-x.js#params=%5B%5D`,
];

describe('source classes', () => {
  afterEach(() => {
    resetDeviceFamilyStore();
    document.documentElement.classList.remove('translated-ltr');
  });

  it('a ResizeObserver loop is a GA4 count of resize_observer on the page, with no request', () => {
    consent();
    render(<ClientErrorListener />);
    fireBare({ message: RESIZE, filename: window.location.href });
    expect(sources()).toEqual(['resize_observer.page.ats.none']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a muted cross-origin "Script error." is a GA4 count only', () => {
    consent();
    render(<ClientErrorListener />);
    fireBare({ message: 'Script error.' });
    expect(sources()).toEqual(['cross_origin_script.none.ats.none']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(WORKER_FILES)('a Worker crash in RTL-SDR mode is worker_uncaught from a worker frame, and its text and URL stay in the page (%s)', filename => {
    setDeviceFamily('rtlsdr');
    consent();
    render(<ClientErrorListener />);
    fireBare({ message: 'Uncaught Error: decode failed at 7100 kHz', filename });
    expect(sources()).toEqual(['worker_uncaught.worker.rtlsdr.none']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [body] = bodies(fetchMock);
    expect(body).toMatchObject({ kind: 'error', code: 'Error', source: 'worker_uncaught.worker.rtlsdr.none', message: '' });
    const everything = JSON.stringify(dataLayer()) + fetchMock.mock.calls[0][1].body;
    for (const leaked of ['7100', 'decode failed', 'abc123', 'turbopack-worker', 'params']) expect(everything).not.toContain(leaked);
  });

  it('a stackless play() refusal is media_play, with its own error name as the code', () => {
    consent();
    render(<ClientErrorListener />);
    fireRejection(new DOMException("play() failed because the user didn't interact with the document first.", 'NotAllowedError'));
    expect(appErrors()[0][2]).toMatchObject({ kind: 'rejection', code: 'NotAllowedError', error_source: expect.stringMatching(/^media_play\./) });
  });

  it('a ResizeObserver loop no longer hides a later Worker crash on the same page', () => {
    consent();
    render(<ClientErrorListener />);
    fireBare({ message: RESIZE, filename: window.location.href });
    fireBare({ message: 'Uncaught Error: x', filename: WORKER_FILES[1] });
    expect(sources()).toEqual(['resize_observer.page.ats.none', 'worker_uncaught.worker.ats.none']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a page Chrome has translated is marked chrome, one Edge has translated edge', () => {
    consent();
    document.documentElement.classList.add('translated-ltr');
    reportClientError(new TypeError('a'));
    document.documentElement.classList.remove('translated-ltr');
    const marked = document.createElement('font');
    marked.setAttribute('_msttexthash', '123');
    document.body.append(marked);
    const b = new TypeError('b'); b.stack = 'TypeError: b\n    at b (b.js:1:1)';
    reportClientError(b);
    expect(sources().map(s => s.split('.')[3])).toEqual(['chrome', 'edge']);
    expect(bodies(fetchMock).map(body => body.source.split('.')[3])).toEqual(['chrome', 'edge']);
  });

  it('only a translator TOP frame makes a report GA-only: an app frame on a translated page is still sent', () => {
    consent();
    const inTranslator = new TypeError('t');
    inTranslator.stack = 'TypeError: t\n    at x (https://translate.googleapis.com/_/translate_http/_/js/main.js:1:2)\n    at app (http://localhost:3000/_next/static/chunks/a.js:1:1)';
    reportClientError(inTranslator);
    document.documentElement.classList.add('translated-ltr');
    const inApp = new DOMException("Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.", 'NotFoundError');
    inApp.stack = 'NotFoundError: x\n    at commit (http://localhost:3000/_next/static/chunks/b.js:1:1)';
    reportClientError(inApp, { kind: 'render' });
    expect(sources()).toEqual(['other.translate.ats.none', 'dom_mutation.app.ats.chrome']);
    expect(bodies(fetchMock).map(body => body.source)).toEqual(['dom_mutation.app.ats.chrome']);
  });

  it('a null-error event from an extension script is GA-only', () => {
    consent();
    render(<ClientErrorListener />);
    fireBare({ message: 'Uncaught TypeError: x', filename: 'chrome-extension://abcdef/content.js' });
    expect(sources()).toEqual(['other.extension.ats.none']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('page text never reaches the dataLayer or the source, whatever it says', () => {
    consent();
    render(<ClientErrorListener />);
    const tokens = [];
    for (let i = 0; i < 40; i++) {
      const token = `zq${Math.random().toString(36).slice(2, 10)}`;
      tokens.push(token);
      const message = [RESIZE, 'Script error.', `Uncaught Error: ${token}`, `${token} play() ${token}`][i % 4];
      if (i % 2) fireBare({ message: `${message} ${token}`, filename: i % 3 ? window.location.href : WORKER_FILES[0] });
      else fireRejection(new Error(`${token} ${message}`));
    }
    const ga = JSON.stringify(dataLayer());
    for (const token of tokens) expect(ga).not.toContain(token);
    for (const source of sources()) expect(isSourceWord(source)).toBe(true);
    for (const body of bodies(fetchMock)) expect(isSourceWord(body.source)).toBe(true);
  });
});

// The layout islands' boundaries (src/shell/IslandBoundary) report over
// EventBus; the listener turns the zone into one of two fixed kinds.
describe('island errors', () => {
  it('island:error becomes app_error kind render_header or render_footer, and an unknown zone plain render', () => {
    consent();
    render(<ClientErrorListener />);
    act(() => {
      eventBus.emit('island:error', { error: new TypeError('h'), zone: 'header' });
      eventBus.emit('island:error', { error: new RangeError('f'), zone: 'footer' });
      eventBus.emit('island:error', { error: new SyntaxError('x'), zone: '<script>' });
    });
    expect(appErrors().map(([, , p]) => p.kind)).toEqual(['render_header', 'render_footer', 'render']);
    expect(bodies(fetchMock).map(b => b.kind)).toEqual(['render_header', 'render_footer', 'render']);
  });

  it('without consent the listener does not hear it', () => {
    render(<ClientErrorListener />);
    eventBus.emit('island:error', { error: new TypeError('h'), zone: 'header' });
    expect(window.dataLayer).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// GA-only reports have their own cap; they never use up the POST cap that
// real errors need, and real errors never use up theirs.
describe('the GA-only cap', () => {
  it('12 ResizeObserver loops and a TypeError give exactly one request, the TypeError', () => {
    consent();
    render(<ClientErrorListener />);
    for (let i = 0; i < 12; i++) fireBare({ message: RESIZE, filename: window.location.href });
    fireError(new TypeError('real'));
    expect(bodies(fetchMock).map(b => b.message)).toEqual(['real']);
    expect(appErrors().filter(([, , p]) => p.error_source.startsWith('resize_observer.')).length).toBeLessThanOrEqual(MAX_GA_ONLY_PER_SESSION);
  });

  it('distinct GA-only reports stop at MAX_GA_ONLY_PER_SESSION and a real error after them is still sent', () => {
    consent();
    for (let i = 0; i < MAX_GA_ONLY_PER_SESSION + 5; i++) {
      // Distinct signatures (the error name), all ResizeObserver loops.
      reportClientError({ name: `Loop${i}`, message: RESIZE }, { kind: 'rejection' });
    }
    const gaOnly = appErrors().filter(([, , p]) => p.error_source.startsWith('resize_observer.'));
    expect(gaOnly.length).toBe(MAX_GA_ONLY_PER_SESSION);
    reportClientError(new TypeError('after'));
    expect(bodies(fetchMock).map(b => b.message)).toEqual(['after']);
  });

  it('a full POST cap does not stop GA-only counts', () => {
    consent();
    for (let i = 0; i < MAX_REPORTS_PER_SESSION + 3; i++) {
      const e = new Error('m'); e.stack = `Error: m\n    at fn${i} (a.js:${i}:1)`;
      reportClientError(e);
    }
    expect(fetchMock).toHaveBeenCalledTimes(MAX_REPORTS_PER_SESSION);
    reportClientError({ name: 'Loop', message: RESIZE }, { kind: 'rejection' });
    expect(sources().filter(s => s.startsWith('resize_observer.'))).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(MAX_REPORTS_PER_SESSION);
  });
});

// translateGuard.js counts what it absorbs; the listener turns the first hit
// of each kind into one GA4 app_error (kind dom_guard), after consent only.
describe('dom_guard', () => {
  let restore;
  afterEach(() => { restore?.(); restore = null; });
  const absorbRemove = () => { const lone = document.createElement('span'); document.body.removeChild(lone); };
  const absorbInsert = () => { const lone = document.createElement('span'); document.body.insertBefore(document.createElement('i'), lone); };
  const guardEvents = () => appErrors().filter(([, , p]) => p.kind === 'dom_guard').map(([, , p]) => p);
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  it('reportDomGuard sends each kind once per page, to GA4 only', () => {
    consent();
    reportDomGuard('removeChild'); reportDomGuard('removeChild'); reportDomGuard('insertBefore'); reportDomGuard('appendChild');
    expect(guardEvents().map(p => p.code)).toEqual(['removeChild', 'insertBefore']);
    for (const params of guardEvents()) {
      expect(Object.keys(params).sort()).toEqual(['build', 'code', 'error_source', 'kind', 'route']);
      expect(params.error_source).toBe('dom_mutation.none.ats.none');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('without consent nothing is sent and nothing is used up', () => {
    reportDomGuard('removeChild');
    expect(window.dataLayer).toBeUndefined();
    consent();
    reportDomGuard('removeChild');
    expect(guardEvents()).toHaveLength(1);
  });

  // The guard's count lives for the whole file, so other tests' hits may be
  // reported here too: the property is that this one is, and only after consent.
  // The rule: nothing from before consent is sent, not even later.
  it('a hit before consent is never sent; a hit after consent is', async () => {
    restore = installTranslateGuard();
    render(<ClientErrorListener />);
    absorbRemove();
    await flush();
    expect(window.dataLayer).toBeUndefined();
    act(() => consent());
    await flush();
    expect(guardEvents()).toEqual([]);
    absorbRemove();
    await flush();
    expect(guardEvents().map(p => p.code)).toEqual(['removeChild']);
  });

  it('the listener reports guard hits once per kind, only with consent', async () => {
    restore = installTranslateGuard();
    render(<ClientErrorListener />);
    act(() => consent());
    absorbRemove(); absorbRemove(); absorbInsert(); absorbInsert();
    await flush();
    expect(guardEvents().map(p => p.code).sort()).toEqual(['insertBefore', 'removeChild']);
  });

  it('after a withdrawal the listener reports no more hits', async () => {
    restore = installTranslateGuard();
    consent();
    render(<ClientErrorListener />);
    act(() => saveChoice({ analytics: false }));
    resetClientErrorsForTests();
    const before = (window.dataLayer ?? []).length;
    absorbInsert();
    await flush();
    expect((window.dataLayer ?? []).length).toBe(before);
  });
});
