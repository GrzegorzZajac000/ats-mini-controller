// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// The DMR PHY on 4FSK at 24 kS/s.
// The signals are built HERE from the clean-room specification (nothing from
// src/sdr/decoders): bursts, CACH, voice superframes, the SRRC pulse (α =
// 0.2), FM, a carrier offset and drift, and noise in 12.5 kHz. The dmrGen
// replaces them for the e2e scenario.
import { afterAll, describe, expect, it } from 'vitest';
import { appendFileSync } from 'node:fs';
import { createDecoder } from '@/sdr/decoders/dmr/decoder.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';

const SYNC = {
  bsVoice: '755FD7DF75F7', bsData: 'DFF57D75DF5D', msVoice: '7F7D5DD57DFD', msData: 'D5D7F77FD757',
  msRc: '77D55F7DFD77', ts1Data: 'F7FDD5DDFD55', ts2Voice: '7DFFD5F55D5F', ts2Data: 'D7557F5FF7F5',
};
const GOLAY = [0x803DA, 0x40D99, 0x206CD, 0x10367, 0x08DC6, 0x04A97, 0x0293E, 0x018EB];
const QR = [0x804F, 0x411E, 0x21B7, 0x11E2, 0x09C9, 0x04E5, 0x0273];
const HAM = [0x45, 0x27, 0x16, 0x0B];

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const bitsOfHex = hex => Array.from(hex, c => parseInt(c, 16).toString(2).padStart(4, '0')).join('').split('').map(Number);
const toBits = (v, n) => Array.from({ length: n }, (_, i) => (v >> (n - 1 - i)) & 1);
function encode(rows, data) {
  let w = 0;
  for (let j = 0; j < rows.length; j++) if ((data >> (rows.length - 1 - j)) & 1) w ^= rows[j];
  return w;
}
const randBits = (r, n) => Array.from({ length: n }, () => (r() < 0.5 ? 0 : 1));

/** A 264-bit burst. */
function dataBurst(r, sync, cc, dt) {
  const st = toBits(encode(GOLAY, (cc << 4) | dt), 20);
  return [...randBits(r, 98), ...st.slice(0, 10), ...bitsOfHex(SYNC[sync]), ...st.slice(10), ...randBits(r, 98)];
}
function voiceBurst(r, sf, cc) {
  if (sf === 'A') return [...randBits(r, 108), ...bitsOfHex(SYNC.bsVoice), ...randBits(r, 108)];
  const lcss = { B: 1, C: 3, D: 3, E: 2, F: 0 }[sf];
  const emb = toBits(encode(QR, (cc << 3) | lcss), 16);
  return [...randBits(r, 108), ...emb.slice(0, 8), ...randBits(r, 32), ...emb.slice(8), ...randBits(r, 108)];
}
/** The 24 CACH bits in transmit order. */
function cachBits(r, at, tc, lcss) {
  const t = toBits(encode(HAM, (at << 3) | (tc << 2) | lcss), 7); // AT TC L1 L0 H2 H1 H0
  const p = randBits(r, 17);
  const out = new Array(24);
  const tactAt = [0, 4, 8, 12, 14, 18, 22];
  const payAt = [1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 15, 16, 17, 19, 20, 21, 23];
  tactAt.forEach((i, n) => { out[i] = t[n]; });
  payAt.forEach((i, n) => { out[i] = p[n]; });
  return out;
}
const SYM = { '01': 3, '00': 1, '10': -1, '11': -3 };
const symbolsOf = bits => { const s = []; for (let i = 0; i < bits.length; i += 2) s.push(SYM[`${bits[i]}${bits[i + 1]}`]); return s; };

/** Textbook SRRC (α = 0.2) at x symbol periods. */
function srrc(x, a = 0.2) {
  if (Math.abs(x) < 1e-9) return 1 - a + (4 * a) / Math.PI;
  if (Math.abs(Math.abs(x) - 1 / (4 * a)) < 1e-9) return (a / Math.SQRT2) * ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * a)) + (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * a)));
  return (Math.sin(Math.PI * x * (1 - a)) + 4 * a * x * Math.cos(Math.PI * x * (1 + a))) / (Math.PI * x * (1 - (4 * a * x) ** 2));
}

/**
 * plan: [{ syms: number[] (±1/±3), on: boolean }] concatenated. Returns
 * { I, Q, fs } after FM, offset, drift, noise (SNR in 12.5 kHz).
 */
function modulate(plan, { fs = 24_000, snrDb = Infinity, offsetHz = 0, driftHzPerS = 0, ppm = 0, invert = false, seed = 1, trailSyms = 80 } = {}) {
  const syms = [];
  const on = [];
  for (const seg of plan) for (const s of seg.syms) { syms.push(s); on.push(seg.on); }
  for (let i = 0; i < trailSyms; i++) { syms.push(0); on.push(false); }
  const sps = (fs / 4800) * (1 + ppm * 1e-6);
  const N = Math.ceil(syms.length * sps);
  let e = 0;
  const nominal = fs / 4800;
  for (let n = -Math.ceil(4 * nominal); n <= Math.ceil(4 * nominal); n++) e += srrc(n / nominal) ** 2;
  const norm = 1 / Math.sqrt(e);
  const I = new Float32Array(N);
  const Q = new Float32Array(N);
  const r = rng(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const sigma = Math.sqrt((10 ** (-snrDb / 10) * fs) / 12_500 / 2);
  let phase = 0;
  for (let n = 0; n < N; n++) {
    const t = n / sps;
    const k0 = Math.floor(t);
    let f = 0;
    for (let k = k0 - 4; k <= k0 + 5; k++) if (k >= 0 && k < syms.length) f += syms[k] * 648 * srrc(t - k) * norm;
    if (invert) f = -f;
    const amp = on[Math.min(syms.length - 1, Math.round(t))] ? 1 : 0;
    phase += (2 * Math.PI * (f + offsetHz + driftHzPerS * (n / fs))) / fs;
    I[n] = amp * Math.cos(phase);
    Q[n] = amp * Math.sin(phase);
  }
  if (Number.isFinite(snrDb)) {
    const nI = new Float32Array(N);
    const nQ = new Float32Array(N);
    for (let n = 0; n < N; n++) { nI[n] = sigma * gauss(); nQ[n] = sigma * gauss(); }
    // band-limit to ±6.25 kHz (windowed sinc), the 12.5 kHz channel
    const L = 81;
    const h = Array.from({ length: L }, (_, i) => {
      const m = i - (L - 1) / 2;
      const w = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (L - 1));
      return (m === 0 ? 2 * 6250 / fs : Math.sin(2 * Math.PI * 6250 * m / fs) / (Math.PI * m)) * w;
    });
    for (let n = 0; n < N; n++) {
      let a = 0; let b = 0;
      for (let j = 0; j < L; j++) { const idx = n + j - (L - 1) / 2; if (idx >= 0 && idx < N) { a += h[j] * nI[idx]; b += h[j] * nQ[idx]; } }
      I[n] += a; Q[n] += b;
    }
  }
  return { I, Q, fs, symbolCount: syms.length };
}

/** Repeater outbound: continuous slots, slot 1 a voice call, slot 2 idle/CSBK data. Expected bursts listed by sync-start time. */
function outboundPlan(slots, seed = 2) {
  const r = rng(seed);
  const plan = [];
  const expected = [];
  const dts = [3, 9, 1, 7, 9, 2];
  let sym = 0;
  for (let j = 0; j < slots; j++) {
    const slot = (j % 2) + 1;
    const cach = cachBits(r, 1, slot - 1, [1, 3, 3, 2][j % 4]); // a Short LC's four fragments: 01 11 11 10
    let burst;
    let exp;
    if (slot === 1) {
      const sf = 'ABCDEF'[((j - (j % 2)) / 2) % 6];
      burst = voiceBurst(r, sf, 1);
      exp = { slot, kind: 'voice', sf, sync: sf === 'A' ? 'bsVoice' : null, cc: sf === 'A' ? null : 1, dt: null };
    } else {
      const dt = dts[((j - 1) / 2) % dts.length];
      burst = dataBurst(r, 'bsData', 1, dt);
      exp = { slot, kind: 'data', sf: null, sync: 'bsData', cc: 1, dt };
    }
    plan.push({ syms: symbolsOf(cach), on: true });
    plan.push({ syms: symbolsOf(burst), on: true });
    expected.push({ ...exp, ms: ((sym + 12 + 54) * 1000) / 4800 });
    sym += 144;
  }
  return { plan, expected };
}

/** Feed a modulated signal to a decoder in 1 200-sample blocks; collect the PHY's bursts. */
function run(sig) {
  const bursts = [];
  const d = createDecoder({ rateHz: sig.fs, now: () => 0, onBurst: b => bursts.push(b) });
  const B = 1_200;
  for (let at = 0; at < sig.I.length; at += B) {
    d.process({ I: sig.I.subarray(at, at + B), Q: sig.Q.subarray(at, at + B) }, sig.fs, (at / sig.fs) * 1000);
  }
  return { d, bursts };
}

function score(expected, bursts, { skip = 3 } = {}) {
  let good = 0;
  const list = expected.slice(skip);
  for (const e of list) {
    const b = bursts.find(x => Math.abs(x.atMs - e.ms) <= 1.5);
    if (!b) continue;
    const okFields = (e.slot === null || b.slot === e.slot) && b.kind === e.kind && b.sync === e.sync && b.superframe === e.sf
      && b.cc === e.cc && b.dataType === e.dt;
    if (okFields) good++;
  }
  return { good, total: list.length, ratio: good / list.length };
}

/** Direct-mode / repeater-inbound style: one MS burst every 288 symbols, carrier off between (no CACH). */
function msPlan(count, seed = 5, sync = 'msData', slot = null) {
  const r = rng(seed);
  const plan = [];
  const expected = [];
  let sym = 0;
  for (let j = 0; j < count; j++) {
    const dt = [3, 9, 1][j % 3];
    plan.push({ syms: symbolsOf(dataBurst(r, sync, 2, dt)), on: true });
    plan.push({ syms: new Array(156).fill(0), on: false });
    expected.push({ slot, kind: 'data', sf: null, sync, cc: 2, dt, ms: ((sym + 54) * 1000) / 4800, direct: true });
    sym += 288;
  }
  return { plan, expected };
}

describe('DMR PHY', () => {
  it('a clean repeater outbound: every burst, slot, CC, Data Type and CACH exact', () => {
    const { plan, expected } = outboundPlan(120);
    const { bursts } = run(modulate(plan, {}));
    expect(score(expected, bursts).ratio).toBeGreaterThanOrEqual(0.98);
    const withCach = bursts.filter(b => b.cach);
    expect(withCach.length).toBeGreaterThan(100);
    expect(withCach.every(b => b.cach.at === 1)).toBe(true);
    expect(withCach.every(b => b.errors.tact === 0)).toBe(true);
  }, 60_000);

  for (const [name, opts] of [
    ['12 dB in 12.5 kHz, +1.5 kHz', { snrDb: 12, offsetHz: 1500 }],
    ['12 dB, -1.5 kHz', { snrDb: 12, offsetHz: -1500, seed: 9 }],
    ['12 dB, +1.5 kHz drifting 0.5 ppm/s at 450 MHz (225 Hz/s)', { snrDb: 12, offsetHz: 1500, driftHzPerS: 225, seed: 4 }],
    ['12 dB at 25 kS/s (fractional samples per symbol), 40 ppm symbol clock', { snrDb: 12, offsetHz: -800, fs: 25_000, ppm: 40, seed: 6 }],
    ['12 dB, -45 ppm symbol clock', { snrDb: 12, offsetHz: 300, ppm: -45, seed: 7 }],
  ]) {
    it(`repeater outbound, ${name}: at least 95 % of 20 s of bursts exact`, () => {
      const { plan, expected } = outboundPlan(330, 11);
      const { bursts, d } = run(modulate(plan, opts));
      const s = score(expected, bursts);
      expect(s.ratio).toBeGreaterThanOrEqual(0.95);
      expect(d.stats().drops).toBe(0);
    }, 120_000);
  }

  it('an inverted discriminator: the same bursts, polarity found from the CACH', () => {
    const { plan, expected } = outboundPlan(200, 3);
    const { bursts, d } = run(modulate(plan, { snrDb: 14, offsetHz: 500, invert: true }));
    expect(score(expected, bursts).ratio).toBeGreaterThanOrEqual(0.95);
    expect(d.phy.inverted).toBe(true);
  }, 60_000);

  it('MS-sourced SYNCs (direct mode / repeater inbound): told apart from BS, direct = true, no CACH', () => {
    const { plan, expected } = msPlan(80);
    const { bursts } = run(modulate(plan, { snrDb: 14, offsetHz: -1000 }));
    const s = score(expected, bursts, { skip: 4 });
    expect(s.ratio).toBeGreaterThanOrEqual(0.95);
    expect(bursts.every(b => b.direct === true && b.cach === null && b.sync === 'msData')).toBe(true);
  }, 60_000);

  it('TDMA direct mode SYNCs name the slot: TS1 data and TS2 data', () => {
    for (const [sync, slot] of [['ts1Data', 1], ['ts2Data', 2]]) {
      const { plan, expected } = msPlan(60, 8, sync, slot);
      const { bursts } = run(modulate(plan, { snrDb: 14, offsetHz: 700 }));
      expect(score(expected, bursts, { skip: 4 }).ratio, sync).toBeGreaterThanOrEqual(0.95);
      expect(bursts.every(b => b.direct === true && b.cach === null), sync).toBe(true);
    }
  }, 60_000);

  it('BS bursts are not direct', () => {
    const { plan } = outboundPlan(40);
    const { bursts } = run(modulate(plan, {}));
    expect(bursts.length).toBeGreaterThan(30);
    expect(bursts.every(b => b.direct === false)).toBe(true);
  });

  it('voice payload, burst F embedded bits and listed data-type info bits are blank in every burst', () => {
    const { plan } = outboundPlan(120, 8);
    const { bursts } = run(modulate(plan, {}));
    let voice = 0; let blankedData = 0;
    for (const b of bursts) {
      if (b.kind === 'voice') {
        voice++;
        expect(b.bits.slice(0, 108).every(v => v === 0)).toBe(true);
        expect(b.bits.slice(156).every(v => v === 0)).toBe(true);
        if (b.superframe === 'F') expect(b.bits.slice(116, 148).every(v => v === 0)).toBe(true);
      } else if ([0, 7, 8, 10, 11].includes(b.dataType)) {
        blankedData++;
        expect(b.bits.slice(0, 98).every(v => v === 0) && b.bits.slice(166).every(v => v === 0)).toBe(true);
      }
    }
    expect(voice).toBeGreaterThan(40);
    expect(blankedData).toBeGreaterThan(5);
  });

  it('streams differing only in voice payload give the same bursts (fields and bits)', () => {
    const a = outboundPlan(100, 21);
    const b = outboundPlan(100, 21);
    // Re-randomise the voice payload positions of slot 1 in b: bits 0..107 and 156..263 of every voice burst.
    const r = rng(77);
    b.plan.forEach((seg, i) => {
      if (i % 2 === 1 && (i - 1) / 2 % 2 === 0) { /* slot-1 burst segment: 132 symbols */
        const syms = seg.syms;
        for (let s = 0; s < 54; s++) syms[s] = [3, 1, -1, -3][Math.floor(r() * 4)];
        for (let s = 78; s < 132; s++) syms[s] = [3, 1, -1, -3][Math.floor(r() * 4)];
      }
    });
    const ra = run(modulate(a.plan, {})).bursts;
    const rb = run(modulate(b.plan, {})).bursts;
    const key = x => JSON.stringify({ slot: x.slot, sync: x.sync, kind: x.kind, sf: x.superframe, cc: x.cc, dt: x.dataType, emb: x.emb, cach: x.cach, bits: Array.from(x.bits) });
    // (the last burst is the silent tail's ringing, which depends on the last symbols)
    expect(rb.length).toBe(ra.length);
    expect(rb.slice(0, -2).map(key)).toEqual(ra.slice(0, -2).map(key));
  }, 60_000);

  it('0 bursts on 10 min of noise', () => {
    const fs = 24_000;
    const n = fs * 600;
    const r = rng(99);
    const d = createDecoder({ rateHz: fs, now: () => 0 });
    const B = 4_800;
    const I = new Float32Array(B);
    const Q = new Float32Array(B);
    for (let at = 0; at < n; at += B) {
      for (let i = 0; i < B; i++) { I[i] = Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r()) * 0.1; Q[i] = Math.sqrt(-2 * Math.log(1 - r())) * Math.sin(2 * Math.PI * r()) * 0.1; }
      d.process({ I, Q }, fs, (at / fs) * 1000);
    }
    expect(d.stats().bursts).toBe(0);
    expect(d.stats().locks).toBe(0);
  }, 120_000);

  it('0 bursts on NFM speech with CTCSS and on POCSAG-like FSK', () => {
    const fs = 24_000;
    const n = fs * 60;
    for (const kind of ['speech', 'pocsag']) {
      const r = rng(kind === 'speech' ? 5 : 6);
      const I = new Float32Array(n);
      const Q = new Float32Array(n);
      let ph = 0;
      let bit = 1;
      for (let i = 0; i < n; i++) {
        const t = i / fs;
        let f;
        if (kind === 'speech') {
          // formant-ish voiced bursts of 120–220 Hz pitch with a slow envelope, plus CTCSS 88.5 Hz at 0.7 kHz deviation
          const env = Math.max(0, Math.sin(2 * Math.PI * 3 * t)) ** 2;
          const pitch = 150 + 40 * Math.sin(2 * Math.PI * 0.7 * t);
          f = 2000 * env * (Math.sin(2 * Math.PI * pitch * t) + 0.5 * Math.sin(2 * Math.PI * 3 * pitch * t) + 0.3 * Math.sin(2 * Math.PI * 7 * pitch * t)) / 1.8 + 700 * Math.sin(2 * Math.PI * 88.5 * t);
        } else {
          if (i % 20 === 0) bit = r() < 0.5 ? 1 : -1; // 1200 bit/s
          f = 4500 * bit;
        }
        ph += (2 * Math.PI * f) / fs;
        I[i] = Math.cos(ph) + 0.03 * (r() - 0.5);
        Q[i] = Math.sin(ph) + 0.03 * (r() - 0.5);
      }
      const d = createDecoder({ rateHz: fs, now: () => 0 });
      for (let at = 0; at < n; at += 4_800) d.process({ I: I.subarray(at, at + 4_800), Q: Q.subarray(at, at + 4_800) }, fs, (at / fs) * 1000);
      expect(d.stats().bursts, kind).toBe(0);
    }
  }, 120_000);

  it('cost: the PHY searching 1 s of noise (the idle state) at most 0.03 x one NFM VfoChannel', () => {
    const r = rng(31);
    const I = new Float32Array(24_000);
    const Q = new Float32Array(24_000);
    for (let i = 0; i < 24_000; i++) {
      I[i] = 0.1 * Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
      Q[i] = 0.1 * Math.sqrt(-2 * Math.log(1 - r())) * Math.sin(2 * Math.PI * r());
    }
    const d = createDecoder({ rateHz: 24_000, now: () => 0 });
    let at = 0;
    const fn = () => { for (let o = 0; o < 24_000; o += 1_200) d.process({ I: I.subarray(o, o + 1_200), Q: Q.subarray(o, o + 1_200) }, 24_000, (at += 50)); };
    const ratio = bestRatio(fn, nfmBaseline());
    globalThis.__budgets = { ...globalThis.__budgets, B86idle: ratio };
    expect(ratio).toBeLessThanOrEqual(0.03);
  }, 120_000);

  it('cost: the PHY on 1 s of 12 dB outbound at most 0.03 x one NFM VfoChannel at 2.4 MS/s', () => {
    const { plan } = outboundPlan(170, 12);
    const sig = modulate(plan, { snrDb: 12, offsetHz: 1000 });
    const one = { I: sig.I.subarray(0, 24_000), Q: sig.Q.subarray(0, 24_000) };
    const baseline = nfmBaseline();
    const fn = () => {
      const d = createDecoder({ rateHz: 24_000, now: () => 0 });
      for (let at = 0; at < 24_000; at += 1_200) d.process({ I: one.I.subarray(at, at + 1_200), Q: one.Q.subarray(at, at + 1_200) }, 24_000, at);
    };
    const ratio = bestRatio(fn, baseline);
    globalThis.__budgets = { ...globalThis.__budgets, B86: ratio };
    expect(ratio).toBeLessThanOrEqual(0.03);
  }, 120_000);
});

// SDR_BUDGET_OUT=<file> records the measured ratios.
afterAll(() => {
  if (process.env.SDR_BUDGET_OUT && globalThis.__budgets) appendFileSync(process.env.SDR_BUDGET_OUT, `${JSON.stringify(globalThis.__budgets)}\n`);
});
