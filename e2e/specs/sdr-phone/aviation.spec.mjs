import { expect, test } from '../../support/test.mjs';
import { LOCALES, ledger, message, namesFor, profile } from '../../support/uxSweep.mjs';

// App code (not a port).
// On a phone (project sdr-mobile: Pixel 7, touch): the Stations
// sheet's Aviation source at 320 and 390 px in en, pl, de and it, with the
// airports near EPWA listed (the committed data, served by `next start`).
// uxSweep's ledger() checks fit (no sideways scroll, 1.4.10), axe and the
// focus walk; then every press in the body is at least 48 px tall (2.5.8,
// the SDR touch rule) and the sheet scrolls to its last row.

const SIZES = [{ width: 320, height: 568 }, { width: 390, height: 844 }];
const SHEET = 'dialog[open], [role="dialog"][aria-modal="true"]';
const sheet = page => page.locator(SHEET);
/** The BottomBar: Radio · Tune · Bookmarks · Scanner · More, in that order in every locale. */
const barItem = (page, index) => page.locator('nav').filter({ has: page.locator('ul > li') }).last().locator('ul > li').nth(index).locator('button, a').first();

test.describe('RTL-SDR: Aviation on a phone', () => {
  for (const locale of LOCALES) {
    test(`${locale}: the Aviation sheet fits at 320 and 390 px, 48 px presses, the sheet scrolls`, async ({ page, rtlsdr, storage, axe }, testInfo) => {
      test.setTimeout(180_000);
      void rtlsdr;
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
        .getByRole('radio', { name: m('SdrStations', 'source.aviation') }).click();
      const body = page.getByTestId('sdr-aviation');
      await expect(body.getByText(m('SdrAviation', 'notice'))).toBeVisible();
      await body.getByRole('searchbox').fill('EPWA');
      await body.getByRole('button', { name: m('SdrAviation', 'search.submit') }).click();
      await expect(body.locator('[data-airport="EPWA"]')).toBeVisible();

      for (const size of SIZES) {
        await page.setViewportSize(size);
        await book.check(`${locale} Aviation sheet ${size.width}×${size.height}`, { surface: SHEET });

        // Every press is 48 px tall on a touch screen (the switch's own
        // 24 px track has its larger hit area; menu items are closed).
        const small = await body.evaluate(root => [...root.querySelectorAll('button:not([role="switch"]), input')]
          .filter(el => el.checkVisibility())
          .map(el => ({
            name: el.getAttribute('aria-label') || el.textContent.trim(),
            // A field's press is its whole box (the Input primitive's border box).
            h: Math.round((el.tagName === 'INPUT' ? el.parentElement : el).getBoundingClientRect().height),
          }))
          .filter(entry => entry.h < 48));
        expect(small, `${locale} ${size.width}: presses under 48 px`).toEqual([]);

        // The sheet scrolls to the last row, and that row is pressable there.
        const last = body.locator('button').last();
        await last.scrollIntoViewIfNeeded();
        await expect(last).toBeInViewport();
        const hit = await last.evaluate(el => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        });
        expect(hit, `${locale} ${size.width}: the last row is covered`).toBe(true);
      }
      await book.verdict();
    });
  }
});
