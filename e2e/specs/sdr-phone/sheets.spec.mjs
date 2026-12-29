import { expect, test } from '../../support/test.mjs';
import { clippedTexts, pair, sections, switchLocale } from '../../support/sdr.mjs';

// The RTL-SDR workspace's phone sheets on the sdr-mobile
// project (Pixel 7, 390 × 844): Receiver settings from the Radio view, with
// its five sections as tabs; Bookmarks and Scanner from the BottomBar and
// Stations from More, one side-panel element titled by its tab; Back closes
// a sheet with focus back on the control that opened it; a loss closes the
// open sheet, the alert is in a live page and Reconnect has focus; a
// rotation to landscape keeps the Scanner open as the tablet's drawer. The
// sheets' bodies at 320 px and in other languages are in panels.spec.mjs and the fit sweeps.

// The settings sheet's tabs carry the short labels.
// Display and Recording left the rail.
const SECTIONS = ['Source', 'Radio', 'Audio'];
// Wideband survey and Signal history are hidden until they land.
// Decoders comes first while the registry has a decoder:
// the e2e build carries the probe decoders.
// Preferences: background play, screen awake.
const MORE_TILES = ['Decoders', 'Recordings', 'Calibrate frequency', 'Device info and USB test', 'Stations', 'Preferences', 'Logbook'];

// The Navigation API (Chromium) says which history entry is current: Back
// from a sheet must land on the entry the page had before it, and switching
// sheets must not add one.
const historyIndex = page => page.evaluate(() => window.navigation.currentEntry.index);

/** Two frames, so a resize's layout has settled. */
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function scanSheet(axe, label) {
  expect(await axe.scan({ include: '[role="dialog"][aria-modal="true"]' }), label).toEqual([]);
}

test.describe('RTL-SDR on a phone: the sheets', () => {
  test('Receiver settings: the Radio view\'s button opens the sheet with five tabs, a tab shows its section, Back closes it with focus on the button', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const before = await historyIndex(page);
    const button = page.locator('[data-sdr-open-settings]');
    await button.click();
    const sheet = page.getByRole('dialog', { name: 'Receiver settings' });
    await expect(sheet).toBeVisible();
    await expect(page).toHaveURL(/\/en#settings$/);
    await expect(sheet).toHaveAttribute('aria-modal', 'true');
    await expect(sheet.getByRole('tab')).toHaveText(SECTIONS);
    await expect(sheet.getByRole('tab', { name: 'Source' })).toHaveAttribute('aria-selected', 'true');
    await expect(sheet.getByRole('tabpanel', { name: 'Source' }).getByRole('combobox', { name: 'Sample rate' })).toBeVisible();
    // The sheet's title is the heading: no rail header, no disclosure triggers.
    await expect(sheet.getByRole('heading', { name: 'Receiver', exact: true })).toHaveCount(0);
    await expect(sheet.locator('[data-sdr-rail-trigger]')).toHaveCount(0);
    // The page under it is inert, the BottomBar included.
    await expect(sections(page).locator('xpath=ancestor-or-self::*[@inert]')).not.toHaveCount(0);
    await scanSheet(axe, 'the settings sheet on Source');

    await sheet.getByRole('tab', { name: 'Radio' }).click();
    await expect(sheet.getByRole('tab', { name: 'Radio' })).toHaveAttribute('aria-selected', 'true');
    await expect(sheet.getByRole('tabpanel', { name: 'Radio' }).getByRole('combobox', { name: 'Tail' })).toBeVisible();
    await expect(sheet.getByRole('tabpanel', { name: 'Source' })).toHaveCount(0);
    await scanSheet(axe, 'the settings sheet on Radio');

    await page.goBack();
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(/\/en$/);
    expect(await historyIndex(page)).toBe(before);
    await expect(button).toBeFocused();
  });

  test('Receiver settings at 390 px: Shift+Tab through every tab\'s controls never leaves the focused control under the sticky tablist (2.4.11)', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page);
    await page.locator('[data-sdr-open-settings]').click();
    const sheet = page.getByRole('dialog', { name: 'Receiver settings' });
    await expect(sheet).toBeVisible();
    for (const name of SECTIONS) {
      const tab = sheet.getByRole('tab', { name });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      const panel = sheet.getByRole('tabpanel', { name });
      // From the panel's last control back up to its tab, one Shift+Tab at a time.
      await panel.evaluate(el => {
        const tabbable = [...el.querySelectorAll('button, [href], input, select, textarea, [tabindex]')]
          .filter(n => n.tabIndex >= 0 && !n.disabled && n.checkVisibility());
        tabbable.at(-1).focus();
      });
      const covered = [];
      let checked = 0;
      for (let presses = 0; presses < 80; presses += 1) {
        const where = await page.evaluate(() => {
          const active = document.activeElement;
          const panelEl = active.closest('[role="tabpanel"]');
          if (!panelEl) return null;
          const list = active.closest('[role="dialog"]').querySelector('[role="tablist"]').getBoundingClientRect();
          const box = active.getBoundingClientRect();
          // A control hidden visually (a radio under its label) is checked by its label.
          const shown = box.width > 2 && box.height > 2 ? active : active.closest('label') ?? active.parentElement;
          const rect = shown.getBoundingClientRect();
          // The part of it the sheet's scroll box shows (the panel itself is
          // taller than the window): its centre is where a look lands.
          const port = active.closest('[role="dialog"]').lastElementChild.getBoundingClientRect();
          const top = Math.max(rect.top, port.top);
          const bottom = Math.min(rect.bottom, port.bottom);
          const hit = document.elementFromPoint(rect.left + rect.width / 2, (top + bottom) / 2);
          const reached = !!hit && (hit === shown || shown.contains(hit) || hit.contains(shown) || !!hit.closest('label')?.contains(active));
          // What is on top of it, if not itself: the tablist is the failure
          // here (a toast passing over the bottom of the sheet is not).
          const underTabs = !hit || !!hit.closest('[role="tablist"]');
          const name = (active.getAttribute('aria-label') || active.labels?.[0]?.textContent || active.textContent || active.tagName).trim().slice(0, 30);
          // The panel itself (focusable, the size of the body) is only partly
          // under the tablist: it must be reached, not wholly below it.
          const whole = active === panelEl;
          return { name, top: whole ? Infinity : Math.round(rect.top), listBottom: Math.round(list.bottom), reached, underTabs };
        });
        if (!where) break;
        checked += 1;
        if ((!where.reached && where.underTabs) || where.top < where.listBottom) {
          covered.push(`${name}: "${where.name}" top ${where.top} under the tablist (bottom ${where.listBottom}), reached ${where.reached}`);
        }
        await page.keyboard.press('Shift+Tab');
      }
      expect(covered, `the ${name} tab`).toEqual([]);
      // Not vacuous: the walk went through the body's controls to its tab.
      expect(checked, `${name}: controls checked`).toBeGreaterThan(3);
      await expect(tab).toBeFocused();
    }
  });

  test('the BottomBar\'s Bookmarks and Scanner open their sheets with their bodies, one history entry each; Back and Escape put focus on the bar button', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const before = await historyIndex(page);

    const bookmarksButton = sections(page).getByRole('button', { name: 'Bookmarks' });
    await bookmarksButton.click();
    const bookmarks = page.getByRole('dialog', { name: 'Bookmarks' });
    await expect(bookmarks).toBeVisible();
    await expect(bookmarksButton).toHaveAttribute('aria-expanded', 'true');
    await expect(bookmarks.getByRole('region', { name: 'Bookmarks' }).getByRole('searchbox', { name: 'Search bookmarks' })).toBeVisible();
    // No tab row: the BottomBar and More are the switchers.
    await expect(bookmarks.getByRole('tablist')).toHaveCount(0);
    await scanSheet(axe, 'the Bookmarks sheet');
    await page.goBack();
    await expect(bookmarks).toBeHidden();
    expect(await historyIndex(page)).toBe(before);
    await expect(bookmarksButton).toBeFocused();
    await expect(bookmarksButton).toHaveAttribute('aria-expanded', 'false');

    const scannerButton = sections(page).getByRole('button', { name: 'Scanner' });
    await scannerButton.click();
    const scanner = page.getByRole('dialog', { name: 'Scanner' });
    await expect(scanner).toBeVisible();
    await expect(scanner.getByRole('region', { name: 'Scanner' }).getByLabel('From', { exact: true })).toBeVisible();
    await scanSheet(axe, 'the Scanner sheet');
    expect(await historyIndex(page)).toBe(before + 1);
    // One side-panel element serves both sheets.
    await expect(page.getByTestId('sdr-side-panel')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(scanner).toBeHidden();
    await expect(page).toHaveURL(/\/en$/);
    expect(await historyIndex(page)).toBe(before);
    await expect(scannerButton).toBeFocused();
  });

  test('More: "Radio tools" lists the six built SDR tools, nothing pending, no Share; Stations opens the Stations sheet; Escape goes back to More', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const more = sections(page).getByRole('button', { name: 'More' });
    await more.click();
    const moreSheet = page.getByRole('dialog', { name: 'More' });
    await expect(moreSheet).toBeVisible();
    const tools = moreSheet.getByRole('region', { name: 'Radio tools' });
    await expect(tools.getByRole('button')).toHaveText(MORE_TILES.map(label => new RegExp(`^${label.replace(/[()]/g, '\\$&')}`)));
    await expect(moreSheet.getByRole('button', { name: /Share/ })).toHaveCount(0);
    // Nothing pending is offered; Calibrate is usable with a stick.
    await expect(tools.getByRole('button', { name: /^(Wideband survey|Signal history)/ })).toHaveCount(0);
    await expect(tools.getByRole('button', { name: /^Calibrate frequency/ })).not.toHaveAttribute('aria-disabled');

    await tools.getByRole('button', { name: 'Stations', exact: true }).click();
    const stations = page.getByRole('dialog', { name: 'Stations' });
    await expect(stations).toBeVisible();
    await expect(page).toHaveURL(/\/en#stations$/);
    await expect(stations.getByRole('region', { name: 'Stations' })).toBeVisible();
    await scanSheet(axe, 'the Stations sheet');
    await page.keyboard.press('Escape');
    await expect(stations).toBeHidden();
    await expect(more).toBeFocused();
  });

  test('a loss closes the open sheet: the alert is heard in a live page and focus is on Reconnect', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await sections(page).getByRole('button', { name: 'Bookmarks' }).click();
    const sheet = page.getByRole('dialog', { name: 'Bookmarks' });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('searchbox', { name: 'Search bookmarks' }).focus();
    await rtlsdr.set({ lostAfterMs: 300 });
    const alert = page.getByRole('alert').filter({ hasText: 'RTL-SDR disconnected' });
    await expect(alert).toBeVisible({ timeout: 10_000 });
    await expect(sheet).toBeHidden();
    await expect(alert).toContainText(/\d{2}:\d{2}:\d{2} UTC/);
    // Not inside an inert page: a screen reader hears it.
    expect(await alert.evaluate(node => node.closest('[inert]') === null)).toBe(true);
    // Nothing the sheet made inert is left; only the frozen spectrum is (by design).
    expect(await page.evaluate(() => [...document.querySelectorAll('[inert]')].map(node => node.dataset.testid ?? node.tagName)))
      .toEqual(['sdr-spectrum-section']);
    await expect(page.getByTestId('sdr-lost-banner').getByRole('button', { name: 'Reconnect' })).toBeFocused();
    await expect(page).toHaveURL(/\/en$/);
    // While lost, the sheets are unavailable.
    await expect(sections(page).getByRole('button', { name: 'Bookmarks' })).toBeDisabled();
  });

  test('a loss with focus on the BottomBar\'s Bookmarks (no sheet open): focus goes to Reconnect, never on <body> or the disabled button on the way', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const bookmarks = sections(page).getByRole('button', { name: 'Bookmarks' });
    await bookmarks.focus();
    await expect(bookmarks).toBeFocused();
    // Every frame, every attribute change that turns something off or hides
    // it, and every blur to nowhere, from now until the banner has focus.
    await page.evaluate(() => {
      window.__focus = [];
      const note = where => {
        const active = document.activeElement;
        const label = !active || active === document.body ? 'BODY' : (active.getAttribute('aria-label') || active.textContent || active.tagName).trim().slice(0, 30);
        window.__focus.push(`${where}:${label}${active?.disabled ? ':DISABLED' : ''}`);
      };
      document.addEventListener('focusout', event => { if (!event.relatedTarget) note('blur to nowhere'); }, true);
      new MutationObserver(() => note('mutation')).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'inert'] });
      const frame = () => {
        note('frame');
        if (!document.querySelector('[data-testid="sdr-lost-banner"]') || window.__frames++ < 30) requestAnimationFrame(frame);
      };
      window.__frames = 0;
      requestAnimationFrame(frame);
    });
    await rtlsdr.set({ lostAfterMs: 300 });
    const reconnect = page.getByTestId('sdr-lost-banner').getByRole('button', { name: 'Reconnect' });
    await expect(reconnect).toBeFocused({ timeout: 10_000 });
    await expect(bookmarks).toBeDisabled();
    await page.waitForTimeout(300);
    const samples = await page.evaluate(() => window.__focus);
    // Never on <body>, never blurred to nowhere, never left on the button the
    // stop turned off (focus moves before the button is disabled).
    expect(samples.filter(sample => /:BODY$|:DISABLED$|^blur to nowhere/.test(sample)), samples.slice(-12).join(' | ')).toEqual([]);
  });

  test('a rotation with the Scanner sheet open: landscape (844 × 390) shows the tablet drawer on Scanner, portrait the sheet again, the same element', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await sections(page).getByRole('button', { name: 'Scanner' }).click();
    await expect(page.getByRole('dialog', { name: 'Scanner' })).toBeVisible();
    const panel = page.getByTestId('sdr-side-panel');
    await panel.evaluate(node => { node.dataset.stamp = 'one'; });

    await page.setViewportSize({ width: 844, height: 390 });
    await settle(page);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('data-presentation', 'drawer');
    await expect(panel.getByRole('tab', { name: /^Scanner/ })).toHaveAttribute('aria-selected', 'true');
    await expect(panel).toHaveAttribute('data-stamp', 'one');
    expect(await page.evaluate(() => document.querySelectorAll('[inert]').length)).toBe(0);
    expect(await axe.scan({ include: '[data-testid="sdr-side-panel"]' })).toEqual([]);

    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page);
    await expect(page.getByRole('dialog', { name: 'Scanner' })).toBeVisible();
    await expect(panel).toHaveAttribute('data-presentation', 'sheet');
    await expect(panel).toHaveAttribute('data-stamp', 'one');
  });

  test('after the header\'s language switch (a 1440 px window) and back at 390 px, the closed sheets are not drawn and one opened at once takes focus; Escape closes it', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('banner').getByRole('button', { name: 'Language: English' }).click();
    await page.getByRole('banner').getByRole('list', { name: 'Language' }).getByRole('link', { name: 'Polski' }).click();
    await page.waitForURL(url => url.pathname === '/pl');
    await expect(page.getByTestId('sdr-workspace')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    // The sheets' own boxes are closed at once, not shown in the page while
    // a display transition from the wider layout runs.
    const box = surface => page.getByTestId(surface).evaluate(node => getComputedStyle(node.parentElement.parentElement).display);
    expect(await box('sdr-side-panel')).toBe('none');
    expect(await box('sdr-settings-rail')).toBe('none');
    const button = page.getByRole('navigation', { name: 'Sekcje' }).getByRole('button', { name: 'Zakładki' });
    await button.click();
    const sheet = page.getByRole('dialog', { name: 'Zakładki' });
    await expect(sheet).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(button).toBeFocused();
  });

  // The tiles are a third of a 320 px sheet each: every label and reason
  // stays inside its tile (WCAG 1.4.10), measured against the widest
  // languages. No stick needed: the workspace registers them from the
  // connect card on.
  for (const [locale, navName, moreName, toolsName] of [['pl', 'Sekcje', 'Więcej', 'Narzędzia radia'], ['de', 'Bereiche', 'Mehr', 'Radio-Werkzeuge']]) {
    test(`the Radio tools tiles fit at 320 px (${locale})`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(60_000);
      await page.setViewportSize({ width: 320, height: 844 });
      await page.goto(`/${locale}`);
      await expect(page.getByTestId('sdr-connect')).toBeVisible();
      await page.getByRole('navigation', { name: navName }).getByRole('button', { name: moreName }).click();
      const tools = page.getByRole('dialog', { name: moreName }).getByRole('region', { name: toolsName });
      await expect(tools.getByRole('button')).toHaveCount(MORE_TILES.length);
      const outside = await tools.evaluate(region => [...region.querySelectorAll('button')].flatMap(tile => {
        const box = tile.getBoundingClientRect();
        return [...tile.querySelectorAll('span')]
          .filter(span => {
            const text = span.getBoundingClientRect();
            return text.left < box.left - 0.5 || text.right > box.right + 0.5;
          })
          .map(span => `"${span.textContent}" outside its ${Math.round(box.width)} px tile`);
      }));
      expect(outside).toEqual([]);
    });
  }
});

// Device info's identity labels in the page's language
// (sentence case in the messages, capitals from the overline style), and
// the dialog fits a 390 px phone in Polish and German: no cut text, no
// sideways scroll, the dialog inside the window.
test.describe('RTL-SDR on a phone: Device info in Polish and German', () => {
  const CASES = [
    { locale: 'pl', switchTo: { from: 'English', label: 'Polski', path: '/pl' }, nav: 'Sekcje', more: 'Więcej', tile: /^Informacje o urządzeniu/, labels: ['Producent', 'Produkt', 'Numer seryjny', 'ID USB', 'Tuner', 'Kwarc'] },
    { locale: 'de', switchTo: { from: 'English', label: 'Deutsch', path: '/de' }, nav: 'Bereiche', more: 'Mehr', tile: /^Geräteinfo/, labels: ['Hersteller', 'Produkt', 'Seriennummer', 'USB-ID', 'Tuner', 'Quarz'] },
  ];
  for (const { locale, switchTo, nav, more, tile, labels } of CASES) {
    test(`${locale}: translated labels, fits at 390 px`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(60_000);
      await page.goto('/en');
      await pair(page);
      await switchLocale(page, switchTo);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole('navigation', { name: nav }).getByRole('button', { name: more }).click();
      await page.getByRole('dialog', { name: more }).getByRole('button', { name: tile }).click();
      const dialog = page.getByRole('dialog', { name: 'Blog V4' });
      await expect(dialog).toBeVisible();
      for (const label of labels) await expect(dialog.getByText(label, { exact: true })).toBeVisible();
      await expect(dialog.getByText(/MANUFACTURER|CRYSTAL|SERIAL/)).toHaveCount(0);
      // The USB table is wider than a phone (four columns, min 560 px) and
      // scrolls sideways in its own box, as a data table may (1.4.10): that
      // box is a named region a keyboard can reach and scroll (2.1.1).
      // Nothing else in the dialog is cut.
      const table = dialog.getByRole('region', { name: /USB/ });
      await expect(table).toHaveAttribute('tabindex', '0');
      await table.focus();
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => table.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
      const cut = (await clippedTexts(page, 'dialog[open]')).filter(text => !text.startsWith('clipped: div.tableWrap'));
      expect(cut, `${locale} dialog at 390 px`).toEqual([]);
      const box = await dialog.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(-0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(390.5);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    });
  }
});
