import { mkdirSync } from 'node:fs';
import sharp from 'sharp';
import { expect, test } from '../../support/test.mjs';
import { pair, switchLocale } from '../../support/sdr.mjs';

// Not a test: takes the app screenshots the site shows (public/images/app).
// Run after `yarn e2e:build` when the interface changes:
//
//   APP_SHOTS=1 npx playwright test e2e/specs/content/app-shots.spec.mjs --project=desktop-dark
//
// The radio is the tests' fake one; the station list is the real EiBi file.

const OUT = 'public/images/app';
const LOCALES = ['en', 'pl', 'de', 'it'];
const GUIDE_LOCALES = ['en', 'pl'];
const LANGUAGE = { pl: 'Polski', de: 'Deutsch', it: 'Italiano' };

// Written at a fixed width: the pages state the size, so nothing jumps.
async function save(target, name, width, options) {
  mkdirSync(OUT, { recursive: true });
  const png = await target.screenshot({ animations: 'disabled', caret: 'hide', ...options });
  const { height } = await sharp(png).resize({ width }).webp({ quality: 80 }).toFile(`${OUT}/${name}.webp`);
  console.log(`${name}.webp ${width}x${height}`);
}

test.skip(!process.env.APP_SHOTS, 'a generator, run by hand');
test.use({
  deviceScaleFactor: 2,
  viewport: { width: 1360, height: 850 },
  radioScenario: 'official250',
  radioConfig: {
    frameMs: 60,
    bandName: '31M',
    memory: [
      { slot: 1, band: '31M', hz: 9650000, mode: 'AM', name: 'Evening' },
      { slot: 2, band: '49M', hz: 6070000, mode: 'AM', name: 'Relax 49m' },
      { slot: 3, band: 'MW1', hz: 999000, mode: 'AM', name: 'MW night' },
      { slot: 4, band: 'VHF', hz: 101100000, mode: 'FM', name: 'Local FM' },
      { slot: 5, band: '20M', hz: 14230000, mode: 'USB', name: 'SSTV 20m' },
      { slot: 6, band: '40M', hz: 7100000, mode: 'LSB', name: 'Hams 40m' },
      { slot: 7, band: '25M', hz: 11810000, mode: 'AM', name: 'Morning' },
    ].map(m => ({ ...m, name: m.name.slice(0, 9) })),
    stations: [[9415, 34], [9500, 48], [9535, 22], [9580, 40], [9610, 28], [9650, 52], [9700, 31], [9740, 45], [9810, 25], [9875, 38]]
      .map(([khz, rssi]) => ({ hz: khz * 1000, rssi, snr: Math.round(rssi / 2) })),
  },
});

let eibi;
test.beforeAll(async () => {
  if (!process.env.APP_SHOTS) return;
  eibi = await (await fetch('https://atsminiradio.com/api/eibi')).text();
});

async function connect(page, api, locale, radio) {
  await api.eibi({ body: eibi });
  await api.mock('/api/pota', { json: { spots: [] } });
  await api.mock('/api/dxc', { json: { spots: [] } });
  // The sponsor card and the update notice are not what the picture is about.
  await page.addInitScript(() => localStorage.setItem('ats-mini-sponsor-card-dismissed', '1'));
  await page.goto(`/${locale}`);
  await page.locator('[data-track="connect"]').click();
  await expect(page.locator('main')).toContainText(/9.?650/);
  // The fake radio's captures are a colour gradient: show the drawn screen.
  await page.locator('main [role="switch"]').first().click();
  // Toasts leave by themselves.
  await expect(page.locator('[data-toast-item]')).toHaveCount(0, { timeout: 15_000 });
  // A capture already under way still lands; a change on the radio ends it.
  await radio.set({ volume: 36 });
  await expect(page.locator('main img[src^="data:image"]')).toHaveCount(0);
  await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
  await page.waitForTimeout(800);
}

for (const locale of LOCALES) {
  test(`controller ${locale}`, async ({ page, radio, api }) => {
    await connect(page, api, locale, radio);
    await save(page, `controller-${locale}`, 1360);
  });

  test(`phone ${locale}`, async ({ page, radio, api }) => {
    await page.setViewportSize({ width: 390, height: 780 });
    await connect(page, api, locale, radio);
    await save(page, `phone-${locale}`, 585);
  });

  test.describe(() => {
    test.use({ rtlsdrScenario: 'scanner', rtlsdrFamily: true });
    test(`rtl-sdr ${locale}`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(60_000);
      await page.goto('/en');
      await pair(page);
      if (locale !== 'en') {
        await switchLocale(page, { label: LANGUAGE[locale], path: `/${locale}` });
        await page.setViewportSize({ width: 1360, height: 850 });
      }
      await page.waitForTimeout(12_000);
      await save(page, `rtl-sdr-${locale}`, 1360);
    });
  });
}

for (const locale of GUIDE_LOCALES) {
  test(`memory and stations ${locale}`, async ({ page, radio, api }) => {
    await connect(page, api, locale, radio);
    const aside = page.locator('main aside');
    await save(aside, `memory-${locale}`, 800);
    await aside.getByRole('tab').nth(1).click();
    await page.waitForTimeout(1500);
    await save(aside, `stations-${locale}`, 800);
  });

  test(`scanner ${locale}`, async ({ page, radio, api }) => {
    test.setTimeout(90_000);
    await connect(page, api, locale, radio);
    await page.locator('[data-bridge-return="menu"] button').first().click();
    await page.locator('[data-bridge-return="menu"] li button').nth(1).click();
    const dialog = page.locator('dialog[open]');
    await dialog.getByRole('combobox').first().selectOption('31M');
    await dialog.getByRole('button', { name: /Start|Rozpocznij|Skanuj/ }).last().click();
    await page.waitForTimeout(45_000);
    await save(dialog, `scanner-${locale}`, 1200);
  });
}
