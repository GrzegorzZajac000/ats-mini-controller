import { expect, test } from '../../support/test.mjs';

// The ⌘K palette: opens from the keyboard and the header, finds pages and
// guides from the build's index, and turns a number into "Tune to" — which
// reaches the radio on the controller.

const desktop = page => page.viewportSize().width >= 1280;
const chord = process.platform === 'darwin' ? 'Meta+K' : 'Control+K';

test.describe('search palette', () => {
  test('Ctrl/⌘+K on a content page, then a page by name', async ({ page }) => {
    test.skip(!desktop(page), 'keyboard chord on desktop');
    await page.goto('/en/guides');
    await page.keyboard.press(chord);
    const palette = page.getByRole('dialog', { name: 'Search' });
    const field = palette.getByRole('combobox', { name: 'Search pages and stations' });
    await expect(field).toBeFocused();
    await field.fill('firmware');
    await expect(palette.getByRole('option').first()).toContainText('Firmware installer');
    await expect(palette.locator('[role="status"]:not([data-toast-stack] [role="status"])')).toHaveText(/\d+ results?/);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/en\/firmware$/);
    await expect(palette).toBeHidden();
  });

  test('the header search button opens it; Escape returns focus to the button', async ({ page }) => {
    test.skip(!desktop(page), 'the full search field is in the desktop header');
    await page.goto('/en/about');
    const button = page.getByRole('banner').getByRole('button', { name: /^Search pages (&|and) stations/ });
    await button.click();
    const palette = page.getByRole('dialog', { name: 'Search' });
    await expect(palette.getByRole('group', { name: 'Pages' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();
    await expect(button).toBeFocused();
  });

  test('on the controller, a frequency tunes the radio in one command; K alone dims the backlight', async ({ page, radio }) => {
    test.skip(!desktop(page), 'keyboard chord on desktop');
    await page.goto('/en');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
    await page.locator('body').click({ position: { x: 1, y: 1 } });
    await radio.clearWrites();
    await page.keyboard.press('k');
    await radio.expectWritten('l');
    await expect(page.getByRole('dialog', { name: 'Search' })).toBeHidden();

    await page.keyboard.press(chord);
    const field = page.getByRole('combobox', { name: 'Search pages and stations' });
    await field.fill('9420');
    await expect(page.getByRole('option').first()).toContainText('Tune to 9420 kHz');
    await page.keyboard.press('Enter');
    // FM → 9420 kHz AM: the radio steps through its bands first (one B per
    // band, each confirmed), then takes the fast-tune command.
    await radio.expectWritten('F9420000\r', { timeout: 15000 });
  });

  test('no axe violations with results showing', async ({ page, axe }) => {
    test.skip(!desktop(page), 'one viewport is enough');
    await page.goto('/en/guides');
    await page.keyboard.press(chord);
    const palette = page.getByRole('dialog', { name: 'Search' });
    await palette.getByRole('combobox').fill('tun');
    await expect(palette.getByRole('group', { name: 'Guides' })).toBeVisible();
    await palette.evaluate(d => Promise.all(d.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))));
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
  });
});

test.describe('search shortcut per platform', () => {
  // [navigator.platform, userAgentData.platform (Chromium), cap, the other cap]
  for (const [platform, uaPlatform, cap, other] of [
    ['MacIntel', 'macOS', '⌘K', 'Ctrl K'], ['MacIntel', undefined, '⌘K', 'Ctrl K'],
    ['Win32', 'Windows', 'Ctrl K', '⌘K'], ['Linux x86_64', 'Linux', 'Ctrl K', '⌘K'],
  ]) {
    test(`${uaPlatform ?? platform}: the header field shows ${cap} from the first paint`, async ({ page }) => {
      test.skip(!desktop(page), 'the field with the key cap is desktop only');
      await page.addInitScript(([value, ua]) => {
        Object.defineProperty(navigator, 'platform', { get: () => value });
        Object.defineProperty(navigator, 'userAgentData', { get: () => (ua ? { platform: ua } : undefined) });
      }, [platform, uaPlatform]);
      await page.goto('/en/guides');
      const field = page.getByRole('banner').getByRole('button', { name: /^Search pages (&|and) stations/ }).first();
      await expect(field.getByText(cap, { exact: true })).toBeVisible();
      await expect(field.getByText(other, { exact: true })).toBeHidden();
      await expect(field).toHaveAttribute('aria-keyshortcuts', platform === 'MacIntel' ? 'Meta+K' : 'Control+K');
    });
  }
});

test.describe('search palette on touch screens', () => {
  test('the top bar icon opens it full screen, and a guide opens from it', async ({ page }) => {
    test.skip(desktop(page), 'tablet and phone');
    await page.goto('/en');
    await page.getByRole('banner').getByRole('button', { name: /^Search pages (&|and) stations/ }).click();
    const palette = page.getByRole('dialog', { name: 'Search' });
    await palette.getByRole('combobox').fill('reception modes');
    // The guide itself, not one of its sections (those are found too).
    await palette.getByRole('option', { name: /^Reception modes: FM, AM, LSB & USB/ }).click();
    await expect(page).toHaveURL(/\/en\/guides\/reception-modes$/);
  });
});

test.describe('search palette on phones', () => {
  test('full screen with a back and a clear button, and no key hints', async ({ page }) => {
    test.skip(page.viewportSize().width >= 640, 'phones');
    await page.goto('/en/guides');
    await page.getByRole('banner').getByRole('button', { name: /^Search pages (&|and) stations/ }).click();
    const palette = page.getByRole('dialog', { name: 'Search' });
    const field = palette.getByRole('combobox');
    await field.fill('voice');
    await palette.getByRole('button', { name: 'Clear the search' }).click();
    await expect(field).toHaveValue('');
    await expect(field).toBeFocused();
    await expect(palette.locator('kbd:visible')).toHaveCount(0);
    await palette.getByRole('button', { name: 'Close search' }).click();
    await expect(palette).toBeHidden();
  });
});
