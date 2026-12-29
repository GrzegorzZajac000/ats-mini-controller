import { expect, test } from '../../support/test.mjs';
import { openSidePanel, pair } from '../../support/sdr.mjs';

// The RTL-SDR workspace fits a desktop
// window, and the connect card puts its help above the fold. Against the
// fake stick (e2e/support/fakeRtlsdr.mjs).

const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** Where the page's parts sit, in px of the layout viewport. */
const geometry = page => page.evaluate(() => {
  const box = el => (el ? el.getBoundingClientRect() : null);
  const bar = document.querySelector('[data-testid="sdr-output-bar"]');
  const chevron = bar?.querySelector('button[aria-expanded]');
  const firstTab = bar?.querySelector('button:not([aria-expanded])');
  // The site footer (cards and dialogs have footers of their own).
  const footer = [...document.querySelectorAll('footer')].filter(f => !f.closest('main, dialog, [role="dialog"]')).at(-1);
  const scrollHeight = document.scrollingElement.scrollHeight;
  return {
    innerHeight: window.innerHeight,
    scrollHeight,
    // Everything from the footer's top down (its margin included).
    footer: footer ? scrollHeight - (footer.getBoundingClientRect().top + window.scrollY - parseFloat(getComputedStyle(footer).marginTop || '0')) : 0,
    bar: box(bar),
    chevron: box(chevron),
    firstTab: box(firstTab),
    spectrum: box(document.querySelector('[data-testid="sdr-spectrum-section"]')),
    tune: box(document.querySelector('[data-testid="sdr-tune-section"]')),
    strip: box(document.querySelector('[data-testid="sdr-status-bar"]')),
    toolbar: box(document.querySelector('[data-sdr-spectrum] [role="toolbar"]')),
    bandStrip: box(document.querySelector('[data-sdr-spectrum] [data-band-seg]')?.parentElement?.parentElement),
    grid: box(document.querySelector('[data-testid="sdr-workspace"]')),
  };
});

test.describe('RTL-SDR: the workspace is a scrolling page', () => {
  // The desktop workspace is a page that scrolls (a fixed frame left the
  // spectrum far too low). With the
  // page at the top the VFO bar comes first, then the spectrum card fills
  // the rest of the first screen down to the 16 px gutter above the
  // window's bottom edge, never under 560 px; the Output section follows
  // below, always open, its body at least 500 px tall and scrolling inside.
  const SIZES = [[1280, 720], [1280, 800], [1440, 900], [1600, 1000], [1920, 1080]];
  for (const [width, height] of SIZES) {
    test(`${width} × ${height}: VFO bar, then the spectrum filling the first screen, then the Output section`, async ({ page, rtlsdr }) => {
      void rtlsdr;
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height });
      await page.goto('/en');
      await pair(page);
      await settle(page);
      const g = await geometry(page);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      // The order on the page.
      expect(g.spectrum.top).toBeGreaterThanOrEqual(g.tune.bottom);
      expect(g.bar.top, 'the Output section sits under the spectrum').toBeGreaterThanOrEqual(g.spectrum.bottom);
      // The rest of the first screen: from the VFO bar's 16 px gap to 16 px
      // above the window's bottom edge, at least 560 px.
      const rest = g.innerHeight - 16 - (g.tune.bottom + 16);
      const wanted = Math.max(560, rest);
      expect(g.spectrum.height, `spectrum ${g.spectrum.height} px, VFO bar ends at ${g.tune.bottom}`).toBeGreaterThanOrEqual(wanted - 1);
      expect(g.spectrum.height, 'no taller than the rule asks').toBeLessThanOrEqual(wanted + 1);
      if (rest >= 560) expect(Math.abs(g.spectrum.bottom - (g.innerHeight - 16)), `spectrum ends at ${g.spectrum.bottom}`).toBeLessThanOrEqual(1);
      // The toolbar still ends where the band-plan strip starts.
      expect(g.bandStrip, 'no band-plan strip').not.toBeNull();
      expect(g.toolbar.bottom).toBeLessThanOrEqual(g.bandStrip.top + 0.5);
      // The page scrolls; nothing sideways.
      expect(g.scrollHeight).toBeGreaterThan(g.innerHeight);
      expect(await page.evaluate(() => document.scrollingElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: `/tmp/ats-mini-shots/layout-${width}x${height}.png` });
    });
  }

  test('1440 × 900: the Output section is always open, no collapse, its Signals body at least 500 px and scrolling inside', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/en');
    await pair(page);
    const bar = page.getByTestId('sdr-output-bar');
    // Open from the start: the tabs are a tablist, Signals selected.
    await expect(bar.getByRole('tablist', { name: 'Output' })).toBeVisible();
    await expect(bar.getByRole('tab', { name: /Signals in view/ })).toHaveAttribute('aria-selected', 'true');
    await expect(bar.getByRole('button', { name: 'Hide output panel' })).toHaveCount(0);
    await expect(bar.getByRole('button', { name: 'Show output panel' })).toHaveCount(0);
    const body = await bar.getByRole('tabpanel').evaluate(el => el.getBoundingClientRect().height);
    expect(body, `the Output body is ${body} px`).toBeGreaterThanOrEqual(500);
    // The Signals grid has most of it and scrolls inside (its own box).
    const grid = await bar.getByRole('grid').evaluate(el => {
      const scroller = el.parentElement;
      return { height: scroller.getBoundingClientRect().height, max: getComputedStyle(scroller).maxHeight, overflow: getComputedStyle(scroller).overflowY };
    });
    expect(grid.overflow).toBe('auto');
    expect(grid.max).toBe('420px');
    // Every tab keeps at least the same room.
    for (const name of [/^Events/, /^RDS/, /^Recordings/]) {
      await bar.getByRole('tab', { name }).click();
      const h = await bar.getByRole('tabpanel').evaluate(el => el.getBoundingClientRect().height);
      expect(h, `${name} body ${h} px`).toBeGreaterThanOrEqual(500);
    }
    // The whole section can be scrolled into the window.
    await bar.scrollIntoViewIfNeeded();
    await expect(bar).toBeInViewport({ ratio: 1 });
  });

  test('1600 × 1000 with six VFOs: the spectrum keeps at least 560 px, nothing overlaps', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.goto('/en');
    await pair(page);
    const tune = page.getByTestId('sdr-tune-section');
    for (const count of [2, 3, 4, 5, 6]) {
      await tune.getByRole('button', { name: 'Add VFO' }).click();
      await expect(tune.getByRole('tab')).toHaveCount(count);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page);
    const g = await geometry(page);
    expect(g.spectrum.height).toBeGreaterThanOrEqual(559);
    expect(g.spectrum.top).toBeGreaterThanOrEqual(g.tune.bottom);
    expect(g.bar.top).toBeGreaterThanOrEqual(g.spectrum.bottom);
  });

  test('the rail scrolls itself: a wheel over it does not move the page', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/en');
    await pair(page);
    const rail = page.getByTestId('sdr-settings-rail');
    await expect(rail).toBeVisible();
    await openSidePanel(page);
    // The rail and the side panel stay inside the window (the page scrolls; they are sticky and scroll themselves).
    const fits = await page.evaluate(() => {
      const grid = document.querySelector('[data-testid="sdr-workspace"]').getBoundingClientRect();
      return ['sdr-settings-rail', 'sdr-side-panel'].map(id => {
        const b = document.querySelector(`[data-testid="${id}"]`).getBoundingClientRect();
        return { id, top: b.top >= grid.top - 0.5, bottom: b.bottom <= window.innerHeight + 0.5 };
      });
    });
    expect(fits).toEqual([
      { id: 'sdr-settings-rail', top: true, bottom: true },
      { id: 'sdr-side-panel', top: true, bottom: true },
    ]);
    const box = await rail.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 60);
    await page.mouse.wheel(0, 300);
    await expect.poll(() => page.evaluate(() => {
      const rail = document.querySelector('[data-testid="sdr-settings-rail"]');
      return [rail, ...rail.querySelectorAll('*')].some(el => el.scrollTop > 0);
    }), { message: 'nothing in the rail scrolled' }).toBe(true);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });
});

test.describe('RTL-SDR: the connect card', () => {
  // Two ways in without a stick, the receiver (one
  // primary "Choose your receiver") and an IQ file (one secondary "Open an
  // IQ file"), and no other entry point.
  test('1440 × 900: two columns, "Before you connect" above the fold; two ways in without a stick, the receiver and a file', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/en');
    const card = page.getByTestId('sdr-connect');
    await expect(card.getByRole('heading', { name: 'Connect an RTL-SDR' })).toBeVisible({ timeout: 15_000 });
    const help = card.getByRole('heading', { name: 'Before you connect' });
    const helpTop = await help.evaluate(el => el.getBoundingClientRect().top);
    expect(helpTop).toBeLessThanOrEqual(900);
    // Beside the connect card, not under it.
    const connectTop = await card.getByRole('heading', { name: 'Connect an RTL-SDR' }).evaluate(el => el.getBoundingClientRect().top);
    expect(Math.abs(helpTop - connectTop)).toBeLessThanOrEqual(40);
    await expect(card.getByRole('button', { name: 'Choose your receiver' })).toBeVisible();
    await expect(card.getByRole('button', { name: /IQ file/ })).toHaveCount(1);
    await expect(card.getByRole('button', { name: 'Open an IQ file' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Pair another receiver' })).toHaveCount(0);
    // No other way in: the two, then nothing but the help's tabs and links.
    const startColumn = card.locator('> :first-child');
    await expect(startColumn.getByRole('button')).toHaveText(['Choose your receiver', 'Open an IQ file']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(await axe.scan({ include: '[data-testid="sdr-connect"]' })).toEqual([]);
  });

  test('a granted stick is a row with its own Connect; "Pair another receiver" stays secondary', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    // Back to the card: the stick is granted now.
    await page.getByRole('button', { name: /^Receiver connection/ }).click();
    await page.getByRole('button', { name: 'Disconnect' }).click();
    const card = page.getByTestId('sdr-connect');
    const list = card.getByRole('list', { name: 'Receivers this browser may use' });
    await expect(list).toBeVisible({ timeout: 15_000 });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(card.getByRole('button', { name: 'Pair another receiver' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Choose your receiver' })).toHaveCount(0);
    const picker = (await rtlsdr.counters()).pickerCalls;
    await list.getByRole('button', { name: /^Connect / }).click();
    await expect(page.getByTestId('sdr-workspace')).toBeVisible({ timeout: 15_000 });
    // The row opens its stick without the browser's dialog.
    expect((await rtlsdr.counters()).pickerCalls).toBe(picker);
  });
});
