import { expect, test } from '../../support/test.mjs';
import { pair, typeFrequency, vfoFrequencyHz } from '../../support/sdr.mjs';

// The squelch level in whole dB on the VFO bar, against the
// fake stick. Typed and stepped values read back as the same integer, the
// S-meter says Open / Closed in words as the `scanner` antenna's keyed NFM
// transmitter (145.625 MHz, 2 s on in every 6, e2e/support/fakeRtlsdr.mjs)
// comes and goes, and Auto on a quiet channel parks the threshold 6 dB over
// the noise the meter shows.

const NFM_HZ = 145_625_000;
const QUIET_HZ = 145_100_000;

// "−62 dBFS" → -62 (U+2212 or a hyphen).
const number = text => Number(String(text).replace(/[−–]/g, '-').match(/-?\d+/)[0]);

test.describe('RTL-SDR: the squelch field', () => {
  test.use({ rtlsdrScenario: 'scanner' });

  test('typed −70, then + twice: −69, −68; the keyed carrier opens and closes the meter\'s word', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page);
    await typeFrequency(page, '145.625M');
    await expect.poll(() => vfoFrequencyHz(page)).toBe(NFM_HZ);

    const tune = page.getByTestId('sdr-tune-section');
    const spin = tune.getByRole('spinbutton', { name: 'Squelch' });
    await spin.fill('−70');
    await spin.press('Enter');
    await expect(spin).toHaveValue('−70 dBFS');
    await expect(spin).toHaveAttribute('aria-valuenow', '-70');
    const higher = tune.getByRole('button', { name: 'Squelch 1 dB higher' });
    await higher.click();
    await expect(spin).toHaveAttribute('aria-valuenow', '-69');
    await expect(spin).toHaveValue('−69 dBFS');
    await higher.click();
    await expect(spin).toHaveAttribute('aria-valuenow', '-68');
    await expect(spin).toHaveValue('−68 dBFS');

    // Off, the meter says so.
    const word = tune.locator('[data-sdr-squelch-word]');
    await expect(word).toHaveText('Squelch off');
    // The threshold 8 dB over what the channel reads between transmissions
    // (the fake's noise in a 12.5 kHz NFM channel), typed; then on, the
    // meter's word follows the transmitter on the stick's own clock.
    const carrierOn = async () => (await rtlsdr.snapshot()).carriers.find(c => c.hz === NFM_HZ).on;
    await expect.poll(carrierOn, { timeout: 10_000 }).toBe(false);
    await page.waitForTimeout(600);
    const quiet = await tune.locator('[data-sdr-meter-reading]').evaluate(el => {
      const m = el.textContent.replace(/[−–]/g, '-').match(/(-?\d+) · SNR/);
      return Number(m[1]);
    });
    const threshold = quiet + 8;
    await spin.fill(String(threshold));
    await spin.press('Enter');
    await expect(spin).toHaveAttribute('aria-valuenow', String(threshold));
    const toggle = tune.getByRole('button', { name: 'SQL: squelch on' });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(word, `threshold ${threshold} dBFS`).toHaveText('Closed', { timeout: 12_000 });
    await expect(word, `threshold ${threshold} dBFS`).toHaveText('Open', { timeout: 12_000 });
    await expect(word).toHaveText('Closed', { timeout: 12_000 });
    // The threshold marker sits on the meter.
    await expect(tune.locator('[data-sdr-sql-mark]')).toHaveCount(1);

    // An entry out of range keeps the value and says why.
    await spin.fill('-150');
    await spin.press('Enter');
    await expect(spin).toHaveAttribute('aria-invalid', 'true');
    await expect(spin).toHaveAttribute('aria-valuenow', String(threshold));
    await expect(tune.getByText('Type a whole number from −120 to 0.')).toBeVisible();
    await spin.press('Escape');
    await expect(spin).not.toHaveAttribute('aria-invalid', 'true');
  });

  test('Auto on a quiet channel lands within 3 dB of the noise + 6', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await typeFrequency(page, '145.1M');
    await expect.poll(() => vfoFrequencyHz(page)).toBe(QUIET_HZ);
    const tune = page.getByTestId('sdr-tune-section');
    // The meter's reading ("−95 · SNR 1", dBFS and dB): the floor is the level less the SNR.
    const floor = async () => tune.locator('[data-sdr-meter-reading]').evaluate(reading => {
      const text = reading.textContent.replace(/[−–]/g, '-');
      const m = text.match(/(-?\d+) · SNR (\d+)/);
      return m ? Number(m[1]) - Number(m[2]) : null;
    });
    await expect.poll(floor, { timeout: 10_000 }).not.toBeNull();
    await page.waitForTimeout(1_000);
    const noise = await floor();
    const auto = tune.getByRole('button', { name: 'Auto' });
    await expect(auto).not.toHaveAttribute('aria-disabled', 'true');
    await auto.click();
    const spin = tune.getByRole('spinbutton', { name: 'Squelch' });
    await expect(tune.getByRole('button', { name: 'SQL: squelch on' })).toHaveAttribute('aria-pressed', 'true');
    const set = number(await spin.getAttribute('aria-valuenow'));
    expect(Math.abs(set - (noise + 6)), `Auto set ${set} dBFS over a ${noise} dBFS floor`).toBeLessThanOrEqual(3);
    await expect(spin).toHaveValue(`${set < 0 ? '−' : ''}${Math.abs(set)} dBFS`);
    // The field said what it set, in a polite toast.
    await expect(page.getByText(`Squelch set to ${set < 0 ? '−' : ''}${Math.abs(set)} dBFS`)).toBeVisible();
  });
});
