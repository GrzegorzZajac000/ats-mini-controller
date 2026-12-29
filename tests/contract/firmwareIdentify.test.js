import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeRadio, RADIO_SCENARIOS } from '../../e2e/support/fakeRadio.mjs';

// Firmware identification against the e2e fake radio, through the app's real
// ConnectionService, transports, WireDecoder and FirmwareDetector (the same
// arrangement as fakeRadio.test.js). No React: the connect-time bootstrap
// ('$' and 't', useConnectionBootstrap) does not run here, so every 't' on
// the wire was sent by the code under test or by the test itself.
//
// Real timers: the silence verdict lands ~5 s after connect.

const CHOICE_KEY = 'ats-mini-firmware-profile:usb:12346:4097'; // the fake's USB ids, 0x303a:0x1001

let app;
let radio;

async function connect(scenario, { via = 'usb', frameMs = 20, ...extra } = {}) {
  radio = installFakeRadio(window, { ...RADIO_SCENARIOS[scenario], frameMs, ...extra });
  vi.resetModules();
  const { default: connectionService } = await import('@/services/ConnectionService');
  const { default: eventBus } = await import('@/class/EventBus');
  const events = { serialLog: [], memorySlot: [], firmwareDetection: [], connectDone: [], profileConfirmed: [] };
  for (const name of Object.keys(events)) eventBus.on(name, payload => events[name].push(payload));
  const ok = await connectionService.connect(via);
  app = { connectionService, eventBus, events, ok };
  return app;
}

// A second connection on the same service (and the same fake radio).
async function reconnect(via = 'usb') {
  await app.connectionService.disconnect();
  for (const list of Object.values(app.events)) list.length = 0;
  await app.connectionService.connect(via);
}

const until = (predicate, timeout = 2000) => vi.waitFor(() => {
  if (!predicate()) throw new Error('not yet');
}, { timeout, interval: 10 });

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const evidences = () => app.events.firmwareDetection.map(d => d.evidence ?? d.type);
const silenceAsk = () => until(() => app.events.firmwareDetection.some(d => d.evidence === 'silence'), 10_000);
const count = (text, ch) => [...text].filter(c => c === ch).length;
const stored = () => JSON.parse(localStorage.getItem(CHOICE_KEY));

beforeEach(() => {
  delete navigator.serial;
  delete navigator.bluetooth;
  localStorage.clear();
});

afterEach(async () => {
  await app?.connectionService.disconnect().catch(() => {});
  app = null;
  localStorage.clear();
});

describe('the silence verdict reaches the app before the answer to the CAT probe it causes', () => {
  // The fake BLE notifies inside the write, so the Kenwood reply to `?;` was
  // decided before the silence ask was even emitted. The banner showed CAT,
  // and the silence ask's grace timer then replaced it with "No reply".
  it('over Bluetooth, where the reply comes back inside the write', async () => {
    await connect('officialCat', { via: 'ble' });
    await until(() => evidences().includes('cat'), 10_000);
    const order = evidences();
    expect(order.indexOf('silence')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('silence')).toBeLessThan(order.indexOf('cat'));
    expect(app.events.firmwareDetection.at(-1).evidence).toBe('cat');
  }, 15_000);
});

describe('"Check again" on the no-reply banner (checkSilentRadio)', () => {
  it('2.47+: a radio switched to Ad hoc after the silence verdict is identified, streams and lists its memory', async () => {
    await connect('officialPortOff');
    await silenceAsk();

    // Still Off: nothing comes back. A press that sees no frame leaves the
    // log toggles even, so it changes nothing on the radio.
    expect(await app.connectionService.checkSilentRadio()).toBe('noReply');
    expect(count(radio.written(), 't') % 2).toBe(0);
    expect(app.connectionService.detectorState.status).toBe('candidate');

    // Ad hoc on. 2.47+ threw away what it was sent while Off, so the radio
    // stays silent until it is asked again: this is why the button exists.
    radio.set({ port: 'adhoc' });
    await sleep(600);
    expect(app.events.serialLog).toEqual([]);

    // The memory dump answers first and proves the firmware, so one toggle
    // switches the log on.
    radio.clearWrites();
    expect(await app.connectionService.checkSilentRadio()).toBe('identified');
    expect(app.connectionService.detectorState).toMatchObject({ status: 'confirmed', profileId: 'official' });
    await until(() => app.events.serialLog.length > 0);
    expect(app.events.memorySlot.map(s => s.index)).toEqual([1, 2, 7]);
    expect(count(radio.written(), 't')).toBe(1);
    expect(radio.snapshot().logOn).toBe(true);
  }, 25_000);

  it('2.47+: a radio with no saved memory slot is identified and streams too', async () => {
    // A new or fully flashed radio: USB Port is Off and every slot is empty,
    // so '$' draws nothing even once the port reads. Only 't' can answer.
    await connect('officialPortOff', { memory: [] });
    await silenceAsk();
    radio.set({ port: 'adhoc' });
    await sleep(600);
    expect(app.events.serialLog).toEqual([]);

    radio.clearWrites();
    expect(await app.connectionService.checkSilentRadio()).toBe('identified');
    expect(app.connectionService.detectorState).toMatchObject({ status: 'confirmed', profileId: 'official' });
    expect(radio.snapshot().logOn).toBe(true);
    expect(count(radio.written(), 't')).toBe(1);
    await until(() => app.events.serialLog.length > 1);
    expect(radio.snapshot().logOn).toBe(true);
  }, 20_000);

  it('2.34–2.46: a press while the port is still Off leaves the queued nudge to switch the log on', async () => {
    // Below 2.47 what arrives while Off probably waits and runs once Ad hoc
    // is chosen. The app's own nudge ('t') is already queued then, so the
    // toggles a press adds must come in pairs, or the log ends up off.
    await connect('official238PortOff');
    await silenceAsk();
    await app.connectionService.sendCommand('toggleLog'); // what the bootstrap sends in this state
    expect(await app.connectionService.checkSilentRadio()).toBe('noReply');
    expect(count(radio.written(), 't') % 2).toBe(1);

    radio.set({ port: 'adhoc' });
    await until(() => app.events.serialLog.length > 0);
    await sleep(200);
    expect(radio.snapshot().logOn).toBe(true);
    expect(app.connectionService.detectorState).toMatchObject({ status: 'confirmed', profileId: 'official' });
  }, 25_000);

  it('2.34–2.46: the same holds for a radio with no saved memory slot', async () => {
    await connect('official238PortOff', { memory: [] });
    await silenceAsk();
    await app.connectionService.sendCommand('toggleLog');
    expect(await app.connectionService.checkSilentRadio()).toBe('noReply');

    radio.set({ port: 'adhoc' });
    await until(() => app.events.serialLog.length > 0);
    await sleep(200);
    expect(radio.snapshot().logOn).toBe(true);
  }, 20_000);

  it('sends no log toggle when the status stream starts by itself after the memory dump', async () => {
    await connect('officialPortOff');
    await silenceAsk();
    radio.set({ port: 'adhoc' });
    // The log comes on by itself (on 2.34–2.46 the queued nudge does this).
    setTimeout(() => radio.set({ streaming: true }), 100);
    expect(await app.connectionService.checkSilentRadio()).toBe('identified');
    expect(radio.written()).not.toContain('t');
    expect(radio.snapshot().logOn).toBe(true);
  }, 20_000);

  it('is refused, with nothing on the wire, unless the silence ask stands', async () => {
    // Before any verdict.
    await connect('officialPortOff');
    expect(await app.connectionService.checkSilentRadio()).toBe('refused');
    expect(radio.written()).toBe('');
    await app.connectionService.disconnect();

    // A radio that was identified.
    await connect('official248');
    await until(() => app.connectionService.detectorState?.status === 'confirmed');
    radio.clearWrites();
    expect(await app.connectionService.checkSilentRadio()).toBe('refused');
    expect(radio.written()).toBe('');
    await app.connectionService.disconnect();

    // A radio in CAT mode: it answered, and the fix is on its menu.
    await connect('officialCat');
    await until(() => evidences().includes('cat'), 10_000);
    radio.clearWrites();
    expect(await app.connectionService.checkSilentRadio()).toBe('refused');
    expect(radio.written()).toBe('');
  }, 30_000);

  it('a Berndt suspicion is refused too', async () => {
    await connect('berndt');
    await until(() => app.events.firmwareDetection.some(d => d.evidence === 'fingerprint'), 10_000);
    radio.clearWrites();
    expect(await app.connectionService.checkSilentRadio()).toBe('refused');
    expect(radio.written()).toBe('');
  }, 15_000);

  // A second caller (the banner remounted mid-check) gets the running check's
  // outcome, never a 'busy' it could wait on forever.
  it('runs one check at a time and shares its outcome', async () => {
    await connect('officialPortOff');
    await silenceAsk();
    const first = app.connectionService.checkSilentRadio();
    const second = app.connectionService.checkSilentRadio();
    expect(second).toBe(first);
    expect(await second).toBe('noReply');
    expect(await first).toBe('noReply');
    expect(count(radio.written(), '$')).toBe(1);
  }, 15_000);

  it('ends even when a write never completes', async () => {
    // A port that reads nothing can stop taking bytes once its buffer is full.
    await connect('officialPortOff');
    await silenceAsk();
    const real = app.connectionService.sendCommand.bind(app.connectionService);
    app.connectionService.sendCommand = name => (name === 'showMemorySlots' ? new Promise(() => {}) : real(name));
    expect(await app.connectionService.checkSilentRadio()).toBe('noReply');
    expect(count(radio.written(), 't') % 2).toBe(0);
    // And the button is free again.
    app.connectionService.sendCommand = real;
    expect(await app.connectionService.checkSilentRadio()).toBe('noReply');
  }, 25_000);

  it('ends quietly when the connection closes during a check', async () => {
    await connect('officialPortOff');
    await silenceAsk();
    const pending = app.connectionService.checkSilentRadio();
    await app.connectionService.disconnect();
    expect(await pending).toBe('closed');
  }, 15_000);
});

describe('a remembered Berndt choice due for a re-check is not reported as known at connect', () => {
  it('a due choice goes out without a profile; a recent one with it', async () => {
    localStorage.setItem(CHOICE_KEY, JSON.stringify({ profileId: 'berndt' }));
    await connect('officialSilent');
    expect(app.events.connectDone.at(-1)).toMatchObject({ ok: true, profileId: null });

    localStorage.setItem(CHOICE_KEY, JSON.stringify({ profileId: 'berndt', checkedAt: Date.now() }));
    await reconnect();
    expect(app.events.connectDone.at(-1)).toMatchObject({ ok: true, profileId: 'berndt' });
  }, 15_000);

  it('"It is still Berndt" reports the choice', async () => {
    localStorage.setItem(CHOICE_KEY, JSON.stringify({ profileId: 'berndt' }));
    await connect('officialSilent');
    await until(() => evidences().includes('recheck'), 10_000);
    expect(app.events.profileConfirmed).toEqual([]);
    app.connectionService.keepFirmwareChoice();
    expect(app.events.profileConfirmed.map(e => e.profileId)).toEqual(['berndt']);
    expect(Number.isFinite(stored().checkedAt)).toBe(true);
  }, 15_000);

  it('a Berndt radio that talks answers the re-check itself, and nothing is stored', async () => {
    localStorage.setItem(CHOICE_KEY, JSON.stringify({ profileId: 'berndt' }));
    await connect('berndt');
    await until(() => app.events.profileConfirmed.length > 0, 5000);
    expect(app.events.profileConfirmed.map(e => e.profileId)).toEqual(['berndt']);
    expect(evidences()).not.toContain('recheck');
    expect(stored()).toEqual({ profileId: 'berndt' });
    await sleep(1500);
    expect(app.events.profileConfirmed).toHaveLength(1);
  }, 15_000);
});

describe('"Actually, this is Berndt firmware" on the no-reply banner', () => {
  // The silence banner is what a stock radio with USB Port Off
  // shows. Confirmed Berndt from there and dated, the choice kept every ATS
  // Mini in the browser silent (Berndt never sends 't') for 30 days.
  it('is stored without a check time, so the next silent connection asks again', async () => {
    await connect('officialPortOff');
    await silenceAsk();
    expect(app.connectionService.confirmProfile('berndt', { provisional: true })).toBe(true);
    expect(stored()).toEqual({ profileId: 'berndt' });
    expect(app.events.profileConfirmed.at(-1)).toEqual({ profileId: 'berndt', provisional: true });

    await reconnect();
    expect(app.events.connectDone.at(-1)).toMatchObject({ ok: true, profileId: null });
    await until(() => evidences().includes('recheck'), 10_000);
  }, 25_000);

  it('a confirmation from a Berndt fingerprint keeps its check time and is trusted next time', async () => {
    await connect('berndt');
    await until(() => evidences().includes('fingerprint'), 10_000);
    expect(app.connectionService.confirmProfile('berndt')).toBe(true);
    expect(Number.isFinite(stored().checkedAt)).toBe(true);

    await reconnect();
    expect(app.events.connectDone.at(-1)).toMatchObject({ ok: true, profileId: 'berndt' });
  }, 20_000);
});
