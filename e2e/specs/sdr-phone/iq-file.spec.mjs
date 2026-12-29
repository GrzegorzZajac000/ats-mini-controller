// App code (not a port). The IQ file's way in on a phone (WCAG 1.4.10): the connect card
// with "Open an IQ file" at 320, 360 and 390 px in en, pl, de and it with
// nothing past the window and no text cut, and the open dialog (a file
// whose metadata leaves the centre to the user) fitting too.
import { expect, test } from '../../support/test.mjs';
import { gqrxBin } from '../../support/iqFiles.mjs';
import { openIqFile } from '../../support/sdr.mjs';
import { LOCALES, fitProblems, frames, message } from '../../support/uxSweep.mjs';

const WIDTHS = [320, 360, 390];

test.describe('RTL-SDR mode on a phone: opening an IQ file', () => {
  test.beforeAll(() => {
    gqrxBin();
  });

  for (const locale of LOCALES) {
    test(`${locale}: the card and the open dialog fit at 320, 360 and 390 px`, async ({ page, rtlsdr }) => {
      test.setTimeout(90_000);
      expect(rtlsdr).toBeTruthy(); // seeds the RTL-SDR family; no stick is paired
      await page.goto(`/${locale}`);
      const card = page.getByTestId('sdr-connect');
      await expect(card).toBeVisible({ timeout: 15_000 });
      const open = card.getByRole('button', { name: message(locale, 'SdrIqFile', 'open') });
      await expect(open).toBeVisible();

      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 });
        await frames(page);
        await expect.poll(() => fitProblems(page), { message: `${locale} page at ${width} px`, timeout: 5_000 }).toEqual([]);
        await expect.poll(() => fitProblems(page, '[data-testid="sdr-connect"]'), { message: `${locale} card at ${width} px`, timeout: 5_000 }).toEqual([]);
        const box = await open.boundingBox();
        expect(Math.round(box.height), `${locale} button height at ${width} px`).toBeGreaterThanOrEqual(48);
      }

      await openIqFile(page, gqrxBin(), { button: open });
      const dialog = page.locator('dialog[open]');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('textbox', { name: message(locale, 'SdrIqFile', 'centre') })).toBeVisible();
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 });
        await frames(page);
        await expect.poll(() => fitProblems(page, 'dialog[open]'), { message: `${locale} dialog at ${width} px`, timeout: 5_000 }).toEqual([]);
      }
    });
  }
});
