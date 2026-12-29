import { expect, test } from '../../support/test.mjs';

// "Send report" in a real browser, with a refusal stored (the default of the
// fixtures): the dialog works with no analytics consent, nothing leaves until
// Send, what leaves is what the preview shows, and no Google or client-error
// request is ever made.

const dialog = page => page.getByRole('dialog', { name: 'Send a report' });
const previewOf = async page => JSON.parse(await dialog(page).getByRole('region', { name: 'Content of the report' }).textContent());

function record(page) {
  const seen = { reports: [], other: [] };
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (pathname === '/api/report') seen.reports.push(request.postDataJSON());
    if (pathname === '/api/client-error' || /google/.test(request.url())) seen.other.push(request.url());
  });
  return seen;
}

test.describe('consent refused', () => {
  test('the footer opens the dialog on its title, nothing is sent until Send, and the body is the preview', async ({ page, api, axe }) => {
    await api.mock('/api/report', { status: 204 });
    const seen = record(page);
    await page.goto('/en/about');
    const trigger = page.getByRole('contentinfo').getByRole('button', { name: 'Report a problem' });
    await trigger.click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).getByRole('heading', { name: 'Send a report' })).toBeFocused();
    await dialog(page).getByRole('textbox', { name: /What went wrong/ }).fill('No sound after the update');
    const shown = await previewOf(page);
    expect(shown).toMatchObject({ source: 'footer', description: 'No sound after the update', locale: 'en' });
    expect(seen.reports).toEqual([]);
    expect(await axe.scan({ include: 'dialog[open]' })).toEqual([]);

    await dialog(page).getByRole('button', { name: 'Send report' }).click();
    await expect(dialog(page).getByRole('status')).toHaveText('Report sent. Thank you.');
    expect(seen.reports).toEqual([shown]);
    expect(seen.other).toEqual([]);
    expect(await page.evaluate(() => window.dataLayer ?? null)).toBeNull();

    await dialog(page).getByRole('button', { name: 'Done' }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test('a failed send keeps the text and says so; the second try goes through', async ({ page, context, consoleGuard }) => {
    // Chrome logs the refused request itself.
    consoleGuard.allow(/status of 503/);
    let calls = 0;
    await context.route('**/api/report', route => route.fulfill({ status: ++calls === 1 ? 503 : 204, body: '' }));
    await page.goto('/en/about');
    await page.getByRole('contentinfo').getByRole('button', { name: 'Report a problem' }).click();
    const field = dialog(page).getByRole('textbox', { name: /What went wrong/ });
    await field.fill('Keeps disconnecting');
    await dialog(page).getByRole('button', { name: 'Send report' }).click();
    await expect(dialog(page).getByRole('status')).toContainText('could not be sent');
    await expect(field).toHaveValue('Keeps disconnecting');
    await dialog(page).getByRole('button', { name: 'Send report' }).click();
    await expect(dialog(page).getByRole('status')).toHaveText('Report sent. Thank you.');
  });

  test('switching the log off leaves it out of the preview and the body', async ({ page, api }) => {
    await api.mock('/api/report', { status: 204 });
    const seen = record(page);
    await page.goto('/en/about');
    await page.getByRole('contentinfo').getByRole('button', { name: 'Report a problem' }).click();
    await dialog(page).getByRole('switch', { name: 'Include the connection log' }).click();
    expect(await previewOf(page)).not.toHaveProperty('log_text');
    await dialog(page).getByRole('button', { name: 'Send report' }).click();
    await expect(dialog(page).getByRole('status')).toHaveText('Report sent. Thank you.');
    expect(seen.reports[0]).not.toHaveProperty('log_text');
  });

  test('on the bare guest page too, and the room in the address never reaches the report', async ({ page }) => {
    await page.goto('/en/remote#r00mSecretValue1234567');
    await page.getByRole('contentinfo').getByRole('button', { name: 'Report a problem' }).click();
    await dialog(page).getByRole('textbox', { name: /What went wrong/ }).fill('room r00mSecretValue1234567 is broken');
    const text = await dialog(page).getByRole('region', { name: 'Content of the report' }).textContent();
    expect(text).not.toContain('r00mSecretValue1234567');
    expect(JSON.parse(text).route).toBe('/en/remote');
  });

  test('from the Radio tools menu: focus goes to the dialog, and back to the Radio tools button, not the page', async ({ page }) => {
    await page.goto('/en');
    const tools = page.getByRole('button', { name: 'Radio tools' }).first();
    test.skip(!(await tools.isVisible()), 'Radio tools is hidden at phone width; the footer link covers it there');
    await tools.click();
    await page.getByRole('button', { name: /Report a problem/ }).first().click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).getByRole('heading', { name: 'Send a report' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    await expect(tools).toBeFocused();
  });
});
