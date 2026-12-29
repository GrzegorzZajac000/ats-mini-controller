import { expect, test } from '../../support/test.mjs';
import { pair, switchLocale } from '../../support/sdr.mjs';

// The SDR UI writes fractions in the page's language,
// a point in English and a comma in Polish, German and Italian ("2,4 MS/s",
// "12,5 kHz", "145,500 MHz"). The digit groups of a frequency readout are the
// radio's convention and stay as they are ("145.500.000"), and typing takes
// a comma and a point in every language.

test.describe('RTL-SDR mode: numbers in the page language', () => {
  test('German writes a decimal comma, keeps the readout digit groups and tunes on a typed comma or point', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(145_500_000 - 600_000);
    const strip = page.getByTestId('sdr-status-bar');
    // English is unchanged.
    await expect(strip).toContainText('2.4 MS/s');
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveAttribute('aria-valuetext', '145.500 MHz, NFM');

    await switchLocale(page, { label: 'Deutsch', path: '/de' });
    await expect(strip).toContainText('2,4 MS/s');
    await expect(strip).toContainText('145.500.000');
    const spin = page.getByRole('spinbutton', { name: 'Frequenz von VFO A' });
    await expect(spin).toHaveAttribute('aria-valuetext', '145,500 MHz, NFM');
    const tune = page.getByTestId('sdr-tune-section');
    await expect(tune.getByRole('spinbutton', { name: 'Bandbreite', exact: true })).toHaveValue('12,5 kHz');
    await expect(tune.getByRole('combobox', { name: 'Schritt', exact: true }).locator('option:checked')).toHaveText('12,5 kHz');

    // A typed comma and a typed point both tune.
    await spin.focus();
    await page.keyboard.type('145,6');
    await page.keyboard.press('Enter');
    await expect(spin).toHaveAttribute('aria-valuenow', '145600000');
    await expect(spin).toHaveAttribute('aria-valuetext', '145,600 MHz, NFM');
    await page.keyboard.type('145.7');
    await page.keyboard.press('Enter');
    await expect(spin).toHaveAttribute('aria-valuenow', '145700000');
    await expect(strip).toContainText('145.700.000');
    await page.screenshot({ path: test.info().outputPath('sdr-de-numbers.png') });
  });
});
