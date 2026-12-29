import { expect, test } from '../../support/test.mjs';

// Forks of the official firmware report its bare version. RESONIK PL+ also has
// bands past the end of the official list, where the app's short way round goes.

const release = {
  tag: 'v2.51', version: '2.51', publishedAt: '2026-12-19T10:00:00Z', assets: [],
  url: 'https://github.com/esp32-si4732/ats-mini/releases/tag/v2.51',
};

test.beforeEach(async ({ page }) => {
  await page.route('**/api/firmware-releases*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([release]) }));
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
});

const notice = page => page.getByRole('status').filter({ hasText: 'Firmware 2.51 is available' });

test.describe('on a band only the fork has', () => {
  test.use({ radioScenario: 'resonikPl', radioConfig: { bandName: 'CB-PL' } });

  test('no update notice, and a quick band still gets there', async ({ page, radio }) => {
    await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('CB-PL');
    // On a phone the quick bands are in the Tune sheet.
    if (page.viewportSize().width < 640) {
      await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Tune' }).click();
    }
    await page.getByRole('button').filter({ hasText: /^FM$/ }).click();
    await expect.poll(async () => (await radio.snapshot()).band, { timeout: 20_000 }).toBe('VHF');
    await expect(notice(page)).toHaveCount(0);
  });
});

test.describe('a fork that shows nothing of its own', () => {
  test.use({ radioScenario: 'official248' });

  test('the notice says the update would replace a modified firmware', async ({ page, axe }) => {
    await expect(notice(page)).toContainText('This update would replace it.');
    expect(await axe.scan({ include: 'main' })).toEqual([]);
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  });
});
