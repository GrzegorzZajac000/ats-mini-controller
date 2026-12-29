import { expect, test } from '../../support/test.mjs';

// axe over the header and footer (the page bodies between them
// have their own specs), closed and open.

test.describe('site chrome accessibility', () => {
  test('header and footer have no axe violations', async ({ page, axe }) => {
    await page.goto('/en/guides');
    await expect(page.getByRole('contentinfo').getByRole('region', { name: 'Support this project' })).toBeVisible();
    expect(await axe.scan({ include: ['header', 'footer'] })).toEqual([]);
  });

  test('with a mega menu, the device switcher and the language list open', async ({ page, axe }) => {
    test.skip(page.viewportSize().width < 1280, 'desktop menus');
    await page.goto('/en/guides');
    const banner = page.getByRole('banner');
    for (const [trigger, check] of [
      [banner.getByRole('button', { name: 'Learn' }), banner.getByRole('link', { name: /^Guides/ })],
      [banner.getByRole('button', { name: /^Device: ATS Mini/ }), banner.getByRole('radiogroup', { name: 'Device' })],
      [banner.getByRole('button', { name: 'Language: English' }), banner.getByRole('link', { name: 'Polski' })],
    ]) {
      await trigger.click();
      await expect(check).toBeVisible();
      await page.waitForFunction(() => document.getAnimations().filter(a => a.effect?.target?.closest?.('header')).every(a => a.playState !== 'running'));
      expect(await axe.scan({ include: 'header' })).toEqual([]);
      await page.keyboard.press('Escape');
    }
  });
});
