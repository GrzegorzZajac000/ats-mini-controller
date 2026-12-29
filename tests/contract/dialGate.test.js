import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeRadio, RADIO_SCENARIOS } from '../../e2e/support/fakeRadio.mjs';
import eventBus from '@/class/EventBus';
import connectionService from '@/services/ConnectionService';
import { DialVolumeError } from '@/services/dialGuard';

// Official 2.49+ "Dial: Volume": the remote R/r turn the volume instead of the
// frequency. Against the real ConnectionService, transport and decoder and the
// e2e fake radio (volume 35 at start).

let radio;
const frames = [];
const onFrame = f => frames.push(f);
const until = (predicate, timeout = 3000) => vi.waitFor(() => { if (!predicate()) throw new Error('not yet'); }, { timeout, interval: 10 });
const dialWrites = () => radio.written().replace(/[^Rr]/g, '');
const settle = () => new Promise(r => setTimeout(r, 150));

async function connect(scenario) {
  delete navigator.serial;
  delete navigator.bluetooth;
  frames.length = 0;
  radio = installFakeRadio(window, { ...scenario, frameMs: 20 });
  eventBus.on('serialLog', onFrame);
  expect(await connectionService.connect('usb')).toBe(true);
  await until(() => frames.length > 0);
}

afterEach(async () => {
  await connectionService.disconnect().catch(() => {});
  eventBus.off('serialLog', onFrame);
});

describe('dial gate, radio dial on volume (2.50)', () => {
  beforeEach(() => connect(RADIO_SCENARIOS.officialDialVolume));

  it('notices after the first turn, refuses the next ones and puts the volume back', async () => {
    const states = [];
    const onState = s => states.push(s);
    eventBus.on('dialVolume', onState);
    expect(await connectionService.sendCommand('right')).not.toBe(false);
    await until(() => connectionService.dialVolume.tripped);
    expect(states.at(-1)?.tripped ?? connectionService.dialVolume.tripped).toBe(true);

    radio.clearWrites();
    expect(await connectionService.sendCommand('right')).toBe(false);
    expect(await connectionService.sendCommand('left')).toBe(false);
    await expect(connectionService.writeRaw('R')).rejects.toBeInstanceOf(DialVolumeError);
    await settle();
    expect(dialWrites()).toBe('');

    // Back where it was before the app's own turn.
    await until(() => radio.snapshot().volume === 35);
    await until(() => !connectionService.dialVolume.restoring);
    eventBus.off('dialVolume', onState);
  });

  it('a scan-like run of raw turns stops at the second one', async () => {
    await connectionService.writeRaw('R');
    await until(() => connectionService.dialVolume.tripped);
    await expect(connectionService.writeRaw('R')).rejects.toBeInstanceOf(DialVolumeError);
    expect(dialWrites()).toBe('R');
  });

  it('“the dial tunes again” lets turns through, and the radio really tunes once switched back', async () => {
    await connectionService.sendCommand('right');
    await until(() => connectionService.dialVolume.tripped);
    await until(() => radio.snapshot().volume === 35);
    radio.set({ dialVolume: false });
    const before = radio.snapshot().frequencyHz;
    connectionService.resetDialGuard();
    expect(connectionService.dialVolume.tripped).toBe(false);
    expect(await connectionService.sendCommand('right')).not.toBe(false);
    await until(() => radio.snapshot().frequencyHz !== before);
    await settle();
    expect(connectionService.dialVolume.tripped).toBe(false);
  });

  it('a disconnect forgets it', async () => {
    await connectionService.sendCommand('right');
    await until(() => connectionService.dialVolume.tripped);
    await connectionService.disconnect();
    expect(connectionService.dialVolume).toEqual({ tripped: false, restoring: false });
  });
});

describe('dial gate stays out of the way', () => {
  it('2.50 with the dial on tuning: turns tune, nothing trips', async () => {
    await connect(RADIO_SCENARIOS.official250);
    const before = radio.snapshot().frequencyHz;
    for (let i = 0; i < 3; i++) await connectionService.sendCommand('right');
    await until(() => radio.snapshot().frequencyHz !== before);
    await settle();
    expect(connectionService.dialVolume.tripped).toBe(false);
    expect(radio.snapshot().volume).toBe(35);
  });

  it('2.48 has no dial setting: the guard never applies', async () => {
    await connect({ ...RADIO_SCENARIOS.official248, dialVolume: true });
    const before = radio.snapshot().frequencyHz;
    await connectionService.sendCommand('right');
    await until(() => radio.snapshot().frequencyHz !== before);
    await settle();
    expect(connectionService.dialVolume.tripped).toBe(false);
  });
});
