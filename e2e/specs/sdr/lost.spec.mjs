import { expect, test } from '../../support/test.mjs';
import { pair } from '../../support/sdr.mjs';

// The RTL-SDR mode end to end against a fake stick (e2e/support/fakeRtlsdr.mjs).

test.describe('RTL-SDR: a stick that drops out', () => {
  // The fake unplugs the stick once, this long after the first session's
  // first bulk transfer; a reconnect stays up. 5 s, not the
  // scenario's 3 s: a cold worker can still be pairing at 3 s (as in
  // recording.spec).
  test.use({ rtlsdrScenario: 'lost', rtlsdrConfig: { lostAfterMs: 5_000 } });

  async function lose(page, rtlsdr) {
    await page.goto('/en');
    await pair(page);
    await expect.poll(async () => (await rtlsdr.snapshot()).plugged, { timeout: 10_000 }).toBe(false);
    expect((await rtlsdr.counters()).bulk.rejected).toBeGreaterThan(0);
  }

  test('a lost stick shows the alert, the chip and the strip agree, and only the spectrum is frozen', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(45_000);
    await lose(page, rtlsdr);

    const alert = page.getByRole('alert').filter({ hasText: 'RTL-SDR disconnected' });
    await expect(alert).toBeVisible({ timeout: 10_000 });
    await expect(alert).toContainText(/\d{2}:\d{2}:\d{2} UTC/);
    await expect(page.getByTestId('sdr-workspace').getByRole('alert')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Reconnect' }).first()).toBeVisible();
    // The alert node is the same across the session's ticks (not re-announced).
    const stamp = await alert.evaluate(node => { node.dataset.stamp = 'same'; return node.dataset.stamp; });
    await page.waitForTimeout(1_200);
    await expect(alert).toHaveAttribute('data-stamp', stamp);

    const strip = page.getByTestId('sdr-status-bar');
    await expect(strip).toContainText('No stream');
    await expect(strip).not.toContainText('Stream OK');
    await expect(strip.getByRole('button', { name: /Receiver connection: Disconnected/ })).toBeVisible();
    await expect(page.getByTestId('sdr-spectrum-section')).toHaveAttribute('inert', '');
    await expect(page.getByTestId('sdr-tune-section').getByRole('spinbutton', { name: 'VFO A frequency' })).toBeVisible();

    expect(await axe.scan({ include: '[data-testid="sdr-workspace"]' })).toEqual([]);
  });

  test('focus inside the spectrum when the stick is lost moves to Reconnect, not to the page', async ({ page, rtlsdr }) => {
    test.setTimeout(45_000);
    await page.goto('/en');
    await pair(page);
    const focusable = page.getByTestId('sdr-spectrum-section').locator('[tabindex="0"], button').first();
    await focusable.focus();
    await expect(focusable).toBeFocused();
    await expect(page.getByTestId('sdr-lost-banner')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('sdr-lost-banner').getByRole('button', { name: 'Reconnect' })).toBeFocused();
  });

  test('Reconnect says to plug the stick back in, notes the replug, and brings the stream back without the picker', async ({ page, rtlsdr }) => {
    test.setTimeout(45_000);
    await lose(page, rtlsdr);
    const banner = page.getByTestId('sdr-lost-banner');
    await expect(banner).toBeVisible({ timeout: 10_000 });

    await banner.getByRole('button', { name: 'Reconnect' }).click();
    await expect(banner.getByRole('status')).toHaveText('Plug the stick back in, then press Reconnect.');

    // The unplug was one-shot: the reopened stream stays up.
    await rtlsdr.plugIn();
    await expect(banner.getByRole('status')).toHaveText('The stick is plugged in again. Press Reconnect.');
    // Plugging in does not start the stream by itself.
    expect((await rtlsdr.snapshot()).streaming).toBe(false);

    const reconnect = banner.getByRole('button', { name: 'Reconnect' });
    await reconnect.focus();
    await reconnect.click();
    await expect(page.getByTestId('sdr-status-bar').getByRole('button', { name: /: USB · Blog V4$/ })).toBeVisible();
    await expect(page.getByTestId('sdr-status-bar')).toContainText('Stream OK');
    await expect(page.getByTestId('sdr-lost-banner')).toHaveCount(0);
    expect((await rtlsdr.snapshot()).streaming).toBe(true);
    expect((await rtlsdr.counters()).pickerCalls).toBe(1);
    await expect(page.getByTestId('sdr-tune-section').getByRole('spinbutton', { name: 'VFO A frequency' })).toBeFocused();
  });

  test('"Open recordings" opens the Recordings tab, and the chip closes the receiver', async ({ page, rtlsdr }) => {
    test.setTimeout(45_000);
    await lose(page, rtlsdr);
    await page.getByTestId('sdr-lost-banner').getByRole('button', { name: 'Open recordings' }).click();
    const tab = page.getByTestId('sdr-output-bar').getByRole('tab', { name: /Recordings/ });
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(tab).toBeFocused();

    const strip = page.getByTestId('sdr-status-bar');
    await strip.getByRole('button', { name: /Receiver connection: Disconnected/ }).click();
    await page.getByRole('button', { name: 'Close the receiver' }).click();
    await expect(page.getByTestId('sdr-connect')).toBeVisible();
    await expect(page.getByTestId('sdr-workspace')).toHaveCount(0);
  });
});
