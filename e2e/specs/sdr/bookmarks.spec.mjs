import { expect, test } from '../../support/test.mjs';
import { openSidePanel, pair, typeFrequency } from '../../support/sdr.mjs';

/**
 * The stick streams. Its centre is the service's choice (a connect keeps
 * VFO A off the DC spike), so no spec here pins it.
 */
async function streaming(rtlsdr) {
  await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 10_000 }).toBeGreaterThan(0);
}


// Scenes end to end against the fake stick: a scene saves the whole
// receiver (the centre, the rate, every VFO), Apply brings it back on a
// streaming receiver and is announced once, the Scenes chip lists scenes
// alone, and a scene never names a VFO.

/** Type a frequency into a VFO's spinbutton ("145.6M") and commit it. */
async function typeInto(page, vfo, text) {
  const spin = page.getByRole('spinbutton', { name: `VFO ${vfo} frequency` });
  await spin.focus();
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
  return spin;
}

test.describe('RTL-SDR: bookmark scenes', () => {
  test('save two VFOs as a scene, change the receiver, Apply brings it back', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await streaming(rtlsdr);
    const tune = page.getByTestId('sdr-tune-section');
    const panel = page.getByTestId('sdr-side-panel');
    await openSidePanel(page);

    // VFO B at 145.600 MHz, then A active again (the scene keeps which one is).
    await tune.getByRole('button', { name: 'Add VFO' }).click();
    await tune.getByRole('tab', { name: /^VFO B,/ }).click();
    await expect(await typeInto(page, 'B', '145.6M')).toHaveAttribute('aria-valuenow', '145600000');
    await tune.getByRole('tab', { name: /^VFO A,/ }).click();
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveAttribute('aria-valuenow', '145500000');

    const savedCentre = (await rtlsdr.snapshot()).centreHz;
    await panel.getByRole('button', { name: 'Add bookmark' }).click();
    const editor = page.getByRole('dialog', { name: 'New bookmark' });
    await editor.getByRole('radio', { name: 'The whole receiver (scene)' }).check();
    await expect(editor.getByText('Saves the centre, the sample rate and all 2 VFOs as they are now.')).toBeVisible();
    await expect(editor.getByLabel('Frequency', { exact: true })).toHaveCount(0);
    await editor.getByLabel('Name', { exact: true }).fill('Two VFOs');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor).toBeHidden();

    // The Scenes chip lists the scene and nothing else.
    await panel.getByRole('radio', { name: 'Scenes' }).click();
    const rows = panel.getByTestId('sdr-bookmarks-list').getByRole('listitem');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Two VFOs');
    await expect(rows.first()).toContainText('Scene · 2 VFOs');

    // Change the receiver: B goes, A moves.
    await tune.getByRole('tab', { name: /^VFO B,/ }).click();
    await tune.getByRole('button', { name: 'Remove VFO B' }).click();
    await expect(tune.getByRole('tab', { name: /^VFO B,/ })).toHaveCount(0);
    await expect(await typeFrequency(page, '146.0M')).toHaveAttribute('aria-valuenow', '146000000');

    await panel.getByRole('button', { name: 'Apply scene Two VFOs' }).click();
    await expect(tune.getByRole('tab', { name: /^VFO B,/ })).toBeVisible();
    await expect(page.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveAttribute('aria-valuenow', '145500000');
    await expect(page.getByTestId('sdr-scene-status')).toHaveText('Scene Two VFOs applied: 2 VFOs.');
    await tune.getByRole('tab', { name: /^VFO B,/ }).click();
    await expect(page.getByRole('spinbutton', { name: 'VFO B frequency' })).toHaveAttribute('aria-valuenow', '145600000');
    await rtlsdr.expectCentre(savedCentre);

    // A scene is the receiver, not a station: it never labels a VFO.
    await expect(tune).not.toContainText('Two VFOs');
    expect(await axe.scan({ include: '[data-testid="sdr-side-panel"]' })).toEqual([]);
  });

  // A custom hex colour and a tag survive a reload.
  test('a custom colour and a tag are saved and come back after a reload', async ({ page, rtlsdr }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await streaming(rtlsdr);
    const panel = page.getByTestId('sdr-side-panel');
    await openSidePanel(page);
    await panel.getByRole('button', { name: 'Add bookmark' }).click();
    const editor = page.getByRole('dialog', { name: 'New bookmark' });
    await editor.getByLabel('Name', { exact: true }).fill('Coloured');
    await editor.getByLabel('Frequency', { exact: true }).fill('145.3');
    await editor.getByLabel('New tag', { exact: true }).fill('packet');
    await editor.getByRole('button', { name: 'Add tag' }).click();
    await expect(editor.getByRole('button', { name: 'Remove tag packet' })).toBeVisible();
    await editor.getByRole('radio', { name: 'Custom colour' }).check();
    await editor.getByLabel('Hex colour', { exact: true }).fill('#2e8b57');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor).toBeHidden();

    await page.reload();
    await pair(page);
    await streaming(rtlsdr);
    await openSidePanel(page);
    await panel.getByRole('button', { name: 'Edit Coloured' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit bookmark' });
    await expect(edit.getByRole('radio', { name: 'Custom colour' })).toBeChecked();
    await expect(edit.getByLabel('Hex colour', { exact: true })).toHaveValue('#2e8b57');
    await expect(edit.getByRole('button', { name: 'Remove tag packet' })).toBeVisible();
  });

  test("the editor's Delete hands focus to the next row, never <body>", async ({ page, rtlsdr }) => {
    test.setTimeout(45_000);
    await page.goto('/en');
    await pair(page);
    await streaming(rtlsdr);
    const panel = page.getByTestId('sdr-side-panel');
    await openSidePanel(page);
    for (const [name, freq] of [['First', '145.3'], ['Second', '145.4'], ['Third', '145.6']]) {
      await panel.getByRole('button', { name: 'Add bookmark' }).click();
      const editor = page.getByRole('dialog', { name: 'New bookmark' });
      await editor.getByLabel('Name', { exact: true }).fill(name);
      await editor.getByLabel('Frequency', { exact: true }).fill(freq);
      await editor.getByRole('button', { name: 'Save' }).click();
      await expect(editor).toBeHidden();
    }
    // Opened from its row, by keyboard as by pointer: the row is the trigger.
    await panel.getByRole('button', { name: 'Edit Second' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit bookmark' });
    await edit.getByRole('button', { name: 'Delete' }).click();
    await expect(edit).toBeHidden();
    await expect(panel.getByRole('button', { name: 'Edit Second' })).toHaveCount(0);
    const focused = await page.evaluate(() => {
      const el = document.activeElement;
      if (el === document.body) return 'body';
      // A row is named by its content (a read twin first), the search field by its type.
      return el.getAttribute('aria-label') ?? (el.getAttribute('type') === 'search' ? 'search' : el.textContent.trim());
    });
    expect(focused).not.toBe('body');
    expect(focused).toMatch(/^(Edit (First|Third),|search$)/);
  });
});
