import { expect, test } from '../../support/test.mjs';

// axe (WCAG 2.0–2.2 A/AA) over every primitive, in whichever theme and
// viewport the project runs (desktop-dark, desktop-light, mobile), closed and
// with each overlay open.

test.describe('UI gallery accessibility', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/en/dev/ui-gallery');
    await expect(page.getByRole('heading', { level: 1, name: 'UI gallery' })).toBeVisible();
  });

  // Scoped to <main>: the header and footer around the gallery
  // have their own spec (chrome.spec.mjs).
  test('has no axe violations', async ({ axe }) => {
    expect(await axe.scan({ include: 'main' })).toEqual([]);
  });

  for (const [button, name, role] of [
    ['Open dialog', 'Welcome to ATS Mini Controller', 'dialog'],
    ['Clear gallery…', 'Clear all screenshots?', 'alertdialog'],
    ['Open sheet', 'More', 'dialog'],
    ['Open drawer', 'Menu', 'dialog'],
  ]) {
    test(`has no axe violations with "${name}" open`, async ({ page, axe }) => {
      await page.getByRole('button', { name: button }).click();
      await expect(page.getByRole(role, { name })).toBeVisible();
      // Let the entrance transition settle: axe reads computed colours.
      await page.waitForFunction(() => document.querySelector('dialog[open]')
        .getAnimations({ subtree: true }).every(a => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity));
      expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    });
  }

  test('every interactive target is at least 24×24 CSS px (WCAG 2.5.8)', async ({ page }) => {
    const small = await page.evaluate(() => {
      // The effective target: a stretched link's ::after covers its card; a
      // switch's ::after enlarges it; an inline link in a sentence is exempt.
      const target = el => {
        const after = getComputedStyle(el, '::after');
        if (after.content !== 'none' && after.position === 'absolute') {
          let box = el.parentElement;
          while (box && getComputedStyle(box).position === 'static') box = box.parentElement;
          if (box && !['switch'].includes(el.getAttribute('role'))) return box.getBoundingClientRect();
        }
        return el.getBoundingClientRect();
      };
      const inSentence = el => el.tagName === 'A' && getComputedStyle(el).display === 'inline';
      return [...document.querySelectorAll('main button, main a, main input, main select')]
        .filter(el => el.checkVisibility() && !inSentence(el))
        .map(el => ({ el, r: target(el) }))
        .filter(({ r }) => r.width < 24 || r.height < 24)
        .map(({ el, r }) => `${el.tagName} "${el.getAttribute('aria-label') || el.textContent.trim()}" ${Math.round(r.width)}×${Math.round(r.height)}`);
    });
    expect(small).toEqual([]);
  });
});
