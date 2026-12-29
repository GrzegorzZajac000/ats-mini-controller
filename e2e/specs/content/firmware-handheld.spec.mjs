import { expect, test } from '../../support/test.mjs';

// The installer needs a computer. A phone or tablet, by what the device says
// about itself, gets that sentence and a way to send the page; a computer
// gets the installer in a window of any width.

const notice = page => page.getByRole('region', { name: 'You need a computer for this' });
const pick = page => page.getByRole('button', { name: "Select the radio's USB port" });

test('a phone: the notice instead of the installer, with a way on', async ({ page, isMobile, axe }) => {
  test.skip(!isMobile, 'a phone');
  await page.addInitScript(() => {
    window.__shared = [];
    navigator.share = async data => { window.__shared.push(data); };
  });
  await page.goto('/en/firmware');
  await expect(notice(page)).toContainText('Firefox 151');
  await expect(pick(page)).toHaveCount(0);
  await notice(page).getByRole('button', { name: 'Send this page to myself' }).click();
  expect((await page.evaluate(() => window.__shared))[0].url).toMatch(/\/en\/firmware$/);
  await expect(notice(page).getByRole('link', { name: 'Try the demo radio' })).toHaveAttribute('href', '/en#demo');
  expect(await axe.scan({ include: 'main' })).toEqual([]);
});

test('without a share sheet the link is copied, and said so', async ({ page, isMobile, context }) => {
  test.skip(!isMobile, 'a phone');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'share', { value: undefined, configurable: true }); });
  await page.goto('/en/firmware');
  await notice(page).getByRole('button', { name: 'Send this page to myself' }).click();
  await expect(notice(page).getByRole('status')).toContainText('Link copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/en\/firmware$/);
});

test('a computer keeps the installer in a phone-sized window', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a computer');
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/en/firmware');
  await expect(pick(page)).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
});

for (const locale of ['en', 'pl', 'de', 'it']) {
  test(`the notice fits 320 px (${locale})`, async ({ page, isMobile }) => {
    test.skip(!isMobile, 'a phone');
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(`/${locale}/firmware`);
    const box = page.locator('[data-track-area="firmware-handheld"]');
    await expect(box.getByRole('button')).toBeVisible();
    const cut = await box.evaluate(el => [...el.querySelectorAll('*')].filter(n => n.getBoundingClientRect().right > 320.5).length);
    expect(cut).toBe(0);
  });
}
