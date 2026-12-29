import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeRadio, RADIO_SCENARIOS } from '../../e2e/support/fakeRadio.mjs';

// The Playwright suite drives the app against e2e/support/fakeRadio.mjs. A
// fake that drifts from the real protocol makes every browser test pass
// against a radio that does not exist, so this runs the SAME fake through the
// app's real ConnectionService, transports, WireDecoder and FirmwareDetector
// and checks the app understands it.
//
// Fresh modules per test: ConnectionService and EventBus are singletons, and a
// Monster confirmed in one test would otherwise stay the active profile.

let app;
let radio;

async function connect(scenario, { via = 'usb', frameMs = 20, baudRate, ...extra } = {}) {
  radio = installFakeRadio(window, { ...RADIO_SCENARIOS[scenario], frameMs, ...extra });
  vi.resetModules();
  const { default: connectionService } = await import('@/services/ConnectionService');
  const { default: eventBus } = await import('@/class/EventBus');
  const events = { serialLog: [], memorySlot: [], themeData: [], screenshotEnd: [], addLog: [], firmwareDetection: [] };
  for (const name of Object.keys(events)) eventBus.on(name, payload => events[name].push(payload));
  const ok = await connectionService.connect(via, baudRate ? { baudRate } : {});
  app = { connectionService, eventBus, events, ok };
  return app;
}

const until = (predicate, timeout = 2000) => vi.waitFor(() => {
  if (!predicate()) throw new Error('not yet');
}, { timeout, interval: 10 });

const lastFrame = () => app.events.serialLog.at(-1);

beforeEach(() => {
  delete navigator.serial;
  delete navigator.bluetooth;
});

afterEach(async () => {
  await app?.connectionService.disconnect().catch(() => {});
  app = null;
});

describe('fake ATS Mini against the real transports', () => {
  it('official 2.38 over USB: status frames parse and confirm the firmware', async () => {
    await connect('official238');
    expect(app.ok).toBe(true);
    await until(() => app.events.serialLog.length >= 2);
    expect(lastFrame()).toMatchObject({ version: 238, bandName: 'VHF', mode: 'FM', frequencyHz: 103900000, profileId: 'official' });
    await until(() => app.connectionService.detectorState?.status === 'confirmed');
  });

  it('opens the port the way the app asks, and records every write', async () => {
    await connect('official238');
    expect(radio.snapshot()).toMatchObject({ connectedVia: 'usb', baudRate: 115200 });
    await app.connectionService.writeRaw('V');
    await until(() => lastFrame()?.volume === 36);
    expect(radio.written()).toBe('V');
  });

  it('commands change the next frame the way the firmware does', async () => {
    await connect('official238');
    await until(() => app.events.serialLog.length > 0);
    for (const ch of 'BBBBBBBBB') await app.connectionService.writeRaw(ch, { paced: false });
    await until(() => lastFrame()?.bandName === '31M');
    expect(lastFrame()).toMatchObject({ mode: 'AM', frequencyHz: 9650000 });
    await app.connectionService.writeRaw('R', { paced: false });
    await until(() => lastFrame()?.frequencyHz === 9655000);
  });

  it('fast tune: F<hz>\\r moves the frequency inside the current band', async () => {
    await connect('official238');
    await until(() => app.events.serialLog.length > 0);
    await app.connectionService.writer.write(new TextEncoder().encode('F101100000\r'));
    await until(() => lastFrame()?.frequencyHz === 101100000);
    expect(lastFrame()).toMatchObject({ rssi: 35, snr: 18 });
  });

  it('memory: the dump parses, and an uploaded slot is echoed and kept', async () => {
    await connect('official238');
    await app.connectionService.sendCommand('showMemorySlots');
    await until(() => app.events.memorySlot.length === 3);
    expect(app.events.memorySlot.map(s => s.index)).toEqual([1, 2, 7]);
    expect(app.events.memorySlot[0]).toEqual({ index: 1, band: 'VHF', frequency: 145500000, mode: 'FM', name: '' });

    await app.connectionService.writer.write(new TextEncoder().encode('#05,31M,9580000,AM\r'));
    await until(() => app.events.memorySlot.some(s => s.index === 5 && s.frequency === 9580000));
    expect(radio.snapshot().memory.map(m => m.slot)).toEqual([1, 2, 5, 7]);
  });

  it('memory names (2.42): the dump carries them, a write sets, keeps and clears them', async () => {
    const memory = [{ slot: 1, band: 'VHF', hz: 145500000, mode: 'FM', name: 'Repeater' }, { slot: 2, band: 'MW1', hz: 999000, mode: 'AM' }];
    await connect('official242', { memory });
    await app.connectionService.sendCommand('showMemorySlots');
    await until(() => app.events.memorySlot.length === 2);
    expect(app.events.memorySlot.map(s => s.name)).toEqual(['Repeater', '']);

    const write = async line => app.connectionService.writer.write(new TextEncoder().encode(line));
    const nameOf = slot => radio.snapshot().memory.find(m => m.slot === slot)?.name;
    await write('#05,31M,9580000,AM,A,B c\r');
    await until(() => app.events.memorySlot.some(s => s.index === 5 && s.name === 'A,B c'));
    expect(nameOf(5)).toBe('A,B c');
    await write('#05,31M,9580000,AM\r');
    await until(() => app.events.memorySlot.filter(s => s.index === 5).length === 2);
    expect(nameOf(5)).toBe('A,B c');
    await write('#05,31M,9580000,AM,\r');
    await until(() => app.events.memorySlot.filter(s => s.index === 5).length === 3);
    expect(nameOf(5)).toBe('');
  });

  it('memory names before 2.42: a name field is refused, the slot left alone', async () => {
    await connect('official241');
    await app.connectionService.writer.write(new TextEncoder().encode('#05,31M,9580000,AM,BBC\r'));
    await until(() => app.events.addLog.some(e => /Expected newline/.test(e.message)));
    expect(radio.snapshot().memory.map(m => m.slot)).toEqual([1, 2, 7]);
  });

  it('2.43+ SSB: the frame carries the 28 kHz grid point plus BFO, and the app reads the exact Hz', async () => {
    await connect('official248', { bandName: '40M' });
    await until(() => lastFrame()?.bandName === '40M');
    const write = async line => app.connectionService.writer.write(new TextEncoder().encode(line));
    await write('F7153500\r');
    await until(() => lastFrame()?.frequencyHz === 7153500);
    expect(lastFrame()).toMatchObject({ version: 248, mode: 'LSB', frequency: 7140, bfo: 13500 });
    await write('F7166500\r');
    await until(() => lastFrame()?.frequencyHz === 7166500);
    expect(lastFrame()).toMatchObject({ frequency: 7168, bfo: -1500 });
    // LSB -> USB keeps the tuned Hz on 2.43+ (setMode reselects the band).
    await app.connectionService.writeRaw('M', { paced: false });
    await until(() => lastFrame()?.mode === 'USB');
    expect(lastFrame().frequencyHz).toBe(7166500);
  });

  it('2.43+ SSB: the top of the band is reachable to the Hz', async () => {
    await connect('official248', { bandName: '40M' });
    await until(() => lastFrame()?.bandName === '40M');
    await app.connectionService.writer.write(new TextEncoder().encode('F7300000\r'));
    await until(() => lastFrame()?.frequencyHz === 7300000);
    expect(lastFrame()).toMatchObject({ frequency: 7300, bfo: 0 });
    await app.connectionService.writer.write(new TextEncoder().encode('F7300001\r'));
    await until(() => app.events.addLog.some(e => /out of range for the current band/.test(e.message)));
    expect(radio.snapshot().frequencyHz).toBe(7300000);
  });

  it('2.43+ errors: a bad line is refused in the new parser\'s words and changes nothing', async () => {
    await connect('official248');
    const write = async line => app.connectionService.writer.write(new TextEncoder().encode(line));
    await write('#05,31M,9580000,AM,TOOLONGNAME\r');
    await until(() => app.events.addLog.some(e => /Invalid command argument/.test(e.message)));
    await write('#05,31M\r');
    await until(() => app.events.addLog.some(e => /Invalid command syntax/.test(e.message)));
    expect(radio.snapshot().memory.map(m => m.slot)).toEqual([1, 2, 7]);
    await write('#05,31M,9580000,AM,BBC\r');
    await until(() => radio.snapshot().memory.some(m => m.slot === 5 && m.name === 'BBC'));
  });

  it('2.47+ CAT mode: silence, then the CAT probe draws the Kenwood error reply and a CAT ask', async () => {
    await connect('officialCat');
    await until(() => app.events.firmwareDetection.some(d => d.evidence === 'cat'), 10_000);
    expect(app.events.firmwareDetection.map(d => d.evidence ?? d.type)).toEqual(['probe', 'silence', 'cat']);
    expect(radio.written()).toContain('?;');
    expect(app.events.serialLog).toEqual([]);
  }, 15_000);

  it('2.47+ CAT mode over Bluetooth: the same CAT ask', async () => {
    await connect('officialCat', { via: 'ble' });
    await until(() => app.events.firmwareDetection.some(d => d.evidence === 'cat'), 10_000);
  }, 15_000);

  it('Ad hoc with the log off: the CAT probe goes out, draws nothing, and the silence ask stands', async () => {
    await connect('official248', { streaming: false });
    await until(() => app.events.firmwareDetection.some(d => d.evidence === 'silence'), 10_000);
    await until(() => radio.written().includes('?;'));
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(app.events.firmwareDetection.some(d => d.evidence === 'cat')).toBe(false);
    expect(app.events.addLog.some(e => /Error|\?;/.test(e.message))).toBe(false);
    // And it still answers the nudge the app sends next.
    await app.connectionService.writeRaw('t', { paced: false });
    await until(() => app.events.serialLog.length > 0);
  }, 15_000);

  it('screenshot: the hex stream becomes a 320x170 BMP', async () => {
    await connect('official238');
    const { default: handleScreenshotData } = await import('@/functions/handleScreenshotData');
    app.connectionService.screenshotMode = true;
    await app.connectionService.sendCommand('screenshot');
    await until(() => app.events.screenshotEnd.length === 1, 4000);
    const dataUrl = handleScreenshotData(app.events.screenshotEnd[0]);
    expect(dataUrl).toMatch(/^data:image\/bmp;base64,/);
    const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), c => c.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    expect([view.getUint32(2, true), view.getInt32(18, true), view.getInt32(22, true)]).toEqual([108866, 320, 170]);
    expect(radio.snapshot().logOn).toBe(false);
  });

  it('screenshot: 2.41 sends `c` as a raw BMP, the same image as the hex `C`', async () => {
    await connect('official241');
    const { default: handleScreenshotData } = await import('@/functions/handleScreenshotData');
    const { bytesToBmpDataUrl } = await import('@/functions/bytesToBmpDataUrl');
    await until(() => lastFrame()?.version === 241);
    const framesBefore = app.events.serialLog.length;

    // The fake sends a status frame right before the image, as serialLoop
    // does when one is due: it must parse, not end up in the picture.
    app.connectionService.screenshotMode = 'binary';
    await app.connectionService.sendCommand('screenshotBinary');
    await until(() => app.events.screenshotEnd.length === 1, 4000);
    app.connectionService.screenshotMode = false;
    expect(radio.written()).toContain('c');
    expect(app.events.serialLog.length).toBeGreaterThan(framesBefore);
    const bytes = app.events.screenshotEnd[0];
    expect(bytes).toBeInstanceOf(Uint8Array);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect([bytes.length, view.getUint32(2, true), view.getInt32(18, true), view.getInt32(22, true)]).toEqual([108866, 108866, 320, 170]);
    expect(radio.snapshot().logOn).toBe(false);

    app.connectionService.screenshotMode = 'hex';
    await app.connectionService.sendCommand('screenshot');
    await until(() => app.events.screenshotEnd.length === 2, 4000);
    expect(bytesToBmpDataUrl(bytes)).toBe(handleScreenshotData(app.events.screenshotEnd[1]));
  });

  it('screenshot: 2.40 and older ignore `c`', async () => {
    await connect('official238');
    await until(() => app.events.serialLog.length > 0);
    await app.connectionService.writeRaw('c', { paced: false });
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(app.events.screenshotEnd).toHaveLength(0);
    expect(radio.snapshot().logOn).toBe(true);
  });

  it('theme: editor toggle, dump and set round-trip', async () => {
    await connect('official238');
    await app.connectionService.sendCommand('themeEditor');
    await app.connectionService.sendCommand('getTheme');
    await until(() => app.events.themeData.length === 1);
    expect(app.events.themeData[0]).toMatch(/^Color theme Default: (x[0-9A-F]{4}){44}$/);
  });

  it('BLE: the same frames arrive through Nordic UART notifications', async () => {
    await connect('official238', { via: 'ble' });
    expect(app.ok).toBe(true);
    await until(() => app.events.serialLog.length >= 2);
    expect(lastFrame()).toMatchObject({ version: 238, frequencyHz: 103900000 });
    await app.connectionService.writeRaw('v');
    await until(() => lastFrame()?.volume === 34);
  });

  it('Monster: its extended frame is recognised and confirms Monster', async () => {
    await connect('monster');
    await until(() => lastFrame()?.profileId === 'monster');
    await until(() => app.connectionService.detectorState?.status === 'confirmed');
  });

  it('official 2.33 reports the legacy firmware type', async () => {
    await connect('official233');
    await until(() => app.events.serialLog.length > 0);
    expect(lastFrame().version).toBe(233);
    const { FIRMWARE_TYPES, getFirmwareType } = await import('@/const/firmware');
    expect(getFirmwareType(lastFrame().version)).not.toBe(getFirmwareType(238));
    expect(Object.values(FIRMWARE_TYPES)).toContain(lastFrame().firmwareType);
  });

  it('a wrong line rate delivers bytes but never a status frame', async () => {
    await connect('baudMismatch');
    await new Promise(r => setTimeout(r, 200));
    expect(radio.snapshot().baudRate).toBe(115200);
    expect(app.events.serialLog).toEqual([]);
  });

  it('a cancelled picker and a failing open both leave the app disconnected', async () => {
    await connect('pickerCancel');
    expect(app.ok).toBe(false);
    await connect('openFails');
    expect(app.ok).toBe(false);
    expect(app.connectionService.connected).toBe(false);
  });

  it('unplugging mid-session is reported as a lost device', async () => {
    await connect('official238');
    const lost = [];
    app.eventBus.on('deviceLost', () => lost.push(true));
    await until(() => app.events.serialLog.length > 0);
    radio.unplug();
    await until(() => lost.length === 1);
  });
});

// How a Connect press ends before any status frame: a port another tab of
// this app holds, a port that frees itself a moment later, a chooser that
// could not open. Through the real ConnectionService and transports.
describe('fake ATS Mini: opening the port and the chooser', () => {
  let locks = null;
  const outcomes = ['usbConnectError', 'bleConnectError', 'connectPicked', 'connectDone'];

  async function press(scenario, { via = 'usb', ...extra } = {}) {
    radio = installFakeRadio(window, { ...RADIO_SCENARIOS[scenario], frameMs: 20, ...extra });
    vi.resetModules();
    const { default: connectionService } = await import('@/services/ConnectionService');
    const { default: eventBus } = await import('@/class/EventBus');
    const seen = [];
    for (const name of outcomes) eventBus.on(name, payload => seen.push([name, payload]));
    const ok = await connectionService.connect(via, {});
    app = { connectionService, eventBus, ok, events: {} };
    return { ok, seen, of: name => seen.filter(([n]) => n === name).map(([, p]) => p) };
  }

  async function foreignBeacon(role, device = 'usb:12346:4097') {
    const { createFakeLocks } = await import('../unit/helpers/fakeLocks');
    const { portLockName } = await import('@/services/portLock');
    locks = createFakeLocks();
    Object.defineProperty(navigator, 'locks', { value: locks.manager, configurable: true });
    locks.manager.request(portLockName({ family: 'ats', role, device, pageId: 'another-tab' }), { mode: 'shared' }, () => new Promise(() => {}));
  }

  afterEach(() => {
    delete navigator.locks;
    locks = null;
  });

  it('a port that frees itself a moment later connects on the same press, after exactly one more open', async () => {
    const run = await press('openFailsOnce');
    expect(run.ok).toBe(true);
    expect(radio.opens()).toBe(2);
    expect(run.of('usbConnectError')).toEqual([]);
    expect(run.of('connectPicked')).toEqual([{ transport: 'usb' }]);
  });

  it('a port that stays busy is opened twice, never a third time, and reported once', async () => {
    const run = await press('openFails');
    expect(run.ok).toBe(false);
    expect(radio.opens()).toBe(2);
    expect(run.of('usbConnectError')).toEqual([{ name: 'NetworkError', deviceKey: 'usb:12346:4097', stage: 'open' }]);
  });

  it('a port this app holds in another tab is named busy-tab, with no retry', async () => {
    await foreignBeacon('controller');
    const run = await press('openFails');
    expect(run.ok).toBe(false);
    expect(radio.opens()).toBe(1);
    expect(run.of('usbConnectError')).toEqual([{ name: 'busy-tab', deviceKey: 'usb:12346:4097', stage: 'open' }]);
  });

  it('the firmware installer in another tab is named busy-installer', async () => {
    await foreignBeacon('installer');
    const run = await press('openFails');
    expect(run.of('usbConnectError')).toEqual([{ name: 'busy-installer', deviceKey: 'usb:12346:4097', stage: 'open' }]);
    expect(radio.opens()).toBe(1);
  });

  it('a Bluetooth beacon in another tab does not explain a USB port that will not open', async () => {
    await foreignBeacon('controller', 'ble');
    const run = await press('openFails');
    expect(run.of('usbConnectError')).toEqual([{ name: 'NetworkError', deviceKey: 'usb:12346:4097', stage: 'open' }]);
    expect(radio.opens()).toBe(2);
  });

  it('a connected port holds this page\'s beacon, and disconnecting releases it', async () => {
    const { createFakeLocks } = await import('../unit/helpers/fakeLocks');
    locks = createFakeLocks();
    Object.defineProperty(navigator, 'locks', { value: locks.manager, configurable: true });
    const run = await press('official238');
    expect(run.ok).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(locks.held.map(lock => lock.name)).toEqual([expect.stringMatching(/^ats-mini-port\|ats\|controller\|usb:12346:4097\|/)]);
    await app.connectionService.disconnect();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(locks.held).toEqual([]);
  });

  it('a closed chooser is a cancel: no error, no pick', async () => {
    const run = await press('pickerCancel');
    expect(run.ok).toBe(false);
    expect(run.of('usbConnectError')).toEqual([]);
    expect(run.of('connectPicked')).toEqual([]);
    expect(radio.opens()).toBe(0);
  });

  it('Bluetooth with no adapter is an error with a fixed word, not a cancel', async () => {
    const run = await press('bleNoAdapter', { via: 'ble' });
    expect(run.ok).toBe(false);
    expect(run.of('bleConnectError')).toEqual([{ name: 'bt-no-adapter', stage: 'picker' }]);
  });

  it('USB in a browser without Web Serial ends as an error the card can explain', async () => {
    const run = await press('bleOnly');
    expect(run.ok).toBe(false);
    expect(run.of('usbConnectError')).toEqual([{ name: 'NotSupportedError', stage: 'api' }]);
  });
});
