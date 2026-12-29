import { expect, test } from '../../support/test.mjs';

// Waldemar, 2026-12-03: the radio once ran H.J. Berndt firmware and the app
// remembered it; then official firmware went on. The official firmware is
// silent until it gets 't', which the app never sends under the Berndt
// profile, so the remembered choice held and nothing worked. The app now asks
// whether the radio still runs Berndt, and "Disconnect and detect again"
// makes the next connection detect the official firmware.

const CHOICE_KEY = 'ats-mini-firmware-profile:usb:12346:4097'; // 0x303a:0x1001, the fake's USB ids

test.describe('a radio remembered as Berndt now runs official firmware', () => {
  test.use({ radioScenario: 'officialSilent', radioConfig: { version: 235 } });

  test('the app asks, forgets the choice on request and then finds the official firmware', async ({ page, radio, storage }) => {
    await storage.seed({ [CHOICE_KEY]: JSON.stringify({ profileId: 'berndt' }) });
    await page.goto('/en');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();

    const banner = page.getByRole('status').filter({ hasText: 'Is this radio still on Berndt firmware?' });
    await expect(banner).toBeVisible({ timeout: 15_000 });
    // Asking puts nothing on the wire: the official log toggle stays unsent.
    expect(await radio.written()).not.toContain('t');

    await banner.getByRole('button', { name: 'Disconnect and detect again' }).click();
    await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
    expect(await page.evaluate(key => localStorage.getItem(key), CHOICE_KEY)).toBeNull();

    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz', { timeout: 20_000 });
    await expect(page.getByText('Is this radio still on Berndt firmware?')).toHaveCount(0);
  });

  test('"It is still Berndt" keeps the choice and stamps when it was checked', async ({ page, storage }) => {
    await storage.seed({ [CHOICE_KEY]: JSON.stringify({ profileId: 'berndt' }) });
    await page.goto('/en');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const banner = page.getByRole('status').filter({ hasText: 'Is this radio still on Berndt firmware?' });
    await expect(banner).toBeVisible({ timeout: 15_000 });

    await banner.getByRole('button', { name: 'It is still Berndt' }).click();
    await expect(banner).toHaveCount(0);
    const stored = JSON.parse(await page.evaluate(key => localStorage.getItem(key), CHOICE_KEY));
    expect(stored.profileId).toBe('berndt');
    expect(Date.now() - stored.checkedAt).toBeLessThan(60_000);
  });
});

// The no-reply banner, which a stock radio with
// USB Port → Off shows, offers "Actually, this is Berndt firmware". The choice
// is remembered under a key every ATS Mini in the browser shares, and Berndt
// never gets 't', so a dated choice kept official radios silent for 30 days.
// From that banner it is now remembered without a check time.
test.describe('a Berndt choice made on the no-reply banner', () => {
  test.use({ radioScenario: 'officialPortOff' });

  test('is asked about again on the next connection', async ({ page }) => {
    await page.goto('/en');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const noReply = page.getByRole('status').filter({ hasText: 'No reply from the radio' });
    await expect(noReply).toBeVisible({ timeout: 15_000 });
    await noReply.getByRole('button', { name: 'Actually, this is Berndt firmware' }).click();
    await expect(page.getByText('No reply from the radio')).toHaveCount(0);
    expect(JSON.parse(await page.evaluate(key => localStorage.getItem(key), CHOICE_KEY))).toEqual({ profileId: 'berndt' });

    await page.reload();
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Is this radio still on Berndt firmware?' }))
      .toBeVisible({ timeout: 15_000 });
  });
});

test.describe('a Berndt choice made on the Berndt question', () => {
  test.use({ radioScenario: 'berndt' });

  test('keeps the time it was made, as before', async ({ page }) => {
    await page.goto('/en');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByRole('button', { name: 'Switch to Berndt firmware' }).click();
    await expect(page.getByText('This looks like H.J. Berndt firmware')).toHaveCount(0);
    const stored = JSON.parse(await page.evaluate(key => localStorage.getItem(key), CHOICE_KEY));
    expect(stored.profileId).toBe('berndt');
    expect(Date.now() - stored.checkedAt).toBeLessThan(60_000);
  });
});
