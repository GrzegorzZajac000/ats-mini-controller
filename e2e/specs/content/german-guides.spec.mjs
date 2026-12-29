// The guides with German text: listed by their German titles, in German all the
// way down, and with the fixed anchors the in-app help links to.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '../../support/test.mjs';
import { GUIDE_TRANSLATIONS } from '../../../src/content/de/guide.js';

test('the German hub lists translated guides in German and marks the rest as English', async ({ page }) => {
  await page.goto('/de/guides');
  const translated = page.getByRole('link', { name: GUIDE_TRANSLATIONS['connecting-usb-bluetooth'].title, exact: true });
  await expect(translated).toBeVisible();
  expect(await translated.evaluate(el => el.closest('[lang]').lang)).toBe('de');
  const english = page.locator('main a[href="/de/guides/ats-mini-bluetooth-setup"]').first();
  expect(await english.evaluate(el => el.closest('[lang]').lang)).toBe('en');
});

for (const [slug, { title }] of Object.entries(GUIDE_TRANSLATIONS)) {
  test(`/de/guides/${slug} is German, fits and passes axe`, async ({ page }) => {
    await page.goto(`/de/guides/${slug}`);
    const heading = page.getByRole('heading', { level: 1, name: title });
    await expect(heading).toBeVisible();
    expect(await heading.evaluate(el => el.closest('[lang]').lang)).toBe('de');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    const { violations } = await new AxeBuilder({ page }).include('main').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
    expect(violations.map(v => v.id)).toEqual([]);
  });
}

test('the in-app help anchors exist on the German page', async ({ page }) => {
  await page.goto('/de/guides/connecting-usb-bluetooth#port-will-not-open');
  await expect(page.locator('h2#port-will-not-open')).toBeInViewport();
  await expect(page.locator('h2#radio-not-in-the-list')).toHaveCount(1);
});
