import { segmentAt } from '../../../src/sdr/bandplan.js';
import { expect, test } from '../../support/test.mjs';
import { clippedTexts, openSidePanel, openSidePanelTab, openSignals, pair, signalsInView, switchLocale, typeFrequency, vfoFrequencyHz } from '../../support/sdr.mjs';
import { channelToHz } from '../../../src/sdr/aviation/channels.js';

// Where pairing leaves the capture: VFO A (145.5 MHz) a quarter of 2.4 MS/s
// off DC (connect follows the VFO too).
const PAIRED_CENTRE_HZ = 144_900_000;

// "Signals in view" measures its noise floor inside the view: the fake
// stick's noise must not be listed, only its two carriers. It
// is a grid: Width, Bookmark and Band columns, ↑/↓, Enter tunes, B saves a
// bookmark, and it holds still while the user is in it or has paused it.

// The fit check covers the tab's own body (intro, toggle, grid). The Output
// bar's tab row still scrolls sideways at 1280 px with the side panel open
// ("Recordings" is cut): that row belongs to SdrCenterColumn and is
// not hidden here.
test.describe('RTL-SDR mode: Signals in view', () => {
  test('lists exactly the two carriers, and nothing once zoomed in between them', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    await openSignals(page);

    const near = (list, expected) => list.length === expected.length && expected.every((hz, i) => Math.abs(list[i] - hz) <= 2_000);
    const carriers = [145_200_000, 145_800_000];
    await expect.poll(async () => near(await signalsInView(page), carriers), { timeout: 10_000 }).toBe(true);
    // Stays exactly the two for 2 s (four refreshes): no noise peak flickers in.
    for (let i = 0; i < 8; i++) {
      expect(near(await signalsInView(page), carriers), `poll ${i}`).toBe(true);
      await page.waitForTimeout(250);
    }

    // Three zooms: a 300 kHz view around 145.5 MHz, between the carriers.
    const zoomIn = page.getByRole('button', { name: /^Zoom in/ });
    for (let i = 0; i < 3; i++) await zoomIn.click();
    await expect(page.getByText('No signals above the noise in view.')).toBeVisible({ timeout: 10_000 });
    expect(await signalsInView(page)).toEqual([]);
  });

  test('the grid: a narrow Width, ↓ and Enter tune VFO A, B saves a bookmark, Pause holds the rows', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    await openSignals(page);
    const output = page.getByTestId('sdr-output-bar');
    const grid = output.getByRole('grid', { name: 'Signals in view' });
    const rows = grid.locator('tr[data-signal-hz]');
    await expect(rows).toHaveCount(2, { timeout: 10_000 });

    // Both carriers are narrow: the Width column reads under 2 kHz.
    for (const row of await rows.all()) {
      const width = Number((await row.getByRole('gridcell').nth(2).innerText()).replace(/[^\d.]/g, ''));
      expect(width, 'Width in kHz').toBeLessThan(2);
      expect(width).toBeGreaterThan(0);
    }
    // The Band cell names the band-plan segment of the signal.
    const band = segmentAt('region1', 145_200_000)?.label ?? '—';
    await expect(rows.first().getByRole('gridcell').nth(4)).toHaveText(band);
    await expect(grid.getByRole('columnheader')).toHaveText(['Frequency', 'Level', 'Width', 'Bookmark', 'Band']);

    // One tab stop: Tab from the toggle lands on the first row, the next Tab leaves the grid.
    const pauseButton = output.getByRole('button', { name: 'Pause updates' });
    await pauseButton.focus();
    await page.keyboard.press('Tab');
    await expect(rows.first()).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(rows.first()).not.toBeFocused();
    await expect(rows.nth(1)).not.toBeFocused();
    await pauseButton.focus();

    // The first click on a row tunes, with focus starting outside the grid:
    // the paused note appears BELOW the grid, so nothing moves under the pointer.
    await rows.nth(1).click({ position: { x: 20, y: 3 } });
    const spinFirst = page.getByRole('spinbutton', { name: 'VFO A frequency' });
    await expect(spinFirst).toHaveAttribute('aria-valuenow', '145800000');
    await rows.first().click({ position: { x: 20, y: 3 } });
    await expect(spinFirst).toHaveAttribute('aria-valuenow', '145200000');

    // Into the grid, one row down, Enter: VFO A moves to the second carrier.
    await rows.first().focus();
    await expect(output.getByText('Updates pause while you are in the list.')).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect(rows.nth(1)).toBeFocused();
    await page.keyboard.press('Enter');
    const spin = page.getByRole('spinbutton', { name: 'VFO A frequency' });
    await expect(spin).toHaveAttribute('aria-valuenow', '145800000');
    await expect(rows.nth(1).getByRole('gridcell').nth(3)).toHaveText('VFO A');
    await expect(rows.nth(1)).toHaveAttribute('data-tuned', '');

    const bookmarksTab = await openSidePanelTab(page, /^Bookmarks/);
    const bookmarksBefore = Number((await bookmarksTab.getAttribute('aria-label') ?? await bookmarksTab.innerText()).replace(/\D/g, '') || 0);
    // B on the first row: a bookmark at that carrier, the cell names it, one toast.
    await rows.first().focus();
    await page.keyboard.press('b');
    await expect(page.getByText(/^Bookmark saved:/)).toBeVisible();
    await expect(rows.first().getByRole('gridcell').nth(3)).toContainText('145.2');
    // One more entry, not two: the grid's B stops the workspace's own B.
    await expect(bookmarksTab).toHaveAccessibleName(`Bookmarks ${bookmarksBefore + 1}`);
    await page.waitForTimeout(500);
    await expect(bookmarksTab).toHaveAccessibleName(`Bookmarks ${bookmarksBefore + 1}`);

    // Pause updates: the rows stay when the carriers go; unpressed, the empty state shows.
    const pause = output.getByRole('button', { name: 'Pause updates' });
    await pause.click();
    await expect(pause).toHaveAttribute('aria-pressed', 'true');
    await rtlsdr.set({ carriers: [] });
    await page.waitForTimeout(2_000);
    await expect(rows).toHaveCount(2);
    await pause.click();
    await expect(pause).toHaveAttribute('aria-pressed', 'false');
    await expect(output.getByText('No signals above the noise in view.')).toBeVisible({ timeout: 10_000 });

    expect(await axe.scan({ include: '[data-testid="sdr-output-bar"]' })).toEqual([]);
  });

  // One transmitter is one row: the NFM carrier (a 1 kHz tone at 3 kHz
  // deviation, keyed 2 s in 6) is a line spectrum the finder would list five
  // times; the grid folds it into one row at its carrier.
  test.describe('scanner scenario', () => {
    test.use({ rtlsdrScenario: 'scanner' });

    test('a modulated NFM carrier is one row, within 5 kHz of its carrier', async ({ page, rtlsdr }) => {
      test.setTimeout(60_000);
      await page.goto('/en');
      await pair(page);
      await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
      await openSignals(page);
      // Frequency and Width are read from the DOM in ONE evaluate: reading the
      // rows, then asking Playwright for a cell of "the row at that frequency"
      // raced the 2 Hz refresh (the row was replaced between the two calls, the
      // locator waited its whole timeout and failed about one run in five).
      const rowsNow = () => page.getByTestId('sdr-output-bar').locator('tr[data-signal-hz]').evaluateAll(rows => rows.map(row => ({
        hz: Number(row.getAttribute('data-signal-hz')),
        width: row.querySelectorAll('td')[2]?.textContent ?? '',
      })));
      let seen = false;
      const widths = [];
      for (let i = 0; i < 40; i++) {
        const near = (await rowsNow()).filter(row => Math.abs(row.hz - 145_625_000) <= 12_000);
        expect(near.length, `rows round 145.625 MHz: ${near.map(r => r.hz)}`).toBeLessThanOrEqual(1);
        if (near.length === 1) {
          seen = true;
          expect(Math.abs(near[0].hz - 145_625_000)).toBeLessThanOrEqual(5_000);
          // A 1 kHz tone at 3 kHz deviation: its -26 dB width is 7 to 13 kHz. The
          // display averages and the fake keys on its own stream clock, so the
          // first and last frames of a transmission show part of its lines (one
          // bin wide): the widths are collected and judged below.
          widths.push(Number(near[0].width.replace(/[^\d.]/g, '')));
        }
        await page.waitForTimeout(250);
      }
      expect(seen, 'the keyed NFM carrier never showed').toBe(true);
      // The settled width is the median of the frames seen (a single frame under load read 14.1 kHz, a partly averaged spectrum),
      // and no frame may pass 15 kHz, more than a 12.5 kHz channel holds.
      const sorted = [...widths].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      expect(median, `median width of the NFM row: ${widths}`).toBeGreaterThanOrEqual(7);
      expect(median, `median width of the NFM row: ${widths}`).toBeLessThanOrEqual(13);
      expect(Math.max(...widths), `Widths of the NFM row: ${widths}`).toBeLessThanOrEqual(15);
    });
  });

  // The fit: a tuned + bookmarked row (the longest Bookmark text) and a wide
  // signal (the Width column). Every th and td must hold its text whole:
  // scrollWidth <= clientWidth with no ellipsis exemption.
  test.describe('fit with a wide signal', () => {
    test.use({ rtlsdrScenario: 'rds' });

    for (const { locale, label, path } of [
      { locale: 'en', label: 'English', path: '/en' },
      { locale: 'pl', label: 'Polski', path: '/pl' },
      { locale: 'de', label: 'Deutsch', path: '/de' },
      { locale: 'it', label: 'Italiano', path: '/it' },
    ]) {
      test(`the tab holds its text whole at 1280 px (${locale})`, async ({ page, rtlsdr }) => {
        test.setTimeout(90_000);
        await page.goto('/en');
        await pair(page);
        await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
        await typeFrequency(page, '99.0M');
        await rtlsdr.expectCentre(99_600_000); // a quarter of the rate off the VFO
        await typeFrequency(page, '98.8M');
        await openSignals(page);
        const grid = page.getByTestId('sdr-output-bar').getByRole('grid');
        const rows = grid.locator('tr[data-signal-hz]');
        await expect(rows.first()).toBeVisible({ timeout: 10_000 });
        const tunedRow = grid.locator('tr[data-tuned]');
        await expect(tunedRow).toHaveCount(1, { timeout: 10_000 });
        await tunedRow.focus();
        await page.keyboard.press('b');
        await expect(tunedRow.getByRole('gridcell').nth(3)).toContainText('(VFO A)');
        if (locale !== 'en') {
          await switchLocale(page, { from: 'English', label, path });
          await page.getByTestId('sdr-output-bar').locator('button').first().click();
        }
        await page.setViewportSize({ width: 1280, height: 900 });
        const table = page.getByTestId('sdr-output-bar').getByRole('grid');
        await expect(table.locator('tr[data-signal-hz]').first()).toBeVisible({ timeout: 10_000 });
        const cut = await table.evaluate(el => [...el.querySelectorAll('th, td')]
          .filter(cell => cell.scrollWidth > cell.clientWidth)
          .map(cell => `${cell.textContent.trim()} (${cell.scrollWidth} > ${cell.clientWidth})`));
        expect(cut, locale).toEqual([]);
        expect(await clippedTexts(page, '[data-testid="sdr-signals"]'), locale).toEqual([]);
      });
    }
  });

  test('the band plan list is the text twin of the strip, follows the region and the language', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    await openSignals(page);
    const plan = page.getByTestId('sdr-signals').locator('section', { has: page.getByRole('heading', { name: 'Band plan in view' }) });
    await expect(page.getByRole('heading', { name: 'Band plan in view' })).toBeVisible();
    // A view with more than six segments lists six and keeps the rest behind a Disclosure.
    const showAll = plan.getByRole('button', { name: /^Show all \d+ segments$/ });
    const total = Number(/\d+/.exec(await showAll.textContent())[0]);
    expect(total).toBeGreaterThan(6);
    await expect(showAll).toHaveAttribute('aria-expanded', 'false');
    await expect(plan.getByRole('listitem')).toHaveCount(6);
    await showAll.click();
    await expect(showAll).toHaveAttribute('aria-expanded', 'true');
    await expect(plan.getByRole('listitem')).toHaveCount(total);
    const list = plan;
    await expect(list.getByText('145.206–145.5625 MHz · FM simplex · Calling 145.500')).toBeVisible();
    // The band plan region is a display setting: the spectrum toolbar's
    // dialog.
    await page.getByRole('toolbar', { name: 'Spectrum tools' }).getByRole('button', { name: 'Display settings' }).click();
    const display = page.getByRole('dialog', { name: 'Display settings' });
    await display.locator('#sdr-display-region').selectOption('region2');
    await display.getByRole('button', { name: 'Close' }).click();
    await expect(list.getByText('145.2–145.5 MHz · Repeater outputs · FM')).toBeVisible();
    await expect(list.getByText('FM simplex')).toHaveCount(0);
    await page.getByRole('toolbar', { name: 'Spectrum tools' }).getByRole('button', { name: 'Display settings' }).click();
    await display.locator('#sdr-display-region').selectOption('region1');
    await display.getByRole('button', { name: 'Close' }).click();

    // Polish: the strip and the list read Polish.
    await switchLocale(page, { from: 'English', label: 'Polski', path: '/pl' });
    await page.getByTestId('sdr-output-bar').locator('button').first().click();
    await page.getByTestId('sdr-signals').getByRole('button', { name: /^Pokaż wszystkie segmenty/ }).click();
    await expect(page.getByTestId('sdr-signals').getByText('145,206–145,5625 MHz · FM simpleks · Wywoławcza 145,500')).toBeVisible();
    await expect(page.locator('[class*="bandLabel"]', { hasText: 'FM simpleks' }).first()).toBeVisible();
  });

  // The Output bar's tab row: the tabs wrap instead of scrolling sideways, so
  // no tab is cut off, with the side panel open or closed.
  for (const locale of ['en', 'pl', 'de', 'it']) {
    test(`the Output tab row fits at 1280 and 1440 px, side panel open and closed (${locale})`, async ({ page, rtlsdr }) => {
      test.setTimeout(90_000);
      await page.goto('/en');
      await pair(page);
      await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
      if (locale !== 'en') {
        const label = { pl: 'Polski', de: 'Deutsch', it: 'Italiano' }[locale];
        await switchLocale(page, { from: 'English', label, path: `/${locale}` });
      }
      await page.getByTestId('sdr-output-bar').locator('button').first().click();
      const check = async note => {
        const tabs = page.getByTestId('sdr-output-bar').getByRole('tablist');
        await expect(tabs).toBeVisible();
        const problems = await tabs.evaluate(list => [
          ...(list.scrollWidth > list.clientWidth + 1 ? [`tablist scrolls: ${list.scrollWidth} > ${list.clientWidth}`] : []),
          ...[...list.querySelectorAll('[role="tab"]')]
            .filter(tab => tab.scrollWidth > tab.clientWidth + 1 || tab.getBoundingClientRect().right > list.getBoundingClientRect().right + 1)
            .map(tab => `${tab.textContent.trim()} clipped`),
        ]);
        expect(problems, `${locale} ${note}`).toEqual([]);
      };
      // The live counts never move the row: 0, 9, 10 and 100 give one layout.
      const stable = async note => {
        const layouts = await page.getByTestId('sdr-output-bar').getByRole('tablist').evaluate(list => {
          const counts = [...list.querySelectorAll('[role="tab"] > span')];
          return ['0', '9', '10', '100'].map(text => {
            counts.forEach(span => { span.textContent = text; });
            return JSON.stringify({
              height: list.getBoundingClientRect().height,
              tops: [...list.querySelectorAll('[role="tab"]')].map(tab => Math.round(tab.getBoundingClientRect().top)),
            });
          });
        });
        expect(new Set(layouts).size, `${locale} ${note}: ${layouts.join(' | ')}`).toBe(1);
      };
      for (const width of [1280, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await check(`${width} open`);
        await stable(`${width} open`);
      }
      await openSidePanel(page);
      await page.locator('[data-testid="sdr-side-panel"] [data-sdr-panel-toggle]').click();
      for (const width of [1280, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await check(`${width} closed`);
        await stable(`${width} closed`);
      }
    });
  }

  // The airports the Aviation body lists become labels on the
  // spectrum (a strip under the band plan, aria-hidden) and a second group
  // under the band plan list, "Airport frequencies in view", whose rows tune.
  test('airport labels: the Aviation list draws them on the spectrum and lists them under the band plan; a row tunes', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    // No airport listed yet: no strip, no group.
    await expect(page.getByTestId('sdr-airport-labels')).toHaveCount(0);
    await openSidePanelTab(page, /^Stations/);
    const side = page.getByTestId('sdr-side-panel');
    await side.getByRole('radiogroup', { name: 'Source' }).getByRole('radio', { name: 'Aviation' }).click();
    const aviation = page.getByTestId('sdr-aviation');
    await aviation.getByRole('searchbox', { name: 'Airport, code, locator or lat, lon' }).fill('EPWA');
    await aviation.getByRole('button', { name: 'Find' }).click();
    // Tune the tower: the capture follows to the airband.
    await aviation.locator('[data-airport="EPWA"]').getByRole('button', { name: /^Tune to EPWA TWR, channel / }).first().click();
    const strip = page.getByTestId('sdr-airport-labels');
    await expect(strip).toBeVisible({ timeout: 10_000 });
    await expect(strip).toHaveAttribute('aria-hidden', 'true');
    await expect(strip.locator('[data-air-text^="EPWA TWR"]').first()).toBeAttached();
    // At least one name is drawn whole (not cut: hidden when it has no room).
    await expect.poll(() => strip.locator('[data-air-label]:not([data-tight])').count()).toBeGreaterThan(0);

    await openSignals(page);
    const group = page.getByTestId('sdr-airport-frequencies');
    await expect(group.getByRole('heading', { name: 'Airport frequencies in view' })).toBeVisible();
    const rows = group.locator('[data-air-row]');
    expect(await rows.count()).toBeGreaterThan(0);
    expect(await axe.scan({ include: '[data-testid="sdr-airport-frequencies"]' })).toEqual([]);
    // A row tunes VFO A to the carrier its channel names, in AM.
    const row = rows.last();
    const channel = /· ([\d.]+) MHz/.exec(await row.textContent())[1];
    const { hz } = channelToHz(channel);
    await row.click();
    await expect.poll(() => vfoFrequencyHz(page, 'A')).toBe(hz);
    await expect(page.getByLabel('Mode', { exact: true }).first()).toHaveValue('am');

    // The labels belong to the result and the switch, not to the
    // Aviation body: another source and a side panel on another tab keep
    // them; only "Show on the spectrum" turned off takes them away.
    const source = side.getByRole('radiogroup', { name: 'Source' });
    await source.getByRole('radio', { name: 'EiBi' }).click();
    await expect(aviation).toHaveCount(0);
    await expect(strip).toBeVisible();
    await expect(rows.first()).toBeVisible();
    await openSidePanelTab(page, /^Bookmarks/);
    await expect(strip).toBeVisible();
    await expect(rows.first()).toBeVisible();
    await openSidePanelTab(page, /^Stations/);
    await source.getByRole('radio', { name: 'Aviation' }).click();
    await aviation.getByRole('switch', { name: 'Show on the spectrum' }).click();
    await expect(strip).toHaveCount(0);
    await expect(group).toHaveCount(0);
    // Off survives the body's remount, and on brings the same result back.
    await source.getByRole('radio', { name: 'EiBi' }).click();
    await source.getByRole('radio', { name: 'Aviation' }).click();
    await expect(aviation.getByRole('switch', { name: 'Show on the spectrum' })).not.toBeChecked();
    await expect(strip).toHaveCount(0);
    await aviation.getByRole('switch', { name: 'Show on the spectrum' }).click();
    await expect(strip).toBeVisible();
  });
});
