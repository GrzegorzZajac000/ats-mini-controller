import { expect, test } from '../../support/test.mjs';

// Settings → USB Port is Off from the factory (2.34+) and after a full
// firmware install, so the first connection often opens into silence and the
// no-reply banner. Official 2.47+ throws away what it was sent while the port
// was off, so after the person switches it to Ad hoc nothing asked the radio
// again and they had to reconnect. "Check again" asks it: '$' first, then the
// log toggle 't'. When '$' draws nothing (port still off, or no saved slot)
// the toggles come in pairs unless a status frame answers the first, so a
// press that finds nothing leaves the radio as it was.

test.describe('a radio whose USB port is switched off (firmware 2.48)', () => {
  test.use({ radioScenario: 'officialPortOff' });

  test('"Check again" finds the radio once its port is set to Ad hoc, without reconnecting', async ({ page, radio }) => {
    await page.goto('/en');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const banner = page.getByRole('status').filter({ hasText: 'No reply from the radio' });
    await expect(banner).toBeVisible({ timeout: 15_000 });
    await expect(banner).toContainText('Settings → USB Port → Ad hoc');
    const check = banner.getByRole('button', { name: 'Check again' });
    const toggles = async () => [...await radio.written()].filter(ch => ch === 't').length;

    // Still off: nothing comes back, and the banner says so in its own line.
    // A press that drew no answer leaves the log toggles even.
    const before = await toggles();
    await check.click();
    await expect(banner.getByText('Still no reply from the radio.')).toBeVisible({ timeout: 10_000 });
    await expect(check).not.toHaveAttribute('aria-disabled', 'true');
    await expect(check).toBeFocused();
    expect((await toggles() - before) % 2).toBe(0);

    // On the radio: Settings → USB Port → Ad hoc, then Check again.
    await radio.set({ port: 'adhoc' });
    await check.click();

    await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz', { timeout: 10_000 });
    await expect(page.getByText('No reply from the radio')).toHaveCount(0);
    await expect.poll(() => radio.dumps(), { message: 'the radio never answered the memory read' }).toBeGreaterThanOrEqual(1);
    // The focused button went with the banner; focus did not fall to <body>.
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  });
});

test.describe('a new or fully flashed radio: port off and no saved memory slot (firmware 2.48)', () => {
  // '$' draws nothing from an empty memory even once the port reads, so only
  // the log toggle can answer.
  test.use({ radioScenario: 'officialPortOff', radioConfig: { memory: [] } });

  test('"Check again" finds it once its port is set to Ad hoc', async ({ page, radio }) => {
    await page.goto('/en');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const banner = page.getByRole('status').filter({ hasText: 'No reply from the radio' });
    await expect(banner).toBeVisible({ timeout: 15_000 });

    await radio.set({ port: 'adhoc' });
    await banner.getByRole('button', { name: 'Check again' }).click();

    await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz', { timeout: 10_000 });
    await expect(page.getByText('No reply from the radio')).toHaveCount(0);
    // The app's first screen capture switches the log off for a moment and
    // turns it back on (useScreenshot), so wait for the settled state.
    await expect.poll(async () => (await radio.snapshot()).logOn, { timeout: 10_000 }).toBe(true);
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  });
});

test.describe('a radio in CAT mode', () => {
  test.use({ radioScenario: 'officialCat' });

  test('gets no "Check again": it answered, and the fix is on its menu', async ({ page }) => {
    await page.goto('/en');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    const banner = page.getByRole('status').filter({ hasText: 'The radio is in CAT mode' });
    await expect(banner).toBeVisible({ timeout: 15_000 });
    await expect(banner.getByRole('button', { name: 'Check again' })).toHaveCount(0);
  });
});
