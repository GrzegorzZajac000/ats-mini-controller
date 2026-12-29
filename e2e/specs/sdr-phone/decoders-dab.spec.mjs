// App code (not a port).
import { expect, test } from '../../support/test.mjs';
import { clippedTexts, expectFits, startDecoder } from '../../support/sdr.mjs';
import { LOCALES, dismissToasts, escapeRe, message, namesFor } from '../../support/uxSweep.mjs';

// The DAB+ card on a phone (project sdr-mobile, Pixel 7), in en, pl, de
// and it: the station table (three services, one encrypted) and, after
// the row's Listen, its Now playing view, at 390 and 320 px: nothing cut,
// no sideways scroll, axe clean (1.4.10). The fake's `decodersDab`
// ensemble plays only at 2.048 MS/s on block 5A (174.928 MHz); a VFO
// 512 kHz above it makes the follow-recentre put the capture there.

test.use({ rtlsdrScenario: 'decodersDab' });

async function tuneTo(spin, page, mhz) {
  await spin.focus();
  await page.keyboard.type(`${mhz}M`);
  await page.keyboard.press('Enter');
  await expect(spin).toHaveAttribute('aria-valuenow', String(Math.round(Number(mhz) * 1e6)));
}

for (const locale of LOCALES) {
  test(`${locale}: the DAB+ table and its Now playing view fit at 390 and 320 px`, async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.goto(`/${locale}`);
    const connect = page.getByTestId('sdr-connect');
    await connect.getByLabel(message(locale, 'SdrConnect', 'sampleRate'), { exact: true }).selectOption('2048000');
    await connect.getByRole('button', { name: namesFor(locale).pair }).first().click();
    const spin = page.locator('[data-sdr-freq]').first();
    await expect(spin).toBeVisible({ timeout: 15_000 });
    await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);
    await tuneTo(spin, page, '174.928');
    await tuneTo(spin, page, '175.44');
    await rtlsdr.expectCentre(174_928_000);
    await tuneTo(spin, page, '174.928');
    const output = page.getByTestId('sdr-output-bar');
    const tab = message(locale, 'SdrDecoders', 'tab');
    if (await output.getByRole('tab', { name: new RegExp(`^${tab}`) }).count() === 0) await output.getByRole('button', { name: tab, exact: true }).click();
    const card = await startDecoder(page, 'dab', 'active', { locale });
    const table = card.getByRole('table', { name: message(locale, 'SdrDecoders', 'names.dab') });
    for (const label of ['ATS ONE', 'ATS TWO', 'ATS LOCK']) await expect(table.getByText(label, { exact: true }).first()).toBeVisible({ timeout: 30_000 });
    await dismissToasts(page, namesFor(locale).dismiss);
    const surface = '[data-decoder-id="dab"]';
    const check = async label => {
      await page.locator(surface).first().evaluate(el => el.scrollIntoView({ block: 'start' }));
      for (const width of [390, 320]) {
        await expectFits(page, width, 'page', `${label} at ${width}`);
        expect(await clippedTexts(page, surface), `${label} at ${width}`).toEqual([]);
        expect(await axe.scan({ include: surface }), `${label} at ${width}`).toEqual([]);
      }
    };
    await check('DAB+ table');

    await page.setViewportSize({ width: 390, height: 844 });
    const listen = message(locale, 'SdrDecoderDab', 'listen');
    const action = message(locale, 'SdrDecoderViews', 'table.rowAction').replace('{action}', listen).replace('{row}', 'ATS ONE');
    const press = card.getByRole('button', { name: action, exact: true });
    await press.click();
    await expect(press).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 });
    const views = card.getByRole('group', { name: message(locale, 'SdrDecoders', 'card.view') });
    await views.getByRole('button', { name: message(locale, 'SdrDecoders', 'card.views.audio'), exact: true }).click();
    await expect(card.getByRole('switch', { name: new RegExp(escapeRe(listen), 'i') })).toHaveAttribute('aria-checked', 'true', { timeout: 10_000 });
    await expect(card.getByText('Tone 987.5 Hz').first()).toBeVisible({ timeout: 20_000 });
    await expect(card.getByText(message(locale, 'SdrDecoderViews', 'audio.statusValues.playing'), { exact: true }).first()).toBeVisible({ timeout: 20_000 });
    await dismissToasts(page, namesFor(locale).dismiss);
    await check('DAB+ Now playing');
  });
}
