// App code (not a port).
import { expect, test } from '../../support/test.mjs';
import { clippedTexts, expectFits, startDecoder } from '../../support/sdr.mjs';
import { LOCALES, dismissToasts, message, namesFor } from '../../support/uxSweep.mjs';

// The navaid, beacon and packet cards on a phone (project sdr-mobile, Pixel 7), in en, pl, de and
// it: VOR (its table), the 406 MHz beacons (messages and table), the ELT tone
// and G3RUH packets, at 390 and 320 px: nothing cut, no sideways scroll, axe
// clean (1.4.10), against the fake's `decodersBeacons` antenna.

test.use({ rtlsdrScenario: 'decodersBeacons' });

async function tuneTo(spin, page, mhz) {
  await spin.focus();
  await page.keyboard.type(`${mhz}M`);
  await page.keyboard.press('Enter');
  await expect(spin).toHaveAttribute('aria-valuenow', String(Math.round(Number(mhz) * 1e6)));
}

for (const locale of LOCALES) {
  test(`${locale}: the VOR, 406 MHz, ELT and G3RUH cards fit at 390 and 320 px`, async ({ page, rtlsdr, axe }) => {
    test.setTimeout(240_000);
    page.setDefaultTimeout(15_000);
    const d = path => message(locale, 'SdrDecoders', path);
    await page.goto(`/${locale}`);
    const connect = page.getByTestId('sdr-connect');
    await connect.getByRole('button', { name: namesFor(locale).pair }).first().click();
    const spin = page.locator('[data-sdr-freq]').first();
    await expect(spin).toBeVisible({ timeout: 15_000 });
    await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);
    const output = page.getByTestId('sdr-output-bar');
    const tab = d('tab');
    const mode = async value => page.getByTestId('sdr-workspace').getByRole('combobox', { name: message(locale, 'SdrTune', 'mode.label'), exact: true }).selectOption(value);

    const check = async (id, label) => {
      const surface = `[data-decoder-id="${id}"]`;
      await dismissToasts(page, namesFor(locale).dismiss);
      await page.locator(surface).first().evaluate(el => el.scrollIntoView({ block: 'start' }));
      for (const width of [390, 320]) {
        await expectFits(page, width, 'page', `${label} at ${width}`);
        expect(await clippedTexts(page, surface), `${label} at ${width}`).toEqual([]);
        expect(await axe.scan({ include: surface }), `${label} at ${width}`).toEqual([]);
      }
      await page.setViewportSize({ width: 390, height: 844 });
    };
    const stop = (card, id) => card.getByRole('button', { name: d('card.stopName').replace('{name}', d(`names.${id}`)) }).click();
    const views = card => card.getByRole('group', { name: d('card.view') });
    const open = async (id, mhz, md) => {
      await tuneTo(spin, page, mhz);
      await mode(md);
      if (await output.getByRole('tab', { name: new RegExp(`^${tab}`) }).count() === 0) await output.getByRole('button', { name: tab, exact: true }).click();
      return startDecoder(page, id, 'active', { locale });
    };

    const vor = await open('vor', '113.4', 'am');
    await expect(vor.getByRole('row', { name: /OKE/ })).toBeVisible({ timeout: 60_000 });
    await check('vor', 'VOR');
    await stop(vor, 'vor');

    const sarsat = await open('sarsat', '406.05', 'nfm');
    await expect(sarsat.getByText(/20A401579AFFBFF/).first()).toBeVisible({ timeout: 60_000 });
    await check('sarsat', '406 MHz messages');
    await views(sarsat).getByRole('button', { name: d('card.views.table'), exact: true }).click();
    await check('sarsat', '406 MHz table');
    await stop(sarsat, 'sarsat');

    const elt = await open('elt', '121.5', 'am');
    await expect(elt.getByText(message(locale, 'SdrDecoderElt', 'detected')).first()).toBeVisible({ timeout: 45_000 });
    await check('elt', 'ELT');
    await stop(elt, 'elt');

    const packet = await open('packet9600', '435', 'nfm');
    await expect(packet.getByText(/ATS Mini fake 9600 baud one/).first()).toBeVisible({ timeout: 45_000 });
    await check('packet9600', 'G3RUH');
  });
}
