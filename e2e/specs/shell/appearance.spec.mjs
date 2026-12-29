import { expect, test } from '../../support/test.mjs';

// Light/dark: the stored choice is on <html> before the first paint (no
// flash), System follows the OS, the choice persists and follows other tabs.

const GALLERY = '/en/dev/ui-gallery';
const canvas = page => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const DARK = 'rgb(14, 17, 16)';
const LIGHT = 'rgb(244, 246, 245)';

test.describe('appearance', () => {
  test('a stored Light choice is applied before first paint', async ({ page, storage }) => {
    await storage.seed({ 'ats-mini-appearance': 'light' });
    // Record the theme when the first piece of visible content is parsed (the
    // first body child that is not a script or hidden — Next puts a hidden
    // Suspense marker <div> first): nothing can paint earlier.
    await page.addInitScript(() => {
      new MutationObserver((_, observer) => {
        const first = [...(document.body?.children ?? [])]
          .find(el => !['SCRIPT', 'NOSCRIPT'].includes(el.tagName) && !el.hidden);
        if (first) {
          window.__themeAtBody = document.documentElement.getAttribute('data-theme');
          observer.disconnect();
        }
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto(GALLERY);
    await expect(page.getByRole('heading', { level: 1, name: 'UI gallery' })).toBeVisible();
    expect(await page.evaluate(() => window.__themeAtBody)).toBe('light');
    expect(await canvas(page)).toBe(LIGHT);
    await expect(page.locator('meta[name="theme-color"]').first()).toHaveAttribute('content', '#F4F6F5');
  });

  // Switching the language remounts the [locale] layout: React takes <html>
  // over again (dropping every attribute the inline script set) and never
  // runs a <script> it creates, so PrePaintScript re-applies them itself.
  test('the choice, the platform and a hidden sponsor card survive a language switch', async ({ page, storage }) => {
    test.skip(page.viewportSize().width < 1280, 'desktop header');
    await page.emulateMedia({ colorScheme: 'dark' });
    await storage.seed({ 'ats-mini-appearance': 'light', 'ats-mini-sponsor-card-dismissed': '1' });
    await page.goto('/en/guides');
    const html = page.locator('html');
    await expect(html).toHaveAttribute('data-theme', 'light');
    const banner = page.getByRole('banner');
    await banner.getByRole('button', { name: 'Language: English' }).click();
    await banner.getByRole('link', { name: 'Polski' }).click();
    await expect(page).toHaveURL(/\/pl\/guides$/);
    await expect(html).toHaveAttribute('lang', 'pl');
    await expect(html).toHaveAttribute('data-theme', 'light');
    await expect(html).toHaveAttribute('data-platform', /^(apple|other)$/);
    await expect(html).toHaveAttribute('data-sponsor-card', 'dismissed');
    expect(await canvas(page)).toBe(LIGHT);
  });

  test('System follows the operating system, live', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(GALLERY);
    await expect(page.getByRole('main').getByRole('radio', { name: 'System', checked: true })).toBeVisible();
    expect(await canvas(page)).toBe(LIGHT);
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(() => canvas(page)).toBe(DARK);
  });

  test('choosing Dark on a light OS persists across reloads', async ({ page, storage }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(GALLERY);
    await page.getByRole('main').getByRole('radio', { name: 'Dark' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(await canvas(page)).toBe(DARK);
    expect(await storage.dump()).toMatchObject({ 'ats-mini-appearance': 'dark' });
    await page.reload();
    await expect(page.getByRole('main').getByRole('radio', { name: 'Dark', checked: true })).toBeVisible();
    expect(await canvas(page)).toBe(DARK);
    await page.getByRole('main').getByRole('radio', { name: 'System' }).click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme');
    expect(await storage.dump()).not.toHaveProperty('ats-mini-appearance');
  });

  test('a choice made in another tab is followed', async ({ page, context }) => {
    await page.goto(GALLERY);
    const other = await context.newPage();
    await other.goto(GALLERY);
    await other.getByRole('main').getByRole('radio', { name: 'Light' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.getByRole('main').getByRole('radio', { name: 'Light', checked: true })).toBeVisible();
    await other.close();
  });
});
