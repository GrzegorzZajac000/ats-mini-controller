// App code (not a port).
import { readFileSync } from 'node:fs';
import { expect, test } from '../../support/test.mjs';
import { decoderNames, pair, startDecoder, tuneVfoTo } from '../../support/sdr.mjs';

// The ISM decoder against the fake stick's `decodersVdl2Ism` antenna:
// two Oregon Scientific sensors 20 kHz either side of 433.920 MHz, 1D20
// (21.5 °C, 45 %) and F824 (18.0 °C, 60 %), a packet every 3 s each.
// Every sensor row is exported alike (the
// former "mine" marking is gone). WSPR is started to listening only (a slot
// is two minutes long; the fake carries no WSPR signal).

test.use({ rtlsdrScenario: 'decodersVdl2Ism' });

const NAMES = decoderNames();

async function download(page, trigger) {
  const [file] = await Promise.all([page.waitForEvent('download'), trigger()]);
  return readFileSync(await file.path(), 'utf8');
}
const exportAs = (page, card, format) => download(page, async () => {
  await card.getByRole('button', { name: /^Export/ }).click();
  await page.getByRole('button', { name: new RegExp(`^${format}`) }).click();
});

test.describe('RTL-SDR decoders: ISM sensors', () => {
  test('ISM on 433.92 MHz: both Oregon sensors live and both in the exports; the pulses view', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(120_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '433.92', 'nfm');
    const card = await startDecoder(page, 'ism', 'active');
    await expect(card).toHaveAttribute('data-runs-in', 'main');
    await expect(card.getByText(/1D20:3C · ch 1 · 21\.5 °C · 45 %/).first()).toBeVisible({ timeout: 20_000 });
    await expect(card.getByText(/F824:7E · ch 1 · 18\.0 °C · 60 %/).first()).toBeVisible({ timeout: 20_000 });
    await expect(card).toHaveAttribute('data-status', 'decoding');

    // No "Your sensors" marking any more: both sensors leave in the exports.
    await expect(card.getByRole('group', { name: 'Your sensors' })).toHaveCount(0);
    expect(await axe.scan({ include: '[data-decoder-id="ism"]' })).toEqual([]);
    for (const format of ['CSV', 'JSON']) {
      const text = await exportAs(page, card, format);
      expect(text, format).toContain('1D20:3C');
      expect(text, format).toContain('F824:7E');
    }

    // The pulses view: the last train's widths and coding guess, no bits.
    const views = card.getByRole('group', { name: 'View' });
    await views.getByRole('button', { name: 'Pulses' }).click();
    await expect(views.getByRole('button', { name: 'Pulses' })).toHaveAttribute('aria-pressed', 'true');
    const summary = card.getByTestId('sdr-pulse-summary');
    // The coding is the analyser's guess (on these Manchester trains it says
    // PWM): assert the shape, not the guess.
    await expect(summary).toContainText(/Last pulse train: OOK · (PWM|PPM|Manchester|coding unknown) · short \d+ µs, long \d+ µs/, { timeout: 10_000 });
    await expect(card.locator('svg [data-mark]').first()).toBeAttached();
    await expect(card).not.toContainText(/[01]{32}/);
    expect(await axe.scan({ include: '[data-decoder-id="ism"]' })).toEqual([]);
  });

  test('WSPR on 14.0956 MHz USB starts to listening in its worker', async ({ page, rtlsdr }) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await tuneVfoTo(page, 'A', '14.0956', 'usb');
    const card = await startDecoder(page, 'wspr', 'active');
    await expect(card).toHaveAttribute('data-runs-in', 'worker');
    await expect(card).toHaveAttribute('data-status', 'listening', { timeout: 20_000 });
    await card.getByRole('button', { name: `Stop ${NAMES.wspr}` }).click();
    await expect(card).toHaveCount(0);
  });
});
