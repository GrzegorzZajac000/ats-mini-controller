import { expect, test } from '../../support/test.mjs';
import { openRailSection, pair } from '../../support/sdr.mjs';

// The connect card's sample-rate choice (1.8 MS/s
// preselected, measured stable on the real stick) and the "Before you
// connect" box (tight under its heading, Zadig on the Windows tab only).

test.describe('the connect card', () => {
  test('connects at the preselected 1.8 MS/s without a choice', async ({ page, rtlsdr }) => {
    await page.goto('/en');
    const card = page.getByTestId('sdr-connect');
    const select = card.getByRole('combobox', { name: 'Sample rate' });
    await expect(select).toHaveValue('1800000');
    await pair(page, { rtlsdr, rate: null });
    expect(await rtlsdr.snapshot()).toMatchObject({ streaming: true, sampleRate: 1_800_000 });
  });

  // What the user SEES after a first pairing: the strip's
  // Rate readout and the Source panel's select say 1.8 MS/s.
  test('a freshly paired stick shows 1.8 MS/s in the strip and the Source panel', async ({ page, rtlsdr }) => {
    await page.goto('/en');
    await pair(page, { rtlsdr, rate: null });
    await expect(page.getByTestId('sdr-status-bar')).toContainText('1.8 MS/s');
    await openRailSection(page, 'Source');
    await expect(page.getByTestId('sdr-workspace').getByRole('combobox', { name: 'Sample rate', exact: true })).toHaveValue('1800000');
    expect(await rtlsdr.snapshot()).toMatchObject({ sampleRate: 1_800_000 });
  });

  test('connects at the rate chosen on the card', async ({ page, rtlsdr }) => {
    await page.goto('/en');
    await page.getByTestId('sdr-connect').getByRole('combobox', { name: 'Sample rate' }).selectOption('2048000');
    await pair(page, { rtlsdr, rate: null });
    expect(await rtlsdr.snapshot()).toMatchObject({ streaming: true, sampleRate: 2_048_000 });
  });

  test('"Before you connect": a tight gap under the heading, a roomier one above the Zadig button, Zadig on Windows only', async ({ page, rtlsdr }) => {
    await page.goto('/en');
    const help = page.locator('#sdr-driver-help');
    await help.getByRole('tab', { name: 'Windows' }).click();
    const zadig = help.getByRole('link', { name: /Zadig/ });
    await expect(zadig).toBeVisible();
    // The card's header row (the heading sits in a 40 px row): its bottom edge.
    const heading = await help.getByRole('heading', { name: 'Before you connect' }).locator('xpath=..').boundingBox();
    const tabs = await help.getByRole('tablist').boundingBox();
    const steps = await help.getByRole('tabpanel').locator('ol').boundingBox();
    const button = await zadig.boundingBox();
    const underHeading = tabs.y - (heading.y + heading.height);
    const aboveButton = button.y - (steps.y + steps.height);
    expect(underHeading).toBeLessThanOrEqual(8);
    expect(aboveButton).toBeGreaterThanOrEqual(16);
    expect(aboveButton).toBeGreaterThan(underHeading);
    for (const name of ['Linux', 'macOS', 'Android', 'ChromeOS']) {
      await help.getByRole('tab', { name }).click();
      await expect(help.getByRole('link', { name: /Zadig/ })).toHaveCount(0);
    }
  });
  // The tab of the visitor's system is the one selected
  // (UA-CH platform first), with no focus moved and no tab jump after load.
  for (const [platform, tab] of [['Linux', 'Linux'], ['macOS', 'macOS'], ['Chrome OS', 'ChromeOS'], ['Windows', 'Windows'], ['Fuchsia', 'Windows']]) {
    test(`"Before you connect" opens on the ${tab} tab for UA-CH platform "${platform}"`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      await page.addInitScript(value => {
        Object.defineProperty(Navigator.prototype, 'userAgentData', {
          configurable: true,
          get: () => ({ platform: value, mobile: false, brands: [], getHighEntropyValues: async () => ({}) }),
        });
      }, platform);
      await page.goto('/en');
      const help = page.locator('#sdr-driver-help');
      await expect(help.getByRole('tab', { name: tab, exact: true })).toHaveAttribute('aria-selected', 'true');
      await expect(help.getByRole('tab', { selected: true })).toHaveCount(1);
      // Nothing took focus.
      expect(await page.evaluate(() => document.activeElement === document.body || document.activeElement === null)).toBe(true);
    });
  }

  // Each feature icon sits by the FIRST line of its text,
  // also in a two-line item ("Decoders: CW, RTTY, …").
  test('the feature list icons line up with the first line of their text', async ({ page, rtlsdr }) => {
    void rtlsdr;
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/en');
    const items = page.getByTestId('sdr-connect').locator('[data-sdr-features] > li');
    await expect(items.first()).toBeVisible();
    const rows = await items.evaluateAll(list => list.map(li => {
      const icon = li.querySelector('svg').getBoundingClientRect();
      const text = li.querySelector('span');
      const range = document.createRange();
      range.selectNodeContents(text);
      const first = range.getClientRects()[0];
      const lines = Math.round(text.getBoundingClientRect().height / parseFloat(getComputedStyle(text).lineHeight));
      return { iconMid: icon.top + icon.height / 2, firstMid: first.top + first.height / 2, lines };
    }));
    expect(rows.some(r => r.lines > 1), 'at least one item wraps at 1280 px (else the check proves nothing)').toBe(true);
    for (const row of rows) expect(Math.abs(row.iconMid - row.firstMid)).toBeLessThanOrEqual(2);
  });
});

// A profile stored before the 1.8 MS/s default (no profileVersion) that
// still holds the old factory 2.4 MS/s, for a stick the browser already
// granted: the card preselects 1.8 MS/s (storedSampleRate) and the stick
// opens at it; the rest of the profile (VFO A) is kept.
test.describe('a stick with a profile from before the 1.8 MS/s default', () => {
  test.use({ rtlsdrConfig: { granted: true } });

  test('its old 2.4 MS/s factory default opens as 1.8 MS/s', async ({ page, rtlsdr, storage }) => {
    await storage.seed({
      'ats-mini-sdr-paired': JSON.stringify({ sticks: [{ vendorId: 0x0bda, productId: 0x2838, serialNumber: '00000001', label: 'Blog V4', tuner: 'R828D', lastUsed: '2026-10-01' }] }),
      'ats-mini-sdr-settings': JSON.stringify({ sticks: { '3034:10296:00000001': { sampleRate: 2_400_000, vfos: [{ freqHz: 145_250_000, mode: 'nfm' }] } } }),
    });
    await page.goto('/en');
    const card = page.getByTestId('sdr-connect');
    await expect(card.getByRole('button', { name: /^Connect .*Blog V4/ })).toBeVisible();
    await expect(card.getByRole('combobox', { name: 'Sample rate' })).toHaveValue('1800000');
    await pair(page, { rtlsdr, rate: null });
    expect(await rtlsdr.snapshot()).toMatchObject({ streaming: true, sampleRate: 1_800_000 });
    await expect(page.getByTestId('sdr-status-bar')).toContainText('1.8 MS/s');
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveAttribute('aria-valuenow', '145250000');
  });
});
