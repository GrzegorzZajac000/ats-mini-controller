// Clean-room implementation of Oregon Scientific ISM sensor decoding, written
// from a specification built on the 2011 "Oregon Scientific RF Protocol Description"
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `oregon` protocol
// from the clean-room specification, its worked examples, the validity checks,
// the cost of one protocol module per train, 12 dB with ±10 % jitter through the
// real analyser, every decoded sensor leaving through an
// export alike (the former "mine" filter is gone) and fuzz. The
// signals are encoded here from the specification's rules.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { appendFileSync } from 'node:fs';
import { oregon, parseNibbles, resetOregon, tryDecode } from '@/sdr/decoders/ism/protocols/oregon.js';
import { ISM_PROTOCOLS } from '@/sdr/decoders/ism/protocols/index.js';
import { ISM_PROTOCOL_IDS } from '@/sdr/decoders/registry.js';
import { createDecoder } from '@/sdr/decoders/ism/decoder.js';
import { exportOutput, exportableView } from '@/sdr/decoders/exports.js';
import { medianRatio, nfmBaseline } from './helpers/decoderBudget.js';

afterAll(() => {
  if (process.env.SDR_BUDGET_OUT && globalThis.__budgets) appendFileSync(process.env.SDR_BUDGET_OUT, `${JSON.stringify(globalThis.__budgets)}\n`);
});
beforeEach(() => resetOregon());

const HALF = 1e6 / 2048;
const HEX = '0123456789ABCDEF';

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
function gauss(rand) {
  const u = Math.max(rand(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/** Payload nibbles (hex, without checksum) + the two checksum nibbles, low first. */
function withChecksum(hex) {
  const sum = [...hex].reduce((a, c) => a + HEX.indexOf(c), 0) & 0xff;
  return hex + HEX[sum & 15] + HEX[sum >> 4];
}
const nibbleBits = hex => [...hex].flatMap(c => {
  const v = HEX.indexOf(c);
  return [v & 1, (v >> 1) & 1, (v >> 2) & 1, (v >> 3) & 1];
});

/** On-air bits of a message (17- or 14-nibble hex incl. checksum). */
function onAir(hex, version = 3, { post = '00' } = {}) {
  const data = [...nibbleBits(hex), ...nibbleBits(post)];
  if (version === 3) return [...Array(24).fill(1), 0, 1, 0, 1, ...data];
  return [...Array(16).fill(1), 0, 1, 0, 1, ...data].flatMap(d => [1 - d, d]);
}

/** Bits → intervals [{ on, us }] (Manchester normal: first half = the bit), shortening applied. */
function intervals(bits, { shortenUs = 138.7, jitter = 0, rand = Math.random } = {}) {
  const halves = bits.flatMap(b => [b, 1 - b]);
  const out = [];
  for (const h of halves) {
    if (out.length && out.at(-1).on === !!h) out.at(-1).n += 1;
    else out.push({ on: !!h, n: 1 });
  }
  while (out.length && !out[0].on) out.shift();
  while (out.length && !out.at(-1).on) out.pop();
  return out.map(({ on, n }) => {
    const us = n * HALF + (on ? -shortenUs : shortenUs);
    return { on, us: us * (1 + (rand() * 2 - 1) * jitter) };
  });
}

/** Intervals → the analyser train shape (marks, spaces after each mark). */
function trainOf(ivs, atMs = 0) {
  return {
    atMs, modulation: 'ook', coding: 'manchester',
    marks: ivs.filter(i => i.on).map(i => i.us), spaces: ivs.filter(i => !i.on).map(i => i.us),
  };
}

const O1_EXAMPLE = '1D20485C480882835';

describe('Oregon Scientific: the specification\'s worked examples', () => {
  it('is in the ISM table under an id the registry names', () => {
    expect(ISM_PROTOCOLS).toContain(oregon);
    for (const p of ISM_PROTOCOLS) expect(ISM_PROTOCOL_IDS).toContain(p.id);
  });

  it('the source document\'s example checks and decodes as it states', () => {
    const nib = [...O1_EXAMPLE].map(c => HEX.indexOf(c));
    expect(parseNibbles(nib)).toEqual({ model: '1D20', sensorId: '1D20:85', channel: 3, tempC: -8.4, humPct: 28, battLow: true });
  });

  it('the v3.0 example: the 68 bits after sync decode to F824, 21.5 °C, 45 %', () => {
    const msg = '11110001010000101000110001010000101010000100000010100010000000111100';
    expect(nibbleBits(withChecksum('F82413A05120540'))).toEqual([...msg].map(Number));
    const bits = [...Array(24).fill(1), 0, 1, 0, 1, ...[...msg].map(Number), 0, 0, 0, 0, 0, 0, 0, 0];
    expect(tryDecode(trainOf(intervals(bits)))).toEqual({ model: 'F824', sensorId: 'F824:3A', channel: 1, tempC: 21.5, humPct: 45, battLow: false });
  });

  it('the interval durations for the preamble end and sync (within 2 µs)', () => {
    const ivs = intervals([1, 1, 0, 1, 0, 1, 1, 1, 1, 1]);
    const expected = [[1, 350], [0, 627], [1, 350], [0, 1115], [1, 838], [0, 1115], [1, 838], [0, 627], [1, 350], [0, 627], [1, 350], [0, 627]];
    expected.forEach(([on, us], i) => {
      expect(ivs[i].on).toBe(!!on);
      expect(Math.abs(ivs[i].us - us)).toBeLessThanOrEqual(2);
    });
  });

  it('decodes v3.0 and v2.1 of the same message, at both shortenings', () => {
    const want = parseNibbles([...O1_EXAMPLE].map(c => HEX.indexOf(c)));
    expect(tryDecode(trainOf(intervals(onAir(O1_EXAMPLE, 3)), 0))).toEqual(want);
    expect(tryDecode(trainOf(intervals(onAir(O1_EXAMPLE, 2), { shortenUs: 94 }), 10_000))).toEqual(want);
  });

  it('EC40 is temperature only (14 nibbles)', () => {
    const hex = withChecksum('EC4027101830');
    expect(hex).toHaveLength(14);
    expect(tryDecode(trainOf(intervals(onAir(hex))))).toEqual({ model: 'EC40', sensorId: 'EC40:71', channel: 2, tempC: 38.1, battLow: false });
  });

  it('v2.1: a repeated message whose first copy is broken gives the second', () => {
    const one = onAir(O1_EXAMPLE, 2);
    const broken = one.slice();
    broken[100] = broken[101]; // a 00/11 pair
    const ivs = [...intervals(broken, { shortenUs: 94 }), { on: false, us: 1_000 }, ...intervals(one, { shortenUs: 94 })];
    // the two copies joined by one long OFF (no gap)
    expect(tryDecode(trainOf(ivs))?.sensorId).toBe('1D20:85');
    expect(tryDecode(trainOf(intervals(broken, { shortenUs: 94 }), 1e6))).toBeNull();
  });

  it('a v2.1 repeat as a second train within 0.4 s gives no second row', () => {
    const t = intervals(onAir(O1_EXAMPLE, 2), { shortenUs: 94 });
    expect(tryDecode(trainOf(t, 1_000))).not.toBeNull();
    expect(tryDecode(trainOf(t, 1_200))).toBeNull();
    expect(tryDecode(trainOf(t, 60_000))).not.toBeNull();
  });
});

describe('Oregon Scientific: validity checks', () => {
  const rejects = hex => expect(tryDecode(trainOf(intervals(onAir(hex)), Math.random() * 1e9))).toBeNull();
  it('a wrong checksum', () => rejects(`${O1_EXAMPLE.slice(0, 15)}36`));
  it('a BCD digit above 9', () => rejects(withChecksum('1D2048508A08828')));
  it('temperature outside −50 … 70 °C', () => rejects(withChecksum('1D2048500080820')));
  it('an unknown sensor id', () => rejects(withChecksum('1A2D485C4808828')));
  it('a truncated message', () => {
    const bits = onAir(O1_EXAMPLE).slice(0, 24 + 4 + 60);
    expect(tryDecode(trainOf(intervals(bits)))).toBeNull();
  });
  it('FSK trains and bad input', () => {
    expect(tryDecode({ ...trainOf(intervals(onAir(O1_EXAMPLE))), modulation: 'fsk' })).toBeNull();
    expect(tryDecode(null)).toBeNull();
    expect(tryDecode({ modulation: 'ook', marks: [1, 'x', NaN], spaces: null })).toBeNull();
  });
  it('fuzz: random trains, bit flips and truncation never throw', () => {
    const rand = rng(49);
    const base = onAir(O1_EXAMPLE);
    for (let k = 0; k < 2_000; k++) {
      let ivs;
      if (k % 3 === 0) ivs = Array.from({ length: 1 + Math.floor(rand() * 200) }, (_, i) => ({ on: i % 2 === 0, us: rand() * 2_000 }));
      else {
        const bits = base.slice(0, Math.floor(rand() * base.length));
        for (let f = 0; f < 3; f++) bits[Math.floor(rand() * bits.length)] ^= 1;
        ivs = intervals(bits, { jitter: 0.2, rand });
      }
      expect(() => tryDecode(trainOf(ivs, k * 1_000))).not.toThrow();
    }
  });
});

// ---- Through the real analyser: IQ at 250 kS/s ----

const RATE = 250_000;
function synth(ivs, { snrDb = Infinity, rand, offsetHz = 20_000, leadUs = 3_000, tailUs = 12_000 } = {}) {
  const total = Math.round((leadUs + tailUs + ivs.reduce((a, b) => a + b.us, 0)) * RATE / 1e6);
  const I = new Float32Array(total);
  const Q = new Float32Array(total);
  const sigma = Number.isFinite(snrDb) ? Math.sqrt(1 / (2 * 10 ** (snrDb / 10))) : 0;
  let at = Math.round(leadUs * RATE / 1e6);
  let phase = 0;
  const step = (2 * Math.PI * offsetHz) / RATE;
  for (const iv of ivs) {
    const n = Math.round(iv.us * RATE / 1e6);
    for (let k = 0; k < n && at < total; k++, at++) {
      phase += step;
      if (iv.on) {
        I[at] = Math.cos(phase);
        Q[at] = Math.sin(phase);
      }
    }
  }
  if (sigma > 0) for (let k = 0; k < total; k++) {
    I[k] += sigma * gauss(rand);
    Q[k] += sigma * gauss(rand);
  }
  return { I, Q };
}
function feed(d, sig, atMs) {
  for (let k = 0; k < sig.I.length; k += 4_096) d.process({ I: sig.I.subarray(k, k + 4_096), Q: sig.Q.subarray(k, k + 4_096) }, RATE, atMs + (k / RATE) * 1000);
}
/** A sensor message for id/rolling/temperature tenths. */
function message(model, rolling, tenths, hum = 50) {
  const t = Math.abs(tenths);
  const body = `${model}1${HEX[rolling >> 4]}${HEX[rolling & 15]}0${t % 10}${Math.floor(t / 10) % 10}${Math.floor(t / 100)}${tenths < 0 ? 8 : 0}`;
  return withChecksum(model === 'EC40' ? body : `${body}${hum % 10}${Math.floor(hum / 10)}0`);
}

describe('Oregon through the real ISM decoder', () => {
  it('≥ 95 % of packets at 12 dB with ±10 % width jitter (v3.0 and v2.1)', () => {
    const rand = rng(12);
    const d = createDecoder({ rateHz: RATE, settings: {} });
    const N = 60;
    for (let k = 0; k < N; k++) {
      const hex = message(k % 2 ? 'F824' : '1D20', k, 100 + k);
      const ivs = intervals(onAir(hex, k % 3 === 0 ? 2 : 3), { shortenUs: k % 3 === 0 ? 94 : 138.7, jitter: 0.1, rand });
      feed(d, synth(ivs, { snrDb: 12, rand }), k * 1_000);
    }
    const sensors = d.snapshot().list.rows.filter(r => r.kind === 'sensor');
    const good = new Set(sensors.filter(r => r.tempC === (100 + Number.parseInt(r.sensorId.slice(-2), 16)) / 10).map(r => r.sensorId));
    (globalThis.__budgets ??= {}).B49oregon = good.size / N;
    console.log(`Oregon at 12 dB, ±10 %: ${good.size}/${N}`);
    expect(good.size).toBeGreaterThanOrEqual(0.95 * N);
    // No row is live only and none carries a "mine" mark.
    expect(sensors.every(r => !('liveOnly' in r) && !('mine' in r))).toBe(true);
  });

  it('60 s of noise gives no sensor row', () => {
    const rand = rng(60);
    const d = createDecoder({ rateHz: RATE, settings: {} });
    const n = RATE;
    for (let s = 0; s < 60; s++) {
      const I = new Float32Array(n);
      const Q = new Float32Array(n);
      for (let k = 0; k < n; k++) {
        I[k] = 0.3 * gauss(rand);
        Q[k] = 0.3 * gauss(rand);
      }
      feed(d, { I, Q }, s * 1_000);
    }
    const rows = d.snapshot()?.list.rows ?? [];
    expect(rows.filter(r => r.kind === 'sensor')).toHaveLength(0);
  }, 60_000);

  it('every sensor the decoder shows leaves through the CSV and JSON exports', async () => {
    const rand = rng(51);
    const ids = Array.from({ length: 12 }, (_, i) => ({ model: ['1D20', 'F824', 'EC40'][i % 3], rolling: i + 16 }));
    const d = createDecoder({ rateHz: RATE, settings: {} });
    for (let k = 0; k < 120; k++) {
      const id = ids[k % ids.length];
      feed(d, synth(intervals(onAir(message(id.model, id.rolling, k % 400))), { rand }), k * 1_000);
    }
    const view = d.snapshot();
    const shown = view.list.rows.filter(r => r.kind === 'sensor');
    expect(shown.length).toBeGreaterThan(0);
    const ex = exportableView(view);
    expect(ex.list.rows.filter(r => r.kind === 'sensor')).toEqual(shown);
    for (const format of ['csv', 'json']) {
      const res = exportOutput({ id: 'ism', legalClass: 'L0', status: 'decoding', view, atMs: 0 }, format);
      expect(res.ok, format).toBe(true);
      const text = await res.blob.text();
      for (const id of new Set(shown.map(r => r.sensorId))) expect(text, `${format} ${id}`).toContain(id);
    }
  }, 60_000);
});

describe('one protocol module per pulse train', () => {
  it('≤ 0.005× of the NFM baseline per train', () => {
    const trains = Array.from({ length: 50 }, (_, k) => trainOf(intervals(onAir(message('1D20', k, k), k % 2 ? 2 : 3)), k * 1e6));
    const ratio = medianRatio(() => {
      for (const t of trains) tryDecode(t);
    }, nfmBaseline()) / trains.length;
    (globalThis.__budgets ??= {}).B47protocol = ratio;
    console.log(`Oregon per train: ${ratio.toFixed(5)}×`);
    expect(ratio).toBeLessThanOrEqual(0.005);
  });
});
