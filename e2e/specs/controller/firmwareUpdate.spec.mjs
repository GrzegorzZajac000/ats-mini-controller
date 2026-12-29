import { expect, test } from '../../support/test.mjs';

// The firmware update notice: an official radio older than the newest
// official release is pointed at the installer. Other firmwares never are.

const desktop = page => page.viewportSize().width >= 1280;

// The shape /api/firmware-releases serves (src/functions/githubReleases.js).
const release = tag => ({
  tag,
  version: tag.replace(/^v/, ''),
  publishedAt: '2026-09-29T10:00:00Z',
  url: `https://github.com/esp32-si4732/ats-mini/releases/tag/${tag}`,
  assets: [],
});

async function serveReleases(page, releases) {
  const hits = { count: 0 };
  await page.route('**/api/firmware-releases*', route => {
    hits.count += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(releases) });
  });
  return hits;
}

async function connect(page) {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
}

test.describe('firmware update notice', () => {
  test.describe('official 2.41', () => {
    test.use({ radioScenario: 'official241' });

    test('2.42 is out: the notice points at the installer, and hiding it outlasts a reload', async ({ page }) => {
      const hits = await serveReleases(page, [release('v2.42'), release('v2.41')]);
      await connect(page);
      const notice = page.getByRole('status').filter({ hasText: 'Firmware 2.42 is available' });
      await expect(notice).toContainText('This radio runs 2.41.');
      await expect(notice.getByRole('link', { name: 'Open the firmware installer' })).toHaveAttribute('href', '/en/firmware');
      await expect(notice.getByRole('link', { name: /What’s new in 2\.42/ }))
        .toHaveAttribute('href', 'https://github.com/esp32-si4732/ats-mini/releases/tag/v2.42');
      expect(hits.count).toBe(1);

      await notice.getByRole('button', { name: 'Hide the firmware update notice' }).click();
      await expect(notice).toHaveCount(0);
      await expect(page.getByRole('main')).toBeFocused();

      await connect(page);
      await expect.poll(() => hits.count).toBe(2);
      await expect(page.getByText('Firmware 2.42 is available')).toHaveCount(0);
    });

    test('2.41 is the newest: no notice', async ({ page }) => {
      const hits = await serveReleases(page, [release('v2.41'), release('v2.40')]);
      await connect(page);
      await expect.poll(() => hits.count).toBe(1);
      await expect(page.getByText(/Firmware [\d.]+ is available/)).toHaveCount(0);
    });
  });

  test.describe('Monster', () => {
    test.use({ radioScenario: 'monster' });

    test('never hears about official releases, and nothing is asked', async ({ page }) => {
      test.skip(!desktop(page), 'the device summary that confirms the identity is in the desktop header');
      const hits = await serveReleases(page, [release('v2.42')]);
      await connect(page);
      await expect(page.getByRole('banner').getByRole('button', { name: /^Device: ATS Mini, Monster/ })).toBeVisible();
      await expect(page.getByText(/Firmware [\d.]+ is available/)).toHaveCount(0);
      expect(hits.count).toBe(0);
    });
  });
});
