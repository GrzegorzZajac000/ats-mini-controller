import { expect, test } from '../../support/test.mjs';
import { pair, typeFrequency } from '../../support/sdr.mjs';

// The mouse on the waterfall against the fake stick
// (e2e/support/fakeRtlsdr.mjs): a click tunes as on the spectrum, an old
// row tunes to the frequency it shows after the view moved, the hover
// readout names the row's UTC time, Shift+click adds a VFO; the clock ruler
// labels the rows with UTC times.

// Where pairing leaves the capture: VFO A (145.5 MHz) a quarter of 2.4 MS/s
// off DC. The view is the whole capture.
const PAIRED_CENTRE_HZ = 144_900_000;
const CAPTURE_HZ = 2_400_000;
const STEP_HZ = 12_500;

/** The waterfall canvas's box (the row's canvas column, not its axes). */
const waterBox = page => page.getByTestId('sdr-waterfall-row').locator('canvas').boundingBox();

test.describe('RTL-SDR mode: the waterfall under the mouse', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a click tunes; after a pan an old row tunes to its own frequency; the hover says when; Shift+click adds a VFO', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    const spin = page.getByRole('spinbutton', { name: 'VFO A frequency' });
    await expect(spin).toHaveAttribute('aria-valuenow', '145500000');

    // The clock ruler fills in as the rows come: UTC times, no "Now", no "s ago".
    const ticks = page.getByTestId('sdr-time-axis').locator('[data-time-tick]');
    await expect.poll(() => ticks.count(), { message: 'the ruler never labelled a row', timeout: 15_000 }).toBeGreaterThan(0);
    await expect(ticks.first()).toHaveText(/^\d\d:\d\d:\d\d$/);
    await expect(page.getByTestId('sdr-time-axis')).not.toContainText(/Now|ago/);

    // A click on a fresh row at the 145.8 MHz carrier's x tunes VFO A there.
    // The view is the capture round 144.9 MHz: 145.8 sits 7/8 across.
    const across = (hz, lo) => (hz - lo) / CAPTURE_HZ;
    let box = await waterBox(page);
    await page.mouse.click(box.x + box.width * across(145_800_000, PAIRED_CENTRE_HZ - CAPTURE_HZ / 2), box.y + 6);
    await expect.poll(async () => Math.abs(Number(await spin.getAttribute('aria-valuenow')) - 145_800_000)).toBeLessThanOrEqual(STEP_HZ);

    // Zoom in round the carrier (the axis wheel zooms round the pointer):
    // the view is 1.2 MHz wide, 145.8 MHz still 7/8 across.
    const section = page.getByTestId('sdr-spectrum-section');
    const axis = page.getByTestId('sdr-freq-axis');
    const axisBox = await axis.boundingBox();
    await page.mouse.move(axisBox.x + axisBox.width * 0.875, axisBox.y + axisBox.height / 2);
    await page.mouse.wheel(0, -100);
    await expect(section).toContainText('1.2 MHz of 2.4 MHz');
    const bar = page.getByRole('scrollbar', { name: 'Visible spectrum window' });
    const zoomedCentre = Number(await bar.getAttribute('aria-valuenow'));
    const zoomedLo = zoomedCentre - 600_000;
    await typeFrequency(page, '145.5M');
    await expect(spin).toHaveAttribute('aria-valuenow', '145500000');
    // Rows in the zoomed view, then a pan: a tenth of the view down.
    await page.waitForTimeout(3_000);
    await bar.focus();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(async () => Number(await bar.getAttribute('aria-valuenow'))).toBeLessThan(zoomedCentre);
    const pannedCentre = Number(await bar.getAttribute('aria-valuenow'));
    expect(zoomedCentre - pannedCentre).toBeGreaterThan(50_000);

    // 60 px down: a row from before the pan. Its 145.8 MHz is where the
    // zoomed view drew it; today's view would put 145.8 elsewhere.
    box = await waterBox(page);
    const oldX = box.x + box.width * ((145_800_000 - zoomedLo) / 1_200_000);
    const oldY = box.y + 60;
    await page.mouse.move(oldX, oldY);
    const hover = page.getByTestId('sdr-waterfall-hover');
    await expect(hover).toBeVisible();
    await expect(hover).toContainText(/14[5-6]\.\d{4} MHz/);
    await expect(hover).toContainText(/\d\d:\d\d:\d\d UTC · \d+ s ago/);
    const shown = Number((await hover.textContent()).match(/(\d+\.\d{4}) MHz/)[1]) * 1e6;
    expect(Math.abs(shown - 145_800_000), 'the hover reads the old row through its own view').toBeLessThan(5_000);
    await page.mouse.click(oldX, oldY);
    await expect.poll(async () => Math.abs(Number(await spin.getAttribute('aria-valuenow')) - 145_800_000), {
      message: 'the old row did not tune to the frequency it shows',
    }).toBeLessThanOrEqual(STEP_HZ);

    // Shift+click adds VFO B there.
    const tune = page.getByTestId('sdr-tune-section');
    await expect(tune.getByRole('tab', { name: /^VFO B\b/ })).toHaveCount(0);
    box = await waterBox(page);
    await page.keyboard.down('Shift');
    await page.mouse.click(box.x + box.width * 0.3, box.y + 8);
    await page.keyboard.up('Shift');
    await expect(tune.getByRole('tab', { name: /^VFO B\b/ })).toHaveCount(1);
    await expect(page.getByRole('spinbutton', { name: 'VFO B frequency' })).toBeVisible();
  });

  test('the waterfall\'s pointer is a crosshair and its readout keeps to the page', async ({ page, rtlsdr }) => {
    test.setTimeout(45_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    await page.waitForTimeout(1_500);
    const box = await waterBox(page);
    const cursor = await page.getByTestId('sdr-waterfall-row').locator('canvas').evaluate(el => getComputedStyle(el).cursor);
    expect(cursor).toBe('crosshair');
    // At the far end and the bottom the readout turns back inside.
    await page.mouse.move(box.x + box.width - 4, box.y + box.height - 4);
    const hover = page.getByTestId('sdr-waterfall-hover');
    await expect(hover).toBeVisible();
    const tip = await hover.boundingBox();
    expect(tip.x + tip.width).toBeLessThanOrEqual(box.x + box.width + 1);
    expect(tip.y + tip.height).toBeLessThanOrEqual(box.y + box.height + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});
