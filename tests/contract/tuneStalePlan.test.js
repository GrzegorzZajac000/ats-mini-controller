import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeRadio, RADIO_SCENARIOS } from '../../e2e/support/fakeRadio.mjs';

// The same stale-plan family, through the
// edges the first contract file does not reach (paused frames, firmware
// without F, Monster units, mode early-exit, same-tick double start, wording).

let svc;
let bus;
let radio;
let frames;
let toasts;

async function connect(extra = {}) {
  radio = installFakeRadio(window, { ...RADIO_SCENARIOS.official241, frameMs: 500, ...extra });
  vi.resetModules();
  ({ default: svc } = await import('@/services/ConnectionService'));
  ({ default: bus } = await import('@/class/EventBus'));
  frames = [];
  bus.on('serialLog', frame => frames.push(frame));
  expect(await svc.connect('usb')).toBe(true);
}

const until = (predicate, timeout) => vi.waitFor(() => {
  if (!predicate()) throw new Error('not yet');
}, { timeout, interval: 20 });

async function mountTuning(status, deviceId = 'ATS_MINI_OFFICIAL') {
  const { default: useTuning } = await import('@/hooks/useTuning');
  const { getDevice, DEVICE_IDS } = await import('@/devices/registry');
  const profile = getDevice(DEVICE_IDS[deviceId]);
  toasts = vi.fn();
  return renderHook(() => useTuning(true, status, toasts, 'v234+', profile));
}

async function tune(hook, hz, mode, boundMs = 20_000) {
  const t0 = Date.now();
  let outcome = null;
  const running = hook.result.current.tuneToFreqHz(hz, mode, { screenshot: false, notify: false }).then(r => { outcome = r; });
  await until(() => outcome, boundMs).catch(() => {});
  const finished = outcome !== null;
  if (!finished) { hook.result.current.cancelTuning(); await running; }
  const written = radio.written();
  return {
    outcome, finished, ms: Date.now() - t0,
    wire: { F: (written.match(/F\d+\r?/g) || []), R: (written.match(/R/g) || []).length, r: (written.match(/r/g) || []).length, B: (written.match(/B/g) || []).length, b: (written.match(/b/g) || []).length, M: (written.match(/[Mm]/g) || []).length },
  };
}

beforeEach(() => { delete navigator.serial; delete navigator.bluetooth; });
afterEach(async () => { await svc?.disconnect().catch(() => {}); });

describe('fast-path radios (official 2.41)', () => {
  it('frames paused right after Next band, then the slot the radio was just on: F is sent anyway and the re-plan reaches it', async () => {
    await connect({ bandName: '31M' });
    await until(() => frames.at(-1)?.bandName === '31M', 3000);
    await svc.writer.write(new TextEncoder().encode('F9500000\r'));
    await until(() => frames.at(-1)?.frequencyHz === 9_500_000, 3000);
    const hook = await mountTuning(frames.at(-1)); // 31M 9500 AM

    await svc.sendCommand('nextBand'); // 41M
    radio.set({ streaming: false }); // an auto-capture silences the frames
    setTimeout(() => radio.set({ streaming: true }), 1500);
    radio.clearWrites();

    const run = await tune(hook, 9_500_000, 'AM');
    expect({ ok: run.outcome?.ok, band: radio.snapshot().band, hz: radio.snapshot().frequencyHz }).toEqual({ ok: true, band: '31M', hz: 9_500_000 });
    expect(run.wire.F.length).toBeGreaterThanOrEqual(2); // the first F (refused) was sent, not skipped
    expect(run.wire.R + run.wire.r).toBe(0);
  }, 40_000);

  it('a second tune started in the same tick is refused as busy', async () => {
    await connect({ bandName: '31M' });
    await until(() => frames.at(-1)?.bandName === '31M', 3000);
    const hook = await mountTuning(frames.at(-1));
    const first = hook.result.current.tuneToFreqHz(9_500_000, 'AM', { screenshot: false, notify: false });
    const second = await hook.result.current.tuneToFreqHz(9_450_000, 'AM', { screenshot: false, notify: false });
    expect(second).toEqual({ ok: false, reason: 'busy' });
    hook.result.current.cancelTuning();
    await first;
  }, 30_000);

  it('a mode that cannot be set does not hold the tune for the 4 s F wait: it ends early, not ok', async () => {
    await connect({ ...RADIO_SCENARIOS.official241, bandName: '31M', frameMs: 100 });
    await until(() => frames.at(-1)?.bandName === '31M', 3000);
    const { default: tuneToFrequency } = await import('@/functions/tuneToFrequency');
    const { getDevice, DEVICE_IDS } = await import('@/devices/registry');
    const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
    const stuck = Object.create(official);
    Object.defineProperty(stuck, 'commands', { value: Object.freeze({ ...official.commands, nextMode: 'x', previousMode: 'x' }) });
    const t0 = Date.now();
    // 9500.5 kHz in LSB; the radio stays in AM, where F lands on 9500 kHz: no match, wrong mode.
    const result = await tuneToFrequency(9_500_500, { writer: svc.writer }, {
      currentBand: '31M', currentFreqHz: frames.at(-1).frequencyHz, currentMode: 'AM', targetMode: 'LSB',
      firmwareType: 'v234+', profile: stuck, currentVersion: 241, abortRef: { current: false },
    });
    expect(result.success).toBe(false);
    expect(Date.now() - t0).toBeLessThan(5000); // two 4 s waits before the early exit
  }, 30_000);

  it('wording: a tune stopped on the wrong band says so, not "exact frequency may not be reachable"', async () => {
    await connect({ bandName: '41M' });
    await until(() => frames.at(-1)?.bandName === '41M', 3000);
    const { default: useTuning } = await import('@/hooks/useTuning');
    const { getDevice, DEVICE_IDS } = await import('@/devices/registry');
    const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
    const stuck = Object.create(official);
    Object.defineProperty(stuck, 'commands', { value: Object.freeze({ ...official.commands, nextBand: 'x', previousBand: 'x' }) });
    const showToast = vi.fn();
    const hook = renderHook(() => useTuning(true, { ...frames.at(-1), bandName: '31M', frequencyHz: 9_650_000 }, showToast, 'v234+', stuck));
    const outcome = await hook.result.current.tuneToFreqHz(9_500_000, 'AM', { screenshot: false });
    expect(outcome).toMatchObject({ ok: false, reason: 'partial', stopReason: 'band' });
    const text = showToast.mock.calls.map(c => c[0]).join('\n');
    expect(text).toMatch(/another band|other band/i);
    expect(text).not.toMatch(/Exact frequency may not be reachable/);
  }, 30_000);
});

describe('official 2.33 (no F command)', () => {
  it('Next band, then a recall of a 31M slot: the cascade does not spin on the wrong band', async () => {
    await connect({ ...RADIO_SCENARIOS.official233, bandName: '31M' });
    await until(() => frames.at(-1)?.bandName === '31M', 3000);
    const hook = await mountTuning(frames.at(-1));
    await svc.sendCommand('nextBand'); // 41M
    radio.clearWrites();
    const run = await tune(hook, 9_500_000, 'AM', 60_000);
    expect(run.finished).toBe(true);
    expect(run.ms).toBeLessThan(15_000);
    expect(run.wire.R + run.wire.r).toBeLessThan(400);
    expect({ band: radio.snapshot().band, hz: radio.snapshot().frequencyHz }).toEqual({ band: '31M', hz: 9_500_000 });
  }, 90_000);
});

describe('Monster', () => {
  it('a walk planned from a stale band is corrected before F: one F, in FM units, and tunedMode says FM', async () => {
    await connect({ ...RADIO_SCENARIOS.monster, bandName: '31M' });
    await until(() => frames.at(-1)?.bandName === '31M', 3000);
    const hook = await mountTuning(frames.at(-1), 'ATS_MINI_MONSTER');
    await svc.sendCommand('nextBand'); // 41M: a walk planned from 31M lands on ALL, not VHF
    radio.clearWrites();
    const run = await tune(hook, 100_000_000, null, 30_000);
    expect(run.outcome).toMatchObject({ ok: true, tunedMode: 'FM' });
    expect(run.ms).toBeLessThan(12_000);
    expect(radio.snapshot()).toMatchObject({ band: 'VHF', frequencyHz: 100_000_000 });
    expect(run.wire.F.length).toBe(1);
    expect(String(run.wire.F[0])).toMatch(/^F?10000$/); // 10 kHz units, not kHz
  }, 60_000);
});

describe('fake radio fidelity (firmware doTune)', () => {
  it('a press aligns to the step grid first; FM 200 kHz sits on the odd grid', async () => {
    await connect({ bandName: 'VHF' });
    await until(() => frames.length > 0, 3000);
    const write = text => svc.writer.write(new TextEncoder().encode(text));
    await write('F64760000\r');
    await until(() => frames.at(-1)?.frequencyHz === 64_760_000, 3000);
    await write('S'); // 100 kHz -> 200 kHz
    await until(() => frames.at(-1)?.stepIdx === '200k' || /200k/.test(JSON.stringify(frames.at(-1))), 3000);
    await write('R');
    await until(() => frames.at(-1)?.frequencyHz === 64_900_000, 3000); // 64.76 + 0.14
    await write('r');
    await until(() => frames.at(-1)?.frequencyHz === 64_700_000, 3000);
  }, 30_000);
});
