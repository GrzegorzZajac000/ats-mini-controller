// App code (not a port).
// The installer's telemetry and its help copy, driven through the real
// component with the flasher replaced and track() recorded:
//   - flow_step: each step reached once, then 'done' after a write;
//   - flow_abandon exit 'leave' when the wizard unmounts mid-flow (in-app);
//   - app_error kind 'flasher' with the failure code and never its message;
//   - a busy port (PORT_BUSY) names the other tab instead of the cable;
//   - no handshake (CONNECT_FAILED) links to forcing programming mode by hand;
//   - what "Read the chip" does to the radio, and how to get it back.
// The friction tracker is real; only the one door to Google is mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { renderWithIntl } from '../../../tests/utils/render';
import help from '@/i18n/messages/en/HelpFirmware.json';
import page from '@/i18n/messages/en/FirmwarePage.json';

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

const { track } = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock('@/analytics/track', async importOriginal => ({ ...(await importOriginal()), track }));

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

const calls = name => track.mock.calls.filter(([event]) => event === name).map(([, params]) => params);

beforeEach(() => {
  track.mockReset();
  flasher.connect.mockResolvedValue({ chip: 'ESP32-S3', psramCap: 2, psramVendor: 'AP', features: [] });
  flasher.backup.mockResolvedValue(new Uint8Array(4096));
  flasher.write.mockResolvedValue(undefined);
  flasher.disconnect.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'serial', {
    configurable: true,
    value: { requestPort: vi.fn(async () => ({ id: 'port' })) },
  });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
  URL.createObjectURL = vi.fn(() => 'blob:backup');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete navigator.serial;
});

const pickPort = user => user.click(screen.getByRole('button', { name: "Select the radio's USB port" }));

async function toChip(user) {
  await pickPort(user);
  await user.click(await screen.findByRole('button', { name: 'Read the chip' }));
  await screen.findByText('ESP32-S3');
}

async function writeArchive(user) {
  await toChip(user);
  await user.click(screen.getByRole('checkbox', { name: /Read a backup of the current firmware first/ }));
  await user.upload(screen.getByLabelText(/firmware archive/i), archiveFile());
  await screen.findByText('2.42');
  await user.click(screen.getByRole('checkbox', { name: /I accept that flashing/ }));
  await user.click(screen.getByRole('button', { name: 'Write the firmware' }));
  await screen.findByRole('heading', { name: /Firmware installed/ });
}

describe('FirmwareWizard funnel (flow_step)', () => {
  it('reports each step reached once, in order, and done after the write', async () => {
    const { user } = renderWithIntl(<FirmwareWizard />);
    expect(calls('flow_step')).toEqual([]); // step 1 is the page view itself

    await writeArchive(user);
    const steps = calls('flow_step');
    for (const params of steps) expect(params.flow).toBe('firmware_wizard');
    const names = steps.map(p => p.step);
    expect(new Set(names).size).toBe(names.length); // no step twice
    expect(names[0]).toBe('2');
    expect(names.at(-1)).toBe('done');
    const numbers = names.slice(0, -1).map(Number);
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    expect(numbers).toContain(3);
    expect(numbers).toContain(5);
  });

  it('sends nothing new when a re-detect goes back a step', async () => {
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    const before = calls('flow_step').length;
    await user.click(screen.getByRole('button', { name: 'Read the chip' }));
    await screen.findByText('ESP32-S3');
    expect(calls('flow_step')).toHaveLength(before);
  });

  it('keeps data-flow and the open step on the root for the pagehide scan', async () => {
    const { user, container } = renderWithIntl(<FirmwareWizard />);
    const root = container.querySelector('[data-flow="firmware_wizard"]');
    expect(root.getAttribute('data-track-area')).toBe('firmware');
    expect(root.hasAttribute('data-flow-step')).toBe(false);
    await pickPort(user);
    await waitFor(() => expect(root.getAttribute('data-flow-step')).toBe('2'));
  });
});

describe('FirmwareWizard in-app exit (flow_abandon, exit leave)', () => {
  it('reports the open step once when it unmounts mid-flow', async () => {
    const { user, unmount } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    expect(calls('flow_abandon')).toEqual([]);
    unmount();
    expect(calls('flow_abandon')).toEqual([{ flow: 'firmware_wizard', step: '3', exit: 'leave' }]);
  });

  it('reports nothing without a port', () => {
    const { unmount } = renderWithIntl(<FirmwareWizard />);
    unmount();
    expect(calls('flow_abandon')).toEqual([]);
  });

  it('reports nothing after a finished write', async () => {
    const { user, unmount } = renderWithIntl(<FirmwareWizard />);
    await writeArchive(user);
    unmount();
    expect(calls('flow_abandon')).toEqual([]);
  });
});

describe('FirmwareWizard failures (app_error kind flasher)', () => {
  it('sends the failure code, never its message', async () => {
    // A message as a flasher error can carry it: an archive-supplied name.
    const secret = 'ats-mini-v2.42-MY-SECRET-ROOT/';
    flasher.connect.mockRejectedValue(new FlasherError(`Failed: ${secret}`, FLASH_ERROR_CODES.CONNECT_FAILED));
    const { user } = renderWithIntl(<FirmwareWizard />);
    await pickPort(user);
    await user.click(await screen.findByRole('button', { name: 'Read the chip' }));
    await screen.findByText(help.errors.CONNECT_FAILED);

    const errors = calls('app_error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ kind: 'flasher', code: 'CONNECT_FAILED' });
    expect(Object.keys(errors[0]).sort()).toEqual(['build', 'code', 'kind', 'route']);
    expect(errors[0].route).toBe(`${window.location.origin}${window.location.pathname}`);
    expect(JSON.stringify(track.mock.calls)).not.toContain('SECRET');
  });

  it('sends one report per failure, also for a failed archive', async () => {
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    await user.upload(screen.getByLabelText(/firmware archive/i), new File(['not a zip'], 'x.zip', { type: 'application/zip' }));
    await screen.findByText(help.errors.NOT_A_ZIP);
    expect(calls('app_error').map(p => p.code)).toEqual(['NOT_A_ZIP']);
  });
});

describe('FirmwareWizard failed backup (BACKUP_FAILED)', () => {
  it('drops the chip session, so nothing (write or another backup) runs on a broken read', async () => {
    // A failed readFlash leaves the stub mid-stream: the session is unusable.
    // Before the fix the page kept chipInfo, so Backup could be pressed again
    // straight away, and turning the backup off unlocked Write on that session.
    flasher.backup.mockRejectedValue(new FlasherError('Reading back failed: Timeout', FLASH_ERROR_CODES.BACKUP_FAILED));
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    await user.click(screen.getByRole('button', { name: page.steps.write.backupAction }));
    await screen.findByText(help.errors.BACKUP_FAILED);

    expect(screen.queryByText('ESP32-S3')).toBeNull();
    expect(screen.getByRole('button', { name: page.steps.write.backupAction })).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /Read a backup of the current firmware first/ }));
    expect(screen.getByRole('button', { name: 'Write the firmware' })).toBeDisabled();
    // Reading the chip again starts a fresh session on the same port.
    expect(screen.getByRole('button', { name: 'Read the chip' })).toBeEnabled();
  });
});

describe('FirmwareWizard raw image dropped as an archive (NOT_A_ZIP)', () => {
  // The release page lists ats-mini.ino.merged.bin and ats-mini.ino.bin beside
  // the .zip, and a drop or "All files" in the picker gets past `accept`. Such
  // a file is a valid image for the raw option: say so instead of only
  // "download the .zip".
  function espImage({ appAt }) {
    const bytes = new Uint8Array(appAt + 64);
    bytes[0] = 0xe9;
    bytes[appAt] = 0xe9;
    new DataView(bytes.buffer).setUint32(appAt + 32, 0xabcd5432, true);
    return bytes;
  }

  it.each([
    ['merged image', 'ats-mini.ino.merged.bin', 0x10000],
    ['app image', 'ats-mini.ino.bin', 0],
  ])('%s: points at the raw-image option', async (_label, name, appAt) => {
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    const input = screen.getByLabelText(/firmware archive/i);
    // user.upload honours `accept`; a drop does not, so bypass it here.
    input.removeAttribute('accept');
    await user.upload(input, new File([espImage({ appAt })], name));
    const body = await screen.findByText(help.errors.NOT_A_ZIP_RAW);
    expect(body.closest('[role="alert"]')).not.toBeNull();
    expect(calls('app_error').map(p => p.code)).toEqual(['NOT_A_ZIP']);
  });

  it('any other file keeps the plain advice', async () => {
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    await user.upload(screen.getByLabelText(/firmware archive/i), new File(['<html>'], 'x.zip', { type: 'application/zip' }));
    await screen.findByText(help.errors.NOT_A_ZIP);
    expect(screen.queryByText(help.errors.NOT_A_ZIP_RAW ?? '\u0000')).toBeNull();
  });

  it.each(['en', 'pl', 'de', 'it'])('%s: the advice names the raw-image option', async locale => {
    const messages = (await import(`@/i18n/messages/${locale}/FirmwarePage.json`)).default;
    const helpMessages = (await import(`@/i18n/messages/${locale}/HelpFirmware.json`)).default;
    expect(helpMessages.errors.NOT_A_ZIP_RAW).toContain(messages.steps.load.rawToggle);
  });
});

describe('FirmwareWizard flat archive (NO_ROOT_DIR)', () => {
  // A release unpacked and zipped again without its folder: the version and
  // variant are gone, so the refusal stays, but the message must say what to
  // do next, naming the real controls (step 3's list, the raw-image option).
  function flatArchiveFile() {
    const fill = (byte, len) => new Uint8Array(len).fill(byte);
    const blob = storedZip([
      { name: 'ats-mini.ino.merged.bin', data: fill(0xff, 512) },
      { name: 'ats-mini.ino.partitions.bin', data: fill(0xaa, 3072) },
      { name: 'ats-mini.ino.bootloader.bin', data: fill(0xbb, 19968) },
      { name: 'ats-mini.ino.bin', data: fill(0xcc, 4096) },
    ]);
    return new File([blob], 'Archive.zip', { type: 'application/zip' });
  }

  it('refuses it and tells the user how to get a usable file', async () => {
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    await user.upload(screen.getByLabelText(/firmware archive/i), flatArchiveFile());
    const body = await screen.findByText(help.errors.NO_ROOT_DIR);
    expect(body.closest('[role="alert"]')).not.toBeNull();
    expect(calls('app_error').map(p => p.code)).toEqual(['NO_ROOT_DIR']);
    expect(help.errors.NO_ROOT_DIR).toMatch(/without unpacking/);
  });

  it.each(['en', 'pl', 'de', 'it'])('%s: the advice names the step-3 list and the raw-image option', async locale => {
    const messages = (await import(`@/i18n/messages/${locale}/FirmwarePage.json`)).default;
    const helpMessages = (await import(`@/i18n/messages/${locale}/HelpFirmware.json`)).default;
    expect(helpMessages.errors.NO_ROOT_DIR).toContain(messages.steps.load.rawToggle);
    expect(helpMessages.errors.NO_ROOT_DIR).toContain(messages.steps.download.title);
  });
});

describe('FirmwareWizard foreign root folder (UNRECOGNISED_ROOT)', () => {
  // One folder, but not named like a release asset: GitHub's "Source code
  // (zip)" (ats-mini-2.38/), a repository downloaded as ZIP (ats-mini-main/),
  // a renamed copy. The variant cannot be read, so the refusal stays, but the
  // message must say what to do next with the real controls.
  function foreignRootFile(root) {
    const fill = (byte, len) => new Uint8Array(len).fill(byte);
    const blob = storedZip([
      { name: root },
      { name: `${root}ats-mini.ino.merged.bin`, data: fill(0xff, 512) },
      { name: `${root}ats-mini.ino.partitions.bin`, data: fill(0xaa, 3072) },
      { name: `${root}ats-mini.ino.bootloader.bin`, data: fill(0xbb, 19968) },
      { name: `${root}ats-mini.ino.bin`, data: fill(0xcc, 4096) },
    ]);
    return new File([blob], 'ats-mini.zip', { type: 'application/zip' });
  }

  it.each(['ats-mini-2.38/', 'ats-mini-main/'])('refuses %s and tells the user how to get a usable file', async root => {
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    await user.upload(screen.getByLabelText(/firmware archive/i), foreignRootFile(root));
    const body = await screen.findByText(help.errors.UNRECOGNISED_ROOT);
    expect(body.closest('[role="alert"]')).not.toBeNull();
    expect(calls('app_error').map(p => p.code)).toEqual(['UNRECOGNISED_ROOT']);
    expect(help.errors.UNRECOGNISED_ROOT).toMatch(/Source code/);
  });

  it.each(['en', 'pl', 'de', 'it'])('%s: the advice names the step-3 list, GitHub\'s source archive and the raw-image option', async locale => {
    const messages = (await import(`@/i18n/messages/${locale}/FirmwarePage.json`)).default;
    const helpMessages = (await import(`@/i18n/messages/${locale}/HelpFirmware.json`)).default;
    expect(helpMessages.errors.UNRECOGNISED_ROOT).toContain(messages.steps.load.rawToggle);
    expect(helpMessages.errors.UNRECOGNISED_ROOT).toContain(messages.steps.download.title);
    expect(helpMessages.errors.UNRECOGNISED_ROOT).toContain('Source code');
  });
});

describe('FirmwareWizard more than one top-level item (MULTIPLE_ROOTS)', () => {
  const ROOT = 'ats-mini-v2.38-ospi/';
  function releaseWith(...extra) {
    const fill = (byte, len) => new Uint8Array(len).fill(byte);
    const blob = storedZip([
      { name: ROOT },
      { name: `${ROOT}ats-mini.ino.merged.bin`, data: fill(0xff, 512) },
      { name: `${ROOT}ats-mini.ino.partitions.bin`, data: fill(0xaa, 3072) },
      { name: `${ROOT}ats-mini.ino.bootloader.bin`, data: fill(0xbb, 19968) },
      { name: `${ROOT}ats-mini.ino.bin`, data: fill(0xcc, 4096) },
      ...extra.map(name => ({ name, data: fill(0, 82) })),
    ]);
    return new File([blob], 'ats-mini.zip', { type: 'application/zip' });
  }

  it('refuses a stray file and tells the user how to get a usable archive', async () => {
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    await user.upload(screen.getByLabelText(/firmware archive/i), releaseWith('README.txt'));
    const body = await screen.findByText(help.errors.MULTIPLE_ROOTS);
    expect(body.closest('[role="alert"]')).not.toBeNull();
    expect(calls('app_error').map(p => p.code)).toEqual(['MULTIPLE_ROOTS']);
  });

  it('takes a release re-zipped by Finder without an error', async () => {
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    await user.upload(screen.getByLabelText(/firmware archive/i), releaseWith(`__MACOSX/${ROOT}._ats-mini.ino.bin`, '.DS_Store'));
    expect((await screen.findAllByText(/2\.38/)).length).toBeGreaterThan(0);
    expect(calls('app_error')).toEqual([]);
  });

  it.each(['en', 'pl', 'de', 'it'])('%s: the advice names the step-3 list', async locale => {
    const messages = (await import(`@/i18n/messages/${locale}/FirmwarePage.json`)).default;
    const helpMessages = (await import(`@/i18n/messages/${locale}/HelpFirmware.json`)).default;
    expect(helpMessages.errors.MULTIPLE_ROOTS).toContain(messages.steps.download.title);
  });
});

// Every page's HTML carries every FirmwarePage string (the locale layout's
// provider has no `messages` filter), so advice shown only after a failure
// lives in the lazy HelpFirmware namespace. errors.UNKNOWN stays: it is the
// fallback while, or if, the help chunk does not load.
describe('FirmwareWizard failure copy lives in HelpFirmware', () => {
  it.each(['en', 'pl', 'de', 'it'])('%s: FirmwarePage keeps only errors.UNKNOWN', async locale => {
    const messages = (await import(`@/i18n/messages/${locale}/FirmwarePage.json`)).default;
    expect(Object.keys(messages.errors)).toEqual(['UNKNOWN']);
    expect(messages.steps.connect.error).toBeUndefined();
  });

  it('a refused port picker shows its own advice, not errors.UNKNOWN', async () => {
    const denied = Object.assign(new Error('Blocked by permissions policy'), { name: 'SecurityError' });
    navigator.serial.requestPort.mockRejectedValueOnce(denied);
    const { user } = renderWithIntl(<FirmwareWizard />);
    await pickPort(user);
    const body = await screen.findByText(help.connectError);
    expect(body.closest('[role="alert"]')).not.toBeNull();
    expect(screen.getByText('Blocked by permissions policy')).toBeTruthy();
  });
});

describe('FirmwareWizard busy port (PORT_BUSY)', () => {
  async function readChipFailing(holder) {
    const error = new FlasherError('The serial port could not be opened: Failed to open serial port.', FLASH_ERROR_CODES.PORT_BUSY);
    error.holder = holder;
    flasher.connect.mockRejectedValue(error);
    const { user } = renderWithIntl(<FirmwareWizard />);
    await pickPort(user);
    await user.click(await screen.findByRole('button', { name: 'Read the chip' }));
  }

  it.each([
    ['controller', help.portBusy.controller],
    ['installer', help.portBusy.installer],
    [null, help.errors.PORT_BUSY],
  ])('holder %s: names who has the port, not the cable', async (holder, text) => {
    await readChipFailing(holder);
    const body = await screen.findByText(text);
    expect(body.closest('[role="alert"]')).not.toBeNull();
    expect(document.body.textContent).not.toContain(help.errors.CONNECT_FAILED);
    expect(calls('app_error').map(p => p.code)).toEqual(['PORT_BUSY']);
    // The failure heading takes focus, never <body>.
    await waitFor(() => expect(document.activeElement.tagName).toBe('H2'));
  });
});

describe('FirmwareWizard no handshake (CONNECT_FAILED)', () => {
  it('points at forcing programming mode by hand, with a link to the steps', async () => {
    flasher.connect.mockRejectedValue(new FlasherError('Failed to connect to the device: Failed to connect with the device', FLASH_ERROR_CODES.CONNECT_FAILED));
    const { user } = renderWithIntl(<FirmwareWizard />);
    await pickPort(user);
    await user.click(await screen.findByRole('button', { name: 'Read the chip' }));
    const body = await screen.findByText(help.errors.CONNECT_FAILED);
    const region = body.closest('[role="alert"]');
    expect(region).not.toBeNull();
    const link = await screen.findByRole('link', { name: /recovery mode by hand/i });
    expect(region.contains(link)).toBe(true);
    expect(link.getAttribute('href')).toMatch(/\/guides\/firmware-backup-recovery#forcing-recovery-mode-by-hand$/);
    expect(calls('app_error').map(p => p.code)).toEqual(['CONNECT_FAILED']);
  });

  // Some boards have no BOOT button (the guide covers pads and GPIO0), so the
  // line must not make the button the only way; and it must name the real
  // step-2 button, so renaming the button without this line is caught.
  it.each(['en', 'pl', 'de', 'it'])('%s: names the real button and the boards without BOOT', async locale => {
    const pageMessages = (await import(`@/i18n/messages/${locale}/FirmwarePage.json`)).default;
    const helpMessages = (await import(`@/i18n/messages/${locale}/HelpFirmware.json`)).default;
    expect(helpMessages.connectFailedForce).toContain(pageMessages.steps.detect.action);
    expect(helpMessages.connectFailedForce).toMatch(/BOOT/);
    expect(helpMessages.connectFailedForce).not.toMatch(/(with the|przyciskiem|mit der|con il tasto) BOOT/);
  });
});

describe('FirmwareWizard: what Read the chip does to the radio', () => {
  it('says so in step 2 and, after the read, how to get the radio back', async () => {
    const { user } = renderWithIntl(<FirmwareWizard />);
    await screen.findByText(help.detectNote);
    expect(screen.queryByText(help.notInstalling)).toBeNull();

    await toChip(user);
    expect(await screen.findAllByText(help.notInstalling)).toHaveLength(1);

    await user.upload(screen.getByLabelText(/firmware archive/i), archiveFile());
    await screen.findByText('2.42');
    // Step 5: the write step says what follows a write instead.
    await act(async () => {});
    expect(screen.queryByText(help.notInstalling)).toBeNull();
  });
});

// Unplugging the radio kills the SerialPort object the wizard holds; a replug
// gives Chromium a NEW one. "Read the chip again" (what the PORT_BUSY help asks
// for after a replug) must open the new port, never the dead one: opening a
// dead port fails before a byte is sent and reads as PORT_BUSY again, forever.
describe('FirmwareWizard: the radio was unplugged and plugged back in', () => {
  const ids = { usbVendorId: 0x303a, usbProductId: 0x1001 };
  const makePort = name => Object.assign(new EventTarget(), { name, connected: true, getInfo: () => ids });

  function installSerial({ granted }) {
    const stale = makePort('stale');
    const serial = new EventTarget();
    serial.requestPort = vi.fn(async () => stale);
    serial.getPorts = vi.fn(async () => [stale, ...granted]);
    Object.defineProperty(navigator, 'serial', { configurable: true, value: serial });
    return { stale, serial };
  }

  function unplug(serial, port) {
    port.connected = false;
    const event = new Event('disconnect');
    Object.defineProperty(event, 'target', { value: port });
    serial.dispatchEvent(event);
  }

  it('reads the chip through the replugged port, not the dead one', async () => {
    const fresh = makePort('fresh');
    const { stale, serial } = installSerial({ granted: [fresh] });
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    expect(flasher.connect).toHaveBeenLastCalledWith(stale);

    act(() => unplug(serial, stale));
    await user.click(screen.getByRole('button', { name: 'Read the chip' }));
    await screen.findByText('ESP32-S3');
    expect(flasher.connect).toHaveBeenLastCalledWith(fresh);
    expect(serial.requestPort).toHaveBeenCalledTimes(1);
  });

  it('asks for the port again when the replugged radio is not granted', async () => {
    const { stale, serial } = installSerial({ granted: [] });
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);

    act(() => unplug(serial, stale));
    const picked = makePort('picked');
    serial.requestPort.mockResolvedValueOnce(picked);
    await user.click(screen.getByRole('button', { name: 'Read the chip' }));
    await screen.findByText('ESP32-S3');
    expect(serial.requestPort).toHaveBeenCalledTimes(2);
    expect(flasher.connect).toHaveBeenLastCalledWith(picked);
  });
});

// Everything that used to reach GA4 as 'UNKNOWN': the installer's own steps
// that fail outside FlasherService. Each gets a code of its own, so the
// counts say which step failed, and copy that says what to do.
describe('FirmwareWizard failures outside the flasher (no more UNKNOWN)', () => {
  it('a refused port picker reports PICKER_FAILED', async () => {
    const denied = Object.assign(new Error('Blocked by permissions policy'), { name: 'SecurityError' });
    navigator.serial.requestPort.mockRejectedValueOnce(denied);
    const { user } = renderWithIntl(<FirmwareWizard />);
    await pickPort(user);
    await screen.findByText(help.connectError);
    expect(calls('app_error').map(p => p.code)).toEqual(['PICKER_FAILED']);
  });

  it('a refused re-pick for an unplugged radio shows the picker advice, PICKER_FAILED', async () => {
    const lost = { id: 'old', connected: false };
    navigator.serial.requestPort.mockResolvedValueOnce(lost);
    const { user } = renderWithIntl(<FirmwareWizard />);
    await pickPort(user);
    const denied = Object.assign(new Error('Must be handling a user gesture'), { name: 'SecurityError' });
    navigator.serial.requestPort.mockRejectedValueOnce(denied);
    await user.click(await screen.findByRole('button', { name: 'Read the chip' }));
    const body = await screen.findByText(help.connectError);
    expect(body.closest('[role="alert"]')).not.toBeNull();
    expect(calls('app_error').map(p => p.code)).toEqual(['PICKER_FAILED']);
  });

  it('a file the browser cannot read says how to get a readable copy, FILE_UNREADABLE', async () => {
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    const file = archiveFile();
    file.arrayBuffer = () => Promise.reject(new DOMException('The requested file could not be read', 'NotReadableError'));
    await user.upload(screen.getByLabelText(/firmware archive/i), file);
    const body = await screen.findByText(help.errors.FILE_UNREADABLE);
    expect(body.closest('[role="alert"]')).not.toBeNull();
    expect(calls('app_error').map(p => p.code)).toEqual(['FILE_UNREADABLE']);
  });

  it.each(['en', 'pl', 'de', 'it'])('%s: FILE_UNREADABLE has copy', async locale => {
    const helpMessages = (await import(`@/i18n/messages/${locale}/HelpFirmware.json`)).default;
    expect(helpMessages.errors.FILE_UNREADABLE).toMatch(/\S/);
  });
});

describe('FirmwareWizard: download in one press', () => {
  // The archive as GitHub would list it, served by our own route.
  async function serve({ corrupt = false, digest = true, status = 200 } = {}) {
    const bytes = new Uint8Array(await archiveFile().arrayBuffer());
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const sha256 = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
    const releases = [{
      tag: 'v2.42', version: '2.42', publishedAt: '2026-10-01T00:00:00Z', url: 'https://github.com/x',
      assets: ['qspi', 'ospi'].map(variant => ({ name: `ats-mini-v2.42-${variant}.zip`, variant, kind: 'archive', url: 'https://github.com/x.zip', sha256: digest ? sha256 : null })),
    }];
    if (corrupt) bytes[40] ^= 1;
    vi.stubGlobal('fetch', vi.fn(async url => (String(url).includes('/api/firmware-file/')
      ? new Response(status === 200 ? bytes : '', { status })
      : new Response(JSON.stringify(releases), { status: 200 }))));
  }
  const button = () => screen.findByRole('button', { name: 'Download and load firmware 2.42' });

  it('fetches this radio’s build, checks it, loads it and moves focus to it; the write goes on from there', async () => {
    await serve();
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    await user.click(await button());
    const heading = await screen.findByRole('heading', { name: 'Archive contents' });
    expect(heading).toHaveFocus();
    expect(fetch).toHaveBeenCalledWith('/api/firmware-file/v2.42/ats-mini-v2.42-qspi.zip', expect.anything());
    expect(screen.getByText(/They match/)).toBeInTheDocument();
    // Nothing left to pick, and nothing written yet.
    expect(screen.queryByLabelText(/firmware archive/i)).toBeNull();
    expect(flasher.write).not.toHaveBeenCalled();

    await user.click(screen.getByRole('checkbox', { name: /Read a backup of the current firmware first/ }));
    await user.click(screen.getByRole('checkbox', { name: /I accept that flashing/ }));
    await user.click(screen.getByRole('button', { name: 'Write the firmware' }));
    expect(await screen.findByRole('heading', { name: /Firmware installed/ })).toHaveFocus();
    expect(flasher.write).toHaveBeenCalledOnce();
    expect(screen.getByRole('link', { name: 'Connect the radio to the app' })).toHaveAttribute('href', '/en');
  });

  it('a file that does not match its checksum is not loaded', async () => {
    await serve({ corrupt: true });
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    await user.click(await button());
    expect(await screen.findByText(help.errors.CHECKSUM_MISMATCH)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Archive contents' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Write the firmware' })).toBeDisabled();
    await waitFor(() => expect(calls('app_error').at(-1)).toMatchObject({ kind: 'flasher', code: 'CHECKSUM_MISMATCH' }));
  });

  it('a failed download says so, and the way by hand is still there', async () => {
    await serve({ status: 502 });
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    await user.click(await button());
    expect(await screen.findByText(help.errors.DOWNLOAD_FAILED)).toBeInTheDocument();
    expect(screen.getByLabelText(/firmware archive/i)).toBeInTheDocument();
  });

  it('removing the file brings the picker back', async () => {
    await serve();
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    await user.click(await button());
    await user.click(await screen.findByRole('button', { name: 'Remove this file' }));
    expect(screen.getByLabelText(/firmware archive/i)).toBeInTheDocument();
  });

  it.each([
    ['no checksum from GitHub', { digest: false }, 2],
    ['unknown hardware', {}, 0],
  ])('%s: no button, and the list by hand is open', async (_, options, psramCap) => {
    await serve(options);
    flasher.connect.mockResolvedValue({ chip: 'ESP32-S3', psramCap, psramVendor: 'AP', features: [] });
    const { user } = renderWithIntl(<FirmwareWizard />);
    await toChip(user);
    await waitFor(() => expect(screen.getByText('Other versions, or download the file by hand').closest('details')).toHaveAttribute('open'));
    expect(screen.queryByRole('button', { name: /^Download and load/ })).toBeNull();
    expect(screen.getByRole('link', { name: 'ats-mini-v2.42-qspi.zip' })).toBeInTheDocument();
  });
});
