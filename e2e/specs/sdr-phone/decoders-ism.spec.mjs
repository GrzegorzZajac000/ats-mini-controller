// App code (not a port).
import { expect, test } from '../../support/test.mjs';
import { clippedTexts, expectFits, startDecoder } from '../../support/sdr.mjs';
import { dismissToasts, message, namesFor } from '../../support/uxSweep.mjs';

// One fit case on a phone (project sdr-mobile, Pixel 7): the ISM card with
// both Oregon sensors, then its pulses
// view, at 390 and 320 px, nothing cut, axe clean (1.4.10).

test.use({ rtlsdrScenario: 'decodersVdl2Ism' });

test('en: the ISM card with its sensors and the pulses view fits at 390 and 320 px', async ({ page, rtlsdr, axe }) => {
  test.setTimeout(120_000);
  const locale = 'en';
  await page.goto(`/${locale}`);
  const connect = page.getByTestId('sdr-connect');
  await connect.getByLabel(message(locale, 'SdrConnect', 'sampleRate'), { exact: true }).selectOption('2400000');
  await connect.getByRole('button', { name: namesFor(locale).pair }).first().click();
  const spin = page.locator('[data-sdr-freq]').first();
  await expect(spin).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);
  await spin.focus();
  await page.keyboard.type('433.92M');
  await page.keyboard.press('Enter');
  await expect(spin).toHaveAttribute('aria-valuenow', '433920000');
  const output = page.getByTestId('sdr-output-bar');
  const tab = message(locale, 'SdrDecoders', 'tab');
  if (await output.getByRole('tab', { name: new RegExp(`^${tab}`) }).count() === 0) await output.getByRole('button', { name: tab, exact: true }).click();
  const card = await startDecoder(page, 'ism', 'active', { locale });
  await expect(card.getByText(/1D20:3C/).first()).toBeVisible({ timeout: 20_000 });
  await expect(card.getByText(/F824:7E/).first()).toBeVisible({ timeout: 20_000 });
  await dismissToasts(page, namesFor(locale).dismiss);
  const surface = '[data-decoder-id="ism"]';
  const check = async label => {
    await page.locator(surface).first().evaluate(el => el.scrollIntoView({ block: 'start' }));
    for (const width of [390, 320]) {
      await expectFits(page, width, 'page', `${label} at ${width}`);
      expect(await clippedTexts(page, surface), `${label} at ${width}`).toEqual([]);
      expect(await axe.scan({ include: surface }), `${label} at ${width}`).toEqual([]);
    }
  };
  await check('ISM list');
  await page.setViewportSize({ width: 390, height: 844 });
  await card.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Pulses' }).click();
  await expect(card.getByTestId('sdr-pulse-summary')).toBeVisible({ timeout: 10_000 });
  await check('ISM pulses');
});
