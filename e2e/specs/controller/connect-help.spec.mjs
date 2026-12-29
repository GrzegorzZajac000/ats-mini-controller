import { readFileSync } from 'node:fs';
import { expect, test, watchConsole } from '../../support/test.mjs';
import { installFakeRadio, RADIO_SCENARIOS } from '../../support/fakeRadio.mjs';

// What the Connect card says when a press opens nothing: a chooser closed
// without a choice, a Bluetooth chooser that could not open, a port another
// tab of this app holds, a port that frees itself a moment later. The words
// are lazy help copy (HelpConnect), so every check waits for them.

const help = locale => JSON.parse(readFileSync(`src/i18n/messages/${locale}/HelpConnect.json`, 'utf8'));
const en = help('en');
const card = page => page.locator('[data-connect-card]');
const status = page => card(page).getByRole('status');
const connectButton = page => page.getByRole('button', { name: 'Connect', exact: true });

async function chooseBluetooth(page) {
  await card(page).getByText('Bluetooth LE', { exact: true }).click();
}

test.describe('a chooser closed without a choice', () => {
  test.use({ radioScenario: 'pickerCancel' });

  test('USB: a quiet line, focus stays on Connect, help opens from the keyboard', async ({ page, axe }) => {
    await page.goto('/en');
    await connectButton(page).click();
    await expect(status(page)).toHaveText(en.cancelled.usb);
    await expect(connectButton(page)).toBeFocused();
    await expect(page.getByRole('button', { name: 'Send a report' })).toHaveCount(0);

    const toggle = card(page).getByRole('button', { name: en.notListed });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(card(page).getByText(en.usbSteps.cable)).toBeHidden();
    await page.keyboard.press('Tab');
    await expect(toggle).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(card(page).getByText(en.usbSteps.cable)).toBeVisible();
    await expect(card(page).getByRole('link', { name: en.cableLink })).toBeVisible();

    expect(await axe.scan({ include: '[data-connect-card]' })).toEqual([]);
  });

  test('Bluetooth: the line and the help name Ad hoc', async ({ page }) => {
    await page.goto('/en');
    await chooseBluetooth(page);
    await connectButton(page).click();
    await expect(status(page)).toHaveText(en.cancelled.ble);
    await card(page).getByRole('button', { name: en.notListed }).click();
    await expect(card(page).getByText(en.bleSteps.adHoc)).toBeVisible();
    // A second press that ends the same way keeps the help where it was.
    await connectButton(page).click();
    await expect(status(page)).toHaveText(en.cancelled.ble);
    await expect(card(page).getByRole('button', { name: en.notListed })).toHaveAttribute('aria-expanded', 'true');
  });

  test('Polish at 320 px: the open help fits without sideways scrolling', async ({ page }) => {
    const pl = help('pl');
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/pl');
    await page.getByRole('button', { name: 'Połącz', exact: true }).click();
    await expect(status(page)).toHaveText(pl.cancelled.usb);
    await card(page).getByRole('button', { name: pl.notListed }).click();
    await expect(card(page).getByText(pl.usbSteps.name)).toBeVisible();
    const width = page.viewportSize().width;
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(overflow).toBeLessThanOrEqual(width);
    const box = await card(page).getByRole('list').boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(width);
  });
});

test.describe('a Bluetooth chooser that could not open', () => {
  test.use({ radioScenario: 'bleNoAdapter' });

  test('names the missing adapter, offers no report and no "not in the list" help', async ({ page }) => {
    await page.goto('/en');
    await chooseBluetooth(page);
    await connectButton(page).click();
    await expect(status(page)).toHaveText(en.ble.noAdapter);
    await expect(page.getByRole('button', { name: 'Send a report' })).toHaveCount(0);
    await expect(card(page).getByRole('button', { name: en.notListed })).toHaveCount(0);
  });
});

test.describe('a port that frees itself a moment later', () => {
  test.use({ radioScenario: 'openFailsOnce' });

  test('connects on the same press', async ({ page }) => {
    await page.goto('/en');
    await connectButton(page).click();
    await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');
    expect(await page.evaluate(() => window.__fakeRadio.opens())).toBe(2);
  });
});

test.describe('a port this app holds in another tab', () => {
  test('the other tab says so before the press, and names it after a failed open', async ({ page, context, baseURL }) => {
    // Tab A: the fixture page, connected to the radio.
    await page.goto('/en');
    await connectButton(page).click();
    await expect(page.getByRole('region', { name: 'Radio display' })).toContainText('103.90 MHz');

    // Tab B: its own fake radio, whose port the operating system refuses
    // (Chrome opens a serial port exclusively).
    const other = await context.newPage();
    const guard = watchConsole(other, new URL(baseURL).origin);
    await other.addInitScript({ content: `(${installFakeRadio.toString()})(window, ${JSON.stringify(RADIO_SCENARIOS.openFails)});` });
    await other.goto('/en');
    await expect(status(other)).toHaveText(en.otherTab.controller);
    await expect(connectButton(other)).toBeEnabled();

    await connectButton(other).click();
    await expect(status(other)).toContainText(en.usb.busyTab);
    await expect(status(other)).not.toContainText('Another program');
    await expect(other.getByRole('button', { name: 'Send a report' })).toHaveCount(0);
    // No retry against a port another tab of this app holds.
    expect(await other.evaluate(() => window.__fakeRadio.opens())).toBe(1);
    expect(guard.problems).toEqual([]);
    await other.close();
  });
});

test.describe('a port that is not a USB device (COM1, ttyS0, Bluetooth serial)', () => {
  test.describe('that will not open', () => {
    test.use({ radioScenario: 'openFails', radioConfig: { usbIds: {} } });

    test('the card says it is the wrong port, not a busy one', async ({ page, axe }) => {
      await page.goto('/en');
      await connectButton(page).click();
      await expect(status(page)).toContainText(en.usb.noUsbId);
      await expect(page.getByRole('button', { name: 'Send a report' })).toHaveCount(0);
      expect(await axe.scan({ include: '[data-connect-card]' })).toEqual([]);
    });
  });

  test.describe('that opens and stays silent', () => {
    test.use({ radioScenario: 'officialPortOff', radioConfig: { usbIds: {} } });

    test('the no-reply banner names the port first', async ({ page }) => {
      await page.goto('/en');
      await connectButton(page).click();
      await expect(page.getByText(en.silentNoUsbId)).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole('button', { name: 'Check again' })).toBeVisible();
    });
  });
});
