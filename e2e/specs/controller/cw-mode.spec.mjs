import { expect, test } from '../../support/test.mjs';

// RESONIK, a fork that speaks the official protocol, has a CW mode. Its frames
// used to be dropped, so the readouts froze on the last mode before CW.
test.describe('a radio with a CW mode (RESONIK)', () => {
  test.use({ radioScenario: 'resonik248', radioConfig: { bandName: '40M' } });

  test('the readouts follow the radio into CW, on the frequency its own screen shows', async ({ page, radio }) => {
    await page.goto('/en');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const display = page.getByRole('region', { name: 'Radio display' });
    await expect(display).toContainText('7150.000 kHz');

    await page.locator('body').click({ position: { x: 1, y: 1 } });
    await page.keyboard.press('v'); // previous mode: LSB → CW
    await expect.poll(async () => (await radio.snapshot()).mode).toBe('CW');
    await expect(display.getByText('CW', { exact: true }).first()).toBeVisible();
    await expect(display).toContainText('7150.000 kHz');
  });
});
