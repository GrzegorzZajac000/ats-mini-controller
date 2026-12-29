import { expect, test } from '../../support/test.mjs';

// The compact sponsor card: desktop controller sidebar, phone More sheet,
// tablet drawer. Geo-gated by the /sponsors-access.txt probe; "Hide" is
// remembered in localStorage and applied before paint on the next visit.

const width = page => page.viewportSize().width;

// The memory list waits for a radio, so the desktop specs connect first.
async function connect(page, { reload = true } = {}) {
  if (reload) await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('tab', { name: /^Memory/ })).toBeVisible();
  // Connected, the header and status bar get lower (a short transition):
  // let it finish before anything measures positions.
  await page.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished.catch(() => {}))));
}
const card = page => page.getByRole('region', { name: 'Enjoying ATS Mini Controller?' });

test.describe('sponsor card', () => {
  test('desktop: above Memory & stations; Hide moves focus on and holds after a reload', async ({ page, storage }) => {
    test.skip(width(page) < 1280, 'the sidebar card is desktop only');
    await connect(page);
    const sidebar = page.getByRole('complementary', { name: 'Memory and stations' });
    await expect(sidebar.getByRole('region', { name: 'Enjoying ATS Mini Controller?' })).toBeVisible();
    await sidebar.getByRole('button', { name: 'Hide this card' }).click();
    await expect(card(page)).toHaveCount(0);
    await expect(sidebar.getByRole('tab', { name: /^Memory/ })).toBeFocused();
    expect(await storage.dump()).toMatchObject({ 'ats-mini-sponsor-card-dismissed': '1' });

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-sponsor-card', 'dismissed');
    await connect(page, { reload: false });
    await expect(sidebar.getByRole('tab', { name: /^Memory/ })).toBeVisible();
    await expect(page.locator('body [data-sponsor-card]')).toHaveCount(0);
  });

  test('desktop: the list below does not move when the probe answers late', async ({ page, api }) => {
    test.skip(width(page) < 1280, 'the sidebar card is desktop only');
    const probe = await api.gate('/sponsors-access.txt', route => route.fulfill({ status: 200, body: 'ok\n' }));
    await connect(page);
    const memoryTab = page.getByRole('tab', { name: /^Memory/ });
    await expect(memoryTab).toBeVisible();
    await expect.poll(() => probe.pending).toBeGreaterThan(0);
    const before = await memoryTab.boundingBox();
    await expect(card(page)).toHaveCount(0);
    await probe.release();
    await expect(card(page)).toBeVisible();
    expect((await memoryTab.boundingBox()).y).toBe(before.y);
  });

  test('nowhere where the sponsor pages are blocked', async ({ page, api }) => {
    await api.sponsorsAccess(403);
    await page.goto('/en');
    // The sidebar (and its card) waits for a radio.
    if (width(page) >= 1280) await connect(page, { reload: false });
    else if (width(page) < 640) {
      await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'More' }).click();
      await expect(page.getByRole('dialog', { name: 'More' })).toBeVisible();
    }
    await expect(card(page)).toHaveCount(0);
  });

  test('phone: first thing in the More sheet', async ({ page }) => {
    test.skip(width(page) >= 640, 'phone');
    await page.goto('/en');
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'More' }).click();
    const sheet = page.getByRole('dialog', { name: 'More' });
    await expect(sheet.getByRole('region', { name: 'Enjoying ATS Mini Controller?' })).toBeVisible();
    await expect(sheet.getByRole('link', { name: 'Why support?' })).toHaveAttribute('href', '/en/sponsors');
  });

  test('tablet: in the menu drawer', async ({ page }) => {
    test.skip(width(page) < 640 || width(page) >= 1280, 'tablet');
    await page.goto('/en');
    await page.getByRole('button', { name: 'Menu' }).click();
    await expect(page.getByRole('dialog', { name: 'Menu' }).getByRole('region', { name: 'Enjoying ATS Mini Controller?' })).toBeVisible();
  });
});
