import { expect, test } from '../../support/test.mjs';
import { LOCALES, ledger, message, namesFor, profile } from '../../support/uxSweep.mjs';

// App code (not a port).
// On a phone (project sdr-mobile: Pixel 7, touch): Stations → Spots →
// PSK at 320 and 390 px in en, pl, de and it. Without a locator: the prompt
// and the Locator form; with an invalid one, its reason; with a valid one,
// the grid line and "Change locator". uxSweep's ledger() checks fit (1.4.10),
// axe and the focus walk at each step, and every press in the body is at
// least 48 px tall (2.5.8, the SDR touch rule). The feed's socket goes to
// Playwright's WebSocket route, never to mqtt.pskreporter.info.

const SIZES = [{ width: 320, height: 568 }, { width: 390, height: 844 }];
const SHEET = 'dialog[open], [role="dialog"][aria-modal="true"]';
const sheet = page => page.locator(SHEET);
/** The BottomBar: Radio · Tune · Bookmarks · Scanner · More, in that order in every locale. */
const barItem = (page, index) => page.locator('nav').filter({ has: page.locator('ul > li') }).last().locator('ul > li').nth(index).locator('button, a').first();

async function checkSizes(page, book, body, label) {
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await book.check(`${label} ${size.width}×${size.height}`, { surface: SHEET });
    const small = await body.evaluate(root => [...root.querySelectorAll('button, input')]
      .filter(el => el.checkVisibility())
      .map(el => ({
        name: el.getAttribute('aria-label') || el.textContent.trim(),
        h: Math.round((el.tagName === 'INPUT' ? el.parentElement : el).getBoundingClientRect().height),
      }))
      .filter(entry => entry.h < 48));
    expect(small, `${label} ${size.width}: presses under 48 px`).toEqual([]);
  }
}

test.describe('RTL-SDR: PSK Reporter spots on a phone', () => {
  for (const locale of LOCALES) {
    test(`${locale}: the PSK form and grid line fit at 320 and 390 px, 48 px presses`, async ({ page, rtlsdr, storage, axe, api }, testInfo) => {
      test.setTimeout(180_000);
      void rtlsdr;
      // Spots opens on POTA before PSK is chosen.
      await api.mock('/api/pota', { json: { spots: [] } });
      const routed = [];
      await page.routeWebSocket(/pskreporter/, ws => { routed.push(ws.url()); });
      const names = namesFor(locale);
      const m = (ns, path) => message(locale, ns, path);
      const book = ledger(page, axe, testInfo, { dismissName: names.dismiss });
      await storage.seed({ 'ats-mini-sdr-settings': profile({ vfos: 1 }) });
      await page.setViewportSize(SIZES[1]);
      await page.goto(`/${locale}`);
      await page.getByTestId('sdr-connect').getByRole('button', { name: names.pair }).click();
      await expect(page.locator('[data-sdr-freq]').first()).toBeVisible({ timeout: 15_000 });

      await barItem(page, 4).click();
      await expect(sheet(page)).toBeVisible();
      await sheet(page).getByRole('button', { name: names.stationsTile, exact: true }).click();
      await expect(page).toHaveURL(/#stations$/);
      await page.locator('#sdr-side-panel-stations [role="radiogroup"]').first()
        .getByRole('radio', { name: m('SdrStations', 'source.spots') }).click();
      await page.getByRole('radiogroup', { name: m('SdrStations', 'spots.source') })
        .getByRole('radio', { name: m('Controller', 'stations.source.psk') }).click();
      const body = page.getByTestId('sdr-spots-psk');
      await expect(body.getByText(m('SdrStations', 'spots.psk.prompt'))).toBeVisible();
      await checkSizes(page, book, body, `${locale} PSK prompt`);

      const field = body.getByRole('textbox', { name: m('SdrStations', 'spots.psk.locator') });
      await field.fill('ZZ12');
      await body.getByRole('button', { name: m('SdrStations', 'spots.psk.use') }).click();
      await expect(field).toHaveAttribute('aria-invalid', 'true');
      await checkSizes(page, book, body, `${locale} PSK invalid locator`);
      expect(routed).toEqual([]);

      await field.fill('KO02');
      await body.getByRole('button', { name: m('SdrStations', 'spots.psk.use') }).click();
      const change = body.getByRole('button', { name: m('SdrStations', 'spots.psk.change') });
      await expect(change).toBeFocused();
      await expect.poll(() => routed.length).toBe(1);
      await checkSizes(page, book, body, `${locale} PSK grid line`);
      await book.verdict();
    });
  }
});
