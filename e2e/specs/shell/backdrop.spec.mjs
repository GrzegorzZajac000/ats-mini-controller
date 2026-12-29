import { expect, test } from '../../support/test.mjs';

// Every popup with a backdrop closes on a click outside it,
// and the search palette's Esc cap is a close button too.
// Deliberately NOT here: the desktop/tablet side panels, which sit beside
// the page without a backdrop and are used alongside the controls.

const desktop = page => page.viewportSize().width >= 1280;
const mobile = page => page.viewportSize().width < 640;

async function connect(page) {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
}

// A point on the backdrop: the viewport's corner, outside every panel.
async function clickBackdrop(page, where = 'top-left') {
  const { width, height } = page.viewportSize();
  const at = { 'top-left': [6, 6], 'bottom-right': [width - 6, height - 6], left: [6, height / 2], right: [width - 6, height / 2] }[where];
  await page.mouse.click(...at);
}

test.describe('closing popups from outside', () => {
  test('search: a click outside and the Esc cap both close it', async ({ page }) => {
    test.skip(!desktop(page), 'the palette is full-screen below desktop');
    await page.goto('/en/guides');
    const palette = page.getByRole('dialog', { name: 'Search' });
    await page.getByRole('banner').getByRole('button', { name: /Search pages/ }).click();
    await expect(palette).toBeVisible();
    await clickBackdrop(page);
    await expect(palette).toBeHidden();
    await page.getByRole('banner').getByRole('button', { name: /Search pages/ }).click();
    await expect(palette).toBeVisible();
    await palette.getByRole('button', { name: 'Close search, Esc' }).click();
    await expect(palette).toBeHidden();
  });

  test('the controller’s dialogs', async ({ page }) => {
    test.skip(!desktop(page));
    await connect(page);
    const tools = [['Seek station', 'Seek station'], ['Spectrum scanner', 'Scanner'], ['Decoder', 'Digital decoder']];
    for (const [item, name] of tools) {
      await page.getByRole('button', { name: 'Radio tools' }).click();
      await page.getByRole('button', { name: new RegExp(`^${item}`) }).click();
      const dialog = page.getByRole('dialog', { name: new RegExp(name) });
      await expect(dialog).toBeVisible();
      await clickBackdrop(page);
      await expect(dialog, `${name} closes from its backdrop`).toBeHidden();
    }
    await page.getByRole('button', { name: /Screenshot gallery/ }).click();
    const gallery = page.getByRole('dialog', { name: 'Screenshot gallery' });
    await expect(gallery).toBeVisible();
    await clickBackdrop(page);
    await expect(gallery).toBeHidden();
  });

  test('Help: keyboard shortcuts and welcome', async ({ page }) => {
    test.skip(mobile(page) || !desktop(page));
    await page.goto('/en/guides');
    for (const [item, name] of [['Keyboard shortcuts', 'Keyboard shortcuts'], ['Getting started', 'Welcome to ATS Mini Controller']]) {
      await page.getByRole('banner').getByRole('button', { name: 'Help' }).click();
      // Exact: /guides also has "RTL-SDR: getting started · 4".
      await page.getByRole('button', { name: item, exact: true }).click();
      const dialog = page.getByRole('dialog', { name });
      await expect(dialog).toBeVisible();
      await clickBackdrop(page);
      await expect(dialog).toBeHidden();
    }
  });

  test('tablet: the menu drawer', async ({ page }) => {
    const { width } = page.viewportSize();
    test.skip(width < 640 || width >= 1280);
    await page.goto('/en/guides');
    await page.getByRole('button', { name: 'Open menu' }).click();
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    await expect(drawer).toBeVisible();
    // The drawer comes in from the right: the backdrop is on the left.
    await clickBackdrop(page, 'left');
    await expect(drawer).toBeHidden();
  });

  test('phone: the More sheet and a side panel sheet', async ({ page }) => {
    test.skip(!mobile(page));
    await connect(page);
    const more = () => page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'More' });
    await more().click();
    const sheet = page.getByRole('dialog', { name: 'More' });
    await expect(sheet).toBeVisible();
    await clickBackdrop(page);
    await expect(sheet).toBeHidden();
    await more().click();
    await sheet.getByRole('button', { name: 'Logbook' }).click();
    const panel = page.getByRole('dialog', { name: 'Logbook' });
    await expect(panel).toBeVisible();
    await clickBackdrop(page);
    await expect(panel).toBeHidden();
  });
});
