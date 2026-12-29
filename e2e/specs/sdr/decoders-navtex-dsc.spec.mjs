// App code (not a port).
import { expect, test } from '../../support/test.mjs';
import { decoderNames, pair, startDecoder, tuneVfoTo } from '../../support/sdr.mjs';

// NAVTEX, DSC, FT4 and PSK31 against the fake stick's `decodersNavtexDsc` antenna: NAVTEX
// on 518 kHz through the Blog V4's HF path (station O, subject A, serial 42),
// VHF DSC on channel 70 (a distress alert from 211234560, then a routine
// call from 244123450 that the filter must never show), and FT4 and PSK31
// on 20 m, started to listening (the fake carries no FT4 or PSK31 signal).

test.use({ rtlsdrScenario: 'decodersNavtexDsc' });

const NAMES = decoderNames();

test.describe('RTL-SDR decoders: NAVTEX, DSC, FT4, PSK31', () => {
  test('NAVTEX on 518 kHz: the message with its header; Decode here on 490 kHz adds a second channel', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(120_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '0.518', 'usb');
    const card = await startDecoder(page, 'navtex', 'active');
    await expect(card).toContainText('518 and 490 kHz need the receiver');
    // 14 s cycle: 11.6 s of SITOR-B, then quiet.
    await expect(card.getByText(/GALE WARNING SW 8 FAKE SEA/).first()).toBeVisible({ timeout: 40_000 });
    await expect(card.getByText(/\bO\b.*42|42.*\bO\b/).first()).toBeVisible();
    expect(await axe.scan({ include: '[data-decoder-id="navtex"]' })).toEqual([]);

    // Decode here at 490 kHz joins the running NAVTEX run as a channel.
    await tuneVfoTo(page, 'A', '0.49');
    const output = page.getByTestId('sdr-output-bar');
    await page.getByRole('group', { name: 'Spectrum display' }).focus();
    await page.keyboard.press('Shift+F10');
    await page.getByTestId('sdr-spectrum-actions').getByRole('button', { name: 'Decode here' }).click();
    await output.getByRole('button', { name: /^Add decoder/ }).click();
    const item = page.getByRole('button', { name: new RegExp(`^${NAMES.navtex.replace(/[()]/g, '\\$&')}`) });
    await expect(item).toContainText('Adds a channel at 0.490 MHz');
    await item.click();
    await expect(output.locator('[data-decoder-id="navtex"]')).toHaveCount(1);
    await expect(card.getByRole('button', { name: 'Remove channel 0.490 MHz' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Remove channel 0.518 MHz' })).toBeVisible();
  });

  test('DSC on channel 70: the distress alert with nature and position, and the routine call', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '156.525', 'nfm');
    const card = await startDecoder(page, 'dsc', 'active');
    // No filter note any more: every call is shown.
    await expect(card).not.toContainText('Routine calls between stations');
    await expect(card.getByText('Distress alert').first()).toBeVisible({ timeout: 20_000 });
    await expect(card.getByText(/211234560.*Flooding.*54°30′N 018°39′E/).first()).toBeVisible();
    // Each 3 s cycle carries the routine call 1.5 s after the alert: shown too.
    await expect(card.getByText('Routine call').first()).toBeVisible({ timeout: 20_000 });
    await expect(card.getByText('244123450').first()).toBeVisible();
    expect(await axe.scan({ include: '[data-decoder-id="dsc"]' })).toEqual([]);
  });

  test('FT4 on 14.080 MHz and PSK31 on 14.070 MHz start to listening', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '14.08', 'usb');
    const ft4 = await startDecoder(page, 'ft4', 'active');
    await expect(ft4).toHaveAttribute('data-status', 'listening', { timeout: 20_000 });
    await ft4.getByRole('button', { name: `Stop ${NAMES.ft4}` }).click();
    await tuneVfoTo(page, 'A', '14.07', 'usb');
    const psk = await startDecoder(page, 'psk31', 'active');
    await expect(psk).toHaveAttribute('data-status', 'listening', { timeout: 20_000 });
  });
});
