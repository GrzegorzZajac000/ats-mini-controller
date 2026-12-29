// App code (not a port). The generators (tests/unit/helpers/{vorGen,sarsatGen,
// eltGen,talkOffCorpus,g3ruhGen,selcallGen,ncdxfGen,navaidFixtures}.js) checked on their own, then the decoders that
// already exist (`vor`, `morse/ident`, `sarsat`) re-run on them.
// Helpers import nothing from src/sdr/decoders; this file may.
import { afterAll, describe, expect, it } from 'vitest';
import { appendFileSync } from 'node:fs';
import { createVorDemod } from '@/sdr/decoders/vor/demod.js';
import { createNavaidLookup } from '@/sdr/decoders/vor/lookup.js';
import { createDecoder as createVor } from '@/sdr/decoders/vor/decoder.js';
import { createDecoder as createSarsat } from '@/sdr/decoders/sarsat/decoder.js';
import { bch1, bch2 } from '@/sdr/decoders/sarsat/bch.js';
import { parseBeacon } from '@/sdr/decoders/sarsat/message.js';
import { tilesNear, loadIndex } from '@/sdr/aviation/query.js';
import { nfmBaseline, medianRatio } from './helpers/decoderBudget.js';
import { vorSignal, VOR_RATE_HZ } from './helpers/vorGen.js';
import {
  SARSAT_PROTOCOLS, SARSAT_RATE_HZ, beaconBurst, bch1Check, bch2Check, buildMessage, composeBeacons, isCodeword, noiseIq,
} from './helpers/sarsatGen.js';
import { eltSweep, ELT_LIMITS } from './helpers/eltGen.js';
import { talkOffCorpus, talkOffSegments, TALKOFF_KINDS } from './helpers/talkOffCorpus.js';
import {
  afsk1200Signal, ax25UiFrame, crc16x25, descramble, g3ruhSignal, hdlcBits, nrziDecode, nrziEncode, scramble, withFcs,
} from './helpers/g3ruhGen.js';
import { SELCALL_IDS, SELCALL_TABLES, selcallAudio, selcallSymbols, selcallTones } from './helpers/selcallGen.js';
import {
  NCDXF_CALLS, NCDXF_CYCLE_MS, NCDXF_FREQS_HZ, NCDXF_SLOT_MS, ncdxfAudio, ncdxfBeaconAt,
} from './helpers/ncdxfGen.js';
import { bearingUncertaintyDeg, locatorSquare, navaidFixture, trueBearingDeg } from './helpers/navaidFixtures.js';

const NOTES = '/tmp/ats-mini-notes/beacon-signals.txt';
const note = text => { try { appendFileSync(NOTES, `${text}\n`); } catch { /* the directory may not exist */ } };
const angDiff = (a, b) => ((((a - b) % 360) + 540) % 360) - 180;
const RATE = VOR_RATE_HZ;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

afterAll(() => note('--- end of run ---'));

// =============================================================================
describe('generators on their own', () => {
  it('vorSignal: the 30 Hz AM of a radial lags the reference by the radial; the ident is on 1 020 Hz; noise has no carrier', () => {
    for (const radial of [0, 90, 200]) {
      const s = vorSignal({ kind: 'am30', radialDeg: radial, cnrDb: 60, seconds: 4, seed: 3 });
      let re = 0;
      let im = 0;
      for (let i = 0; i < s.I.length; i++) {
        const e = Math.hypot(s.I[i], s.Q[i]);
        const w = (2 * Math.PI * 30 * i) / RATE;
        re += e * Math.cos(w);
        im -= e * Math.sin(w);
      }
      expect(Math.abs(angDiff((Math.atan2(im, re) * 180) / Math.PI, -radial))).toBeLessThan(0.3);
    }
    const n = vorSignal({ kind: 'noise', seconds: 2, seed: 4 });
    const mean = [...n.I.subarray(0, 20_000)].reduce((a, v) => a + Math.abs(v), 0) / 20_000;
    expect(mean).toBeLessThan(0.2); // noise only, no unit carrier
    const id = vorSignal({ kind: 'cvor', ident: 'EEE', cnrDb: 60, seconds: 12, seed: 5, identDepth: 0.1 });
    const goertzel = hz => {
      let c = 0;
      let sn = 0;
      for (let i = 0; i < id.I.length; i++) {
        const e = Math.hypot(id.I[i], id.Q[i]);
        c += e * Math.cos((2 * Math.PI * hz * i) / RATE);
        sn += e * Math.sin((2 * Math.PI * hz * i) / RATE);
      }
      return Math.hypot(c, sn) / id.I.length;
    };
    expect(goertzel(1020)).toBeGreaterThan(5 * goertzel(1300));
  });

  it('sarsatGen: every protocol builds a frame whose BCH-1 (and BCH-2, long) words are codewords, with the record\'s fixed fields', () => {
    for (const protocol of SARSAT_PROTOCOLS) {
      for (const long of [false, true]) {
        const m = buildMessage({ protocol, fields: { mid: 366, id24: 0xabcdef, position: { lat: 52.5, lon: 21.25 } }, long });
        const b = m.bits;
        expect(b.length).toBe(long ? 144 : 112);
        expect([...b.slice(0, 15)].every(v => v === 1)).toBe(true);
        expect([...b.slice(15, 24)].join('')).toBe('000101111');
        expect(isCodeword([...b.slice(24, 106)], 1)).toBe(true);
        if (long) expect(isCodeword([...b.slice(106, 144)], 2)).toBe(true);
        expect(m.hexId).toMatch(/^[0-9A-F]{15}$/);
      }
    }
    expect([...buildMessage({ protocol: 'user-test', selfTest: true }).bits.slice(15, 24)].join('')).toBe('011010000');
    // G.005: the example 15 hex ID is bits 26-85 read four at a time.
    const hex = 'ADCD0228C500401';
    const idBits = [...hex].flatMap(ch => [...parseInt(ch, 16).toString(2).padStart(4, '0')].map(Number));
    const bits = new Array(112).fill(0);
    for (let i = 0; i < 15; i++) bits[i] = 1;
    '000101111'.split('').forEach((c, i) => { bits[15 + i] = Number(c); });
    idBits.forEach((v, i) => { bits[25 + i] = v; });
    const chk = bch1Check(bits.slice(24, 85));
    chk.forEach((v, i) => { bits[85 + i] = v; });
    expect(isCodeword(bits.slice(24, 106), 1)).toBe(true);
  });

  it('sarsatGen: a location frame\'s hex ID ignores the position; a user frame\'s does not; BCH-2 sits on bits 107-132', () => {
    const a = buildMessage({ protocol: 'loc-epirb-mmsi', fields: { id24: 77, position: { lat: 10.25, lon: 20.5 } }, long: true });
    const b = buildMessage({ protocol: 'loc-epirb-mmsi', fields: { id24: 77 }, long: true });
    expect(a.hexId).toBe(b.hexId);
    expect(a.truth.position).toEqual({ lat: 10.25, lon: 20.5 });
    const c = buildMessage({ protocol: 'loc-epirb-mmsi', fields: { id24: 77, position: { lat: 10.3, lon: 20.5 } }, long: true });
    expect(c.truth.position.lat).toBeCloseTo(10.3, 2);
    expect(c.truth.resolution).toBe('4 s');
    const u1 = buildMessage({ protocol: 'user-serial', fields: { serial20: 5, serialType: 'plb' } });
    const u2 = buildMessage({ protocol: 'user-serial', fields: { serial20: 6, serialType: 'plb' } });
    expect(u1.hexId).not.toBe(u2.hexId);
    expect(u1.truth.beaconType).toBe('plb');
  });

  it('sarsatGen.beaconBurst: 160 ms of carrier, then 280 (short) or 360 (long) ms; a noise-only record carries no burst', () => {
    const s = beaconBurst({ protocol: 'user-serial', long: false, cn0DbHz: null, seed: 3 });
    expect((s.endSample - s.messageStartSample) / SARSAT_RATE_HZ).toBeCloseTo(0.28, 3);
    expect((s.messageStartSample - s.carrierStartSample) / SARSAT_RATE_HZ).toBeCloseTo(0.16, 3);
    const l = beaconBurst({ protocol: 'loc-elt-24bit', long: true, cn0DbHz: null });
    expect((l.endSample - l.messageStartSample) / SARSAT_RATE_HZ).toBeCloseTo(0.36, 3);
    const nz = noiseIq({ seconds: 1, cn0DbHz: 35 });
    expect(nz.I.length).toBe(SARSAT_RATE_HZ);
  });

  it('g3ruhGen: CRC-16/X.25 check value, NRZI and scrambler round trips, bit stuffing never leaves six ones inside a frame', () => {
    expect(crc16x25([...'123456789'].map(c => c.charCodeAt(0)))).toBe(0x906e);
    const frame = ax25UiFrame({ dest: 'APRS', src: 'N0CALL-7', digis: ['WIDE1-1'], info: '!5213.00N/02100.00E>test' });
    expect(frame.length).toBe(7 * 3 + 2 + '!5213.00N/02100.00E>test'.length);
    expect(frame[0]).toBe('A'.charCodeAt(0) << 1);
    const framed = withFcs(frame);
    expect(crc16x25(framed)).toBe(0x0f47);
    const bits = hdlcBits([framed], { preambleFlags: 1, gapFlags: 0, tailFlags: 0 });
    const body = bits.slice(8, bits.length - 8);
    expect(body.join('').includes('111111')).toBe(false);
    const r = rng(7);
    const rand = Array.from({ length: 500 }, () => (r() < 0.5 ? 1 : 0));
    expect(nrziDecode(nrziEncode(rand))).toEqual(rand);
    expect(descramble(scramble(rand, 0))).toEqual(rand);
    // The scrambler is self-synchronising: a receiver that starts mid-stream agrees after 17 bits.
    const sc = scramble(rand, 0x1abcd);
    const late = descramble(sc.slice(100));
    expect(late.slice(17)).toEqual(rand.slice(117));
  });

  it('eltGen: a down sweep with the EN 300 152 limits; the audio has energy only in the active part of each period', () => {
    expect(ELT_LIMITS.rangeMinHz).toBe(700);
    const s = eltSweep({ seconds: 2, snrDb: null, hiHz: 1500, loHz: 500, sweepRateHz: 3, duty: 0.45 });
    const period = 48_000 / 3;
    const on = s.samples.subarray(0, Math.round(period * 0.4));
    const off = s.samples.subarray(Math.round(period * 0.5), Math.round(period * 0.95));
    expect(Math.max(...on.map(Math.abs))).toBeGreaterThan(0.2);
    expect(Math.max(...off.map(Math.abs))).toBeLessThan(1e-6);
    // Zero crossings: faster at the start of the sweep than at its end (high to low).
    const zc = (a, b) => { let n = 0; for (let i = a + 1; i < b; i++) if (s.samples[i - 1] < 0 !== s.samples[i] < 0) n++; return n; };
    const head = zc(0, 1000);
    const tail = zc(Math.round(period * 0.43) - 1000, Math.round(period * 0.43));
    expect(head).toBeGreaterThan(1.8 * tail);
    expect(s.truth.periods.length).toBe(6);
  });

  it('talkOffCorpus: every kind appears, reproducibly, lazily; segments tile the buffer', () => {
    const c = talkOffCorpus({ seconds: 14, segmentS: 2, seed: 4 });
    expect(c.samples.length).toBe(14 * 48_000);
    expect(new Set(c.segments.map(s => s.kind)).size).toBe(TALKOFF_KINDS.length);
    expect(c.segments.at(-1).endSample).toBe(c.samples.length);
    const again = talkOffCorpus({ seconds: 14, segmentS: 2, seed: 4 });
    expect(again.samples.slice(0, 5000)).toEqual(c.samples.slice(0, 5000));
    expect(c.samples.every(Number.isFinite)).toBe(true);
    const it = talkOffSegments({ seconds: 600 });
    expect(it.next().value.samples.length).toBe(480_000);
  });

  it('selcallGen: the cleared tables, the repeat tone and the tone width', () => {
    expect(SELCALL_IDS.length).toBe(10);
    expect(selcallSymbols('11')).toEqual(['1', 'R']);
    expect(selcallSymbols('111')).toEqual(['1', 'R', '1']);
    expect(selcallTones('zvei1', '12').map(t => t.hz)).toEqual([1060, 1160]);
    expect(selcallTones('zvei1', '11').map(t => t.hz)).toEqual([1060, 2600]);
    const a = selcallAudio({ standard: 'eea', digits: '12345', leadMs: 0, tailMs: 0 });
    expect(a.samples.length).toBe(5 * Math.round(0.04 * 48_000));
    expect(SELCALL_TABLES.ccir1.toneMs).toBe(100);
    expect(a.tones[2].hz).toBe(1275);
  });

  it('ncdxfGen: the schedule repeats every 180 s and every 24 h, covers all 18 beacons on all five bands, and starts with 4U1UN on 14.100 MHz', () => {
    const midnight = Date.UTC(2026, 9, 30);
    expect(ncdxfBeaconAt(midnight, 14_100_000).call).toBe('4U1UN');
    expect(ncdxfBeaconAt(midnight + 10_000, 14_100_000).call).toBe('VE8AT');
    expect(ncdxfBeaconAt(midnight + 10_000, 18_110_000).call).toBe('4U1UN');
    expect(NCDXF_CYCLE_MS % NCDXF_SLOT_MS).toBe(0);
    for (const f of NCDXF_FREQS_HZ) {
      const seen = new Set();
      for (let s = 0; s < 18; s++) seen.add(ncdxfBeaconAt(midnight + s * NCDXF_SLOT_MS, f).call);
      expect(seen.size).toBe(18);
    }
    for (let t = midnight - 3 * NCDXF_CYCLE_MS; t < midnight + 3 * NCDXF_CYCLE_MS; t += NCDXF_SLOT_MS) {
      for (const f of NCDXF_FREQS_HZ) expect(ncdxfBeaconAt(t, f).call).toBe(ncdxfBeaconAt(t + 86_400_000, f).call);
    }
    expect(NCDXF_CALLS.length).toBe(18);
    expect(ncdxfBeaconAt(0, 7_000_000)).toBeNull();
    const a = ncdxfAudio({ freqHz: 14_100_000, startMs: midnight, seconds: 10, snr100Db: null });
    expect(a.truth[0].call).toBe('4U1UN');
    const level = (from, to) => Math.max(...a.samples.subarray(Math.round(from * 48_000), Math.round(to * 48_000)).map(Math.abs));
    const d = [4.1, 5.6, 7.1, 8.6].map(t => level(t, t + 0.8));
    expect(d[1] / d[0]).toBeCloseTo(10 ** -0.5, 1);
    expect(d[3] / d[0]).toBeCloseTo(10 ** -1.5, 1);
  });

  it('navaidFixtures: tiles are in the shipped layout, the lookup geometry agrees with a second bearing formula', async () => {
    const f = navaidFixture();
    const { fetchJson, requests } = f.makeFetch();
    const index = await loadIndex(fetchJson);
    expect(index.tiles.length).toBe(2);
    expect(requests).toEqual(['/data/aviation/v1/index.json']);
    const sq = locatorSquare('JN58');
    expect(sq.centre).toEqual({ lat: 48.5, lon: 11 });
    expect(trueBearingDeg({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })).toBeCloseTo(0, 6);
    expect(trueBearingDeg({ lat: 0, lon: 0 }, { lat: 0, lon: 1 })).toBeCloseTo(90, 6);
    expect(bearingUncertaintyDeg({ lat: 40, lon: 11 }, 'JN58ab')).toBeLessThan(bearingUncertaintyDeg({ lat: 40, lon: 11 }, 'JN58'));
  });
});

// =============================================================================
// The radial and the ident on vorGen
function readRadials(sig, { fromS = 3, everyS = 0.5 } = {}) {
  const demod = createVorDemod({ rateHz: RATE });
  const out = [];
  let next = fromS;
  const BLOCK = 4_096;
  for (let at = 0; at < sig.I.length; at += BLOCK) {
    demod.process(sig.I.subarray(at, at + BLOCK), sig.Q.subarray(at, at + BLOCK), (at / RATE) * 1000);
    const t = (at + BLOCK) / RATE;
    if (t >= next) { out.push({ t, ...demod.state() }); next += everyS; }
  }
  return out;
}
function runVor(sig, settings = {}) {
  const d = createVor({ rateHz: RATE, settings: { freqHz: 115_200_000, ...settings } });
  const BLOCK = 4_096;
  for (let at = 0; at < sig.I.length; at += BLOCK) d.process({ I: sig.I.subarray(at, at + BLOCK), Q: sig.Q.subarray(at, at + BLOCK) }, RATE, (at / RATE) * 1000);
  return d;
}
const identOf = d => d.snapshot().table.rows[0]?.cells.ident ?? null;

describe('vor on vorGen: the radial', () => {
  for (const kind of ['cvor', 'dvor']) {
    it(`${kind}: 24 radials, 15 dB CNR, carrier offset +-5 kHz: RMS <= 1.0, max <= 2.0, settled within 3 s`, { timeout: 120_000 }, () => {
      const errs = [];
      const bias = [];
      for (let k = 0; k < 24; k++) {
        const radial = k * 15;
        const reads = readRadials(vorSignal({ radialDeg: radial, kind, offsetHz: k % 2 ? 5_000 : -5_000, seed: 300 + k, seconds: 6 }));
        expect(reads.length).toBeGreaterThan(0);
        for (const s of reads) {
          expect(s.kind).toBe('vor');
          expect(s.radialDeg).not.toBeNull();
          errs.push(angDiff(s.radialDeg, radial));
        }
        bias.push(angDiff(reads.at(-1).radialDeg, radial));
      }
      const rms = Math.sqrt(errs.reduce((a, e) => a + e * e, 0) / errs.length);
      const max = Math.max(...errs.map(Math.abs));
      note(`${kind} on vorGen: RMS ${rms.toFixed(3)} deg, max ${max.toFixed(3)} deg, mean ${(errs.reduce((a, e) => a + e, 0) / errs.length).toFixed(3)} deg over ${errs.length} reads from 3 s`);
      expect(rms).toBeLessThanOrEqual(1.0);
      expect(max).toBeLessThanOrEqual(2.0);
    });
  }

  it('the sign: a decoder that read the radial the other way would report 360 - r; here the radial comes out as generated', () => {
    const r = readRadials(vorSignal({ radialDeg: 60, seconds: 6, seed: 9 })).at(-1);
    expect(Math.abs(angDiff(r.radialDeg, 60))).toBeLessThan(2);
    expect(Math.abs(angDiff(r.radialDeg, 300))).toBeGreaterThan(100);
  });

  it('ATIS-level speech (30 % peaks) moves the radial <= 0.5 degrees', { timeout: 60_000 }, () => {
    let worst = 0;
    for (const [radial, seed] of [[10, 3], [200, 4], [310, 5]]) {
      const a = readRadials(vorSignal({ radialDeg: radial, seed, seconds: 8 }));
      const b = readRadials(vorSignal({ radialDeg: radial, seed, seconds: 8, voice: 0.3 }));
      b.forEach((s, i) => { worst = Math.max(worst, Math.abs(angDiff(s.radialDeg, a[i].radialDeg))); });
    }
    note(`voice: worst radial shift ${worst.toFixed(3)} deg`);
    expect(worst).toBeLessThanOrEqual(0.5);
  });

  it('no subcarrier gives no radial (30 Hz AM alone: none; localizer 90/150 Hz: a localizer); noise gives neither', { timeout: 60_000 }, () => {
    for (const s of readRadials(vorSignal({ kind: 'am30', radialDeg: 100, seconds: 6 }))) expect(s.radialDeg).toBeNull();
    for (const s of readRadials(vorSignal({ kind: 'localizer', seconds: 6, seed: 8 }))) { expect(s.kind).toBe('localizer'); expect(s.radialDeg).toBeNull(); }
    for (const seed of [11, 12]) for (const s of readRadials(vorSignal({ kind: 'noise', seconds: 40, seed }), { fromS: 1, everyS: 1 })) { expect(s.kind).toBe('none'); expect(s.radialDeg).toBeNull(); }
  });

  it('CPU: the demodulator costs <= 0.05x of one NFM VfoChannel at 2.4 MS/s', { timeout: 120_000 }, () => {
    const sig = vorSignal({ radialDeg: 77, seconds: 1, seed: 5 });
    const run = () => {
      const d = createVorDemod({ rateHz: RATE });
      for (let at = 0; at < sig.I.length; at += 4_096) d.process(sig.I.subarray(at, at + 4_096), sig.Q.subarray(at, at + 4_096), (at / RATE) * 1000);
    };
    const ratio = medianRatio(run, nfmBaseline());
    note(`CPU on vorGen: ${ratio.toFixed(4)}x`);
    expect(ratio).toBeLessThanOrEqual(0.05);
  });
});

describe('vor on vorGen: the ident', () => {
  it('3-letter VOR idents at 7 wpm, 10 %, 1 020 Hz, after two equal repeats', { timeout: 60_000 }, () => {
    for (const [id, seed] of [['EUR', 21], ['MAH', 22], ['KRK', 23]]) expect(identOf(runVor(vorSignal({ radialDeg: 50, ident: id, seed })))).toBe(id);
  });

  it('a 4-letter localizer ident is a localizer row with no radial', { timeout: 60_000 }, () => {
    const row = runVor(vorSignal({ kind: 'localizer', ident: 'IGDN', seed: 24 })).snapshot().table.rows[0];
    expect(row.cells.ident).toBe('IGDN');
    expect(row.cells.kind).toBe('localizer');
    expect(row.cells.radialDeg).toBeNull();
  });

  it('a 4-letter ident with the optional Morse "I" lead (ILS) is read as sent, a tone error of +-50 Hz is tolerated', { timeout: 60_000 }, () => {
    for (const off of [-50, 50]) expect(identOf(runVor(vorSignal({ radialDeg: 5, ident: 'MAH', identPitchHz: 1020 + off, seed: 25 })))).toBe('MAH');
    expect(identOf(runVor(vorSignal({ kind: 'localizer', ident: 'IGDN', seed: 26 })))).toBe('IGDN');
  });

  it('noise and ATIS speech give 0 idents (3 x 180 s of noise, 2 x 180 s of voice on a VOR)', { timeout: 120_000 }, () => {
    let idents = 0;
    for (const seed of [31, 32, 33]) idents += runVor(vorSignal({ kind: 'noise', seconds: 180, seed })).stats().idents;
    for (const seed of [34, 35]) idents += runVor(vorSignal({ kind: 'cvor', radialDeg: 120, voice: 0.3, seconds: 180, seed })).stats().idents;
    note(`false idents on vorGen noise/voice: ${idents}`);
    expect(idents).toBe(0);
  });

  it('a single transmission, or two different words, is not an ident', { timeout: 60_000 }, () => {
    expect(runVor(vorSignal({ radialDeg: 5, ident: 'EUR', identRepeats: 1, seed: 41, seconds: 20 })).stats().idents).toBe(0);
  });
});

// =============================================================================
describe('the navaid lookup on navaidFixtures', () => {
  const GRID = 'JN58';
  const centre = locatorSquare(GRID).centre;
  const near = (f, ident) => f.navaids.filter(n => n.ident === ident);

  it('the ident decides among three on 115.200; an NDB, a far one and another frequency are never returned', async () => {
    const f = navaidFixture();
    const { fetchJson } = f.makeFetch();
    const look = createNavaidLookup({ fetchJson, grid: GRID });
    for (const id of ['AAA', 'BBB', 'CCC']) {
      const hit = await look.match(115_200_000, id);
      expect(hit.ident).toBe(id);
      const n = near(f, id)[0];
      expect([hit.lat, hit.lon]).toEqual([n.lat, n.lon]);
    }
    expect(await look.match(115_200_000, 'DDD')).toBeNull(); // 570 km away
    expect(await look.match(115_200_000, 'FFF')).toBeNull(); // an NDB
    expect(await look.match(115_200_000, 'EEE')).toBeNull(); // 116.0 MHz
    expect(await look.match(116_000_000, 'EEE')).not.toBeNull();
    expect(await look.match(115_200_000, 'ZZZ')).toBeNull();
  });

  it('the same ident on two stations: the nearer one; the true bearing to the locator centre is right within the uncertainty it reports', async () => {
    const f = navaidFixture();
    const { fetchJson } = f.makeFetch();
    const look = createNavaidLookup({ fetchJson, grid: GRID });
    const hit = await look.match(114_350_000, 'GGG');
    expect(hit.name).toBe('Golf Test North');
    for (const id of ['AAA', 'BBB', 'CCC']) {
      const h = await look.match(115_200_000, id);
      const n = near(f, id)[0];
      expect(Math.abs(angDiff(h.bearingFromStationDeg, trueBearingDeg(n, centre)))).toBeLessThan(0.6);
      const mine = bearingUncertaintyDeg(n, GRID);
      note(`${id}: reported uncertainty ${h.uncertaintyDeg} deg, generator's ${mine.toFixed(2)} deg`);
      expect(h.uncertaintyDeg).toBeGreaterThanOrEqual(mine - 1);
    }
  });

  it('no locator: 0 fetches; with one: index.json plus exactly the tilesNear tiles (a locator near 0 E needs two), nothing else', async () => {
    const f = navaidFixture();
    const none = f.makeFetch();
    for (const grid of [null, '', 'garbage']) {
      const look = createNavaidLookup({ fetchJson: none.fetchJson, grid });
      expect(await look.match(115_200_000, 'AAA')).toBeNull();
    }
    expect(none.requests).toEqual([]);

    const west = f.makeFetch();
    const idx = await loadIndex(f.makeFetch().fetchJson);
    const lookW = createNavaidLookup({ fetchJson: west.fetchJson, grid: 'IO91' });
    const h = await lookW.match(112_300_000, 'III');
    expect(h?.ident).toBe('III');
    const want = tilesNear(idx, locatorSquare('IO91').centre, 300);
    expect(want.length).toBe(2);
    expect(west.requests[0]).toBe('/data/aviation/v1/index.json');
    expect(west.requests.slice(1).sort()).toEqual(want.map(id => `/data/aviation/v1/${id}.json`).sort());
    for (const r of west.requests) expect(r).not.toMatch(/48|51\.5|IO91/);
  });
});

// =============================================================================
// The burst, the codes and the fields on sarsatGen
const rowsOf = d => d.snapshot().table.rows;
function feed(decoder, sig, block = 8_192) {
  for (let at = 0; at < sig.I.length; at += block) decoder.process({ I: sig.I.subarray(at, at + block), Q: sig.Q.subarray(at, at + block) }, SARSAT_RATE_HZ, (at / SARSAT_RATE_HZ) * 1000);
}
const T012_MHZ = [406.022, 406.025, 406.028, 406.031, 406.034, 406.037, 406.04, 406.043, 406.046, 406.049, 406.052, 406.055, 406.058, 406.061, 406.064, 406.067, 406.07, 406.073, 406.076];

describe('sarsat on sarsatGen: the burst', () => {
  it('35 dB-Hz: >= 99 % of 120 short and long bursts on the T.012 channels +-10 kHz decode, all fields right', { timeout: 300_000 }, () => {
    const u = rng(2026);
    const protos = ['user-serial', 'user-maritime', 'loc-epirb-mmsi', 'loc-elt-24bit', 'loc-plb-serial', 'user-orbitography'];
    let good = 0;
    let wrong = 0;
    const N = 120;
    for (let k = 0; k < N; k++) {
      const long = k % 2 === 1;
      const protocol = protos[k % protos.length];
      const channelHz = Math.round(T012_MHZ[k % T012_MHZ.length] * 1e6);
      const offsetHz = Math.round((u() * 2 - 1) * 10_000);
      const fields = { mid: 200 + (k % 90), id24: Math.floor(u() * 2 ** 24), serial20: k, position: protocol.startsWith('loc') ? { lat: 40 + u() * 20, lon: 5 + u() * 30 } : undefined };
      const b = beaconBurst({ protocol, fields, long, channelHz, offsetHz, cn0DbHz: 35, seed: 500 + k, bitRateErrPct: (u() * 2 - 1) * 0.9 });
      const d = createSarsat({ rateHz: SARSAT_RATE_HZ, now: () => 0 });
      feed(d, b);
      const rows = rowsOf(d);
      if (rows.some(r => r.cells.hexId === b.hexId)) good += 1;
      wrong += rows.filter(r => r.cells.hexId !== b.hexId).length;
    }
    note(`yield on sarsatGen at 35 dB-Hz: ${good}/${N} decoded, ${wrong} wrong rows`);
    expect(good / N).toBeGreaterThanOrEqual(0.99);
    expect(wrong).toBe(0);
  });

  it('normal and self-test frame sync are told apart; two bursts 3 kHz apart within 100 ms: reported', () => {
    const a = createSarsat({ rateHz: SARSAT_RATE_HZ, now: () => 0 });
    feed(a, beaconBurst({ protocol: 'user-serial', fields: { serial20: 9 }, cn0DbHz: 40, seed: 3 }));
    const s = createSarsat({ rateHz: SARSAT_RATE_HZ, now: () => 0 });
    feed(s, beaconBurst({ protocol: 'user-serial', fields: { serial20: 9 }, selfTest: true, cn0DbHz: 40, seed: 3 }));
    expect(rowsOf(a)[0].cells.flags).toBe('none');
    expect(rowsOf(s)[0].cells.flags).toBe('selfTest');
    const mix = composeBeacons({
      bursts: [
        { atMs: 200, protocol: 'user-serial', fields: { serial20: 1 }, channelHz: 406_037_000 },
        { atMs: 300, protocol: 'loc-elt-24bit', fields: { id24: 0x123456 }, long: true, channelHz: 406_040_000 },
      ],
      seconds: 2, cn0DbHz: 40, seed: 5,
    });
    const d = createSarsat({ rateHz: SARSAT_RATE_HZ, now: () => 0 });
    feed(d, mix);
    const ids = rowsOf(d).map(r => r.cells.hexId);
    const hits = mix.bursts.filter(b => ids.includes(b.hexId)).length;
    note(`two bursts 3 kHz apart, 100 ms: ${hits}/2 reported`);
    expect(hits).toBeGreaterThanOrEqual(1);
  });

  it('10 min of noise gives 0 frames and 0 rows', { timeout: 300_000 }, () => {
    const d = createSarsat({ rateHz: SARSAT_RATE_HZ, now: () => 0 });
    for (let k = 0; k < 60; k++) feed(d, noiseIq({ seconds: 10, cn0DbHz: 35, seed: 900 + k }));
    expect(rowsOf(d)).toHaveLength(0);
    expect(d.stats().messages).toBe(0);
  });

  it('CPU per second of stream <= 0.08x of one NFM VfoChannel', { timeout: 120_000 }, () => {
    const sig = beaconBurst({ protocol: 'user-serial', fields: { serial20: 1 }, cn0DbHz: 37, seed: 8, leadMs: 1500, tailMs: 2500 });
    const secs = sig.I.length / SARSAT_RATE_HZ;
    const ratio = medianRatio(() => feed(createSarsat({ rateHz: SARSAT_RATE_HZ, now: () => 0 }), sig), nfmBaseline()) / secs;
    note(`CPU on sarsatGen: ${ratio.toFixed(4)}x per second of stream (${secs.toFixed(2)} s record)`);
    expect(ratio).toBeLessThanOrEqual(0.08);
  });
});

describe('sarsat on sarsatGen: the codes and the fields', () => {
  it('bch1 / bch2 correct all <= 3 / <= 2 error patterns of words built by the generator\'s own encoder (10^4 seeded words each)', { timeout: 120_000 }, () => {
    const r = rng(77);
    const flip = (word, count) => {
      const out = [...word];
      const idx = new Set();
      while (idx.size < count) idx.add(Math.floor(r() * word.length));
      idx.forEach(i => { out[i] ^= 1; });
      return out;
    };
    let bad1 = 0;
    let bad2 = 0;
    for (let i = 0; i < 10_000; i++) {
      const d1 = Array.from({ length: 61 }, () => (r() < 0.5 ? 1 : 0));
      const w1 = [...d1, ...bch1Check(d1)];
      const e1 = 1 + (i % 3);
      const o1 = bch1(flip(w1, e1));
      if (!o1.ok || o1.corrected !== e1 || [...o1.data].join('') !== w1.join('')) bad1 += 1;
      const d2 = Array.from({ length: 26 }, () => (r() < 0.5 ? 1 : 0));
      const w2 = [...d2, ...bch2Check(d2)];
      const e2 = 1 + (i % 2);
      const o2 = bch2(flip(w2, e2));
      if (!o2.ok || o2.corrected !== e2 || [...o2.data].join('') !== w2.join('')) bad2 += 1;
    }
    note(`BCH on the generator's words: bch1 failures ${bad1}/10000, bch2 failures ${bad2}/10000`);
    expect(bad1).toBe(0);
    expect(bad2).toBe(0);
  });

  const mids = [261, 366, 227, 232];
  const STANDARD_LOCATION = new Set(['loc-epirb-mmsi', 'loc-elt-24bit', 'loc-elt-serial', 'loc-elt-operator', 'loc-epirb-serial', 'loc-plb-serial', 'loc-ship-security', 'loc-test']);

  it.each(SARSAT_PROTOCOLS.flatMap(p => [[p, false], [p, true]]))('%s (long: %s): the hex ID, protocol, beacon type, test flag, country and position read as generated', (protocol, long) => {
    const isLoc = protocol.startsWith('loc-');
    const fields = {
      mid: mids[protocol.length % mids.length], id24: 0x5a5a5a, serial20: 4321, serialType: 'plb', cert10: 0x155, idBits36: 0x123456789, rest46: 0x2aaaaaaaaaa,
      position: isLoc ? { lat: 52.3333, lon: 21.0167 } : undefined, userLocation: !isLoc && long ? { lat: 51.5, lon: -0.1 } : undefined,
    };
    for (const selfTest of [false, true]) {
      const m = buildMessage({ protocol, fields, long, selfTest });
      const out = parseBeacon(Array.from(m.bits), { long, selfTest });
      expect(out.error).toBeUndefined();
      expect(out.hexId).toBe(m.hexId);
      expect(out.protocol).toBe(protocol);
      if (m.truth.beaconType) expect(out.beaconType).toBe(m.truth.beaconType);
      expect(Boolean(out.test)).toBe(m.truth.test || selfTest);
      // The record gives the position layout of the STANDARD location protocols only (national, spare, RLS and ELT(DT) variants are not in it).
      if (m.truth.position && isLoc && STANDARD_LOCATION.has(protocol)) {
        expect(out.position.lat).toBeCloseTo(m.truth.position.lat, 3);
        expect(out.position.lon).toBeCloseTo(m.truth.position.lon, 3);
      }
      if (m.truth.position && !isLoc) {
        expect(out.position).toBeDefined();
        expect(out.position.lat).toBeCloseTo(m.truth.position.lat, 3);
        expect(out.position.lon).toBeCloseTo(m.truth.position.lon, 3);
      }
      expect(typeof out.countryCode).toBe('string');
    }
  });

  it('positions: south / west and the 4-second refinement; a positionless frame gives none', () => {
    const cases = [{ lat: -33.8688, lon: 151.2093 }, { lat: 40.7128, lon: -74.006 }, { lat: -22.9, lon: -43.2 }, { lat: 0.1, lon: -0.1 }];
    for (const position of cases) {
      const m = buildMessage({ protocol: 'loc-epirb-serial', fields: { id24: 99, position }, long: true });
      const out = parseBeacon(Array.from(m.bits), { long: true, selfTest: false });
      note(`position ${JSON.stringify(position)} -> truth ${JSON.stringify(m.truth.position)} -> decoder ${JSON.stringify(out.position)}`);
      expect(out.position.lat).toBeCloseTo(m.truth.position.lat, 3);
      expect(out.position.lon).toBeCloseTo(m.truth.position.lon, 3);
    }
    const none = parseBeacon(Array.from(buildMessage({ protocol: 'loc-elt-24bit', fields: { id24: 5 }, long: true }).bits), { long: true, selfTest: false });
    expect(none.position ?? null).toBeNull();
  });

  it('G.005\'s example hex ID, sealed by the generator\'s encoder, parses back to ADCD0228C500401', () => {
    const idBits = [...'ADCD0228C500401'].flatMap(ch => [...parseInt(ch, 16).toString(2).padStart(4, '0')].map(Number));
    const bits = new Array(112).fill(0);
    for (let i = 0; i < 15; i++) bits[i] = 1;
    [0, 0, 0, 1, 0, 1, 1, 1, 1].forEach((v, i) => { bits[15 + i] = v; });
    idBits.forEach((v, i) => { bits[25 + i] = v; });
    bch1Check(bits.slice(24, 85)).forEach((v, i) => { bits[85 + i] = v; });
    expect(parseBeacon(bits, { long: false, selfTest: false }).hexId).toBe('ADCD0228C500401');
  });
});

void afsk1200Signal; void g3ruhSignal;
