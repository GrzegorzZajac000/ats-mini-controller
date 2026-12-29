// App code (not a port).
import { expect, test } from '../../support/test.mjs';
import { clippedTexts, expectFits, startDecoder } from '../../support/sdr.mjs';
import { dismissToasts, message, namesFor } from '../../support/uxSweep.mjs';

// One fit case on a phone (project sdr-mobile, Pixel 7): the DSC card with
// its filter note and a distress alert (nature and position in the list
// line), at 390 and 320 px, nothing cut, axe clean (1.4.10).

test.use({ rtlsdrScenario: 'decodersNavtexDsc' });

test('en: the DSC card with a distress alert fits at 390 and 320 px', async ({ page, rtlsdr, axe }) => {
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
  await page.keyboard.type('156.525M');
  await page.keyboard.press('Enter');
  await expect(spin).toHaveAttribute('aria-valuenow', '156525000');
  const output = page.getByTestId('sdr-output-bar');
  const tab = message(locale, 'SdrDecoders', 'tab');
  if (await output.getByRole('tab', { name: new RegExp(`^${tab}`) }).count() === 0) await output.getByRole('button', { name: tab, exact: true }).click();
  const card = await startDecoder(page, 'dsc', 'active', { locale });
  await expect(card.getByText('Distress alert').first()).toBeVisible({ timeout: 20_000 });
  await dismissToasts(page, namesFor(locale).dismiss);
  const surface = '[data-decoder-id="dsc"]';
  await page.locator(surface).first().evaluate(el => el.scrollIntoView({ block: 'start' }));
  for (const width of [390, 320]) {
    await expectFits(page, width, 'page', `DSC at ${width}`);
    expect(await clippedTexts(page, surface), `DSC at ${width}`).toEqual([]);
    expect(await axe.scan({ include: surface }), `DSC at ${width}`).toEqual([]);
  }
});
