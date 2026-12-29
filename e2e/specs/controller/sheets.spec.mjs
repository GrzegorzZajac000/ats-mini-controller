import { expect, test } from '../../support/test.mjs';

// Phones: Tune, Memory and Stations are bottom sheets over the Radio view,
// and every tune closes them while the radio is still retuning.
test.skip(({ viewport }) => viewport.width >= 640, 'phones');

const sections = page => page.getByRole('navigation', { name: 'Sections' });
async function connect(page) {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
}

test.describe('phone sheets', () => {
  test('Tune: a sheet; Tune closes it at once and the radio display shows the new frequency', async ({ page, radio }) => {
    await connect(page);
    await sections(page).getByRole('button', { name: 'Tune' }).click();
    const sheet = page.getByRole('dialog', { name: 'Tune' });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('textbox', { name: 'Frequency' }).fill('101.1');
    await sheet.getByRole('textbox', { name: 'Frequency' }).press('Enter');
    await expect(sheet).toBeHidden();
    await radio.expectWritten('F101100000\r');
    await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('101.10 MHz');
    await expect(sections(page).getByRole('button', { name: 'Tune' })).toBeFocused();
  });

  test('a wrong frequency keeps the Tune sheet open', async ({ page }) => {
    await connect(page);
    await sections(page).getByRole('button', { name: 'Tune' }).click();
    const sheet = page.getByRole('dialog', { name: 'Tune' });
    await sheet.getByRole('textbox', { name: 'Frequency' }).fill('500');
    await sheet.getByRole('textbox', { name: 'Frequency' }).press('Enter');
    // The refusal is a toast: seen above the sheet, and announced (the toast
    // stack is not made inert with the rest of the page).
    const toast = page.getByRole('alert').filter({ hasText: /outside the valid range/ });
    await expect(toast).toBeVisible();
    // Above the sheet and its scrim, and outside what the sheet makes inert:
    // seen, and announced by a screen reader.
    expect(await toast.evaluate(el => {
      const box = el.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return { onTop: el.contains(top), inert: Boolean(el.closest('[inert]')) };
    })).toEqual({ onTop: true, inert: false });
    await expect(sheet).toBeVisible();
  });

  test('Back closes a sheet and stays on the page', async ({ page }) => {
    await connect(page);
    await sections(page).getByRole('button', { name: 'Memory' }).click();
    await expect(page.getByRole('dialog', { name: 'Memory' })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('dialog', { name: 'Memory' })).toBeHidden();
    await expect(page).toHaveURL(/\/en$/);
    await expect(page.getByRole('region', { name: 'Radio display' })).toBeVisible();
  });

  test('playing a memory slot closes the sheet', async ({ page, radio }) => {
    await connect(page);
    await sections(page).getByRole('button', { name: 'Memory' }).click();
    const sheet = page.getByRole('dialog', { name: 'Memory' });
    await sheet.getByRole('button', { name: /^Tune to slot 2:/ }).click();
    await expect(sheet).toBeHidden();
    // VHF to MW1 takes a band switch: the Radio view shows the progress and a Cancel.
    await expect(page.getByRole('status').filter({ hasText: /Switching band|Tuning/ }).first()).toBeVisible();
    await expect(page.getByRole('main').getByRole('button', { name: 'Cancel' })).toBeVisible();
    // VHF to MW1 is a band change first: give the cascade time.
    await expect.poll(async () => (await radio.snapshot()).frequencyHz, { timeout: 15_000 }).toBe(999000);
  });

  test('editing a slot inside the sheet keeps it open; its dialogs work', async ({ page }) => {
    await connect(page);
    await sections(page).getByRole('button', { name: 'Memory' }).click();
    const sheet = page.getByRole('dialog', { name: 'Memory' });
    await sheet.getByRole('button', { name: 'Edit slot 1' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit slot 01' });
    await expect(edit).toBeVisible();
    await edit.getByRole('button', { name: 'Cancel' }).click();
    await expect(sheet).toBeVisible();
  });

  test('playing a station closes the sheet', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-09-28T12:30:00Z'));
    await connect(page);
    await sections(page).getByRole('button', { name: 'Stations' }).click();
    const sheet = page.getByRole('dialog', { name: 'Stations' });
    const first = sheet.getByRole('list', { name: 'EiBi stations' }).getByRole('listitem').first();
    await first.getByRole('button', { name: /^Tune to / }).click();
    await expect(sheet).toBeHidden();
  });

  test('losing the radio closes the sheet', async ({ page, radio }) => {
    await connect(page);
    await sections(page).getByRole('button', { name: 'Memory' }).click();
    await expect(page.getByRole('dialog', { name: 'Memory' })).toBeVisible();
    await radio.unplug();
    await expect(page.getByRole('dialog', { name: 'Memory' })).toBeHidden();
  });

  test('from a content page, Memory opens the Memory sheet over the controller', async ({ page }) => {
    await connect(page);
    await page.getByRole('contentinfo').getByRole('link', { name: 'Guides', exact: true }).click();
    await expect(page).toHaveURL(/\/en\/guides$/);
    await sections(page).getByRole('link', { name: 'Memory' }).click();
    await expect(page.getByRole('dialog', { name: 'Memory' })).toBeVisible();
  });

  test('an open sheet has no axe violations', async ({ page, axe }) => {
    await connect(page);
    await page.getByRole('button', { name: 'Dismiss notification' }).click();
    await sections(page).getByRole('button', { name: 'Memory' }).click();
    await expect(page.getByRole('dialog', { name: 'Memory' })).toBeVisible();
    await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running'));
    expect(await axe.scan({ include: '[role="dialog"]' })).toEqual([]);
  });
});
