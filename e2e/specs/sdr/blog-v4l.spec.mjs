import { expect, test } from '../../support/test.mjs';
import { openRailSection, pair, switchLocale, typeFrequency, vfoFrequencyHz } from '../../support/sdr.mjs';

// Basic support for the RTL-SDR Blog V4L, against the fake
// stick's blogV4L scenario (an R820T at 0x34 behind the V4L's USB strings):
// it pairs as "Blog V4L · R828S", tunes on the tuner path from 24 MHz, and
// its HF row stays in the Source panel, aria-disabled, saying HF is not
// supported yet. Set V4L_SHOT_DIR to keep a screenshot of the Polish panel.

test.describe('RTL-SDR: the Blog V4L (basic support)', () => {
  test.use({ rtlsdrScenario: 'blogV4L' });

  test('pairs as Blog V4L · R828S, says HF is not supported yet, tunes 145 MHz and refuses below 24 MHz', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page, { device: 'Blog V4L', rtlsdr });

    const switcher = page.getByRole('banner').getByRole('button', { name: 'Device: RTL-SDR, Blog V4L · R828S' });
    await expect(switcher).toBeVisible();

    // The HF row: present, focusable, aria-disabled, the reason as its description and on screen.
    await openRailSection(page, 'Source');
    const hf = page.getByTestId('sdr-workspace').getByLabel('HF (0–28.8 MHz)', { exact: true });
    await expect(hf).toHaveAttribute('aria-disabled', 'true');
    // Playwright reads aria-disabled as disabled: check the native state, and that it takes focus.
    expect(await hf.evaluate(el => el.disabled)).toBe(false);
    await hf.focus();
    await expect(hf).toBeFocused();
    await expect(hf).toHaveAccessibleDescription(/HF on the V4L is not supported yet\./);
    await expect(page.getByTestId('sdr-workspace').getByText('HF on the V4L is not supported yet.')).toBeVisible();
    // No V4 notch row on a V4L.
    await expect(page.getByTestId('sdr-workspace').getByRole('switch', { name: /notch/i })).toHaveCount(0);
    expect(await axe.scan({ include: '[data-testid="sdr-workspace"]' })).toEqual([]);

    // Device info: the R828S, and the HF line.
    const strip = page.getByTestId('sdr-status-bar');
    await strip.getByRole('button', { name: 'Radio tools' }).click();
    await strip.getByRole('list').getByRole('button', { name: /^Device info and USB test/ }).click();
    const info = page.getByRole('dialog', { name: /Blog V4L/ });
    await expect(info).toBeVisible();
    await expect(info.getByText('R828S', { exact: true })).toBeVisible();
    await expect(info.getByText('HF on the V4L is not supported yet.')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(info).toBeHidden();

    // The tuner path: 145 MHz tunes and the stick goes there.
    await typeFrequency(page, '145M');
    await expect.poll(() => vfoFrequencyHz(page)).toBe(145_000_000);
    await expect.poll(async () => Math.abs((await rtlsdr.snapshot()).centreHz - 145_000_000), { timeout: 10_000 }).toBeLessThan(1_500_000);
    expect((await rtlsdr.snapshot()).mode).not.toMatch(/direct/);

    // Below the 24 MHz floor: refused as on any stick with HF off, the stick never leaves the tuner path.
    await typeFrequency(page, '7.1M');
    await page.waitForTimeout(500);
    expect(await vfoFrequencyHz(page)).not.toBe(7_100_000);
    const snap = await rtlsdr.snapshot();
    expect(snap.mode).not.toMatch(/direct/);
    expect(snap.centreHz).toBeGreaterThanOrEqual(24_000_000);
  });

  test('pl: the HF row says why in Polish (screenshot evidence with V4L_SHOT_DIR)', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page, { device: 'Blog V4L', rtlsdr });
    await switchLocale(page);
    await openRailSection(page, 'Źródło');
    const reason = page.getByTestId('sdr-workspace').getByText('Odbiór KF na V4L nie jest jeszcze obsługiwany.');
    await expect(reason).toBeVisible();
    await expect(page.getByTestId('sdr-workspace').getByLabel('KF (0–28,8 MHz)', { exact: true })).toHaveAttribute('aria-disabled', 'true');
    if (process.env.V4L_SHOT_DIR) {
      await reason.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.V4L_SHOT_DIR}/v4l-source-pl.png` });
      const strip = page.getByTestId('sdr-status-bar');
      await strip.getByRole('button', { name: /^Narzędzia/ }).click();
      await strip.getByRole('list').getByRole('button', { name: /^Informacje o urządzeniu i test USB/ }).click();
      const info = page.getByRole('dialog', { name: /Blog V4L/ });
      await expect(info).toBeVisible();
      // The dialog's opening animation and the menu's closing one, done.
      await page.waitForTimeout(800);
      await page.screenshot({ path: `${process.env.V4L_SHOT_DIR}/v4l-device-info-pl.png` });
    }
  });
});
