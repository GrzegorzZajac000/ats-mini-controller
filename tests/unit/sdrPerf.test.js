import { Profiler } from 'react';
import { act, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithDevice } from '../utils/contexts';

// 1.8 MS/s is the default sample rate. The expected numbers
// below (centres, FFT geometry, call logs) are written around 2.4 MS/s, so
// these cases keep that rate as THEIR default; the default itself is pinned
// in sdrRtlsdrSettings.test.js and sdrConnectSampleRate.test.js.
vi.mock('@/sdr/sources/rtlsdr/rtlsdrCapabilities.js', async importOriginal => ({
  ...(await importOriginal()),
  RTLSDR_DEFAULT_SAMPLE_RATE: 2_400_000,
}));


// The engine's Radio, faked at the module SdrService imports on connect.
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));
// Every render of four primitives, counted by name and label (the
// phone's rows under the spectrum must not render on a meter tick).
// Pass-throughs: the controls behave as they do in the app.
const primitiveRenders = vi.hoisted(() => new Map());
async function countedPrimitive(name, importOriginal) {
  const { createElement } = await import('react');
  const { default: Component } = await importOriginal();
  function Counted(props) {
    const key = `${name}:${props.label ?? props['aria-label'] ?? ''}`;
    primitiveRenders.set(key, (primitiveRenders.get(key) ?? 0) + 1);
    return createElement(Component, props);
  }
  return { default: Counted };
}
vi.mock('@/ui/Slider/Slider', importOriginal => countedPrimitive('Slider', importOriginal));
vi.mock('@/ui/Select/Select', importOriginal => countedPrimitive('Select', importOriginal));
vi.mock('@/ui/IconButton/IconButton', importOriginal => countedPrimitive('IconButton', importOriginal));
vi.mock('@/ui/Button/Button', importOriginal => countedPrimitive('Button', importOriginal));
// The squelch field and the Preset menu, counted inside their own
// memo (the same comparator as the real export), so the count says whether
// the bar's re-render reached them.
async function countedMemo(name, importOriginal) {
  const { memo } = await import('react');
  const original = await importOriginal();
  const Inner = original.default;
  const isMemo = Inner?.$$typeof === Symbol.for('react.memo');
  // The real component called as this one's body: its hooks (the session
  // context, the scan status) are this fiber's, so a render they cause is
  // counted too, not only one the memo lets through.
  const Body = isMemo ? Inner.type : Inner;
  function Counted(props) {
    primitiveRenders.set(`${name}:`, (primitiveRenders.get(`${name}:`) ?? 0) + 1);
    return Body(props);
  }
  return { ...original, default: isMemo ? memo(Counted, Inner.compare ?? undefined) : Counted, isMemoised: isMemo };
}
vi.mock('@/features/sdr/SdrTuning/SquelchField', importOriginal => countedMemo('SquelchField', importOriginal));
vi.mock('@/features/sdr/SdrTuning/PresetMenu', importOriginal => countedMemo('PresetMenu', importOriginal));
const rendersNow = () => new Map(primitiveRenders);
// Renders since `before`, of the keys `pick` accepts, summed.
const rendersSince = (before, pick = () => true) => [...primitiveRenders]
  .filter(([key]) => pick(key))
  .reduce((sum, [key, n]) => sum + n - (before.get(key) ?? 0), 0);

const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: eventBus } = await import('@/class/EventBus');
const { default: sdrService, SDR_STATUS } = await import('@/sdr/SdrService');
const { SdrProvider, useSdr, useSdrLevels } = await import('@/features/sdr/SdrProvider/SdrProvider');
const { default: RdsBody } = await import('@/features/sdr/SdrCenterColumn/RdsBody');
const { default: SdrSettingsRail } = await import('@/features/sdr/SdrSettingsRail/SdrSettingsRail');
const { default: SdrTuning } = await import('@/features/sdr/SdrTuning/SdrTuning');
const { default: DbRange } = await import('@/features/sdr/SdrSpectrum/DbRange');
const { default: SdrStatusBar, lowerRateFor } = await import('@/features/sdr/SdrStatusBar/SdrStatusBar');
const { default: SdrCenterColumn } = await import('@/features/sdr/SdrCenterColumn/SdrCenterColumn');
const { default: VolumeRow } = await import('@/features/sdr/SdrTuning/VolumeRow');
const { MOBILE_QUERY } = await import('@/hooks/useMediaQuery');
const { resetMedia, setMedia } = await import('../setup/browserStubs');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'PERF', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const SETTINGS_KEY = 'ats-mini-sdr-settings';

beforeEach(() => {
  radios.length = 0;
  Object.defineProperty(navigator, 'usb', { value: {}, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.flushSettings();
  sdrService.profiles.sticks = {};
  delete navigator.usb;
  delete navigator.userAgentData;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const settingsWrites = setItem => setItem.mock.calls.filter(([key]) => key === SETTINGS_KEY).length;

describe('the Radio computes no spectrum of its own', () => {
  it('connect turns the engine FFT off once (the app draws from its own analyser)', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    expect(radios[0].log.filter(([n]) => n === 'setSpectrumEnabled')).toEqual([['setSpectrumEnabled', false, false]]);
    await sdrService.disconnect();
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    expect(radios[1].log.filter(([n]) => n === 'setSpectrumEnabled')).toHaveLength(1);
  });
});

describe('the auto dB range ticks off the settings channel', () => {
  it('10 s of auto-range measurements emit no sdrSettings, one sdrDbRange each', () => {
    sdrService.settings.dbMode = 'auto';
    const emit = vi.spyOn(eventBus, 'emit');
    for (let i = 0; i < 20; i++) sdrService.setMeasuredDbRange(-30 - (i % 3), -110 + (i % 2));
    const names = emit.mock.calls.map(([name]) => name);
    expect(names.filter(n => n === 'sdrSettings')).toHaveLength(0);
    expect(names.filter(n => n === 'sdrDbRange')).toHaveLength(20);
    expect(sdrService.effectiveDbRange()).toEqual({ top: -31, bottom: -109 });
  });

  it('the spectrum range control follows the ticks without a settings render', () => {
    sdrService.settings.dbMode = 'auto';
    renderWithDevice(<DbRange />, { wrapper: SdrProvider });
    act(() => sdrService.setMeasuredDbRange(-25, -105));
    expect(screen.getByRole('slider', { name: 'Spectrum top' })).toHaveAttribute('aria-valuenow', '-25');
    act(() => sdrService.setMeasuredDbRange(-35, -115));
    expect(screen.getByRole('slider', { name: 'Spectrum bottom' })).toHaveAttribute('aria-valuenow', '-115');
  });
});

describe('profile persistence is debounced', () => {
  it('20 tunes in 100 ms write the settings key once, 500 ms after the last', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    sdrService.profileKey = '1:1:PERF';
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const vfo = sdrService.getActiveVfo();
    for (let i = 0; i < 20; i++) {
      await sdrService.tune(vfo.id, 145_500_000 + i * 12_500);
      await vi.advanceTimersByTimeAsync(5);
    }
    expect(settingsWrites(setItem)).toBe(0);
    await vi.advanceTimersByTimeAsync(499);
    expect(settingsWrites(setItem)).toBe(1);
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)).sticks['1:1:PERF'].vfos[0].freqHz).toBe(145_500_000 + 19 * 12_500);
    sdrService.profileKey = null;
  });

  it('pagehide writes what is pending at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    sdrService.profileKey = '1:1:PERF';
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    await sdrService.tune(sdrService.getActiveVfo().id, 146_000_000);
    expect(settingsWrites(setItem)).toBe(0);
    window.dispatchEvent(new Event('pagehide'));
    expect(settingsWrites(setItem)).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(settingsWrites(setItem)).toBe(1); // nothing left to write
    sdrService.profileKey = null;
  });

  it('disconnect writes what is pending before the stick is forgotten', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    sdrService.setVolume(17);
    expect(settingsWrites(setItem)).toBe(0);
    await sdrService.disconnect();
    expect(settingsWrites(setItem)).toBe(1);
    const key = '3034:10296:PERF';
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)).sticks[key].volume).toBe(17);
  });
});

describe('stream health flags a slow bus, not only failed transfers', () => {
  const RATE = 2_400_000;
  const EXPECTED = RATE * 2; // bytes/s: 8-bit I + Q
  const saved = { radio: sdrService.radio, status: sdrService.status };
  afterEach(() => {
    sdrService.stopHealthMonitor();
    sdrService.radio = saved.radio;
    sdrService.status = saved.status;
  });

  // A running stick whose bus delivers `share` of the programmed rate.
  function slowStick(share, t0) {
    const stats = { totalTransfers: 0, totalBytes: 0, droppedTransfers: 0 };
    sdrService.radio = {
      getSampleRate: () => RATE,
      getDevice: () => ({ getDetailedTransferStats: () => ({ ...stats }) }),
      isBiasTeeEnabled: () => false,
    };
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.settings.sampleRate = RATE;
    sdrService.resetHealth(t0);
    return {
      stats,
      at(t) {
        const seconds = (t - t0) / 1000;
        stats.totalBytes = Math.round(EXPECTED * share * seconds);
        stats.totalTransfers = Math.round(stats.totalBytes / 16384);
        return sdrService.pollHealth(t);
      },
    };
  }

  it('half the rate: no verdict during the 2 s warm-up, then dropping with the measured loss', () => {
    const stick = slowStick(0.5, 10_000);
    for (const t of [10_500, 11_000, 11_500, 12_000]) expect(stick.at(t).streamHealth.dropping, `t=${t}`).toBe(false);
    const late = [12_500, 13_000].map(t => stick.at(t).streamHealth);
    expect(late.every(h => h.dropping)).toBe(true);
    expect(late.at(-1).pct).toBeCloseTo(50, 0);
    expect(late.at(-1).lostPerSec).toBeCloseTo(RATE * 0.5, -3);
  });

  it('the full rate (or 98 % of it) is a healthy stream', () => {
    for (const share of [1, 0.98]) {
      const stick = slowStick(share, 0);
      let last;
      for (let t = 500; t <= 5000; t += 500) last = stick.at(t);
      expect(last.streamHealth.dropping, `share ${share}`).toBe(false);
    }
  });

  it('a sample-rate change starts a new warm-up (the counters reset with it)', async () => {
    const stick = slowStick(0.5, 0);
    for (let t = 500; t <= 3000; t += 500) stick.at(t);
    expect(stick.at(3000).streamHealth.dropping).toBe(true);
    sdrService.resetHealth(3000); // what setSampleRate does
    stick.stats.totalBytes = 0;
    expect(sdrService.pollHealth(3500).streamHealth.dropping).toBe(false);
  });

  it('publishes on the fast channel, and the meters context carries it', () => {
    function Probe() {
      const { streamHealth } = useSdrLevels();
      return <p data-testid="health">{streamHealth.dropping ? `dropping ${Math.round(streamHealth.pct)}` : 'ok'}</p>;
    }
    render(<SdrProvider><Probe /></SdrProvider>);
    const stick = slowStick(0.5, 0);
    act(() => { for (let t = 500; t <= 3000; t += 500) stick.at(t); });
    expect(screen.getByTestId('health')).toHaveTextContent('dropping 50');
  });

  it('connect starts the monitor and disconnect publishes an idle stream', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    expect(sdrService.healthTimer).not.toBeNull();
    const seen = vi.fn();
    eventBus.on('sdrHealth', seen);
    await sdrService.disconnect();
    expect(sdrService.healthTimer).toBeNull();
    expect(seen.mock.calls.at(-1)[0]).toMatchObject({ stats: null, streamHealth: { dropping: false } });
    eventBus.off('sdrHealth', seen);
  });
});

describe('connect hardening', () => {
  it('a stream lost during connect is a transfer failure, not driver advice', async () => {
    Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'Windows' }, configurable: true });
    sdrService.ensureAudio.mockImplementation(async () => {
      radios.at(-1).emit({ type: 'error', error: Object.assign(new Error('pipe'), { type: 'UsbTransferError' }) });
    });
    expect(await sdrService.connect({ ...STICK })).toBe(false);
    expect(sdrService.status).toBe(SDR_STATUS.ERROR);
    expect(sdrService.error.code).toBe('transfer');
  });

  it('single flight: a second connect while one is pending gets the same promise and no second radio', async () => {
    const first = sdrService.connect({ ...STICK });
    expect(sdrService.status).toBe(SDR_STATUS.STARTING);
    const second = sdrService.connect({ ...STICK });
    expect(second).toBe(first);
    expect(await first).toBe(true);
    expect(radios).toHaveLength(1);
  });

  it('shows STARTING while it waits for a lost stream to finish, and a rejecting clean-up cannot break it', async () => {
    let fail;
    sdrService.streamLoss = new Promise((_, reject) => { fail = reject; });
    const pending = sdrService.connect({ ...STICK });
    expect(sdrService.status).toBe(SDR_STATUS.STARTING);
    expect(sdrService.connect({ ...STICK })).toBe(pending);
    fail(new Error('the clean-up itself failed'));
    sdrService.streamLoss = null;
    await expect(pending).resolves.toBe(true);
    expect(sdrService.status).toBe(SDR_STATUS.RUNNING);
  });

  it('setHfMode keeps the stored mode when the stick refuses the switch', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const radio = radios.at(-1);
    radio.setHfUpconverter = async () => { throw new Error('usb gone'); };
    const before = sdrService.settings.hfMode;
    const emit = vi.spyOn(eventBus, 'emit');
    await expect(sdrService.setHfMode('converter')).rejects.toThrow('usb gone');
    expect(sdrService.settings.hfMode).toBe(before);
    expect(sdrService.profiles.sticks['3034:10296:PERF']?.hfMode ?? before).toBe(before);
    expect(emit.mock.calls.some(([name, snap]) => name === 'sdrSettings' && snap.hfMode === before)).toBe(true);
  });
});

describe('what the throughput check must not call loss', () => {
  const RATE = 2_400_000;
  const saved = { radio: sdrService.radio, status: sdrService.status };
  afterEach(() => {
    sdrService.stopHealthMonitor();
    sdrService.playbackHold = false;
    sdrService.usbTestRunning = false;
    sdrService.radio = saved.radio;
    sdrService.status = saved.status;
  });

  // A running stick whose bus delivers `bytesAt(t)` in total by time t.
  function stick(bytesAt, { rate = RATE, epochAt = () => 0 } = {}) {
    let now = 0;
    const radio = {
      sampleRate: rate,
      getSampleRate() { return this.sampleRate; },
      getDevice: () => ({
        getDetailedTransferStats: () => ({
          totalTransfers: Math.round(bytesAt(now) / 16384),
          totalBytes: Math.round(bytesAt(now)),
          droppedTransfers: 0,
          controlEpoch: epochAt(now),
        }),
      }),
      isBiasTeeEnabled: () => false,
      pauseStreaming() {},
      resumeStreaming() {},
    };
    sdrService.radio = radio;
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.settings.sampleRate = rate;
    sdrService.resetHealth(0);
    return {
      radio,
      poll(t) {
        now = t;
        return sdrService.pollHealth(t).streamHealth;
      },
    };
  }
  const steady = (share, rate = RATE) => t => rate * 2 * share * (t / 1000);

  // The IQ playback that paused the stick's stream is gone (a file
  // is a source of its own now, and counts no transfers); the USB sweep's
  // hold stays.
  it('the USB sweep holds the verdict', () => {
    const s1 = stick(() => 0); // a paused stream delivers nothing
    sdrService.usbTestRunning = true;
    for (let t = 4500; t <= 8000; t += 500) expect(s1.poll(t).dropping, `sweep t=${t}`).toBe(false);
  });

  it('a rate change in flight is never judged against the old rate (through setSampleRate)', async () => {
    // 2.4 MS/s at full rate until the change; from 3 s on the bus carries
    // 1.024 MS/s (the device switched first), the radio still says 2.4.
    const switchAt = 3000;
    const bytes = t => (t < switchAt ? steady(1)(t) : steady(1)(switchAt) + 1_024_000 * 2 * ((t - switchAt) / 1000));
    const s1 = stick(bytes);
    for (let t = 500; t <= 3000; t += 500) expect(s1.poll(t).dropping).toBe(false);
    let release;
    s1.radio.setSampleRate = rate => new Promise(resolve => { release = () => { s1.radio.sampleRate = rate; resolve(rate); }; });
    s1.radio.setFrequency = async hz => hz;
    s1.radio.setDirectSamplingMethod = async () => {};
    const change = sdrService.setSampleRate(1_024_000);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    for (let t = 3500; t <= 6000; t += 500) expect(s1.poll(t).dropping, `in flight t=${t}`).toBe(false);
    release();
    await change;
    for (let t = 6500; t <= 10_000; t += 500) expect(s1.poll(t).dropping, `after t=${t}`).toBe(false);
  });

  it('a bus hovering at the 97 % floor does not flap', () => {
    // Each half second between 96 % and 98 % of the rate: the 2 s average
    // crosses the 97 % floor both ways every poll or two (19 raw flips over
    // these 20 s without the hysteresis).
    const share = i => 0.97 + 0.01 * Math.sin(i * 1.7);
    const bytes = t => {
      let total = 0;
      for (let i = 0; i < Math.round(t / 500); i++) total += RATE * 2 * share(i) * 0.5;
      return total;
    };
    const s1 = stick(bytes);
    const verdicts = [];
    for (let t = 500; t <= 20_000; t += 500) verdicts.push(s1.poll(t).dropping);
    const flips = verdicts.slice(1).filter((v, i) => v !== verdicts[i]).length;
    expect(flips).toBeLessThanOrEqual(1);
  });

  it('a slow verdict clears after three clean polls, not at the first', () => {
    const bytes = t => (t <= 5000 ? steady(0.5)(t) : steady(0.5)(5000) + RATE * 2 * ((t - 5000) / 1000));
    const s1 = stick(bytes);
    for (let t = 500; t <= 5000; t += 500) s1.poll(t);
    expect(s1.poll(5000).dropping).toBe(true);
    // From 7 s the 2 s window is clean again: three judged polls to clear.
    const after = [7000, 7500, 8000, 8500].map(t => s1.poll(t).dropping);
    expect(after).toEqual([true, true, false, false]);
  });

  it('two recentres within 2 s (app-made gaps, the control epoch moves) give no loss verdict', () => {
    // Full rate, except 300 ms gaps after the retunes at 3.2 s and 4.4 s.
    const gaps = [[3200, 3500], [4400, 4700]];
    const lostBefore = t => gaps.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(t, b) - a), 0);
    const bytes = t => RATE * 2 * ((t - lostBefore(t)) / 1000);
    // rtl-com bumps the epoch when a sequence begins AND when it ends.
    const epochAt = t => gaps.reduce((n, [a, b]) => n + (t >= a ? 1 : 0) + (t >= b ? 1 : 0), 0);
    const s1 = stick(bytes, { epochAt });
    for (let t = 500; t <= 8000; t += 500) expect(s1.poll(t).dropping, `t=${t}`).toBe(false);
  });
});

describe('the drop toast proposes a rate that can help', () => {
  // The stable default is 1.8 MS/s (measured on the real stick).
  it('above 1.8 MS/s the stable default, at or below it the next lower listed rate, none at the lowest', () => {
    expect(lowerRateFor(3_200_000)).toBe(1_800_000);
    expect(lowerRateFor(2_400_000)).toBe(1_800_000);
    expect(lowerRateFor(1_800_000)).toBe(1_536_000);
    expect(lowerRateFor(1_024_000)).toBe(960_000);
    expect(lowerRateFor(250_000)).toBeNull();
  });

  it('the strip toasts with that action, and without one at 250 kS/s', () => {
    const saved = { status: sdrService.status, rate: sdrService.settings.sampleRate };
    try {
      sdrService.status = SDR_STATUS.RUNNING;
      sdrService.settings.sampleRate = 2_400_000;
      const { control, unmount } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
      act(() => eventBus.emit('sdrHealth', { stats: null, streamHealth: { dropping: true, dropped: 0, pct: 50, lostPerSec: 1 } }));
      expect(control.toast.showToast).toHaveBeenCalledWith(
        'The receiver is losing samples at 2.4 MS/s.', 'warning', 8000, { label: 'Use 1.8 MS/s', onClick: expect.any(Function) }, { live: 'polite' },
      );
      unmount();
      sdrService.settings.sampleRate = 250_000;
      const lowest = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
      act(() => eventBus.emit('sdrHealth', { stats: null, streamHealth: { dropping: false, dropped: 0, pct: 0, lostPerSec: 0 } }));
      act(() => eventBus.emit('sdrHealth', { stats: null, streamHealth: { dropping: true, dropped: 0, pct: 50, lostPerSec: 1 } }));
      expect(lowest.control.toast.showToast).toHaveBeenCalledWith('The receiver is losing samples at 250 kS/s.', 'warning', 8000, null, { live: 'polite' });
    } finally {
      sdrService.status = saved.status;
      sdrService.settings.sampleRate = saved.rate;
    }
  });
});

describe('connect and HF edges', () => {
  it('a loss recorded while connecting is a transfer failure even when something else throws last', async () => {
    Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'Windows' }, configurable: true });
    sdrService.ensureAudio.mockImplementation(async () => {
      radios.at(-1).emit({ type: 'error', error: Object.assign(new Error('pipe'), { type: 'UsbTransferError' }) });
      throw Object.assign(new Error('worklet'), { type: 'UsbTransferError' });
    });
    expect(await sdrService.connect({ ...STICK })).toBe(false);
    expect(sdrService.error.code).toBe('transfer');
  });

  it('disconnect during a pending connect ends it cleanly: never RUNNING, the stick released', async () => {
    let release;
    const statuses = [];
    const onStatus = ({ status }) => statuses.push(status);
    eventBus.on('sdrStatus', onStatus);
    sdrService.ensureAudio.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const pending = sdrService.connect({ ...STICK });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const stop = sdrService.disconnect();
    release();
    expect(await pending).toBe(false);
    await stop;
    eventBus.off('sdrStatus', onStatus);
    expect(statuses).not.toContain(SDR_STATUS.RUNNING);
    expect(sdrService.status).toBe(SDR_STATUS.IDLE);
    expect(sdrService.radio).toBeNull();
    expect(radios[0].log.at(-1)).toEqual(['stop']);
  });

  it('setHfMode whose retune fails after the upconverter switched puts the stick back on the old path', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const radio = radios.at(-1);
    const setFrequency = radio.setFrequency.bind(radio);
    let failures = 1;
    radio.setFrequency = async hz => {
      if (failures-- > 0) throw new Error('tuner refused');
      return setFrequency(hz);
    };
    const before = sdrService.settings.hfMode;
    await expect(sdrService.setHfMode('converter')).rejects.toThrow('tuner refused');
    expect(sdrService.settings.hfMode).toBe(before);
    const switches = radio.log.filter(([n]) => n === 'setHfUpconverter').map(([, on]) => on);
    expect(switches.slice(-2)).toEqual([false, true]); // switched, then switched back
    expect(radio.log.filter(([n]) => n === 'setFrequency').at(-1)).toEqual(['setFrequency', sdrService.captureCenterHz]);
  });

  it('loadProfile writes the previous stick’s pending change before loading the next', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    sdrService.loadProfile({ vendorId: 1, productId: 1, serialNumber: 'A' });
    sdrService.setVolume(23);
    expect(settingsWrites(setItem)).toBe(0);
    sdrService.loadProfile({ vendorId: 1, productId: 1, serialNumber: 'B' });
    expect(settingsWrites(setItem)).toBe(1);
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)).sticks['1:1:A'].volume).toBe(23);
    sdrService.profileKey = null;
  });
});

describe('the old rate’s verdict never speaks for the new one', () => {
  const DROPPING = { stats: null, streamHealth: { dropping: true, dropped: 0, pct: 50, lostPerSec: 1 } };
  const CLEAN = { stats: null, streamHealth: { dropping: false, dropped: 0, pct: 0, lostPerSec: 0 } };
  const saved = { status: sdrService.status, radio: sdrService.radio, rate: sdrService.settings.sampleRate };
  afterEach(() => {
    sdrService.status = saved.status;
    sdrService.radio = saved.radio;
    sdrService.settings.sampleRate = saved.rate;
  });
  const toasts = control => control.toast.showToast.mock.calls.filter(([text]) => /losing samples/.test(text));
  // A stream starts idle: the service publishes that as the previous one ends.
  beforeEach(() => sdrService.stopHealthMonitor());

  it('the strip re-arms only after a clean reading at the new rate', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.settings.sampleRate = 2_400_000;
    const { control } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', DROPPING));
    expect(toasts(control)).toHaveLength(1);
    // The new rate arrives while the store still says "dropping" (the old rate's).
    sdrService.settings.sampleRate = 1_800_000;
    act(() => eventBus.emit('sdrSettings', sdrService.snapshotSettings()));
    act(() => eventBus.emit('sdrHealth', DROPPING));
    expect(toasts(control)).toHaveLength(1);
    // A clean reading at the new rate, then a judged loss: now it warns.
    act(() => eventBus.emit('sdrHealth', CLEAN));
    act(() => eventBus.emit('sdrHealth', DROPPING));
    expect(toasts(control)).toHaveLength(2);
    expect(toasts(control)[1]).toEqual([
      'The receiver is losing samples at 1.8 MS/s.', 'warning', 8000, { label: 'Use 1.54 MS/s', onClick: expect.any(Function) }, { live: 'polite' },
    ]);
  });

  it('dropping → the toast action → the new rate: no toast until the new rate is judged dropping', async () => {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.settings.sampleRate = 2_400_000;
    sdrService.radio = {
      sampleRate: 2_400_000,
      getSampleRate() { return this.sampleRate; },
      async setSampleRate(rate) { this.sampleRate = rate; return rate; },
      getDevice: () => null,
      isBiasTeeEnabled: () => false,
    };
    const published = [];
    const onHealth = health => published.push(health.streamHealth.dropping);
    eventBus.on('sdrHealth', onHealth);
    const { control } = renderWithDevice(<SdrStatusBar />, { wrapper: SdrProvider });
    act(() => eventBus.emit('sdrHealth', DROPPING));
    expect(toasts(control)).toHaveLength(1);
    const action = toasts(control)[0][3];
    expect(action.label).toBe('Use 1.8 MS/s');
    published.length = 0;
    await act(async () => { await action.onClick(); });
    eventBus.off('sdrHealth', onHealth);
    // The service said "no loss known" as the change started and ended.
    expect(published).toEqual([false, false]);
    expect(sdrService.settings.sampleRate).toBe(1_800_000);
    expect(toasts(control)).toHaveLength(1);
    act(() => eventBus.emit('sdrHealth', DROPPING));
    expect(toasts(control)).toHaveLength(2);
    expect(toasts(control)[1][0]).toBe('The receiver is losing samples at 1.8 MS/s.');
  });
});

describe('setHfMode rolls back a failure inside the device’s own retune', () => {
  it('a switch that throws (after flipping in the lock) is switched back', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const radio = radios.at(-1);
    const calls = [];
    let failures = 1;
    radio.setHfUpconverter = async enabled => {
      calls.push(enabled);
      if (failures-- > 0) throw new Error('retune inside the lock failed');
      return { retuned: false, reason: 'unchanged' };
    };
    const before = sdrService.settings.hfMode;
    await expect(sdrService.setHfMode('converter')).rejects.toThrow('retune inside the lock failed');
    expect(sdrService.settings.hfMode).toBe(before);
    expect(calls).toEqual([false, before === 'auto']);
  });
});

describe('RDS publishes off the settings channel', () => {
  const RDS = { pi: '3201', ps: 'RADIO 98', ptyCode: 10, region: 'europe', rt: 'Now playing', qualityPct: 90, groupsPerSec: 11, vfoId: 'A' };
  const saved = {
    status: sdrService.status,
    radio: sdrService.radio,
    rds: sdrService.rds,
    rdsSupported: sdrService.rdsSupported,
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    activeVfoId: sdrService.activeVfoId,
  };
  afterEach(() => {
    Object.assign(sdrService, saved, { vfos: JSON.parse(JSON.stringify(saved.vfos)) });
  });

  it('a decode, its quality ticks and the capture verdict emit sdrRds, never sdrSettings', () => {
    const emit = vi.spyOn(eventBus, 'emit');
    for (let i = 0; i < 10; i++) sdrService.setRds({ ...RDS, qualityPct: 80 + i });
    sdrService.setRds(null);
    const names = emit.mock.calls.map(([name]) => name);
    expect(names.filter(n => n === 'sdrSettings')).toHaveLength(0);
    expect(names.filter(n => n === 'sdrRds')).toHaveLength(11);
    expect(sdrService.snapshotSettings()).not.toHaveProperty('rds');
    expect(sdrService.snapshotSettings()).not.toHaveProperty('rdsSupported');
  });

  it('a publish re-renders the RDS tab and the VFO-bar line, nothing that reads the session', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.radio = { getSampleRate: () => 2_400_000, isBiasTeeEnabled: () => false, getDevice: () => null };
    sdrService.activeVfoId = 'A';
    sdrService.vfos = [{ ...sdrService.vfos[0], id: 'A', mode: 'wfm', rdsRegion: 'europe' }];
    sdrService.captureCenterHz = sdrService.vfos[0].freqHz;
    let sessionRenders = 0;
    function SessionProbe() {
      useSdr();
      sessionRenders += 1;
      return null;
    }
    let railCommits = 0;
    renderWithDevice(
      <>
        <SessionProbe />
        <Profiler id="rail" onRender={() => { railCommits += 1; }}>
          <SdrSettingsRail onCollapse={() => {}} />
        </Profiler>
        <SdrTuning />
        <div data-testid="tab"><RdsBody /></div>
      </>,
      { wrapper: SdrProvider },
    );
    const before = { sessionRenders, railCommits };
    act(() => sdrService.setRds(RDS));
    expect(within(screen.getByTestId('tab')).getByText('RADIO 98')).toBeInTheDocument();
    // The VFO bar's glance line (the tab names the PTY in a badge of its own).
    expect(screen.getByText('RADIO 98 · Pop Music')).toBeInTheDocument();
    for (let i = 0; i < 5; i++) act(() => sdrService.setRds({ ...RDS, qualityPct: 91 + i }));
    expect(within(screen.getByTestId('tab')).getByText(/^Quality 95 %/)).toBeInTheDocument();
    expect({ sessionRenders, railCommits }).toEqual(before);
    // Positive control: the rail's Profiler does see a session change (the
    // rail reads the session through useSdr's store, inside the Profiler).
    act(() => { sdrService.settings = { ...sdrService.settings }; eventBus.emit('sdrSettings', sdrService.snapshotSettings()); });
    expect(sessionRenders).toBeGreaterThan(before.sessionRenders);
    expect(railCommits).toBeGreaterThan(before.railCommits);
  });
});

describe('a scan publishes off the settings channel', () => {
  const RATE = 250_000;
  const BLOCK = 16_384;
  let seed = 5;
  const noiseBlock = () => {
    const I = new Float32Array(BLOCK);
    const Q = new Float32Array(BLOCK);
    for (let i = 0; i < BLOCK; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      I[i] = ((seed / 4294967296) * 2 - 1) * 0.01;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      Q[i] = ((seed / 4294967296) * 2 - 1) * 0.01;
    }
    return { type: 'samples', I, Q };
  };
  let phase = 0;
  const toneBlock = offsetHz => {
    const block = noiseBlock();
    for (let i = 0; i < BLOCK; i++, phase++) {
      block.I[i] += 0.03 * Math.cos((2 * Math.PI * offsetHz * phase) / RATE);
      block.Q[i] += 0.03 * Math.sin((2 * Math.PI * offsetHz * phase) / RATE);
    }
    return block;
  };
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  afterEach(() => {
    sdrService.stopScan();
    sdrService.scanEngine.clearHits();
  });

  it('a 10 s one-window scan emits no sdrSettings, sdrVfos only at its holds and releases, and at most 4 sdrScan a second of stream', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    await sdrService.setSampleRate(RATE);
    await sdrService.recenter(145_500_000);
    // 14 channels around the centre, none on DC: one window at 250 kS/s
    // (±87.5 kHz of the usable ±93.75 kHz, 0.75 of the rate).
    for (const [key, value] of [['fromHz', 145_418_750], ['toHz', 145_581_250], ['stepHz', 12_500]]) {
      expect(sdrService.setScannerOption(key, value)).toEqual({ ok: true });
    }
    expect(await sdrService.startScan()).toEqual({ ok: true });
    expect(sdrService.scan).toMatchObject({ hops: false, recentre: false });
    const counts = { sdrSettings: 0, sdrVfos: 0 };
    const scans = [];
    let streamMs = 0;
    const onSettings = () => { counts.sdrSettings += 1; };
    const onVfos = () => { counts.sdrVfos += 1; };
    const onScan = snapshot => scans.push({ second: Math.floor(streamMs / 1000), state: snapshot.state });
    eventBus.on('sdrSettings', onSettings);
    eventBus.on('sdrVfos', onVfos);
    eventBus.on('sdrScan', onScan);
    try {
      const blocks = Math.ceil((RATE * 10) / BLOCK);
      for (let i = 0; i < blocks; i++) {
        streamMs = (i * BLOCK * 1000) / RATE;
        // A carrier on 145.531 25 MHz from 2 s to 3 s and from 7 s to 8 s.
        const on = (streamMs >= 2000 && streamMs < 3000) || (streamMs >= 7000 && streamMs < 8000);
        radios.at(-1).emit(on ? toneBlock(31_250) : noiseBlock());
        await tick();
      }
    } finally {
      eventBus.off('sdrSettings', onSettings);
      eventBus.off('sdrVfos', onVfos);
      eventBus.off('sdrScan', onScan);
    }
    const transitions = scans.filter((s, i) => i > 0 && s.state !== scans[i - 1].state);
    const holds = transitions.filter(s => s.state === 'holding').length;
    const releases = transitions.filter(s => s.state === 'sweeping').length;
    expect(holds).toBe(2);
    expect(releases).toBe(1);
    expect(counts.sdrSettings).toBe(0);
    expect(counts.sdrVfos).toBe(holds + releases);
    // Progress, level and countdown: at most 4 a second of stream.
    const ticks = scans.filter((s, i) => i === 0 || s.state === scans[i - 1].state);
    for (let second = 0; second < 10; second++) {
      expect(ticks.filter(s => s.second === second).length, `second ${second}`).toBeLessThanOrEqual(4);
    }
  }, 30_000);

  it('a progress publish re-renders neither the settings rail nor the tune card', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    await sdrService.recenter(145_500_000);
    for (const [key, value] of [['fromHz', 144_606_250], ['toHz', 146_393_750]]) {
      expect(sdrService.setScannerOption(key, value)).toEqual({ ok: true });
    }
    let sessionRenders = 0;
    function SessionProbe() {
      useSdr();
      sessionRenders += 1;
      return null;
    }
    let railCommits = 0;
    let tuningCommits = 0;
    renderWithDevice(
      <>
        <SessionProbe />
        <Profiler id="rail" onRender={() => { railCommits += 1; }}>
          <SdrSettingsRail onCollapse={() => {}} />
        </Profiler>
        <Profiler id="tuning" onRender={() => { tuningCommits += 1; }}>
          <SdrTuning />
        </Profiler>
      </>,
      { wrapper: SdrProvider },
    );
    await act(async () => { expect(await sdrService.startScan()).toEqual({ ok: true }); });
    const before = { sessionRenders, railCommits, tuningCommits };
    const emit = vi.spyOn(eventBus, 'emit');
    // The engine's ticks, through the service's own handler (what a block
    // stream would publish at most 4 times a second).
    for (let i = 1; i <= 8; i++) act(() => sdrService.onScanState({ ...sdrService.scanEngine.snapshot(), progress: i / 10 }));
    expect(emit.mock.calls.filter(([name]) => name === 'sdrScan')).toHaveLength(8);
    expect(emit.mock.calls.filter(([name]) => name === 'sdrSettings')).toHaveLength(0);
    expect({ sessionRenders, railCommits, tuningCommits }).toEqual(before);
    // Positive control: a session change does commit both Profilers.
    act(() => sdrService.setVolume(31));
    expect(railCommits).toBeGreaterThan(before.railCommits);
    expect(tuningCommits).toBeGreaterThan(before.tuningCommits);
  });
});

describe('the phone Radio view renders no more than the desktop column', () => {
  const saved = {
    status: sdrService.status,
    radio: sdrService.radio,
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    activeVfoId: sdrService.activeVfoId,
    volume: sdrService.settings.volume,
  };
  afterEach(() => {
    resetMedia();
    Object.assign(sdrService, { status: saved.status, radio: saved.radio, activeVfoId: saved.activeVfoId });
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.settings.volume = saved.volume;
  });

  // A streaming stick without a stream: what the column reads while running.
  function running() {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.radio = { getSampleRate: () => 2_400_000, isBiasTeeEnabled: () => false, getDevice: () => null };
  }
  // 10 s of what a stream publishes on the fast channel: levels at 10 Hz,
  // the stream health at 2 Hz (the active VFO's meter moving each tick).
  function stream(seconds = 10) {
    const id = sdrService.activeVfoId;
    for (let tick = 0; tick < seconds * 10; tick++) {
      act(() => eventBus.emit('sdrLevels', { [id]: { dbfs: -70 + (tick % 7), open: tick % 3 !== 0, floor: -100, stereo: false, outside: false } }));
      if (tick % 5 === 0) {
        act(() => eventBus.emit('sdrHealth', { stats: null, streamHealth: { dropping: false, dropped: 0, pct: 0, lostPerSec: 0 } }));
      }
    }
  }
  // Commits of `ui` over a 10 s stream. A <Profiler> does not report an update
  // that reaches its subtree only through a context provider ABOVE it (React 19;
  // the root-or-fragment position makes no difference). The updates counted
  // here come from useSyncExternalStore subscriptions inside the components,
  // which it does report; the positive controls in each test keep that honest.
  function commitsOver10s(ui) {
    let commits = 0;
    const view = renderWithDevice(
      <>
        <Profiler id="probe" onRender={() => { commits += 1; }}>{ui}</Profiler>
      </>,
      { wrapper: SdrProvider },
    );
    const start = commits;
    const before = rendersNow();
    stream();
    return { result: commits - start, renders: rendersSince(before), view };
  }

  it('VolumeRow alone does not render on sdrLevels ticks, and does on a volume change', () => {
    running();
    const { result, view } = commitsOver10s(<VolumeRow />);
    expect(result).toBe(0);
    // The count is live: a session change does commit the row.
    let after = 0;
    view.rerender(
      <>
        <Profiler id="probe" onRender={() => { after += 1; }}><VolumeRow /></Profiler>
      </>,
    );
    after = 0;
    act(() => sdrService.setVolume(31));
    expect(after).toBeGreaterThan(0);
    expect(screen.getByRole('slider', { name: 'Volume' })).toHaveAttribute('aria-valuetext', '31');
  });

  it('inside the phone column the rows under the spectrum render on no tick (the VFO section does)', () => {
    running();
    setMedia({ [MOBILE_QUERY]: true });
    let commits = 0;
    renderWithDevice(
      <>
        <Profiler id="column" onRender={() => { commits += 1; }}><SdrCenterColumn /></Profiler>
      </>,
      { wrapper: SdrProvider },
    );
    expect(screen.getByRole('slider', { name: 'Volume' })).toBeInTheDocument();
    // The counter sees these rows at all (a key that never matched would
    // make the 0 below say nothing).
    for (const key of ['Slider:Volume', 'Select:Mode', 'IconButton:Mute VFO A']) {
      expect(primitiveRenders.get(key), key).toBeGreaterThan(0);
    }
    const before = rendersNow();
    const start = commits;
    stream();
    expect(commits - start).toBeGreaterThan(0); // the VFO section's meter did tick
    const rows = key => /^Slider:Volume$|^Select:|^IconButton:(Record|Add bookmark|Solo VFO A|Remove VFO A|Mute VFO A)$|^Button:$/.test(key);
    expect(rendersSince(before, rows)).toBe(0);
  });

  it('a 10 s stream renders the phone column no more than the desktop one', () => {
    running();
    const desktop = commitsOver10s(<SdrCenterColumn />);
    desktop.view.unmount();
    setMedia({ [MOBILE_QUERY]: true });
    const phone = commitsOver10s(<SdrCenterColumn />);
    expect(screen.getByRole('slider', { name: 'Volume' })).toBeInTheDocument();
    // Commits (one per tick on both), and the primitives rendered by them:
    // the desktop card's mode row re-renders with its meter, the phone's
    // rows under the spectrum do not.
    expect(desktop.result).toBeGreaterThan(0);
    expect(desktop.renders).toBeGreaterThan(0);
    expect(phone.result).toBeLessThanOrEqual(desktop.result);
    expect(phone.renders).toBeLessThanOrEqual(desktop.renders);
  });
});

// The
// service publishes the stick's capabilities in every settings snapshot.
// A fresh descriptor per snapshot would re-render every panel that gates a
// row on it, so the object stays the same until one of its inputs (the
// device, hfMode, the converter offset) changes.
const { memo } = await import('react');
const { default: SourceBody } = await import('@/features/sdr/SdrSettingsRail/SourceBody');
const { useSdrCapabilities } = await import('@/features/sdr/useSdrCapabilities');
const { rtlsdrCapabilities } = await import('@/sdr/sources/rtlsdr/rtlsdrCapabilities.js');

describe('the capabilities ride the settings snapshot, one object until an input changes', () => {
  it('five sdrSettings with unchanged inputs: the same frozen descriptor and one render of its reader; an HF change: a new one', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const caps = sdrService.snapshotSettings().capabilities;
    // The open Blog V4's descriptor (the rules), frozen.
    expect(caps).toBe(rtlsdrCapabilities(sdrService.deviceInfo, sdrService.settings));
    expect(Object.isFrozen(caps)).toBe(true);
    expect(caps).toMatchObject({ driverId: 'rtlsdr', label: 'Blog V4', chip: 'R828D', tcxo: true });
    let capsRenders = 0;
    let seen = null;
    // The Source body reads the whole session (gain, rate, centre) and so
    // renders on every settings event; what must not move is the part of it
    // gated on the capabilities, measured here by a memoised reader beside it.
    const CapsReader = memo(function CapsReader() {
      seen = useSdrCapabilities();
      capsRenders += 1;
      return null;
    });
    let sourceCommits = 0;
    renderWithDevice(
      <>
        <CapsReader />
        <Profiler id="source" onRender={() => { sourceCommits += 1; }}><SourceBody /></Profiler>
      </>,
      { wrapper: SdrProvider },
    );
    expect(seen).toBe(caps);
    // One render's worth (StrictMode calls the body twice per render).
    const oneRender = capsRenders;
    expect(oneRender).toBeGreaterThan(0);
    const sourceBefore = sourceCommits;
    const published = [];
    const onSettings = snapshot => published.push(snapshot.capabilities);
    eventBus.on('sdrSettings', onSettings);
    try {
      for (let i = 0; i < 5; i++) act(() => sdrService.setVolume(30 + i));
    } finally {
      eventBus.off('sdrSettings', onSettings);
    }
    expect(published).toHaveLength(5);
    for (const each of published) expect(each).toBe(caps);
    expect(capsRenders).toBe(oneRender);
    // Positive control: the five events did reach the Source body.
    expect(sourceCommits).toBeGreaterThan(sourceBefore);
    // An input changes (HF off: the V4's upconverter range goes): a new
    // descriptor, and its reader renders once more.
    await act(async () => { await sdrService.setHfMode('off'); });
    const off = sdrService.snapshotSettings().capabilities;
    expect(off).not.toBe(caps);
    expect(off.ranges).toEqual([{ fromHz: 24_000_000, toHz: caps.maxTuneHz }]);
    expect(seen).toBe(off);
    expect(capsRenders).toBe(2 * oneRender);
  });
});

// A waterfall mark travels on its own 'sdrMarks', and only
// its readers wake for it: the Events list, the Events tab's count (on its
// own clock, never per mark) and the waterfall's marks pass (a canvas
// paint, no React render). Nothing else in the column renders for a mark.
const { resetWaterfallMarksForTests } = await import('@/features/sdr/waterfallMarks');

describe('a new mark re-renders only the marks readers', () => {
  it('with Signals shown (the Output section is open for good), five marks commit nothing of the column; with Events open only its list renders', async () => {
    resetWaterfallMarksForTests();
    const savedHits = sdrService.scanHits;
    const hits = [];
    const addHit = n => {
      hits.push({ id: `perf${n}`, at: new Date().toISOString(), key: String(n), freqHz: 145_000_000 + n * 25_000, dbfs: -50, label: null, bookmarkId: null });
      sdrService.scanHits = Object.freeze([...hits]);
      act(() => { eventBus.emit('sdrScanHits', sdrService.scanHits); });
    };
    try {
      let commits = 0;
      const { user } = renderWithDevice(
        <Profiler id="column" onRender={() => { commits += 1; }}><SdrCenterColumn /></Profiler>,
        { wrapper: SdrProvider },
      );
      addHit(0);
      const before = rendersNow();
      const start = commits;
      for (let n = 1; n <= 5; n++) addHit(n);
      expect(commits - start).toBe(0);
      expect(rendersSince(before)).toBe(0);

      await user.click(screen.getByRole('tab', { name: /^Events/ }));
      const grid = screen.getByRole('grid', { name: 'Events' });
      const rows = () => within(grid).getAllByRole('row').filter(row => row.hasAttribute('data-mark-id')).length;
      expect(rows()).toBe(6);
      const prims = rendersNow();
      addHit(6);
      // The positive control: the list did take the mark.
      expect(rows()).toBe(7);
      // Every IconButton, Select and Slider of the column stayed put (the
      // list's own Clear is a Button, so Buttons are not counted here).
      expect(rendersSince(prims, key => !key.startsWith('Button:'))).toBe(0);
    } finally {
      sdrService.scanHits = savedHits;
      resetWaterfallMarksForTests();
    }
  });
});

// The squelch field and the Preset menu sit in the
// desktop card's mode row, which re-renders with the meter (the tab row
// reads the 10 Hz levels). Memoised on the VFO object and reading the
// session only, neither renders on a level tick; both do on a change of
// their own (the positive controls).
describe('the squelch field and the Preset menu render on no sdrLevels tick', () => {
  const kept = {
    status: sdrService.status,
    radio: sdrService.radio,
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    activeVfoId: sdrService.activeVfoId,
    presets: sdrService.presets,
    profilePresets: sdrService.profiles.presets,
  };
  afterEach(() => {
    act(() => eventBus.emit('sdrLevels', {}));
    Object.assign(sdrService, { status: kept.status, radio: kept.radio, activeVfoId: kept.activeVfoId, presets: kept.presets });
    sdrService.profiles.presets = kept.profilePresets;
    sdrService.vfos = JSON.parse(JSON.stringify(kept.vfos));
  });
  const mine = key => key === 'SquelchField:' || key === 'PresetMenu:';

  it('both exports are memoised', async () => {
    expect((await import('@/features/sdr/SdrTuning/SquelchField')).isMemoised).toBe(true);
    expect((await import('@/features/sdr/SdrTuning/PresetMenu')).isMemoised).toBe(true);
  });

  it('a 10 s stream renders the tune card at every tick and neither of them once', () => {
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.radio = { getSampleRate: () => 2_400_000, isBiasTeeEnabled: () => false, getDevice: () => null };
    renderWithDevice(<SdrTuning />, { wrapper: SdrProvider });
    expect(primitiveRenders.get('SquelchField:')).toBeGreaterThan(0);
    expect(primitiveRenders.get('PresetMenu:')).toBeGreaterThan(0);
    const before = rendersNow();
    const id = sdrService.activeVfoId;
    for (let tick = 0; tick < 100; tick++) {
      act(() => eventBus.emit('sdrLevels', { [id]: { dbfs: -70 + (tick % 7), open: tick % 3 !== 0, floor: -100, stereo: false, outside: false } }));
    }
    // The card around them did re-render (its mode row's selects, with the
    // meter: a context update a <Profiler> would not report, see above).
    expect(rendersSince(before, key => key.startsWith('Select:'))).toBeGreaterThan(0);
    expect(rendersSince(before, mine)).toBe(0);
    // Their own news does reach them.
    const squelch = rendersNow();
    act(() => sdrService.setVfoSquelchDb(id, -50));
    expect(rendersSince(squelch, key => key === 'SquelchField:')).toBeGreaterThan(0);
    const presets = rendersNow();
    act(() => { sdrService.savePreset({ name: 'Perf', parts: { demod: true } }); });
    expect(rendersSince(presets, key => key === 'PresetMenu:')).toBeGreaterThan(0);
  }, 30_000); // 100 commits of the whole card: seconds under a loaded suite
});
