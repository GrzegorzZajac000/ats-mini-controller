import { expect, test } from '../../support/test.mjs';

// Bypass blocks and landmarks (WCAG 2.4.1, 1.3.1), and the phone's bottom
// bar labels in every language (the longest, German, must not be cut).

const mobile = page => page.viewportSize().width < 640;

test.describe('landmarks and bypass', () => {
  for (const path of ['/en', '/en/guides']) {
    test(`the first Tab stop skips to the main content: ${path}`, async ({ page }) => {
      await page.goto(path);
      await page.keyboard.press('Tab');
      const skip = page.getByRole('link', { name: 'Skip to content' });
      await expect(skip).toBeFocused();
      await expect(skip).toBeInViewport();
      await page.keyboard.press('Enter');
      await expect(page.locator('#main-content')).toBeFocused();
      await expect(page.getByRole('main')).toHaveCount(1);
    });
  }

  test('phone: Memory and Stations are inside the main landmark', async ({ page }) => {
    test.skip(!mobile(page), 'phone views');
    await page.goto('/en');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Memory' }).click();
    const main = page.getByRole('main');
    await expect(main.getByRole('dialog', { name: 'Memory' }).getByRole('heading', { name: /Memory/ }).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Stations' }).click();
    await expect(main.getByRole('radiogroup').or(main.getByRole('tablist')).first()).toBeVisible();
  });

  test('phone: no bottom bar label is cut in any language', async ({ page }) => {
    test.skip(!mobile(page), 'phone bottom bar');
    for (const locale of ['en', 'pl', 'de', 'it']) {
      for (const view of ['', '#tune']) {
        await page.goto(`/${locale}${view}`);
        // The bottom bar: the navigation whose items open dialogs (the More
        // sheet, and on the controller the Tune / Memory / Stations sheets).
        // Not the footer nav: its "Report a problem" and "Cookie settings" buttons open dialogs too.
        const bar = page.locator('nav:not(footer *)').filter({ has: page.locator('button[aria-haspopup="dialog"]') });
        const cut = await bar.evaluate(nav => [...nav.querySelectorAll('a span:last-child, button span:last-child')]
          .filter(label => label.scrollWidth > label.clientWidth)
          .map(label => label.textContent));
        expect(await bar.locator('li').count(), `${locale}${view}`).toBe(5);
        expect(cut, `${locale}${view}`).toEqual([]);
      }
    }
  });
});
