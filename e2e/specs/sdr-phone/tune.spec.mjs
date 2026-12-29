import { expect, test } from '../../support/test.mjs';
import { pair, sections } from '../../support/sdr.mjs';

// The phone's Tune sheet on the sdr-mobile
// project (Pixel 7, 390 × 844, touch): the BottomBar's Tune opens it; the
// on-screen keypad writes into the field without focusing it (the system
// keyboard stays shut); Tune tunes VFO A, closes the sheet and puts
// focus back on the BottomBar's Tune; the typed frequency is remembered in
// the settings key, so after a reload the Recent list offers it again;
// at 320 px in Polish and German nothing sticks out of the sheet; axe finds
// nothing on it.

const PAIR_BUTTON_BY_LOCALE = { en: 'Choose your receiver', pl: 'Wybierz odbiornik', de: 'Wähle deinen Empfänger' };
const sheetOf = page => page.getByRole('dialog', { name: 'Tune' });

async function scanSheet(axe, label) {
  expect(await axe.scan({ include: '[role="dialog"][aria-modal="true"]' }), label).toEqual([]);
}

/** What sticks out of the sheet sideways, or is cut inside it (none = fine). */
async function sheetProblems(sheet) {
  return sheet.evaluate(dialog => {
    const problems = [];
    const frame = dialog.getBoundingClientRect();
    if (frame.right > window.innerWidth + 0.5 || frame.left < -0.5) problems.push(`the sheet is ${Math.round(frame.width)} px wide`);
    const describe = el => `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}"`;
    for (const el of dialog.querySelectorAll('*')) {
      // The keypad's echo (a visually hidden status, 1 px and clipped, written
      // 400 ms after the last key) is for assistive tech and never drawn: it
      // is neither outside nor cut. Checked in its own test below.
      if (el.closest('[data-testid="sdr-tune-echo"]')) continue;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const box = el.getBoundingClientRect();
      if (!box.width) continue;
      if (box.left < frame.left - 0.5 || box.right > frame.right + 0.5) problems.push(`outside the sheet: ${describe(el)}`);
      if (el.tagName !== 'INPUT' && style.overflow !== 'visible' && style.textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 1) {
        problems.push(`scrolls or cuts sideways: ${describe(el)}`);
      }
    }
    return [...new Set(problems)];
  });
}

/** Every control of the sheet that a finger presses is 48 px tall or more (2.5.8). */
async function shortTargets(sheet) {
  return sheet.evaluate(dialog => [...dialog.querySelectorAll('button, input')]
    .filter(el => el.getBoundingClientRect().width > 0)
    .map(el => ({ name: (el.getAttribute('aria-label') || el.textContent || el.type).trim(), height: el.getBoundingClientRect().height }))
    // The kHz | MHz segments sit inside the 48 px field box, which is their target.
    .filter(({ name, height }) => height < 47.5 && !['kHz', 'MHz'].includes(name))
    .map(({ name, height }) => `${name}: ${Math.round(height)} px`));
}

test.describe('RTL-SDR on a phone: the Tune sheet', () => {
  test('the BottomBar\'s Tune opens it; 1 4 5 . 8 and Tune tune VFO A to 145.800 MHz, the sheet closes, focus back on Tune', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const opener = sections(page).getByRole('button', { name: 'Tune' });
    await opener.click();
    const sheet = sheetOf(page);
    await expect(sheet).toBeVisible();
    await expect(page).toHaveURL(/\/en#tune$/);
    await expect(opener).toHaveAttribute('aria-expanded', 'true');
    // The field is not focused: the keypad is the default path.
    const field = sheet.getByRole('textbox', { name: 'Frequency' });
    await expect(sheet).toBeFocused();
    await expect(field).toHaveAttribute('inputmode', 'decimal');
    await expect(sheet.getByRole('group', { name: 'Keypad' }).getByRole('button')).toHaveCount(12);
    expect(await shortTargets(sheet)).toEqual([]);
    await scanSheet(axe, 'the Tune sheet');

    // Fingers on the keys: the text grows, focus stays where it was.
    for (const key of ['1', '4', '5', '.', '8']) await sheet.getByRole('button', { name: key, exact: true }).tap();
    await expect(field).toHaveValue('145.8');
    await expect(field).not.toBeFocused();
    await expect(sheet).toBeFocused();
    await sheet.getByRole('button', { name: 'Delete the last digit' }).tap();
    await expect(field).toHaveValue('145.');
    await sheet.getByRole('button', { name: '8', exact: true }).tap();

    await sheet.getByRole('button', { name: 'Tune', exact: true }).tap();
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(/\/en$/);
    await expect(opener).toBeFocused();
    await expect(opener).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveAttribute('aria-valuenow', '145800000');
  });

  test('an entry the receiver cannot tune keeps the sheet and the text, says why; a typed "/width" sets the width', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await sections(page).getByRole('button', { name: 'Tune' }).click();
    const sheet = sheetOf(page);
    await expect(sheet).toBeFocused();
    for (const key of ['9', '9', '9', '9']) await sheet.getByRole('button', { name: key, exact: true }).tap();
    await sheet.getByRole('button', { name: 'Tune', exact: true }).tap();
    const field = sheet.getByRole('textbox', { name: 'Frequency' });
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toHaveValue('9999');
    await expect(field).toHaveAccessibleDescription('Not a frequency the receiver can tune: type 0–1766 MHz, e.g. 145.5 or 7074k.');
    await expect(sheet).toBeVisible();
    await expect(page).toHaveURL(/#tune$/);
    await scanSheet(axe, 'the Tune sheet with its reason');

    // The system keyboard's way: the field itself, with a width.
    await field.fill('162.4/12.5k');
    await expect(field).not.toHaveAttribute('aria-invalid');
    await field.press('Enter');
    await expect(sheet).toBeHidden();
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveAttribute('aria-valuenow', '162400000');
    await expect(page.getByTestId('sdr-phone-rows').getByRole('spinbutton', { name: /^Bandwidth/ })).toHaveAttribute('aria-valuenow', '12500');
  });

  test('a quick band tunes with its mode, width and step and is not remembered; the typed tunes are in Recent after a reload', async ({ page, rtlsdr, storage }) => {
    void rtlsdr;
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page);
    const opener = sections(page).getByRole('button', { name: 'Tune' });
    const sheet = sheetOf(page);
    // Two typed tunes: 145.8 MHz, then 7074 in kHz.
    await opener.click();
    await expect(sheet.getByText('Frequencies you type appear here.')).toBeVisible();
    for (const key of ['1', '4', '5', '.', '8']) await sheet.getByRole('button', { name: key, exact: true }).tap();
    await sheet.getByRole('button', { name: 'Tune', exact: true }).tap();
    await expect(sheet).toBeHidden();
    await expect(opener).toBeFocused();
    await opener.click();
    await sheet.getByRole('radio', { name: 'kHz' }).tap();
    for (const key of ['7', '0', '7', '4']) await sheet.getByRole('button', { name: key, exact: true }).tap();
    await sheet.getByRole('button', { name: 'Tune', exact: true }).tap();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveAttribute('aria-valuenow', '7074000');

    // The marine pill: channel 16, NFM 25 kHz, 25 kHz steps. A
    // pill draws the band only, on one line; the anchor is its description.
    await opener.click();
    const bands = sheet.getByRole('list', { name: 'Quick bands' });
    await expect(bands.getByRole('button')).toHaveText(['FM 88–108', 'Air 118–137', '2 m', 'Marine', 'PMR446', '70 cm', 'ISM 433']);
    await expect(bands.getByRole('button', { name: 'Marine' })).toHaveAccessibleDescription('156.800 MHz · NFM');
    const heights = await bands.getByRole('button').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().height)));
    expect(new Set(heights).size, `every pill is one line of the same height: ${heights}`).toBe(1);
    await bands.getByRole('button', { name: 'Marine' }).tap();
    await expect(sheet).toBeHidden();
    const rows = page.getByTestId('sdr-phone-rows');
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveAttribute('aria-valuenow', '156800000');
    await expect(rows.getByRole('combobox', { name: 'Mode' })).toHaveValue('nfm');
    await expect(rows.getByRole('spinbutton', { name: /^Bandwidth/ })).toHaveAttribute('aria-valuenow', '25000');
    await expect(rows.getByRole('combobox', { name: 'Step' })).toHaveValue('25000');

    // Stored in the settings key (no key of its own), newest first; the chip is not there.
    const stored = JSON.parse((await storage.dump())['ats-mini-sdr-settings']);
    expect(stored.recentTunes).toEqual([{ freqHz: 7_074_000, mode: 'nfm' }, { freqHz: 145_800_000, mode: 'nfm' }]);

    await page.reload();
    await pair(page);
    await sections(page).getByRole('button', { name: 'Tune' }).click();
    const recent = sheetOf(page).getByRole('list', { name: 'Recent' });
    await expect(recent.getByRole('button')).toHaveText(['7.074 NFM', '145.800 NFM']);
    await recent.getByRole('button', { name: '145.800 NFM' }).tap();
    await expect(sheetOf(page)).toBeHidden();
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveAttribute('aria-valuenow', '145800000');
  });

  test('turned to landscape with focus in the open sheet, focus goes to the VFO A frequency, and stays there turned back', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await sections(page).getByRole('button', { name: 'Tune' }).click();
    const sheet = sheetOf(page);
    await expect(sheet).toBeFocused();
    await sheet.getByRole('button', { name: '1', exact: true }).focus();
    await expect(sheet.getByRole('button', { name: '1', exact: true })).toBeFocused();
    const spin = page.getByRole('spinbutton', { name: 'VFO A frequency' });
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(spin).toBeFocused();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(spin).toBeFocused();
    await expect(sheet).toBeHidden();
  });

  // The widest languages at the narrowest width: the field, the keypad, the
  // chips, the recent rows and the reason stay inside the 320 px sheet.
  for (const { locale, pairName, nav, tune, tuneKey, title } of [
    { locale: 'pl', pairName: 'Wybierz odbiornik', nav: 'Sekcje', tune: 'Strojenie', tuneKey: 'Nastrój', title: 'Strojenie' },
    { locale: 'de', pairName: 'Wähle deinen Empfänger', nav: 'Bereiche', tune: 'Abstimmen', tuneKey: 'Abstimmen', title: 'Abstimmen' },
  ]) {
    test(`fits at 320 px in ${locale}, its reason and six recent tunes showing; axe finds nothing`, async ({ page, rtlsdr, storage, axe }) => {
      void rtlsdr;
      test.setTimeout(60_000);
      await storage.seed({
        'ats-mini-sdr-settings': JSON.stringify({
          recentTunes: [
            { freqHz: 1_296_000_000, mode: 'usb' },
            { freqHz: 446_006_250, mode: 'nfm' },
            { freqHz: 156_800_000, mode: 'nfm' },
            { freqHz: 98_800_000, mode: 'wfm' },
            { freqHz: 14_074_000, mode: 'usb' },
            { freqHz: 7_205_000, mode: 'am' },
          ],
        }),
      });
      await page.setViewportSize({ width: 320, height: 844 });
      await page.goto(`/${locale}`);
      await page.getByTestId('sdr-connect').getByRole('button', { name: pairName }).click();
      await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('[data-sdr-freq]')).toBeVisible();
      await page.getByRole('navigation', { name: nav }).getByRole('button', { name: tune }).click();
      const sheet = page.getByRole('dialog', { name: title });
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole('list').last().getByRole('button')).toHaveCount(6);
      for (const key of ['9', '9', '9', '9']) await sheet.getByRole('button', { name: key, exact: true }).tap();
      await sheet.getByRole('button', { name: tuneKey, exact: true }).tap();
      await expect(sheet.getByRole('textbox')).toHaveAttribute('aria-invalid', 'true');
      await expect.poll(() => sheetProblems(sheet), { message: `${locale} at 320 px`, timeout: 3_000 }).toEqual([]);
      expect(await shortTargets(sheet)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
      await scanSheet(axe, `the Tune sheet in ${locale} at 320 px`);
    });
  }

  test('the keypad\'s hidden echo exists after a pause and the fit check does not report it', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 320, height: 844 });
    await page.goto('/en');
    await pair(page);
    await sections(page).getByRole('button', { name: 'Tune' }).click();
    const sheet = sheetOf(page);
    for (const key of ['1', '4', '5']) await sheet.getByRole('button', { name: key, exact: true }).tap();
    const echo = sheet.getByTestId('sdr-tune-echo');
    await expect(echo).toHaveText('145 MHz', { timeout: 3_000 });
    // It is 1 px and clipped, which is exactly what the rule would flag.
    const box = await echo.evaluate(el => ({ w: el.getBoundingClientRect().width, clipped: el.scrollWidth > el.clientWidth + 1 || getComputedStyle(el).overflow !== 'visible' }));
    expect(box.w).toBeLessThanOrEqual(1);
    expect(await sheetProblems(sheet)).toEqual([]);
  });

  // The smallest phone the app supports (320 x 568): the sheet scrolls, so
  // what must hold is that the keypad is whole and inside the sheet, nothing
  // scrolls sideways, and scrolling the sheet to its end reaches the Recent
  // heading and its rows.
  for (const { locale, nav, tune, recent, pair: pairName } of [
    { locale: 'en', nav: 'Sections', tune: 'Tune', recent: 'Recent', pair: 'Choose your receiver' },
    { locale: 'pl', nav: 'Sekcje', tune: 'Strojenie', recent: 'Ostatnie', pair: 'Wybierz odbiornik' },
    { locale: 'de', nav: 'Bereiche', tune: 'Abstimmen', recent: 'Zuletzt eingegeben', pair: 'Wähle deinen Empfänger' },
  ]) {
    test(`at 320 × 568 in ${locale} the keypad is whole, nothing scrolls sideways and the Recent heading is reachable`, async ({ page, rtlsdr, storage }) => {
      void rtlsdr;
      test.setTimeout(60_000);
      await storage.seed({
        'ats-mini-sdr-settings': JSON.stringify({ recentTunes: [{ freqHz: 145_800_000, mode: 'nfm' }, { freqHz: 98_800_000, mode: 'wfm' }] }),
      });
      await page.setViewportSize({ width: 320, height: 568 });
      await page.goto(`/${locale}`);
      await page.getByTestId('sdr-connect').getByRole('button', { name: pairName }).click();
      await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
      await page.getByRole('navigation', { name: nav }).getByRole('button', { name: tune }).click();
      const sheet = page.getByRole('dialog', { name: tune });
      await expect(sheet).toBeVisible();
      await expect.poll(() => sheetProblems(sheet), { message: `${locale} at 320 x 568`, timeout: 3_000 }).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
      // Whole keypad: twelve keys, each fully inside the sheet's width, none squeezed.
      const keys = await sheet.getByRole('group').first().getByRole('button').evaluateAll(els => els.map(el => {
        const r = el.getBoundingClientRect();
        return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) };
      }));
      expect(keys).toHaveLength(12);
      for (const k of keys) {
        expect(k.left).toBeGreaterThanOrEqual(0);
        expect(k.right).toBeLessThanOrEqual(320);
        expect(k.width).toBeGreaterThanOrEqual(80);
        expect(k.height).toBeGreaterThanOrEqual(47);
      }
      // The sheet scrolls to the Recent heading, and its first row comes along.
      const heading = sheet.getByRole('heading', { name: recent });
      await heading.scrollIntoViewIfNeeded();
      const inView = await heading.evaluate(h => {
        let box = h.parentElement;
        while (box && getComputedStyle(box).overflowY !== 'auto') box = box.parentElement;
        const view = box.getBoundingClientRect();
        const at = h.getBoundingClientRect();
        return at.top >= view.top - 0.5 && at.bottom <= view.bottom + 0.5;
      });
      expect(inView).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    });
  }

  // The keypad is the whole point of the sheet, so what follows
  // it (Tune, the pills, the Recent heading) is in view without scrolling the
  // sheet at 390 × 844, in the widest copy. The field also shows the VFO's
  // frequency as its placeholder.
  for (const { locale, nav, tune, recent, unit, decimal } of [
    // The placeholder writes the page's decimal sign.
    { locale: 'en', nav: 'Sections', tune: 'Tune', recent: 'Recent', unit: 'MHz', decimal: '.' },
    { locale: 'pl', nav: 'Sekcje', tune: 'Strojenie', recent: 'Ostatnie', unit: 'MHz', decimal: ',' },
    { locale: 'de', nav: 'Bereiche', tune: 'Abstimmen', recent: 'Zuletzt eingegeben', unit: 'MHz', decimal: ',' },
  ]) {
    test(`at 390 × 844 in ${locale} the Recent heading is above the fold with six recent tunes; the field's placeholder is VFO A's frequency in ${unit}`, async ({ page, rtlsdr, storage }) => {
      void rtlsdr;
      test.setTimeout(60_000);
      await storage.seed({
        'ats-mini-sdr-settings': JSON.stringify({
          recentTunes: [
            { freqHz: 1_296_000_000, mode: 'usb' }, { freqHz: 446_006_250, mode: 'nfm' }, { freqHz: 156_800_000, mode: 'nfm' },
            { freqHz: 98_800_000, mode: 'wfm' }, { freqHz: 14_074_000, mode: 'usb' }, { freqHz: 7_205_000, mode: 'am' },
          ],
        }),
      });
      await page.goto(`/${locale}`);
      await page.getByTestId('sdr-connect').getByRole('button', { name: PAIR_BUTTON_BY_LOCALE[locale] }).click();
      await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
      const vfoHz = Number(await page.locator('[data-sdr-freq]').first().getAttribute('aria-valuenow'));
      await page.getByRole('navigation', { name: nav }).getByRole('button', { name: tune }).click();
      const sheet = page.getByRole('dialog', { name: tune });
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole('textbox')).toHaveAttribute('placeholder', (vfoHz / 1e6).toFixed(3).replace('.', decimal));
      const verdict = await sheet.evaluate((dialog, title) => {
        const heading = [...dialog.querySelectorAll('h3')].find(h => h.textContent.trim() === title);
        if (!heading) return { error: 'no heading' };
        let box = heading.parentElement;
        while (box && getComputedStyle(box).overflowY !== 'auto') box = box.parentElement;
        const view = box.getBoundingClientRect();
        const at = heading.getBoundingClientRect();
        return { scrollTop: box.scrollTop, headingBottom: Math.round(at.bottom), viewBottom: Math.round(view.bottom), headingTop: Math.round(at.top), viewTop: Math.round(view.top) };
      }, recent);
      expect(verdict.error).toBeUndefined();
      expect(verdict.scrollTop).toBe(0);
      expect(verdict.headingTop).toBeGreaterThanOrEqual(verdict.viewTop);
      expect(verdict.headingBottom, `Recent heading bottom vs the sheet's visible bottom less its 16 px of air (${JSON.stringify(verdict)})`).toBeLessThanOrEqual(verdict.viewBottom - 16);
    });
  }
});
