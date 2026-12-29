import { expect, test } from '../../support/test.mjs';
import { pair } from '../../support/sdr.mjs';

// The VFO bar's Preset menu against the fake stick. A
// built-in applies in one press (Airband: AM, 6 kHz, 8.33 kHz step) and the
// button names it; a saved preset outlives a reload (it lives in the
// settings key) and Manage deletes it.

const trigger = page => page.getByTestId('sdr-tune-section').locator('[data-sdr-preset-menu] > button');

test.describe('RTL-SDR: presets', () => {
  test('Airband applies AM 6 kHz; "Night NFM" is saved, survives a reload and is deleted', async ({ page, rtlsdr }) => {
    void rtlsdr;
    test.setTimeout(90_000);
    await page.goto('/en');
    await pair(page);
    const tune = page.getByTestId('sdr-tune-section');
    await expect(trigger(page)).toHaveAccessibleName('Preset Custom');

    await trigger(page).click();
    await page.getByRole('group', { name: 'Built-in' }).getByRole('button', { name: 'Airband' }).click();
    await expect(tune.getByRole('combobox', { name: 'Mode' })).toHaveValue('am');
    await expect(tune.getByRole('spinbutton', { name: /^Bandwidth/ })).toHaveAttribute('aria-valuenow', '6000');
    await expect(tune.getByRole('combobox', { name: 'Step' })).toHaveValue('8330');
    await expect(trigger(page)).toHaveAccessibleName('Preset Airband');
    await expect(trigger(page)).toBeFocused();
    await expect(page.getByText('Airband applied to VFO A')).toBeVisible();

    // A field the preset set changes: Custom.
    await tune.getByRole('combobox', { name: 'Mode' }).selectOption('nfm');
    await expect(trigger(page)).toHaveAccessibleName('Preset Custom');

    await trigger(page).click();
    await page.getByRole('button', { name: 'Save current settings as a preset…' }).click();
    const save = page.getByRole('dialog', { name: 'Save a preset' });
    await save.getByRole('textbox', { name: 'Name' }).fill('Night NFM');
    await save.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(save).toBeHidden();
    await expect(trigger(page)).toBeFocused();

    await page.reload();
    await pair(page);
    await trigger(page).click();
    const saved = page.getByRole('group', { name: 'Saved' });
    await expect(saved.getByRole('button', { name: 'Night NFM' })).toBeVisible();
    await expect(saved.getByRole('button', { name: 'Night NFM' })).toHaveAccessibleDescription(/^NFM · /);
    await page.getByRole('button', { name: 'Manage presets…' }).click();
    const manage = page.getByRole('dialog', { name: 'Presets' });
    await manage.getByRole('button', { name: 'Delete Night NFM' }).click();
    await expect(manage.getByText('Stored in this browser. 0 of 50 saved.')).toBeVisible();
    await expect(page.locator(':focus')).not.toHaveCount(0);
    await manage.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(manage).toBeHidden();
    await trigger(page).click();
    await expect(page.getByRole('group', { name: 'Saved' })).toHaveCount(0);
  });
});
