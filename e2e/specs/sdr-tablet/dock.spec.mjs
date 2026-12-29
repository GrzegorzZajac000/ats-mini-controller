import { expect, test } from '../../support/test.mjs';
import { dockShape, openDock, pair } from '../../support/sdr.mjs';

// The SDR dock on a tablet: the 56 px rail beside a guide; the panel
// opens over the page, non-modal, and closes on Escape (focus back on the
// rail's toggle), an outside press and focus leaving it (WCAG 2.4.11).

async function guideWithDock(page, rtlsdr) {
  await page.goto('/en');
  await pair(page, { rtlsdr });
  return openDock(page);
}

test.describe('RTL-SDR dock on a tablet', () => {
  test('the rail, its 48 px targets, and the overlay\'s three ways out', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(60_000);
    const dock = await guideWithDock(page, rtlsdr);
    expect(await dockShape(page)).toBe('rail');
    const rail = dock.getByTestId('sdr-dock-rail');
    for (const control of await rail.locator('button, a').all()) {
      const box = await control.boundingBox();
      expect(Math.round(box.width), await control.getAttribute('aria-label')).toBeGreaterThanOrEqual(48);
      expect(Math.round(box.height), await control.getAttribute('aria-label')).toBeGreaterThanOrEqual(48);
    }
    const toggle = dock.getByRole('button', { name: 'Receiver panel' });
    const panel = dock.getByTestId('sdr-dock-panel');

    // Escape.
    await toggle.click();
    await expect(panel).toBeVisible();
    await expect(dock.getByRole('heading', { level: 2, name: 'Receiver' })).toBeFocused();
    await panel.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished)));
    expect(await axe.scan({ include: '#radio-dock' })).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(toggle).toBeFocused();

    // An outside tap.
    await toggle.click();
    await expect(panel).toBeVisible();
    const heading = page.getByRole('heading', { level: 1 });
    const box = await heading.boundingBox();
    await page.touchscreen.tap(Math.min(box.x + box.width - 4, page.viewportSize().width - 8), box.y + box.height / 2);
    await expect(panel).toBeHidden();
    await expect.poll(() => page.evaluate(() => document.activeElement !== document.body)).toBe(true);

    // Tab past its end.
    await toggle.click();
    await expect(panel).toBeVisible();
    await panel.getByRole('link', { name: 'Open the receiver' }).focus();
    await page.keyboard.press('Tab');
    await expect(panel).toBeHidden();
    await expect.poll(() => page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  });

  // The overlay ends at the window's bottom edge (it was 64 px taller than
  // the window: the panel's height: 100% beat top + bottom), so its footer
  // link is on screen when focused, at every tablet size.
  for (const [width, height] of [[834, 1194], [1024, 768], [1024, 600]]) {
    test(`the overlay fits the window at ${width} x ${height}`, async ({ page, rtlsdr }) => {
      test.setTimeout(60_000);
      const dock = await guideWithDock(page, rtlsdr);
      await page.setViewportSize({ width, height });
      await dock.getByRole('button', { name: 'Receiver panel' }).click();
      const panel = dock.getByTestId('sdr-dock-panel');
      await expect(panel).toBeVisible();
      const link = panel.getByRole('link', { name: 'Open the receiver' });
      await link.focus();
      const [panelBox, linkBox] = await Promise.all([panel.boundingBox(), link.boundingBox()]);
      expect(Math.round(panelBox.y + panelBox.height), 'the overlay runs past the window').toBeLessThanOrEqual(height);
      expect(Math.round(linkBox.y + linkBox.height), 'the focused footer link is off screen').toBeLessThanOrEqual(height);
    });
  }
});

// The ATS twin (RadioDock.module.scss) had the same overlay rule.
test.describe('ATS radio dock on a tablet', () => {
  for (const [width, height] of [[834, 1194], [1024, 768], [1024, 600]]) {
    test(`the overlay fits the window at ${width} x ${height}`, async ({ page, radio }) => {
      void radio;
      await page.goto('/en');
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
      await page.getByRole('contentinfo').getByRole('link', { name: 'Guides', exact: true }).click();
      await expect(page).toHaveURL(/\/en\/guides$/);
      await page.setViewportSize({ width, height });
      const aside = page.getByRole('complementary', { name: 'Radio' });
      await aside.getByRole('button', { name: 'Radio panel', expanded: false }).click();
      const link = aside.getByRole('link', { name: 'Open controller' }).last();
      await link.focus();
      const box = await link.boundingBox();
      expect(Math.round(box.y + box.height), 'the focused footer link is off screen').toBeLessThanOrEqual(height);
    });
  }
});
