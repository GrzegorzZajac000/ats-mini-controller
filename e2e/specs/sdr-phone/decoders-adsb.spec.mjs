// App code (not a port).
import { expect, test } from '../../support/test.mjs';
import { clippedTexts, expectFits, startDecoder } from '../../support/sdr.mjs';
import { LOCALES, dismissToasts, message, namesFor } from '../../support/uxSweep.mjs';

// ADS-B, POCSAG and ACARS on a phone (project sdr-mobile, Pixel 7 at 390 × 844),
// against the fake's `decoders` antenna, in every locale: the ADS-B
// card (more than 8 columns, so its table stacks as labelled cards) in each view after the responsibility notice, and the POCSAG
// and ACARS cards, each at 390 and 320 px with nothing cut and axe clean
// (1.4.10).

test.use({ rtlsdrScenario: 'decoders' });

// The VFO stays NFM (POCSAG's fm tap needs it; ACARS reads the iq tap at
// the VFO's frequency in any mode).
async function tuneTo(page, locale, mhz) {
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

// The card is taller than the phone: its top (the Stop button) goes to the
// top of the page's scroll box, below the sticky chrome (scroll-padding-top),
// and toasts (a "losing samples" warning under load) are dismissed first, so
// axe judges the card and not what lies over it.
async function fitsBoth(page, axe, surface, label, locale) {
  await dismissToasts(page, namesFor(locale).dismiss);
  await page.locator(surface).first().evaluate(el => el.scrollIntoView({ block: 'start' }));
  for (const width of [390, 320]) {
    await expectFits(page, width, 'page', `${label} at ${width}`);
    expect(await clippedTexts(page, surface), `${label} at ${width}`).toEqual([]);
    expect(await axe.scan({ include: surface }), `${label} at ${width}`).toEqual([]);
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

for (const locale of LOCALES) {
  test(`${locale}: the notice, ADS-B in every view, POCSAG and ACARS, at 390 and 320 px`, async ({ page, rtlsdr, axe }) => {
    test.setTimeout(240_000);
    const d = path => message(locale, 'SdrDecoders', path);
    await page.goto(`/${locale}`);
    const connect = page.getByTestId('sdr-connect');
    await connect.getByLabel(message(locale, 'SdrConnect', 'sampleRate'), { exact: true }).selectOption('2400000');
    await connect.getByRole('button', { name: namesFor(locale).pair }).first().click();
    await expect(page.locator('[data-sdr-freq]').first()).toBeVisible({ timeout: 15_000 });
    await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 15_000 }).toBeGreaterThan(0);
    const viewsOf = card => card.getByRole('group', { name: d('card.view') });
    const stop = (card, id) => card.getByRole('button', { name: d('card.stopName').replace('{name}', d(`names.${id}`)) }).click();

    // ADS-B: the capture centred on 1090 MHz (a VFO 600 kHz above it).
    await tuneTo(page, locale, '1090.6');
    await rtlsdr.expectCentre(1_090_000_000);
    await openDecoders(page, locale);
    // The page's first decoder start (ADS-B) asks for the responsibility notice.
    const notice = await startDecoder(page, 'adsb', 'active', { locale, notice: 'leave' });
    await fitsBoth(page, axe, 'dialog[open]', `${locale} responsibility notice`, locale);
    await notice.getByRole('button', { name: d('notice.accept') }).click();
    await expect(notice).toBeHidden();
    const adsb = page.getByTestId('sdr-output-bar').locator('[data-decoder-id="adsb"]');
    await expect(adsb.getByText('LOT123').first()).toBeVisible({ timeout: 20_000 });
    await expect(adsb.getByText('DLH7EM').first()).toBeVisible({ timeout: 20_000 });
    for (const view of ['table', 'map', 'list']) {
      await viewsOf(adsb).getByRole('button', { name: d(`card.views.${view}`), exact: true }).click();
      if (view === 'map') await expect(adsb.locator('canvas')).toBeVisible({ timeout: 10_000 });
      // The alert row: the translated alert (labelKey), the aircraft as its meta.
      if (view === 'list') await expect(adsb.getByRole('row').filter({ hasText: message(locale, 'SdrDecoderAdsb', 'alerts.sq7700') }).filter({ hasText: '3C6DD4' })).toBeVisible({ timeout: 20_000 });
      await fitsBoth(page, axe, '[data-decoder-id="adsb"]', `${locale} ADS-B ${view}`, locale);
    }
    await stop(adsb, 'adsb');

    // POCSAG: acknowledged already, so no notice; then the DAPNET pages.
    await tuneTo(page, locale, '439.9875');
    const pocsag = await startDecoder(page, 'pocsag', 'active', { locale, notice: 'none' });
    await expect(pocsag.getByText('DAPNET TEST 1200').first()).toBeVisible({ timeout: 25_000 });
    await fitsBoth(page, axe, '[data-decoder-id="pocsag"]', `${locale} POCSAG`, locale);
    await stop(pocsag, 'pocsag');

    // ACARS: no notice either.
    await tuneTo(page, locale, '131.725');
    const acars = await startDecoder(page, 'acars', 'active', { locale, notice: 'none' });
    await expect(acars.getByText(/FUEL 12\.4 ETA 1432/).first()).toBeVisible({ timeout: 20_000 });
    await fitsBoth(page, axe, '[data-decoder-id="acars"]', `${locale} ACARS`, locale);
  });
}
