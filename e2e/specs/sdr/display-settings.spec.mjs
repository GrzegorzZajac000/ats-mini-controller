import { expect, test } from '../../support/test.mjs';
import { pair } from '../../support/sdr.mjs';

// The display settings sit next to the
// spectrum. "Display settings" in the spectrum toolbar opens them in a
// modal dialog (the former rail section's body); a change applies to the
// spectrum at once; closing returns focus to the button. Against the fake
// stick (e2e/support/fakeRtlsdr.mjs).

test.describe('RTL-SDR: display settings from the spectrum toolbar', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('opens a dialog with the display settings; a change applies; Escape returns focus to the button', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const toolbar = page.getByRole('toolbar', { name: 'Spectrum tools' });
    const button = toolbar.getByRole('button', { name: 'Display settings' });
    await button.click();
    const dialog = page.getByRole('dialog', { name: 'Display settings' });
    await expect(dialog).toBeVisible();
    const fft = dialog.getByRole('combobox', { name: 'FFT size' });
    await expect(fft).toBeVisible();
    // Inside the window, nothing sideways.
    const box = await dialog.boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(900);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    // The toolbar's RBW follows the FFT size chosen here.
    const before = await toolbar.textContent();
    const options = await fft.locator('option').allTextContents();
    const current = await fft.evaluate(el => el.selectedOptions[0].textContent);
    await fft.selectOption({ label: options.find(o => o !== current) });
    await expect.poll(() => toolbar.textContent()).not.toBe(before);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(button).toBeFocused();
  });
});
