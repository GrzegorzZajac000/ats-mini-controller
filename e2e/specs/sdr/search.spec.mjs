import { expect, test } from '../../support/test.mjs';
import { openSidePanel, pair } from '../../support/sdr.mjs';

// ⌘K in RTL-SDR mode against the fake stick: the workspace's
// tuner takes the SDR syntax ("145.8 MHz", "162.4/25k") and tunes VFO A,
// the Bookmarks group tunes a bookmark and applies a scene, the ATS tools
// (Cockpit view, Screenshot gallery) are not offered, and a content page with
// RTL-SDR selected has no "Tune to" row.

const chord = process.platform === 'darwin' ? 'Meta+K' : 'Control+K';

const MARINE = {
  id: 'bm-e2e-marine', name: 'Marine 16', freqHz: 156_800_000, mode: 'nfm', group: 'Marine', showOnSpectrum: false,
};

async function streaming(rtlsdr) {
  await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 10_000 }).toBeGreaterThan(0);
}

async function openPalette(page) {
  const dialog = page.getByRole('dialog', { name: 'Search' });
  const field = dialog.getByRole('combobox', { name: 'Search pages and stations' });
  // A press before the shell's key listener has hydrated opens nothing:
  // press again until the palette has focus.
  await expect(async () => {
    if (!(await field.isVisible())) await page.keyboard.press(chord);
    await expect(field).toBeFocused({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  return { dialog, field };
}

// The palette's open and close fade (data-motion); axe and the next ⌘K wait for them.
const settled = dialog => dialog.evaluate(d => Promise.all(d.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))));

test.describe('RTL-SDR: the search palette', () => {
  test('a typed frequency and width tune VFO A, a bookmark by name tunes, and no ATS tool is offered', async ({ page, rtlsdr, storage, axe }) => {
    test.setTimeout(60_000);
    await storage.seed({ 'ats-mini-sdr-settings': JSON.stringify({ sticks: {}, bookmarks: [MARINE] }) });
    await page.goto('/en');
    await pair(page);
    await streaming(rtlsdr);
    const spin = page.getByRole('spinbutton', { name: 'VFO A frequency' });
    const tuneSection = page.getByTestId('sdr-tune-section');

    let { dialog, field } = await openPalette(page);
    await field.fill('145.8 MHz');
    const row = dialog.getByRole('group', { name: 'Frequency' }).getByRole('option');
    await expect(row).toHaveText(/^Tune VFO A to 145\.800 MHz/);
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(spin).toHaveAttribute('aria-valuenow', '145800000');
    // A ⌘K tune is a typed one: the keypad's recent list offers it.
    const recent = () => page.evaluate(() => JSON.parse(localStorage.getItem('ats-mini-sdr-settings') ?? '{}').recentTunes ?? []);
    await expect.poll(recent).toEqual([expect.objectContaining({ freqHz: 145_800_000 })]);

    ({ dialog, field } = await openPalette(page));
    await field.fill('162.4/25k');
    await expect(dialog.getByRole('group', { name: 'Frequency' }).getByRole('option')).toHaveText(/^Tune VFO A to 162\.400 MHz, 25 kHz wide/);
    await page.keyboard.press('Enter');
    await expect(spin).toHaveAttribute('aria-valuenow', '162400000');
    await expect(tuneSection.getByRole('spinbutton', { name: /^Bandwidth/ })).toHaveAttribute('aria-valuenow', '25000');

    ({ dialog, field } = await openPalette(page));
    await field.fill('marine');
    const bookmark = dialog.getByRole('group', { name: 'Bookmarks' }).getByRole('option', { name: /Marine 16/ });
    await expect(bookmark).toContainText('156.800 MHz · NFM · Marine');
    await settled(dialog);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await bookmark.click();
    await expect(dialog).toBeHidden();
    await expect(spin).toHaveAttribute('aria-valuenow', '156800000');

    // The ATS controller registers nothing round the SDR workspace.
    ({ dialog, field } = await openPalette(page));
    for (const query of ['cockpit', 'gallery', 'screenshot']) {
      await field.fill(query);
      await expect(dialog.locator('[role="status"]:not([data-toast-stack] [role="status"])')).toHaveText(/result/);
      await expect(dialog.getByRole('option', { name: /Cockpit view|Screenshot gallery/ })).toHaveCount(0);
    }
    // The SDR tools are there instead.
    await field.fill('scanner');
    await expect(dialog.getByRole('group', { name: 'Actions' }).getByRole('option', { name: /^Scanner/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('a scene applies from the palette', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await streaming(rtlsdr);
    const tune = page.getByTestId('sdr-tune-section');
    const panel = page.getByTestId('sdr-side-panel');
    await openSidePanel(page);
    const spinA = page.getByRole('spinbutton', { name: 'VFO A frequency' });

    // A scene of two VFOs, saved from the side panel (bookmarks.spec.mjs walks the editor).
    await tune.getByRole('button', { name: 'Add VFO' }).click();
    await tune.getByRole('tab', { name: /^VFO A,/ }).click();
    await expect(spinA).toHaveAttribute('aria-valuenow', '145500000');
    await panel.getByRole('button', { name: 'Add bookmark' }).click();
    const editor = page.getByRole('dialog', { name: 'New bookmark' });
    await editor.getByRole('radio', { name: 'The whole receiver (scene)' }).check();
    await editor.getByLabel('Name', { exact: true }).fill('Two VFOs');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor).toBeHidden();

    // Change the receiver: B goes, A moves.
    await tune.getByRole('tab', { name: /^VFO B,/ }).click();
    await tune.getByRole('button', { name: 'Remove VFO B' }).click();
    await expect(tune.getByRole('tab', { name: /^VFO B,/ })).toHaveCount(0);
    let { dialog, field } = await openPalette(page);
    await field.fill('146.0');
    await page.keyboard.press('Enter');
    await expect(spinA).toHaveAttribute('aria-valuenow', '146000000');

    ({ dialog, field } = await openPalette(page));
    await field.fill('two vfos');
    const scene = dialog.getByRole('group', { name: 'Bookmarks' }).getByRole('option', { name: /Two VFOs/ });
    await expect(scene).toContainText('Scene · 2 VFOs');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(tune.getByRole('tab', { name: /^VFO B,/ })).toBeVisible();
    await expect(spinA).toHaveAttribute('aria-valuenow', '145500000');
    // Said once, politely (the palette is gone by then).
    await expect(page.getByRole('status').filter({ hasText: 'Scene Two VFOs applied: 2 VFOs.' })).toBeVisible();
  });

  test('on a guide page with RTL-SDR selected a number offers no "Tune to", and the palette is axe clean', async ({ page, rtlsdr, axe }) => {
    expect(rtlsdr).toBeTruthy(); // the fixture selects RTL-SDR
    await page.goto('/en/guides');
    const { dialog, field } = await openPalette(page);
    // 103.9 is one the ATS parser takes ("Tune to 103.90 MHz FM" with ATS
    // selected); 145.8 is outside the ATS range anyway.
    for (const query of ['103.9', '145.8']) {
      await field.fill(query);
      // The results are in (the count is announced) and none of them is a tune.
      await expect(dialog.locator('[role="status"]:not([data-toast-stack] [role="status"])')).toHaveText(/result/);
      await expect(dialog.getByRole('group', { name: 'Frequency' })).toHaveCount(0);
      await expect(dialog.getByRole('option', { name: /^Tune/ })).toHaveCount(0);
    }
    await settled(dialog);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
  });
});
