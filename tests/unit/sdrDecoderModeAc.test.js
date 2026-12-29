// App code (not a port). The Mode A/C checks: the independent modeacGen drives adsb/modeac.js
// and the decoder around it. Properties are asserted, not predicted values.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as modeacModule from '@/sdr/decoders/adsb/modeac.js';
import { createDecoder } from '@/sdr/decoders/adsb/decoder.js';
import { resetBlocks } from '@/sdr/decoders/adsb/blocks.js';
import { feed } from './helpers/adsbTestSignal.js';
import { bestRatio, nfmBaseline } from './helpers/decoderBudget.js';
import {
  ALL_CODES, VALID_ALTITUDE_CODES, codeOf, df11, df17, df5, garbledPair, gillhamFeet, modeAcScene, modeSStream,
  octalOf, randomMe, replyTrain, rng,
} from './helpers/modeacGen.js';

const { createModeAcDetector, gillhamToFeet } = modeacModule;
vi.mock('@/sdr/decoders/adsb/modeac.js', async orig => {
  const actual = await orig();
  return { ...actual, createModeAcDetector: vi.fn(actual.createModeAcDetector) };
});

const FS = 2_400_000;
let spies;
beforeEach(() => { spies = ['log', 'info', 'warn', 'error', 'debug'].map(k => vi.spyOn(console, k)); });
afterEach(() => {
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  resetBlocks();
});

function detect(mag, opts, exclude) {
  const det = createModeAcDetector({ fs: FS });
  const out = [];
  det.scan(mag, 1, mag.length - 80, r => out.push({ ...r }), exclude ? { exclude } : undefined);
  return out;
}

describe('gillhamToFeet', () => {
  it('agrees with the table on every code and accepts exactly 1278', () => {
    let valid = 0;
    for (const c of ALL_CODES) {
      const f = gillhamToFeet(c);
      expect(f).toBe(gillhamFeet(c));
      if (f !== null) valid += 1;
    }
    expect(valid).toBe(VALID_ALTITUDE_CODES.length);
    expect(valid).toBe(1278);
  });
  it('gives the worked examples', () => {
    expect(gillhamToFeet(codeOf('1234'))).toBe(32_400);
    expect(gillhamToFeet(codeOf('4130'))).toBe(3_100);
    expect(gillhamToFeet(codeOf('6520'))).toBe(10_000);
    expect(gillhamToFeet(codeOf('5124'))).toBe(35_000);
    expect(gillhamToFeet(codeOf('5424'))).toBe(38_000);
    for (const o of ['0040', '0060', '7700', '7600', '7500', '2000', '0000', '0001']) expect(gillhamToFeet(codeOf(o))).toBeNull();
  });
});

describe('the Mode A/C PHY at 2.4 MS/s', () => {
  it('reads all 4096 codes (SPI and X mixed) at 17 dB pulse SNR, at least 95 % exactly, and each code once', () => {
    const r = rng(11);
    const flags = ALL_CODES.map(() => ({ spi: r() < 0.2, x: r() < 0.1 }));
    const scene = replyTrain({ codes: ALL_CODES, perReply: i => flags[i], pulseSnrDb: 17, seed: 5, jitterUs: 0.05, ampSpreadDb: 1 });
    const got = detect(scene.mag);
    const exact = scene.truth.filter(t => got.some(g => !g.garbled && g.code === t.code && Math.abs(g.atSample - t.atSample) <= 3));
    process.stdout.write(`Mode A/C 17 dB: ${(exact.length / ALL_CODES.length).toFixed(4)} exact, ${got.length} replies\n`);
    expect(exact.length / ALL_CODES.length).toBeGreaterThanOrEqual(0.95);
    const wrong = got.filter(g => !g.garbled && !scene.truth.some(t => t.code === g.code && Math.abs(g.atSample - t.atSample) <= 3));
    expect(wrong.length / ALL_CODES.length).toBeLessThanOrEqual(0.01);
    // spi and x flags follow the truth where the code is right.
    const flagged = scene.truth.map((t, i) => ({ t, g: got.find(g => !g.garbled && g.code === t.code && Math.abs(g.atSample - t.atSample) <= 3), f: flags[i] }))
      .filter(e => e.g);
    expect(flagged.filter(e => e.g.spi === e.f.spi).length / flagged.length).toBeGreaterThanOrEqual(0.98);
  }, 60_000);

  it('reads clean replies exactly at high SNR for every code', () => {
    const scene = replyTrain({ codes: ALL_CODES, pulseSnrDb: 30, seed: 6 });
    const got = detect(scene.mag);
    expect(got.filter(g => !g.garbled)).toHaveLength(4096);
    for (const t of scene.truth) expect(got.some(g => g.code === t.code && Math.abs(g.atSample - t.atSample) <= 3)).toBe(true);
  }, 60_000);

  it('flags two overlapping replies as garbled and reports no wrong code for them', () => {
    let wrong = 0;
    let garbled = 0;
    let pairs = 0;
    const r = rng(21);
    for (let i = 0; i < 300; i++) {
      const a = { code: Math.floor(r() * 4096) };
      const b = { code: Math.floor(r() * 4096), levelDb: -3 * r() };
      const scene = garbledPair({ a, b, offsetUs: 1 + r() * 23, pulseSnrDb: 25, seed: 100 + i });
      const got = detect(scene.mag);
      pairs += 1;
      if (got.some(g => g.garbled)) garbled += 1;
      wrong += got.filter(g => !g.garbled && g.code !== a.code && g.code !== b.code).length;
      // a clean-looking report must not come out of the overlap at all
      expect(got.filter(g => !g.garbled)).toHaveLength(0);
    }
    expect(garbled / pairs).toBeGreaterThanOrEqual(0.95);
    expect(wrong / pairs).toBeLessThanOrEqual(0.01);
  }, 60_000);

  it('does not call a lone SPI reply garbled (C2 and SPI sit 20.3 us apart)', () => {
    const scene = replyTrain({ codes: [codeOf('1234'), codeOf('0123'), codeOf('7421')], perReply: () => ({ spi: true }), pulseSnrDb: 30, seed: 2 });
    const got = detect(scene.mag);
    expect(got.filter(g => g.garbled)).toHaveLength(0);
    expect(got.filter(g => g.spi)).toHaveLength(3);
  });

  it('finds no phantom Mode A/C in a DF17/DF11 stream: the exclusion span and the quiet gaps each work', () => {
    const s = modeSStream({ count: 400, seed: 9, pulseSnrDb: 25 });
    const spu = FS / 1e6;
    const spans = s.truth.filter(t => t.type === 'modeS').map(t => [Math.floor((t.atUs - 1) * spu), Math.ceil((t.atUs + t.lengthUs + 1) * spu)]);
    expect(detect(s.mag, undefined, spans)).toHaveLength(0);
    // quiet gaps alone (no exclusion): at most a rare genuine-looking pair.
    expect(detect(s.mag).filter(g => !g.garbled).length).toBeLessThanOrEqual(2);
    // and a stream of pure noise
    const noise = modeAcScene({ seconds: 0.1, pulseSnrDb: 17, seed: 3 });
    expect(detect(noise.mag)).toHaveLength(0);
  }, 60_000);
});

describe('the Mode A/C PHY is rate-independent', () => {
  // Rates the RTL-SDR offers at and above the decoder's minCaptureRateHz (2.0 MS/s).
  const RATES = [2_000_000, 2_048_000, 2_400_000, 2_560_000, 3_200_000];
  const decodeAt = (rateHz, mag, block) => {
    const det = createModeAcDetector({ fs: rateHz });
    const out = [];
    if (!block) {
      det.scan(mag, 1, mag.length, r => out.push({ ...r }));
      return out;
    }
    for (let at = 0; at < mag.length; at += block) {
      const part = mag.subarray(at, at + block);
      det.scan(part, 0, part.length, r => out.push({ ...r, atSample: r.atSample + at }), { absBase: at });
    }
    return out;
  };
  for (const rateHz of RATES) {
    it(`at ${rateHz / 1e6} MS/s reads clean replies exactly, whole and split into blocks, each once`, () => {
      const codes = Array.from({ length: 300 }, (_, i) => VALID_ALTITUDE_CODES[(i * 37) % VALID_ALTITUDE_CODES.length]);
      const scene = replyTrain({ codes, gapUs: 97, rateHz, pulseSnrDb: 30, seed: 5 });
      const tol = Math.ceil(rateHz / 1e6);
      for (const block of [0, 16_384, 4_096, 1_001]) {
        const got = decodeAt(rateHz, scene.mag, block);
        const exact = scene.truth.filter(t => got.some(g => !g.garbled && g.code === t.code && Math.abs(g.atSample - t.atSample) <= tol));
        expect(exact.length / codes.length, `block ${block}`).toBeGreaterThanOrEqual(0.98);
        // no reply twice, no wrong code
        expect(got.filter(g => !g.garbled)).toHaveLength(exact.length);
      }
    }, 60_000);

    it(`at ${rateHz / 1e6} MS/s reads at least 90 % at 17 dB pulse SNR, few wrong codes, and nothing in noise`, () => {
      const r = rng(31);
      const codes = Array.from({ length: 400 }, () => Math.floor(r() * 4096));
      const scene = replyTrain({ codes, rateHz, pulseSnrDb: 17, seed: 7, jitterUs: 0.05, ampSpreadDb: 1 });
      const tol = Math.ceil(rateHz / 1e6);
      const got = decodeAt(rateHz, scene.mag, 16_384);
      const exact = scene.truth.filter(t => got.some(g => !g.garbled && g.code === t.code && Math.abs(g.atSample - t.atSample) <= tol));
      expect(exact.length / codes.length).toBeGreaterThanOrEqual(0.9);
      const wrong = got.filter(g => !g.garbled && !scene.truth.some(t => t.code === g.code && Math.abs(g.atSample - t.atSample) <= tol));
      expect(wrong.length / codes.length).toBeLessThanOrEqual(0.05);
      // 1 s of pure noise in ten seeds: no reply, clean or garbled
      // (pairs of noise spikes 20.3 us apart are the risk).
      for (let seed = 3; seed < 13; seed++) {
        const noise = modeAcScene({ seconds: 0.1, rateHz, pulseSnrDb: 17, seed });
        expect(decodeAt(rateHz, noise.mag, 16_384), `seed ${seed}`).toHaveLength(0);
      }
    }, 60_000);
  }

  it('the Mode S phantom defences hold at 2.0 and 3.2 MS/s', () => {
    for (const rateHz of [2_000_000, 3_200_000]) {
      const s = modeSStream({ count: 300, seed: 9, pulseSnrDb: 25, rateHz });
      const spu = rateHz / 1e6;
      const spans = s.truth.filter(t => t.type === 'modeS').map(t => [Math.floor((t.atUs - 1) * spu), Math.ceil((t.atUs + t.lengthUs + 1) * spu)]);
      const det = createModeAcDetector({ fs: rateHz });
      const out = [];
      det.scan(s.mag, 1, s.mag.length, g => out.push(g), { exclude: spans });
      expect(out).toHaveLength(0);
    }
  }, 60_000);
});

describe('rows, the setting, the aircraft table', () => {
  const blocks65k = (mag, d) => feed(d, mag, FS);
  const rowsOf = d => d.snapshot().list.rows.filter(r => r.kind === 'modeAC');
  const train = (codes, repeats, extra = {}) => {
    const list = [];
    for (let k = 0; k < repeats; k++) list.push(...codes);
    return replyTrain({ codes: list, gapUs: 600, pulseSnrDb: 30, seed: 4, ...extra });
  };

  it('aggregates by code, needs two replies within 10 s, flags 7500/7600/7700, labels altitude only where valid', () => {
    const codes = ['1234', '7700', '7600', '7500', '2000', '0123'].map(codeOf);
    const once = codeOf('4321');
    const scene = replyTrain({ codes: [...codes, ...codes, ...codes, once], gapUs: 600, pulseSnrDb: 30, seed: 4 });
    const d = createDecoder({ rateHz: FS, settings: { modeAC: true } });
    blocks65k(scene.mag, d);
    const rows = rowsOf(d);
    expect(rows.map(r => r.code).sort()).toEqual(['0123', '1234', '2000', '7500', '7600', '7700']);
    for (const r of rows) {
      expect(r.key).toBe(`ac:${r.code}`);
      expect(r.count).toBe(3);
      expect(r.matched).toBeNull();
    }
    const by = Object.fromEntries(rows.map(r => [r.code, r]));
    expect(by['7700'].emergency).toBe('7700');
    expect(by['7600'].emergency).toBe('7600');
    expect(by['7500'].emergency).toBe('7500');
    expect(by['1234'].emergency).toBeNull();
    expect(by['1234'].altitudeFt).toBe(32_400);
    expect(by['0123'].altitudeFt).toBe(gillhamFeet(codeOf('0123')));
    for (const c of ['7700', '7600', '7500', '2000']) expect(by[c].altitudeFt).toBeNull();
    // never in the table or on the map
    const view = d.snapshot();
    expect(view.table.rows).toHaveLength(0);
    expect(view.map.points).toHaveLength(0);
  });

  it('SPI wins over altitude, and a tracked aircraft with that squawk makes the row matched', () => {
    const icao = 0x4840d6;
    const sqCode = '1234';
    const modeS = [
      { atUs: 100, bits: df11({ icao }) },
      { atUs: 400, bits: df17({ icao, me: randomMe(3) }) },
      { atUs: 700, bits: df5({ icao, squawk: sqCode }) },
    ];
    const rep = (atUs, code, spi = false) => ({ atUs, code: codeOf(code), spi });
    const replies = [
      rep(2000, '1234'), rep(2600, '1234'), rep(3200, '1234'),
      rep(3800, '4130', true), rep(4400, '4130', true),
      rep(5000, '6520'), rep(5600, '6520'),
    ];
    const scene = modeAcScene({ seconds: 0.01, modeS, replies, pulseSnrDb: 30, seed: 8 });
    const d = createDecoder({ rateHz: FS, settings: { modeAC: true } });
    blocks65k(scene.mag, d);
    expect(d.snapshot().table.rows.map(r => r.cells.squawk)).toEqual([sqCode]);
    const by = Object.fromEntries(rowsOf(d).map(r => [r.code, r]));
    expect(by['1234'].matched).toBe('4840D6');
    expect(by['1234'].altitudeFt).toBeNull();
    expect(by['4130'].spi).toBe(true);
    expect(by['4130'].altitudeFt).toBeNull();
    expect(by['6520'].altitudeFt).toBe(10_000);
    expect(by['6520'].matched).toBeNull();
    // the Mode S frames were still decoded; the table still has the one aircraft
    expect(d.stats().messages).toBeGreaterThanOrEqual(2);
  });

  it('with the setting off: no detector, no extra work, and the ADS-B output is byte-identical', () => {
    const s = modeSStream({ count: 120, seed: 12, pulseSnrDb: 25 });
    const mixed = modeAcScene({
      seconds: 0.02, modeS: s.truth.length ? [] : [], replies: [{ atUs: 500, code: codeOf('1234') }, { atUs: 1200, code: codeOf('1234') }], pulseSnrDb: 25, seed: 1,
    });
    createModeAcDetector.mockClear();
    const run = (settings, mag) => {
      const d = createDecoder({ rateHz: FS, settings });
      feed(d, mag, FS);
      return JSON.stringify({ v: d.snapshot(), s: d.stats() });
    };
    const base = run({}, s.mag);
    expect(run({ modeAC: false }, s.mag)).toBe(base);
    expect(run({}, mixed.mag)).toBe(run({ modeAC: false }, mixed.mag));
    expect(createModeAcDetector).not.toHaveBeenCalled();
    // on: Mode S output is unchanged too (there is no Mode A/C in this stream)
    expect(run({ modeAC: true }, s.mag)).toBe(base);
    expect(createModeAcDetector).toHaveBeenCalled();
  }, 60_000);

  it('a DF17/DF11 stream gives no Mode A/C rows through the decoder', () => {
    const s = modeSStream({ count: 300, seed: 14, pulseSnrDb: 25 });
    const d = createDecoder({ rateHz: FS, settings: { modeAC: true } });
    feed(d, s.mag, FS);
    expect(rowsOf(d)).toHaveLength(0);
  }, 60_000);

  it('turning the setting off drops the rows; a reset clears them', () => {
    const scene = train([codeOf('1234')], 3);
    const d = createDecoder({ rateHz: FS, settings: { modeAC: true } });
    feed(d, scene.mag, FS);
    expect(rowsOf(d)).toHaveLength(1);
    d.setSettings({ modeAC: false });
    expect(rowsOf(d)).toHaveLength(0);
    d.setSettings({ modeAC: true });
    feed(d, scene.mag, FS);
    d.reset();
    expect(rowsOf(d)).toHaveLength(0);
  });

  it('a reply split across two blocks is found once', () => {
    const scene = replyTrain({ codes: [codeOf('2765'), codeOf('2765')], gapUs: 300, startUs: 10, pulseSnrDb: 30, seed: 1 });
    const d = createDecoder({ rateHz: FS, settings: { modeAC: true } });
    for (let cut = 1; cut <= 4; cut++) {
      d.reset();
      const mag = new Float32Array(160_000);
      mag.set(scene.mag);
      const at = scene.truth[0].atSample;
      // cut through the first reply
      const split = at + 10 * cut;
      d.process(mag.subarray(0, split), FS, 0);
      d.process(mag.subarray(split), FS, (split * 1000) / FS);
      const row = rowsOf(d)[0];
      expect(row?.count).toBe(2);
    }
  });
});

describe('CPU budget', () => {
  it('Mode A/C adds at most 0.12× of one NFM VfoChannel, the whole decoder stays within 0.6×', () => {
    const traffic = modeSStream({ count: 300, spacingUs: 2800, seed: 5, pulseSnrDb: 20 });
    const replies = [];
    for (let i = 0; i < 400; i++) replies.push({ atUs: 500 + i * 2400 + (i % 5) * 7, code: (i * 37) % 4096, spi: i % 7 === 0 });
    const n = Math.min(traffic.mag.length, FS);
    const sky = modeAcScene({ seconds: 1, modeS: traffic.truth.filter(t => t.type === 'modeS').length ? [] : [], replies, pulseSnrDb: 20, seed: 3 });
    // sum: Mode S traffic plus Mode A/C replies on one magnitude buffer (sqrt of powers is close enough for a cost test)
    const mag = new Float32Array(n);
    for (let k = 0; k < n; k++) mag[k] = Math.max(traffic.mag[k] ?? 0, sky.mag[k] ?? 0);
    const mk = on => () => { const d = createDecoder({ rateHz: FS, settings: { modeAC: on } }); feed(d, mag, FS); d.snapshot(); };
    const base = nfmBaseline({ rate: FS });
    // The budget is on a DIFFERENCE of two ratios, so it takes more passes than one ratio does.
    const off = bestRatio(mk(false), base, { tries: 4 });
    const on = bestRatio(mk(true), base, { tries: 4 });
    process.stdout.write(`CPU: adsb ${off.toFixed(3)}×, with Mode A/C ${on.toFixed(3)}× (adds ${(on - off).toFixed(3)}×)\n`);
    expect(on - off).toBeLessThanOrEqual(0.12);
    expect(on).toBeLessThanOrEqual(0.6);
  }, 120_000);
});
void octalOf; void df11;
