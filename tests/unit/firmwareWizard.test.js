// App code (not a port).
// The installer's last step, driven through the real component with the
// flasher replaced: the backup downloads by itself, the flasher log starts
// collapsed, and the after-flash steps take focus and name both remote
// interfaces (USB and Bluetooth).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import help from '@/i18n/messages/en/HelpFirmware.json';
import { track } from '@/analytics/track';
import { renderWithIntl } from '../utils/render';

const flasher = vi.hoisted(() => ({
  connect: vi.fn(),
  backup: vi.fn(),
  write: vi.fn(),
  disconnect: vi.fn(),
}));

vi.mock('@/services/FlasherService', async importOriginal => {
  const real = await importOriginal();
  return { ...real, default: flasher };
});

vi.mock('@/services/SerialService', () => ({
  default: { transportType: null, releasePortForHandoff: vi.fn(async () => null) },
}));

vi.mock('@/analytics/track', () => ({ track: vi.fn() }));

const { default: FirmwareWizard } = await import('@/components/FirmwareWizard/FirmwareWizard');
const { FlasherError, FLASH_ERROR_CODES } = await import('@/services/FlasherService');

// A stored (uncompressed) ZIP: the installer's reader needs no CRC.
function storedZip(entries) {
  const enc = new TextEncoder();
  const parts = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data = new Uint8Array(0) } of entries) {
    const nameBytes = enc.encode(name);
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);
    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    parts.push(lh, data);
    centrals.push(cd);
    offset += lh.length + data.length;
  }
  const cdBytes = centrals.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdBytes, true);
  ev.setUint32(16, offset, true);
  return new Blob([...parts, ...centrals, eocd]);
}

function archiveFile() {
  const root = 'ats-mini-v2.42-qspi/';
  const fill = (byte, len) => new Uint8Array(len).fill(byte);
  const blob = storedZip([
    { name: root },
    { name: `${root}ats-mini.ino.merged.bin`, data: fill(0xff, 512) },
    { name: `${root}ats-mini.ino.partitions.bin`, data: fill(0xaa, 3072) },
    { name: `${root}ats-mini.ino.bootloader.bin`, data: fill(0xbb, 19968) },
    { name: `${root}ats-mini.ino.bin`, data: fill(0xcc, 4096) },
  ]);
  return new File([blob], 'ats-mini-v2.42-qspi.zip', { type: 'application/zip' });
}

let clicked;
let createObjectURL;
let revokeObjectURL;

beforeEach(() => {
  flasher.connect.mockResolvedValue({ chip: 'ESP32-S3', psramCap: 2, psramVendor: 'AP', features: [] });
  flasher.backup.mockResolvedValue(new Uint8Array(4096));
  flasher.write.mockResolvedValue(undefined);
  flasher.disconnect.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'serial', {
    configurable: true,
    value: { requestPort: vi.fn(async () => ({ id: 'port' })) },
  });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
  createObjectURL = vi.fn(() => 'blob:backup');
  revokeObjectURL = vi.fn();
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
  clicked = [];
  // jsdom would try to navigate; record what was clicked instead.
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function record() {
    clicked.push({ href: this.getAttribute('href'), download: this.getAttribute('download') });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  delete navigator.serial;
});

async function toChip(user) {
  await user.click(screen.getByRole('button', { name: "Select the radio's USB port" }));
  await user.click(await screen.findByRole('button', { name: 'Read the chip' }));
  await screen.findByText('ESP32-S3');
}

describe('FirmwareWizard: a port that is not a USB device', () => {
  const wrongPort = { getInfo: () => ({}) };
  const radioPort = { getInfo: () => ({ usbVendorId: 12346, usbProductId: 4097 }) };
  const pick = port => { navigator.serial.requestPort = vi.fn(async () => port); };

  it('is named at step 1, before anything fails', async () => {
    pick(wrongPort);
    const { user } = renderWithIntl(<FirmwareWizard />);
    await user.click(screen.getByRole('button', { name: "Select the radio's USB port" }));
    expect(await screen.findByText(help.noUsbId)).toBeTruthy();
  });

  it('is not called a USB port when it says it is not one', async () => {
    pick(wrongPort);
    const { user } = renderWithIntl(<FirmwareWizard />);
    await user.click(screen.getByRole('button', { name: "Select the radio's USB port" }));
    await screen.findByText(help.noUsbId);
    expect(screen.queryByText('A USB port has been selected.')).toBeNull();
  });

  it('a USB port is still confirmed as picked', async () => {
    pick(radioPort);
    const { user } = renderWithIntl(<FirmwareWizard />);
    await user.click(screen.getByRole('button', { name: "Select the radio's USB port" }));
    expect(await screen.findByText('A USB port has been selected.')).toBeTruthy();
  });

  it.each(['PORT_BUSY', 'CONNECT_FAILED'])('%s on it blames the port and counts apart', async code => {
    pick(wrongPort);
    flasher.connect.mockRejectedValue(new FlasherError('raw reason', code));
    const { user } = renderWithIntl(<FirmwareWizard />);
    await user.click(screen.getByRole('button', { name: "Select the radio's USB port" }));
    await user.click(await screen.findByRole('button', { name: 'Read the chip' }));
    await screen.findByText('raw reason');
    expect(screen.getByRole('heading', { level: 2, name: /failed|wrong|error|stopped/i }).parentElement).toHaveTextContent(help.noUsbId);
    expect(screen.queryByText(help.errors[code])).toBeNull();
    expect(track).toHaveBeenCalledWith('app_error', expect.objectContaining({ code: `${code}-no-usb-id` }));
  });

  it('a USB port keeps the busy-port advice, with the Linux line on Linux only', async () => {
    pick(radioPort);
    flasher.connect.mockRejectedValue(new FlasherError('raw reason', 'PORT_BUSY'));
    Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { platform: 'Linux' } });
    const { user } = renderWithIntl(<FirmwareWizard />);
    await user.click(screen.getByRole('button', { name: "Select the radio's USB port" }));
    expect(screen.queryByText(help.noUsbId)).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Read the chip' }));
    expect(await screen.findByText(help.errors.PORT_BUSY)).toBeTruthy();
    expect(screen.getByText(help.linuxPort)).toBeTruthy();
    Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { platform: 'Windows' } });
    await user.click(screen.getByRole('button', { name: 'Read the chip' }));
    await screen.findByText(help.errors.PORT_BUSY);
    expect(screen.queryByText(help.linuxPort)).toBeNull();
    delete navigator.userAgentData;
  });
});

describe('FirmwareWizard: controls that are not due yet', () => {
  it('the file picker says why it waits: no dialog, focus on the reason', async () => {
    const { user } = renderWithIntl(<FirmwareWizard />);
    const input = document.getElementById('fw-file');
    expect(input.disabled).toBe(false);
    expect(input).toHaveAttribute('aria-disabled', 'true');
    let prevented = null;
    input.addEventListener('click', event => { setTimeout(() => { prevented = event.defaultPrevented; }, 0); });
    await user.click(input);
    await waitFor(() => expect(prevented).toBe(true));
    expect(document.activeElement).toBe(document.getElementById('fw-reason-load'));
  });

  it('after step 2 the picker is live', async () => {
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    expect(document.getElementById('fw-file')).not.toHaveAttribute('aria-disabled');
  });

  it('the raw-image choice can be made at any time, and survives reading the chip', async () => {
    const { user } = renderWithIntl(<FirmwareWizard />);
    const raw = document.getElementById('fw-raw-mode');
    await user.click(raw);
    expect(raw.checked).toBe(true);
    await toChip(user);
    expect(raw.checked).toBe(true);
  });

  it('the risk can be accepted while the backup reads, and nothing is written', async () => {
    let finish;
    flasher.backup.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    await user.click(screen.getByRole('button', { name: 'Read the current firmware' }));
    const risk = document.getElementById('fw-risk');
    await user.click(risk);
    expect(risk.checked).toBe(true);
    expect(screen.getByRole('button', { name: 'Write the firmware' }).disabled).toBe(true);
    await act(async () => finish(new Uint8Array(16)));
    expect(flasher.write).not.toHaveBeenCalled();
  });
});

describe('FirmwareWizard step 5', () => {
  it('starts the backup download by itself and keeps the link as a fallback', async () => {
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);

    await user.click(screen.getByRole('button', { name: 'Read the current firmware' }));
    const again = await screen.findByRole('link', { name: 'Download it again' });

    expect(flasher.backup).toHaveBeenCalledTimes(1);
    expect(clicked).toHaveLength(1);
    expect(clicked[0].href).toBe('blob:backup');
    expect(clicked[0].download).toMatch(/^ats-mini-flash-backup-.*\.bin$/);
    // The fallback link offers the very same file under the same name.
    expect(again.getAttribute('href')).toBe(clicked[0].href);
    expect(again.getAttribute('download')).toBe(clicked[0].download);
    expect(screen.getByText(new RegExp(`saving it as ${clicked[0].download.replace(/\./g, '\\.')}`))).toBeTruthy();
  });

  it('does not download anything when the backup fails', async () => {
    flasher.backup.mockRejectedValue(new FlasherError('gone', FLASH_ERROR_CODES.BACKUP_FAILED));
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);

    await user.click(screen.getByRole('button', { name: 'Read the current firmware' }));
    await screen.findByText('gone');
    expect(clicked).toHaveLength(0);
    expect(screen.queryByRole('link', { name: 'Download it again' })).toBeNull();
  });

  it('says nothing about "already running" while the backup reads', async () => {
    let finish;
    flasher.backup.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);

    await user.click(screen.getByRole('button', { name: 'Read the current firmware' }));
    const reading = await screen.findByRole('button', { name: /Reading/ });
    expect(reading.disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Write the firmware' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Read the chip' }).disabled).toBe(true);
    expect(document.body.textContent).not.toMatch(/already running/i);
    // Every aria-describedby still points at an element that exists.
    for (const el of document.querySelectorAll('[aria-describedby]')) {
      for (const id of el.getAttribute('aria-describedby').split(' ')) {
        expect(document.getElementById(id), id).not.toBeNull();
      }
    }

    await act(async () => finish(new Uint8Array(16)));
    await screen.findByRole('link', { name: 'Download it again' });
  });

  it('moves focus to the failure panel, which sits above step 1', async () => {
    flasher.backup.mockRejectedValue(new FlasherError('No serial data received.', FLASH_ERROR_CODES.BACKUP_FAILED));
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);

    await user.click(screen.getByRole('button', { name: 'Read the current firmware' }));
    await screen.findByText('No serial data received.');
    const alert = screen.getAllByRole('alert').find(node => node.textContent.includes('No serial data received.'));
    await waitFor(() => expect(alert.contains(document.activeElement)).toBe(true));
    expect(document.activeElement.tagName).toBe('H2');
  });

  it('keeps the flasher log inside a closed disclosure', () => {
    renderWithIntl(<FirmwareWizard />);
    const log = screen.getByRole('log', { hidden: true });
    const details = log.closest('details');
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
    expect(details.querySelector('summary').textContent).toBe('Flasher output');
  });

  async function writeArchive(user) {
    await toChip(user);
    await user.click(screen.getByRole('checkbox', { name: /Read a backup of the current firmware first/ }));
    await user.upload(screen.getByLabelText(/firmware archive/i), archiveFile());
    await screen.findByText('2.42');
    await user.click(screen.getByRole('checkbox', { name: /I accept that flashing/ }));
    await user.click(screen.getByRole('button', { name: 'Write the firmware' }));
  }

  it('moves focus to the after-flash steps, which name both USB and Bluetooth Ad hoc', async () => {
    const { user } = renderWithIntl(<FirmwareWizard />);
    await writeArchive(user);

    const heading = await screen.findByRole('heading', { name: /Firmware installed/ });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    const panel = heading.closest('section');
    expect(panel.textContent).toContain('Switch the radio off and on.');
    const bold = [...panel.querySelectorAll('strong')].map(node => node.textContent);
    expect(bold).toEqual(expect.arrayContaining(['USB Port → Ad hoc', 'Bluetooth → Ad hoc']));
  });

  it('shows the after-flash steps when only the automatic restart failed', async () => {
    flasher.write.mockRejectedValue(new FlasherError('no reset', FLASH_ERROR_CODES.RESET_FAILED));
    const { user } = renderWithIntl(<FirmwareWizard />);
    await writeArchive(user);

    await screen.findByText('no reset');
    expect(screen.getByRole('heading', { name: /Firmware installed/ })).toBeTruthy();
  });

  it('shows no after-flash steps after a failed write', async () => {
    flasher.write.mockRejectedValue(new FlasherError('cut off', FLASH_ERROR_CODES.WRITE_FAILED));
    const { user } = renderWithIntl(<FirmwareWizard />);
    await writeArchive(user);

    await screen.findByText('cut off');
    await act(async () => {});
    expect(screen.queryByRole('heading', { name: /Firmware installed/ })).toBeNull();
  });
});

// jsdom does not compute CSS modules, so the Write button's colours are pinned
// on the source: the measured contrast lives in the stylesheet's comment.
describe('FirmwareWizard Write button styles', () => {
  it('keeps white text on the red and a visible border while disabled', async () => {
    const { readFileSync } = await import('node:fs');
    const scss = readFileSync('src/components/FirmwareWizard/FirmwareWizard.module.scss', 'utf8')
      .replace(/\/\/.*$/gm, '');
    const blocks = [...scss.matchAll(/^\.danger \{([\s\S]*?)^\}/gm)].map(m => m[1]);
    const coloured = blocks.find(body => body.includes('background-color: $danger'));
    expect(coloured).toBeDefined();
    expect(coloured).toMatch(/^\s{2}color: var\(--color-fg-on-danger\);/m);
    expect(coloured).toMatch(/&\[disabled\] \{\s*border-color: var\(--color-border-strong\);/);
  });
});
