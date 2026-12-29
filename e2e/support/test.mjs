import AxeBuilder from '@axe-core/playwright';
import { test as base, expect } from '@playwright/test';
import { EIBI_TEXT } from '../fixtures/eibi.mjs';
import { installFakeRadio, RADIO_SCENARIOS } from './fakeRadio.mjs';
import { installFakeRtlsdr, RTLSDR_SCENARIOS } from './fakeRtlsdr.mjs';

// Shared fixtures for every spec. Import `test`/`expect` from here, never from
// @playwright/test directly, so the guards below always run.
//
//   consoleGuard  (auto) page errors, console.error, React hydration warnings
//                 and next-intl MISSING_MESSAGE fail the test at teardown.
//                 `consoleGuard.allow(/pattern/)` for a test that provokes one.
//   network       (auto) an /api/* request no spec mocked fails the test, and
//                 so does any request to another host (aborted). Specs mock
//                 through `api`, or `context.route()` for an external host.
//   api           response mocks for the app's own endpoints, registered on the
//                 context so they also cover popups (Document PiP).
//   storage       localStorage seeded before any page script runs. By default
//                 the Welcome dialog is marked seen and the cookie banner is
//                 out of the way (a refusal is stored, as if chosen just now);
//                 `storage.seed({…})` to change, `test.use({ consentState:
//                 'none' })` for a first visit that sees the banner.
//   radio         (auto) a fake ATS Mini behind navigator.serial/bluetooth
//                 (./fakeRadio.mjs). Pick the firmware with
//                 `test.use({ radioScenario: 'monster' })`, tweak it with
//                 `radioConfig`; drive and inspect it through `radio`.
//   rtlsdr        (opt-in) a fake RTL-SDR stick behind navigator.usb
//                 (./fakeRtlsdr.mjs), with the RTL-SDR family selected before
//                 the first load. `test.use({ rtlsdrScenario: 'lost' })`,
//                 `rtlsdrConfig` to tweak it, `rtlsdrFamily: false` to start on
//                 the ATS page; inspect and drive it through `rtlsdr`.
//   axe           WCAG 2.2 AA scan helper.
//
// The guards and the mocks are also exported (watchConsole, guardNetwork,
// mockApi, scanAxe, expectQuiet), so a spec that opens a second browser
// context gets the same strictness there (e2e/support/bridge.mjs).

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

// src/consent/consentStore.js CONSENT_KEY and its record. Repeated here because
// this file is plain Node and that module is not (it imports './vendors'
// without an extension); e2e/specs/shell/consent.spec.mjs reads the key back
// from a real page, so a rename there fails loudly.
const CONSENT_KEY = 'ats-mini-cookie-consent';
const refusalNow = () => JSON.stringify({
  analytics: false, vendors: [], consentId: null, version: 1, decidedAt: Date.now(), seenVersion: 1,
});

/** A refusal stored before any page script runs, for a browser context the fixtures do not own (bridge guests). */
export const seedConsentRefusal = target => target.addInitScript(({ key, value }) => {
  try {
    if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value);
  } catch { /* storage disabled */ }
}, { key: CONSENT_KEY, value: refusalNow() });

const HYDRATION = /hydrat|did not match|server rendered HTML/i;

/**
 * The console guard for any page: page errors, console.error, hydration
 * warnings and MISSING_MESSAGE are collected in `problems`; `allow(re)`
 * excuses a message a test provokes on purpose. `origin`: the app's origin.
 */
export function watchConsole(page, origin) {
  const problems = [];
  const allowed = [];
  const isAllowed = text => allowed.some(re => re.test(text));
  // Chrome logs every failed load. The two the `network` guard already
  // reports (a blocked external host, an unmocked /api call) would only be
  // reported twice; any other failed load (a 404 asset) is a real error.
  const reportedByNetworkGuard = msg => {
    if (!/^Failed to load resource/.test(msg.text())) return false;
    const url = msg.location()?.url;
    if (!url) return false;
    const u = new URL(url);
    return u.origin !== origin || (u.pathname.startsWith('/api/') && /status of 599/.test(msg.text()));
  };
  page.on('pageerror', err => {
    if (!isAllowed(err.message)) problems.push(`pageerror: ${err.message}`);
  });
  page.on('console', msg => {
    const text = msg.text();
    if (isAllowed(text) || reportedByNetworkGuard(msg)) return;
    if (msg.type() === 'error') problems.push(`console.error: ${text}`);
    else if (msg.type() === 'warning' && (HYDRATION.test(text) || /MISSING_MESSAGE/.test(text))) {
      problems.push(`console.warn: ${text}`);
    }
  });
  return { allow: re => allowed.push(re), problems };
}

/**
 * The network guard for any browser context: a request to another host is
 * aborted and recorded in `blocked`, an /api request nothing mocked answers
 * 599 and is recorded in `unmocked`. Register it before any mock: Playwright
 * runs the most recently added route first.
 */
export async function guardNetwork(context, origin) {
  const unmocked = [];
  const blocked = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      blocked.push(url.href);
      return route.abort('blockedbyclient');
    }
    if (url.pathname.startsWith('/api/')) {
      unmocked.push(`${route.request().method()} ${url.pathname}${url.search}`);
      return route.fulfill({ status: 599, body: 'unmocked in e2e' });
    }
    return route.fallback();
  });
  return { blocked, unmocked };
}

/** The `api` mocks for any browser context, with the requests every page makes already mocked. */
export async function mockApi(context, consoleGuard) {
  const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const api = {
    /** 200 shows the Sponsors link, 403 hides it (the WAF geo rule), 'abort' = offline. */
    async sponsorsAccess(status = 200) {
      // A refused probe is logged by Chrome as a failed load; expected here.
      if (status !== 200) consoleGuard.allow(/status of (403|404)|ERR_FAILED/);
      await context.route('**/sponsors-access.txt', route =>
        status === 'abort' ? route.abort('failed') : route.fulfill({ status, body: status === 200 ? 'ok\n' : '' }));
    },
    async eibi({ status = 200, body = EIBI_TEXT } = {}) {
      await context.route('**/api/eibi', route => route.fulfill({
        status,
        contentType: 'text/plain; charset=utf-8',
        headers: { 'last-modified': 'Sun, 20 Sep 2026 00:00:00 GMT' },
        body: status === 200 ? body : 'upstream error',
      }));
    },
    /** Any endpoint: `api.mock('/api/solar', { json: {...} })` or `{ status: 503 }`. */
    async mock(path, { status = 200, json: data, body, contentType } = {}) {
      await context.route(`**${path}*`, route => route.fulfill(
        data !== undefined ? { ...json(data), status } : { status, body: body ?? '', contentType },
      ));
    },
    /**
     * Hold matching requests until `release()`, to assert loading states
     * deterministically. Resolves each held request with `respond`.
     */
    async gate(path, respond) {
      const held = [];
      let open = false;
      await context.route(`**${path}*`, async route => {
        if (open) return respond(route);
        held.push(route);
      });
      return {
        get pending() { return held.length; },
        async release() {
          open = true;
          await Promise.all(held.splice(0).map(respond));
        },
      };
    },
  };
  // Requests every page makes on load.
  await api.sponsorsAccess(200);
  await api.eibi();
  // Asked once an official radio is confirmed (the firmware update notice).
  // No releases by default, so no notice; a spec mocks its own list.
  await api.mock('/api/firmware-releases', { json: [] });
  return api;
}

/**
 * Resolves once every finite CSS animation and transition on the page has
 * ended (bounded by `timeoutMs`; looping ones, such as a spinner, are left
 * alone). A scan in the middle of a sheet's slide or a menu's fade measures
 * half-faded colours: axe-core 4.14 reads them as low contrast.
 */
export async function settleAnimations(page, timeoutMs = 2000) {
  await page.evaluate(ms => Promise.race([
    Promise.all(document.getAnimations()
      .filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
      .map(animation => animation.finished.catch(() => {}))),
    new Promise(resolve => setTimeout(resolve, ms)),
  ]), timeoutMs);
}

/** WCAG 2.2 AA scan of any page, optionally scoped, of the page at rest; resolves with the violations (empty when clean). */
export async function scanAxe(page, { include, exclude, disableRules = [] } = {}) {
  await settleAnimations(page);
  let builder = new AxeBuilder({ page }).withTags(WCAG_TAGS).disableRules(disableRules);
  for (const sel of [].concat(include ?? [])) builder = builder.include(sel);
  for (const sel of [].concat(exclude ?? [])) builder = builder.exclude(sel);
  const { violations } = await builder.analyze();
  return violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, targets: v.nodes.map(n => n.target.join(' ')) }));
}

/** At teardown, when every assertion passed: no console problem, no unmocked /api call, no external host. */
export function expectQuiet({ consoleGuard, network }) {
  expect(consoleGuard.problems, 'browser console reported errors').toEqual([]);
  expect(network.unmocked, 'the page called /api endpoints the spec did not mock').toEqual([]);
  expect(network.blocked, 'the page called external hosts the spec did not mock').toEqual([]);
}

export const test = base.extend({
  consoleGuard: [async ({ page, baseURL }, provide, testInfo) => {
    const guard = watchConsole(page, new URL(baseURL).origin);
    await provide(guard);
    if (testInfo.status === 'passed') {
      expect(guard.problems, 'browser console reported errors').toEqual([]);
    }
  }, { auto: true }],

  network: [async ({ context, baseURL }, provide, testInfo) => {
    const guard = await guardNetwork(context, new URL(baseURL).origin);
    await provide(guard);
    if (testInfo.status === 'passed') {
      expect(guard.unmocked, 'the page called /api endpoints the spec did not mock').toEqual([]);
      expect(guard.blocked, 'the page called external hosts the spec did not mock').toEqual([]);
    }
  }, { auto: true }],

  api: [async ({ context, network, consoleGuard }, provide) => {
    void network; // ordering: the catch-all must be registered first
    await provide(await mockApi(context, consoleGuard));
  }, { auto: true }],

  // 'refused' (default): the banner is out of the way, so no existing spec has
  // to know it exists. 'none': a first visit, the banner shows.
  consentState: ['refused', { option: true }],

  storage: [async ({ page, consentState }, provide) => {
    let n = 0;
    // Each seed is its own init script and runs ONCE per browser context (a
    // marker key records it), so a reload keeps whatever the page itself wrote
    // since, exactly as for a real visitor. `null` removes a key.
    const seed = async values => {
      await page.addInitScript(({ values, marker }) => {
        try {
          if (window.localStorage.getItem(marker)) return;
          for (const [k, v] of Object.entries(values)) {
            if (v === null) window.localStorage.removeItem(k);
            else window.localStorage.setItem(k, v);
          }
          window.localStorage.setItem(marker, '1');
        } catch { /* storage disabled: the app must cope, and some specs test that */ }
      }, { values, marker: `__e2e:seed:${n++}` });
    };
    await seed({ 'ats-mini-welcome-dismissed': 'true' });
    if (consentState !== 'none') await seed({ [CONSENT_KEY]: refusalNow() });
    await provide({
      /** Merge values in before the next navigation; `null` removes a key. */
      seed,
      /** The page's localStorage, without the fixture's own marker keys. */
      async dump() {
        return page.evaluate(() => Object.fromEntries(
          Object.keys(localStorage).filter(k => !k.startsWith('__e2e:')).map(k => [k, localStorage.getItem(k)]),
        ));
      },
    });
  }, { auto: true }],

  radioScenario: ['official238', { option: true }],
  radioConfig: [{}, { option: true }],

  radio: [async ({ page, radioScenario, radioConfig }, provide) => {
    if (!(radioScenario in RADIO_SCENARIOS)) throw new Error(`Unknown radio scenario "${radioScenario}"`);
    const config = { ...RADIO_SCENARIOS[radioScenario], ...radioConfig };
    await page.addInitScript({ content: `(${installFakeRadio.toString()})(window, ${JSON.stringify(config)});` });
    const call = (method, ...args) => page.evaluate(([m, a]) => window.__fakeRadio[m](...a), [method, args]);
    await provide({
      /** Radio-side view: band, mode, frequencyHz, volume, memory, logOn, connectedVia… */
      snapshot: () => call('snapshot'),
      /** Everything the app wrote to the radio, concatenated. */
      written: () => call('written'),
      writes: () => call('writes'),
      clearWrites: () => call('clearWrites'),
      /** How many `$` memory dumps the radio has actually answered. */
      dumps: () => call('dumps'),
      /** Wait until the app has written `expected` (string: substring; RegExp: match). */
      async expectWritten(expected, options) {
        const poll = expect.poll(() => call('written'), { message: `radio never received ${expected}`, ...options });
        if (expected instanceof RegExp) await poll.toMatch(expected);
        else await poll.toContain(expected);
      },
      /** Change what the radio reports (voltage, stations, noise, volume, streaming) and send a frame. */
      set: values => call('set', values),
      push: text => call('push', text),
      /** Store a slot on the radio itself ({ slot, band, hz, mode, name? }), silently, as its Memory menu does. */
      storeOnRadio: m => call('storeOnRadio', m),
      unplug: () => call('unplug'),
    });
  }, { auto: true }],

  rtlsdrScenario: ['blogV4', { option: true }],
  rtlsdrConfig: [{}, { option: true }],
  rtlsdrFamily: [true, { option: true }],

  rtlsdr: async ({ page, storage, rtlsdrScenario, rtlsdrConfig, rtlsdrFamily }, provide) => {
    if (!(rtlsdrScenario in RTLSDR_SCENARIOS)) throw new Error(`Unknown RTL-SDR scenario "${rtlsdrScenario}"`);
    const config = { ...RTLSDR_SCENARIOS[rtlsdrScenario], ...rtlsdrConfig };
    await page.addInitScript({ content: `(${installFakeRtlsdr.toString()})(window, ${JSON.stringify(config)});` });
    // An init script, so it must be registered before the spec's first page.goto (fixture setup
    // always is); seeded once per context, like every seed: a switch back to ATS survives a reload.
    if (rtlsdrFamily) await storage.seed({ 'ats-mini-device-family': 'rtlsdr' });
    const call = (method, ...args) => page.evaluate(([m, a]) => window.__fakeRtlsdr[m](...a), [method, args]);
    await provide({
      /** The stick decoded from its registers: sampleRate, centreHz, tuner {loHz, input, gains}, gpio, biasTee… */
      snapshot: () => call('snapshot'),
      /** Control requests by kind, bulk transfers and bytes, opens, resets, picker calls. */
      counters: () => call('counters'),
      /** Every distinct control request the app made. */
      requests: () => call('requests'),
      /** Pull the stick out / plug it back in. */
      disconnect: () => call('disconnect'),
      plugIn: () => call('plugIn'),
      /**
       * Change the antenna or the bus ({ carriers, noiseLsb, throughput }), or arm
       * the unplug again ({ lostAfterMs }: that long after the next bulk transfer,
       * once; 0 disarms it). The 'lost' scenario unplugs once by itself.
       */
      set: values => call('set', values),
      /** Wait until the stick's RF centre is within `tolerance` Hz of `hz`. */
      async expectCentre(hz, { tolerance = 1000, ...options } = {}) {
        await expect.poll(async () => Math.abs((await call('snapshot')).centreHz - hz), {
          message: `the stick never tuned to ${hz} Hz`,
          ...options,
        }).toBeLessThanOrEqual(tolerance);
      },
    });
  },

  axe: async ({ page }, provide) => {
    /** Scan (optionally scoped) and return violations; rules can be disabled per call. */
    await provide({ scan: options => scanAxe(page, options) });
  },
});

export { expect };
