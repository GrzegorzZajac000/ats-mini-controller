import { expect, test } from '../../support/test.mjs';

// The redesign's site chrome at each breakpoint (desktop mega menus, tablet
// drawer, mobile top bar), on a content page.

const width = page => page.viewportSize().width;
const header = page => page.getByRole('banner');

test.describe('header', () => {
  test('desktop: Tools and Learn are keyboard disclosures of plain links', async ({ page }) => {
    test.skip(width(page) < 1280, 'desktop layout');
    await page.goto('/en/guides');
    const nav = header(page).getByRole('navigation', { name: 'Main' });
    const tools = nav.getByRole('button', { name: 'Tools' });
    await tools.focus();
    await page.keyboard.press('Enter');
    await expect(tools).toHaveAttribute('aria-expanded', 'true');
    const firmware = header(page).getByRole('link', { name: /Firmware installer/ });
    await expect(firmware).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(firmware).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(tools).toHaveAttribute('aria-expanded', 'false');
    await expect(tools).toBeFocused();
    await expect(firmware).toBeHidden();
  });

  test('desktop: one menu at a time; a click elsewhere closes it', async ({ page }) => {
    test.skip(width(page) < 1280, 'desktop layout');
    await page.goto('/en/guides');
    const nav = header(page).getByRole('navigation', { name: 'Main' });
    await nav.getByRole('button', { name: 'Tools' }).click();
    await nav.getByRole('button', { name: 'Learn' }).click();
    await expect(nav.getByRole('button', { name: 'Tools' })).toHaveAttribute('aria-expanded', 'false');
    await expect(nav.getByRole('button', { name: 'Learn' })).toHaveAttribute('aria-expanded', 'true');
    // Below the open panel, on the page.
    await page.mouse.click(20, 800);
    await expect(nav.getByRole('button', { name: 'Learn' })).toHaveAttribute('aria-expanded', 'false');
  });

  test('desktop: a menu link navigates and marks the page current', async ({ page }) => {
    test.skip(width(page) < 1280, 'desktop layout');
    await page.goto('/en/guides');
    await header(page).getByRole('button', { name: 'Learn' }).click();
    await header(page).getByRole('link', { name: /^Resources/ }).click();
    await expect(page).toHaveURL(/\/en\/resources$/);
    await header(page).getByRole('button', { name: 'Learn' }).click();
    await expect(header(page).getByRole('link', { name: /^Resources/ })).toHaveAttribute('aria-current', 'page');
  });

  test('desktop: switching the language keeps the page', async ({ page }) => {
    test.skip(width(page) < 1280, 'desktop layout');
    await page.goto('/en/guides');
    await header(page).getByRole('button', { name: 'Language: English' }).click();
    await header(page).getByRole('link', { name: 'Polski' }).click();
    await expect(page).toHaveURL(/\/pl\/guides$/);
    await expect(page.locator('html')).toHaveAttribute('lang', 'pl');
    await expect(header(page).getByRole('navigation', { name: 'Główna' })).toBeVisible();
  });

  test('desktop: the device switcher chooses between ATS Mini and RTL-SDR, and keeps the choice', async ({ page, storage }) => {
    test.skip(width(page) < 1280, 'desktop layout');
    await page.goto('/en/guides');
    await header(page).getByRole('button', { name: /^Device: ATS Mini/ }).click();
    // The header's: /guides has a device filter of its own.
    const group = header(page).getByRole('radiogroup', { name: 'Device' });
    // Exact names: /guides has a device filter of its own ("ATS Mini 28").
    const ats = group.getByRole('radio', { name: 'ATS Mini', exact: true });
    const rtl = group.getByRole('radio', { name: 'RTL-SDR Experimental', exact: true });
    await expect(ats).toBeChecked();
    await expect(rtl).not.toBeChecked();
    await expect(rtl).toBeEnabled();
    // Arrows move between the options, Space chooses; the menu closes and
    // focus goes back to the trigger, which now names the new family.
    await ats.focus();
    await page.keyboard.press('ArrowDown');
    await expect(rtl).toBeFocused();
    await page.keyboard.press('Space');
    await expect(group).toBeHidden();
    const sdrTrigger = header(page).getByRole('button', { name: /^Device: RTL-SDR/ });
    await expect(sdrTrigger).toBeFocused();
    expect((await storage.dump())['ats-mini-device-family']).toBe('rtlsdr');
    await sdrTrigger.click();
    await expect(rtl).toBeChecked();
    await expect(ats).not.toBeChecked();
    // And back: a click works as well as the keyboard.
    await ats.click();
    await expect(group).toBeHidden();
    await expect(header(page).getByRole('button', { name: /^Device: ATS Mini/ })).toBeVisible();
    expect((await storage.dump())['ats-mini-device-family']).toBe('ats');
  });

  test('the Sponsor button follows the geo probe', async ({ page, api }) => {
    test.skip(width(page) < 640, 'no Sponsor button in the mobile top bar');
    await page.goto('/en/guides');
    await expect(header(page).getByRole('link', { name: 'Sponsor' })).toBeVisible();
    await api.sponsorsAccess(403);
    await page.reload();
    await expect(header(page).getByRole('button', { name: 'Help' }).or(header(page).getByRole('button', { name: 'Open menu' }))).toBeVisible();
    await expect(header(page).getByRole('link', { name: 'Sponsor' })).toHaveCount(0);
  });

  test('tablet: the menu drawer lists every section and closes on navigation', async ({ page }) => {
    test.skip(width(page) < 640 || width(page) >= 1280, 'tablet layout');
    await page.goto('/en/guides');
    await expect(header(page).getByRole('navigation', { name: 'Main' })).toBeHidden();
    const opener = header(page).getByRole('button', { name: 'Open menu' });
    await opener.click();
    const drawer = page.getByRole('dialog', { name: 'Menu' });
    await expect(drawer.getByRole('link', { name: 'Guides' })).toHaveAttribute('aria-current', 'page');
    // The accordions really close (a panel class that sets display once
    // kept them open with aria-expanded="false").
    const tools = drawer.getByRole('button', { name: 'Tools' });
    await tools.click();
    await expect(tools).toHaveAttribute('aria-expanded', 'false');
    await expect(drawer.getByRole('link', { name: 'Firmware installer' })).toBeHidden();
    await tools.click();
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(opener).toBeFocused();
    await opener.click();
    await drawer.getByRole('link', { name: 'Firmware installer' }).click();
    await expect(page).toHaveURL(/\/en\/firmware$/);
    await expect(drawer).toBeHidden();
  });

  test('mobile: a compact top bar; sections live in the bottom bar', async ({ page }) => {
    test.skip(width(page) >= 640, 'mobile layout');
    await page.goto('/en/guides');
    await expect(header(page).getByRole('link', { name: 'ATS Mini Controller home' })).toBeVisible();
    await expect(header(page).getByRole('button', { name: /^Device: ATS Mini/ })).toBeVisible();
    await expect(header(page).getByRole('navigation', { name: 'Main' })).toBeHidden();
    await expect(header(page).getByRole('button', { name: 'Open menu' })).toBeHidden();
    // No Help button: everything it offers is in the More sheet already.
    await expect(header(page).getByRole('button', { name: 'Help' })).toBeHidden();
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'More' }).click();
    const more = page.getByRole('dialog', { name: 'More' });
    await expect(more.getByRole('button', { name: 'Getting started' })).toBeVisible();
    await expect(more.getByRole('button', { name: 'Keyboard shortcuts' })).toBeVisible();
    await expect(more.getByRole('link', { name: 'Guides' })).toBeVisible();
    await expect(more.getByRole('link', { name: 'About & FAQ' })).toBeVisible();
  });
});

test.describe('footer', () => {
  test('lists the site by section, with sponsor links only where available', async ({ page, api }) => {
    await page.goto('/en/guides');
    const footer = page.getByRole('contentinfo');
    const nav = footer.getByRole('navigation', { name: 'Site' });
    for (const name of ['Radio', 'Firmware installer', 'Guides', 'Privacy policy', 'Terms of service']) {
      await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
    }
    await expect(nav.getByRole('link', { name: 'Sponsors' })).toBeVisible();
    await expect(footer.getByRole('region', { name: 'Support this project' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'ATS Mini firmware (opens in a new tab)' })).toHaveAttribute('target', '_blank');
    await api.sponsorsAccess(403);
    await page.reload();
    await expect(nav.getByRole('link', { name: 'Radio' })).toBeVisible();
    await expect(footer.getByRole('region', { name: 'Support this project' })).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'Sponsors' })).toHaveCount(0);
  });

  test('its appearance control switches the theme', async ({ page }) => {
    await page.goto('/en/guides');
    const footer = page.getByRole('contentinfo');
    await footer.getByRole('radio', { name: 'Light' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });
  test('desktop: no Controller item in the header; the brand link goes to the controller', async ({ page }) => {
    test.skip(width(page) < 1280, 'desktop layout');
    await page.goto('/en/guides');
    const nav = header(page).getByRole('navigation', { name: 'Main' });
    await expect(nav.getByRole('link', { name: 'Gear' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Controller', exact: true })).toHaveCount(0);
    await expect(nav.getByRole('listitem')).toHaveCount(3);
    // The skip link is still the first stop.
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    // Shown while focused, the skip link sits over the brand: leave it first.
    await page.evaluate(() => document.activeElement?.blur());
    await header(page).getByRole('link', { name: 'ATS Mini Controller home' }).click();
    await expect(page).toHaveURL(/\/en$/);
  });

  test('desktop: the RTL-SDR option is named "Experimental"; with RTL-SDR the Tools menu has no firmware installer, the URL still works', async ({ page, storage }) => {
    test.skip(width(page) < 1280, 'desktop layout');
    await page.goto('/en/guides');
    const nav = header(page).getByRole('navigation', { name: 'Main' });
    await nav.getByRole('button', { name: 'Tools' }).click();
    await expect(header(page).getByRole('link', { name: /Firmware installer/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await header(page).getByRole('button', { name: /^Device: ATS Mini/ }).click();
    const rtl = header(page).getByRole('radiogroup', { name: 'Device' }).getByRole('radio', { name: 'RTL-SDR Experimental', exact: true });
    await expect(rtl).toBeVisible();
    await rtl.click();
    expect((await storage.dump())['ats-mini-device-family']).toBe('rtlsdr');
    await nav.getByRole('button', { name: 'Tools' }).click();
    await expect(header(page).getByRole('link', { name: /Firmware installer/ })).toHaveCount(0);
    await expect(header(page).getByRole('link', { name: /On air now/ })).toBeVisible();
    await expect(header(page).getByText('Scanner, decoders and the logbook are on the Controller page.')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.goto('/en/firmware');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });
});
