import { expect, test } from '../../support/test.mjs';

// What jsdom cannot show: the real modal behaviour of the Dialog primitive in
// Chromium (focus trap, inert page, top layer), on the UI gallery.

test.describe('dialog primitives', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/en/dev/ui-gallery');
  });

  test('focus moves in, Tab never reaches the page behind, Escape returns it to the opener', async ({ page }) => {
    const opener = page.getByRole('button', { name: 'Open dialog' });
    await opener.click();
    const dialog = page.getByRole('dialog', { name: 'Welcome to ATS Mini Controller' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
    // A native modal lets Tab leave for the browser's own UI (body is active
    // then) — that is not a trap (WCAG 2.1.2) — but never onto the page.
    const visited = new Set();
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Tab');
      const where = await dialog.evaluate(d => (d.contains(document.activeElement) ? document.activeElement.textContent.trim() || document.activeElement.getAttribute('aria-label') : document.activeElement === document.body ? 'browser' : 'PAGE'));
      visited.add(where);
    }
    expect(visited).not.toContain('PAGE');
    expect([...visited]).toEqual(expect.arrayContaining(['Close', 'Don’t show again', 'Get started']));
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  });

  test('the page behind is inert while it is open', async ({ page }) => {
    const opener = page.getByRole('button', { name: 'Open dialog' });
    await opener.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // Measured with the dialog open: the click scrolled the opener into view.
    const box = await opener.boundingBox();
    expect(await dialog.evaluate(d => d.matches(':modal'))).toBe(true);
    // A pointer over the page hits the dialog's backdrop, not the page.
    const hitAt = () => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button, dialog')?.textContent.trim().slice(0, 20) ?? null, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    expect(await hitAt()).not.toBe('Open dialog');
    await page.getByRole('button', { name: 'Get started' }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(hitAt).toBe('Open dialog');
  });

  test('a click on the backdrop closes it', async ({ page }) => {
    await page.getByRole('button', { name: 'Open dialog' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await page.mouse.click(10, 10);
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Open dialog' })).toBeFocused();
  });

  test('confirmation is an alertdialog with its consequence as the description', async ({ page }) => {
    await page.getByRole('button', { name: 'Clear gallery…' }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Clear all screenshots?' });
    await expect(dialog).toHaveAccessibleDescription(/cannot be undone/);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
  });

  test('sheet and drawer are modal dialogs too', async ({ page }) => {
    await page.getByRole('button', { name: 'Open sheet' }).click();
    const sheet = page.getByRole('dialog', { name: 'More' });
    await expect(sheet.getByRole('button', { name: 'Propagation' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await page.getByRole('button', { name: 'Open drawer' }).click();
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    await expect(drawer.getByRole('link', { name: 'Guides' })).toBeVisible();
    await drawer.getByRole('button', { name: 'Close' }).click();
    await expect(drawer).toBeHidden();
  });
});
