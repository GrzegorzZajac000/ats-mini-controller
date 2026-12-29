import { expect, test } from '../../support/test.mjs';

// The redesign's controller overlays against the fake ATS Mini: the dialogs
// the cards open, the cockpit, the toast stack, and the Help menu's dialogs
// (mounted with the site chrome, so they work on every page).

const desktop = page => page.viewportSize().width >= 1280;
const mobile = page => page.viewportSize().width < 640;

async function connect(page) {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
}

// axe reads colours as painted: wait until a dialog's fade-in has finished,
// or a half-transparent label fails contrast that the settled one passes.
async function settled(dialog) {
  await expect(dialog).toBeVisible();
  await dialog.evaluate(d => Promise.all(d.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))));
}

// The dialog tools: the status bar's Radio tools (desktop, tablet) or the
// More sheet's tiles (phones).
async function openTool(page, name) {
  if (mobile(page)) {
    await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'More' }).click();
    await page.getByRole('dialog', { name: 'More' }).getByRole('button', { name }).click();
  } else {
    await page.getByRole('button', { name: 'Radio tools' }).click();
    await page.getByRole('button', { name: new RegExp(`^${name}`) }).click();
  }
}

async function openHelp(page, item) {
  await page.getByRole('banner').getByRole('button', { name: 'Help' }).click();
  await page.getByRole('button', { name: item }).click();
}

test.describe('controller overlays', () => {
  test('Welcome opens by itself on the first visit only', async ({ page, storage }) => {
    await storage.seed({ 'ats-mini-welcome-dismissed': null });
    await page.goto('/en');
    const welcome = page.getByRole('dialog', { name: 'Welcome to ATS Mini Controller' });
    await expect(welcome).toBeVisible();
    await expect(welcome.getByRole('button', { name: /Get started/ })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(welcome).toBeHidden();
    await page.reload();
    await expect(page.getByRole('region', { name: 'Connect your ATS Mini' })).toBeVisible();
    await expect(welcome).toBeHidden();
  });

  test('Help menu: keyboard shortcuts on a content page, switched off and back', async ({ page }) => {
    test.skip(mobile(page), 'the Help menu is in the desktop and tablet header');
    await page.goto('/en/guides');
    await openHelp(page, 'Keyboard shortcuts');
    const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Next / previous band', { exact: true })).toBeVisible();
    const toggle = dialog.getByRole('switch', { name: 'Enable keyboard shortcuts' });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('banner').getByRole('button', { name: 'Help' })).toBeFocused();
  });

  test('a connection toast appears in the polite region, clear of the bottom bar on phones', async ({ page }) => {
    await connect(page);
    const toast = page.getByRole('status').filter({ hasText: 'Connected' }).last();
    await expect(toast).toBeVisible();
    if (mobile(page)) {
      const bar = await page.getByRole('navigation', { name: 'Sections' }).boundingBox();
      const box = await toast.boundingBox();
      expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
    }
  });

  test('gallery: a capture shows up, and removing it empties the gallery', async ({ page, radio }) => {
    await connect(page);
    await page.getByRole('button', { name: 'Capture' }).click();
    await radio.expectWritten('C');
    await page.getByRole('button', { name: 'Screenshot gallery (1)' }).click();
    const gallery = page.getByRole('dialog', { name: 'Screenshot gallery' });
    await expect(gallery.getByRole('img', { name: /^Radio screen at \d\d:\d\d:\d\d UTC$/ })).toBeVisible();
    await gallery.getByRole('button', { name: /^Remove screenshot taken at/ }).click();
    await expect(gallery.getByRole('heading', { name: 'No screenshots yet' })).toBeVisible();
    await gallery.getByRole('button', { name: 'Done' }).click();
    await expect(gallery).toBeHidden();
  });

  test('seek: finds the next station and says so once', async ({ page, radio }) => {
    await connect(page);
    // A station one or two FM steps above the fake radio's 103.9 MHz.
    await radio.set({ stations: [{ hz: 104000000, rssi: 30, snr: 12 }, { hz: 104100000, rssi: 30, snr: 12 }] });
    await openTool(page, 'Seek station');
    const seek = page.getByRole('dialog', { name: 'Seek station' });
    await seek.getByRole('button', { name: 'Seek up' }).click();
    await radio.expectWritten('R');
    // The dialog's own status line. The toast stack sits inside an open
    // modal dialog, its regions with it.
    await expect(seek.locator('[role="status"]:not([data-toast-stack] [role="status"])').last()).toContainText(/^Station: /);
  });

  // Inside a modal dialog a toast's Dismiss removed the toast
  // under its own focus and left focus on <body>; it goes back where it was.
  test('seek: dismissing the "found" toast inside the dialog keeps focus in the dialog', async ({ page, radio }) => {
    await connect(page);
    await radio.set({ stations: [{ hz: 104000000, rssi: 30, snr: 12 }, { hz: 104100000, rssi: 30, snr: 12 }] });
    await openTool(page, 'Seek station');
    const seek = page.getByRole('dialog', { name: 'Seek station' });
    const up = seek.getByRole('button', { name: 'Seek up' });
    await up.click();
    await radio.expectWritten('R');
    const found = seek.locator('[data-toast-stack] [data-toast-item]').filter({ hasText: 'Found station' });
    await expect(found).toBeVisible();
    await found.getByRole('button', { name: 'Dismiss notification' }).click();
    await expect(found).toHaveCount(0);
    const where = await page.evaluate(() => ({
      body: document.activeElement === document.body,
      inDialog: !!document.activeElement?.closest('dialog[open]'),
    }));
    expect(where).toEqual({ body: false, inDialog: true });
  });

  test('theme editor: switches the radio’s editor mode on, reads the theme, and off again', async ({ page, radio }) => {
    await connect(page);
    await radio.clearWrites();
    await openTool(page, 'Theme editor');
    const editor = page.getByRole('dialog', { name: 'Theme editor' });
    await radio.expectWritten('T');
    await editor.getByRole('button', { name: 'Get current theme' }).click();
    await radio.expectWritten('T@');
    await expect(editor.getByLabel(/^Colour \d\d$/)).toHaveCount(44);
    await editor.getByRole('button', { name: 'Done' }).click();
    await radio.expectWritten('T@T');
  });

  test('cockpit: D opens it, the knob tunes by one and by five, Escape leaves', async ({ page, radio }) => {
    await connect(page);
    await page.locator('body').click({ position: { x: 1, y: 1 } });
    await page.keyboard.press('d');
    const cockpit = page.getByRole('dialog', { name: 'Cockpit' });
    await expect(cockpit).toBeVisible();
    await expect(cockpit.getByRole('meter', { name: 'Signal strength (RSSI)' })).toBeVisible();
    const knob = cockpit.getByRole('slider', { name: 'Tuning knob' });
    await expect(knob).toHaveAttribute('aria-valuetext', /103\.90\s*MHz/);
    await radio.clearWrites();
    await knob.focus();
    await page.keyboard.press('ArrowRight');
    await radio.expectWritten('R');
    await page.keyboard.press('PageUp');
    await radio.expectWritten('RRRRRR');
    // The page's own arrow shortcut (volume) never saw the key.
    expect(await radio.written()).not.toMatch(/[Vv]/);
    // The keys still tune with focus on a button (after any click).
    await cockpit.getByRole('button', { name: 'Next band' }).focus();
    await radio.clearWrites();
    await page.keyboard.press('ArrowLeft');
    await radio.expectWritten('r');
    await page.keyboard.press('PageDown');
    await radio.expectWritten('rrrrrr');
    // The step knob under the main one tunes one step per key.
    await radio.clearWrites();
    await cockpit.getByRole('slider', { name: /^Step knob, step / }).focus();
    await page.keyboard.press('ArrowRight');
    await radio.expectWritten('R');
    await page.keyboard.press('Escape');
    await expect(cockpit).toBeHidden();
  });

  test('open dialogs have no axe violations', async ({ page, axe }) => {
    test.skip(!desktop(page), 'one viewport is enough for the dialog bodies');
    await connect(page);
    for (const [button, name] of [['Screenshot gallery (0)', 'Screenshot gallery'], ['Cockpit view', 'Cockpit']]) {
      await page.getByRole('button', { name: button }).click();
      const dialog = page.getByRole('dialog', { name });
      await settled(dialog);
      expect(await axe.scan({ include: 'dialog[open]' }), name).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
    await openTool(page, 'Seek station');
    await settled(page.getByRole('dialog', { name: 'Seek station' }));
    expect(await axe.scan({ include: 'dialog[open]' }), 'Seek station').toEqual([]);
    await page.keyboard.press('Escape');
    await openTool(page, 'Decoder');
    await settled(page.getByRole('dialog', { name: 'Digital decoder' }));
    expect(await axe.scan({ include: 'dialog[open]' }), 'Digital decoder').toEqual([]);
    await page.keyboard.press('Escape');
  });

  test('scanner: a band previews its grid, and the stations tab shows the list it will walk', async ({ page, api, axe }) => {
    test.skip(!desktop(page), 'one viewport is enough for the dialog body');
    // Station labels ask the spot feeds as soon as there is a grid.
    await api.mock('/api/pota', { json: { spots: [] } });
    await api.mock('/api/dxc', { json: { spots: [] } });
    await connect(page);
    await openTool(page, 'Spectrum scanner');
    const scanner = page.getByRole('dialog', { name: 'Scanner' });
    await expect(scanner.getByText('Pick a band')).toBeVisible();
    await scanner.getByRole('combobox', { name: 'Band', exact: true }).selectOption('31M');
    await expect(scanner.getByText('No sweep yet')).toBeVisible();
    await expect(scanner.getByRole('button', { name: 'Start scan' })).toBeEnabled();
    await settled(scanner);
    expect(await axe.scan({ include: 'dialog[open]' }), 'Spectrum').toEqual([]);
    await scanner.getByRole('tab', { name: 'Stations' }).click();
    await expect(scanner.getByRole('region', { name: 'In this list' })).toBeVisible();
    await expect(scanner.getByText('Ready')).toBeVisible();
    expect(await axe.scan({ include: 'dialog[open]' }), 'Stations').toEqual([]);
  });
});
