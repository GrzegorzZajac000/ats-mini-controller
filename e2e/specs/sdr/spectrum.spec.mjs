import { expect, test } from '../../support/test.mjs';
import { openRailSection, pair } from '../../support/sdr.mjs';

// Where pairing leaves the capture: VFO A (145.5 MHz) a quarter of 2.4 MS/s
// off DC (connect follows the VFO too).
const PAIRED_CENTRE_HZ = 144_900_000;

// The spectrum's wheel, drag and keyboard gestures
// against the fake stick (e2e/support/fakeRtlsdr.mjs). 700 px tall, so the
// page itself can scroll: every wheel over the spectrum must leave it alone.

const scroll = page => page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));

// 144287500 -> "144.2875": at least kHz, every digit a step can set (the
// actions menu's title and the spectrum's announcements).
const mhzExact = hz => (hz / 1e6).toFixed(6).replace(/(\.\d{3}\d*?)0+$/, '$1');

// Every wheel event that reaches the window, as the page saw it. A headless
// Chromium never zooms on Ctrl + wheel and has no back-swipe, so for those
// two the only proof is that the app cancelled the event.
const recordWheels = page => page.evaluate(() => {
  window.__sdrWheels = [];
  window.addEventListener('wheel', event => {
    window.__sdrWheels.push({ prevented: event.defaultPrevented, ctrl: event.ctrlKey, shift: event.shiftKey, dx: event.deltaX, dy: event.deltaY });
  }, { passive: true });
});
const wheels = page => page.evaluate(() => window.__sdrWheels);

// The pointer to the middle of an element, the element first brought to the
// middle of the window (so the wheel lands on it whatever height the VFO bar
// above it has), without Playwright's hover, which scrolls it clear of the
// page's 96 px scroll-padding-bottom (base.css) at its own moment. Returns
// the scroll position the gesture that follows must leave alone: every
// scroll check below compares with the position taken right before its
// gesture, after anything (a click, a focus, a select) that may scroll.
const pointAt = async (page, locator) => {
  await locator.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
  const box = await locator.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  return scroll(page);
};

test.describe('RTL-SDR mode: spectrum gestures', () => {
  test.use({ viewport: { width: 1440, height: 700 } });

  test('the wheel tunes, widens and shifts; the axes zoom, pan and auto-range; the keys tune; the page never scrolls', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    const workspace = page.getByTestId('sdr-workspace');
    const spin = page.getByRole('spinbutton', { name: 'VFO A frequency' });
    await expect(spin).toHaveAttribute('aria-valuenow', '145500000');
    expect(await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight), 'the page must be able to scroll for this test to mean anything').toBe(true);
    const url = page.url();
    await recordWheels(page);

    // Wheel down one notch over the spectrum: down one 12.5 kHz step.
    const overlay = page.getByTestId('sdr-spectrum-overlay');
    let before = await pointAt(page, overlay);
    await page.mouse.wheel(0, 100);
    await expect(spin).toHaveAttribute('aria-valuenow', '145487500');
    expect(await scroll(page), 'the wheel over the spectrum scrolled the page').toEqual(before);

    // Ctrl + wheel up (also what a trackpad pinch sends): the next wider preset.
    const bandwidth = workspace.getByRole('spinbutton', { name: 'Bandwidth', exact: true });
    await expect(bandwidth).toHaveAttribute('aria-valuenow', '12500');
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -100);
    await page.keyboard.up('Control');
    await expect(bandwidth).toHaveAttribute('aria-valuenow', '25000');
    expect(await scroll(page), 'Ctrl + wheel over the spectrum scrolled the page').toEqual(before);

    // Shift + wheel in USB: the passband shift moves by 50 Hz.
    await workspace.getByRole('combobox', { name: 'Mode', exact: true }).selectOption('usb');
    before = await pointAt(page, overlay);
    await page.keyboard.down('Shift');
    await page.mouse.wheel(0, -100);
    await page.keyboard.up('Shift');
    expect(await scroll(page), 'Shift + wheel over the spectrum scrolled the page').toEqual(before);
    // (Playwright scrolls the Radio header into view to click it: the
    // click's scroll, not a wheel's.)
    await openRailSection(page, 'Radio');
    await expect(workspace.getByRole('textbox', { name: 'Passband shift' })).toHaveValue('50');

    // The frequency axis: the wheel zooms around the pointer, a drag pans.
    const section = page.getByTestId('sdr-spectrum-section');
    await expect(section).toContainText('2.4 MHz of 2.4 MHz');
    const axis = page.getByTestId('sdr-freq-axis');
    before = await pointAt(page, axis);
    await page.mouse.wheel(0, -100);
    await expect(section).toContainText('1.2 MHz of 2.4 MHz');
    expect(await scroll(page), 'the wheel on the frequency axis scrolled the page').toEqual(before);
    const bar = page.getByRole('scrollbar', { name: 'Visible spectrum window' });
    const centre = Number(await bar.getAttribute('aria-valuenow'));
    const box = await axis.boundingBox();
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 200, y, { steps: 8 });
    await page.mouse.up();
    // Dragged left: the spectrum follows the pointer, the view moves up.
    await expect.poll(async () => Number(await bar.getAttribute('aria-valuenow')), { message: 'the axis drag never panned the view' }).toBeGreaterThan(centre);
    expect(await scroll(page)).toEqual(before);

    // Double-click the dB axis: auto range once. The stored setting says so
    // (the Display summary holds two items, FFT and colour map).
    await page.getByTestId('sdr-db-axis').dblclick();
    await expect.poll(() => page.evaluate(() => (localStorage.getItem('ats-mini-sdr-settings') ?? '').includes('"dbMode":"once"')), {
      message: 'the double-click did not set the dB range to Once',
    }).toBe(true);

    // The keyboard twin: Tab from the toolbar's last button to the spectrum.
    await page.getByRole('button', { name: 'Full screen (F)' }).focus();
    await page.keyboard.press('Tab');
    const group = page.getByRole('group', { name: 'Spectrum display' });
    await expect(group).toBeFocused();
    // Focus may have scrolled the group into view: the keys must not.
    before = await scroll(page);
    // The new tab stop: a named group, described by the canvas note and its keys.
    await expect(group).toHaveAccessibleDescription(/Left and right arrows tune by the step/);
    expect(await axe.scan({ include: '[data-testid="sdr-spectrum-section"]' })).toEqual([]);
    await page.keyboard.press('ArrowRight');
    await expect(spin).toHaveAttribute('aria-valuenow', '145500000');
    const announcer = page.getByTestId('sdr-spectrum-announcer');
    await expect(announcer).toHaveText('145.500 MHz');
    expect(await scroll(page), 'an arrow key on the spectrum scrolled the page').toEqual(before);
    // Shift+→ pans the view and says where it ended.
    const beforeKeyPan = Number(await bar.getAttribute('aria-valuenow'));
    await page.keyboard.press('Shift+ArrowRight');
    await expect.poll(async () => Number(await bar.getAttribute('aria-valuenow'))).toBeGreaterThan(beforeKeyPan);
    await expect(announcer).toHaveText(/^View \d+\.\d{3,}–\d+\.\d{3,} MHz$/);

    // A sideways trackpad swipe pans the view: no sideways scroll, no back.
    const panned = Number(await bar.getAttribute('aria-valuenow'));
    before = await pointAt(page, overlay);
    await page.mouse.wheel(150, 0);
    await expect.poll(async () => Number(await bar.getAttribute('aria-valuenow')), { message: 'the swipe never panned the view' }).toBeGreaterThan(panned);
    expect(await scroll(page)).toEqual(before);
    expect(page.url()).toBe(url);

    // Five wheels (plain, Ctrl, Shift, the axis, the swipe), each cancelled.
    const seen = await wheels(page);
    expect(seen.map(w => [w.ctrl, w.shift, w.prevented])).toEqual([
      [false, false, true],
      [true, false, true],
      [false, true, true],
      [false, false, true],
      [false, false, true],
    ]);
  });

  test('M placed twice gives M1, M2 and their Δ; the small controls have 24 px hit areas', async ({ page, rtlsdr }) => {
    test.setTimeout(45_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    const overlay = page.getByTestId('sdr-spectrum-overlay');
    // The fake's carriers sit at 145.2 and 145.8 MHz; the view is the whole
    // 2.4 MHz capture round the paired centre (144.9 MHz), so they are 5/8
    // and 7/8 across.
    const across = hz => (hz - (PAIRED_CENTRE_HZ - 1_200_000)) / 2_400_000;
    const place = async fraction => {
      await overlay.focus();
      await page.keyboard.press('m');
      await expect(page.getByText('Click the spectrum to place the marker · Esc cancels')).toBeVisible();
      // Measured after the focus, which may have scrolled the page.
      const box = await overlay.boundingBox();
      await page.mouse.click(box.x + box.width * fraction, box.y + box.height / 2);
    };
    await place(across(145_200_000));
    await place(across(145_800_000));
    await expect(page.getByRole('button', { name: /^Delete marker M1: 145\.\d{3} MHz/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Delete marker M2: 145\.\d{3} MHz/ })).toBeVisible();
    const delta = page.getByTestId('sdr-marker-delta');
    await expect(delta).toContainText(/Δ M1→M2 (59\d|60\d)(\.\d+)? kHz/);
    // Both on a carrier: real levels once a frame has come in, not dashes.
    await expect(delta).toContainText(/M1 −?\d+ · M2 −?\d+ · Δ [+−]\d+ dB/);

    // 10 px off the centre of each small control still lands on it (WCAG 2.5.8).
    const hits = await page.evaluate(() => {
      const centre = el => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      };
      const hit = (el, dx, dy) => {
        const c = centre(el);
        const at = document.elementFromPoint(c.x + dx, c.y + dy);
        return at === el || el.contains(at);
      };
      const top = document.querySelector('[role="slider"][aria-label="Spectrum top"]');
      const bottom = document.querySelector('[role="slider"][aria-label="Spectrum bottom"]');
      const bar = document.querySelector('[role="scrollbar"][aria-label="Visible spectrum window"]');
      const split = document.querySelector('[role="separator"][aria-label="Spectrum and waterfall split"]');
      const markers = [...document.querySelectorAll('[data-marker-id]')];
      return {
        // Each handle's area grows away from the other one: up for the top, down for the bottom.
        top: [hit(top, 10, 0), hit(top, -10, 0), hit(top, 0, -10), hit(top, 0, -16)],
        bottom: [hit(bottom, 10, 0), hit(bottom, -10, 0), hit(bottom, 0, 10), hit(bottom, 0, 16)],
        bar: [hit(bar, 0, -10), hit(bar, 0, 10)],
        // The split is its own 24 px row (it no longer takes the
        // waterfall's newest rows, which the mouse tunes on).
        split: [hit(split, 0, -10), hit(split, 0, 10)],
        markers: markers.flatMap(el => [hit(el, 0, -10), hit(el, 0, 10)]),
      };
    });
    expect(hits).toEqual({
      top: [true, true, true, true],
      bottom: [true, true, true, true],
      bar: [true, true],
      split: [true, true],
      markers: [true, true, true, true],
    });
  });

  // The spectrum's actions menu with a mouse and the keyboard.
  test('a right-click opens the actions at the pointer; Tune here tunes there; a click on the spectrum only closes it; Shift+F10 opens it at VFO A', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(45_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    const overlay = page.getByTestId('sdr-spectrum-overlay');
    const group = page.getByRole('group', { name: 'Spectrum display' });
    const spin = page.getByRole('spinbutton', { name: 'VFO A frequency' });
    const actions = page.getByTestId('sdr-spectrum-actions');
    await overlay.scrollIntoViewIfNeeded();
    // A quarter across the 2.4 MHz view round 144.9 MHz: 144.3 MHz.
    let box = await overlay.boundingBox();
    await page.mouse.click(box.x + box.width / 4, box.y + box.height / 2, { button: 'right' });
    await expect(actions).toBeVisible();
    await expect(actions).toHaveAccessibleName(/^\d+\.\d{3,} MHz$/);
    const title = Math.round(Number.parseFloat(await actions.getByText(/^\d+\.\d{3,} MHz$/).textContent()) * 1e6);
    expect(Math.abs(title - 144_300_000)).toBeLessThanOrEqual(12_500);
    await expect(page.getByRole('button', { name: 'Tune here' })).toBeFocused();
    // The menu sits at the pointer, inside the spectrum box.
    const menuBox = await actions.boundingBox();
    expect(Math.abs(menuBox.x - (box.x + box.width / 4))).toBeLessThanOrEqual(1);
    expect(await axe.scan({ include: '[data-testid="sdr-spectrum-actions"]' })).toEqual([]);
    await page.getByRole('button', { name: 'Tune here' }).click();
    await expect(actions).toHaveCount(0);
    await expect(spin).toHaveAttribute('aria-valuenow', String(title));
    await expect(group).toBeFocused();
    // Said once, where the VFO ended ("144.3 MHz" with every digit the step sets).
    await expect(page.getByTestId('sdr-spectrum-announcer')).toHaveText(`${mhzExact(title)} MHz`);

    // A click on the spectrum while it is open only closes it.
    box = await overlay.boundingBox();
    await page.mouse.click(box.x + box.width / 4, box.y + box.height / 2, { button: 'right' });
    await expect(actions).toBeVisible();
    await page.mouse.click(box.x + box.width * 0.1, box.y + box.height / 2);
    await expect(actions).toHaveCount(0);
    await page.waitForTimeout(300);
    await expect(spin).toHaveAttribute('aria-valuenow', String(title));
    await expect(group).toBeFocused();

    // The keyboard: Shift+F10 on the focused spectrum, at VFO A's frequency.
    await page.keyboard.press('Shift+F10');
    await expect(actions).toHaveAccessibleName(`${mhzExact(title)} MHz`);
    await expect(page.getByRole('button', { name: 'Tune here' })).toBeFocused();
    // Tab moves through the items (a disclosure list, not a menu); Escape closes it.
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Add a VFO here' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(actions).toHaveCount(0);
    await expect(group).toBeFocused();
  });
});

// The scanner on the spectrum: the range wash and "scanning" in the
// view info while a scan runs, the "Holding" flag at a held channel, and the
// "Sweeping" overlay with a standing waterfall while a hopping scan sweeps.
// The scan is started from the Scanner tab's own controls.
test.describe('RTL-SDR mode: the scanner on the spectrum', () => {
  test.use({ rtlsdrScenario: 'scanner', viewport: { width: 1440, height: 900 } });

  async function openScanner(page) {
    await page.keyboard.press('s');
    const tab = page.getByTestId('sdr-side-panel').getByRole('tab', { name: /^Scanner/ });
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  }

  async function setRange(page, from, to) {
    const panel = page.getByTestId('sdr-side-panel');
    for (const [name, value] of [['From', from], ['To', to]]) {
      const field = panel.getByRole('textbox', { name });
      await field.fill(value);
      await field.press('Enter');
    }
  }

  test('range wash, "scanning" and the Holding flag on one window; the Sweeping overlay on a hop', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    const panel = page.getByTestId('sdr-side-panel');
    const toolbar = page.getByRole('toolbar', { name: /Spectrum/ });
    await openScanner(page);
    await setRange(page, '144', '146');
    await panel.getByRole('button', { name: 'Start scan' }).click();
    await expect(toolbar).toContainText('scanning 144.000–146.000 · step 12.5 kHz');
    await expect(page.getByTestId('sdr-scan-range')).toBeAttached();
    // The steady carrier on 144.800 holds the scan (Stop and listen is the default).
    await expect(page.getByTestId('sdr-scan-flag')).toHaveText(/^Holding · 144\.8/, { timeout: 15_000 });
    // The flag sits clear of every passband label, marker and bookmark flag.
    const overlaps = await page.evaluate(() => {
      const flag = document.querySelector('[data-testid="sdr-scan-flag"]').getBoundingClientRect();
      const others = [...document.querySelectorAll('[data-testid="sdr-spectrum-overlay"] [class*="passLabel"], [data-testid="sdr-spectrum-overlay"] [class*="marker"], [data-testid="sdr-spectrum-overlay"] [class*="bookmark"]')];
      return others
        .map(el => ({ el, box: el.getBoundingClientRect() }))
        .filter(({ box }) => box.width > 0 && box.left < flag.right && flag.left < box.right && box.top < flag.bottom && flag.top < box.bottom)
        .map(({ el }) => String(el.className));
    });
    expect(overlaps, 'the Holding flag overlaps').toEqual([]);
    await panel.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(page.getByTestId('sdr-scan-range')).toHaveCount(0);
    await expect(toolbar).not.toContainText('scanning');

    // 144-148 MHz does not fit one capture: the stick hops and the display stands still.
    await panel.getByRole('combobox', { name: 'On signal' }).selectOption({ label: 'Log and keep scanning' });
    await setRange(page, '144', '148');
    await panel.getByRole('button', { name: 'Start scan' }).click();
    const overlay = page.getByText('Sweeping 144.000–148.000 MHz');
    await expect(overlay).toBeVisible({ timeout: 10_000 });
    // The waterfall is the section's second canvas (the spectrum is the first).
    const waterfall = page.getByTestId('sdr-spectrum-section').locator('canvas').nth(1);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const first = await waterfall.screenshot();
    await page.waitForTimeout(1_000);
    await expect(overlay).toBeVisible();
    const second = await waterfall.screenshot();
    expect(second.equals(first), 'the waterfall must not advance while the sweep pauses the display').toBe(true);
    await panel.getByRole('button', { name: 'Stop', exact: true }).click();
    await expect(overlay).toHaveCount(0);
  });
});
