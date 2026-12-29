import { expect, test } from '../../support/test.mjs';
import { openRailSection, pair, typeFrequency } from '../../support/sdr.mjs';

// Where pairing leaves the capture: VFO A (145.5 MHz) a quarter of 2.4 MS/s
// off DC (connect follows the VFO too).
const PAIRED_CENTRE_HZ = 144_900_000;

// RDS end to end: the fake stick's `rds` scenario adds an FM
// broadcast at 98.8 MHz whose composite carries a 19 kHz pilot and an RDS
// subcarrier (PI 3201, PS "RADIO 98", PTY 10, RadioText). The app decodes
// the active WFM VFO with src/sdr/rds/ and shows it in the Output bar's RDS
// tab.
//
// At the default 2.4 MS/s. The fake generates IQ on the page's own thread,
// next to the app's DSP, so its pacing was measured first (2026-10-15, one
// worker): from the end of pairing on, through the recentre, the retune and
// 2 × 10 s of streaming, the rds scenario in WFM with RDS on, RDS off and
// NFM, and blogV4 with and without the FM station, all delivered 2.405 MS/s
// with 0 samples overrun. Pairing itself overran ~280 000 samples in the
// first test a fresh worker runs, whatever the scenario (blogV4 too): a cold
// page, not this feature, so the count starts after pairing. Several
// browsers streaming at once on a loaded machine do fall behind (1.9 % once,
// this file's two tests in parallel), so they run one after the other, the
// exact count is noted, and the loss is held under the 3 % the app itself
// reports as "Dropping samples" over the busy span of test 1 (pairing to
// the last mode change), under 1 % over test 2's quiet 10 s window.

const RT = 'Now playing: The Artist';
const STREAM_OK_FLOOR = 0.03;
const QUIET_FLOOR = 0.01;

/** Overrun samples against what streamed, at most `floor` of it; the count goes in the report. */
async function expectFakeKeptUp(rtlsdr, from, floor) {
  const { bulk } = await rtlsdr.counters();
  const lost = bulk.overrunSamples - from.overrunSamples;
  const streamed = (bulk.bytes - from.bytes) / 2;
  test.info().annotations.push({ type: 'fake overrun', description: `${lost} of ${streamed} samples` });
  expect(lost, `the fake lost ${lost} of ${streamed} samples`).toBeLessThanOrEqual(floor * streamed);
}

/**
 * Pair, tune 99.0 MHz (the capture follows to 99.6 MHz, a
 * quarter of the rate off the VFO), tune the station 200 kHz below (inside
 * the capture, off DC), WFM, and open the RDS tab. `start` is the fake's
 * counters once paired.
 */
async function tuneStation(page, rtlsdr) {
  await page.goto('/en');
  await pair(page);
  await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
  const start = (await rtlsdr.counters()).bulk;
  await typeFrequency(page, '99.0M');
  await rtlsdr.expectCentre(99_600_000);
  const spin = await typeFrequency(page, '98.8M');
  await expect(spin).toHaveAttribute('aria-valuenow', '98800000');
  // Still the same capture: an NCO move, no recentre (the DC remover sits at 0 Hz).
  await rtlsdr.expectCentre(99_600_000);
  // The mode shortcut, from outside the field.
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('w');
  const bar = page.getByTestId('sdr-output-bar');
  // The Output section is open for good on desktop: its tab.
  await bar.getByRole('tab', { name: 'RDS', exact: true }).click();
  await expect(bar.getByRole('tab', { name: 'RDS' })).toHaveAttribute('aria-selected', 'true');
  return { bar, start };
}

test.describe('RTL-SDR: RDS', () => {
  test.use({ rtlsdrScenario: 'rds' });
  test.describe.configure({ mode: 'default' });

  test('decodes the station, renames PTY 10 for the Americas, and says why when RDS is off or the mode is not WFM', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    const { bar, start } = await tuneStation(page, rtlsdr);
    await expect(bar.getByText('RADIO 98', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(bar.getByText('PI 3201', { exact: true })).toBeVisible();
    await expect(bar.getByText('PTY · Pop Music', { exact: true })).toBeVisible();
    await expect(bar.getByText(RT, { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(bar.getByText(/^Quality \d+ % · [\d.]+ groups\/s · PLL locked$/)).toBeVisible({ timeout: 10_000 });
    // Reading material, not announcements.
    expect(await bar.getByText('RADIO 98', { exact: true }).evaluate(el => !!el.closest('[aria-live], [role="status"], [role="alert"]'))).toBe(false);

    // Same decode, the RBDS names.
    await openRailSection(page, 'Radio');
    const region = page.getByTestId('sdr-settings-rail').getByRole('combobox', { name: 'RDS region', exact: true });
    await region.selectOption({ label: 'Americas (RBDS)' });
    await expect(bar.getByText('PTY · Country', { exact: true })).toBeVisible({ timeout: 5_000 });
    await expect(bar.getByText('RADIO 98', { exact: true })).toBeVisible();

    await region.selectOption({ label: 'Off' });
    await expect(bar.getByText('RDS is off for VFO A. Turn it on in Radio → RDS.')).toBeVisible();
    await expect(bar.getByText('RADIO 98', { exact: true })).toHaveCount(0);

    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('n');
    await expect(bar.getByText('RDS rides WFM broadcasts. Switch VFO A to WFM to read it.')).toBeVisible();

    // From paired to here: both retunes, the decode, the region and mode changes.
    await expectFakeKeptUp(rtlsdr, start, STREAM_OK_FLOOR);
  });

  test('a retune clears the station at once and coming back decodes it again; out of the capture it is not decoded; 10 s with RDS on keeps the pace', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    const { bar } = await tuneStation(page, rtlsdr);
    await expect(bar.getByText('RADIO 98', { exact: true })).toBeVisible({ timeout: 10_000 });

    // Read the fake's own counters before calling anything slow.
    const before = (await rtlsdr.counters()).bulk;
    await page.waitForTimeout(10_000);
    await expectFakeKeptUp(rtlsdr, before, QUIET_FLOOR);
    await expect(bar.getByText('RADIO 98', { exact: true })).toBeVisible();

    // 500 kHz up, still inside the capture: no station there, so no stale PS.
    await typeFrequency(page, '99.3M');
    await expect(bar.getByText('Listening for RDS…')).toBeVisible({ timeout: 2_000 });
    await expect(bar.getByText('RADIO 98', { exact: true })).toHaveCount(0);
    await typeFrequency(page, '98.8M');
    await expect(bar.getByText('RADIO 98', { exact: true })).toBeVisible({ timeout: 10_000 });

    // Free tuning past the capture's edge (99.6 MHz ± 1.2 MHz): the capture
    // stays, the VFO is silent and not demodulated, and the tab says why
    // instead of listening for a station it cannot hear.
    await openRailSection(page, 'Radio');
    await page.locator('#sdr-radio-tuning').selectOption('free');
    await typeFrequency(page, '101.5M');
    await expect(bar.getByText('VFO A is outside the capture, so it is not decoded. Re-centre on it to read RDS.')).toBeVisible();
    await expect(bar.getByText('RADIO 98', { exact: true })).toHaveCount(0);
    await expect(bar.getByText('Listening for RDS…')).toHaveCount(0);
    await rtlsdr.expectCentre(99_600_000);
  });
});
