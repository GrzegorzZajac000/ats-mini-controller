import { expect, test } from '../../support/test.mjs';
import { pair } from '../../support/sdr.mjs';
import { boxOf, drag, longPress, pinch, tap, twoFingerDrag } from '../../support/touch.mjs';

// Touch on the spectrum and the waterfall, through real
// CDP touch input (Chromium decides what scrolls, not the app). A tap tunes
// the active VFO, a held press does not, a pinch zooms, a drag pans and never
// tunes, two fingers moving down shift the dB window, a long press opens
// the actions menu at its frequency, and the page never scrolls under
// any of it. The hit areas grow to 44 px on this coarse pointer.

// Where pairing leaves the capture: VFO A (145.5 MHz) a quarter of 2.4 MS/s
// off DC.
const PAIRED_CENTRE_HZ = 144_900_000;
// The fake antenna's strongest 2 m carrier (e2e/support/fakeRtlsdr.mjs).
const CARRIER_HZ = 145_800_000;
const STEP_HZ = 12_500;

// Where the page shows, both ways: the layout scroll and the visual
// viewport's own pan (a page wider than the phone widens the layout
// viewport, and the visual one then moves inside it).
const scrollPos = page => page.evaluate(() => ({ top: window.visualViewport.pageTop, left: window.visualViewport.pageLeft }));
const freqOf = async spin => Number(await spin.getAttribute('aria-valuenow'));

/** The capture and the view centre, as the zoom scrollbar states them. */
async function zoomBar(page) {
  const bar = page.getByRole('scrollbar', { name: 'Visible spectrum window' });
  const [lo, hi, centre] = await Promise.all(['aria-valuemin', 'aria-valuemax', 'aria-valuenow'].map(a => bar.getAttribute(a)));
  return { lo: Number(lo), hi: Number(hi), centre: Number(centre) };
}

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

/**
 * The test id that owns the element under (x, y), where the touch lands.
 * Boxes and touches are in the visual viewport, elementFromPoint in the
 * layout one: the two differ while the page is wider than the phone.
 */
const hitAt = (page, x, y) => page.evaluate(([px, py]) => {
  const el = document.elementFromPoint(px + window.visualViewport.offsetLeft, py + window.visualViewport.offsetTop);
  return el?.closest('[data-testid]')?.dataset.testid ?? null;
}, [x, y]);

/**
 * The dB range from "Level range…" (the phone has no dB rail beside
 * the spectrum): opens the sheet from More spectrum tools, reads both
 * handles, closes it with Escape. `{ top, bottom }` in dB.
 */
async function levelRange(page) {
  // Clicked without a pointer: a tap's compatibility mouse events leave a
  // hover where the list was, over Zoom out, whose label tip then opens and
  // keeps the next Escape for itself (an InfoTip matter).
  await page.getByRole('button', { name: 'More spectrum tools' }).dispatchEvent('click');
  await page.getByRole('button', { name: 'Level range…' }).dispatchEvent('click');
  const sheet = page.getByRole('dialog', { name: 'Level range' });
  await expect(sheet).toBeVisible();
  const read = name => sheet.getByRole('slider', { name }).getAttribute('aria-valuenow');
  const range = { top: Number(await read('Spectrum top')), bottom: Number(await read('Spectrum bottom')) };
  // Its close button (an Escape would go to a label tip a tap left open).
  await sheet.getByRole('button', { name: /^Close/ }).dispatchEvent('click');
  await expect(sheet).toBeHidden();
  return range;
}

/** Whether (x, y) hits the overlay itself, not a chip or marker on it. */
const onOverlay = (page, x, y) => page.evaluate(([px, py]) => {
  const el = document.elementFromPoint(px + window.visualViewport.offsetLeft, py + window.visualViewport.offsetTop);
  return el?.dataset.testid === 'sdr-spectrum-overlay';
}, [x, y]);

/**
 * How far presses reach `locator` along the lines through its centre, by
 * elementFromPoint (a computed ::before size ignores the rail's clip).
 */
const hitRun = locator => locator.evaluate(el => {
  const box = el.getBoundingClientRect();
  const cx = box.left + box.width / 2;
  const cy = box.top + box.height / 2;
  const hits = (x, y) => document.elementFromPoint(x, y) === el;
  const reach = (dx, dy) => {
    let n = 0;
    while (n < 60 && hits(cx + dx * (n + 1), cy + dy * (n + 1))) n += 1;
    return n;
  };
  return { centre: hits(cx, cy), height: reach(0, -1) + reach(0, 1) + 1, width: reach(-1, 0) + reach(1, 0) + 1 };
});

/** A pseudo-element's used size in CSS px. */
const pseudoSize = (locator, pseudo = '::before') => locator.evaluate((el, p) => {
  const style = getComputedStyle(el, p);
  return { width: parseFloat(style.width), height: parseFloat(style.height) };
}, pseudo);

/**
 * VFO B added at 145.2 MHz from the spectrum's actions menu (a phone with
 * one VFO has no "Add VFO" button), A made active again from its tab,
 * then a tap a few pixels off B's centre: B is active, and neither VFO moved.
 */
async function expectPassbandSelects(page) {
  const tune = page.getByTestId('sdr-tune-section');
  const overlay = page.getByTestId('sdr-spectrum-overlay');
  const box = await settledBox(page, overlay);
  const full = await zoomBar(page);
  const xOf = hz => box.left + ((hz - full.lo) / (full.hi - full.lo)) * box.width;
  expect(await onOverlay(page, xOf(145_200_000), box.y)).toBe(true);
  await longPress(page, xOf(145_200_000), box.y);
  await page.getByTestId('sdr-spectrum-actions').getByRole('button', { name: 'Add a VFO here' }).tap();
  await expect(tune.getByRole('tab', { name: /^VFO B,/ })).toHaveAttribute('aria-selected', 'true');
  const spinB = page.getByRole('spinbutton', { name: 'VFO B frequency' });
  await expect.poll(async () => Math.abs((await freqOf(spinB)) - 145_200_000)).toBeLessThanOrEqual(STEP_HZ);
  const bHz = await freqOf(spinB);
  await tune.getByRole('tab', { name: /^VFO A,/ }).click();
  await expect(tune.getByRole('tab', { name: /^VFO A,/ })).toHaveAttribute('aria-selected', 'true');
  const spinA = page.getByRole('spinbutton', { name: 'VFO A frequency' });
  const aHz = await freqOf(spinA);
  // 5 px off B's centre: inside its 24 px reach, though its passband is
  // narrower than that here. (The tab press may have scrolled the page.)
  const now = await settledBox(page, overlay);
  const target = { x: now.left + ((bHz - full.lo) / (full.hi - full.lo)) * now.width + 5, y: now.top + 0.6 * now.height };
  expect(await onOverlay(page, target.x, target.y)).toBe(true);
  await tap(page, target.x, target.y);
  await expect(tune.getByRole('tab', { name: /^VFO B,/ })).toHaveAttribute('aria-selected', 'true');
  expect(await freqOf(spinB), 'B moved').toBe(bHz);
  await expect(tune.getByRole('tab', { name: /^VFO A,/ })).toHaveAccessibleName(new RegExp(`^VFO A, ${(aHz / 1e6).toFixed(3).replace('.', '\\.')} MHz`));
}

test.describe('RTL-SDR on a phone: touch on the spectrum', () => {
  test('tap tunes, a held press does not, pinch zooms, drags pan, two fingers move the dB window, a long press opens the actions menu, the page stays put', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    const spin = page.getByRole('spinbutton', { name: 'VFO A frequency' });
    await expect(spin).toHaveAttribute('aria-valuenow', '145500000');
    const section = page.getByTestId('sdr-spectrum-section');
    await expect(section).toContainText('2.4 MHz · RBW');

    const overlay = page.getByTestId('sdr-spectrum-overlay');
    const box = await settledBox(page, overlay);
    // The description names the touch gestures on this coarse pointer.
    await expect(page.getByRole('group', { name: 'Spectrum display' })).toHaveAccessibleDescription(
      /Touch: tap tunes, drag pans, pinch zooms, two fingers up or down move the level range, a long press opens the actions\./,
    );
    const room = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
    expect(room, 'the page can scroll, or "it stayed put" would prove nothing').toBeGreaterThan(100);
    let before = await scrollPos(page);
    expect(await hitAt(page, box.x, box.y)).toBe('sdr-spectrum-overlay');

    // A tap on the 145.8 MHz carrier: VFO A goes there (one step either way).
    const full = await zoomBar(page);
    const xOf = hz => box.left + ((hz - full.lo) / (full.hi - full.lo)) * box.width;
    await tap(page, xOf(CARRIER_HZ), box.y);
    await expect.poll(async () => Math.abs((await freqOf(spin)) - CARRIER_HZ), { message: 'the tap did not tune VFO A to the carrier' }).toBeLessThanOrEqual(STEP_HZ);
    const tuned = await freqOf(spin);

    // Held 400 ms (past the 300 ms tap, short of the 500 ms long press): nothing.
    await tap(page, xOf(145_200_000), box.y, { holdMs: 400 });
    await page.waitForTimeout(600);
    expect(await freqOf(spin), 'a 400 ms press tuned').toBe(tuned);

    // Pinch out around the middle: the view halves, around the fingers.
    const unzoomed = await zoomBar(page);
    await pinch(page, { x: box.x, y: box.y }, 60, 120);
    await expect(section).toContainText('1.2 MHz · RBW');
    expect(Math.abs((await zoomBar(page)).centre - unzoomed.centre)).toBeLessThan(2 * STEP_HZ);

    // A 120 px drag right on the spectrum: lower frequencies come in; no tune.
    const zoomed = await zoomBar(page);
    await drag(page, { x: box.x - 60, y: box.y }, { x: box.x + 60, y: box.y });
    await expect.poll(async () => (await zoomBar(page)).centre, { message: 'the drag never panned the view' }).toBeLessThan(zoomed.centre - 100_000);
    expect(await freqOf(spin), 'a drag tuned').toBe(tuned);

    // The waterfall row pans the same way (a drag back left there), from
    // near its top edge: the split above reaches into it no more. 16 px, not
    // less: Chromium's touch adjustment hands a touch within ~8 px of the
    // split (a focusable control) to the split, whatever the boxes say.
    const water = page.getByTestId('sdr-waterfall-row');
    const waterBox = await boxOf(water);
    const wy = waterBox.top + 16;
    expect(await hitAt(page, box.x, wy), 'the drag must land on the waterfall').toBe('sdr-waterfall-row');
    const panned = await zoomBar(page);
    await drag(page, { x: box.x + 60, y: wy }, { x: box.x - 60, y: wy });
    await expect.poll(async () => (await zoomBar(page)).centre, { message: 'the waterfall drag never panned the view' }).toBeGreaterThan(panned.centre + 100_000);
    expect(await freqOf(spin)).toBe(tuned);

    // Two fingers down together: Manual range, the window moved with them
    // (read from "Level range…": no dB rail beside a phone's spectrum).
    const axis = page.getByTestId('sdr-db-axis');
    const labels = await axis.textContent();
    // Through the sheet and back, the page may sit elsewhere: the gesture's
    // own check is that it moves nothing (the baseline is taken again).
    const start = await levelRange(page);
    const again = await settledBox(page, overlay);
    before = await scrollPos(page);
    const dy = Math.round(again.height * 0.4);
    await twoFingerDrag(page, { x: again.x, y: again.top + again.height * 0.25 }, dy);
    const expected = (dy * (start.top - start.bottom)) / again.height;
    await expect(axis).not.toHaveText(labels);
    expect(await scrollPos(page), 'two fingers moved the page').toEqual(before);
    const moved = await levelRange(page);
    expect(moved.top - start.top, 'two fingers never moved the dB window').toBeGreaterThan(expected / 2);
    // Manual now: the range holds still (Auto would keep re-measuring).
    await page.waitForTimeout(1_200);
    expect(await levelRange(page)).toEqual(moved);
    expect(await freqOf(spin)).toBe(tuned);

    // A long press opens the actions menu titled with the
    // frequency it was at, and tunes nothing; Escape closes it.
    const view = await zoomBar(page);
    const viewWidth = 1_200_000;
    const pressHz = view.centre + viewWidth / 4;
    // Near the top: VFO A is off to the right by now, and its chip sits on
    // the middle of the right edge. Chromium hands a touch within ~8 px of a
    // control to the control, so the press keeps well clear of the chip.
    // The box again: the Level range sheet may have moved the page.
    const pressBox = await settledBox(page, overlay);
    before = await scrollPos(page);
    const press = { x: pressBox.left + 0.75 * pressBox.width, y: pressBox.top + 0.15 * pressBox.height };
    expect(await onOverlay(page, press.x, press.y), 'the long press must land on the spectrum itself').toBe(true);
    await longPress(page, press.x, press.y);
    const actions = page.getByTestId('sdr-spectrum-actions');
    await expect(actions, 'no actions menu after the long press').toBeVisible();
    const title = await actions.getByText(/^\d+\.\d{3,} MHz$/).textContent();
    const reported = Math.round(Number.parseFloat(title) * 1e6);
    expect(Math.abs(reported - pressHz)).toBeLessThanOrEqual(viewWidth / box.width * 2 + STEP_HZ);
    await expect(page.getByRole('button', { name: 'Tune here' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(actions).toHaveCount(0);
    await expect(overlay).toBeFocused();
    expect(await freqOf(spin), 'a long press tuned').toBe(tuned);

    // Nothing above scrolled or panned the page.
    expect(await scrollPos(page), 'a gesture on the spectrum moved the page').toEqual(before);
    // The phone's compact spectrum toolbar fits its box: its overflow
    // was what scrolled the page sideways before.
    const { scrollWidth, clientWidth } = await page.getByRole('toolbar', { name: 'Spectrum tools' })
      .evaluate(el => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect(scrollWidth, 'the spectrum toolbar is wider than its box').toBeLessThanOrEqual(clientWidth);
  });

  test('the dB handles (in Level range…), the zoom bar and the split take 44 px presses', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await settledBox(page, page.getByTestId('sdr-spectrum-overlay'));
    // No dB rail beside the phone's spectrum: the handles live in the
    // "Level range…" sheet, each a 44 px press there.
    await expect(page.getByTestId('sdr-db-rail')).toHaveCount(0);
    await page.getByRole('button', { name: 'More spectrum tools' }).tap();
    await page.getByRole('button', { name: 'Level range…' }).tap();
    const sheet = page.getByRole('dialog', { name: 'Level range' });
    const top = sheet.getByRole('slider', { name: 'Spectrum top' });
    const bottom = sheet.getByRole('slider', { name: 'Spectrum bottom' });
    // Mid-track, set from the keys: top −50 dB, bottom −110 dB.
    await top.focus();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Home');
    for (let i = 0; i < 7; i++) await page.keyboard.press('PageDown');
    await expect(top).toHaveAttribute('aria-valuenow', '-50');
    await bottom.focus();
    await page.keyboard.press('Home');
    for (let i = 0; i < 5; i++) await page.keyboard.press('PageUp');
    await expect(bottom).toHaveAttribute('aria-valuenow', '-110');
    for (const [name, handle] of [['Spectrum top', top], ['Spectrum bottom', bottom]]) {
      const size = await pseudoSize(handle);
      expect(size.width, `${name} hit width`).toBeGreaterThanOrEqual(44);
      expect(size.height, `${name} hit height`).toBeGreaterThanOrEqual(44);
      const run = await hitRun(handle);
      expect(run.centre).toBe(true);
      expect(run.height, `${name} pressable height mid-track`).toBeGreaterThanOrEqual(44);
      expect(run.width, `${name} pressable width`).toBeGreaterThanOrEqual(44);
    }
    // A drag on the handle moves it, as on the rail.
    const handleBox = await boxOf(top);
    await drag(page, { x: handleBox.left + handleBox.width / 2, y: handleBox.top + handleBox.height / 2 }, { x: handleBox.left + handleBox.width / 2, y: handleBox.top + handleBox.height / 2 - 40 });
    await expect.poll(async () => Number(await top.getAttribute('aria-valuenow'))).toBeGreaterThan(-50);
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();

    expect((await pseudoSize(page.getByRole('scrollbar', { name: 'Visible spectrum window' }))).height).toBeGreaterThanOrEqual(44);
    // The split's row is its 44 px hit area itself, reaching into neither row.
    const split = page.getByRole('separator', { name: 'Spectrum and waterfall split' });
    expect((await boxOf(split)).height).toBeGreaterThanOrEqual(44);
    expect((await hitRun(split)).height).toBeGreaterThanOrEqual(44);
    const splitBox = await boxOf(split);
    const waterBox = await boxOf(page.getByTestId('sdr-waterfall-row'));
    expect(waterBox.top, 'the split overlaps the waterfall').toBeGreaterThanOrEqual(splitBox.top + splitBox.height - 0.5);
  });

  test('390 × 844: the spectrum runs edge to edge (canvas ≥ 90 % of the width, axes inside it) and the mode row is above the BottomBar', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/en');
    await pair(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    const card = page.locator('[data-sdr-spectrum]');
    const cardBox = await card.boundingBox();
    expect(cardBox.x).toBeLessThanOrEqual(0.5);
    expect(cardBox.x + cardBox.width).toBeGreaterThanOrEqual(389.5);
    for (const testid of ['sdr-spectrum-overlay', 'sdr-waterfall-row']) {
      const target = testid === 'sdr-waterfall-row' ? page.getByTestId(testid).locator('canvas') : page.getByTestId(testid);
      const b = await target.boundingBox();
      expect(b.width, `${testid} spans ${b.width} of 390 px`).toBeGreaterThanOrEqual(0.9 * 390);
    }
    // The dB labels sit inside the canvas's start edge, on the screen's black.
    const canvas = await page.getByTestId('sdr-spectrum-overlay').boundingBox();
    const tick = page.getByTestId('sdr-db-axis').locator('span').first();
    const tickBox = await tick.boundingBox();
    expect(tickBox.x).toBeGreaterThanOrEqual(canvas.x - 0.5);
    expect(tickBox.x + tickBox.width).toBeLessThanOrEqual(canvas.x + canvas.width / 4);
    // Nothing scrolls sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    // The mode row (Mode, Bandwidth, Step) above the BottomBar, unscrolled.
    const bar = await page.getByRole('navigation', { name: 'Sections' }).boundingBox();
    const rows = page.getByTestId('sdr-phone-rows');
    for (const name of ['Mode', 'Step']) {
      const b = await rows.getByRole('combobox', { name }).boundingBox();
      expect(b.y + b.height, `${name} ends at ${b.y + b.height}, the BottomBar starts at ${bar.y}`).toBeLessThanOrEqual(bar.y + 0.5);
    }
    expect(await axe.scan({ include: '[data-sdr-spectrum]' })).toEqual([]);
  });

  test('a tap on another VFO\'s passband makes that VFO active and tunes nothing', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    await expectPassbandSelects(page);
  });
});
