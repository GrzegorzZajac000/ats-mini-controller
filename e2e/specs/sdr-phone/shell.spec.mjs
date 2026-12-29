import { expect, test } from '../../support/test.mjs';
import { pair, sections } from '../../support/sdr.mjs';

// The site chrome in RTL-SDR mode on a phone: the BottomBar's SDR
// items and the header's connection chip follow the stick, not the ATS port.
// What the sheets hold is in sdr-phone/sheets.spec.mjs.

const SDR_ITEMS = ['Radio', 'Tune', 'Bookmarks', 'Scanner', 'More'];
const ATS_ITEMS = ['Radio', 'Tune', 'Memory', 'Stations', 'More'];
const items = page => sections(page).getByRole('listitem');
const chip = page => page.getByRole('banner').locator('[data-state="connected"], [data-state="disconnected"]');

/** Press a BottomBar button on the controller; resolves to it. */
async function press(page, name) {
  const button = sections(page).getByRole('button', { name });
  await button.click();
  return button;
}

test.describe('RTL-SDR on a phone: the shell', () => {
  test('without a stick: Radio · Tune · Bookmarks · Scanner · More, the three disabled and the chip "Offline"; pairing turns them on and the chip says "USB"', async ({ page, rtlsdr }) => {
    void rtlsdr; // the fixture installs the fake stick and selects RTL-SDR before the first load
    test.setTimeout(60_000);
    await page.goto('/en');
    await expect(page.getByTestId('sdr-connect')).toBeVisible();
    await expect(items(page)).toHaveText(SDR_ITEMS);
    for (const name of ['Tune', 'Bookmarks', 'Scanner']) {
      const button = sections(page).getByRole('button', { name });
      await expect(button).toBeDisabled();
      await expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    }
    await expect(sections(page).getByRole('button', { name: 'More' })).toBeEnabled();
    await expect(chip(page)).toHaveText('Offline');
    await expect(chip(page)).toHaveAttribute('data-state', 'disconnected');

    await pair(page);
    for (const name of ['Tune', 'Bookmarks', 'Scanner']) await expect(sections(page).getByRole('button', { name })).toBeEnabled();
    await expect(chip(page)).toHaveText('USB');
    await expect(chip(page)).toHaveAttribute('data-state', 'connected');

    // The paired page (the phone Radio view) is no wider than the phone, so the
    // fixed bar stays on screen and takes presses.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test('Bookmarks opens its sheet (#bookmarks) and Back closes it, focus on the Bookmarks button', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const bookmarks = await press(page, 'Bookmarks');
    await expect(page).toHaveURL(/\/en#bookmarks$/);
    await expect(bookmarks).toHaveAttribute('aria-expanded', 'true');
    await expect(sections(page).getByRole('link', { name: 'Radio' })).not.toHaveAttribute('aria-current');
    // The sheet takes focus; Back closes it and hands focus back.
    const sheet = page.getByRole('dialog', { name: 'Bookmarks' });
    await expect(sheet).toBeVisible();
    await expect(sheet).toBeFocused();
    await page.goBack();
    await expect(page).toHaveURL(/\/en$/);
    await expect(sheet).toBeHidden();
    await expect(bookmarks).toHaveAttribute('aria-expanded', 'false');
    await expect(sections(page).getByRole('link', { name: 'Radio' })).toHaveAttribute('aria-current', 'page');
    await expect(bookmarks).toBeFocused();
  });

  test('on a guide: links to the controller with the sheet open, greyed out without a streaming stick', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en/guides');
    await expect(items(page)).toHaveText(SDR_ITEMS);
    for (const name of ['Tune', 'Bookmarks', 'Scanner']) {
      const link = sections(page).getByRole('link', { name });
      await expect(link).toHaveAttribute('aria-disabled', 'true');
      await expect(link).not.toHaveAttribute('href');
    }

    // The stick outlives a client-side trip to a guide (More > Explore > Guides).
    await page.goto('/en');
    await pair(page);
    await press(page, 'More');
    await page.getByRole('dialog', { name: 'More' }).getByRole('link', { name: 'Guides' }).click();
    await page.waitForURL(url => url.pathname === '/en/guides');
    for (const [name, hash] of [['Tune', 'tune'], ['Bookmarks', 'bookmarks'], ['Scanner', 'scanner']]) {
      const link = sections(page).getByRole('link', { name });
      await expect(link).toHaveAttribute('href', `/en#${hash}`);
      await expect(link).not.toHaveAttribute('aria-disabled');
    }
    await expect(chip(page)).toHaveText('USB');
    await sections(page).getByRole('link', { name: 'Bookmarks' }).click();
    await page.waitForURL(url => url.pathname === '/en' && url.hash === '#bookmarks');
    await expect(sections(page).getByRole('button', { name: 'Bookmarks' })).toHaveAttribute('aria-expanded', 'true');
  });

  test('choosing the ATS Mini in More brings the ATS items back', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await expect(items(page)).toHaveText(SDR_ITEMS);
    await press(page, 'More');
    await page.getByRole('dialog', { name: 'More' }).getByRole('radio', { name: 'ATS Mini' }).click();
    await expect(items(page)).toHaveText(ATS_ITEMS);
    // No ATS radio is connected: its sheets wait for one, and the chip says so.
    for (const name of ['Tune', 'Memory', 'Stations']) await expect(sections(page).getByRole('button', { name })).toBeDisabled();
    await expect(chip(page)).toHaveText('Offline');
  });

  // WCAG 1.4.10: five tiles share 320 px. Sized against Polish and German; the
  // ATS set shares the bar, so it is held to the same rule. Where every label
  // fits (390 px) the tiles stay equal. The page itself must not be wider than
  // the window either (a wider page widens the bar with it, so the tiles alone
  // cannot tell): a guide and the controller, before any receiver connects.
  test('at 320 px every label fits and no page scrolls sideways, in en, pl, de and it, in either family; at 390 px the tiles are equal', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(120_000);
    const words = {
      en: ['Sections', SDR_ITEMS, ATS_ITEMS],
      pl: ['Sekcje', ['Radio', 'Strojenie', 'Zakładki', 'Skaner', 'Więcej'], ['Radio', 'Strojenie', 'Pamięć', 'Stacje', 'Więcej']],
      de: ['Bereiche', ['Radio', 'Abstimmen', 'Lesezeichen', 'Scanner', 'Mehr'], ['Radio', 'Abstimmen', 'Speicher', 'Sender', 'Mehr']],
      it: ['Sezioni', ['Radio', 'Sintonia', 'Segnalibri', 'Scanner', 'Altro'], ['Radio', 'Sintonia', 'Memoria', 'Stazioni', 'Altro']],
    };
    await page.goto('/en/guides');
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 700 });
      for (const [locale, [label, sdr, ats]] of Object.entries(words)) {
        for (const [family, expected] of [['rtlsdr', sdr], ['ats', ats]]) {
          await page.evaluate(value => localStorage.setItem('ats-mini-device-family', value), family);
          for (const path of [`/${locale}/guides`, `/${locale}`]) {
            await page.goto(path);
            const bar = page.getByRole('navigation', { name: label });
            await expect(bar.getByRole('listitem')).toHaveText(expected);
            const fit = await bar.evaluate(nav => {
              const list = nav.querySelector('ul').getBoundingClientRect();
              const tiles = [...nav.querySelectorAll('li')].map(li => li.getBoundingClientRect());
              return {
                innerWidth: window.innerWidth,
                scrollWidth: document.documentElement.scrollWidth,
                clipped: [...nav.querySelectorAll('li span')]
                  .filter(span => span.scrollWidth > span.clientWidth)
                  .map(span => `${span.textContent} (${span.scrollWidth} > ${span.clientWidth})`),
                outside: tiles.filter(tile => tile.left < list.left - 0.5 || tile.right > list.right + 0.5).length,
                spread: Math.max(...tiles.map(t => t.width)) - Math.min(...tiles.map(t => t.width)),
              };
            });
            const where = `${width} px, ${path}, ${family}`;
            expect(fit.innerWidth, `${where}: layout viewport`).toBe(width);
            expect(fit.scrollWidth, `${where}: page width`).toBeLessThanOrEqual(width);
            expect(fit.clipped, `${where}: clipped labels`).toEqual([]);
            expect(fit.outside, `${where}: tiles outside the bar`).toBe(0);
            if (width === 390) expect(fit.spread, `${where}: unequal tiles`).toBeLessThan(1);
          }
        }
      }
    }
  });
});
