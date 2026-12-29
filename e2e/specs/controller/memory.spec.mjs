import { expect, test } from '../../support/test.mjs';

// The redesign's Memory & stations sidebar against the fake ATS Mini, whose
// memory holds slots 1 (VHF 145.5 MHz FM), 2 (MW1 999 kHz AM) and 7 (31M
// 9500 kHz AM).

const phone = page => page.viewportSize().width < 640;

async function openMemory(page) {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
  if (phone(page)) await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Memory' }).click();
  const slots = page.getByRole('list', { name: 'Memory slots' });
  await expect(slots.getByRole('listitem').filter({ hasText: 'Slot 07' })).toContainText('9 500.000 kHz');
  return slots;
}
const slot = (slots, n) => slots.getByRole('listitem').filter({ hasText: `Slot ${String(n).padStart(2, '0')}` });

test.describe('memory slot names (firmware 2.42)', () => {
  test.use({
    radioScenario: 'official242',
    radioConfig: {
      memory: [
        { slot: 1, band: 'VHF', hz: 145500000, mode: 'FM' },
        { slot: 2, band: 'MW1', hz: 999000, mode: 'AM' },
        { slot: 7, band: '31M', hz: 9500000, mode: 'AM', name: 'My SW' },
      ],
    },
  });

  test('a name on the radio is the slot title; a new one goes back with the upload', async ({ page, radio }) => {
    const slots = await openMemory(page);
    await expect(slot(slots, 7).getByRole('button', { name: /^Tune to slot 7: My SW,/ })).toBeVisible();

    await slot(slots, 7).getByRole('button', { name: 'Edit slot 7' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit slot 07' });
    const name = edit.getByRole('textbox', { name: 'Name' });
    await expect(name).toHaveValue('My SW');
    await name.fill('Radio Aus');
    await edit.getByRole('button', { name: 'Save slot' }).click();
    await expect(edit).toBeHidden();
    await expect(slot(slots, 7)).toContainText('Radio Aus');

    await page.getByRole('button', { name: 'Upload' }).click();
    // Captured from the live radio (103.9 MHz FM), named, and a clear for the
    // empty slots in between that takes any stored name with it.
    await radio.expectWritten('#07,VHF,103900000,FM,Radio Aus\r');
    await radio.expectWritten('#03,VHF,0,FM,\r');
    const result = page.getByRole('dialog', { name: 'Upload complete' });
    await expect(result).toBeVisible({ timeout: 15_000 });
    // The read-back compares the names too, and they came back as written.
    await expect(result).toContainText('successfully uploaded and verified');
    expect((await radio.snapshot()).memory.find(m => m.slot === 7)).toMatchObject({ hz: 103900000, name: 'Radio Aus' });
  });
});

test.describe('memory slots', () => {
  test('store the current frequency in an empty slot, then write it to the radio', async ({ page, radio }) => {
    const slots = await openMemory(page);
    await expect(page.getByText(/3 of 99 slots used/)).toBeVisible();

    await slot(slots, 5).getByRole('button', { name: 'Store the current frequency in slot 5' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit slot 05' });
    // Filled in from the live radio (103.9 MHz FM on VHF).
    await expect(edit.getByRole('combobox', { name: 'Band' })).toHaveValue('VHF');
    await expect(edit.getByRole('radio', { name: 'FM' })).toBeChecked();
    await expect(edit.getByRole('textbox', { name: 'Frequency' })).toBeFocused();
    // 2.38: no slot names before 2.42.
    await expect(edit.getByRole('textbox', { name: 'Name' })).toHaveCount(0);
    await edit.getByRole('button', { name: 'Save slot' }).click();
    await expect(edit).toBeHidden();
    await expect(slot(slots, 5)).toContainText('103.90 MHz');
    await expect(slot(slots, 5)).toContainText('Modified');
    await expect(page.getByText(/4 of 99 slots used/)).toHaveText('4 of 99 slots used · 1 change not on the radio yet');

    const upload = page.getByRole('button', { name: 'Upload' });
    await upload.click();
    await radio.expectWritten('#05,VHF,103900000,FM\r');
    const result = page.getByRole('dialog', { name: 'Upload complete' });
    await expect(result).toBeVisible({ timeout: 15_000 });
    await result.getByRole('button', { name: 'OK' }).click();
    await expect(upload).toBeFocused();
    expect((await radio.snapshot()).memory.map(m => m.slot)).toContain(5);
  });

  test('delete from the edit dialog: a confirmation on top, then focus back on the row', async ({ page }) => {
    const slots = await openMemory(page);
    await slot(slots, 7).getByRole('button', { name: 'Edit slot 7' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit slot 07' });
    await edit.getByRole('button', { name: 'Delete' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Delete slot 07?' });
    await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();

    // Cancel goes back to the edit dialog, on the button that opened it.
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(edit.getByRole('button', { name: 'Delete' })).toBeFocused();

    await edit.getByRole('button', { name: 'Delete' }).click();
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await expect(confirm).toBeHidden();
    await expect(edit).toBeHidden();
    await expect(slot(slots, 7)).toContainText('Empty slot');
    await expect(slot(slots, 7).getByRole('button', { name: 'Store the current frequency in slot 7' })).toBeFocused();
  });

  test('a slot tunes the radio to its band, frequency and mode', async ({ page, radio }) => {
    const slots = await openMemory(page);
    await slot(slots, 7).getByRole('button', { name: /^Tune to slot 7:/ }).click();
    await expect.poll(async () => {
      const { band, frequencyHz } = await radio.snapshot();
      return `${band} ${frequencyHz}`;
    }, { timeout: 15_000 }).toBe('31M 9500000');
  });

  test('search narrows the list and says how many match', async ({ page }) => {
    const slots = await openMemory(page);
    await page.getByRole('searchbox', { name: 'Search memory slots' }).fill('999');
    await expect(slots.getByRole('listitem')).toHaveCount(1);
    await expect(slot(slots, 2)).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: /slot matches/ })).toHaveText('1 slot matches');
  });
});

test.describe('memory and stations', () => {
  test('desktop and tablet: two tabs; phone: a sheet each, no tab row', async ({ page }) => {
    await openMemory(page);
    if (phone(page)) {
      await expect(page.getByRole('tablist')).toHaveCount(0);
      // The bar is behind the open Memory sheet: close it, then open Stations.
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: 'Memory' })).toHaveCount(0);
      await page.getByRole('navigation', { name: 'Sections' }).getByRole('button', { name: 'Stations' }).click();
      const stations = page.getByRole('dialog', { name: 'Stations' });
      await expect(stations.getByRole('region', { name: 'Stations' })).toBeVisible();
      await expect(page.getByRole('list', { name: 'Memory slots' })).toBeHidden();
      return;
    }
    const tabs = page.getByRole('tablist', { name: 'Memory and stations' });
    await expect(tabs.getByRole('tab', { name: /^Memory 3 \/ 99$/ })).toHaveAttribute('aria-selected', 'true');
    await tabs.getByRole('tab', { name: /^Stations/ }).click();
    await expect(page.getByRole('tabpanel', { name: /^Stations/ })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Memory slots' })).toBeHidden();
  });
});
