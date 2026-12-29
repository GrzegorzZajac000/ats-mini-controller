import { expect, test } from '../../support/test.mjs';
import { pair, typeFrequency, vfoFrequencyHz } from '../../support/sdr.mjs';

// The VFO readout is always ten digits, MMMM.kkk.hhh, at the design's
// display size (44 px mono) on a desktop. Its width never changes with the
// value (the old field dropped its leading zeros and jumped 100 → 186 px
// under the pointer), so neither the field nor "MHz" after it
// moves; the zeros are drawn fg-subtle, the step's digit is underlined, and
// an (i) next to "MHz" explains the typed grammar.

const box = async locator => {
  const b = await locator.boundingBox();
  return { x: Math.round(b.x * 10) / 10, y: Math.round(b.y * 10) / 10, width: Math.round(b.width * 10) / 10, height: Math.round(b.height * 10) / 10 };
};

test.describe('RTL-SDR mode: the frequency readout', () => {
  test('90, 145.5 and 1090 MHz: the same box, "MHz" in the same place, ten digits, the zeros subtle', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const tune = page.getByTestId('sdr-tune-section');
    const spin = page.getByRole('spinbutton', { name: 'VFO A frequency' });
    const unit = tune.getByText('MHz', { exact: true });

    // The design's display size on a 1440 px desktop.
    expect(await spin.evaluate(el => getComputedStyle(el).fontSize)).toBe('44px');

    const seen = [];
    for (const [text, hz, shown] of [
      ['90M', 90_000_000, '0090000000'],
      ['145.5M', 145_500_000, '0145500000'],
      ['1090M', 1_090_000_000, '1090000000'],
    ]) {
      await typeFrequency(page, text);
      await expect.poll(() => vfoFrequencyHz(page)).toBe(hz);
      await expect(spin.locator('[data-digit]')).toHaveCount(10);
      expect(await spin.locator('[data-digit]').allTextContents()).toEqual(shown.split(''));
      seen.push({ text, field: await box(spin), unit: await box(unit) });
    }
    for (const s of seen.slice(1)) {
      expect(s.field, `the field at ${s.text}`).toEqual(seen[0].field);
      expect(s.unit, `"MHz" at ${s.text}`).toEqual(seen[0].unit);
    }

    // At 90 MHz the two leading zeros are drawn in the separators' colour,
    // the value's digits in the field's own.
    await typeFrequency(page, '90M');
    await expect.poll(() => vfoFrequencyHz(page)).toBe(90_000_000);
    const colours = await spin.evaluate(el => {
      const colour = sel => getComputedStyle(el.querySelector(sel)).color;
      return {
        lead: colour('[data-digit="9"]'),
        lead2: colour('[data-digit="8"]'),
        value: colour('[data-digit="7"]'),
        dot: colour('[data-sep]'),
        leads: [...el.querySelectorAll('[data-lead]')].map(d => d.dataset.digit),
      };
    });
    expect(colours.leads).toEqual(['9', '8']);
    expect(colours.lead).toBe(colours.dot);
    expect(colours.lead2).toBe(colours.dot);
    expect(colours.value).not.toBe(colours.dot);
  });

  test('the step digit is underlined and follows the step; the (i) tip names the grammar and Escape closes only it', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const tune = page.getByTestId('sdr-tune-section');
    const spin = page.getByRole('spinbutton', { name: 'VFO A frequency' });
    const stepDigit = () => spin.locator('[data-step]').getAttribute('data-digit');
    await tune.getByRole('combobox', { name: 'Step' }).selectOption('12500');
    await expect.poll(stepDigit).toBe('4');
    // The underline: a 2 px accent bar under the digit's box.
    const underline = await spin.locator('[data-step]').evaluate(el => {
      const after = getComputedStyle(el, '::after');
      return { height: after.height, colour: after.backgroundColor };
    });
    expect(underline.height).toBe('2px');
    expect(underline.colour).not.toBe('rgba(0, 0, 0, 0)');
    await tune.getByRole('combobox', { name: 'Step' }).selectOption('100');
    await expect.poll(stepDigit).toBe('2');

    const info = tune.getByRole('button', { name: 'About typing a frequency' });
    await expect(info).toHaveAttribute('aria-expanded', 'false');
    await expect(spin).toHaveAccessibleDescription(/145\.5M.*7074k.*1\.09G.*162\.4\/12\.5k/);
    await info.click();
    await expect(info).toHaveAttribute('aria-expanded', 'true');
    const tip = page.getByText(/Type a frequency and press Enter/);
    await expect(tip).toBeVisible();
    // The tip sits inside the window.
    const tipBox = await tip.boundingBox();
    expect(tipBox.x).toBeGreaterThanOrEqual(0);
    expect(tipBox.x + tipBox.width).toBeLessThanOrEqual(1440);
    await page.keyboard.press('Escape');
    await expect(info).toHaveAttribute('aria-expanded', 'false');
    await expect(info).toBeFocused();
  });
});

// A tune down through 30 MHz takes the best HF settings
// (the HF path on, an FM mode becomes AM at AM's width), said once in a
// polite toast; back above 30 MHz the VHF mode and width return.
test.describe('RTL-SDR mode: the 30 MHz auto-switch (Blog V4)', () => {
  test('145.5 MHz NFM → 7.1 MHz: AM at 8 kHz and one toast; back to 145.5 MHz: NFM at 12.5 kHz', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const tune = page.getByTestId('sdr-tune-section');
    const mode = tune.getByRole('combobox', { name: 'Mode', exact: true });
    const bandwidth = tune.getByRole('spinbutton', { name: 'Bandwidth', exact: true });
    await typeFrequency(page, '145.5M');
    await expect(mode).toHaveValue('nfm');
    await typeFrequency(page, '7.1M');
    await expect.poll(() => vfoFrequencyHz(page)).toBe(7_100_000);
    await expect(mode).toHaveValue('am');
    await expect(bandwidth).toHaveAttribute('aria-valuenow', '8000');
    const toast = page.getByText('Below 30 MHz: HF reception on, AM.');
    await expect(toast).toBeVisible();
    await expect(toast).toHaveCount(1);
    expect(await toast.evaluate(el => el.closest('[role="status"], [aria-live="polite"]') !== null)).toBe(true);
    // The stick is really on HF: the capture reaches 7.1 MHz.
    await expect(page.getByRole('button', { name: /Re-centre here/ })).toHaveCount(0);
    await typeFrequency(page, '145.5M');
    await expect(mode).toHaveValue('nfm');
    await expect(bandwidth).toHaveAttribute('aria-valuenow', '12500');
    await expect(page.getByText('Above 30 MHz again: VHF settings back, NFM.')).toBeVisible();
  });
});
