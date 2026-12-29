import { expect, test } from '../../support/test.mjs';
import { pair } from '../../support/sdr.mjs';

// Full screen (the stack kept its clamp and 38 % of the
// screen stayed empty) against the fake stick: the spectrum card fills the
// screen, a read-only tuning header says what it is tuned to, the stack
// reaches the bottom, the split ratio still shares it, and Escape leaves.

const PAIRED_CENTRE_HZ = 144_900_000;

test.describe('RTL-SDR mode: full screen', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('the card fills the screen with the tuning header; F and the button toggle; Escape leaves', async ({ page, rtlsdr }) => {
    test.setTimeout(45_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    const card = page.locator('[data-sdr-spectrum]');
    const inFullscreen = () => page.evaluate(() => document.fullscreenElement?.hasAttribute('data-sdr-spectrum') === true);

    await page.getByRole('button', { name: 'Full screen (F)' }).click();
    await expect.poll(inFullscreen, { message: 'the card never went full screen' }).toBe(true);
    const header = page.getByTestId('sdr-fullscreen-header');
    await expect(header).toBeVisible();
    await expect(header).toContainText('145.500.000');
    await expect(header).toContainText('NFM');
    await expect(header).toContainText(/Squelch/);

    // The card is the screen; the stack reaches its bottom (343 px empty).
    await expect.poll(async () => {
      const { stackBottom, cardHeight, innerHeight } = await page.evaluate(() => ({
        stackBottom: document.querySelector('[data-testid="sdr-spectrum-stack"]').getBoundingClientRect().bottom,
        cardHeight: document.querySelector('[data-sdr-spectrum]').getBoundingClientRect().height,
        innerHeight: window.innerHeight,
      }));
      return cardHeight === innerHeight && stackBottom >= innerHeight - 8;
    }, { message: 'the stack does not reach the bottom of the screen' }).toBe(true);
    // The split's ratio shares the stack: the spectrum row is about 35 % of the two rows.
    const share = await page.evaluate(() => {
      const spec = document.querySelector('[data-testid="sdr-spectrum-overlay"]').getBoundingClientRect().height;
      const water = document.querySelector('[data-testid="sdr-waterfall-row"]').getBoundingClientRect().height;
      return spec / (spec + water);
    });
    expect(share).toBeGreaterThan(0.25);
    expect(share).toBeLessThan(0.45);
    expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

    // Escape leaves (the browser's).
    await page.keyboard.press('Escape');
    await expect.poll(inFullscreen, { message: 'Escape did not leave full screen' }).toBe(false);
    await expect(header).toHaveCount(0);

    // F (on the focused spectrum) toggles it, both ways.
    await page.getByRole('group', { name: 'Spectrum display' }).focus();
    await page.keyboard.press('f');
    await expect.poll(inFullscreen).toBe(true);
    await expect(page.getByRole('button', { name: 'Exit full screen (F)' })).toBeVisible();
    await page.getByRole('group', { name: 'Spectrum display' }).focus();
    await page.keyboard.press('f');
    await expect.poll(inFullscreen).toBe(false);
    await expect(page.getByRole('button', { name: 'Full screen (F)' })).toBeVisible();
  });
});
