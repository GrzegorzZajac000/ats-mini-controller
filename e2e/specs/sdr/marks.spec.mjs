import { expect, test } from '../../support/test.mjs';
import { openOutputTab, pair, typeFrequency } from '../../support/sdr.mjs';

// The burst marks against the fake stick's `scanner` antenna:
// 144.800 MHz always on, 145.625 MHz NFM keyed 2 s on / 4 s off, 145.350
// MHz keyed 1 s on / 5 s off (e2e/support/fakeRtlsdr.mjs). After the
// detector's 5 s warm-up, the keyed 145.625 makes a mark within 3 s of a
// key-up, the steady 144.800 never does; the Events tab lists the mark with
// its UTC time; a click on the mark on the waterfall tunes VFO A there; axe
// finds nothing on the Events tab.

const NFM_HZ = 145_625_000;
const STEADY_HZ = 144_800_000;
// Where pairing leaves the capture: a quarter of 2.4 MS/s below VFO A.
const PAIRED_CENTRE_HZ = 144_900_000;
const CAPTURE_HZ = 2_400_000;
// The detector's warm-up after the first frame, with room for the pairing.
const WARMUP_MS = 6_000;

async function carrierOn(rtlsdr, hz) {
  return (await rtlsdr.snapshot()).carriers.find(c => c.hz === hz).on;
}

/** The Events grid's rows: { time, freqHz, source }. */
async function eventRows(page) {
  const grid = page.getByRole('grid', { name: 'Events' });
  return grid.locator('tr[data-mark-id]').evaluateAll(rows => rows.map(row => ({
    time: row.cells[0].textContent,
    freqHz: Number(row.getAttribute('data-freq-hz')),
    source: row.cells[4].textContent,
  })));
}

const bursts = (rows, hz, tolerance = 5_000) => rows.filter(row => row.source === 'Burst' && Math.abs(row.freqHz - hz) <= tolerance);

test.describe('RTL-SDR: burst marks and the Events tab', () => {
  test.use({ rtlsdrScenario: 'scanner', viewport: { width: 1440, height: 900 } });

  test('a keyed channel makes a mark within 3 s of its key-up, a steady carrier none; Events lists it in UTC; a click on the mark tunes there', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    await page.waitForTimeout(WARMUP_MS);
    // The Output section is open for good on a desktop.
    await openOutputTab(page, /^Events/);

    // Wait for 145.625 to be off the air, then for its next key-up.
    await expect.poll(() => carrierOn(rtlsdr, NFM_HZ), { message: '145.625 never went quiet', timeout: 10_000, intervals: [50] }).toBe(false);
    await expect.poll(() => carrierOn(rtlsdr, NFM_HZ), { message: '145.625 never keyed up', timeout: 10_000, intervals: [50] }).toBe(true);
    const keyedAt = Date.now();
    const before = bursts(await eventRows(page), NFM_HZ).length;
    await expect.poll(async () => bursts(await eventRows(page), NFM_HZ).length, { message: 'no mark for the key-up', timeout: 3_000, intervals: [100] })
      .toBeGreaterThan(before);
    expect(Date.now() - keyedAt).toBeLessThanOrEqual(3_000);

    // Listed with its UTC time (the key-up's, to the second or two).
    const [mark] = bursts(await eventRows(page), NFM_HZ);
    expect(mark.time).toMatch(/^\d\d:\d\d:\d\d$/);
    const utc = new Date(keyedAt).toISOString().slice(11, 19);
    const seconds = text => text.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
    expect(Math.abs(seconds(mark.time) - seconds(utc))).toBeLessThanOrEqual(2);
    expect(Math.abs(mark.freqHz - NFM_HZ)).toBeLessThanOrEqual(2_000);
    // The steady carrier is baseline: never a burst.
    expect(bursts(await eventRows(page), STEADY_HZ)).toEqual([]);
    expect(await axe.scan({ include: '[data-testid="sdr-output-bar"]' })).toEqual([]);

    // On the waterfall: freeze it, then find the mark under the mouse (its
    // tip names it) down the column at its frequency, and click it.
    await page.getByRole('button', { name: 'Freeze' }).click();
    const canvas = page.getByTestId('sdr-waterfall-row').locator('canvas');
    const box = await canvas.boundingBox();
    const x = box.x + ((NFM_HZ - (PAIRED_CENTRE_HZ - CAPTURE_HZ / 2)) / CAPTURE_HZ) * box.width;
    const hover = page.getByTestId('sdr-waterfall-hover');
    let markY = null;
    for (let y = box.y + 2; y < box.y + box.height - 2 && markY === null; y += 4) {
      await page.mouse.move(x, y);
      await page.waitForTimeout(40);
      const text = (await hover.count()) > 0 ? await hover.textContent() : '';
      if (/^Burst · 145\.62\d MHz · \d\d:\d\d:\d\d UTC/.test(text)) markY = y;
    }
    expect(markY, 'no mark tip down the 145.625 MHz column').not.toBeNull();
    await page.mouse.click(x + 3, markY);
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveAttribute('aria-valuenow', String(NFM_HZ));

    // A click on a row of the Events list tunes there too
    // (like Signals in view), snapped to the VFO's step. Away first.
    await page.getByRole('button', { name: 'Freeze' }).click();
    await typeFrequency(page, '144.500');
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveAttribute('aria-valuenow', '144500000');
    const grid = page.getByRole('grid', { name: 'Events' });
    const row = grid.locator('tr[data-mark-id]').filter({ hasText: 'Burst' }).filter({ hasText: /145\.62/ }).first();
    await row.locator('td').first().click();
    await expect.poll(async () => Math.abs(Number(await page.getByRole('spinbutton', { name: 'VFO A frequency' }).getAttribute('aria-valuenow')) - NFM_HZ), { message: 'the Events row did not tune' })
      .toBeLessThanOrEqual(6_250);
  });
});
