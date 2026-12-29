// App code (not a port).
// The DAB mode I OFDM front end
// (dab/prs.js, dab/mapper.js, dab/ofdm.js) against the test transmitter in
// helpers/dabTestSignal.js, a second transcription of ETSI EN 300 401's
// tables that imports nothing from src/sdr/decoders. The OFDM stage's
// CPU budget (≤ 0.5× one NFM VfoChannel at 2.4 MS/s).
import { describe, expect, it } from 'vitest';
import { MODE_I, prsReference } from '@/sdr/decoders/dab/prs.js';
import { carrierMap } from '@/sdr/decoders/dab/mapper.js';
import { createOfdm } from '@/sdr/decoders/dab/ofdm.js';
import { CARRIERS, F, FRAME, K, dabSignal, noiseOnly, prsQuarter } from './helpers/dabTestSignal.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';

const QUARTER = [[1, 0], [0, 1], [-1, 0], [0, -1]];

/** Runs the OFDM over a signal in blocks of `block` samples (or the sizes `sizes` cycles through). */
function run(signal, { sizes = [131_072] } = {}) {
  const frames = [];
  const ofdm = createOfdm({ onFrame: soft => frames.push(Int8Array.from(soft)) });
  let at = 0;
  let s = 0;
  while (at < signal.I.length) {
    const n = Math.min(sizes[s++ % sizes.length], signal.I.length - at);
    ofdm.process(signal.I.subarray(at, at + n), signal.Q.subarray(at, at + n));
    at += n;
  }
  return { frames, ofdm };
}

/** The share of the FIC bits whose soft sign says the transmitted bit (positive = 1). */
function ficAgreement(soft, bits) {
  let ok = 0;
  for (let i = 0; i < bits.length; i++) if ((soft[i] > 0 ? 1 : 0) === bits[i] && soft[i] !== 0) ok += 1;
  return ok / bits.length;
}

/** Matches each decoded frame to the transmitted frame whose FIC it agrees with best. */
function bestAgreements(frames, ficBits) {
  return frames.map(f => Math.max(...ficBits.map(b => ficAgreement(f, b))));
}

describe('dab mode I tables (EN 300 401 §14)', () => {
  it('the mode I parameters (Table 38 at 2.048 MS/s)', () => {
    expect(MODE_I).toMatchObject({ fft: 2048, guard: 504, symbol: 2552, nullLen: 2656, symbols: 76, carriers: 1536 });
    expect(MODE_I.nullLen + MODE_I.symbols * MODE_I.symbol).toBe(196_608);
    expect(Object.isFrozen(MODE_I)).toBe(true);
  });

  it('the PRS (§14.3.2) equals the independent transcription, carrier by carrier, with DC and the guard bins empty', () => {
    const { re, im } = prsReference();
    expect(re.length).toBe(2048);
    let carriers = 0;
    for (let bin = 0; bin < 2048; bin++) {
      const k = bin < 1024 ? bin : bin - 2048;
      if (k === 0 || Math.abs(k) > 768) {
        expect([re[bin], im[bin]]).toEqual([0, 0]);
        continue;
      }
      const [r, i] = QUARTER[prsQuarter(k)];
      expect(re[bin]).toBeCloseTo(r, 6);
      expect(im[bin]).toBeCloseTo(i, 6);
      carriers += 1;
    }
    expect(carriers).toBe(1536);
  });

  it('the frequency interleaver (§14.6.1) is a permutation and equals the transcription', () => {
    const map = carrierMap();
    expect(map.length).toBe(K);
    expect(new Set(map).size).toBe(K);
    for (let n = 0; n < K; n++) expect(CARRIERS[map[n]]).toBe(F[n]);
  });
});

describe('dab OFDM demodulator', () => {
  it('a clean signal: every frame after the first null is found and its FIC bits come out (soft sign = bit)', () => {
    const sig = dabSignal({ frames: 4, snrDb: 40 });
    const { frames, ofdm } = run(sig);
    expect(frames.length).toBeGreaterThanOrEqual(3);
    expect(frames[0].length).toBe(75 * 2 * K);
    for (const a of bestAgreements(frames, sig.ficBits)) expect(a).toBeGreaterThan(0.999);
    expect(ofdm.stats().frames).toBe(frames.length);
  });

  it('the block size does not change the result', () => {
    const sig = dabSignal({ frames: 3, snrDb: 40 });
    const a = run(sig).frames;
    const b = run(sig, { sizes: [4096, 1000, 77_777, 131_072, 3] }).frames;
    expect(b.length).toBe(a.length);
    for (let f = 0; f < a.length; f++) expect(ficAgreement(b[f], a[f].map(v => (v > 0 ? 1 : 0)))).toBeGreaterThan(0.999);
  });

  it.each([
    ['+25 kHz', { offsetHz: 25_000 }],
    ['−25 kHz', { offsetHz: -25_000 }],
    ['+1.3 carriers', { offsetHz: 1_300 }],
    ['+20 ppm', { ppm: 20 }],
    ['−20 ppm and +12 kHz', { ppm: -20, offsetHz: 12_000 }],
  ])('carrier offset and sample clock: %s', (_name, impair) => {
    const sig = dabSignal({ frames: 5, snrDb: 30, ...impair });
    const { frames } = run(sig);
    expect(frames.length).toBeGreaterThanOrEqual(3);
    // The first frame after lock may still carry the coarse estimate's settling; the rest are clean.
    for (const a of bestAgreements(frames.slice(1), sig.ficBits)) expect(a).toBeGreaterThan(0.99);
  });

  it('setSymbols: only the asked-for data symbols are demodulated (the FIC alone), the rest read 0', () => {
    const sig = dabSignal({ frames: 3, snrDb: 40 });
    const full = run(sig).frames;
    const frames = [];
    const ofdm = createOfdm({ onFrame: soft => frames.push(Int8Array.from(soft)) });
    ofdm.setSymbols([[0, 3], [40, 42]]);
    for (let at = 0; at < sig.I.length; at += 131_072) ofdm.process(sig.I.subarray(at, at + 131_072), sig.Q.subarray(at, at + 131_072));
    expect(frames.length).toBe(full.length);
    const sym = l => [l * 2 * K, (l + 1) * 2 * K];
    for (let f = 0; f < frames.length; f++) {
      for (const l of [0, 1, 2, 40, 41]) expect(frames[f].subarray(...sym(l))).toEqual(full[f].subarray(...sym(l)));
      for (const l of [3, 10, 39, 42, 74]) expect(frames[f].subarray(...sym(l)).every(v => v === 0)).toBe(true);
    }
    ofdm.setSymbols(null);
  });

  it('noise alone never synchronises (no frame)', () => {
    const { frames, ofdm } = run(noiseOnly(3 * 2_048_000));
    expect(frames.length).toBe(0);
    expect(ofdm.stats().frames).toBe(0);
  });

  it('a signal that stops is followed by a resync, not a stream of garbage frames', () => {
    const a = dabSignal({ frames: 3, snrDb: 30, seed: 1 });
    const gap = noiseOnly(FRAME * 2, { sigma: 0.02 });
    const b = dabSignal({ frames: 3, snrDb: 30, seed: 2, lead: 777 });
    const cat = (...xs) => {
      const n = xs.reduce((s, x) => s + x.I.length, 0);
      const I = new Float32Array(n);
      const Q = new Float32Array(n);
      let at = 0;
      for (const x of xs) { I.set(x.I, at); Q.set(x.Q, at); at += x.I.length; }
      return { I, Q };
    };
    const { frames, ofdm } = run(cat(a, gap, b));
    const ok = bestAgreements(frames, [...a.ficBits, ...b.ficBits]).filter(v => v > 0.99).length;
    expect(ok).toBeGreaterThanOrEqual(3);
    expect(ofdm.stats().syncLost).toBeGreaterThanOrEqual(1);
  });

  it('null and PRS sync, coarse and fine frequency, DQPSK, de-interleave ≤ 0.5× an NFM VFO', () => {
    const second = dabSignal({ frames: 11, snrDb: 20, offsetHz: 3_000 });
    const n = 2_048_000;
    const I = second.I.subarray(0, n);
    const Q = second.Q.subarray(0, n);
    const ofdm = createOfdm({ onFrame: () => {} });
    const fn = () => {
      for (let at = 0; at < n; at += 131_072) ofdm.process(I.subarray(at, at + 131_072), Q.subarray(at, at + 131_072));
    };
    const baseline = nfmBaseline();
    const ratio = bestRatio(fn, baseline);
    // The table alone (the default: the FIC's three symbols demodulated).
    ofdm.setSymbols([[0, 3]]);
    const ficOnly = bestRatio(fn, baseline);
    console.info(`dab OFDM: all 75 symbols ${ratio.toFixed(3)}× NFM; FIC only ${ficOnly.toFixed(3)}×`);
    expect(ofdm.stats().frames).toBeGreaterThan(5);
    expect(ratio).toBeLessThanOrEqual(0.5);
    expect(ficOnly).toBeLessThan(ratio);
  }, 120_000);
});
