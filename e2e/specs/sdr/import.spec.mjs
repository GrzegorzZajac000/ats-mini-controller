import { expect, test } from '../../support/test.mjs';
import { openSidePanel, pair } from '../../support/sdr.mjs';

/**
 * The stick streams. Its centre is the service's choice (a connect keeps
 * VFO A off the DC spike), so no spec here pins it.
 */
async function streaming(rtlsdr) {
  await expect.poll(async () => (await rtlsdr.counters()).bulk.bytes, { timeout: 10_000 }).toBeGreaterThan(0);
}


// The Import and export dialog end to end: an SDR# file
// read in the browser, the file card, Skip vs Replace mine (the
// existing bookmark keeps its id and place, its notes are the file's), a
// second file through a drop, and the JSON export.

const entry = (name, group, hz, shift = 0) => `  <MemoryEntry>
    <IsFavourite>false</IsFavourite>
    <Name>${name}</Name>
    <GroupName>${group}</GroupName>
    <Frequency>${hz}</Frequency>
    <DetectorType>AM</DetectorType>
    <FilterBandwidth>8000</FilterBandwidth>
    <Shift>${shift}</Shift>
  </MemoryEntry>`;
const sdrSharp = rows => `<?xml version="1.0" encoding="utf-8"?>
<ArrayOfMemoryEntry>
${rows.join('\n')}
</ArrayOfMemoryEntry>`;

// Five entries in three groups; Tower is the bookmark made first.
const FIRST = sdrSharp([
  entry('Tower', 'Airband', 118_300_000, -600_000),
  entry('Approach', 'Airband', 119_100_000),
  entry('Channel 16', 'Marine', 156_800_000),
  entry('Channel 9', 'Marine', 156_450_000),
  entry('GB3XX', 'Repeaters', 145_600_000),
]);
const SECOND = sdrSharp([entry('Volmet', 'Airband', 126_600_000), entry('ATIS', 'Airband', 127_100_000)]);

const storedBookmarks = page => page.evaluate(() => JSON.parse(localStorage.getItem('ats-mini-sdr-settings') ?? '{}').bookmarks ?? []);

// The import card's warning fades in; axe sampled it mid-fade once in a few
// runs (a color-contrast finding on its ghost button). Wait for
// every running animation to finish before a scan.
const settledAnimations = page => page.waitForFunction(
  () => document.getAnimations().every(a => a.playState !== 'running'),
  null, { timeout: 5000 },
);

test.describe('RTL-SDR: bookmarks import and export', () => {
  test('a file read in the browser, Skip vs Replace mine, a dropped file, and the export', async ({ page, rtlsdr, axe }) => {
    test.setTimeout(60_000);
    await page.goto('/en');
    await pair(page);
    await streaming(rtlsdr);
    const panel = page.getByTestId('sdr-side-panel');
    await openSidePanel(page);

    // The bookmark the file repeats, with notes of its own.
    await panel.getByRole('button', { name: 'Add bookmark' }).click();
    const editor = page.getByRole('dialog', { name: 'New bookmark' });
    await editor.getByLabel('Name', { exact: true }).fill('Tower');
    await editor.getByLabel('Frequency', { exact: true }).fill('118.3');
    await editor.getByLabel('Notes', { exact: true }).fill('mine');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor).toBeHidden();
    const [tower] = (await storedBookmarks(page)).filter(b => b.name === 'Tower');

    await panel.getByRole('button', { name: 'Import, export' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import and export' });
    await expect(dialog.getByText('Nothing is uploaded: the file is read in this browser.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Import' })).toHaveAttribute('aria-disabled', 'true');
    await settledAnimations(page);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);

    // The drop zone is a button: Enter opens the file chooser (2.5.7, 2.1.1).
    const chooser = page.waitForEvent('filechooser');
    await dialog.getByRole('button', { name: 'Drop a file here or choose one' }).focus();
    await page.keyboard.press('Enter');
    await (await chooser).setFiles({ name: 'frequencies.xml', mimeType: 'text/xml', buffer: Buffer.from(FIRST) });
    const card = dialog.getByTestId('sdr-import-card');
    await expect(card).toContainText('frequencies.xml (SDR#)');
    await expect(card).toContainText('5 bookmarks in 3 groups · 1 already here');
    await expect(dialog.getByRole('radio', { name: 'Skip' })).toBeChecked();
    await expect(dialog.getByRole('button', { name: 'Import 4 bookmarks' })).toBeVisible();
    await dialog.getByRole('radio', { name: 'Replace mine' }).check();
    const run = dialog.getByRole('button', { name: 'Import 5 bookmarks' });
    await expect(run).toBeVisible();
    await settledAnimations(page);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    await run.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('4 added · 1 replaced · 0 skipped or unreadable')).toBeVisible();

    // Replace mine: the same bookmark (id, place), its notes are the file's.
    const after = await storedBookmarks(page);
    expect(after).toHaveLength(5);
    const replaced = after.find(b => b.id === tower.id);
    expect(replaced?.notes).toMatch(/^Shift: /);
    expect(after.indexOf(replaced)).toBe(0);
    await panel.getByRole('button', { name: 'Edit Tower' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit bookmark' });
    await expect(edit.getByLabel('Notes', { exact: true })).toHaveValue(/^Shift: /);
    await edit.getByRole('button', { name: 'Cancel' }).click();

    // A second file, dropped on the zone.
    await panel.getByRole('button', { name: 'Import, export' }).click();
    const zone = dialog.getByRole('button', { name: 'Drop a file here or choose one' });
    const transfer = await page.evaluateHandle(xml => {
      const data = new DataTransfer();
      data.items.add(new File([xml], 'second.xml', { type: 'text/xml' }));
      return data;
    }, SECOND);

    // Dropped off the Import panel (the dialog's header, the backdrop, which
    // is the <dialog> element itself): cancelled, so the browser never opens
    // the file in the tab, and not read. A synthetic event has no default
    // action of its own, so the check is that the app cancelled it.
    const url = page.url();
    const cancelled = await page.evaluate(data => ['dragover', 'drop'].flatMap(type => ['dialog[open] header', 'dialog[open]'].map(selector => {
      const event = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data });
      document.querySelector(selector).dispatchEvent(event);
      return `${type} ${selector}: ${event.defaultPrevented}`;
    })), transfer);
    expect(cancelled).toEqual([
      'dragover dialog[open] header: true', 'dragover dialog[open]: true',
      'drop dialog[open] header: true', 'drop dialog[open]: true',
    ]);
    await expect(dialog.getByTestId('sdr-import-card')).toHaveCount(0);
    expect(page.url()).toBe(url);
    await expect(page.getByTestId('sdr-status-bar').getByRole('button', { name: /: USB · Blog V4$/ })).toBeVisible();

    await zone.dispatchEvent('drop', { dataTransfer: transfer });
    await expect(dialog.getByTestId('sdr-import-card')).toContainText('second.xml (SDR#)');
    await expect(dialog.getByTestId('sdr-import-card')).toContainText('2 bookmarks in 1 group · 0 already here');

    // Export: this app's JSON, every bookmark.
    await dialog.getByRole('tab', { name: 'Export' }).click();
    await settledAnimations(page);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download all 5 bookmarks (JSON)' }).click();
    expect((await download).suggestedFilename()).toMatch(/^sdr-bookmarks-.*\.json$/);
  });
});
