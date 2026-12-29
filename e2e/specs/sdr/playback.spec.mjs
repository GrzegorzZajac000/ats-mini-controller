// App code (not a port). The file session's transport bar on a desktop: open
// the keyed WAV of e2e/support/iqFiles.mjs (4 s of cu8 at 1.024 MS/s with
// our ICMT comment, so it opens with no dialog), pause it (the waterfall
// stands still), seek by the slider and by J / L, loop across the end,
// 2× (the "audio plays at 1× only" note, the clock running twice as fast),
// K, the Media Session's title, and axe on the bar.
import { expect, test } from '../../support/test.mjs';
import { WORKBENCH, workbenchWav } from '../../support/iqFiles.mjs';

const bar = page => page.getByTestId('sdr-playback-bar');
const toggle = page => bar(page).locator('[data-sdr-playback-toggle]');
const slider = page => bar(page).getByRole('slider', { name: 'Position' });
const clock = page => bar(page).locator('[data-sdr-playback-clock]');

/** Seconds the visible clock shows ("0:03 / 0:04" → 3). */
async function clockSec(page) {
  const text = (await clock(page).textContent()) ?? '';
  const [m, s] = text.split(' / ')[0].split(':').map(Number);
  return m * 60 + s;
}

/** Open the keyed WAV from the connect card; the bar appears with the file playing. */
async function openWorkbench(page) {
  await page.goto('/en');
  const card = page.getByTestId('sdr-connect');
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.getByTestId('sdr-iq-input').setInputFiles(workbenchWav());
  await expect(bar(page)).toBeVisible({ timeout: 20_000 });
  await expect(toggle(page)).toHaveAccessibleName('Pause');
}

/** A hash of the waterfall canvas's pixels. */
function waterfallHash(page) {
  return page.getByTestId('sdr-waterfall-row').locator('canvas').first().evaluate(canvas => {
    const ctx = canvas.getContext('2d');
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let h = 2166136261;
    for (let i = 0; i < data.length; i += 7) h = Math.imul(h ^ data[i], 16777619) >>> 0;
    return h;
  });
}

test.describe('RTL-SDR mode: playing an IQ file', () => {
  test('pause stops the waterfall; slider, J and L seek; K toggles; the Media Session names the file', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(60_000);
    expect(rtlsdr).toBeTruthy(); // the fixture seeds the RTL-SDR family; no stick is paired
    await openWorkbench(page);
    await expect(bar(page)).toHaveAccessibleName('Playback');
    await expect(bar(page)).toHaveAccessibleDescription('Length 0:04');

    // The Media Session: the file's name and "IQ recording".
    await expect.poll(() => page.evaluate(() => navigator.mediaSession?.metadata?.title ?? null)).toBe(WORKBENCH.name);

    // Pause: the waterfall stands still.
    await toggle(page).click();
    await expect(toggle(page)).toHaveAccessibleName('Play');
    await expect(toggle(page)).toBeFocused();
    await page.waitForTimeout(400);
    const before = await waterfallHash(page);
    await page.waitForTimeout(800);
    expect(await waterfallHash(page)).toBe(before);

    // The slider seeks, from the keyboard: Home, then three seconds on.
    await slider(page).focus();
    await page.keyboard.press('Home');
    await expect(slider(page)).toHaveAttribute('aria-valuetext', '0:00 of 0:04');
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
    await expect(slider(page)).toHaveAttribute('aria-valuetext', '0:03 of 0:04');
    await expect.poll(() => clockSec(page)).toBe(3);

    // J and L (outside a text field, on the receiver page): 10 s back, 10 s on.
    await toggle(page).focus();
    await page.keyboard.press('j');
    await expect.poll(() => clockSec(page)).toBe(0);
    await page.keyboard.press('l');
    await expect.poll(() => clockSec(page)).toBe(3);
    await page.keyboard.press('j');
    await expect.poll(() => clockSec(page)).toBe(0);

    // K plays, and the waterfall moves again.
    await page.keyboard.press('k');
    await expect(toggle(page)).toHaveAccessibleName('Pause');
    await expect.poll(() => waterfallHash(page), { timeout: 5_000 }).not.toBe(before);
    await page.keyboard.press('k');
    await expect(toggle(page)).toHaveAccessibleName('Play');

    expect(await axe.scan({ include: '[data-testid="sdr-playback-bar"]' })).toEqual([]);
  });

  test('the file ends without Loop and wraps with it; 2× shows the note and runs twice as fast', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    expect(rtlsdr).toBeTruthy(); // the fixture seeds the RTL-SDR family; no stick is paired
    await openWorkbench(page);
    // Without Loop it ends: Play again (from 0).
    await expect(toggle(page)).toHaveAccessibleName('Play', { timeout: 10_000 });
    await expect(slider(page)).toHaveAttribute('aria-valuetext', /of 0:04$/);

    // Loop on, then play: past the end it carries on from 0.
    const loop = bar(page).getByRole('button', { name: 'Loop' });
    await loop.click();
    await expect(loop).toHaveAttribute('aria-pressed', 'true');
    await toggle(page).click();
    await expect(toggle(page)).toHaveAccessibleName('Pause');
    const seen = new Set();
    const started = Date.now();
    while (Date.now() - started < 6_500) {
      seen.add(await clockSec(page));
      await page.waitForTimeout(150);
    }
    await expect(toggle(page)).toHaveAccessibleName('Pause');
    // It went through the end (3) and back to the start (0 or 1) after it.
    expect(seen.has(3)).toBe(true);
    expect(seen.has(0) || seen.has(1)).toBe(true);

    // 2×: the note, and two seconds of file a second.
    const speed = bar(page).getByRole('button', { name: 'Speed 1×' });
    await speed.click();
    await bar(page).getByRole('button', { name: /^2×/ }).click();
    await expect(bar(page).getByRole('button', { name: 'Speed 2×' })).toBeVisible();
    await expect(bar(page).getByText('Audio plays at 1× only.')).toBeVisible();
    await slider(page).focus();
    await page.keyboard.press('Home');
    await toggle(page).focus();
    const t0 = Date.now();
    await expect.poll(() => clockSec(page), { timeout: 5_000, intervals: [50] }).toBeGreaterThanOrEqual(3);
    // Three seconds of file in well under three seconds of wall time.
    expect(Date.now() - t0).toBeLessThan(2_600);
  });
});
