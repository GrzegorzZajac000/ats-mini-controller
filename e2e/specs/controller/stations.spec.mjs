import { expect, test } from '../../support/test.mjs';

// The Stations panel against the fixture EiBi schedule (e2e/fixtures/eibi.mjs)
// at a fixed UTC time, and mocked POTA spots.

const phone = page => page.viewportSize().width < 640;

async function openStations(page) {
  // Monday 12:30 UTC: every fixture station is on the air.
  await page.clock.setFixedTime(new Date('2026-09-28T12:30:00Z'));
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
  if (phone(page)) await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Stations' }).click();
  else await page.getByRole('tab', { name: /^Stations/ }).click();
  const list = page.getByRole('list', { name: 'EiBi stations' });
  await expect(list).toBeVisible();
  return list;
}

test.describe('stations', () => {
  test('EiBi: on air now, time left, and Tune sends the frequency', async ({ page, radio }) => {
    const list = await openStations(page);
    await expect(page.getByRole('heading', { name: 'On air now' })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: /frequencies/ })).toHaveText('6 frequencies · 6 stations');
    const australia = list.getByRole('listitem').filter({ hasText: 'Radio Australia' });
    await expect(australia).toContainText('On air');
    await expect(australia).toContainText('until 16:00');
    await australia.getByRole('button', { name: 'Tune to Radio Australia, 9580 kHz AM' }).click();
    await expect.poll(async () => (await radio.snapshot()).frequencyHz, { timeout: 15_000 }).toBe(9580000);
  });

  test('EiBi: the filters open and close, and a changed one is counted', async ({ page }) => {
    const list = await openStations(page);
    const filters = page.getByRole('button', { name: 'Filters' });
    await expect(page.getByRole('switch', { name: 'Currently on-air' })).toBeHidden();
    await filters.click();
    await page.getByRole('searchbox', { name: 'Search stations' }).fill('österreich');
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await page.getByRole('switch', { name: 'Group duplicates' }).click();
    await expect(page.getByRole('button', { name: 'Filters · 1' })).toHaveAttribute('aria-expanded', 'true');
    await page.getByRole('button', { name: 'Filters · 1' }).click();
    await expect(page.getByRole('switch', { name: 'Group duplicates' })).toBeHidden();
  });

  test('EiBi: Save puts a station in the first empty memory slot', async ({ page }) => {
    const list = await openStations(page);
    await list.getByRole('listitem').filter({ hasText: 'Radio Australia' })
      .getByRole('button', { name: 'Save Radio Australia to a memory slot' }).click();
    await expect(page.getByText(/Radio Australia.*slot 3/)).toBeVisible();
  });

  test('POTA: the feed loads when chosen and tunes in the mode the spot needs', async ({ page, api, radio }) => {
    await api.mock('/api/pota', { json: { spots: [{ activator: 'K1ABC', reference: 'US-0001', park: 'Acadia', freqKHz: 7074, freqHz: 7074000, mode: 'FT8', spotTime: '2026-09-28T12:25:00' }] } });
    await openStations(page);
    await page.getByRole('radio', { name: 'POTA' }).click();
    const spots = page.getByRole('list', { name: 'Live spots' });
    await expect(spots.getByRole('listitem')).toHaveCount(1);
    await expect(spots).toContainText('K1ABC · US-0001');
    await spots.getByRole('button', { name: 'Tune to K1ABC, 7074 kHz USB' }).click();
    await expect.poll(async () => (await radio.snapshot()).frequencyHz, { timeout: 15_000 }).toBe(7074000);
  });

  test.describe('firmware 2.43+', () => {
    // 2.43 tunes SSB on a 28 kHz grid and reports grid point + BFO; the
    // display and the radio must still agree to the hertz.
    test.use({ radioScenario: 'official248' });

    test('POTA: an SSB spot off the kHz grid lands to the hertz', async ({ page, api, radio }) => {
      await api.mock('/api/pota', { json: { spots: [{ activator: 'K1ABC', reference: 'US-0001', park: 'Acadia', freqKHz: 7185.5, freqHz: 7185500, mode: 'SSB', spotTime: '2026-09-28T12:25:00' }] } });
      await openStations(page);
      await page.getByRole('radio', { name: 'POTA' }).click();
      const spots = page.getByRole('list', { name: 'Live spots' });
      await spots.getByRole('button', { name: /^Tune to K1ABC/ }).click();
      await expect.poll(async () => (await radio.snapshot()).frequencyHz, { timeout: 15_000 }).toBe(7185500);
      await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('7185.500');
    });
  });
});
