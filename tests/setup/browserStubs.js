import { vi } from 'vitest';

// Browser APIs jsdom does not provide. Each stub is deliberately inert and
// controllable, so a test states the environment it needs instead of relying
// on whatever a real browser happened to report.

const mediaState = new Map();
const mediaLists = new Set();

/**
 * Set media-query results for the current test, e.g.
 * setMedia({ '(prefers-reduced-motion: reduce)': true }).
 * Matching MediaQueryList objects fire `change`.
 */
export function setMedia(entries) {
  for (const [query, matches] of Object.entries(entries)) mediaState.set(query, Boolean(matches));
  for (const mql of mediaLists) {
    const next = Boolean(mediaState.get(mql.media));
    if (next !== mql.matches) {
      mql.matches = next;
      mql.dispatchEvent(Object.assign(new Event('change'), { matches: next, media: mql.media }));
    }
  }
}

export function resetMedia() {
  mediaState.clear();
  mediaLists.clear();
}

function matchMedia(query) {
  const mql = new EventTarget();
  mql.media = query;
  mql.matches = Boolean(mediaState.get(query));
  mql.onchange = null;
  mql.addListener = cb => mql.addEventListener('change', cb);
  mql.removeListener = cb => mql.removeEventListener('change', cb);
  mediaLists.add(mql);
  return mql;
}

/** IntersectionObserver whose entries a test pushes with `trigger`. */
export class MockIntersectionObserver {
  static instances = new Set();
  constructor(callback, options = {}) {
    this.callback = callback;
    this.options = options;
    this.targets = new Set();
    MockIntersectionObserver.instances.add(this);
  }
  observe(target) { this.targets.add(target); }
  unobserve(target) { this.targets.delete(target); }
  disconnect() { this.targets.clear(); MockIntersectionObserver.instances.delete(this); }
  takeRecords() { return []; }
  /** entries: [{ target, isIntersecting, intersectionRatio? }] */
  trigger(entries) {
    this.callback(entries.map(e => ({ intersectionRatio: e.isIntersecting ? 1 : 0, ...e })), this);
  }
}

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

export function installBrowserStubs() {
  vi.stubGlobal('matchMedia', matchMedia);
  vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
  vi.stubGlobal('ResizeObserver', NoopResizeObserver);
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = function scrollIntoView() {};
  vi.stubGlobal('scrollTo', () => {});
  // No canvas in jsdom: canvas drawings (spectrum, waterfall) get no context.
  HTMLCanvasElement.prototype.getContext = () => null;
  // A test that reaches the network without saying so is a bug in the test.
  vi.stubGlobal('fetch', vi.fn(async input => {
    throw new Error(`Unmocked fetch in a unit test: ${typeof input === 'string' ? input : input?.url}`);
  }));
}
