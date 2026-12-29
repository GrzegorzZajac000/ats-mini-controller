import { expect, test } from '../../support/test.mjs';

// The side panel's tab bodies in the phone sheets: a bookmark's
// Tune and a spot's Tune close their sheet (`radio:tuneStarted`) with VFO
// A on the frequency; the Bookmarks header and the Scanner form fit the
// sheet at 320 and 390 px in Polish and German (1.4.10), From / To one above
// the other under 400 px, the Scanner's choices 48 px tall on touch;
// axe finds nothing in any sheet body. The sheets themselves (titles, Back,
// focus) are in sheets.spec.mjs.

const SETTINGS = JSON.stringify({
  sticks: {},
  bookmarks: [
    { id: 'bm-tower', name: 'Tower', freqHz: 118_300_000, mode: 'am', group: 'Airband', showOnSpectrum: false },
    { id: 'bm-aprs', name: 'APRS', freqHz: 144_800_000, mode: 'nfm', group: 'Favourites', showOnSpectrum: false },
  ],
});

// A POTA activation in the ATS stations spec's shape (/api/pota's `spots`).
const POTA_FT8 = { activator: 'K1ABC', reference: 'US-0001', park: 'Acadia', freqKHz: 7074, freqHz: 7_074_000, mode: 'FT8', spotTime: '2026-09-28T12:25:00' };

// What each locale calls the things the checks reach (the BottomBar and the
// sheets' titles: Controller.views, AppShell.bottomBar, SdrWorkspace.panel).
const LOCALES = {
  en: { path: '/en', label: 'English', sections: 'Sections', bookmarks: 'Bookmarks', scanner: 'Scanner', stations: 'Stations', more: 'More', stationsTile: /^Stations$/ },
  pl: { path: '/pl', label: 'Polski', sections: 'Sekcje', bookmarks: 'Zakładki', scanner: 'Skaner', from: 'Od', to: 'Do', close: 'Zamknij' },
  de: { path: '/de', label: 'Deutsch', sections: 'Bereiche', bookmarks: 'Lesezeichen', scanner: 'Scanner', from: 'Von', to: 'Bis', close: 'Schließen' },
};
const LANGUAGE_BUTTON = { en: ['Language: English', 'Language'], pl: ['Język: Polski', 'Język'] };

const freq = page => page.getByRole('spinbutton', { name: 'VFO A frequency' });

/**
 * Pair the fake stick and wait for its stream. sdr.mjs's pair() also reads
 * "USB · Blog V4" in the status strip, which the phone strip does not
 * show, so the phone checks the stream itself.
 */
async function pairPhone(page, rtlsdr) {
  await page.getByTestId('sdr-connect').getByRole('button', { name: 'Choose your receiver' }).click();
  await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 10_000 }).toBeGreaterThan(0);
}

/**
 * Switch the language from the header (shown from 640 px: the window goes to
 * 1440 for the press and back to `width` after), from `from` ('en' | 'pl').
 */
async function switchTo(page, from, locale, width) {
  const [button, list] = LANGUAGE_BUTTON[from];
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('banner').getByRole('button', { name: button }).click();
  await page.getByRole('banner').getByRole('list', { name: list }).getByRole('link', { name: LOCALES[locale].label }).click();
  await page.waitForURL(url => url.pathname === LOCALES[locale].path);
  await expect(page.getByTestId('sdr-workspace')).toBeVisible();
  await page.setViewportSize({ width, height: 844 });
}

/**
 * Press a control from the keyboard: the same control a tap reaches (2.1.1).
 * Until the phone Radio view lands the paired page is wider than
 * the phone and a tap on the fixed BottomBar lands on the workspace
 * (sdr-phone/shell.spec.mjs says the same).
 */
async function press(control) {
  await control.focus({ timeout: 3_000 });
  await control.press('Enter');
}

/** A sheet from the BottomBar (Stations: More, then its tile), in any locale. */
async function openSheet(page, locale, which) {
  const names = LOCALES[locale];
  const bar = page.getByRole('navigation', { name: names.sections });
  if (which === 'stations') {
    await press(bar.getByRole('button', { name: names.more }));
    await press(page.getByRole('button', { name: names.stationsTile }));
  } else {
    await press(bar.getByRole('button', { name: names[which] }));
  }
  const sheet = page.getByRole('dialog', { name: names[which] });
  await expect(sheet).toBeVisible({ timeout: 3_000 });
  return sheet;
}

/** Two frames, so a resize's layout has settled. */
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/**
 * What does not fit inside the shown tab body of a sheet, as strings (none =
 * it fits): the page scrolling sideways, a control, label or line reaching
 * past the body's box, text clipped other than by an ellipsis. Hidden things
 * (a closed tab, a visually hidden name) have no box and do not count.
 */
async function bodyProblems(panel) {
  return panel.evaluate(el => {
    const problems = [];
    const root = document.documentElement;
    if (root.scrollWidth > window.innerWidth) problems.push(`page scrolls sideways: ${root.scrollWidth} > ${window.innerWidth}`);
    const body = [...el.querySelectorAll('[role="tabpanel"]')].find(p => !p.hidden) ?? el;
    const frame = body.getBoundingClientRect();
    const name = node => `${node.tagName.toLowerCase()} "${(node.getAttribute('aria-label') ?? node.textContent ?? '').trim().slice(0, 30)}"`;
    for (const node of body.querySelectorAll('button, input, select, textarea, label, p, h2, h3, [role="radio"], [role="radiogroup"]')) {
      const box = node.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1) continue;
      if (box.left < frame.left - 0.5 || box.right > frame.right + 0.5) {
        problems.push(`${name(node)} outside the body: ${Math.round(box.left)}–${Math.round(box.right)} in ${Math.round(frame.left)}–${Math.round(frame.right)}`);
      }
      const style = getComputedStyle(node);
      const field = ['INPUT', 'SELECT', 'TEXTAREA'].includes(node.tagName);
      if (!field && style.textOverflow !== 'ellipsis' && style.overflowX !== 'visible' && node.scrollWidth > node.clientWidth + 1) {
        problems.push(`${name(node)} clipped: ${node.scrollWidth} > ${node.clientWidth}`);
      }
    }
    return [...new Set(problems)];
  });
}

async function expectBodyFits(page, panel, label) {
  await settle(page);
  await expect.poll(() => bodyProblems(panel), { message: label, timeout: 5_000, intervals: [50, 100, 250, 500] }).toEqual([]);
}

test.describe('RTL-SDR on a phone: the side panel bodies in their sheets', () => {
  test('Bookmarks: a row\'s Tune closes the sheet and VFO A follows; axe clean', async ({ page, rtlsdr, storage, axe }) => {
    test.setTimeout(60_000);
    await storage.seed({ 'ats-mini-sdr-settings': SETTINGS });
    await page.goto('/en');
    await pairPhone(page, rtlsdr);
    const sheet = await openSheet(page, 'en', 'bookmarks');
    const panel = page.getByTestId('sdr-side-panel');
    await expect(sheet.getByRole('searchbox', { name: 'Search bookmarks' })).toBeVisible();
    await expectBodyFits(page, panel, 'the Bookmarks body at 390 px');
    expect(await axe.scan({ include: '[data-testid="sdr-side-panel"]' })).toEqual([]);

    await sheet.getByRole('button', { name: 'Tune to Tower' }).click();
    await expect(sheet).toBeHidden();
    await expect(freq(page)).toHaveAttribute('aria-valuenow', '118300000');
    // Focus went back to the page, not to <body>.
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  });

  test('Stations (More): nothing asks for spots before Spots; a spot\'s Tune closes the sheet with VFO A on the spot; the feed goes with the sheet', async ({ page, rtlsdr, api, axe }) => {
    test.setTimeout(60_000);
    await api.mock('/api/pota', { json: { spots: [POTA_FT8] } });
    let asked = 0;
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/pota') asked += 1;
    });
    await page.goto('/en');
    await pairPhone(page, rtlsdr);
    const sheet = await openSheet(page, 'en', 'stations');
    await page.waitForTimeout(500);
    expect(asked).toBe(0);
    await sheet.getByRole('radio', { name: 'Spots' }).click();
    const list = sheet.getByRole('list', { name: 'Live spots' });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    expect(asked).toBe(1);
    await expectBodyFits(page, page.getByTestId('sdr-side-panel'), 'the Stations body with Spots at 390 px');
    expect(await axe.scan({ include: '[data-testid="sdr-side-panel"]' })).toEqual([]);

    await list.getByRole('button', { name: 'Tune to K1ABC, 7074 kHz' }).click();
    await expect(sheet).toBeHidden();
    await expect(freq(page)).toHaveAttribute('aria-valuenow', '7074000');
    // The closed sheet keeps no feed mounted, so nothing polls behind it.
    await expect(page.getByTestId('sdr-spots')).toHaveCount(0);
  });

  for (const locale of ['pl', 'de']) {
    test(`the Bookmarks header and the Scanner form fit at 390 and 320 px (${locale}); From / To stack; 48 px choices; axe clean`, async ({ page, rtlsdr, storage, axe }) => {
      test.setTimeout(90_000);
      await storage.seed({ 'ats-mini-sdr-settings': SETTINGS });
      await page.goto('/en');
      await pairPhone(page, rtlsdr);
      await switchTo(page, 'en', 'pl', 390);
      if (locale === 'de') await switchTo(page, 'pl', 'de', 390);
      const names = LOCALES[locale];
      const panel = page.getByTestId('sdr-side-panel');

      const bookmarks = await openSheet(page, locale, 'bookmarks');
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await expectBodyFits(page, panel, `the ${locale} Bookmarks body at ${width} px`);
      }
      await page.keyboard.press('Escape');
      await expect(bookmarks).toBeHidden();

      await page.setViewportSize({ width: 390, height: 844 });
      const scanner = await openSheet(page, locale, 'scanner');
      const from = scanner.getByLabel(names.from, { exact: true });
      const to = scanner.getByLabel(names.to, { exact: true });
      await expect(from).toBeVisible();
      // The Scanner's segmented choices are 48 px tall on touch.
      for (const box of await scanner.getByRole('radiogroup').evaluateAll(groups => groups.map(g => g.getBoundingClientRect().height))) {
        // Layout boxes come back as fractions (47.99997 at 390 px): round before comparing.
        expect(Math.round(box), `${locale}: a segmented choice is ${box} px tall`).toBeGreaterThanOrEqual(48);
      }
      // A wrong entry shows its reason under the field; it has to fit too.
      await from.fill('abc');
      await from.press('Enter');
      await expect(from).toHaveAttribute('aria-invalid', 'true');
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await expectBodyFits(page, panel, `the ${locale} Scanner form at ${width} px`);
        // Both boxes in one frame: the sheet may still be scrolling the
        // focused field into view, and two boundingBox() calls straddled
        // that scroll (Chromium 159 via Playwright 1.65).
        const [a, b] = await page.evaluate(els => els.map(el => {
          const { y, height } = el.getBoundingClientRect();
          return { y, height };
        }), [await from.elementHandle(), await to.elementHandle()]);
        expect(b.y, `${locale} at ${width} px: To sits under From`).toBeGreaterThanOrEqual(a.y + a.height);
      }
      expect(await axe.scan({ include: '[data-testid="sdr-side-panel"]' })).toEqual([]);
    });
  }
});
