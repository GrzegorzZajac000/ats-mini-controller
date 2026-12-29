import { expect, test } from '../../support/test.mjs';

// The radio dock: with a radio connected,
// content pages get a compact radio panel at the start edge — docked on
// desktop, a rail with an overlay on tablets, a mini bar with a sheet on
// phones. The session outlives the page (DeviceSession), so the dock is
// reached by a client-side navigation from the controller.

const width = page => page.viewportSize().width;
const desktop = page => width(page) >= 1280;
const phone = page => width(page) < 640;

async function connectAndOpenGuides(page) {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
  if (phone(page)) {
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'More' }).click();
    await page.getByRole('dialog', { name: 'More' }).getByRole('link', { name: 'Guides' }).click();
  } else {
    await page.getByRole('contentinfo').getByRole('link', { name: 'Guides', exact: true }).click();
  }
  await expect(page).toHaveURL(/\/en\/guides$/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

const dock = page => page.getByRole('complementary', { name: 'Radio' });
// Before an axe scan: mid-fade, text is measured against a half-transparent
// panel.
const settled = locator => locator.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished)));

test.describe('radio dock', () => {
  test('desktop: docked and open, it tunes; folded to the rail, it still sets the volume', async ({ page, radio, axe }) => {
    test.skip(!desktop(page), 'desktop dock');
    await connectAndOpenGuides(page);
    const aside = dock(page);
    await expect(aside.getByRole('region', { name: 'Now playing' })).toContainText('103.90');
    await settled(aside);
    expect(await axe.scan({ include: '#radio-dock' })).toEqual([]);
    await expect(page.locator('html')).toHaveAttribute('data-radio-dock', 'docked');
    // Beside the page, at the start edge: the page's main starts after it.
    const [dockBox, mainBox] = await Promise.all([aside.boundingBox(), page.getByRole('main').boundingBox()]);
    expect(dockBox.x).toBe(0);
    expect(mainBox.x).toBeGreaterThanOrEqual(dockBox.width);

    await aside.getByRole('radio', { name: 'kHz' }).click();
    await aside.getByRole('textbox', { name: 'Frequency' }).fill('9580');
    await aside.getByRole('textbox', { name: 'Frequency' }).press('Enter');
    // FM → 9580 kHz AM: nine Next band presses 350 ms apart, then three equal
    // frames at 2 Hz before F goes out: 4.2–4.8 s even on an idle machine
    // (measured), and the poll checks once a second by then, so the 5 s
    // default failed under load (as in search.spec).
    await radio.expectWritten('F9580000\r', { timeout: 15000 });
    await expect(aside.getByRole('region', { name: 'Now playing' })).toContainText(/9\s580\.000/);

    await aside.getByRole('button', { name: 'Radio panel', expanded: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-radio-dock', 'rail');
    expect(await page.evaluate(() => localStorage.getItem('ats-mini-radio-dock'))).toBe('collapsed');
    await expect(aside.getByRole('button', { name: 'Radio panel', expanded: false })).toBeFocused();
    const before = (await radio.snapshot()).volume;
    await aside.getByRole('button', { name: 'Volume up' }).click();
    await expect.poll(async () => (await radio.snapshot()).volume).toBe(before + 1);

    // Not on the firmware installer (it takes the port over) nor on the
    // controller (the full version).
    await page.getByRole('contentinfo').getByRole('link', { name: 'Firmware installer' }).click();
    await expect(page).toHaveURL(/\/en\/firmware$/);
    await expect(dock(page)).toHaveCount(0);
    await expect(page.locator('html')).not.toHaveAttribute('data-radio-dock');
  });

  test('desktop: the skip links reach the page and the dock', async ({ page }) => {
    test.skip(!desktop(page), 'desktop dock');
    await connectAndOpenGuides(page);
    // The dock's code loads on demand on the first content page after
    // connecting, and its skip link appears with it.
    await expect(dock(page)).toBeVisible();
    // After a client-side navigation the Tab starting point is wherever
    // focus was, so start from the first skip link itself.
    await page.getByRole('link', { name: 'Skip to content' }).focus();
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to radio controls' });
    await expect(skip).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dock(page)).toBeFocused();
  });

  test('tablet: a rail; the panel opens over the page and Escape closes it; the menu comes from the right', async ({ page, axe }) => {
    test.skip(desktop(page) || phone(page), 'tablet dock');
    await connectAndOpenGuides(page);
    const aside = dock(page);
    await expect(page.locator('html')).toHaveAttribute('data-radio-dock', 'rail');
    const expand = aside.getByRole('button', { name: 'Radio panel', expanded: false });
    await expand.click();
    await expect(aside.getByRole('heading', { level: 2, name: 'Radio' })).toBeFocused();
    await expect(aside.getByRole('textbox', { name: 'Frequency' })).toBeVisible();
    await settled(aside);
    expect(await axe.scan({ include: '#radio-dock' })).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(aside.getByRole('heading', { name: 'Radio' })).toHaveCount(0);
    await expect(expand).toBeFocused();

    // The navigation drawer now travels in from the end edge, where its
    // button is, leaving the start edge to the dock.
    await page.getByRole('button', { name: 'Open menu' }).click();
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    await expect(drawer).toBeVisible();
    await expect.poll(async () => {
      const box = await drawer.boundingBox();
      return Math.round(box.x + box.width);
    }).toBe(width(page));
  });

  test('phone: a mini bar above the sections bar; the panel is a sheet', async ({ page, radio, axe }) => {
    test.skip(!phone(page), 'phone dock');
    await connectAndOpenGuides(page);
    const bar = page.getByRole('region', { name: 'Radio' });
    await expect(bar).toContainText('103.90');
    await expect(page.locator('html')).toHaveAttribute('data-radio-dock', 'bar');
    const [barBox, navBox] = await Promise.all([bar.boundingBox(), page.getByRole('navigation', { name: 'Sections' }).boundingBox()]);
    expect(Math.round(barBox.y + barBox.height)).toBeLessThanOrEqual(Math.round(navBox.y) + 1);

    await bar.getByRole('button', { name: /Open the radio panel/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Radio' });
    await expect(sheet).toBeVisible();
    await settled(sheet);
    expect(await axe.scan({ include: ['#radio-dock', 'dialog[open]'] })).toEqual([]);
    await sheet.getByRole('button', { name: 'Next band', exact: true }).click();
    await radio.expectWritten('B');
    await sheet.getByRole('button', { name: 'Close' }).click();
    await expect(sheet).toBeHidden();
  });

  test('the radio goes away: the dock says so and leads back to the controller', async ({ page, radio }) => {
    test.skip(!desktop(page), 'one layout is enough');
    await connectAndOpenGuides(page);
    await radio.unplug();
    const alert = dock(page).getByRole('alert');
    await expect(alert).toContainText('Radio disconnected');
    await expect(dock(page).getByRole('region', { name: 'Now playing' })).toContainText('Last known');
    await expect(dock(page).getByRole('region', { name: 'Now playing' })).toContainText('103.90');
    await alert.getByRole('link', { name: 'Reconnect on the controller' }).click();
    await expect(page).toHaveURL(/\/en$/);
    await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
    await expect(dock(page)).toHaveCount(0);
  });
});
