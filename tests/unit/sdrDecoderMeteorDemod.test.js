// App code (not a port).
// The `meteor` demodulator: RRC, AGC, carrier loop and symbol timing for QPSK 72k and OQPSK 72k,
// soft symbols in an Int8 ring. The test signal is built here from first
// principles (Proakis, "Digital Communications": RRC pulse, QPSK/OQPSK
// mapping, AWGN at a stated Es/N0 per symbol) and imports nothing from
// src/sdr/decoders. The lrptGen replaces it as the end-to-end signal later.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync } from 'node:fs';
import { createRrcFilter, rrcTaps } from '@/sdr/decoders/meteor/rrc.js';
import { AGC_TARGET, createAgc } from '@/sdr/decoders/meteor/agc.js';
import { createPll, fastCos, fastSin } from '@/sdr/decoders/meteor/pll.js';
import { MODES, SOFT_NOMINAL, createMeteorDemod, createSoftRing } from '@/sdr/decoders/meteor/demod.js';
import { createDemodDecoder, installMeteorWorker } from '@/sdr/decoders/meteor/worker.js';
import * as load from '@/sdr/decoders/meteor/load.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';

const REPORT = process.env.SDR_L1_REPORT; // a file path: the measured numbers are appended there

function report(line) {
  if (REPORT) appendFileSync(REPORT, `${line}\n`);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// The synthetic signal (first principles).

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Root-raised-cosine impulse response at t symbols (Proakis, the textbook closed form). */
function rrcPulse(t, alpha) {
  if (t === 0) return 1 - alpha + (4 * alpha) / Math.PI;
  const edge = 1 / (4 * alpha);
  if (Math.abs(Math.abs(t) - edge) < 1e-9) {
    return (alpha / Math.SQRT2) * ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * alpha)) + (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * alpha)));
  }
  const num = Math.sin(Math.PI * t * (1 - alpha)) + 4 * alpha * t * Math.cos(Math.PI * t * (1 + alpha));
  return num / (Math.PI * t * (1 - (4 * alpha * t) ** 2));
}

const SPAN = 8; // symbols either side
const RES = 512; // table points per symbol
const PULSE = (() => {
  const n = 2 * SPAN * RES + 1;
  const out = new Float64Array(n + 1);
  for (let i = 0; i <= n; i++) out[i] = rrcPulse(i / RES - SPAN, 0.6);
  return out;
})();

function pulseAt(t) {
  const x = (t + SPAN) * RES;
  if (x <= 0 || x >= PULSE.length - 2) return 0;
  const i = Math.floor(x);
  const f = x - i;
  return PULSE[i] + (PULSE[i + 1] - PULSE[i]) * f;
}

/**
 * QPSK or OQPSK (Q delayed half a symbol) at `symbolRateHz × (1 + ppm·1e-6)`,
 * RRC α 0.6, on a carrier at f0Hz + dopplerRateHzS·t, plus AWGN at esN0Db per
 * symbol in the symbol-rate bandwidth. Returns IQ and the sent components
 * [I0, Q0, I1, Q1, …] as ±1.
 */
function qpskSignal({ rateHz, oqpsk, seconds, esN0Db = 8, f0Hz = 0, dopplerRateHzS = 0, ppm = 0, seed = 1, amplitude = 0.05, symbolRateHz = 72_000 }) {
  const rng = mulberry32(seed);
  const n = Math.round(rateHz * seconds);
  const symRate = symbolRateHz * (1 + ppm * 1e-6);
  const T = 1 / symRate;
  const count = Math.ceil(seconds * symRate) + 2 * SPAN + 2;
  const comps = new Int8Array(2 * count);
  for (let i = 0; i < comps.length; i++) comps[i] = rng() < 0.5 ? -1 : 1;
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const delay = oqpsk ? 0.5 : 0;
  let power = 0;
  const bi = new Float64Array(n);
  const bq = new Float64Array(n);
  for (let s = 0; s < n; s++) {
    const tSym = (s / rateHz) / T;
    const k0 = Math.floor(tSym) - SPAN;
    let vi = 0;
    let vq = 0;
    for (let k = Math.max(0, k0); k <= k0 + 2 * SPAN + 1 && k < count; k++) {
      vi += comps[2 * k] * pulseAt(tSym - k);
      vq += comps[2 * k + 1] * pulseAt(tSym - k - delay);
    }
    bi[s] = vi;
    bq[s] = vq;
    power += vi * vi + vq * vq;
  }
  power /= n;
  const scale = amplitude / Math.sqrt(power);
  const ps = amplitude * amplitude;
  const sigma2 = (ps * rateHz) / (symbolRateHz * 10 ** (esN0Db / 10));
  const sd = Math.sqrt(sigma2 / 2);
  let phase = rng() * 2 * Math.PI;
  for (let s = 0; s < n; s++) {
    const t = s / rateHz;
    const c = Math.cos(phase);
    const si = Math.sin(phase);
    const vi = bi[s] * scale;
    const vq = bq[s] * scale;
    const u1 = rng() || 1e-12;
    const u2 = rng();
    const r = Math.sqrt(-2 * Math.log(u1)) * sd;
    I[s] = vi * c - vq * si + r * Math.cos(2 * Math.PI * u2);
    Q[s] = vi * si + vq * c + r * Math.sin(2 * Math.PI * u2);
    phase += (2 * Math.PI * (f0Hz + dopplerRateHzS * t)) / rateHz;
    if (phase > Math.PI) phase -= 2 * Math.PI;
    else if (phase < -Math.PI) phase += 2 * Math.PI;
  }
  return { I, Q, comps, symRate };
}

/** Runs a demod over a signal in 16 384-sample blocks; returns every soft pair it wrote. */
function demodulate(signal, { rateHz, mode, block = 16_384, trace }) {
  const ring = createSoftRing(1 << 16);
  const demod = createMeteorDemod({ rateHz, mode, ring });
  const chunks = [];
  let total = 0;
  const buf = new Int8Array(1 << 16);
  for (let at = 0; at < signal.I.length; at += block) {
    const end = Math.min(signal.I.length, at + block);
    demod.process(signal.I.subarray(at, end), signal.Q.subarray(at, end));
    trace?.(demod.state(), end / rateHz);
    for (let n = ring.read(buf); n > 0; n = ring.read(buf)) {
      chunks.push(buf.slice(0, n));
      total += n;
    }
  }
  const soft = new Int8Array(total);
  let o = 0;
  for (const c of chunks) {
    soft.set(c, o);
    o += c.length;
  }
  return { soft, demod, ring };
}

const sgn = v => (v >= 0 ? 1 : -1);

/** Agreement of received component decisions with the sent ones under one alignment. */
function errorRate(soft, comps, m0, w, { d, swap, sE, sO }) {
  let errors = 0;
  let n = 0;
  for (let m = m0; m < m0 + w; m++) {
    const pair = m & ~1;
    const src = (swap ? pair + (1 - (m & 1)) : m) + d;
    if (src < 0 || src >= comps.length) continue;
    const want = comps[src] * ((m & 1) ? sO : sE);
    if (sgn(soft[m]) !== want) errors += 1;
    n += 1;
  }
  return n ? errors / n : 1;
}

/** The best of every alignment (component offset d, pair swap, two signs) over one window. */
function bestAlignment(soft, comps, m0, w, dFrom, dTo) {
  let best = { err: 2 };
  for (let d = dFrom; d <= dTo; d++) {
    for (const swap of [false, true]) {
      for (const sE of [1, -1]) {
        for (const sO of [1, -1]) {
          const a = { d, swap, sE, sO };
          const err = errorRate(soft, comps, m0, w, a);
          if (err < best.err) best = { ...a, err };
        }
      }
    }
  }
  return best;
}

const WINDOW = 2_000; // components (1 000 symbols, ~14 ms)

/**
 * Lock time: align on the last window, then walk back with that alignment
 * fixed until a window is wrong; every window after it is right. A symbol
 * slip (a shifted d) or a phase slip (another rotation) after lock therefore
 * moves the lock time to the slip.
 */
function lockAnalysis(soft, comps, symRate) {
  const last = soft.length - WINDOW - (soft.length % 2);
  const align = bestAlignment(soft, comps, last, WINDOW, -600, 600);
  let m = last;
  let worst = 0;
  while (m - WINDOW >= 0) {
    const err = errorRate(soft, comps, m - WINDOW, WINDOW, align);
    if (err > 0.05) break;
    worst = Math.max(worst, err);
    m -= WINDOW;
  }
  const lockSec = (m / 2 - align.d / 2) / symRate;
  const total = errorRate(soft, comps, m, last + WINDOW - m, align);
  return { align, lockSec, worstWindowErr: worst, serAfterLock: total };
}

function meanAbs(soft, from) {
  let s = 0;
  for (let i = from; i < soft.length; i++) s += Math.abs(soft[i]);
  return s / Math.max(1, soft.length - from);
}

// ---------------------------------------------------------------------------
// Pieces.

describe('meteor rrc (port of meteor_demod dsp/filter.c)', () => {
  it('lays the polyphase prototype out symmetric with its peak in the middle', () => {
    const interp = 5;
    const taps = rrcTaps(32, 150_000 / 72_000, 0.6, interp);
    const size = 65;
    expect(taps.length).toBe(size * interp);
    // Prototype order: stage i·interp + j sits at coeffs[j·size + i].
    const proto = new Float64Array(size * interp);
    for (let j = 0; j < interp; j++) for (let i = 0; i < size; i++) proto[i * interp + j] = taps[j * size + i];
    const mid = (proto.length - 1) / 2;
    for (let s = 0; s < proto.length; s++) expect(proto[s]).toBeCloseTo(proto[proto.length - 1 - s], 5);
    let arg = 0;
    for (let s = 1; s < proto.length; s++) if (proto[s] > proto[arg]) arg = s;
    expect(arg).toBe(mid);
  });

  it('is a root-Nyquist pulse: matched with itself it leaves little intersymbol interference', () => {
    const interp = 5;
    const osf = 4; // samples per symbol, so a symbol is exactly 20 prototype stages
    const taps = rrcTaps(32, osf, 0.6, interp);
    const size = 65;
    const proto = new Float64Array(size * interp);
    for (let j = 0; j < interp; j++) for (let i = 0; i < size; i++) proto[i * interp + j] = taps[j * size + i];
    const conv = new Float64Array(2 * proto.length - 1);
    for (let a = 0; a < proto.length; a++) for (let b = 0; b < proto.length; b++) conv[a + b] += proto[a] * proto[b];
    const centre = proto.length - 1;
    const step = osf * interp;
    let isi = 0;
    for (let k = 1; centre + k * step < conv.length; k++) isi = Math.max(isi, Math.abs(conv[centre + k * step]), Math.abs(conv[centre - k * step]));
    expect(isi / conv[centre]).toBeLessThan(0.03);
  });

  it('filters a pushed impulse back out as the coefficients of the asked phase', () => {
    const f = createRrcFilter({ order: 32, osf: 2.5, alpha: 0.6, interp: 5 });
    const taps = rrcTaps(32, 2.5, 0.6, 5);
    f.push(1, -2);
    for (let i = 0; i < 64; i++) f.push(0, 0);
    // The impulse is now the oldest sample: it meets the phase's first coefficient.
    for (let phase = 0; phase < 5; phase++) {
      f.get(phase);
      const c = taps[(5 - phase - 1) * 65];
      expect(f.re).toBeCloseTo(c, 6);
      expect(f.im).toBeCloseTo(-2 * c, 6);
    }
  });
});

describe('meteor agc (port of meteor_demod dsp/agc.c)', () => {
  it('brings the magnitude to AGC_TARGET and removes a DC bias', () => {
    const agc = createAgc();
    const rng = mulberry32(3);
    let last = 0;
    for (let i = 0; i < 200_000; i++) {
      const ph = rng() * 2 * Math.PI;
      agc.apply(150 * Math.cos(ph) + 40, 150 * Math.sin(ph) - 25);
      if (i > 190_000) last += Math.hypot(agc.re, agc.im);
    }
    expect(last / 9_999).toBeGreaterThan(AGC_TARGET * 0.97);
    expect(last / 9_999).toBeLessThan(AGC_TARGET * 1.03);
  });
});

describe('meteor pll (port of meteor_demod dsp/pll.c, dsp/sincos.c)', () => {
  // sincos.c is the polynomial 1 − B·z² + (B − 1)·z⁴ (B = 2 − π/4) over a
  // quarter turn: its own error peaks at 2.65e-3 (z = 0.5), plus Q14 rounding.
  it('fast sine and cosine stay within 3.5e-3 of Math over several turns', () => {
    let worst = 0;
    for (let x = -4 * Math.PI; x < 4 * Math.PI; x += 0.0007) {
      worst = Math.max(worst, Math.abs(fastSin(x) - Math.sin(x)), Math.abs(fastCos(x) - Math.cos(x)));
    }
    expect(worst).toBeLessThan(3.5e-3);
  });

  it('locks onto a rotating QPSK constellation and reads its rotation as its frequency', () => {
    const omega = 0.004; // rad per symbol
    const pll = createPll({ bw: (2 * Math.PI * 1) / (2 * 72_000), oqpsk: false, freqMax: 0.3 });
    const rng = mulberry32(9);
    let ph = 1.1;
    // The integrator's time constant is about α/β ≈ 16 000 symbols, so run 10 of them.
    for (let k = 0; k < 160_000; k++) {
      const re0 = (rng() < 0.5 ? -1 : 1) * 134;
      const im0 = (rng() < 0.5 ? -1 : 1) * 134;
      const re = re0 * Math.cos(ph) - im0 * Math.sin(ph);
      const im = re0 * Math.sin(ph) + im0 * Math.cos(ph);
      pll.mix(re, im);
      pll.update(pll.re, pll.im);
      ph += omega;
    }
    expect(pll.locked).toBe(true);
    expect(Math.abs(pll.freq - omega) / omega).toBeLessThan(0.01);
  });
});

describe('meteor soft-symbol ring', () => {
  it('hands out what was written, in order, in whole pairs', () => {
    const ring = createSoftRing(16);
    for (let k = 0; k < 5; k++) ring.write(k, -k);
    expect(ring.available()).toBe(10);
    const out = new Int8Array(7);
    expect(ring.read(out)).toBe(6); // an odd room still reads whole pairs
    expect([...out.subarray(0, 6)]).toEqual([0, 0, 1, -1, 2, -2]);
    expect(ring.available()).toBe(4);
  });

  it('drops the oldest pairs when full and counts them', () => {
    const ring = createSoftRing(8);
    for (let k = 0; k < 7; k++) ring.write(k, k);
    expect(ring.available()).toBe(8);
    expect(ring.dropped).toBe(6);
    const out = new Int8Array(8);
    expect(ring.read(out)).toBe(8);
    expect([...out]).toEqual([3, 3, 4, 4, 5, 5, 6, 6]);
    ring.reset();
    expect(ring.available()).toBe(0);
    expect(ring.dropped).toBe(0);
  });

  it('clamps to ±127', () => {
    const ring = createSoftRing(4);
    ring.write(500, -500);
    const out = new Int8Array(2);
    ring.read(out);
    expect([...out]).toEqual([127, -127]);
  });
});

// ---------------------------------------------------------------------------
// End to end.

const CASES = [
  { mode: 'qpsk72', rateHz: 150_000, f0Hz: 3_000, ppm: 30, seed: 11 },
  { mode: 'oqpsk72', rateHz: 150_000, f0Hz: -3_000, ppm: -30, seed: 12 },
  { mode: 'qpsk72', rateHz: 250_000, f0Hz: -2_000, ppm: -50, seed: 13 },
  { mode: 'oqpsk72', rateHz: 250_000, f0Hz: 2_500, ppm: 50, seed: 14 },
];

describe('meteor demod: lock', () => {
  it('names the two 72k modes', () => {
    expect(MODES.qpsk72).toEqual({ oqpsk: false, symbolRateHz: 72_000 });
    expect(MODES.oqpsk72).toEqual({ oqpsk: true, symbolRateHz: 72_000 });
  });

  for (const c of CASES) {
    it(`${c.mode} at ${c.rateHz / 1000} kS/s, ${c.f0Hz} Hz, ${c.ppm} ppm: locked within 1.5 s at Es/N0 8 dB`, () => {
      const sig = qpskSignal({ rateHz: c.rateHz, oqpsk: MODES[c.mode].oqpsk, seconds: 3, f0Hz: c.f0Hz, ppm: c.ppm, seed: c.seed });
      const states = [];
      const { soft } = demodulate(sig, { rateHz: c.rateHz, mode: c.mode, trace: (s, t) => states.push({ ...s, t }) });
      const a = lockAnalysis(soft, sig.comps, sig.symRate);
      const firstLock = states.find(s => s.locked)?.t ?? Infinity;
      const end = states.at(-1);
      report(`lock ${c.mode} ${c.rateHz} f0=${c.f0Hz} ppm=${c.ppm}: lock ${a.lockSec.toFixed(3)} s, loop says locked at ${firstLock.toFixed(3)} s, SER after lock ${(a.serAfterLock * 100).toFixed(2)} %, freq ${end.freqOffsetHz.toFixed(0)} Hz, mean |s| ${meanAbs(soft, soft.length >> 1).toFixed(1)}`);
      expect(a.lockSec).toBeLessThanOrEqual(1.5);
      expect(a.serAfterLock).toBeLessThan(0.03);
      expect(end.locked).toBe(true);
      expect(Math.abs(end.freqOffsetHz - c.f0Hz)).toBeLessThan(50);
      // The symbol count matches the (clock-shifted) symbol rate over 3 s within 1 %.
      expect(Math.abs(soft.length / 2 / 3 - sig.symRate) / sig.symRate).toBeLessThan(0.01);
    }, 60_000);
  }

  it('gives soft symbols on one AGC scale whatever the input level', () => {
    const means = [];
    for (const amplitude of [1e-3, 0.05, 3]) {
      const sig = qpskSignal({ rateHz: 150_000, oqpsk: false, seconds: 2, f0Hz: 1_000, seed: 21, amplitude });
      const { soft } = demodulate(sig, { rateHz: 150_000, mode: 'qpsk72' });
      means.push(meanAbs(soft, soft.length >> 1));
    }
    report(`soft scale: mean |s| at input amplitude 1e-3 / 0.05 / 3: ${means.map(m => m.toFixed(1)).join(' / ')} (SOFT_NOMINAL ${SOFT_NOMINAL})`);
    for (const m of means) {
      expect(m).toBeGreaterThan(SOFT_NOMINAL * 0.6);
      expect(m).toBeLessThan(SOFT_NOMINAL * 1.4);
    }
    expect(Math.max(...means) / Math.min(...means)).toBeLessThan(1.1);
  }, 60_000);

  it('switching mode resets the loops, and reset() empties nothing it does not own', () => {
    const ring = createSoftRing(1 << 12);
    const demod = createMeteorDemod({ rateHz: 150_000, mode: 'qpsk72', ring });
    const sig = qpskSignal({ rateHz: 150_000, oqpsk: false, seconds: 1, f0Hz: 500, seed: 5 });
    demod.process(sig.I, sig.Q);
    expect(demod.state().symbols).toBeGreaterThan(60_000);
    demod.setMode('oqpsk72');
    expect(demod.state()).toMatchObject({ locked: false, symbols: 0 });
    demod.process(sig.I.subarray(0, 1000), sig.Q.subarray(0, 1000));
    demod.reset();
    expect(demod.state()).toMatchObject({ locked: false, symbols: 0, freqOffsetHz: 0 });
  });
});

describe('meteor demod: noise', () => {
  for (const mode of ['qpsk72', 'oqpsk72']) {
    it(`${mode}: 10 s of noise never reads as locked`, () => {
      const rng = mulberry32(77);
      const ring = createSoftRing(1 << 16);
      const demod = createMeteorDemod({ rateHz: 150_000, mode, ring });
      const I = new Float32Array(16_384);
      const Q = new Float32Array(16_384);
      const buf = new Int8Array(1 << 16);
      let lockedBlocks = 0;
      for (let t = 0; t < 1_500_000; t += I.length) {
        for (let k = 0; k < I.length; k++) {
          const r = Math.sqrt(-2 * Math.log(rng() || 1e-12)) * 0.01;
          const a = 2 * Math.PI * rng();
          I[k] = r * Math.cos(a);
          Q[k] = r * Math.sin(a);
        }
        demod.process(I, Q);
        while (ring.read(buf) > 0);
        if (demod.state().locked) lockedBlocks += 1;
      }
      expect(lockedBlocks).toBe(0);
      expect(demod.state().everLocked).toBe(false);
    }, 60_000);
  }
});

describe('meteor load.js and worker.js', () => {
  it('load.js: the frozen transport, a module Worker on ./worker.js, no main-thread decoder', () => {
    expect(load.workerTransport).toEqual({ ring: 4, minSamples: 16_384 });
    expect(load.createWorker.length).toBe(0);
    const made = [];
    vi.stubGlobal('Worker', class { constructor(url, opts) { made.push([String(url), opts]); } });
    load.createWorker();
    expect(made).toHaveLength(1);
    expect(made[0][0]).toMatch(/\/meteor\/worker\.js/);
    expect(made[0][1]).toEqual({ type: 'module' });
    expect(load.createDecoder).toBeUndefined();
    expect(load.loadDecoder).toBeUndefined();
  });

  it('worker.js: init, blocks (buffers handed back), a snapshot whose lrpt view says locked', () => {
    const listeners = [];
    const posted = [];
    const target = {
      addEventListener: (type, fn) => listeners.push(fn),
      postMessage: (msg, transfer) => posted.push({ msg, transfer }),
      close() {},
    };
    // The demodulator-only factory, passed in: the default is decoder.js's createDecoder.
    installMeteorWorker(target, createDemodDecoder);
    const send = data => listeners.forEach(fn => fn({ data }));
    send({ type: 'init', rateHz: 150_000, settings: { mode: 'oqpsk72', receiverGrid: 'JO91' } });
    const sig = qpskSignal({ rateHz: 150_000, oqpsk: true, seconds: 1.5, f0Hz: 1_200, seed: 51 });
    for (let at = 0; at < sig.I.length; at += 16_384) {
      const I = sig.I.slice(at, at + 16_384);
      const Q = sig.Q.slice(at, at + 16_384);
      send({ type: 'block', I, Q, length: I.length, rateHz: 150_000, atMs: 1000 + at / 150 });
    }
    const returns = posted.filter(p => p.msg.type === 'return');
    expect(returns.length).toBe(Math.ceil(sig.I.length / 16_384));
    expect(returns[0].transfer).toEqual([returns[0].msg.I.buffer, returns[0].msg.Q.buffer]);
    send({ type: 'snapshot' });
    const snap = posted.filter(p => p.msg.type === 'snapshot').at(-1).msg;
    expect(posted.some(p => p.msg.type === 'error')).toBe(false);
    expect(snap.changed).toBe(true);
    expect(snap.view.lrpt).toMatchObject({ status: 'locked', mode: 'oqpsk72', framesOk: 0, truncated: false });
    expect(Math.abs(snap.view.lrpt.freqOffsetHz - 1_200)).toBeLessThanOrEqual(20);
    expect(snap.view.receiver).toEqual({ grid: 'JO91' });
    send({ type: 'snapshot' });
    expect(posted.filter(p => p.msg.type === 'snapshot').at(-1).msg.changed).toBe(false);
  });

  it('the interim decoder: auto and unknown modes run QPSK 72k; a mode change and reset start over', () => {
    const d = createDemodDecoder({ rateHz: 150_000, settings: { mode: 'auto' } });
    expect(d.stats().mode).toBe('qpsk72');
    d.setSettings({ mode: 'oqpsk72' });
    expect(d.stats().mode).toBe('oqpsk72');
    expect(d.snapshot().lrpt.status).toBe('searching');
    d.reset();
    expect(d.stats()).toMatchObject({ messages: 0, lockLost: 0 });
  });
});

describe('meteor demod: Doppler and clock', () => {
  const RAMPS = [
    { mode: 'qpsk72', f0Hz: 3_500, dopplerRateHzS: -40, ppm: 50, seed: 31 },
    { mode: 'oqpsk72', f0Hz: -3_500, dopplerRateHzS: 40, ppm: -50, seed: 32 },
  ];
  for (const c of RAMPS) {
    it(`${c.mode}: ${c.f0Hz} Hz at ${c.dopplerRateHzS} Hz/s with ${c.ppm} ppm, 60 s at Es/N0 8 dB, no slip`, () => {
      const sig = qpskSignal({ rateHz: 150_000, oqpsk: MODES[c.mode].oqpsk, seconds: 60, f0Hz: c.f0Hz, dopplerRateHzS: c.dopplerRateHzS, ppm: c.ppm, seed: c.seed });
      let lockLost = 0;
      const { soft, demod } = demodulate(sig, { rateHz: 150_000, mode: c.mode, trace: s => { lockLost = s.lockLost; } });
      const a = lockAnalysis(soft, sig.comps, sig.symRate);
      const s = demod.state();
      report(`ramp ${c.mode} ${c.f0Hz}→${c.f0Hz + 60 * c.dopplerRateHzS} Hz ppm=${c.ppm}: lock ${a.lockSec.toFixed(3)} s, worst 14 ms window ${(a.worstWindowErr * 100).toFixed(2)} %, SER ${(a.serAfterLock * 100).toFixed(2)} %, lockLost ${lockLost}, end freq ${s.freqOffsetHz.toFixed(0)} Hz, symbol rate ${s.symbolRateHz.toFixed(1)} (true ${sig.symRate.toFixed(1)})`);
      // Lock within 1.5 s and, from there to the end, one alignment: no symbol slip and no phase slip.
      expect(a.lockSec).toBeLessThanOrEqual(1.5);
      expect(a.serAfterLock).toBeLessThan(0.03);
      expect(Math.abs(s.freqOffsetHz - (c.f0Hz + 60 * c.dopplerRateHzS))).toBeLessThan(60);
      expect(Math.abs(s.symbolRateHz - sig.symRate)).toBeLessThan(3);
    }, 300_000);
  }
});

// ---------------------------------------------------------------------------
// CPU.

describe('meteor demod: CPU ≤ 0.25× one NFM VfoChannel at 2.4 MS/s', () => {
  const baseline = nfmBaseline();
  for (const c of [
    { mode: 'qpsk72', rateHz: 150_000 },
    { mode: 'oqpsk72', rateHz: 150_000 },
    { mode: 'qpsk72', rateHz: 250_000 },
    { mode: 'oqpsk72', rateHz: 250_000 },
  ]) {
    it(`${c.mode} at ${c.rateHz / 1000} kS/s`, () => {
      const sig = qpskSignal({ rateHz: c.rateHz, oqpsk: MODES[c.mode].oqpsk, seconds: 1, f0Hz: 1_500, seed: 41 });
      const ring = createSoftRing(1 << 18);
      const run = () => {
        const demod = createMeteorDemod({ rateHz: c.rateHz, mode: c.mode, ring });
        for (let at = 0; at < sig.I.length; at += 16_384) demod.process(sig.I.subarray(at, at + 16_384), sig.Q.subarray(at, at + 16_384));
        ring.reset();
      };
      const ratio = bestRatio(run, baseline);
      report(`CPU ${c.mode} ${c.rateHz}: ${ratio.toFixed(3)}×`);
      expect(ratio).toBeLessThanOrEqual(0.25);
    }, 120_000);
  }
});
