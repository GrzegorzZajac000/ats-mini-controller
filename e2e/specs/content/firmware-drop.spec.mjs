import { expect, test } from '../../support/test.mjs';

// A phone gets a notice instead of the installer (firmware-handheld.spec.mjs).
test.beforeEach(({ isMobile }) => { test.skip(isMobile, 'the installer is for computers'); });

// A file dropped outside the installer's drop zone must not reach the
// browser's default (it opens the file in the tab and the installer
// unloads). The zone itself still reads what is dropped on it.

// Dispatches a cancelable drop carrying one file on `selector` and reports
// whether anything cancelled it.
async function dropFile(page, selector) {
  return page.evaluate(sel => {
    const target = sel === 'body' ? document.body : document.querySelector(sel);
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([1, 2, 3, 4])], 'not-firmware.zip', { type: 'application/zip' }));
    const event = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }, selector);
}

test.describe('firmware installer drop guard', () => {
  test('a drop outside the zone is cancelled and the page stays; a drop on the zone loads the file', async ({ page }) => {
    await page.goto('/en/firmware');
    await expect(page.locator('#fw-file')).toBeAttached();
    const url = page.url();

    expect(await dropFile(page, 'body')).toBe(true);
    expect(page.url()).toBe(url);
    await expect(page.locator('#fw-file')).toBeAttached();

    // dragover is cancelled too: without it the drop is never allowed to land
    // on the page's own handlers and the browser navigates.
    const over = await page.evaluate(() => {
      const event = new DragEvent('dragover', { bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(over).toBe(true);

    // The zone still reads the file: an invalid archive gets the wizard's own error.
    await dropFile(page, '#fw-file');
    await expect(page.getByText('This file is not a ZIP archive')).toBeVisible();
    expect(page.url()).toBe(url);
  });

  test('leaving the installer by an in-app link removes the guard', async ({ page }) => {
    await page.goto('/en/firmware');
    await expect(page.locator('#fw-file')).toBeAttached();
    expect(await dropFile(page, 'body')).toBe(true);
    // A client-side navigation keeps the document: the marker proves it, so
    // the guard's removal is the unmount's, not a new page's.
    await page.evaluate(() => { window.__sameDoc = 1; });
    await page.getByRole('contentinfo').locator('a[href="/en/about"]').first().click();
    await page.waitForURL(url => url.pathname === '/en/about');
    expect(await page.evaluate(() => window.__sameDoc)).toBe(1);
    expect(await dropFile(page, 'body')).toBe(false);
  });
});
