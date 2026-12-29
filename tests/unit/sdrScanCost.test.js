import { beforeAll, describe, expect, it, vi } from 'vitest';
import { SpectrumAnalyzer } from '@/sdr/dsp/spectrum';
import { VfoChannel } from '@/sdr/vfo/vfo-channel';
import { channelBins, channelPowersDb, levelNoiseBandwidthHz, noiseFloorPerBin, scanFftSize } from '@/sdr/scan/channelPower';
import { buildChannels, planWindows } from '@/sdr/scan/scanPlan';
import { ScanEngine } from '@/sdr/scan/scanEngine';
import { iqSource } from './helpers/scanSignal';

describe('channel power reads on the squelch scale', () => {
  const rate = 1_024_000;
  // The VFO's level is the RMS of its decimator's output, so its noise
  // reading spans the decimator's noise bandwidth, not the 12.5 kHz the
  // channel is set to: for NFM at 1.024 MS/s that is the 145-tap low-pass at
  // 0.45 × 56.9 kHz, 45.8 kHz wide (rate × Σh²). The scanner measures the
  // channel's own bins (so a neighbour 12.5 kHz away does not light it up)
  // and puts that reading on the meter's scale with the window's noise floor
  // over the rest of the meter's bandwidth.
  function measure(tones, noiseDbfs) {
    const src = iqSource({ rate, noiseDbfs, tones });
    const vfo = new VfoChannel({ sampleRate: rate, offsetHz: 200_000, mode: 'nfm', bandwidth: 12_500 });
    const analyzer = new SpectrumAnalyzer({ fftSize: 4096, window: 'blackman-harris' });
    const power = new Float32Array(4096);
    const bins = channelBins([{ freqHz: 200_000, bandwidthHz: 12_500 }], 0, 1, { fftSize: 4096, rateHz: rate, centreHz: 0, defaultBwHz: 12_500 });
    const level = { floorPerBin: 0, noiseBins: levelNoiseBandwidthHz(vfo) / (rate / 4096) };
    const out = new Float32Array(1);
    let sum = 0;
    let plain = 0;
    for (let k = 0; k < 40; k++) {
      const { I, Q } = src.next(16_384);
      vfo.process(I, Q);
      // The meter's smoothing starts from 0 dBFS: snapped after the first
      // block, it reads the signal, not the tail of its own settling.
      if (k === 0) vfo.snapSignalLevel();
      analyzer.feed(I, Q);
      analyzer.powerFrame(power);
      level.floorPerBin = noiseFloorPerBin(power, 0, 4095);
      if (k >= 20) {
        sum += 10 ** (channelPowersDb(power, bins, analyzer.enbw, out, level)[0] / 10);
        plain += 10 ** (channelPowersDb(power, bins, analyzer.enbw, out)[0] / 10);
      }
    }
    return { scan: 10 * Math.log10(sum / 20), plain: 10 * Math.log10(plain / 20), vfo: vfo.getSignalLevel(), meterHz: levelNoiseBandwidthHz(vfo) };
  }

  it('a carrier: within 1 dB of the VFO signal level, and at its own level', () => {
    const { scan, plain, vfo } = measure([{ offsetHz: 200_000, dbfs: -40 }], -70);
    expect(Math.abs(scan - vfo)).toBeLessThanOrEqual(1);
    expect(Math.abs(scan + 40)).toBeLessThanOrEqual(1);
    expect(Math.abs(plain + 40)).toBeLessThanOrEqual(1);
  });

  it('noise alone: within 2 dB of the VFO signal level', () => {
    const { scan, plain, vfo, meterHz } = measure([], -40);
    expect(Math.abs(scan - vfo)).toBeLessThanOrEqual(2);
    // The two bandwidths behind it: the channel's own bins read the noise in
    // 12.5 kHz (−59.1 dBFS here); the meter's 45.8 kHz is 5.6 dB more.
    expect(meterHz).toBeGreaterThan(45_000);
    expect(meterHz).toBeLessThan(46_500);
    expect(Math.abs(plain - (-40 + 10 * Math.log10(12_500 / rate)))).toBeLessThanOrEqual(0.5);
  });

  it('the window noise bandwidth: Blackman-Harris 2.0, Hann 1.5', () => {
    expect(new SpectrumAnalyzer({ fftSize: 4096, window: 'blackman-harris' }).enbw).toBeCloseTo(2.0, 1);
    expect(new SpectrumAnalyzer({ fftSize: 4096, window: 'hann' }).enbw).toBeCloseTo(1.5, 2);
  });

  it('the median floor of noise bins is their mean, and a carrier does not lift it', () => {
    const analyzer = new SpectrumAnalyzer({ fftSize: 2048, window: 'blackman-harris' });
    const power = new Float32Array(2048);
    // −50 dBFS over the whole rate: a bin holds σ²·ENBW/N of it.
    const { I, Q } = iqSource({ rate: 2_400_000, noiseDbfs: -50, tones: [{ offsetHz: 300_000, dbfs: -20 }] }).next(2048);
    analyzer.feed(I, Q);
    analyzer.powerFrame(power);
    const expected = (10 ** (-50 / 10) * analyzer.enbw) / 2048;
    expect(Math.abs(10 * Math.log10(noiseFloorPerBin(power, 0, 2047) / expected))).toBeLessThanOrEqual(0.5);
    // A scratch buffer is accepted (the engine passes one) and changes nothing.
    expect(noiseFloorPerBin(power, 0, 2047, new Float32Array(2048))).toBe(noiseFloorPerBin(power, 0, 2047));
  });

  it('sizes the scanner FFT from the narrowest channel, clamped', () => {
    expect(scanFftSize(2_400_000, 12_500)).toBe(2048);
    expect(scanFftSize(2_400_000, 6_250)).toBe(4096);
    expect(scanFftSize(240_000, 25_000)).toBe(1024);
    // The cap: 8192 (16 384 cost ~0.3× of one NFM VFO on its own).
    expect(scanFftSize(2_400_000, 100)).toBe(8192);
    expect(scanFftSize(2_400_000, 1_000)).toBe(8192);
    // Never more samples than one frame holds, at that size's cadence:
    // 8192 points fit 50 ms at 240 kS/s (12 000), not at 150 kS/s (7500),
    // where 4096 does not fit 25 ms either.
    expect(scanFftSize(240_000, 100)).toBe(8192);
    expect(scanFftSize(150_000, 100)).toBe(2048);
  });
});

describe('the scanner\'s analyser additions leave the display frames alone', () => {
  it('powerFrame is linear |X|² over the coherent gain, fftshifted, and touches no average', () => {
    const N = 2048;
    const rate = 2_400_000;
    const tone = () => {
      const I = new Float32Array(N);
      const Q = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        I[i] = 0.5 * Math.cos((2 * Math.PI * 100 * i) / N);
        Q[i] = 0.5 * Math.sin((2 * Math.PI * 100 * i) / N);
      }
      return { I, Q };
    };
    const a = new SpectrumAnalyzer({ fftSize: N, averaging: 0.3 });
    const b = new SpectrumAnalyzer({ fftSize: N, averaging: 0.3 });
    const power = new Float32Array(N);
    for (let k = 0; k < 3; k++) {
      const { I, Q } = tone();
      a.feed(I, Q);
      b.feed(I, Q);
      a.powerFrame(power);
      const fa = a.analyze(1000 + k * 50);
      const fb = b.analyze(1000 + k * 50);
      expect(Array.from(fa.db)).toEqual(Array.from(fb.db));
      expect(fa.floorDb).toBe(fb.floorDb);
    }
    expect(power[N / 2 + 100]).toBeCloseTo(0.25, 3);
    // Every bin, both halves: the dB frame analyze() draws, in linear power.
    const noisy = new SpectrumAnalyzer({ fftSize: N, averaging: 1 });
    const { I: nI, Q: nQ } = iqSource({ rate, noiseDbfs: -40, tones: [{ offsetHz: (-300 * rate) / N, dbfs: -10 }] }).next(N);
    noisy.feed(nI, nQ);
    const p = new Float32Array(N);
    noisy.powerFrame(p);
    const db = noisy.analyze(1000).db;
    for (let bin = 0; bin < N; bin++) expect(10 * Math.log10(p[bin])).toBeCloseTo(db[bin], 2);
    expect(p[N / 2 - 300]).toBeCloseTo(0.1, 2);
    expect(10 * Math.log10(power[N / 2 + 100])).toBeCloseTo(20 * Math.log10(0.5), 2);
    // reset(): no window until fed again, and the traces start over.
    a.reset();
    expect(a.ready).toBe(false);
    expect(a.analyze(2000)).toBeNull();
    const { I, Q } = tone();
    a.feed(I, Q);
    const fresh = new SpectrumAnalyzer({ fftSize: N, averaging: 0.3 });
    fresh.feed(I, Q);
    expect(Array.from(a.analyze(3000).db)).toEqual(Array.from(fresh.analyze(3000).db));
  });

  it('feeds a range of a block exactly like the block cut to that range', () => {
    const { I, Q } = iqSource({ rate: 2_400_000, noiseDbfs: -40 }).next(5000);
    const whole = new SpectrumAnalyzer({ fftSize: 1024 });
    const ranged = new SpectrumAnalyzer({ fftSize: 1024 });
    whole.feed(I.slice(0, 700), Q.slice(0, 700));
    whole.feed(I.slice(700, 4000), Q.slice(700, 4000));
    ranged.feed(I, Q, 0, 700);
    ranged.feed(I, Q, 700, 4000);
    const p = new Float32Array(1024);
    const r = new Float32Array(1024);
    whole.powerFrame(p);
    ranged.powerFrame(r);
    expect(Array.from(r)).toEqual(Array.from(p));
    // A short range only appends.
    whole.feed(I.slice(4000, 4100), Q.slice(4000, 4100));
    ranged.feed(I, Q, 4000, 4100);
    whole.powerFrame(p);
    ranged.powerFrame(r);
    expect(Array.from(r)).toEqual(Array.from(p));
  });
});

// One second of 2.4 MS/s in the stick's blocks (13.65 ms each), and the
// timing: the VFO and the scan run alternately, so a busy machine slows
// both alike instead of skewing the ratio.
const BUDGET_RATE = 2_400_000;
let budgetBlocks = null;
function blocksOfOneSecond() {
  if (budgetBlocks) return budgetBlocks;
  const BLOCK = 32_768;
  const src = iqSource({ rate: BUDGET_RATE, noiseDbfs: -45, tones: [{ offsetHz: 300_000, dbfs: -30 }] });
  budgetBlocks = [];
  for (let fed = 0; fed < BUDGET_RATE; fed += BLOCK) budgetBlocks.push(src.next(BLOCK));
  return budgetBlocks;
}
function interleaved(a, b, runs = 7) {
  a(); // warm the JIT
  b();
  const ta = [];
  const tb = [];
  for (let k = 0; k < runs; k++) {
    let t0 = performance.now();
    a();
    ta.push(performance.now() - t0);
    t0 = performance.now();
    b();
    tb.push(performance.now() - t0);
  }
  const median = xs => xs.sort((x, y) => x - y)[xs.length >> 1];
  return [median(ta), median(tb)];
}
function oneNfmVfo() {
  const vfo = new VfoChannel({ sampleRate: BUDGET_RATE, offsetHz: 300_000, mode: 'nfm', bandwidth: 12_500 });
  for (const { I, Q } of blocksOfOneSecond()) vfo.process(I, Q);
}
// A plan that starts measuring at once: the capture is its window.
function settledPlan(scanner) {
  const { channels } = buildChannels(scanner, []);
  const first = planWindows(channels, { rateHz: BUDGET_RATE, captureCentreHz: channels[0].freqHz });
  return { channels, ...planWindows(channels, { rateHz: BUDGET_RATE, captureCentreHz: first.windows[0].centreHz }) };
}
function scanOf(plan) {
  return () => {
    const engine = new ScanEngine({ hop: async () => {} });
    engine.start(plan, { dwellMs: 100, resumeMs: 3000, onSignal: 'log', threshold: { auto: true }, lockouts: [], levelBwHz: 45_000 });
    for (const { I, Q } of blocksOfOneSecond()) engine.feed(I, Q, BUDGET_RATE);
  };
}
function withSilentConsole(body) {
  const spies = ['log', 'info', 'warn', 'error', 'debug'].map(m => vi.spyOn(console, m));
  try {
    body();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

describe('the scanner budget', () => {
  // The second of signal both cases time against is built here, once.
  beforeAll(() => {
    blocksOfOneSecond();
  }, 60_000);

  // Measured 2026-10-15 (Node 24.12, Apple M1 Max, interleaved): one NFM VFO
  // ~65 ms for the second of stream, the 161-channel one-window scan ~3.6 ms
  // (a 2048-point FFT every 25 ms plus the median floor), 0.055–0.056×.
  // One window now holds 129 of those channels (144.2–145.8):
  // 0.031–0.037× on 2026-10-16, a loaded host (VFO 115–132 ms); the
  // 898-channel 1 kHz case below 0.062–0.073×.
  it('costs at most a quarter of one NFM VFO on the same second at 2.4 MS/s, and logs nothing', () => {
    withSilentConsole(() => {
      // The most of 2 m one window holds (0.75 of the rate).
      const plan = settledPlan({ source: 'range', fromHz: 144_200_000, toHz: 145_800_000, stepHz: 12_500, group: null, list: [] });
      expect(plan).toMatchObject({ ok: true, hops: false, recentre: false });
      const [vfoMs, scanMs] = interleaved(oneNfmVfo, scanOf(plan));
      // CI (CPU_BUDGETS=skip) runs both but compares no times.
      if (process.env.CPU_BUDGETS !== 'skip') expect(scanMs / vfoMs).toBeLessThanOrEqual(0.25);
      // The tripwire: a change that doubles the scan's cost shows here long
      // before it reaches the budget.
      if (process.env.CPU_BUDGETS !== 'skip') expect(scanMs / vfoMs).toBeLessThanOrEqual(0.12);
    });
    // Eight timed runs of each (~1.3 s alone): room for a loaded machine.
  }, 15_000);

  it('stays inside the quarter for the worst plan the 8192 cap allows', () => {
    withSilentConsole(() => {
      // 1 kHz is the narrowest step 2.4 MS/s takes (two bins of 293 Hz);
      // 898 channels fill one window on one side of DC (0.75 of the rate
      // now; 1001 at the earlier 0.85). Measured as above then: 0.115×
      // (7.4 ms) with the 8192-point FFT every 50 ms; it was 0.23× every
      // 25 ms (0.21× on another machine), hence SCAN_LARGE_FRAME_MS.
      const plan = settledPlan({ source: 'range', fromHz: 144_000_000, toHz: 144_897_000, stepHz: 1_000, group: null, list: [] });
      expect(plan).toMatchObject({ ok: true, hops: false, recentre: false });
      expect(scanFftSize(BUDGET_RATE, 1_000)).toBe(8192);
      const [vfoMs, scanMs] = interleaved(oneNfmVfo, scanOf(plan));
      if (process.env.CPU_BUDGETS !== 'skip') expect(scanMs / vfoMs).toBeLessThanOrEqual(0.25);
    });
  }, 15_000);
});
