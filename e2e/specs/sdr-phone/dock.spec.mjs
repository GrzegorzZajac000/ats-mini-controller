import { expect, test } from '../../support/test.mjs';
import { dockShape, openDock, pair, switchLocale } from '../../support/sdr.mjs';
import { message, toGuides } from '../../support/uxSweep.mjs';

// The SDR dock on a phone: a 64 px mini bar above the
// BottomBar and the panel as a sheet, which stays open while you tune in it.

async function guideWithDock(page, rtlsdr) {
  await page.goto('/en');
  await pair(page, { rtlsdr });
  return openDock(page);
}

test.describe('RTL-SDR dock on a phone', () => {
  test('the bar sits above the BottomBar; the sheet opens, tunes, sets the volume and closes', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(60_000);
    const bar = await guideWithDock(page, rtlsdr);
    expect(await dockShape(page)).toBe('bar');
    const nav = page.getByRole('navigation', { name: 'Sections' });
    const [barBox, navBox] = await Promise.all([bar.boundingBox(), nav.boundingBox()]);
    expect(Math.round(barBox.y + barBox.height)).toBeLessThanOrEqual(Math.round(navBox.y) + 1);
    // The page's last content scrolls clear of the bar and the BottomBar.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const footerBox = await page.getByRole('contentinfo').boundingBox();
    expect(Math.round(footerBox.y + footerBox.height), 'the page end is hidden under the dock bar').toBeLessThanOrEqual(Math.round(barBox.y) + 1);

    const open = bar.getByRole('button', { name: /^Open the receiver panel: \d+\.\d{3} MHz/ });
    await open.click();
    const sheet = page.getByRole('dialog', { name: 'Receiver' });
    await expect(sheet).toBeVisible();
    await sheet.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished)));
    expect(await axe.scan({ include: ['#radio-dock', 'dialog[open]'] })).toEqual([]);

    const spin = sheet.getByRole('spinbutton', { name: 'VFO A frequency' });
    await spin.focus();
    await page.keyboard.type('145.625M');
    await page.keyboard.press('Enter');
    await expect(spin).toHaveAttribute('aria-valuenow', '145625000');
    // Still open: the stick retunes at once.
    await expect(sheet).toBeVisible();
    const volume = sheet.getByRole('slider', { name: 'Master volume' });
    await volume.focus();
    await page.keyboard.press('Home');
    await expect(volume).toHaveValue('0');
    await expect(bar.getByRole('button', { name: 'Mute the receiver' })).toHaveAttribute('aria-pressed', 'true');

    await sheet.getByRole('button', { name: 'Close' }).click();
    await expect(sheet).toBeHidden();
    await expect(open).toBeFocused();
    await expect(bar.getByRole('button', { name: /145\.625 MHz/ })).toBeVisible();

    // Back closes the sheet and stays on the guide.
    await open.click();
    await expect(sheet).toBeVisible();
    await page.goBack();
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(/\/guides$/);
  });

  for (const [locale, label] of [['en', null], ['pl', 'Polski'], ['de', 'Deutsch'], ['it', 'Italiano']]) {
    test(`fits 320, 360 and 390 px in ${locale}`, async ({ page, rtlsdr }) => {
      test.setTimeout(90_000);
      await page.goto('/en');
      await pair(page, { rtlsdr });
      // The switch is in the desktop header: switch there, take the footer's
      // Guides link (a client-side trip, the session survives), then narrow.
      if (label) await switchLocale(page, { label, path: `/${locale}` });
      else await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole('contentinfo').locator(`a[href="/${locale}/guides"]`).first().click();
      await expect(page).toHaveURL(new RegExp(`/${locale}/guides$`));
      await expect(page.getByTestId('sdr-dock')).toBeVisible({ timeout: 15_000 });
      for (const width of [390, 360, 320]) {
        await page.setViewportSize({ width, height: 800 });
        const dock = page.getByTestId('sdr-dock');
        await expect(dock).toHaveAttribute('data-sdr-dock-shape', 'bar');
        const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(sideways, `${locale} ${width}: the page scrolls sideways`).toBeLessThanOrEqual(0);
        const box = await dock.boundingBox();
        expect(Math.round(box.x + box.width), `${locale} ${width}: the bar leaves the window`).toBeLessThanOrEqual(width);
        await dock.locator('[data-sdr-dock-bar-open]').click();
        const sheet = page.locator('dialog[open]');
        await expect(sheet).toBeVisible();
        // A transition cancelled while the sheet opens (a control's state
        // transition replaced as focus lands) rejects `finished` with
        // AbortError; that is not a failure, so wait for the rest.
        await sheet.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))));
        const outside = await sheet.evaluate(el => [...el.querySelectorAll('*')]
          .filter(node => {
            const r = node.getBoundingClientRect();
            if (!(r.width > 1 && r.height > 1 && node.checkVisibility())) return false;
            // Drawn boxes only: inside a visually hidden box (1 × 1 px,
            // clipped; a closed tip's text) nothing is seen.
            for (let up = node.parentElement; up && up !== el; up = up.parentElement) {
              if (up.getBoundingClientRect().width <= 1) return false;
            }
            return r.right > window.innerWidth + 1 || r.left < -1;
          })
          .map(node => node.getAttribute('aria-label') || node.className || node.textContent.trim().slice(0, 30)));
        expect(outside, `${locale} ${width}: sheet content outside the window`).toEqual([]);
        await page.keyboard.press('Escape');
        await expect(sheet).toBeHidden();
      }
    });
  }

  // The lost bar's sentence with "recording saved" is
  // the longest; at 320 px in Polish it wraps whole (no clamp, no ellipsis),
  // the bar stays above the BottomBar and the page end scrolls clear of it.
  test('lost while recording, 320 px, pl: the whole sentence shows and nothing hides under the bar', async ({ page, rtlsdr }, testInfo) => {
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page, { rtlsdr });
    await switchLocale(page, { label: 'Polski', path: '/pl' });
    await page.setViewportSize({ width: 320, height: 640 });
    await expect(page.locator('[data-sdr-freq]').first()).toBeVisible({ timeout: 15_000 });
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('r');
    await expect(page.getByTestId('sdr-rec')).toBeVisible({ timeout: 10_000 });
    const dock = await toGuides(page, 'pl');
    await rtlsdr.set({ lostAfterMs: 300 });
    await expect(dock.locator('[data-sdr-dock-reconnect]')).toBeVisible({ timeout: 15_000 });
    const lead = message('pl', 'SdrDock', 'lost.bodyRecording').split('{time}')[1].trim();
    const alert = dock.getByRole('alert');
    await expect(alert).toContainText(lead);

    // Every text box in the bar shows all it holds.
    const cut = await dock.evaluate(el => [...el.querySelectorAll('span')]
      .filter(n => n.checkVisibility() && n.getBoundingClientRect().width > 1)
      .filter(n => n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1)
      .map(n => n.textContent.trim().slice(0, 40)));
    expect(cut, 'text cut in the lost bar').toEqual([]);
    const sentence = await dock.evaluate(el => {
      const r = document.createRange();
      r.selectNodeContents(el);
      const box = el.getBoundingClientRect();
      return [...r.getClientRects()].every(c => c.bottom <= box.bottom + 0.5 && c.top >= box.top - 0.5 && c.right <= box.right + 0.5);
    });
    expect(sentence, 'a line of the sentence falls outside the bar').toBe(true);

    const nav = page.getByRole('navigation', { name: message('pl', 'AppShell', 'bottomBar.label') });
    const barBox = await dock.boundingBox();
    expect(barBox.height, 'the lost bar grew past 64 px to hold the sentence').toBeGreaterThan(64);
    expect(barBox.y).toBeGreaterThanOrEqual(0);
    const navBox = await nav.boundingBox();
    expect(Math.round(barBox.y + barBox.height)).toBeLessThanOrEqual(Math.round(navBox.y) + 1);
    // The page's last content scrolls clear of the taller bar.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const footerBox = await page.getByRole('contentinfo').boundingBox();
    expect(Math.round(footerBox.y + footerBox.height), 'the page end is hidden under the lost bar').toBeLessThanOrEqual(Math.round(barBox.y) + 1);
    const shot = testInfo.outputPath('dock-lost-bar-pl-320.png');
    await page.screenshot({ path: shot });
    await testInfo.attach('dock-lost-bar-pl-320', { path: shot, contentType: 'image/png' });
  });
});
