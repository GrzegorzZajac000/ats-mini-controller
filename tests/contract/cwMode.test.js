import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeRadio, RADIO_SCENARIOS } from '../../e2e/support/fakeRadio.mjs';

// RESONIK's CW mode, through the real ConnectionService and decoder. The fake
// behaves like firmware v2.48-r9: CW comes after AM in the mode
// ring, and the status frame carries the frequency minus the CW tone.

let svc;
let bus;
let radio;
let frames;
let slots;

const until = (predicate, timeout = 3000) => vi.waitFor(() => {
  if (!predicate()) throw new Error('not yet');
}, { timeout, interval: 10 });

async function connect(scenario, extra = {}) {
  radio = installFakeRadio(window, { ...RADIO_SCENARIOS[scenario], frameMs: 60, ...extra });
  vi.resetModules();
  ({ default: svc } = await import('@/services/ConnectionService'));
  ({ default: bus } = await import('@/class/EventBus'));
  frames = [];
  slots = [];
  bus.on('serialLog', frame => frames.push(frame));
  bus.on('memorySlot', slot => slots.push(slot));
  expect(await svc.connect('usb')).toBe(true);
  await until(() => frames.length > 0);
}

/** Press a named command and wait for the frame that shows its effect. */
async function press(name, predicate) {
  await svc.sendCommand(name);
  await until(() => predicate(frames.at(-1)));
}

async function tune(hz, mode) {
  const { default: useTuning } = await import('@/hooks/useTuning');
  const { getDevice, DEVICE_IDS } = await import('@/devices/registry');
  const hook = renderHook(() => useTuning(true, frames.at(-1), vi.fn(), 'v234+', getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL)));
  return hook.result.current.tuneToFreqHz(hz, mode, { screenshot: false });
}

beforeEach(() => { delete navigator.serial; delete navigator.bluetooth; });
afterEach(async () => { await svc?.disconnect().catch(() => {}); });

describe('a radio with CW (RESONIK)', () => {
  it('keeps sending status in CW, on the frequency its own screen shows, whatever the filter', async () => {
    await connect('resonik248', { bandName: '40M' });
    await press('previousMode', f => f.mode === 'CW');
    const filters = new Set();
    for (let i = 0; i < 6; i++) {
      expect(frames.at(-1).frequencyHz).toBe(radio.snapshot().frequencyHz);
      filters.add(frames.at(-1).bandwidthIdx);
      const before = frames.at(-1).bandwidthIdx;
      await press('nextBandwidth', f => f.bandwidthIdx !== before);
    }
    expect(filters.size).toBe(6);
  });

  for (const from of ['LSB', 'USB', 'AM', 'CW']) {
    for (const to of ['LSB', 'USB', 'AM', 'CW']) {
      if (from === to) continue;
      it(`a recall from ${from} ends in ${to}`, async () => {
        await connect('resonik248', { bandName: '40M' });
        await press('previousMode', f => f.mode === 'CW'); // the app has now seen CW
        while (frames.at(-1).mode !== from) {
          const { mode } = frames.at(-1);
          await press('nextMode', f => f.mode !== mode);
        }
        expect(await tune(7_031_000, to)).toMatchObject({ ok: true });
        expect(radio.snapshot()).toMatchObject({ mode: to, frequencyHz: 7_031_000 });
      }, 20_000);
    }
  }

  it('AM to LSB is right before the app has seen CW', async () => {
    await connect('resonik248', { bandName: '41M' });
    expect(frames.at(-1).mode).toBe('AM');
    expect(await tune(7_131_000, 'LSB')).toMatchObject({ ok: true });
    expect(radio.snapshot()).toMatchObject({ mode: 'LSB', frequencyHz: 7_131_000 });
  }, 20_000);

  it('a CW slot is read, and is enough to know the radio has the mode', async () => {
    await connect('resonik248', { bandName: '41M', memory: [{ slot: 1, band: '40M', hz: 7_030_000, mode: 'CW', name: 'QRP' }] });
    await svc.sendCommand('getMemorySlots').catch(() => {});
    await svc.writeRaw('$');
    await until(() => slots.length > 0);
    expect(slots[0]).toMatchObject({ index: 1, band: '40M', frequency: 7_030_000, mode: 'CW', name: 'QRP' });
    expect(await tune(7_030_000, 'CW')).toMatchObject({ ok: true });
    expect(radio.snapshot()).toMatchObject({ mode: 'CW', frequencyHz: 7_030_000 });
  }, 20_000);
});

describe('a radio without CW (official)', () => {
  it('a CW target keeps the mode the radio is in', async () => {
    await connect('official248', { bandName: '40M' });
    expect(await tune(7_030_000, 'CW')).toMatchObject({ ok: true });
    expect(radio.snapshot()).toMatchObject({ mode: 'LSB', frequencyHz: 7_030_000 });
  }, 20_000);

  it('CW seen on one radio is forgotten on the next connection', async () => {
    await connect('resonik248', { bandName: '40M' });
    await press('previousMode', f => f.mode === 'CW');
    const { hasCwMode } = await import('@/const/radioTraits');
    expect(hasCwMode()).toBe(true);
    await svc.disconnect();
    radio.set({ streaming: false });
    await svc.connect('usb');
    expect(hasCwMode()).toBe(false);
  });
});
