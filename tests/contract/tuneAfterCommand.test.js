import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeRadio, RADIO_SCENARIOS } from '../../e2e/support/fakeRadio.mjs';

// A tune asked for right after a band or mode press (a remote-bridge guest's
// Next band then a slot recall; the controller's own Controls card; a WebMCP
// agent): the status frame useTuning holds still shows the radio BEFORE the
// press. The real hook, the real engine, the real ConnectionService and USB
// transport, against the fake ATS Mini streaming at the firmware's 2 Hz.
//
// Fresh modules per test: ConnectionService and EventBus are singletons.

let svc;
let bus;
let radio;
let frames;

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

/** useTuning holding `status` (React has not re-rendered since). */
async function mountTuning(status) {
  const { default: useTuning } = await import('@/hooks/useTuning');
  const { getDevice, DEVICE_IDS } = await import('@/devices/registry');
  const profile = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  return renderHook(() => useTuning(true, status, vi.fn(), 'v234+', profile));
}

/** Runs one tune, bounded: a healthy one takes 1–3 s here. */
async function tune(hook, hz, mode, boundMs = 12_000) {
  let outcome = null;
  const running = hook.result.current.tuneToFreqHz(hz, mode, { screenshot: false, notify: false }).then(r => { outcome = r; });
  await until(() => outcome, boundMs).catch(() => {});
  const finished = outcome !== null;
  if (!finished) { hook.result.current.cancelTuning(); await running; }
  const written = radio.written();
  return {
    outcome, finished,
    wire: { F: (written.match(/F\d+\r/g) || []), R: (written.match(/R/g) || []).length, r: (written.match(/r/g) || []).length, B: (written.match(/B/g) || []).length, b: (written.match(/b/g) || []).length, M: (written.match(/[Mm]/g) || []).length },
  };
}

beforeEach(() => {
  delete navigator.serial;
  delete navigator.bluetooth;
});

afterEach(async () => {
  await svc?.disconnect().catch(() => {});
});

describe('a tune right after a band or mode press', () => {
  it('Next band (31M → 41M), then a recall of a 31M slot (9500 kHz AM) reaches the slot', async () => {
    await connect({ bandName: '31M' });
    await until(() => frames.at(-1)?.bandName === '31M', 3000);
    const stale = frames.at(-1); // 31M, 9650 kHz: what useTuning holds
    const hook = await mountTuning(stale);

    await svc.sendCommand('nextBand'); // the guest's Next band, as hostController.executor.command sends it
    expect(radio.snapshot().band).toBe('41M');
    radio.clearWrites();

    const run = await tune(hook, 9_500_000, 'AM');
    expect({ ok: run.outcome?.ok, band: radio.snapshot().band, hz: radio.snapshot().frequencyHz })
      .toEqual({ ok: true, band: '31M', hz: 9_500_000 });
    expect(run.wire.R + run.wire.r).toBe(0); // F, a band press, F: no encoder
    expect(run.wire.b + run.wire.B).toBe(1);
    expect(run.wire.F.length).toBe(2);
  }, 30_000);

  it('Next band (VHF → ALL), then a plain 6070 kHz tune planned from VHF reaches 6070 kHz', async () => {
    await connect(); // VHF, 103.9 MHz FM
    await until(() => frames.at(-1)?.bandName === 'VHF', 3000);
    const stale = frames.at(-1);
    const hook = await mountTuning(stale);

    await svc.sendCommand('nextBand'); // guest 1's Next band
    expect(radio.snapshot().band).toBe('ALL');
    radio.clearWrites();

    const run = await tune(hook, 6_070_000, null);
    expect({ ok: run.outcome?.ok, hz: radio.snapshot().frequencyHz }).toEqual({ ok: true, hz: 6_070_000 });
  }, 30_000);

  it('stale "already there": at 9500 kHz on 31M, Next band, then the same 9500 kHz slot again', async () => {
    await connect({ bandName: '31M' });
    await until(() => frames.length > 0, 3000);
    await svc.writer.write(new TextEncoder().encode('F9500000\r'));
    await until(() => frames.at(-1)?.frequencyHz === 9_500_000, 3000);
    const stale = frames.at(-1); // 31M, 9500 kHz: the slot's own frequency
    const hook = await mountTuning(stale);

    await svc.sendCommand('nextBand'); // 41M now
    radio.clearWrites();

    const run = await tune(hook, 9_500_000, 'AM');
    expect({ ok: run.outcome?.ok, band: radio.snapshot().band, hz: radio.snapshot().frequencyHz })
      .toEqual({ ok: true, band: '31M', hz: 9_500_000 });
  }, 30_000);

  it('stale mode: Next mode (AM → LSB), then a recall of an AM slot on the same band restores AM', async () => {
    await connect({ bandName: '31M' });
    await until(() => frames.at(-1)?.bandName === '31M', 3000);
    const stale = frames.at(-1); // 31M AM
    const hook = await mountTuning(stale);

    await svc.sendCommand('nextMode'); // AM → LSB on the radio
    expect(radio.snapshot().mode).toBe('LSB');
    radio.clearWrites();

    const run = await tune(hook, 9_500_000, 'AM');
    expect({ ok: run.outcome?.ok, mode: radio.snapshot().mode, hz: radio.snapshot().frequencyHz })
      .toEqual({ ok: true, mode: 'AM', hz: 9_500_000 });
    // LSB → AM goes through USB on every radio: straight down is CW on RESONIK
    // (modeRoute). Two presses back, and none left over from the stale plan.
    expect(run.wire.M).toBe(2);
    expect(run.wire.R + run.wire.r).toBe(0);
  }, 30_000);
});

describe('a tune while presses still wait in the command queue', () => {
  // Named commands go through CommandQueue, 50 ms apart; F goes straight to
  // the writer. Two quick presses (a guest's, or the volume guard's restore
  // presses) and a recall right behind them used to write `S F9500000 B`: F
  // landed on 31M, then the queued Next band took the radio to 41M, and the
  // tune still reported success.
  it('Next step and Next band not yet sent, then a 9500 kHz recall: both presses go out first, the tune ends on the slot', async () => {
    await connect({ bandName: '31M', frameMs: 20 });
    await until(() => frames.at(-1)?.bandName === '31M', 3000);
    const stale = frames.at(-1); // 31M, 9650 kHz
    const hook = await mountTuning(stale);
    radio.clearWrites();

    // Not awaited: the second press is still in the queue when the tune starts.
    const presses = Promise.all([svc.sendCommand('nextStep'), svc.sendCommand('nextBand')]);
    const run = await tune(hook, 9_500_000, 'AM');
    await presses;

    const written = radio.written();
    const firstF = written.indexOf('F');
    expect(written.indexOf('S')).toBeGreaterThanOrEqual(0);
    expect(written.indexOf('B')).toBeGreaterThanOrEqual(0);
    expect(written.indexOf('B')).toBeLessThan(firstF); // no F overtakes a queued press
    expect({ ok: run.outcome?.ok, band: radio.snapshot().band, hz: radio.snapshot().frequencyHz })
      .toEqual({ ok: true, band: '31M', hz: 9_500_000 });
  }, 30_000);
});

describe('tuneToFrequency on a band that cannot hold the target', () => {
  it('never turns the encoder there: F refused, the band will not move, so a quick partial and no R', async () => {
    await connect({ bandName: '41M' });
    await until(() => frames.at(-1)?.bandName === '41M', 3000);
    const { default: tuneToFrequency } = await import('@/functions/tuneToFrequency');
    const { getDevice, DEVICE_IDS } = await import('@/devices/registry');
    const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
    // Band keys the radio does not know ("Command not recognized"): nothing
    // can take it off 41M, where 9500 kHz does not fit.
    const stuck = Object.create(official);
    Object.defineProperty(stuck, 'commands', { value: Object.freeze({ ...official.commands, nextBand: 'x', previousBand: 'x' }) });
    radio.clearWrites();
    const abortRef = { current: false };
    const bound = setTimeout(() => { abortRef.current = true; }, 12_000);
    const t0 = Date.now();
    const result = await tuneToFrequency(9_500_000, { writer: svc.writer }, {
      currentBand: '31M', currentFreqHz: 9_650_000, currentMode: 'AM', targetMode: 'AM',
      firmwareType: 'v234+', profile: stuck, currentVersion: 241, abortRef,
    });
    clearTimeout(bound);
    expect(Date.now() - t0).toBeLessThan(6000);
    const written = radio.written();
    expect(result.success).toBe(false);
    expect(abortRef.current).toBe(false); // ended on its own, well inside the bound
    expect((written.match(/[RrsS]/g) || []).length).toBe(0);
    expect(radio.snapshot().band).toBe('41M');
  }, 30_000);
});
