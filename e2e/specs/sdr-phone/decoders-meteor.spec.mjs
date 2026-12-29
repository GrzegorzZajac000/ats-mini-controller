// App code (not a port).
import { expect, test } from '../../support/test.mjs';
import { clippedTexts, expectFits, startDecoder } from '../../support/sdr.mjs';
import { LOCALES, dismissToasts, message, namesFor } from '../../support/uxSweep.mjs';
import { TLES } from '../../../tests/unit/helpers/sgp4Fixtures.js';

// The Meteor-M card on a phone (project sdr-mobile, Pixel 7), in en, pl, de
// and it: the picture (state line, composites, Save PNG) and the Passes view
// (the locator, the TLE form, Fetch, the pass table from the fixture TLE),
// at 390 and 320 px: nothing cut, no sideways scroll, axe clean (1.4.10).
// The fake's `decodersMeteor` loop plays on 137.900 MHz at 1.8 MS/s; the clock
// starts at the fixture TLE's epoch + 1 min, so the table is the same each run.

test.use({ rtlsdrScenario: 'decodersMeteor' });

const SAT = TLES.meteorLike;
const TLE_TEXT = `${SAT.name}\n${SAT.line1}\n${SAT.line2}`;

async function tuneTo(spin, page, mhz) {
  await spin.focus();
  await page.keyboard.type(`${mhz}M`);
  await page.keyboard.press('Enter');
  await expect(spin).toHaveAttribute('aria-valuenow', String(Math.round(Number(mhz) * 1e6)));
}

for (const locale of LOCALES) {
  test(`${locale}: the Meteor-M picture and its Passes view fit at 390 and 320 px`, async ({ page, rtlsdr, axe }) => {
    test.setTimeout(150_000);
    await page.clock.install({ time: SAT.epochMs + 60_000 });
    await page.goto(`/${locale}`);
    const connect = page.getByTestId('sdr-connect');
    await connect.getByLabel(message(locale, 'SdrConnect', 'sampleRate'), { exact: true }).selectOption('1800000');
    await connect.getByRole('button', { name: namesFor(locale).pair }).first().click();
    const spin = page.locator('[data-sdr-freq]').first();
    await expect(spin).toBeVisible({ timeout: 15_000 });
    await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);
    await tuneTo(spin, page, '137.9');
    const output = page.getByTestId('sdr-output-bar');
    const tab = message(locale, 'SdrDecoders', 'tab');
    if (await output.getByRole('tab', { name: new RegExp(`^${tab}`) }).count() === 0) await output.getByRole('button', { name: tab, exact: true }).click();
    const card = await startDecoder(page, 'meteor', 'active', { locale });
    const decoding = message(locale, 'SdrDecoderMeteor', 'status.decoding');
    await expect(card.getByText(new RegExp(`^${decoding} · `))).toBeVisible({ timeout: 30_000 });
    await expect(card.getByRole('img').first()).toBeVisible();
    await dismissToasts(page, namesFor(locale).dismiss);
    const surface = '[data-decoder-id="meteor"]';
    const check = async label => {
      await page.locator(surface).first().evaluate(el => el.scrollIntoView({ block: 'start' }));
      for (const width of [390, 320]) {
        await expectFits(page, width, 'page', `${label} at ${width}`);
        // The TLE field keeps its 69-column lines unwrapped (white-space: pre) and
        // scrolls inside itself: fixed-column data, the 1.4.10 exception, by design.
        const clipped = (await clippedTexts(page, surface)).filter(p => !p.startsWith('clipped: textarea.area '));
        expect(clipped, `${label} at ${width}`).toEqual([]);
        expect(await axe.scan({ include: surface }), `${label} at ${width}`).toEqual([]);
      }
      await page.setViewportSize({ width: 390, height: 844 });
    };
    // The composites: RGB chosen; each a target of 24 px or more (2.5.8; the app's small buttons are 40 on touch).
    const pictures = card.getByRole('group', { name: message(locale, 'SdrDecoderMeteor', 'composite.label') });
    const rgb = pictures.getByRole('button', { name: message(locale, 'SdrDecoderMeteor', 'composite.rgb'), exact: true });
    await rgb.click();
    await expect(rgb).toHaveAttribute('aria-pressed', 'true');
    const box = await rgb.boundingBox();
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(24);
    await check('Meteor picture');

    // Passes: set the locator, paste the TLE, the table.
    const views = card.getByRole('group', { name: message(locale, 'SdrDecoders', 'card.view') });
    await views.getByRole('button', { name: message(locale, 'SdrDecoders', 'card.views.passes'), exact: true }).click();
    await card.getByRole('textbox', { name: message(locale, 'SdrDecoderViews', 'map.locatorLabel') }).fill('KO02md');
    await card.getByRole('button', { name: message(locale, 'SdrDecoderViews', 'map.locatorSave') }).click();
    await check('Meteor passes, no TLE');
    await card.getByRole('textbox', { name: message(locale, 'SdrDecoderMeteor', 'passes.tleLabel') }).fill(TLE_TEXT);
    await card.getByRole('button', { name: message(locale, 'SdrDecoderMeteor', 'passes.save') }).click();
    const table = card.getByRole('table', { name: message(locale, 'SdrDecoders', 'names.meteor') });
    await expect(table.getByText(SAT.name).first()).toBeVisible({ timeout: 20_000 });
    await expect(table.getByText(message(locale, 'SdrDecoderMeteor', 'passState.next'), { exact: true }).first()).toBeVisible();
    await dismissToasts(page, namesFor(locale).dismiss);
    await check('Meteor passes, the table');
  });
}
