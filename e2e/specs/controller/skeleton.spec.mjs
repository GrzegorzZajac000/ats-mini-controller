import { expect, test } from '../../support/test.mjs';

// The redesign's controller frame around the (still current) sections: the
// status bar, the side panels, the mobile views and More sheet, and what the
// site chrome learns from the controller.

const desktop = page => page.viewportSize().width >= 1280;
const mobile = page => page.viewportSize().width < 640;

async function connect(page) {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
}

test.describe('controller skeleton', () => {
  test('the status bar shows the live radio, and the chrome names the firmware', async ({ page }) => {
    test.skip(!desktop(page), 'desktop status bar');
    await connect(page);
    const bar = page.getByRole('region', { name: 'Radio status' });
    await expect(bar).toContainText('USB · 115200');
    await expect(bar).toContainText(/103\.90\s*MHz/);
    await expect(bar.getByText('FM', { exact: true })).toBeVisible();
    await expect(page.getByRole('banner').getByRole('button', { name: 'Device: ATS Mini, Official 2.38' })).toBeVisible();
  });

  test('not connected: the Connect card and the introduction, nothing of the radio yet', async ({ page }) => {
    await page.goto('/en');
    const intro = page.getByRole('region', { name: 'What is ATS Mini Controller?' });
    if (mobile(page)) {
      await expect(intro).toBeVisible();
      // Only Radio and More work without a radio; the rest are there, greyed out.
      const sections = page.getByRole('navigation', { name: 'Sections' });
      await expect(sections.getByRole('link', { name: 'Radio' })).toHaveAttribute('aria-current', 'page');
      for (const name of ['Tune', 'Memory', 'Stations']) {
        await expect(sections.getByRole('button', { name })).toBeDisabled();
      }
      // So do the More sheet's radio tools; the side panels still open.
      await sections.getByRole('button', { name: 'More' }).click();
      const sheet = page.getByRole('dialog', { name: 'More' });
      for (const name of ['Spectrum scanner', 'Seek station', 'Decoder', 'Gallery', 'Cockpit', 'Theme editor']) {
        await expect(sheet.getByRole('button', { name })).toBeDisabled();
      }
      for (const name of ['Propagation', 'Audio', 'Logbook', 'Terminal']) {
        await expect(sheet.getByRole('button', { name })).toBeEnabled();
      }
      await page.keyboard.press('Escape');
      // A bookmarked sheet waits for a radio: the Connect card, no sheet, no hash.
      await page.goto('/en#stations');
      await expect(page.getByRole('region', { name: 'Connect your ATS Mini' })).toBeVisible();
      await expect(page.getByRole('dialog', { name: 'Stations' })).toHaveCount(0);
      await expect(page).toHaveURL(/\/en$/);
      return;
    }
    await expect(intro).toBeVisible();
    await expect(intro.getByRole('navigation', { name: 'Learn more' }).getByRole('link')).toHaveCount(3);
    await expect(page.getByRole('complementary', { name: 'Memory and stations' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Enjoying ATS Mini Controller?' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Radio display' })).toHaveCount(0);
    if (desktop(page)) {
      // Side by side, the same height.
      const a = await page.getByRole('region', { name: 'Connect your ATS Mini' }).boundingBox();
      const b = await intro.boundingBox();
      expect(Math.abs(a.y - b.y)).toBeLessThan(1);
      expect(Math.abs(a.height - b.height)).toBeLessThan(1);
    }
  });

  test('side panels: one at a time, Escape closes and returns focus', async ({ page }) => {
    test.skip(!desktop(page), 'desktop panel toggles');
    await connect(page);
    const toggles = page.getByRole('group', { name: 'Panels' });
    // The terminal is a Radio tools item, not a toggle.
    await expect(toggles.getByRole('button', { name: 'Terminal' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Radio tools' }).click();
    await page.getByRole('button', { name: /^Terminal/ }).click();
    const terminal = page.getByRole('complementary', { name: 'Terminal' });
    await expect(terminal.getByRole('log')).toContainText('Connected to ATS Mini');

    await toggles.getByRole('button', { name: 'Logbook' }).click();
    await expect(terminal).toBeHidden();
    const logbook = page.getByRole('complementary', { name: 'Logbook' });
    await expect(logbook).toBeVisible();
    await expect(logbook).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(logbook).toBeHidden();
    await expect(toggles.getByRole('button', { name: 'Logbook' })).toBeFocused();
  });

  test('no panel fetches anything before it is opened', async ({ page, network }) => {
    // Propagation polls /api/solar only while open; an unmocked call fails
    // the test through the network guard, so loading and connecting proves it.
    await connect(page);
    await expect(page.getByRole('main')).toBeVisible();
    expect(network.unmocked).toEqual([]);
  });

  test('mobile: the Tune button opens the Tune sheet; a reload drops the radio and the sheet', async ({ page }) => {
    test.skip(!mobile(page), 'mobile sheets');
    await connect(page);
    const sections = page.getByRole('navigation', { name: 'Sections' });
    await expect(sections.getByRole('link', { name: 'Radio' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('dialog', { name: 'Tune' })).toHaveCount(0);
    await sections.getByRole('button', { name: 'Tune' }).click();
    await expect(page).toHaveURL(/#tune$/);
    await expect(page.getByRole('dialog', { name: 'Tune' })).toBeVisible();
    // A reload drops the connection: no sheet, the hash cleared, the Connect card.
    await page.reload();
    await expect(page.getByRole('region', { name: 'Connect your ATS Mini' })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Tune' })).toHaveCount(0);
    await expect(page).toHaveURL(/\/en$/);
  });

  test('mobile: More opens a sheet whose Panels tiles open the side panels as dialogs', async ({ page }) => {
    test.skip(!mobile(page), 'mobile More sheet');
    await connect(page);
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'More' }).click();
    const sheet = page.getByRole('dialog', { name: 'More' });
    await expect(sheet.getByRole('radio', { name: 'ATS Mini' })).toBeVisible();
    await sheet.getByRole('button', { name: 'Terminal' }).click();
    await expect(sheet).toBeHidden();
    const terminal = page.getByRole('dialog', { name: 'Terminal' });
    await expect(terminal).toHaveAttribute('aria-modal', 'true');
    await expect(terminal.getByRole('log')).toContainText('Connected to ATS Mini');
    await page.keyboard.press('Escape');
    await expect(terminal).toBeHidden();
  });

});
