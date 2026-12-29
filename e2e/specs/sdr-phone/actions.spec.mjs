import { expect, test } from '../../support/test.mjs';
import { pair, switchLocale } from '../../support/sdr.mjs';
import { boxOf, longPress } from '../../support/touch.mjs';

// On a phone (Pixel 7, 390 px, touch): a long press on
// the spectrum opens its actions menu, titled with the frequency, focus on
// "Tune here"; "Add a VFO here" adds a second VFO (a second tab in the VFO
// tab row, which shows in every state) and "Bookmark …" says so in a polite toast; a tap outside it
// closes it and acts where it landed. The compact spectrum toolbar
// (zoom, centre, freeze, "More spectrum tools") fits a 320 px phone in
// Polish and German, its More list and the actions menu too.

const MHZ_TITLE = /^\d+\.\d{3,} MHz$/;

/**
 * Scroll `locator` to the middle of the window and wait for the page to
 * stop: the page scrolls smoothly, so a box read at once is a box
 * mid-scroll. The middle, not just "into view": the fixed BottomBar and the
 * sticky header and strip cover the window's edges, and a press there is
 * theirs.
 */
async function settledBox(page, locator) {
  await locator.evaluate(el => el.scrollIntoView({ block: 'center' }));
  let last = null;
  await expect.poll(async () => {
    const box = await boxOf(locator);
    const still = last !== null && box.top === last.top && box.left === last.left;
    last = box;
    return still;
  }, { message: 'the page never stopped scrolling', intervals: [100] }).toBe(true);
  return last;
}

/** Whether (x, y) hits the overlay itself (boxes are in the visual viewport, elementFromPoint in the layout one). */
const onOverlay = (page, x, y) => page.evaluate(([px, py]) => {
  const el = document.elementFromPoint(px + window.visualViewport.offsetLeft, py + window.visualViewport.offsetTop);
  return el?.dataset.testid === 'sdr-spectrum-overlay';
}, [x, y]);

/** The menu's title as Hz ("144.300 MHz" → 144300000). */
async function titleHz(actions) {
  const text = await actions.getByText(MHZ_TITLE).textContent();
  return Math.round(Number.parseFloat(text) * 1e6);
}

/** Long-press the spectrum at (fx, fy) of its box and wait for the menu. */
async function openActions(page, fx, fy) {
  const overlay = page.getByTestId('sdr-spectrum-overlay');
  const box = await settledBox(page, overlay);
  const at = { x: box.left + fx * box.width, y: box.top + fy * box.height };
  expect(await onOverlay(page, at.x, at.y), 'the long press must land on the spectrum itself').toBe(true);
  await longPress(page, at.x, at.y);
  const actions = page.getByTestId('sdr-spectrum-actions');
  await expect(actions, 'no actions menu after the long press').toBeVisible();
  return { actions, box, at };
}

// switchLocale builds the English button name; the others are translated.
async function switchLocaleFrom(page, from, label, path) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('banner').getByRole('button', { name: new RegExp(`: ${from}, [A-Z]{2}$`) }).click();
  await page.getByRole('banner').getByRole('link', { name: label }).click();
  await page.waitForURL(url => url.pathname === path);
  await expect(page.getByTestId('sdr-workspace')).toBeVisible();
}

/** What does not fit in `selector`'s box at this width, as strings (none = it fits). */
const misfits = (page, selector) => page.evaluate(sel => {
  const problems = [];
  const root = document.querySelector(sel);
  if (!root) return [`${sel} not found`];
  const frame = root.getBoundingClientRect();
  if (root.scrollWidth > root.clientWidth + 0.5) problems.push(`${sel} overflows: ${root.scrollWidth} > ${root.clientWidth}`);
  if (frame.left < -0.5 || frame.right > window.innerWidth + 0.5) problems.push(`${sel} outside the window: ${frame.left}-${frame.right}`);
  const items = [...root.querySelectorAll('button')].filter(el => el.getClientRects().length > 0);
  const boxes = items.map(el => ({ name: el.getAttribute('aria-label') ?? el.textContent, r: el.getBoundingClientRect() }));
  for (const { name, r } of boxes) {
    if (r.left < frame.left - 0.5 || r.right > frame.right + 0.5) problems.push(`"${name}" outside its box`);
    if (r.width < 24 || r.height < 24) problems.push(`"${name}" is ${r.width}×${r.height}`);
  }
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i].r, boxes[j].r];
      if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) {
        problems.push(`"${boxes[i].name}" overlaps "${boxes[j].name}"`);
      }
    }
  }
  // Text cut short other than by an ellipsis (the view info's is one). A
  // visually hidden description (1 px, clipped) is meant to be.
  for (const el of root.querySelectorAll('span')) {
    if (el.getBoundingClientRect().width <= 1) continue;
    const style = getComputedStyle(el);
    if (el.scrollWidth > el.clientWidth + 1 && style.textOverflow !== 'ellipsis' && style.overflow !== 'visible') {
      problems.push(`text clipped: "${el.textContent}"`);
    }
  }
  return problems;
}, selector);

const TOOLBAR = '[data-sdr-spectrum] [role="toolbar"]';
const ACTIONS = '[data-testid="sdr-spectrum-actions"]';

test.describe('RTL-SDR on a phone: the spectrum actions menu', () => {
  test('a long press opens it; Add a VFO here adds B (a second tab); Bookmark toasts politely; axe is clean', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const group = page.getByRole('group', { name: 'Spectrum display' });
    // One VFO: the tab row still shows, its single "VFO A" tab
    // with Add VFO right after the tablist.
    const vfoTabs = page.getByRole('tablist', { name: 'VFOs' });
    await expect(vfoTabs.getByRole('tab')).toHaveCount(1);
    await expect(vfoTabs.getByRole('tab').first()).toHaveAccessibleName(/^VFO A\b|^A\b/);
    await expect(page.getByRole('button', { name: 'Add VFO' })).toBeVisible();

    // A quarter in from the left, at mid height: clear of VFO A (on the right
    // since pairing put the capture a quarter of the rate below it).
    const { actions, box, at } = await openActions(page, 0.25, 0.5);
    await expect(page.getByRole('button', { name: 'Tune here' })).toBeFocused();
    await expect(actions).toHaveAccessibleName(MHZ_TITLE);
    const bar = page.getByRole('scrollbar', { name: 'Visible spectrum window' });
    const [lo, hi] = [Number(await bar.getAttribute('aria-valuemin')), Number(await bar.getAttribute('aria-valuemax'))];
    const pressHz = lo + ((at.x - box.left) / box.width) * (hi - lo);
    expect(Math.abs((await titleHz(actions)) - pressHz)).toBeLessThanOrEqual(((hi - lo) / box.width) * 2 + 12_500);
    // Inside the window (placed inside the spectrum box, flipped at its edges).
    const menuBox = await actions.boundingBox();
    expect(menuBox.x).toBeGreaterThanOrEqual(0);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(390);
    // Every item 48 px tall on this coarse pointer.
    for (const item of await actions.getByRole('button').all()) expect((await item.boundingBox()).height).toBeGreaterThanOrEqual(48);
    expect(await axe.scan({ include: ACTIONS })).toEqual([]);

    // "Decode here" while the registry has a decoder (the e2e
    // build's probe decoders), last in the menu.
    await expect(actions.getByRole('button').last()).toHaveText('Decode here');

    const freqHz = await titleHz(actions);
    await page.getByRole('button', { name: 'Add a VFO here' }).tap();
    await expect(actions).toHaveCount(0);
    await expect(group).toBeFocused();
    // Two VFOs: the tab row shows both, and B (the new, active one) sits where the press was.
    const tablist = page.getByRole('tablist', { name: 'VFOs' });
    await expect(tablist).toBeVisible();
    await expect(tablist.getByRole('tab')).toHaveCount(2);
    await expect(page.getByRole('spinbutton', { name: 'VFO B frequency' })).toHaveAttribute('aria-valuenow', String(freqHz));

    // Bookmark: a polite toast (a status, never an alert) with its name.
    const second = await openActions(page, 0.25, 0.5);
    const bookmarkHz = await titleHz(second.actions);
    await page.getByRole('button', { name: /^Bookmark \d/ }).tap();
    await expect(second.actions).toHaveCount(0);
    const name = `${(bookmarkHz / 1e6).toFixed(3)} NFM`;
    await expect(page.locator('[role="status"]').filter({ hasText: `Bookmark saved: ${name}` })).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: 'Bookmark saved' })).toHaveCount(0);
    await expect(group).toBeFocused();
  });

  test('a tap outside closes it and goes where it went: Zoom in zooms, nothing tunes', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    const spin = page.getByRole('spinbutton', { name: 'VFO A frequency' });
    const before = await spin.getAttribute('aria-valuenow');
    const section = page.getByTestId('sdr-spectrum-section');
    await expect(section).toContainText('2.4 MHz · RBW');
    const { actions } = await openActions(page, 0.25, 0.5);
    // On a phone the menu covers most of the 244 px screen; the toolbar
    // above it is outside.
    const zoomIn = page.getByRole('button', { name: 'Zoom in (+)' });
    await zoomIn.tap();
    await expect(actions).toHaveCount(0);
    await expect(section).toContainText('1.2 MHz · RBW');
    await expect(spin).toHaveAttribute('aria-valuenow', before);
    await expect(zoomIn).toBeFocused();
  });

  test('the compact toolbar, its More list and the actions menu fit a 320 px phone in Polish and German', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page);
    const check = async lang => {
      await page.setViewportSize({ width: 320, height: 740 });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const toolbar = page.locator(TOOLBAR);
      await expect(toolbar.getByRole('button')).toHaveCount(5);
      await expect.poll(() => misfits(page, TOOLBAR), { message: `the toolbar at 320 px (${lang})` }).toEqual([]);

      // The More list: its items inside the window, none cut short.
      const more = toolbar.locator('button[aria-expanded]');
      await more.tap();
      await expect(more).toHaveAttribute('aria-expanded', 'true');
      const panel = toolbar.locator('ul');
      // Peak hold, Markers, Auto range, Level range…, Display settings…,
      // Save as PNG, Full screen.
      await expect(panel.getByRole('button')).toHaveCount(7);
      const panelBox = await panel.boundingBox();
      expect(panelBox.x, `More list (${lang}) leaves the window`).toBeGreaterThanOrEqual(0);
      expect(panelBox.x + panelBox.width, `More list (${lang}) leaves the window`).toBeLessThanOrEqual(320);
      for (const item of await panel.getByRole('button').all()) {
        const cut = await item.evaluate(el => el.scrollWidth > el.clientWidth + 1);
        expect(cut, `More item "${await item.textContent()}" (${lang}) is cut short`).toBe(false);
      }
      expect(await axe.scan({ include: TOOLBAR })).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(more).toHaveAttribute('aria-expanded', 'false');

      // The actions menu near the left edge, then near the right edge
      // (flipped): inside the window, nothing cut, and as wide in both (its
      // width does not depend on where it opens, so the flip measured the
      // width it then has).
      const widths = [];
      for (const fx of [0.1, 0.9]) {
        const { actions } = await openActions(page, fx, 0.5);
        await expect.poll(() => misfits(page, ACTIONS), { message: `the actions menu at 320 px (${lang}, ${fx})` }).toEqual([]);
        const box = await actions.boundingBox();
        expect(box.x, `the actions menu (${lang}, ${fx}) leaves the window`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `the actions menu (${lang}, ${fx}) leaves the window`).toBeLessThanOrEqual(320);
        widths.push(Math.round(box.width));
        await page.keyboard.press('Escape');
        await expect(actions).toHaveCount(0);
      }
      // The two frequencies' digits differ by a pixel or two ("Bookmark
      // 143.825 MHz"); a menu squeezed by the edge was ~30 px narrower.
      expect(Math.abs(widths[1] - widths[0]), `the actions menu's width (${lang}) depends on where it opens: ${widths}`).toBeLessThanOrEqual(4);
    };
    await switchLocale(page);
    await check('pl');
    await switchLocaleFrom(page, 'Polski', 'Deutsch', '/de');
    await check('de');
  });
});
