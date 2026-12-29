// App code (not a port).
import { expect, test } from '../../support/test.mjs';
import { clippedTexts, expectFits, startDecoder } from '../../support/sdr.mjs';
import { LOCALES, dismissToasts, message, namesFor } from '../../support/uxSweep.mjs';

// The DMR and Mode A/C cards on a phone (project sdr-mobile, Pixel 7), in en, pl, de and
// it: DMR (its list and table, after the responsibility notice) and ADS-B with the Mode
// A/C replies (messages and table), at 390 and 320 px: nothing cut, no
// sideways scroll, axe clean (1.4.10), against the fake's `decodersDmrModeAc`
// antenna.

test.use({ rtlsdrScenario: 'decodersDmrModeAc' });

async function tuneTo(spin, page, mhz) {
  await spin.focus();
  await page.keyboard.type(`${mhz}M`);
  await page.keyboard.press('Enter');
  await expect(spin).toHaveAttribute('aria-valuenow', String(Math.round(Number(mhz) * 1e6)));
}

for (const locale of LOCALES) {
  test(`${locale}: the DMR and Mode A/C cards fit at 390 and 320 px`, async ({ page, rtlsdr, axe }) => {
    test.setTimeout(240_000);
    page.setDefaultTimeout(15_000);
    const d = path => message(locale, 'SdrDecoders', path);
    await page.goto(`/${locale}`);
    const connect = page.getByTestId('sdr-connect');
    // 2.4 MS/s like every other SDR spec: the capture-centre geometry
    // (VFO 600 kHz above 1090) is validated at this rate.
    await connect.getByLabel(message(locale, 'SdrConnect', 'sampleRate'), { exact: true }).selectOption('2400000');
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
    const open = async (id, mhz, md, notice = 'none') => {
      await tuneTo(spin, page, mhz);
      await mode(md);
      if (await output.getByRole('tab', { name: new RegExp(`^${tab}`) }).count() === 0) await output.getByRole('button', { name: tab, exact: true }).click();
      return startDecoder(page, id, 'active', { locale, notice });
    };

    const dmr = await open('dmr', '438.5', 'nfm', 'accept');
    // The full row text, in the page's language (SdrDecoderDmr.rows.callGroup): the bare IDs also match the colour-code
    // select's concatenated options (Any,0..15) in the collapsed Settings.
    const groupCall = message(locale, 'SdrDecoderDmr', 'rows.callGroup').replace('{dst}', '9').replace('{src}', '1234567');
    await expect(dmr.getByText(groupCall).first()).toBeVisible({ timeout: 60_000 });
    await check('dmr', 'DMR messages');
    await views(dmr).getByRole('button', { name: d('card.views.table'), exact: true }).click();
    await check('dmr', 'DMR table');
    await stop(dmr, 'dmr');

    // ADS-B lives on the 1090 MHz capture: VFO A 600 kHz
    // above it centres the capture on exactly 1090.000 MHz.
    await tuneTo(spin, page, '1090.6');
    await rtlsdr.expectCentre(1_090_000_000);
    const adsb = await startDecoder(page, 'adsb', 'active', { locale });
    // The setting lives in the card's collapsed Settings: expand first.
    await adsb.locator('summary').click();
    await adsb.getByRole('checkbox', { name: message(locale, 'SdrDecoderAdsb', 'settings.modeAC') }).check();
    await views(adsb).getByRole('button', { name: d('card.views.list'), exact: true }).click();
    await expect(adsb.getByText(/1234/).first()).toBeVisible({ timeout: 60_000 });
    await check('adsb', 'Mode A/C messages');
    await views(adsb).getByRole('button', { name: d('card.views.table'), exact: true }).click();
    await check('adsb', 'ADS-B table with Mode A/C on');
    await stop(adsb, 'adsb');
  });
}
