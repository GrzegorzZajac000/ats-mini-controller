import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installFakeRadio, RADIO_SCENARIOS } from '../../e2e/support/fakeRadio.mjs';

// No path may turn the dial without bound. Official 2.33 has no F command, so
// a tune goes straight to the encoder cascade; with encoder keys the radio
// does not know ("Command not recognized") the cascade can never converge.
// It must stop at its press cap (ceil(|delta| / smallest step) * 2 + 20) and
// report a failure, not run until someone cancels it.

let svc;
let bus;

beforeEach(() => { delete navigator.serial; delete navigator.bluetooth; });
afterEach(async () => { await svc?.disconnect().catch(() => {}); });

it('a non-converging encoder cascade stops at the press cap and fails', async () => {
  const radio = installFakeRadio(window, { ...RADIO_SCENARIOS.official233, frameMs: 50, bandName: '41M' });
  vi.resetModules();
  ({ default: svc } = await import('@/services/ConnectionService'));
  ({ default: bus } = await import('@/class/EventBus'));
  const frames = [];
  bus.on('serialLog', f => frames.push(f));
  expect(await svc.connect('usb')).toBe(true);
  await vi.waitFor(() => { if (!frames.length) throw new Error('no frame'); }, { timeout: 3000 });
  const start = frames.at(-1);

  const { default: tuneToFrequency } = await import('@/functions/tuneToFrequency');
  const { getDevice, DEVICE_IDS } = await import('@/devices/registry');
  const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  const stuck = Object.create(official);
  Object.defineProperty(stuck, 'commands', { value: Object.freeze({ ...official.commands, left: 'x', right: 'y' }) });

  const deltaHz = 30_000; // inside 41M (7000-9000 kHz)
  const target = start.frequencyHz + deltaHz;
  const cap = Math.ceil(deltaHz / 1000) * 2 + 20; // AM smallest step: 1 kHz
  radio.clearWrites();
  const logs = [];
  bus.on('addLog', e => logs.push(e.message));
  const abortRef = { current: false };
  const bound = setTimeout(() => { abortRef.current = true; }, 50_000);
  const result = await tuneToFrequency(target, { writer: svc.writer }, {
    currentBand: '41M', currentFreqHz: start.frequencyHz, currentMode: 'AM', targetMode: 'AM',
    firmwareType: 'v233', profile: stuck, currentVersion: 233, abortRef,
  });
  clearTimeout(bound);

  const presses = (radio.written().match(/[xy]/g) || []).length;
  expect(abortRef.current).toBe(false); // ended on its own
  expect(result.success).toBe(false);
  expect(result.commandsSent).toBeLessThanOrEqual(cap);
  expect(presses).toBeGreaterThan(0);
  expect(presses).toBeLessThanOrEqual(cap + 12); // + step-size navigation presses (S/s are other keys)
  expect(logs.join('\n')).toMatch(/Stopped turning the dial/);
}, 90_000);
