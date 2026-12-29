import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeRadio, RADIO_SCENARIOS } from '../../e2e/support/fakeRadio.mjs';

// The confirming frame, a stale MODE on firmware
// without F, wrong-mode wording, SSB grid alignment in the fake, a throwing
// tuneStarted listener, and frames that pause while a capture runs.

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
  await until(() => frames.length > 0, 3000);
}

const until = (predicate, timeout) => vi.waitFor(() => {
  if (!predicate()) throw new Error('not yet');
}, { timeout, interval: 10 });

async function mountTuning(status, showToast = vi.fn(), stuck = null) {
  const { default: useTuning } = await import('@/hooks/useTuning');
  const { getDevice, DEVICE_IDS } = await import('@/devices/registry');
  let profile = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
  if (stuck) {
    const base = profile;
    profile = Object.create(base);
    Object.defineProperty(profile, 'commands', { value: Object.freeze({ ...base.commands, ...stuck }) });
  }
  return renderHook(() => useTuning(true, status, showToast, 'v234+', profile));
}

async function tune(hook, hz, mode, boundMs = 25_000) {
  const t0 = Date.now();
  let outcome = null;
  const running = hook.result.current.tuneToFreqHz(hz, mode, { screenshot: false, notify: false }).then(r => { outcome = r; });
  await until(() => outcome, boundMs).catch(() => {});
  const finished = outcome !== null;
  if (!finished) { hook.result.current.cancelTuning(); await running; }
  return { outcome, finished, ms: Date.now() - t0, written: radio.written() };
}

beforeEach(() => { delete navigator.serial; delete navigator.bluetooth; });
afterEach(async () => {
  if (svc) svc.screenshotMode = false;
  await svc?.disconnect().catch(() => {});
});

const STALE_31M_9500 = '241,9500,0,0,31M,AM,1k,3.0k,37,35,6,0,0,4.05,200\r\n';

describe('the confirming frame', () => {
  it('a stale "31M 9500" frame printed right after F (same-pass race) does not end the tune on 41M', async () => {
    await connect({ bandName: '31M' });
    await svc.writer.write(new TextEncoder().encode('F9500000\r'));
    await until(() => frames.at(-1)?.frequencyHz === 9_500_000, 3000);
    const hook = await mountTuning(frames.at(-1)); // 31M 9500: "already there"
    await svc.sendCommand('nextBand'); // 41M
    radio.set({ streaming: false });
    radio.clearWrites();
    const watcher = setInterval(() => {
      if (/F9500000/.test(radio.written())) { clearInterval(watcher); radio.push(STALE_31M_9500); radio.set({ streaming: true }); }
    }, 2);
    const run = await tune(hook, 9_500_000, 'AM');
    clearInterval(watcher);
    expect({ ok: run.outcome?.ok, band: radio.snapshot().band, hz: radio.snapshot().frequencyHz }).toEqual({ ok: true, band: '31M', hz: 9_500_000 });
  }, 40_000);
});

describe('official 2.33 (no F): a stale mode', () => {
  it('Next mode (AM -> LSB), then an AM recall on the same band ends in AM, not in LSB', async () => {
    await connect({ ...RADIO_SCENARIOS.official233, bandName: '31M' });
    await until(() => frames.at(-1)?.bandName === '31M', 3000);
    const hook = await mountTuning(frames.at(-1));
    await svc.sendCommand('nextMode');
    expect(radio.snapshot().mode).toBe('LSB');
    radio.clearWrites();
    const run = await tune(hook, 9_500_000, 'AM', 40_000);
    expect(run.finished).toBe(true);
    expect({ mode: radio.snapshot().mode, hz: radio.snapshot().frequencyHz }).toEqual({ mode: 'AM', hz: 9_500_000 });
    expect(run.ms).toBeLessThan(15_000);
  }, 60_000);
});

describe('a tune that stops in the wrong mode', () => {
  it('says so (stopReason mode), not "exact frequency may not be reachable"', async () => {
    await connect({ bandName: '31M', frameMs: 100 });
    const showToast = vi.fn();
    const hook = await mountTuning(frames.at(-1), showToast, { nextMode: 'x', previousMode: 'x' });
    const outcome = await hook.result.current.tuneToFreqHz(9_500_500, 'LSB', { screenshot: false });
    expect(outcome).toMatchObject({ ok: false, reason: 'partial', stopReason: 'mode' });
    const text = showToast.mock.calls.map(c => c[0]).join('\n');
    expect(text).toMatch(/different mode/i);
    expect(text).not.toMatch(/Exact frequency may not be reachable/);
  }, 30_000);
});

describe('fake radio fidelity: SSB', () => {
  it('a press aligns on kHz plus BFO first: LSB 7150.5 kHz with the 1 kHz step goes to 7151.0, not 7151.5', async () => {
    await connect({ bandName: '40M', frameMs: 100 });
    const write = text => svc.writer.write(new TextEncoder().encode(text));
    await write('F7150500\r');
    await until(() => frames.at(-1)?.frequencyHz === 7_150_500, 3000);
    await write('R');
    await until(() => frames.at(-1)?.frequencyHz === 7_151_000, 3000);
  }, 20_000);
});

describe('a throwing radio:tuneStarted listener', () => {
  it('does not leave the tune flag set: the next tune is not refused as busy', async () => {
    await connect({ bandName: '31M' });
    const hook = await mountTuning(frames.at(-1));
    const bad = () => { throw new Error('listener bug'); };
    bus.on('radio:tuneStarted', bad);
    const first = await hook.result.current.tuneToFreqHz(9_500_000, 'AM', { screenshot: false, notify: false });
    expect(first.reason).toBe('error');
    bus.off('radio:tuneStarted', bad);
    const second = await hook.result.current.tuneToFreqHz(9_500_000, 'AM', { screenshot: false, notify: false });
    expect(second.reason).not.toBe('busy');
  }, 30_000);
});

describe('frames that pause while a capture runs', () => {
  it('silent for 4.5 s during a capture, on the wrong band: waits it out and ends on the right band', async () => {
    await connect({ bandName: '31M' });
    await svc.writer.write(new TextEncoder().encode('F9500000\r'));
    await until(() => frames.at(-1)?.frequencyHz === 9_500_000, 3000);
    const hook = await mountTuning(frames.at(-1));
    await svc.sendCommand('nextBand'); // 41M
    radio.set({ streaming: false });
    svc.screenshotMode = true; // a capture is running
    setTimeout(() => { svc.screenshotMode = false; radio.set({ streaming: true }); }, 4500);
    radio.clearWrites();
    const run = await tune(hook, 9_500_000, 'AM');
    expect({ ok: run.outcome?.ok, band: radio.snapshot().band, hz: radio.snapshot().frequencyHz }).toEqual({ ok: true, band: '31M', hz: 9_500_000 });
  }, 60_000);

  it('a capture that never lets the frames resume: unverifiable, never ok on the wrong band', async () => {
    await connect({ bandName: '31M' });
    await svc.writer.write(new TextEncoder().encode('F9500000\r'));
    await until(() => frames.at(-1)?.frequencyHz === 9_500_000, 3000);
    const hook = await mountTuning(frames.at(-1));
    await svc.sendCommand('nextBand');
    radio.set({ streaming: false });
    svc.screenshotMode = true;
    radio.clearWrites();
    const run = await tune(hook, 9_500_000, 'AM', 30_000);
    expect(run.outcome?.ok).toBe(false);
    expect(run.outcome?.reason).toBe('unverifiable');
    expect(run.ms).toBeLessThan(12_000);
  }, 60_000);
});
