// App code (not a port). Hardware finding 6: WFM audio from the real
// stick peaked at 2.82 with 0.07–0.14 % of the samples beyond ±1, which the
// output clips hard. A soft limiter at the end of the master chain (every
// mode): transparent below −1 dBFS, never beyond ±1, and no audible
// distortion: THD below 1 % for a −6 dBFS sine.
import { describe, expect, it } from 'vitest';
import { MasterChain, SOFT_LIMIT_KNEE } from '@/sdr/dsp/master';

const RATE = 48_000;
const sine = (n, hz, amplitude) => Float32Array.from({ length: n }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / RATE));
const flat = () => new MasterChain({ sampleRate: RATE, filter: 'none', bassDb: 0, trebleDb: 0 });

// THD of a sine at `hz` (an integer number of cycles in the buffer): the
// harmonics 2…10 against the fundamental, by single-bin DFTs.
function thd(buf, hz) {
  const power = k => {
    let re = 0;
    let im = 0;
    for (let i = 0; i < buf.length; i++) {
      const w = (2 * Math.PI * hz * k * i) / RATE;
      re += buf[i] * Math.cos(w);
      im += buf[i] * Math.sin(w);
    }
    return re * re + im * im;
  };
  let harmonics = 0;
  for (let k = 2; k <= 10; k++) harmonics += power(k);
  return Math.sqrt(harmonics / power(1));
}

// Programme-like WFM audio (synthetic, the capture's shape): RMS about
// −12.9 dBFS, a heavy-tailed distribution and a few peaks up to 2.8.
function fmProgramme(n, seed = 3) {
  let s = seed >>> 0;
  const uniform = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) + 0.5) / 4294967296;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    // Laplacian samples (scale 0.16: RMS ≈ 0.226 = −12.9 dBFS).
    const u = uniform() - 0.5;
    out[i] = -0.16 * Math.sign(u) * Math.log(1 - 2 * Math.abs(u));
  }
  for (let k = 0; k < 40; k++) out[Math.floor(uniform() * n)] = (uniform() < 0.5 ? -1 : 1) * (1.5 + 1.3 * uniform());
  return out;
}

describe('the master chain\'s soft limiter', () => {
  it('should knee at −1 dBFS', () => {
    expect(SOFT_LIMIT_KNEE).toBeCloseTo(10 ** (-1 / 20), 6);
  });

  it('should leave a −6 dBFS sine untouched (THD below 1 %, in fact none)', () => {
    const tone = sine(48_000, 1_000, 10 ** (-6 / 20));
    const out = tone.slice();
    flat().processMono(out);
    expect(out).toEqual(tone);
    expect(thd(out, 1_000)).toBeLessThan(0.01);
  });

  it('should keep every sample of WFM programme peaks within ±1, and leave those below −1 dBFS as they were', () => {
    const left = fmProgramme(96_000, 3);
    const right = fmProgramme(96_000, 4);
    const inL = left.slice();
    const inR = right.slice();
    expect(Math.max(...inL.map(Math.abs))).toBeGreaterThan(2.5);
    flat().processStereo(left, right);
    let changed = 0;
    for (const [input, output] of [[inL, left], [inR, right]]) {
      for (let i = 0; i < input.length; i++) {
        expect(Math.abs(output[i])).toBeLessThanOrEqual(1);
        if (Math.abs(input[i]) <= SOFT_LIMIT_KNEE) expect(output[i]).toBe(input[i]);
        else {
          changed++;
          // Gentle: the sign kept, louder stays louder, still above the knee.
          expect(Math.sign(output[i])).toBe(Math.sign(input[i]));
          expect(Math.abs(output[i])).toBeGreaterThan(SOFT_LIMIT_KNEE);
        }
      }
    }
    expect(changed).toBeGreaterThan(0);
  });

  it('should be monotonic and continuous at the knee', () => {
    const ramp = Float32Array.from({ length: 4001 }, (_, i) => -4 + (8 * i) / 4000);
    const out = ramp.slice();
    flat().processMono(out);
    for (let i = 1; i < out.length; i++) expect(out[i]).toBeGreaterThanOrEqual(out[i - 1]);
    const justAbove = new Float32Array([SOFT_LIMIT_KNEE + 1e-4]);
    flat().processMono(justAbove);
    expect(justAbove[0]).toBeCloseTo(SOFT_LIMIT_KNEE + 1e-4, 4);
  });

  it('should limit after the filters and shelves too (a +12 dB bass shelf on a −6 dBFS 100 Hz tone)', () => {
    const tone = sine(48_000, 100, 10 ** (-6 / 20));
    const master = new MasterChain({ sampleRate: RATE, filter: 'none', bassDb: 12, trebleDb: 0 });
    master.processMono(tone);
    expect(Math.max(...tone.map(Math.abs))).toBeLessThanOrEqual(1);
  });
});
