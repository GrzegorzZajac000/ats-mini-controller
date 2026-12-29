import { expect, test } from '../../support/test.mjs';
import { pair } from '../../support/sdr.mjs';

// Where pairing leaves the capture: VFO A (145.5 MHz) a quarter of 2.4 MS/s
// off DC (connect follows the VFO too).
const PAIRED_CENTRE_HZ = 144_900_000;

// The Radio tools menu and the stick in the device switcher, against the
// fake stick (e2e/support/fakeRtlsdr.mjs).

// Tools not built yet are hidden until they land
// (Wideband survey, Signal history, Share). Decoders
// shows only while the registry has a decoder: the e2e build carries the
// probe decoders (NEXT_PUBLIC_SDR_DECODER_PROBE=1), so it is listed here.
// Preferences (background play, screen awake) before the shortcuts.
const TOOLS = ['Scanner', 'Decoders', 'Calibrate frequency', 'Device info and USB test', 'Preferences', 'Keyboard shortcuts', 'Report a problem'];

test.describe('RTL-SDR: Radio tools and the device switcher', () => {
  test('the menu lists the built tools in order, nothing pending; Calibrate and Device info open and give focus back', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);

    const strip = page.getByTestId('sdr-status-bar');
    const trigger = strip.getByRole('button', { name: 'Radio tools' });
    await trigger.click();
    const list = strip.getByRole('list');
    const texts = await list.getByRole('listitem').allInnerTexts();
    expect(texts.length).toBe(TOOLS.length);
    TOOLS.forEach((label, i) => expect(texts[i]).toContain(label));
    for (const text of texts) expect(text).not.toContain('Arrives later in this delivery');
    expect(texts[2]).toContain('Measure the PPM error on a known carrier');
    expect(await axe.scan({ include: '[data-testid="sdr-status-bar"]' })).toEqual([]);

    await list.getByRole('button', { name: /^Calibrate frequency/ }).click();
    const calibrate = page.getByRole('dialog', { name: 'Calibrate frequency correction' });
    await expect(calibrate).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(calibrate).toBeHidden();
    await expect(trigger).toBeFocused();

    await trigger.click();
    await list.getByRole('button', { name: /^Device info and USB test/ }).click();
    await expect(page.getByRole('dialog', { name: /Blog V4/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
  });

  test('the device switcher names the stick', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await rtlsdr.expectCentre(PAIRED_CENTRE_HZ);
    const trigger = page.getByRole('banner').getByRole('button', { name: 'Device: RTL-SDR, Blog V4 · R828D' });
    await expect(trigger).toBeVisible();
    await trigger.click();
    await expect(page.getByRole('radio', { name: 'RTL-SDR' })).toHaveAccessibleDescription('Blog V4 · R828D · WebUSB');
  });
});
