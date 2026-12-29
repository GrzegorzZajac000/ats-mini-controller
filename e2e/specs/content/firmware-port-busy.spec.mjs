import { expect, test } from '../../support/test.mjs';
import help from '../../../src/i18n/messages/en/HelpFirmware.json' with { type: 'json' };
import fw from '../../../src/i18n/messages/en/FirmwarePage.json' with { type: 'json' };

// A phone gets a notice instead of the installer (firmware-handheld.spec.mjs).
test.beforeEach(({ isMobile }) => { test.skip(isMobile, 'the installer is for computers'); });

// "Read the chip" against a port that will not open, through the REAL
// esptool-js 0.6.1: its Transport stays at baudrate 0 when the first
// port.open() fails, and the installer reports PORT_BUSY instead of the
// cable advice. When another tab of this app holds the port (a Web Lock
// beacon, src/services/portLock.js), the message names that tab.

const VID = 12346;
const PID = 4097;

// A serial port that Chrome refuses to open, as it does when another tab or
// program holds it ("Failed to open serial port.", NetworkError).
function installBusyPort({ vid, pid }) {
  const port = {
    readable: null,
    writable: null,
    getInfo: () => (vid ? { usbVendorId: vid, usbProductId: pid } : {}),
    open: async () => { throw new DOMException('Failed to open serial port.', 'NetworkError'); },
    close: async () => { throw new DOMException('The port is already closed.', 'InvalidStateError'); },
    setSignals: async () => {},
    addEventListener() {},
    removeEventListener() {},
  };
  Object.defineProperty(navigator, 'serial', {
    configurable: true,
    value: {
      requestPort: async () => port,
      getPorts: async () => [port],
      addEventListener() {},
      removeEventListener() {},
    },
  });
}

async function readChip(p) {
  await p.goto('/en/firmware');
  await p.getByRole('button', { name: "Select the radio's USB port" }).click();
  await p.getByRole('button', { name: 'Read the chip' }).click();
}

test.describe('firmware installer: a busy port', () => {
  test.beforeEach(async ({ page: p }) => {
    await p.addInitScript(installBusyPort, { vid: VID, pid: PID });
  });

  test('says the port is in use, not that the cable is wrong', async ({ page: p }) => {
    await readChip(p);
    await expect(p.getByText(help.errors.PORT_BUSY)).toBeVisible();
    await expect(p.getByText(help.errors.CONNECT_FAILED)).toHaveCount(0);
    await expect(p.getByRole('heading', { name: fw.steps.write.failureHeading })).toBeFocused();
  });

  test('names this app in another tab when that tab holds the port', async ({ page: p, context }) => {
    const other = await context.newPage();
    await other.goto('/robots.txt');
    await other.evaluate(name => {
      navigator.locks.request(name, { mode: 'shared' }, () => new Promise(() => {}));
    }, `ats-mini-port|ats|controller|usb:${VID}:${PID}|e2e-other-tab`);

    await readChip(p);
    await expect(p.getByText(help.portBusy.controller)).toBeVisible();
    await expect(p.getByText(help.errors.CONNECT_FAILED)).toHaveCount(0);
    await other.close();
  });

  test('says what reading the chip does to the radio', async ({ page: p }) => {
    await p.goto('/en/firmware');
    await expect(p.getByText(help.detectNote)).toBeVisible();
  });
});

test.describe('firmware installer: a port that is not a USB device', () => {
  test('is named before the press, and blamed when it will not open', async ({ page: p, axe }) => {
    await p.addInitScript(installBusyPort, { vid: null, pid: null });
    await p.goto('/en/firmware');
    await p.getByRole('button', { name: "Select the radio's USB port" }).click();
    await expect(p.getByText(help.noUsbId)).toHaveCount(1);
    await p.getByRole('button', { name: 'Read the chip' }).click();
    await expect(p.getByRole('heading', { name: fw.steps.write.failureHeading })).toBeFocused();
    await expect(p.getByText(help.noUsbId)).toHaveCount(2);
    await expect(p.getByText(help.errors.PORT_BUSY)).toHaveCount(0);
    expect(await axe.scan({ include: '[data-flow="firmware_wizard"]' })).toEqual([]);
  });

  test('the warning stands alone; warnings and errors are readable in the light theme', async ({ page: p, axe }) => {
    await p.emulateMedia({ colorScheme: 'light' });
    await p.addInitScript(installBusyPort, { vid: null, pid: null });
    await p.goto('/en/firmware');
    await p.getByRole('button', { name: "Select the radio's USB port" }).click();
    await expect(p.getByText(help.noUsbId)).toBeVisible();
    await expect(p.getByText(fw.steps.connect.picked)).toHaveCount(0);
    expect(await axe.scan({ include: '#main-content' })).toEqual([]);
    await p.getByRole('button', { name: 'Read the chip' }).click();
    await expect(p.getByRole('heading', { name: fw.steps.write.failureHeading })).toBeFocused();
    expect(await axe.scan({ include: '#main-content' })).toEqual([]);
  });
});

test.describe('firmware installer: the file picker before step 2', () => {
  test('opens no dialog and moves focus to the reason, by mouse and by keyboard', async ({ page: p }) => {
    await p.goto('/en/firmware');
    let dialogs = 0;
    p.on('filechooser', () => { dialogs += 1; });
    const file = p.locator('#fw-file');
    const reason = p.locator('#fw-reason-load');
    await file.click({ force: true });
    await expect(reason).toBeFocused();
    await file.focus();
    await p.keyboard.press('Space');
    await expect(reason).toBeFocused();
    await expect(reason).toBeInViewport();
    expect(dialogs).toBe(0);
  });
});
