import { defineConfig, devices } from '@playwright/test';
import { disableFeaturesSwitch } from './e2e/support/chromiumFeatures.mjs';
import { fakeAudioFile } from './e2e/support/fakeAudio.mjs';

// Browser tests. Chromium only: the controller needs Web Serial / Web Bluetooth,
// which only Chromium ships; content pages get a manual Safari/Firefox pass.
//
// The suite runs against a PRODUCTION build (`next start`), not `next dev`:
// dev mode adds overlays, double-invokes effects and compiles on first hit,
// all of which make timing assertions lie. The build lives in its own distDir
// so it never clobbers the .next that `yarn build` and the OpenNext adapter use:
//
//   yarn e2e:build && yarn e2e
//
// No radio, no network: e2e/support/test.mjs installs a fake ATS Mini behind
// navigator.serial / navigator.bluetooth, blocks every external host and fails
// the test on any /api request a spec did not mock. The remote bridge specs
// (e2e/specs/bridge) add a signaling server inside this process
// (e2e/support/bridgeRelay.mjs) and guests in browser contexts of their own.

const PORT = Number(process.env.E2E_PORT ?? 3100);
const BASE_URL = `http://127.0.0.1:${PORT}`;
// E2E_DIST_DIR lets parallel work run against its own build (e.g.
// `.next-e2e-w`, built with the same flags as `yarn e2e:build`).
const DIST_DIR = process.env.E2E_DIST_DIR ?? '.next-e2e';

const desktop = { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } };
// The design frames are 1440 / 834 / 390 wide.
const tablet = { ...devices['Desktop Chrome'], viewport: { width: 834, height: 1194 }, hasTouch: true };
const mobile = { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } };

// No browser under test answers the host's media keys or headphones.
// Chromium registers a page's Media Session with the OS media controls
// (macOS Now Playing), so a Pause from outside (Bluetooth headphones send
// AVRCP Pause whenever another app's audio stops) paused an IQ file in
// whichever test played last (2026-11-02). Every project gets this switch;
// one that sets its own launchOptions must keep the feature in its switch
// (tests/unit/bridge/e2eHarness.test.js).
const HOST_MEDIA_KEYS_OFF = 'HardwareMediaKeyHandling';

// The remote bridge's host and guests share one browser: a fake microphone
// that plays a steady tone (e2e/support/fakeAudio.mjs) with no permission
// prompt, and WebRTC on raw host candidates (no mDNS names, loopback allowed),
// so two contexts connect on any machine without STUN. The mDNS feature goes
// into the same --disable-features switch as Playwright's own list: a second
// switch would replace that list (e2e/support/chromiumFeatures.mjs).
const bridgeBrowser = {
  permissions: ['microphone'],
  launchOptions: {
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${fakeAudioFile()}`,
      disableFeaturesSwitch('WebRtcHideLocalIpsWithMdns', HOST_MEDIA_KEYS_OFF),
      '--allow-loopback-in-peer-connection',
    ],
  },
};

const SPECS = 'specs/(shell|controller|content|i18n)/';
// specs/meta checks the fixtures themselves; one project is enough.

export default defineConfig({
  testDir: './e2e',
  testMatch: /\.spec\.mjs$/,
  outputDir: './test-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // A retry hides a flake; a flaky test is a failing test here.
  retries: 0,
  failOnFlakyTests: true,
  // A share of the cores, not Playwright's default half: a streaming page keeps two to three of them busy.
  workers: process.env.E2E_DEVICE ? 1 : process.env.CI ? 2 : '30%',
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  timeout: 30_000,
  expect: {
    timeout: 5_000,
    toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: 'disabled', caret: 'hide' },
  },
  snapshotPathTemplate: '{testDir}/__screenshots__/{projectName}/{testFilePath}/{arg}{ext}',
  use: {
    baseURL: BASE_URL,
    locale: 'en-US',
    timezoneId: 'UTC',
    colorScheme: 'dark',
    serviceWorkers: 'block',
    // Off by default: recording a trace roughly doubled a sweep test's CPU. To debug a failure, run it with E2E_TRACE=retain-on-failure.
    trace: process.env.E2E_TRACE || 'off',
    screenshot: 'only-on-failure',
    launchOptions: { args: [disableFeaturesSwitch(HOST_MEDIA_KEYS_OFF)] },
  },
  projects: process.env.E2E_DEVICE
    // A real radio on a serial port (e2e/device): one project, one worker.
    ? [{ name: 'device', testMatch: /device\/.*\.spec\.mjs$/, use: desktop, fullyParallel: false }]
    : [
      // specs/sdr: the RTL-SDR mode against e2e/support/fakeRtlsdr.mjs on desktop;
      // specs/sdr-tablet (834 x 1194, touch) and specs/sdr-phone (Pixel 7, 390 wide) are
      // its own projects, so the desktop pattern below must not match them (it needs "sdr/").
      { name: 'desktop-dark', testMatch: new RegExp(`(${SPECS}|specs/(a11y|motion|visual|meta|sdr)/).*\\.spec\\.mjs$`), use: desktop },
      { name: 'sdr-tablet', testMatch: /specs\/sdr-tablet\/.*\.spec\.mjs$/, use: tablet },
      { name: 'sdr-mobile', testMatch: /specs\/sdr-phone\/.*\.spec\.mjs$/, use: mobile },
      { name: 'desktop-light', testMatch: /specs\/(a11y|visual)\/.*\.spec\.mjs$/, use: { ...desktop, colorScheme: 'light' } },
      { name: 'tablet', testMatch: /specs\/(shell|visual)\/.*\.spec\.mjs$/, use: tablet },
      { name: 'mobile', testMatch: new RegExp(`(${SPECS}|specs/(a11y|visual)/).*\\.spec\\.mjs$`), use: mobile },
      { name: 'reduced-motion', testMatch: /specs\/motion\/.*\.spec\.mjs$/, use: { ...desktop, reducedMotion: 'reduce' } },
      // The remote bridge: host on desktop, guests opened by the specs; axe again in the light theme.
      { name: 'bridge', testMatch: /specs\/bridge\/.*\.spec\.mjs$/, use: { ...desktop, ...bridgeBrowser } },
      { name: 'bridge-light', testMatch: /specs\/bridge\/a11y\.spec\.mjs$/, use: { ...desktop, ...bridgeBrowser, colorScheme: 'light' } },
    ],
  webServer: {
    command: `yarn next start --port ${PORT} --hostname 127.0.0.1`,
    url: `${BASE_URL}/en`,
    env: { NEXT_DIST_DIR: DIST_DIR, NEXT_TELEMETRY_DISABLED: '1' },
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
