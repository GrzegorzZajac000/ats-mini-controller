import { expect, test } from '../../support/test.mjs';
import { openSidePanel, openSidePanelTab, pair, switchLocale } from '../../support/sdr.mjs';

/**
 * The stick streams. Its centre is the service's choice (a connect keeps
 * VFO A off the DC spike), so no spec here pins it.
 */
async function streaming(rtlsdr) {
  await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 10_000 }).toBeGreaterThan(0);
}


// The side panel's tablist at the desktop rail width, in all four locales, with the counts the labels carry: Bookmarks, Stations
// (the rows listed) and Scanner (its hits, from a short scan of the default
// antenna's steady carriers). Every tab label is whole inside the tablist (the Tabs
// primitive's padding and its hidden-scrollbar overflow could cut the last
// one). The counts are at their widest: 1 200 bookmarks (imports of that
// size happen) and 1 500 stations (a real EiBi schedule lists about that many
// at a busy hour under "All") both show "999+", and the Scanner count is
// written as 500 (its most).

const LOCALES = [
  { name: 'English', path: '/en', stations: 'Stations' },
  { name: 'Deutsch', path: '/de', stations: 'Sender' },
  { name: 'Polski', path: '/pl', stations: 'Stacje' },
  { name: 'Italiano', path: '/it', stations: 'Stazioni' },
];

const STATIONS = 1500;
const BOOKMARKS = 1200;
// Off the spectrum, so 1 200 labels do not slow the fake stick's page.
const SEEDED_SETTINGS = JSON.stringify({
  sticks: {},
  bookmarks: Array.from({ length: BOOKMARKS }, (_, i) => ({
    id: `bm-seed-${i}`, name: `Seed ${i + 1}`, freqHz: 400_000_000 + i * 25_000, mode: 'nfm', showOnSpectrum: false,
  })),
});
const row = (khz, station) =>
  String(khz).padEnd(14) + '0000-2400'.padEnd(9) + ''.padEnd(7) + 'CAN'.padEnd(4) + station.padEnd(25) + 'E'.padEnd(4) + 'ENA'.padEnd(12);
const BIG_SCHEDULE = [
  'EiBi shortwave schedule, valid 29 Mar 2026 - 25 Oct 2026, last update 20 Sep 2026',
  ';kHz:75       Time(UTC):93  Days:59  ITU:49  Station:201  Lng:49  Target:62  Remarks:135',
  ...Array.from({ length: STATIONS }, (_, i) => row(2300 + i * 5, `Station ${i + 1}`)),
  '',
].join('\n');

// The schedule only from the Download press. Nothing on the RTL-SDR page
// fetches it by itself any more (the ATS reader never starts the service
// on this family; stations.spec.mjs counts the requests); a request before
// the press would still be held with a 503, so the count is the press's.
async function serveOnPress(page, consoleGuard) {
  const state = { pressed: false };
  consoleGuard.allow(/status of 503/);
  await page.context().route('**/api/eibi', route => (state.pressed
    ? route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: BIG_SCHEDULE })
    : route.fulfill({ status: 503, body: 'held until the press' })));
  return state;
}

test.describe('RTL-SDR: the side panel tabs', () => {
  for (const { name, path, stations } of LOCALES) {
    test(`every tab label and its count is fully visible at 1280 and 1440 px (${path})`, async ({ page, rtlsdr, consoleGuard, storage }) => {
      test.setTimeout(60_000);
      await storage.seed({ 'ats-mini-sdr-settings': SEEDED_SETTINGS });
      const eibi = await serveOnPress(page, consoleGuard);
      await page.goto('/en');
      await pair(page);
      await streaming(rtlsdr);
      await openSidePanelTab(page, /^Stations/);
      const download = page.getByTestId('sdr-side-panel').getByRole('button', { name: 'Download the schedule' });
      await expect(download).toBeVisible();
      await page.waitForTimeout(500);
      eibi.pressed = true;
      await download.click();
      await expect(page.getByTestId('sdr-side-panel').getByRole('tab', { name: 'Stations 999+' })).toBeVisible({ timeout: 10_000 });
      // A scan of the default range (144.500–146.000 MHz) holds on a steady carrier: the Scanner tab counts the hit.
      await openSidePanelTab(page, /^Scanner/);
      await page.getByTestId('sdr-side-panel').locator('[data-scan-main]').click();
      await expect(page.getByTestId('sdr-side-panel').getByRole('tab', { name: /^Scanner \d+$/ })).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('sdr-side-panel').getByRole('button', { name: 'Stop' }).click();
      if (path !== '/en') await switchLocale(page, { label: name, path });
      // Past 999 a tab shows "999+".
      await expect(page.getByTestId('sdr-side-panel').getByRole('tab', { name: `${stations} 999+` })).toBeVisible();
      await expect(page.getByTestId('sdr-side-panel').getByRole('tab', { name: / 999\+$/ })).toHaveCount(2);
      // The Scanner's real worst case is 500 hits (the service's cap): written
      // into its count for the measure (layout only; React does not re-render
      // the tab before the measure).
      await page.evaluate(() => {
        const tabs = [...document.querySelectorAll('[data-testid="sdr-side-panel"] [role="tab"]')];
        tabs.at(-1).querySelector('span').textContent = '500';
      });
      for (const width of [1280, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const problems = await page.evaluate(() => {
          const panel = document.querySelector('[data-testid="sdr-side-panel"]');
          const list = panel.querySelector('[role="tablist"]');
          const frame = list.getBoundingClientRect();
          const out = [];
          if (list.scrollWidth > list.clientWidth + 1) out.push(`tablist scrolls: ${list.scrollWidth} > ${list.clientWidth}`);
          for (const tab of list.querySelectorAll('[role="tab"]')) {
            const box = tab.getBoundingClientRect();
            if (box.left < frame.left - 0.5 || box.right > frame.right + 0.5) out.push(`${tab.textContent.trim()} outside the tablist`);
            if (tab.scrollWidth > tab.clientWidth + 1) out.push(`${tab.textContent.trim()} clipped`);
          }
          const collapse = panel.querySelector('[data-sdr-panel-toggle]')?.getBoundingClientRect();
          if (!collapse) out.push('collapse button missing');
          else if (collapse.right > panel.getBoundingClientRect().right + 0.5) out.push('collapse button outside the panel');
          return out;
        });
        expect(problems, `side panel tabs at ${width} px (${path})`).toEqual([]);
      }
    });
  }

  // The collapsed panel is its 56 px strip, Marks /
  // Stations / Scan; one reopens the panel on its tab with focus on the tab.
  // Every word fits its button, in every language.
  for (const { name, path } of LOCALES) {
    test(`collapsed: the side strip's shortcuts reopen the panel on their tab at 1280 and 1440 px (${path})`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(60_000);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto('/en');
      await pair(page);
      if (path !== '/en') await switchLocale(page, { label: name, path });
      const panel = page.getByTestId('sdr-side-panel');
      // It starts collapsed: the strip shows from the first frame.
      await expect(panel).toBeHidden();
      await expect(page.getByTestId('sdr-side-strip')).toBeVisible();
      await openSidePanel(page);
      for (const width of [1280, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await panel.locator('[data-sdr-panel-toggle]').click();
        await expect(panel).toBeHidden();
        const strip = page.getByTestId('sdr-side-strip');
        const toggle = strip.locator('[data-sdr-rail-expand]');
        await expect(toggle).toBeFocused();
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(toggle).toHaveAttribute('aria-controls', 'sdr-side-panel');
        const problems = await page.evaluate(() => [...document.querySelectorAll('[data-testid="sdr-side-strip"] button')].flatMap(button => {
          const b = button.getBoundingClientRect();
          const label = button.querySelector('span');
          const out = [];
          if (b.width < 44 || b.height < 44) out.push(`${button.textContent || 'toggle'}: ${Math.round(b.width)} × ${Math.round(b.height)} px`);
          if (label) {
            const l = label.getBoundingClientRect();
            if (l.left < b.left - 0.5 || l.right > b.right + 0.5) out.push(`"${label.textContent}" is ${Math.round(l.width)} px in ${Math.round(b.width)}`);
          }
          return out;
        }));
        expect(problems, `${path} at ${width} px`).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

        await strip.locator('[data-sdr-side-tab="scanner"]').click();
        await expect(panel).toBeVisible();
        await expect(strip).toHaveCount(0);
        const tab = panel.locator('#sdr-side-tab-scanner');
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await expect(tab).toBeFocused();
        // Back on Bookmarks for the next width.
        await panel.locator('#sdr-side-tab-bookmarks').click();
      }
    });
  }

  test('a rail too narrow for every count shows only the selected tab\'s; each tab\'s name keeps its own', async ({ page, rtlsdr, storage }) => {
    test.setTimeout(60_000);
    await storage.seed({ 'ats-mini-sdr-settings': SEEDED_SETTINGS });
    await page.goto('/en');
    await pair(page);
    await streaming(rtlsdr);
    const panel = page.getByTestId('sdr-side-panel');
    // A hit gives Scanner a count; Bookmarks has 999+ and is not selected.
    await openSidePanelTab(page, /^Scanner/);
    await panel.locator('[data-scan-main]').click();
    await expect(panel.getByRole('tab', { name: /^Scanner \d+$/ })).toBeVisible({ timeout: 15_000 });
    await panel.getByRole('button', { name: 'Stop' }).click();
    const row = panel.getByRole('tablist').locator('..');
    await expect(row).not.toHaveAttribute('data-tight');

    // Narrow the rail until the full row is 8 px too wide: hiding the
    // unselected count frees more than that.
    await page.evaluate(() => {
      const aside = document.querySelector('[data-testid="sdr-side-panel"]');
      const list = aside.querySelector('[role="tablist"]');
      const row = list.parentElement;
      const style = getComputedStyle(row);
      // What the row holds besides the tabs: its padding, the gap and the collapse button.
      const rest = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + parseFloat(style.columnGap)
        + aside.querySelector('[data-sdr-panel-toggle]').getBoundingClientRect().width;
      const outside = aside.getBoundingClientRect().width - row.getBoundingClientRect().width;
      // The tabs share the row's width, so the list is as wide as
      // the row whatever its words need: their own width is measured with
      // the sharing off for a moment.
      const tabs = [...list.querySelectorAll('[role="tab"]')];
      for (const tab of tabs) tab.style.flex = '0 0 auto';
      const words = tabs.reduce((sum, tab) => sum + tab.getBoundingClientRect().width, 0) + parseFloat(getComputedStyle(list).columnGap || '0') * (tabs.length - 1);
      for (const tab of tabs) tab.style.flex = '';
      aside.style.width = `${Math.floor(words + rest + outside - 8)}px`;
    });
    await expect(row).toHaveAttribute('data-tight', '');
    const fit = () => page.evaluate(() => {
      const list = document.querySelector('[data-testid="sdr-side-panel"] [role="tablist"]');
      const frame = list.getBoundingClientRect();
      const out = [];
      if (list.scrollWidth > list.clientWidth + 1) out.push(`tablist scrolls: ${list.scrollWidth} > ${list.clientWidth}`);
      for (const tab of list.querySelectorAll('[role="tab"]')) {
        const box = tab.getBoundingClientRect();
        if (box.left < frame.left - 0.5 || box.right > frame.right + 0.5) out.push(`${tab.textContent.trim()} outside the tablist`);
        if (tab.scrollWidth > tab.clientWidth + 1) out.push(`${tab.textContent.trim()} clipped`);
      }
      return out;
    });
    expect(await fit()).toEqual([]);
    // Every tab's name still says its count; only the selected one shows it.
    await expect(panel.getByRole('tab', { name: 'Bookmarks 999+' })).toBeVisible();
    await expect(panel.getByRole('tab', { name: /^Scanner \d+$/ })).toHaveAttribute('aria-selected', 'true');
    const shown = await page.evaluate(() => [...document.querySelectorAll('[data-testid="sdr-side-panel"] [role="tab"] span')]
      .map(span => ({ selected: span.closest('[role="tab"]').getAttribute('aria-selected'), width: span.getBoundingClientRect().width })));
    expect(shown.filter(s => s.selected === 'false').every(s => s.width <= 1)).toBe(true);
    expect(shown.filter(s => s.selected === 'true').every(s => s.width > 1)).toBe(true);

    // The rail back at its width: every count shows again.
    await page.evaluate(() => { document.querySelector('[data-testid="sdr-side-panel"]').style.width = ''; });
    await expect(row).not.toHaveAttribute('data-tight');
    expect(await fit()).toEqual([]);
  });
});
