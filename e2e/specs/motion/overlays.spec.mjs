import { expect, test } from '../../support/test.mjs';

// The Motion page's rule: overlays travel and fade; with reduced motion the
// state still changes and fades, but nothing travels. Read from the running
// CSS transitions (document.getAnimations), not from the stylesheet.

async function openAndSample(page, button, dialogName) {
  await page.getByRole('button', { name: button }).click();
  const dialog = page.getByRole('dialog', { name: dialogName });
  await expect(dialog).toBeVisible();
  return dialog.evaluate(d => d.getAnimations().map(a => a.transitionProperty).filter(Boolean).sort());
}

test.describe('overlay motion', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/en/dev/ui-gallery');
  });

  test('dialog: fades, and travels unless motion is reduced', async ({ page }, testInfo) => {
    const reduced = testInfo.project.use.reducedMotion === 'reduce';
    const running = await openAndSample(page, 'Open dialog', 'Welcome to ATS Mini Controller');
    expect(running).toContain('opacity');
    if (reduced) expect(running).not.toContain('transform');
    else expect(running).toContain('transform');
  });

  test('sheet: slides up unless motion is reduced', async ({ page }, testInfo) => {
    const reduced = testInfo.project.use.reducedMotion === 'reduce';
    const running = await openAndSample(page, 'Open sheet', 'More');
    expect(running).toContain('opacity');
    expect(running.includes('transform')).toBe(!reduced);
  });

  test('focus ring is never animated, on any primitive', async ({ page }) => {
    // Tab into the gallery (past the current UI's header), then across it.
    const inMain = () => page.evaluate(() => !!document.activeElement.closest('main'));
    for (let i = 0; i < 40 && !(await inMain()); i++) await page.keyboard.press('Tab');
    const seen = [];
    for (let i = 0; i < 25; i++) {
      seen.push(await page.evaluate(() => ({
        name: document.activeElement.getAttribute('aria-label') || document.activeElement.textContent.trim().slice(0, 24),
        // ≥ 1 ms: the reduced-motion kill-switch turns every change into a
        // 0.01 ms transition (kept so transitionend still fires) — instant.
        outline: document.activeElement.getAnimations()
          .filter(a => /outline/.test(a.transitionProperty) && a.effect.getTiming().duration >= 1)
          .map(a => a.transitionProperty),
      })));
      await page.keyboard.press('Tab');
    }
    expect(seen.filter(s => s.outline.length)).toEqual([]);
    expect(seen.length).toBe(25);
  });
});
