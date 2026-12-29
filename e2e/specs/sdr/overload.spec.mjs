import { expect, test } from '../../support/test.mjs';
import { openRailSection, pair } from '../../support/sdr.mjs';

// The ADC overload indicator end to end. The fake stick's `hot`
// scenario puts a carrier at +3 dBFS (at the default manual 19.7 dB) on
// 145.050 MHz, inside the capture pairing opens, and makes the carriers
// follow the gain the app programs, so the converter clips until the gain
// comes down (what the 2026-10-16 hardware campaign saw next to a strong FM
// station, with nothing on screen). The strip shows "Overload", says it once,
// opens what to do and "Gain settings…", and clears once the gain is lower:
// the 2 s clip window empties, then three quiet polls (1.5 s).

const overloadBadge = page => page.getByTestId('sdr-status-bar').getByRole('button', { name: /^Overload/ });

test.describe('RTL-SDR: overload', () => {
  test.use({ rtlsdrScenario: 'hot' });

  test('a transmitter next door overloads the input: the strip says so once, points at the gain, and clears when the gain is lowered', async ({ page, rtlsdr, axe }) => {
    await page.goto('/en');
    await pair(page);
    // A fixed gain, so the app's own Auto loop does not clear it first.
    await openRailSection(page, 'Source');
    await page.getByTestId('sdr-workspace').getByRole('radio', { name: 'Manual' }).click();
    const gain = page.getByTestId('sdr-workspace').getByRole('slider', { name: 'Gain' });
    await expect(gain).toHaveValue('19.7');

    const badge = overloadBadge(page);
    await expect(badge).toBeVisible({ timeout: 6_000 });
    await expect(badge).toHaveAttribute('aria-expanded', 'false');
    // One polite announcement, not an alert.
    const announcer = page.locator('[data-overload-announcer]');
    await expect(announcer).toHaveText('Input overloaded: lower the gain.');
    await expect(announcer).toHaveAttribute('aria-live', 'polite');
    // The word on screen, not colour alone (1.4.1); the hint shows from 1600 px.
    await expect(badge).toHaveAccessibleName('Overload');
    await page.setViewportSize({ width: 1600, height: 900 });
    await expect(badge).toHaveAccessibleName('Overload · lower the gain');
    await page.setViewportSize({ width: 1440, height: 900 });

    // What to do, on a press.
    await badge.click();
    await expect(badge).toHaveAttribute('aria-expanded', 'true');
    const panel = page.locator(`#${await badge.getAttribute('aria-controls')}`);
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('The input is overloaded: lower the gain');
    expect(await axe.scan({ include: '[data-testid="sdr-status-bar"]' })).toEqual([]);
    // Escape closes it, focus back on the badge.
    await page.keyboard.press('Escape');
    await expect(badge).toHaveAttribute('aria-expanded', 'false');
    await expect(badge).toBeFocused();
    // "Gain settings…" opens Source (already open here: its trigger takes focus).
    await badge.click();
    await panel.getByRole('button', { name: 'Gain settings…' }).click();
    await expect(badge).toHaveAttribute('aria-expanded', 'false');
    const source = page.getByTestId('sdr-workspace').locator('button[aria-expanded]').filter({ hasText: 'Source' }).first();
    await expect(source).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(() => page.evaluate(() => document.activeElement !== document.body)).toBe(true);

    // Lower the gain: about 14 dB less, nothing clips any more.
    await gain.fill('5');
    await expect(gain).toHaveValue('5');
    const lowered = Date.now();
    await expect(badge).toBeHidden({ timeout: 8_000 });
    const clearedMs = Date.now() - lowered;
    test.info().annotations.push({ type: 'overload cleared after', description: `${clearedMs} ms` });
    // Clearing says nothing.
    await expect(announcer).toHaveText('');
  });

  test('at a low gain the same antenna shows nothing, and keeps showing nothing', async ({ page, rtlsdr }) => {
    await page.goto('/en');
    await pair(page);
    await openRailSection(page, 'Source');
    await page.getByTestId('sdr-workspace').getByRole('radio', { name: 'Manual' }).click();
    await page.getByTestId('sdr-workspace').getByRole('slider', { name: 'Gain' }).fill('5');
    // Anything the moments before the switch caused clears, then stays clear.
    await expect(overloadBadge(page)).toHaveCount(0, { timeout: 8_000 });
    await page.waitForTimeout(3_000);
    await expect(overloadBadge(page)).toHaveCount(0);
  });

  test('a loss with the panel open takes the panel with it: the next Escape is the page\'s, and after Reconnect the panel is closed', async ({ page, rtlsdr }) => {
    await page.goto('/en');
    await pair(page);
    await openRailSection(page, 'Source');
    await page.getByTestId('sdr-workspace').getByRole('radio', { name: 'Manual' }).click();
    const badge = overloadBadge(page);
    await expect(badge).toBeVisible({ timeout: 8_000 });
    await badge.click();
    await expect(badge).toHaveAttribute('aria-expanded', 'true');
    await rtlsdr.disconnect();
    await expect(page.getByTestId('sdr-overload')).toHaveCount(0, { timeout: 10_000 });
    const swallowed = await page.evaluate(() => {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(swallowed).toBe(false);
    await rtlsdr.plugIn();
    await page.getByRole('button', { name: /^Reconnect/ }).first().click();
    await expect(badge).toBeVisible({ timeout: 15_000 });
    await expect(badge).toHaveAttribute('aria-expanded', 'false');
  });
});
