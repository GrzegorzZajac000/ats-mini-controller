import { expect, test } from '../../support/test.mjs';
import { openRailSection, pair } from '../../support/sdr.mjs';

// After a manual test in Chrome: the rail keeps Source, Radio and
// Audio; no Device info button beside the receiver's name;
// the gain stages and the manual notches open in modal dialogs, the rail's
// controls are 32 px on a fine pointer and its three levels (section title,
// group caption, option label) read apart; Preferences holds the
// set-once options and opens from ⌘K; a unit inside the Input
// primitive keeps 12 px from the box end everywhere, not only in the rail.

const RAIL = '[data-testid="sdr-settings-rail"]';
const chord = process.platform === 'darwin' ? 'Meta+K' : 'Control+K';

async function start(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/en');
  await pair(page);
}

/** Every Input-primitive box with a word unit under `scope`: the unit's room to the box's inner end edge. */
function unitRooms(page, scope) {
  return page.locator(scope).evaluate(root => [...root.querySelectorAll('input')].flatMap(input => {
    const end = input.nextElementSibling;
    if (!end || !input.checkVisibility() || end.querySelector('button, [role="radiogroup"]')) return [];
    const box = input.parentElement;
    const b = box.getBoundingClientRect();
    const border = parseFloat(getComputedStyle(box).borderRightWidth);
    return [{ id: input.id || input.getAttribute('aria-label'), unit: end.textContent.trim(), room: b.right - border - end.getBoundingClientRect().right }];
  }));
}

test.describe('the rail', () => {
  test('three sections; no Device info button in Source; the gain stages and the manual notches open as dialogs; axe is clean', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await start(page);
    const triggers = page.locator(`${RAIL} [data-sdr-rail-trigger]`);
    await expect(triggers).toHaveCount(3);
    expect(await triggers.evaluateAll(els => els.map(el => el.dataset.sdrRailTrigger))).toEqual(['source', 'radio', 'audio']);

    await openRailSection(page, 'Source');
    const source = page.locator('#sdr-sec-source');
    await expect(source.getByRole('button', { name: 'Device info and USB test' })).toHaveCount(0);
    // The stages need manual gain.
    await source.getByRole('radio', { name: 'Manual' }).click();
    const stagesButton = source.getByRole('button', { name: /^Gain stages…/ });
    await expect(stagesButton).toHaveAttribute('aria-haspopup', 'dialog');
    await stagesButton.click();
    const stages = page.getByRole('dialog', { name: 'Gain stages' });
    await expect(stages).toBeVisible();
    await expect(stages.getByRole('slider')).toHaveCount(3);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(stages).toBeHidden();
    await expect(stagesButton).toBeFocused();

    await openRailSection(page, 'Radio');
    const radio = page.locator('#sdr-sec-radio');
    const notchesButton = radio.getByRole('button', { name: /^Manual notches…/ });
    await notchesButton.click();
    const notches = page.getByRole('dialog', { name: 'Manual notches' });
    await expect(notches).toBeVisible();
    await notches.getByRole('button', { name: 'Add' }).click();
    await expect(notches.getByRole('textbox', { name: 'Manual notches 1' })).toHaveValue('1000');
    expect(await unitRooms(page, 'dialog[open]')).toEqual([expect.objectContaining({ unit: 'Hz' })]);
    for (const m of await unitRooms(page, 'dialog[open]')) expect(m.room, m.id).toBeGreaterThanOrEqual(11.5);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(notches).toBeHidden();
    await expect(notchesButton).toBeFocused();
    await expect(radio.getByText('1 notch', { exact: true })).toBeVisible();

    await openRailSection(page, 'Audio');
    await expect(page.locator(RAIL).getByRole('switch', { name: /background/i })).toHaveCount(0);
    await expect(page.locator(RAIL).getByRole('switch', { name: /screen awake/i })).toHaveCount(0);
    expect(await axe.scan({ include: RAIL })).toEqual([]);
  });

  test('section title, group caption and option label are three distinct looks; controls 32 px; space between groups beats space inside one', async ({ page, rtlsdr }) => {
    void rtlsdr;
    await start(page);
    await openRailSection(page, 'Source');
    const m = await page.locator('#sdr-sec-source').evaluate(sec => {
      const font = el => { const s = getComputedStyle(el); return { size: parseFloat(s.fontSize), weight: Number(s.fontWeight), upper: s.textTransform === 'uppercase', colour: s.color }; };
      const title = font(document.querySelector('[data-sdr-rail-trigger="source"] span:not([class*="summary"])'));
      const caption = font(sec.querySelector('h3'));
      const label = font(sec.querySelector('label'));
      const heights = [...sec.querySelectorAll('select')].filter(s => s.checkVisibility()).map(s => s.getBoundingClientRect().height);
      const tuner = [...sec.querySelectorAll('h3')].find(h => h.textContent.trim().toLowerCase() === 'tuner');
      const group = tuner.parentElement;
      const rows = [...group.children].filter(el => el !== tuner && el.checkVisibility());
      const inner = Math.max(...rows.slice(1).map((r, i) => r.getBoundingClientRect().top - rows[i].getBoundingClientRect().bottom));
      const prev = group.previousElementSibling;
      const between = tuner.getBoundingClientRect().top - prev.getBoundingClientRect().bottom;
      return { title, caption, label, heights, inner, between };
    });
    expect(m.title.size).toBe(16);
    expect(m.caption.upper).toBe(true);
    expect(m.caption.size).toBeLessThan(m.label.size);
    expect(m.caption.colour).not.toBe(m.label.colour);
    expect(m.title.weight).toBeGreaterThan(m.label.weight);
    for (const h of m.heights) expect(h).toBe(32);
    expect(m.inner).toBeLessThanOrEqual(12.5);
    expect(m.between).toBeGreaterThanOrEqual(32);
  });

  test('⌘K "Preferences" opens the set-once options; they work, axe is clean, and Escape leaves focus on a control', async ({ page, rtlsdr, axe }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await start(page);
    await page.locator('[data-sdr-freq]').first().focus();
    await page.keyboard.press(chord);
    const palette = page.getByRole('dialog', { name: 'Search' });
    await palette.getByRole('combobox', { name: 'Search pages and stations' }).fill('preferences');
    await palette.getByRole('option', { name: /^Preferences/ }).click();
    const prefs = page.getByRole('dialog', { name: 'Preferences' });
    await expect(prefs).toBeVisible();
    const awake = prefs.getByRole('switch', { name: /screen awake/i });
    const before = await awake.getAttribute('aria-checked');
    await awake.click();
    await expect(awake).not.toHaveAttribute('aria-checked', before);
    await expect(prefs.getByRole('switch', { name: /background/i })).toBeVisible();
    await page.waitForTimeout(250);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(prefs).toBeHidden();
    // The palette that opened it is gone: focus goes to the VFO field.
    await expect(page.locator('[data-sdr-freq]').first()).toBeFocused();
  });

  test('the Input primitive keeps a word unit 12 px from the box end outside the rail too (the scanner form)', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await start(page);
    // The scanner's range form (the side panel, Scanner tab).
    await page.keyboard.press('s');
    const panel = page.getByTestId('sdr-side-panel');
    await expect(panel).toBeVisible();
    const rooms = await unitRooms(page, '[data-testid="sdr-side-panel"]');
    expect(rooms.length).toBeGreaterThan(0);
    for (const m of rooms) expect(m.room, `${m.id} (${m.unit})`).toBeGreaterThanOrEqual(11.5);
  });
});
