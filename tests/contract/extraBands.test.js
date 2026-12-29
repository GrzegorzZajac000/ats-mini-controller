import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeRadio, RADIO_SCENARIOS } from '../../e2e/support/fakeRadio.mjs';

// Forks add bands after the official ones (RESONIK PL+, KR UI). The app walks
// the bands with relative presses, and the short way round the end of the
// official list lands on the wrong band there.

let svc;
let bus;
let radio;
let frames;
let slots;

const until = (predicate, timeout = 3000) => vi.waitFor(() => {
  if (!predicate()) throw new Error('not yet');
}, { timeout, interval: 10 });

async function connect(scenario, extra = {}) {
  radio = installFakeRadio(window, { ...RADIO_SCENARIOS[scenario], frameMs: 40, ...extra });
  vi.resetModules();
  ({ default: svc } = await import('@/services/ConnectionService'));
  ({ default: bus } = await import('@/class/EventBus'));
  frames = [];
  slots = [];
  bus.on('serialLog', frame => frames.push(frame));
  bus.on('memorySlot', slot => slots.push(slot));
  bus.on('command', ({ command }) => { svc.sendCommand(command); });
  expect(await svc.connect('usb')).toBe(true);
  await until(() => frames.length > 0);
  radio.clearWrites();
}

async function official() {
  const { getDevice, DEVICE_IDS } = await import('@/devices/registry');
  return getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
}

async function tune(hz, mode) {
  const { default: useTuning } = await import('@/hooks/useTuning');
  const profile = await official();
  const hook = renderHook(() => useTuning(true, frames.at(-1), vi.fn(), 'v234+', profile));
  return hook.result.current.tuneToFreqHz(hz, mode, { screenshot: false });
}

const presses = () => (radio.written().match(/[Bb]/g) ?? []).length;

beforeEach(() => { delete navigator.serial; delete navigator.bluetooth; });
afterEach(async () => { await svc?.disconnect().catch(() => {}); });

describe('a tune on a radio with bands past the official list', () => {
  // [from, target Hz, mode, band]: the short way round from the first three is
  // past the end of the list; the last three start on a band only the fork has.
  it.each([
    ['VHF', 27_100_000, 'AM', 'CB'],
    ['VHF', 14_200_000, 'USB', '20M'],
    ['CB', 98_000_000, 'FM', 'VHF'],
    ['CB-PL', 9_600_000, 'AM', '31M'],
    ['NVTX', 98_000_000, 'FM', 'VHF'],
    ['TIME', 27_100_000, 'AM', 'CB'],
  ])('from %s to %i Hz %s ends on %s', async (bandName, hz, mode, band) => {
    await connect('resonikPl', { bandName });
    expect(await tune(hz, mode)).toMatchObject({ ok: true });
    expect(radio.snapshot()).toMatchObject({ band, mode, frequencyHz: hz });
  }, 30_000);

  it('once such a band has been seen, the walk goes straight there', async () => {
    await connect('resonikPl', { bandName: 'CB-PL' });
    await svc.sendCommand('previousBand');
    await until(() => frames.at(-1).bandName === 'CB');
    radio.clearWrites();
    expect(await tune(98_000_000, 'FM')).toMatchObject({ ok: true });
    expect(presses()).toBe(27); // CB back to VHF, not one press forward into CB-PL
  }, 30_000);

  it('the official radio still takes the short way round', async () => {
    await connect('official248', { bandName: 'CB' });
    expect(await tune(98_000_000, 'FM')).toMatchObject({ ok: true });
    expect(radio.snapshot().band).toBe('VHF');
    expect(presses()).toBe(1);
  }, 30_000);
});

describe('the quick band buttons', () => {
  async function press(target) {
    const { renderHookWithIntl } = await import('../utils/render');
    const { default: useCommandSender } = await import('@/hooks/controls/useCommandSender');
    const { default: useSettingRoutes } = await import('@/hooks/controls/useSettingRoutes');
    const { BAND_ORDER } = await import('@/const/bands');
    const profile = await official();
    const capabilities = profile.resolveCapabilities(248);
    const { result } = renderHookWithIntl(() => {
      const sender = useCommandSender({ capabilities, profile, gate: { gateFull: false }, showToast: vi.fn() });
      return { busy: sender.busy, ...useSettingRoutes({ deviceStatus: frames.at(-1), capabilities, profile, ...sender }) };
    });
    act(() => result.current.handleBandChange(BAND_ORDER.findIndex(b => b.name === target)));
    await vi.waitFor(() => expect(result.current.busy).toBe(false), { timeout: 15_000, interval: 20 });
  }

  it.each([
    ['resonikPl', 'CB', '49M'],
    ['resonikPl', 'VHF', 'MW1'],
    ['resonikPl', 'VOLM', '49M'],
    ['official248', 'CB', 'VHF'],
  ])('%s: from %s to %s', async (scenario, from, to) => {
    await connect(scenario, { bandName: from });
    await press(to);
    expect(radio.snapshot().band).toBe(to);
  }, 30_000);

  it('a radio whose bands do not move is not pressed again and again', async () => {
    await connect('resonikPl', { bandName: 'CB' });
    svc.sendCommand = vi.fn(async () => true);
    await press('49M');
    expect(svc.sendCommand.mock.calls.length).toBeLessThan(60);
    expect(radio.snapshot().band).toBe('CB');
  }, 30_000);
});

describe('what the radio gives away', () => {
  it('a slot in a band of the fork is read, and marks the radio as a fork', async () => {
    await connect('resonikPl', { bandName: '31M', memory: [{ slot: 3, band: 'CB-PL', hz: 27_180_000, mode: 'AM', name: 'K19' }] });
    const { isKnownFork } = await import('@/const/radioTraits');
    expect(isKnownFork()).toBe(false);
    await svc.writeRaw('$');
    await until(() => slots.length > 0);
    expect(slots[0]).toMatchObject({ index: 3, band: 'CB-PL', frequency: 27_180_000, mode: 'AM', name: 'K19' });
    expect(isKnownFork()).toBe(true);
  });

  it('an official radio walked through every band never looks like a fork', async () => {
    await connect('official248', { bandName: 'VHF' });
    const { isKnownFork } = await import('@/const/radioTraits');
    for (let i = 0; i < 28; i++) {
      const { bandName, frequencyHz } = frames.at(-1);
      await svc.sendCommand('nextBand');
      await until(() => frames.at(-1).bandName !== bandName || frames.at(-1).frequencyHz !== frequencyHz);
    }
    expect(isKnownFork()).toBe(false);
  }, 20_000);
});
