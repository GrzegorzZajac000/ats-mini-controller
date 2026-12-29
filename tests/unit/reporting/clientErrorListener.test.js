import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import eventBus from '@/class/EventBus';
import { saveChoice, resetConsentForTests } from '@/consent/consentStore';

// The listener layer on its own: reportClientError is replaced by a spy, so
// its own consent check cannot hide a listener that is installed too early.
const report = vi.hoisted(() => vi.fn());
const guard = vi.hoisted(() => vi.fn());
vi.mock('@/reporting/clientErrors', () => ({ reportClientError: report, reportDomGuard: guard }));

import ClientErrorListener from '@/reporting/ClientErrorListener';
import { installTranslateGuard } from '@/shell/translateGuard';

const swallow = event => event.preventDefault();
const fireError = () => {
  const error = new TypeError('boom');
  window.dispatchEvent(new ErrorEvent('error', { error, message: error.message, cancelable: true }));
};
const fireRejection = () => {
  const event = new Event('unhandledrejection');
  event.reason = new Error('later');
  window.dispatchEvent(event);
};

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-TEST000000');
  window.localStorage.clear(); resetConsentForTests(); report.mockClear(); guard.mockClear();
  window.addEventListener('error', swallow);
});
afterEach(() => { window.removeEventListener('error', swallow); vi.unstubAllEnvs(); });

describe('ClientErrorListener installs itself only behind analytics consent', () => {
  it('undecided: an error and an unhandled rejection never reach reportClientError', () => {
    render(<ClientErrorListener />);
    fireError(); fireRejection();
    expect(report).not.toHaveBeenCalled();
  });

  it('refused: the same', () => {
    saveChoice({ analytics: false });
    render(<ClientErrorListener />);
    fireError(); fireRejection();
    expect(report).not.toHaveBeenCalled();
  });

  it('with consent: both reach reportClientError (the spy can see calls)', () => {
    saveChoice({ analytics: true });
    render(<ClientErrorListener />);
    fireError(); fireRejection();
    expect(report.mock.calls.map(([, options]) => options.kind)).toEqual(['error', 'rejection']);
  });
});

describe('the translate guard count reaches the reporter only behind consent', () => {
  let restore;
  beforeEach(() => { restore = installTranslateGuard(); });
  afterEach(() => restore());
  const absorb = () => document.body.removeChild(document.createElement('span'));
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  it('undecided and refused: a guard hit never reaches reportDomGuard', async () => {
    const { unmount } = render(<ClientErrorListener />);
    absorb();
    await flush();
    unmount();
    saveChoice({ analytics: false });
    render(<ClientErrorListener />);
    absorb();
    await flush();
    expect(guard).not.toHaveBeenCalled();
  });

  it('with consent a hit reaches it, outside the DOM call; after unmount none does', async () => {
    saveChoice({ analytics: true });
    const { unmount } = render(<ClientErrorListener />);
    guard.mockClear();
    absorb();
    expect(guard).not.toHaveBeenCalled();
    await flush();
    expect(guard).toHaveBeenCalledWith('removeChild');
    unmount();
    guard.mockClear();
    absorb();
    await flush();
    expect(guard).not.toHaveBeenCalled();
  });
});

describe('island errors (src/shell/IslandBoundary) reach the reporter only behind consent', () => {
  const island = () => eventBus.emit('island:error', { error: new TypeError('i'), zone: 'header' });

  it('undecided and refused: never', () => {
    const { unmount } = render(<ClientErrorListener />);
    island();
    unmount();
    saveChoice({ analytics: false });
    render(<ClientErrorListener />);
    island();
    expect(report).not.toHaveBeenCalled();
  });

  it('with consent: with the zone as a fixed kind; after unmount: never', () => {
    saveChoice({ analytics: true });
    const { unmount } = render(<ClientErrorListener />);
    island();
    expect(report).toHaveBeenCalledWith(expect.any(TypeError), { kind: 'render_header' });
    unmount();
    report.mockClear();
    island();
    expect(report).not.toHaveBeenCalled();
  });
});

describe('what the listener hands over from an ErrorEvent', () => {
  it('an event without an error object passes its message, its script URL and hasError false', () => {
    saveChoice({ analytics: true });
    render(<ClientErrorListener />);
    window.dispatchEvent(new ErrorEvent('error', { error: null, message: 'Script error.', filename: '', cancelable: true }));
    window.dispatchEvent(new ErrorEvent('error', { error: 0, message: 'Uncaught 0', filename: 'http://localhost:3000/a.js', cancelable: true }));
    expect(report.mock.calls).toEqual([
      ['Script error.', { kind: 'error', filename: '', hasError: false }],
      ['Uncaught 0', { kind: 'error', filename: 'http://localhost:3000/a.js', hasError: true }],
    ]);
  });
});
