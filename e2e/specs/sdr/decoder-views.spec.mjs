// App code (not a port).
// The decoder views in the UI gallery
// (fixture data; the e2e build serves the gallery): axe clean, no sideways
// scroll at 320 px in four locales, the keyboard through the list, the
// table and the map's controls, focus never on <body>.
import { expect, test } from '../../support/test.mjs';
import { LOCALES, animationsDone, fitProblems } from '../../support/uxSweep.mjs';

const ROOT = '[data-testid="decoder-views-gallery"]';

async function openGallery(page, locale = 'en') {
  await page.goto(`/${locale}/dev/ui-gallery`);
  await expect(page.locator(ROOT)).toBeVisible();
  // The lazy map: its group appears once the renderer chunk is in.
  // The map carries aria-label; the picture frame (also a focusable group) is aria-labelledby.
  await expect(page.locator(`${ROOT} [role="group"][tabindex="0"][aria-label]`)).toBeVisible();
}

const onBody = page => page.evaluate(() => document.activeElement === document.body || document.activeElement === null);

test.describe('decoder views (UI gallery)', () => {
  test('axe finds nothing in the decoder views, the export menu open too', async ({ page, axe }) => {
    await openGallery(page);
    expect(await axe.scan({ include: ROOT })).toEqual([]);
    await page.locator(ROOT).getByRole('button', { name: 'Export' }).click();
    await expect(page.locator(ROOT).getByRole('button', { name: /^CSV/ })).toBeVisible();
    // The menu fades in: axe reads computed colours, so let it settle.
    await animationsDone(page);
    expect(await axe.scan({ include: ROOT })).toEqual([]);
  });

  for (const locale of LOCALES) {
    test(`no sideways scroll at 320 px (${locale})`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 720 });
      await openGallery(page, locale);
      expect(await fitProblems(page, ROOT)).toEqual([]);
    });
  }

  test('the keyboard reaches every row, sort and map control; focus never on <body>', async ({ page }) => {
    await openGallery(page);
    const root = page.locator(ROOT);
    // The list: one tab stop, arrows and End move, the row stays focused.
    const list = root.getByRole('grid').first();
    const first = list.locator('[role="row"][tabindex="0"]');
    await first.focus();
    // Newest first: the gallery's last row is the encrypted one.
    await expect(first).toContainText('encrypted');
    await page.keyboard.press('ArrowDown');
    await expect(page.locator(':focus')).toContainText('Message 600');
    await page.keyboard.press('End');
    await expect(page.locator(':focus')).toHaveAttribute('aria-rowindex', '501');
    await page.keyboard.press('Home');
    expect(await onBody(page)).toBe(false);
    // Tab leaves the list in one press (one tab stop).
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus')).not.toHaveAttribute('role', 'row');

    // The table: Enter on a header button sorts it.
    const table = root.getByRole('table').first();
    const count = table.getByRole('columnheader', { name: /Count/ });
    await count.getByRole('button').focus();
    await page.keyboard.press('Enter');
    await expect(count).toHaveAttribute('aria-sort', 'ascending');
    await page.keyboard.press('Enter');
    await expect(count).toHaveAttribute('aria-sort', 'descending');

    // The map: the focused group pans and zooms by key; the buttons work.
    // By name: the picture frame is a focusable group too (its scroll region).
    const map = root.locator('[role="group"][tabindex="0"][aria-label]');
    await map.focus();
    for (const key of ['ArrowRight', 'ArrowUp', '+', '-', '0']) {
      await page.keyboard.press(key);
      expect(await onBody(page), key).toBe(false);
    }
    await expect(map).toBeFocused();
    for (const name of ['Zoom in', 'Zoom out', 'Reset the view']) {
      const button = root.getByRole('button', { name, exact: true });
      await button.focus();
      await page.keyboard.press('Enter');
      await expect(button).toBeFocused();
    }

    // The locator form: a bad entry stays with its reason, a good one moves
    // focus to "Change locator", never <body>.
    const field = root.getByRole('textbox', { name: 'Locator' });
    await field.fill('nonsense');
    await field.press('Enter');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await field.fill('KO02me');
    await field.press('Enter');
    await expect(root.getByRole('button', { name: 'Change locator' })).toBeFocused();
    await expect(root.getByText('Receiver locator: KO02me')).toBeVisible();
    await expect(root.getByText(/^5 positions, nearest/)).toBeVisible();
  });

  test('the map is never the only way: its table twin lists every position', async ({ page }) => {
    await openGallery(page);
    const twin = page.locator(ROOT).getByRole('table', { name: 'Positions on the map' });
    await expect(twin.locator('tbody tr')).toHaveCount(5);
  });
});
