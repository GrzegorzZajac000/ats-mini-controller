import { expect, test } from '../../support/test.mjs';
import { openSignals, overrunSince, pair, saveOverrunBase, signalsInView, typeFrequency } from '../../support/sdr.mjs';

// Where pairing leaves the capture: VFO A (145.5 MHz) a quarter of 2.4 MS/s
// off DC (connect follows the VFO too).
const PAIRED_CENTRE_HZ = 144_900_000;

// The fake stick's own scenarios, seen through the app. `scanner`
// replaces the default antenna with what the scanner specs need: 144.800
// MHz always on, an NFM transmission on 145.625 MHz (a 1 kHz tone at 3 kHz
// deviation) keyed 2 s on in every 6, a short one on 145.350, and 147.000
// outside the capture. Keying runs on the stick's sample clock, and
// `rtlsdr.snapshot().carriers` says which carrier is on air, so the spec
// waits for a transmission instead of sleeping through one.
//
// The fake generates IQ on the page's own thread, next to the app's DSP: the
// FM carrier is rendered sample by sample while it is on, so the spec holds
// the fake's overrun to the bounds rds.spec.mjs uses, counted from after
// pairing (a fresh worker's first page loses ~280 000 samples pairing).

const STREAM_OK_FLOOR = 0.03; // the app's own "Dropping samples" line
const QUIET_FLOOR = 0.01;
const RATE = 2_400_000;
const NFM_HZ = 145_625_000;
// The NFM carrier is a line spectrum ±4 kHz wide: the finder may list a
// sideband line rather than the carrier itself.
const near = (list, hz, tolerance) => list.some(f => Math.abs(f - hz) <= tolerance);

async function carrierOn(rtlsdr, hz) {
  return (await rtlsdr.snapshot()).carriers.find(c => c.hz === hz).on;
}

test.describe('RTL-SDR: the fake stick\'s scenarios', () => {
  test.describe('scanner', () => {
    test.use({ rtlsdrScenario: 'scanner' });

    test('Signals in view follows the keyed transmitter on the stick\'s clock, and 10 quiet seconds keep the pace', async ({ page, rtlsdr }) => {
      test.setTimeout(90_000);
      await page.goto('/en');
      await pair(page);
      await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
      const paired = await saveOverrunBase(rtlsdr);
      const spin = await typeFrequency(page, '145.1M');
      await expect(spin).toHaveAttribute('aria-valuenow', '145100000');
      await openSignals(page);

      const listed = async hz => near(await signalsInView(page), hz, hz === NFM_HZ ? 5_000 : 2_000);
      await expect.poll(() => listed(144_800_000), { message: 'the steady 144.800 MHz carrier is never listed', timeout: 10_000 }).toBe(true);
      // 2 s on in every 6: within 7 s it has been on air.
      await expect.poll(() => listed(NFM_HZ), { message: '145.625 MHz is never listed', timeout: 7_000 }).toBe(true);
      expect(await listed(144_800_000)).toBe(true);
      const rows = (await signalsInView(page)).filter(f => Math.abs(f - NFM_HZ) <= 5_000);
      test.info().annotations.push({ type: 'NFM rows', description: rows.map(f => (f / 1e6).toFixed(4)).join(', ') });

      // Off on the stick's clock, then gone from the list, while 144.800 stays.
      await expect.poll(() => carrierOn(rtlsdr, NFM_HZ), { message: 'the fake never keyed 145.625 off', timeout: 3_000 }).toBe(false);
      await expect.poll(() => listed(NFM_HZ), { message: '145.625 MHz is still listed while off air', timeout: 3_000 }).toBe(false);
      expect(await carrierOn(rtlsdr, NFM_HZ), 'the list dropped 145.625 while it was on air').toBe(false);
      expect(await listed(144_800_000)).toBe(true);

      // The next transmission brings it back.
      await expect.poll(() => carrierOn(rtlsdr, NFM_HZ), { message: 'the fake never keyed 145.625 on again', timeout: 5_000 }).toBe(true);
      await expect.poll(() => listed(NFM_HZ), { message: '145.625 MHz is not listed on its next transmission', timeout: 2_000 }).toBe(true);

      // Read the fake's counters before the slow part.
      const quiet = await saveOverrunBase(rtlsdr);
      await page.waitForTimeout(10_000);
      const { lost, streamed } = await overrunSince(rtlsdr, quiet);
      test.info().annotations.push({ type: 'fake overrun, quiet 10 s', description: `${lost} of ${streamed} samples` });
      expect(lost, `the fake lost ${lost} of ${streamed} samples in 10 quiet seconds`).toBeLessThan(QUIET_FLOOR * RATE * 10);

      const total = await overrunSince(rtlsdr, paired);
      test.info().annotations.push({ type: 'fake overrun, since pairing', description: `${total.lost} of ${total.streamed} samples` });
      expect(total.lost, `the fake lost ${total.lost} of ${total.streamed} samples since pairing`).toBeLessThanOrEqual(STREAM_OK_FLOOR * total.streamed);
      expect(await listed(144_800_000)).toBe(true);
    });
  });
});
