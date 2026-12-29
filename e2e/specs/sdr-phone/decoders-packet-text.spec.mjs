// App code (not a port).
import { expect, test } from '../../support/test.mjs';
import { clippedTexts, expectFits, expectFocusNotOnBody, pair, sections, startDecoder } from '../../support/sdr.mjs';
import { LOCALES, message, namesFor } from '../../support/uxSweep.mjs';

// The real decoders on a phone (project sdr-mobile, Pixel 7 at 390 × 844),
// against the fake's `decoders` antenna: More → Decoders opens the
// Output bar on the tab, APRS on 144.800 MHz decodes there, then in every
// locale APRS and AIS cards fit 390 and 320 px in each view with nothing
// cut and axe clean (1.4.10), and the CTCSS badge fits the VFO bar.

test.use({ rtlsdrScenario: 'decoders' });

async function tuneTo(page, mhz) {
  const spin = page.locator('[data-sdr-freq]').first();
  await spin.focus();
  await page.keyboard.type(`${mhz}M`);
  await page.keyboard.press('Enter');
  await expect(spin).toHaveAttribute('aria-valuenow', String(Math.round(Number(mhz) * 1e6)));
}

// The phone's Output bar, collapsed, shows its tabs as buttons: open it on Decoders.
async function openDecoders(page, locale) {
  const output = page.getByTestId('sdr-output-bar');
  const name = message(locale, 'SdrDecoders', 'tab');
  if (await output.getByRole('tab', { name: new RegExp(`^${name}`) }).count() === 0) {
    await output.getByRole('button', { name, exact: true }).click();
  }
  await expect(output.getByRole('tab', { name: new RegExp(`^${name}`) })).toBeVisible();
}

// AIS's eleven-column table stacks its
// rows as labelled cards in a narrow container, and the message list's
// header takes the rows' two-line shape, so nothing is cut at 320 px.

async function fitsBoth(page, axe, surface, label) {
  for (const width of [390, 320]) {
    await expectFits(page, width, 'page', `${label} at ${width}`);
    expect(await clippedTexts(page, surface), `${label} at ${width}`).toEqual([]);
    expect(await axe.scan({ include: surface }), `${label} at ${width}`).toEqual([]);
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

test('More → Decoders, APRS on 144.800 MHz decodes on a phone', async ({ page, rtlsdr }) => {
  test.setTimeout(90_000);
  await page.goto('/en');
  await pair(page, { rtlsdr });
  await tuneTo(page, '144.8');

  await sections(page).getByRole('button', { name: 'More' }).click();
  const moreSheet = page.getByRole('dialog', { name: 'More' });
  await moreSheet.getByRole('region', { name: 'Radio tools' }).getByRole('button', { name: /^Decoders/ }).click();
  await expect(moreSheet).toBeHidden();
  await expect(page.getByTestId('sdr-output-bar').getByRole('tab', { name: /^Decoders/ })).toHaveAttribute('aria-selected', 'true');
  await expectFocusNotOnBody(page, 'More → Decoders');

  const card = await startDecoder(page, 'aprs');
  await expect(card.getByText(/^SP0ATS-9>APRS/).first()).toBeVisible({ timeout: 20_000 });
  await card.getByRole('button', { name: 'Stop APRS' }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId('sdr-output-bar').getByRole('button', { name: /^Add decoder/ })).toBeFocused();
});

for (const locale of LOCALES) {
  test(`${locale}: APRS and AIS cards in every view, the CTCSS badge, at 390 and 320 px`, async ({ page, rtlsdr, axe }) => {
    test.setTimeout(240_000);
    const d = path => message(locale, 'SdrDecoders', path);
    await page.goto(`/${locale}`);
    await page.getByTestId('sdr-connect').getByRole('button', { name: namesFor(locale).pair }).first().click();
    await expect(page.locator('[data-sdr-freq]').first()).toBeVisible({ timeout: 15_000 });
    await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);
    const viewsOf = card => card.getByRole('group', { name: d('card.view') });
    const stop = (card, id) => card.getByRole('button', { name: d('card.stopName').replace('{name}', d(`names.${id}`)) }).click();

    await tuneTo(page, '144.8');
    await openDecoders(page, locale);
    const aprs = await startDecoder(page, 'aprs', 'active', { locale });
    await expect(aprs.getByText(/^SP0ATS-9>APRS/).first()).toBeVisible({ timeout: 20_000 });
    for (const view of ['list', 'table', 'map']) {
      await viewsOf(aprs).getByRole('button', { name: d(`card.views.${view}`), exact: true }).click();
      if (view === 'map') await expect(aprs.locator('canvas')).toBeVisible({ timeout: 10_000 });
      await aprs.scrollIntoViewIfNeeded();
      await fitsBoth(page, axe, '[data-decoder-id="aprs"]', `${locale} APRS ${view}`);
    }
    await stop(aprs, 'aprs');

    await tuneTo(page, '145.5');
    const tones = await startDecoder(page, 'tones', 'active', { locale });
    const badge = page.locator('[data-sdr-tone="ctcss"]').first();
    await expect(badge).toBeVisible({ timeout: 15_000 });
    await expect(badge.getByRole('button', { name: message(locale, 'SdrWorkspace', 'tone.use') })).toBeVisible();
    await badge.scrollIntoViewIfNeeded();
    await fitsBoth(page, axe, '[data-sdr-tone]', `${locale} CTCSS badge`);
    await stop(tones, 'tones');

    await tuneTo(page, '162');
    const ais = await startDecoder(page, 'ais', 'active', { locale });
    await expect(ais.getByRole('row', { name: /211234560/ })).toBeVisible({ timeout: 20_000 });
    for (const view of ['table', 'map', 'list']) {
      await viewsOf(ais).getByRole('button', { name: d(`card.views.${view}`), exact: true }).click();
      if (view === 'map') await expect(ais.locator('canvas')).toBeVisible({ timeout: 10_000 });
      await ais.scrollIntoViewIfNeeded();
      await fitsBoth(page, axe, '[data-decoder-id="ais"]', `${locale} AIS ${view}`);
    }
  });
}
