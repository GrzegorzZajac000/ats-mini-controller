import { devices } from '@playwright/test';
import { createBridgeRelay } from './bridgeRelay.mjs';
import { installRtcProbe } from './rtcProbe.mjs';
import { expect, expectQuiet, guardNetwork, mockApi, scanAxe, seedConsentRefusal, test as base, watchConsole } from './test.mjs';

// Fixtures for the remote bridge specs (e2e/specs/bridge). Import `test` and
// `expect` from here; everything in ./test.mjs (page = the host, radio, api,
// storage, axe, the guards) still applies.
//
//   relay   (auto) the signaling server: the real RoomCore behind
//           routeWebSocket (./bridgeRelay.mjs), attached to the host's
//           context and to every guest's. `test.use({ relayOptions })` sets
//           its version, iceServers and turnError.
//   guests  guests.open({ device }) → { context, page, consoleGuard, network, api }:
//           a guest browser in its own context, 'phone' (Pixel 7 at 390 × 844,
//           an Android user agent) or 'desktop' (1440 × 900), with the same
//           console and network guards as `page`. Closed at teardown.
//   guest   the first guest, opened on first use; `test.use({ guestDevice })`.
// The host's context and every guest's carry ./rtcProbe.mjs.

export const GUEST_DEVICES = {
  phone: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } },
  desktop: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
};

export const test = base.extend({
  relayOptions: [{}, { option: true }],
  guestDevice: ['phone', { option: true }],

  relay: [async ({ context, relayOptions }, provide) => {
    const relay = createBridgeRelay(relayOptions);
    await relay.attach(context);
    await installRtcProbe(context);
    await provide(relay);
    relay.dispose();
  }, { auto: true }],

  guests: async ({ browser, baseURL, colorScheme, relay }, provide, testInfo) => {
    const origin = new URL(baseURL).origin;
    const opened = [];
    await provide({
      async open({ device = 'phone' } = {}) {
        const context = await browser.newContext({
          ...GUEST_DEVICES[device], baseURL, locale: 'en-US', timezoneId: 'UTC', colorScheme, serviceWorkers: 'block',
        });
        const network = await guardNetwork(context, origin);
        await relay.attach(context);
        await installRtcProbe(context);
        // A guest's page is a first visit: without a stored choice the cookie banner would sit over it.
        await seedConsentRefusal(context);
        const page = await context.newPage();
        const consoleGuard = watchConsole(page, origin);
        const api = await mockApi(context, consoleGuard);
        const guest = { context, page, consoleGuard, network, api };
        opened.push(guest);
        return guest;
      },
    });
    for (const guest of opened) await guest.context.close();
    if (testInfo.status === 'passed') for (const guest of opened) expectQuiet(guest);
  },

  guest: async ({ guests, guestDevice }, provide) => {
    await provide(await guests.open({ device: guestDevice }));
  },
});

export { expect, scanAxe };
