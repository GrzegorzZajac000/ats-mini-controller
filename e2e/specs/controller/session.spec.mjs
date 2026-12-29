import { expect, test } from '../../support/test.mjs';

// The radio session lives in the locale layout (DeviceSession), so a
// client-side trip to another page keeps the connection AND what the
// controller knew. Before, the port stayed open but the controller came back
// "not connected", with a Connect that did nothing and no Disconnect.

const mobile = page => page.viewportSize().width < 640;

async function connect(page) {
  await page.goto('/en');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
}

test.describe('radio session across pages', () => {
  test('a trip to a guide and back keeps the connection, the capture and the memory list', async ({ page, radio }) => {
    test.skip(mobile(page), 'the same session on phones; the desktop walk is enough');
    await connect(page);
    await page.getByRole('button', { name: 'Capture' }).click();
    await radio.expectWritten('C');
    const display = page.getByRole('region', { name: 'Radio display' });
    await expect(display).toContainText(/captured \d\d:\d\d:\d\d UTC/);
    const captured = await display.textContent();
    const memory = page.getByRole('tabpanel', { name: /Memory/ });
    await expect(memory).toContainText('145.50 MHz');

    // Out through a footer link (a client-side navigation), and back.
    await page.getByRole('contentinfo').getByRole('link', { name: 'Guides', exact: true }).click();
    await expect(page).toHaveURL(/\/en\/guides$/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await radio.clearWrites();
    // The header has no Controller item: the brand link goes home.
    await page.getByRole('banner').getByRole('link', { name: 'ATS Mini Controller home' }).click();
    await expect(page).toHaveURL(/\/en$/);

    await expect(display).toContainText('103.90 MHz');
    await expect(page.getByRole('button', { name: 'Connect', exact: true })).toHaveCount(0);
    await expect(display).toContainText(captured.match(/captured \d\d:\d\d:\d\d UTC/)[0]);
    await expect(page.getByRole('button', { name: 'Screenshot gallery (1)' })).toBeVisible();
    await expect(memory).toContainText('145.50 MHz');
    // Nothing had to be asked again: no new memory dump on the way back.
    expect(await radio.written()).not.toContain('$');
    expect((await radio.snapshot()).connectedVia).toBe('usb');

    // And the session is a real one: Disconnect works from here.
    await page.getByRole('region', { name: 'Radio status' }).getByRole('button', { name: /USB/ }).click();
    await page.getByRole('button', { name: 'Disconnect' }).click();
    await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
  });
});
